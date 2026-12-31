/**
 * Telegram Bot API client helpers.
 * All calls go through the bot token held ONLY in a Cloudflare Secret.
 */
import type { WorkerEnv } from '../types.js';
import { secret } from '../config.js';
import { fetchJson } from '../lib/http.js';

const API = 'https://api.telegram.org';

function token(env: WorkerEnv): string {
  return secret(env, 'TELEGRAM_BOT_TOKEN');
}

async function call<T = unknown>(env: WorkerEnv, method: string, body: unknown): Promise<T | null> {
  const data = await fetchJson(`${API}/bot${token(env)}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, 12000);
  if (data && typeof data === 'object' && (data as { ok?: boolean }).ok) {
    return data as T;
  }
  return null;
}

export async function sendMessage(
  env: WorkerEnv,
  chatId: number | string,
  text: string,
  options: { parse_mode?: string; reply_markup?: unknown; disable_web_page_preview?: boolean; flow?: boolean } = {},
): Promise<boolean> {
  const payload = {
    chat_id: chatId,
    text: options.parse_mode === 'HTML' ? boldHtml(text) : text,
    parse_mode: options.parse_mode,
    reply_markup: options.reply_markup,
    disable_web_page_preview: options.disable_web_page_preview ?? true,
  };
  let r = await call(env, 'sendMessage', payload);
  if (!r && options.parse_mode === 'MarkdownV2') {
    // Telegram rejects malformed MarkdownV2 (an unescaped . ! ( ) etc.) and the
    // customer would get nothing. Resend once as plain text so they still see it.
    console.warn('[bot] MarkdownV2 rejected; resending as plain text');
    r = await call(env, 'sendMessage', {
      ...payload,
      text: text.replace(/\\(.)/g, '$1').replace(/[*`]/g, ''),
      parse_mode: undefined,
    });
  }
  if (options.flow) await trackFlowMessage(env, chatId, messageIdOf(r));
  return !!r;
}

/** message_id from a Bot API response, or null. */
function messageIdOf(r: unknown): number | null {
  const id = (r as { result?: { message_id?: unknown } } | null)?.result?.message_id;
  return typeof id === 'number' ? id : null;
}

const flowKey = (chatId: number | string) => `bot:flow:${chatId}`;

/**
 * Purchase-flow messages replace each other: the newest one is kept, and the
 * previous one is deleted (bots can delete their own messages).
 */
async function trackFlowMessage(env: WorkerEnv, chatId: number | string, messageId: number | null): Promise<void> {
  if (messageId === null) return;
  const prev = await env.CACHE.get<number>(flowKey(chatId), 'json');
  await env.CACHE.put(flowKey(chatId), JSON.stringify(messageId), { expirationTtl: 86400 });
  if (typeof prev === 'number' && prev !== messageId) {
    await call(env, 'deleteMessage', { chat_id: chatId, message_id: prev });
  }
}

/** Send a UTF-8 CSV file (with BOM so Excel shows Persian correctly). */
/**
 * Send a rich message (Bot API 10.3+). Buttons can sit inside the text, so the
 * caller passes the full HTML. Returns false when Telegram rejects it.
 */
export async function sendRichMessage(
  env: WorkerEnv,
  chatId: number | string,
  html: string,
  options: { flow?: boolean } = {},
): Promise<boolean> {
  const r = await call(env, 'sendRichMessage', { chat_id: chatId, rich_message: { html } });
  if (options.flow) await trackFlowMessage(env, chatId, messageIdOf(r));
  return !!r;
}

export async function sendDocument(
  env: WorkerEnv,
  chatId: number | string,
  filename: string,
  content: string,
  caption?: string,
): Promise<boolean> {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) {
    form.append('caption', boldHtml(escHtml(caption)));
    form.append('parse_mode', 'HTML');
  }
  form.append('document', new Blob(['\uFEFF' + content], { type: 'text/csv' }), filename);
  const data = await fetchJson(`${API}/bot${token(env)}/sendDocument`, { method: 'POST', body: form }, 20000);
  return !!(data && typeof data === 'object' && (data as { ok?: boolean }).ok);
}

