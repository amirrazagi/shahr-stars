/**
 * Who receives an order. When the buyer picked «برای خودم» (or no recipient was
 * asked for), the receiver is the buyer: their @username, or their name and
 * Telegram ID when they have no username. Older orders may still store the word
 * `self`; they are shown the same way, so nothing placeholder-like reaches the
 * customer or the admin.
 */
import type { WorkerEnv } from '../types.js';
import { getCustomer } from '../db/queries.js';

export function buyerRecipient(u: { telegram_id?: number | null; username?: string | null; first_name?: string | null }): string {
  if (u.username) return `@${u.username}`;
  return `${u.first_name?.trim() || 'کاربر'} (شناسه: ${u.telegram_id ?? '—'})`;
}

/** Recipient to display for an order row. `null` telegram_id falls back to the stored value. */
export async function orderRecipientLabel(
  env: WorkerEnv,
  order: { telegram_id: number | null; recipient: string | null },
): Promise<string> {
  if (order.recipient && order.recipient !== 'self') return order.recipient;
  if (order.telegram_id == null) return '—';
  const c = await getCustomer(env, order.telegram_id);
  return buyerRecipient({ telegram_id: order.telegram_id, username: c?.username, first_name: c?.first_name });
}
