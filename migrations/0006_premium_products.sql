-- ═══════════════════════════════════════════════════════════════════
-- Shahr Stars — Telegram Premium products (v6)
--
-- Runs once per database, from worker/db/schema.ts (marker row below).
-- Prices are manual, in toman: sale price set here, purchase cost set here.
-- Fixed ids + INSERT OR IGNORE: the admin can edit these later in the bot
-- without the file overwriting them.
-- ═══════════════════════════════════════════════════════════════════

INSERT OR IGNORE INTO products
  (id, category_id, name, description, image_url, cost_gram, cost_toman, cost_source,
   gram_amount, profit_method, profit_value, tiered_config, round_to, sale_price,
   stock, is_active, sort_order, created_at, updated_at)
VALUES
  ('prod_premium_3m', 'cat_premium', 'پرمیوم 3 ماهه', NULL, NULL, NULL, 3700000, 'manual',
   0, 'manual', 0, NULL, 1000, 3900000, 0, 1, 1, strftime('%s','now'), strftime('%s','now')),
  ('prod_premium_6m', 'cat_premium', 'پرمیوم 6 ماهه', NULL, NULL, NULL, 4900000, 'manual',
   0, 'manual', 0, NULL, 1000, 5100000, 0, 1, 2, strftime('%s','now'), strftime('%s','now')),
  ('prod_premium_12m', 'cat_premium', 'پرمیوم 12 ماهه', NULL, NULL, NULL, 8900000, 'manual',
   0, 'manual', 0, NULL, 1000, 9200000, 0, 1, 3, strftime('%s','now'), strftime('%s','now'));

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('premium_products_v6_applied', '1', strftime('%s','now'));
