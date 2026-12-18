import { useEffect, useRef } from "react";

export const BACK_NAV_GUARD_KEY = "__abGuard" as const;

export interface BackNavLayerState {
  /** Tier 1: Top overlays */
  readonly settingsOpen: boolean;
  readonly searchOpen: boolean;
  readonly authGateDialogOpen: boolean;
  /** Tier 2: Transient modes */
  readonly connectingActive: boolean;
  readonly longPressActionOpen: boolean;
  readonly selectedEdgeActive: boolean;
  /** Tier 3: Active editing */
  readonly detailEditingActive: boolean;
  readonly canvasEditingActive: boolean;
  readonly atlasSummaryEditingActive: boolean;
  /** Tier 4: Panels / sidebars */
  readonly rightPanelOpen: boolean;
  readonly leftSidebarOpen: boolean;
  /** Tier 5: Workspace view (tier 6 is Atlas root with depth 0) */
  readonly inWorkspace: boolean;
}

export type BackNavAction =
  | "close_settings"
  | "close_search"
  | "close_auth_gate"
  | "cancel_connect"
  | "close_long_press_action"
  | "clear_selected_edge"
  | "exit_detail_edit"
  | "exit_canvas_edit"
  | "exit_atlas_summary_edit"
  | "close_right_panel"
  | "close_left_sidebar"
  | "exit_workspace";

export interface BackNavHandlers {
  readonly onCloseSettings: () => void;
  readonly onCloseSearch: () => void;
  readonly onCloseAuthGate: () => void;
  readonly onCancelConnect: () => void;
  readonly onCloseLongPressAction: () => void;
  readonly onClearSelectedEdge: () => void;
  readonly onExitDetailEdit: () => void;
  readonly onExitCanvasEdit: () => void;
  readonly onExitAtlasSummaryEdit: () => void;
  readonly onCloseRightPanel: () => void;
  readonly onCloseLeftSidebar: () => void;
  readonly onExitWorkspace: () => void;
}

export interface UseMobileBackNavigationOptions {
  readonly state: BackNavLayerState;
  readonly handlers: BackNavHandlers;
  readonly enabled?: boolean;
}

export function isBackNavGuardState(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as Record<string, unknown>)[BACK_NAV_GUARD_KEY] === true
  );
}

/**
 * Counts how many active dismissible UI layers exist above Atlas root (depth 0).
 */
export function countActiveBackLayers(state: BackNavLayerState): number {
  let count = 0;
  if (state.settingsOpen) count += 1;
  if (state.searchOpen) count += 1;
  if (state.authGateDialogOpen) count += 1;
  if (state.connectingActive) count += 1;
  if (state.longPressActionOpen) count += 1;
  if (state.selectedEdgeActive) count += 1;
  if (state.detailEditingActive) count += 1;
  if (state.canvasEditingActive) count += 1;
  if (state.atlasSummaryEditingActive) count += 1;
  if (state.rightPanelOpen) count += 1;
  if (state.leftSidebarOpen) count += 1;
  if (state.inWorkspace) count += 1;
  return count;
}

/**
 * Exact 6-tier LIFO priority resolver for Android hardware/gesture back button (Designer §6.3):
 * 1. Top overlays: SettingsModal / SearchBar / AuthGateModal dialog
 * 2. Transient modes: connectingFromNodeId / longPressActionTarget / selected touch edge
 * 3. Active editing: detailEditing / canvasEditingNodeId / editingAtlasSummaryId
 * 4. Panels / sidebars: UnifiedRightPanel / LeftGroupSidebar
 * 5. Workspace view -> exit to Atlas
 * 6. Atlas root (depth 0) -> returns `null` (let OS exit/background naturally)
 */
export function resolveTopBackLayer(state: BackNavLayerState): BackNavAction | null {
  if (state.settingsOpen) return "close_settings";
  if (state.searchOpen) return "close_search";
  if (state.authGateDialogOpen) return "close_auth_gate";

  if (state.connectingActive) return "cancel_connect";
  if (state.longPressActionOpen) return "close_long_press_action";
  if (state.selectedEdgeActive) return "clear_selected_edge";

  if (state.detailEditingActive) return "exit_detail_edit";
  if (state.canvasEditingActive) return "exit_canvas_edit";
  if (state.atlasSummaryEditingActive) return "exit_atlas_summary_edit";

  if (state.rightPanelOpen) return "close_right_panel";
  if (state.leftSidebarOpen) return "close_left_sidebar";

  if (state.inWorkspace) return "exit_workspace";
  return null;
}

/**
 * Predicts the layer state immediately after executing `action` so the sentinel guard
 * knows synchronously whether to re-push `{ __abGuard: true }` before React re-renders.
 */
