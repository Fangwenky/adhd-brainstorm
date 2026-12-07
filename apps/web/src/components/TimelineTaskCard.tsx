import type { TimelineTaskNode } from "@adhd-brainstorm/shared";
import { type CSSProperties, memo, type PointerEvent, useCallback } from "react";

export interface TimelineTaskCardProps {
  readonly node: TimelineTaskNode;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly onSelect: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onToggleTaskStatus: (nodeId: string, taskId: string) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

const STATUS_LABELS = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
} as const;

export const TimelineTaskCard = memo(function TimelineTaskCard({
  node,
  selected,
  dragging,
  onSelect,
  onHoverChange,
  onDragStart,
  onToggleTaskStatus,
  onRegisterElement,
}: TimelineTaskCardProps) {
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
      data-node-kind="timeline_task"
      className={[
        "card",
        "card--timeline",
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
          className="timeline__header"
          onPointerDown={(e) => onDragStart(node.id, e)}
          title="拖动时间线卡"
        >
          <h4 className="timeline__title">{node.title}</h4>
        </div>

        <div className="timeline__body">
          <div className="timeline__axis">
            <span />
            <div className="timeline__ticks">
              {node.timeline.axisLabels.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
          </div>

          {node.timeline.items.map((item) => (
            <div
              key={item.id}
              className={`timeline__task ${item.status === "done" ? "is-done" : ""}`}
              data-task-status={item.status}
            >
              <div className="timeline__task-name">
                <input
                  type="checkbox"
                  checked={item.status === "done"}
                  aria-checked={
                    item.status === "done" ? "true" : item.status === "doing" ? "mixed" : "false"
                  }
                  aria-label={`${item.title}（${STATUS_LABELS[item.status]}）`}
                  className={`timeline__checkbox is-${item.status}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={() => onToggleTaskStatus(node.id, item.id)}
                />
                <span className="timeline__task-label" title={item.title}>
                  {item.title}
                </span>
              </div>
              <div className="timeline__track">
                <span
                  className="timeline__bar"
                  style={{
                    left: `${item.startRatio * 100}%`,
                    width: `${Math.max(4, (item.endRatio - item.startRatio) * 100)}%`,
                  }}
                />
              </div>
            </div>
          ))}

          <i
            className="timeline__now"
            aria-hidden="true"
            style={{
              left: `calc(144px + (100% - 144px) * ${node.timeline.nowRatio})`,
            }}
          />
        </div>
      </div>

      <div className="card__mid" aria-hidden="true">
        <div className="card__mid-title">{node.title}</div>
        <div className="card__mid-summary">{node.summary}</div>
        <div className="card__skeleton">
          <i className="card__skeleton-line" style={{ width: "90%" }} />
          <i className="card__skeleton-line" style={{ width: "70%" }} />
          <i className="card__skeleton-line" style={{ width: "84%" }} />
          <i className="card__skeleton-line" style={{ width: "58%" }} />
        </div>
      </div>
    </article>
  );
});
