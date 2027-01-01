/**
 * Telegram bot — customer-facing order flow.
 *
 * /start shows ONE welcome message with a persistent reply keyboard. Its
 * buttons open the shop, account, orders, support and info sections.
 *
 * State machine (per chat, persisted in KV):
 *   menu → products → details(qty) → [recipient] → confirm(invoice) → pay
 *
 * Prices are LOCKED into the order at invoice time so later rate changes never
 * alter an already-placed order (per project spec).
 *
 * All customer-facing messages are bold HTML (see bold() in api.ts).
 */
import type { Product, WorkerEnv } from '../types.js';
import { getSettings } from '../config.js';
import { genId } from '../lib/crypto.js';
import { isAdminTelegram } from '../lib/admin.js';
import {
  answerCallbackQuery, bold, editMessageText, escHtml, formatInvoice, sendMessage, sendRichMessage,
} from './api.js';
import {
  bottomMenuKeyboard, customerReplyKeyboard, mainMenuButtonsHtml, mainMenuKeyboard,
  orderStatusText, productKeyboard, REPLY_LABELS, richButtonRowsHtml, starsQuantityKeyboard,
  starsQuantityRows, STARS_QUANTITIES,
} from './keyboards.js';
import {
  claimDraftOrder, createOrder, debitIfEnough, getBalanceToman, releaseDraftOrder, getCustomer, getOrder, getOrdersByTelegram, listCategories,
  listProducts, setCustomerPhone, upsertCustomer, updateOrderStatus,
} from '../db/queries.js';
import { copyMessage, sendHtmlWithMarkup } from './api.js';
import { recordChannelEvent, type ChatMemberUpdate } from './channel-stats.js';
import { computeOrderTotal, computeProductPricing, starsTotal } from '../pricing/engine.js';
import { getStarsUnitCost, getStarsUnitPrice } from '../config.js';
import { adminTelegramId } from '../lib/admin.js';
import {
  approveTopup, createTopupRequest, DAILY_TOPUP_LIMIT_TOMAN, getTopup, rejectTopup, remainingTopupToday,
} from '../lib/topup-limit.js';
import { invoiceRichHtml } from './invoice.js';
import { buyerRecipient } from '../lib/recipient.js';
import { accountRichHtml } from './account.js';
import { TOPUP_PRESETS, topupCardHtml, topupCopyMarkup, topupMenuHtml } from './topup-screen.js';
import { first } from '../db/d1.js';
import { adminCommandOf, handleAdminCommand, handleAdminCallback, orderKeyboard, orderText, showAdminPanel } from './admin.js';
import { cancelAdminInput, handleAdminInput, handleAdminPanelCallback } from './admin-panel.js';
import { notifyOrderStatus } from './notify.js';
import { GATE_CHECK_DATA, gateFor } from './gate.js';

interface BotState {
  step: 'menu' | 'products' | 'details' | 'recipient' | 'confirm' | 'stars_recipient' | 'phone' | 'topup_amount' | 'topup_receipt';
  resume?: 'confirm' | 'stars';
  topupId?: string;
  categoryId?: string;
  productId?: string;
  quantity?: number;
  recipient?: string;
  orderId?: string;
}

const SUPPORT_URL = 'https://t.me/ShahrStars_Support';
const TRUST_URL = 'https://t.me/ShahrStars_rezayat';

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

/**
 * Telegram Premium: one subscription per order (no quantity question), delivered
 * to a @username typed by the buyer.
 */
function isPremium(p: Product): boolean {
  return p.category_id === 'cat_premium';
}

/** Whether a product asks the buyer for a delivery @username after the quantity. */
function needsRecipient(p: Product): boolean {
  return isPremium(p);
}

/** Refresh a product's cost + sale price from live economics, persist it. */
async function refreshProduct(env: WorkerEnv, p: Product): Promise<Product> {
  const pricing = await computeProductPricing(env, p);
  await env.DB.prepare(
    'UPDATE products SET cost_toman = ?, sale_price = ?, updated_at = ? WHERE id = ?',
  ).bind(pricing.cost_toman, pricing.sale_price, Math.floor(Date.now() / 1000), p.id).run();
  return { ...p, cost_toman: pricing.cost_toman, sale_price: pricing.sale_price };
}

const fmtToman = (n: number | null | undefined): string =>
  `${Math.round(Number(n ?? 0)).toLocaleString('fa-IR-u-nu-latn')} تومان`;

async function sendWelcome(env: WorkerEnv, chatId: number | string, firstName: string | undefined, isAdmin: boolean): Promise<void> {
  await sendMessage(env, chatId,
    bold(`👋 سلام ${firstName ?? 'کاربر'}!\nبه Shahr Stars خوش آمدید.\n👈 یکی از گزینه‌های پایین صفحه را انتخاب کنید.`),
    { parse_mode: 'HTML', reply_markup: customerReplyKeyboard(isAdmin) });
}

/** Intro text above the category menu; each entry is a paragraph ('\n' = line break). */
const MENU_INTRO = [
  '🛍 به شهر استارز خوش اومدی!',
  '✨ بهترین خدمات تلگرام، در دسترس توئه؛ با خریدی سریع، آسان و مطمئن.',
  '🚀 تحویل آنی سفارشات\n🔒 پرداخت امن و پشتیبانی کامل',
  '💎 حالا محصول مورد نظرت رو از لیست زیر انتخاب کن و سفارشت رو ثبت کن!',
];

/** Category menu: intro and buttons inside one rich message (buttons stay in the text). */
async function showMainMenu(env: WorkerEnv, chatId: number | string): Promise<void> {
  const cats = await listCategories(env, true);
  const introHtml = MENU_INTRO
    .flatMap((p) => p.split('\n'))
    .map((line) => `<p><b>${escHtml(line)}</b></p>`)
    .join('');
  const sent = await sendRichMessage(env, chatId, introHtml + mainMenuButtonsHtml(cats), { flow: true });
  if (sent) return;
  // Telegram rejected the rich message: send the same menu as a classic message.
  console.warn('[bot] sendRichMessage rejected; sending inline menu');
  await sendMessage(env, chatId, bold(MENU_INTRO.join('\n\n')),
    { parse_mode: 'HTML', reply_markup: mainMenuKeyboard(cats), flow: true });
}

