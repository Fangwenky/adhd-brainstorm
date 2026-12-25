import { describe, expect, it } from "vitest";
import { createCanvasEdge, createNoteNode } from "../schema/domain.js";
import {
  collectAncestorIdsToReveal,
  collectTreeAncestorIds,
  computeSubtreeCollapseState,
  pruneStaleCollapsedIds,
  type SubtreeEdgeLike,
  type SubtreeNodeLike,
} from "./subtreeCollapse.js";

function makeNode(
  id: string,
  parentId: string | null = null,
  deletedAt: number | null = null,
): SubtreeNodeLike {
  return { id, parentId, deletedAt };
}

function makeEdge(
  id: string,
  sourceNodeId: string,
  targetNodeId: string,
  kind: "branch" | "cross_link" = "branch",
  deletedAt: number | null = null,
): SubtreeEdgeLike {
  return { id, sourceNodeId, targetNodeId, kind, deletedAt };
}

describe("subtreeCollapse pure graph engine", () => {
  it("computes hidden nodes, hidden edges, child counts, and +N counts on a deep multi-branch tree", () => {
    // root
    // ├── a
    // │   ├── a1
    // │   │   └── a1i
    // │   └── a2
    // └── b
    //     └── b1
    const nodes: SubtreeNodeLike[] = [
      makeNode("root", null),
      makeNode("a", "root"),
      makeNode("a1", "a"),
      makeNode("a1i", "a1"),
      makeNode("a2", "a"),
      makeNode("b", "root"),
      makeNode("b1", "b"),
    ];
    const edges: SubtreeEdgeLike[] = [
      makeEdge("e-root-a", "root", "a"),
      makeEdge("e-a-a1", "a", "a1"),
      makeEdge("e-a1-a1i", "a1", "a1i"),
      makeEdge("e-a-a2", "a", "a2"),
      makeEdge("e-root-b", "root", "b"),
      makeEdge("e-b-b1", "b", "b1"),
    ];

    const state = computeSubtreeCollapseState(nodes, edges, new Set(["a"]));

    expect(Array.from(state.hiddenNodeIds).sort()).toEqual(["a1", "a1i", "a2"]);
    expect(Array.from(state.hiddenEdgeIds).sort()).toEqual(["e-a-a1", "e-a-a2", "e-a1-a1i"]);
    expect(state.childCountByNodeId.get("root")).toBe(2);
    expect(state.childCountByNodeId.get("a")).toBe(2);
    expect(state.childCountByNodeId.get("a1")).toBe(1);
    expect(state.childCountByNodeId.get("a1i")).toBe(0);
    expect(state.childCountByNodeId.get("b")).toBe(1);
    expect(state.childCountByNodeId.get("b1")).toBe(0);
    expect(state.descendantCountByNodeId.get("root")).toBe(6);
    expect(state.descendantCountByNodeId.get("a")).toBe(3);
    expect(state.descendantCountByNodeId.get("a1")).toBe(1);
    expect(state.descendantCountByNodeId.get("a1i")).toBe(0);
    expect(state.descendantCountByNodeId.get("b")).toBe(1);
    expect(state.descendantCountByNodeId.get("b1")).toBe(0);
    expect(state.hiddenDescendantCountByNodeId.get("a")).toBe(3);
    expect(state.hiddenDescendantCountByNodeId.has("b")).toBe(false);
    expect(Array.from(state.prunedCollapsedIds)).toEqual(["a"]);
  });

  it("supports parentId-only relationships and deduplicates overlapping branch edge + parentId", () => {
    const nodes: SubtreeNodeLike[] = [
      makeNode("root", null),
      makeNode("child-via-parent", "root"),
      makeNode("child-via-edge", null),
      makeNode("child-via-both", "root"),
    ];
    const edges: SubtreeEdgeLike[] = [
      makeEdge("e-edge", "root", "child-via-edge", "branch"),
      makeEdge("e-both", "root", "child-via-both", "branch"),
    ];

    const state = computeSubtreeCollapseState(nodes, edges, new Set(["root"]));

    expect(state.childCountByNodeId.get("root")).toBe(3);
    expect(state.hiddenDescendantCountByNodeId.get("root")).toBe(3);
    expect(Array.from(state.hiddenNodeIds).sort()).toEqual([
      "child-via-both",
      "child-via-edge",
      "child-via-parent",
    ]);
    expect(Array.from(state.hiddenEdgeIds).sort()).toEqual(["e-both", "e-edge"]);
  });

  it("strictly isolates cross_link edges from subtree ownership while hiding dangling cross_links", () => {
    const nodes: SubtreeNodeLike[] = [
      makeNode("root", null),
      makeNode("a", "root"),
      makeNode("a1", "a"),
      makeNode("b", "root"),
      makeNode("b1", "b"),
    ];
    const edges: SubtreeEdgeLike[] = [
      makeEdge("e-root-a", "root", "a", "branch"),
      makeEdge("e-a-a1", "a", "a1", "branch"),
      makeEdge("e-root-b", "root", "b", "branch"),
      makeEdge("e-b-b1", "b", "b1", "branch"),
      // cross_link from collapsed `a` to unrelated `b` -> must NOT hide `b` or hide this edge
      makeEdge("x-a-b", "a", "b", "cross_link"),
      // cross_link from visible `b` to hidden `a1` -> must hide edge, keep `b` visible
      makeEdge("x-b-a1", "b", "a1", "cross_link"),
      // cross_link from hidden `a1` to visible `b1` -> must hide edge, keep `b1` visible
      makeEdge("x-a1-b1", "a1", "b1", "cross_link"),
    ];

    const state = computeSubtreeCollapseState(nodes, edges, new Set(["a"]));

    expect(state.childCountByNodeId.get("a")).toBe(1);
    expect(state.hiddenDescendantCountByNodeId.get("a")).toBe(1);
    expect(Array.from(state.hiddenNodeIds)).toEqual(["a1"]);
    expect(state.hiddenNodeIds.has("b")).toBe(false);
    expect(state.hiddenNodeIds.has("b1")).toBe(false);

    // Branch edge a->a1 and both cross_links touching a1 are hidden; x-a-b remains visible.
    expect(Array.from(state.hiddenEdgeIds).sort()).toEqual(["e-a-a1", "x-a1-b1", "x-b-a1"]);
    expect(state.hiddenEdgeIds.has("x-a-b")).toBe(false);
  });

  it("preserves nested collapse memory and counts all descendants including nested collapsed subtrees", () => {
    // root -> a -> b -> c -> d, plus a -> a2
    const nodes: SubtreeNodeLike[] = [
      makeNode("root", null),
      makeNode("a", "root"),
      makeNode("a2", "a"),
      makeNode("b", "a"),
      makeNode("c", "b"),
      makeNode("d", "c"),
    ];
    const edges: SubtreeEdgeLike[] = [
      makeEdge("e1", "root", "a"),
      makeEdge("e2", "a", "a2"),
      makeEdge("e3", "a", "b"),
      makeEdge("e4", "b", "c"),
      makeEdge("e5", "c", "d"),
    ];

    // Both `a` and nested `b` are collapsed simultaneously.
    const bothCollapsed = computeSubtreeCollapseState(nodes, edges, new Set(["a", "b"]));
    expect(Array.from(bothCollapsed.hiddenNodeIds).sort()).toEqual(["a2", "b", "c", "d"]);
    expect(bothCollapsed.hiddenDescendantCountByNodeId.get("a")).toBe(4);
    expect(bothCollapsed.hiddenDescendantCountByNodeId.get("b")).toBe(2);
    expect(Array.from(bothCollapsed.prunedCollapsedIds).sort()).toEqual(["a", "b"]);

    // Expanding `a` keeps `b` collapsed and still hides `c` and `d`.
    const afterExpandingA = computeSubtreeCollapseState(nodes, edges, new Set(["b"]));
    expect(Array.from(afterExpandingA.hiddenNodeIds).sort()).toEqual(["c", "d"]);
    expect(afterExpandingA.hiddenNodeIds.has("a2")).toBe(false);
    expect(afterExpandingA.hiddenNodeIds.has("b")).toBe(false);
    expect(afterExpandingA.descendantCountByNodeId.get("a")).toBe(4);
    expect(afterExpandingA.descendantCountByNodeId.get("b")).toBe(2);
    expect(afterExpandingA.hiddenDescendantCountByNodeId.get("b")).toBe(2);
  });

  it("ignores soft-deleted nodes and edges when computing counts and visibility", () => {
    const nodes: SubtreeNodeLike[] = [
      makeNode("root", null),
      makeNode("live-child", "root", null),
      makeNode("dead-child", "root", 12345),
      makeNode("orphan-under-dead", "dead-child", null),
    ];
    const edges: SubtreeEdgeLike[] = [
      makeEdge("e-live", "root", "live-child", "branch", null),
      makeEdge("e-dead-node", "root", "dead-child", "branch", null),
      makeEdge("e-dead-edge", "root", "orphan-under-dead", "branch", 12345),
    ];

    const state = computeSubtreeCollapseState(nodes, edges, new Set(["root", "dead-child"]));

    expect(state.childCountByNodeId.get("root")).toBe(1);
    expect(state.childCountByNodeId.has("dead-child")).toBe(false);
    expect(Array.from(state.hiddenNodeIds)).toEqual(["live-child"]);
    expect(Array.from(state.hiddenEdgeIds)).toEqual(["e-live"]);
    expect(state.hiddenDescendantCountByNodeId.get("root")).toBe(1);
    expect(Array.from(state.prunedCollapsedIds)).toEqual(["root"]);
  });

  it("terminates deterministically on dirty self-loops and multi-node cycles without hiding the anchor", () => {
    // Dirty graph: self-loop on s, 3-cycle a -> b -> c -> a, stem root -> x -> y -> x
    const nodes: SubtreeNodeLike[] = [
      makeNode("s", "s"),
      makeNode("a", "c"),
      makeNode("b", "a"),
      makeNode("c", "b"),
      makeNode("root", null),
      makeNode("x", "root"),
      makeNode("y", "x"),
    ];
    const edges: SubtreeEdgeLike[] = [
      makeEdge("e-self", "s", "s"),
      makeEdge("e-ab", "a", "b"),
      makeEdge("e-bc", "b", "c"),
      makeEdge("e-ca", "c", "a"),
      makeEdge("e-rx", "root", "x"),
      makeEdge("e-xy", "x", "y"),
      makeEdge("e-yx", "y", "x"),
    ];

    // Self-loop node has 0 real children and is pruned
    const stateSingle = computeSubtreeCollapseState(nodes, edges, new Set(["s", "a", "root"]));
    expect(stateSingle.childCountByNodeId.get("s")).toBe(0);
    expect(stateSingle.prunedCollapsedIds.has("s")).toBe(false);
    expect(stateSingle.hiddenNodeIds.has("a")).toBe(false);
    expect(stateSingle.hiddenNodeIds.has("b")).toBe(true);
    expect(stateSingle.hiddenNodeIds.has("c")).toBe(true);
    expect(stateSingle.hiddenDescendantCountByNodeId.get("a")).toBe(2);
    expect(stateSingle.hiddenNodeIds.has("root")).toBe(false);
    expect(stateSingle.hiddenNodeIds.has("x")).toBe(true);
    expect(stateSingle.hiddenNodeIds.has("y")).toBe(true);
    expect(stateSingle.hiddenDescendantCountByNodeId.get("root")).toBe(2);

    // Even when all cycle members are in `collapsedNodeIds`, anchor `a` remains visible
    const stateAllCycleCollapsed = computeSubtreeCollapseState(
      nodes,
      edges,
      new Set(["a", "b", "c"]),
    );
    expect(stateAllCycleCollapsed.hiddenNodeIds.has("a")).toBe(false);
    expect(stateAllCycleCollapsed.hiddenNodeIds.has("b")).toBe(true);
    expect(stateAllCycleCollapsed.hiddenNodeIds.has("c")).toBe(true);

    // Ancestor traversal on cycles terminates safely and excludes target itself
    expect(collectTreeAncestorIds(nodes, edges, "a").sort()).toEqual(["b", "c"]);
    expect(collectAncestorIdsToReveal(nodes, edges, ["c"], new Set(["a", "c"]))).toEqual(["a"]);
  });

  it("collectAncestorIdsToReveal covers all 4 auto-reveal guardrails while preserving unrelated & nested collapsed branches", () => {
    // root
    // ├── b1 (collapsed)
    // │   ├── b1a (collapsed)
    // │   │   └── b1a1 (collapsed)
    // │   │       └── b1a1x
    // │   └── b1b (collapsed)
    // │       └── b1b1
    // └── b2 (collapsed)
    //     └── b2a
    const nodes: SubtreeNodeLike[] = [
      makeNode("root", null),
      makeNode("b1", "root"),
      makeNode("b1a", "b1"),
      makeNode("b1a1", "b1a"),
      makeNode("b1a1x", "b1a1"),
      makeNode("b1b", "b1"),
      makeNode("b1b1", "b1b"),
      makeNode("b2", "root"),
      makeNode("b2a", "b2"),
    ];
    const edges: SubtreeEdgeLike[] = [
      makeEdge("e1", "root", "b1"),
      makeEdge("e2", "b1", "b1a"),
      makeEdge("e3", "b1a", "b1a1"),
      makeEdge("e4", "b1a1", "b1a1x"),
      makeEdge("e5", "b1", "b1b"),
      makeEdge("e6", "b1b", "b1b1"),
      makeEdge("e7", "root", "b2"),
      makeEdge("e8", "b2", "b2a"),
      // Cross-link from collapsed b2 -> b1a1 must NEVER cause b2 to expand!
      makeEdge("x-b2-b1a1", "b2", "b1a1", "cross_link"),
    ];
    const collapsed = new Set(["b1", "b1a", "b1a1", "b1b", "b2"]);

    // 1. Search jump to `b1a1`: expands strict ancestors `b1a` and `b1`, keeps `b1a1`, `b1b`, `b2` collapsed!
    const forSearch = collectAncestorIdsToReveal(nodes, edges, ["b1a1"], collapsed);
    expect(forSearch.sort()).toEqual(["b1", "b1a"]);

    // 2. Chat receipt locate multiple targets (`b1a1x` + `b1b1`): expands `b1`, `b1a`, `b1a1`, `b1b`, keeps `b2` collapsed!
    const forLocate = collectAncestorIdsToReveal(nodes, edges, ["b1a1x", "b1b1"], collapsed);
    expect(forLocate.sort()).toEqual(["b1", "b1a", "b1a1", "b1b"]);

    // 3. AI op_applied creates/updates node under collapsed `b2`: reveals `b2`, leaves `b1*` untouched!
    const forAiOp = collectAncestorIdsToReveal(nodes, edges, ["b2a"], collapsed);
    expect(forAiOp).toEqual(["b2"]);

    // 4. Manual new child created under collapsed parent `b1b`: reveals `b1b` and `b1`
    const nodesWithNewChild = [...nodes, makeNode("b1b-new", "b1b")];
    const forManualNewChild = collectAncestorIdsToReveal(
      nodesWithNewChild,
      edges,
      ["b1b-new"],
      collapsed,
    );
    expect(forManualNewChild.sort()).toEqual(["b1", "b1b"]);

    // Unknown or empty targets return empty list
    expect(collectAncestorIdsToReveal(nodes, edges, ["missing"], collapsed)).toEqual([]);
    expect(collectAncestorIdsToReveal(nodes, edges, [], collapsed)).toEqual([]);
    expect(collectAncestorIdsToReveal(nodes, edges, ["b1a1"], new Set())).toEqual([]);
  });

  it("pruneStaleCollapsedIds removes deleted nodes, missing IDs, leaves, and cross_link-only nodes", () => {
    const nodes: SubtreeNodeLike[] = [
      makeNode("root", null),
      makeNode("parent-live", "root"),
      makeNode("child-live", "parent-live"),
      makeNode("parent-all-children-deleted", "root"),
      makeNode("deleted-only-child", "parent-all-children-deleted", 999),
      makeNode("leaf-with-cross-link", "root"),
      makeNode("deleted-parent", "root", 888),
      makeNode("child-of-deleted", "deleted-parent"),
    ];
    const edges: SubtreeEdgeLike[] = [
      makeEdge("e1", "root", "parent-live", "branch"),
      makeEdge("e2", "parent-live", "child-live", "branch"),
      makeEdge("e3", "root", "parent-all-children-deleted", "branch"),
      makeEdge("e4", "parent-all-children-deleted", "deleted-only-child", "branch"),
      makeEdge("e5", "root", "leaf-with-cross-link", "branch"),
      makeEdge("x1", "leaf-with-cross-link", "child-live", "cross_link"),
    ];

    const pruned = pruneStaleCollapsedIds(
      new Set([
        "root",
        "parent-live",
        "child-live",
        "parent-all-children-deleted",
        "leaf-with-cross-link",
        "deleted-parent",
        "non-existent-id",
      ]),
      nodes,
      edges,
    );

    expect(Array.from(pruned).sort()).toEqual(["parent-live", "root"]);
  });

  it("works directly with real CanvasNode and CanvasEdge domain entities", () => {
    const root = createNoteNode({
      id: "n-root",
      workspaceId: "ws-1",
      title: "Root",
      x: 0,
      y: 0,
      isRoot: true,
    });
    const child = createNoteNode({
      id: "n-child",
      workspaceId: "ws-1",
      parentId: "n-root",
      title: "Child",
      x: 200,
      y: 0,
    });
    const edge = createCanvasEdge({
      id: "e-root-child",
      workspaceId: "ws-1",
      sourceNodeId: "n-root",
      targetNodeId: "n-child",
      kind: "branch",
    });

    const state = computeSubtreeCollapseState([root, child], [edge], new Set(["n-root"]));
    expect(state.hiddenNodeIds.has("n-child")).toBe(true);
    expect(state.hiddenEdgeIds.has("e-root-child")).toBe(true);
    expect(state.hiddenDescendantCountByNodeId.get("n-root")).toBe(1);
  });
});
