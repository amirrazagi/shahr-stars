/**
 * Typed D1 wrappers. Cloudflare D1's native `.get()` does not exist — the
 * single-row method is `.first()`, and `.all()` returns a `D1Result` whose
 * rows live under `.results`. These helpers give clean, typed access.
 */
import type { WorkerEnv } from '../types.js';

export async function all<T = Record<string, unknown>>(
  env: WorkerEnv, sql: string, ...params: unknown[]
): Promise<T[]> {
  const res = await env.DB.prepare(sql).bind(...params).all<T>();
  return (res.results ?? []) as T[];
}

export async function first<T = Record<string, unknown>>(
  env: WorkerEnv, sql: string, ...params: unknown[]
): Promise<T | null> {
  return env.DB.prepare(sql).bind(...params).first<T>();
}

export async function run(
  env: WorkerEnv, sql: string, ...params: unknown[]
): Promise<{ success: boolean; meta?: unknown }> {
  const res = await env.DB.prepare(sql).bind(...params).run();
  return { success: true, meta: res };
}

/** Run multiple statements in a transaction (best-effort; D1 supports batch). */
export async function batch(
  env: WorkerEnv, statements: string[],
): Promise<void> {
  const prepped = statements.map((s) => env.DB.prepare(s));
  await env.DB.batch(prepped);
}
