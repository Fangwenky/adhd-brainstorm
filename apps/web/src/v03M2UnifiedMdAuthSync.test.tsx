import {
  DEFAULT_USER_SETTINGS_ID,
  type SyncNodeRecord,
  type SyncUserSettingsRecord,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { AuthGateModal, LOCAL_TRIAL_STORAGE_KEY } from "./components/AuthGateModal.js";
import { buildUnifiedMarkdownExtensions } from "./components/cm6EditorLoader.js";
import { SyncStatusIndicator } from "./components/SyncStatusIndicator.js";
import { UnifiedMarkdownEditor } from "./components/UnifiedMarkdownEditor.js";
import { encryptSecret } from "./crypto/secretVault.js";
import { exportDocumentToMarkdown } from "./export/markdownExport.js";
import type { CloudAuthStatus } from "./sync/authClient.js";
import type { SyncEngineSnapshot } from "./sync/syncEngine.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new Error("Offline");
  }) as unknown as typeof fetch;
}

function makeAuthStatus(overrides?: Partial<CloudAuthStatus>): CloudAuthStatus {
  return {
    reachable: true,
    initialized: true,
    authenticated: true,
    hasEnvPassword: false,
    hasUsername: true,
    username: "fang",
    vaultSalt: "MDEyMzQ1Njc4OWFiY2RlZg==",
    ...overrides,
  };
}

function makeSyncSnapshot(overrides?: Partial<SyncEngineSnapshot>): SyncEngineSnapshot {
  return {
    state: "idle",
    cursor: 12,
    pendingOutboxCount: 0,
    backoffAttempt: 0,
    nextRetryAt: null,
    lastSyncAt: Date.now() - 5_000,
    lastError: null,
    ...overrides,
  };
}

