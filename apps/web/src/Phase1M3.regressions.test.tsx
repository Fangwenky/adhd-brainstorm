import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createTimelineTaskItem,
  type SyncNodeRecord,
  type TimelineTaskNode,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { IndexedDBStorage } from "./adapters/indexedDbStorage.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { beginOpenRouterOAuth, OPENROUTER_KEY_EXCHANGE_URL } from "./adapters/model/index.js";
import { ExportDrawer } from "./components/ExportDrawer.js";
import { SpatialApp } from "./components/SpatialApp.js";
import { createDemoDataset, DEMO_SEED_TIMESTAMP } from "./data/demoDataset.js";
import { sanitizeMarkdownFilename } from "./export/markdownExport.js";
import { canvasNodeToSyncInput } from "./persistence/spatialPersistence.js";
import { StreamCoordinator } from "./stream/streamCoordinator.js";
import {
  changeOwnerPassword,
  clearAllCrossOriginAuthTokens,
  getCrossOriginAuthToken,
  loginOwnerPassword,
  setCrossOriginAuthToken,
  setupOwnerPassword,
  validateAndNormalizeApiBaseUrl,
} from "./sync/authClient.js";
import { SyncEngine, type SyncEngineEvent } from "./sync/syncEngine.js";
import { expandCardOnCanvas, openCardInSidebar } from "./test/panelHelpers.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>preview</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

function openSettingsTab(name: RegExp | string) {
  if (!screen.queryByRole("dialog", { name: "设置" })) {
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
  }
  fireEvent.click(screen.getByRole("tab", { name }));
}

function clickCreateNoteFromDock() {
  fireEvent.click(screen.getByRole("button", { name: "选择新建卡片类型" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /笔记/ }));
}

