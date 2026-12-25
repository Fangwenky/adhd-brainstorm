import type { PlatformBridge } from "@adhd-brainstorm/shared";

/**
 * Stage 1 Lane B (Windows) isolated shell initialization slot.
 * Owned exclusively by the Windows worker to wire custom monochrome caption buttons,
 * Snap Layouts hit-testing, and high-DPI display listeners with zero merge conflicts.
 */
export function initWindowsPlatform(_bridge: PlatformBridge): () => void {
  return () => {};
}
