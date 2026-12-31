/**
 * Telegram bot — customer-facing order flow.
 *
 * State machine (per chat, persisted in KV):
 *   menu → products → details(qty) → [recipient] → confirm(invoice) → pay
 *
 * Prices are LOCKED into the order at invoice time so later rate changes never
 * alter an already-placed order (per project spec).
 */
import type { Order, Product, WorkerEnv } from '../types.js';
import { getSettings } from '../config.js';
import { genId } from '../lib/crypto.js';
import { isAdminTelegram } from '../lib/admin.js';
import {
  answerCallbackQuery, editMessageText, formatInvoice, mdv2, sendMessage,
} from './api.js';
import {
  bottomMenuKeyboard, mainMenuKeyboard, orderStatusText, productKeyboard,
} from './keyboards.js';
import {
  createOrder, getCustomer, getOrder, getOrdersByTelegram, listCategories,
  listProducts, upsertCustomer, updateOrderStatus,
} from '../db/queries.js';
import { computeOrderTotal, computeProductPricing, getEffectiveGramCost } from '../pricing/engine.js';
import { first } from '../db/d1.js';
import { adminCommandOf, handleAdminCommand, handleAdminCallback } from './admin.js';
import { notifyOrderStatus } from './notify.js';

interface BotState {
  step: 'menu' | 'products' | 'details' | 'recipient' | 'confirm';
  categoryId?: string;
  productId?: string;
  quantity?: number;
  recipient?: string;
  orderId?: string;
}

const stateKey = (chatId: number | string) => `bot:state:${chatId}`;

async function getState(env: WorkerEnv, chatId: number | string): Promise<BotState> {
  const raw = await env.CACHE.get<BotState>(stateKey(chatId), 'json');
  return raw ?? { step: 'menu' };
}
async function setState(env: WorkerEnv, chatId: number | string, s: BotState): Promise<void> {
  await env.CACHE.put(stateKey(chatId), JSON.stringify(s), { expirationTtl: 3600 });
}
async function clearState(env: WorkerEnv, chatId: number | string): Promise<void> {
  await env.CACHE.delete(stateKey(chatId));
}

function needsRecipient(p: Product): boolean {
  return p.cost_source === 'fragment';
}

/** Refresh a product's cost + sale price from live economics, persist it. */
async function refreshProduct(env: WorkerEnv, p: Product): Promise<Product> {
  const pricing = await computeProductPricing(env, p);
  await env.DB.prepare(
    'UPDATE products SET cost_toman = ?, sale_price = ?, updated_at = ? WHERE id = ?',
  ).bind(pricing.cost_toman, pricing.sale_price, Math.floor(Date.now() / 1000), p.id).run();
  return { ...p, cost_toman: pricing.cost_toman, sale_price: pricing.sale_price };
}

async function showMainMenu(env: WorkerEnv, chatId: number | string): Promise<void> {
  const cats = await listCategories(env, true);
  await sendMessage(
    env, chatId,
    `*${mdv2('Shahr Stars')}*\n${mdv2('فروشگاه هوشمند خدمات تلگرام')}\n\n👈 برای شروع، دسته‌بندی موردنظر را انتخاب کنید\\.`,
    { parse_mode: 'MarkdownV2', reply_markup: mainMenuKeyboard(cats) },
  );
}

async function showCategory(env: WorkerEnv, chatId: number | string, categoryId: string): Promise<void> {
  const cats = await listCategories(env, true);
  const category = cats.find((c) => c.id === categoryId);
  let products = await listProducts(env, { categoryId, activeOnly: true });
  // refresh prices for display
  for (let i = 0; i < products.length; i++) {
    products[i] = await refreshProduct(env, products[i]);
  }
  const header = `*${mdv2(category?.name ?? 'دسته‌بندی')}*\n\n`;
  if (products.length === 0) {
    await sendMessage(env, chatId, `${header}📭 در این دسته‌بندی محصولی فعال وجود ندارد\\.`,
      { parse_mode: 'MarkdownV2', reply_markup: mainMenuKeyboard(cats) });
    return;
  }
  const listText = products.map((p) => `\u{25AA} ${mdv2(p.name)} — ${Math.round(p.sale_price ?? 0).toLocaleString('fa-IR')} تومان`).join('\n');
  await sendMessage(env, chatId, `${header}${listText}\n\n👈 محصول موردنظر را انتخاب کنید\\.`,
    { parse_mode: 'MarkdownV2', reply_markup: productKeyboard(products) });
}

