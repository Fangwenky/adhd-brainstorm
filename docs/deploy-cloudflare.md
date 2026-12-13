# Deploy ADHD-Brainstorm on Cloudflare (Zero-Edit Guide)

> **Zero R2 · Zero Credit Card · Zero Upstream Sync Conflicts**: ADHD-Brainstorm stores all canvas graphs and sync metadata strictly in **Cloudflare D1** (Free Tier) and serves both the SPA and `/api/*` from a single **Cloudflare Worker** (Free Tier). The built-in `pnpm deploy:cloudflare` engine automatically resolves or creates your D1 database, applies remote SQL migrations, and deploys using a temporary gitignored config — so you edit **zero** tracked files in your Fork (including `wrangler.toml`).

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
4. **Initialize your personal owner password**:
   - Open your deployed `https://adhd-brainstorm.<your-subdomain>.workers.dev` URL.
   - Click the bottom-right **设置 (Settings)** gear button (or press `⌘,` / `Ctrl+,`), open the **同步与安全 (Sync & Security)** tab, and submit **设置个人主密码 (Set Owner Password)** (`POST /api/auth/setup`, minimum 8 characters).
   - Your password is hashed with PBKDF2-SHA256 in D1 and an `HttpOnly; Secure; SameSite=Lax` session cookie is issued immediately.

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

> **Supported optional CLI flags**: `--dry-run`, `--no-create` (fail instead of auto-creating a missing D1 database), `--skip-migrations`, `--skip-build`.

---

## Optional Environment Variables & Worker Secrets

All deploy environment variables are optional — defaults come straight from root `wrangler.toml`:

| Variable                | Scope              | Default / Purpose                                                                                                    |
| ----------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `ADHD_WORKER_NAME`      | Build / Deploy env | Overrides Worker `name` (default: `adhd-brainstorm`)                                                                 |
| `ADHD_D1_DATABASE_NAME` | Build / Deploy env | Overrides D1 `database_name` (default: `adhd-brainstorm-db`)                                                         |
| `ADHD_D1_DATABASE_ID`   | Build / Deploy env | Uses an explicit D1 database UUID directly (skips `d1 list` / `d1 create`)                                           |
| `ADHD_ALLOWED_ORIGINS`  | Build / Deploy env | Overrides `[vars] ALLOWED_ORIGINS` in the temporary deploy config                                                    |
| `OWNER_PASSWORD`        | Worker Secret      | Optional bootstrap password (disables `/api/auth/setup`; unlock via `/api/auth/login`)                               |
| `SESSION_SECRET`        | Worker Secret      | Optional HMAC-SHA256 signing secret (if omitted, the Worker generates & stores a 32-byte secret in D1 on first init) |

Set optional runtime Worker secrets via Wrangler CLI (or Cloudflare Dashboard → Workers → **Settings → Variables and Secrets**):

```sh
pnpm exec wrangler secret put OWNER_PASSWORD
pnpm exec wrangler secret put SESSION_SECRET
```

> **Security note**: Never commit `CLOUDFLARE_API_TOKEN`, `OWNER_PASSWORD`, `SESSION_SECRET`, or AI API keys into git or `wrangler.toml`.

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
4. **首次打开网址**：点击右下角 **设置 (`⌘,`)** 齿轮按钮，在 **「同步与安全」** 标签页设置个人主密码，在 **「模型」** 标签页配置 BYOK API Key 或 OpenRouter PKCE OAuth 即可开始使用。

### 方式 B：本地两行命令一键部署（同样零修改文件）

```sh
pnpm install --frozen-lockfile && pnpm build
pnpm exec wrangler login && pnpm deploy:cloudflare
```

### 自动追更上游（永久零冲突）

因为你的 Fork 从未改动 `wrangler.toml`，在 Fork 仓库的 **Actions** 中开启 `Sync Upstream` 工作流即可每周或手动一键无冲突同步上游更新，并自动触发 Cloudflare 重新部署。
