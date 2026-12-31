/**
 * Mandatory channel. When the owner has set a channel, customers must be
 * members of it before the bot serves them. The owner is always exempt.
 * Membership is checked live with getChatMember; if Telegram cannot answer
 * (for example the bot is not an admin of the channel) the customer is let
 * through and the event is logged.
 */
import type { WorkerEnv } from '../types.js';
import { getRequiredChannel } from '../config.js';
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
 * The gate message to show a customer who has not joined the required channel,
 * or null when the customer may use the bot.
 */
export async function gateFor(env: WorkerEnv, userId: number): Promise<{ text: string; kb: unknown } | null> {
  const channel = await getRequiredChannel(env);
  if (!channel) return null;
  const status = await getChatMemberStatus(env, channel, userId);
  if (status === null) {
    console.warn('[gate] membership check failed; letting the customer through');
    return null;
  }
  if (MEMBER_STATUSES.has(status)) return null;
  return {
    text: bold(`📢 برای استفاده از ربات، ابتدا در کانال ما عضو شوید:\n${channel}\n\nبعد از عضویت، دکمه «✅ عضو شدم» را بزنید.`),
    kb: {
      inline_keyboard: [
        [{ text: '📢 ورود به کانال', url: channelLink(channel) }],
        [{ text: '✅ عضو شدم', callback_data: GATE_CHECK_DATA }],
      ],
    },
  };
}
