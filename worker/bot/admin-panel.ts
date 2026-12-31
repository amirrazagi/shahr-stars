/**
 * Owner-only control panel inside the Telegram bot.
 *
 * Covers everything the former web admin panel did: dashboard, orders (list,
 * status, tracking code, recipient, notes), gram rate and purchases, products
 * and categories (see admin-catalog.ts), accounting, transactions and CSV
 * export, customers, logs, settings, and bulk price recalculation.
 *
 * Callbacks use the `adm:` prefix, so bot.ts only routes them for the owner.
 */
import type { WorkerEnv } from '../types.js';
import { getSettings, getStarsUnitCost, getStarsUnitPrice, setSetting, STARS_COST_KEY, STARS_PRICE_KEY } from '../config.js';
import { adminLogLabel } from '../lib/admin.js';
import { getOrder, logAdmin, updateOrderStatus } from '../db/queries.js';
import { gramHistory, setGramRateManual } from '../pricing/gram.js';
import {
  addGramLot, exportOrdersCsv, exportTransactionsCsv, getAccountingSummary, listTransactions,
} from '../pricing/accounting.js';
import { escHtml, sendDocument, sendMessage } from './api.js';
import {
  adminKeyboard, customersText, gramText, logsText, orderKeyboard, orderText,
} from './admin.js';
import {
  BACK_ONLY, clearPending, fmt, getPending, home, parseNum, render, setPending,
  type Pending, cancelAdminInput,
} from './admin-ui.js';
import { handleCatalogCallback, handleCatalogInput } from './admin-catalog.js';

export { cancelAdminInput } from './admin-ui.js';

const SETTING_LABELS: Record<string, string> = {
  gram_min_buy: 'حداقل خرید گرام',
  gram_transfer_fee: 'کارمزد انتقال گرام',
  shop_name: 'نام فروشگاه',
  shop_tagline: 'شعار فروشگاه',
  topup_card_number: 'شماره کارت شارژ',
  topup_card_holder: 'نام صاحب کارت',
  topup_min_toman: 'حداقل شارژ کیف پول (تومان)',
};
const NUMERIC_SETTINGS = new Set(['gram_min_buy', 'gram_transfer_fee', 'topup_min_toman']);

const ORDER_FIELDS: Record<'tracking_code' | 'recipient' | 'notes', string> = {
  tracking_code: 'کد پیگیری',
  recipient: 'گیرنده',
  notes: 'یادداشت',
};

// ── Screens ─────────────────────────────────────────────────────────────────

async function gramScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  return {
    text: await gramText(env),
    kb: {
      inline_keyboard: [
        [{ text: '✏️ تنظیم دستی نرخ', callback_data: 'adm:gramset' }],
        [{ text: '🧾 ثبت خرید گرام', callback_data: 'adm:gramlot' }],
        [{ text: '📜 تاریخچهٔ نرخ', callback_data: 'adm:gramhist' }, home],
      ],
    },
  };
}

async function starsScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  const unit = await getStarsUnitPrice(env);
  const cost = await getStarsUnitCost(env);
  const current = unit > 0 ? `<b>${fmt(unit)}</b> تومان` : '<b>تعیین نشده</b>';
  const costText = cost > 0 ? `<b>${fmt(cost)}</b> تومان` : '<b>تعیین نشده</b>';
  const profit = unit > 0 && cost > 0 ? `\nسود هر استارز: <b>${fmt(unit - cost)}</b> تومان` : '';
  return {
    text: `<b>⭐ قیمت استارز</b>\nقیمت فروش هر استارز: ${current}\nهزینه خرید هر استارز: ${costText}${profit}\nقیمت کل هر خرید = تعداد × قیمت فروش.`,
    kb: {
      inline_keyboard: [
        [{ text: '✏️ تغییر قیمت فروش هر استارز', callback_data: 'adm:starsset' }],
        [{ text: '✏️ تغییر هزینه خرید هر استارز', callback_data: 'adm:starscost' }],
        [home],
      ],
    },
  };
}

