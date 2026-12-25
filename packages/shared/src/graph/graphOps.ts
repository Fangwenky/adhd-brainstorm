import {
  type BrainstormDiagnosticReason,
  type GraphOp,
  MAX_EDGE_LABEL_CHARS,
  MAX_TIMELINE_ITEM_TITLE_CHARS,
  MAX_TIMELINE_ITEMS_PER_OP,
  sanitizeAiTableData,
} from "../model/brainstormStream.js";
import {
  AI_META_BOUNDS,
  type AiNodeMeta,
  type CanvasEdge,
  type CanvasEdgeKind,
  type CanvasNode,
  createCanvasEdge,
  createNoteNode,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  deriveSummary,
  isNoteLikeKind,
  MAX_NODE_SOURCE_CITATIONS,
  type NodeSourceCitation,
  normalizeVisibleNodeKind,
  sanitizeNodeSourceCitations,
  summarizeTableData,
  summarizeTimelineTasks,
  type TableData,
  type TimelineTask,
  type TimelineTaskItem,
  type TimelineTaskNode,
} from "../schema/domain.js";
import { nextMonotonicTimestamp } from "../sync/protocol.js";
import { wouldCreateCycle } from "./context.js";
import { convertNodeKind, parseMarkdownTable } from "./convert.js";
import { clampUtf16Safe } from "./tableClamp.js";

export type { GraphOp };

export interface GraphOpsState {
  readonly workspaceId: string;
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
}

export type GraphOpSkipReason =
  | "not_found"
  | "busy"
  | "cycle"
  | "self_loop"
  | "duplicate"
  | "invalid_op"
  | BrainstormDiagnosticReason;

export interface GraphOpSkippedEntry {
  readonly op?: GraphOp;
  readonly reason: GraphOpSkipReason;
  readonly targetId?: string;
  readonly detail?: string;
  readonly rawLine?: string;
}

export type BrainstormDiffSymbol = "+" | "↻" | "~" | "−";

export interface BrainstormDiffEntry {
  readonly symbol: BrainstormDiffSymbol;
  readonly description: string;
  readonly nodeId: string;
  readonly secondaryNodeId?: string;
  readonly deleted?: boolean;
}

export interface BrainstormLayoutRequest {
  readonly scope: "workspace" | "group";
  readonly rootNodeId?: string;
}

export type BrainstormStepStatus =
  | "pending"
  | "running"
  | "done"
  | "partial"
  | "skipped"
  | "retrying";

export type BrainstormStepReasonCode =
  | "truncated"
  | "malformed"
  | "busy"
  | "intent_drift"
  | "stalled"
  | "all_skipped"
  | "aborted"
  | "error"
  | "max_steps"
  | "timeout";

export interface BrainstormStepSummary {
  readonly step: number;
  readonly id?: string;
  readonly goal: string;
  readonly status?: BrainstormStepStatus;
  readonly reasonCode?: BrainstormStepReasonCode;
  readonly reasonText?: string;
  readonly targetNodeIds?: readonly string[];
  readonly createdNodes: number;
  readonly updatedNodes: number;
  readonly createdEdges: number;
  readonly deletedNodes?: number;
  readonly deletedEdges?: number;
  readonly skippedOps: number;
  readonly finishReason: "stop" | "length" | "aborted";
}

export interface BrainstormRemainingTarget {
  readonly nodeId: string;
  readonly title: string;
}

export type BrainstormSuggestedActionKind =
  | "continue_expand"
  | "retry_failed"
  | "fill_content"
  | "add_cross_links";

export interface BrainstormSuggestedAction {
  readonly kind: BrainstormSuggestedActionKind;
  readonly label: string;
  readonly prompt: string;
  readonly primary: boolean;
  readonly targetNodeIds?: readonly string[];
}

export interface BrainstormAppliedSummary {
  readonly createdNodes: number;
  readonly updatedNodes: number;
  readonly deletedNodes: number;
  readonly createdEdges: number;
  readonly deletedEdges: number;
  readonly skippedOps: number;
  readonly entries: readonly BrainstormDiffEntry[];
  readonly affectedNodeIds: readonly string[];
  readonly skipped: readonly GraphOpSkippedEntry[];
  readonly layoutRequest?: BrainstormLayoutRequest;
  readonly undone?: boolean;
  readonly partialUndoSkippedCount?: number;
  readonly stepsCompleted?: number;
  readonly stepsPlanned?: number;
  readonly truncated?: boolean;
  readonly intentDriftDetected?: boolean;
  readonly remainingTargets?: readonly BrainstormRemainingTarget[];
  readonly stepSummaries?: readonly BrainstormStepSummary[];
  readonly factSummary?: string;
  readonly honestSupplement?: string;
  readonly suggestedNextActions?: readonly BrainstormSuggestedAction[];
}

export interface BrainstormTurnUndoEntry {
  readonly turnId: string;
  readonly chatMessageId?: string;
  readonly workspaceId: string;
  readonly appliedAt: number;
  /** Real IDs of nodes created in this turn. */
  readonly createdNodeIds: readonly string[];
  /** Real IDs of edges created in this turn. */
  readonly createdEdgeIds: readonly string[];
  /** Post-turn snapshots of nodes created in this turn (used for lossless tombstone-safe redo). */
  readonly createdNodesSnapshot: Readonly<Record<string, CanvasNode>>;
  /** Post-turn snapshots of edges created in this turn (used for lossless tombstone-safe redo). */
  readonly createdEdgesSnapshot: Readonly<Record<string, CanvasEdge>>;
  /** Pre-turn snapshots of pre-existing nodes modified during this turn. */
  readonly previousNodes: Readonly<Record<string, CanvasNode>>;
  /** Post-turn snapshots of pre-existing nodes modified during this turn. */
  readonly afterNodes: Readonly<Record<string, CanvasNode>>;
  /** Pre-turn snapshots of pre-existing edges modified during this turn. */
  readonly previousEdges: Readonly<Record<string, CanvasEdge>>;
  /** Post-turn snapshots of pre-existing edges modified during this turn. */
  readonly afterEdges: Readonly<Record<string, CanvasEdge>>;
  /** Pre-turn snapshots of pre-existing nodes soft-deleted during this turn. */
  readonly deletedNodes: readonly CanvasNode[];
  /** Pre-turn snapshots of pre-existing edges soft-deleted during this turn. */
  readonly deletedEdges: readonly CanvasEdge[];
  /** Pre-turn pinned states for nodes whose pinned state changed in this turn. */
  readonly previousPinned?: Readonly<Record<string, boolean>>;
  /** Post-turn pinned states for nodes whose pinned state changed in this turn. */
  readonly afterPinned?: Readonly<Record<string, boolean>>;
}

export interface RemapBrainstormTurnUndoEntryOptions {
  /**
   * Optional post-operation state from an intermediate `undoBrainstormTurn` or `redoBrainstormTurn`.
   * When provided, syncs expected baseline `updatedAt` timestamps on matching nodes and edges
   * (both newly remapped and in-place restored/re-applied items) without relaxing external-edit
   * protection for any subsequent manual edits.
   */
  readonly postState?: GraphOpsState;
}

export interface ExecuteGraphOpsOptions {
  readonly turnId?: string;
  readonly chatMessageId?: string;
  readonly aliasToRealId?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
  readonly busyIds?: ReadonlySet<string>;
  readonly now?: () => number;
  readonly generateId?: (prefix: "node" | "edge" | "item") => string;
  readonly defaultModel?: string;
  readonly defaultProviderId?: string;
}

export interface ExecuteGraphOpsResult {
  readonly state: GraphOpsState;
  readonly summary: BrainstormAppliedSummary;
  readonly undoEntry: BrainstormTurnUndoEntry;
  readonly tempIdToRealId: Readonly<Record<string, string>>;
  readonly touchedNodeIds: readonly string[];
  readonly touchedEdgeIds: readonly string[];
}

export interface ApplySingleOpResult {
  readonly state: GraphOpsState;
  readonly applied: boolean;
  readonly skipped?: GraphOpSkippedEntry;
  readonly createdNodeIds: readonly string[];
  readonly updatedNodeIds: readonly string[];
  readonly deletedNodeIds: readonly string[];
  readonly createdEdgeIds: readonly string[];
  readonly deletedEdgeIds: readonly string[];
}

export interface UpdateAliasMapOptions {
  /** Reset step-scoped `tempId` bindings when advancing to a new step (default true). */
  readonly resetTempIds?: boolean;
}

export interface BrainstormTurnContext {
  apply(state: GraphOpsState, op: GraphOp): ApplySingleOpResult;
  finalize(finalState: GraphOpsState): ExecuteGraphOpsResult;
  getSummary(): BrainstormAppliedSummary;
  getTempIdMap(): Readonly<Record<string, string>>;
  updateAliasMap(
    aliasToRealId: Readonly<Record<string, string>> | ReadonlyMap<string, string>,
    options?: UpdateAliasMapOptions,
  ): void;
}

export interface UndoBrainstormTurnOptions {
  readonly now?: () => number;
  readonly generateId?: (prefix: "node" | "edge") => string;
  /**
   * When true (default), skips restoring/deleting nodes that were modified externally
   * after the turn completed (`current.updatedAt > expectedAfter.updatedAt`).
   */
  readonly skipExternallyModified?: boolean;
}

export interface UndoBrainstormTurnResult {
  readonly state: GraphOpsState;
  /** Mapping from tombstoned pre-turn node IDs to freshly allocated UUIDs. */
  readonly restoredNodeIdMap: Readonly<Record<string, string>>;
  /** Mapping from tombstoned pre-turn edge IDs to freshly allocated UUIDs. */
  readonly restoredEdgeIdMap: Readonly<Record<string, string>>;
  readonly skippedModifiedNodeIds: readonly string[];
  readonly partial: boolean;
  /** Pinned-state updates restored by this undo operation (keyed by active node ID). */
  readonly pinnedUpdates?: Readonly<Record<string, boolean>>;
  /** Ready-to-use redo token incorporating fresh restored UUID mappings. */
  readonly redoEntry: BrainstormTurnUndoEntry;
}

export interface RedoBrainstormTurnOptions {
  readonly now?: () => number;
  readonly generateId?: (prefix: "node" | "edge") => string;
  readonly skipExternallyModified?: boolean;
}

export interface RedoBrainstormTurnResult {
  readonly state: GraphOpsState;
  /** Mapping from previously tombstoned created node IDs to freshly allocated redo UUIDs. */
  readonly redoNodeIdMap: Readonly<Record<string, string>>;
  /** Mapping from previously tombstoned created edge IDs to freshly allocated redo UUIDs. */
  readonly redoEdgeIdMap: Readonly<Record<string, string>>;
  readonly skippedModifiedNodeIds: readonly string[];
  readonly partial: boolean;
  /** Pinned-state updates re-applied by this redo operation (keyed by active/remapped node ID). */
  readonly pinnedUpdates?: Readonly<Record<string, boolean>>;
  /** Fresh undo entry allowing repeated undo -> redo -> undo chains cleanly. */
  readonly undoEntry: BrainstormTurnUndoEntry;
}

let fallbackIdCounter = 0;

function defaultGenerateId(prefix: "node" | "edge" | "item" | "turn"): string {
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.randomUUID === "function") {
    return `${prefix}_${webCrypto.randomUUID()}`;
  }
  fallbackIdCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${fallbackIdCounter.toString(36)}`;
}

function cloneNode(node: CanvasNode): CanvasNode {
  return structuredClone(node);
}

function cloneEdge(edge: CanvasEdge): CanvasEdge {
  return { ...edge };
}

function lookupAlias(
  aliasMap: Readonly<Record<string, string>> | ReadonlyMap<string, string> | undefined,
  rawId: string,
): string | undefined {
  if (!aliasMap) {
    return undefined;
  }
  if (aliasMap instanceof Map) {
    return aliasMap.get(rawId);
  }
  const record = aliasMap as Readonly<Record<string, string>>;
  return Object.hasOwn(record, rawId) ? record[rawId] : undefined;
}

function sanitizeEdgeLabel(label: string | undefined): string {
  if (!label) {
    return "";
  }
  return clampUtf16Safe(label.replace(/[\r\n]+/g, " ").trim(), MAX_EDGE_LABEL_CHARS).trim();
}

function mergeKeyPoints(
  existing: readonly string[] | undefined,
  incoming: readonly string[],
  mode: "replace" | "append",
): string[] {
  const cleanedIncoming = incoming
    .map((point) => point.trim())
    .filter((point) => point.length > 0)
    .map((point) => clampUtf16Safe(point, AI_META_BOUNDS.maxKeyPointChars));
  if (mode === "replace" || !existing || existing.length === 0) {
    return cleanedIncoming.slice(0, AI_META_BOUNDS.maxKeyPoints);
  }
  const merged: string[] = [...existing];
  const seen = new Set(merged.map((p) => p.toLowerCase()));
  for (const point of cleanedIncoming) {
    if (merged.length >= AI_META_BOUNDS.maxKeyPoints) {
      break;
    }
    const key = point.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(point);
    }
  }
  return merged;
}

const FORBIDDEN_TEMP_IDS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

const BRACKET_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["[", "]"],
  ["(", ")"],
  ["（", "）"],
  ["【", "】"],
];

export function normalizeNodeIdAlias(raw: string): string {
  let s = raw.trim();
  // 1. Strip optional leading list prefixes (`- `, `* `) and leading `@` / `#`.
  let changed = true;
  while (changed && s.length > 0) {
    changed = false;
    const listStripped = s.replace(/^[-*]\s+/, "");
    if (listStripped !== s) {
      s = listStripped.trim();
      changed = true;
      continue;
    }
    if (s.startsWith("@") || s.startsWith("#")) {
      s = s.slice(1).trim();
      changed = true;
    }
  }
  if (s.length === 0) {
    return "";
  }

  // 2. Paired bracket prefix (`[...]`, `(...)`, `（...）`, `【...】`): extract inner content
  //    of the first paired bracket and strip anything from the first `|` onward.
  for (const [open, close] of BRACKET_PAIRS) {
    if (s.startsWith(open)) {
      const closeIdx = s.indexOf(close, open.length);
      if (closeIdx > open.length) {
        let inner = s.slice(open.length, closeIdx).trim();
        while (inner.startsWith("@") || inner.startsWith("#")) {
          inner = inner.slice(1).trim();
        }
        const pipeIdx = inner.indexOf("|");
        if (pipeIdx > 0) {
          inner = inner.slice(0, pipeIdx).trim();
        }
        return inner;
      }
    }
  }

  // 3. Otherwise strip from the first `|` onward; if it matches a short-alias or tempId prefix
  //    followed by a separator (`N2: 标题`, `N2 标题`, `t1 - 标题`), extract group 1.
  const pipeIdx = s.indexOf("|");
  if (pipeIdx > 0) {
    s = s.slice(0, pipeIdx).trim();
  }
  const shortAliasMatch = /^((?:N|t)\d+)(?:\s*[:：\-—]|\s+)/i.exec(s);
  if (shortAliasMatch?.[1]) {
    return shortAliasMatch[1];
  }
  return s;
}

function collapseTitleWhitespace(title: string): string {
  return title
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSiblingTitle(title: string): string {
  return collapseTitleWhitespace(title).toLowerCase();
}

function areStringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const arrA = a ?? [];
  const arrB = b ?? [];
  if (arrA.length !== arrB.length) {
    return false;
  }
  for (let i = 0; i < arrA.length; i += 1) {
    if (arrA[i] !== arrB[i]) {
      return false;
    }
  }
  return true;
}

function mergeNodeSources(
  existing: readonly NodeSourceCitation[] | undefined,
  incoming: readonly NodeSourceCitation[],
  mode: "replace" | "append",
): NodeSourceCitation[] {
  const sanitizedIncoming = sanitizeNodeSourceCitations(incoming);
  if (mode === "replace" || !existing || existing.length === 0) {
    return sanitizedIncoming.slice(0, MAX_NODE_SOURCE_CITATIONS);
  }
  const base = sanitizeNodeSourceCitations(existing);
  const seen = new Set(base.map((s) => s.url));
  const merged: NodeSourceCitation[] = [...base];
  for (const citation of sanitizedIncoming) {
    if (merged.length >= MAX_NODE_SOURCE_CITATIONS) {
      break;
    }
    if (!seen.has(citation.url)) {
      seen.add(citation.url);
      merged.push(citation);
    }
  }
  return merged;
}

