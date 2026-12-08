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

export interface NoteCardProps {
  readonly node: NoteNode;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly onSelect: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onUpdateNote: (nodeId: string, patch: { title?: string; content?: string }) => void;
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

export const NoteCard = memo(function NoteCard({
  node,
  selected,
  dragging,
  onSelect,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onUpdateNote,
  onDeleteNode,
  onMenuOpenChange,
  onRegisterElement,
}: NoteCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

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
      className={[
        "card",
        "card--note",
        selected ? "is-selected" : "",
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
        <div
          className="note__drag-bar"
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

        <input
          type="text"
          className="note__title-input"
          aria-label="笔记标题"
          value={node.title}
          placeholder="标题"
          onFocus={() => onFocusChange(node.id, true)}
          onBlur={() => onFocusChange(node.id, false)}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
          onChange={(e) => onUpdateNote(node.id, { title: e.target.value })}
        />
        <textarea
          className="note__body-input"
          aria-label="笔记正文"
          value={node.content}
          placeholder="写点什么…"
          onFocus={() => onFocusChange(node.id, true)}
          onBlur={() => onFocusChange(node.id, false)}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.blur();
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
