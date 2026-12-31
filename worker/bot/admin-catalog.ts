/**
 * Owner's Telegram panel: products and categories.
 *
 * Covers everything the web admin panel did for the catalog: create, edit
 * (all fields), toggle, stock, recalculate, and delete for products; create,
 * edit, toggle, and delete for categories. Callbacks use the `adm:` prefix and
 * are only routed here for the owner (see bot.ts).
 *
 * Callback data stays under Telegram's 64-byte limit: category choices are
 * sent as list indexes, not as IDs.
 */
import type { Category, Product, WorkerEnv } from '../types.js';
import { adminLogLabel } from '../lib/admin.js';
import { isCostSource, isProfitMethod } from '../lib/validation.js';
import {
  adjustStock, createCategory, createProduct, deleteCategory, deleteProduct, getCategory,
  getProduct, listCategories, listProducts, logAdmin, setProductActive, updateCategory,
  updateProduct, type ProductInput,
} from '../db/queries.js';
import { computeProductPricing } from '../pricing/engine.js';
import { escHtml, sendMessage } from './api.js';
import {
  BACK_ONLY, cancelBtn, clearPending, fmt, getPending, home, parseNum, render, setPending,
  type CategoryTextField, type NewProductStep, type Pending, type ProductDraft,
  type ProductTextField,
} from './admin-ui.js';

// ── Labels & rules ──────────────────────────────────────────────────────────

const SOURCE_LABELS: Record<string, string> = {
  manual: 'دستی (تومان)',
  labor: 'کار/خدمت (تومان)',
  stars: 'استارز (گرام)',
  reaction: 'ری‌اکشن (گرام)',
  gram: 'شارژ گرام (گرام)',
};
const GRAM_SOURCES = new Set(['stars', 'reaction', 'gram']);
const METHOD_LABELS: Record<string, string> = {
  percent: 'درصد سود',
  fixed: 'مبلغ ثابت سود',
  manual: 'قیمت فروش دستی',
};
const ROUND_OPTIONS = [0, 1000, 5000, 10000];

const PRODUCT_TEXT_FIELDS: Record<ProductTextField, string> = {
  description: 'توضیحات',
  image_url: 'آدرس تصویر (https)',
  cost_toman: 'هزینه خرید (تومان)',
  gram_amount: 'مقدار گرام در هر واحد',
  profit_value: 'مقدار سود',
  sale_price: 'قیمت فروش دستی (تومان)',
  sort_order: 'ترتیب نمایش',
};
const CATEGORY_TEXT_FIELDS: Record<CategoryTextField, string> = {
  name: 'نام دسته‌بندی',
  icon: 'نماد (emoji)',
  sort_order: 'ترتیب نمایش',
  description: 'توضیحات',
};

const actorOf = (chatId: number | string) => adminLogLabel(chatId);

// ── Product screens ─────────────────────────────────────────────────────────

export function productText(p: Product): string {
  return [
    `<b>📦 ${escHtml(p.name)}</b>`,
    `وضعیت: ${p.is_active ? '🟢 فعال' : '⚪️ غیرفعال'}`,
    `موجودی: ${fmt(p.stock)}`,
    `منبع هزینه: ${escHtml(p.cost_source)}`,
    `قیمت خرید: ${fmt(p.cost_toman)} تومان`,
    `قیمت فروش: ${fmt(p.sale_price)} تومان`,
    `روش سود: ${escHtml(p.profit_method)} — مقدار: ${fmt(p.profit_value)}`,
    `گرام در هر واحد: ${p.gram_amount}`,
    `گرد کردن: ${p.round_to ? fmt(p.round_to) : 'بدون'}`,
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
      [{ text: '🛠 ویرایش کامل', callback_data: `adm:pedit:${p.id}` }],
      [{ text: '🗑 حذف محصول', callback_data: `adm:pdel:${p.id}` }],
      [{ text: '🔙 محصولات', callback_data: `adm:pcat:${p.category_id}` }, home],
    ],
  };
}

function productEditKeyboard(p: Product): unknown {
  const textBtns = (Object.keys(PRODUCT_TEXT_FIELDS) as ProductTextField[]).map((f) => ({
    text: PRODUCT_TEXT_FIELDS[f], callback_data: `adm:pf:${p.id}:${f}`,
  }));
  const rows: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < textBtns.length; i += 2) rows.push(textBtns.slice(i, i + 2));
  rows.push([
    { text: '🗂 دسته‌بندی', callback_data: `adm:pchoose:${p.id}:category` },
    { text: '🏷 منبع هزینه', callback_data: `adm:pchoose:${p.id}:cost_source` },
  ]);
  rows.push([
    { text: '📈 روش سود', callback_data: `adm:pchoose:${p.id}:profit_method` },
    { text: '⚙️ گرد کردن', callback_data: `adm:pchoose:${p.id}:round_to` },
  ]);
  rows.push([{ text: '🔙 محصول', callback_data: `adm:prod:${p.id}` }, home]);
  return { inline_keyboard: rows };
}

