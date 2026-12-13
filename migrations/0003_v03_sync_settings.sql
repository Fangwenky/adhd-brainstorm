-- migrations/0003_v03_sync_settings.sql
-- ADHD-Brainstorm v0.3: additive user_settings sync table (zero R2, zero DO, zero data loss)

CREATE TABLE IF NOT EXISTS user_settings (
  id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  client_rev INTEGER NOT NULL DEFAULT 1,
  client_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_user_settings_seq ON user_settings(seq);
