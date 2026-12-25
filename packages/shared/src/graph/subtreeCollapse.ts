import type { CanvasEdgeKind } from "../schema/domain.js";

/** Minimal structural node contract compatible with `CanvasNode`. */
export interface SubtreeNodeLike {
  readonly id: string;
  readonly parentId: string | null;
  readonly deletedAt: number | null;
}

/** Minimal structural edge contract compatible with `CanvasEdge`. */
export interface SubtreeEdgeLike {
  readonly id: string;
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly kind: CanvasEdgeKind;
  readonly deletedAt: number | null;
}

export interface SubtreeCollapseState {
  /** All active descendant node IDs hidden by at least one collapsed tree ancestor. */
  readonly hiddenNodeIds: ReadonlySet<string>;
  /**
   * All active edge IDs (both `branch` and `cross_link`) with at least one endpoint in
   * `hiddenNodeIds`, preventing dangling edges to hidden nodes.
   */
  readonly hiddenEdgeIds: ReadonlySet<string>;
  /** Direct active tree child count for every active node (0 for leaves). */
  readonly childCountByNodeId: ReadonlyMap<string, number>;
  /** Total unique active strict descendant count beneath every active node (0 for leaves). */
  readonly descendantCountByNodeId: ReadonlyMap<string, number>;
  /**
   * Total unique active descendant count hidden beneath each collapsed node in
   * `prunedCollapsedIds` (including descendants inside nested collapsed sub-branches).
   */
  readonly hiddenDescendantCountByNodeId: ReadonlyMap<string, number>;
  /** Validated subset of `collapsedNodeIds` containing only active nodes with >= 1 active child. */
  readonly prunedCollapsedIds: ReadonlySet<string>;
}

interface ActiveTreeIndex {
  readonly activeNodeIds: ReadonlySet<string>;
  readonly activeNodeOrder: readonly string[];
  readonly childrenByParentId: ReadonlyMap<string, ReadonlySet<string>>;
  readonly parentsByChildId: ReadonlyMap<string, ReadonlySet<string>>;
  readonly childCountByNodeId: ReadonlyMap<string, number>;
}

function addDirectedLink(map: Map<string, Set<string>>, fromId: string, toId: string): void {
  let set = map.get(fromId);
  if (!set) {
    set = new Set<string>();
    map.set(fromId, set);
  }
  set.add(toId);
}

/**
 * Builds directed active tree parent/child adjacency strictly from:
 * 1. Active `branch` edges (`edge.deletedAt === null && edge.kind === "branch"`), and
 * 2. Active nodes' `parentId` links (`node.parentId !== null`).
 *
 * `cross_link` edges are strictly excluded so cross-branch references never hijack subtree
 * ownership or hide unrelated branches. Self-loops are ignored.
 */
function buildActiveTreeIndex(
  nodes: readonly SubtreeNodeLike[],
  edges: readonly SubtreeEdgeLike[],
): ActiveTreeIndex {
  const activeNodeIds = new Set<string>();
  const activeNodeOrder: string[] = [];
  const activeNodes: SubtreeNodeLike[] = [];

  for (const node of nodes) {
    if (node.deletedAt !== null) {
      continue;
    }
    if (!activeNodeIds.has(node.id)) {
      activeNodeIds.add(node.id);
      activeNodeOrder.push(node.id);
      activeNodes.push(node);
    }
  }

  const childrenByParentId = new Map<string, Set<string>>();
  const parentsByChildId = new Map<string, Set<string>>();

  for (const edge of edges) {
    if (
      edge.deletedAt !== null ||
      edge.kind !== "branch" ||
      edge.sourceNodeId === edge.targetNodeId ||
      !activeNodeIds.has(edge.sourceNodeId) ||
      !activeNodeIds.has(edge.targetNodeId)
    ) {
      continue;
    }
    addDirectedLink(childrenByParentId, edge.sourceNodeId, edge.targetNodeId);
    addDirectedLink(parentsByChildId, edge.targetNodeId, edge.sourceNodeId);
  }

  for (const node of activeNodes) {
    if (node.parentId === null || node.parentId === node.id || !activeNodeIds.has(node.parentId)) {
      continue;
    }
    addDirectedLink(childrenByParentId, node.parentId, node.id);
    addDirectedLink(parentsByChildId, node.id, node.parentId);
  }

  const childCountByNodeId = new Map<string, number>();
  for (const nodeId of activeNodeOrder) {
    childCountByNodeId.set(nodeId, childrenByParentId.get(nodeId)?.size ?? 0);
  }

  return {
    activeNodeIds,
    activeNodeOrder,
    childrenByParentId,
    parentsByChildId,
    childCountByNodeId,
  };
}

