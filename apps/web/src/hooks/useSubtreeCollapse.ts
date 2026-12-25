import {
  collectAncestorIdsToReveal,
  computeSubtreeCollapseState,
  type SubtreeCollapseState,
  type SubtreeEdgeLike,
  type SubtreeNodeLike,
} from "@adhd-brainstorm/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearCollapsedBranches,
  loadCollapsedBranchesForWorkspace,
  saveCollapsedBranchesForWorkspace,
} from "../persistence/collapsedBranches.js";

const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();

export interface SubtreeNodesHiddenEvent {
  readonly workspaceId: string;
  readonly collapsedNodeId: string;
  readonly newlyHiddenNodeIds: ReadonlySet<string>;
  readonly hiddenNodeIds: ReadonlySet<string>;
}

export interface SubtreeCollapseChangeEvent {
  readonly workspaceId: string;
  readonly action: "collapse" | "expand" | "reveal" | "expand_all";
  readonly toggledNodeId: string | null;
  readonly expandedNodeIds: readonly string[];
  readonly hiddenNodeIds: ReadonlySet<string>;
  readonly newlyHiddenNodeIds: ReadonlySet<string>;
}

export interface UseSubtreeCollapseOptions {
  readonly workspaceId: string | null;
  readonly nodes: readonly SubtreeNodeLike[];
  readonly edges: readonly SubtreeEdgeLike[];
  /**
   * Invoked whenever collapsing a node hides one or more previously visible descendants,
   * allowing the host canvas to clear/redirect `selectedNodeId`, `expandedNodeId`,
   * `editingNodeId`, or detail panel state away from hidden nodes.
   */
  readonly onNodesHidden?: (event: SubtreeNodesHiddenEvent) => void;
  /**
   * Invoked after any user/system collapse state mutation (`collapse`, `expand`, `reveal`,
   * `expand_all`), allowing the host canvas to trigger smooth reflow / compaction.
   */
  readonly onCollapseStateChange?: (event: SubtreeCollapseChangeEvent) => void;
  /** Optional `Storage` injection (defaults to `window.localStorage`). */
  readonly storage?: Storage | null;
}

export interface RevealNodesOptions {
  readonly overrideNodes?: readonly SubtreeNodeLike[];
  readonly overrideEdges?: readonly SubtreeEdgeLike[];
}

export interface SetSubtreeCollapsedOptions {
  readonly skipChangeEvent?: boolean;
}

export interface UseSubtreeCollapseResult {
  /** Currently synchronized workspace ID owned by this hook instance. */
  readonly workspaceId: string | null;
  readonly collapsedNodeIds: ReadonlySet<string>;
  readonly collapseState: SubtreeCollapseState;
  readonly isNodeCollapsed: (nodeId: string) => boolean;
  readonly toggleSubtree: (nodeId: string) => boolean;
  readonly setSubtreeCollapsed: (
    nodeId: string,
    collapsed: boolean,
    options?: SetSubtreeCollapsedOptions,
  ) => boolean;
  readonly revealNodes: (nodeIds: readonly string[], options?: RevealNodesOptions) => boolean;
  readonly removeCollapsedId: (nodeId: string) => boolean;
  readonly expandAllInWorkspace: () => void;
  readonly clearAll: () => void;
}

interface WorkspaceCollapseRecord {
  readonly workspaceId: string | null;
  readonly storage: Storage | null | undefined;
  readonly ids: ReadonlySet<string>;
}

function loadWorkspaceSet(
  workspaceId: string | null,
  storage?: Storage | null,
): ReadonlySet<string> {
  if (!workspaceId) {
    return new Set<string>();
  }
  return new Set<string>(loadCollapsedBranchesForWorkspace(workspaceId, storage));
}

function computeNewlyHidden(
  prevHidden: ReadonlySet<string>,
  nextHidden: ReadonlySet<string>,
): ReadonlySet<string> {
  const newlyHidden = new Set<string>();
  for (const id of nextHidden) {
    if (!prevHidden.has(id)) {
      newlyHidden.add(id);
    }
  }
  return newlyHidden;
}

/**
 * React hook managing per-workspace subtree collapse state, device-local persistence,
 * memoized graph visibility derivation, auto-reveal of hidden target ancestors, and
 * safe host notifications for selection/editing cleanup and layout reflow.
 */
