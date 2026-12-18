import type { ThemeId } from "@adhd-brainstorm/shared";

/**
 * Pure B&W PWA status-bar / `<meta name="theme-color">` palette (Designer spec §6.1).
 * Kept inside `apps/web/src/themes/` so zero hardcoded color literals exist outside `themes/`.
 */
export const THEME_COLORS: Readonly<Record<ThemeId, string>> = {
  paper: "#FAF9F6",
  star: "#0D0D0F",
};
