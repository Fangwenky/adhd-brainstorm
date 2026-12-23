import {
  type AdapterKind,
  type AdapterRuntimeContext,
  type ApplySingleOpResult,
  type BrainstormAppliedSummary,
  type BrainstormHistoryTurn,
  type BrainstormTurnUndoEntry,
  buildBrainstormPromptMessages,
  type CanvasEdge,
  type CanvasNode,
  type ChatMessage,
  createBrainstormStreamParser,
  createBrainstormTurnExecutor,
  createChatMessage,
  type GraphOp,
  type GraphOpSkippedEntry,
  type GraphOpsState,
  type LayoutPoint,
  layoutReparentedSubtree,
  type ModelAdapter,
  type NodeSizeInput,
  nextMonotonicTimestamp,
  organizeWorkspaceLayout,
  type ProviderProfile,
  placeNewBrainstormNode,
  type RedoBrainstormTurnResult,
  redoBrainstormTurn,
  remapBrainstormTurnUndoEntry,
  type StreamErrorCode,
  type StreamRequest,
  serializeWorkspaceGraphForAi,
  type UndoBrainstormTurnResult,
  undoBrainstormTurn,
} from "@adhd-brainstorm/shared";
import { createDefaultWebModelAdapters } from "../adapters/model/index.js";
import {
  chatMessageToSyncInput,
  generateStorageId,
  type StorageAdapter,
  syncChatMessageRecordToDomain,
} from "../adapters/storage.js";
import { canvasEdgeToSyncInput, canvasNodeToSyncInput } from "../persistence/spatialPersistence.js";
import type { SyncEngine } from "../sync/syncEngine.js";
import {
  createDemoBrainstormAdapter,
  DEMO_BRAINSTORM_MODEL_ID,
  DEMO_BRAINSTORM_PROFILE_ID,
} from "./demoBrainstormEngine.js";

export interface WorkspaceGraphData {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
}

export interface BrainstormControllerOptions {
  readonly storage: StorageAdapter;
  readonly adapters?: ReadonlyMap<AdapterKind, ModelAdapter>;
  readonly demoAdapter?: ModelAdapter;
  readonly syncEngine?: Pick<SyncEngine, "flushNow">;
  readonly onRequestSyncPush?: () => Promise<void> | void;
  /** Reads the live in-memory graph for `workspaceId`. */
  readonly getWorkspaceGraph: (workspaceId: string) => WorkspaceGraphData | undefined;
  /** Commits an incremental or terminal in-memory graph snapshot exclusively to `workspaceId`. */
  readonly applyWorkspaceGraph: (workspaceId: string, next: WorkspaceGraphData) => void;
  readonly getNodeSizes?: (workspaceId: string) => ReadonlyMap<string, NodeSizeInput> | undefined;
  readonly getPinnedNodeIds?: (workspaceId: string) => ReadonlySet<string> | undefined;
  /** Live busy node IDs (currently dragged or edited by user) that AI must NEVER mutate/delete. */
  readonly getBusyNodeIds?: (workspaceId: string) => ReadonlySet<string>;
  readonly getViewportAnchor?: (workspaceId: string) => LayoutPoint | null;
  readonly resolveSecret?: (profileId: string) => Promise<string | null>;
  readonly getProxyUrl?: () => string | undefined;
  readonly getAuthToken?: () => string | null;
  readonly getEnablePromptCache?: () => boolean;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly generateId?: (prefix: "node" | "edge" | "item" | "msg" | "turn") => string;
}

export interface StartBrainstormTurnInput {
  readonly workspaceId: string;
  readonly userMessage: string;
  readonly referencedNodeIds?: readonly string[];
  readonly selectedNodeId?: string | null;
  readonly profile?: ProviderProfile | null;
  readonly model?: string;
  readonly history?: readonly BrainstormHistoryTurn[];
  readonly temperature?: number;
  readonly maxTokens?: number;
}

export interface BrainstormTurnResult {
  readonly turnId: string;
  readonly workspaceId: string;
  readonly status: "completed" | "aborted" | "error";
  readonly model: string;
  readonly isDemo: boolean;
  readonly userMessage: ChatMessage;
  readonly assistantMessage: ChatMessage;
  readonly chatText: string;
  readonly appliedOps: readonly GraphOp[];
  readonly summary: BrainstormAppliedSummary;
  readonly undoEntry: BrainstormTurnUndoEntry | null;
  readonly errorCode?: StreamErrorCode;
  readonly errorMessage?: string;
}

export interface BrainstormTurnHandle {
  readonly turnId: string;
  readonly workspaceId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly done: Promise<BrainstormTurnResult>;
  stop(): boolean;
}

export type BrainstormControllerEvent =
  | {
      readonly type: "turn_started";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly userMessageId: string;
      readonly assistantMessageId: string;
      readonly model: string;
      readonly isDemo: boolean;
    }
  | {
      readonly type: "chat_delta";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly assistantMessageId: string;
      readonly delta: string;
      readonly chatText: string;
    }
  | {
      readonly type: "op_applied";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly op: GraphOp;
      readonly result: ApplySingleOpResult;
      readonly layoutMovedPositions: ReadonlyMap<string, LayoutPoint>;
      readonly layoutPreviousPositions: ReadonlyMap<string, LayoutPoint>;
      readonly createdNodeOrigins: ReadonlyMap<string, LayoutPoint>;
      readonly summary: BrainstormAppliedSummary;
    }
  | {
      readonly type: "op_skipped";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly skipped: GraphOpSkippedEntry;
      readonly summary: BrainstormAppliedSummary;
    }
  | {
      readonly type: "turn_completed";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly result: BrainstormTurnResult;
    }
  | {
      readonly type: "turn_aborted";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly result: BrainstormTurnResult;
    }
  | {
      readonly type: "turn_error";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly errorCode?: StreamErrorCode;
      readonly errorMessage: string;
      readonly result: BrainstormTurnResult;
    }
  | {
      readonly type: "turn_undone";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly chatMessageId?: string;
      readonly undoResult: UndoBrainstormTurnResult;
    }
  | {
      readonly type: "turn_redone";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly chatMessageId?: string;
      readonly redoResult: RedoBrainstormTurnResult;
    };

