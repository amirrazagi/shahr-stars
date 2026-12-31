/**
 * Admin panel REST API.
 *
 * All routes are under /api/admin/* and require authentication.
 * Routes return { ok, data } or { ok, error }.
 */
import type { WorkerEnv } from '../types.js';
import { HttpError, ok, fail, readJson } from '../lib/http.js';
import { toNum, isNonEmptyString, isProfitMethod, isCostSource, normalizeUsername, toDecimal } from '../lib/validation.js';
import { requireAuth, login, logout, extractToken } from './auth.js';
import { logAdmin, listAdminLogs } from '../db/queries.js';
import {
  listCategories, getCategory, createCategory, updateCategory, deleteCategory,
  listProducts, getProduct, createProduct, updateProduct, deleteProduct, setProductActive, adjustStock,
  listOrders, getOrder, updateOrderStatus, pendingOrderCount, listCustomers,
} from '../db/queries.js';
import { getSettings, setSetting } from '../config.js';
import {
  getCurrentGramRate, fetchGramRate, storeGramRate, setGramRateManual,
} from '../pricing/gram.js';
import {
  syncFragmentPrices, setFragmentPriceManual, setFragmentAutoFetch, listFragmentPrices,
  fragmentHistory, FRAGMENT_PRODUCTS,
} from '../pricing/fragment.js';
import { getEffectiveGramCost, computeProductPricing } from '../pricing/engine.js';
import {
  recordTransaction, getAccountingSummary, listTransactions, exportTransactionsCsv, exportOrdersCsv, addGramLot,
} from '../pricing/accounting.js';
import { first } from '../db/d1.js';
import { notifyOrderStatus } from '../bot/bot.js';

const now = () => Math.floor(Date.now() / 1000);

