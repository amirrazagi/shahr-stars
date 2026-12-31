/**
 * Fragment price sync.
 *
 * ── Reality check (documented for the admin) ────────────────────────────────
 * Fragment.com (Telegram's official platform for Stars / Premium / Gifts) does
 * NOT publish an official, public, documented pricing API. Every "Fragment API"
 * on the market is a third-party automation service, not Telegram's.
 *
 * Per the project rules we therefore:
 *   1. Attempt a best-effort fetch from Fragment's own site endpoints, parsing
 *      defensively. If Fragment serves usable price JSON, we record it.
 *   2. ALWAYS provide manual price entry in the admin panel as the reliable,
 *      legitimate fallback. A product with `auto_fetch` disabled (or when
 *      fetch fails) is priced manually — never with a fabricated/estimated value.
 *
 * `cost_gram` is the Fragment purchase price denominated in GRAM/TON. It is
 * converted to toman by the pricing engine using the effective GRAM cost.
 */
import type { FragmentPrice, WorkerEnv } from '../types.js';
import { fetchJson } from '../lib/http.js';
import { fragmentBaseUrl } from '../config.js';
import { getEffectiveGramCost } from './engine.js';
import { all, first, run } from '../db/d1.js';

/** Known Fragment product keys the shop tracks. */
export const FRAGMENT_PRODUCTS = [
  { key: 'stars', label: 'Telegram Stars', meta: { kind: 'stars', stars: 50 } },
  { key: 'premium_3m', label: 'Telegram Premium — 3 ماه', meta: { kind: 'premium', months: 3 } },
  { key: 'premium_6m', label: 'Telegram Premium — 6 ماه', meta: { kind: 'premium', months: 6 } },
  { key: 'premium_12m', label: 'Telegram Premium — 12 ماه', meta: { kind: 'premium', months: 12 } },
  { key: 'gift_collectible', label: 'Collectible Gift', meta: { kind: 'gift' } },
];

export interface FragmentFetchResult {
  updated: number;
  failed: number;
  source: string;
  error?: string;
}

/**
 * Best-effort fetch of Fragment prices. Returns a map of product_key → cost in
 * GRAM, or an empty map if nothing usable was found. We never invent values.
 */
async function fetchFragmentCatalog(base: string): Promise<Map<string, number>> {
  const result = new Map<string, number>();

  const candidates = [
    `${base}/api/`,
    `${base}/api/prices`,
    `${base}/api/v1/prices`,
    `${base}/`,
  ];

  let catalog: unknown = null;
  for (const url of candidates) {
    const data = await fetchJson(url, {}, 12000);
    if (data && typeof data === 'object') {
      catalog = data;
      break;
    }
  }
  if (!catalog) return result;

  const obj = catalog as Record<string, unknown>;
  const find = (keys: string[]): number | null => {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'number' && v > 0) return v;
      if (typeof v === 'string') { const n = Number(v); if (Number.isFinite(n) && n > 0) return n; }
    }
    return null;
  };

  const stars = find(['stars', 'starPrice', 'tgStars', 'star_price', 'price']);
  if (stars) result.set('stars', stars);
  const p3 = find(['premium3', 'premium_3m', 'premium3m', 'premium']);
  if (p3) result.set('premium_3m', p3);

  const deep = (o: unknown, depth = 0): void => {
    if (depth > 4 || !o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      const lk = k.toLowerCase();
      if (typeof v === 'number' && v > 0) {
        if (lk.includes('premium') && lk.includes('3')) result.set('premium_3m', v);
        if (lk.includes('premium') && lk.includes('6')) result.set('premium_6m', v);
        if (lk.includes('premium') && lk.includes('12')) result.set('premium_12m', v);
        if (lk.includes('gift')) result.set('gift_collectible', v);
        if (lk.includes('star') && !result.has('stars')) result.set('stars', v);
      }
      if (typeof v === 'object') deep(v, depth + 1);
    }
  };
  deep(obj);

  return result;
}

/**
 * Sync Fragment prices for all products that have auto-fetch enabled.
 * Converts gram cost → toman using the effective GRAM cost and persists.
 */
