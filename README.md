# ADHD-Brainstorm

Infinite branching spatial canvas and living knowledge network for parallel AI learning and time planning — Local-First, BYOK multi-model streaming, and single-owner Cloudflare D1 sync.

面向并行 AI 学习与时间规划的黑白极简空间画布与活知识网络——Local-First 本地优先、多模型真并发流式分叉、单主人 Cloudflare D1 私有云同步。

---

## Screenshots / 界面预览

### 1. Atlas Overview / 主页 Atlas

![Atlas overview with card summaries, semantic zoom LOD, and top-left search bar](assets/screenshots/v02-atlas.png)

_Atlas home view with inline workspace summaries, semantic zoom LOD dot-to-card transitions, and the top-left global search bar. / 主页 Atlas（带卡片简介、缩放 LOD 圆点/卡片过渡与左上角搜索栏）。_

### 2. Child Workspace & Root-Node Groups / 子画布工作台

![Child workspace with left root-node connected group sidebar and AI Plan A collapsible key points](assets/screenshots/v02-workspace-groups.png)

_Child workspace with the left root-node connected group sidebar, AI Plan A collapsible key points, and safe React Markdown rendering. / 子画布工作台（左侧根节点连通群边栏 + AI 方案 A 要点折叠与安全 Markdown）。_

### 3. Edit Mode & Table Card / 编辑态与表格卡片

![Edit mode with 480px Chinese table card and auto-opening right inspector sidebar](assets/screenshots/v02-edit-table.png)

_Edit mode with a 480px Chinese table card and the right-side card-kind switcher & property inspector that slides open automatically during editing. / 编辑态与表格卡片（480px 中文表格卡 + 随编辑态自动滑出的右侧形态切换与属性边栏）。_

### 4. Unified Settings Center / 统一设置中心

![Unified 5-tab settings center covering models, sync, canvas defaults, appearance, and data](assets/screenshots/v02-settings.png)

_Unified 5-tab Settings Center (`⌘,`) covering Models & Prompt Caching, Sync & Security, per-workspace default card kinds, Appearance, and Data management. / 统一设置中心（5 个 Tab 涵盖模型与 Prompt Caching、同步与安全、每画布默认卡片类型、外观与数据管理）。_

---

## Core Capabilities (v0.2) / 核心能力

- **Pure B&W Spatial Canvas & Atlas / 纯黑白物理空间画布与总图谱**
  - **Atlas Macro Overview & Inline Summaries**: Floating document cards with inline editable summaries (`max 120 chars`), optional subtle 1.5px breathing drift, displacement-coupled links, and **Zoom-to-Dive** (`1.8×..2.4×` over a workspace card smoothly dives into the child workspace; returning caps Atlas zoom `<= 1.4×`).
  - **3-Stage Semantic Zoom (LOD) with Hysteresis**: Near (reading & editing, zero text jitter) ↔ Mid (title + summary + skeleton) ↔ Far (Canvas 2D shape-coded network: `●` AI, `○` Note, `⊞` Table, `■` Timeline, with 1px ink ring on root nodes).
  - **Unified Interaction Rule**: Single-click selects or drags cards directly, double-click enters edit mode (`Esc` exits edit mode cleanly without leaving the workspace), double-click blank canvas spawns the workspace's default card kind (blank cards auto-clean without polluting storage or sync outbox), magnetic edge hotspot (`-4..+8px`, 60ms dwell) connects cards, and hover midpoint `×` disconnects with Tombstone-safe `⌘Z` Undo.
  - **Paper Light & Starfield Dark Themes**: Strict 3-layer semantic token architecture with zero hardcoded colors and zero `dangerouslySetInnerHTML`.
- **Top-Left Global SearchBar (`/` / `⌘K`) / 全局即时搜索**
  - Searches across all workspaces and cards (titles, prompts, summaries, notes, table cells, timeline tasks) with keyboard navigation, cross-workspace jump, camera fly-to, and 2× pulse highlight.
