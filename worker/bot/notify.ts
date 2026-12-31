/**
 * Customer notifications about order status changes.
 *
 * Shared by the admin panel REST API and the Telegram admin commands so both
 * paths send the exact same message.
 */
import type { Order, WorkerEnv } from '../types.js';
import { mdv2, sendMessage } from './api.js';
import { bottomMenuKeyboard } from './keyboards.js';

export async function notifyOrderStatus(env: WorkerEnv, order: Order, statusText: string): Promise<void> {
  if (!order.telegram_id) return;
  await sendMessage(env, order.telegram_id,
    `📦 *وضعیت سفارش* ${mdv2(order.id)}\n\n${mdv2(order.product_name ?? 'محصول')}\n${mdv2(statusText)}\nمبلغ: ${Math.round(order.total_price).toLocaleString('fa-IR')} تومان`,
    { parse_mode: 'MarkdownV2', reply_markup: bottomMenuKeyboard() });
}
