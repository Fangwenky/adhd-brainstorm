-- migrations/0002_v02_schema.sql
-- ADHD-Brainstorm v0.2 lossless schema evolution (zero R2, 100% preserves existing rows & meta)

-- 1. Workspace per-canvas default card kind (in-place ALTER; existing rows default to 'ai_branch')
ALTER TABLE workspaces
  ADD COLUMN default_card_kind TEXT NOT NULL DEFAULT 'ai_branch'
  CHECK (default_card_kind IN ('ai_branch', 'note', 'table', 'timeline_task'));

-- 2. Rebuild nodes table to relax kind CHECK to include 'table' and add table_json & is_root
CREATE TABLE nodes_v02 (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ai_branch', 'note', 'table', 'timeline_task')),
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
  table_json TEXT,
  is_root INTEGER NOT NULL DEFAULT 0 CHECK (is_root IN (0, 1)),
  collapsed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  client_rev INTEGER NOT NULL DEFAULT 1,
  client_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0
);

INSERT INTO nodes_v02 (
  id, workspace_id, kind, parent_id, x, y, width, height,
  title, prompt, content, summary, source_selection_json,
  timeline_json, ai_meta_json, table_json, is_root, collapsed,
  created_at, updated_at, deleted_at, client_rev, client_id, seq
)
SELECT
  id, workspace_id, kind, parent_id, x, y, width, height,
  title, prompt, content, summary, source_selection_json,
  timeline_json, ai_meta_json, NULL, 0, collapsed,
  created_at, updated_at, deleted_at, client_rev, client_id, seq
FROM nodes;

DROP TABLE nodes;
ALTER TABLE nodes_v02 RENAME TO nodes;

CREATE INDEX idx_nodes_ws ON nodes(workspace_id, deleted_at);
CREATE INDEX idx_nodes_seq ON nodes(seq);