export async function handleAdminApi(env: WorkerEnv, req: Request, url: URL): Promise<Response> {
  try {
    const path = url.pathname;
    const method = req.method;

    // ── Auth (no auth required) ──────────────────────────────────────────────
    if (path === '/api/admin/login' && method === 'POST') {
      const body = await readJson<{ password?: string }>(req);
      const token = await login(env, body.password ?? '');
      const resp = ok({ token });
      resp.headers.set('set-cookie', `admin_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`);
      return resp;
    }
    if (path === '/api/admin/logout' && method === 'POST') {
      const token = extractToken(req);
      if (token) await logout(env, token);
      return ok({ done: true });
    }

    // All remaining routes require auth.
    await requireAuth(env, req);

    // ── Dashboard ────────────────────────────────────────────────────────────
    if (path === '/api/admin/dashboard' && method === 'GET') {
      return ok(await buildDashboard(env));
    }

    // ── Settings ─────────────────────────────────────────────────────────────
    if (path === '/api/admin/settings' && method === 'GET') {
      return ok(await getSettings(env));
    }
    if (path === '/api/admin/settings' && method === 'PUT') {
      const body = await readJson<Record<string, string | number>>(req);
      for (const [k, v] of Object.entries(body)) {
        const val = typeof v === 'number' ? String(v) : String(v);
        await setSetting(env, k, val);
      }
      await logAdmin(env, 'admin', 'تغییر تنظیمات', JSON.stringify(body));
      return ok(await getSettings(env));
    }

    // ── Categories ────────────────────────────────────────────────────────────
    if (path === '/api/admin/categories' && method === 'GET') {
      return ok(await listCategories(env));
    }
    if (path === '/api/admin/categories' && method === 'POST') {
      const body = await readJson<{ id?: string; name: string; icon?: string; sort_order?: number; description?: string }>(req);
      if (!isNonEmptyString(body.name)) throw new HttpError('نام دسته‌بندی الزامی است', 400);
      const c = await createCategory(env, {
        id: body.id, name: body.name, icon: body.icon ?? null, sort_order: body.sort_order ?? 0,
        description: body.description ?? null, is_active: 1,
      });
      await logAdmin(env, 'admin', 'افزودن دسته‌بندی', body.name);
      return ok(c);
    }
    const catMatch = path.match(/^\/api\/admin\/categories\/([^/]+)$/);
    if (catMatch) {
      const id = catMatch[1];
      if (method === 'PUT') {
        const body = await readJson<Record<string, unknown>>(req);
        const patch: Record<string, unknown> = {};
        if (body.name !== undefined) patch.name = body.name;
        if (body.icon !== undefined) patch.icon = body.icon;
        if (body.sort_order !== undefined) patch.sort_order = body.sort_order;
        if (body.description !== undefined) patch.description = body.description;
        if (body.is_active !== undefined) patch.is_active = body.is_active ? 1 : 0;
        await updateCategory(env, id, patch);
        await logAdmin(env, 'admin', 'ویرایش دسته‌بندی', id);
        return ok(await getCategory(env, id));
      }
      if (method === 'DELETE') {
        await deleteCategory(env, id);
        await logAdmin(env, 'admin', 'حذف دسته‌بندی', id);
        return ok({ deleted: id });
      }
    }

    // ── Products ─────────────────────────────────────────────────────────────
    if (path === '/api/admin/products' && method === 'GET') {
      const categoryId = url.searchParams.get('category_id') ?? undefined;
      const products = await listProducts(env, { categoryId, activeOnly: false });
      const cats = await listCategories(env);
      const catName = new Map(cats.map((c) => [c.id, c.name]));
      const withPricing = await Promise.all(products.map((p) => computeProductPricing(env, p).then((pr) => ({
        ...p, sale_price_computed: pr.sale_price, category_name: catName.get(p.category_id) ?? '',
      }))));
      return ok(withPricing);
    }
    if (path === '/api/admin/products' && method === 'POST') {
      const body = await readJson<Record<string, unknown>>(req);
      if (!isNonEmptyString(body.name)) throw new HttpError('نام محصول الزامی است', 400);
      if (!isNonEmptyString(body.category_id)) throw new HttpError('دسته‌بندی الزامی است', 400);
      if (!isProfitMethod(body.profit_method)) throw new HttpError('روش سود نامعتبر', 400);
      if (!isCostSource(body.cost_source)) throw new HttpError('منبع قیمت نامعتبر', 400);
      const prod = await createProduct(env, {
        name: body.name, category_id: body.category_id,
        description: (body.description as string) ?? null,
        image_url: (body.image_url as string) ?? null,
        cost_gram: body.cost_gram !== undefined ? toDecimal(body.cost_gram, 'cost_gram') : null,
        cost_toman: body.cost_toman !== undefined ? toDecimal(body.cost_toman, 'cost_toman') : null,
        cost_source: body.cost_source,
        gram_amount: body.gram_amount !== undefined ? toDecimal(body.gram_amount, 'gram_amount') : 0,
        profit_method: body.profit_method,
        profit_value: toNum(body.profit_value, 'profit_value', { min: 0 }),
        tiered_config: (body.tiered_config as string) ?? null,
        round_to: body.round_to !== undefined ? toNum(body.round_to, 'round_to', { min: 0 }) : 1000,
        sale_price: body.sale_price !== undefined ? toDecimal(body.sale_price, 'sale_price') : null,
        stock: body.stock !== undefined ? toDecimal(body.stock, 'stock', { min: 0 }) : 0,
        is_active: body.is_active === undefined ? true : !!body.is_active,
        sort_order: body.sort_order !== undefined ? toNum(body.sort_order, 'sort_order') : 0,
      });
      await logAdmin(env, 'admin', 'افزودن محصول', prod.name);
      return ok(prod);
    }
    const prodMatch = path.match(/^\/api\/admin\/products\/([^/]+)$/);
    if (prodMatch) {
      const id = prodMatch[1];
      const product = await getProduct(env, id);
      if (!product) return fail('محصول یافت نشد', 'not_found', 404);
      if (method === 'GET') return ok(product);
      if (method === 'PUT') {
        const body = await readJson<Record<string, unknown>>(req);
        const patch: Record<string, unknown> = {};
        for (const k of ['name', 'description', 'image_url', 'tiered_config'] as const) {
          if (body[k] !== undefined) patch[k] = body[k] as string;
        }
        if (body.category_id !== undefined) patch.category_id = body.category_id;
        if (body.cost_gram !== undefined) patch.cost_gram = toDecimal(body.cost_gram, 'cost_gram');
        if (body.cost_toman !== undefined) patch.cost_toman = toDecimal(body.cost_toman, 'cost_toman');
        if (body.cost_source !== undefined) {
          if (!isCostSource(body.cost_source)) throw new HttpError('منبع قیمت نامعتبر', 400);
          patch.cost_source = body.cost_source;
        }
        if (body.gram_amount !== undefined) patch.gram_amount = toDecimal(body.gram_amount, 'gram_amount');
        if (body.profit_method !== undefined) {
          if (!isProfitMethod(body.profit_method)) throw new HttpError('روش سود نامعتبر', 400);
          patch.profit_method = body.profit_method;
        }
        if (body.profit_value !== undefined) patch.profit_value = toNum(body.profit_value, 'profit_value', { min: 0 });
        if (body.round_to !== undefined) patch.round_to = toNum(body.round_to, 'round_to', { min: 0 });
        if (body.sale_price !== undefined) patch.sale_price = toDecimal(body.sale_price, 'sale_price');
        if (body.stock !== undefined) patch.stock = toDecimal(body.stock, 'stock', { min: 0 });
        if (body.sort_order !== undefined) patch.sort_order = toNum(body.sort_order, 'sort_order');
        if (body.is_active !== undefined) patch.is_active = body.is_active ? 1 : 0;
        await updateProduct(env, id, patch);
        await logAdmin(env, 'admin', 'ویرایش محصول', product.name);
        return ok(await getProduct(env, id));
      }
      if (method === 'DELETE') {
        await deleteProduct(env, id);
        await logAdmin(env, 'admin', 'حذف محصول', product.name);
        return ok({ deleted: id });
      }
    }
    const stockMatch = path.match(/^\/api\/admin\/products\/([^/]+)\/stock$/);
    if (stockMatch && method === 'POST') {
      const body = await readJson<{ delta?: number; set?: number }>(req);
      if (body.set !== undefined) {
        const p = await getProduct(env, stockMatch[1]);
        await adjustStock(env, stockMatch[1], (body.set ?? 0) - (p?.stock ?? 0));
      } else if (body.delta !== undefined) {
        await adjustStock(env, stockMatch[1], toNum(body.delta, 'delta'));
      }
      await logAdmin(env, 'admin', 'تغییر موجودی', stockMatch[1]);
      return ok(await getProduct(env, stockMatch[1]));
    }
    const recomputeMatch = path.match(/^\/api\/admin\/products\/([^/]+)\/recompute$/);
    if (recomputeMatch && method === 'POST') {
      const p = await getProduct(env, recomputeMatch[1]);
      if (!p) return fail('محصول یافت نشد', 'not_found', 404);
      const pricing = await computeProductPricing(env, p);
      await updateProduct(env, p.id, { cost_toman: pricing.cost_toman, sale_price: pricing.sale_price });
      await logAdmin(env, 'admin', 'بازمحاسبه قیمت', p.name);
      return ok(pricing);
    }
    const activeMatch = path.match(/^\/api\/admin\/products\/([^/]+)\/active$/);
    if (activeMatch && method === 'POST') {
      const body = await readJson<{ active?: boolean }>(req);
      await setProductActive(env, activeMatch[1], !!body.active);
      await logAdmin(env, 'admin', body.active ? 'فعال‌سازی محصول' : 'غیرفعال‌سازی محصول', activeMatch[1]);
      return ok({ active: !!body.active });
    }

    // ── Pricing: GRAM ─────────────────────────────────────────────────────────
    if (path === '/api/admin/pricing' && method === 'GET') {
      const gram = await getEffectiveGramCost(env);
      const current = await getCurrentGramRate(env);
      const frag = await listFragmentPrices(env);
      return ok({ gram, current, fragment: frag });
    }
    if (path === '/api/admin/pricing/gram' && method === 'POST') {
      const body = await readJson<{ price?: number }>(req);
      const price = toNum(body.price, 'price', { min: 0 });
      const result = await setGramRateManual(env, price);
      await logAdmin(env, 'admin', 'تنظیم دستی نرخ گرام', String(price));
      return ok(result);
    }
    if (path === '/api/admin/pricing/gram/refresh' && method === 'POST') {
      const fetched = await fetchGramRate(env);
      const stored = await storeGramRate(env, fetched);
      await logAdmin(env, 'admin', 'به‌روزرسانی نرخ گرام', fetched.source);
      return ok(stored);
    }
    if (path === '/api/admin/pricing/gram/history' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit') ?? 50);
      return ok(await env.DB.prepare(
        `SELECT * FROM gram_rate_history ORDER BY created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}`,
      ).all());
    }

    // ── Pricing: Fragment ────────────────────────────────────────────────────
    if (path === '/api/admin/pricing/fragment' && method === 'GET') {
      return ok(await listFragmentPrices(env));
    }
    if (path === '/api/admin/pricing/fragment' && method === 'POST') {
      const body = await readJson<{ product_key?: string; cost_gram?: number; auto_fetch?: boolean }>(req);
      if (!isNonEmptyString(body.product_key)) throw new HttpError(' کلید محصول الزامی است', 400);
      const result = await syncFragmentPrices(env);
      if (body.auto_fetch !== undefined) await setFragmentAutoFetch(env, body.product_key, body.auto_fetch);
      await logAdmin(env, 'admin', 'به‌روزرسانی قیمت Fragment', body.product_key);
      return ok(result);
    }
    const fragKeyMatch = path.match(/^\/api\/admin\/pricing\/fragment\/([^/]+)$/);
    if (fragKeyMatch) {
      const key = fragKeyMatch[1];
      if (method === 'PUT') {
        const body = await readJson<{ cost_gram?: number; auto_fetch?: boolean; meta?: unknown }>(req);
        if (body.cost_gram !== undefined) {
          const price = await setFragmentPriceManual(env, key, toDecimal(body.cost_gram, 'cost_gram'), body.meta);
          await logAdmin(env, 'admin', 'تنظیم دستی قیمت Fragment', key);
          return ok(price);
        }
        if (body.auto_fetch !== undefined) {
          await setFragmentAutoFetch(env, key, body.auto_fetch);
          return ok({ auto_fetch: body.auto_fetch });
        }
      }
      if (method === 'GET' && url.searchParams.get('history')) {
        return ok(await fragmentHistory(env, key, 50));
      }
    }

    // ── Orders ────────────────────────────────────────────────────────────────
    if (path === '/api/admin/orders' && method === 'GET') {
      const status = url.searchParams.get('status') ?? undefined;
      const payment = url.searchParams.get('payment') ?? undefined;
      const telegram = url.searchParams.get('telegram_id');
      const orders = await listOrders(env, {
        status, payment_status: payment,
        telegram_id: telegram ? Number(telegram) : undefined,
        limit: Number(url.searchParams.get('limit') ?? 100),
      });
      return ok(orders);
    }
    const orderMatch = path.match(/^\/api\/admin\/orders\/([^/]+)$/);
    if (orderMatch) {
      const order = await getOrder(env, orderMatch[1]);
      if (!order) return fail('سفارش یافت نشد', 'not_found', 404);
      if (method === 'GET') return ok(order);
      if (method === 'PUT') {
        const body = await readJson<Record<string, unknown>>(req);
        const patch: Record<string, unknown> = {};
        if (body.status) patch.status = body.status;
        if (body.payment_status) patch.payment_status = body.payment_status;
        if (body.delivery_status) patch.delivery_status = body.delivery_status;
        if (body.tracking_code !== undefined) patch.tracking_code = body.tracking_code as string;
        if (body.notes !== undefined) patch.notes = body.notes as string;
        if (body.recipient !== undefined) patch.recipient = body.recipient as string;
        if (body.gram_received !== undefined) patch.gram_received = toDecimal(body.gram_received, 'gram_received');
        await updateOrderStatus(env, order.id, patch);

        // Record accounting transactions + notify user on payment/fulfilment.
        if (patch.payment_status === 'paid' && order.payment_status !== 'paid') {
          await recordTransaction(env, {
            type: 'sale', order_id: order.id, customer_id: order.customer_id ?? undefined,
            amount_toman: order.total_price, cost_toman: order.cost_toman,
            profit_toman: order.total_price - order.cost_toman,
            description: `فروش: ${order.product_name}`,
          });
          await notifyOrderStatus(env, { ...order, payment_status: 'paid', status: 'paid' },
            '🟢 پرداخت تایید شد. سفارش در حال تحویل است.');
        }
        if (patch.status === 'delivered' && order.status !== 'delivered') {
          await notifyOrderStatus(env, { ...order, status: 'delivered', delivery_status: 'delivered' },
            '✅ سفارش تحویل داده شد.');
        }
        if (patch.status === 'rejected') {
          await notifyOrderStatus(env, { ...order, status: 'rejected' }, '❌ سفارش رد شد.');
        }
        await logAdmin(env, 'admin', 'تغییر وضعیت سفارش', order.id);
        return ok(await getOrder(env, order.id));
      }
    }

    // ── Gram purchase (accounting lot) ────────────────────────────────────────
    if (path === '/api/admin/gram/purchase' && method === 'POST') {
      const body = await readJson<{ purchased_amount?: number; cost_toman?: number; gram_price?: number }>(req);
      const purchased = toDecimal(body.purchased_amount, 'purchased_amount', { min: 0 });
      const cost = toNum(body.cost_toman, 'cost_toman', { min: 0 });
      const gp = toNum(body.gram_price, 'gram_price', { min: 0 });
      const lotId = await addGramLot(env, { purchasedAmount: purchased, costToman: cost, gramPrice: gp });
      await logAdmin(env, 'admin', 'ثبت خرید گرام', `${purchased} گرام`);
      return ok({ lot_id: lotId });
    }

    // ── Accounting ───────────────────────────────────────────────────────────
    if (path === '/api/admin/accounting' && method === 'GET') {
      const days = Number(url.searchParams.get('days') ?? 90);
      return ok(await getAccountingSummary(env, days));
    }
    if (path === '/api/admin/transactions' && method === 'GET') {
      const type = url.searchParams.get('type') ?? undefined;
      const orderId = url.searchParams.get('order_id') ?? undefined;
      return ok(await listTransactions(env, { type, order_id: orderId, limit: Number(url.searchParams.get('limit') ?? 200) }));
    }
    if (path === '/api/admin/export' && method === 'GET') {
      const type = url.searchParams.get('type') ?? 'transactions';
      const csv = type === 'orders' ? await exportOrdersCsv(env) : await exportTransactionsCsv(env);
      return new Response('﻿' + csv, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${type}.csv"`,
        },
      });
    }

    // ── Customers ────────────────────────────────────────────────────────────
    if (path === '/api/admin/customers' && method === 'GET') {
      return ok(await listCustomers(env, 200));
    }

    // ── Admin logs ────────────────────────────────────────────────────────────
    if (path === '/api/admin/logs' && method === 'GET') {
      return ok(await listAdminLogs(env, 100));
    }

    // ── Fragment catalog (known keys) ────────────────────────────────────────
    if (path === '/api/admin/fragment/catalog' && method === 'GET') {
      return ok(FRAGMENT_PRODUCTS);
    }

    return fail('เส้นทาง یافت نشد', 'not_found', 404);
  } catch (err) {
    if (err instanceof HttpError) {
      return fail(err.message, 'http_error', err.status);
    }
    console.error('[admin] error', err);
    return fail('خطای سرور', 'server_error', 500);
  }
}