/** Intro of the Stars category; each entry is one paragraph. */
const STARS_INTRO = [
  '⭐ وقتشه حسابت رو با استارز شارژ کنی!',
  '💎 با استارز تلگرام می‌تونی:',
  '✨ ارسال ری‌اکشن‌های پولی و خاص',
  '💎 خرید اشتراک تلگرام پرمیوم',
  '📢 پرداخت هزینه تبلیغات تلگرام',
  '🛍 خرید گیفت و خدمات درون‌برنامه‌ای',
  '🚀 خرید آسان، پرداخت امن و تحویل آنی همراه با پشتیبانی کامل!',
  '📊 حداقل سفارش: 50 استارز',
  '🔢 تعداد استارز مورد نظرت رو وارد کن:',
];

/** Stars intro with the quantity buttons inside the message (rich message). */
async function sendStarsIntro(env: WorkerEnv, chatId: number | string): Promise<void> {
  const introHtml = STARS_INTRO.map((p) => `<p><b>${escHtml(p)}</b></p>`).join('');
  const sent = await sendRichMessage(env, chatId, introHtml + richButtonRowsHtml(starsQuantityRows()), { flow: true });
  if (sent) return;
  console.warn('[bot] sendRichMessage rejected; sending inline Stars menu');
  await sendMessage(env, chatId, bold(STARS_INTRO.join('\n\n')),
    { parse_mode: 'HTML', reply_markup: starsQuantityKeyboard(), flow: true });
}

/** Ask who receives the Stars: the buyer, or a @username typed without the @. */
async function sendStarsRecipient(env: WorkerEnv, chatId: number | string, qty: number): Promise<void> {
  const state = await getState(env, chatId);
  state.categoryId = 'cat_stars';
  state.productId = undefined;
  state.orderId = undefined;
  state.quantity = qty;
  state.recipient = undefined;
  if (!(await hasPhone(env, chatId as number))) {
    await setState(env, chatId, state);
    await sendPhoneRequest(env, chatId, 'stars');
    return;
  }
  state.step = 'stars_recipient';
  await setState(env, chatId, state);
  const rows = [
    [{ text: 'برای خودم', data: 'stars:recipient:self', style: 'primary' as const }],
    [{ text: '↩️ بازگشت', data: 'cat:cat_stars', style: 'danger' as const }],
  ];
  const introHtml = STARS_RECIPIENT_TEXT.map((p) => `<p><b>${escHtml(p)}</b></p>`).join('');
  if (await sendRichMessage(env, chatId, introHtml + richButtonRowsHtml(rows), { flow: true })) return;
  console.warn('[bot] sendRichMessage rejected; sending inline recipient menu');
  await sendMessage(env, chatId, bold(STARS_RECIPIENT_TEXT.join('\n\n')), {
    parse_mode: 'HTML',
    flow: true,
    reply_markup: { inline_keyboard: rows.map((r) => r.map((b) => ({ text: b.text, callback_data: b.data, style: b.style }))) },
  });
}

/**
 * Stars invoice after the recipient is chosen. Creates the order (price and cost
 * locked from the admin's settings) and shows the invoice table.
 */
async function showStarsInvoice(env: WorkerEnv, chatId: number | string, state: BotState): Promise<void> {
  const qty = state.quantity ?? 0;
  const unit = await getStarsUnitPrice(env);
  if (unit <= 0 || qty <= 0) {
    await sendMessage(env, chatId, bold('⏳ قیمت استارز هنوز توسط مدیر تعیین نشده است.'), { parse_mode: 'HTML', flow: true });
    return;
  }
  const unitCost = await getStarsUnitCost(env);
  if (unitCost <= 0) {
    await sendMessage(env, chatId, bold('⏳ هزینه خرید استارز هنوز تنظیم نشده است. لطفاً بعداً دوباره امتحان کنید.'), { parse_mode: 'HTML', flow: true });
    return;
  }
  const customer = await upsertCustomer(env, { telegram_id: chatId as number, username: undefined });
  const order = await createOrder(env, {
    customer_id: customer.id,
    telegram_id: chatId as number,
    category_id: 'cat_stars',
    product_id: null,
    product_name: 'استارز تلگرام',
    quantity: qty,
    unit_price: unit,
    total_price: starsTotal(unit, qty),
    cost_toman: starsTotal(unitCost, qty),
    recipient: state.recipient ?? null,
  });
  state.orderId = order.id;
  state.step = 'confirm';
  await setState(env, chatId, state);
  const invoice = invoiceRichHtml({
    title: 'فاکتور خرید استارز',
    quantity: qty,
    buyerId: Number(chatId),
    total: order.total_price,
    recipient: order.recipient ?? buyerRecipient(customer),
    confirmData: `pay:${order.id}`,
    cancelData: 'cancel',
  });
  if (await sendRichMessage(env, chatId, invoice, { flow: true })) return;
  console.warn('[bot] Stars invoice rich message rejected; sending plain invoice');
  const settings = await getSettings(env);
  await sendMessage(env, chatId, formatInvoice({
    shopName: settings.shop_name,
    orderId: order.id,
    product: 'استارز تلگرام',
    quantity: String(qty),
    unitPrice: unit,
    total: order.total_price,
    date: new Date(order.created_at * 1000),
    status: '🟡 در انتظار پرداخت',
  }), {
    parse_mode: 'HTML',
    flow: true,
    reply_markup: {
      inline_keyboard: [
        [{ text: '✅ تأیید و ثبت نهایی', callback_data: `pay:${order.id}` }],
        [{ text: '⚠️ انصراف', callback_data: 'cancel' }],
      ],
    },
  });
}

const STARS_RECIPIENT_TEXT = [
  '🔗 انتخاب اکانت دریافت‌کننده',
  '✅ اگر قصد خرید برای اکانت خودتان را دارید ، روی دکمه «برای خودم» کلیک کنید.',
  '✅ اگر قصد خرید برای شخص دیگری را دارید ، یوزرنیم ( آیدی ) تلگرام او را بدون علامت @ ارسال کنید.',
  '✅ ShahrStars',
  '❌ @ShahrStars',
];

/** Persian and Arabic digits to ASCII, and thousands separators removed. */
function parseAmount(text: string): number | null {
  const ascii = text.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[,٬\s]/g, '');
  return /^\d+$/.test(ascii) ? Number(ascii) : null;
}

