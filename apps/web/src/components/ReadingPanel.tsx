import { type CanvasNode, serializeTableToMarkdown } from "@adhd-brainstorm/shared";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatClockLabel } from "../adapters/storage.js";
import { exportDocumentToMarkdown } from "../export/markdownExport.js";
import type { AnchorLinkTarget } from "./AiBranchCard.js";
import { CardKindGlyph } from "./CardKindGlyph.js";
import { SafeMarkdown } from "./SafeMarkdown.js";

export interface ReadingPanelProps {
  readonly node: CanvasNode | null;
  readonly anchors: readonly AnchorLinkTarget[];
  readonly thinking?: string;
  readonly inert?: boolean;
  readonly onClose: () => void;
  readonly onLocateCard: (nodeId: string) => void;
  readonly onEnterEdit: (nodeId: string) => void;
  readonly onToggleRoot: (nodeId: string) => void;
  readonly onDeleteNode: (nodeId: string) => void;
  readonly onJumpToNode: (nodeId: string) => void;
  readonly onHighlightEdge: (targetNodeId: string | null) => void;
  readonly onToggleTaskStatus?: (nodeId: string, taskId: string) => void;
  readonly onClearSelection?: () => void;
  readonly onSubmitFollowUp: (sourceNodeId: string, prompt: string) => void;
}

const TIMELINE_STATUS_LABELS = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
} as const;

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

function getReadingPanelTitle(node: CanvasNode): string {
  switch (node.kind) {
    case "ai_branch":
      return node.prompt.trim() || node.title.trim() || "AI 问答";
    case "note":
      return node.title.trim() || "自由笔记";
    case "table":
      return node.title.trim() || "未命名表格";
    case "timeline_task":
      return node.title.trim() || "未命名时间线";
  }
}

function getReadingPanelMeta(node: CanvasNode): string {
  switch (node.kind) {
    case "ai_branch": {
      const statusText =
        node.aiMeta.status === "streaming"
          ? "生成中"
          : node.aiMeta.status === "queued"
            ? "排队中"
            : node.aiMeta.status === "draft"
              ? "草稿"
              : node.aiMeta.status === "error"
                ? "出错"
                : node.aiMeta.status === "aborted"
                  ? "已停止"
                  : node.aiMeta.timestampLabel || formatClockLabel(node.updatedAt);
      const chars = node.content.trim().length.toLocaleString("en-US");
      return `${node.aiMeta.model} · ${statusText} · ${chars} 字`;
    }
    case "note": {
      const chars = node.content.trim().length.toLocaleString("en-US");
      return `笔记 · ${formatClockLabel(node.updatedAt)} · ${chars} 字`;
    }
    case "table": {
      return `表格 · ${formatClockLabel(node.updatedAt)} · ${node.table.columns.length} 列 × ${node.table.rows.length} 行`;
    }
    case "timeline_task": {
      return `时间线 · ${formatClockLabel(node.updatedAt)} · 共 ${node.timeline.items.length} 项`;
    }
  }
}

function serializeNodeForCopy(node: CanvasNode): string {
  switch (node.kind) {
    case "ai_branch":
      return node.prompt.trim().length > 0 ? `${node.prompt}\n\n${node.content}` : node.content;
    case "note":
      return exportDocumentToMarkdown(node.title, node.content);
    case "table": {
      const heading = node.title.trim() ? `# ${node.title.trim()}\n\n` : "";
      const caption = node.table.caption?.trim() ? `${node.table.caption.trim()}\n\n` : "";
      return `${heading}${caption}${serializeTableToMarkdown(node.table)}`;
    }
    case "timeline_task": {
      const heading = node.title.trim() ? `# ${node.title.trim()}\n\n` : "";
      const desc = node.timeline.description?.trim()
        ? `${node.timeline.description.trim()}\n\n`
        : "";
      const lines = node.timeline.items.map(
        (item) => `- [${item.status === "done" ? "x" : " "}] ${item.title}`,
      );
      return `${heading}${desc}${lines.join("\n")}`;
    }
  }
}

