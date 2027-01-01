-- ═══════════════════════════════════════════════════════════════════
-- Shahr Stars — channel tracking (v7)
--
-- Runs once per database, from worker/db/schema.ts (marker row below).
-- channel_events: every join / leave of a required channel, from Telegram's
-- chat_member updates (the bot must be an admin of the channel).
-- channel_invite_links: campaign invite links created from the admin panel.
-- ═══════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS channel_events (
  id            TEXT PRIMARY KEY,
  chat_id       TEXT NOT NULL,
  chat_username TEXT,
  user_id       INTEGER NOT NULL,
  event         TEXT NOT NULL,          -- join | leave
  invite_link   TEXT,                   -- invite link used to join (join events only)
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_events_chat ON channel_events(chat_username, created_at);
CREATE INDEX IF NOT EXISTS idx_channel_events_user ON channel_events(user_id);

CREATE TABLE IF NOT EXISTS channel_invite_links (
  id            TEXT PRIMARY KEY,
  channel       TEXT NOT NULL,          -- @username
  name          TEXT NOT NULL,          -- campaign name (shown in the panel)
  url           TEXT NOT NULL,
  is_revoked    INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_links_channel ON channel_invite_links(channel, created_at);

INSERT OR IGNORE INTO settings (key, value, updated_at)
VALUES ('channel_tracking_v7_applied', '1', strftime('%s','now'));
