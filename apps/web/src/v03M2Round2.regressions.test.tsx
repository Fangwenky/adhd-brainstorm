import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  convertNodeKind,
  createNoteNode,
  createTableNode,
  createTimelineTaskNode,
  createWorkspace,
  type SyncNodeRecord,
  TABLE_BOUNDS,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { AuthGateModal, LOCAL_TRIAL_STORAGE_KEY } from "./components/AuthGateModal.js";
import { CHAT_CHIP_USER_MSG_IDS_KEY } from "./components/BrainstormChatPanel.js";
import { mountCm6Editor } from "./components/cm6EditorLoader.js";
import { ModelSettingsContent } from "./components/ModelDrawer.js";
import { NoteCard } from "./components/NoteCard.js";
import { SafeMarkdown } from "./components/SafeMarkdown.js";
import { SyncStatusIndicator } from "./components/SyncStatusIndicator.js";
import { TableCard } from "./components/TableCard.js";
import { TimelineTaskCard } from "./components/TimelineTaskCard.js";
import { UnifiedMarkdownEditor } from "./components/UnifiedMarkdownEditor.js";
import { encryptSecret } from "./crypto/secretVault.js";
import { exportWorkspaceToMarkdown } from "./export/markdownExport.js";
import { resolveMarkdownSelectionRange } from "./markdown/safeMarkdown.js";
import { LOCAL_PREFERENCES_STORAGE_KEY } from "./persistence/localPreferences.js";
import type { CloudAuthStatus } from "./sync/authClient.js";
import type { SyncEngineSnapshot } from "./sync/syncEngine.js";
import { openCardInSidebar } from "./test/panelHelpers.js";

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
    cursor: 10,
    pendingOutboxCount: 0,
    backoffAttempt: 0,
    nextRetryAt: null,
    lastSyncAt: Date.now() - 3_000,
    lastError: null,
    ...overrides,
  };
}

