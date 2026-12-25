import { clamp } from "./math.js";

export type CardSide = "l" | "r" | "t" | "b";
export type SidePair = readonly [CardSide, CardSide];

/** Screen-space rounded rectangle box for a card or document card. */
export interface RectBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly r: number;
}

export interface BorderContact {
  /** Signed distance in screen pixels: negative inside card, 0 on border, positive outside. */
  readonly sd: number;
  readonly x: number;
  readonly y: number;
  /** Outward unit normal at nearest border point. */
  readonly nx: number;
  readonly ny: number;
}

export interface AnchorPoint {
  readonly x: number;
  readonly y: number;
  readonly nx: number;
  readonly ny: number;
}

/** Cubic Bezier coordinates `[x0, y0, c1x, c1y, c2x, c2y, x1, y1]`. */
export type CubicBezier = readonly [number, number, number, number, number, number, number, number];

export interface RouteEdgeInput {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  /** Optional screen-space Y coordinate of a `sourceSelection` anchor on the source card. */
  readonly sourceAnchorScreenY?: number;
  /**
   * When true (v0.8-M2 tree branch edges), pins left/right edge endpoints strictly to the vertical
   * midline (`rect.y + rect.h / 2`) of each collapsed title capsule.
   */
  readonly anchorAtVerticalMidline?: boolean;
}

export interface RoutedEdge {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly sides: SidePair;
  readonly curve: CubicBezier;
  readonly mid: readonly [number, number];
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
  readonly hasSourceAnchorDot: boolean;
}

export interface EdgeRoutingCache {
  signature: string;
  routed: RoutedEdge[];
  recomputeCount: number;
}

export function createEdgeRoutingCache(): EdgeRoutingCache {
  return {
    signature: "\u0000UNSET",
    routed: [],
    recomputeCount: 0,
  };
}

export interface RouteBatchOptions {
  readonly cardsById: ReadonlyMap<string, RectBox>;
  /**
   * Optional un-drifted base card rects (e.g., Home Atlas without ±1.5px breathing drift).
   * When provided, side-pair selection is evaluated against `baseCardsById` so breathing
   * drift can NEVER oscillate edge side choices, while final curves anchor cleanly onto `cardsById`.
   */
  readonly baseCardsById?: ReadonlyMap<string, RectBox>;
  readonly edges: readonly RouteEdgeInput[];
  /** Previously chosen sides per edge id (read for drag/zoom/drift hysteresis). */
  readonly previousSides?: ReadonlyMap<string, SidePair>;
  /** Card id currently being dragged (enables 20% hysteresis to prevent side jitter). */
  readonly draggingCardId?: string | null;
  /** When true (e.g., during camera zoom or drift), applies 20% side hysteresis to all edges. */
  readonly preserveSidesHysteresis?: boolean;
  /** Optional static-frame cache so identical rect + edge signatures perform 0 recomputation. */
  readonly cache?: EdgeRoutingCache;
  /** Zoom-invariant corner clearance margin in pixels added to card border radius (default 8). */
  readonly cornerMarginPx?: number;
  /**
   * Optional additional screen-space obstacle boxes that EVERY routed edge must avoid
   * (e.g. Atlas dot-mode workspace title label bounding boxes, including source/target's own title).
   */
  readonly extraObstacles?: readonly RectBox[];
}

/**
 * Signed distance (`sdRoundBox`), nearest boundary point, and outward unit normal
 * for a rounded rectangle in screen space.
 */
export function nearestBorderPoint(rect: Readonly<RectBox>, px: number, py: number): BorderContact {
  const hx = Math.max(0.5, rect.w / 2);
  const hy = Math.max(0.5, rect.h / 2);
  const r = Math.max(0, Math.min(rect.r, hx, hy));
  const cx = rect.x + hx;
  const cy = rect.y + hy;
  const lx = px - cx;
  const ly = py - cy;
  const ix = hx - r;
  const iy = hy - r;

  const qx = clamp(lx, -ix, ix);
  const qy = clamp(ly, -iy, iy);
  const dx = lx - qx;
  const dy = ly - qy;
  const d = Math.hypot(dx, dy);

  if (d > 1e-6) {
    const nx = dx / d;
    const ny = dy / d;
    return {
      sd: d - r,
      x: cx + qx + nx * r,
      y: cy + qy + ny * r,
      nx,
      ny,
    };
  }

  const ex = hx - Math.abs(lx);
  const ey = hy - Math.abs(ly);
  const sx = Math.sign(lx) || 1;
  const sy = Math.sign(ly) || 1;
  if (ex < ey) {
    return { sd: -ex, x: cx + sx * hx, y: py, nx: sx, ny: 0 };
  }
  return { sd: -ey, x: px, y: cy + sy * hy, nx: 0, ny: sy };
}