async function showCategory(env: WorkerEnv, chatId: number | string, categoryId: string): Promise<void> {
  // Stars has its own screen (quantity buttons). Sending a product list after it
  // would replace the intro, because purchase-flow messages delete the previous one.
  if (categoryId === 'cat_stars') {
    await sendStarsIntro(env, chatId);
    return;
  }
  const cats = await listCategories(env, true);
  const category = cats.find((c) => c.id === categoryId);
  const products = await listProducts(env, { categoryId, activeOnly: true });
  // refresh prices for display
  for (let i = 0; i < products.length; i++) {
    products[i] = await refreshProduct(env, products[i]);
  }
  const title = bold(category?.name ?? 'دسته‌بندی');
  if (products.length === 0) {
    await sendMessage(env, chatId, `${title}\n\n${bold('📭 در این دسته‌بندی محصولی فعال وجود ندارد.')}`,
      { parse_mode: 'HTML', reply_markup: mainMenuKeyboard(cats), flow: true });
    return;
  }
  const listText = products.map((p) => bold(`▪️ ${p.name} — ${fmtToman(p.sale_price)}`)).join('\n');
  await sendMessage(env, chatId,
    `${title}\n\n${listText}\n\n${bold('👈 محصول موردنظر را انتخاب کنید.')}`,
    { parse_mode: 'HTML', reply_markup: productKeyboard(products), flow: true });
}

/** Phone verification: the customer must share their own Telegram number before an invoice. */
const PHONE_BUTTON = '📱 ارسال شماره تلفن';
const PHONE_REQUEST_TEXT = [
  '📱 برای ثبت سفارش، ابتدا باید شماره تلفن تلگرام خود را احراز هویت کنید.',
  'روی دکمه «📱 ارسال شماره تلفن» بزنید تا شماره خودتان به‌طور خودکار ارسال شود.',
].join('\n\n');

async function hasPhone(env: WorkerEnv, telegramId: number): Promise<boolean> {
  const c = await getCustomer(env, telegramId);
  return !!c?.phone;
}

/** Ask for the phone and remember what to continue with once it is shared. */
async function sendPhoneRequest(env: WorkerEnv, chatId: number | string, resume: 'confirm' | 'stars'): Promise<void> {
  const state = await getState(env, chatId);
  state.step = 'phone';
  state.resume = resume;
  await setState(env, chatId, state);
  await sendMessage(env, chatId, bold(PHONE_REQUEST_TEXT), {
    parse_mode: 'HTML',
    reply_markup: {
      keyboard: [[{ text: PHONE_BUTTON, request_contact: true }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    },
  });
}

/** Telegram sends digits, sometimes without the +. Store +<digits>. */
function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return `+${digits.startsWith('00') ? digits.slice(2) : digits}`;
}

/**
 * A contact shared through the request button. Only the sender's own number
 * is accepted (contact.user_id must equal the sender), so a forwarded contact
 * of someone else is rejected.
 */
async function handleContact(
  env: WorkerEnv,
  chatId: number | string,
  from: { id: number; username?: string; first_name?: string },
  contact: { phone_number: string; user_id?: number },
): Promise<void> {
  if (contact.user_id !== from.id) {
    await sendMessage(env, chatId, bold('❌ فقط شماره تلفن خودتان را ارسال کنید.'), { parse_mode: 'HTML' });
    return;
  }
  await upsertCustomer(env, { telegram_id: from.id, username: from.username, first_name: from.first_name });
  await setCustomerPhone(env, from.id, normalizePhone(contact.phone_number));

  const state = await getState(env, chatId);
  const resume = state.step === 'phone' ? state.resume : undefined;
  const keyboard = customerReplyKeyboard(isAdminTelegram(env, from.id));
  // Restores the normal bottom keyboard that the request keyboard replaced.
  await sendMessage(env, chatId, bold('✅ شماره تلفن شما ثبت شد.'), { parse_mode: 'HTML', reply_markup: keyboard });

  if (resume === 'confirm' && state.productId) {
    state.step = 'confirm';
    state.resume = undefined;
    await setState(env, chatId, state);
    await showConfirm(env, chatId, state);
    return;
  }
  if (resume === 'stars' && state.quantity) {
    await sendStarsRecipient(env, chatId, state.quantity);
    return;
  }
  state.step = 'menu';
  state.resume = undefined;
  await setState(env, chatId, state);
}

async function showConfirm(env: WorkerEnv, chatId: number | string, state: BotState): Promise<void> {
  if (!state.productId) { await clearState(env, chatId); await showMainMenu(env, chatId); return; }
  // The invoice needs a verified phone number first.
  if (!(await hasPhone(env, chatId as number))) {
    state.resume = 'confirm';
    await setState(env, chatId, state);
    await sendPhoneRequest(env, chatId, 'confirm');
    return;
  }
  let product = await getProductById(env, state.productId);
  if (!product) {
    await clearState(env, chatId);
    await sendMessage(env, chatId, bold('❌ محصول یافت نشد.'), { parse_mode: 'HTML' });
    return;
  }
  product = await refreshProduct(env, product);
  const qty = state.quantity ?? 1;
  const { total, unitPrice, cost } = computeOrderTotal(product, qty);

  // Lock the order into the DB at invoice time.
  let order = state.orderId ? await getOrder(env, state.orderId) : null;
  if (!order || order.status !== 'draft') {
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
      recipient: state.recipient ?? null,
    });
    state.orderId = order.id;
    await setState(env, chatId, state);
  }

  // Table invoice (rich message). Falls back to the plain bold invoice if the server refuses it.
  const invoice = invoiceRichHtml({
    title: `فاکتور خرید ${product.name}`,
    quantity: qty,
    buyerId: Number(chatId),
    total: order.total_price,
    recipient: order.recipient ?? buyerRecipient((await getCustomer(env, chatId as number)) ?? { telegram_id: chatId as number }),
    confirmData: `pay:${order.id}`,
    cancelData: 'cancel',
  });
  if (await sendRichMessage(env, chatId, invoice, { flow: true })) return;
  console.warn('[bot] invoice rich message rejected; sending plain invoice');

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
    parse_mode: 'HTML',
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

// ── Sections opened from the reply keyboard or inline buttons ───────────────

/** Hide the middle of a phone number, e.g. +989121***4567. */
const maskPhone = (p: string): string => (p.length > 10 ? `${p.slice(0, 6)}***${p.slice(-4)}` : p);

