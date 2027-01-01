/**
 * Inline keyboard builders for the Telegram bot.
 */
import type { Category, Order, Product } from '../types.js';

/** Labels of the persistent reply keyboard (must match handleText). */
export const REPLY_LABELS = {
  buy: '🛒 خرید محصول',
  topup: '➕ افزایش موجودی',
  account: '👤 حساب کاربری',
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
      [b(REPLY_LABELS.support, 'primary'), b(REPLY_LABELS.orders, 'primary')],
      [b(REPLY_LABELS.trust, 'danger')],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

/** Categories that take a full-width row instead of sharing one. */
const FULL_WIDTH_CATEGORIES = new Set(['cat_crypto']);

export interface MenuButton {
  text: string;
  data: string;
  style: 'primary' | 'success' | 'danger';
}

/**
 * Layout of the category menu: green orders row, then pairs of blue category
 * buttons (a full-width category sits alone), then a full-width red back
 * button. Shared by the in-text (rich message) and the inline versions.
 */
export function mainMenuRows(categories: Category[]): MenuButton[][] {
  const rows: MenuButton[][] = [
    [{ text: '🧾 سفارش‌های اخیر من', data: 'menu:orders', style: 'success' }],
  ];
  const btn = (c: Category): MenuButton => ({
    text: `${c.icon || '📦'}  ${c.name}`,
    data: `cat:${c.id}`,
    style: 'primary',
  });
  let pair: MenuButton[] = [];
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
  rows.push([{ text: '↩️ برگشت', data: 'menu:welcome', style: 'danger' }]);
  return rows;
}

/** Inline-keyboard version of the category menu (fallback). */
export function mainMenuKeyboard(categories: Category[]): unknown {
  return {
    inline_keyboard: mainMenuRows(categories).map((r) =>
      r.map((b) => ({ text: b.text, callback_data: b.data, style: b.style }))),
  };
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Buttons written into the message text (Bot API 10.3 rich message), one <tg-button-row> per row. */
export function richButtonRowsHtml(rows: MenuButton[][]): string {
  return rows.map((row) =>
    `<tg-button-row>${row.map((b) =>
      `<tg-button type="callback_data" style="${b.style}" data="${escapeAttr(b.data)}">${escapeAttr(b.text)}</tg-button>`,
    ).join('')}</tg-button-row>`).join('');
}

export function mainMenuButtonsHtml(categories: Category[]): string {
  return richButtonRowsHtml(mainMenuRows(categories));
}

/** Preset Stars quantities: the label shown on the button and the amount it selects. */
export const STARS_QUANTITIES: { label: string; value: number }[] = [
  { label: '50', value: 50 }, { label: '75', value: 75 }, { label: '100', value: 100 }, { label: '150', value: 150 },
  { label: '250', value: 250 }, { label: '350', value: 350 }, { label: '500', value: 500 }, { label: '750', value: 750 },
  { label: '1k', value: 1000 }, { label: '1.5k', value: 1500 }, { label: '2.5k', value: 2500 }, { label: '5k', value: 5000 },
  { label: '10k', value: 10000 }, { label: '25k', value: 25000 }, { label: '35k', value: 35000 }, { label: '50k', value: 50000 },
  { label: '100k', value: 100000 }, { label: '150k', value: 150000 }, { label: '500k', value: 500000 },
  { label: '1m', value: 1000000 }, { label: '5m', value: 5000000 }, { label: '10m', value: 10000000 },
];

/** Stars quantity buttons: four per row, then a full-width red back button. */
export function starsQuantityRows(): MenuButton[][] {
  const rows: MenuButton[][] = [];
  for (let i = 0; i < STARS_QUANTITIES.length; i += 4) {
    rows.push(STARS_QUANTITIES.slice(i, i + 4).map((q) => ({
      text: q.label, data: `stars:qty:${q.value}`, style: 'primary' as const,
    })));
  }
  rows.push([{ text: '↩️ بازگشت', data: 'menu:home', style: 'danger' }]);
  return rows;
}

/** Inline-keyboard version of the Stars quantity buttons (fallback). */
export function starsQuantityKeyboard(): unknown {
  return {
    inline_keyboard: starsQuantityRows().map((r) =>
      r.map((b) => ({ text: b.text, callback_data: b.data, style: b.style }))),
  };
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
  return Math.round(n).toLocaleString('fa-IR-u-nu-latn');
}

export function orderStatusText(o: Order): string {
  const map: Record<string, string> = {
    draft: '📝 پیش‌نویس (تأیید نشده)',
    pending: '🟡 در انتظار تحویل',
    paid: '🟢 پرداخت تایید شد',
    delivering: '🔵 در حال تحویل',
    delivered: '✅ تحویل داده شد',
    cancelled: '🔴 لغو شد',
    rejected: '❌ رد شد',
  };
  return map[o.status] ?? o.status;
}