export async function syncFragmentPrices(env: WorkerEnv): Promise<FragmentFetchResult> {
  const base = fragmentBaseUrl(env);
  let updated = 0;
  let failed = 0;

  const rows = await all<FragmentPrice>(env, 'SELECT * FROM fragment_prices WHERE auto_fetch = 1');

  if (rows.length === 0) {
    return { updated: 0, failed: 0, source: 'fragment', error: 'no auto-fetch products configured' };
  }

  const catalog = await fetchFragmentCatalog(base);
  const now = Math.floor(Date.now() / 1000);

  if (catalog.size === 0) {
    for (const row of rows) {
      failed++;
      await run(env,
        `UPDATE fragment_prices SET last_checked = ?, last_error = ?, updated_at = ? WHERE product_key = ?`,
        now, 'fragment source unavailable — use manual price', now, row.product_key);
    }
    return { updated: 0, failed, source: 'fragment', error: 'fragment source unavailable' };
  }

  const gram = await getEffectiveGramCost(env);

  for (const row of rows) {
    const costGram = catalog.get(row.product_key);
    if (costGram === undefined || costGram <= 0) {
      failed++;
      continue;
    }
    const costToman = costGram * gram.weighted_avg_cost_per_gram;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO fragment_price_history (product_key, cost_gram, cost_toman, meta, source, is_valid, created_at)
         VALUES (?, ?, ?, ?, 'fragment', 1, ?)`,
      ).bind(row.product_key, costGram, costToman, JSON.stringify(row.meta ?? {}), now),
      env.DB.prepare(
        `UPDATE fragment_prices
         SET cost_gram = ?, cost_toman = ?, source = 'fragment', is_valid = 1,
             last_checked = ?, last_error = NULL, updated_at = ?
         WHERE product_key = ?`,
      ).bind(costGram, costToman, now, now, row.product_key),
    ]);
    updated++;
  }

  return { updated, failed, source: 'fragment' };
}

/** Manually set a Fragment product price (admin action). */
export async function setFragmentPriceManual(
  env: WorkerEnv,
  productKey: string,
  costGram: number,
  meta?: unknown,
): Promise<FragmentPrice> {
  const gram = await getEffectiveGramCost(env);
  const costToman = costGram * gram.weighted_avg_cost_per_gram;
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO fragment_price_history (product_key, cost_gram, cost_toman, meta, source, is_valid, created_at)
       VALUES (?, ?, ?, ?, 'manual', 1, ?)`,
    ).bind(productKey, costGram, costToman, JSON.stringify(meta ?? {}), now),
    env.DB.prepare(
      `INSERT INTO fragment_prices (product_key, cost_gram, cost_toman, meta, auto_fetch, source, is_valid, last_checked, last_error, updated_at)
       VALUES (?, ?, ?, ?, 0, 'manual', 1, ?, NULL, ?)
       ON CONFLICT(product_key) DO UPDATE SET
         cost_gram = excluded.cost_gram, cost_toman = excluded.cost_toman,
         meta = excluded.meta, source = excluded.source, is_valid = excluded.is_valid,
         last_checked = excluded.last_checked, last_error = excluded.last_error,
         updated_at = excluded.updated_at`,
    ).bind(productKey, costGram, costToman, JSON.stringify(meta ?? {}), now, now),
  ]);
  return (await first<FragmentPrice>(env, 'SELECT * FROM fragment_prices WHERE product_key = ?', productKey))!;
}

export async function listFragmentPrices(env: WorkerEnv): Promise<FragmentPrice[]> {
  return all<FragmentPrice>(env, 'SELECT * FROM fragment_prices ORDER BY product_key');
}

export async function getFragmentPrice(env: WorkerEnv, key: string): Promise<FragmentPrice | null> {
  return first<FragmentPrice>(env, 'SELECT * FROM fragment_prices WHERE product_key = ?', key);
}

export async function setFragmentAutoFetch(env: WorkerEnv, key: string, enabled: boolean): Promise<void> {
  await run(env, 'UPDATE fragment_prices SET auto_fetch = ?, updated_at = ? WHERE product_key = ?',
    enabled ? 1 : 0, Math.floor(Date.now() / 1000), key);
}

export async function fragmentHistory(env: WorkerEnv, key: string, limit = 50): Promise<unknown[]> {
  return all(env,
    `SELECT * FROM fragment_price_history WHERE product_key = ? ORDER BY created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}`,
    key);
}
