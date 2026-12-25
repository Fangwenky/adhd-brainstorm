import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  formatServerHostLabel,
  normalizeServerUrlInput,
} from "../persistence/serverConfigStore.js";
import {
  formatPlatformDisplayName,
  getPlatformBridge,
  isNativeRuntime,
} from "../platform/index.js";
import {
  type AuthActionResult,
  type CloudAuthStatus,
  probeCloudAuthStatus,
} from "../sync/authClient.js";

export const DEPLOY_DOCS_URL = "https://github.com/Fangwenky/adhd-brainstorm#deployment";
const PROBE_DEBOUNCE_MS = 600;
const USERNAME_PATTERN = /^[a-zA-Z0-9_.\-@]{2,64}$/;

export type NativeProbeState =
  | { readonly kind: "idle" }
  | { readonly kind: "probing"; readonly url: string }
  | {
      readonly kind: "found_with_account";
      readonly url: string;
      readonly version: string | null;
    }
  | {
      readonly kind: "found_password_only";
      readonly url: string;
      readonly version: string | null;
    }
  | {
      readonly kind: "uninitialized";
      readonly url: string;
      readonly version: string | null;
    }
  | {
      readonly kind: "not_found";
      readonly url: string;
      readonly reason?: string;
    };

export interface NativeConnectGateProps {
  readonly open: boolean;
  readonly dismissible?: boolean;
  readonly initialUrl?: string;
  readonly recentServerUrls: readonly string[];
  readonly fetchImpl?: typeof fetch;
  readonly onRemoveRecentUrl?: (url: string) => void;
  readonly onConnectLogin: (
    baseUrl: string,
    password: string,
    username?: string,
  ) => Promise<AuthActionResult>;
  readonly onConnectSetup: (
    baseUrl: string,
    password: string,
    username?: string,
  ) => Promise<AuthActionResult>;
  readonly onContinueOffline: () => void;
  readonly onClose?: () => void;
}

function classifyProbeStatus(url: string, status: CloudAuthStatus): NativeProbeState {
  if (!status.reachable) {
    return { kind: "not_found", url };
  }
  const version = status.serverVersion ?? null;
  if (!status.initialized) {
    return { kind: "uninitialized", url, version };
  }
  if (status.hasUsername) {
    return { kind: "found_with_account", url, version };
  }
  return { kind: "found_password_only", url, version };
}

function isRateLimitedResult(res: AuthActionResult): boolean {
  if (res.status === 429) {
    return true;
  }
  return Boolean(res.error && /429|too many|rate|频繁|稍后再试|1 分钟/i.test(res.error));
}

function BrandConnectIcon() {
  return (
    <span className="native-connect__icon" aria-hidden="true">
      <svg viewBox="0 0 512 512" width="32" height="32" focusable="false" aria-hidden="true">
        <title>ADHD-Brainstorm</title>
        <path
          d="M176 270 C 176 212, 212 176, 270 176"
          fill="none"
          stroke="currentColor"
          strokeWidth="26"
          strokeLinecap="round"
        />
        <circle cx="176" cy="336" r="56" fill="none" stroke="currentColor" strokeWidth="26" />
        <circle cx="176" cy="336" r="22" fill="currentColor" />
        <circle cx="336" cy="176" r="56" fill="none" stroke="currentColor" strokeWidth="26" />
      </svg>
    </span>
  );
}

