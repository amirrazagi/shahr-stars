/**
 * GRAM rate fetcher — Nobitex (TON market).
 *
 * Nobitex documents market-data endpoints at https://apiv2.nobitex.ir.
 * TON is quoted against USDT; the USDT/IRR (rial) rate is fetched separately
 * and converted to toman (rial ÷ 10). We also attempt a direct TON/IRT
 * order-book as a cross-check. The fetcher is defensive: it tries several
 * documented endpoints and parses multiple response shapes, so a single
 * endpoint change does not silently break the shop.
 *
 * If the source is unreachable or the value is implausible, the *last valid*
 * rate is preserved and the status is marked `stale`/`error` — never a fresh
 * (but bogus) price is recorded.
 */
import type { WorkerEnv } from '../types.js';
import { fetchJson } from '../lib/http.js';
import { nobitexBaseUrl } from '../config.js';
import { all, first, run } from '../db/d1.js';

export interface GramFetchResult {
  price_toman: number;
  previous_price: number | null;
  source: string;
  status: 'ok' | 'stale' | 'error';
  is_valid: boolean;
  last_updated: number;
}

/** Plausible GRAM price window in toman (guards against bad data). */
const MIN_PLAUSIBLE = 1_000;
const MAX_PLAUSIBLE = 50_000_000;

/** Extract the first positive finite number found under any of these keys. */
function pickNumber(obj: unknown, keys: string[]): number | null {
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

/** Recursively search an object for any numeric price field. */
function deepFindNumber(obj: unknown, keys: string[]): number | null {
  if (obj === null || obj === undefined) return null;
  if (typeof obj === 'number') return Number.isFinite(obj) && obj > 0 ? obj : null;
  if (typeof obj === 'string') {
    const n = Number(obj);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const n = deepFindNumber(item, keys);
      if (n) return n;
    }
    return null;
  }
  if (typeof obj === 'object') {
    for (const k of keys) {
      const v = (obj as Record<string, unknown>)[k];
      if (v !== undefined) {
        const n = typeof v === 'object' ? deepFindNumber(v, keys) : pickNumber(obj, [k]);
        if (n) return n;
      }
    }
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0 && /ticker|price|latest|close|last/i.test(k)) {
        return v;
      }
    }
  }
  return null;
}

/** Fetch TON price in USDT. Tries tickers → stats → orderbook. */
async function fetchTonUsdt(base: string): Promise<number | null> {
  const tk = await fetchJson(`${base}/v2/market/tickers?market=TON`);
  if (tk) {
    const n = deepFindNumber(tk, ['minusTicker', 'plusTicker', 'lastTradePrice', 'latest', 'close', 'price']);
    if (n) return n;
  }
  const st = await fetchJson(`${base}/market/stats?srcCurrency=ton&dstCurrency=usdt`);
  if (st) {
    const n = deepFindNumber(st, ['latest', 'lastTradePrice', 'close', 'price']);
    if (n) return n;
  }
  const ob = await fetchJson(`${base}/v2/orderbook/TONUSDT`);
  if (ob) {
    const n = deepFindNumber(ob, ['plus', 'asks', 'ask', 'minPrice', 'price']);
    if (n) return n;
  }
  return null;
}

/** Fetch USDT/IRR rate (rial per USDT). */
async function fetchUsdtIrr(base: string): Promise<number | null> {
  const st = await fetchJson(`${base}/market/stats?srcCurrency=usdt&dstCurrency=rls`);
  if (st) {
    const n = deepFindNumber(st, ['latest', 'lastTradePrice', 'close', 'price']);
    if (n) return n;
  }
  const ob = await fetchJson(`${base}/v2/orderbook/USDTIRT`);
  if (ob) {
    const n = deepFindNumber(ob, ['plus', 'asks', 'ask', 'minPrice', 'price']);
    if (n) return n;
  }
  return null;
}

/** Attempt a direct TON/IRT price (rial per gram). */
async function fetchTonIrtDirect(base: string): Promise<number | null> {
  const ob = await fetchJson(`${base}/v2/orderbook/TONIRT`);
  if (ob) {
    const n = deepFindNumber(ob, ['plus', 'asks', 'ask', 'minPrice', 'price']);
    if (n) return n;
  }
  const tk = await fetchJson(`${base}/v2/market/tickers?market=TONIRT`);
  if (tk) {
    const n = deepFindNumber(tk, ['minusTicker', 'plusTicker', 'lastTradePrice', 'latest', 'price']);
    if (n) return n;
  }
  return null;
}

/**
 * Fetch the current GRAM price in toman from Nobitex.
 * Returns a result with status; never throws for source-unreachable cases.
 */
