# ADHD-Brainstorm

Infinite branching spatial canvas and living knowledge network for parallel AI learning and time planning — Local-First, BYOK multi-model streaming, and single-owner Cloudflare D1 sync.

面向并行 AI 学习与时间规划的黑白极简空间画布与活知识网络——Local-First 本地优先、多模型真并发流式分叉、单主人 Cloudflare D1 私有云同步。

---

## Screenshots / 界面预览

### 1. Macro Knowledge Atlas (Paper Theme & Cloud Sync) / 纸白总图谱与云端同步

![Paper-white macro knowledge atlas and cloud sync status](assets/screenshots/atlas-paper-sync.png)

_Paper-white macro knowledge atlas showing topic clusters, hover proximity labels, and synced cloud status (`已同步`) in the bottom toolbar. / 纸白主题宏观总图谱，展示主题节点星团、悬停邻近标签与底部工具栏的云端同步状态（`已同步`）。_

### 2. Child Workspace & Multi-Model BYOK Drawer / 子画布与多模型并发抽屉

![Child workspace with multi-model concurrent streaming and BYOK / OpenRouter PKCE drawer](assets/screenshots/workspace-models-drawer.png)

_Child workspace with branching multi-model cards, inline timeline tasks, and the BYOK / OpenRouter PKCE configuration drawer (keys stay in local `local_secrets` by default, with optional Worker CORS proxy and AES-256-GCM cross-device key sync). / 子画布分叉卡片、内联时间线任务与模型配置抽屉（支持 BYOK 与 OpenRouter PKCE，API Key 默认仅存本机 `local_secrets`，可选 Worker CORS 代理与 AES-256-GCM 跨设备加密同步）。_

### 3. Single-Owner Cloudflare D1 Cloud Sync Drawer / 单主人 D1 云端同步抽屉

![Single-owner Cloudflare D1 cloud sync drawer](assets/screenshots/workspace-sync-drawer.png)

_Single-owner Cloudflare D1 incremental sync drawer showing sync status, pending changes, server cursor (`seq`), last sync time, and optional custom Worker URL. / 单主人 Cloudflare D1 增量同步抽屉，实时显示同步状态、待推变更、服务端游标、上次同步时间与可选自定义 Worker 地址。_

### 4. Starfield Dark Theme Workspace / 星图暗色全功能工作区

![Starfield dark theme full-featured workspace](assets/screenshots/workspace-star-theme.png)

_Starfield dark theme full-featured child workspace with concurrent SSE streams, personal notes, inline timeline tracking, and per-card actions (follow-up, 1-to-N fork, retry, model switch, cross-link, merge). / 星图暗色全功能子画布，完整呈现多模型并发流、个人笔记、内联时间线与单卡操作（追问、分叉×N、重试、换模型、关联、汇聚）。_

---

## Core Capabilities / 核心能力

- **Pure B&W Spatial Canvas / 纯黑白物理空间画布**
  - **Atlas Macro Overview**: Displacement-coupled spring network, hover proximity labels, drag wave propagation, and topological-lagged rotation.
  - **Portal Flip Transition**: Smooth continuous transition into any topic's infinite child workspace (`Esc` or pinch-out over-pull returns to Atlas).
  - **3-Layer Semantic Zoom (LOD)**: Near (reading & editing, physics locked for zero text jitter) ↔ Mid (title + summary + skeleton) ↔ Far (Canvas 2D shape-coded network: ● AI, ○ Note, ■ Timeline).
  - **Paper Light & Starfield Dark Themes**: Strict 3-layer semantic token architecture with zero hardcoded colors.
- **Parallel AI Branching & Real Multi-Model Streaming / 并行分叉与多模型并发流**
  - Text-selection floating bar (`追问分支 1` / `另开问题 2` / `转待办 3`), `1-to-N` parallel forking, cross-branch weak links (`cross_link`), and DAG-validated multi-parent convergence (`Merge` with cycle detection and deduplicated ancestor context).
  - Native BYOK streaming adapters (`openai_compat`, `anthropic`, `gemini`) + official **OpenRouter PKCE (S256) OAuth** + optional Worker CORS proxy (`/api/proxy/stream` with SSRF protection).
  - 6-concurrent FIFO stream pool with independent per-card **Stop**, **Retry**, model switching, and collapsible reasoning (`thinking`).
  - Zero-config **Demo** fallback mode on first visit so you can explore immediately before adding an API key.
- **Local-First Persistence & Single-Owner Cloud Sync / 本地优先与个人私有云同步**
  - Instant 0ms persistence in browser IndexedDB (with automatic in-memory fallback) and reload durability.
  - Optional self-hosted Cloudflare Worker + D1 incremental sync (`/api/auth/*`, `/api/sync/push`, `/api/sync/pull`, `/api/sync/snapshot`) with deterministic LWW conflict resolution and tombstone non-resurrection.
  - API keys stay local (`local_secrets`) by default; opt-in cross-device key sync uses client-side **PBKDF2-SHA256 + AES-256-GCM** encryption so Cloudflare D1 never sees plaintext secrets.
- **Parallel Timeline Tasks & Markdown Export / 并行时间线任务与 Markdown 导出**
  - Inline timeline task editing (add, edit title/ratios, cycle `todo → doing → done`, delete).
  - Pure-frontend Obsidian-compatible `.md` export for both the active child workspace (deterministic DAG topological order) and the full macro atlas.

> Desktop shell (Tauri v2 + native local CLI bridge) is planned for Phase 2 and is not part of this release.

---

## Self-Host Free on Cloudflare (Zero Edit · Zero R2 · Zero Credit Card)

Deploy your own single-owner Cloudflare Worker + free D1 instance with **zero edits to `wrangler.toml`** (guaranteeing zero upstream sync merge conflicts forever):

```sh
pnpm install --frozen-lockfile && pnpm build
pnpm exec wrangler login && pnpm deploy:cloudflare
```

- Zero-edit Fork + Cloudflare Workers Builds / CLI guide: **[`docs/deploy-cloudflare.md`](./docs/deploy-cloudflare.md)**
- One-paste prompt for Claude Code / Codex / Antigravity / Cursor: **[`docs/deploy-with-ai.md`](./docs/deploy-with-ai.md)**

---

## Workspace Layout / 目录结构

- `packages/shared` — Shared domain schema, DAG topology & prompt assembly, sync protocol, model contracts, and theme tokens
- `apps/web` — React 19 + TypeScript + Vite SPA (spatial canvas, Local-First storage, SyncEngine, StreamCoordinator, drawers, Markdown export)
- `apps/api` — Single Cloudflare Worker (Hono `/api/auth/*`, `/api/sync/*`, `/api/proxy/stream` + Static Assets SPA fallback)
- `migrations/0001_init.sql` — Cloudflare D1 SQLite schema
- `scripts/deploy-cloudflare.mjs` — Zero-edit Cloudflare D1 auto-provision, remote migration, and Worker deploy engine
- `wrangler.toml` — Single-Worker Static Assets + D1 template configuration (zero R2 bindings, never edited by forks)
- `.github/workflows/sync-upstream.yml` — Weekly & manual upstream sync workflow for personal forks

---

## Local Development / 本地开发

Requires **Node.js >= 22** and **pnpm** (`packageManager` in `package.json`).

```sh
pnpm install
pnpm --filter @adhd-brainstorm/web dev
```

### Verification Commands / 校验与构建命令

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm deploy:cloudflare:dry-run
```

---

## License

[MIT](./LICENSE)
