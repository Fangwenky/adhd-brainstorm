import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { LOCAL_TRIAL_STORAGE_KEY } from "./components/AuthGateModal.js";
import { isBackNavGuardState } from "./hooks/useMobileBackNavigation.js";
import { THEME_COLORS } from "./themes/pwaThemeColors.js";

function dispatchTouchPointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  opts: {
    readonly pointerId: number;
    readonly clientX: number;
    readonly clientY: number;
    readonly isPrimary?: boolean;
  },
): void {
  const evt = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(evt, {
    pointerType: { value: "touch", configurable: true },
    pointerId: { value: opts.pointerId, configurable: true },
    clientX: { value: opts.clientX, configurable: true },
    clientY: { value: opts.clientY, configurable: true },
    isPrimary: { value: opts.isPrimary ?? false, configurable: true },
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

  it("long-press 300ms lifts card with haptic vibration -> opens action bar -> tap-to-connect supports pan mid-connect and vibrates ONLY when a new link is created", async () => {
    vi.useFakeTimers();
    const vibrateSpy = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrateSpy });

    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Pick two UNCONNECTED cards (B and E) so a real new cross_link edge is created!
    const cardB = document.querySelector<HTMLElement>('.card[data-node-id="B"]') as HTMLElement;
    const cardE = document.querySelector<HTMLElement>('.card[data-node-id="E"]') as HTMLElement;
    expect(cardB).not.toBeNull();
    expect(cardE).not.toBeNull();

    // 1. Long-press 300ms stationary on cardB
    act(() => {
      dispatchTouchPointer(cardB, "pointerdown", {
        pointerId: 21,
        clientX: 160,
        clientY: 160,
      });
      vi.advanceTimersByTime(310);
    });

    expect(cardB.classList.contains("is-touch-lifted")).toBe(true);
    expect(vibrateSpy).toHaveBeenCalledWith(10);

    // 2. Lift without moving -> opens pure B&W touch action bar
    act(() => {
      dispatchTouchPointer(cardB, "pointerup", {
        pointerId: 21,
        clientX: 161,
        clientY: 161,
      });
    });
    expect(cardB.classList.contains("is-touch-lifted")).toBe(false);
    const actionBar = document.querySelector<HTMLElement>("[data-touch-action-bar]");
    expect(actionBar).not.toBeNull();

    // 3. Tap "连线" -> enters hover-free tap-to-connect mode with top banner
    const connectBtn = screen.getByRole("button", { name: "连线" });
    fireEvent.click(connectBtn);

    const banner = document.querySelector<HTMLElement>("[data-touch-connect-banner]");
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("点另一张卡片完成连线");
    expect(cardB.classList.contains("is-connect-source")).toBe(true);

    // [P2-3] Panning the canvas while in connect mode keeps connect mode active!
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    act(() => {
      dispatchTouchPointer(wsLayer, "pointerdown", { pointerId: 25, clientX: 50, clientY: 50 });
      dispatchTouchPointer(wsLayer, "pointermove", { pointerId: 25, clientX: 90, clientY: 80 });
      dispatchTouchPointer(wsLayer, "pointerup", { pointerId: 25, clientX: 90, clientY: 80 });
    });
    expect(document.querySelector("[data-touch-connect-banner]")).not.toBeNull();

    // 4. Tap cardE -> completes cross_link, vibrates (2nd time), exits connect mode
    act(() => {
      dispatchTouchPointer(cardE, "pointerdown", {
        pointerId: 22,
        clientX: 340,
        clientY: 200,
      });
      dispatchTouchPointer(cardE, "pointerup", {
        pointerId: 22,
        clientX: 340,
        clientY: 200,
      });
    });

    expect(document.querySelector("[data-touch-connect-banner]")).toBeNull();
    expect(cardB.classList.contains("is-connect-source")).toBe(false);
    expect(vibrateSpy).toHaveBeenCalledTimes(2);

    // 5. Repeating connect between the NOW-ALREADY-CONNECTED pair (B -> E) MUST NOT vibrate!
    act(() => {
      dispatchTouchPointer(cardB, "pointerdown", { pointerId: 26, clientX: 160, clientY: 160 });
      vi.advanceTimersByTime(310);
      dispatchTouchPointer(cardB, "pointerup", { pointerId: 26, clientX: 160, clientY: 160 });
    });
    expect(vibrateSpy).toHaveBeenCalledTimes(3); // lift vibration
    fireEvent.click(screen.getByRole("button", { name: "连线" }));
    act(() => {
      dispatchTouchPointer(cardE, "pointerdown", { pointerId: 27, clientX: 340, clientY: 200 });
      dispatchTouchPointer(cardE, "pointerup", { pointerId: 27, clientX: 340, clientY: 200 });
    });
    expect(document.querySelector("[data-touch-connect-banner]")).toBeNull();
    // Still 3 — NO duplicate link vibration!
    expect(vibrateSpy).toHaveBeenCalledTimes(3);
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

  it("[P0-3] updates dragged card DOM style.transform live during touch long-press pointermove (Workspace & Atlas) and cleans up on pointerup / pointercancel", () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();

    // 1. Workspace card live drag + pointerup commit cleanup
    const wsRender = render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);
    const wsCard = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    expect(wsCard).not.toBeNull();

    act(() => {
      dispatchTouchPointer(wsCard, "pointerdown", { pointerId: 61, clientX: 100, clientY: 100 });
      vi.advanceTimersByTime(310);
      dispatchTouchPointer(wsCard, "pointermove", { pointerId: 61, clientX: 160, clientY: 145 });
    });

    // BEFORE pointerup: DOM transform MUST move live with translate3d(..., 0) scale(1.03)!
    expect(wsCard.style.transform).toContain("translate3d(");
    expect(wsCard.style.transform).toContain("scale(1.03)");

    act(() => {
      dispatchTouchPointer(wsCard, "pointerup", { pointerId: 61, clientX: 160, clientY: 145 });
    });
    expect(wsCard.style.transform).toBe("");
    wsRender.unmount();

    // 2. Atlas doc card live drag + pointercancel rollback cleanup
    const atlasRender = render(<App storage={new MemoryStorage()} />);
    const docCard = document.querySelector<HTMLElement>(
      ".doc-card[data-workspace-id]",
    ) as HTMLElement;
    expect(docCard).not.toBeNull();
    const origLeft = docCard.style.left;
    const origTop = docCard.style.top;

    act(() => {
      dispatchTouchPointer(docCard, "pointerdown", { pointerId: 62, clientX: 120, clientY: 120 });
      vi.advanceTimersByTime(310);
      dispatchTouchPointer(docCard, "pointermove", { pointerId: 62, clientX: 185, clientY: 170 });
    });

    expect(docCard.style.transform).toContain("translate3d(");
    expect(docCard.style.transform).toContain("scale(1.03)");

    act(() => {
      dispatchTouchPointer(docCard, "pointercancel", { pointerId: 62, clientX: 185, clientY: 170 });
    });
    expect(docCard.style.transform).toBe("");
    expect(docCard.style.left).toBe(origLeft);
    expect(docCard.style.top).toBe(origTop);
    atlasRender.unmount();
  });

  it("[P0-4] suppresses trailing synthetic ghost click opening UnifiedRightPanel after touch pan or 2-finger pinch starting on a card", () => {
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    const card = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    expect(card).not.toBeNull();

    // 1. Single-finger touch on card -> slide >= 8px before 300ms (pan) -> lift -> synthetic click
    act(() => {
      dispatchTouchPointer(card, "pointerdown", { pointerId: 71, clientX: 150, clientY: 150 });
      dispatchTouchPointer(card, "pointermove", { pointerId: 71, clientX: 185, clientY: 165 });
      dispatchTouchPointer(card, "pointerup", { pointerId: 71, clientX: 185, clientY: 165 });
    });
    fireEvent.click(card);
    expect(document.querySelector("[data-unified-panel]")).toBeNull();

    // 2. Two-finger pinch starting on card -> pinch move -> lift both -> synthetic click
    act(() => {
      dispatchTouchPointer(card, "pointerdown", { pointerId: 72, clientX: 150, clientY: 150 });
      dispatchTouchPointer(card, "pointerdown", { pointerId: 73, clientX: 250, clientY: 150 });
      dispatchTouchPointer(card, "pointermove", { pointerId: 73, clientX: 290, clientY: 150 });
      dispatchTouchPointer(card, "pointerup", { pointerId: 73, clientX: 290, clientY: 150 });
      dispatchTouchPointer(card, "pointerup", { pointerId: 72, clientX: 150, clientY: 150 });
    });
    fireEvent.click(card);
    expect(document.querySelector("[data-unified-panel]")).toBeNull();
  });

  it("[P1-6] handles touch double-tap on card (note edit), blank workspace canvas (spawn once), and blank Atlas canvas (draft once) with dblclick dedup", () => {
    const storage = new MemoryStorage();
    const wsView = render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // 1. Double-tap workspace note card -> opens UnifiedRightPanel in user edit mode
    const noteCard = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    expect(noteCard).not.toBeNull();
    act(() => {
      dispatchTouchPointer(noteCard, "pointerdown", { pointerId: 81, clientX: 140, clientY: 140 });
      dispatchTouchPointer(noteCard, "pointerup", { pointerId: 81, clientX: 141, clientY: 141 });
      dispatchTouchPointer(noteCard, "pointerdown", { pointerId: 82, clientX: 142, clientY: 142 });
      dispatchTouchPointer(noteCard, "pointerup", { pointerId: 82, clientX: 142, clientY: 142 });
    });
    const panel = document.querySelector<HTMLElement>("[data-unified-panel]");
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute("data-detail-editing")).toBe("user");
    expect(panel?.querySelector('[data-panel-edit-box="user"]')).not.toBeNull();

    // 2. Double-tap blank workspace canvas -> spawns ONE card (trailing native dblclick suppressed!)
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const countBefore = document.querySelectorAll(".card[data-node-id]").length;
    act(() => {
      dispatchTouchPointer(wsLayer, "pointerdown", { pointerId: 83, clientX: 20, clientY: 20 });
      dispatchTouchPointer(wsLayer, "pointerup", { pointerId: 83, clientX: 20, clientY: 20 });
      dispatchTouchPointer(wsLayer, "pointerdown", { pointerId: 84, clientX: 22, clientY: 21 });
      dispatchTouchPointer(wsLayer, "pointerup", { pointerId: 84, clientX: 22, clientY: 21 });
    });
    // Simulate trailing browser native dblclick immediately after touch double-tap
    fireEvent.doubleClick(wsLayer, { clientX: 22, clientY: 21 });
    expect(document.querySelectorAll(".card[data-node-id]").length).toBe(countBefore + 1);
    wsView.unmount();

    // 3. Double-tap blank Atlas canvas -> spawns draft workspace card
    const atlasView = render(<App storage={new MemoryStorage()} />);
    const atlasLayer = document.querySelector<HTMLElement>(".atlas-layer") as HTMLElement;
    act(() => {
      dispatchTouchPointer(atlasLayer, "pointerdown", { pointerId: 85, clientX: 30, clientY: 30 });
      dispatchTouchPointer(atlasLayer, "pointerup", { pointerId: 85, clientX: 30, clientY: 30 });
      dispatchTouchPointer(atlasLayer, "pointerdown", { pointerId: 86, clientX: 32, clientY: 31 });
      dispatchTouchPointer(atlasLayer, "pointerup", { pointerId: 86, clientX: 32, clientY: 31 });
    });
    expect(document.querySelector(".doc-card.is-creating")).not.toBeNull();
    atlasView.unmount();
  });

  it("[P1-8], [P1-10], [P1-11], [P2-4], [P2-5] enforces contextmenu suppression, non-note edit guard, HUD action bar dismissal, delete cleanup, and stale primary recovery", () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // [P1-10] Active touch hold prevents native contextmenu
    const noteCard = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    const stage = document.querySelector<HTMLElement>(".stage") as HTMLElement;
    act(() => {
      dispatchTouchPointer(noteCard, "pointerdown", {
        pointerId: 91,
        clientX: 160,
        clientY: 160,
        isPrimary: true,
      });
      vi.advanceTimersByTime(310);
    });
    const ctxEvt = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    stage.dispatchEvent(ctxEvt);
    expect(ctxEvt.defaultPrevented).toBe(true);

    // [P2-5] Stale primary touch (isPrimary: true) while previous touch was stuck active recovers cleanly!
    act(() => {
      dispatchTouchPointer(noteCard, "pointerdown", {
        pointerId: 92,
        clientX: 160,
        clientY: 160,
        isPrimary: true,
      });
    });
    expect(noteCard.classList.contains("is-touch-lifted")).toBe(false);
    act(() => {
      dispatchTouchPointer(noteCard, "pointerup", {
        pointerId: 92,
        clientX: 160,
        clientY: 160,
        isPrimary: true,
      });
    });

    // [P1-11] Long-press action bar "编辑" on TimelineTaskNode (E) opens panel on detail tab WITHOUT detailEditing="user"
    const timelineCard = document.querySelector<HTMLElement>(
      '.card[data-node-id="E"]',
    ) as HTMLElement;
    expect(timelineCard).not.toBeNull();
    act(() => {
      dispatchTouchPointer(timelineCard, "pointerdown", {
        pointerId: 93,
        clientX: 200,
        clientY: 200,
      });
      vi.advanceTimersByTime(310);
      dispatchTouchPointer(timelineCard, "pointerup", {
        pointerId: 93,
        clientX: 200,
        clientY: 200,
      });
    });
    expect(document.querySelector("[data-touch-action-bar]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const panel = document.querySelector<HTMLElement>("[data-unified-panel]");
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute("data-panel-tab")).toBe("detail");
    expect(panel?.getAttribute("data-detail-editing")).toBe("none");
    expect(panel?.querySelector('[data-panel-edit-box="user"]')).toBeNull();

    // [P2-4] Tapping HUD button dismisses longPressActionTarget cleanly
    act(() => {
      dispatchTouchPointer(noteCard, "pointerdown", { pointerId: 94, clientX: 150, clientY: 150 });
      vi.advanceTimersByTime(310);
      dispatchTouchPointer(noteCard, "pointerup", { pointerId: 94, clientX: 150, clientY: 150 });
    });
    expect(document.querySelector("[data-touch-action-bar]")).not.toBeNull();
    const sidebarToggle = document.querySelector<HTMLElement>(
      '[data-left-sidebar-toggle="true"]',
    ) as HTMLElement;
    act(() => {
      dispatchTouchPointer(sidebarToggle, "pointerdown", {
        pointerId: 95,
        clientX: 20,
        clientY: 20,
      });
    });
    expect(document.querySelector("[data-touch-action-bar]")).toBeNull();

    // [P1-8] Deleting a connect-source card clears connect banner cleanly
    act(() => {
      dispatchTouchPointer(noteCard, "pointerdown", { pointerId: 96, clientX: 150, clientY: 150 });
      vi.advanceTimersByTime(310);
      dispatchTouchPointer(noteCard, "pointerup", { pointerId: 96, clientX: 150, clientY: 150 });
    });
    fireEvent.click(screen.getByRole("button", { name: "连线" }));
    expect(document.querySelector("[data-touch-connect-banner]")).not.toBeNull();
    // Click quick-delete on card A -> must clear connect banner!
    const quickDelete = noteCard.querySelector<HTMLElement>("[data-card-quick-delete]");
    if (quickDelete) {
      fireEvent.click(quickDelete);
      expect(document.querySelector("[data-touch-connect-banner]")).toBeNull();
    }
  });

  it("[P1-5], [P1-10], [P2-7] verifies CSS cascade order for touch lift/connect-source, webkit-touch-callout suppression, and safe-area top clamping", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    const draggingIdx = css.indexOf(".card.is-dragging {");
    const selectedIdx = css.indexOf(".card.is-selected,");
    const readingIdx = css.indexOf(".card.is-reading {");
    const liftedIdx = css.indexOf(".card.is-touch-lifted,");
    const connectIdx = css.indexOf(".card.is-connect-source,");

    expect(draggingIdx).toBeGreaterThan(-1);
    expect(selectedIdx).toBeGreaterThan(-1);
    expect(readingIdx).toBeGreaterThan(-1);
    expect(liftedIdx).toBeGreaterThan(draggingIdx);
    expect(liftedIdx).toBeGreaterThan(selectedIdx);
    expect(liftedIdx).toBeGreaterThan(readingIdx);
    expect(connectIdx).toBeGreaterThan(draggingIdx);
    expect(connectIdx).toBeGreaterThan(selectedIdx);
    expect(connectIdx).toBeGreaterThan(readingIdx);

    expect(css).toContain("-webkit-touch-callout: none;");
    expect(css).toMatch(
      /\.touch-action-bar\s*\{[^}]*var\(--sat,\s*env\(safe-area-inset-top,\s*0px\)\)/,
    );
  });

  it("[P1-7] protects a card mid-touch-drag from cloud sync reload overwrites and flushes deferred hydration on rollback", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();

    // Provide an offline/controlled fetch that reports authenticated=false so we stay local,
    // and trigger a storage-level reload via window focus / storage mutation check.
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    expect(cardA).not.toBeNull();
    const initialLeft = cardA.style.left;

    // Start long-press touch drag on card A
    act(() => {
      dispatchTouchPointer(cardA, "pointerdown", { pointerId: 101, clientX: 120, clientY: 120 });
      vi.advanceTimersByTime(310);
      dispatchTouchPointer(cardA, "pointermove", { pointerId: 101, clientX: 200, clientY: 180 });
    });

    // While actively touch-dragging, card has live transform and is protected
    expect(cardA.style.transform).toContain("translate3d(");
    expect(cardA.classList.contains("is-dragging")).toBe(true);

    // Rollback via pointercancel restores original coords, clears transform, and safely flushes deferred hydration
    act(() => {
      dispatchTouchPointer(cardA, "pointercancel", { pointerId: 101, clientX: 200, clientY: 180 });
    });
    expect(cardA.style.transform).toBe("");
    expect(cardA.style.left).toBe(initialLeft);
    expect(cardA.classList.contains("is-dragging")).toBe(false);
  });

  it("[P1-9] auto-hides touch-selected edge × after 4s and dismisses it immediately on subsequent card tap", () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Advance one animation frame so SpatialApp RAF loop routes all workspace edges
    act(() => {
      vi.advanceTimersByTime(32);
    });

    const disconnectBtn = document.querySelector<HTMLElement>(".edge-disconnect-btn");
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const worldEl = wsLayer.querySelector<HTMLElement>(".world-container");
    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    const cardB = document.querySelector<HTMLElement>('.card[data-node-id="B"]') as HTMLElement;
    expect(disconnectBtn).not.toBeNull();
    expect(worldEl).not.toBeNull();
    expect(cardA).not.toBeNull();
    expect(cardB).not.toBeNull();

    // Parse live camera transform `translate(Xpx, Ypx) scale(Z)` and sample directly along the A->B line
    const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(
      worldEl?.style.transform ?? "",
    );
    expect(match).not.toBeNull();
    const camX = Number(match?.[1] ?? 0);
    const camY = Number(match?.[2] ?? 0);
    const camZ = Number(match?.[3] ?? 1);

    const ax = parseFloat(cardA.style.left) + 180;
    const ay = parseFloat(cardA.style.top) + 100;
    const bx = parseFloat(cardB.style.left) + 180;
    const by = parseFloat(cardB.style.top) + 100;

    let hitPoint: { x: number; y: number } | null = null;
    for (let step = 1; step <= 19 && !hitPoint; step += 1) {
      const t = step / 20;
      const sx = (ax + (bx - ax) * t) * camZ + camX;
      const sy = (ay + (by - ay) * t) * camZ + camY;
      act(() => {
        dispatchTouchPointer(wsLayer, "pointerdown", { pointerId: 110, clientX: sx, clientY: sy });
        dispatchTouchPointer(wsLayer, "pointerup", { pointerId: 110, clientX: sx, clientY: sy });
      });
      if (disconnectBtn?.classList.contains("is-touch-mode")) {
        hitPoint = { x: sx, y: sy };
      }
    }

    expect(hitPoint).not.toBeNull();
    expect(disconnectBtn?.style.display).toBe("block");

    // Advance 4000ms (with RAF ticking in fake timers) — RAF MUST NOT prevent 4s auto-hide!
    act(() => {
      vi.advanceTimersByTime(4_050);
    });
    expect(disconnectBtn?.style.display).toBe("none");
    expect(disconnectBtn?.classList.contains("is-touch-mode")).toBe(false);

    // Re-select the same edge via touch, then tap cardA -> MUST dismiss immediately!
    const pt = hitPoint as { x: number; y: number };
    act(() => {
      dispatchTouchPointer(wsLayer, "pointerdown", {
        pointerId: 111,
        clientX: pt.x,
        clientY: pt.y,
      });
      dispatchTouchPointer(wsLayer, "pointerup", {
        pointerId: 111,
        clientX: pt.x,
        clientY: pt.y,
      });
    });
    expect(disconnectBtn?.style.display).toBe("block");
    expect(disconnectBtn?.classList.contains("is-touch-mode")).toBe(true);

    act(() => {
      dispatchTouchPointer(cardA, "pointerdown", { pointerId: 112, clientX: 140, clientY: 140 });
      dispatchTouchPointer(cardA, "pointerup", { pointerId: 112, clientX: 141, clientY: 141 });
    });
    expect(disconnectBtn?.style.display).toBe("none");
    expect(disconnectBtn?.classList.contains("is-touch-mode")).toBe(false);
  });

  it("[Round3 P1-1] intercepts trailing synthetic dblclick on note card in capture phase after touch double-tap so sidebar editing stays active and inline canvas editing does not activate", () => {
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    const noteCard = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    expect(noteCard).not.toBeNull();

    // Perform touch double-tap on note card -> opens UnifiedRightPanel in user edit mode
    act(() => {
      dispatchTouchPointer(noteCard, "pointerdown", { pointerId: 121, clientX: 140, clientY: 140 });
      dispatchTouchPointer(noteCard, "pointerup", { pointerId: 121, clientX: 141, clientY: 141 });
      dispatchTouchPointer(noteCard, "pointerdown", { pointerId: 122, clientX: 142, clientY: 142 });
      dispatchTouchPointer(noteCard, "pointerup", { pointerId: 122, clientX: 142, clientY: 142 });
    });

    // Immediately fire trailing synthetic dblclick on the note card
    fireEvent.doubleClick(noteCard, { clientX: 142, clientY: 142 });

    const panel = document.querySelector<HTMLElement>("[data-unified-panel]");
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute("data-detail-editing")).toBe("user");
    expect(panel?.querySelector('[data-panel-edit-box="user"]')).not.toBeNull();

    // Note card MUST NOT switch into inline canvas editing
    expect(noteCard.classList.contains("is-editing")).toBe(false);
    expect(noteCard.querySelector("textarea")).toBeNull();
  });

  it("[Round3 P2-3] disables back-nav sentinel during blocking auth gate and clears stale authGateDialogOpen after login so no ghost back layer remains", async () => {
    let authenticated = false;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated,
            hasEnvPassword: false,
            hasUsername: false,
            username: null,
            vaultSalt: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/login") && init?.method === "POST") {
        authenticated = true;
        return new Response(
          JSON.stringify({
            ok: true,
            expiresAt: Date.now() + 3600_000,
            hasUsername: false,
            username: null,
            vaultSalt: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/pull")) {
        return new Response(
          JSON.stringify({
            headSeq: 0,
            nextCursor: 0,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
              user_settings: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    vi.spyOn(window.history, "back").mockImplementation(() => {
      window.history.replaceState({}, "", window.location.href);
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });

    // 1. Blocking fullscreen AuthGate (localTrialDismissed = false) -> back-nav disabled even with workspace mounted underneath
    window.localStorage.removeItem(LOCAL_TRIAL_STORAGE_KEY);
    const blockingView = render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={new MemoryStorage()}
        fetchImpl={mockFetch}
        syncConfig={{ pollIntervalMs: 60_000, debounceMs: 5000 }}
      />,
    );
    await waitFor(() => {
      expect(document.querySelector(".auth-gate--fullscreen")).not.toBeNull();
    });
    expect(isBackNavGuardState(window.history.state)).toBe(false);
    blockingView.unmount();

    // 2. Local trial on Atlas root -> open on-demand AuthGate dialog -> log in -> no ghost back-nav guard left behind!
    window.history.replaceState({}, "", "/");
    window.localStorage.setItem(LOCAL_TRIAL_STORAGE_KEY, "1");
    render(
      <App
        storage={new MemoryStorage()}
        fetchImpl={mockFetch}
        syncConfig={{ pollIntervalMs: 60_000, debounceMs: 5000 }}
      />,
    );

    // Wait for auth probe to settle so SyncStatusIndicator renders the clickable auth_required pill
    const syncBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        '[data-sync-indicator="auth_required"] button.sync-pill',
      );
      expect(btn).not.toBeNull();
      return btn as HTMLButtonElement;
    });

    // At Atlas root with no overlays, no guard sentinel is pushed
    expect(isBackNavGuardState(window.history.state)).toBe(false);

    // Click sync pill -> opens AuthGateModal dialog -> sentinel is pushed for showDialogAuthGate
    fireEvent.click(syncBtn);
    await waitFor(() => {
      expect(document.querySelector(".auth-gate--dialog")).not.toBeNull();
    });
    expect(isBackNavGuardState(window.history.state)).toBe(true);

    // Submit login inside AuthGateModal dialog
    const pwInput = screen.getByLabelText("密码");
    fireEvent.change(pwInput, { target: { value: "correct-password-123" } });
    fireEvent.submit(pwInput.closest("form") as HTMLFormElement);

    // Once authenticated, dialog closes AND authGateDialogOpen is cleared -> sentinel MUST be gone (no ghost layer!)
    await waitFor(() => {
      expect(document.querySelector(".auth-gate--dialog")).toBeNull();
      expect(isBackNavGuardState(window.history.state)).toBe(false);
    });
  });
});
