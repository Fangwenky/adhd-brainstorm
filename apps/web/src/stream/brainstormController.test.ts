import {
  type AdapterRuntimeContext,
  BRAINSTORM_CHAT_MARKER,
  BRAINSTORM_END_OPS_MARKER,
  BRAINSTORM_OPS_MARKER,
  type CanvasNode,
  createNoteNode,
  type ModelAdapter,
  type ProviderProfile,
  type StreamChunk,
  type StreamRequest,
} from "@adhd-brainstorm/shared";
import { describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import {
  BrainstormController,
  type BrainstormControllerEvent,
  type WorkspaceGraphData,
} from "./brainstormController.js";

function makeProfile(): ProviderProfile {
  return {
    id: "prof-test",
    name: "Test Provider",
    adapterKind: "openai_compat",
    baseUrl: "https://example.invalid/v1",
    defaultModel: "test-model",
    config: {},
    encryptedSecret: null,
    syncScope: "local_only",
    createdAt: 1_000,
    updatedAt: 1_000,
    deletedAt: null,
  };
}

function makeScriptedAdapter(
  chunks: readonly string[],
  hooks?: {
    onBeforeChunk?: (index: number, req: StreamRequest) => Promise<void> | void;
  },
): ModelAdapter {
  return {
    kind: "openai_compat",
    requiresDesktop: false,
    async *stream(req: StreamRequest, _runtime: AdapterRuntimeContext): AsyncIterable<StreamChunk> {
      yield { type: "start", model: req.model, startedAt: Date.now() };
      for (let i = 0; i < chunks.length; i += 1) {
        if (req.signal.aborted) {
          yield { type: "done", finishReason: "aborted" };
          return;
        }
        await hooks?.onBeforeChunk?.(i, req);
        if (req.signal.aborted) {
          yield { type: "done", finishReason: "aborted" };
          return;
        }
        yield { type: "delta", text: chunks[i] ?? "" };
      }
      yield { type: "done", finishReason: "stop" };
    },
  };
}

describe("BrainstormController — concurrency, isolation, persistence & atomic undo/redo", () => {
  it("skips a node present in live busyIds without modifying it and records busy skip reason in receipt", async () => {
    const storage = new MemoryStorage();
    const busyNode = createNoteNode({
      id: "node-busy",
      workspaceId: "ws-1",
      title: "User Editing Node",
      content: "Original user text",
      x: 0,
      y: 0,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const freeNode = createNoteNode({
      id: "node-free",
      workspaceId: "ws-1",
      title: "Free Node",
      content: "Free text",
      x: 400,
      y: 0,
      createdAt: 1_001,
      updatedAt: 1_001,
    });
    const workspaces = new Map<string, WorkspaceGraphData>([
      ["ws-1", { nodes: [busyNode, freeNode], edges: [] }],
    ]);

    const payload = [
      BRAINSTORM_CHAT_MARKER,
      "尝试更新两个节点。",
      BRAINSTORM_OPS_MARKER,
      JSON.stringify({ op: "update_node", nodeId: "N1", title: "AI Overwrite Attempt" }),
      JSON.stringify({ op: "update_node", nodeId: "N2", title: "AI Updated Free Node" }),
      BRAINSTORM_END_OPS_MARKER,
    ].join("\n");

    const adapter = makeScriptedAdapter([payload]);
    const controller = new BrainstormController({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      getWorkspaceGraph: (wsId) => workspaces.get(wsId),
      applyWorkspaceGraph: (wsId, next) => {
        workspaces.set(wsId, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      getBusyNodeIds: () => new Set(["node-busy"]),
    });

    const result = await controller.startTurn({
      workspaceId: "ws-1",
      userMessage: "更新全部节点",
      profile: makeProfile(),
    }).done;

    expect(result.status).toBe("completed");
    const finalNodes = workspaces.get("ws-1")?.nodes ?? [];
    expect(finalNodes.find((n) => n.id === "node-busy")?.title).toBe("User Editing Node");
    expect(finalNodes.find((n) => n.id === "node-busy")?.content).toBe("Original user text");
    expect(finalNodes.find((n) => n.id === "node-free")?.title).toBe("AI Updated Free Node");

    expect(result.summary.skippedOps).toBe(1);
    expect(result.summary.skipped[0]?.reason).toBe("busy");
    expect(result.summary.skipped[0]?.targetId).toBe("node-busy");
  });

  it("mid-stream AbortController stop keeps already-applied ops consistent, discards partial tail, and triggers sync push exactly once", async () => {
    const storage = new MemoryStorage();
    const workspaces = new Map<string, WorkspaceGraphData>([
      ["ws-abort", { nodes: [], edges: [] }],
    ]);
    const syncPushSpy = vi.fn();
    let putCountDuringStream = 0;
    const origPut = storage.putEntity.bind(storage);
    storage.putEntity = async (...args) => {
      if (controller.isStreaming("ws-abort") && !abortedTriggered) {
        putCountDuringStream += 1;
      }
      return origPut(...args);
    };

    const chunks = [
      `${BRAINSTORM_CHAT_MARKER}\n先生成主干。\n${BRAINSTORM_OPS_MARKER}\n`,
      `${JSON.stringify({ op: "create_node", tempId: "t1", title: "Root Node", isRoot: true })}\n`,
      `${JSON.stringify({ op: "create_node", tempId: "t2", parentId: "t1", title: "Child 1" })}\n`,
      // Partial broken tail op arriving right before abort:
      '{"op":"create_node","tempId":"t3","parentId":"t1","title":"Truncated',
      ' Should Never Apply"}\n',
    ];

    let abortedTriggered = false;
    let handleRef: ReturnType<BrainstormController["startTurn"]> | null = null;
    const adapter = makeScriptedAdapter(chunks, {
      onBeforeChunk: (index) => {
        if (index === 4) {
          abortedTriggered = true;
          handleRef?.stop();
        }
      },
    });

    const controller = new BrainstormController({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      onRequestSyncPush: syncPushSpy,
      getWorkspaceGraph: (wsId) => workspaces.get(wsId),
      applyWorkspaceGraph: (wsId, next) => {
        workspaces.set(wsId, { nodes: [...next.nodes], edges: [...next.edges] });
      },
    });

    handleRef = controller.startTurn({
      workspaceId: "ws-abort",
      userMessage: "生成导图",
      profile: makeProfile(),
    });

    // Rejects concurrent second turn on same workspace
    expect(() =>
      controller.startTurn({
        workspaceId: "ws-abort",
        userMessage: "并发第二轮",
        profile: makeProfile(),
      }),
    ).toThrow(/already active/i);

    const result = await handleRef.done;

    expect(result.status).toBe("aborted");
    expect(putCountDuringStream).toBe(0);
    expect(syncPushSpy).toHaveBeenCalledTimes(1);

    const activeNodes = workspaces.get("ws-abort")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    const activeEdges = workspaces.get("ws-abort")?.edges.filter((e) => e.deletedAt === null) ?? [];
    expect(activeNodes).toHaveLength(2);
    expect(activeEdges).toHaveLength(1);
    expect(activeNodes.some((n) => n.title.includes("Truncated"))).toBe(false);

    // Persisted cleanly in storage
    const storedNodes = await storage.listEntities("nodes", { workspaceId: "ws-abort" });
    const storedEdges = await storage.listEntities("edges", { workspaceId: "ws-abort" });
    const storedChat = await storage.listChatMessages("ws-abort");
    expect(storedNodes).toHaveLength(2);
    expect(storedEdges).toHaveLength(1);
    expect(storedChat).toHaveLength(2);
  });

  it("isolates writes 100% to targetWorkspaceId when active UI workspace switches mid-stream", async () => {
    const storage = new MemoryStorage();
    const workspaces = new Map<string, WorkspaceGraphData>([
      ["ws-A", { nodes: [], edges: [] }],
      [
        "ws-B",
        {
          nodes: [
            createNoteNode({
              id: "b-node",
              workspaceId: "ws-B",
              title: "Untouched B",
              x: 50,
              y: 50,
              createdAt: 1_000,
              updatedAt: 1_000,
            }),
          ],
          edges: [],
        },
      ],
    ]);

    let activeUiWorkspace = "ws-A";
    const chunks = [
      `${BRAINSTORM_CHAT_MARKER}\n生成到 A。\n${BRAINSTORM_OPS_MARKER}\n`,
      `${JSON.stringify({ op: "create_node", tempId: "t1", title: "A Root", isRoot: true })}\n`,
      `${JSON.stringify({ op: "create_node", tempId: "t2", parentId: "t1", title: "A Child" })}\n`,
      `${BRAINSTORM_END_OPS_MARKER}\n`,
    ];

    const adapter = makeScriptedAdapter(chunks, {
      onBeforeChunk: (index) => {
        if (index === 1) {
          // Simulate user navigating to ws-B mid-stream!
          activeUiWorkspace = "ws-B";
        }
      },
    });

    const controller = new BrainstormController({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      getWorkspaceGraph: (wsId) => workspaces.get(wsId),
      applyWorkspaceGraph: (wsId, next) => {
        workspaces.set(wsId, { nodes: [...next.nodes], edges: [...next.edges] });
      },
    });

    const result = await controller.startTurn({
      workspaceId: "ws-A",
      userMessage: "构建 A 主题",
      profile: makeProfile(),
    }).done;

    expect(activeUiWorkspace).toBe("ws-B");
    expect(result.workspaceId).toBe("ws-A");
    expect(workspaces.get("ws-A")?.nodes.filter((n) => n.deletedAt === null)).toHaveLength(2);
    expect(workspaces.get("ws-B")?.nodes).toHaveLength(1);
    expect(workspaces.get("ws-B")?.nodes[0]?.id).toBe("b-node");
    expect(await storage.listChatMessages("ws-A")).toHaveLength(2);
    expect(await storage.listChatMessages("ws-B")).toHaveLength(0);
  });

  it("handles T1 -> T2 -> undo T2 -> undo T1 -> redo T1 -> redo T2 with tombstone-safe UUID remapping & skipExternallyModified", async () => {
    const storage = new MemoryStorage();
    const seed = createNoteNode({
      id: "seed-1",
      workspaceId: "ws-chain",
      title: "Seed Root",
      x: 0,
      y: 0,
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const workspaces = new Map<string, WorkspaceGraphData>([
      ["ws-chain", { nodes: [seed], edges: [] }],
    ]);
    await storage.putEntity("nodes", {
      id: seed.id,
      workspace_id: seed.workspaceId,
      parent_id: null,
      kind: "note",
      x: 0,
      y: 0,
      width: seed.width,
      height: seed.height,
      title: seed.title,
      content: "",
      summary: seed.summary,
      prompt: "",
      source_selection_json: null,
      ai_meta_json: null,
      table_json: null,
      timeline_json: null,
      is_root: 1,
      collapsed: 1,
      created_at: 1_000,
      updated_at: 1_000,
      deleted_at: null,
    });

    let tick = 5_000;
    let seq = 0;
    let turnNumber = 0;

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        turnNumber += 1;
        yield { type: "start", model: req.model, startedAt: tick };
        if (turnNumber === 1) {
          // T1: create child N2 under N1 (seed-1), update N1
          const t1 = [
            BRAINSTORM_CHAT_MARKER,
            "第一轮新增分支。",
            BRAINSTORM_OPS_MARKER,
            JSON.stringify({ op: "create_node", tempId: "t1", parentId: "N1", title: "Branch A" }),
            JSON.stringify({ op: "update_node", nodeId: "N1", title: "Seed Root v1" }),
            BRAINSTORM_END_OPS_MARKER,
          ].join("\n");
          yield { type: "delta", text: t1 };
        } else {
          // T2: delete Branch A (N2) and create Branch B under N1
          const t2 = [
            BRAINSTORM_CHAT_MARKER,
            "第二轮替换分支。",
            BRAINSTORM_OPS_MARKER,
            JSON.stringify({ op: "delete_node", nodeId: "N2" }),
            JSON.stringify({ op: "create_node", tempId: "t2", parentId: "N1", title: "Branch B" }),
            BRAINSTORM_END_OPS_MARKER,
          ].join("\n");
          yield { type: "delta", text: t2 };
        }
        yield { type: "done", finishReason: "stop" };
      },
    };

    const controller = new BrainstormController({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      getWorkspaceGraph: (wsId) => workspaces.get(wsId),
      applyWorkspaceGraph: (wsId, next) => {
        workspaces.set(wsId, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      now: () => {
        tick += 50;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_chain_${seq}`;
      },
    });

    const t1Res = await controller.startTurn({
      workspaceId: "ws-chain",
      userMessage: "Turn 1",
      profile: makeProfile(),
    }).done;
    const branchAOriginalId = t1Res.undoEntry?.createdNodeIds[0];
    expect(branchAOriginalId).toBeDefined();

    const t2Res = await controller.startTurn({
      workspaceId: "ws-chain",
      userMessage: "Turn 2",
      profile: makeProfile(),
    }).done;
    expect(t2Res.summary.deletedNodes).toBe(1);
    expect(t2Res.summary.createdNodes).toBe(1);

    // Undo T2: deletes Branch B, restores Branch A with a FRESH UUID (never resurrects tombstoned ID!)
    const undo2 = await controller.undoTurn("ws-chain");
    expect(undo2).not.toBeNull();
    const activeAfterUndo2 =
      workspaces.get("ws-chain")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    const restoredBranchA = activeAfterUndo2.find((n) => n.title === "Branch A");
    expect(restoredBranchA).toBeDefined();
    expect(restoredBranchA?.id).not.toBe(branchAOriginalId);

    // Verify assistant chat message marked undone: true
    const t2ChatAfterUndo = await storage.getEntity("chat_messages", t2Res.assistantMessage.id);
    expect(JSON.parse(t2ChatAfterUndo?.applied_summary_json ?? "{}").undone).toBe(true);

    // Undo T1: MUST cleanly delete the remapped restored Branch A & revert Seed Root title!
    const undo1 = await controller.undoTurn("ws-chain");
    expect(undo1).not.toBeNull();
    const activeAfterUndo1 =
      workspaces.get("ws-chain")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    expect(activeAfterUndo1).toHaveLength(1);
    expect(activeAfterUndo1[0]?.id).toBe("seed-1");
    expect(activeAfterUndo1[0]?.title).toBe("Seed Root");

    // Redo T1 -> Branch A recreated with fresh UUID & Seed Root v1 restored
    const redo1 = await controller.redoTurn("ws-chain");
    expect(redo1).not.toBeNull();
    const activeAfterRedo1 =
      workspaces.get("ws-chain")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    expect(activeAfterRedo1).toHaveLength(2);
    expect(activeAfterRedo1.find((n) => n.id === "seed-1")?.title).toBe("Seed Root v1");

    // Redo T2 -> Branch A deleted again, Branch B recreated with fresh UUID
    const redo2 = await controller.redoTurn("ws-chain");
    expect(redo2).not.toBeNull();
    const activeAfterRedo2 =
      workspaces.get("ws-chain")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    expect(activeAfterRedo2).toHaveLength(2);
    expect(activeAfterRedo2.some((n) => n.title === "Branch B")).toBe(true);
    expect(activeAfterRedo2.some((n) => n.title === "Branch A")).toBe(false);

    // Verify assistant chat message marked undone: false after redo
    const t2ChatAfterRedo = await storage.getEntity("chat_messages", t2Res.assistantMessage.id);
    expect(JSON.parse(t2ChatAfterRedo?.applied_summary_json ?? "{}").undone).toBe(false);

    // Now simulate user manually editing Branch B after Redo T2 -> skipExternallyModified protects it on Undo T2!
    const currentWs = workspaces.get("ws-chain");
    if (!currentWs) throw new Error("Missing workspace");
    const branchB = currentWs.nodes.find((n) => n.deletedAt === null && n.title === "Branch B");
    if (!branchB) throw new Error("Missing Branch B");
    tick += 500;
    const editedNodes: CanvasNode[] = currentWs.nodes.map((n) =>
      n.id === branchB.id ? { ...n, title: "User Hand-Edited B", updatedAt: tick } : n,
    );
    workspaces.set("ws-chain", { nodes: editedNodes, edges: currentWs.edges });

    const partialUndo = await controller.undoTurn("ws-chain");
    expect(partialUndo?.partial).toBe(true);
    expect(partialUndo?.skippedModifiedNodeIds).toContain(branchB.id);
    const activeAfterPartial =
      workspaces.get("ws-chain")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    expect(activeAfterPartial.find((n) => n.id === branchB.id)?.title).toBe("User Hand-Edited B");
  });

  it("exposes streaming assistantMessageId and touched nodeIds in getProtectedSyncIds until terminal flush completes", async () => {
    const storage = new MemoryStorage();
    const workspaces = new Map<string, WorkspaceGraphData>([["ws-sync", { nodes: [], edges: [] }]]);

    const observedProtectedDuringOp: string[][] = [];
    const observedProtectedDuringFlush: string[][] = [];
    const events: BrainstormControllerEvent[] = [];

    const origSaveChat = storage.saveChatMessage.bind(storage);
    storage.saveChatMessage = async (...args) => {
      observedProtectedDuringFlush.push(Array.from(controller.getProtectedSyncIds("ws-sync")));
      return origSaveChat(...args);
    };

    const chunks = [
      `${BRAINSTORM_CHAT_MARKER}\n开始。\n${BRAINSTORM_OPS_MARKER}\n`,
      `${JSON.stringify({ op: "create_node", tempId: "t1", title: "Protected Node", isRoot: true })}\n`,
      `${BRAINSTORM_END_OPS_MARKER}\n`,
    ];

    const controller = new BrainstormController({
      storage,
      adapters: new Map([["openai_compat", makeScriptedAdapter(chunks)]]),
      getWorkspaceGraph: (wsId) => workspaces.get(wsId),
      applyWorkspaceGraph: (wsId, next) => {
        workspaces.set(wsId, { nodes: [...next.nodes], edges: [...next.edges] });
      },
    });

    controller.subscribe((evt) => {
      events.push(evt);
      if (evt.type === "op_applied") {
        observedProtectedDuringOp.push(Array.from(controller.getProtectedSyncIds("ws-sync")));
      }
    });

    const handle = controller.startTurn({
      workspaceId: "ws-sync",
      userMessage: "创建节点",
      profile: makeProfile(),
    });

    // Immediately after startTurn, assistantMessageId is protected
    expect(controller.getProtectedSyncIds("ws-sync").has(handle.assistantMessageId)).toBe(true);
    expect(controller.getProtectedSyncIds().has(handle.assistantMessageId)).toBe(true);

    const res = await handle.done;
    const createdId = res.undoEntry?.createdNodeIds[0];
    expect(createdId).toBeDefined();

    // During op_applied and during terminal flush, BOTH assistantMessageId and created nodeId were protected
    expect(observedProtectedDuringOp[0]).toContain(handle.assistantMessageId);
    expect(observedProtectedDuringOp[0]).toContain(createdId);
    expect(observedProtectedDuringFlush[0]).toContain(handle.assistantMessageId);
    expect(observedProtectedDuringFlush[0]).toContain(createdId);

    // After terminal flush completes, protected set is cleanly released
    expect(controller.getProtectedSyncIds("ws-sync").size).toBe(0);
    expect(controller.getProtectedSyncIds().size).toBe(0);
    expect(events.some((e) => e.type === "turn_completed")).toBe(true);
  });
});
