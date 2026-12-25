import { useEffect, useRef } from "react";

export const BACK_NAV_GUARD_KEY = "__abGuard" as const;

export interface BackNavLayerState {
  /** Tier 1: Top overlays */
  readonly nativeConnectDialogOpen?: boolean;
  readonly chatMentionOpen?: boolean;
  readonly chatContextPopoverOpen?: boolean;
  readonly mobileActionSheetOpen?: boolean;
  readonly settingsOpen: boolean;
  readonly searchOpen: boolean;
  readonly syncPopoverOpen?: boolean;
  readonly authGateDialogOpen: boolean;
  readonly dockMenuOpen?: boolean;
  /** Tier 2: Transient modes */
  readonly connectingActive: boolean;
  readonly longPressActionOpen: boolean;
  readonly activeSelectionOpen?: boolean;
  readonly selectedEdgeActive: boolean;
  /** Tier 3: Active editing */
  readonly atlasEditSheetOpen?: boolean;
  readonly detailEditingActive: boolean;
  readonly canvasEditingActive: boolean;
  readonly atlasSummaryEditingActive: boolean;
  readonly draftWorkspaceOpen?: boolean;
  /** Tier 4: Panels / sidebars */
  readonly leftSidebarOpen: boolean;
  readonly rightPanelOpen: boolean;
  /** Tier 5: Workspace view (tier 6 is Atlas root with depth 0) */
  readonly inWorkspace: boolean;
}

export type BackNavAction =
  | "close_native_connect_dialog"
  | "close_chat_mention"
  | "close_chat_context_popover"
  | "close_mobile_action_sheet"
  | "close_settings"
  | "close_search"
  | "close_sync_popover"
  | "close_auth_gate"
  | "close_dock_menu"
  | "cancel_connect"
  | "close_long_press_action"
  | "clear_active_selection"
  | "clear_selected_edge"
  | "close_atlas_edit_sheet"
  | "exit_detail_edit"
  | "exit_canvas_edit"
  | "exit_atlas_summary_edit"
  | "discard_draft_workspace"
  | "close_left_sidebar"
  | "close_right_panel"
  | "exit_workspace";

export interface BackNavHandlers {
  readonly onCloseNativeConnectDialog?: () => void;
  readonly onCloseChatMention?: () => void;
  readonly onCloseChatContextPopover?: () => void;
  readonly onCloseMobileActionSheet?: () => void;
  readonly onCloseSettings: () => void;
  readonly onCloseSearch: () => void;
  readonly onCloseSyncPopover?: () => void;
  readonly onCloseAuthGate: () => void;
  readonly onCloseDockMenu?: () => void;
  readonly onCancelConnect: () => void;
  readonly onCloseLongPressAction: () => void;
  readonly onClearActiveSelection?: () => void;
  readonly onClearSelectedEdge: () => void;
  readonly onCloseAtlasEditSheet?: () => void;
  readonly onExitDetailEdit: () => void;
  readonly onExitCanvasEdit: () => void;
  readonly onExitAtlasSummaryEdit: () => void;
  readonly onDiscardDraftWorkspace?: () => void;
  readonly onCloseLeftSidebar: () => void;
  readonly onCloseRightPanel: () => void;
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
  if (state.nativeConnectDialogOpen) count += 1;
  if (state.chatMentionOpen) count += 1;
  if (state.chatContextPopoverOpen) count += 1;
  if (state.mobileActionSheetOpen) count += 1;
  if (state.settingsOpen) count += 1;
  if (state.searchOpen) count += 1;
  if (state.syncPopoverOpen) count += 1;
  if (state.authGateDialogOpen) count += 1;
  if (state.dockMenuOpen) count += 1;
  if (state.connectingActive) count += 1;
  if (state.longPressActionOpen) count += 1;
  if (state.activeSelectionOpen) count += 1;
  if (state.selectedEdgeActive) count += 1;
  if (state.atlasEditSheetOpen) count += 1;
  if (state.detailEditingActive) count += 1;
  if (state.canvasEditingActive) count += 1;
  if (state.atlasSummaryEditingActive) count += 1;
  if (state.draftWorkspaceOpen) count += 1;
  if (state.leftSidebarOpen) count += 1;
  if (state.rightPanelOpen) count += 1;
  if (state.inWorkspace) count += 1;
  return count;
}

