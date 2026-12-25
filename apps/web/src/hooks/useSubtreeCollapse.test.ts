import type { SubtreeEdgeLike, SubtreeNodeLike } from "@adhd-brainstorm/shared";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLLAPSED_BRANCHES_STORAGE_KEY,
  clearCollapsedBranches,
  loadAllCollapsedBranches,
  loadCollapsedBranchesForWorkspace,
  MAX_PERSISTED_COLLAPSED_WORKSPACES,
  removeCollapsedBranchesForWorkspace,
  sanitizeCollapsedBranchIds,
  saveCollapsedBranchesForWorkspace,
} from "../persistence/collapsedBranches.js";
import {
  type SubtreeCollapseChangeEvent,
  type SubtreeNodesHiddenEvent,
  useSubtreeCollapse,
} from "./useSubtreeCollapse.js";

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

function buildSampleGraph(): { nodes: SubtreeNodeLike[]; edges: SubtreeEdgeLike[] } {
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
    makeEdge("x-b-a1i", "b", "a1i", "cross_link"),
  ];
  return { nodes, edges };
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

function createFailingStorage(mode: "get" | "set" | "both"): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      if (mode === "get" || mode === "both") {
        throw new Error("SecurityError: storage blocked");
      }
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (mode === "set" || mode === "both") {
        throw new Error("QuotaExceededError");
      }
      store.set(key, value);
    },
    removeItem(key: string) {
      if (mode === "set" || mode === "both") {
        throw new Error("SecurityError");
      }
      store.delete(key);
    },
  };
}

