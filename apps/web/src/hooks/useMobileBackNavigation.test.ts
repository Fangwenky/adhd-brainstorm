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
  enabled = true,
}: {
  readonly state: BackNavLayerState;
  readonly handlers: BackNavHandlers;
  readonly enabled?: boolean;
}) {
  useMobileBackNavigation({ state, handlers, enabled });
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
    ).toBe("close_left_sidebar");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_right_panel");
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

  it("[P1-4] strips stale __abGuard left over from page reload on mount without modifying URL/query or other state keys", () => {
    window.history.replaceState(
      { [BACK_NAV_GUARD_KEY]: true, preservedKey: "keep-me" },
      "",
      "/?code=pkce_reload&state=xyz",
    );
    const replaceSpy = vi.spyOn(window.history, "replaceState");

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

    render(createElement(Harness, { state: EMPTY_LAYERS, handlers }));

    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(isBackNavGuardState(window.history.state)).toBe(false);
    expect((window.history.state as Record<string, unknown>).preservedKey).toBe("keep-me");
    expect(window.location.search).toBe("?code=pkce_reload&state=xyz");
  });

  it("[P1-4] handles real asynchronous history.back() via queueMicrotask across 1->0->1 and 1->0->1->0 races", async () => {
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
      queueMicrotask(() => {
        window.history.replaceState({}, "");
        window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
      });
    });

    // Path A: 1 -> 0 -> 1 BEFORE async popstate fires -> absorbs popstate and re-pushes sentinel!
    const { rerender, unmount } = render(
      createElement(Harness, { state: { ...EMPTY_LAYERS, settingsOpen: true }, handlers }),
    );
    expect(isBackNavGuardState(window.history.state)).toBe(true);

    rerender(createElement(Harness, { state: EMPTY_LAYERS, handlers }));
    expect(backSpy).toHaveBeenCalledTimes(1);

    // Re-open another layer synchronously BEFORE the async popstate runs
    rerender(createElement(Harness, { state: { ...EMPTY_LAYERS, searchOpen: true }, handlers }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(isBackNavGuardState(window.history.state)).toBe(true);
    expect(handlers.onCloseSearch).not.toHaveBeenCalled();

    // Hardware back now cleanly closes the newly opened search layer!
    window.history.replaceState({}, "");
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(handlers.onCloseSearch).toHaveBeenCalledTimes(1);

    unmount();
    backSpy.mockClear();
    window.history.replaceState({}, "");

    // Path B: 1 -> 0 -> 1 -> 0 BEFORE async popstate fires -> calls history.back() ONLY ONCE!
    const run2 = render(
      createElement(Harness, { state: { ...EMPTY_LAYERS, settingsOpen: true }, handlers }),
    );
    expect(isBackNavGuardState(window.history.state)).toBe(true);

    run2.rerender(createElement(Harness, { state: EMPTY_LAYERS, handlers }));
    run2.rerender(
      createElement(Harness, { state: { ...EMPTY_LAYERS, searchOpen: true }, handlers }),
    );
    run2.rerender(createElement(Harness, { state: EMPTY_LAYERS, handlers }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(isBackNavGuardState(window.history.state)).toBe(false);
    run2.unmount();
  });

  it("[P2-1] includes dockMenuOpen, activeSelectionOpen, and draftWorkspaceOpen in LIFO stack and respects enabled=false", () => {
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        dockMenuOpen: true,
        activeSelectionOpen: true,
        draftWorkspaceOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_dock_menu");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        activeSelectionOpen: true,
        draftWorkspaceOpen: true,
        inWorkspace: true,
      }),
    ).toBe("clear_active_selection");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        draftWorkspaceOpen: true,
      }),
    ).toBe("discard_draft_workspace");

    // enabled=false (e.g. blocking AuthGateModal): does NOT push sentinel and ignores popstate
    const onExitWorkspace = vi.fn();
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
      onExitWorkspace,
    };

    render(
      createElement(Harness, {
        state: { ...EMPTY_LAYERS, inWorkspace: true },
        handlers,
        enabled: false,
      }),
    );
    expect(isBackNavGuardState(window.history.state)).toBe(false);
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(onExitWorkspace).not.toHaveBeenCalled();
  });

  it("[PR26 R2 P1-4/P1-6/P1-7/P2-2] orders mobileActionSheet before settings, syncPopover at Tier 1, atlasEditSheet at Tier 3, and leftSidebar before rightPanel", () => {
    // P1-6: ModelDrawer row mobile action sheet closes BEFORE SettingsModal
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        mobileActionSheetOpen: true,
        settingsOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_mobile_action_sheet");

    // P2-2: SyncStatusIndicator popover closes at Tier 1 (above Tier 2/3/4)
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        syncPopoverOpen: true,
        connectingActive: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_sync_popover");

    // P1-4: Atlas fullscreen edit sheet sits at Tier 3 (below Tier 1 overlays and Tier 2 transient modes, above Tier 4 panels)
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        searchOpen: true,
        atlasEditSheetOpen: true,
      }),
    ).toBe("close_search");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        longPressActionOpen: true,
        atlasEditSheetOpen: true,
      }),
    ).toBe("close_long_press_action");
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        atlasEditSheetOpen: true,
        leftSidebarOpen: true,
      }),
    ).toBe("close_atlas_edit_sheet");

    // P1-7: LeftGroupSidebar (z48) closes BEFORE UnifiedRightPanel (z40)
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        leftSidebarOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_left_sidebar");

    // Verify popstate dispatches onCloseSyncPopover when syncPopoverOpen is active
    const onCloseSyncPopover = vi.fn();
    const onCloseSettings = vi.fn();
    const onCloseMobileActionSheet = vi.fn();
    const handlers: BackNavHandlers = {
      onCloseMobileActionSheet,
      onCloseSettings,
      onCloseSearch: vi.fn(),
      onCloseSyncPopover,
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

    render(
      createElement(Harness, {
        state: {
          ...EMPTY_LAYERS,
          mobileActionSheetOpen: true,
          settingsOpen: true,
          syncPopoverOpen: true,
        },
        handlers,
      }),
    );

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(onCloseMobileActionSheet).toHaveBeenCalledTimes(1);
    expect(onCloseSettings).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(onCloseSettings).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(onCloseSyncPopover).toHaveBeenCalledTimes(1);
  });

  it("[PR29 R2 P1-2] orders mobileActionSheet, settings, search, syncPopover, and authGateDialog BEFORE chatMentionOpen", () => {
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        mobileActionSheetOpen: true,
        chatMentionOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_mobile_action_sheet");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        settingsOpen: true,
        chatMentionOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_settings");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        searchOpen: true,
        chatMentionOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_search");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        syncPopoverOpen: true,
        chatMentionOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_sync_popover");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        authGateDialogOpen: true,
        chatMentionOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_auth_gate");

    // Once higher Tier-1 overlays are closed, chatMentionOpen closes BEFORE dockMenu / rightPanel
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        chatMentionOpen: true,
        dockMenuOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_chat_mention");
  });

  it("[v0.7-M3] integrates chatContextPopoverOpen into Tier 1 strictly after mobileActionSheet/settings/search/syncPopover/authGateDialog and closes it cleanly without dismissing drawer or workspace", () => {
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        mobileActionSheetOpen: true,
        chatContextPopoverOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_mobile_action_sheet");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        settingsOpen: true,
        chatContextPopoverOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_settings");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        searchOpen: true,
        chatContextPopoverOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_search");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        syncPopoverOpen: true,
        chatContextPopoverOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_sync_popover");

    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        authGateDialogOpen: true,
        chatContextPopoverOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_auth_gate");

    // Closes chatContextPopoverOpen before dockMenu / rightPanel / workspace
    expect(
      resolveTopBackLayer({
        ...EMPTY_LAYERS,
        chatContextPopoverOpen: true,
        dockMenuOpen: true,
        rightPanelOpen: true,
        inWorkspace: true,
      }),
    ).toBe("close_chat_context_popover");

    const onCloseChatContextPopover = vi.fn();
    const onCloseRightPanel = vi.fn();
    const onExitWorkspace = vi.fn();
    const handlers: BackNavHandlers = {
      onCloseChatContextPopover,
      onCloseSettings: vi.fn(),
      onCloseSearch: vi.fn(),
      onCloseAuthGate: vi.fn(),
      onCancelConnect: vi.fn(),
      onCloseLongPressAction: vi.fn(),
      onClearSelectedEdge: vi.fn(),
      onExitDetailEdit: vi.fn(),
      onExitCanvasEdit: vi.fn(),
      onExitAtlasSummaryEdit: vi.fn(),
      onCloseRightPanel,
      onCloseLeftSidebar: vi.fn(),
      onExitWorkspace,
    };

    render(
      createElement(Harness, {
        state: {
          ...EMPTY_LAYERS,
          chatContextPopoverOpen: true,
          rightPanelOpen: true,
          inWorkspace: true,
        },
        handlers,
      }),
    );

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(onCloseChatContextPopover).toHaveBeenCalledTimes(1);
    expect(onCloseRightPanel).not.toHaveBeenCalled();
    expect(onExitWorkspace).not.toHaveBeenCalled();
  });
});
