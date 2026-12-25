import type {
  LayoutDensity,
  SpatialArrangeAnchor,
  SpatialArrangePattern,
  SpatialLayoutOpResult,
  SpatialOrganizeMode,
  SpatialPlacement,
  SpatialZoneHighlight,
} from "../model/agentTools.js";
import type { CanvasEdge, CanvasNode } from "../schema/domain.js";
import {
  type LayoutPoint,
  type LayoutRect,
  type LayoutSize,
  layoutRectsCollide,
  type NodeBranchSide,
  organizeWorkspaceLayout,
  resolveLayoutNodeSize,
} from "./autoLayout.js";
import { deriveWorkspaceGroups } from "./groups.js";
import type { SpatialViewportBounds } from "./spatialContext.js";

export interface LayoutDensityPreset {
  readonly columnGap: number;
  readonly siblingGap: number;
  readonly subtreeGap: number;
  readonly groupGap: number;
}

export const LAYOUT_DENSITY_PRESETS: Readonly<Record<LayoutDensity, LayoutDensityPreset>> = {
  compact: {
    columnGap: 40,
    siblingGap: 8,
    subtreeGap: 12,
    groupGap: 22,
  },
  balanced: {
    columnGap: 48,
    siblingGap: 10,
    subtreeGap: 16,
    groupGap: 28,
  },
  spacious: {
    columnGap: 64,
    siblingGap: 16,
    subtreeGap: 24,
    groupGap: 40,
  },
};

export interface SpatialLayoutBaseInput {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeSizes?: ReadonlyMap<string, LayoutSize>;
  readonly pinnedNodeIds?: ReadonlySet<string>;
  readonly busyNodeIds?: ReadonlySet<string>;
  readonly hiddenNodeIds?: ReadonlySet<string>;
  readonly viewport?: SpatialViewportBounds | null;
  readonly respectPinned?: boolean;
  readonly forcePinned?: boolean;
  readonly fontScaleFactor?: number;
}

export interface MoveSubtreeInput extends SpatialLayoutBaseInput {
  readonly nodeId: string;
  readonly placement: SpatialPlacement;
  readonly referenceNodeId?: string;
  readonly density?: LayoutDensity;
  readonly pin?: boolean;
}

export interface SetBranchSideInput extends SpatialLayoutBaseInput {
  readonly nodeId: string;
  readonly side: NodeBranchSide;
  readonly density?: LayoutDensity;
}

export interface ArrangeNodesInput extends SpatialLayoutBaseInput {
  readonly nodeIds: readonly string[];
  readonly pattern: SpatialArrangePattern;
  readonly anchor?: SpatialArrangeAnchor;
  readonly referenceNodeId?: string;
  readonly gap?: LayoutDensity;
  readonly columns?: number;
}

export interface OrganizeLayoutOpInput extends SpatialLayoutBaseInput {
  readonly scope?: "workspace" | "group";
  readonly rootNodeId?: string;
  readonly mode?: SpatialOrganizeMode;
  readonly density?: LayoutDensity;
  readonly forceRebalance?: boolean;
}

interface BlockMemberRel {
  readonly id: string;
  readonly relX: number;
  readonly relY: number;
  readonly width: number;
  readonly height: number;
}

function finiteOr(value: number | undefined | null, fallback: number): number {
  return value !== undefined && value !== null && Number.isFinite(value) ? value : fallback;
}

function resolveDensityPreset(density: LayoutDensity | undefined): LayoutDensityPreset {
  if (density !== undefined && Object.hasOwn(LAYOUT_DENSITY_PRESETS, density)) {
    return LAYOUT_DENSITY_PRESETS[density];
  }
  return LAYOUT_DENSITY_PRESETS.balanced;
}

