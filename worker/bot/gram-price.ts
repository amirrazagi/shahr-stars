/**
 * Live gram price (Nobitex, rial → toman) and the gram view of sale prices, costs
 * and profits, for the owner's admin panel only. Customers never see any of it,
 * and none of it is used in a sale or cost calculation: prices stay manual.
 */
import type { WorkerEnv } from '../types.js';
import { listProducts } from '../db/queries.js';
import { getStarsUnitCost, getStarsUnitPrice } from '../config.js';
import { computeProductPricing, starsTotal } from '../pricing/engine.js';
import { fmt } from './admin-ui.js';
import { escHtml } from './api.js';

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

/** One row of the gram table: sale price, cost and profit in toman (null when not known). */
export interface GramRow {
  label: string;
  sale: number | null;
  cost: number | null;
}

const STARS_QTYS = [50, 100, 500, 1000];

/** Every active product, then a few Stars quantities (Stars are priced per star, not as a product). */
export async function gramRows(env: WorkerEnv): Promise<GramRow[]> {
  const rows: GramRow[] = [];
  const products = await listProducts(env, { activeOnly: true });
  for (const p of products) {
    const priced = await computeProductPricing(env, p);
    rows.push({
      label: p.name,
      sale: priced.sale_price > 0 ? priced.sale_price : null,
      cost: priced.cost_toman > 0 ? priced.cost_toman : null,
    });
  }
  const unit = await getStarsUnitPrice(env);
  const unitCost = await getStarsUnitCost(env);
  for (const qty of STARS_QTYS) {
    rows.push({
      label: `${fmt(qty)} استارز`,
      sale: unit > 0 ? starsTotal(unit, qty) : null,
      cost: unitCost > 0 ? starsTotal(unitCost, qty) : null,
    });
  }
  return rows;
}

const gramDigits = (n: number): string =>
  n.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const DASH = '—';
const b = (s: string): string => `<b>${escHtml(s)}</b>`;
const tomanCell = (v: number | null): string => (v === null ? DASH : fmt(v));
const gramCell = (v: number | null, q: GramQuote | null): string =>
  v === null || !q ? DASH : gramDigits(v / q.tomanPerGram);
const profitOf = (r: GramRow): number | null => (r.sale === null || r.cost === null ? null : r.sale - r.cost);

/**
 * Rich-message body (no buttons; the caller adds them). Two tables: the quote, and the
 * sale / cost / profit table. Column order follows the invoice tables: the label is the
 * last cell, which shows on the right.
 */
export function gramRichBody(q: GramQuote | null, rows: GramRow[]): string {
  const out: string[] = [`<p>${b('💎 قیمت لحظه‌ای گرام (تن‌کوین)')}</p>`];

  out.push('<table bordered>');
  out.push(`<tr><th>${b('مقدار')}</th><th>${b('مورد')}</th></tr>`);
  if (!q) {
    out.push(`<tr><td>${b('دریافت قیمت گرام ناموفق بود')}</td><td>${b('وضعیت')}</td></tr>`);
  } else {
    const change = q.dayChangePct === null ? DASH : `${q.dayChangePct > 0 ? '+' : ''}${q.dayChangePct}%`;
    const time = new Date(q.fetchedAt).toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    out.push(`<tr><td>${b(`${fmt(q.tomanPerGram)} تومان`)}</td><td>${b('قیمت هر گرام')}</td></tr>`);
    out.push(`<tr><td>${b(change)}</td><td>${b('تغییر 24 ساعته')}</td></tr>`);
    out.push(`<tr><td>${b(`${time} (به وقت ایران)`)}</td><td>${b('به‌روزرسانی')}</td></tr>`);
  }
  out.push('</table>');

  out.push('<table bordered>');
  out.push(`<tr><th>${b('فروش (تومان)')}</th><th>${b('فروش (گرم)')}</th><th>${b('هزینه (گرم)')}</th>` +
    `<th>${b('سود (تومان)')}</th><th>${b('سود (گرم)')}</th><th>${b('محصول')}</th></tr>`);
  if (rows.length === 0) {
    out.push(`<tr><td colspan="6">${b('محصول فعالی وجود ندارد')}</td></tr>`);
  }
  for (const r of rows) {
    const profit = profitOf(r);
    out.push(`<tr><td>${b(tomanCell(r.sale))}</td><td>${b(gramCell(r.sale, q))}</td>` +
      `<td>${b(gramCell(r.cost, q))}</td><td>${b(tomanCell(profit))}</td>` +
      `<td>${b(gramCell(profit, q))}</td><td>${b(r.label)}</td></tr>`);
  }
  out.push('</table>');

  out.push(`<p>${b('این اعداد فقط در پنل مدیریت نمایش داده می‌شوند. قیمت فروش تغییر نمی‌کند.')}</p>`);
  return out.join('');
}

/** Classic text fallback, used only when Telegram rejects the rich message. */
export function gramText(q: GramQuote | null, rows: GramRow[]): string {
  const lines: string[] = ['<b>💎 قیمت لحظه‌ای گرام (تن‌کوین)</b>', ''];
  if (!q) {
    lines.push('❌ دریافت قیمت گرام ناموفق بود. کمی بعد دوباره امتحان کنید.');
  } else {
    const change = q.dayChangePct === null ? '—' : `${q.dayChangePct > 0 ? '+' : ''}${q.dayChangePct}%`;
    lines.push(`قیمت هر گرام: <b>${fmt(q.tomanPerGram)}</b> تومان`);
    lines.push(`تغییر 24 ساعته: ${change}`);
  }
  lines.push('', '<b>🧾 فروش، هزینه و سود (تومان / گرم)</b>');
  for (const r of rows) {
    const profit = profitOf(r);
    lines.push(`• ${escHtml(r.label)}: فروش ${tomanCell(r.sale)} (${gramCell(r.sale, q)} گرم)` +
      ` | هزینه ${gramCell(r.cost, q)} گرم | سود ${tomanCell(profit)} (${gramCell(profit, q)} گرم)`);
  }
  lines.push('', '<i>این اعداد فقط در پنل مدیریت نمایش داده می‌شوند. قیمت فروش تغییر نمی‌کند.</i>');
  return lines.join('\n');
}