export type BrainstormControllerListener = (event: BrainstormControllerEvent) => void;

export interface BrainstormUndoRedoOutcome {
  readonly workspaceId: string;
  readonly turnId: string;
  readonly chatMessageId?: string;
  readonly partial: boolean;
  readonly skippedModifiedNodeIds: readonly string[];
  readonly nodeIdMap: Readonly<Record<string, string>>;
  readonly edgeIdMap: Readonly<Record<string, string>>;
}

interface ActiveTurnState {
  readonly turnId: string;
  readonly targetWorkspaceId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly controller: AbortController;
  readonly protectedIds: Set<string>;
}

const DEMO_FALLBACK_PROFILE: ProviderProfile = {
  id: DEMO_BRAINSTORM_PROFILE_ID,
  name: "Demo Brainstorm",
  adapterKind: "openai_compat",
  baseUrl: "",
  defaultModel: DEMO_BRAINSTORM_MODEL_ID,
  config: {},
  encryptedSecret: null,
  syncScope: "local_only",
  createdAt: 0,
  updatedAt: 0,
  deletedAt: null,
};

function cloneNode(node: CanvasNode): CanvasNode {
  return structuredClone(node);
}

function summarizeForHistory(summaryJson: string | null): string | null {
  if (!summaryJson) {
    return null;
  }
  try {
    const parsed = JSON.parse(summaryJson) as Partial<BrainstormAppliedSummary>;
    if (parsed.undone === true) {
      return "已撤回";
    }
    const parts: string[] = [];
    if (typeof parsed.createdNodes === "number" && parsed.createdNodes > 0) {
      parts.push(`+${parsed.createdNodes}节点`);
    }
    if (typeof parsed.updatedNodes === "number" && parsed.updatedNodes > 0) {
      parts.push(`~${parsed.updatedNodes}更新`);
    }
    if (typeof parsed.deletedNodes === "number" && parsed.deletedNodes > 0) {
      parts.push(`-${parsed.deletedNodes}节点`);
    }
    if (typeof parsed.createdEdges === "number" && parsed.createdEdges > 0) {
      parts.push(`+${parsed.createdEdges}连线`);
    }
    return parts.length > 0 ? parts.join(" ") : null;
  } catch {
    return null;
  }
}

function hasGraphMutations(entry: BrainstormTurnUndoEntry): boolean {
  return (
    entry.createdNodeIds.length > 0 ||
    entry.createdEdgeIds.length > 0 ||
    Object.keys(entry.previousNodes).length > 0 ||
    Object.keys(entry.previousEdges).length > 0 ||
    entry.deletedNodes.length > 0 ||
    entry.deletedEdges.length > 0
  );
}

function diffGraphEntities(
  before: WorkspaceGraphData,
  after: WorkspaceGraphData,
): { changedNodes: CanvasNode[]; changedEdges: CanvasEdge[] } {
  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const changedNodes: CanvasNode[] = [];
  for (const node of after.nodes) {
    const prev = beforeNodes.get(node.id);
    if (!prev || prev.updatedAt !== node.updatedAt || prev.deletedAt !== node.deletedAt) {
      changedNodes.push(node);
    }
  }

  const beforeEdges = new Map(before.edges.map((e) => [e.id, e]));
  const changedEdges: CanvasEdge[] = [];
  for (const edge of after.edges) {
    const prev = beforeEdges.get(edge.id);
    if (!prev || prev.updatedAt !== edge.updatedAt || prev.deletedAt !== edge.deletedAt) {
      changedEdges.push(edge);
    }
  }

  return { changedNodes, changedEdges };
}

/**
 * Brainstorm Session Controller orchestrating:
 * - Single active stream per workspace + instant `AbortController` stop
 * - Immutable `targetWorkspaceId` isolation across workspace switches
 * - Streaming incremental `BrainstormStreamParser` -> `createBrainstormTurnExecutor` -> `autoLayout`
 * - Zero mid-stream D1/Outbox writes; single atomic terminal flush + at most 1 Outbox sync push
 * - Live `busyIds` protection & `getProtectedSyncIds` sync-pull guard
 * - Per-workspace atomic Undo/Redo stacks with tombstone-safe UUID remapping
 */
export class BrainstormController {
  private readonly storage: StorageAdapter;
  private readonly adapters: ReadonlyMap<AdapterKind, ModelAdapter>;
  private readonly demoAdapter: ModelAdapter;
  private readonly syncEngine?: Pick<SyncEngine, "flushNow">;
  private readonly onRequestSyncPush?: () => Promise<void> | void;
  private readonly getWorkspaceGraph: (workspaceId: string) => WorkspaceGraphData | undefined;
  private readonly applyWorkspaceGraph: (workspaceId: string, next: WorkspaceGraphData) => void;
  private readonly getNodeSizes?: (
    workspaceId: string,
  ) => ReadonlyMap<string, NodeSizeInput> | undefined;
  private readonly getPinnedNodeIds?: (workspaceId: string) => ReadonlySet<string> | undefined;
  private readonly getBusyNodeIds?: (workspaceId: string) => ReadonlySet<string>;
  private readonly getViewportAnchor?: (workspaceId: string) => LayoutPoint | null;
  private readonly resolveSecret?: (profileId: string) => Promise<string | null>;
  private readonly getProxyUrl?: () => string | undefined;
  private readonly getAuthToken?: () => string | null;
  private readonly getEnablePromptCache?: () => boolean;
  private readonly fetchImpl?: typeof fetch;
  private readonly now: () => number;
  private readonly generateId: (prefix: "node" | "edge" | "item" | "msg" | "turn") => string;

