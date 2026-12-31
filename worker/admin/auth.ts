/**
 * Admin authentication: password (PBKDF2) + session tokens in KV.
 * The admin password hash is created on first run from the
 * ADMIN_BOOTSTRAP_PASSWORD secret and stored in D1 settings. It is never
 * exposed. A fixed ADMIN_API_TOKEN secret is also supported as a bearer.
 */
import type { WorkerEnv } from '../types.js';
import { getSettings, setSetting, secret } from '../config.js';
import { hashPassword, verifyPassword, randomToken } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';
import { first } from '../db/d1.js';

const ADMIN_KEY = 'admin_password_hash';
const sessionKey = (token: string) => `admin:session:${token}`;

interface Session { admin: string; createdAt: number; }

/** Ensure an admin password exists; bootstrap from the secret on first run. */
export async function ensureAdminCredential(env: WorkerEnv): Promise<void> {
  const settings = await getSettings(env);
  void settings;
  const row = await first<{ value: string }>(env, 'SELECT value FROM settings WHERE key = ?', ADMIN_KEY);
  if (row && row.value) return;
  const boot = secret(env, 'ADMIN_BOOTSTRAP_PASSWORD');
  if (!boot) {
    console.warn('[auth] ADMIN_BOOTSTRAP_PASSWORD not set — admin login unavailable until set as a Cloudflare Secret.');
    return;
  }
  const hash = await hashPassword(boot);
  await setSetting(env, ADMIN_KEY, hash);
}

export async function login(env: WorkerEnv, password: string): Promise<string> {
  const row = await first<{ value: string }>(env, 'SELECT value FROM settings WHERE key = ?', ADMIN_KEY);
  if (!row || !row.value) {
    throw new HttpError('ادمین هنوز اولیه‌سازی نشده است', 401);
  }
  const ok = await verifyPassword(password, row.value);
  if (!ok) throw new HttpError('نام کاربری یا رمز عبور اشتباه است', 401);
  const token = randomToken(32);
  const session: Session = { admin: 'admin', createdAt: Math.floor(Date.now() / 1000) };
  await env.CACHE.put(sessionKey(token), JSON.stringify(session), { expirationTtl: 60 * 60 * 24 * 7 });
  return token;
}

export async function logout(env: WorkerEnv, token: string): Promise<void> {
  await env.CACHE.delete(sessionKey(token));
}

export function extractToken(req: Request): string | null {
  const auth = req.headers.get('authorization');
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7);
  const header = req.headers.get('x-admin-token');
  if (header) return header;
  const cookie = req.headers.get('cookie') ?? '';
  const match = cookie.match(/admin_session=([^;]+)/);
  if (match) return match[1];
  return null;
}

/** Verify a request is authorized. Returns true or throws HttpError(401). */
export async function requireAuth(env: WorkerEnv, req: Request): Promise<void> {
  // Fixed API token (if configured) takes precedence.
  const apiToken = secret(env, 'ADMIN_API_TOKEN');
  if (apiToken) {
    const provided = req.headers.get('x-admin-token') ?? '';
    if (provided && provided === apiToken) return;
  }
  const token = extractToken(req);
  if (!token) throw new HttpError('عدم احراز هویت', 401);
  const session = await env.CACHE.get<Session>(sessionKey(token), 'json');
  if (!session) throw new HttpError('عدم احراز هویت یا session منقضی', 401);
}

export async function changePassword(env: WorkerEnv, oldPassword: string, newPassword: string): Promise<void> {
  const row = await first<{ value: string }>(env, 'SELECT value FROM settings WHERE key = ?', ADMIN_KEY);
  if (!row || !row.value) throw new HttpError('ادمین هنوز اولیه‌سازی نشده', 401);
  const ok = await verifyPassword(oldPassword, row.value);
  if (!ok) throw new HttpError('رمز عبور فعلی اشتباه است', 401);
  const hash = await hashPassword(newPassword);
  await setSetting(env, ADMIN_KEY, hash);
}
