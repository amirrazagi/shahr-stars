/**
 * Input validation helpers used across the admin API and bot flow.
 * All return booleans or throw HttpError for clear, safe failures.
 */
import { HttpError } from './http.js';

export function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

export function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Coerce to a finite number or throw. */
export function toNum(v: unknown, field: string, opts: { min?: number; max?: number } = {}): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (typeof v === 'boolean' || v === null || v === undefined || !Number.isFinite(n)) {
    throw new HttpError(`字段 ${field} باید عددی باشد`, 400);
  }
  if (opts.min !== undefined && n < opts.min) {
    throw new HttpError(`字段 ${field} نباید کمتر از ${opts.min} باشد`, 400);
  }
  if (opts.max !== undefined && n > opts.max) {
    throw new HttpError(`字段 ${field} نباید بیشتر از ${opts.max} باشد`, 400);
  }
  return n;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** Validate a Telegram username (with or without leading @). */
export function normalizeUsername(v: string): string {
  const u = v.trim();
  if (!u) throw new HttpError('نام کاربری صحیح نیست', 400);
  return u.startsWith('@') ? u : `@${u}`;
}

/** Strict whitelist check for profit method. */
export function isProfitMethod(v: unknown): v is 'percent' | 'fixed' | 'tiered' | 'manual' {
  return v === 'percent' || v === 'fixed' || v === 'tiered' || v === 'manual';
}

/** Strict whitelist check for cost source. */
export function isCostSource(v: unknown): v is 'fragment' | 'manual' | 'stars' | 'labor' | 'gram' | 'reaction' {
  return ['fragment', 'manual', 'stars', 'labor', 'gram', 'reaction'].includes(v as string);
}

/** Ensure a string is safe for SQL via parameter binding (always used with ?). */
export function safeString(v: unknown, max = 5000): string {
  if (typeof v !== 'string') throw new HttpError('فرمت نامعتبر', 400);
  return v.slice(0, max);
}

/** Validate and sanitize a decimal amount (gram / money). */
export function toDecimal(v: unknown, field: string, opts: { min?: number; max?: number; precision?: number } = {}): number {
  const n = toNum(v, field, opts);
  const p = opts.precision ?? 8;
  return Number(n.toFixed(p));
}
