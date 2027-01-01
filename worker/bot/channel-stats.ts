/**
 * Channel tracking for the mandatory channels: joins and leaves (from Telegram's
 * chat_member updates), campaign invite links, and the statistics shown in the
 * admin panel's channel section. Nothing here sends messages on its own; the
 * admin reads everything from the panel.
 */
import type { WorkerEnv } from '../types.js';
import { all, first, run } from '../db/d1.js';
import { genId } from '../lib/crypto.js';
import {
  createChatInviteLink, escHtml, getChatMemberCount, revokeChatInviteLink,
} from './api.js';
import { fmt, home } from './admin-ui.js';

/** The part of a Telegram chat_member update this module reads. */
export interface ChatMemberUpdate {
  chat: { id: number; username?: string };
  old_chat_member: { status: string; user: { id: number } };
  new_chat_member: { status: string; user: { id: number } };
  invite_link?: { invite_link?: string };
}

const IN_CHANNEL = new Set(['creator', 'administrator', 'member']);
const DAY = 86400;
const TEHRAN_OFFSET = 3.5 * 3600;
const nowSec = (): number => Math.floor(Date.now() / 1000);

/** Start of the current day in Iran time (UTC+3:30), as Unix seconds. */
export function tehranDayStart(ts: number): number {
  return Math.floor((ts + TEHRAN_OFFSET) / DAY) * DAY - TEHRAN_OFFSET;
}

const whenTehran = (ts: number): string =>
  new Date(ts * 1000).toLocaleString('fa-IR-u-nu-latn', { timeZone: 'Asia/Tehran' });

/** 'join' when the user became a member, 'leave' when they stopped being one, else null. */
export function membershipEvent(cm: ChatMemberUpdate): 'join' | 'leave' | null {
  const was = IN_CHANNEL.has(cm.old_chat_member?.status);
  const now = IN_CHANNEL.has(cm.new_chat_member?.status);
  if (!was && now) return 'join';
  if (was && !now) return 'leave';
  return null;
}

