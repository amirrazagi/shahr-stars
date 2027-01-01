-- 0005: sequential order number (used as the tracking number) and a one-time
-- clean slate requested by the owner: every order, the financial records, the
-- wallet top-up requests and every wallet balance are removed. Order numbers
-- start again from 1. The marker row makes this run exactly once.

ALTER TABLE orders ADD COLUMN order_no INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_order_no ON orders(order_no);

DELETE FROM order_items;
DELETE FROM transactions;
DELETE FROM wallet_topups;
DELETE FROM orders;
UPDATE customers SET balance_toman = 0;

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('order_no_v5_applied', '1', strftime('%s','now'));
