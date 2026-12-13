import type { NoteNode } from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  memo,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { isNonDraggableControlTarget } from "../canvas/interactionStateMachine.js";

export interface NoteCardProps {
  readonly node: NoteNode;
  readonly selected: boolean;
  readonly editing?: boolean;
  readonly flashing?: boolean;
  readonly pulsing?: boolean;
  readonly dragging: boolean;
  readonly onSelect: (nodeId: string) => void;
  readonly onEnterEdit?: (nodeId: string) => void;
  readonly onExitEdit?: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onUpdateNote: (nodeId: string, patch: { title?: string; content?: string }) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly menuCloseSeq?: number;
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

export const NoteCard = memo(function NoteCard({
  node,
  selected,
  editing = false,
  flashing = false,
  pulsing = false,
  dragging,
  onSelect,
  onEnterEdit,
  onExitEdit,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onUpdateNote,
  onDeleteNode,
  menuCloseSeq = 0,
  onMenuOpenChange,
  onRegisterElement,
}: NoteCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingFocusFieldRef = useRef<"title" | "body" | null>(null);

  useEffect(() => {
    if (!editing) {
      return;
    }
    const targetField = pendingFocusFieldRef.current ?? "title";
    pendingFocusFieldRef.current = null;
    if (targetField === "body") {
      bodyInputRef.current?.focus();
    } else {
      titleInputRef.current?.focus();
    }
  }, [editing]);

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

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(`${node.title}\n\n${node.content}`);
    }
    setMenuOpen(false);
  };

  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${node.width}px`,
  };

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind="note"
      data-editing={editing ? "true" : "false"}
      className={[
        "card",
        "card--note",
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
        if (!editing && onEnterEdit) {
          const targetEl = e.target as Element | null;
          if (!targetEl?.closest("button, [data-no-drag], .popover-menu")) {
            e.stopPropagation();
            pendingFocusFieldRef.current = targetEl?.closest("textarea") ? "body" : "title";
            onEnterEdit(node.id);
          }
        }
      }}
      onFocus={() => onSelect(node.id)}
    >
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

        <div className="card__title-row note__title-row">
          {node.isRoot ? (
            <span
              className="card__root-badge"
              data-root-badge="true"
              role="img"
              aria-label="根节点"
            />
          ) : null}
          <input
            ref={titleInputRef}
            type="text"
            className="note__title-input"
            aria-label="笔记标题"
            value={node.title}
            placeholder="标题"
            readOnly={!editing}
            onFocus={() => onFocusChange(node.id, true)}
            onBlur={() => onFocusChange(node.id, false)}
            onKeyDown={(e) => {
              if (isImeComposingEvent(e)) return;
              if (e.key === "Escape") {
                e.stopPropagation();
                onFocusChange(node.id, false);
                e.currentTarget.blur();
                onExitEdit?.(node.id);
              }
            }}
            onChange={(e) => onUpdateNote(node.id, { title: e.target.value })}
          />
        </div>
        <textarea
          ref={bodyInputRef}
          className="note__body-input"
          aria-label="笔记正文"
          value={node.content}
          placeholder="写点什么…"
          readOnly={!editing}
          onFocus={() => onFocusChange(node.id, true)}
          onBlur={() => onFocusChange(node.id, false)}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              onFocusChange(node.id, false);
              e.currentTarget.blur();
              onExitEdit?.(node.id);
            }
          }}
          onChange={(e) => onUpdateNote(node.id, { content: e.target.value })}
        />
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
