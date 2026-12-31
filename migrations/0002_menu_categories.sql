-- ═══════════════════════════════════════════════════════════════════════════
-- Shahr Stars — customer menu categories (v2)
--
-- Runs once per database, after 0001_init.sql, from worker/db/schema.ts.
-- The marker row in `settings` is written by the last statement, and D1 runs
-- the whole batch in one transaction, so a partial run cannot happen.
-- Prices and products are NOT set here: the admin adds them in the bot.
-- ═══════════════════════════════════════════════════════════════════════════

UPDATE categories SET name = 'استارز', icon = '⭐', description = 'خرید استارز تلگرام',
  sort_order = 1, is_active = 1, updated_at = strftime('%s','now')
WHERE id = 'cat_stars';

UPDATE categories SET name = 'پرمیوم', icon = '💎', description = 'خرید اشتراک پرمیوم تلگرام',
  sort_order = 2, is_active = 1, updated_at = strftime('%s','now')
WHERE id = 'cat_premium';

INSERT OR IGNORE INTO categories (id, name, icon, sort_order, description, is_active, created_at, updated_at)
VALUES ('cat_crypto', 'ارز دیجیتال', '🪙', 3, 'خرید رمز ارز', 1, strftime('%s','now'), strftime('%s','now'));

UPDATE categories SET name = 'ری‌اشکن استارزی', icon = '💫', description = 'ری‌اشکن استارزی برای کانال',
  sort_order = 4, is_active = 1, updated_at = strftime('%s','now')
WHERE id = 'cat_reactions';

UPDATE categories SET name = 'گیفت استارزی', icon = '🎁', description = 'خرید گیفت استارزی',
  sort_order = 5, is_active = 1, updated_at = strftime('%s','now')
WHERE id = 'cat_gifts';

-- Not in the customer menu any more. Hidden, not deleted: products may use them.
UPDATE categories SET is_active = 0, updated_at = strftime('%s','now')
WHERE id IN ('cat_wallet_new', 'cat_wallet_rch');

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('menu_v2_applied', '1', strftime('%s','now'));
