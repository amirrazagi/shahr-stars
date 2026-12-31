/**
 * Dashboard summary builder — shared by the Telegram admin panel and the
 * admin commands so both show exactly the same numbers.
 */
import type { WorkerEnv } from '../types.js';
import { getSettings } from '../config.js';
import { first } from '../db/d1.js';
import { pendingOrderCount } from '../db/queries.js';
import { getAccountingSummary } from '../pricing/accounting.js';

export interface DashboardSummary {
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
  const summary = await getAccountingSummary(env, 90);
  const pending = await pendingOrderCount(env);

  const customers = await first<{ c: number }>(env, 'SELECT COUNT(*) AS c FROM customers');
  const orders = await first<{ c: number }>(env, "SELECT COUNT(*) AS c FROM orders WHERE status <> 'draft'");

  return {
    counts: {
      customers: customers?.c ?? 0,
      orders: orders?.c ?? 0,
      pending_orders: pending,
    },
    finance: {
      total_sales: summary.total_sales,
      total_cost: summary.total_service_cost,
      gross_profit: summary.total_profit,
      net_profit: summary.total_profit,
    },
    shop: settings,
  };
}
