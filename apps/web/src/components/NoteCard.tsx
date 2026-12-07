import type { NoteNode } from "@adhd-brainstorm/shared";
import { type CSSProperties, memo, type PointerEvent, useCallback } from "react";
import type { PendingEdgeLinkState } from "./AiBranchCard.js";

export interface NoteCardProps {
  readonly node: NoteNode;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly pendingEdgeLink?: PendingEdgeLinkState | null;
  readonly onSelect: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onUpdateNote: (nodeId: string, patch: { title?: string; content?: string }) => void;
  readonly onStartEdgeLink?: (sourceNodeId: string, kind: "cross_link" | "branch") => void;
  readonly onCompleteEdgeLink?: (targetNodeId: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

export const NoteCard = memo(function NoteCard({
  node,
  selected,
  dragging,
  pendingEdgeLink,
  onSelect,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onUpdateNote,
  onStartEdgeLink,
  onCompleteEdgeLink,
  onDeleteNode,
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

  const canCompleteLinkHere =
    pendingEdgeLink !== null &&
    pendingEdgeLink !== undefined &&
    pendingEdgeLink.sourceNodeId !== node.id;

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
        {canCompleteLinkHere && onCompleteEdgeLink ? (
          <div className="note__link-banner" onPointerDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="card__link-target-btn"
              onClick={(e) => {
                e.stopPropagation();
                onCompleteEdgeLink(node.id);
              }}
            >
              {pendingEdgeLink.kind === "branch" ? "作为汇聚目标" : "连接到此"}
            </button>
          </div>
        ) : null}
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
        {onStartEdgeLink || onDeleteNode ? (
          <div className="card__foot">
            {onStartEdgeLink ? (
              <button
                type="button"
                className="card__action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onStartEdgeLink(node.id, "cross_link");
                }}
              >
                关联
              </button>
            ) : null}
            {onDeleteNode ? (
              <button
                type="button"
                className="card__action-btn"
                aria-label="删除笔记"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteNode(node.id);
                }}
              >
                删除
              </button>
            ) : null}
          </div>
        ) : null}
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
