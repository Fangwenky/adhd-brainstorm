import { memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SyncNowResult } from "../hooks/useCloudAndModelRuntime.js";
import { isNativeRuntime } from "../platform/index.js";
import type { CloudAuthStatus } from "../sync/authClient.js";
import type { SyncEngineSnapshot } from "../sync/syncEngine.js";

export interface SyncStatusIndicatorProps {
  readonly authStatus: CloudAuthStatus;
  readonly syncSnapshot: SyncEngineSnapshot | null;
  readonly pendingOutboxCount: number;
  readonly localTrialDismissed?: boolean;
  readonly inspectorOpen?: boolean;
  readonly readingPanelOpen?: boolean;
  readonly mobileCompact?: boolean;
  readonly inert?: boolean;
  readonly sessionExpiresAt: number | null;
  readonly labelDelayMs?: number;
  readonly onOpenAuthGate: () => void;
  readonly onOpenSyncSettings: () => void;
  readonly onRetrySync: () => Promise<SyncNowResult>;
  readonly onPopoverOpenChange?: (open: boolean) => void;
  readonly popoverCloseSignal?: number;
}

export type SyncVisualKind =
  | "idle"
  | "syncing"
  | "pending"
  | "offline"
  | "backoff"
  | "auth_required"
  | "error"
  | "local_only";