/** Store a join or leave. Returns false for changes that are not a join or leave. */
export async function recordChannelEvent(env: WorkerEnv, cm: ChatMemberUpdate): Promise<boolean> {
  const event = membershipEvent(cm);
  if (!event) return false;
  const userId = cm.new_chat_member?.user?.id ?? cm.old_chat_member?.user?.id;
  if (!userId) return false;
  const username = cm.chat.username ? `@${cm.chat.username}` : null;
  const link = event === 'join' ? (cm.invite_link?.invite_link ?? null) : null;
  await run(env,
    'INSERT INTO channel_events (id, chat_id, chat_username, user_id, event, invite_link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    genId('ce'), String(cm.chat.id), username, userId, event, link, nowSec());
  return true;
}

// ── Counts ──────────────────────────────────────────────────────────────

export interface Counts { join: number; leave: number }
export interface ChannelCounts { today: Counts; week: Counts; month: Counts; all: Counts }

export async function channelCounts(env: WorkerEnv, channel: string): Promise<ChannelCounts> {
  const t = nowSec();
  const from = { today: tehranDayStart(t), week: t - 7 * DAY, month: t - 30 * DAY };
  const r = await first<Record<string, number | null>>(env,
    `SELECT
       COALESCE(SUM(CASE WHEN event = 'join'  AND created_at >= ? THEN 1 ELSE 0 END), 0) AS tj,
       COALESCE(SUM(CASE WHEN event = 'leave' AND created_at >= ? THEN 1 ELSE 0 END), 0) AS tl,
       COALESCE(SUM(CASE WHEN event = 'join'  AND created_at >= ? THEN 1 ELSE 0 END), 0) AS wj,
       COALESCE(SUM(CASE WHEN event = 'leave' AND created_at >= ? THEN 1 ELSE 0 END), 0) AS wl,
       COALESCE(SUM(CASE WHEN event = 'join'  AND created_at >= ? THEN 1 ELSE 0 END), 0) AS mj,
       COALESCE(SUM(CASE WHEN event = 'leave' AND created_at >= ? THEN 1 ELSE 0 END), 0) AS ml,
       COALESCE(SUM(CASE WHEN event = 'join'  THEN 1 ELSE 0 END), 0) AS aj,
       COALESCE(SUM(CASE WHEN event = 'leave' THEN 1 ELSE 0 END), 0) AS al
     FROM channel_events WHERE lower(chat_username) = lower(?)`,
    from.today, from.today, from.week, from.week, from.month, from.month, channel);
  const n = (k: string): number => Number(r?.[k] ?? 0);
  return {
    today: { join: n('tj'), leave: n('tl') },
    week: { join: n('wj'), leave: n('wl') },
    month: { join: n('mj'), leave: n('ml') },
    all: { join: n('aj'), leave: n('al') },
  };
}

// ── Campaign links ──────────────────────────────────────────────────────

export interface LinkRow { id: string; name: string; url: string; revoked: boolean; joined: number; stillIn: number }

/**
 * Per campaign link: how many joined through it, and how many of those are still
 * members (their latest event is a join through that link). Also the number of
 * joins that did not come through a campaign link.
 */
export async function linkStats(env: WorkerEnv, channel: string): Promise<{ links: LinkRow[]; direct: number }> {
  const links = await all<{ id: string; name: string; url: string; is_revoked: number }>(env,
    'SELECT id, name, url, is_revoked FROM channel_invite_links WHERE lower(channel) = lower(?) ORDER BY created_at DESC LIMIT 10',
    channel);
  const events = await all<{ user_id: number; event: string; invite_link: string | null }>(env,
    'SELECT user_id, event, invite_link FROM channel_events WHERE lower(chat_username) = lower(?) ORDER BY created_at, rowid',
    channel);
  const joinsBy = new Map<string, number>();
  const lastBy = new Map<number, { event: string; link: string | null }>();
  let direct = 0;
  for (const e of events) {
    lastBy.set(e.user_id, { event: e.event, link: e.invite_link });
    if (e.event !== 'join') continue;
    if (e.invite_link) joinsBy.set(e.invite_link, (joinsBy.get(e.invite_link) ?? 0) + 1);
    else direct++;
  }
  const stillBy = new Map<string, number>();
  for (const v of lastBy.values()) {
    if (v.event === 'join' && v.link) stillBy.set(v.link, (stillBy.get(v.link) ?? 0) + 1);
  }
  return {
    direct,
    links: links.map((l) => ({
      id: l.id, name: l.name, url: l.url, revoked: !!l.is_revoked,
      joined: joinsBy.get(l.url) ?? 0, stillIn: stillBy.get(l.url) ?? 0,
    })),
  };
}

async function linkNames(env: WorkerEnv, channel: string): Promise<Map<string, string>> {
  const rows = await all<{ url: string; name: string }>(env,
    'SELECT url, name FROM channel_invite_links WHERE lower(channel) = lower(?)', channel);
  return new Map(rows.map((r) => [r.url, r.name]));
}

/** Create a campaign link in the channel and remember it. Returns the URL, or null when Telegram refuses. */
export async function createCampaignLink(env: WorkerEnv, channel: string, name: string): Promise<string | null> {
  const url = await createChatInviteLink(env, channel, name);
  if (!url) return null;
  await run(env,
    'INSERT INTO channel_invite_links (id, channel, name, url, is_revoked, created_at) VALUES (?, ?, ?, ?, 0, ?)',
    genId('cl'), channel, name, url, nowSec());
  return url;
}

/** Revoke a campaign link. Returns its channel (for going back to the list), or null if unknown. */
export async function revokeCampaignLink(env: WorkerEnv, id: string): Promise<string | null> {
  const row = await first<{ channel: string; url: string }>(env,
    'SELECT channel, url FROM channel_invite_links WHERE id = ?', id);
  if (!row) return null;
  if (await revokeChatInviteLink(env, row.channel, row.url)) {
    await run(env, 'UPDATE channel_invite_links SET is_revoked = 1 WHERE id = ?', id);
  }
  return row.channel;
}

// ── Buyers and recent events ───────────────────────────────────────────

export async function buyerStats(env: WorkerEnv, channel: string): Promise<{ joined: number; buyers: number; total: number }> {
  const joinedUsers = `SELECT user_id FROM channel_events WHERE lower(chat_username) = lower(?) AND event = 'join'`;
  const paid = `status NOT IN ('draft', 'cancelled', 'rejected')`;
  const r = await first<{ joined: number; buyers: number; total: number }>(env,
    `SELECT
       (SELECT COUNT(DISTINCT user_id) FROM channel_events WHERE lower(chat_username) = lower(?) AND event = 'join') AS joined,
       (SELECT COUNT(DISTINCT telegram_id) FROM orders WHERE ${paid} AND telegram_id IN (${joinedUsers})) AS buyers,
       (SELECT COALESCE(SUM(total_price), 0) FROM orders WHERE ${paid} AND telegram_id IN (${joinedUsers})) AS total`,
    channel, channel, channel);
  return { joined: Number(r?.joined ?? 0), buyers: Number(r?.buyers ?? 0), total: Number(r?.total ?? 0) };
}

interface EventRow { event: string; user_id: number; invite_link: string | null; created_at: number }

async function recentRows(env: WorkerEnv, channel: string, limit: number): Promise<EventRow[]> {
  return all<EventRow>(env,
    'SELECT event, user_id, invite_link, created_at FROM channel_events WHERE lower(chat_username) = lower(?) ORDER BY created_at DESC, rowid DESC LIMIT ?',
    channel, limit);
}

/** CSV of every join and leave (UTC times), for a spreadsheet. */
export async function eventsCsv(env: WorkerEnv, channel: string): Promise<string> {
  const rows = await all<EventRow>(env,
    'SELECT event, user_id, invite_link, created_at FROM channel_events WHERE lower(chat_username) = lower(?) ORDER BY created_at, rowid',
    channel);
  const names = await linkNames(env, channel);
  const cell = (v: string | number): string => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = ['time_utc,event,user_id,campaign'];
  for (const r of rows) {
    const campaign = r.invite_link ? (names.get(r.invite_link) ?? 'link') : '';
    lines.push([new Date(r.created_at * 1000).toISOString(), r.event, r.user_id, campaign].map(cell).join(','));
  }
  return lines.join('\n');
}

// ── Screens (text + keyboard) ──────────────────────────────────────────

export async function channelStatsView(env: WorkerEnv, channel: string): Promise<{ text: string; kb: unknown }> {
  const [live, c, b] = await Promise.all([
    getChatMemberCount(env, channel),
    channelCounts(env, channel),
    buyerStats(env, channel),
  ]);
  const row = (label: string, k: Counts): string =>
    `${label}: ورود <b>${fmt(k.join)}</b> | خروج <b>${fmt(k.leave)}</b> | خالص <b>${fmt(k.join - k.leave)}</b>`;
  const text = [
    `<b>📊 آمار کانال ${escHtml(channel)}</b>`,
    `👥 اعضای فعلی: <b>${live === null ? '—' : fmt(live)}</b>`,
    '',
    row('📅 امروز', c.today),
    row('🗓 7 روز', c.week),
    row('📆 30 روز', c.month),
    row('📈 از ابتدا', c.all),
    '',
    `🛒 از عضوهای ثبت‌شده <b>${fmt(b.buyers)}</b> نفر از <b>${fmt(b.joined)}</b> نفر خرید کرده‌اند.`,
    '',
    '<i>آمار از زمان فعال شدن ثبت رویدادها شروع می‌شود.</i>',
  ].join('\n');
  const kb = {
    inline_keyboard: [
      [{ text: '🔗 لینک‌های دعوت', callback_data: `adm:chlinks:${channel}` }, { text: '🛒 خریداران', callback_data: `adm:chbuyers:${channel}` }],
      [{ text: '🕒 آخرین رویدادها', callback_data: `adm:chrecent:${channel}` }, { text: '📄 خروجی CSV', callback_data: `adm:chcsv:${channel}` }],
      [{ text: '🔄 بروزرسانی', callback_data: `adm:chstat:${channel}` }],
      [{ text: '🔙 کانال‌ها', callback_data: 'adm:channel' }, home],
    ],
  };
  return { text, kb };
}

export async function linksView(env: WorkerEnv, channel: string): Promise<{ text: string; kb: unknown }> {
  const { links, direct } = await linkStats(env, channel);
  const lines = links.length
    ? links.map((l) => `• <b>${escHtml(l.name)}</b> — ورود: ${fmt(l.joined)} — هنوز عضو: ${fmt(l.stillIn)}${l.revoked ? ' — <i>باطل شده</i>' : ''}`)
    : ['هنوز لینک کمپینی ساخته نشده است.'];
  const text = [
    `<b>🔗 لینک‌های دعوت ${escHtml(channel)}</b>`,
    '',
    ...lines,
    '',
    `ورود بدون لینک کمپین: <b>${fmt(direct)}</b>`,
  ].join('\n');
  const buttons: unknown[][] = [[{ text: '➕ ساخت لینک جدید', callback_data: `adm:chlink:${channel}` }]];
  for (const l of links.filter((x) => !x.revoked)) {
    buttons.push([{ text: `⛔ باطل: ${l.name}`, callback_data: `adm:chrev:${l.id}` }]);
  }
  buttons.push([{ text: '🔙 آمار کانال', callback_data: `adm:chstat:${channel}` }, home]);
  return { text, kb: { inline_keyboard: buttons } };
}

export async function buyersView(env: WorkerEnv, channel: string): Promise<{ text: string; kb: unknown }> {
  const b = await buyerStats(env, channel);
  const text = [
    `<b>🛒 خریداران از ${escHtml(channel)}</b>`,
    '',
    `عضو شده‌ها: <b>${fmt(b.joined)}</b> نفر`,
    `از آن‌ها خرید کرده‌اند: <b>${fmt(b.buyers)}</b> نفر`,
    `جمع فروش آن‌ها: <b>${fmt(b.total)}</b> تومان`,
  ].join('\n');
  return { text, kb: { inline_keyboard: [[{ text: '🔙 آمار کانال', callback_data: `adm:chstat:${channel}` }, home]] } };
}

export async function recentView(env: WorkerEnv, channel: string): Promise<{ text: string; kb: unknown }> {
  const [rows, names] = await Promise.all([recentRows(env, channel, 15), linkNames(env, channel)]);
  const lines = rows.length
    ? rows.map((r) => {
        const icon = r.event === 'join' ? '🟢 ورود' : '🔴 خروج';
        const via = r.invite_link ? ` — از ${escHtml(names.get(r.invite_link) ?? 'لینک')}` : '';
        return `${icon} — <code>${r.user_id}</code> — ${whenTehran(r.created_at)}${via}`;
      })
    : ['هنوز رویدادی ثبت نشده است.'];
  const text = [`<b>🕒 آخرین رویدادهای ${escHtml(channel)}</b>`, '', ...lines].join('\n');
  return { text, kb: { inline_keyboard: [[{ text: '🔙 آمار کانال', callback_data: `adm:chstat:${channel}` }, home]] } };
}
