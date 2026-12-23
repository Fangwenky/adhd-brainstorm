-- migrations/0004_v06_brainstorm_chat.sql
-- ADHD-Brainstorm v0.6: additive chat_messages sync table (zero R2, zero DO, zero data loss)

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL DEFAULT '',
  ops_json TEXT,
  referenced_node_ids_json TEXT,
  applied_summary_json TEXT,
  model TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  client_rev INTEGER NOT NULL DEFAULT 1,
  client_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_ws
  ON chat_messages(workspace_id, deleted_at, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_messages_seq ON chat_messages(seq);
