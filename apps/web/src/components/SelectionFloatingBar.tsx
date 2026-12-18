export type SelectionBarAction = "branch" | "new" | "todo";

export interface ActiveTextSelection {
  readonly sourceNodeId: string;
  readonly quote: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly x: number;
  readonly y: number;
}

export interface SelectionFloatingBarProps {
  readonly selection: ActiveTextSelection | null;
  readonly onAction: (action: SelectionBarAction) => void;
}

export function SelectionFloatingBar({ selection, onAction }: SelectionFloatingBarProps) {
  if (!selection) {
    return null;
  }

  return (
    <div
      className="selection-bar"
      role="toolbar"
      aria-label="划词操作"
      style={{
        left: `${selection.x}px`,
        top: `${selection.y}px`,
      }}
      onPointerDown={(e) => {
        // Keep touch/pen/mouse text selection intact before button click runs.
        e.preventDefault();
      }}
      onMouseDown={(e) => {
        // Keep the user's text selection intact while clicking toolbar actions.
        e.preventDefault();
      }}
    >
      <button
        type="button"
        className="selection-bar__btn"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onAction("branch")}
      >
        追问分支<kbd>1</kbd>
      </button>
      <button
        type="button"
        className="selection-bar__btn"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onAction("new")}
      >
        另开问题<kbd>2</kbd>
      </button>
      <button
        type="button"
        className="selection-bar__btn"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onAction("todo")}
      >
        转待办<kbd>3</kbd>
      </button>
    </div>
  );
}