export function NativeConnectGate({
  open,
  dismissible = false,
  initialUrl = "",
  recentServerUrls,
  fetchImpl,
  onRemoveRecentUrl,
  onConnectLogin,
  onConnectSetup,
  onContinueOffline,
  onClose,
}: NativeConnectGateProps) {
  const [urlDraft, setUrlDraft] = useState(initialUrl);
  const [probeState, setProbeState] = useState<NativeProbeState>({ kind: "idle" });
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const probeSeqRef = useRef(0);
  const probeAbortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastProbedUrlRef = useRef<string>("");

  const cancelPendingProbe = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    probeAbortRef.current?.abort();
    probeAbortRef.current = null;
  }, []);

  const runProbeNow = useCallback(
    async (rawInput: string) => {
      cancelPendingProbe();
      const trimmed = rawInput.trim();
      if (trimmed.length === 0) {
        lastProbedUrlRef.current = "";
        setProbeState({ kind: "idle" });
        return;
      }

      const normalized = normalizeServerUrlInput(trimmed);
      if (!normalized.ok || !normalized.value) {
        lastProbedUrlRef.current = "";
        setProbeState({
          kind: "not_found",
          url: trimmed,
          reason: normalized.ok ? undefined : normalized.error,
        });
        return;
      }

      const targetUrl = normalized.value;
      lastProbedUrlRef.current = targetUrl;
      const seq = probeSeqRef.current + 1;
      probeSeqRef.current = seq;
      const controller = new AbortController();
      probeAbortRef.current = controller;
      setProbeState({ kind: "probing", url: targetUrl });

      try {
        const status = await probeCloudAuthStatus(targetUrl, fetchImpl, controller.signal);
        if (controller.signal.aborted || probeSeqRef.current !== seq) {
          return;
        }
        setProbeState(classifyProbeStatus(targetUrl, status));
      } catch {
        if (controller.signal.aborted || probeSeqRef.current !== seq) {
          return;
        }
        setProbeState({ kind: "not_found", url: targetUrl });
      } finally {
        if (probeAbortRef.current === controller) {
          probeAbortRef.current = null;
        }
      }
    },
    [cancelPendingProbe, fetchImpl],
  );

  // Sync initial URL when opening gate
  useEffect(() => {
    if (!open) {
      cancelPendingProbe();
      setPassword("");
      setConfirmPassword("");
      setShowPassword(false);
      setShowConfirmPassword(false);
      setErrorMessage(null);
      setSubmitting(false);
      return;
    }
    setUrlDraft(initialUrl);
    setErrorMessage(null);
    if (initialUrl.trim().length > 0) {
      void runProbeNow(initialUrl);
    } else {
      setProbeState({ kind: "idle" });
      lastProbedUrlRef.current = "";
    }
  }, [cancelPendingProbe, initialUrl, open, runProbeNow]);

  useEffect(() => {
    return () => {
      cancelPendingProbe();
    };
  }, [cancelPendingProbe]);

  // Escape closes dismissible dialog mode
  useEffect(() => {
    if (!open || !dismissible || !onClose) {
      return;
    }
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => {
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [dismissible, onClose, open]);

  if (!open || !isNativeRuntime()) {
    return null;
  }

  const bridge = getPlatformBridge();
  const isProbeSuccess =
    probeState.kind === "found_with_account" ||
    probeState.kind === "found_password_only" ||
    probeState.kind === "uninitialized";
  const isNewDeploy = probeState.kind === "uninitialized";
  const showUsernameField = probeState.kind !== "found_password_only";
  const titleText = isNewDeploy ? "创建你的空间" : "连接你的云端";
  const submitLabel = isNewDeploy
    ? submitting
      ? "正在创建…"
      : "创建并连接"
    : submitting
      ? "正在连接…"
      : "连接并登录";

  const handleUrlChange = (nextValue: string) => {
    setUrlDraft(nextValue);
    setErrorMessage(null);
    cancelPendingProbe();

    const trimmed = nextValue.trim();
    if (trimmed.length === 0) {
      lastProbedUrlRef.current = "";
      setProbeState({ kind: "idle" });
      return;
    }

    // Invalidate previous probe result while typing so submit stays disabled until new URL is verified
    setProbeState({ kind: "idle" });
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void runProbeNow(nextValue);
    }, PROBE_DEBOUNCE_MS);
  };

  const handleUrlBlur = () => {
    const trimmed = urlDraft.trim();
    if (trimmed.length === 0) {
      return;
    }
    const normalized = normalizeServerUrlInput(trimmed);
    const target = normalized.ok ? normalized.value : trimmed;
    if (
      debounceTimerRef.current !== null ||
      (target !== lastProbedUrlRef.current && probeState.kind !== "probing")
    ) {
      void runProbeNow(urlDraft);
    }
  };

  const handleSelectRecent = (url: string) => {
    setUrlDraft(url);
    setErrorMessage(null);
    void runProbeNow(url);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || !isProbeSuccess) {
      return;
    }
    setErrorMessage(null);
    const targetUrl = probeState.url;

    if (isNewDeploy) {
      const trimmedUser = username.trim();
      if (!USERNAME_PATTERN.test(trimmedUser)) {
        setErrorMessage("账号需为 2–64 位字母、数字或 _ - . @");
        return;
      }
      if (password.length < 8) {
        setErrorMessage("密码至少 8 位");
        return;
      }
      if (password !== confirmPassword) {
        setErrorMessage("两次输入的密码不一致");
        return;
      }

      setSubmitting(true);
      try {
        const res = await onConnectSetup(targetUrl, password, trimmedUser);
        if (!res.ok) {
          setErrorMessage(
            isRateLimitedResult(res)
              ? "尝试次数太多，请 1 分钟后再试"
              : (res.error ?? "创建失败，请重试"),
          );
          return;
        }
        setPassword("");
        setConfirmPassword("");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (showUsernameField && username.trim().length === 0) {
      setErrorMessage("请输入账号");
      return;
    }
    if (password.length === 0) {
      setErrorMessage("请输入密码");
      return;
    }

    setSubmitting(true);
    try {
      const res = await onConnectLogin(
        targetUrl,
        password,
        showUsernameField ? username.trim() : undefined,
      );
      if (!res.ok) {
        if (isRateLimitedResult(res)) {
          setErrorMessage("尝试次数太多，请 1 分钟后再试");
        } else if (res.status === 400 || res.status === 401) {
          setErrorMessage(showUsernameField ? "账号或密码不对" : "密码不对");
        } else {
          setErrorMessage(res.error ?? "连接失败，请稍后重试");
        }
        return;
      }
      setPassword("");
    } finally {
      setSubmitting(false);
    }
  };

  const renderProbeStatus = () => {
    switch (probeState.kind) {
      case "idle":
        return null;
      case "probing":
        return (
          <div className="native-connect__probe" data-native-probe-state="probing" role="status">
            <i className="sync-dot sync-dot--breathing" aria-hidden="true" />
            <span>正在查找服务…</span>
          </div>
        );
      case "found_with_account":
        return (
          <div
            className="native-connect__probe"
            data-native-probe-state="found_with_account"
            role="status"
          >
            <i className="sync-dot sync-dot--solid" aria-hidden="true" />
            <span>
              {probeState.version
                ? `已找到服务 · ${probeState.version} · 已有账号`
                : "已找到服务 · 已有账号"}
            </span>
          </div>
        );
      case "found_password_only":
        return (
          <div
            className="native-connect__probe"
            data-native-probe-state="found_password_only"
            role="status"
          >
            <i className="sync-dot sync-dot--solid" aria-hidden="true" />
            <span>
              {probeState.version
                ? `已找到服务 · ${probeState.version} · 只需要密码`
                : "已找到服务 · 只需要密码"}
            </span>
          </div>
        );
      case "uninitialized":
        return (
          <div
            className="native-connect__probe"
            data-native-probe-state="uninitialized"
            role="status"
          >
            <i className="sync-dot sync-dot--solid" aria-hidden="true" />
            <span>这是一个新部署</span>
          </div>
        );
      case "not_found":
        return (
          <div
            className="native-connect__probe native-connect__probe--error"
            data-native-probe-state="not_found"
            role="alert"
          >
            <i className="auth-gate__error-icon" aria-hidden="true">
              !
            </i>
            <span>
              {probeState.reason?.trim() || "没有找到 ADHD-Brainstorm 服务，检查地址是否正确"}
            </span>
          </div>
        );
    }
  };

  return (
    <div
      className={`native-connect ${dismissible ? "native-connect--dialog" : "native-connect--fullscreen"}`}
      data-native-connect-gate="true"
      data-ui-overlay="true"
    >
      {dismissible && onClose ? (
        <button
          type="button"
          className="auth-gate__backdrop"
          aria-label="关闭连接窗口"
          tabIndex={-1}
          onClick={onClose}
        />
      ) : null}

      <div className="native-connect__shell">
        <div className="native-connect__brand">
          <BrandConnectIcon />
          <div className="native-connect__brand-name">ADHD-Brainstorm</div>
        </div>

        <div
          className="native-connect__card"
          role="dialog"
          aria-modal="true"
          aria-label={titleText}
          data-native-connect-card="true"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <h1 className="auth-gate__title">{titleText}</h1>
          <p className="auth-gate__desc">
            填写你部署在 Cloudflare 上的地址。画布、设置和模型 Key 会在所有设备间自动同步。
          </p>

          <form className="auth-gate__form" noValidate onSubmit={(e) => void handleSubmit(e)}>
            <div className="auth-gate__field">
              <label className="auth-gate__label" htmlFor="native-connect-server-url">
                服务器地址
              </label>
              <input
                id="native-connect-server-url"
                type="url"
                className={`auth-gate__input ${probeState.kind === "not_found" ? "is-error" : ""}`}
                aria-label="服务器地址"
                aria-invalid={probeState.kind === "not_found"}
                value={urlDraft}
                onChange={(e) => handleUrlChange(e.target.value)}
                onBlur={handleUrlBlur}
                placeholder="https://adhd-brainstorm.fang.workers.dev"
                autoComplete="url"
              />
              {renderProbeStatus()}

              {recentServerUrls.length > 0 ? (
                <div className="native-connect__recents" data-native-recent-servers="true">
                  {recentServerUrls.slice(0, 3).map((recentUrl) => (
                    <span key={recentUrl} className="native-connect__recent-chip">
                      <button
                        type="button"
                        className="native-connect__recent-fill"
                        title={recentUrl}
                        onClick={() => handleSelectRecent(recentUrl)}
                        onContextMenu={(e) => {
                          if (!onRemoveRecentUrl) return;
                          e.preventDefault();
                          onRemoveRecentUrl(recentUrl);
                        }}
                      >
                        {formatServerHostLabel(recentUrl)}
                      </button>
                      {onRemoveRecentUrl ? (
                        <button
                          type="button"
                          className="native-connect__recent-remove"
                          aria-label={`移除最近地址 ${formatServerHostLabel(recentUrl)}`}
                          onClick={() => onRemoveRecentUrl(recentUrl)}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            {showUsernameField ? (
              <div className="auth-gate__field">
                <label className="auth-gate__label" htmlFor="native-connect-username">
                  账号
                </label>
                <input
                  id="native-connect-username"
                  type="text"
                  className="auth-gate__input"
                  aria-label="账号"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    setErrorMessage(null);
                  }}
                  placeholder={isNewDeploy ? "2–64 位字母、数字或 _ - . @" : "输入账号"}
                  autoComplete="username"
                />
              </div>
            ) : null}

            <div className="auth-gate__field">
              <label className="auth-gate__label" htmlFor="native-connect-password">
                密码
              </label>
              <div className="auth-gate__pw-wrap">
                <input
                  id="native-connect-password"
                  type={showPassword ? "text" : "password"}
                  className="auth-gate__input auth-gate__input--pw"
                  aria-label="密码"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrorMessage(null);
                  }}
                  placeholder={isNewDeploy ? "至少 8 位" : "输入密码"}
                  autoComplete={isNewDeploy ? "new-password" : "current-password"}
                />
                <button
                  type="button"
                  className="auth-gate__pw-toggle"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                >
                  {showPassword ? "隐藏" : "显示"}
                </button>
              </div>
            </div>

            {isNewDeploy ? (
              <div className="auth-gate__field">
                <label className="auth-gate__label" htmlFor="native-connect-confirm">
                  确认密码
                </label>
                <div className="auth-gate__pw-wrap">
                  <input
                    id="native-connect-confirm"
                    type={showConfirmPassword ? "text" : "password"}
                    className="auth-gate__input auth-gate__input--pw"
                    aria-label="确认密码"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      setErrorMessage(null);
                    }}
                    placeholder="再次输入密码"
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="auth-gate__pw-toggle"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? "隐藏确认密码" : "显示确认密码"}
                  >
                    {showConfirmPassword ? "隐藏" : "显示"}
                  </button>
                </div>
              </div>
            ) : null}

            {errorMessage ? (
              <div className="auth-gate__error" role="alert">
                <i className="auth-gate__error-icon" aria-hidden="true">
                  !
                </i>
                <span>{errorMessage}</span>
              </div>
            ) : null}

            <button
              type="submit"
              className="auth-gate__submit"
              disabled={!isProbeSuccess || submitting}
            >
              {submitLabel}
            </button>
          </form>

          <div className="auth-gate__footer native-connect__footer">
            <button
              type="button"
              className="auth-gate__secondary-link"
              onClick={() => {
                if (dismissible && onClose) {
                  onClose();
                } else {
                  onContinueOffline();
                }
              }}
            >
              先不连云端，本地离线使用
            </button>
            <span className="native-connect__footer-sep" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              className="auth-gate__secondary-link"
              onClick={() => {
                void bridge.openExternalUrl(DEPLOY_DOCS_URL);
              }}
            >
              怎么部署？
            </button>
          </div>
        </div>

        <div className="native-connect__meta" data-native-connect-meta="true">
          ADHD-Brainstorm {bridge.appVersion} · {formatPlatformDisplayName(bridge.platform)}
        </div>
      </div>
    </div>
  );
}

