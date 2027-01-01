/**
 * Purchase invoice as a Bot API 10.3 rich message: a details table, a recipient
 * table, a guide table, and two buttons (confirm / cancel) inside the text.
 * Every cell is bold, as all bot messages are.
 */
import { escHtml } from './api.js';

export interface InvoiceInput {
  title: string;
  quantity: number;
  orderId: string;
  total: number;
  recipient: string;
  confirmData: string;
  cancelData: string;
}

const b = (s: string): string => `<b>${escHtml(s)}</b>`;
const attr = (s: string): string => escHtml(s).replace(/"/g, '&quot;');
const toman = (n: number): string => `${Math.round(n).toLocaleString('fa-IR')} تومان`;

/** Rich HTML for the invoice. Pass the result to sendRichMessage. */
export function invoiceRichHtml(inv: InvoiceInput): string {
  const code = inv.orderId.slice(-8);
  // Telegram lays table columns out left-to-right, so the value cell comes first in the
  // markup and the label cell second. That puts «مشخصه» on the right, as in Persian reading order.
  const row = (label: string, value: string): string => `<tr><td>${b(value)}</td><td>${b(label)}</td></tr>`;
  return [
    '<table bordered>',
    `<tr><th colspan="2">${b(inv.title)}</th></tr>`,
    `<tr><th>${b('اطلاعات')}</th><th>${b('مشخصه')}</th></tr>`,
    row('مقدار خرید', inv.quantity.toLocaleString('fa-IR')),
    row('کد پیگیری', code),
    row('مبلغ فاکتور', toman(inv.total)),
    row('مبلغ نهایی', toman(inv.total)),
    '</table>',
    '<table bordered>',
    `<tr><th>${b('دریافت‌کننده')}</th></tr>`,
    `<tr><td>${b(inv.recipient)}</td></tr>`,
    '</table>',
    '<table bordered>',
    `<tr><th>${b('راهنما')}</th></tr>`,
    `<tr><td>${b('اگر مورد تأیید است روی دکمه «تأیید» بزنید.')}</td></tr>`,
    '</table>',
    '<tg-button-row>',
    `<tg-button type="callback_data" style="success" data="${attr(inv.confirmData)}">✅ تأیید</tg-button>`,
    `<tg-button type="callback_data" style="danger" data="${attr(inv.cancelData)}">❌ لغو خرید</tg-button>`,
    '</tg-button-row>',
  ].join('');
}
