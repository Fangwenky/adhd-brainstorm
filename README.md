# ADHD-Brainstorm

Infinite branching spatial canvas and living knowledge network for parallel AI learning and time planning — Local-First, BYOK multi-model streaming, and single-owner Cloudflare D1 sync.

面向并行 AI 学习与时间规划的黑白极简空间画布与活知识网络——Local-First 本地优先、多模型真并发流式分叉、单主人 Cloudflare D1 私有云同步。

---

## Screenshots / 界面预览

### 1. Same-Origin AuthGate / 同源账号密码登录门禁

![Same-origin AuthGate first-time setup card with 30-day session and local-only trial option](assets/screenshots/v03-authgate.png)

_Same-origin first-time account & password gate with a pure monochrome card, 30-day persistent login, and local-only trial entry. / 同源部署首次账号密码登录门禁（纯黑白极简卡片，支持 30 天保持登录与「暂不同步，仅本地试用」）。_

### 2. Atlas Single-Zone Editing / 主页 Atlas 单区双击编辑

![Atlas home view with fixed 280px single-zone H1 title and summary editing, key hints, and top-left search bar](assets/screenshots/v03-atlas-edit.png)

_Atlas home view with double-click single-zone editing for both H1 title and summary (`280px` fixed edit frame), shortcut hints, and the top-left search bar. / 主页 Atlas 单区双击同时编辑 H1 标题与简介（固定 280px 编辑态、键位提示与左上搜索栏）。_

### 3. Single-Zone First-Line H1 Markdown Editing / 子画布单区 Markdown 首行 H1 编辑

![Child workspace single-zone Markdown editing with lazy-loaded CodeMirror 6, right inspector sidebar, and top-right sync status auto-avoidance](assets/screenshots/v03-note-md.png)

_Child workspace single-zone Markdown editing with automatic first-line H1 bolding, lazy-loaded CodeMirror 6, auto-opening right inspector, and top-right sync indicator avoidance. / 子画布单区 Markdown 首行 H1 加粗编辑（懒加载 CodeMirror 6、右侧检查器与右上实时同步微状态自动避让）。_

### 4. Cross-Device Realtime Sync & Settings / 跨设备实时全量同步与设置

![Starfield dark theme with streamlined Sync and Security settings tab showing live sync status](assets/screenshots/v03-sync-settings.png)

_Cross-device realtime full sync in the Starfield dark theme with the streamlined Sync & Security settings tab. / 跨设备实时全量同步（星图深色主题与精简版「同步与安全」设置页）。_

### 5. Child Workspace & Root-Node Groups / 子画布与根节点群边栏

![Child workspace with left root-node connected group sidebar and AI Plan A collapsible key points](assets/screenshots/v02-workspace-groups.png)

_Child workspace with the left root-node connected group sidebar, AI Plan A collapsible key points, and safe React Markdown rendering. / 子画布工作台（左侧根节点连通群边栏 + AI 方案 A 要点折叠与安全 Markdown）。_

### 6. Table Card & Right Conversion Inspector / 表格卡片与形态切换检查器

![Edit mode with 480px Chinese table card and auto-opening right kind-conversion inspector sidebar](assets/screenshots/v02-edit-table.png)

_Edit mode with a 480px Chinese table card and the right-side card-kind switcher & property inspector that opens automatically during editing. / 编辑态与表格卡片（480px 中文表格卡 + 随编辑态自动滑出的右侧形态切换与属性边栏）。_

---

## Core Capabilities (v0.3) / 核心能力

- **Unified First-Line H1 Markdown Editing (Lazy CodeMirror 6) / 统一首行 H1 单区 Markdown 编辑**
  - **First-Line H1 Contract**: Across Atlas workspace cards, notes, tables, and timelines, line 0 is always the bold H1 title (whether or not you type `# `), with fenced code block and GFM table guards so raw code/tables on line 0 are never misclassified as titles.
  - **Lazy-Loaded CodeMirror 6 Core**: `@codemirror/state`, `@codemirror/view`, and `@codemirror/commands` load strictly on demand via dynamic `import()` when entering edit mode (isolated async chunk — zero initial bundle overhead), with CJK IME composition safety, dimmed Markdown syntax markers, plain-text paste, and double-click caret placement (`posAtCoords`).
  - **Atlas Double-Click Unified Card Editing**: Double-clicking an Atlas workspace card (or blank Atlas space) opens a `280px` single-zone editor for both title and summary (`↵` newline, `⌘↵` / `Esc` / outside click saves & exits with `⌘Z` undo; zooming below `0.60` dot threshold auto-saves & exits).
  - **Unified Card Headers & Zero-XSS Browse Mode**: NoteCard removes the separate title `<input>` and renders browse mode through zero-dependency `SafeMarkdown` (zero `dangerouslySetInnerHTML`); Table and Timeline cards share unified `16px / 1.45 / 600` headers with optional inline descriptions; Markdown exports automatically prefix `# ` when needed.