function areSourcesEqual(
  a: readonly NodeSourceCitation[] | undefined,
  b: readonly NodeSourceCitation[] | undefined,
): boolean {
  const arrA = a ?? [];
  const arrB = b ?? [];
  if (arrA.length !== arrB.length) {
    return false;
  }
  return JSON.stringify(arrA) === JSON.stringify(arrB);
}

function isTableDataEqual(a: TableData | undefined, b: TableData | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

function buildTimelineItemsFromOp(
  inputs: ReadonlyArray<{
    title: string;
    status?: "todo" | "doing" | "done";
    priority?: "low" | "medium" | "high";
  }>,
  generateId: (prefix: "node" | "edge" | "item") => string,
): TimelineTaskItem[] {
  const sanitized = inputs
    .map((item) => ({
      ...item,
      title: clampUtf16Safe(item.title.trim(), MAX_TIMELINE_ITEM_TITLE_CHARS),
    }))
    .filter((item) => item.title.length > 0)
    .slice(0, MAX_TIMELINE_ITEMS_PER_OP);
  const count = sanitized.length;
  if (count === 0) {
    return [];
  }
  const slot = Math.min(0.25, 0.9 / count);
  return sanitized.map((item, idx) => {
    const startRatio = Math.min(0.9, (idx / count) * 0.85);
    const endRatio = Math.min(1, startRatio + Math.max(0.1, slot));
    return createTimelineTaskItem({
      id: generateId("item"),
      title: item.title,
      status: item.status ?? "todo",
      priority: item.priority ?? "medium",
      startRatio,
      endRatio,
    });
  });
}

function remapNodeParentAndSelection(
  node: CanvasNode,
  idMap: Readonly<Record<string, string>>,
  nowMs: number,
): CanvasNode | null {
  const mappedParent =
    node.parentId !== null && Object.hasOwn(idMap, node.parentId)
      ? (idMap[node.parentId] ?? node.parentId)
      : node.parentId;

  const existingSelection = node.sourceSelection;
  const mappedSelection =
    existingSelection !== undefined &&
    existingSelection !== null &&
    Object.hasOwn(idMap, existingSelection.sourceNodeId)
      ? {
          ...existingSelection,
          sourceNodeId: idMap[existingSelection.sourceNodeId] ?? existingSelection.sourceNodeId,
        }
      : existingSelection;

  if (mappedParent === node.parentId && mappedSelection === existingSelection) {
    return null;
  }

  return {
    ...cloneNode(node),
    parentId: mappedParent,
    ...(mappedSelection !== undefined ? { sourceSelection: mappedSelection } : {}),
    updatedAt: nextMonotonicTimestamp(nowMs, node.updatedAt),
  } as CanvasNode;
}

/**
 * Creates a stateful per-turn execution context that can apply ops incrementally during streaming
 * (`apply()`) and produce the final receipt summary + lossless atomic undo entry (`finalize()`).
 */
export function createBrainstormTurnExecutor(
  workspaceId: string,
  options: ExecuteGraphOpsOptions = {},
): BrainstormTurnContext {
  const turnId = options.turnId ?? defaultGenerateId("turn");
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? defaultGenerateId;
  const busyIds = options.busyIds ?? new Set<string>();
  const defaultModel = options.defaultModel ?? "";
  const defaultProviderId = options.defaultProviderId ?? "brainstorm";
  let currentAliasMap: Readonly<Record<string, string>> | ReadonlyMap<string, string> | undefined =
    options.aliasToRealId;

  const tempIdToRealId = new Map<string, string>();
  const createdNodeIds: string[] = [];
  const createdNodeIdSet = new Set<string>();
  const createdEdgeIds: string[] = [];
  const createdEdgeIdSet = new Set<string>();

  const previousNodes: Record<string, CanvasNode> = {};
  const previousEdges: Record<string, CanvasEdge> = {};
  const deletedNodesMap = new Map<string, CanvasNode>();
  const deletedEdgesMap = new Map<string, CanvasEdge>();

  let createdNodesCount = 0;
  let updatedNodesCount = 0;
  let deletedNodesCount = 0;
  let createdEdgesCount = 0;
  let deletedEdgesCount = 0;

  const diffEntries: BrainstormDiffEntry[] = [];
  const affectedNodeIdSet = new Set<string>();
  const touchedNodeIdSet = new Set<string>();
  const touchedEdgeIdSet = new Set<string>();
  const skippedEntries: GraphOpSkippedEntry[] = [];
  let layoutRequest: BrainstormLayoutRequest | undefined;

  const recordPreExistingNodeBeforeMutation = (node: CanvasNode): void => {
    if (createdNodeIdSet.has(node.id)) {
      return;
    }
    if (!Object.hasOwn(previousNodes, node.id)) {
      previousNodes[node.id] = cloneNode(node);
    }
  };

  const recordPreExistingEdgeBeforeMutation = (edge: CanvasEdge): void => {
    if (createdEdgeIdSet.has(edge.id)) {
      return;
    }
    if (!Object.hasOwn(previousEdges, edge.id)) {
      previousEdges[edge.id] = cloneEdge(edge);
    }
  };

  const recordPreExistingNodeBeforeDelete = (node: CanvasNode): void => {
    if (createdNodeIdSet.has(node.id)) {
      return;
    }
    if (!deletedNodesMap.has(node.id)) {
      // Preserve the pre-turn state if this node was modified earlier in the same turn before deletion!
      const original = Object.hasOwn(previousNodes, node.id) ? previousNodes[node.id] : undefined;
      deletedNodesMap.set(node.id, cloneNode(original ?? node));
      delete previousNodes[node.id];
    }
  };

  const recordPreExistingEdgeBeforeDelete = (edge: CanvasEdge): void => {
    if (createdEdgeIdSet.has(edge.id)) {
      return;
    }
    if (!deletedEdgesMap.has(edge.id)) {
      const original = Object.hasOwn(previousEdges, edge.id) ? previousEdges[edge.id] : undefined;
      deletedEdgesMap.set(edge.id, cloneEdge(original ?? edge));
      delete previousEdges[edge.id];
    }
  };

  const resolveActiveNodeId = (
    rawId: string,
    nodeById: ReadonlyMap<string, CanvasNode>,
  ): string | null => {
    const trimmed = rawId.trim();
    if (trimmed.length === 0 || FORBIDDEN_TEMP_IDS.has(trimmed)) {
      return null;
    }

    const candidates: string[] = [trimmed];
    const normalized = normalizeNodeIdAlias(trimmed);
    if (normalized.length > 0 && normalized !== trimmed && !FORBIDDEN_TEMP_IDS.has(normalized)) {
      candidates.push(normalized);
    }

    for (const key of candidates) {
      let candidate: string | undefined;
      if (tempIdToRealId.has(key)) {
        candidate = tempIdToRealId.get(key);
      } else {
        const aliased = lookupAlias(currentAliasMap, key);
        candidate = aliased ?? key;
      }
      if (candidate) {
        const found = nodeById.get(candidate);
        if (found && found.deletedAt === null) {
          return found.id;
        }
      }
    }

    // Fallback unique-title resolution: exact whitespace-collapsed title match against active non-deleted nodes.
    // Resolves ONLY when EXACTLY ONE active node matches (never guesses on 0 or >=2 matches).
    const normalizedTrimmedTitle = collapseTitleWhitespace(trimmed);
    if (normalizedTrimmedTitle.length === 0) {
      return null;
    }
    let uniqueTitleMatchId: string | null = null;
    for (const node of nodeById.values()) {
      if (node.deletedAt !== null) {
        continue;
      }
      if (collapseTitleWhitespace(node.title) === normalizedTrimmedTitle) {
        if (uniqueTitleMatchId !== null) {
          return null;
        }
        uniqueTitleMatchId = node.id;
      }
    }
    return uniqueTitleMatchId;
  };

  const makeSkipped = (
    state: GraphOpsState,
    op: GraphOp,
    reason: GraphOpSkipReason,
    targetId?: string,
    detail?: string,
  ): ApplySingleOpResult => {
    const entry: GraphOpSkippedEntry = {
      op,
      reason,
      ...(targetId !== undefined ? { targetId } : {}),
      ...(detail !== undefined ? { detail } : {}),
    };
    skippedEntries.push(entry);
    return {
      state,
      applied: false,
      skipped: entry,
      createdNodeIds: [],
      updatedNodeIds: [],
      deletedNodeIds: [],
      createdEdgeIds: [],
      deletedEdgeIds: [],
    };
  };

  const apply = (state: GraphOpsState, op: GraphOp): ApplySingleOpResult => {
    // Copy-on-write: shallow-copy arrays and only clone individual nodes/edges when mutated.
    const nextNodes: CanvasNode[] = [...state.nodes];
    const nextEdges: CanvasEdge[] = [...state.edges];
    const nodeById = new Map<string, CanvasNode>();
    const nodeIdxById = new Map<string, number>();
    for (let i = 0; i < nextNodes.length; i += 1) {
      const n = nextNodes[i];
      if (n) {
        nodeById.set(n.id, n);
        nodeIdxById.set(n.id, i);
      }
    }

    const opCreatedNodeIds: string[] = [];
    const opUpdatedNodeIds: string[] = [];
    const opDeletedNodeIds: string[] = [];
    const opCreatedEdgeIds: string[] = [];
    const opDeletedEdgeIds: string[] = [];

    const commitState = (): GraphOpsState => ({
      workspaceId: state.workspaceId || workspaceId,
      nodes: nextNodes,
      edges: nextEdges,
    });

    const replaceNode = (updated: CanvasNode): void => {
      const idx = nodeIdxById.get(updated.id);
      if (idx !== undefined) {
        nextNodes[idx] = updated;
        nodeById.set(updated.id, updated);
      }
    };

    switch (op.op) {
      case "create_node": {
        let resolvedParentId: string | null = null;
        if (op.parentId !== undefined && op.parentId !== null) {
          const foundParent = resolveActiveNodeId(op.parentId, nodeById);
          if (!foundParent) {
            return makeSkipped(
              state,
              op,
              "not_found",
              op.parentId,
              `Parent node '${op.parentId}' does not exist or is deleted`,
            );
          }
          resolvedParentId = foundParent;
        }

        // Same-parent deduplication merge: if an active sibling with the same normalized non-empty
        // title AND matching visible node kind already exists under `resolvedParentId`, merge into
        // it as an append update instead of spawning a duplicate twin.
        const requestedVisibleKind = normalizeVisibleNodeKind(op.kind ?? "note");
        const normalizedNewTitle = normalizeSiblingTitle(op.title);
        const dupNode =
          normalizedNewTitle.length > 0
            ? nextNodes.find(
                (n) =>
                  n.deletedAt === null &&
                  n.parentId === resolvedParentId &&
                  normalizeVisibleNodeKind(n.kind) === requestedVisibleKind &&
                  normalizeSiblingTitle(n.title) === normalizedNewTitle,
              )
            : undefined;
        if (dupNode) {
          if (busyIds.has(dupNode.id)) {
            return makeSkipped(
              state,
              op,
              "busy",
              dupNode.id,
              "Duplicate sibling node is currently busy/edited",
            );
          }

          let validatedDupTable: TableData | undefined;
          if (dupNode.kind === "table") {
            if (op.table !== undefined) {
              const sanitized = sanitizeAiTableData(op.table);
              if (sanitized === null) {
                return makeSkipped(
                  state,
                  op,
                  "invalid_op",
                  dupNode.id,
                  "create_node dedup merge 'table' failed TableData schema, non-empty columns, or 256 KiB cap validation",
                );
              }
              validatedDupTable = sanitized;
            } else if (op.content && op.content.trim().length > 0) {
              const parsedGfm = parseMarkdownTable(op.content);
              if (parsedGfm !== null) {
                const sanitized = sanitizeAiTableData(parsedGfm);
                if (sanitized !== null) {
                  validatedDupTable = sanitized;
                }
              }
            }
          }

          // Bind op.tempId -> dupNode.id BEFORE zero-delta check so subsequent child/connect ops
          // in the same turn always chain cleanly even when the dedup merge is a zero-delta no-op!
          if (op.tempId !== undefined) {
            const trimmedTempId = op.tempId.trim();
            const collidesWithAlias = lookupAlias(currentAliasMap, trimmedTempId) !== undefined;
            const existingByTemp = nodeById.get(trimmedTempId);
            const collidesWithActiveReal =
              existingByTemp !== undefined && existingByTemp.deletedAt === null;
            if (
              trimmedTempId.length > 0 &&
              !FORBIDDEN_TEMP_IDS.has(trimmedTempId) &&
              !tempIdToRealId.has(trimmedTempId) &&
              !collidesWithAlias &&
              !collidesWithActiveReal
            ) {
              tempIdToRealId.set(trimmedTempId, dupNode.id);
            }
          }

          let nextContent = dupNode.content;
          if (op.content !== undefined && op.content.trim().length > 0) {
            const incomingTrimmed = op.content.trim();
            if (dupNode.content.trim().length === 0) {
              nextContent = op.content;
            } else if (!dupNode.content.includes(incomingTrimmed)) {
              nextContent = `${dupNode.content}\n\n${op.content}`;
            }
          }
          const contentChanged = nextContent !== dupNode.content;

          let nextAiMeta = dupNode.aiMeta ? { ...dupNode.aiMeta } : undefined;
          let keyPointsChanged = false;
          if (
            isNoteLikeKind(dupNode.kind) &&
            op.keyPoints !== undefined &&
            op.keyPoints.length > 0
          ) {
            const mergedPoints = mergeKeyPoints(dupNode.aiMeta?.keyPoints, op.keyPoints, "append");
            if (!areStringArraysEqual(dupNode.aiMeta?.keyPoints, mergedPoints)) {
              keyPointsChanged = true;
              nextAiMeta = {
                providerId: dupNode.aiMeta?.providerId ?? defaultProviderId,
                model: dupNode.aiMeta?.model ?? defaultModel,
                status: dupNode.aiMeta?.status ?? "completed",
                timestampLabel: dupNode.aiMeta?.timestampLabel ?? "",
                ...(dupNode.aiMeta ?? {}),
                keyPoints: mergedPoints,
                keyPointsSource: "stream",
              };
            }
          }

          let sourcesChanged = false;
          if (op.sources !== undefined && op.sources.length > 0) {
            const mergedSources = mergeNodeSources(nextAiMeta?.sources, op.sources, "append");
            if (
              mergedSources.length > 0 &&
              !areSourcesEqual(dupNode.aiMeta?.sources, mergedSources)
            ) {
              sourcesChanged = true;
              nextAiMeta = {
                providerId: nextAiMeta?.providerId ?? defaultProviderId,
                model: nextAiMeta?.model ?? defaultModel,
                status: nextAiMeta?.status ?? "completed",
                timestampLabel: nextAiMeta?.timestampLabel ?? "",
                ...(nextAiMeta ?? {}),
                sources: mergedSources,
              };
            }
          }

          const tableChanged =
            dupNode.kind === "table" &&
            validatedDupTable !== undefined &&
            !isTableDataEqual(dupNode.table, validatedDupTable);
          const nextTable: TableData | undefined = tableChanged
            ? structuredClone(validatedDupTable)
            : dupNode.table;

          let nextTimeline: TimelineTask | undefined;
          let timelineChanged = false;
          if (dupNode.kind === "timeline_task") {
            const timelineDup = dupNode as TimelineTaskNode;
            if (op.timelineItems && op.timelineItems.length > 0) {
              const incomingItems = buildTimelineItemsFromOp(op.timelineItems, generateId);
              const existingItems = timelineDup.timeline.items;
              const seenTitles = new Set(existingItems.map((it) => it.title.trim().toLowerCase()));
              const appended: TimelineTaskItem[] = [...existingItems];
              for (const item of incomingItems) {
                const key = item.title.trim().toLowerCase();
                if (!seenTitles.has(key)) {
                  seenTitles.add(key);
                  appended.push(item);
                }
              }
              timelineChanged = appended.length !== existingItems.length;
              nextTimeline = timelineChanged
                ? {
                    ...timelineDup.timeline,
                    items: appended,
                  }
                : timelineDup.timeline;
            } else {
              nextTimeline = timelineDup.timeline;
            }
          }

          // P1-5: Zero-delta idempotent no-op — do NOT mutate dupNode, bump updatedAt,
          // increment updatedNodesCount, or emit a fake update diff entry!
          if (
            !contentChanged &&
            !keyPointsChanged &&
            !sourcesChanged &&
            !tableChanged &&
            !timelineChanged
          ) {
            return {
              state,
              applied: true,
              createdNodeIds: [],
              updatedNodeIds: [],
              deletedNodeIds: [],
              createdEdgeIds: [],
              deletedEdgeIds: [],
            };
          }

          recordPreExistingNodeBeforeMutation(dupNode);
          const baseDup = cloneNode(dupNode);

          const nextSummary =
            baseDup.kind === "table" && nextTable
              ? summarizeTableData(nextTable)
              : baseDup.kind === "timeline_task" && nextTimeline
                ? summarizeTimelineTasks(nextTimeline.items)
                : isNoteLikeKind(baseDup.kind)
                  ? deriveSummary(nextContent || baseDup.title)
                  : baseDup.summary;

          const mergedDup: CanvasNode = {
            ...baseDup,
            content: nextContent,
            summary: nextSummary,
            ...(nextAiMeta !== undefined ? { aiMeta: nextAiMeta } : {}),
            ...(nextTable !== undefined ? { table: nextTable } : {}),
            ...(nextTimeline !== undefined ? { timeline: nextTimeline } : {}),
            updatedAt: nextMonotonicTimestamp(now(), baseDup.updatedAt),
          } as CanvasNode;

          replaceNode(mergedDup);
          opUpdatedNodeIds.push(dupNode.id);
          touchedNodeIdSet.add(dupNode.id);
          affectedNodeIdSet.add(dupNode.id);
          updatedNodesCount += 1;

          diffEntries.push({
            symbol: "↻",
            description: `${mergedDup.title}（内容）`,
            nodeId: dupNode.id,
          });

          return {
            state: commitState(),
            applied: true,
            createdNodeIds: opCreatedNodeIds,
            updatedNodeIds: opUpdatedNodeIds,
            deletedNodeIds: opDeletedNodeIds,
            createdEdgeIds: opCreatedEdgeIds,
            deletedEdgeIds: opDeletedEdgeIds,
          };
        }

        const ts = now();
        const newNodeId = generateId("node");
        const kind = op.kind ?? "note";
        let newNode: CanvasNode;

        const sanitizedSources =
          op.sources && op.sources.length > 0 ? sanitizeNodeSourceCitations(op.sources) : [];
        const baseSourcesAiMeta: AiNodeMeta | undefined =
          sanitizedSources.length > 0
            ? {
                providerId: defaultProviderId,
                model: defaultModel,
                status: "completed",
                timestampLabel: "",
                sources: sanitizedSources,
              }
            : undefined;

        if (kind === "table") {
          let resolvedTable: TableData | undefined;
          if (op.table !== undefined) {
            const sanitized = sanitizeAiTableData(op.table);
            if (sanitized === null) {
              return makeSkipped(
                state,
                op,
                "invalid_op",
                undefined,
                "create_node 'table' failed TableData schema, non-empty columns, or 256 KiB cap validation",
              );
            }
            resolvedTable = sanitized;
          } else if (op.content && op.content.trim().length > 0) {
            const parsedGfm = parseMarkdownTable(op.content);
            if (parsedGfm !== null) {
              const sanitized = sanitizeAiTableData(parsedGfm);
              if (sanitized !== null) {
                resolvedTable = sanitized;
              }
            }
          }
          newNode = createTableNode({
            id: newNodeId,
            workspaceId: state.workspaceId || workspaceId,
            parentId: resolvedParentId,
            title: op.title,
            content: op.content ?? "",
            ...(resolvedTable !== undefined ? { table: resolvedTable } : {}),
            isRoot: op.isRoot ?? false,
            ...(baseSourcesAiMeta !== undefined ? { aiMeta: baseSourcesAiMeta } : {}),
            createdAt: ts,
            updatedAt: ts,
          });
        } else if (kind === "timeline_task") {
          const items = op.timelineItems
            ? buildTimelineItemsFromOp(op.timelineItems, generateId)
            : [];
          newNode = createTimelineTaskNode({
            id: newNodeId,
            workspaceId: state.workspaceId || workspaceId,
            parentId: resolvedParentId,
            title: op.title,
            content: op.content ?? "",
            isRoot: op.isRoot ?? false,
            ...(baseSourcesAiMeta !== undefined ? { aiMeta: baseSourcesAiMeta } : {}),
            timeline: {
              lane: op.title,
              items,
            },
            createdAt: ts,
            updatedAt: ts,
          });
        } else {
          const hasKeyPoints = op.keyPoints !== undefined && op.keyPoints.length > 0;
          const aiMeta: AiNodeMeta | undefined =
            hasKeyPoints || sanitizedSources.length > 0
              ? {
                  providerId: defaultProviderId,
                  model: defaultModel,
                  status: "completed",
                  timestampLabel: "",
                  ...(hasKeyPoints
                    ? {
                        keyPoints: mergeKeyPoints(undefined, op.keyPoints ?? [], "replace"),
                        keyPointsSource: "stream" as const,
                      }
                    : {}),
                  ...(sanitizedSources.length > 0 ? { sources: sanitizedSources } : {}),
                }
              : undefined;
          newNode = createNoteNode({
            id: newNodeId,
            workspaceId: state.workspaceId || workspaceId,
            parentId: resolvedParentId,
            title: op.title,
            content: op.content ?? "",
            isRoot: op.isRoot ?? false,
            ...(aiMeta ? { aiMeta } : {}),
            createdAt: ts,
            updatedAt: ts,
          });
        }

        if (op.tempId !== undefined) {
          const trimmedTempId = op.tempId.trim();
          const collidesWithAlias = lookupAlias(currentAliasMap, trimmedTempId) !== undefined;
          const existingByTemp = nodeById.get(trimmedTempId);
          const collidesWithActiveReal =
            existingByTemp !== undefined && existingByTemp.deletedAt === null;
          if (
            trimmedTempId.length > 0 &&
            !FORBIDDEN_TEMP_IDS.has(trimmedTempId) &&
            !tempIdToRealId.has(trimmedTempId) &&
            !collidesWithAlias &&
            !collidesWithActiveReal
          ) {
            tempIdToRealId.set(trimmedTempId, newNode.id);
          }
        }

        nextNodes.push(newNode);
        nodeById.set(newNode.id, newNode);
        nodeIdxById.set(newNode.id, nextNodes.length - 1);
        createdNodeIds.push(newNode.id);
        createdNodeIdSet.add(newNode.id);
        opCreatedNodeIds.push(newNode.id);
        touchedNodeIdSet.add(newNode.id);
        affectedNodeIdSet.add(newNode.id);
        createdNodesCount += 1;

        diffEntries.push({
          symbol: "+",
          description: newNode.title,
          nodeId: newNode.id,
        });

        if (resolvedParentId !== null) {
          const edge = createCanvasEdge({
            id: generateId("edge"),
            workspaceId: state.workspaceId || workspaceId,
            sourceNodeId: resolvedParentId,
            targetNodeId: newNode.id,
            kind: "branch",
            label: sanitizeEdgeLabel(op.edgeLabel),
            createdAt: ts,
            updatedAt: ts,
          });
          nextEdges.push(edge);
          createdEdgeIds.push(edge.id);
          createdEdgeIdSet.add(edge.id);
          opCreatedEdgeIds.push(edge.id);
          touchedEdgeIdSet.add(edge.id);
          createdEdgesCount += 1;
        }

        return {
          state: commitState(),
          applied: true,
          createdNodeIds: opCreatedNodeIds,
          updatedNodeIds: opUpdatedNodeIds,
          deletedNodeIds: opDeletedNodeIds,
          createdEdgeIds: opCreatedEdgeIds,
          deletedEdgeIds: opDeletedEdgeIds,
        };
      }

      case "update_node": {
        const targetId = resolveActiveNodeId(op.nodeId, nodeById);
        if (!targetId) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }
        if (busyIds.has(targetId)) {
          return makeSkipped(state, op, "busy", targetId, "Target node is currently busy/edited");
        }
        const existing = nodeById.get(targetId);
        if (!existing) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }

        if (op.title !== undefined && op.title.trim().length === 0) {
          return makeSkipped(
            state,
            op,
            "invalid_op",
            targetId,
            "update_node 'title' must be a non-empty string",
          );
        }

        let validatedTableUpdate: TableData | undefined;
        if (op.table !== undefined) {
          if (existing.kind !== "table") {
            const hasValidSources =
              op.sources !== undefined && sanitizeNodeSourceCitations(op.sources).length > 0;
            const hasValidTimelineItems =
              existing.kind === "timeline_task" &&
              op.timelineItems !== undefined &&
              op.timelineItems.some((item) => item.title.trim().length > 0);
            if (
              op.title === undefined &&
              op.content === undefined &&
              op.keyPoints === undefined &&
              !hasValidSources &&
              !hasValidTimelineItems
            ) {
              return makeSkipped(
                state,
                op,
                "invalid_op",
                targetId,
                `Cannot attach table payload to non-table node of kind '${existing.kind}'`,
              );
            }
          } else {
            const sanitized = sanitizeAiTableData(op.table);
            if (sanitized === null) {
              return makeSkipped(
                state,
                op,
                "invalid_op",
                targetId,
                "update_node 'table' failed TableData schema, non-empty columns, or 256 KiB cap validation",
              );
            }
            validatedTableUpdate = sanitized;
          }
        }

        const mode = op.mode ?? "replace";
        const oldTitle = existing.title;
        const nextTitle = op.title !== undefined ? op.title.trim() : existing.title;
        let nextContent = existing.content;
        if (op.content !== undefined) {
          if (mode === "append") {
            if (op.content.trim().length > 0) {
              nextContent =
                existing.content.trim().length > 0
                  ? `${existing.content}\n\n${op.content}`
                  : op.content;
            }
          } else {
            nextContent = op.content;
          }
        }

        const titleChanged = nextTitle !== existing.title;
        const contentChanged = nextContent !== existing.content;

        let nextAiMeta = existing.aiMeta ? { ...existing.aiMeta } : undefined;
        let keyPointsChanged = false;
        if (op.keyPoints !== undefined) {
          const mergedPoints = mergeKeyPoints(existing.aiMeta?.keyPoints, op.keyPoints, mode);
          if (!areStringArraysEqual(existing.aiMeta?.keyPoints, mergedPoints)) {
            keyPointsChanged = true;
            nextAiMeta = {
              providerId: existing.aiMeta?.providerId ?? defaultProviderId,
              model: existing.aiMeta?.model ?? defaultModel,
              status: existing.aiMeta?.status ?? "completed",
              timestampLabel: existing.aiMeta?.timestampLabel ?? "",
              ...(existing.aiMeta ?? {}),
              keyPoints: mergedPoints,
              keyPointsSource: "stream",
            };
          }
        }

        let sourcesChanged = false;
        if (op.sources !== undefined) {
          const mergedSources = mergeNodeSources(nextAiMeta?.sources, op.sources, mode);
          if (
            mergedSources.length > 0 &&
            !areSourcesEqual(existing.aiMeta?.sources, mergedSources)
          ) {
            sourcesChanged = true;
            nextAiMeta = {
              providerId: nextAiMeta?.providerId ?? defaultProviderId,
              model: nextAiMeta?.model ?? defaultModel,
              status: nextAiMeta?.status ?? "completed",
              timestampLabel: nextAiMeta?.timestampLabel ?? "",
              ...(nextAiMeta ?? {}),
              sources: mergedSources,
            };
          }
        }

        const tableChanged =
          existing.kind === "table" &&
          validatedTableUpdate !== undefined &&
          !isTableDataEqual(existing.table, validatedTableUpdate);
        const nextTable: TableData | undefined = tableChanged
          ? structuredClone(validatedTableUpdate)
          : existing.table;

        let nextTimeline: TimelineTask | undefined;
        let timelineChanged = false;
        if (existing.kind === "timeline_task") {
          const timelineNode = existing as TimelineTaskNode;
          if (op.timelineItems && op.timelineItems.length > 0) {
            const incomingItems = buildTimelineItemsFromOp(op.timelineItems, generateId);
            if (mode === "replace") {
              nextTimeline = { ...timelineNode.timeline, items: incomingItems };
              timelineChanged =
                JSON.stringify(timelineNode.timeline.items) !== JSON.stringify(incomingItems);
            } else {
              const existingItems = timelineNode.timeline.items;
              const seenTitles = new Set(existingItems.map((it) => it.title.trim().toLowerCase()));
              const appended: TimelineTaskItem[] = [...existingItems];
              for (const item of incomingItems) {
                const key = item.title.trim().toLowerCase();
                if (!seenTitles.has(key)) {
                  seenTitles.add(key);
                  appended.push(item);
                }
              }
              timelineChanged = appended.length !== existingItems.length;
              nextTimeline = timelineChanged
                ? { ...timelineNode.timeline, items: appended }
                : timelineNode.timeline;
            }
          } else {
            nextTimeline = timelineNode.timeline;
          }
        }

        // P1-5: Zero-delta idempotent no-op — do NOT mutate existing, bump updatedAt,
        // increment updatedNodesCount, or emit a fake update diff entry!
        if (
          !titleChanged &&
          !contentChanged &&
          !keyPointsChanged &&
          !sourcesChanged &&
          !tableChanged &&
          !timelineChanged
        ) {
          return {
            state,
            applied: true,
            createdNodeIds: [],
            updatedNodeIds: [],
            deletedNodeIds: [],
            createdEdgeIds: [],
            deletedEdgeIds: [],
          };
        }

        recordPreExistingNodeBeforeMutation(existing);
        const baseExisting = cloneNode(existing);

        const nextSummary =
          baseExisting.kind === "table" && nextTable
            ? summarizeTableData(nextTable)
            : baseExisting.kind === "timeline_task" && nextTimeline
              ? summarizeTimelineTasks(nextTimeline.items)
              : isNoteLikeKind(baseExisting.kind)
                ? deriveSummary(nextContent || nextTitle)
                : baseExisting.summary;

        const updated: CanvasNode = {
          ...baseExisting,
          title: nextTitle,
          content: nextContent,
          summary: nextSummary,
          ...(nextAiMeta !== undefined ? { aiMeta: nextAiMeta } : {}),
          ...(nextTable !== undefined ? { table: nextTable } : {}),
          ...(nextTimeline !== undefined ? { timeline: nextTimeline } : {}),
          updatedAt: nextMonotonicTimestamp(now(), baseExisting.updatedAt),
        } as CanvasNode;

        replaceNode(updated);
        opUpdatedNodeIds.push(targetId);
        touchedNodeIdSet.add(targetId);
        affectedNodeIdSet.add(targetId);
        updatedNodesCount += 1;

        const renamed = op.title !== undefined && nextTitle !== oldTitle;
        diffEntries.push({
          symbol: "↻",
          description: renamed ? `${oldTitle} → ${nextTitle}` : `${nextTitle}（内容）`,
          nodeId: targetId,
        });

        return {
          state: commitState(),
          applied: true,
          createdNodeIds: opCreatedNodeIds,
          updatedNodeIds: opUpdatedNodeIds,
          deletedNodeIds: opDeletedNodeIds,
          createdEdgeIds: opCreatedEdgeIds,
          deletedEdgeIds: opDeletedEdgeIds,
        };
      }

      case "delete_node": {
        const targetId = resolveActiveNodeId(op.nodeId, nodeById);
        if (!targetId) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }
        if (busyIds.has(targetId)) {
          return makeSkipped(state, op, "busy", targetId, "Target node is currently busy/edited");
        }

        const cascade = op.cascade ?? false;
        const idsToDelete = new Set<string>([targetId]);
        const skippedBusyIds = new Set<string>();

        if (cascade) {
          // Traverse active branch edges + parentId children via BFS, deduplicating busy descendants.
          const queue: string[] = [targetId];
          let head = 0;
          while (head < queue.length) {
            const currentId = queue[head];
            head += 1;
            if (!currentId) {
              break;
            }
            for (const edge of nextEdges) {
              if (
                edge.deletedAt === null &&
                edge.kind === "branch" &&
                edge.sourceNodeId === currentId
              ) {
                const child = nodeById.get(edge.targetNodeId);
                if (child && child.deletedAt === null && !idsToDelete.has(child.id)) {
                  if (busyIds.has(child.id)) {
                    skippedBusyIds.add(child.id);
                  } else {
                    idsToDelete.add(child.id);
                    queue.push(child.id);
                  }
                }
              }
            }
            for (const candidate of nextNodes) {
              if (
                candidate.deletedAt === null &&
                candidate.parentId === currentId &&
                !idsToDelete.has(candidate.id)
              ) {
                if (busyIds.has(candidate.id)) {
                  skippedBusyIds.add(candidate.id);
                } else {
                  idsToDelete.add(candidate.id);
                  queue.push(candidate.id);
                }
              }
            }
          }
        } else {
          // Non-cascade delete must detach surviving active children; protect busy children so
          // busy nodes are never mutated and parentId <-> branch edge invariants never break.
          for (const candidate of nextNodes) {
            if (
              candidate.deletedAt === null &&
              candidate.id !== targetId &&
              candidate.parentId === targetId &&
              busyIds.has(candidate.id)
            ) {
              skippedBusyIds.add(candidate.id);
            }
          }
          for (const edge of nextEdges) {
            if (
              edge.deletedAt === null &&
              edge.kind === "branch" &&
              edge.sourceNodeId === targetId &&
              busyIds.has(edge.targetNodeId)
            ) {
              const child = nodeById.get(edge.targetNodeId);
              if (child && child.deletedAt === null) {
                skippedBusyIds.add(child.id);
              }
            }
          }
        }

        if (skippedBusyIds.size > 0) {
          let firstSkipped: GraphOpSkippedEntry | undefined;
          for (const busyChildId of skippedBusyIds) {
            const entry: GraphOpSkippedEntry = {
              op,
              reason: "busy",
              targetId: busyChildId,
              detail: cascade
                ? "Cannot cascade-delete parent while a descendant is busy/edited"
                : "Cannot delete parent while an active child is busy/edited",
            };
            if (!firstSkipped) {
              firstSkipped = entry;
            }
            skippedEntries.push(entry);
          }
          return {
            state,
            applied: false,
            ...(firstSkipped !== undefined ? { skipped: firstSkipped } : {}),
            createdNodeIds: [],
            updatedNodeIds: [],
            deletedNodeIds: [],
            createdEdgeIds: [],
            deletedEdgeIds: [],
          };
        }

        const ts = now();

        // Detach any surviving active children pointing to a deleted parent so no dangling parentId remains.
        for (const candidate of nextNodes) {
          if (
            candidate.deletedAt === null &&
            !idsToDelete.has(candidate.id) &&
            candidate.parentId !== null &&
            idsToDelete.has(candidate.parentId)
          ) {
            recordPreExistingNodeBeforeMutation(candidate);
            const detached: CanvasNode = {
              ...cloneNode(candidate),
              parentId: null,
              ...(candidate.sourceSelection !== undefined &&
              candidate.sourceSelection !== null &&
              idsToDelete.has(candidate.sourceSelection.sourceNodeId)
                ? { sourceSelection: null }
                : {}),
              updatedAt: nextMonotonicTimestamp(ts, candidate.updatedAt),
            } as CanvasNode;
            replaceNode(detached);
            opUpdatedNodeIds.push(detached.id);
            touchedNodeIdSet.add(detached.id);
          }
        }

        // Soft-delete target node(s).
        for (const deleteId of idsToDelete) {
          const existing = nodeById.get(deleteId);
          if (!existing || existing.deletedAt !== null) {
            continue;
          }
          recordPreExistingNodeBeforeDelete(existing);
          const deleteTs = nextMonotonicTimestamp(ts, existing.updatedAt);
          const deletedNode: CanvasNode = {
            ...cloneNode(existing),
            deletedAt: deleteTs,
            updatedAt: deleteTs,
          };
          replaceNode(deletedNode);
          opDeletedNodeIds.push(deleteId);
          touchedNodeIdSet.add(deleteId);
          affectedNodeIdSet.add(deleteId);
          deletedNodesCount += 1;

          diffEntries.push({
            symbol: "−",
            description: existing.title,
            nodeId: deleteId,
            deleted: true,
          });
        }

        // Soft-delete all active incident edges.
        for (let i = 0; i < nextEdges.length; i += 1) {
          const edge = nextEdges[i];
          if (
            edge &&
            edge.deletedAt === null &&
            (idsToDelete.has(edge.sourceNodeId) || idsToDelete.has(edge.targetNodeId))
          ) {
            recordPreExistingEdgeBeforeDelete(edge);
            const edgeDeleteTs = nextMonotonicTimestamp(ts, edge.updatedAt);
            nextEdges[i] = {
              ...edge,
              deletedAt: edgeDeleteTs,
              updatedAt: edgeDeleteTs,
            };
            opDeletedEdgeIds.push(edge.id);
            touchedEdgeIdSet.add(edge.id);
            deletedEdgesCount += 1;
          }
        }

        return {
          state: commitState(),
          applied: true,
          createdNodeIds: opCreatedNodeIds,
          updatedNodeIds: opUpdatedNodeIds,
          deletedNodeIds: opDeletedNodeIds,
          createdEdgeIds: opCreatedEdgeIds,
          deletedEdgeIds: opDeletedEdgeIds,
        };
      }

      case "reparent_node": {
        const targetId = resolveActiveNodeId(op.nodeId, nodeById);
        if (!targetId) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }
        if (busyIds.has(targetId)) {
          return makeSkipped(state, op, "busy", targetId, "Target node is currently busy/edited");
        }

        let newParentId: string | null = null;
        if (op.newParentId !== null) {
          const resolvedParent = resolveActiveNodeId(op.newParentId, nodeById);
          if (!resolvedParent) {
            return makeSkipped(state, op, "not_found", op.newParentId);
          }
          newParentId = resolvedParent;
        }

        if (newParentId === targetId) {
          return makeSkipped(state, op, "cycle", targetId, "Cannot reparent a node to itself");
        }

        // Check DAG acyclicity on active branch edges excluding current incoming branch edges to targetId.
        if (newParentId !== null) {
          const remainingBranches = nextEdges.filter(
            (e) => e.deletedAt === null && e.kind === "branch" && e.targetNodeId !== targetId,
          );
          if (wouldCreateCycle(remainingBranches, newParentId, targetId)) {
            return makeSkipped(
              state,
              op,
              "cycle",
              targetId,
              `Reparenting '${targetId}' under '${newParentId}' would create a cycle`,
            );
          }
        }

        const targetNode = nodeById.get(targetId);
        if (!targetNode) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }

        const ts = now();

        // Avoid pointlessly deleting & recreating an identical parent branch edge (which would lose its label).
        if (newParentId === targetNode.parentId) {
          const incomingBranchIndices: number[] = [];
          for (let i = 0; i < nextEdges.length; i += 1) {
            const edge = nextEdges[i];
            if (
              edge &&
              edge.deletedAt === null &&
              edge.kind === "branch" &&
              edge.targetNodeId === targetId
            ) {
              incomingBranchIndices.push(i);
            }
          }

          if (newParentId === null && incomingBranchIndices.length === 0) {
            return {
              state: commitState(),
              applied: true,
              createdNodeIds: [],
              updatedNodeIds: [],
              deletedNodeIds: [],
              createdEdgeIds: [],
              deletedEdgeIds: [],
            };
          }

          if (newParentId !== null && incomingBranchIndices.length === 1) {
            const existingIdx = incomingBranchIndices[0];
            const existingBranch = existingIdx !== undefined ? nextEdges[existingIdx] : undefined;
            if (
              existingIdx !== undefined &&
              existingBranch &&
              existingBranch.sourceNodeId === newParentId
            ) {
              if (op.edgeLabel !== undefined) {
                const cleanLabel = sanitizeEdgeLabel(op.edgeLabel);
                if (existingBranch.label !== cleanLabel) {
                  recordPreExistingEdgeBeforeMutation(existingBranch);
                  nextEdges[existingIdx] = {
                    ...existingBranch,
                    label: cleanLabel,
                    updatedAt: nextMonotonicTimestamp(ts, existingBranch.updatedAt),
                  };
                  touchedEdgeIdSet.add(existingBranch.id);
                  affectedNodeIdSet.add(targetId);
                }
              }
              return {
                state: commitState(),
                applied: true,
                createdNodeIds: [],
                updatedNodeIds: [],
                deletedNodeIds: [],
                createdEdgeIds: [],
                deletedEdgeIds: [],
              };
            }
          }
        }

        recordPreExistingNodeBeforeMutation(targetNode);

        // Soft-delete existing active incoming branch edge(s) to targetId.
        for (let i = 0; i < nextEdges.length; i += 1) {
          const edge = nextEdges[i];
          if (
            edge &&
            edge.deletedAt === null &&
            edge.kind === "branch" &&
            edge.targetNodeId === targetId
          ) {
            recordPreExistingEdgeBeforeDelete(edge);
            const delTs = nextMonotonicTimestamp(ts, edge.updatedAt);
            nextEdges[i] = { ...edge, deletedAt: delTs, updatedAt: delTs };
            opDeletedEdgeIds.push(edge.id);
            touchedEdgeIdSet.add(edge.id);
            deletedEdgesCount += 1;
          }
        }

        const updatedTarget: CanvasNode = {
          ...cloneNode(targetNode),
          parentId: newParentId,
          ...(targetNode.sourceSelection !== undefined &&
          targetNode.sourceSelection !== null &&
          targetNode.sourceSelection.sourceNodeId !== newParentId
            ? { sourceSelection: null }
            : {}),
          updatedAt: nextMonotonicTimestamp(ts, targetNode.updatedAt),
        } as CanvasNode;
        replaceNode(updatedTarget);
        opUpdatedNodeIds.push(targetId);
        touchedNodeIdSet.add(targetId);
        affectedNodeIdSet.add(targetId);
        updatedNodesCount += 1;

        if (newParentId !== null) {
          const newEdge = createCanvasEdge({
            id: generateId("edge"),
            workspaceId: state.workspaceId || workspaceId,
            sourceNodeId: newParentId,
            targetNodeId: targetId,
            kind: "branch",
            label: sanitizeEdgeLabel(op.edgeLabel),
            createdAt: ts,
            updatedAt: ts,
          });
          nextEdges.push(newEdge);
          createdEdgeIds.push(newEdge.id);
          createdEdgeIdSet.add(newEdge.id);
          opCreatedEdgeIds.push(newEdge.id);
          touchedEdgeIdSet.add(newEdge.id);
          createdEdgesCount += 1;
        }

        const newParentNode = newParentId ? nodeById.get(newParentId) : undefined;
        diffEntries.push({
          symbol: "↻",
          description: newParentNode
            ? `${targetNode.title} → ${newParentNode.title} 下`
            : `${targetNode.title} 移至顶层`,
          nodeId: targetId,
          ...(newParentId ? { secondaryNodeId: newParentId } : {}),
        });

        return {
          state: commitState(),
          applied: true,
          createdNodeIds: opCreatedNodeIds,
          updatedNodeIds: opUpdatedNodeIds,
          deletedNodeIds: opDeletedNodeIds,
          createdEdgeIds: opCreatedEdgeIds,
          deletedEdgeIds: opDeletedEdgeIds,
        };
      }

      case "connect_nodes": {
        const sourceId = resolveActiveNodeId(op.sourceId, nodeById);
        if (!sourceId) {
          return makeSkipped(state, op, "not_found", op.sourceId);
        }
        const targetId = resolveActiveNodeId(op.targetId, nodeById);
        if (!targetId) {
          return makeSkipped(state, op, "not_found", op.targetId);
        }
        if (sourceId === targetId) {
          return makeSkipped(state, op, "self_loop", sourceId, "Cannot connect a node to itself");
        }

        let effectiveKind: CanvasEdgeKind = op.kind ?? "cross_link";
        if (effectiveKind === "branch" && wouldCreateCycle(nextEdges, sourceId, targetId)) {
          effectiveKind = "cross_link";
        }

        const cleanLabel = sanitizeEdgeLabel(op.label);
        const existingEdgeIdx = nextEdges.findIndex(
          (e) =>
            e.deletedAt === null &&
            ((e.sourceNodeId === sourceId && e.targetNodeId === targetId) ||
              (effectiveKind === "cross_link" &&
                e.kind === "cross_link" &&
                e.sourceNodeId === targetId &&
                e.targetNodeId === sourceId)),
        );

        const srcNode = nodeById.get(sourceId);
        const tgtNode = nodeById.get(targetId);
        const ts = now();

        if (existingEdgeIdx !== -1) {
          const existingEdge = nextEdges[existingEdgeIdx];
          // Never allow a cross_link op to overwrite an existing branch edge's label.
          if (
            existingEdge &&
            !(existingEdge.kind === "branch" && effectiveKind === "cross_link") &&
            cleanLabel.length > 0 &&
            existingEdge.label !== cleanLabel
          ) {
            recordPreExistingEdgeBeforeMutation(existingEdge);
            nextEdges[existingEdgeIdx] = {
              ...existingEdge,
              label: cleanLabel,
              updatedAt: nextMonotonicTimestamp(ts, existingEdge.updatedAt),
            };
            touchedEdgeIdSet.add(existingEdge.id);
            affectedNodeIdSet.add(sourceId);
            affectedNodeIdSet.add(targetId);
            diffEntries.push({
              symbol: "~",
              description: `${srcNode?.title ?? sourceId} → ${tgtNode?.title ?? targetId}：${cleanLabel}`,
              nodeId: sourceId,
              secondaryNodeId: targetId,
            });
            return {
              state: commitState(),
              applied: true,
              createdNodeIds: opCreatedNodeIds,
              updatedNodeIds: opUpdatedNodeIds,
              deletedNodeIds: opDeletedNodeIds,
              createdEdgeIds: opCreatedEdgeIds,
              deletedEdgeIds: opDeletedEdgeIds,
            };
          }
          return makeSkipped(
            state,
            op,
            "duplicate",
            `${sourceId}->${targetId}`,
            "Active edge already exists between these nodes",
          );
        }

        if (effectiveKind === "branch") {
          const targetAlreadyHasBranchParent =
            (tgtNode !== undefined && tgtNode.parentId !== null) ||
            nextEdges.some(
              (e) => e.deletedAt === null && e.kind === "branch" && e.targetNodeId === targetId,
            );
          if (targetAlreadyHasBranchParent) {
            return makeSkipped(
              state,
              op,
              "duplicate",
              targetId,
              "Target node already has an active parent branch edge",
            );
          }
          if (busyIds.has(targetId)) {
            return makeSkipped(state, op, "busy", targetId, "Target node is currently busy/edited");
          }
        }

        const newEdge = createCanvasEdge({
          id: generateId("edge"),
          workspaceId: state.workspaceId || workspaceId,
          sourceNodeId: sourceId,
          targetNodeId: targetId,
          kind: effectiveKind,
          label: cleanLabel,
          createdAt: ts,
          updatedAt: ts,
        });
        nextEdges.push(newEdge);
        createdEdgeIds.push(newEdge.id);
        createdEdgeIdSet.add(newEdge.id);
        opCreatedEdgeIds.push(newEdge.id);
        touchedEdgeIdSet.add(newEdge.id);
        affectedNodeIdSet.add(sourceId);
        affectedNodeIdSet.add(targetId);
        createdEdgesCount += 1;

        if (effectiveKind === "branch" && tgtNode && tgtNode.parentId === null) {
          recordPreExistingNodeBeforeMutation(tgtNode);
          const updatedTgt: CanvasNode = {
            ...cloneNode(tgtNode),
            parentId: sourceId,
            updatedAt: nextMonotonicTimestamp(ts, tgtNode.updatedAt),
          };
          replaceNode(updatedTgt);
          opUpdatedNodeIds.push(targetId);
          touchedNodeIdSet.add(targetId);
        }

        const edgeDesc = cleanLabel
          ? `${srcNode?.title ?? sourceId} → ${tgtNode?.title ?? targetId}：${cleanLabel}`
          : `${srcNode?.title ?? sourceId} → ${tgtNode?.title ?? targetId}`;
        diffEntries.push({
          symbol: effectiveKind === "cross_link" ? "~" : "+",
          description: edgeDesc,
          nodeId: sourceId,
          secondaryNodeId: targetId,
        });

        return {
          state: commitState(),
          applied: true,
          createdNodeIds: opCreatedNodeIds,
          updatedNodeIds: opUpdatedNodeIds,
          deletedNodeIds: opDeletedNodeIds,
          createdEdgeIds: opCreatedEdgeIds,
          deletedEdgeIds: opDeletedEdgeIds,
        };
      }

      case "disconnect_nodes": {
        const sourceId = resolveActiveNodeId(op.sourceId, nodeById);
        if (!sourceId) {
          return makeSkipped(state, op, "not_found", op.sourceId);
        }
        const targetId = resolveActiveNodeId(op.targetId, nodeById);
        if (!targetId) {
          return makeSkipped(state, op, "not_found", op.targetId);
        }

        const matchingEdgeIndices: number[] = [];
        for (let i = 0; i < nextEdges.length; i += 1) {
          const edge = nextEdges[i];
          if (!edge || edge.deletedAt !== null) {
            continue;
          }
          const directMatch = edge.sourceNodeId === sourceId && edge.targetNodeId === targetId;
          const reverseCrossMatch =
            edge.kind === "cross_link" &&
            edge.sourceNodeId === targetId &&
            edge.targetNodeId === sourceId;
          if (!directMatch && !reverseCrossMatch) {
            continue;
          }
          // Check busy target node BEFORE mutating any edge so branch edge & parentId stay consistent.
          if (edge.kind === "branch" && busyIds.has(edge.targetNodeId)) {
            return makeSkipped(
              state,
              op,
              "busy",
              edge.targetNodeId,
              "Target node of branch edge is currently busy/edited",
            );
          }
          matchingEdgeIndices.push(i);
        }

        if (matchingEdgeIndices.length === 0) {
          return makeSkipped(
            state,
            op,
            "not_found",
            `${sourceId}->${targetId}`,
            "No active edge found between sourceId and targetId",
          );
        }

        const ts = now();
        for (const i of matchingEdgeIndices) {
          const edge = nextEdges[i];
          if (!edge || edge.deletedAt !== null) {
            continue;
          }
          recordPreExistingEdgeBeforeDelete(edge);
          const delTs = nextMonotonicTimestamp(ts, edge.updatedAt);
          nextEdges[i] = { ...edge, deletedAt: delTs, updatedAt: delTs };
          opDeletedEdgeIds.push(edge.id);
          touchedEdgeIdSet.add(edge.id);
          deletedEdgesCount += 1;

          if (edge.kind === "branch") {
            const childNode = nodeById.get(edge.targetNodeId);
            if (childNode && childNode.parentId === edge.sourceNodeId) {
              recordPreExistingNodeBeforeMutation(childNode);
              const detached: CanvasNode = {
                ...cloneNode(childNode),
                parentId: null,
                ...(childNode.sourceSelection !== undefined &&
                childNode.sourceSelection !== null &&
                childNode.sourceSelection.sourceNodeId === edge.sourceNodeId
                  ? { sourceSelection: null }
                  : {}),
                updatedAt: nextMonotonicTimestamp(ts, childNode.updatedAt),
              } as CanvasNode;
              replaceNode(detached);
              opUpdatedNodeIds.push(detached.id);
              touchedNodeIdSet.add(detached.id);
            }
          }
        }

        const srcNode = nodeById.get(sourceId);
        const tgtNode = nodeById.get(targetId);
        affectedNodeIdSet.add(sourceId);
        affectedNodeIdSet.add(targetId);
        diffEntries.push({
          symbol: "−",
          description: `${srcNode?.title ?? sourceId} ↛ ${tgtNode?.title ?? targetId}`,
          nodeId: sourceId,
          secondaryNodeId: targetId,
        });

        return {
          state: commitState(),
          applied: true,
          createdNodeIds: opCreatedNodeIds,
          updatedNodeIds: opUpdatedNodeIds,
          deletedNodeIds: opDeletedNodeIds,
          createdEdgeIds: opCreatedEdgeIds,
          deletedEdgeIds: opDeletedEdgeIds,
        };
      }

      case "convert_node_kind": {
        const targetId = resolveActiveNodeId(op.nodeId, nodeById);
        if (!targetId) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }
        if (busyIds.has(targetId)) {
          return makeSkipped(state, op, "busy", targetId, "Target node is currently busy/edited");
        }
        const existing = nodeById.get(targetId);
        if (!existing) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }

        recordPreExistingNodeBeforeMutation(existing);
        const ts = nextMonotonicTimestamp(now(), existing.updatedAt);
        const converted = convertNodeKind(cloneNode(existing), op.targetKind, {
          now: ts,
          defaultProviderId,
          defaultModel,
        });

        replaceNode(converted);
        opUpdatedNodeIds.push(targetId);
        touchedNodeIdSet.add(targetId);
        affectedNodeIdSet.add(targetId);
        updatedNodesCount += 1;

        diffEntries.push({
          symbol: "↻",
          description: `${converted.title}（转为 ${op.targetKind}）`,
          nodeId: targetId,
        });

        return {
          state: commitState(),
          applied: true,
          createdNodeIds: opCreatedNodeIds,
          updatedNodeIds: opUpdatedNodeIds,
          deletedNodeIds: opDeletedNodeIds,
          createdEdgeIds: opCreatedEdgeIds,
          deletedEdgeIds: opDeletedEdgeIds,
        };
      }

      case "set_root": {
        const targetId = resolveActiveNodeId(op.nodeId, nodeById);
        if (!targetId) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }
        if (busyIds.has(targetId)) {
          return makeSkipped(state, op, "busy", targetId, "Target node is currently busy/edited");
        }
        const existing = nodeById.get(targetId);
        if (!existing) {
          return makeSkipped(state, op, "not_found", op.nodeId);
        }

        recordPreExistingNodeBeforeMutation(existing);
        const updated: CanvasNode = {
          ...cloneNode(existing),
          isRoot: op.isRoot,
          updatedAt: nextMonotonicTimestamp(now(), existing.updatedAt),
        };
        replaceNode(updated);
        opUpdatedNodeIds.push(targetId);
        touchedNodeIdSet.add(targetId);
        affectedNodeIdSet.add(targetId);
        updatedNodesCount += 1;

        diffEntries.push({
          symbol: "↻",
          description: op.isRoot ? `${updated.title} 设为根节点` : `${updated.title} 取消根节点`,
          nodeId: targetId,
        });

        return {
          state: commitState(),
          applied: true,
          createdNodeIds: opCreatedNodeIds,
          updatedNodeIds: opUpdatedNodeIds,
          deletedNodeIds: opDeletedNodeIds,
          createdEdgeIds: opCreatedEdgeIds,
          deletedEdgeIds: opDeletedEdgeIds,
        };
      }

      case "organize_layout": {
        const scope = op.scope ?? "workspace";
        if (scope === "group" && (!op.rootNodeId || op.rootNodeId.trim().length === 0)) {
          return makeSkipped(
            state,
            op,
            "invalid_op",
            undefined,
            "organize_layout with scope 'group' requires a non-empty 'rootNodeId'",
          );
        }
        let resolvedRootId: string | undefined;
        if (op.rootNodeId !== undefined) {
          const found = resolveActiveNodeId(op.rootNodeId, nodeById);
          if (!found) {
            return makeSkipped(state, op, "not_found", op.rootNodeId);
          }
          resolvedRootId = found;
        }
        layoutRequest = {
          scope,
          ...(resolvedRootId !== undefined ? { rootNodeId: resolvedRootId } : {}),
        };
        return {
          state: commitState(),
          applied: true,
          createdNodeIds: [],
          updatedNodeIds: [],
          deletedNodeIds: [],
          createdEdgeIds: [],
          deletedEdgeIds: [],
        };
      }
    }
  };

  const getSummary = (): BrainstormAppliedSummary => ({
    createdNodes: createdNodesCount,
    updatedNodes: updatedNodesCount,
    deletedNodes: deletedNodesCount,
    createdEdges: createdEdgesCount,
    deletedEdges: deletedEdgesCount,
    skippedOps: skippedEntries.length,
    entries: [...diffEntries],
    affectedNodeIds: Array.from(affectedNodeIdSet),
    skipped: [...skippedEntries],
    ...(layoutRequest !== undefined ? { layoutRequest } : {}),
  });

  const finalize = (finalState: GraphOpsState): ExecuteGraphOpsResult => {
    const finalNodeById = new Map(finalState.nodes.map((n) => [n.id, n]));
    const finalEdgeById = new Map(finalState.edges.map((e) => [e.id, e]));

    const createdNodesSnapshot: Record<string, CanvasNode> = {};
    const liveCreatedNodeIds: string[] = [];
    for (const id of createdNodeIds) {
      const n = finalNodeById.get(id);
      if (n && n.deletedAt === null) {
        liveCreatedNodeIds.push(id);
        createdNodesSnapshot[id] = cloneNode(n);
      }
    }

    const createdEdgesSnapshot: Record<string, CanvasEdge> = {};
    const liveCreatedEdgeIds: string[] = [];
    for (const id of createdEdgeIds) {
      const e = finalEdgeById.get(id);
      if (e && e.deletedAt === null) {
        liveCreatedEdgeIds.push(id);
        createdEdgesSnapshot[id] = cloneEdge(e);
      }
    }

    const afterNodes: Record<string, CanvasNode> = {};
    for (const id of Object.keys(previousNodes)) {
      const n = finalNodeById.get(id);
      if (n) {
        afterNodes[id] = cloneNode(n);
      }
    }

    const afterEdges: Record<string, CanvasEdge> = {};
    for (const id of Object.keys(previousEdges)) {
      const e = finalEdgeById.get(id);
      if (e) {
        afterEdges[id] = cloneEdge(e);
      }
    }

    const undoEntry: BrainstormTurnUndoEntry = {
      turnId,
      ...(options.chatMessageId !== undefined ? { chatMessageId: options.chatMessageId } : {}),
      workspaceId: finalState.workspaceId || workspaceId,
      appliedAt: now(),
      createdNodeIds: liveCreatedNodeIds,
      createdEdgeIds: liveCreatedEdgeIds,
      createdNodesSnapshot,
      createdEdgesSnapshot,
      previousNodes: Object.fromEntries(
        Object.entries(previousNodes).map(([k, v]) => [k, cloneNode(v)]),
      ),
      afterNodes,
      previousEdges: Object.fromEntries(
        Object.entries(previousEdges).map(([k, v]) => [k, cloneEdge(v)]),
      ),
      afterEdges,
      deletedNodes: Array.from(deletedNodesMap.values()).map(cloneNode),
      deletedEdges: Array.from(deletedEdgesMap.values()).map(cloneEdge),
    };

    return {
      state: finalState,
      summary: getSummary(),
      undoEntry,
      tempIdToRealId: Object.fromEntries(tempIdToRealId),
      touchedNodeIds: Array.from(touchedNodeIdSet),
      touchedEdgeIds: Array.from(touchedEdgeIdSet),
    };
  };

  const updateAliasMap = (
    nextAliasMap: Readonly<Record<string, string>> | ReadonlyMap<string, string>,
    updateOpts?: UpdateAliasMapOptions,
  ): void => {
    currentAliasMap = nextAliasMap;
    if (updateOpts?.resetTempIds !== false) {
      tempIdToRealId.clear();
    }
  };

  return {
    apply,
    finalize,
    getSummary,
    getTempIdMap: () => Object.fromEntries(tempIdToRealId),
    updateAliasMap,
  };
}

