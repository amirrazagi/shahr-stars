/**
 * Telegram admin commands — single-owner administration.
 *
 * There is exactly ONE admin: the numeric Telegram user ID stored in the
 * `ADMIN_TELEGRAM_ID` Cloudflare Secret (see lib/admin.ts). Only that ID may
 * use these commands; every other user falls through to the normal customer
 * flow in bot.ts and never sees these features.
 *
 * Messages use Telegram HTML parsing (not MarkdownV2) so Persian text, dots
 * and dashes need no escaping; all dynamic values still go through h().
 *
 * Commands:
 *   /admin | /stats      dashboard + admin keyboard
 *   /orders              recent orders
 *   /pending             pending orders
 *   /customers           recent customers
 *   /logs                recent admin activity
 *   /adminhelp           command help
 */
import type { Order, WorkerEnv } from '../types.js';
import { buildDashboard } from '../admin/dashboard.js';
import { adminLogLabel } from '../lib/admin.js';
import {
  getOrder, listCustomers, listOrders, listAdminLogs, logAdmin, updateOrderStatus,
} from '../db/queries.js';
import { recordTransaction } from '../pricing/accounting.js';
import { editMessageText, sendMessage } from './api.js';
import { notifyOrderStatus } from './notify.js';
import { orderStatusText } from './keyboards.js';
import { orderRecipientLabel } from '../lib/recipient.js';

const ADMIN_COMMANDS = new Set([
  '/admin', '/stats', '/orders', '/pending', '/customers', '/logs', '/adminhelp',
]);

/** Extract a known admin command (ignores the @botname suffix). */
export function adminCommandOf(text: string): string | null {
  const m = text.trim().match(/^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s|$)/);
  if (!m) return null;
  const cmd = '/' + m[1].toLowerCase();
  return ADMIN_COMMANDS.has(cmd) ? cmd : null;
}

const fmt = (n: number | null | undefined): string =>
  Math.round(Number(n ?? 0) || 0).toLocaleString('fa-IR-u-nu-latn');

const h = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const dateTime = (ts: number | null | undefined): string =>
  ts ? new Date(ts * 1000).toLocaleString('fa-IR-u-nu-latn', { timeZone: 'Asia/Tehran' }) : '—';

// ── Keyboards ────────────────────────────────────────────────────────────────

export function adminKeyboard(): unknown {
  return {
    inline_keyboard: [
      [{ text: '📊 داشبورد', callback_data: 'adm:dashboard' }, { text: '🧾 سفارش‌ها', callback_data: 'adm:orders' }],
      [{ text: '⏳ در انتظار', callback_data: 'adm:pending' }, { text: '🔍 جستجوی سفارش', callback_data: 'adm:find' }],
      [{ text: '📦 محصولات', callback_data: 'adm:prods' }, { text: '🗂 دسته‌بندی‌ها', callback_data: 'adm:cats' }],
      [{ text: '⭐ قیمت استارز', callback_data: 'adm:stars' }, { text: '📣 کانال اجباری', callback_data: 'adm:channel' }],
      [{ text: '💎 قیمت لحظه‌ای گرام', callback_data: 'adm:gram' }],
      [{ text: '💳 مالی', callback_data: 'adm:fin' }, { text: '🧾 تراکنش‌ها', callback_data: 'adm:tx' }],
      [{ text: '👥 مشتریان', callback_data: 'adm:customers' }, { text: '📜 لاگ‌ها', callback_data: 'adm:logs' }],
      [{ text: '📤 خروجی سفارش‌ها', callback_data: 'adm:csv:orders' }, { text: '📤 خروجی تراکنش‌ها', callback_data: 'adm:csv:tx' }],
      [{ text: '⚙️ تنظیمات', callback_data: 'adm:settings' }, { text: '🔄 بازمحاسبه قیمت‌ها', callback_data: 'adm:recalcall' }],
    ],
  };
}

/** Show the owner's control panel (new message). */
export async function showAdminPanel(env: WorkerEnv, chatId: number | string): Promise<void> {
  await sendMessage(env, chatId, '<b>🛠 پنل مدیریت</b>\nیک بخش را انتخاب کنید.',
    { parse_mode: 'HTML', reply_markup: adminKeyboard() });
}

