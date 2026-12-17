import { describe, expect, it } from "vitest";
import {
  type CanvasEdge,
  type CanvasNode,
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createTableNode,
} from "../schema/domain.js";
import { deriveWorkspaceGroups } from "./groups.js";

describe("deterministic O(V + E) root-node connected-groups algorithm", () => {
  it("handles isolated nodes (non-root -> isolated singleton, root -> rooted singleton)", () => {
    const plain = createNoteNode({
      id: "n-plain",
      workspaceId: "ws-1",
      title: "孤立笔记",
      createdAt: 100,
    });
    const soloRoot = createNoteNode({
      id: "n-root",
      workspaceId: "ws-1",
      title: "孤立根卡",
      isRoot: true,
      createdAt: 200,
    });

    const result = deriveWorkspaceGroups({ nodes: [plain, soloRoot], edges: [] });
    expect(result.groups).toHaveLength(2);
    // Rooted groups come before isolated groups.
    expect(result.groups[0]).toMatchObject({
      groupKey: "root:n-root",
      kind: "rooted",
      rootNodeId: "n-root",
      anchorNodeId: "n-root",
      title: "孤立根卡",
      isProvisionalName: false,
      memberIds: ["n-root"],
      crossGroupEdgeIds: [],
    });
    expect(result.groups[1]).toMatchObject({
      groupKey: "comp:n-plain",
      kind: "isolated",
      rootNodeId: null,
      anchorNodeId: "n-plain",
      title: "孤立笔记",
      isProvisionalName: true,
      memberIds: ["n-plain"],
      crossGroupEdgeIds: [],
    });
  });

  it("provisionally names a 0-root connected component using earliest (createdAt ASC, id ASC)", () => {
    const nLater = createNoteNode({
      id: "a-later",
      workspaceId: "ws-1",
      title: "后建卡",
      createdAt: 200,
    });
    const nTieB = createNoteNode({
      id: "b-tie",
      workspaceId: "ws-1",
      title: "同时 B",
      createdAt: 100,
    });
    const nTieA = createNoteNode({
      id: "a-tie",
      workspaceId: "ws-1",
      title: "同时 A",
      createdAt: 100,
    });
    const e1 = createCanvasEdge({
      id: "e1",
      workspaceId: "ws-1",
      sourceNodeId: "a-later",
      targetNodeId: "b-tie",
      kind: "branch",
      createdAt: 210,
    });
    const e2 = createCanvasEdge({
      id: "e2",
      workspaceId: "ws-1",
      sourceNodeId: "b-tie",
      targetNodeId: "a-tie",
      kind: "cross_link",
      createdAt: 220,
    });

    const result = deriveWorkspaceGroups({
      nodes: [nLater, nTieB, nTieA],
      edges: [e1, e2],
    });
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      groupKey: "comp:a-tie",
      kind: "unrooted",
      rootNodeId: null,
      anchorNodeId: "a-tie",
      title: "同时 A",
      isProvisionalName: true,
      // Hop order from a-tie: a-tie (0) -> b-tie (1) -> a-later (2)
      memberIds: ["a-tie", "b-tie", "a-later"],
      crossGroupEdgeIds: [],
    });
  });

  it("assigns a single-root connected component (via branch + cross_link) to that root", () => {
    const root = createAiBranchNode({
      id: "r1",
      workspaceId: "ws-1",
      prompt: "核心问题",
      title: "",
      isRoot: true,
      createdAt: 500,
    });
    const child = createNoteNode({
      id: "n1",
      workspaceId: "ws-1",
      title: "早建子节点",
      createdAt: 100,
    });
    const linked = createTableNode({
      id: "t1",
      workspaceId: "ws-1",
      title: "跨联表格",
      createdAt: 150,
    });

    const edges = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "n1",
        targetNodeId: "r1",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "n1",
        targetNodeId: "t1",
        kind: "cross_link",
      }),
    ];

    const result = deriveWorkspaceGroups({ nodes: [child, linked, root], edges });
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      groupKey: "root:r1",
      kind: "rooted",
      rootNodeId: "r1",
      title: "核心问题",
      isProvisionalName: false,
      memberIds: ["r1", "n1", "t1"],
    });
  });

  it("partitions multi-root components by (hop distance, forward branch > reverse/cross_link, root createdAt, root id) and never steals a root", () => {
    // Root A is earlier (createdAt=100), Root B is later (createdAt=200).
    const rootA = createNoteNode({
      id: "root-a",
      workspaceId: "ws-1",
      title: "根 A",
      isRoot: true,
      createdAt: 100,
    });
    const rootB = createNoteNode({
      id: "root-b",
      workspaceId: "ws-1",
      title: "根 B",
      isRoot: true,
      createdAt: 200,
    });

    // `shared-branch-wins`: 1 hop from rootA via cross_link, 1 hop from rootB via forward branch (rootB -> shared).
    // Forward branch MUST beat cross_link even though rootA is earlier!
    const sharedBranchWins = createNoteNode({
      id: "shared-branch-wins",
      workspaceId: "ws-1",
      title: "正向分支胜出",
      createdAt: 300,
    });

    // `shared-reverse-loses`: 1 hop from rootA via reverse branch (shared -> rootA), 1 hop from rootB via forward branch (rootB -> shared).
    // Forward branch MUST beat reverse branch!
    const sharedReverseLoses = createNoteNode({
      id: "shared-reverse-loses",
      workspaceId: "ws-1",
      title: "正向胜逆向",
      createdAt: 310,
    });

    // `shared-tie-created`: 1 hop from both rootA and rootB via forward branch.
    // Earlier root (rootA) MUST win!
    const sharedTieCreated = createNoteNode({
      id: "shared-tie-created",
      workspaceId: "ws-1",
      title: "同级时间胜出",
      createdAt: 320,
    });

    // `closer-to-b`: 1 hop from rootB, 2 hops from rootA (via sharedTieCreated).
    // Shorter hop distance (rootB) MUST win!
    const closerToB = createNoteNode({
      id: "closer-to-b",
      workspaceId: "ws-1",
      title: "更近于 B",
      createdAt: 330,
    });

    const nodes: CanvasNode[] = [
      closerToB,
      sharedTieCreated,
      sharedReverseLoses,
      sharedBranchWins,
      rootB,
      rootA,
    ];
    const edges: CanvasEdge[] = [
      // Direct edge between rootA -> rootB: rootB MUST NEVER be stolen by rootA!
      createCanvasEdge({
        id: "e-root-to-root",
        workspaceId: "ws-1",
        sourceNodeId: "root-a",
        targetNodeId: "root-b",
        kind: "branch",
        createdAt: 400,
      }),
      // sharedBranchWins connections
      createCanvasEdge({
        id: "e-a-cross-sbw",
        workspaceId: "ws-1",
        sourceNodeId: "root-a",
        targetNodeId: "shared-branch-wins",
        kind: "cross_link",
        createdAt: 401,
      }),
      createCanvasEdge({
        id: "e-b-branch-sbw",
        workspaceId: "ws-1",
        sourceNodeId: "root-b",
        targetNodeId: "shared-branch-wins",
        kind: "branch",
        createdAt: 402,
      }),
      // sharedReverseLoses connections
      createCanvasEdge({
        id: "e-srl-rev-a",
        workspaceId: "ws-1",
        sourceNodeId: "shared-reverse-loses",
        targetNodeId: "root-a",
        kind: "branch",
        createdAt: 403,
      }),
      createCanvasEdge({
        id: "e-b-branch-srl",
        workspaceId: "ws-1",
        sourceNodeId: "root-b",
        targetNodeId: "shared-reverse-loses",
        kind: "branch",
        createdAt: 404,
      }),
      // sharedTieCreated connections
      createCanvasEdge({
        id: "e-a-branch-stc",
        workspaceId: "ws-1",
        sourceNodeId: "root-a",
        targetNodeId: "shared-tie-created",
        kind: "branch",
        createdAt: 405,
      }),
      createCanvasEdge({
        id: "e-b-branch-stc",
        workspaceId: "ws-1",
        sourceNodeId: "root-b",
        targetNodeId: "shared-tie-created",
        kind: "branch",
        createdAt: 406,
      }),
      // closerToB connections
      createCanvasEdge({
        id: "e-b-cross-ctb",
        workspaceId: "ws-1",
        sourceNodeId: "root-b",
        targetNodeId: "closer-to-b",
        kind: "cross_link",
        createdAt: 407,
      }),
      createCanvasEdge({
        id: "e-stc-branch-ctb",
        workspaceId: "ws-1",
        sourceNodeId: "shared-tie-created",
        targetNodeId: "closer-to-b",
        kind: "branch",
        createdAt: 408,
      }),
    ];

    const forwardRes = deriveWorkspaceGroups({ nodes, edges });
    const reversedRes = deriveWorkspaceGroups({
      nodes: [...nodes].reverse(),
      edges: [...edges].reverse(),
    });

    // Strict input-order determinism
    expect(forwardRes.groups).toEqual(reversedRes.groups);
    expect(forwardRes.crossGroupEdgeIds).toEqual(reversedRes.crossGroupEdgeIds);

    expect(forwardRes.groups).toHaveLength(2);
    const groupA = forwardRes.groups[0];
    const groupB = forwardRes.groups[1];
    expect(groupA?.rootNodeId).toBe("root-a");
    expect(groupB?.rootNodeId).toBe("root-b");

    expect(groupA?.memberIds).toEqual(["root-a", "shared-tie-created"]);
    expect(groupB?.memberIds).toEqual([
      "root-b",
      "shared-branch-wins",
      "shared-reverse-loses",
      "closer-to-b",
    ]);

    // Cross-group edges connect members owned by different roots
    expect(forwardRes.crossGroupEdgeIds).toEqual([
      "e-root-to-root",
      "e-a-cross-sbw",
      "e-srl-rev-a",
      "e-b-branch-stc",
      "e-stc-branch-ctb",
    ]);
  });

  it("recalculates cleanly on edge deletion, root removal, and excludes soft-deleted entities", () => {
    const r1 = createNoteNode({
      id: "r1",
      workspaceId: "ws-1",
      title: "Root 1",
      isRoot: true,
      createdAt: 100,
    });
    const n2 = createNoteNode({
      id: "n2",
      workspaceId: "ws-1",
      title: "Child 2",
      createdAt: 200,
    });
    const deleted = createNoteNode({
      id: "n-del",
      workspaceId: "ws-1",
      title: "Deleted",
      isRoot: true,
      createdAt: 50,
      deletedAt: 999,
    });
    const activeEdge = createCanvasEdge({
      id: "e1",
      workspaceId: "ws-1",
      sourceNodeId: "r1",
      targetNodeId: "n2",
      kind: "branch",
    });

    const connected = deriveWorkspaceGroups({
      nodes: [r1, n2, deleted],
      edges: [activeEdge],
    });
    expect(connected.groups).toHaveLength(1);
    expect(connected.groups[0]?.memberIds).toEqual(["r1", "n2"]);

    // Deleting the connecting edge splits into 1 rooted singleton + 1 isolated singleton
    const afterEdgeDelete = deriveWorkspaceGroups({
      nodes: [r1, n2, deleted],
      edges: [{ ...activeEdge, deletedAt: 1000 }],
    });
    expect(afterEdgeDelete.groups).toHaveLength(2);
    expect(afterEdgeDelete.groups[0]?.kind).toBe("rooted");
    expect(afterEdgeDelete.groups[1]?.kind).toBe("isolated");

    // Removing isRoot from r1 while edge is active turns the component into a provisional unrooted group
    const afterUnroot = deriveWorkspaceGroups({
      nodes: [{ ...r1, isRoot: false }, n2, deleted],
      edges: [activeEdge],
    });
    expect(afterUnroot.groups).toHaveLength(1);
    expect(afterUnroot.groups[0]).toMatchObject({
      groupKey: "comp:r1",
      kind: "unrooted",
      rootNodeId: null,
      isProvisionalName: true,
      memberIds: ["r1", "n2"],
    });
  });

  it("[PR11 R2 P2-2] deduplicates duplicate edge IDs and accumulates multi-root BFS path penalties for d >= 2", () => {
    // Earlier root A reaches `target` at d=2 via cross_link -> branch (cumulative penalty = 1).
    // Later root B reaches `target` at d=2 via branch -> branch (cumulative penalty = 0).
    // Root B MUST win `target` despite A being earlier and both last hops being forward branches!
    const rootA = createNoteNode({
      id: "root-a",
      workspaceId: "ws-1",
      title: "Root A",
      isRoot: true,
      createdAt: 100,
    });
    const rootB = createNoteNode({
      id: "root-b",
      workspaceId: "ws-1",
      title: "Root B",
      isRoot: true,
      createdAt: 200,
    });
    const midA = createNoteNode({
      id: "mid-a",
      workspaceId: "ws-1",
      title: "Mid A",
      createdAt: 300,
    });
    const midB = createNoteNode({
      id: "mid-b",
      workspaceId: "ws-1",
      title: "Mid B",
      createdAt: 310,
    });
    const target = createNoteNode({
      id: "target-d2",
      workspaceId: "ws-1",
      title: "Target d=2",
      createdAt: 400,
    });

    const dupCrossEdge = createCanvasEdge({
      id: "e-mid-a-target",
      workspaceId: "ws-1",
      sourceNodeId: "mid-a",
      targetNodeId: "target-d2",
      kind: "branch",
      createdAt: 502,
    });

    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e-a-mida",
        workspaceId: "ws-1",
        sourceNodeId: "root-a",
        targetNodeId: "mid-a",
        kind: "cross_link",
        createdAt: 500,
      }),
      createCanvasEdge({
        id: "e-b-midb",
        workspaceId: "ws-1",
        sourceNodeId: "root-b",
        targetNodeId: "mid-b",
        kind: "branch",
        createdAt: 501,
      }),
      dupCrossEdge,
      // Duplicate edge with identical ID must be deduplicated in crossGroupEdgeIds!
      { ...dupCrossEdge },
      createCanvasEdge({
        id: "e-mid-b-target",
        workspaceId: "ws-1",
        sourceNodeId: "mid-b",
        targetNodeId: "target-d2",
        kind: "branch",
        createdAt: 503,
      }),
    ];

    const nodes = [rootA, rootB, midA, midB, target];
    const res = deriveWorkspaceGroups({ nodes, edges });
    const rev = deriveWorkspaceGroups({
      nodes: [...nodes].reverse(),
      edges: [...edges].reverse(),
    });
    expect(res.groups).toEqual(rev.groups);
    expect(res.crossGroupEdgeIds).toEqual(rev.crossGroupEdgeIds);

    expect(res.groupKeyByNodeId.get("target-d2")).toBe("root:root-b");
    expect(res.crossGroupEdgeIds).toEqual(["e-mid-a-target"]);
    expect(res.groups.find((g) => g.rootNodeId === "root-a")?.crossGroupEdgeIds).toEqual([
      "e-mid-a-target",
    ]);
    expect(res.groups.find((g) => g.rootNodeId === "root-b")?.crossGroupEdgeIds).toEqual([
      "e-mid-a-target",
    ]);
  });

  it("falls back from empty title to prompt for unified v0.4 note nodes in group naming", () => {
    const noteWithPrompt = createNoteNode({
      id: "note-prompt-root",
      workspaceId: "ws-1",
      title: "   ",
      prompt: "为什么新奇刺激更容易启动注意力？",
      content: "详细回答内容",
      isRoot: true,
      createdAt: 100,
    });
    const noteWithoutPrompt = createNoteNode({
      id: "note-empty-title",
      workspaceId: "ws-1",
      title: "",
      content: "无标题纯笔记",
      isRoot: true,
      createdAt: 200,
    });

    const res = deriveWorkspaceGroups({ nodes: [noteWithPrompt, noteWithoutPrompt], edges: [] });
    expect(res.groups.find((g) => g.rootNodeId === "note-prompt-root")?.title).toBe(
      "为什么新奇刺激更容易启动注意力？",
    );
    expect(res.groups.find((g) => g.rootNodeId === "note-empty-title")?.title).toBe("未命名群");
  });
});
