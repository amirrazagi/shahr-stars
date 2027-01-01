/**
 * Customer notifications about order status changes.
 *
 * Shared by the admin panel REST API and the Telegram admin commands so both
 * paths send the exact same message.
 */
import type { Order, WorkerEnv } from '../types.js';
import { bold, sendMessage } from './api.js';

export async function notifyOrderStatus(env: WorkerEnv, order: Order, statusText: string): Promise<void> {
  if (!order.telegram_id) return;
  const price = Math.round(order.total_price).toLocaleString('fa-IR-u-nu-latn');
  await sendMessage(env, order.telegram_id,
    bold(`📦 وضعیت سفارش ${order.order_no ?? ''}\n\n${order.product_name ?? 'محصول'}\n${statusText}\nمبلغ: ${price} تومان`),
    { parse_mode: 'HTML' });
}
