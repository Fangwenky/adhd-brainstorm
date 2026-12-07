import {
  type CanvasNode,
  createAiBranchNode,
  createNoteNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  DEFAULT_CARD_WIDTHS,
} from "@adhd-brainstorm/shared";
import { describe, expect, it } from "vitest";
import {
  BRANCH_COLUMN_GAP_PX,
  type CardRect,
  CONSERVATIVE_CARD_HEIGHTS,
  collectCardRects,
  computeRectIntersectionArea,
  placeIndependentCard,
  placeIndependentCards,
  placeParentedBranches,
  rectsOverlapWithClearance,
  SPAWN_AI_BRANCH_WIDTH_PX,
  SPAWN_CLEARANCE_PX,
} from "./placement.js";

function assertZeroOverlapAndClearance(
  placed: readonly CardRect[],
  existing: readonly CardRect[],
  clearance = SPAWN_CLEARANCE_PX,
): void {
  const allPlaced: CardRect[] = [];
  for (const rect of placed) {
    for (const obstacle of existing) {
      expect(computeRectIntersectionArea(rect, obstacle)).toBe(0);
      expect(rectsOverlapWithClearance(rect, obstacle, clearance)).toBe(false);
    }
    for (const peer of allPlaced) {
      expect(computeRectIntersectionArea(rect, peer)).toBe(0);
      expect(rectsOverlapWithClearance(rect, peer, clearance)).toBe(false);
    }
    allPlaced.push(rect);
  }
}