export function formatSyncClock(timestamp: number | null): string {
  if (!timestamp || !Number.isFinite(timestamp)) {
    return "刚刚";
  }
  const deltaMs = Date.now() - timestamp;
  if (deltaMs >= 0 && deltaMs < 60_000) {
    return "刚刚";
  }
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatSessionExpiryDate(timestamp: number | null): string {
  if (!timestamp || !Number.isFinite(timestamp)) {
    return "—";
  }
  const d = new Date(timestamp);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function deriveSyncVisualKind(
  authStatus: CloudAuthStatus,
  syncSnapshot: SyncEngineSnapshot | null,
  pendingOutboxCount: number,
  localTrialDismissed = false,
): SyncVisualKind {
  if (!authStatus.reachable) {
    if (syncSnapshot?.state === "offline") {
      return "offline";
    }
    return "local_only";
  }
  if (
    !authStatus.initialized ||
    !authStatus.authenticated ||
    syncSnapshot?.state === "auth_required" ||
    (localTrialDismissed && !authStatus.authenticated)
  ) {
    return "auth_required";
  }
  const state = syncSnapshot?.state ?? "idle";
  if (state === "offline") {
    return "offline";
  }
  if (state === "backoff") {
    return "backoff";
  }
  if (state === "pushing" || state === "pulling" || state === "full_resync") {
    return "syncing";
  }
  if (syncSnapshot?.lastError) {
    return "error";
  }
  const pending = syncSnapshot ? syncSnapshot.pendingOutboxCount : pendingOutboxCount;
  if (pending > 0) {
    return "pending";
  }
  return "idle";
}

export function formatSyncReadOnlySummary(
  authStatus: CloudAuthStatus,
  syncSnapshot: SyncEngineSnapshot | null,
  pendingOutboxCount: number,
): string {
  const kind = deriveSyncVisualKind(authStatus, syncSnapshot, pendingOutboxCount);
  const pending = syncSnapshot ? syncSnapshot.pendingOutboxCount : pendingOutboxCount;
  switch (kind) {
    case "local_only":
      return "仅保存在本机";
    case "auth_required":
      return "未登录";
    case "offline":
      return pending > 0 ? `离线，恢复后自动同步 · ${pending} 项待同步` : "离线，恢复后自动同步";
    case "backoff":
      return "重新连接中…";
    case "syncing":
      return "同步中…";
    case "error":
      return `同步出错 · ${syncSnapshot?.lastError ?? "请重试"}`;
    case "pending":
      return `待同步 ${pending}`;
    case "idle":
      return `已同步 · ${formatSyncClock(syncSnapshot?.lastSyncAt ?? null)}`;
  }
}

export const SyncStatusIndicator = memo(function SyncStatusIndicator({
  authStatus,
  syncSnapshot,
  pendingOutboxCount,
  localTrialDismissed = false,
  inspectorOpen = false,
  readingPanelOpen = false,
  mobileCompact = false,
  inert = false,
  sessionExpiresAt,
  labelDelayMs = 800,
  onOpenAuthGate,
  onOpenSyncSettings,
  onRetrySync,
  onPopoverOpenChange,
  popoverCloseSignal = 0,
}: SyncStatusIndicatorProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [syncingLabelVisible, setSyncingLabelVisible] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const retryingRef = useRef(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const clickInterceptorCleanupRef = useRef<(() => void) | null>(null);
  const lastPopoverCloseSignalRef = useRef<number>(popoverCloseSignal);

  useEffect(() => {
    onPopoverOpenChange?.(popoverOpen && !inert);
    return () => {
      onPopoverOpenChange?.(false);
    };
  }, [inert, onPopoverOpenChange, popoverOpen]);

  useEffect(() => {
    if (!inert) {
      return;
    }
    clickInterceptorCleanupRef.current?.();
    clickInterceptorCleanupRef.current = null;
    setPopoverOpen(false);
  }, [inert]);

  useEffect(() => {
    if (popoverCloseSignal !== lastPopoverCloseSignalRef.current) {
      lastPopoverCloseSignalRef.current = popoverCloseSignal;
      if (popoverOpen) {
        setPopoverOpen(false);
      }
    }
  }, [popoverCloseSignal, popoverOpen]);

  useEffect(() => {
    return () => {
      clickInterceptorCleanupRef.current?.();
      clickInterceptorCleanupRef.current = null;
    };
  }, []);

  const visualKind = deriveSyncVisualKind(
    authStatus,
    syncSnapshot,
    pendingOutboxCount,
    localTrialDismissed,
  );
  const pending = syncSnapshot ? syncSnapshot.pendingOutboxCount : pendingOutboxCount;

  // Designer §2.1: ONLY reveal "同步中…" if active sync lasts > 800ms
  useEffect(() => {
    if (visualKind !== "syncing") {
      setSyncingLabelVisible(false);
      return;
    }
    setSyncingLabelVisible(false);
    const timer = setTimeout(() => {
      setSyncingLabelVisible(true);
    }, labelDelayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [labelDelayMs, visualKind]);

  // P1-10: Close popover on outside click and consume BOTH pointerdown and the trailing capture-phase
  // click so outside clicks NEVER leak through to trigger Atlas dive or card selection/drag underneath.
  useEffect(() => {
    if (!popoverOpen || inert) {
      return;
    }
    const handleOutside = (ev: globalThis.PointerEvent) => {
      const target = ev.target as Node | null;
      const insideTrigger = Boolean(target && wrapRef.current?.contains(target));
      const insidePopover = Boolean(target && popoverRef.current?.contains(target));
      if (!insideTrigger && !insidePopover) {
        ev.preventDefault();
        ev.stopPropagation();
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
        setPopoverOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) {
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setPopoverOpen(false);
      }
    };
    window.addEventListener("pointerdown", handleOutside, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      window.removeEventListener("pointerdown", handleOutside, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [inert, popoverOpen]);

  // Close popover if status transitions to local_only or auth_required
  useEffect(() => {
    if (visualKind === "local_only" || visualKind === "auth_required") {
      setPopoverOpen(false);
    }
  }, [visualKind]);

  const triggerRetry = () => {
    if (retryingRef.current) {
      return;
    }
    retryingRef.current = true;
    setRetrying(true);
    void onRetrySync().finally(() => {
      retryingRef.current = false;
      setRetrying(false);
    });
  };

  if (visualKind === "local_only") {
    if (isNativeRuntime()) {
      return (
        <div
          className={`hud hud--sync ${inspectorOpen ? "is-inspector-open" : ""} ${readingPanelOpen ? "is-reading-open" : ""} ${mobileCompact ? "is-mobile-compact" : ""}`.trim()}
          data-sync-indicator="local_only"
          data-mobile-compact={mobileCompact ? "true" : undefined}
          data-ui-overlay="true"
          inert={inert}
          aria-hidden={inert || undefined}
        >
          <button
            type="button"
            className={`sync-pill has-label is-bordered ${mobileCompact ? "is-mobile-compact" : ""}`.trim()}
            aria-label="仅本地 · 连接云端"
            title="仅本地 · 点击连接云端"
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={() => {
              if (!inert) {
                onOpenAuthGate();
              }
            }}
          >
            <i className="sync-dot sync-dot--hollow" aria-hidden="true" />
            <span className="sync-pill__label">仅本地</span>
          </button>
        </div>
      );
    }
    return (
      <div
        className={`hud hud--sync ${inspectorOpen ? "is-inspector-open" : ""} ${readingPanelOpen ? "is-reading-open" : ""} ${mobileCompact ? "is-mobile-compact" : ""}`.trim()}
        data-sync-indicator="local_only"
        data-mobile-compact={mobileCompact ? "true" : undefined}
        data-ui-overlay="true"
        title="仅保存在本机"
        inert={inert}
        aria-hidden={inert || undefined}
      >
        <span
          className={`sync-pill sync-pill--static ${mobileCompact ? "is-mobile-compact" : ""}`.trim()}
          title="仅保存在本机"
        >
          <i className="sync-dot sync-dot--hollow" aria-hidden="true" />
        </span>
      </div>
    );
  }

  const handlePillClick = () => {
    if (inert) {
      return;
    }
    if (visualKind === "auth_required") {
      onOpenAuthGate();
      return;
    }
    if (visualKind === "error") {
      setPopoverOpen(true);
      triggerRetry();
      return;
    }
    setPopoverOpen((prev) => !prev);
  };

  let pillText: string | null = null;
  let tooltip = "";
  let dotClass = "sync-dot sync-dot--solid";
  let isBordered = false;

  switch (visualKind) {
    case "idle":
      tooltip = `已同步 · ${formatSyncClock(syncSnapshot?.lastSyncAt ?? null)}`;
      dotClass = "sync-dot sync-dot--solid";
      break;
    case "syncing":
      tooltip = "同步中…";
      dotClass = "sync-dot sync-dot--breathing";
      pillText = mobileCompact ? null : syncingLabelVisible ? "同步中…" : null;
      break;
    case "pending":
      tooltip = `待同步 ${pending}`;
      dotClass = "sync-dot sync-dot--solid";
      pillText = mobileCompact ? null : `待同步 ${pending}`;
      break;
    case "offline":
      tooltip = pending > 0 ? `离线，恢复后自动同步 · ${pending} 项待同步` : "离线，恢复后自动同步";
      pillText = mobileCompact ? "离线" : tooltip;
      dotClass = "sync-dot sync-dot--hollow";
      isBordered = mobileCompact;
      break;
    case "backoff":
      tooltip = "重新连接中…";
      pillText = mobileCompact ? null : tooltip;
      dotClass = "sync-dot sync-dot--breathing";
      break;
    case "auth_required":
      tooltip = "未登录 · 点击登录";
      pillText = mobileCompact ? "登录" : tooltip;
      dotClass = "sync-dot sync-dot--hollow";
      isBordered = true;
      break;
    case "error":
      tooltip = syncSnapshot?.lastError ?? "同步出错 · 点击重试";
      pillText = mobileCompact ? "出错" : "同步出错 · 点击重试";
      dotClass = "sync-dot sync-dot--dashed";
      isBordered = true;
      break;
  }

  const popoverStatusLine =
    visualKind === "idle"
      ? `已同步 · 上次 ${formatSyncClock(syncSnapshot?.lastSyncAt ?? null)}`
      : visualKind === "error"
        ? `同步出错 · ${syncSnapshot?.lastError ?? "连接失败"}`
        : visualKind === "offline"
          ? "离线，恢复后自动同步"
          : visualKind === "backoff"
            ? "重新连接中…"
            : visualKind === "syncing"
              ? "同步中…"
              : `待同步 ${pending} 项`;

  return (
    <div
      ref={wrapRef}
      className={`hud hud--sync ${inspectorOpen ? "is-inspector-open" : ""} ${readingPanelOpen ? "is-reading-open" : ""} ${mobileCompact ? "is-mobile-compact" : ""}`.trim()}
      data-sync-indicator={visualKind}
      data-mobile-compact={mobileCompact ? "true" : undefined}
      data-ui-overlay="true"
      inert={inert}
      aria-hidden={inert || undefined}
    >
      <button
        type="button"
        className={`sync-pill ${isBordered ? "is-bordered" : ""} ${pillText ? "has-label" : ""} ${mobileCompact ? "is-mobile-compact" : ""}`.trim()}
        aria-label={pillText ?? tooltip}
        title={tooltip}
        aria-haspopup={visualKind === "auth_required" ? "dialog" : "true"}
        aria-expanded={visualKind === "auth_required" ? undefined : popoverOpen}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={handlePillClick}
      >
        {mobileCompact && pillText ? (
          <span className="sync-pill__compact-badge" data-sync-compact-pill="true">
            {pillText}
          </span>
        ) : (
          <>
            <i className={dotClass} aria-hidden="true" />
            {pillText ? <span className="sync-pill__label">{pillText}</span> : null}
          </>
        )}
      </button>

      {popoverOpen && !inert
        ? (() => {
            const popoverEl = (
              <div
                ref={popoverRef}
                className={`sync-popover ${mobileCompact ? "is-mobile-compact" : ""}`.trim()}
                role="dialog"
                aria-label="同步状态详情"
                data-sync-popover="true"
                data-ui-overlay="true"
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <div className="sync-popover__head">
                  <div className="sync-popover__user">{authStatus.username || "未设置账号"}</div>
                  <div className="sync-popover__status">{popoverStatusLine}</div>
                </div>

                <div className="sync-popover__rows">
                  {visualKind === "error" ? (
                    <button
                      type="button"
                      className="sync-popover__row sync-popover__row--action"
                      disabled={retrying}
                      onClick={() => {
                        triggerRetry();
                      }}
                    >
                      <span>{retrying ? "正在重试…" : "重试"}</span>
                      <span className="sync-popover__arrow" aria-hidden="true">
                        ↻
                      </span>
                    </button>
                  ) : null}

                  <div className="sync-popover__row">
                    <span>待同步</span>
                    <strong>{pending} 项</strong>
                  </div>

                  <div className="sync-popover__row">
                    <span>本设备登录至</span>
                    <strong>{formatSessionExpiryDate(sessionExpiresAt)}</strong>
                  </div>

                  <button
                    type="button"
                    className="sync-popover__row sync-popover__row--action"
                    onClick={() => {
                      setPopoverOpen(false);
                      onOpenSyncSettings();
                    }}
                  >
                    <span>同步设置</span>
                    <span className="sync-popover__arrow" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </div>
              </div>
            );
            return mobileCompact && typeof document !== "undefined"
              ? createPortal(popoverEl, document.body)
              : popoverEl;
          })()
        : null}
    </div>
  );
});
