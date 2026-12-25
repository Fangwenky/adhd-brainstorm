import {
  type CanvasEdge,
  type CanvasNode,
  type CanvasNodeKind,
  type NodeSourceCitation,
  normalizeVisibleNodeKind,
  sanitizeNodeSourceCitations,
  type TableData,
  type TimelineTask,
  type UserVisibleNodeKind,
} from "../schema/domain.js";
import { createSearchIndex, type SearchTargetKind } from "../search/searchIndex.js";
import { computeSubtreeCollapseState } from "./subtreeCollapse.js";
import { clampUtf16Safe } from "./tableClamp.js";

export const DEFAULT_READ_NODES_MAX_COUNT = 20;
export const MAX_READ_NODES_HARD_CAP = 50;
export const DEFAULT_READ_NODE_MAX_CHARS = 4_000;
export const MAX_READ_NODE_MAX_CHARS = 16_000;
export const DEFAULT_SEARCH_WORKSPACE_LIMIT = 10;
export const MAX_SEARCH_WORKSPACE_LIMIT = 50;

export interface ReadNodesToolInput {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeIds: readonly string[];
  readonly aliasToRealId?: Readonly<Record<string, string>>;
  readonly realIdToAlias?: Readonly<Record<string, string>>;
  readonly includeContent?: boolean;
  readonly maxCharsPerNode?: number;
  readonly maxNodeCount?: number;
}

export interface ReadNodeDetailItem {
  readonly nodeId: string;
  readonly alias: string;
  readonly kind: UserVisibleNodeKind;
  readonly title: string;
  readonly parentId: string | null;
  readonly isRoot: boolean;
  readonly collapsed: boolean;
  readonly content?: string;
  readonly contentTruncated?: boolean;
  readonly keyPoints?: readonly string[];
  readonly table?: TableData;
  readonly timeline?: TimelineTask;
  readonly sources?: readonly NodeSourceCitation[];
}

export interface ReadNodesToolResult {
  readonly nodes: readonly ReadNodeDetailItem[];
  readonly missingIds: readonly string[];
}

export interface SearchWorkspaceToolInput {
  readonly nodes: readonly CanvasNode[];
  readonly query: string;
  readonly kinds?: readonly UserVisibleNodeKind[];
  readonly limit?: number;
  readonly realIdToAlias?: Readonly<Record<string, string>>;
}

export interface SearchWorkspaceHitItem {
  readonly nodeId: string;
  readonly alias: string;
  readonly kind: UserVisibleNodeKind;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  readonly matchedField?: string;
}

export interface SearchWorkspaceToolResult {
  readonly query: string;
  readonly totalMatches: number;
  readonly hits: readonly SearchWorkspaceHitItem[];
}

export interface InspectBranchToolInput {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly rootNodeId: string;
  readonly maxDepth?: number;
  readonly aliasToRealId?: Readonly<Record<string, string>>;
  readonly realIdToAlias?: Readonly<Record<string, string>>;
  readonly pinnedNodeIds?: ReadonlySet<string> | readonly string[];
  readonly collapsedNodeIds?: ReadonlySet<string> | readonly string[];
}

export interface InspectBranchNodeEntry {
  readonly nodeId: string;
  readonly alias: string;
  readonly title: string;
  readonly kind: UserVisibleNodeKind;
  readonly depth: number;
  readonly parentId: string | null;
  readonly collapsed: boolean;
  readonly hiddenDescendantCount: number;
  readonly directChildCount: number;
  readonly hasContent: boolean;
  readonly sourceCount: number;
  readonly pinned?: boolean;
}

export interface InspectBranchCrossLink {
  readonly edgeId: string;
  readonly sourceId: string;
  readonly sourceAlias: string;
  readonly targetId: string;
  readonly targetAlias: string;
  readonly label: string;
}

export interface InspectBranchToolResult {
  readonly found: boolean;
  readonly rootNodeId: string;
  readonly rootAlias: string;
  readonly totalDescendantCount: number;
  readonly truncatedByDepth: boolean;
  readonly nodes: readonly InspectBranchNodeEntry[];
  readonly crossLinks: readonly InspectBranchCrossLink[];
}

function resolveRealNodeId(
  rawId: string,
  aliasToRealId?: Readonly<Record<string, string>>,
): string {
  const trimmed = rawId.trim();
  if (!aliasToRealId) {
    return trimmed;
  }
  if (Object.hasOwn(aliasToRealId, rawId)) {
    return aliasToRealId[rawId] ?? trimmed;
  }
  if (Object.hasOwn(aliasToRealId, trimmed)) {
    return aliasToRealId[trimmed] ?? trimmed;
  }
  return trimmed;
}

