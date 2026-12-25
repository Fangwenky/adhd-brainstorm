import { describe, expect, it } from "vitest";
import {
  bezierMidpoint,
  countPolylineCrossings,
  createEdgeRoutingCache,
  distanceToBezier,
  evalBezier,
  nearestBorderPoint,
  type RectBox,
  routeEdgesBatch,
  type SidePair,
} from "./edgeRouting.js";

describe("edgeRouting: auto-side selection, third-card/edge avoidance, and drag hysteresis", () => {
  it("computes exact signed distance (sdRoundBox) and outward normals on edges and rounded corners", () => {
    const rect: RectBox = { id: "A", x: 100, y: 200, w: 200, h: 100, r: 10 };

    // 8px outside left border
    const outLeft = nearestBorderPoint(rect, 92, 250);
    expect(outLeft.sd).toBeCloseTo(8, 5);
    expect(outLeft.x).toBeCloseTo(100, 5);
    expect(outLeft.y).toBeCloseTo(250, 5);
    expect(outLeft.nx).toBeCloseTo(-1, 5);
    expect(outLeft.ny).toBeCloseTo(0, 5);

    // 4px inside top border
    const inTop = nearestBorderPoint(rect, 200, 204);
    expect(inTop.sd).toBeCloseTo(-4, 5);
    expect(inTop.x).toBeCloseTo(200, 5);
    expect(inTop.y).toBeCloseTo(200, 5);
    expect(inTop.nx).toBeCloseTo(0, 5);
    expect(inTop.ny).toBeCloseTo(-1, 5);

    // Exactly on rounded corner arc (top-left corner center is (110, 210), radius 10)
    const diag = 10 / Math.SQRT2;
    const onCorner = nearestBorderPoint(rect, 110 - diag, 210 - diag);
    expect(onCorner.sd).toBeCloseTo(0, 4);
    expect(onCorner.nx).toBeCloseTo(-1 / Math.SQRT2, 4);
    expect(onCorner.ny).toBeCloseTo(-1 / Math.SQRT2, 4);
  });

  it("picks facing right->left sides for horizontally aligned cards with perpendicular tangents", () => {
    const cards = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 100, w: 200, h: 120, r: 12 }],
      ["B", { id: "B", x: 360, y: 120, w: 200, h: 120, r: 12 }],
    ]);

    const [routed] = routeEdgesBatch({
      cardsById: cards,
      edges: [{ id: "e1", sourceId: "A", targetId: "B" }],
    });

    expect(routed).toBeDefined();
    expect(routed?.sides).toEqual(["r", "l"]);
    // Curve exits A perpendicularly to the right (c1x > x0, c1y === y0)
    expect(routed?.curve[0]).toBe(200);
    expect(routed?.curve[2]).toBeGreaterThan(200);
    expect(routed?.curve[3]).toBeCloseTo(routed?.curve[1] ?? 0, 5);
    // Curve enters B perpendicularly from the left (c2x < x1, c2y === y1)
    expect(routed?.curve[6]).toBe(360);
    expect(routed?.curve[4]).toBeLessThan(360);
    expect(routed?.curve[5]).toBeCloseTo(routed?.curve[7] ?? 0, 5);
  });

  it("routes around an obstructing third card by switching to non-crossing sides", () => {
    const cards = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 100, w: 180, h: 80, r: 10 }],
      ["B", { id: "B", x: 520, y: 140, w: 180, h: 80, r: 10 }],
      // Obstacle sitting squarely between A's right side and B's left side
      ["C", { id: "C", x: 250, y: 80, w: 200, h: 160, r: 10 }],
    ]);

    const [routed] = routeEdgesBatch({
      cardsById: cards,
      edges: [{ id: "e-avoid", sourceId: "A", targetId: "B" }],
    });

    expect(routed).toBeDefined();
    // Must not take the blocked straight ["r", "l"] route through card C
    expect(routed?.sides).not.toEqual(["r", "l"]);
  });

  it("anchors AI branch curves to sourceAnchorScreenY on left/right sides and flags source anchor dot", () => {
    const cards = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 0, w: 300, h: 240, r: 12 }],
      ["B", { id: "B", x: 420, y: 0, w: 300, h: 200, r: 12 }],
    ]);

    const [routed] = routeEdgesBatch({
      cardsById: cards,
      edges: [{ id: "e-src", sourceId: "A", targetId: "B", sourceAnchorScreenY: 165 }],
    });

    expect(routed?.sides).toEqual(["r", "l"]);
    expect(routed?.curve[1]).toBeCloseTo(165, 5);
    expect(routed?.hasSourceAnchorDot).toBe(true);
  });

  it("applies 20% hysteresis while dragging a card so anchor sides do not oscillate near the 45° diagonal", () => {
    const prevSides = new Map<string, SidePair>([["e1", ["r", "l"]]]);
    // Slightly more vertical than horizontal (dx=240, dy=260), so without hysteresis it would flip to ["b", "t"]
    const cards = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 0, w: 180, h: 120, r: 10 }],
      ["B", { id: "B", x: 240, y: 260, w: 180, h: 120, r: 10 }],
    ]);

    const [whileDragging] = routeEdgesBatch({
      cardsById: cards,
      edges: [{ id: "e1", sourceId: "A", targetId: "B" }],
      previousSides: prevSides,
      draggingCardId: "B",
    });
    expect(whileDragging?.sides).toEqual(["r", "l"]);

    // Once dragging stops, optimal sides are selected cleanly
    const [afterDrop] = routeEdgesBatch({
      cardsById: cards,
      edges: [{ id: "e1", sourceId: "A", targetId: "B" }],
      previousSides: prevSides,
      draggingCardId: null,
    });
    expect(afterDrop?.sides).toEqual(["b", "t"]);
  });

  it("evaluates exact midpoint and curve distance accurately", () => {
    const cards = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 0, w: 100, h: 64, r: 10 }],
      ["B", { id: "B", x: 300, y: 0, w: 100, h: 64, r: 10 }],
    ]);
    const [routed] = routeEdgesBatch({
      cardsById: cards,
      edges: [{ id: "e1", sourceId: "A", targetId: "B" }],
    });
    expect(routed).toBeDefined();
    if (!routed) return;
    const mid = bezierMidpoint(routed.curve);
    expect(mid[0]).toBeCloseTo(200, 3);
    expect(mid[1]).toBeCloseTo(32, 3);
    expect(distanceToBezier(200, 32, routed.curve)).toBeLessThan(0.5);
    expect(distanceToBezier(200, 38, routed.curve)).toBeCloseTo(6, 1);
    expect(evalBezier(routed.curve, 0)).toEqual([100, 32]);
    expect(evalBezier(routed.curve, 1)).toEqual([300, 32]);
  });

  it("[PR10 R2 P1-5] skips routing recomputation on static-frame cache hit, preserves sides under ±1.5px drift & zoom hysteresis, and computes exact AABB-filtered crossings", () => {
    // 1. Static-frame cache performs 0 recomputation when rects & edge set are unchanged
    const cache = createEdgeRoutingCache();
    const cards = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 0, w: 180, h: 120, r: 10 }],
      ["B", { id: "B", x: 300, y: 40, w: 180, h: 120, r: 10 }],
    ]);
    const edges = [{ id: "e1", sourceId: "A", targetId: "B" }] as const;

    const first = routeEdgesBatch({ cardsById: cards, edges, cache });
    const second = routeEdgesBatch({ cardsById: cards, edges, cache });
    const third = routeEdgesBatch({ cardsById: cards, edges, cache });
    expect(cache.recomputeCount).toBe(1);
    expect(second).toBe(first);
    expect(third).toBe(first);

    // Moving a card invalidates cache and recomputes once
    const movedCards = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 0, w: 180, h: 120, r: 10 }],
      ["B", { id: "B", x: 340, y: 60, w: 180, h: 120, r: 10 }],
    ]);
    const fourth = routeEdgesBatch({ cardsById: movedCards, edges, cache });
    expect(cache.recomputeCount).toBe(2);
    expect(fourth).not.toBe(first);

    // 2. Breathing drift ±1.5px evaluated against baseCardsById NEVER flips side pairs near the 45° diagonal
    const baseDiagonal = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 0, w: 180, h: 120, r: 10 }],
      ["B", { id: "B", x: 240, y: 239.5, w: 180, h: 120, r: 10 }],
    ]);
    const [baseRouted] = routeEdgesBatch({ cardsById: baseDiagonal, edges });
    expect(baseRouted).toBeDefined();
    const initialSides = baseRouted?.sides;
    for (const drift of [-1.5, -0.75, 0, 0.75, 1.5]) {
      const drifted = new Map<string, RectBox>([
        ["A", { id: "A", x: 0, y: -drift, w: 180, h: 120, r: 10 }],
        ["B", { id: "B", x: 240, y: 239.5 + drift, w: 180, h: 120, r: 10 }],
      ]);
      const [routed] = routeEdgesBatch({
        cardsById: drifted,
        baseCardsById: baseDiagonal,
        edges,
      });
      expect(routed?.sides).toEqual(initialSides);
    }

    // 3. Camera zoom hysteresis retains previous side pairs near the 45° boundary
    const prevSides = new Map<string, SidePair>([["e1", ["r", "l"]]]);
    const zoomBoundaryCards = new Map<string, RectBox>([
      ["A", { id: "A", x: 0, y: 0, w: 180, h: 120, r: 10 }],
      ["B", { id: "B", x: 240, y: 260, w: 180, h: 120, r: 10 }],
    ]);
    const [zoomHeld] = routeEdgesBatch({
      cardsById: zoomBoundaryCards,
      edges,
      previousSides: prevSides,
      preserveSidesHysteresis: true,
    });
    expect(zoomHeld?.sides).toEqual(["r", "l"]);

    // 4. AABB pre-filtered countPolylineCrossings matches exact crossing counts
    const disjointA = [
      [0, 0],
      [100, 0],
    ] as const;
    const disjointB = [
      [200, 200],
      [300, 300],
    ] as const;
    expect(countPolylineCrossings(disjointA, disjointB)).toBe(0);

    const crossA = [
      [0, 0],
      [100, 100],
    ] as const;
    const crossB = [
      [0, 100],
      [100, 0],
    ] as const;
    expect(countPolylineCrossings(crossA, crossB)).toBe(1);

    const waveA = [
      [0, 50],
      [50, 0],
      [100, 100],
      [150, 0],
    ] as const;
    const horizB = [
      [0, 50],
      [150, 50],
    ] as const;
    expect(countPolylineCrossings(waveA, horizB)).toBe(2);
  });

  it("[v0.8-M2 R2 P1-7] locks horizontal S-curve midline ports (r->l and l->r) for anchorAtVerticalMidline even when |dy| > |dx|", () => {
    // Tall multi-branch tree: child is in right column (dx=240) but far vertically (|dy|=420 > |dx|)
    const rightColCards = new Map<string, RectBox>([
      ["root", { id: "root", x: 0, y: 200, w: 180, h: 40, r: 10 }],
      ["child-top", { id: "child-top", x: 240, y: -220, w: 180, h: 36, r: 8 }],
      ["child-bot", { id: "child-bot", x: 240, y: 620, w: 180, h: 36, r: 8 }],
    ]);

    const routedRight = routeEdgesBatch({
      cardsById: rightColCards,
      edges: [
        { id: "e-top", sourceId: "root", targetId: "child-top", anchorAtVerticalMidline: true },
        { id: "e-bot", sourceId: "root", targetId: "child-bot", anchorAtVerticalMidline: true },
      ],
    });
    expect(routedRight[0]?.sides).toEqual(["r", "l"]);
    expect(routedRight[0]?.start).toEqual([180, 220]);
    expect(routedRight[0]?.end).toEqual([240, -202]);
    expect(routedRight[1]?.sides).toEqual(["r", "l"]);
    expect(routedRight[1]?.start).toEqual([180, 220]);
    expect(routedRight[1]?.end).toEqual([240, 638]);

    // Reverse: child is in a left column with |dy| > |dx| -> locked to ["l", "r"] midline
    const leftColCards = new Map<string, RectBox>([
      ["root", { id: "root", x: 300, y: 200, w: 180, h: 40, r: 10 }],
      ["child-left", { id: "child-left", x: 0, y: 620, w: 180, h: 36, r: 8 }],
    ]);
    const [routedLeft] = routeEdgesBatch({
      cardsById: leftColCards,
      edges: [
        { id: "e-left", sourceId: "root", targetId: "child-left", anchorAtVerticalMidline: true },
      ],
      previousSides: new Map<string, SidePair>([["e-left", ["b", "t"]]]),
      preserveSidesHysteresis: true,
    });
    expect(routedLeft?.sides).toEqual(["l", "r"]);
    expect(routedLeft?.start).toEqual([300, 220]);
    expect(routedLeft?.end).toEqual([180, 638]);
  });

  it("[v1.1 Lane 3] prevents horizontal S-curve control-handle overshoot and card piercing on compact 48px columns with huge vertical drops (both r->l and l->r)", () => {
    // Compact 48px column gap with huge 520px vertical drop on BOTH right and left subtrees
    const cards = new Map<string, RectBox>([
      ["root", { id: "root", x: 0, y: 200, w: 180, h: 40, r: 10 }],
      ["right-far", { id: "right-far", x: 228, y: 720, w: 180, h: 36, r: 8 }],
      ["left-far-top", { id: "left-far-top", x: -228, y: -320, w: 180, h: 36, r: 8 }],
      ["left-far-bot", { id: "left-far-bot", x: -228, y: 720, w: 180, h: 36, r: 8 }],
    ]);

    const routed = routeEdgesBatch({
      cardsById: cards,
      edges: [
        { id: "e-r", sourceId: "root", targetId: "right-far", anchorAtVerticalMidline: true },
        { id: "e-lt", sourceId: "root", targetId: "left-far-top", anchorAtVerticalMidline: true },
        { id: "e-lb", sourceId: "root", targetId: "left-far-bot", anchorAtVerticalMidline: true },
      ],
    });

    const rightEdge = routed[0];
    const leftTopEdge = routed[1];
    const leftBotEdge = routed[2];
    expect(rightEdge?.sides).toEqual(["r", "l"]);
    expect(leftTopEdge?.sides).toEqual(["l", "r"]);
    expect(leftBotEdge?.sides).toEqual(["l", "r"]);

    // Verify exact vertical midline anchoring on left-growing edges
    expect(leftTopEdge?.start).toEqual([0, 220]);
    expect(leftTopEdge?.end).toEqual([-48, -302]);
    expect(leftBotEdge?.start).toEqual([0, 220]);
    expect(leftBotEdge?.end).toEqual([-48, 738]);

    // Verify ZERO horizontal overshoot along the entire Bezier curve for all 3 edges
    for (const edge of [rightEdge, leftTopEdge, leftBotEdge]) {
      expect(edge).toBeDefined();
      if (!edge) continue;
      const minX = Math.min(edge.start[0], edge.end[0]);
      const maxX = Math.max(edge.start[0], edge.end[0]);
      // Control points must never cross past the opposite endpoint
      expect(edge.curve[2]).toBeGreaterThanOrEqual(minX);
      expect(edge.curve[2]).toBeLessThanOrEqual(maxX);
      expect(edge.curve[4]).toBeGreaterThanOrEqual(minX);
      expect(edge.curve[4]).toBeLessThanOrEqual(maxX);
      // Sample 32 points along curve: strictly bounded inside [minX, maxX] -> 0 card piercing!
      for (let i = 0; i <= 32; i += 1) {
        const [x] = evalBezier(edge.curve, i / 32);
        expect(x).toBeGreaterThanOrEqual(minX - 1e-6);
        expect(x).toBeLessThanOrEqual(maxX + 1e-6);
      }
    }

    // Low-zoom narrow horizontal gap (16px screen dx, 240px dy) also stays strictly overshoot-free
    const zoomedOutCards = new Map<string, RectBox>([
      ["p", { id: "p", x: 100, y: 100, w: 60, h: 14, r: 3 }],
      ["c", { id: "c", x: 24, y: 340, w: 60, h: 12, r: 3 }],
    ]);
    const [zoomedEdge] = routeEdgesBatch({
      cardsById: zoomedOutCards,
      edges: [{ id: "e-z", sourceId: "p", targetId: "c", anchorAtVerticalMidline: true }],
    });
    expect(zoomedEdge?.sides).toEqual(["l", "r"]);
    if (zoomedEdge) {
      for (let i = 0; i <= 24; i += 1) {
        const [x] = evalBezier(zoomedEdge.curve, i / 24);
        expect(x).toBeGreaterThanOrEqual(84 - 1e-6);
        expect(x).toBeLessThanOrEqual(100 + 1e-6);
      }
    }
  });
});
