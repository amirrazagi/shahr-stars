/**
 * Runtime configuration & store-settings accessor.
 * Store settings live in D1 (editable from the admin panel). Defaults come
 * from wrangler.toml [vars] so the Worker is usable before any admin edits.
 */
import type { StoreSettings, WorkerEnv } from './types.js';
import { all, first, run } from './db/d1.js';

const DEFAULTS: StoreSettings = {
  shop_name: 'Shahr Stars',
  shop_tagline: 'فروشگاه هوشمند خدمات تلگرام',
  topup_card_number: '',
  topup_card_holder: '',
  topup_min_toman: 50000,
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
    shop_name: map.get('shop_name') ?? DEFAULTS.shop_name,
    shop_tagline: map.get('shop_tagline') ?? DEFAULTS.shop_tagline,
    topup_card_number: map.get('topup_card_number') ?? DEFAULTS.topup_card_number,
    topup_card_holder: map.get('topup_card_holder') ?? DEFAULTS.topup_card_holder,
    topup_min_toman: readNum('topup_min_toman', DEFAULTS.topup_min_toman),
  };
}

/** Persist a single setting (used by admin panel). */
export async function setSetting(env: WorkerEnv, key: string, value: string): Promise<void> {
  await run(env,
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key, value, Math.floor(Date.now() / 1000));
}

/** Settings key for the price of ONE Telegram Star, in toman (set by the admin). */
export const STARS_PRICE_KEY = 'stars_unit_price_toman';

/** Price of one Star in toman. 0 means not set yet. */
export async function getStarsUnitPrice(env: WorkerEnv): Promise<number> {
  const row = await first<{ value: string }>(env, 'SELECT value FROM settings WHERE key = ?', STARS_PRICE_KEY);
  const n = row ? Number(row.value) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Settings key for the cost of ONE Star in toman (what the shop pays). Set by the admin. */
export const STARS_COST_KEY = 'stars_unit_cost_toman';

/** Cost of one Star in toman. 0 means not set yet. */
export async function getStarsUnitCost(env: WorkerEnv): Promise<number> {
  const row = await first<{ value: string }>(env, 'SELECT value FROM settings WHERE key = ?', STARS_COST_KEY);
  const n = row ? Number(row.value) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Settings key for the channel users must join before using the bot ('' = off). */
export const REQUIRED_CHANNEL_KEY = 'required_channel';

/** The required channel as '@username', or '' when the gate is off. */
export async function getRequiredChannel(env: WorkerEnv): Promise<string> {
  const row = await first<{ value: string }>(env, 'SELECT value FROM settings WHERE key = ?', REQUIRED_CHANNEL_KEY);
  return row?.value?.trim() ?? '';
}

/** Settings key: JSON list of required channels, each '@username'. */
export const REQUIRED_CHANNELS_KEY = 'required_channels';

/** Most channels a customer can be asked to join (each one is a Telegram call per check). */
export const MAX_REQUIRED_CHANNELS = 5;

/**
 * The required channels. Reads the list; when it has never been saved, falls back
 * to the older single-channel setting.
 */
export async function getRequiredChannels(env: WorkerEnv): Promise<string[]> {
  const row = await first<{ value: string }>(env, 'SELECT value FROM settings WHERE key = ?', REQUIRED_CHANNELS_KEY);
  if (!row) {
    const legacy = await getRequiredChannel(env);
    return legacy ? [legacy] : [];
  }
  try {
    const list: unknown = JSON.parse(row.value);
    return Array.isArray(list) ? list.filter((c): c is string => typeof c === 'string' && c.startsWith('@')) : [];
  } catch {
    return [];
  }
}

export async function setRequiredChannels(env: WorkerEnv, channels: string[]): Promise<void> {
  await setSetting(env, REQUIRED_CHANNELS_KEY, JSON.stringify(channels));
}

/** Secret getter that never throws — returns '' when unset. */
export function secret(env: WorkerEnv, name: string): string {
  return (env as unknown as Record<string, string | undefined>)[name] || '';
}
