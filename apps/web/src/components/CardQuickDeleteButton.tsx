import { memo } from "react";

export interface CardQuickDeleteButtonProps {
  readonly targetId: string;
  readonly ariaLabel: string;
  readonly className?: string;
  readonly onBeforeInteract?: () => void;
  readonly onDelete: () => void;
}

/**
 * Unified pure B&W top-right circular `×` quick-delete button shared across Atlas workspace cards
 * and all 4 sub-canvas node card kinds (`AiBranchCard`, `NoteCard`, `TableCard`, `TimelineTaskCard`).
 *
 * - 20×20px visible circular badge centered inside a 28×28px comfortable hit box.
 * - Carries `data-no-drag="true"` & `data-card-quick-delete="true"` so hit priority ALWAYS beats
 *   card drag, double-click edit, Atlas 220ms dive click, and the magnetic border hotzone.
 */
export const CardQuickDeleteButton = memo(function CardQuickDeleteButton({
  targetId,
  ariaLabel,
  className,
  onBeforeInteract,
  onDelete,
}: CardQuickDeleteButtonProps) {
  return (
    <button
      type="button"
      className={className ? `card-quick-delete ${className}` : "card-quick-delete"}
      data-no-drag="true"
      data-card-quick-delete="true"
      data-quick-delete-id={targetId}
      aria-label={ariaLabel}
      title={ariaLabel}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onBeforeInteract?.();
      }}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onBeforeInteract?.();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onBeforeInteract?.();
        onDelete();
      }}
    >
      <span className="card-quick-delete__circle" aria-hidden="true" />
    </button>
  );
});
