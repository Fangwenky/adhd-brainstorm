import { type CanvasNode, type CanvasNodeKind, DEFAULT_CARD_WIDTHS } from "@adhd-brainstorm/shared";
import type { Point2D } from "./camera.js";

/** Uniform safety clearance margin (px) enforced on all sides between cards on spawn. */
export const SPAWN_CLEARANCE_PX = 28;

/** Horizontal gap (px) between a parent card and its child branch column, and between shifted columns. */
export const BRANCH_COLUMN_GAP_PX = 72;

/** Default width (px) used when spawning new AI branch cards. */
export const SPAWN_AI_BRANCH_WIDTH_PX = 400;

/** Maximum downward travel (px) within a single column before shifting right to the next column. */
export const DEFAULT_MAX_VERTICAL_TRAVEL_PX = 900;

/**
 * Conservative height estimates (px) by card kind when DOM layout has not yet been measured
 * (or while a newly spawned AI card is still streaming initial content).
 */
export const CONSERVATIVE_CARD_HEIGHTS: Readonly<Record<CanvasNodeKind, number>> = {
  ai_branch: 260,
  note: 200,
  table: 240,
  timeline_task: 240,
};

export interface CardRect {
  readonly id?: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PlacementOptions {
  readonly clearance?: number;
  readonly columnGap?: number;
  readonly maxVerticalTravel?: number;
}

function finiteOr(value: number | undefined | null, fallback: number): number {
  return value !== undefined && value !== null && Number.isFinite(value) ? value : fallback;
}

/**
 * Returns the conservative fallback height estimate (px) for a given card kind.
 */
export function getConservativeCardHeight(kind: CanvasNodeKind): number {
  return CONSERVATIVE_CARD_HEIGHTS[kind];
}

/**
 * Resolves the effective height (px) of an existing canvas node for collision checks.
 * Prefers DOM-measured height (`measuredHeights`), then persisted `node.height`, then
 * conservative kind-based fallback (`260 / 200 / 240`). Actively streaming AI cards reserve
 * at least the conservative height so concurrent spawns do not tuck underneath a growing card.
 */
export function resolveNodeHeight(
  node: CanvasNode,
  measuredHeights?: ReadonlyMap<string, number>,
): number {
  const conservative = CONSERVATIVE_CARD_HEIGHTS[node.kind];
  const measured = measuredHeights?.get(node.id);
  const hasMeasured = measured !== undefined && Number.isFinite(measured) && measured > 0;
  const hasNodeHeight = node.height !== null && Number.isFinite(node.height) && node.height > 0;

  const knownHeight = hasMeasured ? measured : hasNodeHeight ? (node.height as number) : null;
  if (knownHeight === null) {
    return conservative;
  }
  if (node.kind === "ai_branch" && node.aiMeta.status === "streaming") {
    return Math.max(knownHeight, conservative);
  }
  return knownHeight;
}

/**
 * Collects real bounding rectangles of all active (non-deleted) cards in a workspace,
 * including frozen cards, so newly spawned cards never occlude them.
 */
export function collectCardRects(
  nodes: readonly CanvasNode[],
  measuredHeights?: ReadonlyMap<string, number>,
  positionOverrides?: ReadonlyMap<string, Point2D>,
): CardRect[] {
  const rects: CardRect[] = [];
  for (const node of nodes) {
    if (node.deletedAt !== null) {
      continue;
    }
    const override = positionOverrides?.get(node.id);
    const x = finiteOr(override?.x, finiteOr(node.x, 0));
    const y = finiteOr(override?.y, finiteOr(node.y, 0));
    const width = Math.max(1, finiteOr(node.width, DEFAULT_CARD_WIDTHS[node.kind]));
    const height = resolveNodeHeight(node, measuredHeights);
    rects.push({ id: node.id, x, y, width, height });
  }
  return rects;
}

/**
 * Returns true if two axis-aligned card rectangles overlap or come strictly closer than `clearance` px.
 */
export function rectsOverlapWithClearance(
  a: Readonly<CardRect>,
  b: Readonly<CardRect>,
  clearance = SPAWN_CLEARANCE_PX,
): boolean {
  const gap = Math.max(0, finiteOr(clearance, SPAWN_CLEARANCE_PX));
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

/**
 * Computes raw intersection area (px^2) between two card rectangles (0 when disjoint or touching).
 */
export function computeRectIntersectionArea(a: Readonly<CardRect>, b: Readonly<CardRect>): number {
  const dx = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const dy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return dx > 0 && dy > 0 ? dx * dy : 0;
}

/**
 * Deterministic collision-free placement search starting at `anchor`.
 *
 * Scans downward in the current column; whenever the candidate collides with one or more
 * obstacles (with `clearance` margin), steps cleanly past `max(colliding.y + colliding.height) + clearance`.
 * If downward travel exceeds `maxVerticalTravel`, shifts right to the next column
 * (`columnX += width + columnGap`) and scans downward from `columnTopY` (defaulting to `anchor.y`).
 * Guaranteed to terminate with zero overlap and `>= clearance` margin against every obstacle.
 */
export function findCollisionFreePosition(
  anchor: Readonly<Point2D>,
  size: { readonly width: number; readonly height: number },
  obstacles: readonly CardRect[],
  options?: PlacementOptions & { readonly columnTopY?: number },
): Point2D {
  const width = Math.max(1, finiteOr(size.width, SPAWN_AI_BRANCH_WIDTH_PX));
  const height = Math.max(1, finiteOr(size.height, CONSERVATIVE_CARD_HEIGHTS.ai_branch));
  const clearance = Math.max(0, finiteOr(options?.clearance, SPAWN_CLEARANCE_PX));
  const columnGap = Math.max(clearance, finiteOr(options?.columnGap, BRANCH_COLUMN_GAP_PX));
  const maxVerticalTravel = Math.max(
    height + clearance,
    finiteOr(options?.maxVerticalTravel, DEFAULT_MAX_VERTICAL_TRAVEL_PX),
  );

  const startX = Math.round(finiteOr(anchor.x, 0));
  const initialY = Math.round(finiteOr(anchor.y, 0));
  const shiftedColumnTopY = Math.round(finiteOr(options?.columnTopY, initialY));
  const columnStep = Math.ceil(width + columnGap);
  const maxColumns = Math.max(16, obstacles.length + 2);

  for (let col = 0; col < maxColumns; col += 1) {
    const columnX = startX + col * columnStep;
    const colStartY = col === 0 ? initialY : shiftedColumnTopY;
    let y = colStartY;

    for (let step = 0; step <= obstacles.length; step += 1) {
      const candidate: CardRect = { x: columnX, y, width, height };
      let maxCollidingBottom = -Infinity;

      for (const obstacle of obstacles) {
        if (rectsOverlapWithClearance(candidate, obstacle, clearance)) {
          const bottom = obstacle.y + obstacle.height;
          if (bottom > maxCollidingBottom) {
            maxCollidingBottom = bottom;
          }
        }
      }

      if (maxCollidingBottom === -Infinity) {
        return { x: columnX, y };
      }

      const steppedY = Math.ceil(maxCollidingBottom + clearance);
      const nextY = steppedY > y ? steppedY : y + 1;
      if (nextY - colStartY > maxVerticalTravel) {
        break;
      }
      y = nextY;
    }
  }

  let maxRight = startX;
  for (const obstacle of obstacles) {
    const right = obstacle.x + obstacle.width;
    if (right > maxRight) {
      maxRight = right;
    }
  }
  return {
    x: Math.ceil(Math.max(startX, maxRight + clearance)),
    y: shiftedColumnTopY,
  };
}

export interface PlaceParentedBranchesParams extends PlacementOptions {
  readonly parent: CanvasNode;
  readonly existingNodes: readonly CanvasNode[];
  readonly count: number;
  readonly measuredHeights?: ReadonlyMap<string, number>;
  readonly positionOverrides?: ReadonlyMap<string, Point2D>;
  readonly cardWidth?: number;
  readonly cardHeight?: number;
}

/**
 * Places 1-to-N child branch cards to the right of `parent` (`parent.x + parent.width + 72`),
 * checking every existing card (frozen or not) and previously placed batch peers with `28px` clearance.
 */
export function placeParentedBranches(params: PlaceParentedBranchesParams): Point2D[] {
  const count = Math.max(0, Math.floor(params.count));
  if (count === 0) {
    return [];
  }

  const width = Math.max(1, finiteOr(params.cardWidth, SPAWN_AI_BRANCH_WIDTH_PX));
  const height = Math.max(1, finiteOr(params.cardHeight, CONSERVATIVE_CARD_HEIGHTS.ai_branch));
  const clearance = Math.max(0, finiteOr(params.clearance, SPAWN_CLEARANCE_PX));
  const columnGap = Math.max(clearance, finiteOr(params.columnGap, BRANCH_COLUMN_GAP_PX));

  const obstacles = collectCardRects(
    params.existingNodes,
    params.measuredHeights,
    params.positionOverrides,
  );
  let parentRect = obstacles.find((rect) => rect.id === params.parent.id);
  if (!parentRect) {
    const override = params.positionOverrides?.get(params.parent.id);
    parentRect = {
      id: params.parent.id,
      x: finiteOr(override?.x, finiteOr(params.parent.x, 0)),
      y: finiteOr(override?.y, finiteOr(params.parent.y, 0)),
      width: Math.max(1, finiteOr(params.parent.width, DEFAULT_CARD_WIDTHS[params.parent.kind])),
      height: resolveNodeHeight(params.parent, params.measuredHeights),
    };
    obstacles.push(parentRect);
  }

  const anchor: Point2D = {
    x: Math.round(parentRect.x + parentRect.width + columnGap),
    y: Math.round(parentRect.y),
  };

  const results: Point2D[] = [];
  for (let i = 0; i < count; i += 1) {
    const pos = findCollisionFreePosition(anchor, { width, height }, obstacles, {
      clearance,
      columnGap,
      maxVerticalTravel: params.maxVerticalTravel,
      columnTopY: anchor.y,
    });
    results.push(pos);
    obstacles.push({ x: pos.x, y: pos.y, width, height });
  }
  return results;
}

export interface PlaceIndependentCardsParams extends PlacementOptions {
  readonly existingNodes: readonly CanvasNode[];
  readonly count: number;
  readonly cardKind: CanvasNodeKind;
  readonly measuredHeights?: ReadonlyMap<string, number>;
  readonly positionOverrides?: ReadonlyMap<string, Point2D>;
  readonly referenceNodeId?: string | null;
  readonly viewportCenter?: Readonly<Point2D> | null;
  readonly cardWidth?: number;
  readonly cardHeight?: number;
}

/**
 * Places 1-to-N parentless cards ('另开问题', free note, new timeline card) near either a
 * reference source card (below it with clearance) or the viewport center, stepping cleanly
 * around all existing cards (including frozen cards) and batch peers.
 */
export function placeIndependentCards(params: PlaceIndependentCardsParams): Point2D[] {
  const count = Math.max(0, Math.floor(params.count));
  if (count === 0) {
    return [];
  }

  const defaultWidth =
    params.cardKind === "ai_branch"
      ? SPAWN_AI_BRANCH_WIDTH_PX
      : DEFAULT_CARD_WIDTHS[params.cardKind];
  const width = Math.max(1, finiteOr(params.cardWidth, defaultWidth));
  const height = Math.max(
    1,
    finiteOr(params.cardHeight, CONSERVATIVE_CARD_HEIGHTS[params.cardKind]),
  );
  const clearance = Math.max(0, finiteOr(params.clearance, SPAWN_CLEARANCE_PX));
  const columnGap = Math.max(clearance, finiteOr(params.columnGap, BRANCH_COLUMN_GAP_PX));

  const obstacles = collectCardRects(
    params.existingNodes,
    params.measuredHeights,
    params.positionOverrides,
  );
  const referenceRect = params.referenceNodeId
    ? obstacles.find((rect) => rect.id === params.referenceNodeId)
    : undefined;

  let anchor: Point2D;
  let columnTopY: number;

  if (referenceRect) {
    anchor = {
      x: Math.round(referenceRect.x),
      y: Math.ceil(referenceRect.y + referenceRect.height + clearance),
    };
    columnTopY = Math.round(referenceRect.y);
  } else if (
    params.viewportCenter &&
    Number.isFinite(params.viewportCenter.x) &&
    Number.isFinite(params.viewportCenter.y)
  ) {
    anchor = {
      x: Math.round(params.viewportCenter.x - width / 2),
      y: Math.round(params.viewportCenter.y - height / 2),
    };
    columnTopY = anchor.y;
  } else {
    anchor = { x: 0, y: 0 };
    columnTopY = 0;
  }

  const results: Point2D[] = [];
  for (let i = 0; i < count; i += 1) {
    const pos = findCollisionFreePosition(anchor, { width, height }, obstacles, {
      clearance,
      columnGap,
      maxVerticalTravel: params.maxVerticalTravel,
      columnTopY,
    });
    results.push(pos);
    obstacles.push({ x: pos.x, y: pos.y, width, height });
  }
  return results;
}

/**
 * Convenience wrapper for placing a single parentless independent card.
 */
export function placeIndependentCard(params: Omit<PlaceIndependentCardsParams, "count">): Point2D {
  const [pos] = placeIndependentCards({ ...params, count: 1 });
  return pos ?? { x: 0, y: 0 };
}

export interface DownwardAvoidanceNodeSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Single-pass non-destructive downward overlap avoidance (v0.3.2 Spec §3.3 / v0.8-M2 compact tree).
 *
 * When font scale increases, cards retain their X coordinate and width while growing vertically.
 * Iterating top-to-bottom ensures each overlapping card is pushed downward at most ONCE to
 * maintain at least `minVerticalGap` (default 24px; 12px for v0.8-M2 compact tree) clearance
 * from overlapping cards above it, while leaving all non-overlapping cards untouched.
 * When `nodeSizes` is supplied, uses collapsed width + height so compact trees are never
 * disturbed by legacy wide card default widths.
 */
export function computeDownwardOverlapAvoidance(
  nodes: readonly CanvasNode[],
  measuredHeights?: ReadonlyMap<string, number>,
  minVerticalGap = 24,
  nodeSizes?: ReadonlyMap<string, DownwardAvoidanceNodeSize>,
): Map<string, number> {
  const gap = Math.max(0, finiteOr(minVerticalGap, 24));
  const active = nodes
    .filter((n) => n.deletedAt === null)
    .map((n) => {
      const measuredSize = nodeSizes?.get(n.id);
      const width =
        measuredSize && Number.isFinite(measuredSize.width) && measuredSize.width > 0
          ? measuredSize.width
          : Math.max(1, finiteOr(n.width, DEFAULT_CARD_WIDTHS[n.kind]));
      const height =
        measuredSize && Number.isFinite(measuredSize.height) && measuredSize.height > 0
          ? measuredSize.height
          : resolveNodeHeight(n, measuredHeights);
      return {
        id: n.id,
        x: finiteOr(n.x, 0),
        y: finiteOr(n.y, 0),
        width,
        height,
      };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const placed: Array<{
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }> = [];
  const movedYById = new Map<string, number>();

  for (const card of active) {
    let targetY = card.y;
    let adjusted = true;
    while (adjusted) {
      adjusted = false;
      for (const prev of placed) {
        const horizOverlap = card.x < prev.x + prev.width && card.x + card.width > prev.x;
        if (!horizOverlap) {
          continue;
        }
        // Only push cards that genuinely overlap vertically with a placed card above them.
        const vertOverlap = targetY < prev.y + prev.height && targetY + card.height > prev.y;
        if (vertOverlap) {
          const pushedY = Math.ceil(prev.y + prev.height + gap);
          if (pushedY > targetY) {
            targetY = pushedY;
            adjusted = true;
          }
        }
      }
    }

    if (targetY !== card.y) {
      movedYById.set(card.id, targetY);
    }
    placed.push({ ...card, y: targetY });
  }

  return movedYById;
}
