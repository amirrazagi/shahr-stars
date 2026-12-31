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
 *   /gram                current GRAM rate + economics
 *   /refreshgram         refresh GRAM rate from Nobitex
 *   /setgram <toman>     manual GRAM rate override
 *   /fragment            Fragment price table
 *   /syncfragment        re-sync Fragment prices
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
import {
  getCurrentGramRate, fetchGramRate, storeGramRate, setGramRateManual,
} from '../pricing/gram.js';
import { listFragmentPrices, syncFragmentPrices } from '../pricing/fragment.js';
import { getEffectiveGramCost } from '../pricing/engine.js';
import { recordTransaction } from '../pricing/accounting.js';
import { editMessageText, sendMessage } from './api.js';
import { notifyOrderStatus } from './notify.js';
import { orderStatusText } from './keyboards.js';

const ADMIN_COMMANDS = new Set([
  '/admin', '/stats', '/orders', '/pending', '/gram', '/refreshgram',
  '/setgram', '/fragment', '/syncfragment', '/customers', '/logs', '/adminhelp',
]);

/** Extract a known admin command (ignores the @botname suffix). */
export function adminCommandOf(text: string): string | null {
  const m = text.trim().match(/^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s|$)/);
  if (!m) return null;
  const cmd = '/' + m[1].toLowerCase();
  return ADMIN_COMMANDS.has(cmd) ? cmd : null;
}

const fmt = (n: number | null | undefined): string =>
  Math.round(Number(n ?? 0) || 0).toLocaleString('fa-IR');

const h = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const dateTime = (ts: number | null | undefined): string =>
  ts ? new Date(ts * 1000).toLocaleString('fa-IR') : '—';

// ── Keyboards ────────────────────────────────────────────────────────────────

export function adminKeyboard(): unknown {
  return {
    inline_keyboard: [
      [{ text: '📊 داشبورد', callback_data: 'adm:dashboard' }, { text: '🧾 سفارش‌ها', callback_data: 'adm:orders' }],
      [{ text: '⏳ در انتظار', callback_data: 'adm:pending' }, { text: '🔍 جستجوی سفارش', callback_data: 'adm:find' }],
      [{ text: '💰 نرخ گرام', callback_data: 'adm:gram' }, { text: '🧩 Fragment', callback_data: 'adm:fragment' }],
      [{ text: '📦 محصولات', callback_data: 'adm:prods' }, { text: '🗂 دسته‌بندی‌ها', callback_data: 'adm:cats' }],
      [{ text: '💳 مالی', callback_data: 'adm:fin' }, { text: '🧾 تراکنش‌ها', callback_data: 'adm:tx' }],
      [{ text: '📤 خروجی تراکنش‌ها', callback_data: 'adm:csv:tx' }, { text: '📤 خروجی سفارش‌ها', callback_data: 'adm:csv:orders' }],
      [{ text: '👥 مشتریان', callback_data: 'adm:customers' }, { text: '📜 لاگ‌ها', callback_data: 'adm:logs' }],
      [{ text: '⚙️ تنظیمات', callback_data: 'adm:settings' }, { text: '🔄 بازمحاسبه قیمت‌ها', callback_data: 'adm:recalcall' }],
    ],
  };
}

/** Show the owner's control panel (new message). */
export async function showAdminPanel(env: WorkerEnv, chatId: number | string): Promise<void> {
  await sendMessage(env, chatId, '<b>🛠 پنل مدیریت</b>\nیک بخش را انتخاب کنید.',
    { parse_mode: 'HTML', reply_markup: adminKeyboard() });
}

export function gramKeyboard(): unknown {
  return {
    inline_keyboard: [
      [{ text: '🔄 به‌روزرسانی از نوبیتکس', callback_data: 'adm:refreshgram' }],
      [{ text: '📊 داشبورد', callback_data: 'adm:dashboard' }],
    ],
  };
}

export function fragmentKeyboard(): unknown {
  return {
    inline_keyboard: [
      [{ text: '🔄 همگام‌سازی مجدد', callback_data: 'adm:syncfragment' }],
      [{ text: '📊 داشبورد', callback_data: 'adm:dashboard' }],
    ],
  };
}