async function settingsScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  const s = await getSettings(env);
  const values: Record<string, string | number> = { ...s };
  const lines = Object.keys(SETTING_LABELS).map((k) => `• ${SETTING_LABELS[k]}: <b>${escHtml(String(values[k]))}</b>`);
  return {
    text: `<b>⚙️ تنظیمات</b>\n${lines.join('\n')}`,
    kb: {
      inline_keyboard: [
        ...Object.keys(SETTING_LABELS).map((k) => [{ text: `✏️ ${SETTING_LABELS[k]}`, callback_data: `adm:set:${k}` }]),
        [home],
      ],
    },
  };
}

async function accountingText(env: WorkerEnv): Promise<string> {
  const a = await getAccountingSummary(env, 90);
  return [
    '<b>💳 مالی (۹۰ روز اخیر)</b>',
    `فروش: <b>${fmt(a.total_sales)}</b> تومان`,
    `هزینهٔ سرویس: <b>${fmt(a.total_service_cost)}</b> تومان`,
    `سود خالص: <b>${fmt(a.total_profit)}</b> تومان`,
    `هزینهٔ انتقال: <b>${fmt(a.total_transfer_cost)}</b> تومان`,
    `گرام خریداری‌شده: <b>${a.total_gram_purchased}</b>`,
    `گرام دریافتی: <b>${a.total_gram_received}</b>`,
    `میانگین موزون هر گرام: <b>${fmt(a.weighted_avg_cost_per_gram)}</b> تومان`,
  ].join('\n');
}

async function transactionsText(env: WorkerEnv): Promise<string> {
  const rows = (await listTransactions(env, { limit: 15 })) as Record<string, unknown>[];
  if (rows.length === 0) return '<b>🧾 تراکنش‌ها</b>\nموردی وجود ندارد.';
  const lines = rows.map((r) => `• <b>${escHtml(String(r.type ?? ''))}</b> ${fmt(Number(r.amount_toman))} تومان — ${escHtml(String(r.description ?? ''))}`);
  return `<b>🧾 آخرین تراکنش‌ها</b>\n${lines.join('\n')}`;
}

async function gramHistoryText(env: WorkerEnv): Promise<string> {
  const rows = (await gramHistory(env, 10)) as Record<string, unknown>[];
  if (rows.length === 0) return '<b>📜 تاریخچهٔ نرخ گرام</b>\nموردی وجود ندارد.';
  const lines = rows.map((r) => `• ${fmt(Number(r.price_toman))} تومان — ${escHtml(String(r.source ?? ''))}`);
  return `<b>📜 تاریخچهٔ نرخ گرام</b>\n${lines.join('\n')}`;
}

// ── Callback router ─────────────────────────────────────────────────────────

/**
 * Handle panel callbacks. Returns false for callbacks it does not own so the
 * caller can fall back to the older handlers in admin.ts.
 */