describe("ADHD-Brainstorm v0.3-M2 Behavioral & Integration Suite", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("1. builds minimal CM6 extensions (firstLineTitle + syntaxDim) and guards IME composition in UnifiedMarkdownEditor", async () => {
    const extensions = buildUnifiedMarkdownExtensions({
      placeholder: "标题",
      ariaLabel: "测试编辑器",
      disableTab: true,
      saveOnModEnter: true,
      onDocChanged: vi.fn(),
      onCompositionEnd: vi.fn(),
      onSaveAndExit: vi.fn(),
      onFocusChange: vi.fn(),
    });
    // Minimal extension set (history, keymap, lineWrapping, firstLineTitle, syntaxDim, updateListener, domHandlers, attrs)
    expect(extensions.length).toBeGreaterThanOrEqual(7);

    // UnifiedMarkdownEditor IME composition guard & 300ms debounce flush on blur
    vi.useFakeTimers();
    const onChange = vi.fn();
    const onSaveAndExit = vi.fn();
    render(
      <UnifiedMarkdownEditor
        value="初始标题"
        ariaLabel="笔记内容"
        placeholder="标题"
        variant="note"
        debounceMs={300}
        onChange={onChange}
        onSaveAndExit={onSaveAndExit}
      />,
    );

    const textarea = screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement;

    // During CJK IME composition -> MUST NOT emit storage writes!
    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: "初始标题pin" } });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(onChange).not.toHaveBeenCalled();

    // After compositionEnd -> debounce timer fires after 300ms
    fireEvent.compositionEnd(textarea, { target: { value: "初始标题拼音" } });
    expect(onChange).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(310);
    });
    expect(onChange).toHaveBeenCalledWith("初始标题拼音");

    // Cmd+Enter immediately flushes & saves+exits without waiting 300ms
    fireEvent.change(textarea, { target: { value: "初始标题拼音\n\n新正文" } });
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });
    expect(onChange).toHaveBeenLastCalledWith("初始标题拼音\n\n新正文");
    expect(onSaveAndExit).toHaveBeenCalledWith("初始标题拼音\n\n新正文");
  });

  it("2. removes NoteCard separate title <input>, renders SafeMarkdown first-line H1 in browse mode, and auto-prefixes # on Markdown export", async () => {
    const storage = new MemoryStorage({ clientId: "v03-notecard-unified" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="D"]')).toBeTruthy();
    });

    const cardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    // Separate NoteCard title <input> is COMPLETELY GONE
    expect(cardD.querySelector(".note__title-input")).toBeNull();
    expect(cardD.querySelector("input")).toBeNull();

    // Collapsed pure-title browse mode renders title pill with zero <input>
    expect(cardD.querySelector('[data-node-title="true"]')).toBeTruthy();

    // Double-click enters single-zone UnifiedMarkdownEditor
    fireEvent.doubleClick(cardD);
    expect(cardD.querySelector(".note__title-input")).toBeNull();
    const editor = screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement;
    fireEvent.change(editor, {
      target: { value: "统一首行标题\n\n## 次级小节\n\n- 列表条目" },
    });
    fireEvent.keyDown(editor, { key: "Escape" });

    // Exiting edit keeps floating expanded card showing updated title & preview with ZERO dangerouslySetInnerHTML
    await waitFor(() => {
      expect(cardD.getAttribute("data-editing")).toBe("false");
      expect(cardD.getAttribute("data-expanded")).toBe("true");
      expect(cardD.querySelector('[data-node-title="true"]')?.textContent).toBe("统一首行标题");
      expect(cardD.querySelector('[data-note-expanded-preview="true"]')?.textContent).toContain(
        "次级小节",
      );
    });

    // Export auto-prepends # when line 0 does not already start with #
    expect(exportDocumentToMarkdown("无井号标题", "正文")).toBe("# 无井号标题\n\n正文");
    expect(exportDocumentToMarkdown("# 已有井号", "正文")).toBe("# 已有井号\n\n正文");
  });

  it("3. Atlas workspace card double-click edits BOTH title & summary, restores title when cleared, and cleans up blank new cards with 0 outbox", async () => {
    const storage = new MemoryStorage({ clientId: "v03-atlas-unified" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const wsCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-workspace-id="ws-hub-0"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Double-click existing Atlas card -> opens single-zone unified editor with hint row
    fireEvent.doubleClick(wsCard);
    expect(wsCard.classList.contains("is-editing")).toBe(true);
    expect(wsCard.querySelector(".doc-card__edit-hint")?.textContent).toContain("↵ 换行");

    const editor = screen.getByLabelText("画布标题与简介") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "重构后的画布标题\n\n新的双行简介内容" } });
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });

    await waitFor(async () => {
      const rec = await storage.getEntity("workspaces", "ws-hub-0");
      expect(rec?.title).toBe("重构后的画布标题");
      expect(rec?.summary).toBe("新的双行简介内容");
    });

    // Clearing line 0 on an EXISTING Atlas card restores previous title while saving edited summary!
    fireEvent.doubleClick(wsCard);
    const editor2 = screen.getByLabelText("画布标题与简介") as HTMLTextAreaElement;
    fireEvent.change(editor2, { target: { value: "\n清空标题后仍保留的简介" } });
    fireEvent.keyDown(editor2, { key: "Escape" });

    await waitFor(async () => {
      const rec = await storage.getEntity("workspaces", "ws-hub-0");
      expect(rec?.title).toBe("重构后的画布标题");
      expect(rec?.summary).toBe("清空标题后仍保留的简介");
    });

    // Newly created blank Atlas card with empty title removes cleanly with 0 outbox writes
    const outboxBefore = await storage.countOutbox();
    const wsBefore = (await storage.listEntities("workspaces")).length;
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const draftEditor = screen.getByLabelText("新画布名称");
    fireEvent.keyDown(draftEditor, { key: "Escape" });

    expect(screen.queryByLabelText("新画布名称")).toBeNull();
    expect((await storage.listEntities("workspaces")).length).toBe(wsBefore);
    expect(await storage.countOutbox()).toBe(outboxBefore);
  });

  it("4. AuthGateModal covers 300ms anti-flash delay, setup validation, uniform login error, 429 hint, legacy password-only login, and local trial", async () => {
    vi.useFakeTimers();

    // 4a. 300ms anti-flash delay during initial probe
    const { rerender } = render(
      <AuthGateModal
        authStatus={makeAuthStatus({ reachable: false, authenticated: false })}
        authProbeSettled={false}
        isSameOrigin={true}
        localTrialDismissed={false}
        forceOpenDialog={false}
        revealDelayMs={300}
        onSetupPassword={vi.fn()}
        onLogin={vi.fn()}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );
    expect(screen.queryByText("连接中…")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(310);
    });
    expect(screen.getByText("连接中…")).toBeTruthy();

    vi.useRealTimers();

    // 4b. Unreachable/local-only never blocks
    rerender(
      <AuthGateModal
        authStatus={makeAuthStatus({ reachable: false, authenticated: false })}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={false}
        forceOpenDialog={false}
        onSetupPassword={vi.fn()}
        onLogin={vi.fn()}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-auth-gate]")).toBeNull();

    // 4c. First-time setup card validation & submit
    const onSetup = vi.fn(async () => ({ ok: true }));
    rerender(
      <AuthGateModal
        authStatus={makeAuthStatus({
          reachable: true,
          initialized: false,
          authenticated: false,
          hasUsername: false,
        })}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={false}
        forceOpenDialog={false}
        onSetupPassword={onSetup}
        onLogin={vi.fn()}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );
    expect(screen.getByText("创建你的空间")).toBeTruthy();
    expect(screen.getByText("在这台设备上保持登录 30 天")).toBeTruthy();

    // Invalid short username focuses username field and shows pure B&W alert
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "a" } });
    fireEvent.click(screen.getByRole("button", { name: "创建并开始同步" }));
    expect(screen.getByRole("alert").textContent).toContain("2–64");

    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "fang_01" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "pass12345" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "pass12345" } });
    fireEvent.click(screen.getByRole("button", { name: "创建并开始同步" }));
    await waitFor(() => {
      expect(onSetup).toHaveBeenCalledWith("pass12345", "fang_01");
    });

    // 4d. Daily login card uniform error + 429 rate-limit hint
    const onLoginDaily = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 401, error: "Invalid credentials" })
      .mockResolvedValueOnce({ ok: false, status: 429, error: "Too many login attempts" });
    rerender(
      <AuthGateModal
        authStatus={makeAuthStatus({
          reachable: true,
          initialized: true,
          authenticated: false,
          hasUsername: true,
        })}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={false}
        forceOpenDialog={false}
        onSetupPassword={vi.fn()}
        onLogin={onLoginDaily}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "fang_01" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "wrongpass" } });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("账号或密码不对");
    });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("尝试次数太多，请 1 分钟后再试");
    });

    // 4e. Legacy password-only card calls onLegacyLoginSuccess
    const onLoginLegacy = vi.fn(async () => ({ ok: true }));
    const onLegacySuccess = vi.fn();
    const onLocalTrial = vi.fn();
    rerender(
      <AuthGateModal
        authStatus={makeAuthStatus({
          reachable: true,
          initialized: true,
          authenticated: false,
          hasUsername: false,
        })}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={false}
        forceOpenDialog={false}
        onSetupPassword={vi.fn()}
        onLogin={onLoginLegacy}
        onContinueLocalTrial={onLocalTrial}
        onCloseDialog={vi.fn()}
        onLegacyLoginSuccess={onLegacySuccess}
      />,
    );
    expect(screen.queryByLabelText("账号")).toBeNull();
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "legacy-pass-123" } });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => {
      expect(onLoginLegacy).toHaveBeenCalledWith("legacy-pass-123");
      expect(onLegacySuccess).toHaveBeenCalledTimes(1);
    });

    // Secondary local trial link works
    fireEvent.click(screen.getByRole("button", { name: "暂不同步，仅本地试用" }));
    expect(onLocalTrial).toHaveBeenCalledTimes(1);
  });

  it("5. SyncStatusIndicator renders all 8 states, delays '同步中…' by 800ms, and opens 260px popover with NO '立即同步' button", async () => {
    vi.useFakeTimers();
    const onOpenAuthGate = vi.fn();
    const onOpenSyncSettings = vi.fn();
    const onRetrySync = vi.fn(async () => ({ ok: true }));

    const fixedLocalExpiry = new Date(2027, 0, 12, 12, 0, 0).getTime();

    // 5a. Idle: 6px dot ONLY, no visible label text; click opens 260px popover without "立即同步"
    const { rerender } = render(
      <SyncStatusIndicator
        authStatus={makeAuthStatus()}
        syncSnapshot={makeSyncSnapshot({ state: "idle", pendingOutboxCount: 0 })}
        pendingOutboxCount={0}
        sessionExpiresAt={fixedLocalExpiry}
        onOpenAuthGate={onOpenAuthGate}
        onOpenSyncSettings={onOpenSyncSettings}
        onRetrySync={onRetrySync}
      />,
    );
    expect(document.querySelector('[data-sync-indicator="idle"] .sync-pill__label')).toBeNull();
    fireEvent.click(document.querySelector(".sync-pill") as HTMLButtonElement);
    const popover = screen.getByRole("dialog", { name: "同步状态详情" });
    expect(popover.textContent).toContain("fang");
    expect(popover.textContent).toContain("2027-01-12");
    expect(within(popover).queryByRole("button", { name: /立即同步/ })).toBeNull();
    fireEvent.click(within(popover).getByRole("button", { name: /同步设置/ }));
    expect(onOpenSyncSettings).toHaveBeenCalledTimes(1);

    // 5b. Pushing < 800ms: NO "同步中…" label yet; > 800ms: reveals "同步中…"
    rerender(
      <SyncStatusIndicator
        authStatus={makeAuthStatus()}
        syncSnapshot={makeSyncSnapshot({ state: "pushing" })}
        pendingOutboxCount={1}
        sessionExpiresAt={fixedLocalExpiry}
        labelDelayMs={800}
        onOpenAuthGate={onOpenAuthGate}
        onOpenSyncSettings={onOpenSyncSettings}
        onRetrySync={onRetrySync}
      />,
    );
    expect(screen.queryByText("同步中…")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByText("同步中…")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByText("同步中…")).toBeTruthy();

    // 5c. Pending items online
    rerender(
      <SyncStatusIndicator
        authStatus={makeAuthStatus()}
        syncSnapshot={makeSyncSnapshot({ state: "idle", pendingOutboxCount: 3 })}
        pendingOutboxCount={3}
        sessionExpiresAt={fixedLocalExpiry}
        onOpenAuthGate={onOpenAuthGate}
        onOpenSyncSettings={onOpenSyncSettings}
        onRetrySync={onRetrySync}
      />,
    );
    expect(screen.getByText("待同步 3")).toBeTruthy();

    // 5d. Offline with pending backlog
    rerender(
      <SyncStatusIndicator
        authStatus={makeAuthStatus()}
        syncSnapshot={makeSyncSnapshot({ state: "offline", pendingOutboxCount: 2 })}
        pendingOutboxCount={2}
        sessionExpiresAt={fixedLocalExpiry}
        onOpenAuthGate={onOpenAuthGate}
        onOpenSyncSettings={onOpenSyncSettings}
        onRetrySync={onRetrySync}
      />,
    );
    expect(screen.getByText("离线，恢复后自动同步 · 2 项待同步")).toBeTruthy();

    // 5e. Backoff
    rerender(
      <SyncStatusIndicator
        authStatus={makeAuthStatus()}
        syncSnapshot={makeSyncSnapshot({ state: "backoff" })}
        pendingOutboxCount={0}
        sessionExpiresAt={fixedLocalExpiry}
        onOpenAuthGate={onOpenAuthGate}
        onOpenSyncSettings={onOpenSyncSettings}
        onRetrySync={onRetrySync}
      />,
    );
    expect(screen.getByText("重新连接中…")).toBeTruthy();

    // 5f. Auth required clickable bordered capsule opens AuthGate
    rerender(
      <SyncStatusIndicator
        authStatus={makeAuthStatus({ authenticated: false })}
        syncSnapshot={null}
        pendingOutboxCount={0}
        localTrialDismissed={true}
        sessionExpiresAt={null}
        onOpenAuthGate={onOpenAuthGate}
        onOpenSyncSettings={onOpenSyncSettings}
        onRetrySync={onRetrySync}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "未登录 · 点击登录" }));
    expect(onOpenAuthGate).toHaveBeenCalledTimes(1);

    // 5g. Error dashed circle capsule triggers retry AND opens popover with "重试" row
    rerender(
      <SyncStatusIndicator
        authStatus={makeAuthStatus()}
        syncSnapshot={makeSyncSnapshot({ state: "idle", lastError: "HTTP 503" })}
        pendingOutboxCount={0}
        sessionExpiresAt={fixedLocalExpiry}
        onOpenAuthGate={onOpenAuthGate}
        onOpenSyncSettings={onOpenSyncSettings}
        onRetrySync={onRetrySync}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "同步出错 · 点击重试" }));
    expect(onRetrySync).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "同步状态详情" })).toBeTruthy();

    // 5h. Local-only non-clickable hollow ring
    rerender(
      <SyncStatusIndicator
        authStatus={makeAuthStatus({ reachable: false, authenticated: false })}
        syncSnapshot={null}
        pendingOutboxCount={0}
        sessionExpiresAt={null}
        onOpenAuthGate={onOpenAuthGate}
        onOpenSyncSettings={onOpenSyncSettings}
        onRetrySync={onRetrySync}
      />,
    );
    expect(document.querySelector('[data-sync-indicator="local_only"]')).toBeTruthy();
    expect(document.querySelector('[data-sync-indicator="local_only"] button')).toBeNull();
  });

  it("6. integrates legacy login username banner, one-time v1 vault migration card, user_settings bi-directional sync, and non-interrupting busyIds hydration", async () => {
    const storage = new MemoryStorage({ clientId: "v03-full-integration" });
    const vaultSalt = "MDEyMzQ1Njc4OWFiY2RlZg==";
    const legacyV1Secret = await encryptSecret("sk-legacy-v1-key-999", "old-vault-passphrase");
    await storage.applyRemoteChanges({
      provider_profiles: [
        {
          id: "prof-legacy-v1",
          name: "Legacy OpenAI",
          adapter_kind: "openai_compat",
          base_url: "https://api.openai.com/v1",
          default_model: "gpt-4o-mini",
          config_json: JSON.stringify({ isDefault: true }),
          encrypted_secret: legacyV1Secret,
          sync_scope: "cloud",
          created_at: 100,
          updated_at: 100,
          deleted_at: null,
          client_rev: 1,
          client_id: "old-device",
          seq: 1,
        },
      ],
    });

    let authenticated = false;
    let hasUsername = false;
    let storedUsername: string | null = null;
    let pullPhase: "initial" | "remote_edit" = "initial";

    const cloudFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated,
            hasEnvPassword: false,
            hasUsername,
            username: authenticated ? storedUsername : null,
            vaultSalt: authenticated ? vaultSalt : null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/login") && init?.method === "POST") {
        authenticated = true;
        return new Response(
          JSON.stringify({
            ok: true,
            expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
            hasUsername,
            username: storedUsername,
            vaultSalt,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/set-username") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { username: string };
        hasUsername = true;
        storedUsername = body.username;
        return new Response(
          JSON.stringify({ ok: true, hasUsername: true, username: storedUsername }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (url.includes("/api/sync/pull")) {
        if (pullPhase === "initial") {
          const remoteSettings: SyncUserSettingsRecord = {
            id: DEFAULT_USER_SETTINGS_ID,
            settings_json: JSON.stringify({
              theme: "star",
              enablePromptCache: false,
              defaultNewWorkspaceCardKind: "note",
              motionPreference: "reduced",
              atlasFloatEnabled: false,
              defaultProfileId: null,
            }),
            created_at: 200,
            updated_at: 200,
            deleted_at: null,
            client_rev: 1,
            client_id: "remote-device",
            seq: 2,
          };
          return new Response(
            JSON.stringify({
              headSeq: 2,
              nextCursor: 2,
              hasMore: false,
              changes: {
                workspaces: [],
                workspace_links: [],
                nodes: [],
                edges: [],
                provider_profiles: [],
                user_settings: [remoteSettings],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const remoteNote: SyncNodeRecord = {
          id: "D",
          workspace_id: "ws-hub-0",
          kind: "note",
          parent_id: null,
          x: 100,
          y: 100,
          width: 300,
          height: null,
          title: "远端覆盖标题",
          prompt: "",
          content: "远端覆盖正文",
          summary: "远端覆盖正文",
          source_selection_json: null,
          ai_meta_json: null,
          timeline_json: null,
          table_json: null,
          is_root: 0,
          collapsed: 0,
          created_at: 100,
          updated_at: Date.now() + 10_000,
          deleted_at: null,
          client_rev: 5,
          client_id: "remote-device",
          seq: 3,
        };
        return new Response(
          JSON.stringify({
            headSeq: 3,
            nextCursor: 3,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [remoteNote],
              edges: [],
              provider_profiles: [],
              user_settings: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/push")) {
        return new Response(JSON.stringify({ serverSeq: 3, accepted: [], conflicts: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={cloudFetch}
        syncConfig={{ pollIntervalMs: 60_000, debounceMs: 5000 }}
      />,
    );

    // 1. Legacy instance shows password-only AuthGate -> login succeeds & shows bottom-center username pill
    await waitFor(() => {
      expect(screen.getByLabelText("密码")).toBeTruthy();
      expect(screen.queryByLabelText("账号")).toBeNull();
    });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "legacy-login-2026" } });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));

    // 2. Remote user_settings applied automatically (theme="star") + legacy username banner visible + NO gear dot
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("star");
      expect(document.querySelector('[data-legacy-username-banner="true"]')).toBeTruthy();
      const gearBtn = document.querySelector('[data-settings-trigger="true"]');
      expect(gearBtn).toBeTruthy();
      expect(gearBtn?.querySelector(".hud__sys-dot")).toBeNull();
    });

    // 3. Click "设置" on legacy username banner -> opens Settings -> 同步与安全, verify subtraction (no "立即同步")
    const banner = document.querySelector('[data-legacy-username-banner="true"]') as HTMLElement;
    fireEvent.click(within(banner).getByRole("button", { name: "设置" }));
    const syncPane = document.querySelector('[data-sync-settings-pane="true"]') as HTMLElement;
    expect(within(syncPane).queryByRole("button", { name: /立即同步/ })).toBeNull();
    expect(within(syncPane).getByText(/登录后自动实时同步/)).toBeTruthy();

    // Set username inline
    fireEvent.click(within(syncPane).getByRole("button", { name: "设置" }));
    fireEvent.change(screen.getByLabelText("新账号名"), { target: { value: "fang_new" } });
    fireEvent.click(screen.getByRole("button", { name: "保存账号" }));
    await waitFor(() => {
      expect(screen.getByText("fang_new")).toBeTruthy();
    });

    // 4. Switch to 模型 tab -> one-time legacy v1 migration card appears & migrates key to v2!
    fireEvent.click(screen.getByRole("tab", { name: "模型" }));
    expect(document.querySelector('[data-legacy-vault-migration="true"]')).toBeTruthy();
    fireEvent.change(screen.getByLabelText("旧版加密口令"), {
      target: { value: "old-vault-passphrase" },
    });
    fireEvent.click(screen.getByRole("button", { name: "迁移" }));

    await waitFor(async () => {
      expect(document.querySelector('[data-legacy-vault-migration="true"]')).toBeNull();
      expect(await storage.getLocalSecret("prof-legacy-v1")).toBe("sk-legacy-v1-key-999");
    });

    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // 5. Enter edit mode on NoteCard D -> remote pull for D arrives -> MUST NOT clobber active editor!
    const cardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    fireEvent.doubleClick(cardD);
    const editor = screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "本地编辑进行中" } });

    pullPhase = "remote_edit";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(async () => {
      const storedD = await storage.getEntity("nodes", "D");
      expect(storedD?.title).toBe("远端覆盖标题");
    });

    // Active editor MUST still keep the user's in-progress text!
    expect((screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement).value).toBe(
      "本地编辑进行中",
    );

    // Local trial preference helper check
    expect(window.localStorage.getItem(LOCAL_TRIAL_STORAGE_KEY)).toBeNull();
  });
});