async function sendAccount(env: WorkerEnv, chatId: number | string, user: { id: number; username?: string; first_name?: string }): Promise<void> {
  const orders = await getOrdersByTelegram(env, user.id);
  const count = `${orders.length}${orders.length >= 20 ? '+' : ''}`;
  const c = await getCustomer(env, user.id);
  const balance = Number(c?.balance_toman ?? 0);
  const remaining = await remainingTopupToday(env, user.id);
  const phone = c?.phone ? maskPhone(c.phone) : 'ثبت نشده';
  const table = accountRichHtml({
    title: 'حساب کاربری',
    firstName: user.first_name ?? '—',
    username: user.username ?? null,
    telegramId: user.id,
    phone,
    balanceToman: balance,
    remainingTopupToman: remaining,
    orderCount: count,
  });
  const buttons = richButtonRowsHtml([[{ text: '➕ افزایش موجودی', data: 'menu:topup', style: 'success' }]]);
  if (await sendRichMessage(env, chatId, table + buttons)) return;
  console.warn('[bot] account rich message rejected; sending plain account text');
  await sendMessage(env, chatId,
    bold(`👤 حساب کاربری\nنام: ${user.first_name ?? '—'}\nنام کاربری: ${user.username ? '@' + user.username : 'ندارد'}\nشناسه تلگرام: ${user.id}\nشماره تلفن: ${phone}\n💰 موجودی کیف پول: ${fmtToman(balance)}\n➕ سقف شارژ امروز باقی‌مانده: ${fmtToman(remaining)}\n🧾 تعداد سفارش‌ها: ${count}`),
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '➕ افزایش موجودی', callback_data: 'menu:topup' }]] } });
}

// ── Wallet top-up (card to card, approved by the admin) ─────────────────────

const TOPUP_CANCEL_TEXTS = new Set(['/start', '/menu', '🏠 منوی اصلی']);
/** Fixed dashboard buttons (reply keyboard, owner's panel button included). */
const DASHBOARD_TEXTS = new Set<string>(Object.values(REPLY_LABELS));

/**
 * The card number, digits only so it reads left to right. Source: the Cloudflare
 * Secret TOPUP_CARD_NUMBER first, then the admin setting. Persian digits are converted.
 */
function cardNumberOf(env: WorkerEnv, s: { topup_card_number: string }): string {
  const raw = String(env.TOPUP_CARD_NUMBER || s.topup_card_number || '');
  return raw
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\D/g, '');
}

/** Start a top-up: check the card is configured and the daily limit is not used up. */
async function startTopup(env: WorkerEnv, chatId: number | string, user: { id: number }): Promise<void> {
  const s = await getSettings(env);
  if (!cardNumberOf(env, s)) {
    await sendMessage(env, chatId, bold('⏳ اطلاعات کارت برای شارژ هنوز تنظیم نشده است. لطفاً بعداً دوباره امتحان کنید.'), { parse_mode: 'HTML' });
    return;
  }
  const remaining = await remainingTopupToday(env, user.id);
  if (remaining <= 0) {
    await sendMessage(env, chatId,
      bold(`⛔ سقف شارژ امروز (${fmtToman(DAILY_TOPUP_LIMIT_TOMAN)}) تکمیل شده است.\nفردا بعد از ساعت 00:00 به وقت ایران دوباره امتحان کنید.`),
      { parse_mode: 'HTML' });
    return;
  }
  const c = await getCustomer(env, user.id);
  await setState(env, chatId, { step: 'topup_amount' });

  // Only amounts that fit today's limits are offered as buttons.
  const presets = TOPUP_PRESETS.filter((a) => a >= s.topup_min_toman && a <= remaining);
  const amountRows = [];
  for (let k = 0; k < presets.length; k += 2) {
    amountRows.push(presets.slice(k, k + 2).map((a) => ({
      text: `${a.toLocaleString('fa-IR-u-nu-latn')} تومان`, data: `topup:amt:${a}`, style: 'primary' as const,
    })));
  }
  const rows = [
    ...amountRows,
    [{ text: '✏️ مبلغ دلخواه', data: 'topup:custom', style: 'success' as const }],
    [{ text: '↩️ بازگشت', data: 'menu:home', style: 'danger' as const }],
  ];
  const menu = topupMenuHtml({
    balanceToman: Number(c?.balance_toman ?? 0),
    minToman: s.topup_min_toman,
    dailyCapToman: DAILY_TOPUP_LIMIT_TOMAN,
    remainingToman: remaining,
  });
  if (await sendRichMessage(env, chatId, menu + richButtonRowsHtml(rows))) return;
  console.warn('[bot] top-up menu rich message rejected; sending plain prompt');
  await sendMessage(env, chatId,
    bold(`➕ افزایش موجودی کیف پول\n▪️ حداقل مبلغ: ${fmtToman(s.topup_min_toman)}\n▪️ سقف امروز باقی‌مانده: ${fmtToman(remaining)}\n\nمبلغ شارژ را به تومان بفرستید (فقط عدد).`),
    { parse_mode: 'HTML' });
}

/**
 * Open a top-up request for an amount (typed or chosen with a button), then show
 * the card details. The minimum and the daily cap are checked here.
 */
async function requestTopup(env: WorkerEnv, chatId: number | string, user: { id: number; username?: string; first_name?: string }, amount: number): Promise<void> {
  const s = await getSettings(env);
  if (amount < s.topup_min_toman) {
    await sendMessage(env, chatId, bold(`❌ حداقل شارژ ${fmtToman(s.topup_min_toman)} است.`), { parse_mode: 'HTML' });
    return;
  }
  await upsertCustomer(env, { telegram_id: user.id, username: user.username, first_name: user.first_name });
  const req = await createTopupRequest(env, user.id, amount);
  if (!req) {
    const rem = await remainingTopupToday(env, user.id);
    await sendMessage(env, chatId, bold(`❌ مبلغ از سقف باقی‌مانده امروز (${fmtToman(rem)}) بیشتر است.`), { parse_mode: 'HTML' });
    return;
  }
  const state = await getState(env, chatId);
  state.step = 'topup_receipt';
  state.topupId = req.id;
  await setState(env, chatId, state);
  const cardNumber = cardNumberOf(env, s);
  const card = topupCardHtml({ amountToman: amount, cardNumber, holder: s.topup_card_holder || '' });
  const copyMarkup = topupCopyMarkup(amount, cardNumber);
  if (await sendRichMessage(env, chatId, card, { reply_markup: copyMarkup })) return;
  console.warn('[bot] top-up card rich message rejected; sending plain details');
  const plain = `<b>💳 مبلغ ${escHtml(fmtToman(amount))} را به کارت زیر واریز کنید:\n\nشماره کارت: <code>${escHtml(cardNumber)}</code>\nبه نام: ${escHtml(s.topup_card_holder || '—')}\n\nبعد از واریز عکس رسید را ارسال کنید</b>`;
  if (await sendHtmlWithMarkup(env, chatId, plain, copyMarkup)) return;
  await sendMessage(env, chatId, plain, { parse_mode: 'HTML' });
}