export async function handleAdminPanelCallback(
  env: WorkerEnv,
  chatId: number | string,
  messageId: number,
  data: string,
): Promise<boolean> {
  const parts = data.split(':');
  const [, action = '', a = '', b = ''] = parts;
  const actor = adminLogLabel(chatId);

  // Products and categories first.
  if (await handleCatalogCallback(env, chatId, messageId, parts)) return true;

  switch (action) {
    case 'panel': {
      await render(env, chatId, messageId, '<b>🛠 پنل مدیریت</b>\nیک بخش را انتخاب کنید.', adminKeyboard());
      return true;
    }
    case 'cancel': {
      await cancelAdminInput(env, chatId);
      await render(env, chatId, messageId, '<b>↩️ لغو شد.</b>\n<b>🛠 پنل مدیریت</b>', adminKeyboard());
      return true;
    }
    case 'fin': {
      await render(env, chatId, messageId, await accountingText(env), BACK_ONLY);
      return true;
    }
    case 'tx': {
      await render(env, chatId, messageId, await transactionsText(env), BACK_ONLY);
      return true;
    }
    case 'csv': {
      const isOrders = a === 'orders';
      const csv = isOrders ? await exportOrdersCsv(env) : await exportTransactionsCsv(env);
      const name = isOrders ? 'orders.csv' : 'transactions.csv';
      await sendDocument(env, chatId, name, csv, isOrders ? 'خروجی سفارش‌ها' : 'خروجی تراکنش‌ها');
      await logAdmin(env, actor, 'خروجی CSV (تلگرام)', name);
      return true;
    }
    case 'settings': {
      const s = await settingsScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'set': {
      if (!(a in SETTING_LABELS)) return true;
      await setPending(env, chatId, { action: 'setting', key: a });
      await render(env, chatId, messageId, `<b>✏️ مقدار جدید «${SETTING_LABELS[a]}» را بفرستید.</b>\nبرای لغو /cancel.`, BACK_ONLY);
      return true;
    }
    case 'stars': {
      const s = await starsScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'starsset': {
      await setPending(env, chatId, { action: 'starsprice' });
      await render(env, chatId, messageId, '<b>✏️ قیمت هر استارز را به تومان بفرستید.</b>\nفقط عدد صحیح، مثال: <code>4850</code>\nبرای لغو /cancel.', BACK_ONLY);
      return true;
    }
    case 'starscost': {
      await setPending(env, chatId, { action: 'starscost' });
      await render(env, chatId, messageId, '<b>✏️ هزینه خرید هر استارز را به تومان بفرستید.</b>\nفقط عدد صحیح، مثال: <code>4000</code>\nبرای لغو /cancel.', BACK_ONLY);
      return true;
    }
    case 'gram': {
      const s = await gramScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'gramset': {
      await setPending(env, chatId, { action: 'gramset' });
      await render(env, chatId, messageId, '<b>✏️ نرخ دستی گرام را (به تومان) بفرستید.</b>\nبرای لغو /cancel.', BACK_ONLY);
      return true;
    }
    case 'gramlot': {
      await setPending(env, chatId, { action: 'gramlot' });
      await render(env, chatId, messageId,
        '<b>🧾 خرید گرام را ثبت کنید.</b>\nفرمت: <b>گرام | هزینه (تومان) | نرخ هر گرام</b>\nمثال: <code>10 | 1500000 | 150000</code>\nبرای لغو /cancel.', BACK_ONLY);
      return true;
    }
    case 'gramhist': {
      await render(env, chatId, messageId, await gramHistoryText(env), BACK_ONLY);
      return true;
    }
    case 'find': {
      await setPending(env, chatId, { action: 'find' });
      await render(env, chatId, messageId, '<b>🔍 شناسهٔ سفارش را بفرستید.</b>\nبرای لغو /cancel.', BACK_ONLY);
      return true;
    }
    case 'ofield': {
      // adm:ofield:<orderId>:<field>
      const field = b as keyof typeof ORDER_FIELDS;
      if (!(field in ORDER_FIELDS)) return true;
      const o = await getOrder(env, a);
      if (!o) { await render(env, chatId, messageId, '❌ سفارش یافت نشد.', BACK_ONLY); return true; }
      await setPending(env, chatId, { action: 'ofield', id: a, field });
      await render(env, chatId, messageId,
        `<b>✏️ ${ORDER_FIELDS[field]} سفارش را بفرستید.</b>\nبرای پاک کردن «-» بفرستید. برای لغو /cancel.`, BACK_ONLY);
      return true;
    }
    case 'customers': {
      await render(env, chatId, messageId, await customersText(env), BACK_ONLY);
      return true;
    }
    case 'logs': {
      await render(env, chatId, messageId, await logsText(env), BACK_ONLY);
      return true;
    }
  }
  return false;
}

// ── Text input ──────────────────────────────────────────────────────────────

/**
 * Consume the owner's next message if an input is pending. Returns true when
 * the message was used (handled), false when no input is pending.
 */
export async function handleAdminInput(env: WorkerEnv, chatId: number | string, text: string): Promise<boolean> {
  const pending: Pending | null = await getPending(env, chatId);
  if (!pending) return false;

  const t = text.trim();
  const actor = adminLogLabel(chatId);
  const done = async (body: string, kb: unknown = adminKeyboard()) => {
    await clearPending(env, chatId);
    await sendMessage(env, chatId, body, { parse_mode: 'HTML', reply_markup: kb });
    return true;
  };
  const invalid = async (msg: string) => {
    await sendMessage(env, chatId,
      `<b>❌ ${escHtml(msg)}</b>\nدوباره بفرستید یا /cancel را بزنید.`, { parse_mode: 'HTML' });
    return true;
  };

  if (t === '/cancel' || t === '❌ انصراف') {
    await clearPending(env, chatId);
    await sendMessage(env, chatId, '<b>↩️ لغو شد.</b>', { parse_mode: 'HTML', reply_markup: adminKeyboard() });
    return true;
  }

  // Products and categories.
  if (await handleCatalogInput(env, chatId, pending, text)) return true;

  switch (pending.action) {
    case 'gramset': {
      const n = parseNum(t);
      if (n === null || n <= 0) return invalid('نرخ نامعتبر است.');
      await setGramRateManual(env, n);
      await logAdmin(env, actor, 'تنظیم دستی نرخ گرام (تلگرام)', String(n));
      return done(await gramText(env));
    }
    case 'starscost': {
      const n = parseNum(t);
      if (n === null || n <= 0 || !Number.isInteger(n)) return invalid('هزینه نامعتبر است. یک عدد صحیح بزرگ‌تر از صفر بفرستید.');
      await setSetting(env, STARS_COST_KEY, String(n));
      await logAdmin(env, actor, 'تنظیم هزینه خرید هر استارز (تلگرام)', String(n));
      const s = await starsScreen(env);
      return done(s.text, s.kb);
    }
    case 'starsprice': {
      const n = parseNum(t);
      if (n === null || n <= 0 || !Number.isInteger(n)) return invalid('قیمت نامعتبر است. یک عدد صحیح بزرگ‌تر از صفر بفرستید.');
      await setSetting(env, STARS_PRICE_KEY, String(n));
      await logAdmin(env, actor, 'تنظیم قیمت هر استارز (تلگرام)', String(n));
      const s = await starsScreen(env);
      return done(s.text, s.kb);
    }
    case 'gramlot': {
      const nums = t.split(/[|\s]+/).map(parseNum);
      if (nums.length !== 3 || nums.some((x) => x === null || x <= 0)) {
        return invalid('فرمت: گرام | هزینه (تومان) | نرخ هر گرام');
      }
      const [grams, cost, price] = nums as number[];
      await addGramLot(env, { purchasedAmount: grams, costToman: cost, gramPrice: price });
      await logAdmin(env, actor, 'ثبت خرید گرام (تلگرام)', `${grams} گرام`);
      return done(`<b>🧾 خرید ${fmt(grams)} گرام ثبت شد.</b>`);
    }
    case 'ofield': {
      const value = t === '-' ? null : t;
      if (value !== null && (!value || value.length > 300)) return invalid('متن باید بین ۱ تا ۳۰۰ نویسه باشد.');
      const o = await getOrder(env, pending.id);
      if (!o) return done('❌ سفارش یافت نشد.');
      await updateOrderStatus(env, o.id, { [pending.field]: value } as { recipient?: string | null; tracking_code?: string | null; notes?: string | null });
      await logAdmin(env, actor, `ویرایش سفارش (تلگرام): ${pending.field}`, o.id);
      const fresh = (await getOrder(env, o.id)) ?? o;
      return done(await orderText(env, fresh), orderKeyboard(fresh));
    }
    case 'setting': {
      let value: string;
      if (NUMERIC_SETTINGS.has(pending.key)) {
        const n = parseNum(t);
        if (n === null || n < 0) return invalid('عدد نامعتبر است.');
        value = String(n);
      } else {
        if (!t || t.length > 100) return invalid('متن باید بین ۱ تا ۱۰۰ نویسه باشد.');
        value = t;
      }
      await setSetting(env, pending.key, value);
      await logAdmin(env, actor, 'تغییر تنظیمات (تلگرام)', pending.key);
      const s = await settingsScreen(env);
      return done(s.text, s.kb);
    }
    case 'find': {
      const o = await getOrder(env, t);
      if (!o) return invalid('سفارشی با این شناسه پیدا نشد.');
      return done(await orderText(env, o), orderKeyboard(o));
    }
  }
  return false;
}
