/**
 * Shared helpers for the owner's Telegram control panel.
 *
 * Kept separate from admin-panel.ts and admin-catalog.ts so the two can import
 * these helpers without importing each other.
 *
 * Multi-step inputs (a new price, a product name, a wizard step...) are kept in
 * KV for 10 minutes. The owner's next text message is consumed as the answer.
 * /cancel aborts.
 */
import type { WorkerEnv } from '../types.js';
import { editMessageText, escHtml, sendMessage } from './api.js';

export type NewProductStep = 'name' | 'category' | 'source' | 'gram_amount' | 'cost_toman'
  | 'method' | 'profit_value' | 'sale_price' | 'round' | 'stock' | 'confirm';

export interface ProductDraft {
  name?: string;
  category_id?: string;
  cost_source?: string;
  cost_toman?: number;
  gram_amount?: number;
  profit_method?: string;
  profit_value?: number;
  sale_price?: number | null;
  round_to?: number;
  stock?: number;
}

export type ProductTextField = 'description' | 'image_url' | 'cost_toman' | 'gram_amount'
  | 'profit_value' | 'sale_price' | 'sort_order';
export type CategoryTextField = 'name' | 'icon' | 'sort_order' | 'description';

export type Pending =
  | { action: 'gramset' }
  | { action: 'starsprice' }
  | { action: 'starscost' }
  | { action: 'gramlot' }
  | { action: 'pstockset'; id: string }
  | { action: 'pname'; id: string }
  | { action: 'pprofit'; id: string }
  | { action: 'pfield'; id: string; field: ProductTextField }
  | { action: 'pnew'; step: NewProductStep; draft: ProductDraft }
  | { action: 'cnew'; step: 'name' | 'icon'; draft: { name?: string } }
  | { action: 'cfield'; id: string; field: CategoryTextField }
  | { action: 'ofield'; id: string; field: 'tracking_code' | 'recipient' | 'notes' }
  | { action: 'setting'; key: string }
  | { action: 'find' };

const pendingKey = (chatId: number | string) => `bot:admin:await:${chatId}`;

export async function setPending(env: WorkerEnv, chatId: number | string, p: Pending): Promise<void> {
  await env.CACHE.put(pendingKey(chatId), JSON.stringify(p), { expirationTtl: 600 });
}

export async function getPending(env: WorkerEnv, chatId: number | string): Promise<Pending | null> {
  return env.CACHE.get<Pending>(pendingKey(chatId), 'json');
}

export async function clearPending(env: WorkerEnv, chatId: number | string): Promise<void> {
  await env.CACHE.delete(pendingKey(chatId));
}

export async function cancelAdminInput(env: WorkerEnv, chatId: number | string): Promise<void> {
  await clearPending(env, chatId);
}

/** Edit the panel message in place when possible, otherwise send a new one. */
export async function render(
  env: WorkerEnv, chatId: number | string, messageId: number, text: string, kb: unknown,
): Promise<void> {
  if (messageId) {
    const ok = await editMessageText(env, chatId, messageId, text, { parse_mode: 'HTML', reply_markup: kb });
    if (ok) return;
  }
  await sendMessage(env, chatId, text, { parse_mode: 'HTML', reply_markup: kb });
}

/** Parse a number, accepting Persian/Arabic digits and thousand separators. */
export function parseNum(raw: string): number | null {
  const t = raw.trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[,٬]/g, '')
    .replace(/٫/g, '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export const fmt = (n: number | null | undefined): string =>
  Math.round(Number(n ?? 0) || 0).toLocaleString('fa-IR');

export const home = { text: '🏠 پنل مدیریت', callback_data: 'adm:panel' };
export const cancelBtn = { text: '↩️ انصراف', callback_data: 'adm:cancel' };
export const BACK_ONLY = { inline_keyboard: [[home]] };

/** Re-export so callers can build escaped text without another import. */
export { escHtml };