/**
 * Pure-function single-turn Graph Ops executor: applies a list of `GraphOp`s immutably to
 * `state`, enforcing alias/tempId resolution, `busyIds` concurrency guards, DAG acyclicity,
 * receipt summary generation, and lossless tombstone-safe undo snapshot capture.
 */
export function executeGraphOps(
  state: GraphOpsState,
  ops: readonly GraphOp[],
  options: ExecuteGraphOpsOptions = {},
): ExecuteGraphOpsResult {
  const executor = createBrainstormTurnExecutor(state.workspaceId, options);
  let current = state;
  for (const op of ops) {
    const step = executor.apply(current, op);
    current = step.state;
  }
  return executor.finalize(current);
}

function hasActiveDuplicateEdge(
  edges: readonly CanvasEdge[],
  sourceNodeId: string,
  targetNodeId: string,
  kind: CanvasEdgeKind,
): boolean {
  return edges.some(
    (e) =>
      e.deletedAt === null &&
      e.kind === kind &&
      ((e.sourceNodeId === sourceNodeId && e.targetNodeId === targetNodeId) ||
        (kind === "cross_link" &&
          e.sourceNodeId === targetNodeId &&
          e.targetNodeId === sourceNodeId)),
  );
}

function findActiveIncomingBranchEdge(
  edges: readonly CanvasEdge[],
  targetNodeId: string,
): CanvasEdge | undefined {
  return edges.find(
    (e) => e.deletedAt === null && e.kind === "branch" && e.targetNodeId === targetNodeId,
  );
}

