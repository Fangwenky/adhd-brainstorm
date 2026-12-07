import { type FormEvent, useState } from "react";
import type { AuthActionResult, CloudAuthStatus } from "../sync/authClient.js";
import type { SyncEngineSnapshot } from "../sync/syncEngine.js";

export interface SyncDrawerProps {
  readonly open: boolean;
  readonly authStatus: CloudAuthStatus;
  readonly syncSnapshot: SyncEngineSnapshot | null;
  readonly pendingOutboxCount: number;
  readonly apiBaseUrl: string;
  readonly onClose: () => void;
  readonly onChangeApiBaseUrl: (nextUrl: string) => void;
  readonly onReprobe: () => Promise<void>;
  readonly onSetupPassword: (password: string) => Promise<AuthActionResult>;
  readonly onLogin: (password: string) => Promise<AuthActionResult>;
  readonly onLogout: () => Promise<void>;
  readonly onChangePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<AuthActionResult>;
  readonly onSyncNow: () => Promise<void>;
}

function formatSyncStateLabel(
  authStatus: CloudAuthStatus,
  syncSnapshot: SyncEngineSnapshot | null,
  pendingOutboxCount: number,
): string {
  if (!authStatus.reachable) {
    return "本地离线";
  }
  if (!authStatus.initialized) {
    return "待初始化";
  }
  if (!authStatus.authenticated || syncSnapshot?.state === "auth_required") {
    return "需解锁";
  }
  if (
    syncSnapshot?.state === "pushing" ||
    syncSnapshot?.state === "pulling" ||
    syncSnapshot?.state === "full_resync"
  ) {
    return "同步中";
  }
  if (syncSnapshot?.state === "offline") {
    return "离线";
  }
  const pending = syncSnapshot ? syncSnapshot.pendingOutboxCount : pendingOutboxCount;
  if (pending > 0) {
    return `待同步 ${pending}`;
  }
  return "已同步";
}

export function getSyncMicroBadgeLabel(
  authStatus: CloudAuthStatus,
  syncSnapshot: SyncEngineSnapshot | null,
  pendingOutboxCount: number,
): string {
  if (!authStatus.reachable) {
    return "离线";
  }
  if (
    !authStatus.initialized ||
    !authStatus.authenticated ||
    syncSnapshot?.state === "auth_required"
  ) {
    return "需解锁";
  }
  if (
    syncSnapshot?.state === "pushing" ||
    syncSnapshot?.state === "pulling" ||
    syncSnapshot?.state === "full_resync"
  ) {
    return "同步中";
  }
  if (syncSnapshot?.state === "offline") {
    return "离线";
  }
  const pending = syncSnapshot ? syncSnapshot.pendingOutboxCount : pendingOutboxCount;
  if (pending > 0) {
    return `待同步 ${pending}`;
  }
  return "已同步";
}