export async function productsScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  const cats = await listCategories(env);
  return {
    text: '<b>📦 محصولات</b>\nیک دسته‌بندی را انتخاب کنید یا محصول جدید بسازید.',
    kb: {
      inline_keyboard: [
        ...cats.map((c) => [{ text: `${c.icon || '📦'} ${c.name}`, callback_data: `adm:pcat:${c.id}` }]),
        [{ text: '➕ محصول جدید', callback_data: 'adm:pnew' }],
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
        [{ text: '➕ محصول جدید', callback_data: 'adm:pnew' }],
        [{ text: '🔙 دسته‌بندی‌ها', callback_data: 'adm:prods' }, home],
      ],
    },
  };
}

// ── Category screens ────────────────────────────────────────────────────────

function categoryText(c: Category): string {
  return [
    `<b>🗂 ${escHtml(c.icon ?? '')} ${escHtml(c.name)}</b>`,
    `وضعیت: ${c.is_active ? '🟢 فعال' : '⚪️ غیرفعال'}`,
    `ترتیب نمایش: ${c.sort_order}`,
    `توضیحات: ${escHtml(c.description ?? '—')}`,
  ].join('\n');
}

function categoryKeyboard(c: Category): unknown {
  return {
    inline_keyboard: [
      [
        { text: '✏️ نام', callback_data: `adm:cf:${c.id}:name` },
        { text: '🖼 نماد', callback_data: `adm:cf:${c.id}:icon` },
      ],
      [
        { text: '🔢 ترتیب', callback_data: `adm:cf:${c.id}:sort_order` },
        { text: '📝 توضیحات', callback_data: `adm:cf:${c.id}:description` },
      ],
      [
        { text: c.is_active ? '⚪️ غیرفعال‌سازی' : '🟢 فعال‌سازی', callback_data: `adm:ctog:${c.id}` },
        { text: '🗑 حذف', callback_data: `adm:cdel:${c.id}` },
      ],
      [{ text: '🔙 دسته‌بندی‌ها', callback_data: 'adm:cats' }, home],
    ],
  };
}

