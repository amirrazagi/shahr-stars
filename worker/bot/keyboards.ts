/**
 * Inline keyboard builders for the Telegram bot.
 */
import type { Category, Order, Product } from '../types.js';

/** Labels of the persistent reply keyboard (must match handleText). */
export const REPLY_LABELS = {
  buy: '🛒 خرید محصول',
  topup: '➕ افزایش موجودی',
  account: '👤 حساب کاربری',
  referral: '👥 زیرمجموعه‌گیری',
  support: '📞 پشتیبانی',
  orders: '📦 پیگیری سفارش',
  trust: '❓ چطوری می‌توانم به شما اعتماد کنم؟',
  adminPanel: '🛠 پنل مدیریت',
} as const;

/** Persistent keyboard shown under the chat box after /start. */
export function customerReplyKeyboard(isAdmin = false): unknown {
  const b = (text: string, style: 'primary' | 'success' | 'danger') => ({ text, style });
  // Owner only: full-width red row directly under the purchase button.
  const adminRow = isAdmin ? [[b(REPLY_LABELS.adminPanel, 'danger')]] : [];
  return {
    keyboard: [
      [b(REPLY_LABELS.buy, 'success')],
      ...adminRow,
      [b(REPLY_LABELS.topup, 'primary'), b(REPLY_LABELS.account, 'primary')],
      [b(REPLY_LABELS.referral, 'danger')],
      [b(REPLY_LABELS.support, 'primary'), b(REPLY_LABELS.orders, 'primary')],
      [b(REPLY_LABELS.trust, 'danger')],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

/** Categories that take a full-width row instead of sharing one. */
const FULL_WIDTH_CATEGORIES = new Set(['cat_crypto']);

/**
 * Category menu, laid out like the reference screen:
 * green orders row, then pairs of blue category buttons (a full-width
 * category sits alone), then a full-width red back button.
 */
export function mainMenuKeyboard(categories: Category[]): unknown {
  const rows: unknown[][] = [
    [{ text: '🧾 سفارش‌های اخیر من', callback_data: 'menu:orders', style: 'success' }],
  ];
  const btn = (c: Category) => ({
    text: `${c.icon || '📦'}  ${c.name}`,
    callback_data: `cat:${c.id}`,
    style: 'primary',
  });
  let pair: unknown[] = [];
  for (const c of categories.filter((x) => x.is_active)) {
    if (FULL_WIDTH_CATEGORIES.has(c.id)) {
      if (pair.length) { rows.push(pair); pair = []; }
      rows.push([btn(c)]);
      continue;
    }
    pair.push(btn(c));
    if (pair.length === 2) { rows.push(pair); pair = []; }
  }
  if (pair.length) rows.push(pair);
  rows.push([{ text: '↩️ برگشت', callback_data: 'menu:welcome', style: 'danger' }]);
  return { inline_keyboard: rows };
}

export function bottomMenuKeyboard(): unknown {
  return {
    inline_keyboard: [
      [{ text: '🧾 سفارش‌های من', callback_data: 'menu:orders' }],
      [{ text: '📞 پشتیبانی', callback_data: 'menu:support' }, { text: '📜 قوانین و راهنما', callback_data: 'menu:rules' }],
      [{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }],
    ],
  };
}

export function productKeyboard(products: Product[]): unknown {
  if (products.length === 0) return undefined;
  return {
    inline_keyboard: [
      ...products.map((p) => [
        {
          text: `${p.name}  —  ${formatPrice(p.sale_price ?? 0)} تومان`,
          callback_data: `prod:${p.id}`,
          style: 'primary',
        },
      ]),
      [{ text: '↩️ برگشت', callback_data: 'menu:home', style: 'danger' }],
    ],
  };
}

export function actionKeyboard(rows: { text: string; data: string }[][]) {
  return { inline_keyboard: rows.map((r) => r.map((b) => ({ text: b.text, callback_data: b.data }))) };
}

export function formatPrice(n: number): string {
  return Math.round(n).toLocaleString('fa-IR');
}

export function orderStatusText(o: Order): string {
  const map: Record<string, string> = {
    pending: '🟡 در انتظار پرداخت',
    paid: '🟢 پرداخت تایید شد',
    delivering: '🔵 در حال تحویل',
    delivered: '✅ تحویل داده شد',
    cancelled: '🔴 لغو شد',
    rejected: '❌ رد شد',
  };
  return map[o.status] ?? o.status;
}
