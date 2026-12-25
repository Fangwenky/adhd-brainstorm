import { isDesktopNativeRuntime } from "../platform/index.js";

export interface NativeCloseSyncDialogProps {
  readonly open: boolean;
  readonly pendingCount: number;
  readonly initialPendingCount: number;
  readonly statusText?: string | null;
  readonly onCloseImmediately: () => void;
  readonly onWaitForSync: () => void;
}

export function NativeCloseSyncDialog({
  open,
  pendingCount,
  initialPendingCount,
  statusText = null,
  onCloseImmediately,
  onWaitForSync,
}: NativeCloseSyncDialogProps) {
  if (!open || !isDesktopNativeRuntime()) {
    return null;
  }

  const total = Math.max(1, initialPendingCount, pendingCount);
  const completed = Math.max(0, total - pendingCount);
  const progressPct = Math.min(100, Math.max(12, Math.round((completed / total) * 100)));

  return (
    <div className="native-modal-scrim" data-native-close-sync-dialog="true" data-ui-overlay="true">
      <div
        className="native-modal-card native-close-sync"
        role="dialog"
        aria-modal="true"
        aria-label={`正在同步 ${pendingCount} 项改动`}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <h2 className="native-modal-card__title">正在同步 {pendingCount} 项改动</h2>
        <div
          className="native-close-sync__progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPct}
        >
          <div className="native-close-sync__progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
        <p className="native-modal-card__desc">
          完成后会自动关闭窗口。改动已经保存在这台设备上，现在关闭也不会丢失，下次打开会继续同步。
        </p>
        {statusText ? (
          <p className="native-modal-card__desc" role="status" data-close-sync-status="true">
            {statusText}
          </p>
        ) : null}
        <div className="native-modal-card__actions">
          <button
            type="button"
            className="native-btn native-btn--outline"
            onClick={onCloseImmediately}
          >
            立即关闭
          </button>
          <button type="button" className="native-btn native-btn--primary" onClick={onWaitForSync}>
            等待同步
          </button>
        </div>
      </div>
    </div>
  );
}
