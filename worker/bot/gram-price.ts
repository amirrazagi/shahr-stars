/**
 * Live gram price (Nobitex, rial → toman) and the gram equivalents of Premium and
 * Stars prices, for the owner's admin panel only. Customers never see any of it,
 * and none of it is used in a sale or cost calculation: prices stay manual.
 */
import type { WorkerEnv } from '../types.js';
import { getProduct } from '../db/queries.js';
import { getStarsUnitPrice } from '../config.js';
import { computeProductPricing, starsTotal } from '../pricing/engine.js';
import { fmt } from './admin-ui.js';
import { fragmentLines, type FragmentQuotes } from './fragment-price.js';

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

/** One Premium or Stars line: its sale price in toman (null when not set). */
export interface ServicePrice {
  label: string;
  tomanPrice: number | null;
}

const PREMIUM_IDS = ['prod_premium_3m', 'prod_premium_6m', 'prod_premium_12m'];
const STARS_QTYS = [50, 100, 500, 1000];

/** Sale prices of the Premium products and of a few Stars quantities (admin view). */
export async function servicePrices(env: WorkerEnv): Promise<ServicePrice[]> {
  const rows: ServicePrice[] = [];
  for (const id of PREMIUM_IDS) {
    const p = await getProduct(env, id);
    if (!p) continue;
    const priced = await computeProductPricing(env, p);
    rows.push({ label: p.name, tomanPrice: priced.sale_price > 0 ? priced.sale_price : null });
  }
  const unit = await getStarsUnitPrice(env);
  for (const qty of STARS_QTYS) {
    rows.push({
      label: `${fmt(qty)} استارز`,
      tomanPrice: unit > 0 ? starsTotal(unit, qty) : null,
    });
  }
  return rows;
}

const gramDigits = (n: number): string =>
  n.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

/** Admin-panel text for the gram screen. All digits are Latin. */
export function gramText(q: GramQuote | null, services: ServicePrice[], frag: FragmentQuotes): string {
  const lines: string[] = ['<b>💎 قیمت لحظه‌ای گرام (تن‌کوین)</b>', ''];
  if (!q) {
    lines.push('❌ دریافت قیمت گرام ناموفق بود. کمی بعد دوباره امتحان کنید.');
  } else {
    const time = new Date(q.fetchedAt).toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const change = q.dayChangePct === null ? '—' : `${q.dayChangePct > 0 ? '+' : ''}${q.dayChangePct}%`;
    lines.push(`قیمت هر گرام: <b>${fmt(q.tomanPerGram)}</b> تومان`);
    lines.push(`تغییر 24 ساعته: ${change}`);
    lines.push(`به‌روزرسانی: ${time} (به وقت ایران)`);
  }

  lines.push('', '<b>🧾 معادل گرم خدمات (قیمت فروش)</b>');
  for (const s of services) {
    if (s.tomanPrice === null) {
      lines.push(`• ${s.label}: قیمت تعیین نشده است`);
    } else if (!q) {
      lines.push(`• ${s.label}: ${fmt(s.tomanPrice)} تومان`);
    } else {
      lines.push(`• ${s.label}: ${fmt(s.tomanPrice)} تومان ≈ ${gramDigits(s.tomanPrice / q.tomanPerGram)} گرم`);
    }
  }

  lines.push('', '<b>🛒 قیمت اصلی Fragment (برحسب گرم)</b>');
  lines.push(...fragmentLines(frag, q ? q.tomanPerGram : null));
  lines.push('', '<i>واحد ستون اول صفحه‌ی Fragment تأیید نشده است؛ فعلاً گرم فرض شده است.</i>');

  lines.push('', '<i>این اعداد فقط در پنل مدیریت نمایش داده می‌شوند. قیمت فروش تغییر نمی‌کند.</i>');
  return lines.join('\n');
}
