/**
 * Wallet top-ups: a customer's request, the daily limit, and the admin decision.
 *
 * Limit: DAILY_TOPUP_LIMIT_TOMAN per customer per Iran calendar day. Iran is
 * UTC+3:30 with no daylight saving, so the day boundary is 00:00 Tehran time.
 * Pending and approved requests count; rejected ones do not.
 */
import type { WorkerEnv } from '../types.js';
import { genId } from './crypto.js';
import { all, first, run } from '../db/d1.js';
import { creditBalance } from '../db/queries.js';

export const DAILY_TOPUP_LIMIT_TOMAN = 1_000_000;

const IRAN_OFFSET_MS = 3.5 * 60 * 60 * 1000;

export type TopupStatus = 'pending' | 'approved' | 'rejected';

export interface TopupRow {
  id: string;
  telegram_id: number;
  amount_toman: number;
  day: string;
  status: TopupStatus;
  created_at: number;
  decided_at: number | null;
}

/** Iran calendar date, e.g. "2026-12-31". */
export function iranDay(nowMs: number = Date.now()): string {
  return new Date(nowMs + IRAN_OFFSET_MS).toISOString().slice(0, 10);
}

export async function topupUsedToday(env: WorkerEnv, telegramId: number, nowMs: number = Date.now()): Promise<number> {
  const row = await first<{ total: number }>(env,
    "SELECT COALESCE(SUM(amount_toman), 0) AS total FROM wallet_topups WHERE telegram_id = ? AND day = ? AND status <> 'rejected'",
    telegramId, iranDay(nowMs));
  return Number(row?.total ?? 0);
}

export async function remainingTopupToday(env: WorkerEnv, telegramId: number, nowMs: number = Date.now()): Promise<number> {
  return Math.max(0, DAILY_TOPUP_LIMIT_TOMAN - await topupUsedToday(env, telegramId, nowMs));
}

/**
 * Create a pending top-up request. Returns null (and records nothing) when the
 * amount is not positive or would pass today's limit.
 */
export async function createTopupRequest(
  env: WorkerEnv,
  telegramId: number,
  amountToman: number,
  nowMs: number = Date.now(),
): Promise<TopupRow | null> {
  if (!(amountToman > 0)) return null;
  if (amountToman > await remainingTopupToday(env, telegramId, nowMs)) return null;
  const id = genId('top');
  const created = Math.floor(nowMs / 1000);
  await run(env,
    "INSERT INTO wallet_topups (id, telegram_id, amount_toman, day, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
    id, telegramId, amountToman, iranDay(nowMs), created);
  return { id, telegram_id: telegramId, amount_toman: amountToman, day: iranDay(nowMs), status: 'pending', created_at: created, decided_at: null };
}

export async function getTopup(env: WorkerEnv, id: string): Promise<TopupRow | null> {
  return first<TopupRow>(env, 'SELECT * FROM wallet_topups WHERE id = ?', id);
}

/**
 * Approve a pending request and credit the wallet. Returns 'approved', or
 * 'already' when the request was decided before, or 'missing'.
 */
export async function approveTopup(env: WorkerEnv, id: string, nowMs: number = Date.now()): Promise<'approved' | 'already' | 'missing'> {
  const row = await getTopup(env, id);
  if (!row) return 'missing';
  if (row.status !== 'pending') return 'already';
  // Guard on status so two taps cannot credit twice.
  const res = await env.DB.prepare(
    "UPDATE wallet_topups SET status = 'approved', decided_at = ? WHERE id = ? AND status = 'pending'",
  ).bind(Math.floor(nowMs / 1000), id).run();
  if (Number((res as unknown as { meta?: { changes?: number } }).meta?.changes ?? 0) !== 1) return 'already';
  await creditBalance(env, row.telegram_id, row.amount_toman);
  return 'approved';
}

/** Reject a pending request. Returns 'rejected', 'already', or 'missing'. */
export async function rejectTopup(env: WorkerEnv, id: string, nowMs: number = Date.now()): Promise<'rejected' | 'already' | 'missing'> {
  const row = await getTopup(env, id);
  if (!row) return 'missing';
  if (row.status !== 'pending') return 'already';
  const res = await env.DB.prepare(
    "UPDATE wallet_topups SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'pending'",
  ).bind(Math.floor(nowMs / 1000), id).run();
  if (Number((res as unknown as { meta?: { changes?: number } }).meta?.changes ?? 0) !== 1) return 'already';
  return 'rejected';
}

export async function listPendingTopups(env: WorkerEnv): Promise<TopupRow[]> {
  return all<TopupRow>(env, "SELECT * FROM wallet_topups WHERE status = 'pending' ORDER BY created_at");
}
