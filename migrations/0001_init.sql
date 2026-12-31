-- ═══════════════════════════════════════════════════════════════════════════
-- Shahr Stars — D1 initial schema (Cloudflare D1 / SQLite)
-- Apply:  npm run db:migrate:remote
-- This file is idempotent (IF NOT EXISTS) and safe to re-run.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── Generic key/value store for store-wide settings ─────────────────────────
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT,
  updated_at  INTEGER NOT NULL
);

-- ── Current GRAM rate snapshot (single canonical row, id = 1) ──────────────
-- Holds the latest *valid* rate, the previous rate, source and health status.
CREATE TABLE IF NOT EXISTS gram_rate_current (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  price_toman   REAL NOT NULL,
  previous_price REAL,
  source        TEXT NOT NULL,
  status        TEXT NOT NULL,       -- ok | stale | error
  is_valid      INTEGER NOT NULL DEFAULT 1,
  last_updated  INTEGER NOT NULL
);

-- ── GRAM rate history (Nobitex) ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS gram_rate_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  price_toman   REAL NOT NULL,
  source        TEXT NOT NULL,
  status        TEXT NOT NULL,
  is_valid      INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gram_history_created ON gram_rate_history(created_at);

-- ── Fragment purchase prices (current) ─────────────────────────────────────
-- One row per Fragment product key (stars, premium_3m, premium_6m,
-- premium_12m, gift_*, ...). cost_gram = price in GRAM/TON, cost_toman =
-- converted to toman using the effective gram cost.
CREATE TABLE IF NOT EXISTS fragment_prices (
  product_key   TEXT PRIMARY KEY,
  cost_gram     REAL,
  cost_toman    REAL,
  meta          TEXT,                -- JSON: stars amount, months, gift type...
  auto_fetch    INTEGER NOT NULL DEFAULT 1,
  source        TEXT NOT NULL,       -- fragment | manual
  is_valid      INTEGER NOT NULL DEFAULT 1,
  last_checked  INTEGER,
  last_error    TEXT,
  updated_at    INTEGER NOT NULL
);

-- ── Fragment price history ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fragment_price_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  product_key   TEXT NOT NULL,
  cost_gram     REAL NOT NULL,
  cost_toman    REAL NOT NULL,
  meta          TEXT,
  source        TEXT NOT NULL,
  is_valid      INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fragment_history_key ON fragment_price_history(product_key, created_at);

