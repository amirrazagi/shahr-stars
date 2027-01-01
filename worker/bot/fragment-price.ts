/**
 * Fragment's public Stars and Premium prices, for the owner's admin panel only.
 * Column order on the pages (checked against the API at fragment-api.space):
 *   Stars:   <quantity> Stars  <USD>  <GRAM>      e.g. 50 Stars  0.75  1.0633
 *   Premium: <duration>        <GRAM> $<USD>      e.g. 3 months  16.97 $11.99
 * GRAM is the native coin, renamed from TON. Nothing here changes a sale price.
 * Fragment has no documented API, so this reads the public pages; if the layout
 * changes, the parser returns nothing and the admin sees a failure message.
 */
import { fmt } from './admin-ui.js';

export interface FragmentRow {
  label: string;
  /** Price in GRAM (the native coin, formerly TON). */
  amount: number;
  /** USD price on the page, or null when it was not found. */
  usd: number | null;
}

export interface FragmentQuotes {
  stars: FragmentRow[] | null;
  premium: FragmentRow[] | null;
}

const STARS_URL = 'https://fragment.com/stars/buy';
const PREMIUM_URL = 'https://fragment.com/premium/gift';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const num = (s: string): number => Number(s.replace(/,/g, ''));

/** Visible text of an HTML page, with whitespace collapsed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Stars rows: "<quantity> Stars <USD> <GRAM>". Rows such as "1K Stars" have no price and are skipped. */
export function parseStars(text: string): FragmentRow[] {
  const re = /(\d{1,3}(?:,\d{3})+|\d+)\s*Stars\s+(\d[\d,]*(?:\.\d+)?)\s+\$?(\d[\d,]*(?:\.\d+)?)/g;
  const rows = new Map<number, FragmentRow>();
  for (const m of text.matchAll(re)) {
    const qty = num(m[1]);
    const usd = num(m[2]);
    const amount = num(m[3]);
    if (!(qty > 0) || !(amount > 0)) continue;
    rows.set(qty, { label: `${qty.toLocaleString('en-US')} استارز`, amount, usd: usd > 0 ? usd : null });
  }
  return [...rows.values()];
}

const PREMIUM_LABELS: Record<string, string> = {
  '3 months': 'Premium 3 ماهه',
  '6 months': 'Premium 6 ماهه',
  '1 year': 'Premium 12 ماهه',
};

/** Premium rows: "<duration> [-NN%] <GRAM> $<USD>". */
export function parsePremium(text: string): FragmentRow[] {
  const re = /(1 year|6 months|3 months)(?:-\d+%)?\s*(\d[\d,]*(?:\.\d+)?)\s*\$(\d[\d,]*(?:\.\d+)?)/g;
  const rows: FragmentRow[] = [];
  for (const m of text.matchAll(re)) {
    const amount = num(m[2]);
    const usd = num(m[3]);
    if (!(amount > 0)) continue;
    rows.push({ label: PREMIUM_LABELS[m[1]], amount, usd: usd > 0 ? usd : null });
  }
  return rows;
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    return htmlToText(await res.text());
  } catch {
    return null;
  }
}

/** Fetch both pages. A page that fails or has no readable rows is null. */
export async function fetchFragmentQuotes(): Promise<FragmentQuotes> {
  const [starsText, premiumText] = await Promise.all([fetchText(STARS_URL), fetchText(PREMIUM_URL)]);
  const stars = starsText ? parseStars(starsText) : [];
  const premium = premiumText ? parsePremium(premiumText) : [];
  return {
    stars: stars.length ? stars : null,
    premium: premium.length ? premium : null,
  };
}

/** Admin-panel lines for the Fragment section. `gramToman` is null when the gram price is unavailable. */
export function fragmentLines(frag: FragmentQuotes, gramToman: number | null): string[] {
  const lines: string[] = [];
  const render = (rows: FragmentRow[] | null, title: string): void => {
    if (!rows) {
      lines.push(`• ${title}: دریافت از Fragment ناموفق بود`);
      return;
    }
    for (const r of rows) {
      const grams = r.amount.toLocaleString('en-US', { maximumFractionDigits: 4 });
      const usd = r.usd === null ? '' : ` — $${r.usd.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
      if (gramToman === null) {
        lines.push(`• ${r.label}: ${grams}${usd}`);
      } else {
        lines.push(`• ${r.label}: ${grams} گرم ≈ ${fmt(r.amount * gramToman)} تومان${usd}`);
      }
    }
  };
  render(frag.stars, 'استارز');
  render(frag.premium, 'Premium');
  return lines;
}