function deepEqualNormalized(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualNormalized(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec).filter((k) => aRec[k] !== undefined);
  const bKeys = Object.keys(bRec).filter((k) => bRec[k] !== undefined);
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  for (const key of aKeys) {
    if (!Object.hasOwn(bRec, key) || !deepEqualNormalized(aRec[key], bRec[key])) {
      return false;
    }
  }
  return true;
}

function nodesMatchIgnoringUpdatedAt(expected: CanvasNode, actual: CanvasNode): boolean {
  if (actual.deletedAt !== null || expected.deletedAt !== null) {
    return false;
  }
  return deepEqualNormalized({ ...expected, updatedAt: 0 }, { ...actual, updatedAt: 0 });
}

function edgesMatchIgnoringUpdatedAt(expected: CanvasEdge, actual: CanvasEdge): boolean {
  if (actual.deletedAt !== null || expected.deletedAt !== null) {
    return false;
  }
  return deepEqualNormalized({ ...expected, updatedAt: 0 }, { ...actual, updatedAt: 0 });
}

function remapNodeIds(
  node: CanvasNode,
  nodeIdMap: Readonly<Record<string, string>>,
  postActiveNodeById: ReadonlyMap<string, CanvasNode> | null,
): CanvasNode {
  const cloned = cloneNode(node);

  if (Object.hasOwn(nodeIdMap, cloned.id)) {
    const mapped = nodeIdMap[cloned.id];
    if (mapped && mapped !== cloned.id) {
      cloned.id = mapped;
    }
  }
  if (cloned.parentId !== null && Object.hasOwn(nodeIdMap, cloned.parentId)) {
    const mapped = nodeIdMap[cloned.parentId];
    if (mapped && mapped !== cloned.parentId) {
      cloned.parentId = mapped;
    }
  }
  if (
    cloned.sourceSelection !== undefined &&
    cloned.sourceSelection !== null &&
    Object.hasOwn(nodeIdMap, cloned.sourceSelection.sourceNodeId)
  ) {
    const mapped = nodeIdMap[cloned.sourceSelection.sourceNodeId];
    if (mapped && mapped !== cloned.sourceSelection.sourceNodeId) {
      cloned.sourceSelection = {
        ...cloned.sourceSelection,
        sourceNodeId: mapped,
      };
    }
  }

  if (postActiveNodeById) {
    const postNode = postActiveNodeById.get(cloned.id);
    if (
      postNode &&
      postNode.updatedAt > cloned.updatedAt &&
      nodesMatchIgnoringUpdatedAt(cloned, postNode)
    ) {
      cloned.updatedAt = postNode.updatedAt;
    }
  }
  return cloned;
}

