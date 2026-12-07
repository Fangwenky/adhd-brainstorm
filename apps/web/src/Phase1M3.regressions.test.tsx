import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { IndexedDBStorage } from "./adapters/indexedDbStorage.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { beginOpenRouterOAuth, OPENROUTER_KEY_EXCHANGE_URL } from "./adapters/model/index.js";
import { ExportDrawer } from "./components/ExportDrawer.js";
import {
  clearAllCrossOriginAuthTokens,
  validateAndNormalizeApiBaseUrl,
} from "./sync/authClient.js";
import { SyncEngine, type SyncEngineEvent } from "./sync/syncEngine.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>preview</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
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

afterEach(() => {
  cleanup();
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

      // Edit NoteCard title under StrictMode (where first-unmount already called storage.close()!)
      const noteTitleInput = await screen.findByRole("textbox", { name: "笔记标题" });
      fireEvent.change(noteTitleInput, { target: { value: "StrictMode 持久化标题" } });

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
        const reloaded = screen.getByRole("textbox", { name: "笔记标题" }) as HTMLInputElement;
        expect(reloaded.value).toBe("StrictMode 持久化标题");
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
    fireEvent.change(screen.getByRole("textbox", { name: "笔记标题" }), {
      target: { value: "触发写入失败" },
    });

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

    fireEvent.click(screen.getByRole("button", { name: "+ 笔记" }));
    fireEvent.click(screen.getByRole("button", { name: "+ 提问" }));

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
    await waitFor(() => {
      expect(document.querySelectorAll('[data-node-kind="note"]').length).toBeGreaterThanOrEqual(2);
    });

    fireEvent.click(screen.getByRole("button", { name: "+ 笔记" }));
    fireEvent.click(screen.getByRole("button", { name: "+ 提问" }));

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

    // Profile is activated as default and status notice is visible in ModelDrawer
    fireEvent.click(screen.getByRole("button", { name: /模型/ }));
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

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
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
        return new Response(JSON.stringify({ serverSeq: 1, accepted: [], conflicts: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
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
      expect(document.querySelector("[data-sync-badge]")?.textContent).toBe("已同步");
      expect(screen.queryAllByText("gpt-4o-mini").length).toBeGreaterThan(0);
    });

    // Start a real streaming branch and emit live thinking + delta (not yet checkpointed!)
    fireEvent.click(screen.getByRole("button", { name: "+ 提问" }));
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
      expect(screen.getByText(/正在实时流式输出的文本…/)).toBeTruthy();
    });

    // Focus NoteCard title and type uncommitted text
    const noteInput = screen.getByRole("textbox", { name: "笔记标题" }) as HTMLInputElement;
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

    // Trigger a REAL remote change pull -> card A updates, while streaming text, thinking,
    // AND focused NoteCard input MUST be preserved!
    pullMode = "remote_update";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(screen.getByText(/来自另一台设备的远端更新 A/)).toBeTruthy();
    });

    // Active streaming text, thinking toggle, and focused input are all preserved intact!
    expect(screen.getByText(/正在实时流式输出的文本…/)).toBeTruthy();
    expect(screen.getByText("展开思考过程")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "笔记标题" }) as HTMLInputElement).value).toBe(
      "用户正在输入的标题",
    );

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
      expect(document.querySelector("[data-sync-badge]")?.textContent).toBe("已同步");
    });
    expect(seenRequests.find((r) => r.url === "/api/auth/status")?.credentials).toBe("same-origin");

    // Open SyncDrawer and enter an invalid plaintext http:// URL -> rejected with alert, no fetch
    fireEvent.click(screen.getByRole("button", { name: /同步/ }));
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
      expect(stopSpy.mock.calls.length).toBeGreaterThan(stopsBefore);
      expect(screen.getByRole("button", { name: "解锁云端知识库" })).toBeTruthy();
    });
    expect(
      seenRequests.some((r) => r.url === "https://custom-worker.example.com/api/auth/status"),
    ).toBe(true);

    // Login on cross-origin Worker -> sends client: "desktop", stores Bearer token,
    // AND triggers immediate initial syncNow() pull WITHOUT waiting 60s!
    fireEvent.change(screen.getByLabelText("输入个人主密码"), {
      target: { value: "cross-origin-pass-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "解锁云端知识库" }));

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
    app.unmount();
  });

  it("[P1-1] resetDemoDataset drains offline local_outbox so old offline workspaces are never resurrected", async () => {
    const storage = new MemoryStorage({ clientId: "reset-outbox-test" });
    const offlineFetch = createOfflineFetch();

    const app = render(<App storage={storage} fetchImpl={offlineFetch} />);

    await waitFor(async () => {
      expect((await storage.listEntities("workspaces")).length).toBeGreaterThan(0);
    });

    // Create a brand new offline blank workspace (enters local_outbox!)
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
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
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    fireEvent.click(screen.getByRole("button", { name: "重置演示知识网络" }));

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
      expect(document.querySelector("[data-sync-badge]")?.textContent).toBe("已同步");
    });

    // Select card A and enter pendingEdgeLink mode
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const linkBtn = Array.from(cardA.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "关联",
    );
    fireEvent.click(linkBtn as HTMLButtonElement);
    expect(screen.getByText(/跨分支关联模式/)).toBeTruthy();

    // Sync a remote tombstone for active workspace ws-hub-0
    shouldDeleteWs = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });
    expect(screen.queryByText(/跨分支关联模式/)).toBeNull();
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
      expect(screen.queryAllByText("deepseek-r1").length).toBeGreaterThan(0);
    });

    // Spawn a real child branch from A
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const followBtn = Array.from(cardA.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "追问",
    );
    fireEvent.click(followBtn as HTMLButtonElement);
    fireEvent.change(cardA.querySelector("textarea") as HTMLTextAreaElement, {
      target: { value: "测试边延迟入箱与思考清理" },
    });
    const sendBtn = Array.from(cardA.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "发送",
    );
    fireEvent.click(sendBtn as HTMLButtonElement);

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
      expect(screen.getByText(/第一版输出/)).toBeTruthy();
    });

    // [P1-7] While stream is still active, NEITHER the new node NOR its branch edge is in local_outbox!
    const outboxMidStream = await storage.listOutbox();
    expect(outboxMidStream.some((e) => e.entity === "nodes" && e.id.startsWith("branch_"))).toBe(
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
      const nodeEntry = outboxAfter.find((e) => e.entity === "nodes" && e.id.startsWith("branch_"));
      const edgeEntry = outboxAfter.find((e) => e.entity === "edges" && e.id.startsWith("edge_"));
      expect(nodeEntry).toBeDefined();
      expect(edgeEntry).toBeDefined();
      createdBranchId = nodeEntry?.id ?? "";
    });

    const branchCard = document.querySelector(`[data-node-id="${createdBranchId}"]`) as HTMLElement;
    expect(branchCard.textContent).toContain("展开思考过程");

    // [P1-6] Switch model to Fast Model (which produces NO thinking) -> stale thinking MUST clear!
    const modelSelect = branchCard.querySelector(
      'select[aria-label="切换模型重新生成"]',
    ) as HTMLSelectElement;
    fireEvent.change(modelSelect, { target: { value: "prof-fast" } });

    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    expect(branchCard.textContent).not.toContain("展开思考过程");

    act(() => {
      streams[1]?.sse.pushData({
        choices: [{ delta: { content: "快速模型无思考结论" } }],
      });
      streams[1]?.sse.close();
    });

    await waitFor(() => {
      expect(branchCard.getAttribute("data-ai-status")).toBe("completed");
      expect(branchCard.textContent).toContain("快速模型无思考结论");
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
      expect(screen.getByText("用户持久化修改后的卡片 B 内容")).toBeTruthy();
    });
    const bAfterEnter = await demoStorage.getEntity("nodes", "B");
    expect(bAfterEnter?.content).toBe("用户持久化修改后的卡片 B 内容");
    mount2.unmount();
  });

  it("[P1-9] hardens .github/workflows/sync-upstream.yml (push-gated merged=true, PR dedupe, UPSTREAM_SYNC_TOKEN, env GITHUB_RUN_ID)", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const workflowPath = resolve(here, "../../../.github/workflows/sync-upstream.yml");
    const yaml = readFileSync(workflowPath, "utf8");

    // 1. merged=true is written ONLY inside `if git push origin main; then`
    expect(yaml).toMatch(/if\s+git\s+push\s+origin\s+main;\s*then[\s\S]*?merged=true/);
    expect(yaml).toContain("git reset --hard");
    // 2. Open PR deduplication before `gh pr create`
    const listIdx = yaml.indexOf("gh pr list --state open");
    const createIdx = yaml.indexOf("gh pr create");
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

    // 1. ModelDrawer clears uncommitted API key on close and resets editingId when deleting edited profile
    fireEvent.click(screen.getByRole("button", { name: /模型/ }));
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-uncommitted" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭模型抽屉" }));
    fireEvent.click(screen.getByRole("button", { name: /模型/ }));
    expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("");

    fireEvent.change(screen.getByRole("textbox", { name: "配置名称" }), {
      target: { value: "Temp Model" },
    });
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-temp" } });
    fireEvent.click(screen.getByRole("button", { name: "保存模型" }));
    await waitFor(() => {
      expect(screen.getByText("Temp Model")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByText("编辑模型配置")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => {
      expect(screen.getByText("新增模型配置")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭模型抽屉" }));

    // 2. Deleting pendingEdgeLink.sourceNodeId clears pendingEdgeLink banner
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const linkBtn = Array.from(cardA.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "关联",
    );
    fireEvent.click(linkBtn as HTMLButtonElement);
    expect(screen.getByText(/跨分支关联模式/)).toBeTruthy();
    const deleteBtn = cardA.querySelector('button[aria-label="删除卡片"]') as HTMLButtonElement;
    fireEvent.click(deleteBtn);
    expect(screen.queryByText(/跨分支关联模式/)).toBeNull();

    // 3. TimelineTaskCard empty ratio input falls back cleanly to item.startRatio / item.endRatio
    const editTaskBtn = screen.getByRole("button", { name: /编辑任务 设计番茄钟对照实验/ });
    fireEvent.click(editTaskBtn);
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
      expect(document.querySelector("[data-sync-badge]")?.textContent).toBe("需解锁");
    });
    fireEvent.click(screen.getByRole("button", { name: /同步/ }));
    // Press '[' while drawer is open -> must NOT rotate Atlas or show compass button!
    fireEvent.keyDown(window, { key: "[" });
    expect(screen.queryByRole("button", { name: "旋转回正北" })).toBeNull();

    fireEvent.change(screen.getByLabelText("设置个人主密码"), {
      target: { value: "strong-pass-123" },
    });
    // Submit without filling confirmPassword -> MUST reject!
    fireEvent.click(screen.getByRole("button", { name: "设置主密码并开启同步" }));
    expect(screen.getByRole("alert").textContent).toContain("确认主密码");

    // Closing drawer clears uncommitted password state
    fireEvent.click(screen.getByRole("button", { name: "关闭同步抽屉" }));
    fireEvent.click(screen.getByRole("button", { name: /同步/ }));
    expect((screen.getByLabelText("设置个人主密码") as HTMLInputElement).value).toBe("");
    app3.unmount();
  });
});
