/**
 * Accounting: transactions, profit reports and CSV export.
 */
import type { WorkerEnv } from '../types.js';
import { genId } from '../lib/crypto.js';
import { all, first, run } from '../db/d1.js';
import { orderRecipientLabel } from '../lib/recipient.js';

// ── Transactions ──────────────────────────────────────────────────────────────

export interface TransactionInput {
  type: string;
  reference?: string;
  order_id?: string;
  customer_id?: string;
  amount_toman: number;
  fee_toman?: number;
  cost_toman?: number;
  profit_toman?: number;
  description?: string;
}

export async function recordTransaction(env: WorkerEnv, tx: TransactionInput): Promise<string> {
  const id = genId('tx');
  const now = Math.floor(Date.now() / 1000);
  await run(env,
    `INSERT INTO transactions
      (id, type, reference, order_id, customer_id, amount_toman, fee_toman, cost_toman, profit_toman, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, tx.type, tx.reference ?? null, tx.order_id ?? null, tx.customer_id ?? null,
    tx.amount_toman, tx.fee_toman ?? 0,
    tx.cost_toman ?? 0, tx.profit_toman ?? null, tx.description ?? null, now);
  return id;
}

export interface TransactionFilter {
  type?: string;
  order_id?: string;
  from?: number;
  to?: number;
  limit?: number;
}

export async function listTransactions(env: WorkerEnv, f: TransactionFilter = {}): Promise<unknown[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.type) { where.push('type = ?'); params.push(f.type); }
  if (f.order_id) { where.push('order_id = ?'); params.push(f.order_id); }
  if (f.from) { where.push('created_at >= ?'); params.push(f.from); }
  if (f.to) { where.push('created_at <= ?'); params.push(f.to); }
  const limit = Math.min(Math.max(f.limit ?? 200, 1), 1000);
  const sql = `SELECT * FROM transactions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ${limit}`;
  return all(env, sql, ...params);
}

// ── Accounting summary ────────────────────────────────────────────────────────

/** Total transfer fees (positive amounts) recorded in the last `rangeDays` days. Not part of profit. */
export async function feeTotal(env: WorkerEnv, rangeDays = 90): Promise<number> {
  const from = Math.floor(Date.now() / 1000) - rangeDays * 86400;
  const row = await first<{ n: number }>(env,
    "SELECT COALESCE(SUM(fee_toman),0) AS n FROM transactions WHERE type = 'fee' AND created_at >= ?", from);
  return Number(row?.n ?? 0);
}

export interface AccountingSummary {
  total_service_cost: number;
  total_sales: number;
  total_profit: number;
  profit_by_product: { product_id: string; product_name: string; profit: number; sales: number }[];
  daily_profit: { day: string; profit: number }[];
  monthly_profit: { month: string; profit: number }[];
}

export async function getAccountingSummary(env: WorkerEnv, rangeDays = 90): Promise<AccountingSummary> {
  const now = Math.floor(Date.now() / 1000);
  const from = now - rangeDays * 86400;

  const salesRow = await first<{ sales: number; cost: number }>(env,
    `SELECT COALESCE(SUM(total_price),0) AS sales, COALESCE(SUM(cost_toman),0) AS cost
     FROM orders WHERE payment_status = 'paid' AND created_at >= ?`, from);

  const profitByProduct = await all<AccountingSummary['profit_by_product'][number]>(env,
    `SELECT o.product_id, o.product_name,
            COALESCE(SUM(o.total_price - o.cost_toman),0) AS profit,
            COALESCE(SUM(o.total_price),0) AS sales
     FROM orders o WHERE o.payment_status = 'paid' AND o.created_at >= ?
     GROUP BY o.product_id, o.product_name ORDER BY profit DESC`, from);

  const daily = await all<{ day: string; profit: number }>(env,
    `SELECT strftime('%Y-%m-%d', created_at, 'unixepoch') AS day,
            COALESCE(SUM(total_price - cost_toman),0) AS profit
     FROM orders WHERE payment_status = 'paid' AND created_at >= ?
     GROUP BY day ORDER BY day DESC LIMIT 60`, from);

  const monthly = await all<{ month: string; profit: number }>(env,
    `SELECT strftime('%Y-%m', created_at, 'unixepoch') AS month,
            COALESCE(SUM(total_price - cost_toman),0) AS profit
     FROM orders WHERE payment_status = 'paid' AND created_at >= ?
     GROUP BY month ORDER BY month DESC LIMIT 24`, from);

  return {
    total_service_cost: salesRow?.cost ?? 0,
    total_sales: salesRow?.sales ?? 0,
    total_profit: (salesRow?.sales ?? 0) - (salesRow?.cost ?? 0),
    profit_by_product: profitByProduct,
    daily_profit: daily,
    monthly_profit: monthly,
  };
}

// ── CSV export ─────────────────────────────────────────────────────────────────

function escapeCsv(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export async function exportTransactionsCsv(env: WorkerEnv, f: TransactionFilter = {}): Promise<string> {
  const rows = (await listTransactions(env, { ...f, limit: 1000 })) as Record<string, unknown>[];
  const header = [
    'id', 'type', 'reference', 'order_id', 'customer_id',
    'amount_toman', 'fee_toman', 'cost_toman', 'profit_toman', 'description', 'created_at',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(header.map((h) => escapeCsv(r[h])).join(','));
  }
  return lines.join('\n');
}

export async function exportOrdersCsv(env: WorkerEnv, limit = 1000): Promise<string> {
  const rows = await all<Record<string, unknown>>(env,
    `SELECT * FROM orders WHERE status <> 'draft' ORDER BY created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 1000)}`);
  const header = [
    'id', 'telegram_id', 'product_name', 'quantity', 'unit_price', 'total_price',
    'cost_toman', 'status', 'payment_status', 'delivery_status', 'recipient',
    'order_no', 'created_at',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    r.recipient = await orderRecipientLabel(env, {
      telegram_id: (r.telegram_id as number | null) ?? null,
      recipient: (r.recipient as string | null) ?? null,
    });
    lines.push(header.map((h) => escapeCsv(r[h])).join(','));
  }
  return lines.join('\n');
}