- **Left Group & Node Sidebar (`⌘\` / `Ctrl+\`) / 左侧群与节点侧边栏**
  - Collapsed by default; supports **Floating mode** (auto-closes on blank canvas click) and **Pin mode** (reserves `288px` left viewport and shifts camera center smoothly).
  - **Workspace `群 / 节点` Dual View**: Automatically groups connected components around `isRoot` nodes (7px solid ink diamond `◆`), displays unrooted connected components with earliest-node tentative naming (`暂以最先创建的节点命名`) and isolated nodes, collapses list-only via chevrons, supports hover group highlighting (emphasizes group cards & intra-group edges while dimming others to `0.45` with zero per-frame React re-renders), flat spatial node list with 4-kind filter pills, and inline root toggling.
  - **Atlas Mode**: Lists all active workspaces with card counts and summary snippets for instant fly-to & pulse.
- **Right Editing Inspector Sidebar / 右侧编辑检查器**
  - Auto-appears ONLY when a card enters edit mode (never on single-click select), automatically pans the camera left if the edited card would be occluded, and isolates clicks so editing is never accidentally dismissed.
  - **4-Kind In-Place Lossless Conversion**: Convert any card between `● AI 问答`, `○ 笔记`, `⊞ 表格`, and `■ 时间线` while preserving `node.id`, coordinates, edges, `isRoot`, and sidecar data — with an `abortAndWait` race guard on active AI/table streams, clean transient blank-card handling, and `⌘Z` Undo.
  - **Per-Kind Controls**: Root node switch (`设为根节点`), AI model switcher / `要点`↔`完整` default display / Retry / Resend / Fork, Table dimensions / focused-cell `+ 行` `+ 列` `− 行` `− 列` / AI table generation, Note character & line counts, Timeline range presets (`本周` / `两周` / `本月`) + lane & quick task add, and subtle monochrome `删除卡片`.
- **AI Plan A, Prompt Caching & Table Card / AI 要点折叠、提示词缓存与表格卡**
  - **AI Plan A**: Streaming key-points collapse (`要点`) + expandable safe React Markdown (`完整`, zero `dangerouslySetInnerHTML`), inline prompt editing (`原地重发` / `分叉新答`), text-selection floating bar (`追问分支 1` / `另开问题 2` / `转待办 3`), `1-to-N` parallel forking, and 6-concurrent FIFO stream pool with independent Stop/Retry/model switch and collapsible reasoning (`thinking`).
  - **Provider Prompt Caching**: Built-in cache-control support (Anthropic / OpenAI / Gemini) with `· 已缓存` badge and toggle in `设置 → 模型`.
  - **Table Card (`table`)**: Spreadsheet-like keyboard cell navigation (Tab/Enter/Arrows, two-stage `Esc`), boundary `+` row/column add, and AI streaming table generation.
  - **BYOK + OpenRouter PKCE + Demo Fallback**: Native `openai_compat`, `anthropic`, `gemini` adapters, OpenRouter PKCE (S256) OAuth, optional Worker CORS proxy (`/api/proxy/stream`), and zero-config Demo mode.
- **Unified 5-Tab Settings Center (`⌘,` / `Ctrl+,`) / 统一 5 标签设置中心**
  - Single bottom-right circular gear button (with `6px` ink dot alert badge for sync errors or vault unlock):
    1. **模型 (`models`)**: BYOK Providers, OpenRouter PKCE, AES-256-GCM E2EE key sync, and **Prompt Caching** toggle.
    2. **同步与安全 (`sync`)**: Cloudflare Worker URL, owner password setup/login/change, diagnostics, and manual sync.
    3. **画布 (`canvas`)**: Per-workspace `defaultCardKind` (immediately updates bottom-left `+ {默认类型}` dock & blank-canvas double-click), new-workspace default card kind, and inline editing of all workspaces' titles, summaries, and default card kinds.
    4. **外观 (`appearance`)**: `纸白` / `星图` theme, `完整` / `减弱` motion preference, and Atlas floating drift toggle (`主页文档卡漂浮`).
    5. **数据 (`data`)**: Pure-frontend Markdown (`.md`) & JSON (`.json`) export for current workspace or full atlas, blank workspace creation, and inline-confirmed demo dataset reset.
- **Local-First Persistence & Single-Owner Cloud Sync / 本地优先与个人私有云同步**
  - Instant 0ms persistence in browser IndexedDB (with automatic in-memory fallback) and reload durability.
  - Optional self-hosted Cloudflare Worker + D1 incremental sync (`/api/auth/*`, `/api/sync/push`, `/api/sync/pull`, `/api/sync/snapshot`) with deterministic LWW conflict resolution and tombstone non-resurrection.
  - API keys stay local (`local_secrets`) by default; opt-in cross-device key sync uses client-side **PBKDF2-SHA256 + AES-256-GCM** encryption so Cloudflare D1 never sees plaintext secrets.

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

- `packages/shared` — Shared domain schema (v0.2 4-kind nodes, workspaces, groups, lossless conversion), DAG topology & prompt assembly, sync protocol, model contracts, and theme tokens
- `apps/web` — React 19 + TypeScript + Vite SPA (spatial canvas, SearchBar, LeftGroupSidebar, RightInspectorSidebar, 5-tab SettingsModal, TableCard, Local-First storage, SyncEngine, StreamCoordinator, Markdown/JSON export)
- `apps/api` — Single Cloudflare Worker (Hono `/api/auth/*`, `/api/sync/*`, `/api/proxy/stream` + Static Assets SPA fallback)
- `migrations/` — Cloudflare D1 SQLite migrations (`0001_init.sql`, `0002_v02_schema.sql`)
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