async function showConfirm(env: WorkerEnv, chatId: number | string, state: BotState): Promise<void> {
  if (!state.productId) { await clearState(env, chatId); await showMainMenu(env, chatId); return; }
  let product = await getProductById(env, state.productId);
  if (!product) {
    await clearState(env, chatId);
    await sendMessage(env, chatId, '❌ محصول یافت نشد.');
    return;
  }
  product = await refreshProduct(env, product);
  const qty = state.quantity ?? 1;
  const { total, unitPrice, cost, profit } = computeOrderTotal(product, qty);

  // Lock the order into the DB at invoice time.
  let order = state.orderId ? await getOrder(env, state.orderId) : null;
  if (!order || order.status !== 'pending') {
    const customer = await upsertCustomer(env, {
      telegram_id: chatId as number,
      username: undefined,
    });
    order = await createOrder(env, {
      customer_id: customer.id,
      telegram_id: chatId as number,
      category_id: product.category_id,
      product_id: product.id,
      product_name: product.name,
      quantity: qty,
      unit_price: unitPrice,
      total_price: total,
      cost_toman: cost,
      gram_amount: product.gram_amount * qty,
      recipient: state.recipient ?? null,
    });
    state.orderId = order.id;
    await setState(env, chatId, state);
  }

  const settings = await getSettings(env);
  const caption = formatInvoice({
    shopName: settings.shop_name,
    orderId: order.id,
    product: product.name,
    quantity: String(qty),
    unitPrice: unitPrice,
    total: order.total_price,
    date: new Date(order.created_at * 1000),
    status: '🟡 در انتظار پرداخت',
  });
  await sendMessage(env, chatId, caption, {
    parse_mode: 'MarkdownV2',
    reply_markup: {
      inline_keyboard: [
        [{ text: '✅ تأیید و ثبت نهایی', callback_data: `pay:${order.id}` }],
        [{ text: '⚠️ انصراف', callback_data: 'cancel' }],
      ],
    },
  });
}

async function getProductById(env: WorkerEnv, id: string): Promise<Product | null> {
  return first<Product>(env, 'SELECT * FROM products WHERE id = ?', id);
}

async function handleText(env: WorkerEnv, chatId: number | string, text: string, user: { id: number; username?: string; first_name?: string }): Promise<void> {
  const state = await getState(env, chatId);

  // Commands
  if (text === '/start' || text === '/menu' || text === '🏠 منوی اصلی') {
    await clearState(env, chatId);
    await sendMessage(env, chatId, `👋 سلام ${mdv2(user.first_name ?? 'کاربر')}\\!\nبه *${mdv2('Shahr Stars')}* خوش آمدید\\.`,
      { parse_mode: 'MarkdownV2' });
    await showMainMenu(env, chatId);
    return;
  }

  if (state.step === 'details') {
    const qty = Number(text.replace(/[^\d.]/g, ''));
    if (!qty || qty <= 0) {
      await sendMessage(env, chatId, `❌ مقدارنامعتبر. عدد معتبر وارد کنید.`);
      return;
    }
    state.quantity = qty;
    if (state.productId) {
      const product = await getProductById(env, state.productId);
      if (product && needsRecipient(product)) {
        state.step = 'recipient';
        await setState(env, chatId, state);
        await sendMessage(env, chatId, `✅ تعداد ثبت شد: ${qty}\n\n📨 برای تحویل، *نام کاربری تلگرام* (با @) را وارد کنید.`);
        return;
      }
    }
    state.step = 'confirm';
    await setState(env, chatId, state);
    await showConfirm(env, chatId, state);
    return;
  }

  if (state.step === 'recipient') {
    const u = text.trim().replace(/[^A-Za-z0-9_@]/g, '');
    if (!u || !/^@?[A-Za-z0-9_]{3,}$/.test(u)) {
      await sendMessage(env, chatId, `❌ نام کاربری نامعتبر است. به صورت @username وارد کنید.`);
      return;
    }
    state.recipient = u.startsWith('@') ? u : `@${u}`;
    state.step = 'confirm';
    await setState(env, chatId, state);
    await showConfirm(env, chatId, state);
    return;
  }

  // default: help / main menu
  await showMainMenu(env, chatId);
}

