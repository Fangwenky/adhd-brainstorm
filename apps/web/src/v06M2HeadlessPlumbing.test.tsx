// @vitest-environment jsdom
import {
  createCanvasEdge,
  createChatMessage,
  createNoteNode,
  createWorkspace,
  estimateNodeSize,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { chatMessageToSyncInput } from "./adapters/storage.js";
import {
  computeEdgeDisconnectButtonPos,
  computeEdgeLabelRect,
  estimateEdgeLabelTextWidth,
} from "./canvas/canvasRenderer.js";
import { SpatialApp } from "./components/SpatialApp.js";
import {
  canvasEdgeToSyncInput,
  canvasNodeToSyncInput,
  workspaceToSyncInput,
} from "./persistence/spatialPersistence.js";
import type { BrainstormController } from "./stream/brainstormController.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => new Response("Not Found", { status: 404 })) as unknown as typeof fetch;
}

describe("ADHD-Brainstorm v0.6-M2: SpatialApp headless BrainstormController wiring & workspace-delete chat_messages cascade", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("PR #27 P2-8: deleting a workspace cascade soft-deletes its chat_messages and enqueues sync tombstones without touching other workspaces", async () => {
    const storage = new MemoryStorage();
    const now = Date.now();

    const wsTarget = createWorkspace({
      id: "ws-del-target",
      title: "Delete Me WS",
      summary: "Workspace with brainstorm chat",
      x: 120,
      y: 120,
      createdAt: now,
      updatedAt: now,
    });
    const wsKeep = createWorkspace({
      id: "ws-keep",
      title: "Keep Me WS",
      summary: "Surviving workspace",
      x: 520,
      y: 120,
      createdAt: now,
      updatedAt: now,
    });
    const nodeInTarget = createNoteNode({
      id: "node-in-del",
      workspaceId: wsTarget.id,
      title: "Card inside target",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const chatMsg1 = createChatMessage({
      id: "chat-del-1",
      workspaceId: wsTarget.id,
      role: "user",
      content: "帮我拆解目标",
      createdAt: now,
      updatedAt: now,
    });
    const chatMsg2 = createChatMessage({
      id: "chat-del-2",
      workspaceId: wsTarget.id,
      role: "assistant",
      content: "已生成 4 个核心节点。",
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    const chatKeep = createChatMessage({
      id: "chat-keep-1",
      workspaceId: wsKeep.id,
      role: "user",
      content: "保留这条对话",
      createdAt: now,
      updatedAt: now,
    });

    await storage.putEntity("workspaces", workspaceToSyncInput(wsTarget), { skipOutbox: true });
    await storage.putEntity("workspaces", workspaceToSyncInput(wsKeep), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(nodeInTarget), { skipOutbox: true });
    await storage.saveChatMessage(chatMessageToSyncInput(chatMsg1), { skipOutbox: true });
    await storage.saveChatMessage(chatMessageToSyncInput(chatMsg2), { skipOutbox: true });
    await storage.saveChatMessage(chatMessageToSyncInput(chatKeep), { skipOutbox: true });

    const { container } = render(<SpatialApp storage={storage} fetchImpl={createOfflineFetch()} />);

    // Wait for initial hydration of the target Atlas workspace doc card
    await waitFor(
      () => {
        const targetDoc = container.querySelector('[data-workspace-id="ws-del-target"]');
        expect(targetDoc).not.toBeNull();
      },
      { timeout: 5000 },
    );

    // Trigger workspace quick-delete button on the Atlas doc card
    const targetDoc = container.querySelector('[data-workspace-id="ws-del-target"]');
    const quickDeleteBtn = targetDoc?.querySelector('[data-quick-delete-id="ws-del-target"]');
    expect(quickDeleteBtn).not.toBeNull();
    if (!quickDeleteBtn) {
      throw new Error("Expected quick-delete button on workspace card");
    }

    fireEvent.click(quickDeleteBtn);

    // Verify workspace + its chat_messages are soft-deleted locally AND enqueued in Sync Outbox as tombstones!
    await waitFor(
      async () => {
        const activeTargetChats = await storage.listChatMessages(wsTarget.id);
        expect(activeTargetChats).toHaveLength(0);
      },
      { timeout: 5000 },
    );

    const allTargetChats = await storage.listChatMessages(wsTarget.id, { includeDeleted: true });
    expect(allTargetChats).toHaveLength(2);
    for (const rec of allTargetChats) {
      expect(rec.deleted_at).not.toBeNull();
    }

    // Surviving workspace's chat_messages remain 100% untouched
    const survivingChats = await storage.listChatMessages(wsKeep.id);
    expect(survivingChats).toHaveLength(1);
    expect(survivingChats[0]?.id).toBe("chat-keep-1");
    expect(survivingChats[0]?.deleted_at).toBeNull();

    // Sync Outbox contains tombstones for both deleted chat messages
    const outbox = await storage.listOutbox(100);
    const chatOutboxEntries = outbox.filter((e) => e.entity === "chat_messages");
    expect(chatOutboxEntries.map((e) => e.id).sort()).toEqual(["chat-del-1", "chat-del-2"]);
    for (const entry of chatOutboxEntries) {
      expect(entry.deletedAt).not.toBeNull();
      expect(entry.record.deleted_at).not.toBeNull();
    }
  });

  it("mounts headless BrainstormController, executes Demo turn cleanly, and reverses it atomically on global ⌘Z", async () => {
    const storage = new MemoryStorage();
    const now = Date.now();
    const ws = createWorkspace({
      id: "ws-bs-headless",
      title: "Brainstorm Headless WS",
      summary: "Empty workspace for headless M2 wiring",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });

    const controllerBox: { current: BrainstormController | null } = { current: null };
    const { container, unmount } = render(
      <SpatialApp
        initialWorkspaceId={ws.id}
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(ctrl) => {
          controllerBox.current = ctrl;
        }}
      />,
    );

    await waitFor(
      () => {
        expect(controllerBox.current).not.toBeNull();
      },
      { timeout: 5000 },
    );

    // Execute a real zero-key Demo Brainstorm turn through the mounted controller
    const controller = controllerBox.current;
    if (!controller) {
      throw new Error("Expected BrainstormController to be mounted");
    }

    await act(async () => {
      const res = await controller.startTurn({
        workspaceId: ws.id,
        userMessage: "实时同步引擎演进",
      }).done;
      expect(res.status).toBe("completed");
      expect(res.summary.createdNodes).toBe(10);
    });

    // All 10 created cards (v0.8 4-level pure-title tree) should now be persisted in storage & rendered on canvas
    await waitFor(
      async () => {
        const storedNodes = await storage.listEntities("nodes", { workspaceId: ws.id });
        expect(storedNodes).toHaveLength(10);
        const renderedCards = container.querySelectorAll("[data-node-id]");
        expect(renderedCards.length).toBe(10);
      },
      { timeout: 5000 },
    );

    // Global ⌘Z (outside any editable input) atomically undoes the Brainstorm turn!
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });

    await waitFor(
      async () => {
        const storedNodes = await storage.listEntities("nodes", { workspaceId: ws.id });
        expect(storedNodes).toHaveLength(0);
        const renderedCards = container.querySelectorAll("[data-node-id]");
        expect(renderedCards.length).toBe(0);
      },
      { timeout: 5000 },
    );

    // Cleanup on unmount disposes controller cleanly
    unmount();
    expect(controllerBox.current).toBeNull();
  });

  it("[R2 P1-6] supports global ⇧⌘Z redo, ignores ⇧⌘Z in editable input, keeps brainstorm_turn on ⌘Z during active stream, skips stale brainstorm_turn entries, and propagates bidirectional UUID remapping", async () => {
    const storage = new MemoryStorage();
    const now = Date.now();
    const ws = createWorkspace({
      id: "ws-r2-p16",
      title: "P1-6 Synergy WS",
      summary: "Workspace for undo/redo synergy",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const seedNode = createNoteNode({
      id: "node-seed-p16",
      workspaceId: ws.id,
      title: "Seed Card",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(seedNode), { skipOutbox: true });

    const controllerBox: { current: BrainstormController | null } = { current: null };
    const { container } = render(
      <SpatialApp
        initialWorkspaceId={ws.id}
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(ctrl) => {
          controllerBox.current = ctrl;
        }}
      />,
    );

    await waitFor(
      () => {
        expect(controllerBox.current).not.toBeNull();
        expect(container.querySelector('[data-node-id="node-seed-p16"]')).not.toBeNull();
      },
      { timeout: 5000 },
    );
    const controller = controllerBox.current;
    if (!controller) throw new Error("Expected BrainstormController");

    // 1. Run Demo turn -> creates cards -> ⌘Z undoes -> ⇧⌘Z inside input is ignored -> global ⇧⌘Z redoes!
    await act(async () => {
      await controller.startTurn({ workspaceId: ws.id, userMessage: "细化结构" }).done;
    });

    await waitFor(
      () => {
        expect(container.querySelectorAll("[data-node-id]").length).toBeGreaterThan(1);
      },
      { timeout: 5000 },
    );
    const countAfterTurn = container.querySelectorAll("[data-node-id]").length;

    // Undo via ⌘Z
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });
    await waitFor(
      () => {
        expect(container.querySelectorAll("[data-node-id]").length).toBe(1);
        expect(controller.canRedo(ws.id)).toBe(true);
      },
      { timeout: 5000 },
    );

    // ⇧⌘Z while focused inside an <input> must NOT trigger canvas redo
    const inputEl = document.createElement("input");
    document.body.appendChild(inputEl);
    inputEl.focus();
    await act(async () => {
      fireEvent.keyDown(inputEl, { key: "z", metaKey: true, shiftKey: true });
    });
    expect(controller.canRedo(ws.id)).toBe(true);
    expect(container.querySelectorAll("[data-node-id]").length).toBe(1);
    inputEl.blur();
    document.body.removeChild(inputEl);

    // Global ⇧⌘Z redoes the Brainstorm turn!
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true, shiftKey: true });
    });
    await waitFor(
      () => {
        expect(container.querySelectorAll("[data-node-id]").length).toBe(countAfterTurn);
        expect(controller.canUndo(ws.id)).toBe(true);
      },
      { timeout: 5000 },
    );

    // 2. Manual card delete + undo allocates fresh UUID AND remaps BrainstormController's undo stack!
    const seedQuickDelete = container.querySelector('[data-quick-delete-id="node-seed-p16"]');
    expect(seedQuickDelete).not.toBeNull();
    if (!seedQuickDelete) throw new Error("Expected quick delete button on seed card");
    fireEvent.click(seedQuickDelete);

    await waitFor(
      () => {
        expect(container.querySelector('[data-node-id="node-seed-p16"]')).toBeNull();
      },
      { timeout: 5000 },
    );

    // Undo manual card deletion -> allocates fresh UUID for seed card and remaps Brainstorm stack
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });
    await waitFor(
      () => {
        expect(container.querySelectorAll("[data-node-id]").length).toBe(countAfterTurn);
      },
      { timeout: 5000 },
    );
    const undoEntryAfterManualRestore = controller.getUndoStack(ws.id)[0];
    expect(undoEntryAfterManualRestore).toBeDefined();
    // Old tombstoned ID 'node-seed-p16' should have been remapped away in BrainstormController's stack!
    expect(Object.hasOwn(undoEntryAfterManualRestore?.previousNodes ?? {}, "node-seed-p16")).toBe(
      false,
    );

    // 3. Stale brainstorm_turn fallback: manually delete a card, then push another turn, then clear Brainstorm history
    // so the top brainstorm_turn entry is stale -> pressing ⌘Z must skip the stale entry and undo the manual delete!
    const currentCardEl = container.querySelector<HTMLElement>("[data-node-id]");
    const cardIdToDelete = currentCardEl?.dataset.nodeId ?? "";
    expect(cardIdToDelete).toBeTruthy();
    const delBtn = container.querySelector(`[data-quick-delete-id="${cardIdToDelete}"]`);
    expect(delBtn).not.toBeNull();
    if (!delBtn) throw new Error("Expected quick delete button");
    fireEvent.click(delBtn);
    await waitFor(
      () => {
        expect(container.querySelector(`[data-node-id="${cardIdToDelete}"]`)).toBeNull();
      },
      { timeout: 5000 },
    );
    const countAfterDelete = container.querySelectorAll("[data-node-id]").length;

    // Run a Brainstorm turn (pushes brainstorm_turn on top of SpatialApp undoStack), then clear Brainstorm history
    await act(async () => {
      await controller.startTurn({ workspaceId: ws.id, userMessage: "再扩展一下" }).done;
    });
    const countAfterSecondTurn = container.querySelectorAll("[data-node-id]").length;
    expect(countAfterSecondTurn).toBeGreaterThan(countAfterDelete);
    controller.clearWorkspaceHistory(ws.id);

    // Pressing ⌘Z encounters stale brainstorm_turn, continues past it, and restores the manually deleted card!
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });
    await waitFor(
      () => {
        expect(container.querySelectorAll("[data-node-id]").length).toBe(countAfterSecondTurn + 1);
      },
      { timeout: 5000 },
    );
  });

  it("[R2 P1-7] undoing workspace deletion losslessly restores chat_messages with fresh UUIDs, new workspaceId, and remapped referencedNodeIds", async () => {
    const storage = new MemoryStorage();
    const now = Date.now();
    const ws = createWorkspace({
      id: "ws-restore-chat",
      title: "Restore Chat WS",
      summary: "Workspace with chat history",
      x: 100,
      y: 100,
      createdAt: now,
      updatedAt: now,
    });
    const nodeA = createNoteNode({
      id: "node-ref-old",
      workspaceId: ws.id,
      title: "Referenced Card",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const msg1 = createChatMessage({
      id: "chat-old-1",
      workspaceId: ws.id,
      role: "user",
      content: "结合 @Referenced Card 展开",
      referencedNodeIds: ["node-ref-old"],
      createdAt: now,
      updatedAt: now,
    });
    const msg2 = createChatMessage({
      id: "chat-old-2",
      workspaceId: ws.id,
      role: "assistant",
      content: "已补充方案细节。",
      referencedNodeIds: ["node-ref-old"],
      appliedSummaryJson: JSON.stringify({ createdNodes: 1 }),
      model: "demo-brainstorm-v06",
      createdAt: now + 1,
      updatedAt: now + 1,
    });

    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(nodeA), { skipOutbox: true });
    await storage.saveChatMessage(chatMessageToSyncInput(msg1), { skipOutbox: true });
    await storage.saveChatMessage(chatMessageToSyncInput(msg2), { skipOutbox: true });

    const { container } = render(<SpatialApp storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(
      () => {
        expect(container.querySelector('[data-workspace-id="ws-restore-chat"]')).not.toBeNull();
      },
      { timeout: 5000 },
    );

    // Delete the workspace
    const delBtn = container.querySelector('[data-quick-delete-id="ws-restore-chat"]');
    expect(delBtn).not.toBeNull();
    if (!delBtn) throw new Error("Expected delete button");
    fireEvent.click(delBtn);

    await waitFor(
      async () => {
        expect(await storage.listChatMessages("ws-restore-chat")).toHaveLength(0);
      },
      { timeout: 5000 },
    );

    // Press global ⌘Z to undo workspace deletion
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });

    await waitFor(
      async () => {
        const workspaces = await storage.listEntities("workspaces");
        expect(workspaces).toHaveLength(1);
        const restoredWsId = workspaces[0]?.id ?? "";
        expect(restoredWsId).not.toBe("ws-restore-chat");
        const restoredChats = await storage.listChatMessages(restoredWsId);
        expect(restoredChats).toHaveLength(2);
      },
      { timeout: 5000 },
    );

    const restoredWs = (await storage.listEntities("workspaces"))[0];
    expect(restoredWs).toBeDefined();
    const restoredWsId = restoredWs?.id ?? "";
    const restoredNodes = await storage.listEntities("nodes", { workspaceId: restoredWsId });
    expect(restoredNodes).toHaveLength(1);
    const newNodeId = restoredNodes[0]?.id ?? "";
    expect(newNodeId).not.toBe("node-ref-old");

    const restoredChats = await storage.listChatMessages(restoredWsId);
    expect(restoredChats).toHaveLength(2);
    for (const chat of restoredChats) {
      // Fresh UUIDs (never resurrecting tombstoned IDs!)
      expect(chat.id).not.toBe("chat-old-1");
      expect(chat.id).not.toBe("chat-old-2");
      expect(chat.workspace_id).toBe(restoredWsId);
      expect(JSON.parse(chat.referenced_node_ids_json ?? "[]")).toEqual([newNodeId]);
    }

    // Restored chat messages are also enqueued into Sync Outbox!
    const outbox = await storage.listOutbox(100);
    const restoredChatOutbox = outbox.filter(
      (entry) =>
        entry.entity === "chat_messages" &&
        entry.deletedAt === null &&
        "workspace_id" in entry.record &&
        entry.record.workspace_id === restoredWsId,
    );
    expect(restoredChatOutbox).toHaveLength(2);
  });

  it("[R2 P0-3 & P1-4] deleting workspace mid-stream aborts & discards cleanly with zero orphan writes, and active-stream ⌘Z does not pop previous brainstorm_turn", async () => {
    const storage = new MemoryStorage();
    const now = Date.now();
    const ws = createWorkspace({
      id: "ws-active-stream",
      title: "Active Stream WS",
      summary: "Workspace with active brainstorm stream",
      x: 100,
      y: 100,
      createdAt: now,
      updatedAt: now,
    });
    const nodeA = createNoteNode({
      id: "node-a-stream",
      workspaceId: ws.id,
      title: "Base Card",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const nodeB = createNoteNode({
      id: "node-b-stream",
      workspaceId: ws.id,
      title: "Peer Card",
      x: 400,
      y: 0,
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    const edgeInitial = createCanvasEdge({
      id: "edge-init",
      workspaceId: ws.id,
      sourceNodeId: nodeA.id,
      targetNodeId: nodeB.id,
      kind: "cross_link",
      createdAt: now,
      updatedAt: now,
    });
    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(nodeA), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(nodeB), { skipOutbox: true });
    await storage.putEntity("edges", canvasEdgeToSyncInput(edgeInitial), { skipOutbox: true });

    const controllerBox: { current: BrainstormController | null } = { current: null };
    const { container } = render(
      <SpatialApp
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(ctrl) => {
          controllerBox.current = ctrl;
        }}
      />,
    );

    await waitFor(
      () => {
        expect(controllerBox.current).not.toBeNull();
        expect(container.querySelector('[data-workspace-id="ws-active-stream"]')).not.toBeNull();
      },
      { timeout: 5000 },
    );
    const controller = controllerBox.current;
    if (!controller) throw new Error("Expected BrainstormController");

    // 1. Complete Turn 1 so undoStack has a brainstorm_turn entry
    await act(async () => {
      await controller.startTurn({ workspaceId: ws.id, userMessage: "第一轮" }).done;
    });
    expect(controller.canUndo(ws.id)).toBe(true);

    // 2. Start a paused custom turn on ws-active-stream (via slow profile adapter? Use demoAdapter with delay or spy)
    // Inject a slow profile & mock adapter isn't needed: start a turn via storage's listChatMessages pause!
    let resumeHistory!: () => void;
    let enteredHistory!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      enteredHistory = resolve;
    });
    const resumePromise = new Promise<void>((resolve) => {
      resumeHistory = resolve;
    });
    const origListChat = storage.listChatMessages.bind(storage);
    let pauseNext = true;
    storage.listChatMessages = async (wsId, opts) => {
      if (pauseNext && wsId === ws.id) {
        pauseNext = false;
        enteredHistory();
        await resumePromise;
      }
      return origListChat(wsId, opts);
    };

    const activeHandle = controller.startTurn({
      workspaceId: ws.id,
      userMessage: "第二轮进行中",
    });
    await enteredPromise;
    expect(controller.isStreaming(ws.id)).toBe(true);

    // P1-6: Pressing ⌘Z while stream is active MUST NOT pop the Turn 1 brainstorm_turn entry!
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });
    expect(controller.canUndo(ws.id)).toBe(true);

    // P0-3: Deleting workspace mid-stream aborts & discards cleanly with zero orphan writes!
    const delBtn = container.querySelector('[data-quick-delete-id="ws-active-stream"]');
    expect(delBtn).not.toBeNull();
    if (!delBtn) throw new Error("Expected delete button");
    fireEvent.click(delBtn);
    resumeHistory();
    await activeHandle.done;

    await waitFor(
      async () => {
        expect(await storage.listEntities("workspaces")).toHaveLength(0);
        expect(await storage.listEntities("nodes", { workspaceId: ws.id })).toHaveLength(0);
        expect(await storage.listChatMessages(ws.id)).toHaveLength(0);
      },
      { timeout: 5000 },
    );
    expect(controller.isStreaming(ws.id)).toBe(false);
    expect(controller.canUndo(ws.id)).toBe(false);
  });

  it("[R2 P1-4] shields in-flight streaming created nodes/edges during mid-stream hydration and flushes deferred remote pulls on terminal event", async () => {
    const storage = new MemoryStorage();
    const now = Date.now();
    const ws = createWorkspace({
      id: "ws-p14-sync",
      title: "P1-4 Sync WS",
      summary: "Workspace for deferred hydration",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const baseNode = createNoteNode({
      id: "node-p14-base",
      workspaceId: ws.id,
      title: "Base Node",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const remoteNode = createNoteNode({
      id: "node-p14-remote",
      workspaceId: ws.id,
      title: "Remote Pulled Card",
      x: 50,
      y: 220,
      createdAt: now + 50,
      updatedAt: now + 50,
    });
    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(baseNode), { skipOutbox: true });

    let deliverRemotePull = false;
    let pullServed = false;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/auth/status")) {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            hasEnvPassword: false,
            hasUsername: true,
            username: "owner",
            vaultSalt: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/snapshot")) {
        return new Response(
          JSON.stringify({
            headSeq: 1,
            changes: {
              workspaces: [workspaceToSyncInput(ws)],
              workspace_links: [],
              nodes: [canvasNodeToSyncInput(baseNode)],
              edges: [],
              provider_profiles: [],
              user_settings: [],
              chat_messages: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/pull")) {
        if (deliverRemotePull && !pullServed) {
          pullServed = true;
          return new Response(
            JSON.stringify({
              headSeq: 2,
              nextCursor: 2,
              hasMore: false,
              changes: {
                workspaces: [],
                workspace_links: [],
                nodes: [canvasNodeToSyncInput(remoteNode)],
                edges: [],
                provider_profiles: [],
                user_settings: [],
                chat_messages: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const cur = pullServed ? 2 : 1;
        return new Response(
          JSON.stringify({
            headSeq: cur,
            nextCursor: cur,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
              user_settings: [],
              chat_messages: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/push")) {
        const parsedBody =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as { readonly ops?: readonly { readonly opId: string }[] })
            : {};
        const seq = pullServed ? 3 : 2;
        const accepted = (parsedBody.ops ?? []).map((op) => ({ opId: op.opId, seq }));
        return new Response(JSON.stringify({ serverSeq: seq, accepted, conflicts: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const controllerBox: { current: BrainstormController | null } = { current: null };
    const { container } = render(
      <SpatialApp
        initialWorkspaceId={ws.id}
        storage={storage}
        syncConfig={{ pollIntervalMs: 40, debounceMs: 40 }}
        fetchImpl={mockFetch}
        onBrainstormControllerReady={(ctrl) => {
          controllerBox.current = ctrl;
        }}
      />,
    );

    await waitFor(
      () => {
        expect(controllerBox.current).not.toBeNull();
        expect(container.querySelector('[data-node-id="node-p14-base"]')).not.toBeNull();
      },
      { timeout: 5000 },
    );
    const controller = controllerBox.current;
    if (!controller) throw new Error("Expected BrainstormController");

    // Pause right before terminal node writes so streaming ops have already created in-memory
    // nodes & edges protected by getProtectedSyncIds()!
    let releaseFlush!: () => void;
    let reachedFlush!: () => void;
    const reachedFlushPromise = new Promise<void>((resolve) => {
      reachedFlush = resolve;
    });
    const releaseFlushPromise = new Promise<void>((resolve) => {
      releaseFlush = resolve;
    });
    const origPutEntity = storage.putEntity.bind(storage);
    let pauseFirstNodeWrite = true;
    storage.putEntity = async (entity, rec, opts) => {
      if (
        pauseFirstNodeWrite &&
        entity === "nodes" &&
        rec.id !== remoteNode.id &&
        rec.id !== baseNode.id
      ) {
        pauseFirstNodeWrite = false;
        reachedFlush();
        await releaseFlushPromise;
      }
      return origPutEntity(entity, rec, opts);
    };

    const turnHandle = controller.startTurn({
      workspaceId: ws.id,
      userMessage: "请细化结构",
    });

    await reachedFlushPromise;

    const streamingProtected = controller.getProtectedSyncIds(ws.id);
    expect(streamingProtected.size).toBeGreaterThan(2);
    await waitFor(
      () => {
        expect(container.querySelectorAll("[data-node-id]").length).toBeGreaterThan(1);
      },
      { timeout: 5000 },
    );
    const midStreamCreatedCount = container.querySelectorAll("[data-node-id]").length;

    // Deliver remote sync pull WHILE Brainstorm turn is active -> saved in IDB, hydration DEFERRED
    // because getProtectedSyncIds() keeps busy locks active, and streaming cards stay 100% intact!
    deliverRemotePull = true;
    await waitFor(
      async () => {
        expect(pullServed).toBe(true);
        expect(await storage.getEntity("nodes", remoteNode.id)).not.toBeNull();
      },
      { timeout: 5000 },
    );
    expect(container.querySelectorAll("[data-node-id]").length).toBe(midStreamCreatedCount);
    expect(container.querySelector('[data-node-id="node-p14-remote"]')).toBeNull();

    // Finish the Brainstorm turn -> terminal event MUST automatically invoke flushDeferredHydration()!
    releaseFlush();
    await act(async () => {
      await turnHandle.done;
    });

    // Deferred remote card MUST immediately reconcile onto canvas alongside all Brainstorm cards!
    await waitFor(
      () => {
        expect(container.querySelector('[data-node-id="node-p14-remote"]')).not.toBeNull();
        expect(container.querySelectorAll("[data-node-id]").length).toBe(midStreamCreatedCount + 1);
      },
      { timeout: 5000 },
    );
  });

  it("[R3 P1-2 & P2-2] unifies offset buttonPos across hover/select/hit-test/render so clicking label pill at mid never deletes edge while clicking offset × (desktop & 32px touch) disconnects cleanly", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const flushRaf = (timeMs: number) => {
      const batch = rafCallbacks.splice(0, rafCallbacks.length);
      for (const cb of batch) {
        cb(timeMs);
      }
    };

    const dispatchPointer = (
      target: EventTarget,
      type: "pointerdown" | "pointermove" | "pointerup",
      opts: {
        readonly pointerType: "mouse" | "touch";
        readonly clientX: number;
        readonly clientY: number;
        readonly pointerId?: number;
        readonly button?: number;
        readonly buttons?: number;
        readonly isPrimary?: boolean;
      },
    ) => {
      const evt = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
      Object.defineProperties(evt, {
        pointerType: { value: opts.pointerType, configurable: true },
        pointerId: { value: opts.pointerId ?? 1, configurable: true },
        clientX: { value: opts.clientX, configurable: true },
        clientY: { value: opts.clientY, configurable: true },
        isPrimary: { value: opts.isPrimary ?? true, configurable: true },
        button: { value: opts.button ?? 0, configurable: true },
        buttons: {
          value: opts.buttons ?? (type === "pointerup" ? 0 : type === "pointerdown" ? 1 : 0),
          configurable: true,
        },
      });
      target.dispatchEvent(evt);
    };

    const storage = new MemoryStorage();
    const now = Date.now();
    const ws = createWorkspace({
      id: "ws-r3-edge-label",
      title: "Edge Label Disconnect WS",
      summary: "Verify offset disconnect button hit/hover/render parity",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const nodeA = createNoteNode({
      id: "node-lbl-a",
      workspaceId: ws.id,
      title: "Card A",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const nodeB = createNoteNode({
      id: "node-lbl-b",
      workspaceId: ws.id,
      title: "Card B",
      x: 560,
      y: 0,
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    const labeledEdge = createCanvasEdge({
      id: "edge-dep-label",
      workspaceId: ws.id,
      sourceNodeId: nodeA.id,
      targetNodeId: nodeB.id,
      kind: "cross_link",
      label: "依赖",
      createdAt: now + 2,
      updatedAt: now + 2,
    });

    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(nodeA), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(nodeB), { skipOutbox: true });
    await storage.putEntity("edges", canvasEdgeToSyncInput(labeledEdge), { skipOutbox: true });

    const { container } = render(
      <SpatialApp initialWorkspaceId={ws.id} storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(
      () => {
        expect(container.querySelector('[data-node-id="node-lbl-a"]')).not.toBeNull();
        expect(container.querySelector('[data-node-id="node-lbl-b"]')).not.toBeNull();
      },
      { timeout: 5000 },
    );

    // Step RAF so camera transform & routedWsEdgesRef are populated with edge-dep-label
    const wsLayer = container.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const worldEl = wsLayer.querySelector<HTMLElement>(".world-container") as HTMLElement;
    const disconnectBtn = container.querySelector<HTMLButtonElement>(
      "[data-edge-disconnect-btn]",
    ) as HTMLButtonElement;
    expect(wsLayer).not.toBeNull();
    expect(worldEl).not.toBeNull();
    expect(disconnectBtn).not.toBeNull();

    act(() => {
      flushRaf(100);
      flushRaf(120);
    });

    // Compute exact screen midpoint of the horizontal A -> B edge from the live camera transform
    const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(
      worldEl.style.transform,
    );
    expect(match).not.toBeNull();
    const camX = Number(match?.[1] ?? 0);
    const camY = Number(match?.[2] ?? 0);
    const camZ = Number(match?.[3] ?? 1);

    const nodeASize = estimateNodeSize(nodeA);
    const midX = ((nodeA.x + nodeASize.width + nodeB.x) / 2) * camZ + camX;
    const midY = (nodeA.y + nodeASize.height / 2) * camZ + camY;
    const expectedDesktopBtn = computeEdgeDisconnectButtonPos(midX, midY, "依赖");
    const expectedTouchBtn = computeEdgeDisconnectButtonPos(midX, midY, "依赖", {
      buttonRadiusPx: 16,
    });
    const labelPill = computeEdgeLabelRect(midX, midY, estimateEdgeLabelTextWidth("依赖"));
    // P2-2: Verify 32px touch circle (radius 16px) clears the top edge of the "依赖" label pill strictly
    expect(expectedTouchBtn.y + 16).toBeLessThan(labelPill.y);
    expect(expectedTouchBtn.y).toBeLessThan(expectedDesktopBtn.y);

    // 1. Desktop hover onto the edge curve -> × button renders at offset expectedDesktopBtn (NOT at mid)
    act(() => {
      dispatchPointer(document, "pointermove", {
        pointerType: "mouse",
        clientX: midX,
        clientY: midY,
        buttons: 0,
      });
      flushRaf(150);
    });
    expect(disconnectBtn.style.display).toBe("block");
    expect(disconnectBtn.classList.contains("is-touch-mode")).toBe(false);
    expect(Number.parseFloat(disconnectBtn.style.left)).toBeCloseTo(expectedDesktopBtn.x, 1);
    expect(Number.parseFloat(disconnectBtn.style.top)).toBeCloseTo(expectedDesktopBtn.y, 1);

    // 2. P1-2: Clicking directly on the "依赖" label pill at `mid` MUST NOT disconnect the edge!
    act(() => {
      dispatchPointer(wsLayer, "pointerdown", {
        pointerType: "mouse",
        clientX: midX,
        clientY: midY,
        button: 0,
        buttons: 1,
      });
      dispatchPointer(wsLayer, "pointerup", {
        pointerType: "mouse",
        clientX: midX,
        clientY: midY,
        button: 0,
        buttons: 0,
      });
    });
    expect((await storage.getEntity("edges", labeledEdge.id))?.deleted_at).toBeNull();
    expect(container.querySelector("[data-edge-undo-pill]")).toBeNull();

    // 3. Moving pointer onto offset `buttonPos` keeps × visible and hovered (never hijacked)
    act(() => {
      dispatchPointer(document, "pointermove", {
        pointerType: "mouse",
        clientX: expectedDesktopBtn.x,
        clientY: expectedDesktopBtn.y,
        buttons: 0,
      });
      flushRaf(220);
    });
    expect(disconnectBtn.style.display).toBe("block");
    expect(disconnectBtn.classList.contains("is-hovered")).toBe(true);

    // 4. P1-2: Clicking at offset `buttonPos` via Priority 1b DOES disconnect the edge!
    act(() => {
      dispatchPointer(wsLayer, "pointerdown", {
        pointerType: "mouse",
        clientX: expectedDesktopBtn.x,
        clientY: expectedDesktopBtn.y,
        button: 0,
        buttons: 1,
      });
      dispatchPointer(wsLayer, "pointerup", {
        pointerType: "mouse",
        clientX: expectedDesktopBtn.x,
        clientY: expectedDesktopBtn.y,
        button: 0,
        buttons: 0,
      });
    });
    await waitFor(
      async () => {
        expect((await storage.getEntity("edges", labeledEdge.id))?.deleted_at).not.toBeNull();
      },
      { timeout: 5000 },
    );
    expect(container.querySelector("[data-edge-undo-pill]")).not.toBeNull();

    // 5. Restore edge via ⌘Z so we can verify P2-2 touch-mode offset rendering & touch tap disconnect!
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });
    let restoredEdgeId = "";
    await waitFor(
      async () => {
        const activeEdges = await storage.listEntities("edges", { workspaceId: ws.id });
        expect(activeEdges).toHaveLength(1);
        restoredEdgeId = activeEdges[0]?.id ?? "";
        expect(restoredEdgeId).toBeTruthy();
        expect(activeEdges[0]?.label).toBe("依赖");
      },
      { timeout: 5000 },
    );

    // Re-route edges after restore
    act(() => {
      flushRaf(400);
    });

    // 6. P2-2: Touch-tap the labeled edge curve -> × button enters touch mode positioned with buttonRadiusPx: 16!
    act(() => {
      dispatchPointer(wsLayer, "pointerdown", {
        pointerType: "touch",
        pointerId: 301,
        clientX: midX,
        clientY: midY,
      });
      dispatchPointer(wsLayer, "pointerup", {
        pointerType: "touch",
        pointerId: 301,
        clientX: midX,
        clientY: midY,
      });
    });
    expect(disconnectBtn.style.display).toBe("block");
    expect(disconnectBtn.classList.contains("is-touch-mode")).toBe(true);
    expect(Number.parseFloat(disconnectBtn.style.left)).toBeCloseTo(expectedTouchBtn.x, 1);
    expect(Number.parseFloat(disconnectBtn.style.top)).toBeCloseTo(expectedTouchBtn.y, 1);

    // Subsequent RAF tick MUST preserve the exact touch-mode buttonRadiusPx: 16 offset!
    act(() => {
      flushRaf(450);
    });
    expect(Number.parseFloat(disconnectBtn.style.top)).toBeCloseTo(expectedTouchBtn.y, 1);

    // 7. Touch-tapping the label pill at `mid` MUST NOT disconnect the edge!
    act(() => {
      dispatchPointer(wsLayer, "pointerdown", {
        pointerType: "touch",
        pointerId: 302,
        clientX: midX,
        clientY: midY,
      });
      dispatchPointer(wsLayer, "pointerup", {
        pointerType: "touch",
        pointerId: 302,
        clientX: midX,
        clientY: midY,
      });
    });
    expect((await storage.getEntity("edges", restoredEdgeId))?.deleted_at).toBeNull();

    // 8. Touch-tapping the offset 32px touch × button position DOES disconnect the edge!
    act(() => {
      dispatchPointer(wsLayer, "pointerdown", {
        pointerType: "touch",
        pointerId: 303,
        clientX: expectedTouchBtn.x,
        clientY: expectedTouchBtn.y,
      });
      dispatchPointer(wsLayer, "pointerup", {
        pointerType: "touch",
        pointerId: 303,
        clientX: expectedTouchBtn.x,
        clientY: expectedTouchBtn.y,
      });
    });
    await waitFor(
      async () => {
        expect((await storage.getEntity("edges", restoredEdgeId))?.deleted_at).not.toBeNull();
      },
      { timeout: 5000 },
    );
  });
});
