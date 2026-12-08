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

export interface AiBranchCardProps {
  readonly node: AiBranchNode;
  readonly childCount: number;
  readonly anchors: readonly AnchorLinkTarget[];
  readonly selected: boolean;
  readonly flashing: boolean;
  readonly dragging: boolean;
  readonly thinking?: string;
  readonly shortcutsDisabled?: boolean;
  readonly availableModels?: readonly AvailableModelOption[];
  readonly onSelect: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onJumpToNode: (nodeId: string) => void;
  readonly onHighlightEdge: (targetNodeId: string | null) => void;
  readonly onSpawnFollowUps: (parentNodeId: string, prompts: string[]) => void;
  readonly onAbortStream: (nodeId: string) => void;
  readonly onRetryStream?: (nodeId: string, profileId?: string, model?: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly onMenuOpenChange?: (nodeId: string, open: boolean) => void;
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
  thinking,
  shortcutsDisabled = false,
  availableModels,
  onSelect,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onJumpToNode,
  onHighlightEdge,
  onSpawnFollowUps,
  onAbortStream,
  onRetryStream,
  onDeleteNode,
  onMenuOpenChange,
  onRegisterElement,
}: AiBranchCardProps) {
  const [composerMode, setComposerMode] = useState<"closed" | "single" | "fork">("closed");
  const [draftText, setDraftText] = useState("");
  const [copied, setCopied] = useState(false);
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [modelSubmenuOpen, setModelSubmenuOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);

  const isStreaming = node.aiMeta.status === "streaming";
  const isQueued = node.aiMeta.status === "queued";
  const isActiveRun = isStreaming || isQueued;
  const isError = node.aiMeta.status === "error";
  const isTerminal =
    node.aiMeta.status === "completed" ||
    node.aiMeta.status === "aborted" ||
    node.aiMeta.status === "error";

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    setModelSubmenuOpen(false);
  }, []);

  useEffect(() => {
    onMenuOpenChange?.(node.id, menuOpen);
    return () => {
      onMenuOpenChange?.(node.id, false);
    };
  }, [menuOpen, node.id, onMenuOpenChange]);

  useEffect(() => {
    if (composerMode !== "closed") {
      composerInputRef.current?.focus();
    }
  }, [composerMode]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const handleOutsidePointerDown = (ev: globalThis.PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(ev.target as Node)) {
        closeMenu();
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (isImeComposingEvent(ev)) {
        return;
      }
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closeMenu();
      }
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [closeMenu, menuOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopy = useCallback(() => {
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
  }, [node.content, node.prompt]);

  // Card keyboard shortcuts when selected and not typing in an input (Spec §5.1)
  useEffect(() => {
    if (!selected || shortcutsDisabled) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;
      if (isEditing) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.toString().trim().length === 0) {
          e.preventDefault();
          handleCopy();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      const lower = e.key.toLowerCase();
      if (lower === "f") {
        e.preventDefault();
        closeMenu();
        setComposerMode("fork");
      } else if (lower === "r" && isTerminal && onRetryStream) {
        e.preventDefault();
        closeMenu();
        onRetryStream(node.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeMenu, handleCopy, isTerminal, node.id, onRetryStream, selected, shortcutsDisabled]);

  const setArticleRef = useCallback(
    (el: HTMLElement | null) => {
      onRegisterElement(node.id, el as HTMLDivElement | null);
    },
    [node.id, onRegisterElement],
  );

  const phaseDelay = staggeredPhaseDelaySec(node.id, 2.4);

  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${node.width}px`,
    ["--phase" as string]: `${phaseDelay.toFixed(3)}s`,
  };

  const paragraphs = splitParagraphsWithOffsets(node.id, node.content);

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

  const statusText = isQueued
    ? "排队中"
    : isStreaming
      ? "生成中"
      : isError
        ? "出错"
        : node.aiMeta.status === "aborted"
          ? "已停止"
          : node.aiMeta.timestampLabel;

  const hasModels = Boolean(availableModels && availableModels.length > 0);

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
        menuOpen ? "has-menu-open" : "",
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
          </span>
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

        {/* Strict v0.1.1 2-button footer: [追问 / 停止] + [···] */}
        <div
          ref={menuWrapRef}
          className={`card__foot ${menuOpen ? "is-open" : ""}`}
          data-card-footer={node.id}
        >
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
          ) : (
            <button
              type="button"
              className="card__action-btn"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                closeMenu();
                setComposerMode((prev) => (prev === "single" ? "closed" : "single"));
              }}
            >
              追问
            </button>
          )}
          <span className="card__foot-spacer" />
          <button
            type="button"
            className="card__action-btn card__more-btn"
            aria-label="卡片更多操作"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((prev) => {
                if (prev) setModelSubmenuOpen(false);
                return !prev;
              });
            }}
          >
            ···
          </button>

          {menuOpen ? (
            <div
              className="popover-menu card__menu"
              role="menu"
              aria-label="卡片操作菜单"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                role="menuitem"
                className="popover-menu__item"
                onClick={(e) => {
                  e.stopPropagation();
                  closeMenu();
                  setComposerMode("fork");
                }}
              >
                <span>分叉 ×N</span>
                <kbd>F</kbd>
              </button>

              <button
                type="button"
                role="menuitem"
                className="popover-menu__item"
                disabled={!isTerminal || !onRetryStream}
                onClick={(e) => {
                  e.stopPropagation();
                  closeMenu();
                  onRetryStream?.(node.id);
                }}
              >
                <span>重试</span>
                <kbd>R</kbd>
              </button>

              <button
                type="button"
                role="menuitem"
                className="popover-menu__item"
                aria-expanded={modelSubmenuOpen}
                disabled={!isTerminal || !onRetryStream || !hasModels}
                onClick={(e) => {
                  e.stopPropagation();
                  setModelSubmenuOpen((prev) => !prev);
                }}
              >
                <span>换模型</span>
                <kbd>›</kbd>
              </button>

              {modelSubmenuOpen && availableModels && availableModels.length > 0 ? (
                <div className="popover-menu__submenu" role="menu" aria-label="选择模型">
                  {availableModels.map((opt) => (
                    <button
                      key={opt.profileId}
                      type="button"
                      role="menuitem"
                      className="popover-menu__item popover-menu__subitem"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeMenu();
                        onRetryStream?.(node.id, opt.profileId, opt.model);
                      }}
                    >
                      <span>{opt.name}</span>
                      <kbd>{opt.model}</kbd>
                    </button>
                  ))}
                </div>
              ) : null}

              <button
                type="button"
                role="menuitem"
                className="popover-menu__item"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCopy();
                  closeMenu();
                }}
              >
                <span>{copied ? "已复制" : "复制全文"}</span>
                <kbd>⌘C</kbd>
              </button>

              {onDeleteNode ? (
                <>
                  <hr className="popover-menu__sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="popover-menu__item"
                    aria-label="删除卡片"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeMenu();
                      onDeleteNode(node.id);
                    }}
                  >
                    <span>删除</span>
                    <kbd>⌫</kbd>
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        {composerMode !== "closed" ? (
          <div className="card__composer" onPointerDown={(e) => e.stopPropagation()}>
            <textarea
              ref={composerInputRef}
              className="card__composer-input"
              value={draftText}
              onFocus={() => onFocusChange(node.id, true)}
              onBlur={() => onFocusChange(node.id, false)}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder={
                composerMode === "fork"
                  ? "每行输入一个并行问题，⌘/Ctrl + Enter 同时并发生成…"
                  : "输入追问问题，⌘/Ctrl + Enter 发送…"
              }
              onKeyDown={(e) => {
                if (isImeComposingEvent(e)) {
                  return;
                }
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