async function handleCallback(
  env: WorkerEnv,
  chatId: number | string,
  data: string,
  cbId: string,
  user: { id: number; username?: string },
): Promise<void> {
  await answerCallbackQuery(env, cbId, '');

  if (data.startsWith('cat:')) {
    const categoryId = data.slice(4);
    const state = await getState(env, chatId);
    state.step = 'products';
    state.categoryId = categoryId;
    state.orderId = undefined;
    await setState(env, chatId, state);
    await showCategory(env, chatId, categoryId);
    return;
  }

  if (data.startsWith('prod:')) {
    const productId = data.slice(5);
    const product = await getProductById(env, productId);
    if (!product || !product.is_active) {
      await sendMessage(env, chatId, '❌ محصول نامعتبر یا غیرفعال است.');
      return;
    }
    const state = await getState(env, chatId);
    state.step = 'details';
    state.productId = productId;
    state.orderId = undefined;
    state.quantity = undefined;
    state.recipient = undefined;
    await setState(env, chatId, state);
    const needsRecip = needsRecipient(product);
    await sendMessage(
      env, chatId,
      `*${mdv2(product.name)}*\n\n${mdv2(product.description ?? '')}\n\n🔢 *تعداد* را وارد کنید${needsRecip ? ' \\(سپس نام کاربری تحویل\\)' : ''}\\.`,
      { parse_mode: 'MarkdownV2', reply_markup: bottomMenuKeyboard() },
    );
    return;
  }

  if (data.startsWith('pay:')) {
    const orderId = data.slice(4);
    const order = await getOrder(env, orderId);
    if (!order) { await sendMessage(env, chatId, '❌ سفارش یافت نشد.'); return; }
    await clearState(env, chatId);
    const settings = await getSettings(env);
    await sendMessage(env, chatId,
      `✅ *سفارش ثبت شد*\n\n${mdv2(order.product_name ?? 'محصول')} — تعداد: ${mdv2(String(order.quantity))}\nمبلغ: \`${Math.round(order.total_price).toLocaleString('fa-IR')}\` *تومان*\nشماره سفارش: \`${order.id}\`\n\n💳 برای پرداخت، مبلغ را از طریق کیف پول یا انتقال واریز کنید و از پشتیبانی تأیید دریافت کنید\\. پس از تأیید، سفارش تحویل داده می‌شود\\.`,
      { parse_mode: 'MarkdownV2', reply_markup: bottomMenuKeyboard() });
    void settings;
    return;
  }

  if (data === 'cancel') {
    await clearState(env, chatId);
    await sendMessage(env, chatId, '⛔ رد شد. به منوی اصلی بازگشتید.', { reply_markup: bottomMenuKeyboard() });
    return;
  }

  if (data === 'menu:orders') {
    await clearState(env, chatId);
    const orders = await getOrdersByTelegram(env, chatId as number);
    if (orders.length === 0) {
      await sendMessage(env, chatId, '🧾 شما هیچ سفارشی نداشتید.', { reply_markup: bottomMenuKeyboard() });
      return;
    }
    const text = orders.map((o) => `\u{25AA} *${mdv2(o.product_name ?? '')}*\n   وضعیت: ${mdv2(orderStatusText(o))}\n   مبلغ: ${Math.round(o.total_price).toLocaleString('fa-IR')} تومان\n   شماره: \`${o.id}\``).join('\n\n');
    await sendMessage(env, chatId, `*🧾 سفارش‌های من*\n\n${text}`, { parse_mode: 'MarkdownV2', reply_markup: bottomMenuKeyboard() });
    return;
  }

  if (data === 'menu:support') {
    await sendMessage(env, chatId,
      `📞 *پشتیبانی*\n\nبرای کمک با این منوی اصلی پیام دهید یا از طریق دکمه زیر درخواست پشتیبانی دهید\\. ما در کوتاه‌ترین زمان پاسخ می‌دهیم\\.`,
      { parse_mode: 'MarkdownV2', reply_markup: bottomMenuKeyboard() });
    return;
  }

  if (data === 'menu:rules') {
    await sendMessage(env, chatId,
      `📜 *قوانین و راهنما*\n\n\u{25AA} همه قیمت‌ها بر اساس نرخ روز گرام محاسبه می‌شود\\.\n\u{25AA} مبلغ سفارش هنگام ثبت نهایی در دیتابیس ذخیره می‌شود\\.\n\u{25AA} پس از پرداخت و تأیید، سفارش در کوتاه‌ترین زمان تحویل داده می‌شود\\.\n\u{25AA} در صورت هرگونه پرسش، از پشتیبانی استفاده کنید\\.`,
      { parse_mode: 'MarkdownV2', reply_markup: bottomMenuKeyboard() });
    return;
  }

  if (data === 'menu:home') {
    await clearState(env, chatId);
    await showMainMenu(env, chatId);
    return;
  }
}