/**
 * Collects all strict active descendants reachable from `rootId` along active tree edges.
 * Uses a `visited` set initialized with `rootId` so dirty cycles terminate in O(V + E)
 * and `rootId` itself is never counted as its own descendant.
 */
function collectStrictDescendants(
  rootId: string,
  childrenByParentId: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const descendants = new Set<string>();
  const visited = new Set<string>([rootId]);
  const directChildren = childrenByParentId.get(rootId);
  if (!directChildren || directChildren.size === 0) {
    return descendants;
  }

  const queue: string[] = [];
  for (const childId of directChildren) {
    if (!visited.has(childId)) {
      visited.add(childId);
      descendants.add(childId);
      queue.push(childId);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const currentId = queue[head];
    head += 1;
    if (currentId === undefined) {
      break;
    }
    const children = childrenByParentId.get(currentId);
    if (!children) {
      continue;
    }
    for (const childId of children) {
      if (!visited.has(childId)) {
        visited.add(childId);
        descendants.add(childId);
        queue.push(childId);
      }
    }
  }

  return descendants;
}

/**
 * Filters `collapsedNodeIds` down to active nodes that currently have at least one direct
 * active tree child. Preserves nested collapsed nodes that still have active children even
 * while an ancestor is also collapsed.
 */
export function pruneStaleCollapsedIds(
  collapsedNodeIds: ReadonlySet<string>,
  nodes: readonly SubtreeNodeLike[],
  edges: readonly SubtreeEdgeLike[],
): ReadonlySet<string> {
  if (collapsedNodeIds.size === 0) {
    return new Set<string>();
  }

  const index = buildActiveTreeIndex(nodes, edges);
  const pruned = new Set<string>();

  for (const nodeId of index.activeNodeOrder) {
    if (collapsedNodeIds.has(nodeId) && (index.childCountByNodeId.get(nodeId) ?? 0) > 0) {
      pruned.add(nodeId);
    }
  }

  return pruned;
}

/**
 * Pure graph engine computing subtree collapse visibility, hidden edges (including cross-links
 * touching hidden nodes), direct child counts, and total hidden descendant counts (`+N`).
 */
export function computeSubtreeCollapseState(
  nodes: readonly SubtreeNodeLike[],
  edges: readonly SubtreeEdgeLike[],
  collapsedNodeIds: ReadonlySet<string>,
): SubtreeCollapseState {
  const index = buildActiveTreeIndex(nodes, edges);
  const prunedCollapsedIds = new Set<string>();

  if (collapsedNodeIds.size > 0) {
    for (const nodeId of index.activeNodeOrder) {
      if (collapsedNodeIds.has(nodeId) && (index.childCountByNodeId.get(nodeId) ?? 0) > 0) {
        prunedCollapsedIds.add(nodeId);
      }
    }
  }

  const hiddenNodeIds = new Set<string>();
  const descendantCountByNodeId = new Map<string, number>();
  const hiddenDescendantCountByNodeId = new Map<string, number>();

  for (const nodeId of index.activeNodeOrder) {
    if ((index.childCountByNodeId.get(nodeId) ?? 0) === 0) {
      descendantCountByNodeId.set(nodeId, 0);
      continue;
    }
    const descendants = collectStrictDescendants(nodeId, index.childrenByParentId);
    descendantCountByNodeId.set(nodeId, descendants.size);
    if (!prunedCollapsedIds.has(nodeId)) {
      continue;
    }
    if (descendants.size > 0) {
      hiddenDescendantCountByNodeId.set(nodeId, descendants.size);
    }

    // If `nodeId` is already hidden by an ancestor (or earlier cycle member),
    // all of its descendants are already in `hiddenNodeIds` by reachability transitivity,
    // and skipping avoids hiding every node in a dirty cycle.
    if (hiddenNodeIds.has(nodeId)) {
      continue;
    }

    for (const descendantId of descendants) {
      hiddenNodeIds.add(descendantId);
    }
  }

  const hiddenEdgeIds = new Set<string>();
  if (hiddenNodeIds.size > 0) {
    for (const edge of edges) {
      if (edge.deletedAt !== null) {
        continue;
      }
      if (hiddenNodeIds.has(edge.sourceNodeId) || hiddenNodeIds.has(edge.targetNodeId)) {
        hiddenEdgeIds.add(edge.id);
      }
    }
  }

  return {
    hiddenNodeIds,
    hiddenEdgeIds,
    childCountByNodeId: index.childCountByNodeId,
    descendantCountByNodeId,
    hiddenDescendantCountByNodeId,
    prunedCollapsedIds,
  };
}

/**
 * Collects all strict active tree ancestor IDs of `targetNodeId` in nearest-first BFS order.
 * Strictly ignores `cross_link` edges and terminates safely on dirty cycles.
 */
export function collectTreeAncestorIds(
  nodes: readonly SubtreeNodeLike[],
  edges: readonly SubtreeEdgeLike[],
  targetNodeId: string,
): string[] {
  const index = buildActiveTreeIndex(nodes, edges);
  if (!index.activeNodeIds.has(targetNodeId)) {
    return [];
  }

  const ancestors: string[] = [];
  const visited = new Set<string>([targetNodeId]);
  const queue: string[] = [targetNodeId];
  let head = 0;

  while (head < queue.length) {
    const currentId = queue[head];
    head += 1;
    if (currentId === undefined) {
      break;
    }
    const parents = index.parentsByChildId.get(currentId);
    if (!parents) {
      continue;
    }
    for (const parentId of parents) {
      if (!visited.has(parentId)) {
        visited.add(parentId);
        ancestors.push(parentId);
        queue.push(parentId);
      }
    }
  }

  return ancestors;
}

/**
 * Returns the exact deduplicated list of collapsed strict tree ancestor IDs that must be
 * removed from `collapsedNodeIds` so every active target in `targetNodeIds` becomes visible.
 *
 * - Never includes a target node itself (preserving nested collapsed memory on targets).
 * - Never includes unrelated branches.
 * - Never traverses `cross_link` edges.
 * - Cycle-safe via per-target `visited` guard.
 */
export function collectAncestorIdsToReveal(
  nodes: readonly SubtreeNodeLike[],
  edges: readonly SubtreeEdgeLike[],
  targetNodeIds: readonly string[],
  collapsedNodeIds: ReadonlySet<string>,
): string[] {
  if (targetNodeIds.length === 0 || collapsedNodeIds.size === 0) {
    return [];
  }

  const index = buildActiveTreeIndex(nodes, edges);
  const toReveal = new Set<string>();

  for (const targetId of targetNodeIds) {
    if (!index.activeNodeIds.has(targetId)) {
      continue;
    }

    const visited = new Set<string>([targetId]);
    const queue: string[] = [targetId];
    let head = 0;

    while (head < queue.length) {
      const currentId = queue[head];
      head += 1;
      if (currentId === undefined) {
        break;
      }
      const parents = index.parentsByChildId.get(currentId);
      if (!parents) {
        continue;
      }
      for (const parentId of parents) {
        if (visited.has(parentId)) {
          continue;
        }
        visited.add(parentId);
        if (collapsedNodeIds.has(parentId)) {
          toReveal.add(parentId);
        }
        queue.push(parentId);
      }
    }
  }

  return Array.from(toReveal);
}
