/**
 * Single-owner authorization for Telegram-facing admin features.
 *
 * The store has exactly ONE admin: the person whose numeric Telegram user ID
 * is stored in the `ADMIN_TELEGRAM_ID` Cloudflare Secret. The ID is a secret
 * because it is the sole gate for the bot's admin commands — it is never shown
 * to other users and never written to the database or logs in plain form.
 *
 * The web admin panel keeps its own password/session auth (see admin/auth.ts);
 * this module covers the Telegram side.
 */
import type { WorkerEnv } from '../types.js';

/** Read and validate the owner's numeric Telegram ID from the secret. */
export function adminTelegramId(env: WorkerEnv): number | null {
  const raw = (env as unknown as Record<string, string | undefined>).ADMIN_TELEGRAM_ID?.trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** True only when `id` is exactly the configured owner ID. */
export function isAdminTelegram(env: WorkerEnv, id: number | string | null | undefined): boolean {
  const admin = adminTelegramId(env);
  if (admin === null) return false;
  const n = typeof id === 'number' ? id : Number(id);
  return Number.isFinite(n) && n === admin;
}

/** Stable label used in admin_logs for actions performed from Telegram. */
export function adminLogLabel(telegramId: number | string): string {
  return `tg:${telegramId}`;
}