export async function answerCallbackQuery(env: WorkerEnv, callbackQueryId: string, text?: string): Promise<void> {
  await call(env, 'answerCallbackQuery', { callback_query_id: callbackQueryId, text });
}

/**
 * Membership status of a user in a chat (e.g. 'member', 'left', 'administrator').
 * Returns null when Telegram cannot answer, for example when the bot is not an
 * admin of the channel or the channel does not exist.
 */
export async function getChatMemberStatus(env: WorkerEnv, chatId: string, userId: number): Promise<string | null> {
  const r = await call<{ result?: { status?: string } }>(env, 'getChatMember', { chat_id: chatId, user_id: userId });
  const status = r?.result?.status;
  return typeof status === 'string' ? status : null;
}

export async function editMessageText(
  env: WorkerEnv,
  chatId: number | string,
  messageId: number,
  text: string,
  options: { parse_mode?: string; reply_markup?: unknown } = {},
): Promise<boolean> {
  const r = await call(env, 'editMessageText', {
    chat_id: chatId, message_id: messageId,
    text: options.parse_mode === 'HTML' ? boldHtml(text) : text,
    parse_mode: options.parse_mode, reply_markup: options.reply_markup,
  });
  return !!r;
}

/** Copy any message (photo, document, text) from one chat to another, without the forward header. */
export async function copyMessage(env: WorkerEnv, chatId: number | string, fromChatId: number | string, messageId: number): Promise<boolean> {
  const r = await call(env, 'copyMessage', { chat_id: chatId, from_chat_id: fromChatId, message_id: messageId });
  return !!r;
}

export async function sendPhoto(env: WorkerEnv, chatId: number | string, photo: string, caption?: string): Promise<boolean> {
  const r = await call(env, 'sendPhoto', { chat_id: chatId, photo, caption });
  return !!r;
}

/**
 * Send a professional invoice as a formatted message. (Payment confirmation is
 * performed by the admin in the panel; this is the free-plan-compatible flow
 * that needs no paid payment gateway.)
 */
export async function sendInvoiceMessage(
  env: WorkerEnv,
  chatId: number | string,
  invoice: { title: string; caption: string; orderId: string; replyMarkup?: unknown },
): Promise<boolean> {
  return sendMessage(env, chatId, invoice.caption, {
    parse_mode: 'MarkdownV2',
    reply_markup: invoice.replyMarkup,
  });
}

/** Escape text for Telegram MarkdownV2. */
export function mdv2(text: string): string {
  return text
    .replace(/([_*\[\]()~`>#+\-=|{}.!\\])/g, '\\$1');
}

/** Escape text for Telegram HTML parse mode. */
export function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Bold, HTML-escaped text. Customer-facing bot messages are all bold. */
export function bold(s: string): string {
  return `<b>${escHtml(s)}</b>`;
}

/**
 * Make a whole HTML message bold. Inner <b> tags are removed first so the
 * result never nests bold inside bold. Other tags (code, a) are kept.
 */
export function boldHtml(html: string): string {
  const inner = html.replace(/<\/?b>/g, '');
  return inner.trim() ? `<b>${inner}</b>` : inner;
}

/** Build a bold HTML invoice caption. */
export function formatInvoice(inv: {
  shopName: string;
  orderId: string;
  product: string;
  quantity: string;
  unitPrice: number;
  total: number;
  date: Date;
  status: string;
}): string {
  return bold([
    inv.shopName,
    '✅ فاکتور خرید',
    `\u{25AA} شماره سفارش: ${inv.orderId}`,
    `\u{25AA} محصول: ${inv.product}`,
    `\u{25AA} تعداد / مدت: ${inv.quantity}`,
    `\u{25AA} قیمت واحد: ${inv.unitPrice.toLocaleString('fa-IR')} تومان`,
    `\u{25AA} مبلغ نهایی: ${inv.total.toLocaleString('fa-IR')} تومان`,
    `\u{25AA} تاریخ: ${inv.date.toLocaleDateString('fa-IR')}`,
    `\u{25AA} وضعیت: ${inv.status}`,
  ].join('\n'));
}
