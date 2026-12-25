import {
  type CanvasNodeKind,
  DEFAULT_SYNCED_RESEARCH_SETTINGS,
  FONT_SCALE_FACTORS,
  type FontScaleId,
  normalizeVisibleNodeKind,
  type ProviderProfile,
  type SearchProviderId,
  type SyncedResearchSettings,
  type ThemeId,
  type Workspace,
} from "@adhd-brainstorm/shared";
import { type CSSProperties, memo, useEffect, useRef, useState } from "react";
import type { ModelConnectionTestResult } from "../adapters/model/index.js";
import { ATLAS_LOD_METRICS, clampWorkspaceSummary } from "../canvas/atlasLod.js";
import type { CanvasWheelMode, DetectedWheelSource } from "../canvas/wheelInputClassifier.js";
import type { LegacyVaultMigrationResult } from "../hooks/useCloudAndModelRuntime.js";
import { useIsMobileViewport } from "../hooks/useIsMobileViewport.js";
import type { MotionPreference } from "../persistence/localPreferences.js";
import { getShortcutLabel } from "../platform/shortcuts.js";
import type { AuthActionResult, CloudAuthStatus } from "../sync/authClient.js";
import type { SyncEngineSnapshot } from "../sync/syncEngine.js";
import { CARD_KIND_META, CardKindGlyph, ORDERED_CARD_KINDS } from "./CardKindGlyph.js";
import { ExportSettingsContent } from "./ExportDrawer.js";
import {
  ModelSettingsContent,
  type SaveProviderProfileInput,
  type TestProviderProfileInput,
} from "./ModelDrawer.js";
import {
  type ResearchSearchTestResult,
  type ResearchSettingsSaveResult,
  ResearchSettingsSection,
  type SaveResearchSettingsInput,
  type TestResearchSearchInput,
} from "./ResearchSettingsSection.js";
import { SyncSettingsContent } from "./SyncDrawer.js";

export type SettingsTabId = "models" | "research" | "sync" | "canvas" | "appearance" | "data";

export interface WorkspaceMetadataPatch {
  readonly title?: string;
  readonly summary?: string;
  readonly defaultCardKind?: CanvasNodeKind;
}

export interface SettingsModalProps {
  readonly open: boolean;
  readonly activeTab: SettingsTabId;
  readonly initialTab?: SettingsTabId | "model";
  readonly isMobileViewport?: boolean;
  readonly onSelectTab: (tab: SettingsTabId) => void;
  readonly onClose: () => void;

  // Context
  readonly mode: "atlas" | "workspace";
  readonly activeWorkspace: Workspace | null;
  readonly workspaces: readonly Workspace[];

