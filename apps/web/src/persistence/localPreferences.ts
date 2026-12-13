import {
  type CanvasNodeKind,
  isCanvasNodeKind,
  isThemeId,
  type ThemeId,
} from "@adhd-brainstorm/shared";

export type MotionPreference = "system" | "full" | "reduced";

export interface LocalUserPreferences {
  readonly theme: ThemeId;
  readonly enablePromptCache: boolean;
  readonly defaultNewWorkspaceCardKind: CanvasNodeKind;
  readonly motionPreference: MotionPreference;
  readonly atlasFloatEnabled: boolean;
}

export const LOCAL_PREFERENCES_STORAGE_KEY = "adhd_brainstorm_v02_prefs";

export const DEFAULT_LOCAL_PREFERENCES: LocalUserPreferences = {
  theme: "paper",
  enablePromptCache: true,
  defaultNewWorkspaceCardKind: "ai_branch",
  motionPreference: "system",
  atlasFloatEnabled: true,
};

function isMotionPreference(value: unknown): value is MotionPreference {
  return value === "system" || value === "full" || value === "reduced";
}

export function loadLocalPreferences(): LocalUserPreferences {
  if (typeof window === "undefined") {
    return DEFAULT_LOCAL_PREFERENCES;
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFERENCES_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_LOCAL_PREFERENCES;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return DEFAULT_LOCAL_PREFERENCES;
    }
    const rec = parsed as Record<string, unknown>;
    return {
      theme: isThemeId(rec.theme) ? rec.theme : DEFAULT_LOCAL_PREFERENCES.theme,
      enablePromptCache:
        typeof rec.enablePromptCache === "boolean"
          ? rec.enablePromptCache
          : DEFAULT_LOCAL_PREFERENCES.enablePromptCache,
      defaultNewWorkspaceCardKind: isCanvasNodeKind(rec.defaultNewWorkspaceCardKind)
        ? rec.defaultNewWorkspaceCardKind
        : DEFAULT_LOCAL_PREFERENCES.defaultNewWorkspaceCardKind,
      motionPreference: isMotionPreference(rec.motionPreference)
        ? rec.motionPreference
        : DEFAULT_LOCAL_PREFERENCES.motionPreference,
      atlasFloatEnabled:
        typeof rec.atlasFloatEnabled === "boolean"
          ? rec.atlasFloatEnabled
          : DEFAULT_LOCAL_PREFERENCES.atlasFloatEnabled,
    };
  } catch {
    return DEFAULT_LOCAL_PREFERENCES;
  }
}

export function saveLocalPreferences(prefs: LocalUserPreferences): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(LOCAL_PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private browsing errors gracefully.
  }
}
