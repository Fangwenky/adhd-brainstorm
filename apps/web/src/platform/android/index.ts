import type { PlatformBridge, PlatformSafeAreaInsets } from "@adhd-brainstorm/shared";
import { isBackNavGuardState } from "../../hooks/useMobileBackNavigation.js";

export const ANDROID_NATIVE_INSETS_EVENT = "adhd:native-insets" as const;

export type AndroidShellTheme = "paper" | "star";

export interface AdhdAndroidBridgeInterface {
  readonly setTheme?: (theme: AndroidShellTheme) => void;
  readonly signalFirstFrameReady?: () => void;
  readonly getInsetsJson?: () => string;
  readonly getSavedTheme?: () => string;
  readonly moveTaskToBack?: () => void;
}

interface AndroidWindowGlobals {
  AdhdAndroidBridge?: AdhdAndroidBridgeInterface;
  __ADHD_NATIVE_INSETS__?: Partial<PlatformSafeAreaInsets>;
  __ADHD_HANDLE_NATIVE_BACK__?: () => boolean;
  __abNativeBack?: () => boolean;
  __abUpdateNativeSafeArea?: (insets: PlatformSafeAreaInsets) => void;
}

interface BridgeWithNativeHooks extends PlatformBridge {
  readonly dispatchHardwareBack?: () => boolean;
  readonly updateSafeAreaInsets?: (insets: PlatformSafeAreaInsets) => void;
}

const ZERO_INSETS: PlatformSafeAreaInsets = {
  top: 0,
  bottom: 0,
  left: 0,
  right: 0,
  ime: 0,
};

function sanitizePixelInset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value);
}

export function normalizeAndroidInsets(raw: unknown): PlatformSafeAreaInsets {
  if (!raw || typeof raw !== "object") {
    return ZERO_INSETS;
  }
  const rec = raw as Record<string, unknown>;
  return {
    top: sanitizePixelInset(rec.top),
    bottom: sanitizePixelInset(rec.bottom),
    left: sanitizePixelInset(rec.left),
    right: sanitizePixelInset(rec.right),
    ime: sanitizePixelInset(rec.ime),
  };
}

export function readAndroidThemeFromRoot(root: HTMLElement): AndroidShellTheme {
  return root.dataset.theme === "star" ? "star" : "paper";
}

function parseBridgeInsetsJson(rawJson: string | undefined): PlatformSafeAreaInsets | null {
  if (!rawJson) {
    return null;
  }
  try {
    return normalizeAndroidInsets(JSON.parse(rawJson));
  } catch {
    return null;
  }
}

export function applyAndroidInsetsToRoot(
  root: HTMLElement,
  insets: PlatformSafeAreaInsets,
  prevImeOpen: boolean,
): boolean {
  const normalized = normalizeAndroidInsets(insets);
  root.style.setProperty("--sat", `${normalized.top}px`);
  root.style.setProperty("--sab", `${normalized.bottom}px`);
  root.style.setProperty("--sal", `${normalized.left}px`);
  root.style.setProperty("--sar", `${normalized.right}px`);
  root.style.setProperty("--ime", `${normalized.ime}px`);

  const imeOpen = normalized.ime > 0;
  root.dataset.androidImeOpen = imeOpen ? "true" : "false";

  if (imeOpen) {
    root.dataset.kbOpen = "true";
  } else if (prevImeOpen) {
    root.dataset.kbOpen = "false";
  }

  return imeOpen;
}

/**
 * Stage 1 Lane C (Android) isolated shell initialization slot.
 *
 * Wires:
 * 1. `html[data-native-platform="android"]` scoped styling activation
 * 2. Edge-to-Edge WindowInsets (`--sat`, `--sab`, `--sal`, `--sar`, `--ime`) from Kotlin `MainActivity`
 * 3. `MutationObserver` on `data-theme` -> `AdhdAndroidBridge.setTheme` (status/nav bar icons & splash pref)
 * 4. `window.__ADHD_HANDLE_NATIVE_BACK__` -> `PlatformBridge.onHardwareBack` + `useMobileBackNavigation` sentinel stack
 * 5. First-frame ready signal -> dismisses Android SplashScreen without white flash
 */