- **Same-Origin AuthGate, Realtime Sync & Single-Passphrase E2EE / 同源极简登录、准实时同步与单口令加密**
  - **Same-Origin AuthGate**: On self-hosted Cloudflare deployments, a pure B&W `360px` card handles first-time setup (`username + password`), daily login, and legacy password-only upgrades — with a 300ms anti-flash probe, fixed 30-day session, and a secondary **"暂不同步，仅本地试用"** entry. Static/local-only runs never block.
  - **Top-Right Minimal Sync Indicator**: Normally a quiet `6px` dot (revealing `"同步中…"` only when active sync exceeds `800ms`), escalating cleanly to clickable monochrome capsules on offline, auth-required, or sync-error states, with a `260px` detail popover and no redundant "Sync Now" button.
  - **Near-Realtime Multi-Device + Multi-Tab Sync**: `280ms` outbox push debounce, `4s` visibility-gated pull (with D1 single-row `cursor >= headSeq` short-circuit), `0ms` same-browser `BroadcastChannel` sync, and non-interrupting `busyIds` / `deferredHydration` guards so remote pulls never overwrite cards while you edit, drag, or stream.
  - **Full Settings Sync & Single-Passphrase Web Crypto E2EE**: Syncs all preferences (`user_settings`: theme, Prompt Caching, default card kinds, motion & float preferences, default model) alongside canvases. Model API keys are encrypted client-side with a non-extractable AES-256-GCM `CryptoKey` derived from your login password (with atomic password-change re-encryption and a one-time migration card for legacy v0.2 vault keys).
- **Pure B&W Spatial Canvas & Atlas / 纯黑白物理空间画布与总图谱**
  - **Atlas Macro Overview & Zoom-to-Dive**: Floating document cards with inline editable titles & summaries, optional subtle 1.5px breathing drift, displacement-coupled links, and **Zoom-to-Dive** (`1.8×..2.4×` over a workspace card smoothly dives into the child workspace; returning caps Atlas zoom `<= 1.4×`).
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
  - Clean bottom-right circular gear button (sync status lives in the dedicated top-right indicator):
    1. **模型 (`models`)**: BYOK Providers, OpenRouter PKCE, automatic login-password E2EE key sync (with one-time v0.2 legacy key migration card), and **Prompt Caching** toggle.
    2. **同步与安全 (`sync`)**: Account management (`username` set/update), read-only live sync status, atomic password change, logout (with optional local data wipe), and collapsed `▸ 高级` service URL.
    3. **画布 (`canvas`)**: Per-workspace `defaultCardKind` (immediately updates bottom-left `+ {默认类型}` dock & blank-canvas double-click), new-workspace default card kind, and inline editing of all workspaces' titles, summaries, and default card kinds.
    4. **外观 (`appearance`)**: `纸白` / `星图` theme, `完整` / `减弱` motion preference, and Atlas floating drift toggle (`主页文档卡漂浮`).
    5. **数据 (`data`)**: Pure-frontend Markdown (`.md`) & JSON (`.json`) export for current workspace or full atlas, blank workspace creation, and inline-confirmed demo dataset reset.

---

## Native Clients (macOS / Windows / Android) / 三端原生客户端

ADHD-Brainstorm ships unified **macOS** (`.dmg`), **Windows** (`-setup.exe`), and **Android** (`.apk`) native clients built with **Tauri v2**, sharing 100% of the Web spatial canvas core and a single Rust zero-CORS SSE streaming core:

- **4-Platform Realtime Sync + Local-First Offline**: Connect your personal Cloudflare Worker once to sync canvases, settings, and E2EE model keys across Web, macOS, Windows, and Android — or start offline immediately and merge local canvases later.
- **Zero-CORS BYOK Direct Streaming**: Stream directly from OpenAI, Anthropic, Gemini, OpenRouter, or local/LAN **Ollama** via the Rust `reqwest` backend without browser CORS limits.
- **Platform-Native Polish**: macOS Overlay titlebar + native menu bar (`⇧⌘L` theme toggle, `⌘Q` close-sync guard), Windows frameless monochrome caption bar + WebView2 NSIS installer, and Android Edge-to-Edge insets + zero-flash Splash + layered hardware Back navigation.

Full architecture, first-run installation instructions (`xattr -cr`, SmartScreen, Android sideload), and code-signing Secrets reference: **[`docs/native-clients.md`](./docs/native-clients.md)**.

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

- `packages/shared` — Shared domain schema (4-kind nodes, workspaces, groups, lossless conversion, bidirectional first-line H1 Markdown contract), DAG topology & prompt assembly, sync protocol (`user_settings` + 5 core entities), model contracts, and theme tokens
- `apps/web` — React 19 + TypeScript + Vite SPA (spatial canvas, lazy-loaded CodeMirror 6 unified Markdown editor, AuthGateModal, NativeConnectGate, SyncStatusIndicator, SearchBar, LeftGroupSidebar, RightInspectorSidebar, 5-tab SettingsModal, TableCard, Local-First storage, single-passphrase Web Crypto E2EE, SyncEngine, BroadcastChannel tab sync, StreamCoordinator, PlatformBridge & platform shells, Markdown/JSON export)
- `apps/native` — Tauri v2 unified native client workspace (shared Rust zero-CORS SSE streaming & secure storage core, macOS Overlay/menu shell, Windows frameless NSIS config, Android deterministic Gradle/Kotlin patches)
- `apps/api` — Single Cloudflare Worker (Hono `/api/auth/*`, `/api/sync/*`, `/api/proxy/stream` + Static Assets SPA fallback)
- `migrations/` — Cloudflare D1 SQLite migrations (`0001_init.sql`, `0002_v02_schema.sql`, `0003_v03_sync_settings.sql`)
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
