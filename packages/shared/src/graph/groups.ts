import { type CanvasEdge, type CanvasNode, isNoteLikeKind } from "../schema/domain.js";

export type WorkspaceGroupKind = "rooted" | "unrooted" | "isolated";

export interface WorkspaceGroupGraph {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
}

export interface DerivedWorkspaceGroup {
  /** Stable across renders: "root:<rootId>" for rooted groups, "comp:<anchorId>" otherwise. */
  readonly groupKey: string;
  readonly kind: WorkspaceGroupKind;
  readonly rootNodeId: string | null;
  readonly anchorNodeId: string;
  readonly title: string;
  /** True when the group has no designated root and is provisionally named from its earliest node. */
  readonly isProvisionalName: boolean;
  /** Anchor node first, remaining members ordered by (hopDist ASC, createdAt ASC, id ASC). */
  readonly memberIds: readonly string[];
  /** Active edges connecting a member of this group to a node in another group. */
  readonly crossGroupEdgeIds: readonly string[];
}

export interface DeriveWorkspaceGroupsResult {
  readonly groups: readonly DerivedWorkspaceGroup[];
  readonly groupKeyByNodeId: ReadonlyMap<string, string>;
  readonly crossGroupEdgeIds: readonly string[];
}

interface UndirectedNeighbor {
  readonly neighborId: string;
  /** True strictly when the edge is a forward directed `branch` (`source === u && target === v`). */
  readonly isForwardBranch: boolean;
}

function compareNodesByCreation(a: CanvasNode, b: CanvasNode): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  if (a.id < b.id) {
    return -1;
  }
  if (a.id > b.id) {
    return 1;
  }
  return 0;
}

function compareEdgesDeterministic(a: CanvasEdge, b: CanvasEdge): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  if (a.id < b.id) {
    return -1;
  }
  if (a.id > b.id) {
    return 1;
  }
  return 0;
}

function resolveGroupTitle(anchor: CanvasNode): string {
  const title = anchor.title.trim();
  if (title.length > 0) {
    return title;
  }
  if (isNoteLikeKind(anchor.kind)) {
    const prompt = anchor.prompt?.trim() ?? "";
    if (prompt.length > 0) {
      return prompt;
    }
  }
  return "未命名群";
}

function computeSingleSourceHops(
  startId: string,
  adjacency: ReadonlyMap<string, readonly UndirectedNeighbor[]>,
  memberSet?: ReadonlySet<string>,
): Map<string, number> {
  const dist = new Map<string, number>([[startId, 0]]);
  const queue: string[] = [startId];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === undefined) {
      break;
    }
    const currentDist = dist.get(current) ?? 0;
    const neighbors = adjacency.get(current);
    if (!neighbors) {
      continue;
    }
    for (const { neighborId } of neighbors) {
      if (memberSet && !memberSet.has(neighborId)) {
        continue;
      }
      if (!dist.has(neighborId)) {
        dist.set(neighborId, currentDist + 1);
        queue.push(neighborId);
      }
    }
  }
  return dist;
}

function sortMemberIds(
  anchorId: string,
  memberIds: readonly string[],
  hopDist: ReadonlyMap<string, number>,
  nodeById: ReadonlyMap<string, CanvasNode>,
): string[] {
  const sorted = [...memberIds];
  sorted.sort((aId, bId) => {
    if (aId === anchorId && bId !== anchorId) {
      return -1;
    }
    if (bId === anchorId && aId !== anchorId) {
      return 1;
    }
    const distA = hopDist.get(aId) ?? Number.POSITIVE_INFINITY;
    const distB = hopDist.get(bId) ?? Number.POSITIVE_INFINITY;
    if (distA !== distB) {
      return distA - distB;
    }
    const nodeA = nodeById.get(aId);
    const nodeB = nodeById.get(bId);
    if (nodeA && nodeB) {
      return compareNodesByCreation(nodeA, nodeB);
    }
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  });
  return sorted;
}

const GROUP_KIND_RANK: Readonly<Record<WorkspaceGroupKind, number>> = {
  rooted: 0,
  unrooted: 1,
  isolated: 2,
};

/**
 * Deterministically derives workspace groups in O(V + E) purely from active nodes' `isRoot` flag
 * and active edges (`branch` and `cross_link` both contribute to undirected connectivity).
 *
 * Partitioning rules:
 * - Isolated node (`|C| = 1`): 1-node `rooted` group if `isRoot`, otherwise 1-node `isolated` group.
 * - 0-root connected component: single `unrooted` group provisionally named from earliest `(createdAt, id)`.
 * - 1-root connected component: single `rooted` group anchored at that root.
 * - Multi-root (`>= 2` roots) connected component: layered multi-source BFS where ties are broken by
 *   `(shortest hop distance, directed branch preferred over reverse/cross_link, root createdAt ASC, root id ASC)`.
 *   Invariant: a root node is NEVER claimed by another root.
 */
