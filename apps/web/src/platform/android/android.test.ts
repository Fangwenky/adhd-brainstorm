import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BACK_NAV_GUARD_KEY } from "../../hooks/useMobileBackNavigation.js";
import {
  __resetNativeRuntimeForTest,
  __resetPlatformBridgeForTest,
  __setPlatformBridgeForTest,
  createTauriPlatformBridge,
  initPlatformShell,
  type TauriIpcBindings,
} from "../index.js";
import {
  type AdhdAndroidBridgeInterface,
  ANDROID_NATIVE_INSETS_EVENT,
  initAndroidPlatform,
  normalizeAndroidInsets,
} from "./index.js";

function createAndroidMockBridge() {
  const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const bindings: TauriIpcBindings = {
    async invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
      invoked.push({ cmd, args });
      return undefined as T;
    },
    createChannel() {
      return { id: 1, toJSON: () => "__CHANNEL__:1", cleanup: () => {} };
    },
  };
  const bridge = createTauriPlatformBridge({
    platform: "android",
    appVersion: "1.0.0",
    bindings,
  });
  return { bridge, invoked };
}

function getAndroidWindow() {
  return window as unknown as Window & {
    AdhdAndroidBridge?: AdhdAndroidBridgeInterface;
    __ADHD_NATIVE_INSETS__?: unknown;
    __ADHD_HANDLE_NATIVE_BACK__?: () => boolean;
    __abNativeBack?: () => boolean;
    __abUpdateNativeSafeArea?: (insets: unknown) => void;
  };
}

