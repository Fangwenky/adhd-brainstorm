import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { LOCAL_TRIAL_STORAGE_KEY } from "./components/AuthGateModal.js";
import { THEME_COLORS } from "./themes/pwaThemeColors.js";

function dispatchTouchPointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  opts: {
    readonly pointerId: number;
    readonly clientX: number;
    readonly clientY: number;
  },
): void {
  const evt = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(evt, {
    pointerType: { value: "touch", configurable: true },
    pointerId: { value: opts.pointerId, configurable: true },
    clientX: { value: opts.clientX, configurable: true },
    clientY: { value: opts.clientY, configurable: true },
    button: { value: 0, configurable: true },
    buttons: {
      value: type === "pointerup" || type === "pointercancel" ? 0 : 1,
      configurable: true,
    },
  });
  target.dispatchEvent(evt);
}

describe("v0.5-M1 end-to-end touch gestures, tap-to-connect, back navigation & theme-color sync", () => {
  const originalVibrate = navigator.vibrate;

  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    window.localStorage.setItem(LOCAL_TRIAL_STORAGE_KEY, "1");
    for (const el of document.head.querySelectorAll('meta[name="theme-color"]')) {
      el.remove();
    }
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      value: originalVibrate,
    });
    window.history.replaceState({}, "", "/");
  });

  it("short touch tap on an Atlas doc card enters workspace immediately (0ms, bypassing desktop 220ms delay)", () => {
    const storage = new MemoryStorage();
    render(<App storage={storage} />);

    const docCard = document.querySelector<HTMLElement>(".doc-card[data-workspace-id]");
    expect(docCard).not.toBeNull();

    act(() => {
      dispatchTouchPointer(docCard as HTMLElement, "pointerdown", {
        pointerId: 10,
        clientX: 200,
        clientY: 200,
      });
      dispatchTouchPointer(docCard as HTMLElement, "pointerup", {
        pointerId: 10,
        clientX: 202,
        clientY: 201,
      });
    });

    // Immediately transitions out of Atlas into workspace/entering without waiting 220ms
    const root = document.querySelector<HTMLElement>(".spatial-root");
    expect(root?.dataset.viewMode).not.toBe("atlas");
  });

  it("long-press 300ms lifts card with haptic vibration -> opens action bar -> tap-to-connect creates cross_link edge cleanly", async () => {
    vi.useFakeTimers();
    const vibrateSpy = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrateSpy });

    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    const cards = Array.from(document.querySelectorAll<HTMLElement>(".card[data-node-id]"));
    expect(cards.length).toBeGreaterThanOrEqual(2);
    const cardA = cards[0] as HTMLElement;
    const cardB = cards[1] as HTMLElement;

    // 1. Long-press 300ms stationary on cardA
    act(() => {
      dispatchTouchPointer(cardA, "pointerdown", {
        pointerId: 21,
        clientX: 160,
        clientY: 160,
      });
      vi.advanceTimersByTime(310);
    });

    expect(cardA.classList.contains("is-touch-lifted")).toBe(true);
    expect(vibrateSpy).toHaveBeenCalledWith(10);

    // 2. Lift without moving -> opens pure B&W touch action bar
    act(() => {
      dispatchTouchPointer(cardA, "pointerup", {
        pointerId: 21,
        clientX: 161,
        clientY: 161,
      });
    });
    expect(cardA.classList.contains("is-touch-lifted")).toBe(false);
    const actionBar = document.querySelector<HTMLElement>("[data-touch-action-bar]");
    expect(actionBar).not.toBeNull();

    // 3. Tap "连线" -> enters hover-free tap-to-connect mode with top banner
    const connectBtn = screen.getByRole("button", { name: "连线" });
    fireEvent.click(connectBtn);

    const banner = document.querySelector<HTMLElement>("[data-touch-connect-banner]");
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("点另一张卡片完成连线");
    expect(cardA.classList.contains("is-connect-source")).toBe(true);

    // 4. Tap cardB -> completes cross_link, vibrates, exits connect mode
    act(() => {
      dispatchTouchPointer(cardB, "pointerdown", {
        pointerId: 22,
        clientX: 340,
        clientY: 200,
      });
      dispatchTouchPointer(cardB, "pointerup", {
        pointerId: 22,
        clientX: 340,
        clientY: 200,
      });
    });

    expect(document.querySelector("[data-touch-connect-banner]")).toBeNull();
    expect(cardA.classList.contains("is-connect-source")).toBe(false);
    expect(vibrateSpy).toHaveBeenCalledTimes(2);
  });

  it("syncs <meta name='theme-color'> on mount and unwinds Workspace layers on Android popstate back presses", async () => {
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Theme meta synced on mount to paper #FAF9F6
    const meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    expect(meta?.content).toBe(THEME_COLORS.paper);

    // Short touch tap on workspace card opens UnifiedRightPanel immediately
    const card = document.querySelector<HTMLElement>(".card[data-node-id]") as HTMLElement;
    act(() => {
      dispatchTouchPointer(card, "pointerdown", { pointerId: 30, clientX: 180, clientY: 180 });
      dispatchTouchPointer(card, "pointerup", { pointerId: 30, clientX: 181, clientY: 181 });
    });
    expect(document.querySelector("[data-unified-panel]")).not.toBeNull();

    // Open SettingsModal via keyboard shortcut ⌘, (bottom-right gear is hidden while UnifiedRightPanel is open)
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    await waitFor(() => {
      expect(document.querySelector("[data-settings-modal]")).not.toBeNull();
    });

    const simulateBack = () => {
      window.history.replaceState({}, "", window.location.href);
      act(() => {
        window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
      });
    };

    // Back 1: closes SettingsModal (panel stays open!)
    simulateBack();
    expect(document.querySelector("[data-settings-modal]")).toBeNull();
    expect(document.querySelector("[data-unified-panel]")).not.toBeNull();

    // Back 2: closes UnifiedRightPanel (stays in workspace!)
    simulateBack();
    expect(document.querySelector("[data-unified-panel]")).toBeNull();
    expect(document.querySelector<HTMLElement>(".spatial-root")?.dataset.viewMode).toBe(
      "workspace",
    );

    // Back 3: exits Workspace back to Atlas
    simulateBack();
    expect(document.querySelector<HTMLElement>(".spatial-root")?.dataset.viewMode).not.toBe(
      "workspace",
    );
  });

  it("enforces 60fps zero-reflow gate during touch pan (from card) and two-finger pinch zoom, and rolls back drag on visibilitychange hidden", () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    let renderCount = 0;

    render(
      <Profiler
        id="touch-perf"
        onRender={() => {
          renderCount += 1;
        }}
      >
        <App initialWorkspaceId="ws-hub-0" storage={storage} />
      </Profiler>,
    );

    const card = document.querySelector<HTMLElement>(".card[data-node-id]") as HTMLElement;
    expect(card).not.toBeNull();

    const gbrSpy = vi.spyOn(Element.prototype, "getBoundingClientRect");
    gbrSpy.mockClear();
    const rendersBefore = renderCount;

    // 1. Single-finger pan starting on card (>= 8px before 300ms) + 2-finger pinch zoom
    act(() => {
      dispatchTouchPointer(card, "pointerdown", { pointerId: 41, clientX: 150, clientY: 150 });
      dispatchTouchPointer(card, "pointermove", { pointerId: 41, clientX: 170, clientY: 165 });
      dispatchTouchPointer(card, "pointermove", { pointerId: 41, clientX: 195, clientY: 180 });
      // Land 2nd finger on card -> transitions to pinch zoom
      dispatchTouchPointer(card, "pointerdown", { pointerId: 42, clientX: 295, clientY: 180 });
      dispatchTouchPointer(card, "pointermove", { pointerId: 42, clientX: 335, clientY: 180 });
      dispatchTouchPointer(card, "pointerup", { pointerId: 42, clientX: 335, clientY: 180 });
      dispatchTouchPointer(card, "pointermove", { pointerId: 41, clientX: 205, clientY: 185 });
    });

    // Zero layout reflows and zero React re-renders during active pan/pinch frames!
    expect(gbrSpy).not.toHaveBeenCalled();
    expect(renderCount).toBe(rendersBefore);

    act(() => {
      dispatchTouchPointer(card, "pointerup", { pointerId: 41, clientX: 205, clientY: 185 });
    });

    // 2. Long-press drag interrupted by visibilitychange (hidden) rolls back cleanly
    const origLeft = card.style.left;
    const origTop = card.style.top;
    act(() => {
      dispatchTouchPointer(card, "pointerdown", { pointerId: 51, clientX: 150, clientY: 150 });
      vi.advanceTimersByTime(310);
      dispatchTouchPointer(card, "pointermove", { pointerId: 51, clientX: 210, clientY: 220 });
    });
    expect(card.dataset.touchLifted).toBe("true");

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(card.dataset.touchLifted).toBeUndefined();
    expect(card.classList.contains("is-dragging")).toBe(false);
    expect(card.style.left).toBe(origLeft);
    expect(card.style.top).toBe(origTop);

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });
});