async function categoriesScreen(env: WorkerEnv): Promise<{ text: string; kb: unknown }> {
  const cats = await listCategories(env);
  return {
    text: '<b>🗂 دسته‌بندی‌ها</b>\nیک دسته‌بندی را برای ویرایش انتخاب کنید.',
    kb: {
      inline_keyboard: [
        ...cats.map((c) => [{
          text: `${c.is_active ? '🟢' : '⚪️'} ${c.icon || ''} ${c.name}`.trim(),
          callback_data: `adm:cat:${c.id}`,
        }]),
        [{ text: '➕ دسته‌بندی جدید', callback_data: 'adm:cnew' }],
        [home],
      ],
    },
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Recompute cost and sale price after any change that affects them. */
async function recalcProduct(env: WorkerEnv, id: string): Promise<Product | null> {
  const p = await getProduct(env, id);
  if (!p) return null;
  const pr = await computeProductPricing(env, p);
  await updateProduct(env, id, { cost_toman: pr.cost_toman, sale_price: pr.sale_price });
  return getProduct(env, id);
}

async function showProduct(env: WorkerEnv, chatId: number | string, messageId: number, id: string): Promise<void> {
  const p = await getProduct(env, id);
  if (!p) {
    await render(env, chatId, messageId, '❌ محصول یافت نشد.', BACK_ONLY);
    return;
  }
  await render(env, chatId, messageId, productText(p), productKeyboard(p));
}

async function showCategory(env: WorkerEnv, chatId: number | string, messageId: number, id: string): Promise<void> {
  const c = await getCategory(env, id);
  if (!c) {
    await render(env, chatId, messageId, '❌ دسته‌بندی یافت نشد.', BACK_ONLY);
    return;
  }
  await render(env, chatId, messageId, categoryText(c), categoryKeyboard(c));
}

function invalidMsg(msg: string): string {
  return `<b>❌ ${escHtml(msg)}</b>\nدوباره بفرستید یا /cancel را بزنید.`;
}

// ── Product wizard (new product) ────────────────────────────────────────────

async function newStepView(env: WorkerEnv, step: NewProductStep, draft: ProductDraft): Promise<{ text: string; kb: unknown }> {
  const back = { inline_keyboard: [[cancelBtn]] };
  switch (step) {
    case 'name':
      return { text: '<b>➕ محصول جدید — ۱ از ۷</b>\nنام محصول را بفرستید.\nبرای لغو /cancel.', kb: back };
    case 'category': {
      const cats = await listCategories(env);
      if (cats.length === 0) {
        return {
          text: '<b>⚠️ هنوز دسته‌بندی‌ای وجود ندارد.</b>\nابتدا یک دسته‌بندی بسازید.',
          kb: { inline_keyboard: [[{ text: '➕ دسته‌بندی جدید', callback_data: 'adm:cnew' }], [cancelBtn]] },
        };
      }
      return {
        text: '<b>➕ محصول جدید — ۲ از ۷</b>\nدسته‌بندی را انتخاب کنید.',
        kb: {
          inline_keyboard: [
            ...cats.map((c, i) => [{ text: `${c.icon || '📦'} ${c.name}`, callback_data: `adm:npcat:${i}` }]),
            [cancelBtn],
          ],
        },
      };
    }
    case 'source':
      return {
        text: '<b>➕ محصول جدید — ۳ از ۷</b>\nمنبع هزینه را انتخاب کنید.',
        kb: {
          inline_keyboard: [
            ...Object.keys(SOURCE_LABELS).map((s) => [{ text: SOURCE_LABELS[s], callback_data: `adm:npsrc:${s}` }]),
            [cancelBtn],
          ],
        },
      };
    case 'gram_amount':
      return { text: '<b>➕ محصول جدید — ۴ از ۷</b>\nمقدار گرام مصرفی در هر واحد را بفرستید (عدد).', kb: back };
    case 'cost_toman':
      return { text: '<b>➕ محصول جدید — ۴ از ۷</b>\nهزینه خرید به تومان را بفرستید (عدد).', kb: back };
    case 'method':
      return {
        text: '<b>➕ محصول جدید — ۵ از ۷</b>\nروش محاسبه قیمت فروش را انتخاب کنید.',
        kb: {
          inline_keyboard: [
            ...Object.keys(METHOD_LABELS).map((m) => [{ text: METHOD_LABELS[m], callback_data: `adm:npmth:${m}` }]),
            [cancelBtn],
          ],
        },
      };
    case 'profit_value':
      return {
        text: `<b>➕ محصول جدید — ۶ از ۷</b>\n${draft.profit_method === 'percent' ? 'درصد سود' : 'مبلغ سود (تومان)'} را بفرستید (عدد).`,
        kb: back,
      };
    case 'sale_price':
      return { text: '<b>➕ محصول جدید — ۶ از ۷</b>\nقیمت فروش دستی (تومان) را بفرستید (عدد).', kb: back };
    case 'round':
      return {
        text: '<b>➕ محصول جدید — ۷ از ۸</b>\nگرد کردن قیمت فروش را انتخاب کنید.',
        kb: {
          inline_keyboard: [
            ROUND_OPTIONS.map((r) => ({ text: r === 0 ? 'بدون گرد کردن' : fmt(r), callback_data: `adm:nprnd:${r}` })),
            [cancelBtn],
          ],
        },
      };
    case 'stock':
      return { text: '<b>➕ محصول جدید — ۸ از ۸</b>\nموجودی اولیه را بفرستید (عدد؛ صفر برای بدون موجودی).', kb: back };
    case 'confirm': {
      const cat = draft.category_id ? await getCategory(env, draft.category_id) : null;
      const text = [
        '<b>✅ بررسی محصول جدید</b>',
        `نام: ${escHtml(draft.name ?? '')}`,
        `دسته‌بندی: ${escHtml(cat?.name ?? '—')}`,
        `منبع هزینه: ${SOURCE_LABELS[draft.cost_source ?? ''] ?? '—'}`,
        `هزینه خرید: ${fmt(draft.cost_toman)} تومان — گرام: ${draft.gram_amount ?? 0}`,
        `روش سود: ${METHOD_LABELS[draft.profit_method ?? ''] ?? '—'} — مقدار: ${fmt(draft.profit_value)}`,
        draft.profit_method === 'manual' ? `قیمت فروش دستی: ${fmt(draft.sale_price)} تومان` : '',
        `گرد کردن: ${draft.round_to ? fmt(draft.round_to) : 'بدون'}`,
        `موجودی: ${fmt(draft.stock)}`,
      ].filter(Boolean).join('\n');
      return {
        text,
        kb: { inline_keyboard: [[{ text: '✅ ذخیره محصول', callback_data: 'adm:npsave' }], [cancelBtn]] },
      };
    }
  }
}

async function enterNewStep(
  env: WorkerEnv, chatId: number | string, messageId: number, step: NewProductStep, draft: ProductDraft,
): Promise<void> {
  await setPending(env, chatId, { action: 'pnew', step, draft });
  const v = await newStepView(env, step, draft);
  await render(env, chatId, messageId, v.text, v.kb);
}

/** Returns the wizard state if it is at the expected step; otherwise shows an error. */
async function wizardAt(
  env: WorkerEnv, chatId: number | string, messageId: number, expected: NewProductStep,
): Promise<{ step: NewProductStep; draft: ProductDraft } | null> {
  const p = await getPending(env, chatId);
  if (!p || p.action !== 'pnew' || p.step !== expected) {
    await render(env, chatId, messageId,
      '<b>⚠️ این مرحله منقضی شده.</b>\nاز «➕ محصول جدید» دوباره شروع کنید.', BACK_ONLY);
    return null;
  }
  return { step: p.step, draft: p.draft };
}

// ── Product field editing ───────────────────────────────────────────────────

function validateProductField(field: ProductTextField, raw: string): { value: string | number | null } | { error: string } {
  const t = raw.trim();
  switch (field) {
    case 'description':
      if (t === '-') return { value: null };
      if (!t || t.length > 1000) return { error: 'توضیحات باید بین ۱ تا ۱۰۰۰ نویسه باشد (برای پاک کردن «-»).' };
      return { value: t };
    case 'image_url':
      if (t === '-') return { value: null };
      if (!/^https:\/\/\S+$/.test(t) || t.length > 500) return { error: 'آدرس تصویر باید با https:// شروع شود (برای پاک کردن «-»).' };
      return { value: t };
    case 'sale_price': {
      if (t === '-') return { value: null };
      const n = parseNum(t);
      if (n === null || n < 0) return { error: 'قیمت فروش نامعتبر است (برای پاک کردن «-»).' };
      return { value: n };
    }
    case 'sort_order': {
      const n = parseNum(t);
      if (n === null || !Number.isInteger(n)) return { error: 'ترتیب نمایش باید عدد صحیح باشد.' };
      return { value: n };
    }
    default: {
      const n = parseNum(t);
      if (n === null || n < 0) return { error: 'عدد نامعتبر است.' };
      return { value: n };
    }
  }
}

function validateCategoryField(field: CategoryTextField, raw: string): { value: string | number | null } | { error: string } {
  const t = raw.trim();
  switch (field) {
    case 'name':
      if (!t || t.length > 100) return { error: 'نام باید بین ۱ تا ۱۰۰ نویسه باشد.' };
      return { value: t };
    case 'icon':
      if (t === '-') return { value: null };
      if (!t || t.length > 16) return { error: 'نماد نامعتبر است (برای پاک کردن «-»).' };
      return { value: t };
    case 'description':
      if (t === '-') return { value: null };
      if (!t || t.length > 300) return { error: 'توضیحات باید بین ۱ تا ۳۰۰ نویسه باشد (برای پاک کردن «-»).' };
      return { value: t };
    case 'sort_order': {
      const n = parseNum(t);
      if (n === null || !Number.isInteger(n)) return { error: 'ترتیب نمایش باید عدد صحیح باشد.' };
      return { value: n };
    }
  }
}

// ── Callback router ─────────────────────────────────────────────────────────

/**
 * Handle catalog callbacks. `parts` is the callback split on ':' (parts[0] is
 * 'adm'). Returns false for callbacks it does not own.
 */
export async function handleCatalogCallback(
  env: WorkerEnv, chatId: number | string, messageId: number, parts: string[],
): Promise<boolean> {
  const [, action = '', a = '', b = '', c = ''] = parts;
  const actor = actorOf(chatId);

  switch (action) {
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
      await showProduct(env, chatId, messageId, a);
      return true;
    }
    case 'ptog': {
      const p = await getProduct(env, a);
      if (p) {
        await setProductActive(env, p.id, !p.is_active);
        await logAdmin(env, actor, p.is_active ? 'غیرفعال‌سازی محصول (تلگرام)' : 'فعال‌سازی محصول (تلگرام)', p.name);
      }
      await showProduct(env, chatId, messageId, a);
      return true;
    }
    case 'pstock': {
      const p = await getProduct(env, a);
      if (p) {
        const delta = Number(b);
        if (Number.isFinite(delta)) await adjustStock(env, p.id, delta);
        await logAdmin(env, actor, 'تغییر موجودی (تلگرام)', `${p.name}: ${delta}`);
      }
      await showProduct(env, chatId, messageId, a);
      return true;
    }
    case 'precalc': {
      const p = await getProduct(env, a);
      if (p) {
        await recalcProduct(env, p.id);
        await logAdmin(env, actor, 'بازمحاسبه قیمت (تلگرام)', p.name);
      }
      await showProduct(env, chatId, messageId, a);
      return true;
    }
    case 'pstockset':
    case 'pname':
    case 'pprofit': {
      await setPending(env, chatId, { action: action as 'pstockset' | 'pname' | 'pprofit', id: a });
      const hint = action === 'pname' ? 'نام جدید محصول را بفرستید.'
        : action === 'pprofit' ? 'مقدار سود جدید را (عدد) بفرستید.'
        : 'موجودی جدید را (عدد) بفرستید.';
      await render(env, chatId, messageId, `<b>✏️ ${hint}</b>\nبرای لغو /cancel.`, BACK_ONLY);
      return true;
    }
    case 'pedit': {
      const p = await getProduct(env, a);
      if (!p) { await render(env, chatId, messageId, '❌ محصول یافت نشد.', BACK_ONLY); return true; }
      await render(env, chatId, messageId, `<b>🛠 ویرایش «${escHtml(p.name)}»</b>\nفیلد مورد نظر را انتخاب کنید.`, productEditKeyboard(p));
      return true;
    }
    case 'pf': {
      if (!(b in PRODUCT_TEXT_FIELDS)) return true;
      const field = b as ProductTextField;
      await setPending(env, chatId, { action: 'pfield', id: a, field });
      await render(env, chatId, messageId,
        `<b>✏️ ${PRODUCT_TEXT_FIELDS[field]} را بفرستید.</b>\nبرای لغو /cancel.`, BACK_ONLY);
      return true;
    }
    case 'pchoose': {
      const p = await getProduct(env, a);
      if (!p) { await render(env, chatId, messageId, '❌ محصول یافت نشد.', BACK_ONLY); return true; }
      let title = '';
      let rows: { text: string; callback_data: string }[][] = [];
      if (b === 'category') {
        title = 'دسته‌بندی را انتخاب کنید.';
        const cats = await listCategories(env);
        rows = cats.map((cat, i) => [{ text: `${cat.icon || '📦'} ${cat.name}`, callback_data: `adm:pset:${p.id}:category:${i}` }]);
      } else if (b === 'cost_source') {
        title = 'منبع هزینه را انتخاب کنید.';
        rows = Object.keys(SOURCE_LABELS).map((s) => [{ text: SOURCE_LABELS[s], callback_data: `adm:pset:${p.id}:cost_source:${s}` }]);
      } else if (b === 'profit_method') {
        title = 'روش سود را انتخاب کنید.';
        rows = Object.keys(METHOD_LABELS).map((m) => [{ text: METHOD_LABELS[m], callback_data: `adm:pset:${p.id}:profit_method:${m}` }]);
      } else if (b === 'round_to') {
        title = 'گرد کردن قیمت را انتخاب کنید.';
        rows = [ROUND_OPTIONS.map((r) => ({ text: r === 0 ? 'بدون گرد کردن' : fmt(r), callback_data: `adm:pset:${p.id}:round_to:${r}` }))];
      } else {
        return true;
      }
      rows.push([{ text: '🔙 ویرایش کامل', callback_data: `adm:pedit:${p.id}` }]);
      await render(env, chatId, messageId, `<b>${title}</b>`, { inline_keyboard: rows });
      return true;
    }
    case 'pset': {
      // adm:pset:<id>:<field>:<value>
      const p = await getProduct(env, a);
      if (!p) { await render(env, chatId, messageId, '❌ محصول یافت نشد.', BACK_ONLY); return true; }
      const patch: Partial<ProductInput> = {};
      if (b === 'category') {
        const cats = await listCategories(env);
        const target = cats[Number(c)];
        if (!target) return true;
        patch.category_id = target.id;
      } else if (b === 'cost_source') {
        if (!isCostSource(c)) return true;
        patch.cost_source = c;
      } else if (b === 'profit_method') {
        if (!isProfitMethod(c) || c === 'tiered') return true;
        patch.profit_method = c;
      } else if (b === 'round_to') {
        const r = Number(c);
        if (!ROUND_OPTIONS.includes(r)) return true;
        patch.round_to = r;
      } else {
        return true;
      }
      await updateProduct(env, p.id, patch);
      await recalcProduct(env, p.id);
      await logAdmin(env, actor, `ویرایش محصول (تلگرام): ${b}`, p.name);
      await showProduct(env, chatId, messageId, p.id);
      return true;
    }
    case 'pdel': {
      const p = await getProduct(env, a);
      if (!p) { await render(env, chatId, messageId, '❌ محصول یافت نشد.', BACK_ONLY); return true; }
      await render(env, chatId, messageId,
        `<b>🗑 حذف «${escHtml(p.name)}»؟</b>\nاین کار قابل بازگشت نیست.`,
        { inline_keyboard: [
          [{ text: '🗑 بله، حذف شود', callback_data: `adm:pdelok:${p.id}` }],
          [{ text: '🔙 انصراف', callback_data: `adm:prod:${p.id}` }],
        ] });
      return true;
    }
    case 'pdelok': {
      const p = await getProduct(env, a);
      if (!p) { await render(env, chatId, messageId, '❌ محصول یافت نشد.', BACK_ONLY); return true; }
      await deleteProduct(env, p.id);
      await logAdmin(env, actor, 'حذف محصول (تلگرام)', p.name);
      const s = await categoryProductsScreen(env, p.category_id);
      await render(env, chatId, messageId, `<b>🗑 «${escHtml(p.name)}» حذف شد.</b>\n\n${s.text}`, s.kb);
      return true;
    }
    case 'pnew': {
      await enterNewStep(env, chatId, messageId, 'name', {});
      return true;
    }
    case 'npcat': {
      const st = await wizardAt(env, chatId, messageId, 'category');
      if (!st) return true;
      const cats = await listCategories(env);
      const target = cats[Number(a)];
      if (!target) return true;
      await enterNewStep(env, chatId, messageId, 'source', { ...st.draft, category_id: target.id });
      return true;
    }
    case 'npsrc': {
      const st = await wizardAt(env, chatId, messageId, 'source');
      if (!st) return true;
      if (!isCostSource(a)) return true;
      const draft: ProductDraft = { ...st.draft, cost_source: a, cost_toman: 0, gram_amount: 0 };
      await enterNewStep(env, chatId, messageId, GRAM_SOURCES.has(a) ? 'gram_amount' : 'cost_toman', draft);
      return true;
    }
    case 'npmth': {
      const st = await wizardAt(env, chatId, messageId, 'method');
      if (!st) return true;
      if (!isProfitMethod(a) || a === 'tiered') return true;
      const draft: ProductDraft = { ...st.draft, profit_method: a };
      await enterNewStep(env, chatId, messageId, a === 'manual' ? 'sale_price' : 'profit_value', draft);
      return true;
    }
    case 'nprnd': {
      const st = await wizardAt(env, chatId, messageId, 'round');
      if (!st) return true;
      const r = Number(a);
      if (!ROUND_OPTIONS.includes(r)) return true;
      await enterNewStep(env, chatId, messageId, 'stock', { ...st.draft, round_to: r });
      return true;
    }
    case 'npsave': {
      const st = await wizardAt(env, chatId, messageId, 'confirm');
      if (!st) return true;
      const d = st.draft;
      if (!d.name || !d.category_id || !d.cost_source || !d.profit_method) {
        await render(env, chatId, messageId, '<b>⚠️ اطلاعات ناقص است.</b>\nاز «➕ محصول جدید» دوباره شروع کنید.', BACK_ONLY);
        return true;
      }
      const created = await createProduct(env, {
        name: d.name,
        category_id: d.category_id,
        cost_source: d.cost_source,
        cost_toman: d.cost_toman ?? 0,
        gram_amount: d.gram_amount ?? 0,
        profit_method: d.profit_method,
        profit_value: d.profit_value ?? 0,
        sale_price: d.profit_method === 'manual' ? (d.sale_price ?? 0) : null,
        round_to: d.round_to ?? 1000,
        stock: d.stock ?? 0,
        is_active: true,
        sort_order: 0,
      });
      await recalcProduct(env, created.id);
      await clearPending(env, chatId);
      await logAdmin(env, actor, 'افزودن محصول (تلگرام)', d.name);
      await showProduct(env, chatId, messageId, created.id);
      return true;
    }
    case 'cats': {
      const s = await categoriesScreen(env);
      await render(env, chatId, messageId, s.text, s.kb);
      return true;
    }
    case 'cat': {
      await showCategory(env, chatId, messageId, a);
      return true;
    }
    case 'ctog': {
      const cat = await getCategory(env, a);
      if (cat) {
        await updateCategory(env, a, { is_active: cat.is_active ? 0 : 1 });
        await logAdmin(env, actor, 'تغییر وضعیت دسته‌بندی (تلگرام)', cat.name);
      }
      await showCategory(env, chatId, messageId, a);
      return true;
    }
    case 'cf': {
      if (!(b in CATEGORY_TEXT_FIELDS)) return true;
      const field = b as CategoryTextField;
      await setPending(env, chatId, { action: 'cfield', id: a, field });
      await render(env, chatId, messageId,
        `<b>✏️ ${CATEGORY_TEXT_FIELDS[field]} را بفرستید.</b>\nبرای لغو /cancel.`, BACK_ONLY);
      return true;
    }
    case 'cnew': {
      await setPending(env, chatId, { action: 'cnew', step: 'name', draft: {} });
      await render(env, chatId, messageId, '<b>➕ دسته‌بندی جدید</b>\nنام دسته‌بندی را بفرستید.\nبرای لغو /cancel.', BACK_ONLY);
      return true;
    }
    case 'cdel': {
      const cat = await getCategory(env, a);
      if (!cat) { await render(env, chatId, messageId, '❌ دسته‌بندی یافت نشد.', BACK_ONLY); return true; }
      const count = (await listProducts(env, { categoryId: a, activeOnly: false })).length;
      if (count > 0) {
        await render(env, chatId, messageId,
          `<b>⚠️ «${escHtml(cat.name)}» ${fmt(count)} محصول دارد.</b>\nابتدا محصولات آن را حذف یا به دسته دیگری منتقل کنید.`,
          { inline_keyboard: [[{ text: '🔙 دسته‌بندی', callback_data: `adm:cat:${a}` }]] });
        return true;
      }
      await render(env, chatId, messageId,
        `<b>🗑 حذف «${escHtml(cat.name)}»؟</b>\nاین کار قابل بازگشت نیست.`,
        { inline_keyboard: [
          [{ text: '🗑 بله، حذف شود', callback_data: `adm:cdelok:${a}` }],
          [{ text: '🔙 انصراف', callback_data: `adm:cat:${a}` }],
        ] });
      return true;
    }
    case 'cdelok': {
      const cat = await getCategory(env, a);
      if (!cat) { await render(env, chatId, messageId, '❌ دسته‌بندی یافت نشد.', BACK_ONLY); return true; }
      const count = (await listProducts(env, { categoryId: a, activeOnly: false })).length;
      if (count > 0) {
        await render(env, chatId, messageId, '<b>⚠️ این دسته هنوز محصول دارد. حذف انجام نشد.</b>', BACK_ONLY);
        return true;
      }
      await deleteCategory(env, a);
      await logAdmin(env, actor, 'حذف دسته‌بندی (تلگرام)', cat.name);
      const s = await categoriesScreen(env);
      await render(env, chatId, messageId, `<b>🗑 «${escHtml(cat.name)}» حذف شد.</b>\n\n${s.text}`, s.kb);
      return true;
    }
    case 'recalcall': {
      const products = await listProducts(env, { activeOnly: false });
      let n = 0;
      for (const p of products) {
        await recalcProduct(env, p.id);
        n++;
      }
      await logAdmin(env, actor, 'بازمحاسبه همهٔ قیمت‌ها (تلگرام)', String(n));
      await render(env, chatId, messageId, `<b>🔄 قیمت ${fmt(n)} محصول بازمحاسبه شد.</b>`, {
        inline_keyboard: [[home]],
      });
      return true;
    }
  }
  return false;
}

// ── Text input ──────────────────────────────────────────────────────────────

/**
 * Consume the owner's next text message for a catalog step. Returns true when
 * the message was used. `pending` is the current input state.
 */
export async function handleCatalogInput(
  env: WorkerEnv, chatId: number | string, pending: Pending, text: string,
): Promise<boolean> {
  const t = text.trim();
  const actor = actorOf(chatId);
  const send = (body: string, kb?: unknown) => sendMessage(env, chatId, body,
    kb ? { parse_mode: 'HTML', reply_markup: kb } : { parse_mode: 'HTML' });
  const invalid = async (msg: string) => { await send(invalidMsg(msg)); return true; };

  switch (pending.action) {
    case 'pstockset': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('موجودی نامعتبر است.');
      const p = await getProduct(env, pending.id);
      if (!p) { await clearPending(env, chatId); await send('❌ محصول یافت نشد.'); return true; }
      await adjustStock(env, p.id, n - p.stock);
      await logAdmin(env, actor, 'تنظیم موجودی (تلگرام)', `${p.name}: ${n}`);
      await clearPending(env, chatId);
      await sendPanelProduct(env, chatId, p.id);
      return true;
    }
    case 'pname': {
      if (!t || t.length > 100) return invalid('نام باید بین ۱ تا ۱۰۰ نویسه باشد.');
      await updateProduct(env, pending.id, { name: t });
      await logAdmin(env, actor, 'تغییر نام محصول (تلگرام)', t);
      await clearPending(env, chatId);
      await sendPanelProduct(env, chatId, pending.id);
      return true;
    }
    case 'pprofit': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('مقدار سود نامعتبر است.');
      await updateProduct(env, pending.id, { profit_value: n });
      await recalcProduct(env, pending.id);
      const p = await getProduct(env, pending.id);
      await logAdmin(env, actor, 'تغییر مقدار سود (تلگرام)', p?.name ?? pending.id);
      await clearPending(env, chatId);
      await sendPanelProduct(env, chatId, pending.id);
      return true;
    }
    case 'pfield': {
      const v = validateProductField(pending.field, t);
      if ('error' in v) return invalid(v.error);
      await updateProduct(env, pending.id, { [pending.field]: v.value } as Partial<ProductInput>);
      await recalcProduct(env, pending.id);
      const p = await getProduct(env, pending.id);
      await logAdmin(env, actor, `ویرایش محصول (تلگرام): ${pending.field}`, p?.name ?? pending.id);
      await clearPending(env, chatId);
      await sendPanelProduct(env, chatId, pending.id);
      return true;
    }
    case 'pnew':
      return handleNewProductText(env, chatId, pending.step, pending.draft, t, invalid);
    case 'cnew': {
      if (pending.step === 'name') {
        if (!t || t.length > 100) return invalid('نام باید بین ۱ تا ۱۰۰ نویسه باشد.');
        await setPending(env, chatId, { action: 'cnew', step: 'icon', draft: { name: t } });
        await send('<b>🖼 نماد دسته‌بندی را بفرستید (emoji).</b>\nبرای بدون نماد «-» بفرستید. برای لغو /cancel.');
        return true;
      }
      const icon = t === '-' ? null : t;
      if (icon !== null && (!icon || icon.length > 16)) return invalid('نماد نامعتبر است.');
      const created = await createCategory(env, {
        name: pending.draft.name ?? 'بدون نام', icon, sort_order: 0, description: null, is_active: 1,
      });
      await logAdmin(env, actor, 'افزودن دسته‌بندی (تلگرام)', created.name);
      await clearPending(env, chatId);
      await sendPanelCategory(env, chatId, created.id);
      return true;
    }
    case 'cfield': {
      const v = validateCategoryField(pending.field, t);
      if ('error' in v) return invalid(v.error);
      await updateCategory(env, pending.id, { [pending.field]: v.value } as Partial<Category>);
      const cat = await getCategory(env, pending.id);
      await logAdmin(env, actor, `ویرایش دسته‌بندی (تلگرام): ${pending.field}`, cat?.name ?? pending.id);
      await clearPending(env, chatId);
      await sendPanelCategory(env, chatId, pending.id);
      return true;
    }
  }
  return false;
}

