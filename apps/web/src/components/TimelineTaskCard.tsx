import type { TimelineTaskNode } from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  type FormEvent,
  memo,
  type PointerEvent,
  useCallback,
  useState,
} from "react";
import type { PendingEdgeLinkState } from "./AiBranchCard.js";

export interface TimelineTaskEditPatch {
  readonly title?: string;
  readonly startRatio?: number;
  readonly endRatio?: number;
}

export interface TimelineTaskCardProps {
  readonly node: TimelineTaskNode;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly pendingEdgeLink?: PendingEdgeLinkState | null;
  readonly onSelect: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange?: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onToggleTaskStatus: (nodeId: string, taskId: string) => void;
  readonly onAddTask?: (
    nodeId: string,
    input: { readonly title: string; readonly startRatio: number; readonly endRatio: number },
  ) => void;
  readonly onUpdateTask?: (nodeId: string, taskId: string, patch: TimelineTaskEditPatch) => void;
  readonly onDeleteTask?: (nodeId: string, taskId: string) => void;
  readonly onStartEdgeLink?: (sourceNodeId: string, kind: "cross_link" | "branch") => void;
  readonly onCompleteEdgeLink?: (targetNodeId: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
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
  pendingEdgeLink,
  onSelect,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onToggleTaskStatus,
  onAddTask,
  onUpdateTask,
  onDeleteTask,
  onStartEdgeLink,
  onCompleteEdgeLink,
  onDeleteNode,
  onRegisterElement,
}: TimelineTaskCardProps) {
  const [addingTask, setAddingTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newStartRatio, setNewStartRatio] = useState("0.2");
  const [newEndRatio, setNewEndRatio] = useState("0.6");

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editStartRatio, setEditStartRatio] = useState("0");
  const [editEndRatio, setEditEndRatio] = useState("0.5");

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

  const beginEditTask = (item: {
    readonly id: string;
    readonly title: string;
    readonly startRatio: number;
    readonly endRatio: number;
  }) => {
    setEditingTaskId(item.id);
    setEditTitle(item.title);
    setEditStartRatio(String(Number(item.startRatio.toFixed(2))));
    setEditEndRatio(String(Number(item.endRatio.toFixed(2))));
  };

  const handleSaveEdit = (
    e: FormEvent,
    item: { readonly id: string; readonly startRatio: number; readonly endRatio: number },
  ) => {
    e.preventDefault();
    const trimmed = editTitle.trim();
    if (!trimmed || !onUpdateTask) {
      return;
    }
    const parsedStart = Number.parseFloat(editStartRatio);
    const parsedEnd = Number.parseFloat(editEndRatio);
    onUpdateTask(node.id, item.id, {
      title: trimmed,
      startRatio: Number.isFinite(parsedStart) ? parsedStart : item.startRatio,
      endRatio: Number.isFinite(parsedEnd) ? parsedEnd : item.endRatio,
    });
    setEditingTaskId(null);
    onFocusChange?.(node.id, false);
  };

  const handleAddTaskSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newTaskTitle.trim();
    if (!trimmed || !onAddTask) {
      return;
    }
    const parsedStart = Number.parseFloat(newStartRatio);
    const parsedEnd = Number.parseFloat(newEndRatio);
    onAddTask(node.id, {
      title: trimmed,
      startRatio: Number.isFinite(parsedStart) ? parsedStart : 0.2,
      endRatio: Number.isFinite(parsedEnd) ? parsedEnd : 0.6,
    });
    setNewTaskTitle("");
    setNewStartRatio("0.2");
    setNewEndRatio("0.6");
    setAddingTask(false);
    onFocusChange?.(node.id, false);
  };

  const canCompleteLinkHere =
    pendingEdgeLink !== null &&
    pendingEdgeLink !== undefined &&
    pendingEdgeLink.sourceNodeId !== node.id;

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
          <div className="timeline__header-actions" onPointerDown={(e) => e.stopPropagation()}>
            {canCompleteLinkHere && onCompleteEdgeLink ? (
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
            ) : null}
            {onAddTask ? (
              <button
                type="button"
                className="card__action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setAddingTask((prev) => !prev);
                }}
              >
                + 添加任务
              </button>
            ) : null}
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
                aria-label="删除时间线卡"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteNode(node.id);
                }}
              >
                删除
              </button>
            ) : null}
          </div>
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

          {node.timeline.items.map((item) => {
            const isEditing = editingTaskId === item.id;
            return (
              <div key={item.id} className="timeline__row-group" data-task-id={item.id}>
                <div
                  className={`timeline__task ${item.status === "done" ? "is-done" : ""}`}
                  data-task-status={item.status}
                >
                  <div className="timeline__task-name">
                    <input
                      type="checkbox"
                      checked={item.status === "done"}
                      aria-checked={
                        item.status === "done"
                          ? "true"
                          : item.status === "doing"
                            ? "mixed"
                            : "false"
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
                  <div className="timeline__track-wrap">
                    <div className="timeline__track">
                      <span
                        className="timeline__bar"
                        style={{
                          left: `${item.startRatio * 100}%`,
                          width: `${Math.max(4, (item.endRatio - item.startRatio) * 100)}%`,
                        }}
                      />
                    </div>
                    {onUpdateTask || onDeleteTask ? (
                      <div
                        className="timeline__row-actions"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        {onUpdateTask ? (
                          <button
                            type="button"
                            className="timeline__mini-btn"
                            aria-label={`编辑任务 ${item.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isEditing) {
                                setEditingTaskId(null);
                              } else {
                                beginEditTask(item);
                              }
                            }}
                          >
                            改
                          </button>
                        ) : null}
                        {onDeleteTask ? (
                          <button
                            type="button"
                            className="timeline__mini-btn"
                            aria-label={`删除任务 ${item.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteTask(node.id, item.id);
                              if (isEditing) {
                                setEditingTaskId(null);
                              }
                            }}
                          >
                            ×
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                {isEditing ? (
                  <form
                    className="timeline__inline-form"
                    noValidate
                    onPointerDown={(e) => e.stopPropagation()}
                    onSubmit={(e) => handleSaveEdit(e, item)}
                  >
                    <input
                      type="text"
                      className="timeline__inline-input"
                      aria-label="编辑任务标题"
                      value={editTitle}
                      onFocus={() => onFocusChange?.(node.id, true)}
                      onBlur={() => onFocusChange?.(node.id, false)}
                      onChange={(e) => setEditTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setEditingTaskId(null);
                          onFocusChange?.(node.id, false);
                          e.currentTarget.blur();
                        }
                      }}
                    />
                    <input
                      type="number"
                      step="0.05"
                      min="0"
                      max="0.95"
                      className="timeline__ratio-input"
                      aria-label="编辑开始比例"
                      value={editStartRatio}
                      onFocus={() => onFocusChange?.(node.id, true)}
                      onBlur={() => onFocusChange?.(node.id, false)}
                      onChange={(e) => setEditStartRatio(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setEditingTaskId(null);
                          onFocusChange?.(node.id, false);
                          e.currentTarget.blur();
                        }
                      }}
                    />
                    <input
                      type="number"
                      step="0.05"
                      min="0.05"
                      max="1"
                      className="timeline__ratio-input"
                      aria-label="编辑结束比例"
                      value={editEndRatio}
                      onFocus={() => onFocusChange?.(node.id, true)}
                      onBlur={() => onFocusChange?.(node.id, false)}
                      onChange={(e) => setEditEndRatio(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setEditingTaskId(null);
                          onFocusChange?.(node.id, false);
                          e.currentTarget.blur();
                        }
                      }}
                    />
                    <button type="submit" className="card__action-btn">
                      保存
                    </button>
                  </form>
                ) : null}
              </div>
            );
          })}

          <i
            className="timeline__now"
            aria-hidden="true"
            style={{
              left: `calc(144px + (100% - 144px) * ${node.timeline.nowRatio})`,
            }}
          />
        </div>

        {addingTask && onAddTask ? (
          <form
            className="timeline__inline-form"
            noValidate
            onPointerDown={(e) => e.stopPropagation()}
            onSubmit={handleAddTaskSubmit}
          >
            <input
              type="text"
              className="timeline__inline-input"
              aria-label="新任务标题"
              placeholder="输入任务标题…"
              value={newTaskTitle}
              onFocus={() => onFocusChange?.(node.id, true)}
              onBlur={() => onFocusChange?.(node.id, false)}
              onChange={(e) => setNewTaskTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setAddingTask(false);
                  onFocusChange?.(node.id, false);
                  e.currentTarget.blur();
                }
              }}
            />
            <input
              type="number"
              step="0.05"
              min="0"
              max="0.95"
              className="timeline__ratio-input"
              aria-label="新任务开始比例"
              value={newStartRatio}
              onFocus={() => onFocusChange?.(node.id, true)}
              onBlur={() => onFocusChange?.(node.id, false)}
              onChange={(e) => setNewStartRatio(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setAddingTask(false);
                  onFocusChange?.(node.id, false);
                  e.currentTarget.blur();
                }
              }}
            />
            <input
              type="number"
              step="0.05"
              min="0.05"
              max="1"
              className="timeline__ratio-input"
              aria-label="新任务结束比例"
              value={newEndRatio}
              onFocus={() => onFocusChange?.(node.id, true)}
              onBlur={() => onFocusChange?.(node.id, false)}
              onChange={(e) => setNewEndRatio(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setAddingTask(false);
                  onFocusChange?.(node.id, false);
                  e.currentTarget.blur();
                }
              }}
            />
            <button type="submit" className="card__action-btn">
              添加
            </button>
          </form>
        ) : null}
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