describe("collapsedBranches localStorage persistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("saves, loads, updates, removes, and clears per-workspace collapsed IDs under the v1 key", () => {
    expect(COLLAPSED_BRANCHES_STORAGE_KEY).toBe("adhd-brainstorm:collapsed-branches:v1");

    saveCollapsedBranchesForWorkspace("ws-1", ["a", "b", "a", "   "]);
    saveCollapsedBranchesForWorkspace("ws-2", ["x"]);

    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual(["a", "b"]);
    expect(loadCollapsedBranchesForWorkspace("ws-2")).toEqual(["x"]);
    expect(loadCollapsedBranchesForWorkspace(null)).toEqual([]);
    expect(loadCollapsedBranchesForWorkspace("")).toEqual([]);

    // Saving empty list deletes the workspace entry without affecting other workspaces
    saveCollapsedBranchesForWorkspace("ws-1", []);
    expect(loadAllCollapsedBranches()).toEqual({ "ws-2": ["x"] });

    removeCollapsedBranchesForWorkspace("ws-2");
    expect(window.localStorage.getItem(COLLAPSED_BRANCHES_STORAGE_KEY)).toBeNull();

    saveCollapsedBranchesForWorkspace("ws-3", ["n1"]);
    clearCollapsedBranches();
    expect(loadAllCollapsedBranches()).toEqual({});
  });

  it("handles corrupted JSON, version mismatch, malformed entries, and storage quota/security errors gracefully", () => {
    window.localStorage.setItem(COLLAPSED_BRANCHES_STORAGE_KEY, "{not-valid-json");
    expect(loadAllCollapsedBranches()).toEqual({});

    window.localStorage.setItem(
      COLLAPSED_BRANCHES_STORAGE_KEY,
      JSON.stringify({ version: 99, byWorkspace: { "ws-1": ["a"] } }),
    );
    expect(loadAllCollapsedBranches()).toEqual({});

    window.localStorage.setItem(
      COLLAPSED_BRANCHES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        byWorkspace: {
          "": ["ignored"],
          "ws-1": ["a", 42, null, "", "  ", "a", "b"],
          "ws-bad": "not-an-array",
        },
      }),
    );
    expect(loadAllCollapsedBranches()).toEqual({ "ws-1": ["a", "b"] });

    expect(sanitizeCollapsedBranchIds("nope")).toEqual([]);
    expect(sanitizeCollapsedBranchIds(["id-1", "id-1", "", 123, "id-2"])).toEqual(["id-1", "id-2"]);

    const quotaStorage = createFailingStorage("both");
    expect(() => saveCollapsedBranchesForWorkspace("ws-1", ["a"], quotaStorage)).not.toThrow();
    expect(loadCollapsedBranchesForWorkspace("ws-1", quotaStorage)).toEqual([]);
    expect(() => clearCollapsedBranches(quotaStorage)).not.toThrow();
    expect(loadCollapsedBranchesForWorkspace("ws-1", null)).toEqual([]);
  });

  it("caps persisted workspaces at MAX_PERSISTED_COLLAPSED_WORKSPACES keeping newest entries", () => {
    for (let i = 0; i < MAX_PERSISTED_COLLAPSED_WORKSPACES + 5; i += 1) {
      saveCollapsedBranchesForWorkspace(`ws-${i}`, [`n-${i}`]);
    }
    const all = loadAllCollapsedBranches();
    const keys = Object.keys(all);
    expect(keys.length).toBe(MAX_PERSISTED_COLLAPSED_WORKSPACES);
    expect(all["ws-0"]).toBeUndefined();
    expect(all[`ws-${MAX_PERSISTED_COLLAPSED_WORKSPACES + 4}`]).toEqual([
      `n-${MAX_PERSISTED_COLLAPSED_WORKSPACES + 4}`,
    ]);
  });

  it("rejects prototype-pollution keys (__proto__/constructor/prototype) and avoids prototype lookups for inherited keys", () => {
    window.localStorage.setItem(
      COLLAPSED_BRANCHES_STORAGE_KEY,
      '{"version":1,"byWorkspace":{"__proto__":["evil"],"constructor":["bad"],"prototype":["bad"],"ws-safe":["a","__proto__","constructor","prototype","b"]}}',
    );

    const loaded = loadAllCollapsedBranches();
    expect(Object.getPrototypeOf(loaded)).toBeNull();
    expect(Object.keys(loaded)).toEqual(["ws-safe"]);
    expect(loaded["ws-safe"]).toEqual(["a", "b"]);
    expect(({} as Record<string, unknown>).evil).toBeUndefined();

    // Inherited Object.prototype keys return [] when absent and never crash
    expect(loadCollapsedBranchesForWorkspace("toString")).toEqual([]);
    expect(loadCollapsedBranchesForWorkspace("hasOwnProperty")).toEqual([]);
    expect(loadCollapsedBranchesForWorkspace("__proto__")).toEqual([]);
    expect(loadCollapsedBranchesForWorkspace("constructor")).toEqual([]);
    expect(loadCollapsedBranchesForWorkspace("prototype")).toEqual([]);

    // Attempting to save or remove forbidden prototype keys is a safe no-op
    saveCollapsedBranchesForWorkspace("__proto__", ["a"]);
    saveCollapsedBranchesForWorkspace("constructor", ["a"]);
    saveCollapsedBranchesForWorkspace("prototype", ["a"]);
    removeCollapsedBranchesForWorkspace("__proto__");
    removeCollapsedBranchesForWorkspace("constructor");
    removeCollapsedBranchesForWorkspace("prototype");
    removeCollapsedBranchesForWorkspace("toString");
    expect(loadCollapsedBranchesForWorkspace("ws-safe")).toEqual(["a", "b"]);

    // Non-forbidden inherited key like "toString" can be stored/removed safely without touching Object.prototype
    saveCollapsedBranchesForWorkspace("toString", ["a"]);
    expect(loadCollapsedBranchesForWorkspace("toString")).toEqual(["a"]);
    removeCollapsedBranchesForWorkspace("toString");
    expect(loadCollapsedBranchesForWorkspace("toString")).toEqual([]);
  });
});