async function buildDashboard(env: WorkerEnv): Promise<unknown> {
  const settings = await getSettings(env);
  const gram = await getEffectiveGramCost(env);
  const current = await getCurrentGramRate(env);
  const summary = await getAccountingSummary(env, 90);
  const pending = await pendingOrderCount(env);

  const fragRows = await listFragmentPrices(env);
  const fragValid = fragRows.filter((f) => f.is_valid).length;
  const fragErrors = fragRows.filter((f) => f.last_error).length;
  const fragLastCheck = fragRows.reduce((m, f) => Math.max(m, f.last_checked ?? 0), 0);

  const customers = await first<{ c: number }>(env, 'SELECT COUNT(*) AS c FROM customers');
  const orders = await first<{ c: number }>(env, 'SELECT COUNT(*) AS c FROM orders');

  return {
    gram: {
      current_price: current?.price_toman ?? 0,
      previous_price: current?.previous_price ?? null,
      last_updated: current?.last_updated ?? null,
      status: current?.status ?? 'error',
      source: current?.source ?? 'none',
      is_valid: current?.is_valid ?? false,
      effective_cost_per_gram: gram.effective_cost_per_gram,
      weighted_avg_cost_per_gram: gram.weighted_avg_cost_per_gram,
      min_buy: gram.min_buy,
      transfer_fee: gram.transfer_fee,
      received: gram.received,
    },
    fragment: {
      total: fragRows.length,
      valid: fragValid,
      errors: fragErrors,
      last_checked: fragLastCheck,
    },
    counts: {
      customers: customers?.c ?? 0,
      orders: orders?.c ?? 0,
      pending_orders: pending,
    },
    finance: {
      total_sales: summary.total_sales,
      total_cost: summary.total_service_cost,
      gross_profit: summary.total_profit,
      net_profit: summary.total_profit - summary.total_transfer_cost,
    },
    shop: settings,
  };
}

export { normalizeUsername };