  // Tab 1: Models
  readonly profiles: readonly ProviderProfile[];
  readonly defaultProfileId: string | null;
  readonly localSecretProfileIds: ReadonlySet<string>;
  readonly statusNotice: string | null;
  readonly masterKeyReady?: boolean;
  readonly legacyVaultProfileIds?: readonly string[];
  readonly enablePromptCache: boolean;
  readonly onTogglePromptCache: (enabled: boolean) => void;
  readonly onSaveProfile: (
    input: SaveProviderProfileInput,
  ) => Promise<{ ok: boolean; error?: string }>;
  readonly onDeleteProfile: (profileId: string) => Promise<void>;
  readonly onSetDefaultProfile: (profileId: string) => void;
  readonly onTestProfileConnection?: (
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

  // Tab 2: Web Research
  readonly researchSettings?: SyncedResearchSettings;
  readonly savedResearchKeyProviders?: ReadonlySet<SearchProviderId> | readonly SearchProviderId[];
  readonly onSaveResearchSettings?: (
    input: SaveResearchSettingsInput,
  ) => Promise<ResearchSettingsSaveResult> | ResearchSettingsSaveResult;
  readonly onTestResearchSearch?: (
    input: TestResearchSearchInput,
  ) => Promise<ResearchSearchTestResult>;

  // Tab 2: Sync & Security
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

  // Tab 3: Canvas
  readonly defaultNewWorkspaceCardKind: CanvasNodeKind;
  readonly onChangeDefaultNewWorkspaceCardKind: (kind: CanvasNodeKind) => void;
  readonly onUpdateWorkspace: (workspaceId: string, patch: WorkspaceMetadataPatch) => void;
  readonly canvasWheelMode?: CanvasWheelMode;
  readonly detectedWheelDevice?: DetectedWheelSource | null;
  readonly onChangeCanvasWheelMode?: (mode: CanvasWheelMode) => void;
  readonly onRedetectWheelDevice?: () => void;
  readonly isPureTouchDevice?: boolean;

  // Tab 4: Appearance
  readonly theme: ThemeId;
  readonly onChangeTheme: (theme: ThemeId) => void;
  readonly fontScale?: FontScaleId;
  readonly onChangeFontScale?: (fontScale: FontScaleId) => void;
  readonly reducedMotion: boolean;
  readonly motionPreference: MotionPreference;
  readonly onChangeMotionPreference: (pref: "full" | "reduced") => void;
  readonly atlasFloatEnabled: boolean;
  readonly onToggleAtlasFloat: (enabled: boolean) => void;

  // Tab 5: Data
  readonly onExportCurrentWorkspace: () => void;
  readonly onExportAtlas: () => void;
  readonly onExportCurrentWorkspaceJson: () => void;
  readonly onExportAtlasJson: () => void;
  readonly onCreateBlankWorkspace: (title?: string) => Promise<void>;
  readonly onResetDemoDataset: () => Promise<void>;
}

const SETTINGS_TABS: readonly {
  readonly id: SettingsTabId;
  readonly label: string;
  readonly mobileLabel?: string;
}[] = [
  { id: "models", label: "模型" },
  { id: "research", label: "联网研究", mobileLabel: "联网" },
  { id: "sync", label: "同步与安全" },
  { id: "canvas", label: "画布" },
  { id: "appearance", label: "外观" },
  { id: "data", label: "数据" },
];

const FONT_SCALE_OPTIONS: readonly { readonly id: FontScaleId; readonly label: string }[] = [
  { id: "compact", label: "紧凑" },
  { id: "standard", label: "标准" },
  { id: "large", label: "偏大" },
  { id: "xlarge", label: "超大" },
];

const CANVAS_WHEEL_MODE_OPTIONS: readonly {
  readonly id: CanvasWheelMode;
  readonly label: string;
}[] = [
  { id: "auto", label: "自动" },
  { id: "trackpad", label: "触控板" },
  { id: "mouse", label: "鼠标" },
];

const CANVAS_WHEEL_MODE_HINTS: Readonly<Record<CanvasWheelMode, string>> = {
  auto: "自动：触控板双指平移、捏合缩放；鼠标滚轮缩放、按住空白拖动平移",
  trackpad: "双指平移，捏合缩放",
  mouse: "滚轮缩放，按住空白拖动平移",
};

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

interface WorkspaceEditRowProps {
  readonly workspace: Workspace;
  readonly onUpdateWorkspace: (workspaceId: string, patch: WorkspaceMetadataPatch) => void;
}

const WorkspaceEditRow = memo(function WorkspaceEditRow({
  workspace,
  onUpdateWorkspace,
}: WorkspaceEditRowProps) {
  const [titleDraft, setTitleDraft] = useState(workspace.title);
  const [summaryDraft, setSummaryDraft] = useState(workspace.summary);

  useEffect(() => {
    setTitleDraft(workspace.title);
  }, [workspace.title]);

  useEffect(() => {
    setSummaryDraft(workspace.summary);
  }, [workspace.summary]);

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (trimmed.length === 0) {
      setTitleDraft(workspace.title);
      return;
    }
    if (trimmed !== workspace.title) {
      onUpdateWorkspace(workspace.id, { title: trimmed });
    }
  };

  const commitSummary = () => {
    const clamped = clampWorkspaceSummary(summaryDraft);
    if (clamped !== summaryDraft) {
      setSummaryDraft(clamped);
    }
    if (clamped !== workspace.summary) {
      onUpdateWorkspace(workspace.id, { summary: clamped });
    }
  };

  return (
    <div className="settings-ws-row" data-settings-workspace-row={workspace.id}>
      <div className="settings-ws-row__top">
        <input
          type="text"
          className="drawer__input settings-ws-row__title-input"
          aria-label={`画布标题 ${workspace.title}`}
          value={titleDraft}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitTitle();
              e.currentTarget.blur();
            }
          }}
        />
        <select
          className="drawer__input settings-ws-row__kind-select"
          aria-label={`画布默认卡片类型 ${workspace.title}`}
          value={normalizeVisibleNodeKind(workspace.defaultCardKind ?? "note")}
          onChange={(e) =>
            onUpdateWorkspace(workspace.id, {
              defaultCardKind: e.target.value as CanvasNodeKind,
            })
          }
        >
          {ORDERED_CARD_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {CARD_KIND_META[kind].label}
            </option>
          ))}
        </select>
      </div>
      <input
        type="text"
        className="drawer__input settings-ws-row__summary-input"
        aria-label={`画布简介 ${workspace.title}`}
        placeholder="添加画布简介（最多 120 字）…"
        maxLength={ATLAS_LOD_METRICS.summaryMaxChars}
        value={summaryDraft}
        onChange={(e) => setSummaryDraft(e.target.value)}
        onBlur={commitSummary}
        onKeyDown={(e) => {
          if (isImeComposingEvent(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            commitSummary();
            e.currentTarget.blur();
          }
        }}
      />
    </div>
  );
});