function remapEdgeIds(
  edge: CanvasEdge,
  nodeIdMap: Readonly<Record<string, string>>,
  edgeIdMap: Readonly<Record<string, string>>,
  postActiveEdgeById: ReadonlyMap<string, CanvasEdge> | null,
): CanvasEdge {
  const cloned = cloneEdge(edge);

  if (Object.hasOwn(edgeIdMap, cloned.id)) {
    const mapped = edgeIdMap[cloned.id];
    if (mapped && mapped !== cloned.id) {
      cloned.id = mapped;
    }
  }
  if (Object.hasOwn(nodeIdMap, cloned.sourceNodeId)) {
    const mapped = nodeIdMap[cloned.sourceNodeId];
    if (mapped && mapped !== cloned.sourceNodeId) {
      cloned.sourceNodeId = mapped;
    }
  }
  if (Object.hasOwn(nodeIdMap, cloned.targetNodeId)) {
    const mapped = nodeIdMap[cloned.targetNodeId];
    if (mapped && mapped !== cloned.targetNodeId) {
      cloned.targetNodeId = mapped;
    }
  }

  if (postActiveEdgeById) {
    const postEdge = postActiveEdgeById.get(cloned.id);
    if (
      postEdge &&
      postEdge.updatedAt > cloned.updatedAt &&
      edgesMatchIgnoringUpdatedAt(cloned, postEdge)
    ) {
      cloned.updatedAt = postEdge.updatedAt;
    }
  }
  return cloned;
}

