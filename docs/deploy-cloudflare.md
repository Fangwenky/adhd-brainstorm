# Deploy ADHD-Brainstorm on Cloudflare (3-Minute Guide, Zero Credit Card)

> **Zero R2 · Zero Credit Card Required**: ADHD-Brainstorm v0.1 stores all canvas graphs and sync metadata strictly in **Cloudflare D1** (Free Tier) and serves both the SPA and `/api/*` from a single **Cloudflare Worker** (Free Tier). No R2 bucket, no Durable Objects, and no billing card are required.

---

## Prerequisites

- A free [GitHub](https://github.com) account
- A free [Cloudflare](https://dash.cloudflare.com) account (no credit card required for Workers Free + D1 Free)
- Optional (for CLI migration step): Node.js >= 22 and `pnpm`

---

## Step 1: Fork the Repository

1. Open [Fangwenky/adhd-brainstorm](https://github.com/Fangwenky/adhd-brainstorm) and click **Fork** to create your own personal copy.

---

## Step 2: Create a Cloudflare D1 Database

You can create the D1 database either from the Cloudflare Dashboard or via Wrangler CLI:

### Option A — Cloudflare Dashboard (No local CLI needed)

1. In Cloudflare Dashboard, go to **Storage & Databases → D1 SQL Database**.
2. Click **Create**, name it `adhd-brainstorm-db`, and click **Create**.
3. Copy the generated **Database ID** (UUID format).

### Option B — Wrangler CLI

```sh
npx wrangler login
npx wrangler d1 create adhd-brainstorm-db
```
Copy the `database_id` printed in the terminal.

---

## Step 3: Put Your `database_id` into Root `wrangler.toml`

Open `wrangler.toml` at the repository root in your Fork and replace the placeholder UUID (`00000000-0000-0000-0000-000000000000`) with your own D1 `database_id`:

```toml
name = "adhd-brainstorm"
main = "apps/api/src/index.ts"
compatibility_date = "2026-12-01"

[assets]
directory = "apps/web/dist"
not_found_handling = "single-page-application"
run_worker_first = ["/api/*"]

[[d1_databases]]
binding = "DB"
database_name = "adhd-brainstorm-db"
database_id = "<YOUR-D1-DATABASE-ID>"
migrations_dir = "migrations"

[vars]
ALLOWED_ORIGINS = "tauri://localhost,http://tauri.localhost"
```

Commit this change to your Fork's `main` branch.

> **Security note**: Never bind R2 or put your API keys / owner password into `wrangler.toml`.

---

## Step 4: Apply the Remote D1 Schema Migration

Run the initial migration (`migrations/0001_init.sql`) against your remote D1 database via Wrangler so D1's migration ledger (`d1_migrations`) stays cleanly tracked:

```sh
pnpm exec wrangler d1 migrations apply DB --remote
```

_(You can also include this exact command in your Workers Builds deploy command below so future migrations apply automatically on every deploy.)_

---

## Step 5: Connect Your Fork to Cloudflare Workers Builds

1. In Cloudflare Dashboard, go to **Compute (Workers) → Workers & Pages → Create → Import a repository**.
2. Select your Fork of `adhd-brainstorm`.
3. Configure the build settings (root directory `/`):
   - **Build command**:

     ```sh
     pnpm install --frozen-lockfile && pnpm build
     ```
   - **Deploy command**:

     ```sh
     pnpm exec wrangler d1 migrations apply DB --remote && pnpm exec wrangler deploy
     ```

     _(If you already applied migrations via `pnpm exec wrangler d1 migrations apply DB --remote` in Step 4, `pnpm exec wrangler deploy` alone is also sufficient.)_
4. Click **Save and Deploy**. Cloudflare builds the frontend (`apps/web/dist`) and deploys the single Worker (`apps/api/src/index.ts`) + Static Assets at `https://adhd-brainstorm.<your-subdomain>.workers.dev`.

---

## Step 6: First Visit — Initialize Your Personal Owner Password

1. Open your deployed `*.workers.dev` URL in the browser.
2. Click **同步 (Sync)** in the bottom dock.
3. Because this is a brand-new instance, the drawer automatically shows **设置个人主密码 (Set Owner Password)** (`POST /api/auth/setup`).
4. Enter a strong password (minimum 8 characters) and submit. Your password is hashed with PBKDF2-SHA256 in D1 and an `HttpOnly; Secure; SameSite=Lax` session cookie is issued immediately.

### Optional: Configure Secrets via Environment Variables

If you prefer setting secrets via Wrangler instead of the browser setup form:

```sh
npx wrangler secret put OWNER_PASSWORD
npx wrangler secret put SESSION_SECRET
```

- `OWNER_PASSWORD`: optional bootstrap password (if set, `/api/auth/setup` is disabled and you unlock directly via `/api/auth/login`).
- `SESSION_SECRET`: optional HMAC-SHA256 signing secret (if omitted, the Worker securely generates and stores a 32-byte secret in D1 on first init).

---

## Step 7: Optional Custom Domain & Auto-Sync Upstream Updates

- **Custom Domain**: In Cloudflare Dashboard → Workers → `adhd-brainstorm` → **Settings → Domains & Routes**, bind your own domain (e.g., `brain.example.com`). Web access stays same-origin with zero CORS issues.
- **Cross-Origin Custom Domain / Desktop Client (`ALLOWED_ORIGINS`)**: If you connect to your Worker from a separate cross-origin frontend domain or desktop client, add that origin (e.g., `https://app.example.com`) to the comma-separated `ALLOWED_ORIGINS` variable in `wrangler.toml` (or Cloudflare Dashboard → Workers → **Settings → Variables and Secrets**) so CORS preflight and cross-origin Bearer auth succeed.
- **Keep Your Fork Updated**: In your Fork's GitHub **Actions** tab, enable the **Sync Upstream** workflow (`.github/workflows/sync-upstream.yml`). Also go to your Fork's **Settings → Actions → General → Workflow permissions** and check **Allow GitHub Actions to create and approve pull requests** (and grant **Read and write permissions**) so the workflow can automatically open a Pull Request whenever `wrangler.toml` conflicts or direct push to `main` is rejected. It runs weekly (or manually via **Run workflow**), cleanly merges `Fangwenky/adhd-brainstorm:main` without force-pushing, deduplicates open sync PRs, and automatically triggers Cloudflare Workers Builds to redeploy. (If upstream ever modifies `.github/workflows/*` files, optionally configure a PAT with `workflow` scope as `UPSTREAM_SYNC_TOKEN` in Fork Secrets.)

---

## 3 分钟零门槛中文速览（无需 R2 / 无需绑信用卡）

1. **Fork 本仓库** `Fangwenky/adhd-brainstorm` 到你的 GitHub 账号。
2. **创建免费 Cloudflare D1 数据库** `adhd-brainstorm-db`（Cloudflare 后台 → D1 → Create，或执行 `npx wrangler d1 create adhd-brainstorm-db`）。
3. **修改根目录 `wrangler.toml`**：把 `database_id` 占位符替换为你刚创建的真实 D1 ID 并提交到 `main`。
4. **执行远程 D1 迁移**：`pnpm exec wrangler d1 migrations apply DB --remote`（也可直接写进部署命令自动执行，请统一通过 Wrangler migrations 管理，不要手工在控制台粘贴 SQL）。
5. **关联 Cloudflare Workers Builds**：
   - 构建命令：`pnpm install --frozen-lockfile && pnpm build`
   - 部署命令：`pnpm exec wrangler d1 migrations apply DB --remote && pnpm exec wrangler deploy`
6. **首次打开网址**：点击左下角 **「同步」** 设置你的个人主密码即可开启跨设备增量同步；点击 **「模型」** 填入自己的 API Key 或使用 OpenRouter PKCE OAuth 即可开启多分支并发流式对话。
7. **自动追更上游**：在你的 Fork 仓库 `Actions` 页面启用 `Sync Upstream` 工作流，并在 Fork 的 **Settings → Actions → General → Workflow permissions** 中勾选 **Allow GitHub Actions to create and approve pull requests**（以及读写权限），确保合并冲突时能自动发起 PR，后续一键或每周自动同步上游更新并触发 Cloudflare 重新部署。