/**
 * Exact 6-tier LIFO priority resolver for Android hardware/gesture back button (Designer §6.3):
 * 1. Top overlays: MobileActionSheet (z65) / SettingsModal (z60) / SearchBar (z55) / SyncPopover (z55) / AuthGateModal dialog / ChatMention (z45) / DockMenu
 * 2. Transient modes: connectingFromNodeId / longPressActionTarget / activeSelection / selected touch edge
 * 3. Active editing: atlasEditSheet / detailEditing / canvasEditingNodeId / editingAtlasSummaryId / draftWorkspace
 * 4. Panels / sidebars: LeftGroupSidebar (z48) before UnifiedRightPanel (z40)
 * 5. Workspace view -> exit to Atlas
 * 6. Atlas root (depth 0) -> returns `null` (let OS exit/background naturally)
 */
export function resolveTopBackLayer(state: BackNavLayerState): BackNavAction | null {
  if (state.nativeConnectDialogOpen) return "close_native_connect_dialog";
  if (state.mobileActionSheetOpen) return "close_mobile_action_sheet";
  if (state.settingsOpen) return "close_settings";
  if (state.searchOpen) return "close_search";
  if (state.syncPopoverOpen) return "close_sync_popover";
  if (state.authGateDialogOpen) return "close_auth_gate";
  if (state.chatMentionOpen) return "close_chat_mention";
  if (state.chatContextPopoverOpen) return "close_chat_context_popover";
  if (state.dockMenuOpen) return "close_dock_menu";

  if (state.connectingActive) return "cancel_connect";
  if (state.longPressActionOpen) return "close_long_press_action";
  if (state.activeSelectionOpen) return "clear_active_selection";
  if (state.selectedEdgeActive) return "clear_selected_edge";

  if (state.atlasEditSheetOpen) return "close_atlas_edit_sheet";
  if (state.detailEditingActive) return "exit_detail_edit";
  if (state.canvasEditingActive) return "exit_canvas_edit";
  if (state.atlasSummaryEditingActive) return "exit_atlas_summary_edit";
  if (state.draftWorkspaceOpen) return "discard_draft_workspace";

  if (state.leftSidebarOpen) return "close_left_sidebar";
  if (state.rightPanelOpen) return "close_right_panel";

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
    case "close_native_connect_dialog":
      return { ...state, nativeConnectDialogOpen: false };
    case "close_chat_mention":
      return { ...state, chatMentionOpen: false };
    case "close_chat_context_popover":
      return { ...state, chatContextPopoverOpen: false };
    case "close_mobile_action_sheet":
      return { ...state, mobileActionSheetOpen: false };
    case "close_settings":
      return { ...state, settingsOpen: false };
    case "close_search":
      return { ...state, searchOpen: false };
    case "close_sync_popover":
      return { ...state, syncPopoverOpen: false };
    case "close_auth_gate":
      return { ...state, authGateDialogOpen: false };
    case "close_dock_menu":
      return { ...state, dockMenuOpen: false };
    case "cancel_connect":
      return { ...state, connectingActive: false };
    case "close_long_press_action":
      return { ...state, longPressActionOpen: false };
    case "clear_active_selection":
      return { ...state, activeSelectionOpen: false };
    case "clear_selected_edge":
      return { ...state, selectedEdgeActive: false };
    case "close_atlas_edit_sheet":
      return { ...state, atlasEditSheetOpen: false };
    case "exit_detail_edit":
      return { ...state, detailEditingActive: false };
    case "exit_canvas_edit":
      return { ...state, canvasEditingActive: false };
    case "exit_atlas_summary_edit":
      return { ...state, atlasSummaryEditingActive: false };
    case "discard_draft_workspace":
      return { ...state, draftWorkspaceOpen: false };
    case "close_left_sidebar":
      return { ...state, leftSidebarOpen: false };
    case "close_right_panel":
      return {
        ...state,
        rightPanelOpen: false,
        detailEditingActive: false,
        chatMentionOpen: false,
        chatContextPopoverOpen: false,
      };
    case "exit_workspace":
      return {
        ...state,
        inWorkspace: false,
        chatMentionOpen: false,
        chatContextPopoverOpen: false,
        dockMenuOpen: false,
        syncPopoverOpen: false,
        rightPanelOpen: false,
        detailEditingActive: false,
        canvasEditingActive: false,
        connectingActive: false,
        longPressActionOpen: false,
        activeSelectionOpen: false,
        selectedEdgeActive: false,
      };
  }
}

