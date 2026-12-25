import type { PlatformBridge } from "@adhd-brainstorm/shared";
import { initAndroidPlatform } from "./android/index.js";
import { initMacosPlatform } from "./macos/index.js";
import { isNativeRuntime } from "./runtime.js";
import { createTauriPlatformBridge } from "./tauriAdapter.js";
import { createWebPlatformBridge } from "./webAdapter.js";
import { initWindowsPlatform } from "./windows/index.js";

let cachedBridge: PlatformBridge | null = null;
let overrideBridge: PlatformBridge | null = null;

export function getPlatformBridge(): PlatformBridge {
  if (overrideBridge !== null) {
    return overrideBridge;
  }
  if (cachedBridge !== null) {
    return cachedBridge;
  }
  cachedBridge = isNativeRuntime() ? createTauriPlatformBridge() : createWebPlatformBridge();
  return cachedBridge;
}

export function __setPlatformBridgeForTest(bridge: PlatformBridge | null): void {
  overrideBridge = bridge;
  if (bridge === null) {
    cachedBridge = null;
  }
}

export function __resetPlatformBridgeForTest(): void {
  overrideBridge = null;
  cachedBridge = null;
}

export function initPlatformShell(): () => void {
  const bridge = getPlatformBridge();
  const platform = bridge.platform;

  if (typeof document !== "undefined") {
    document.documentElement.dataset.platform = platform;
    if (bridge.isNative) {
      document.documentElement.dataset.native = "true";
    } else {
      delete document.documentElement.dataset.native;
    }
  }

  switch (platform) {
    case "macos":
      return initMacosPlatform(bridge);
    case "windows":
      return initWindowsPlatform(bridge);
    case "android":
      return initAndroidPlatform(bridge);
    default:
      return () => {};
  }
}

export { MACOS_MENU_EVENT } from "./macos/index.js";
export {
  __resetNativeRuntimeForTest,
  __setNativeRuntimeOverrideForTest,
  detectNativePlatform,
  formatPlatformDisplayName,
  isDesktopNativeRuntime,
  isNativeRuntime,
  type NativeRuntimeOverride,
} from "./runtime.js";
export {
  formatShortcut,
  getShortcutLabel,
  isMacShortcutStyle,
  type ShortcutActionId,
  type ShortcutDescriptor,
  type ShortcutModifier,
} from "./shortcuts.js";
export {
  type CreateTauriPlatformBridgeOptions,
  createTauriPlatformBridge,
  type TauriChannelHandle,
  type TauriHttpStreamEventPayload,
  type TauriIpcBindings,
  type TauriPlatformBridgeHandle,
} from "./tauriAdapter.js";
export { createWebPlatformBridge } from "./webAdapter.js";