describe("v1.0-M1 Android native platform shell, insets, theme sync & back bridge", () => {
  afterEach(() => {
    __resetNativeRuntimeForTest();
    __resetPlatformBridgeForTest();

    const win = getAndroidWindow();
    delete win.AdhdAndroidBridge;
    delete win.__ADHD_NATIVE_INSETS__;
    delete win.__ADHD_HANDLE_NATIVE_BACK__;

    const root = document.documentElement;
    delete root.dataset.platform;
    delete root.dataset.native;
    delete root.dataset.nativePlatform;
    delete root.dataset.androidImeOpen;
    delete root.dataset.kbOpen;
    delete root.dataset.theme;
    root.style.removeProperty("--sat");
    root.style.removeProperty("--sab");
    root.style.removeProperty("--sal");
    root.style.removeProperty("--sar");
    root.style.removeProperty("--ime");

    window.history.replaceState({}, "");
    vi.restoreAllMocks();
  });

  it("mounts data-native-platform='android', hydrates initial WindowInsets from AdhdAndroidBridge, updates CSS vars live, and cleans up on unmount", () => {
    const win = getAndroidWindow();
    const setThemeSpy = vi.fn();
    const firstFrameSpy = vi.fn();
    win.AdhdAndroidBridge = {
      setTheme: setThemeSpy,
      signalFirstFrameReady: firstFrameSpy,
      getInsetsJson: () => JSON.stringify({ top: 38, bottom: 24, left: 0, right: 0, ime: 0 }),
    };

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const { bridge, invoked } = createAndroidMockBridge();
    __setPlatformBridgeForTest(bridge);

    const cleanup = initPlatformShell();

    const root = document.documentElement;
    expect(root.dataset.platform).toBe("android");
    expect(root.dataset.native).toBe("true");
    expect(root.dataset.nativePlatform).toBe("android");

    expect(root.style.getPropertyValue("--sat")).toBe("38px");
    expect(root.style.getPropertyValue("--sab")).toBe("24px");
    expect(root.style.getPropertyValue("--sal")).toBe("0px");
    expect(root.style.getPropertyValue("--sar")).toBe("0px");
    expect(root.style.getPropertyValue("--ime")).toBe("0px");
    expect(root.dataset.androidImeOpen).toBe("false");

    // Live IME keyboard open event from MainActivity.kt updates --ime, data-android-ime-open, data-kb-open, and bridge.safeArea
    const subscribedInsets: number[] = [];
    const unsubSafeArea = bridge.safeArea.subscribe((insets) => subscribedInsets.push(insets.ime));

    window.dispatchEvent(
      new CustomEvent(ANDROID_NATIVE_INSETS_EVENT, {
        detail: { top: 38, bottom: 24, left: 12, right: 12, ime: 312 },
      }),
    );

    expect(root.style.getPropertyValue("--ime")).toBe("312px");
    expect(root.style.getPropertyValue("--sal")).toBe("12px");
    expect(root.style.getPropertyValue("--sar")).toBe("12px");
    expect(root.dataset.androidImeOpen).toBe("true");
    expect(root.dataset.kbOpen).toBe("true");
    expect(bridge.safeArea.getInsets().ime).toBe(312);
    expect(subscribedInsets).toEqual([312]);

    // Closing IME resets --ime and data-kb-open cleanly
    window.dispatchEvent(
      new CustomEvent(ANDROID_NATIVE_INSETS_EVENT, {
        detail: { top: 38, bottom: 24, left: 0, right: 0, ime: 0 },
      }),
    );
    expect(root.style.getPropertyValue("--ime")).toBe("0px");
    expect(root.dataset.androidImeOpen).toBe("false");
    expect(root.dataset.kbOpen).toBe("false");
    unsubSafeArea();

    // First-frame ready signal fires on RAF and informs both AdhdAndroidBridge and Tauri IPC
    expect(firstFrameSpy).not.toHaveBeenCalled();
    for (const cb of rafCallbacks) {
      cb(16);
    }
    expect(firstFrameSpy).toHaveBeenCalledTimes(1);
    expect(invoked.some((entry) => entry.cmd === "native_signal_first_frame_ready")).toBe(true);

    // Cleanup removes all Android DOM attributes, inline CSS variables, and global hooks
    cleanup();
    expect(root.dataset.nativePlatform).toBeUndefined();
    expect(root.dataset.androidImeOpen).toBeUndefined();
    expect(root.style.getPropertyValue("--sat")).toBe("");
    expect(root.style.getPropertyValue("--sab")).toBe("");
    expect(root.style.getPropertyValue("--ime")).toBe("");
    expect(win.__ADHD_HANDLE_NATIVE_BACK__).toBeUndefined();
  });

  it("synchronizes document data-theme changes to AdhdAndroidBridge.setTheme and windowControls.setTheme via MutationObserver", async () => {
    const win = getAndroidWindow();
    const setThemeSpy = vi.fn();
    win.AdhdAndroidBridge = { setTheme: setThemeSpy };

    document.documentElement.dataset.theme = "star";
    const { bridge, invoked } = createAndroidMockBridge();

    const cleanup = initAndroidPlatform(bridge);
    expect(setThemeSpy).toHaveBeenCalledWith("star");
    expect(
      invoked.some(
        (entry) => entry.cmd === "plugin:window|set_theme" && entry.args?.value === "dark",
      ),
    ).toBe(true);

    // Toggle to paper light -> MutationObserver fires asynchronously
    document.documentElement.dataset.theme = "paper";
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));

    expect(setThemeSpy).toHaveBeenLastCalledWith("paper");
    expect(
      invoked.some(
        (entry) => entry.cmd === "plugin:window|set_theme" && entry.args?.value === "light",
      ),
    ).toBe(true);

    // Toggle back to star dark
    document.documentElement.dataset.theme = "star";
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
    expect(setThemeSpy).toHaveBeenLastCalledWith("star");

    // After cleanup, further mutations must NOT notify the native bridge
    const countBeforeCleanup = setThemeSpy.mock.calls.length;
    cleanup();
    document.documentElement.dataset.theme = "paper";
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
    expect(setThemeSpy.mock.calls.length).toBe(countBeforeCleanup);
  });

  it("routes window.__ADHD_HANDLE_NATIVE_BACK__ through PlatformBridge.onHardwareBack first, then useMobileBackNavigation sentinel stack, and returns false at Atlas root", () => {
    const win = getAndroidWindow();
    const { bridge } = createAndroidMockBridge();
    const cleanup = initAndroidPlatform(bridge);

    const historyBackSpy = vi.spyOn(window.history, "back").mockImplementation(() => {});

    // 1. At Atlas root (no back handlers, no __abGuard sentinel) -> returns false so Android calls moveTaskToBack(true)
    expect(win.__ADHD_HANDLE_NATIVE_BACK__?.()).toBe(false);
    expect(historyBackSpy).not.toHaveBeenCalled();

    // 2. When useMobileBackNavigation sentinel `{ __abGuard: true }` is active -> calls history.back() and returns true
    window.history.replaceState({ [BACK_NAV_GUARD_KEY]: true }, "");
    expect(win.__ADHD_HANDLE_NATIVE_BACK__?.()).toBe(true);
    expect(historyBackSpy).toHaveBeenCalledTimes(1);

    // 3. When an explicit PlatformBridge.onHardwareBack handler consumes the press -> takes priority over history.back()
    const customHandler = vi.fn(() => true);
    const unsubBack = bridge.onHardwareBack(customHandler);
    expect(win.__ADHD_HANDLE_NATIVE_BACK__?.()).toBe(true);
    expect(customHandler).toHaveBeenCalledTimes(1);
    expect(historyBackSpy).toHaveBeenCalledTimes(1);

    // 4. After unsubscribing and clearing sentinel -> returns false again
    unsubBack();
    window.history.replaceState({}, "");
    expect(win.__ADHD_HANDLE_NATIVE_BACK__?.()).toBe(false);

    cleanup();
  });

  it("sanitizes invalid/negative inset values cleanly", () => {
    expect(normalizeAndroidInsets(null)).toEqual({ top: 0, bottom: 0, left: 0, right: 0, ime: 0 });
    expect(
      normalizeAndroidInsets({
        top: 37.6,
        bottom: -5,
        left: Number.NaN,
        right: Number.POSITIVE_INFINITY,
        ime: 299.4,
      }),
    ).toEqual({
      top: 38,
      bottom: 0,
      left: 0,
      right: 0,
      ime: 299,
    });
  });

  it("keeps android.css strictly scoped to html[data-native-platform='android'] with zero hardcoded colors", () => {
    const androidCss = readFileSync(
      resolve(process.cwd(), "src/platform/android/android.css"),
      "utf8",
    );

    // Zero raw hex/rgb/rgba colors (pure monochrome token discipline)
    expect(androidCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(androidCss).not.toMatch(/\brgba?\s*\(/i);

    // Strip comments and verify every selector block is strictly scoped to html[data-native-platform="android"]
    const withoutComments = androidCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectorMatches = Array.from(withoutComments.matchAll(/([^{}]+)\{/g));
    expect(selectorMatches.length).toBeGreaterThan(0);

    for (const match of selectorMatches) {
      const selectorGroup = match[1]?.trim() ?? "";
      for (const selector of selectorGroup.split(",")) {
        expect(selector.trim().startsWith('html[data-native-platform="android"]')).toBe(true);
      }
    }

    // Must cover --sat, --sab, --ime, and 20px edge back-gesture safety token
    expect(androidCss).toContain("--sat");
    expect(androidCss).toContain("--sab");
    expect(androidCss).toContain("--ime");
    expect(androidCss).toContain("--android-edge-gesture-inset: 20px;");
  });

  it("runs apply-android-patches.mjs deterministically and idempotently on a mock Tauri Android project", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "adhd-android-patch-test-"));
    try {
      const genDir = join(tmpRoot, "gen-android");
      const javaPkgDir = join(genDir, "app/src/main/java/com/fangwenky/adhdbrainstorm");
      const resDir = join(genDir, "app/src/main/res");
      mkdirSync(javaPkgDir, { recursive: true });
      mkdirSync(join(resDir, "drawable-v24"), { recursive: true });
      mkdirSync(join(resDir, "mipmap-anydpi-v26"), { recursive: true });

      writeFileSync(join(resDir, "drawable-v24/ic_launcher_foreground.xml"), "<vector/>", "utf8");
      writeFileSync(
        join(javaPkgDir, "MainActivity.kt"),
        "package com.fangwenky.adhdbrainstorm\n\nclass MainActivity : TauriActivity()\n",
        "utf8",
      );
      writeFileSync(
        join(genDir, "app/src/main/AndroidManifest.xml"),
        `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:theme="@style/Theme.adhd_brainstorm">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:theme="@style/Theme.adhd_brainstorm">
        </activity>
    </application>
</manifest>
`,
        "utf8",
      );
      writeFileSync(
        join(genDir, "app/build.gradle.kts"),
        `plugins {
    id("com.android.application")
}

android {
    namespace = "com.fangwenky.adhdbrainstorm"

    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
        }
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
}
`,
        "utf8",
      );

      const scriptPath = resolve(
        process.cwd(),
        "../native/android-patches/apply-android-patches.mjs",
      );

      // First run
      execFileSync(process.execPath, [scriptPath, "--gen-dir", genDir], { stdio: "pipe" });

      const patchedMain1 = readFileSync(join(javaPkgDir, "MainActivity.kt"), "utf8");
      const patchedManifest1 = readFileSync(
        join(genDir, "app/src/main/AndroidManifest.xml"),
        "utf8",
      );
      const patchedGradle1 = readFileSync(join(genDir, "app/build.gradle.kts"), "utf8");

      expect(patchedMain1).toContain("package com.fangwenky.adhdbrainstorm");
      expect(patchedMain1).toContain("installSplashScreen()");
      expect(patchedMain1).toContain("WindowInsetsCompat.Type.ime()");
      expect(patchedMain1).toContain("window.__ADHD_NATIVE_INSETS__");
      expect(patchedMain1).toContain("window.__ADHD_HANDLE_NATIVE_BACK__");
      expect(patchedMain1).toContain("setSupportZoom(false)");
      expect(patchedMain1).toContain("moveTaskToBack(true)");

      expect(patchedManifest1).toContain('android:enableOnBackInvokedCallback="false"');
      expect(patchedManifest1).toContain(
        'android:networkSecurityConfig="@xml/network_security_config"',
      );
      expect(patchedManifest1).toContain('android:windowSoftInputMode="adjustResize"');
      expect(patchedManifest1).toContain(
        'android:theme="@style/Theme.AdhdBrainstorm.Splash.Default"',
      );

      expect(patchedGradle1).toContain('implementation("androidx.core:core-splashscreen:1.0.1")');
      expect(patchedGradle1).toContain('create("release")');
      expect(patchedGradle1).toContain('signingConfig = signingConfigs.getByName("release")');

      // Adaptive icon resources copied & stale -v24 override removed
      expect(existsSync(join(resDir, "drawable-v24/ic_launcher_foreground.xml"))).toBe(false);
      expect(existsSync(join(resDir, "drawable/ic_launcher_foreground.xml"))).toBe(true);
      expect(existsSync(join(resDir, "drawable/ic_launcher_background.xml"))).toBe(true);
      expect(existsSync(join(resDir, "drawable/ic_launcher_monochrome.xml"))).toBe(true);
      expect(existsSync(join(resDir, "mipmap-anydpi-v26/ic_launcher.xml"))).toBe(true);
      expect(existsSync(join(resDir, "values/adhd_themes.xml"))).toBe(true);
      expect(existsSync(join(resDir, "values-night/adhd_themes.xml"))).toBe(true);

      // Second run must be 100% idempotent
      execFileSync(process.execPath, [scriptPath, "--gen-dir", genDir], { stdio: "pipe" });
      expect(readFileSync(join(javaPkgDir, "MainActivity.kt"), "utf8")).toBe(patchedMain1);
      expect(readFileSync(join(genDir, "app/src/main/AndroidManifest.xml"), "utf8")).toBe(
        patchedManifest1,
      );
      expect(readFileSync(join(genDir, "app/build.gradle.kts"), "utf8")).toBe(patchedGradle1);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
