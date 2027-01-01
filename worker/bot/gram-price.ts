/**
 * Live gram price (Nobitex, rial → toman) for the owner's admin panel only.
 * Customers never see it, and it is not used in any sale or cost calculation.
 */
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

/** Screen text: only the live gram price in toman (or a failure message). */
export function gramScreenText(q: GramQuote | null): string {
  if (!q) return '<b>❌ دریافت قیمت گرام ناموفق بود. کمی بعد دوباره امتحان کنید.</b>';
  return `<b>💎 قیمت لحظه‌ای گرام: ${fmt(q.tomanPerGram)} تومان</b>`;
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
