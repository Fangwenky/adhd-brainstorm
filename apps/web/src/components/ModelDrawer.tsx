import type { AdapterKind, ProviderProfile } from "@adhd-brainstorm/shared";
import { type FormEvent, useEffect, useState } from "react";
import {
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  OPENROUTER_API_BASE_URL,
} from "../adapters/model/index.js";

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

export interface ModelSettingsContentProps {
  readonly active: boolean;
  readonly profiles: readonly ProviderProfile[];
  readonly defaultProfileId: string | null;
  readonly localSecretProfileIds: ReadonlySet<string>;
  readonly statusNotice: string | null;
  readonly enablePromptCache?: boolean;
  readonly onTogglePromptCache?: (enabled: boolean) => void;
  readonly onSaveProfile: (
    input: SaveProviderProfileInput,
  ) => Promise<{ ok: boolean; error?: string }>;
  readonly onDeleteProfile: (profileId: string) => Promise<void>;
  readonly onSetDefaultProfile: (profileId: string) => void;
  readonly onUnlockEncryptedSecret: (
    profileId: string,
    passphrase: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  readonly onConnectOpenRouter: (input: {
    readonly profileId?: string;
    readonly name: string;
    readonly defaultModel: string;
  }) => Promise<{ ok: boolean; error?: string }>;
}

export interface ModelDrawerProps extends Omit<ModelSettingsContentProps, "active"> {
  readonly open: boolean;
  readonly onClose: () => void;
}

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

export function ModelSettingsContent({
  active,
  profiles,
  defaultProfileId,
  localSecretProfileIds,
  statusNotice,
  enablePromptCache,
  onTogglePromptCache,
  onSaveProfile,
  onDeleteProfile,
  onSetDefaultProfile,
  onUnlockEncryptedSecret,
  onConnectOpenRouter,
}: ModelSettingsContentProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adapterKind, setAdapterKind] = useState<ConfigurableAdapterKind>("openai_compat");
  const [name, setName] = useState("OpenAI");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_OPENAI_BASE_URL);
  const [defaultModel, setDefaultModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [useProxy, setUseProxy] = useState(false);
  const [enableE2eeSync, setEnableE2eeSync] = useState(false);
  const [e2eePassphrase, setE2eePassphrase] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const [unlockTargetId, setUnlockTargetId] = useState<string | null>(null);
  const [unlockPassphrase, setUnlockPassphrase] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) {
      setApiKey("");
      setE2eePassphrase("");
      setUnlockTargetId(null);
      setUnlockPassphrase("");
      setFormError(null);
      setFormSuccess(null);
      setUnlockError(null);
    }
  }, [active]);

  const hasActiveRealModel = profiles.some((p) => localSecretProfileIds.has(p.id));

  const resetForm = (nextKind: ConfigurableAdapterKind = "openai_compat") => {
    const preset = ADAPTER_DEFAULTS[nextKind];
    setEditingId(null);
    setAdapterKind(nextKind);
    setName(preset.label);
    setBaseUrl(preset.baseUrl);
    setDefaultModel(preset.model);
    setApiKey("");
    setUseProxy(false);
    setEnableE2eeSync(false);
    setE2eePassphrase("");
    setFormError(null);
  };

  const handleSelectKind = (nextKind: ConfigurableAdapterKind) => {
    const preset = ADAPTER_DEFAULTS[nextKind];
    setAdapterKind(nextKind);
    if (!editingId) {
      setName(preset.label);
      setBaseUrl(preset.baseUrl);
      setDefaultModel(preset.model);
    } else {
      setBaseUrl(preset.baseUrl);
    }
    setFormError(null);
  };

  const handleEditProfile = (profile: ProviderProfile) => {
    if (profile.adapterKind === "local_cli") {
      return;
    }
    setEditingId(profile.id);
    setAdapterKind(profile.adapterKind);
    setName(profile.name);
    setBaseUrl(profile.baseUrl || ADAPTER_DEFAULTS[profile.adapterKind].baseUrl);
    setDefaultModel(profile.defaultModel || ADAPTER_DEFAULTS[profile.adapterKind].model);
    setApiKey("");
    setUseProxy(profile.config.useProxy === true);
    setEnableE2eeSync(profile.syncScope === "cloud" && profile.encryptedSecret !== null);
    setE2eePassphrase("");
    setFormError(null);
    setFormSuccess(null);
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
    if (enableE2eeSync && e2eePassphrase.trim().length === 0) {
      setFormError("开启端到端加密同步密钥时必须提供加密口令");
      return;
    }

    setSubmitting(true);
    try {
      const result = await onSaveProfile({
        ...(editingId ? { id: editingId } : {}),
        name: trimmedName,
        adapterKind,
        baseUrl: baseUrl.trim(),
        defaultModel: trimmedModel,
        apiKey: apiKey.trim(),
        useProxy,
        enableE2eeSync,
        e2eePassphrase,
        setAsDefault: !hasActiveRealModel || editingId === defaultProfileId,
      });
      if (!result.ok) {
        setFormError(result.error ?? "保存模型配置失败");
      } else {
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
    setFormError(null);
    setFormSuccess(null);
    try {
      await onDeleteProfile(profileId);
      if (editingId === profileId) {
        resetForm("openai_compat");
      }
      if (unlockTargetId === profileId) {
        setUnlockTargetId(null);
        setUnlockPassphrase("");
        setUnlockError(null);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除模型配置失败");
    }
  };

  const handleUnlockSubmit = async (profileId: string) => {
    setUnlockError(null);
    try {
      const res = await onUnlockEncryptedSecret(profileId, unlockPassphrase);
      if (!res.ok) {
        setUnlockError(res.error ?? "口令不正确或密文无效");
        return;
      }
      setUnlockTargetId(null);
      setUnlockPassphrase("");
      setFormSuccess("端到端加密密钥已解锁至本机");
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : "解密失败，请核对口令");
    }
  };

  return (
    <div className="settings-pane__stack">
      {statusNotice ? (
        <div className="drawer__notice" role="status">
          {statusNotice}
        </div>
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
              const needsUnlock = !hasLocalKey && profile.encryptedSecret !== null;
              const isProxy = profile.config.useProxy === true;

              return (
                <div key={profile.id} className="drawer__item">
                  <div className="drawer__item-head">
                    <strong>{profile.name}</strong>
                    <div className="drawer__tags">
                      {isDefault ? <span className="drawer__tag is-solid">默认</span> : null}
                      {hasLocalKey ? (
                        <span className="drawer__tag">已就绪</span>
                      ) : needsUnlock ? (
                        <span className="drawer__tag">待解锁</span>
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
                  <div className="drawer__item-actions">
                    {!isDefault && hasLocalKey ? (
                      <button
                        type="button"
                        className="drawer__btn-ghost"
                        onClick={() => onSetDefaultProfile(profile.id)}
                      >
                        设为默认
                      </button>
                    ) : null}
                    {needsUnlock ? (
                      <button
                        type="button"
                        className="drawer__btn-ghost"
                        onClick={() => {
                          setUnlockTargetId(unlockTargetId === profile.id ? null : profile.id);
                          setUnlockPassphrase("");
                          setUnlockError(null);
                        }}
                      >
                        解锁密钥
                      </button>
                    ) : null}
                    {profile.adapterKind !== "local_cli" ? (
                      <button
                        type="button"
                        className="drawer__btn-ghost"
                        onClick={() => handleEditProfile(profile)}
                      >
                        编辑
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      onClick={() => void handleDeleteProfileClick(profile.id)}
                    >
                      删除
                    </button>
                  </div>

                  {unlockTargetId === profile.id ? (
                    <div className="drawer__subform">
                      <input
                        type="password"
                        className="drawer__input"
                        aria-label="输入加密口令解锁密钥"
                        placeholder="输入端到端加密口令…"
                        value={unlockPassphrase}
                        onChange={(e) => setUnlockPassphrase(e.target.value)}
                      />
                      <button
                        type="button"
                        className="drawer__btn-primary"
                        onClick={() => void handleUnlockSubmit(profile.id)}
                      >
                        解密并保存到本机
                      </button>
                      {unlockError ? <div className="drawer__error">{unlockError}</div> : null}
                    </div>
                  ) : null}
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
            onChange={(e) => setName(e.target.value)}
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
            onChange={(e) => setDefaultModel(e.target.value)}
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
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={ADAPTER_DEFAULTS[adapterKind].baseUrl}
              />
            </label>

            <label className="drawer__field">
              <span className="drawer__label">
                API Key（默认仅存本机 local_secrets，永不明文入云）
              </span>
              <input
                type="password"
                className="drawer__input"
                aria-label="API Key"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={editingId ? "留空则保持当前本机密钥不变" : "sk-..."}
                autoComplete="off"
              />
            </label>

            <label className="drawer__check">
              <input
                type="checkbox"
                checked={useProxy}
                onChange={(e) => setUseProxy(e.target.checked)}
              />
              <span>经由我的 Worker 代理解决 CORS</span>
            </label>

            <label className="drawer__check">
              <input
                type="checkbox"
                checked={enableE2eeSync}
                onChange={(e) => setEnableE2eeSync(e.target.checked)}
              />
              <span>跨设备端到端加密同步 API Key (AES-256-GCM)</span>
            </label>

            {enableE2eeSync ? (
              <label className="drawer__field">
                <span className="drawer__label">端到端加密口令</span>
                <input
                  type="password"
                  className="drawer__input"
                  aria-label="端到端加密口令"
                  value={e2eePassphrase}
                  onChange={(e) => setE2eePassphrase(e.target.value)}
                  placeholder="用于本地加密密钥，服务端不可见"
                  autoComplete="new-password"
                />
              </label>
            ) : null}

            <div className="drawer__form-actions">
              {editingId ? (
                <button
                  type="button"
                  className="drawer__btn-ghost"
                  onClick={() => resetForm("openai_compat")}
                >
                  取消编辑
                </button>
              ) : null}
              <button type="submit" className="drawer__btn-primary" disabled={submitting}>
                {submitting ? "保存中…" : editingId ? "更新配置" : "保存模型"}
              </button>
            </div>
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
      </form>
    </div>
  );
}

export function ModelDrawer({ open, onClose, ...rest }: ModelDrawerProps) {
  if (!open) {
    return null;
  }
  const hasActiveRealModel = rest.profiles.some((p) => rest.localSecretProfileIds.has(p.id));
  return (
    <aside
      className="drawer"
      role="dialog"
      aria-label="模型配置抽屉"
      onKeyDown={(e) => {
        if (isImeComposingEvent(e)) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="drawer__header">
        <div className="drawer__title-row">
          <h2 className="drawer__title">模型配置</h2>
          <span className="drawer__badge">{hasActiveRealModel ? "BYOK 就绪" : "Demo"}</span>
        </div>
        <button type="button" className="drawer__close" onClick={onClose} aria-label="关闭模型抽屉">
          关闭
        </button>
      </div>
      <ModelSettingsContent active={open} {...rest} />
    </aside>
  );
}
