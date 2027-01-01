/**
 * Mandatory channels. When the owner has set channels, customers must be
 * members of all of them before the bot serves them. The owner is always exempt.
 * Membership is checked live with getChatMember; if Telegram cannot answer
 * (for example the bot is not an admin of the channel) the customer is let
 * through and the event is logged.
 */
import type { WorkerEnv } from '../types.js';
import { getRequiredChannels } from '../config.js';
import { bold, getChatMemberStatus } from './api.js';

export const GATE_CHECK_DATA = 'gate:check';

const MEMBER_STATUSES = new Set(['creator', 'administrator', 'member']);

/** Accepts @name, name, t.me/name or https://t.me/name. Returns '@name' or null. */
export function normalizeChannel(raw: string): string | null {
  const name = raw.trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.)?t\.me\//i, '')
    .replace(/\/+$/, '')
    .replace(/^@/, '');
  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(name)) return null;
  return `@${name}`;
}

const channelLink = (channel: string): string => `https://t.me/${channel.slice(1)}`;

/** Whether the bot can read the channel at all (used when the owner sets it). */
export async function botCanReadChannel(env: WorkerEnv, channel: string, userId: number): Promise<boolean> {
  return (await getChatMemberStatus(env, channel, userId)) !== null;
}

/**
 * The gate message for a customer who has not joined every required channel, or
 * null when the customer may use the bot. Each missing channel gets its own join button.
 */
export async function gateFor(env: WorkerEnv, userId: number): Promise<{ text: string; kb: unknown } | null> {
  const channels = await getRequiredChannels(env);
  if (channels.length === 0) return null;
  const missing: string[] = [];
  for (const channel of channels) {
    const status = await getChatMemberStatus(env, channel, userId);
    if (status === null) {
      console.warn('[gate] membership check failed for', channel, '; letting the customer through');
      continue;
    }
    if (!MEMBER_STATUSES.has(status)) missing.push(channel);
  }
  if (missing.length === 0) return null;
  const list = missing.map((c) => `▪️ ${c}`).join('\n');
  return {
    text: bold(`📢 برای استفاده از ربات، ابتدا در کانال‌های زیر عضو شوید:\n${list}\n\nبعد از عضویت، دکمه «✅ عضو شدم» را بزنید.`),
    kb: {
      inline_keyboard: [
        ...missing.map((c) => [{ text: `📢 ورود به ${c}`, url: channelLink(c) }]),
        [{ text: '✅ عضو شدم', callback_data: GATE_CHECK_DATA }],
      ],
    },
  };
}
