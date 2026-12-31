/**
 * Owner-only control panel inside the Telegram bot.
 *
 * Covers the same capabilities as the web admin panel: dashboard, orders,
 * gram rate and purchases, Fragment prices, products (active, stock, price,
 * name, profit), categories, accounting, transactions and CSV export,
 * customers, logs, settings and bulk price recalculation.
 *
 * Callbacks use the `adm:` prefix, so bot.ts only routes them for the owner.
 * Multi-step inputs (a new price, stock count, name...) are kept in KV for
 * 10 minutes; the owner's next message is consumed as the answer. /cancel
 * aborts.
 */
import type { Product, WorkerEnv } from '../types.js';
import { getSettings, setSetting } from '../config.js';
import { adminLogLabel } from '../lib/admin.js';
import {
  adjustStock, getCategory, getOrder, getProduct, listCategories, listProducts, logAdmin,
  setProductActive, updateCategory, updateProduct,
} from '../db/queries.js';
import { fetchGramRate, gramHistory, setGramRateManual, storeGramRate } from '../pricing/gram.js';
import {
  listFragmentPrices, setFragmentAutoFetch, setFragmentPriceManual, syncFragmentPrices,
} from '../pricing/fragment.js';
import { computeProductPricing } from '../pricing/engine.js';
import {
  addGramLot, exportOrdersCsv, exportTransactionsCsv, getAccountingSummary, listTransactions,
} from '../pricing/accounting.js';
import { editMessageText, escHtml, sendDocument, sendMessage } from './api.js';
import {
  adminKeyboard, customersText, fragmentText, gramText, logsText, orderKeyboard, orderText,
} from './admin.js';

// ── Pending text input ──────────────────────────────────────────────────────

type Pending =
  | { action: 'gramset' }
  | { action: 'gramlot' }
  | { action: 'fragedit'; key: string }
  | { action: 'pstockset'; id: string }
  | { action: 'pname'; id: string }
  | { action: 'pprofit'; id: string }
  | { action: 'setting'; key: string }
  | { action: 'find' };

const pendingKey = (chatId: number | string) => `bot:admin:await:${chatId}`;

async function setPending(env: WorkerEnv, chatId: number | string, p: Pending): Promise<void> {
  await env.CACHE.put(pendingKey(chatId), JSON.stringify(p), { expirationTtl: 600 });
}

export async function cancelAdminInput(env: WorkerEnv, chatId: number | string): Promise<void> {
  await env.CACHE.delete(pendingKey(chatId));
}

const SETTING_LABELS: Record<string, string> = {
  gram_min_buy: 'حداقل خرید گرام',
  gram_transfer_fee: 'کارمزد انتقال گرام',
  price_update_minutes: 'فاصلهٔ به‌روزرسانی قیمت (دقیقه)',
  shop_name: 'نام فروشگاه',
  shop_tagline: 'شعار فروشگاه',
};
const NUMERIC_SETTINGS = new Set(['gram_min_buy', 'gram_transfer_fee', 'price_update_minutes']);

