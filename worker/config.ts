/**
 * Runtime configuration & store-settings accessor.
 * Store settings live in D1 (editable from the admin panel). Defaults come
 * from wrangler.toml [vars] so the Worker is usable before any admin edits.
 */
import type { StoreSettings, WorkerEnv } from './types.js';
import { all, run } from './db/d1.js';

const DEFAULTS: StoreSettings = {
  gram_min_buy: 1.4,
  gram_transfer_fee: 0.04,
  price_update_minutes: 5,
  shop_name: 'Shahr Stars',
  shop_tagline: 'فروشگاه هوشمند خدمات تلگرام',
};

/** Read all store settings, falling back to defaults for missing keys. */
export async function getSettings(env: WorkerEnv): Promise<StoreSettings> {
  const rows = await all<{ key: string; value: string }>(env, 'SELECT key, value FROM settings');

  const map = new Map<string, string>(rows.map((r) => [r.key, r.value]));

  const readNum = (k: keyof StoreSettings, d: number): number => {
    const v = map.get(k);
    const n = v === undefined ? NaN : Number(v);
    return Number.isFinite(n) ? n : d;
  };

  return {
    gram_min_buy: readNum('gram_min_buy', DEFAULTS.gram_min_buy),
    gram_transfer_fee: readNum('gram_transfer_fee', DEFAULTS.gram_transfer_fee),
    price_update_minutes: readNum('price_update_minutes', DEFAULTS.price_update_minutes),
    shop_name: map.get('shop_name') ?? DEFAULTS.shop_name,
    shop_tagline: map.get('shop_tagline') ?? DEFAULTS.shop_tagline,
  };
}

/** Persist a single setting (used by admin panel). */
export async function setSetting(env: WorkerEnv, key: string, value: string): Promise<void> {
  await run(env,
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key, value, Math.floor(Date.now() / 1000));
}

/** Feature flags / base URLs resolved from env with sane defaults. */
export function fragmentBaseUrl(env: WorkerEnv): string {
  return (env as unknown as { FRAGMENT_BASE_URL?: string }).FRAGMENT_BASE_URL
    || 'https://fragment.com';
}

export function nobitexBaseUrl(env: WorkerEnv): string {
  return (env as unknown as { NOBITEX_BASE_URL?: string }).NOBITEX_BASE_URL
    || 'https://apiv2.nobitex.ir';
}

/** Secret getter that never throws — returns '' when unset. */
export function secret(env: WorkerEnv, name: string): string {
  return (env as unknown as Record<string, string | undefined>)[name] || '';
}
