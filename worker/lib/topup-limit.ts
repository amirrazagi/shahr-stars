/**
 * Daily wallet top-up limit per customer.
 *
 * The limit resets at 00:00 Iran time. Iran is UTC+3:30 with no daylight
 * saving, so the day is computed with a fixed offset.
 */
import type { WorkerEnv } from '../types.js';
import { genId } from './crypto.js';

export const DAILY_TOPUP_LIMIT_TOMAN = 1_000_000;

const IRAN_OFFSET_MS = 3.5 * 60 * 60 * 1000;

/** Iran calendar date, e.g. "2026-12-31". */
export function iranDay(nowMs: number = Date.now()): string {
  return new Date(nowMs + IRAN_OFFSET_MS).toISOString().slice(0, 10);
}

export async function topupUsedToday(env: WorkerEnv, telegramId: number, nowMs: number = Date.now()): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COALESCE(SUM(amount_toman), 0) AS total FROM wallet_topups WHERE telegram_id = ? AND day = ?',
  ).bind(telegramId, iranDay(nowMs)).first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function remainingTopupToday(env: WorkerEnv, telegramId: number, nowMs: number = Date.now()): Promise<number> {
  return Math.max(0, DAILY_TOPUP_LIMIT_TOMAN - await topupUsedToday(env, telegramId, nowMs));
}

/** Record a top-up. Returns false (and records nothing) if it would pass today's limit. */
export async function recordTopup(
  env: WorkerEnv,
  telegramId: number,
  amountToman: number,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!(amountToman > 0)) return false;
  if (amountToman > await remainingTopupToday(env, telegramId, nowMs)) return false;
  await env.DB.prepare(
    'INSERT INTO wallet_topups (id, telegram_id, amount_toman, day, created_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(genId('top'), telegramId, amountToman, iranDay(nowMs), Math.floor(nowMs / 1000)).run();
  return true;
}