describe("collision-free spawn placement", () => {
  it("places parented follow-up branch ('追问分支') with 0 overlap and >= 28px clearance against frozen A and reading card C", () => {
    const nodeA = createAiBranchNode({
      id: "A",
      workspaceId: "ws-hub-0",
      x: 0,
      y: 0,
      width: 420,
      prompt: "Root A",
      content: "Root answer",
    });
    const nodeB = createAiBranchNode({
      id: "B",
      workspaceId: "ws-hub-0",
      parentId: "A",
      x: 520,
      y: -110,
      width: 400,
      prompt: "Child B",
      content: "Child B answer",
    });
    const nodeC = createAiBranchNode({
      id: "C",
      workspaceId: "ws-hub-0",
      parentId: "A",
      x: 520,
      y: 230,
      width: 400,
      prompt: "Child C (reading card)",
      content: "Child C answer",
    });

    const existingNodes: CanvasNode[] = [nodeA, nodeB, nodeC];
    // Real measured DOM heights (both A and C are conceptually frozen)
    const measuredHeights = new Map<string, number>([
      ["A", 310],
      ["B", 270],
      ["C", 320],
    ]);

    const positions = placeParentedBranches({
      parent: nodeA,
      existingNodes,
      count: 1,
      measuredHeights,
    });

    expect(positions).toHaveLength(1);
    const pos = positions[0];
    if (!pos) {
      throw new Error("Expected placed branch position");
    }
    // Should align in ideal column to the right of A and step cleanly past C's true bottom (230 + 320 = 550)
    expect(pos.x).toBe(nodeA.x + nodeA.width + BRANCH_COLUMN_GAP_PX);
    expect(pos.y).toBeGreaterThanOrEqual(230 + 320 + SPAWN_CLEARANCE_PX);

    const existingRects = collectCardRects(existingNodes, measuredHeights);
    const placedRect: CardRect = {
      x: pos.x,
      y: pos.y,
      width: SPAWN_AI_BRANCH_WIDTH_PX,
      height: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
    };
    assertZeroOverlapAndClearance([placedRect], existingRects);
  });

  it("places parentless '另开问题' near reference card A without ever landing on hardcoded (120, 80) or overlapping A/C", () => {
    const nodeA = createAiBranchNode({
      id: "A",
      workspaceId: "ws-hub-0",
      x: 0,
      y: 0,
      width: 420,
      prompt: "Root A",
      content: "Root answer",
    });
    const nodeC = createAiBranchNode({
      id: "C",
      workspaceId: "ws-hub-0",
      parentId: "A",
      x: 520,
      y: 230,
      width: 400,
      prompt: "Child C",
      content: "Child C answer",
    });
    const existingNodes: CanvasNode[] = [nodeA, nodeC];
    const measuredHeights = new Map<string, number>([
      ["A", 290],
      ["C", 310],
    ]);

    const pos = placeIndependentCard({
      existingNodes,
      measuredHeights,
      cardKind: "ai_branch",
      referenceNodeId: "A",
    });

    expect(pos).not.toEqual({ x: 120, y: 80 });
    const existingRects = collectCardRects(existingNodes, measuredHeights);
    const placedRect: CardRect = {
      x: pos.x,
      y: pos.y,
      width: SPAWN_AI_BRANCH_WIDTH_PX,
      height: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
    };
    assertZeroOverlapAndClearance([placedRect], existingRects);
  });

  it("places 1-to-N parallel batch branches (3 branches) with 0 overlap against existing cards AND 0 pairwise overlap", () => {
    const nodeA = createAiBranchNode({
      id: "A",
      workspaceId: "ws-hub-0",
      x: 0,
      y: 0,
      width: 420,
      prompt: "Root A",
    });
    const nodeB = createAiBranchNode({
      id: "B",
      workspaceId: "ws-hub-0",
      parentId: "A",
      x: 520,
      y: -110,
      width: 400,
      prompt: "B",
    });
    const nodeC = createAiBranchNode({
      id: "C",
      workspaceId: "ws-hub-0",
      parentId: "A",
      x: 520,
      y: 230,
      width: 400,
      prompt: "C",
    });
    const nodeF = createAiBranchNode({
      id: "F",
      workspaceId: "ws-hub-0",
      parentId: "C",
      x: 1010,
      y: 260,
      width: 360,
      prompt: "F",
    });
    const nodeD = createNoteNode({
      id: "D",
      workspaceId: "ws-hub-0",
      x: -40,
      y: 420,
      width: 340,
    });
    const nodeE = createTimelineTaskNode({
      id: "E",
      workspaceId: "ws-hub-0",
      x: 0,
      y: 650,
      width: 480,
      title: "Timeline",
      timeline: {
        items: [createTimelineTaskItem({ id: "t1", title: "Task 1" })],
      },
    });

    const existingNodes: CanvasNode[] = [nodeA, nodeB, nodeC, nodeF, nodeD, nodeE];
    const measuredHeights = new Map<string, number>([
      ["A", 300],
      ["B", 270],
      ["C", 300],
      ["F", 240],
      ["D", 210],
      ["E", 250],
    ]);

    const positions = placeParentedBranches({
      parent: nodeA,
      existingNodes,
      count: 3,
      measuredHeights,
    });

    expect(positions).toHaveLength(3);
    const existingRects = collectCardRects(existingNodes, measuredHeights);
    const placedRects: CardRect[] = positions.map((pos) => ({
      x: pos.x,
      y: pos.y,
      width: SPAWN_AI_BRANCH_WIDTH_PX,
      height: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
    }));
    assertZeroOverlapAndClearance(placedRects, existingRects);
  });

  it("places new free notes and new timeline task cards ('转待办') with 0 overlap against existing cards", () => {
    const nodeA = createAiBranchNode({
      id: "A",
      workspaceId: "ws-1",
      x: 0,
      y: 0,
      width: 420,
      prompt: "A",
    });
    const nodeC = createAiBranchNode({
      id: "C",
      workspaceId: "ws-1",
      x: 520,
      y: 230,
      width: 400,
      prompt: "C",
    });
    const existingNodes: CanvasNode[] = [nodeA, nodeC];
    const measuredHeights = new Map<string, number>([
      ["A", 280],
      ["C", 290],
    ]);

    // 1. New free note spawned when viewport center is directly over reading card C
    const notePos = placeIndependentCard({
      existingNodes,
      measuredHeights,
      cardKind: "note",
      cardWidth: DEFAULT_CARD_WIDTHS.note,
      viewportCenter: { x: 720, y: 375 },
    });
    const noteRect: CardRect = {
      x: notePos.x,
      y: notePos.y,
      width: DEFAULT_CARD_WIDTHS.note,
      height: CONSERVATIVE_CARD_HEIGHTS.note,
    };

    const existingRects = collectCardRects(existingNodes, measuredHeights);
    assertZeroOverlapAndClearance([noteRect], existingRects);

    // 2. New timeline card spawned from '转待办' on card A (including the newly created note as obstacle)
    const noteNode = createNoteNode({
      id: "note-1",
      workspaceId: "ws-1",
      x: notePos.x,
      y: notePos.y,
      width: DEFAULT_CARD_WIDTHS.note,
    });
    const nodesWithNote: CanvasNode[] = [...existingNodes, noteNode];
    const tlPos = placeIndependentCard({
      existingNodes: nodesWithNote,
      measuredHeights,
      cardKind: "timeline_task",
      cardWidth: DEFAULT_CARD_WIDTHS.timeline_task,
      referenceNodeId: "A",
    });
    const tlRect: CardRect = {
      x: tlPos.x,
      y: tlPos.y,
      width: DEFAULT_CARD_WIDTHS.timeline_task,
      height: CONSERVATIVE_CARD_HEIGHTS.timeline_task,
    };

    assertZeroOverlapAndClearance([tlRect], collectCardRects(nodesWithNote, measuredHeights));
  });

  it("falls back to conservative heights (260 / 200 / 240) for unmeasured cards and still achieves 0 overlap", () => {
    const aiNode = createAiBranchNode({
      id: "ai-1",
      workspaceId: "ws-1",
      x: 0,
      y: 0,
      width: 420,
      prompt: "Unmeasured AI",
    });
    const noteNode = createNoteNode({
      id: "note-1",
      workspaceId: "ws-1",
      x: 492,
      y: 0,
      width: 340,
    });
    const tlNode = createTimelineTaskNode({
      id: "tl-1",
      workspaceId: "ws-1",
      x: 492,
      y: 230,
      width: 480,
      title: "Unmeasured TL",
    });

    const existingNodes: CanvasNode[] = [aiNode, noteNode, tlNode];
    const rects = collectCardRects(existingNodes);
    expect(rects.find((r) => r.id === "ai-1")?.height).toBe(260);
    expect(rects.find((r) => r.id === "note-1")?.height).toBe(200);
    expect(rects.find((r) => r.id === "tl-1")?.height).toBe(240);

    const [branchPos] = placeParentedBranches({
      parent: aiNode,
      existingNodes,
      count: 1,
    });
    if (!branchPos) {
      throw new Error("Expected placed branch position");
    }
    expect(branchPos.y).toBeGreaterThanOrEqual(230 + 240 + SPAWN_CLEARANCE_PX);

    assertZeroOverlapAndClearance(
      [
        {
          x: branchPos.x,
          y: branchPos.y,
          width: SPAWN_AI_BRANCH_WIDTH_PX,
          height: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
        },
      ],
      rects,
    );
  });

  it("shifts right to the next column when the primary column is heavily packed past vertical travel budget", () => {
    const parent = createAiBranchNode({
      id: "P",
      workspaceId: "ws-1",
      x: 0,
      y: 0,
      width: 420,
      prompt: "Parent",
    });
    const firstColX = parent.x + parent.width + BRANCH_COLUMN_GAP_PX;
    // Stack 4 tall cards in the first column so vertical travel exceeds budget
    const packedColumn: CanvasNode[] = [0, 1, 2, 3].map((i) =>
      createAiBranchNode({
        id: `col0-${i}`,
        workspaceId: "ws-1",
        parentId: "P",
        x: firstColX,
        y: i * 300,
        width: 400,
        prompt: `Stacked ${i}`,
      }),
    );

    const existingNodes: CanvasNode[] = [parent, ...packedColumn];
    const [pos] = placeParentedBranches({
      parent,
      existingNodes,
      count: 1,
      maxVerticalTravel: 900,
    });

    if (!pos) {
      throw new Error("Expected placed branch position");
    }
    expect(pos.x).toBe(firstColX + SPAWN_AI_BRANCH_WIDTH_PX + BRANCH_COLUMN_GAP_PX);
    expect(pos.y).toBe(parent.y);

    assertZeroOverlapAndClearance(
      [
        {
          x: pos.x,
          y: pos.y,
          width: SPAWN_AI_BRANCH_WIDTH_PX,
          height: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
        },
      ],
      collectCardRects(existingNodes),
    );
  });

  it("places multiple parentless cards in a batch with zero pairwise overlap", () => {
    const nodeA = createAiBranchNode({
      id: "A",
      workspaceId: "ws-1",
      x: 0,
      y: 0,
      width: 420,
      prompt: "A",
    });
    const positions = placeIndependentCards({
      existingNodes: [nodeA],
      count: 3,
      cardKind: "ai_branch",
      referenceNodeId: "A",
    });

    expect(positions).toHaveLength(3);
    assertZeroOverlapAndClearance(
      positions.map((pos) => ({
        x: pos.x,
        y: pos.y,
        width: SPAWN_AI_BRANCH_WIDTH_PX,
        height: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
      })),
      collectCardRects([nodeA]),
    );
  });
});
