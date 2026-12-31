/**
 * GRAM rate — manual only.
 *
 * The shop owner sets the GRAM price (toman per gram) by hand, from the web
 * panel or the Telegram admin panel. There is no external price feed: every
 * change is stored in `gram_rate_current` (one row) and appended to
 * `gram_rate_history`.
 */
import type { WorkerEnv } from '../types.js';
import { all, first } from '../db/d1.js';

/** Snapshot of the current GRAM price. */
export interface GramFetchResult {
  price_toman: number;
  previous_price: number | null;
  source: string;
  status: 'ok' | 'stale' | 'error';
  is_valid: boolean;
  last_updated: number;
}

interface GramCurrentRow {
  price_toman: number;
  previous_price: number | null;
  source: string;
  status: string;
  is_valid: number;
  last_updated: number;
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

/** Set the GRAM price manually (toman per gram). */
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