export function ordersKeyboard(orders: Order[]): unknown {
  return {
    inline_keyboard: orders.map((o) => [{
      text: `#${o.id.slice(-8)} ${(o.product_name ?? '').slice(0, 28)}`,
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
    '<b>📊 گرام</b>',
    `• نرخ بازار: <code>${fmt(d.gram.current_price)}</code> تومان`,
    `• هزینهٔ مؤثر هر گرام: <code>${fmt(d.gram.effective_cost_per_gram)}</code> تومان`,
    `• میانگین موزون: <code>${fmt(d.gram.weighted_avg_cost_per_gram)}</code> تومان`,
    `• وضعیت: ${h(d.gram.status)} — منبع: ${h(d.gram.source)}`,
    '',
    '<b>📦 سفارش‌ها</b>',
    `• کل: <code>${fmt(d.counts.orders)}</code>`,
    `• در انتظار: <code>${fmt(d.counts.pending_orders)}</code>`,
    `• مشتریان: <code>${fmt(d.counts.customers)}</code>`,
    '',
    '<b>💰 مالی (۹۰ روز)</b>',
    `• فروش: <code>${fmt(d.finance.total_sales)}</code> تومان`,
    `• سود ناخالص: <code>${fmt(d.finance.gross_profit)}</code> تومان`,
    `• سود خالص: <code>${fmt(d.finance.net_profit)}</code> تومان`,
    '',
    '<b>🧩 Fragment</b>',
    `• معتبر: <code>${d.fragment.valid}/${d.fragment.total}</code> — خطا: <code>${d.fragment.errors}</code>`,
    `• آخرین بررسی: ${dateTime(d.fragment.last_checked)}`,
  ].join('\n');
}

export async function ordersText(env: WorkerEnv, title: string, status?: string): Promise<{ text: string; orders: Order[] }> {
  const orders = await listOrders(env, { status, limit: 10 });
  if (orders.length === 0) return { text: `<b>${h(title)}</b>\n\nموردی وجود ندارد.`, orders };
  const lines = [`<b>${h(title)}</b>`, ''];
  for (const o of orders) {
    lines.push(`<b>#${h(o.id)}</b> ${h(o.product_name ?? 'محصول')}`);
    lines.push(`   وضعیت: ${h(orderStatusText(o))} — مبلغ: <code>${fmt(o.total_price)}</code> تومان — مشتری: <code>${o.telegram_id ?? '—'}</code>`);
    lines.push('');
  }
  return { text: lines.join('\n').trimEnd(), orders };
}

export async function orderText(env: WorkerEnv, o: Order): Promise<string> {
  const profit = (o.total_price ?? 0) - (o.cost_toman ?? 0);
  return [
    `<b>🧾 سفارش #${h(o.id)}</b>`,
    '',
    `محصول: <b>${h(o.product_name ?? '—')}</b>`,
    `تعداد: <code>${fmt(o.quantity)}</code>`,
    `قیمت واحد: <code>${fmt(o.unit_price)}</code> تومان`,
    `مبلغ کل: <code>${fmt(o.total_price)}</code> تومان`,
    `هزینه: <code>${fmt(o.cost_toman)}</code> تومان — سود: <code>${fmt(profit)}</code> تومان`,
    `گرام: <code>${fmt(o.gram_amount)}</code>`,
    `گیرنده: ${h(o.recipient ?? '—')}`,
    `مشتری: <code>${o.telegram_id ?? '—'}</code>`,
    `وضعیت: ${h(orderStatusText(o))}`,
    `پرداخت: ${h(o.payment_status)} — تحویل: ${h(o.delivery_status)}`,
    `یادداشت: ${h(o.notes ?? '—')}`,
    `تاریخ: ${dateTime(o.created_at)}`,
  ].join('\n');
}

export async function gramText(env: WorkerEnv): Promise<string> {
  const cur = await getCurrentGramRate(env);
  const g = await getEffectiveGramCost(env);
  return [
    '<b>💰 نرخ گرام</b>',
    '',
    `نرخ بازار: <code>${fmt(cur?.price_toman)}</code> تومان`,
    `وضعیت: ${h(cur?.status ?? 'نامشخص')} — منبع: ${h(cur?.source ?? '—')}`,
    `آخرین به‌روزرسانی: ${dateTime(cur?.last_updated)}`,
    '',
    `حداقل خرید: <code>${fmt(g.min_buy)}</code> گرام — کارمزد انتقال: <code>${fmt(g.transfer_fee)}</code> گرام`,
    `گرام دریافتی: <code>${fmt(g.received)}</code> گرام`,
    `هزینهٔ مؤثر هر گرام: <code>${fmt(g.effective_cost_per_gram)}</code> تومان`,
    `میانگین موزون هزینه: <code>${fmt(g.weighted_avg_cost_per_gram)}</code> تومان`,
    '',
    'برای تنظیم دستی: <code>/setgram 123456</code>',
  ].join('\n');
}

export async function fragmentText(env: WorkerEnv): Promise<string> {
  const rows = await listFragmentPrices(env);
  if (rows.length === 0) {
    return '<b>🧩 قیمت‌های Fragment</b>\n\nموردی ثبت نشده است. از پنل وب استفاده کنید.';
  }
  const lines = ['<b>🧩 قیمت‌های Fragment</b>', ''];
  for (const r of rows) {
    const flag = r.is_valid ? '✅' : '❌';
    const src = r.source === 'manual' ? ' (دستی)' : '';
    lines.push(`${flag} <b>${h(r.product_key)}</b> — <code>${fmt(r.cost_gram)}</code> گرام / <code>${fmt(r.cost_toman)}</code> تومان${src}`);
    if (r.last_error) lines.push(`   ⚠️ ${h(r.last_error)}`);
  }
  return lines.join('\n');
}

export async function customersText(env: WorkerEnv): Promise<string> {
  const cs = await listCustomers(env, 20);
  if (cs.length === 0) return '<b>👥 مشتریان</b>\n\nموردی وجود ندارد.';
  const lines = ['<b>👥 مشتریان (۲۰ تای آخر)</b>', ''];
  for (const c of cs) {
    const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || '—';
    lines.push(`• <code>${c.telegram_id ?? '—'}</code> ${h(name)} — گرام: <code>${fmt(c.balance_gram)}</code> — تومان: <code>${fmt(c.balance_toman)}</code>`);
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
  '<code>/orders</code> — ۱۰ سفارش اخیر',
  '<code>/pending</code> — سفارش‌های در انتظار',
  '<code>/gram</code> — نرخ گرام و اقتصاد آن',
  '<code>/refreshgram</code> — به‌روزرسانی از نوبیتکس',
  '<code>/setgram 123456</code> — تعیین دستی نرخ گرام',
  '<code>/fragment</code> — جدول قیمت‌های Fragment',
  '<code>/syncfragment</code> — همگام‌سازی مجدد Fragment',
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
  text: string,
  cmd: string,
): Promise<void> {
  const args = text.trim().split(/\s+/).slice(1);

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

    case '/gram': {
      await sendMessage(env, chatId, await gramText(env), {
        parse_mode: 'HTML', reply_markup: gramKeyboard(),
      });
      return;
    }

    case '/refreshgram': {
      const fetched = await fetchGramRate(env);
      const stored = await storeGramRate(env, fetched);
      await logAdmin(env, adminLogLabel(chatId), 'به‌روزرسانی نرخ گرام (تلگرام)', stored.source);
      await sendMessage(env, chatId, await gramText(env), {
        parse_mode: 'HTML', reply_markup: gramKeyboard(),
      });
      return;
    }

    case '/setgram': {
      const price = Number(args[0]);
      if (!Number.isFinite(price) || price <= 0) {
        await sendMessage(env, chatId, '❌ قیمت نامعتبر. مثال: <code>/setgram 123456</code>', { parse_mode: 'HTML' });
        return;
      }
      await setGramRateManual(env, price);
      await logAdmin(env, adminLogLabel(chatId), 'تنظیم دستی نرخ گرام (تلگرام)', String(price));
      await sendMessage(env, chatId, await gramText(env), {
        parse_mode: 'HTML', reply_markup: gramKeyboard(),
      });
      return;
    }

    case '/fragment': {
      await sendMessage(env, chatId, await fragmentText(env), {
        parse_mode: 'HTML', reply_markup: fragmentKeyboard(),
      });
      return;
    }

    case '/syncfragment': {
      const r = await syncFragmentPrices(env);
      await logAdmin(env, adminLogLabel(chatId), 'همگام‌سازی Fragment (تلگرام)', `updated=${r.updated} failed=${r.failed}`);
      await sendMessage(env, chatId, await fragmentText(env), {
        parse_mode: 'HTML', reply_markup: fragmentKeyboard(),
      });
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

    if (data === 'adm:gram') {
      await editMessageText(env, chatId, messageId, await gramText(env), {
        parse_mode: 'HTML', reply_markup: gramKeyboard(),
      });
      return;
    }

    if (data === 'adm:refreshgram') {
      const fetched = await fetchGramRate(env);
      const stored = await storeGramRate(env, fetched);
      await logAdmin(env, adminLogLabel(chatId), 'به‌روزرسانی نرخ گرام (تلگرام)', stored.source);
      await editMessageText(env, chatId, messageId, await gramText(env), {
        parse_mode: 'HTML', reply_markup: gramKeyboard(),
      });
      return;
    }

    if (data === 'adm:fragment') {
      await editMessageText(env, chatId, messageId, await fragmentText(env), {
        parse_mode: 'HTML', reply_markup: fragmentKeyboard(),
      });
      return;
    }

    if (data === 'adm:syncfragment') {
      const r = await syncFragmentPrices(env);
      await logAdmin(env, adminLogLabel(chatId), 'همگام‌سازی Fragment (تلگرام)', `updated=${r.updated} failed=${r.failed}`);
      await editMessageText(env, chatId, messageId, await fragmentText(env), {
        parse_mode: 'HTML', reply_markup: fragmentKeyboard(),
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
