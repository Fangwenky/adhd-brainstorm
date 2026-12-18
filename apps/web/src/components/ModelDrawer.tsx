import type { AdapterKind, ProviderProfile } from "@adhd-brainstorm/shared";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  extractTargetHostname,
  type ModelConnectionTestResult,
  OPENROUTER_API_BASE_URL,
  shouldDefaultUseProxyForUrl,
  testModelConnection,
} from "../adapters/model/index.js";
import type { LegacyVaultMigrationResult } from "../hooks/useCloudAndModelRuntime.js";
import { useIsMobileViewport } from "../hooks/useIsMobileViewport.js";

export type ConfigurableAdapterKind = Exclude<AdapterKind, "local_cli">;

export interface SaveProviderProfileInput {
  readonly id?: string;
  readonly name: string;
  readonly adapterKind: ConfigurableAdapterKind;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly apiKey: string;
  readonly useProxy: boolean;
  readonly enableE2eeSync: boolean;
  readonly e2eePassphrase: string;
  readonly setAsDefault: boolean;
}

export interface TestProviderProfileInput {
  readonly profileId?: string;
  readonly adapterKind: ConfigurableAdapterKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly useProxy: boolean;
  readonly signal?: AbortSignal;
}

export interface ModelSettingsContentProps {
  readonly active: boolean;
  readonly isMobileViewport?: boolean;
  readonly profiles: readonly ProviderProfile[];
  readonly defaultProfileId: string | null;
  readonly localSecretProfileIds: ReadonlySet<string>;
  readonly statusNotice: string | null;
  readonly cloudProxyAvailable?: boolean;
  readonly masterKeyReady?: boolean;
  readonly legacyVaultProfileIds?: readonly string[];
  readonly enablePromptCache?: boolean;
  readonly onTogglePromptCache?: (enabled: boolean) => void;
  readonly onSaveProfile: (
    input: SaveProviderProfileInput,
  ) => Promise<{ ok: boolean; error?: string }>;
  readonly onDeleteProfile: (profileId: string) => Promise<void>;
  readonly onSetDefaultProfile: (profileId: string) => void;
  readonly onTestConnection?: (
    input: TestProviderProfileInput,
  ) => Promise<ModelConnectionTestResult>;
  readonly onMigrateLegacyVaultSecrets?: (
    legacyPassphrase: string,
  ) => Promise<LegacyVaultMigrationResult>;
  readonly onDismissLegacyVaultMigration?: () => void;
  readonly onConnectOpenRouter: (input: {
    readonly profileId?: string;
    readonly name: string;
    readonly defaultModel: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  readonly onMobileRowMenuOpenChange?: (open: boolean) => void;
  readonly mobileRowMenuCloseSignal?: number;
}

type InlineTestState =
  | { readonly phase: "idle" }
  | { readonly phase: "testing"; readonly hostname: string }
  | {
      readonly phase: "result";
      readonly result: Exclude<ModelConnectionTestResult, { readonly status: "aborted" }>;
      readonly settled: boolean;
      readonly stale: boolean;
    };

const CONNECTED_SETTLE_MS = 8_000;

const ADAPTER_DEFAULTS: Readonly<
  Record<
    ConfigurableAdapterKind,
    { readonly label: string; readonly baseUrl: string; readonly model: string }
  >
> = {
  openai_compat: {
    label: "OpenAI 兼容",
    baseUrl: DEFAULT_OPENAI_BASE_URL,
    model: "gpt-4o-mini",
  },
  anthropic: {
    label: "Anthropic",
    baseUrl: DEFAULT_ANTHROPIC_BASE_URL,
    model: "claude-sonnet-4-20250514",
  },
  gemini: {
    label: "Gemini",
    baseUrl: DEFAULT_GEMINI_BASE_URL,
    model: "gemini-2.5-flash",
  },
  openrouter_oauth: {
    label: "OpenRouter OAuth",
    baseUrl: OPENROUTER_API_BASE_URL,
    model: "openai/gpt-4o-mini",
  },
};

function TestResultInline({
  state,
  variant,
  scopeId,
}: {
  readonly state: InlineTestState;
  readonly variant: "form" | "row";
  readonly scopeId: string;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    void state;
    setCopied(false);
  }, [state]);

  if (state.phase === "idle") {
    return null;
  }

  const wrapperClass = `model-test-result model-test-result--${variant}`;

  if (state.phase === "testing") {
    return (
      <div
        className={wrapperClass}
        data-model-test-status="testing"
        data-model-test-scope={scopeId}
        role="status"
      >
        <span className="model-test__line model-test__line--testing">
          <i className="model-test__dot model-test__dot--breathing" aria-hidden="true" />
          <span>正在连接 {state.hostname}…</span>
        </span>
      </div>
    );
  }

  const { result, settled, stale } = state;
  const staleSuffix = stale ? "（配置已修改）" : "";

  if (result.status === "connected") {
    const text = settled
      ? `已连通${staleSuffix}`
      : `已连通 · ${result.latencyMs}ms · ${result.model} · ${result.pathLabel}${staleSuffix}`;
    return (
      <div
        className={wrapperClass}
        data-model-test-status="connected"
        data-model-test-stale={stale ? "true" : "false"}
        data-model-test-scope={scopeId}
        role="status"
      >
        <span className={`model-test__line model-test__line--connected ${stale ? "is-stale" : ""}`}>
          <i className="model-test__dot model-test__dot--solid" aria-hidden="true" />
          <span>{text}</span>
        </span>
      </div>
    );
  }

  const handleCopyDetails = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(result.detailsText);
      if (!mountedRef.current) {
        return;
      }
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) {
          setCopied(false);
        }
      }, 1200);
    } catch {
      // Ignore clipboard error
    }
  };

  if (result.status === "timeout") {
    return (
      <div
        className={wrapperClass}
        data-model-test-status="timeout"
        data-model-test-stale={stale ? "true" : "false"}
        data-model-test-scope={scopeId}
        role="status"
      >
        <div className={`model-test-box ${stale ? "is-stale" : ""}`}>
          <div className="model-test-box__head">
            <i className="model-test__dot model-test__dot--hollow" aria-hidden="true" />
            <strong>
              超时 · {result.timeoutSec} 秒没有响应{staleSuffix}
            </strong>
          </div>
          <div className="model-test-box__meta">
            <div className="model-test-box__row">
              <span className="model-test-box__key">请求</span>
              <span>POST {result.targetUrl}</span>
            </div>
            <div className="model-test-box__row">
              <span className="model-test-box__key">路径</span>
              <span>{result.pathLabel}</span>
            </div>
            <div className="model-test-box__row">
              <span>{result.hint}</span>
            </div>
          </div>
          <div className="model-test-box__foot">
            <button
              type="button"
              className="model-test-box__copy"
              onClick={() => void handleCopyDetails()}
            >
              {copied ? "已复制" : "复制详情"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={wrapperClass}
      data-model-test-status="failed"
      data-model-test-stale={stale ? "true" : "false"}
      data-model-test-scope={scopeId}
      role="status"
    >
      <div className={`model-test-box ${stale ? "is-stale" : ""}`}>
        <div className="model-test-box__head">
          <i className="model-test__dot model-test__dot--dashed" aria-hidden="true" />
          <strong>
            {result.httpStatus !== undefined ? `连接失败 · HTTP ${result.httpStatus}` : "连接失败"}
            {staleSuffix}
          </strong>
        </div>
        <div className="model-test-box__meta">
          <div className="model-test-box__row">
            <span className="model-test-box__key">请求</span>
            <span>POST {result.targetUrl}</span>
          </div>
          <div className="model-test-box__row">
            <span className="model-test-box__key">路径</span>
            <span>{result.pathLabel}</span>
          </div>
          <div className="model-test-box__row">
            <span className="model-test-box__key">响应</span>
            <span>{result.responseSummary}</span>
          </div>
        </div>
        <div className="model-test-box__foot">
          <button
            type="button"
            className="model-test-box__copy"
            onClick={() => void handleCopyDetails()}
          >
            {copied ? "已复制" : "复制详情"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ModelSettingsContent({
  active,
  isMobileViewport: isMobileViewportProp,
  profiles,
  defaultProfileId,
  localSecretProfileIds,
  statusNotice,
  cloudProxyAvailable = false,
  masterKeyReady = false,
  legacyVaultProfileIds = [],
  enablePromptCache,
  onTogglePromptCache,
  onSaveProfile,
  onDeleteProfile,
  onSetDefaultProfile,
  onTestConnection,
  onMigrateLegacyVaultSecrets,
  onDismissLegacyVaultMigration,
  onConnectOpenRouter,
  onMobileRowMenuOpenChange,
  mobileRowMenuCloseSignal = 0,
}: ModelSettingsContentProps) {
  const detectedMobile = useIsMobileViewport();
  const isMobile = isMobileViewportProp ?? detectedMobile;

  const [editingId, setEditingId] = useState<string | null>(null);
  const [adapterKind, setAdapterKind] = useState<ConfigurableAdapterKind>("openai_compat");
  const [name, setName] = useState("OpenAI");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_OPENAI_BASE_URL);
  const [defaultModel, setDefaultModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [useProxyTouched, setUseProxyTouched] = useState(false);
  const [useProxy, setUseProxy] = useState(() =>
    shouldDefaultUseProxyForUrl(DEFAULT_OPENAI_BASE_URL, cloudProxyAvailable),
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const [openRowMenuId, setOpenRowMenuId] = useState<string | null>(null);
  const [formTestState, setFormTestState] = useState<InlineTestState>({ phase: "idle" });
  const [rowTestStates, setRowTestStates] = useState<Record<string, InlineTestState>>({});

  const [legacyPassphrase, setLegacyPassphrase] = useState("");
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const [legacyError, setLegacyError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const formTestAbortRef = useRef<AbortController | null>(null);
  const formTestGenRef = useRef(0);
  const formSettleTimerRef = useRef<number | null>(null);
  const rowTestAbortsRef = useRef<Map<string, AbortController>>(new Map());
  const rowTestGensRef = useRef<Map<string, number>>(new Map());
  const rowSettleTimersRef = useRef<Map<string, number>>(new Map());
  const openMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const lastMobileRowMenuCloseSignalRef = useRef<number>(mobileRowMenuCloseSignal);

  // Report mobile model-row action sheet open state to parent (for Android back-nav Tier 1 LIFO)
  useEffect(() => {
    onMobileRowMenuOpenChange?.(isMobile && active && openRowMenuId !== null);
    return () => {
      onMobileRowMenuOpenChange?.(false);
    };
  }, [active, isMobile, onMobileRowMenuOpenChange, openRowMenuId]);

  useEffect(() => {
    if (mobileRowMenuCloseSignal !== lastMobileRowMenuCloseSignalRef.current) {
      lastMobileRowMenuCloseSignalRef.current = mobileRowMenuCloseSignal;
      if (openRowMenuId !== null) {
        setOpenRowMenuId(null);
      }
    }
  }, [mobileRowMenuCloseSignal, openRowMenuId]);

  const abortFormTest = useCallback((clearResult: boolean) => {
    formTestGenRef.current += 1;
    if (formTestAbortRef.current) {
      formTestAbortRef.current.abort();
      formTestAbortRef.current = null;
    }
    if (formSettleTimerRef.current !== null) {
      window.clearTimeout(formSettleTimerRef.current);
      formSettleTimerRef.current = null;
    }
    if (clearResult) {
      setFormTestState({ phase: "idle" });
    }
  }, []);

  const abortAllRowTests = useCallback(() => {
    for (const [id, ctrl] of rowTestAbortsRef.current.entries()) {
      rowTestGensRef.current.set(id, (rowTestGensRef.current.get(id) ?? 0) + 1);
      ctrl.abort();
    }
    rowTestAbortsRef.current.clear();
    for (const [id, timer] of rowSettleTimersRef.current.entries()) {
      rowTestGensRef.current.set(id, (rowTestGensRef.current.get(id) ?? 0) + 1);
      window.clearTimeout(timer);
    }
    rowSettleTimersRef.current.clear();
  }, []);

  const clearRowTest = useCallback((profileId: string, removeState: boolean) => {
    rowTestGensRef.current.set(profileId, (rowTestGensRef.current.get(profileId) ?? 0) + 1);
    const abortCtrl = rowTestAbortsRef.current.get(profileId);
    if (abortCtrl) {
      abortCtrl.abort();
      rowTestAbortsRef.current.delete(profileId);
    }
    const timer = rowSettleTimersRef.current.get(profileId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      rowSettleTimersRef.current.delete(profileId);
    }
    if (removeState) {
      setRowTestStates((prev) => {
        if (!(profileId in prev)) return prev;
        const next = { ...prev };
        delete next[profileId];
        return next;
      });
    }
  }, []);

  const markFormFieldModified = useCallback(() => {
    if (formTestAbortRef.current) {
      formTestGenRef.current += 1;
      formTestAbortRef.current.abort();
      formTestAbortRef.current = null;
    }
    if (formSettleTimerRef.current !== null) {
      window.clearTimeout(formSettleTimerRef.current);
      formSettleTimerRef.current = null;
    }
    setFormTestState((prev) => {
      if (prev.phase === "testing") {
        return { phase: "idle" };
      }
      if (prev.phase === "result" && !prev.stale) {
        return { ...prev, stale: true };
      }
      return prev;
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      formTestGenRef.current += 1;
      formTestAbortRef.current?.abort();
      formTestAbortRef.current = null;
      if (formSettleTimerRef.current !== null) {
        window.clearTimeout(formSettleTimerRef.current);
        formSettleTimerRef.current = null;
      }
      for (const ctrl of rowTestAbortsRef.current.values()) {
        ctrl.abort();
      }
      rowTestAbortsRef.current.clear();
      for (const timer of rowSettleTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      rowSettleTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!active) {
      abortFormTest(true);
      abortAllRowTests();
      setRowTestStates({});
      setOpenRowMenuId(null);
      setApiKey("");
      setLegacyPassphrase("");
      setFormError(null);
      setFormSuccess(null);
      setLegacyError(null);
      if (editingId === null) {
        setUseProxyTouched(false);
      }
    }
  }, [abortAllRowTests, abortFormTest, active, editingId]);

  useEffect(() => {
    if (editingId === null && !useProxyTouched) {
      setUseProxy(shouldDefaultUseProxyForUrl(baseUrl, cloudProxyAvailable));
    }
  }, [baseUrl, cloudProxyAvailable, editingId, useProxyTouched]);

  useEffect(() => {
    if (!openRowMenuId) {
      return;
    }
    const handleOutside = (ev: globalThis.PointerEvent) => {
      if (isMobile) {
        return;
      }
      if (openMenuWrapRef.current && !openMenuWrapRef.current.contains(ev.target as Node)) {
        setOpenRowMenuId(null);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setOpenRowMenuId(null);
      }
    };
    document.addEventListener("pointerdown", handleOutside, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutside, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [isMobile, openRowMenuId]);

  const runProbe = useCallback(
    (input: TestProviderProfileInput): Promise<ModelConnectionTestResult> => {
      if (onTestConnection) {
        return onTestConnection(input);
      }
      return testModelConnection({
        adapterKind: input.adapterKind,
        baseUrl: input.baseUrl,
        model: input.model,
        apiKey: input.apiKey,
        useProxy: input.useProxy,
        signal: input.signal,
      });
    },
    [onTestConnection],
  );

  const hasActiveRealModel = profiles.some((p) => localSecretProfileIds.has(p.id));

  const resetForm = (nextKind: ConfigurableAdapterKind = "openai_compat") => {
    abortFormTest(true);
    const preset = ADAPTER_DEFAULTS[nextKind];
    setEditingId(null);
    setAdapterKind(nextKind);
    setName(preset.label);
    setBaseUrl(preset.baseUrl);
    setDefaultModel(preset.model);
    setApiKey("");
    setUseProxyTouched(false);
    setUseProxy(shouldDefaultUseProxyForUrl(preset.baseUrl, cloudProxyAvailable));
    setFormError(null);
  };

  const handleSelectKind = (nextKind: ConfigurableAdapterKind) => {
    markFormFieldModified();
    const preset = ADAPTER_DEFAULTS[nextKind];
    setAdapterKind(nextKind);
    if (!editingId) {
      setName(preset.label);
      setBaseUrl(preset.baseUrl);
      setDefaultModel(preset.model);
      if (!useProxyTouched) {
        setUseProxy(shouldDefaultUseProxyForUrl(preset.baseUrl, cloudProxyAvailable));
      }
    } else {
      setBaseUrl(preset.baseUrl);
    }
    setFormError(null);
  };

  const handleEditProfile = (profile: ProviderProfile) => {
    if (profile.adapterKind === "local_cli") {
      return;
    }
    abortFormTest(true);
    setOpenRowMenuId(null);
    setEditingId(profile.id);
    setAdapterKind(profile.adapterKind);
    setName(profile.name);
    setBaseUrl(profile.baseUrl || ADAPTER_DEFAULTS[profile.adapterKind].baseUrl);
    setDefaultModel(profile.defaultModel || ADAPTER_DEFAULTS[profile.adapterKind].model);
    setApiKey("");
    setUseProxyTouched(true);
    setUseProxy(profile.config.useProxy === true);
    setFormError(null);
    setFormSuccess(null);
  };

  const handleTestFormConnection = async () => {
    const trimmedModel = defaultModel.trim();
    if (!trimmedModel) {
      setFormError("请先填写默认模型名称");
      return;
    }
    setFormError(null);

    abortFormTest(false);
    const gen = formTestGenRef.current;
    const controller = new AbortController();
    formTestAbortRef.current = controller;

    const hostname = extractTargetHostname(adapterKind, baseUrl);
    setFormTestState({ phase: "testing", hostname });

    try {
      const result = await runProbe({
        ...(editingId ? { profileId: editingId } : {}),
        adapterKind,
        baseUrl: baseUrl.trim(),
        model: trimmedModel,
        apiKey: apiKey.trim(),
        useProxy,
        signal: controller.signal,
      });

      if (!mountedRef.current || formTestGenRef.current !== gen) {
        return;
      }
      if (formTestAbortRef.current === controller) {
        formTestAbortRef.current = null;
      }
      if (result.status === "aborted") {
        setFormTestState({ phase: "idle" });
        return;
      }

      setFormTestState({
        phase: "result",
        result,
        settled: false,
        stale: false,
      });

      if (result.status === "connected") {
        formSettleTimerRef.current = window.setTimeout(() => {
          formSettleTimerRef.current = null;
          if (!mountedRef.current || formTestGenRef.current !== gen) {
            return;
          }
          setFormTestState((prev) =>
            prev.phase === "result" && prev.result.status === "connected"
              ? { ...prev, settled: true }
              : prev,
          );
        }, CONNECTED_SETTLE_MS);
      }
    } catch {
      if (!mountedRef.current || formTestGenRef.current !== gen) {
        return;
      }
      if (formTestAbortRef.current === controller) {
        formTestAbortRef.current = null;
      }
      setFormTestState({ phase: "idle" });
    }
  };

  const handleTestSavedProfile = async (profile: ProviderProfile) => {
    if (profile.adapterKind === "local_cli") {
      return;
    }
    const prevAbort = rowTestAbortsRef.current.get(profile.id);
    if (prevAbort) {
      prevAbort.abort();
      rowTestAbortsRef.current.delete(profile.id);
    }
    const prevTimer = rowSettleTimersRef.current.get(profile.id);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      rowSettleTimersRef.current.delete(profile.id);
    }

    const gen = (rowTestGensRef.current.get(profile.id) ?? 0) + 1;
    rowTestGensRef.current.set(profile.id, gen);
    const controller = new AbortController();
    rowTestAbortsRef.current.set(profile.id, controller);

    const effectiveBaseUrl = profile.baseUrl || ADAPTER_DEFAULTS[profile.adapterKind].baseUrl;
    const effectiveModel = profile.defaultModel || ADAPTER_DEFAULTS[profile.adapterKind].model;
    const hostname = extractTargetHostname(profile.adapterKind, effectiveBaseUrl);

    setRowTestStates((prev) => ({
      ...prev,
      [profile.id]: { phase: "testing", hostname },
    }));

    try {
      const result = await runProbe({
        profileId: profile.id,
        adapterKind: profile.adapterKind,
        baseUrl: effectiveBaseUrl,
        model: effectiveModel,
        apiKey: "",
        useProxy: profile.config.useProxy === true,
        signal: controller.signal,
      });

      if (!mountedRef.current || rowTestGensRef.current.get(profile.id) !== gen) {
        return;
      }
      if (rowTestAbortsRef.current.get(profile.id) === controller) {
        rowTestAbortsRef.current.delete(profile.id);
      }
      if (result.status === "aborted") {
        setRowTestStates((prev) => {
          const next = { ...prev };
          delete next[profile.id];
          return next;
        });
        return;
      }

      setRowTestStates((prev) => ({
        ...prev,
        [profile.id]: {
          phase: "result",
          result,
          settled: false,
          stale: false,
        },
      }));

      if (result.status === "connected") {
        const timerId = window.setTimeout(() => {
          rowSettleTimersRef.current.delete(profile.id);
          if (!mountedRef.current || rowTestGensRef.current.get(profile.id) !== gen) {
            return;
          }
          setRowTestStates((prev) => {
            const current = prev[profile.id];
            if (current && current.phase === "result" && current.result.status === "connected") {
              return { ...prev, [profile.id]: { ...current, settled: true } };
            }
            return prev;
          });
        }, CONNECTED_SETTLE_MS);
        rowSettleTimersRef.current.set(profile.id, timerId);
      }
    } catch {
      if (!mountedRef.current || rowTestGensRef.current.get(profile.id) !== gen) {
        return;
      }
      if (rowTestAbortsRef.current.get(profile.id) === controller) {
        rowTestAbortsRef.current.delete(profile.id);
      }
      setRowTestStates((prev) => {
        const next = { ...prev };
        delete next[profile.id];
        return next;
      });
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const trimmedName = name.trim();
    const trimmedModel = defaultModel.trim();
    if (!trimmedName) {
      setFormError("请填写配置名称");
      return;
    }
    if (!trimmedModel) {
      setFormError("请填写默认模型名称");
      return;
    }

    const trimmedKey = apiKey.trim();
    const hasExistingKey = editingId !== null && localSecretProfileIds.has(editingId);
    const autoEncryptToCloud = masterKeyReady && (trimmedKey.length > 0 || hasExistingKey);

    setSubmitting(true);
    try {
      const result = await onSaveProfile({
        ...(editingId ? { id: editingId } : {}),
        name: trimmedName,
        adapterKind,
        baseUrl: baseUrl.trim(),
        defaultModel: trimmedModel,
        apiKey: trimmedKey,
        useProxy,
        enableE2eeSync: autoEncryptToCloud,
        e2eePassphrase: "",
        setAsDefault: !hasActiveRealModel || editingId === defaultProfileId,
      });
      if (!result.ok) {
        setFormError(result.error ?? "保存模型配置失败");
      } else {
        if (editingId) {
          clearRowTest(editingId, true);
        }
        setFormSuccess(editingId ? "模型配置已更新" : "模型配置已保存");
        resetForm(adapterKind);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenRouterConnect = async () => {
    setFormError(null);
    setFormSuccess(null);
    setSubmitting(true);
    try {
      const result = await onConnectOpenRouter({
        ...(editingId ? { profileId: editingId } : {}),
        name: name.trim() || "OpenRouter",
        defaultModel: defaultModel.trim() || ADAPTER_DEFAULTS.openrouter_oauth.model,
      });
      if (!result.ok) {
        setFormError(result.error ?? "启动 OpenRouter OAuth 失败");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteProfileClick = async (profileId: string) => {
    setOpenRowMenuId(null);
    setFormError(null);
    setFormSuccess(null);
    clearRowTest(profileId, true);
    try {
      await onDeleteProfile(profileId);
      setRowTestStates((prev) => {
        if (!(profileId in prev)) return prev;
        const next = { ...prev };
        delete next[profileId];
        return next;
      });
      if (editingId === profileId) {
        resetForm("openai_compat");
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除模型配置失败");
    }
  };

  const handleLegacyMigrateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onMigrateLegacyVaultSecrets || migratingLegacy) {
      return;
    }
    setLegacyError(null);
    if (legacyPassphrase.trim().length === 0) {
      setLegacyError("请输入旧版加密口令");
      return;
    }
    setMigratingLegacy(true);
    try {
      const res = await onMigrateLegacyVaultSecrets(legacyPassphrase);
      if (!res.ok) {
        setLegacyError(res.error ?? "旧口令不正确，迁移失败");
      } else {
        setLegacyPassphrase("");
        setFormSuccess(`已迁移 ${res.migratedCount} 个模型 Key，后续自动使用登录密码同步`);
      }
    } catch (err) {
      setLegacyError(err instanceof Error ? err.message : "迁移失败，请重试");
    } finally {
      setMigratingLegacy(false);
    }
  };

  const isFormTesting = formTestState.phase === "testing";

  return (
    <div className="settings-pane__stack">
      {statusNotice ? (
        <div className="drawer__notice" role="status">
          {statusNotice}
        </div>
      ) : null}

      {/* One-time Legacy v1 Vault Migration Card (Designer §1.4) */}
      {legacyVaultProfileIds.length > 0 && onMigrateLegacyVaultSecrets ? (
        <form
          className="legacy-migration-card"
          data-legacy-vault-migration="true"
          onSubmit={(e) => void handleLegacyMigrateSubmit(e)}
        >
          <div className="legacy-migration-card__head">迁移模型 Key</div>
          <p className="drawer__desc">
            检测到 {legacyVaultProfileIds.length} 个使用旧版独立加密口令保存的模型
            Key。输入一次旧口令即可无缝升级为当前登录密码自动加密同步。
          </p>
          <input
            type="password"
            className="drawer__input"
            aria-label="旧版加密口令"
            placeholder="输入旧版加密口令"
            value={legacyPassphrase}
            onChange={(e) => setLegacyPassphrase(e.target.value)}
            autoComplete="off"
          />
          {legacyError ? (
            <div className="drawer__error" role="alert">
              {legacyError}
            </div>
          ) : null}
          <div className="drawer__form-actions">
            <button type="submit" className="drawer__btn-primary" disabled={migratingLegacy}>
              {migratingLegacy ? "迁移中…" : "迁移"}
            </button>
            {onDismissLegacyVaultMigration ? (
              <button
                type="button"
                className="drawer__btn-ghost"
                disabled={migratingLegacy}
                onClick={onDismissLegacyVaultMigration}
              >
                跳过：这些 Key 需要重新填写
              </button>
            ) : null}
          </div>
        </form>
      ) : null}

      {!hasActiveRealModel ? (
        <p className="drawer__desc">
          当前未配置可用 API Key，画布以内置 Demo
          流式演示运行。配置任意模型后即自动切换为真实并发流。
        </p>
      ) : null}

      {onTogglePromptCache !== undefined && enablePromptCache !== undefined ? (
        <div className="settings-field">
          <div className="settings-field__info">
            <span className="settings-field__label">Prompt Caching（提示词缓存）</span>
            <span className="settings-field__hint">
              透传 Anthropic / OpenAI / DeepSeek / Gemini 共享前缀缓存，降低并行分叉延迟与成本
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="Prompt Caching"
            aria-checked={enablePromptCache}
            className={`toggle-switch ${enablePromptCache ? "is-on" : ""}`}
            onClick={() => onTogglePromptCache(!enablePromptCache)}
          />
        </div>
      ) : null}

      <section className="drawer__section">
        <div className="drawer__section-head">已保存配置 ({profiles.length})</div>
        {profiles.length === 0 ? (
          <div className="drawer__empty">尚未添加模型配置档</div>
        ) : (
          <div className="drawer__list">
            {profiles.map((profile) => {
              const hasLocalKey = localSecretProfileIds.has(profile.id);
              const isDefault = profile.id === defaultProfileId;
              const isProxy = profile.config.useProxy === true;
              const rowTest = rowTestStates[profile.id] ?? { phase: "idle" as const };
              const rowTesting = rowTest.phase === "testing";
              const isRowMenuOpen = openRowMenuId === profile.id;

              return (
                <div key={profile.id} className="drawer__item" data-profile-row={profile.id}>
                  <div className="drawer__item-top">
                    <div className="drawer__item-info">
                      <div className="drawer__item-head">
                        <strong>{profile.name}</strong>
                        <div className="drawer__tags">
                          {isDefault ? <span className="drawer__tag is-solid">默认</span> : null}
                          {hasLocalKey ? (
                            <span className="drawer__tag">已就绪</span>
                          ) : (
                            <span className="drawer__tag">未设 Key</span>
                          )}
                          {profile.encryptedSecret !== null && profile.syncScope === "cloud" ? (
                            <span className="drawer__tag">E2EE</span>
                          ) : null}
                          {isProxy ? <span className="drawer__tag">Proxy</span> : null}
                        </div>
                      </div>
                      <div className="drawer__item-meta">
                        {profile.adapterKind} · {profile.defaultModel || "未指定模型"}
                      </div>
                    </div>

                    <div className="drawer__item-actions">
                      {profile.adapterKind !== "local_cli" ? (
                        <button
                          type="button"
                          className="drawer__text-btn"
                          data-profile-test-btn={profile.id}
                          disabled={rowTesting}
                          onClick={() => void handleTestSavedProfile(profile)}
                        >
                          {rowTesting ? "测试中…" : "测试"}
                        </button>
                      ) : null}
                      {profile.adapterKind !== "local_cli" ? (
                        <button
                          type="button"
                          className="drawer__text-btn"
                          onClick={() => handleEditProfile(profile)}
                        >
                          编辑
                        </button>
                      ) : null}
                      <div
                        ref={isRowMenuOpen ? openMenuWrapRef : undefined}
                        className="drawer__item-menu-wrap"
                      >
                        <button
                          type="button"
                          className="drawer__text-btn drawer__more-btn"
                          aria-label={`${profile.name} 更多操作`}
                          aria-haspopup="menu"
                          aria-expanded={isRowMenuOpen}
                          onClick={() =>
                            setOpenRowMenuId((prev) => (prev === profile.id ? null : profile.id))
                          }
                        >
                          ···
                        </button>
                        {isRowMenuOpen && !isMobile ? (
                          <div
                            className="popover-menu drawer__item-menu"
                            role="menu"
                            aria-label={`${profile.name} 操作菜单`}
                          >
                            {!isDefault && hasLocalKey ? (
                              <button
                                type="button"
                                role="menuitem"
                                className="popover-menu__item"
                                onClick={() => {
                                  setOpenRowMenuId(null);
                                  onSetDefaultProfile(profile.id);
                                }}
                              >
                                <span>设为默认</span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              role="menuitem"
                              className="popover-menu__item"
                              onClick={() => void handleDeleteProfileClick(profile.id)}
                            >
                              <span>删除</span>
                            </button>
                          </div>
                        ) : null}
                        {isRowMenuOpen && isMobile
                          ? (() => {
                              const rowActionSheet = (
                                <div
                                  className="mobile-action-sheet-layer"
                                  data-mobile-action-sheet="model-row-menu"
                                  data-ui-overlay="true"
                                  onPointerDown={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    className="mobile-action-sheet__scrim"
                                    aria-label="关闭菜单"
                                    tabIndex={-1}
                                    onClick={() => setOpenRowMenuId(null)}
                                  />
                                  <div
                                    className="mobile-action-sheet"
                                    role="menu"
                                    aria-label={`${profile.name} 操作菜单`}
                                  >
                                    {!isDefault && hasLocalKey ? (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="mobile-action-sheet__item"
                                        onClick={() => {
                                          setOpenRowMenuId(null);
                                          onSetDefaultProfile(profile.id);
                                        }}
                                      >
                                        设为默认
                                      </button>
                                    ) : null}
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="mobile-action-sheet__item"
                                      onClick={() => void handleDeleteProfileClick(profile.id)}
                                    >
                                      删除
                                    </button>
                                    <div className="mobile-action-sheet__gap" aria-hidden="true" />
                                    <button
                                      type="button"
                                      className="mobile-action-sheet__cancel"
                                      onClick={() => setOpenRowMenuId(null)}
                                    >
                                      取消
                                    </button>
                                  </div>
                                </div>
                              );
                              return typeof document !== "undefined"
                                ? createPortal(rowActionSheet, document.body)
                                : rowActionSheet;
                            })()
                          : null}
                      </div>
                    </div>
                  </div>

                  <TestResultInline state={rowTest} variant="row" scopeId={profile.id} />
                </div>
              );
            })}
          </div>
        )}
      </section>

      <form className="drawer__section drawer__form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="drawer__section-head">{editingId ? "编辑模型配置" : "新增模型配置"}</div>

        <label className="drawer__field">
          <span className="drawer__label">协议类型</span>
          <select
            className="drawer__input"
            aria-label="模型协议类型"
            value={adapterKind}
            onChange={(e) => handleSelectKind(e.target.value as ConfigurableAdapterKind)}
          >
            <option value="openai_compat">OpenAI 兼容 (OpenAI / DeepSeek / Ollama)</option>
            <option value="anthropic">Anthropic (Claude)</option>
            <option value="gemini">Google Gemini</option>
            <option value="openrouter_oauth">OpenRouter (PKCE OAuth)</option>
          </select>
        </label>

        <label className="drawer__field">
          <span className="drawer__label">配置名称</span>
          <input
            type="text"
            className="drawer__input"
            aria-label="配置名称"
            value={name}
            onChange={(e) => {
              markFormFieldModified();
              setName(e.target.value);
            }}
            placeholder="例如 DeepSeek / Claude"
          />
        </label>

        <label className="drawer__field">
          <span className="drawer__label">默认模型</span>
          <input
            type="text"
            className="drawer__input"
            aria-label="默认模型"
            value={defaultModel}
            onChange={(e) => {
              markFormFieldModified();
              setDefaultModel(e.target.value);
            }}
            placeholder="例如 gpt-4o-mini"
          />
        </label>

        {adapterKind !== "openrouter_oauth" ? (
          <>
            <label className="drawer__field">
              <span className="drawer__label">Base URL</span>
              <input
                type="url"
                className="drawer__input"
                aria-label="Base URL"
                value={baseUrl}
                onChange={(e) => {
                  markFormFieldModified();
                  const nextUrl = e.target.value;
                  setBaseUrl(nextUrl);
                  if (editingId === null && !useProxyTouched) {
                    setUseProxy(shouldDefaultUseProxyForUrl(nextUrl, cloudProxyAvailable));
                  }
                }}
                placeholder={ADAPTER_DEFAULTS[adapterKind].baseUrl}
              />
            </label>

            <label className="drawer__field">
              <span className="drawer__label">API Key</span>
              <input
                type="password"
                className="drawer__input"
                aria-label="API Key"
                value={apiKey}
                onChange={(e) => {
                  markFormFieldModified();
                  setApiKey(e.target.value);
                }}
                placeholder={editingId ? "留空则保持当前密钥不变" : "sk-..."}
                autoComplete="off"
              />
            </label>

            <p className="drawer__caption">
              {masterKeyReady
                ? "已用登录密码在本机加密，跨设备自动同步"
                : "本机未解锁，重新登录后自动加密同步"}
            </p>

            <label className="drawer__check">
              <input
                type="checkbox"
                checked={useProxy}
                onChange={(e) => {
                  markFormFieldModified();
                  setUseProxyTouched(true);
                  setUseProxy(e.target.checked);
                }}
              />
              <span>经由我的 Worker 代理解决 CORS</span>
            </label>
            <p className="drawer__caption">
              远程 HTTPS 接口默认经由 Worker 代理以避免浏览器 CORS 拦截；本地 Ollama（localhost /
              127.0.0.1）自动直连。
            </p>

            {isMobile ? (
              <>
                <div className="drawer__mobile-test-wrap">
                  <button
                    type="button"
                    className="drawer__btn-secondary drawer__btn-full-mobile"
                    data-model-form-test-btn="true"
                    disabled={isFormTesting || submitting || defaultModel.trim().length === 0}
                    onClick={() => void handleTestFormConnection()}
                  >
                    {isFormTesting ? "测试中…" : "测试连接"}
                  </button>
                  <TestResultInline state={formTestState} variant="form" scopeId="form" />
                </div>

                {formError ? (
                  <div className="drawer__error" role="alert">
                    {formError}
                  </div>
                ) : null}
                {formSuccess ? (
                  <div className="drawer__notice" role="status">
                    {formSuccess}
                  </div>
                ) : null}

                <div className="drawer__mobile-submit-bar" data-settings-mobile-save-bar="true">
                  {editingId ? (
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      onClick={() => resetForm("openai_compat")}
                    >
                      取消
                    </button>
                  ) : null}
                  <button
                    type="submit"
                    className="drawer__btn-primary drawer__btn-save-mobile"
                    disabled={submitting}
                  >
                    {submitting ? "保存中…" : editingId ? "更新配置" : "保存"}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="drawer__form-footer">
                  <button
                    type="button"
                    className="drawer__btn-secondary"
                    data-model-form-test-btn="true"
                    disabled={isFormTesting || submitting || defaultModel.trim().length === 0}
                    onClick={() => void handleTestFormConnection()}
                  >
                    {isFormTesting ? "测试中…" : "测试连接"}
                  </button>

                  <div className="drawer__form-footer-right">
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      onClick={() => resetForm("openai_compat")}
                    >
                      取消
                    </button>
                    <button type="submit" className="drawer__btn-primary" disabled={submitting}>
                      {submitting ? "保存中…" : "保存"}
                    </button>
                  </div>
                </div>

                <TestResultInline state={formTestState} variant="form" scopeId="form" />
              </>
            )}
          </>
        ) : (
          <div className="drawer__oauth-box">
            <p className="drawer__desc">
              使用官方 OpenRouter PKCE (S256) OAuth 换取受限 API Key，密钥仅保存于本机浏览器。
            </p>
            <button
              type="button"
              className="drawer__btn-primary"
              disabled={submitting}
              onClick={() => void handleOpenRouterConnect()}
            >
              连接 OpenRouter (PKCE OAuth)
            </button>
          </div>
        )}

        {!isMobile || adapterKind === "openrouter_oauth" ? (
          <>
            {formError ? (
              <div className="drawer__error" role="alert">
                {formError}
              </div>
            ) : null}
            {formSuccess ? (
              <div className="drawer__notice" role="status">
                {formSuccess}
              </div>
            ) : null}
          </>
        ) : null}
      </form>
    </div>
  );
}