/**
 * Signed distance & outward normal for a circular far-LOD dot (zoom < 0.20).
 */
export function nearestCircleBorderPoint(
  cx: number,
  cy: number,
  radius: number,
  px: number,
  py: number,
): BorderContact {
  const safeR = Math.max(1, radius);
  const dx = px - cx;
  const dy = py - cy;
  const d = Math.hypot(dx, dy);
  if (d > 1e-6) {
    const nx = dx / d;
    const ny = dy / d;
    return {
      sd: d - safeR,
      x: cx + nx * safeR,
      y: cy + ny * safeR,
      nx,
      ny,
    };
  }
  return {
    sd: -safeR,
    x: cx + safeR,
    y: cy,
    nx: 1,
    ny: 0,
  };
}

/**
 * Returns the primary and secondary facing sides along vector `(dx, dy)`.
 */
export function facingSides(dx: number, dy: number): readonly [CardSide, CardSide] {
  const h: CardSide = dx >= 0 ? "r" : "l";
  const v: CardSide = dy >= 0 ? "b" : "t";
  return Math.abs(dx) >= Math.abs(dy) ? [h, v] : [v, h];
}

/**
 * Projects `(targetX, targetY)` onto the chosen side of `rect`, leaving `r + marginPx` clearance
 * from rounded corners (Designer spec §4.4).
 */
export function sideAnchor(
  rect: Readonly<RectBox>,
  side: CardSide,
  targetX: number,
  targetY: number,
  marginPx = 8,
  overrideY?: number,
  centerOnHorizontalSide = false,
): AnchorPoint {
  const m = rect.r + marginPx;
  if (side === "l" || side === "r") {
    const x = side === "l" ? rect.x : rect.x + rect.w;
    const nx = side === "l" ? -1 : 1;
    if (centerOnHorizontalSide && overrideY === undefined) {
      return { x, y: rect.y + rect.h / 2, nx, ny: 0 };
    }
    const lo = rect.y + m;
    const hi = rect.y + rect.h - m;
    const desiredY = overrideY !== undefined ? overrideY : targetY;
    const y = lo < hi ? clamp(desiredY, lo, hi) : rect.y + rect.h / 2;
    return { x, y, nx, ny: 0 };
  }
  const y = side === "t" ? rect.y : rect.y + rect.h;
  const ny = side === "t" ? -1 : 1;
  const lo = rect.x + m;
  const hi = rect.x + rect.w - m;
  const x = lo < hi ? clamp(targetX, lo, hi) : rect.x + rect.w / 2;
  return { x, y, nx: 0, ny };
}

/**
 * Builds a cubic Bezier exiting and entering perpendicularly to the anchor normals.
 *
 * - Default edges: control handle distance `k = clamp(0.4 * dist, 24, 120)`.
 * - Horizontal tree S-curve edges (`isHorizontalTreeEdge = true`, `["r"]->["l"]` or `["l"]->["r"]`):
 *   control handle distance scales strictly with horizontal column span `|dx|` so large vertical
 *   drops (`|dy| >> |dx|`) NEVER overshoot `columnGap` or pierce adjacent cards.
 */
export function buildPerpendicularBezier(
  a: Readonly<AnchorPoint>,
  b: Readonly<AnchorPoint>,
  isHorizontalTreeEdge = false,
): CubicBezier {
  if (isHorizontalTreeEdge) {
    const dx = Math.abs(b.x - a.x);
    const maxK = Math.min(120, Math.max(0, dx * 0.62));
    const minK = Math.min(16, maxK);
    const k = dx <= 1e-3 ? 0 : clamp(dx * 0.48, minK, maxK);
    return [a.x, a.y, a.x + a.nx * k, a.y + a.ny * k, b.x + b.nx * k, b.y + b.ny * k, b.x, b.y];
  }
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  const k = clamp(d * 0.4, 24, 120);
  return [a.x, a.y, a.x + a.nx * k, a.y + a.ny * k, b.x + b.nx * k, b.y + b.ny * k, b.x, b.y];
}

