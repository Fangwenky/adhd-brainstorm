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
  AUTO_LAYOUT_COLUMN_GAP_PX,
  AUTO_LAYOUT_GROUP_GAP_PX,
  AUTO_LAYOUT_MIN_GAP_PX,
  computeRectAxisGap,
  estimateNodeSize,
  type LayoutRect,
  layoutReparentedSubtree,
  type NodeSizeInput,
  organizeWorkspaceLayout,
  placeNewBrainstormNode,
  relaxAfterNodeResize,
  resolveLayoutNodeSize,
} from "./autoLayout.js";

function makeNode(
  id: string,
  overrides: Partial<Parameters<typeof createNoteNode>[0]> = {},
): CanvasNode {
  return createNoteNode({
    id,
    workspaceId: "ws-1",
    title: id,
    x: 0,
    y: 0,
    width: 300,
    height: 180,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  });
}

function makeBranch(id: string, sourceNodeId: string, targetNodeId: string): CanvasEdge {
  return createCanvasEdge({
    id,
    workspaceId: "ws-1",
    sourceNodeId,
    targetNodeId,
    kind: "branch",
    createdAt: 1_000,
    updatedAt: 1_000,
  });
}

function toRects(
  nodes: readonly CanvasNode[],
  nodeSizes?: ReadonlyMap<string, NodeSizeInput>,
): LayoutRect[] {
  return nodes
    .filter((n) => n.deletedAt === null)
    .map((n) => {
      const size = resolveLayoutNodeSize(n, nodeSizes);
      return { id: n.id, x: n.x, y: n.y, width: size.width, height: size.height };
    });
}

function assertAllPairsMinGap(
  nodes: readonly CanvasNode[],
  minGap: number,
  nodeSizes?: ReadonlyMap<string, NodeSizeInput>,
): void {
  const rects = toRects(nodes, nodeSizes);
  for (let i = 0; i < rects.length; i += 1) {
    const a = rects[i];
    if (!a) continue;
    for (let j = i + 1; j < rects.length; j += 1) {
      const b = rects[j];
      if (!b) continue;
      const gap = computeRectAxisGap(a, b);
      expect(
        gap,
        `Nodes ${a.id} (${a.x},${a.y},${a.width}x${a.height}) and ${b.id} (${b.x},${b.y},${b.width}x${b.height}) gap ${gap} < ${minGap}`,
      ).toBeGreaterThanOrEqual(minGap);
    }
  }
}

