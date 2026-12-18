import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { AuthActionResult, CloudAuthStatus } from "../sync/authClient.js";

export const LOCAL_TRIAL_STORAGE_KEY = "adhd_brainstorm_local_trial_v03";

const USERNAME_PATTERN = /^[a-zA-Z0-9_.\-@]{2,64}$/;

function isImeComposingKeyEvent(ev: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}): boolean {
  return Boolean(ev.isComposing || ev.keyCode === 229);
}

function isCredentialFailureResult(res: AuthActionResult): boolean {
  return res.status === 400 || res.status === 401;
}

export function readLocalTrialPreference(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.localStorage.getItem(LOCAL_TRIAL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeLocalTrialPreference(dismissed: boolean): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (dismissed) {
      window.localStorage.setItem(LOCAL_TRIAL_STORAGE_KEY, "1");
    } else {
      window.localStorage.removeItem(LOCAL_TRIAL_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export interface AuthGateModalProps {
  readonly authStatus: CloudAuthStatus;
  readonly authProbeSettled: boolean;
  readonly isSameOrigin: boolean;
  readonly localTrialDismissed: boolean;
  readonly forceOpenDialog: boolean;
  readonly revealDelayMs?: number;
  readonly onSetupPassword: (password: string, username?: string) => Promise<AuthActionResult>;
  readonly onLogin: (password: string, username?: string) => Promise<AuthActionResult>;
  readonly onContinueLocalTrial: () => void;
  readonly onCloseDialog: () => void;
  readonly onLegacyLoginSuccess?: () => void;
}

type GateCardKind = "setup" | "login" | "legacy_login";
type GateErrorField = "username" | "password" | "confirm" | "form" | null;

function isRateLimitedResult(res: AuthActionResult): boolean {
  if (res.status === 429) {
    return true;
  }
  if (!res.error) {
    return false;
  }
  return /429|too many|rate|频繁|稍后再试|1 分钟/i.test(res.error);
}

export function AuthGateModal({
  authStatus,
  authProbeSettled,
  isSameOrigin,
  localTrialDismissed,
  forceOpenDialog,
  revealDelayMs = 300,
  onSetupPassword,
  onLogin,
  onContinueLocalTrial,
  onCloseDialog,
  onLegacyLoginSuccess,
}: AuthGateModalProps) {
  const [probeDelayElapsed, setProbeDelayElapsed] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<GateErrorField>(null);
  const [rateLimitedMessage, setRateLimitedMessage] = useState<string | null>(null);

  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const confirmInputRef = useRef<HTMLInputElement | null>(null);
  const deferredScrollCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      deferredScrollCleanupRef.current?.();
      deferredScrollCleanupRef.current = null;
    };
  }, []);

  const scheduleInputScrollIntoView = (el: HTMLInputElement | null) => {
    deferredScrollCleanupRef.current?.();
    deferredScrollCleanupRef.current = null;
    if (!el || typeof el.scrollIntoView !== "function") {
      return;
    }
    let settled = false;
    const runScroll = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (document.activeElement === el || el.isConnected) {
        el.scrollIntoView({ block: "nearest" });
      }
    };
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const onVvResize = () => {
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(runScroll);
      } else {
        runScroll();
      }
    };
    const timer = window.setTimeout(runScroll, 180);
    const cleanup = () => {
      window.clearTimeout(timer);
      vv?.removeEventListener("resize", onVvResize);
      if (deferredScrollCleanupRef.current === cleanup) {
        deferredScrollCleanupRef.current = null;
      }
    };
    vv?.addEventListener("resize", onVvResize, { once: true });
    deferredScrollCleanupRef.current = cleanup;
  };

  const shouldProbeGate =
    isSameOrigin && !authProbeSettled && !localTrialDismissed && !forceOpenDialog;
  const shouldShowFullscreenGate =
    isSameOrigin &&
    authProbeSettled &&
    authStatus.reachable &&
    !authStatus.authenticated &&
    !localTrialDismissed;
  const shouldShowDialogGate = forceOpenDialog && authStatus.reachable && !authStatus.authenticated;
  const isCardVisible = shouldShowFullscreenGate || shouldShowDialogGate;

  const cardKind: GateCardKind = !authStatus.initialized
    ? "setup"
    : authStatus.hasUsername
      ? "login"
      : "legacy_login";

  // 300ms anti-flash delay during initial status probe (Designer §1.1)
  useEffect(() => {
    if (!shouldProbeGate) {
      setProbeDelayElapsed(false);
      return;
    }
    setProbeDelayElapsed(false);
    const timer = setTimeout(() => {
      setProbeDelayElapsed(true);
    }, revealDelayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [revealDelayMs, shouldProbeGate]);

  const usernameRef = useRef(username);
  usernameRef.current = username;
  const passwordRef = useRef(password);
  passwordRef.current = password;
  const confirmPasswordRef = useRef(confirmPassword);
  confirmPasswordRef.current = confirmPassword;

  // Reset form and auto-focus first empty field when card becomes visible or changes kind
  useEffect(() => {
    if (!isCardVisible) {
      setPassword("");
      setConfirmPassword("");
      setErrorMessage(null);
      setErrorField(null);
      setRateLimitedMessage(null);
      setCapsLockOn(false);
      setShowPassword(false);
      setShowConfirmPassword(false);
      return;
    }
    setErrorMessage(null);
    setErrorField(null);
    setRateLimitedMessage(null);
    // P2-4: Focus the first empty input field when reopening or switching card kind.
    let target: HTMLInputElement | null = null;
    if (cardKind === "legacy_login") {
      target = passwordInputRef.current;
    } else if (usernameRef.current.trim().length === 0) {
      target = usernameInputRef.current;
    } else if (passwordRef.current.length === 0) {
      target = passwordInputRef.current;
    } else if (cardKind === "setup" && confirmPasswordRef.current.length === 0) {
      target = confirmInputRef.current;
    } else {
      target = usernameInputRef.current;
    }
    target?.focus();
  }, [cardKind, isCardVisible]);

  // Esc closes dialog mode (never dismisses fullscreen blocking gate; IME-guarded, never leaks to canvas)
  useEffect(() => {
    if (!shouldShowDialogGate || shouldShowFullscreenGate) {
      return;
    }
    const handleKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (isImeComposingKeyEvent(ev)) {
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation?.();
        onCloseDialog();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [onCloseDialog, shouldShowDialogGate, shouldShowFullscreenGate]);

  if (shouldProbeGate) {
    return (
      <div
        className="auth-gate auth-gate--connecting"
        data-auth-gate="connecting"
        data-auth-probe-delayed={probeDelayElapsed ? "true" : "false"}
        data-ui-overlay="true"
        role="status"
        aria-live="polite"
      >
        {probeDelayElapsed ? <span className="auth-gate__connecting-text">连接中…</span> : null}
      </div>
    );
  }

  if (!isCardVisible) {
    return null;
  }

  const updateCapsLock = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (typeof ev.getModifierState === "function") {
      setCapsLockOn(ev.getModifierState("CapsLock"));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) {
      return;
    }
    setErrorMessage(null);
    setErrorField(null);
    setRateLimitedMessage(null);

    if (cardKind === "setup") {
      const trimmedUser = username.trim();
      if (!USERNAME_PATTERN.test(trimmedUser)) {
        setErrorField("username");
        setErrorMessage("账号需为 2–64 位字母、数字或 _ - . @");
        usernameInputRef.current?.focus();
        return;
      }
      if (password.length < 8) {
        setErrorField("password");
        setErrorMessage("密码至少 8 位");
        passwordInputRef.current?.focus();
        return;
      }
      if (password !== confirmPassword) {
        setErrorField("confirm");
        setErrorMessage("两次输入的密码不一致");
        confirmInputRef.current?.focus();
        return;
      }

      setSubmitting(true);
      try {
        const res = await onSetupPassword(password, trimmedUser);
        if (!res.ok) {
          if (isRateLimitedResult(res)) {
            setRateLimitedMessage("尝试次数太多，请 1 分钟后再试");
          } else {
            setErrorField("form");
            setErrorMessage(res.error ?? "创建失败，请重试");
          }
          return;
        }
        setPassword("");
        setConfirmPassword("");
        if (shouldShowDialogGate) {
          onCloseDialog();
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (cardKind === "login") {
      const trimmedUser = username.trim();
      if (trimmedUser.length === 0) {
        setErrorField("username");
        setErrorMessage("请输入账号");
        usernameInputRef.current?.focus();
        return;
      }
      if (password.length === 0) {
        setErrorField("password");
        setErrorMessage("请输入密码");
        passwordInputRef.current?.focus();
        return;
      }

      setSubmitting(true);
      try {
        const res = await onLogin(password, trimmedUser);
        if (!res.ok) {
          if (isRateLimitedResult(res)) {
            setRateLimitedMessage("尝试次数太多，请 1 分钟后再试");
          } else if (isCredentialFailureResult(res)) {
            setErrorField("password");
            setErrorMessage("账号或密码不对");
            passwordInputRef.current?.focus();
          } else {
            setErrorField("form");
            setErrorMessage(
              res.status && res.status >= 500
                ? "服务暂时不可用，请稍后重试"
                : res.error?.trim() || "网络连接异常，请检查网络后重试",
            );
          }
          return;
        }
        setPassword("");
        if (shouldShowDialogGate) {
          onCloseDialog();
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // legacy_login (password only)
    if (password.length === 0) {
      setErrorField("password");
      setErrorMessage("请输入密码");
      passwordInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const res = await onLogin(password);
      if (!res.ok) {
        if (isRateLimitedResult(res)) {
          setRateLimitedMessage("尝试次数太多，请 1 分钟后再试");
        } else if (isCredentialFailureResult(res)) {
          setErrorField("password");
          setErrorMessage("密码不对");
          passwordInputRef.current?.focus();
        } else {
          setErrorField("form");
          setErrorMessage(
            res.status && res.status >= 500
              ? "服务暂时不可用，请稍后重试"
              : res.error?.trim() || "网络连接异常，请检查网络后重试",
          );
        }
        return;
      }
      setPassword("");
      onLegacyLoginSuccess?.();
      if (shouldShowDialogGate) {
        onCloseDialog();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const titleText = cardKind === "setup" ? "创建你的空间" : "登录";
  const descText =
    cardKind === "setup"
      ? "设置账号和密码，登录即在所有设备间自动实时同步并端到端加密你的模型 Key。"
      : cardKind === "login"
        ? "输入账号和密码，自动恢复你的全部画布、偏好与已加密的模型 Key。"
        : "输入已有主密码继续同步，登录后可按需补设一个账号名。";
  const primaryLabel =
    cardKind === "setup"
      ? submitting
        ? "正在创建…"
        : "创建并开始同步"
      : submitting
        ? "正在登录…"
        : "登录";

  const isDialogMode = shouldShowDialogGate && !shouldShowFullscreenGate;

  return (
    <div
      className={`auth-gate ${isDialogMode ? "auth-gate--dialog" : "auth-gate--fullscreen"}`}
      data-auth-gate={cardKind}
      data-ui-overlay="true"
    >
      {isDialogMode ? (
        <button
          type="button"
          className="auth-gate__backdrop"
          aria-label="关闭登录窗口"
          tabIndex={-1}
          onClick={onCloseDialog}
        />
      ) : null}

      <div
        className="auth-gate__card"
        role="dialog"
        aria-modal="true"
        aria-label={titleText}
        data-auth-gate-card={cardKind}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div className="auth-gate__brand">
          <i className="auth-gate__dot" aria-hidden="true" />
          <span>ADHD-Brainstorm</span>
        </div>

        <h1 className="auth-gate__title">{titleText}</h1>
        <p className="auth-gate__desc">{descText}</p>

        <form className="auth-gate__form" noValidate onSubmit={(e) => void handleSubmit(e)}>
          {cardKind !== "legacy_login" ? (
            <div className="auth-gate__field">
              <label className="auth-gate__label" htmlFor="auth-gate-username">
                账号
              </label>
              <input
                id="auth-gate-username"
                ref={usernameInputRef}
                type="text"
                className={`auth-gate__input ${errorField === "username" ? "is-error" : ""}`}
                aria-label="账号"
                aria-invalid={errorField === "username"}
                value={username}
                onFocus={(e) => {
                  scheduleInputScrollIntoView(e.currentTarget);
                }}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (errorField === "username") {
                    setErrorField(null);
                    setErrorMessage(null);
                  }
                }}
                placeholder="2–64 位字母、数字或 _ - . @"
                autoComplete="username"
              />
            </div>
          ) : null}

          <div className="auth-gate__field">
            <label className="auth-gate__label" htmlFor="auth-gate-password">
              密码
            </label>
            <div className="auth-gate__pw-wrap">
              <input
                id="auth-gate-password"
                ref={passwordInputRef}
                type={showPassword ? "text" : "password"}
                className={`auth-gate__input auth-gate__input--pw ${errorField === "password" ? "is-error" : ""}`}
                aria-label="密码"
                aria-invalid={errorField === "password"}
                value={password}
                onFocus={(e) => {
                  scheduleInputScrollIntoView(e.currentTarget);
                }}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorField === "password") {
                    setErrorField(null);
                    setErrorMessage(null);
                  }
                }}
                onKeyDown={updateCapsLock}
                onKeyUp={updateCapsLock}
                onBlur={() => setCapsLockOn(false)}
                placeholder={cardKind === "setup" ? "至少 8 位" : "输入密码"}
                autoComplete={cardKind === "setup" ? "new-password" : "current-password"}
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
            {capsLockOn ? (
              <div className="auth-gate__hint" role="status">
                大写锁定已开启
              </div>
            ) : cardKind === "setup" && errorField !== "password" ? (
              <div className="auth-gate__hint">至少 8 位</div>
            ) : null}
          </div>

          {cardKind === "setup" ? (
            <div className="auth-gate__field">
              <label className="auth-gate__label" htmlFor="auth-gate-confirm">
                确认密码
              </label>
              <div className="auth-gate__pw-wrap">
                <input
                  id="auth-gate-confirm"
                  ref={confirmInputRef}
                  type={showConfirmPassword ? "text" : "password"}
                  className={`auth-gate__input auth-gate__input--pw ${errorField === "confirm" ? "is-error" : ""}`}
                  aria-label="确认密码"
                  aria-invalid={errorField === "confirm"}
                  value={confirmPassword}
                  onFocus={(e) => {
                    scheduleInputScrollIntoView(e.currentTarget);
                  }}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (errorField === "confirm") {
                      setErrorField(null);
                      setErrorMessage(null);
                    }
                  }}
                  onKeyDown={updateCapsLock}
                  onKeyUp={updateCapsLock}
                  onBlur={() => setCapsLockOn(false)}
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

          {rateLimitedMessage ? (
            <div className="auth-gate__error" role="alert">
              <i className="auth-gate__error-icon" aria-hidden="true">
                !
              </i>
              <span>{rateLimitedMessage}</span>
            </div>
          ) : null}

          <button type="submit" className="auth-gate__submit" disabled={submitting}>
            {primaryLabel}
          </button>

          <p className="auth-gate__caption">在这台设备上保持登录 30 天</p>
        </form>

        <div className="auth-gate__footer">
          <button
            type="button"
            className="auth-gate__secondary-link"
            onClick={() => {
              if (isDialogMode) {
                onCloseDialog();
              } else {
                onContinueLocalTrial();
              }
            }}
          >
            暂不同步，仅本地试用
          </button>
        </div>
      </div>
    </div>
  );
}
