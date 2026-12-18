import { act, render } from "@testing-library/react";
import { createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACK_NAV_GUARD_KEY,
  type BackNavHandlers,
  type BackNavLayerState,
  countActiveBackLayers,
  isBackNavGuardState,
  resolveTopBackLayer,
  useMobileBackNavigation,
} from "./useMobileBackNavigation.js";

const EMPTY_LAYERS: BackNavLayerState = {
  settingsOpen: false,
  searchOpen: false,
  authGateDialogOpen: false,
  connectingActive: false,
  longPressActionOpen: false,
  selectedEdgeActive: false,
  detailEditingActive: false,
  canvasEditingActive: false,
  atlasSummaryEditingActive: false,
  rightPanelOpen: false,
  leftSidebarOpen: false,
  inWorkspace: false,
};

function Harness({
  state,
  handlers,
}: {
  readonly state: BackNavLayerState;
  readonly handlers: BackNavHandlers;
}) {
  useMobileBackNavigation({ state, handlers });
  return null;
}

function StatefulStack({ closedOrder }: { readonly closedOrder: string[] }) {
  const [layers, setLayers] = useState<BackNavLayerState>({
    ...EMPTY_LAYERS,
    settingsOpen: true,
    connectingActive: true,
    detailEditingActive: true,
    rightPanelOpen: true,
    inWorkspace: true,
  });

  const handlers: BackNavHandlers = {
    onCloseSettings: () => {
      closedOrder.push("settings");
      setLayers((prev) => ({ ...prev, settingsOpen: false }));
    },
    onCloseSearch: () => {
      closedOrder.push("search");
      setLayers((prev) => ({ ...prev, searchOpen: false }));
    },
    onCloseAuthGate: () => {
      closedOrder.push("authGate");
      setLayers((prev) => ({ ...prev, authGateDialogOpen: false }));
    },
    onCancelConnect: () => {
      closedOrder.push("connect");
      setLayers((prev) => ({ ...prev, connectingActive: false }));
    },
    onCloseLongPressAction: () => {
      closedOrder.push("longPress");
      setLayers((prev) => ({ ...prev, longPressActionOpen: false }));
    },
    onClearSelectedEdge: () => {
      closedOrder.push("edge");
      setLayers((prev) => ({ ...prev, selectedEdgeActive: false }));
    },
    onExitDetailEdit: () => {
      closedOrder.push("detailEdit");
      setLayers((prev) => ({ ...prev, detailEditingActive: false }));
    },
    onExitCanvasEdit: () => {
      closedOrder.push("canvasEdit");
      setLayers((prev) => ({ ...prev, canvasEditingActive: false }));
    },
    onExitAtlasSummaryEdit: () => {
      closedOrder.push("atlasSummaryEdit");
      setLayers((prev) => ({ ...prev, atlasSummaryEditingActive: false }));
    },
    onCloseRightPanel: () => {
      closedOrder.push("rightPanel");
      setLayers((prev) => ({ ...prev, rightPanelOpen: false }));
    },
    onCloseLeftSidebar: () => {
      closedOrder.push("leftSidebar");
      setLayers((prev) => ({ ...prev, leftSidebarOpen: false }));
    },
    onExitWorkspace: () => {
      closedOrder.push("workspace");
      setLayers((prev) => ({ ...prev, inWorkspace: false }));
    },
  };

  useMobileBackNavigation({ state: layers, handlers });
  return null;
}