function resolveAliasForNode(
  realId: string,
  realIdToAlias?: Readonly<Record<string, string>>,
): string {
  if (realIdToAlias && Object.hasOwn(realIdToAlias, realId)) {
    const alias = realIdToAlias[realId];
    if (alias !== undefined && alias.length > 0) {
      return alias;
    }
  }
  return realId;
}

function toReadonlySet(
  input: ReadonlySet<string> | readonly string[] | undefined,
): ReadonlySet<string> {
  if (!input) {
    return new Set<string>();
  }
  if (input instanceof Set) {
    return input;
  }
  return new Set<string>(input);
}

function clampBoundedInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.floor(value)));
}

/**
 * Reads full details (title, kind, body truncated by `maxCharsPerNode`, keyPoints, table,
 * timeline, and verified `aiMeta.sources`) for requested canvas nodes, clearly listing
 * unknown or deleted node IDs in `missingIds`.
 */
export function executeReadNodesTool(input: ReadNodesToolInput): ReadNodesToolResult {
  if (input.nodeIds.length === 0) {
    return {
      nodes: [],
      missingIds: [],
    };
  }

  const activeNodeById = new Map<string, CanvasNode>();
  for (const node of input.nodes) {
    if (node.deletedAt === null) {
      activeNodeById.set(node.id, node);
    }
  }

  const includeContent = input.includeContent ?? true;
  const maxChars = clampBoundedInt(
    input.maxCharsPerNode,
    DEFAULT_READ_NODE_MAX_CHARS,
    0,
    MAX_READ_NODE_MAX_CHARS,
  );
  const maxNodes = clampBoundedInt(
    input.maxNodeCount,
    DEFAULT_READ_NODES_MAX_COUNT,
    1,
    MAX_READ_NODES_HARD_CAP,
  );

  const items: ReadNodeDetailItem[] = [];
  const missingIds: string[] = [];
  const seenResolvedIds = new Set<string>();
  const seenMissingIds = new Set<string>();

  for (const rawId of input.nodeIds) {
    const trimmedRaw = rawId.trim();
    if (trimmedRaw.length === 0) {
      continue;
    }
    const realId = resolveRealNodeId(rawId, input.aliasToRealId);
    const node = activeNodeById.get(realId);
    if (!node) {
      if (!seenMissingIds.has(trimmedRaw)) {
        seenMissingIds.add(trimmedRaw);
        missingIds.push(trimmedRaw);
      }
      continue;
    }
    if (seenResolvedIds.has(node.id)) {
      continue;
    }
    if (items.length >= maxNodes) {
      break;
    }
    seenResolvedIds.add(node.id);

    const visibleKind = normalizeVisibleNodeKind(node.kind);
    const sanitizedSources = node.aiMeta?.sources
      ? sanitizeNodeSourceCitations(node.aiMeta.sources)
      : [];
    const keyPoints =
      node.aiMeta?.keyPoints && node.aiMeta.keyPoints.length > 0
        ? [...node.aiMeta.keyPoints]
        : undefined;

    let content: string | undefined;
    let contentTruncated: boolean | undefined;
    if (includeContent) {
      if (node.content.length > maxChars) {
        content = clampUtf16Safe(node.content, maxChars);
        contentTruncated = true;
      } else {
        content = node.content;
        contentTruncated = false;
      }
    }

    items.push({
      nodeId: node.id,
      alias: resolveAliasForNode(node.id, input.realIdToAlias),
      kind: visibleKind,
      title: node.title,
      parentId: node.parentId,
      isRoot: node.isRoot,
      collapsed: node.collapsed,
      ...(includeContent ? { content, contentTruncated } : {}),
      ...(keyPoints !== undefined ? { keyPoints } : {}),
      ...(node.kind === "table" ? { table: node.table } : {}),
      ...(node.kind === "timeline_task" ? { timeline: node.timeline } : {}),
      ...(sanitizedSources.length > 0 ? { sources: sanitizedSources } : {}),
    });
  }

  return {
    nodes: items,
    missingIds,
  };
}

/**
 * Searches active nodes in the workspace using the shared `createSearchIndex` engine,
 * supporting card-kind filtering (`note` includes legacy `ai_branch`), ranked scoring,
 * and highlighted contextual snippets.
 */
