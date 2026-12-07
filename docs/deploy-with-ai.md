# Deploy ADHD-Brainstorm with an AI Coding Agent

Copy and paste the prompt below into **Claude Code**, **Codex CLI**, **Antigravity**, or **Cursor** to guide and automate your personal Fork + Cloudflare D1 + Cloudflare Workers deployment end-to-end (zero R2, zero credit card required).

将下方标准提示词直接复制给 **Claude Code / Codex CLI / Antigravity / Cursor**，即可让 AI 助手带你 2 分钟完成个人 Fork + Cloudflare D1 + 单 Worker 私有部署（零 R2、无需绑卡）。

---

## Ready-to-Copy Prompt (English / 中文通用)

```text
Help me deploy my own private instance of ADHD-Brainstorm (https://github.com/Fangwenky/adhd-brainstorm) on Cloudflare Workers Free + D1 Free (strictly zero R2 and zero credit card required).

Follow these exact steps and confirm with me before any destructive or account-level action:

1. Check prerequisites in my terminal:
   - Verify `git`, `gh`, `node` (>= 22), `pnpm`, and `npx wrangler --version`.
   - Check `gh auth status` and `npx wrangler whoami`; if I am not logged in, guide me through `gh auth login` or `npx wrangler login`.

2. Fork & clone:
   - Fork `Fangwenky/adhd-brainstorm` into my GitHub account (or use my existing fork if already forked) and clone it locally.
   - Run `pnpm install --frozen-lockfile`.

3. Create D1 database & configure root `wrangler.toml`:
   - Run `npx wrangler d1 create adhd-brainstorm-db` (or reuse an existing `adhd-brainstorm-db` if present).
   - Update ONLY `database_id` in root `wrangler.toml` (replacing `00000000-0000-0000-0000-000000000000`).
   - Do NOT add any R2 bindings, Durable Objects, or plaintext secrets to `wrangler.toml`.

4. Apply remote D1 migrations & verify build:
   - Run `npx wrangler d1 migrations apply DB --remote`.
   - Run `pnpm build`.
   - Run `pnpm exec wrangler deploy --dry-run` to confirm only `DB` and `ALLOWED_ORIGINS` bindings are present.

5. Deploy:
   - Run `npx wrangler deploy` and report my deployed `https://*.workers.dev` URL.
   - Commit the `wrangler.toml` `database_id` update to my fork's `main` branch and push (never commit `.env`, passwords, or API keys).

6. Post-deploy verification & handover:
   - Probe `GET <my-worker-url>/api/auth/status` to confirm `initialized` and `authenticated` JSON responds cleanly.
   - Remind me to open `<my-worker-url>`, click 「同步」 to set my personal owner password (or offer `npx wrangler secret put OWNER_PASSWORD` / `SESSION_SECRET`), and click 「模型」 to configure my BYOK API key or OpenRouter PKCE OAuth.
   - Remind me to enable `.github/workflows/sync-upstream.yml` in my GitHub fork's Actions tab, and under **Settings → Actions → General → Workflow permissions** enable **Read and write permissions** plus **Allow GitHub Actions to create and approve pull requests** if I want automatic weekly upstream updates (including conflict-fallback PRs).
```

---

## Security Reminders

- Never paste your personal AI API keys or owner password into git commits or `wrangler.toml`.
- Keep API keys inside the browser's local storage (`local_secrets`) or use the built-in optional AES-256-GCM E2EE sync toggle in the **模型 (Model)** drawer.
- For automatic upstream sync PRs in your fork, enable **Settings → Actions → General → Workflow permissions → Allow GitHub Actions to create and approve pull requests**.
- If you later want to connect Cloudflare Workers Builds for auto-deploy on git push, see [`docs/deploy-cloudflare.md`](./deploy-cloudflare.md).