/** The customer's receipt (a photo) goes to the admin with approve / reject buttons. */
async function handleTopupReceipt(
  env: WorkerEnv,
  chatId: number | string,
  messageId: number,
  user: { id: number; username?: string; first_name?: string },
): Promise<void> {
  const state = await getState(env, chatId);
  const topup = state.topupId ? await getTopup(env, state.topupId) : null;
  state.step = 'menu';
  state.topupId = undefined;
  await setState(env, chatId, state);
  if (!topup || topup.status !== 'pending') {
    await sendMessage(env, chatId, bold('❌ درخواست شارژ معتبر نیست. دوباره از «➕ افزایش موجودی» شروع کنید.'), { parse_mode: 'HTML' });
    return;
  }
  const admin = adminTelegramId(env);
  if (admin === null) {
    await sendMessage(env, chatId, bold('⏳ ثبت رسید در حال حاضر ممکن نیست. لطفاً بعداً دوباره بفرستید.'), { parse_mode: 'HTML' });
    return;
  }
  await copyMessage(env, admin, chatId, messageId);
  const who = `${user.first_name ?? ''}${user.username ? ` (@${user.username})` : ''}`.trim() || 'بدون نام';
  await sendMessage(env, admin,
    bold(`💳 درخواست شارژ کیف پول\nکاربر: ${who}\nشناسه تلگرام: ${user.id}\nمبلغ: ${fmtToman(topup.amount_toman)}\nکد درخواست: ${topup.id}`),
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [
      [{ text: '✅ تأیید شارژ', callback_data: `wal:ok:${topup.id}` }],
      [{ text: '❌ رد درخواست', callback_data: `wal:no:${topup.id}` }],
    ] } });
  await sendMessage(env, chatId,
    bold('✅ رسید شما برای بررسی ارسال شد. بعد از تأیید، مبلغ به موجودی کیف پول شما اضافه می‌شود.'),
    { parse_mode: 'HTML' });
}

/** Admin's approve / reject for a top-up request (callback `wal:ok:<id>` or `wal:no:<id>`). */
async function handleTopupDecision(env: WorkerEnv, adminChatId: number | string, messageId: number, data: string): Promise<void> {
  const [, action = '', id = ''] = data.split(':');
  const row = await getTopup(env, id);
  const editAdmin = (text: string) => editMessageText(env, adminChatId, messageId, text, { parse_mode: 'HTML' });
  if (!row) { await editAdmin(bold('❌ درخواست یافت نشد.')); return; }
  if (action === 'ok') {
    const r = await approveTopup(env, row.id);
    if (r !== 'approved') { await editAdmin(bold('ℹ️ این درخواست قبلاً بررسی شده است.')); return; }
    const balance = await getBalanceToman(env, row.telegram_id);
    await sendMessage(env, row.telegram_id,
      bold(`✅ شارژ ${fmtToman(row.amount_toman)} تأیید شد.\nموجودی فعلی کیف پول: ${fmtToman(balance)}`), { parse_mode: 'HTML' });
    await editAdmin(bold(`✅ شارژ ${fmtToman(row.amount_toman)} تأیید شد.\nکد درخواست: ${row.id}`));
    return;
  }
  if (action === 'no') {
    const r = await rejectTopup(env, row.id);
    if (r !== 'rejected') { await editAdmin(bold('ℹ️ این درخواست قبلاً بررسی شده است.')); return; }
    await sendMessage(env, row.telegram_id,
      bold('❌ درخواست شارژ شما تأیید نشد. برای پیگیری از پشتیبانی استفاده کنید.'), { parse_mode: 'HTML' });
    await editAdmin(bold(`❌ درخواست شارژ رد شد.\nکد درخواست: ${row.id}`));
  }
}

/** Shortfall message for an order the wallet cannot cover, with a top-up button. */
async function sendShortfall(env: WorkerEnv, chatId: number | string, total: number, balance: number): Promise<void> {
  await sendMessage(env, chatId,
    bold(`⚠️ موجودی کیف پول شما برای این سفارش کافی نیست.\n\nمبلغ سفارش: ${fmtToman(total)}\nموجودی شما: ${fmtToman(balance)}\nمبلغ مورد نیاز برای شارژ: ${fmtToman(total - balance)}\n\nکیف پول را به اندازه‌ی مبلغ مورد نیاز شارژ کنید، سپس دوباره روی «✅ تأیید» همین فاکتور بزنید.`),
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '➕ افزایش موجودی', callback_data: 'menu:topup', style: 'success' }]] } });
}

/**
 * The customer confirms an invoice (callbacks `pay:` and `wpay:`). The order goes
 * to the admin only now. It is paid from the wallet: if the balance covers the
 * total, the amount is taken and the admin is notified. If not, nothing is sent
 * to the admin and the customer is told the exact amount to top up.
 */