export function executeSearchWorkspaceTool(
  input: SearchWorkspaceToolInput,
): SearchWorkspaceToolResult {
  const query = input.query;
  if (query.trim().length === 0) {
    return {
      query,
      totalMatches: 0,
      hits: [],
    };
  }

  const activeNodes = input.nodes.filter((node) => node.deletedAt === null);
  if (activeNodes.length === 0) {
    return {
      query,
      totalMatches: 0,
      hits: [],
    };
  }

  const limit = clampBoundedInt(
    input.limit,
    DEFAULT_SEARCH_WORKSPACE_LIMIT,
    0,
    MAX_SEARCH_WORKSPACE_LIMIT,
  );

  let expandedKinds: SearchTargetKind[] | undefined;
  if (input.kinds && input.kinds.length > 0) {
    const kindSet = new Set<SearchTargetKind>();
    for (const kind of input.kinds) {
      kindSet.add(kind);
      if (kind === "note") {
        kindSet.add("ai_branch");
      }
    }
    expandedKinds = Array.from(kindSet);
  }

  const index = createSearchIndex({
    workspaces: [],
    nodes: activeNodes,
  });

  const allHits = index
    .search(query, {
      ...(expandedKinds !== undefined ? { kinds: expandedKinds } : {}),
      limit: activeNodes.length,
      snippetMaxChars: 140,
    })
    .filter((hit) => hit.entity === "node");

  const sliced = limit > 0 ? allHits.slice(0, limit) : [];

  return {
    query,
    totalMatches: allHits.length,
    hits: sliced.map((hit) => ({
      nodeId: hit.id,
      alias: resolveAliasForNode(hit.id, input.realIdToAlias),
      kind: normalizeVisibleNodeKind(hit.kind as CanvasNodeKind),
      title: hit.title,
      snippet: hit.snippet,
      score: hit.score,
      matchedField: hit.matchedField,
    })),
  };
}

function buildOrderedChildrenMap(
  activeNodes: readonly CanvasNode[],
  activeEdges: readonly CanvasEdge[],
): ReadonlyMap<string, readonly string[]> {
  const activeIdSet = new Set<string>();
  const orderIndex = new Map<string, number>();
  for (let i = 0; i < activeNodes.length; i += 1) {
    const node = activeNodes[i];
    if (node) {
      activeIdSet.add(node.id);
      orderIndex.set(node.id, i);
    }
  }

  const childrenSets = new Map<string, Set<string>>();
  const addChild = (parentId: string, childId: string): void => {
    if (parentId === childId || !activeIdSet.has(parentId) || !activeIdSet.has(childId)) {
      return;
    }
    let set = childrenSets.get(parentId);
    if (!set) {
      set = new Set<string>();
      childrenSets.set(parentId, set);
    }
    set.add(childId);
  };

  for (const edge of activeEdges) {
    if (edge.kind === "branch") {
      addChild(edge.sourceNodeId, edge.targetNodeId);
    }
  }
  for (const node of activeNodes) {
    if (node.parentId !== null) {
      addChild(node.parentId, node.id);
    }
  }

  const ordered = new Map<string, readonly string[]>();
  for (const [parentId, set] of childrenSets) {
    const sorted = Array.from(set).sort((a, b) => {
      const ia = orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER;
      const ib = orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER;
      return ia - ib;
    });
    ordered.set(parentId, sorted);
  }
  return ordered;
}

function collectReachableSubtreeIds(
  rootId: string,
  childrenByParentId: ReadonlyMap<string, readonly string[]>,
): ReadonlySet<string> {
  const reachable = new Set<string>([rootId]);
  const queue: string[] = [rootId];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === undefined) {
      break;
    }
    const children = childrenByParentId.get(current);
    if (!children) {
      continue;
    }
    for (const childId of children) {
      if (!reachable.has(childId)) {
        reachable.add(childId);
        queue.push(childId);
      }
    }
  }
  return reachable;
}

/**
 * Traverses the active tree branch rooted at `rootNodeId` with cycle protection and `maxDepth`
 * bounding, returning node hierarchy entries (including `collapsed`, `+N` hidden descendant count,
 * `pinned` status, and source counts) alongside all associated active `cross_link` edges.
 */