function compareNodesDeterministic(a: CanvasNode, b: CanvasNode): number {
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

function createEmptyResult(extra?: {
  readonly skippedPinnedIds?: readonly string[];
  readonly skippedBusyIds?: readonly string[];
  readonly summary?: string;
}): SpatialLayoutOpResult {
  return {
    positions: new Map(),
    previousPositions: new Map(),
    movedNodeIds: [],
    skippedPinnedIds: extra?.skippedPinnedIds ?? [],
    ...(extra?.skippedBusyIds !== undefined ? { skippedBusyIds: extra.skippedBusyIds } : {}),
    ...(extra?.summary !== undefined ? { summary: extra.summary } : {}),
  };
}

function resolveEffectiveRespectPinned(input: SpatialLayoutBaseInput): boolean {
  if (input.forcePinned === true) {
    return false;
  }
  return input.respectPinned ?? true;
}

function buildActiveGraphIndex(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  hiddenSet?: ReadonlySet<string>,
): {
  readonly activeNodes: readonly CanvasNode[];
  readonly activeById: ReadonlyMap<string, CanvasNode>;
  readonly activeEdges: readonly CanvasEdge[];
  readonly childrenByParent: ReadonlyMap<string, ReadonlySet<string>>;
  readonly implicitRootIds: ReadonlySet<string>;
} {
  const activeNodes: CanvasNode[] = [];
  const activeById = new Map<string, CanvasNode>();
  for (const node of nodes) {
    if (node.deletedAt !== null) {
      continue;
    }
    if (!activeById.has(node.id)) {
      activeById.set(node.id, node);
      activeNodes.push(node);
    }
  }

  const activeEdges = edges.filter(
    (e) =>
      e.deletedAt === null &&
      e.sourceNodeId !== e.targetNodeId &&
      activeById.has(e.sourceNodeId) &&
      activeById.has(e.targetNodeId),
  );

  const childrenByParent = new Map<string, Set<string>>();

  const addTreeLink = (parentId: string, childId: string): void => {
    let set = childrenByParent.get(parentId);
    if (!set) {
      set = new Set<string>();
      childrenByParent.set(parentId, set);
    }
    set.add(childId);
  };

  for (const edge of activeEdges) {
    if (edge.kind === "branch") {
      addTreeLink(edge.sourceNodeId, edge.targetNodeId);
    }
  }
  for (const node of activeNodes) {
    if (node.parentId !== null && node.parentId !== node.id && activeById.has(node.parentId)) {
      addTreeLink(node.parentId, node.id);
    }
  }

  // Derive implicit roots strictly from visible nodes/edges so collapsed leaves never inflate
  // a collapsed parent's layout width beyond what autoLayout.ts computes.
  const visibleNodes =
    hiddenSet && hiddenSet.size > 0 ? activeNodes.filter((n) => !hiddenSet.has(n.id)) : activeNodes;
  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges =
    hiddenSet && hiddenSet.size > 0
      ? activeEdges.filter((e) => visibleIds.has(e.sourceNodeId) && visibleIds.has(e.targetNodeId))
      : activeEdges;

  const derived = deriveWorkspaceGroups({ nodes: visibleNodes, edges: visibleEdges });
  const implicitRootIds = new Set<string>();
  for (const group of derived.groups) {
    if (group.memberIds.length > 1) {
      implicitRootIds.add(group.anchorNodeId);
      if (group.rootNodeId !== null) {
        implicitRootIds.add(group.rootNodeId);
      }
    }
  }

  return {
    activeNodes,
    activeById,
    activeEdges,
    childrenByParent,
    implicitRootIds,
  };
}

function collectAllBranchSubtreeIds(
  rootId: string,
  activeById: ReadonlyMap<string, CanvasNode>,
  childrenByParent: ReadonlyMap<string, ReadonlySet<string>>,
  stopSet?: ReadonlySet<string>,
): string[] {
  if (!activeById.has(rootId) || stopSet?.has(rootId)) {
    return [];
  }
  const visited = new Set<string>([rootId]);
  const ordered: string[] = [rootId];
  let head = 0;

  while (head < ordered.length) {
    const cur = ordered[head];
    head += 1;
    if (!cur) break;
    const children = childrenByParent.get(cur);
    if (!children) continue;
    const sortedChildren = Array.from(children)
      .filter((id) => !stopSet?.has(id))
      .map((id) => activeById.get(id))
      .filter((n): n is CanvasNode => n !== undefined)
      .sort(compareNodesDeterministic);
    for (const child of sortedChildren) {
      if (!visited.has(child.id)) {
        visited.add(child.id);
        ordered.push(child.id);
      }
    }
  }

  return ordered;
}

function resolveNodeRect(
  node: CanvasNode,
  input: SpatialLayoutBaseInput,
  implicitRootIds: ReadonlySet<string>,
): LayoutRect {
  const isRoot = node.isRoot || implicitRootIds.has(node.id);
  const size = resolveLayoutNodeSize(node, input.nodeSizes, {
    ...(input.fontScaleFactor !== undefined ? { fontScaleFactor: input.fontScaleFactor } : {}),
    ...(isRoot ? { isRoot: true } : {}),
  });
  return {
    id: node.id,
    x: finiteOr(node.x, 0),
    y: finiteOr(node.y, 0),
    width: size.width,
    height: size.height,
  };
}

function computeBoundingRect(rects: readonly LayoutRect[]): LayoutRect | null {
  if (rects.length === 0) {
    return null;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function blockCollidesWithObstacles(
  anchorX: number,
  anchorY: number,
  members: readonly BlockMemberRel[],
  obstacles: readonly LayoutRect[],
  minGap: number,
): boolean {
  for (const m of members) {
    const rect: LayoutRect = {
      x: Math.round(anchorX + m.relX),
      y: Math.round(anchorY + m.relY),
      width: m.width,
      height: m.height,
    };
    for (const obs of obstacles) {
      if (layoutRectsCollide(rect, obs, minGap)) {
        return true;
      }
    }
  }
  return false;
}

function countBlockCollisions(
  anchorX: number,
  anchorY: number,
  members: readonly BlockMemberRel[],
  obstacles: readonly LayoutRect[],
  minGap: number,
): number {
  let count = 0;
  for (const m of members) {
    const rect: LayoutRect = {
      x: Math.round(anchorX + m.relX),
      y: Math.round(anchorY + m.relY),
      width: m.width,
      height: m.height,
    };
    for (const obs of obstacles) {
      if (layoutRectsCollide(rect, obs, minGap)) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * Deterministically resolves a collision-free top-left anchor `(x, y)` for a rigid block of
 * visible members relative to `obstacles`, guaranteeing `>= minGap` separation from every obstacle
 * while respecting the semantic placement direction.
 */
function resolveRigidBlockPlacement(options: {
  readonly desiredAnchor: LayoutPoint;
  readonly blockWidth: number;
  readonly blockHeight: number;
  readonly members: readonly BlockMemberRel[];
  readonly obstacles: readonly LayoutRect[];
  readonly minGap: number;
  readonly stepGap: number;
  readonly preferDirX: -1 | 0 | 1;
  readonly preferDirY: -1 | 0 | 1;
  readonly radial: boolean;
}): { readonly anchor: LayoutPoint; readonly resolvedOverlaps: number } {
  const {
    desiredAnchor,
    blockWidth,
    blockHeight,
    members,
    obstacles,
    minGap,
    stepGap,
    preferDirX,
    preferDirY,
    radial,
  } = options;
  const startX = Math.round(finiteOr(desiredAnchor.x, 0));
  const startY = Math.round(finiteOr(desiredAnchor.y, 0));

  if (
    obstacles.length === 0 ||
    members.length === 0 ||
    !blockCollidesWithObstacles(startX, startY, members, obstacles, minGap)
  ) {
    return { anchor: { x: startX, y: startY }, resolvedOverlaps: 0 };
  }

  const initialCollisions = countBlockCollisions(startX, startY, members, obstacles, minGap);
  const maxSteps = Math.max(16, obstacles.length * Math.max(1, members.length) + 4);

  const scanAxis = (
    originX: number,
    originY: number,
    axis: "x" | "y",
    dir: 1 | -1,
  ): LayoutPoint | null => {
    let cx = originX;
    let cy = originY;
    for (let step = 0; step <= maxSteps; step += 1) {
      let maxPush = 0;
      for (const m of members) {
        const rx = Math.round(cx + m.relX);
        const ry = Math.round(cy + m.relY);
        const rect: LayoutRect = { x: rx, y: ry, width: m.width, height: m.height };
        for (const obs of obstacles) {
          if (!layoutRectsCollide(rect, obs, minGap)) {
            continue;
          }
          let needed = 0;
          if (axis === "x") {
            needed =
              dir > 0
                ? Math.ceil(obs.x + obs.width + minGap - rx)
                : Math.ceil(rx + m.width + minGap - obs.x);
          } else {
            needed =
              dir > 0
                ? Math.ceil(obs.y + obs.height + minGap - ry)
                : Math.ceil(ry + m.height + minGap - obs.y);
          }
          if (needed > maxPush) {
            maxPush = needed;
          }
        }
      }
      if (maxPush === 0) {
        return { x: cx, y: cy };
      }
      const delta = Math.max(1, maxPush);
      if (axis === "x") {
        cx += dir * delta;
      } else {
        cy += dir * delta;
      }
    }
    return null;
  };

  const candidates: LayoutPoint[] = [];
  const addCandidate = (pt: LayoutPoint | null): void => {
    if (pt && !blockCollidesWithObstacles(pt.x, pt.y, members, obstacles, minGap)) {
      candidates.push(pt);
    }
  };

  if (radial) {
    // Radial / in-place placement: search all 4 cardinal directions and slight diagonal combinations.
    addCandidate(scanAxis(startX, startY, "y", 1));
    addCandidate(scanAxis(startX, startY, "y", -1));
    addCandidate(scanAxis(startX, startY, "x", 1));
    addCandidate(scanAxis(startX, startY, "x", -1));
    const stepX = Math.ceil(blockWidth + stepGap);
    const stepY = Math.ceil(blockHeight + stepGap);
    for (const dx of [-stepX, stepX]) {
      addCandidate(scanAxis(startX + dx, startY, "y", 1));
      addCandidate(scanAxis(startX + dx, startY, "y", -1));
    }
    for (const dy of [-stepY, stepY]) {
      addCandidate(scanAxis(startX, startY + dy, "x", 1));
      addCandidate(scanAxis(startX, startY + dy, "x", -1));
    }
  } else {
    // Directional placement: strictly preserve the requested directional side.
    if (preferDirX !== 0) {
      addCandidate(scanAxis(startX, startY, "x", preferDirX));
      if (preferDirY !== 0) {
        addCandidate(scanAxis(startX, startY, "y", preferDirY));
      } else {
        // For pure left_of / right_of, also try vertical shifts at startX (same side of reference!).
        addCandidate(scanAxis(startX, startY, "y", 1));
        addCandidate(scanAxis(startX, startY, "y", -1));
      }
    } else if (preferDirY !== 0) {
      addCandidate(scanAxis(startX, startY, "y", preferDirY));
      // For pure above / below, also try horizontal shifts at startY (same vertical side of reference!).
      addCandidate(scanAxis(startX, startY, "x", 1));
      addCandidate(scanAxis(startX, startY, "x", -1));
    } else {
      addCandidate(scanAxis(startX, startY, "y", 1));
      addCandidate(scanAxis(startX, startY, "x", 1));
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      const distA = Math.hypot(a.x - startX, a.y - startY);
      const distB = Math.hypot(b.x - startX, b.y - startY);
      if (Math.abs(distA - distB) > 1e-6) {
        return distA - distB;
      }
      return a.y - b.y || a.x - b.x;
    });
    const best = candidates[0];
    if (best) {
      return { anchor: best, resolvedOverlaps: Math.max(1, initialCollisions) };
    }
  }

  // Mathematical outer fallback beyond all obstacles in the preferred direction.
  const obsBounds = computeBoundingRect(obstacles);
  if (obsBounds) {
    let fallback: LayoutPoint;
    if (preferDirX < 0) {
      fallback = {
        x: Math.floor(obsBounds.x - stepGap - blockWidth),
        y: startY,
      };
    } else if (preferDirX > 0) {
      fallback = {
        x: Math.ceil(obsBounds.x + obsBounds.width + stepGap),
        y: startY,
      };
    } else if (preferDirY < 0) {
      fallback = {
        x: startX,
        y: Math.floor(obsBounds.y - stepGap - blockHeight),
      };
    } else {
      fallback = {
        x: startX,
        y: Math.ceil(obsBounds.y + obsBounds.height + stepGap),
      };
    }
    return { anchor: fallback, resolvedOverlaps: Math.max(1, initialCollisions) };
  }

  return { anchor: { x: startX, y: startY }, resolvedOverlaps: 0 };
}

function isFiniteViewport(
  viewport: SpatialViewportBounds | null,
): viewport is SpatialViewportBounds {
  return (
    viewport !== null &&
    Number.isFinite(viewport.x) &&
    Number.isFinite(viewport.y) &&
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  );
}

function resolvePlacementAnchor(options: {
  readonly placement: SpatialPlacement | "below_all" | "right_of_all";
  readonly blockWidth: number;
  readonly blockHeight: number;
  readonly referenceRect: LayoutRect | null;
  readonly obstaclesBounds: LayoutRect | null;
  readonly viewport: SpatialViewportBounds | null;
  readonly hGap: number;
  readonly vGap: number;
}): {
  readonly desiredAnchor: LayoutPoint;
  readonly preferDirX: -1 | 0 | 1;
  readonly preferDirY: -1 | 0 | 1;
  readonly radial: boolean;
} {
  const {
    placement,
    blockWidth,
    blockHeight,
    referenceRect,
    obstaclesBounds,
    viewport,
    hGap,
    vGap,
  } = options;

  if (placement === "near_viewport_center") {
    const validViewport = isFiniteViewport(viewport) ? viewport : null;
    const cx = validViewport
      ? validViewport.x + validViewport.width / 2
      : obstaclesBounds
        ? obstaclesBounds.x + obstaclesBounds.width / 2
        : 0;
    const cy = validViewport
      ? validViewport.y + validViewport.height / 2
      : obstaclesBounds
        ? obstaclesBounds.y + obstaclesBounds.height / 2
        : 0;
    return {
      desiredAnchor: {
        x: Math.round(cx - blockWidth / 2),
        y: Math.round(cy - blockHeight / 2),
      },
      preferDirX: 0,
      preferDirY: 0,
      radial: true,
    };
  }

  if (placement === "below_all") {
    const ref = obstaclesBounds ?? { x: 0, y: 0, width: 0, height: 0 };
    return {
      desiredAnchor: {
        x: Math.round(ref.x),
        y: Math.ceil(ref.y + ref.height + (obstaclesBounds ? vGap : 0)),
      },
      preferDirX: 0,
      preferDirY: 1,
      radial: false,
    };
  }

  if (placement === "right_of_all") {
    const ref = obstaclesBounds ?? { x: 0, y: 0, width: 0, height: 0 };
    return {
      desiredAnchor: {
        x: Math.ceil(ref.x + ref.width + (obstaclesBounds ? hGap : 0)),
        y: Math.round(ref.y),
      },
      preferDirX: 1,
      preferDirY: 0,
      radial: false,
    };
  }

  const ref = referenceRect ?? obstaclesBounds ?? { x: 0, y: 0, width: 0, height: 0 };

  switch (placement) {
    case "left_of":
      return {
        desiredAnchor: {
          x: Math.floor(ref.x - hGap - blockWidth),
          y: Math.round(ref.y + (ref.height - blockHeight) / 2),
        },
        preferDirX: -1,
        preferDirY: 0,
        radial: false,
      };
    case "right_of":
      return {
        desiredAnchor: {
          x: Math.ceil(ref.x + ref.width + hGap),
          y: Math.round(ref.y + (ref.height - blockHeight) / 2),
        },
        preferDirX: 1,
        preferDirY: 0,
        radial: false,
      };
    case "above":
      return {
        desiredAnchor: {
          x: Math.round(ref.x + (ref.width - blockWidth) / 2),
          y: Math.floor(ref.y - vGap - blockHeight),
        },
        preferDirX: 0,
        preferDirY: -1,
        radial: false,
      };
    case "below":
      return {
        desiredAnchor: {
          x: Math.round(ref.x + (ref.width - blockWidth) / 2),
          y: Math.ceil(ref.y + ref.height + vGap),
        },
        preferDirX: 0,
        preferDirY: 1,
        radial: false,
      };
    case "top_left":
      return {
        desiredAnchor: {
          x: Math.floor(ref.x - hGap - blockWidth),
          y: Math.floor(ref.y - vGap - blockHeight),
        },
        preferDirX: -1,
        preferDirY: -1,
        radial: false,
      };
    case "top_right":
      return {
        desiredAnchor: {
          x: Math.ceil(ref.x + ref.width + hGap),
          y: Math.floor(ref.y - vGap - blockHeight),
        },
        preferDirX: 1,
        preferDirY: -1,
        radial: false,
      };
    case "bottom_left":
      return {
        desiredAnchor: {
          x: Math.floor(ref.x - hGap - blockWidth),
          y: Math.ceil(ref.y + ref.height + vGap),
        },
        preferDirX: -1,
        preferDirY: 1,
        radial: false,
      };
    case "bottom_right":
      return {
        desiredAnchor: {
          x: Math.ceil(ref.x + ref.width + hGap),
          y: Math.ceil(ref.y + ref.height + vGap),
        },
        preferDirX: 1,
        preferDirY: 1,
        radial: false,
      };
  }
}

/**
 * Deterministically translates hidden (collapsed) descendants by the exact `(dx, dy)` delta of
 * their moved visible collapsed ancestor via downward BFS along `childrenByParent`:
 * - Only descends through nodes in `hiddenSet` (never penetrates intermediate visible nodes, so
 *   stationary pinned/busy intermediate nodes never have their hidden descendants shifted, and
 *   moved intermediate visible nodes carry their own hidden descendants with their own delta).
 * - Global `visitedHidden` guarantees every hidden node is translated at most once, cleanly
 *   handling cyclic dirty hidden subgraphs and multi-parent DAGs.
 */
function appendRigidHiddenDescendants(options: {
  readonly activeById: ReadonlyMap<string, CanvasNode>;
  readonly childrenByParent: ReadonlyMap<string, ReadonlySet<string>>;
  readonly hiddenSet: ReadonlySet<string>;
  readonly busySet: ReadonlySet<string>;
  readonly pinnedSet: ReadonlySet<string>;
  readonly respectPinned: boolean;
  readonly positions: Map<string, LayoutPoint>;
  readonly previousPositions: Map<string, LayoutPoint>;
  readonly movedNodeIds: string[];
  readonly skippedPinnedIds: Set<string>;
  readonly skippedBusyIds: Set<string>;
}): void {
  const {
    activeById,
    childrenByParent,
    hiddenSet,
    busySet,
    pinnedSet,
    respectPinned,
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds,
    skippedBusyIds,
  } = options;

  if (hiddenSet.size === 0 || positions.size === 0) {
    return;
  }

  const movedVisibleEntries: Array<{
    readonly node: CanvasNode;
    readonly dx: number;
    readonly dy: number;
  }> = [];

  for (const [id, nextPos] of positions.entries()) {
    if (hiddenSet.has(id)) continue;
    const node = activeById.get(id);
    const prevPos = previousPositions.get(id);
    if (!node || !prevPos) continue;
    const dx = nextPos.x - prevPos.x;
    const dy = nextPos.y - prevPos.y;
    if (dx !== 0 || dy !== 0) {
      movedVisibleEntries.push({ node, dx, dy });
    }
  }
  if (movedVisibleEntries.length === 0) {
    return;
  }

  movedVisibleEntries.sort((a, b) => compareNodesDeterministic(a.node, b.node));

  const visitedHidden = new Set<string>();

  for (const { node: visNode, dx, dy } of movedVisibleEntries) {
    const directChildren = childrenByParent.get(visNode.id);
    if (!directChildren || directChildren.size === 0) continue;

    const queue: string[] = [];
    const sortedDirectHidden = Array.from(directChildren)
      .filter((cid) => hiddenSet.has(cid) && !visitedHidden.has(cid))
      .map((cid) => activeById.get(cid))
      .filter((n): n is CanvasNode => n !== undefined)
      .sort(compareNodesDeterministic);

    for (const child of sortedDirectHidden) {
      visitedHidden.add(child.id);
      queue.push(child.id);
    }

    let head = 0;
    while (head < queue.length) {
      const hiddenId = queue[head];
      head += 1;
      if (!hiddenId) break;
      const hiddenNode = activeById.get(hiddenId);
      if (!hiddenNode) continue;

      if (busySet.has(hiddenId)) {
        skippedBusyIds.add(hiddenId);
        continue;
      }
      if (respectPinned && pinnedSet.has(hiddenId)) {
        skippedPinnedIds.add(hiddenId);
        continue;
      }

      if (!positions.has(hiddenId)) {
        const origX = finiteOr(hiddenNode.x, 0);
        const origY = finiteOr(hiddenNode.y, 0);
        const nextX = Math.round(origX + dx);
        const nextY = Math.round(origY + dy);
        if (nextX !== origX || nextY !== origY) {
          positions.set(hiddenId, { x: nextX, y: nextY });
          previousPositions.set(hiddenId, { x: origX, y: origY });
          movedNodeIds.push(hiddenId);
        }
      }

      const subChildren = childrenByParent.get(hiddenId);
      if (!subChildren || subChildren.size === 0) continue;
      const sortedSubHidden = Array.from(subChildren)
        .filter((cid) => hiddenSet.has(cid) && !visitedHidden.has(cid))
        .map((cid) => activeById.get(cid))
        .filter((n): n is CanvasNode => n !== undefined)
        .sort(compareNodesDeterministic);
      for (const sc of sortedSubHidden) {
        visitedHidden.add(sc.id);
        queue.push(sc.id);
      }
    }
  }
}

/**
 * 1. `solveMoveSubtree`:
 * Rigidly translates `nodeId` and all of its branch descendants (including collapsed hidden
 * descendants) to a semantic destination placement with deterministic zero-overlap collision
 * resolution against all stationary visible nodes.
 */
export function solveMoveSubtree(input: MoveSubtreeInput): SpatialLayoutOpResult {
  const hiddenSet = input.hiddenNodeIds ?? new Set<string>();
  const { activeNodes, activeById, childrenByParent, implicitRootIds } = buildActiveGraphIndex(
    input.nodes,
    input.edges,
    hiddenSet,
  );
  const rootNode = activeById.get(input.nodeId);
  if (!rootNode || hiddenSet.has(rootNode.id)) {
    return createEmptyResult({ summary: `Node ${input.nodeId} not found or currently hidden.` });
  }

  const busySet = input.busyNodeIds ?? new Set<string>();
  const pinnedSet = input.pinnedNodeIds ?? new Set<string>();
  const respectPinned = resolveEffectiveRespectPinned(input);

  if (busySet.has(rootNode.id)) {
    return createEmptyResult({
      skippedBusyIds: [rootNode.id],
      summary: `Skipped busy node ${rootNode.id}.`,
    });
  }
  if (respectPinned && pinnedSet.has(rootNode.id)) {
    return createEmptyResult({
      skippedPinnedIds: [rootNode.id],
      summary: `Skipped pinned node ${rootNode.id} (set forcePinned: true to move).`,
    });
  }

  // Collect ONLY visible nodes in the subtree first (hidden descendants follow their moved
  // visible collapsed ancestor via `appendRigidHiddenDescendants` after convergence).
  const rawVisibleSubtreeIds = collectAllBranchSubtreeIds(
    rootNode.id,
    activeById,
    childrenByParent,
    hiddenSet,
  );
  const skippedBusySet = new Set<string>();
  const skippedPinnedSet = new Set<string>();
  const visibleMovableIds: string[] = [];

  for (const id of rawVisibleSubtreeIds) {
    if (busySet.has(id)) {
      skippedBusySet.add(id);
      continue;
    }
    if (respectPinned && pinnedSet.has(id)) {
      skippedPinnedSet.add(id);
      continue;
    }
    visibleMovableIds.push(id);
  }

  const visibleMovableSet = new Set<string>(visibleMovableIds);
  const visibleMovableNodes = visibleMovableIds
    .map((id) => activeById.get(id))
    .filter((n): n is CanvasNode => n !== undefined);

  const visibleBasisRects = visibleMovableNodes.map((n) =>
    resolveNodeRect(n, input, implicitRootIds),
  );
  const blockBounds = computeBoundingRect(visibleBasisRects) ?? {
    x: finiteOr(rootNode.x, 0),
    y: finiteOr(rootNode.y, 0),
    width: 180,
    height: 38,
  };

  const blockMembers: BlockMemberRel[] = visibleBasisRects.map((r) => ({
    id: r.id ?? rootNode.id,
    relX: r.x - blockBounds.x,
    relY: r.y - blockBounds.y,
    width: r.width,
    height: r.height,
  }));

  const stationaryObstacles: LayoutRect[] = [];
  const stationaryRectById = new Map<string, LayoutRect>();
  for (const node of activeNodes) {
    if (visibleMovableSet.has(node.id) || hiddenSet.has(node.id)) {
      continue;
    }
    const rect = resolveNodeRect(node, input, implicitRootIds);
    stationaryObstacles.push(rect);
    stationaryRectById.set(node.id, rect);
  }

  const preset = resolveDensityPreset(input.density);
  const referenceRect =
    input.referenceNodeId !== undefined
      ? (stationaryRectById.get(input.referenceNodeId) ?? null)
      : null;
  const obstaclesBounds = computeBoundingRect(stationaryObstacles);

  const placementTarget = resolvePlacementAnchor({
    placement: input.placement,
    blockWidth: blockBounds.width,
    blockHeight: blockBounds.height,
    referenceRect,
    obstaclesBounds,
    viewport: input.viewport ?? null,
    hGap: preset.columnGap,
    vGap: preset.groupGap,
  });

  const resolved = resolveRigidBlockPlacement({
    desiredAnchor: placementTarget.desiredAnchor,
    blockWidth: blockBounds.width,
    blockHeight: blockBounds.height,
    members: blockMembers,
    obstacles: stationaryObstacles,
    minGap: preset.siblingGap,
    stepGap: preset.groupGap,
    preferDirX: placementTarget.preferDirX,
    preferDirY: placementTarget.preferDirY,
    radial: placementTarget.radial,
  });

  // Step 1: Compute unified post-translation coordinates for all visible movable nodes using the
  // exact same rounding formula verified by `resolveRigidBlockPlacement` (zero sub-pixel drift).
  const visibleWorking = blockMembers.map((m, idx) => {
    const baseRect = visibleBasisRects[idx] as LayoutRect;
    return {
      id: m.id,
      x: Math.round(resolved.anchor.x + m.relX),
      y: Math.round(resolved.anchor.y + m.relY),
      width: m.width,
      height: m.height,
      origX: baseRect.x,
      origY: baseRect.y,
    };
  });

  // Step 2: If the subtree itself had pre-existing internal overlaps among visible members,
  // relax visible members cleanly while avoiding all stationary obstacles.
  let extraInternalOverlaps = 0;
  let hadInternalOverlap = false;
  for (let i = 0; i < visibleWorking.length; i += 1) {
    const a = visibleWorking[i];
    if (!a) continue;
    for (let j = i + 1; j < visibleWorking.length; j += 1) {
      const b = visibleWorking[j];
      if (!b) continue;
      if (layoutRectsCollide(a, b, 0)) {
        hadInternalOverlap = true;
        break;
      }
    }
    if (hadInternalOverlap) break;
  }

  if (hadInternalOverlap) {
    const placedSoFar: LayoutRect[] = [...stationaryObstacles];
    for (const item of visibleWorking) {
      if (placedSoFar.some((obs) => layoutRectsCollide(item, obs, preset.siblingGap))) {
        const res = resolveRigidBlockPlacement({
          desiredAnchor: { x: item.x, y: item.y },
          blockWidth: item.width,
          blockHeight: item.height,
          members: [{ id: item.id, relX: 0, relY: 0, width: item.width, height: item.height }],
          obstacles: placedSoFar,
          minGap: preset.siblingGap,
          stepGap: preset.subtreeGap,
          preferDirX: 0,
          preferDirY: 1,
          radial: true,
        });
        item.x = res.anchor.x;
        item.y = res.anchor.y;
        extraInternalOverlaps += res.resolvedOverlaps;
      }
      placedSoFar.push({
        id: item.id,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
      });
    }
  }

  // Emit final visible deltas ONCE after both Step 1 & Step 2 converge (if a node returned to
  // its original coordinates during relaxation, it is cleanly omitted with zero stale entries).
  const positions = new Map<string, LayoutPoint>();
  const previousPositions = new Map<string, LayoutPoint>();
  const movedNodeIds: string[] = [];

  for (const item of visibleWorking) {
    if (item.x !== item.origX || item.y !== item.origY) {
      positions.set(item.id, { x: item.x, y: item.y });
      previousPositions.set(item.id, { x: item.origX, y: item.origY });
      movedNodeIds.push(item.id);
    }
  }

  // Synchronize collapsed hidden descendants ONCE from converged visible node deltas via downward BFS.
  appendRigidHiddenDescendants({
    activeById,
    childrenByParent,
    hiddenSet,
    busySet,
    pinnedSet,
    respectPinned,
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds: skippedPinnedSet,
    skippedBusyIds: skippedBusySet,
  });

  const finalVisibleBounds = computeBoundingRect(
    visibleWorking.map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })),
  );
  const zoneHighlights: SpatialZoneHighlight[] = finalVisibleBounds
    ? [
        {
          id: `move:${rootNode.id}`,
          label: rootNode.title || rootNode.id,
          x: finalVisibleBounds.x,
          y: finalVisibleBounds.y,
          width: finalVisibleBounds.width,
          height: finalVisibleBounds.height,
          nodeIds: visibleWorking.map((r) => r.id),
        },
      ]
    : [];

  const shouldPin = input.pin !== false;
  const pinnedUpdates = shouldPin ? new Map<string, boolean>([[rootNode.id, true]]) : undefined;

  return {
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds: Array.from(skippedPinnedSet),
    ...(skippedBusySet.size > 0 ? { skippedBusyIds: Array.from(skippedBusySet) } : {}),
    ...(pinnedUpdates !== undefined ? { pinnedUpdates } : {}),
    resolvedOverlaps: resolved.resolvedOverlaps + extraInternalOverlaps,
    zoneHighlights,
    summary: `Moved subtree ${rootNode.id} (${movedNodeIds.length} nodes) to ${input.placement}.`,
  };
}

/**
 * 2. `solveSetBranchSide`:
 * Validates that `nodeId` is a level-1 branch of a tree root, flips it cleanly to the target
 * `"left" | "right"` side via `organizeWorkspaceLayout({ branchSideOverrides })` without
 * unnecessarily disturbing sibling branches, and rigidly carries any collapsed hidden descendants.
 */
export function solveSetBranchSide(input: SetBranchSideInput): SpatialLayoutOpResult {
  const hiddenSet = input.hiddenNodeIds ?? new Set<string>();
  const { activeNodes, activeById, activeEdges, childrenByParent } = buildActiveGraphIndex(
    input.nodes,
    input.edges,
    hiddenSet,
  );
  const busySet = input.busyNodeIds ?? new Set<string>();
  const pinnedSet = input.pinnedNodeIds ?? new Set<string>();
  const respectPinned = resolveEffectiveRespectPinned(input);

  const targetNode = activeById.get(input.nodeId);
  if (!targetNode || hiddenSet.has(targetNode.id)) {
    return createEmptyResult({
      summary: `Branch node ${input.nodeId} not found or currently hidden.`,
    });
  }

  const visibleNodes = activeNodes.filter((n) => !hiddenSet.has(n.id));
  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = activeEdges.filter(
    (e) => visibleIds.has(e.sourceNodeId) && visibleIds.has(e.targetNodeId),
  );

  const derived = deriveWorkspaceGroups({ nodes: visibleNodes, edges: visibleEdges });
  const groupKey = derived.groupKeyByNodeId.get(targetNode.id);
  const group = derived.groups.find((g) => g.groupKey === groupKey);
  if (!group) {
    return createEmptyResult({
      summary: `Could not resolve workspace group for node ${targetNode.id}.`,
    });
  }

  if (group.anchorNodeId === targetNode.id) {
    return createEmptyResult({
      summary: `Node ${targetNode.id} is a tree root, not a level-1 branch.`,
    });
  }

  const rootDirectChildren = childrenByParent.get(group.anchorNodeId);
  const isLevel1Branch =
    rootDirectChildren?.has(targetNode.id) === true || targetNode.parentId === group.anchorNodeId;
  if (!isLevel1Branch) {
    return createEmptyResult({
      summary: `Node ${targetNode.id} is not a level-1 branch of root ${group.anchorNodeId}; set_branch_side only accepts direct children of a tree root.`,
    });
  }

  const targetSubtreeIds = collectAllBranchSubtreeIds(targetNode.id, activeById, childrenByParent);
  const targetSubtreeSet = new Set<string>(targetSubtreeIds);

  const skippedPinnedSet = new Set<string>();
  const skippedBusySet = new Set<string>();

  // Symmetric busy guard: if the target branch itself or any visible descendant inside it is busy,
  // abort flipping the branch and report all blocking busy node IDs.
  const busyVisibleInTarget = targetSubtreeIds.filter(
    (id) => !hiddenSet.has(id) && busySet.has(id),
  );
  if (busyVisibleInTarget.length > 0) {
    return createEmptyResult({
      skippedBusyIds: busyVisibleInTarget,
      summary: `Cannot change branch side while target branch ${targetNode.id} contains busy node(s).`,
    });
  }

  // Two-level pinned protection on the target branch:
  // If respectPinned is active (i.e. forcePinned is not true), block flipping a pinned branch.
  if (respectPinned) {
    const pinnedVisibleInTarget = targetSubtreeIds.filter(
      (id) => !hiddenSet.has(id) && pinnedSet.has(id) && !busySet.has(id),
    );
    if (pinnedVisibleInTarget.length > 0) {
      for (const pid of pinnedVisibleInTarget) {
        skippedPinnedSet.add(pid);
      }
      return createEmptyResult({
        skippedPinnedIds: Array.from(skippedPinnedSet),
        summary: `Skipped pinned branch ${targetNode.id} (set forcePinned: true to move).`,
      });
    }
  }

  // Build effective pinned set for organizeWorkspaceLayout:
  // - If forcePinned === true (and respectPinned !== false), unpin ONLY the target branch so
  //   unrelated pinned sibling branches remain stationary!
  // - If input.respectPinned === false, allow all pinned nodes to move.
  const effectivePinnedForOrganize = new Set<string>();
  if (input.respectPinned !== false) {
    for (const pid of pinnedSet) {
      if (input.forcePinned === true && targetSubtreeSet.has(pid)) {
        continue;
      }
      effectivePinnedForOrganize.add(pid);
    }
  }

  const delta = organizeWorkspaceLayout({
    nodes: input.nodes,
    edges: input.edges,
    ...(input.nodeSizes !== undefined ? { nodeSizes: input.nodeSizes } : {}),
    pinnedNodeIds: effectivePinnedForOrganize,
    busyNodeIds: busySet,
    respectPinned: effectivePinnedForOrganize.size > 0,
    scope: "group",
    rootNodeId: group.anchorNodeId,
    layoutMode: "balanced",
    preserveExistingSides: true,
    forceRebalance: false,
    branchSideOverrides: new Map([[targetNode.id, input.side]]),
    hiddenNodeIds: hiddenSet,
    ...(input.density !== undefined ? { density: input.density } : {}),
    ...(input.fontScaleFactor !== undefined ? { fontScaleFactor: input.fontScaleFactor } : {}),
  });

  const positions = new Map<string, LayoutPoint>(delta.positions);
  const previousPositions = new Map<string, LayoutPoint>(delta.previousPositions);
  const movedNodeIds = [...delta.movedNodeIds];

  // Record any pinned/busy sibling nodes in the organized group that were kept stationary.
  for (const memberId of group.memberIds) {
    if (
      effectivePinnedForOrganize.has(memberId) &&
      !busySet.has(memberId) &&
      !positions.has(memberId)
    ) {
      skippedPinnedSet.add(memberId);
    }
    if (busySet.has(memberId)) {
      skippedBusySet.add(memberId);
    }
  }

  // Rigidly carry collapsed hidden descendants of any moved visible node (especially the flipped branch!).
  appendRigidHiddenDescendants({
    activeById,
    childrenByParent,
    hiddenSet,
    busySet,
    pinnedSet: effectivePinnedForOrganize,
    respectPinned: effectivePinnedForOrganize.size > 0,
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds: skippedPinnedSet,
    skippedBusyIds: skippedBusySet,
  });

  return {
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds: Array.from(skippedPinnedSet),
    ...(skippedBusySet.size > 0 ? { skippedBusyIds: Array.from(skippedBusySet) } : {}),
    summary: `Placed branch ${targetNode.id} on the ${input.side} side of ${group.anchorNodeId} (${movedNodeIds.length} nodes updated).`,
  };
}

/**
 * 3. `solveArrangeNodes`:
 * Deterministically arranges `nodeIds` into one of 5 geometric patterns (`row`, `column`, `grid`,
 * `two_column_compare`, `timeline_horizontal`) with 3 spacing density presets (`compact`,
 * `balanced`, `spacious`), anchors the arranged block cleanly, resolves collisions against all
 * stationary visible obstacles with zero overlap, and rigidly carries collapsed hidden descendants.
 */
export function solveArrangeNodes(input: ArrangeNodesInput): SpatialLayoutOpResult {
  const hiddenSet = input.hiddenNodeIds ?? new Set<string>();
  const { activeNodes, activeById, childrenByParent, implicitRootIds } = buildActiveGraphIndex(
    input.nodes,
    input.edges,
    hiddenSet,
  );
  const busySet = input.busyNodeIds ?? new Set<string>();
  const pinnedSet = input.pinnedNodeIds ?? new Set<string>();
  const respectPinned = resolveEffectiveRespectPinned(input);

  const seen = new Set<string>();
  const skippedBusySet = new Set<string>();
  const skippedPinnedSet = new Set<string>();
  const movableNodes: CanvasNode[] = [];

  for (const id of input.nodeIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const node = activeById.get(id);
    if (!node || hiddenSet.has(node.id)) {
      continue;
    }
    if (busySet.has(node.id)) {
      skippedBusySet.add(node.id);
      continue;
    }
    if (respectPinned && pinnedSet.has(node.id)) {
      skippedPinnedSet.add(node.id);
      continue;
    }
    movableNodes.push(node);
  }

  if (movableNodes.length === 0) {
    return createEmptyResult({
      skippedPinnedIds: Array.from(skippedPinnedSet),
      ...(skippedBusySet.size > 0 ? { skippedBusyIds: Array.from(skippedBusySet) } : {}),
      summary: "No movable nodes to arrange.",
    });
  }

  const preset = resolveDensityPreset(input.gap);
  const gapX = preset.groupGap;
  const gapY = preset.subtreeGap;

  const rects = movableNodes.map((n) => resolveNodeRect(n, input, implicitRootIds));
  const localPositions: Array<{
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }> = [];

  if (input.pattern === "row") {
    const maxH = Math.max(...rects.map((r) => r.height));
    let cursorX = 0;
    for (const r of rects) {
      localPositions.push({
        id: r.id as string,
        x: cursorX,
        y: Math.round((maxH - r.height) / 2),
        width: r.width,
        height: r.height,
      });
      cursorX += r.width + gapX;
    }
  } else if (input.pattern === "column") {
    let cursorY = 0;
    for (const r of rects) {
      localPositions.push({
        id: r.id as string,
        x: 0,
        y: cursorY,
        width: r.width,
        height: r.height,
      });
      cursorY += r.height + gapY;
    }
  } else if (input.pattern === "timeline_horizontal") {
    const timelineGapX = Math.max(gapX, preset.columnGap);
    const maxH = Math.max(...rects.map((r) => r.height));
    const baselineY = maxH / 2;
    let cursorX = 0;
    for (const r of rects) {
      localPositions.push({
        id: r.id as string,
        x: cursorX,
        y: Math.round(baselineY - r.height / 2),
        width: r.width,
        height: r.height,
      });
      cursorX += r.width + timelineGapX;
    }
  } else if (input.pattern === "two_column_compare") {
    const compareGapX = Math.max(gapX, preset.columnGap);
    const rowCount = Math.ceil(rects.length / 2);
    let col0MaxW = 0;
    for (let i = 0; i < rects.length; i += 2) {
      const r = rects[i];
      if (r && r.width > col0MaxW) col0MaxW = r.width;
    }
    let cursorY = 0;
    for (let row = 0; row < rowCount; row += 1) {
      const left = rects[row * 2];
      const right = rects[row * 2 + 1];
      const rowH = Math.max(left?.height ?? 0, right?.height ?? 0);
      if (left) {
        localPositions.push({
          id: left.id as string,
          x: 0,
          y: cursorY,
          width: left.width,
          height: left.height,
        });
      }
      if (right) {
        localPositions.push({
          id: right.id as string,
          x: col0MaxW + compareGapX,
          y: cursorY,
          width: right.width,
          height: right.height,
        });
      }
      cursorY += rowH + gapY;
    }
  } else {
    // "grid"
    const requestedCols =
      input.columns !== undefined && Number.isFinite(input.columns) && input.columns >= 1
        ? Math.floor(input.columns)
        : Math.max(1, Math.ceil(Math.sqrt(rects.length)));
    const cols = Math.min(rects.length, Math.max(1, requestedCols));
    const rows = Math.ceil(rects.length / cols);

    const colWidths = new Array<number>(cols).fill(0);
    const rowHeights = new Array<number>(rows).fill(0);
    for (let i = 0; i < rects.length; i += 1) {
      const r = rects[i];
      if (!r) continue;
      const row = Math.floor(i / cols);
      const col = i % cols;
      colWidths[col] = Math.max(colWidths[col] ?? 0, r.width);
      rowHeights[row] = Math.max(rowHeights[row] ?? 0, r.height);
    }

    const colX: number[] = [];
    let cx = 0;
    for (let c = 0; c < cols; c += 1) {
      colX.push(cx);
      cx += (colWidths[c] ?? 0) + gapX;
    }
    const rowY: number[] = [];
    let cy = 0;
    for (let r = 0; r < rows; r += 1) {
      rowY.push(cy);
      cy += (rowHeights[r] ?? 0) + gapY;
    }

    for (let i = 0; i < rects.length; i += 1) {
      const rect = rects[i];
      if (!rect) continue;
      const row = Math.floor(i / cols);
      const col = i % cols;
      localPositions.push({
        id: rect.id as string,
        x: colX[col] ?? 0,
        y: rowY[row] ?? 0,
        width: rect.width,
        height: rect.height,
      });
    }
  }

  const localBounds = computeBoundingRect(localPositions) ?? {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  };
  const blockMembers: BlockMemberRel[] = localPositions.map((p) => ({
    id: p.id,
    relX: p.x - localBounds.x,
    relY: p.y - localBounds.y,
    width: p.width,
    height: p.height,
  }));

  const movableSet = new Set<string>(movableNodes.map((n) => n.id));
  const stationaryObstacles: LayoutRect[] = [];
  const stationaryRectById = new Map<string, LayoutRect>();
  for (const node of activeNodes) {
    if (movableSet.has(node.id) || hiddenSet.has(node.id)) {
      continue;
    }
    const r = resolveNodeRect(node, input, implicitRootIds);
    stationaryObstacles.push(r);
    stationaryRectById.set(node.id, r);
  }

  const anchor = input.anchor ?? "in_place";
  const obstaclesBounds = computeBoundingRect(stationaryObstacles);
  const referenceRect =
    input.referenceNodeId !== undefined
      ? (stationaryRectById.get(input.referenceNodeId) ?? null)
      : null;

  let desiredAnchor: LayoutPoint;
  let preferDirX: -1 | 0 | 1 = 0;
  let preferDirY: -1 | 0 | 1 = 0;
  let radial = true;

  if (anchor === "in_place") {
    let sumCx = 0;
    let sumCy = 0;
    for (const r of rects) {
      sumCx += r.x + r.width / 2;
      sumCy += r.y + r.height / 2;
    }
    const centroidX = sumCx / rects.length;
    const centroidY = sumCy / rects.length;
    desiredAnchor = {
      x: Math.round(centroidX - localBounds.width / 2),
      y: Math.round(centroidY - localBounds.height / 2),
    };
  } else {
    const resolvedTarget = resolvePlacementAnchor({
      placement: anchor,
      blockWidth: localBounds.width,
      blockHeight: localBounds.height,
      referenceRect,
      obstaclesBounds,
      viewport: input.viewport ?? null,
      hGap: preset.columnGap,
      vGap: preset.groupGap,
    });
    desiredAnchor = resolvedTarget.desiredAnchor;
    preferDirX = resolvedTarget.preferDirX;
    preferDirY = resolvedTarget.preferDirY;
    radial = resolvedTarget.radial;
  }

  const placed = resolveRigidBlockPlacement({
    desiredAnchor,
    blockWidth: localBounds.width,
    blockHeight: localBounds.height,
    members: blockMembers,
    obstacles: stationaryObstacles,
    minGap: preset.siblingGap,
    stepGap: preset.groupGap,
    preferDirX,
    preferDirY,
    radial,
  });

  const positions = new Map<string, LayoutPoint>();
  const previousPositions = new Map<string, LayoutPoint>();
  const movedNodeIds: string[] = [];

  for (const m of blockMembers) {
    const node = activeById.get(m.id);
    if (!node) continue;
    const origX = finiteOr(node.x, 0);
    const origY = finiteOr(node.y, 0);
    const nextX = Math.round(placed.anchor.x + m.relX);
    const nextY = Math.round(placed.anchor.y + m.relY);
    if (nextX !== origX || nextY !== origY) {
      positions.set(m.id, { x: nextX, y: nextY });
      previousPositions.set(m.id, { x: origX, y: origY });
      movedNodeIds.push(m.id);
    }
  }

  // Rigidly translate any collapsed hidden descendants whose visible ancestor was arranged.
  appendRigidHiddenDescendants({
    activeById,
    childrenByParent,
    hiddenSet,
    busySet,
    pinnedSet,
    respectPinned,
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds: skippedPinnedSet,
    skippedBusyIds: skippedBusySet,
  });

  const zoneHighlights: SpatialZoneHighlight[] = [
    {
      id: `arrange:${input.pattern}`,
      label: input.pattern,
      x: placed.anchor.x,
      y: placed.anchor.y,
      width: localBounds.width,
      height: localBounds.height,
      nodeIds: blockMembers.map((m) => m.id),
    },
  ];

  return {
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds: Array.from(skippedPinnedSet),
    ...(skippedBusySet.size > 0 ? { skippedBusyIds: Array.from(skippedBusySet) } : {}),
    resolvedOverlaps: placed.resolvedOverlaps,
    zoneHighlights,
    summary: `Arranged ${movableNodes.length} nodes as ${input.pattern} (${movedNodeIds.length} moved).`,
  };
}

/**
 * 4. `solveOrganizeLayout`:
 * Wraps `organizeWorkspaceLayout` with `scope: "workspace" | "group"`, `mode: "balanced" | "right" | "by_group"`,
 * 3 spacing density presets (`compact` | `balanced` | `spacious`), two-level `pinned` protection,
 * strict `busyNodeIds` immovability, and rigid hidden-descendant follow.
 */
export function solveOrganizeLayout(input: OrganizeLayoutOpInput): SpatialLayoutOpResult {
  const hiddenSet = input.hiddenNodeIds ?? new Set<string>();
  const { activeNodes, activeById, activeEdges, childrenByParent, implicitRootIds } =
    buildActiveGraphIndex(input.nodes, input.edges, hiddenSet);
  const busySet = input.busyNodeIds ?? new Set<string>();
  const pinnedSet = input.pinnedNodeIds ?? new Set<string>();
  const respectPinned = resolveEffectiveRespectPinned(input);
  const scope = input.scope ?? "workspace";
  const mode: SpatialOrganizeMode = input.mode ?? "balanced";
  const density: LayoutDensity =
    input.density !== undefined && Object.hasOwn(LAYOUT_DENSITY_PRESETS, input.density)
      ? input.density
      : "balanced";

  const visibleNodes = activeNodes.filter((n) => !hiddenSet.has(n.id));
  if (visibleNodes.length === 0) {
    return createEmptyResult({ summary: "No visible nodes to organize." });
  }

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = activeEdges.filter(
    (e) => visibleIds.has(e.sourceNodeId) && visibleIds.has(e.targetNodeId),
  );
  const derived = deriveWorkspaceGroups({ nodes: visibleNodes, edges: visibleEdges });

  let targetGroups = derived.groups;
  if (scope === "group") {
    const trimmedRootId = input.rootNodeId?.trim();
    if (!trimmedRootId || !visibleIds.has(trimmedRootId)) {
      return createEmptyResult({
        summary: `Target group root ${input.rootNodeId ?? "(empty)"} not found.`,
      });
    }
    const key = derived.groupKeyByNodeId.get(trimmedRootId);
    targetGroups = key !== undefined ? derived.groups.filter((g) => g.groupKey === key) : [];
  }

  const skippedPinnedSet = new Set<string>();
  const skippedBusySet = new Set<string>();
  for (const group of targetGroups) {
    for (const memberId of group.memberIds) {
      if (busySet.has(memberId)) {
        skippedBusySet.add(memberId);
      } else if (respectPinned && pinnedSet.has(memberId)) {
        skippedPinnedSet.add(memberId);
      }
    }
  }

  const delta = organizeWorkspaceLayout({
    nodes: input.nodes,
    edges: input.edges,
    ...(input.nodeSizes !== undefined ? { nodeSizes: input.nodeSizes } : {}),
    pinnedNodeIds: pinnedSet,
    busyNodeIds: busySet,
    respectPinned,
    scope,
    ...(input.rootNodeId !== undefined ? { rootNodeId: input.rootNodeId } : {}),
    layoutMode: mode,
    density,
    ...(input.forceRebalance !== undefined ? { forceRebalance: input.forceRebalance } : {}),
    hiddenNodeIds: hiddenSet,
    ...(input.fontScaleFactor !== undefined ? { fontScaleFactor: input.fontScaleFactor } : {}),
  });

  const positions = new Map<string, LayoutPoint>(delta.positions);
  const previousPositions = new Map<string, LayoutPoint>(delta.previousPositions);
  const movedNodeIds = [...delta.movedNodeIds];

  appendRigidHiddenDescendants({
    activeById,
    childrenByParent,
    hiddenSet,
    busySet,
    pinnedSet,
    respectPinned,
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds: skippedPinnedSet,
    skippedBusyIds: skippedBusySet,
  });

  const zoneHighlights: SpatialZoneHighlight[] = [];
  for (const group of targetGroups) {
    const groupRects: LayoutRect[] = [];
    for (const id of group.memberIds) {
      const node = activeById.get(id);
      if (!node) continue;
      const baseRect = resolveNodeRect(node, input, implicitRootIds);
      const nextPos = positions.get(id);
      groupRects.push({
        id,
        x: nextPos ? nextPos.x : baseRect.x,
        y: nextPos ? nextPos.y : baseRect.y,
        width: baseRect.width,
        height: baseRect.height,
      });
    }
    const bbox = computeBoundingRect(groupRects);
    if (bbox) {
      zoneHighlights.push({
        id: group.groupKey,
        label: group.title,
        x: bbox.x,
        y: bbox.y,
        width: bbox.width,
        height: bbox.height,
        nodeIds: group.memberIds,
      });
    }
  }

  return {
    positions,
    previousPositions,
    movedNodeIds,
    skippedPinnedIds: Array.from(skippedPinnedSet),
    ...(skippedBusySet.size > 0 ? { skippedBusyIds: Array.from(skippedBusySet) } : {}),
    zoneHighlights,
    summary: `Organized ${scope} (${mode}, ${density}): ${movedNodeIds.length} nodes moved.`,
  };
}
