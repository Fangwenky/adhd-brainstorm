import { describe, expect, it } from "vitest";
import {
  type CanvasEdge,
  type CanvasNode,
  createCanvasEdge,
  createNoteNode,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
} from "../schema/domain.js";
import {
  AUTO_LAYOUT_MIN_GAP_PX,
  computeRectAxisGap,
  type LayoutPoint,
  type LayoutRect,
  type LayoutSize,
  resolveLayoutNodeSize,
  resolveNodeBranchSide,
} from "./autoLayout.js";
import {
  LAYOUT_DENSITY_PRESETS,
  solveArrangeNodes,
  solveMoveSubtree,
  solveOrganizeLayout,
  solveSetBranchSide,
} from "./spatialLayoutOps.js";

function makeNode(
  id: string,
  overrides: Partial<Parameters<typeof createNoteNode>[0]> = {},
): CanvasNode {
  return createNoteNode({
    id,
    workspaceId: "ws-ops",
    title: id,
    x: 0,
    y: 0,
    width: 220,
    height: 38,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  });
}

function makeBranch(id: string, sourceNodeId: string, targetNodeId: string): CanvasEdge {
  return createCanvasEdge({
    id,
    workspaceId: "ws-ops",
    sourceNodeId,
    targetNodeId,
    kind: "branch",
    createdAt: 1_000,
    updatedAt: 1_000,
  });
}

function applyPositions(
  nodes: readonly CanvasNode[],
  positions: ReadonlyMap<string, LayoutPoint>,
): CanvasNode[] {
  return nodes.map((n) => {
    const p = positions.get(n.id);
    return p ? { ...n, x: p.x, y: p.y } : n;
  });
}

function assertAtomicUndoInvariant(
  originalNodes: readonly CanvasNode[],
  result: {
    readonly positions: ReadonlyMap<string, LayoutPoint>;
    readonly previousPositions: ReadonlyMap<string, LayoutPoint>;
    readonly movedNodeIds: readonly string[];
  },
): void {
  expect(result.positions.size).toBe(result.previousPositions.size);
  expect(result.movedNodeIds).toHaveLength(result.positions.size);
  const origById = new Map(originalNodes.map((n) => [n.id, n]));
  for (const id of result.movedNodeIds) {
    const nextPos = result.positions.get(id);
    const prevPos = result.previousPositions.get(id);
    const orig = origById.get(id);
    expect(nextPos).toBeDefined();
    expect(prevPos).toBeDefined();
    expect(orig).toBeDefined();
    if (!nextPos || !prevPos || !orig) continue;
    expect(Number.isFinite(nextPos.x)).toBe(true);
    expect(Number.isFinite(nextPos.y)).toBe(true);
    // No stale no-op entries!
    expect(nextPos.x !== orig.x || nextPos.y !== orig.y).toBe(true);
    expect(prevPos).toEqual({ x: orig.x, y: orig.y });
  }
  const applied = applyPositions(originalNodes, result.positions);
  const undone = applyPositions(applied, result.previousPositions);
  for (let i = 0; i < originalNodes.length; i += 1) {
    expect(undone[i]?.x).toBe(originalNodes[i]?.x);
    expect(undone[i]?.y).toBe(originalNodes[i]?.y);
  }
}

function assertZeroVisibleOverlap(
  nodes: readonly CanvasNode[],
  options?: {
    readonly minGap?: number;
    readonly hiddenNodeIds?: ReadonlySet<string>;
    readonly nodeSizes?: ReadonlyMap<string, LayoutSize>;
  },
): void {
  const minGap = options?.minGap ?? 0;
  const hidden = options?.hiddenNodeIds;
  const visible = nodes.filter((n) => n.deletedAt === null && !hidden?.has(n.id));
  const rects: LayoutRect[] = visible.map((n) => {
    const size = resolveLayoutNodeSize(
      n,
      options?.nodeSizes,
      n.isRoot ? { isRoot: true } : undefined,
    );
    return { id: n.id, x: n.x, y: n.y, width: size.width, height: size.height };
  });

  for (let i = 0; i < rects.length; i += 1) {
    const a = rects[i];
    if (!a) continue;
    for (let j = i + 1; j < rects.length; j += 1) {
      const b = rects[j];
      if (!b) continue;
      const gap = computeRectAxisGap(a, b);
      expect(
        gap,
        `Overlap/tight pair ${a.id} (${a.x},${a.y},${a.width}x${a.height}) vs ${b.id} (${b.x},${b.y},${b.width}x${b.height}): gap=${gap} < ${minGap}`,
      ).toBeGreaterThanOrEqual(minGap);
    }
  }
}

