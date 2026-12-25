import { type FormEvent, useEffect, useState } from "react";
import { formatServerHostLabel } from "../persistence/serverConfigStore.js";
import {
  formatPlatformDisplayName,
  getPlatformBridge,
  isNativeRuntime,
} from "../platform/index.js";
import {
  type AuthActionResult,
  type CloudAuthStatus,
  isCrossOriginApiBaseUrl,
  validateAndNormalizeApiBaseUrl,
} from "../sync/authClient.js";
import type { SyncEngineSnapshot } from "../sync/syncEngine.js";
import {
  deriveSyncVisualKind,
  formatSessionExpiryDate,
  formatSyncReadOnlySummary,
} from "./SyncStatusIndicator.js";

const USERNAME_PATTERN = /^[a-zA-Z0-9_.\-@]{2,64}$/;

export interface SyncSettingsContentProps {
  readonly active: boolean;
  readonly authStatus: CloudAuthStatus;
  readonly syncSnapshot: SyncEngineSnapshot | null;
  readonly pendingOutboxCount: number;
  readonly apiBaseUrl: string;
  readonly sessionExpiresAt?: number | null;
  readonly onChangeApiBaseUrl: (nextUrl: string) => {
    readonly ok: boolean;
    readonly error?: string;
    readonly value?: string;
  };
  readonly onReprobe: (overrideBaseUrl?: string) => Promise<CloudAuthStatus>;
  readonly onOpenAuthGate?: () => void;
  readonly onOpenNativeConnect?: (prefillUrl?: string) => void;
  readonly onUnbindServer?: (options?: { readonly clearLocalData?: boolean }) => Promise<void>;
  readonly onSetUsername: (username: string, currentPassword?: string) => Promise<AuthActionResult>;
  readonly onLogout: (options?: { readonly clearLocalData?: boolean }) => Promise<void>;
  readonly onChangePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<AuthActionResult>;
}

