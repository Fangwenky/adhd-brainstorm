import type { ThemeId } from "@adhd-brainstorm/shared";
import { THEME_COLORS } from "../themes/pwaThemeColors.js";

export interface RegisterServiceWorkerOptions {
  readonly isProd?: boolean;
  readonly nav?: Pick<Navigator, "serviceWorker"> | Partial<Navigator>;
  readonly isTauri?: boolean;
}

export function isTauriRuntime(
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): boolean {
  if (!win) {
    return false;
  }
  const record = win as unknown as Record<string, unknown>;
  if (record.__TAURI__ || record.__TAURI_INTERNALS__) {
    return true;
  }
  const protocol = win.location?.protocol?.toLowerCase() ?? "";
  const hostname = win.location?.hostname?.toLowerCase() ?? "";
  return (
    protocol === "tauri:" || hostname === "tauri.localhost" || hostname.endsWith(".tauri.localhost")
  );
}

/**
 * Registers `/sw.js` ONLY in production web builds (never in dev, never inside Tauri).
 * Always passes `{ scope: "/", updateViaCache: "none" }` so fresh deployments take effect immediately.
 */
export async function registerServiceWorker(
  options: RegisterServiceWorkerOptions = {},
): Promise<ServiceWorkerRegistration | null> {
  const isProd = options.isProd ?? Boolean(import.meta.env.PROD);
  const isTauri = options.isTauri ?? isTauriRuntime();
  const nav = options.nav ?? (typeof navigator !== "undefined" ? navigator : undefined);

  if (!isProd || isTauri || !nav || !("serviceWorker" in nav) || !nav.serviceWorker) {
    return null;
  }

  try {
    return await nav.serviceWorker.register("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
  } catch {
    return null;
  }
}

/**
 * Dynamically syncs `<meta name="theme-color">` to match the active pure B&W theme
 * (`paper` / `star`, sourced exclusively from `src/themes/pwaThemeColors.ts`).
 */
export function syncThemeColorMeta(
  theme: ThemeId,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): string {
  const color = THEME_COLORS[theme] ?? THEME_COLORS.paper;
  if (!doc?.head) {
    return color;
  }
  let meta = doc.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = doc.createElement("meta");
    meta.name = "theme-color";
    doc.head.appendChild(meta);
  }
  meta.content = color;
  return color;
}