export function ordersKeyboard(orders: Order[]): unknown {
  return {
    inline_keyboard: orders.map((o) => [{
      text: `#${o.order_no ?? o.id.slice(-8)} ${(o.product_name ?? '').slice(0, 28)}`,
      callback_data: `adm:order:${o.id}`,
    }]),
  };
}

export function orderKeyboard(o: Order): unknown {
  return {
    inline_keyboard: [
      [{ text: '💰 تأیید پرداخت', callback_data: `adm:status:${o.id}:paid` }],
      [
        { text: '🚚 در حال تحویل', callback_data: `adm:status:${o.id}:delivering` },
        { text: '✅ تحویل شد', callback_data: `adm:status:${o.id}:delivered` },
      ],
      [
        { text: '❌ رد شد', callback_data: `adm:status:${o.id}:rejected` },
        { text: '⛔ لغو', callback_data: `adm:status:${o.id}:cancelled` },
      ],
      [
        { text: '👤 گیرنده', callback_data: `adm:ofield:${o.id}:recipient` },
      ],
      [{ text: '📝 یادداشت', callback_data: `adm:ofield:${o.id}:notes` }],
      [
        { text: '🔙 سفارش‌ها', callback_data: 'adm:orders' },
        { text: '📊 داشبورد', callback_data: 'adm:dashboard' },
      ],
    ],
  };
}

// ── Text builders ────────────────────────────────────────────────────────────

async function dashboardText(env: WorkerEnv): Promise<string> {
  const d = await buildDashboard(env);
  return [
    '<b>⭐ Shahr Stars — پنل مدیریت</b>',
    '',
    '<b>📦 سفارش‌ها</b>',
    `• کل: <code>${fmt(d.counts.orders)}</code>`,
    `• در انتظار: <code>${fmt(d.counts.pending_orders)}</code>`,
    `• مشتریان: <code>${fmt(d.counts.customers)}</code>`,
    '',
    '<b>💰 مالی (90 روز)</b>',
    `• فروش: <code>${fmt(d.finance.total_sales)}</code> تومان`,
    `• سود ناخالص: <code>${fmt(d.finance.gross_profit)}</code> تومان`,
    `• سود خالص: <code>${fmt(d.finance.net_profit)}</code> تومان`,
  ].join('\n');
}

export async function ordersText(env: WorkerEnv, title: string, status?: string): Promise<{ text: string; orders: Order[] }> {
  const orders = await listOrders(env, { status, limit: 10 });
  if (orders.length === 0) return { text: `<b>${h(title)}</b>\n\nموردی وجود ندارد.`, orders };
  const lines = [`<b>${h(title)}</b>`, ''];
  for (const o of orders) {
    lines.push(`<b>#${h(String(o.order_no ?? '—'))}</b> ${h(o.product_name ?? 'محصول')}`);
    lines.push(`   وضعیت: ${h(orderStatusText(o))} — مبلغ: <code>${fmt(o.total_price)}</code> تومان — مشتری: <code>${o.telegram_id ?? '—'}</code>`);
    lines.push('');
  }
  return { text: lines.join('\n').trimEnd(), orders };
}

export async function orderText(env: WorkerEnv, o: Order): Promise<string> {
  const profit = (o.total_price ?? 0) - (o.cost_toman ?? 0);
  const recipient = await orderRecipientLabel(env, o);
  return [
    `<b>🧾 سفارش #${h(String(o.order_no ?? '—'))}</b>`,
    `شناسه داخلی: <code>${h(o.id)}</code>`,
    '',
    `محصول: <b>${h(o.product_name ?? '—')}</b>`,
    `تعداد: <code>${fmt(o.quantity)}</code>`,
    `قیمت واحد: <code>${fmt(o.unit_price)}</code> تومان`,
    `مبلغ کل: <code>${fmt(o.total_price)}</code> تومان`,
    `هزینه: <code>${fmt(o.cost_toman)}</code> تومان — سود: <code>${fmt(profit)}</code> تومان`,
    `گیرنده: ${h(recipient)}`,
    `مشتری: <code>${o.telegram_id ?? '—'}</code>`,
    `وضعیت: ${h(orderStatusText(o))}`,
    `پرداخت: ${h(o.payment_status)} — تحویل: ${h(o.delivery_status)}`,
    `یادداشت: ${h(o.notes ?? '—')}`,
    `تاریخ: ${dateTime(o.created_at)}`,
  ].join('\n');
}