export function SyncDrawer({
  open,
  authStatus,
  syncSnapshot,
  pendingOutboxCount,
  apiBaseUrl,
  onClose,
  onChangeApiBaseUrl,
  onReprobe,
  onSetupPassword,
  onLogin,
  onLogout,
  onChangePassword,
  onSyncNow,
}: SyncDrawerProps) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [urlDraft, setUrlDraft] = useState(apiBaseUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!open) {
    return null;
  }

  const statusLabel = formatSyncStateLabel(authStatus, syncSnapshot, pendingOutboxCount);

  const handleSetup = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (password.length < 8) {
      setError("主密码至少需要 8 位字符");
      return;
    }
    if (confirmPassword.length > 0 && password !== confirmPassword) {
      setError("两次输入的主密码不一致");
      return;
    }
    setBusy(true);
    try {
      const res = await onSetupPassword(password);
      if (!res.ok) {
        setError(res.error ?? "初始化主密码失败");
      } else {
        setPassword("");
        setConfirmPassword("");
        setNotice("主密码已设置，云端同步已启动");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!password) {
      setError("请输入个人主密码");
      return;
    }
    setBusy(true);
    try {
      const res = await onLogin(password);
      if (!res.ok) {
        setError(res.error ?? "密码验证失败");
      } else {
        setPassword("");
        setNotice("已解锁云端知识库");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!currentPassword || newPassword.length < 8) {
      setError("请填写当前密码，且新密码不少于 8 位");
      return;
    }
    setBusy(true);
    try {
      const res = await onChangePassword(currentPassword, newPassword);
      if (!res.ok) {
        setError(res.error ?? "修改密码失败");
      } else {
        setCurrentPassword("");
        setNewPassword("");
        setShowChangePassword(false);
        setNotice("主密码已更新，旧设备会话已吊销");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    setError(null);
    setBusy(true);
    try {
      await onSyncNow();
      setNotice("已完成一次云端同步");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveWorkerUrl = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    onChangeApiBaseUrl(urlDraft.trim());
    setBusy(true);
    try {
      await onReprobe();
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside
      className="drawer"
      role="dialog"
      aria-label="云端同步抽屉"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="drawer__header">
        <div className="drawer__title-row">
          <h2 className="drawer__title">云端同步</h2>
          <span className="drawer__badge">{statusLabel}</span>
        </div>
        <button type="button" className="drawer__close" onClick={onClose} aria-label="关闭同步抽屉">
          关闭
        </button>
      </div>

      {!authStatus.reachable ? (
        <section className="drawer__section">
          <p className="drawer__desc">
            当前运行在本地离线模式：所有画布编辑均实时保存在浏览器本地存储（IndexedDB），刷新不丢失。部署个人
            Cloudflare Worker + D1 后即可跨设备增量同步。
          </p>
        </section>
      ) : !authStatus.initialized ? (
        <form className="drawer__section drawer__form" onSubmit={(e) => void handleSetup(e)}>
          <div className="drawer__section-head">首次部署：设置个人主密码</div>
          <p className="drawer__desc">
            单主人私有实例鉴权（PBKDF2-SHA256 + HttpOnly Cookie），设置后自动开启 D1 增量同步。
          </p>
          <label className="drawer__field">
            <span className="drawer__label">个人主密码（至少 8 位）</span>
            <input
              type="password"
              className="drawer__input"
              aria-label="设置个人主密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="至少 8 位字符"
              autoComplete="new-password"
            />
          </label>
          <label className="drawer__field">
            <span className="drawer__label">确认主密码</span>
            <input
              type="password"
              className="drawer__input"
              aria-label="确认个人主密码"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="再次输入主密码"
              autoComplete="new-password"
            />
          </label>
          <button type="submit" className="drawer__btn-primary" disabled={busy}>
            {busy ? "初始化中…" : "设置主密码并开启同步"}
          </button>
        </form>
      ) : !authStatus.authenticated ? (
        <form className="drawer__section drawer__form" onSubmit={(e) => void handleLogin(e)}>
          <div className="drawer__section-head">解锁云端知识库</div>
          <p className="drawer__desc">输入个人主密码以连接你的 Cloudflare D1 增量同步服务。</p>
          <label className="drawer__field">
            <span className="drawer__label">个人主密码</span>
            <input
              type="password"
              className="drawer__input"
              aria-label="输入个人主密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入主密码…"
              autoComplete="current-password"
            />
          </label>
          <button type="submit" className="drawer__btn-primary" disabled={busy}>
            {busy ? "解锁中…" : "解锁云端知识库"}
          </button>
        </form>
      ) : (
        <section className="drawer__section">
          <div className="drawer__stats">
            <div className="drawer__stat-row">
              <span>同步状态</span>
              <strong>{statusLabel}</strong>
            </div>
            <div className="drawer__stat-row">
              <span>待推变更</span>
              <strong>{syncSnapshot ? syncSnapshot.pendingOutboxCount : pendingOutboxCount}</strong>
            </div>
            <div className="drawer__stat-row">
              <span>服务端游标</span>
              <strong>seq #{syncSnapshot?.cursor ?? 0}</strong>
            </div>
            {syncSnapshot?.lastSyncAt ? (
              <div className="drawer__stat-row">
                <span>上次同步</span>
                <strong>{new Date(syncSnapshot.lastSyncAt).toLocaleTimeString()}</strong>
              </div>
            ) : null}
          </div>

          <div className="drawer__form-actions">
            <button
              type="button"
              className="drawer__btn-primary"
              disabled={busy}
              onClick={() => void handleSync()}
            >
              立即同步
            </button>
            <button
              type="button"
              className="drawer__btn-ghost"
              onClick={() => setShowChangePassword((prev) => !prev)}
            >
              修改密码
            </button>
            <button
              type="button"
              className="drawer__btn-ghost"
              disabled={busy}
              onClick={() => void onLogout()}
            >
              退出登录
            </button>
          </div>

          {showChangePassword ? (
            <form className="drawer__subform" onSubmit={(e) => void handleChangePassword(e)}>
              <input
                type="password"
                className="drawer__input"
                aria-label="当前主密码"
                placeholder="当前主密码"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
              <input
                type="password"
                className="drawer__input"
                aria-label="新主密码"
                placeholder="新主密码（至少 8 位）"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <button type="submit" className="drawer__btn-primary" disabled={busy}>
                确认修改密码
              </button>
            </form>
          ) : null}
        </section>
      )}

      {error ? (
        <div className="drawer__error" role="alert">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="drawer__notice" role="status">
          {notice}
        </div>
      ) : null}

      <form className="drawer__section drawer__form" onSubmit={(e) => void handleSaveWorkerUrl(e)}>
        <div className="drawer__section-head">Worker 服务地址（可选）</div>
        <label className="drawer__field">
          <span className="drawer__label">留空默认同源访问（推荐单 Worker 部署）</span>
          <input
            type="url"
            className="drawer__input"
            aria-label="自定义 Worker API 地址"
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            placeholder="https://your-worker.workers.dev"
          />
        </label>
        <div className="drawer__form-actions">
          <button type="submit" className="drawer__btn-ghost" disabled={busy}>
            保存并检测连接
          </button>
        </div>
      </form>
    </aside>
  );
}