/** Entry point used by the webhook. Returns the HTTP status to acknowledge. */
export async function handleBotUpdate(env: WorkerEnv, update: TelegramUpdate): Promise<{ status: number; handled: boolean }> {
  try {
    // message
    const msg = update.message;
    if (msg && msg.text && typeof msg.chat.id === 'number') {
      const chatId = msg.chat.id;
      // Admin-only commands: only the owner ID in ADMIN_TELEGRAM_ID may use them.
      // Everyone else falls through to the normal customer flow below.
      if (isAdminTelegram(env, msg.from?.id)) {
        const cmd = adminCommandOf(msg.text);
        if (cmd) {
          await handleAdminCommand(env, chatId, msg.text, cmd);
          return { status: 200, handled: true };
        }
      }
      await handleText(env, chatId, msg.text, {
        id: msg.from.id, username: msg.from.username, first_name: msg.from.first_name,
      });
      return { status: 200, handled: true };
    }
    // callback query
    const cb = update.callback_query;
    if (cb && cb.data) {
      const chatId = cb.message?.chat?.id ?? cb.from.id;
      if (cb.data.startsWith('adm:')) {
        if (isAdminTelegram(env, cb.from?.id)) {
          await handleAdminCallback(env, chatId, cb.message?.message_id ?? 0, cb.data, cb.id);
        } else {
          // Not the owner: acknowledge and reveal nothing.
          await answerCallbackQuery(env, cb.id, '');
        }
        return { status: 200, handled: true };
      }
      await handleCallback(env, chatId, cb.data, cb.id, { id: cb.from.id, username: cb.from.username });
      return { status: 200, handled: true };
    }
    return { status: 200, handled: false };
  } catch (err) {
    console.error('[bot] update error', err);
    return { status: 500, handled: false };
  }
}

export { genId, getEffectiveGramCost, notifyOrderStatus };

interface TelegramUpdate {
  message?: {
    message_id: number;
    chat: { id: number };
    from: { id: number; username?: string; first_name?: string };
    text?: string;
  };
  callback_query?: {
    id: string;
    data?: string;
    from: { id: number; username?: string };
    message?: { message_id: number; chat: { id: number } };
  };
}

// keep updateOrderStatus referenced for fulfillment flow
void updateOrderStatus;
