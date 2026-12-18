import { useEffect, useState } from "react";

export const MOBILE_VIEWPORT_MEDIA_QUERY = "(max-width: 767px)";

function readInitialMatches(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return Boolean(window.matchMedia(MOBILE_VIEWPORT_MEDIA_QUERY)?.matches);
  } catch {
    return false;
  }
}

/**
 * Single source of truth for compact mobile viewport detection (`< 768px`).
 * Gracefully returns `false` when `window.matchMedia` is unavailable (SSR/JSDOM).
 */
export function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(readInitialMatches);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    let mql: MediaQueryList | null | undefined;
    try {
      mql = window.matchMedia(MOBILE_VIEWPORT_MEDIA_QUERY);
    } catch {
      return;
    }
    if (!mql) {
      return;
    }

    setIsMobile(mql.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches);
    };

    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", handleChange);
      return () => {
        mql.removeEventListener("change", handleChange);
      };
    }

    if (typeof mql.addListener === "function") {
      mql.addListener(handleChange);
      return () => {
        mql.removeListener(handleChange);
      };
    }

    return;
  }, []);

  return isMobile;
}
