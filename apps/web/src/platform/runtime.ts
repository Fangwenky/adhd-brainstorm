import type { NativePlatformKind } from "@adhd-brainstorm/shared";

export interface NativeRuntimeOverride {
  readonly isNative: boolean;
  readonly platform?: NativePlatformKind;
}

let runtimeOverride: NativeRuntimeOverride | null = null;

export function __setNativeRuntimeOverrideForTest(override: NativeRuntimeOverride | null): void {
  runtimeOverride = override;
}

export function __resetNativeRuntimeForTest(): void {
  runtimeOverride = null;
}

function getWindowObject(win?: Window): Window | undefined {
  if (win !== undefined) {
    return win;
  }
  return typeof window !== "undefined" ? window : undefined;
}

export function isNativeRuntime(win?: Window): boolean {
  if (runtimeOverride !== null) {
    return runtimeOverride.isNative;
  }
  const target = getWindowObject(win);
  if (!target) {
    return false;
  }
  const record = target as unknown as Record<string, unknown>;
  if (record.__TAURI__ || record.__TAURI_INTERNALS__) {
    return true;
  }
  const protocol = target.location?.protocol?.toLowerCase() ?? "";
  const hostname = target.location?.hostname?.toLowerCase() ?? "";
  return (
    protocol === "tauri:" || hostname === "tauri.localhost" || hostname.endsWith(".tauri.localhost")
  );
}

function readNavigatorPlatformHint(nav?: Partial<Navigator>): string {
  const targetNav = nav ?? (typeof navigator !== "undefined" ? navigator : undefined);
  if (!targetNav) {
    return "";
  }
  const uaData = (targetNav as { userAgentData?: { platform?: string } }).userAgentData;
  const parts = [uaData?.platform ?? "", targetNav.platform ?? "", targetNav.userAgent ?? ""];
  return parts.join(" ").toLowerCase();
}

export function detectNativePlatform(win?: Window, nav?: Partial<Navigator>): NativePlatformKind {
  if (runtimeOverride !== null) {
    if (!runtimeOverride.isNative) {
      return "web";
    }
    if (runtimeOverride.platform && runtimeOverride.platform !== "web") {
      return runtimeOverride.platform;
    }
  }

  if (!isNativeRuntime(win)) {
    return "web";
  }

  const hint = readNavigatorPlatformHint(nav);
  if (hint.includes("android")) {
    return "android";
  }
  // Check mac/darwin BEFORE win because "darwin".includes("win") === true!
  if (hint.includes("mac") || hint.includes("darwin")) {
    return "macos";
  }
  if (hint.includes("win")) {
    return "windows";
  }

  const target = getWindowObject(win);
  const protocol = target?.location?.protocol?.toLowerCase() ?? "";
  if (protocol === "tauri:") {
    return "macos";
  }
  return "windows";
}

export function isDesktopNativeRuntime(win?: Window, nav?: Partial<Navigator>): boolean {
  const platform = detectNativePlatform(win, nav);
  return platform === "macos" || platform === "windows";
}

export function formatPlatformDisplayName(platform: NativePlatformKind): string {
  switch (platform) {
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "android":
      return "Android";
    case "web":
      return "Web";
  }
}
