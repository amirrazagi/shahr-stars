/**
 * Telegram webhook handler.
 * Validates the secret token (X-Telegram-Bot-Api-Secret-Token header), parses
 * the update, delegates to the bot flow, and logs the event.
 */
import type { WorkerEnv } from '../types.js';
import { secret } from '../config.js';
import { safeEqual } from '../lib/http.js';
import { genId } from '../lib/crypto.js';
import { handleBotUpdate } from '../bot/bot.js';

export async function handleTelegramWebhook(
  env: WorkerEnv,
  req: Request,
): Promise<Response> {
  // Validate webhook secret (timing-safe).
  const expected = secret(env, 'TELEGRAM_WEBHOOK_SECRET');
  const provided = req.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (expected && !safeEqual(expected, provided)) {
    return new Response(JSON.stringify({ ok: false, error: 'invalid webhook secret' }), { status: 401 });
  }

  let update: unknown;
  try {
    update = await req.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'invalid json' }), { status: 400 });
  }

  const { status, handled } = await handleBotUpdate(env, update as never);

  // Log the event (best-effort, never blocks the response).
  try {
    const u = update as {
      message?: { chat: { id: number } };
      callback_query?: { from: { id: number } };
      chat_member?: { chat: { id: number } };
    };
    const chatId = u.message?.chat?.id ?? u.callback_query?.from?.id ?? u.chat_member?.chat?.id ?? null;
    const eventType = u.message ? 'message'
      : u.callback_query ? 'callback'
      : u.chat_member ? 'chat_member'
      : 'unknown';
    await env.DB.prepare(
      `INSERT INTO webhook_logs (id, event_type, chat_id, message, status, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      genId('wh'), eventType, chatId,
      typeof update === 'string' ? update.slice(0, 500) : JSON.stringify(update).slice(0, 500),
      handled ? 'ok' : 'ignored', Math.floor(Date.now() / 1000),
    ).run();
  } catch {
    // logging is non-critical
  }

  return new Response(JSON.stringify({ ok: true }), { status });
}

/** Configure/inspect the webhook (used by an admin "set webhook" action). */
export async function setTelegramWebhook(env: WorkerEnv, url: string): Promise<unknown> {
  const { fetchJson } = await import('../lib/http.js');
  const token = secret(env, 'TELEGRAM_BOT_TOKEN');
  return fetchJson(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, secret_token: secret(env, 'TELEGRAM_WEBHOOK_SECRET'), allowed_updates: ['message', 'callback_query', 'chat_member'] }),
  }, 15000);
}