describe("spatialLayoutOps — deterministic zero-overlap spatial layout solvers", () => {
  describe("solveMoveSubtree", () => {
    it("rigidly moves subtree AND collapsed hidden descendants to all placements with 0 visible overlap and default pin", () => {
      const ref = makeNode("ref", {
        x: 0,
        y: 0,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 1,
      });
      const subRoot = makeNode("sub-r", { x: 300, y: 0, width: 220, height: 38, createdAt: 2 });
      const subVis = makeNode("sub-v", {
        x: 560,
        y: 40,
        width: 220,
        height: 36,
        parentId: "sub-r",
        createdAt: 3,
      });
      const subHidden1 = makeNode("sub-h1", {
        x: 820,
        y: 20,
        width: 220,
        height: 36,
        parentId: "sub-v",
        createdAt: 4,
      });
      const subHidden2 = makeNode("sub-h2", {
        x: 1080,
        y: 80,
        width: 220,
        height: 36,
        parentId: "sub-h1",
        createdAt: 5,
      });
      const blocker = makeNode("blocker", {
        x: -280,
        y: 0,
        width: 220,
        height: 38,
        createdAt: 6,
      });

      const nodes = [ref, subRoot, subVis, subHidden1, subHidden2, blocker];
      const edges = [
        makeBranch("e1", "sub-r", "sub-v"),
        makeBranch("e2", "sub-v", "sub-h1"),
        makeBranch("e3", "sub-h1", "sub-h2"),
      ];
      const hiddenNodeIds = new Set(["sub-h1", "sub-h2"]);

      const placements = [
        "left_of",
        "right_of",
        "above",
        "below",
        "top_left",
        "top_right",
        "bottom_left",
        "bottom_right",
        "near_viewport_center",
      ] as const;

      for (const placement of placements) {
        const res = solveMoveSubtree({
          nodes,
          edges,
          nodeId: "sub-r",
          placement,
          referenceNodeId: "ref",
          hiddenNodeIds,
          viewport: { x: -400, y: -300, width: 1000, height: 700 },
        });

        expect(res.movedNodeIds).toEqual(
          expect.arrayContaining(["sub-r", "sub-v", "sub-h1", "sub-h2"]),
        );
        expect(res.positions.has("ref")).toBe(false);
        expect(res.positions.has("blocker")).toBe(false);
        expect(res.pinnedUpdates?.get("sub-r")).toBe(true);
        assertAtomicUndoInvariant(nodes, res);

        const nextRoot = res.positions.get("sub-r") as LayoutPoint;
        const dx = nextRoot.x - subRoot.x;
        const dy = nextRoot.y - subRoot.y;

        // Visible child and BOTH collapsed hidden descendants shifted by exact same (dx, dy)!
        expect(res.positions.get("sub-v")).toEqual({ x: subVis.x + dx, y: subVis.y + dy });
        expect(res.positions.get("sub-h1")).toEqual({
          x: subHidden1.x + dx,
          y: subHidden1.y + dy,
        });
        expect(res.positions.get("sub-h2")).toEqual({
          x: subHidden2.x + dx,
          y: subHidden2.y + dy,
        });

        // Directional sanity checks
        if (placement === "left_of") {
          expect(nextRoot.x + subRoot.width).toBeLessThanOrEqual(ref.x);
        } else if (placement === "right_of") {
          expect(nextRoot.x).toBeGreaterThanOrEqual(ref.x + ref.width);
        } else if (placement === "above") {
          expect(nextRoot.y + (subRoot.height ?? 38)).toBeLessThanOrEqual(ref.y);
        } else if (placement === "below") {
          expect(nextRoot.y).toBeGreaterThanOrEqual(ref.y + (ref.height ?? 40));
        }

        const updated = applyPositions(nodes, res.positions);
        assertZeroVisibleOverlap(updated, {
          minGap: LAYOUT_DENSITY_PRESETS.balanced.siblingGap,
          hiddenNodeIds,
        });
      }

      // pin: false suppresses pinnedUpdates
      const unpinnedRes = solveMoveSubtree({
        nodes,
        edges,
        nodeId: "sub-r",
        placement: "below",
        referenceNodeId: "ref",
        pin: false,
      });
      expect(unpinnedRes.pinnedUpdates).toBeUndefined();
    });

    it("[P0-1 / P0-2] pre-overlapping subtree relaxation emits zero stale no-op positions and never double-translates hidden descendants", () => {
      // Pre-overlapping subtree: sub-r and sub-v overlap initially; sub-v is collapsed with hidden child sub-h.
      // Placing sub-r "below" ref moves sub-r near y=68; Step 2 relaxes sub-v below sub-r without
      // double-translating sub-h and without leaving any stale Step 1 position if a node lands back on orig!
      const ref = makeNode("ref", {
        x: 0,
        y: 0,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 1,
      });
      const subRoot = makeNode("sub-r", { x: 0, y: 68, width: 220, height: 40, createdAt: 2 });
      const subVis = makeNode("sub-v", {
        x: 10,
        y: 72,
        width: 220,
        height: 40,
        parentId: "sub-r",
        createdAt: 3,
      });
      const subRootHidden = makeNode("sub-rh", {
        x: 260,
        y: 68,
        width: 220,
        height: 40,
        parentId: "sub-r",
        createdAt: 4,
      });
      const subVisHidden = makeNode("sub-vh", {
        x: 270,
        y: 72,
        width: 220,
        height: 40,
        parentId: "sub-v",
        createdAt: 5,
      });
      // Also test the exact P0-1 return-to-origin case: sub-b starts at (0, 118), shifts up by -50 in Step 1 to (0, 68),
      // then Step 2 pushes sub-b back down by +50 to (0, 118) === orig!
      const subReturn = makeNode("sub-ret", {
        x: 0,
        y: 118,
        width: 220,
        height: 40,
        parentId: "sub-r",
        createdAt: 6,
      });

      const nodes = [ref, subRoot, subVis, subRootHidden, subVisHidden, subReturn];
      const edges = [
        makeBranch("e1", "sub-r", "sub-v"),
        makeBranch("e2", "sub-r", "sub-rh"),
        makeBranch("e3", "sub-v", "sub-vh"),
        makeBranch("e4", "sub-r", "sub-ret"),
      ];
      const hiddenNodeIds = new Set(["sub-rh", "sub-vh"]);

      const res = solveMoveSubtree({
        nodes,
        edges,
        nodeId: "sub-r",
        placement: "below",
        referenceNodeId: "ref",
        hiddenNodeIds,
      });

      assertAtomicUndoInvariant(nodes, res);
      const updated = applyPositions(nodes, res.positions);
      assertZeroVisibleOverlap(updated, {
        minGap: LAYOUT_DENSITY_PRESETS.balanced.siblingGap,
        hiddenNodeIds,
      });

      // Verify exact rigid follow for BOTH hidden children from their respective immediate visible parents (zero double translation!)
      const finalR = updated.find((n) => n.id === "sub-r") as CanvasNode;
      const finalV = updated.find((n) => n.id === "sub-v") as CanvasNode;
      const finalRH = updated.find((n) => n.id === "sub-rh") as CanvasNode;
      const finalVH = updated.find((n) => n.id === "sub-vh") as CanvasNode;
      expect(finalRH.x - finalR.x).toBe(subRootHidden.x - subRoot.x);
      expect(finalRH.y - finalR.y).toBe(subRootHidden.y - subRoot.y);
      expect(finalVH.x - finalV.x).toBe(subVisHidden.x - subVis.x);
      expect(finalVH.y - finalV.y).toBe(subVisHidden.y - subVis.y);
    });

    it("[P1-1 / P1-2 / P1-5 / P2-6] keeps stationary pinned/busy collapsed descendants stationary, rejects hidden root, guards NaN viewport, and handles fractional coords", () => {
      const ref = makeNode("ref", {
        x: 0,
        y: 0,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 1,
      });
      const subRoot = makeNode("sub-r", {
        x: 300.4,
        y: 10.6,
        width: 220,
        height: 38,
        createdAt: 2,
      });
      const pinnedCollapsedMid = makeNode("pin-mid", {
        x: 560,
        y: 10,
        width: 220,
        height: 38,
        parentId: "sub-r",
        createdAt: 3,
      });
      const hiddenUnderPinned = makeNode("pin-mid-h", {
        x: 820,
        y: 10,
        width: 220,
        height: 38,
        parentId: "pin-mid",
        createdAt: 4,
      });
      const nodes = [ref, subRoot, pinnedCollapsedMid, hiddenUnderPinned];
      const edges = [
        makeBranch("e1", "sub-r", "pin-mid"),
        makeBranch("e2", "pin-mid", "pin-mid-h"),
      ];
      const hiddenNodeIds = new Set(["pin-mid-h"]);

      // [P1-2] Hidden nodeId returns empty result immediately
      const hiddenTargetRes = solveMoveSubtree({
        nodes,
        edges,
        nodeId: "pin-mid-h",
        placement: "below",
        hiddenNodeIds,
      });
      expect(hiddenTargetRes.movedNodeIds).toEqual([]);

      // [P1-1] Stationary pinned collapsed mid-node's hidden descendant MUST NOT move!
      const moveRes = solveMoveSubtree({
        nodes,
        edges,
        nodeId: "sub-r",
        placement: "below",
        referenceNodeId: "ref",
        pinnedNodeIds: new Set(["pin-mid"]),
        hiddenNodeIds,
      });
      expect(moveRes.positions.has("sub-r")).toBe(true);
      expect(moveRes.positions.has("pin-mid")).toBe(false);
      expect(moveRes.positions.has("pin-mid-h")).toBe(false);
      expect(moveRes.skippedPinnedIds).toContain("pin-mid");
      assertAtomicUndoInvariant(nodes, moveRes);
      assertZeroVisibleOverlap(applyPositions(nodes, moveRes.positions), {
        minGap: LAYOUT_DENSITY_PRESETS.balanced.siblingGap,
        hiddenNodeIds,
      });

      // [P1-5] NaN / invalid viewport never produces NaN coordinates
      const nanVpRes = solveMoveSubtree({
        nodes,
        edges,
        nodeId: "sub-r",
        placement: "near_viewport_center",
        viewport: { x: Number.NaN, y: Number.POSITIVE_INFINITY, width: 0, height: -50 },
        pinnedNodeIds: new Set(["pin-mid"]),
        hiddenNodeIds,
      });
      assertAtomicUndoInvariant(nodes, nanVpRes);
      for (const pos of nanVpRes.positions.values()) {
        expect(Number.isFinite(pos.x)).toBe(true);
        expect(Number.isFinite(pos.y)).toBe(true);
      }
    });

    it("enforces two-level pinned protection and absolute busyNodeIds immovability", () => {
      const ref = makeNode("ref", { x: 0, y: 0, isRoot: true });
      const target = makeNode("target", { x: 300, y: 0 });
      const nodes = [ref, target];

      // Level 1: pinned target skipped by default
      const skipped = solveMoveSubtree({
        nodes,
        edges: [],
        nodeId: "target",
        placement: "left_of",
        referenceNodeId: "ref",
        pinnedNodeIds: new Set(["target"]),
      });
      expect(skipped.movedNodeIds).toEqual([]);
      expect(skipped.skippedPinnedIds).toEqual(["target"]);

      // Level 2: forcePinned: true moves the pinned node
      const forced = solveMoveSubtree({
        nodes,
        edges: [],
        nodeId: "target",
        placement: "left_of",
        referenceNodeId: "ref",
        pinnedNodeIds: new Set(["target"]),
        forcePinned: true,
      });
      expect(forced.movedNodeIds).toEqual(["target"]);
      expect(forced.skippedPinnedIds).toEqual([]);
      assertZeroVisibleOverlap(applyPositions(nodes, forced.positions), {
        minGap: LAYOUT_DENSITY_PRESETS.balanced.siblingGap,
      });

      // Busy iron law: NEVER moves even when forcePinned: true and respectPinned: false
      const busy = solveMoveSubtree({
        nodes,
        edges: [],
        nodeId: "target",
        placement: "left_of",
        referenceNodeId: "ref",
        busyNodeIds: new Set(["target"]),
        forcePinned: true,
        respectPinned: false,
      });
      expect(busy.movedNodeIds).toEqual([]);
      expect(busy.skippedBusyIds).toEqual(["target"]);
    });
  });

  describe("solveSetBranchSide", () => {
    it("flips an L1 branch to target side without flipping untouched siblings, carries hidden descendants, and rejects non-L1 nodes", () => {
      const root = makeNode("root", {
        x: 0,
        y: 0,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 1,
      });
      const b1 = makeNode("b1", {
        x: 280,
        y: -40,
        width: 220,
        height: 36,
        parentId: "root",
        createdAt: 2,
      });
      const b1Hidden = makeNode("b1-h", {
        x: 540,
        y: -40,
        width: 220,
        height: 36,
        parentId: "b1",
        createdAt: 3,
      });
      const b2 = makeNode("b2", {
        x: 280,
        y: 40,
        width: 220,
        height: 36,
        parentId: "root",
        createdAt: 4,
      });
      const b2Leaf = makeNode("b2-c", {
        x: 540,
        y: 40,
        width: 220,
        height: 36,
        parentId: "b2",
        createdAt: 5,
      });
      const b3 = makeNode("b3", {
        x: -280,
        y: 0,
        width: 220,
        height: 36,
        parentId: "root",
        createdAt: 6,
      });

      const nodes = [root, b1, b1Hidden, b2, b2Leaf, b3];
      const edges = [
        makeBranch("e1", "root", "b1"),
        makeBranch("e2", "b1", "b1-h"),
        makeBranch("e3", "root", "b2"),
        makeBranch("e4", "b2", "b2-c"),
        makeBranch("e5", "root", "b3"),
      ];
      const hiddenNodeIds = new Set(["b1-h"]);

      // Non-L1 rejections: root itself & depth-2 child
      const rootAttempt = solveSetBranchSide({
        nodes,
        edges,
        nodeId: "root",
        side: "left",
        hiddenNodeIds,
      });
      expect(rootAttempt.movedNodeIds).toEqual([]);
      expect(rootAttempt.summary).toContain("tree root");

      const grandchildAttempt = solveSetBranchSide({
        nodes,
        edges,
        nodeId: "b2-c",
        side: "left",
        hiddenNodeIds,
      });
      expect(grandchildAttempt.movedNodeIds).toEqual([]);
      expect(grandchildAttempt.summary).toContain("level-1 branch");

      // [P1-3] Target branch containing a visible busy descendant aborts early (no false success!)
      const busyDescAttempt = solveSetBranchSide({
        nodes,
        edges,
        nodeId: "b2",
        side: "left",
        busyNodeIds: new Set(["b2-c"]),
        hiddenNodeIds,
      });
      expect(busyDescAttempt.movedNodeIds).toEqual([]);
      expect(busyDescAttempt.skippedBusyIds).toEqual(["b2-c"]);
      expect(busyDescAttempt.summary).toContain("busy");

      // Valid flip: move b1 from right -> left
      const res = solveSetBranchSide({
        nodes,
        edges,
        nodeId: "b1",
        side: "left",
        hiddenNodeIds,
      });
      expect(res.movedNodeIds).toContain("b1");
      expect(res.movedNodeIds).toContain("b1-h");
      assertAtomicUndoInvariant(nodes, res);

      const updated = applyPositions(nodes, res.positions);
      const sides = resolveNodeBranchSide(
        updated.filter((n) => !hiddenNodeIds.has(n.id)),
        edges,
      );
      expect(sides.get("b1")).toBe("left");
      // Untouched siblings stay on their existing sides!
      expect(sides.get("b2")).toBe("right");
      expect(sides.get("b3")).toBe("left");

      // Hidden descendant rigidly followed b1 by exact (dx, dy)!
      const nextB1 = res.positions.get("b1") as LayoutPoint;
      const nextH = res.positions.get("b1-h") as LayoutPoint;
      expect(nextH.x - nextB1.x).toBe(b1Hidden.x - b1.x);
      expect(nextH.y - nextB1.y).toBe(b1Hidden.y - b1.y);

      assertZeroVisibleOverlap(updated, {
        minGap: AUTO_LAYOUT_MIN_GAP_PX,
        hiddenNodeIds,
      });
    });

    it("respects pinned target branch by default and moves ONLY target when forcePinned: true while keeping pinned sibling stationary", () => {
      const root = makeNode("root", {
        x: 0,
        y: 0,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 1,
      });
      const b1 = makeNode("b1", {
        x: 280,
        y: -40,
        width: 220,
        height: 36,
        parentId: "root",
        createdAt: 2,
      });
      const b2 = makeNode("b2", {
        x: 280,
        y: 60,
        width: 220,
        height: 36,
        parentId: "root",
        createdAt: 3,
      });
      const nodes = [root, b1, b2];
      const edges = [makeBranch("e1", "root", "b1"), makeBranch("e2", "root", "b2")];

      const blocked = solveSetBranchSide({
        nodes,
        edges,
        nodeId: "b1",
        side: "left",
        pinnedNodeIds: new Set(["b1", "b2"]),
      });
      expect(blocked.movedNodeIds).toEqual([]);
      expect(blocked.skippedPinnedIds).toEqual(["b1"]);

      const forced = solveSetBranchSide({
        nodes,
        edges,
        nodeId: "b1",
        side: "left",
        pinnedNodeIds: new Set(["b1", "b2"]),
        forcePinned: true,
      });
      expect(forced.movedNodeIds).toContain("b1");
      expect(forced.positions.has("b2")).toBe(false);
      expect(forced.skippedPinnedIds).toContain("b2");
      assertAtomicUndoInvariant(nodes, forced);

      const updated = applyPositions(nodes, forced.positions);
      expect(resolveNodeBranchSide(updated, edges).get("b1")).toBe("left");
      assertZeroVisibleOverlap(updated, {
        minGap: AUTO_LAYOUT_MIN_GAP_PX,
      });
    });
  });

  describe("solveArrangeNodes", () => {
    it("arranges mixed-size cards across all 5 geometric patterns with 0 overlap, obstacle avoidance, and hidden-descendant follow", () => {
      const obs = makeNode("obs", { x: 100, y: 100, width: 220, height: 50, createdAt: 1 });
      const c1 = makeNode("c1", { x: 120, y: 110, width: 220, height: 38, createdAt: 2 });
      const c1Hidden = makeNode("c1-h", {
        x: 380,
        y: 110,
        width: 220,
        height: 36,
        parentId: "c1",
        createdAt: 3,
      });
      const c2 = createTableNode({
        id: "c2",
        workspaceId: "ws-ops",
        title: "对比表",
        x: 130,
        y: 115,
        width: 240,
        height: 44,
        createdAt: 4,
        updatedAt: 4,
      });
      const c3 = createTimelineTaskNode({
        id: "c3",
        workspaceId: "ws-ops",
        title: "时间线",
        x: 140,
        y: 120,
        width: 220,
        height: 40,
        createdAt: 5,
        updatedAt: 5,
        timeline: { items: [createTimelineTaskItem({ id: "i1", title: "M1" })] },
      });
      const c4 = makeNode("c4", { x: 150, y: 125, width: 220, height: 56, createdAt: 6 });
      const c5 = makeNode("c5", { x: 160, y: 130, width: 220, height: 38, createdAt: 7 });

      const nodes: CanvasNode[] = [obs, c1, c1Hidden, c2, c3, c4, c5];
      const edges = [makeBranch("e-c1", "c1", "c1-h")];
      const hiddenNodeIds = new Set(["c1-h"]);
      const targets = ["c1", "c2", "c3", "c4", "c5"];

      const patterns = [
        "row",
        "column",
        "grid",
        "two_column_compare",
        "timeline_horizontal",
      ] as const;

      for (const pattern of patterns) {
        const res = solveArrangeNodes({
          nodes,
          edges,
          nodeIds: targets,
          pattern,
          anchor: "below_all",
          gap: "balanced",
          columns: 3,
          hiddenNodeIds,
        });

        expect(res.positions.has("obs")).toBe(false);
        for (const id of targets) {
          expect(res.positions.has(id)).toBe(true);
        }
        assertAtomicUndoInvariant(nodes, res);

        // Hidden descendant of c1 MUST move rigidly by exact (dx, dy) of c1!
        const pC1 = res.positions.get("c1") as LayoutPoint;
        const pH = res.positions.get("c1-h") as LayoutPoint;
        expect(pH.x - pC1.x).toBe(c1Hidden.x - c1.x);
        expect(pH.y - pC1.y).toBe(c1Hidden.y - c1.y);

        const updated = applyPositions(nodes, res.positions);
        assertZeroVisibleOverlap(updated, {
          minGap: LAYOUT_DENSITY_PRESETS.balanced.siblingGap,
          hiddenNodeIds,
        });

        // Pattern-specific geometry invariants
        const u1 = updated.find((n) => n.id === "c1") as CanvasNode;
        const u2 = updated.find((n) => n.id === "c2") as CanvasNode;
        const u3 = updated.find((n) => n.id === "c3") as CanvasNode;
        const u4 = updated.find((n) => n.id === "c4") as CanvasNode;
        if (pattern === "row" || pattern === "timeline_horizontal") {
          expect(u1.x).toBeLessThan(u2.x);
          expect(u2.x).toBeLessThan(u3.x);
          expect(u3.x).toBeLessThan(u4.x);
        } else if (pattern === "column") {
          expect(u1.x).toBe(u2.x);
          expect(u2.x).toBe(u3.x);
          expect(u1.y).toBeLessThan(u2.y);
          expect(u2.y).toBeLessThan(u3.y);
        } else if (pattern === "two_column_compare") {
          expect(u1.y).toBe(u2.y);
          expect(u3.y).toBe(u4.y);
          expect(u1.x).toBe(u3.x);
          expect(u2.x).toBe(u4.x);
          expect(u2.x).toBeGreaterThan(u1.x);
        } else if (pattern === "grid") {
          expect(u1.y).toBe(u2.y);
          expect(u2.y).toBe(u3.y);
          expect(u4.y).toBeGreaterThan(u1.y);
          expect(u4.x).toBe(u1.x);
        }
      }
    });

    it("[P1-4] handles cyclic hidden subgraphs and multi-parent hidden DAGs cleanly via downward BFS", () => {
      const vStatic = makeNode("v-static", { x: 0, y: 0, width: 220, height: 40, createdAt: 1 });
      const vMoved = makeNode("v-moved", { x: 0, y: 100, width: 220, height: 40, createdAt: 2 });
      const h1 = makeNode("h1", {
        x: 260,
        y: 100,
        width: 220,
        height: 40,
        parentId: "v-moved",
        createdAt: 3,
      });
      const h2 = makeNode("h2", {
        x: 520,
        y: 100,
        width: 220,
        height: 40,
        parentId: "h1",
        createdAt: 4,
      });
      // Multi-parent hidden node: parentId points to vStatic, AND branch edge from vMoved!
      const hShared = makeNode("h-shared", {
        x: 260,
        y: 160,
        width: 220,
        height: 40,
        parentId: "v-static",
        createdAt: 5,
      });

      const nodes = [vStatic, vMoved, h1, h2, hShared];
      const edges = [
        makeBranch("e1", "v-moved", "h1"),
        makeBranch("e2", "h1", "h2"),
        // Dirty cycle inside hidden subgraph: h2 -> h1
        makeBranch("e-cycle", "h2", "h1"),
        // Multi-parent DAG edge: vStatic -> hShared AND vMoved -> hShared
        makeBranch("e-static-shared", "v-static", "h-shared"),
        makeBranch("e-moved-shared", "v-moved", "h-shared"),
      ];
      const hiddenNodeIds = new Set(["h1", "h2", "h-shared"]);

      const res = solveArrangeNodes({
        nodes,
        edges,
        nodeIds: ["v-moved"],
        pattern: "row",
        anchor: "below_all",
        hiddenNodeIds,
      });

      assertAtomicUndoInvariant(nodes, res);
      const nextMoved = res.positions.get("v-moved") as LayoutPoint;
      const dx = nextMoved.x - vMoved.x;
      const dy = nextMoved.y - vMoved.y;
      expect(dx !== 0 || dy !== 0).toBe(true);
      // Both cyclic hidden nodes AND multi-parent shared hidden node shifted EXACTLY ONCE by (dx, dy)!
      expect(res.positions.get("h1")).toEqual({ x: h1.x + dx, y: h1.y + dy });
      expect(res.positions.get("h2")).toEqual({ x: h2.x + dx, y: h2.y + dy });
      expect(res.positions.get("h-shared")).toEqual({ x: hShared.x + dx, y: hShared.y + dy });
    });

    it("scales spacing monotonically across compact < balanced < spacious and protects pinned/busy targets", () => {
      const n1 = makeNode("n1", { x: 0, y: 0, width: 220, height: 38 });
      const n2 = makeNode("n2", { x: 20, y: 10, width: 220, height: 38 });
      const n3 = makeNode("n3", { x: 40, y: 20, width: 220, height: 38 });
      const nodes = [n1, n2, n3];

      const compact = solveArrangeNodes({
        nodes,
        edges: [],
        nodeIds: ["n1", "n2", "n3"],
        pattern: "row",
        gap: "compact",
      });
      const balanced = solveArrangeNodes({
        nodes,
        edges: [],
        nodeIds: ["n1", "n2", "n3"],
        pattern: "row",
        gap: "balanced",
      });
      const spacious = solveArrangeNodes({
        nodes,
        edges: [],
        nodeIds: ["n1", "n2", "n3"],
        pattern: "row",
        gap: "spacious",
      });

      const spanOf = (pos: ReadonlyMap<string, LayoutPoint>): number => {
        const p1 = pos.get("n1") ?? n1;
        const p3 = pos.get("n3") ?? n3;
        return p3.x - p1.x;
      };
      expect(spanOf(compact.positions)).toBeLessThan(spanOf(balanced.positions));
      expect(spanOf(balanced.positions)).toBeLessThan(spanOf(spacious.positions));

      // Pinned n2 & busy n3 stay put while n1 arranges around them cleanly
      const protectedRes = solveArrangeNodes({
        nodes,
        edges: [],
        nodeIds: ["n1", "n2", "n3"],
        pattern: "row",
        pinnedNodeIds: new Set(["n2"]),
        busyNodeIds: new Set(["n3"]),
      });
      expect(protectedRes.positions.has("n2")).toBe(false);
      expect(protectedRes.positions.has("n3")).toBe(false);
      expect(protectedRes.skippedPinnedIds).toEqual(["n2"]);
      expect(protectedRes.skippedBusyIds).toEqual(["n3"]);
    });
  });

  describe("solveOrganizeLayout", () => {
    it("supports by_group 2D packing, density presets, two-level pinned protection, busy immovability, hidden-descendant follow, and atomic undo", () => {
      const g1r = makeNode("g1r", {
        x: 0,
        y: 0,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 1,
      });
      const g1a = makeNode("g1a", {
        x: 10,
        y: 10,
        width: 220,
        height: 36,
        parentId: "g1r",
        createdAt: 2,
      });
      const g1b = makeNode("g1b", {
        x: 20,
        y: 20,
        width: 220,
        height: 36,
        parentId: "g1r",
        createdAt: 3,
      });
      const g1aHidden = makeNode("g1a-h", {
        x: 260,
        y: 10,
        width: 220,
        height: 36,
        parentId: "g1a",
        createdAt: 4,
      });

      const g2 = makeNode("g2", {
        x: 30,
        y: 30,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 5,
      });
      const g3 = makeNode("g3", {
        x: 40,
        y: 40,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 6,
      });
      const g4 = makeNode("g4", {
        x: 50,
        y: 50,
        width: 220,
        height: 40,
        isRoot: true,
        createdAt: 7,
      });

      const nodes = [g1r, g1a, g1b, g1aHidden, g2, g3, g4];
      const edges = [
        makeBranch("e1", "g1r", "g1a"),
        makeBranch("e2", "g1r", "g1b"),
        makeBranch("e3", "g1a", "g1a-h"),
      ];
      const hiddenNodeIds = new Set(["g1a-h"]);

      // Default respectPinned skips g2 and reports it; busy g3 never moves even with forcePinned!
      const res = solveOrganizeLayout({
        nodes,
        edges,
        mode: "by_group",
        density: "spacious",
        pinnedNodeIds: new Set(["g2"]),
        busyNodeIds: new Set(["g3"]),
        hiddenNodeIds,
      });

      expect(res.positions.has("g2")).toBe(false);
      expect(res.positions.has("g3")).toBe(false);
      expect(res.skippedPinnedIds).toEqual(["g2"]);
      expect(res.skippedBusyIds).toEqual(["g3"]);
      assertAtomicUndoInvariant(nodes, res);

      // Hidden descendant rigidly followed g1a!
      const nextG1a = res.positions.get("g1a");
      const nextHidden = res.positions.get("g1a-h");
      if (nextG1a) {
        expect(nextHidden).toEqual({
          x: g1aHidden.x + (nextG1a.x - g1a.x),
          y: g1aHidden.y + (nextG1a.y - g1a.y),
        });
      }

      // With forcePinned: true, pinned g2 CAN move while busy g3 STILL CANNOT move!
      const forced = solveOrganizeLayout({
        nodes,
        edges,
        mode: "by_group",
        density: "balanced",
        pinnedNodeIds: new Set(["g2"]),
        busyNodeIds: new Set(["g3"]),
        forcePinned: true,
        hiddenNodeIds,
      });
      expect(forced.positions.has("g3")).toBe(false);
      expect(forced.skippedBusyIds).toEqual(["g3"]);
      expect(forced.skippedPinnedIds).toEqual([]);
      assertAtomicUndoInvariant(nodes, forced);
      assertZeroVisibleOverlap(applyPositions(nodes, forced.positions), {
        minGap: AUTO_LAYOUT_MIN_GAP_PX,
        hiddenNodeIds,
      });
    });
  });
});