export function deriveWorkspaceGroups(graph: WorkspaceGroupGraph): DeriveWorkspaceGroupsResult {
  const nodeById = new Map<string, CanvasNode>();
  const activeNodes: CanvasNode[] = [];

  for (const node of graph.nodes) {
    if (node.deletedAt !== null) {
      continue;
    }
    if (!nodeById.has(node.id)) {
      nodeById.set(node.id, node);
      activeNodes.push(node);
    }
  }

  const adjacency = new Map<string, UndirectedNeighbor[]>();
  for (const node of activeNodes) {
    adjacency.set(node.id, []);
  }

  const seenEdgeIds = new Set<string>();
  const activeEdges: CanvasEdge[] = [];
  for (const edge of graph.edges) {
    if (edge.deletedAt !== null) {
      continue;
    }
    if (seenEdgeIds.has(edge.id)) {
      continue;
    }
    if (edge.sourceNodeId === edge.targetNodeId) {
      continue;
    }
    if (!nodeById.has(edge.sourceNodeId) || !nodeById.has(edge.targetNodeId)) {
      continue;
    }
    seenEdgeIds.add(edge.id);
    activeEdges.push(edge);
    adjacency.get(edge.sourceNodeId)?.push({
      neighborId: edge.targetNodeId,
      isForwardBranch: edge.kind === "branch",
    });
    adjacency.get(edge.targetNodeId)?.push({
      neighborId: edge.sourceNodeId,
      isForwardBranch: false,
    });
  }
  activeEdges.sort(compareEdgesDeterministic);

  const visited = new Set<string>();
  interface RawGroupDraft {
    groupKey: string;
    kind: WorkspaceGroupKind;
    rootNodeId: string | null;
    anchorNodeId: string;
    title: string;
    isProvisionalName: boolean;
    memberIds: string[];
  }
  const drafts: RawGroupDraft[] = [];

  // 1. Decompose active graph into undirected connected components in O(V + E).
  for (const seedNode of activeNodes) {
    if (visited.has(seedNode.id)) {
      continue;
    }
    const componentIds: string[] = [];
    const queue: string[] = [seedNode.id];
    visited.add(seedNode.id);
    let head = 0;

    while (head < queue.length) {
      const currentId = queue[head];
      head += 1;
      if (currentId === undefined) {
        break;
      }
      componentIds.push(currentId);
      const neighbors = adjacency.get(currentId);
      if (!neighbors) {
        continue;
      }
      for (const { neighborId } of neighbors) {
        if (!visited.has(neighborId)) {
          visited.add(neighborId);
          queue.push(neighborId);
        }
      }
    }

    const componentNodes = componentIds
      .map((id) => nodeById.get(id))
      .filter((node): node is CanvasNode => node !== undefined);
    const roots = componentNodes.filter((node) => node.isRoot === true);
    roots.sort(compareNodesByCreation);

    // Case A: Isolated node (|C| === 1)
    if (componentNodes.length === 1) {
      const only = componentNodes[0];
      if (!only) {
        continue;
      }
      if (only.isRoot === true) {
        drafts.push({
          groupKey: `root:${only.id}`,
          kind: "rooted",
          rootNodeId: only.id,
          anchorNodeId: only.id,
          title: resolveGroupTitle(only),
          isProvisionalName: false,
          memberIds: [only.id],
        });
      } else {
        drafts.push({
          groupKey: `comp:${only.id}`,
          kind: "isolated",
          rootNodeId: null,
          anchorNodeId: only.id,
          title: resolveGroupTitle(only),
          isProvisionalName: true,
          memberIds: [only.id],
        });
      }
      continue;
    }

    // Case B: 0-root connected component
    if (roots.length === 0) {
      componentNodes.sort(compareNodesByCreation);
      const anchor = componentNodes[0];
      if (!anchor) {
        continue;
      }
      const hopDist = computeSingleSourceHops(anchor.id, adjacency);
      drafts.push({
        groupKey: `comp:${anchor.id}`,
        kind: "unrooted",
        rootNodeId: null,
        anchorNodeId: anchor.id,
        title: resolveGroupTitle(anchor),
        isProvisionalName: true,
        memberIds: sortMemberIds(anchor.id, componentIds, hopDist, nodeById),
      });
      continue;
    }

    // Case C: Single-root connected component
    if (roots.length === 1) {
      const root = roots[0];
      if (!root) {
        continue;
      }
      const hopDist = computeSingleSourceHops(root.id, adjacency);
      drafts.push({
        groupKey: `root:${root.id}`,
        kind: "rooted",
        rootNodeId: root.id,
        anchorNodeId: root.id,
        title: resolveGroupTitle(root),
        isProvisionalName: false,
        memberIds: sortMemberIds(root.id, componentIds, hopDist, nodeById),
      });
      continue;
    }

    // Case D: Multi-root (>= 2 roots) connected component — deterministic layered multi-source BFS.
    const rootOrder = new Map<string, number>();
    const rootSet = new Set<string>();
    const owner = new Map<string, string>();
    const dist = new Map<string, number>();
    const bestEdgePenalty = new Map<string, number>();
    let currentLayer: string[] = [];

    for (let i = 0; i < roots.length; i += 1) {
      const root = roots[i];
      if (!root) {
        continue;
      }
      rootOrder.set(root.id, i);
      rootSet.add(root.id);
      owner.set(root.id, root.id);
      dist.set(root.id, 0);
      bestEdgePenalty.set(root.id, 0);
      currentLayer.push(root.id);
    }

    let currentDepth = 0;
    while (currentLayer.length > 0) {
      const nextDepth = currentDepth + 1;
      const nextLayer: string[] = [];

      for (const u of currentLayer) {
        const uOwner = owner.get(u);
        if (uOwner === undefined) {
          continue;
        }
        const uOwnerOrder = rootOrder.get(uOwner) ?? Number.POSITIVE_INFINITY;
        const uPenalty = bestEdgePenalty.get(u) ?? 0;
        const neighbors = adjacency.get(u);
        if (!neighbors) {
          continue;
        }

        for (const { neighborId: v, isForwardBranch } of neighbors) {
          // Hard invariant: a root node is NEVER claimed by another root.
          if (rootSet.has(v)) {
            continue;
          }
          const candPenalty = uPenalty + (isForwardBranch ? 0 : 1);
          const existingDist = dist.get(v);

          if (existingDist === undefined) {
            dist.set(v, nextDepth);
            bestEdgePenalty.set(v, candPenalty);
            owner.set(v, uOwner);
            nextLayer.push(v);
          } else if (existingDist === nextDepth) {
            const prevPenalty = bestEdgePenalty.get(v) ?? Number.POSITIVE_INFINITY;
            const prevOwner = owner.get(v);
            const prevOwnerOrder =
              prevOwner !== undefined
                ? (rootOrder.get(prevOwner) ?? Number.POSITIVE_INFINITY)
                : Number.POSITIVE_INFINITY;

            if (
              candPenalty < prevPenalty ||
              (candPenalty === prevPenalty && uOwnerOrder < prevOwnerOrder)
            ) {
              bestEdgePenalty.set(v, candPenalty);
              owner.set(v, uOwner);
            }
          }
        }
      }

      currentLayer = nextLayer;
      currentDepth = nextDepth;
    }

    const membersByRoot = new Map<string, string[]>();
    for (const root of roots) {
      membersByRoot.set(root.id, []);
    }
    for (const nodeId of componentIds) {
      const assignedRoot = owner.get(nodeId);
      if (assignedRoot !== undefined) {
        membersByRoot.get(assignedRoot)?.push(nodeId);
      }
    }

    for (const root of roots) {
      const members = membersByRoot.get(root.id) ?? [root.id];
      drafts.push({
        groupKey: `root:${root.id}`,
        kind: "rooted",
        rootNodeId: root.id,
        anchorNodeId: root.id,
        title: resolveGroupTitle(root),
        isProvisionalName: false,
        memberIds: sortMemberIds(root.id, members, dist, nodeById),
      });
    }
  }

  // Sort groups: rooted -> unrooted -> isolated, each ordered by anchor (createdAt ASC, id ASC).
  drafts.sort((a, b) => {
    const kindDiff = GROUP_KIND_RANK[a.kind] - GROUP_KIND_RANK[b.kind];
    if (kindDiff !== 0) {
      return kindDiff;
    }
    const anchorA = nodeById.get(a.anchorNodeId);
    const anchorB = nodeById.get(b.anchorNodeId);
    if (anchorA && anchorB) {
      return compareNodesByCreation(anchorA, anchorB);
    }
    return a.groupKey < b.groupKey ? -1 : a.groupKey > b.groupKey ? 1 : 0;
  });

  const groupKeyByNodeId = new Map<string, string>();
  const crossEdgesByGroup = new Map<string, string[]>();
  for (const draft of drafts) {
    crossEdgesByGroup.set(draft.groupKey, []);
    for (const memberId of draft.memberIds) {
      groupKeyByNodeId.set(memberId, draft.groupKey);
    }
  }

  const allCrossGroupEdgeIds: string[] = [];
  for (const edge of activeEdges) {
    const srcGroup = groupKeyByNodeId.get(edge.sourceNodeId);
    const dstGroup = groupKeyByNodeId.get(edge.targetNodeId);
    if (srcGroup !== undefined && dstGroup !== undefined && srcGroup !== dstGroup) {
      allCrossGroupEdgeIds.push(edge.id);
      crossEdgesByGroup.get(srcGroup)?.push(edge.id);
      crossEdgesByGroup.get(dstGroup)?.push(edge.id);
    }
  }

  const groups: DerivedWorkspaceGroup[] = drafts.map((draft) => ({
    ...draft,
    crossGroupEdgeIds: crossEdgesByGroup.get(draft.groupKey) ?? [],
  }));

  return {
    groups,
    groupKeyByNodeId,
    crossGroupEdgeIds: allCrossGroupEdgeIds,
  };
}