-- ── Categories ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS categories (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  icon          TEXT,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  description   TEXT,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

-- ── Products ────────────────────────────────────────────────────────────────
-- cost_gram / cost_toman: locked purchase cost basis.
-- profit_method: percent | fixed | tiered | manual
-- tiered_config: JSON array of slabs, e.g. [{"min":50,"percent":10},{"min":200,"percent":15}]
-- round_to: 0 | 1000 | 5000 | 10000 (toman)
-- gram_amount: gram consumed/provided per unit (for recharge / reactions)
CREATE TABLE IF NOT EXISTS products (
  id              TEXT PRIMARY KEY,
  category_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  description     TEXT,
  image_url       TEXT,
  cost_gram       REAL,              -- purchase price in gram (Fragment / stars cost)
  cost_toman      REAL,              -- computed purchase cost in toman
  cost_source     TEXT NOT NULL,     -- fragment | manual | stars | labor | gram | reaction
  gram_amount     REAL NOT NULL DEFAULT 0,
  profit_method   TEXT NOT NULL DEFAULT 'percent',
  profit_value    REAL NOT NULL DEFAULT 0,
  tiered_config   TEXT,
  round_to        INTEGER NOT NULL DEFAULT 1000,
  sale_price      REAL,             -- manual sale price when profit_method = manual
  stock           REAL NOT NULL DEFAULT 0,
  is_active       INTEGER NOT NULL DEFAULT 1,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id, is_active);

-- ── Customers ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS customers (
  id              TEXT PRIMARY KEY,
  telegram_id     INTEGER,
  username        TEXT,
  first_name      TEXT,
  last_name       TEXT,
  phone           TEXT,
  balance_gram    REAL NOT NULL DEFAULT 0,
  balance_toman   REAL NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_telegram ON customers(telegram_id) WHERE telegram_id IS NOT NULL;

-- ── Orders ───────────────────────────────────────────────────────────────────
-- Prices are LOCKED at order time (unit_price / total_price / cost_toman) so
-- later rate changes never alter an already-placed order.
CREATE TABLE IF NOT EXISTS orders (
  id              TEXT PRIMARY KEY,
  customer_id     TEXT,
  telegram_id     INTEGER,
  category_id     TEXT,
  product_id      TEXT,
  product_name    TEXT,
  quantity        REAL NOT NULL DEFAULT 1,
  unit_price      REAL NOT NULL,     -- locked sale price
  total_price     REAL NOT NULL,     -- locked final price
  cost_toman      REAL NOT NULL,     -- locked cost basis
  gram_amount     REAL NOT NULL DEFAULT 0,
  status          TEXT NOT NULL,     -- pending | paid | delivering | delivered | cancelled | rejected
  payment_status  TEXT NOT NULL DEFAULT 'unpaid',  -- unpaid | paid
  delivery_status TEXT NOT NULL DEFAULT 'pending', -- pending | delivering | delivered
  recipient       TEXT,
  tracking_code   TEXT,
  notes           TEXT,
  gram_received   REAL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(telegram_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);

-- ── Order items (multi-item order history) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS order_items (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL,
  product_id    TEXT,
  product_name  TEXT,
  quantity      REAL NOT NULL DEFAULT 1,
  unit_price    REAL NOT NULL,
  total_price   REAL NOT NULL,
  cost_toman    REAL NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

-- ── GRAM inventory lots (weighted-average cost tracking) ───────────────────
CREATE TABLE IF NOT EXISTS gram_lots (
  id              TEXT PRIMARY KEY,
  purchased_amount REAL NOT NULL,   -- grams bought on Nobitex
  received_amount  REAL NOT NULL,   -- grams received in wallet (purchased - fee)
  cost_toman      REAL NOT NULL,    -- total toman spent
  unit_cost       REAL NOT NULL,    -- cost per RECEIVED gram
  gram_price      REAL,             -- raw market price at purchase time
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gram_lots_created ON gram_lots(created_at);

-- ── Transactions / accounting ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS transactions (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,      -- purchase_gram | purchase_service | sale | refund | fee | transfer
  reference     TEXT,               -- order_id / lot id / external
  order_id      TEXT,
  customer_id   TEXT,
  amount_toman  REAL NOT NULL,      -- gross amount (sign: + income, - expense)
  gram_amount   REAL,
  fee_toman     REAL NOT NULL DEFAULT 0,
  cost_toman    REAL NOT NULL DEFAULT 0,
  profit_toman  REAL,
  description   TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_type ON transactions(type, created_at);
CREATE INDEX IF NOT EXISTS idx_tx_order ON transactions(order_id);

-- ── Admin activity log ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS admin_logs (
  id          TEXT PRIMARY KEY,
  admin       TEXT,
  action      TEXT NOT NULL,
  detail      TEXT,
  ip          TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at);

-- ── Webhook / bot event log ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS webhook_logs (
  id          TEXT PRIMARY KEY,
  event_type  TEXT,
  chat_id     INTEGER,
  message     TEXT,
  status      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_logs_created ON webhook_logs(created_at);

-- ── Seed default categories ──────────────────────────────────────────────────
INSERT OR IGNORE INTO categories (id, name, icon, sort_order, description, is_active, created_at, updated_at)
VALUES
  ('cat_stars',     'Telegram Stars',        '⭐', 1, 'خرید استارز تلگرام', 1, strftime('%s','now'), strftime('%s','now')),
  ('cat_gifts',     'Telegram Gifts',       '🎁', 2, 'خرید گیفت‌های تلگرام', 1, strftime('%s','now'), strftime('%s','now')),
  ('cat_premium',   'Telegram Premium',      '✨', 3, 'خرید اشتراک پرمیوم تلگرام', 1, strftime('%s','now'), strftime('%s','now')),
  ('cat_reactions', 'Star Reactions',       '💫', 4, 'ری‌اکشن استارزی برای کانال', 1, strftime('%s','now'), strftime('%s','now')),
  ('cat_wallet_new','Telegram Wallet Creation','👛', 5, 'ساخت کیف پول تلگرام', 1, strftime('%s','now'), strftime('%s','now')),
  ('cat_wallet_rch','Telegram Wallet Recharge','💳', 6, 'شارژ کیف پول تلگرام', 1, strftime('%s','now'), strftime('%s','now'));

-- ── Seed default store settings ─────────────────────────────────────────────
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
  ('gram_min_buy',       '1.4',   strftime('%s','now')),
  ('gram_transfer_fee',  '0.04',  strftime('%s','now')),
  ('price_update_minutes','5',    strftime('%s','now')),
  ('shop_name',          'Shahr Stars', strftime('%s','now')),
  ('shop_tagline',       'فروشگاه هوشمند خدمات تلگرام', strftime('%s','now'));
