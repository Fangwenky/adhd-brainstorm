import { describe, expect, it } from "vitest";
import {
  ATLAS_LOD_METRICS,
  clampWorkspaceSummary,
  computeAtlasCardMorph,
  computeAtlasLodVisual,
  computeAtlasTitleFontSize,
  computeVisibleDotLabelIds,
  curveIntersectsRect,
  routeAtlasEdgesWithObstacles,
  stepAtlasInteractionMode,
} from "./atlasLod.js";
import { createCamera } from "./camera.js";
import { EDGE_CONNECT_METRICS, ZoomToDiveController } from "./edgeConnect.js";
import type { RectBox } from "./edgeRouting.js";

describe("atlasLod: 3-zone continuous morph, hysteresis, title readability & dot-mode label avoidance", () => {
  it("computes continuous visual morph across 0.60..0.85: frame emerges first, then summary/meta fades in, with zero flicker", () => {
    const pureDot = computeAtlasLodVisual(0.5);
    expect(pureDot.isPureDot).toBe(true);
    expect(pureDot.isFullCard).toBe(false);
    expect(pureDot.frameProgress).toBe(0);
    expect(pureDot.infoProgress).toBe(0);
    expect(pureDot.inkFillOpacity).toBe(1);

    // First half of morph band (z = 0.68): frame grows while summary/meta stays hidden
    const earlyMorph = computeAtlasLodVisual(0.68);
    expect(earlyMorph.frameProgress).toBeGreaterThan(0.15);
    expect(earlyMorph.frameProgress).toBeLessThan(1);
    expect(earlyMorph.infoProgress).toBe(0);

    // Second half of morph band (z = 0.79): frame is full, summary/meta fades in smoothly
    const lateMorph = computeAtlasLodVisual(0.79);
    expect(lateMorph.frameProgress).toBe(1);
    expect(lateMorph.infoProgress).toBeGreaterThan(0.1);
    expect(lateMorph.infoProgress).toBeLessThan(1);

    const fullCard = computeAtlasLodVisual(0.85);
    expect(fullCard.isPureDot).toBe(false);
    expect(fullCard.isFullCard).toBe(true);
    expect(fullCard.frameProgress).toBe(1);
    expect(fullCard.infoProgress).toBe(1);
    expect(fullCard.inkFillOpacity).toBe(0);

    // Strictly monotonic across 0.50 -> 0.90 (smooth reversal, zero jumps)
    let prevT = -1;
    for (let z = 0.5; z <= 0.9; z += 0.02) {
      const v = computeAtlasLodVisual(z);
      expect(v.t).toBeGreaterThanOrEqual(prevT);
      prevT = v.t;
    }
  });

  it("enforces interactive mode hysteresis <= 0.64 (dot) and >= 0.72 (card) with zero oscillation between 0.65 and 0.71", () => {
    let mode = stepAtlasInteractionMode("card", 0.8);
    expect(mode).toBe("card");

    // Zooming down into hysteresis band stays in card mode until <= 0.64
    for (const z of [0.71, 0.68, 0.65]) {
      mode = stepAtlasInteractionMode(mode, z);
      expect(mode).toBe("card");
    }
    mode = stepAtlasInteractionMode(mode, 0.64);
    expect(mode).toBe("dot");

    // Zooming back up through hysteresis band stays in dot mode until >= 0.72
    for (const z of [0.65, 0.66, 0.7, 0.71]) {
      mode = stepAtlasInteractionMode(mode, z);
      expect(mode).toBe("dot");
    }
    mode = stepAtlasInteractionMode(mode, 0.72);
    expect(mode).toBe("card");
  });

  it("relaxes atlasMinZoom to 0.28 and guarantees >= 13px on-screen title font size at every zoom down to 0.28", () => {
    expect(EDGE_CONNECT_METRICS.atlasMinZoom).toBe(0.28);
    expect(ATLAS_LOD_METRICS.minZoom).toBe(0.28);

    for (const zoom of [0.28, 0.35, 0.45, 0.6, 0.72, 0.85, 1.0, 1.4, 1.8]) {
      const worldFontPx = computeAtlasTitleFontSize(zoom);
      const screenFontPx = worldFontPx * zoom;
      expect(screenFontPx).toBeGreaterThanOrEqual(13 - 1e-9);
    }

    // At zoom = 0.28: 13 / 0.28 = 46.428...
    expect(computeAtlasTitleFontSize(0.28)).toBeCloseTo(13 / 0.28, 5);
    expect(computeAtlasTitleFontSize(1.0)).toBe(16);
    // Under xlarge font scale (1.22), base world title size is 16 * 1.22 = 19.52 (no shrink jump at 0.85 zoom)
    expect(computeAtlasTitleFontSize(1.0, "xlarge")).toBeCloseTo(16 * 1.22, 5);
    expect(computeAtlasTitleFontSize(0.85, "xlarge")).toBeCloseTo(16 * 1.22, 5);
    expect(computeAtlasLodVisual(0.85, "xlarge").titleFontSizeWorldPx).toBeCloseTo(16 * 1.22, 5);
  });

  it("routes dot-mode edges around ALL workspace title label bounding boxes (including source & target own titles)", () => {
    const cam = createCamera(640, 400, 0.45);
    // Node B sits directly to the right of Node A, RIGHT behind Node A's title text!
    // Without label obstacles, the edge would exit A's right side and strike straight through A's title.
    const cards = [
      {
        id: "ws-a",
        title: "注意力与 ADHD 深度笔记",
        worldX: -360,
        worldY: 0,
        baseWidth: 200,
        baseHeight: 112,
      },
      {
        id: "ws-b",
        title: "2027 Q1 规划路线图",
        worldX: 160,
        worldY: 0,
        baseWidth: 200,
        baseHeight: 112,
      },
      {
        id: "ws-c",
        title: "中间阻挡主题名称",
        worldX: -120,
        worldY: -12,
        baseWidth: 180,
        baseHeight: 66,
      },
    ];

    const { routed, labelObstacles } = routeAtlasEdgesWithObstacles({
      cards,
      edges: [{ id: "link-a-b", sourceId: "ws-a", targetId: "ws-b" }],
      camera: cam,
      interactionMode: "dot",
    });

    expect(routed).toHaveLength(1);
    expect(labelObstacles).toHaveLength(3);
    const edge = routed[0];
    expect(edge).toBeDefined();
    if (!edge) return;

    // The routed edge MUST NOT exit through A's right-side title text and MUST NOT cross any title box!
    expect(edge.sides[0]).not.toBe("r");
    for (const labelBox of labelObstacles) {
      expect(
        curveIntersectsRect(edge.curve, labelBox),
        `Dot-mode edge intersected title label ${labelBox.id}`,
      ).toBe(false);
    }
  });

  it("integrates relaxed 0.28 minZoom cleanly with existing 1.8..2.4 Zoom-to-Dive and <= 1.4 return cap", () => {
    const ctrl = new ZoomToDiveController();
    const cam = createCamera(640, 400, 0.4);
    const card: RectBox = { id: "ws-0", x: 520, y: 340, w: 180, h: 66, r: 10 };

    // Zooming out clamps cleanly at 0.28 (not 0.5!)
    ctrl.applyPinchZoom(cam, 640, 400, 0.5, [card], 1000);
    expect(cam.zoom).toBeCloseTo(0.28, 5);

    // Zooming back up into 1.8..2.4 over a card still enters stretch zone & commits at 2.4
    cam.zoom = 1.75;
    const stretch = ctrl.applyPinchZoom(cam, 600, 370, 1.2, [card], 2000);
    expect(stretch.targetCardId).toBe("ws-0");
    expect(stretch.committedCardId).toBeNull();
    expect(stretch.stretchQ).toBeGreaterThan(0.3);

    const commit = ctrl.applyPinchZoom(cam, 600, 370, 1.25, [card], 2020);
    expect(commit.committedCardId).toBe("ws-0");

    ctrl.applyReturnCameraCap(cam, card);
    expect(cam.zoom).toBeLessThanOrEqual(EDGE_CONNECT_METRICS.diveReturnCap);
  });

  it("clamps Workspace.summary cleanly to 120 chars without splitting UTF-16 surrogates", () => {
    const longText = "中".repeat(140);
    expect(clampWorkspaceSummary(longText)).toHaveLength(120);

    const withEmoji = `${"a".repeat(119)}🚀tail`;
    const clamped = clampWorkspaceSummary(withEmoji);
    expect(clamped.length).toBeLessThanOrEqual(120);
    expect(clamped).toBe("a".repeat(119));

    const morph = computeAtlasCardMorph({
      id: "ws-1",
      title: "测试",
      worldX: 0,
      worldY: 0,
      baseWidth: 180,
      baseHeight: 112,
      camera: createCamera(0, 0, 0.4),
    });
    expect(morph.hitRect.w).toBeCloseTo(8, 2);
  });

  it("[PR13 R2 P1-1] strictly obeys hysteresis across (0.64, 0.72) including z = 0.67 (frameProgress < 0.5) & z = 0.684 for avoidLabels without breaking card mode", () => {
    // At z = 0.67 (inside hysteresis band (0.64, 0.72)), visual.frameProgress is strictly < 0.5,
    // yet hysteresis from card mode MUST remain "card" (avoidLabels === false)
    const visual67 = computeAtlasLodVisual(0.67);
    expect(visual67.frameProgress).toBeLessThan(0.5);
    expect(stepAtlasInteractionMode("card", 0.67)).toBe("card");
    expect(stepAtlasInteractionMode("dot", 0.67)).toBe("dot");
    expect(stepAtlasInteractionMode("card", 0.684)).toBe("card");
    expect(stepAtlasInteractionMode("dot", 0.684)).toBe("dot");

    const cards = [
      {
        id: "ws-a",
        title: "卡片模式测试 A",
        worldX: -200,
        worldY: 0,
        baseWidth: 200,
        baseHeight: 112,
      },
      {
        id: "ws-b",
        title: "卡片模式测试 B",
        worldX: 140,
        worldY: 0,
        baseWidth: 200,
        baseHeight: 112,
      },
    ];

    for (const z of [0.67, 0.684]) {
      const cam = createCamera(640, 400, z);
      const fromCard = routeAtlasEdgesWithObstacles({
        cards,
        edges: [{ id: "e1", sourceId: "ws-a", targetId: "ws-b" }],
        camera: cam,
        interactionMode: "card",
      });
      expect(fromCard.labelObstacles).toHaveLength(0);

      const fromDot = routeAtlasEdgesWithObstacles({
        cards,
        edges: [{ id: "e1", sourceId: "ws-a", targetId: "ws-b" }],
        camera: cam,
        interactionMode: "dot",
      });
      expect(fromDot.labelObstacles).toHaveLength(2);
    }
  });

  it("[PR13 R2 P2-1] greedily hides overlapping dot-mode labels ordered by updatedAt DESC and reveals hovered dot", () => {
    const candidates = [
      { id: "ws-old", updatedAt: 1000, rect: { id: "l1", x: 10, y: 10, w: 120, h: 20, r: 2 } },
      { id: "ws-new", updatedAt: 5000, rect: { id: "l2", x: 20, y: 12, w: 120, h: 20, r: 2 } },
      { id: "ws-far", updatedAt: 2000, rect: { id: "l3", x: 300, y: 200, w: 100, h: 20, r: 2 } },
    ];

    const visibleNoHover = computeVisibleDotLabelIds(candidates, null);
    expect(visibleNoHover.has("ws-new")).toBe(true);
    expect(visibleNoHover.has("ws-far")).toBe(true);
    expect(visibleNoHover.has("ws-old")).toBe(false);

    // Hovering the crowded older dot temporarily reveals its label
    const visibleWithHover = computeVisibleDotLabelIds(candidates, "ws-old");
    expect(visibleWithHover.has("ws-old")).toBe(true);
    expect(visibleWithHover.has("ws-new")).toBe(true);
  });
});