export async function customersText(env: WorkerEnv): Promise<string> {
  const cs = await listCustomers(env, 20);
  if (cs.length === 0) return '<b>👥 مشتریان</b>\n\nموردی وجود ندارد.';
  const lines = ['<b>👥 مشتریان (20 تای آخر)</b>', ''];
  for (const c of cs) {
    const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || '—';
    lines.push(`• <code>${c.telegram_id ?? '—'}</code> ${h(name)} — موجودی: <code>${fmt(c.balance_toman)}</code> تومان`);
  }
  return lines.join('\n');
}

interface AdminLogRow {
  admin: string;
  action: string;
  detail: string | null;
  created_at: number;
}

export async function logsText(env: WorkerEnv): Promise<string> {
  const rows = (await listAdminLogs(env, 15)) as unknown as AdminLogRow[];
  if (rows.length === 0) return '<b>📜 لاگ‌های مدیر</b>\n\nموردی وجود ندارد.';
  const lines = ['<b>📜 لاگ‌های مدیر</b>', ''];
  for (const r of rows) {
    lines.push(`• ${dateTime(r.created_at)} — <b>${h(r.action)}</b>${r.detail ? ` — ${h(r.detail)}` : ''}`);
  }
  return lines.join('\n');
}

const HELP_TEXT = [
  '<b>📖 دستورهای مدیر</b>',
  '',
  '<code>/admin</code> — داشبورد و منوی مدیریت',
  '<code>/orders</code> — 10 سفارش اخیر',
  '<code>/pending</code> — سفارش‌های در انتظار',
  '<code>/customers</code> — مشتریان اخیر',
  '<code>/logs</code> — فعالیت‌های مدیر',
].join('\n');

// ── Order status changes ────────────────────────────────────────────────────

type StatusPatch = Partial<Pick<Order, 'status' | 'payment_status' | 'delivery_status'>>;

async function applyOrderStatus(env: WorkerEnv, telegramId: number, id: string, status: string): Promise<void> {
  const order = await getOrder(env, id);
  if (!order) return;

  const patch: StatusPatch = {};
  if (status === 'paid') patch.payment_status = 'paid';
  else if (status === 'delivering') patch.delivery_status = 'delivering';
  else if (status === 'delivered') { patch.status = 'delivered'; patch.delivery_status = 'delivered'; }
  else if (status === 'rejected') patch.status = 'rejected';
  else if (status === 'cancelled') patch.status = 'cancelled';
  else return;

  await updateOrderStatus(env, id, patch);

  if (status === 'paid' && order.payment_status !== 'paid') {
    await recordTransaction(env, {
      type: 'sale', order_id: order.id, customer_id: order.customer_id ?? undefined,
      amount_toman: order.total_price, cost_toman: order.cost_toman,
      profit_toman: order.total_price - order.cost_toman,
      description: `فروش: ${order.product_name ?? ''}`,
    });
    await notifyOrderStatus(env, { ...order, payment_status: 'paid', status: 'paid' },
      '🟢 پرداخت تایید شد. سفارش در حال تحویل است.');
  }
  if (status === 'delivered' && order.status !== 'delivered') {
    await notifyOrderStatus(env, { ...order, status: 'delivered', delivery_status: 'delivered' },
      '✅ سفارش تحویل داده شد.');
  }
  if (status === 'rejected') {
    await notifyOrderStatus(env, { ...order, status: 'rejected' }, '❌ سفارش رد شد.');
  }

  await logAdmin(env, adminLogLabel(telegramId), `تغییر وضعیت سفارش به ${status} (تلگرام)`, order.id);
}

