/**
 * Shared type definitions for Shahr Stars Worker.
 */

// ── Environment bindings ────────────────────────────────────────────────────
/** Minimal structural type for the Workers Static Assets binding. */
export interface Assets {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  DB: D1Database;
  CACHE: KVNamespace;
  ASSETS: Assets;
  SMTP?: unknown;
}

// ── Generic ──────────────────────────────────────────────────────────────────
export type Json = unknown;

export interface ApiOk<T = unknown> {
  ok: true;
  data: T;
}
export interface ApiErr {
  ok: false;
  error: string;
  code?: string;
}
export type ApiResult<T = unknown> = ApiOk<T> | ApiErr;

// ── Settings ────────────────────────────────────────────────────────────────
export interface StoreSettings {
  gram_min_buy: number;
  gram_transfer_fee: number;
  price_update_minutes: number;
  shop_name: string;
  shop_tagline: string;
}

// ── Gram rate ───────────────────────────────────────────────────────────────
export interface GramRateCurrent {
  id: number;
  price_toman: number;
  previous_price: number | null;
  source: string;
  status: 'ok' | 'stale' | 'error';
  is_valid: number;
  last_updated: number;
}

// ── Products ────────────────────────────────────────────────────────────────
export type ProfitMethod = 'percent' | 'fixed' | 'tiered' | 'manual';
export type CostSource = 'fragment' | 'manual' | 'stars' | 'labor' | 'gram' | 'reaction';

export interface Product {
  id: string;
  category_id: string;
  name: string;
  description: string | null;
  image_url: string | null;
  cost_gram: number | null;
  cost_toman: number | null;
  cost_source: CostSource;
  gram_amount: number;
  profit_method: ProfitMethod;
  profit_value: number;
  tiered_config: string | null;
  round_to: number;
  sale_price: number | null;
  stock: number;
  is_active: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface Category {
  id: string;
  name: string;
  icon: string | null;
  sort_order: number;
  description: string | null;
  is_active: number;
  created_at: number;
  updated_at: number;
}

export interface ProductView extends Product {
  sale_price_computed: number | null;
  category_name: string;
}

export interface Customer {
  id: string;
  telegram_id: number | null;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  balance_gram: number;
  balance_toman: number;
  created_at: number;
  updated_at: number;
}

// ── Orders ──────────────────────────────────────────────────────────────────
export type OrderStatus =
  | 'pending' | 'paid' | 'delivering' | 'delivered' | 'cancelled' | 'rejected';
export type PaymentStatus = 'unpaid' | 'paid';
export type DeliveryStatus = 'pending' | 'delivering' | 'delivered';

export interface Order {
  id: string;
  customer_id: string | null;
  telegram_id: number | null;
  category_id: string | null;
  product_id: string | null;
  product_name: string | null;
  quantity: number;
  unit_price: number;
  total_price: number;
  cost_toman: number;
  gram_amount: number;
  status: OrderStatus;
  payment_status: PaymentStatus;
  delivery_status: DeliveryStatus;
  recipient: string | null;
  tracking_code: string | null;
  notes: string | null;
  gram_received: number | null;
  created_at: number;
  updated_at: number;
}

// ── Pricing engine ───────────────────────────────────────────────────────────
export interface PricingInput {
  cost_toman: number;
  gram_amount: number;
  profit_method: ProfitMethod;
  profit_value: number;
  tiered_config: string | null;
  round_to: number;
  manual_sale_price?: number | null;
}

export interface PricingResult {
  sale_price: number;
  profit: number;
  cost: number;
}

// ── Fragment ─────────────────────────────────────────────────────────────────
export interface FragmentPrice {
  product_key: string;
  cost_gram: number;
  cost_toman: number;
  meta: Json;
  auto_fetch: number;
  source: 'fragment' | 'manual';
  is_valid: number;
  last_checked: number | null;
  last_error: string | null;
  updated_at: number;
}

export interface GramEconomics {
  market_price_toman: number;        // raw Nobitex price (toman per gram)
  min_buy: number;                   // grams bought
  transfer_fee: number;              // gram fee
  received: number;                  // min_buy - fee
  total_cost_toman: number;          // min_buy * market_price
  effective_cost_per_gram: number;   // total_cost / received
  weighted_avg_cost_per_gram: number; // across all lots (accounting basis)
}
