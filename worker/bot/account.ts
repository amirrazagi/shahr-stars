/**
 * Account screen as a Bot API 10.3 rich message: one details table (same style as
 * the invoice). Every cell is bold, as all bot messages are.
 */
import { escHtml } from './api.js';

export interface AccountInput {
  title: string;
  firstName: string;
  username: string | null;
  telegramId: number;
  phone: string;
  balanceToman: number;
  remainingTopupToman: number;
  orderCount: string;
}

const b = (s: string): string => `<b>${escHtml(s)}</b>`;
const toman = (n: number): string => `${Math.round(n).toLocaleString('fa-IR-u-nu-latn')} تومان`;

/** Rich HTML for the account table. Pass the result to sendRichMessage. */
export function accountRichHtml(a: AccountInput): string {
  // Telegram lays table columns out left-to-right: the value cell comes first in the
  // markup and the label cell second, so «مشخصه» sits on the right (same as the invoice).
  const row = (label: string, value: string): string => `<tr><td>${b(value)}</td><td>${b(label)}</td></tr>`;
  return [
    '<table bordered>',
    `<tr><th colspan="2">${b(a.title)}</th></tr>`,
    `<tr><th>${b('اطلاعات')}</th><th>${b('مشخصه')}</th></tr>`,
    row('نام', a.firstName),
    row('نام کاربری', a.username ? `@${a.username}` : 'ندارد'),
    row('ایدی عددی', String(a.telegramId)),
    row('شماره تلفن', a.phone),
    row('موجودی کیف پول', toman(a.balanceToman)),
    row('سقف شارژ امروز باقی‌مانده', toman(a.remainingTopupToman)),
    row('تعداد سفارش‌ها', a.orderCount),
    '</table>',
  ].join('');
}