  private readonly activeTurns = new Map<string, ActiveTurnState>();
  private readonly undoStacks = new Map<string, BrainstormTurnUndoEntry[]>();
  private readonly redoStacks = new Map<string, BrainstormTurnUndoEntry[]>();
  private readonly listeners = new Set<BrainstormControllerListener>();

  constructor(options: BrainstormControllerOptions) {
    this.storage = options.storage;
    this.adapters = options.adapters ?? createDefaultWebModelAdapters();
    this.demoAdapter = options.demoAdapter ?? createDemoBrainstormAdapter();
    this.syncEngine = options.syncEngine;
    this.onRequestSyncPush = options.onRequestSyncPush;
    this.getWorkspaceGraph = options.getWorkspaceGraph;
    this.applyWorkspaceGraph = options.applyWorkspaceGraph;
    this.getNodeSizes = options.getNodeSizes;
    this.getPinnedNodeIds = options.getPinnedNodeIds;
    this.getBusyNodeIds = options.getBusyNodeIds;
    this.getViewportAnchor = options.getViewportAnchor;
    this.resolveSecret = options.resolveSecret;
    this.getProxyUrl = options.getProxyUrl;
    this.getAuthToken = options.getAuthToken;
    this.getEnablePromptCache = options.getEnablePromptCache;
    this.fetchImpl = options.fetchImpl;
    this.now = options.now ?? (() => Date.now());
    this.generateId = options.generateId ?? ((prefix) => generateStorageId(prefix));
  }