/**
 * Pure helper that propagates newly allocated tombstone-safe node/edge UUIDs (and optional
 * post-operation baseline timestamps via `options.postState`) produced by an intermediate
 * `undoBrainstormTurn` or `redoBrainstormTurn` across any other `BrainstormTurnUndoEntry` on the
 * same undo/redo stack.
 */
export function remapBrainstormTurnUndoEntry(
  entry: BrainstormTurnUndoEntry,
  nodeIdMap: Readonly<Record<string, string>>,
  edgeIdMap: Readonly<Record<string, string>> = {},
  options: RemapBrainstormTurnUndoEntryOptions = {},
): BrainstormTurnUndoEntry {
  const mapNodeId = (id: string): string =>
    Object.hasOwn(nodeIdMap, id) ? (nodeIdMap[id] ?? id) : id;
  const mapEdgeId = (id: string): string =>
    Object.hasOwn(edgeIdMap, id) ? (edgeIdMap[id] ?? id) : id;

  let postActiveNodeById: Map<string, CanvasNode> | null = null;
  let postActiveEdgeById: Map<string, CanvasEdge> | null = null;
  if (options.postState) {
    postActiveNodeById = new Map<string, CanvasNode>();
    for (const node of options.postState.nodes) {
      if (node.deletedAt === null) {
        postActiveNodeById.set(node.id, node);
      }
    }
    postActiveEdgeById = new Map<string, CanvasEdge>();
    for (const edge of options.postState.edges) {
      if (edge.deletedAt === null) {
        postActiveEdgeById.set(edge.id, edge);
      }
    }
  }

  const createdNodeIds = entry.createdNodeIds.map((id) => mapNodeId(id));
  const createdEdgeIds = entry.createdEdgeIds.map((id) => mapEdgeId(id));

  const remapNodeRecord = (
    record: Readonly<Record<string, CanvasNode>>,
  ): Record<string, CanvasNode> => {
    const out: Record<string, CanvasNode> = {};
    for (const [key, node] of Object.entries(record)) {
      const mappedKey = mapNodeId(key);
      out[mappedKey] = remapNodeIds(node, nodeIdMap, postActiveNodeById);
    }
    return out;
  };

  const remapEdgeRecord = (
    record: Readonly<Record<string, CanvasEdge>>,
  ): Record<string, CanvasEdge> => {
    const out: Record<string, CanvasEdge> = {};
    for (const [key, edge] of Object.entries(record)) {
      const mappedKey = mapEdgeId(key);
      out[mappedKey] = remapEdgeIds(edge, nodeIdMap, edgeIdMap, postActiveEdgeById);
    }
    return out;
  };

  const remapPinnedRecord = (
    record: Readonly<Record<string, boolean>> | undefined,
  ): Record<string, boolean> | undefined => {
    if (!record) {
      return undefined;
    }
    const out: Record<string, boolean> = {};
    for (const [key, pinned] of Object.entries(record)) {
      out[mapNodeId(key)] = pinned;
    }
    return out;
  };

  const remappedPrevPinned = remapPinnedRecord(entry.previousPinned);
  const remappedAfterPinned = remapPinnedRecord(entry.afterPinned);

  return {
    ...entry,
    createdNodeIds,
    createdEdgeIds,
    createdNodesSnapshot: remapNodeRecord(entry.createdNodesSnapshot),
    createdEdgesSnapshot: remapEdgeRecord(entry.createdEdgesSnapshot),
    previousNodes: remapNodeRecord(entry.previousNodes),
    afterNodes: remapNodeRecord(entry.afterNodes),
    previousEdges: remapEdgeRecord(entry.previousEdges),
    afterEdges: remapEdgeRecord(entry.afterEdges),
    deletedNodes: entry.deletedNodes.map((n) => remapNodeIds(n, nodeIdMap, postActiveNodeById)),
    deletedEdges: entry.deletedEdges.map((e) =>
      remapEdgeIds(e, nodeIdMap, edgeIdMap, postActiveEdgeById),
    ),
    ...(remappedPrevPinned !== undefined ? { previousPinned: remappedPrevPinned } : {}),
    ...(remappedAfterPinned !== undefined ? { afterPinned: remappedAfterPinned } : {}),
  };
}

/**
 * Atomically reverses a Brainstorm turn while strictly upholding the Tombstone Non-Resurrection
 * invariant:
 * 1. Computes the complete `skippedNodeSet` upfront across both `createdNodeIds` and `previousNodes`.
 * 2. Soft-deletes non-skipped turn-created nodes, ALL active incident edges (including external edges),
 *    and detaches any surviving children whose `parentId` pointed to deleted nodes.
 * 3. Restores pre-existing modified nodes & edges (respecting `skipExternallyModified`).
 * 4. Restores soft-deleted nodes & edges with FRESH UUIDs, validating `activeNodeIds`,
 *    `sourceSelection`, and `wouldCreateCycle` DAG acyclicity.
 * Returns a `redoEntry` ready for lossless `redoBrainstormTurn()`.
 */