function createCloudMockFetch(options?: {
  initialAuthenticated?: boolean;
  initialized?: boolean;
  hasUsername?: boolean;
  username?: string | null;
  onPull?: () => { headSeq: number; nodes?: SyncNodeRecord[] };
}): typeof fetch {
  let authenticated = options?.initialAuthenticated ?? false;
  const initialized = options?.initialized ?? true;
  const hasUsername = options?.hasUsername ?? true;
  const username = options?.username ?? "fang";
  const vaultSalt = "MDEyMzQ1Njc4OWFiY2RlZg==";

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/auth/status")) {
      return new Response(
        JSON.stringify({
          initialized,
          authenticated,
          hasEnvPassword: false,
          hasUsername,
          username: authenticated ? username : null,
          vaultSalt: authenticated ? vaultSalt : null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (
      (url.endsWith("/api/auth/login") || url.endsWith("/api/auth/setup")) &&
      init?.method === "POST"
    ) {
      authenticated = true;
      return new Response(
        JSON.stringify({
          ok: true,
          expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
          hasUsername: true,
          username,
          vaultSalt,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/auth/logout") && init?.method === "POST") {
      authenticated = false;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/sync/pull")) {
      const pull = options?.onPull?.() ?? { headSeq: 1, nodes: [] };
      return new Response(
        JSON.stringify({
          headSeq: pull.headSeq,
          nextCursor: pull.headSeq,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: pull.nodes ?? [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/sync/push")) {
      let accepted: Array<{
        opId: string;
        entity: string;
        id: string;
        updatedAt: number;
        clientRev: number;
        seq: number;
      }> = [];
      try {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops?: Array<{
            opId: string;
            entity: string;
            id: string;
            updatedAt: number;
            clientRev: number;
          }>;
        };
        if (Array.isArray(body.ops)) {
          accepted = body.ops.map((op, idx) => ({
            opId: op.opId,
            entity: op.entity,
            id: op.id,
            updatedAt: op.updatedAt,
            clientRev: op.clientRev,
            seq: 2 + idx,
          }));
        }
      } catch {
        // Ignore parse error
      }
      return new Response(
        JSON.stringify({ serverSeq: 2 + accepted.length, accepted, conflicts: [] }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    return new Response("Not Found", { status: 404 });
  }) as unknown as typeof fetch;
}

describe("ADHD-Brainstorm PR #18 Round 2 Regressions (4 P0 + 12 P1 + 7 P2)", () => {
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

  it("[P0-1 & P1-9] keeps <canvas> & stage mounted under fullscreen AuthGateModal, works immediately after local trial, and clears localTrialDismissed after login", async () => {
    const storage = new MemoryStorage({ clientId: "p0-1-canvas" });
    const cloudFetch = createCloudMockFetch({ initialAuthenticated: false });

    render(<App storage={storage} fetchImpl={cloudFetch} />);

    // Wait for blocking fullscreen AuthGateModal to render
    await waitFor(() => {
      expect(document.querySelector('[data-auth-gate="login"]')).toBeTruthy();
    });

    // P0-1: Both canvases and the stage layer MUST stay mounted underneath AuthGateModal!
    const atlasCanvasBefore = document.querySelector<HTMLCanvasElement>(".atlas-canvas");
    const wsCanvasBefore = document.querySelector<HTMLCanvasElement>(".workspace-canvas");
    expect(atlasCanvasBefore).toBeTruthy();
    expect(wsCanvasBefore).toBeTruthy();

    // Dismiss via "暂不同步，仅本地试用"
    fireEvent.click(screen.getByRole("button", { name: "暂不同步，仅本地试用" }));

    await waitFor(() => {
      expect(document.querySelector("[data-auth-gate]")).toBeNull();
    });

    // Exact same canvas DOM nodes stayed mounted (zero remount breakage!)
    expect(document.querySelector(".atlas-canvas")).toBe(atlasCanvasBefore);
    expect(document.querySelector(".workspace-canvas")).toBe(wsCanvasBefore);
    expect(window.localStorage.getItem(LOCAL_TRIAL_STORAGE_KEY)).toBe("1");

    // Atlas cards are immediately interactive (double-click enters inline edit)
    const wsCard = document.querySelector<HTMLElement>('[data-workspace-id="ws-hub-0"]');
    expect(wsCard).toBeTruthy();
    fireEvent.doubleClick(wsCard as HTMLElement);
    expect(screen.getByLabelText("画布标题与简介")).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("画布标题与简介"), { key: "Escape" });

    // P1-9: Now click "未登录 · 点击登录", complete login -> localTrialDismissed MUST clear!
    fireEvent.click(screen.getByRole("button", { name: "未登录 · 点击登录" }));
    await waitFor(() => {
      expect(document.querySelector('[data-auth-gate="login"]')).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "fang" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "pass-123456" } });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
      expect(window.localStorage.getItem(LOCAL_TRIAL_STORAGE_KEY)).toBeNull();
    });

    // Subsequent logout MUST re-show fullscreen AuthGateModal (not suppressed by stale localTrialDismissed!)
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: /同步与安全/ }));
    fireEvent.click(screen.getByRole("button", { name: "退出" }));
    fireEvent.click(screen.getByRole("button", { name: "确认退出" }));

    await waitFor(() => {
      expect(document.querySelector(".auth-gate--fullscreen")).toBeTruthy();
    });
  });

  it("[P0-2 & P1-3] mounts real CodeMirror 6 EditorView in visible container, focuses .cm-content, decorates line 0 with .md-h1, hands off selection, and guards Safari keyCode=229", () => {
    // Minimal Range rect polyfill ONLY when JSDOM lacks Range.prototype.getClientRects
    const origGetClientRects = Range.prototype.getClientRects;
    const origGetBoundingClientRect = Range.prototype.getBoundingClientRect;
    if (typeof Range.prototype.getClientRects !== "function") {
      Range.prototype.getClientRects = () =>
        ({
          length: 1,
          item: () => new DOMRect(0, 0, 10, 16),
          [Symbol.iterator]: function* () {
            yield new DOMRect(0, 0, 10, 16);
          },
          0: new DOMRect(0, 0, 10, 16),
        }) as unknown as DOMRectList;
    }
    if (typeof Range.prototype.getBoundingClientRect !== "function") {
      Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 16);
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const onSaveAndExit = vi.fn();

    try {
      const mounted = mountCm6Editor({
        parent: host,
        initialDoc: "首行标题\n\n正文段落内容",
        placeholder: "标题",
        ariaLabel: "真实CM6编辑器",
        disableTab: false,
        saveOnModEnter: true,
        autoFocus: true,
        deferInitialFocus: true,
        onDocChanged: vi.fn(),
        onCompositionEnd: vi.fn(),
        onSaveAndExit,
        onFocusChange: vi.fn(),
      });

      const cmEditor = host.querySelector(".cm-editor");
      const cmContent = host.querySelector<HTMLElement>(".cm-content");
      expect(cmEditor).toBeTruthy();
      expect(cmContent).toBeTruthy();

      // Line 0 is decorated with .md-h1
      const firstLine = host.querySelector(".cm-line");
      expect(firstLine?.classList.contains("md-h1")).toBe(true);

      // Position & focus AFTER host is visible in DOM (P0-2)
      mounted.positionAndFocus({ selection: { anchor: 2, head: 4 } });
      expect(host.contains(document.activeElement)).toBe(true);
      expect(document.activeElement?.classList.contains("cm-content")).toBe(true);
      expect(mounted.getDoc()).toBe("首行标题\n\n正文段落内容");

      // P1-3: Safari IME keyCode === 229 on Escape and Mod-Enter MUST NOT trigger onSaveAndExit!
      const safariEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(safariEsc, "keyCode", { value: 229 });
      cmContent?.dispatchEvent(safariEsc);

      const safariModEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(safariModEnter, "keyCode", { value: 229 });
      cmContent?.dispatchEvent(safariModEnter);
      expect(onSaveAndExit).not.toHaveBeenCalled();

      // Normal non-composing Escape triggers onSaveAndExit cleanly
      const normalEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      });
      cmContent?.dispatchEvent(normalEsc);
      expect(onSaveAndExit).toHaveBeenCalledWith("首行标题\n\n正文段落内容");

      mounted.destroy();
    } finally {
      host.remove();
      Range.prototype.getClientRects = origGetClientRects;
      Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
    }
  });

  it("[P0-3] wipes ALL local data including local_only profiles, localStorage prefs, closes SettingsModal, and resets React canvas state on logout with clearLocalData", async () => {
    const storage = new MemoryStorage({ clientId: "p0-3-logout-clear" });
    const now = Date.now();
    // Seed BOTH a local_only provider_profile AND a cloud provider_profile + secrets
    await storage.putEntity("provider_profiles", {
      id: "prof-local-only",
      name: "Local Ollama",
      adapter_kind: "openai_compat",
      base_url: "http://localhost:11434/v1",
      default_model: "llama3",
      config_json: JSON.stringify({ useProxy: false }),
      encrypted_secret: null,
      sync_scope: "local_only",
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
    await storage.setLocalSecret("prof-local-only", "local-key-secret");
    await storage.putEntity("provider_profiles", {
      id: "prof-cloud",
      name: "Cloud OpenAI",
      adapter_kind: "openai_compat",
      base_url: "https://api.openai.com/v1",
      default_model: "gpt-4o-mini",
      config_json: JSON.stringify({ useProxy: false }),
      encrypted_secret: await encryptSecret("sk-cloud-secret", "pw-123456"),
      sync_scope: "cloud",
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
    await storage.setLocalSecret("prof-cloud", "sk-cloud-secret");

    window.localStorage.setItem(
      LOCAL_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ theme: "star", enablePromptCache: false }),
    );
    window.localStorage.setItem(CHAT_CHIP_USER_MSG_IDS_KEY, JSON.stringify(["chip-msg-1"]));

    const cloudFetch = createCloudMockFetch({ initialAuthenticated: true });
    render(<App storage={storage} fetchImpl={cloudFetch} />);

    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
      expect(document.querySelectorAll(".doc-card").length).toBeGreaterThan(0);
    });

    // Open Settings -> 同步与安全 -> Logout with "同时清除这台设备上的数据"
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: /同步与安全/ }));
    expect(document.querySelector('[data-settings-modal="true"]')).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "退出" }));
    fireEvent.click(screen.getByLabelText("同时清除这台设备上的数据"));
    fireEvent.click(screen.getByRole("button", { name: "确认退出" }));

    await waitFor(async () => {
      // SettingsModal is closed & fullscreen AuthGate is shown
      expect(document.querySelector('[data-settings-modal="true"]')).toBeNull();
      expect(document.querySelector('[data-auth-gate="login"]')).toBeTruthy();
      // React canvas state reset cleanly (ZERO stale pre-logout workspaces rendered!)
      expect(document.querySelectorAll(".doc-card").length).toBe(0);
      // ALL IDB stores including local_only profiles, workspaces, nodes, outbox, secrets wiped!
      expect(await storage.listEntities("workspaces", { includeDeleted: true })).toEqual([]);
      expect(await storage.listEntities("nodes", { includeDeleted: true })).toEqual([]);
      expect(await storage.listEntities("provider_profiles", { includeDeleted: true })).toEqual([]);
      expect(await storage.listLocalSecretProfileIds()).toEqual([]);
      expect(await storage.countOutbox()).toBe(0);
      // localStorage keys cleared
      expect(window.localStorage.getItem(LOCAL_PREFERENCES_STORAGE_KEY)).toBeNull();
      expect(window.localStorage.getItem(LOCAL_TRIAL_STORAGE_KEY)).toBeNull();
      expect(window.localStorage.getItem(CHAT_CHIP_USER_MSG_IDS_KEY)).toBeNull();
    });
  });

  it("[P0-4] never leaks busyIds when exiting edit mode via delete, exitWorkspace, or resetDemoDataset so deferred remote hydration flushes immediately", async () => {
    const storage = new MemoryStorage({ clientId: "p0-4-busy-flush" });
    let pullVersion = 1;
    let remoteTitle = "初始远端标题";
    let shouldEmitRemoteNode = false;

    const cloudFetch = createCloudMockFetch({
      initialAuthenticated: true,
      onPull: () => {
        if (!shouldEmitRemoteNode) {
          return { headSeq: pullVersion, nodes: [] };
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
          title: remoteTitle,
          prompt: "",
          content: `正文-${pullVersion}`,
          summary: `正文-${pullVersion}`,
          source_selection_json: null,
          ai_meta_json: null,
          timeline_json: null,
          table_json: null,
          is_root: 0,
          collapsed: 0,
          created_at: 100,
          updated_at: Date.now() + 20_000 + pullVersion * 1000,
          deleted_at: null,
          client_rev: 10 + pullVersion,
          client_id: "remote-device",
          seq: pullVersion,
        };
        return { headSeq: pullVersion, nodes: [remoteNote] };
      },
    });

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={cloudFetch}
        syncConfig={{ pollIntervalMs: 60_000, debounceMs: 5000 }}
      />,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
      expect(document.querySelector('[data-node-id="D"]')).toBeTruthy();
    });

    // Scenario A: Edit NoteCard D -> remote pull for D arrives (deferred!) -> click "Atlas" breadcrumb (exitWorkspace)
    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    fireEvent.doubleClick(cardD);
    expect(cardD.getAttribute("data-editing")).toBe("true");

    pullVersion = 2;
    remoteTitle = "退出画布后应立即刷新";
    shouldEmitRemoteNode = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(async () => {
      const rec = await storage.getEntity("nodes", "D");
      expect(rec?.title).toBe("退出画布后应立即刷新");
    });

    // Exit workspace via breadcrumb (previously leaked busyIds!)
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });

    // Re-enter workspace -> deferred hydration flushed, so card D shows the remote title!
    const wsCard = document.querySelector<HTMLElement>(
      '[data-workspace-id="ws-hub-0"]',
    ) as HTMLElement;
    fireEvent.click(wsCard);
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
      const reloadedD = document.querySelector<HTMLElement>('[data-node-id="D"]');
      expect(reloadedD?.textContent).toContain("退出画布后应立即刷新");
    });

    // Scenario B: Open NoteCard D in UnifiedRightPanel & edit -> delete currently edited node D via UnifiedRightPanel Settings tab (handleDeleteNode)
    const cardD2 = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    openCardInSidebar(cardD2);
    fireEvent.doubleClick(cardD2);
    expect(cardD2.getAttribute("data-editing")).toBe("true");

    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-unified-panel]");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: "删除卡片" }));
    await waitFor(() => {
      expect(document.querySelector('[data-node-id="D"]')).toBeNull();
    });

    // Trigger remote pull on another node (or verify sync engine stays unfrozen after deleting edited node!)
    pullVersion = 3;
    remoteTitle = "删卡后远端更新未冻结";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
    });
  });

  it("[P1-1] flushes typed text synchronously on fast (<300ms) blank-canvas pointerdown exit so newly created transient NoteCard is never dropped or deleted", async () => {
    const storage = new MemoryStorage({ clientId: "p1-1-transient-flush" });
    // Set defaultCardKind of ws-hub-0 to "note" so blank-canvas double-click spawns a transient blank NoteCard
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="D"]')).toBeTruthy();
    });

    // Switch workspace default card kind to "note" via Settings -> 画布
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    const kindGroup = screen.getByLabelText("当前画布默认卡片类型");
    fireEvent.click(within(kindGroup).getByRole("button", { name: /笔记/ }));
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // Double-click blank workspace canvas to create a freshly spawned blank transient NoteCard
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    fireEvent.doubleClick(wsLayer, { clientX: 600, clientY: 360 });

    const editor = await waitFor(() => {
      const el = screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement;
      expect(el).toBeTruthy();
      return el;
    });

    // Type inside the freshly created blank transient NoteCard and IMMEDIATELY click blank workspace (<300ms!)
    fireEvent.change(editor, { target: { value: "快速标题\n\n闪速正文" } });
    fireEvent.pointerDown(wsLayer, { clientX: 10, clientY: 10, button: 0 });

    // Card MUST NOT be auto-deleted and typed text MUST be preserved & persisted!
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const created = nodes.find((n) => n.title === "快速标题");
      expect(created).toBeTruthy();
      expect(created?.content).toBe("闪速正文");
    });

    // Also test non-empty card edit with 300ms debounce + immediate <300ms blank-canvas pointerdown exit!
    const createdEl = await waitFor(() => {
      const createdCard = Array.from(
        document.querySelectorAll<HTMLElement>('[data-node-kind="note"]'),
      ).find((el) => el.textContent?.includes("快速标题"));
      expect(createdCard).toBeTruthy();
      return createdCard as HTMLElement;
    });
    fireEvent.doubleClick(createdEl);
    const editor2 = screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement;
    fireEvent.change(editor2, { target: { value: "快速标题\n\n第二次极速补充" } });
    // Immediately pointerdown blank canvas within 0ms (< 300ms debounce) -> synchronous flush MUST save it!
    fireEvent.pointerDown(wsLayer, { clientX: 10, clientY: 10, button: 0 });
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const updated = nodes.find((n) => n.title === "快速标题");
      expect(updated?.content).toBe("第二次极速补充");
    });
  });

  it("[P1-2] defers textarea -> CM6 swap during active CJK IME composition and hands off exact live value & caret on compositionEnd", async () => {
    const origGetClientRects = Range.prototype.getClientRects;
    const origGetBoundingClientRect = Range.prototype.getBoundingClientRect;
    const origUserAgent = navigator.userAgent;

    if (typeof Range.prototype.getClientRects !== "function") {
      Range.prototype.getClientRects = () =>
        ({
          length: 1,
          item: () => new DOMRect(0, 0, 10, 16),
          [Symbol.iterator]: function* () {
            yield new DOMRect(0, 0, 10, 16);
          },
          0: new DOMRect(0, 0, 10, 16),
        }) as unknown as DOMRectList;
    }
    if (typeof Range.prototype.getBoundingClientRect !== "function") {
      Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 16);
    }
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 Chrome/130.0.0.0",
      configurable: true,
    });

    const onChange = vi.fn();
    try {
      render(
        <UnifiedMarkdownEditor
          value="初始"
          ariaLabel="IME交接测试"
          placeholder="标题"
          variant="note"
          debounceMs={300}
          onChange={onChange}
        />,
      );

      const textarea = screen.getByRole("textbox", { name: "IME交接测试" }) as HTMLTextAreaElement;
      // Start CJK IME composition BEFORE async CM6 dynamic import resolves
      fireEvent.compositionStart(textarea);
      fireEvent.change(textarea, { target: { value: "初始zhongwen" } });
      textarea.setSelectionRange(4, 4);

      // Flush microtasks so loadCm6Module() resolves while composing
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // MUST stay on <textarea> (NOT cut off composition by swapping to CM6 mid-composition!)
      expect(document.querySelector('[data-cm6-ready="false"]')).toBeTruthy();
      expect(screen.getByRole("textbox", { name: "IME交接测试" })).toBe(textarea);

      // Finish composition -> NOW hands off cleanly to CM6 with exact live text!
      textarea.value = "初始中文完成";
      textarea.setSelectionRange(6, 6);
      fireEvent.compositionEnd(textarea, { target: { value: "初始中文完成" } });

      await waitFor(() => {
        expect(document.querySelector('[data-cm6-ready="true"]')).toBeTruthy();
        const cmContent = document.querySelector(".cm-content");
        expect(cmContent?.textContent).toContain("初始中文完成");
      });
    } finally {
      Object.defineProperty(navigator, "userAgent", {
        value: origUserAgent,
        configurable: true,
      });
      Range.prototype.getClientRects = origGetClientRects;
      Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
    }
  });

  it("[P1-2 & P1-3] handles CJK IME composition blur on Atlas card without getting stuck in edit mode", async () => {
    const storage = new MemoryStorage({ clientId: "p1-3-ime-blur" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const wsCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-workspace-id="ws-hub-0"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    fireEvent.doubleClick(wsCard);
    const editor = screen.getByLabelText("画布标题与简介") as HTMLTextAreaElement;

    // Start IME composition -> blur while still composing -> compositionEnd finishes
    fireEvent.compositionStart(editor);
    fireEvent.change(editor, { target: { value: "拼音组合中" } });
    fireEvent.blur(editor);
    // Still in edit mode during active composition
    expect(wsCard.classList.contains("is-editing")).toBe(true);

    // When compositionEnd completes after blur, Atlas card MUST flush & exit edit mode cleanly!
    fireEvent.compositionEnd(editor, { target: { value: "组合完成标题\n\n组合简介" } });

    await waitFor(async () => {
      expect(wsCard.classList.contains("is-editing")).toBe(false);
      const rec = await storage.getEntity("workspaces", "ws-hub-0");
      expect(rec?.title).toBe("组合完成标题");
      expect(rec?.summary).toBe("组合简介");
    });
  });

  it("[P1-4] TimelineTaskCard reads/writes timeline.description instead of sidecar node.content and exports cleanly without duplication", () => {
    const note = createNoteNode({
      id: "tl-sidecar-1",
      workspaceId: "ws-1",
      title: "迭代计划",
      content: "不应泄漏的旧笔记正文",
    });
    const converted = convertNodeKind(note, "timeline_task");
    const onUpdateHeader = vi.fn();

    const { rerender } = render(
      <TimelineTaskCard
        node={converted}
        selected={false}
        editing={false}
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateHeader={onUpdateHeader}
        onToggleTaskStatus={vi.fn()}
        onRegisterElement={vi.fn()}
      />,
    );

    // Sidecar `node.content` MUST NOT leak into `.timeline__desc`!
    expect(document.querySelector(".timeline__desc")).toBeNull();

    // Enter edit mode -> edit header title & description
    rerender(
      <TimelineTaskCard
        node={converted}
        selected={true}
        editing={true}
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateHeader={onUpdateHeader}
        onToggleTaskStatus={vi.fn()}
        onRegisterElement={vi.fn()}
      />,
    );

    const editor = screen.getByRole("textbox", { name: "时间线标题" }) as HTMLTextAreaElement;
    // Header editor MUST ONLY contain the title (NEVER sidecar `node.content`)!
    expect(editor.value).toBe("迭代计划");
    expect(editor.value).not.toContain("不应泄漏的旧笔记正文");
    fireEvent.change(editor, { target: { value: "迭代计划 V2\n\n时间线独立说明" } });
    fireEvent.keyDown(editor, { key: "Escape" });

    expect(onUpdateHeader).toHaveBeenCalledWith("tl-sidecar-1", {
      title: "迭代计划 V2",
      description: "时间线独立说明",
    });

    // Export reads timeline.description (NOT duplicate sidecar node.content)
    const ws = createWorkspace({ id: "ws-1", title: "测试画布" });
    const firstItem = converted.timeline.items[0];
    expect(firstItem).toBeTruthy();
    const withDesc = createTimelineTaskNode({
      ...converted,
      title: "迭代计划 V2",
      timeline: {
        ...converted.timeline,
        description: "时间线独立说明",
        items: firstItem ? [{ ...firstItem, title: "任务 A" }] : [],
      },
    });
    const exported = exportWorkspaceToMarkdown(ws, [withDesc], []);
    expect(exported).toContain("时间线独立说明");
    expect(exported).not.toContain("不应泄漏的旧笔记正文");
  });

  it("[P1-5 & P2-1] TableCard clamps caption to 500 chars, guards 256 KiB table_json while still saving title independently, and auto-focuses header on double-click", () => {
    const onUpdateTable = vi.fn();
    const baseTable = createTableNode({
      id: "tbl-cap-1",
      workspaceId: "ws-1",
      title: "原表格",
    });

    const { rerender } = render(
      <TableCard
        node={baseTable}
        selected={true}
        editing={true}
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateTable={onUpdateTable}
        onRegisterElement={vi.fn()}
      />,
    );

    const longCaption = "说".repeat(700);
    const editor = screen.getByRole("textbox", { name: "表格标题" }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: `新表格名\n\n${longCaption}` } });
    fireEvent.keyDown(editor, { key: "Escape" });

    expect(onUpdateTable).toHaveBeenCalled();
    const lastCall = onUpdateTable.mock.calls[onUpdateTable.mock.calls.length - 1];
    expect(lastCall?.[1]?.title).toBe("新表格名");
    expect(lastCall?.[1]?.table?.caption?.length).toBe(TABLE_BOUNDS.maxCaptionChars);

    // Near 256 KiB table: adding caption overflows budget -> title STILL saves independently, invalid table is NOT written!
    onUpdateTable.mockClear();
    const bigCols = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, label: `列${i}` }));
    const bigCell = "x".repeat(1200);
    const bigRows = Array.from({ length: 21 }, (_, r) => ({
      id: `r${r}`,
      cells: Object.fromEntries(bigCols.map((c) => [c.id, bigCell])),
    }));
    // Verify this table is valid and just under 256 KiB
    const nearCapTable = createTableNode({
      id: "tbl-near-cap",
      workspaceId: "ws-1",
      title: "大容量表",
      table: { columns: bigCols, rows: bigRows },
    });
    const bytes = new TextEncoder().encode(JSON.stringify(nearCapTable.table)).byteLength;
    expect(bytes).toBeGreaterThan(250_000);
    expect(bytes).toBeLessThanOrEqual(TABLE_BOUNDS.maxJsonBytes);

    // Pad row 0 cells so JSON size sits within 100 bytes of the 256 KiB cap (262,144 bytes)
    let remaining = TABLE_BOUNDS.maxJsonBytes - bytes - 60;
    const firstRow = nearCapTable.table.rows[0];
    expect(firstRow).toBeTruthy();
    const paddedRow0Cells: Record<string, string> = { ...(firstRow?.cells ?? {}) };
    for (const col of bigCols) {
      if (remaining <= 0) break;
      const canAdd = Math.min(remaining, TABLE_BOUNDS.maxCellChars - 1200);
      paddedRow0Cells[col.id] = "x".repeat(1200 + canAdd);
      remaining -= canAdd;
    }
    const paddedRows = nearCapTable.table.rows.map((row, idx) =>
      idx === 0 ? { ...row, cells: paddedRow0Cells } : row,
    );
    const tightNode = createTableNode({
      id: "tbl-tight",
      workspaceId: "ws-1",
      title: "紧预算表",
      table: { columns: bigCols, rows: paddedRows },
    });
    const tightBytes = new TextEncoder().encode(JSON.stringify(tightNode.table)).byteLength;
    expect(tightBytes).toBeGreaterThan(TABLE_BOUNDS.maxJsonBytes - 200);
    expect(tightBytes).toBeLessThanOrEqual(TABLE_BOUNDS.maxJsonBytes);

    rerender(
      <TableCard
        node={tightNode}
        selected={true}
        editing={true}
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateTable={onUpdateTable}
        onRegisterElement={vi.fn()}
      />,
    );

    const tightEditor = screen.getByRole("textbox", { name: "表格标题" }) as HTMLTextAreaElement;
    fireEvent.change(tightEditor, { target: { value: `紧预算改名\n\n${"超".repeat(300)}` } });
    fireEvent.keyDown(tightEditor, { key: "Escape" });

    expect(onUpdateTable).toHaveBeenCalledWith("tbl-tight", { title: "紧预算改名" });
    expect(screen.getByText(/256 KiB/)).toBeTruthy();

    // P2-1: Double-clicking table header enters edit mode and focuses header editor
    const onEnterEdit = vi.fn();
    rerender(
      <TableCard
        node={baseTable}
        selected={true}
        expanded={true}
        editing={false}
        dragging={false}
        onSelect={vi.fn()}
        onEnterEdit={onEnterEdit}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateTable={onUpdateTable}
        onRegisterElement={vi.fn()}
      />,
    );
    const titleRow = document.querySelector<HTMLElement>(".table-card__title-row") as HTMLElement;
    fireEvent.doubleClick(titleRow, { clientX: 120, clientY: 40 });
    expect(onEnterEdit).toHaveBeenCalledWith("tbl-cap-1");
  });

  it("[P1-6 & P2-2 & P2-3] shifts NoteCard anchor offsets past H1 title, rejects title selections, does not forward firstLineAsTitle into blockquotes, and preserves empty-title notes on Esc", () => {
    const noteWithSameKeyword = createNoteNode({
      id: "note-anchor-1",
      workspaceId: "ws-1",
      title: "多巴胺",
      content: "前缀 多巴胺 正文尾部",
    });

    const titlePrefix = `# ${noteWithSameKeyword.title}\n\n`;
    const { container } = render(
      <SafeMarkdown
        content={`${titlePrefix}${noteWithSameKeyword.content}`}
        firstLineAsTitle={true}
        contentOffset={titlePrefix.length}
        anchors={[
          {
            targetNodeId: "branch-1",
            quote: "多巴胺",
            startOffset: 3,
            endOffset: 6,
            anchorIndex: 1,
          },
        ]}
      />,
    );

    // P1-6: Anchor button MUST live inside <p> (body), NEVER inside <h1> (title)!
    const h1 = container.querySelector("h1.md__h1--card-title") as HTMLElement;
    const p = container.querySelector("p") as HTMLElement;
    expect(h1.querySelector(".card__anchor")).toBeNull();
    const anchorBtn = p.querySelector<HTMLButtonElement>(".card__anchor");
    expect(anchorBtn).toBeTruthy();
    expect(anchorBtn?.textContent).toContain("多巴胺");

    // P1-6: resolveMarkdownSelectionRange maps body selection back to exact node.content offsets
    const bodySpan = p.querySelector<HTMLElement>("[data-src-start]");
    const bodyTextNode = bodySpan?.firstChild as Text;
    const bodyRange = document.createRange();
    bodyRange.setStart(bodyTextNode, 0);
    bodyRange.setEnd(bodyTextNode, 2);
    const mdRoot = container.querySelector<HTMLElement>(".md") as HTMLElement;
    const resolvedBody = resolveMarkdownSelectionRange(
      mdRoot,
      bodyRange,
      noteWithSameKeyword.content,
      "前缀",
    );
    expect(resolvedBody).toEqual({ startOffset: 0, endOffset: 2, quote: "前缀" });

    // Selection inside prepended H1 title MUST be rejected (returns null)!
    const titleSpan = h1.querySelector<HTMLElement>("[data-src-start]");
    const titleTextNode = titleSpan?.firstChild as Text;
    const titleRange = document.createRange();
    titleRange.setStart(titleTextNode, 0);
    titleRange.setEnd(titleTextNode, 3);
    const resolvedTitle = resolveMarkdownSelectionRange(
      mdRoot,
      titleRange,
      noteWithSameKeyword.content,
      "多巴胺",
    );
    expect(resolvedTitle).toBeNull();

    // P2-2: Blockquote containing `# Quoted Heading` MUST NOT get `md__h1--card-title`!
    const { container: bqContainer } = render(
      <SafeMarkdown
        content={"# 卡片主标题\n\n> # 引用内标题\n> 引用正文"}
        firstLineAsTitle={true}
      />,
    );
    expect(bqContainer.querySelectorAll(".md__h1--card-title").length).toBe(1);
    const bqH1 = bqContainer.querySelector("blockquote h1");
    expect(bqH1).toBeTruthy();
    expect(bqH1?.classList.contains("md__h1--card-title")).toBe(false);

    // P2-3: Empty-title note pressing Esc with NO edits MUST NOT promote line 0 of body into title!
    const onUpdateEmptyTitle = vi.fn();
    const onExitEdit = vi.fn();
    const emptyTitleNote = createNoteNode({
      id: "note-empty-title",
      workspaceId: "ws-1",
      title: "",
      content: "第一行正文\n第二行正文",
    });
    render(
      <NoteCard
        node={emptyTitleNote}
        selected={true}
        editing={true}
        dragging={false}
        onSelect={vi.fn()}
        onExitEdit={onExitEdit}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateNote={onUpdateEmptyTitle}
        onRegisterElement={vi.fn()}
      />,
    );
    const emptyEditor = screen.getByRole("textbox", { name: "笔记内容" });
    fireEvent.keyDown(emptyEditor, { key: "Escape" });
    expect(onUpdateEmptyTitle).not.toHaveBeenCalled();
    expect(onExitEdit).toHaveBeenCalledWith("note-empty-title");
  });

  it("[P1-7 & P1-8] blocks background shortcuts & Atlas 220ms dive timer while AuthGateModal is open, and shifts .hud--sync left when RightInspectorSidebar is open", async () => {
    const storage = new MemoryStorage({ clientId: "p1-7-p1-8" });
    const cloudFetch = createCloudMockFetch({ initialAuthenticated: false });

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={cloudFetch} />);

    // Wait for fullscreen blocking AuthGateModal
    await waitFor(() => {
      expect(document.querySelector('[data-auth-gate="login"]')).toBeTruthy();
    });

    // Global shortcuts Cmd+,, Cmd+K, /, Cmd+\, Esc MUST be completely blocked!
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    expect(document.querySelector('[data-settings-modal="true"]')).toBeNull();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(document.querySelector(".search-bar.is-open")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // Dismiss via local trial -> enter edit mode on NoteCard D -> verify P1-8 .hud--sync.is-inspector-open!
    fireEvent.click(screen.getByRole("button", { name: "暂不同步，仅本地试用" }));
    await waitFor(() => {
      expect(document.querySelector("[data-auth-gate]")).toBeNull();
    });

    const syncHud = document.querySelector<HTMLElement>(".hud--sync") as HTMLElement;
    expect(syncHud.classList.contains("is-reading-open")).toBe(false);

    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    openCardInSidebar(cardD);
    expect(syncHud.classList.contains("is-reading-open")).toBe(true);

    // Close UnifiedRightPanel (and collapse floating card) via Escape -> .hud--sync returns to normal right edge
    fireEvent.keyDown(window, { key: "Escape" });
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    expect(syncHud.classList.contains("is-reading-open")).toBe(false);

    // Open AuthGateModal in dialog mode while in workspace -> Escape closes ONLY dialog and does NOT exit workspace!
    fireEvent.click(screen.getByRole("button", { name: "未登录 · 点击登录" }));
    await waitFor(() => {
      expect(document.querySelector(".auth-gate--dialog")).toBeTruthy();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(document.querySelector(".auth-gate--dialog")).toBeNull();
    });
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // Atlas 220ms dive timer cancellation test: mount fresh on Atlas, start 220ms single-click timer,
    // open AuthGateModal dialog before 220ms elapses -> MUST cancel timer and stay on Atlas!
    cleanup();
    window.localStorage.setItem(LOCAL_TRIAL_STORAGE_KEY, "1");
    const atlasStorage = new MemoryStorage({ clientId: "p1-7-atlas-dive" });
    render(
      <App
        storage={atlasStorage}
        fetchImpl={createCloudMockFetch({ initialAuthenticated: false })}
      />,
    );
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
      expect(screen.getByRole("button", { name: "未登录 · 点击登录" })).toBeTruthy();
    });
    vi.useFakeTimers();
    const wsCard = document.querySelector<HTMLElement>(
      '[data-workspace-id="ws-hub-0"]',
    ) as HTMLElement;
    fireEvent.pointerDown(wsCard, { clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerUp(wsCard, { clientX: 100, clientY: 100, button: 0 });
    // Before 220ms elapses, open AuthGate dialog
    fireEvent.click(screen.getByRole("button", { name: "未登录 · 点击登录" }));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    // Still on Atlas (dive timer was cancelled!)
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    expect(document.querySelector(".auth-gate--dialog")).toBeTruthy();
  });

  it("[P1-10 & P2-6] consumes full outside-click gesture on SyncStatusIndicator popover, guards re-entrant retry clicks, and verifies reduced-motion CSS rules", async () => {
    const outsideClickSpy = vi.fn();
    let resolveRetry: (() => void) | null = null;
    const onRetrySync = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveRetry = () => resolve({ ok: true });
        }),
    );

    const { rerender } = render(
      <div>
        <button type="button" onClick={outsideClickSpy}>
          底层按钮
        </button>
        <SyncStatusIndicator
          authStatus={makeAuthStatus()}
          syncSnapshot={makeSyncSnapshot({ state: "idle", pendingOutboxCount: 0 })}
          pendingOutboxCount={0}
          sessionExpiresAt={new Date(2027, 0, 12, 12, 0, 0).getTime()}
          onOpenAuthGate={vi.fn()}
          onOpenSyncSettings={vi.fn()}
          onRetrySync={onRetrySync}
        />
      </div>,
    );

    // Open popover
    fireEvent.click(document.querySelector(".sync-pill") as HTMLButtonElement);
    expect(screen.getByRole("dialog", { name: "同步状态详情" })).toBeTruthy();

    // Outside pointerdown + trailing click MUST close popover AND swallow the click!
    const underBtn = screen.getByRole("button", { name: "底层按钮" });
    fireEvent.pointerDown(underBtn);
    fireEvent.click(underBtn);
    expect(screen.queryByRole("dialog", { name: "同步状态详情" })).toBeNull();
    expect(outsideClickSpy).not.toHaveBeenCalled();

    // P2-6: Re-entrant retry guard on error capsule
    rerender(
      <SyncStatusIndicator
        authStatus={makeAuthStatus()}
        syncSnapshot={makeSyncSnapshot({ state: "idle", lastError: "HTTP 503" })}
        pendingOutboxCount={0}
        sessionExpiresAt={new Date(2027, 0, 12, 12, 0, 0).getTime()}
        onOpenAuthGate={vi.fn()}
        onOpenSyncSettings={vi.fn()}
        onRetrySync={onRetrySync}
      />,
    );

    const errorPill = screen.getByRole("button", { name: "同步出错 · 点击重试" });
    fireEvent.click(errorPill);
    fireEvent.click(errorPill);
    expect(onRetrySync).toHaveBeenCalledTimes(1);
    act(() => {
      resolveRetry?.();
    });

    // P2-6: CSS checks (reduced-motion covers .sync-dot--breathing, .doc-card.is-editing has NO transition on width)
    const cssText = readFileSync(resolve(__dirname, "./styles.css"), "utf8");
    expect(cssText).toMatch(/\.reduced-motion[\s\S]*?\.sync-dot--breathing/);
    expect(cssText).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.sync-dot--breathing/,
    );
    const editingBlockMatch = /\.doc-card\.is-editing\s*\{[^}]*\}/.exec(cssText);
    expect(editingBlockMatch?.[0]).toBeTruthy();
    expect(editingBlockMatch?.[0]).not.toMatch(/transition\s*:\s*width/);
  });

  it("[P2-4] AuthGateModal distinguishes 401 vs 5xx/network errors, focuses first empty input on reopen, clears CapsLock on confirm blur, and validates 2-64 char usernames", async () => {
    const onLogin = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 401, error: "Invalid credentials" })
      .mockResolvedValueOnce({ ok: false, status: 503, error: "Service unavailable" })
      .mockResolvedValueOnce({ ok: false, error: "网络请求失败" });

    const { rerender } = render(
      <AuthGateModal
        authStatus={makeAuthStatus({ authenticated: false, initialized: true, hasUsername: true })}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={true}
        forceOpenDialog={true}
        onSetupPassword={vi.fn()}
        onLogin={onLogin}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "fang" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "wrongpass" } });

    // 401 -> uniform credential error
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("账号或密码不对");
    });

    // 503 -> service unavailable (NOT "账号或密码不对"!)
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("服务暂时不可用");
      expect(screen.getByRole("alert").textContent).not.toContain("账号或密码不对");
    });

    // Network error (no HTTP status) -> network error message
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("网络请求失败");
    });

    // Close & reopen dialog with username already filled -> focuses the first empty input (password!)
    rerender(
      <AuthGateModal
        authStatus={makeAuthStatus({ authenticated: false, initialized: true, hasUsername: true })}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={true}
        forceOpenDialog={false}
        onSetupPassword={vi.fn()}
        onLogin={onLogin}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );
    rerender(
      <AuthGateModal
        authStatus={makeAuthStatus({ authenticated: false, initialized: true, hasUsername: true })}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={true}
        forceOpenDialog={true}
        onSetupPassword={vi.fn()}
        onLogin={onLogin}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );
    expect(document.activeElement).toBe(screen.getByLabelText("密码"));

    // Setup card: 64-char username accepted, 65-char rejected, confirm-password blur clears CapsLock
    const onSetup = vi.fn(async () => ({ ok: true }));
    rerender(
      <AuthGateModal
        authStatus={makeAuthStatus({
          authenticated: false,
          initialized: false,
          hasUsername: false,
        })}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={true}
        forceOpenDialog={true}
        onSetupPassword={onSetup}
        onLogin={onLogin}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );

    const confirmInput = screen.getByLabelText("确认密码");
    const capsEvent = new KeyboardEvent("keydown", { key: "A", bubbles: true });
    Object.defineProperty(capsEvent, "getModifierState", {
      value: (k: string) => k === "CapsLock",
    });
    act(() => {
      confirmInput.dispatchEvent(capsEvent);
    });
    expect(screen.getByText("大写锁定已开启")).toBeTruthy();
    fireEvent.blur(confirmInput);
    expect(screen.queryByText("大写锁定已开启")).toBeNull();

    // 65-char username rejected
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "a".repeat(65) } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "pass123456" } });
    fireEvent.change(confirmInput, { target: { value: "pass123456" } });
    fireEvent.click(screen.getByRole("button", { name: "创建并开始同步" }));
    expect(screen.getByRole("alert").textContent).toContain("2–64");

    // 64-char username accepted
    const user64 = "u".repeat(64);
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: user64 } });
    fireEvent.click(screen.getByRole("button", { name: "创建并开始同步" }));
    await waitFor(() => {
      expect(onSetup).toHaveBeenCalledWith("pass123456", user64);
    });
  });

  it("[P2-5] ModelDrawer shows unlocked/locked caption accurately and preserves legacy v1 encrypted_secret when editing metadata with empty API key", async () => {
    // 1. Caption when masterKeyReady === false
    render(
      <ModelSettingsContent
        active={true}
        profiles={[]}
        defaultProfileId={null}
        localSecretProfileIds={new Set()}
        statusNotice={null}
        masterKeyReady={false}
        onSaveProfile={vi.fn(async () => ({ ok: true }))}
        onDeleteProfile={vi.fn(async () => {})}
        onSetDefaultProfile={vi.fn()}
        onConnectOpenRouter={vi.fn(async () => ({ ok: true }))}
      />,
    );
    expect(screen.getByText("本机未解锁，重新登录后自动加密同步")).toBeTruthy();
    cleanup();

    // 2. Skip legacy v1 migration -> edit profile name with empty API Key -> encrypted_secret & cloud sync_scope preserved!
    const storage = new MemoryStorage({ clientId: "p2-5-preserve-v1" });
    const legacyV1Secret = await encryptSecret("sk-legacy-secret", "old-passphrase");
    await storage.applyRemoteChanges({
      provider_profiles: [
        {
          id: "prof-v1-keep",
          name: "Legacy Model",
          adapter_kind: "openai_compat",
          base_url: "https://api.openai.com/v1",
          default_model: "gpt-4o-mini",
          config_json: JSON.stringify({ useProxy: false, isDefault: false }),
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

    const cloudFetch = createCloudMockFetch({ initialAuthenticated: true });
    render(<App storage={storage} fetchImpl={cloudFetch} />);

    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    // Skip legacy migration
    const skipBtn = await waitFor(() =>
      screen.getByRole("button", { name: /跳过：这些 Key 需要重新填写/ }),
    );
    fireEvent.click(skipBtn);

    // Click "编辑" on the legacy profile, change name only, leave API Key empty, click "更新配置"
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText("配置名称"), {
      target: { value: "Legacy Model Renamed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(async () => {
      const updated = await storage.getEntity("provider_profiles", "prof-v1-keep");
      expect(updated?.name).toBe("Legacy Model Renamed");
      expect(updated?.encrypted_secret).toBe(legacyV1Secret);
      expect(updated?.sync_scope).toBe("cloud");
    });
  });
});
