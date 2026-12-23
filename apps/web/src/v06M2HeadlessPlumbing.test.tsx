// @vitest-environment jsdom
import { createChatMessage, createNoteNode, createWorkspace } from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { chatMessageToSyncInput } from "./adapters/storage.js";
import { SpatialApp } from "./components/SpatialApp.js";
import { canvasNodeToSyncInput, workspaceToSyncInput } from "./persistence/spatialPersistence.js";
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
});
