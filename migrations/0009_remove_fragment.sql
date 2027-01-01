-- Remove the Fragment price tables: Fragment is no longer used anywhere in the bot or the admin panel.
-- The index on fragment_price_history is dropped together with its table.
-- Safe to run more than once: IF EXISTS.
DROP TABLE IF EXISTS fragment_price_history;
DROP TABLE IF EXISTS fragment_prices;

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('fragment_removed_v9_applied', '1', strftime('%s','now'));
