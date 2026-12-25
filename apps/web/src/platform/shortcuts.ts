import type { NativePlatformKind } from "@adhd-brainstorm/shared";
import { detectNativePlatform } from "./runtime.js";

export type ShortcutModifier = "mod" | "shift" | "alt" | "ctrl";

export interface ShortcutDescriptor {
  readonly modifiers?: readonly ShortcutModifier[];
  readonly key: string;
}

export type ShortcutActionId =
  | "settings"
  | "search"
  | "newCanvas"
  | "newNote"
  | "exportCanvas"
  | "undo"
  | "redo"
  | "askAi"
  | "toggleSidebar"
  | "openChat"
  | "zoomIn"
  | "zoomOut"
  | "zoomFit"
  | "toggleTheme"
  | "save";

function detectHostIsMac(platform?: NativePlatformKind): boolean {
  const resolved = platform ?? detectNativePlatform();
  if (resolved === "macos") {
    return true;
  }
  if (resolved === "windows" || resolved === "android") {
    return false;
  }
  if (typeof navigator === "undefined") {
    return true;
  }
  const uaData = (navigator as { userAgentData?: { platform?: string } }).userAgentData;
  const hint =
    `${uaData?.platform ?? ""} ${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  return hint.includes("mac") || hint.includes("iphone") || hint.includes("ipad");
}

function formatKeyToken(key: string, isMac: boolean): string {
  const normalized = key.toLowerCase();
  if (normalized === "enter" || normalized === "return") {
    return isMac ? "↩" : "Enter";
  }
  if (normalized === "escape" || normalized === "esc") {
    return "Esc";
  }
  if (normalized === "backspace") {
    return isMac ? "⌫" : "Backspace";
  }
  if (normalized === "minus" || normalized === "-") {
    return isMac ? "−" : "-";
  }
  return key.length === 1 ? key.toUpperCase() : key;
}

export function isMacShortcutStyle(platform?: NativePlatformKind): boolean {
  return detectHostIsMac(platform);
}

/**
 * Formats a keyboard shortcut according to the active platform:
 * - macOS: concatenated symbols (`⇧⌘Z`, `⌘K`, `⌘,`, `⌘↩`)
 * - Windows / Linux / Android: plus-joined labels (`Ctrl+Shift+Z`, `Ctrl+K`, `Ctrl+,`, `Ctrl+Enter`)
 */
export function formatShortcut(
  descriptor: ShortcutDescriptor,
  platform?: NativePlatformKind,
): string {
  const isMac = detectHostIsMac(platform);
  const modifiers = descriptor.modifiers ?? [];
  const keyText = formatKeyToken(descriptor.key, isMac);

  if (isMac) {
    const order: readonly ShortcutModifier[] = ["ctrl", "alt", "shift", "mod"];
    const symbolMap: Readonly<Record<ShortcutModifier, string>> = {
      ctrl: "⌃",
      alt: "⌥",
      shift: "⇧",
      mod: "⌘",
    };
    const prefix = order
      .filter((mod) => modifiers.includes(mod))
      .map((mod) => symbolMap[mod])
      .join("");
    return `${prefix}${keyText}`;
  }

  const order: readonly ShortcutModifier[] = ["mod", "ctrl", "alt", "shift"];
  const labelMap: Readonly<Record<ShortcutModifier, string>> = {
    mod: "Ctrl",
    ctrl: "Ctrl",
    alt: "Alt",
    shift: "Shift",
  };
  const parts: string[] = [];
  for (const mod of order) {
    if (modifiers.includes(mod)) {
      const label = labelMap[mod];
      if (!parts.includes(label)) {
        parts.push(label);
      }
    }
  }
  parts.push(keyText);
  return parts.join("+");
}

const ACTION_SHORTCUT_MAP: Readonly<
  Record<
    ShortcutActionId,
    {
      readonly mac: ShortcutDescriptor;
      readonly nonMac: ShortcutDescriptor;
    }
  >
> = {
  settings: {
    mac: { modifiers: ["mod"], key: "," },
    nonMac: { modifiers: ["mod"], key: "," },
  },
  search: {
    mac: { modifiers: ["mod"], key: "K" },
    nonMac: { modifiers: ["mod"], key: "K" },
  },
  newCanvas: {
    mac: { modifiers: ["mod"], key: "N" },
    nonMac: { modifiers: ["mod"], key: "N" },
  },
  newNote: {
    mac: { modifiers: ["shift", "mod"], key: "N" },
    nonMac: { modifiers: ["mod", "shift"], key: "N" },
  },
  exportCanvas: {
    mac: { modifiers: ["shift", "mod"], key: "E" },
    nonMac: { modifiers: ["mod", "shift"], key: "E" },
  },
  undo: {
    mac: { modifiers: ["mod"], key: "Z" },
    nonMac: { modifiers: ["mod"], key: "Z" },
  },
  redo: {
    mac: { modifiers: ["shift", "mod"], key: "Z" },
    nonMac: { modifiers: ["mod"], key: "Y" },
  },
  askAi: {
    mac: { modifiers: ["mod"], key: "J" },
    nonMac: { modifiers: ["mod"], key: "J" },
  },
  toggleSidebar: {
    mac: { modifiers: ["mod"], key: "\\" },
    nonMac: { modifiers: ["mod"], key: "\\" },
  },
  openChat: {
    mac: { modifiers: ["mod"], key: "L" },
    nonMac: { modifiers: ["mod"], key: "L" },
  },
  zoomIn: {
    mac: { modifiers: ["mod"], key: "=" },
    nonMac: { modifiers: ["mod"], key: "=" },
  },
  zoomOut: {
    mac: { modifiers: ["mod"], key: "-" },
    nonMac: { modifiers: ["mod"], key: "-" },
  },
  zoomFit: {
    mac: { modifiers: ["mod"], key: "0" },
    nonMac: { modifiers: ["mod"], key: "0" },
  },
  toggleTheme: {
    mac: { modifiers: ["shift", "mod"], key: "L" },
    nonMac: { modifiers: ["mod", "shift"], key: "L" },
  },
  save: {
    mac: { modifiers: ["mod"], key: "Enter" },
    nonMac: { modifiers: ["mod"], key: "Enter" },
  },
};

export function getShortcutLabel(action: ShortcutActionId, platform?: NativePlatformKind): string {
  const isMac = detectHostIsMac(platform);
  const entry = ACTION_SHORTCUT_MAP[action];
  return formatShortcut(isMac ? entry.mac : entry.nonMac, platform);
}
