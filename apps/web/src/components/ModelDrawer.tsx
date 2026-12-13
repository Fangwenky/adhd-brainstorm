import type { AdapterKind, ProviderProfile } from "@adhd-brainstorm/shared";
import { type FormEvent, useEffect, useState } from "react";
import {
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  OPENROUTER_API_BASE_URL,
  shouldDefaultUseProxyForUrl,
} from "../adapters/model/index.js";
import type { LegacyVaultMigrationResult } from "../hooks/useCloudAndModelRuntime.js";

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
  readonly onMigrateLegacyVaultSecrets?: (
    legacyPassphrase: string,
  ) => Promise<LegacyVaultMigrationResult>;
  readonly onDismissLegacyVaultMigration?: () => void;
  readonly onConnectOpenRouter: (input: {
    readonly profileId?: string;
    readonly name: string;
    readonly defaultModel: string;
  }) => Promise<{ ok: boolean; error?: string }>;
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
  cloudProxyAvailable = false,
  masterKeyReady = false,
  legacyVaultProfileIds = [],
  enablePromptCache,
  onTogglePromptCache,
  onSaveProfile,
  onDeleteProfile,
  onSetDefaultProfile,
  onMigrateLegacyVaultSecrets,
  onDismissLegacyVaultMigration,
  onConnectOpenRouter,
}: ModelSettingsContentProps) {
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

  const [legacyPassphrase, setLegacyPassphrase] = useState("");
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const [legacyError, setLegacyError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) {
      setApiKey("");
      setLegacyPassphrase("");
      setFormError(null);
      setFormSuccess(null);
      setLegacyError(null);
      if (editingId === null) {
        setUseProxyTouched(false);
      }
    }
  }, [active, editingId]);

  useEffect(() => {
    if (editingId === null && !useProxyTouched) {
      setUseProxy(shouldDefaultUseProxyForUrl(baseUrl, cloudProxyAvailable));
    }
  }, [baseUrl, cloudProxyAvailable, editingId, useProxyTouched]);

  const hasActiveRealModel = profiles.some((p) => localSecretProfileIds.has(p.id));

  const resetForm = (nextKind: ConfigurableAdapterKind = "openai_compat") => {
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

              return (
                <div key={profile.id} className="drawer__item">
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
                onChange={(e) => {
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
                onChange={(e) => setApiKey(e.target.value)}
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
