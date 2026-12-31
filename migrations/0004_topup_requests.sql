-- ═══════════════════════════════════════════════════════════════════════════
-- Shahr Stars — wallet top-up requests (v4)
--
-- A top-up is a request first (status 'pending'). The admin approves it after
-- checking the receipt; approval adds the amount to customers.balance_toman.
-- Rejected requests do not count toward the daily limit.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE wallet_topups ADD COLUMN status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE wallet_topups ADD COLUMN decided_at INTEGER;

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('wallet_v4_applied', '1', strftime('%s','now'));
