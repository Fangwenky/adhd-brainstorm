import type { CanvasEdge } from "../schema/domain.js";

/**
 * Deterministic 32-bit FNV-1a hash for stable curve sign & staggered animation phases.
 */
export function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Returns a deterministic curve bend sign (+1 or -1) for an edge so it never flips during animation.
 */
export function edgeCurveSign(sourceId: string, targetId: string): 1 | -1 {
  const key = sourceId < targetId ? `${sourceId}->${targetId}` : `${targetId}->${sourceId}`;
  return deterministicHash(key) % 2 === 0 ? 1 : -1;
}

/**
 * Computes negative animation-delay offset in seconds so concurrent streaming cards breathe out of phase.
 */
export function staggeredPhaseDelaySec(nodeId: string, cycleSec = 2.4): number {
  const hash = deterministicHash(nodeId);
  const fraction = (hash % 1000) / 1000;
  return -(fraction * cycleSec);
}

/**
 * Checks whether adding a directed branch edge `sourceNodeId -> targetNodeId` would introduce a cycle.
 * Enforces the DAG invariant for `kind === "branch"` edges.
 */
export function wouldCreateBranchCycle(
  edges: readonly CanvasEdge[],
  sourceNodeId: string,
  targetNodeId: string,
): boolean {
  if (sourceNodeId === targetNodeId) {
    return true;
  }

  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.kind !== "branch" || edge.deletedAt !== null) {
      continue;
    }
    const list = outgoing.get(edge.sourceNodeId);
    if (list) {
      list.push(edge.targetNodeId);
    } else {
      outgoing.set(edge.sourceNodeId, [edge.targetNodeId]);
    }
  }

  // Adding source -> target creates a cycle iff source is reachable from target.
  const visited = new Set<string>();
  const queue: string[] = [targetNodeId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    if (current === sourceNodeId) {
      return true;
    }
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);
    const next = outgoing.get(current);
    if (next) {
      for (const neighbor of next) {
        if (!visited.has(neighbor)) {
          queue.push(neighbor);
        }
      }
    }
  }

  return false;
}

/**
 * Computes undirected BFS topological depth from `rootId` for lagged rotation wave attenuation.
 */
export function computeTopologicalDepths(
  nodeIds: readonly string[],
  edges: readonly { readonly sourceId: string; readonly targetId: string }[],
  rootId: string,
  unreachableDepth = 9,
): Map<string, number> {
  const depths = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const id of nodeIds) {
    depths.set(id, unreachableDepth);
    adjacency.set(id, []);
  }

  for (const edge of edges) {
    const sourceNeighbors = adjacency.get(edge.sourceId);
    const targetNeighbors = adjacency.get(edge.targetId);
    if (sourceNeighbors && targetNeighbors) {
      sourceNeighbors.push(edge.targetId);
      targetNeighbors.push(edge.sourceId);
    }
  }

  if (!depths.has(rootId)) {
    return depths;
  }

  depths.set(rootId, 0);
  const queue: string[] = [rootId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    const currentDepth = depths.get(current) ?? unreachableDepth;
    const neighbors = adjacency.get(current);
    if (!neighbors) {
      continue;
    }
    for (const neighbor of neighbors) {
      const existing = depths.get(neighbor) ?? unreachableDepth;
      if (existing > currentDepth + 1) {
        depths.set(neighbor, currentDepth + 1);
        queue.push(neighbor);
      }
    }
  }

  return depths;
}

/**
 * Counts active outgoing branch children for a given node.
 */
export function getBranchChildCount(edges: readonly CanvasEdge[], nodeId: string): number {
  let count = 0;
  for (const edge of edges) {
    if (edge.kind === "branch" && edge.deletedAt === null && edge.sourceNodeId === nodeId) {
      count += 1;
    }
  }
  return count;
}