async function confirmOrder(env: WorkerEnv, chatId: number | string, orderId: string): Promise<void> {
  const order = await getOrder(env, orderId);
  if (!order || Number(order.telegram_id) !== Number(chatId)) {
    await sendMessage(env, chatId, bold('❌ سفارش یافت نشد.'), { parse_mode: 'HTML' });
    return;
  }
  if (order.status !== 'draft') {
    await sendMessage(env, chatId, bold(`ℹ️ این سفارش قبلاً ثبت شده است.\nشماره پیگیری: ${order.order_no ?? '—'}`), { parse_mode: 'HTML' });
    return;
  }
  const total = order.total_price;
  const balance = await getBalanceToman(env, Number(chatId));
  if (balance < total) {
    await sendShortfall(env, chatId, total, balance);
    return;
  }
  // Claim first, so a double tap cannot submit or charge the order twice.
  if (!(await claimDraftOrder(env, order.id))) {
    await sendMessage(env, chatId, bold('ℹ️ این سفارش قبلاً ثبت شده است.'), { parse_mode: 'HTML' });
    return;
  }
  if (!(await debitIfEnough(env, Number(chatId), total))) {
    await releaseDraftOrder(env, order.id);
    await sendShortfall(env, chatId, total, await getBalanceToman(env, Number(chatId)));
    return;
  }
  await clearState(env, chatId);
  const fresh = (await getOrder(env, order.id)) ?? order;
  await sendMessage(env, chatId,
    bold(`✅ سفارش ثبت شد\n${fresh.product_name ?? 'محصول'} — تعداد: ${fresh.quantity}\nمبلغ: ${fmtToman(fresh.total_price)} (از موجودی کیف پول کسر شد)\nشماره پیگیری: ${fresh.order_no}\n\nسفارش به مدیر ارسال شد و پس از تحویل به شما اطلاع داده می‌شود.`),
    { parse_mode: 'HTML' });
  const admin = adminTelegramId(env);
  if (admin !== null) {
    await sendMessage(env, admin, `🆕 سفارش جدید ثبت شد (پرداخت از کیف پول)\n\n${await orderText(env, fresh)}`,
      { parse_mode: 'HTML', reply_markup: orderKeyboard(fresh) });
  }
}

async function sendOrders(env: WorkerEnv, chatId: number | string, telegramId: number): Promise<void> {
  const orders = await getOrdersByTelegram(env, telegramId);
  if (orders.length === 0) {
    await sendMessage(env, chatId, bold('🧾 شما هنوز سفارشی ثبت نکرده‌اید.'), { parse_mode: 'HTML' });
    return;
  }
  const text = orders.map((o) => bold(
    `▪️ ${o.product_name ?? ''}\nوضعیت: ${orderStatusText(o)}\nمبلغ: ${fmtToman(o.total_price)}\nشماره پیگیری: ${o.order_no ?? '—'}`,
  )).join('\n\n');
  await sendMessage(env, chatId, `${bold('🧾 سفارش‌های من')}\n\n${text}`, { parse_mode: 'HTML' });
}

/** Inline button that opens an external Telegram chat. */
function linkKeyboard(text: string, url: string): unknown {
  return { inline_keyboard: [[{ text, url }]] };
}

async function sendSupport(env: WorkerEnv, chatId: number | string): Promise<void> {
  await sendMessage(env, chatId,
    bold('📞 پشتیبانی\nبرای کمک، روی دکمهٔ زیر بزنید و پیام بدهید. ما در کوتاه‌ترین زمان پاسخ می‌دهیم.'),
    { parse_mode: 'HTML', reply_markup: linkKeyboard('📞 گفتگو با پشتیبانی', SUPPORT_URL) });
}

async function sendRules(env: WorkerEnv, chatId: number | string): Promise<void> {
  await sendMessage(env, chatId,
    bold('📜 قوانین و راهنما\n▪️ قیمت‌ها توسط مدیریت فروشگاه تعیین می‌شود.\n▪️ مبلغ سفارش هنگام ثبت نهایی ذخیره می‌شود.\n▪️ پس از پرداخت و تأیید، سفارش در کوتاه‌ترین زمان تحویل داده می‌شود.\n▪️ در صورت هرگونه پرسش، از پشتیبانی استفاده کنید.'),
    { parse_mode: 'HTML' });
}

async function sendTrust(env: WorkerEnv, chatId: number | string): Promise<void> {
  await sendMessage(env, chatId,
    bold('❓ چطوری می‌توانم به شما اعتماد کنم؟\n▪️ قیمت‌ها توسط مدیریت تعیین می‌شود و در لحظهٔ ثبت سفارش قفل می‌شود.\n▪️ هر سفارش شمارهٔ مشخص دارد و وضعیتش در «پیگیری سفارش» دیده می‌شود.\n▪️ برای گفتگو مستقیم، روی دکمهٔ زیر بزنید.'),
    { parse_mode: 'HTML', reply_markup: linkKeyboard('💬 گفتگو', TRUST_URL) });
}

const REPLY_ACTIONS: Record<string, string> = {
  [REPLY_LABELS.buy]: 'buy',
  [REPLY_LABELS.topup]: 'topup',
  [REPLY_LABELS.account]: 'account',
  [REPLY_LABELS.support]: 'support',
  [REPLY_LABELS.orders]: 'orders',
  [REPLY_LABELS.trust]: 'trust',
};

