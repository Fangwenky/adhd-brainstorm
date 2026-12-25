import {
  composeMarkdownDoc,
  estimateNodeSize,
  parseMarkdownDoc,
  sanitizeNodeSourceCitations,
  type TimelineTaskNode,
} from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  type FormEvent,
  memo,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isNonDraggableControlTarget } from "../canvas/interactionStateMachine.js";
import type { NodeTreeTier } from "../canvas/nodeExpandStateMachine.js";
import { CardQuickDeleteButton } from "./CardQuickDeleteButton.js";
import type { CardClickMeta } from "./NoteCard.js";
import { SourceCitationList } from "./SourceCitationList.js";
import { SubtreeCollapseToggle, type SubtreeCollapseToggleSide } from "./SubtreeCollapseToggle.js";
import {
  UnifiedMarkdownEditor,
  type UnifiedMarkdownEditorHandle,
} from "./UnifiedMarkdownEditor.js";

export interface TimelineTaskEditPatch {
  readonly title?: string;
  readonly startRatio?: number;
  readonly endRatio?: number;
}

export interface TimelineTaskCardProps {
  readonly node: TimelineTaskNode;
  readonly selected: boolean;
  readonly expanded?: boolean;
  readonly editing?: boolean;
  readonly readingOpen?: boolean;
  readonly nodeTier?: NodeTreeTier;
  readonly parentTitle?: string | null;
  readonly collapsedWidth?: number;
  readonly flashing?: boolean;
  readonly pulsing?: boolean;
  readonly growing?: boolean;
  readonly spatialGliding?: boolean;
  readonly previewOutline?: boolean;
  readonly dragging: boolean;
  readonly onSelect: (nodeId: string) => void;
  readonly onClickCard?: (nodeId: string, meta?: CardClickMeta) => void;
  readonly onEnterEdit?: (nodeId: string) => void;
  readonly onExitEdit?: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange?: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onUpdateTitle?: (nodeId: string, title: string) => void;
  readonly onUpdateHeader?: (
    nodeId: string,
    patch: { title?: string; description?: string },
  ) => void;
  readonly onToggleTaskStatus: (nodeId: string, taskId: string) => void;
  readonly onAddTask?: (
    nodeId: string,
    input: { readonly title: string; readonly startRatio: number; readonly endRatio: number },
  ) => void;
  readonly onUpdateTask?: (nodeId: string, taskId: string, patch: TimelineTaskEditPatch) => void;
  readonly onDeleteTask?: (nodeId: string, taskId: string) => void;
  readonly onOpenReading?: (nodeId: string) => void;
  readonly onOpenInSidebar?: (nodeId: string) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly quickDeleteHidden?: boolean;
  readonly subtreeChildCount?: number;
  readonly subtreeDescendantCount?: number;
  readonly subtreeCollapsed?: boolean;
  readonly subtreeHiddenDescendantCount?: number;
  readonly subtreeToggleSide?: SubtreeCollapseToggleSide;
  readonly onToggleSubtree?: (nodeId: string) => void;
  readonly menuCloseSeq?: number;
  readonly onMenuOpenChange?: (nodeId: string, open: boolean) => void;
  readonly onRegisterEditorFlush?: (nodeId: string, flush: (() => void) | null) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

function isImeComposingEvent(e: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
}): boolean {
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}

const STATUS_LABELS = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
} as const;