describe("useSubtreeCollapse hook", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("toggles collapse/expand, computes collapseState, persists per workspace, and notifies host callbacks", () => {
    const { nodes, edges } = buildSampleGraph();
    const onNodesHidden = vi.fn<(e: SubtreeNodesHiddenEvent) => void>();
    const onCollapseStateChange = vi.fn<(e: SubtreeCollapseChangeEvent) => void>();

    const { result } = renderHook(() =>
      useSubtreeCollapse({
        workspaceId: "ws-1",
        nodes,
        edges,
        onNodesHidden,
        onCollapseStateChange,
      }),
    );

    expect(result.current.collapsedNodeIds.size).toBe(0);
    expect(result.current.collapseState.childCountByNodeId.get("a")).toBe(2);

    // Attempting to collapse a leaf node is a safe no-op
    let leafResult = true;
    act(() => {
      leafResult = result.current.toggleSubtree("a2");
    });
    expect(leafResult).toBe(false);
    expect(result.current.collapsedNodeIds.size).toBe(0);
    expect(onNodesHidden).not.toHaveBeenCalled();

    // Collapse node `a`: hides a1, a1i, a2 + edges including cross_link x-b-a1i
    let collapsedAfterToggle = false;
    act(() => {
      collapsedAfterToggle = result.current.toggleSubtree("a");
    });
    expect(collapsedAfterToggle).toBe(true);
    expect(result.current.isNodeCollapsed("a")).toBe(true);
    expect(Array.from(result.current.collapseState.hiddenNodeIds).sort()).toEqual([
      "a1",
      "a1i",
      "a2",
    ]);
    expect(result.current.collapseState.hiddenEdgeIds.has("x-b-a1i")).toBe(true);
    expect(result.current.collapseState.hiddenDescendantCountByNodeId.get("a")).toBe(3);
    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual(["a"]);

    expect(onNodesHidden).toHaveBeenCalledTimes(1);
    const hiddenEvent = onNodesHidden.mock.calls[0]?.[0];
    expect(hiddenEvent?.collapsedNodeId).toBe("a");
    expect(Array.from(hiddenEvent?.newlyHiddenNodeIds ?? []).sort()).toEqual(["a1", "a1i", "a2"]);

    expect(onCollapseStateChange).toHaveBeenCalledTimes(1);
    expect(onCollapseStateChange.mock.calls[0]?.[0].action).toBe("collapse");

    // Expand node `a` again
    act(() => {
      collapsedAfterToggle = result.current.toggleSubtree("a");
    });
    expect(collapsedAfterToggle).toBe(false);
    expect(result.current.collapsedNodeIds.size).toBe(0);
    expect(result.current.collapseState.hiddenNodeIds.size).toBe(0);
    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual([]);
    expect(onCollapseStateChange).toHaveBeenCalledTimes(2);
    expect(onCollapseStateChange.mock.calls[1]?.[0].action).toBe("expand");
  });

  it("preserves nested collapse memory across parent collapse/expand and supports revealNodes", () => {
    const { nodes, edges } = buildSampleGraph();
    const onNodesHidden = vi.fn<(e: SubtreeNodesHiddenEvent) => void>();
    const onCollapseStateChange = vi.fn<(e: SubtreeCollapseChangeEvent) => void>();

    const { result } = renderHook(() =>
      useSubtreeCollapse({
        workspaceId: "ws-1",
        nodes,
        edges,
        onNodesHidden,
        onCollapseStateChange,
      }),
    );

    // Back-to-back synchronous collapses in one act(): collapse `a1`, `a`, and unrelated `b`
    act(() => {
      result.current.setSubtreeCollapsed("a1", true);
      result.current.setSubtreeCollapsed("a", true);
      result.current.setSubtreeCollapsed("b", true);
    });

    expect(Array.from(result.current.collapsedNodeIds).sort()).toEqual(["a", "a1", "b"]);
    expect(result.current.collapseState.hiddenDescendantCountByNodeId.get("a")).toBe(3);
    expect(result.current.collapseState.hiddenDescendantCountByNodeId.get("a1")).toBe(1);
    expect(result.current.collapseState.hiddenDescendantCountByNodeId.get("b")).toBe(1);

    // When `a` was collapsed while `a1i` was ALREADY hidden by `a1`, newlyHiddenNodeIds only reports `a1` and `a2`
    const secondHideEvent = onNodesHidden.mock.calls[1]?.[0];
    expect(secondHideEvent?.collapsedNodeId).toBe("a");
    expect(Array.from(secondHideEvent?.newlyHiddenNodeIds ?? []).sort()).toEqual(["a1", "a2"]);

    // Reveal `a1` (e.g. search jump to `a1`): expands `a`, keeps `a1` and `b` collapsed!
    let revealed = false;
    act(() => {
      revealed = result.current.revealNodes(["a1"]);
    });
    expect(revealed).toBe(true);
    expect(Array.from(result.current.collapsedNodeIds).sort()).toEqual(["a1", "b"]);
    expect(result.current.collapseState.hiddenNodeIds.has("a1")).toBe(false);
    expect(result.current.collapseState.hiddenNodeIds.has("a1i")).toBe(true);
    expect(result.current.collapseState.hiddenNodeIds.has("b1")).toBe(true);

    // Revealing an already-visible node returns false without triggering extra callbacks
    const callsBeforeNoop = onCollapseStateChange.mock.calls.length;
    act(() => {
      revealed = result.current.revealNodes(["a2"]);
    });
    expect(revealed).toBe(false);
    expect(onCollapseStateChange.mock.calls.length).toBe(callsBeforeNoop);

    // Reveal `a1i` now expands `a1`, still keeping `b` collapsed
    act(() => {
      revealed = result.current.revealNodes(["a1i"]);
    });
    expect(revealed).toBe(true);
    expect(Array.from(result.current.collapsedNodeIds)).toEqual(["b"]);
    expect(result.current.collapseState.hiddenNodeIds.has("a1i")).toBe(false);
    expect(result.current.collapseState.hiddenNodeIds.has("b1")).toBe(true);
  });

  it("isolates workspaces on switch, supports expandAllInWorkspace & clearAll, and survives empty hydration", () => {
    const { nodes, edges } = buildSampleGraph();

    saveCollapsedBranchesForWorkspace("ws-1", ["a"]);
    saveCollapsedBranchesForWorkspace("ws-2", ["b"]);

    // Start with empty nodes (simulating pre-IndexedDB hydration) -> MUST NOT wipe localStorage!
    const { result, rerender } = renderHook(
      ({
        workspaceId,
        currentNodes,
      }: {
        workspaceId: string | null;
        currentNodes: SubtreeNodeLike[];
      }) =>
        useSubtreeCollapse({
          workspaceId,
          nodes: currentNodes,
          edges,
        }),
      {
        initialProps: {
          workspaceId: "ws-1" as string | null,
          currentNodes: [] as SubtreeNodeLike[],
        },
      },
    );

    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual(["a"]);

    // Hydration completes with actual nodes -> `a` is restored immediately
    rerender({ workspaceId: "ws-1", currentNodes: nodes });
    expect(Array.from(result.current.collapsedNodeIds)).toEqual(["a"]);
    expect(result.current.collapseState.hiddenNodeIds.has("a1")).toBe(true);

    // Switch to ws-2 -> loads `b` cleanly without clobbering ws-1
    rerender({ workspaceId: "ws-2", currentNodes: nodes });
    expect(Array.from(result.current.collapsedNodeIds)).toEqual(["b"]);
    expect(result.current.collapseState.hiddenNodeIds.has("b1")).toBe(true);
    expect(result.current.collapseState.hiddenNodeIds.has("a1")).toBe(false);
    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual(["a"]);

    // expandAllInWorkspace only clears ws-2, keeping ws-1 persisted
    act(() => {
      result.current.expandAllInWorkspace();
    });
    expect(result.current.collapsedNodeIds.size).toBe(0);
    expect(loadCollapsedBranchesForWorkspace("ws-2")).toEqual([]);
    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual(["a"]);

    // Switch back to ws-1 and clearAll() (e.g. account logout)
    rerender({ workspaceId: "ws-1", currentNodes: nodes });
    expect(Array.from(result.current.collapsedNodeIds)).toEqual(["a"]);

    act(() => {
      result.current.clearAll();
    });
    expect(result.current.collapsedNodeIds.size).toBe(0);
    expect(loadAllCollapsedBranches()).toEqual({});
  });

  it("prunes confirmed-stale collapsed IDs when a collapsed node loses all children", () => {
    const { nodes, edges } = buildSampleGraph();
    saveCollapsedBranchesForWorkspace("ws-1", ["b"]);

    const { result, rerender } = renderHook(
      ({ currentNodes }: { currentNodes: SubtreeNodeLike[] }) =>
        useSubtreeCollapse({
          workspaceId: "ws-1",
          nodes: currentNodes,
          edges,
        }),
      { initialProps: { currentNodes: nodes } },
    );

    expect(Array.from(result.current.collapsedNodeIds)).toEqual(["b"]);

    // Soft-delete b1 so `b` becomes a leaf -> hook prunes `b` from state & storage
    const nodesWithDeletedB1 = nodes.map((n) => (n.id === "b1" ? { ...n, deletedAt: 5000 } : n));
    rerender({ currentNodes: nodesWithDeletedB1 });

    expect(result.current.collapsedNodeIds.size).toBe(0);
    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual([]);

    // Adding a brand-new child `b2` to `b` later does NOT unexpectedly start collapsed
    const nodesWithNewB2 = [...nodesWithDeletedB1, makeNode("b2", "b")];
    rerender({ currentNodes: nodesWithNewB2 });
    expect(result.current.collapsedNodeIds.size).toBe(0);
    expect(result.current.collapseState.hiddenNodeIds.has("b2")).toBe(false);
  });

  it("synchronously reloads collapsed IDs when the injected storage reference changes", () => {
    const { nodes, edges } = buildSampleGraph();
    const storageA = createMemoryStorage();
    const storageB = createMemoryStorage();
    saveCollapsedBranchesForWorkspace("ws-1", ["a"], storageA);
    saveCollapsedBranchesForWorkspace("ws-1", ["b"], storageB);

    const { result, rerender } = renderHook(
      ({ currentStorage }: { currentStorage: Storage }) =>
        useSubtreeCollapse({
          workspaceId: "ws-1",
          nodes,
          edges,
          storage: currentStorage,
        }),
      { initialProps: { currentStorage: storageA } },
    );

    expect(Array.from(result.current.collapsedNodeIds)).toEqual(["a"]);
    expect(result.current.collapseState.hiddenNodeIds.has("a1")).toBe(true);
    expect(result.current.collapseState.hiddenNodeIds.has("b1")).toBe(false);

    // Swap storage reference for the same workspaceId -> synchronously switches to storageB's state
    rerender({ currentStorage: storageB });
    expect(Array.from(result.current.collapsedNodeIds)).toEqual(["b"]);
    expect(result.current.collapseState.hiddenNodeIds.has("b1")).toBe(true);
    expect(result.current.collapseState.hiddenNodeIds.has("a1")).toBe(false);
    expect(result.current.workspaceId).toBe("ws-1");
  });

  it("supports revealNodes overrideNodes/overrideEdges before React re-renders and silent setSubtreeCollapsed/removeCollapsedId", () => {
    const { nodes, edges } = buildSampleGraph();
    const onCollapseStateChange = vi.fn<(e: SubtreeCollapseChangeEvent) => void>();

    const { result } = renderHook(() =>
      useSubtreeCollapse({
        workspaceId: "ws-1",
        nodes,
        edges,
        onCollapseStateChange,
      }),
    );

    act(() => {
      result.current.setSubtreeCollapsed("a", true, { skipChangeEvent: true });
    });
    expect(result.current.isNodeCollapsed("a")).toBe(true);
    expect(onCollapseStateChange).not.toHaveBeenCalled();

    // Newly created child `a-new` not yet in React `nodes` prop: overrideNodes/overrideEdges reveals `a` cleanly with action="reveal"
    const nextNodes = [...nodes, makeNode("a-new", "a")];
    const nextEdges = [...edges, makeEdge("e-a-new", "a", "a-new")];
    let revealed = false;
    act(() => {
      revealed = result.current.revealNodes(["a-new"], {
        overrideNodes: nextNodes,
        overrideEdges: nextEdges,
      });
    });
    expect(revealed).toBe(true);
    expect(result.current.isNodeCollapsed("a")).toBe(false);
    expect(onCollapseStateChange).toHaveBeenCalledTimes(1);
    expect(onCollapseStateChange.mock.calls[0]?.[0].action).toBe("reveal");

    // removeCollapsedId cleans up persisted ID without emitting change event
    act(() => {
      result.current.setSubtreeCollapsed("b", true, { skipChangeEvent: true });
    });
    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual(["b"]);
    act(() => {
      expect(result.current.removeCollapsedId("b")).toBe(true);
    });
    expect(loadCollapsedBranchesForWorkspace("ws-1")).toEqual([]);
    expect(onCollapseStateChange).toHaveBeenCalledTimes(1);
  });
});