async function handleText(env: WorkerEnv, chatId: number | string, text: string, user: { id: number; username?: string; first_name?: string }): Promise<void> {
  const state = await getState(env, chatId);

  // /start, /menu and "home": one welcome message with the reply keyboard.
  if (text === '/start' || text === '/menu' || text === '🏠 منوی اصلی') {
    await clearState(env, chatId);
    await sendWelcome(env, chatId, user.first_name, isAdminTelegram(env, user.id));
    return;
  }

  // Reply-keyboard buttons. They always win over any half-finished order step.
  const action = REPLY_ACTIONS[text];
  if (action) {
    await clearState(env, chatId);
    switch (action) {
      case 'buy': await showMainMenu(env, chatId); return;
      case 'account': await sendAccount(env, chatId, user); return;
      case 'orders': await sendOrders(env, chatId, user.id); return;
      case 'support': await sendSupport(env, chatId); return;
      case 'trust': await sendTrust(env, chatId); return;
      case 'topup': await startTopup(env, chatId, user); return;
      default: return;
    }
  }

  // Top-up amount, typed in toman.
  if (state.step === 'topup_amount') {
    const amount = parseAmount(text);
    if (amount === null) {
      await sendMessage(env, chatId, bold('❌ مبلغ نامعتبر است. فقط عدد به تومان بفرستید.'), { parse_mode: 'HTML' });
      return;
    }
    await requestTopup(env, chatId, user, amount);
    return;
  }

  // Only the request button can provide the phone; typed numbers are refused.
  if (state.step === 'phone') {
    await sendMessage(env, chatId, bold(`❌ برای ادامه، فقط با دکمه «${PHONE_BUTTON}» شماره خودتان را بفرستید.`), { parse_mode: 'HTML' });
    return;
  }

  if (state.step === 'details') {
    const qty = Number(text.replace(/[^\d.]/g, ''));
    if (!qty || qty <= 0) {
      await sendMessage(env, chatId, bold('❌ مقدار نامعتبر. عدد معتبر وارد کنید.'), { parse_mode: 'HTML' });
      return;
    }
    state.quantity = qty;
    if (state.productId) {
      const product = await getProductById(env, state.productId);
      if (product && needsRecipient(product)) {
        state.step = 'recipient';
        await setState(env, chatId, state);
        await sendMessage(env, chatId,
          bold(`✅ تعداد ثبت شد: ${qty}\n\n📨 برای تحویل، نام کاربری تلگرام (با @) را وارد کنید.`),
          { parse_mode: 'HTML' });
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
      await sendMessage(env, chatId, bold('❌ نام کاربری نامعتبر است. به صورت @username وارد کنید.'), { parse_mode: 'HTML' });
      return;
    }
    state.recipient = u.startsWith('@') ? u : `@${u}`;
    state.step = 'confirm';
    await setState(env, chatId, state);
    await showConfirm(env, chatId, state);
    return;
  }

  // Stars: a typed amount (above 50) is a custom quantity.
  if (state.categoryId === 'cat_stars' && state.step === 'products') {
    const amount = parseAmount(text);
    if (amount !== null) {
      if (amount < 50) {
        await sendMessage(env, chatId, bold('❌ حداقل سفارش 50 استارز است.'), { parse_mode: 'HTML' });
        return;
      }
      await sendStarsRecipient(env, chatId, amount);
      return;
    }
  }

  // Stars: the receiver's username, typed without @.
  if (state.step === 'stars_recipient') {
    const t = text.trim();
    if (t.startsWith('@')) {
      await sendMessage(env, chatId, bold('❌ یوزرنیم را بدون علامت @ ارسال کنید.'), { parse_mode: 'HTML' });
      return;
    }
    if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(t)) {
      await sendMessage(env, chatId, bold('❌ یوزرنیم نامعتبر است. فقط حروف انگلیسی، عدد و _ (بین 5 تا 32 کاراکتر).'), { parse_mode: 'HTML' });
      return;
    }
    state.recipient = `@${t}`;
    state.step = 'confirm';
    await setState(env, chatId, state);
    await sendMessage(env, chatId, bold(`✅ دریافت‌کننده ثبت شد: ${state.recipient}`), { parse_mode: 'HTML', flow: true });
    await showStarsInvoice(env, chatId, state);
    return;
  }

  // default: show the welcome and keyboard again
  await sendWelcome(env, chatId, user.first_name, isAdminTelegram(env, user.id));
}

async function handleCallback(
  env: WorkerEnv,
  chatId: number | string,
  data: string,
  cbId: string,
  user: { id: number; username?: string; first_name?: string },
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

  if (data.startsWith('stars:qty:')) {
    const qty = Number(data.slice('stars:qty:'.length));
    if (!STARS_QUANTITIES.some((q) => q.value === qty)) {
      await sendMessage(env, chatId, bold('❌ این تعداد معتبر نیست.'), { parse_mode: 'HTML' });
      return;
    }
    await sendStarsRecipient(env, chatId, qty);
    return;
  }

  if (data === 'stars:recipient:self') {
    const state = await getState(env, chatId);
    if (state.step !== 'stars_recipient' || !state.quantity) {
      await sendMessage(env, chatId, bold('❌ ابتدا تعداد استارز را انتخاب کنید.'), { parse_mode: 'HTML' });
      return;
    }
    state.step = 'confirm';
    state.recipient = buyerRecipient({ telegram_id: user.id, username: user.username, first_name: user.first_name });
    await setState(env, chatId, state);
    await sendMessage(env, chatId, bold('✅ دریافت‌کننده: حساب خودتان ثبت شد.'), { parse_mode: 'HTML', flow: true });
    await showStarsInvoice(env, chatId, state);
    return;
  }

  if (data.startsWith('prod:')) {
    const productId = data.slice(5);
    const product = await getProductById(env, productId);
    if (!product || !product.is_active) {
      await sendMessage(env, chatId, bold('❌ محصول نامعتبر یا غیرفعال است.'), { parse_mode: 'HTML' });
      return;
    }
    const state = await getState(env, chatId);
    state.step = 'details';
    state.productId = productId;
    state.orderId = undefined;
    state.quantity = undefined;
    state.recipient = undefined;
    const parts = [bold(product.name)];
    if (product.description) parts.push(bold(product.description));
    if (isPremium(product)) {
      // One subscription: skip the quantity question and ask for the recipient.
      state.quantity = 1;
      state.step = 'recipient';
      await setState(env, chatId, state);
      parts.push(bold('📨 برای تحویل، نام کاربری تلگرام (با @) را وارد کنید.'));
      await sendMessage(env, chatId, parts.join('\n\n'),
        { parse_mode: 'HTML', reply_markup: bottomMenuKeyboard(), flow: true });
      return;
    }
    await setState(env, chatId, state);
    const needsRecip = needsRecipient(product);
    parts.push(bold(`🔢 تعداد را وارد کنید${needsRecip ? ' (سپس نام کاربری تحویل)' : ''}.`));
    await sendMessage(env, chatId, parts.join('\n\n'),
      { parse_mode: 'HTML', reply_markup: bottomMenuKeyboard(), flow: true });
    return;
  }

  if (data.startsWith('wpay:')) {
    await confirmOrder(env, chatId, data.slice(5));
    return;
  }

  if (data === 'menu:topup') {
    await startTopup(env, chatId, user);
    return;
  }

  // A ready-made top-up amount, chosen with a button.
  if (data.startsWith('topup:amt:')) {
    const amount = Number(data.slice('topup:amt:'.length));
    if (!Number.isSafeInteger(amount) || amount <= 0) return;
    await requestTopup(env, chatId, user, amount);
    return;
  }

  // «مبلغ دلخواه»: the next message is the typed amount.
  if (data === 'topup:custom') {
    const s = await getSettings(env);
    await setState(env, chatId, { step: 'topup_amount' });
    await sendMessage(env, chatId,
      bold(`✏️ مبلغ شارژ را به تومان بفرستید (فقط عدد).\n▪️ حداقل مبلغ: ${fmtToman(s.topup_min_toman)}`),
      { parse_mode: 'HTML' });
    return;
  }

  if (data.startsWith('pay:')) {
    await confirmOrder(env, chatId, data.slice(4));
    return;
  }

  if (data === 'cancel') {
    await clearState(env, chatId);
    await sendMessage(env, chatId, bold('⛔ رد شد. به منوی اصلی بازگشتید.'), { parse_mode: 'HTML' });
    return;
  }

  if (data === 'menu:orders') {
    await clearState(env, chatId);
    await sendOrders(env, chatId, chatId as number);
    return;
  }

  if (data === 'menu:support') { await sendSupport(env, chatId); return; }
  if (data === 'menu:rules') { await sendRules(env, chatId); return; }

  if (data === 'menu:home') {
    await clearState(env, chatId);
    await showMainMenu(env, chatId);
    return;
  }

  // Back from the category menu to the persistent home keyboard.
  if (data === 'menu:welcome') {
    await clearState(env, chatId);
    await sendWelcome(env, chatId, user.first_name, isAdminTelegram(env, user.id));
    return;
  }
}