  subscribe(listener: BrainstormControllerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: BrainstormControllerEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  isStreaming(workspaceId: string): boolean {
    return this.activeTurns.has(workspaceId);
  }

  stop(workspaceId: string): boolean {
    const active = this.activeTurns.get(workspaceId);
    if (!active) {
      return false;
    }
    if (!active.controller.signal.aborted) {
      active.controller.abort();
    }
    return true;
  }

  stopAll(): void {
    for (const active of this.activeTurns.values()) {
      if (!active.controller.signal.aborted) {
        active.controller.abort();
      }
    }
  }

  dispose(): void {
    this.stopAll();
    this.listeners.clear();
  }

  /**
   * Returns all entity IDs protected from remote Sync Pull clobbering during an active turn
   * (touched node IDs, touched edge IDs, and streaming user/assistant `chat_message.id`s).
   * When `workspaceId` is omitted, returns the union across all currently active turns.
   */
  getProtectedSyncIds(workspaceId?: string): ReadonlySet<string> {
    if (workspaceId !== undefined) {
      const active = this.activeTurns.get(workspaceId);
      return active ? new Set(active.protectedIds) : new Set();
    }
    const union = new Set<string>();
    for (const active of this.activeTurns.values()) {
      for (const id of active.protectedIds) {
        union.add(id);
      }
    }
    return union;
  }

  canUndo(workspaceId: string): boolean {
    return (this.undoStacks.get(workspaceId)?.length ?? 0) > 0;
  }

  canRedo(workspaceId: string): boolean {
    return (this.redoStacks.get(workspaceId)?.length ?? 0) > 0;
  }

  getUndoStack(workspaceId: string): readonly BrainstormTurnUndoEntry[] {
    return [...(this.undoStacks.get(workspaceId) ?? [])];
  }

  getRedoStack(workspaceId: string): readonly BrainstormTurnUndoEntry[] {
    return [...(this.redoStacks.get(workspaceId) ?? [])];
  }

  clearWorkspaceHistory(workspaceId: string): void {
    this.undoStacks.delete(workspaceId);
    this.redoStacks.delete(workspaceId);
  }

  /**
   * Starts a streaming Brainstorm turn scoped strictly to `input.workspaceId`.
   * Rejects synchronously (throws) if a turn is already active for `input.workspaceId`.
   */
  startTurn(input: StartBrainstormTurnInput): BrainstormTurnHandle {
    const targetWorkspaceId = input.workspaceId;
    if (this.activeTurns.has(targetWorkspaceId)) {
      throw new Error(
        `A Brainstorm turn is already active for workspace '${targetWorkspaceId}'. Stop it before starting a new turn.`,
      );
    }

    const turnId = this.generateId("turn");
    const userMessageId = this.generateId("msg");
    const assistantMessageId = this.generateId("msg");
    const abortController = new AbortController();

    const activeState: ActiveTurnState = {
      turnId,
      targetWorkspaceId,
      userMessageId,
      assistantMessageId,
      controller: abortController,
      protectedIds: new Set<string>([userMessageId, assistantMessageId]),
    };
    this.activeTurns.set(targetWorkspaceId, activeState);

    const done = this.executeTurn(input, activeState);

    return {
      turnId,
      workspaceId: targetWorkspaceId,
      userMessageId,
      assistantMessageId,
      done,
      stop: () => this.stop(targetWorkspaceId),
    };
  }

  private async triggerSingleSyncPush(): Promise<void> {
    if (this.syncEngine) {
      await this.syncEngine.flushNow();
    } else if (this.onRequestSyncPush) {
      await this.onRequestSyncPush();
    }
  }

  private async persistGraphDeltaAndChat(
    nodesToPersist: readonly CanvasNode[],
    edgesToPersist: readonly CanvasEdge[],
    chatMessagesToPersist: readonly ChatMessage[],
  ): Promise<void> {
    for (const node of nodesToPersist) {
      if (node.deletedAt !== null) {
        await this.storage.deleteEntity("nodes", node.id, { now: node.deletedAt });
      } else {
        await this.storage.putEntity("nodes", canvasNodeToSyncInput(node), {
          now: node.updatedAt,
        });
      }
    }

    for (const edge of edgesToPersist) {
      if (edge.deletedAt !== null) {
        await this.storage.deleteEntity("edges", edge.id, { now: edge.deletedAt });
      } else {
        await this.storage.putEntity("edges", canvasEdgeToSyncInput(edge), {
          now: edge.updatedAt,
        });
      }
    }

    for (const msg of chatMessagesToPersist) {
      await this.storage.saveChatMessage(chatMessageToSyncInput(msg), { now: msg.updatedAt });
    }

    await this.triggerSingleSyncPush();
  }

  private async loadWorkspaceHistory(workspaceId: string): Promise<BrainstormHistoryTurn[]> {
    const records = await this.storage.listChatMessages(workspaceId);
    const sorted = [...records].sort((a, b) =>
      a.created_at !== b.created_at
        ? a.created_at - b.created_at
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
    );
    return sorted.map((rec) => {
      const domain = syncChatMessageRecordToDomain(rec);
      return {
        role: domain.role,
        content: domain.content,
        changeSummaryText:
          domain.role === "assistant" ? summarizeForHistory(domain.appliedSummaryJson) : null,
      };
    });
  }

  private async resolveAdapterAndProfile(
    input: StartBrainstormTurnInput,
  ): Promise<{ adapter: ModelAdapter; profile: ProviderProfile; model: string; isDemo: boolean }> {
    const profile = input.profile ?? null;
    if (profile && profile.deletedAt === null) {
      const adapter = this.adapters.get(profile.adapterKind);
      if (adapter) {
        const model = input.model?.trim() || profile.defaultModel.trim();
        if (model.length > 0) {
          return { adapter, profile, model, isDemo: false };
        }
      }
    }
    return {
      adapter: this.demoAdapter,
      profile: DEMO_FALLBACK_PROFILE,
      model: input.model?.trim() || DEMO_BRAINSTORM_MODEL_ID,
      isDemo: true,
    };
  }

  private async executeTurn(
    input: StartBrainstormTurnInput,
    active: ActiveTurnState,
  ): Promise<BrainstormTurnResult> {
    const targetWorkspaceId = active.targetWorkspaceId;
    const { turnId, userMessageId, assistantMessageId, controller } = active;

    const startedAt = this.now();
    const trimmedUserMessage = input.userMessage.trim();
    const referencedNodeIds = [...(input.referencedNodeIds ?? [])];

    const userChatMessage = createChatMessage({
      id: userMessageId,
      workspaceId: targetWorkspaceId,
      role: "user",
      content: trimmedUserMessage,
      referencedNodeIds,
      createdAt: startedAt,
      updatedAt: startedAt,
    });

    const { adapter, profile, model, isDemo } = await this.resolveAdapterAndProfile(input);

    this.emit({
      type: "turn_started",
      workspaceId: targetWorkspaceId,
      turnId,
      userMessageId,
      assistantMessageId,
      model,
      isDemo,
    });

    const initialGraph = this.getWorkspaceGraph(targetWorkspaceId) ?? { nodes: [], edges: [] };
    let currentState: GraphOpsState = {
      workspaceId: targetWorkspaceId,
      nodes: initialGraph.nodes.map(cloneNode),
      edges: initialGraph.edges.map((e) => ({ ...e })),
    };

    const snapshot = serializeWorkspaceGraphForAi(currentState.nodes, currentState.edges, {
      referencedNodeIds,
      selectedNodeId: input.selectedNodeId ?? null,
    });

    const history = input.history ?? (await this.loadWorkspaceHistory(targetWorkspaceId));
    const messages = buildBrainstormPromptMessages({
      history,
      canvasStatePrompt: snapshot.promptText,
      userMessage: trimmedUserMessage,
    });

    // Live busy set refreshed right before every single op so concurrent user edits/drags are protected.
    const liveBusyIds = new Set<string>();
    const refreshLiveBusyIds = (): void => {
      liveBusyIds.clear();
      const currentBusy = this.getBusyNodeIds?.(targetWorkspaceId);
      if (currentBusy) {
        for (const id of currentBusy) {
          liveBusyIds.add(id);
        }
      }
    };

    const executor = createBrainstormTurnExecutor(targetWorkspaceId, {
      turnId,
      chatMessageId: assistantMessageId,
      aliasToRealId: snapshot.aliasToRealId,
      busyIds: liveBusyIds,
      now: this.now,
      generateId: (prefix) => this.generateId(prefix),
      defaultModel: model,
      defaultProviderId: profile.id,
    });

    // Track pre-move snapshots for nodes shifted purely by autoLayout (reparent descendants / organize_layout)
    const layoutPreMoveNodes = new Map<string, CanvasNode>();
    const layoutTouchedNodeIds = new Set<string>();
    const createdInThisTurn = new Set<string>();
    // Preserve tombstones produced during this turn even if caller's getWorkspaceGraph only keeps active items
    const deletedNodesInTurn = new Map<string, CanvasNode>();
    const deletedEdgesInTurn = new Map<string, CanvasEdge>();
    const appliedOps: GraphOp[] = [];

    const parser = createBrainstormStreamParser();

    const applyParsedOp = (op: GraphOp): void => {
      // Refresh latest graph in case user performed a non-conflicting manual edit between chunks
      const latestGraph = this.getWorkspaceGraph(targetWorkspaceId);
      if (latestGraph) {
        const mergedNodes = latestGraph.nodes.map(cloneNode);
        const presentNodeIds = new Set(mergedNodes.map((n) => n.id));
        for (const [delId, delNode] of deletedNodesInTurn.entries()) {
          if (!presentNodeIds.has(delId)) {
            mergedNodes.push(cloneNode(delNode));
          }
        }
        const mergedEdges = latestGraph.edges.map((e) => ({ ...e }));
        const presentEdgeIds = new Set(mergedEdges.map((e) => e.id));
        for (const [delId, delEdge] of deletedEdgesInTurn.entries()) {
          if (!presentEdgeIds.has(delId)) {
            mergedEdges.push({ ...delEdge });
          }
        }
        currentState = {
          workspaceId: targetWorkspaceId,
          nodes: mergedNodes,
          edges: mergedEdges,
        };
      }

      refreshLiveBusyIds();
      const preOpNodes = currentState.nodes;
      const preOpEdges = currentState.edges;
      const step = executor.apply(currentState, op);

      if (!step.applied) {
        if (step.skipped) {
          this.emit({
            type: "op_skipped",
            workspaceId: targetWorkspaceId,
            turnId,
            skipped: step.skipped,
            summary: executor.getSummary(),
          });
        }
        return;
      }

      appliedOps.push(op);
      for (const nid of step.createdNodeIds) {
        createdInThisTurn.add(nid);
        active.protectedIds.add(nid);
      }
      for (const nid of step.updatedNodeIds) {
        active.protectedIds.add(nid);
      }
      for (const nid of step.deletedNodeIds) {
        active.protectedIds.add(nid);
        const delNode = step.state.nodes.find((n) => n.id === nid);
        if (delNode) {
          deletedNodesInTurn.set(nid, cloneNode(delNode));
        }
      }
      for (const eid of step.createdEdgeIds) {
        active.protectedIds.add(eid);
      }
      for (const eid of step.deletedEdgeIds) {
        active.protectedIds.add(eid);
        const delEdge = step.state.edges.find((e) => e.id === eid);
        if (delEdge) {
          deletedEdgesInTurn.set(eid, { ...delEdge });
        }
      }

      let nextNodes = step.state.nodes.map(cloneNode);
      const nextEdges = step.state.edges.map((e) => ({ ...e }));

      const nodeSizes = this.getNodeSizes?.(targetWorkspaceId);
      const basePinned = this.getPinnedNodeIds?.(targetWorkspaceId);
      const effectivePinned = new Set<string>(basePinned ?? []);
      for (const busyId of liveBusyIds) {
        effectivePinned.add(busyId);
      }

      const layoutMovedPositions = new Map<string, LayoutPoint>();
      const layoutPreviousPositions = new Map<string, LayoutPoint>();
      const createdNodeOrigins = new Map<string, LayoutPoint>();

      // Incremental auto-layout integration
      if (op.op === "create_node" && step.createdNodeIds.length > 0) {
        const createdId = step.createdNodeIds[0];
        const createdIdx = nextNodes.findIndex((n) => n.id === createdId);
        const createdNode = createdIdx >= 0 ? nextNodes[createdIdx] : undefined;
        if (createdNode) {
          const placed = placeNewBrainstormNode({
            parentId: createdNode.parentId,
            newNodeKind: createdNode.kind,
            newNodeSize: {
              width: createdNode.width,
              ...(createdNode.height !== null ? { height: createdNode.height } : {}),
            },
            nodes: preOpNodes,
            edges: preOpEdges,
            nodeSizes,
            pinnedNodeIds: effectivePinned,
            viewportAnchor: this.getViewportAnchor?.(targetWorkspaceId) ?? null,
          });
          nextNodes[createdIdx] = {
            ...createdNode,
            x: placed.x,
            y: placed.y,
          };
          if (createdNode.parentId !== null) {
            const parentNode = preOpNodes.find(
              (n) => n.id === createdNode.parentId && n.deletedAt === null,
            );
            if (parentNode) {
              createdNodeOrigins.set(createdNode.id, { x: parentNode.x, y: parentNode.y });
            }
          }
        }
      } else if (op.op === "reparent_node" && step.updatedNodeIds.length > 0) {
        const targetId = step.updatedNodeIds[0];
        const targetNode = nextNodes.find((n) => n.id === targetId && n.deletedAt === null);
        if (targetNode) {
          const delta = layoutReparentedSubtree({
            nodeId: targetNode.id,
            newParentId: targetNode.parentId,
            nodes: nextNodes,
            edges: nextEdges,
            nodeSizes,
            pinnedNodeIds: effectivePinned,
          });
          if (delta.movedNodeIds.length > 0) {
            const moveTs = this.now();
            nextNodes = nextNodes.map((node) => {
              const targetPos = delta.positions.get(node.id);
              if (!targetPos) {
                return node;
              }
              if (!createdInThisTurn.has(node.id) && !layoutPreMoveNodes.has(node.id)) {
                layoutPreMoveNodes.set(node.id, cloneNode(node));
              }
              layoutTouchedNodeIds.add(node.id);
              active.protectedIds.add(node.id);
              layoutMovedPositions.set(node.id, targetPos);
              const prevPos = delta.previousPositions.get(node.id);
              if (prevPos) {
                layoutPreviousPositions.set(node.id, prevPos);
              }
              return {
                ...node,
                x: targetPos.x,
                y: targetPos.y,
                updatedAt: nextMonotonicTimestamp(moveTs, node.updatedAt),
              };
            });
          }
        }
      } else if (op.op === "organize_layout") {
        const req = executor.getSummary().layoutRequest;
        const delta = organizeWorkspaceLayout({
          nodes: nextNodes,
          edges: nextEdges,
          nodeSizes,
          pinnedNodeIds: effectivePinned,
          respectPinned: true,
          scope: req?.scope ?? op.scope ?? "workspace",
          ...(req?.rootNodeId !== undefined ? { rootNodeId: req.rootNodeId } : {}),
        });
        if (delta.movedNodeIds.length > 0) {
          const moveTs = this.now();
          nextNodes = nextNodes.map((node) => {
            const targetPos = delta.positions.get(node.id);
            if (!targetPos) {
              return node;
            }
            if (!createdInThisTurn.has(node.id) && !layoutPreMoveNodes.has(node.id)) {
              layoutPreMoveNodes.set(node.id, cloneNode(node));
            }
            layoutTouchedNodeIds.add(node.id);
            active.protectedIds.add(node.id);
            layoutMovedPositions.set(node.id, targetPos);
            const prevPos = delta.previousPositions.get(node.id);
            if (prevPos) {
              layoutPreviousPositions.set(node.id, prevPos);
            }
            return {
              ...node,
              x: targetPos.x,
              y: targetPos.y,
              updatedAt: nextMonotonicTimestamp(moveTs, node.updatedAt),
            };
          });
        }
      }

      currentState = {
        workspaceId: targetWorkspaceId,
        nodes: nextNodes,
        edges: nextEdges,
      };

      // Update in-memory workspace state ONLY (zero mid-stream D1/Outbox writes!)
      this.applyWorkspaceGraph(targetWorkspaceId, {
        nodes: currentState.nodes,
        edges: currentState.edges,
      });

      this.emit({
        type: "op_applied",
        workspaceId: targetWorkspaceId,
        turnId,
        op,
        result: { ...step, state: currentState },
        layoutMovedPositions,
        layoutPreviousPositions,
        createdNodeOrigins,
        summary: executor.getSummary(),
      });
    };

    const streamRequest: StreamRequest = {
      requestId: turnId,
      nodeId: assistantMessageId,
      profileId: profile.id,
      model,
      messages,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      enablePromptCache: this.getEnablePromptCache?.() ?? true,
      signal: controller.signal,
    };

    const runtime: AdapterRuntimeContext = {
      profile,
      ...(this.resolveSecret ? { resolveSecret: this.resolveSecret } : {}),
      ...(this.getProxyUrl?.() ? { proxyUrl: this.getProxyUrl() } : {}),
      ...(this.getAuthToken?.() ? { authToken: this.getAuthToken() ?? undefined } : {}),
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    };

    let terminalStatus: "completed" | "aborted" | "error" = "completed";
    let errorCode: StreamErrorCode | undefined;
    let errorMessage: string | undefined;

    try {
      for await (const chunk of adapter.stream(streamRequest, runtime)) {
        if (controller.signal.aborted) {
          terminalStatus = "aborted";
          break;
        }
        if (chunk.type === "delta" && chunk.text.length > 0) {
          const parsed = parser.push(chunk.text);
          if (parsed.chatDelta.length > 0) {
            this.emit({
              type: "chat_delta",
              workspaceId: targetWorkspaceId,
              turnId,
              assistantMessageId,
              delta: parsed.chatDelta,
              chatText: parsed.chatText,
            });
          }
          for (const op of parsed.newOps) {
            if (controller.signal.aborted) {
              terminalStatus = "aborted";
              break;
            }
            applyParsedOp(op);
          }
          if (terminalStatus === "aborted") {
            break;
          }
        } else if (chunk.type === "error") {
          terminalStatus = chunk.code === "ABORTED" ? "aborted" : "error";
          errorCode = chunk.code;
          errorMessage = chunk.message;
          break;
        } else if (chunk.type === "done") {
          if (chunk.finishReason === "aborted" || controller.signal.aborted) {
            terminalStatus = "aborted";
          }
          break;
        }
      }

      if (controller.signal.aborted) {
        terminalStatus = "aborted";
      }

      // Only flush & attempt trailing brace repair on clean completion; on abort/error, discard broken partial tail ops!
      if (terminalStatus === "completed") {
        const finalParsed = parser.finish();
        if (finalParsed.chatDelta.length > 0) {
          this.emit({
            type: "chat_delta",
            workspaceId: targetWorkspaceId,
            turnId,
            assistantMessageId,
            delta: finalParsed.chatDelta,
            chatText: finalParsed.chatText,
          });
        }
        for (const op of finalParsed.newOps) {
          applyParsedOp(op);
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        terminalStatus = "aborted";
      } else {
        terminalStatus = "error";
        errorCode = "PROVIDER_ERROR";
        errorMessage = err instanceof Error ? err.message : String(err);
      }
    }

    // Finalize turn state & merge layout-moved pre-existing nodes into the atomic BrainstormTurnUndoEntry.
    const finalized = executor.finalize(currentState);
    const finalNodeById = new Map(currentState.nodes.map((n) => [n.id, n]));
    const finalEdgeById = new Map(currentState.edges.map((e) => [e.id, e]));

    const deletedNodeIdSet = new Set(finalized.undoEntry.deletedNodes.map((n) => n.id));
    const createdNodeIdSet = new Set(finalized.undoEntry.createdNodeIds);

    const mergedPreviousNodes: Record<string, CanvasNode> = {
      ...finalized.undoEntry.previousNodes,
    };
    const mergedAfterNodes: Record<string, CanvasNode> = {
      ...finalized.undoEntry.afterNodes,
    };

    for (const [nodeId, preMoveSnap] of layoutPreMoveNodes.entries()) {
      if (createdNodeIdSet.has(nodeId) || deletedNodeIdSet.has(nodeId)) {
        continue;
      }
      if (!Object.hasOwn(mergedPreviousNodes, nodeId)) {
        mergedPreviousNodes[nodeId] = cloneNode(preMoveSnap);
      }
      const postNode = finalNodeById.get(nodeId);
      if (postNode) {
        mergedAfterNodes[nodeId] = cloneNode(postNode);
      }
    }

    const fullUndoEntry: BrainstormTurnUndoEntry = {
      ...finalized.undoEntry,
      previousNodes: mergedPreviousNodes,
      afterNodes: mergedAfterNodes,
    };

    const allTouchedNodeIds = new Set<string>([
      ...finalized.touchedNodeIds,
      ...layoutTouchedNodeIds,
    ]);
    const allTouchedEdgeIds = new Set<string>(finalized.touchedEdgeIds);

    const finalChatText = parser.getSnapshot().chatText.trim();
    const finishedAt = Math.max(startedAt + 1, this.now());
    const assistantChatMessage = createChatMessage({
      id: assistantMessageId,
      workspaceId: targetWorkspaceId,
      role: "assistant",
      content: finalChatText,
      opsJson: appliedOps.length > 0 ? JSON.stringify(appliedOps) : null,
      referencedNodeIds,
      appliedSummaryJson: JSON.stringify(finalized.summary),
      model,
      createdAt: finishedAt,
      updatedAt: finishedAt,
    });

    const nodesToPersist: CanvasNode[] = [];
    for (const nid of allTouchedNodeIds) {
      const node = finalNodeById.get(nid);
      if (node) {
        nodesToPersist.push(node);
      }
    }
    const edgesToPersist: CanvasEdge[] = [];
    for (const eid of allTouchedEdgeIds) {
      const edge = finalEdgeById.get(eid);
      if (edge) {
        edgesToPersist.push(edge);
      }
    }

    let persistedUndoEntry: BrainstormTurnUndoEntry | null = null;
    try {
      // Single atomic terminal batch persistence + at most 1 Outbox sync push!
      await this.persistGraphDeltaAndChat(nodesToPersist, edgesToPersist, [
        userChatMessage,
        assistantChatMessage,
      ]);

      if (hasGraphMutations(fullUndoEntry)) {
        const stack = this.undoStacks.get(targetWorkspaceId) ?? [];
        stack.push(fullUndoEntry);
        this.undoStacks.set(targetWorkspaceId, stack);
        this.redoStacks.delete(targetWorkspaceId);
        persistedUndoEntry = fullUndoEntry;
      }
    } finally {
      // Release protected sync IDs ONLY AFTER terminal persistence finishes!
      const currentActive = this.activeTurns.get(targetWorkspaceId);
      if (currentActive?.turnId === turnId) {
        this.activeTurns.delete(targetWorkspaceId);
      }
    }

    const result: BrainstormTurnResult = {
      turnId,
      workspaceId: targetWorkspaceId,
      status: terminalStatus,
      model,
      isDemo,
      userMessage: userChatMessage,
      assistantMessage: assistantChatMessage,
      chatText: finalChatText,
      appliedOps,
      summary: finalized.summary,
      undoEntry: persistedUndoEntry,
      ...(errorCode !== undefined ? { errorCode } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
    };

    if (terminalStatus === "completed") {
      this.emit({ type: "turn_completed", workspaceId: targetWorkspaceId, turnId, result });
    } else if (terminalStatus === "aborted") {
      this.emit({ type: "turn_aborted", workspaceId: targetWorkspaceId, turnId, result });
    } else {
      this.emit({
        type: "turn_error",
        workspaceId: targetWorkspaceId,
        turnId,
        ...(errorCode !== undefined ? { errorCode } : {}),
        errorMessage: errorMessage ?? "Brainstorm stream failed",
        result,
      });
    }

    return result;
  }

  private async updateChatMessageUndoneFlag(
    chatMessageId: string | undefined,
    undone: boolean,
    partialSkippedCount?: number,
  ): Promise<ChatMessage | null> {
    if (!chatMessageId) {
      return null;
    }
    const existing = await this.storage.getEntity("chat_messages", chatMessageId);
    if (!existing || existing.deleted_at !== null) {
      return null;
    }
    const domain = syncChatMessageRecordToDomain(existing);
    let summaryObj: Record<string, unknown> = {};
    if (domain.appliedSummaryJson) {
      try {
        const parsed = JSON.parse(domain.appliedSummaryJson);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          summaryObj = { ...(parsed as Record<string, unknown>) };
        }
      } catch {
        summaryObj = {};
      }
    }
    summaryObj.undone = undone;
    if (undone && partialSkippedCount !== undefined && partialSkippedCount > 0) {
      summaryObj.partialUndoSkippedCount = partialSkippedCount;
    } else if (!undone) {
      delete summaryObj.partialUndoSkippedCount;
    }
    const updatedAt = nextMonotonicTimestamp(this.now(), domain.updatedAt);
    return {
      ...domain,
      appliedSummaryJson: JSON.stringify(summaryObj),
      updatedAt,
    };
  }

  private remapStacksForWorkspace(
    workspaceId: string,
    nodeIdMap: Readonly<Record<string, string>>,
    edgeIdMap: Readonly<Record<string, string>>,
    postState: GraphOpsState,
  ): void {
    const undoStack = this.undoStacks.get(workspaceId);
    if (undoStack && undoStack.length > 0) {
      this.undoStacks.set(
        workspaceId,
        undoStack.map((entry) =>
          remapBrainstormTurnUndoEntry(entry, nodeIdMap, edgeIdMap, { postState }),
        ),
      );
    }
    const redoStack = this.redoStacks.get(workspaceId);
    if (redoStack && redoStack.length > 0) {
      this.redoStacks.set(
        workspaceId,
        redoStack.map((entry) =>
          remapBrainstormTurnUndoEntry(entry, nodeIdMap, edgeIdMap, { postState }),
        ),
      );
    }
  }

  /**
   * Atomically undoes the latest (or specified `turnId`) Brainstorm turn for `workspaceId`,
   * enforcing `skipExternallyModified: true`, tombstone-safe fresh UUID allocation, stack-wide
   * ID/timestamp remapping, `applied_summary_json.undone = true`, and 1 atomic sync push.
   */
  async undoTurn(workspaceId: string, turnId?: string): Promise<BrainstormUndoRedoOutcome | null> {
    if (this.activeTurns.has(workspaceId)) {
      return null;
    }
    const stack = this.undoStacks.get(workspaceId);
    if (!stack || stack.length === 0) {
      return null;
    }

    const idx =
      turnId !== undefined ? stack.findIndex((e) => e.turnId === turnId) : stack.length - 1;
    if (idx < 0) {
      return null;
    }
    const [entry] = stack.splice(idx, 1);
    if (!entry) {
      return null;
    }

    const beforeGraph = this.getWorkspaceGraph(workspaceId) ?? { nodes: [], edges: [] };
    const beforeState: GraphOpsState = {
      workspaceId,
      nodes: beforeGraph.nodes,
      edges: beforeGraph.edges,
    };

    const undoResult = undoBrainstormTurn(beforeState, entry, {
      now: this.now,
      generateId: (prefix) => this.generateId(prefix),
      skipExternallyModified: true,
    });

    this.applyWorkspaceGraph(workspaceId, {
      nodes: undoResult.state.nodes,
      edges: undoResult.state.edges,
    });

    // Remap all remaining entries on BOTH undoStack and redoStack before pushing new redoEntry
    this.remapStacksForWorkspace(
      workspaceId,
      undoResult.restoredNodeIdMap,
      undoResult.restoredEdgeIdMap,
      undoResult.state,
    );

    const redoStack = this.redoStacks.get(workspaceId) ?? [];
    redoStack.push(undoResult.redoEntry);
    this.redoStacks.set(workspaceId, redoStack);

    const { changedNodes, changedEdges } = diffGraphEntities(beforeGraph, {
      nodes: undoResult.state.nodes,
      edges: undoResult.state.edges,
    });
    const updatedChatMsg = await this.updateChatMessageUndoneFlag(
      entry.chatMessageId,
      true,
      undoResult.skippedModifiedNodeIds.length,
    );

    await this.persistGraphDeltaAndChat(
      changedNodes,
      changedEdges,
      updatedChatMsg ? [updatedChatMsg] : [],
    );

    this.emit({
      type: "turn_undone",
      workspaceId,
      turnId: entry.turnId,
      ...(entry.chatMessageId !== undefined ? { chatMessageId: entry.chatMessageId } : {}),
      undoResult,
    });

    return {
      workspaceId,
      turnId: entry.turnId,
      ...(entry.chatMessageId !== undefined ? { chatMessageId: entry.chatMessageId } : {}),
      partial: undoResult.partial,
      skippedModifiedNodeIds: undoResult.skippedModifiedNodeIds,
      nodeIdMap: undoResult.restoredNodeIdMap,
      edgeIdMap: undoResult.restoredEdgeIdMap,
    };
  }

  /**
   * Atomically redoes the latest (or specified `turnId`) undone Brainstorm turn for `workspaceId`,
   * enforcing `skipExternallyModified: true`, tombstone-safe fresh UUID allocation, stack-wide
   * ID/timestamp remapping, `applied_summary_json.undone = false`, and 1 atomic sync push.
   */
  async redoTurn(workspaceId: string, turnId?: string): Promise<BrainstormUndoRedoOutcome | null> {
    if (this.activeTurns.has(workspaceId)) {
      return null;
    }
    const redoStack = this.redoStacks.get(workspaceId);
    if (!redoStack || redoStack.length === 0) {
      return null;
    }

    const idx =
      turnId !== undefined ? redoStack.findIndex((e) => e.turnId === turnId) : redoStack.length - 1;
    if (idx < 0) {
      return null;
    }
    const [redoEntry] = redoStack.splice(idx, 1);
    if (!redoEntry) {
      return null;
    }

    const beforeGraph = this.getWorkspaceGraph(workspaceId) ?? { nodes: [], edges: [] };
    const beforeState: GraphOpsState = {
      workspaceId,
      nodes: beforeGraph.nodes,
      edges: beforeGraph.edges,
    };

    const redoResult = redoBrainstormTurn(beforeState, redoEntry, {
      now: this.now,
      generateId: (prefix) => this.generateId(prefix),
      skipExternallyModified: true,
    });

    this.applyWorkspaceGraph(workspaceId, {
      nodes: redoResult.state.nodes,
      edges: redoResult.state.edges,
    });

    this.remapStacksForWorkspace(
      workspaceId,
      redoResult.redoNodeIdMap,
      redoResult.redoEdgeIdMap,
      redoResult.state,
    );

    const undoStack = this.undoStacks.get(workspaceId) ?? [];
    undoStack.push(redoResult.undoEntry);
    this.undoStacks.set(workspaceId, undoStack);

    const { changedNodes, changedEdges } = diffGraphEntities(beforeGraph, {
      nodes: redoResult.state.nodes,
      edges: redoResult.state.edges,
    });
    const updatedChatMsg = await this.updateChatMessageUndoneFlag(redoEntry.chatMessageId, false);

    await this.persistGraphDeltaAndChat(
      changedNodes,
      changedEdges,
      updatedChatMsg ? [updatedChatMsg] : [],
    );

    this.emit({
      type: "turn_redone",
      workspaceId,
      turnId: redoEntry.turnId,
      ...(redoEntry.chatMessageId !== undefined ? { chatMessageId: redoEntry.chatMessageId } : {}),
      redoResult,
    });

    return {
      workspaceId,
      turnId: redoEntry.turnId,
      ...(redoEntry.chatMessageId !== undefined ? { chatMessageId: redoEntry.chatMessageId } : {}),
      partial: redoResult.partial,
      skippedModifiedNodeIds: redoResult.skippedModifiedNodeIds,
      nodeIdMap: redoResult.redoNodeIdMap,
      edgeIdMap: redoResult.redoEdgeIdMap,
    };
  }
}
