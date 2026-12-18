import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVisualViewportMetrics,
  KEYBOARD_INSET_THRESHOLD_PX,
  useIsMobileViewport,
  useVisualViewport,
} from "./useVisualViewport.js";

function ViewportProbe() {
  useVisualViewport();
  const isMobile = useIsMobileViewport();
  return createElement("div", { "data-testid": "mobile-flag" }, isMobile ? "mobile" : "desktop");
}

describe("useVisualViewport & useIsMobileViewport", () => {
  const originalVisualViewport = window.visualViewport;
  const originalInnerHeight = window.innerHeight;
  const originalMatchMedia = window.matchMedia;
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;

  beforeEach(() => {
    document.documentElement.style.removeProperty("--vvh");
    document.documentElement.style.removeProperty("--vv-top");
    document.documentElement.style.removeProperty("--kb-inset");
    delete document.documentElement.dataset.kbOpen;
  });

  afterEach(() => {
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: originalVisualViewport,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: originalInnerHeight,
    });
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
  });

  it("ignores address-bar jitter below 80px and detects soft keyboard >= 80px", () => {
    expect(KEYBOARD_INSET_THRESHOLD_PX).toBe(80);

    // 56px Android Chrome address bar shrink -> ignored as keyboard
    expect(computeVisualViewportMetrics(844, { height: 788, offsetTop: 0 })).toEqual({
      vvhPx: 788,
      vvTopPx: 0,
      kbInsetPx: 0,
      kbOpen: false,
    });

    // 320px soft keyboard open with 12px offsetTop -> kbOpen true
    expect(computeVisualViewportMetrics(844, { height: 512, offsetTop: 12 })).toEqual({
      vvhPx: 512,
      vvTopPx: 12,
      kbInsetPx: 320,
      kbOpen: true,
    });

    // Fallback when visualViewport is unavailable
    expect(computeVisualViewportMetrics(800, null)).toEqual({
      vvhPx: 800,
      vvTopPx: 0,
      kbInsetPx: 0,
      kbOpen: false,
    });

    // [P2-2] Browser pinch-zoom (scale > 1.05) MUST NOT falsely report soft keyboard open!
    expect(computeVisualViewportMetrics(844, { height: 422, offsetTop: 0, scale: 2.0 })).toEqual({
      vvhPx: 422,
      vvTopPx: 0,
      kbInsetPx: 0,
      kbOpen: false,
    });
    expect(computeVisualViewportMetrics(844, { height: 520, offsetTop: 0, scale: 1.04 })).toEqual({
      vvhPx: 520,
      vvTopPx: 0,
      kbInsetPx: 324,
      kbOpen: true,
    });
  });

  it("writes --vvh, --vv-top, --kb-inset, and data-kb-open via RAF and cleans up listeners/RAF on unmount", () => {
    const listeners = new Map<string, Set<EventListener>>();
    const mockVv = {
      height: 844,
      offsetTop: 0,
      addEventListener: vi.fn((type: string, cb: EventListener) => {
        const set = listeners.get(type) ?? new Set();
        set.add(cb);
        listeners.set(type, set);
      }),
      removeEventListener: vi.fn((type: string, cb: EventListener) => {
        listeners.get(type)?.delete(cb);
      }),
    };

    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: mockVv });

    let nextRafId = 1;
    const queuedFrames = new Map<number, FrameRequestCallback>();
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      queuedFrames.set(id, cb);
      return id;
    });
    const cancelSpy = vi.fn((id: number) => {
      queuedFrames.delete(id);
    });
    window.cancelAnimationFrame = cancelSpy;

    const { unmount } = render(createElement(ViewportProbe));

    // Initial mount writes immediately
    expect(document.documentElement.style.getPropertyValue("--vvh")).toBe("844px");
    expect(document.documentElement.style.getPropertyValue("--vv-top")).toBe("0px");
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
    expect(document.documentElement.dataset.kbOpen).toBe("false");

    // Simulate soft keyboard opening -> multiple events coalesce into a single RAF
    mockVv.height = 524;
    mockVv.offsetTop = 10;
    for (const cb of listeners.get("resize") ?? []) cb(new Event("resize"));
    for (const cb of listeners.get("scroll") ?? []) cb(new Event("scroll"));
    expect(queuedFrames.size).toBe(1);

    // Flush RAF
    for (const cb of Array.from(queuedFrames.values())) cb(16);
    queuedFrames.clear();

    expect(document.documentElement.style.getPropertyValue("--vvh")).toBe("524px");
    expect(document.documentElement.style.getPropertyValue("--vv-top")).toBe("10px");
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("310px");
    expect(document.documentElement.dataset.kbOpen).toBe("true");

    // Queue another frame then unmount before it runs -> RAF is cancelled and listeners removed
    mockVv.height = 844;
    for (const cb of listeners.get("resize") ?? []) cb(new Event("resize"));
    expect(queuedFrames.size).toBe(1);

    unmount();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(mockVv.removeEventListener).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(mockVv.removeEventListener).toHaveBeenCalledWith("scroll", expect.any(Function));
    // [P2-2] Inline CSS variables and data-kb-open are cleanly removed on unmount
    expect(document.documentElement.style.getPropertyValue("--vvh")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--vv-top")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("");
    expect(document.documentElement.dataset.kbOpen).toBeUndefined();
  });

  it("falls back cleanly when visualViewport is missing and tracks matchMedia changes in useIsMobileViewport", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 720 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: undefined });

    let changeHandler: ((e: MediaQueryListEvent) => void) | null = null;
    const removeListenerSpy = vi.fn();
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
        changeHandler = cb;
      },
      removeEventListener: removeListenerSpy,
    }));

    const { getByTestId, unmount } = render(createElement(ViewportProbe));
    expect(document.documentElement.style.getPropertyValue("--vvh")).toBe("720px");
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
    expect(document.documentElement.dataset.kbOpen).toBe("false");
    expect(getByTestId("mobile-flag").textContent).toBe("mobile");

    act(() => {
      changeHandler?.({ matches: false } as MediaQueryListEvent);
    });
    expect(getByTestId("mobile-flag").textContent).toBe("desktop");

    unmount();
    expect(removeListenerSpy).toHaveBeenCalledWith("change", expect.any(Function));
  });

  it("[P2-7] useIsMobileViewport handles nullish matchMedia result without throwing", () => {
    window.matchMedia = vi.fn().mockReturnValue(undefined as unknown as MediaQueryList);
    const { getByTestId } = render(createElement(ViewportProbe));
    expect(getByTestId("mobile-flag").textContent).toBe("desktop");
  });
});