function readOwnCell(cells: Record<string, string>, colId: string): string {
  return Object.hasOwn(cells, colId) ? (cells[colId] ?? "") : "";
}

/**
 * Right-side fixed reading panel (v0.3.2 Spec §2):
 * Displays full AI answers, long notes, tables (>8 rows), and timelines (>8 items)
 * outside the spatial canvas with full wheel/pinch isolation, streaming auto-scroll
 * (<=24px bottom threshold), text-selection follow-up, and inline follow-up composer.
 */
export const ReadingPanel = memo(function ReadingPanel({
  node,
  anchors,
  thinking,
  inert = false,
  onClose,
  onLocateCard,
  onEnterEdit,
  onToggleRoot,
  onDeleteNode,
  onJumpToNode,
  onHighlightEdge,
  onToggleTaskStatus,
  onClearSelection,
  onSubmitFollowUp,
}: ReadingPanelProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const [followUpText, setFollowUpText] = useState("");
  const [copied, setCopied] = useState(false);

  const panelRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const pinnedToBottomRef = useRef(false);
  const followUpTextRef = useRef("");
  const prevNodeIdRef = useRef<string | null>(null);
  const prevIsStreamingRef = useRef(false);

  const nodeId = node?.id ?? null;
  const isStreaming =
    node?.kind === "ai_branch" &&
    (node.aiMeta.status === "streaming" || node.aiMeta.status === "queued");
  const isDraftAi = node?.kind === "ai_branch" && node.aiMeta.status === "draft";
  const followUpDisabled = isStreaming || isDraftAi;
  const nodeContent = node?.content ?? "";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  // Reset transient UI state when switching to a different card
  useEffect(() => {
    void nodeId;
    setMenuOpen(false);
    setThinkingExpanded(false);
    followUpTextRef.current = "";
    setFollowUpText("");
    setCopied(false);
  }, [nodeId]);

  // Synchronously position scroll on card switch and re-pin to bottom when same card restarts streaming (retry/resend)
  useLayoutEffect(() => {
    const bodyEl = bodyRef.current;
    const nodeChanged = prevNodeIdRef.current !== nodeId;
    const enteredStreaming = !prevIsStreamingRef.current && isStreaming;
    prevNodeIdRef.current = nodeId;
    prevIsStreamingRef.current = isStreaming;

    if (nodeChanged) {
      if (isStreaming) {
        pinnedToBottomRef.current = true;
        if (bodyEl) {
          bodyEl.scrollTop = bodyEl.scrollHeight;
        }
      } else {
        pinnedToBottomRef.current = false;
        if (bodyEl) {
          bodyEl.scrollTop = 0;
        }
      }
      return;
    }

    if (enteredStreaming) {
      pinnedToBottomRef.current = true;
      if (bodyEl) {
        bodyEl.scrollTop = bodyEl.scrollHeight;
      }
    }
  }, [nodeId, isStreaming]);

  // Streaming auto-scroll: follow new chunks ONLY when user is within <= 24px of bottom
  useLayoutEffect(() => {
    if (!isStreaming || !pinnedToBottomRef.current || nodeContent.length < 0) {
      return;
    }
    const bodyEl = bodyRef.current;
    if (bodyEl) {
      bodyEl.scrollTop = bodyEl.scrollHeight;
    }
  }, [isStreaming, nodeContent]);

  // Isolate pinch-to-zoom inside ReadingPanel (prevent browser page zoom without zooming canvas)
  useEffect(() => {
    const el = panelRef.current;
    if (!el || !nodeId) {
      return;
    }
    const handleWheel = (ev: WheelEvent) => {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
      }
      ev.stopPropagation();
    };
    const handleGesture = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    el.addEventListener("gesturestart", handleGesture);
    el.addEventListener("gesturechange", handleGesture);
    return () => {
      el.removeEventListener("wheel", handleWheel);
      el.removeEventListener("gesturestart", handleGesture);
      el.removeEventListener("gesturechange", handleGesture);
    };
  }, [nodeId]);

  // Close more menu on outside pointerdown or Escape
  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const handleOutside = (ev: globalThis.PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (isImeComposingEvent(ev)) {
        return;
      }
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

  const handleBodyScroll = useCallback(() => {
    const bodyEl = bodyRef.current;
    if (!bodyEl) {
      return;
    }
    const distFromBottom = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight;
    pinnedToBottomRef.current = distFromBottom <= 24;
    onClearSelection?.();
  }, [onClearSelection]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!node) {
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(serializeNodeForCopy(node));
        if (!mountedRef.current) {
          return;
        }
        setCopied(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          if (mountedRef.current) {
            setCopied(false);
          }
        }, 1200);
      } catch {
        // Ignore clipboard rejection
      }
    }
    setMenuOpen(false);
  }, [node]);

  const handleSubmit = useCallback(() => {
    if (!node || followUpDisabled) {
      return;
    }
    const trimmed = followUpTextRef.current.trim();
    if (trimmed.length === 0) {
      return;
    }
    // Synchronously consume draft before dispatching so rapid double-clicks / repeat Enter cannot duplicate branches.
    followUpTextRef.current = "";
    setFollowUpText("");
    onSubmitFollowUp(node.id, trimmed);
  }, [followUpDisabled, node, onSubmitFollowUp]);

  if (!node) {
    return null;
  }

  const title = getReadingPanelTitle(node);
  const metaLine = getReadingPanelMeta(node);
  const placeholder = isStreaming
    ? "回答生成中…"
    : isDraftAi
      ? "请先发送当前问题…"
      : node.kind === "ai_branch"
        ? "追问这条回答…"
        : "基于这张卡片追问…";

  return (
    <aside
      ref={panelRef}
      className="reading-panel"
      aria-label="阅读侧栏"
      data-reading-panel="true"
      data-reading-node-id={node.id}
      data-ui-overlay="true"
      inert={inert}
      aria-hidden={inert || undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="reading-panel__head">
        <div className="reading-panel__title-wrap">
          <CardKindGlyph kind={node.kind} size={13} />
          <h2 className="reading-panel__title" title={title}>
            {title}
          </h2>
        </div>

        <div className="reading-panel__head-actions">
          <button
            type="button"
            className="reading-panel__head-btn"
            aria-label="定位原卡片"
            onClick={() => onLocateCard(node.id)}
          >
            定位
          </button>

          <div ref={menuWrapRef} className="reading-panel__menu-wrap">
            <button
              type="button"
              className="reading-panel__head-btn"
              aria-label="阅读侧栏更多操作"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              ···
            </button>

            {menuOpen ? (
              <div
                className="popover-menu reading-panel__menu"
                role="menu"
                aria-label="阅读卡片操作"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="popover-menu__item"
                  onClick={() => {
                    setMenuOpen(false);
                    onEnterEdit(node.id);
                  }}
                >
                  <span>编辑卡片</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="popover-menu__item"
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleRoot(node.id);
                  }}
                >
                  <span>{node.isRoot ? "取消根节点" : "设为根节点"}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="popover-menu__item"
                  onClick={() => void handleCopyMarkdown()}
                >
                  <span>{copied ? "已复制" : "复制 Markdown"}</span>
                </button>
                <hr className="popover-menu__sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="popover-menu__item"
                  onClick={() => {
                    setMenuOpen(false);
                    onDeleteNode(node.id);
                  }}
                >
                  <span>删除卡片</span>
                </button>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="reading-panel__head-btn reading-panel__close-btn"
            aria-label="关闭阅读侧栏"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      <div
        ref={bodyRef}
        className="reading-panel__body"
        data-reading-scroll-body="true"
        onScroll={handleBodyScroll}
      >
        <div key={node.id} className="reading-panel__content">
          <div className="reading-panel__meta">{metaLine}</div>

          {node.kind === "ai_branch" && thinking && thinking.trim().length > 0 ? (
            <div className="reading-panel__thinking">
              <button
                type="button"
                className="card__thinking-toggle"
                aria-expanded={thinkingExpanded}
                onClick={() => setThinkingExpanded((prev) => !prev)}
              >
                {thinkingExpanded ? "收起思考过程" : "展开思考过程"}
              </button>
              {thinkingExpanded ? <div className="card__thinking-body">{thinking}</div> : null}
            </div>
          ) : null}

          {node.kind === "ai_branch" ? (
            <div
              className="reading-panel__prose"
              data-card-body-id={node.id}
              data-reading-body="true"
            >
              <SafeMarkdown
                content={node.content}
                anchors={anchors}
                showCaret={isStreaming}
                onJumpToNode={onJumpToNode}
                onHighlightEdge={onHighlightEdge}
              />
            </div>
          ) : null}

          {node.kind === "note" ? (
            <div
              className="reading-panel__prose"
              data-card-body-id={node.id}
              data-reading-body="true"
            >
              {node.content.trim().length > 0 ? (
                <SafeMarkdown
                  content={node.content}
                  anchors={anchors}
                  onJumpToNode={onJumpToNode}
                  onHighlightEdge={onHighlightEdge}
                />
              ) : (
                <p className="reading-panel__empty">暂无正文内容</p>
              )}
            </div>
          ) : null}

          {node.kind === "table" ? (
            <div className="reading-panel__table-section">
              {node.table.caption && node.table.caption.trim().length > 0 ? (
                <p className="reading-panel__caption">{node.table.caption}</p>
              ) : null}
              <div className="reading-panel__table-wrap">
                <table className="md__table reading-panel__table">
                  <thead>
                    <tr>
                      {node.table.columns.map((col) => (
                        <th key={col.id} style={col.align ? { textAlign: col.align } : undefined}>
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {node.table.rows.map((row) => (
                      <tr key={row.id}>
                        {node.table.columns.map((col) => (
                          <td key={col.id} style={col.align ? { textAlign: col.align } : undefined}>
                            {readOwnCell(row.cells, col.id)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {node.kind === "timeline_task" ? (
            <div className="reading-panel__timeline-section">
              {node.timeline.description && node.timeline.description.trim().length > 0 ? (
                <p className="reading-panel__caption">{node.timeline.description}</p>
              ) : null}
              <div className="timeline__body reading-panel__timeline-body">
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
                    data-reading-task-id={item.id}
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
                        aria-label={`${item.title}（${TIMELINE_STATUS_LABELS[item.status]}）`}
                        className={`timeline__checkbox is-${item.status}`}
                        onChange={() => onToggleTaskStatus?.(node.id, item.id)}
                      />
                      <span className="timeline__task-label">{item.title}</span>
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
          ) : null}
        </div>
      </div>

      <div className="reading-panel__foot">
        <div className="reading-panel__composer">
          <input
            type="text"
            className="reading-panel__input"
            aria-label="追问输入框"
            data-reading-followup-input="true"
            placeholder={placeholder}
            disabled={followUpDisabled}
            value={followUpText}
            onChange={(e) => {
              followUpTextRef.current = e.target.value;
              setFollowUpText(e.target.value);
            }}
            onKeyDown={(e) => {
              if (followUpDisabled || e.repeat || isImeComposingEvent(e)) {
                return;
              }
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                handleSubmit();
              }
            }}
          />
          <button
            type="button"
            className="reading-panel__send-btn"
            aria-label="发送追问"
            disabled={followUpDisabled || followUpText.trim().length === 0}
            onClick={handleSubmit}
          >
            ⌘↵
          </button>
        </div>
      </div>
    </aside>
  );
});
