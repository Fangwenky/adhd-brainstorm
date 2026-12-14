import {
  buildRenderableNodeMarkdownWithOffset,
  composeMarkdownDoc,
  type NoteNode,
  parseMarkdownDoc,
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
import { exportDocumentToMarkdown } from "../export/markdownExport.js";
import type { AnchorLinkTarget } from "./AiBranchCard.js";
import { CardQuickDeleteButton } from "./CardQuickDeleteButton.js";
import { SafeMarkdown } from "./SafeMarkdown.js";
import {
  UnifiedMarkdownEditor,
  type UnifiedMarkdownEditorHandle,
} from "./UnifiedMarkdownEditor.js";

export interface NoteCardProps {
  readonly node: NoteNode;
  readonly anchors?: readonly AnchorLinkTarget[];
  readonly selected: boolean;
  readonly editing?: boolean;
  readonly readingOpen?: boolean;
  readonly flashing?: boolean;
  readonly pulsing?: boolean;
  readonly dragging: boolean;
  readonly onSelect: (nodeId: string) => void;
  readonly onEnterEdit?: (nodeId: string) => void;
  readonly onExitEdit?: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onJumpToNode?: (nodeId: string) => void;
  readonly onHighlightEdge?: (targetNodeId: string | null) => void;
  readonly onUpdateNote: (nodeId: string, patch: { title?: string; content?: string }) => void;
  readonly onOpenReading?: (nodeId: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly quickDeleteHidden?: boolean;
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

export const NoteCard = memo(function NoteCard({
  node,
  anchors = [],
  selected,
  editing = false,
  readingOpen = false,
  flashing = false,
  pulsing = false,
  dragging,
  onSelect,
  onEnterEdit,
  onExitEdit,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onJumpToNode,
  onHighlightEdge,
  onUpdateNote,
  onOpenReading,
  onDeleteNode,
  quickDeleteHidden = false,
  menuCloseSeq = 0,
  onMenuOpenChange,
  onRegisterEditorFlush,
  onRegisterElement,
}: NoteCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const browseBodyRef = useRef<HTMLDivElement | null>(null);
  const editorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const pendingClickCoordsRef = useRef<{ readonly x: number; readonly y: number } | null>(null);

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

  useEffect(() => {
    if (menuCloseSeq > 0) {
      setMenuOpen(false);
    }
  }, [menuCloseSeq]);

  useEffect(() => {
    onMenuOpenChange?.(node.id, menuOpen);
    return () => {
      onMenuOpenChange?.(node.id, false);
    };
  }, [menuOpen, node.id, onMenuOpenChange]);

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

  const composedDoc = useMemo(
    () => composeMarkdownDoc(node.title, node.content),
    [node.title, node.content],
  );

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

  const handleEditorChange = useCallback(
    (nextDoc: string) => {
      // P2-3: Never mutate (or promote line 0 of an empty-title note) when document is unchanged.
      if (nextDoc === composedDoc) {
        return;
      }
      const parsed = parseMarkdownDoc(nextDoc);
      onUpdateNote(node.id, { title: parsed.title, content: parsed.body });
    },
    [composedDoc, node.id, onUpdateNote],
  );

  const handleSaveAndExit = useCallback(
    (finalDoc: string) => {
      if (finalDoc !== composedDoc) {
        const parsed = parseMarkdownDoc(finalDoc);
        onUpdateNote(node.id, { title: parsed.title, content: parsed.body });
      }
      onExitEdit?.(node.id);
    },
    [composedDoc, node.id, onExitEdit, onUpdateNote],
  );

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      const text = exportDocumentToMarkdown(node.title, node.content);
      void navigator.clipboard.writeText(text);
    }
    setMenuOpen(false);
  };

  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${node.width}px`,
  };

  const rootBadge = node.isRoot ? (
    <span className="card__root-badge" data-root-badge="true" role="img" aria-label="根节点" />
  ) : null;

  const isEmptyBrowse = node.title.trim().length === 0 && node.content.trim().length === 0;
  const noteCharCount = node.content.trim().length;

  useLayoutEffect(() => {
    void node.title;
    if (editing || isEmptyBrowse) {
      setIsOverflowing(false);
      return;
    }
    const el = browseBodyRef.current;
    if (!el) {
      return;
    }
    const checkOverflow = () => {
      if (el.scrollHeight > 0) {
        setIsOverflowing(el.scrollHeight > 322);
      } else {
        // Fallback heuristic for non-layout test environments (jsdom where scrollHeight === 0).
        const lines = node.content.split("\n").length;
        setIsOverflowing(lines > 10 || noteCharCount > 260);
      }
    };
    checkOverflow();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const ro = new ResizeObserver(checkOverflow);
    ro.observe(el);
    return () => ro.disconnect();
  }, [editing, isEmptyBrowse, node.content, node.title, noteCharCount]);

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind="note"
      data-editing={editing ? "true" : "false"}
      data-reading-active={readingOpen ? "true" : "false"}
      className={[
        "card",
        "card--note",
        selected ? "is-selected" : "",
        editing ? "is-editing" : "",
        readingOpen ? "is-reading" : "",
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
        if (!editing && onEnterEdit) {
          const targetEl = e.target as Element | null;
          if (!targetEl?.closest("button, [data-no-drag], .popover-menu")) {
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

        <div
          ref={menuWrapRef}
          className="note__menu-wrap"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="card__action-btn card__more-btn note__more-btn"
            aria-label="笔记更多操作"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((prev) => !prev);
            }}
          >
            ···
          </button>

          {menuOpen ? (
            <div className="popover-menu note__menu" role="menu" aria-label="笔记操作菜单">
              <button
                type="button"
                role="menuitem"
                className="popover-menu__item"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCopy();
                }}
              >
                <span>复制</span>
              </button>
              {onDeleteNode ? (
                <>
                  <hr className="popover-menu__sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="popover-menu__item"
                    aria-label="删除笔记"
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuOpen(false);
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

        {editing ? (
          <div className="note__unified-edit card__scroll">
            {rootBadge ? <div className="note__root-badge-slot">{rootBadge}</div> : null}
            <UnifiedMarkdownEditor
              value={composedDoc}
              ariaLabel="笔记内容"
              placeholder="标题"
              variant="note"
              autoFocus={true}
              initialClickCoords={pendingClickCoordsRef.current}
              editorHandleRef={editorHandleRef}
              onChange={handleEditorChange}
              onSaveAndExit={handleSaveAndExit}
              onFocusChange={(focused) => onFocusChange(node.id, focused)}
            />
          </div>
        ) : (
          <div className={`note__browse-wrap ${isOverflowing ? "is-capped" : ""}`}>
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
            {isOverflowing || readingOpen ? (
              <button
                type="button"
                className={`card__expand-toggle ${readingOpen ? "is-reading" : ""}`}
                data-reading-toggle={node.id}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenReading?.(node.id);
                }}
              >
                {readingOpen
                  ? "阅读中 ›"
                  : `继续阅读 · ${noteCharCount.toLocaleString("en-US")} 字`}
              </button>
            ) : null}
          </div>
        )}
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
