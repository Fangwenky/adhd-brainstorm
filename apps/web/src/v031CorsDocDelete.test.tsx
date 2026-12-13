// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspace, type ProviderProfile } from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import type { ProxyStreamEnvelope } from "./adapters/model/common.js";
import { ModelSettingsContent } from "./components/ModelDrawer.js";
import { SettingsModal, type SettingsModalProps } from "./components/SettingsModal.js";
import { workspaceToSyncInput } from "./persistence/spatialPersistence.js";
import { StreamCoordinator } from "./stream/streamCoordinator.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => new Response("Not Found", { status: 404 })) as unknown as typeof fetch;
}

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function makeSavedProfile(overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    id: "prof-existing-1",
    name: "Saved MiniMax",
    adapterKind: "anthropic",
    baseUrl: "https://api.minimaxi.com/anthropic",
    defaultModel: "MiniMax-M1",
    config: { useProxy: false, isDefault: true },
    encryptedSecret: null,
    syncScope: "local_only",
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

describe("ADHD-Brainstorm v0.3.1: Model CORS Proxy, Atlas Auto-Height Doc Cards, Hover × Quick Delete & Session-Wide ⌘Z Undo", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("ModelDrawer defaults useProxy=true for remote HTTPS when cloud proxy is available, auto-toggles false for loopback URLs, and preserves saved useProxy on edit", async () => {
    const onSaveProfile = vi.fn(async () => ({ ok: true }));
    const savedDirect = makeSavedProfile({
      id: "prof-direct",
      name: "Direct Saved",
      config: { useProxy: false },
    });
    const savedProxy = makeSavedProfile({
      id: "prof-proxy",
      name: "Proxy Saved",
      config: { useProxy: true },
    });

    const { rerender } = render(
      <ModelSettingsContent
        active={true}
        profiles={[savedDirect, savedProxy]}
        defaultProfileId={savedDirect.id}
        localSecretProfileIds={new Set([savedDirect.id, savedProxy.id])}
        statusNotice={null}
        cloudProxyAvailable={true}
        onSaveProfile={onSaveProfile}
        onDeleteProfile={vi.fn(async () => {})}
        onSetDefaultProfile={vi.fn()}
        onConnectOpenRouter={vi.fn(async () => ({ ok: true }))}
      />,
    );

    const proxyCheckbox = screen.getByRole("checkbox", {
      name: /经由我的 Worker 代理解决 CORS/,
    }) as HTMLInputElement;
    const baseUrlInput = screen.getByLabelText("Base URL") as HTMLInputElement;

    // 1. New profile with remote HTTPS defaults useProxy=true when cloud proxy is available
    expect(proxyCheckbox.checked).toBe(true);

    // 2. Typing local Ollama loopback URLs auto-switches useProxy=false
    for (const loopbackUrl of [
      "http://localhost:11434/v1",
      "http://127.0.0.1:11434/v1",
      "http://[::1]:11434/v1",
      "http://0.0.0.0:11434/v1",
    ]) {
      fireEvent.change(baseUrlInput, { target: { value: loopbackUrl } });
      expect(proxyCheckbox.checked).toBe(false);
    }

    // 3. Switching back to remote HTTPS auto-switches useProxy=true (since user has not manually toggled)
    fireEvent.change(baseUrlInput, { target: { value: "https://api.minimaxi.com/anthropic" } });
    expect(proxyCheckbox.checked).toBe(true);

    // 4. Once user manually unchecks, typing another remote URL respects the manual toggle
    fireEvent.click(proxyCheckbox);
    expect(proxyCheckbox.checked).toBe(false);
    fireEvent.change(baseUrlInput, { target: { value: "https://api.openai.com/v1" } });
    expect(proxyCheckbox.checked).toBe(false);

    // 5. Editing existing profiles ALWAYS preserves their saved useProxy values
    const editButtons = screen.getAllByRole("button", { name: "编辑" });
    fireEvent.click(editButtons[0] as HTMLButtonElement);
    expect(proxyCheckbox.checked).toBe(false);

    fireEvent.click(editButtons[1] as HTMLButtonElement);
    expect(proxyCheckbox.checked).toBe(true);

    // 6. Canceling edit returns to new-profile smart default
    fireEvent.click(screen.getByRole("button", { name: "取消编辑" }));
    expect(proxyCheckbox.checked).toBe(true);

    // 7. When cloud proxy is unavailable (e.g., static hosting), default useProxy is false
    rerender(
      <ModelSettingsContent
        active={true}
        profiles={[]}
        defaultProfileId={null}
        localSecretProfileIds={new Set()}
        statusNotice={null}
        cloudProxyAvailable={false}
        onSaveProfile={onSaveProfile}
        onDeleteProfile={vi.fn(async () => {})}
        onSetDefaultProfile={vi.fn()}
        onConnectOpenRouter={vi.fn(async () => ({ ok: true }))}
      />,
    );
    expect(proxyCheckbox.checked).toBe(false);
  });

  it("StreamCoordinator passes fallbackProxyUrl and authToken for saved useProxy=false profiles so direct CORS failure transparently falls back to /api/proxy/stream", async () => {
    const storage = new MemoryStorage({ clientId: "stream-cors-fallback" });
    await storage.putEntity(
      "workspaces",
      workspaceToSyncInput(
        createWorkspace({
          id: "ws-1",
          title: "Test WS",
          summary: "",
          hub: true,
          cardCount: 1,
          x: 0,
          y: 0,
          lastVisitedDaysAgo: 0,
          defaultCardKind: "ai_branch",
        }),
      ),
    );
    await storage.putEntity("nodes", {
      id: "node-mm",
      workspace_id: "ws-1",
      kind: "ai_branch",
      parent_id: null,
      x: 0,
      y: 0,
      width: 340,
      height: 200,
      title: "",
      prompt: "测试 MiniMax 透明代理降级",
      content: "",
      summary: "",
      collapsed: 0,
      is_root: 1,
      source_selection_json: null,
      ai_meta_json: JSON.stringify({
        providerId: "prof-mm",
        model: "MiniMax-M1",
        status: "draft",
        timestampLabel: "草稿",
      }),
      timeline_json: null,
      table_json: null,
    });
    await storage.putEntity("provider_profiles", {
      id: "prof-mm",
      name: "MiniMax Anthropic",
      adapter_kind: "anthropic",
      base_url: "https://api.minimaxi.com/anthropic",
      default_model: "MiniMax-M1",
      config_json: JSON.stringify({ useProxy: false }),
      encrypted_secret: null,
      sync_scope: "local_only",
    });
    await storage.setLocalSecret("prof-mm", "sk-ant-mm-key-secret");

    const fetchCalls: string[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      getProxyUrl: () => "https://worker.example.com/api/proxy/stream",
      getAuthToken: () => "bearer-session-token-123",
      fetchImpl: async (input, init) => {
        const url = String(input);
        fetchCalls.push(url);
        if (url === "https://api.minimaxi.com/anthropic/v1/messages") {
          throw new TypeError("Failed to fetch");
        }
        expect(url).toBe("https://worker.example.com/api/proxy/stream");
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers.Authorization).toBe("Bearer bearer-session-token-123");
        const envelope = JSON.parse(String(init?.body ?? "{}")) as ProxyStreamEnvelope;
        expect(envelope.targetUrl).toBe("https://api.minimaxi.com/anthropic/v1/messages");
        return sseResponse([
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"MiniMax 透明代理成功"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      },
    });

    const handle = await coordinator.startBranchStream({
      nodeId: "node-mm",
      profileId: "prof-mm",
      enableStructuredSummary: false,
    });
    const result = await handle.done;
    coordinator.dispose();

    expect(result.status).toBe("completed");
    expect(result.content).toBe("MiniMax 透明代理成功");
    expect(fetchCalls).toEqual([
      "https://api.minimaxi.com/anthropic/v1/messages",
      "https://worker.example.com/api/proxy/stream",
    ]);
  });

  it("CSS & Atlas layout invariants: .doc-card.has-summary uses natural height: auto, zero hardcoded colors outside themes/, and measured height drives Atlas edge hotzone", async () => {
    const srcDir = dirname(fileURLToPath(import.meta.url));
    const stylesCss = readFileSync(join(srcDir, "styles.css"), "utf8");
    const quickDeleteSrc = readFileSync(
      join(srcDir, "components/CardQuickDeleteButton.tsx"),
      "utf8",
    );

    // 1. .doc-card.has-summary MUST NOT lock height to var(--doc-h-summary)
    const hasSummaryBlockMatch = stylesCss.match(/\.doc-card\.has-summary\s*\{[^}]*\}/);
    expect(hasSummaryBlockMatch?.[0]).toBeTruthy();
    expect(hasSummaryBlockMatch?.[0]).toContain("height: auto");
    expect(hasSummaryBlockMatch?.[0]).toContain("min-height: var(--doc-h)");
    expect(hasSummaryBlockMatch?.[0]).not.toContain("var(--doc-h-summary)");

    // 2. Zero hardcoded hex/rgb colors in styles.css (strict pure B&W semantic tokens; zero red delete button!)
    expect(stylesCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stylesCss).not.toMatch(/\brgba?\s*\(/i);
    expect(quickDeleteSrc).not.toContain("dangerouslySetInnerHTML");

    // 3. Measured rendered doc-card height flows into Atlas edge hotspot without relying on stale 112px
    const storage = new MemoryStorage({ clientId: "atlas-measured-height" });
    let observerCallback: ResizeObserverCallback | null = null;
    const OriginalRO = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      render(<App storage={storage} fetchImpl={createOfflineFetch()} />);
      await waitFor(() => {
        expect(document.querySelector('[data-workspace-id="ws-hub-0"]')).toBeTruthy();
      });

      const docCard = document.querySelector('[data-workspace-id="ws-hub-0"]') as HTMLDivElement;
      const wsLeft = Number.parseFloat(docCard.style.left);
      const wsTop = Number.parseFloat(docCard.style.top);
      // Mock natural 1-line summary height = 88px (not 112px)
      Object.defineProperty(docCard, "offsetWidth", { configurable: true, value: 200 });
      Object.defineProperty(docCard, "offsetHeight", { configurable: true, value: 88 });

      act(() => {
        observerCallback?.(
          [{ target: docCard } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });

      // Atlas camera initializes centered at (viewportWidth / 2, viewportHeight / 2, zoom = 1)
      const camX = (window.innerWidth || 1280) / 2;
      const camY = (window.innerHeight || 800) / 2;
      const screenBottomY = camY + wsTop + 88;
      const screenCenterX = camX + wsLeft + 100;

      // Hover right on the measured 88px bottom border -> edge hotspot activates after dwell!
      const nowSpy = vi.spyOn(performance, "now").mockReturnValue(1000);
      fireEvent.pointerMove(document, {
        clientX: screenCenterX,
        clientY: screenBottomY,
        buttons: 0,
      });
      nowSpy.mockReturnValue(1100);
      fireEvent.pointerMove(document, {
        clientX: screenCenterX,
        clientY: screenBottomY,
        buttons: 0,
      });
      expect(docCard.classList.contains("is-edge-hot")).toBe(true);

      // Moving to stale 112px bottom (24px below 88px, well outside +8px hotzone!) clears hotspot!
      nowSpy.mockReturnValue(1200);
      fireEvent.pointerMove(document, {
        clientX: screenCenterX,
        clientY: camY + wsTop + 112,
        buttons: 0,
      });
      expect(docCard.classList.contains("is-edge-hot")).toBe(false);
    } finally {
      globalThis.ResizeObserver = OriginalRO;
    }
  });

  it("Atlas hover × deletes workspace + child nodes/edges/links to Tombstones/Outbox without entering workspace, and Cmd+Z restores with brand-new remapped UUIDs even after >4000ms toast expiry", async () => {
    const storage = new MemoryStorage({ clientId: "atlas-quick-delete-undo" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      expect(document.querySelector('[data-workspace-id="ws-hub-0"]')).toBeTruthy();
      expect(document.querySelector('[data-workspace-id="ws-hub-1"]')).toBeTruthy();
    });

    // Wait for initial demo dataset persistence to finish cleanly
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      expect(nodes.length).toBeGreaterThan(0);
    });

    const originalNodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
    const originalEdges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
    const originalLinks = (await storage.listEntities("workspace_links")).filter(
      (l) => l.source_workspace_id === "ws-hub-0" || l.target_workspace_id === "ws-hub-0",
    );
    expect(originalNodes.length).toBeGreaterThanOrEqual(4);
    expect(originalEdges.length).toBeGreaterThan(0);
    expect(originalLinks.length).toBeGreaterThan(0);

    // Ensure there is at least one child node with parentId + sourceSelection so we can verify full remapping!
    const childWithSelection = originalNodes.find((n) => n.source_selection_json !== null);
    expect(childWithSelection).toBeDefined();

    // Activate fake timers ONLY around the click/4000ms toast expiry check
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const ws0Card = document.querySelector('[data-workspace-id="ws-hub-0"]') as HTMLElement;
      const deleteBtn = ws0Card.querySelector(
        'button[data-card-quick-delete="true"][aria-label="删除画布"]',
      ) as HTMLButtonElement;
      expect(deleteBtn).toBeTruthy();
      expect(deleteBtn.getAttribute("data-no-drag")).toBe("true");

      // Simulate pressing card briefly then clicking × -> MUST cancel 220ms dive timer and stay in Atlas!
      fireEvent.pointerDown(deleteBtn);
      fireEvent.click(deleteBtn);

      await act(async () => {
        vi.advanceTimersByTime(300);
      });

      // Still in Atlas mode (did NOT enter ws-hub-0) and ws-hub-0 is gone from DOM
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
      expect(document.querySelector('[data-workspace-id="ws-hub-0"]')).toBeNull();
      expect(
        document.querySelector('[data-edge-undo-pill][data-undo-type="workspace"]'),
      ).toBeTruthy();

      // Verify Tombstones & Outbox written for workspace, child nodes, child edges, and workspace_links
      await waitFor(async () => {
        const wsRec = await storage.getEntity("workspaces", "ws-hub-0");
        expect(wsRec?.deleted_at).not.toBeNull();
        for (const n of originalNodes) {
          expect((await storage.getEntity("nodes", n.id))?.deleted_at).not.toBeNull();
        }
        for (const e of originalEdges) {
          expect((await storage.getEntity("edges", e.id))?.deleted_at).not.toBeNull();
        }
        for (const l of originalLinks) {
          expect((await storage.getEntity("workspace_links", l.id))?.deleted_at).not.toBeNull();
        }
      });
      const outboxAfterDelete = await storage.listOutbox();
      expect(
        outboxAfterDelete.some((op) => op.entity === "workspaces" && op.id === "ws-hub-0"),
      ).toBe(true);

      // Advance > 4,000ms -> visual toast pill auto-hides, BUT session undo stack MUST remain intact!
      await act(async () => {
        vi.advanceTimersByTime(4_200);
      });
      expect(document.querySelector("[data-edge-undo-pill]")).toBeNull();

      // Press Cmd+Z AFTER toast expired -> restores ENTIRE workspace with brand-new remapped UUIDs!
      fireEvent.keyDown(window, { key: "z", metaKey: true });

      let restoredWsId = "";
      await waitFor(async () => {
        const activeWorkspaces = await storage.listEntities("workspaces");
        const restored = activeWorkspaces.find(
          (w) => w.id.startsWith("ws_") && w.id !== "ws-hub-0" && w.title.includes("ADHD"),
        );
        expect(restored).toBeDefined();
        restoredWsId = restored?.id ?? "";
      });

      // Rendered immediately in Atlas with pulse feedback
      const restoredCard = document.querySelector(
        `[data-workspace-id="${restoredWsId}"]`,
      ) as HTMLElement;
      expect(restoredCard).toBeTruthy();
      expect(restoredCard.classList.contains("is-pulsing")).toBe(true);

      // Verify ALL old Tombstones remain deleted (ZERO tombstone resurrection!)
      expect((await storage.getEntity("workspaces", "ws-hub-0"))?.deleted_at).not.toBeNull();
      for (const n of originalNodes) {
        expect((await storage.getEntity("nodes", n.id))?.deleted_at).not.toBeNull();
      }
      for (const e of originalEdges) {
        expect((await storage.getEntity("edges", e.id))?.deleted_at).not.toBeNull();
      }
      for (const l of originalLinks) {
        expect((await storage.getEntity("workspace_links", l.id))?.deleted_at).not.toBeNull();
      }

      // Verify ALL restored nodes, edges, and links have brand-new UUIDs and 100% remapped references!
      await waitFor(async () => {
        const restoredNodes = await storage.listEntities("nodes", { workspaceId: restoredWsId });
        const restoredEdges = await storage.listEntities("edges", { workspaceId: restoredWsId });
        const restoredLinks = (await storage.listEntities("workspace_links")).filter(
          (l) => l.source_workspace_id === restoredWsId || l.target_workspace_id === restoredWsId,
        );

        expect(restoredNodes).toHaveLength(originalNodes.length);
        expect(restoredEdges).toHaveLength(originalEdges.length);
        expect(restoredLinks).toHaveLength(originalLinks.length);

        const oldNodeIdSet = new Set(originalNodes.map((n) => n.id));
        const newNodeIdSet = new Set(restoredNodes.map((n) => n.id));
        for (const rn of restoredNodes) {
          expect(oldNodeIdSet.has(rn.id)).toBe(false);
          expect(rn.workspace_id).toBe(restoredWsId);
          if (rn.parent_id !== null) {
            expect(oldNodeIdSet.has(rn.parent_id)).toBe(false);
            expect(newNodeIdSet.has(rn.parent_id)).toBe(true);
          }
          if (rn.source_selection_json !== null) {
            const parsedSel = JSON.parse(rn.source_selection_json) as { sourceNodeId: string };
            expect(oldNodeIdSet.has(parsedSel.sourceNodeId)).toBe(false);
            expect(newNodeIdSet.has(parsedSel.sourceNodeId)).toBe(true);
          }
        }

        const oldEdgeIdSet = new Set(originalEdges.map((e) => e.id));
        for (const re of restoredEdges) {
          expect(oldEdgeIdSet.has(re.id)).toBe(false);
          expect(re.workspace_id).toBe(restoredWsId);
          expect(newNodeIdSet.has(re.source_node_id)).toBe(true);
          expect(newNodeIdSet.has(re.target_node_id)).toBe(true);
        }

        const oldLinkIdSet = new Set(originalLinks.map((l) => l.id));
        for (const rl of restoredLinks) {
          expect(oldLinkIdSet.has(rl.id)).toBe(false);
          expect(
            rl.source_workspace_id === restoredWsId || rl.target_workspace_id === restoredWsId,
          ).toBe(true);
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("Atlas supports discarding draftWorkspace with zero Outbox/undo, deleting the last workspace gracefully, and multi-step LIFO Cmd+Z restore", async () => {
    const storage = new MemoryStorage({ clientId: "atlas-lifo-and-last-ws" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      expect(
        document.querySelectorAll(".doc-card[data-workspace-id]").length,
      ).toBeGreaterThanOrEqual(2);
    });

    // 1. Create an unpersisted draftWorkspace via + 新画布, then discard via its × button
    const outboxBeforeDraft = (await storage.listOutbox()).length;
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const draftCard = document.querySelector(".doc-card.is-creating") as HTMLElement;
    expect(draftCard).toBeTruthy();
    const draftDeleteBtn = draftCard.querySelector(
      'button[data-card-quick-delete="true"]',
    ) as HTMLButtonElement;
    expect(draftDeleteBtn).toBeTruthy();
    fireEvent.click(draftDeleteBtn);
    expect(document.querySelector(".doc-card.is-creating")).toBeNull();
    expect(document.querySelector("[data-edge-undo-pill]")).toBeNull();
    expect((await storage.listOutbox()).length).toBe(outboxBeforeDraft);

    // 2. Delete ALL workspaces one by one (including the very last workspace!)
    const deletedOrderTitles: string[] = [];
    while (true) {
      const cards = Array.from(
        document.querySelectorAll<HTMLElement>(".doc-card[data-workspace-id]"),
      );
      const card = cards[0];
      if (!card) break;
      deletedOrderTitles.push(card.getAttribute("aria-label") ?? "");
      const btn = card.querySelector('button[data-card-quick-delete="true"]') as HTMLButtonElement;
      fireEvent.click(btn);
    }

    // Atlas remains 100% functional with 0 workspaces
    expect(document.querySelectorAll(".doc-card[data-workspace-id]")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "+ 新画布" })).toBeTruthy();

    // 3. Repeated Cmd+Z restores workspaces in strict LIFO order!
    const expectedLifoTitles = [...deletedOrderTitles].reverse();
    for (let i = 0; i < expectedLifoTitles.length; i += 1) {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
      await waitFor(() => {
        expect(document.querySelectorAll(".doc-card[data-workspace-id]")).toHaveLength(i + 1);
      });
      const currentLabels = Array.from(
        document.querySelectorAll<HTMLElement>(".doc-card[data-workspace-id]"),
      ).map((el) => el.getAttribute("aria-label"));
      expect(currentLabels).toContain(expectedLifoTitles[i]);
    }
  });

  it("All 4 sub-canvas card kinds expose top-right × delete button, hide it in edit mode, support multi-step LIFO Cmd+Z, and never hijack Cmd+Z inside editable targets/CM6/IME/modals", async () => {
    const storage = new MemoryStorage({ clientId: "subcanvas-4-kinds-quick-delete" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // Demo ws-hub-0 has ai_branch (A, B, C), note (D), timeline_task (E); spawn a TableCard too!
    await waitFor(() => {
      expect(document.querySelector('[data-node-kind="ai_branch"]')).toBeTruthy();
      expect(document.querySelector('[data-node-kind="note"]')).toBeTruthy();
      expect(document.querySelector('[data-node-kind="timeline_task"]')).toBeTruthy();
    });

    // Spawn a persisted TableCard via bottom-left dock menu
    fireEvent.click(screen.getByRole("button", { name: "选择新建卡片类型" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /表格/ }));
    const tableCard = await waitFor(() => {
      const el = document.querySelector('[data-node-kind="table"]') as HTMLElement | null;
      if (!el) {
        throw new Error("Expected TableCard to render");
      }
      return el;
    });

    // Double-click TableCard to enter edit mode -> top-right × MUST be hidden!
    fireEvent.doubleClick(tableCard);
    await waitFor(() => {
      expect(tableCard.getAttribute("data-editing")).toBe("true");
    });
    expect(tableCard.querySelector('button[data-card-quick-delete="true"]')).toBeNull();

    // Type a cell so TableCard is non-blank, then exit edit mode via two Escapes (cell blur -> card exit)
    const firstCell = tableCard.querySelector<HTMLTextAreaElement | HTMLInputElement>(
      '[data-table-cell="0:0"]',
    );
    expect(firstCell).toBeTruthy();
    if (!firstCell) {
      throw new Error("Expected first table cell");
    }
    fireEvent.change(firstCell, { target: { value: "表格持久数据" } });
    fireEvent.keyDown(firstCell, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(tableCard.getAttribute("data-editing")).toBe("false");
    });

    // Verify ALL 4 card kinds expose top-right circular × (`data-card-quick-delete="true"`, `data-no-drag="true"`)
    const kinds = ["ai_branch", "note", "table", "timeline_task"] as const;
    for (const kind of kinds) {
      const card = document.querySelector(`[data-node-kind="${kind}"]`) as HTMLElement;
      expect(card).toBeTruthy();
      const qBtn = card.querySelector(
        'button[data-card-quick-delete="true"][aria-label="删除卡片"]',
      ) as HTMLButtonElement;
      expect(qBtn).toBeTruthy();
      expect(qBtn.getAttribute("data-no-drag")).toBe("true");
    }

    // Delete 2 distinct cards (note D and table) via their top-right × buttons
    const noteCard = document.querySelector('[data-node-id="D"]') as HTMLElement;
    const noteQuickDelete = noteCard.querySelector(
      'button[data-card-quick-delete="true"]',
    ) as HTMLButtonElement;
    fireEvent.pointerDown(noteQuickDelete);
    fireEvent.click(noteQuickDelete);
    expect(document.querySelector('[data-node-id="D"]')).toBeNull();

    const tableQuickDelete = tableCard.querySelector(
      'button[data-card-quick-delete="true"]',
    ) as HTMLButtonElement;
    fireEvent.pointerDown(tableQuickDelete);
    fireEvent.click(tableQuickDelete);
    expect(document.querySelector('[data-node-kind="table"]')).toBeNull();

    // Guard checks: Cmd+Z inside <input>, <textarea>, .cm-editor/.cm-content, IME, or open SettingsModal MUST NOT fire canvas undo!
    const fakeTextarea = document.createElement("textarea");
    const fakeInput = document.createElement("input");
    const fakeCmEditor = document.createElement("div");
    fakeCmEditor.className = "cm-editor";
    const fakeCmContent = document.createElement("div");
    fakeCmContent.className = "cm-content";
    fakeCmContent.setAttribute("contenteditable", "true");
    fakeCmEditor.appendChild(fakeCmContent);
    document.body.append(fakeTextarea, fakeInput, fakeCmEditor);

    try {
      fireEvent.keyDown(fakeTextarea, { key: "z", metaKey: true });
      fireEvent.keyDown(fakeInput, { key: "z", ctrlKey: true });
      fireEvent.keyDown(fakeCmContent, { key: "z", metaKey: true });
      fireEvent.keyDown(window, { key: "z", metaKey: true, isComposing: true });
      fireEvent.keyDown(window, { key: "z", metaKey: true, keyCode: 229 });

      // Neither deleted card was restored!
      expect(document.querySelector('[data-node-kind="table"]')).toBeNull();
      expect(document.querySelector('[data-node-kind="note"]')).toBeNull();

      // Open SettingsModal -> Cmd+Z MUST NOT fire canvas undo while modal is open
      fireEvent.keyDown(window, { key: ",", metaKey: true });
      expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();
      fireEvent.keyDown(window, { key: "z", metaKey: true });
      expect(document.querySelector('[data-node-kind="table"]')).toBeNull();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    } finally {
      fakeTextarea.remove();
      fakeInput.remove();
      fakeCmEditor.remove();
    }

    // Now press Ctrl+Z twice on canvas -> restores TableCard FIRST, then NoteCard SECOND (LIFO)!
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => {
      expect(document.querySelector('[data-node-kind="table"]')).toBeTruthy();
    });
    expect(document.querySelector('[data-node-kind="note"]')).toBeNull();

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => {
      expect(document.querySelector('[data-node-kind="note"]')).toBeTruthy();
    });

    // Delete NoteCard again, then Reset Demo Dataset -> undo stack MUST be cleared cleanly!
    const restoredNote = document.querySelector('[data-node-kind="note"]') as HTMLElement;
    const restoredNoteId = restoredNote.getAttribute("data-node-id") ?? "";
    expect(restoredNoteId.length).toBeGreaterThan(0);
    fireEvent.click(
      restoredNote.querySelector('button[data-card-quick-delete="true"]') as HTMLButtonElement,
    );
    expect(document.querySelector(`[data-node-id="${restoredNoteId}"]`)).toBeNull();

    fireEvent.keyDown(window, { key: ",", metaKey: true });
    fireEvent.click(screen.getByRole("tab", { name: "数据" }));
    fireEvent.click(screen.getByRole("button", { name: "重置演示知识网络" }));
    fireEvent.click(screen.getByRole("button", { name: "确认重置演示数据" }));

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="D"]')).toBeTruthy();
    });
    fireEvent.keyDown(window, { key: "Escape" });

    // Pressing Cmd+Z after reset MUST NOT duplicate any pre-reset note card
    const notesBeforeUndo = document.querySelectorAll('[data-node-kind="note"]').length;
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(document.querySelectorAll('[data-node-kind="note"]').length).toBe(notesBeforeUndo);
  });

  it("[v0.3.1 R2 P1-1] SettingsModal requires authStatus.reachable && authStatus.authenticated for cloudProxyAvailable so unauthenticated local-trial users default to useProxy=false", () => {
    const baseProps: SettingsModalProps = {
      open: true,
      activeTab: "models",
      onSelectTab: vi.fn(),
      onClose: vi.fn(),
      mode: "atlas",
      activeWorkspace: null,
      workspaces: [],
      profiles: [],
      defaultProfileId: null,
      localSecretProfileIds: new Set(),
      statusNotice: null,
      enablePromptCache: true,
      onTogglePromptCache: vi.fn(),
      onSaveProfile: vi.fn(async () => ({ ok: true })),
      onDeleteProfile: vi.fn(async () => {}),
      onSetDefaultProfile: vi.fn(),
      onConnectOpenRouter: vi.fn(async () => ({ ok: true })),
      authStatus: {
        reachable: true,
        initialized: true,
        authenticated: false,
        hasEnvPassword: false,
        hasUsername: false,
        username: null,
        vaultSalt: null,
      },
      syncSnapshot: null,
      pendingOutboxCount: 0,
      apiBaseUrl: "https://worker.example.com",
      onChangeApiBaseUrl: vi.fn(() => ({ ok: true })),
      onReprobe: vi.fn(async () => ({
        reachable: true,
        initialized: true,
        authenticated: false,
        hasEnvPassword: false,
        hasUsername: false,
        username: null,
        vaultSalt: null,
      })),
      onSetUsername: vi.fn(async () => ({ ok: true })),
      onLogout: vi.fn(async () => {}),
      onChangePassword: vi.fn(async () => ({ ok: true })),
      defaultNewWorkspaceCardKind: "ai_branch",
      onChangeDefaultNewWorkspaceCardKind: vi.fn(),
      onUpdateWorkspace: vi.fn(),
      theme: "paper",
      onChangeTheme: vi.fn(),
      reducedMotion: false,
      motionPreference: "system",
      onChangeMotionPreference: vi.fn(),
      atlasFloatEnabled: true,
      onToggleAtlasFloat: vi.fn(),
      onExportCurrentWorkspace: vi.fn(),
      onExportAtlas: vi.fn(),
      onExportCurrentWorkspaceJson: vi.fn(),
      onExportAtlasJson: vi.fn(),
      onCreateBlankWorkspace: vi.fn(async () => {}),
      onResetDemoDataset: vi.fn(async () => {}),
    };

    // 1. Reachable Worker + configured apiBaseUrl, but NOT authenticated (local trial) -> useProxy defaults FALSE
    const { rerender } = render(<SettingsModal {...baseProps} />);
    const proxyCheckbox = screen.getByRole("checkbox", {
      name: /经由我的 Worker 代理解决 CORS/,
    }) as HTMLInputElement;
    expect(proxyCheckbox.checked).toBe(false);

    // 2. Reachable AND authenticated -> cloudProxyAvailable=true -> useProxy defaults TRUE
    rerender(
      <SettingsModal
        {...baseProps}
        authStatus={{
          ...baseProps.authStatus,
          reachable: true,
          authenticated: true,
        }}
      />,
    );
    expect(proxyCheckbox.checked).toBe(true);

    // 3. Unreachable even if stale authenticated flag -> cloudProxyAvailable=false -> useProxy defaults FALSE
    rerender(
      <SettingsModal
        {...baseProps}
        authStatus={{
          ...baseProps.authStatus,
          reachable: false,
          authenticated: true,
        }}
      />,
    );
    expect(proxyCheckbox.checked).toBe(false);
  });

  it("[v0.3.1 R2 P1-3] Atlas × button blocks Enter/Space bubbling into workspace entry and is excluded from tab order in dot-LOD mode", async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const flushRaf = (ts: number) => {
      const pending = rafQueue.splice(0, rafQueue.length);
      for (const cb of pending) {
        cb(ts);
      }
    };

    const storage = new MemoryStorage({ clientId: "atlas-kbd-and-dot-lod" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      expect(document.querySelector('[data-workspace-id="ws-hub-0"]')).toBeTruthy();
      expect(document.querySelector('[data-workspace-id="ws-hub-1"]')).toBeTruthy();
    });

    // 1. Focus ws-hub-0's top-right × button and dispatch Enter & Space -> MUST NOT enter workspace!
    const ws0Card = document.querySelector('[data-workspace-id="ws-hub-0"]') as HTMLElement;
    const ws0DeleteBtn = ws0Card.querySelector(
      'button[data-card-quick-delete="true"]',
    ) as HTMLButtonElement;
    expect(ws0DeleteBtn).toBeTruthy();

    ws0DeleteBtn.focus();
    fireEvent.keyDown(ws0DeleteBtn, { key: "Enter" });
    fireEvent.keyDown(ws0DeleteBtn, { key: " " });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    expect(document.querySelector('[data-workspace-id="ws-hub-0"]')).toBeTruthy();

    // Browser keyboard activation (keydown Enter + synthetic detail=0 click) deletes ONLY without entering workspace
    fireEvent.keyDown(ws0DeleteBtn, { key: "Enter" });
    fireEvent.click(ws0DeleteBtn, { detail: 0 });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    expect(document.querySelector('[data-workspace-id="ws-hub-0"]')).toBeNull();

    // 2. Zoom Atlas out below dot-LOD threshold (< 0.60) and step RAF -> × buttons removed from DOM/tab order!
    const atlasLayer = document.querySelector(".atlas-layer") as HTMLElement;
    expect(atlasLayer).toBeTruthy();
    for (let i = 0; i < 12; i += 1) {
      fireEvent.wheel(atlasLayer, { deltaY: 300, ctrlKey: true, clientX: 640, clientY: 400 });
    }
    act(() => {
      flushRaf(100);
      flushRaf(200);
    });

    await waitFor(() => {
      const ws1Card = document.querySelector('[data-workspace-id="ws-hub-1"]') as HTMLElement;
      expect(ws1Card.classList.contains("is-dot-mode")).toBe(true);
      expect(ws1Card.querySelector('button[data-card-quick-delete="true"]')).toBeNull();
    });

    // 3. Zoom back in above card threshold (> 0.68) -> × buttons return to tab order!
    for (let i = 0; i < 18; i += 1) {
      fireEvent.wheel(atlasLayer, { deltaY: -300, ctrlKey: true, clientX: 640, clientY: 400 });
    }
    act(() => {
      flushRaf(300);
      flushRaf(400);
    });

    await waitFor(() => {
      const ws1Card = document.querySelector('[data-workspace-id="ws-hub-1"]') as HTMLElement;
      expect(ws1Card.classList.contains("is-dot-mode")).toBe(false);
      expect(ws1Card.querySelector('button[data-card-quick-delete="true"]')).toBeTruthy();
    });
  });

  it("[v0.3.1 R2 P1-4] clicking × on a typed draft workspace (+ 新画布) with realistic pointerdown/mousedown/blur/click order discards cleanly with ZERO persisted workspaces or Outbox entries", async () => {
    const storage = new MemoryStorage({ clientId: "draft-ws-blur-discard" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(async () => {
      expect(
        document.querySelectorAll(".doc-card[data-workspace-id]").length,
      ).toBeGreaterThanOrEqual(2);
      expect((await storage.listEntities("workspaces")).length).toBeGreaterThanOrEqual(2);
    });

    const workspacesBefore = await storage.listEntities("workspaces");
    const outboxBefore = await storage.listOutbox();

    // 1. Open draft workspace via + 新画布 and type a non-empty title
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const draftInput = screen.getByRole("textbox", { name: "新画布名称" });
    fireEvent.change(draftInput, { target: { value: "不应被保存的草稿画布" } });

    const draftCard = document.querySelector(".doc-card.is-creating") as HTMLElement;
    expect(draftCard).toBeTruthy();
    const draftDeleteBtn = draftCard.querySelector(
      'button[data-card-quick-delete="true"]',
    ) as HTMLButtonElement;
    expect(draftDeleteBtn).toBeTruthy();

    // 2. Fire realistic browser sequence: pointerdown -> mousedown -> blur on editor -> click on ×
    const pointerDownEvt = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    draftDeleteBtn.dispatchEvent(pointerDownEvt);
    expect(pointerDownEvt.defaultPrevented).toBe(true);

    const mouseDownEvt = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    draftDeleteBtn.dispatchEvent(mouseDownEvt);
    expect(mouseDownEvt.defaultPrevented).toBe(true);

    // Even if a browser engine still fires blur on the editor before click, guard MUST skip commit!
    fireEvent.blur(draftInput);
    fireEvent.click(draftDeleteBtn);

    expect(document.querySelector(".doc-card.is-creating")).toBeNull();
    expect(screen.queryByRole("treeitem", { name: "不应被保存的草稿画布" })).toBeNull();

    // ZERO new workspaces persisted and ZERO new Outbox entries written
    const workspacesAfter = await storage.listEntities("workspaces");
    const outboxAfter = await storage.listOutbox();
    expect(workspacesAfter).toHaveLength(workspacesBefore.length);
    expect(workspacesAfter.some((w) => w.title === "不应被保存的草稿画布")).toBe(false);
    expect(outboxAfter).toHaveLength(outboxBefore.length);
  });

  it("[v0.3.1 R2 P2-3 & P2-4] stabilizes .doc-card ResizeObserver callbacks, ignores is-editing height, guards cross-workspace Cmd+Z selection, and resets overQuickDelete on pointercancel", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p23-p24" });
    const observeCalls: HTMLElement[] = [];
    const unobserveCalls: HTMLElement[] = [];
    let observerCallback: ResizeObserverCallback | null = null;
    const OriginalRO = globalThis.ResizeObserver;
    class TrackingResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb;
      }
      observe(target: Element) {
        observeCalls.push(target as HTMLElement);
      }
      unobserve(target: Element) {
        unobserveCalls.push(target as HTMLElement);
      }
      disconnect() {}
    }
    globalThis.ResizeObserver = TrackingResizeObserver as unknown as typeof ResizeObserver;

    try {
      render(<App storage={storage} fetchImpl={createOfflineFetch()} />);
      await waitFor(() => {
        expect(document.querySelector('[data-workspace-id="ws-hub-0"]')).toBeTruthy();
        expect(document.querySelector('[data-workspace-id="ws-hub-1"]')).toBeTruthy();
      });

      const ws0Card = document.querySelector('[data-workspace-id="ws-hub-0"]') as HTMLDivElement;
      const wsLeft = Number.parseFloat(ws0Card.style.left);
      const wsTop = Number.parseFloat(ws0Card.style.top);

      // 1. Re-renders MUST NOT churn ResizeObserver observe/unobserve on unchanged .doc-card elements
      const observeCountBefore = observeCalls.filter((el) => el === ws0Card).length;
      const unobserveCountBefore = unobserveCalls.filter((el) => el === ws0Card).length;
      expect(observeCountBefore).toBe(1);
      expect(unobserveCountBefore).toBe(0);

      fireEvent.focus(ws0Card);
      fireEvent.keyDown(window, { key: ",", metaKey: true });
      fireEvent.keyDown(window, { key: "Escape" });

      expect(observeCalls.filter((el) => el === ws0Card)).toHaveLength(observeCountBefore);
      expect(unobserveCalls.filter((el) => el === ws0Card)).toHaveLength(unobserveCountBefore);

      // 2. Editing-state .doc-card height (e.g., 240px) MUST NOT pollute browse-mode cached height (88px)
      Object.defineProperty(ws0Card, "offsetWidth", { configurable: true, value: 200 });
      Object.defineProperty(ws0Card, "offsetHeight", { configurable: true, value: 88 });
      act(() => {
        observerCallback?.(
          [{ target: ws0Card } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });

      // Enter summary edit mode -> card gets `.is-editing` and temporarily grows to 240px
      fireEvent.doubleClick(ws0Card, { clientX: 200, clientY: 200 });
      await waitFor(() => {
        expect(ws0Card.classList.contains("is-editing")).toBe(true);
      });
      Object.defineProperty(ws0Card, "offsetHeight", { configurable: true, value: 240 });
      act(() => {
        observerCallback?.(
          [{ target: ws0Card } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });

      // Exit edit mode (revert DOM height to 88px before blur so only cached height matters)
      const editInput = screen.getByRole("textbox", { name: "画布标题与简介" });
      Object.defineProperty(ws0Card, "offsetHeight", { configurable: true, value: 0 });
      fireEvent.keyDown(editInput, { key: "Escape" });
      await waitFor(() => {
        expect(ws0Card.classList.contains("is-editing")).toBe(false);
      });

      // Hover at 88px bottom -> still hits cached browse-mode 88px height (NOT polluted 240px!)
      const camX = (window.innerWidth || 1280) / 2;
      const camY = (window.innerHeight || 800) / 2;
      const nowSpy = vi.spyOn(performance, "now").mockReturnValue(2000);
      fireEvent.pointerMove(document, {
        clientX: camX + wsLeft + 100,
        clientY: camY + wsTop + 88,
        buttons: 0,
      });
      nowSpy.mockReturnValue(2100);
      fireEvent.pointerMove(document, {
        clientX: camX + wsLeft + 100,
        clientY: camY + wsTop + 88,
        buttons: 0,
      });
      expect(ws0Card.classList.contains("is-edge-hot")).toBe(true);

      // 3. Hovering × sets overQuickDelete; pointercancel MUST reset it so edge hover works again!
      const deleteBtn = ws0Card.querySelector(
        'button[data-card-quick-delete="true"]',
      ) as HTMLButtonElement;
      nowSpy.mockReturnValue(2200);
      fireEvent.pointerMove(deleteBtn, {
        clientX: camX + wsLeft + 198,
        clientY: camY + wsTop + 2,
        buttons: 0,
      });
      expect(ws0Card.classList.contains("is-edge-hot")).toBe(false);

      fireEvent.pointerCancel(document);

      nowSpy.mockReturnValue(2300);
      fireEvent.pointerMove(document, {
        clientX: camX + wsLeft + 100,
        clientY: camY + wsTop + 88,
        buttons: 0,
      });
      nowSpy.mockReturnValue(2400);
      fireEvent.pointerMove(document, {
        clientX: camX + wsLeft + 100,
        clientY: camY + wsTop + 88,
        buttons: 0,
      });
      expect(ws0Card.classList.contains("is-edge-hot")).toBe(true);
      nowSpy.mockRestore();
    } finally {
      globalThis.ResizeObserver = OriginalRO;
    }

    // 4. Cross-workspace Cmd+Z node undo MUST NOT hijack selectedNodeId in another active workspace
    cleanup();
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    let simNowMs = 10_000;
    const portalNowSpy = vi.spyOn(performance, "now").mockImplementation(() => simNowMs);
    const stepPortalFrames = (count = 50) => {
      for (let i = 0; i < count; i += 1) {
        simNowMs += 20;
        const pending = rafQueue.splice(0, rafQueue.length);
        for (const cb of pending) {
          cb(simNowMs);
        }
      }
    };

    try {
      const crossWsStorage = new MemoryStorage({ clientId: "cross-ws-undo-selection" });
      render(
        <App
          initialWorkspaceId="ws-hub-0"
          storage={crossWsStorage}
          fetchImpl={createOfflineFetch()}
        />,
      );

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="D"]')).toBeTruthy();
      });

      // Delete NoteCard D in ws-hub-0
      const noteD = document.querySelector('[data-node-id="D"]') as HTMLElement;
      fireEvent.click(
        noteD.querySelector('button[data-card-quick-delete="true"]') as HTMLButtonElement,
      );
      expect(document.querySelector('[data-node-id="D"]')).toBeNull();

      // Return to Atlas and step portal spring to completion, then enter ws-hub-1
      fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
      act(() => {
        stepPortalFrames(60);
      });
      await waitFor(() => {
        expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
        expect(document.querySelector('[data-workspace-id="ws-hub-1"]')).toBeTruthy();
      });

      const ws1Card = document.querySelector('[data-workspace-id="ws-hub-1"]') as HTMLElement;
      fireEvent.click(ws1Card, { detail: 0 });
      act(() => {
        stepPortalFrames(60);
      });
      await waitFor(() => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
        expect(document.querySelectorAll(".card[data-node-id]").length).toBeGreaterThan(0);
      });

      // Select a card inside ws-hub-1
      const ws1CardNode = document.querySelector(".card[data-node-id]") as HTMLElement;
      const ws1SelectedId = ws1CardNode.getAttribute("data-node-id");
      expect(ws1SelectedId).toBeTruthy();
      fireEvent.pointerDown(ws1CardNode, { button: 0, clientX: 200, clientY: 200 });
      fireEvent.pointerUp(window, { button: 0, clientX: 200, clientY: 200 });
      await waitFor(() => {
        expect(ws1CardNode.classList.contains("is-selected")).toBe(true);
      });

      // Press Cmd+Z -> restores ws-hub-0's deleted note in storage WITHOUT unselecting ws-hub-1's active card!
      fireEvent.keyDown(window, { key: "z", metaKey: true });
      await waitFor(async () => {
        const ws0Nodes = await crossWsStorage.listEntities("nodes", { workspaceId: "ws-hub-0" });
        expect(ws0Nodes.some((n) => n.kind === "note" && n.id !== "D")).toBe(true);
      });
      expect(ws1CardNode.classList.contains("is-selected")).toBe(true);
    } finally {
      portalNowSpy.mockRestore();
    }
  });
});