export function simulateCloseTopLayer(
  state: BackNavLayerState,
  action: BackNavAction,
): BackNavLayerState {
  switch (action) {
    case "close_settings":
      return { ...state, settingsOpen: false };
    case "close_search":
      return { ...state, searchOpen: false };
    case "close_auth_gate":
      return { ...state, authGateDialogOpen: false };
    case "cancel_connect":
      return { ...state, connectingActive: false };
    case "close_long_press_action":
      return { ...state, longPressActionOpen: false };
    case "clear_selected_edge":
      return { ...state, selectedEdgeActive: false };
    case "exit_detail_edit":
      return { ...state, detailEditingActive: false };
    case "exit_canvas_edit":
      return { ...state, canvasEditingActive: false };
    case "exit_atlas_summary_edit":
      return { ...state, atlasSummaryEditingActive: false };
    case "close_right_panel":
      return { ...state, rightPanelOpen: false, detailEditingActive: false };
    case "close_left_sidebar":
      return { ...state, leftSidebarOpen: false };
    case "exit_workspace":
      return {
        ...state,
        inWorkspace: false,
        rightPanelOpen: false,
        detailEditingActive: false,
        canvasEditingActive: false,
        connectingActive: false,
        longPressActionOpen: false,
        selectedEdgeActive: false,
      };
  }
}

function pushGuardSentinel(): void {
  if (typeof window === "undefined" || !window.history) {
    return;
  }
  const existing =
    typeof window.history.state === "object" && window.history.state !== null
      ? (window.history.state as Record<string, unknown>)
      : {};
  // Omit the 3rd URL argument so location.pathname and ?code=... (OpenRouter PKCE) are NEVER modified.
  window.history.pushState({ ...existing, [BACK_NAV_GUARD_KEY]: true }, "");
}

function dispatchBackAction(action: BackNavAction, handlers: BackNavHandlers): void {
  switch (action) {
    case "close_settings":
      handlers.onCloseSettings();
      return;
    case "close_search":
      handlers.onCloseSearch();
      return;
    case "close_auth_gate":
      handlers.onCloseAuthGate();
      return;
    case "cancel_connect":
      handlers.onCancelConnect();
      return;
    case "close_long_press_action":
      handlers.onCloseLongPressAction();
      return;
    case "clear_selected_edge":
      handlers.onClearSelectedEdge();
      return;
    case "exit_detail_edit":
      handlers.onExitDetailEdit();
      return;
    case "exit_canvas_edit":
      handlers.onExitCanvasEdit();
      return;
    case "exit_atlas_summary_edit":
      handlers.onExitAtlasSummaryEdit();
      return;
    case "close_right_panel":
      handlers.onCloseRightPanel();
      return;
    case "close_left_sidebar":
      handlers.onCloseLeftSidebar();
      return;
    case "exit_workspace":
      handlers.onExitWorkspace();
      return;
  }
}

/**
 * Android hardware / gesture back button single-sentinel history navigation stack.
 * - Maintains AT MOST ONE `{ __abGuard: true }` sentinel entry in `window.history`.
 * - Never modifies `location.pathname` or query parameters (OAuth PKCE safe).
 * - Uses `suppressPopRef` so cleaning up the sentinel via `history.back()` never loops.
 */
export function useMobileBackNavigation({
  state,
  handlers,
  enabled = true,
}: UseMobileBackNavigationOptions): void {
  const stateRef = useRef<BackNavLayerState>(state);
  stateRef.current = state;

  const handlersRef = useRef<BackNavHandlers>(handlers);
  handlersRef.current = handlers;

  const suppressPopRef = useRef<boolean>(false);
  const prevDepthRef = useRef<number>(0);

  const depth = countActiveBackLayers(state);

  // Sync single sentinel on depth transitions (0 -> >0 pushes sentinel; >0 -> 0 cleans up via history.back())
  useEffect(() => {
    if (!enabled || typeof window === "undefined" || !window.history) {
      prevDepthRef.current = depth;
      return;
    }

    const prevDepth = prevDepthRef.current;
    prevDepthRef.current = depth;

    if (depth > 0) {
      if (!isBackNavGuardState(window.history.state)) {
        pushGuardSentinel();
      }
      return;
    }

    // depth === 0: if UI closed all layers programmatically while sentinel is active, clean it up cleanly.
    if (prevDepth > 0 && isBackNavGuardState(window.history.state)) {
      suppressPopRef.current = true;
      window.history.back();
    }
  }, [depth, enabled]);

  // Listen to browser/Android back-button popstate events
  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      return;
    }

    const onPopState = () => {
      if (suppressPopRef.current) {
        suppressPopRef.current = false;
        return;
      }

      const current = stateRef.current;
      const action = resolveTopBackLayer(current);
      if (action === null) {
        return;
      }

      const nextState = simulateCloseTopLayer(current, action);
      // Update stateRef immediately so rapid consecutive back presses see the unwound layer.
      stateRef.current = nextState;

      dispatchBackAction(action, handlersRef.current);

      const remainingDepth = countActiveBackLayers(nextState);
      if (remainingDepth > 0 && !isBackNavGuardState(window.history.state)) {
        pushGuardSentinel();
      }
    };

    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, [enabled]);
}