async function handleNewProductText(
  env: WorkerEnv, chatId: number | string, step: NewProductStep, draft: ProductDraft, t: string,
  invalid: (msg: string) => Promise<boolean>,
): Promise<boolean> {
  switch (step) {
    case 'name': {
      if (!t || t.length > 100) return invalid('نام باید بین ۱ تا ۱۰۰ نویسه باشد.');
      await enterFromText(env, chatId, 'category', { ...draft, name: t });
      return true;
    }
    case 'gram_amount': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('عدد نامعتبر است.');
      await enterFromText(env, chatId, 'method', { ...draft, gram_amount: n });
      return true;
    }
    case 'cost_toman': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('عدد نامعتبر است.');
      await enterFromText(env, chatId, 'method', { ...draft, cost_toman: n });
      return true;
    }
    case 'profit_value': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('عدد نامعتبر است.');
      await enterFromText(env, chatId, 'round', { ...draft, profit_value: n });
      return true;
    }
    case 'sale_price': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('عدد نامعتبر است.');
      await enterFromText(env, chatId, 'round', { ...draft, sale_price: n, profit_value: 0 });
      return true;
    }
    case 'stock': {
      const n = parseNum(t);
      if (n === null || n < 0) return invalid('عدد نامعتبر است.');
      await enterFromText(env, chatId, 'confirm', { ...draft, stock: n });
      return true;
    }
    default:
      return false;
  }
}

/** Move the wizard to `step` after a text answer (always a new message). */
async function enterFromText(env: WorkerEnv, chatId: number | string, step: NewProductStep, draft: ProductDraft): Promise<void> {
  await enterNewStep(env, chatId, 0, step, draft);
}

async function sendPanelProduct(env: WorkerEnv, chatId: number | string, id: string): Promise<void> {
  const p = await getProduct(env, id);
  if (!p) { await sendMessage(env, chatId, '❌ محصول یافت نشد.', { parse_mode: 'HTML' }); return; }
  await sendMessage(env, chatId, productText(p), { parse_mode: 'HTML', reply_markup: productKeyboard(p) });
}

async function sendPanelCategory(env: WorkerEnv, chatId: number | string, id: string): Promise<void> {
  const c = await getCategory(env, id);
  if (!c) { await sendMessage(env, chatId, '❌ دسته‌بندی یافت نشد.', { parse_mode: 'HTML' }); return; }
  await sendMessage(env, chatId, categoryText(c), { parse_mode: 'HTML', reply_markup: categoryKeyboard(c) });
}
