import {
  type CanvasNode,
  type DerivedWorkspaceGroup,
  hasAiAnswer,
  isNoteLikeKind,
  type UserVisibleNodeKind,
  type Workspace,
} from "@adhd-brainstorm/shared";
import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useIsMobileViewport } from "../hooks/useIsMobileViewport.js";
import { CARD_KIND_META, CardKindGlyph, ORDERED_CARD_KINDS } from "./CardKindGlyph.js";
import { shouldDismissLeftDrawerSwipe } from "./mobileSheetGestures.js";

type LeftSidebarView = "groups" | "nodes";
type LeftSidebarKindFilter = "all" | UserVisibleNodeKind;

export interface LeftGroupSidebarProps {
  readonly open: boolean;
  readonly pinned: boolean;
  readonly mode: "atlas" | "workspace";
  readonly workspaces: readonly Workspace[];
  readonly workspaceCardCounts?: Readonly<Record<string, number>>;
  readonly groups: readonly DerivedWorkspaceGroup[];
  readonly nodes: readonly CanvasNode[];
  readonly activeNodeId: string | null;
  readonly isMobileViewport?: boolean;
  readonly inert?: boolean;
  readonly onClose?: () => void;
  readonly onTogglePin: () => void;
  readonly onHoverGroup: (memberIds: readonly string[] | null) => void;
  readonly onFocusGroup: (memberIds: readonly string[]) => void;
  readonly onFocusNode: (nodeId: string) => void;
  readonly onToggleNodeRoot: (nodeId: string) => void;
  readonly onFocusWorkspace: (workspaceId: string) => void;
}

function getNodeDisplayTitle(node: CanvasNode): string {
  const title = node.title.trim();
  if (title.length > 0) return title;
  if (isNoteLikeKind(node.kind)) {
    const prompt = (node.prompt ?? "").trim();
    if (prompt.length > 0) return prompt.split("\n")[0]?.trim() || prompt;
    return "自由笔记";
  }
  if (node.kind === "table") return "未命名表格";
  if (node.kind === "timeline_task") return "未命名时间线";
  return "未命名卡片";
}

function isNodeStreaming(node: CanvasNode): boolean {
  return (
    isNoteLikeKind(node.kind) &&
    (node.aiMeta?.status === "streaming" || node.aiMeta?.status === "queued")
  );
}