export function evalBezier(c: CubicBezier, t: number): readonly [number, number] {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return [
    u2 * u * c[0] + 3 * u2 * t * c[2] + 3 * u * t2 * c[4] + t2 * t * c[6],
    u2 * u * c[1] + 3 * u2 * t * c[3] + 3 * u * t2 * c[5] + t2 * t * c[7],
  ];
}

export function bezierMidpoint(c: CubicBezier): readonly [number, number] {
  return evalBezier(c, 0.5);
}

/**
 * Approximate arc length of a cubic Bezier via chord sampling (for draw-in dash animation).
 */
export function approximateBezierLength(c: CubicBezier, samples = 16): number {
  let len = 0;
  let [x0, y0] = evalBezier(c, 0);
  for (let i = 1; i <= samples; i += 1) {
    const [x1, y1] = evalBezier(c, i / samples);
    len += Math.hypot(x1 - x0, y1 - y0);
    x0 = x1;
    y0 = y1;
  }
  return len;
}

/**
 * Minimum Euclidean distance from screen point `(px, py)` to cubic Bezier curve `c`.
 */
export function distanceToBezier(px: number, py: number, c: CubicBezier, samples = 24): number {
  let best = Infinity;
  let [x0, y0] = evalBezier(c, 0);
  for (let i = 1; i <= samples; i += 1) {
    const [x1, y1] = evalBezier(c, i / samples);
    const vx = x1 - x0;
    const vy = y1 - y0;
    const len2 = vx * vx + vy * vy || 1;
    const t = clamp(((px - x0) * vx + (py - y0) * vy) / len2, 0, 1);
    const dist = Math.hypot(px - (x0 + vx * t), py - (y0 + vy * t));
    if (dist < best) {
      best = dist;
    }
    x0 = x1;
    y0 = y1;
  }
  return best;
}

function segmentsProperlyIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const abx = bx - ax;
  const aby = by - ay;
  const cdx = dx - cx;
  const cdy = dy - cy;
  const denom = abx * cdy - aby * cdx;
  if (Math.abs(denom) < 1e-6) {
    return false;
  }
  const acx = cx - ax;
  const acy = cy - ay;
  const t = (acx * cdy - acy * cdx) / denom;
  const u = (acx * aby - acy * abx) / denom;
  return t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98;
}

interface PolylineWithBounds {
  readonly points: readonly (readonly [number, number])[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function computePolylineBounds(points: readonly (readonly [number, number])[]): PolylineWithBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt[0] < minX) minX = pt[0];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[1] > maxY) maxY = pt[1];
  }
  return { points, minX, minY, maxX, maxY };
}

function samplePolyline(c: CubicBezier, segments = 10): PolylineWithBounds {
  const points: Array<readonly [number, number]> = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i <= segments; i += 1) {
    const pt = evalBezier(c, i / segments);
    points.push(pt);
    if (pt[0] < minX) minX = pt[0];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[1] > maxY) maxY = pt[1];
  }
  return { points, minX, minY, maxX, maxY };
}

function countPolylineCrossingsBounded(
  polyA: Readonly<PolylineWithBounds>,
  polyB: Readonly<PolylineWithBounds>,
): number {
  // Fast polyline-level AABB rejection before any segment math.
  if (
    polyA.maxX < polyB.minX ||
    polyB.maxX < polyA.minX ||
    polyA.maxY < polyB.minY ||
    polyB.maxY < polyA.minY
  ) {
    return 0;
  }

  let crossings = 0;
  const ptsA = polyA.points;
  const ptsB = polyB.points;
  for (let i = 0; i < ptsA.length - 1; i += 1) {
    const a0 = ptsA[i];
    const a1 = ptsA[i + 1];
    if (!a0 || !a1) continue;
    const aMinX = Math.min(a0[0], a1[0]);
    const aMaxX = Math.max(a0[0], a1[0]);
    const aMinY = Math.min(a0[1], a1[1]);
    const aMaxY = Math.max(a0[1], a1[1]);
    if (aMaxX < polyB.minX || polyB.maxX < aMinX || aMaxY < polyB.minY || polyB.maxY < aMinY) {
      continue;
    }
    for (let j = 0; j < ptsB.length - 1; j += 1) {
      const b0 = ptsB[j];
      const b1 = ptsB[j + 1];
      if (!b0 || !b1) continue;
      // Fast segment-level AABB rejection before cross-product intersection math.
      const bMinX = Math.min(b0[0], b1[0]);
      const bMaxX = Math.max(b0[0], b1[0]);
      if (aMaxX < bMinX || bMaxX < aMinX) continue;
      const bMinY = Math.min(b0[1], b1[1]);
      const bMaxY = Math.max(b0[1], b1[1]);
      if (aMaxY < bMinY || bMaxY < aMinY) continue;
      if (segmentsProperlyIntersect(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1], b1[0], b1[1])) {
        crossings += 1;
      }
    }
  }
  return crossings;
}

