import {
  type AiBranchNode,
  buildRenderableNodeMarkdownWithOffset,
  composeMarkdownDoc,
  extractFallbackKeyPoints,
  hasAiAnswer,
  type NoteNode,
  parseMarkdownDoc,
  staggeredPhaseDelaySec,
} from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  memo,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isNonDraggableControlTarget } from "../canvas/interactionStateMachine.js";
import type { AnchorLinkTarget } from "./AiBranchCard.js";
import { CardQuickDeleteButton } from "./CardQuickDeleteButton.js";
import { SafeMarkdown } from "./SafeMarkdown.js";
import {
  type Cm6AnchorSpan,
  UnifiedMarkdownEditor,
  type UnifiedMarkdownEditorHandle,
} from "./UnifiedMarkdownEditor.js";

export type NoteLikeNode = NoteNode | AiBranchNode;

const MAX_CANVAS_KEY_POINTS = 3;
const NOTE_BODY_HINT_THRESHOLD = 120;

export function isBrainstormGeneratedNote(node: NoteLikeNode): boolean {
  if (!hasAiAnswer(node)) {
    return false;
  }
  if ((node.prompt?.trim().length ?? 0) > 0) {
    return false;
  }
  return node.aiMeta?.status !== "streaming" && node.aiMeta?.status !== "queued";
}

export function getAskAiShortcutLabel(): string {
  if (typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "")) {
    return "⌘J";
  }
  return "Ctrl+J";
}

function getCardDisplayTitle(node: NoteLikeNode, nodeHasAi: boolean): string {
  const cleanTitle = node.title.trim();
  if (cleanTitle.length > 0) {
    return cleanTitle;
  }
  if (nodeHasAi && node.prompt) {
    const firstLine = parseMarkdownDoc(node.prompt).title.trim();
    if (firstLine.length > 0) {
      return firstLine;
    }
  }
  return "";
}