export async function fetchGramRate(env: WorkerEnv): Promise<GramFetchResult> {
  const base = nobitexBaseUrl(env);
  const now = Math.floor(Date.now() / 1000);

  try {
    const directIrt = await fetchTonIrtDirect(base);
    if (directIrt && directIrt > 0) {
      const toman = directIrt / 10;
      if (toman >= MIN_PLAUSIBLE && toman <= MAX_PLAUSIBLE) {
        return { price_toman: toman, previous_price: null, source: 'nobitex:TONIRT', status: 'ok', is_valid: true, last_updated: now };
      }
    }

    const tonUsdt = await fetchTonUsdt(base);
    const usdtIrr = await fetchUsdtIrr(base);

    if (tonUsdt && usdtIrr && tonUsdt > 0 && usdtIrr > 0) {
      const toman = (tonUsdt * usdtIrr) / 10;
      if (toman >= MIN_PLAUSIBLE && toman <= MAX_PLAUSIBLE) {
        return {
          price_toman: toman,
          previous_price: null,
          source: 'nobitex:TONUSDT+USDTIRR',
          status: 'ok',
          is_valid: true,
          last_updated: now,
        };
      }
    }

    return { price_toman: 0, previous_price: null, source: 'nobitex', status: 'error', is_valid: false, last_updated: now };
  } catch (err) {
    console.error('[gram] fetch error', err);
    return {
      price_toman: 0,
      previous_price: null,
      source: 'nobitex',
      status: 'error',
      is_valid: false,
      last_updated: now,
    };
  }
}

interface GramCurrentRow {
  price_toman: number;
  previous_price: number | null;
  source: string;
  status: string;
  is_valid: number;
  last_updated: number;
}

/**
 * Persist a fetched GRAM rate. Only a *valid* fresh value updates the current
 * snapshot; otherwise the last valid rate is kept and status is marked stale/error.
 * Returns the resulting current snapshot.
 */
export async function storeGramRate(env: WorkerEnv, result: GramFetchResult): Promise<GramFetchResult> {
  const cur = await first<GramCurrentRow>(env, 'SELECT * FROM gram_rate_current WHERE id = 1');

  if (result.is_valid && result.price_toman > 0) {
    const previous = cur ? cur.price_toman : null;

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO gram_rate_history (price_toman, source, status, is_valid, created_at) VALUES (?, ?, 'ok', 1, ?)`,
      ).bind(result.price_toman, result.source, result.last_updated),
      env.DB.prepare(
        `INSERT INTO gram_rate_current (id, price_toman, previous_price, source, status, is_valid, last_updated)
         VALUES (1, ?, ?, ?, 'ok', 1, ?)
         ON CONFLICT(id) DO UPDATE SET
           price_toman = excluded.price_toman,
           previous_price = excluded.previous_price,
           source = excluded.source,
           status = excluded.status,
           is_valid = excluded.is_valid,
           last_updated = excluded.last_updated`,
      ).bind(result.price_toman, previous, result.source, result.last_updated),
    ]);

    return { ...result, previous_price: previous };
  }

  // source failed — keep last valid, mark error, log the failed attempt
  if (cur && cur.is_valid) {
    await run(env,
      `INSERT INTO gram_rate_history (price_toman, source, status, is_valid, created_at) VALUES (?, ?, 'error', 0, ?)`,
      cur.price_toman, result.source, result.last_updated);
    return {
      price_toman: cur.price_toman,
      previous_price: cur.previous_price,
      source: cur.source,
      status: 'error',
      is_valid: false,
      last_updated: cur.last_updated,
    };
  }
  return result;
}

/** Get the current GRAM snapshot (fallback to last valid in history). */
export async function getCurrentGramRate(env: WorkerEnv): Promise<GramFetchResult | null> {
  const cur = await first<GramCurrentRow>(env, 'SELECT * FROM gram_rate_current WHERE id = 1');
  if (cur) {
    return {
      price_toman: cur.price_toman,
      previous_price: cur.previous_price,
      source: cur.source,
      status: cur.status as 'ok' | 'stale' | 'error',
      is_valid: !!cur.is_valid,
      last_updated: cur.last_updated,
    };
  }
  const last = await first<{ price_toman: number; source: string; created_at: number }>(env,
    'SELECT * FROM gram_rate_history WHERE is_valid = 1 ORDER BY created_at DESC LIMIT 1');
  if (last) {
    return {
      price_toman: last.price_toman,
      previous_price: null,
      source: last.source,
      status: 'ok',
      is_valid: true,
      last_updated: last.created_at,
    };
  }
  return null;
}

/** Manual override of the GRAM rate (admin action). */
export async function setGramRateManual(env: WorkerEnv, priceToman: number): Promise<GramFetchResult> {
  const now = Math.floor(Date.now() / 1000);
  const cur = await first<{ price_toman: number }>(env, 'SELECT price_toman FROM gram_rate_current WHERE id = 1');
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO gram_rate_history (price_toman, source, status, is_valid, created_at) VALUES (?, 'manual', 'ok', 1, ?)`,
    ).bind(priceToman, now),
    env.DB.prepare(
      `INSERT INTO gram_rate_current (id, price_toman, previous_price, source, status, is_valid, last_updated)
       VALUES (1, ?, ?, 'manual', 'ok', 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         price_toman = excluded.price_toman,
         previous_price = excluded.previous_price,
         source = excluded.source,
         status = excluded.status,
         is_valid = excluded.is_valid,
         last_updated = excluded.last_updated`,
    ).bind(priceToman, cur ? cur.price_toman : null, now),
  ]);
  return { price_toman: priceToman, previous_price: cur ? cur.price_toman : null, source: 'manual', status: 'ok', is_valid: true, last_updated: now };
}

export async function gramHistory(env: WorkerEnv, limit = 50): Promise<unknown[]> {
  return all(env,
    `SELECT * FROM gram_rate_history ORDER BY created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}`);
}