export function executeInspectBranchTool(input: InspectBranchToolInput): InspectBranchToolResult {
  const resolvedRootId = resolveRealNodeId(input.rootNodeId, input.aliasToRealId);
  const rootAlias = resolveAliasForNode(resolvedRootId, input.realIdToAlias);

  const activeNodes: CanvasNode[] = [];
  const activeNodeById = new Map<string, CanvasNode>();
  for (const node of input.nodes) {
    if (node.deletedAt === null) {
      activeNodes.push(node);
      activeNodeById.set(node.id, node);
    }
  }

  const rootNode = activeNodeById.get(resolvedRootId);
  if (!rootNode) {
    return {
      found: false,
      rootNodeId: resolvedRootId,
      rootAlias,
      totalDescendantCount: 0,
      truncatedByDepth: false,
      nodes: [],
      crossLinks: [],
    };
  }

  const activeEdges = input.edges.filter((edge) => edge.deletedAt === null);
  const childrenByParentId = buildOrderedChildrenMap(activeNodes, activeEdges);

  const collapsedSet = new Set<string>(toReadonlySet(input.collapsedNodeIds));
  for (const node of activeNodes) {
    if (node.collapsed) {
      collapsedSet.add(node.id);
    }
  }
  const pinnedSet = toReadonlySet(input.pinnedNodeIds);
  const collapseState = computeSubtreeCollapseState(activeNodes, activeEdges, collapsedSet);

  const maxDepth =
    input.maxDepth !== undefined && Number.isFinite(input.maxDepth)
      ? Math.max(0, Math.floor(input.maxDepth))
      : Number.POSITIVE_INFINITY;

  const entries: InspectBranchNodeEntry[] = [];
  const visited = new Set<string>([rootNode.id]);
  const queue: Array<{ readonly id: string; readonly depth: number }> = [
    { id: rootNode.id, depth: 0 },
  ];
  let truncatedByDepth = false;
  let head = 0;

  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (!current) {
      break;
    }
    const node = activeNodeById.get(current.id);
    if (!node) {
      continue;
    }
    const directChildren = childrenByParentId.get(node.id) ?? [];
    const sourceCount = node.aiMeta?.sources
      ? sanitizeNodeSourceCitations(node.aiMeta.sources).length
      : 0;

    entries.push({
      nodeId: node.id,
      alias: resolveAliasForNode(node.id, input.realIdToAlias),
      title: node.title,
      kind: normalizeVisibleNodeKind(node.kind),
      depth: current.depth,
      parentId: node.parentId,
      collapsed: collapsedSet.has(node.id),
      hiddenDescendantCount: collapseState.hiddenDescendantCountByNodeId.get(node.id) ?? 0,
      directChildCount: collapseState.childCountByNodeId.get(node.id) ?? 0,
      hasContent: node.content.trim().length > 0,
      sourceCount,
      pinned: pinnedSet.has(node.id),
    });

    for (const childId of directChildren) {
      if (visited.has(childId)) {
        continue;
      }
      if (current.depth >= maxDepth) {
        truncatedByDepth = true;
        continue;
      }
      visited.add(childId);
      queue.push({ id: childId, depth: current.depth + 1 });
    }
  }

  const fullSubtreeIds = collectReachableSubtreeIds(rootNode.id, childrenByParentId);
  const crossLinks: InspectBranchCrossLink[] = [];
  const seenCrossLinkIds = new Set<string>();

  for (const edge of activeEdges) {
    if (edge.kind !== "cross_link" || seenCrossLinkIds.has(edge.id)) {
      continue;
    }
    if (!activeNodeById.has(edge.sourceNodeId) || !activeNodeById.has(edge.targetNodeId)) {
      continue;
    }
    if (!fullSubtreeIds.has(edge.sourceNodeId) && !fullSubtreeIds.has(edge.targetNodeId)) {
      continue;
    }
    seenCrossLinkIds.add(edge.id);
    crossLinks.push({
      edgeId: edge.id,
      sourceId: edge.sourceNodeId,
      sourceAlias: resolveAliasForNode(edge.sourceNodeId, input.realIdToAlias),
      targetId: edge.targetNodeId,
      targetAlias: resolveAliasForNode(edge.targetNodeId, input.realIdToAlias),
      label: edge.label,
    });
  }

  return {
    found: true,
    rootNodeId: rootNode.id,
    rootAlias,
    totalDescendantCount: collapseState.descendantCountByNodeId.get(rootNode.id) ?? 0,
    truncatedByDepth,
    nodes: entries,
    crossLinks,
  };
}
