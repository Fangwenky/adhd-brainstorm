import { memo } from "react";

export type SubtreeCollapseToggleSide = "left" | "right";

export interface SubtreeCollapseToggleProps {
  readonly nodeId: string;
  readonly childCount: number;
  readonly descendantCount?: number;
  readonly collapsed: boolean;
  readonly hiddenDescendantCount: number;
  readonly side?: SubtreeCollapseToggleSide;
  readonly className?: string;
  readonly onBeforeInteract?: () => void;
  readonly onToggle: (nodeId: string) => void;
}

/**
 * Minimalist pure-B&W subtree collapse/expand toggle pill anchored to a node's outward growth edge
 * (`left` or `right` to support balanced bidirectional layouts).
 *
 * - Returns `null` for leaf nodes (`childCount <= 0`).
 * - Expanded state renders a subtle monochrome circular `−` button (revealed via CSS on card
 *   hover / selection / focus-within).
 * - Collapsed state renders a persistent high-contrast `+N` capsule showing total hidden
 *   descendants (including nested collapsed sub-branches).
 * - Strictly isolates pointer, mouse, click, double-click, and keyboard events from card drag,
 *   in-place card expansion, and double-click editing.
 */
export const SubtreeCollapseToggle = memo(function SubtreeCollapseToggle({
  nodeId,
  childCount,
  descendantCount,
  collapsed,
  hiddenDescendantCount,
  side = "right",
  className,
  onBeforeInteract,
  onToggle,
}: SubtreeCollapseToggleProps) {
  if (childCount <= 0) {
    return null;
  }

  const totalDescendantCount =
    descendantCount !== undefined && descendantCount > 0
      ? descendantCount
      : hiddenDescendantCount > 0
        ? hiddenDescendantCount
        : childCount;
  const ariaLabel = collapsed
    ? `展开 ${totalDescendantCount} 个隐藏子节点`
    : `收起 ${totalDescendantCount} 个子节点`;
  const displayLabel = collapsed ? `+${totalDescendantCount}` : "−";

  const classes = [
    "subtree-toggle",
    collapsed ? "subtree-toggle--collapsed" : "subtree-toggle--expanded",
    side === "left" ? "subtree-toggle--side-left" : "subtree-toggle--side-right",
  ];
  if (className) {
    classes.push(className);
  }

  return (
    <button
      type="button"
      className={classes.join(" ")}
      data-no-drag="true"
      data-node-control="true"
      data-subtree-toggle="true"
      data-subtree-node-id={nodeId}
      data-subtree-collapsed={collapsed ? "true" : "false"}
      data-subtree-side={side}
      aria-expanded={!collapsed}
      aria-label={ariaLabel}
      title={ariaLabel}
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
      onMouseDown={(e) => {
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.stopPropagation();
        }
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onBeforeInteract?.();
        onToggle(nodeId);
      }}
    >
      <span className="subtree-toggle__label" aria-hidden="true">
        {displayLabel}
      </span>
    </button>
  );
});
