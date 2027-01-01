/**
 * Owner-only control panel inside the Telegram bot.
 *
 * Covers: orders (list, status, recipient, notes), Stars prices,
 * products and categories (see admin-catalog.ts), the mandatory channel,
 * accounting, transactions and CSV export, customers, logs, settings, and bulk
 * price recalculation.
 *
 * Callbacks use the `adm:` prefix, so bot.ts only routes them for the owner.
 */
import type { WorkerEnv } from '../types.js';
import {
  getRequiredChannels, getSettings, getStarsUnitCost, getStarsUnitPrice, MAX_REQUIRED_CHANNELS, setRequiredChannels,
  setSetting, STARS_COST_KEY, STARS_PRICE_KEY,
} from '../config.js';
import { adminLogLabel } from '../lib/admin.js';
import { getOrder, logAdmin, updateOrderStatus } from '../db/queries.js';
import {
  exportOrdersCsv, exportTransactionsCsv, getAccountingSummary, listTransactions, recordTransaction,
} from '../pricing/accounting.js';
import { escHtml, sendDocument, sendMessage } from './api.js';
import { botCanReadChannel, normalizeChannel } from './gate.js';
import {
  adminKeyboard, customersText, logsText, orderKeyboard, orderText,
} from './admin.js';
import {
  BACK_ONLY, clearPending, fmt, getPending, home, parseNum, render, setPending,
  type Pending, cancelAdminInput,
} from './admin-ui.js';
import { handleCatalogCallback, handleCatalogInput } from './admin-catalog.js';
import { fetchGramQuote, gramDigits, gramFinance, gramKeyboard, gramScreenText } from './gram-price.js';
import {
  buyersView, channelStatsView, createCampaignLink, eventsCsv, linksView, recentView, revokeCampaignLink,
} from './channel-stats.js';

export { cancelAdminInput } from './admin-ui.js';

const SETTING_LABELS: Record<string, string> = {
  shop_name: 'نام فروشگاه',
  shop_tagline: 'شعار فروشگاه',
  topup_card_number: 'شماره کارت شارژ',
  topup_card_holder: 'نام صاحب کارت',
  topup_min_toman: 'حداقل شارژ کیف پول (تومان)',
};
const NUMERIC_SETTINGS = new Set(['topup_min_toman']);

const ORDER_FIELDS: Record<'recipient' | 'notes', string> = {
  recipient: 'گیرنده',
  notes: 'یادداشت',
};

// ── Screens ─────────────────────────────────────────────────────────────────

async function channelScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  const channels = await getRequiredChannels(env);
  const list = channels.length
    ? channels.map((c, i) => `${i + 1}. <b>${escHtml(c)}</b>`).join('\n')
    : '<b>غیرفعال</b>';
  const buttons: unknown[][] = channels.map((c) => [
    { text: `📊 ${c}`, callback_data: `adm:chstat:${c}` },
    { text: '🗑 حذف', callback_data: `adm:chdel:${c}` },
  ]);
  if (channels.length < MAX_REQUIRED_CHANNELS) buttons.push([{ text: '➕ افزودن کانال', callback_data: 'adm:channelset' }]);
  buttons.push([home]);
  return {
    text: [
      '<b>📣 کانال‌های اجباری</b>',
      `کانال‌های فعلی (${channels.length} از ${MAX_REQUIRED_CHANNELS}):`,
      list,
      'کاربران برای استفاده از ربات باید در همهٔ این کانال‌ها عضو باشند.',
      '⚠️ ربات باید در هر کانال ادمین باشد تا عضویت بررسی شود.',
    ].join('\n'),
    kb: { inline_keyboard: buttons },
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
  // The card number is shown as <code>: Telegram always draws it left-to-right, so Persian text around it cannot flip the digits.
  const lines = Object.keys(SETTING_LABELS).map((k) =>
    k === 'topup_card_number'
      ? `• ${SETTING_LABELS[k]}: <code>${escHtml(String(values[k]))}</code>`
      : `• ${SETTING_LABELS[k]}: <b>${escHtml(String(values[k]))}</b>`);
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
    '<b>💳 مالی (90 روز اخیر)</b>',
    `فروش: <b>${fmt(a.total_sales)}</b> تومان`,
    `هزینهٔ خرید: <b>${fmt(a.total_service_cost)}</b> تومان`,
    `سود خالص: <b>${fmt(a.total_profit)}</b> تومان`,
  ].join('\n');
}

