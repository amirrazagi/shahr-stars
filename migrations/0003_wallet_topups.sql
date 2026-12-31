-- ═══════════════════════════════════════════════════════════════════════════
-- Shahr Stars — wallet top-up ledger (v3)
--
-- Runs once per database, from worker/db/schema.ts. The last statement writes
-- the marker row in `settings`; D1 runs the batch in one transaction.
-- Each row is one top-up. `day` is the Iran calendar date (UTC+3:30), so the
-- daily limit resets at 00:00 Tehran time.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS wallet_topups (
  id            TEXT PRIMARY KEY,
  telegram_id   INTEGER NOT NULL,
  amount_toman  REAL NOT NULL,
  day           TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_topups_day ON wallet_topups(telegram_id, day);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('wallet_v3_applied', '1', strftime('%s','now'));
