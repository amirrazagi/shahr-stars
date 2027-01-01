/**
 * Central D1 data-access layer. All SQL lives here so the admin API and the
 * bot share one source of truth. Every query uses parameter binding via the
 * typed D1 wrappers.
 */
import type {
  Category, Customer, Order, OrderStatus, Product, WorkerEnv,
} from '../types.js';
import { genId } from '../lib/crypto.js';
import { all, first, run } from './d1.js';

const now = () => Math.floor(Date.now() / 1000);

// ── Categories ───────────────────────────────────────────────────────────────
export async function listCategories(env: WorkerEnv, activeOnly = false): Promise<Category[]> {
  return all<Category>(env,
    `SELECT * FROM categories ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY sort_order ASC, created_at ASC`);
}

export async function getCategory(env: WorkerEnv, id: string): Promise<Category | null> {
  return first<Category>(env, 'SELECT * FROM categories WHERE id = ?', id);
}

export async function createCategory(env: WorkerEnv, c: Omit<Category, 'created_at' | 'updated_at' | 'id'> & { id?: string }): Promise<Category> {
  const ts = now();
  const id = c.id || genId('cat');
  await run(env,
    `INSERT INTO categories (id, name, icon, sort_order, description, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id, c.name, c.icon ?? null, c.sort_order, c.description ?? null, c.is_active, ts, ts);
  return (await getCategory(env, id))!;
}

export async function updateCategory(env: WorkerEnv, id: string, patch: Partial<Omit<Category, 'id' | 'created_at'>>): Promise<void> {
  const fields: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id' || k === 'created_at') continue;
    fields.push(`${k} = ?`);
    vals.push(v);
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  vals.push(now());
  vals.push(id);
  await run(env, `UPDATE categories SET ${fields.join(', ')} WHERE id = ?`, ...vals);
}

export async function deleteCategory(env: WorkerEnv, id: string): Promise<void> {
  await run(env, 'DELETE FROM categories WHERE id = ?', id);
}

// ── Products ─────────────────────────────────────────────────────────────────
export async function listProducts(env: WorkerEnv, opts: { categoryId?: string; activeOnly?: boolean } = {}): Promise<Product[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.categoryId) { where.push('category_id = ?'); params.push(opts.categoryId); }
  if (opts.activeOnly) where.push('is_active = 1');
  const sql = `SELECT * FROM products ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY sort_order ASC, created_at ASC`;
  return all<Product>(env, sql, ...params);
}

export async function getProduct(env: WorkerEnv, id: string): Promise<Product | null> {
  return first<Product>(env, 'SELECT * FROM products WHERE id = ?', id);
}

export interface ProductInput {
  id?: string;
  category_id: string;
  name: string;
  description?: string | null;
  image_url?: string | null;
  cost_toman?: number | null;
  cost_source: string;
  profit_method: string;
  profit_value: number;
  tiered_config?: string | null;
  round_to?: number;
  sale_price?: number | null;
  stock?: number;
  is_active?: boolean;
  sort_order?: number;
}

export async function createProduct(env: WorkerEnv, p: ProductInput): Promise<Product> {
  const id = p.id || genId('prod');
  const ts = now();
  await run(env,
    `INSERT INTO products
      (id, category_id, name, description, image_url, cost_toman, cost_source,
       profit_method, profit_value, tiered_config, round_to, sale_price,
       stock, is_active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, p.category_id, p.name, p.description ?? null, p.image_url ?? null,
    p.cost_toman ?? null, p.cost_source,
    p.profit_method, p.profit_value,
    p.tiered_config ?? null, p.round_to ?? 1000, p.sale_price ?? null,
    p.stock ?? 0, p.is_active ? 1 : 0, p.sort_order ?? 0, ts, ts);
  return (await getProduct(env, id))!;
}

export async function updateProduct(env: WorkerEnv, id: string, patch: Partial<ProductInput>): Promise<void> {
  const fields: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id' || v === undefined) continue;
    fields.push(`${k} = ?`);
    vals.push(v as unknown);
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  vals.push(now());
  vals.push(id);
  await run(env, `UPDATE products SET ${fields.join(', ')} WHERE id = ?`, ...vals);
}

export async function deleteProduct(env: WorkerEnv, id: string): Promise<void> {
  await run(env, 'DELETE FROM products WHERE id = ?', id);
}

export async function setProductActive(env: WorkerEnv, id: string, active: boolean): Promise<void> {
  await run(env, 'UPDATE products SET is_active = ?, updated_at = ? WHERE id = ?', active ? 1 : 0, now(), id);
}

export async function adjustStock(env: WorkerEnv, id: string, delta: number): Promise<void> {
  await run(env, 'UPDATE products SET stock = stock + ?, updated_at = ? WHERE id = ?', delta, now(), id);
}

// ── Customers ────────────────────────────────────────────────────────────────
export async function upsertCustomer(
  env: WorkerEnv,
  c: { telegram_id: number; username?: string; first_name?: string; last_name?: string; phone?: string },
): Promise<Customer> {
  const existing = await first<{ id: string }>(env, 'SELECT id FROM customers WHERE telegram_id = ?', c.telegram_id);
  const ts = now();
  if (existing) {
    await run(env,
      'UPDATE customers SET username = COALESCE(?, username), first_name = COALESCE(?, first_name), last_name = COALESCE(?, last_name), updated_at = ? WHERE telegram_id = ?',
      c.username ?? null, c.first_name ?? null, c.last_name ?? null, ts, c.telegram_id);
    return (await first<Customer>(env, 'SELECT * FROM customers WHERE telegram_id = ?', c.telegram_id))!;
  }
  const id = genId('cus');
  await run(env,
    `INSERT INTO customers (id, telegram_id, username, first_name, last_name, phone, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id, c.telegram_id, c.username ?? null, c.first_name ?? null, c.last_name ?? null, c.phone ?? null, ts, ts);
  return (await first<Customer>(env, 'SELECT * FROM customers WHERE telegram_id = ?', c.telegram_id))!;
}

/** Number of rows changed by an UPDATE/DELETE. */
async function changesOf(env: WorkerEnv, sql: string, ...params: unknown[]): Promise<number> {
  const res = await env.DB.prepare(sql).bind(...params).run();
  return Number((res as unknown as { meta?: { changes?: number } }).meta?.changes ?? 0);
}

/** Wallet balance in toman (0 when the customer has no row yet). */
export async function getBalanceToman(env: WorkerEnv, telegramId: number): Promise<number> {
  const c = await getCustomer(env, telegramId);
  return Number(c?.balance_toman ?? 0);
}

/** Add to the wallet balance. */
export async function creditBalance(env: WorkerEnv, telegramId: number, amount: number): Promise<void> {
  await run(env, 'UPDATE customers SET balance_toman = balance_toman + ?, updated_at = ? WHERE telegram_id = ?',
    amount, now(), telegramId);
}

/** Take `amount` from the wallet only if the balance covers it. Returns true when taken. */
/** Move a draft order to the admin (pending, paid). False if it was not a draft any more. */
export async function claimDraftOrder(env: WorkerEnv, id: string): Promise<boolean> {
  const n = await changesOf(env,
    "UPDATE orders SET status = 'pending', payment_status = 'paid', updated_at = ?, "
    + "order_no = (SELECT COALESCE(MAX(order_no), 0) + 1 FROM orders) WHERE id = ? AND status = 'draft'",
    now(), id);
  return n === 1;
}

/** Undo claimDraftOrder when the wallet debit did not go through. */
export async function releaseDraftOrder(env: WorkerEnv, id: string): Promise<void> {
  await run(env,
    "UPDATE orders SET status = 'draft', payment_status = 'unpaid', updated_at = ? WHERE id = ? AND status = 'pending' AND payment_status = 'paid'",
    now(), id);
}

export async function debitIfEnough(env: WorkerEnv, telegramId: number, amount: number): Promise<boolean> {
  const n = await changesOf(env,
    'UPDATE customers SET balance_toman = balance_toman - ?, updated_at = ? WHERE telegram_id = ? AND balance_toman >= ?',
    amount, now(), telegramId, amount);
  return n === 1;
}

/** Store the customer's verified phone number (E.164, e.g. +4915112345678). */
export async function setCustomerPhone(env: WorkerEnv, telegramId: number, phone: string): Promise<void> {
  await run(env, 'UPDATE customers SET phone = ?, updated_at = ? WHERE telegram_id = ?', phone, now(), telegramId);
}

export async function getCustomer(env: WorkerEnv, telegramId: number): Promise<Customer | null> {
  return first<Customer>(env, 'SELECT * FROM customers WHERE telegram_id = ?', telegramId);
}

export async function listCustomers(env: WorkerEnv, limit = 200): Promise<Customer[]> {
  return all<Customer>(env, 'SELECT * FROM customers ORDER BY created_at DESC LIMIT ?', Math.min(Math.max(limit, 1), 1000));
}

// ── Orders ────────────────────────────────────────────────────────────────────
export interface OrderInput {
  customer_id?: string | null;
  telegram_id?: number | null;
  category_id: string;
  product_id: string | null;
  product_name: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  cost_toman: number;
  recipient?: string | null;
}

export async function createOrder(env: WorkerEnv, o: OrderInput): Promise<Order> {
  const id = genId('ord');
  const ts = now();
  await run(env,
    `INSERT INTO orders
      (id, customer_id, telegram_id, category_id, product_id, product_name, quantity,
       unit_price, total_price, cost_toman, status, payment_status, delivery_status,
       recipient, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'unpaid', 'pending', ?, ?, ?)`,
    id, o.customer_id ?? null, o.telegram_id ?? null, o.category_id, o.product_id, o.product_name,
    o.quantity, o.unit_price, o.total_price, o.cost_toman, o.recipient ?? null, ts, ts);

  await run(env,
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, total_price, cost_toman, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    genId('item'), id, o.product_id, o.product_name, o.quantity, o.unit_price, o.total_price, o.cost_toman, ts);

  return (await getOrder(env, id))!;
}

export async function getOrder(env: WorkerEnv, id: string): Promise<Order | null> {
  return first<Order>(env, 'SELECT * FROM orders WHERE id = ?', id);
}

export interface OrderFilter {
  status?: string;
  payment_status?: string;
  telegram_id?: number;
  product_id?: string;
  limit?: number;
}

export async function listOrders(env: WorkerEnv, f: OrderFilter = {}): Promise<Order[]> {
  // Drafts (invoice shown, not yet confirmed) are not orders for the admin.
  const where: string[] = ["status <> 'draft'"];
  const params: unknown[] = [];
  if (f.status) { where.push('status = ?'); params.push(f.status); }
  if (f.payment_status) { where.push('payment_status = ?'); params.push(f.payment_status); }
  if (f.telegram_id) { where.push('telegram_id = ?'); params.push(f.telegram_id); }
  if (f.product_id) { where.push('product_id = ?'); params.push(f.product_id); }
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
  const sql = `SELECT * FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ${limit}`;
  return all<Order>(env, sql, ...params);
}

export async function updateOrderStatus(
  env: WorkerEnv, id: string, patch: Partial<Pick<Order, 'status' | 'payment_status' | 'delivery_status' | 'tracking_code' | 'notes' | 'recipient'>>,
): Promise<void> {
  const fields: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    fields.push(`${k} = ?`);
    vals.push(v);
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  vals.push(now());
  vals.push(id);
  await run(env, `UPDATE orders SET ${fields.join(', ')} WHERE id = ?`, ...vals);
}

export async function getOrdersByTelegram(env: WorkerEnv, telegramId: number, limit = 20): Promise<Order[]> {
  return all<Order>(env, "SELECT * FROM orders WHERE telegram_id = ? AND status <> 'draft' ORDER BY created_at DESC LIMIT ?",
    telegramId, Math.min(Math.max(limit, 1), 50));
}

export async function pendingOrderCount(env: WorkerEnv): Promise<number> {
  const r = await first<{ c: number }>(env,
    `SELECT COUNT(*) AS c FROM orders WHERE status IN ('pending','paid','delivering')`);
  return r?.c ?? 0;
}

// ── Admin logs ────────────────────────────────────────────────────────────────
export async function logAdmin(env: WorkerEnv, admin: string, action: string, detail?: string, ip?: string): Promise<void> {
  await run(env,
    `INSERT INTO admin_logs (id, admin, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    genId('log'), admin, action, detail ?? null, ip ?? null, now());
}

export async function listAdminLogs(env: WorkerEnv, limit = 100): Promise<unknown[]> {
  return all(env, 'SELECT * FROM admin_logs ORDER BY created_at DESC LIMIT ?', Math.min(Math.max(limit, 1), 500));
}

// keep type import referenced
void (null as unknown as OrderStatus);
