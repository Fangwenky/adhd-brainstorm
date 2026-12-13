import {
  AI_META_BOUNDS,
  type AiBranchNode,
  extractFallbackKeyPoints,
  staggeredPhaseDelaySec,
} from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  memo,
  type PointerEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isNonDraggableControlTarget } from "../canvas/interactionStateMachine.js";
import { CardQuickDeleteButton } from "./CardQuickDeleteButton.js";
import { SafeMarkdown } from "./SafeMarkdown.js";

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
  readonly editing?: boolean;
  readonly flashing: boolean;
  readonly pulsing?: boolean;
  readonly dragging: boolean;
  readonly thinking?: string;
  readonly shortcutsDisabled?: boolean;
  readonly availableModels?: readonly AvailableModelOption[];
  readonly onSelect: (nodeId: string) => void;
  readonly onEnterEdit?: (nodeId: string, event?: ReactMouseEvent<HTMLElement>) => void;
  readonly onExitEdit?: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onJumpToNode: (nodeId: string) => void;
  readonly onHighlightEdge: (targetNodeId: string | null) => void;
  readonly onSpawnFollowUps: (parentNodeId: string, prompts: string[]) => void;
  readonly onAbortStream: (nodeId: string) => void;
  readonly onRetryStream?: (nodeId: string, profileId?: string, model?: string) => void;
  readonly onToggleCollapsed?: (nodeId: string, collapsed: boolean) => void;
  readonly onUpdateKeyPoints?: (nodeId: string, keyPoints: string[]) => void;
  readonly onUpdateDraftPrompt?: (nodeId: string, prompt: string) => void;
  readonly onSubmitDraftPrompt?: (nodeId: string, prompt: string) => void;
  readonly onResendPrompt?: (nodeId: string, prompt: string) => void;
  readonly onForkEditedPrompt?: (nodeId: string, prompt: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly quickDeleteHidden?: boolean;
  readonly menuCloseSeq?: number;
  readonly onMenuOpenChange?: (nodeId: string, open: boolean) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

function sliceUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  if (text.length <= maxChars) {
    return text;
  }
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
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

export const AiBranchCard = memo(function AiBranchCard({
  node,
  childCount,
  anchors,
  selected,
  editing = false,
  flashing,
  pulsing = false,
  dragging,
  thinking,
  shortcutsDisabled = false,
  availableModels,
  onSelect,
  onEnterEdit,
  onExitEdit,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onJumpToNode,
  onHighlightEdge,
  onSpawnFollowUps,
  onAbortStream,
  onRetryStream,
  onToggleCollapsed,
  onUpdateKeyPoints,
  onUpdateDraftPrompt,
  onSubmitDraftPrompt,
  onResendPrompt,
  onForkEditedPrompt,
  onDeleteNode,
  quickDeleteHidden = false,
  menuCloseSeq = 0,
  onMenuOpenChange,
  onRegisterElement,
}: AiBranchCardProps) {
  const [composerMode, setComposerMode] = useState<"closed" | "single" | "fork">("closed");
  const [draftText, setDraftText] = useState("");
  const [draftPrompt, setDraftPrompt] = useState(node.prompt);
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [editedPrompt, setEditedPrompt] = useState(node.prompt);
  const [editingKeyPoints, setEditingKeyPoints] = useState(false);
  const [keyPointsDraft, setKeyPointsDraft] = useState("");
  const [localCollapsed, setLocalCollapsed] = useState(node.collapsed);
  const [copied, setCopied] = useState(false);
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [modelSubmenuOpen, setModelSubmenuOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const draftPromptInputRef = useRef<HTMLTextAreaElement | null>(null);
  const promptEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const keyPointsEditorRef = useRef<HTMLTextAreaElement | null>(null);

  const isDraft = node.aiMeta.status === "draft";
  const isStreaming = node.aiMeta.status === "streaming";
  const isQueued = node.aiMeta.status === "queued";
  const isActiveRun = isStreaming || isQueued;
  const isError = node.aiMeta.status === "error";
  const isTerminal =
    node.aiMeta.status === "completed" ||
    node.aiMeta.status === "aborted" ||
    node.aiMeta.status === "error";
  const isCollapsed = onToggleCollapsed ? node.collapsed : localCollapsed;
  const hasCacheHit = (node.aiMeta.usage?.cacheReadInputTokens ?? 0) > 0;
  const canEditPrompt = editing && !isDraft && Boolean(onResendPrompt || onForkEditedPrompt);

  const prevEditingRef = useRef(editing);
  useEffect(() => {
    if (prevEditingRef.current && !editing) {
      setEditingPrompt(false);
      setEditingKeyPoints(false);
    }
    prevEditingRef.current = editing;
  }, [editing]);

  const prevCollapsedRef = useRef(node.collapsed);
  useEffect(() => {
    if (node.collapsed !== prevCollapsedRef.current) {
      prevCollapsedRef.current = node.collapsed;
      setLocalCollapsed(node.collapsed);
    }
  }, [node.collapsed]);

  const prevDraftPromptRef = useRef(node.prompt);
  useEffect(() => {
    if (isDraft && node.prompt !== prevDraftPromptRef.current) {
      prevDraftPromptRef.current = node.prompt;
      setDraftPrompt(node.prompt);
    } else if (!isDraft) {
      prevDraftPromptRef.current = node.prompt;
    }
  }, [isDraft, node.prompt]);

  useEffect(() => {
    if (editing && isDraft) {
      draftPromptInputRef.current?.focus();
    }
  }, [editing, isDraft]);

  useEffect(() => {
    if (editingPrompt) {
      promptEditorRef.current?.focus();
    }
  }, [editingPrompt]);

  useEffect(() => {
    if (editingKeyPoints) {
      keyPointsEditorRef.current?.focus();
    }
  }, [editingKeyPoints]);

  useEffect(() => {
    if (isActiveRun) {
      setEditingKeyPoints(false);
    }
  }, [isActiveRun]);

  const effectiveKeyPoints = useMemo(() => {
    if (node.aiMeta.keyPoints && node.aiMeta.keyPoints.length > 0) {
      return node.aiMeta.keyPoints;
    }
    // While expanded in fallback_raw streaming mode, avoid recomputing fallback points every delta tick.
    if (!isCollapsed && isActiveRun) {
      return [];
    }
    if (node.content.trim().length > 0) {
      return extractFallbackKeyPoints(node.content, 4);
    }
    return [];
  }, [isActiveRun, isCollapsed, node.aiMeta.keyPoints, node.content]);

  const keyedKeyPoints = useMemo(() => {
    const counts = new Map<string, number>();
    return effectiveKeyPoints.map((text) => {
      const seen = counts.get(text) ?? 0;
      counts.set(text, seen + 1);
      return { key: `${node.id}-kp-${text}-${seen}`, text };
    });
  }, [effectiveKeyPoints, node.id]);

  const answerCharCount = node.content.trim().length;

  const setCollapsedState = useCallback(
    (next: boolean) => {
      if (next === false) {
        setEditingKeyPoints(false);
      }
      if (onToggleCollapsed) {
        onToggleCollapsed(node.id, next);
      } else {
        setLocalCollapsed(next);
      }
    },
    [node.id, onToggleCollapsed],
  );

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    setModelSubmenuOpen(false);
  }, []);

  useEffect(() => {
    if (menuCloseSeq > 0) {
      closeMenu();
    }
  }, [closeMenu, menuCloseSeq]);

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
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(`${node.prompt}\n\n${node.content}`);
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
      if (mountedRef.current) {
        setCopied(false);
      }
    }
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
          void handleCopy();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      const lower = e.key.toLowerCase();
      if (lower === "f" && !isDraft) {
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
  }, [
    closeMenu,
    handleCopy,
    isDraft,
    isTerminal,
    node.id,
    onRetryStream,
    selected,
    shortcutsDisabled,
  ]);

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

  const handleSubmitDraft = useCallback(() => {
    const trimmed = draftPrompt.trim();
    if (trimmed.length === 0 || !onSubmitDraftPrompt) {
      return;
    }
    onSubmitDraftPrompt(node.id, trimmed);
    onFocusChange(node.id, false);
  }, [draftPrompt, node.id, onFocusChange, onSubmitDraftPrompt]);

  const startPromptEdit = useCallback(() => {
    if (!canEditPrompt) {
      return;
    }
    setEditedPrompt(node.prompt);
    setEditingPrompt(true);
    onFocusChange(node.id, true);
  }, [canEditPrompt, node.id, node.prompt, onFocusChange]);

  const cancelPromptEdit = useCallback(() => {
    setEditingPrompt(false);
    setEditedPrompt(node.prompt);
    onFocusChange(node.id, false);
  }, [node.id, node.prompt, onFocusChange]);

  const submitInPlaceResend = useCallback(() => {
    const trimmed = editedPrompt.trim();
    if (trimmed.length === 0 || !onResendPrompt) {
      return;
    }
    setEditingPrompt(false);
    setEditingKeyPoints(false);
    onFocusChange(node.id, false);
    onResendPrompt(node.id, trimmed);
  }, [editedPrompt, node.id, onFocusChange, onResendPrompt]);

  const submitForkEdited = useCallback(() => {
    const trimmed = editedPrompt.trim();
    if (trimmed.length === 0 || !onForkEditedPrompt) {
      return;
    }
    setEditingPrompt(false);
    onFocusChange(node.id, false);
    onForkEditedPrompt(node.id, trimmed);
  }, [editedPrompt, node.id, onFocusChange, onForkEditedPrompt]);

  const startKeyPointsEdit = useCallback(() => {
    setKeyPointsDraft(effectiveKeyPoints.join("\n"));
    setEditingKeyPoints(true);
    onFocusChange(node.id, true);
  }, [effectiveKeyPoints, node.id, onFocusChange]);

  const cancelKeyPointsEdit = useCallback(() => {
    setEditingKeyPoints(false);
    onFocusChange(node.id, false);
  }, [node.id, onFocusChange]);

  const saveKeyPointsEdit = useCallback(() => {
    if (!onUpdateKeyPoints) {
      setEditingKeyPoints(false);
      onFocusChange(node.id, false);
      return;
    }
    const nextPoints = keyPointsDraft
      .split("\n")
      .map((line) => line.replace(/^[-*+•]\s*/, "").trim())
      .filter((line) => line.length > 0)
      .slice(0, AI_META_BOUNDS.maxKeyPoints)
      .map((line) => sliceUtf16Safe(line, AI_META_BOUNDS.maxKeyPointChars));
    onUpdateKeyPoints(node.id, nextPoints);
    setEditingKeyPoints(false);
    onFocusChange(node.id, false);
  }, [keyPointsDraft, node.id, onFocusChange, onUpdateKeyPoints]);

  const statusText = isDraft
    ? node.aiMeta.timestampLabel || "草稿"
    : isQueued
      ? "排队中"
      : isStreaming
        ? "生成中"
        : isError
          ? "出错"
          : node.aiMeta.status === "aborted"
            ? "已停止"
            : node.aiMeta.timestampLabel;

  const hasModels = Boolean(availableModels && availableModels.length > 0);
  const showStreamingPointsInExpanded =
    !isDraft &&
    !isCollapsed &&
    isActiveRun &&
    answerCharCount === 0 &&
    effectiveKeyPoints.length > 0;

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind="ai_branch"
      data-ai-status={node.aiMeta.status}
      data-ai-collapsed={isCollapsed ? "true" : "false"}
      data-editing={editing ? "true" : "false"}
      className={[
        "card",
        "card--ai",
        isDraft ? "is-draft" : "",
        isActiveRun ? "is-streaming" : "",
        isError ? "is-error" : "",
        selected ? "is-selected" : "",
        editing ? "is-editing" : "",
        flashing ? "is-flashing" : "",
        pulsing ? "is-pulsing" : "",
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
        if (!editing && !isNonDraggableControlTarget(e.target as Element | null, false)) {
          onDragStart(node.id, e);
        }
      }}
      onDoubleClick={(e) => {
        if (!isNonDraggableControlTarget(e.target as Element | null, editing)) {
          e.stopPropagation();
          onEnterEdit?.(node.id, e);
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
      <div className="card__full">
        <div
          className="card__meta"
          data-card-drag-handle="true"
          onPointerDown={(e) => onDragStart(node.id, e)}
          title="拖动卡片"
        >
          <span className="card__meta-left">
            <span className="card__dot" aria-hidden="true" />
            <span>
              {node.aiMeta.model} · {statusText}
              {hasCacheHit ? " · 已缓存" : ""}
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

        {isDraft ? (
          <div className="card__title-row">
            {node.isRoot ? (
              <span
                className="card__root-badge"
                data-root-badge="true"
                role="img"
                aria-label="根节点"
              />
            ) : null}
            <div className="card__draft-wrap" onPointerDown={(e) => e.stopPropagation()}>
              <textarea
                ref={draftPromptInputRef}
                className="card__draft-input"
                data-draft-prompt-input={node.id}
                aria-label="输入 AI 问题"
                value={draftPrompt}
                placeholder="输入问题，⌘↵ 发送"
                onFocus={() => onFocusChange(node.id, true)}
                onBlur={() => onFocusChange(node.id, false)}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setDraftPrompt(nextVal);
                  onUpdateDraftPrompt?.(node.id, nextVal);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) {
                    return;
                  }
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    handleSubmitDraft();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    onFocusChange(node.id, false);
                    e.currentTarget.blur();
                    onExitEdit?.(node.id);
                  }
                }}
              />
            </div>
          </div>
        ) : editingPrompt ? (
          <div className="card__prompt-editor" onPointerDown={(e) => e.stopPropagation()}>
            <textarea
              ref={promptEditorRef}
              className="card__prompt-input"
              data-prompt-editor={node.id}
              aria-label="编辑问题"
              value={editedPrompt}
              onFocus={() => onFocusChange(node.id, true)}
              onBlur={() => onFocusChange(node.id, false)}
              onChange={(e) => setEditedPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingEvent(e)) {
                  return;
                }
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  submitInPlaceResend();
                } else if (e.key === "Escape") {
                  e.stopPropagation();
                  cancelPromptEdit();
                  e.currentTarget.blur();
                }
              }}
            />
            <div className="card__prompt-actions">
              <button
                type="button"
                className="card__action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  cancelPromptEdit();
                }}
              >
                取消
              </button>
              {onForkEditedPrompt ? (
                <button
                  type="button"
                  className="card__action-btn"
                  disabled={editedPrompt.trim().length === 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    submitForkEdited();
                  }}
                >
                  分叉新答
                </button>
              ) : null}
              {onResendPrompt ? (
                <button
                  type="button"
                  className="card__action-btn card__action-btn--primary"
                  disabled={editedPrompt.trim().length === 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    submitInPlaceResend();
                  }}
                >
                  原地重发
                </button>
              ) : null}
            </div>
          </div>
        ) : canEditPrompt ? (
          <div className="card__title-row">
            {node.isRoot ? (
              <span
                className="card__root-badge"
                data-root-badge="true"
                role="img"
                aria-label="根节点"
              />
            ) : null}
            <button
              type="button"
              className="card__question card__question--editable"
              title="点击编辑问题"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                startPromptEdit();
              }}
            >
              {node.prompt}
            </button>
          </div>
        ) : (
          <div className="card__title-row">
            {node.isRoot ? (
              <span
                className="card__root-badge"
                data-root-badge="true"
                role="img"
                aria-label="根节点"
              />
            ) : null}
            <div className="card__question">{node.prompt}</div>
          </div>
        )}

        {!isDraft && thinking && thinking.trim().length > 0 ? (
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

        {!isDraft && isCollapsed ? (
          <div className="card__keypoints" data-card-keypoints={node.id}>
            {editingKeyPoints ? (
              <div className="card__keypoints-edit-wrap" onPointerDown={(e) => e.stopPropagation()}>
                <textarea
                  ref={keyPointsEditorRef}
                  className="card__keypoints-editor"
                  aria-label="编辑要点"
                  value={keyPointsDraft}
                  onFocus={() => onFocusChange(node.id, true)}
                  onBlur={() => onFocusChange(node.id, false)}
                  onChange={(e) => setKeyPointsDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e)) {
                      return;
                    }
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      saveKeyPointsEdit();
                    } else if (e.key === "Escape") {
                      e.stopPropagation();
                      cancelKeyPointsEdit();
                      e.currentTarget.blur();
                    }
                  }}
                />
                <div className="card__prompt-actions">
                  <button
                    type="button"
                    className="card__action-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      cancelKeyPointsEdit();
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="card__action-btn card__action-btn--primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      saveKeyPointsEdit();
                    }}
                  >
                    保存要点
                  </button>
                </div>
              </div>
            ) : (
              <>
                {keyedKeyPoints.length > 0 ? (
                  <ul className="card__keypoints-list">
                    {keyedKeyPoints.map((item, idx) => (
                      <li key={item.key}>
                        <span>{item.text}</span>
                        {isActiveRun &&
                        answerCharCount === 0 &&
                        idx === keyedKeyPoints.length - 1 ? (
                          <span className="card__caret" aria-hidden="true" />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : isActiveRun ? (
                  <div className="card__keypoints-streaming">
                    <span className="card__caret" aria-hidden="true" />
                  </div>
                ) : null}

                {!isActiveRun && onUpdateKeyPoints ? (
                  <button
                    type="button"
                    className="card__keypoints-edit-btn"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      startKeyPointsEdit();
                    }}
                  >
                    编辑要点
                  </button>
                ) : null}
              </>
            )}

            <button
              type="button"
              className="card__expand-toggle"
              disabled={isActiveRun}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setCollapsedState(false);
              }}
            >
              {isActiveRun
                ? "完整回答生成中…"
                : `展开完整回答 · ${answerCharCount.toLocaleString("en-US")} 字`}
            </button>
          </div>
        ) : !isDraft ? (
          <>
            {showStreamingPointsInExpanded ? (
              <div className="card__keypoints" data-card-keypoints={node.id}>
                <ul className="card__keypoints-list">
                  {keyedKeyPoints.map((item, idx) => (
                    <li key={`live-${item.key}`}>
                      <span>{item.text}</span>
                      {idx === keyedKeyPoints.length - 1 ? (
                        <span className="card__caret" aria-hidden="true" />
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="card__body" data-card-body-id={node.id}>
              <SafeMarkdown
                content={node.content}
                anchors={anchors}
                showCaret={isActiveRun && !showStreamingPointsInExpanded}
                onJumpToNode={onJumpToNode}
                onHighlightEdge={onHighlightEdge}
              />
            </div>
            {!isActiveRun && (effectiveKeyPoints.length > 0 || answerCharCount > 0) ? (
              <button
                type="button"
                className="card__expand-toggle"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setCollapsedState(true);
                }}
              >
                收起为要点
              </button>
            ) : null}
          </>
        ) : null}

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

        {/* Strict 2-button footer: [发送 ⌘↵ / 追问 / 停止] + [···] */}
        <div
          ref={menuWrapRef}
          className={`card__foot ${menuOpen ? "is-open" : ""}`}
          data-card-footer={node.id}
        >
          {isDraft ? (
            <button
              type="button"
              className="card__action-btn card__action-btn--primary"
              disabled={draftPrompt.trim().length === 0 || !onSubmitDraftPrompt}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleSubmitDraft();
              }}
            >
              发送 ⌘↵
            </button>
          ) : isActiveRun ? (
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
                disabled={isDraft}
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
                  void handleCopy();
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
        <div className="card__mid-title">{node.prompt || "新建 AI 问答"}</div>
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