describe("useMobileBackNavigation single-sentinel 6-tier LIFO back stack", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("resolves all 6 tiers in exact Designer §6.3 LIFO priority order", () => {
    expect(resolveTopBackLayer(EMPTY_LAYERS)).toBeNull();
    expect(countActiveBackLayers(EMPTY_LAYERS)).toBe(0);

    const allOpen: BackNavLayerState = {
      settingsOpen: true,
      searchOpen: true,
      authGateDialogOpen: true,
      connectingActive: true,
      longPressActionOpen: true,
      selectedEdgeActive: true,
      detailEditingActive: true,
      canvasEditingActive: true,
      atlasSummaryEditingActive: true,
      rightPanelOpen: true,
      leftSidebarOpen: true,
      inWorkspace: true,
    };

    expect(resolveTopBackLayer(allOpen)).toBe("close_settings");
    expect(resolveTopBackLayer({ ...allOpen, settingsOpen: false })).toBe("close_search");
    expect(resolveTopBackLayer({ ...allOpen, settingsOpen: false, searchOpen: false })).toBe(
      "close_auth_gate",
    );
    expect(
      resolveTopBackLayer({
        ...allOpen,
        settingsOpen: false,
        searchOpen: false,
        authGateDialogOpen: false,
      }),
    ).toBe("cancel_connect");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        longPressActionOpen: true,
        selectedEdgeActive: true,
        detailEditingActive: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_long_press_action");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        selectedEdgeActive: true,
        detailEditingActive: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("clear_selected_edge");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        detailEditingActive: true,
        canvasEditingActive: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("exit_detail_edit");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        canvasEditingActive: true,
        atlasSummaryEditingActive: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("exit_canvas_edit");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        atlasSummaryEditingActive: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("exit_atlas_summary_edit");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        rightPanelOpen: true,
        leftSidebarOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_right_panel");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        leftSidebarOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_left_sidebar");
    expect(resolveTopBackLayer({ ...EMPTY_LAYERS, inWorkspace: true })).toBe("exit_workspace");
  });

  it("unwinds 5 active layers one-by-one via popstate using a single { __abGuard: true } sentinel and leaves URL/OAuth ?code=... untouched", () => {
    window.history.replaceState({}, "", "/?code=pkce_secret_123&state=abc");
    const pushSpy = vi.spyOn(window.history, "pushState");
    const closedOrder: string[] = [];

    render(createElement(StatefulStack, { closedOrder }));

    // Single sentinel pushed on depth > 0
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(isBackNavGuardState(window.history.state)).toBe(true);
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("?code=pkce_secret_123&state=abc");

    const simulateHardwareBack = () => {
      // Browser pops the sentinel state before dispatching popstate
      window.history.replaceState({}, "", window.location.href);
      act(() => {
        window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
      });
    };

    // 1. Settings closes, sentinel re-pushed because 4 layers remain
    simulateHardwareBack();
    expect(closedOrder).toEqual(["settings"]);
    expect(isBackNavGuardState(window.history.state)).toBe(true);

    // 2. Connect mode cancels, sentinel re-pushed
    simulateHardwareBack();
    expect(closedOrder).toEqual(["settings", "connect"]);
    expect(isBackNavGuardState(window.history.state)).toBe(true);

    // 3. Detail editing exits, sentinel re-pushed
    simulateHardwareBack();
    expect(closedOrder).toEqual(["settings", "connect", "detailEdit"]);
    expect(isBackNavGuardState(window.history.state)).toBe(true);

    // 4. Right panel closes, sentinel re-pushed
    simulateHardwareBack();
    expect(closedOrder).toEqual(["settings", "connect", "detailEdit", "rightPanel"]);
    expect(isBackNavGuardState(window.history.state)).toBe(true);

    // 5. Workspace exits to Atlas root -> depth becomes 0, NO sentinel re-pushed!
    simulateHardwareBack();
    expect(closedOrder).toEqual(["settings", "connect", "detailEdit", "rightPanel", "workspace"]);
    expect(isBackNavGuardState(window.history.state)).toBe(false);

    // 6. Another back press at Atlas root does nothing (lets OS exit naturally)
    simulateHardwareBack();
    expect(closedOrder).toEqual(["settings", "connect", "detailEdit", "rightPanel", "workspace"]);

    // OpenRouter PKCE query string remained 100% untouched throughout
    expect(window.location.search).toBe("?code=pkce_secret_123&state=abc");
  });

  it("uses suppressPopRef so programmatic UI close calls history.back() once with ZERO popstate infinite loop", () => {
    const handlers: BackNavHandlers = {
      onCloseSettings: vi.fn(),
      onCloseSearch: vi.fn(),
      onCloseAuthGate: vi.fn(),
      onCancelConnect: vi.fn(),
      onCloseLongPressAction: vi.fn(),
      onClearSelectedEdge: vi.fn(),
      onExitDetailEdit: vi.fn(),
      onExitCanvasEdit: vi.fn(),
      onExitAtlasSummaryEdit: vi.fn(),
      onCloseRightPanel: vi.fn(),
      onCloseLeftSidebar: vi.fn(),
      onExitWorkspace: vi.fn(),
    };

    const backSpy = vi.spyOn(window.history, "back").mockImplementation(() => {
      window.history.replaceState({}, "");
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });

    const { rerender } = render(
      createElement(Harness, { state: { ...EMPTY_LAYERS, settingsOpen: true }, handlers }),
    );
    expect((window.history.state as Record<string, unknown>)[BACK_NAV_GUARD_KEY]).toBe(true);

    // User closes Settings via UI button -> depth goes 1 -> 0 -> cleans sentinel via history.back()
    rerender(createElement(Harness, { state: EMPTY_LAYERS, handlers }));

    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(handlers.onCloseSettings).not.toHaveBeenCalled();
    expect(isBackNavGuardState(window.history.state)).toBe(false);
  });
});
