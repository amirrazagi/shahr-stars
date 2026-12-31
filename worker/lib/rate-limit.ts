/**
 * Simple in-KV rate limiter (fixed-window counter).
 * Keyed by an arbitrary string; uses the CACHE KV namespace.
 */
import type { WorkerEnv } from '../types.js';

interface Count {
  count: number;
  resetAt: number;
}

export async function rateLimit(
  env: WorkerEnv,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
  const now = Math.floor(Date.now() / 1000);
  const resetAt = Math.ceil(now / windowSeconds) * windowSeconds;
  const kvKey = `rl:${key}:${Math.floor(now / windowSeconds)}`;

  let rec = await env.CACHE.get<Count>(kvKey, 'json');
  if (!rec) {
    rec = { count: 0, resetAt };
  }
  rec.count += 1;
  await env.CACHE.put(kvKey, JSON.stringify(rec), { expirationTtl: windowSeconds + 60 });

  return {
    allowed: rec.count <= limit,
    remaining: Math.max(0, limit - rec.count),
    resetAt,
  };
}

/** Token-bucket-ish daily counter for admin actions. */
export async function dailyCounter(env: WorkerEnv, key: string): Promise<number> {
  const day = new Date().toISOString().slice(0, 10);
  const kvKey = `daily:${key}:${day}`;
  const rec = await env.CACHE.get<Count>(kvKey, 'json');
  const count = rec ? rec.count : 0;
  await env.CACHE.put(kvKey, JSON.stringify({ count: count + 1, resetAt: 0 }), {
    expirationTtl: 86400 + 60,
  });
  return count + 1;
}
