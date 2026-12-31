/**
 * Accounting & inventory: GRAM purchase lots, transactions, reports, CSV export.
 */
import type { WorkerEnv } from '../types.js';
import { genId } from '../lib/crypto.js';
import { all, first, run } from '../db/d1.js';

// ── GRAM inventory lots (weighted-average cost) ─────────────────────────────

export interface GramLotInput {
  purchasedAmount: number;   // grams bought (manual entry)
  costToman: number;         // total toman spent
  gramPrice: number;         // raw market price at purchase
}

/** Record a GRAM purchase lot and the corresponding expense transaction. */
export async function addGramLot(env: WorkerEnv, lot: GramLotInput, reference?: string): Promise<string> {
  const received = Math.max(0, lot.purchasedAmount); // fee handled by caller via economics
  const unitCost = received > 0 ? lot.costToman / received : lot.costToman;
  const id = genId('lot');
  const now = Math.floor(Date.now() / 1000);

  await run(env,
    `INSERT INTO gram_lots (id, purchased_amount, received_amount, cost_toman, unit_cost, gram_price, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, lot.purchasedAmount, received, lot.costToman, unitCost, lot.gramPrice, now);

  await recordTransaction(env, {
    type: 'purchase_gram',
    reference: reference ?? id,
    amount_toman: -lot.costToman,
    gram_amount: lot.purchasedAmount,
    cost_toman: lot.costToman,
    description: `خرید گرام — ${lot.purchasedAmount} گرام`,
  });

  return id;
}

/** Weighted-average cost per RECEIVED gram across all lots. */
export async function getWeightedAvgCostPerGram(env: WorkerEnv): Promise<number> {
  const row = await first<{ cost: number; grams: number }>(env,
    `SELECT COALESCE(SUM(cost_toman),0) AS cost, COALESCE(SUM(received_amount),0) AS grams
     FROM gram_lots WHERE received_amount > 0`);
  return row && row.grams > 0 ? row.cost / row.grams : 0;
}

// ── Transactions ──────────────────────────────────────────────────────────────

export interface TransactionInput {
  type: string;
  reference?: string;
  order_id?: string;
  customer_id?: string;
  amount_toman: number;
  gram_amount?: number;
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
      (id, type, reference, order_id, customer_id, amount_toman, gram_amount, fee_toman, cost_toman, profit_toman, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, tx.type, tx.reference ?? null, tx.order_id ?? null, tx.customer_id ?? null,
    tx.amount_toman, tx.gram_amount ?? null, tx.fee_toman ?? 0,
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

export interface AccountingSummary {
  total_gram_purchased: number;
  total_gram_received: number;
  total_transfer_cost: number;
  weighted_avg_cost_per_gram: number;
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

  const lots = await first<{ purchased: number; received: number; cost: number }>(env,
    `SELECT COALESCE(SUM(purchased_amount),0) AS purchased, COALESCE(SUM(received_amount),0) AS received,
            COALESCE(SUM(cost_toman),0) AS cost FROM gram_lots WHERE created_at >= ?`, from);

  const avgRow = await first<{ c: number; g: number }>(env,
    `SELECT COALESCE(SUM(cost_toman),0) AS c, COALESCE(SUM(received_amount),0) AS g FROM gram_lots WHERE received_amount > 0`);
  const weighted = avgRow && avgRow.g > 0 ? avgRow.c / avgRow.g : 0;

  // transfer cost = difference between grams purchased and received, valued at avg cost
  const transferCost = ((lots?.purchased ?? 0) - (lots?.received ?? 0)) * weighted;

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
    total_gram_purchased: lots?.purchased ?? 0,
    total_gram_received: lots?.received ?? 0,
    total_transfer_cost: transferCost,
    weighted_avg_cost_per_gram: weighted,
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
    'amount_toman', 'gram_amount', 'fee_toman', 'cost_toman', 'profit_toman', 'description', 'created_at',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(header.map((h) => escapeCsv(r[h])).join(','));
  }
  return lines.join('\n');
}

export async function exportOrdersCsv(env: WorkerEnv, limit = 1000): Promise<string> {
  const rows = await all<Record<string, unknown>>(env,
    `SELECT * FROM orders ORDER BY created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 1000)}`);
  const header = [
    'id', 'telegram_id', 'product_name', 'quantity', 'unit_price', 'total_price',
    'cost_toman', 'status', 'payment_status', 'delivery_status', 'recipient',
    'tracking_code', 'created_at',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(header.map((h) => escapeCsv(r[h])).join(','));
  }
  return lines.join('\n');
}