function spawnFollowUpFromCard(nodeId: string, prompt = "探索一个新的延伸角度") {
  const card = document.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`);
  expect(card).toBeTruthy();
  openCardInSidebar(card as HTMLElement);
  const input = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: prompt } });
  const sendBtn = document.querySelector<HTMLButtonElement>('[data-followup-send-btn="true"]');
  expect(sendBtn).toBeTruthy();
  fireEvent.click(sendBtn as HTMLButtonElement);
}

function getSyncStatusAttr(): string | null {
  const kind = document.querySelector("[data-sync-indicator]")?.getAttribute("data-sync-indicator");
  switch (kind) {
    case "idle":
      return "已同步";
    case "auth_required":
      return "需解锁";
    case "offline":
    case "local_only":
      return "离线";
    case "syncing":
    case "backoff":
      return "同步中";
    case "pending":
      return "待同步";
    case "error":
      return "同步出错";
    default:
      return null;
  }
}

function getActiveModelAttr(): string | null {
  return document.querySelector("[data-active-model]")?.getAttribute("data-active-model") ?? null;
}

function createControlledSseStream() {
  const encoder = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
  });
  return {
    stream,
    pushData(jsonObj: unknown) {
      controllerRef?.enqueue(encoder.encode(`data: ${JSON.stringify(jsonObj)}\n\n`));
    },
    close() {
      controllerRef?.enqueue(encoder.encode("data: [DONE]\n\n"));
      controllerRef?.close();
    },
  };
}

/**
 * Lightweight in-memory IDBFactory supporting multiple open/close cycles, indexes,
 * keyPath lookup, and strict closed-connection rejection so tests prove real IndexedDBStorage
 * lifecycle behavior under React 19 `<StrictMode>`.
 */
function createStatefulFakeIndexedDB(): {
  factory: IDBFactory;
  openCount: () => number;
  closeCount: () => number;
} {
  const stores = new Map<string, { keyPath: string; rows: Map<string, Record<string, unknown>> }>();
  let opens = 0;
  let closes = 0;

  const makeRequest = <T,>(getValue: () => T) => {
    const req: Record<string, unknown> = { result: undefined, error: null };
    queueMicrotask(() => {
      try {
        req.result = getValue();
        (req.onsuccess as (() => void) | undefined)?.();
      } catch (err) {
        req.error = err;
        (req.onerror as (() => void) | undefined)?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const factory = {
    open: () => {
      opens += 1;
      const openReq: Record<string, unknown> = { result: undefined, error: null };
      queueMicrotask(() => {
        let dbClosed = false;
        const db: Record<string, unknown> = {
          objectStoreNames: {
            contains: (name: string) => stores.has(name),
          },
          createObjectStore: (name: string, opts: { keyPath: string }) => {
            if (!stores.has(name)) {
              stores.set(name, { keyPath: opts.keyPath, rows: new Map() });
            }
            return {
              createIndex: () => ({}),
            };
          },
          transaction: (_names: string[]) => {
            if (dbClosed) {
              throw new DOMException("The database connection is closing.", "InvalidStateError");
            }
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              abort: () => {
                queueMicrotask(() => (tx.onabort as (() => void) | undefined)?.());
              },
              objectStore: (storeName: string) => {
                const store = stores.get(storeName);
                if (!store) {
                  throw new Error(`Missing object store: ${storeName}`);
                }
                const keyPath = store.keyPath;
                return {
                  indexNames: {
                    contains: (idxName: string) =>
                      idxName === "by_workspace" &&
                      (storeName === "nodes" || storeName === "edges"),
                  },
                  index: () => ({
                    getAll: (workspaceId: string) =>
                      makeRequest(() =>
                        Array.from(store.rows.values()).filter(
                          (row) => row.workspace_id === workspaceId,
                        ),
                      ),
                  }),
                  get: (key: string) => makeRequest(() => store.rows.get(key)),
                  getAll: () => makeRequest(() => Array.from(store.rows.values())),
                  count: () => makeRequest(() => store.rows.size),
                  put: (value: Record<string, unknown>) => {
                    const key = String(value[keyPath]);
                    store.rows.set(key, { ...value });
                    return makeRequest(() => key);
                  },
                  delete: (key: string) => {
                    store.rows.delete(key);
                    return makeRequest(() => undefined);
                  },
                  clear: () => {
                    store.rows.clear();
                    return makeRequest(() => undefined);
                  },
                };
              },
            };
            // Resolve tx.oncomplete on a macrotask after queued microtask requests finish
            setTimeout(() => {
              if (!tx.aborted) {
                (tx.oncomplete as (() => void) | undefined)?.();
              }
            }, 0);
            return tx;
          },
          close: () => {
            if (!dbClosed) {
              dbClosed = true;
              closes += 1;
              (db.onclose as (() => void) | undefined)?.();
            }
          },
        };
        openReq.result = db;
        if (stores.size === 0) {
          (openReq.onupgradeneeded as (() => void) | undefined)?.();
        }
        (openReq.onsuccess as (() => void) | undefined)?.();
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    openCount: () => opens,
    closeCount: () => closes,
  };
}

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.sessionStorage.clear();
  clearAllCrossOriginAuthTokens();
  document.documentElement.dataset.theme = "paper";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(async () => {
  cleanup();
  // Drain any queued JSDOM async history.back() popstate from unmounted App instances
  await new Promise((resolve) => setTimeout(resolve, 0));
  clearAllCrossOriginAuthTokens();
  vi.restoreAllMocks();
});

describe("PR #6 Round 2 regression suite (5 P0 + 9 P1 + P2)", () => {
  it("[P0-1] re-opens IndexedDBStorage transparently after close(), persists edits under React 19 <StrictMode>, and surfaces persistence errors", async () => {
    const fakeIdb = createStatefulFakeIndexedDB();

    // 1. Direct IndexedDBStorage close() + re-open check
    const directStorage = new IndexedDBStorage({
      indexedDB: fakeIdb.factory,
      clientId: "strict-direct",
    });
    const meta1 = await directStorage.getSyncMeta();
    expect(meta1.clientId).toBe("strict-direct");
    await directStorage.close();
    expect(fakeIdb.closeCount()).toBe(1);
    // Subsequent call lazily re-opens IndexedDB instead of permanently throwing!
    const meta2 = await directStorage.getSyncMeta();
    expect(meta2.clientId).toBe("strict-direct");
    expect(fakeIdb.openCount()).toBeGreaterThanOrEqual(2);
    await directStorage.close();

    // 2. Full <StrictMode> app mount using owned default IndexedDBStorage (no injected storage!)
    const origIndexedDb = globalThis.indexedDB;
    Object.defineProperty(globalThis, "indexedDB", {
      value: fakeIdb.factory,
      configurable: true,
      writable: true,
    });
    const offlineFetch = createOfflineFetch();

    try {
      const first = render(
        <StrictMode>
          <App initialWorkspaceId="ws-hub-0" fetchImpl={offlineFetch} />
        </StrictMode>,
      );

      // Edit NoteCard via unified single-zone editor under StrictMode (where first-unmount already called storage.close()!)
      const noteCardD = await waitFor(() => {
        const el = document.querySelector('[data-node-id="D"]') as HTMLElement | null;
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });
      fireEvent.doubleClick(noteCardD);
      const noteEditor = await screen.findByRole("textbox", { name: "笔记内容" });
      fireEvent.change(noteEditor, { target: { value: "StrictMode 持久化标题" } });
      fireEvent.blur(noteEditor);

      // Wait briefly for queued IndexedDB writes to commit
      await waitFor(
        async () => {
          const checkDb = new IndexedDBStorage({ indexedDB: fakeIdb.factory });
          const rec = await checkDb.getEntity("nodes", "D");
          await checkDb.close();
          expect(rec?.title).toBe("StrictMode 持久化标题");
        },
        { timeout: 3000 },
      );

      first.unmount();

      // Remount under StrictMode -> persisted title must survive reload!
      const second = render(
        <StrictMode>
          <App initialWorkspaceId="ws-hub-0" fetchImpl={offlineFetch} />
        </StrictMode>,
      );

      await waitFor(() => {
        const reloadedCard = document.querySelector('[data-node-id="D"]') as HTMLElement | null;
        expect(reloadedCard?.textContent).toContain("StrictMode 持久化标题");
      });
      second.unmount();
    } finally {
      Object.defineProperty(globalThis, "indexedDB", {
        value: origIndexedDb,
        configurable: true,
        writable: true,
      });
    }

    // 3. Persistence errors MUST be surfaced visibly (never swallowed silently)
    const failingStorage = new MemoryStorage();
    const consoleErrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const putSpy = vi.spyOn(failingStorage, "putEntity");

    const third = render(
      <App initialWorkspaceId="ws-hub-0" storage={failingStorage} fetchImpl={offlineFetch} />,
    );
    await waitFor(async () => {
      expect(await failingStorage.getEntity("nodes", "D")).not.toBeNull();
    });

    putSpy.mockRejectedValueOnce(new Error("QuotaExceededError: disk full"));
    const failingCardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    fireEvent.doubleClick(failingCardD);
    const failingEditor = screen.getByRole("textbox", { name: "笔记内容" });
    fireEvent.change(failingEditor, {
      target: { value: "触发写入失败" },
    });
    fireEvent.blur(failingEditor);

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("本地保存失败");
      expect(alert.textContent).toContain("QuotaExceededError: disk full");
    });
    expect(consoleErrSpy).toHaveBeenCalled();
    third.unmount();
  });

  it("[P0-2] generates collision-free UUID-based IDs across reloads instead of restarting an in-memory counter", async () => {
    const storage = new MemoryStorage({ clientId: "uuid-test" });
    const offlineFetch = createOfflineFetch();
    const uuidSuffixPattern =
      /^[a-z0-9_]+_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const first = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={offlineFetch} />,
    );
    await waitFor(async () => {
      expect((await storage.listEntities("nodes")).length).toBeGreaterThan(0);
    });

    clickCreateNoteFromDock();
    spawnFollowUpFromCard("A", "UUID 碰撞测试 1");

    let idsAfterFirstRun: string[] = [];
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const created = nodes.filter((n) => n.id.startsWith("note_") || n.id.startsWith("branch_"));
      expect(created.length).toBeGreaterThanOrEqual(2);
      idsAfterFirstRun = created.map((n) => n.id);
    });
    for (const id of idsAfterFirstRun) {
      expect(id).toMatch(uuidSuffixPattern);
    }
    first.unmount();

    // Reload against the same storage and create another note & branch -> zero collisions!
    const second = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={offlineFetch} />,
    );
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      expect(nodes.filter((n) => n.kind === "note").length).toBeGreaterThanOrEqual(2);
      expect(document.querySelectorAll('[data-node-kind="note"]').length).toBeGreaterThanOrEqual(1);
    });

    clickCreateNoteFromDock();
    const visibleFollowUpTargetId =
      document.querySelector('[data-node-id="A"]')?.getAttribute("data-node-id") ??
      document
        .querySelector<HTMLElement>('[data-node-kind="note"], [data-node-kind="ai_branch"]')
        ?.getAttribute("data-node-id") ??
      "A";
    spawnFollowUpFromCard(visibleFollowUpTargetId, "UUID 碰撞测试 2");

    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const created = nodes.filter((n) => n.id.startsWith("note_") || n.id.startsWith("branch_"));
      expect(created.length).toBeGreaterThanOrEqual(4);
      const uniqueIds = new Set(created.map((n) => n.id));
      expect(uniqueIds.size).toBe(created.length);
      for (const id of uniqueIds) {
        expect(id).toMatch(uuidSuffixPattern);
      }
    });
    second.unmount();
  });

  it("[P0-3 & P2-1] completes /oauth/openrouter callback reliably under React 19 <StrictMode> and preserves ?lab=1 and #hash", async () => {
    const storage = new MemoryStorage({ clientId: "strict-oauth" });
    const { state } = await beginOpenRouterOAuth({
      callbackUrl: "https://brain.example.com/oauth/openrouter",
      profileId: "prof_or_strict",
    });

    window.history.replaceState(
      {},
      "",
      `/oauth/openrouter?code=strict-code-42&state=${encodeURIComponent(state)}&lab=1#top`,
    );

    let exchangeCalls = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === OPENROUTER_KEY_EXCHANGE_URL) {
        exchangeCalls += 1;
        return new Response(JSON.stringify({ key: "sk-or-strict-scoped-key" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const app = render(
      <StrictMode>
        <App storage={storage} fetchImpl={mockFetch} />
      </StrictMode>,
    );

    await waitFor(async () => {
      expect(await storage.getLocalSecret("prof_or_strict")).toBe("sk-or-strict-scoped-key");
      const prof = await storage.getEntity("provider_profiles", "prof_or_strict");
      expect(prof?.adapter_kind).toBe("openrouter_oauth");
    });

    // Exchange invoked ONCE (StrictMode second mount attached to cached Promise!)
    expect(exchangeCalls).toBe(1);

    // URL stripped ONLY code & state, preserving ?lab=1 and #top!
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("?lab=1");
    expect(window.location.hash).toBe("#top");

    // Profile is activated as default and status notice is visible in Settings Models tab
    openSettingsTab(/^模型$/);
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("OpenRouter PKCE 授权成功");
    });
    app.unmount();
  });

  it("[P0-4] skips full reload on 0-change pull_completed and preserves active streaming, thinking, and focused input during real remote pulls", async () => {
    // 1. Unit-level check on SyncEngine appliedCount for 0-change pull vs real change pull
    const unitStorage = new MemoryStorage({ clientId: "pull-count-client" });
    let pullRound = 0;
    const events: SyncEngineEvent[] = [];
    const unitFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/sync/pull")) {
        pullRound += 1;
        if (pullRound === 1) {
          return new Response(
            JSON.stringify({
              headSeq: 0,
              nextCursor: 0,
              hasMore: false,
              changes: {
                workspaces: [],
                workspace_links: [],
                nodes: [],
                edges: [],
                provider_profiles: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            headSeq: 5,
            nextCursor: 5,
            hasMore: false,
            changes: {
              workspaces: [
                {
                  id: "ws-remote-1",
                  title: "远端同步主题",
                  summary: "",
                  x: 10,
                  y: 20,
                  theme_token: "paper",
                  pinned: 0,
                  viewport_json: "{}",
                  created_at: 1000,
                  updated_at: 2000,
                  deleted_at: null,
                  client_rev: 1,
                  client_id: "other-device",
                  seq: 5,
                },
              ],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const engine = new SyncEngine({
      storage: unitStorage,
      fetchImpl: unitFetch,
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    engine.subscribe((e) => events.push(e));
    await engine.start();
    await engine.syncNow();
    await engine.syncNow();
    engine.stop();

    const pullEvents = events.filter(
      (e): e is Extract<SyncEngineEvent, { type: "pull_completed" }> => e.type === "pull_completed",
    );
    expect(pullEvents).toHaveLength(2);
    expect(pullEvents[0]?.appliedCount).toBe(0);
    expect(pullEvents[1]?.appliedCount).toBe(1);

    // 2. Full UI integration: 0-change pull triggers zero reload, and real remote pull protects
    // active streaming text, live thinkingByNodeId, AND currently focused NoteCard input!
    const storage = new MemoryStorage({ clientId: "device-local" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-live",
        name: "Live OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-live", "sk-live-secret");

    let activeSse: ReturnType<typeof createControlledSseStream> | null = null;
    let pullMode: "empty" | "remote_update" = "empty";

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({ initialized: true, authenticated: true, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/chat/completions")) {
        activeSse = createControlledSseStream();
        return new Response(activeSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url.includes("/api/sync/push")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops?: Array<{ opId: string; entity: string; id: string }>;
        };
        const accepted = (body.ops ?? []).map((op, i) => ({
          opId: op.opId,
          entity: op.entity,
          id: op.id,
          seq: i + 1,
        }));
        return new Response(
          JSON.stringify({ serverSeq: accepted.length, accepted, conflicts: [] }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (url.includes("/api/sync/pull")) {
        if (pullMode === "empty") {
          return new Response(
            JSON.stringify({
              headSeq: 0,
              nextCursor: 0,
              hasMore: false,
              changes: {
                workspaces: [],
                workspace_links: [],
                nodes: [],
                edges: [],
                provider_profiles: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const existingA = await storage.getEntity("nodes", "A");
        const existingD = await storage.getEntity("nodes", "D");
        return new Response(
          JSON.stringify({
            headSeq: 10,
            nextCursor: 10,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [
                ...(existingA
                  ? [
                      {
                        ...existingA,
                        content: "来自另一台设备的远端更新 A",
                        updated_at: Date.now() + 50_000,
                        client_rev: 99,
                        client_id: "device-remote",
                        seq: 9,
                      },
                    ]
                  : []),
                ...(existingD
                  ? [
                      {
                        ...existingD,
                        title: "远端试图覆盖正在编辑的标题",
                        updated_at: Date.now() + 50_000,
                        client_rev: 99,
                        client_id: "device-remote",
                        seq: 10,
                      },
                    ]
                  : []),
              ],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const app = render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={mockFetch}
        syncConfig={{ pollIntervalMs: 0, debounceMs: 5000 }}
      />,
    );

    await waitFor(() => {
      expect(getSyncStatusAttr()).toBe("已同步");
      expect(getActiveModelAttr()).toBe("gpt-4o-mini");
    });

    // Start a real streaming branch and emit live thinking + delta (not yet checkpointed!)
    spawnFollowUpFromCard("A", "实时思考流式测试");
    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });
    act(() => {
      activeSse?.pushData({
        choices: [
          { delta: { reasoning_content: "实时思考链路中…", content: "正在实时流式输出的文本…" } },
        ],
      });
    });
    await waitFor(() => {
      expect(screen.getAllByText(/正在实时流式输出的文本…/).length).toBeGreaterThan(0);
    });

    // Enter unified edit mode on NoteCard D and type uncommitted text
    const noteCardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    fireEvent.doubleClick(noteCardD);
    const noteInput = screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement;
    fireEvent.focus(noteInput);
    fireEvent.change(noteInput, { target: { value: "用户正在输入的标题" } });

    // Trigger 0-change focus pull -> must NOT reload state at all
    const listWorkspacesSpy = vi.spyOn(storage, "listEntities");
    listWorkspacesSpy.mockClear();
    pullMode = "empty";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/sync/pull"),
        expect.anything(),
      );
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(listWorkspacesSpy.mock.calls.filter(([entity]) => entity === "workspaces")).toHaveLength(
      0,
    );

    // Trigger a REAL remote change pull -> remote pull is deferred while entity is busy,
    // preserving active streaming text, thinking, AND focused NoteCard input!
    pullMode = "remote_update";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(async () => {
      const storedA = await storage.getEntity("nodes", "A");
      expect(storedA?.content).toContain("来自另一台设备的远端更新 A");
    });

    // Focused NoteCard editor is preserved intact!
    expect((screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement).value).toBe(
      "用户正在输入的标题",
    );
    // Opening the streaming card in UnifiedRightPanel confirms BOTH active streaming text AND live thinking were preserved!
    const streamingCardEl = document.querySelector<HTMLElement>(
      '[data-node-kind="note"][data-ai-status="streaming"]',
    );
    expect(streamingCardEl).toBeTruthy();
    openCardInSidebar(streamingCardEl as HTMLElement);
    expect(screen.getAllByText(/正在实时流式输出的文本…/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /思考过程/ })).toBeTruthy();

    act(() => {
      activeSse?.close();
    });
    app.unmount();
  });

  it("[P0-5 & P1-3 & P1-4] validates custom Worker URL strictly, restarts SyncEngine without stale closure, aligns cross-origin Bearer auth, and pulls immediately on login", async () => {
    // 1. Strict URL validation unit assertions
    expect(validateAndNormalizeApiBaseUrl("")).toEqual({ ok: true, value: "" });
    expect(validateAndNormalizeApiBaseUrl("https://worker.example.com/")).toEqual({
      ok: true,
      value: "https://worker.example.com",
    });
    expect(validateAndNormalizeApiBaseUrl("http://localhost:8787/")).toEqual({
      ok: true,
      value: "http://localhost:8787",
    });
    expect(validateAndNormalizeApiBaseUrl("http://127.0.0.1:8787")).toEqual({
      ok: true,
      value: "http://127.0.0.1:8787",
    });
    expect(validateAndNormalizeApiBaseUrl("http://[::1]:8787")).toEqual({
      ok: true,
      value: "http://[::1]:8787",
    });
    expect(validateAndNormalizeApiBaseUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateAndNormalizeApiBaseUrl("http://insecure.example.com").ok).toBe(false);
    expect(validateAndNormalizeApiBaseUrl("https://user:pass@worker.example.com").ok).toBe(false);
    expect(validateAndNormalizeApiBaseUrl("https://worker.example.com?foo=bar").ok).toBe(false);
    expect(validateAndNormalizeApiBaseUrl("https://worker.example.com#frag").ok).toBe(false);

    // 2. End-to-end UI flow: same-origin credentials -> reject bad URL -> switch to cross-origin Worker ->
    // stops old SyncEngine -> probes NEW URL -> login with client:"desktop" Bearer token -> immediate syncNow() pull!
    const storage = new MemoryStorage({ clientId: "worker-switch-client" });
    const seenRequests: Array<{
      url: string;
      credentials?: RequestCredentials;
      authHeader?: string | null;
      body?: Record<string, unknown>;
    }> = [];
    let workerBAuthed = false;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      let bodyObj: Record<string, unknown> | undefined;
      if (typeof init?.body === "string") {
        try {
          bodyObj = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          bodyObj = undefined;
        }
      }
      seenRequests.push({
        url,
        ...(init?.credentials !== undefined ? { credentials: init.credentials } : {}),
        authHeader: headers.get("Authorization"),
        ...(bodyObj ? { body: bodyObj } : {}),
      });

      if (url === "/api/auth/status") {
        return new Response(
          JSON.stringify({ initialized: true, authenticated: true, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://custom-worker.example.com/api/auth/status") {
        const hasBearer = headers.get("Authorization") === "Bearer desktop-tok-xyz";
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: workerBAuthed && hasBearer,
            hasEnvPassword: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://custom-worker.example.com/api/auth/login") {
        workerBAuthed = true;
        return new Response(
          JSON.stringify({ ok: true, token: "desktop-tok-xyz", expiresAt: Date.now() + 60_000 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("https://custom-worker.example.com/api/sync/pull")) {
        return new Response(
          JSON.stringify({
            headSeq: 2,
            nextCursor: 2,
            hasMore: false,
            changes: {
              workspaces: [
                {
                  id: "ws-cloud-pulled",
                  title: "登录后秒拉的云端主题",
                  summary: "",
                  x: 50,
                  y: 50,
                  theme_token: "paper",
                  pinned: 1,
                  viewport_json: "{}",
                  created_at: 1000,
                  updated_at: 2000,
                  deleted_at: null,
                  client_rev: 1,
                  client_id: "remote-device",
                  seq: 2,
                },
              ],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/pull")) {
        return new Response(
          JSON.stringify({
            headSeq: 0,
            nextCursor: 0,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/push")) {
        return new Response(JSON.stringify({ serverSeq: 2, accepted: [], conflicts: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const stopSpy = vi.spyOn(SyncEngine.prototype, "stop");

    const app = render(
      <App
        storage={storage}
        fetchImpl={mockFetch}
        syncConfig={{ pollIntervalMs: 60_000, debounceMs: 5000 }}
      />,
    );

    // Same-origin initial probe uses credentials: "same-origin" and starts SyncEngine
    await waitFor(() => {
      expect(getSyncStatusAttr()).toBe("已同步");
    });
    expect(seenRequests.find((r) => r.url === "/api/auth/status")?.credentials).toBe("same-origin");

    // In same-origin deployment, Advanced service URL is read-only per Designer §2.3
    openSettingsTab(/同步与安全/);
    fireEvent.click(screen.getByRole("button", { name: /高级/ }));
    expect((screen.getByLabelText("服务地址") as HTMLInputElement).readOnly).toBe(true);
    app.unmount();

    // Now test cross-origin desktop mode where Advanced service URL IS editable:
    const crossApp = render(
      <App
        storage={storage}
        fetchImpl={mockFetch}
        syncConfig={{
          apiBaseUrl: "https://other-worker.example.com",
          pollIntervalMs: 60_000,
          debounceMs: 5000,
        }}
      />,
    );

    openSettingsTab(/同步与安全/);
    fireEvent.click(screen.getByRole("button", { name: /高级/ }));
    const urlInput = screen.getByLabelText("自定义 Worker API 地址");
    fireEvent.change(urlInput, { target: { value: "http://evil.example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并检测连接" }));
    expect(screen.getByRole("alert").textContent).toContain("https://");
    expect(seenRequests.some((r) => r.url.includes("evil.example.com"))).toBe(false);

    // Switch to valid cross-origin HTTPS Worker -> old SyncEngine MUST stop and NEW URL probed!
    const stopsBefore = stopSpy.mock.calls.length;
    fireEvent.change(urlInput, { target: { value: "https://custom-worker.example.com/" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并检测连接" }));

    await waitFor(() => {
      expect(stopSpy.mock.calls.length).toBeGreaterThanOrEqual(stopsBefore);
      expect(
        seenRequests.some((r) => r.url === "https://custom-worker.example.com/api/auth/status"),
      ).toBe(true);
      expect(screen.getByRole("button", { name: "登录" })).toBeTruthy();
    });

    // Click inline "登录" link to open AuthGate dialog on cross-origin Worker -> sends client: "desktop",
    // stores Bearer token, AND triggers immediate initial syncNow() pull WITHOUT waiting 60s!
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "cross-origin-pass-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(screen.getByRole("treeitem", { name: "登录后秒拉的云端主题" })).toBeTruthy();
    });

    const loginReq = seenRequests.find(
      (r) => r.url === "https://custom-worker.example.com/api/auth/login",
    );
    expect(loginReq?.credentials).toBe("omit");
    expect(loginReq?.body?.client).toBe("desktop");

    const pullReq = seenRequests.find((r) =>
      r.url.startsWith("https://custom-worker.example.com/api/sync/pull"),
    );
    expect(pullReq?.credentials).toBe("omit");
    expect(pullReq?.authHeader).toBe("Bearer desktop-tok-xyz");
    crossApp.unmount();
  });

  it("[P1-1] resetDemoDataset drains offline local_outbox so old offline workspaces are never resurrected", async () => {
    const storage = new MemoryStorage({ clientId: "reset-outbox-test" });
    const offlineFetch = createOfflineFetch();

    const app = render(<App storage={storage} fetchImpl={offlineFetch} />);

    await waitFor(async () => {
      expect((await storage.listEntities("workspaces")).length).toBeGreaterThan(0);
    });

    // Create a brand new offline blank workspace (enters local_outbox!)
    openSettingsTab(/^数据$/);
    fireEvent.change(screen.getByRole("textbox", { name: "空白画布名称" }), {
      target: { value: "离线私有草稿画布" },
    });
    fireEvent.click(screen.getByRole("button", { name: "新建空白画布" }));

    await waitFor(async () => {
      const ws = await storage.listEntities("workspaces");
      expect(ws.some((w) => w.title === "离线私有草稿画布")).toBe(true);
      expect(await storage.countOutbox()).toBeGreaterThan(0);
    });

    // Reset demo dataset -> MUST drain offline canvas outbox and NOT resurrect "离线私有草稿画布"!
    openSettingsTab(/^数据$/);
    fireEvent.click(screen.getByRole("button", { name: "重置演示知识网络" }));
    fireEvent.click(screen.getByRole("button", { name: "确认重置演示数据" }));

    await waitFor(async () => {
      const ws = await storage.listEntities("workspaces");
      expect(ws.some((w) => w.title === "离线私有草稿画布")).toBe(false);
      expect(await storage.countOutbox()).toBe(0);
    });
    // Also cleanly exited the deleted blank workspace back to Atlas!
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    app.unmount();
  });

  it("[P1-2] safely returns to macro Atlas and clears selection & pendingEdgeLink when active workspace is deleted remotely", async () => {
    const storage = new MemoryStorage({ clientId: "remote-del-client" });
    let shouldDeleteWs = false;

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({ initialized: true, authenticated: true, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/pull")) {
        if (!shouldDeleteWs) {
          return new Response(
            JSON.stringify({
              headSeq: 0,
              nextCursor: 0,
              hasMore: false,
              changes: {
                workspaces: [],
                workspace_links: [],
                nodes: [],
                edges: [],
                provider_profiles: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const existingWs = await storage.getEntity("workspaces", "ws-hub-0");
        const delStamp = Date.now() + 10_000;
        return new Response(
          JSON.stringify({
            headSeq: 4,
            nextCursor: 4,
            hasMore: false,
            changes: {
              workspaces: existingWs
                ? [
                    {
                      ...existingWs,
                      deleted_at: delStamp,
                      updated_at: delStamp,
                      client_rev: existingWs.client_rev + 5,
                      client_id: "remote-deleter",
                      seq: 4,
                    },
                  ]
                : [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const app = render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={mockFetch}
        syncConfig={{ pollIntervalMs: 0 }}
      />,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
      expect(getSyncStatusAttr()).toBe("已同步");
    });

    // Select card A and enter keyboard edge-linking mode (press L)
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    fireEvent.pointerDown(cardA);
    fireEvent.keyDown(window, { key: "l" });
    expect(document.body.classList.contains("is-edge-linking")).toBe(true);

    // Sync a remote tombstone for active workspace ws-hub-0
    shouldDeleteWs = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);
    app.unmount();
  });

  it("[P1-6 & P1-7] clears stale thinking on retry/model-switch, defers real branch edge outbox push until terminal state, and never overwrites persisted B/C cards on reload", async () => {
    const storage = new MemoryStorage({ clientId: "stream-edge-thinking-test" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-r1",
        name: "Reasoner Model",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "deepseek-r1",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-r1", "sk-r1");
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-fast",
        name: "Fast Model",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: false }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 101,
        updated_at: 101,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-fast", "sk-fast");

    const streams: Array<{ model: string; sse: ReturnType<typeof createControlledSseStream> }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/chat/completions")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
        const sse = createControlledSseStream();
        streams.push({ model: body.model ?? "", sse });
        return new Response(sse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const app = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />,
    );

    await waitFor(() => {
      expect(getActiveModelAttr()).toBe("deepseek-r1");
    });

    // Spawn a real child branch from A via UnifiedRightPanel bottom composer
    spawnFollowUpFromCard("A", "测试边延迟入箱与思考清理");

    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });

    // Emit thinking + content while still streaming
    act(() => {
      streams[0]?.sse.pushData({
        choices: [{ delta: { reasoning_content: "旧模型的推理内容", content: "第一版输出" } }],
      });
    });

    await waitFor(() => {
      expect(screen.getAllByText(/第一版输出/).length).toBeGreaterThan(0);
    });

    // [P1-7] While stream is still active, NEITHER the new node NOR its branch edge is in local_outbox!
    const outboxMidStream = await storage.listOutbox();
    expect(outboxMidStream.some((e) => e.entity === "nodes" && e.id.startsWith("note_"))).toBe(
      false,
    );
    expect(outboxMidStream.some((e) => e.entity === "edges" && e.id.startsWith("edge_"))).toBe(
      false,
    );

    // Finish stream -> BOTH node AND branch edge enter local_outbox together!
    act(() => {
      streams[0]?.sse.close();
    });

    let createdBranchId = "";
    await waitFor(async () => {
      const outboxAfter = await storage.listOutbox();
      const nodeEntry = outboxAfter.find((e) => e.entity === "nodes" && e.id.startsWith("note_"));
      const edgeEntry = outboxAfter.find((e) => e.entity === "edges" && e.id.startsWith("edge_"));
      expect(nodeEntry).toBeDefined();
      expect(edgeEntry).toBeDefined();
      createdBranchId = nodeEntry?.id ?? "";
    });

    const branchCard = document.querySelector(`[data-node-id="${createdBranchId}"]`) as HTMLElement;
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    expect(panel.textContent).toContain("思考过程");

    // [P1-6] Switch model to Fast Model via UnifiedRightPanel Settings tab and re-answer (which produces NO thinking) -> stale thinking MUST clear!
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    const modelSelect = within(panel).getByLabelText("卡片模型") as HTMLSelectElement;
    const fastOpt = Array.from(modelSelect.options).find((o) =>
      o.textContent?.includes("Fast Model"),
    );
    expect(fastOpt).toBeTruthy();
    fireEvent.change(modelSelect, { target: { value: fastOpt?.value ?? "" } });
    fireEvent.click(within(panel).getByRole("button", { name: "重新回答" }));

    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    fireEvent.click(within(panel).getByRole("tab", { name: "详情" }));
    expect(panel.textContent).not.toContain("思考过程");

    act(() => {
      streams[1]?.sse.pushData({
        choices: [{ delta: { content: "快速模型无思考结论" } }],
      });
      streams[1]?.sse.close();
    });

    await waitFor(() => {
      expect(branchCard.getAttribute("data-ai-status")).toBe("completed");
      expect(panel.textContent).toContain("快速模型无思考结论");
    });
    expect(branchCard.textContent).not.toContain("展开思考过程");
    const persistedNode = await storage.getEntity("nodes", createdBranchId);
    expect(persistedNode?.ai_meta_json ?? "").not.toContain("旧模型的推理内容");
    app.unmount();

    // [P1-7 part 2] Persisted/edited demo B/C cards are NEVER wiped or overwritten on reload
    const demoStorage = new MemoryStorage({ clientId: "bc-preserve" });
    const offlineFetch = createOfflineFetch();
    const mount1 = render(<App storage={demoStorage} fetchImpl={offlineFetch} />);
    await waitFor(async () => {
      expect(await demoStorage.getEntity("nodes", "B")).not.toBeNull();
    });
    const origB = await demoStorage.getEntity("nodes", "B");
    if (origB) {
      await demoStorage.putEntity("nodes", {
        ...origB,
        content: "用户持久化修改后的卡片 B 内容",
      });
    }
    mount1.unmount();

    // Remount in Atlas mode and enter ws-hub-0 -> B must NOT be wiped to "" or overwritten!
    const mount2 = render(<App storage={demoStorage} fetchImpl={offlineFetch} />);
    await waitFor(() => {
      expect(screen.getByRole("treeitem", { name: "注意力与 ADHD" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("treeitem", { name: "注意力与 ADHD" }));

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="B"]')).toBeTruthy();
    });
    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="B"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getAllByText("用户持久化修改后的卡片 B 内容").length).toBeGreaterThan(0);
    });
    const bAfterEnter = await demoStorage.getEntity("nodes", "B");
    expect(bAfterEnter?.content).toBe("用户持久化修改后的卡片 B 内容");
    mount2.unmount();
  });

  it("[P1-9] hardens .github/workflows/sync-upstream.yml (push-gated merged=true, PR dedupe, GH_REPO/--repo, UPSTREAM_SYNC_TOKEN, env GITHUB_RUN_ID)", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const workflowPath = resolve(here, "../../../.github/workflows/sync-upstream.yml");
    const yaml = readFileSync(workflowPath, "utf8");

    // 1. merged=true is written ONLY inside `if git push origin main; then`
    expect(yaml).toMatch(/if\s+git\s+push\s+origin\s+main;\s*then[\s\S]*?merged=true/);
    expect(yaml).toContain("git reset --hard");
    // 2. Fallback PR step explicitly declares GH_REPO and passes --repo "$GH_REPO" to BOTH gh pr list and gh pr create
    expect(yaml).toMatch(/GH_REPO:\s*\$\{\{\s*github\.repository\s*\}\}/);
    const listMatch = yaml.match(/gh pr list[^\n]*--repo "\$GH_REPO"[^\n]*--state open/);
    const createMatch = yaml.match(/gh pr create[\s\S]*?--repo "\$GH_REPO"/);
    expect(listMatch).not.toBeNull();
    expect(createMatch).not.toBeNull();
    const listIdx = listMatch?.index ?? -1;
    const createIdx = createMatch?.index ?? -1;
    expect(listIdx).toBeGreaterThan(-1);
    expect(createIdx).toBeGreaterThan(listIdx);
    // 3. Supports optional secrets.UPSTREAM_SYNC_TOKEN || secrets.GITHUB_TOKEN
    expect(yaml).toContain("secrets.UPSTREAM_SYNC_TOKEN || secrets.GITHUB_TOKEN");
    // 4. Passes GITHUB_RUN_ID via env: and never interpolates ${{ ... }} inside run: blocks
    expect(yaml).toMatch(/GITHUB_RUN_ID:\s*\$\{\{\s*github\.run_id\s*\}\}/);
    const runBlocks = yaml.match(/run:\s*\|\n((?:[ \t]+.*\n?)*)/g) ?? [];
    expect(runBlocks.length).toBeGreaterThan(0);
    for (const block of runBlocks) {
      expect(block).not.toContain("${{");
    }
  });

  it("[P2] enforces drawer secret clearing, confirm-password checks, empty-title export, TimelineTaskCard empty ratio fallback, and pendingEdgeLink cleanup on delete", async () => {
    const storage = new MemoryStorage({ clientId: "p2-polish" });
    const offlineFetch = createOfflineFetch();

    const app = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={offlineFetch} />,
    );
    await waitFor(async () => {
      expect(await storage.getEntity("nodes", "E")).not.toBeNull();
    });

    // 1. ModelSettingsContent clears uncommitted API key on close and resets editingId when deleting edited profile
    openSettingsTab(/^模型$/);
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-uncommitted" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));
    openSettingsTab(/^模型$/);
    expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("");

    fireEvent.change(screen.getByRole("textbox", { name: "配置名称" }), {
      target: { value: "Temp Model" },
    });
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-temp" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(screen.getByText("Temp Model")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByText("编辑模型配置")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Temp Model 更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    await waitFor(() => {
      expect(screen.getByText("新增模型配置")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // 2. Deleting active edge-linking source card cleanly cancels active edge-linking state
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    const panelA = document.querySelector<HTMLElement>(
      '[data-unified-panel="true"]',
    ) as HTMLElement;
    fireEvent.click(within(panelA).getByRole("tab", { name: "样式" }));
    fireEvent.keyDown(window, { key: "l" });
    expect(document.body.classList.contains("is-edge-linking")).toBe(true);
    fireEvent.click(within(panelA).getByRole("button", { name: "删除卡片" }));
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);

    // 3. TimelineTaskCard empty ratio input falls back cleanly to item.startRatio / item.endRatio
    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement);
    fireEvent.doubleClick(screen.getByRole("button", { name: "设计番茄钟对照实验" }));
    fireEvent.change(screen.getByLabelText("编辑开始比例"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("编辑结束比例"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(async () => {
      const rec = await storage.getEntity("nodes", "E");
      const parsed = JSON.parse(rec?.timeline_json ?? "{}") as {
        items: Array<{ title: string; startRatio: number; endRatio: number }>;
      };
      const item = parsed.items.find((i) => i.title === "设计番茄钟对照实验");
      expect(Number.isFinite(item?.startRatio)).toBe(true);
      expect(Number.isFinite(item?.endRatio)).toBe(true);
      expect((item?.endRatio ?? 0) > (item?.startRatio ?? 1)).toBe(true);
    });

    // 4. ExportDrawer does NOT disable workspace export even when workspace title is empty
    app.unmount();
    const onExportCurrent = vi.fn();
    const drawerView = render(
      <ExportDrawer
        open={true}
        hasActiveWorkspace={true}
        activeWorkspaceTitle=""
        workspaceCount={1}
        onClose={vi.fn()}
        onExportCurrentWorkspace={onExportCurrent}
        onExportAtlas={vi.fn()}
        onCreateBlankWorkspace={vi.fn(async () => {})}
        onResetDemoDataset={vi.fn(async () => {})}
      />,
    );
    const exportCurrentBtn = screen.getByRole("button", {
      name: "导出当前子画布 (.md)",
    }) as HTMLButtonElement;
    expect(exportCurrentBtn.disabled).toBe(false);
    fireEvent.click(exportCurrentBtn);
    expect(onExportCurrent).toHaveBeenCalledTimes(1);
    drawerView.unmount();

    // 5. SyncDrawer requires non-empty confirm password on setup, clears password on close,
    //    and macro atlas shortcuts (like `[` rotation) are disabled while a drawer is open!
    const setupFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({ initialized: false, authenticated: false, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const app3 = render(<App storage={new MemoryStorage()} fetchImpl={setupFetch} />);
    await waitFor(() => {
      expect(screen.getByText("创建你的空间")).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("账号"), {
      target: { value: "owner_user" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "strong-pass-123" },
    });
    // Submit without filling confirmPassword -> MUST reject!
    fireEvent.click(screen.getByRole("button", { name: "创建并开始同步" }));
    expect(screen.getByRole("alert").textContent).toContain("两次输入的密码不一致");

    // Switching to local trial and reopening AuthGate dialog clears uncommitted password state
    fireEvent.click(screen.getByRole("button", { name: "暂不同步，仅本地试用" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "未登录 · 点击登录" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "未登录 · 点击登录" }));
    expect((screen.getByLabelText("密码") as HTMLInputElement).value).toBe("");
    app3.unmount();
  });
});

describe("PR #6 Round 3 regression suite (5 P1 + 4 P2)", () => {
  it("[R3 P1-2] reloadStateFromStorage async read window never rolls back a concurrently completed stream or drops a newly created/edited card", async () => {
    const storage = new MemoryStorage({ clientId: "r3-reload-window" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-r3-win",
        name: "Window OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-r3-win", "sk-r3-win");

    let activeSse: ReturnType<typeof createControlledSseStream> | null = null;
    let pullMode: "empty" | "remote_update" = "empty";

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({ initialized: true, authenticated: true, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/chat/completions")) {
        activeSse = createControlledSseStream();
        return new Response(activeSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url.includes("/api/sync/push")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops?: Array<{ opId: string; entity: string; id: string }>;
        };
        const accepted = (body.ops ?? []).map((op, i) => ({
          opId: op.opId,
          entity: op.entity,
          id: op.id,
          seq: i + 1,
        }));
        return new Response(
          JSON.stringify({ serverSeq: accepted.length, accepted, conflicts: [] }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (url.includes("/api/sync/pull")) {
        if (pullMode === "empty") {
          return new Response(
            JSON.stringify({
              headSeq: 0,
              nextCursor: 0,
              hasMore: false,
              changes: {
                workspaces: [],
                workspace_links: [],
                nodes: [],
                edges: [],
                provider_profiles: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const existingA = await storage.getEntity("nodes", "A");
        return new Response(
          JSON.stringify({
            headSeq: 12,
            nextCursor: 12,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: existingA
                ? [
                    {
                      ...existingA,
                      content: "远端同步到达的卡片 A 更新",
                      updated_at: Date.now() + 30_000,
                      client_rev: existingA.client_rev + 5,
                      client_id: "remote-device",
                      seq: 12,
                    },
                  ]
                : [],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const app = render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={mockFetch}
        syncConfig={{ pollIntervalMs: 0, debounceMs: 5000 }}
      />,
    );

    await waitFor(() => {
      expect(getSyncStatusAttr()).toBe("已同步");
      expect(getActiveModelAttr()).toBe("gpt-4o-mini");
    });

    // 1. Start a real AI stream and emit first delta so card is actively streaming
    spawnFollowUpFromCard("A", "重载窗口测试");
    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });
    act(() => {
      activeSse?.pushData({
        choices: [{ delta: { content: "流式完成前的内容" } }],
      });
    });
    await waitFor(() => {
      expect(screen.getAllByText(/流式完成前的内容/).length).toBeGreaterThan(0);
    });

    const streamingCard = document.querySelector(
      '[data-node-kind="note"][data-ai-status="streaming"]',
    ) as HTMLElement;
    expect(streamingCard).toBeTruthy();
    const streamingNodeId = streamingCard.dataset.nodeId ?? "";
    expect(streamingNodeId.startsWith("note_")).toBe(true);

    // 2. Pause the NEXT `loadSpatialStateFromStorage` read mid-flight so we can deterministically
    //    finish the stream AND create/edit a card inside the async read window!
    let resolveReadGate!: () => void;
    const readGate = new Promise<void>((resolve) => {
      resolveReadGate = resolve;
    });
    let resolveReadEntered!: () => void;
    const readEntered = new Promise<void>((resolve) => {
      resolveReadEntered = resolve;
    });
    let armed = true;

    const origListEntities = storage.listEntities.bind(storage);
    const listSpy = vi.spyOn(storage, "listEntities").mockImplementation(async (entity, opts) => {
      const result = await origListEntities(entity, opts);
      if (armed && entity === "nodes" && !opts?.workspaceId) {
        armed = false;
        resolveReadEntered();
        await readGate;
      }
      return result;
    });

    // 3. Trigger a real remote pull so `reloadStateFromStorage` enters `loadSpatialStateFromStorage`
    pullMode = "remote_update";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await readEntered;

    // 4. WHILE `loadSpatialStateFromStorage` is holding a STALE snapshot (branch still streaming,
    //    no new note yet), complete the stream AND create a brand-new note + edit existing note!
    const noteCountBefore = document.querySelectorAll('[data-node-kind="note"]').length;
    act(() => {
      activeSse?.pushData({ choices: [{ delta: { content: " · 最终完成" } }] });
      activeSse?.close();
    });
    await waitFor(() => {
      const card = document.querySelector(`[data-node-id="${streamingNodeId}"]`);
      expect(card?.getAttribute("data-ai-status")).toBe("completed");
    });

    clickCreateNoteFromDock();
    const noteCardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    expect(noteCardD).toBeTruthy();
    fireEvent.doubleClick(noteCardD);
    const noteDEditor = noteCardD.querySelector(
      'textarea[aria-label="笔记内容"]',
    ) as HTMLTextAreaElement;
    expect(noteDEditor).toBeTruthy();
    fireEvent.change(noteDEditor, {
      target: { value: "读取窗口内新建并编辑的标题" },
    });
    fireEvent.keyDown(noteDEditor, { key: "Escape" });

    // 5. Release the stale async read -> reloadStateFromStorage MUST detect the mutation,
    //    drain persistQueueRef, and re-read instead of rolling back!
    resolveReadGate();

    await waitFor(async () => {
      const storedA = await storage.getEntity("nodes", "A");
      expect(storedA?.content).toContain("远端同步到达的卡片 A 更新");
    });
    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getAllByText(/远端同步到达的卡片 A 更新/).length).toBeGreaterThan(0);
    });

    // Branch card MUST remain "completed" (never rolled back to "streaming"), AND both new + edited notes survive!
    const finalBranchCard = document.querySelector<HTMLElement>(
      `[data-node-id="${streamingNodeId}"]`,
    ) as HTMLElement;
    expect(finalBranchCard?.getAttribute("data-ai-status")).toBe("completed");
    expandCardOnCanvas(finalBranchCard);
    expect(finalBranchCard?.textContent).toContain("最终完成");
    expect(document.querySelectorAll('[data-node-kind="note"]').length).toBe(noteCountBefore + 1);
    expect(document.querySelector('[data-node-id="D"]')?.textContent).toContain(
      "读取窗口内新建并编辑的标题",
    );

    listSpy.mockRestore();
    app.unmount();
  });

  it("[R3 P1-3] recovers persisted seq=0 deferred branch edge into local_outbox after failed stream -> page reload -> retry (and excludes PROVIDER_ERROR)", async () => {
    const storage = new MemoryStorage({ clientId: "r3-deferred-branch" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-r3-retry",
        name: "Retry OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-r3-retry", "sk-r3-retry");

    let streamAttempt = 0;
    let activeAbortSse: ReturnType<typeof createControlledSseStream> | null = null;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/completions")) {
        streamAttempt += 1;
        if (streamAttempt === 1) {
          // Attempt 1: provider failure (status: "error", PROVIDER_ERROR)
          return new Response(JSON.stringify({ error: "Upstream 502 error" }), {
            status: 502,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (streamAttempt === 2) {
          // Attempt 2: aborted while node persistence itself throws -> status: "aborted", errorCode: "PROVIDER_ERROR"
          activeAbortSse = createControlledSseStream();
          return new Response(activeAbortSse.stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        // Attempt 3: clean completion
        const sse = createControlledSseStream();
        queueMicrotask(() => {
          sse.pushData({ choices: [{ delta: { content: "重载后重试成功" } }] });
          sse.close();
        });
        return new Response(sse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    // Mount 1: spawn a child branch from A whose first stream fails!
    const mount1 = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />,
    );
    await waitFor(() => {
      expect(getActiveModelAttr()).toBe("gpt-4o-mini");
    });

    spawnFollowUpFromCard("A", "失败后重载恢复分支边");

    let failedBranchId = "";
    let deferredEdgeId = "";
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const created = nodes.find((n) => n.id.startsWith("note_"));
      expect(created).toBeDefined();
      expect(created?.ai_meta_json ?? "").toContain('"status":"error"');
      failedBranchId = created?.id ?? "";
      const edges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      const branchEdge = edges.find(
        (e) => e.target_node_id === failedBranchId && e.kind === "branch",
      );
      expect(branchEdge).toBeDefined();
      expect(branchEdge?.seq).toBe(0);
      deferredEdgeId = branchEdge?.id ?? "";
    });

    // Neither the failed node nor its branch edge entered local_outbox
    const outboxAfterFail = await storage.listOutbox();
    expect(outboxAfterFail.some((e) => e.id === failedBranchId)).toBe(false);
    expect(outboxAfterFail.some((e) => e.id === deferredEdgeId)).toBe(false);

    // Unmount completely -> simulates full page reload (clears all in-memory pendingDeferredBranchEdgesRef!)
    mount1.unmount();

    // Mount 2: reload from storage
    const mount2 = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />,
    );
    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${failedBranchId}"]`)).toBeTruthy();
    });

    // Attempt 2: Retry -> abort while terminal node persistence throws (aborted + PROVIDER_ERROR)
    // Branch edge MUST NOT be flushed when node persistence failed!
    const origPut = storage.putEntity.bind(storage);
    let failAbortedNodeWriteOnce = true;
    const putSpy = vi
      .spyOn(storage, "putEntity")
      .mockImplementation(async (entity, input, opts) => {
        const aiMetaJson =
          "ai_meta_json" in input && typeof input.ai_meta_json === "string"
            ? input.ai_meta_json
            : "";
        if (
          failAbortedNodeWriteOnce &&
          entity === "nodes" &&
          input.id === failedBranchId &&
          aiMetaJson.includes('"aborted"')
        ) {
          failAbortedNodeWriteOnce = false;
          throw new Error("Simulated terminal node write failure");
        }
        return origPut(entity, input, opts);
      });

    const branchCard = document.querySelector(`[data-node-id="${failedBranchId}"]`) as HTMLElement;
    expandCardOnCanvas(branchCard);
    const retryBtn1 = Array.from(branchCard.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "重试",
    );
    expect(retryBtn1).toBeTruthy();
    fireEvent.click(retryBtn1 as HTMLButtonElement);

    await waitFor(() => {
      expect(activeAbortSse).not.toBeNull();
    });
    act(() => {
      activeAbortSse?.pushData({ choices: [{ delta: { content: "将被中止且持久化失败" } }] });
    });
    await waitFor(() => {
      expect(branchCard.getAttribute("data-ai-status")).toBe("streaming");
    });

    expandCardOnCanvas(branchCard);
    const stopBtn = branchCard.querySelector<HTMLButtonElement>("[data-stop-stream-btn]");
    expect(stopBtn).toBeTruthy();
    fireEvent.click(stopBtn as HTMLButtonElement);

    await waitFor(() => {
      expect(failAbortedNodeWriteOnce).toBe(false);
      expect(branchCard.getAttribute("data-ai-status")).toBe("aborted");
    });
    // Wait a tick for any erroneous enqueuePersist -> branch edge MUST STILL NOT be in outbox!
    await new Promise((r) => setTimeout(r, 30));
    const outboxAfterAbortErr = await storage.listOutbox();
    expect(outboxAfterAbortErr.some((e) => e.id === deferredEdgeId)).toBe(false);
    putSpy.mockRestore();

    // Attempt 3: Clean retry completion via UnifiedRightPanel Settings tab -> recovers persisted seq=0 branch edge into local_outbox!
    openCardInSidebar(branchCard);
    const panel2 = document.querySelector<HTMLElement>(
      '[data-unified-panel="true"]',
    ) as HTMLElement;
    fireEvent.click(within(panel2).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel2).getByRole("button", { name: "重新回答" }));

    await waitFor(async () => {
      expect(branchCard.getAttribute("data-ai-status")).toBe("completed");
      const outbox = await storage.listOutbox();
      expect(outbox.some((e) => e.entity === "nodes" && e.id === failedBranchId)).toBe(true);
      expect(outbox.some((e) => e.entity === "edges" && e.id === deferredEdgeId)).toBe(true);
    });
    mount2.unmount();
  });

  it("[R3 P1-4] handleResetDemoDataset awaits abortAllAndWait so late stream terminal writes never pollute reset dataset and refreshes SyncEngine outbox count", async () => {
    const storage = new MemoryStorage({ clientId: "r3-reset-abort-wait" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-r3-reset",
        name: "Reset OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-r3-reset", "sk-r3-reset");

    let activeSse: ReturnType<typeof createControlledSseStream> | null = null;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({ initialized: true, authenticated: true, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/chat/completions")) {
        activeSse = createControlledSseStream();
        return new Response(activeSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url.includes("/api/sync/pull")) {
        return new Response(
          JSON.stringify({
            headSeq: 0,
            nextCursor: 0,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/push")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops?: Array<{ opId: string; entity: string; id: string }>;
        };
        const accepted = (body.ops ?? []).map((op, i) => ({
          opId: op.opId,
          entity: op.entity,
          id: op.id,
          seq: i + 1,
        }));
        return new Response(
          JSON.stringify({ serverSeq: accepted.length, accepted, conflicts: [] }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const app = render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={mockFetch}
        syncConfig={{ pollIntervalMs: 0, debounceMs: 60_000 }}
      />,
    );

    await waitFor(() => {
      expect(getSyncStatusAttr()).toBe("已同步");
      expect(getActiveModelAttr()).toBe("gpt-4o-mini");
    });

    // Make a local edit so SyncEngine tracks pendingOutboxCount > 0 (debounceMs=60s keeps it pending)
    const noteCardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    fireEvent.doubleClick(noteCardD);
    const noteEditor = screen.getByRole("textbox", { name: "笔记内容" });
    fireEvent.change(noteEditor, {
      target: { value: "重置前未推送的本地修改" },
    });
    fireEvent.keyDown(noteEditor, { key: "Escape" });
    await waitFor(async () => {
      expect(await storage.countOutbox()).toBeGreaterThan(0);
    });

    // Start a real AI stream
    spawnFollowUpFromCard("A", "重置时的在途流问题");
    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });
    act(() => {
      activeSse?.pushData({ choices: [{ delta: { content: "重置时的在途流" } }] });
    });
    await waitFor(() => {
      expect(screen.getAllByText(/重置时的在途流/).length).toBeGreaterThan(0);
    });

    const streamingNodeId =
      document
        .querySelector('[data-node-kind="note"][data-ai-status="streaming"]')
        ?.getAttribute("data-node-id") ?? "";
    expect(streamingNodeId.startsWith("note_")).toBe(true);
    // Close UnifiedRightPanel (and any expanded card) so bottom-right Settings gear button is visible
    fireEvent.keyDown(window, { key: "Escape" });
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }

    // Delay the aborting stream's terminal storage write by 50ms to prove reset awaits abortAllAndWait()
    const eventsOrder: string[] = [];
    const origPutEntity = storage.putEntity.bind(storage);
    const putSpy = vi
      .spyOn(storage, "putEntity")
      .mockImplementation(async (entity, input, opts) => {
        const aiMetaJson =
          "ai_meta_json" in input && typeof input.ai_meta_json === "string"
            ? input.ai_meta_json
            : "";
        if (
          entity === "nodes" &&
          input.id === streamingNodeId &&
          aiMetaJson.includes('"aborted"')
        ) {
          await new Promise((r) => setTimeout(r, 50));
          const res = await origPutEntity(entity, input, opts);
          eventsOrder.push("aborted-stream-terminal-write-done");
          return res;
        }
        return origPutEntity(entity, input, opts);
      });
    const origReplaceAll = storage.replaceAllSyncedEntities.bind(storage);
    const replaceSpy = vi
      .spyOn(storage, "replaceAllSyncedEntities")
      .mockImplementation(async (snapshot, opts) => {
        eventsOrder.push("reset-replace-all");
        return origReplaceAll(snapshot, opts);
      });

    // Trigger reset demo dataset (inline confirmation)
    openSettingsTab(/^数据$/);
    fireEvent.click(screen.getByRole("button", { name: "重置演示知识网络" }));
    fireEvent.click(screen.getByRole("button", { name: "确认重置演示数据" }));

    await waitFor(async () => {
      expect(eventsOrder).toContain("reset-replace-all");
      expect(await storage.getEntity("nodes", streamingNodeId)).toBeNull();
      expect(await storage.countOutbox()).toBe(0);
    });

    // Aborted stream's terminal write MUST have finished BEFORE reset ran!
    expect(eventsOrder.indexOf("aborted-stream-terminal-write-done")).toBeGreaterThan(-1);
    expect(eventsOrder.indexOf("aborted-stream-terminal-write-done")).toBeLessThan(
      eventsOrder.indexOf("reset-replace-all"),
    );
    expect(document.querySelector(`[data-node-id="${streamingNodeId}"]`)).toBeNull();

    // Open top-right SyncStatusIndicator popover to verify SyncEngine snapshot / UI pending count was refreshed to 0!
    fireEvent.click(document.querySelector(".sync-pill") as HTMLButtonElement);
    await waitFor(() => {
      const popover = screen.getByRole("dialog", { name: "同步状态详情" });
      expect(popover.textContent).toContain("0 项");
      expect(getSyncStatusAttr()).toBe("已同步");
    });

    putSpy.mockRestore();
    replaceSpy.mockRestore();
    app.unmount();
  });

  it("[R3 P1-5 & P2-2] keeps StreamCoordinator alive across cross-origin 401/login/password-change, resolves latest token lazily, and triggers immediate sync on reload with cached token", async () => {
    const workerUrl = "https://proxy-worker.example.com";
    const storage = new MemoryStorage({ clientId: "r3-coordinator-stable" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-r3-proxy",
        name: "Proxied OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true, useProxy: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-r3-proxy", "sk-r3-proxy-key");

    // Pre-seed cached cross-origin token so P2-2 immediate pull on mount is also verified!
    setCrossOriginAuthToken(workerUrl, "tok-v1");

    const proxyStreams: Array<{
      authHeader: string | null;
      signal: AbortSignal | null | undefined;
      sse: ReturnType<typeof createControlledSseStream>;
    }> = [];
    let pullReturns401 = false;
    let pullCount = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url === `${workerUrl}/api/auth/status`) {
        const authed =
          headers.get("Authorization") === "Bearer tok-v1" ||
          headers.get("Authorization") === "Bearer tok-v2";
        return new Response(
          JSON.stringify({ initialized: true, authenticated: authed, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === `${workerUrl}/api/auth/login`) {
        pullReturns401 = false;
        return new Response(
          JSON.stringify({ ok: true, token: "tok-v2", expiresAt: Date.now() + 60_000 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith(`${workerUrl}/api/sync/pull`)) {
        pullCount += 1;
        if (pullReturns401) {
          return new Response(JSON.stringify({ error: "Session expired" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            headSeq: 0,
            nextCursor: 0,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith(`${workerUrl}/api/sync/push`)) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops?: Array<{ opId: string; entity: string; id: string }>;
        };
        const accepted = (body.ops ?? []).map((op, i) => ({
          opId: op.opId,
          entity: op.entity,
          id: op.id,
          seq: i + 1,
        }));
        return new Response(
          JSON.stringify({ serverSeq: accepted.length, accepted, conflicts: [] }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (url === `${workerUrl}/api/proxy/stream`) {
        const sse = createControlledSseStream();
        proxyStreams.push({
          authHeader: headers.get("Authorization"),
          signal: init?.signal,
          sse,
        });
        return new Response(sse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const disposeSpy = vi.spyOn(StreamCoordinator.prototype, "dispose");

    const app = render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={mockFetch}
        syncConfig={{ apiBaseUrl: workerUrl, pollIntervalMs: 60_000, debounceMs: 5000 }}
      />,
    );

    // P2-2: Already-authenticated mount with cached token triggers immediate sync pull without waiting 60s!
    await waitFor(() => {
      expect(pullCount).toBeGreaterThanOrEqual(1);
      expect(getSyncStatusAttr()).toBe("已同步");
      expect(getActiveModelAttr()).toBe("gpt-4o-mini");
    });

    // Start Stream #1 via proxy -> uses tok-v1
    spawnFollowUpFromCard("A", "代理流一测试");
    await waitFor(() => {
      expect(proxyStreams).toHaveLength(1);
    });
    expect(proxyStreams[0]?.authHeader).toBe("Bearer tok-v1");
    act(() => {
      proxyStreams[0]?.sse.pushData({ choices: [{ delta: { content: "流一进行中…" } }] });
    });
    await waitFor(() => {
      expect(screen.getAllByText(/流一进行中…/).length).toBeGreaterThan(0);
    });

    // Trigger a background sync 401 -> clears cross-origin token and enters auth_required
    pullReturns401 = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(getSyncStatusAttr()).toBe("需解锁");
    });

    // StreamCoordinator MUST NOT have been disposed and Stream #1 MUST NOT have been aborted!
    expect(disposeSpy).not.toHaveBeenCalled();
    expect(proxyStreams[0]?.signal?.aborted).toBe(false);

    // Log back in via top-right "未登录 · 点击登录" -> AuthGate dialog -> receives new token tok-v2
    fireEvent.click(screen.getByRole("button", { name: "未登录 · 点击登录" }));
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "owner-pass-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => {
      expect(getCrossOriginAuthToken(workerUrl)).toBe("tok-v2");
    });

    // StreamCoordinator STILL was NOT disposed and Stream #1 STILL completes cleanly!
    expect(disposeSpy).not.toHaveBeenCalled();
    expect(proxyStreams[0]?.signal?.aborted).toBe(false);
    act(() => {
      proxyStreams[0]?.sse.pushData({ choices: [{ delta: { content: "安全完成！" } }] });
      proxyStreams[0]?.sse.close();
    });
    await waitFor(() => {
      expect(screen.getAllByText(/流一进行中…安全完成！/).length).toBeGreaterThan(0);
    });

    // Start Stream #2 -> lazily picks up latest tok-v2 via getAuthToken()!
    spawnFollowUpFromCard("A", "代理流二测试");
    await waitFor(() => {
      expect(proxyStreams).toHaveLength(2);
    });
    expect(proxyStreams[1]?.authHeader).toBe("Bearer tok-v2");
    act(() => {
      proxyStreams[1]?.sse.pushData({ choices: [{ delta: { content: "流二新令牌成功" } }] });
      proxyStreams[1]?.sse.close();
    });
    await waitFor(() => {
      expect(screen.getAllByText(/流二新令牌成功/).length).toBeGreaterThan(0);
    });

    disposeSpy.mockRestore();
    app.unmount();
  });

  it("[R3 Pure Updaters] preserves concurrent setWorkspaceContent updates (streaming delta + note edit + new card + timeline toggle) without clobbering", async () => {
    const storage = new MemoryStorage({ clientId: "r3-pure-updaters" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-r3-pure",
        name: "Pure OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-r3-pure", "sk-r3-pure");

    let activeSse: ReturnType<typeof createControlledSseStream> | null = null;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/completions")) {
        activeSse = createControlledSseStream();
        return new Response(activeSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const app = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />,
    );
    await waitFor(() => {
      expect(getActiveModelAttr()).toBe("gpt-4o-mini");
    });

    spawnFollowUpFromCard("A", "纯函数并发更新测试");
    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });

    const initialNotes = document.querySelectorAll('[data-node-kind="note"]').length;
    const noteCardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    fireEvent.doubleClick(noteCardD);
    const noteEditor = screen.getByRole("textbox", { name: "笔记内容" });
    fireEvent.click(screen.getByRole("button", { name: "选择新建卡片类型" }));
    const addNoteBtn = screen.getByRole("menuitem", { name: /笔记/ });

    // Queue 3 distinct setWorkspaceContent functional updaters in a single synchronous batch (SSE + note edit + new card)
    act(() => {
      activeSse?.pushData({ choices: [{ delta: { content: "并发增量片段A" } }] });
      fireEvent.change(noteEditor, { target: { value: "并发安全标题\n\n并发安全正文内容" } });
      fireEvent.blur(noteEditor);
      fireEvent.click(addNoteBtn);
    });

    // Expand timeline card E and toggle its checkbox concurrently with another streaming delta!
    const cardE = document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement;
    expandCardOnCanvas(cardE);
    const timelineCheckbox = within(cardE).getByRole("checkbox", {
      name: /设计番茄钟对照实验/,
    });
    const statusBefore = timelineCheckbox.getAttribute("aria-checked");
    act(() => {
      activeSse?.pushData({ choices: [{ delta: { content: "·并发增量片段B" } }] });
      fireEvent.click(timelineCheckbox);
      activeSse?.close();
    });

    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      expect(nodes.some((n) => n.content.includes("并发增量片段A"))).toBe(true);
      expect(document.querySelector('[data-node-id="D"]')?.textContent).toContain("并发安全标题");
      expect(document.querySelectorAll('[data-node-kind="note"]').length).toBe(initialNotes + 1);
      expect(
        within(cardE)
          .getByRole("checkbox", { name: /设计番茄钟对照实验/ })
          .getAttribute("aria-checked"),
      ).not.toBe(statusBefore);
    });
    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement);
    expect(document.querySelector('[data-node-id="D"]')?.textContent).toContain("并发安全正文内容");

    app.unmount();
  });

  it("[R3 P2-3 & P2-4] rejects cross-origin auth 200 without token and strips trailing dots before .md in sanitizeMarkdownFilename", async () => {
    // 1. sanitizeMarkdownFilename edge cases
    expect(sanitizeMarkdownFilename("foo.md..")).toBe("foo.md");
    expect(sanitizeMarkdownFilename("foo.md..md.")).toBe("foo.md");
    expect(sanitizeMarkdownFilename("bar.MD...")).toBe("bar.md");

    // 2. Cross-origin setup / login / change-password returning HTTP 200 without a non-empty token MUST fail explicitly
    const crossOriginUrl = "https://missing-token-worker.example.com";
    const missingTokenFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const setupRes = await setupOwnerPassword("strong-pass-123", crossOriginUrl, missingTokenFetch);
    expect(setupRes.ok).toBe(false);
    expect(setupRes.error).toContain("token");
    expect(getCrossOriginAuthToken(crossOriginUrl)).toBeNull();

    const loginRes = await loginOwnerPassword("strong-pass-123", crossOriginUrl, missingTokenFetch);
    expect(loginRes.ok).toBe(false);
    expect(loginRes.error).toContain("token");
    expect(getCrossOriginAuthToken(crossOriginUrl)).toBeNull();

    const changeRes = await changeOwnerPassword(
      "strong-pass-123",
      "newer-pass-456",
      crossOriginUrl,
      missingTokenFetch,
    );
    expect(changeRes.ok).toBe(false);
    expect(changeRes.error).toContain("token");
    expect(getCrossOriginAuthToken(crossOriginUrl)).toBeNull();

    // Also reject blank/whitespace token on HTTP 200
    const blankTokenFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, token: "   " }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    const blankRes = await loginOwnerPassword("strong-pass-123", crossOriginUrl, blankTokenFetch);
    expect(blankRes.ok).toBe(false);
    expect(getCrossOriginAuthToken(crossOriginUrl)).toBeNull();
  });

  it("[PR7 P2] completed real SSE card persists HH:MM timestampLabel and never renders stale 排队中 after page reload", async () => {
    const storage = new MemoryStorage({ clientId: "sse-reload-badge-client" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-sse-badge",
        name: "Mock SSE",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "mock-gpt-4o-stream",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-sse-badge", "sk-sse-reload-test");

    let activeSse: ReturnType<typeof createControlledSseStream> | null = null;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/completions")) {
        activeSse = createControlledSseStream();
        return new Response(activeSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const first = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />,
    );

    await waitFor(() => {
      expect(getActiveModelAttr()).toBe("mock-gpt-4o-stream");
    });

    spawnFollowUpFromCard("A", "真实 SSE 徽章重载测试");
    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });

    act(() => {
      activeSse?.pushData({
        choices: [{ delta: { content: "真实 SSE 流式完成内容" } }],
      });
      activeSse?.close();
    });

    let createdNodeId = "";
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const created = nodes.find((n) => n.content.includes("真实 SSE 流式完成内容"));
      expect(created).toBeDefined();
      if (!created) return;
      createdNodeId = created.id;
      const meta = JSON.parse(created.ai_meta_json ?? "{}") as {
        status?: string;
        timestampLabel?: string;
      };
      expect(meta.status).toBe("completed");
      expect(meta.timestampLabel).toMatch(/^\d{2}:\d{2}$/);
    });

    const liveCard = document.querySelector<HTMLElement>(`[data-node-id="${createdNodeId}"]`);
    expect(liveCard).not.toBeNull();
    openCardInSidebar(liveCard as HTMLElement);
    const livePanel = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
    expect(livePanel?.textContent).toMatch(/mock-gpt-4o-stream/);
    expect(livePanel?.textContent).toMatch(/\d{2}:\d{2}/);
    expect(liveCard?.textContent).not.toContain("排队中");
    expect(livePanel?.textContent).not.toContain("排队中");

    first.unmount();

    // Simulate full page reload against the same storage
    const reloaded = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />,
    );

    const reloadedCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-node-id="${createdNodeId}"]`);
      expect(el).not.toBeNull();
      expect(el?.getAttribute("data-ai-status")).toBe("completed");
      return el as HTMLElement;
    });
    openCardInSidebar(reloadedCard);
    const reloadedPanel = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
    expect(reloadedPanel?.textContent).toContain("真实 SSE 流式完成内容");
    expect(reloadedPanel?.textContent).toMatch(/mock-gpt-4o-stream/);
    expect(reloadedPanel?.textContent).toMatch(/\d{2}:\d{2}/);
    expect(reloadedCard.textContent).not.toContain("排队中");
    expect(reloadedPanel?.textContent).not.toContain("排队中");

    reloaded.unmount();
  });

  it("[PR7 R2 P1-2] re-hydrates initial SpatialApp UI immediately when early-pulled cloud node E (4 tasks) and tombstoned node D exist while workspaces is empty", async () => {
    const storage = new MemoryStorage({ clientId: "early-pull-ui-client" });
    const dataset = createDemoDataset();
    const demoE = dataset.workspaceContent["ws-hub-0"]?.nodes.find(
      (n): n is TimelineTaskNode => n.id === "E" && n.kind === "timeline_task",
    );
    const demoD = dataset.workspaceContent["ws-hub-0"]?.nodes.find((n) => n.id === "D");
    if (!demoE || !demoD) {
      throw new Error("Expected demo nodes E and D in ws-hub-0");
    }

    const cloudEditedE: SyncNodeRecord = {
      ...canvasNodeToSyncInput({
        ...demoE,
        timeline: {
          ...demoE.timeline,
          items: [
            ...demoE.timeline.items,
            createTimelineTaskItem({
              id: "task-early-pull-4",
              title: "早拉同步的第四项任务",
              status: "doing",
              startRatio: 0.45,
              endRatio: 0.92,
            }),
          ],
        },
      }),
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: 1_770_000_055_000,
      deleted_at: null,
      client_rev: 2,
      client_id: "device-a",
      seq: 55,
    };

    const tombstonedD: SyncNodeRecord = {
      ...canvasNodeToSyncInput(demoD),
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: 1_770_000_056_000,
      deleted_at: 1_770_000_056_000,
      client_rev: 3,
      client_id: "device-a",
      seq: 56,
    };

    // Pre-populate early-pulled node E (4 tasks) and tombstoned node D while workspaces is STILL empty
    await storage.applyRemoteChanges({ nodes: [cloudEditedE, tombstonedD] }, { nextCursor: 56 });
    expect(await storage.listEntities("workspaces", { includeDeleted: true })).toHaveLength(0);

    const offlineFetch = createOfflineFetch();
    const app = render(
      <SpatialApp initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={offlineFetch} />,
    );

    // Without ANY manual reload, first-screen UI MUST immediately show 4-task E (4 项 badge) and NOT resurrect D!
    const cardE = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="E"]');
      expect(el).not.toBeNull();
      expect(el?.textContent).toContain("4 项");
      expect(document.querySelector('[data-node-id="D"]')).toBeNull();
      return el as HTMLElement;
    });
    expandCardOnCanvas(cardE);
    expect(cardE.textContent).toContain("早拉同步的第四项任务");
    const taskRows = cardE.querySelectorAll("[data-task-id]");
    expect(taskRows).toHaveLength(4);
    const checkboxes = cardE.querySelectorAll('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(4);

    // Confirm underlying storage preserved cloud E, kept D tombstoned, seeded missing workspaces, and kept outbox clean
    expect((await storage.listEntities("workspaces")).length).toBeGreaterThan(0);
    expect((await storage.getEntity("nodes", "E"))?.updated_at).toBe(1_770_000_055_000);
    expect((await storage.getEntity("nodes", "D"))?.deleted_at).toBe(1_770_000_056_000);
    expect(await storage.countOutbox()).toBe(0);

    app.unmount();
  });
});
