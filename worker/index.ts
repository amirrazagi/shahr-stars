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
 */
import type { WorkerEnv } from './types.js';
import { ensureAdminCredential } from './admin/auth.js';
import { ensureSchema } from './db/schema.js';
import { handleAdminApi } from './admin/api.js';
import { handleTelegramWebhook } from './webhook/telegram.js';
import { listCategories, listProducts } from './db/queries.js';
import { computeProductPricing, getEffectiveGramCost } from './pricing/engine.js';

export interface WorkerExports {
  fetch: (req: Request, env: WorkerEnv, ctx: ExecutionContext) => Promise<Response>;
}

export default {
  async fetch(req: Request, env: WorkerEnv, _ctx: ExecutionContext): Promise<Response> {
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
} satisfies WorkerExports;
