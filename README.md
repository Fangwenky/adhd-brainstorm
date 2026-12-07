# ADHD-Brainstorm

Infinite branching canvas and living knowledge network for parallel AI learning and time planning — Web + Desktop synced on your own Cloudflare.

无限分支画布与活知识网络，面向并行 AI 学习与时间规划——Web 与桌面端，基于你自己的 Cloudflare 同步运行。

> **Status / 状态**: Early active development (monorepo and worker scaffold). / 早期积极开发中（当前为 Monorepo 与 Cloudflare Worker 基础脚手架）。

## Workspace Layout / 目录结构

- `apps/web` — React 19 + TypeScript + Vite web application
- `apps/api` — Cloudflare Worker API skeleton (Hono + TypeScript)
- `packages/shared` — Shared types and version constants
- `migrations` — Reserved directory for Cloudflare D1 SQL migrations
- `wrangler.toml` — Cloudflare Worker + Static Assets + D1 configuration skeleton

## Commands / 常用命令

Requires Node.js >= 22 and pnpm (`packageManager` in `package.json`).

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
