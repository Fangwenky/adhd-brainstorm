import {
  type CanvasNode,
  createSearchIndex,
  hasAiAnswer,
  isNoteLikeKind,
  type SearchDocumentHit,
  type TextMatchRange,
  type Workspace,
} from "@adhd-brainstorm/shared";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CardKindGlyph } from "./CardKindGlyph.js";

export interface SearchBarProps {
  readonly workspaces: readonly Workspace[];
  readonly nodes: readonly CanvasNode[];
  readonly mode: "atlas" | "workspace";
  readonly activeWorkspaceId: string | null;
  readonly disabled?: boolean;
  readonly mobileMode?: boolean;
  readonly closeSignal?: number;
  readonly onSelectHit: (hit: SearchDocumentHit) => void;
  readonly onOpenChange?: (open: boolean) => void;
}

type WorkspaceSearchScope = "all" | "current";

const MAX_RESULTS_DISPLAYED = 8;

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

function isEditableElement(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) {
    return false;
  }
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable
  );
}

function renderMatchedText(text: string, ranges: readonly TextMatchRange[]): ReactNode {
  if (ranges.length === 0 || text.length === 0) {
    return text;
  }
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i += 1) {
    const r = ranges[i];
    if (!r) continue;
    const start = Math.max(cursor, Math.min(text.length, r.start));
    const end = Math.max(start, Math.min(text.length, r.end));
    if (start > cursor) {
      parts.push(text.slice(cursor, start));
    }
    if (end > start) {
      parts.push(
        <strong key={`${start}-${end}`} className="search-bar__match">
          {text.slice(start, end)}
        </strong>,
      );
    }
    cursor = end;
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

interface HitSection {
  readonly label: string;
  readonly items: readonly SearchDocumentHit[];
}

export const SearchBar = memo(function SearchBar({
  workspaces,
  nodes,
  mode,
  activeWorkspaceId,
  disabled = false,
  mobileMode = false,
  closeSignal = 0,
  onSelectHit,
  onOpenChange,
}: SearchBarProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<WorkspaceSearchScope>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const clickInterceptorCleanupRef = useRef<(() => void) | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const prevMobileModeRef = useRef(mobileMode);

  useEffect(() => {
    if (prevMobileModeRef.current !== mobileMode) {
      prevMobileModeRef.current = mobileMode;
      if (openRef.current) {
        setOpen(false);
        onOpenChangeRef.current?.(false);
      }
    }
  }, [mobileMode]);

  useEffect(() => {
    return () => {
      clickInterceptorCleanupRef.current?.();
      clickInterceptorCleanupRef.current = null;
      if (openRef.current) {
        onOpenChangeRef.current?.(false);
      }
    };
  }, []);

  // Memoize search index so keystrokes filter in milliseconds without frame drops.
  const searchIndex = useMemo(() => createSearchIndex({ workspaces, nodes }), [workspaces, nodes]);
  const nodeById = useMemo(() => {
    const map = new Map<string, CanvasNode>();
    for (const node of nodes) {
      if (node.deletedAt === null) {
        map.set(node.id, node);
      }
    }
    return map;
  }, [nodes]);

  const openSearch = useCallback(() => {
    if (disabled) return;
    setOpen(true);
    onOpenChange?.(true);
    if (mobileMode) {
      queueMicrotask(() => {
        inputRef.current?.focus();
      });
    } else {
      inputRef.current?.focus();
    }
  }, [disabled, mobileMode, onOpenChange]);

  const closeSearch = useCallback(
    (clearQuery = false) => {
      setOpen(false);
      onOpenChange?.(false);
      if (clearQuery) {
        setQuery("");
      }
      setActiveIndex(0);
      if (document.activeElement === inputRef.current) {
        inputRef.current?.blur();
      }
    },
    [onOpenChange],
  );

  // Programmatic close trigger (e.g. Android hardware/gesture back button)
  const lastCloseSignalRef = useRef<number>(closeSignal);
  useEffect(() => {
    if (closeSignal !== lastCloseSignalRef.current) {
      lastCloseSignalRef.current = closeSignal;
      if (open) {
        closeSearch(false);
      }
    }
  }, [closeSearch, closeSignal, open]);

  // P1-8: Auto-close SearchBar whenever disabled becomes true (e.g., Cmd/Ctrl+, opens SettingsModal)
  // so the document-level outside-click capture listener is torn down and never eats the first click.
  useEffect(() => {
    if (!disabled) {
      return;
    }
    clickInterceptorCleanupRef.current?.();
    clickInterceptorCleanupRef.current = null;
    if (open) {
      closeSearch(false);
    }
  }, [closeSearch, disabled, open]);

  // Global keyboard shortcuts: `/` (when not typing in an input) and `⌘K` / `Ctrl+K` (always)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (disabled || isImeComposingEvent(e)) {
        return;
      }
      const isCmdK = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k";
      if (isCmdK) {
        e.preventDefault();
        openSearch();
        return;
      }
      if (
        e.key === "/" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isEditableElement(e.target instanceof Element ? e.target : document.activeElement)
      ) {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, openSearch]);

  // Close dropdown on outside click and consume both pointerdown and the trailing click from
  // the same gesture so it NEVER passes through to an underlying button or canvas underneath.
  useEffect(() => {
    if (!open || mobileMode) {
      return;
    }
    const onOutsidePointerDown = (e: globalThis.PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        e.preventDefault();
        e.stopPropagation();
        clickInterceptorCleanupRef.current?.();
        let cleaned = false;
        const swallowTrailingClick = (clickEvent: MouseEvent) => {
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
          cleanupInterceptor();
        };
        const cleanupInterceptor = () => {
          if (cleaned) return;
          cleaned = true;
          window.removeEventListener("click", swallowTrailingClick, true);
          window.clearTimeout(timerId);
          if (clickInterceptorCleanupRef.current === cleanupInterceptor) {
            clickInterceptorCleanupRef.current = null;
          }
        };
        const timerId = window.setTimeout(cleanupInterceptor, 400);
        window.addEventListener("click", swallowTrailingClick, { capture: true, once: true });
        clickInterceptorCleanupRef.current = cleanupInterceptor;
        closeSearch(false);
      }
    };
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => window.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [closeSearch, mobileMode, open]);

  const trimmedQuery = query.trim();

  const sections = useMemo<readonly HitSection[]>(() => {
    if (!open || trimmedQuery.length === 0) {
      return [];
    }

    if (mode === "workspace" && activeWorkspaceId) {
      if (scope === "current") {
        const hits = searchIndex.search(trimmedQuery, {
          workspaceId: activeWorkspaceId,
          kinds: ["ai_branch", "note", "table", "timeline_task"],
          limit: MAX_RESULTS_DISPLAYED,
        });
        return hits.length > 0 ? [{ label: "当前画布", items: hits }] : [];
      }

      const allHits = searchIndex.search(trimmedQuery, {
        activeWorkspaceId,
        limit: MAX_RESULTS_DISPLAYED,
      });
      const currentWsHits = allHits.filter(
        (h) => h.entity === "node" && h.workspaceId === activeWorkspaceId,
      );
      const otherNodeHits = allHits.filter(
        (h) => h.entity === "node" && h.workspaceId !== activeWorkspaceId,
      );
      const workspaceHits = allHits.filter((h) => h.entity === "workspace");

      const out: HitSection[] = [];
      if (currentWsHits.length > 0) {
        out.push({ label: "当前画布", items: currentWsHits });
      }
      if (otherNodeHits.length > 0) {
        out.push({ label: "其他画布卡片", items: otherNodeHits });
      }
      if (workspaceHits.length > 0) {
        out.push({ label: "画布", items: workspaceHits });
      }
      return out;
    }

    // Home Atlas mode: grouped into 画布 + 卡片
    const rawHits = searchIndex.search(trimmedQuery, { limit: MAX_RESULTS_DISPLAYED });
    const workspaceHits = rawHits.filter((h) => h.entity === "workspace");
    const nodeHits = rawHits.filter((h) => h.entity === "node");
    const out: HitSection[] = [];
    if (workspaceHits.length > 0) {
      out.push({ label: "画布", items: workspaceHits });
    }
    if (nodeHits.length > 0) {
      out.push({ label: "卡片", items: nodeHits });
    }
    return out;
  }, [activeWorkspaceId, mode, open, scope, searchIndex, trimmedQuery]);

  const flatHits = useMemo(() => sections.flatMap((s) => s.items), [sections]);

  const clampedActiveIndex =
    flatHits.length === 0 ? -1 : Math.max(0, Math.min(activeIndex, flatHits.length - 1));

  const commitHit = useCallback(
    (hit: SearchDocumentHit) => {
      closeSearch(true);
      onSelectHit(hit);
    },
    [closeSearch, onSelectHit],
  );

  const showDropdown = open && (mobileMode || trimmedQuery.length > 0 || mode === "workspace");

  const resultsContent = showDropdown ? (
    <div
      className={`search-bar__dropdown ${mobileMode ? "search-bar__dropdown--mobile" : ""}`.trim()}
      role="listbox"
      aria-label="搜索结果"
      data-search-results
    >
      {mode === "workspace" ? (
        <div className="search-bar__scope" role="tablist" aria-label="搜索范围">
          <button
            type="button"
            role="tab"
            aria-selected={scope === "current"}
            className={`search-bar__scope-btn ${scope === "current" ? "is-active" : ""}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setScope("current");
              setActiveIndex(0);
            }}
          >
            当前画布
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === "all"}
            className={`search-bar__scope-btn ${scope === "all" ? "is-active" : ""}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setScope("all");
              setActiveIndex(0);
            }}
          >
            全部
          </button>
        </div>
      ) : null}

      {trimmedQuery.length === 0 ? (
        <div className="search-bar__empty">输入关键词搜索画布、卡片或表格内容</div>
      ) : flatHits.length === 0 ? (
        <div className="search-bar__empty">没有找到</div>
      ) : (
        (() => {
          let runningIdx = 0;
          return sections.map((section) => (
            <div key={section.label} className="search-bar__group">
              <div className="search-bar__group-title">{section.label}</div>
              {section.items.map((hit) => {
                const hitIdx = runningIdx;
                runningIdx += 1;
                const isActive = hitIdx === clampedActiveIndex;
                const showWorkspaceBadge =
                  hit.entity === "node" &&
                  (mode === "atlas" || hit.workspaceId !== activeWorkspaceId);
                const matchedNode = hit.entity === "node" ? nodeById.get(hit.id) : undefined;
                const hitHasAi = matchedNode ? hasAiAnswer(matchedNode) : hit.kind === "ai_branch";
                const hitStreaming = Boolean(
                  matchedNode &&
                    isNoteLikeKind(matchedNode.kind) &&
                    (matchedNode.aiMeta?.status === "streaming" ||
                      matchedNode.aiMeta?.status === "queued"),
                );
                const effectiveSnippetField = hit.snippetField ?? hit.matchedField;
                const showAnswerPrefix =
                  hit.entity === "node" && hitHasAi && effectiveSnippetField === "content";
                return (
                  <button
                    key={`${hit.entity}-${hit.id}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-search-hit-id={hit.id}
                    data-search-hit-entity={hit.entity}
                    className={`search-bar__hit ${isActive ? "is-active" : ""}`}
                    onMouseEnter={() => setActiveIndex(hitIdx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => commitHit(hit)}
                  >
                    <span className="search-bar__hit-glyph">
                      <CardKindGlyph
                        kind={hit.kind}
                        hasAiAnswer={hitHasAi}
                        streaming={hitStreaming}
                        size={10}
                        className="search-bar__glyph"
                      />
                    </span>
                    <span className="search-bar__hit-title">
                      {renderMatchedText(hit.title, hit.titleRanges)}
                    </span>
                    {showWorkspaceBadge ? (
                      <span className="search-bar__hit-ws">{hit.workspaceTitle}</span>
                    ) : null}
                    {hit.snippet.length > 0 ? (
                      <span className="search-bar__hit-snippet">
                        {showAnswerPrefix ? (
                          <span
                            className="search-bar__answer-prefix"
                            data-search-answer-prefix="true"
                          >
                            回答：
                          </span>
                        ) : null}
                        {renderMatchedText(hit.snippet, hit.snippetRanges)}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ));
        })()
      )}
    </div>
  ) : null;

  if (mobileMode) {
    return (
      <>
        <button
          type="button"
          className="hud__icon-btn mobile-topbar__btn"
          data-mobile-search-trigger="true"
          aria-label="搜索"
          aria-expanded={open}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={openSearch}
        >
          <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M10.5 10.5L14 14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>

        {open
          ? (() => {
              const overlay = (
                <div
                  ref={wrapRef}
                  className="search-bar search-bar--mobile-overlay is-open"
                  role="dialog"
                  aria-modal="true"
                  aria-label="搜索画布与卡片"
                  data-search-bar
                  data-mobile-search-overlay="true"
                  data-ui-overlay="true"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <div className="search-bar__mobile-head">
                    <div className="search-bar__field search-bar__field--mobile">
                      <svg
                        className="search-bar__icon"
                        viewBox="0 0 16 16"
                        width="16"
                        height="16"
                        aria-hidden="true"
                      >
                        <circle
                          cx="7"
                          cy="7"
                          r="4.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                        />
                        <path
                          d="M10.5 10.5L14 14"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        />
                      </svg>
                      <input
                        ref={inputRef}
                        type="search"
                        className="search-bar__input"
                        aria-label="搜索画布与卡片"
                        placeholder="搜索画布与卡片…"
                        autoComplete="off"
                        value={query}
                        onChange={(e) => {
                          if (disabled) return;
                          setQuery(e.target.value);
                          setActiveIndex(0);
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposingEvent(e)) {
                            return;
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            closeSearch(true);
                            return;
                          }
                          if (e.key === "ArrowDown" && flatHits.length > 0) {
                            e.preventDefault();
                            setActiveIndex((prev) => Math.min(prev + 1, flatHits.length - 1));
                            return;
                          }
                          if (e.key === "ArrowUp" && flatHits.length > 0) {
                            e.preventDefault();
                            setActiveIndex((prev) => Math.max(prev - 1, 0));
                            return;
                          }
                          if (e.key === "Enter" && clampedActiveIndex >= 0) {
                            const targetHit = flatHits[clampedActiveIndex];
                            if (targetHit) {
                              e.preventDefault();
                              e.stopPropagation();
                              commitHit(targetHit);
                            }
                          }
                        }}
                      />
                      {trimmedQuery.length > 0 ? (
                        <button
                          type="button"
                          className="search-bar__clear"
                          aria-label="清空搜索"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setQuery("");
                            setActiveIndex(0);
                            inputRef.current?.focus();
                          }}
                        >
                          ×
                        </button>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="search-bar__cancel-btn"
                      data-mobile-search-cancel="true"
                      onClick={() => closeSearch(true)}
                    >
                      取消
                    </button>
                  </div>
                  {resultsContent}
                </div>
              );
              return typeof document !== "undefined"
                ? createPortal(overlay, document.body)
                : overlay;
            })()
          : null}
      </>
    );
  }

  return (
    <div
      ref={wrapRef}
      className={`search-bar ${open ? "is-open" : ""}`}
      data-search-bar
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="search-bar__field">
        <svg
          className="search-bar__icon"
          viewBox="0 0 16 16"
          width="14"
          height="14"
          aria-hidden="true"
        >
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M10.5 10.5L14 14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
        <input
          ref={inputRef}
          type="search"
          className="search-bar__input"
          aria-label="搜索画布与卡片"
          placeholder="搜索"
          autoComplete="off"
          value={query}
          onFocus={() => {
            if (disabled) return;
            if (!open) {
              setOpen(true);
              onOpenChange?.(true);
            }
          }}
          onChange={(e) => {
            if (disabled) return;
            setQuery(e.target.value);
            setActiveIndex(0);
            if (!open) {
              setOpen(true);
              onOpenChange?.(true);
            }
          }}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) {
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeSearch(true);
              return;
            }
            if (e.key === "ArrowDown" && flatHits.length > 0) {
              e.preventDefault();
              setActiveIndex((prev) => Math.min(prev + 1, flatHits.length - 1));
              return;
            }
            if (e.key === "ArrowUp" && flatHits.length > 0) {
              e.preventDefault();
              setActiveIndex((prev) => Math.max(prev - 1, 0));
              return;
            }
            if (e.key === "Enter" && clampedActiveIndex >= 0) {
              const targetHit = flatHits[clampedActiveIndex];
              if (targetHit) {
                e.preventDefault();
                e.stopPropagation();
                commitHit(targetHit);
              }
            }
          }}
        />
        {!open && trimmedQuery.length === 0 ? (
          <kbd className="search-bar__kbd">/</kbd>
        ) : trimmedQuery.length > 0 ? (
          <button
            type="button"
            className="search-bar__clear"
            aria-label="清空搜索"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery("");
              setActiveIndex(0);
              inputRef.current?.focus();
            }}
          >
            ×
          </button>
        ) : null}
      </div>

      {resultsContent}
    </div>
  );
});
