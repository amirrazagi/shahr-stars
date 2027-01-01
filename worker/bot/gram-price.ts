/**
 * Live gram price (Nobitex, rial → toman) for the owner's admin panel only.
 * Customers never see it, and it is not used in any sale or cost calculation.
 */
import type { WorkerEnv } from '../types.js';
import { feeTotal, getAccountingSummary } from '../pricing/accounting.js';
import { fmt, home } from './admin-ui.js';

export interface GramQuote {
  tomanPerGram: number;
}

const NOBITEX_STATS_URL = 'https://apiv2.nobitex.ir/market/stats?srcCurrency=gram&dstCurrency=rls';

/** Fetch the current price. Returns null when the source is down or the reply is not usable. */
export async function fetchGramQuote(): Promise<GramQuote | null> {
  try {
    const res = await fetch(NOBITEX_STATS_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { stats?: Record<string, { latest?: unknown }> };
    const latestRial = Number(body.stats?.['gram-rls']?.latest);
    if (!Number.isFinite(latestRial) || latestRial <= 0) return null;
    return { tomanPerGram: Math.round(latestRial / 10) };
  } catch {
    return null;
  }
}

/** 90-day money figures, in toman. Transfer fees are listed apart from profit. */
export interface GramFinance {
  sales: number;
  cost: number;
  profit: number;
  fees: number;
}

export async function gramFinance(env: WorkerEnv): Promise<GramFinance> {
  const a = await getAccountingSummary(env, 90);
  return {
    sales: a.total_sales,
    cost: a.total_service_cost,
    profit: a.total_profit,
    fees: await feeTotal(env, 90),
  };
}

const gramDigits = (n: number): string =>
  n.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

/** One finance line: toman, and the same amount in grams at the live price (— when there is no price). */
const financeLine = (label: string, toman: number, q: GramQuote | null): string => {
  const grams = q ? gramDigits(toman / q.tomanPerGram) : '—';
  return `${label}: ${fmt(toman)} تومان ≈ ${grams} گرم`;
};

/** Screen text: the live gram price in toman, then the 90-day figures in grams. */
export function gramScreenText(q: GramQuote | null, fin: GramFinance): string {
  const lines: string[] = [];
  if (!q) lines.push('<b>❌ دریافت قیمت گرام ناموفق بود. کمی بعد دوباره امتحان کنید.</b>');
  else lines.push(`<b>💎 قیمت لحظه‌ای گرام: ${fmt(q.tomanPerGram)} تومان</b>`);
  lines.push('', '<b>💳 مالی 90 روز اخیر (معادل گرم)</b>');
  lines.push(financeLine('فروش', fin.sales, q));
  lines.push(financeLine('هزینه خرید', fin.cost, q));
  lines.push(financeLine('سود خالص', fin.profit, q));
  lines.push(financeLine('هزینه انتقال ارز (جداگانه از سود)', fin.fees, q));
  return lines.join('\n');
}

/** Buttons under the gram price. */
export function gramKeyboard(): unknown {
  return {
    inline_keyboard: [
      [{ text: '🔄 بروزرسانی', callback_data: 'adm:gram' }],
      [{ text: '➕ اضافه کردن محصول', callback_data: 'adm:pnew' }],
      [{ text: '💸 ثبت هزینه انتقال ارز', callback_data: 'adm:fee' }],
      [home],
    ],
  };
}