export const TimelineTaskCard = memo(function TimelineTaskCard({
  node,
  selected,
  expanded = false,
  editing = false,
  readingOpen = false,
  nodeTier,
  parentTitle = null,
  collapsedWidth,
  flashing = false,
  pulsing = false,
  growing = false,
  spatialGliding = false,
  previewOutline = false,
  dragging,
  onSelect,
  onClickCard,
  onEnterEdit,
  onExitEdit,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onUpdateTitle,
  onUpdateHeader,
  onToggleTaskStatus,
  onAddTask,
  onUpdateTask,
  onDeleteTask,
  onOpenReading,
  onOpenInSidebar,
  onOpenExternalUrl,
  onDeleteNode,
  quickDeleteHidden = false,
  subtreeChildCount = 0,
  subtreeDescendantCount = 0,
  subtreeCollapsed = false,
  subtreeHiddenDescendantCount = 0,
  subtreeToggleSide = "right",
  onToggleSubtree,
  menuCloseSeq = 0,
  onMenuOpenChange,
  onRegisterEditorFlush,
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

  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const headerEditorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const pendingClickCoordsRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const editTitleInputRef = useRef<HTMLInputElement | null>(null);
  const addTaskInputRef = useRef<HTMLInputElement | null>(null);

  const canEditHeader = Boolean(onUpdateHeader || onUpdateTitle);
  const effectiveTier: NodeTreeTier = nodeTier ?? (node.isRoot ? "root" : "leaf");
  const isRootTier = effectiveTier === "root" || node.isRoot;
  const isExpandedView = expanded || editing;

  useEffect(() => {
    if (editing && canEditHeader) {
      if (pendingClickCoordsRef.current === null) {
        headerEditorHandleRef.current?.focus();
      }
      if (onRegisterEditorFlush) {
        onRegisterEditorFlush(node.id, () => {
          headerEditorHandleRef.current?.flush();
        });
        return () => {
          onRegisterEditorFlush(node.id, null);
        };
      }
    } else if (!editing) {
      pendingClickCoordsRef.current = null;
    }
    return;
  }, [canEditHeader, editing, node.id, onRegisterEditorFlush]);

  // P1-4: Read/write timeline's own `timeline.description` (inside `timeline_json`), NEVER `node.content`!
  const composedHeaderDoc = useMemo(
    () => composeMarkdownDoc(node.title, node.timeline.description ?? ""),
    [node.timeline.description, node.title],
  );

  const handleHeaderDocChange = useCallback(
    (nextDoc: string) => {
      if (nextDoc === composedHeaderDoc) {
        return;
      }
      const parsed = parseMarkdownDoc(nextDoc);
      if (onUpdateHeader) {
        onUpdateHeader(node.id, { title: parsed.title, description: parsed.body });
      } else if (onUpdateTitle) {
        onUpdateTitle(node.id, parsed.title);
      }
    },
    [composedHeaderDoc, node.id, onUpdateHeader, onUpdateTitle],
  );

  const handleHeaderSaveAndExit = useCallback(
    (finalDoc: string) => {
      handleHeaderDocChange(finalDoc);
      onExitEdit?.(node.id);
    },
    [handleHeaderDocChange, node.id, onExitEdit],
  );

  useEffect(() => {
    if (menuCloseSeq > 0 || !isExpandedView) {
      setMenuOpen(false);
    }
  }, [isExpandedView, menuCloseSeq]);

  useEffect(() => {
    onMenuOpenChange?.(node.id, menuOpen);
    return () => {
      onMenuOpenChange?.(node.id, false);
    };
  }, [menuOpen, node.id, onMenuOpenChange]);

  useEffect(() => {
    if (editingTaskId !== null) {
      editTitleInputRef.current?.focus();
    }
  }, [editingTaskId]);

  useEffect(() => {
    if (addingTask) {
      addTaskInputRef.current?.focus();
    }
  }, [addingTask]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (ev: globalThis.PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (isImeComposingEvent(ev)) return;
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleOutside, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutside, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [menuOpen]);

  const setArticleRef = useCallback(
    (el: HTMLElement | null) => {
      onRegisterElement(node.id, el as HTMLDivElement | null);
    },
    [node.id, onRegisterElement],
  );

  const resolvedCollapsedWidth = useMemo(
    () => collapsedWidth ?? estimateNodeSize(node, { expanded: false, isRoot: isRootTier }).width,
    [collapsedWidth, isRootTier, node],
  );

  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${isExpandedView ? Math.min(460, Math.max(360, node.width)) : resolvedCollapsedWidth}px`,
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
    const willExceedCanvasCap = !editing && node.timeline.items.length >= 8;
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
    if (willExceedCanvasCap && !readingOpen) {
      onOpenReading?.(node.id);
    }
  };

  const verifiedSources = useMemo(
    () => sanitizeNodeSourceCitations(node.aiMeta?.sources ?? []),
    [node.aiMeta?.sources],
  );
  const isItemsTruncated = !editing && node.timeline.items.length > 8;
  const displayedItems = isItemsTruncated ? node.timeline.items.slice(0, 8) : node.timeline.items;
  const displayTitle = node.title || "未命名时间线";
  const compactBadgeLabel = `${node.timeline.items.length} 项`;
  const hasDetailContent =
    node.timeline.items.length > 0 || (node.timeline.description?.trim().length ?? 0) > 0;
  const leafBarPercent = Math.max(36, Math.min(92, Math.round(34 + displayTitle.length * 4.5)));
  const openSidebarHandler = onOpenInSidebar ?? onOpenReading;

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind="timeline_task"
      data-node-tier={effectiveTier}
      data-expanded={isExpandedView ? "true" : "false"}
      data-editing={editing ? "true" : "false"}
      data-reading-active={readingOpen ? "true" : "false"}
      data-preview-target={previewOutline ? "true" : undefined}
      className={[
        "card",
        "card--timeline",
        `card--tier-${effectiveTier}`,
        isExpandedView ? "is-expanded" : "is-collapsed",
        selected ? "is-selected" : "",
        editing ? "is-editing" : "",
        readingOpen ? "is-reading" : "",
        flashing ? "is-flashing" : "",
        pulsing ? "is-pulsing" : "",
        growing ? "is-growing" : "",
        spatialGliding ? "is-spatial-gliding" : "",
        previewOutline ? "is-preview-target" : "",
        dragging ? "is-dragging" : "",
        menuOpen ? "has-menu-open" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={style}
      onMouseEnter={() => onHoverChange(node.id, true)}
      onMouseLeave={() => onHoverChange(node.id, false)}
      onPointerDown={(e) => {
        onSelect(node.id);
        const targetEl = e.target as Element | null;
        if (!editing) {
          if (!targetEl?.closest("button, input, textarea, [data-no-drag], .popover-menu")) {
            pendingClickCoordsRef.current = { x: e.clientX, y: e.clientY };
          }
          if (
            !isNonDraggableControlTarget(targetEl, false) &&
            !targetEl?.closest("[data-card-expanded-body='true']")
          ) {
            onDragStart(node.id, e);
          }
        }
      }}
      onClick={(e) => {
        if (editing) return;
        const targetEl = e.target as Element | null;
        if (targetEl?.closest("button, input, textarea, [data-no-drag], .popover-menu")) {
          return;
        }
        pendingClickCoordsRef.current = { x: e.clientX, y: e.clientY };
        const onTitleArea =
          !isExpandedView || Boolean(targetEl?.closest("[data-card-expand-title='true']"));
        onClickCard?.(node.id, {
          clientX: e.clientX,
          clientY: e.clientY,
          onTitleArea,
        });
      }}
      onKeyDown={(e) => {
        if (!editing && e.target === e.currentTarget && e.key === " ") {
          e.preventDefault();
          onClickCard?.(node.id, { clientX: 0, clientY: 0, onTitleArea: true });
        }
      }}
      onDoubleClick={(e) => {
        if (!editing && onEnterEdit) {
          const targetEl = e.target as Element | null;
          if (!targetEl?.closest("button, input, [data-no-drag], .popover-menu")) {
            e.stopPropagation();
            pendingClickCoordsRef.current = { x: e.clientX, y: e.clientY };
            onEnterEdit(node.id);
          }
        }
      }}
      onFocus={() => onSelect(node.id)}
    >
      {onDeleteNode && !editing && !dragging && !quickDeleteHidden ? (
        <CardQuickDeleteButton
          targetId={node.id}
          ariaLabel="删除卡片"
          onDelete={() => onDeleteNode(node.id)}
        />
      ) : null}
      {!isExpandedView && !dragging && subtreeChildCount > 0 && onToggleSubtree ? (
        <SubtreeCollapseToggle
          nodeId={node.id}
          childCount={subtreeChildCount}
          descendantCount={subtreeDescendantCount}
          collapsed={subtreeCollapsed}
          hiddenDescendantCount={subtreeHiddenDescendantCount}
          side={subtreeToggleSide}
          onToggle={onToggleSubtree}
        />
      ) : null}
      {!isExpandedView ? (
        <>
          <div className="card__pill" data-card-expand-title="true">
            {isRootTier ? (
              <span
                className="card__root-diamond"
                data-root-badge="true"
                role="img"
                aria-label="根节点"
              >
                ◆
              </span>
            ) : null}
            <span className="card__pill-title" data-node-title="true">
              {displayTitle}
            </span>
            <span className="card__kind-badge" data-node-kind-badge="true">
              {compactBadgeLabel}
            </span>
            {verifiedSources.length > 0 ? (
              <span
                className="card__source-arrow"
                data-node-source-arrow="true"
                role="img"
                title={`含 ${verifiedSources.length} 篇参考来源`}
                aria-label="附参考来源"
              >
                ↗
              </span>
            ) : hasDetailContent ? (
              <span
                className="card__detail-dot"
                data-node-has-detail-dot="true"
                aria-hidden="true"
              />
            ) : null}
          </div>
          {effectiveTier === "leaf" ? (
            <div className="card__leaf-bar" data-leaf-lod-bar="true" aria-hidden="true">
              <span className="card__leaf-bar-fill" style={{ width: `${leafBarPercent}%` }} />
            </div>
          ) : null}
        </>
      ) : (
        <div className="card__full" data-node-expanded-card="true">
          {parentTitle ? (
            <div className="card__parent-crumb" data-node-parent-crumb="true">
              {parentTitle} ›
            </div>
          ) : null}
          <div
            className="timeline__header"
            data-card-drag-handle="true"
            data-card-expand-title="true"
            onPointerDown={(e) => onDragStart(node.id, e)}
            title="拖动时间线卡"
          >
            <div className="card__title-row timeline__title-row">
              {node.isRoot ? (
                <span
                  className="card__root-badge"
                  data-root-badge="true"
                  role="img"
                  aria-label="根节点"
                />
              ) : null}
              {editing && canEditHeader ? (
                <UnifiedMarkdownEditor
                  value={composedHeaderDoc}
                  ariaLabel="时间线标题"
                  placeholder="未命名时间线"
                  variant="header"
                  autoFocus={true}
                  initialClickCoords={pendingClickCoordsRef.current}
                  editorHandleRef={headerEditorHandleRef}
                  onChange={handleHeaderDocChange}
                  onSaveAndExit={handleHeaderSaveAndExit}
                  onFocusChange={(focused) => onFocusChange?.(node.id, focused)}
                />
              ) : (
                <div className="card__header-browse">
                  <h4 className="timeline__title">{node.title || "未命名时间线"}</h4>
                  {(node.timeline.description ?? "").trim().length > 0 ? (
                    <p className="card__header-desc timeline__desc">{node.timeline.description}</p>
                  ) : null}
                </div>
              )}
            </div>
            <div
              ref={menuWrapRef}
              className="timeline__header-actions"
              onPointerDown={(e) => e.stopPropagation()}
            >
              {onAddTask ? (
                <button
                  type="button"
                  className="card__action-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpen(false);
                    setAddingTask((prev) => !prev);
                  }}
                >
                  + 任务
                </button>
              ) : null}
              {onDeleteNode ? (
                <button
                  type="button"
                  className="card__action-btn card__more-btn"
                  aria-label="时间线更多操作"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpen((prev) => !prev);
                  }}
                >
                  ···
                </button>
              ) : null}
              {menuOpen && onDeleteNode ? (
                <div
                  className="popover-menu timeline__menu"
                  role="menu"
                  aria-label="时间线操作菜单"
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="popover-menu__item"
                    aria-label="删除时间线卡"
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuOpen(false);
                      onDeleteNode(node.id);
                    }}
                  >
                    <span>删除</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          <div
            className={`timeline__body card__expanded-body ${isItemsTruncated ? "is-capped" : ""}`}
            data-card-expanded-body="true"
          >
            <div className="timeline__axis">
              <span />
              <div className="timeline__ticks">
                {node.timeline.axisLabels.map((label) => (
                  <span key={label}>{label}</span>
                ))}
              </div>
            </div>

            {displayedItems.map((item) => {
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
                      <button
                        type="button"
                        className="timeline__task-label"
                        title="双击或按 Enter / F2 编辑任务"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          if (!editing && !isEditing) {
                            e.stopPropagation();
                            onSelect(node.id);
                          }
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          if (onUpdateTask) {
                            beginEditTask(item);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposingEvent(e)) return;
                          if ((e.key === "Enter" || e.key === "F2") && onUpdateTask) {
                            e.preventDefault();
                            e.stopPropagation();
                            beginEditTask(item);
                          }
                        }}
                      >
                        {item.title}
                      </button>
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
                      {onDeleteTask ? (
                        <div
                          className="timeline__row-actions"
                          onPointerDown={(e) => e.stopPropagation()}
                        >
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
                        ref={editTitleInputRef}
                        type="text"
                        className="timeline__inline-input"
                        aria-label="编辑任务标题"
                        value={editTitle}
                        onFocus={() => onFocusChange?.(node.id, true)}
                        onBlur={() => onFocusChange?.(node.id, false)}
                        onChange={(e) => setEditTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (isImeComposingEvent(e)) return;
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
                          if (isImeComposingEvent(e)) return;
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
                          if (isImeComposingEvent(e)) return;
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
            {isItemsTruncated ? <div className="card__body-fade" aria-hidden="true" /> : null}
          </div>

          {addingTask && onAddTask ? (
            <form
              className="timeline__inline-form"
              noValidate
              onPointerDown={(e) => e.stopPropagation()}
              onSubmit={handleAddTaskSubmit}
            >
              <input
                ref={addTaskInputRef}
                type="text"
                className="timeline__inline-input"
                aria-label="新任务标题"
                placeholder="输入任务标题…"
                value={newTaskTitle}
                onFocus={() => onFocusChange?.(node.id, true)}
                onBlur={() => onFocusChange?.(node.id, false)}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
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
                  if (isImeComposingEvent(e)) return;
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
                  if (isImeComposingEvent(e)) return;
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
          {!editing && verifiedSources.length > 0 ? (
            <SourceCitationList
              sources={verifiedSources}
              variant="compact"
              className="card__expanded-sources"
              onOpenUrl={onOpenExternalUrl ? (url) => onOpenExternalUrl(url) : undefined}
              onViewAll={openSidebarHandler ? () => openSidebarHandler(node.id) : undefined}
            />
          ) : null}
          {!editing && (openSidebarHandler || (subtreeChildCount > 0 && onToggleSubtree)) ? (
            <div
              className="card__expanded-actions"
              data-no-drag="true"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="card__expanded-actions-group">
                {subtreeChildCount > 0 && onToggleSubtree ? (
                  <button
                    type="button"
                    className="card__expanded-action-btn card__expanded-action-btn--subtree"
                    data-expanded-subtree-toggle={node.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSubtree(node.id);
                    }}
                  >
                    {subtreeCollapsed
                      ? `展开分支 · ${subtreeDescendantCount > 0 ? subtreeDescendantCount : subtreeHiddenDescendantCount > 0 ? subtreeHiddenDescendantCount : subtreeChildCount}`
                      : `收起分支 · ${subtreeDescendantCount > 0 ? subtreeDescendantCount : subtreeChildCount}`}
                  </button>
                ) : null}
              </div>
              {openSidebarHandler ? (
                <button
                  type="button"
                  className="card__expanded-action-btn"
                  data-open-in-sidebar-btn={node.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    openSidebarHandler(node.id);
                  }}
                >
                  在侧栏打开
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </article>
  );
});