export const LeftGroupSidebar = memo(function LeftGroupSidebar({
  open,
  pinned,
  mode,
  workspaces,
  workspaceCardCounts,
  groups,
  nodes,
  activeNodeId,
  isMobileViewport: isMobileViewportProp,
  inert = false,
  onClose,
  onTogglePin,
  onHoverGroup,
  onFocusGroup,
  onFocusNode,
  onToggleNodeRoot,
  onFocusWorkspace,
}: LeftGroupSidebarProps) {
  const detectedMobile = useIsMobileViewport();
  const isMobile = isMobileViewportProp ?? detectedMobile;
  const [view, setView] = useState<LeftSidebarView>("groups");
  const [kindFilter, setKindFilter] = useState<LeftSidebarKindFilter>("all");
  const [foldedGroupKeys, setFoldedGroupKeys] = useState<ReadonlySet<string>>(() => new Set());

  const asideRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const drawerDragRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    dragging: boolean;
    samples: Array<{ readonly x: number; readonly t: number }>;
  } | null>(null);

  // Zero-per-frame-setState leftward swipe dismissal for mobile overlay drawer (NO left-edge swipe-right open!)
  useEffect(() => {
    if (!isMobile || !open || typeof window === "undefined") {
      return;
    }
    const onPointerMove = (e: globalThis.PointerEvent) => {
      const drag = drawerDragRef.current;
      const el = asideRef.current;
      if (!drag || !el || drag.pointerId !== e.pointerId) {
        return;
      }
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.dragging) {
        if (dx > 8 || Math.abs(dy) > Math.abs(dx) + 8) {
          drawerDragRef.current = null;
          return;
        }
        if (dx >= -8 || Math.abs(dx) <= Math.abs(dy)) {
          return;
        }
        drag.dragging = true;
        el.classList.add("is-drawer-dragging");
      }
      if (e.cancelable) {
        e.preventDefault();
      }
      const now = e.timeStamp > 0 ? e.timeStamp : performance.now();
      drag.samples.push({ x: e.clientX, t: now });
      if (drag.samples.length > 8) {
        drag.samples.shift();
      }
      el.style.transform = `translateX(${Math.min(0, Math.round(dx))}px)`;
    };

    const finishDrag = (e: globalThis.PointerEvent, cancelled: boolean) => {
      const drag = drawerDragRef.current;
      const el = asideRef.current;
      if (!drag || drag.pointerId !== e.pointerId) {
        return;
      }
      drawerDragRef.current = null;
      if (el) {
        el.classList.remove("is-drawer-dragging");
        el.style.transform = "";
      }
      if (!drag.dragging || cancelled) {
        return;
      }
      const now = e.timeStamp > 0 ? e.timeStamp : performance.now();
      drag.samples.push({ x: e.clientX, t: now });
      const dx = e.clientX - drag.startX;
      const first = drag.samples[0];
      const last = drag.samples[drag.samples.length - 1];
      let anchor = first ?? last;
      if (last) {
        const cutoff = now - 120;
        for (let i = drag.samples.length - 2; i >= 0; i -= 1) {
          const sample = drag.samples[i];
          if (!sample) continue;
          anchor = sample;
          if (sample.t <= cutoff) break;
        }
      }
      const dtMs = last && anchor ? last.t - anchor.t : 0;
      const velocityX = dtMs > 0 && last && anchor ? ((last.x - anchor.x) / dtMs) * 1000 : 0;
      if (shouldDismissLeftDrawerSwipe(dx, velocityX)) {
        onCloseRef.current?.();
      }
    };

    const onPointerUp = (e: globalThis.PointerEvent) => finishDrag(e, false);
    const onPointerCancel = (e: globalThis.PointerEvent) => finishDrag(e, true);

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      drawerDragRef.current = null;
      if (asideRef.current) {
        asideRef.current.classList.remove("is-drawer-dragging");
        asideRef.current.style.transform = "";
      }
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [isMobile, open]);

  const handleDrawerPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    e.stopPropagation();
    if (!isMobile || !open || e.button > 0 || drawerDragRef.current) {
      return;
    }
    const now = e.timeStamp > 0 ? e.timeStamp : performance.now();
    drawerDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      dragging: false,
      samples: [{ x: e.clientX, t: now }],
    };
  };

  const nodeById = useMemo(() => {
    const map = new Map<string, CanvasNode>();
    if (!open) return map;
    for (const node of nodes) {
      if (node.deletedAt === null) {
        map.set(node.id, node);
      }
    }
    return map;
  }, [nodes, open]);

  const spatiallySortedNodes = useMemo(() => {
    if (!open || mode !== "workspace" || view !== "nodes") return [];
    const active = nodes.filter(
      (n) =>
        n.deletedAt === null &&
        (kindFilter === "all" ||
          (kindFilter === "note" ? isNoteLikeKind(n.kind) : n.kind === kindFilter)),
    );
    active.sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return active;
  }, [kindFilter, mode, nodes, open, view]);

  const activeWorkspaces = useMemo(() => {
    if (!open) return [];
    return workspaces
      .filter((ws) => ws.deletedAt === null)
      .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }, [open, workspaces]);

  const toggleGroupFold = (groupKey: string) => {
    onHoverGroup(null);
    setFoldedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  };

  return (
    <>
      {isMobile && open ? (
        <button
          type="button"
          className="left-sidebar-scrim"
          data-left-sidebar-scrim="true"
          data-ui-overlay="true"
          aria-label="关闭侧边栏"
          tabIndex={-1}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onClose?.();
          }}
        />
      ) : null}
      <aside
        ref={asideRef}
        className={`side-panel left-sidebar ${open ? "is-open" : ""} ${pinned && !isMobile ? "is-pinned" : ""} ${isMobile ? "is-mobile-drawer" : ""}`.trim()}
        data-left-sidebar="true"
        data-left-sidebar-open={open ? "true" : "false"}
        data-left-sidebar-pinned={pinned && !isMobile ? "true" : "false"}
        data-mobile-drawer={isMobile ? "true" : undefined}
        data-ui-overlay="true"
        aria-label={mode === "atlas" ? "画布列表侧边栏" : "群与节点侧边栏"}
        inert={inert}
        aria-hidden={!open || inert}
        onPointerDown={handleDrawerPointerDown}
        onDoubleClick={(e) => e.stopPropagation()}
        onMouseLeave={() => onHoverGroup(null)}
      >
        {open ? (
          <>
            <div className="side-panel__head">
              {mode === "atlas" ? (
                <span className="side-panel__title">画布</span>
              ) : (
                <div className="seg-control" role="tablist" aria-label="左侧栏视图切换">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === "groups"}
                    className={`seg-control__btn ${view === "groups" ? "is-active" : ""}`}
                    onClick={() => {
                      onHoverGroup(null);
                      setView("groups");
                    }}
                  >
                    群
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === "nodes"}
                    className={`seg-control__btn ${view === "nodes" ? "is-active" : ""}`}
                    onClick={() => {
                      onHoverGroup(null);
                      setView("nodes");
                    }}
                  >
                    节点
                  </button>
                </div>
              )}
              <span className="side-panel__spacer" />
              {!isMobile ? (
                <button
                  type="button"
                  className={`hud__icon-btn left-sidebar__pin-btn ${pinned ? "is-active" : ""}`}
                  data-left-sidebar-pin="true"
                  aria-label={pinned ? "取消固定侧边栏" : "固定侧边栏"}
                  aria-pressed={pinned}
                  title={pinned ? "取消固定" : "图钉固定"}
                  onClick={onTogglePin}
                >
                  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                    <path
                      d="M6 2h4l-.5 4 2.5 2.5H4L6.5 6z"
                      fill={pinned ? "currentColor" : "none"}
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M8 8.5V14"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              ) : (
                <button
                  type="button"
                  className="hud__icon-btn left-sidebar__close-btn"
                  aria-label="关闭侧边栏"
                  onClick={() => onClose?.()}
                >
                  ×
                </button>
              )}
            </div>

            <div className="side-panel__body left-sidebar__body">
              {mode === "atlas" ? (
                activeWorkspaces.length === 0 ? (
                  <div className="left-sidebar__empty">暂无画布</div>
                ) : (
                  <ul className="left-sidebar__list" aria-label="全部画布列表">
                    {activeWorkspaces.map((ws) => {
                      const count = workspaceCardCounts?.[ws.id] ?? ws.cardCount;
                      const summarySnippet = ws.summary.trim();
                      return (
                        <li key={ws.id}>
                          <button
                            type="button"
                            className="left-sidebar__ws-row"
                            data-left-ws-row={ws.id}
                            onClick={() => {
                              onFocusWorkspace(ws.id);
                              if (isMobile) onClose?.();
                            }}
                          >
                            <div className="left-sidebar__ws-main">
                              <CardKindGlyph kind="workspace" size={11} />
                              <span className="left-sidebar__row-title">
                                {ws.title || "未命名画布"}
                              </span>
                              <span className="left-sidebar__count">{count}</span>
                            </div>
                            {summarySnippet.length > 0 ? (
                              <div className="left-sidebar__ws-summary">{summarySnippet}</div>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )
              ) : view === "groups" ? (
                groups.length === 0 ? (
                  <div className="left-sidebar__empty">当前画布暂无卡片</div>
                ) : (
                  <div className="left-sidebar__groups" role="tree" aria-label="画布群列表">
                    {groups.map((group) => {
                      const isFolded = foldedGroupKeys.has(group.groupKey);
                      const isRooted = group.kind === "rooted";
                      const isProvisional = !isRooted && group.isProvisionalName;
                      return (
                        <div
                          key={group.groupKey}
                          className={`left-sidebar__group ${isFolded ? "is-folded" : ""}`}
                          data-group-key={group.groupKey}
                          data-group-kind={group.kind}
                        >
                          <div className="left-sidebar__group-row">
                            <button
                              type="button"
                              className="left-sidebar__chev-btn"
                              aria-label={
                                isFolded ? `展开群 ${group.title}` : `折叠群 ${group.title}`
                              }
                              aria-expanded={!isFolded}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleGroupFold(group.groupKey);
                              }}
                            >
                              <span className="left-sidebar__chev" aria-hidden="true">
                                ▾
                              </span>
                            </button>
                            <button
                              type="button"
                              className="left-sidebar__group-focus"
                              data-group-row={group.groupKey}
                              onMouseEnter={() => onHoverGroup(group.memberIds)}
                              onMouseLeave={() => onHoverGroup(null)}
                              onClick={() => {
                                onFocusGroup(group.memberIds);
                                if (isMobile) onClose?.();
                              }}
                            >
                              {isRooted ? (
                                <span
                                  className="left-sidebar__root-diamond"
                                  data-group-root-diamond="true"
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span
                                className={`left-sidebar__group-title ${isProvisional ? "is-provisional" : ""}`}
                                title={isProvisional ? "暂以最先创建的节点命名" : group.title}
                              >
                                {group.title}
                              </span>
                              <span className="left-sidebar__count">{group.memberIds.length}</span>
                            </button>
                          </div>

                          {!isFolded ? (
                            <div className="left-sidebar__members">
                              {group.memberIds.map((memberId) => {
                                const node = nodeById.get(memberId);
                                if (!node) return null;
                                const label = getNodeDisplayTitle(node);
                                const isCurrent = activeNodeId === node.id;
                                return (
                                  <div
                                    key={node.id}
                                    className={`left-sidebar__node-row is-indented ${isCurrent ? "is-active" : ""}`}
                                    data-left-node-row={node.id}
                                  >
                                    <button
                                      type="button"
                                      className="left-sidebar__node-focus"
                                      onMouseEnter={() => onHoverGroup([node.id])}
                                      onMouseLeave={() => onHoverGroup(null)}
                                      onClick={() => {
                                        onFocusNode(node.id);
                                        if (isMobile) onClose?.();
                                      }}
                                    >
                                      <CardKindGlyph
                                        kind={node.kind}
                                        hasAiAnswer={hasAiAnswer(node)}
                                        streaming={isNodeStreaming(node)}
                                        size={10}
                                      />
                                      {node.isRoot ? (
                                        <span
                                          className="left-sidebar__root-diamond"
                                          data-node-root-diamond={node.id}
                                          aria-hidden="true"
                                        />
                                      ) : null}
                                      <span className="left-sidebar__row-title">{label}</span>
                                    </button>
                                    <button
                                      type="button"
                                      className={`left-sidebar__root-toggle ${node.isRoot ? "is-root" : ""}`}
                                      data-left-toggle-root={node.id}
                                      aria-label={
                                        node.isRoot ? `取消根节点 ${label}` : `设为根节点 ${label}`
                                      }
                                      aria-pressed={node.isRoot}
                                      title={node.isRoot ? "取消根节点" : "设为根节点"}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onToggleNodeRoot(node.id);
                                      }}
                                    >
                                      <span
                                        className="left-sidebar__root-toggle-icon"
                                        aria-hidden="true"
                                      />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <div className="left-sidebar__flat-view">
                  <fieldset
                    className="left-sidebar__filters unstyled-fieldset"
                    aria-label="按卡片类型筛选"
                  >
                    <button
                      type="button"
                      className={`left-sidebar__filter-pill ${kindFilter === "all" ? "is-active" : ""}`}
                      onClick={() => {
                        onHoverGroup(null);
                        setKindFilter("all");
                      }}
                    >
                      全部
                    </button>
                    {ORDERED_CARD_KINDS.map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        className={`left-sidebar__filter-pill ${kindFilter === kind ? "is-active" : ""}`}
                        onClick={() => {
                          onHoverGroup(null);
                          setKindFilter(kind);
                        }}
                      >
                        {CARD_KIND_META[kind].shortLabel}
                      </button>
                    ))}
                  </fieldset>

                  {spatiallySortedNodes.length === 0 ? (
                    <div className="left-sidebar__empty">没有符合条件的卡片</div>
                  ) : (
                    <ul className="left-sidebar__list" aria-label="节点平铺列表">
                      {spatiallySortedNodes.map((node) => {
                        const label = getNodeDisplayTitle(node);
                        const isCurrent = activeNodeId === node.id;
                        return (
                          <li
                            key={node.id}
                            className={`left-sidebar__node-row ${isCurrent ? "is-active" : ""}`}
                            data-left-node-row={node.id}
                          >
                            <button
                              type="button"
                              className="left-sidebar__node-focus"
                              onMouseEnter={() => onHoverGroup([node.id])}
                              onMouseLeave={() => onHoverGroup(null)}
                              onClick={() => {
                                onFocusNode(node.id);
                                if (isMobile) onClose?.();
                              }}
                            >
                              <CardKindGlyph
                                kind={node.kind}
                                hasAiAnswer={hasAiAnswer(node)}
                                streaming={isNodeStreaming(node)}
                                size={10}
                              />
                              {node.isRoot ? (
                                <span
                                  className="left-sidebar__root-diamond"
                                  data-node-root-diamond={node.id}
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span className="left-sidebar__row-title">{label}</span>
                            </button>
                            <button
                              type="button"
                              className={`left-sidebar__root-toggle ${node.isRoot ? "is-root" : ""}`}
                              data-left-toggle-root={node.id}
                              aria-label={
                                node.isRoot ? `取消根节点 ${label}` : `设为根节点 ${label}`
                              }
                              aria-pressed={node.isRoot}
                              title={node.isRoot ? "取消根节点" : "设为根节点"}
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleNodeRoot(node.id);
                              }}
                            >
                              <span className="left-sidebar__root-toggle-icon" aria-hidden="true" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </>
        ) : null}
      </aside>
    </>
  );
});
