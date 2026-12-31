/**
 * Shahr Stars — Cloudflare Worker entry point.
 *
 * Routes:
 *   /api/admin/*        → admin panel REST API (auth-protected)
 *   /webhook, /bot/*    → Telegram webhook (secret-protected)
 *   /api/public/*       → public read-only endpoints (catalog / pricing)
 *   /api/health         → health check
 *   *                   → admin panel static assets (SPA)
 *
 * Cron: refresh GRAM rate (Nobitex) + sync Fragment prices every 5 min.
 */
import type { WorkerEnv } from './types.js';
import { ensureAdminCredential } from './admin/auth.js';
import { ensureSchema } from './db/schema.js';
import { handleAdminApi } from './admin/api.js';
import { handleTelegramWebhook } from './webhook/telegram.js';
import { fetchGramRate, storeGramRate } from './pricing/gram.js';
import { syncFragmentPrices } from './pricing/fragment.js';
import { listCategories, listProducts } from './db/queries.js';
import { computeProductPricing, getEffectiveGramCost } from './pricing/engine.js';

export interface WorkerExports {
  fetch: (req: Request, env: WorkerEnv, ctx: ExecutionContext) => Promise<Response>;
  scheduled: (event: ScheduledEvent, env: WorkerEnv, ctx: ExecutionContext) => Promise<void>;
}

export default {
  async fetch(req: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    // Create the D1 schema on first use (no manual migration needed).
    await ensureSchema(env).catch((err) => console.error('[schema] setup failed', err));
    // Ensure the admin credential exists (idempotent; one cheap SELECT).
    await ensureAdminCredential(env).catch(() => undefined);

    const url = new URL(req.url);
    const path = url.pathname;

    try {
      // ── Health ────────────────────────────────────────────────────────────
      if (path === '/api/health') {
        return Response.json({ ok: true, service: 'shahr-stars', time: Date.now() });
      }

      // ── Admin API ──────────────────────────────────────────────────────────
      if (path.startsWith('/api/admin/')) {
        return await handleAdminApi(env, req, url);
      }

      // ── Telegram webhook ──────────────────────────────────────────────────
      if (path === '/webhook' || path.startsWith('/bot/webhook') || path === '/telegram/webhook') {
        return await handleTelegramWebhook(env, req);
      }

      // ── Public read-only API ──────────────────────────────────────────────
      if (path === '/api/public/catalog' && req.method === 'GET') {
        const categories = await listCategories(env, true);
        const result = [];
        for (const cat of categories) {
          const products = await listProducts(env, { categoryId: cat.id, activeOnly: true });
          const withPrice = await Promise.all(products.map((p) =>
            computeProductPricing(env, p).then((pr) => ({ ...p, sale_price: pr.sale_price, cost_toman: pr.cost_toman })),
          ));
          result.push({ ...cat, products: withPrice });
        }
        return Response.json({ ok: true, data: result });
      }
      if (path === '/api/public/price' && req.method === 'GET') {
        const gram = await getEffectiveGramCost(env);
        return Response.json({ ok: true, data: {
          gram_price_toman: gram.market_price_toman,
          effective_cost_per_gram: gram.effective_cost_per_gram,
          weighted_avg_cost_per_gram: gram.weighted_avg_cost_per_gram,
        } });
      }

      // ── Everything else: serve the admin panel (static assets / SPA) ──────
      if (env.ASSETS) {
        return await env.ASSETS.fetch(req);
      }
      return new Response('Shahr Stars — admin panel asset binding not configured.', { status: 404 });
    } catch (err) {
      console.error('[worker] unhandled error', err);
      return Response.json(
        { ok: false, error: 'خطای داخلی سرور' },
        { status: 500 },
      );
    }
  },

  async scheduled(event: ScheduledEvent, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    await ensureSchema(env).catch((err) => console.error('[schema] setup failed', err));
    // 1) Refresh the GRAM rate from Nobitex.
    try {
      const fetched = await fetchGramRate(env);
      await storeGramRate(env, fetched);
      if (!fetched.is_valid) {
        console.warn('[cron] GRAM fetch failed or invalid; last valid rate preserved.');
      }
    } catch (err) {
      console.error('[cron] GRAM fetch error', err);
    }

    // 2) Sync Fragment prices for auto-fetch products.
    try {
      const result = await syncFragmentPrices(env);
      if (result.error) {
        console.warn('[cron] Fragment sync:', result.error);
      }
    } catch (err) {
      console.error('[cron] Fragment sync error', err);
    }
  },
} satisfies WorkerExports;
