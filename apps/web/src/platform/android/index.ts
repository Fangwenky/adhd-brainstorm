import type { PlatformBridge } from "@adhd-brainstorm/shared";

/**
 * Stage 1 Lane C (Android) isolated shell initialization slot.
 * Owned exclusively by the Android worker to wire Edge-to-Edge WindowInsets,
 * IME keyboard variables, and hardware back navigation with zero merge conflicts.
 */
export function initAndroidPlatform(_bridge: PlatformBridge): () => void {
  return () => {};
}