export interface NoteCardProps {
  readonly node: NoteLikeNode;
  readonly anchors?: readonly AnchorLinkTarget[];
  readonly selected: boolean;
  readonly editing?: boolean;
  readonly panelOpen?: boolean;
  readonly flashing?: boolean;
  readonly pulsing?: boolean;
  readonly growing?: boolean;
  readonly previewOutline?: boolean;
  readonly isBrainstormGenerated?: boolean;
  readonly dragging: boolean;
  readonly emptyHintSeq?: number;
  readonly demoHintVisible?: boolean;
  readonly onSelect: (nodeId: string) => void;
  readonly onClickCard?: (nodeId: string) => void;
  readonly onEnterEdit?: (nodeId: string) => void;
  readonly onExitEdit?: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onJumpToNode?: (nodeId: string) => void;
  readonly onHighlightEdge?: (targetNodeId: string | null) => void;
  readonly onUpdateNote: (
    nodeId: string,
    patch: { title?: string; content?: string },
    mappedAnchors?: readonly Cm6AnchorSpan[],
    options?: { readonly skipOutbox?: boolean },
  ) => void;
  readonly onUpdateUserPrompt?: (
    nodeId: string,
    promptDoc: string,
    options?: { readonly skipOutbox?: boolean },
  ) => void;
  readonly onAskAi?: (nodeId: string, overrideDoc?: string) => void;
  readonly onAbortStream?: (nodeId: string) => void;
  readonly onRetryStream?: (nodeId: string) => void;
  readonly onOpenModelSettings?: () => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly quickDeleteHidden?: boolean;
  readonly onRegisterEditorFlush?: (nodeId: string, flush: (() => void) | null) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

export const NoteCard = memo(function NoteCard({
  node,
  anchors = [],
  selected,
  editing = false,
  panelOpen = false,
  flashing = false,
  pulsing = false,
  growing = false,
  previewOutline = false,
  isBrainstormGenerated,
  dragging,
  emptyHintSeq = 0,
  demoHintVisible = false,
  onSelect,
  onClickCard,
  onEnterEdit,
  onExitEdit,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onJumpToNode,
  onHighlightEdge,
  onUpdateNote,
  onUpdateUserPrompt,
  onAskAi,
  onAbortStream,
  onRetryStream,
  onOpenModelSettings,
  onDeleteNode,
  quickDeleteHidden = false,
  onRegisterEditorFlush,
  onRegisterElement,
}: NoteCardProps) {
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [emptyHintVisible, setEmptyHintVisible] = useState(false);
  const emptyHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const browseBodyRef = useRef<HTMLDivElement | null>(null);
  const editorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const flushingForAskAiRef = useRef(false);
  const pendingClickCoordsRef = useRef<{ readonly x: number; readonly y: number } | null>(null);

  const nodeHasAi = hasAiAnswer(node);
  const aiStatus = node.aiMeta?.status;
  const isStreaming = nodeHasAi && (aiStatus === "streaming" || aiStatus === "queued");
  const isError = nodeHasAi && aiStatus === "error";
  const hasCacheHit = (node.aiMeta?.usage?.cacheReadInputTokens ?? 0) > 0;
  const isEditedAnswer = Boolean(node.aiMeta?.editedByUser);
  const shortcutLabel = useMemo(() => getAskAiShortcutLabel(), []);

  const flashEmptyHint = useCallback(() => {
    setEmptyHintVisible(true);
    if (emptyHintTimerRef.current !== null) {
      clearTimeout(emptyHintTimerRef.current);
    }
    emptyHintTimerRef.current = setTimeout(() => {
      emptyHintTimerRef.current = null;
      setEmptyHintVisible(false);
    }, 1500);
  }, []);

  useEffect(() => {
    if (emptyHintSeq > 0) {
      flashEmptyHint();
    }
  }, [emptyHintSeq, flashEmptyHint]);

  useEffect(() => {
    return () => {
      if (emptyHintTimerRef.current !== null) {
        clearTimeout(emptyHintTimerRef.current);
        emptyHintTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!editing) {
      pendingClickCoordsRef.current = null;
      return;
    }
    if (!onRegisterEditorFlush) {
      return;
    }
    onRegisterEditorFlush(node.id, () => {
      editorHandleRef.current?.flush();
    });
    return () => {
      onRegisterEditorFlush(node.id, null);
    };
  }, [editing, node.id, onRegisterEditorFlush]);

  const setArticleRef = useCallback(
    (el: HTMLElement | null) => {
      onRegisterElement(node.id, el as HTMLDivElement | null);
    },
    [node.id, onRegisterElement],
  );

  // User-editable document in inline edit:
  // - Plain note: `composeMarkdownDoc(node.title, node.content)`
  // - Note with AI answer: `node.prompt` (fallback to `node.title`) so inline edit never clobbers the AI answer
  const composedUserDoc = useMemo(() => {
    if (nodeHasAi) {
      const promptText = node.prompt?.trim() ?? "";
      return promptText.length > 0 ? promptText : node.title;
    }
    return composeMarkdownDoc(node.title, node.content);
  }, [node.content, node.prompt, node.title, nodeHasAi]);

  const [liveEditDoc, setLiveEditDoc] = useState(composedUserDoc);
  useEffect(() => {
    if (!editing) {
      setLiveEditDoc(composedUserDoc);
    }
  }, [composedUserDoc, editing]);

  const effectiveKeyPoints = useMemo(() => {
    const explicit = (node.aiMeta?.keyPoints ?? [])
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
      .slice(0, MAX_CANVAS_KEY_POINTS);
    if (explicit.length > 0) {
      return explicit;
    }
    if (nodeHasAi && !isStreaming && node.content.trim().length > 0) {
      return extractFallbackKeyPoints(node.content, 4).slice(0, MAX_CANVAS_KEY_POINTS);
    }
    return [];
  }, [isStreaming, node.aiMeta?.keyPoints, node.content, nodeHasAi]);

  const keyedKeyPoints = useMemo(() => {
    const counts = new Map<string, number>();
    return effectiveKeyPoints.map((text) => {
      const seen = counts.get(text) ?? 0;
      counts.set(text, seen + 1);
      return { key: `${node.id}-kp-${text}-${seen}`, text };
    });
  }, [effectiveKeyPoints, node.id]);

  const showKeyPointsView = effectiveKeyPoints.length > 0 || isStreaming;

  const renderableDoc = useMemo(
    () => buildRenderableNodeMarkdownWithOffset(node.title, node.content),
    [node.title, node.content],
  );

  const shiftedAnchors = useMemo(() => {
    if (anchors.length === 0 || renderableDoc.bodyOffset === 0) {
      return anchors;
    }
    return anchors.map((anchor) => ({
      ...anchor,
      ...(anchor.startOffset !== undefined
        ? { startOffset: anchor.startOffset + renderableDoc.bodyOffset }
        : {}),
      ...(anchor.endOffset !== undefined
        ? { endOffset: anchor.endOffset + renderableDoc.bodyOffset }
        : {}),
    }));
  }, [anchors, renderableDoc.bodyOffset]);

  const userBodyOffset = useMemo(() => {
    if (nodeHasAi) return 0;
    const normalizedBody = node.content.replace(/\r\n?/g, "\n");
    if (normalizedBody.length === 0) {
      return composedUserDoc.length;
    }
    if (composedUserDoc === normalizedBody) {
      return 0;
    }
    return Math.max(0, composedUserDoc.length - normalizedBody.length);
  }, [composedUserDoc, node.content, nodeHasAi]);

  const userAnchorSpans = useMemo<readonly Cm6AnchorSpan[] | undefined>(() => {
    if (nodeHasAi || anchors.length === 0) {
      return undefined;
    }
    const spans: Cm6AnchorSpan[] = [];
    for (const anchor of anchors) {
      if (
        anchor.startOffset !== undefined &&
        anchor.endOffset !== undefined &&
        anchor.endOffset > anchor.startOffset
      ) {
        spans.push({
          targetNodeId: anchor.targetNodeId,
          from: anchor.startOffset + userBodyOffset,
          to: anchor.endOffset + userBodyOffset,
        });
      }
    }
    return spans;
  }, [anchors, nodeHasAi, userBodyOffset]);

  const commitUserDoc = useCallback(
    (nextDoc: string, mappedAnchors?: readonly Cm6AnchorSpan[]) => {
      if (nextDoc === composedUserDoc) {
        return;
      }
      const persistOpts = flushingForAskAiRef.current ? { skipOutbox: true } : undefined;
      if (nodeHasAi) {
        if (onUpdateUserPrompt) {
          onUpdateUserPrompt(node.id, nextDoc, persistOpts);
        } else {
          const parsed = parseMarkdownDoc(nextDoc);
          onUpdateNote(node.id, { title: parsed.title }, undefined, persistOpts);
        }
        return;
      }
      const parsed = parseMarkdownDoc(nextDoc);
      let bodyAnchors: Cm6AnchorSpan[] | undefined;
      if (mappedAnchors !== undefined) {
        const normalized = nextDoc.replace(/\r\n?/g, "\n");
        const nextBodyOffset =
          parsed.body.length === 0 ? normalized.length : normalized.length - parsed.body.length;
        bodyAnchors = [];
        for (const span of mappedAnchors) {
          const from = Math.max(0, span.from - nextBodyOffset);
          const to = Math.max(0, Math.min(parsed.body.length, span.to - nextBodyOffset));
          if (to > from) {
            bodyAnchors.push({ targetNodeId: span.targetNodeId, from, to });
          }
        }
      }
      onUpdateNote(
        node.id,
        { title: parsed.title, content: parsed.body },
        bodyAnchors,
        persistOpts,
      );
    },
    [composedUserDoc, node.id, nodeHasAi, onUpdateNote, onUpdateUserPrompt],
  );

  const handleEditorChange = useCallback(
    (nextDoc: string, mappedAnchors?: readonly Cm6AnchorSpan[]) => {
      setLiveEditDoc(nextDoc);
      commitUserDoc(nextDoc, mappedAnchors);
    },
    [commitUserDoc],
  );

  const handleSaveAndExit = useCallback(
    (finalDoc: string) => {
      setLiveEditDoc(finalDoc);
      onExitEdit?.(node.id);
    },
    [node.id, onExitEdit],
  );

  const handleTriggerAskAi = useCallback(
    (docOverride?: string) => {
      const currentDoc =
        docOverride !== undefined
          ? docOverride
          : editing
            ? (editorHandleRef.current?.getValue() ?? liveEditDoc)
            : composedUserDoc;
      if (currentDoc.trim().length === 0) {
        flashEmptyHint();
        return;
      }
      if (editing) {
        flushingForAskAiRef.current = true;
        try {
          editorHandleRef.current?.flush();
        } finally {
          flushingForAskAiRef.current = false;
        }
      }
      onAskAi?.(node.id, currentDoc);
    },
    [composedUserDoc, editing, flashEmptyHint, liveEditDoc, node.id, onAskAi],
  );

  const phaseDelay = staggeredPhaseDelaySec(node.id, 2.4);
  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${node.width}px`,
    ["--phase" as string]: `${phaseDelay.toFixed(3)}s`,
  };

  const rootBadge = node.isRoot ? (
    <span className="card__root-badge" data-root-badge="true" role="img" aria-label="根节点" />
  ) : null;

  const displayTitle = getCardDisplayTitle(node, nodeHasAi);
  const isEmptyBrowse =
    !nodeHasAi && node.title.trim().length === 0 && node.content.trim().length === 0;
  const noteCharCount = node.content.trim().length;

  // 6-line body overflow fade check (handwritten notes without keyPoints ONLY)
  useLayoutEffect(() => {
    void node.title;
    if (editing || isEmptyBrowse || showKeyPointsView) {
      setIsOverflowing(false);
      return;
    }
    const el = browseBodyRef.current;
    if (!el) {
      return;
    }
    const checkOverflow = () => {
      if (el.scrollHeight > 0 && el.clientHeight > 0) {
        setIsOverflowing(el.scrollHeight > el.clientHeight + 2);
      } else {
        const lines = node.content.split("\n").length;
        setIsOverflowing(lines > 6 || noteCharCount > 180);
      }
    };
    checkOverflow();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const ro = new ResizeObserver(checkOverflow);
    ro.observe(el);
    return () => ro.disconnect();
  }, [editing, isEmptyBrowse, node.content, node.title, noteCharCount, showKeyPointsView]);

  const metaParts: string[] = [];
  if (nodeHasAi && node.aiMeta) {
    if (node.aiMeta.model.trim().length > 0) {
      metaParts.push(node.aiMeta.model.trim());
    }
    if (isStreaming) {
      metaParts.push(aiStatus === "queued" ? "排队中" : "生成中");
    } else if (node.aiMeta.timestampLabel.trim().length > 0) {
      metaParts.push(node.aiMeta.timestampLabel.trim());
    }
    if (!isStreaming && hasCacheHit) {
      metaParts.push("已缓存");
    }
    if (!isStreaming && isEditedAnswer) {
      metaParts.push("已编辑");
    }
  }

  const isManualAskAiNode =
    (node.prompt?.trim().length ?? 0) > 0 && (node.aiMeta?.timestampLabel?.trim().length ?? 0) > 0;
  const isBrainstormCard =
    !isManualAskAiNode && (isBrainstormGenerated ?? isBrainstormGeneratedNote(node));
  const showFaceMetaRow = nodeHasAi && metaParts.length > 0 && !(isBrainstormCard && !isStreaming);
  const showBodyHint =
    showKeyPointsView &&
    effectiveKeyPoints.length > 0 &&
    !isStreaming &&
    noteCharCount > NOTE_BODY_HINT_THRESHOLD;

  const editHasContent = (editing ? liveEditDoc : composedUserDoc).trim().length > 0;
  const askButtonVariant = !editHasContent ? "is-empty" : nodeHasAi ? "is-outlined" : "is-solid";
  const askButtonLabel = nodeHasAi ? "重新回答" : "问 AI";

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind={node.kind}
      data-has-ai-answer={nodeHasAi ? "true" : "false"}
      data-ai-status={node.aiMeta?.status}
      data-editing={editing ? "true" : "false"}
      data-panel-active={panelOpen ? "true" : "false"}
      data-streaming={isStreaming ? "true" : "false"}
      data-preview-target={previewOutline ? "true" : undefined}
      className={[
        "card",
        "card--note",
        selected || panelOpen ? "is-selected" : "",
        editing ? "is-editing" : "",
        panelOpen ? "is-panel-open" : "",
        isStreaming ? "is-streaming" : "",
        isError ? "is-error" : "",
        flashing ? "is-flashing" : "",
        pulsing ? "is-pulsing" : "",
        growing ? "is-growing" : "",
        previewOutline ? "is-preview-target" : "",
        dragging ? "is-dragging" : "",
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
      onClick={(e) => {
        if (editing) return;
        const targetEl = e.target as Element | null;
        if (targetEl?.closest("button, a, [data-no-drag], .card__anchor")) {
          return;
        }
        onClickCard?.(node.id);
      }}
      onKeyDown={(e) => {
        if (!editing && e.target === e.currentTarget && e.key === " ") {
          e.preventDefault();
          onClickCard?.(node.id);
        }
      }}
      onDoubleClick={(e) => {
        if (!editing && !isStreaming && onEnterEdit) {
          const targetEl = e.target as Element | null;
          if (!targetEl?.closest("button, a, [data-no-drag], .card__anchor")) {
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

      <div className="card__full">
        <div
          className="note__drag-bar"
          data-card-drag-handle="true"
          onPointerDown={(e) => onDragStart(node.id, e)}
          title="拖动笔记卡"
        />

        {editing ? (
          <div className="note__edit-shell">
            <div className="note__unified-edit card__scroll">
              {rootBadge ? <div className="note__root-badge-slot">{rootBadge}</div> : null}
              <UnifiedMarkdownEditor
                value={composedUserDoc}
                ariaLabel="笔记内容"
                placeholder="标题"
                variant="note"
                initialAnchorSpans={userAnchorSpans}
                autoFocus={true}
                initialClickCoords={pendingClickCoordsRef.current}
                editorHandleRef={editorHandleRef}
                onChange={handleEditorChange}
                onSaveAndExit={handleSaveAndExit}
                onAskAi={(doc) => handleTriggerAskAi(doc)}
                onFocusChange={(focused) => onFocusChange(node.id, focused)}
              />
            </div>

            <div className="note__edit-bar" onPointerDown={(e) => e.stopPropagation()}>
              <span className="note__edit-hint">Esc 完成</span>

              <div className="note__ask-wrap">
                {emptyHintVisible ? (
                  <div className="note__ask-toast" role="status" data-ask-empty-hint="true">
                    先写点内容
                  </div>
                ) : demoHintVisible ? (
                  <div className="note__ask-toast" role="status" data-ask-demo-hint="true">
                    <span>正在用演示模型 · </span>
                    <button
                      type="button"
                      className="note__ask-toast-link"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenModelSettings?.();
                      }}
                    >
                      去设置
                    </button>
                  </div>
                ) : null}

                <button
                  type="button"
                  className={`ask-ai-btn ${askButtonVariant}`}
                  data-ask-ai-btn={node.id}
                  data-ask-ai-mode={nodeHasAi ? "reanswer" : "ask"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleTriggerAskAi();
                  }}
                >
                  <span>{askButtonLabel}</span>
                  <kbd className="ask-ai-btn__kbd">{shortcutLabel}</kbd>
                </button>
              </div>
            </div>
          </div>
        ) : showKeyPointsView ? (
          <div className="note__points-face" data-note-keypoints-face="true">
            {showFaceMetaRow ? (
              <div className="note__meta" data-note-meta="true">
                {isStreaming ? <span className="note__stream-dot" aria-hidden="true" /> : null}
                <span>{metaParts.join(" · ")}</span>
              </div>
            ) : null}

            <h3 className="note__face-title">
              {rootBadge}
              <span>{displayTitle || "自由笔记"}</span>
            </h3>

            <hr className="note__face-divider" />

            {keyedKeyPoints.length > 0 ? (
              <ul className="note__keypoints-list" data-note-keypoints="true">
                {keyedKeyPoints.map((kp, idx) => (
                  <li key={kp.key} className="note__keypoint-item">
                    <span className="note__keypoint-dot" aria-hidden="true" />
                    <span className="note__keypoint-text">
                      {kp.text}
                      {isStreaming && idx === keyedKeyPoints.length - 1 ? (
                        <span className="card__caret" aria-hidden="true" />
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : isStreaming ? (
              <div className="note__streaming-placeholder">
                <span className="note__streaming-text">
                  {node.content.trim() || "正在思考并提炼要点"}
                  <span className="card__caret" aria-hidden="true" />
                </span>
              </div>
            ) : null}

            {showBodyHint ? (
              <div className="note__body-hint" data-note-body-hint="true" aria-hidden="true">
                正文 · {noteCharCount} 字
              </div>
            ) : null}

            {isStreaming ? (
              <div className="note__stream-foot" onPointerDown={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="note__stop-btn"
                  data-stop-stream-btn={node.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAbortStream?.(node.id);
                  }}
                >
                  ■ 停止
                </button>
              </div>
            ) : null}

            {isError ? (
              <div
                className="note__error-line"
                role="status"
                data-note-error-line="true"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <span>生成中断 · </span>
                <button
                  type="button"
                  className="note__retry-link"
                  data-retry-stream-btn={node.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRetryStream?.(node.id);
                  }}
                >
                  重试
                </button>
              </div>
            ) : null}
            {emptyHintVisible ? (
              <div
                className="note__ask-toast note__ask-toast--browse"
                role="status"
                data-ask-empty-hint="true"
              >
                先写点内容
              </div>
            ) : null}
            {demoHintVisible ? (
              <div
                className="note__ask-toast note__ask-toast--browse"
                role="status"
                data-ask-demo-hint="true"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <span>正在用演示模型 · </span>
                <button
                  type="button"
                  className="note__ask-toast-link"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenModelSettings?.();
                  }}
                >
                  去设置
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className={`note__browse-wrap ${isOverflowing ? "is-capped" : ""}`}>
            {showFaceMetaRow ? (
              <div className="note__meta" data-note-meta="true">
                <span>{metaParts.join(" · ")}</span>
              </div>
            ) : null}
            <div
              ref={browseBodyRef}
              className="note__browse-body card__body"
              data-note-browse="true"
            >
              {isEmptyBrowse ? (
                <div className="note__empty-placeholder">
                  {rootBadge}
                  <span>标题</span>
                </div>
              ) : (
                <SafeMarkdown
                  content={renderableDoc.markdown}
                  anchors={shiftedAnchors}
                  firstLineAsTitle={true}
                  contentOffset={renderableDoc.bodyOffset}
                  titlePrefix={rootBadge}
                  onJumpToNode={onJumpToNode}
                  onHighlightEdge={onHighlightEdge}
                />
              )}
            </div>
            {isOverflowing ? <div className="card__body-fade" aria-hidden="true" /> : null}
            {emptyHintVisible ? (
              <div
                className="note__ask-toast note__ask-toast--browse"
                role="status"
                data-ask-empty-hint="true"
              >
                先写点内容
              </div>
            ) : null}
            {isError ? (
              <div
                className="note__error-line"
                role="status"
                data-note-error-line="true"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <span>生成中断 · </span>
                <button
                  type="button"
                  className="note__retry-link"
                  data-retry-stream-btn={node.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRetryStream?.(node.id);
                  }}
                >
                  重试
                </button>
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div className="card__mid" aria-hidden="true">
        <div className="card__mid-title">
          {rootBadge}
          <span>{displayTitle || "自由笔记"}</span>
        </div>
      </div>
    </article>
  );
});