export function undoBrainstormTurn(
  state: GraphOpsState,
  entry: BrainstormTurnUndoEntry,
  options: UndoBrainstormTurnOptions = {},
): UndoBrainstormTurnResult {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? defaultGenerateId;
  const skipExternallyModified = options.skipExternallyModified ?? true;
  const ts = now();

  const nextNodes = state.nodes.map(cloneNode);
  const nextEdges = state.edges.map(cloneEdge);
  const nodeIdxById = new Map<string, number>();
  for (let i = 0; i < nextNodes.length; i += 1) {
    const n = nextNodes[i];
    if (n) {
      nodeIdxById.set(n.id, i);
    }
  }
  const edgeIdxById = new Map<string, number>();
  for (let i = 0; i < nextEdges.length; i += 1) {
    const e = nextEdges[i];
    if (e) {
      edgeIdxById.set(e.id, i);
    }
  }

  const skippedModifiedNodeIds: string[] = [];
  const skippedNodeSet = new Set<string>();
  const markSkippedNode = (nodeId: string): void => {
    if (!skippedNodeSet.has(nodeId)) {
      skippedNodeSet.add(nodeId);
      skippedModifiedNodeIds.push(nodeId);
    }
  };

  // Upfront pass: compute complete skippedNodeSet across BOTH createdNodeIds AND previousNodes.
  if (skipExternallyModified) {
    for (const createdId of entry.createdNodeIds) {
      const idx = nodeIdxById.get(createdId);
      if (idx === undefined) {
        continue;
      }
      const current = nextNodes[idx];
      if (!current || current.deletedAt !== null) {
        continue;
      }
      const expectedAfter = entry.createdNodesSnapshot[createdId];
      if (expectedAfter !== undefined && current.updatedAt > expectedAfter.updatedAt) {
        markSkippedNode(createdId);
      }
    }
    for (const nodeId of Object.keys(entry.previousNodes)) {
      const idx = nodeIdxById.get(nodeId);
      if (idx === undefined) {
        continue;
      }
      const current = nextNodes[idx];
      if (!current || current.deletedAt !== null) {
        continue;
      }
      const expectedAfter = entry.afterNodes[nodeId];
      if (expectedAfter !== undefined && current.updatedAt > expectedAfter.updatedAt) {
        markSkippedNode(nodeId);
      }
    }
  }

  // 1. Soft-delete nodes created in this turn (unless skipped).
  const deletedCreatedNodeIds = new Set<string>();
  for (const createdId of entry.createdNodeIds) {
    if (skippedNodeSet.has(createdId)) {
      continue;
    }
    const idx = nodeIdxById.get(createdId);
    if (idx === undefined) {
      continue;
    }
    const current = nextNodes[idx];
    if (!current || current.deletedAt !== null) {
      continue;
    }
    const delTs = nextMonotonicTimestamp(ts, current.updatedAt);
    nextNodes[idx] = { ...current, deletedAt: delTs, updatedAt: delTs };
    deletedCreatedNodeIds.add(createdId);
  }

  // 1b. Soft-delete edges created in this turn, tracking which ones were ACTUALLY soft-deleted.
  const createdEdgeIdSet = new Set<string>(entry.createdEdgeIds);
  const actuallyDeletedCreatedEdgeIds = new Set<string>();
  for (const createdEdgeId of entry.createdEdgeIds) {
    const idx = edgeIdxById.get(createdEdgeId);
    if (idx === undefined) {
      continue;
    }
    const current = nextEdges[idx];
    if (!current || current.deletedAt !== null) {
      continue;
    }
    const srcIdx = nodeIdxById.get(current.sourceNodeId);
    const srcNode = srcIdx !== undefined ? nextNodes[srcIdx] : undefined;
    const srcAlive =
      srcNode !== undefined &&
      srcNode.deletedAt === null &&
      !deletedCreatedNodeIds.has(current.sourceNodeId);

    // Keep an incoming branch edge onto a skipped node ONLY if its sourceNodeId stays alive.
    if (current.kind === "branch" && skippedNodeSet.has(current.targetNodeId) && srcAlive) {
      continue;
    }
    const delTs = nextMonotonicTimestamp(ts, current.updatedAt);
    nextEdges[idx] = { ...current, deletedAt: delTs, updatedAt: delTs };
    actuallyDeletedCreatedEdgeIds.add(createdEdgeId);
  }

  // 1c. Soft-delete ALL remaining active incident edges of any deleted created node (including external edges!).
  if (deletedCreatedNodeIds.size > 0) {
    for (let i = 0; i < nextEdges.length; i += 1) {
      const edge = nextEdges[i];
      if (
        edge &&
        edge.deletedAt === null &&
        (deletedCreatedNodeIds.has(edge.sourceNodeId) ||
          deletedCreatedNodeIds.has(edge.targetNodeId))
      ) {
        const delTs = nextMonotonicTimestamp(ts, edge.updatedAt);
        nextEdges[i] = { ...edge, deletedAt: delTs, updatedAt: delTs };
        if (createdEdgeIdSet.has(edge.id)) {
          actuallyDeletedCreatedEdgeIds.add(edge.id);
        }
      }
    }

    // 1d. Detach any surviving active child node whose parentId or sourceSelection pointed to a deleted node.
    for (let i = 0; i < nextNodes.length; i += 1) {
      const node = nextNodes[i];
      if (!node || node.deletedAt !== null) {
        continue;
      }
      const parentDeleted = node.parentId !== null && deletedCreatedNodeIds.has(node.parentId);
      const selectionDeleted =
        node.sourceSelection !== undefined &&
        node.sourceSelection !== null &&
        deletedCreatedNodeIds.has(node.sourceSelection.sourceNodeId);
      if (parentDeleted || selectionDeleted) {
        nextNodes[i] = {
          ...node,
          ...(parentDeleted ? { parentId: null } : {}),
          ...(parentDeleted || selectionDeleted ? { sourceSelection: null } : {}),
          updatedAt: nextMonotonicTimestamp(ts, node.updatedAt),
        } as CanvasNode;
      }
    }
  }

  // 2. Restore modified pre-existing nodes & edges to pre-turn snapshots.
  const restoredPreviousNodes: Record<string, CanvasNode> = {};
  for (const [nodeId, prevSnapshot] of Object.entries(entry.previousNodes)) {
    if (skippedNodeSet.has(nodeId)) {
      continue;
    }
    const idx = nodeIdxById.get(nodeId);
    if (idx === undefined) {
      continue;
    }
    const current = nextNodes[idx];
    if (!current || current.deletedAt !== null) {
      continue;
    }
    const restored: CanvasNode = {
      ...cloneNode(prevSnapshot),
      updatedAt: nextMonotonicTimestamp(ts, current.updatedAt),
    };
    nextNodes[idx] = restored;
    restoredPreviousNodes[nodeId] = cloneNode(restored);
  }

  const restoredPreviousEdges: Record<string, CanvasEdge> = {};
  for (const [edgeId, prevEdge] of Object.entries(entry.previousEdges)) {
    const idx = edgeIdxById.get(edgeId);
    if (idx === undefined) {
      continue;
    }
    const current = nextEdges[idx];
    if (!current || current.deletedAt !== null) {
      continue;
    }
    const expectedAfterEdge = entry.afterEdges[edgeId];
    if (
      skipExternallyModified &&
      expectedAfterEdge !== undefined &&
      current.updatedAt > expectedAfterEdge.updatedAt
    ) {
      continue;
    }
    const restored: CanvasEdge = {
      ...cloneEdge(prevEdge),
      updatedAt: nextMonotonicTimestamp(ts, current.updatedAt),
    };
    nextEdges[idx] = restored;
    restoredPreviousEdges[edgeId] = cloneEdge(restored);
  }

  // 3. Tombstone-safe restoration of deleted nodes using FRESH UUIDs (NEVER resurrect tombstoned UUIDs!).
  const restoredNodeIdMap: Record<string, string> = {};
  for (const oldNode of entry.deletedNodes) {
    restoredNodeIdMap[oldNode.id] = generateId("node");
  }

  const restoredDeletedNodeIds = new Set<string>();
  for (const oldNode of entry.deletedNodes) {
    const freshId = restoredNodeIdMap[oldNode.id];
    if (!freshId) {
      continue;
    }
    const mappedParent =
      oldNode.parentId !== null && Object.hasOwn(restoredNodeIdMap, oldNode.parentId)
        ? (restoredNodeIdMap[oldNode.parentId] ?? oldNode.parentId)
        : oldNode.parentId;
    const mappedSelection =
      oldNode.sourceSelection !== undefined &&
      oldNode.sourceSelection !== null &&
      Object.hasOwn(restoredNodeIdMap, oldNode.sourceSelection.sourceNodeId)
        ? {
            ...oldNode.sourceSelection,
            sourceNodeId:
              restoredNodeIdMap[oldNode.sourceSelection.sourceNodeId] ??
              oldNode.sourceSelection.sourceNodeId,
          }
        : oldNode.sourceSelection;

    const restoredNode: CanvasNode = {
      ...cloneNode(oldNode),
      id: freshId,
      parentId: mappedParent,
      ...(mappedSelection !== undefined ? { sourceSelection: mappedSelection } : {}),
      deletedAt: null,
      updatedAt: nextMonotonicTimestamp(ts, oldNode.updatedAt),
    } as CanvasNode;

    nextNodes.push(restoredNode);
    nodeIdxById.set(restoredNode.id, nextNodes.length - 1);
    restoredDeletedNodeIds.add(restoredNode.id);
  }

  // Remap parentId / sourceSelection on all surviving active nodes pointing to any tombstoned oldId.
  if (Object.keys(restoredNodeIdMap).length > 0) {
    for (let i = 0; i < nextNodes.length; i += 1) {
      const node = nextNodes[i];
      if (!node || node.deletedAt !== null) {
        continue;
      }
      const remapped = remapNodeParentAndSelection(node, restoredNodeIdMap, ts);
      if (remapped) {
        nextNodes[i] = remapped;
        if (Object.hasOwn(restoredPreviousNodes, remapped.id)) {
          restoredPreviousNodes[remapped.id] = cloneNode(remapped);
        }
      }
    }

    // Remap endpoints on surviving active edges pointing to any tombstoned oldId.
    for (let i = 0; i < nextEdges.length; i += 1) {
      const edge = nextEdges[i];
      if (!edge || edge.deletedAt !== null) {
        continue;
      }
      const nextSrc = Object.hasOwn(restoredNodeIdMap, edge.sourceNodeId)
        ? (restoredNodeIdMap[edge.sourceNodeId] ?? edge.sourceNodeId)
        : edge.sourceNodeId;
      const nextTgt = Object.hasOwn(restoredNodeIdMap, edge.targetNodeId)
        ? (restoredNodeIdMap[edge.targetNodeId] ?? edge.targetNodeId)
        : edge.targetNodeId;
      if (nextSrc !== edge.sourceNodeId || nextTgt !== edge.targetNodeId) {
        nextEdges[i] = {
          ...edge,
          sourceNodeId: nextSrc,
          targetNodeId: nextTgt,
          updatedAt: nextMonotonicTimestamp(ts, edge.updatedAt),
        };
      }
    }
  }

  // Build active node ID lookup and verify ZERO dangling parentId or invalid sourceSelection.
  const activeNodeIds = new Set<string>();
  for (const node of nextNodes) {
    if (node.deletedAt === null) {
      activeNodeIds.add(node.id);
    }
  }

  for (let i = 0; i < nextNodes.length; i += 1) {
    const node = nextNodes[i];
    if (!node || node.deletedAt !== null) {
      continue;
    }
    const deadParent = node.parentId !== null && !activeNodeIds.has(node.parentId);
    const nextParentId = deadParent ? null : node.parentId;
    const badSelection =
      node.sourceSelection !== undefined &&
      node.sourceSelection !== null &&
      (!activeNodeIds.has(node.sourceSelection.sourceNodeId) ||
        node.sourceSelection.sourceNodeId !== nextParentId);
    if (deadParent || badSelection) {
      const fixed: CanvasNode = {
        ...node,
        parentId: nextParentId,
        ...(badSelection ? { sourceSelection: null } : {}),
        updatedAt: nextMonotonicTimestamp(ts, node.updatedAt),
      } as CanvasNode;
      nextNodes[i] = fixed;
      if (Object.hasOwn(restoredPreviousNodes, fixed.id)) {
        restoredPreviousNodes[fixed.id] = cloneNode(fixed);
      }
    }
  }

  // Restore deleted edges using FRESH UUIDs, enforcing skipped-node protection, dedup, and DAG acyclicity.
  const restoredEdgeIdMap: Record<string, string> = {};
  const restoredDeletedEdges: CanvasEdge[] = [];
  for (const oldEdge of entry.deletedEdges) {
    const mappedSrc = Object.hasOwn(restoredNodeIdMap, oldEdge.sourceNodeId)
      ? (restoredNodeIdMap[oldEdge.sourceNodeId] ?? oldEdge.sourceNodeId)
      : oldEdge.sourceNodeId;
    const mappedTgt = Object.hasOwn(restoredNodeIdMap, oldEdge.targetNodeId)
      ? (restoredNodeIdMap[oldEdge.targetNodeId] ?? oldEdge.targetNodeId)
      : oldEdge.targetNodeId;
    if (!activeNodeIds.has(mappedSrc) || !activeNodeIds.has(mappedTgt) || mappedSrc === mappedTgt) {
      continue;
    }
    if (hasActiveDuplicateEdge(nextEdges, mappedSrc, mappedTgt, oldEdge.kind)) {
      continue;
    }
    if (oldEdge.kind === "branch") {
      // Never restore an old conflicting incoming branch edge onto a skipped externally modified node
      // or onto a node that already has an active incoming branch edge.
      if (skippedNodeSet.has(mappedTgt)) {
        continue;
      }
      const existingIncomingBranch = findActiveIncomingBranchEdge(nextEdges, mappedTgt);
      if (existingIncomingBranch) {
        const tgtIdx = nodeIdxById.get(mappedTgt);
        const tgtNode = tgtIdx !== undefined ? nextNodes[tgtIdx] : undefined;
        if (
          tgtIdx !== undefined &&
          tgtNode &&
          tgtNode.deletedAt === null &&
          tgtNode.parentId !== existingIncomingBranch.sourceNodeId
        ) {
          const aligned: CanvasNode = {
            ...tgtNode,
            parentId: existingIncomingBranch.sourceNodeId,
            ...(tgtNode.sourceSelection !== undefined &&
            tgtNode.sourceSelection !== null &&
            tgtNode.sourceSelection.sourceNodeId !== existingIncomingBranch.sourceNodeId
              ? { sourceSelection: null }
              : {}),
            updatedAt: nextMonotonicTimestamp(ts, tgtNode.updatedAt),
          } as CanvasNode;
          nextNodes[tgtIdx] = aligned;
          if (Object.hasOwn(restoredPreviousNodes, aligned.id)) {
            restoredPreviousNodes[aligned.id] = cloneNode(aligned);
          }
        }
        continue;
      }
      // Enforce DAG acyclicity before restoring any branch edge.
      if (wouldCreateCycle(nextEdges, mappedSrc, mappedTgt)) {
        const tgtIdx = nodeIdxById.get(mappedTgt);
        const tgtNode = tgtIdx !== undefined ? nextNodes[tgtIdx] : undefined;
        if (
          tgtIdx !== undefined &&
          tgtNode &&
          tgtNode.deletedAt === null &&
          tgtNode.parentId === mappedSrc
        ) {
          const detached: CanvasNode = {
            ...tgtNode,
            parentId: null,
            ...(tgtNode.sourceSelection !== undefined && tgtNode.sourceSelection !== null
              ? { sourceSelection: null }
              : {}),
            updatedAt: nextMonotonicTimestamp(ts, tgtNode.updatedAt),
          } as CanvasNode;
          nextNodes[tgtIdx] = detached;
          if (Object.hasOwn(restoredPreviousNodes, detached.id)) {
            restoredPreviousNodes[detached.id] = cloneNode(detached);
          }
        }
        continue;
      }
    }

    const freshEdgeId = generateId("edge");
    restoredEdgeIdMap[oldEdge.id] = freshEdgeId;
    const restoredEdge: CanvasEdge = {
      ...cloneEdge(oldEdge),
      id: freshEdgeId,
      sourceNodeId: mappedSrc,
      targetNodeId: mappedTgt,
      deletedAt: null,
      updatedAt: nextMonotonicTimestamp(ts, oldEdge.updatedAt),
    };
    nextEdges.push(restoredEdge);
    restoredDeletedEdges.push(cloneEdge(restoredEdge));
  }

  // Capture final state of restored deleted nodes (after parent/cycle validation).
  const restoredDeletedNodes: CanvasNode[] = [];
  for (const freshId of restoredDeletedNodeIds) {
    const idx = nodeIdxById.get(freshId);
    const node = idx !== undefined ? nextNodes[idx] : undefined;
    if (node) {
      restoredDeletedNodes.push(cloneNode(node));
    }
  }

  // Build a redo entry carrying ONLY actually soft-deleted created edges & fresh restored IDs!
  const redoCreatedNodeIds = entry.createdNodeIds.filter((id) => deletedCreatedNodeIds.has(id));
  const redoCreatedEdgeIds = entry.createdEdgeIds.filter((id) =>
    actuallyDeletedCreatedEdgeIds.has(id),
  );
  const redoCreatedNodesSnapshot: Record<string, CanvasNode> = {};
  for (const id of redoCreatedNodeIds) {
    const snap = entry.createdNodesSnapshot[id];
    if (snap) {
      redoCreatedNodesSnapshot[id] = cloneNode(snap);
    }
  }
  const redoCreatedEdgesSnapshot: Record<string, CanvasEdge> = {};
  for (const id of redoCreatedEdgeIds) {
    const snap = entry.createdEdgesSnapshot[id];
    if (snap) {
      redoCreatedEdgesSnapshot[id] = cloneEdge(snap);
    }
  }

  const redoPreviousNodes: Record<string, CanvasNode> = {};
  const redoAfterNodes: Record<string, CanvasNode> = {};
  for (const [id, restoredPrev] of Object.entries(restoredPreviousNodes)) {
    redoPreviousNodes[id] = cloneNode(restoredPrev);
    const origAfter = entry.afterNodes[id];
    if (origAfter) {
      redoAfterNodes[id] = cloneNode(origAfter);
    }
  }
  const redoPreviousEdges: Record<string, CanvasEdge> = {};
  const redoAfterEdges: Record<string, CanvasEdge> = {};
  for (const [id, restoredPrev] of Object.entries(restoredPreviousEdges)) {
    redoPreviousEdges[id] = cloneEdge(restoredPrev);
    const origAfter = entry.afterEdges[id];
    if (origAfter) {
      redoAfterEdges[id] = cloneEdge(origAfter);
    }
  }

  const undoPinnedUpdates: Record<string, boolean> = {};
  const redoPreviousPinned: Record<string, boolean> = {};
  const redoAfterPinned: Record<string, boolean> = {};
  if (entry.previousPinned) {
    for (const [oldId, prevPinned] of Object.entries(entry.previousPinned)) {
      if (skippedNodeSet.has(oldId)) {
        continue;
      }
      const mappedId = Object.hasOwn(restoredNodeIdMap, oldId)
        ? (restoredNodeIdMap[oldId] ?? oldId)
        : oldId;
      const isActive = activeNodeIds.has(mappedId);
      if (prevPinned && !isActive) {
        continue;
      }
      if (!isActive && !deletedCreatedNodeIds.has(oldId)) {
        continue;
      }
      undoPinnedUpdates[mappedId] = prevPinned;
      redoPreviousPinned[mappedId] = prevPinned;
      if (entry.afterPinned && Object.hasOwn(entry.afterPinned, oldId)) {
        const afterVal = entry.afterPinned[oldId];
        if (afterVal !== undefined) {
          redoAfterPinned[mappedId] = afterVal;
        }
      }
    }
  }
  const hasPinnedUpdates = Object.keys(undoPinnedUpdates).length > 0;

  const redoEntry: BrainstormTurnUndoEntry = {
    turnId: entry.turnId,
    ...(entry.chatMessageId !== undefined ? { chatMessageId: entry.chatMessageId } : {}),
    workspaceId: entry.workspaceId,
    appliedAt: entry.appliedAt,
    createdNodeIds: redoCreatedNodeIds,
    createdEdgeIds: redoCreatedEdgeIds,
    createdNodesSnapshot: redoCreatedNodesSnapshot,
    createdEdgesSnapshot: redoCreatedEdgesSnapshot,
    previousNodes: redoPreviousNodes,
    afterNodes: redoAfterNodes,
    previousEdges: redoPreviousEdges,
    afterEdges: redoAfterEdges,
    deletedNodes: restoredDeletedNodes,
    deletedEdges: restoredDeletedEdges,
    ...(hasPinnedUpdates
      ? { previousPinned: redoPreviousPinned, afterPinned: redoAfterPinned }
      : {}),
  };

  return {
    state: {
      workspaceId: state.workspaceId,
      nodes: nextNodes,
      edges: nextEdges,
    },
    restoredNodeIdMap,
    restoredEdgeIdMap,
    skippedModifiedNodeIds,
    partial: skippedModifiedNodeIds.length > 0,
    ...(hasPinnedUpdates ? { pinnedUpdates: undoPinnedUpdates } : {}),
    redoEntry,
  };
}

/**
 * Re-applies an undone Brainstorm turn cleanly while preserving Tombstone Non-Resurrection:
 * - Re-creates previously undone created nodes & edges using **fresh UUIDs** and remaps all
 *   internal `parentId`, `sourceSelection.sourceNodeId`, and edge endpoints.
 * - Re-applies modified pre-existing node & edge updates (skipping externally modified items if enabled).
 * - Soft-deletes non-skipped nodes & edges that were restored during undo, detaching surviving
 *   children and preserving incoming branch edges of skipped nodes.
 * - Deduplicates edges and enforces `activeNodeIds` and `wouldCreateCycle` DAG acyclicity.
 * Returns a fresh `undoEntry` supporting further `undoBrainstormTurn()` calls.
 */
