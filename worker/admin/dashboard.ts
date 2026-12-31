/**
 * Dashboard summary builder — shared by the admin panel API and the Telegram
 * admin commands so both show exactly the same numbers.
 */
import type { WorkerEnv } from '../types.js';
import { getSettings } from '../config.js';
import { first } from '../db/d1.js';
import { pendingOrderCount } from '../db/queries.js';
import { getCurrentGramRate } from '../pricing/gram.js';
import { listFragmentPrices } from '../pricing/fragment.js';
import { getEffectiveGramCost } from '../pricing/engine.js';
import { getAccountingSummary } from '../pricing/accounting.js';

export interface DashboardSummary {
  gram: {
    current_price: number;
    previous_price: number | null;
    last_updated: number | null;
    status: string;
    source: string;
    is_valid: boolean;
    effective_cost_per_gram: number;
    weighted_avg_cost_per_gram: number;
    min_buy: number;
    transfer_fee: number;
    received: number;
  };
  fragment: {
    total: number;
    valid: number;
    errors: number;
    last_checked: number;
  };
  counts: {
    customers: number;
    orders: number;
    pending_orders: number;
  };
  finance: {
    total_sales: number;
    total_cost: number;
    gross_profit: number;
    net_profit: number;
  };
  shop: unknown;
}

export async function buildDashboard(env: WorkerEnv): Promise<DashboardSummary> {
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