/** Parse a number, accepting Persian/Arabic digits and thousand separators. */
function parseNum(raw: string): number | null {
  const t = raw.trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[,٬]/g, '')
    .replace(/٫/g, '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const fmt = (n: number | null | undefined): string =>
  Math.round(Number(n ?? 0) || 0).toLocaleString('fa-IR');

const home = { text: '🏠 پنل مدیریت', callback_data: 'adm:panel' };

async function render(env: WorkerEnv, chatId: number | string, messageId: number, text: string, kb: unknown): Promise<void> {
  if (messageId) {
    const ok = await editMessageText(env, chatId, messageId, text, { parse_mode: 'HTML', reply_markup: kb });
    if (ok) return;
  }
  await sendMessage(env, chatId, text, { parse_mode: 'HTML', reply_markup: kb });
}

// ── Screens ─────────────────────────────────────────────────────────────────

function productText(p: Product): string {
  return [
    `<b>📦 ${escHtml(p.name)}</b>`,
    `وضعیت: ${p.is_active ? '🟢 فعال' : '⚪️ غیرفعال'}`,
    `موجودی: ${fmt(p.stock)}`,
    `قیمت خرید: ${fmt(p.cost_toman)} تومان`,
    `قیمت فروش: ${fmt(p.sale_price)} تومان`,
    `روش سود: ${escHtml(p.profit_method)} — مقدار: ${fmt(p.profit_value)}`,
    `گرام در هر واحد: ${p.gram_amount}`,
  ].join('\n');
}

function productKeyboard(p: Product): unknown {
  return {
    inline_keyboard: [
      [
        { text: p.is_active ? '⚪️ غیرفعال‌سازی' : '🟢 فعال‌سازی', callback_data: `adm:ptog:${p.id}` },
        { text: '🔄 بازمحاسبه قیمت', callback_data: `adm:precalc:${p.id}` },
      ],
      [
        { text: '➖ موجودی', callback_data: `adm:pstock:${p.id}:-1` },
        { text: '➕ موجودی', callback_data: `adm:pstock:${p.id}:1` },
      ],
      [
        { text: '✏️ تنظیم موجودی', callback_data: `adm:pstockset:${p.id}` },
        { text: '✏️ نام', callback_data: `adm:pname:${p.id}` },
      ],
      [{ text: '✏️ مقدار سود', callback_data: `adm:pprofit:${p.id}` }],
      [{ text: '🔙 محصولات', callback_data: `adm:pcat:${p.category_id}` }, home],
    ],
  };
}

async function productsScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  const cats = await listCategories(env);
  return {
    text: '<b>📦 محصولات</b>\nیک دسته‌بندی را انتخاب کنید.',
    kb: {
      inline_keyboard: [
        ...cats.map((c) => [{ text: `${c.icon || '📦'} ${c.name}`, callback_data: `adm:pcat:${c.id}` }]),
        [home],
      ],
    },
  };
}

async function categoryProductsScreen(env: WorkerEnv, categoryId: string): Promise<{ text: string; kb: unknown }> {
  const cat = await getCategory(env, categoryId);
  const products = await listProducts(env, { categoryId, activeOnly: false });
  return {
    text: `<b>📦 ${escHtml(cat?.name ?? 'دسته‌بندی')}</b>\n${products.length} محصول`,
    kb: {
      inline_keyboard: [
        ...products.map((p) => [{ text: `${p.is_active ? '🟢' : '⚪️'} ${p.name}`, callback_data: `adm:prod:${p.id}` }]),
        [{ text: '🔙 دسته‌بندی‌ها', callback_data: 'adm:prods' }, home],
      ],
    },
  };
}

async function categoriesScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  const cats = await listCategories(env);
  return {
    text: '<b>🗂 دسته‌بندی‌ها</b>\nبرای فعال/غیرفعال کردن، روی هر دسته بزنید.',
    kb: {
      inline_keyboard: [
        ...cats.map((c) => [{
          text: `${c.is_active ? '🟢' : '⚪️'} ${c.icon || ''} ${c.name}`.trim(),
          callback_data: `adm:ctog:${c.id}`,
        }]),
        [home],
      ],
    },
  };
}

async function gramScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  return {
    text: await gramText(env),
    kb: {
      inline_keyboard: [
        [{ text: '🔄 به‌روزرسانی از نوبیتکس', callback_data: 'adm:refreshgram' }],
        [{ text: '✏️ تنظیم دستی نرخ', callback_data: 'adm:gramset' }],
        [{ text: '🧾 ثبت خرید گرام', callback_data: 'adm:gramlot' }],
        [{ text: '📜 تاریخچهٔ نرخ', callback_data: 'adm:gramhist' }, home],
      ],
    },
  };
}