export function countPolylineCrossings(
  polyA: readonly (readonly [number, number])[],
  polyB: readonly (readonly [number, number])[],
): number {
  if (polyA.length < 2 || polyB.length < 2) {
    return 0;
  }
  return countPolylineCrossingsBounded(computePolylineBounds(polyA), computePolylineBounds(polyB));
}

function evaluateCandidateCost(
  a: AnchorPoint,
  b: AnchorPoint,
  curve: CubicBezier,
  others: readonly RectBox[],
  existingPolylines: readonly PolylineWithBounds[],
  isPrimaryPair: boolean,
): { cost: number; polyline: PolylineWithBounds } {
  let cost = Math.hypot(b.x - a.x, b.y - a.y);

  // Back-facing penalty (+500 each end)
  if (a.nx * (b.x - a.x) + a.ny * (b.y - a.y) < 0) {
    cost += 500;
  }
  if (b.nx * (a.x - b.x) + b.ny * (a.y - b.y) < 0) {
    cost += 500;
  }

  // Third-card crossing penalty (16 samples along curve, +1000 per hit)
  for (let i = 1; i < 16; i += 1) {
    const [x, y] = evalBezier(curve, i / 16);
    for (const o of others) {
      if (x > o.x - 4 && x < o.x + o.w + 4 && y > o.y - 4 && y < o.y + o.h + 4) {
        cost += 1000;
      }
    }
  }

  // Existing edge crossing penalty (+300 per crossing)
  const polyline = samplePolyline(curve, 10);
  if (existingPolylines.length > 0) {
    for (const otherPoly of existingPolylines) {
      const hits = countPolylineCrossingsBounded(polyline, otherPoly);
      if (hits > 0) {
        cost += hits * 300;
      }
    }
  }

  if (isPrimaryPair) {
    cost -= 1;
  }

  return { cost, polyline };
}

function quantizePx(value: number): number {
  return Math.round(value * 20);
}

function buildRoutingSignature(options: RouteBatchOptions): string {
  const {
    cardsById,
    baseCardsById,
    edges,
    draggingCardId = null,
    preserveSidesHysteresis = false,
    cornerMarginPx = 8,
    extraObstacles,
  } = options;

  let sig = `${draggingCardId ?? ""}|${preserveSidesHysteresis ? 1 : 0}|${quantizePx(cornerMarginPx)}|`;
  for (const r of cardsById.values()) {
    sig += `${r.id}:${quantizePx(r.x)},${quantizePx(r.y)},${quantizePx(r.w)},${quantizePx(r.h)},${quantizePx(r.r)};`;
  }
  if (baseCardsById) {
    sig += "#B|";
    for (const r of baseCardsById.values()) {
      sig += `${r.id}:${quantizePx(r.x)},${quantizePx(r.y)},${quantizePx(r.w)},${quantizePx(r.h)},${quantizePx(r.r)};`;
    }
  }
  if (extraObstacles && extraObstacles.length > 0) {
    sig += "#O|";
    for (const o of extraObstacles) {
      sig += `${o.id}:${quantizePx(o.x)},${quantizePx(o.y)},${quantizePx(o.w)},${quantizePx(o.h)};`;
    }
  }
  sig += "#E|";
  for (const e of edges) {
    sig += `${e.id}:${e.sourceId}->${e.targetId}:${e.sourceAnchorScreenY !== undefined ? quantizePx(e.sourceAnchorScreenY) : ""}:${e.anchorAtVerticalMidline ? 1 : 0};`;
  }
  return sig;
}

/**
 * Plans auto-side perpendicular Bezier curves for a batch of edges (longest first),
 * scoring by length, outward alignment, third-card avoidance, and edge crossing avoidance.
 *
 * Applies 20% hysteresis while dragging a card (or during zoom/drift when `preserveSidesHysteresis`
 * is enabled) and evaluates side selection against `baseCardsById` when supplied so endpoints
 * never oscillate between adjacent sides (Designer spec §4.4).
 */