export function initAndroidPlatform(bridge: PlatformBridge): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const root = document.documentElement;
  const win = window as unknown as Window & AndroidWindowGlobals;
  const hookedBridge = bridge as BridgeWithNativeHooks;

  root.dataset.nativePlatform = "android";

  let prevImeOpen = false;
  let lastSyncedTheme: AndroidShellTheme | null = null;
  let syncingInsetsFromEvent = false;

  const applyAndStoreInsets = (rawInsets: unknown, notifyBridge: boolean) => {
    const normalized = normalizeAndroidInsets(rawInsets);
    win.__ADHD_NATIVE_INSETS__ = normalized;
    prevImeOpen = applyAndroidInsetsToRoot(root, normalized, prevImeOpen);
    if (notifyBridge) {
      if (typeof hookedBridge.updateSafeAreaInsets === "function") {
        hookedBridge.updateSafeAreaInsets(normalized);
      } else if (typeof win.__abUpdateNativeSafeArea === "function") {
        win.__abUpdateNativeSafeArea(normalized);
      }
    }
  };

  // 1. Hydrate initial safe-area + IME insets synchronously (avoids missing early Android callbacks)
  const initialInsets =
    win.__ADHD_NATIVE_INSETS__ !== undefined
      ? normalizeAndroidInsets(win.__ADHD_NATIVE_INSETS__)
      : (parseBridgeInsetsJson(win.AdhdAndroidBridge?.getInsetsJson?.()) ??
        normalizeAndroidInsets(bridge.safeArea.getInsets()));
  applyAndStoreInsets(initialInsets, false);

  // 2. Subscribe to real-time WindowInsets updates from MainActivity.kt and PlatformBridge
  const onNativeInsetsEvent = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail ?? win.__ADHD_NATIVE_INSETS__;
    syncingInsetsFromEvent = true;
    try {
      applyAndStoreInsets(detail, true);
    } finally {
      syncingInsetsFromEvent = false;
    }
  };
  window.addEventListener(ANDROID_NATIVE_INSETS_EVENT, onNativeInsetsEvent);

  const unsubSafeArea = bridge.safeArea.subscribe((insets) => {
    if (syncingInsetsFromEvent) {
      return;
    }
    applyAndStoreInsets(insets, false);
  });

  // 3. Synchronize application theme (`paper` / `star`) to Android system bar icons & SharedPreferences
  const syncThemeToNative = (force = false) => {
    const theme = readAndroidThemeFromRoot(root);
    if (!force && theme === lastSyncedTheme) {
      return;
    }
    lastSyncedTheme = theme;
    try {
      win.AdhdAndroidBridge?.setTheme?.(theme);
    } catch {
      // Ignore native bridge errors when running in non-WebView test environments
    }
    void bridge.windowControls.setTheme(theme === "star" ? "dark" : "light").catch(() => {});
  };

  syncThemeToNative(true);

  let themeObserver: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    themeObserver = new MutationObserver(() => {
      syncThemeToNative(false);
    });
    themeObserver.observe(root, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }

  // 4. Bridge Android OnBackPressedDispatcher -> PlatformBridge.onHardwareBack & useMobileBackNavigation stack
  const prevHandleNativeBack = win.__ADHD_HANDLE_NATIVE_BACK__;
  const handleNativeBack = (): boolean => {
    if (typeof hookedBridge.dispatchHardwareBack === "function") {
      if (hookedBridge.dispatchHardwareBack()) {
        return true;
      }
    } else if (typeof win.__abNativeBack === "function") {
      if (win.__abNativeBack()) {
        return true;
      }
    }

    if (typeof window.history !== "undefined" && isBackNavGuardState(window.history.state)) {
      window.history.back();
      return true;
    }

    return false;
  };
  win.__ADHD_HANDLE_NATIVE_BACK__ = handleNativeBack;

  // 5. Signal first painted frame ready so MainActivity dismisses SplashScreen cleanly
  let rafId: number | null = null;
  const emitFirstFrameReady = () => {
    rafId = null;
    try {
      win.AdhdAndroidBridge?.signalFirstFrameReady?.();
    } catch {
      // Ignore bridge errors in browser/test environments
    }
    void bridge.signalFirstFrameReady().catch(() => {});
  };

  if (typeof window.requestAnimationFrame === "function") {
    rafId = window.requestAnimationFrame(emitFirstFrameReady);
  } else {
    emitFirstFrameReady();
  }

  return () => {
    if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }

    window.removeEventListener(ANDROID_NATIVE_INSETS_EVENT, onNativeInsetsEvent);
    unsubSafeArea();

    if (themeObserver) {
      themeObserver.disconnect();
      themeObserver = null;
    }

    if (win.__ADHD_HANDLE_NATIVE_BACK__ === handleNativeBack) {
      if (prevHandleNativeBack === undefined) {
        delete win.__ADHD_HANDLE_NATIVE_BACK__;
      } else {
        win.__ADHD_HANDLE_NATIVE_BACK__ = prevHandleNativeBack;
      }
    }

    delete root.dataset.nativePlatform;
    delete root.dataset.androidImeOpen;
    if (prevImeOpen) {
      root.dataset.kbOpen = "false";
    }
    root.style.removeProperty("--sat");
    root.style.removeProperty("--sab");
    root.style.removeProperty("--sal");
    root.style.removeProperty("--sar");
    root.style.removeProperty("--ime");
  };
}
