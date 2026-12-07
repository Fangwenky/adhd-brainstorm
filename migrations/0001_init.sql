-- ADHD-Brainstorm v0.1 Cloudflare D1 (SQLite) initial schema

-- 1. Instance metadata & global monotonic sync sequence
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_seq INTEGER NOT NULL DEFAULT 0,
  min_valid_seq INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO sync_state (id, last_seq, min_valid_seq) VALUES (1, 0, 0);

-- 2. Macro graph workspaces (Atlas)
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  theme_token TEXT NOT NULL DEFAULT 'ink-mono',
  pinned INTEGER NOT NULL DEFAULT 0,
  viewport_json TEXT NOT NULL DEFAULT '{"x":0,"y":0,"zoom":1}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  client_rev INTEGER NOT NULL DEFAULT 1,
  client_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_workspaces_seq ON workspaces(seq);

-- 3. Macro graph cross-topic links
CREATE TABLE workspace_links (
  id TEXT PRIMARY KEY,
  source_workspace_id TEXT NOT NULL,
  target_workspace_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  weight REAL NOT NULL DEFAULT 1.0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  client_rev INTEGER NOT NULL DEFAULT 1,
  client_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0,
  CHECK (source_workspace_id <> target_workspace_id)
);
CREATE INDEX idx_workspace_links_seq ON workspace_links(seq);

-- 4. Workspace canvas nodes (AI branch / free note / parallel timeline task)
CREATE TABLE nodes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ai_branch', 'note', 'timeline_task')),
  parent_id TEXT,
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  width REAL NOT NULL DEFAULT 360,
  height REAL,
  title TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  source_selection_json TEXT,
  timeline_json TEXT,
  ai_meta_json TEXT,
  collapsed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  client_rev INTEGER NOT NULL DEFAULT 1,
  client_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_nodes_ws ON nodes(workspace_id, deleted_at);
CREATE INDEX idx_nodes_seq ON nodes(seq);

-- 5. Workspace canvas edges (branch DAG & cross-branch links)
CREATE TABLE edges (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source_node_id TEXT NOT NULL,
  target_node_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('branch', 'cross_link')),
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  client_rev INTEGER NOT NULL DEFAULT 1,
  client_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0,
  CHECK (source_node_id <> target_node_id)
);
CREATE INDEX idx_edges_ws ON edges(workspace_id, deleted_at);
CREATE INDEX idx_edges_seq ON edges(seq);

-- 6. Model provider profiles (zero plaintext API keys in D1)
CREATE TABLE provider_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  adapter_kind TEXT NOT NULL CHECK (
    adapter_kind IN ('openai_compat', 'anthropic', 'gemini', 'openrouter_oauth', 'local_cli')
  ),
  base_url TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  config_json TEXT NOT NULL DEFAULT '{}',
  encrypted_secret TEXT,
  sync_scope TEXT NOT NULL DEFAULT 'cloud' CHECK (sync_scope IN ('cloud', 'local_only')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  client_rev INTEGER NOT NULL DEFAULT 1,
  client_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_provider_profiles_seq ON provider_profiles(seq);

-- 7. Push idempotency deduplication table
CREATE TABLE sync_ops_seen (
  op_id TEXT PRIMARY KEY,
  applied_seq INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sync_ops_seen_created_at ON sync_ops_seen(created_at);
