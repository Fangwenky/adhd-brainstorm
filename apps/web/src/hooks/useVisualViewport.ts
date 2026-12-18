import { useEffect } from "react";

export { MOBILE_VIEWPORT_MEDIA_QUERY, useIsMobileViewport } from "./useIsMobileViewport.js";

/** Minimum viewport shrink (px) treated as a real Android soft keyboard (filters address-bar jitter). */
export const KEYBOARD_INSET_THRESHOLD_PX = 80;

export interface VisualViewportSnapshot {
  readonly height: number;
  readonly offsetTop: number;
  readonly scale?: number;
}

export interface VisualViewportMetrics {
  readonly vvhPx: number;
  readonly vvTopPx: number;
  readonly kbInsetPx: number;
  readonly kbOpen: boolean;
}

/**
 * Computes root CSS viewport metrics from `window.innerHeight` and `window.visualViewport`.
 * Falls back cleanly to `innerHeight` with zero keyboard inset when `visualViewport` is absent.
 * Guards against browser pinch-zoom (`scale > 1.05`) so zooming never falsely reports a keyboard.
 */
export function computeVisualViewportMetrics(
  innerHeight: number,
  vv: VisualViewportSnapshot | null | undefined,
): VisualViewportMetrics {
  const safeInnerHeight = Number.isFinite(innerHeight) && innerHeight > 0 ? innerHeight : 0;
  const height = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : safeInnerHeight;
  const offsetTop = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  const scale = vv && typeof vv.scale === "number" && Number.isFinite(vv.scale) ? vv.scale : 1;

  const vvhPx = Math.round(height);
  const vvTopPx = Math.round(offsetTop);
  const rawKb =
    vv && scale <= 1.05 ? Math.max(0, Math.round(safeInnerHeight - height - offsetTop)) : 0;
  const kbOpen = rawKb >= KEYBOARD_INSET_THRESHOLD_PX;
  const kbInsetPx = kbOpen ? rawKb : 0;

  return {
    vvhPx,
    vvTopPx,
    kbInsetPx,
    kbOpen,
  };
}

/**
 * Writes visual viewport CSS variables directly onto `document.documentElement` with zero React re-renders:
 * - `--vvh`: visual viewport height in px
 * - `--vv-top`: visual viewport offsetTop in px
 * - `--kb-inset`: soft keyboard inset in px (0 below 80px threshold)
 * - `data-kb-open`: `"true" | "false"`
 */
export function applyVisualViewportMetrics(
  root: HTMLElement,
  metrics: VisualViewportMetrics,
): void {
  root.style.setProperty("--vvh", `${metrics.vvhPx}px`);
  root.style.setProperty("--vv-top", `${metrics.vvTopPx}px`);
  root.style.setProperty("--kb-inset", `${metrics.kbInsetPx}px`);
  root.dataset.kbOpen = metrics.kbOpen ? "true" : "false";
}

/**
 * Android soft-keyboard avoidance hook.
 * Listens to `window.visualViewport` `resize` and `scroll` (falling back to `window` `resize`),
 * RAF-throttled, writing directly to root CSS variables with ZERO React `setState`.
 */
export function useVisualViewport(): void {
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    const root = document.documentElement;
    const vv = window.visualViewport ?? null;
    let rafId: number | null = null;

    const flush = () => {
      rafId = null;
      const metrics = computeVisualViewportMetrics(window.innerHeight, window.visualViewport);
      applyVisualViewportMetrics(root, metrics);
    };

    const scheduleFlush = () => {
      if (rafId !== null) {
        return;
      }
      if (typeof window.requestAnimationFrame === "function") {
        rafId = window.requestAnimationFrame(flush);
      } else {
        flush();
      }
    };

    // Initial synchronous write so CSS variables are populated immediately on mount.
    flush();

    if (vv) {
      vv.addEventListener("resize", scheduleFlush);
      vv.addEventListener("scroll", scheduleFlush);
    }
    window.addEventListener("resize", scheduleFlush);

    return () => {
      if (vv) {
        vv.removeEventListener("resize", scheduleFlush);
        vv.removeEventListener("scroll", scheduleFlush);
      }
      window.removeEventListener("resize", scheduleFlush);
      if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--vv-top");
      root.style.removeProperty("--kb-inset");
      delete root.dataset.kbOpen;
    };
  }, []);
}
