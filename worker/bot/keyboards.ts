/**
 * Inline keyboard builders for the Telegram bot.
 */
import type { Category, Order, Product } from '../types.js';

export function mainMenuKeyboard(categories: Category[]): unknown {
  return {
    inline_keyboard: categories
    .filter((c) => c.is_active)
    .map((c) => [
      {
        text: `${c.icon || '📦'}  ${c.name}`,
        callback_data: `cat:${c.id}`,
      },
    ]),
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
    inline_keyboard: products
    .map((p) => [
      {
        text: `${p.name}  —  ${formatPrice(p.sale_price ?? 0)} تومان`,
        callback_data: `prod:${p.id}`,
      },
    ]),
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
