import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EditorView } from "@codemirror/view";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { LOCAL_TRIAL_STORAGE_KEY } from "./components/AuthGateModal.js";
import { mountCm6Editor } from "./components/cm6EditorLoader.js";
import { SafeMarkdown } from "./components/SafeMarkdown.js";
import { UnifiedMarkdownEditor } from "./components/UnifiedMarkdownEditor.js";
import { useCloudAndModelRuntime } from "./hooks/useCloudAndModelRuntime.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new Error("Offline");
  }) as unknown as typeof fetch;
}

function createCloudMockFetch(options?: {
  initialAuthenticated?: boolean;
  onLogin?: () => void;
  onLogout?: () => void;
}): typeof fetch {
  let authenticated = options?.initialAuthenticated ?? false;
  const username = "fang";
  const vaultSalt = "MDEyMzQ1Njc4OWFiY2RlZg==";

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/auth/status")) {
      return new Response(
        JSON.stringify({
          initialized: true,
          authenticated,
          hasEnvPassword: false,
          hasUsername: true,
          username: authenticated ? username : null,
          vaultSalt: authenticated ? vaultSalt : null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/auth/login") && init?.method === "POST") {
      options?.onLogin?.();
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
      options?.onLogout?.();
      authenticated = false;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/api/sync/pull")) {
      return new Response(
        JSON.stringify({
          headSeq: 1,
          nextCursor: 1,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/sync/push")) {
      return new Response(JSON.stringify({ serverSeq: 1, accepted: [], conflicts: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  }) as unknown as typeof fetch;
}

function installRangeRectPolyfill(): () => void {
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
  return () => {
    Range.prototype.getClientRects = origGetClientRects;
    Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
  };
}

describe("ADHD-Brainstorm PR #18 Round 3 Regressions (5 P1 + 4 P2)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("[P1-1] ignores programmatic textarea select during mount so CM6 posAtCoords works on double-click, while genuine user interaction preserves selection", async () => {
    const restoreRange = installRangeRectPolyfill();
    const uaSpy = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36");
    const posAtCoordsSpy = vi.spyOn(EditorView.prototype, "posAtCoords").mockReturnValue(6);

    try {
      // Case A: programmatic setSelectionRange / select event fired during fallback textarea mount MUST NOT suppress posAtCoords
      const first = render(
        <UnifiedMarkdownEditor
          value={"标题行\n正文第二行内容"}
          ariaLabel="测试编辑器A"
          initialClickCoords={{ x: 144, y: 92 }}
          onChange={vi.fn()}
        />,
      );
      const fallbackA = first.container.querySelector<HTMLTextAreaElement>("textarea");
      expect(fallbackA).toBeTruthy();
      fireEvent.select(fallbackA as HTMLTextAreaElement);

      await waitFor(() => {
        expect(first.container.querySelector('[data-cm6-ready="true"]')).toBeTruthy();
      });
      expect(posAtCoordsSpy).toHaveBeenCalledWith({ x: 144, y: 92 });
      first.unmount();

      // Case B: genuine user interaction (keyDown / pointerDown / change) BEFORE CM6 loads MUST preserve user selection and NOT override with posAtCoords
      posAtCoordsSpy.mockClear();
      const second = render(
        <UnifiedMarkdownEditor
          value={"标题行\n正文第二行内容"}
          ariaLabel="测试编辑器B"
          initialClickCoords={{ x: 144, y: 92 }}
          onChange={vi.fn()}
        />,
      );
      const fallbackB = second.container.querySelector<HTMLTextAreaElement>("textarea");
      expect(fallbackB).toBeTruthy();
      fireEvent.pointerDown(fallbackB as HTMLTextAreaElement);
      fireEvent.keyDown(fallbackB as HTMLTextAreaElement, { key: "ArrowLeft" });
      fallbackB?.setSelectionRange(1, 3);

      await waitFor(() => {
        expect(second.container.querySelector('[data-cm6-ready="true"]')).toBeTruthy();
      });
      expect(posAtCoordsSpy).not.toHaveBeenCalled();
      second.unmount();
    } finally {
      uaSpy.mockRestore();
      posAtCoordsSpy.mockRestore();
      restoreRange();
    }
  });

  it("[P1-3] sets inert + aria-hidden='true' on .stage and background HUD/sidebar containers while AuthGateModal is open, and guards .doc-card interactions", async () => {
    const storage = new MemoryStorage({ clientId: "r3-p1-3-inert" });
    const cloudFetch = createCloudMockFetch({ initialAuthenticated: false });

    render(<App storage={storage} fetchImpl={cloudFetch} />);

    await waitFor(() => {
      expect(document.querySelector('[data-auth-gate="login"]')).toBeTruthy();
    });

    const stage = document.querySelector<HTMLElement>(".stage");
    const topLeftHud = document.querySelector<HTMLElement>(".hud--top-left");
    const dockHud = document.querySelector<HTMLElement>("[data-hud-dock]");
    const sysHud = document.querySelector<HTMLElement>("[data-hud-sys]");
    const syncHud = document.querySelector<HTMLElement>("[data-sync-indicator]");
    const leftSidebar = document.querySelector<HTMLElement>("[data-left-sidebar]");

    for (const el of [stage, topLeftHud, dockHud, sysHud, syncHud, leftSidebar]) {
      expect(el).toBeTruthy();
      expect(el?.hasAttribute("inert")).toBe(true);
      expect(el?.getAttribute("aria-hidden")).toBe("true");
    }

    // AuthGateModal itself must NOT be inert or aria-hidden
    const authGate = document.querySelector<HTMLElement>('[data-auth-gate="login"]');
    expect(authGate?.hasAttribute("inert")).toBe(false);
    expect(authGate?.getAttribute("aria-hidden")).toBeNull();

    // .doc-card must ignore click, doubleClick, Enter, and Space while AuthGateModal is open
    const docCard = document.querySelector<HTMLElement>('[data-workspace-id="ws-hub-0"]');
    expect(docCard).toBeTruthy();
    fireEvent.click(docCard as HTMLElement);
    fireEvent.keyDown(docCard as HTMLElement, { key: "Enter" });
    fireEvent.keyDown(docCard as HTMLElement, { key: " " });
    fireEvent.doubleClick(docCard as HTMLElement);

    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    expect(screen.queryByLabelText("画布标题与简介")).toBeNull();

    // After dismissing via local trial, inert and aria-hidden are removed
    fireEvent.click(screen.getByRole("button", { name: "暂不同步，仅本地试用" }));
    await waitFor(() => {
      expect(document.querySelector("[data-auth-gate]")).toBeNull();
    });
    expect(stage?.hasAttribute("inert")).toBe(false);
    expect(stage?.getAttribute("aria-hidden")).toBeNull();
    expect(topLeftHud?.hasAttribute("inert")).toBe(false);
    expect(sysHud?.hasAttribute("inert")).toBe(false);
  });

  it("[P1-4] eliminates 300ms initial same-origin canvas flash with immediate blank surface-canvas overlay + inert .stage, then reveals '连接中…' after 300ms", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage({ clientId: "r3-p1-4-probe-flash" });

    let resolveStatusProbe!: (res: Response) => void;
    const pendingFetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveStatusProbe = resolve;
        }),
    ) as unknown as typeof fetch;

    render(<App storage={storage} fetchImpl={pendingFetch} />);

    // Frame 0 (t = 0ms): solid blank overlay is IMMEDIATELY present, .stage is inert, and NO "连接中…" text yet!
    const connectingOverlay = document.querySelector<HTMLElement>('[data-auth-gate="connecting"]');
    const stage = document.querySelector<HTMLElement>(".stage");
    expect(connectingOverlay).toBeTruthy();
    expect(connectingOverlay?.classList.contains("auth-gate--connecting")).toBe(true);
    expect(screen.queryByText("连接中…")).toBeNull();
    expect(stage?.hasAttribute("inert")).toBe(true);
    expect(stage?.getAttribute("aria-hidden")).toBe("true");

    // Advance >= 300ms: "连接中…" fades in cleanly
    act(() => {
      vi.advanceTimersByTime(310);
    });
    expect(screen.getByText("连接中…")).toBeTruthy();

    // Once probe settles as unreachable/local-only, overlay disappears and .stage becomes interactive
    await act(async () => {
      resolveStatusProbe(new Response("<html>static</html>", { status: 200 }));
      await Promise.resolve();
    });
    expect(document.querySelector("[data-auth-gate]")).toBeNull();
    expect(stage?.hasAttribute("inert")).toBe(false);
    expect(stage?.getAttribute("aria-hidden")).toBeNull();
  });

  it("[P1-5a] blocks editor unmount flush write-back during logout clearLocalData and withholds AuthGateModal until IDB wipe completes", async () => {
    const storage = new MemoryStorage({ clientId: "r3-p1-5-unmount-race" });
    let resolveClear!: () => void;
    const origClear = storage.clearAllLocalData.bind(storage);
    const clearSpy = vi.spyOn(storage, "clearAllLocalData").mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        resolveClear = resolve;
      });
      await origClear();
    });

    const cloudFetch = createCloudMockFetch({ initialAuthenticated: true });
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={cloudFetch} />);

    await waitFor(async () => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
      expect((await storage.listEntities("nodes")).length).toBeGreaterThan(0);
    });

    // Open NoteCard D in edit mode and enter an unsaved edit inside the 300ms debounce window
    const noteCardD = document.querySelector<HTMLElement>('[data-node-id="D"]');
    expect(noteCardD).toBeTruthy();
    fireEvent.doubleClick(noteCardD as HTMLElement);
    const editor = screen.getByRole("textbox", { name: "笔记内容" });
    fireEvent.change(editor, { target: { value: "绝不能复活的未保存草稿\n\n清理后应彻底消失" } });

    // Open Sync settings via top-right SyncStatusIndicator while NoteCard D remains mounted in edit mode
    const syncPill = document.querySelector<HTMLButtonElement>(
      '[data-sync-indicator="idle"] .sync-pill',
    );
    expect(syncPill).toBeTruthy();
    fireEvent.click(syncPill as HTMLButtonElement);
    fireEvent.click(screen.getByRole("button", { name: /同步设置/ }));
    fireEvent.click(screen.getByRole("button", { name: "退出" }));
    fireEvent.click(screen.getByLabelText("同时清除这台设备上的数据"));
    fireEvent.click(screen.getByRole("button", { name: "确认退出" }));

    // Wait until storage.clearAllLocalData is actively in-flight
    await waitFor(() => {
      expect(clearSpy).toHaveBeenCalledTimes(1);
    });

    // AuthGateModal MUST NOT appear before the local wipe finishes!
    expect(document.querySelector('[data-auth-gate="login"]')).toBeNull();

    // Complete the wipe
    await act(async () => {
      resolveClear();
      await Promise.resolve();
    });

    await waitFor(async () => {
      expect(document.querySelector('[data-auth-gate="login"]')).toBeTruthy();
      expect(await storage.listEntities("nodes", { includeDeleted: true })).toEqual([]);
      expect(await storage.listEntities("workspaces", { includeDeleted: true })).toEqual([]);
      expect(await storage.countOutbox()).toBe(0);
    });
  });

  it("[P1-5b] queues concurrent handleLogin behind an in-flight slow handleLogout({ clearLocalData: true }) wipe", async () => {
    const storage = new MemoryStorage({ clientId: "r3-p1-5-relogin-race" });
    const now = Date.now();
    await storage.putEntity("workspaces", {
      id: "ws-old-user",
      title: "旧账号画布",
      summary: "",
      x: 0,
      y: 0,
      theme_token: "paper",
      pinned: 1,
      default_card_kind: "note",
      viewport_json: "{}",
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });

    const events: string[] = [];
    let resolveClear!: () => void;
    const origClear = storage.clearAllLocalData.bind(storage);
    vi.spyOn(storage, "clearAllLocalData").mockImplementation(async () => {
      events.push("clear:start");
      await new Promise<void>((resolve) => {
        resolveClear = resolve;
      });
      await origClear();
      events.push("clear:done");
    });

    const cloudFetch = createCloudMockFetch({
      initialAuthenticated: true,
      onLogin: () => events.push("login:request"),
      onLogout: () => events.push("logout:request"),
    });

    const { result } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: cloudFetch,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.authProbeSettled).toBe(true);
      expect(result.current.authStatus.authenticated).toBe(true);
    });

    // Start slow logout-with-clear, then immediately attempt re-login while wipe is still pending
    let logoutPromise!: Promise<void>;
    act(() => {
      logoutPromise = result.current.handleLogout({ clearLocalData: true });
    });

    await waitFor(() => {
      expect(events).toContain("clear:start");
    });

    // Auth status MUST still not have revealed unauthenticated state before wipe finishes
    expect(result.current.authStatus.authenticated).toBe(true);

    let loginPromise!: Promise<{ ok: boolean }>;
    act(() => {
      loginPromise = result.current.handleLogin("pass-123456", "fang");
    });

    // Flush microtasks: /api/auth/login MUST wait for clearAllLocalData to finish!
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(events).not.toContain("login:request");

    // Release the wipe and verify strict ordering: clear:start -> clear:done -> login:request
    await act(async () => {
      resolveClear();
      await Promise.all([logoutPromise, loginPromise]);
    });

    expect(events.indexOf("clear:done")).toBeGreaterThan(-1);
    expect(events.indexOf("login:request")).toBeGreaterThan(events.indexOf("clear:done"));
    expect(await storage.listEntities("workspaces", { includeDeleted: true })).toEqual([]);
    expect(result.current.authStatus.authenticated).toBe(true);
  });

  it("[P2-1] scopes SafeMarkdown Pass 2 quote-fallback anchor search to body text (>= contentOffset) instead of matching the H1 title", () => {
    const markdown = "# 核心目标\n\n我们需要围绕核心目标拆解三个阶段";
    const bodyOffset = "# 核心目标\n\n".length;

    const { container } = render(
      <SafeMarkdown
        content={markdown}
        firstLineAsTitle={true}
        contentOffset={bodyOffset}
        anchors={[
          {
            quote: "核心目标",
            targetNodeId: "branch-target-1",
            anchorIndex: 1,
          },
        ]}
      />,
    );

    const h1 = container.querySelector("h1");
    const paragraph = container.querySelector("p");
    expect(h1?.querySelector(".card__anchor")).toBeNull();

    const bodyAnchor = paragraph?.querySelector(".card__anchor");
    expect(bodyAnchor).toBeTruthy();
    expect(bodyAnchor?.textContent).toContain("核心目标");
    expect(paragraph?.querySelector("sup")?.textContent).toBe("1");
  });

  it("[P2-2] flushes active transient editor BEFORE cleanupOrPromoteTransientNode when switching workspaces via SearchBar", async () => {
    window.localStorage.setItem(LOCAL_TRIAL_STORAGE_KEY, "1");
    const storage = new MemoryStorage({ clientId: "r3-p2-2-search-flush" });
    const offlineFetch = createOfflineFetch();

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={offlineFetch} />);

    await waitFor(async () => {
      expect((await storage.listEntities("nodes")).length).toBeGreaterThan(0);
    });

    // Switch workspace default card kind to "note" so blank-canvas dblclick spawns a transient blank NoteCard
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    const kindGroup = screen.getByLabelText("当前画布默认卡片类型");
    fireEvent.click(within(kindGroup).getByRole("button", { name: /笔记/ }));
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    fireEvent.doubleClick(wsLayer, { clientX: 600, clientY: 360 });

    const editor = await screen.findByRole("textbox", { name: "笔记内容" });
    // First edit emits immediately; second edit sits inside the 300ms debounce timer (NOT yet emitted!)
    fireEvent.change(editor, { target: { value: "初始" } });
    fireEvent.change(editor, { target: { value: "跨画布搜索前刚输入的完整笔记" } });

    // Open SearchBar immediately (within 300ms debounce window) and select a node hit in another workspace
    const searchInput = screen.getByRole("searchbox", { name: "搜索画布与卡片" });
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "长文写作结构 · 灵感速记" } });
    // Switch search scope from current workspace to all workspaces
    const allScopeTab = screen.getByRole("tab", { name: /全部/ });
    fireEvent.click(allScopeTab);

    // Keep a fresh debounced edit in-flight right before selecting the cross-workspace search hit
    fireEvent.change(editor, { target: { value: "跨画布搜索前刚输入的完整笔记" } });

    const hitOption = await screen.findByRole("option", { name: /长文写作结构 · 灵感速记/ });
    fireEvent.click(hitOption);

    // Transient note in ws-hub-0 MUST have its debounced edit flushed BEFORE promotion to storage!
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes");
      const promoted = nodes.find((n) => n.title === "跨画布搜索前刚输入的完整笔记");
      expect(promoted).toBeTruthy();
      expect(promoted?.workspace_id).toBe("ws-hub-0");
    });
  });

  it("[P2-3] defers CM6 compositionend read by a microtask and keeps Safari keyCode=229 keydown defaultPrevented=false", async () => {
    const restoreRange = installRangeRectPolyfill();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onCompositionEnd = vi.fn();
    const onSaveAndExit = vi.fn();

    try {
      const mounted = mountCm6Editor({
        parent: host,
        initialDoc: "标题\n正文",
        placeholder: "标题",
        ariaLabel: "P2-3 CM6 测试",
        disableTab: false,
        saveOnModEnter: true,
        autoFocus: true,
        deferInitialFocus: true,
        onDocChanged: vi.fn(),
        onCompositionEnd,
        onSaveAndExit,
        onFocusChange: vi.fn(),
      });
      mounted.positionAndFocus({ selection: { anchor: 1, head: 2 } });

      const cmContent = host.querySelector<HTMLElement>(".cm-content");
      expect(cmContent).toBeTruthy();

      // 1. compositionend MUST NOT fire synchronously before CM6 observer.flush(), and MUST fire on the microtask
      cmContent?.dispatchEvent(new Event("compositionend", { bubbles: true }));
      expect(onCompositionEnd).not.toHaveBeenCalled();
      await Promise.resolve();
      expect(onCompositionEnd).toHaveBeenCalledTimes(1);
      expect(onCompositionEnd).toHaveBeenCalledWith("标题\n正文");

      // 2. Safari IME keyCode=229 on Escape and Mod-Enter MUST NOT call onSaveAndExit AND MUST NOT preventDefault
      const safariEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(safariEsc, "keyCode", { value: 229 });
      cmContent?.dispatchEvent(safariEsc);
      expect(safariEsc.defaultPrevented).toBe(false);

      const safariModEnter = new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(safariModEnter, "keyCode", { value: 229 });
      cmContent?.dispatchEvent(safariModEnter);
      expect(safariModEnter.defaultPrevented).toBe(false);
      expect(onSaveAndExit).not.toHaveBeenCalled();
      expect(mounted.getDoc()).toBe("标题\n正文");

      mounted.destroy();
    } finally {
      host.remove();
      restoreRange();
    }
  });

  it("[P2-4] disables transitions on .auth-gate__input, .auth-gate__submit, and .sync-pill under both reduced-motion selectors and prefers-reduced-motion media query", () => {
    const css = readFileSync(resolve(__dirname, "./styles.css"), "utf8");
    const reducedSection = css.slice(css.indexOf("/* v0.3 reduced-motion rules"));

    for (const selector of [
      ".reduced-motion .auth-gate__input",
      ".reduced-motion .auth-gate__submit",
      ".reduced-motion .sync-pill",
      '[data-motion="reduced"] .auth-gate__input',
      '[data-motion="reduced"] .auth-gate__submit',
      '[data-motion="reduced"] .sync-pill',
      '[data-reduced-motion="true"] .auth-gate__input',
      '[data-reduced-motion="true"] .auth-gate__submit',
      '[data-reduced-motion="true"] .sync-pill',
    ]) {
      expect(reducedSection).toContain(selector);
    }

    const mediaBlock = reducedSection.slice(
      reducedSection.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(mediaBlock).toContain(".auth-gate__input");
    expect(mediaBlock).toContain(".auth-gate__submit");
    expect(mediaBlock).toContain(".sync-pill");
    expect(mediaBlock).toContain("transition: none;");
  });

  it("[Hotfix P1] persists .md-editor on CM6 view.dom via EditorView.editorAttributes across mount, focus, dispatch, blur, and re-focus, and keeps .md-h1 / .md-syn decorations", async () => {
    const restoreRange = installRangeRectPolyfill();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const host = document.createElement("div");
    document.body.appendChild(host);

    try {
      const mounted = mountCm6Editor({
        parent: host,
        initialDoc: "# Title\n**bold**",
        placeholder: "标题",
        ariaLabel: "CM6 editorAttributes 回归测试",
        disableTab: false,
        saveOnModEnter: true,
        autoFocus: false,
        onDocChanged: vi.fn(),
        onCompositionEnd: vi.fn(),
        onSaveAndExit: vi.fn(),
        onFocusChange: vi.fn(),
      });

      const cmEditorEl = host.querySelector<HTMLElement>(".cm-editor");
      expect(cmEditorEl).toBeTruthy();
      const view = EditorView.findFromDOM(cmEditorEl as HTMLElement);
      expect(view).toBeTruthy();
      const editorView = view as EditorView;

      // 1. Initial mount: .md-editor present, line 0 has .md-h1, syntax markers have .md-syn
      expect(editorView.dom.classList.contains("md-editor")).toBe(true);
      const initialLines = editorView.contentDOM.querySelectorAll(".cm-line");
      expect(initialLines[0]?.classList.contains("md-h1")).toBe(true);
      expect(initialLines[1]?.classList.contains("md-h1")).toBe(false);
      const initialSynTokens = Array.from(editorView.contentDOM.querySelectorAll(".md-syn")).map(
        (el) => el.textContent,
      );
      expect(initialSynTokens).toContain("# ");
      expect(initialSynTokens.filter((token) => token === "**")).toHaveLength(2);

      // 2. Focus cycle (triggers CM6 updateAttrs toggling .cm-focused)
      editorView.focus();
      editorView.contentDOM.dispatchEvent(new FocusEvent("focus"));
      await waitFor(() => {
        expect(editorView.dom.classList.contains("cm-focused")).toBe(true);
      });
      expect(editorView.dom.classList.contains("md-editor")).toBe(true);

      // 3. Dispatch transaction (triggers view update + updateAttrs while focused)
      editorView.dispatch({
        changes: { from: editorView.state.doc.length, insert: " text" },
      });
      expect(editorView.dom.classList.contains("md-editor")).toBe(true);
      expect(
        editorView.contentDOM.querySelectorAll(".cm-line")[0]?.classList.contains("md-h1"),
      ).toBe(true);
      const updatedSynTokens = Array.from(editorView.contentDOM.querySelectorAll(".md-syn")).map(
        (el) => el.textContent,
      );
      expect(updatedSynTokens).toContain("# ");
      expect(updatedSynTokens.filter((token) => token === "**")).toHaveLength(2);

      // 4. Blur cycle (triggers CM6 updateAttrs removing .cm-focused)
      editorView.contentDOM.blur();
      editorView.contentDOM.dispatchEvent(new FocusEvent("blur"));
      await waitFor(() => {
        expect(editorView.dom.classList.contains("cm-focused")).toBe(false);
      });
      expect(editorView.dom.classList.contains("md-editor")).toBe(true);

      // 5. Re-focus cycle (triggers CM6 updateAttrs re-adding .cm-focused)
      editorView.focus();
      editorView.contentDOM.dispatchEvent(new FocusEvent("focus"));
      await waitFor(() => {
        expect(editorView.dom.classList.contains("cm-focused")).toBe(true);
      });
      expect(editorView.dom.classList.contains("md-editor")).toBe(true);

      // 6. Focus outline suppression: both CM6 EditorView.theme and higher-specificity CSS rule exist
      const mountedStyles = Array.from(document.querySelectorAll("style"))
        .map((styleEl) => styleEl.textContent ?? "")
        .join("\n");
      expect(mountedStyles).toMatch(/\.cm-focused\s*\{[^}]*outline:\s*none/);
      const css = readFileSync(resolve(__dirname, "./styles.css"), "utf8");
      expect(css).toContain(".unified-md-editor .md-editor.cm-focused");

      mounted.destroy();
    } finally {
      host.remove();
      restoreRange();
    }
  });
});
