import type { NoteNode } from "@adhd-brainstorm/shared";
import { type CSSProperties, memo, type PointerEvent, useCallback } from "react";

export interface NoteCardProps {
  readonly node: NoteNode;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly onSelect: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onUpdateNote: (nodeId: string, patch: { title?: string; content?: string }) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

export const NoteCard = memo(function NoteCard({
  node,
  selected,
  dragging,
  onSelect,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onUpdateNote,
  onRegisterElement,
}: NoteCardProps) {
  const setArticleRef = useCallback(
    (el: HTMLElement | null) => {
      onRegisterElement(node.id, el as HTMLDivElement | null);
    },
    [node.id, onRegisterElement],
  );

  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${node.width}px`,
  };

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind="note"
      className={[
        "card",
        "card--note",
        selected ? "is-selected" : "",
        dragging ? "is-dragging" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={style}
      onMouseEnter={() => onHoverChange(node.id, true)}
      onMouseLeave={() => onHoverChange(node.id, false)}
      onPointerDown={() => onSelect(node.id)}
      onFocus={() => onSelect(node.id)}
    >
      <div className="card__full">
        <div
          className="note__drag-bar"
          onPointerDown={(e) => onDragStart(node.id, e)}
          title="拖动笔记卡"
        />
        <input
          type="text"
          className="note__title-input"
          aria-label="笔记标题"
          value={node.title}
          placeholder="标题"
          onFocus={() => onFocusChange(node.id, true)}
          onBlur={() => onFocusChange(node.id, false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
          onChange={(e) => onUpdateNote(node.id, { title: e.target.value })}
        />
        <textarea
          className="note__body-input"
          aria-label="笔记正文"
          value={node.content}
          placeholder="写点什么…"
          onFocus={() => onFocusChange(node.id, true)}
          onBlur={() => onFocusChange(node.id, false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
          onChange={(e) => onUpdateNote(node.id, { content: e.target.value })}
        />
      </div>

      <div className="card__mid" aria-hidden="true">
        <div className="card__mid-title">{node.title || "自由笔记"}</div>
        <div className="card__mid-summary">{node.summary}</div>
        <div className="card__skeleton">
          <i className="card__skeleton-line" style={{ width: "88%" }} />
          <i className="card__skeleton-line" style={{ width: "74%" }} />
          <i className="card__skeleton-line" style={{ width: "82%" }} />
          <i className="card__skeleton-line" style={{ width: "55%" }} />
        </div>
      </div>
    </article>
  );
});