async function showOrder(env: WorkerEnv, chatId: number, messageId: number, id: string): Promise<void> {
  const o = await getOrder(env, id);
  if (!o) {
    await editMessageText(env, chatId, messageId, '❌ سفارش یافت نشد.', { parse_mode: 'HTML' });
    return;
  }
  await editMessageText(env, chatId, messageId, await orderText(env, o), {
    parse_mode: 'HTML', reply_markup: orderKeyboard(o),
  });
}

// ── Entry points ────────────────────────────────────────────────────────────

/** Handle a text command. Caller has already verified the sender is the owner. */
export async function handleAdminCommand(
  env: WorkerEnv,
  chatId: number,
  _text: string,
  cmd: string,
): Promise<void> {
  switch (cmd) {
    case '/admin':
    case '/stats': {
      await sendMessage(env, chatId, await dashboardText(env), {
        parse_mode: 'HTML', reply_markup: adminKeyboard(),
      });
      return;
    }

    case '/orders': {
      const { text: t, orders } = await ordersText(env, '🧾 همه سفارش‌ها');
      await sendMessage(env, chatId, t, { parse_mode: 'HTML', reply_markup: ordersKeyboard(orders) });
      return;
    }

    case '/pending': {
      const { text: t, orders } = await ordersText(env, '⏳ سفارش‌های در انتظار', 'pending');
      await sendMessage(env, chatId, t, { parse_mode: 'HTML', reply_markup: ordersKeyboard(orders) });
      return;
    }

    case '/customers': {
      await sendMessage(env, chatId, await customersText(env), { parse_mode: 'HTML' });
      return;
    }

    case '/logs': {
      await sendMessage(env, chatId, await logsText(env), { parse_mode: 'HTML' });
      return;
    }

    case '/adminhelp': {
      await sendMessage(env, chatId, HELP_TEXT, { parse_mode: 'HTML' });
      return;
    }
  }
}

/** Handle an `adm:` callback query. Caller has already verified the sender. */
export async function handleAdminCallback(
  env: WorkerEnv,
  chatId: number,
  messageId: number,
  data: string,
  cbId: string,
): Promise<void> {
  void cbId; // acknowledged by the caller (bot.ts)

  try {
    if (data === 'adm:dashboard') {
      await editMessageText(env, chatId, messageId, await dashboardText(env), {
        parse_mode: 'HTML', reply_markup: adminKeyboard(),
      });
      return;
    }

    if (data === 'adm:orders') {
      const { text: t, orders } = await ordersText(env, '🧾 همه سفارش‌ها');
      await editMessageText(env, chatId, messageId, t, {
        parse_mode: 'HTML', reply_markup: ordersKeyboard(orders),
      });
      return;
    }

    if (data === 'adm:pending') {
      const { text: t, orders } = await ordersText(env, '⏳ سفارش‌های در انتظار', 'pending');
      await editMessageText(env, chatId, messageId, t, {
        parse_mode: 'HTML', reply_markup: ordersKeyboard(orders),
      });
      return;
    }

    if (data === 'adm:customers') {
      await editMessageText(env, chatId, messageId, await customersText(env), { parse_mode: 'HTML' });
      return;
    }

    if (data === 'adm:logs') {
      await editMessageText(env, chatId, messageId, await logsText(env), { parse_mode: 'HTML' });
      return;
    }

    if (data.startsWith('adm:order:')) {
      await showOrder(env, chatId, messageId, data.slice('adm:order:'.length));
      return;
    }

    if (data.startsWith('adm:status:')) {
      const rest = data.slice('adm:status:'.length);
      const sep = rest.lastIndexOf(':');
      const id = rest.slice(0, sep);
      const status = rest.slice(sep + 1);
      await applyOrderStatus(env, chatId, id, status);
      await showOrder(env, chatId, messageId, id);
      return;
    }
  } catch (err) {
    console.error('[bot-admin] callback error', err);
    await editMessageText(env, chatId, messageId, '⚠️ خطای داخلی رخ داد.', { parse_mode: 'HTML' })
      .catch(() => undefined);
  }
}