export function SyncSettingsContent({
  active,
  authStatus,
  syncSnapshot,
  pendingOutboxCount,
  apiBaseUrl,
  sessionExpiresAt = null,
  onChangeApiBaseUrl,
  onReprobe,
  onOpenAuthGate,
  onOpenNativeConnect,
  onUnbindServer,
  onSetUsername,
  onLogout,
  onChangePassword,
}: SyncSettingsContentProps) {
  const [showUsernameForm, setShowUsernameForm] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState(authStatus.username ?? "");
  const [usernameCurrentPassword, setUsernameCurrentPassword] = useState("");

  const [showChangePassword, setShowChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");

  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [clearLocalOnLogout, setClearLocalOnLogout] = useState(false);
  const [showUnbindConfirm, setShowUnbindConfirm] = useState(false);
  const [clearLocalOnUnbind, setClearLocalOnUnbind] = useState(false);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState(apiBaseUrl);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setUrlDraft(apiBaseUrl);
  }, [apiBaseUrl]);

  useEffect(() => {
    setUsernameDraft(authStatus.username ?? "");
  }, [authStatus.username]);

  useEffect(() => {
    if (!active) {
      setShowUsernameForm(false);
      setUsernameCurrentPassword("");
      setShowChangePassword(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      setShowLogoutConfirm(false);
      setClearLocalOnLogout(false);
      setShowUnbindConfirm(false);
      setClearLocalOnUnbind(false);
      setAdvancedOpen(false);
      setError(null);
      setNotice(null);
      setUrlDraft(apiBaseUrl);
    }
  }, [apiBaseUrl, active]);

  const isNative = isNativeRuntime();
  const bridge = isNative ? getPlatformBridge() : null;
  const statusText = formatSyncReadOnlySummary(authStatus, syncSnapshot, pendingOutboxCount);
  const visualKind = deriveSyncVisualKind(authStatus, syncSnapshot, pendingOutboxCount);
  const isSameOriginDeployed =
    !isNative && authStatus.reachable && !isCrossOriginApiBaseUrl(apiBaseUrl) && apiBaseUrl === "";
  const sameOriginDisplay =
    typeof window !== "undefined" && window.location?.origin ? window.location.origin : "同源部署";

  const handleSaveUsername = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmed = usernameDraft.trim();
    if (!USERNAME_PATTERN.test(trimmed)) {
      setError("账号需为 2–64 位字母、数字或 _ - . @");
      return;
    }
    if (authStatus.hasUsername && usernameCurrentPassword.length === 0) {
      setError("修改已有账号需输入当前密码");
      return;
    }
    setBusy(true);
    try {
      const res = await onSetUsername(
        trimmed,
        authStatus.hasUsername ? usernameCurrentPassword : undefined,
      );
      if (!res.ok) {
        setError(res.error ?? "更新账号失败");
      } else {
        setShowUsernameForm(false);
        setUsernameCurrentPassword("");
        setNotice("账号已更新");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新账号失败");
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
    if (confirmNewPassword.length === 0 || newPassword !== confirmNewPassword) {
      setError("请再次输入一致的新密码");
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
        setConfirmNewPassword("");
        setShowChangePassword(false);
        setNotice("密码已更新，模型 Key 已原子重加密，旧设备会话已吊销");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "修改密码失败");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmUnbind = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (onUnbindServer) {
        await onUnbindServer({ clearLocalData: clearLocalOnUnbind });
      } else {
        await onLogout({ clearLocalData: clearLocalOnUnbind });
        onChangeApiBaseUrl("");
      }
      setShowUnbindConfirm(false);
      setClearLocalOnUnbind(false);
      setNotice("已解绑云端服务器");
    } catch (err) {
      setError(err instanceof Error ? err.message : "解绑服务器失败");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmLogout = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await onLogout({ clearLocalData: clearLocalOnLogout });
      setShowLogoutConfirm(false);
      setClearLocalOnLogout(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "退出登录失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveWorkerUrl = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const validated = validateAndNormalizeApiBaseUrl(urlDraft);
    if (!validated.ok) {
      setError(validated.error);
      return;
    }
    const normalized = validated.value;
    const saved = onChangeApiBaseUrl(normalized);
    if (!saved.ok) {
      setError(saved.error ?? "无效的服务地址");
      return;
    }
    setUrlDraft(normalized);
    if (normalized === apiBaseUrl) {
      setBusy(true);
      try {
        await onReprobe(normalized);
      } catch (err) {
        setError(err instanceof Error ? err.message : "检测服务连接失败");
      } finally {
        setBusy(false);
      }
    }
  };

  const nativeDotClass =
    visualKind === "idle" || visualKind === "pending"
      ? "sync-dot sync-dot--solid"
      : visualKind === "syncing" || visualKind === "backoff"
        ? "sync-dot sync-dot--breathing"
        : visualKind === "error"
          ? "sync-dot sync-dot--dashed"
          : "sync-dot sync-dot--hollow";

  return (
    <div className="settings-pane__stack" data-sync-settings-pane="true">
      {isNative && bridge ? (
        <section className="settings-native-cloud" data-native-cloud-settings="true">
          <div className="settings-section-title">云端服务</div>
          <p className="drawer__desc">这台设备连接的部署。改动先存在本机，再自动同步。</p>

          <div className="settings-sync-rows">
            {/* 1. Server URL */}
            <div className="settings-sync-row settings-sync-row--stacked">
              <div className="settings-sync-row__info">
                <span className="settings-sync-row__label">服务器地址</span>
                <span className="settings-sync-row__sub" data-native-server-url="true">
                  {apiBaseUrl ? formatServerHostLabel(apiBaseUrl) : "未连接（仅本地）"}
                </span>
              </div>
              <button
                type="button"
                className="settings-inline-link"
                onClick={() => onOpenNativeConnect?.(apiBaseUrl)}
              >
                {apiBaseUrl ? "更换" : "连接"}
              </button>
            </div>

            {/* 2. Connection Status */}
            <div className="settings-sync-row settings-sync-row--stacked">
              <div className="settings-sync-row__info">
                <span className="settings-sync-row__label">连接状态</span>
                <span className="settings-sync-row__sub" data-sync-settings-status="true">
                  {authStatus.serverVersion
                    ? `${statusText} · 服务端 ${authStatus.serverVersion}`
                    : statusText}
                </span>
              </div>
              <i className={nativeDotClass} aria-hidden="true" />
            </div>

            {/* 3. Account */}
            <div className="settings-sync-row settings-sync-row--stacked">
              <div className="settings-sync-row__info">
                <span className="settings-sync-row__label">账号</span>
                <span className="settings-sync-row__sub">
                  {authStatus.authenticated
                    ? `${authStatus.username || "已登录"}${
                        sessionExpiresAt
                          ? ` · 本设备登录到 ${formatSessionExpiryDate(sessionExpiresAt)}`
                          : ""
                      }`
                    : "未登录"}
                </span>
              </div>
              <button
                type="button"
                className="settings-inline-link"
                onClick={() => onOpenNativeConnect?.(apiBaseUrl)}
              >
                {authStatus.authenticated ? "切换账号" : "登录"}
              </button>
            </div>

            {/* 4. Unbind Server */}
            {apiBaseUrl ? (
              <>
                <div className="settings-sync-row settings-sync-row--stacked">
                  <div className="settings-sync-row__info">
                    <span className="settings-sync-row__label">解绑服务器</span>
                    <span className="settings-sync-row__sub">
                      移除这台设备上的登录信息；可选择保留本机数据
                    </span>
                  </div>
                  <button
                    type="button"
                    className="settings-inline-link"
                    disabled={busy}
                    onClick={() => {
                      setShowUnbindConfirm((prev) => !prev);
                      setShowLogoutConfirm(false);
                      setError(null);
                      setNotice(null);
                    }}
                  >
                    解绑
                  </button>
                </div>

                {showUnbindConfirm ? (
                  <div
                    className="drawer__subform settings-logout-confirm"
                    data-unbind-confirm="true"
                  >
                    <p className="drawer__desc">
                      解绑将移除本机服务器地址与会话凭据（退出仅登出，解绑会忘记该服务器）。
                    </p>
                    <label className="drawer__check">
                      <input
                        type="checkbox"
                        checked={clearLocalOnUnbind}
                        onChange={(e) => setClearLocalOnUnbind(e.target.checked)}
                      />
                      <span>同时清除这台设备上的数据</span>
                    </label>
                    <div className="drawer__form-actions">
                      <button
                        type="button"
                        className="drawer__btn-ghost"
                        disabled={busy}
                        onClick={() => {
                          setShowUnbindConfirm(false);
                          setClearLocalOnUnbind(false);
                        }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="drawer__btn-primary"
                        disabled={busy}
                        onClick={() => void handleConfirmUnbind()}
                      >
                        确认解绑
                      </button>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}

            {/* 5. Logout */}
            {authStatus.authenticated ? (
              <div className="settings-sync-row">
                <span className="settings-sync-row__label">退出登录</span>
                <button
                  type="button"
                  className="settings-inline-link"
                  disabled={busy}
                  onClick={() => {
                    void (async () => {
                      setError(null);
                      setNotice(null);
                      setBusy(true);
                      try {
                        await onLogout({ clearLocalData: false });
                        setNotice("已退出登录，服务器地址已保留");
                      } catch (err) {
                        setError(err instanceof Error ? err.message : "退出登录失败");
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }}
                >
                  退出
                </button>
              </div>
            ) : null}

            {/* 6. Client Version */}
            <div className="settings-sync-row settings-sync-row--stacked">
              <div className="settings-sync-row__info">
                <span className="settings-sync-row__label">客户端版本</span>
                <span className="settings-sync-row__sub" data-native-client-version="true">
                  {bridge.appVersion} · {formatPlatformDisplayName(bridge.platform)}
                </span>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {!isNative ? (
        <p className="drawer__desc">登录后自动实时同步；模型 Key 在本机加密后才上传。</p>
      ) : null}

      {!isNative ? (
        <div className="settings-sync-rows">
          {/* Account Row */}
          <div className="settings-sync-row">
            <span className="settings-sync-row__label">账号</span>
            {authStatus.authenticated ? (
              <div className="settings-sync-row__value">
                <span>{authStatus.username ? authStatus.username : "未设置"}</span>
                <span className="settings-sync-row__sep" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  className="settings-inline-link"
                  onClick={() => {
                    setShowUsernameForm((prev) => !prev);
                    setError(null);
                    setNotice(null);
                  }}
                >
                  {authStatus.username ? "修改" : "设置"}
                </button>
              </div>
            ) : authStatus.reachable ? (
              <div className="settings-sync-row__value">
                <span>未登录</span>
                {onOpenAuthGate ? (
                  <>
                    <span className="settings-sync-row__sep" aria-hidden="true">
                      ·
                    </span>
                    <button type="button" className="settings-inline-link" onClick={onOpenAuthGate}>
                      {authStatus.initialized ? "登录" : "创建账号"}
                    </button>
                  </>
                ) : null}
              </div>
            ) : (
              <span className="settings-sync-row__muted">仅本地</span>
            )}
          </div>

          {authStatus.authenticated && showUsernameForm ? (
            <form className="drawer__subform" onSubmit={(e) => void handleSaveUsername(e)}>
              <input
                type="text"
                className="drawer__input"
                aria-label="新账号名"
                placeholder="2–64 位字母、数字或 _ - . @"
                value={usernameDraft}
                onChange={(e) => setUsernameDraft(e.target.value)}
                autoComplete="username"
              />
              {authStatus.hasUsername ? (
                <input
                  type="password"
                  className="drawer__input"
                  aria-label="当前密码（验证修改账号）"
                  placeholder="输入当前密码以确认修改"
                  value={usernameCurrentPassword}
                  onChange={(e) => setUsernameCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                />
              ) : null}
              <div className="drawer__form-actions">
                <button
                  type="button"
                  className="drawer__btn-ghost"
                  onClick={() => {
                    setShowUsernameForm(false);
                    setUsernameCurrentPassword("");
                  }}
                >
                  取消
                </button>
                <button type="submit" className="drawer__btn-primary" disabled={busy}>
                  保存账号
                </button>
              </div>
            </form>
          ) : null}

          {/* Read-only Sync Status Row */}
          <div className="settings-sync-row">
            <span className="settings-sync-row__label">同步状态</span>
            <span className="settings-sync-row__value" data-sync-settings-status="true">
              {statusText}
            </span>
          </div>

          {/* Password Row */}
          {authStatus.authenticated ? (
            <>
              <div className="settings-sync-row">
                <span className="settings-sync-row__label">密码</span>
                <button
                  type="button"
                  className="settings-inline-link"
                  onClick={() => {
                    setShowChangePassword((prev) => !prev);
                    setError(null);
                    setNotice(null);
                  }}
                >
                  修改密码
                </button>
              </div>

              {showChangePassword ? (
                <form className="drawer__subform" onSubmit={(e) => void handleChangePassword(e)}>
                  <input
                    type="password"
                    className="drawer__input"
                    aria-label="当前密码"
                    placeholder="当前密码"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    autoComplete="current-password"
                  />
                  <input
                    type="password"
                    className="drawer__input"
                    aria-label="新密码"
                    placeholder="新密码（至少 8 位）"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                  <input
                    type="password"
                    className="drawer__input"
                    aria-label="确认新密码"
                    placeholder="再次输入新密码"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                  <div className="drawer__form-actions">
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      onClick={() => setShowChangePassword(false)}
                    >
                      取消
                    </button>
                    <button type="submit" className="drawer__btn-primary" disabled={busy}>
                      确认修改密码
                    </button>
                  </div>
                </form>
              ) : null}

              {/* Logout Row */}
              <div className="settings-sync-row">
                <span className="settings-sync-row__label">退出登录</span>
                <button
                  type="button"
                  className="settings-inline-link"
                  disabled={busy}
                  onClick={() => {
                    setShowLogoutConfirm((prev) => !prev);
                    setError(null);
                    setNotice(null);
                  }}
                >
                  退出
                </button>
              </div>

              {showLogoutConfirm ? (
                <div className="drawer__subform settings-logout-confirm" data-logout-confirm="true">
                  <p className="drawer__desc">退出后将停止当前设备的云端同步并清除主密钥句柄。</p>
                  <label className="drawer__check">
                    <input
                      type="checkbox"
                      checked={clearLocalOnLogout}
                      onChange={(e) => setClearLocalOnLogout(e.target.checked)}
                    />
                    <span>同时清除这台设备上的数据</span>
                  </label>
                  <div className="drawer__form-actions">
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      disabled={busy}
                      onClick={() => {
                        setShowLogoutConfirm(false);
                        setClearLocalOnLogout(false);
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="drawer__btn-primary"
                      disabled={busy}
                      onClick={() => void handleConfirmLogout()}
                    >
                      确认退出
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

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

      {/* Collapsed-by-default Advanced section (Web only; Native uses Cloud Service section above) */}
      {!isNative ? (
        <section className="settings-advanced">
          <button
            type="button"
            className="settings-advanced__toggle"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((prev) => !prev)}
          >
            <span>{advancedOpen ? "▾ 高级" : "▸ 高级"}</span>
          </button>

          {advancedOpen ? (
            isSameOriginDeployed ? (
              <div className="settings-advanced__body">
                <div className="drawer__field">
                  <span className="drawer__label">服务地址（同源部署只读）</span>
                  <input
                    type="text"
                    className="drawer__input"
                    aria-label="服务地址"
                    value={sameOriginDisplay}
                    readOnly
                  />
                </div>
              </div>
            ) : (
              <form
                className="settings-advanced__body drawer__form"
                noValidate
                onSubmit={(e) => void handleSaveWorkerUrl(e)}
              >
                <label className="drawer__field">
                  <span className="drawer__label">服务地址（桌面端或跨站部署时填写）</span>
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
            )
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