export function redoBrainstormTurn(
  state: GraphOpsState,
  redoEntry: BrainstormTurnUndoEntry,
  options: RedoBrainstormTurnOptions = {},
): RedoBrainstormTurnResult {
  const now = options.now ?? (() => Date.now());
  const generateId = options.generateId ?? defaultGenerateId;
  const skipExternallyModified = options.skipExternallyModified ?? true;
  const ts = now();

  const nextNodes = state.nodes.map(cloneNode);
  const nextEdges = state.edges.map(cloneEdge);
  const nodeIdxById = new Map<string, number>();
  for (let i = 0; i < nextNodes.length; i += 1) {
    const n = nextNodes[i];
    if (n) {
      nodeIdxById.set(n.id, i);
    }
  }
  const edgeIdxById = new Map<string, number>();
  for (let i = 0; i < nextEdges.length; i += 1) {
    const e = nextEdges[i];
    if (e) {
      edgeIdxById.set(e.id, i);
    }
  }

  const skippedModifiedNodeIds: string[] = [];
  const skippedNodeSet = new Set<string>();
  const markSkippedNode = (nodeId: string): void => {
    if (!skippedNodeSet.has(nodeId)) {
      skippedNodeSet.add(nodeId);
      skippedModifiedNodeIds.push(nodeId);
    }
  };

  // 1. Re-create turn's created nodes using FRESH UUIDs (never resurrect tombstoned IDs).
  const redoNodeIdMap: Record<string, string> = {};
  for (const oldCreatedId of redoEntry.createdNodeIds) {
    if (Object.hasOwn(redoEntry.createdNodesSnapshot, oldCreatedId)) {
      redoNodeIdMap[oldCreatedId] = generateId("node");
    }
  }

  const nextCreatedNodeIds: string[] = [];
  const nextCreatedNodesSnapshot: Record<string, CanvasNode> = {};
  for (const oldCreatedId of redoEntry.createdNodeIds) {
    const snap = redoEntry.createdNodesSnapshot[oldCreatedId];
    const freshId = redoNodeIdMap[oldCreatedId];
    if (!snap || !freshId) {
      continue;
    }
    const mappedParent =
      snap.parentId !== null && Object.hasOwn(redoNodeIdMap, snap.parentId)
        ? (redoNodeIdMap[snap.parentId] ?? snap.parentId)
        : snap.parentId;
    const mappedSelection =
      snap.sourceSelection !== undefined &&
      snap.sourceSelection !== null &&
      Object.hasOwn(redoNodeIdMap, snap.sourceSelection.sourceNodeId)
        ? {
            ...snap.sourceSelection,
            sourceNodeId:
              redoNodeIdMap[snap.sourceSelection.sourceNodeId] ?? snap.sourceSelection.sourceNodeId,
          }
        : snap.sourceSelection;

    const recreated: CanvasNode = {
      ...cloneNode(snap),
      id: freshId,
      parentId: mappedParent,
      ...(mappedSelection !== undefined ? { sourceSelection: mappedSelection } : {}),
      deletedAt: null,
      updatedAt: nextMonotonicTimestamp(ts, snap.updatedAt),
    } as CanvasNode;

    nextNodes.push(recreated);
    nodeIdxById.set(recreated.id, nextNodes.length - 1);
    nextCreatedNodeIds.push(recreated.id);
    nextCreatedNodesSnapshot[recreated.id] = cloneNode(recreated);
  }

  // 2. Re-apply modifications to pre-existing nodes & edges.
  const nextPreviousNodes: Record<string, CanvasNode> = {};
  const nextAfterNodes: Record<string, CanvasNode> = {};
  for (const [nodeId, afterSnap] of Object.entries(redoEntry.afterNodes)) {
    const idx = nodeIdxById.get(nodeId);
    if (idx === undefined) {
      continue;
    }
    const current = nextNodes[idx];
    if (!current || current.deletedAt !== null) {
      continue;
    }
    const expectedBefore = redoEntry.previousNodes[nodeId];
    if (
      skipExternallyModified &&
      expectedBefore !== undefined &&
      current.updatedAt > expectedBefore.updatedAt
    ) {
      markSkippedNode(nodeId);
      continue;
    }
    nextPreviousNodes[nodeId] = cloneNode(current);
    const mappedParent =
      afterSnap.parentId !== null && Object.hasOwn(redoNodeIdMap, afterSnap.parentId)
        ? (redoNodeIdMap[afterSnap.parentId] ?? afterSnap.parentId)
        : afterSnap.parentId;
    const mappedSelection =
      afterSnap.sourceSelection !== undefined &&
      afterSnap.sourceSelection !== null &&
      Object.hasOwn(redoNodeIdMap, afterSnap.sourceSelection.sourceNodeId)
        ? {
            ...afterSnap.sourceSelection,
            sourceNodeId:
              redoNodeIdMap[afterSnap.sourceSelection.sourceNodeId] ??
              afterSnap.sourceSelection.sourceNodeId,
          }
        : afterSnap.sourceSelection;
    const reapplied: CanvasNode = {
      ...cloneNode(afterSnap),
      parentId: mappedParent,
      ...(mappedSelection !== undefined ? { sourceSelection: mappedSelection } : {}),
      updatedAt: nextMonotonicTimestamp(ts, current.updatedAt),
    } as CanvasNode;
    nextNodes[idx] = reapplied;
    nextAfterNodes[nodeId] = cloneNode(reapplied);
  }

  const nextPreviousEdges: Record<string, CanvasEdge> = {};
  const nextAfterEdges: Record<string, CanvasEdge> = {};
  for (const [edgeId, afterEdge] of Object.entries(redoEntry.afterEdges)) {
    const idx = edgeIdxById.get(edgeId);
    if (idx === undefined) {
      continue;
    }
    const current = nextEdges[idx];
    if (!current || current.deletedAt !== null) {
      continue;
    }
    const expectedBeforeEdge = redoEntry.previousEdges[edgeId];
    if (
      skipExternallyModified &&
      expectedBeforeEdge !== undefined &&
      current.updatedAt > expectedBeforeEdge.updatedAt
    ) {
      continue;
    }
    nextPreviousEdges[edgeId] = cloneEdge(current);
    const reapplied: CanvasEdge = {
      ...cloneEdge(afterEdge),
      updatedAt: nextMonotonicTimestamp(ts, current.updatedAt),
    };
    nextEdges[idx] = reapplied;
    nextAfterEdges[edgeId] = cloneEdge(reapplied);
  }

  // 3. Soft-delete nodes & edges that were restored during undo.
  const nextDeletedNodes: CanvasNode[] = [];
  const deletedNowNodeIds = new Set<string>();
  for (const targetNode of redoEntry.deletedNodes) {
    const idx = nodeIdxById.get(targetNode.id);
    if (idx === undefined) {
      continue;
    }
    const current = nextNodes[idx];
    if (!current || current.deletedAt !== null) {
      continue;
    }
    if (skipExternallyModified && current.updatedAt > targetNode.updatedAt) {
      markSkippedNode(targetNode.id);
      continue;
    }
    nextDeletedNodes.push(cloneNode(current));
    const delTs = nextMonotonicTimestamp(ts, current.updatedAt);
    nextNodes[idx] = { ...current, deletedAt: delTs, updatedAt: delTs };
    deletedNowNodeIds.add(targetNode.id);
  }

  // 3b. Detach surviving active child nodes pointing to any node re-deleted in Step 3.
  if (deletedNowNodeIds.size > 0) {
    for (let i = 0; i < nextNodes.length; i += 1) {
      const node = nextNodes[i];
      if (!node || node.deletedAt !== null) {
        continue;
      }
      const parentDeleted = node.parentId !== null && deletedNowNodeIds.has(node.parentId);
      const selectionDeleted =
        node.sourceSelection !== undefined &&
        node.sourceSelection !== null &&
        deletedNowNodeIds.has(node.sourceSelection.sourceNodeId);
      if (parentDeleted || selectionDeleted) {
        const detached: CanvasNode = {
          ...node,
          ...(parentDeleted ? { parentId: null } : {}),
          ...(parentDeleted || selectionDeleted ? { sourceSelection: null } : {}),
          updatedAt: nextMonotonicTimestamp(ts, node.updatedAt),
        } as CanvasNode;
        nextNodes[i] = detached;
        if (Object.hasOwn(nextCreatedNodesSnapshot, detached.id)) {
          nextCreatedNodesSnapshot[detached.id] = cloneNode(detached);
        } else if (Object.hasOwn(nextAfterNodes, detached.id)) {
          nextAfterNodes[detached.id] = cloneNode(detached);
        } else if (!Object.hasOwn(nextPreviousNodes, detached.id)) {
          nextPreviousNodes[detached.id] = cloneNode(node);
          nextAfterNodes[detached.id] = cloneNode(detached);
        }
      }
    }
  }

  // 3c. Soft-delete edges incident to deletedNowNodeIds or in deletedEdgeTargets,
  // preserving incoming branch edges of skipped nodes whose endpoints remain alive.
  const activeNodeIds = new Set<string>();
  for (const n of nextNodes) {
    if (n.deletedAt === null) {
      activeNodeIds.add(n.id);
    }
  }

  const nextDeletedEdges: CanvasEdge[] = [];
  const deletedEdgeTargets = new Set(redoEntry.deletedEdges.map((e) => e.id));
  for (let i = 0; i < nextEdges.length; i += 1) {
    const edge = nextEdges[i];
    if (!edge || edge.deletedAt !== null) {
      continue;
    }
    const touchesDeletedNode =
      deletedNowNodeIds.has(edge.sourceNodeId) || deletedNowNodeIds.has(edge.targetNodeId);
    if (touchesDeletedNode) {
      nextDeletedEdges.push(cloneEdge(edge));
      const delTs = nextMonotonicTimestamp(ts, edge.updatedAt);
      nextEdges[i] = { ...edge, deletedAt: delTs, updatedAt: delTs };
      continue;
    }
    if (deletedEdgeTargets.has(edge.id)) {
      const preserveSkippedIncomingBranch =
        edge.kind === "branch" &&
        skippedNodeSet.has(edge.targetNodeId) &&
        activeNodeIds.has(edge.sourceNodeId) &&
        activeNodeIds.has(edge.targetNodeId);
      if (preserveSkippedIncomingBranch) {
        continue;
      }
      nextDeletedEdges.push(cloneEdge(edge));
      const delTs = nextMonotonicTimestamp(ts, edge.updatedAt);
      nextEdges[i] = { ...edge, deletedAt: delTs, updatedAt: delTs };
    }
  }

  // 3d. Enforce active-parent & sourceSelection invariants on all active nodes.
  for (let i = 0; i < nextNodes.length; i += 1) {
    const node = nextNodes[i];
    if (!node || node.deletedAt !== null) {
      continue;
    }
    const deadParent = node.parentId !== null && !activeNodeIds.has(node.parentId);
    const nextParentId = deadParent ? null : node.parentId;
    const badSelection =
      node.sourceSelection !== undefined &&
      node.sourceSelection !== null &&
      (!activeNodeIds.has(node.sourceSelection.sourceNodeId) ||
        node.sourceSelection.sourceNodeId !== nextParentId);
    if (deadParent || badSelection) {
      const fixed: CanvasNode = {
        ...node,
        parentId: nextParentId,
        ...(badSelection ? { sourceSelection: null } : {}),
        updatedAt: nextMonotonicTimestamp(ts, node.updatedAt),
      } as CanvasNode;
      nextNodes[i] = fixed;
      if (Object.hasOwn(nextCreatedNodesSnapshot, fixed.id)) {
        nextCreatedNodesSnapshot[fixed.id] = cloneNode(fixed);
      }
      if (Object.hasOwn(nextAfterNodes, fixed.id)) {
        nextAfterNodes[fixed.id] = cloneNode(fixed);
      }
    }
  }

  // 4. Re-create edges created in this turn using FRESH UUIDs, with dedup and DAG cycle check.
  const redoEdgeIdMap: Record<string, string> = {};
  const nextCreatedEdgeIds: string[] = [];
  const nextCreatedEdgesSnapshot: Record<string, CanvasEdge> = {};
  for (const oldEdgeId of redoEntry.createdEdgeIds) {
    const snap = redoEntry.createdEdgesSnapshot[oldEdgeId];
    if (!snap) {
      continue;
    }
    const mappedSrc = Object.hasOwn(redoNodeIdMap, snap.sourceNodeId)
      ? (redoNodeIdMap[snap.sourceNodeId] ?? snap.sourceNodeId)
      : snap.sourceNodeId;
    const mappedTgt = Object.hasOwn(redoNodeIdMap, snap.targetNodeId)
      ? (redoNodeIdMap[snap.targetNodeId] ?? snap.targetNodeId)
      : snap.targetNodeId;
    if (!activeNodeIds.has(mappedSrc) || !activeNodeIds.has(mappedTgt) || mappedSrc === mappedTgt) {
      continue;
    }
    if (hasActiveDuplicateEdge(nextEdges, mappedSrc, mappedTgt, snap.kind)) {
      continue;
    }
    if (snap.kind === "branch") {
      if (skippedNodeSet.has(mappedTgt)) {
        continue;
      }
      const existingIncomingBranch = findActiveIncomingBranchEdge(nextEdges, mappedTgt);
      if (existingIncomingBranch) {
        const tgtIdx = nodeIdxById.get(mappedTgt);
        const tgtNode = tgtIdx !== undefined ? nextNodes[tgtIdx] : undefined;
        if (
          tgtIdx !== undefined &&
          tgtNode &&
          tgtNode.deletedAt === null &&
          tgtNode.parentId !== existingIncomingBranch.sourceNodeId
        ) {
          const aligned: CanvasNode = {
            ...tgtNode,
            parentId: existingIncomingBranch.sourceNodeId,
            ...(tgtNode.sourceSelection !== undefined &&
            tgtNode.sourceSelection !== null &&
            tgtNode.sourceSelection.sourceNodeId !== existingIncomingBranch.sourceNodeId
              ? { sourceSelection: null }
              : {}),
            updatedAt: nextMonotonicTimestamp(ts, tgtNode.updatedAt),
          } as CanvasNode;
          nextNodes[tgtIdx] = aligned;
          if (Object.hasOwn(nextCreatedNodesSnapshot, aligned.id)) {
            nextCreatedNodesSnapshot[aligned.id] = cloneNode(aligned);
          }
          if (Object.hasOwn(nextAfterNodes, aligned.id)) {
            nextAfterNodes[aligned.id] = cloneNode(aligned);
          }
        }
        continue;
      }
      if (wouldCreateCycle(nextEdges, mappedSrc, mappedTgt)) {
        const tgtIdx = nodeIdxById.get(mappedTgt);
        const tgtNode = tgtIdx !== undefined ? nextNodes[tgtIdx] : undefined;
        if (
          tgtIdx !== undefined &&
          tgtNode &&
          tgtNode.deletedAt === null &&
          tgtNode.parentId === mappedSrc
        ) {
          const detached: CanvasNode = {
            ...tgtNode,
            parentId: null,
            ...(tgtNode.sourceSelection !== undefined && tgtNode.sourceSelection !== null
              ? { sourceSelection: null }
              : {}),
            updatedAt: nextMonotonicTimestamp(ts, tgtNode.updatedAt),
          } as CanvasNode;
          nextNodes[tgtIdx] = detached;
          if (Object.hasOwn(nextCreatedNodesSnapshot, detached.id)) {
            nextCreatedNodesSnapshot[detached.id] = cloneNode(detached);
          }
          if (Object.hasOwn(nextAfterNodes, detached.id)) {
            nextAfterNodes[detached.id] = cloneNode(detached);
          }
        }
        continue;
      }
    }
    const freshEdgeId = generateId("edge");
    redoEdgeIdMap[oldEdgeId] = freshEdgeId;
    const recreatedEdge: CanvasEdge = {
      ...cloneEdge(snap),
      id: freshEdgeId,
      sourceNodeId: mappedSrc,
      targetNodeId: mappedTgt,
      deletedAt: null,
      updatedAt: nextMonotonicTimestamp(ts, snap.updatedAt),
    };
    nextEdges.push(recreatedEdge);
    nextCreatedEdgeIds.push(recreatedEdge.id);
    nextCreatedEdgesSnapshot[recreatedEdge.id] = cloneEdge(recreatedEdge);
  }

  const redoPinnedUpdates: Record<string, boolean> = {};
  const nextPreviousPinned: Record<string, boolean> = {};
  const nextAfterPinned: Record<string, boolean> = {};
  if (redoEntry.afterPinned) {
    for (const [oldId, afterPinned] of Object.entries(redoEntry.afterPinned)) {
      if (skippedNodeSet.has(oldId)) {
        continue;
      }
      const mappedId = Object.hasOwn(redoNodeIdMap, oldId)
        ? (redoNodeIdMap[oldId] ?? oldId)
        : oldId;
      const isActive = activeNodeIds.has(mappedId);
      if (afterPinned && !isActive) {
        continue;
      }
      if (!isActive && !deletedNowNodeIds.has(oldId)) {
        continue;
      }
      redoPinnedUpdates[mappedId] = afterPinned;
      nextAfterPinned[mappedId] = afterPinned;
      if (redoEntry.previousPinned && Object.hasOwn(redoEntry.previousPinned, oldId)) {
        const prevVal = redoEntry.previousPinned[oldId];
        if (prevVal !== undefined) {
          nextPreviousPinned[mappedId] = prevVal;
        }
      }
    }
  }
  const hasRedoPinnedUpdates = Object.keys(redoPinnedUpdates).length > 0;

  const nextUndoEntry: BrainstormTurnUndoEntry = {
    turnId: redoEntry.turnId,
    ...(redoEntry.chatMessageId !== undefined ? { chatMessageId: redoEntry.chatMessageId } : {}),
    workspaceId: redoEntry.workspaceId,
    appliedAt: ts,
    createdNodeIds: nextCreatedNodeIds,
    createdEdgeIds: nextCreatedEdgeIds,
    createdNodesSnapshot: nextCreatedNodesSnapshot,
    createdEdgesSnapshot: nextCreatedEdgesSnapshot,
    previousNodes: nextPreviousNodes,
    afterNodes: nextAfterNodes,
    previousEdges: nextPreviousEdges,
    afterEdges: nextAfterEdges,
    deletedNodes: nextDeletedNodes,
    deletedEdges: nextDeletedEdges,
    ...(hasRedoPinnedUpdates
      ? { previousPinned: nextPreviousPinned, afterPinned: nextAfterPinned }
      : {}),
  };

  return {
    state: {
      workspaceId: state.workspaceId,
      nodes: nextNodes,
      edges: nextEdges,
    },
    redoNodeIdMap,
    redoEdgeIdMap,
    skippedModifiedNodeIds,
    partial: skippedModifiedNodeIds.length > 0,
    ...(hasRedoPinnedUpdates ? { pinnedUpdates: redoPinnedUpdates } : {}),
    undoEntry: nextUndoEntry,
  };
}
