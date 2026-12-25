import type { PlatformBridge } from "@adhd-brainstorm/shared";

/**
 * Stage 1 Lane A (macOS) isolated shell initialization slot.
 * Owned exclusively by the macOS worker to wire Overlay titlebar, traffic light inset,
 * fullscreen transitions, and WKWebView gesture helpers with zero merge conflicts.
 */
export function initMacosPlatform(_bridge: PlatformBridge): () => void {
  return () => {};
}
