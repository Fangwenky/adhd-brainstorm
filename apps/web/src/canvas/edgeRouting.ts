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

export interface RouteBatchOptions {
  readonly cardsById: ReadonlyMap<string, RectBox>;
  readonly edges: readonly RouteEdgeInput[];
  /** Previously chosen sides per edge id (mutated in-place or read for drag hysteresis). */
  readonly previousSides?: ReadonlyMap<string, SidePair>;
  /** Card id currently being dragged (enables 20% hysteresis to prevent side jitter). */
  readonly draggingCardId?: string | null;
  /** Zoom-invariant corner clearance margin in pixels added to card border radius (default 8). */
  readonly cornerMarginPx?: number;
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
): AnchorPoint {
  const m = rect.r + marginPx;
  if (side === "l" || side === "r") {
    const x = side === "l" ? rect.x : rect.x + rect.w;
    const nx = side === "l" ? -1 : 1;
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
 * Control handle distance `k = clamp(0.4 * dist, 24, 120)`.
 */
export function buildPerpendicularBezier(
  a: Readonly<AnchorPoint>,
  b: Readonly<AnchorPoint>,
): CubicBezier {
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

function samplePolyline(c: CubicBezier, segments = 10): Array<readonly [number, number]> {
  const pts: Array<readonly [number, number]> = [];
  for (let i = 0; i <= segments; i += 1) {
    pts.push(evalBezier(c, i / segments));
  }
  return pts;
}

function countPolylineCrossings(
  polyA: readonly (readonly [number, number])[],
  polyB: readonly (readonly [number, number])[],
): number {
  let crossings = 0;
  for (let i = 0; i < polyA.length - 1; i += 1) {
    const a0 = polyA[i];
    const a1 = polyA[i + 1];
    if (!a0 || !a1) continue;
    for (let j = 0; j < polyB.length - 1; j += 1) {
      const b0 = polyB[j];
      const b1 = polyB[j + 1];
      if (!b0 || !b1) continue;
      if (segmentsProperlyIntersect(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1], b1[0], b1[1])) {
        crossings += 1;
      }
    }
  }
  return crossings;
}

function evaluateCandidateCost(
  a: AnchorPoint,
  b: AnchorPoint,
  curve: CubicBezier,
  others: readonly RectBox[],
  existingPolylines: readonly (readonly (readonly [number, number])[])[],
  isPrimaryPair: boolean,
): { cost: number; polyline: Array<readonly [number, number]> } {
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
      const hits = countPolylineCrossings(polyline, otherPoly);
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

/**
 * Plans auto-side perpendicular Bezier curves for a batch of edges (longest first),
 * scoring by length, outward alignment, third-card avoidance, and edge crossing avoidance.
 *
 * Applies 20% hysteresis while dragging a card so endpoints do not oscillate rapidly
 * between adjacent sides (Designer spec §4.4).
 */
export function routeEdgesBatch(options: RouteBatchOptions): RoutedEdge[] {
  const { cardsById, edges, previousSides, draggingCardId = null, cornerMarginPx = 8 } = options;

  const allCards = Array.from(cardsById.values());

  // Sort edges longest-to-shortest center distance for deterministic crossing avoidance
  const ordered = edges
    .map((edge, originalIndex) => {
      const ra = cardsById.get(edge.sourceId);
      const rb = cardsById.get(edge.targetId);
      if (!ra || !rb) {
        return null;
      }
      const ax = ra.x + ra.w / 2;
      const ay = ra.y + ra.h / 2;
      const bx = rb.x + rb.w / 2;
      const by = rb.y + rb.h / 2;
      return {
        edge,
        originalIndex,
        ra,
        rb,
        ca: [ax, ay] as const,
        cb: [bx, by] as const,
        centerDist: Math.hypot(bx - ax, by - ay),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.centerDist - a.centerDist);

  const plannedPolylines: Array<Array<readonly [number, number]>> = [];
  const resultsByOriginalIndex = new Map<number, RoutedEdge>();

  for (const item of ordered) {
    const { edge, originalIndex, ra, rb, ca, cb } = item;
    const sa = facingSides(cb[0] - ca[0], cb[1] - ca[1]);
    const sb = facingSides(ca[0] - cb[0], ca[1] - cb[1]);
    const others = allCards.filter((c) => c.id !== ra.id && c.id !== rb.id);

    const buildCandidate = (s1: CardSide, s2: CardSide) => {
      const useSourceOverride =
        edge.sourceAnchorScreenY !== undefined && (s1 === "l" || s1 === "r");
      const a = sideAnchor(
        ra,
        s1,
        cb[0],
        cb[1],
        cornerMarginPx,
        useSourceOverride ? edge.sourceAnchorScreenY : undefined,
      );
      const b = sideAnchor(rb, s2, ca[0], ca[1], cornerMarginPx);
      const curve = buildPerpendicularBezier(a, b);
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
    for (const s1 of sa) {
      for (const s2 of sb) {
        const candidate = buildCandidate(s1, s2);
        if (!best || candidate.cost < best.cost) {
          best = candidate;
        }
      }
    }

    if (!best) continue;

    // Drag hysteresis: keep previous sides while a card is dragged unless prevCost > 1.2 * bestCost
    let chosen = best;
    const prev = previousSides?.get(edge.id);
    if (
      prev &&
      draggingCardId !== null &&
      (draggingCardId === edge.sourceId || draggingCardId === edge.targetId)
    ) {
      const prevCandidate = buildCandidate(prev[0], prev[1]);
      if (prevCandidate.cost <= best.cost * 1.2) {
        chosen = prevCandidate;
      }
    }

    plannedPolylines.push(chosen.polyline);
    const mid = bezierMidpoint(chosen.curve);
    resultsByOriginalIndex.set(originalIndex, {
      id: edge.id,
      sourceId: edge.sourceId,
      targetId: edge.targetId,
      sides: chosen.sides,
      curve: chosen.curve,
      mid,
      start: [chosen.curve[0], chosen.curve[1]],
      end: [chosen.curve[6], chosen.curve[7]],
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
