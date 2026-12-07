import { type AiBranchNode, staggeredPhaseDelaySec } from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  memo,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

export interface AnchorLinkTarget {
  readonly targetNodeId: string;
  readonly quote: string;
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly anchorIndex: number;
}

export interface AvailableModelOption {
  readonly profileId: string;
  readonly name: string;
  readonly model: string;
}

export interface PendingEdgeLinkState {
  readonly sourceNodeId: string;
  readonly kind: "cross_link" | "branch";
}

export interface AiBranchCardProps {
  readonly node: AiBranchNode;
  readonly childCount: number;
  readonly anchors: readonly AnchorLinkTarget[];
  readonly selected: boolean;
  readonly flashing: boolean;
  readonly dragging: boolean;
  readonly isDemoMode?: boolean;
  readonly thinking?: string;
  readonly availableModels?: readonly AvailableModelOption[];
  readonly pendingEdgeLink?: PendingEdgeLinkState | null;
  readonly onSelect: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onJumpToNode: (nodeId: string) => void;
  readonly onHighlightEdge: (targetNodeId: string | null) => void;
  readonly onSpawnFollowUps: (parentNodeId: string, prompts: string[]) => void;
  readonly onAbortStream: (nodeId: string) => void;
  readonly onRetryStream?: (nodeId: string, profileId?: string, model?: string) => void;
  readonly onStartEdgeLink?: (sourceNodeId: string, kind: "cross_link" | "branch") => void;
  readonly onCompleteEdgeLink?: (targetNodeId: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

interface ParagraphSlice {
  readonly key: string;
  readonly text: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly isLast: boolean;
}

function splitParagraphsWithOffsets(nodeId: string, content: string): ParagraphSlice[] {
  if (content.length === 0) {
    return [{ key: `${nodeId}-offset-0`, text: "", startOffset: 0, endOffset: 0, isLast: true }];
  }
  const result: Array<{ text: string; startOffset: number; endOffset: number }> = [];
  const separatorRegex = /\n{2,}/g;
  let lastIndex = 0;
  let match = separatorRegex.exec(content);
  while (match !== null) {
    result.push({
      text: content.slice(lastIndex, match.index),
      startOffset: lastIndex,
      endOffset: match.index,
    });
    lastIndex = match.index + match[0].length;
    match = separatorRegex.exec(content);
  }
  result.push({
    text: content.slice(lastIndex),
    startOffset: lastIndex,
    endOffset: content.length,
  });

  return result.map((part, idx) => ({
    key: `${nodeId}-offset-${part.startOffset}`,
    text: part.text,
    startOffset: part.startOffset,
    endOffset: part.endOffset,
    isLast: idx === result.length - 1,
  }));
}

function renderParagraphWithAnchors(
  para: ParagraphSlice,
  anchors: readonly AnchorLinkTarget[],
  exactMatchedIds: ReadonlySet<string>,
  fallbackMatchedIds: Set<string>,
  onJumpToNode: (nodeId: string) => void,
  onHighlightEdge: (targetNodeId: string | null) => void,
): ReactNode {
  const { text, startOffset: paraStart, endOffset: paraEnd } = para;
  if (anchors.length === 0 || text.length === 0) {
    return text;
  }

  interface MatchSpan {
    start: number;
    end: number;
    anchor: AnchorLinkTarget;
  }

  const matches: MatchSpan[] = [];
  for (const anchor of anchors) {
    if (
      anchor.startOffset !== undefined &&
      anchor.endOffset !== undefined &&
      anchor.startOffset >= paraStart &&
      anchor.endOffset <= paraEnd
    ) {
      const localStart = anchor.startOffset - paraStart;
      const localEnd = anchor.endOffset - paraStart;
      if (text.slice(localStart, localEnd) === anchor.quote) {
        matches.push({ start: localStart, end: localEnd, anchor });
        continue;
      }
    }

    // Fallback to first matching occurrence only if this anchor has no exact-span match anywhere.
    if (!exactMatchedIds.has(anchor.targetNodeId) && !fallbackMatchedIds.has(anchor.targetNodeId)) {
      const idx = text.indexOf(anchor.quote);
      if (idx >= 0) {
        matches.push({ start: idx, end: idx + anchor.quote.length, anchor });
        fallbackMatchedIds.add(anchor.targetNodeId);
      }
    }
  }

  if (matches.length === 0) {
    return text;
  }

  matches.sort((a, b) => a.start - b.start);
  const segments: ReactNode[] = [];
  let cursor = 0;

  for (const match of matches) {
    if (match.start < cursor) {
      continue;
    }
    if (match.start > cursor) {
      segments.push(text.slice(cursor, match.start));
    }
    segments.push(
      <button
        key={`${match.anchor.targetNodeId}-${match.start}`}
        type="button"
        className="card__anchor"
        data-anchor-to={match.anchor.targetNodeId}
        onMouseEnter={() => onHighlightEdge(match.anchor.targetNodeId)}
        onMouseLeave={() => onHighlightEdge(null)}
        onClick={(e) => {
          e.stopPropagation();
          onJumpToNode(match.anchor.targetNodeId);
        }}
      >
        {match.anchor.quote}
        <sup>{match.anchor.anchorIndex}</sup>
      </button>,
    );
    cursor = match.end;
  }

  if (cursor < text.length) {
    segments.push(text.slice(cursor));
  }
  return segments;
}

export const AiBranchCard = memo(function AiBranchCard({
  node,
  childCount,
  anchors,
  selected,
  flashing,
  dragging,
  isDemoMode = false,
  thinking,
  availableModels,
  pendingEdgeLink,
  onSelect,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onJumpToNode,
  onHighlightEdge,
  onSpawnFollowUps,
  onAbortStream,
  onRetryStream,
  onStartEdgeLink,
  onCompleteEdgeLink,
  onDeleteNode,
  onRegisterElement,
}: AiBranchCardProps) {
  const [composerMode, setComposerMode] = useState<"closed" | "single" | "fork">("closed");
  const [draftText, setDraftText] = useState("");
  const [copied, setCopied] = useState(false);
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const setArticleRef = useCallback(
    (el: HTMLElement | null) => {
      onRegisterElement(node.id, el as HTMLDivElement | null);
    },
    [node.id, onRegisterElement],
  );

  const isStreaming = node.aiMeta.status === "streaming";
  const isQueued = node.aiMeta.status === "queued";
  const isActiveRun = isStreaming || isQueued;
  const isError = node.aiMeta.status === "error";
  const isTerminal =
    node.aiMeta.status === "completed" ||
    node.aiMeta.status === "aborted" ||
    node.aiMeta.status === "error";
  const showDemoBadge = isDemoMode || node.aiMeta.providerId === "mock-local";
  const phaseDelay = staggeredPhaseDelaySec(node.id, 2.4);

  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${node.width}px`,
    ["--phase" as string]: `${phaseDelay.toFixed(3)}s`,
  };

  const paragraphs = splitParagraphsWithOffsets(node.id, node.content);

  // Pre-compute which anchors match their exact character offset span in any paragraph.
  const exactMatchedIds = new Set<string>();
  for (const anchor of anchors) {
    if (anchor.startOffset !== undefined && anchor.endOffset !== undefined) {
      for (const para of paragraphs) {
        if (anchor.startOffset >= para.startOffset && anchor.endOffset <= para.endOffset) {
          const localStart = anchor.startOffset - para.startOffset;
          const localEnd = anchor.endOffset - para.startOffset;
          if (para.text.slice(localStart, localEnd) === anchor.quote) {
            exactMatchedIds.add(anchor.targetNodeId);
            break;
          }
        }
      }
    }
  }
  const fallbackMatchedIds = new Set<string>();

  const handleSubmitComposer = () => {
    const lines = draftText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      return;
    }
    const prompts = composerMode === "single" ? [lines.join(" ")] : lines;
    onSpawnFollowUps(node.id, prompts);
    setDraftText("");
    setComposerMode("closed");
    onFocusChange(node.id, false);
  };

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(`${node.prompt}\n\n${node.content}`);
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1200);
  };

  const statusText = isQueued
    ? "排队中"
    : isStreaming
      ? "生成中"
      : isError
        ? "出错"
        : node.aiMeta.status === "aborted"
          ? "已停止"
          : node.aiMeta.timestampLabel;

  const canCompleteLinkHere =
    pendingEdgeLink !== null &&
    pendingEdgeLink !== undefined &&
    pendingEdgeLink.sourceNodeId !== node.id;

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind="ai_branch"
      data-ai-status={node.aiMeta.status}
      className={[
        "card",
        "card--ai",
        isActiveRun ? "is-streaming" : "",
        isError ? "is-error" : "",
        selected ? "is-selected" : "",
        flashing ? "is-flashing" : "",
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
        <div className="card__meta" onPointerDown={(e) => onDragStart(node.id, e)} title="拖动卡片">
          <span className="card__meta-left">
            <span className="card__dot" aria-hidden="true" />
            <span>
              {node.aiMeta.model} · {statusText}
            </span>
            {showDemoBadge ? <span className="card__demo-badge">Demo</span> : null}
          </span>
          {isActiveRun ? (
            <button
              type="button"
              className="card__action-btn"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onAbortStream(node.id);
              }}
            >
              停止
            </button>
          ) : canCompleteLinkHere && onCompleteEdgeLink ? (
            <button
              type="button"
              className="card__link-target-btn"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onCompleteEdgeLink(node.id);
              }}
            >
              {pendingEdgeLink.kind === "branch" ? "作为汇聚目标" : "连接到此"}
            </button>
          ) : null}
        </div>

        {node.sourceSelection ? (
          <button
            type="button"
            className="card__source-quote"
            onClick={(e) => {
              e.stopPropagation();
              if (node.sourceSelection) {
                onJumpToNode(node.sourceSelection.sourceNodeId);
              }
            }}
          >
            ↳ “{node.sourceSelection.quote}”
          </button>
        ) : null}

        <div className="card__question">{node.prompt}</div>

        {thinking && thinking.trim().length > 0 ? (
          <div className="card__thinking" onPointerDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="card__thinking-toggle"
              aria-expanded={thinkingExpanded}
              onClick={(e) => {
                e.stopPropagation();
                setThinkingExpanded((prev) => !prev);
              }}
            >
              {thinkingExpanded ? "收起思考过程" : "展开思考过程"}
            </button>
            {thinkingExpanded ? <div className="card__thinking-body">{thinking}</div> : null}
          </div>
        ) : null}

        <div className="card__body" data-card-body-id={node.id}>
          {paragraphs.map((para) => (
            <p key={para.key}>
              {renderParagraphWithAnchors(
                para,
                anchors,
                exactMatchedIds,
                fallbackMatchedIds,
                onJumpToNode,
                onHighlightEdge,
              )}
              {para.isLast && isActiveRun ? (
                <span className="card__caret" aria-hidden="true" />
              ) : null}
            </p>
          ))}
        </div>

        {isError ? (
          <div className="card__error-line" role="status">
            <span>生成中断：{node.aiMeta.error ?? "请求失败"}</span>
            {onRetryStream ? (
              <button
                type="button"
                className="card__action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onRetryStream(node.id);
                }}
              >
                重试
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="card__foot">
          <button
            type="button"
            className="card__action-btn"
            onClick={(e) => {
              e.stopPropagation();
              setComposerMode((prev) => (prev === "single" ? "closed" : "single"));
            }}
          >
            追问
          </button>
          <button
            type="button"
            className="card__action-btn"
            onClick={(e) => {
              e.stopPropagation();
              setComposerMode((prev) => (prev === "fork" ? "closed" : "fork"));
            }}
          >
            分叉 ×N
          </button>
          {isTerminal && onRetryStream ? (
            <button
              type="button"
              className="card__action-btn"
              onClick={(e) => {
                e.stopPropagation();
                onRetryStream(node.id);
              }}
            >
              重试
            </button>
          ) : null}
          {isTerminal && onRetryStream && availableModels && availableModels.length > 0 ? (
            <select
              className="card__model-switch"
              aria-label="切换模型重新生成"
              value=""
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const selectedId = e.target.value;
                if (!selectedId) return;
                const found = availableModels.find((m) => m.profileId === selectedId);
                if (found) {
                  onRetryStream(node.id, found.profileId, found.model);
                }
              }}
            >
              <option value="">换模型…</option>
              {availableModels.map((opt) => (
                <option key={opt.profileId} value={opt.profileId}>
                  {opt.name} ({opt.model})
                </option>
              ))}
            </select>
          ) : null}
          {onStartEdgeLink ? (
            <>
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
              <button
                type="button"
                className="card__action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onStartEdgeLink(node.id, "branch");
                }}
              >
                汇聚
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="card__action-btn"
            onClick={(e) => {
              e.stopPropagation();
              handleCopy();
            }}
          >
            {copied ? "已复制" : "复制"}
          </button>
          {onDeleteNode ? (
            <button
              type="button"
              className="card__action-btn"
              aria-label="删除卡片"
              onClick={(e) => {
                e.stopPropagation();
                onDeleteNode(node.id);
              }}
            >
              删除
            </button>
          ) : null}
        </div>

        {composerMode !== "closed" ? (
          <div className="card__composer" onPointerDown={(e) => e.stopPropagation()}>
            <textarea
              className="card__composer-input"
              value={draftText}
              onFocus={() => onFocusChange(node.id, true)}
              onBlur={() => onFocusChange(node.id, false)}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder={
                composerMode === "fork"
                  ? "每行输入一个并行问题，⌘/Ctrl + Enter 同时并发生成…"
                  : "输入追问问题…"
              }
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSubmitComposer();
                } else if (e.key === "Escape") {
                  e.stopPropagation();
                  setComposerMode("closed");
                  onFocusChange(node.id, false);
                  e.currentTarget.blur();
                }
              }}
            />
            <div className="card__composer-actions">
              <span>{composerMode === "fork" ? "每行一条并行分支" : "单条追问"}</span>
              <div>
                <button
                  type="button"
                  className="card__action-btn"
                  onClick={() => {
                    setComposerMode("closed");
                    onFocusChange(node.id, false);
                  }}
                >
                  取消
                </button>
                <button type="button" className="card__action-btn" onClick={handleSubmitComposer}>
                  {composerMode === "fork" ? "并发发出" : "发送"}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="card__mid" aria-hidden="true">
        <div className="card__mid-title">{node.prompt}</div>
        <div className="card__mid-summary">
          {node.summary}
          {childCount > 0 ? ` · ${childCount} 分支` : ""}
        </div>
        <div className="card__skeleton">
          <i className="card__skeleton-line" style={{ width: "92%" }} />
          <i className="card__skeleton-line" style={{ width: "78%" }} />
          <i className="card__skeleton-line" style={{ width: "86%" }} />
          <i className="card__skeleton-line" style={{ width: "60%" }} />
        </div>
      </div>
    </article>
  );
});
