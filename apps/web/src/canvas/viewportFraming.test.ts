import {
  type CanvasNode,
  createCanvasEdge,
  createNoteNode,
  type NodeSizeInput,
} from "@adhd-brainstorm/shared";
import { describe, expect, it } from "vitest";
import {
  computeBalancedTreeCamera,
  computeSafeViewportRect,
  computeSmartViewportFrame,
  DEFAULT_BALANCED_TREE_MIN_ZOOM,
} from "./viewportFraming.js";

function makeNode(
  id: string,
  x: number,
  y: number,
  overrides: Partial<Parameters<typeof createNoteNode>[0]> = {},
): CanvasNode {
  return createNoteNode({
    id,
    workspaceId: "ws-frame",
    title: id,
    x,
    y,
    width: 220,
    height: 40,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  });
}

describe("viewportFraming — computeBalancedTreeCamera & computeSmartViewportFrame", () => {
  it("frames a symmetric bilateral tree centered in full desktop viewport without sidebars", () => {
    const root = makeNode("root", 0, 0, { isRoot: true });
    const left = makeNode("left", -228, -60, { parentId: "root" });
    const right = makeNode("right", 248, 60, { parentId: "root" });
    const nodeSizes = new Map<string, NodeSizeInput>([
      ["root", { width: 200, height: 40 }],
      ["left", { width: 180, height: 36 }],
      ["right", { width: 180, height: 36 }],
    ]);

    const cam = computeBalancedTreeCamera({
      nodes: [root, left, right],
      nodeSizes,
      viewportWidth: 1440,
      viewportHeight: 900,
      leftSidebarWidth: 0,
      rightPanelWidth: 0,
    });

    expect(cam.fitsAll).toBe(true);
    expect(cam.centeredOnRoot).toBe(false);
    expect(cam.zoom).toBe(1.0);
    // Bounding box: x in [-228, 428] -> center 100; y in [-60, 96] -> center 18
    // Screen center: (720, 450)
    expect(cam.tx).toBeCloseTo(720 - 100 * cam.zoom, 4);
    expect(cam.ty).toBeCloseTo(450 - 18 * cam.zoom, 4);

    // Every visible node corner lands inside safeRect
    const screenMinX = -228 * cam.zoom + cam.tx;
    const screenMaxX = 428 * cam.zoom + cam.tx;
    expect(screenMinX).toBeGreaterThanOrEqual(cam.safeRect.left);
    expect(screenMaxX).toBeLessThanOrEqual(cam.safeRect.right);
  });

  it("shifts camera center accurately to avoid a 374px right chat panel and optional pinned left sidebar", () => {
    const root = makeNode("root", 0, 0, { isRoot: true });
    const left = makeNode("left", -450, -120, { parentId: "root" });
    const right = makeNode("right", 450, 120, { parentId: "root" });
    const nodeSizes = new Map<string, NodeSizeInput>([
      ["root", { width: 200, height: 40 }],
      ["left", { width: 180, height: 36 }],
      ["right", { width: 180, height: 36 }],
    ]);
    // bboxW = 630 - (-450) = 1080px

    const camRightPanel = computeBalancedTreeCamera({
      nodes: [root, left, right],
      nodeSizes,
      viewportWidth: 1440,
      viewportHeight: 900,
      leftSidebarWidth: 0,
      rightPanelWidth: 374,
      padding: 48,
    });

    // Safe area: left=48, right=1440-374-48=1018 -> width=970, centerX=533
    expect(camRightPanel.safeRect.left).toBe(48);
    expect(camRightPanel.safeRect.right).toBe(1018);
    expect(camRightPanel.safeRect.centerX).toBe(533);
    expect(camRightPanel.fitsAll).toBe(true);
    expect(camRightPanel.zoom).toBeCloseTo(970 / 1080, 4);
    expect(camRightPanel.zoom).toBeGreaterThanOrEqual(DEFAULT_BALANCED_TREE_MIN_ZOOM);
    expect(camRightPanel.zoom).toBeLessThan(1.0);

    // Verify right-most node edge does NOT go underneath the 374px right panel (x <= 1018)
    const screenRightEdge = 630 * camRightPanel.zoom + camRightPanel.tx;
    expect(screenRightEdge).toBeLessThanOrEqual(1440 - 374 - 48 + 0.01);

    // With BOTH 240px left sidebar and 374px right panel: safe center shifts rightward to (240 + (1440-240-374)/2) = 653
    const camBothSidebars = computeBalancedTreeCamera({
      nodes: [root, left, right],
      nodeSizes,
      viewportWidth: 1440,
      viewportHeight: 900,
      leftSidebarWidth: 240,
      rightPanelWidth: 374,
      padding: 48,
    });
    expect(camBothSidebars.safeRect.centerX).toBe(653);
    expect(camBothSidebars.zoom).toBeGreaterThanOrEqual(DEFAULT_BALANCED_TREE_MIN_ZOOM);
  });

  it("handles narrow mobile viewports cleanly without negative safeRect or NaN", () => {
    const root = makeNode("root", 0, 0, { isRoot: true });
    const child = makeNode("c1", 228, 0, { parentId: "root" });

    const camMobile = computeBalancedTreeCamera({
      nodes: [root, child],
      viewportWidth: 390,
      viewportHeight: 844,
      leftSidebarWidth: 0,
      rightPanelWidth: 0,
      padding: 48,
    });

    expect(camMobile.safeRect.width).toBe(294);
    expect(camMobile.safeRect.centerX).toBe(195);
    expect(Number.isFinite(camMobile.tx)).toBe(true);
    expect(Number.isFinite(camMobile.ty)).toBe(true);
    expect(camMobile.zoom).toBeGreaterThanOrEqual(DEFAULT_BALANCED_TREE_MIN_ZOOM);
    expect(camMobile.zoom).toBeLessThanOrEqual(1.0);

    // Extreme narrow viewport guard (width = 140) still yields positive safeRect
    const tinyRect = computeSafeViewportRect({
      viewportWidth: 140,
      viewportHeight: 200,
      padding: 48,
    });
    expect(tinyRect.width).toBeGreaterThanOrEqual(120);
    expect(tinyRect.height).toBeGreaterThanOrEqual(120);
  });

  it("clamps oversized graphs at minZoom = 0.65 and centers on the root node for crisp readability", () => {
    const root = makeNode("root", 100, 50, { isRoot: true });
    const farLeft = makeNode("far-l", -2400, -1200, { parentId: "root" });
    const farRight = makeNode("far-r", 2600, 1400, { parentId: "root" });
    const nodeSizes = new Map<string, NodeSizeInput>([
      ["root", { width: 200, height: 40 }],
      ["far-l", { width: 200, height: 36 }],
      ["far-r", { width: 200, height: 36 }],
    ]);

    const cam = computeBalancedTreeCamera({
      nodes: [root, farLeft, farRight],
      nodeSizes,
      viewportWidth: 1280,
      viewportHeight: 800,
      rightPanelWidth: 374,
    });

    expect(cam.fitsAll).toBe(false);
    expect(cam.centeredOnRoot).toBe(true);
    expect(cam.zoom).toBe(0.65);

    // Root center (200, 70) maps directly onto safeRect center!
    const rootScreenX = (root.x + 100) * cam.zoom + cam.tx;
    const rootScreenY = (root.y + 20) * cam.zoom + cam.ty;
    expect(rootScreenX).toBeCloseTo(cam.safeRect.centerX, 4);
    expect(rootScreenY).toBeCloseTo(cam.safeRect.centerY, 4);
  });

  it("excludes hiddenNodeIds and soft-deleted nodes from framing bounds", () => {
    const root = makeNode("root", 0, 0, { isRoot: true });
    const visibleChild = makeNode("vis", 228, 0, { parentId: "root" });
    const hiddenFarChild = makeNode("hid", 3000, 2000, { parentId: "vis" });
    const deletedFarChild = makeNode("del", -3000, -2000, {
      parentId: "root",
      deletedAt: 9999,
    });

    const nodeSizes = new Map<string, NodeSizeInput>([
      ["root", { width: 180, height: 40 }],
      ["vis", { width: 160, height: 36 }],
      ["hid", { width: 180, height: 36 }],
    ]);

    const cam = computeBalancedTreeCamera({
      nodes: [root, visibleChild, hiddenFarChild, deletedFarChild],
      nodeSizes,
      hiddenNodeIds: new Set(["hid"]),
      viewportWidth: 1280,
      viewportHeight: 800,
    });

    expect(cam.fitsAll).toBe(true);
    expect(cam.zoom).toBe(1.0);
    expect(cam.bounds?.minX).toBe(0);
    expect(cam.bounds?.maxX).toBe(228 + 160);

    // Empty visible set returns safe centered default camera
    const emptyCam = computeBalancedTreeCamera({
      nodes: [hiddenFarChild],
      hiddenNodeIds: new Set(["hid"]),
      viewportWidth: 1200,
      viewportHeight: 800,
      rightPanelWidth: 300,
    });
    expect(emptyCam.bounds).toBeNull();
    expect(emptyCam.tx).toBe(450);
    expect(emptyCam.ty).toBe(400);
    expect(emptyCam.zoom).toBe(1.0);
  });

  it("computeSmartViewportFrame frames whole tree when >= 50% affected, or affected branch + parent on incremental follow-ups", () => {
    const root = makeNode("root", 0, 0, { isRoot: true });
    const left1 = makeNode("l1", -228, -40, { parentId: "root" });
    const left2 = makeNode("l2", -436, -40, { parentId: "l1" });
    const right1 = makeNode("r1", 228, 40, { parentId: "root" });
    const right2 = makeNode("r2", 436, 40, { parentId: "r1" });
    const right3 = makeNode("r3", 644, 40, { parentId: "r2" });
    const nodes = [root, left1, left2, right1, right2, right3];
    const nodeSizes = new Map<string, NodeSizeInput>([
      ["root", { width: 180, height: 40 }],
      ["l1", { width: 160, height: 36 }],
      ["l2", { width: 160, height: 36 }],
      ["r1", { width: 160, height: 36 }],
      ["r2", { width: 160, height: 36 }],
      ["r3", { width: 160, height: 36 }],
    ]);
    const edges = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-frame",
        sourceNodeId: "root",
        targetNodeId: "l1",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-frame",
        sourceNodeId: "l1",
        targetNodeId: "l2",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: "ws-frame",
        sourceNodeId: "root",
        targetNodeId: "r1",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e4",
        workspaceId: "ws-frame",
        sourceNodeId: "r1",
        targetNodeId: "r2",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e5",
        workspaceId: "ws-frame",
        sourceNodeId: "r2",
        targetNodeId: "r3",
        kind: "branch",
      }),
    ];

    // Incremental update (1 of 6 nodes = 16.7% < 50%): frames r3 + its parent r2 only
    const incrementalCam = computeSmartViewportFrame({
      nodes,
      edges,
      nodeSizes,
      affectedNodeIds: ["r3"],
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(incrementalCam.bounds?.minX).toBe(436);
    expect(incrementalCam.bounds?.maxX).toBe(644 + 160);

    // Whole-tree build (4 of 6 nodes >= 50%): frames the entire bilateral tree
    const fullTreeCam = computeSmartViewportFrame({
      nodes,
      edges,
      nodeSizes,
      affectedNodeIds: ["root", "l1", "l2", "r1"],
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(fullTreeCam.bounds?.minX).toBe(-436);
    expect(fullTreeCam.bounds?.maxX).toBe(644 + 160);
  });
});