export const SettingsModal = memo(function SettingsModal({
  open,
  activeTab,
  initialTab,
  isMobileViewport: isMobileViewportProp,
  onSelectTab,
  onClose,
  mode,
  activeWorkspace,
  workspaces,
  profiles,
  defaultProfileId,
  localSecretProfileIds,
  statusNotice,
  masterKeyReady = false,
  legacyVaultProfileIds = [],
  enablePromptCache,
  onTogglePromptCache,
  onSaveProfile,
  onDeleteProfile,
  onSetDefaultProfile,
  onTestProfileConnection,
  onMigrateLegacyVaultSecrets,
  onDismissLegacyVaultMigration,
  onConnectOpenRouter,
  onMobileRowMenuOpenChange,
  mobileRowMenuCloseSignal = 0,
  researchSettings = DEFAULT_SYNCED_RESEARCH_SETTINGS,
  savedResearchKeyProviders,
  onSaveResearchSettings,
  onTestResearchSearch,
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
  defaultNewWorkspaceCardKind,
  onChangeDefaultNewWorkspaceCardKind,
  onUpdateWorkspace,
  canvasWheelMode = "auto",
  detectedWheelDevice = null,
  onChangeCanvasWheelMode,
  onRedetectWheelDevice,
  isPureTouchDevice = false,
  theme,
  onChangeTheme,
  fontScale = "standard",
  onChangeFontScale,
  reducedMotion,
  motionPreference,
  onChangeMotionPreference,
  atlasFloatEnabled,
  onToggleAtlasFloat,
  onExportCurrentWorkspace,
  onExportAtlas,
  onExportCurrentWorkspaceJson,
  onExportAtlasJson,
  onCreateBlankWorkspace,
  onResetDemoDataset,
}: SettingsModalProps) {
  const detectedMobile = useIsMobileViewport();
  const isMobile = isMobileViewportProp ?? detectedMobile;
  const tabButtonRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>({});
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current && initialTab !== undefined) {
      const normalizedTab: SettingsTabId = initialTab === "model" ? "models" : initialTab;
      if (normalizedTab !== activeTab) {
        onSelectTab(normalizedTab);
      }
    }
    wasOpenRef.current = open;
  }, [activeTab, initialTab, onSelectTab, open]);

  useEffect(() => {
    if (!open || !isMobile) {
      return;
    }
    const activeBtn = tabButtonRefs.current[activeTab];
    if (activeBtn && typeof activeBtn.scrollIntoView === "function") {
      activeBtn.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [activeTab, isMobile, open]);

  if (!open) {
    return null;
  }

  const activeWorkspaces = workspaces.filter((ws) => ws.deletedAt === null);
  const inWorkspace = mode === "workspace" && activeWorkspace !== null;
  const effectiveReducedMotion =
    motionPreference === "reduced" ? true : motionPreference === "full" ? false : reducedMotion;

  return (
    <div
      className={`settings-scrim ${isMobile ? "is-mobile-fullscreen" : ""}`.trim()}
      data-ui-overlay="true"
    >
      <button
        type="button"
        className="settings-scrim__backdrop"
        data-settings-scrim="true"
        data-ui-overlay="true"
        aria-label="关闭设置背景遮罩"
        tabIndex={-1}
        onPointerDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
      <div
        className={`settings-modal ${isMobile ? "is-mobile-fullscreen" : ""}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        data-settings-modal="true"
        data-mobile-settings={isMobile ? "true" : undefined}
        data-ui-overlay="true"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (isImeComposingEvent(e)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <nav className="settings-modal__rail" aria-label="设置分类">
          <div className="settings-modal__rail-head">
            {isMobile ? (
              <button
                type="button"
                className="settings-modal__back-btn"
                data-settings-mobile-back="true"
                aria-label="关闭设置"
                onClick={onClose}
              >
                ‹
              </button>
            ) : null}
            <h2 className="settings-modal__title">设置</h2>
            {!isMobile ? (
              <kbd className="settings-modal__kbd">{getShortcutLabel("settings")}</kbd>
            ) : null}
          </div>
          <div
            className="settings-modal__tabs"
            role="tablist"
            aria-orientation={isMobile ? "horizontal" : "vertical"}
          >
            {SETTINGS_TABS.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabButtonRefs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-settings-tab={tab.id}
                  className={`settings-modal__tab ${selected ? "is-active" : ""}`}
                  onClick={(e) => {
                    onSelectTab(tab.id);
                    if (isMobile && typeof e.currentTarget.scrollIntoView === "function") {
                      e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest" });
                    }
                  }}
                >
                  {isMobile ? (tab.mobileLabel ?? tab.label) : tab.label}
                </button>
              );
            })}
          </div>
        </nav>

        <section
          className="settings-modal__pane"
          role="tabpanel"
          aria-label={SETTINGS_TABS.find((t) => t.id === activeTab)?.label ?? "设置"}
        >
          {!isMobile ? (
            <div className="settings-modal__pane-head">
              <h3 className="settings-modal__pane-title">
                {SETTINGS_TABS.find((t) => t.id === activeTab)?.label}
              </h3>
              <button
                type="button"
                className="drawer__close"
                aria-label="关闭设置"
                onClick={onClose}
              >
                关闭
              </button>
            </div>
          ) : null}

          <div className="settings-modal__pane-body settings__body">
            {activeTab === "models" ? (
              <ModelSettingsContent
                active={open && activeTab === "models"}
                isMobileViewport={isMobile}
                profiles={profiles}
                defaultProfileId={defaultProfileId}
                localSecretProfileIds={localSecretProfileIds}
                statusNotice={statusNotice}
                cloudProxyAvailable={authStatus.reachable && authStatus.authenticated}
                masterKeyReady={masterKeyReady}
                legacyVaultProfileIds={legacyVaultProfileIds}
                enablePromptCache={enablePromptCache}
                onTogglePromptCache={onTogglePromptCache}
                onSaveProfile={onSaveProfile}
                onDeleteProfile={onDeleteProfile}
                onSetDefaultProfile={onSetDefaultProfile}
                onTestConnection={onTestProfileConnection}
                onMigrateLegacyVaultSecrets={onMigrateLegacyVaultSecrets}
                onDismissLegacyVaultMigration={onDismissLegacyVaultMigration}
                onConnectOpenRouter={onConnectOpenRouter}
                onMobileRowMenuOpenChange={onMobileRowMenuOpenChange}
                mobileRowMenuCloseSignal={mobileRowMenuCloseSignal}
              />
            ) : null}

            {activeTab === "research" ? (
              <ResearchSettingsSection
                settings={researchSettings}
                savedKeyProviders={savedResearchKeyProviders}
                masterKeyReady={masterKeyReady}
                onSave={
                  onSaveResearchSettings ??
                  (async () => ({ ok: false, error: "当前环境不支持保存联网研究配置" }))
                }
                onTestSearch={onTestResearchSearch}
              />
            ) : null}

            {activeTab === "sync" ? (
              <SyncSettingsContent
                active={open && activeTab === "sync"}
                authStatus={authStatus}
                syncSnapshot={syncSnapshot}
                pendingOutboxCount={pendingOutboxCount}
                apiBaseUrl={apiBaseUrl}
                sessionExpiresAt={sessionExpiresAt}
                onChangeApiBaseUrl={onChangeApiBaseUrl}
                onReprobe={onReprobe}
                onOpenAuthGate={onOpenAuthGate}
                onOpenNativeConnect={onOpenNativeConnect}
                onUnbindServer={onUnbindServer}
                onSetUsername={onSetUsername}
                onLogout={onLogout}
                onChangePassword={onChangePassword}
              />
            ) : null}

            {activeTab === "canvas" ? (
              <div className="settings-pane__stack">
                {inWorkspace ? (
                  <section className="drawer__section">
                    <div className="settings-section-title">
                      当前画布 · {activeWorkspace.title || "未命名画布"}
                    </div>
                    <p className="drawer__desc">
                      双击画布空白处或点击左下新建按钮时，将按此默认类型创建卡片。
                    </p>
                    <fieldset
                      className="kind-tile-grid kind-tile-grid--three unstyled-fieldset"
                      aria-label="当前画布默认卡片类型"
                    >
                      {ORDERED_CARD_KINDS.map((kind) => {
                        const isSelected =
                          normalizeVisibleNodeKind(activeWorkspace.defaultCardKind ?? "note") ===
                          kind;
                        return (
                          <button
                            key={kind}
                            type="button"
                            aria-pressed={isSelected}
                            data-current-ws-default-kind={kind}
                            className={`kind-tile ${isSelected ? "is-active" : ""}`}
                            onClick={() => {
                              if (!isSelected) {
                                onUpdateWorkspace(activeWorkspace.id, { defaultCardKind: kind });
                              }
                            }}
                          >
                            <CardKindGlyph kind={kind} hasAiAnswer={false} size={12} />
                            <span>{CARD_KIND_META[kind].label}</span>
                          </button>
                        );
                      })}
                    </fieldset>
                  </section>
                ) : null}

                <section className="drawer__section">
                  <div className="settings-section-title">新画布默认卡片类型</div>
                  <p className="drawer__desc">
                    新建画布时自动继承此默认卡片类型，仍可在各画布内单独调整。
                  </p>
                  <fieldset
                    className="kind-tile-grid kind-tile-grid--three unstyled-fieldset"
                    aria-label="新画布默认卡片类型"
                  >
                    {ORDERED_CARD_KINDS.map((kind) => {
                      const isSelected =
                        normalizeVisibleNodeKind(defaultNewWorkspaceCardKind) === kind;
                      return (
                        <button
                          key={kind}
                          type="button"
                          aria-pressed={isSelected}
                          data-new-ws-default-kind={kind}
                          className={`kind-tile ${isSelected ? "is-active" : ""}`}
                          onClick={() => {
                            if (!isSelected) {
                              onChangeDefaultNewWorkspaceCardKind(kind);
                            }
                          }}
                        >
                          <CardKindGlyph kind={kind} hasAiAnswer={false} size={12} />
                          <span>{CARD_KIND_META[kind].label}</span>
                        </button>
                      );
                    })}
                  </fieldset>
                </section>

                {!isMobile && !isPureTouchDevice ? (
                  <section
                    className="drawer__section settings-wheel-section"
                    data-canvas-wheel-settings="true"
                  >
                    <div className="settings-field">
                      <div className="settings-field__info">
                        <span className="settings-field__label">画布手势</span>
                        <span className="settings-field__hint" data-wheel-mode-hint="true">
                          {CANVAS_WHEEL_MODE_HINTS[canvasWheelMode]}
                        </span>
                      </div>
                      <fieldset
                        className="seg-control unstyled-fieldset"
                        aria-label="画布手势"
                        data-wheel-mode-control="true"
                      >
                        {CANVAS_WHEEL_MODE_OPTIONS.map((opt) => {
                          const isSelected = canvasWheelMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={isSelected}
                              data-wheel-mode-option={opt.id}
                              className={`seg-control__btn ${isSelected ? "is-active" : ""}`}
                              onClick={() => onChangeCanvasWheelMode?.(opt.id)}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </fieldset>
                    </div>

                    {canvasWheelMode === "auto" ? (
                      <div
                        className="settings-field settings-field--wheel-detected"
                        data-wheel-detected-row="true"
                      >
                        <div className="settings-field__info">
                          <span className="settings-field__label">当前识别</span>
                          <span className="settings-field__hint" data-wheel-detected-label="true">
                            {detectedWheelDevice === "trackpad"
                              ? "触控板"
                              : detectedWheelDevice === "mouse"
                                ? "鼠标"
                                : "尚未识别"}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="settings-wheel-redetect-btn"
                          data-wheel-redetect-btn="true"
                          onClick={() => onRedetectWheelDevice?.()}
                        >
                          重新识别
                        </button>
                      </div>
                    ) : null}
                  </section>
                ) : null}

                <section className="drawer__section">
                  <div className="settings-section-title">画布交互</div>
                  <p className="drawer__desc" data-canvas-interaction-hint="true">
                    触控板双指平移/捏合缩放 · 鼠标滚轮缩放/拖动画布平移 · 双击空白处新建卡片
                  </p>
                </section>

                <section className="drawer__section">
                  <div className="settings-section-title">全部画布 ({activeWorkspaces.length})</div>
                  <div className="settings-ws-list">
                    {activeWorkspaces.map((ws) => (
                      <WorkspaceEditRow
                        key={ws.id}
                        workspace={ws}
                        onUpdateWorkspace={onUpdateWorkspace}
                      />
                    ))}
                  </div>
                </section>
              </div>
            ) : null}

            {activeTab === "appearance" ? (
              <div className="settings-pane__stack">
                <div className="settings-field">
                  <div className="settings-field__info">
                    <span className="settings-field__label">主题</span>
                    <span className="settings-field__hint">纯黑白语义色板，零硬编码彩色像素</span>
                  </div>
                  <fieldset className="seg-control unstyled-fieldset" aria-label="主题">
                    <button
                      type="button"
                      aria-pressed={theme === "paper"}
                      className={`seg-control__btn ${theme === "paper" ? "is-active" : ""}`}
                      onClick={() => onChangeTheme("paper")}
                    >
                      纸白
                    </button>
                    <button
                      type="button"
                      aria-pressed={theme === "star"}
                      className={`seg-control__btn ${theme === "star" ? "is-active" : ""}`}
                      onClick={() => onChangeTheme("star")}
                    >
                      星图
                    </button>
                  </fieldset>
                </div>

                <div className="settings-font-scale" data-font-scale-setting={fontScale}>
                  <div className="settings-field">
                    <div className="settings-field__info">
                      <span className="settings-field__label">字号</span>
                      <span className="settings-field__hint">
                        仅缩放画布与阅读正文，界面外壳保持固定尺寸
                      </span>
                    </div>
                    <fieldset className="seg-control unstyled-fieldset" aria-label="字号">
                      {FONT_SCALE_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={fontScale === opt.id}
                          data-font-scale-option={opt.id}
                          className={`seg-control__btn ${fontScale === opt.id ? "is-active" : ""}`}
                          onClick={() => onChangeFontScale?.(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </fieldset>
                  </div>

                  <div
                    className="settings-font-preview"
                    data-font-scale-preview={fontScale}
                    style={
                      {
                        "--font-scale": String(FONT_SCALE_FACTORS[fontScale]),
                      } as CSSProperties
                    }
                  >
                    <div className="settings-font-preview__title">为什么新奇刺激更抓人？</div>
                    <ul className="settings-font-preview__points">
                      <li>新奇带来更强的奖赏预测误差</li>
                      <li>可以把熟悉任务包装出新角度</li>
                    </ul>
                    <p className="settings-font-preview__body">
                      结果好于预期时，多巴胺神经元短暂放电…
                    </p>
                  </div>
                </div>

                <div className="settings-field">
                  <div className="settings-field__info">
                    <span className="settings-field__label">动效</span>
                    <span className="settings-field__hint">
                      减弱模式下关闭过渡动画与脉冲，相机跳转即时到位
                    </span>
                  </div>
                  <fieldset className="seg-control unstyled-fieldset" aria-label="动效">
                    <button
                      type="button"
                      aria-pressed={!effectiveReducedMotion}
                      className={`seg-control__btn ${!effectiveReducedMotion ? "is-active" : ""}`}
                      onClick={() => onChangeMotionPreference("full")}
                    >
                      完整
                    </button>
                    <button
                      type="button"
                      aria-pressed={effectiveReducedMotion}
                      className={`seg-control__btn ${effectiveReducedMotion ? "is-active" : ""}`}
                      onClick={() => onChangeMotionPreference("reduced")}
                    >
                      减弱
                    </button>
                  </fieldset>
                </div>

                <div className="settings-field">
                  <div className="settings-field__info">
                    <span className="settings-field__label">主页文档卡漂浮</span>
                    <span className="settings-field__hint">
                      主页 Atlas 文档卡 1.5px 轻微呼吸漂浮效果
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label="主页文档卡漂浮"
                    aria-checked={atlasFloatEnabled}
                    className={`toggle-switch ${atlasFloatEnabled ? "is-on" : ""}`}
                    onClick={() => onToggleAtlasFloat(!atlasFloatEnabled)}
                  />
                </div>
              </div>
            ) : null}

            {activeTab === "data" ? (
              <ExportSettingsContent
                active={open && activeTab === "data"}
                hasActiveWorkspace={inWorkspace}
                activeWorkspaceTitle={inWorkspace ? activeWorkspace.title : null}
                workspaceCount={activeWorkspaces.length}
                onExportCurrentWorkspace={onExportCurrentWorkspace}
                onExportAtlas={onExportAtlas}
                onExportCurrentWorkspaceJson={onExportCurrentWorkspaceJson}
                onExportAtlasJson={onExportAtlasJson}
                onCreateBlankWorkspace={onCreateBlankWorkspace}
                onResetDemoDataset={onResetDemoDataset}
                requireResetConfirm={true}
              />
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
});