export function routeEdgesBatch(options: RouteBatchOptions): RoutedEdge[] {
  const {
    cardsById,
    baseCardsById,
    edges,
    previousSides,
    draggingCardId = null,
    preserveSidesHysteresis = false,
    cache,
    cornerMarginPx = 8,
    extraObstacles,
  } = options;

  if (cache) {
    const signature = buildRoutingSignature(options);
    if (cache.signature === signature) {
      return cache.routed;
    }
    const computed = routeEdgesBatchUncached(
      cardsById,
      baseCardsById,
      edges,
      previousSides,
      draggingCardId,
      preserveSidesHysteresis,
      cornerMarginPx,
      extraObstacles,
    );
    cache.signature = signature;
    cache.routed = computed;
    cache.recomputeCount += 1;
    return computed;
  }

  return routeEdgesBatchUncached(
    cardsById,
    baseCardsById,
    edges,
    previousSides,
    draggingCardId,
    preserveSidesHysteresis,
    cornerMarginPx,
    extraObstacles,
  );
}

const ALL_CARD_SIDES: readonly CardSide[] = ["r", "l", "t", "b"];

function routeEdgesBatchUncached(
  cardsById: ReadonlyMap<string, RectBox>,
  baseCardsById: ReadonlyMap<string, RectBox> | undefined,
  edges: readonly RouteEdgeInput[],
  previousSides: ReadonlyMap<string, SidePair> | undefined,
  draggingCardId: string | null,
  preserveSidesHysteresis: boolean,
  cornerMarginPx: number,
  extraObstacles?: readonly RectBox[],
): RoutedEdge[] {
  const sideCardsMap = baseCardsById ?? cardsById;
  const allSideCards = Array.from(sideCardsMap.values());

  // Sort edges longest-to-shortest center distance for deterministic crossing avoidance
  const ordered = edges
    .map((edge, originalIndex) => {
      const raRender = cardsById.get(edge.sourceId);
      const rbRender = cardsById.get(edge.targetId);
      const raSide = sideCardsMap.get(edge.sourceId) ?? raRender;
      const rbSide = sideCardsMap.get(edge.targetId) ?? rbRender;
      if (!raRender || !rbRender || !raSide || !rbSide) {
        return null;
      }
      const ax = raSide.x + raSide.w / 2;
      const ay = raSide.y + raSide.h / 2;
      const bx = rbSide.x + rbSide.w / 2;
      const by = rbSide.y + rbSide.h / 2;
      return {
        edge,
        originalIndex,
        raRender,
        rbRender,
        raSide,
        rbSide,
        caSide: [ax, ay] as const,
        cbSide: [bx, by] as const,
        caRender: [raRender.x + raRender.w / 2, raRender.y + raRender.h / 2] as const,
        cbRender: [rbRender.x + rbRender.w / 2, rbRender.y + rbRender.h / 2] as const,
        centerDist: Math.hypot(bx - ax, by - ay),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.centerDist - a.centerDist);

  const plannedPolylines: PolylineWithBounds[] = [];
  const resultsByOriginalIndex = new Map<number, RoutedEdge>();

  for (const item of ordered) {
    const {
      edge,
      originalIndex,
      raRender,
      rbRender,
      raSide,
      rbSide,
      caSide,
      cbSide,
      caRender,
      cbRender,
    } = item;
    const sa = facingSides(cbSide[0] - caSide[0], cbSide[1] - caSide[1]);
    const sb = facingSides(caSide[0] - cbSide[0], caSide[1] - cbSide[1]);
    const hasExtraObstacles = extraObstacles !== undefined && extraObstacles.length > 0;
    const baseOthers = allSideCards.filter((c) => c.id !== raSide.id && c.id !== rbSide.id);
    const others = hasExtraObstacles ? [...baseOthers, ...extraObstacles] : baseOthers;
    // v0.8-M2 P1-7: Lock compact multi-branch tree edges to horizontal S-curve midline ports
    // (right -> left when child is in a right column, left -> right when in a left column),
    // even when |dy| > |dx| on tall multi-branch trees.
    let candidateSidesA: readonly CardSide[];
    let candidateSidesB: readonly CardSide[];
    if (edge.anchorAtVerticalMidline && rbSide.x >= raSide.x + raSide.w - 4) {
      candidateSidesA = ["r"];
      candidateSidesB = ["l"];
    } else if (edge.anchorAtVerticalMidline && raSide.x >= rbSide.x + rbSide.w - 4) {
      candidateSidesA = ["l"];
      candidateSidesB = ["r"];
    } else {
      candidateSidesA = hasExtraObstacles ? ALL_CARD_SIDES : sa;
      candidateSidesB = hasExtraObstacles ? ALL_CARD_SIDES : sb;
    }

    const buildCandidate = (s1: CardSide, s2: CardSide) => {
      const useSourceOverride =
        edge.sourceAnchorScreenY !== undefined && (s1 === "l" || s1 === "r");
      const centerH = Boolean(edge.anchorAtVerticalMidline);
      const a = sideAnchor(
        raSide,
        s1,
        cbSide[0],
        cbSide[1],
        cornerMarginPx,
        useSourceOverride ? edge.sourceAnchorScreenY : undefined,
        centerH,
      );
      const b = sideAnchor(rbSide, s2, caSide[0], caSide[1], cornerMarginPx, undefined, centerH);
      const isHorizontalTreeEdge =
        centerH && ((s1 === "r" && s2 === "l") || (s1 === "l" && s2 === "r"));
      const curve = buildPerpendicularBezier(a, b, isHorizontalTreeEdge);
      const { cost, polyline } = evaluateCandidateCost(
        a,
        b,
        curve,
        others,
        plannedPolylines,
        s1 === sa[0] && s2 === sb[0],
      );
      return {
        sides: [s1, s2] as SidePair,
        curve,
        cost,
        polyline,
        hasSourceAnchorDot: useSourceOverride,
      };
    };

    let best: ReturnType<typeof buildCandidate> | null = null;
    for (const s1 of candidateSidesA) {
      for (const s2 of candidateSidesB) {
        const candidate = buildCandidate(s1, s2);
        if (!best || candidate.cost < best.cost) {
          best = candidate;
        }
      }
    }

    if (!best) continue;

    // 20% hysteresis while dragging a card OR during camera zoom/drift
    let chosen = best;
    const prev = previousSides?.get(edge.id);
    const applyHysteresis =
      preserveSidesHysteresis ||
      (draggingCardId !== null &&
        (draggingCardId === edge.sourceId || draggingCardId === edge.targetId));
    if (
      prev &&
      applyHysteresis &&
      candidateSidesA.includes(prev[0]) &&
      candidateSidesB.includes(prev[1])
    ) {
      const prevCandidate = buildCandidate(prev[0], prev[1]);
      if (prevCandidate.cost <= best.cost * 1.2) {
        chosen = prevCandidate;
      }
    }

    plannedPolylines.push(chosen.polyline);

    // If baseCardsById differed from rendered cardsById (e.g., ±1.5px Atlas breathing drift),
    // re-anchor the chosen sides cleanly onto the rendered card rects without re-selecting sides.
    let finalCurve = chosen.curve;
    if (baseCardsById && (raRender !== raSide || rbRender !== rbSide)) {
      const useSourceOverride =
        edge.sourceAnchorScreenY !== undefined &&
        (chosen.sides[0] === "l" || chosen.sides[0] === "r");
      const centerH = Boolean(edge.anchorAtVerticalMidline);
      const aRender = sideAnchor(
        raRender,
        chosen.sides[0],
        cbRender[0],
        cbRender[1],
        cornerMarginPx,
        useSourceOverride ? edge.sourceAnchorScreenY : undefined,
        centerH,
      );
      const bRender = sideAnchor(
        rbRender,
        chosen.sides[1],
        caRender[0],
        caRender[1],
        cornerMarginPx,
        undefined,
        centerH,
      );
      const isHorizontalTreeEdge =
        centerH &&
        ((chosen.sides[0] === "r" && chosen.sides[1] === "l") ||
          (chosen.sides[0] === "l" && chosen.sides[1] === "r"));
      finalCurve = buildPerpendicularBezier(aRender, bRender, isHorizontalTreeEdge);
    }

    const mid = bezierMidpoint(finalCurve);
    resultsByOriginalIndex.set(originalIndex, {
      id: edge.id,
      sourceId: edge.sourceId,
      targetId: edge.targetId,
      sides: chosen.sides,
      curve: finalCurve,
      mid,
      start: [finalCurve[0], finalCurve[1]],
      end: [finalCurve[6], finalCurve[7]],
      hasSourceAnchorDot: chosen.hasSourceAnchorDot,
    });
  }

  // Return in original edge order so rendering layers stay stable
  const output: RoutedEdge[] = [];
  for (let i = 0; i < edges.length; i += 1) {
    const routed = resultsByOriginalIndex.get(i);
    if (routed) {
      output.push(routed);
    }
  }
  return output;
}
