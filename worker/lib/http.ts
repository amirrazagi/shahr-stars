/**
 * HTTP response helpers for JSON APIs.
 */
import type { ApiResult } from '../types.js';

export function ok<T>(data: T): Response {
  return Response.json({ ok: true, data } satisfies ApiResult<T>);
}

export function fail(error: string, code?: string, status = 400): Response {
  return Response.json(
    { ok: false, error, code } satisfies ApiResult,
    { status },
  );
}

/** Parse a JSON request body with a hard size limit. */
export async function readJson<T = unknown>(req: Request, maxBytes = 1 << 20): Promise<T> {
  const len = req.headers.get('content-length');
  if (len && Number(len) > maxBytes) {
    throw new HttpError('Payload too large', 413);
  }
  const text = await req.text();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError('Invalid JSON body', 400);
  }
}

/** Validate a header value for timing-safe comparison. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export class HttpError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
    this.name = 'HttpError';
  }
}

/** Fetch with timeout + JSON parsing, returning null on failure (non-throwing). */
export async function fetchJson(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10000,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