async function transactionsText(env: WorkerEnv): Promise<string> {
  const rows = (await listTransactions(env, { limit: 15 })) as Record<string, unknown>[];
  if (rows.length === 0) return '<b>🧾 تراکنش‌ها</b>\nموردی وجود ندارد.';
  const lines = rows.map((r) => `• <b>${escHtml(String(r.type ?? ''))}</b> ${fmt(Number(r.amount_toman))} تومان — ${escHtml(String(r.description ?? ''))}`);
  return `<b>🧾 آخرین تراکنش‌ها</b>\n${lines.join('\n')}`;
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
    case 'gram': {
      // Live gram price, owner only (adm: callbacks are routed only for the owner).
      const [q, fin] = await Promise.all([fetchGramQuote(), gramFinance(env)]);
      await render(env, chatId, messageId, gramScreenText(q, fin), gramKeyboard());
      return true;
    }
    case 'fee': {
      await setPending(env, chatId, { action: 'transferfee' });
      await render(env, chatId, messageId,
        '<b>💸 هزینه انتقال ارز را به گرم بفرستید.</b>\nعدد، مثال: <code>0.002</code>\nبرای لغو /cancel.', BACK_ONLY);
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
    case 'channel': {
      const s = await channelScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'channelset': {
      const list = await getRequiredChannels(env);
      if (list.length >= MAX_REQUIRED_CHANNELS) {
        const s = await channelScreen(env);
        await render(env, chatId, messageId, s.text + `\n\n⚠️ حداکثر ${MAX_REQUIRED_CHANNELS} کانال می‌توان تنظیم کرد.`, s.kb);
        return true;
      }
      await setPending(env, chatId, { action: 'channel' });
      await render(env, chatId, messageId,
        '<b>✏️ یوزرنیم کانال را بفرستید.</b>\nمثال: <code>@mychannel</code> یا لینک <code>https://t.me/mychannel</code>\nبرای لغو /cancel.', BACK_ONLY);
      return true;
    }
    case 'chstat':
    case 'chlinks':
    case 'chbuyers':
    case 'chrecent': {
      // adm:<view>:@channel — statistics screens of one required channel
      const channel = normalizeChannel(a);
      if (!channel || !(await getRequiredChannels(env)).includes(channel)) {
        const s = await channelScreen(env);
        await render(env, chatId, messageId, s.text, s.kb);
        return true;
      }
      const view = action === 'chstat' ? await channelStatsView(env, channel)
        : action === 'chlinks' ? await linksView(env, channel)
        : action === 'chbuyers' ? await buyersView(env, channel)
        : await recentView(env, channel);
      await render(env, chatId, messageId, view.text, view.kb);
      return true;
    }
    case 'chcsv': {
      // adm:chcsv:@channel — the file is sent only when the admin asks for it
      const channel = normalizeChannel(a);
      if (!channel || !(await getRequiredChannels(env)).includes(channel)) return true;
      await sendDocument(env, chatId, `channel-${channel.slice(1)}.csv`, await eventsCsv(env, channel),
        `رویدادهای ورود و خروج ${channel}`);
      return true;
    }
    case 'chlink': {
      // adm:chlink:@channel — ask for the campaign name
      const channel = normalizeChannel(a);
      if (!channel || !(await getRequiredChannels(env)).includes(channel)) return true;
      await setPending(env, chatId, { action: 'chlink', channel });
      await render(env, chatId, messageId,
        `<b>➕ نام کمپین را بفرستید.</b>\nاین نام روی لینک دعوت و در آمار نمایش داده می‌شود (حداکثر 32 نویسه).\nمثال: <code>instagram</code>\nبرای لغو /cancel.`,
        { inline_keyboard: [[{ text: '🔙 لینک‌های دعوت', callback_data: `adm:chlinks:${channel}` }]] });
      return true;
    }
    case 'chrev': {
      // adm:chrev:<linkId> — revoke a campaign link, then show the list again
      const channel = await revokeCampaignLink(env, a);
      if (channel) {
        await logAdmin(env, actor, 'باطل کردن لینک دعوت کمپین (تلگرام)', channel);
        const view = await linksView(env, channel);
        await render(env, chatId, messageId, view.text, view.kb);
      }
      return true;
    }
    case 'chdel': {
      // adm:chdel:@channel — remove one required channel
      const target = normalizeChannel(a);
      const list = await getRequiredChannels(env);
      if (target && list.includes(target)) {
        await setRequiredChannels(env, list.filter((c) => c !== target));
        await logAdmin(env, actor, 'حذف کانال اجباری (تلگرام)', target);
      }
      const s = await channelScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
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
    case 'chlink': {
      if (!t || t.length > 32) return invalid('نام کمپین باید بین 1 تا 32 نویسه باشد.');
      const url = await createCampaignLink(env, pending.channel, t);
      if (!url) return invalid('ساخت لینک انجام نشد. مطمئن شوید ربات در کانال ادمین است و اجازه‌ی دعوت دارد.');
      await logAdmin(env, actor, 'ساخت لینک دعوت کمپین (تلگرام)', `${pending.channel}: ${t}`);
      const view = await linksView(env, pending.channel);
      return done(view.text, view.kb);
    }
    case 'channel': {
      const channel = normalizeChannel(t);
      if (!channel) return invalid('یوزرنیم کانال نامعتبر است. مثال: @mychannel');
      const list = await getRequiredChannels(env);
      if (list.includes(channel)) return invalid('این کانال قبلاً اضافه شده است.');
      if (list.length >= MAX_REQUIRED_CHANNELS) return invalid(`حداکثر ${MAX_REQUIRED_CHANNELS} کانال می‌توان تنظیم کرد.`);
      await setRequiredChannels(env, [...list, channel]);
      await logAdmin(env, actor, 'افزودن کانال اجباری (تلگرام)', channel);
      const s = await channelScreen(env);
      const access = await botCanReadChannel(env, channel, chatId as number);
      const warn = access ? '' : '\n\n⚠️ ربات به این کانال دسترسی ندارد. ربات را ادمین کانال کنید تا عضویت بررسی شود.';
      return done(s.text + warn, s.kb);
    }
    case 'transferfee': {
      const grams = parseNum(t);
      if (grams === null || grams <= 0) return invalid('هزینه نامعتبر است. عددی بزرگ‌تر از صفر بفرستید، مثال: 0.002');
      // The admin types grams; the ledger stores toman at the live price. Sale and cost prices are not touched.
      const q = await fetchGramQuote();
      if (!q) return invalid('قیمت گرام در دسترس نیست. کمی بعد دوباره امتحان کنید.');
      const toman = Math.round(grams * q.tomanPerGram);
      await recordTransaction(env, { type: 'fee', amount_toman: -toman, fee_toman: toman, description: 'هزینه انتقال ارز' });
      await logAdmin(env, actor, 'ثبت هزینه انتقال ارز (گرم)', String(grams));
      const fin = await gramFinance(env);
      return done(`<b>✅ هزینه انتقال ارز ${gramDigits(grams)} گرم ثبت شد.</b>\n\n${gramScreenText(q, fin)}`, gramKeyboard());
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
    case 'ofield': {
      const value = t === '-' ? null : t;
      if (value !== null && (!value || value.length > 300)) return invalid('متن باید بین 1 تا 300 نویسه باشد.');
      const o = await getOrder(env, pending.id);
      if (!o) return done('❌ سفارش یافت نشد.');
      await updateOrderStatus(env, o.id, { [pending.field]: value } as { recipient?: string | null; notes?: string | null });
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
        if (!t || t.length > 100) return invalid('متن باید بین 1 تا 100 نویسه باشد.');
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