describe("autoLayout — stable-anchor incremental brainstorm layout engine", () => {
  describe("placeNewBrainstormNode", () => {
    it("places first root node at (0,0) or viewportAnchor on empty workspace", () => {
      const posDefault = placeNewBrainstormNode({
        parentId: null,
        nodes: [],
        edges: [],
      });
      expect(posDefault).toEqual({ x: 0, y: 0 });

      const posAnchored = placeNewBrainstormNode({
        parentId: null,
        nodes: [],
        edges: [],
        viewportAnchor: { x: 140.4, y: -80.6 },
      });
      expect(posAnchored).toEqual({ x: 140, y: -81 });
    });

    it("places new root theme left-aligned at maxBottom + 96px below existing groups without moving existing nodes", () => {
      const n1 = makeNode("n1", { x: 100, y: 50, width: 320, height: 180, isRoot: true });
      const n2 = makeNode("n2", { x: 500, y: 120, width: 300, height: 220, parentId: "n1" });
      const pos = placeNewBrainstormNode({
        parentId: null,
        nodes: [n1, n2],
        edges: [makeBranch("e1", "n1", "n2")],
      });

      expect(pos.x).toBe(100);
      expect(pos.y).toBe(120 + 220 + AUTO_LAYOUT_GROUP_GAP_PX);
      // Existing nodes untouched
      expect(n1.x).toBe(100);
      expect(n1.y).toBe(50);
      expect(n2.x).toBe(500);
      expect(n2.y).toBe(120);
    });

    it("fans multiple children symmetrically around parent vertical center with >= 24px gap and 0 displacement of existing & pinned nodes", () => {
      const root = makeNode("root", { x: 0, y: 200, width: 320, height: 180, isRoot: true });
      const pinned = makeNode("pinned", { x: 400, y: 190, width: 300, height: 180 });
      const nodes: CanvasNode[] = [root, pinned];
      const edges: CanvasEdge[] = [];
      const pinnedIds = new Set(["pinned"]);
      const origSnapshot = nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));

      // Grow 6 children under root, then 3 grandchildren under child-1
      for (let i = 1; i <= 6; i += 1) {
        const pos = placeNewBrainstormNode({
          parentId: "root",
          newNodeKind: "note",
          newNodeSize: { width: 300, height: 160 },
          nodes,
          edges,
          pinnedNodeIds: pinnedIds,
        });
        expect(pos.x).toBeGreaterThanOrEqual(root.x + root.width + AUTO_LAYOUT_COLUMN_GAP_PX);
        const child = makeNode(`c${i}`, {
          parentId: "root",
          x: pos.x,
          y: pos.y,
          width: 300,
          height: 160,
          createdAt: 1_000 + i,
        });
        nodes.push(child);
        edges.push(makeBranch(`e-root-c${i}`, "root", child.id));
      }

      for (let j = 1; j <= 3; j += 1) {
        const pos = placeNewBrainstormNode({
          parentId: "c1",
          newNodeKind: "table",
          newNodeSize: { width: 380, height: 240 },
          nodes,
          edges,
          pinnedNodeIds: pinnedIds,
        });
        const gc = createTableNode({
          id: `gc${j}`,
          workspaceId: "ws-1",
          parentId: "c1",
          title: `GC ${j}`,
          x: pos.x,
          y: pos.y,
          width: 380,
          height: 240,
          createdAt: 2_000 + j,
          updatedAt: 2_000 + j,
        });
        nodes.push(gc);
        edges.push(makeBranch(`e-c1-gc${j}`, "c1", gc.id));
      }

      // Verify existing & pinned nodes have strictly 0 displacement
      for (const snap of origSnapshot) {
        const found = nodes.find((n) => n.id === snap.id);
        expect(found?.x).toBe(snap.x);
        expect(found?.y).toBe(snap.y);
      }

      // Verify zero overlap and >= 24px gap across ALL pairs
      assertAllPairsMinGap(nodes, AUTO_LAYOUT_MIN_GAP_PX);
    });

    it("respects measured nodeSizes map over fallback heights", () => {
      const parent = makeNode("p", { x: 0, y: 0, width: 300, height: null });
      const blocker = makeNode("b", { x: 380, y: 0, width: 300, height: null });
      const nodeSizes = new Map<string, NodeSizeInput>([
        ["p", { width: 300, height: 120 }],
        ["b", { width: 300, height: 420 }],
      ]);

      const pos = placeNewBrainstormNode({
        parentId: "p",
        newNodeSize: { width: 300, height: 150 },
        nodes: [parent, blocker],
        edges: [],
        nodeSizes,
      });

      const created = makeNode("c1", { x: pos.x, y: pos.y, width: 300, height: 150 });
      nodeSizes.set("c1", { width: 300, height: 150 });
      assertAllPairsMinGap([parent, blocker, created], AUTO_LAYOUT_MIN_GAP_PX, nodeSizes);
    });
  });

  describe("layoutReparentedSubtree", () => {
    it("translates reparented subtree preserving internal relative offsets, >= 24px gap, and 0 movement of unrelated nodes", () => {
      const rootA = makeNode("rootA", { x: 0, y: 0, width: 300, height: 180, isRoot: true });
      const subRoot = makeNode("subRoot", {
        x: 380,
        y: 0,
        width: 300,
        height: 160,
        parentId: "rootA",
      });
      const subChild1 = makeNode("subChild1", {
        x: 760,
        y: -90,
        width: 300,
        height: 160,
        parentId: "subRoot",
      });
      const subChild2 = makeNode("subChild2", {
        x: 760,
        y: 110,
        width: 300,
        height: 160,
        parentId: "subRoot",
      });

      const rootB = makeNode("rootB", { x: 0, y: 600, width: 300, height: 180, isRoot: true });
      const unrelatedBChild = makeNode("bChild", {
        x: 380,
        y: 600,
        width: 300,
        height: 180,
        parentId: "rootB",
      });

      const nodes = [rootA, subRoot, subChild1, subChild2, rootB, unrelatedBChild];
      const edges = [
        makeBranch("e1", "rootA", "subRoot"),
        makeBranch("e2", "subRoot", "subChild1"),
        makeBranch("e3", "subRoot", "subChild2"),
        makeBranch("e4", "rootB", "bChild"),
      ];

      const origDx1 = subChild1.x - subRoot.x;
      const origDy1 = subChild1.y - subRoot.y;
      const origDx2 = subChild2.x - subRoot.x;
      const origDy2 = subChild2.y - subRoot.y;

      const delta = layoutReparentedSubtree({
        nodeId: "subRoot",
        newParentId: "rootB",
        nodes,
        edges,
      });

      expect(delta.movedNodeIds).toEqual(
        expect.arrayContaining(["subRoot", "subChild1", "subChild2"]),
      );
      expect(delta.movedNodeIds).toHaveLength(3);
      expect(delta.positions.has("rootA")).toBe(false);
      expect(delta.positions.has("rootB")).toBe(false);
      expect(delta.positions.has("bChild")).toBe(false);

      const nextSubRoot = delta.positions.get("subRoot");
      const nextChild1 = delta.positions.get("subChild1");
      const nextChild2 = delta.positions.get("subChild2");
      expect(nextSubRoot).toBeDefined();
      expect(nextChild1).toBeDefined();
      expect(nextChild2).toBeDefined();
      if (!nextSubRoot || !nextChild1 || !nextChild2) {
        throw new Error("Expected moved subtree positions");
      }

      // Relative geometry preserved exactly
      expect(nextChild1.x - nextSubRoot.x).toBe(origDx1);
      expect(nextChild1.y - nextSubRoot.y).toBe(origDy1);
      expect(nextChild2.x - nextSubRoot.x).toBe(origDx2);
      expect(nextChild2.y - nextSubRoot.y).toBe(origDy2);

      // Previous positions recorded accurately for undo
      expect(delta.previousPositions.get("subRoot")).toEqual({ x: 380, y: 0 });
      expect(delta.previousPositions.get("subChild1")).toEqual({ x: 760, y: -90 });
      expect(delta.previousPositions.get("subChild2")).toEqual({ x: 760, y: 110 });

      const updatedNodes = nodes.map((n) => {
        const p = delta.positions.get(n.id);
        return p ? { ...n, x: p.x, y: p.y } : n;
      });
      assertAllPairsMinGap(updatedNodes, AUTO_LAYOUT_MIN_GAP_PX);
    });

    it("keeps pinned nodes strictly stationary (0 displacement) during reparent", () => {
      const rootA = makeNode("rootA", { x: 0, y: 0, isRoot: true });
      const subRoot = makeNode("subRoot", { x: 380, y: 0, parentId: "rootA" });
      const pinnedChild = makeNode("pinnedChild", { x: 760, y: 0, parentId: "subRoot" });
      const rootB = makeNode("rootB", { x: 0, y: 500, isRoot: true });
      const nodes = [rootA, subRoot, pinnedChild, rootB];
      const edges = [
        makeBranch("e1", "rootA", "subRoot"),
        makeBranch("e2", "subRoot", "pinnedChild"),
      ];

      const delta = layoutReparentedSubtree({
        nodeId: "subRoot",
        newParentId: "rootB",
        nodes,
        edges,
        pinnedNodeIds: new Set(["pinnedChild"]),
      });

      expect(delta.positions.has("subRoot")).toBe(true);
      expect(delta.positions.has("pinnedChild")).toBe(false);

      // Pinned root itself does not move at all
      const pinnedRootDelta = layoutReparentedSubtree({
        nodeId: "subRoot",
        newParentId: "rootB",
        nodes,
        edges,
        pinnedNodeIds: new Set(["subRoot"]),
      });
      expect(pinnedRootDelta.movedNodeIds).toHaveLength(0);
    });
  });

  describe("organizeWorkspaceLayout", () => {
    it("produces clean non-overlapping multi-group trees and restores 100% of prior coordinates via previousPositions", () => {
      // Deliberately messy overlapping coordinates across 2 rooted groups + 1 isolated node
      const g1Root = makeNode("g1r", {
        x: 40,
        y: 30,
        width: 300,
        height: 160,
        isRoot: true,
        createdAt: 1,
      });
      const g1A = makeNode("g1a", {
        x: 60,
        y: 40,
        width: 300,
        height: 180,
        parentId: "g1r",
        createdAt: 2,
      });
      const g1B = makeNode("g1b", {
        x: 50,
        y: 55,
        width: 300,
        height: 180,
        parentId: "g1r",
        createdAt: 3,
      });
      const g1A1 = makeNode("g1a1", {
        x: 70,
        y: 65,
        width: 320,
        height: 160,
        parentId: "g1a",
        createdAt: 4,
      });

      const g2Root = makeNode("g2r", {
        x: 90,
        y: 80,
        width: 300,
        height: 180,
        isRoot: true,
        createdAt: 5,
      });
      const g2A = makeNode("g2a", {
        x: 100,
        y: 90,
        width: 300,
        height: 160,
        parentId: "g2r",
        createdAt: 6,
      });

      const isolated = makeNode("iso", { x: 110, y: 95, width: 280, height: 160, createdAt: 7 });

      const originalNodes = [g1Root, g1A, g1B, g1A1, g2Root, g2A, isolated];
      const edges = [
        makeBranch("e1", "g1r", "g1a"),
        makeBranch("e2", "g1r", "g1b"),
        makeBranch("e3", "g1a", "g1a1"),
        makeBranch("e4", "g2r", "g2a"),
      ];

      const result = organizeWorkspaceLayout({
        nodes: originalNodes,
        edges,
      });

      expect(result.movedNodeIds.length).toBeGreaterThan(0);

      // Apply organized positions
      const organizedNodes = originalNodes.map((n) => {
        const next = result.positions.get(n.id);
        return next ? { ...n, x: next.x, y: next.y } : n;
      });

      // Zero overlap >= 24px across all nodes
      assertAllPairsMinGap(organizedNodes, AUTO_LAYOUT_MIN_GAP_PX);

      // Left-to-right tree column ordering preserved for group 1
      const posG1R = organizedNodes.find((n) => n.id === "g1r");
      const posG1A = organizedNodes.find((n) => n.id === "g1a");
      const posG1B = organizedNodes.find((n) => n.id === "g1b");
      const posG1A1 = organizedNodes.find((n) => n.id === "g1a1");
      const posG2R = organizedNodes.find((n) => n.id === "g2r");
      if (!posG1R || !posG1A || !posG1B || !posG1A1 || !posG2R) {
        throw new Error("Expected organized nodes");
      }
      expect(posG1A.x).toBe(posG1R.x + posG1R.width + AUTO_LAYOUT_COLUMN_GAP_PX);
      expect(posG1B.x).toBe(posG1A.x);
      expect(posG1A1.x).toBe(posG1A.x + posG1A.width + AUTO_LAYOUT_COLUMN_GAP_PX);

      // Inter-group gap >= 96px between group 1 and group 2
      const g1Bottom = Math.max(posG1R.y + 160, posG1A.y + 180, posG1B.y + 180, posG1A1.y + 160);
      expect(posG2R.y).toBeGreaterThanOrEqual(g1Bottom + AUTO_LAYOUT_GROUP_GAP_PX);

      // Revert using previousPositions restores 100% of coordinates identically
      const revertedNodes = organizedNodes.map((n) => {
        const prev = result.previousPositions.get(n.id);
        return prev ? { ...n, x: prev.x, y: prev.y } : n;
      });
      for (let i = 0; i < originalNodes.length; i += 1) {
        expect(revertedNodes[i]?.x).toBe(originalNodes[i]?.x);
        expect(revertedNodes[i]?.y).toBe(originalNodes[i]?.y);
      }
    });

    it("preserves pinned nodes at their exact coordinates and routes unpinned nodes around them", () => {
      const root = makeNode("r", {
        x: 0,
        y: 0,
        width: 300,
        height: 180,
        isRoot: true,
        createdAt: 1,
      });
      const pinned = makeNode("p", {
        x: 380,
        y: 0,
        width: 300,
        height: 180,
        parentId: "r",
        createdAt: 2,
      });
      const sibling = makeNode("s", {
        x: 390,
        y: 10,
        width: 300,
        height: 180,
        parentId: "r",
        createdAt: 3,
      });

      const result = organizeWorkspaceLayout({
        nodes: [root, pinned, sibling],
        edges: [makeBranch("e1", "r", "p"), makeBranch("e2", "r", "s")],
        pinnedNodeIds: new Set(["p"]),
        respectPinned: true,
      });

      expect(result.positions.has("p")).toBe(false);
      const organized = [root, pinned, sibling].map((n) => {
        const next = result.positions.get(n.id);
        return next ? { ...n, x: next.x, y: next.y } : n;
      });
      expect(organized.find((n) => n.id === "p")).toMatchObject({ x: 380, y: 0 });
      assertAllPairsMinGap(organized, AUTO_LAYOUT_MIN_GAP_PX);
    });

    it("[R2 P1-8] organizeWorkspaceLayout({ scope: 'group', rootNodeId }) is idempotent on repeated calls with zero downward drift and zero overlap with neighboring groups", () => {
      const g1Root = makeNode("g1-r", {
        x: 0,
        y: 200,
        width: 300,
        height: 180,
        isRoot: true,
        createdAt: 1,
      });
      const g1A = makeNode("g1-a", {
        x: 40,
        y: 220,
        width: 300,
        height: 180,
        parentId: "g1-r",
        createdAt: 2,
      });
      const g1B = makeNode("g1-b", {
        x: 60,
        y: 240,
        width: 300,
        height: 180,
        parentId: "g1-r",
        createdAt: 3,
      });
      const g1C = makeNode("g1-c", {
        x: 80,
        y: 260,
        width: 300,
        height: 180,
        parentId: "g1-r",
        createdAt: 4,
      });
      // Neighboring group positioned below group 1
      const g2Root = makeNode("g2-r", {
        x: 0,
        y: 800,
        width: 300,
        height: 180,
        isRoot: true,
        createdAt: 5,
      });

      const edges = [
        makeBranch("e1", "g1-r", "g1-a"),
        makeBranch("e2", "g1-r", "g1-b"),
        makeBranch("e3", "g1-r", "g1-c"),
      ];

      const run1 = organizeWorkspaceLayout({
        nodes: [g1Root, g1A, g1B, g1C, g2Root],
        edges,
        scope: "group",
        rootNodeId: "g1-r",
      });

      const afterRun1 = [g1Root, g1A, g1B, g1C, g2Root].map((n) => {
        const next = run1.positions.get(n.id);
        return next ? { ...n, x: next.x, y: next.y } : n;
      });
      // Group 2 stayed untouched and zero overlap across all pairs
      expect(afterRun1.find((n) => n.id === "g2-r")).toMatchObject({ x: 0, y: 800 });
      expect(afterRun1.find((n) => n.id === "g1-r")?.y).toBe(200);
      assertAllPairsMinGap(afterRun1, AUTO_LAYOUT_MIN_GAP_PX);

      // Second consecutive invocation must be strictly idempotent (zero drift)
      const run2 = organizeWorkspaceLayout({
        nodes: afterRun1,
        edges,
        scope: "group",
        rootNodeId: "g1-r",
      });
      expect(run2.movedNodeIds).toEqual([]);
      expect(run2.positions.size).toBe(0);
    });

    it("[R2 P1-9] organizeWorkspaceLayout({ scope: 'group' }) returns empty delta when rootNodeId is missing, empty, or inactive", () => {
      const n1 = makeNode("n1", { x: 10, y: 10, isRoot: true, createdAt: 1 });
      const n2 = makeNode("n2", { x: 20, y: 20, parentId: "n1", createdAt: 2 });
      const edges = [makeBranch("e1", "n1", "n2")];

      expect(
        organizeWorkspaceLayout({ nodes: [n1, n2], edges, scope: "group" }).movedNodeIds,
      ).toEqual([]);
      expect(
        organizeWorkspaceLayout({ nodes: [n1, n2], edges, scope: "group", rootNodeId: "   " })
          .movedNodeIds,
      ).toEqual([]);
      expect(
        organizeWorkspaceLayout({
          nodes: [n1, n2],
          edges,
          scope: "group",
          rootNodeId: "missing-id",
        }).movedNodeIds,
      ).toEqual([]);
    });
  });

  describe("[R2 P2-1 / P2-2 / P2-3] layoutReparentedSubtree robustness & performance", () => {
    it("[R2 P2-1] sub-pixel fractional coordinates never intrude into the >= 24px gap after rounding", () => {
      const parent = makeNode("p", { x: 0, y: 0, width: 300, height: 180, isRoot: true });
      // Blocker sits right where child would land horizontally, forcing vertical shift next to blocker
      const blocker = makeNode("b", { x: 380, y: 0, width: 300, height: 180 });
      // Subtree with fractional relative offsets that could round up/down by 0.5px
      const root = makeNode("sub-r", { x: 10.4, y: 500.6, width: 300, height: 180 });
      const leaf = makeNode("sub-c", {
        x: 390.8,
        y: 500.1,
        width: 300,
        height: 180,
        parentId: "sub-r",
      });
      const edges = [makeBranch("e-sub", "sub-r", "sub-c")];

      const delta = layoutReparentedSubtree({
        nodeId: "sub-r",
        newParentId: "p",
        nodes: [parent, blocker, root, leaf],
        edges,
      });

      const updated = [parent, blocker, root, leaf].map((n) => {
        const next = delta.positions.get(n.id);
        return next ? { ...n, x: next.x, y: next.y } : n;
      });
      assertAllPairsMinGap(updated, AUTO_LAYOUT_MIN_GAP_PX);
    });

    it("[R2 P2-2] returns empty result when newParentId is missing or inside the complete subtree (including pinned descendant)", () => {
      const root = makeNode("sub-r", { x: 0, y: 0, width: 300, height: 180, isRoot: true });
      const child = makeNode("sub-c", {
        x: 380,
        y: 0,
        width: 300,
        height: 180,
        parentId: "sub-r",
      });
      const edges = [makeBranch("e1", "sub-r", "sub-c")];

      // Missing parent
      expect(
        layoutReparentedSubtree({
          nodeId: "sub-r",
          newParentId: "non-existent",
          nodes: [root, child],
          edges,
        }).movedNodeIds,
      ).toEqual([]);

      // Self-parent
      expect(
        layoutReparentedSubtree({
          nodeId: "sub-r",
          newParentId: "sub-r",
          nodes: [root, child],
          edges,
        }).movedNodeIds,
      ).toEqual([]);

      // Pinned descendant inside subtree (not in movableSet, but IS in rawSubtreeSet!)
      expect(
        layoutReparentedSubtree({
          nodeId: "sub-r",
          newParentId: "sub-c",
          nodes: [root, child],
          edges,
          pinnedNodeIds: new Set(["sub-c"]),
        }).movedNodeIds,
      ).toEqual([]);
    });

    it("[R2 P2-3] filters self-loops in branch child lookup and stays fast on 300-node canvas", () => {
      const selfLoopNode = makeNode("self", {
        x: 0,
        y: 0,
        width: 300,
        height: 180,
        parentId: "self",
      });
      // Raw corrupted/remote self-loop edge bypassing createCanvasEdge validation
      const selfEdge: CanvasEdge = {
        id: "e-self",
        workspaceId: "ws-1",
        sourceNodeId: "self",
        targetNodeId: "self",
        kind: "branch",
        label: "",
        createdAt: 1_000,
        updatedAt: 1_000,
        deletedAt: null,
      };
      const placed = placeNewBrainstormNode({
        parentId: "self",
        newNodeSize: { width: 300, height: 180 },
        nodes: [selfLoopNode],
        edges: [selfEdge],
      });
      // First real child should sit directly centered (siblingIndex === 0), not offset by self-loop
      expect(placed.x).toBe(300 + AUTO_LAYOUT_COLUMN_GAP_PX);
      expect(placed.y).toBe(0);

      // 300-node stress test for findRigidSubtreeAnchor X-filtering
      const manyNodes: CanvasNode[] = [];
      for (let i = 0; i < 300; i += 1) {
        const col = i % 15;
        const row = Math.floor(i / 15);
        manyNodes.push(
          makeNode(`n-${i}`, {
            x: col * 360,
            y: row * 220,
            width: 300,
            height: 180,
            createdAt: i + 1,
          }),
        );
      }
      const startMs = performance.now();
      const delta = layoutReparentedSubtree({
        nodeId: "n-299",
        newParentId: "n-0",
        nodes: manyNodes,
        edges: [],
      });
      const elapsedMs = performance.now() - startMs;
      expect(delta.movedNodeIds).toEqual(["n-299"]);
      expect(elapsedMs).toBeLessThan(150);
    });
  });

  describe("[v0.8-M2] pure-title collapsed estimateNodeSize, high-density layout & relaxAfterNodeResize", () => {
    it("estimates compact collapsed pure-title capsule dimensions regardless of body/keyPoints/table rows, while expanded: true upper-bounds detail cards", () => {
      const baseAiMeta = {
        providerId: "demo-brainstorm",
        model: "demo-brainstorm-v08",
        status: "completed" as const,
        timestampLabel: "",
        keyPointsSource: "stream" as const,
      };
      const shortTitleNote = makeNode("t1", {
        width: 268,
        height: null,
        title: "工作快照",
        content: "",
      });
      const richBodyNote = makeNode("t2", {
        width: 268,
        height: null,
        title: "工作快照",
        content: "详细正文内容与补充说明。".repeat(20),
        aiMeta: {
          ...baseAiMeta,
          keyPoints: [
            "明确核心验收指标",
            "识别时间与人力边界",
            "聚焦：细化缓存一致性并补充方案对比表",
            "聚焦：补充灰度回滚与降级策略",
            "聚焦：压测吞吐与延迟基线",
          ],
        },
      });
      const longTitleNote = makeNode("t3", {
        width: 268,
        height: null,
        title: "不可信内容隔离与跨工具调用的权限边界安全约束设计方案",
        content: "详细正文",
      });
      const rootNote = makeNode("root-1", {
        width: 268,
        height: null,
        isRoot: true,
        title: "Agent Harness 核心架构设计拆解与演进全景",
        content: "详细正文",
      });

      const sShort = estimateNodeSize(shortTitleNote);
      const sRich = estimateNodeSize(richBodyNote);
      const sLong = estimateNodeSize(longTitleNote);
      const sRoot = estimateNodeSize(rootNote);

      // Collapsed single-line pure-title nodes: 34-44px tall, 140-230px wide
      expect(sShort.height).toBeGreaterThanOrEqual(34);
      expect(sShort.height).toBeLessThanOrEqual(44);
      expect(sShort.width).toBeGreaterThanOrEqual(140);
      expect(sShort.width).toBeLessThanOrEqual(230);

      // Adding rich keyPoints/body MUST NOT bloat collapsed height (stays pure-title capsule!)
      expect(sRich.height).toBe(sShort.height);

      // Long title wraps to 2 lines (54-62px tall) and caps at 230px
      expect(sLong.width).toBeLessThanOrEqual(230);
      expect(sLong.height).toBeGreaterThanOrEqual(54);
      expect(sLong.height).toBeLessThanOrEqual(62);

      // Root node allows up to 300px width and 38-62px height
      expect(sRoot.width).toBeLessThanOrEqual(300);
      expect(sRoot.height).toBeGreaterThanOrEqual(38);
      expect(sRoot.height).toBeLessThanOrEqual(62);

      // Expanded detail card estimation grows with content / keyPoints
      const expandedRich = estimateNodeSize(richBodyNote, { expanded: true });
      expect(expandedRich.width).toBe(300);
      expect(expandedRich.height).toBeGreaterThan(sRich.height + 100);

      // Table and timeline cards collapse to compact title + badge capsules by default
      const tallTable = createTableNode({
        id: "tbl",
        workspaceId: "ws-1",
        title: "方案对比表",
        width: 480,
        height: null,
        table: {
          caption: "关键指标对比",
          columns: [
            { id: "c1", label: "维度" },
            { id: "c2", label: "方案 A" },
            { id: "c3", label: "方案 B" },
          ],
          rows: Array.from({ length: 7 }, (_, i) => ({
            id: `r-${i}`,
            cells: { c1: `维度 ${i + 1}`, c2: "快速落地", c3: "长期扩展" },
          })),
        },
      });
      const collapsedTable = estimateNodeSize(tallTable);
      expect(collapsedTable.height).toBeGreaterThanOrEqual(34);
      expect(collapsedTable.height).toBeLessThanOrEqual(62);
      expect(collapsedTable.width).toBeLessThanOrEqual(268);
      expect(estimateNodeSize(tallTable, { expanded: true }).height).toBeGreaterThan(300);

      const tallTimeline = createTimelineTaskNode({
        id: "tl",
        workspaceId: "ws-1",
        title: "交付路线图",
        width: 480,
        height: null,
        timeline: {
          lane: "交付路线图",
          items: Array.from({ length: 7 }, (_, i) =>
            createTimelineTaskItem({
              id: `it-${i}`,
              title: `阶段任务 ${i + 1}`,
              status: "todo",
              priority: "medium",
              startRatio: i * 0.1,
              endRatio: Math.min(1, i * 0.1 + 0.2),
            }),
          ),
        },
      });
      const collapsedTimeline = estimateNodeSize(tallTimeline);
      expect(collapsedTimeline.height).toBeGreaterThanOrEqual(34);
      expect(collapsedTimeline.height).toBeLessThanOrEqual(62);
      expect(collapsedTimeline.width).toBeLessThanOrEqual(268);
      expect(estimateNodeSize(tallTimeline, { expanded: true }).height).toBeGreaterThan(260);
    });

    it("lays out a 4-layer 24-node pure-title tree with zero overlap, aligned columns, and 2.5-3x vertical density on 7 branches", () => {
      // 7-branch compactness check (v0.7 was ~1288px; v0.8 must be <= 450px -> >= 2.8x denser)
      const root7 = makeNode("r7", {
        x: 0,
        y: 0,
        height: null,
        isRoot: true,
        title: "Agent Harness",
        createdAt: 1,
      });
      const branches7 = Array.from({ length: 7 }, (_, i) =>
        makeNode(`b7-${i + 1}`, {
          x: 0,
          y: 0,
          height: null,
          parentId: "r7",
          title: `0${i + 1} 核心模块`,
          content: "大量正文内容不应撑开折叠态高度".repeat(12),
          createdAt: 10 + i,
        }),
      );
      const edges7 = branches7.map((b, i) => makeBranch(`e7-${i}`, "r7", b.id));
      const org7 = organizeWorkspaceLayout({ nodes: [root7, ...branches7], edges: edges7 });
      const placed7 = [root7, ...branches7].map((n) => {
        const p = org7.positions.get(n.id);
        return p ? { ...n, x: p.x, y: p.y } : n;
      });
      assertAllPairsMinGap(placed7, AUTO_LAYOUT_MIN_GAP_PX);
      const ys7 = placed7.filter((n) => n.id !== "r7").map((n) => n.y);
      const maxBottom7 = Math.max(
        ...placed7.filter((n) => n.id !== "r7").map((n) => n.y + estimateNodeSize(n).height),
      );
      const span7 = maxBottom7 - Math.min(...ys7);
      expect(span7).toBeLessThanOrEqual(450);

      // 4-layer 24-node tree: 1 root + 6 L1 + 12 L2 + 5 L3 = 24 nodes
      const nodes24: CanvasNode[] = [
        makeNode("l0", {
          x: 50,
          y: 50,
          height: null,
          isRoot: true,
          title: "Agent Harness 设计拆解",
          createdAt: 1,
        }),
      ];
      const edges24: CanvasEdge[] = [];
      let ts = 10;
      for (let i = 1; i <= 6; i += 1) {
        const l1Id = `l1-${i}`;
        nodes24.push(
          makeNode(l1Id, {
            x: 0,
            y: 0,
            height: null,
            parentId: "l0",
            title: `0${i} 模块阶段`,
            createdAt: ts++,
          }),
        );
        edges24.push(makeBranch(`e-0-${i}`, "l0", l1Id));
        for (let j = 1; j <= 2; j += 1) {
          const l2Id = `l2-${i}-${j}`;
          nodes24.push(
            makeNode(l2Id, {
              x: 0,
              y: 0,
              height: null,
              parentId: l1Id,
              title: `子议题 ${i}.${j}`,
              content: "叶子补充说明",
              createdAt: ts++,
            }),
          );
          edges24.push(makeBranch(`e-1-${i}-${j}`, l1Id, l2Id));
        }
      }
      for (let k = 1; k <= 5; k += 1) {
        const parentL2 = `l2-${Math.min(6, k)}-1`;
        const l3Id = `l3-${k}`;
        nodes24.push(
          makeNode(l3Id, {
            x: 0,
            y: 0,
            height: null,
            parentId: parentL2,
            title: `原子细节 ${k}`,
            content: "详细机制与实例",
            createdAt: ts++,
          }),
        );
        edges24.push(makeBranch(`e-2-${k}`, parentL2, l3Id));
      }
      expect(nodes24).toHaveLength(24);

      const org24 = organizeWorkspaceLayout({ nodes: nodes24, edges: edges24 });
      const placed24 = nodes24.map((n) => {
        const p = org24.positions.get(n.id);
        return p ? { ...n, x: p.x, y: p.y } : n;
      });
      assertAllPairsMinGap(placed24, AUTO_LAYOUT_MIN_GAP_PX);

      // Same-depth columns are strictly left-aligned
      const l1Xs = new Set(placed24.filter((n) => n.id.startsWith("l1-")).map((n) => n.x));
      const l2Xs = new Set(placed24.filter((n) => n.id.startsWith("l2-")).map((n) => n.x));
      const l3Xs = new Set(placed24.filter((n) => n.id.startsWith("l3-")).map((n) => n.x));
      expect(l1Xs.size).toBe(1);
      expect(l2Xs.size).toBe(1);
      expect(l3Xs.size).toBe(1);
      const l1X = [...l1Xs][0];
      const l2X = [...l2Xs][0];
      const l3X = [...l3Xs][0];
      const rootPlaced = placed24[0];
      expect(l1X).toBeDefined();
      expect(l2X).toBeDefined();
      expect(l3X).toBeDefined();
      expect(rootPlaced).toBeDefined();
      if (l1X !== undefined && l2X !== undefined && l3X !== undefined && rootPlaced) {
        expect(l1X).toBeGreaterThan(rootPlaced.x);
        expect(l2X).toBeGreaterThan(l1X);
        expect(l3X).toBeGreaterThan(l2X);
      }

      // Total tree height fits cleanly in one desktop viewport (~850px)
      const minY24 = Math.min(...placed24.map((n) => n.y));
      const maxY24 = Math.max(...placed24.map((n) => n.y + estimateNodeSize(n).height));
      expect(maxY24 - minY24).toBeLessThan(900);
    });

    it("pushes single-level and multi-level cascading siblings downward when a title grows from 1 line to 2 lines", () => {
      const root = makeNode("root", { x: 0, y: 0, height: null, isRoot: true, title: "根节点" });
      const above = makeNode("above", {
        x: 240,
        y: -50,
        height: null,
        parentId: "root",
        title: "上方节点",
      });
      // Updated card title grew from 1 line (36px) -> 2 lines (56px), while stale nodeSizes still says 36px
      const updated = makeNode("updated", {
        x: 240,
        y: 0,
        height: null,
        parentId: "root",
        title: "这是一条会被折行成两行展示的长标题节点测试文本内容",
      });
      const sib1 = makeNode("sib1", {
        x: 240,
        y: 36 + AUTO_LAYOUT_MIN_GAP_PX,
        height: null,
        parentId: "root",
        title: "兄弟节点 1",
      });
      const sib2 = makeNode("sib2", {
        x: 240,
        y: (36 + AUTO_LAYOUT_MIN_GAP_PX) * 2,
        height: null,
        parentId: "root",
        title: "兄弟节点 2",
      });
      const otherCol = makeNode("otherCol", {
        x: 600,
        y: 48,
        height: null,
        parentId: "updated",
        title: "右列子节点",
      });

      const staleNodeSizes = new Map<string, NodeSizeInput>([
        ["root", { width: 140, height: 40 }],
        ["above", { width: 140, height: 36 }],
        ["updated", { width: 230, height: 36 }],
        ["sib1", { width: 140, height: 36 }],
        ["sib2", { width: 140, height: 36 }],
        ["otherCol", { width: 140, height: 36 }],
      ]);

      const nodes = [root, above, updated, sib1, sib2, otherCol];
      const delta = relaxAfterNodeResize({
        updatedNodeIds: ["updated"],
        nodes,
        edges: [],
        nodeSizes: staleNodeSizes,
      });

      // Stable-anchor invariants: updated node, node strictly above, and other columns NEVER move
      expect(delta.positions.has("updated")).toBe(false);
      expect(delta.positions.has("root")).toBe(false);
      expect(delta.positions.has("above")).toBe(false);
      expect(delta.positions.has("otherCol")).toBe(false);

      // Both sib1 and sib2 cascaded downward cleanly
      expect(delta.movedNodeIds).toEqual(["sib1", "sib2"]);
      expect(delta.previousPositions.get("sib1")).toEqual({
        x: 240,
        y: 36 + AUTO_LAYOUT_MIN_GAP_PX,
      });
      expect(delta.previousPositions.get("sib2")).toEqual({
        x: 240,
        y: (36 + AUTO_LAYOUT_MIN_GAP_PX) * 2,
      });

      const updatedEstimatedH = estimateNodeSize(updated).height;
      const effectiveSizes = new Map(staleNodeSizes);
      effectiveSizes.set("updated", { width: 230, height: updatedEstimatedH });

      const afterNodes = nodes.map((n) => {
        const p = delta.positions.get(n.id);
        return p ? { ...n, x: p.x, y: p.y } : n;
      });
      assertAllPairsMinGap(afterNodes, AUTO_LAYOUT_MIN_GAP_PX, effectiveSizes);

      // previousPositions losslessly restores every moved node
      const restored = afterNodes.map((n) => {
        const prev = delta.previousPositions.get(n.id);
        return prev ? { ...n, x: prev.x, y: prev.y } : n;
      });
      expect(restored.find((n) => n.id === "sib1")?.y).toBe(36 + AUTO_LAYOUT_MIN_GAP_PX);
      expect(restored.find((n) => n.id === "sib2")?.y).toBe((36 + AUTO_LAYOUT_MIN_GAP_PX) * 2);
    });

    it("keeps pinned and busy nodes strictly stationary (0 displacement) and skips pushed nodes cleanly past pinned obstacles below", () => {
      const gap = AUTO_LAYOUT_MIN_GAP_PX;
      const updated = makeNode("u", { x: 420, y: 0, width: 340, height: 340 });
      const movable = makeNode("m", { x: 420, y: 224, width: 340, height: 180 });
      // Pinned obstacle sits where `m` would otherwise land
      const pinned = makeNode("p", { x: 420, y: 450, width: 340, height: 180 });
      // Busy node also right below pinned obstacle
      const busy = makeNode("b", { x: 420, y: 450 + 180 + gap, width: 340, height: 180 });
      // Movable tail right below busy node
      const tail = makeNode("t", { x: 420, y: 450 + (180 + gap) * 2, width: 340, height: 180 });

      const nodes = [updated, movable, pinned, busy, tail];
      const delta = relaxAfterNodeResize({
        updatedNodeIds: ["u"],
        nodes,
        edges: [],
        pinnedNodeIds: new Set(["p"]),
        busyNodeIds: new Set(["b"]),
      });

      expect(delta.positions.has("u")).toBe(false);
      expect(delta.positions.has("p")).toBe(false);
      expect(delta.positions.has("b")).toBe(false);

      const expectedM = 450 + (180 + gap) * 2;
      const expectedT = expectedM + 180 + gap;
      expect(delta.positions.get("m")).toEqual({ x: 420, y: expectedM });
      expect(delta.positions.get("t")).toEqual({ x: 420, y: expectedT });

      const afterNodes = nodes.map((n) => {
        const p = delta.positions.get(n.id);
        return p ? { ...n, x: p.x, y: p.y } : n;
      });
      assertAllPairsMinGap(afterNodes, AUTO_LAYOUT_MIN_GAP_PX);
    });

    it("guards safely against non-finite (NaN / Infinity) coordinates without crashing or emitting NaN", () => {
      const updated = makeNode("u", { x: 420, y: 0, width: 340, height: 320 });
      const sib = makeNode("s", { x: 420, y: 200, width: 340, height: 180 });
      const badNaN = makeNode("bad-nan", {
        x: Number.NaN,
        y: Number.NaN,
        width: 340,
        height: 180,
      });
      const badInf = makeNode("bad-inf", {
        x: 420,
        y: Number.POSITIVE_INFINITY,
        width: 340,
        height: 180,
      });

      const delta = relaxAfterNodeResize({
        updatedNodeIds: ["u"],
        nodes: [updated, sib, badNaN, badInf],
        edges: [],
      });

      expect(delta.movedNodeIds).toEqual(["s"]);
      const nextS = delta.positions.get("s");
      expect(nextS).toEqual({ x: 420, y: 320 + AUTO_LAYOUT_MIN_GAP_PX });
      expect(Number.isFinite(nextS?.x)).toBe(true);
      expect(Number.isFinite(nextS?.y)).toBe(true);
      expect(delta.positions.has("bad-nan")).toBe(false);
      expect(delta.positions.has("bad-inf")).toBe(false);

      // Non-finite updated node itself returns empty delta cleanly
      const badUpdated = makeNode("u-bad", { x: Number.NaN, y: 0, width: 340, height: 320 });
      const deltaBad = relaxAfterNodeResize({
        updatedNodeIds: ["u-bad"],
        nodes: [badUpdated, sib],
        edges: [],
      });
      expect(deltaBad.movedNodeIds).toEqual([]);
    });
  });

  describe("[v0.8-M2] expanded table calibration & fontScaleFactor-aware collapsed estimateNodeSize", () => {
    it("estimates expanded 4-8 row tables and multi-line headers conservatively while keeping collapsed table compact", () => {
      const table4Rows = createTableNode({
        id: "tbl-4",
        workspaceId: "ws-1",
        title: "方案指标对比",
        width: 480,
        height: null,
        table: {
          columns: [
            { id: "c1", label: "评估维度" },
            { id: "c2", label: "方案 A" },
            { id: "c3", label: "方案 B" },
          ],
          rows: Array.from({ length: 4 }, (_, i) => ({
            id: `r-${i}`,
            cells: { c1: `维度 ${i + 1}`, c2: "快速落地", c3: "长期扩展" },
          })),
        },
      });
      const table8Rows = createTableNode({
        id: "tbl-8",
        workspaceId: "ws-1",
        title: "方案指标对比",
        width: 480,
        height: null,
        table: {
          columns: table4Rows.table.columns,
          rows: Array.from({ length: 8 }, (_, i) => ({
            id: `r-${i}`,
            cells: { c1: `维度 ${i + 1}`, c2: "快速落地", c3: "长期扩展" },
          })),
        },
      });
      const tableMultiLineHeaders = createTableNode({
        id: "tbl-multiline-hdr",
        workspaceId: "ws-1",
        title: "方案指标对比",
        width: 480,
        height: null,
        table: {
          columns: [
            { id: "c1", label: "核心业务架构评估维度说明" },
            { id: "c2", label: "方案 A（短期快速上线成本估算）" },
            { id: "c3", label: "方案 B（长期多租户水平扩展收益）" },
          ],
          rows: table4Rows.table.rows,
        },
      });

      // Collapsed table pills stay compact regardless of row count
      expect(estimateNodeSize(table4Rows).height).toBeLessThanOrEqual(44);
      expect(estimateNodeSize(table8Rows).height).toBeLessThanOrEqual(44);

      // Expanded table estimation still scales conservatively with rows & wrapped headers
      const h4 = estimateNodeSize(table4Rows, { expanded: true }).height;
      const h8 = estimateNodeSize(table8Rows, { expanded: true }).height;
      const hMultiHdr = estimateNodeSize(tableMultiLineHeaders, { expanded: true }).height;
      expect(h4).toBeGreaterThanOrEqual(260);
      expect(h8).toBeGreaterThanOrEqual(400);
      expect(h8 - h4).toBeGreaterThanOrEqual(4 * 36);
      expect(hMultiHdr).toBeGreaterThanOrEqual(h4 + 19);
    });

    it("scales collapsed note, table, and timeline dimensions proportionally when fontScaleFactor > 1 and keeps layout stable", () => {
      const compactNote = makeNode("compact-note", {
        width: 268,
        height: null,
        title: "高密度精简笔记卡片",
        content: "详细正文内容",
      });
      const kpNote = makeNode("kp-note", {
        width: 268,
        height: null,
        title: "核心架构权衡",
        content: "",
        aiMeta: {
          providerId: "demo",
          model: "demo",
          status: "completed",
          timestampLabel: "",
          keyPoints: ["要点 1", "要点 2", "要点 3"],
          keyPointsSource: "stream",
        },
      });
      const tbl = createTableNode({
        id: "tbl-scale",
        workspaceId: "ws-1",
        title: "字号缩放表格",
        width: 480,
        height: null,
        table: {
          columns: [
            { id: "c1", label: "指标名称" },
            { id: "c2", label: "目标基线" },
          ],
          rows: Array.from({ length: 5 }, (_, i) => ({
            id: `r-${i}`,
            cells: { c1: `指标 ${i + 1}`, c2: "达标" },
          })),
        },
      });
      const tl = createTimelineTaskNode({
        id: "tl-scale",
        workspaceId: "ws-1",
        title: "字号缩放时间线",
        width: 480,
        height: null,
        timeline: {
          lane: "字号缩放时间线",
          description: "记录关键里程碑",
          items: Array.from({ length: 5 }, (_, i) =>
            createTimelineTaskItem({
              id: `it-${i}`,
              title: `阶段任务 ${i + 1}`,
              status: "todo",
              priority: "medium",
              startRatio: i * 0.15,
              endRatio: Math.min(1, i * 0.15 + 0.2),
            }),
          ),
        },
      });

      const noteStd = estimateNodeSize(compactNote, { fontScaleFactor: 1 }).height;
      const noteLarge = estimateNodeSize(compactNote, { fontScaleFactor: 1.125 }).height;
      const noteXLarge = estimateNodeSize(compactNote, { fontScaleFactor: 1.25 }).height;
      expect(noteLarge).toBeGreaterThan(noteStd);
      expect(noteXLarge).toBeGreaterThan(noteLarge);

      expect(estimateNodeSize(kpNote, { fontScaleFactor: 1.25 }).height).toBeGreaterThan(
        estimateNodeSize(kpNote, { fontScaleFactor: 1 }).height,
      );
      expect(estimateNodeSize(tbl, { fontScaleFactor: 1.25 }).height).toBeGreaterThan(
        estimateNodeSize(tbl, { fontScaleFactor: 1 }).height,
      );
      expect(estimateNodeSize(tl, { fontScaleFactor: 1.25 }).height).toBeGreaterThan(
        estimateNodeSize(tl, { fontScaleFactor: 1 }).height,
      );

      // organizeWorkspaceLayout propagates fontScaleFactor when resolving collapsed node sizes
      const sibA = makeNode("sib-a", {
        x: 0,
        y: 0,
        width: 268,
        height: null,
        title: compactNote.title,
        content: compactNote.content,
        isRoot: true,
        createdAt: 1,
      });
      const sibB = makeNode("sib-b", {
        x: 0,
        y: 10,
        width: 268,
        height: null,
        title: compactNote.title,
        content: compactNote.content,
        parentId: "sib-a",
        createdAt: 2,
      });
      const sibC = makeNode("sib-c", {
        x: 0,
        y: 20,
        width: 268,
        height: null,
        title: compactNote.title,
        content: compactNote.content,
        parentId: "sib-a",
        createdAt: 3,
      });
      const organized = organizeWorkspaceLayout({
        nodes: [sibA, sibB, sibC],
        edges: [makeBranch("e1", "sib-a", "sib-b"), makeBranch("e2", "sib-a", "sib-c")],
        fontScaleFactor: 1.25,
      });
      const posB = organized.positions.get("sib-b");
      const posC = organized.positions.get("sib-c");
      expect(posB).toBeDefined();
      expect(posC).toBeDefined();
      if (posB && posC) {
        expect(Math.abs(posC.y - posB.y)).toBeGreaterThanOrEqual(
          noteXLarge + AUTO_LAYOUT_MIN_GAP_PX,
        );
      }

      // Expanded: false layout stability — mutating body content/keyPoints produces identical layout coords
      const sibCRich = {
        ...sibC,
        content: "新增的 500 字详细正文不会改变折叠态纯标题树的布局坐标。".repeat(20),
      };
      const organizedRich = organizeWorkspaceLayout({
        nodes: [sibA, sibB, sibCRich],
        edges: [makeBranch("e1", "sib-a", "sib-b"), makeBranch("e2", "sib-a", "sib-c")],
        fontScaleFactor: 1.25,
      });
      expect(organizedRich.positions.get("sib-b")).toEqual(posB);
      expect(organizedRich.positions.get("sib-c")).toEqual(posC);
    });

    it("[v0.8-M2 R2 P1-9] aligns implicit depth-0 root promotion layout width (300px) with rendered width in placeNewBrainstormNode & organizeWorkspaceLayout", () => {
      // Implicit root: isRoot === false, parentId === null, long title -> renders as root tier (300px max width)
      const implicitRoot = makeNode("implicit-root", {
        x: 0,
        y: 0,
        height: null,
        isRoot: false,
        parentId: null,
        title: "一个足够长的隐式根节点标题用于验证三百像素宽度与子节点无横向重叠",
        createdAt: 1,
      });
      const rootRenderedSize = estimateNodeSize(implicitRoot, { expanded: false, isRoot: true });
      const leafSize = estimateNodeSize(implicitRoot, { expanded: false, isRoot: false });
      expect(rootRenderedSize.width).toBe(300);
      expect(leafSize.width).toBe(230);

      // Even if stale nodeSizes cached the pre-promotion 230px leaf width, resolveLayoutNodeSize({ isRoot: true }) upgrades to 300px
      const staleLeafSizes = new Map<string, NodeSizeInput>([
        ["implicit-root", { width: 230, height: 36 }],
      ]);
      const resolvedRoot = resolveLayoutNodeSize(implicitRoot, staleLeafSizes, { isRoot: true });
      expect(resolvedRoot.width).toBe(300);

      // 1. placeNewBrainstormNode with implicit depth-0 root parent -> child placed at x >= 0 + 300 + 60 = 360
      const placedChild = placeNewBrainstormNode({
        parentId: implicitRoot.id,
        newNodeKind: "note",
        nodes: [implicitRoot],
        edges: [],
        nodeSizes: staleLeafSizes,
      });
      expect(placedChild.x).toBeGreaterThanOrEqual(
        implicitRoot.x + rootRenderedSize.width + AUTO_LAYOUT_COLUMN_GAP_PX,
      );

      // 2. organizeWorkspaceLayout with implicit depth-0 root + 2 children -> column 1 starts at x >= 360
      const child1 = makeNode("c1", {
        x: 200,
        y: 0,
        height: null,
        parentId: implicitRoot.id,
        title: "子分支 1",
        createdAt: 2,
      });
      const child2 = makeNode("c2", {
        x: 200,
        y: 60,
        height: null,
        parentId: implicitRoot.id,
        title: "子分支 2",
        createdAt: 3,
      });
      const organized = organizeWorkspaceLayout({
        nodes: [implicitRoot, child1, child2],
        edges: [makeBranch("e1", implicitRoot.id, "c1"), makeBranch("e2", implicitRoot.id, "c2")],
        nodeSizes: staleLeafSizes,
      });
      const pos1 = organized.positions.get("c1");
      const pos2 = organized.positions.get("c2");
      expect(pos1).toBeDefined();
      expect(pos2).toBeDefined();
      if (pos1 && pos2) {
        expect(pos1.x).toBeGreaterThanOrEqual(
          implicitRoot.x + rootRenderedSize.width + AUTO_LAYOUT_COLUMN_GAP_PX,
        );
        expect(pos2.x).toBe(pos1.x);
      }
    });
  });
});
