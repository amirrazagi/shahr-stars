/**
 * Wallet top-up screens as Bot API 10.3 rich messages: a details table for the
 * menu and a table for the card details. Every cell is bold, as all bot messages are.
 */
import { escHtml } from './api.js';

/** Ready-made top-up amounts in toman, shown as buttons when they fit the limits. */
export const TOPUP_PRESETS = [50_000, 100_000, 200_000, 500_000, 1_000_000];

const b = (s: string): string => `<b>${escHtml(s)}</b>`;
/** Copy buttons under the card: the amount and the card number (Telegram copies the text). */
export function topupCopyMarkup(amountToman: number, cardNumber: string): unknown {
  return {
    inline_keyboard: [[
      { text: '📋 کپی مبلغ', copy_text: { text: String(Math.round(amountToman)) }, style: 'primary' },
      { text: '📋 کپی شماره کارت', copy_text: { text: cardNumber }, style: 'primary' },
    ]],
  };
}

const toman = (n: number): string => `${Math.round(n).toLocaleString('fa-IR-u-nu-latn')} تومان`;

/** Same column order as the invoice and account tables: value cell first, label second. */
const row = (label: string, valueHtml: string): string => `<tr><td>${valueHtml}</td><td>${b(label)}</td></tr>`;

export interface TopupMenuInput {
  balanceToman: number;
  minToman: number;
  dailyCapToman: number;
  remainingToman: number;
}

export function topupMenuHtml(m: TopupMenuInput): string {
  return [
    '<table bordered>',
    `<tr><th colspan="2">${b('➕ افزایش موجودی کیف پول')}</th></tr>`,
    `<tr><th>${b('اطلاعات')}</th><th>${b('مشخصه')}</th></tr>`,
    row('موجودی فعلی', b(toman(m.balanceToman))),
    row('حداقل شارژ', b(toman(m.minToman))),
    row('سقف روزانه', b(toman(m.dailyCapToman))),
    row('سقف امروز باقی‌مانده', b(toman(m.remainingToman))),
    '</table>',
    `<p>${b('یکی از مبلغ‌های آماده را بزنید یا «مبلغ دلخواه» را انتخاب کنید.')}</p>`,
  ].join('');
}

export interface TopupCardInput {
  amountToman: number;
  cardNumber: string;
  holder: string;
}

export function topupCardHtml(c: TopupCardInput): string {
  return [
    '<table bordered>',
    `<tr><th colspan="2">${b('💳 واریز به کارت')}</th></tr>`,
    `<tr><th>${b('اطلاعات')}</th><th>${b('مشخصه')}</th></tr>`,
    row('مبلغ واریز', b(toman(c.amountToman))),
    row('شماره کارت', `<b><code>${escHtml(c.cardNumber)}</code></b>`),
    row('به نام', b(c.holder || '—')),
    '</table>',
    `<p>${b('بعد از واریز عکس رسید را ارسال کنید')}</p>`,
  ].join('');
}
