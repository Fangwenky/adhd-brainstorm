import { describe, expect, it } from "vitest";
import {
  bezierMidpoint,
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
});
