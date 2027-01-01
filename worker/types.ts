/**
 * Shared type definitions for Shahr Stars Worker.
 */

// ── Environment bindings ────────────────────────────────────────────────────
export interface WorkerEnv {
  DB: D1Database;
  CACHE: KVNamespace;
  SMTP?: unknown;
  /** Cloudflare Secret: card number for top-ups (digits, set in the dashboard). */
  TOPUP_CARD_NUMBER?: string;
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
  shop_name: string;
  shop_tagline: string;
  topup_card_number: string;
  topup_card_holder: string;
  topup_min_toman: number;
}

// ── Products ────────────────────────────────────────────────────────────────
export type ProfitMethod = 'percent' | 'fixed' | 'tiered' | 'manual';
export type CostSource = 'manual' | 'stars' | 'labor' | 'reaction';

export interface Product {
  id: string;
  category_id: string;
  name: string;
  description: string | null;
  image_url: string | null;
  cost_toman: number | null;
  cost_source: CostSource;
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
  balance_toman: number;
  created_at: number;
  updated_at: number;
}

// ── Orders ──────────────────────────────────────────────────────────────────
export type OrderStatus =
  | 'draft' | 'pending' | 'paid' | 'delivering' | 'delivered' | 'cancelled' | 'rejected';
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
  status: OrderStatus;
  payment_status: PaymentStatus;
  delivery_status: DeliveryStatus;
  recipient: string | null;
  tracking_code: string | null;
  order_no: number | null;
  notes: string | null;
  created_at: number;
  updated_at: number;
}

// ── Pricing engine ───────────────────────────────────────────────────────────
export interface PricingInput {
  cost_toman: number;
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
