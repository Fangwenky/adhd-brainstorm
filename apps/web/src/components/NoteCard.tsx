import {
  type AiBranchNode,
  composeMarkdownDoc,
  estimateNodeSize,
  extractFallbackKeyPoints,
  hasAiAnswer,
  type NoteNode,
  parseMarkdownDoc,
  sanitizeNodeSourceCitations,
  staggeredPhaseDelaySec,
} from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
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
import type { AnchorLinkTarget } from "./AiBranchCard.js";
import { CardQuickDeleteButton } from "./CardQuickDeleteButton.js";
import { SafeMarkdown } from "./SafeMarkdown.js";
import { SourceCitationList } from "./SourceCitationList.js";
import { SubtreeCollapseToggle, type SubtreeCollapseToggleSide } from "./SubtreeCollapseToggle.js";
import {
  type Cm6AnchorSpan,
  UnifiedMarkdownEditor,
  type UnifiedMarkdownEditorHandle,
} from "./UnifiedMarkdownEditor.js";

export type NoteLikeNode = NoteNode | AiBranchNode;

export interface CardClickMeta {
  readonly clientX: number;
  readonly clientY: number;
  readonly onTitleArea: boolean;
}

const MAX_EXPANDED_KEY_POINTS = 5;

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

function isImeComposingEvent(e: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

export interface NoteCardProps {
  readonly node: NoteLikeNode;
  readonly anchors?: readonly AnchorLinkTarget[];
  readonly selected: boolean;
  readonly expanded?: boolean;
  readonly editing?: boolean;
  readonly panelOpen?: boolean;
  readonly nodeTier?: NodeTreeTier;
  readonly parentTitle?: string | null;
  readonly collapsedWidth?: number;
  readonly flashing?: boolean;
  readonly pulsing?: boolean;
  readonly growing?: boolean;
  readonly spatialGliding?: boolean;
  readonly previewOutline?: boolean;
  readonly isBrainstormGenerated?: boolean;
  readonly dragging: boolean;
  readonly emptyHintSeq?: number;
  readonly demoHintVisible?: boolean;
  readonly menuCloseSeq?: number;
  readonly onMenuOpenChange?: (nodeId: string, open: boolean) => void;
  readonly onSelect: (nodeId: string) => void;
  readonly onClickCard?: (nodeId: string, meta?: CardClickMeta) => void;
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
  readonly onExpandChildren?: (nodeId: string) => void;
  readonly onOpenInSidebar?: (nodeId: string) => void;
  readonly onStartConnect?: (nodeId: string) => void;
  readonly onToggleRoot?: (nodeId: string) => void;
  readonly onAbortStream?: (nodeId: string) => void;
  readonly onRetryStream?: (nodeId: string) => void;
  readonly onOpenModelSettings?: () => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly quickDeleteHidden?: boolean;
  readonly subtreeChildCount?: number;
  readonly subtreeDescendantCount?: number;
  readonly subtreeCollapsed?: boolean;
  readonly subtreeHiddenDescendantCount?: number;
  readonly subtreeToggleSide?: SubtreeCollapseToggleSide;
  readonly onToggleSubtree?: (nodeId: string) => void;
  readonly onRegisterEditorFlush?: (nodeId: string, flush: (() => void) | null) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

export const NoteCard = memo(function NoteCard({
  node,
  anchors = [],
  selected,
  expanded = false,
  editing = false,
  panelOpen = false,
  nodeTier,
  parentTitle = null,
  collapsedWidth,
  flashing = false,
  pulsing = false,
  growing = false,
  spatialGliding = false,
  previewOutline = false,
  dragging,
  emptyHintSeq = 0,
  demoHintVisible = false,
  menuCloseSeq = 0,
  onMenuOpenChange,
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
  onExpandChildren,
  onOpenInSidebar,
  onStartConnect,
  onToggleRoot,
  onAbortStream,
  onRetryStream,
  onOpenModelSettings,
  onOpenExternalUrl,
  onDeleteNode,
  quickDeleteHidden = false,
  subtreeChildCount = 0,
  subtreeDescendantCount = 0,
  subtreeCollapsed = false,
  subtreeHiddenDescendantCount = 0,
  subtreeToggleSide = "right",
  onToggleSubtree,
  onRegisterEditorFlush,
  onRegisterElement,
}: NoteCardProps) {
  const [emptyHintVisible, setEmptyHintVisible] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const emptyHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moreMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const editorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const flushingForAskAiRef = useRef(false);
  const pendingClickCoordsRef = useRef<{ readonly x: number; readonly y: number } | null>(null);

  const nodeHasAi = hasAiAnswer(node);
  const aiStatus = node.aiMeta?.status;
  const isStreaming = nodeHasAi && (aiStatus === "streaming" || aiStatus === "queued");
  const isError = nodeHasAi && aiStatus === "error";
  const shortcutLabel = useMemo(() => getAskAiShortcutLabel(), []);

  const effectiveTier: NodeTreeTier = nodeTier ?? (node.isRoot ? "root" : "leaf");
  const isRootTier = effectiveTier === "root" || node.isRoot;
  const isExpandedView = expanded || editing;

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
    if (menuCloseSeq > 0 || !isExpandedView || editing) {
      setMoreMenuOpen(false);
    }
  }, [editing, isExpandedView, menuCloseSeq]);

  useEffect(() => {
    onMenuOpenChange?.(node.id, moreMenuOpen);
    return () => {
      onMenuOpenChange?.(node.id, false);
    };
  }, [moreMenuOpen, node.id, onMenuOpenChange]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (ev: globalThis.PointerEvent) => {
      if (moreMenuWrapRef.current && !moreMenuWrapRef.current.contains(ev.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (isImeComposingEvent(ev)) return;
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleOutside, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutside, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [moreMenuOpen]);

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
      .slice(0, MAX_EXPANDED_KEY_POINTS);
    if (explicit.length > 0) {
      return explicit;
    }
    if (nodeHasAi && !isStreaming && node.content.trim().length > 0) {
      return extractFallbackKeyPoints(node.content, MAX_EXPANDED_KEY_POINTS).slice(
        0,
        MAX_EXPANDED_KEY_POINTS,
      );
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

  const resolvedCollapsedWidth = useMemo(
    () => collapsedWidth ?? estimateNodeSize(node, { expanded: false, isRoot: isRootTier }).width,
    [collapsedWidth, isRootTier, node],
  );

  const verifiedSources = useMemo(
    () => sanitizeNodeSourceCitations(node.aiMeta?.sources ?? []),
    [node.aiMeta?.sources],
  );
  const hasSources = verifiedSources.length > 0;

  const phaseDelay = staggeredPhaseDelaySec(node.id, 2.4);
  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${isExpandedView ? (hasSources ? 320 : 300) : resolvedCollapsedWidth}px`,
    ["--phase" as string]: `${phaseDelay.toFixed(3)}s`,
  };

  const displayTitle = getCardDisplayTitle(node, nodeHasAi);
  const resolvedTitleText = displayTitle || "自由笔记";
  const hasDetailContent =
    (node.aiMeta?.keyPoints?.some((p) => p.trim().length > 0) ?? false) ||
    node.content.trim().length > 0;
  const trimmedBody = node.content.trim();
  const hasExpandedBody =
    keyedKeyPoints.length > 0 ||
    trimmedBody.length > 0 ||
    isStreaming ||
    isError ||
    emptyHintVisible ||
    demoHintVisible;

  const leafBarPercent = Math.max(
    36,
    Math.min(92, Math.round(34 + resolvedTitleText.length * 4.5)),
  );

  const rootDiamond = isRootTier ? (
    <span className="card__root-diamond" data-root-badge="true" role="img" aria-label="根节点">
      ◆
    </span>
  ) : null;

  const editHasContent = (editing ? liveEditDoc : composedUserDoc).trim().length > 0;
  const askButtonVariant = !editHasContent ? "is-empty" : nodeHasAi ? "is-outlined" : "is-solid";
  const askButtonLabel = nodeHasAi ? "重新回答" : "问 AI";

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind={node.kind}
      data-node-tier={effectiveTier}
      data-expanded={isExpandedView ? "true" : "false"}
      data-has-ai-answer={nodeHasAi ? "true" : "false"}
      data-ai-status={node.aiMeta?.status}
      data-editing={editing ? "true" : "false"}
      data-panel-active={panelOpen ? "true" : "false"}
      data-streaming={isStreaming ? "true" : "false"}
      data-preview-target={previewOutline ? "true" : undefined}
      className={[
        "card",
        "card--note",
        `card--tier-${effectiveTier}`,
        isExpandedView ? "is-expanded" : "is-collapsed",
        selected || panelOpen ? "is-selected" : "",
        editing ? "is-editing" : "",
        panelOpen ? "is-panel-open" : "",
        isStreaming ? "is-streaming" : "",
        isError ? "is-error" : "",
        flashing ? "is-flashing" : "",
        pulsing ? "is-pulsing" : "",
        growing ? "is-growing" : "",
        spatialGliding ? "is-spatial-gliding" : "",
        previewOutline ? "is-preview-target" : "",
        dragging ? "is-dragging" : "",
        moreMenuOpen ? "has-menu-open" : "",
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
          if (!targetEl?.closest("button, a, [data-no-drag], .card__anchor, .popover-menu")) {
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
        if (targetEl?.closest("button, a, [data-no-drag], .card__anchor, .popover-menu")) {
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
        if (!editing && !isStreaming && onEnterEdit) {
          const targetEl = e.target as Element | null;
          if (!targetEl?.closest("button, a, [data-no-drag], .card__anchor, .popover-menu")) {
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

      {editing ? (
        <div className="card__full">
          <div
            className="note__drag-bar"
            data-card-drag-handle="true"
            onPointerDown={(e) => onDragStart(node.id, e)}
            title="拖动笔记卡"
          />
          <div className="note__edit-shell">
            <div className="note__unified-edit card__scroll">
              {rootDiamond ? <div className="note__root-badge-slot">{rootDiamond}</div> : null}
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
        </div>
      ) : expanded ? (
        <div className="card__expanded-shell" data-node-expanded-card="true">
          <div
            className="card__expanded-header"
            data-card-expand-title="true"
            data-card-drag-handle="true"
          >
            {parentTitle ? (
              <div className="card__parent-crumb" data-node-parent-crumb="true">
                {parentTitle} ›
              </div>
            ) : null}
            <h3 className="card__expanded-title" data-node-title="true">
              {rootDiamond}
              {isStreaming ? <span className="note__stream-dot" aria-hidden="true" /> : null}
              <span>{resolvedTitleText}</span>
            </h3>
          </div>

          {hasExpandedBody ? (
            <div className="card__expanded-body" data-card-expanded-body="true">
              {keyedKeyPoints.length > 0 ? (
                <ul className="card__expanded-keypoints" data-note-keypoints="true">
                  {keyedKeyPoints.map((kp, idx) => (
                    <li key={kp.key} className="card__expanded-kp-item">
                      <span className="card__expanded-kp-dot" aria-hidden="true" />
                      <span>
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
                    {trimmedBody || "正在思考并提炼要点"}
                    <span className="card__caret" aria-hidden="true" />
                  </span>
                </div>
              ) : null}

              {trimmedBody.length > 0 && !isStreaming ? (
                anchors.length > 0 ? (
                  <div className="card__expanded-preview" data-note-expanded-preview="true">
                    <SafeMarkdown
                      content={node.content}
                      anchors={anchors}
                      firstLineAsTitle={false}
                      onJumpToNode={onJumpToNode}
                      onHighlightEdge={onHighlightEdge}
                    />
                  </div>
                ) : (
                  <p className="card__expanded-preview" data-note-expanded-preview="true">
                    {trimmedBody}
                  </p>
                )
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
          ) : null}

          {hasSources ? (
            <SourceCitationList
              sources={verifiedSources}
              variant="compact"
              className="card__expanded-sources"
              onOpenUrl={onOpenExternalUrl ? (url) => onOpenExternalUrl(url) : undefined}
              onViewAll={onOpenInSidebar ? () => onOpenInSidebar(node.id) : undefined}
            />
          ) : null}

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
              {onExpandChildren ? (
                <button
                  type="button"
                  className="card__expanded-action-btn"
                  data-expand-children-btn={node.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onExpandChildren(node.id);
                  }}
                >
                  展开子节点
                </button>
              ) : null}
              <button
                type="button"
                className="card__expanded-action-btn"
                data-expanded-ask-ai-btn={node.id}
                onClick={(e) => {
                  e.stopPropagation();
                  handleTriggerAskAi();
                }}
              >
                问 AI
              </button>
            </div>

            <div className="card__expanded-actions-group" ref={moreMenuWrapRef}>
              <button
                type="button"
                className="card__expanded-action-btn"
                data-open-in-sidebar-btn={node.id}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenInSidebar?.(node.id);
                }}
              >
                在侧栏打开
              </button>
              <button
                type="button"
                className="card__expanded-action-btn"
                data-card-more-btn={node.id}
                aria-label="更多操作"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setMoreMenuOpen((prev) => !prev);
                }}
              >
                ···
              </button>

              {moreMenuOpen ? (
                <div
                  className="popover-menu card__expanded-more-menu"
                  role="menu"
                  aria-label="节点更多操作"
                >
                  {onStartConnect ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="popover-menu__item"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoreMenuOpen(false);
                        onStartConnect(node.id);
                      }}
                    >
                      <span>连线</span>
                    </button>
                  ) : null}
                  {onToggleRoot ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="popover-menu__item"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoreMenuOpen(false);
                        onToggleRoot(node.id);
                      }}
                    >
                      <span>{node.isRoot ? "取消根节点" : "设为根节点"}</span>
                    </button>
                  ) : null}
                  {onDeleteNode ? (
                    <>
                      <hr className="popover-menu__sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="popover-menu__item"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMoreMenuOpen(false);
                          onDeleteNode(node.id);
                        }}
                      >
                        <span>删除</span>
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="card__pill" data-card-expand-title="true">
            {rootDiamond}
            {isStreaming ? <span className="note__stream-dot" aria-hidden="true" /> : null}
            <span className="card__pill-title" data-node-title="true">
              {resolvedTitleText}
            </span>
            {hasSources ? (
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
      )}
    </article>
  );
});
