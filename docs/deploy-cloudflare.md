# Deploy ADHD-Brainstorm on Cloudflare (Zero-Edit Guide)

> **Zero R2 · Zero Credit Card · Zero Upstream Sync Conflicts**: ADHD-Brainstorm stores all canvas graphs, synced settings (`user_settings`), and client-encrypted model key envelopes strictly in **Cloudflare D1** (Free Tier) and serves both the SPA and `/api/*` from a single **Cloudflare Worker** (Free Tier). The built-in `pnpm deploy:cloudflare` engine automatically resolves or creates your D1 database, applies remote SQL migrations (`0001`–`0003`), and deploys using a temporary gitignored config — so you edit **zero** tracked files in your Fork (including `wrangler.toml`).

---

## Prerequisites

- A free [GitHub](https://github.com) account
- A free [Cloudflare](https://dash.cloudflare.com) account (no credit card required for Workers Free + D1 Free)
- For Method B (local CLI): Node.js >= 22 and `pnpm`

---

## Method A — Cloudflare Workers Builds Online (Zero Local CLI, Zero File Edits)

1. **Fork the repository**: Open [Fangwenky/adhd-brainstorm](https://github.com/Fangwenky/adhd-brainstorm) and click **Fork**. Edit **zero** files — keep `wrangler.toml` completely untouched.
2. **Import your Fork in Cloudflare Workers Builds**:
   - In Cloudflare Dashboard, go to **Compute (Workers) → Workers & Pages → Create → Import a repository** and select your Fork.
   - Configure the build settings (root directory `/`):
     - **Build command**:

       ```sh
       pnpm install --frozen-lockfile && pnpm build
       ```

     - **Deploy command**:

       ```sh
       pnpm deploy:cloudflare
       ```

   - **Permissions note**: Ensure your Cloudflare Workers Builds / API Token permissions include **Workers Scripts (Edit)** and **D1 (Edit)** so `pnpm deploy:cloudflare` can look up or auto-create D1 and apply remote migrations on first deploy.
3. **Click Save and Deploy**:
   - On first deploy, `pnpm deploy:cloudflare` automatically creates the `adhd-brainstorm-db` D1 database (or reuses it if it already exists), applies all SQL migrations in `migrations/` via `wrangler d1 migrations apply DB --remote`, and deploys the single Worker (`apps/api/src/index.ts`) + Static Assets (`apps/web/dist`) without modifying `wrangler.toml`.
4. **Open your URL & create your account**:
   - Open your deployed `https://adhd-brainstorm.<your-subdomain>.workers.dev` URL.
   - On first visit, the centered **创建你的空间** setup card lets you create your username + password once (`POST /api/auth/setup`, 30-day `HttpOnly; Secure; SameSite=Lax` session cookie).
   - From that point on, logging into any browser automatically syncs all canvases, user settings (`theme`, `enablePromptCache`, default card kinds, motion & float preferences), and AES-256-GCM client-encrypted model API keys in near-realtime (`280ms` push debounce, `4s` visible poll, `0ms` same-browser `BroadcastChannel`). You can also click **"暂不同步，仅本地试用"** to try locally first.

---

## Method B — Cloudflare CLI 2-Line Local Deploy (Zero File Edits)

Clone your Fork (or this repo) and deploy in two lines without editing any tracked file:

```sh
pnpm install --frozen-lockfile && pnpm build
pnpm exec wrangler login && pnpm deploy:cloudflare
```

You can also run a local dry-run before deploying (no Cloudflare login or remote D1 calls required):

```sh
pnpm deploy:cloudflare:dry-run
```

> **Supported optional CLI flags**: `--dry-run`, `--no-create` (fail instead of auto-creating a missing D1 database), `--skip-migrations`, `--skip-build`, `--username <value>`, `--password <value>` (optional owner secrets pushed ONLY over `wrangler secret put` stdin — never written to `wrangler.toml` and never echoed to stdout/stderr).
>
> **Security recommendation**: Prefer passing `OWNER_PASSWORD` (and `OWNER_USERNAME`) via environment variables (or interactive `wrangler secret put OWNER_PASSWORD`) rather than the `--password` CLI flag so your password is never recorded in shell history or process listings.

---

## Optional Environment Variables & Worker Secrets

All deploy environment variables are optional — defaults come straight from root `wrangler.toml`:

| Variable                | Scope              | Default / Purpose                                                                                                    |
| ----------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `ADHD_WORKER_NAME`      | Build / Deploy env | Overrides Worker `name` (default: `adhd-brainstorm`)                                                                 |
| `ADHD_D1_DATABASE_NAME` | Build / Deploy env | Overrides D1 `database_name` (default: `adhd-brainstorm-db`)                                                         |
| `ADHD_D1_DATABASE_ID`   | Build / Deploy env | Uses an explicit D1 database UUID directly (skips `d1 list` / `d1 create`)                                           |
| `ADHD_ALLOWED_ORIGINS`  | Build / Deploy env | Overrides `[vars] ALLOWED_ORIGINS` in the temporary deploy config                                                    |
| `OWNER_USERNAME`        | Worker Secret      | Optional bootstrap username pushed via `wrangler secret put OWNER_USERNAME` (stdin)                                  |
| `OWNER_PASSWORD`        | Worker Secret      | Optional bootstrap password pushed via `wrangler secret put OWNER_PASSWORD` (stdin; disables `/api/auth/setup`)      |
| `SESSION_SECRET`        | Worker Secret      | Optional HMAC-SHA256 signing secret (if omitted, the Worker generates & stores a 32-byte secret in D1 on first init) |

Set optional runtime Worker secrets via Wrangler CLI (or Cloudflare Dashboard → Workers → **Settings → Variables and Secrets**):

```sh
pnpm exec wrangler secret put OWNER_USERNAME
pnpm exec wrangler secret put OWNER_PASSWORD
pnpm exec wrangler secret put SESSION_SECRET
```

> **Security note**: Never commit `CLOUDFLARE_API_TOKEN`, `OWNER_USERNAME`, `OWNER_PASSWORD`, `SESSION_SECRET`, or AI API keys into git or `wrangler.toml`. When automating deploys locally, set `OWNER_PASSWORD` via environment variable instead of `--password` CLI arguments to avoid shell history leakage.

---

## Upgrading an Existing v0.1 / v0.2 Deployment (100% Zero Data Loss)

- Running `pnpm deploy:cloudflare` applies additive migration `0003_v03_sync_settings.sql` without touching any existing tables or passwords.
- Existing deployments with a master password but no username stay 100% unlocked: opening the URL shows the password-only login card, and after login a one-time bottom-center prompt lets you optionally add a username.
- If you previously encrypted model API keys with a separate v0.2 vault passphrase, **设置 (`⌘,`) → 模型** displays a one-time **"迁移模型 Key"** card to upgrade them to your login password automatically.

---

## Optional Custom Domain & Conflict-Free Upstream Auto-Sync

- **Custom Domain**: In Cloudflare Dashboard → Workers → `adhd-brainstorm` → **Settings → Domains & Routes**, bind your own domain (e.g., `brain.example.com`). Web access stays same-origin with zero CORS issues.
- **Cross-Origin Frontend / Desktop Client (`ALLOWED_ORIGINS`)**: Set `ADHD_ALLOWED_ORIGINS` in Workers Builds environment variables (or configure `ALLOWED_ORIGINS` in Cloudflare Dashboard → Workers → **Settings → Variables and Secrets**) with a comma-separated origin list (e.g., `tauri://localhost,http://tauri.localhost,https://app.example.com`).
- **Keep Your Fork Updated (Guaranteed Conflict-Free)**: Because your Fork never edits `wrangler.toml` or any other tracked file, enabling **Sync Upstream** (`.github/workflows/sync-upstream.yml`) in your Fork's GitHub **Actions** tab fast-forwards/merges `Fangwenky/adhd-brainstorm:main` cleanly with **zero merge conflicts** and automatically triggers Cloudflare Workers Builds to redeploy. (In your Fork's **Settings → Actions → General → Workflow permissions**, enable **Read and write permissions** and **Allow GitHub Actions to create and approve pull requests** as a safeguard if branch protection blocks direct pushes.)

---

## 零改文件中文速览（零 R2 · 无需绑信用卡 · 追更上游零冲突）

### 方式 A：Cloudflare Workers Builds 在线部署（无需本地命令行、零修改文件）

1. **Fork 本仓库** `Fangwenky/adhd-brainstorm` 到你的 GitHub 账号（**不要修改任何文件**，`wrangler.toml` 保持原样）。
2. **在 Cloudflare Dashboard 关联你的 Fork**（**Compute (Workers) → Workers & Pages → Create → Import a repository**）：
   - 构建命令：`pnpm install --frozen-lockfile && pnpm build`
   - 部署命令：`pnpm deploy:cloudflare`
   - 确保 Workers Builds / Cloudflare API Token 具备 **Workers + D1 Edit** 权限。
3. **点击保存并部署**：`pnpm deploy:cloudflare` 会自动查找或创建 D1 数据库 `adhd-brainstorm-db`、自动执行远程 `migrations/` 数据库迁移，并用临时 gitignored 配置完成部署。
4. **首次打开网址填写账号密码**：打开部署后的 `https://*.workers.dev` 网址，按引导填一次账号密码即可进入应用；之后在任意浏览器登录都会自动实时全量同步所有画布、偏好设置与本机加密的模型 Key。

### 方式 B：本地两行命令一键部署（同样零修改文件）

```sh
pnpm install --frozen-lockfile && pnpm build
pnpm exec wrangler login && pnpm deploy:cloudflare
```

部署完成后终端会直接输出专属网址与提示：`首次打开网址填写账号密码，之后任意浏览器登录即可自动实时全量同步`。

### 自动追更上游（永久零冲突）

因为你的 Fork 从未改动 `wrangler.toml`，在 Fork 仓库的 **Actions** 中开启 `Sync Upstream` 工作流即可每周或手动一键无冲突同步上游更新，并自动触发 Cloudflare 重新部署。