function stripGuardFromHistoryState(): void {
  if (typeof window === "undefined" || !window.history) {
    return;
  }
  if (!isBackNavGuardState(window.history.state)) {
    return;
  }
  const existing = window.history.state as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (key !== BACK_NAV_GUARD_KEY) {
      cleaned[key] = value;
    }
  }
  // Omit the 3rd URL argument so location.pathname and query (?code=...) are NEVER modified.
  window.history.replaceState(cleaned, "");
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
    case "close_native_connect_dialog":
      handlers.onCloseNativeConnectDialog?.();
      return;
    case "close_chat_mention":
      handlers.onCloseChatMention?.();
      return;
    case "close_chat_context_popover":
      handlers.onCloseChatContextPopover?.();
      return;
    case "close_settings":
      handlers.onCloseSettings();
      return;
    case "close_search":
      handlers.onCloseSearch();
      return;
    case "close_sync_popover":
      handlers.onCloseSyncPopover?.();
      return;
    case "close_auth_gate":
      handlers.onCloseAuthGate();
      return;
    case "close_dock_menu":
      handlers.onCloseDockMenu?.();
      return;
    case "close_mobile_action_sheet":
      handlers.onCloseMobileActionSheet?.();
      return;
    case "close_atlas_edit_sheet":
      handlers.onCloseAtlasEditSheet?.();
      return;
    case "cancel_connect":
      handlers.onCancelConnect();
      return;
    case "close_long_press_action":
      handlers.onCloseLongPressAction();
      return;
    case "clear_active_selection":
      handlers.onClearActiveSelection?.();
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
    case "discard_draft_workspace":
      handlers.onDiscardDraftWorkspace?.();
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
 * - Maintains AT MOST ONE `{ __abGuard: true }` sentinel entry owned by this session in `window.history`.
 * - Strips stale `{ __abGuard: true }` left over from page reloads on mount without touching URL/query.
 * - Tracks `sentinelOwnedRef` + `pendingBackCountRef` so async `history.back()` races (`1 -> 0 -> 1` and
 *   `1 -> 0 -> 1 -> 0`) never lose sentinel protection or double-pop history.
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

  const enabledRef = useRef<boolean>(enabled);
  enabledRef.current = enabled;

  const sentinelOwnedRef = useRef<boolean>(false);
  const pendingBackCountRef = useRef<number>(0);

  const depth = countActiveBackLayers(state);

  // Sync single sentinel on depth/enabled transitions (handles stale reload __abGuard + async history.back races)
  useEffect(() => {
    if (typeof window === "undefined" || !window.history) {
      return;
    }

    if (!enabled) {
      if (sentinelOwnedRef.current) {
        sentinelOwnedRef.current = false;
        pendingBackCountRef.current += 1;
        window.history.back();
      }
      return;
    }

    if (depth > 0) {
      // If an async history.back() is still in flight, let its popstate handler re-push cleanly.
      if (pendingBackCountRef.current > 0) {
        return;
      }
      if (!sentinelOwnedRef.current) {
        if (isBackNavGuardState(window.history.state)) {
          stripGuardFromHistoryState();
        }
        pushGuardSentinel();
        sentinelOwnedRef.current = true;
      }
      return;
    }

    // depth === 0: pop owned sentinel via history.back(), or strip stale reload __abGuard via replaceState
    if (sentinelOwnedRef.current) {
      sentinelOwnedRef.current = false;
      pendingBackCountRef.current += 1;
      window.history.back();
    } else if (pendingBackCountRef.current === 0 && isBackNavGuardState(window.history.state)) {
      stripGuardFromHistoryState();
    }
  }, [depth, enabled]);

  // Listen to browser/Android back-button popstate events (mounted once so in-flight pending backs settle cleanly)
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const onPopState = () => {
      if (pendingBackCountRef.current > 0) {
        pendingBackCountRef.current -= 1;
        if (
          pendingBackCountRef.current === 0 &&
          enabledRef.current &&
          countActiveBackLayers(stateRef.current) > 0 &&
          !sentinelOwnedRef.current
        ) {
          pushGuardSentinel();
          sentinelOwnedRef.current = true;
        }
        return;
      }

      if (!enabledRef.current) {
        return;
      }

      sentinelOwnedRef.current = false;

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
      if (remainingDepth > 0) {
        pushGuardSentinel();
        sentinelOwnedRef.current = true;
      }
    };

    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, []);
}