/**
 * Mandatory channel. Returns true when the update was answered here because the
 * customer has not joined the required channel yet. The owner and the owner's
 * panel callbacks are never gated.
 */
async function applyChannelGate(env: WorkerEnv, update: TelegramUpdate): Promise<boolean> {
  const cb = update.callback_query;
  const from = update.message?.from ?? cb?.from;
  const chatId = update.message?.chat.id ?? cb?.message?.chat?.id ?? cb?.from?.id;
  if (!from || chatId === undefined) return false;
  if (isAdminTelegram(env, from.id)) return false;
  if (cb?.data && (cb.data.startsWith('adm:') || cb.data.startsWith('wal:'))) return false;

  const gate = await gateFor(env, from.id);
  if (cb?.data === GATE_CHECK_DATA) {
    if (gate) {
      await answerCallbackQuery(env, cb.id, 'هنوز عضو کانال نشده‌اید.');
    } else {
      await answerCallbackQuery(env, cb.id, 'عضویت شما تأیید شد.');
      await sendWelcome(env, chatId, from.first_name, false);
    }
    return true;
  }
  if (!gate) return false;
  if (cb) await answerCallbackQuery(env, cb.id, '');
  await sendMessage(env, chatId, gate.text, { parse_mode: 'HTML', reply_markup: gate.kb });
  return true;
}

/** Entry point used by the webhook. Returns the HTTP status to acknowledge. */
export async function handleBotUpdate(env: WorkerEnv, update: TelegramUpdate): Promise<{ status: number; handled: boolean }> {
  try {
    if (update.chat_member) {
      await recordChannelEvent(env, update.chat_member);
      return { status: 200, handled: true };
    }
    if (await applyChannelGate(env, update)) return { status: 200, handled: true };

    // message
    const msg = update.message;
    if (msg && msg.contact && typeof msg.chat.id === 'number') {
      await handleContact(env, msg.chat.id, msg.from, msg.contact);
      return { status: 200, handled: true };
    }
    // Receipt during a top-up: only a photo is accepted. Menu buttons and commands still work.
    if (msg && typeof msg.chat.id === 'number') {
      const st = await getState(env, msg.chat.id);
      const isDashboard = !!msg.text && (DASHBOARD_TEXTS.has(msg.text.trim()) || TOPUP_CANCEL_TEXTS.has(msg.text));
      const isCommand = !!msg.text && msg.text.trim().startsWith('/');
      if (st.step === 'topup_receipt' && isDashboard) {
        // A dashboard button ends the receipt step and is handled below as usual.
        st.step = 'menu';
        st.topupId = undefined;
        await setState(env, msg.chat.id, st);
      }
      if (st.step === 'topup_receipt' && !isCommand) {
        if (Array.isArray(msg.photo) && msg.photo.length > 0) {
          await handleTopupReceipt(env, msg.chat.id, msg.message_id, msg.from);
        } else {
          // Only a photo of the receipt is accepted; anything else is refused and the step stays open.
          await sendMessage(env, msg.chat.id,
            bold('❌ فقط عکس رسید واریز قابل قبول است. لطفاً عکس رسید را بفرستید یا از منو یکی از گزینه‌ها را انتخاب کنید.'),
            { parse_mode: 'HTML' });
        }
        return { status: 200, handled: true };
      }
    }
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
        if (msg.text.trim() === REPLY_LABELS.adminPanel) {
          await cancelAdminInput(env, chatId);
          await showAdminPanel(env, chatId);
          return { status: 200, handled: true };
        }
        // Owner is typing a value for a pending panel action (price, stock...).
        if (await handleAdminInput(env, chatId, msg.text)) {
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
          await answerCallbackQuery(env, cb.id, '');
          const messageId = cb.message?.message_id ?? 0;
          const handled = await handleAdminPanelCallback(env, chatId, messageId, cb.data);
          if (!handled) await handleAdminCallback(env, chatId, messageId, cb.data, cb.id);
        } else {
          // Not the owner: acknowledge and reveal nothing.
          await answerCallbackQuery(env, cb.id, '');
        }
        return { status: 200, handled: true };
      }
      // Top-up approve / reject: owner only.
      if (cb.data.startsWith('wal:')) {
        await answerCallbackQuery(env, cb.id, '');
        if (isAdminTelegram(env, cb.from?.id)) {
          await handleTopupDecision(env, chatId, cb.message?.message_id ?? 0, cb.data);
        }
        return { status: 200, handled: true };
      }
      await handleCallback(env, chatId, cb.data, cb.id, { id: cb.from.id, username: cb.from.username, first_name: cb.from.first_name });
      return { status: 200, handled: true };
    }
    return { status: 200, handled: false };
  } catch (err) {
    console.error('[bot] update error', err);
    return { status: 500, handled: false };
  }
}

export { genId, notifyOrderStatus };

interface TelegramUpdate {
  /** Join / leave of a channel where the bot is admin. Recorded silently, never answered. */
  chat_member?: ChatMemberUpdate;
  message?: {
    message_id: number;
    chat: { id: number };
    from: { id: number; username?: string; first_name?: string };
    text?: string;
    contact?: { phone_number: string; user_id?: number; first_name?: string };
    photo?: { file_id: string; width: number; height: number }[];
  };
  callback_query?: {
    id: string;
    data?: string;
    from: { id: number; username?: string; first_name?: string };
    message?: { message_id: number; chat: { id: number } };
  };
}

// keep updateOrderStatus referenced for fulfillment flow
void updateOrderStatus;
