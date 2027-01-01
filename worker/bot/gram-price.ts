/**
 * Live gram price (Nobitex, rial → toman) for the owner's admin panel only.
 * Customers never see it, and it is not used in any sale or cost calculation:
 * prices stay manual (see pricing/engine.ts).
 */
import { fmt } from './admin-ui.js';

export interface GramQuote {
  tomanPerGram: number;
  /** 24-hour change in percent, or null when Nobitex does not report it. */
  dayChangePct: number | null;
  fetchedAt: number;
}

const NOBITEX_STATS_URL = 'https://apiv2.nobitex.ir/market/stats?srcCurrency=gram&dstCurrency=rls';

/** Fetch the current quote. Returns null when the source is down or the reply is not usable. */
export async function fetchGramQuote(): Promise<GramQuote | null> {
  try {
    const res = await fetch(NOBITEX_STATS_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { stats?: Record<string, { latest?: unknown; dayChange?: unknown }> };
    const s = body.stats?.['gram-rls'];
    const latestRial = Number(s?.latest);
    if (!s || !Number.isFinite(latestRial) || latestRial <= 0) return null;
    const change = Number(s.dayChange);
    return {
      tomanPerGram: Math.round(latestRial / 10),
      dayChangePct: Number.isFinite(change) ? change : null,
      fetchedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

/** Admin-panel text for the gram screen. All digits are Latin. */
export function gramText(q: GramQuote | null): string {
  if (!q) {
    return '<b>💎 قیمت لحظه‌ای گرام</b>\n\n❌ دریافت قیمت ناموفق بود. کمی بعد دوباره امتحان کنید.';
  }
  const time = new Date(q.fetchedAt).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const change = q.dayChangePct === null
    ? '—'
    : `${q.dayChangePct > 0 ? '+' : ''}${q.dayChangePct}%`;
  return [
    '<b>💎 قیمت لحظه‌ای گرام (تن‌کوین)</b>',
    '',
    `قیمت هر گرام: <b>${fmt(q.tomanPerGram)}</b> تومان`,
    `تغییر 24 ساعته: ${change}`,
    '',
    `به‌روزرسانی: ${time} (به وقت ایران)`,
    '',
    '<i>این قیمت فقط در پنل مدیریت نمایش داده می‌شود و در قیمت فروش محصولات استفاده نمی‌شود.</i>',
  ].join('\n');
}
