import type {
  DefaultAgentMode,
  SearchProviderId,
  SyncedResearchSettings,
} from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

export interface SaveResearchSettingsInput {
  readonly defaultSearchProvider: SearchProviderId;
  readonly defaultAgentMode?: DefaultAgentMode;
  readonly keyProvider?: SearchProviderId;
  readonly apiKey?: string;
  readonly clearApiKey?: boolean;
}

export interface ResearchSettingsSaveResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface TestResearchSearchInput {
  readonly provider: SearchProviderId;
  readonly apiKey?: string;
}

export type ResearchSearchTestResult =
  | {
      readonly ok: true;
      readonly resultCount: number;
      readonly latencyMs: number;
      readonly message?: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface ResearchSettingsSectionProps {
  readonly settings: SyncedResearchSettings;
  readonly savedKeyProviders?: ReadonlySet<SearchProviderId> | readonly SearchProviderId[];
  readonly masterKeyReady?: boolean;
  readonly className?: string;
  readonly onSave: (
    input: SaveResearchSettingsInput,
  ) => Promise<ResearchSettingsSaveResult> | ResearchSettingsSaveResult;
  readonly onTestSearch?: (input: TestResearchSearchInput) => Promise<ResearchSearchTestResult>;
}

interface SearchProviderMeta {
  readonly id: SearchProviderId;
  readonly label: string;
  readonly description: string;
  readonly badge?: string;
  readonly supportsApiKey: boolean;
  readonly keyOptional?: boolean;
  readonly keyPlaceholder?: string;
}

export const RESEARCH_SEARCH_PROVIDERS: readonly SearchProviderMeta[] = [
  {
    id: "auto",
    label: "自动选择",
    description: "优先使用已配搜索源，未配置时回退模型内置联网",
    supportsApiKey: false,
  },
  {
    id: "provider_native",
    label: "模型内置联网",
    description: "零额外 Key，调用模型原生搜索与联网能力",
    supportsApiKey: false,
  },
  {
    id: "tavily",
    label: "Tavily",
    badge: "推荐",
    description: "专为研究优化，支持浏览器直连并自带正文抽取",
    supportsApiKey: true,
    keyPlaceholder: "tvly-...",
  },
  {
    id: "brave",
    label: "Brave Search",
    description: "独立网页索引，隐私友好",
    supportsApiKey: true,
    keyPlaceholder: "BSA...",
  },
  {
    id: "exa",
    label: "Exa",
    description: "语义检索，擅长论文与技术文档深挖",
    supportsApiKey: true,
    keyPlaceholder: "exa-...",
  },
  {
    id: "serper",
    label: "Serper",
    description: "Google 搜索结果，高性价比低延迟",
    supportsApiKey: true,
    keyPlaceholder: "输入 Serper API Key",
  },
  {
    id: "jina",
    label: "Jina Reader",
    description: "将公开网页转为干净 Markdown 正文（留空可用免费额度）",
    supportsApiKey: true,
    keyOptional: true,
    keyPlaceholder: "jina_...（选填，留空使用免费额度）",
  },
  {
    id: "off",
    label: "关闭联网",
    description: "探索模式仅使用画布内容与模型内置知识",
    supportsApiKey: false,
  },
];

type InlineStatusState =
  | { readonly phase: "idle" }
  | { readonly phase: "testing" }
  | {
      readonly phase: "test_ok";
      readonly resultCount: number;
      readonly latencyMs: number;
      readonly message?: string;
    }
  | { readonly phase: "test_err"; readonly error: string }
  | { readonly phase: "saving" }
  | { readonly phase: "saved" }
  | { readonly phase: "save_err"; readonly error: string };

const CARD_SELECTED_STYLE: CSSProperties = {
  background: "var(--surface-card)",
  border: "1.5px solid var(--ink-1)",
  color: "var(--ink-1)",
  borderRadius: "var(--r-ctl)",
};

const CARD_IDLE_STYLE: CSSProperties = {
  background: "var(--surface-canvas)",
  border: "1px solid var(--line-3)",
  color: "var(--ink-1)",
  borderRadius: "var(--r-ctl)",
};

const BADGE_STYLE: CSSProperties = {
  background: "var(--ink-1)",
  color: "var(--on-ink)",
  borderRadius: "var(--r-pill)",
};

const MUTED_STYLE: CSSProperties = {
  color: "var(--ink-3)",
};

const SECONDARY_TEXT_STYLE: CSSProperties = {
  color: "var(--ink-2)",
};

function normalizeProviderSet(
  settings: SyncedResearchSettings,
  savedKeyProviders?: ReadonlySet<SearchProviderId> | readonly SearchProviderId[],
): ReadonlySet<string> {
  const set = new Set<string>();
  if (settings.encryptedProviderVault) {
    for (const key of Object.keys(settings.encryptedProviderVault)) {
      set.add(key);
    }
  }
  if (savedKeyProviders) {
    for (const provider of savedKeyProviders) {
      set.add(provider);
    }
  }
  return set;
}

/**
 * Settings drawer "联网研究" tab content (Designer spec §5, monochrome B&W, zero hard caps).
 * Supports all 8 `SearchProviderId` options (`auto`, `provider_native`, `tavily`, `brave`,
 * `exa`, `serper`, `jina`, `off`), E2EE API key entry with visibility toggle, save, and
 * monochrome inline connection testing. Intentionally contains ZERO step/query/page cap controls.
 */
export const ResearchSettingsSection = memo(function ResearchSettingsSection({
  settings,
  savedKeyProviders,
  masterKeyReady = false,
  className,
  onSave,
  onTestSearch,
}: ResearchSettingsSectionProps) {
  const apiKeyInputId = useId();
  const [selectedProvider, setSelectedProvider] = useState<SearchProviderId>(
    settings.defaultSearchProvider,
  );
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [clearSavedKey, setClearSavedKey] = useState(false);
  const [status, setStatus] = useState<InlineStatusState>({ phase: "idle" });

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const prevExternalProviderRef = useRef(settings.defaultSearchProvider);
  const cardRefs = useRef<Map<SearchProviderId, HTMLButtonElement | null>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevExternalProviderRef.current === settings.defaultSearchProvider) {
      return;
    }
    prevExternalProviderRef.current = settings.defaultSearchProvider;
    requestSeqRef.current += 1;
    setSelectedProvider(settings.defaultSearchProvider);
    setApiKeyInput("");
    setClearSavedKey(false);
    setShowApiKey(false);
    setStatus({ phase: "idle" });
  }, [settings.defaultSearchProvider]);

  const savedSet = useMemo(
    () => normalizeProviderSet(settings, savedKeyProviders),
    [settings, savedKeyProviders],
  );

  const activeProviderMeta = useMemo(
    () =>
      RESEARCH_SEARCH_PROVIDERS.find((item) => item.id === selectedProvider) ??
      RESEARCH_SEARCH_PROVIDERS[0],
    [selectedProvider],
  );

  const hasSavedKeyForSelected = savedSet.has(selectedProvider) && !clearSavedKey;
  const isSaving = status.phase === "saving";
  const isBusy = isSaving || status.phase === "testing";
  const testBlockedByPendingKeyClear = Boolean(
    activeProviderMeta?.supportsApiKey &&
      !activeProviderMeta.keyOptional &&
      clearSavedKey &&
      apiKeyInput.trim().length === 0,
  );

  const handleSelectProvider = (providerId: SearchProviderId) => {
    if (isSaving || saveInFlightRef.current) {
      return;
    }
    requestSeqRef.current += 1;
    setSelectedProvider(providerId);
    setApiKeyInput("");
    setClearSavedKey(false);
    setShowApiKey(false);
    setStatus({ phase: "idle" });
  };

  const handleCardKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (isSaving || saveInFlightRef.current) {
      return;
    }
    const count = RESEARCH_SEARCH_PROVIDERS.length;
    let nextIndex = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIndex = (index + 1) % count;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIndex = (index - 1 + count) % count;
    }
    if (nextIndex >= 0) {
      e.preventDefault();
      const target = RESEARCH_SEARCH_PROVIDERS[nextIndex];
      if (target) {
        handleSelectProvider(target.id);
        cardRefs.current.get(target.id)?.focus();
      }
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy || saveInFlightRef.current) {
      return;
    }
    saveInFlightRef.current = true;
    const seq = ++requestSeqRef.current;
    setStatus({ phase: "saving" });
    const trimmedKey = apiKeyInput.trim();
    try {
      const result = await onSave({
        defaultSearchProvider: selectedProvider,
        ...(settings.defaultAgentMode !== undefined
          ? { defaultAgentMode: settings.defaultAgentMode }
          : {}),
        ...(activeProviderMeta?.supportsApiKey ? { keyProvider: selectedProvider } : {}),
        ...(activeProviderMeta?.supportsApiKey && trimmedKey.length > 0
          ? { apiKey: trimmedKey }
          : {}),
        ...(activeProviderMeta?.supportsApiKey && clearSavedKey ? { clearApiKey: true } : {}),
      });
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      if (result.ok) {
        setApiKeyInput("");
        setClearSavedKey(false);
        setShowApiKey(false);
        setStatus({ phase: "saved" });
      } else {
        setStatus({ phase: "save_err", error: result.error ?? "保存失败，请重试" });
      }
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setStatus({
        phase: "save_err",
        error: err instanceof Error ? err.message : "保存失败，请重试",
      });
    } finally {
      saveInFlightRef.current = false;
    }
  };

  const handleTestSearch = async () => {
    if (
      !onTestSearch ||
      isBusy ||
      saveInFlightRef.current ||
      selectedProvider === "off" ||
      testBlockedByPendingKeyClear
    ) {
      return;
    }
    const seq = ++requestSeqRef.current;
    setStatus({ phase: "testing" });
    const trimmedKey = apiKeyInput.trim();
    try {
      const result = await onTestSearch({
        provider: selectedProvider,
        ...(activeProviderMeta?.supportsApiKey && trimmedKey.length > 0
          ? { apiKey: trimmedKey }
          : {}),
      });
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      if (result.ok) {
        setStatus({
          phase: "test_ok",
          resultCount: result.resultCount,
          latencyMs: result.latencyMs,
          ...(result.message !== undefined ? { message: result.message } : {}),
        });
      } else {
        setStatus({ phase: "test_err", error: result.error });
      }
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setStatus({
        phase: "test_err",
        error: err instanceof Error ? err.message : "连接测试失败",
      });
    }
  };

  return (
    <form
      className={["research-settings", className ?? ""].filter(Boolean).join(" ")}
      data-research-settings="true"
      onSubmit={handleSave}
    >
      <div className="drawer__section-head">
        <span>搜索提供方</span>
        <span className="research-settings__hint" style={MUTED_STYLE}>
          探索模式按需联网调研，无步数或搜索次数硬上限
        </span>
      </div>

      <div className="research-settings__grid" role="radiogroup" aria-label="搜索提供方">
        {RESEARCH_SEARCH_PROVIDERS.map((provider, idx) => {
          const isSelected = selectedProvider === provider.id;
          const hasKey = savedSet.has(provider.id);
          return (
            // biome-ignore lint/a11y/useSemanticElements: card-style radio option inside WAI-ARIA radiogroup
            <button
              key={provider.id}
              ref={(el) => {
                cardRefs.current.set(provider.id, el);
              }}
              type="button"
              role="radio"
              aria-checked={isSelected}
              tabIndex={isSelected ? 0 : -1}
              disabled={isSaving}
              className={["research-settings__card", isSelected ? "is-selected" : ""]
                .filter(Boolean)
                .join(" ")}
              data-search-provider={provider.id}
              style={isSelected ? CARD_SELECTED_STYLE : CARD_IDLE_STYLE}
              onClick={() => handleSelectProvider(provider.id)}
              onKeyDown={(e) => handleCardKeyDown(e, idx)}
            >
              <span className="research-settings__card-head">
                <span className="research-settings__card-title">{provider.label}</span>
                {provider.badge && (
                  <span className="research-settings__badge" style={BADGE_STYLE}>
                    {provider.badge}
                  </span>
                )}
                {provider.supportsApiKey && hasKey && (
                  <span className="research-settings__key-tag" style={MUTED_STYLE}>
                    已配密钥
                  </span>
                )}
              </span>
              <span className="research-settings__card-desc" style={MUTED_STYLE}>
                {provider.description}
              </span>
            </button>
          );
        })}
      </div>

      {activeProviderMeta?.supportsApiKey && (
        <div className="drawer__field research-settings__key-field" data-research-key-field="true">
          <div className="research-settings__key-head">
            <label htmlFor={apiKeyInputId} className="research-settings__label">
              {activeProviderMeta.label} API Key
              {activeProviderMeta.keyOptional ? "（选填）" : ""}
            </label>
            <span className="research-settings__vault-note" style={MUTED_STYLE}>
              {masterKeyReady
                ? "端到端加密存储 · 同步至云端"
                : "仅保存在本机安全存储 · 登录后自动加密同步"}
            </span>
          </div>

          <div className="research-settings__key-input-row">
            <input
              id={apiKeyInputId}
              type={showApiKey ? "text" : "password"}
              className="drawer__input research-settings__key-input"
              autoComplete="off"
              spellCheck={false}
              value={apiKeyInput}
              disabled={isBusy}
              placeholder={
                hasSavedKeyForSelected
                  ? "已保存加密密钥（留空保持不变）"
                  : (activeProviderMeta.keyPlaceholder ?? "输入 API Key")
              }
              onChange={(e) => {
                setApiKeyInput(e.target.value);
                setClearSavedKey(false);
                if (status.phase !== "idle") {
                  setStatus({ phase: "idle" });
                }
              }}
            />
            <button
              type="button"
              className="drawer__btn-secondary research-settings__reveal-btn"
              aria-pressed={showApiKey}
              aria-label={showApiKey ? "隐藏密钥" : "显示密钥"}
              onClick={() => setShowApiKey((prev) => !prev)}
            >
              {showApiKey ? "隐藏" : "显示"}
            </button>
            {hasSavedKeyForSelected && (
              <button
                type="button"
                className="drawer__btn-secondary research-settings__clear-key-btn"
                disabled={isBusy}
                onClick={() => {
                  requestSeqRef.current += 1;
                  setApiKeyInput("");
                  setClearSavedKey(true);
                  setStatus({ phase: "idle" });
                }}
              >
                清除密钥
              </button>
            )}
          </div>

          {clearSavedKey && (
            <p className="research-settings__clear-hint" style={SECONDARY_TEXT_STYLE}>
              {activeProviderMeta.keyOptional
                ? `将在点击「保存配置」后清除当前已保存的 ${activeProviderMeta.label} 密钥。`
                : `将在点击「保存配置」后清除当前已保存的 ${activeProviderMeta.label} 密钥；如需测试搜索，请先保存配置或输入新密钥。`}
            </p>
          )}
        </div>
      )}

      {selectedProvider === "off" && (
        <p className="research-settings__off-note" style={MUTED_STYLE}>
          已关闭联网搜索：探索模式将仅基于当前画布节点、用户粘贴资料与模型内置知识进行发散与建图。
        </p>
      )}

      <div className="research-settings__actions">
        <button type="submit" className="drawer__btn-primary" disabled={isBusy}>
          {status.phase === "saving" ? "保存中…" : "保存配置"}
        </button>

        {selectedProvider !== "off" && (
          <button
            type="button"
            className="drawer__btn-secondary"
            disabled={isBusy || !onTestSearch || testBlockedByPendingKeyClear}
            title={testBlockedByPendingKeyClear ? "请先保存清除操作或输入新的 API Key" : undefined}
            onClick={handleTestSearch}
          >
            {status.phase === "testing" ? "测试中…" : "测试搜索"}
          </button>
        )}

        <div
          className="research-settings__status"
          role="status"
          aria-live="polite"
          data-research-status={status.phase}
        >
          {status.phase === "testing" && <span style={SECONDARY_TEXT_STYLE}>● 正在测试搜索…</span>}
          {status.phase === "test_ok" && (
            <span>
              ✓ 连接正常 · 返回 {status.resultCount} 条结果 · {status.latencyMs}ms
              {status.message ? ` · ${status.message}` : ""}
            </span>
          )}
          {status.phase === "test_err" && (
            <span>
              <strong>× 验证失败：</strong>
              <span style={SECONDARY_TEXT_STYLE}>{status.error}</span>
            </span>
          )}
          {status.phase === "saved" && <span>✓ 已保存联网研究配置</span>}
          {status.phase === "save_err" && (
            <span>
              <strong>× 保存失败：</strong>
              <span style={SECONDARY_TEXT_STYLE}>{status.error}</span>
            </span>
          )}
        </div>
      </div>
    </form>
  );
});