export function useSubtreeCollapse(options: UseSubtreeCollapseOptions): UseSubtreeCollapseResult {
  const { workspaceId, nodes, edges, onNodesHidden, onCollapseStateChange, storage } = options;

  const [record, setRecord] = useState<WorkspaceCollapseRecord>(() => ({
    workspaceId,
    storage,
    ids: loadWorkspaceSet(workspaceId, storage),
  }));

  // Synchronously swap state when `workspaceId` or `storage` changes so the new context never
  // renders a stale frame with the previous workspace/storage's collapsed IDs.
  let activeRawIds = record.ids;
  if (record.workspaceId !== workspaceId || record.storage !== storage) {
    activeRawIds = loadWorkspaceSet(workspaceId, storage);
    setRecord({ workspaceId, storage, ids: activeRawIds });
  }

  const collapseState = useMemo(
    () => computeSubtreeCollapseState(nodes, edges, activeRawIds),
    [nodes, edges, activeRawIds],
  );

  // Prune confirmed-stale IDs (nodes present in the current graph that are soft-deleted or
  // no longer have any active children) without racing against initial empty hydration.
  useEffect(() => {
    if (!workspaceId || activeRawIds.size === 0 || nodes.length === 0) {
      return;
    }

    const nodeById = new Map<string, SubtreeNodeLike>();
    for (const node of nodes) {
      if (!nodeById.has(node.id)) {
        nodeById.set(node.id, node);
      }
    }

    let hasConfirmedStale = false;
    const nextIds = new Set<string>();
    for (const id of activeRawIds) {
      const matched = nodeById.get(id);
      if (matched !== undefined) {
        const isDeleted = matched.deletedAt !== null;
        const isLeaf = (collapseState.childCountByNodeId.get(id) ?? 0) === 0;
        if (isDeleted || isLeaf) {
          hasConfirmedStale = true;
          continue;
        }
      }
      nextIds.add(id);
    }

    if (!hasConfirmedStale) {
      return;
    }

    setRecord((prev) =>
      prev.workspaceId === workspaceId && prev.storage === storage
        ? { workspaceId, storage, ids: nextIds }
        : prev,
    );
    saveCollapsedBranchesForWorkspace(workspaceId, nextIds, storage);
  }, [workspaceId, nodes, activeRawIds, collapseState.childCountByNodeId, storage]);

  const latestRef = useRef({
    workspaceId,
    nodes,
    edges,
    rawIds: activeRawIds,
    collapseState,
    onNodesHidden,
    onCollapseStateChange,
    storage,
  });

  latestRef.current = {
    workspaceId,
    nodes,
    edges,
    rawIds: activeRawIds,
    collapseState,
    onNodesHidden,
    onCollapseStateChange,
    storage,
  };

  const setSubtreeCollapsed = useCallback(
    (nodeId: string, collapsed: boolean, options?: SetSubtreeCollapsedOptions): boolean => {
      const current = latestRef.current;
      const wsId = current.workspaceId;
      if (!wsId) {
        return false;
      }

      const prevState = computeSubtreeCollapseState(current.nodes, current.edges, current.rawIds);
      const baseIds = new Set<string>(prevState.prunedCollapsedIds);

      if (collapsed) {
        const childCount = prevState.childCountByNodeId.get(nodeId) ?? 0;
        if (childCount <= 0 || baseIds.has(nodeId)) {
          return false;
        }
        baseIds.add(nodeId);
      } else {
        if (!baseIds.has(nodeId)) {
          return false;
        }
        baseIds.delete(nodeId);
      }

      const nextState = computeSubtreeCollapseState(current.nodes, current.edges, baseIds);
      const nextIds = new Set<string>(nextState.prunedCollapsedIds);

      current.rawIds = nextIds;
      current.collapseState = nextState;
      setRecord({ workspaceId: wsId, storage: current.storage, ids: nextIds });
      saveCollapsedBranchesForWorkspace(wsId, nextIds, current.storage);

      if (collapsed) {
        const newlyHiddenNodeIds = computeNewlyHidden(
          prevState.hiddenNodeIds,
          nextState.hiddenNodeIds,
        );
        if (newlyHiddenNodeIds.size > 0) {
          current.onNodesHidden?.({
            workspaceId: wsId,
            collapsedNodeId: nodeId,
            newlyHiddenNodeIds,
            hiddenNodeIds: nextState.hiddenNodeIds,
          });
        }
        if (!options?.skipChangeEvent) {
          current.onCollapseStateChange?.({
            workspaceId: wsId,
            action: "collapse",
            toggledNodeId: nodeId,
            expandedNodeIds: [],
            hiddenNodeIds: nextState.hiddenNodeIds,
            newlyHiddenNodeIds,
          });
        }
      } else if (!options?.skipChangeEvent) {
        current.onCollapseStateChange?.({
          workspaceId: wsId,
          action: "expand",
          toggledNodeId: nodeId,
          expandedNodeIds: [nodeId],
          hiddenNodeIds: nextState.hiddenNodeIds,
          newlyHiddenNodeIds: EMPTY_STRING_SET,
        });
      }

      return true;
    },
    [],
  );

  const toggleSubtree = useCallback(
    (nodeId: string): boolean => {
      const current = latestRef.current;
      const prevState = computeSubtreeCollapseState(current.nodes, current.edges, current.rawIds);
      const currentlyCollapsed = prevState.prunedCollapsedIds.has(nodeId);
      const targetCollapsed = !currentlyCollapsed;
      const changed = setSubtreeCollapsed(nodeId, targetCollapsed);
      return changed ? targetCollapsed : currentlyCollapsed;
    },
    [setSubtreeCollapsed],
  );

  const revealNodes = useCallback(
    (nodeIds: readonly string[], options?: RevealNodesOptions): boolean => {
      const current = latestRef.current;
      const wsId = current.workspaceId;
      if (!wsId || nodeIds.length === 0) {
        return false;
      }

      const effectiveNodes = options?.overrideNodes ?? current.nodes;
      const effectiveEdges = options?.overrideEdges ?? current.edges;
      const prevState = computeSubtreeCollapseState(effectiveNodes, effectiveEdges, current.rawIds);
      const baseIds = new Set<string>(prevState.prunedCollapsedIds);
      if (baseIds.size === 0) {
        return false;
      }

      const ancestorsToExpand = collectAncestorIdsToReveal(
        effectiveNodes,
        effectiveEdges,
        nodeIds,
        baseIds,
      );
      if (ancestorsToExpand.length === 0) {
        return false;
      }

      for (const ancestorId of ancestorsToExpand) {
        baseIds.delete(ancestorId);
      }

      const nextState = computeSubtreeCollapseState(effectiveNodes, effectiveEdges, baseIds);
      const nextIds = new Set<string>(nextState.prunedCollapsedIds);

      current.rawIds = nextIds;
      current.collapseState = nextState;
      setRecord({ workspaceId: wsId, storage: current.storage, ids: nextIds });
      saveCollapsedBranchesForWorkspace(wsId, nextIds, current.storage);

      current.onCollapseStateChange?.({
        workspaceId: wsId,
        action: "reveal",
        toggledNodeId: null,
        expandedNodeIds: ancestorsToExpand,
        hiddenNodeIds: nextState.hiddenNodeIds,
        newlyHiddenNodeIds: EMPTY_STRING_SET,
      });

      return true;
    },
    [],
  );

  const removeCollapsedId = useCallback((nodeId: string): boolean => {
    const current = latestRef.current;
    const wsId = current.workspaceId;
    if (!wsId || !current.rawIds.has(nodeId)) {
      return false;
    }
    const nextIds = new Set<string>(current.rawIds);
    nextIds.delete(nodeId);
    const nextState = computeSubtreeCollapseState(current.nodes, current.edges, nextIds);
    current.rawIds = nextIds;
    current.collapseState = nextState;
    setRecord({ workspaceId: wsId, storage: current.storage, ids: nextIds });
    saveCollapsedBranchesForWorkspace(wsId, nextIds, current.storage);
    return true;
  }, []);

  const expandAllInWorkspace = useCallback((): void => {
    const current = latestRef.current;
    const wsId = current.workspaceId;
    if (!wsId) {
      return;
    }

    const prevState = computeSubtreeCollapseState(current.nodes, current.edges, current.rawIds);
    const expandedNodeIds = Array.from(prevState.prunedCollapsedIds);
    const hadRawIds = current.rawIds.size > 0;
    if (expandedNodeIds.length === 0 && !hadRawIds) {
      return;
    }

    const emptyIds = new Set<string>();
    const nextState = computeSubtreeCollapseState(current.nodes, current.edges, emptyIds);

    current.rawIds = emptyIds;
    current.collapseState = nextState;
    setRecord({ workspaceId: wsId, storage: current.storage, ids: emptyIds });
    saveCollapsedBranchesForWorkspace(wsId, emptyIds, current.storage);

    if (expandedNodeIds.length > 0) {
      current.onCollapseStateChange?.({
        workspaceId: wsId,
        action: "expand_all",
        toggledNodeId: null,
        expandedNodeIds,
        hiddenNodeIds: nextState.hiddenNodeIds,
        newlyHiddenNodeIds: EMPTY_STRING_SET,
      });
    }
  }, []);

  const clearAll = useCallback((): void => {
    const current = latestRef.current;
    clearCollapsedBranches(current.storage);
    const emptyIds = new Set<string>();
    const nextState = computeSubtreeCollapseState(current.nodes, current.edges, emptyIds);
    current.rawIds = emptyIds;
    current.collapseState = nextState;
    setRecord({ workspaceId: current.workspaceId, storage: current.storage, ids: emptyIds });
  }, []);

  const isNodeCollapsed = useCallback(
    (nodeId: string): boolean => collapseState.prunedCollapsedIds.has(nodeId),
    [collapseState.prunedCollapsedIds],
  );

  return {
    workspaceId,
    collapsedNodeIds: collapseState.prunedCollapsedIds,
    collapseState,
    isNodeCollapsed,
    toggleSubtree,
    setSubtreeCollapsed,
    revealNodes,
    removeCollapsedId,
    expandAllInWorkspace,
    clearAll,
  };
}