async function fragmentScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  const rows = await listFragmentPrices(env);
  return {
    text: await fragmentText(env),
    kb: {
      inline_keyboard: [
        ...rows.map((r) => [
          { text: `✏️ ${r.product_key}`, callback_data: `adm:fragedit:${r.product_key}` },
          { text: `${r.auto_fetch ? '🤖 خودکار' : '✋ دستی'}`, callback_data: `adm:fragauto:${r.product_key}` },
        ]),
        [{ text: '🔄 همگام‌سازی', callback_data: 'adm:syncfragment' }, home],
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

const BACK_ONLY = { inline_keyboard: [[home]] };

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
  const [, action = '', a = '', b = ''] = data.split(':');
  const actor = adminLogLabel(chatId);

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
    case 'prods': {
      const s = await productsScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'pcat': {
      const s = await categoryProductsScreen(env, a);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'prod': {
      const p = await getProduct(env, a);
      if (!p) { await render(env, chatId, messageId, '❌ محصول یافت نشد.', BACK_ONLY); return true; }
      await render(env, chatId, messageId, productText(p), productKeyboard(p));
      return true;
    }
    case 'ptog': {
      const p = await getProduct(env, a);
      if (p) {
        await setProductActive(env, p.id, !p.is_active);
        await logAdmin(env, actor, p.is_active ? 'غیرفعال‌سازی محصول (تلگرام)' : 'فعال‌سازی محصول (تلگرام)', p.name);
      }
      const fresh = await getProduct(env, a);
      await render(env, chatId, messageId, fresh ? productText(fresh) : '❌ محصول یافت نشد.', fresh ? productKeyboard(fresh) : BACK_ONLY);
      return true;
    }
    case 'pstock': {
      const p = await getProduct(env, a);
      if (p) {
        const delta = Number(b);
        if (Number.isFinite(delta)) await adjustStock(env, p.id, delta);
        await logAdmin(env, actor, 'تغییر موجودی (تلگرام)', `${p.name}: ${delta}`);
      }
      const fresh = await getProduct(env, a);
      await render(env, chatId, messageId, fresh ? productText(fresh) : '❌ محصول یافت نشد.', fresh ? productKeyboard(fresh) : BACK_ONLY);
      return true;
    }
    case 'precalc': {
      const p = await getProduct(env, a);
      if (p) {
        const pr = await computeProductPricing(env, p);
        await updateProduct(env, p.id, { cost_toman: pr.cost_toman, sale_price: pr.sale_price });
        await logAdmin(env, actor, 'بازمحاسبه قیمت (تلگرام)', p.name);
      }
      const fresh = await getProduct(env, a);
      await render(env, chatId, messageId, fresh ? productText(fresh) : '❌ محصول یافت نشد.', fresh ? productKeyboard(fresh) : BACK_ONLY);
      return true;
    }
    case 'pstockset':
    case 'pname':
    case 'pprofit': {
      const map = { pstockset: 'pstockset', pname: 'pname', pprofit: 'pprofit' } as const;
      await setPending(env, chatId, { action: map[action], id: a } as Pending);
      const hint = action === 'pname' ? 'نام جدید محصول را بفرستید.'
        : action === 'pprofit' ? 'مقدار سود جدید را (عدد) بفرستید.'
        : 'موجودی جدید را (عدد) بفرستید.';
      await render(env, chatId, messageId, `<b>✏️ ${hint}</b>\nبرای لغو /cancel.`, BACK_ONLY);
      return true;
    }
    case 'cats': {
      const s = await categoriesScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'ctog': {
      const c = await getCategory(env, a);
      if (c) {
        await updateCategory(env, a, { is_active: c.is_active ? 0 : 1 });
        await logAdmin(env, actor, 'تغییر وضعیت دسته‌بندی (تلگرام)', c.name);
      }
      const s = await categoriesScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'recalcall': {
      const products = await listProducts(env, { activeOnly: false });
      let n = 0;
      for (const p of products) {
        const pr = await computeProductPricing(env, p);
        await updateProduct(env, p.id, { cost_toman: pr.cost_toman, sale_price: pr.sale_price });
        n++;
      }
      await logAdmin(env, actor, 'بازمحاسبه همهٔ قیمت‌ها (تلگرام)', String(n));
      await render(env, chatId, messageId, `<b>🔄 قیمت ${fmt(n)} محصول بازمحاسبه شد.</b>`, adminKeyboard());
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
    case 'gram': {
      const s = await gramScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'refreshgram': {
      const fetched = await fetchGramRate(env);
      await storeGramRate(env, fetched);
      await logAdmin(env, actor, 'به‌روزرسانی نرخ گرام (تلگرام)', fetched.source);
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
    case 'fragment': {
      const s = await fragmentScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'syncfragment': {
      const r = await syncFragmentPrices(env);
      await logAdmin(env, actor, 'همگام‌سازی Fragment (تلگرام)', `updated=${r.updated} failed=${r.failed}`);
      const s = await fragmentScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'fragedit': {
      await setPending(env, chatId, { action: 'fragedit', key: a });
      await render(env, chatId, messageId, `<b>✏️ قیمت دستی «${escHtml(a)}» را (به گرام) بفرستید.</b>\nبرای لغو /cancel.`, BACK_ONLY);
      return true;
    }
    case 'fragauto': {
      const row = (await listFragmentPrices(env)).find((r) => r.product_key === a);
      if (row) {
        await setFragmentAutoFetch(env, a, !row.auto_fetch);
        await logAdmin(env, actor, 'تغییر حالت خودکار Fragment (تلگرام)', a);
      }
      const s = await fragmentScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'find': {
      await setPending(env, chatId, { action: 'find' });
      await render(env, chatId, messageId, '<b>🔍 شناسهٔ سفارش را بفرستید.</b>\nبرای لغو /cancel.', BACK_ONLY);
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
  const pending = await env.CACHE.get<Pending>(pendingKey(chatId), 'json');
  if (!pending) return false;

  const t = text.trim();
  const actor = adminLogLabel(chatId);
  const done = async (body: string, kb: unknown = adminKeyboard()) => {
    await env.CACHE.delete(pendingKey(chatId));
    await sendMessage(env, chatId, body, { parse_mode: 'HTML', reply_markup: kb });
    return true;
  };
  const invalid = async (msg: string) => {
    await sendMessage(env, chatId,
      `<b>❌ ${escHtml(msg)}</b>\nدوباره بفرستید یا /cancel را بزنید.`, { parse_mode: 'HTML' });
    return true;
  };

  if (t === '/cancel' || t === '❌ انصراف') {
    await env.CACHE.delete(pendingKey(chatId));
    await sendMessage(env, chatId, '<b>↩️ لغو شد.</b>', { parse_mode: 'HTML', reply_markup: adminKeyboard() });
    return true;
  }

  switch (pending.action) {
    case 'gramset': {
      const n = parseNum(t);
      if (n === null || n <= 0) return invalid('نرخ نامعتبر است.');
      await setGramRateManual(env, n);
      await logAdmin(env, actor, 'تنظیم دستی نرخ گرام (تلگرام)', String(n));
      return done(await gramText(env));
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
    case 'fragedit': {
      const n = parseNum(t);
      if (n === null || n <= 0) return invalid('قیمت نامعتبر است.');
      await setFragmentPriceManual(env, pending.key, n);
      await logAdmin(env, actor, 'تنظیم دستی قیمت Fragment (تلگرام)', pending.key);
      return done(await fragmentText(env), adminKeyboard());
    }
    case 'pstockset': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('موجودی نامعتبر است.');
      const p = await getProduct(env, pending.id);
      if (!p) return done('❌ محصول یافت نشد.');
      await adjustStock(env, p.id, n - p.stock);
      await logAdmin(env, actor, 'تنظیم موجودی (تلگرام)', `${p.name}: ${n}`);
      const fresh = (await getProduct(env, p.id)) ?? p;
      return done(productText(fresh), productKeyboard(fresh));
    }
    case 'pname': {
      if (!t || t.length > 100) return invalid('نام باید بین ۱ تا ۱۰۰ نویسه باشد.');
      await updateProduct(env, pending.id, { name: t });
      await logAdmin(env, actor, 'تغییر نام محصول (تلگرام)', t);
      const fresh = await getProduct(env, pending.id);
      return fresh ? done(productText(fresh), productKeyboard(fresh)) : done('❌ محصول یافت نشد.');
    }
    case 'pprofit': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('مقدار سود نامعتبر است.');
      await updateProduct(env, pending.id, { profit_value: n });
      const p = await getProduct(env, pending.id);
      if (!p) return done('❌ محصول یافت نشد.');
      const pr = await computeProductPricing(env, p);
      await updateProduct(env, p.id, { cost_toman: pr.cost_toman, sale_price: pr.sale_price });
      await logAdmin(env, actor, 'تغییر مقدار سود (تلگرام)', p.name);
      const fresh = (await getProduct(env, p.id)) ?? p;
      return done(productText(fresh), productKeyboard(fresh));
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
