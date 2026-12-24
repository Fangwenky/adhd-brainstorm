import { type CanvasEdge, type CanvasNode, isNoteLikeKind } from "@adhd-brainstorm/shared";

export const NODE_EXPAND_METRICS = {
  doubleClickMaxMs: 300,
  doubleClickMaxDistPx: 6,
  collapseArmDelayMs: 180,
  minExpandZoom: 0.6,
  focusZoomTarget: 0.9,
} as const;

export type NodeTreeTier = "root" | "branch" | "leaf";

export interface NodeTreeMeta {
  readonly tier: NodeTreeTier;
  readonly parentId: string | null;
  readonly parentTitle: string | null;
  readonly childCount: number;
}

function getNodeShortDisplayTitle(node: CanvasNode): string {
  const cleanTitle = node.title.trim();
  if (cleanTitle.length > 0) {
    return cleanTitle;
  }
  if (isNoteLikeKind(node.kind)) {
    const promptLine = (node.prompt ?? "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.replace(/^#{1,6}\s+/, "").trim())
      .find((l) => l.length > 0);
    return promptLine ?? "自由笔记";
  }
  if (node.kind === "table") {
    return "未命名表格";
  }
  return "未命名时间线";
}

/**
 * Classifies every active workspace node into its tree hierarchy tier (`root`, `branch`, `leaf`)
 * and resolves direct parent metadata for expanded card breadcrumbs.
 *
 * Rules:
 * - `root`: explicit `node.isRoot === true`, OR depth-0 tree anchor (no active tree parent AND has outgoing tree children).
 * - `branch`: non-root node with at least 1 active outgoing tree child.
 * - `leaf`: non-root node with 0 active outgoing tree children.
 */
export function computeNodeTreeMeta(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): Map<string, NodeTreeMeta> {
  const activeById = new Map<string, CanvasNode>();
  for (const node of nodes) {
    if (node.deletedAt === null) {
      activeById.set(node.id, node);
    }
  }

  const parentByChild = new Map<string, string>();
  const childrenByParent = new Map<string, Set<string>>();

  const registerLink = (parentId: string, childId: string): void => {
    if (parentId === childId) return;
    if (!activeById.has(parentId) || !activeById.has(childId)) return;
    if (!parentByChild.has(childId)) {
      parentByChild.set(childId, parentId);
    }
    let children = childrenByParent.get(parentId);
    if (!children) {
      children = new Set<string>();
      childrenByParent.set(parentId, children);
    }
    children.add(childId);
  };

  // Explicit parentId takes priority for direct parent breadcrumb lookup.
  for (const node of activeById.values()) {
    if (node.parentId !== null) {
      registerLink(node.parentId, node.id);
    }
  }

  // Active directed branch edges define tree topology as well.
  for (const edge of edges) {
    if (edge.deletedAt !== null || edge.kind !== "branch") {
      continue;
    }
    registerLink(edge.sourceNodeId, edge.targetNodeId);
  }

  const result = new Map<string, NodeTreeMeta>();
  for (const node of activeById.values()) {
    const parentId = parentByChild.get(node.id) ?? null;
    const parentNode = parentId !== null ? activeById.get(parentId) : undefined;
    const childCount = childrenByParent.get(node.id)?.size ?? 0;

    let tier: NodeTreeTier;
    if (node.isRoot || (parentId === null && childCount > 0)) {
      tier = "root";
    } else if (childCount > 0) {
      tier = "branch";
    } else {
      tier = "leaf";
    }

    result.set(node.id, {
      tier,
      parentId,
      parentTitle: parentNode ? getNodeShortDisplayTitle(parentNode) : null,
      childCount,
    });
  }

  return result;
}

export interface NodeTapInput {
  readonly nodeId: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly timeMs: number;
  readonly zoom: number;
  readonly onTitleArea: boolean;
  readonly hasNonEmptySelection?: boolean;
  readonly isEditing?: boolean;
}

export type NodeExpandDecision =
  | { readonly kind: "expand_now"; readonly nodeId: string; readonly previousNodeId: string | null }
  | {
      readonly kind: "zoom_and_expand";
      readonly nodeId: string;
      readonly targetZoom: number;
      readonly previousNodeId: string | null;
    }
  | {
      readonly kind: "enter_edit";
      readonly nodeId: string;
      readonly cancelPendingCollapse: boolean;
    }
  | { readonly kind: "arm_collapse"; readonly nodeId: string; readonly delayMs: number }
  | { readonly kind: "noop" };

interface TapStamp {
  readonly nodeId: string;
  readonly x: number;
  readonly y: number;
  readonly timeMs: number;
}

function isDoubleTapMatch(prev: TapStamp | null, next: TapStamp): boolean {
  if (!prev || prev.nodeId !== next.nodeId) {
    return false;
  }
  const dt = next.timeMs - prev.timeMs;
  if (dt < 0 || dt > NODE_EXPAND_METRICS.doubleClickMaxMs) {
    return false;
  }
  return Math.hypot(next.x - prev.x, next.y - prev.y) <= NODE_EXPAND_METRICS.doubleClickMaxDistPx;
}

/**
 * Pure, zero-flicker single-click floating expand / title-click collapse / double-click edit
 * state machine for v0.8-M2 pure-title canvas nodes.
 *
 * Key invariants:
 * - At most ONE node expanded at any moment (`expandedNodeId`).
 * - Collapsed -> click: 0ms immediate expand (or fly-to-0.90 zoom when `zoom < 0.60`).
 * - 2nd click within 300ms (<= 6px): promotes seamlessly to inline edit with ZERO collapse flash.
 * - Expanded -> title click (> 300ms after expand): arms 180ms collapse timer; if 2nd click lands
 *   within 180ms, cancels collapse timer and promotes to edit (zero flicker).
 * - Clicking inside expanded body, controls, or with active text selection NEVER collapses.
 * - Dragging (> 4px mouse / > 8px touch) NEVER toggles expanded state.
 * - Two-stage Escape: editing -> exit edit (stay expanded); expanded -> collapse.
 */
export class NodeExpandStateMachine {
  private expandedNodeId: string | null = null;
  private pendingCollapseNodeId: string | null = null;
  private lastTap: TapStamp | null = null;

  getExpandedNodeId(): string | null {
    return this.expandedNodeId;
  }

  getPendingCollapseNodeId(): string | null {
    return this.pendingCollapseNodeId;
  }

  handleCardTap(input: NodeTapInput): NodeExpandDecision {
    if (input.isEditing) {
      return { kind: "noop" };
    }

    const stamp: TapStamp = {
      nodeId: input.nodeId,
      x: input.clientX,
      y: input.clientY,
      timeMs: input.timeMs,
    };

    // Case 1: Node is currently collapsed (or another node is expanded)
    if (this.expandedNodeId !== input.nodeId) {
      const previousNodeId = this.expandedNodeId;
      this.pendingCollapseNodeId = null;

      if (Number.isFinite(input.zoom) && input.zoom < NODE_EXPAND_METRICS.minExpandZoom) {
        this.expandedNodeId = null;
        this.lastTap = stamp;
        return {
          kind: "zoom_and_expand",
          nodeId: input.nodeId,
          targetZoom: NODE_EXPAND_METRICS.focusZoomTarget,
          previousNodeId,
        };
      }

      this.expandedNodeId = input.nodeId;
      this.lastTap = stamp;
      return {
        kind: "expand_now",
        nodeId: input.nodeId,
        previousNodeId,
      };
    }

    // Case 2: Node is already expanded
    if (input.hasNonEmptySelection) {
      return { kind: "noop" };
    }

    // Double-click promotion within 300ms (covers both initial expand->dblclick and armed-collapse->dblclick)
    if (isDoubleTapMatch(this.lastTap, stamp)) {
      const hadPending = this.pendingCollapseNodeId !== null;
      this.pendingCollapseNodeId = null;
      this.lastTap = null;
      return {
        kind: "enter_edit",
        nodeId: input.nodeId,
        cancelPendingCollapse: hadPending,
      };
    }

    // Clicking inside expanded body/content area NEVER triggers collapse
    if (!input.onTitleArea) {
      this.lastTap = stamp;
      return { kind: "noop" };
    }

    // Expanded title click (> 300ms since last tap): arm short anti-dblclick collapse timer
    this.pendingCollapseNodeId = input.nodeId;
    this.lastTap = stamp;
    return {
      kind: "arm_collapse",
      nodeId: input.nodeId,
      delayMs: NODE_EXPAND_METRICS.collapseArmDelayMs,
    };
  }

  handleDoubleClick(nodeId: string): NodeExpandDecision {
    const hadPending = this.pendingCollapseNodeId !== null;
    this.pendingCollapseNodeId = null;
    this.lastTap = null;
    this.expandedNodeId = nodeId;
    return {
      kind: "enter_edit",
      nodeId,
      cancelPendingCollapse: hadPending,
    };
  }

  markExpanded(nodeId: string, timeMs: number, clientX = 0, clientY = 0): void {
    this.expandedNodeId = nodeId;
    this.pendingCollapseNodeId = null;
    this.lastTap = { nodeId, x: clientX, y: clientY, timeMs };
  }

  commitPendingCollapse(nodeId: string): boolean {
    if (this.pendingCollapseNodeId !== nodeId || this.expandedNodeId !== nodeId) {
      return false;
    }
    this.pendingCollapseNodeId = null;
    this.expandedNodeId = null;
    this.lastTap = null;
    return true;
  }

  cancelPendingCollapse(): void {
    this.pendingCollapseNodeId = null;
  }

  clearLastTap(): void {
    this.lastTap = null;
  }

  handleDragStart(): void {
    // Dragging cancels any armed collapse timer while strictly preserving expandedNodeId.
    this.pendingCollapseNodeId = null;
    this.lastTap = null;
  }

  handleDragEnd(): void {
    // Dragging never toggles expanded/collapsed state.
    this.pendingCollapseNodeId = null;
    this.lastTap = null;
  }

  handleEscape(isEditing: boolean): "exit_edit_keep_expanded" | "collapse_expanded" | "none" {
    this.pendingCollapseNodeId = null;
    this.lastTap = null;
    if (isEditing) {
      return "exit_edit_keep_expanded";
    }
    if (this.expandedNodeId !== null) {
      this.expandedNodeId = null;
      return "collapse_expanded";
    }
    return "none";
  }

  handleZoomChange(zoom: number): boolean {
    if (
      Number.isFinite(zoom) &&
      zoom < NODE_EXPAND_METRICS.minExpandZoom &&
      this.expandedNodeId !== null
    ) {
      this.collapse();
      return true;
    }
    return false;
  }

  collapse(): boolean {
    const hadExpanded = this.expandedNodeId !== null;
    this.expandedNodeId = null;
    this.pendingCollapseNodeId = null;
    this.lastTap = null;
    return hadExpanded;
  }
}
