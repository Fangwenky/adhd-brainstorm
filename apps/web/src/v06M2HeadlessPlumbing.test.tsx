// @vitest-environment jsdom
import {
  createCanvasEdge,
  createChatMessage,
  createNoteNode,
  createWorkspace,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { chatMessageToSyncInput } from "./adapters/storage.js";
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
    await waitFor(() => {
      const targetDoc = container.querySelector('[data-workspace-id="ws-del-target"]');
      expect(targetDoc).not.toBeNull();
    });

    // Trigger workspace quick-delete button on the Atlas doc card
    const targetDoc = container.querySelector('[data-workspace-id="ws-del-target"]');
    const quickDeleteBtn = targetDoc?.querySelector('[data-quick-delete-id="ws-del-target"]');
    expect(quickDeleteBtn).not.toBeNull();
    if (!quickDeleteBtn) {
      throw new Error("Expected quick-delete button on workspace card");
    }

    fireEvent.click(quickDeleteBtn);

    // Verify workspace + its chat_messages are soft-deleted locally AND enqueued in Sync Outbox as tombstones!
    await waitFor(async () => {
      const activeTargetChats = await storage.listChatMessages(wsTarget.id);
      expect(activeTargetChats).toHaveLength(0);
    });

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

    await waitFor(() => {
      expect(controllerBox.current).not.toBeNull();
    });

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
      expect(res.summary.createdNodes).toBe(4);
    });

    // All 4 created cards should now be persisted in storage & rendered on canvas
    await waitFor(async () => {
      const storedNodes = await storage.listEntities("nodes", { workspaceId: ws.id });
      expect(storedNodes).toHaveLength(4);
      const renderedCards = container.querySelectorAll("[data-node-id]");
      expect(renderedCards.length).toBe(4);
    });

    // Global ⌘Z (outside any editable input) atomically undoes the Brainstorm turn!
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });

    await waitFor(async () => {
      const storedNodes = await storage.listEntities("nodes", { workspaceId: ws.id });
      expect(storedNodes).toHaveLength(0);
      const renderedCards = container.querySelectorAll("[data-node-id]");
      expect(renderedCards.length).toBe(0);
    });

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

    await waitFor(() => {
      expect(controllerBox.current).not.toBeNull();
      expect(container.querySelector('[data-node-id="node-seed-p16"]')).not.toBeNull();
    });
    const controller = controllerBox.current;
    if (!controller) throw new Error("Expected BrainstormController");

    // 1. Run Demo turn -> creates cards -> ⌘Z undoes -> ⇧⌘Z inside input is ignored -> global ⇧⌘Z redoes!
    await act(async () => {
      await controller.startTurn({ workspaceId: ws.id, userMessage: "细化结构" }).done;
    });

    await waitFor(() => {
      expect(container.querySelectorAll("[data-node-id]").length).toBeGreaterThan(1);
    });
    const countAfterTurn = container.querySelectorAll("[data-node-id]").length;

    // Undo via ⌘Z
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });
    await waitFor(() => {
      expect(container.querySelectorAll("[data-node-id]").length).toBe(1);
      expect(controller.canRedo(ws.id)).toBe(true);
    });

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
    await waitFor(() => {
      expect(container.querySelectorAll("[data-node-id]").length).toBe(countAfterTurn);
      expect(controller.canUndo(ws.id)).toBe(true);
    });

    // 2. Manual card delete + undo allocates fresh UUID AND remaps BrainstormController's undo stack!
    const seedQuickDelete = container.querySelector('[data-quick-delete-id="node-seed-p16"]');
    expect(seedQuickDelete).not.toBeNull();
    if (!seedQuickDelete) throw new Error("Expected quick delete button on seed card");
    fireEvent.click(seedQuickDelete);

    await waitFor(() => {
      expect(container.querySelector('[data-node-id="node-seed-p16"]')).toBeNull();
    });

    // Undo manual card deletion -> allocates fresh UUID for seed card and remaps Brainstorm stack
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });
    await waitFor(() => {
      expect(container.querySelectorAll("[data-node-id]").length).toBe(countAfterTurn);
    });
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
    await waitFor(() => {
      expect(container.querySelector(`[data-node-id="${cardIdToDelete}"]`)).toBeNull();
    });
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
    await waitFor(() => {
      expect(container.querySelectorAll("[data-node-id]").length).toBe(countAfterSecondTurn + 1);
    });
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

    await waitFor(() => {
      expect(container.querySelector('[data-workspace-id="ws-restore-chat"]')).not.toBeNull();
    });

    // Delete the workspace
    const delBtn = container.querySelector('[data-quick-delete-id="ws-restore-chat"]');
    expect(delBtn).not.toBeNull();
    if (!delBtn) throw new Error("Expected delete button");
    fireEvent.click(delBtn);

    await waitFor(async () => {
      expect(await storage.listChatMessages("ws-restore-chat")).toHaveLength(0);
    });

    // Press global ⌘Z to undo workspace deletion
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
    });

    await waitFor(async () => {
      const workspaces = await storage.listEntities("workspaces");
      expect(workspaces).toHaveLength(1);
      const restoredWsId = workspaces[0]?.id ?? "";
      expect(restoredWsId).not.toBe("ws-restore-chat");
      const restoredChats = await storage.listChatMessages(restoredWsId);
      expect(restoredChats).toHaveLength(2);
    });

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

    await waitFor(() => {
      expect(controllerBox.current).not.toBeNull();
      expect(container.querySelector('[data-workspace-id="ws-active-stream"]')).not.toBeNull();
    });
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

    await waitFor(async () => {
      expect(await storage.listEntities("workspaces")).toHaveLength(0);
      expect(await storage.listEntities("nodes", { workspaceId: ws.id })).toHaveLength(0);
      expect(await storage.listChatMessages(ws.id)).toHaveLength(0);
    });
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
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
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
            cursor: 1,
            workspaces: [workspaceToSyncInput(ws)],
            workspace_links: [],
            nodes: [canvasNodeToSyncInput(baseNode)],
            edges: [],
            provider_profiles: [],
            user_settings: [],
            chat_messages: [],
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
        return new Response(
          JSON.stringify({ cursor: pullServed ? 3 : 2, accepted: [], rejected: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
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

    await waitFor(() => {
      expect(controllerBox.current).not.toBeNull();
      expect(container.querySelector('[data-node-id="node-p14-base"]')).not.toBeNull();
    });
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
    await waitFor(() => {
      expect(container.querySelectorAll("[data-node-id]").length).toBeGreaterThan(1);
    });
    const midStreamCreatedCount = container.querySelectorAll("[data-node-id]").length;

    // Deliver remote sync pull WHILE Brainstorm turn is active -> saved in IDB, hydration DEFERRED
    // because getProtectedSyncIds() keeps busy locks active, and streaming cards stay 100% intact!
    deliverRemotePull = true;
    await waitFor(async () => {
      expect(pullServed).toBe(true);
      expect(await storage.getEntity("nodes", remoteNode.id)).not.toBeNull();
    });
    expect(container.querySelectorAll("[data-node-id]").length).toBe(midStreamCreatedCount);
    expect(container.querySelector('[data-node-id="node-p14-remote"]')).toBeNull();

    // Finish the Brainstorm turn -> terminal event MUST automatically invoke flushDeferredHydration()!
    releaseFlush();
    await act(async () => {
      await turnHandle.done;
    });

    // Deferred remote card MUST immediately reconcile onto canvas alongside all Brainstorm cards!
    await waitFor(() => {
      expect(container.querySelector('[data-node-id="node-p14-remote"]')).not.toBeNull();
      expect(container.querySelectorAll("[data-node-id]").length).toBe(midStreamCreatedCount + 1);
    });
  });
});
