# Deploy ADHD-Brainstorm with an AI Coding Agent

Copy and paste the prompt below into **Claude Code**, **Codex CLI**, **Antigravity**, or **Cursor** to automate your personal zero-edit Cloudflare D1 + Cloudflare Workers deployment end-to-end (**Zero R2 · Zero Credit Card · Zero Tracked File Edits**).

将下方标准提示词直接复制给 **Claude Code / Codex CLI / Antigravity / Cursor**，即可让 AI 助手带你 2 分钟完成个人 Fork + Cloudflare D1 + 单 Worker 私有部署（零 R2、无需绑卡、零修改仓库文件）。部署完成后首次打开网址填一次账号密码，之后任意浏览器登录即可自动实时全量同步。

---

## Ready-to-Copy Prompt (English / 中文通用)

```text
Help me deploy my own private instance of ADHD-Brainstorm (https://github.com/Fangwenky/adhd-brainstorm) on Cloudflare Workers Free + D1 Free (strictly zero R2, zero credit card, and zero edits to tracked repository files).

Follow these exact steps and confirm with me before any destructive or account-level action:

1. Check prerequisites in my terminal:
   - Verify `git`, `gh`, `node` (>= 22), `pnpm`, and `pnpm exec wrangler --version`.
   - Check `gh auth status` and `pnpm exec wrangler whoami`; if I am not logged in, guide me through `gh auth login` or `pnpm exec wrangler login`.

2. Fork & clone (edit ZERO tracked files):
   - Fork `Fangwenky/adhd-brainstorm` into my GitHub account (or use my existing fork if already forked) and clone it locally.
   - Run `pnpm install --frozen-lockfile && pnpm build`.
   - Do NOT edit `wrangler.toml` or commit any database IDs, R2 bindings, Durable Objects, or secrets.

3. Verify locally with dry-run:
   - Run `pnpm deploy:cloudflare:dry-run` and confirm it bundles `apps/web/dist`, binds only `env.DB` and `env.ALLOWED_ORIGINS` (zero R2, zero Durable Objects), and leaves `git status` completely clean.

4. One-command zero-edit deploy:
   - Run `pnpm deploy:cloudflare` (optional env overrides if I ask: `ADHD_WORKER_NAME`, `ADHD_D1_DATABASE_NAME`, `ADHD_D1_DATABASE_ID`, `ADHD_ALLOWED_ORIGINS`; optional pre-seeded credentials via `--username` / `--password` or `OWNER_USERNAME` / `OWNER_PASSWORD` pushed strictly over `wrangler secret put` stdin).
   - This automatically resolves or creates the Cloudflare D1 database, applies remote SQL migrations (`migrations/`, including `0003_v03_sync_settings.sql`) non-interactively, and deploys the Worker + Static Assets using a temporary gitignored config that is cleaned up automatically.
   - Verify `git status` is clean (zero modified tracked files and zero leftover `wrangler.deploy.*.toml` files) and report my deployed `https://*.workers.dev` URL.

5. Post-deploy verification & handover:
   - Probe `GET <my-worker-url>/api/auth/status` to confirm `initialized`, `authenticated`, and `hasUsername` JSON responds cleanly.
   - Give me my live `<my-worker-url>` and tell me:
     "首次打开网址填写账号密码，之后任意浏览器登录即可自动实时全量同步" — opening the URL shows the first-time setup card where I set my username + password once. From then on, logging into any browser automatically syncs all canvases, settings (`user_settings`), and client-side E2EE model API keys (derived from my login password as a non-extractable Web Crypto key — no second vault passphrase needed!).
   - Remind me that because my fork edited zero tracked files, enabling `.github/workflows/sync-upstream.yml` in my GitHub fork's Actions tab (with **Settings → Actions → General → Workflow permissions** set to **Read and write permissions** + **Allow GitHub Actions to create and approve pull requests**) keeps my fork synced cleanly with zero merge conflicts.
```

---

## Security Reminders

- Never paste your personal AI API keys, `CLOUDFLARE_API_TOKEN`, or owner password into git commits or `wrangler.toml`.
- Model API keys are automatically encrypted client-side with AES-256-GCM using a non-extractable `CryptoKey` derived from your login password (`PBKDF2-SHA256`) before uploading to D1 — Cloudflare D1 never sees plaintext API keys.
- If you want zero-CLI auto-deploy on every upstream sync, connect your unmodified Fork to Cloudflare Workers Builds using Build command `pnpm install --frozen-lockfile && pnpm build` and Deploy command `pnpm deploy:cloudflare` — see [`docs/deploy-cloudflare.md`](./deploy-cloudflare.md).