export interface NativeMergeConfirmDialogProps {
  readonly open: boolean;
  readonly localCanvasCount: number;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onUploadAndMerge: () => Promise<void> | void;
  readonly onUseCloudOnly: () => Promise<void> | void;
}

export function NativeMergeConfirmDialog({
  open,
  localCanvasCount,
  busy = false,
  error = null,
  onUploadAndMerge,
  onUseCloudOnly,
}: NativeMergeConfirmDialogProps) {
  if (!open || !isNativeRuntime()) {
    return null;
  }

  return (
    <div className="native-modal-scrim" data-native-merge-dialog="true" data-ui-overlay="true">
      <div
        className="native-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="合并本地画布确认"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <h2 className="native-modal-card__title">
          这台设备上有 {localCanvasCount} 张画布，要上传到云端吗？
        </h2>
        <p className="native-modal-card__desc">
          选择「上传并合并」会将本机离线画布与云端自动合并；选择「仅使用云端」会清空本机离线数据并拉取云端快照。
        </p>
        {error ? (
          <div className="auth-gate__error" role="alert">
            <i className="auth-gate__error-icon" aria-hidden="true">
              !
            </i>
            <span>{error}</span>
          </div>
        ) : null}
        <div className="native-modal-card__actions">
          <button
            type="button"
            className="native-btn native-btn--outline"
            disabled={busy}
            onClick={() => void onUseCloudOnly()}
          >
            仅使用云端
          </button>
          <button
            type="button"
            className="native-btn native-btn--primary"
            disabled={busy}
            onClick={() => void onUploadAndMerge()}
          >
            上传并合并
          </button>
        </div>
      </div>
    </div>
  );
}
