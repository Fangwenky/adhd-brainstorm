import {
  type AgentExecutionMode,
  AI_META_BOUNDS,
  type AiNodeMeta,
  AUTO_LAYOUT_MIN_GAP_PX,
  type BrainstormAppliedSummary,
  type BrainstormHistoryTurn,
  type BrainstormRemainingTarget,
  type BrainstormSuggestedAction,
  buildPromptMessages,
  buildRenderableNodeMarkdownWithOffset,
  type CanvasEdge,
  type CanvasNode,
  type CanvasNodeKind,
  type ChatMessage,
  collectAncestorIdsToReveal,
  composeMarkdownDoc,
  computeSubtreeCollapseState,
  convertNodeKind,
  createCanvasEdge,
  createChatMessage,
  createNoteNode,
  createSourceSelection,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
  createWorkspaceLink,
  cycleTimelineTaskStatus,
  DEFAULT_CARD_WIDTHS,
  deriveSummary,
  deriveWorkspaceGroups,
  type ExploreClarifySubmission,
  ensureValidTableData,
  estimateNodeSize,
  extractFallbackKeyPoints,
  FONT_SCALE_FACTORS,
  type FontScaleId,
  fitTableDataToByteCap,
  getBranchChildCount,
  hasAiAnswer,
  type IncludedCrossLinkNode,
  isNoteLikeKind,
  isTableData,
  isValidTableJson,
  MOTION_TOKENS,
  type NodeBranchSide,
  type NodeSizeInput,
  type NoteNode,
  normalizeVisibleNodeKind,
  organizeWorkspaceLayout,
  parseMarkdownDoc,
  resolveNodeBranchSide,
  resolveTheme,
  type SearchDocumentHit,
  type SpatialViewportBounds,
  type SpatialZoneHighlight,
  type SyncedResearchSettings,
  type SyncedUserSettings,
  sanitizeNodeSourceCitations,
  serializeTableToMarkdown,
  summarizeTableData,
  summarizeTimelineTasks,
  type TableData,
  type TableNode,
  type ThemeId,
  type TimelineTaskNode,
  type UserVisibleNodeKind,
  type Workspace,
  type WorkspaceLink,
  wouldCreateCycle,
} from "@adhd-brainstorm/shared";
import {
  type CSSProperties as ReactCSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  chatMessageToSyncInput,
  formatClockLabel,
  generateStorageId,
  parseStoredAiNodeMeta,
  type StorageAdapter,
  type StoredAiNodeMeta,
  syncChatMessageRecordToDomain,
} from "../adapters/storage.js";
import {
  ATLAS_LOD_METRICS,
  type AtlasInteractionMode,
  clampAtlasDocWidth,
  clampWorkspaceSummary,
  computeAtlasCardMorph,
  computeAtlasDocWidthBounds,
  computeAtlasLodVisual,
  computeVisibleDotLabelIds,
  type DotLabelCandidate,
  estimateDocCardHeight,
  stepAtlasInteractionMode,
} from "../canvas/atlasLod.js";
import {
  type CameraState,
  computeReleaseVelocity,
  createCamera,
  type Point2D,
  type PointerSample,
  screenToWorld,
  stepCameraInertia,
  worldToScreen,
  zoomAtPoint,
} from "../canvas/camera.js";
import {
  Canvas2DRenderer,
  type CanvasRenderer,
  computeEdgeDisconnectButtonPos,
  EDGE_LABEL_FADE_IN_MS,
  type FadingEdgeGhost,
  type RubberBandRenderState,
  type WorkspaceNodeGeometry,
} from "../canvas/canvasRenderer.js";
import {
  buildRubberBandCurve,
  computeDocCardDriftY,
  EDGE_CONNECT_METRICS,
  findEdgeHotspot,
  findMagneticTarget,
  hitTestRoutedEdge,
  ZoomToDiveController,
} from "../canvas/edgeConnect.js";
import {
  type BorderContact,
  createEdgeRoutingCache,
  type RectBox,
  type RoutedEdge,
  type RouteEdgeInput,
  routeEdgesBatch,
  type SidePair,
} from "../canvas/edgeRouting.js";
import { classifySafariGesture, shouldAllowNativeWheelScroll } from "../canvas/gestures.js";
import {
  findWordBoundsAtOffset,
  getDragThresholdPx,
  INTERACTION_METRICS,
  isNodeBlankForCleanup,
  isNonDraggableControlTarget,
} from "../canvas/interactionStateMachine.js";
import {
  computeDomMountHysteresis,
  computeLodMetrics,
  resolveNextWorkspaceLod,
  WORKSPACE_EXPAND_MIN_ZOOM,
  type WorkspaceLodState,
} from "../canvas/lod.js";
import { clamp, lerp, sanitizeZoom } from "../canvas/math.js";
import {
  computeNodeTreeMeta,
  NodeExpandStateMachine,
  type NodeTreeMeta,
} from "../canvas/nodeExpandStateMachine.js";
import {
  type AvoidanceRequest,
  PhysicsEngine,
  type PointerFieldState,
} from "../canvas/physicsEngine.js";
import {
  CONSERVATIVE_CARD_HEIGHTS,
  collectCardRects,
  computeDownwardOverlapAvoidance,
  findCollisionFreePosition,
  placeIndependentCard,
  placeIndependentCards,
  placeParentedBranches,
  SPAWN_AI_BRANCH_WIDTH_PX,
} from "../canvas/placement.js";
import { OverPullController, PortalFlipController, type PortalMode } from "../canvas/portalFlip.js";
import {
  applyPinchCameraStep,
  hitTestTouchEdge,
  TOUCH_GESTURE_METRICS,
  TouchGestureController,
} from "../canvas/touchGestures.js";
import {
  computeBalancedTreeCamera,
  computeSmartViewportFrame,
  DEFAULT_BALANCED_TREE_MAX_ZOOM,
  DEFAULT_BALANCED_TREE_MIN_ZOOM,
} from "../canvas/viewportFraming.js";
import {
  beginSafariGestureSession,
  CANVAS_WHEEL_DETECTED_STORAGE_KEY,
  CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY,
  CANVAS_WHEEL_MODE_STORAGE_KEY,
  type CanvasWheelMode,
  classifyWheelInput,
  clearDetectedWheelDevice,
  clearWheelHintShown,
  createWheelSessionState,
  type DetectedWheelSource,
  endSafariGestureSession,
  extractWheelDeltaY,
  isCanvasWheelMode,
  isDetectedWheelSource,
  loadCanvasWheelMode,
  loadDetectedWheelDevice,
  loadWheelHintShown,
  resetWheelSessionState,
  saveCanvasWheelMode,
  saveDetectedWheelDevice,
  saveWheelHintShown,
  touchSafariGestureSession,
  WHEEL_HINT_TOAST_DURATION_MS,
  type WheelSessionState,
} from "../canvas/wheelInputClassifier.js";
import {
  buildMockAiAnswer,
  buildMockTableMarkdown,
  createDemoDataset,
} from "../data/demoDataset.js";
import {
  downloadJsonFile,
  downloadMarkdownFile,
  exportAtlasToJson,
  exportAtlasToMarkdown,
  exportWorkspaceToJson,
  exportWorkspaceToMarkdown,
  sanitizeJsonFilename,
  sanitizeMarkdownFilename,
} from "../export/markdownExport.js";
import { APP_METADATA } from "../health.js";
import {
  mergeEntitiesPreservingBusy,
  type SyncRuntimeConfig,
  useCloudAndModelRuntime,
} from "../hooks/useCloudAndModelRuntime.js";
import { useIsMobileViewport } from "../hooks/useIsMobileViewport.js";
import { useMobileBackNavigation } from "../hooks/useMobileBackNavigation.js";
import {
  type SubtreeCollapseChangeEvent,
  type SubtreeNodesHiddenEvent,
  useSubtreeCollapse,
} from "../hooks/useSubtreeCollapse.js";
import { useViewportMemory } from "../hooks/useViewportMemory.js";
import { useVisualViewport } from "../hooks/useVisualViewport.js";
import {
  extractRangeTextWithoutSup,
  resolveMarkdownSelectionRange,
} from "../markdown/safeMarkdown.js";
import {
  loadCollapsedBranchesForWorkspace,
  removeCollapsedBranchesForWorkspace,
  saveCollapsedBranchesForWorkspace,
} from "../persistence/collapsedBranches.js";
import {
  DEFAULT_LOCAL_PREFERENCES,
  type LocalUserPreferences,
  loadLocalPreferences,
  saveLocalPreferences,
} from "../persistence/localPreferences.js";
import { normalizeServerUrlInput } from "../persistence/serverConfigStore.js";
import {
  canvasEdgeToSyncInput,
  canvasNodeToSyncInput,
  createDefaultWebStorage,
  loadSpatialStateFromStorage,
  migrateLegacyDemoSatellites,
  resetDemoDatasetInStorage,
  seedDemoDatasetIntoStorage,
  workspaceLinkToSyncInput,
  workspaceToSyncInput,
} from "../persistence/spatialPersistence.js";
import { viewportSnapshotToCameraState } from "../persistence/viewportMemory.js";
import {
  getPlatformBridge,
  initPlatformShell,
  isDesktopNativeRuntime,
  isNativeRuntime,
  MACOS_MENU_EVENT,
} from "../platform/index.js";
import { syncThemeColorMeta } from "../pwa/registerServiceWorker.js";
import {
  executeFetchUrl,
  executeWebSearch,
  type ResearchClientContext,
} from "../research/researchClient.js";
import type { AttachedSourceItem } from "../research/sourceIngest.js";
import {
  BrainstormController,
  type BrainstormControllerEvent,
  summarizeForHistory,
} from "../stream/brainstormController.js";
import { MockStreamEngine } from "../stream/mockStreamEngine.js";
import type { StreamCoordinatorEvent } from "../stream/streamCoordinator.js";
import { isCrossOriginApiBaseUrl } from "../sync/authClient.js";
import type { AnchorLinkTarget } from "./AiBranchCard.js";
import {
  AuthGateModal,
  readLocalTrialPreference,
  writeLocalTrialPreference,
} from "./AuthGateModal.js";
import {
  type BrainstormChatJumpRequest,
  type BrainstormFailedTurnInfo,
  type BrainstormLiveStepState,
  type BrainstormLiveStreamState,
  CHAT_CHIP_USER_MSG_IDS_KEY,
  type ExploreClarifyCardItem,
  type ExploreLiveProgressState,
  type ExploreSteeringChipItem,
  getNodeDisplayTitle,
} from "./BrainstormChatPanel.js";
import { CARD_KIND_META, CardKindGlyph, ORDERED_CARD_KINDS } from "./CardKindGlyph.js";
import { CardQuickDeleteButton } from "./CardQuickDeleteButton.js";
import type { Cm6AnchorSpan } from "./cm6EditorLoader.js";
import { LabPanel, type LabTuningParams } from "./LabPanel.js";
import { LeftGroupSidebar } from "./LeftGroupSidebar.js";
import { computeMobileHalfCardCenterY, type MobileSheetSnap } from "./mobileSheetGestures.js";
import { NativeCloseSyncDialog } from "./NativeCloseSyncDialog.js";
import { NativeConnectGate, NativeMergeConfirmDialog } from "./NativeConnectGate.js";
import { type CardClickMeta, NoteCard } from "./NoteCard.js";
import { SearchBar } from "./SearchBar.js";
import {
  type ActiveTextSelection,
  type SelectionBarAction,
  SelectionFloatingBar,
} from "./SelectionFloatingBar.js";
import { SettingsModal, type SettingsTabId, type WorkspaceMetadataPatch } from "./SettingsModal.js";
import { SyncStatusIndicator } from "./SyncStatusIndicator.js";
import { TableCard } from "./TableCard.js";
import { TimelineTaskCard, type TimelineTaskEditPatch } from "./TimelineTaskCard.js";
import {
  UnifiedMarkdownEditor,
  type UnifiedMarkdownEditorHandle,
} from "./UnifiedMarkdownEditor.js";
import {
  type ActiveTableCell,
  type ChatHistoryThreadOption,
  clearRightPanelWidthPx,
  computeEffectiveRightPanelWidthPx,
  type DetailEditTarget,
  loadRightPanelWidthPx,
  type NodeChatProvenance,
  type PreviousAiVersionSnapshot,
  RIGHT_PANEL_EDGE_GAP_PX,
  RIGHT_PANEL_RESIZE_MAX_PX,
  RIGHT_PANEL_RESIZE_MIN_PX,
  RIGHT_PANEL_RESIZE_MIN_VIEWPORT_PX,
  RIGHT_PANEL_WIDTH_STORAGE_KEY,
  type RightPanelMode,
  type RightPanelState,
  type RightPanelTab,
  saveRightPanelWidthPx,
  type TimelineRangePreset,
  UnifiedRightPanel,
  type UnifiedRightPanelHandle,
} from "./UnifiedRightPanel.js";

const MAX_STORED_CHIP_MSG_IDS = 200;

function clearStoredChipTriggeredMsgIds(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(CHAT_CHIP_USER_MSG_IDS_KEY);
  } catch {
    // Ignore storage access errors
  }
}

function loadStoredChipTriggeredMsgIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(CHAT_CHIP_USER_MSG_IDS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string" && v.length > 0));
  } catch {
    return new Set();
  }
}

function persistStoredChipTriggeredMsgIds(ids: ReadonlySet<string>): void {
  if (typeof window === "undefined") return;
  try {
    const list = Array.from(ids).slice(-MAX_STORED_CHIP_MSG_IDS);
    window.localStorage.setItem(CHAT_CHIP_USER_MSG_IDS_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

function resolveRemappedNodeId(
  rawId: string,
  remap: ReadonlyMap<string, string> | undefined,
): string {
  if (!remap || remap.size === 0) return rawId;
  let current = rawId;
  const visited = new Set<string>();
  while (remap.has(current) && !visited.has(current)) {
    visited.add(current);
    const next = remap.get(current);
    if (!next) break;
    current = next;
  }
  return current;
}

interface SafariGestureEvent extends UIEvent {
  readonly scale: number;
  readonly rotation: number;
  readonly clientX?: number;
  readonly clientY?: number;
}

const DEFAULT_LAB_PARAMS: LabTuningParams = {
  ka: MOTION_TOKENS.network.ka,
  kl: MOTION_TOKENS.network.kl,
  c: MOTION_TOKENS.network.c,
  enterK: MOTION_TOKENS.springs.enter.k,
  enterC: MOTION_TOKENS.springs.enter.c,
  exitK: MOTION_TOKENS.springs.exit.k,
  exitC: MOTION_TOKENS.springs.exit.c,
  transitionStyle: "portal",
};

const VIEWPORT_BUFFER_PX = 260;
const EMPTY_ANCHORS: readonly AnchorLinkTarget[] = [];
const DEFAULT_DOC_CARD_HEIGHT = 64;
const ATLAS_MIN_CARD_GAP_PX = 48;
const MAX_UNDO_STACK_DEPTH = 20;
const UNDO_TOAST_HIDE_MS = 4_000;
const UNDO_TOAST_HIDE_MOBILE_MS = 5_000;
const MOBILE_ATLAS_INITIAL_ZOOM = 0.9;

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if ((target as HTMLElement).isContentEditable) {
    return true;
  }
  return Boolean(
    target.closest('[contenteditable="true"], [contenteditable=""], .cm-editor, .cm-content'),
  );
}

function isImeComposingEvent(e: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
}): boolean {
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}

export function formatRelativeAge(ageDays: number): string {
  if (!Number.isFinite(ageDays) || ageDays < 1) {
    return "今天";
  }
  if (ageDays < 2) {
    return "昨天";
  }
  if (ageDays < 7) {
    return `${Math.round(ageDays)} 天前`;
  }
  if (ageDays < 30) {
    return `${Math.max(1, Math.round(ageDays / 7))} 周前`;
  }
  return `${Math.max(1, Math.round(ageDays / 30))} 个月前`;
}

function rectsOverlapWithGap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  gap: number,
): boolean {
  return ax < bx + bw + gap && ax + aw + gap > bx && ay < by + bh + gap && ay + ah + gap > by;
}

/**
 * Finds the nearest collision-free world slot for an Atlas document card maintaining at least
 * `48px` clearance from every other document card (Designer spec §2.2).
 */
export function findOpenAtlasSlot(
  desiredX: number,
  desiredY: number,
  cardWidth: number,
  cardHeight: number,
  others: readonly {
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  }[],
  excludeId?: string,
  gap = ATLAS_MIN_CARD_GAP_PX,
): Point2D {
  const obstacles = excludeId ? others.filter((o) => o.id !== excludeId) : others;
  const isFree = (x: number, y: number): boolean =>
    !obstacles.some((o) =>
      rectsOverlapWithGap(x, y, cardWidth, cardHeight, o.x, o.y, o.w, o.h, gap),
    );

  if (isFree(desiredX, desiredY)) {
    return { x: desiredX, y: desiredY };
  }

  for (let ring = 1; ring <= 14; ring += 1) {
    const step = ring * 36;
    const dirs: readonly (readonly [number, number])[] = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ];
    for (const [dx, dy] of dirs) {
      const cx = desiredX + dx * step;
      const cy = desiredY + dy * step;
      if (isFree(cx, cy)) {
        return { x: cx, y: cy };
      }
    }
  }
  return { x: desiredX + 260, y: desiredY };
}

function collectEditingCardIds(extraIds?: readonly (string | null | undefined)[]): Set<string> {
  const ids = new Set<string>();
  if (extraIds) {
    for (const id of extraIds) {
      if (id) {
        ids.add(id);
      }
    }
  }
  if (typeof document === "undefined") {
    return ids;
  }
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) {
    return ids;
  }
  const isTextTarget =
    active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable;
  if (!isTextTarget) {
    return ids;
  }
  const cardEl = active.closest<HTMLElement>("[data-node-id], [data-workspace-id]");
  const cardId = cardEl?.dataset.nodeId ?? cardEl?.dataset.workspaceId;
  if (cardId) {
    ids.add(cardId);
  }
  return ids;
}

function readInitialReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)")?.matches);
}

function isLabEnabledFromLocation(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return new URLSearchParams(window.location.search).get("lab") === "1";
}

function formatCurrentClock(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * Matches the rendered sub-linear visual radius formula `radius * Math.sqrt(zoom)`
 * with the spec's +6px hit pad and 14px minimum hit radius.
 */
export function atlasNodeHitRadius(radius: number, zoom: number): number {
  const safeZoom = sanitizeZoom(zoom, 1);
  return Math.max(
    radius * Math.sqrt(safeZoom) + MOTION_TOKENS.network.hitPadPx,
    MOTION_TOKENS.network.hitMinPx,
  );
}

/**
 * Computes the set of workspace node IDs intersecting the viewport + 200px overscan buffer.
 */
export function computeVisibleNodeIds(
  nodes: readonly CanvasNode[],
  heights: ReadonlyMap<string, number>,
  cam: Readonly<CameraState>,
  viewportWidth: number,
  viewportHeight: number,
  bufferPx = VIEWPORT_BUFFER_PX,
): Set<string> {
  const visible = new Set<string>();
  const safeZoom = sanitizeZoom(cam.zoom, 1);
  for (const node of nodes) {
    const pos = worldToScreen(cam, node.x, node.y);
    const w = node.width * safeZoom;
    const h = (heights.get(node.id) ?? node.height ?? 260) * safeZoom;
    if (
      pos.x + w >= -bufferPx &&
      pos.x <= viewportWidth + bufferPx &&
      pos.y + h >= -bufferPx &&
      pos.y <= viewportHeight + bufferPx
    ) {
      visible.add(node.id);
    }
  }
  return visible;
}

/**
 * Finds the currently visible card whose screen center is closest to the viewport center
 * ("reading card" frozen against collision avoidance).
 */
export function findReadingCardId(
  nodes: readonly CanvasNode[],
  heights: ReadonlyMap<string, number>,
  cam: Readonly<CameraState>,
  viewportWidth: number,
  viewportHeight: number,
  hiddenNodeIds?: ReadonlySet<string>,
): string | null {
  const safeZoom = sanitizeZoom(cam.zoom, 1);
  const centerX = viewportWidth / 2;
  const centerY = viewportHeight / 2;
  let bestId: string | null = null;
  let bestDist = Infinity;

  for (const node of nodes) {
    if (node.deletedAt !== null || hiddenNodeIds?.has(node.id)) {
      continue;
    }
    const pos = worldToScreen(cam, node.x, node.y);
    const w = node.width * safeZoom;
    const h = (heights.get(node.id) ?? node.height ?? 240) * safeZoom;
    if (pos.x + w < 0 || pos.x > viewportWidth || pos.y + h < 0 || pos.y > viewportHeight) {
      continue;
    }
    const cardCx = pos.x + w / 2;
    const cardCy = pos.y + h / 2;
    const dist = Math.hypot(cardCx - centerX, cardCy - centerY);
    if (dist < bestDist) {
      bestDist = dist;
      bestId = node.id;
    }
  }
  return bestId;
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const item of a) {
    if (!b.has(item)) {
      return false;
    }
  }
  return true;
}

const DEFAULT_WS_ZOOM_MIN = 0.92;

function computeReadingPanelWidthPx(viewportWidth: number, customWidthPx?: number | null): number {
  return computeEffectiveRightPanelWidthPx(viewportWidth, customWidthPx);
}

function detectPureTouchDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
  } catch {
    return false;
  }
}

export function computeInitialWorkspaceCamera(
  wsId: string | null,
  content: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }>,
  width: number,
  height: number,
  leftInset = 0,
): CameraState {
  const safeW = Number.isFinite(width) && width > 0 ? width : 1280;
  const safeH = Number.isFinite(height) && height > 0 ? height : 800;
  const visibleLeft = Math.max(0, leftInset);
  const visibleCenterX = visibleLeft + (safeW - visibleLeft) / 2;
  const visibleCenterY = safeH / 2;

  if (!wsId) {
    return createCamera(visibleCenterX, visibleCenterY, DEFAULT_WS_ZOOM_MIN);
  }
  const bundle = content[wsId];
  const allActiveNodes = bundle ? bundle.nodes.filter((n) => n.deletedAt === null) : [];
  if (allActiveNodes.length === 0) {
    return createCamera(visibleCenterX, visibleCenterY, DEFAULT_WS_ZOOM_MIN);
  }
  const persistedCollapsed = loadCollapsedBranchesForWorkspace(wsId);
  const hiddenNodeIds =
    bundle && persistedCollapsed.length > 0
      ? computeSubtreeCollapseState(bundle.nodes, bundle.edges, new Set(persistedCollapsed))
          .hiddenNodeIds
      : null;
  const visibleActiveNodes =
    hiddenNodeIds && hiddenNodeIds.size > 0
      ? allActiveNodes.filter((n) => !hiddenNodeIds.has(n.id))
      : allActiveNodes;
  const activeNodes = visibleActiveNodes.length > 0 ? visibleActiveNodes : allActiveNodes;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let mostRecentNode: CanvasNode = activeNodes[0] as CanvasNode;

  for (const node of activeNodes) {
    const nodeH = node.height ?? 240;
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + nodeH);
    if (
      node.updatedAt > mostRecentNode.updatedAt ||
      (node.updatedAt === mostRecentNode.updatedAt && node.isRoot && !mostRecentNode.isRoot)
    ) {
      mostRecentNode = node;
    }
  }

  const availW = Math.max(320, safeW - visibleLeft - 96);
  const availH = Math.max(240, safeH - 96);
  const bboxW = Math.max(1, maxX - minX);
  const bboxH = Math.max(1, maxY - minY);
  const fitAllZoom = Math.min(1, availW / bboxW, availH / bboxH);
  const zoom = clamp(
    Math.max(DEFAULT_WS_ZOOM_MIN, fitAllZoom),
    MOTION_TOKENS.lod.wsMinZoom,
    MOTION_TOKENS.lod.wsMaxZoom,
  );

  const focusCx = mostRecentNode.x + mostRecentNode.width / 2;
  const focusCy = mostRecentNode.y + (mostRecentNode.height ?? 240) / 2;
  return createCamera(visibleCenterX - focusCx * zoom, visibleCenterY - focusCy * zoom, zoom);
}

/**
 * Hard P0-1 persistence/conversion guard: guarantees any `table` node (and any preserved `table`
 * sidecar on another node kind) strictly satisfies `isTableData && isValidTableJson` (<= 256 KiB UTF-8).
 */
function ensureSafeTableNode(node: CanvasNode): CanvasNode {
  if (node.kind === "table") {
    if (isTableData(node.table)) {
      try {
        if (isValidTableJson(JSON.stringify(node.table))) {
          return node;
        }
      } catch {
        // Fall through to clamp.
      }
    }
    const safeTable = ensureValidTableData(node.table);
    return {
      ...node,
      table: safeTable,
      summary: summarizeTableData(safeTable),
    };
  }

  if (node.table !== undefined) {
    let sidecarValid = false;
    if (isTableData(node.table)) {
      try {
        sidecarValid = isValidTableJson(JSON.stringify(node.table));
      } catch {
        sidecarValid = false;
      }
    }
    if (!sidecarValid) {
      const clampedSidecar = fitTableDataToByteCap(node.table) ?? undefined;
      if (clampedSidecar !== undefined) {
        return { ...node, table: clampedSidecar };
      }
      const { table: _dropped, ...rest } = node;
      return rest as CanvasNode;
    }
  }

  return node;
}

function sliceUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  if (text.length <= maxChars) {
    return text;
  }
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

/**
 * Computes the exact start character offset of a DOM selection Range within a card body container,
 * preserving paragraph break offsets (`\n\n`) so repeated phrases highlight the exact occurrence.
 */
function computeSelectionStartOffset(bodyEl: HTMLElement, range: Range, quote: string): number {
  const paragraphs = Array.from(bodyEl.querySelectorAll("p"));
  if (paragraphs.length > 0 && range.startContainer) {
    let offset = 0;
    for (let i = 0; i < paragraphs.length; i += 1) {
      const p = paragraphs[i];
      if (!p) continue;
      if (p.contains(range.startContainer)) {
        try {
          const preRange = document.createRange();
          preRange.setStart(p, 0);
          preRange.setEnd(range.startContainer, range.startOffset);
          const localOffset = preRange.toString().length;
          return offset + localOffset;
        } catch {
          const pText = p.textContent ?? "";
          const localIdx = pText.indexOf(quote);
          if (localIdx >= 0) {
            return offset + localIdx;
          }
        }
      }
      offset += (p.textContent ?? "").length + 2;
    }
  }
  const fullBodyText = bodyEl.textContent ?? "";
  return Math.max(0, fullBodyText.indexOf(quote));
}

export interface SpatialAppProps {
  /** Optional override for lab panel visibility (defaults to reading `?lab=1` from window.location.search). */
  readonly forceLab?: boolean;
  /** Optional initial workspace ID to open directly (primarily for deterministic UI behavior tests). */
  readonly initialWorkspaceId?: string | null;
  /** Optional injectable StorageAdapter for deterministic persistence/reload tests. */
  readonly storage?: StorageAdapter;
  /** Optional injectable fetch implementation for auth, sync, OAuth, and model streaming tests. */
  readonly fetchImpl?: typeof fetch;
  /** Optional cloud sync configuration override. */
  readonly syncConfig?: SyncRuntimeConfig;
  /** Optional navigation callback (used for OpenRouter OAuth redirect in tests). */
  readonly onNavigate?: (url: string) => void;
  /** Optional headless callback receiving the mounted BrainstormController instance (used by tests & M3). */
  readonly onBrainstormControllerReady?: (controller: BrainstormController | null) => void;
}

const LEFT_SIDEBAR_RESERVED_PX = 288;
const LEFT_SIDEBAR_PIN_SHIFT_PX = 144;
const CLOSED_RIGHT_PANEL: RightPanelState = {
  open: false,
  mode: "card",
  nodeId: null,
  activeTab: "detail",
  detailEditing: "none",
};

const BRAINSTORM_FOLLOW_IDLE_MS = 8_000;
const CHAT_THREAD_CUTOFFS_STORAGE_KEY = "adhd_brainstorm_chat_thread_cutoffs_v1";
const WORKSPACE_PANEL_STATE_STORAGE_KEY = "adhd_brainstorm_panel_state_v1";

interface SavedWorkspacePanelState {
  readonly open: boolean;
  readonly mode: RightPanelMode;
  readonly nodeId: string | null;
}

function loadPersistedChatThreadCutoffs(): Record<string, readonly number[]> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(CHAT_THREAD_CUTOFFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, readonly number[]> = {};
    for (const [wsId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(val)) {
        const nums = val.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
        if (nums.length > 0) {
          out[wsId] = nums;
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

function persistChatThreadCutoffs(map: Record<string, readonly number[]>): void {
  if (typeof window === "undefined") return;
  try {
    const cleaned: Record<string, readonly number[]> = {};
    for (const [wsId, nums] of Object.entries(map)) {
      if (nums.length > 0) cleaned[wsId] = nums;
    }
    if (Object.keys(cleaned).length === 0) {
      window.localStorage.removeItem(CHAT_THREAD_CUTOFFS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CHAT_THREAD_CUTOFFS_STORAGE_KEY, JSON.stringify(cleaned));
    }
  } catch {
    // Ignore storage errors
  }
}

function loadPersistedWorkspacePanelStates(): Map<string, SavedWorkspacePanelState> {
  const result = new Map<string, SavedWorkspacePanelState>();
  if (typeof window === "undefined") return result;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_PANEL_STATE_STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return result;
    for (const [wsId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof val === "object" && val !== null && !Array.isArray(val)) {
        const rec = val as Record<string, unknown>;
        if (
          typeof rec.open === "boolean" &&
          (rec.mode === "chat" || rec.mode === "card") &&
          (rec.nodeId === null || typeof rec.nodeId === "string")
        ) {
          result.set(wsId, { open: rec.open, mode: rec.mode, nodeId: rec.nodeId });
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
  return result;
}

function persistWorkspacePanelStates(map: ReadonlyMap<string, SavedWorkspacePanelState>): void {
  if (typeof window === "undefined") return;
  try {
    if (map.size === 0) {
      window.localStorage.removeItem(WORKSPACE_PANEL_STATE_STORAGE_KEY);
      return;
    }
    const obj: Record<string, SavedWorkspacePanelState> = {};
    for (const [wsId, st] of map.entries()) {
      obj[wsId] = st;
    }
    window.localStorage.setItem(WORKSPACE_PANEL_STATE_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage errors
  }
}

function remapAppliedSummaryJson(
  summaryJson: string | null,
  nodeIdMap: ReadonlyMap<string, string>,
): string | null {
  if (!summaryJson || nodeIdMap.size === 0) return summaryJson;
  try {
    const parsed = JSON.parse(summaryJson) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return summaryJson;
    }
    const rec = { ...(parsed as Record<string, unknown>) };
    if (Array.isArray(rec.entries)) {
      rec.entries = rec.entries.map((entry) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          return entry;
        }
        const entryRec = entry as Record<string, unknown>;
        if (typeof entryRec.nodeId === "string" && nodeIdMap.has(entryRec.nodeId)) {
          return { ...entryRec, nodeId: nodeIdMap.get(entryRec.nodeId) };
        }
        return entry;
      });
    }
    if (Array.isArray(rec.affectedNodeIds)) {
      rec.affectedNodeIds = rec.affectedNodeIds.map((id) =>
        typeof id === "string" ? (nodeIdMap.get(id) ?? id) : id,
      );
    }
    return JSON.stringify(rec);
  } catch {
    return summaryJson;
  }
}
const BRAINSTORM_SAFE_MARGIN_PX = 48;

function sanitizeAiMetaForSnapshot(
  aiMeta: AiNodeMeta | undefined,
  nowMs: number,
): AiNodeMeta | undefined {
  if (!aiMeta) return undefined;
  const cloned: AiNodeMeta = {
    ...aiMeta,
    ...(aiMeta.keyPoints ? { keyPoints: [...aiMeta.keyPoints] } : {}),
    ...(aiMeta.usage ? { usage: { ...aiMeta.usage } } : {}),
  };
  if (cloned.status === "queued" || cloned.status === "streaming") {
    return {
      ...cloned,
      status: "aborted",
      timestampLabel: formatClockLabel(nowMs),
    };
  }
  return cloned;
}

function remapChildSourceSelections(
  nodes: readonly CanvasNode[],
  parentNodeId: string,
  updatedParent: CanvasNode,
  mappedAnchors: readonly Cm6AnchorSpan[] | undefined,
  updatedAt: number,
): { readonly nextNodes: CanvasNode[]; readonly modifiedChildren: CanvasNode[] } {
  const mappedByTargetId = new Map<string, Cm6AnchorSpan>();
  if (mappedAnchors) {
    for (const span of mappedAnchors) {
      mappedByTargetId.set(span.targetNodeId, span);
    }
  }
  const modifiedChildren: CanvasNode[] = [];
  const nextNodes = nodes.map((n) => {
    if (n.id === parentNodeId) {
      return updatedParent;
    }
    if (mappedAnchors !== undefined && n.sourceSelection?.sourceNodeId === parentNodeId) {
      const span = mappedByTargetId.get(n.id);
      if (span && span.to > span.from) {
        if (
          n.sourceSelection.startOffset !== span.from ||
          n.sourceSelection.endOffset !== span.to
        ) {
          const updatedChild: CanvasNode = {
            ...n,
            sourceSelection: {
              ...n.sourceSelection,
              startOffset: span.from,
              endOffset: span.to,
            },
            updatedAt,
          };
          modifiedChildren.push(updatedChild);
          return updatedChild;
        }
      } else if (n.sourceSelection.endOffset > n.sourceSelection.startOffset) {
        // Anchored span was deleted: invalidate underline on parent while preserving child's quote text!
        const invalidatedChild: CanvasNode = {
          ...n,
          sourceSelection: {
            ...n.sourceSelection,
            startOffset: 0,
            endOffset: 0,
          },
          updatedAt,
        };
        modifiedChildren.push(invalidatedChild);
        return invalidatedChild;
      }
    }
    return n;
  });
  return { nextNodes, modifiedChildren };
}

type PendingUndoAction =
  | {
      readonly type: "edge";
      readonly board: "atlas" | "workspace";
      readonly workspaceId: string | null;
      readonly edgeId?: string;
      readonly sourceId: string;
      readonly targetId: string;
      readonly kind?: "branch" | "cross_link";
      readonly label: string;
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: "card";
      readonly workspaceId: string;
      readonly node: CanvasNode;
      readonly thinking?: string;
      readonly incidentEdges: readonly CanvasEdge[];
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: "workspace";
      readonly workspace: Workspace;
      readonly nodes: readonly CanvasNode[];
      readonly edges: readonly CanvasEdge[];
      readonly incidentLinks: readonly WorkspaceLink[];
      readonly thinkingByNodeId: Readonly<Record<string, string>>;
      readonly chatMessagesReady?: Promise<readonly ChatMessage[]>;
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: "convert";
      readonly workspaceId: string;
      readonly nodeId: string;
      readonly previousNode: CanvasNode;
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: "ai_enrich";
      readonly workspaceId: string;
      readonly nodeId: string;
      readonly prevTitle: string;
      readonly prevContent: string;
      readonly prevPrompt?: string;
      readonly prevAiMeta?: AiNodeMeta;
      readonly prevThinking?: string;
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: "workspace_edit";
      readonly workspaceId: string;
      readonly previousTitle: string;
      readonly previousSummary: string;
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: "brainstorm_turn";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: "organize_layout";
      readonly workspaceId: string;
      readonly previousPositions: Readonly<
        Record<string, { readonly x: number; readonly y: number }>
      >;
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: "subtree_collapse";
      readonly workspaceId: string;
      readonly nodeId: string;
      readonly prevCollapsed: boolean;
      readonly nextCollapsed: boolean;
      readonly previousPositions: Readonly<
        Record<string, { readonly x: number; readonly y: number }>
      >;
      readonly nextPositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
      readonly x: number;
      readonly y: number;
      readonly expiresAt: number;
    };

function remapUndoStackIds(
  stack: readonly PendingUndoAction[],
  wsIdMap: ReadonlyMap<string, string>,
  nodeIdMap: ReadonlyMap<string, string>,
): PendingUndoAction[] {
  if (wsIdMap.size === 0 && nodeIdMap.size === 0) {
    return [...stack];
  }
  const mapWs = (id: string): string => wsIdMap.get(id) ?? id;
  const mapNode = (id: string): string => nodeIdMap.get(id) ?? id;
  return stack.map((entry) => {
    switch (entry.type) {
      case "edge":
        if (entry.board === "atlas") {
          return {
            ...entry,
            sourceId: mapWs(entry.sourceId),
            targetId: mapWs(entry.targetId),
          };
        }
        return {
          ...entry,
          workspaceId: entry.workspaceId ? mapWs(entry.workspaceId) : null,
          sourceId: mapNode(entry.sourceId),
          targetId: mapNode(entry.targetId),
        };
      case "card":
        return {
          ...entry,
          workspaceId: mapWs(entry.workspaceId),
          node: {
            ...entry.node,
            workspaceId: mapWs(entry.node.workspaceId),
            parentId: entry.node.parentId !== null ? mapNode(entry.node.parentId) : null,
            ...(entry.node.sourceSelection
              ? {
                  sourceSelection: {
                    ...entry.node.sourceSelection,
                    sourceNodeId: mapNode(entry.node.sourceSelection.sourceNodeId),
                  },
                }
              : {}),
          },
          incidentEdges: entry.incidentEdges.map((edge) => ({
            ...edge,
            workspaceId: mapWs(edge.workspaceId),
            sourceNodeId: mapNode(edge.sourceNodeId),
            targetNodeId: mapNode(edge.targetNodeId),
          })),
        };
      case "convert":
        return {
          ...entry,
          workspaceId: mapWs(entry.workspaceId),
          nodeId: mapNode(entry.nodeId),
          previousNode: {
            ...entry.previousNode,
            id: mapNode(entry.previousNode.id),
            workspaceId: mapWs(entry.previousNode.workspaceId),
            parentId:
              entry.previousNode.parentId !== null ? mapNode(entry.previousNode.parentId) : null,
            ...(entry.previousNode.sourceSelection
              ? {
                  sourceSelection: {
                    ...entry.previousNode.sourceSelection,
                    sourceNodeId: mapNode(entry.previousNode.sourceSelection.sourceNodeId),
                  },
                }
              : {}),
          },
        };
      case "ai_enrich":
        return {
          ...entry,
          workspaceId: mapWs(entry.workspaceId),
          nodeId: mapNode(entry.nodeId),
        };
      case "workspace_edit":
        return {
          ...entry,
          workspaceId: mapWs(entry.workspaceId),
        };
      case "brainstorm_turn":
        return {
          ...entry,
          workspaceId: mapWs(entry.workspaceId),
        };
      case "organize_layout": {
        const remappedPositions: Record<string, { readonly x: number; readonly y: number }> = {};
        for (const [nid, pos] of Object.entries(entry.previousPositions)) {
          remappedPositions[mapNode(nid)] = pos;
        }
        return {
          ...entry,
          workspaceId: mapWs(entry.workspaceId),
          previousPositions: remappedPositions,
        };
      }
      case "subtree_collapse": {
        const remappedPrev: Record<string, { readonly x: number; readonly y: number }> = {};
        for (const [nid, pos] of Object.entries(entry.previousPositions)) {
          remappedPrev[mapNode(nid)] = pos;
        }
        const remappedNext: Record<string, { readonly x: number; readonly y: number }> = {};
        for (const [nid, pos] of Object.entries(entry.nextPositions)) {
          remappedNext[mapNode(nid)] = pos;
        }
        return {
          ...entry,
          workspaceId: mapWs(entry.workspaceId),
          nodeId: mapNode(entry.nodeId),
          previousPositions: remappedPrev,
          nextPositions: remappedNext,
        };
      }
      case "workspace":
        return {
          ...entry,
          incidentLinks: entry.incidentLinks.map((link) => ({
            ...link,
            sourceWorkspaceId: mapWs(link.sourceWorkspaceId),
            targetWorkspaceId: mapWs(link.targetWorkspaceId),
          })),
        };
      default:
        return entry;
    }
  });
}

export function SpatialApp({
  forceLab,
  initialWorkspaceId = null,
  storage: injectedStorage,
  fetchImpl,
  syncConfig,
  onNavigate,
  onBrainstormControllerReady,
}: SpatialAppProps = {}) {
  const ownedStorageRef = useRef<boolean>(injectedStorage === undefined);
  const storageRef = useRef<StorageAdapter | null>(null);
  if (storageRef.current === null) {
    storageRef.current = injectedStorage ?? createDefaultWebStorage();
  }
  const storage = storageRef.current;
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const clearingLocalDataRef = useRef(false);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    const owned = ownedStorageRef.current;
    const currentStorage = storage;
    return () => {
      isMountedRef.current = false;
      if (owned) {
        void currentStorage.close();
      }
    };
  }, [storage]);

  const initialData = useMemo(() => createDemoDataset(), []);
  const viewportMemory = useViewportMemory({
    disabled: initialWorkspaceId != null,
  });
  const viewportMemoryRef = useRef(viewportMemory);
  viewportMemoryRef.current = viewportMemory;

  const rememberedBootWorkspaceId =
    initialWorkspaceId === null &&
    viewportMemory.initialMemory?.mode === "workspace" &&
    viewportMemory.initialMemory.activeWorkspaceId !== null
      ? viewportMemory.initialMemory.activeWorkspaceId
      : null;
  const effectiveBootWorkspaceId = initialWorkspaceId ?? rememberedBootWorkspaceId;

  const initialViewport = useMemo(
    () => ({
      width: typeof window !== "undefined" ? window.innerWidth || 1280 : 1280,
      height: typeof window !== "undefined" ? window.innerHeight || 800 : 800,
    }),
    [],
  );
  const initialWsCamera = useMemo(() => {
    if (
      rememberedBootWorkspaceId !== null &&
      viewportMemory.initialMemory !== null &&
      Object.hasOwn(viewportMemory.initialMemory.workspaceCameras, rememberedBootWorkspaceId)
    ) {
      const snap = viewportMemory.initialMemory.workspaceCameras[rememberedBootWorkspaceId];
      if (snap) {
        return viewportSnapshotToCameraState(snap);
      }
    }
    return computeInitialWorkspaceCamera(
      effectiveBootWorkspaceId,
      initialData.workspaceContent,
      initialViewport.width,
      initialViewport.height,
    );
  }, [
    effectiveBootWorkspaceId,
    initialData.workspaceContent,
    initialViewport.height,
    initialViewport.width,
    rememberedBootWorkspaceId,
    viewportMemory.initialMemory,
  ]);

  // ===== Discrete React State (NEVER updated at 60fps for transient physics coordinates) =====
  const [workspaces, setWorkspaces] = useState<Workspace[]>(initialData.workspaces);
  const [workspaceLinks, setWorkspaceLinks] = useState<WorkspaceLink[]>(initialData.workspaceLinks);
  const [workspaceContent, setWorkspaceContent] = useState(initialData.workspaceContent);

  const [localPrefs, setLocalPrefs] = useState<LocalUserPreferences>(loadLocalPreferences);
  const theme = localPrefs.theme;
  const fontScale = localPrefs.fontScale;
  const [cardMenuCloseSeq, setCardMenuCloseSeq] = useState<number>(0);
  const [osReducedMotion, setOsReducedMotion] = useState<boolean>(readInitialReducedMotion);
  const reducedMotion =
    localPrefs.motionPreference === "reduced"
      ? true
      : localPrefs.motionPreference === "full"
        ? false
        : osReducedMotion;
  const [labParams, setLabParams] = useState<LabTuningParams>(DEFAULT_LAB_PARAMS);
  const [uiMode, setUiMode] = useState<PortalMode>(
    effectiveBootWorkspaceId ? "workspace" : "atlas",
  );
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(
    effectiveBootWorkspaceId,
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const [canvasEditingNodeId, setCanvasEditingNodeId] = useState<string | null>(null);
  const [rightPanel, setRightPanel] = useState<RightPanelState>(CLOSED_RIGHT_PANEL);
  const [panelInputFocused, setPanelInputFocused] = useState<boolean>(false);
  const [panelSessionResetSeq, setPanelSessionResetSeq] = useState<number>(0);

  // v0.6-M3 Brainstorm chat, diff receipts, growth pulse, anti-hijack camera & panel memory state
  const [chatMessagesByWorkspace, setChatMessagesByWorkspace] = useState<
    Record<string, ChatMessage[]>
  >({});
  const chatMessagesByWorkspaceRef = useRef<Record<string, ChatMessage[]>>({});
  chatMessagesByWorkspaceRef.current = chatMessagesByWorkspace;
  const [liveBrainstormByWorkspace, setLiveBrainstormByWorkspace] = useState<
    Record<string, BrainstormLiveStreamState | null>
  >({});
  const [failedBrainstormByMessageId, setFailedBrainstormByMessageId] = useState<
    Record<string, BrainstormFailedTurnInfo>
  >({});
  const [chatDraftByWorkspace, setChatDraftByWorkspace] = useState<Record<string, string>>({});
  const [chatReferencedIdsByWorkspace, setChatReferencedIdsByWorkspace] = useState<
    Record<string, readonly string[]>
  >({});
  const [chatPinnedFocusByWorkspace, setChatPinnedFocusByWorkspace] = useState<
    Record<string, string | null>
  >({});
  const [chatSelectedModelByWorkspace, setChatSelectedModelByWorkspace] = useState<
    Record<string, { readonly profileId: string; readonly model: string }>
  >({});
  const [chatThreadCutoffsByWorkspace, setChatThreadCutoffsByWorkspace] = useState<
    Record<string, readonly number[]>
  >(() => loadPersistedChatThreadCutoffs());
  const chatThreadCutoffsByWorkspaceRef = useRef<Record<string, readonly number[]>>(
    chatThreadCutoffsByWorkspace,
  );
  chatThreadCutoffsByWorkspaceRef.current = chatThreadCutoffsByWorkspace;
  const [activeChatThreadIdxByWorkspace, setActiveChatThreadIdxByWorkspace] = useState<
    Record<string, number>
  >({});
  const activeChatThreadIdxByWorkspaceRef = useRef<Record<string, number>>({});
  activeChatThreadIdxByWorkspaceRef.current = activeChatThreadIdxByWorkspace;
  const pendingNewChatCutoffByWsRef = useRef<
    Map<string, { readonly turnId: string; readonly cutoffIdx: number }>
  >(new Map());
  const activeTurnIdByWsRef = useRef<Map<string, string>>(new Map());
  const retryingFailedMessageIdByWsRef = useRef<Map<string, string>>(new Map());
  const chatReloadSeqRef = useRef<number>(0);
  const [brainstormSessionActiveByWs, setBrainstormSessionActiveByWs] = useState<
    Record<string, boolean>
  >({});
  const brainstormSessionActiveByWsRef = useRef<Record<string, boolean>>({});
  brainstormSessionActiveByWsRef.current = brainstormSessionActiveByWs;
  const [chatAutoFocusSeq, setChatAutoFocusSeq] = useState<number>(0);
  const chatAutoFocusSeqRef = useRef<number>(0);
  const chatAutoFocusTargetWsIdRef = useRef<string | null>(null);
  const requestChatAutoFocus = useCallback((targetWsId: string | null) => {
    chatAutoFocusSeqRef.current += 1;
    chatAutoFocusTargetWsIdRef.current = targetWsId;
    setChatAutoFocusSeq(chatAutoFocusSeqRef.current);
  }, []);
  const clearChatAutoFocus = useCallback(() => {
    chatAutoFocusTargetWsIdRef.current = null;
    setChatAutoFocusSeq(0);
  }, []);
  const handleConsumeChatAutoFocusSeq = useCallback((consumedSeq: number) => {
    if (chatAutoFocusSeqRef.current === consumedSeq) {
      chatAutoFocusTargetWsIdRef.current = null;
    }
    setChatAutoFocusSeq((cur) => (cur === consumedSeq ? 0 : cur));
  }, []);
  const chatScrollTopRef = useRef<Map<string, number>>(new Map());
  const [chatMentionOpen, setChatMentionOpen] = useState<boolean>(false);
  const [chatMentionCloseSignal, setChatMentionCloseSignal] = useState<number>(0);
  const [chatContextPopoverOpen, setChatContextPopoverOpen] = useState<boolean>(false);
  const [chatContextPopoverCloseSignal, setChatContextPopoverCloseSignal] = useState<number>(0);
  const [previewTargetNodeIds, setPreviewTargetNodeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [chipTriggeredUserMsgIds, setChipTriggeredUserMsgIds] = useState<ReadonlySet<string>>(() =>
    loadStoredChipTriggeredMsgIds(),
  );
  const [chatJumpRequest, setChatJumpRequest] = useState<BrainstormChatJumpRequest | null>(null);
  const chatJumpSeqRef = useRef<number>(0);
  const turnIdByChatMessageIdRef = useRef<Map<string, string>>(new Map());
  const activeTurnUserMetaRef = useRef<
    Map<
      string,
      {
        readonly userContent: string;
        readonly referencedNodeIds: readonly string[];
        readonly chipTriggered?: boolean;
      }
    >
  >(new Map());
  const [brainstormNodeIdRemapByWs, setBrainstormNodeIdRemapByWs] = useState<
    Record<string, ReadonlyMap<string, string>>
  >({});
  const [growingNodeIds, setGrowingNodeIds] = useState<ReadonlySet<string>>(() => new Set());
  const growingNodeTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const [updatedFlashNodeIds, setUpdatedFlashNodeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const updatedFlashTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // v1.2 Explore Mode & Spatial Rearrangement UI state (isolated per workspace)
  const [agentMode, setAgentMode] = useState<AgentExecutionMode>("fast");
  const agentModeRef = useRef<AgentExecutionMode>(agentMode);
  agentModeRef.current = agentMode;
  const [pendingClarificationByWs, setPendingClarificationByWs] = useState<
    Readonly<Record<string, ExploreClarifyCardItem | null>>
  >({});
  const pendingClarificationByWsRef = useRef(pendingClarificationByWs);
  pendingClarificationByWsRef.current = pendingClarificationByWs;
  const activeTurnAssistantMsgIdByWsRef = useRef<
    Map<string, { readonly turnId: string; readonly assistantMessageId: string }>
  >(new Map());
  const [resolvedClarificationsByWs, setResolvedClarificationsByWs] = useState<
    Readonly<Record<string, readonly ExploreClarifyCardItem[]>>
  >({});
  const [exploreProgressByWs, setExploreProgressByWs] = useState<
    Readonly<Record<string, ExploreLiveProgressState | null>>
  >({});
  const exploreProgressByWsRef = useRef(exploreProgressByWs);
  exploreProgressByWsRef.current = exploreProgressByWs;
  const [completedExploreProgressByMessageId, setCompletedExploreProgressByMessageId] = useState<
    Readonly<Record<string, ExploreLiveProgressState>>
  >({});
  const [steeringChipsByWs, setSteeringChipsByWs] = useState<
    Readonly<Record<string, readonly ExploreSteeringChipItem[]>>
  >({});
  const [attachedSourcesByWs, setAttachedSourcesByWs] = useState<
    Readonly<Record<string, readonly AttachedSourceItem[]>>
  >({});
  const [spatialZoneHighlights, setSpatialZoneHighlights] = useState<
    readonly {
      readonly workspaceId: string;
      readonly highlight: SpatialZoneHighlight;
      readonly fading: boolean;
    }[]
  >([]);
  const spatialZoneHighlightsRef = useRef(spatialZoneHighlights);
  spatialZoneHighlightsRef.current = spatialZoneHighlights;
  const spatialZoneHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spatialZoneFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [spatialGlidingNodeIds, setSpatialGlidingNodeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const spatialGlideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastUserCanvasInteractionAtRef = useRef<number>(0);
  const [offscreenChangePill, setOffscreenChangePill] = useState<{
    readonly count: number;
    readonly nodeIds: readonly string[];
    readonly workspaceId: string;
  } | null>(null);
  const offscreenPillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const newlyCreatedWorkspaceIdsRef = useRef<Set<string>>(new Set());
  const savedWorkspacePanelStateRef = useRef<Map<string, SavedWorkspacePanelState>>(
    loadPersistedWorkspacePanelStates(),
  );
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [previousAiVersionByNodeId, setPreviousAiVersionByNodeId] = useState<
    Record<string, PreviousAiVersionSnapshot>
  >({});
  const [emptyHintSeqByNodeId, setEmptyHintSeqByNodeId] = useState<Record<string, number>>({});
  const [demoHintVisible, setDemoHintVisible] = useState<boolean>(false);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState<boolean>(false);
  const [leftSidebarPinned, setLeftSidebarPinned] = useState<boolean>(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId | null>(null);
  const isMobileViewport = useIsMobileViewport();
  const isMobileViewportRef = useRef(isMobileViewport);
  isMobileViewportRef.current = isMobileViewport;
  const [isTabletViewport, setIsTabletViewport] = useState<boolean>(() => {
    const w = typeof window !== "undefined" ? window.innerWidth : 1280;
    return w >= 768 && w < RIGHT_PANEL_RESIZE_MIN_VIEWPORT_PX;
  });
  const spatialRootRef = useRef<HTMLDivElement | null>(null);
  const [customRightPanelWidthPx, setCustomRightPanelWidthPx] = useState<number | null>(() =>
    loadRightPanelWidthPx(),
  );
  const customRightPanelWidthPxRef = useRef<number | null>(customRightPanelWidthPx);
  customRightPanelWidthPxRef.current = customRightPanelWidthPx;

  const [canvasWheelMode, setCanvasWheelMode] = useState<CanvasWheelMode>(() =>
    loadCanvasWheelMode(),
  );
  const canvasWheelModeRef = useRef<CanvasWheelMode>(canvasWheelMode);
  canvasWheelModeRef.current = canvasWheelMode;
  const [detectedWheelDevice, setDetectedWheelDevice] = useState<DetectedWheelSource | null>(() =>
    loadDetectedWheelDevice(),
  );
  const detectedWheelDeviceRef = useRef<DetectedWheelSource | null>(detectedWheelDevice);
  const wheelHintShownRef = useRef<boolean>(loadWheelHintShown());
  const wheelHintToastDeviceRef = useRef<DetectedWheelSource | null>(null);
  const wheelHintToastElRef = useRef<HTMLDivElement | null>(null);
  const wheelHintToastTextRef = useRef<HTMLSpanElement | null>(null);
  const wheelHintToastBtnRef = useRef<HTMLButtonElement | null>(null);
  const wheelHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelSessionRef = useRef<WheelSessionState>(createWheelSessionState());

  const dismissWheelHintToast = useCallback(() => {
    if (wheelHintTimerRef.current !== null) {
      clearTimeout(wheelHintTimerRef.current);
      wheelHintTimerRef.current = null;
    }
    wheelHintToastDeviceRef.current = null;
    const toastEl = wheelHintToastElRef.current;
    if (toastEl) {
      toastEl.hidden = true;
      toastEl.removeAttribute("role");
      toastEl.removeAttribute("data-wheel-detect-toast");
    }
    wheelHintToastBtnRef.current?.removeAttribute("data-wheel-toast-switch");
  }, []);

  const showWheelHintToastImperative = useCallback(
    (device: DetectedWheelSource) => {
      const toastEl = wheelHintToastElRef.current;
      const textEl = wheelHintToastTextRef.current;
      const btnEl = wheelHintToastBtnRef.current;
      if (!toastEl || !textEl || !btnEl) {
        return;
      }
      wheelHintToastDeviceRef.current = device;
      const targetMode: DetectedWheelSource = device === "trackpad" ? "mouse" : "trackpad";
      textEl.textContent =
        device === "trackpad"
          ? "已识别为触控板：双指平移，捏合缩放"
          : "已识别为鼠标：滚轮缩放，按住空白拖动平移";
      btnEl.textContent = device === "trackpad" ? "改为鼠标" : "改为触控板";
      btnEl.setAttribute("data-wheel-toast-switch", targetMode);
      toastEl.setAttribute("role", "status");
      toastEl.setAttribute("data-wheel-detect-toast", device);
      toastEl.hidden = false;
      if (wheelHintTimerRef.current !== null) {
        clearTimeout(wheelHintTimerRef.current);
      }
      wheelHintTimerRef.current = setTimeout(() => {
        wheelHintTimerRef.current = null;
        dismissWheelHintToast();
      }, WHEEL_HINT_TOAST_DURATION_MS);
    },
    [dismissWheelHintToast],
  );

  const recordWheelDetection = useCallback(
    (device: DetectedWheelSource) => {
      if (canvasWheelModeRef.current !== "auto") {
        return;
      }
      if (detectedWheelDeviceRef.current !== device) {
        detectedWheelDeviceRef.current = device;
        saveDetectedWheelDevice(device);
        if (settingsTabRef.current !== null) {
          setDetectedWheelDevice(device);
        }
      }
      if (
        !isMobileViewportRef.current &&
        !detectPureTouchDevice() &&
        wheelHintToastDeviceRef.current !== null &&
        wheelHintToastDeviceRef.current !== device
      ) {
        showWheelHintToastImperative(device);
        return;
      }
      if (!wheelHintShownRef.current && !isMobileViewportRef.current && !detectPureTouchDevice()) {
        wheelHintShownRef.current = true;
        saveWheelHintShown();
        showWheelHintToastImperative(device);
      }
    },
    [showWheelHintToastImperative],
  );

  const handleChangeCanvasWheelMode = useCallback(
    (nextMode: CanvasWheelMode) => {
      canvasWheelModeRef.current = nextMode;
      setCanvasWheelMode(nextMode);
      saveCanvasWheelMode(nextMode);
      resetWheelSessionState(wheelSessionRef.current);
      dismissWheelHintToast();
    },
    [dismissWheelHintToast],
  );

  const handleSwitchModeFromWheelToast = useCallback(() => {
    const activeDevice = wheelHintToastDeviceRef.current;
    if (!activeDevice) return;
    handleChangeCanvasWheelMode(activeDevice === "trackpad" ? "mouse" : "trackpad");
  }, [handleChangeCanvasWheelMode]);

  const handleRedetectWheelDevice = useCallback(() => {
    resetWheelSessionState(wheelSessionRef.current);
    detectedWheelDeviceRef.current = null;
    setDetectedWheelDevice(null);
    clearDetectedWheelDevice();
    wheelHintShownRef.current = false;
    clearWheelHintShown();
    dismissWheelHintToast();
  }, [dismissWheelHintToast]);

  const syncRightPanelCssWidthVar = useCallback(
    (viewportWidth: number, customWidth: number | null) => {
      const rootEl = spatialRootRef.current;
      if (!rootEl) return;
      if (
        customWidth !== null &&
        !isMobileViewportRef.current &&
        viewportWidth >= RIGHT_PANEL_RESIZE_MIN_VIEWPORT_PX
      ) {
        const clamped = computeReadingPanelWidthPx(viewportWidth, customWidth);
        rootEl.style.setProperty("--right-panel-w", `${clamped}px`);
      } else {
        rootEl.style.removeProperty("--right-panel-w");
      }
    },
    [],
  );

  const handleCommitRightPanelWidth = useCallback(
    (widthPx: number) => {
      const viewportWidth = viewportSizeRef.current.width || window.innerWidth || 1440;
      const clamped = computeReadingPanelWidthPx(viewportWidth, widthPx);
      customRightPanelWidthPxRef.current = clamped;
      setCustomRightPanelWidthPx(clamped);
      saveRightPanelWidthPx(clamped);
      syncRightPanelCssWidthVar(viewportWidth, clamped);
    },
    [syncRightPanelCssWidthVar],
  );

  const handleResetRightPanelWidth = useCallback(() => {
    customRightPanelWidthPxRef.current = null;
    setCustomRightPanelWidthPx(null);
    clearRightPanelWidthPx();
    const viewportWidth = viewportSizeRef.current.width || window.innerWidth || 1440;
    syncRightPanelCssWidthVar(viewportWidth, null);
  }, [syncRightPanelCssWidthVar]);

  useEffect(() => {
    const viewportWidth =
      viewportSizeRef.current.width || (typeof window !== "undefined" ? window.innerWidth : 1440);
    if (isMobileViewport || isTabletViewport) {
      spatialRootRef.current?.style.removeProperty("--right-panel-w");
      return;
    }
    syncRightPanelCssWidthVar(viewportWidth, customRightPanelWidthPx);
  }, [customRightPanelWidthPx, isMobileViewport, isTabletViewport, syncRightPanelCssWidthVar]);

  useEffect(() => {
    if (isMobileViewport) {
      dismissWheelHintToast();
    }
  }, [dismissWheelHintToast, isMobileViewport]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleStorageSync = (e: StorageEvent) => {
      if (e.storageArea && e.storageArea !== window.localStorage) {
        return;
      }
      if (e.key === null || e.key === CANVAS_WHEEL_MODE_STORAGE_KEY) {
        const nextMode: CanvasWheelMode =
          e.key === null
            ? loadCanvasWheelMode()
            : isCanvasWheelMode(e.newValue)
              ? e.newValue
              : "auto";
        if (canvasWheelModeRef.current !== nextMode) {
          canvasWheelModeRef.current = nextMode;
          setCanvasWheelMode(nextMode);
          resetWheelSessionState(wheelSessionRef.current);
          dismissWheelHintToast();
        }
      }
      if (e.key === null || e.key === CANVAS_WHEEL_DETECTED_STORAGE_KEY) {
        const nextDetected: DetectedWheelSource | null =
          e.key === null
            ? loadDetectedWheelDevice()
            : isDetectedWheelSource(e.newValue)
              ? e.newValue
              : null;
        if (detectedWheelDeviceRef.current !== nextDetected) {
          detectedWheelDeviceRef.current = nextDetected;
          setDetectedWheelDevice(nextDetected);
        }
      }
      if (e.key === null || e.key === CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY) {
        const nextHintShown = e.key === null ? loadWheelHintShown() : e.newValue === "1";
        wheelHintShownRef.current = nextHintShown;
        if (nextHintShown) {
          dismissWheelHintToast();
        }
      }
      if (e.key === null || e.key === RIGHT_PANEL_WIDTH_STORAGE_KEY) {
        let nextWidth: number | null;
        if (e.key === null) {
          nextWidth = loadRightPanelWidthPx();
        } else if (!e.newValue) {
          nextWidth = null;
        } else {
          const parsed = Number(e.newValue);
          nextWidth =
            Number.isFinite(parsed) && parsed >= RIGHT_PANEL_RESIZE_MIN_PX
              ? Math.round(
                  Math.min(RIGHT_PANEL_RESIZE_MAX_PX, Math.max(RIGHT_PANEL_RESIZE_MIN_PX, parsed)),
                )
              : null;
        }
        if (customRightPanelWidthPxRef.current !== nextWidth) {
          customRightPanelWidthPxRef.current = nextWidth;
          setCustomRightPanelWidthPx(nextWidth);
          const viewportWidth = viewportSizeRef.current.width || window.innerWidth || 1440;
          syncRightPanelCssWidthVar(viewportWidth, nextWidth);
        }
      }
    };
    window.addEventListener("storage", handleStorageSync);
    return () => {
      window.removeEventListener("storage", handleStorageSync);
    };
  }, [dismissWheelHintToast, syncRightPanelCssWidthVar]);

  useEffect(() => {
    return () => {
      if (wheelHintTimerRef.current !== null) {
        clearTimeout(wheelHintTimerRef.current);
        wheelHintTimerRef.current = null;
      }
    };
  }, []);
  const [mobileSheetSnap, setMobileSheetSnap] = useState<MobileSheetSnap>("half");
  const mobileSheetSnapRef = useRef<MobileSheetSnap>("half");
  mobileSheetSnapRef.current = mobileSheetSnap;
  const [panelMobileMenuOpen, setPanelMobileMenuOpen] = useState(false);
  const panelMobileMenuOpenRef = useRef(false);
  panelMobileMenuOpenRef.current = panelMobileMenuOpen;
  const [panelMobileMenuCloseSignal, setPanelMobileMenuCloseSignal] = useState(0);
  const [modelRowMenuOpen, setModelRowMenuOpen] = useState(false);
  const modelRowMenuOpenRef = useRef(false);
  modelRowMenuOpenRef.current = modelRowMenuOpen;
  const [modelRowMenuCloseSignal, setModelRowMenuCloseSignal] = useState(0);
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const syncPopoverOpenRef = useRef(false);
  syncPopoverOpenRef.current = syncPopoverOpen;
  const [syncPopoverCloseSignal, setSyncPopoverCloseSignal] = useState(0);
  const cleanupOrPromoteTransientNodeRef = useRef<((preferredWsId?: string | null) => void) | null>(
    null,
  );
  const lastInputTypeRef = useRef<"mouse" | "touch" | "pen">("mouse");
  const mobileAtlasCenteredRef = useRef(false);

  const [dockMenuOpen, setDockMenuOpen] = useState<boolean>(false);
  const [activeTableCellByNodeId, setActiveTableCellByNodeId] = useState<
    Record<string, ActiveTableCell | null>
  >({});
  const [lossyConversionNodeId, setLossyConversionNodeId] = useState<string | null>(null);
  const [flashingNodeId, setFlashingNodeId] = useState<string | null>(null);
  const [pulsingNodeId, setPulsingNodeId] = useState<string | null>(null);
  const [pulsingWorkspaceId, setPulsingWorkspaceId] = useState<string | null>(null);
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [activeSelection, setActiveSelection] = useState<ActiveTextSelection | null>(null);
  const [focusedAtlasId, setFocusedAtlasId] = useState<string | null>(null);
  const [editingAtlasSummaryId, setEditingAtlasSummaryId] = useState<string | null>(null);
  const [atlasSummaryDraft, setAtlasSummaryDraft] = useState<string>("");
  const [localTrialDismissed, setLocalTrialDismissed] = useState<boolean>(() =>
    readLocalTrialPreference(),
  );
  const [authGateDialogOpen, setAuthGateDialogOpen] = useState<boolean>(false);
  const [nativeConnectDialogOpen, setNativeConnectDialogOpen] = useState<boolean>(false);
  const [nativeConnectPrefillUrl, setNativeConnectPrefillUrl] = useState<string>("");
  const [nativeMergeConfirm, setNativeMergeConfirm] = useState<{
    readonly open: boolean;
    readonly localCanvasCount: number;
    readonly busy: boolean;
    readonly error: string | null;
  }>({ open: false, localCanvasCount: 0, busy: false, error: null });
  const [closeSyncDialog, setCloseSyncDialog] = useState<{
    readonly open: boolean;
    readonly pendingCount: number;
    readonly initialPendingCount: number;
    readonly statusText: string | null;
  }>({ open: false, pendingCount: 0, initialPendingCount: 0, statusText: null });
  const closeSyncTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeGuardActiveRef = useRef<boolean>(false);
  const allowImmediateCloseRef = useRef<boolean>(false);
  const [legacyUsernameBannerVisible, setLegacyUsernameBannerVisible] = useState<boolean>(false);
  const legacyUsernameBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleSelectCardRef = useRef<((id: string) => void) | null>(null);
  const [streamingTableNodeIds, setStreamingTableNodeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const streamingTableNodeIdsRef = useRef<Set<string>>(new Set());
  const markTableNodeStreaming = useCallback((nodeId: string, streaming: boolean) => {
    if (streaming) {
      streamingTableNodeIdsRef.current.add(nodeId);
    } else {
      streamingTableNodeIdsRef.current.delete(nodeId);
    }
    setStreamingTableNodeIds((prev) => {
      if (streaming) {
        if (prev.has(nodeId)) return prev;
        const next = new Set(prev);
        next.add(nodeId);
        return next;
      }
      if (!prev.has(nodeId)) return prev;
      const next = new Set(prev);
      next.delete(nodeId);
      return next;
    });
  }, []);
  const [tableAiErrorByNodeId, setTableAiErrorByNodeId] = useState<Record<string, string>>({});

  const [draftWorkspace, setDraftWorkspace] = useState<{
    readonly x: number;
    readonly y: number;
    readonly title: string;
  } | null>(null);
  const [domMounted, setDomMounted] = useState(true);
  const [edgeConnectActive, setEdgeConnectActive] = useState(false);
  const [connectingFrom, setConnectingFrom] = useState<{
    readonly board: "atlas" | "workspace";
    readonly id: string;
  } | null>(null);
  const [longPressActionTarget, setLongPressActionTarget] = useState<{
    readonly board: "atlas" | "workspace";
    readonly id: string;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const [selectedEdgeActive, setSelectedEdgeActive] = useState(false);
  const [searchCloseSignal, setSearchCloseSignal] = useState(0);
  const [atlasDotMode, setAtlasDotMode] = useState(false);
  const [thinkingByNodeId, setThinkingByNodeId] = useState<Record<string, string>>({});
  const [undoAction, setUndoAction] = useState<PendingUndoAction | null>(null);
  const [canvasBanner, setCanvasBanner] = useState<{
    readonly text: string;
    readonly warning?: boolean;
  } | null>(null);
  const [visibleNodeIds, setVisibleNodeIds] = useState<ReadonlySet<string>>(() => {
    if (!initialWorkspaceId) {
      return new Set();
    }
    const bundle = initialData.workspaceContent[initialWorkspaceId];
    if (!bundle) {
      return new Set();
    }
    return computeVisibleNodeIds(
      bundle.nodes,
      new Map(),
      initialWsCamera,
      initialViewport.width,
      initialViewport.height,
    );
  });

  const labEnabled = forceLab ?? isLabEnabledFromLocation();

  // ===== Imperative Refs (60fps engines, Canvas renderers, DOM handles) =====
  const atlasLayerRef = useRef<HTMLDivElement | null>(null);
  const atlasWorldRef = useRef<HTMLDivElement | null>(null);
  const workspaceLayerRef = useRef<HTMLDivElement | null>(null);
  const atlasCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const overPullRef = useRef<HTMLDivElement | null>(null);
  const labZoomReadoutRef = useRef<HTMLDivElement | null>(null);
  const lastLabZoomTextRef = useRef<string>("");
  const edgeAnchorElRef = useRef<HTMLDivElement | null>(null);
  const edgeDisconnectBtnRef = useRef<HTMLButtonElement | null>(null);
  const dockWrapRef = useRef<HTMLDivElement | null>(null);
  const draftEditorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const draftWorkspaceRef = useRef<{
    readonly x: number;
    readonly y: number;
    readonly title: string;
  } | null>(null);
  const discardingDraftWorkspaceRef = useRef<boolean>(false);

  const atlasRendererRef = useRef<CanvasRenderer | null>(null);
  const wsRendererRef = useRef<CanvasRenderer | null>(null);
  const wsPhysicsRef = useRef<PhysicsEngine>(new PhysicsEngine("workspace_near_mid"));
  const portalRef = useRef<PortalFlipController>(
    new PortalFlipController({ reducedMotion: readInitialReducedMotion() }),
  );
  const diveCtrlRef = useRef<ZoomToDiveController>(new ZoomToDiveController());
  const overPullCtrlRef = useRef<OverPullController>(new OverPullController());
  const lastOverPullOpacityRef = useRef<number>(0);
  const streamEngineRef = useRef<MockStreamEngine>(new MockStreamEngine(10));

  const atlasCamRef = useRef<CameraState>(
    viewportMemory.initialMemory?.atlasCamera
      ? (() => {
          const snap = viewportMemory.initialMemory.atlasCamera;
          const cam = viewportSnapshotToCameraState(snap);
          return snap.leftSidebarPinned
            ? { ...cam, x: cam.x - LEFT_SIDEBAR_PIN_SHIFT_PX, vx: 0, vy: 0 }
            : cam;
        })()
      : createCamera(640, 420, 1),
  );
  const wsCamRef = useRef<CameraState>(initialWsCamera);
  const savedCamerasRef = useRef<Map<string, CameraState>>(new Map());
  const savedCameraPinnedRef = useRef<Map<string, boolean>>(new Map());
  const bootViewportSeededRef = useRef<boolean>(false);
  if (!bootViewportSeededRef.current) {
    bootViewportSeededRef.current = true;
    if (rememberedBootWorkspaceId !== null) {
      portalRef.current.snapToWorkspace(rememberedBootWorkspaceId);
    }
    if (viewportMemory.initialMemory !== null) {
      for (const [wsId, snap] of Object.entries(viewportMemory.initialMemory.workspaceCameras)) {
        savedCamerasRef.current.set(wsId, viewportSnapshotToCameraState(snap));
        if (snap.leftSidebarPinned !== undefined) {
          savedCameraPinnedRef.current.set(wsId, snap.leftSidebarPinned);
        }
      }
    }
  }
  const lastTrackedAtlasCamRef = useRef<{
    x: number;
    y: number;
    zoom: number;
    pinned: boolean;
  } | null>(null);
  const lastTrackedWsCamRef = useRef<{
    wsId: string;
    x: number;
    y: number;
    zoom: number;
    pinned: boolean;
  } | null>(null);
  const hiddenNodeIdsRef = useRef<ReadonlySet<string>>(new Set());
  const hiddenEdgeIdsRef = useRef<ReadonlySet<string>>(new Set());
  const showCanvasBannerRef = useRef<
    ((text: string, warning?: boolean, autoDismissMs?: number) => void) | null
  >(null);
  const clearSubtreeCollapseAllRef = useRef<(() => void) | null>(null);
  const removeCollapsedNodeIdRef = useRef<((nodeId: string) => boolean) | null>(null);
  const syncVisibleNodeIdsRef = useRef<(() => void) | null>(null);
  const isPendingCloudHydrationRef = useRef<boolean>(false);
  const pendingColdStartViewportReconcileRef = useRef<boolean>(false);
  const revealNodesInWorkspaceRef = useRef<
    | ((
        wsId: string,
        targetNodeIds: readonly string[],
        overrideNodes?: readonly CanvasNode[],
        overrideEdges?: readonly CanvasEdge[],
      ) => boolean)
    | null
  >(null);
  const expandNodeAndAncestorsRef = useRef<((wsId: string, nodeId: string) => boolean) | null>(
    null,
  );
  const toggleSubtreeRef = useRef<((nodeId: string) => boolean) | null>(null);
  const getSubtreeChildCountRef = useRef<((nodeId: string) => number) | null>(null);
  const seededStreamWorkspacesRef = useRef<Set<string>>(new Set());

  const viewportSizeRef = useRef<{ width: number; height: number }>(initialViewport);

  const docCardElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const docCardRefCallbacksRef = useRef<Map<string, (el: HTMLDivElement | null) => void>>(
    new Map(),
  );
  const docCardChildElsRef = useRef<
    Map<
      string,
      {
        frameEl: HTMLElement | null;
        inkEl: HTMLElement | null;
        titleEl: HTMLElement | null;
        summaryEl: HTMLElement | null;
        metaEl: HTMLElement | null;
        pgEl: HTMLElement | null;
      }
    >
  >(new Map());
  const docCardSizesRef = useRef<Map<string, { width: number; height: number }>>(new Map());
  const docCardDriftYRef = useRef<Map<string, number>>(new Map());
  const docCardGlideRef = useRef<
    Map<string, { x: number; y: number; vx: number; vy: number; tx: number; ty: number }>
  >(new Map());
  const hoveredAtlasIdRef = useRef<string | null>(null);
  const atlasZoomLastChangedAtMsRef = useRef<number>(0);

  const cardElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const cardHeightsRef = useRef<Map<string, number>>(new Map());
  const fullLodCardHeightsRef = useRef<Map<string, number>>(new Map());
  const collapsedCardSizesRef = useRef<Map<string, NodeSizeInput>>(new Map());
  const cardAnchorsRef = useRef<Map<string, Map<string, number>>>(new Map());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const expandedNodeIdRef = useRef<string | null>(null);
  const expandStateMachineRef = useRef<NodeExpandStateMachine>(new NodeExpandStateMachine());
  const expandCollapseTimerRef = useRef<number | null>(null);
  const nodeTreeMetaByIdRef = useRef<Map<string, NodeTreeMeta>>(new Map());

  const hoveredCardIdsRef = useRef<Set<string>>(new Set());
  const focusedCardIdsRef = useRef<Set<string>>(new Set());
  const readingCardIdRef = useRef<string | null>(null);
  const highlightedEdgeTargetRef = useRef<string | null>(null);
  const highlightedGroupMemberIdsRef = useRef<ReadonlySet<string> | null>(null);
  const atlasLeftPinnedOffsetActiveRef = useRef<boolean>(false);
  const wsLeftPinnedOffsetActiveRef = useRef<boolean>(false);
  const floatingSidebarDismissedAtRef = useRef<number>(-Infinity);
  const movingUntilMsRef = useRef<number>(0);
  const farZoomIdleSinceMsRef = useRef<number | null>(null);
  const domMountedRef = useRef<boolean>(true);
  const visibleNodeIdsRef = useRef<ReadonlySet<string>>(visibleNodeIds);
  const sessionCreatedNodeIdsRef = useRef<Set<string>>(new Set());
  const reloadSeqRef = useRef<number>(0);
  const localMutationSeqRef = useRef<number>(0);
  const isFreshDemoSessionRef = useRef<boolean>(false);
  const demoPreviewStreamNodeIdsRef = useRef<Set<string>>(new Set());
  const pendingDeferredBranchEdgesRef = useRef<Map<string, CanvasEdge[]>>(new Map());
  const pendingInvalidatedAnchorChildrenRef = useRef<Map<string, string[]>>(new Map());
  const streamGenerationByNodeIdRef = useRef<Map<string, number>>(new Map());
  const activeRequestIdByNodeIdRef = useRef<Map<string, string>>(new Map());
  const supersededStreamNodeIdsRef = useRef<Set<string>>(new Set());
  const flashTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const atlasClickTimerRef = useRef<number | null>(null);
  const atlasPressedIdRef = useRef<string | null>(null);
  const atlasEditorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const atlasEditClickCoordsRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const atlasZoomCommitQueuedRef = useRef<boolean>(false);
  const handleCommitAtlasSummaryEditRef = useRef<((explicitDoc?: string) => void) | null>(null);
  const handleCommitDraftWorkspaceRef = useRef<((explicitDoc?: string) => void) | null>(null);
  const cloudRuntimeControlsRef = useRef<{
    markEntityBusy: (id: string) => void;
    releaseEntityBusy: (id: string) => void;
    flushDeferredHydration: () => Promise<boolean>;
    updateSyncedSettings: (patch: Partial<SyncedUserSettings>) => Promise<void>;
    getProxyUrl: () => string | undefined;
    getAuthToken: () => string | null;
    resolveProfileSecret: (profileId: string) => Promise<string | null>;
    getResearchSettings: () => SyncedResearchSettings;
    getResearchClientContext: () => ResearchClientContext;
    refreshResearchKeyCache: () => Promise<unknown>;
  } | null>(null);
  const atlasInteractionModeRef = useRef<AtlasInteractionMode>("card");
  const searchOpenRef = useRef<boolean>(false);
  const authGateVisibleRef = useRef<boolean>(false);
  const transientNewNodeIdRef = useRef<string | null>(null);
  const activeNodeEditorFlushRef = useRef<{ nodeId: string; flush: () => void } | null>(null);
  const evaluateSelectionRef = useRef<(() => void) | null>(null);
  const finishCardDragRef = useRef<((commit: boolean) => void) | null>(null);
  const cameraFlyRef = useRef<{
    board: "atlas" | "workspace";
    tx: number;
    ty: number;
    tz: number;
    expandNodeId?: string;
    onArrived?: () => void;
  } | null>(null);
  const pendingSearchJumpRef = useRef<{ workspaceId: string; nodeId: string } | null>(null);
  const pendingAtlasJumpRef = useRef<string | null>(null);
  const flyToWorkspaceNodeRef = useRef<((wsId: string, targetNodeId: string) => void) | null>(null);
  const flyToAtlasWorkspaceRef = useRef<((targetWsId: string) => void) | null>(null);
  const triggerPulseWorkspaceRef = useRef<((targetWsId: string) => void) | null>(null);
  const openCardMenuIdsRef = useRef<Set<string>>(new Set());

  // Unified Edge Hotspot, Magnetic Connect & Hover-× Disconnect imperative state (ZERO per-frame setState)
  const pointerStateRef = useRef<{
    x: number;
    y: number;
    buttons: number;
    inside: boolean;
    overQuickDelete: boolean;
  }>({
    x: -10000,
    y: -10000,
    buttons: 0,
    inside: false,
    overQuickDelete: false,
  });
  const lastWheelAtMsRef = useRef<number>(-Infinity);
  const suppressNextClickRef = useRef<{ x: number; y: number; expiresAtMs: number } | null>(null);
  const routedAtlasEdgesRef = useRef<RoutedEdge[]>([]);
  const routedWsEdgesRef = useRef<RoutedEdge[]>([]);
  const atlasRoutingCacheRef = useRef(createEdgeRoutingCache());
  const wsRoutingCacheRef = useRef(createEdgeRoutingCache());
  const lastAtlasZoomRef = useRef<number>(1);
  const lastWsZoomRef = useRef<number>(initialWsCamera.zoom);
  const previousEdgeSidesRef = useRef<Map<string, SidePair>>(new Map());
  const bornEdgesRef = useRef<Map<string, number>>(new Map());
  const fadingEdgesRef = useRef<FadingEdgeGhost[]>([]);

  const edgeHotRef = useRef<{
    board: "atlas" | "workspace";
    cardId: string;
    contact: BorderContact;
    dwellSinceMs: number;
    active: boolean;
  } | null>(null);
  const edgeLinkRef = useRef<{
    board: "atlas" | "workspace";
    sourceCardId: string;
    localX: number;
    localY: number;
    nx: number;
    ny: number;
    targetCardId: string | null;
    targetContact: BorderContact | null;
    targetDuplicate: boolean;
    smoothedEnd: Point2D | null;
    pressStartX: number;
    pressStartY: number;
    isPressing: boolean;
    pointerId?: number;
    captureEl?: HTMLElement | null;
    keyboardMode?: boolean;
  } | null>(null);
  const hoveredEdgeRef = useRef<{
    board: "atlas" | "workspace";
    edgeId: string;
    mid: readonly [number, number];
    buttonPos: readonly [number, number];
    lastSeenMs: number;
  } | null>(null);
  const selectedEdgeRef = useRef<{
    board: "atlas" | "workspace";
    edgeId: string;
  } | null>(null);
  const selectedEdgeTouchModeRef = useRef<boolean>(false);
  const touchSelectedEdgeTimerRef = useRef<number | null>(null);
  const connectingFromRef = useRef<{
    readonly board: "atlas" | "workspace";
    readonly id: string;
  } | null>(null);
  const longPressActionTargetRef = useRef<{
    readonly board: "atlas" | "workspace";
    readonly id: string;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const touchCtrlRef = useRef<TouchGestureController>(new TouchGestureController());
  const touchBoardRef = useRef<"atlas" | "workspace" | null>(null);
  const touchStartCardRef = useRef<{
    readonly board: "atlas" | "workspace";
    readonly cardId: string;
  } | null>(null);
  const suppressNextDblClickUntilMsRef = useRef<number>(-1);
  const touchLongPressTimerRef = useRef<number | null>(null);
  const touchLiftedCardRef = useRef<{
    readonly board: "atlas" | "workspace";
    readonly cardId: string;
  } | null>(null);
  const touchCardDragRef = useRef<{
    board: "atlas" | "workspace";
    cardId: string;
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    currentDx: number;
    currentDy: number;
    moved: boolean;
    startedPhysics: boolean;
  } | null>(null);

  // Latest React state mirrored in refs for the RAF loop without re-subscribing
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const workspaceLinksRef = useRef(workspaceLinks);
  workspaceLinksRef.current = workspaceLinks;
  const workspaceContentRef = useRef(workspaceContent);
  workspaceContentRef.current = workspaceContent;
  const activeWorkspaceIdRef = useRef(activeWorkspaceId);
  activeWorkspaceIdRef.current = activeWorkspaceId;
  const focusedAtlasIdRef = useRef(focusedAtlasId);
  focusedAtlasIdRef.current = focusedAtlasId;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const selectedNodeIdRef = useRef(selectedNodeId);
  selectedNodeIdRef.current = selectedNodeId;
  const canvasEditingNodeIdRef = useRef(canvasEditingNodeId);
  canvasEditingNodeIdRef.current = canvasEditingNodeId;
  const rightPanelRef = useRef<RightPanelState>(rightPanel);
  rightPanelRef.current = rightPanel;
  const panelInputFocusedRef = useRef<boolean>(panelInputFocused);
  panelInputFocusedRef.current = panelInputFocused;
  const unifiedPanelHandleRef = useRef<UnifiedRightPanelHandle | null>(null);
  const flushingForAskAiRef = useRef<boolean>(false);
  const previousAiVersionByNodeIdRef = useRef(previousAiVersionByNodeId);
  previousAiVersionByNodeIdRef.current = previousAiVersionByNodeId;
  const clearPreviousAiVersion = useCallback((nodeId?: string) => {
    if (nodeId === undefined) {
      if (Object.keys(previousAiVersionByNodeIdRef.current).length === 0) return;
      previousAiVersionByNodeIdRef.current = {};
      setPreviousAiVersionByNodeId({});
      return;
    }
    if (!(nodeId in previousAiVersionByNodeIdRef.current)) return;
    const nextMap = { ...previousAiVersionByNodeIdRef.current };
    delete nextMap[nodeId];
    previousAiVersionByNodeIdRef.current = nextMap;
    setPreviousAiVersionByNodeId(nextMap);
  }, []);
  const handlePanelEditableFocusChange = useCallback((focused: boolean) => {
    panelInputFocusedRef.current = focused;
    setPanelInputFocused(focused);
  }, []);
  const demoHintShownRef = useRef<boolean>(false);
  const demoHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNextCardClickRef = useRef<{
    readonly nodeId: string;
    readonly expiresAtMs: number;
  } | null>(null);
  const armSuppressNextCardClick = useCallback((nodeId: string, durationMs = 250) => {
    suppressNextCardClickRef.current = {
      nodeId,
      expiresAtMs: performance.now() + durationMs,
    };
  }, []);
  const fontScaleRef = useRef<FontScaleId>(fontScale);
  fontScaleRef.current = fontScale;
  const prevFontScaleRef = useRef<FontScaleId>(fontScale);
  const wsLodStateRef = useRef<WorkspaceLodState>("full");
  const lastWorldZoomRef = useRef<number>(1);
  const triggerPulseNodeRef = useRef<((nodeId: string) => void) | null>(null);
  const closeRightPanelRef = useRef<(() => void) | null>(null);
  const reloadWorkspaceChatMessagesRef = useRef<((wsId: string) => Promise<void>) | null>(null);
  const handleBrainstormFollowAfterTurnRef = useRef<
    ((wsId: string, affectedNodeIds: readonly string[]) => void) | null
  >(null);
  const askAiInPlaceRef = useRef<((nodeId: string, overrideDoc?: string) => void) | null>(null);
  const clearActiveSelectionRef = useRef<((nowMs?: number) => void) | null>(null);
  const editingAtlasSummaryIdRef = useRef(editingAtlasSummaryId);
  editingAtlasSummaryIdRef.current = editingAtlasSummaryId;
  const atlasSummaryDraftRef = useRef(atlasSummaryDraft);
  atlasSummaryDraftRef.current = atlasSummaryDraft;
  const activeSelectionRef = useRef(activeSelection);
  activeSelectionRef.current = activeSelection;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const settingsTabRef = useRef(settingsTab);
  settingsTabRef.current = settingsTab;
  const dockMenuOpenRef = useRef(dockMenuOpen);
  dockMenuOpenRef.current = dockMenuOpen;
  const leftSidebarOpenRef = useRef(leftSidebarOpen);
  leftSidebarOpenRef.current = leftSidebarOpen;
  const leftSidebarPinnedRef = useRef(leftSidebarPinned);
  leftSidebarPinnedRef.current = leftSidebarPinned;
  const enablePromptCacheRef = useRef(localPrefs.enablePromptCache);
  enablePromptCacheRef.current = localPrefs.enablePromptCache;
  const atlasFloatEnabledRef = useRef(localPrefs.atlasFloatEnabled);
  atlasFloatEnabledRef.current = localPrefs.atlasFloatEnabled;
  const defaultNewWorkspaceCardKindRef = useRef(localPrefs.defaultNewWorkspaceCardKind);
  defaultNewWorkspaceCardKindRef.current = localPrefs.defaultNewWorkspaceCardKind;
  const undoStackRef = useRef<PendingUndoAction[]>([]);
  const redoStackRef = useRef<PendingUndoAction[]>([]);
  const undoActionRef = useRef(undoAction);
  undoActionRef.current = undoAction;
  const thinkingByNodeIdRef = useRef(thinkingByNodeId);
  thinkingByNodeIdRef.current = thinkingByNodeId;
  const draggingCardIdRef = useRef(draggingCardId);
  draggingCardIdRef.current = draggingCardId;
  const atlasDragRef = useRef<{
    workspaceId: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    moved: boolean;
  } | null>(null);
  const cardDragRef = useRef<{
    nodeId: string;
    pointerId: number;
    pointerType: string;
    captureEl: HTMLElement | null;
    startClientX: number;
    startClientY: number;
    startNodeX: number;
    startNodeY: number;
    currentDx: number;
    currentDy: number;
    moved: boolean;
    startedOnTitleArea: boolean;
  } | null>(null);
  const streamCoordinatorLookupRef = useRef<{
    current: { getNodeStatus(nodeId: string): string | null } | null;
  } | null>(null);
  const brainstormControllerRef = useRef<BrainstormController | null>(null);
  const pinnedNodeIdsRef = useRef<Map<string, Set<string>>>(new Map());
  const pendingBrainstormGrowthOriginsRef = useRef<
    Map<
      string,
      {
        readonly originX: number;
        readonly originY: number;
        readonly targetX: number;
        readonly targetY: number;
      }
    >
  >(new Map());
  const pendingBrainstormMovesRef = useRef<
    Map<
      string,
      {
        readonly prevX: number;
        readonly prevY: number;
        readonly targetX: number;
        readonly targetY: number;
      }
    >
  >(new Map());

  const markNodePinned = useCallback((workspaceId: string, nodeId: string) => {
    let set = pinnedNodeIdsRef.current.get(workspaceId);
    if (!set) {
      set = new Set<string>();
      pinnedNodeIdsRef.current.set(workspaceId, set);
    }
    set.add(nodeId);
  }, []);
  const bannerTimerRef = useRef<number | null>(null);

  const showCanvasBanner = useCallback((text: string, warning = false, autoDismissMs = 4000) => {
    setCanvasBanner({ text, warning });
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = null;
    }
    if (autoDismissMs > 0) {
      bannerTimerRef.current = window.setTimeout(() => {
        bannerTimerRef.current = null;
        setCanvasBanner(null);
      }, autoDismissMs);
    }
  }, []);
  showCanvasBannerRef.current = showCanvasBanner;

  const scheduleCurrentCameraSave = useCallback(
    (targetMode?: "atlas" | "workspace", explicitWsId?: string | null) => {
      if (clearingLocalDataRef.current || authGateVisibleRef.current) {
        return;
      }
      const mode =
        targetMode ?? (portalRef.current.getMode() === "workspace" ? "workspace" : "atlas");
      const nowPinned = leftSidebarOpenRef.current && leftSidebarPinnedRef.current;
      if (mode === "atlas") {
        const cam = atlasCamRef.current;
        const prev = lastTrackedAtlasCamRef.current;
        if (
          prev !== null &&
          Math.abs(cam.x - prev.x) < 0.5 &&
          Math.abs(cam.y - prev.y) < 0.5 &&
          Math.abs(cam.zoom - prev.zoom) < 0.002 &&
          prev.pinned === nowPinned
        ) {
          return;
        }
        lastTrackedAtlasCamRef.current = { x: cam.x, y: cam.y, zoom: cam.zoom, pinned: nowPinned };
        viewportMemoryRef.current.scheduleCameraSave(
          { mode: "atlas" },
          { tx: cam.x, ty: cam.y, zoom: cam.zoom, leftSidebarPinned: nowPinned },
        );
        return;
      }
      const wsId = explicitWsId ?? activeWorkspaceIdRef.current;
      if (!wsId) {
        return;
      }
      const cam = wsCamRef.current;
      const prev = lastTrackedWsCamRef.current;
      if (
        prev !== null &&
        prev.wsId === wsId &&
        Math.abs(cam.x - prev.x) < 0.5 &&
        Math.abs(cam.y - prev.y) < 0.5 &&
        Math.abs(cam.zoom - prev.zoom) < 0.002 &&
        prev.pinned === nowPinned
      ) {
        return;
      }
      lastTrackedWsCamRef.current = { wsId, x: cam.x, y: cam.y, zoom: cam.zoom, pinned: nowPinned };
      viewportMemoryRef.current.scheduleCameraSave(
        { mode: "workspace", workspaceId: wsId },
        { tx: cam.x, ty: cam.y, zoom: cam.zoom, leftSidebarPinned: nowPinned },
      );
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = null;
      }
      if (touchSelectedEdgeTimerRef.current !== null) {
        window.clearTimeout(touchSelectedEdgeTimerRef.current);
        touchSelectedEdgeTimerRef.current = null;
      }
      if (touchLongPressTimerRef.current !== null) {
        window.clearTimeout(touchLongPressTimerRef.current);
        touchLongPressTimerRef.current = null;
      }
      suppressNextCardClickRef.current = null;
    };
  }, []);

  const enqueuePersist = useCallback(
    (task: () => Promise<void>) => {
      if (clearingLocalDataRef.current) {
        return Promise.resolve();
      }
      const next = persistQueueRef.current.then(task).catch((err: unknown) => {
        // Surface persistence failures visibly while keeping subsequent queued writes unblocked.
        console.error("[SpatialApp] Local persistence error:", err);
        if (isMountedRef.current) {
          const detail =
            err instanceof Error && err.message.trim().length > 0
              ? err.message.trim()
              : "未知本地存储错误";
          showCanvasBanner(`本地保存失败：${detail}`, true, 0);
        }
      });
      persistQueueRef.current = next;
      return next;
    },
    [showCanvasBanner],
  );

  const flushPendingPersistence = useCallback(async () => {
    await persistQueueRef.current;
  }, []);

  const hideUndoToast = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    undoActionRef.current = null;
    setUndoAction(null);
    setLossyConversionNodeId(null);
  }, []);

  const clearUndoStack = useCallback(() => {
    undoStackRef.current = [];
    redoStackRef.current = [];
    hideUndoToast();
  }, [hideUndoToast]);

  const clearConvertUndoForNode = useCallback(
    (nodeId: string) => {
      if (undoStackRef.current.length > 0) {
        undoStackRef.current = undoStackRef.current.filter(
          (entry) => !(entry.type === "convert" && entry.nodeId === nodeId),
        );
      }
      if (undoActionRef.current?.type === "convert" && undoActionRef.current.nodeId === nodeId) {
        hideUndoToast();
      }
    },
    [hideUndoToast],
  );

  const scheduleUndoAction = useCallback((nextUndo: PendingUndoAction) => {
    // Push onto the session-wide LIFO undo stack (capped at MAX_UNDO_STACK_DEPTH = 20).
    // Hiding the visual toast after UNDO_TOAST_HIDE_MS NEVER clears undoStackRef!
    redoStackRef.current = [];
    const nextStack = [...undoStackRef.current, nextUndo];
    if (nextStack.length > MAX_UNDO_STACK_DEPTH) {
      nextStack.splice(0, nextStack.length - MAX_UNDO_STACK_DEPTH);
    }
    undoStackRef.current = nextStack;

    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    undoActionRef.current = nextUndo;
    setUndoAction(nextUndo);
    const hideDelayMs =
      isMobileViewportRef.current || lastInputTypeRef.current === "touch"
        ? UNDO_TOAST_HIDE_MOBILE_MS
        : UNDO_TOAST_HIDE_MS;
    undoTimerRef.current = window.setTimeout(() => {
      undoTimerRef.current = null;
      undoActionRef.current = null;
      setUndoAction(null);
      setLossyConversionNodeId(null);
    }, hideDelayMs);
  }, []);

  const clearEdgeHighlightClasses = useCallback(() => {
    for (const el of docCardElementsRef.current.values()) {
      el.classList.remove("is-edge-hot", "is-edge-duplicate");
    }
    for (const el of cardElementsRef.current.values()) {
      el.classList.remove("is-edge-hot", "is-edge-duplicate");
    }
    if (typeof document !== "undefined") {
      document.body.classList.remove("is-edge-hover", "is-edge-linking");
    }
    if (edgeAnchorElRef.current) {
      edgeAnchorElRef.current.style.display = "none";
    }
  }, []);

  const cancelActiveEdgeLink = useCallback(() => {
    const activeLink = edgeLinkRef.current;
    if (activeLink?.captureEl && activeLink.pointerId !== undefined) {
      try {
        activeLink.captureEl.releasePointerCapture?.(activeLink.pointerId);
      } catch {
        // Ignore if pointer capture was already released.
      }
    }
    edgeLinkRef.current = null;
    edgeHotRef.current = null;
    setEdgeConnectActive(false);
    clearEdgeHighlightClasses();
  }, [clearEdgeHighlightClasses]);

  const clearHoveredEdgeOverlay = useCallback(() => {
    if (touchSelectedEdgeTimerRef.current !== null) {
      window.clearTimeout(touchSelectedEdgeTimerRef.current);
      touchSelectedEdgeTimerRef.current = null;
    }
    hoveredEdgeRef.current = null;
    selectedEdgeRef.current = null;
    selectedEdgeTouchModeRef.current = false;
    setSelectedEdgeActive(false);
    if (edgeDisconnectBtnRef.current) {
      edgeDisconnectBtnRef.current.style.display = "none";
      edgeDisconnectBtnRef.current.classList.remove("is-hovered", "is-touch-mode");
    }
  }, []);

  const resolveEdgeDisconnectBtnPos = useCallback(
    (
      boardKind: "atlas" | "workspace",
      edgeId: string,
      mid: readonly [number, number],
      touchMode = false,
    ): readonly [number, number] => {
      if (boardKind !== "workspace") {
        return mid;
      }
      const wsId = activeWorkspaceIdRef.current;
      const bundle = wsId ? workspaceContentRef.current[wsId] : undefined;
      const edgeMeta = bundle?.edges.find((e) => e.id === edgeId);
      const hasVisibleCrossLabel = (() => {
        if (!bundle || edgeMeta?.kind !== "cross_link" || edgeMeta.label.trim().length === 0) {
          return false;
        }
        const srcNode = bundle.nodes.find((n) => n.id === edgeMeta.sourceNodeId);
        const dstNode = bundle.nodes.find((n) => n.id === edgeMeta.targetNodeId);
        if (
          srcNode &&
          dstNode &&
          (srcNode.parentId === dstNode.id || dstNode.parentId === srcNode.id)
        ) {
          return false;
        }
        const hasParallelBranch = bundle.edges.some(
          (e) =>
            e.deletedAt === null &&
            e.kind === "branch" &&
            ((e.sourceNodeId === edgeMeta.sourceNodeId &&
              e.targetNodeId === edgeMeta.targetNodeId) ||
              (e.sourceNodeId === edgeMeta.targetNodeId &&
                e.targetNodeId === edgeMeta.sourceNodeId)),
        );
        return !hasParallelBranch;
      })();
      const pos = computeEdgeDisconnectButtonPos(
        mid[0],
        mid[1],
        hasVisibleCrossLabel ? edgeMeta?.label : undefined,
        touchMode ? { buttonRadiusPx: 16 } : undefined,
      );
      return [pos.x, pos.y];
    },
    [],
  );

  const clearLongPressActionTarget = useCallback(() => {
    longPressActionTargetRef.current = null;
    setLongPressActionTarget(null);
  }, []);

  const clearTouchConnectMode = useCallback(() => {
    const prev = connectingFromRef.current;
    connectingFromRef.current = null;
    setConnectingFrom(null);
    if (prev) {
      const map = prev.board === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
      const el = map.get(prev.id);
      if (el) {
        el.classList.remove("is-connect-source");
        delete el.dataset.connectSource;
      }
    }
    for (const el of docCardElementsRef.current.values()) {
      el.classList.remove("is-connect-source");
      delete el.dataset.connectSource;
    }
    for (const el of cardElementsRef.current.values()) {
      el.classList.remove("is-connect-source");
      delete el.dataset.connectSource;
    }
  }, []);

  const startTouchConnectMode = useCallback(
    (board: "atlas" | "workspace", id: string) => {
      clearLongPressActionTarget();
      clearHoveredEdgeOverlay();
      cancelActiveEdgeLink();
      panelInputFocusedRef.current = false;
      setPanelInputFocused(false);
      if (activeSelectionRef.current) {
        window.getSelection()?.removeAllRanges();
        clearActiveSelectionRef.current?.(performance.now());
      }
      if (board === "workspace" && rightPanelRef.current.open) {
        unifiedPanelHandleRef.current?.flush();
        rightPanelRef.current = CLOSED_RIGHT_PANEL;
        setRightPanel(CLOSED_RIGHT_PANEL);
      }
      if (
        board === "workspace" &&
        transientNewNodeIdRef.current !== null &&
        canvasEditingNodeIdRef.current !== transientNewNodeIdRef.current
      ) {
        cleanupOrPromoteTransientNodeRef.current?.(activeWorkspaceIdRef.current);
        const wsId = activeWorkspaceIdRef.current;
        const stillExists = Boolean(
          wsId &&
            workspaceContentRef.current[wsId]?.nodes.some(
              (n) => n.id === id && n.deletedAt === null,
            ),
        );
        if (!stillExists) {
          return;
        }
      }
      const next = { board, id } as const;
      connectingFromRef.current = next;
      setConnectingFrom(next);
      const map = board === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
      for (const [cardId, el] of map.entries()) {
        const isSource = cardId === id;
        el.classList.toggle("is-connect-source", isSource);
        if (isSource) {
          el.dataset.connectSource = "true";
        } else {
          delete el.dataset.connectSource;
        }
      }
    },
    [cancelActiveEdgeLink, clearHoveredEdgeOverlay, clearLongPressActionTarget],
  );

  const clearTouchLongPressTimer = useCallback(() => {
    if (touchLongPressTimerRef.current !== null) {
      window.clearTimeout(touchLongPressTimerRef.current);
      touchLongPressTimerRef.current = null;
    }
  }, []);

  const clearTouchLiftedVisual = useCallback(() => {
    const lifted = touchLiftedCardRef.current;
    if (!lifted) return;
    touchLiftedCardRef.current = null;
    const map = lifted.board === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
    const el = map.get(lifted.cardId);
    if (el) {
      el.classList.remove("is-touch-lifted");
      delete el.dataset.touchLifted;
    }
  }, []);

  const rollbackTouchDrag = useCallback(() => {
    const drag = touchCardDragRef.current;
    touchCardDragRef.current = null;
    clearTouchLiftedVisual();
    if (!drag) return;
    if (drag.board === "workspace") {
      const el = cardElementsRef.current.get(drag.cardId);
      el?.classList.remove("is-dragging", "is-touch-lifted");
      if (drag.startedPhysics) {
        wsPhysicsRef.current.endDrag(false);
      }
      if (el) {
        el.style.transform = "";
        el.style.left = `${drag.startWorldX}px`;
        el.style.top = `${drag.startWorldY}px`;
      }
    } else {
      const el = docCardElementsRef.current.get(drag.cardId);
      if (el) {
        el.classList.remove("is-dragging", "is-touch-lifted");
        el.style.transform = "";
        el.style.left = `${drag.startWorldX}px`;
        el.style.top = `${drag.startWorldY}px`;
      }
    }
    void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
  }, [clearTouchLiftedVisual]);

  const cancelAllTouches = useCallback(() => {
    clearTouchLongPressTimer();
    const res = touchCtrlRef.current.cancelAll();
    if (res.type === "cancelled" && res.rollbackCardId !== null) {
      rollbackTouchDrag();
    } else {
      clearTouchLiftedVisual();
      touchCardDragRef.current = null;
    }
    touchBoardRef.current = null;
    touchStartCardRef.current = null;
  }, [clearTouchLiftedVisual, clearTouchLongPressTimer, rollbackTouchDrag]);

  const cancelAtlasPendingClick = useCallback(() => {
    if (atlasClickTimerRef.current !== null) {
      window.clearTimeout(atlasClickTimerRef.current);
      atlasClickTimerRef.current = null;
    }
    if (atlasPressedIdRef.current) {
      const pressedEl = docCardElementsRef.current.get(atlasPressedIdRef.current);
      pressedEl?.classList.remove("is-pressed");
      atlasPressedIdRef.current = null;
    }
  }, []);

  const cleanupOrPromoteTransientNode = useCallback(
    (preferredWsId?: string | null) => {
      const transientId = transientNewNodeIdRef.current;
      if (!transientId) {
        return;
      }
      transientNewNodeIdRef.current = null;

      let wsId: string | null = null;
      let targetBundle: { nodes: CanvasNode[]; edges: CanvasEdge[] } | undefined;
      let transientNode: CanvasNode | undefined;

      if (preferredWsId) {
        const candidateBundle = workspaceContentRef.current[preferredWsId];
        const found = candidateBundle?.nodes.find((n) => n.id === transientId);
        if (candidateBundle && found) {
          wsId = preferredWsId;
          targetBundle = candidateBundle;
          transientNode = found;
        }
      }
      if (!wsId) {
        for (const [candidateWsId, candidateBundle] of Object.entries(
          workspaceContentRef.current,
        )) {
          const found = candidateBundle.nodes.find((n) => n.id === transientId);
          if (found) {
            wsId = candidateWsId;
            targetBundle = candidateBundle;
            transientNode = found;
            break;
          }
        }
      }
      if (!wsId || !targetBundle || !transientNode) {
        return;
      }

      // Safety backstop (P0-3): NEVER discard a transient node if any active incident edge points to it!
      const hasIncidentEdge = targetBundle.edges.some(
        (e) =>
          e.deletedAt === null &&
          (e.sourceNodeId === transientId || e.targetNodeId === transientId),
      );
      if (!hasIncidentEdge && isNodeBlankForCleanup(transientNode)) {
        const resolvedWsId = wsId;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [resolvedWsId]: {
            ...targetBundle,
            nodes: targetBundle.nodes.filter((n) => n.id !== transientId),
          },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[resolvedWsId];
          if (!cur) return prev;
          return {
            ...prev,
            [resolvedWsId]: {
              ...cur,
              nodes: cur.nodes.filter((n) => n.id !== transientId),
            },
          };
        });
        setWorkspaces((prev) =>
          prev.map((ws) =>
            ws.id === resolvedWsId ? { ...ws, cardCount: Math.max(0, ws.cardCount - 1) } : ws,
          ),
        );
        if (selectedNodeIdRef.current === transientId) {
          selectedNodeIdRef.current = null;
          setSelectedNodeId(null);
        }
        if (expandedNodeIdRef.current === transientId) {
          if (expandCollapseTimerRef.current !== null) {
            window.clearTimeout(expandCollapseTimerRef.current);
            expandCollapseTimerRef.current = null;
          }
          expandStateMachineRef.current.collapse();
          expandedNodeIdRef.current = null;
          setExpandedNodeId(null);
        }
        if (rightPanelRef.current.nodeId === transientId) {
          if (rightPanelRef.current.open && rightPanelRef.current.mode === "chat") {
            const nextPanel: RightPanelState = { ...rightPanelRef.current, nodeId: null };
            rightPanelRef.current = nextPanel;
            setRightPanel(nextPanel);
          } else {
            rightPanelRef.current = CLOSED_RIGHT_PANEL;
            setRightPanel(CLOSED_RIGHT_PANEL);
            panelInputFocusedRef.current = false;
            setPanelInputFocused(false);
          }
        }
        return;
      }

      // Non-blank content OR has an incident edge -> promote & persist cleanly to storage + outbox.
      const nodeToPersist = ensureSafeTableNode(transientNode);
      if (nodeToPersist !== transientNode) {
        const resolvedWsId = wsId;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [resolvedWsId]: {
            ...targetBundle,
            nodes: targetBundle.nodes.map((n) => (n.id === nodeToPersist.id ? nodeToPersist : n)),
          },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[resolvedWsId];
          if (!cur) return prev;
          return {
            ...prev,
            [resolvedWsId]: {
              ...cur,
              nodes: cur.nodes.map((n) => (n.id === nodeToPersist.id ? nodeToPersist : n)),
            },
          };
        });
      }
      localMutationSeqRef.current += 1;
      const thinking = thinkingByNodeIdRef.current[nodeToPersist.id];
      void enqueuePersist(async () => {
        await storage.putEntity(
          "nodes",
          canvasNodeToSyncInput(
            nodeToPersist,
            thinking && thinking.length > 0 ? { thinking } : undefined,
          ),
          { skipOutbox: false },
        );
        await notifyLocalMutationRef.current();
      });
    },
    [enqueuePersist, storage],
  );
  cleanupOrPromoteTransientNodeRef.current = cleanupOrPromoteTransientNode;

  const handleRegisterNodeEditorFlush = useCallback(
    (nodeId: string, flush: (() => void) | null) => {
      if (flush) {
        activeNodeEditorFlushRef.current = { nodeId, flush };
      } else if (activeNodeEditorFlushRef.current?.nodeId === nodeId) {
        activeNodeEditorFlushRef.current = null;
      }
    },
    [],
  );

  const flushActiveNodeEditor = useCallback((expectedNodeId?: string | null) => {
    if (clearingLocalDataRef.current) {
      return;
    }
    const active = activeNodeEditorFlushRef.current;
    if (!active) {
      return;
    }
    if (expectedNodeId && active.nodeId !== expectedNodeId) {
      return;
    }
    active.flush();
  }, []);

  const returnToAtlasImmediately = useCallback(() => {
    if (!clearingLocalDataRef.current) {
      unifiedPanelHandleRef.current?.flush();
    }
    cancelAtlasPendingClick();
    cancelAllTouches();
    finishCardDragRef.current?.(false);
    flushActiveNodeEditor();
    cleanupOrPromoteTransientNode(activeWorkspaceIdRef.current);
    cameraFlyRef.current = null;
    pendingSearchJumpRef.current = null;
    pendingAtlasJumpRef.current = null;
    hoveredCardIdsRef.current.clear();
    focusedCardIdsRef.current.clear();
    openCardMenuIdsRef.current.clear();
    canvasEditingNodeIdRef.current = null;
    setCanvasEditingNodeId(null);
    rightPanelRef.current = CLOSED_RIGHT_PANEL;
    setRightPanel(CLOSED_RIGHT_PANEL);
    panelInputFocusedRef.current = false;
    setPanelInputFocused(false);
    setChatMentionOpen(false);
    setChatContextPopoverOpen(false);
    setPreviewTargetNodeIds((prev) => (prev.size === 0 ? prev : new Set()));
    setChatJumpRequest(null);
    clearChatAutoFocus();
    setOffscreenChangePill(null);
    if (offscreenPillTimerRef.current !== null) {
      clearTimeout(offscreenPillTimerRef.current);
      offscreenPillTimerRef.current = null;
    }
    if (expandCollapseTimerRef.current !== null) {
      window.clearTimeout(expandCollapseTimerRef.current);
      expandCollapseTimerRef.current = null;
    }
    expandStateMachineRef.current.collapse();
    expandedNodeIdRef.current = null;
    setExpandedNodeId(null);
    collapsedCardSizesRef.current.clear();
    setLossyConversionNodeId(null);
    setDockMenuOpen(false);
    selectedNodeIdRef.current = null;
    setSelectedNodeId(null);
    cancelActiveEdgeLink();
    clearTouchConnectMode();
    clearLongPressActionTarget();
    clearHoveredEdgeOverlay();
    hideUndoToast();
    highlightedGroupMemberIdsRef.current = null;
    for (const el of cardElementsRef.current.values()) {
      el.classList.remove("is-group-highlighted", "is-group-dimmed");
    }
    activeSelectionRef.current = null;
    setActiveSelection(null);
    wsPhysicsRef.current.setSelectionActive(false, performance.now());
    wsPhysicsRef.current.setFrozenNodes(new Set(), performance.now());
    setDraggingCardId(null);
    readingCardIdRef.current = null;
    activeWorkspaceIdRef.current = null;
    setActiveWorkspaceId(null);
    const emptyVisible = new Set<string>();
    sessionCreatedNodeIdsRef.current.clear();
    visibleNodeIdsRef.current = emptyVisible;
    setVisibleNodeIds(emptyVisible);
    overPullCtrlRef.current.reset();
    if (overPullRef.current) {
      overPullRef.current.style.opacity = "0";
    }
    lastOverPullOpacityRef.current = 0;
    diveCtrlRef.current.applyReturnCameraCap(atlasCamRef.current, null);
    const nowPinned = leftSidebarOpenRef.current && leftSidebarPinnedRef.current;
    if (atlasLeftPinnedOffsetActiveRef.current !== nowPinned) {
      atlasCamRef.current.x += nowPinned ? LEFT_SIDEBAR_PIN_SHIFT_PX : -LEFT_SIDEBAR_PIN_SHIFT_PX;
      atlasLeftPinnedOffsetActiveRef.current = nowPinned;
    }
    if (atlasWorldRef.current) {
      const cam = atlasCamRef.current;
      atlasWorldRef.current.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
    }
    portalRef.current.snapToAtlas();
    setUiMode("atlas");
    if (!clearingLocalDataRef.current) {
      viewportMemoryRef.current.recordLocation("atlas", null);
    }
  }, [
    cancelActiveEdgeLink,
    cancelAllTouches,
    cancelAtlasPendingClick,
    cleanupOrPromoteTransientNode,
    clearChatAutoFocus,
    clearHoveredEdgeOverlay,
    clearLongPressActionTarget,
    clearTouchConnectMode,
    flushActiveNodeEditor,
    hideUndoToast,
  ]);

  const applyHydratedStateSafely = useCallback(
    (
      hydrated: Awaited<ReturnType<typeof loadSpatialStateFromStorage>>,
      mode: "initial" | "reload",
    ) => {
      const protectedIds = new Set<string>();
      for (const id of focusedCardIdsRef.current) {
        protectedIds.add(id);
      }
      if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
        const activeIsEditable =
          document.activeElement.tagName === "INPUT" ||
          document.activeElement.tagName === "TEXTAREA" ||
          document.activeElement.tagName === "SELECT" ||
          document.activeElement.isContentEditable;
        if (activeIsEditable) {
          const activeCardEl = document.activeElement.closest<HTMLElement>("[data-node-id]");
          const activeCardId = activeCardEl?.dataset.nodeId;
          if (activeCardId) {
            protectedIds.add(activeCardId);
          }
          const activePanelEl = document.activeElement.closest<HTMLElement>("[data-panel-node-id]");
          const activePanelNodeId = activePanelEl?.dataset.panelNodeId;
          if (activePanelNodeId) {
            protectedIds.add(activePanelNodeId);
          }
        }
      }
      if (canvasEditingNodeIdRef.current) {
        protectedIds.add(canvasEditingNodeIdRef.current);
      }
      const panelState = rightPanelRef.current;
      if (
        panelState.open &&
        panelState.mode === "card" &&
        panelState.nodeId !== null &&
        (panelState.detailEditing !== "none" ||
          panelState.activeTab === "points" ||
          panelInputFocusedRef.current)
      ) {
        protectedIds.add(panelState.nodeId);
      }
      if (editingAtlasSummaryIdRef.current) {
        protectedIds.add(editingAtlasSummaryIdRef.current);
      }
      if (draggingCardIdRef.current) {
        protectedIds.add(draggingCardIdRef.current);
      }
      if (cardDragRef.current?.moved && cardDragRef.current.nodeId) {
        protectedIds.add(cardDragRef.current.nodeId);
      }
      if (atlasDragRef.current?.moved && atlasDragRef.current.workspaceId) {
        protectedIds.add(atlasDragRef.current.workspaceId);
      }
      if (touchCardDragRef.current?.cardId) {
        protectedIds.add(touchCardDragRef.current.cardId);
      }
      const activeTransientId = transientNewNodeIdRef.current;
      if (activeTransientId) {
        protectedIds.add(activeTransientId);
      }
      const brainstormProtected = brainstormControllerRef.current?.getProtectedSyncIds();
      if (brainstormProtected) {
        for (const id of brainstormProtected) {
          protectedIds.add(id);
        }
      }

      const coordinator = streamCoordinatorLookupRef.current?.current ?? null;
      const isNodeProtected = (nodeId: string, prevNode?: CanvasNode): boolean => {
        if (protectedIds.has(nodeId)) {
          return true;
        }
        if (coordinator && coordinator.getNodeStatus(nodeId) !== null) {
          return true;
        }
        if (streamEngineRef.current.isStreaming(nodeId)) {
          return true;
        }
        if (
          prevNode &&
          isNoteLikeKind(prevNode.kind) &&
          (prevNode.aiMeta?.status === "streaming" || prevNode.aiMeta?.status === "queued")
        ) {
          return true;
        }
        return false;
      };

      // Pre-compute merged snapshot for imperative refs while keeping React state updaters 100% pure.
      const mergeContent = (
        prev: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }>,
      ): Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }> => {
        if (mode === "initial" && protectedIds.size === 0) {
          return hydrated.workspaceContent;
        }
        const merged: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }> = {};
        for (const [wsId, incomingBundle] of Object.entries(hydrated.workspaceContent)) {
          const prevBundle = prev[wsId];
          if (!prevBundle) {
            merged[wsId] = incomingBundle;
            continue;
          }
          const prevById = new Map<string, CanvasNode>();
          for (const prevNode of prevBundle.nodes) {
            prevById.set(prevNode.id, prevNode);
          }
          const nextNodes: CanvasNode[] = [];
          const emittedNodeIds = new Set<string>();
          for (const incomingNode of incomingBundle.nodes) {
            const prevNode = prevById.get(incomingNode.id);
            if (prevNode && isNodeProtected(incomingNode.id, prevNode)) {
              nextNodes.push(prevNode);
              emittedNodeIds.add(prevNode.id);
              continue;
            }
            // P1-4: Do not resurrect a node soft-deleted in-memory mid-stream by Brainstorm.
            if (brainstormProtected?.has(incomingNode.id) && !prevNode) {
              continue;
            }
            nextNodes.push(incomingNode);
            emittedNodeIds.add(incomingNode.id);
          }
          // P1-5 & P1-4: Preserve active in-memory transient card AND in-flight Brainstorm created nodes!
          for (const prevNode of prevBundle.nodes) {
            if (emittedNodeIds.has(prevNode.id)) {
              continue;
            }
            if (prevNode.id === activeTransientId || brainstormProtected?.has(prevNode.id)) {
              nextNodes.push(prevNode);
              emittedNodeIds.add(prevNode.id);
            }
          }

          // P1-4: Protect in-flight Brainstorm streaming created/updated/deleted edges during hydration!
          let nextEdges = incomingBundle.edges;
          if (brainstormProtected && brainstormProtected.size > 0) {
            const prevEdgeById = new Map<string, CanvasEdge>();
            for (const prevEdge of prevBundle.edges) {
              prevEdgeById.set(prevEdge.id, prevEdge);
            }
            const mergedEdges: CanvasEdge[] = [];
            const emittedEdgeIds = new Set<string>();
            for (const incomingEdge of incomingBundle.edges) {
              const prevEdge = prevEdgeById.get(incomingEdge.id);
              if (brainstormProtected.has(incomingEdge.id)) {
                if (prevEdge) {
                  mergedEdges.push(prevEdge);
                  emittedEdgeIds.add(prevEdge.id);
                }
                continue;
              }
              mergedEdges.push(incomingEdge);
              emittedEdgeIds.add(incomingEdge.id);
            }
            for (const prevEdge of prevBundle.edges) {
              if (!emittedEdgeIds.has(prevEdge.id) && brainstormProtected.has(prevEdge.id)) {
                mergedEdges.push(prevEdge);
                emittedEdgeIds.add(prevEdge.id);
              }
            }
            nextEdges = mergedEdges;
          }

          merged[wsId] = {
            nodes: nextNodes,
            edges: nextEdges,
          };
        }
        return merged;
      };

      const mergeThinking = (prevThinking: Record<string, string>): Record<string, string> => {
        const nextThinking: Record<string, string> = { ...hydrated.thinkingByNodeId };
        const prevContent = workspaceContentRef.current;
        for (const [nodeId, liveThinking] of Object.entries(prevThinking)) {
          let prevNode: CanvasNode | undefined;
          for (const bundle of Object.values(prevContent)) {
            const found = bundle.nodes.find((n) => n.id === nodeId);
            if (found) {
              prevNode = found;
              break;
            }
          }
          if (isNodeProtected(nodeId, prevNode)) {
            nextThinking[nodeId] = liveThinking;
          }
        }
        return nextThinking;
      };

      const mergedSnapshot = mergeContent(workspaceContentRef.current);
      const mergedThinkingSnapshot = mergeThinking(thinkingByNodeIdRef.current);
      const mergedWorkspaces =
        mode === "initial" && protectedIds.size === 0
          ? hydrated.workspaces
          : mergeEntitiesPreservingBusy({
              current: workspacesRef.current,
              incoming: hydrated.workspaces,
              busyIds: protectedIds,
            }).merged;

      setWorkspaces(mergedWorkspaces);
      setWorkspaceLinks(hydrated.workspaceLinks);
      setWorkspaceContent(mergeContent);
      setThinkingByNodeId(mergeThinking);

      workspacesRef.current = mergedWorkspaces;
      workspaceLinksRef.current = hydrated.workspaceLinks;
      workspaceContentRef.current = mergedSnapshot;
      thinkingByNodeIdRef.current = mergedThinkingSnapshot;

      const activeWorkspaceIdsList = mergedWorkspaces
        .filter((w) => w.deletedAt === null)
        .map((w) => w.id);
      const currentWsId = activeWorkspaceIdRef.current;
      const pendingCloudHydration = isPendingCloudHydrationRef.current;
      if (currentWsId && !mergedSnapshot[currentWsId]) {
        if (pendingCloudHydration) {
          pendingColdStartViewportReconcileRef.current = true;
          return;
        }
        const wasRestoredFromMemory =
          initialWorkspaceId === null &&
          !viewportMemoryRef.current.isInitialRestoreHandled() &&
          viewportMemoryRef.current.initialMemory?.mode === "workspace" &&
          viewportMemoryRef.current.initialMemory.activeWorkspaceId === currentWsId;
        returnToAtlasImmediately();
        viewportMemoryRef.current.pruneWorkspaces(activeWorkspaceIdsList);
        viewportMemoryRef.current.markInitialRestoreHandled();
        pendingColdStartViewportReconcileRef.current = false;
        if (wasRestoredFromMemory) {
          showCanvasBannerRef.current?.("上次打开的画布已不存在", false, 3000);
        }
        return;
      }

      if (currentWsId && mergedSnapshot[currentWsId]) {
        const activeNodes = mergedSnapshot[currentWsId].nodes;
        const activeEdges = mergedSnapshot[currentWsId].edges;
        if (
          selectedNodeIdRef.current &&
          !activeNodes.some((n) => n.id === selectedNodeIdRef.current)
        ) {
          selectedNodeIdRef.current = null;
          setSelectedNodeId(null);
        }
        if (
          expandedNodeIdRef.current !== null &&
          !activeNodes.some((n) => n.id === expandedNodeIdRef.current && n.deletedAt === null)
        ) {
          if (expandCollapseTimerRef.current !== null) {
            window.clearTimeout(expandCollapseTimerRef.current);
            expandCollapseTimerRef.current = null;
          }
          expandStateMachineRef.current.collapse();
          expandedNodeIdRef.current = null;
          setExpandedNodeId(null);
        }
        if (
          rightPanelRef.current.open &&
          rightPanelRef.current.mode === "card" &&
          rightPanelRef.current.nodeId !== null &&
          !activeNodes.some((n) => n.id === rightPanelRef.current.nodeId)
        ) {
          closeRightPanelRef.current?.();
          window.getSelection()?.removeAllRanges();
          clearActiveSelectionRef.current?.(performance.now());
        } else if (
          rightPanelRef.current.open &&
          rightPanelRef.current.mode === "chat" &&
          rightPanelRef.current.nodeId !== null &&
          !activeNodes.some((n) => n.id === rightPanelRef.current.nodeId)
        ) {
          const nextPanel: RightPanelState = { ...rightPanelRef.current, nodeId: null };
          rightPanelRef.current = nextPanel;
          setRightPanel(nextPanel);
        } else if (
          activeSelectionRef.current !== null &&
          !activeNodes.some((n) => n.id === activeSelectionRef.current?.sourceNodeId)
        ) {
          window.getSelection()?.removeAllRanges();
          clearActiveSelectionRef.current?.(performance.now());
        }
        // Keep active workspace Brainstorm chat_messages synchronized with local & remote Sync Pull updates
        void reloadWorkspaceChatMessagesRef.current?.(currentWsId);
        if (
          edgeLinkRef.current?.board === "workspace" &&
          !activeNodes.some((n) => n.id === edgeLinkRef.current?.sourceCardId)
        ) {
          cancelActiveEdgeLink();
        }
        const persistedCollapsed = loadCollapsedBranchesForWorkspace(currentWsId);
        const hydratedHiddenSet =
          persistedCollapsed.length > 0
            ? computeSubtreeCollapseState(activeNodes, activeEdges, new Set(persistedCollapsed))
                .hiddenNodeIds
            : hiddenNodeIdsRef.current;
        const { width, height } = viewportSizeRef.current;
        const needsInitialRestore =
          mode === "initial" || !viewportMemoryRef.current.isInitialRestoreHandled();
        if (needsInitialRestore) {
          const nowPinned = leftSidebarOpenRef.current && leftSidebarPinnedRef.current;
          const hasRestoredCam = viewportMemoryRef.current.hasRestoredWorkspaceCamera(currentWsId);
          if (hasRestoredCam) {
            const restoredSnap =
              viewportMemoryRef.current.initialMemory?.workspaceCameras[currentWsId];
            if (restoredSnap) {
              const restoredCam = viewportSnapshotToCameraState(restoredSnap);
              const wasPinned = restoredSnap.leftSidebarPinned ?? false;
              const pinDeltaX =
                nowPinned === wasPinned
                  ? 0
                  : nowPinned
                    ? LEFT_SIDEBAR_PIN_SHIFT_PX
                    : -LEFT_SIDEBAR_PIN_SHIFT_PX;
              wsCamRef.current = { ...restoredCam, x: restoredCam.x + pinDeltaX, vx: 0, vy: 0 };
              wsLeftPinnedOffsetActiveRef.current = nowPinned;
            }
            // Out-of-bounds viewport safety guard: if workspace is non-empty but EVERY visible node
            // falls completely outside the resized viewport, smoothly fit all back into view.
            const visibleActiveNodes = activeNodes.filter(
              (n) => n.deletedAt === null && !hydratedHiddenSet.has(n.id),
            );
            if (visibleActiveNodes.length > 0 && width > 0 && height > 0) {
              const cam = wsCamRef.current;
              const fontScaleFactor =
                FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
              let anyVisibleInViewport = false;
              for (const n of visibleActiveNodes) {
                const sz = estimateNodeSize(n, {
                  expanded: false,
                  fontScaleFactor,
                  isRoot: n.isRoot,
                });
                const tl = worldToScreen(cam, n.x, n.y);
                const br = worldToScreen(cam, n.x + sz.width, n.y + sz.height);
                if (br.x >= 0 && tl.x <= width && br.y >= 0 && tl.y <= height) {
                  anyVisibleInViewport = true;
                  break;
                }
              }
              if (!anyVisibleInViewport) {
                const fit = computeBalancedTreeCamera({
                  nodes: visibleActiveNodes,
                  hiddenNodeIds: hydratedHiddenSet,
                  viewportWidth: width,
                  viewportHeight: height,
                  leftSidebarWidth: nowPinned ? LEFT_SIDEBAR_RESERVED_PX : 0,
                  rightPanelWidth:
                    rightPanelRef.current.open && !isMobileViewportRef.current && width >= 768
                      ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
                        RIGHT_PANEL_EDGE_GAP_PX
                      : 0,
                  topInset: 52,
                  bottomInset: 44,
                  fontScaleFactor,
                });
                if (reducedMotionRef.current) {
                  cameraFlyRef.current = null;
                  wsCamRef.current = { x: fit.tx, y: fit.ty, zoom: fit.zoom, vx: 0, vy: 0 };
                } else {
                  cameraFlyRef.current = {
                    board: "workspace",
                    tx: fit.tx,
                    ty: fit.ty,
                    tz: fit.zoom,
                  };
                }
              }
            }
            if (worldRef.current) {
              const cam = wsCamRef.current;
              worldRef.current.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
            }
          } else if (mode === "initial") {
            wsCamRef.current = computeInitialWorkspaceCamera(
              currentWsId,
              mergedSnapshot,
              width,
              height,
              nowPinned ? LEFT_SIDEBAR_RESERVED_PX : 0,
            );
            wsLeftPinnedOffsetActiveRef.current = nowPinned;
          }
          if (pendingCloudHydration) {
            pendingColdStartViewportReconcileRef.current = true;
          } else {
            viewportMemoryRef.current.pruneWorkspaces(activeWorkspaceIdsList);
            pendingColdStartViewportReconcileRef.current = false;
          }
          if (!viewportMemoryRef.current.isInitialRestoreHandled()) {
            viewportMemoryRef.current.markInitialRestoreHandled();
          }
        }
        const nextVisible = computeVisibleNodeIds(
          activeNodes.filter((n) => !hydratedHiddenSet.has(n.id)),
          cardHeightsRef.current,
          wsCamRef.current,
          width,
          height,
        );
        visibleNodeIdsRef.current = nextVisible;
        setVisibleNodeIds(nextVisible);
      } else if (mode === "initial" || !viewportMemoryRef.current.isInitialRestoreHandled()) {
        if (pendingCloudHydration) {
          pendingColdStartViewportReconcileRef.current = true;
        } else {
          viewportMemoryRef.current.pruneWorkspaces(activeWorkspaceIdsList);
          pendingColdStartViewportReconcileRef.current = false;
        }
        if (!viewportMemoryRef.current.isInitialRestoreHandled()) {
          viewportMemoryRef.current.markInitialRestoreHandled();
        }
      }
    },
    [cancelActiveEdgeLink, initialWorkspaceId, returnToAtlasImmediately],
  );

  const reloadStateFromStorage = useCallback(async () => {
    const MAX_RELOAD_ATTEMPTS = 5;
    const seq = ++reloadSeqRef.current;

    for (let attempt = 0; attempt < MAX_RELOAD_ATTEMPTS; attempt += 1) {
      await persistQueueRef.current;
      if (!isMountedRef.current || seq !== reloadSeqRef.current) {
        return;
      }

      const mutationSeqBeforeRead = localMutationSeqRef.current;
      const persistQueueBeforeRead = persistQueueRef.current;
      const hydrated = await loadSpatialStateFromStorage(storage);
      if (!isMountedRef.current || seq !== reloadSeqRef.current) {
        return;
      }

      // If any local mutation, stream terminal state, or queued persist happened during the
      // async storage read window, loop to drain persistQueueRef and re-read a fresh snapshot.
      if (
        localMutationSeqRef.current !== mutationSeqBeforeRead ||
        persistQueueRef.current !== persistQueueBeforeRead
      ) {
        continue;
      }

      if (hydrated.isEmpty) {
        if (
          !isPendingCloudHydrationRef.current &&
          !viewportMemoryRef.current.isInitialRestoreHandled()
        ) {
          viewportMemoryRef.current.markInitialRestoreHandled();
        }
        return;
      }
      applyHydratedStateSafely(hydrated, "reload");
      return;
    }
  }, [applyHydratedStateSafely, storage]);

  const clearThinkingForNode = useCallback((nodeId: string) => {
    if (nodeId in thinkingByNodeIdRef.current) {
      const next = { ...thinkingByNodeIdRef.current };
      delete next[nodeId];
      thinkingByNodeIdRef.current = next;
    }
    setThinkingByNodeId((prev) => {
      if (!(nodeId in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[nodeId];
      return next;
    });
  }, []);

  const handleStreamCoordinatorEvent = useCallback(
    (event: StreamCoordinatorEvent) => {
      const targetNodeId = event.type === "terminal" ? event.result.nodeId : event.nodeId;
      const eventRequestId = event.type === "terminal" ? event.result.requestId : event.requestId;
      const eventStreamMode =
        event.type === "terminal" ? event.result.streamMode : event.streamMode;

      if (supersededStreamNodeIdsRef.current.has(targetNodeId)) {
        return;
      }
      const expectedRequestId = activeRequestIdByNodeIdRef.current.get(targetNodeId);
      if (expectedRequestId !== undefined && expectedRequestId !== eventRequestId) {
        return;
      }
      if (expectedRequestId === undefined && (event.type === "queued" || event.type === "start")) {
        activeRequestIdByNodeIdRef.current.set(targetNodeId, eventRequestId);
      }
      if (event.type === "terminal") {
        if (expectedRequestId === eventRequestId || expectedRequestId === undefined) {
          activeRequestIdByNodeIdRef.current.delete(targetNodeId);
        }
        if (event.result.superseded) {
          return;
        }
      }

      const isNoteLikeStreamEvent = eventStreamMode === "ai_branch" || eventStreamMode === "note";

      if (event.type === "thinking") {
        if (isNoteLikeStreamEvent) {
          setThinkingByNodeId((prev) => ({ ...prev, [event.nodeId]: event.thinking }));
        }
        return;
      }

      if (event.type === "queued" || event.type === "start") {
        if (isNoteLikeStreamEvent) {
          clearThinkingForNode(event.nodeId);
        }
      } else if (event.type === "terminal") {
        localMutationSeqRef.current += 1;
        const res = event.result;
        if (isNoteLikeStreamEvent) {
          if (res.thinking.length > 0) {
            setThinkingByNodeId((prev) => ({ ...prev, [res.nodeId]: res.thinking }));
          } else {
            clearThinkingForNode(res.nodeId);
          }
        }

        // Flush deferred branch edges into local_outbox ONLY once the real stream finishes
        // cleanly (`completed` or clean `aborted` without persistence `errorCode`), preventing
        // dangling edges in D1 while streaming, on error, or when node persistence itself failed.
        if (
          isNoteLikeStreamEvent &&
          (res.status === "completed" || (res.status === "aborted" && !res.errorCode))
        ) {
          const deferredEdges = pendingDeferredBranchEdgesRef.current.get(res.nodeId) ?? [];
          pendingDeferredBranchEdgesRef.current.delete(res.nodeId);
          void enqueuePersist(async () => {
            const flushedEdgeIds = new Set<string>();
            let enqueuedCount = 0;
            const targetNodeRecord = await storage.getEntity("nodes", res.nodeId);
            const isTargetNodeLive = Boolean(
              targetNodeRecord && targetNodeRecord.deleted_at === null,
            );

            for (const edge of deferredEdges) {
              const latestEdge = await storage.getEntity("edges", edge.id);
              if (latestEdge && latestEdge.deleted_at === null) {
                await storage.putEntity("edges", latestEdge, { skipOutbox: false });
                flushedEdgeIds.add(latestEdge.id);
                enqueuedCount += 1;
              } else if (latestEdge === null && isTargetNodeLive) {
                await storage.putEntity("edges", canvasEdgeToSyncInput(edge), {
                  skipOutbox: false,
                });
                flushedEdgeIds.add(edge.id);
                enqueuedCount += 1;
              }
            }

            // Recover any persisted `seq === 0` deferred branch edges targeting this node even
            // across a failed stream -> page reload (which clears in-memory refs) -> retry cycle.
            if (isTargetNodeLive && targetNodeRecord) {
              const workspaceEdges = await storage.listEntities("edges", {
                workspaceId: targetNodeRecord.workspace_id,
              });
              for (const edge of workspaceEdges) {
                if (
                  edge.deleted_at === null &&
                  edge.target_node_id === res.nodeId &&
                  edge.kind === "branch" &&
                  edge.seq === 0 &&
                  !flushedEdgeIds.has(edge.id)
                ) {
                  await storage.putEntity("edges", edge, { skipOutbox: false });
                  flushedEdgeIds.add(edge.id);
                  enqueuedCount += 1;
                }
              }
            }

            const invalidatedChildIds =
              pendingInvalidatedAnchorChildrenRef.current.get(res.nodeId) ?? [];
            pendingInvalidatedAnchorChildrenRef.current.delete(res.nodeId);
            for (const childId of invalidatedChildIds) {
              const latestChild = await storage.getEntity("nodes", childId);
              if (latestChild && latestChild.deleted_at === null) {
                await storage.putEntity("nodes", latestChild, { skipOutbox: false });
                enqueuedCount += 1;
              }
            }

            if (enqueuedCount > 0) {
              await notifyLocalMutationRef.current();
            }
          });
        }
      }

      const clock = formatCurrentClock();
      if (event.type === "terminal") {
        const res = event.result;
        if (eventStreamMode === "table") {
          markTableNodeStreaming(res.nodeId, false);
          const hasError = res.status === "error" || Boolean(res.errorMessage);
          const hasValidTable =
            Boolean(res.table) &&
            isTableData(res.table) &&
            isValidTableJson(JSON.stringify(res.table));
          if (hasError) {
            const isTableTarget = Object.values(workspaceContentRef.current).some((b) =>
              b.nodes.some((n) => n.id === res.nodeId && n.kind === "table"),
            );
            if (isTableTarget) {
              setTableAiErrorByNodeId((prev) => ({
                ...prev,
                [res.nodeId]: res.errorMessage ?? "AI 输出未能解析为有效表格，已保留原表格内容",
              }));
            }
          } else if (hasValidTable) {
            setTableAiErrorByNodeId((prev) => {
              if (!(res.nodeId in prev)) return prev;
              const next = { ...prev };
              delete next[res.nodeId];
              return next;
            });
          }
        }
      }
      setWorkspaceContent((prev) => {
        let changed = false;
        const next: typeof prev = { ...prev };
        for (const [wsId, bundle] of Object.entries(prev)) {
          let wsChanged = false;
          const nextNodes = bundle.nodes.map((node) => {
            const targetId = event.type === "terminal" ? event.result.nodeId : event.nodeId;
            if (node.id !== targetId) return node;
            if (eventStreamMode === "table") {
              if (node.kind !== "table") return node;
              if (
                event.type === "delta" &&
                event.table &&
                isTableData(event.table) &&
                isValidTableJson(JSON.stringify(event.table))
              ) {
                wsChanged = true;
                return {
                  ...node,
                  table: event.table,
                  content: serializeTableToMarkdown(event.table),
                  summary: summarizeTableData(event.table),
                  updatedAt: Date.now(),
                };
              }
              if (event.type === "terminal") {
                const res = event.result;
                if (
                  res.table &&
                  isTableData(res.table) &&
                  isValidTableJson(JSON.stringify(res.table))
                ) {
                  wsChanged = true;
                  return {
                    ...node,
                    table: res.table,
                    content: serializeTableToMarkdown(res.table),
                    summary: summarizeTableData(res.table),
                    updatedAt: res.completedAt ?? Date.now(),
                  };
                }
                // Parse failure or aborted before valid rows -> preserve original table completely untouched!
                return node;
              }
              return node;
            }
            if (!isNoteLikeKind(node.kind)) return node;
            wsChanged = true;
            const baseAiMeta: AiNodeMeta = node.aiMeta ?? {
              providerId: "",
              model: "",
              status: "queued",
              timestampLabel: "排队中",
            };

            if (event.type === "queued") {
              const preserveManual = baseAiMeta.keyPointsSource === "manual";
              return {
                ...node,
                content: "",
                aiMeta: {
                  ...baseAiMeta,
                  status: "queued" as const,
                  timestampLabel: "排队中",
                  error: undefined,
                  editedByUser: undefined,
                  ...(preserveManual ? {} : { keyPoints: undefined, keyPointsSource: undefined }),
                  usage: undefined,
                },
              };
            }
            if (event.type === "start") {
              return {
                ...node,
                aiMeta: {
                  ...baseAiMeta,
                  model: event.model,
                  status: "streaming" as const,
                  timestampLabel: "生成中",
                  error: undefined,
                },
              };
            }
            if (event.type === "delta") {
              const preserveManual = baseAiMeta.keyPointsSource === "manual";
              return {
                ...node,
                content: event.content,
                updatedAt: Date.now(),
                aiMeta: {
                  ...baseAiMeta,
                  status: "streaming" as const,
                  ...(!preserveManual && event.keyPoints !== undefined
                    ? {
                        keyPoints: [...event.keyPoints],
                        ...(event.keyPointsSource !== undefined
                          ? { keyPointsSource: event.keyPointsSource }
                          : {}),
                      }
                    : {}),
                },
              };
            }
            if (event.type === "usage") {
              return {
                ...node,
                aiMeta: {
                  ...baseAiMeta,
                  usage: {
                    ...(baseAiMeta.usage ?? {}),
                    ...(event.inputTokens !== undefined ? { inputTokens: event.inputTokens } : {}),
                    ...(event.outputTokens !== undefined
                      ? { outputTokens: event.outputTokens }
                      : {}),
                    ...(event.cacheReadInputTokens !== undefined
                      ? { cacheReadInputTokens: event.cacheReadInputTokens }
                      : {}),
                    ...(event.cacheCreationInputTokens !== undefined
                      ? { cacheCreationInputTokens: event.cacheCreationInputTokens }
                      : {}),
                  },
                },
              };
            }
            if (event.type === "terminal") {
              const res = event.result;
              const terminalClock = res.timestampLabel || clock;
              const terminalTimestamp = res.completedAt ?? Date.now();
              const preserveManual = baseAiMeta.keyPointsSource === "manual";
              return {
                ...node,
                content: res.content,
                summary: deriveSummary(res.content || node.prompt || node.title),
                updatedAt: terminalTimestamp,
                aiMeta: {
                  ...baseAiMeta,
                  status: res.status,
                  timestampLabel:
                    res.status === "completed" || res.status === "aborted" ? terminalClock : "出错",
                  ...(res.errorMessage !== undefined
                    ? { error: res.errorMessage }
                    : { error: undefined }),
                  ...(res.status === "completed" ? { completedAt: terminalTimestamp } : {}),
                  ...(!preserveManual && res.keyPoints !== undefined
                    ? {
                        keyPoints: [...res.keyPoints],
                        ...(res.keyPointsSource !== undefined
                          ? { keyPointsSource: res.keyPointsSource }
                          : {}),
                      }
                    : {}),
                  ...(res.usage !== undefined ? { usage: { ...res.usage } } : {}),
                },
              };
            }
            return node;
          });
          if (wsChanged) {
            changed = true;
            next[wsId] = { ...bundle, nodes: nextNodes };
          }
        }
        return changed ? next : prev;
      });
    },
    [clearThinkingForNode, enqueuePersist, markTableNodeStreaming, storage],
  );

  const getUserBusyEntityIds = useCallback((): ReadonlySet<string> => {
    const busy = new Set<string>();
    if (canvasEditingNodeIdRef.current) {
      busy.add(canvasEditingNodeIdRef.current);
    }
    const panel = rightPanelRef.current;
    if (
      panel.open &&
      panel.mode === "card" &&
      panel.nodeId !== null &&
      (panel.detailEditing !== "none" || panel.activeTab === "points")
    ) {
      busy.add(panel.nodeId);
    }
    if (editingAtlasSummaryIdRef.current) {
      busy.add(editingAtlasSummaryIdRef.current);
    }
    if (draggingCardIdRef.current) {
      busy.add(draggingCardIdRef.current);
    }
    if (cardDragRef.current?.moved && cardDragRef.current.nodeId) {
      busy.add(cardDragRef.current.nodeId);
    }
    if (atlasDragRef.current?.moved && atlasDragRef.current.workspaceId) {
      busy.add(atlasDragRef.current.workspaceId);
    }
    if (touchCardDragRef.current?.cardId) {
      busy.add(touchCardDragRef.current.cardId);
    }
    if (transientNewNodeIdRef.current) {
      busy.add(transientNewNodeIdRef.current);
    }
    return busy;
  }, []);

  const getActiveBusyEntityIds = useCallback((): ReadonlySet<string> => {
    const busy = new Set<string>(getUserBusyEntityIds());
    const brainstormProtected = brainstormControllerRef.current?.getProtectedSyncIds();
    if (brainstormProtected) {
      for (const id of brainstormProtected) {
        busy.add(id);
      }
    }
    return busy;
  }, [getUserBusyEntityIds]);

  const handleSyncedSettingsApplied = useCallback((settings: SyncedUserSettings) => {
    setLocalPrefs((prev) => {
      if (
        prev.theme === settings.theme &&
        prev.enablePromptCache === settings.enablePromptCache &&
        prev.defaultNewWorkspaceCardKind === settings.defaultNewWorkspaceCardKind &&
        prev.motionPreference === settings.motionPreference &&
        prev.atlasFloatEnabled === settings.atlasFloatEnabled &&
        prev.fontScale === settings.fontScale
      ) {
        return prev;
      }
      return {
        theme: settings.theme,
        enablePromptCache: settings.enablePromptCache,
        defaultNewWorkspaceCardKind: settings.defaultNewWorkspaceCardKind,
        motionPreference: settings.motionPreference,
        atlasFloatEnabled: settings.atlasFloatEnabled,
        fontScale: settings.fontScale,
      };
    });
  }, []);

  const handleBeforeClearLocalData = useCallback(async () => {
    // P1-5 & P0-3: Immediately block editor/brainstorm write-backs and abort+discard all active Brainstorm turns BEFORE clearing storage!
    clearingLocalDataRef.current = true;
    cameraFlyRef.current = null;
    await brainstormControllerRef.current?.abortAllAndClear();
    pinnedNodeIdsRef.current.clear();
    pendingBrainstormGrowthOriginsRef.current.clear();
    pendingBrainstormMovesRef.current.clear();
    workspacesRef.current = [];
    workspaceLinksRef.current = [];
    workspaceContentRef.current = {};
    thinkingByNodeIdRef.current = {};
    rightPanelRef.current = CLOSED_RIGHT_PANEL;
    setRightPanel(CLOSED_RIGHT_PANEL);
    panelInputFocusedRef.current = false;
    setPanelInputFocused(false);
    savedWorkspacePanelStateRef.current.clear();
    persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
    newlyCreatedWorkspaceIdsRef.current.clear();
    chatReloadSeqRef.current += 1;
    setChatMessagesByWorkspace({});
    setLiveBrainstormByWorkspace({});
    setFailedBrainstormByMessageId({});
    setChatDraftByWorkspace({});
    setChatReferencedIdsByWorkspace({});
    setChatPinnedFocusByWorkspace({});
    setChatSelectedModelByWorkspace({});
    chatThreadCutoffsByWorkspaceRef.current = {};
    setChatThreadCutoffsByWorkspace({});
    persistChatThreadCutoffs({});
    setActiveChatThreadIdxByWorkspace({});
    setBrainstormSessionActiveByWs({});
    setBrainstormNodeIdRemapByWs({});
    setChatMentionOpen(false);
    setChatContextPopoverOpen(false);
    setPreviewTargetNodeIds(new Set());
    setChatJumpRequest(null);
    clearChatAutoFocus();
    setChipTriggeredUserMsgIds(new Set());
    clearStoredChipTriggeredMsgIds();
    turnIdByChatMessageIdRef.current.clear();
    activeTurnUserMetaRef.current.clear();
    activeTurnIdByWsRef.current.clear();
    activeTurnAssistantMsgIdByWsRef.current.clear();
    pendingNewChatCutoffByWsRef.current.clear();
    retryingFailedMessageIdByWsRef.current.clear();
    chatScrollTopRef.current.clear();
    for (const t of growingNodeTimersRef.current.values()) clearTimeout(t);
    growingNodeTimersRef.current.clear();
    setGrowingNodeIds(new Set());
    for (const t of updatedFlashTimersRef.current.values()) clearTimeout(t);
    updatedFlashTimersRef.current.clear();
    setUpdatedFlashNodeIds(new Set());
    if (spatialZoneHoldTimerRef.current !== null) {
      clearTimeout(spatialZoneHoldTimerRef.current);
      spatialZoneHoldTimerRef.current = null;
    }
    if (spatialZoneFadeTimerRef.current !== null) {
      clearTimeout(spatialZoneFadeTimerRef.current);
      spatialZoneFadeTimerRef.current = null;
    }
    if (spatialGlideTimerRef.current !== null) {
      clearTimeout(spatialGlideTimerRef.current);
      spatialGlideTimerRef.current = null;
    }
    setSpatialZoneHighlights([]);
    setSpatialGlidingNodeIds(new Set());
    setPendingClarificationByWs({});
    setResolvedClarificationsByWs({});
    setExploreProgressByWs({});
    setCompletedExploreProgressByMessageId({});
    setSteeringChipsByWs({});
    setAttachedSourcesByWs({});
    setAgentMode("fast");
    agentModeRef.current = "fast";
    setOffscreenChangePill(null);
    if (offscreenPillTimerRef.current !== null) {
      clearTimeout(offscreenPillTimerRef.current);
      offscreenPillTimerRef.current = null;
    }
    if (expandCollapseTimerRef.current !== null) {
      window.clearTimeout(expandCollapseTimerRef.current);
      expandCollapseTimerRef.current = null;
    }
    expandStateMachineRef.current.collapse();
    expandedNodeIdRef.current = null;
    setExpandedNodeId(null);
    collapsedCardSizesRef.current.clear();
    setPanelSessionResetSeq((seq) => seq + 1);
    previousAiVersionByNodeIdRef.current = {};
    setPreviousAiVersionByNodeId({});
    clearUndoStack();
    cancelAtlasPendingClick();
    cancelAllTouches();
    finishCardDragRef.current?.(false);
    cancelActiveEdgeLink();
    clearTouchConnectMode();
    clearLongPressActionTarget();
    clearHoveredEdgeOverlay();
    activeSelectionRef.current = null;
    setActiveSelection(null);
    wsPhysicsRef.current.setSelectionActive(false, performance.now());
    highlightedGroupMemberIdsRef.current = null;
    for (const el of cardElementsRef.current.values()) {
      el.classList.remove("is-group-highlighted", "is-group-dimmed");
    }
    activeNodeEditorFlushRef.current = null;
    transientNewNodeIdRef.current = null;
    canvasEditingNodeIdRef.current = null;
    setCanvasEditingNodeId(null);
    setLossyConversionNodeId(null);
    selectedNodeIdRef.current = null;
    setSelectedNodeId(null);
    editingAtlasSummaryIdRef.current = null;
    setEditingAtlasSummaryId(null);
    atlasSummaryDraftRef.current = "";
    setAtlasSummaryDraft("");
    draftWorkspaceRef.current = null;
    setDraftWorkspace(null);
    streamEngineRef.current.clear();
    streamingTableNodeIdsRef.current.clear();
    setStreamingTableNodeIds(new Set());
    demoPreviewStreamNodeIdsRef.current.clear();
    pendingDeferredBranchEdgesRef.current.clear();
    pendingInvalidatedAnchorChildrenRef.current.clear();
    activeRequestIdByNodeIdRef.current.clear();
    supersededStreamNodeIdsRef.current.clear();
    reloadSeqRef.current += 1;
    localMutationSeqRef.current += 1;
    await persistQueueRef.current;
  }, [
    cancelActiveEdgeLink,
    cancelAllTouches,
    cancelAtlasPendingClick,
    clearChatAutoFocus,
    clearHoveredEdgeOverlay,
    clearLongPressActionTarget,
    clearTouchConnectMode,
    clearUndoStack,
  ]);

  const clearSpatialGlideNow = useCallback(() => {
    if (spatialGlideTimerRef.current !== null) {
      clearTimeout(spatialGlideTimerRef.current);
      spatialGlideTimerRef.current = null;
    }
    pendingBrainstormMovesRef.current.clear();
    setSpatialGlidingNodeIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  const clearSpatialZoneHighlightsNow = useCallback(() => {
    if (spatialZoneHoldTimerRef.current !== null) {
      clearTimeout(spatialZoneHoldTimerRef.current);
      spatialZoneHoldTimerRef.current = null;
    }
    if (spatialZoneFadeTimerRef.current !== null) {
      clearTimeout(spatialZoneFadeTimerRef.current);
      spatialZoneFadeTimerRef.current = null;
    }
    setSpatialZoneHighlights((prev) => (prev.length === 0 ? prev : []));
  }, []);

  const dismissSpatialZoneHighlightsEarly = useCallback(() => {
    const current = spatialZoneHighlightsRef.current;
    if (current.length === 0 || current.every((item) => item.fading)) {
      return;
    }
    if (spatialZoneHoldTimerRef.current !== null) {
      clearTimeout(spatialZoneHoldTimerRef.current);
      spatialZoneHoldTimerRef.current = null;
    }
    if (spatialZoneFadeTimerRef.current !== null) {
      clearTimeout(spatialZoneFadeTimerRef.current);
    }
    spatialZoneFadeTimerRef.current = setTimeout(
      () => {
        spatialZoneFadeTimerRef.current = null;
        setSpatialZoneHighlights((prev) => (prev.length === 0 ? prev : []));
      },
      reducedMotionRef.current ? 100 : 220,
    );
    setSpatialZoneHighlights((prev) =>
      prev.length === 0 || prev.every((item) => item.fading)
        ? prev
        : prev.map((item) => ({ ...item, fading: true })),
    );
  }, []);

  const handleSessionBoundaryReset = useCallback(() => {
    pendingColdStartViewportReconcileRef.current = false;
    viewportMemoryRef.current.clearAll();
    clearSubtreeCollapseAllRef.current?.();
    savedCamerasRef.current.clear();
    savedCameraPinnedRef.current.clear();
    const ctrl = brainstormControllerRef.current;
    if (ctrl) {
      for (const ws of workspacesRef.current) {
        ctrl.cancelExploreClarification(ws.id);
      }
    }
    clearSpatialZoneHighlightsNow();
    clearSpatialGlideNow();
    activeTurnAssistantMsgIdByWsRef.current.clear();
    setPendingClarificationByWs({});
    setResolvedClarificationsByWs({});
    setExploreProgressByWs({});
    setSteeringChipsByWs({});
    setAttachedSourcesByWs({});
    const nowPinned = leftSidebarOpenRef.current && leftSidebarPinnedRef.current;
    const atlasCam = atlasCamRef.current;
    lastTrackedAtlasCamRef.current = {
      x: atlasCam.x,
      y: atlasCam.y,
      zoom: atlasCam.zoom,
      pinned: nowPinned,
    };
    const curWsId = activeWorkspaceIdRef.current;
    if (curWsId) {
      const wsCam = wsCamRef.current;
      lastTrackedWsCamRef.current = {
        wsId: curWsId,
        x: wsCam.x,
        y: wsCam.y,
        zoom: wsCam.zoom,
        pinned: nowPinned,
      };
    } else {
      lastTrackedWsCamRef.current = null;
    }
  }, [clearSpatialGlideNow, clearSpatialZoneHighlightsNow]);

  const handleLocalDataCleared = useCallback(() => {
    // P0-3: Explicitly reset all React UI & canvas state after logout-with-clear,
    // bypassing the `hydrated.isEmpty` early-return guard in `reloadStateFromStorage`.
    settingsTabRef.current = null;
    setSettingsTab(null);
    setAuthGateDialogOpen(false);
    setLocalTrialDismissed(false);
    setLegacyUsernameBannerVisible(false);
    setCanvasBanner(null);
    setDockMenuOpen(false);
    setTableAiErrorByNodeId({});
    setActiveTableCellByNodeId({});
    setLocalPrefs(DEFAULT_LOCAL_PREFERENCES);
    if (openCardMenuIdsRef.current.size > 0) {
      openCardMenuIdsRef.current.clear();
      setCardMenuCloseSeq((s) => s + 1);
    }
    seededStreamWorkspacesRef.current.clear();
    brainstormControllerRef.current?.stopAll();
    pinnedNodeIdsRef.current.clear();
    pendingBrainstormGrowthOriginsRef.current.clear();
    pendingBrainstormMovesRef.current.clear();
    workspacesRef.current = [];
    workspaceLinksRef.current = [];
    workspaceContentRef.current = {};
    thinkingByNodeIdRef.current = {};
    setWorkspaces([]);
    setWorkspaceLinks([]);
    setWorkspaceContent({});
    setThinkingByNodeId({});
    setPanelSessionResetSeq((seq) => seq + 1);
    cameraFlyRef.current = null;
    const { width, height } = viewportSizeRef.current;
    const isMobile = isMobileViewportRef.current || width < 768;
    const resetAtlasZoom = isMobile ? MOBILE_ATLAS_INITIAL_ZOOM : 1;
    atlasCamRef.current = createCamera(width / 2, height / 2, resetAtlasZoom);
    atlasLeftPinnedOffsetActiveRef.current = false;
    wsCamRef.current = createCamera(width / 2, height / 2, DEFAULT_WS_ZOOM_MIN);
    wsLeftPinnedOffsetActiveRef.current = false;
    returnToAtlasImmediately();
    handleSessionBoundaryReset();
    clearingLocalDataRef.current = false;
  }, [handleSessionBoundaryReset, returnToAtlasImmediately]);

  const cloudRuntime = useCloudAndModelRuntime({
    storage,
    fetchImpl,
    syncConfig,
    onNavigate,
    onRemoteDataApplied: reloadStateFromStorage,
    onFlushPendingPersistence: flushPendingPersistence,
    onBeforeClearLocalData: handleBeforeClearLocalData,
    onLocalDataCleared: handleLocalDataCleared,
    onSessionBoundaryReset: handleSessionBoundaryReset,
    onSyncedSettingsApplied: handleSyncedSettingsApplied,
    getBusyIds: getActiveBusyEntityIds,
    getEnablePromptCache: () => enablePromptCacheRef.current,
    onStreamEvent: handleStreamCoordinatorEvent,
  });
  streamCoordinatorLookupRef.current = cloudRuntime.streamCoordinatorRef;
  cloudRuntimeControlsRef.current = {
    markEntityBusy: cloudRuntime.markEntityBusy,
    releaseEntityBusy: cloudRuntime.releaseEntityBusy,
    flushDeferredHydration: cloudRuntime.flushDeferredHydration,
    updateSyncedSettings: cloudRuntime.updateSyncedSettings,
    getProxyUrl: cloudRuntime.getProxyUrl,
    getAuthToken: cloudRuntime.getAuthToken,
    resolveProfileSecret: cloudRuntime.resolveProfileSecret,
    getResearchSettings: () => cloudRuntime.researchSettings,
    getResearchClientContext: cloudRuntime.getResearchClientContext,
    refreshResearchKeyCache: cloudRuntime.refreshResearchKeyCache,
  };

  // Sync defaultAgentMode from synced/local research settings
  useEffect(() => {
    const prefMode = cloudRuntime.researchSettings.defaultAgentMode;
    if (prefMode === "fast" || prefMode === "explore") {
      setAgentMode((prev) => (prev === prefMode ? prev : prefMode));
      agentModeRef.current = prefMode;
    }
  }, [cloudRuntime.researchSettings.defaultAgentMode]);

  const activeProfileRef = useRef(cloudRuntime.activeProfile);
  activeProfileRef.current = cloudRuntime.activeProfile;
  const notifyLocalMutationRef = useRef(cloudRuntime.notifyLocalMutation);
  notifyLocalMutationRef.current = cloudRuntime.notifyLocalMutation;

  // Hydrate persisted Local-First state on mount; seed demo dataset ONLY if storage is empty.
  useEffect(() => {
    let cancelled = false;
    const seqBeforeHydration = localMutationSeqRef.current;
    void enqueuePersist(async () => {
      const hydrated = await loadSpatialStateFromStorage(storage);
      if (cancelled) return;
      if (hydrated.isEmpty) {
        const seedResult = await seedDemoDatasetIntoStorage(storage, initialData);
        if (cancelled) return;
        if (seedResult.skippedExistingCount > 0) {
          isFreshDemoSessionRef.current = false;
          const postSeedHydrated = await loadSpatialStateFromStorage(storage);
          if (cancelled) return;
          if (localMutationSeqRef.current === seqBeforeHydration && !postSeedHydrated.isEmpty) {
            applyHydratedStateSafely(postSeedHydrated, "initial");
          } else if (localMutationSeqRef.current !== seqBeforeHydration) {
            void Promise.resolve().then(() => reloadStateFromStorage());
          }
        } else if (localMutationSeqRef.current === seqBeforeHydration) {
          isFreshDemoSessionRef.current = true;
          const activeWsIds = initialData.workspaces
            .filter((w) => w.deletedAt === null)
            .map((w) => w.id);
          const currentWsId = activeWorkspaceIdRef.current;
          if (isPendingCloudHydrationRef.current) {
            pendingColdStartViewportReconcileRef.current = true;
          } else if (currentWsId && !workspaceContentRef.current[currentWsId]) {
            const wasRestoredFromMemory =
              initialWorkspaceId === null &&
              viewportMemoryRef.current.initialMemory?.mode === "workspace" &&
              viewportMemoryRef.current.initialMemory.activeWorkspaceId === currentWsId;
            returnToAtlasImmediately();
            viewportMemoryRef.current.pruneWorkspaces(activeWsIds);
            viewportMemoryRef.current.markInitialRestoreHandled();
            if (wasRestoredFromMemory) {
              showCanvasBannerRef.current?.("上次打开的画布已不存在", false, 3000);
            }
          } else {
            viewportMemoryRef.current.pruneWorkspaces(activeWsIds);
            viewportMemoryRef.current.markInitialRestoreHandled();
          }
        }
        await cloudRuntime.refreshProfilesAndOutbox();
        return;
      }
      isFreshDemoSessionRef.current = false;
      const migratedCount = await migrateLegacyDemoSatellites(storage);
      if (cancelled) return;
      const effectiveHydrated =
        migratedCount > 0 ? await loadSpatialStateFromStorage(storage) : hydrated;
      if (cancelled) return;
      if (localMutationSeqRef.current === seqBeforeHydration) {
        applyHydratedStateSafely(effectiveHydrated, "initial");
      } else {
        // User already mutated state before initial hydration finished: defer a post-queue reload
        // so early local edits are never wiped by the pre-mutation storage snapshot.
        void Promise.resolve().then(() => reloadStateFromStorage());
      }
      await cloudRuntime.refreshProfilesAndOutbox();
    });
    return () => {
      cancelled = true;
    };
  }, [
    applyHydratedStateSafely,
    cloudRuntime.refreshProfilesAndOutbox,
    enqueuePersist,
    initialData,
    initialWorkspaceId,
    reloadStateFromStorage,
    returnToAtlasImmediately,
    storage,
  ]);

  const flushDeferredBranchEdgesInStorage = useCallback(
    async (nodeId: string, fallbackWorkspaceId?: string): Promise<number> => {
      const deferredEdges = pendingDeferredBranchEdgesRef.current.get(nodeId) ?? [];
      pendingDeferredBranchEdgesRef.current.delete(nodeId);
      const flushedEdgeIds = new Set<string>();
      let enqueuedCount = 0;

      const targetNodeRecord = await storage.getEntity("nodes", nodeId);
      const isTargetNodeLive = Boolean(targetNodeRecord && targetNodeRecord.deleted_at === null);

      for (const edge of deferredEdges) {
        const latestEdge = await storage.getEntity("edges", edge.id);
        if (latestEdge && latestEdge.deleted_at === null) {
          await storage.putEntity("edges", latestEdge, { skipOutbox: false });
          flushedEdgeIds.add(latestEdge.id);
          enqueuedCount += 1;
        } else if (latestEdge === null && isTargetNodeLive) {
          await storage.putEntity("edges", canvasEdgeToSyncInput(edge), { skipOutbox: false });
          flushedEdgeIds.add(edge.id);
          enqueuedCount += 1;
        }
      }

      // Recover any persisted `seq === 0` deferred branch edges targeting this node even
      // across a failed stream -> page reload (which clears in-memory refs) -> retry/convert cycle.
      const wsId = targetNodeRecord?.workspace_id ?? fallbackWorkspaceId;
      if (isTargetNodeLive && wsId) {
        const workspaceEdges = await storage.listEntities("edges", { workspaceId: wsId });
        for (const edge of workspaceEdges) {
          if (
            edge.deleted_at === null &&
            edge.target_node_id === nodeId &&
            edge.kind === "branch" &&
            edge.seq === 0 &&
            !flushedEdgeIds.has(edge.id)
          ) {
            await storage.putEntity("edges", edge, { skipOutbox: false });
            flushedEdgeIds.add(edge.id);
            enqueuedCount += 1;
          }
        }
      }

      return enqueuedCount;
    },
    [storage],
  );

  const isNodeActivelyStreaming = useCallback(
    (node: CanvasNode): boolean => {
      if (
        isNoteLikeKind(node.kind) &&
        (node.aiMeta?.status === "queued" || node.aiMeta?.status === "streaming")
      ) {
        return true;
      }
      if (node.kind === "table" && streamingTableNodeIdsRef.current.has(node.id)) {
        return true;
      }
      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      if (coordinator && coordinator.getNodeStatus(node.id) !== null) {
        return true;
      }
      return streamEngineRef.current.isStreaming(node.id);
    },
    [cloudRuntime.streamCoordinatorRef],
  );

  const persistNodeToStorage = useCallback(
    (node: CanvasNode, options?: { skipOutbox?: boolean }) => {
      const safeNode = ensureSafeTableNode(node);
      const thinking = thinkingByNodeIdRef.current[safeNode.id];
      return enqueuePersist(async () => {
        await storage.putEntity(
          "nodes",
          canvasNodeToSyncInput(
            safeNode,
            thinking && thinking.length > 0 ? { thinking } : undefined,
          ),
          options,
        );
        if (!options?.skipOutbox) {
          await notifyLocalMutationRef.current();
        }
      });
    },
    [enqueuePersist, storage],
  );

  const persistEdgeToStorage = useCallback(
    (edge: CanvasEdge) => {
      return enqueuePersist(async () => {
        await storage.putEntity("edges", canvasEdgeToSyncInput(edge));
        await notifyLocalMutationRef.current();
      });
    },
    [enqueuePersist, storage],
  );

  const persistWorkspaceToStorage = useCallback(
    (ws: Workspace) => {
      return enqueuePersist(async () => {
        await storage.putEntity("workspaces", workspaceToSyncInput(ws));
        await notifyLocalMutationRef.current();
      });
    },
    [enqueuePersist, storage],
  );

  const persistWorkspaceLinkToStorage = useCallback(
    (link: WorkspaceLink) => {
      return enqueuePersist(async () => {
        await storage.putEntity("workspace_links", workspaceLinkToSyncInput(link));
        await notifyLocalMutationRef.current();
      });
    },
    [enqueuePersist, storage],
  );

  // Atlas & Workspace pan / gesture refs
  const pointerFieldRef = useRef<PointerFieldState>({
    x: -10000,
    y: -10000,
    velocityPxPerSec: 0,
    inside: false,
  });
  const atlasPanRef = useRef<{
    startX: number;
    startY: number;
    camX: number;
    camY: number;
    history: PointerSample[];
  } | null>(null);

  // Workspace pointer interaction state
  const wsPanRef = useRef<{
    startX: number;
    startY: number;
    camX: number;
    camY: number;
    history: PointerSample[];
  } | null>(null);
  const safariGestureRef = useRef<{ scale: number; rotation: number } | null>(null);
  const spacePanHeldRef = useRef(false);
  const spacePanDraggedRef = useRef(false);
  const spacePanToggleEligibleRef = useRef(false);
  const wsPanOverrideActiveRef = useRef(false);
  const atlasPanOverrideActiveRef = useRef(false);
  const panOverrideSuppressClickUntilMsRef = useRef(-1);
  const selectionTimerRef = useRef<number | null>(null);

  // Compute screen-space RectBox arrays without any DOM layout reads (strictly cached sizes + continuous Atlas LOD)
  const getAtlasCardRects = useCallback((includeDrift = true): RectBox[] => {
    const cam = atlasCamRef.current;
    const visual = computeAtlasLodVisual(cam.zoom, fontScaleRef.current);
    const { minWidth } = computeAtlasDocWidthBounds(fontScaleRef.current);
    const rects: RectBox[] = [];
    for (const ws of workspacesRef.current) {
      const size = docCardSizesRef.current.get(ws.id);
      const baseW = size?.width ?? minWidth;
      const baseH = size?.height ?? estimateDocCardHeight(ws.summary);
      const glide = docCardGlideRef.current.get(ws.id);
      const drag = atlasDragRef.current;
      const touchDrag = touchCardDragRef.current;
      const isMouseDragging = drag?.moved && drag.workspaceId === ws.id;
      const isTouchDragging =
        touchDrag?.board === "atlas" && touchDrag.moved && touchDrag.cardId === ws.id;
      const wx = isMouseDragging
        ? drag.currentWorldX
        : isTouchDragging
          ? touchDrag.currentWorldX
          : glide
            ? glide.x
            : ws.x;
      const wy = isMouseDragging
        ? drag.currentWorldY
        : isTouchDragging
          ? touchDrag.currentWorldY
          : glide
            ? glide.y
            : ws.y;
      const driftY = includeDrift ? (docCardDriftYRef.current.get(ws.id) ?? 0) : 0;
      const morph = computeAtlasCardMorph({
        id: ws.id,
        title: ws.title,
        worldX: wx,
        worldY: wy + driftY,
        baseWidth: baseW,
        baseHeight: baseH,
        camera: cam,
        visual,
      });
      rects.push(morph.hitRect);
    }
    return rects;
  }, []);

  const getWorkspaceCardRects = useCallback((): RectBox[] => {
    const wsId = activeWorkspaceIdRef.current;
    const bundle = wsId ? workspaceContentRef.current[wsId] : undefined;
    if (!bundle) {
      return [];
    }
    const cam = wsCamRef.current;
    const z = sanitizeZoom(cam.zoom, 1);
    const u = wsLodStateRef.current === "far" ? 1 : 0;
    const fontScaleFactor = FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
    const rects: RectBox[] = [];
    const hiddenSet = hiddenNodeIdsRef.current;
    for (const node of bundle.nodes) {
      if (hiddenSet.has(node.id)) {
        continue;
      }
      const pNode = wsPhysicsRef.current.getNode(node.id);
      const touchDrag = touchCardDragRef.current;
      const isTouchDragging =
        touchDrag?.board === "workspace" && touchDrag.moved && touchDrag.cardId === node.id;
      const followLivePhysics =
        pNode !== undefined &&
        (pNode.avoiding || cardDragRef.current?.nodeId === node.id || isTouchDragging);
      const offsetX = pNode && !followLivePhysics ? pNode.px - pNode.baseX : 0;
      const offsetY = pNode && !followLivePhysics ? pNode.py - pNode.baseY : 0;
      const worldX =
        (followLivePhysics ? pNode.px : isTouchDragging ? touchDrag.currentWorldX : node.x) +
        offsetX * u;
      const worldY =
        (followLivePhysics ? pNode.py : isTouchDragging ? touchDrag.currentWorldY : node.y) +
        offsetY * u;
      const screen = worldToScreen(cam, worldX, worldY);
      // Strictly read collapsed pure-title capsule rects (0px shift when expanded; zero per-frame reflow)
      const cachedCollapsed = collapsedCardSizesRef.current.get(node.id);
      const tierMeta = nodeTreeMetaByIdRef.current.get(node.id);
      const isRootTier = tierMeta ? tierMeta.tier === "root" : node.isRoot;
      const collapsed =
        cachedCollapsed && cachedCollapsed.width > 0 && cachedCollapsed.height > 0
          ? cachedCollapsed
          : estimateNodeSize(node, { expanded: false, fontScaleFactor, isRoot: isRootTier });
      const w = collapsed.width * z;
      const h = collapsed.height * z;
      const baseRadius = isRootTier ? 10 : 8;
      rects.push({
        id: node.id,
        x: screen.x,
        y: screen.y,
        w,
        h,
        r: baseRadius * z,
      });
    }
    return rects;
  }, []);

  const isBoardPairConnected = useCallback(
    (board: "atlas" | "workspace", aId: string, bId: string): boolean => {
      if (board === "atlas") {
        return workspaceLinksRef.current.some(
          (l) =>
            l.deletedAt === null &&
            ((l.sourceWorkspaceId === aId && l.targetWorkspaceId === bId) ||
              (l.sourceWorkspaceId === bId && l.targetWorkspaceId === aId)),
        );
      }
      const wsId = activeWorkspaceIdRef.current;
      const bundle = wsId ? workspaceContentRef.current[wsId] : undefined;
      if (!bundle) return false;
      return bundle.edges.some(
        (e) =>
          e.deletedAt === null &&
          ((e.sourceNodeId === aId && e.targetNodeId === bId) ||
            (e.sourceNodeId === bId && e.targetNodeId === aId)),
      );
    },
    [],
  );

  const completeMagneticLink = useCallback(
    (board: "atlas" | "workspace", sourceId: string, targetId: string): boolean => {
      if (sourceId === targetId || isBoardPairConnected(board, sourceId, targetId)) {
        return false;
      }
      const nowPerf = performance.now();
      if (board === "atlas") {
        const sourceExists = workspacesRef.current.some(
          (w) => w.id === sourceId && w.deletedAt === null,
        );
        const targetExists = workspacesRef.current.some(
          (w) => w.id === targetId && w.deletedAt === null,
        );
        if (!sourceExists || !targetExists) {
          return false;
        }
        const newLink = createWorkspaceLink({
          id: generateStorageId("wlink"),
          sourceWorkspaceId: sourceId,
          targetWorkspaceId: targetId,
          weight: 1.0,
          weak: false,
        });
        bornEdgesRef.current.set(newLink.id, nowPerf);
        localMutationSeqRef.current += 1;
        setWorkspaceLinks((prev) => [...prev, newLink]);
        workspaceLinksRef.current = [...workspaceLinksRef.current, newLink];
        void persistWorkspaceLinkToStorage(newLink);
        return true;
      }

      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return false;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) return false;

      const sourceExists = bundle.nodes.some((n) => n.id === sourceId && n.deletedAt === null);
      const targetExists = bundle.nodes.some((n) => n.id === targetId && n.deletedAt === null);
      if (!sourceExists || !targetExists) {
        return false;
      }

      // P0-3: If either endpoint is an unpersisted transient blank card, promote & persist that
      // card FIRST (`skipOutbox: false`) BEFORE persisting the new edge so D1 never sees an orphan!
      let promotedTransientNode: CanvasNode | null = null;
      const transientId = transientNewNodeIdRef.current;
      if (transientId !== null && (transientId === sourceId || transientId === targetId)) {
        const foundTransient = bundle.nodes.find((n) => n.id === transientId) ?? null;
        transientNewNodeIdRef.current = null;
        promotedTransientNode = foundTransient;
      }

      // Designer spec §4.6 (P1-10): manual edge-connect in child workspaces ALWAYS creates
      // `cross_link` (never `branch`), preserving AI prompt ancestry direction & offline DAG safety.
      const newEdge = createCanvasEdge({
        id: generateStorageId("edge"),
        workspaceId: wsId,
        sourceNodeId: sourceId,
        targetNodeId: targetId,
        kind: "cross_link",
      });
      bornEdgesRef.current.set(newEdge.id, nowPerf);
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          edges: [...bundle.edges, newEdge],
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            edges: [...cur.edges, newEdge],
          },
        };
      });
      if (promotedTransientNode) {
        const nodeToPersist = promotedTransientNode;
        const thinking = thinkingByNodeIdRef.current[nodeToPersist.id];
        void enqueuePersist(async () => {
          const baseNow = Date.now();
          await storage.putEntity(
            "nodes",
            canvasNodeToSyncInput(
              nodeToPersist,
              thinking && thinking.length > 0 ? { thinking } : undefined,
            ),
            { skipOutbox: false, now: baseNow },
          );
          await storage.putEntity("edges", canvasEdgeToSyncInput(newEdge), {
            skipOutbox: false,
            now: baseNow + 1,
          });
          await notifyLocalMutationRef.current();
        });
      } else {
        void persistEdgeToStorage(newEdge);
      }
      return true;
    },
    [
      enqueuePersist,
      isBoardPairConnected,
      persistEdgeToStorage,
      persistWorkspaceLinkToStorage,
      storage,
    ],
  );

  const disconnectEdge = useCallback(
    (board: "atlas" | "workspace", edgeId: string, midPos?: readonly [number, number]) => {
      const nowPerf = performance.now();
      const routedList = board === "atlas" ? routedAtlasEdgesRef.current : routedWsEdgesRef.current;
      const routed = routedList.find((r) => r.id === edgeId);
      const pillPos = midPos ??
        routed?.mid ?? [pointerStateRef.current.x, pointerStateRef.current.y];
      if (routed) {
        fadingEdgesRef.current.push({ curve: routed.curve, startedAtMs: nowPerf });
      }
      clearHoveredEdgeOverlay();
      previousEdgeSidesRef.current.delete(edgeId);

      if (board === "atlas") {
        const existing = workspaceLinksRef.current.find((l) => l.id === edgeId);
        if (!existing) return;
        localMutationSeqRef.current += 1;
        setWorkspaceLinks((prev) => prev.filter((l) => l.id !== edgeId));
        workspaceLinksRef.current = workspaceLinksRef.current.filter((l) => l.id !== edgeId);
        void enqueuePersist(async () => {
          await storage.deleteEntity("workspace_links", edgeId);
          await notifyLocalMutationRef.current();
        });
        scheduleUndoAction({
          type: "edge",
          board: "atlas",
          workspaceId: null,
          sourceId: existing.sourceWorkspaceId,
          targetId: existing.targetWorkspaceId,
          label: existing.label,
          x: pillPos[0],
          y: pillPos[1],
          expiresAt: Date.now() + EDGE_CONNECT_METRICS.undoDurationMs,
        });
        return;
      }

      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.edges.find((e) => e.id === edgeId);
      if (!bundle || !existing) return;

      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          edges: bundle.edges.filter((e) => e.id !== edgeId),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            edges: cur.edges.filter((e) => e.id !== edgeId),
          },
        };
      });
      void enqueuePersist(async () => {
        await storage.deleteEntity("edges", edgeId);
        await notifyLocalMutationRef.current();
      });
      scheduleUndoAction({
        type: "edge",
        board: "workspace",
        workspaceId: wsId,
        edgeId,
        sourceId: existing.sourceNodeId,
        targetId: existing.targetNodeId,
        kind: existing.kind,
        label: existing.label,
        x: pillPos[0],
        y: pillPos[1],
        expiresAt: Date.now() + EDGE_CONNECT_METRICS.undoDurationMs,
      });
    },
    [clearHoveredEdgeOverlay, enqueuePersist, scheduleUndoAction, storage],
  );

  /**
   * Session-wide LIFO Tombstone-safe Undo (toast button or ⌘Z / Ctrl+Z) for deleted workspaces,
   * deleted cards, disconnected edges, kind conversions, and Atlas workspace edits:
   * ALWAYS allocates brand-new UUIDs via `generateStorageId(...)` and inserts fresh entities,
   * NEVER reusing/resurrecting any tombstoned workspace, node, edge, or workspace_link ID!
   */
  const handleUndoAction = useCallback(() => {
    hideUndoToast();

    while (undoStackRef.current.length > 0) {
      const top = undoStackRef.current[undoStackRef.current.length - 1];
      if (!top) return;

      // P1-6 & R3 P1-4: Never pop a brainstorm_turn entry while streaming OR before ctrl.undoTurn resolves!
      if (top.type === "brainstorm_turn") {
        const ctrl = brainstormControllerRef.current;
        if (ctrl?.isStreaming(top.workspaceId)) {
          return;
        }
        // If this brainstorm_turn entry is stale/no-longer-present in BrainstormController, discard and keep scanning!
        if (!ctrl?.hasUndoTurn(top.workspaceId, top.turnId)) {
          undoStackRef.current.pop();
          continue;
        }
        const targetWsId = top.workspaceId;
        const targetTurnId = top.turnId;
        void ctrl
          .undoTurn(targetWsId, targetTurnId)
          .then((outcome) => {
            if (!outcome) {
              return;
            }
            undoStackRef.current = undoStackRef.current.filter(
              (entry) => !(entry.type === "brainstorm_turn" && entry.turnId === targetTurnId),
            );
            if (outcome.noChangesApplied) {
              showCanvasBanner(
                "本轮涉及的节点均已被你修改，未执行撤回；可继续撤回更早的轮次",
                false,
                4000,
              );
            }
          })
          .catch(() => {
            // Keep undoStackRef entry intact if storage/persistence fails
          });
        return;
      }

      const pending = undoStackRef.current.pop();
      if (!pending) return;
      clearSpatialGlideNow();
      if (pending.type === "brainstorm_turn") {
        continue;
      }

      const nowMs = Date.now();
      const nowPerf = performance.now();

      if (pending.type === "workspace") {
        const oldWsId = pending.workspace.id;
        const newWsId = generateStorageId("ws");

        const nodeIdMap = new Map<string, string>();
        for (const oldNode of pending.nodes) {
          const idPrefix =
            oldNode.kind === "ai_branch"
              ? "branch"
              : oldNode.kind === "note"
                ? "note"
                : oldNode.kind === "table"
                  ? "tbl"
                  : "tl";
          nodeIdMap.set(oldNode.id, generateStorageId(idPrefix));
        }

        const remappedThinking: Record<string, string> = {};
        const restoredNodes: CanvasNode[] = pending.nodes.map((oldNode) => {
          const newNodeId = nodeIdMap.get(oldNode.id) ?? generateStorageId("node");
          const oldThinking = pending.thinkingByNodeId[oldNode.id];
          if (oldThinking && oldThinking.length > 0) {
            remappedThinking[newNodeId] = oldThinking;
          }
          const mappedParentId =
            oldNode.parentId !== null ? (nodeIdMap.get(oldNode.parentId) ?? null) : null;
          const mappedSourceSelection =
            oldNode.sourceSelection && nodeIdMap.has(oldNode.sourceSelection.sourceNodeId)
              ? {
                  ...oldNode.sourceSelection,
                  sourceNodeId:
                    nodeIdMap.get(oldNode.sourceSelection.sourceNodeId) ??
                    oldNode.sourceSelection.sourceNodeId,
                }
              : null;

          if (isNoteLikeKind(oldNode.kind) && oldNode.aiMeta) {
            const restoredAiMeta = sanitizeAiMetaForSnapshot(oldNode.aiMeta, nowMs);
            return ensureSafeTableNode({
              ...oldNode,
              id: newNodeId,
              workspaceId: newWsId,
              parentId: mappedParentId,
              sourceSelection: mappedSourceSelection,
              ...(restoredAiMeta !== undefined ? { aiMeta: restoredAiMeta } : {}),
              createdAt: nowMs,
              updatedAt: nowMs,
              deletedAt: null,
            } as CanvasNode);
          }

          return ensureSafeTableNode({
            ...oldNode,
            id: newNodeId,
            workspaceId: newWsId,
            parentId: mappedParentId,
            ...(oldNode.sourceSelection !== undefined
              ? { sourceSelection: mappedSourceSelection }
              : {}),
            createdAt: nowMs,
            updatedAt: nowMs,
            deletedAt: null,
          });
        });

        const restoredEdges: CanvasEdge[] = [];
        for (const oldEdge of pending.edges) {
          const nextSourceId = nodeIdMap.get(oldEdge.sourceNodeId);
          const nextTargetId = nodeIdMap.get(oldEdge.targetNodeId);
          if (!nextSourceId || !nextTargetId || nextSourceId === nextTargetId) {
            continue;
          }
          const alreadyLinked = restoredEdges.some(
            (e) =>
              (e.sourceNodeId === nextSourceId && e.targetNodeId === nextTargetId) ||
              (e.sourceNodeId === nextTargetId && e.targetNodeId === nextSourceId),
          );
          if (alreadyLinked) {
            continue;
          }
          const safeKind: "branch" | "cross_link" =
            oldEdge.kind === "cross_link" ||
            wouldCreateCycle(restoredEdges, nextSourceId, nextTargetId)
              ? "cross_link"
              : "branch";
          const newEdge = createCanvasEdge({
            id: generateStorageId("edge"),
            workspaceId: newWsId,
            sourceNodeId: nextSourceId,
            targetNodeId: nextTargetId,
            kind: safeKind,
            label: oldEdge.label,
            createdAt: nowMs,
            updatedAt: nowMs,
            deletedAt: null,
          });
          restoredEdges.push(newEdge);
          bornEdgesRef.current.set(newEdge.id, nowPerf);
        }

        const aliveWorkspaceIds = new Set(
          workspacesRef.current.filter((w) => w.deletedAt === null).map((w) => w.id),
        );
        const restoredLinks: WorkspaceLink[] = [];
        for (const oldLink of pending.incidentLinks) {
          const nextSourceWsId =
            oldLink.sourceWorkspaceId === oldWsId ? newWsId : oldLink.sourceWorkspaceId;
          const nextTargetWsId =
            oldLink.targetWorkspaceId === oldWsId ? newWsId : oldLink.targetWorkspaceId;
          if (nextSourceWsId === nextTargetWsId) {
            continue;
          }
          const otherWsId = nextSourceWsId === newWsId ? nextTargetWsId : nextSourceWsId;
          if (!aliveWorkspaceIds.has(otherWsId)) {
            continue;
          }
          const duplicateLink =
            workspaceLinksRef.current.some(
              (l) =>
                l.deletedAt === null &&
                ((l.sourceWorkspaceId === nextSourceWsId &&
                  l.targetWorkspaceId === nextTargetWsId) ||
                  (l.sourceWorkspaceId === nextTargetWsId &&
                    l.targetWorkspaceId === nextSourceWsId)),
            ) ||
            restoredLinks.some(
              (l) =>
                (l.sourceWorkspaceId === nextSourceWsId &&
                  l.targetWorkspaceId === nextTargetWsId) ||
                (l.sourceWorkspaceId === nextTargetWsId && l.targetWorkspaceId === nextSourceWsId),
            );
          if (duplicateLink) {
            continue;
          }
          const newLink = createWorkspaceLink({
            id: generateStorageId("wlink"),
            sourceWorkspaceId: nextSourceWsId,
            targetWorkspaceId: nextTargetWsId,
            label: oldLink.label,
            weight: oldLink.weight,
            weak: oldLink.weak,
            createdAt: nowMs,
            updatedAt: nowMs,
            deletedAt: null,
          });
          restoredLinks.push(newLink);
          bornEdgesRef.current.set(newLink.id, nowPerf);
        }

        const restoredWs = createWorkspace({
          ...pending.workspace,
          id: newWsId,
          cardCount: restoredNodes.length,
          createdAt: nowMs,
          updatedAt: nowMs,
          deletedAt: null,
        });

        undoStackRef.current = remapUndoStackIds(
          undoStackRef.current,
          new Map([[oldWsId, newWsId]]),
          nodeIdMap,
        );
        redoStackRef.current = remapUndoStackIds(
          redoStackRef.current,
          new Map([[oldWsId, newWsId]]),
          nodeIdMap,
        );

        localMutationSeqRef.current += 1;
        workspacesRef.current = [...workspacesRef.current, restoredWs];
        setWorkspaces((prev) => [...prev, restoredWs]);
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [newWsId]: { nodes: restoredNodes, edges: restoredEdges },
        };
        setWorkspaceContent((prev) => ({
          ...prev,
          [newWsId]: { nodes: restoredNodes, edges: restoredEdges },
        }));
        if (restoredLinks.length > 0) {
          workspaceLinksRef.current = [...workspaceLinksRef.current, ...restoredLinks];
          setWorkspaceLinks((prev) => [...prev, ...restoredLinks]);
        }
        if (Object.keys(remappedThinking).length > 0) {
          thinkingByNodeIdRef.current = {
            ...thinkingByNodeIdRef.current,
            ...remappedThinking,
          };
          setThinkingByNodeId((prev) => ({ ...prev, ...remappedThinking }));
        }
        if (portalRef.current.getMode() === "atlas") {
          triggerPulseWorkspaceRef.current?.(newWsId);
        }

        const savedChatMessagesReady = pending.chatMessagesReady;
        void enqueuePersist(async () => {
          const baseNow = Date.now();
          await storage.putEntity("workspaces", workspaceToSyncInput(restoredWs), { now: baseNow });
          for (const node of restoredNodes) {
            const nodeThinking = remappedThinking[node.id];
            await storage.putEntity(
              "nodes",
              canvasNodeToSyncInput(
                node,
                nodeThinking && nodeThinking.length > 0 ? { thinking: nodeThinking } : undefined,
              ),
              { now: baseNow + 1 },
            );
          }
          for (const edge of restoredEdges) {
            await storage.putEntity("edges", canvasEdgeToSyncInput(edge), { now: baseNow + 2 });
          }
          for (const link of restoredLinks) {
            await storage.putEntity("workspace_links", workspaceLinkToSyncInput(link), {
              now: baseNow + 3,
            });
          }
          // P1-7 & P1-11: Losslessly restore workspace chat_messages with fresh UUIDs, new workspaceId,
          // remapped referencedNodeIds AND remapped appliedSummaryJson nodeIds, then reload chat state!
          if (savedChatMessagesReady) {
            const savedChatMessages = await savedChatMessagesReady.catch(() => []);
            for (let i = 0; i < savedChatMessages.length; i += 1) {
              const oldMsg = savedChatMessages[i];
              if (!oldMsg) continue;
              const restoredMsg = createChatMessage({
                id: generateStorageId("msg"),
                workspaceId: newWsId,
                role: oldMsg.role,
                content: oldMsg.content,
                opsJson: oldMsg.opsJson,
                referencedNodeIds: oldMsg.referencedNodeIds.map((nid) => nodeIdMap.get(nid) ?? nid),
                appliedSummaryJson: remapAppliedSummaryJson(oldMsg.appliedSummaryJson, nodeIdMap),
                model: oldMsg.model,
                createdAt: oldMsg.createdAt,
                updatedAt: baseNow + 4 + i,
                deletedAt: null,
              });
              await storage.saveChatMessage(chatMessageToSyncInput(restoredMsg), {
                now: restoredMsg.updatedAt,
              });
            }
            if (savedChatMessages.length > 0) {
              void reloadWorkspaceChatMessagesRef.current?.(newWsId);
            }
          }
          await notifyLocalMutationRef.current();
        });
        return;
      }

      if (pending.type === "workspace_edit") {
        const targetWs = workspacesRef.current.find((w) => w.id === pending.workspaceId);
        if (!targetWs) continue;
        const restoredWs: Workspace = {
          ...targetWs,
          title: pending.previousTitle,
          summary: pending.previousSummary,
          updatedAt: nowMs,
        };
        localMutationSeqRef.current += 1;
        workspacesRef.current = workspacesRef.current.map((w) =>
          w.id === pending.workspaceId ? restoredWs : w,
        );
        setWorkspaces((prev) => prev.map((w) => (w.id === pending.workspaceId ? restoredWs : w)));
        void persistWorkspaceToStorage(restoredWs);
        return;
      }

      if (pending.type === "organize_layout") {
        const wsId = pending.workspaceId;
        const bundle = workspaceContentRef.current[wsId];
        if (!bundle) continue;
        const movedBack: CanvasNode[] = [];
        const nextNodes = bundle.nodes.map((node) => {
          const prevPos = pending.previousPositions[node.id];
          if (!prevPos) return node;
          if (!reducedMotionRef.current && wsId === activeWorkspaceIdRef.current) {
            pendingBrainstormMovesRef.current.set(node.id, {
              prevX: node.x,
              prevY: node.y,
              targetX: prevPos.x,
              targetY: prevPos.y,
            });
          }
          const restored: CanvasNode = {
            ...node,
            x: prevPos.x,
            y: prevPos.y,
            updatedAt: Math.max(nowMs, node.updatedAt + 1),
          };
          movedBack.push(restored);
          return restored;
        });
        if (movedBack.length === 0) continue;
        localMutationSeqRef.current += 1;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: { ...bundle, nodes: nextNodes },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return { ...prev, [wsId]: { ...cur, nodes: nextNodes } };
        });
        for (const node of movedBack) {
          void persistNodeToStorage(node);
        }
        return;
      }

      if (pending.type === "subtree_collapse") {
        const wsId = pending.workspaceId;
        const bundle = workspaceContentRef.current[wsId];
        if (!bundle) continue;
        if (
          wsId === activeWorkspaceIdRef.current &&
          subtreeCollapseRef.current.workspaceId === wsId
        ) {
          subtreeCollapseRef.current.setSubtreeCollapsed(pending.nodeId, pending.prevCollapsed, {
            skipChangeEvent: true,
          });
          hiddenNodeIdsRef.current = subtreeCollapseRef.current.collapseState.hiddenNodeIds;
          hiddenEdgeIdsRef.current = subtreeCollapseRef.current.collapseState.hiddenEdgeIds;
        } else {
          const persisted = new Set(loadCollapsedBranchesForWorkspace(wsId));
          if (pending.prevCollapsed) {
            persisted.add(pending.nodeId);
          } else {
            persisted.delete(pending.nodeId);
          }
          saveCollapsedBranchesForWorkspace(wsId, persisted);
        }

        const movedBack: CanvasNode[] = [];
        const nextNodes = bundle.nodes.map((node) => {
          const prevPos = pending.previousPositions[node.id];
          if (!prevPos) return node;
          if (!reducedMotionRef.current && wsId === activeWorkspaceIdRef.current) {
            pendingBrainstormMovesRef.current.set(node.id, {
              prevX: node.x,
              prevY: node.y,
              targetX: prevPos.x,
              targetY: prevPos.y,
            });
          }
          const restored: CanvasNode = {
            ...node,
            x: prevPos.x,
            y: prevPos.y,
            updatedAt: Math.max(nowMs, node.updatedAt + 1),
          };
          movedBack.push(restored);
          return restored;
        });

        if (movedBack.length > 0) {
          localMutationSeqRef.current += 1;
          workspaceContentRef.current = {
            ...workspaceContentRef.current,
            [wsId]: { ...bundle, nodes: nextNodes },
          };
          setWorkspaceContent((prev) => {
            const cur = prev[wsId];
            if (!cur) return prev;
            return { ...prev, [wsId]: { ...cur, nodes: nextNodes } };
          });
          for (const node of movedBack) {
            void persistNodeToStorage(node, { skipOutbox: true });
          }
        }
        const nextRedoStack = [...redoStackRef.current, pending];
        if (nextRedoStack.length > MAX_UNDO_STACK_DEPTH) {
          nextRedoStack.splice(0, nextRedoStack.length - MAX_UNDO_STACK_DEPTH);
        }
        redoStackRef.current = nextRedoStack;
        syncVisibleNodeIdsRef.current?.();
        return;
      }

      if (pending.type === "ai_enrich") {
        const wsId = pending.workspaceId;
        const bundle = workspaceContentRef.current[wsId];
        if (!bundle) continue;
        const existing = bundle.nodes.find((n) => n.id === pending.nodeId);
        if (!existing || !isNoteLikeKind(existing.kind)) continue;

        const nodeId = pending.nodeId;
        const coordinator = cloudRuntime.streamCoordinatorRef.current;
        const hadActiveCoordinatorStream =
          coordinator !== null && coordinator.getNodeStatus(nodeId) !== null;
        const hadActiveMockStream = streamEngineRef.current.isStreaming(nodeId);
        const wasStreamingOrQueued =
          hadActiveCoordinatorStream ||
          hadActiveMockStream ||
          existing.aiMeta?.status === "queued" ||
          existing.aiMeta?.status === "streaming";

        const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
        streamGenerationByNodeIdRef.current.set(nodeId, gen);
        activeRequestIdByNodeIdRef.current.delete(nodeId);
        demoPreviewStreamNodeIdsRef.current.delete(nodeId);
        streamEngineRef.current.abort(nodeId);
        if (coordinator && (hadActiveCoordinatorStream || wasStreamingOrQueued)) {
          supersededStreamNodeIdsRef.current.add(nodeId);
          coordinator.abort(nodeId, { skipOutbox: true });
        }

        if (pending.prevThinking && pending.prevThinking.length > 0) {
          thinkingByNodeIdRef.current = {
            ...thinkingByNodeIdRef.current,
            [nodeId]: pending.prevThinking,
          };
          setThinkingByNodeId((prev) => ({ ...prev, [nodeId]: pending.prevThinking ?? "" }));
        } else {
          clearThinkingForNode(nodeId);
        }

        clearPreviousAiVersion(nodeId);
        let restoredNode: CanvasNode;
        if (pending.prevAiMeta !== undefined) {
          const sanitizedMeta = sanitizeAiMetaForSnapshot(pending.prevAiMeta, nowMs);
          restoredNode = {
            ...existing,
            title: pending.prevTitle,
            content: pending.prevContent,
            prompt: pending.prevPrompt ?? existing.prompt,
            summary: deriveSummary(pending.prevContent || pending.prevTitle),
            ...(sanitizedMeta !== undefined ? { aiMeta: sanitizedMeta } : {}),
            updatedAt: nowMs,
          } as CanvasNode;
        } else {
          const base: NoteNode = {
            ...existing,
            kind: "note",
            title: pending.prevTitle,
            content: pending.prevContent,
            summary: deriveSummary(pending.prevContent || pending.prevTitle),
            updatedAt: nowMs,
          };
          delete base.aiMeta;
          if (pending.prevPrompt !== undefined) {
            base.prompt = pending.prevPrompt;
          } else {
            delete base.prompt;
          }
          restoredNode = base;
        }

        localMutationSeqRef.current += 1;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: {
            ...bundle,
            nodes: bundle.nodes.map((n) => (n.id === nodeId ? restoredNode : n)),
          },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return {
            ...prev,
            [wsId]: {
              ...cur,
              nodes: cur.nodes.map((n) => (n.id === nodeId ? restoredNode : n)),
            },
          };
        });
        const restoredThinking = pending.prevThinking;
        void enqueuePersist(async () => {
          if (coordinator) {
            await coordinator.abortAndWait(nodeId, { skipOutbox: true });
          }
          if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
            return;
          }
          supersededStreamNodeIdsRef.current.delete(nodeId);
          const latest = await storage.getEntity("nodes", nodeId);
          if (latest && latest.deleted_at !== null) {
            return;
          }
          await storage.putEntity(
            "nodes",
            canvasNodeToSyncInput(
              restoredNode,
              restoredThinking && restoredThinking.length > 0
                ? { thinking: restoredThinking }
                : undefined,
            ),
          );
          await notifyLocalMutationRef.current();
        });
        return;
      }

      if (pending.type === "convert") {
        const wsId = pending.workspaceId;
        const bundle = workspaceContentRef.current[wsId];
        if (!bundle) continue;
        const existing = bundle.nodes.find((n) => n.id === pending.nodeId);
        if (!existing) continue;

        // P1-4: Reuse full stream-abort + generation-increment + abortAndWait sequence so undoing a
        // conversion while a new AI branch or AI table stream is running cannot race with stale chunks.
        const nodeId = pending.nodeId;
        const coordinator = cloudRuntime.streamCoordinatorRef.current;
        const hadActiveCoordinatorStream =
          coordinator !== null && coordinator.getNodeStatus(nodeId) !== null;
        const hadActiveMockStream = streamEngineRef.current.isStreaming(nodeId);
        const wasStreamingOrQueued =
          hadActiveCoordinatorStream ||
          hadActiveMockStream ||
          streamingTableNodeIdsRef.current.has(nodeId) ||
          (isNoteLikeKind(existing.kind) &&
            (existing.aiMeta?.status === "queued" || existing.aiMeta?.status === "streaming"));

        const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
        streamGenerationByNodeIdRef.current.set(nodeId, gen);
        activeRequestIdByNodeIdRef.current.delete(nodeId);
        demoPreviewStreamNodeIdsRef.current.delete(nodeId);
        streamEngineRef.current.abort(nodeId);
        markTableNodeStreaming(nodeId, false);
        setTableAiErrorByNodeId((prev) => {
          if (!(nodeId in prev)) return prev;
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
        if (wasStreamingOrQueued) {
          clearThinkingForNode(nodeId);
        }
        if (coordinator && (hadActiveCoordinatorStream || wasStreamingOrQueued)) {
          supersededStreamNodeIdsRef.current.add(nodeId);
          coordinator.abort(nodeId, { skipOutbox: true });
        }

        clearPreviousAiVersion(nodeId);
        const restoredNode: CanvasNode = ensureSafeTableNode({
          ...pending.previousNode,
          ...(isNoteLikeKind(pending.previousNode.kind) && pending.previousNode.aiMeta
            ? { aiMeta: sanitizeAiMetaForSnapshot(pending.previousNode.aiMeta, nowMs) }
            : {}),
          x: existing.x,
          y: existing.y,
          isRoot: existing.isRoot,
          updatedAt: nowMs,
          deletedAt: null,
        } as CanvasNode);
        localMutationSeqRef.current += 1;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: {
            ...bundle,
            nodes: bundle.nodes.map((n) => (n.id === nodeId ? restoredNode : n)),
          },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return {
            ...prev,
            [wsId]: {
              ...cur,
              nodes: cur.nodes.map((n) => (n.id === nodeId ? restoredNode : n)),
            },
          };
        });
        setLossyConversionNodeId(null);
        if (transientNewNodeIdRef.current !== nodeId) {
          const thinking = thinkingByNodeIdRef.current[nodeId];
          void enqueuePersist(async () => {
            if (coordinator) {
              await coordinator.abortAndWait(nodeId, { skipOutbox: true });
            }
            if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
              return;
            }
            supersededStreamNodeIdsRef.current.delete(nodeId);
            const latest = await storage.getEntity("nodes", nodeId);
            if (latest && latest.deleted_at !== null) {
              return;
            }
            await storage.putEntity(
              "nodes",
              canvasNodeToSyncInput(
                restoredNode,
                thinking && thinking.length > 0 ? { thinking } : undefined,
              ),
            );
            await flushDeferredBranchEdgesInStorage(nodeId, wsId);
            await notifyLocalMutationRef.current();
          });
        }
        return;
      }

      if (pending.type === "card") {
        const wsId = pending.workspaceId;
        const bundle = workspaceContentRef.current[wsId];
        if (!bundle) continue;

        const idPrefix =
          pending.node.kind === "ai_branch"
            ? "branch"
            : pending.node.kind === "note"
              ? "note"
              : pending.node.kind === "table"
                ? "tbl"
                : "tl";
        const oldNodeId = pending.node.id;
        const newNodeId = generateStorageId(idPrefix);
        const existingNodeIds = new Set(bundle.nodes.map((n) => n.id));
        const parentStillExists =
          pending.node.parentId !== null && existingNodeIds.has(pending.node.parentId);

        // P1-3: Never resurrect an aborted/deleted streaming or queued AI card in a stuck active state.
        const restoredAiMeta =
          isNoteLikeKind(pending.node.kind) && pending.node.aiMeta
            ? (sanitizeAiMetaForSnapshot(pending.node.aiMeta, nowMs) ?? null)
            : null;

        const restoredNode: CanvasNode = ensureSafeTableNode(
          isNoteLikeKind(pending.node.kind) && restoredAiMeta !== null
            ? {
                ...pending.node,
                id: newNodeId,
                parentId: parentStillExists ? pending.node.parentId : null,
                sourceSelection:
                  pending.node.sourceSelection &&
                  existingNodeIds.has(pending.node.sourceSelection.sourceNodeId)
                    ? pending.node.sourceSelection
                    : null,
                aiMeta: restoredAiMeta,
                createdAt: nowMs,
                updatedAt: nowMs,
                deletedAt: null,
              }
            : {
                ...pending.node,
                id: newNodeId,
                parentId: parentStillExists ? pending.node.parentId : null,
                ...(pending.node.sourceSelection !== undefined
                  ? {
                      sourceSelection:
                        pending.node.sourceSelection &&
                        parentStillExists &&
                        existingNodeIds.has(pending.node.sourceSelection.sourceNodeId) &&
                        pending.node.sourceSelection.sourceNodeId === pending.node.parentId
                          ? pending.node.sourceSelection
                          : null,
                    }
                  : {}),
                createdAt: nowMs,
                updatedAt: nowMs,
                deletedAt: null,
              },
        );

        // P1-2: Remap surviving child cards' `parentId` and `sourceSelection.sourceNodeId` to `newNodeId`
        // (including child cards converted away from `ai_branch` that carry sidecar `sourceSelection`)
        // so quote jump-back, source highlight underlines, and D1 references stay 100% consistent.
        const remapChildNode = (node: CanvasNode): CanvasNode => {
          const matchesParent = node.parentId === oldNodeId;
          const matchesSourceSelection = node.sourceSelection?.sourceNodeId === oldNodeId;
          if (!matchesParent && !matchesSourceSelection) {
            return node;
          }
          const remappedSelection =
            matchesSourceSelection && node.sourceSelection
              ? {
                  ...node.sourceSelection,
                  sourceNodeId: newNodeId,
                }
              : undefined;
          return {
            ...node,
            ...(matchesParent ? { parentId: newNodeId } : {}),
            ...(remappedSelection !== undefined ? { sourceSelection: remappedSelection } : {}),
            updatedAt: nowMs,
          };
        };

        const remappedChildNodes: CanvasNode[] = [];
        const nextSurvivingNodes = bundle.nodes.map((node) => {
          const updated = remapChildNode(node);
          if (updated !== node) {
            remappedChildNodes.push(updated);
          }
          return updated;
        });

        const restoredEdges: CanvasEdge[] = [];
        const candidateEdges = [...bundle.edges];
        const restoredEdgeIdMap: Record<string, string> = {};
        for (const oldEdge of pending.incidentEdges) {
          const nextSourceId =
            oldEdge.sourceNodeId === oldNodeId ? newNodeId : oldEdge.sourceNodeId;
          const nextTargetId =
            oldEdge.targetNodeId === oldNodeId ? newNodeId : oldEdge.targetNodeId;
          if (nextSourceId === nextTargetId) {
            continue;
          }
          const otherEndpointId = nextSourceId === newNodeId ? nextTargetId : nextSourceId;
          if (!existingNodeIds.has(otherEndpointId)) {
            continue;
          }
          const alreadyLinked = candidateEdges.some(
            (e) =>
              e.deletedAt === null &&
              ((e.sourceNodeId === nextSourceId && e.targetNodeId === nextTargetId) ||
                (e.sourceNodeId === nextTargetId && e.targetNodeId === nextSourceId)),
          );
          if (alreadyLinked) {
            continue;
          }
          const safeKind: "branch" | "cross_link" =
            oldEdge.kind === "cross_link" ||
            wouldCreateCycle(candidateEdges, nextSourceId, nextTargetId)
              ? "cross_link"
              : "branch";
          const newEdge = createCanvasEdge({
            id: generateStorageId("edge"),
            workspaceId: wsId,
            sourceNodeId: nextSourceId,
            targetNodeId: nextTargetId,
            kind: safeKind,
            label: oldEdge.label,
            createdAt: nowMs,
            updatedAt: nowMs,
            deletedAt: null,
          });
          restoredEdges.push(newEdge);
          candidateEdges.push(newEdge);
          restoredEdgeIdMap[oldEdge.id] = newEdge.id;
          bornEdgesRef.current.set(newEdge.id, nowPerf);
        }

        localMutationSeqRef.current += 1;
        undoStackRef.current = remapUndoStackIds(
          undoStackRef.current,
          new Map(),
          new Map([[oldNodeId, newNodeId]]),
        );
        redoStackRef.current = remapUndoStackIds(
          redoStackRef.current,
          new Map(),
          new Map([[oldNodeId, newNodeId]]),
        );
        const wsPinned = pinnedNodeIdsRef.current.get(wsId);
        if (wsPinned?.has(oldNodeId)) {
          wsPinned.delete(oldNodeId);
          wsPinned.add(newNodeId);
        }
        if (pending.thinking && pending.thinking.length > 0) {
          thinkingByNodeIdRef.current = {
            ...thinkingByNodeIdRef.current,
            [newNodeId]: pending.thinking,
          };
          setThinkingByNodeId((prev) => ({ ...prev, [newNodeId]: pending.thinking ?? "" }));
        }
        const nextWsNodes = [...nextSurvivingNodes, restoredNode];
        const nextWsEdges = [...bundle.edges, ...restoredEdges];
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: {
            nodes: nextWsNodes,
            edges: nextWsEdges,
          },
        };
        // P1-6 & P1-11: Keep BrainstormController undo/redo stacks AND receipt node link remaps 100% consistent!
        brainstormControllerRef.current?.remapWorkspaceUndoRedoStacks(
          wsId,
          { [oldNodeId]: newNodeId },
          restoredEdgeIdMap,
          { workspaceId: wsId, nodes: nextWsNodes, edges: nextWsEdges },
        );
        setBrainstormNodeIdRemapByWs((prev) => {
          const nextMap = new Map<string, string>(prev[wsId] ?? []);
          nextMap.set(oldNodeId, newNodeId);
          return { ...prev, [wsId]: nextMap };
        });
        setChatPinnedFocusByWorkspace((prev) =>
          prev[wsId] === oldNodeId ? { ...prev, [wsId]: newNodeId } : prev,
        );
        sessionCreatedNodeIdsRef.current.add(restoredNode.id);
        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return {
            ...prev,
            [wsId]: {
              nodes: [...cur.nodes.map(remapChildNode), restoredNode],
              edges: [...cur.edges, ...restoredEdges],
            },
          };
        });
        setWorkspaces((prev) =>
          prev.map((ws) => (ws.id === wsId ? { ...ws, cardCount: ws.cardCount + 1 } : ws)),
        );
        if (activeWorkspaceIdRef.current === wsId) {
          selectedNodeIdRef.current = newNodeId;
          setSelectedNodeId(newNodeId);
        }

        const restoredThinking = pending.thinking;
        void enqueuePersist(async () => {
          await storage.putEntity(
            "nodes",
            canvasNodeToSyncInput(
              restoredNode,
              restoredThinking && restoredThinking.length > 0
                ? { thinking: restoredThinking }
                : undefined,
            ),
          );
          for (const remappedChild of remappedChildNodes) {
            const childThinking = thinkingByNodeIdRef.current[remappedChild.id];
            await storage.putEntity(
              "nodes",
              canvasNodeToSyncInput(
                remappedChild,
                childThinking && childThinking.length > 0 ? { thinking: childThinking } : undefined,
              ),
            );
          }
          for (const edge of restoredEdges) {
            await storage.putEntity("edges", canvasEdgeToSyncInput(edge));
          }
          await notifyLocalMutationRef.current();
        });
        return;
      }

      if (pending.board === "atlas") {
        const srcAlive = workspacesRef.current.some(
          (w) => w.id === pending.sourceId && w.deletedAt === null,
        );
        const dstAlive = workspacesRef.current.some(
          (w) => w.id === pending.targetId && w.deletedAt === null,
        );
        if (!srcAlive || !dstAlive) {
          continue;
        }
        if (isBoardPairConnected("atlas", pending.sourceId, pending.targetId)) {
          continue;
        }
        const restoredLink = createWorkspaceLink({
          id: generateStorageId("wlink"),
          sourceWorkspaceId: pending.sourceId,
          targetWorkspaceId: pending.targetId,
          label: pending.label,
          weight: 1.0,
          weak: false,
          createdAt: nowMs,
          updatedAt: nowMs,
          deletedAt: null,
        });
        bornEdgesRef.current.set(restoredLink.id, nowPerf);
        localMutationSeqRef.current += 1;
        setWorkspaceLinks((prev) => [...prev, restoredLink]);
        workspaceLinksRef.current = [...workspaceLinksRef.current, restoredLink];
        void persistWorkspaceLinkToStorage(restoredLink);
        return;
      }

      const wsId = pending.workspaceId;
      if (!wsId) continue;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) continue;
      if (
        !bundle.nodes.some((n) => n.id === pending.sourceId) ||
        !bundle.nodes.some((n) => n.id === pending.targetId)
      ) {
        continue;
      }
      if (
        bundle.edges.some(
          (e) =>
            e.deletedAt === null &&
            ((e.sourceNodeId === pending.sourceId && e.targetNodeId === pending.targetId) ||
              (e.sourceNodeId === pending.targetId && e.targetNodeId === pending.sourceId)),
        )
      ) {
        continue;
      }

      const safeKind: "branch" | "cross_link" =
        pending.kind === "cross_link" ||
        wouldCreateCycle(bundle.edges, pending.sourceId, pending.targetId)
          ? "cross_link"
          : "branch";

      const restoredEdge = createCanvasEdge({
        id: generateStorageId("edge"),
        workspaceId: wsId,
        sourceNodeId: pending.sourceId,
        targetNodeId: pending.targetId,
        kind: safeKind,
        label: pending.label,
        createdAt: nowMs,
        updatedAt: nowMs,
        deletedAt: null,
      });
      bornEdgesRef.current.set(restoredEdge.id, nowPerf);
      localMutationSeqRef.current += 1;
      const nextWsEdges = [...bundle.edges, restoredEdge];
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          edges: nextWsEdges,
        },
      };
      if (pending.edgeId) {
        brainstormControllerRef.current?.remapWorkspaceUndoRedoStacks(
          wsId,
          {},
          { [pending.edgeId]: restoredEdge.id },
          { workspaceId: wsId, nodes: bundle.nodes, edges: nextWsEdges },
        );
      }
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            edges: [...cur.edges, restoredEdge],
          },
        };
      });
      void persistEdgeToStorage(restoredEdge);
      return;
    }
  }, [
    clearPreviousAiVersion,
    clearSpatialGlideNow,
    clearThinkingForNode,
    cloudRuntime.streamCoordinatorRef,
    enqueuePersist,
    flushDeferredBranchEdgesInStorage,
    hideUndoToast,
    isBoardPairConnected,
    markTableNodeStreaming,
    persistEdgeToStorage,
    persistNodeToStorage,
    persistWorkspaceLinkToStorage,
    persistWorkspaceToStorage,
    showCanvasBanner,
    storage,
  ]);

  const handleRedoAction = useCallback((): boolean => {
    while (redoStackRef.current.length > 0) {
      const pending = redoStackRef.current.pop();
      if (!pending) return false;
      clearSpatialGlideNow();
      if (pending.type !== "subtree_collapse") {
        continue;
      }
      const wsId = pending.workspaceId;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) {
        continue;
      }
      const nowMs = Date.now();
      if (
        wsId === activeWorkspaceIdRef.current &&
        subtreeCollapseRef.current.workspaceId === wsId
      ) {
        subtreeCollapseRef.current.setSubtreeCollapsed(pending.nodeId, pending.nextCollapsed, {
          skipChangeEvent: true,
        });
        hiddenNodeIdsRef.current = subtreeCollapseRef.current.collapseState.hiddenNodeIds;
        hiddenEdgeIdsRef.current = subtreeCollapseRef.current.collapseState.hiddenEdgeIds;
      } else {
        const persisted = new Set(loadCollapsedBranchesForWorkspace(wsId));
        if (pending.nextCollapsed) {
          persisted.add(pending.nodeId);
        } else {
          persisted.delete(pending.nodeId);
        }
        saveCollapsedBranchesForWorkspace(wsId, persisted);
      }

      const movedForward: CanvasNode[] = [];
      const nextNodes = bundle.nodes.map((node) => {
        const nextPos = pending.nextPositions[node.id];
        if (!nextPos) return node;
        if (!reducedMotionRef.current && wsId === activeWorkspaceIdRef.current) {
          pendingBrainstormMovesRef.current.set(node.id, {
            prevX: node.x,
            prevY: node.y,
            targetX: nextPos.x,
            targetY: nextPos.y,
          });
        }
        const redone: CanvasNode = {
          ...node,
          x: nextPos.x,
          y: nextPos.y,
          updatedAt: Math.max(nowMs, node.updatedAt + 1),
        };
        movedForward.push(redone);
        return redone;
      });

      if (movedForward.length > 0) {
        localMutationSeqRef.current += 1;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: { ...bundle, nodes: nextNodes },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return { ...prev, [wsId]: { ...cur, nodes: nextNodes } };
        });
        for (const node of movedForward) {
          void persistNodeToStorage(node, { skipOutbox: true });
        }
      }

      const nextUndoStack = [...undoStackRef.current, pending];
      if (nextUndoStack.length > MAX_UNDO_STACK_DEPTH) {
        nextUndoStack.splice(0, nextUndoStack.length - MAX_UNDO_STACK_DEPTH);
      }
      undoStackRef.current = nextUndoStack;
      syncVisibleNodeIdsRef.current?.();
      return true;
    }
    return false;
  }, [clearSpatialGlideNow, persistNodeToStorage]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );

  const currentBundle = useMemo(() => {
    if (!activeWorkspaceId) {
      return { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[] };
    }
    return workspaceContent[activeWorkspaceId] ?? { nodes: [], edges: [] };
  }, [activeWorkspaceId, workspaceContent]);

  const nodeTreeMetaById = useMemo(
    () => computeNodeTreeMeta(currentBundle.nodes, currentBundle.edges),
    [currentBundle.edges, currentBundle.nodes],
  );
  nodeTreeMetaByIdRef.current = nodeTreeMetaById;

  const clearPendingExpandCollapseTimer = useCallback(() => {
    if (expandCollapseTimerRef.current !== null) {
      window.clearTimeout(expandCollapseTimerRef.current);
      expandCollapseTimerRef.current = null;
    }
    expandStateMachineRef.current.cancelPendingCollapse();
  }, []);

  const setExpandedNodeSync = useCallback((nodeId: string | null) => {
    expandedNodeIdRef.current = nodeId;
    setExpandedNodeId(nodeId);
  }, []);

  const collapseExpandedNode = useCallback(() => {
    if (expandCollapseTimerRef.current !== null) {
      window.clearTimeout(expandCollapseTimerRef.current);
      expandCollapseTimerRef.current = null;
    }
    expandStateMachineRef.current.collapse();
    if (expandedNodeIdRef.current !== null) {
      expandedNodeIdRef.current = null;
      setExpandedNodeId(null);
    }
  }, []);

  useEffect(() => {
    if (isMobileViewport && expandedNodeIdRef.current !== null) {
      collapseExpandedNode();
    }
  }, [collapseExpandedNode, isMobileViewport]);

  // P2-4: Guard against dangling expandedNodeId after any remote sync, undo, or AI deletion.
  useEffect(() => {
    if (expandedNodeId === null) {
      return;
    }
    const stillActiveInState = currentBundle.nodes.some(
      (n) => n.id === expandedNodeId && n.deletedAt === null,
    );
    const wsId = activeWorkspaceIdRef.current;
    const stillActiveInRef =
      wsId !== null &&
      (workspaceContentRef.current[wsId]?.nodes.some(
        (n) => n.id === expandedNodeId && n.deletedAt === null,
      ) ??
        false);
    if (!stillActiveInState && !stillActiveInRef) {
      collapseExpandedNode();
    }
  }, [collapseExpandedNode, currentBundle.nodes, expandedNodeId]);

  const syncFrozenCards = useCallback((nowMs?: number) => {
    const frozen = new Set<string>();
    for (const id of hoveredCardIdsRef.current) frozen.add(id);
    for (const id of focusedCardIdsRef.current) frozen.add(id);
    if (selectedNodeIdRef.current) frozen.add(selectedNodeIdRef.current);
    if (activeSelectionRef.current) frozen.add(activeSelectionRef.current.sourceNodeId);
    if (readingCardIdRef.current) frozen.add(readingCardIdRef.current);
    wsPhysicsRef.current.setFrozenNodes(frozen, nowMs);
  }, []);

  /**
   * Unified helper keeping `activeSelection`, `activeSelectionRef`, `wsPhysicsRef`,
   * and the frozen card set strictly synchronized (eliminating selection avoidance deadlock).
   */
  const clearActiveSelection = useCallback(
    (nowMs = performance.now()) => {
      const hadSelection = activeSelectionRef.current !== null;
      activeSelectionRef.current = null;
      if (hadSelection) {
        setActiveSelection(null);
      }
      wsPhysicsRef.current.setSelectionActive(false, nowMs);
      syncFrozenCards(nowMs);
    },
    [syncFrozenCards],
  );
  clearActiveSelectionRef.current = clearActiveSelection;

  const syncVisibleNodeIds = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    const bundle = wsId ? workspaceContentRef.current[wsId] : undefined;
    if (!bundle) {
      if (visibleNodeIdsRef.current.size > 0) {
        const empty = new Set<string>();
        visibleNodeIdsRef.current = empty;
        setVisibleNodeIds(empty);
      }
      return;
    }
    const { width, height } = viewportSizeRef.current;
    const hiddenSet = hiddenNodeIdsRef.current;
    const visibleActiveNodes = bundle.nodes.filter((node) => !hiddenSet.has(node.id));
    const next = computeVisibleNodeIds(
      visibleActiveNodes,
      cardHeightsRef.current,
      wsCamRef.current,
      width,
      height,
    );
    // Never cull actively edited, selected, panel-open, streaming, transient, or session-spawned cards.
    for (const node of visibleActiveNodes) {
      if (
        node.id === canvasEditingNodeIdRef.current ||
        node.id === expandedNodeIdRef.current ||
        node.id === selectedNodeIdRef.current ||
        (rightPanelRef.current.open &&
          rightPanelRef.current.mode === "card" &&
          node.id === rightPanelRef.current.nodeId) ||
        node.id === transientNewNodeIdRef.current ||
        sessionCreatedNodeIdsRef.current.has(node.id) ||
        (isNoteLikeKind(node.kind) &&
          (node.aiMeta?.status === "streaming" || node.aiMeta?.status === "queued"))
      ) {
        next.add(node.id);
      }
    }
    if (!setsEqual(visibleNodeIdsRef.current, next)) {
      visibleNodeIdsRef.current = next;
      setVisibleNodeIds(next);
    }
  }, []);
  syncVisibleNodeIdsRef.current = syncVisibleNodeIds;

  const resolveFullLodNodeHeight = useCallback((node: CanvasNode): number => {
    const fontScaleFactor = FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
    const tierMeta = nodeTreeMetaByIdRef.current.get(node.id);
    const isRootTier = tierMeta ? tierMeta.tier === "root" : node.isRoot;
    const estimatedH = estimateNodeSize(node, {
      expanded: false,
      fontScaleFactor,
      isRoot: isRootTier,
    }).height;
    return collapsedCardSizesRef.current.get(node.id)?.height ?? estimatedH;
  }, []);

  /**
   * Unified collapsed pure-title node size resolver shared by Brainstorm `getNodeSizes`, toolbar
   * `handleOrganizeWorkspaceLayout`, and manual/AI creation placement. Always resolves `expanded: false`
   * collapsed title-capsule sizes so expanding a floating detail card NEVER perturbs layout!
   */
  const resolveFullLodNodeSizes = useCallback((wsId: string): Map<string, NodeSizeInput> => {
    const sizes = new Map<string, NodeSizeInput>();
    const bundle = workspaceContentRef.current[wsId];
    if (!bundle) {
      return sizes;
    }
    const fontScaleFactor = FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
    const isActiveWs = wsId === activeWorkspaceIdRef.current;
    const isFullLod = wsLodStateRef.current === "full";
    const wsTreeMeta = isActiveWs
      ? nodeTreeMetaByIdRef.current
      : computeNodeTreeMeta(bundle.nodes, bundle.edges);
    for (const node of bundle.nodes) {
      if (node.deletedAt !== null) {
        continue;
      }
      const tierMeta = wsTreeMeta.get(node.id);
      const isRootTier = tierMeta ? tierMeta.tier === "root" : node.isRoot;
      const isExpandedOrEditing =
        expandedNodeIdRef.current === node.id || canvasEditingNodeIdRef.current === node.id;
      if (isActiveWs && isFullLod && !isExpandedOrEditing) {
        const el = cardElementsRef.current.get(node.id);
        if (
          el &&
          el.dataset.expanded !== "true" &&
          el.dataset.editing !== "true" &&
          el.offsetHeight > 0
        ) {
          if (el.offsetWidth > 0) {
            collapsedCardSizesRef.current.set(node.id, {
              width: el.offsetWidth,
              height: el.offsetHeight,
            });
          }
          cardHeightsRef.current.set(node.id, el.offsetHeight);
          fullLodCardHeightsRef.current.set(node.id, el.offsetHeight);
        }
      }
      const estimated = estimateNodeSize(node, {
        expanded: false,
        fontScaleFactor,
        isRoot: isRootTier,
      });
      const cachedCollapsed = isActiveWs ? collapsedCardSizesRef.current.get(node.id) : undefined;
      const cachedFullHeight = isActiveWs ? fullLodCardHeightsRef.current.get(node.id) : undefined;
      const width =
        cachedCollapsed && cachedCollapsed.width > 0 ? cachedCollapsed.width : estimated.width;
      const height =
        cachedCollapsed && cachedCollapsed.height > 0
          ? cachedCollapsed.height
          : cachedFullHeight && cachedFullHeight > 0
            ? cachedFullHeight
            : estimated.height;
      if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
        sizes.set(node.id, { width, height });
      }
    }
    return sizes;
  }, []);

  const resolveFullLodHeightMap = useCallback(
    (wsId: string): Map<string, number> => {
      const sizes = resolveFullLodNodeSizes(wsId);
      const heights = new Map<string, number>();
      for (const [id, size] of sizes.entries()) {
        heights.set(id, size.height);
      }
      return heights;
    },
    [resolveFullLodNodeSizes],
  );

  // ===== v1.1 Subtree Collapse/Expand State, Side Resolution, Focus Safety & Smooth Compaction =====
  const handleSubtreeNodesHidden = useCallback(
    (event: SubtreeNodesHiddenEvent) => {
      const { collapsedNodeId, newlyHiddenNodeIds } = event;
      if (
        canvasEditingNodeIdRef.current !== null &&
        newlyHiddenNodeIds.has(canvasEditingNodeIdRef.current)
      ) {
        flushActiveNodeEditor(canvasEditingNodeIdRef.current);
        canvasEditingNodeIdRef.current = null;
        setCanvasEditingNodeId(null);
      }
      if (expandedNodeIdRef.current !== null && newlyHiddenNodeIds.has(expandedNodeIdRef.current)) {
        collapseExpandedNode();
      }
      if (selectedNodeIdRef.current !== null && newlyHiddenNodeIds.has(selectedNodeIdRef.current)) {
        selectedNodeIdRef.current = collapsedNodeId;
        setSelectedNodeId(collapsedNodeId);
      }
      if (
        rightPanelRef.current.open &&
        rightPanelRef.current.mode === "card" &&
        rightPanelRef.current.nodeId !== null &&
        newlyHiddenNodeIds.has(rightPanelRef.current.nodeId)
      ) {
        unifiedPanelHandleRef.current?.flush();
        const nextPanel: RightPanelState = {
          ...rightPanelRef.current,
          nodeId: collapsedNodeId,
          detailEditing: "none",
        };
        rightPanelRef.current = nextPanel;
        setRightPanel(nextPanel);
      }
      if (
        edgeLinkRef.current?.board === "workspace" &&
        (newlyHiddenNodeIds.has(edgeLinkRef.current.sourceCardId) ||
          (edgeLinkRef.current.targetCardId !== null &&
            newlyHiddenNodeIds.has(edgeLinkRef.current.targetCardId)))
      ) {
        cancelActiveEdgeLink();
      }
      if (
        activeSelectionRef.current !== null &&
        newlyHiddenNodeIds.has(activeSelectionRef.current.sourceNodeId)
      ) {
        window.getSelection()?.removeAllRanges();
        clearActiveSelection(performance.now());
      }
    },
    [cancelActiveEdgeLink, clearActiveSelection, collapseExpandedNode, flushActiveNodeEditor],
  );

  const handleSubtreeCollapseStateChange = useCallback(
    (event: SubtreeCollapseChangeEvent) => {
      hiddenNodeIdsRef.current = event.hiddenNodeIds;
      const bundle = workspaceContentRef.current[event.workspaceId];
      if (!bundle) {
        return;
      }
      const nextHiddenEdges = new Set<string>();
      if (event.hiddenNodeIds.size > 0) {
        for (const edge of bundle.edges) {
          if (
            edge.deletedAt === null &&
            (event.hiddenNodeIds.has(edge.sourceNodeId) ||
              event.hiddenNodeIds.has(edge.targetNodeId))
          ) {
            nextHiddenEdges.add(edge.id);
          }
        }
      }
      hiddenEdgeIdsRef.current = nextHiddenEdges;

      // P0-2: Never run subtree reflow while Brainstorm is streaming in this workspace —
      // end-of-turn auto-layout owns layout coordination cleanly.
      if (brainstormControllerRef.current?.isStreaming(event.workspaceId)) {
        syncVisibleNodeIds();
        return;
      }

      const previousPositions: Record<string, { readonly x: number; readonly y: number }> = {};
      const nextPositions: Record<string, { readonly x: number; readonly y: number }> = {};

      if (bundle.nodes.length > 0) {
        const visibleNodes = bundle.nodes.filter(
          (n) => n.deletedAt === null && !event.hiddenNodeIds.has(n.id),
        );
        const visibleNodeById = new Map<string, CanvasNode>(visibleNodes.map((n) => [n.id, n]));
        const visibleEdges = bundle.edges.filter(
          (e) =>
            e.deletedAt === null &&
            visibleNodeById.has(e.sourceNodeId) &&
            visibleNodeById.has(e.targetNodeId),
        );
        const derivedGroups = deriveWorkspaceGroups({ nodes: visibleNodes, edges: visibleEdges });
        const candidateAnchorIds: string[] =
          event.toggledNodeId !== null
            ? [event.toggledNodeId]
            : event.expandedNodeIds.length > 0
              ? [...event.expandedNodeIds]
              : [];
        const seenGroupKeys = new Set<string>();
        const targetGroupsWithAnchor: Array<{
          readonly group: (typeof derivedGroups.groups)[number];
          readonly anchorNodeId: string;
        }> = [];
        for (const candidateId of candidateAnchorIds) {
          const groupKey = derivedGroups.groupKeyByNodeId.get(candidateId);
          if (!groupKey || seenGroupKeys.has(groupKey)) {
            continue;
          }
          const group = derivedGroups.groups.find((g) => g.groupKey === groupKey);
          if (group) {
            seenGroupKeys.add(groupKey);
            targetGroupsWithAnchor.push({ group, anchorNodeId: candidateId });
          }
        }

        if (targetGroupsWithAnchor.length > 0) {
          const nodeSizes = resolveFullLodNodeSizes(event.workspaceId);
          const fontScaleFactor =
            FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
          const isMobile = isMobileViewportRef.current || viewportSizeRef.current.width < 768;
          const pinnedSet = pinnedNodeIdsRef.current.get(event.workspaceId);
          const finalPosByNodeId = new Map<string, { readonly x: number; readonly y: number }>();

          for (const { group, anchorNodeId } of targetGroupsWithAnchor) {
            const targetRootId = group.rootNodeId ?? group.anchorNodeId;
            const delta = organizeWorkspaceLayout({
              nodes: bundle.nodes,
              edges: bundle.edges,
              nodeSizes,
              pinnedNodeIds: pinnedSet,
              respectPinned: true,
              preserveExistingSides: true,
              layoutMode: isMobile ? "right" : "balanced",
              hiddenNodeIds: event.hiddenNodeIds,
              scope: "group",
              rootNodeId: targetRootId,
              fontScaleFactor,
            });

            const anchorNodeBefore = visibleNodeById.get(anchorNodeId);
            const anchorAfterRaw = anchorNodeBefore
              ? (delta.positions.get(anchorNodeId) ?? {
                  x: anchorNodeBefore.x,
                  y: anchorNodeBefore.y,
                })
              : null;
            const shiftX =
              anchorNodeBefore && anchorAfterRaw ? anchorNodeBefore.x - anchorAfterRaw.x : 0;
            const shiftY =
              anchorNodeBefore && anchorAfterRaw ? anchorNodeBefore.y - anchorAfterRaw.y : 0;

            for (const memberId of group.memberIds) {
              const curNode = visibleNodeById.get(memberId);
              if (!curNode) {
                continue;
              }
              if (memberId === anchorNodeId) {
                continue;
              }
              if (pinnedSet?.has(memberId)) {
                continue;
              }
              const rawPos = delta.positions.get(memberId) ?? { x: curNode.x, y: curNode.y };
              const anchoredX = Math.round(rawPos.x + shiftX);
              const anchoredY = Math.round(rawPos.y + shiftY);
              if (
                Math.abs(anchoredX - curNode.x) >= 0.5 ||
                Math.abs(anchoredY - curNode.y) >= 0.5
              ) {
                finalPosByNodeId.set(memberId, { x: anchoredX, y: anchoredY });
              }
            }
          }

          if (finalPosByNodeId.size > 0) {
            const nowMs = Date.now();
            const movedNodes: CanvasNode[] = [];
            const nextNodes = bundle.nodes.map((node) => {
              const targetPos = finalPosByNodeId.get(node.id);
              if (!targetPos) return node;
              previousPositions[node.id] = { x: node.x, y: node.y };
              nextPositions[node.id] = targetPos;
              if (!reducedMotionRef.current) {
                pendingBrainstormMovesRef.current.set(node.id, {
                  prevX: node.x,
                  prevY: node.y,
                  targetX: targetPos.x,
                  targetY: targetPos.y,
                });
              }
              const updated: CanvasNode = {
                ...node,
                x: targetPos.x,
                y: targetPos.y,
                updatedAt: Math.max(nowMs, node.updatedAt + 1),
              };
              movedNodes.push(updated);
              return updated;
            });
            localMutationSeqRef.current += 1;
            workspaceContentRef.current = {
              ...workspaceContentRef.current,
              [event.workspaceId]: { ...bundle, nodes: nextNodes },
            };
            setWorkspaceContent((prev) => {
              const cur = prev[event.workspaceId];
              if (!cur) return prev;
              return { ...prev, [event.workspaceId]: { ...cur, nodes: nextNodes } };
            });
            for (const moved of movedNodes) {
              // P0-1: Local collapse-derived compaction coordinates MUST stay device-local (skipOutbox: true).
              void persistNodeToStorage(moved, { skipOutbox: true });
            }
          }
        }
      }

      if (
        (event.action === "collapse" || event.action === "expand") &&
        event.toggledNodeId !== null
      ) {
        redoStackRef.current = [];
        const nextEntry: PendingUndoAction = {
          type: "subtree_collapse",
          workspaceId: event.workspaceId,
          nodeId: event.toggledNodeId,
          prevCollapsed: event.action === "expand",
          nextCollapsed: event.action === "collapse",
          previousPositions,
          nextPositions,
          x: 0,
          y: 0,
          expiresAt: 0,
        };
        const nextStack = [...undoStackRef.current, nextEntry];
        if (nextStack.length > MAX_UNDO_STACK_DEPTH) {
          nextStack.splice(0, nextStack.length - MAX_UNDO_STACK_DEPTH);
        }
        undoStackRef.current = nextStack;
      }

      syncVisibleNodeIds();
    },
    [persistNodeToStorage, resolveFullLodNodeSizes, syncVisibleNodeIds],
  );

  const subtreeCollapse = useSubtreeCollapse({
    workspaceId: activeWorkspaceId,
    nodes: currentBundle.nodes,
    edges: currentBundle.edges,
    onNodesHidden: handleSubtreeNodesHidden,
    onCollapseStateChange: handleSubtreeCollapseStateChange,
  });
  const subtreeCollapseRef = useRef(subtreeCollapse);
  subtreeCollapseRef.current = subtreeCollapse;
  hiddenNodeIdsRef.current = subtreeCollapse.collapseState.hiddenNodeIds;
  hiddenEdgeIdsRef.current = subtreeCollapse.collapseState.hiddenEdgeIds;
  clearSubtreeCollapseAllRef.current = subtreeCollapse.clearAll;
  removeCollapsedNodeIdRef.current = subtreeCollapse.removeCollapsedId;
  toggleSubtreeRef.current = subtreeCollapse.toggleSubtree;
  getSubtreeChildCountRef.current = (nodeId: string) =>
    subtreeCollapse.collapseState.childCountByNodeId.get(nodeId) ?? 0;

  const nodeBranchSideById = useMemo<ReadonlyMap<string, NodeBranchSide>>(() => {
    if (!activeWorkspaceId || currentBundle.nodes.length === 0) {
      return new Map<string, NodeBranchSide>();
    }
    const fontScaleFactor = FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
    return resolveNodeBranchSide(
      currentBundle.nodes,
      currentBundle.edges,
      collapsedCardSizesRef.current,
      fontScaleFactor,
    );
  }, [activeWorkspaceId, currentBundle.edges, currentBundle.nodes, fontScale]);

  const revealNodesInWorkspace = useCallback(
    (
      wsId: string,
      targetNodeIds: readonly string[],
      overrideNodes?: readonly CanvasNode[],
      overrideEdges?: readonly CanvasEdge[],
    ): boolean => {
      if (!wsId || targetNodeIds.length === 0) {
        return false;
      }
      const bundle = workspaceContentRef.current[wsId];
      const nodes = overrideNodes ?? bundle?.nodes ?? [];
      const edges = overrideEdges ?? bundle?.edges ?? [];
      if (nodes.length === 0) {
        return false;
      }

      if (
        wsId === activeWorkspaceIdRef.current &&
        subtreeCollapseRef.current.workspaceId === wsId
      ) {
        return subtreeCollapseRef.current.revealNodes(
          targetNodeIds,
          overrideNodes || overrideEdges
            ? {
                ...(overrideNodes ? { overrideNodes } : {}),
                ...(overrideEdges ? { overrideEdges } : {}),
              }
            : undefined,
        );
      }

      const persisted = loadCollapsedBranchesForWorkspace(wsId);
      if (persisted.length === 0) {
        return false;
      }
      const persistedSet = new Set(persisted);
      const ancestorsToReveal = collectAncestorIdsToReveal(
        nodes,
        edges,
        targetNodeIds,
        persistedSet,
      );
      if (ancestorsToReveal.length === 0) {
        return false;
      }
      for (const ancestorId of ancestorsToReveal) {
        persistedSet.delete(ancestorId);
      }
      saveCollapsedBranchesForWorkspace(wsId, persistedSet);
      return true;
    },
    [],
  );
  revealNodesInWorkspaceRef.current = revealNodesInWorkspace;

  const expandNodeAndAncestorsInWorkspace = useCallback(
    (wsId: string, nodeId: string): boolean => {
      if (!wsId || !nodeId) {
        return false;
      }
      let changed = revealNodesInWorkspace(wsId, [nodeId]);
      if (
        wsId === activeWorkspaceIdRef.current &&
        subtreeCollapseRef.current.workspaceId === wsId
      ) {
        if (subtreeCollapseRef.current.setSubtreeCollapsed(nodeId, false)) {
          changed = true;
        }
      } else {
        const persisted = loadCollapsedBranchesForWorkspace(wsId);
        if (persisted.includes(nodeId)) {
          saveCollapsedBranchesForWorkspace(
            wsId,
            persisted.filter((id) => id !== nodeId),
          );
          changed = true;
        }
      }
      return changed;
    },
    [revealNodesInWorkspace],
  );
  expandNodeAndAncestorsRef.current = expandNodeAndAncestorsInWorkspace;

  const handleToggleSubtree = useCallback((nodeId: string) => {
    lastUserCanvasInteractionAtRef.current = Date.now();
    subtreeCollapseRef.current.toggleSubtree(nodeId);
  }, []);

  /**
   * Synchronizes collapsed title-capsule dimensions when returning to Full LOD while strictly
   * ignoring expanded or editing floating cards so edge anchors NEVER shift when expanding.
   */
  const syncLiveCardHeightsForLod = useCallback((lod: WorkspaceLodState) => {
    if (lod !== "full") {
      return;
    }
    for (const [nodeId, el] of cardElementsRef.current.entries()) {
      if (
        el.dataset.expanded === "true" ||
        el.dataset.editing === "true" ||
        expandedNodeIdRef.current === nodeId ||
        canvasEditingNodeIdRef.current === nodeId
      ) {
        continue;
      }
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (h > 0) {
        if (w > 0) {
          collapsedCardSizesRef.current.set(nodeId, { width: w, height: h });
        }
        cardHeightsRef.current.set(nodeId, h);
        fullLodCardHeightsRef.current.set(nodeId, h);
        wsPhysicsRef.current.updateNodeHeight(nodeId, h);
      }
    }
  }, []);

  /**
   * Measures collapsed pure-title capsule dimensions outside the RAF write loop.
   * Strictly ignores expanded/editing floating cards so expanding a card causes 0px anchor shift
   * and 0px displacement to neighboring nodes.
   */
  const measureCardLayout = useCallback((nodeId: string, el: HTMLElement) => {
    if (
      wsLodStateRef.current !== "full" ||
      el.dataset.expanded === "true" ||
      el.dataset.editing === "true" ||
      expandedNodeIdRef.current === nodeId ||
      canvasEditingNodeIdRef.current === nodeId
    ) {
      return;
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (h > 0) {
      if (w > 0) {
        collapsedCardSizesRef.current.set(nodeId, { width: w, height: h });
      }
      cardHeightsRef.current.set(nodeId, h);
      fullLodCardHeightsRef.current.set(nodeId, h);
      wsPhysicsRef.current.updateNodeHeight(nodeId, h);
    }
  }, []);

  const measureDocCardLayout = useCallback((wsId: string, el: HTMLElement) => {
    // Dot-mode removes card frame padding and editing mode expands height for the editor/hint;
    // never overwrite browse-mode measured dimensions with dot-mode or editing-state layout.
    if (el.classList.contains("is-dot-mode") || el.classList.contains("is-editing")) {
      return;
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w > 0 && h > 0) {
      docCardSizesRef.current.set(wsId, {
        width: clampAtlasDocWidth(w, fontScaleRef.current),
        height: h,
      });
    }
  }, []);

  // ===== Shared ResizeObserver for Workspace Cards & Atlas Document Cards =====
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const nodeId = el.dataset.nodeId;
        if (nodeId) {
          measureCardLayout(nodeId, el);
          continue;
        }
        const wsId = el.dataset.workspaceId;
        if (wsId) {
          measureDocCardLayout(wsId, el);
        }
      }
    });
    resizeObserverRef.current = observer;
    for (const [nodeId, el] of cardElementsRef.current.entries()) {
      observer.observe(el);
      measureCardLayout(nodeId, el);
    }
    for (const [wsId, el] of docCardElementsRef.current.entries()) {
      observer.observe(el);
      measureDocCardLayout(wsId, el);
    }
    return () => {
      observer.disconnect();
      resizeObserverRef.current = null;
    };
  }, [measureCardLayout, measureDocCardLayout]);

  // Clean up one-shot flash, pulse, atlas-click & undo timers on unmount
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
        pulseTimerRef.current = null;
      }
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      if (atlasClickTimerRef.current !== null) {
        window.clearTimeout(atlasClickTimerRef.current);
        atlasClickTimerRef.current = null;
      }
      if (expandCollapseTimerRef.current !== null) {
        window.clearTimeout(expandCollapseTimerRef.current);
        expandCollapseTimerRef.current = null;
      }
    };
  }, []);

  // Auto-focus Atlas inline unified editor when entering double-click edit mode
  useEffect(() => {
    if (editingAtlasSummaryId !== null) {
      atlasEditorHandleRef.current?.focus();
    }
  }, [editingAtlasSummaryId]);

  // ===== Subscribe to OS prefers-reduced-motion media query changes =====
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!mql) {
      return;
    }
    const handleChange = (event: MediaQueryListEvent) => {
      setOsReducedMotion(event.matches);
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

  // ===== Android Soft Keyboard visualViewport Avoidance (ZERO per-frame setState) =====
  useVisualViewport();

  // Track last active input pointerType (`touch` vs `mouse`/`pen`) for coarse-touch selection & undo behavior
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPointerDownTrack = (e: globalThis.PointerEvent) => {
      if (e.pointerType === "touch" || e.pointerType === "pen" || e.pointerType === "mouse") {
        lastInputTypeRef.current = e.pointerType;
      }
    };
    window.addEventListener("pointerdown", onPointerDownTrack, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDownTrack, true);
    };
  }, []);

  // Atlas portrait `< 768px`: initialize camera at 0.9 scale centered on the most recently edited workspace card
  useEffect(() => {
    if (!isMobileViewport || mobileAtlasCenteredRef.current) {
      return;
    }
    if (viewportMemoryRef.current.hasRestoredAtlasCamera()) {
      mobileAtlasCenteredRef.current = true;
      return;
    }
    const activeWorkspaces = workspaces.filter((ws) => ws.deletedAt === null);
    if (activeWorkspaces.length === 0) {
      return;
    }
    mobileAtlasCenteredRef.current = true;
    const mostRecent = activeWorkspaces.reduce((best, candidate) =>
      candidate.updatedAt > best.updatedAt ? candidate : best,
    );
    const width = viewportSizeRef.current.width || window.innerWidth || 390;
    const height = viewportSizeRef.current.height || window.innerHeight || 844;
    const cardW = Math.min(248, Math.max(160, Math.round(width * 0.64)));
    const cardH = estimateDocCardHeight(mostRecent.summary);
    atlasCamRef.current.zoom = MOBILE_ATLAS_INITIAL_ZOOM;
    atlasCamRef.current.x = width / 2 - (mostRecent.x + cardW / 2) * MOBILE_ATLAS_INITIAL_ZOOM;
    atlasCamRef.current.y = height / 2 - (mostRecent.y + cardH / 2) * MOBILE_ATLAS_INITIAL_ZOOM;
    atlasCamRef.current.vx = 0;
    atlasCamRef.current.vy = 0;
  }, [isMobileViewport, workspaces]);

  // ===== Sync Theme & Reduced Motion to DOM + Canvas Renderers =====
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    syncThemeColorMeta(theme);
    const resolved = resolveTheme(theme);
    atlasRendererRef.current?.setTheme(resolved);
    wsRendererRef.current?.setTheme(resolved);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.reducedMotion = reducedMotion ? "true" : "false";
    document.documentElement.dataset.motion = reducedMotion ? "reduced" : "full";
    document.body.classList.toggle("reduced-motion", reducedMotion);
    portalRef.current.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  // ===== Sync Global Font Scale (--font-scale) + Immediate LOD Re-eval + Non-Destructive Downward Overlap Avoidance =====
  useEffect(() => {
    const scaleFactor = FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
    document.documentElement.style.setProperty("--font-scale", String(scaleFactor));
    document.documentElement.dataset.fontScale = fontScale;

    const prevScale = prevFontScaleRef.current;
    prevFontScaleRef.current = fontScale;
    const fontScaleChanged = prevScale !== fontScale;
    if (fontScaleChanged) {
      collapsedCardSizesRef.current.clear();
      fullLodCardHeightsRef.current.clear();
    }

    // Immediately re-evaluate workspace LOD threshold for the new font scale.
    const worldEl = worldRef.current;
    if (worldEl) {
      const camZoom = sanitizeZoom(wsCamRef.current.zoom, 1);
      lastWorldZoomRef.current = camZoom;
      worldEl.style.setProperty("--world-zoom", camZoom.toFixed(4));
      const nextLod = resolveNextWorkspaceLod(wsLodStateRef.current, camZoom, fontScale);
      wsLodStateRef.current = nextLod;
      worldEl.dataset.lod = nextLod;
      if (!fontScaleChanged) {
        syncLiveCardHeightsForLod(nextLod);
      }
    }

    if (!fontScaleChanged) {
      return;
    }

    // Re-measure Atlas doc card bounds on font scale change.
    for (const [wsId, el] of docCardElementsRef.current.entries()) {
      measureDocCardLayout(wsId, el);
    }

    // In workspace mode, run a single non-destructive downward overlap pass after DOM reflow.
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId || portalRef.current.getMode() !== "workspace") {
      return;
    }

    const runOverlapAvoidancePass = () => {
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle || bundle.nodes.length === 0) {
        return;
      }
      for (const [nodeId, el] of cardElementsRef.current.entries()) {
        if (
          el.dataset.expanded !== "true" &&
          el.dataset.editing !== "true" &&
          el.offsetHeight > 0
        ) {
          if (wsLodStateRef.current === "full") {
            cardHeightsRef.current.set(nodeId, el.offsetHeight);
            fullLodCardHeightsRef.current.set(nodeId, el.offsetHeight);
            if (el.offsetWidth > 0) {
              collapsedCardSizesRef.current.set(nodeId, {
                width: el.offsetWidth,
                height: el.offsetHeight,
              });
            }
          }
        }
      }
      const layoutSizes = resolveFullLodNodeSizes(wsId);
      const layoutHeights = new Map<string, number>();
      for (const [id, size] of layoutSizes.entries()) {
        layoutHeights.set(id, size.height);
      }
      const hiddenNow = hiddenNodeIdsRef.current;
      const visibleAvoidanceNodes = bundle.nodes.filter(
        (n) => n.deletedAt === null && !hiddenNow.has(n.id),
      );
      const movedYById = computeDownwardOverlapAvoidance(
        visibleAvoidanceNodes,
        layoutHeights,
        AUTO_LAYOUT_MIN_GAP_PX,
        layoutSizes,
      );
      if (movedYById.size === 0) {
        return;
      }

      if (reducedMotionRef.current) {
        const movedStamp = Date.now();
        const movedNodesToPersist: CanvasNode[] = [];
        const nextNodes = bundle.nodes.map((node) => {
          const nextY = movedYById.get(node.id);
          if (nextY === undefined) {
            return node;
          }
          const updated: CanvasNode = { ...node, y: nextY, updatedAt: movedStamp };
          movedNodesToPersist.push(updated);
          const pNode = wsPhysicsRef.current.getNode(node.id);
          if (pNode) {
            pNode.baseY = nextY;
            pNode.hy = nextY;
            pNode.py = nextY;
            pNode.vy = 0;
            pNode.avoidTargetY = nextY;
            pNode.avoiding = false;
          }
          const el = cardElementsRef.current.get(node.id);
          if (el) {
            el.style.top = `${nextY}px`;
          }
          return updated;
        });
        localMutationSeqRef.current += 1;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: { ...bundle, nodes: nextNodes },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return {
            ...prev,
            [wsId]: {
              ...cur,
              nodes: cur.nodes.map((n) => {
                const nextY = movedYById.get(n.id);
                return nextY !== undefined ? { ...n, y: nextY, updatedAt: movedStamp } : n;
              }),
            },
          };
        });
        for (const moved of movedNodesToPersist) {
          void persistNodeToStorage(
            moved,
            isNodeActivelyStreaming(moved) ? { skipOutbox: true } : undefined,
          );
        }
      } else {
        const fallbackNodes: CanvasNode[] = [];
        const movedStamp = Date.now();
        const canAnimatePhysics = wsPhysicsRef.current.getMode() === "workspace_near_mid";
        for (const [nodeId, nextY] of movedYById.entries()) {
          const pNode = canAnimatePhysics ? wsPhysicsRef.current.getNode(nodeId) : undefined;
          if (pNode && wsPhysicsRef.current.startAvoidance(nodeId, pNode.baseX, nextY)) {
            continue;
          }
          const existing = bundle.nodes.find((n) => n.id === nodeId);
          if (existing) {
            fallbackNodes.push({ ...existing, y: nextY, updatedAt: movedStamp });
            const rawPhysicsNode = wsPhysicsRef.current.getNode(nodeId);
            if (rawPhysicsNode) {
              rawPhysicsNode.baseY = nextY;
              rawPhysicsNode.hy = nextY;
              rawPhysicsNode.py = nextY;
              rawPhysicsNode.vy = 0;
              rawPhysicsNode.avoidTargetY = nextY;
              rawPhysicsNode.avoiding = false;
            }
            const el = cardElementsRef.current.get(nodeId);
            if (el) {
              el.style.top = `${nextY}px`;
            }
          }
        }
        if (fallbackNodes.length > 0) {
          const fallbackById = new Map(fallbackNodes.map((n) => [n.id, n.y]));
          localMutationSeqRef.current += 1;
          workspaceContentRef.current = {
            ...workspaceContentRef.current,
            [wsId]: {
              ...bundle,
              nodes: bundle.nodes.map((n) => {
                const y = fallbackById.get(n.id);
                return y !== undefined ? { ...n, y, updatedAt: movedStamp } : n;
              }),
            },
          };
          setWorkspaceContent((prev) => {
            const cur = prev[wsId];
            if (!cur) return prev;
            return {
              ...prev,
              [wsId]: {
                ...cur,
                nodes: cur.nodes.map((n) => {
                  const y = fallbackById.get(n.id);
                  return y !== undefined ? { ...n, y, updatedAt: movedStamp } : n;
                }),
              },
            };
          });
          for (const moved of fallbackNodes) {
            void persistNodeToStorage(
              moved,
              isNodeActivelyStreaming(moved) ? { skipOutbox: true } : undefined,
            );
          }
        }
      }
    };

    const rafId = window.requestAnimationFrame(runOverlapAvoidancePass);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    fontScale,
    isNodeActivelyStreaming,
    measureDocCardLayout,
    persistNodeToStorage,
    resolveFullLodNodeSizes,
    syncLiveCardHeightsForLod,
  ]);

  // P0-4 & v0.4-M2: Single controlled effect owning busyIds lifecycle for canvas editing,
  // UnifiedRightPanel editing (Detail edit or Points tab), Atlas summary editing, and card dragging.
  // Cleanup ALWAYS releases previous IDs and flushes deferred remote hydration so busyIds can NEVER leak!
  const rightPanelBusyNodeId =
    rightPanel.open &&
    rightPanel.mode === "card" &&
    rightPanel.nodeId !== null &&
    (rightPanel.detailEditing !== "none" || rightPanel.activeTab === "points" || panelInputFocused)
      ? rightPanel.nodeId
      : null;

  useEffect(() => {
    const activeIds = new Set<string>();
    if (canvasEditingNodeId) {
      activeIds.add(canvasEditingNodeId);
    }
    if (rightPanelBusyNodeId) {
      activeIds.add(rightPanelBusyNodeId);
    }
    if (editingAtlasSummaryId) {
      activeIds.add(editingAtlasSummaryId);
    }
    if (draggingCardId) {
      activeIds.add(draggingCardId);
    }
    const idList = Array.from(activeIds);
    for (const id of idList) {
      cloudRuntimeControlsRef.current?.markEntityBusy(id);
    }
    return () => {
      for (const id of idList) {
        cloudRuntimeControlsRef.current?.releaseEntityBusy(id);
      }
      if (idList.length > 0) {
        void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
      }
    };
  }, [canvasEditingNodeId, draggingCardId, editingAtlasSummaryId, rightPanelBusyNodeId]);

  const updateLocalPrefs = useCallback((patch: Partial<LocalUserPreferences>) => {
    setLocalPrefs((prev) => {
      const next: LocalUserPreferences = { ...prev, ...patch };
      saveLocalPreferences(next);
      return next;
    });
    void cloudRuntimeControlsRef.current?.updateSyncedSettings(patch);
  }, []);

  const handleChangeTheme = useCallback(
    (nextTheme: ThemeId) => {
      themeRef.current = nextTheme;
      updateLocalPrefs({ theme: nextTheme });
    },
    [updateLocalPrefs],
  );

  const handleToggleTheme = useCallback(() => {
    const nextTheme: ThemeId = themeRef.current === "star" ? "paper" : "star";
    themeRef.current = nextTheme;
    updateLocalPrefs({ theme: nextTheme });
  }, [updateLocalPrefs]);

  // Zero-setState / zero-reflow hover group highlighting across DOM cards & Canvas edges
  const handleHoverGroup = useCallback((memberIds: readonly string[] | null) => {
    const nextSet = memberIds && memberIds.length > 0 ? new Set(memberIds) : null;
    highlightedGroupMemberIdsRef.current = nextSet;
    for (const [id, el] of cardElementsRef.current.entries()) {
      const inGroup = Boolean(nextSet?.has(id));
      const dimmed = nextSet !== null && !inGroup;
      el.classList.toggle("is-group-highlighted", inGroup);
      el.classList.toggle("is-group-dimmed", dimmed);
    }
  }, []);

  // P1-2: Separate Atlas vs Workspace pin camera offsets (+144px when pinned & open, -144px when unpinned/closed)
  // and accumulate delta cleanly onto any in-flight cameraFlyRef without cancelling onArrived callbacks!
  const applyLeftPinCameraShift = useCallback(
    (nextActive: boolean) => {
      const mode = portalRef.current.getMode();
      const board: "atlas" | "workspace" =
        mode === "atlas" || mode === "exiting" ? "atlas" : "workspace";
      const offsetRef =
        board === "atlas" ? atlasLeftPinnedOffsetActiveRef : wsLeftPinnedOffsetActiveRef;
      if (offsetRef.current === nextActive) {
        return;
      }
      offsetRef.current = nextActive;
      const shiftX = nextActive ? LEFT_SIDEBAR_PIN_SHIFT_PX : -LEFT_SIDEBAR_PIN_SHIFT_PX;
      const cam = board === "atlas" ? atlasCamRef.current : wsCamRef.current;

      if (cameraFlyRef.current && cameraFlyRef.current.board === board) {
        cameraFlyRef.current.tx += shiftX;
        if (reducedMotionRef.current) {
          cam.x += shiftX;
          cam.vx = 0;
          cam.vy = 0;
          if (board === "workspace") {
            syncVisibleNodeIds();
          }
        }
        return;
      }

      if (reducedMotionRef.current) {
        cam.x += shiftX;
        cam.vx = 0;
        cam.vy = 0;
        if (board === "workspace") {
          syncVisibleNodeIds();
        }
        return;
      }
      cameraFlyRef.current = {
        board,
        tx: cam.x + shiftX,
        ty: cam.y,
        tz: cam.zoom,
        onArrived: board === "workspace" ? () => syncVisibleNodeIds() : undefined,
      };
    },
    [syncVisibleNodeIds],
  );

  const setLeftSidebarVisibility = useCallback(
    (nextOpen: boolean) => {
      leftSidebarOpenRef.current = nextOpen;
      setLeftSidebarOpen(nextOpen);
      if (nextOpen && isMobileViewportRef.current) {
        clearLongPressActionTarget();
      }
      if (!nextOpen) {
        handleHoverGroup(null);
      }
      applyLeftPinCameraShift(nextOpen && leftSidebarPinnedRef.current);
    },
    [applyLeftPinCameraShift, clearLongPressActionTarget, handleHoverGroup],
  );

  const handleToggleLeftSidebar = useCallback(() => {
    cancelAtlasPendingClick();
    setDockMenuOpen(false);
    setLeftSidebarVisibility(!leftSidebarOpenRef.current);
  }, [cancelAtlasPendingClick, setLeftSidebarVisibility]);

  const handleToggleLeftSidebarPin = useCallback(() => {
    const nextPinned = !leftSidebarPinnedRef.current;
    leftSidebarPinnedRef.current = nextPinned;
    setLeftSidebarPinned(nextPinned);
    applyLeftPinCameraShift(leftSidebarOpenRef.current && nextPinned);
  }, [applyLeftPinCameraShift]);

  const openSettingsModal = useCallback(
    (tab: SettingsTabId = "models") => {
      cancelAtlasPendingClick();
      finishCardDragRef.current?.(false);
      cancelActiveEdgeLink();
      clearHoveredEdgeOverlay();
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current);
        selectionTimerRef.current = null;
      }
      clearActiveSelection(performance.now());
      window.getSelection()?.removeAllRanges();
      if (openCardMenuIdsRef.current.size > 0) {
        openCardMenuIdsRef.current.clear();
        setCardMenuCloseSeq((s) => s + 1);
      }
      setDockMenuOpen(false);
      handleHoverGroup(null);
      setDetectedWheelDevice(detectedWheelDeviceRef.current);
      settingsTabRef.current = tab;
      setSettingsTab(tab);
    },
    [
      cancelActiveEdgeLink,
      cancelAtlasPendingClick,
      clearActiveSelection,
      clearHoveredEdgeOverlay,
      handleHoverGroup,
    ],
  );

  const closeSettingsModal = useCallback(() => {
    settingsTabRef.current = null;
    setSettingsTab(null);
  }, []);

  // Sync Lab tuning parameters into Workspace PhysicsEngine & PortalFlipController
  useEffect(() => {
    wsPhysicsRef.current.updateConfig({
      ka: labParams.ka,
      kl: labParams.kl,
      c: labParams.c,
    });
    portalRef.current.setStyle(labParams.transitionStyle);
    portalRef.current.updateSprings({
      enter: { k: labParams.enterK, c: labParams.enterC, m: 1 },
      exit: { k: labParams.exitK, c: labParams.exitC, m: 1 },
    });
  }, [labParams]);

  // Headless v0.6-M2 BrainstormController lifecycle (ZERO M3 UI; cleans up active streams on unmount)
  useEffect(() => {
    const controller = new BrainstormController({
      storage,
      onRequestSyncPush: async () => {
        await notifyLocalMutationRef.current();
      },
      getWorkspaceGraph: (wsId) => workspaceContentRef.current[wsId],
      applyWorkspaceGraph: (wsId, next) => {
        // P0-3: Never write back to wiped storage or a deleted workspace.
        if (clearingLocalDataRef.current) {
          return;
        }
        const isWorkspaceAlive = workspacesRef.current.some(
          (w) => w.id === wsId && w.deletedAt === null,
        );
        if (!isWorkspaceAlive) {
          return;
        }
        const activeNodes = next.nodes.filter((n) => n.deletedAt === null);
        const activeEdges = next.edges.filter((e) => e.deletedAt === null);
        localMutationSeqRef.current += 1;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: { nodes: activeNodes, edges: activeEdges },
        };
        setWorkspaceContent((prev) => ({
          ...prev,
          [wsId]: { nodes: activeNodes, edges: activeEdges },
        }));
      },
      getNodeSizes: (wsId) => {
        if (!workspaceContentRef.current[wsId]) {
          return undefined;
        }
        return resolveFullLodNodeSizes(wsId);
      },
      getFontScaleFactor: () =>
        FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard,
      getPinnedNodeIds: (wsId) => pinnedNodeIdsRef.current.get(wsId),
      onApplyPinnedUpdates: (wsId, updates) => {
        if (updates.size === 0) return;
        let wsPinned = pinnedNodeIdsRef.current.get(wsId);
        if (!wsPinned) {
          wsPinned = new Set<string>();
          pinnedNodeIdsRef.current.set(wsId, wsPinned);
        }
        for (const [nodeId, pinned] of updates.entries()) {
          if (pinned) {
            wsPinned.add(nodeId);
          } else {
            wsPinned.delete(nodeId);
          }
        }
      },
      getHiddenNodeIds: (wsId) => {
        if (wsId === activeWorkspaceIdRef.current) {
          return hiddenNodeIdsRef.current;
        }
        const bundle = workspaceContentRef.current[wsId];
        if (!bundle) return undefined;
        const persisted = loadCollapsedBranchesForWorkspace(wsId);
        if (persisted.length === 0) return undefined;
        return computeSubtreeCollapseState(bundle.nodes, bundle.edges, new Set(persisted))
          .hiddenNodeIds;
      },
      getCollapsedNodeIds: (wsId) => {
        if (
          wsId === activeWorkspaceIdRef.current &&
          subtreeCollapseRef.current.workspaceId === wsId
        ) {
          const liveCollapsed = subtreeCollapseRef.current.collapsedNodeIds;
          return liveCollapsed.size > 0 ? liveCollapsed : undefined;
        }
        const persisted = loadCollapsedBranchesForWorkspace(wsId);
        return persisted.length > 0 ? new Set(persisted) : undefined;
      },
      getBusyNodeIds: (wsId) => {
        const busy = new Set<string>(getUserBusyEntityIds());
        for (const id of streamingTableNodeIdsRef.current) {
          busy.add(id);
        }
        for (const id of activeRequestIdByNodeIdRef.current.keys()) {
          busy.add(id);
        }
        const wsNodes = workspaceContentRef.current[wsId]?.nodes;
        if (wsNodes) {
          for (const node of wsNodes) {
            if (
              node.deletedAt === null &&
              (streamEngineRef.current.isStreaming(node.id) ||
                (isNoteLikeKind(node.kind) &&
                  (node.aiMeta?.status === "streaming" || node.aiMeta?.status === "queued")))
            ) {
              busy.add(node.id);
            }
          }
        }
        return busy;
      },
      getViewportAnchor: (wsId) => {
        const { width, height } = viewportSizeRef.current;
        const cam =
          wsId === activeWorkspaceIdRef.current
            ? wsCamRef.current
            : (savedCamerasRef.current.get(wsId) ?? null);
        if (!cam) {
          return null;
        }
        return screenToWorld(cam, width / 2, height / 2);
      },
      getViewportBounds: (wsId): SpatialViewportBounds | null => {
        const { width, height } = viewportSizeRef.current;
        const cam =
          wsId === activeWorkspaceIdRef.current
            ? wsCamRef.current
            : (savedCamerasRef.current.get(wsId) ?? null);
        if (!cam || width <= 0 || height <= 0) {
          return null;
        }
        const topLeft = screenToWorld(cam, 0, 0);
        const bottomRight = screenToWorld(cam, width, height);
        return {
          x: topLeft.x,
          y: topLeft.y,
          width: Math.max(1, bottomRight.x - topLeft.x),
          height: Math.max(1, bottomRight.y - topLeft.y),
          zoom: cam.zoom,
        };
      },
      getWorkspaceTitle: (wsId) =>
        workspacesRef.current.find((w) => w.id === wsId && w.deletedAt === null)?.title,
      researchRuntime: {
        getContext: () => cloudRuntimeControlsRef.current?.getResearchClientContext() ?? {},
        webSearch: async (args, context) => {
          await cloudRuntimeControlsRef.current?.refreshResearchKeyCache();
          const live = cloudRuntimeControlsRef.current?.getResearchClientContext() ?? {};
          const liveCtx: ResearchClientContext = {
            ...context,
            ...live,
            ...(context.signal !== undefined ? { signal: context.signal } : {}),
            ...(context.now !== undefined ? { now: context.now } : {}),
            ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
            ...(context.httpFetch !== undefined ? { httpFetch: context.httpFetch } : {}),
          };
          return executeWebSearch(args, liveCtx);
        },
        fetchUrl: async (args, context) => {
          await cloudRuntimeControlsRef.current?.refreshResearchKeyCache();
          const live = cloudRuntimeControlsRef.current?.getResearchClientContext() ?? {};
          const liveCtx: ResearchClientContext = {
            ...context,
            ...live,
            ...(context.signal !== undefined ? { signal: context.signal } : {}),
            ...(context.now !== undefined ? { now: context.now } : {}),
            ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
            ...(context.httpFetch !== undefined ? { httpFetch: context.httpFetch } : {}),
          };
          return executeFetchUrl(args, liveCtx);
        },
      },
      getWebSearchEnabled: () =>
        (cloudRuntimeControlsRef.current?.getResearchSettings().defaultSearchProvider ?? "auto") !==
        "off",
      getEnableProviderWebSearch: () => {
        const provider =
          cloudRuntimeControlsRef.current?.getResearchSettings().defaultSearchProvider ?? "auto";
        return provider === "provider_native" || provider === "auto";
      },
      resolveSecret: (profileId) =>
        cloudRuntimeControlsRef.current?.resolveProfileSecret(profileId) ??
        storage.getLocalSecret(profileId),
      getProxyUrl: () => cloudRuntimeControlsRef.current?.getProxyUrl(),
      getAuthToken: () => cloudRuntimeControlsRef.current?.getAuthToken() ?? null,
      getEnablePromptCache: () => enablePromptCacheRef.current,
      fetchImpl,
    });

    const applyBrainstormIdRemap = (
      workspaceId: string,
      nodeIdMapRec: Readonly<Record<string, string>>,
    ) => {
      const entries = Object.entries(nodeIdMapRec);
      if (entries.length === 0) {
        return;
      }
      const nodeMap = new Map<string, string>(entries);
      undoStackRef.current = remapUndoStackIds(undoStackRef.current, new Map(), nodeMap);
      redoStackRef.current = remapUndoStackIds(redoStackRef.current, new Map(), nodeMap);
      const wsPinned = pinnedNodeIdsRef.current.get(workspaceId);
      if (wsPinned && wsPinned.size > 0) {
        const nextPinned = new Set<string>();
        for (const id of wsPinned) {
          nextPinned.add(nodeMap.get(id) ?? id);
        }
        pinnedNodeIdsRef.current.set(workspaceId, nextPinned);
      }
      setChatPinnedFocusByWorkspace((prev) => {
        const cur = prev[workspaceId];
        if (!cur) return prev;
        const mapped = nodeMap.get(cur);
        if (!mapped || mapped === cur) return prev;
        return { ...prev, [workspaceId]: mapped };
      });
    };

    const triggerGrowthPulse = (nodeId: string) => {
      setGrowingNodeIds((prev) => {
        const next = new Set(prev);
        next.add(nodeId);
        return next;
      });
      const existingTimer = growingNodeTimersRef.current.get(nodeId);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
      }
      growingNodeTimersRef.current.set(
        nodeId,
        setTimeout(
          () => {
            growingNodeTimersRef.current.delete(nodeId);
            setGrowingNodeIds((prev) => {
              if (!prev.has(nodeId)) return prev;
              const next = new Set(prev);
              next.delete(nodeId);
              return next;
            });
          },
          reducedMotionRef.current ? 160 : 860,
        ),
      );
    };

    const triggerUpdateFlash = (nodeId: string) => {
      setUpdatedFlashNodeIds((prev) => {
        const next = new Set(prev);
        next.add(nodeId);
        return next;
      });
      const existingTimer = updatedFlashTimersRef.current.get(nodeId);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
      }
      updatedFlashTimersRef.current.set(
        nodeId,
        setTimeout(
          () => {
            updatedFlashTimersRef.current.delete(nodeId);
            setUpdatedFlashNodeIds((prev) => {
              if (!prev.has(nodeId)) return prev;
              const next = new Set(prev);
              next.delete(nodeId);
              return next;
            });
          },
          reducedMotionRef.current ? 140 : 420,
        ),
      );
    };

    const mergeNodeIdRemap = (
      workspaceId: string,
      nodeIdMapRec: Readonly<Record<string, string>>,
    ) => {
      const entries = Object.entries(nodeIdMapRec);
      if (entries.length === 0) return;
      setBrainstormNodeIdRemapByWs((prev) => {
        const nextMap = new Map<string, string>(prev[workspaceId] ?? []);
        for (const [oldId, newId] of entries) {
          nextMap.set(oldId, newId);
        }
        return { ...prev, [workspaceId]: nextMap };
      });
    };

    const handleBrainstormEvent = (event: BrainstormControllerEvent) => {
      if (event.type === "turn_started") {
        const meta = activeTurnUserMetaRef.current.get(event.workspaceId);
        turnIdByChatMessageIdRef.current.set(event.assistantMessageId, event.turnId);
        activeTurnAssistantMsgIdByWsRef.current.set(event.workspaceId, {
          turnId: event.turnId,
          assistantMessageId: event.assistantMessageId,
        });
        setBrainstormSessionActiveByWs((prev) =>
          prev[event.workspaceId] ? prev : { ...prev, [event.workspaceId]: true },
        );
        if (event.workspaceId === activeWorkspaceIdRef.current) {
          clearSpatialGlideNow();
          if (offscreenPillTimerRef.current !== null) {
            clearTimeout(offscreenPillTimerRef.current);
            offscreenPillTimerRef.current = null;
          }
          setOffscreenChangePill(null);
        }
        setLiveBrainstormByWorkspace((prev) => ({
          ...prev,
          [event.workspaceId]: {
            turnId: event.turnId,
            userMessageId: event.userMessageId,
            assistantMessageId: event.assistantMessageId,
            userContent: meta?.userContent ?? "",
            userReferencedNodeIds: meta?.referencedNodeIds ?? [],
            chatText: "",
            appliedOpsCount: 0,
            totalOpsSeen: 0,
            status: "streaming",
            summary: null,
            stepsPlanned: 0,
            currentStep: 0,
            steps: [],
            ...(meta?.chipTriggered ? { chipTriggered: true } : {}),
          },
        }));
        if (meta?.chipTriggered) {
          setChipTriggeredUserMsgIds((prev) => {
            if (prev.has(event.userMessageId)) return prev;
            const next = new Set(prev);
            next.add(event.userMessageId);
            persistStoredChipTriggeredMsgIds(next);
            return next;
          });
        }
        return;
      }

      if (event.type === "turn_plan_updated") {
        setLiveBrainstormByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur || cur.turnId !== event.turnId) return prev;
          const prevByStep = new Map<number, BrainstormLiveStepState>(
            (cur.steps ?? []).map((s) => [s.step, s]),
          );
          const mergedSteps: BrainstormLiveStepState[] = event.steps.map((planned) => {
            const existing = prevByStep.get(planned.step);
            if (existing) {
              return {
                ...existing,
                id: planned.id,
                goal: planned.goal,
                targetNodeIds: planned.targetNodeIds,
                status:
                  existing.status === "done" ||
                  existing.status === "partial" ||
                  existing.status === "skipped"
                    ? existing.status
                    : planned.status,
              };
            }
            return {
              step: planned.step,
              id: planned.id,
              goal: planned.goal,
              status: planned.status,
              targetNodeIds: planned.targetNodeIds,
              createdNodes: 0,
              updatedNodes: 0,
              createdEdges: 0,
              skippedOps: 0,
            };
          });
          return {
            ...prev,
            [event.workspaceId]: {
              ...cur,
              stepsPlanned: Math.max(event.stepsPlanned, mergedSteps.length),
              steps: mergedSteps,
            },
          };
        });
        return;
      }

      if (event.type === "step_started") {
        setLiveBrainstormByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur || cur.turnId !== event.turnId) return prev;
          const existingSteps = [...(cur.steps ?? [])];
          const idx = existingSteps.findIndex((s) => s.step === event.step);
          const nextStep: BrainstormLiveStepState = {
            step: event.step,
            id: existingSteps[idx]?.id ?? `step-${event.step}`,
            goal: event.goal,
            status: "running",
            targetNodeIds: event.targetNodeIds,
            createdNodes: existingSteps[idx]?.createdNodes ?? 0,
            updatedNodes: existingSteps[idx]?.updatedNodes ?? 0,
            createdEdges: existingSteps[idx]?.createdEdges ?? 0,
            skippedOps: existingSteps[idx]?.skippedOps ?? 0,
          };
          if (idx >= 0) {
            existingSteps[idx] = nextStep;
          } else {
            existingSteps.push(nextStep);
          }
          return {
            ...prev,
            [event.workspaceId]: {
              ...cur,
              currentStep: event.step,
              stepsPlanned: Math.max(cur.stepsPlanned ?? 0, event.totalSteps, existingSteps.length),
              steps: existingSteps,
            },
          };
        });
        return;
      }

      if (event.type === "step_updated") {
        setLiveBrainstormByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur || cur.turnId !== event.turnId) return prev;
          const existingSteps = [...(cur.steps ?? [])];
          const idx = existingSteps.findIndex((s) => s.step === event.step);
          if (idx >= 0 && existingSteps[idx]) {
            existingSteps[idx] = {
              ...existingSteps[idx],
              createdNodes: event.createdNodes,
              updatedNodes: event.updatedNodes,
              createdEdges: event.createdEdges,
              skippedOps: event.skippedOps,
            };
          }
          return {
            ...prev,
            [event.workspaceId]: {
              ...cur,
              steps: existingSteps,
            },
          };
        });
        return;
      }

      if (event.type === "step_completed") {
        setLiveBrainstormByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur || cur.turnId !== event.turnId) return prev;
          const existingSteps = [...(cur.steps ?? [])];
          const s = event.summary;
          const idx = existingSteps.findIndex((item) => item.step === s.step);
          const completedStep: BrainstormLiveStepState = {
            step: s.step,
            id: s.id ?? existingSteps[idx]?.id ?? `step-${s.step}`,
            goal: s.goal,
            status: s.status ?? "done",
            targetNodeIds: s.targetNodeIds ?? existingSteps[idx]?.targetNodeIds ?? [],
            createdNodes: s.createdNodes,
            updatedNodes: s.updatedNodes,
            createdEdges: s.createdEdges,
            skippedOps: s.skippedOps,
            ...(s.reasonCode !== undefined ? { reasonCode: s.reasonCode } : {}),
            ...(s.reasonText !== undefined ? { reasonText: s.reasonText } : {}),
            finishReason: s.finishReason,
          };
          if (idx >= 0) {
            existingSteps[idx] = completedStep;
          } else {
            existingSteps.push(completedStep);
          }
          return {
            ...prev,
            [event.workspaceId]: {
              ...cur,
              steps: existingSteps,
            },
          };
        });
        return;
      }

      if (event.type === "chat_delta") {
        setLiveBrainstormByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur || cur.turnId !== event.turnId) return prev;
          return {
            ...prev,
            [event.workspaceId]: {
              ...cur,
              chatText: event.chatText,
            },
          };
        });
        return;
      }

      if (event.type === "op_skipped") {
        setLiveBrainstormByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur || cur.turnId !== event.turnId) return prev;
          return {
            ...prev,
            [event.workspaceId]: {
              ...cur,
              totalOpsSeen: cur.totalOpsSeen + 1,
              summary: event.summary,
            },
          };
        });
        return;
      }

      if (event.type === "op_applied") {
        // Auto-expand guard #3: reveal any collapsed ancestor path when AI creates/updates/reparents nodes.
        const revealTargetIds: string[] = [
          ...event.result.createdNodeIds,
          ...event.result.updatedNodeIds,
        ];
        if (event.op.op === "reparent_node") {
          revealTargetIds.push(event.op.nodeId);
        } else if (event.op.op === "connect_nodes" && event.op.kind === "branch") {
          revealTargetIds.push(event.op.targetId);
        }
        if (revealTargetIds.length > 0) {
          revealNodesInWorkspaceRef.current?.(
            event.workspaceId,
            revealTargetIds,
            event.result.state.nodes,
            event.result.state.edges,
          );
        }
        setLiveBrainstormByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur || cur.turnId !== event.turnId) return prev;
          return {
            ...prev,
            [event.workspaceId]: {
              ...cur,
              appliedOpsCount: cur.appliedOpsCount + 1,
              totalOpsSeen: cur.totalOpsSeen + 1,
              summary: event.summary,
            },
          };
        });
        if (event.workspaceId !== activeWorkspaceIdRef.current) {
          return;
        }
        const nowPerf = performance.now();
        for (const edgeId of event.result.createdEdgeIds) {
          bornEdgesRef.current.set(edgeId, nowPerf);
        }
        for (const createdId of event.result.createdNodeIds) {
          triggerGrowthPulse(createdId);
        }
        for (const updatedId of event.result.updatedNodeIds) {
          triggerUpdateFlash(updatedId);
        }
        for (const movedId of event.layoutMovedPositions.keys()) {
          triggerUpdateFlash(movedId);
        }
        if (!reducedMotionRef.current) {
          // P1-10: Queue layout moves so wsPhysicsRef.loadGraph() initializes px/py to prevPos before gliding!
          for (const [nodeId, targetPos] of event.layoutMovedPositions.entries()) {
            const prevPos = event.layoutPreviousPositions.get(nodeId);
            if (prevPos) {
              const existingPending = pendingBrainstormMovesRef.current.get(nodeId);
              pendingBrainstormMovesRef.current.set(nodeId, {
                prevX: existingPending ? existingPending.prevX : prevPos.x,
                prevY: existingPending ? existingPending.prevY : prevPos.y,
                targetX: targetPos.x,
                targetY: targetPos.y,
              });
            }
          }
          for (const [nodeId, origin] of event.createdNodeOrigins.entries()) {
            const createdNode = event.result.state.nodes.find((n) => n.id === nodeId);
            if (createdNode) {
              pendingBrainstormGrowthOriginsRef.current.set(nodeId, {
                originX: origin.x,
                originY: origin.y,
                targetX: createdNode.x,
                targetY: createdNode.y,
              });
            }
          }
        }
        return;
      }

      if (event.type === "clarify_requested") {
        const trackedTurn = activeTurnAssistantMsgIdByWsRef.current.get(event.workspaceId);
        const boundAssistantMsgId =
          trackedTurn && trackedTurn.turnId === event.turnId
            ? trackedTurn.assistantMessageId
            : undefined;
        setPendingClarificationByWs((prev) => ({
          ...prev,
          [event.workspaceId]: {
            turnId: event.turnId,
            toolCallId: event.toolCallId,
            ...(boundAssistantMsgId ? { assistantMessageId: boundAssistantMsgId } : {}),
            ...(event.summary ? { summary: event.summary } : {}),
            questions: event.questions,
            submission: null,
          },
        }));
        return;
      }

      if (event.type === "explore_progress_updated") {
        const nextProgress: ExploreLiveProgressState = {
          turnId: event.turnId,
          mode: event.mode,
          phase: event.phase,
          steps: event.steps,
          searchQueries: event.searchQueries,
          sourceDomains: event.sourceDomains,
          createdNodeCount: event.createdNodeCount,
          updatedNodeCount: event.updatedNodeCount,
          searchCount: event.searchCount,
          fetchedSourceCount: event.fetchedSourceCount,
          researchDegraded: event.researchDegraded,
          ...(event.researchDegradedDetail !== undefined
            ? { researchDegradedDetail: event.researchDegradedDetail }
            : {}),
          ...(event.clarifySummary !== undefined ? { clarifySummary: event.clarifySummary } : {}),
          ...(event.convergenceSummary !== undefined
            ? { convergenceSummary: event.convergenceSummary }
            : {}),
        };
        setExploreProgressByWs((prev) => ({
          ...prev,
          [event.workspaceId]: nextProgress,
        }));
        if (event.clarifySummary) {
          setResolvedClarificationsByWs((prev) => {
            const list = prev[event.workspaceId];
            if (!list || list.length === 0) return prev;
            let changed = false;
            const nextList = list.map((item) => {
              if (item.turnId === event.turnId && item.summaryLine !== event.clarifySummary) {
                changed = true;
                return { ...item, summaryLine: event.clarifySummary };
              }
              return item;
            });
            return changed ? { ...prev, [event.workspaceId]: nextList } : prev;
          });
        }
        return;
      }

      if (event.type === "tool_node_preview") {
        if (!event.cleared && event.nodeId && event.workspaceId === activeWorkspaceIdRef.current) {
          triggerUpdateFlash(event.nodeId);
        }
        return;
      }

      if (event.type === "spatial_rearranged") {
        if (event.pinnedUpdates && event.pinnedUpdates.size > 0) {
          let wsPinned = pinnedNodeIdsRef.current.get(event.workspaceId);
          if (!wsPinned) {
            wsPinned = new Set<string>();
            pinnedNodeIdsRef.current.set(event.workspaceId, wsPinned);
          }
          for (const [nodeId, pinned] of event.pinnedUpdates.entries()) {
            if (pinned) {
              wsPinned.add(nodeId);
            } else {
              wsPinned.delete(nodeId);
            }
          }
        }
        if (event.workspaceId !== activeWorkspaceIdRef.current) {
          return;
        }
        if (!reducedMotionRef.current) {
          for (const [nodeId, targetPos] of event.positions.entries()) {
            const prevPos = event.previousPositions.get(nodeId);
            if (prevPos) {
              const existingPending = pendingBrainstormMovesRef.current.get(nodeId);
              pendingBrainstormMovesRef.current.set(nodeId, {
                prevX: existingPending ? existingPending.prevX : prevPos.x,
                prevY: existingPending ? existingPending.prevY : prevPos.y,
                targetX: targetPos.x,
                targetY: targetPos.y,
              });
            }
          }
        }
        if (event.movedNodeIds.length > 0) {
          setSpatialGlidingNodeIds(new Set(event.movedNodeIds));
          if (spatialGlideTimerRef.current !== null) {
            clearTimeout(spatialGlideTimerRef.current);
          }
          spatialGlideTimerRef.current = setTimeout(
            () => {
              spatialGlideTimerRef.current = null;
              setSpatialGlidingNodeIds(new Set());
            },
            reducedMotionRef.current ? 140 : 400,
          );
        }
        if (event.zoneHighlights.length > 0) {
          if (spatialZoneHoldTimerRef.current !== null) {
            clearTimeout(spatialZoneHoldTimerRef.current);
            spatialZoneHoldTimerRef.current = null;
          }
          if (spatialZoneFadeTimerRef.current !== null) {
            clearTimeout(spatialZoneFadeTimerRef.current);
            spatialZoneFadeTimerRef.current = null;
          }
          setSpatialZoneHighlights(
            event.zoneHighlights.map((highlight) => ({
              workspaceId: event.workspaceId,
              highlight,
              fading: false,
            })),
          );
          const holdMs = reducedMotionRef.current ? 900 : 1800;
          const fadeMs = reducedMotionRef.current ? 160 : 500;
          spatialZoneHoldTimerRef.current = setTimeout(() => {
            spatialZoneHoldTimerRef.current = null;
            setSpatialZoneHighlights((prev) => prev.map((item) => ({ ...item, fading: true })));
            spatialZoneFadeTimerRef.current = setTimeout(() => {
              spatialZoneFadeTimerRef.current = null;
              setSpatialZoneHighlights([]);
            }, fadeMs);
          }, holdMs);
        }
        return;
      }

      if (
        event.type === "turn_completed" ||
        event.type === "turn_aborted" ||
        event.type === "turn_error"
      ) {
        const wsId = event.workspaceId;
        if (activeTurnAssistantMsgIdByWsRef.current.get(wsId)?.turnId === event.turnId) {
          activeTurnAssistantMsgIdByWsRef.current.delete(wsId);
        }
        setPendingClarificationByWs((prev) =>
          prev[wsId]?.turnId === event.turnId ? { ...prev, [wsId]: null } : prev,
        );
        setResolvedClarificationsByWs((prev) => {
          const list = prev[wsId];
          if (!list || list.length === 0) return prev;
          let changed = false;
          const nextList = list.map((item) => {
            if (
              item.turnId === event.turnId &&
              item.assistantMessageId !== event.result.assistantMessage.id
            ) {
              changed = true;
              return { ...item, assistantMessageId: event.result.assistantMessage.id };
            }
            return item;
          });
          return changed ? { ...prev, [wsId]: nextList } : prev;
        });
        setSteeringChipsByWs((prev) => {
          const list = prev[wsId];
          if (!list || list.length === 0) return prev;
          const remaining = list.filter((chip) => chip.turnId !== event.turnId);
          return remaining.length === list.length ? prev : { ...prev, [wsId]: remaining };
        });
        const liveExplore = exploreProgressByWsRef.current[wsId];
        if (
          event.result.mode === "explore" ||
          (liveExplore && liveExplore.turnId === event.turnId && liveExplore.mode === "explore")
        ) {
          const finalSteps =
            event.result.exploreProgressSteps && event.result.exploreProgressSteps.length > 0
              ? event.result.exploreProgressSteps
              : (liveExplore?.steps ?? []);
          if (finalSteps.length > 0) {
            const finalizedProgress: ExploreLiveProgressState = {
              turnId: event.turnId,
              mode: "explore",
              phase:
                event.result.explorePhase ??
                (event.type === "turn_aborted" ? "aborted" : "converged"),
              steps: finalSteps,
              searchQueries: liveExplore?.searchQueries ?? [],
              sourceDomains: liveExplore?.sourceDomains ?? [],
              createdNodeCount:
                event.result.exploreConvergenceSummary?.createdNodeCount ??
                liveExplore?.createdNodeCount ??
                event.result.summary.createdNodes,
              updatedNodeCount: liveExplore?.updatedNodeCount ?? event.result.summary.updatedNodes,
              searchCount: liveExplore?.searchCount ?? 0,
              fetchedSourceCount:
                event.result.exploreConvergenceSummary?.sourceCount ??
                liveExplore?.fetchedSourceCount ??
                0,
              researchDegraded: liveExplore?.researchDegraded ?? false,
              ...(liveExplore?.researchDegradedDetail !== undefined
                ? { researchDegradedDetail: liveExplore.researchDegradedDetail }
                : {}),
              ...(liveExplore?.clarifySummary !== undefined
                ? { clarifySummary: liveExplore.clarifySummary }
                : {}),
              ...(event.result.exploreConvergenceSummary !== undefined
                ? { convergenceSummary: event.result.exploreConvergenceSummary }
                : {}),
            };
            setCompletedExploreProgressByMessageId((prev) => ({
              ...prev,
              [event.result.assistantMessage.id]: finalizedProgress,
            }));
          }
        }
        setExploreProgressByWs((prev) =>
          prev[wsId]?.turnId === event.turnId ? { ...prev, [wsId]: null } : prev,
        );
        if (event.result.pinnedUpdates && event.result.pinnedUpdates.size > 0) {
          let wsPinned = pinnedNodeIdsRef.current.get(wsId);
          if (!wsPinned) {
            wsPinned = new Set<string>();
            pinnedNodeIdsRef.current.set(wsId, wsPinned);
          }
          for (const [nodeId, pinned] of event.result.pinnedUpdates.entries()) {
            if (pinned) {
              wsPinned.add(nodeId);
            } else {
              wsPinned.delete(nodeId);
            }
          }
        }
        const finishedMeta = activeTurnUserMetaRef.current.get(wsId);
        activeTurnUserMetaRef.current.delete(wsId);
        if (finishedMeta?.chipTriggered) {
          setChipTriggeredUserMsgIds((prev) => {
            if (prev.has(event.result.userMessage.id)) return prev;
            const next = new Set(prev);
            next.add(event.result.userMessage.id);
            persistStoredChipTriggeredMsgIds(next);
            return next;
          });
        }
        if (activeTurnIdByWsRef.current.get(wsId) === event.turnId) {
          activeTurnIdByWsRef.current.delete(wsId);
        }
        const liveNodesAfterTurn = workspaceContentRef.current[wsId]?.nodes ?? [];
        const activeIdsAfterTurn = new Set(
          liveNodesAfterTurn.filter((n) => n.deletedAt === null).map((n) => n.id),
        );
        setChatPinnedFocusByWorkspace((prev) => {
          const cur = prev[wsId];
          if (!cur || activeIdsAfterTurn.has(cur)) return prev;
          return { ...prev, [wsId]: null };
        });
        turnIdByChatMessageIdRef.current.set(event.result.assistantMessage.id, event.turnId);
        setLiveBrainstormByWorkspace((prev) =>
          prev[wsId]?.turnId === event.turnId ? { ...prev, [wsId]: null } : prev,
        );
        // Immediately reflect persisted user + assistant messages in chat stream without flicker
        setChatMessagesByWorkspace((prev) => {
          const existing = prev[wsId] ?? [];
          const byId = new Map<string, ChatMessage>(existing.map((m) => [m.id, m]));
          byId.set(event.result.userMessage.id, event.result.userMessage);
          byId.set(event.result.assistantMessage.id, event.result.assistantMessage);
          const sorted = Array.from(byId.values()).sort((a, b) =>
            a.createdAt !== b.createdAt
              ? a.createdAt - b.createdAt
              : a.id < b.id
                ? -1
                : a.id > b.id
                  ? 1
                  : 0,
          );
          return { ...prev, [wsId]: sorted };
        });

        if (event.type === "turn_completed") {
          const retriedMsgId = retryingFailedMessageIdByWsRef.current.get(wsId);
          if (retriedMsgId) {
            retryingFailedMessageIdByWsRef.current.delete(wsId);
            setFailedBrainstormByMessageId((prev) => {
              if (!(retriedMsgId in prev)) return prev;
              const next = { ...prev };
              delete next[retriedMsgId];
              return next;
            });
          }
        } else {
          retryingFailedMessageIdByWsRef.current.delete(wsId);
        }

        // P0-4: If user clicked 「新对话」 mid-stream, advance the pending thread cutoff past the finalized
        // partial/aborted messages so they stay cleanly in the old thread and never leak into the new thread!
        const pendingNewChat = pendingNewChatCutoffByWsRef.current.get(wsId);
        if (pendingNewChat && pendingNewChat.turnId === event.turnId) {
          pendingNewChatCutoffByWsRef.current.delete(wsId);
          const safeCutoff = Math.max(
            event.result.userMessage.createdAt + 1,
            event.result.assistantMessage.createdAt + 1,
          );
          const existingCutoffs = [...(chatThreadCutoffsByWorkspaceRef.current[wsId] ?? [])];
          if (pendingNewChat.cutoffIdx >= 0 && pendingNewChat.cutoffIdx < existingCutoffs.length) {
            const currentVal = existingCutoffs[pendingNewChat.cutoffIdx] ?? 0;
            if (safeCutoff > currentVal) {
              existingCutoffs[pendingNewChat.cutoffIdx] = safeCutoff;
              const nextMap = {
                ...chatThreadCutoffsByWorkspaceRef.current,
                [wsId]: existingCutoffs,
              };
              chatThreadCutoffsByWorkspaceRef.current = nextMap;
              setChatThreadCutoffsByWorkspace(nextMap);
              persistChatThreadCutoffs(nextMap);
            }
          }
        }

        if (event.type === "turn_error" || event.type === "turn_aborted") {
          setFailedBrainstormByMessageId((prev) => ({
            ...prev,
            [event.result.assistantMessage.id]: {
              assistantMessageId: event.result.assistantMessage.id,
              userContent: event.result.userMessage.content,
              referencedNodeIds: event.result.userMessage.referencedNodeIds,
              ...(event.type === "turn_error" ? { errorMessage: event.errorMessage } : {}),
              partialCompleted: event.result.appliedOps.length > 0,
            },
          }));
        }

        if (event.result.undoEntry !== null) {
          const nextEntry: PendingUndoAction = {
            type: "brainstorm_turn",
            workspaceId: wsId,
            turnId: event.turnId,
            x: 0,
            y: 0,
            expiresAt: 0,
          };
          const nextStack = [...undoStackRef.current, nextEntry];
          if (nextStack.length > MAX_UNDO_STACK_DEPTH) {
            nextStack.splice(0, nextStack.length - MAX_UNDO_STACK_DEPTH);
          }
          undoStackRef.current = nextStack;
        }

        // 8-second anti-hijack camera follow + offscreen change pill
        if (
          (event.type === "turn_completed" || event.type === "turn_aborted") &&
          event.result.summary.affectedNodeIds.length > 0
        ) {
          revealNodesInWorkspaceRef.current?.(wsId, event.result.summary.affectedNodeIds);
          handleBrainstormFollowAfterTurnRef.current?.(wsId, event.result.summary.affectedNodeIds);
        }

        // P1-4: Immediately reconcile any remote Sync Pull deferred while Brainstorm was streaming!
        void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
        void reloadWorkspaceChatMessagesRef.current?.(wsId);
        return;
      }

      if (event.type === "turn_undone") {
        clearSpatialZoneHighlightsNow();
        clearSpatialGlideNow();
        undoStackRef.current = undoStackRef.current.filter(
          (entry) => !(entry.type === "brainstorm_turn" && entry.turnId === event.turnId),
        );
        applyBrainstormIdRemap(event.workspaceId, event.undoResult.restoredNodeIdMap);
        mergeNodeIdRemap(event.workspaceId, event.undoResult.restoredNodeIdMap);
        const activeAfterUndo = new Set(
          event.undoResult.state.nodes.filter((n) => n.deletedAt === null).map((n) => n.id),
        );
        setChatPinnedFocusByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur) return prev;
          const mapped = event.undoResult.restoredNodeIdMap[cur] ?? cur;
          if (!activeAfterUndo.has(mapped)) {
            return { ...prev, [event.workspaceId]: null };
          }
          return mapped !== cur ? { ...prev, [event.workspaceId]: mapped } : prev;
        });
        void reloadWorkspaceChatMessagesRef.current?.(event.workspaceId);
        return;
      }

      if (event.type === "turn_redone") {
        clearSpatialZoneHighlightsNow();
        clearSpatialGlideNow();
        applyBrainstormIdRemap(event.workspaceId, event.redoResult.redoNodeIdMap);
        mergeNodeIdRemap(event.workspaceId, event.redoResult.redoNodeIdMap);
        const activeAfterRedo = new Set(
          event.redoResult.state.nodes.filter((n) => n.deletedAt === null).map((n) => n.id),
        );
        setChatPinnedFocusByWorkspace((prev) => {
          const cur = prev[event.workspaceId];
          if (!cur) return prev;
          const mapped = event.redoResult.redoNodeIdMap[cur] ?? cur;
          if (!activeAfterRedo.has(mapped)) {
            return { ...prev, [event.workspaceId]: null };
          }
          return mapped !== cur ? { ...prev, [event.workspaceId]: mapped } : prev;
        });
        const alreadyQueued = undoStackRef.current.some(
          (entry) => entry.type === "brainstorm_turn" && entry.turnId === event.turnId,
        );
        if (!alreadyQueued) {
          const nextStack: PendingUndoAction[] = [
            ...undoStackRef.current,
            {
              type: "brainstorm_turn",
              workspaceId: event.workspaceId,
              turnId: event.turnId,
              x: 0,
              y: 0,
              expiresAt: 0,
            },
          ];
          if (nextStack.length > MAX_UNDO_STACK_DEPTH) {
            nextStack.splice(0, nextStack.length - MAX_UNDO_STACK_DEPTH);
          }
          undoStackRef.current = nextStack;
        }
        void reloadWorkspaceChatMessagesRef.current?.(event.workspaceId);
      }
    };

    const unsubscribe = controller.subscribe(handleBrainstormEvent);
    brainstormControllerRef.current = controller;
    onBrainstormControllerReady?.(controller);

    return () => {
      unsubscribe();
      controller.dispose();
      for (const t of growingNodeTimersRef.current.values()) clearTimeout(t);
      growingNodeTimersRef.current.clear();
      for (const t of updatedFlashTimersRef.current.values()) clearTimeout(t);
      updatedFlashTimersRef.current.clear();
      if (offscreenPillTimerRef.current !== null) {
        clearTimeout(offscreenPillTimerRef.current);
        offscreenPillTimerRef.current = null;
      }
      if (spatialZoneHoldTimerRef.current !== null) {
        clearTimeout(spatialZoneHoldTimerRef.current);
        spatialZoneHoldTimerRef.current = null;
      }
      if (spatialZoneFadeTimerRef.current !== null) {
        clearTimeout(spatialZoneFadeTimerRef.current);
        spatialZoneFadeTimerRef.current = null;
      }
      if (spatialGlideTimerRef.current !== null) {
        clearTimeout(spatialGlideTimerRef.current);
        spatialGlideTimerRef.current = null;
      }
      if (brainstormControllerRef.current === controller) {
        brainstormControllerRef.current = null;
      }
      onBrainstormControllerReady?.(null);
    };
  }, [
    clearSpatialGlideNow,
    clearSpatialZoneHighlightsNow,
    fetchImpl,
    getUserBusyEntityIds,
    onBrainstormControllerReady,
    resolveFullLodNodeSizes,
    storage,
  ]);

  // Sync active workspace visible nodes into Workspace PhysicsEngine & visible node set
  const activeHiddenNodeIds = subtreeCollapse.collapseState.hiddenNodeIds;
  const activeHiddenEdgeIds = subtreeCollapse.collapseState.hiddenEdgeIds;
  useEffect(() => {
    if (!activeWorkspaceId) {
      return;
    }
    const bundle = workspaceContent[activeWorkspaceId];
    if (!bundle) {
      return;
    }
    const visibleNodes = bundle.nodes.filter(
      (node) => node.deletedAt === null && !activeHiddenNodeIds.has(node.id),
    );
    const visibleEdges = bundle.edges.filter(
      (edge) =>
        edge.deletedAt === null &&
        !activeHiddenEdgeIds.has(edge.id) &&
        !activeHiddenNodeIds.has(edge.sourceNodeId) &&
        !activeHiddenNodeIds.has(edge.targetNodeId),
    );
    wsPhysicsRef.current.loadGraph(
      visibleNodes.map((node) => ({
        id: node.id,
        x: node.x,
        y: node.y,
        radius: 10,
        width: node.width,
        height: cardHeightsRef.current.get(node.id) ?? node.height ?? 210,
      })),
      visibleEdges.map((edge) => ({
        sourceId: edge.sourceNodeId,
        targetId: edge.targetNodeId,
        weight: edge.kind === "branch" ? 1 : MOTION_TOKENS.network.weakWeight,
      })),
    );
    if (pendingBrainstormGrowthOriginsRef.current.size > 0) {
      if (!reducedMotionRef.current) {
        for (const [nodeId, origin] of pendingBrainstormGrowthOriginsRef.current.entries()) {
          const pNode = wsPhysicsRef.current.getNode(nodeId);
          if (pNode) {
            pNode.px = origin.originX;
            pNode.py = origin.originY;
            pNode.vx = 0;
            pNode.vy = 0;
            wsPhysicsRef.current.startAvoidance(nodeId, origin.targetX, origin.targetY);
          }
        }
      }
      pendingBrainstormGrowthOriginsRef.current.clear();
    }
    if (pendingBrainstormMovesRef.current.size > 0) {
      if (!reducedMotionRef.current) {
        for (const [nodeId, move] of pendingBrainstormMovesRef.current.entries()) {
          const pNode = wsPhysicsRef.current.getNode(nodeId);
          if (pNode) {
            pNode.px = move.prevX;
            pNode.py = move.prevY;
            pNode.vx = 0;
            pNode.vy = 0;
            wsPhysicsRef.current.startAvoidance(nodeId, move.targetX, move.targetY);
          }
        }
      }
      pendingBrainstormMovesRef.current.clear();
    }
    syncVisibleNodeIds();
  }, [
    activeHiddenEdgeIds,
    activeHiddenNodeIds,
    activeWorkspaceId,
    workspaceContent,
    syncVisibleNodeIds,
  ]);

  // ===== Workspace Entry & Exit Helpers =====
  const fitWorkspaceCamera = useCallback((wsId: string) => {
    const nowPinned = leftSidebarOpenRef.current && leftSidebarPinnedRef.current;
    const saved = savedCamerasRef.current.get(wsId);
    if (saved) {
      const wasPinned = savedCameraPinnedRef.current.get(wsId) ?? false;
      const pinDeltaX =
        nowPinned === wasPinned
          ? 0
          : nowPinned
            ? LEFT_SIDEBAR_PIN_SHIFT_PX
            : -LEFT_SIDEBAR_PIN_SHIFT_PX;
      wsCamRef.current = { ...saved, x: saved.x + pinDeltaX, vx: 0, vy: 0 };
      wsLeftPinnedOffsetActiveRef.current = nowPinned;
      return;
    }
    const { width, height } = viewportSizeRef.current;
    wsCamRef.current = computeInitialWorkspaceCamera(
      wsId,
      workspaceContentRef.current,
      width,
      height,
      nowPinned ? LEFT_SIDEBAR_RESERVED_PX : 0,
    );
    wsLeftPinnedOffsetActiveRef.current = nowPinned;
  }, []);

  // Cold-start synchronous DOM positioning when restoring a remembered workspace (zero Atlas flash).
  useLayoutEffect(() => {
    if (rememberedBootWorkspaceId === null) {
      return;
    }
    portalRef.current.snapToWorkspace(rememberedBootWorkspaceId);
    const atlasLayer = atlasLayerRef.current;
    const wsLayer = workspaceLayerRef.current;
    if (atlasLayer) {
      atlasLayer.style.visibility = "hidden";
      atlasLayer.style.opacity = "0";
      atlasLayer.style.transform = "";
      atlasLayer.style.transformOrigin = "";
    }
    if (wsLayer) {
      wsLayer.style.display = "block";
      wsLayer.style.opacity = "1";
      wsLayer.style.pointerEvents = "auto";
      wsLayer.style.transform = "";
      wsLayer.style.clipPath = "";
      wsLayer.style.transformOrigin = "";
    }
    if (worldRef.current) {
      const cam = wsCamRef.current;
      worldRef.current.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
    }
    syncVisibleNodeIds();
  }, [rememberedBootWorkspaceId, syncVisibleNodeIds]);

  // Initialize direct workspace mode if requested (e.g. in tests)
  useEffect(() => {
    if (initialWorkspaceId) {
      fitWorkspaceCamera(initialWorkspaceId);
      portalRef.current.snapToWorkspace(initialWorkspaceId);
      setUiMode("workspace");
      const bundle = workspaceContentRef.current[initialWorkspaceId];
      if (bundle) {
        const { width, height } = viewportSizeRef.current;
        readingCardIdRef.current = findReadingCardId(
          bundle.nodes,
          cardHeightsRef.current,
          wsCamRef.current,
          width,
          height,
          hiddenNodeIdsRef.current,
        );
        syncFrozenCards();
      }
      syncVisibleNodeIds();
    }
  }, [fitWorkspaceCamera, initialWorkspaceId, syncFrozenCards, syncVisibleNodeIds]);

  const startDemoStreamsForWorkspace = useCallback(
    (wsId: string) => {
      // Only run preview streaming on an unmodified fresh initial demo dataset with no real model configured.
      if (
        !isFreshDemoSessionRef.current ||
        activeProfileRef.current !== null ||
        wsId !== "ws-hub-0" ||
        seededStreamWorkspacesRef.current.has(wsId)
      ) {
        return;
      }
      seededStreamWorkspacesRef.current.add(wsId);
      const bundle = workspaceContentRef.current[wsId];
      const initialDemoBundle = initialData.workspaceContent[wsId];
      if (!bundle || !initialDemoBundle) {
        return;
      }
      const initialContentById = new Map<string, string>();
      for (const n of initialDemoBundle.nodes) {
        initialContentById.set(n.id, n.content);
      }
      const targetIds = ["B", "C"];
      const textsToStream = new Map<string, string>();
      for (const node of bundle.nodes) {
        if (
          node.kind === "ai_branch" &&
          targetIds.includes(node.id) &&
          node.content.length > 0 &&
          node.content === initialContentById.get(node.id)
        ) {
          textsToStream.set(node.id, node.content);
        }
      }
      if (textsToStream.size === 0) {
        return;
      }
      setWorkspaceContent((prev) => {
        const current = prev[wsId];
        if (!current) return prev;
        return {
          ...prev,
          [wsId]: {
            ...current,
            nodes: current.nodes.map((node) => {
              if (node.kind === "ai_branch" && textsToStream.has(node.id)) {
                return {
                  ...node,
                  content: "",
                  aiMeta: { ...node.aiMeta, status: "streaming" },
                };
              }
              return node;
            }),
          },
        };
      });
      for (const [nodeId, fullText] of textsToStream.entries()) {
        demoPreviewStreamNodeIdsRef.current.add(nodeId);
        streamEngineRef.current.start(nodeId, fullText);
      }
    },
    [initialData.workspaceContent],
  );

  const enterWorkspace = useCallback(
    (wsId: string, options?: { readonly zoomed?: boolean }) => {
      const now = performance.now();
      cameraFlyRef.current = null;
      cancelAtlasPendingClick();
      cancelAllTouches();
      finishCardDragRef.current?.(false);
      flushActiveNodeEditor();
      cleanupOrPromoteTransientNode(activeWorkspaceIdRef.current);
      if (editingAtlasSummaryIdRef.current !== null) {
        editingAtlasSummaryIdRef.current = null;
        setEditingAtlasSummaryId(null);
      }
      const isReversingSame =
        portalRef.current.getMode() === "exiting" && portalRef.current.getActiveNodeId() === wsId;

      hoveredCardIdsRef.current.clear();
      focusedCardIdsRef.current.clear();
      openCardMenuIdsRef.current.clear();
      canvasEditingNodeIdRef.current = null;
      setCanvasEditingNodeId(null);
      collapseExpandedNode();
      collapsedCardSizesRef.current.clear();
      setLossyConversionNodeId(null);
      selectedNodeIdRef.current = null;
      setSelectedNodeId(null);
      lastUserCanvasInteractionAtRef.current = 0;
      if (offscreenPillTimerRef.current !== null) {
        clearTimeout(offscreenPillTimerRef.current);
        offscreenPillTimerRef.current = null;
      }
      setOffscreenChangePill(null);

      // Owner Final Decision #1: Brand-new workspaces default to opening "chat" view (input focused, starter chips).
      // Existing workspaces restore their last open/closed & mode state (initial demo load stays closed).
      const isNewlyCreatedWs = newlyCreatedWorkspaceIdsRef.current.has(wsId);
      if (isNewlyCreatedWs) {
        newlyCreatedWorkspaceIdsRef.current.delete(wsId);
        const chatState: RightPanelState = {
          open: true,
          mode: "chat",
          nodeId: null,
          activeTab: "detail",
          detailEditing: "none",
        };
        rightPanelRef.current = chatState;
        setRightPanel(chatState);
        savedWorkspacePanelStateRef.current.set(wsId, { open: true, mode: "chat", nodeId: null });
        persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
        setBrainstormSessionActiveByWs((prev) => (prev[wsId] ? prev : { ...prev, [wsId]: true }));
        requestChatAutoFocus(wsId);
        if (isMobileViewportRef.current) {
          mobileSheetSnapRef.current = "half";
          setMobileSheetSnap("half");
        }
      } else {
        const remembered = savedWorkspacePanelStateRef.current.get(wsId);
        if (remembered?.open) {
          const bundleNodes = workspaceContentRef.current[wsId]?.nodes ?? [];
          const validCardId =
            remembered.nodeId &&
            bundleNodes.some((n) => n.id === remembered.nodeId && n.deletedAt === null)
              ? remembered.nodeId
              : null;
          if (remembered.mode === "chat") {
            const restored: RightPanelState = {
              open: true,
              mode: "chat",
              nodeId: validCardId,
              activeTab: "detail",
              detailEditing: "none",
            };
            rightPanelRef.current = restored;
            setRightPanel(restored);
            setBrainstormSessionActiveByWs((prev) =>
              prev[wsId] ? prev : { ...prev, [wsId]: true },
            );
            requestChatAutoFocus(wsId);
            if (isMobileViewportRef.current) {
              mobileSheetSnapRef.current = "half";
              setMobileSheetSnap("half");
            }
          } else if (validCardId) {
            const restored: RightPanelState = {
              open: true,
              mode: "card",
              nodeId: validCardId,
              activeTab: "detail",
              detailEditing: "none",
            };
            rightPanelRef.current = restored;
            setRightPanel(restored);
            clearChatAutoFocus();
          } else {
            rightPanelRef.current = CLOSED_RIGHT_PANEL;
            setRightPanel(CLOSED_RIGHT_PANEL);
            clearChatAutoFocus();
          }
        } else {
          rightPanelRef.current = CLOSED_RIGHT_PANEL;
          setRightPanel(CLOSED_RIGHT_PANEL);
          clearChatAutoFocus();
        }
      }
      void reloadWorkspaceChatMessagesRef.current?.(wsId);
      setDockMenuOpen(false);
      handleHoverGroup(null);
      cancelActiveEdgeLink();
      clearTouchConnectMode();
      clearLongPressActionTarget();
      clearHoveredEdgeOverlay();
      hideUndoToast();
      wsPhysicsRef.current.clearFrozenCooldowns();
      clearActiveSelection(now);

      diveCtrlRef.current.recordPreDive(wsId, atlasCamRef.current);

      sessionCreatedNodeIdsRef.current.clear();
      setActiveWorkspaceId(wsId);
      activeWorkspaceIdRef.current = wsId;
      if (!isReversingSame) {
        fitWorkspaceCamera(wsId);
      }
      startDemoStreamsForWorkspace(wsId);

      domMountedRef.current = true;
      setDomMounted(true);
      farZoomIdleSinceMsRef.current = null;
      overPullCtrlRef.current.reset();
      if (overPullRef.current) {
        overPullRef.current.style.opacity = "0";
      }
      lastOverPullOpacityRef.current = 0;

      const bundle = workspaceContentRef.current[wsId];
      if (bundle) {
        const { width, height } = viewportSizeRef.current;
        readingCardIdRef.current = findReadingCardId(
          bundle.nodes,
          cardHeightsRef.current,
          wsCamRef.current,
          width,
          height,
          hiddenNodeIdsRef.current,
        );
        syncFrozenCards();
      }
      syncVisibleNodeIds();

      portalRef.current.startEnter(
        wsId,
        now,
        options?.zoomed ? { initialVelocity: 2, skipPress: true } : undefined,
      );
      setUiMode(portalRef.current.getMode());
      viewportMemoryRef.current.recordLocation("workspace", wsId);
      scheduleCurrentCameraSave("workspace", wsId);
    },
    [
      cancelActiveEdgeLink,
      cancelAllTouches,
      cancelAtlasPendingClick,
      cleanupOrPromoteTransientNode,
      clearActiveSelection,
      clearChatAutoFocus,
      clearHoveredEdgeOverlay,
      clearLongPressActionTarget,
      clearTouchConnectMode,
      fitWorkspaceCamera,
      flushActiveNodeEditor,
      handleHoverGroup,
      hideUndoToast,
      requestChatAutoFocus,
      scheduleCurrentCameraSave,
      startDemoStreamsForWorkspace,
      syncFrozenCards,
      syncVisibleNodeIds,
      collapseExpandedNode,
    ],
  );

  const exitWorkspace = useCallback(() => {
    if (!clearingLocalDataRef.current) {
      unifiedPanelHandleRef.current?.flush();
    }
    const now = performance.now();
    cancelAllTouches();
    finishCardDragRef.current?.(false);
    cameraFlyRef.current = null;
    pendingSearchJumpRef.current = null;
    const wsId = activeWorkspaceIdRef.current;
    if (wsId) {
      savedCamerasRef.current.set(wsId, { ...wsCamRef.current });
      savedCameraPinnedRef.current.set(wsId, wsLeftPinnedOffsetActiveRef.current);
      viewportMemoryRef.current.scheduleCameraSave(
        { mode: "workspace", workspaceId: wsId },
        {
          tx: wsCamRef.current.x,
          ty: wsCamRef.current.y,
          zoom: wsCamRef.current.zoom,
          leftSidebarPinned: wsLeftPinnedOffsetActiveRef.current,
        },
      );
      savedWorkspacePanelStateRef.current.set(wsId, {
        open: rightPanelRef.current.open,
        mode: rightPanelRef.current.mode,
        nodeId: rightPanelRef.current.nodeId,
      });
      persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
      flushActiveNodeEditor();
      cleanupOrPromoteTransientNode(wsId);
    }
    if (offscreenPillTimerRef.current !== null) {
      clearTimeout(offscreenPillTimerRef.current);
      offscreenPillTimerRef.current = null;
    }
    if (expandCollapseTimerRef.current !== null) {
      window.clearTimeout(expandCollapseTimerRef.current);
      expandCollapseTimerRef.current = null;
    }
    expandStateMachineRef.current.collapse();
    expandedNodeIdRef.current = null;
    setExpandedNodeId(null);
    collapsedCardSizesRef.current.clear();
    setOffscreenChangePill(null);
    canvasEditingNodeIdRef.current = null;
    setCanvasEditingNodeId(null);
    rightPanelRef.current = CLOSED_RIGHT_PANEL;
    setRightPanel(CLOSED_RIGHT_PANEL);
    panelInputFocusedRef.current = false;
    setPanelInputFocused(false);
    setChatMentionOpen(false);
    setChatContextPopoverOpen(false);
    setPreviewTargetNodeIds((prev) => (prev.size === 0 ? prev : new Set()));
    setChatJumpRequest(null);
    clearChatAutoFocus();
    setLossyConversionNodeId(null);
    hoveredCardIdsRef.current.clear();
    focusedCardIdsRef.current.clear();
    openCardMenuIdsRef.current.clear();
    selectedNodeIdRef.current = null;
    setSelectedNodeId(null);
    setDockMenuOpen(false);
    handleHoverGroup(null);
    cancelActiveEdgeLink();
    clearTouchConnectMode();
    clearLongPressActionTarget();
    clearHoveredEdgeOverlay();
    hideUndoToast();
    readingCardIdRef.current = null;
    clearActiveSelection(now);

    overPullCtrlRef.current.reset();
    if (overPullRef.current) {
      overPullRef.current.style.opacity = "0";
    }
    lastOverPullOpacityRef.current = 0;

    // P1-2: Immediately cap Atlas zoom <= 1.4 BEFORE Home Atlas becomes visible during exit
    // so there is zero sudden visual snap from 2.5x down to 1.4x on the final frame.
    const returningRect = wsId ? (getAtlasCardRects().find((r) => r.id === wsId) ?? null) : null;
    diveCtrlRef.current.applyReturnCameraCap(atlasCamRef.current, returningRect);
    const nowPinned = leftSidebarOpenRef.current && leftSidebarPinnedRef.current;
    if (atlasLeftPinnedOffsetActiveRef.current !== nowPinned) {
      atlasCamRef.current.x += nowPinned ? LEFT_SIDEBAR_PIN_SHIFT_PX : -LEFT_SIDEBAR_PIN_SHIFT_PX;
      atlasLeftPinnedOffsetActiveRef.current = nowPinned;
    }
    if (atlasWorldRef.current) {
      const cam = atlasCamRef.current;
      atlasWorldRef.current.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
    }

    portalRef.current.startExit();
    setUiMode(portalRef.current.getMode());
    if (!clearingLocalDataRef.current) {
      viewportMemoryRef.current.recordLocation("atlas", null);
    }
  }, [
    cancelActiveEdgeLink,
    cancelAllTouches,
    cleanupOrPromoteTransientNode,
    clearActiveSelection,
    clearChatAutoFocus,
    clearHoveredEdgeOverlay,
    clearLongPressActionTarget,
    clearTouchConnectMode,
    flushActiveNodeEditor,
    getAtlasCardRects,
    handleHoverGroup,
    hideUndoToast,
  ]);

  // ===== Concurrent Mock Stream Loop =====
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (streamEngineRef.current.activeCount() === 0) {
        return;
      }
      const updates = streamEngineRef.current.tick();
      if (updates.length === 0) {
        return;
      }
      const updateMap = new Map(updates.map((u) => [u.nodeId, u]));
      const clock = formatCurrentClock();
      const nowMs = Date.now();

      const completedNodesToPersist: CanvasNode[] = [];
      const completedTableIds: string[] = [];
      const tableErrorsToSet: Record<string, string> = {};
      const tableErrorsToClear: string[] = [];
      for (const upd of updates) {
        if (upd.completed && upd.streamMode === "table") {
          completedTableIds.push(upd.nodeId);
          streamingTableNodeIdsRef.current.delete(upd.nodeId);
        }
      }
      for (const bundle of Object.values(workspaceContentRef.current)) {
        for (const node of bundle.nodes) {
          const upd = updateMap.get(node.id);
          if (!upd?.completed) continue;
          if (upd.streamMode === "table") {
            if (node.kind !== "table") continue;
            if (
              upd.table &&
              isTableData(upd.table) &&
              isValidTableJson(JSON.stringify(upd.table))
            ) {
              tableErrorsToClear.push(node.id);
              completedNodesToPersist.push({
                ...node,
                table: upd.table,
                content: serializeTableToMarkdown(upd.table),
                summary: summarizeTableData(upd.table),
                updatedAt: nowMs,
              });
            } else if (upd.errorMessage) {
              tableErrorsToSet[node.id] = upd.errorMessage;
            }
            continue;
          }
          if (!isNoteLikeKind(node.kind)) continue;
          if (demoPreviewStreamNodeIdsRef.current.delete(node.id)) {
            continue;
          }
          const baseMeta: AiNodeMeta = node.aiMeta ?? {
            providerId: "mock-local",
            model: "Demo",
            status: "completed",
            timestampLabel: clock,
          };
          const preserveManual = baseMeta.keyPointsSource === "manual";
          completedNodesToPersist.push({
            ...node,
            content: upd.content,
            summary: deriveSummary(upd.content || node.prompt || node.title),
            updatedAt: nowMs,
            aiMeta: {
              ...baseMeta,
              status: "completed" as const,
              timestampLabel: clock,
              ...(!preserveManual && upd.keyPoints !== undefined
                ? {
                    keyPoints: [...upd.keyPoints],
                    ...(upd.keyPointsSource !== undefined
                      ? { keyPointsSource: upd.keyPointsSource }
                      : {}),
                  }
                : {}),
            },
          });
        }
      }

      if (completedTableIds.length > 0) {
        setStreamingTableNodeIds((prev) => {
          const next = new Set(prev);
          let removed = false;
          for (const id of completedTableIds) {
            if (next.delete(id)) removed = true;
          }
          return removed ? next : prev;
        });
      }
      if (Object.keys(tableErrorsToSet).length > 0 || tableErrorsToClear.length > 0) {
        setTableAiErrorByNodeId((prev) => {
          const next = { ...prev };
          for (const id of tableErrorsToClear) {
            delete next[id];
          }
          for (const [id, msg] of Object.entries(tableErrorsToSet)) {
            next[id] = msg;
          }
          return next;
        });
      }

      const applyUpdates = (
        prev: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }>,
      ): Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }> => {
        let changed = false;
        const next: typeof prev = { ...prev };
        for (const [wsId, bundle] of Object.entries(prev)) {
          let wsChanged = false;
          const nextNodes = bundle.nodes.map((node) => {
            const upd = updateMap.get(node.id);
            if (!upd) return node;
            if (upd.streamMode === "table") {
              if (node.kind !== "table") return node;
              if (
                !upd.table ||
                !isTableData(upd.table) ||
                !isValidTableJson(JSON.stringify(upd.table))
              ) {
                return node;
              }
              wsChanged = true;
              return {
                ...node,
                table: upd.table,
                content: serializeTableToMarkdown(upd.table),
                summary: summarizeTableData(upd.table),
                updatedAt: nowMs,
              };
            }
            if (!isNoteLikeKind(node.kind)) return node;
            wsChanged = true;
            const baseMeta: AiNodeMeta = node.aiMeta ?? {
              providerId: "mock-local",
              model: "Demo",
              status: "streaming",
              timestampLabel: "生成中",
            };
            const preserveManual = baseMeta.keyPointsSource === "manual";
            return {
              ...node,
              content: upd.content,
              summary: upd.completed
                ? deriveSummary(upd.content || node.prompt || node.title)
                : node.summary,
              updatedAt: nowMs,
              aiMeta: {
                ...baseMeta,
                status: upd.completed ? ("completed" as const) : ("streaming" as const),
                timestampLabel: upd.completed ? clock : baseMeta.timestampLabel,
                ...(!preserveManual && upd.keyPoints !== undefined
                  ? {
                      keyPoints: [...upd.keyPoints],
                      ...(upd.keyPointsSource !== undefined
                        ? { keyPointsSource: upd.keyPointsSource }
                        : {}),
                    }
                  : {}),
              },
            };
          });
          if (wsChanged) {
            changed = true;
            next[wsId] = { ...bundle, nodes: nextNodes };
          }
        }
        return changed ? next : prev;
      };

      workspaceContentRef.current = applyUpdates(workspaceContentRef.current);
      setWorkspaceContent(applyUpdates);

      if (updates.some((u) => u.completed)) {
        localMutationSeqRef.current += 1;
      }

      for (const completed of completedNodesToPersist) {
        localMutationSeqRef.current += 1;
        void persistNodeToStorage(completed);
        const invalidatedChildIds =
          pendingInvalidatedAnchorChildrenRef.current.get(completed.id) ?? [];
        pendingInvalidatedAnchorChildrenRef.current.delete(completed.id);
        if (invalidatedChildIds.length > 0) {
          const idSet = new Set(invalidatedChildIds);
          for (const bundle of Object.values(workspaceContentRef.current)) {
            for (const node of bundle.nodes) {
              if (idSet.has(node.id)) {
                void persistNodeToStorage(node);
              }
            }
          }
        }
      }
    }, 45);

    return () => window.clearInterval(timer);
  }, [persistNodeToStorage]);

  // ===== Canvas Initialization, Resize & 60fps Imperative RAF Loop =====
  useEffect(() => {
    const atlasCanvas = atlasCanvasRef.current;
    const wsCanvas = wsCanvasRef.current;
    if (!atlasCanvas || !wsCanvas) {
      return;
    }

    const resolvedTheme = resolveTheme(themeRef.current);
    const atlasRenderer = new Canvas2DRenderer(atlasCanvas, resolvedTheme);
    const wsRenderer = new Canvas2DRenderer(wsCanvas, resolvedTheme);
    atlasRendererRef.current = atlasRenderer;
    wsRendererRef.current = wsRenderer;

    const handleResize = () => {
      const width = window.innerWidth || 1280;
      const height = window.innerHeight || 800;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      viewportSizeRef.current = { width, height };
      setIsTabletViewport(width >= 768 && width < RIGHT_PANEL_RESIZE_MIN_VIEWPORT_PX);
      syncRightPanelCssWidthVar(width, customRightPanelWidthPxRef.current);
      for (const canvas of [atlasCanvas, wsCanvas]) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      atlasRenderer.resize(width, height, dpr);
      wsRenderer.resize(width, height, dpr);
      syncVisibleNodeIds();
    };

    handleResize();
    if (viewportMemoryRef.current.hasRestoredAtlasCamera()) {
      const restoredAtlas = viewportMemoryRef.current.initialMemory?.atlasCamera;
      if (restoredAtlas) {
        const restoredCam = viewportSnapshotToCameraState(restoredAtlas);
        const pinCompensation = restoredAtlas.leftSidebarPinned ? -LEFT_SIDEBAR_PIN_SHIFT_PX : 0;
        atlasCamRef.current = {
          ...restoredCam,
          x: restoredCam.x + pinCompensation,
          vx: 0,
          vy: 0,
        };
        atlasLeftPinnedOffsetActiveRef.current = false;
        mobileAtlasCenteredRef.current = true;
      }
    } else if (isMobileViewportRef.current || viewportSizeRef.current.width < 768) {
      const activeWorkspaces = workspacesRef.current.filter((ws) => ws.deletedAt === null);
      if (activeWorkspaces.length > 0) {
        mobileAtlasCenteredRef.current = true;
        const mostRecent = activeWorkspaces.reduce((best, candidate) =>
          candidate.updatedAt > best.updatedAt ? candidate : best,
        );
        const w = viewportSizeRef.current.width;
        const h = viewportSizeRef.current.height;
        const cardW = Math.min(248, Math.max(160, Math.round(w * 0.64)));
        const cardH = estimateDocCardHeight(mostRecent.summary);
        atlasCamRef.current.zoom = MOBILE_ATLAS_INITIAL_ZOOM;
        atlasCamRef.current.x = w / 2 - (mostRecent.x + cardW / 2) * MOBILE_ATLAS_INITIAL_ZOOM;
        atlasCamRef.current.y = h / 2 - (mostRecent.y + cardH / 2) * MOBILE_ATLAS_INITIAL_ZOOM;
      } else {
        atlasCamRef.current.zoom = MOBILE_ATLAS_INITIAL_ZOOM;
        atlasCamRef.current.x = viewportSizeRef.current.width / 2;
        atlasCamRef.current.y = viewportSizeRef.current.height / 2;
      }
    } else {
      atlasCamRef.current.x = viewportSizeRef.current.width / 2;
      atlasCamRef.current.y = viewportSizeRef.current.height / 2;
    }
    window.addEventListener("resize", handleResize);

    let rafId = 0;
    let lastTime = performance.now();
    let prevMode: PortalMode = portalRef.current.getMode();

    const setHotElementClass = (board: "atlas" | "workspace", cardId: string | null) => {
      const map = board === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
      for (const [id, el] of map.entries()) {
        el.classList.toggle("is-edge-hot", id === cardId);
      }
    };

    const frame = () => {
      const nowMs = performance.now();
      const dtSec = Math.min(
        MOTION_TOKENS.network.maxDtSec,
        Math.max(0.001, (nowMs - lastTime) / 1000),
      );
      lastTime = nowMs;
      const nowSec = nowMs / 1000;
      const { width, height } = viewportSizeRef.current;

      // Prune expired fading edge ghosts
      if (fadingEdgesRef.current.length > 0) {
        fadingEdgesRef.current = fadingEdgesRef.current.filter(
          (g) => nowMs - g.startedAtMs < EDGE_CONNECT_METRICS.fadeOutMs,
        );
      }
      for (const [id, bornAt] of bornEdgesRef.current.entries()) {
        if (nowMs - bornAt > EDGE_CONNECT_METRICS.drawInMs + EDGE_LABEL_FADE_IN_MS + 50) {
          bornEdgesRef.current.delete(id);
        }
      }

      // 1. Step Portal Flip transition
      const portal = portalRef.current;
      const stepRes = portal.step(dtSec, nowMs);
      const activeNodeId = portal.getActiveNodeId();

      // P1-2: Start 300ms post-dive pinch lock when entering child workspace lands
      if (stepRes.justEnteredNodeId) {
        diveCtrlRef.current.suppressPinchUntil(nowMs + EDGE_CONNECT_METRICS.divePostCommitIgnoreMs);
        // P1-3: Cross-workspace SearchBar jump waits until portal landing before starting camera fly + pulse
        const pendingJump = pendingSearchJumpRef.current;
        if (pendingJump && pendingJump.workspaceId === stepRes.justEnteredNodeId) {
          pendingSearchJumpRef.current = null;
          flyToWorkspaceNodeRef.current?.(pendingJump.workspaceId, pendingJump.nodeId);
        }
      }

      if (stepRes.mode !== prevMode) {
        prevMode = stepRes.mode;
        setUiMode(stepRes.mode);
        if (stepRes.mode === "atlas" && pendingAtlasJumpRef.current !== null) {
          const targetWsId = pendingAtlasJumpRef.current;
          pendingAtlasJumpRef.current = null;
          flyToAtlasWorkspaceRef.current?.(targetWsId);
        }
      }

      // P2-4: Update ?lab=1 zoom readout imperatively ONLY when formatted text changes
      if (labZoomReadoutRef.current) {
        const activeZoom =
          stepRes.mode === "atlas" || stepRes.mode === "exiting"
            ? atlasCamRef.current.zoom
            : wsCamRef.current.zoom;
        const nextText = `${Math.round(sanitizeZoom(activeZoom, 1) * 100)}%`;
        if (nextText !== lastLabZoomTextRef.current) {
          lastLabZoomTextRef.current = nextText;
          labZoomReadoutRef.current.textContent = nextText;
        }
      }

      // Compute document card screen rect for rounded-rect portal expansion (Spec §3.1)
      const atlasRectsPre = getAtlasCardRects();
      const targetCardRect = activeNodeId
        ? (atlasRectsPre.find((r) => r.id === activeNodeId) ?? null)
        : null;
      const anchorScreen = targetCardRect
        ? { x: targetCardRect.x + targetCardRect.w / 2, y: targetCardRect.y + targetCardRect.h / 2 }
        : { x: width / 2, y: height / 2 };

      const visual = portal.computeVisualState(
        anchorScreen.x,
        anchorScreen.y,
        12,
        width,
        height,
        targetCardRect ?? undefined,
      );

      // Apply layer transforms imperatively (cleared completely when settled!)
      const atlasLayer = atlasLayerRef.current;
      const wsLayer = workspaceLayerRef.current;
      if (atlasLayer) {
        atlasLayer.style.visibility = visual.atlasVisible ? "visible" : "hidden";
        atlasLayer.style.opacity = String(visual.atlasOpacity);
        if (visual.clearTransforms) {
          atlasLayer.style.transform = "";
          atlasLayer.style.transformOrigin = "";
        } else {
          atlasLayer.style.transformOrigin = visual.transformOrigin;
          atlasLayer.style.transform =
            visual.atlasRotateYDeg !== 0 ? `rotateY(${visual.atlasRotateYDeg.toFixed(2)}deg)` : "";
        }
      }
      if (wsLayer) {
        wsLayer.style.display = visual.workspaceVisible ? "block" : "none";
        wsLayer.style.opacity = String(visual.workspaceOpacity);
        wsLayer.style.pointerEvents = visual.mode === "workspace" ? "auto" : "none";
        if (visual.clearTransforms) {
          wsLayer.style.transform = "";
          wsLayer.style.clipPath = "";
          wsLayer.style.transformOrigin = "";
        } else {
          wsLayer.style.transformOrigin = visual.transformOrigin;
          wsLayer.style.clipPath = visual.portalClipPath;
          const parts: string[] = [];
          if (visual.workspaceRotateYDeg !== 0) {
            parts.push(`rotateY(${visual.workspaceRotateYDeg.toFixed(2)}deg)`);
          }
          if (visual.workspaceScale !== 1) {
            parts.push(`scale(${visual.workspaceScale.toFixed(4)})`);
          }
          wsLayer.style.transform = parts.join(" ");
        }
      }

      const ptr = pointerStateRef.current;
      const activeBoard: "atlas" | "workspace" | null =
        visual.mode === "atlas" ? "atlas" : visual.mode === "workspace" ? "workspace" : null;
      const hotspotSuppressed =
        activeBoard === null ||
        nowMs - lastWheelAtMsRef.current < EDGE_CONNECT_METRICS.wheelSuppressMs ||
        settingsTabRef.current !== null ||
        dockMenuOpenRef.current ||
        searchOpenRef.current ||
        openCardMenuIdsRef.current.size > 0 ||
        ptr.overQuickDelete ||
        atlasDragRef.current !== null ||
        atlasPanRef.current !== null ||
        cardDragRef.current !== null ||
        wsPanRef.current !== null ||
        touchCtrlRef.current.isActive() ||
        connectingFromRef.current !== null;

      // Step imperative smooth camera fly (SearchBar / jump navigation — ZERO per-frame React setState)
      if (cameraFlyRef.current) {
        const fly = cameraFlyRef.current;
        const targetCam = fly.board === "atlas" ? atlasCamRef.current : wsCamRef.current;
        if (reducedMotionRef.current) {
          targetCam.x = fly.tx;
          targetCam.y = fly.ty;
          targetCam.zoom = fly.tz;
          targetCam.vx = 0;
          targetCam.vy = 0;
          const arrivedCb = fly.onArrived;
          cameraFlyRef.current = null;
          arrivedCb?.();
        } else {
          const alpha = 1 - Math.exp(-dtSec / 0.09);
          targetCam.x = lerp(targetCam.x, fly.tx, alpha);
          targetCam.y = lerp(targetCam.y, fly.ty, alpha);
          targetCam.zoom = lerp(targetCam.zoom, fly.tz, alpha);
          targetCam.vx = 0;
          targetCam.vy = 0;
          if (
            Math.abs(targetCam.x - fly.tx) < 0.5 &&
            Math.abs(targetCam.y - fly.ty) < 0.5 &&
            Math.abs(targetCam.zoom - fly.tz) < 0.002
          ) {
            targetCam.x = fly.tx;
            targetCam.y = fly.ty;
            targetCam.zoom = fly.tz;
            const arrivedCb = fly.onArrived;
            cameraFlyRef.current = null;
            arrivedCb?.();
          }
        }
      }

      // 2. Render Home Atlas Plan B (floating document cards + unified binary edges)
      if (visual.atlasVisible) {
        if (!atlasPanRef.current && !touchCtrlRef.current.isActive()) {
          stepCameraInertia(atlasCamRef.current, dtSec);
        }

        // Step Zoom-to-Dive early-release rebound back to 1.8 (Spec §3.2)
        if (visual.mode === "atlas") {
          const diveTargetId = diveCtrlRef.current.getTargetCardId();
          const diveTargetRect = diveTargetId
            ? (atlasRectsPre.find((r) => r.id === diveTargetId) ?? null)
            : null;
          diveCtrlRef.current.stepRebound(atlasCamRef.current, diveTargetRect, dtSec, nowMs);
        }

        // Step Atlas dropped-card overlap-avoidance glide (avoid spring k=210, c=29, no overshoot)
        for (const [wsId, glide] of docCardGlideRef.current.entries()) {
          const ax =
            -MOTION_TOKENS.springs.avoid.k * (glide.x - glide.tx) -
            MOTION_TOKENS.springs.avoid.c * glide.vx;
          const ay =
            -MOTION_TOKENS.springs.avoid.k * (glide.y - glide.ty) -
            MOTION_TOKENS.springs.avoid.c * glide.vy;
          glide.vx += ax * dtSec;
          glide.vy += ay * dtSec;
          glide.x += glide.vx * dtSec;
          glide.y += glide.vy * dtSec;
          const el = docCardElementsRef.current.get(wsId);
          if (el) {
            el.style.left = `${glide.x}px`;
            el.style.top = `${glide.y}px`;
          }
          if (
            Math.hypot(glide.x - glide.tx, glide.y - glide.ty) < 0.35 &&
            Math.hypot(glide.vx, glide.vy) < 1
          ) {
            docCardGlideRef.current.delete(wsId);
            if (el) {
              el.style.left = `${glide.tx}px`;
              el.style.top = `${glide.ty}px`;
            }
          }
        }

        const atlasWorldEl = atlasWorldRef.current;
        if (atlasWorldEl) {
          const cam = atlasCamRef.current;
          atlasWorldEl.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
        }
        if (visual.mode === "atlas" && viewportMemoryRef.current.isInitialRestoreHandled()) {
          scheduleCurrentCameraSave("atlas");
        }

        const diveQ =
          visual.mode === "atlas" ? diveCtrlRef.current.getStretchQ(atlasCamRef.current.zoom) : 0;
        const diveTargetId = diveCtrlRef.current.getTargetCardId();
        const interactionFrozen =
          edgeLinkRef.current !== null ||
          atlasDragRef.current !== null ||
          atlasPanRef.current !== null ||
          touchCtrlRef.current.isActive() ||
          diveQ > 0;
        const currentResolvedTheme = resolveTheme(themeRef.current);

        // Update quiet 1.5px breathing float, continuous 0.60..0.85 Atlas LOD morph & Zoom-to-Dive feedback imperatively
        const atlasZoomNow = sanitizeZoom(atlasCamRef.current.zoom, 1);
        if (Math.abs(atlasZoomNow - lastAtlasZoomRef.current) > 1e-4) {
          atlasZoomLastChangedAtMsRef.current = nowMs;
        }
        const prevAtlasMode = atlasInteractionModeRef.current;
        const nextAtlasMode = stepAtlasInteractionMode(prevAtlasMode, atlasZoomNow);
        atlasInteractionModeRef.current = nextAtlasMode;
        if (nextAtlasMode !== prevAtlasMode) {
          setAtlasDotMode(nextAtlasMode === "dot");
        }
        // Designer §5: Zooming below dot threshold (0.60) while editing an Atlas card auto-saves & exits
        // (desktop inline editor only — never close mobile fullscreen Atlas edit sheet!).
        if (
          !isMobileViewportRef.current &&
          atlasZoomNow < ATLAS_LOD_METRICS.dotMaxZoom &&
          (editingAtlasSummaryIdRef.current !== null || draftWorkspaceRef.current !== null) &&
          !atlasZoomCommitQueuedRef.current
        ) {
          atlasZoomCommitQueuedRef.current = true;
          queueMicrotask(() => {
            atlasZoomCommitQueuedRef.current = false;
            if (editingAtlasSummaryIdRef.current !== null) {
              handleCommitAtlasSummaryEditRef.current?.();
            }
            if (draftWorkspaceRef.current !== null) {
              handleCommitDraftWorkspaceRef.current?.();
            }
          });
        }
        const atlasLodVisual = computeAtlasLodVisual(atlasZoomNow, fontScaleRef.current);
        const { minWidth: fallbackDocWidth } = computeAtlasDocWidthBounds(fontScaleRef.current);
        // P1-1: Strictly driven by hysteresis state `nextAtlasMode === "dot"` (NEVER `frameProgress < 0.5`)!
        const isDotModeInteractive = nextAtlasMode === "dot";
        const atlasLabelObstacles: RectBox[] = [];
        const dotLabelCandidates: DotLabelCandidate[] = [];

        const wsList = workspacesRef.current;
        for (let i = 0; i < wsList.length; i += 1) {
          const ws = wsList[i];
          if (!ws) continue;
          const el = docCardElementsRef.current.get(ws.id);
          if (!el) continue;

          const size = docCardSizesRef.current.get(ws.id);
          const baseW = size?.width ?? fallbackDocWidth;
          const baseH = size?.height ?? estimateDocCardHeight(ws.summary);
          const cardW = baseW * atlasZoomNow;
          const cardH = baseH * atlasZoomNow;
          const screenPos = worldToScreen(atlasCamRef.current, ws.x, ws.y);
          const prevDrift = docCardDriftYRef.current.get(ws.id) ?? 0;
          const nextDrift = computeDocCardDriftY({
            cardId: ws.id,
            cardIndex: i,
            cardCenterX: screenPos.x + cardW / 2,
            cardCenterY: screenPos.y + cardH / 2,
            cardWidthPx: cardW,
            pointerX: ptr.x,
            pointerY: ptr.y,
            pointerInside: ptr.inside,
            nowSec,
            currentDriftY: prevDrift,
            reducedMotion: reducedMotionRef.current,
            interactionFrozen:
              interactionFrozen ||
              !atlasFloatEnabledRef.current ||
              editingAtlasSummaryIdRef.current === ws.id,
          });
          docCardDriftYRef.current.set(ws.id, nextDrift);

          const isPressed = atlasPressedIdRef.current === ws.id;
          const activeAtlasTouchDrag =
            touchCardDragRef.current?.board === "atlas" &&
            touchCardDragRef.current.moved &&
            touchCardDragRef.current.cardId === ws.id
              ? touchCardDragRef.current
              : null;
          if (activeAtlasTouchDrag) {
            el.style.transform = `translate3d(${activeAtlasTouchDrag.currentDx.toFixed(2)}px, ${activeAtlasTouchDrag.currentDy.toFixed(2)}px, 0) scale(1.03)`;
          } else if (isPressed) {
            el.style.transform =
              nextDrift !== 0
                ? `translateY(${nextDrift.toFixed(2)}px) scale(${ATLAS_LOD_METRICS.pressScaleFeedback})`
                : `scale(${ATLAS_LOD_METRICS.pressScaleFeedback})`;
          } else {
            el.style.transform = nextDrift !== 0 ? `translateY(${nextDrift.toFixed(2)}px)` : "";
          }

          // Continuous 0.60..0.85 Atlas LOD visual morph (imperative, ZERO per-frame React setState!)
          const morph = computeAtlasCardMorph({
            id: ws.id,
            title: ws.title,
            worldX: activeAtlasTouchDrag ? activeAtlasTouchDrag.currentWorldX : ws.x,
            worldY: (activeAtlasTouchDrag ? activeAtlasTouchDrag.currentWorldY : ws.y) + nextDrift,
            baseWidth: baseW,
            baseHeight: baseH,
            camera: atlasCamRef.current,
            visual: atlasLodVisual,
          });
          if (isDotModeInteractive) {
            atlasLabelObstacles.push(morph.titleObstacleRect);
            dotLabelCandidates.push({
              id: ws.id,
              updatedAt: ws.updatedAt,
              rect: morph.titleObstacleRect,
            });
          }

          el.dataset.atlasMode = nextAtlasMode;
          const morphingOrDot =
            atlasLodVisual.frameProgress < 0.999 || atlasLodVisual.infoProgress < 0.999;
          el.classList.toggle("is-dot-mode", isDotModeInteractive);

          // P2-1: Use cached Atlas card child DOM element references (ZERO per-frame querySelector!)
          const childEls = docCardChildElsRef.current.get(ws.id);
          const frameEl = childEls?.frameEl ?? null;
          const inkEl = childEls?.inkEl ?? null;
          const titleEl = childEls?.titleEl ?? null;
          const summaryEl = childEls?.summaryEl ?? null;
          const metaEl = childEls?.metaEl ?? null;
          const pgEl = childEls?.pgEl ?? null;

          if (frameEl) {
            if (morphingOrDot) {
              frameEl.style.left = `${morph.frameLocalX.toFixed(2)}px`;
              frameEl.style.top = `${morph.frameLocalY.toFixed(2)}px`;
              frameEl.style.width = `${morph.frameWidth.toFixed(2)}px`;
              frameEl.style.height = `${morph.frameHeight.toFixed(2)}px`;
              frameEl.style.right = "auto";
              frameEl.style.bottom = "auto";
              frameEl.style.borderRadius = `${morph.frameBorderRadius.toFixed(2)}px`;
            } else {
              frameEl.style.left = "";
              frameEl.style.top = "";
              frameEl.style.width = "";
              frameEl.style.height = "";
              frameEl.style.right = "";
              frameEl.style.bottom = "";
              frameEl.style.borderRadius = "";
            }
          }
          if (inkEl) {
            inkEl.style.opacity =
              morph.inkFillOpacity > 0.001 ? morph.inkFillOpacity.toFixed(3) : "0";
          }
          if (titleEl) {
            titleEl.style.fontSize =
              morph.titleFontSizeWorldPx > atlasLodVisual.baseTitleWorldPx + 0.01
                ? `${morph.titleFontSizeWorldPx.toFixed(2)}px`
                : "";
            if (isDotModeInteractive) {
              titleEl.style.left = `${morph.titleLocalX.toFixed(2)}px`;
              titleEl.style.top = `${morph.titleLocalY.toFixed(2)}px`;
            } else {
              titleEl.style.left = "";
              titleEl.style.top = "";
            }
          }
          if (summaryEl) {
            summaryEl.style.opacity = morph.infoOpacity < 0.999 ? morph.infoOpacity.toFixed(3) : "";
          }
          if (metaEl) {
            metaEl.style.opacity = morph.infoOpacity < 0.999 ? morph.infoOpacity.toFixed(3) : "";
          }

          const isDiveFocus = ws.id === diveTargetId && diveQ > 0;
          el.style.opacity = diveQ > 0 ? (isDiveFocus ? "1" : (1 - 0.6 * diveQ).toFixed(3)) : "";
          if (pgEl) {
            pgEl.style.transform = `scaleX(${isDiveFocus && visual.mode === "atlas" ? diveQ.toFixed(4) : "0"})`;
          }
          if (isDiveFocus && visual.mode === "atlas" && !el.classList.contains("is-edge-hot")) {
            el.style.boxShadow = `inset 0 0 0 ${(1 + diveQ).toFixed(2)}px ${currentResolvedTheme.inkAlpha(0.16 + 0.64 * diveQ)}`;
          } else {
            el.style.boxShadow = "";
          }
        }

        // P2-1: After zoom settles for 160ms in dot mode, greedily hide overlapping dot labels
        // ordered by updatedAt DESC while temporarily revealing any hovered dot's label.
        const dotZoomSettled =
          isDotModeInteractive && nowMs - atlasZoomLastChangedAtMsRef.current >= 160;
        const visibleDotLabels = dotZoomSettled
          ? computeVisibleDotLabelIds(dotLabelCandidates, hoveredAtlasIdRef.current)
          : null;
        for (const ws of wsList) {
          const titleEl = docCardChildElsRef.current.get(ws.id)?.titleEl;
          if (!titleEl) continue;
          titleEl.classList.toggle(
            "is-dot-label-hidden",
            visibleDotLabels !== null && !visibleDotLabels.has(ws.id),
          );
        }

        // Route Atlas edges using un-drifted base rects for side stability + static-frame cache + dot-mode label avoidance
        const atlasRects = getAtlasCardRects(true);
        const atlasBaseRects = getAtlasCardRects(false);
        const atlasCardsById = new Map<string, RectBox>();
        for (const r of atlasRects) {
          atlasCardsById.set(r.id, r);
        }
        const atlasBaseCardsById = new Map<string, RectBox>();
        for (const r of atlasBaseRects) {
          atlasBaseCardsById.set(r.id, r);
        }
        const atlasZooming =
          Math.abs(atlasZoomNow - lastAtlasZoomRef.current) > 1e-4 ||
          nowMs - lastWheelAtMsRef.current < 250;
        lastAtlasZoomRef.current = atlasZoomNow;

        const atlasEdgeInputs: RouteEdgeInput[] = workspaceLinksRef.current
          .filter((l) => l.deletedAt === null)
          .map((l) => ({
            id: l.id,
            sourceId: l.sourceWorkspaceId,
            targetId: l.targetWorkspaceId,
          }));
        const routedAtlas = routeEdgesBatch({
          cardsById: atlasCardsById,
          baseCardsById: atlasBaseCardsById,
          edges: atlasEdgeInputs,
          previousSides: previousEdgeSidesRef.current,
          draggingCardId: atlasDragRef.current?.moved
            ? atlasDragRef.current.workspaceId
            : touchCardDragRef.current?.board === "atlas" && touchCardDragRef.current.moved
              ? touchCardDragRef.current.cardId
              : null,
          preserveSidesHysteresis: atlasZooming,
          cache: atlasRoutingCacheRef.current,
          cornerMarginPx: isDotModeInteractive ? 0 : 8,
          extraObstacles: isDotModeInteractive ? atlasLabelObstacles : undefined,
        });
        for (const r of routedAtlas) {
          previousEdgeSidesRef.current.set(r.id, r.sides);
        }
        routedAtlasEdgesRef.current = routedAtlas;

        // Rubber-band curve if linking on Atlas
        let atlasRubber: RubberBandRenderState | null = null;
        if (edgeLinkRef.current && edgeLinkRef.current.board === "atlas") {
          const link = edgeLinkRef.current;
          const srcRect = atlasCardsById.get(link.sourceCardId);
          if (srcRect) {
            const z = sanitizeZoom(atlasCamRef.current.zoom, 1);
            const srcAnchor = {
              x: srcRect.x + link.localX * z,
              y: srcRect.y + link.localY * z,
              nx: link.nx,
              ny: link.ny,
            };
            const validSnap =
              link.targetContact && !link.targetDuplicate ? link.targetContact : null;
            const rb = buildRubberBandCurve(srcAnchor, ptr.x, ptr.y, validSnap, link.smoothedEnd);
            link.smoothedEnd = rb.smoothedSnapEnd;
            atlasRubber = { curve: rb.curve, endPoint: rb.endPoint };
            if (edgeAnchorElRef.current) {
              edgeAnchorElRef.current.style.display = "block";
              edgeAnchorElRef.current.style.left = `${srcAnchor.x}px`;
              edgeAnchorElRef.current.style.top = `${srcAnchor.y}px`;
            }
          }
        }

        atlasRenderer.renderAtlas({
          nowMs,
          camera: atlasCamRef.current,
          routedEdges: routedAtlas,
          hoveredEdgeId:
            hoveredEdgeRef.current?.board === "atlas" ? hoveredEdgeRef.current.edgeId : null,
          selectedEdgeId:
            selectedEdgeRef.current?.board === "atlas" ? selectedEdgeRef.current.edgeId : null,
          edgeOpacityMultiplier: 1 - 0.6 * diveQ,
          bornAtMsByEdgeId: bornEdgesRef.current,
          fadingEdges: fadingEdgesRef.current,
          rubberBand: atlasRubber,
          reducedMotion: reducedMotionRef.current,
        });
      }

      // 3. Render Child Workspace when visible
      if (visual.workspaceVisible) {
        if (!wsPanRef.current && !touchCtrlRef.current.isActive()) {
          const moved = stepCameraInertia(wsCamRef.current, dtSec);
          if (moved) {
            movingUntilMsRef.current = nowMs + 150;
          }
        }

        overPullCtrlRef.current.step(dtSec, nowMs, reducedMotionRef.current);
        const hintOpacity = overPullCtrlRef.current.getHintOpacity();
        if (Math.abs(hintOpacity - lastOverPullOpacityRef.current) > 1e-3 && overPullRef.current) {
          overPullRef.current.style.opacity = String(hintOpacity);
          lastOverPullOpacityRef.current = hintOpacity;
        }

        syncVisibleNodeIds();

        const camZoom = wsCamRef.current.zoom;
        if (
          camZoom < WORKSPACE_EXPAND_MIN_ZOOM &&
          cameraFlyRef.current === null &&
          expandedNodeIdRef.current !== null &&
          canvasEditingNodeIdRef.current === null
        ) {
          collapseExpandedNode();
        }
        if (camZoom < 0.34 && nowMs >= movingUntilMsRef.current && !wsPanRef.current) {
          if (farZoomIdleSinceMsRef.current === null) {
            farZoomIdleSinceMsRef.current = nowMs;
          }
        } else {
          farZoomIdleSinceMsRef.current = null;
        }
        const farIdleMs =
          farZoomIdleSinceMsRef.current !== null ? nowMs - farZoomIdleSinceMsRef.current : 0;
        const nextDomMounted = computeDomMountHysteresis(domMountedRef.current, camZoom, farIdleMs);
        if (nextDomMounted !== domMountedRef.current) {
          domMountedRef.current = nextDomMounted;
          setDomMounted(nextDomMounted);
        }

        const lod = computeLodMetrics(camZoom);
        const nextLod = resolveNextWorkspaceLod(
          wsLodStateRef.current,
          camZoom,
          fontScaleRef.current,
        );
        const lodChanged = nextLod !== wsLodStateRef.current;
        if (lodChanged) {
          wsLodStateRef.current = nextLod;
        }
        const isFarLod = nextLod === "far";
        wsPhysicsRef.current.setMode(isFarLod ? "workspace_far" : "workspace_near_mid");

        const wsId = activeWorkspaceIdRef.current;
        const bundle = wsId ? workspaceContentRef.current[wsId] : undefined;

        if (!isFarLod && bundle) {
          const nextReadingId = findReadingCardId(
            bundle.nodes,
            cardHeightsRef.current,
            wsCamRef.current,
            width,
            height,
            hiddenNodeIdsRef.current,
          );
          if (nextReadingId !== readingCardIdRef.current) {
            readingCardIdRef.current = nextReadingId;
            syncFrozenCards(nowMs);
          }
        }

        const settledAvoidance = wsPhysicsRef.current.step(dtSec, {
          nowMs,
          camera: wsCamRef.current,
          pointer: pointerFieldRef.current,
          reducedMotion: reducedMotionRef.current,
          panning: wsPanRef.current !== null || touchCtrlRef.current.isActive(),
        });

        if (settledAvoidance.length > 0 && wsId) {
          const settledById = new Map(settledAvoidance.map((s) => [s.id, s]));
          const curBundle = workspaceContentRef.current[wsId];
          if (curBundle) {
            const movedStamp = Date.now();
            const movedNodesToPersist: CanvasNode[] = [];
            for (const node of curBundle.nodes) {
              const s = settledById.get(node.id);
              if (!s) continue;
              if (Math.abs(node.x - s.x) < 0.01 && Math.abs(node.y - s.y) < 0.01) {
                continue;
              }
              movedNodesToPersist.push({ ...node, x: s.x, y: s.y, updatedAt: movedStamp });
            }
            if (movedNodesToPersist.length > 0) {
              localMutationSeqRef.current += 1;
              for (const moved of movedNodesToPersist) {
                const el = cardElementsRef.current.get(moved.id);
                if (el) {
                  el.style.left = `${moved.x}px`;
                  el.style.top = `${moved.y}px`;
                }
              }
              workspaceContentRef.current = {
                ...workspaceContentRef.current,
                [wsId]: {
                  ...curBundle,
                  nodes: curBundle.nodes.map((node) => {
                    const s = settledById.get(node.id);
                    if (!s) return node;
                    if (Math.abs(node.x - s.x) < 0.01 && Math.abs(node.y - s.y) < 0.01) {
                      return node;
                    }
                    return { ...node, x: s.x, y: s.y, updatedAt: movedStamp };
                  }),
                },
              };
              setWorkspaceContent((prev) => {
                const targetBundle = prev[wsId];
                if (!targetBundle) return prev;
                let wsChanged = false;
                const nextNodes = targetBundle.nodes.map((node) => {
                  const s = settledById.get(node.id);
                  if (!s) return node;
                  if (Math.abs(node.x - s.x) < 0.01 && Math.abs(node.y - s.y) < 0.01) {
                    return node;
                  }
                  wsChanged = true;
                  return { ...node, x: s.x, y: s.y, updatedAt: movedStamp };
                });
                if (!wsChanged) return prev;
                return {
                  ...prev,
                  [wsId]: { ...targetBundle, nodes: nextNodes },
                };
              });
              for (const moved of movedNodesToPersist) {
                void persistNodeToStorage(
                  moved,
                  isNodeActivelyStreaming(moved) ? { skipOutbox: true } : undefined,
                );
              }
            }
          }
        }

        const worldEl = worldRef.current;
        if (worldEl) {
          const cam = wsCamRef.current;
          worldEl.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
          if (Math.abs(camZoom - lastWorldZoomRef.current) > 1e-4) {
            lastWorldZoomRef.current = camZoom;
            worldEl.style.setProperty("--world-zoom", camZoom.toFixed(4));
          }
          if (lodChanged || worldEl.dataset.lod !== nextLod) {
            worldEl.dataset.lod = nextLod;
            syncLiveCardHeightsForLod(nextLod);
          }
          if (worldEl.style.opacity !== "") {
            worldEl.style.opacity = "";
          }
          if (worldEl.style.visibility !== "") {
            worldEl.style.visibility = "";
          }
          if (worldEl.style.pointerEvents !== "") {
            worldEl.style.pointerEvents = "";
          }
          worldEl.classList.toggle("is-moving", nowMs < movingUntilMsRef.current);
        }
        if (
          visual.mode === "workspace" &&
          wsId &&
          viewportMemoryRef.current.isInitialRestoreHandled()
        ) {
          scheduleCurrentCameraSave("workspace", wsId);
        }

        const renderGeoms: WorkspaceNodeGeometry[] = [];
        if (bundle) {
          const z = sanitizeZoom(wsCamRef.current.zoom, 1);
          const fontScaleFactor =
            FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
          const wsCardsById = new Map<string, RectBox>();
          const hiddenNodeSet = hiddenNodeIdsRef.current;
          const hiddenEdgeSet = hiddenEdgeIdsRef.current;
          const activeTouchDrag =
            touchCardDragRef.current?.board === "workspace" && touchCardDragRef.current.moved
              ? touchCardDragRef.current
              : null;
          for (const node of bundle.nodes) {
            if (hiddenNodeSet.has(node.id)) {
              continue;
            }
            const el = cardElementsRef.current.get(node.id);
            const pNode = wsPhysicsRef.current.getNode(node.id);
            const activeDrag = cardDragRef.current;
            const isTouchDraggingNode =
              activeTouchDrag !== null && activeTouchDrag.cardId === node.id;
            if (el && activeDrag?.moved && activeDrag.nodeId === node.id) {
              // Exclusively update active card drag via RAF translate3d (ZERO per-frame setState, ZERO layout reads!)
              el.style.transform = `translate3d(${activeDrag.currentDx.toFixed(2)}px, ${activeDrag.currentDy.toFixed(2)}px, 0) scale(1.02)`;
            } else if (el && isTouchDraggingNode) {
              el.style.transform = `translate3d(${activeTouchDrag.currentDx.toFixed(2)}px, ${activeTouchDrag.currentDy.toFixed(2)}px, 0) scale(1.03)`;
            } else if (el && pNode && !activeDrag && !activeTouchDrag && pNode.avoiding) {
              el.style.left = `${pNode.px}px`;
              el.style.top = `${pNode.py}px`;
            }

            const tierMeta = nodeTreeMetaByIdRef.current.get(node.id);
            const nodeTier = tierMeta?.tier ?? (node.isRoot ? "root" : "leaf");
            const isRootTier = nodeTier === "root" || node.isRoot;
            const cachedCollapsed = collapsedCardSizesRef.current.get(node.id);
            const collapsedSize =
              cachedCollapsed && cachedCollapsed.width > 0 && cachedCollapsed.height > 0
                ? cachedCollapsed
                : estimateNodeSize(node, {
                    expanded: false,
                    fontScaleFactor,
                    isRoot: isRootTier,
                  });
            const collapsedW = collapsedSize.width;
            const collapsedH = collapsedSize.height;
            const followLivePhysics =
              pNode !== undefined &&
              (pNode.avoiding || cardDragRef.current?.nodeId === node.id || isTouchDraggingNode);
            const renderX = followLivePhysics
              ? pNode.px
              : isTouchDraggingNode
                ? activeTouchDrag.currentWorldX
                : node.x;
            const renderY = followLivePhysics
              ? pNode.py
              : isTouchDraggingNode
                ? activeTouchDrag.currentWorldY
                : node.y;
            const offsetX = pNode && !followLivePhysics ? pNode.px - pNode.baseX : 0;
            const offsetY = pNode && !followLivePhysics ? pNode.py - pNode.baseY : 0;

            renderGeoms.push({
              node,
              width: collapsedW,
              height: collapsedH,
              tier: nodeTier,
              renderX,
              renderY,
              offsetX,
              offsetY,
              textLength: node.content.length + node.title.length,
              streaming:
                isNoteLikeKind(node.kind) &&
                (node.aiMeta?.status === "streaming" || node.aiMeta?.status === "queued"),
            });

            const farMorph = isFarLod ? 1 : 0;
            const screenPos = worldToScreen(
              wsCamRef.current,
              renderX + offsetX * farMorph,
              renderY + offsetY * farMorph,
            );
            wsCardsById.set(node.id, {
              id: node.id,
              x: screenPos.x,
              y: screenPos.y,
              w: collapsedW * z,
              h: collapsedH * z,
              r: (isRootTier ? 10 : 8) * z,
            });
          }

          const visibleWsEdges =
            hiddenEdgeSet.size > 0
              ? bundle.edges.filter((e) => e.deletedAt === null && !hiddenEdgeSet.has(e.id))
              : bundle.edges.filter((e) => e.deletedAt === null);

          const wsEdgeInputs: RouteEdgeInput[] = visibleWsEdges.map((e) => ({
            id: e.id,
            sourceId: e.sourceNodeId,
            targetId: e.targetNodeId,
            anchorAtVerticalMidline: e.kind === "branch",
          }));

          const wsZoomNow = sanitizeZoom(wsCamRef.current.zoom, 1);
          const wsZooming =
            Math.abs(wsZoomNow - lastWsZoomRef.current) > 1e-4 ||
            nowMs - lastWheelAtMsRef.current < 250;
          lastWsZoomRef.current = wsZoomNow;

          const routedWs = routeEdgesBatch({
            cardsById: wsCardsById,
            edges: wsEdgeInputs,
            previousSides: previousEdgeSidesRef.current,
            draggingCardId: cardDragRef.current?.moved
              ? cardDragRef.current.nodeId
              : activeTouchDrag
                ? activeTouchDrag.cardId
                : null,
            preserveSidesHysteresis: wsZooming,
            cache: wsRoutingCacheRef.current,
          });
          for (const r of routedWs) {
            previousEdgeSidesRef.current.set(r.id, r.sides);
          }
          routedWsEdgesRef.current = routedWs;

          let wsRubber: RubberBandRenderState | null = null;
          if (edgeLinkRef.current && edgeLinkRef.current.board === "workspace") {
            const link = edgeLinkRef.current;
            const srcRect = wsCardsById.get(link.sourceCardId);
            if (srcRect) {
              const srcAnchor = {
                x: srcRect.x + link.localX * z,
                y: srcRect.y + link.localY * z,
                nx: link.nx,
                ny: link.ny,
              };
              const validSnap =
                link.targetContact && !link.targetDuplicate ? link.targetContact : null;
              const rb = buildRubberBandCurve(srcAnchor, ptr.x, ptr.y, validSnap, link.smoothedEnd);
              link.smoothedEnd = rb.smoothedSnapEnd;
              wsRubber = { curve: rb.curve, endPoint: rb.endPoint };
              if (edgeAnchorElRef.current) {
                edgeAnchorElRef.current.style.display = "block";
                edgeAnchorElRef.current.style.left = `${srcAnchor.x}px`;
                edgeAnchorElRef.current.style.top = `${srcAnchor.y}px`;
              }
            }
          }

          wsRenderer.renderWorkspace({
            nowSec,
            nowMs,
            camera: wsCamRef.current,
            lod,
            workspaceLod: wsLodStateRef.current,
            nodes: renderGeoms,
            edges: visibleWsEdges,
            routedEdges: routedWs,
            hoveredEdgeId:
              hoveredEdgeRef.current?.board === "workspace" ? hoveredEdgeRef.current.edgeId : null,
            selectedEdgeId:
              selectedEdgeRef.current?.board === "workspace"
                ? selectedEdgeRef.current.edgeId
                : null,
            highlightedEdgeTargetId: highlightedEdgeTargetRef.current,
            highlightedGroupMemberIds: highlightedGroupMemberIdsRef.current,
            bornAtMsByEdgeId: bornEdgesRef.current,
            fadingEdges: fadingEdgesRef.current,
            rubberBand: wsRubber,
            reducedMotion: reducedMotionRef.current,
          });
        }
      }

      // 4. Unified Edge Hotspot Dwell + Hover-× Midpoint Overlay Update (zero React setState)
      // P1-1 Hit Priority: × button > card edge hotspot > edge curve
      if (activeBoard && !edgeLinkRef.current) {
        const routedList =
          activeBoard === "atlas" ? routedAtlasEdgesRef.current : routedWsEdgesRef.current;
        const visibleXEdgeId =
          hoveredEdgeRef.current?.board === activeBoard
            ? hoveredEdgeRef.current.edgeId
            : selectedEdgeRef.current?.board === activeBoard
              ? selectedEdgeRef.current.edgeId
              : null;
        const visibleXRouted = visibleXEdgeId
          ? (routedList.find((r) => r.id === visibleXEdgeId) ?? null)
          : null;
        const visibleXMid =
          visibleXRouted?.mid ??
          (hoveredEdgeRef.current?.board === activeBoard ? hoveredEdgeRef.current.mid : null);
        const visibleXTouchMode =
          visibleXEdgeId !== null &&
          selectedEdgeRef.current?.board === activeBoard &&
          selectedEdgeRef.current.edgeId === visibleXEdgeId &&
          selectedEdgeTouchModeRef.current;
        const visibleXBtnPos =
          visibleXEdgeId !== null && visibleXMid !== null
            ? resolveEdgeDisconnectBtnPos(
                activeBoard,
                visibleXEdgeId,
                visibleXMid,
                visibleXTouchMode,
              )
            : null;
        const pointerInVisibleX =
          visibleXBtnPos !== null &&
          !hotspotSuppressed &&
          ptr.inside &&
          ptr.buttons === 0 &&
          Math.hypot(ptr.x - visibleXBtnPos[0], ptr.y - visibleXBtnPos[1]) <=
            EDGE_CONNECT_METRICS.xKeepPx;

        const boardRects = activeBoard === "atlas" ? getAtlasCardRects() : getWorkspaceCardRects();
        const farMode =
          (activeBoard === "workspace" && wsCamRef.current.zoom < 0.2) ||
          (activeBoard === "atlas" && atlasInteractionModeRef.current === "dot");
        const editingIds = collectEditingCardIds([
          canvasEditingNodeIdRef.current,
          editingAtlasSummaryIdRef.current,
        ]);
        const hitHot = pointerInVisibleX
          ? null
          : findEdgeHotspot(boardRects, ptr.x, ptr.y, {
              buttons: ptr.buttons,
              editingCardIds: editingIds,
              suppressed: hotspotSuppressed || !ptr.inside,
              farMode,
            });

        if (hitHot) {
          const prev = edgeHotRef.current;
          if (!prev || prev.board !== activeBoard || prev.cardId !== hitHot.cardId) {
            edgeHotRef.current = {
              board: activeBoard,
              cardId: hitHot.cardId,
              contact: hitHot.contact,
              dwellSinceMs: nowMs,
              active: false,
            };
            setHotElementClass(activeBoard, null);
            document.body.classList.remove("is-edge-hover");
            if (edgeAnchorElRef.current) {
              edgeAnchorElRef.current.style.display = "none";
            }
          } else {
            prev.contact = hitHot.contact;
            if (!prev.active && nowMs - prev.dwellSinceMs >= EDGE_CONNECT_METRICS.dwellMs) {
              prev.active = true;
            }
            if (prev.active) {
              setHotElementClass(activeBoard, prev.cardId);
              document.body.classList.add("is-edge-hover");
              if (edgeAnchorElRef.current) {
                edgeAnchorElRef.current.style.display = "block";
                edgeAnchorElRef.current.style.left = `${hitHot.contact.x}px`;
                edgeAnchorElRef.current.style.top = `${hitHot.contact.y}px`;
              }
            }
          }
        } else if (edgeHotRef.current) {
          const prevBoard = edgeHotRef.current.board;
          edgeHotRef.current = null;
          setHotElementClass(prevBoard, null);
          document.body.classList.remove("is-edge-hover");
          if (edgeAnchorElRef.current) {
            edgeAnchorElRef.current.style.display = "none";
          }
        }

        // Edge hover & × midpoint disconnect button (suppressed while hotspot, drag, or touch-selected mode is active)
        const activeHotspot = Boolean(edgeHotRef.current?.active);
        const canHoverEdge =
          !hotspotSuppressed &&
          !activeHotspot &&
          !selectedEdgeTouchModeRef.current &&
          ptr.buttons === 0 &&
          ptr.inside;
        const currentHover =
          hoveredEdgeRef.current?.board === activeBoard ? hoveredEdgeRef.current : null;
        const edgeHit = canHoverEdge
          ? hitTestRoutedEdge(
              routedList,
              ptr.x,
              ptr.y,
              currentHover?.edgeId ?? null,
              currentHover?.buttonPos ?? null,
            )
          : null;

        if (edgeHit) {
          const btnPos = resolveEdgeDisconnectBtnPos(
            activeBoard,
            edgeHit.edge.id,
            edgeHit.edge.mid,
            false,
          );
          hoveredEdgeRef.current = {
            board: activeBoard,
            edgeId: edgeHit.edge.id,
            mid: edgeHit.edge.mid,
            buttonPos: btnPos,
            lastSeenMs: nowMs,
          };
          if (edgeDisconnectBtnRef.current) {
            edgeDisconnectBtnRef.current.style.display = "block";
            edgeDisconnectBtnRef.current.style.left = `${btnPos[0]}px`;
            edgeDisconnectBtnRef.current.style.top = `${btnPos[1]}px`;
            edgeDisconnectBtnRef.current.classList.remove("is-touch-mode");
            const withinX =
              Math.hypot(ptr.x - btnPos[0], ptr.y - btnPos[1]) <= EDGE_CONNECT_METRICS.xHitPx;
            edgeDisconnectBtnRef.current.classList.toggle("is-hovered", withinX);
          }
        } else if (selectedEdgeRef.current?.board === activeBoard) {
          const selRouted = routedList.find((r) => r.id === selectedEdgeRef.current?.edgeId);
          if (selRouted && edgeDisconnectBtnRef.current) {
            const btnPos = resolveEdgeDisconnectBtnPos(
              activeBoard,
              selRouted.id,
              selRouted.mid,
              selectedEdgeTouchModeRef.current,
            );
            hoveredEdgeRef.current = {
              board: activeBoard,
              edgeId: selRouted.id,
              mid: selRouted.mid,
              buttonPos: btnPos,
              lastSeenMs: selectedEdgeTouchModeRef.current
                ? (hoveredEdgeRef.current?.lastSeenMs ?? nowMs)
                : nowMs,
            };
            edgeDisconnectBtnRef.current.style.display = "block";
            edgeDisconnectBtnRef.current.style.left = `${btnPos[0]}px`;
            edgeDisconnectBtnRef.current.style.top = `${btnPos[1]}px`;
            edgeDisconnectBtnRef.current.classList.toggle(
              "is-touch-mode",
              selectedEdgeTouchModeRef.current,
            );
            edgeDisconnectBtnRef.current.classList.toggle(
              "is-hovered",
              !selectedEdgeTouchModeRef.current &&
                Math.hypot(ptr.x - btnPos[0], ptr.y - btnPos[1]) <= EDGE_CONNECT_METRICS.xHitPx,
            );
          } else {
            clearHoveredEdgeOverlay();
          }
        } else if (
          hoveredEdgeRef.current &&
          nowMs - hoveredEdgeRef.current.lastSeenMs > EDGE_CONNECT_METRICS.xHideDelayMs
        ) {
          hoveredEdgeRef.current = null;
          if (edgeDisconnectBtnRef.current) {
            edgeDisconnectBtnRef.current.style.display = "none";
            edgeDisconnectBtnRef.current.classList.remove("is-hovered");
          }
        }
      } else if (!activeBoard) {
        if (edgeAnchorElRef.current) {
          edgeAnchorElRef.current.style.display = "none";
        }
        if (edgeDisconnectBtnRef.current) {
          edgeDisconnectBtnRef.current.style.display = "none";
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", handleResize);
      atlasRenderer.dispose();
      wsRenderer.dispose();
    };
  }, [
    clearHoveredEdgeOverlay,
    getAtlasCardRects,
    getWorkspaceCardRects,
    isNodeActivelyStreaming,
    persistNodeToStorage,
    resolveEdgeDisconnectBtnPos,
    syncFrozenCards,
    syncLiveCardHeightsForLod,
    syncRightPanelCssWidthVar,
    syncVisibleNodeIds,
    collapseExpandedNode,
    scheduleCurrentCameraSave,
  ]);

  // ===== Unified Document-Level Edge Hotspot, Magnetic Connect & Hover-× Capture Listeners =====
  useEffect(() => {
    const applyTargetClasses = (
      board: "atlas" | "workspace",
      targetId: string | null,
      duplicate: boolean,
    ) => {
      const map = board === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
      for (const [id, el] of map.entries()) {
        el.classList.toggle("is-edge-hot", id === targetId && !duplicate);
        el.classList.toggle("is-edge-duplicate", id === targetId && duplicate);
      }
    };

    const onPointerMove = (e: globalThis.PointerEvent) => {
      if (e.pointerType === "touch") {
        return;
      }
      const now = performance.now();
      const pointerTargetEl = e.target instanceof Element ? e.target : null;
      const overQuickDelete = Boolean(
        pointerTargetEl?.closest(
          ".card-quick-delete, [data-card-quick-delete], [data-node-control], [data-subtree-toggle]",
        ),
      );
      pointerStateRef.current = {
        x: e.clientX,
        y: e.clientY,
        buttons: e.buttons,
        inside: true,
        overQuickDelete,
      };
      pointerFieldRef.current = {
        x: e.clientX,
        y: e.clientY,
        velocityPxPerSec: 0,
        inside: true,
      };

      const link = edgeLinkRef.current;
      if (link) {
        const boardRects = link.board === "atlas" ? getAtlasCardRects() : getWorkspaceCardRects();
        const target = findMagneticTarget(boardRects, e.clientX, e.clientY, link.sourceCardId);
        const dup = target
          ? isBoardPairConnected(link.board, link.sourceCardId, target.cardId)
          : false;
        link.targetCardId = target?.cardId ?? null;
        link.targetContact = target?.contact ?? null;
        link.targetDuplicate = dup;
        applyTargetClasses(link.board, link.targetCardId, dup);
        return;
      }

      // Evaluate edge hotspot immediately on pointermove as well (for deterministic zero-frame test support)
      const mode = portalRef.current.getMode();
      const board: "atlas" | "workspace" | null =
        mode === "atlas" ? "atlas" : mode === "workspace" ? "workspace" : null;
      if (!board) return;

      if (e.buttons !== 0) {
        if (edgeHotRef.current) {
          const prevBoard = edgeHotRef.current.board;
          edgeHotRef.current = null;
          const map = prevBoard === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
          for (const el of map.values()) el.classList.remove("is-edge-hot");
          document.body.classList.remove("is-edge-hover");
          if (edgeAnchorElRef.current) edgeAnchorElRef.current.style.display = "none";
        }
        return;
      }

      const suppressed =
        now - lastWheelAtMsRef.current < EDGE_CONNECT_METRICS.wheelSuppressMs ||
        settingsTabRef.current !== null ||
        dockMenuOpenRef.current ||
        searchOpenRef.current ||
        openCardMenuIdsRef.current.size > 0 ||
        overQuickDelete ||
        Boolean(
          pointerTargetEl?.closest("[data-ui-overlay], [data-right-panel-resize], .unified-panel"),
        ) ||
        atlasDragRef.current !== null ||
        atlasPanRef.current !== null ||
        cardDragRef.current !== null ||
        wsPanRef.current !== null ||
        touchCtrlRef.current.isActive() ||
        connectingFromRef.current !== null;

      // P1-1 Hit Priority: × button > card edge hotspot > edge curve
      const routedList = board === "atlas" ? routedAtlasEdgesRef.current : routedWsEdgesRef.current;
      const visibleXEdgeId =
        hoveredEdgeRef.current?.board === board
          ? hoveredEdgeRef.current.edgeId
          : selectedEdgeRef.current?.board === board
            ? selectedEdgeRef.current.edgeId
            : null;
      const visibleXRouted = visibleXEdgeId
        ? (routedList.find((r) => r.id === visibleXEdgeId) ?? null)
        : null;
      const visibleXMid =
        visibleXRouted?.mid ??
        (hoveredEdgeRef.current?.board === board ? hoveredEdgeRef.current.mid : null);
      const visibleXTouchMode =
        visibleXEdgeId !== null &&
        selectedEdgeRef.current?.board === board &&
        selectedEdgeRef.current.edgeId === visibleXEdgeId &&
        selectedEdgeTouchModeRef.current;
      const visibleXBtnPos =
        visibleXEdgeId !== null && visibleXMid !== null
          ? resolveEdgeDisconnectBtnPos(board, visibleXEdgeId, visibleXMid, visibleXTouchMode)
          : null;
      const pointerInVisibleX =
        visibleXBtnPos !== null &&
        !suppressed &&
        Math.hypot(e.clientX - visibleXBtnPos[0], e.clientY - visibleXBtnPos[1]) <=
          EDGE_CONNECT_METRICS.xKeepPx;

      const boardRects = board === "atlas" ? getAtlasCardRects() : getWorkspaceCardRects();
      const farMode =
        (board === "workspace" && wsCamRef.current.zoom < 0.2) ||
        (board === "atlas" && atlasInteractionModeRef.current === "dot");
      const hitHot = pointerInVisibleX
        ? null
        : findEdgeHotspot(boardRects, e.clientX, e.clientY, {
            buttons: e.buttons,
            editingCardIds: collectEditingCardIds([
              canvasEditingNodeIdRef.current,
              editingAtlasSummaryIdRef.current,
            ]),
            suppressed,
            farMode,
          });

      if (hitHot) {
        const prev = edgeHotRef.current;
        if (!prev || prev.board !== board || prev.cardId !== hitHot.cardId) {
          edgeHotRef.current = {
            board,
            cardId: hitHot.cardId,
            contact: hitHot.contact,
            dwellSinceMs: now,
            active: false,
          };
        } else {
          prev.contact = hitHot.contact;
          if (now - prev.dwellSinceMs >= EDGE_CONNECT_METRICS.dwellMs) {
            prev.active = true;
            const map = board === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
            for (const [id, el] of map.entries()) {
              el.classList.toggle("is-edge-hot", id === prev.cardId);
            }
            document.body.classList.add("is-edge-hover");
            if (edgeAnchorElRef.current) {
              edgeAnchorElRef.current.style.display = "block";
              edgeAnchorElRef.current.style.left = `${hitHot.contact.x}px`;
              edgeAnchorElRef.current.style.top = `${hitHot.contact.y}px`;
            }
          }
        }
      } else if (edgeHotRef.current) {
        const prevBoard = edgeHotRef.current.board;
        edgeHotRef.current = null;
        const map = prevBoard === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
        for (const el of map.values()) el.classList.remove("is-edge-hot");
        document.body.classList.remove("is-edge-hover");
        if (edgeAnchorElRef.current) edgeAnchorElRef.current.style.display = "none";
      }
    };

    const onPointerDown = (e: globalThis.PointerEvent) => {
      if (e.pointerType === "touch") {
        return;
      }
      suppressNextClickRef.current = null;
      const targetEl = e.target instanceof Element ? e.target : null;

      // Tap-to-connect mode (also works cleanly with mouse click if entered programmatically)
      const activeConnect = connectingFromRef.current;
      if (
        activeConnect &&
        !targetEl?.closest("[data-touch-connect-banner], .hud, [data-ui-overlay]")
      ) {
        e.preventDefault();
        e.stopPropagation();
        const cardEl =
          activeConnect.board === "atlas"
            ? targetEl?.closest<HTMLElement>(".doc-card[data-workspace-id]")
            : targetEl?.closest<HTMLElement>(".card[data-node-id]");
        const targetId =
          activeConnect.board === "atlas"
            ? (cardEl?.getAttribute("data-workspace-id") ?? null)
            : (cardEl?.getAttribute("data-node-id") ?? null);
        if (targetId && targetId !== activeConnect.id) {
          const created = completeMagneticLink(activeConnect.board, activeConnect.id, targetId);
          if (created) {
            navigator.vibrate?.(10);
          }
        }
        clearTouchConnectMode();
        return;
      }

      if (longPressActionTargetRef.current && !targetEl?.closest("[data-touch-action-bar]")) {
        clearLongPressActionTarget();
      }

      // P1-1 Priority 1: × disconnect button & card quick-delete × ALWAYS win over edge hotspot & canvas handlers
      if (targetEl?.closest(".edge-disconnect-btn")) {
        return;
      }
      if (
        targetEl?.closest(
          ".card-quick-delete, [data-card-quick-delete], [data-node-control], [data-subtree-toggle]",
        )
      ) {
        cancelAtlasPendingClick();
        if (edgeHotRef.current) {
          edgeHotRef.current = null;
          clearEdgeHighlightClasses();
        }
        clearHoveredEdgeOverlay();
        return;
      }

      // P2-1: Clicking any .hud button or sidebar cancels an active edge-connect session & pending Atlas click first
      if (targetEl?.closest(".hud")) {
        cancelAtlasPendingClick();
        if (edgeLinkRef.current) {
          cancelActiveEdgeLink();
        }
        return;
      }

      if (
        targetEl?.closest(
          ".popover-menu, .drawer, .lab-panel, .selection-bar, .edge-undo-pill, .search-bar, [data-ui-overlay], [data-right-panel-resize], .unified-panel",
        )
      ) {
        if (targetEl.closest("[data-left-sidebar], [data-settings-modal], [data-settings-scrim]")) {
          cancelAtlasPendingClick();
        }
        return;
      }

      // P1-3 & P1-7: Outside pointerdown while SearchBar, SettingsModal, or AuthGateModal is open
      if (searchOpenRef.current || settingsTabRef.current !== null || authGateVisibleRef.current) {
        return;
      }

      if (dockMenuOpenRef.current) {
        setDockMenuOpen(false);
      }

      // Active linking state: click target to complete, right-click or blank canvas to cancel
      const link = edgeLinkRef.current;
      if (link) {
        e.preventDefault();
        e.stopPropagation();
        suppressNextClickRef.current = {
          x: e.clientX,
          y: e.clientY,
          expiresAtMs: performance.now() + 250,
        };
        if (e.button === 2) {
          cancelActiveEdgeLink();
          return;
        }
        const boardRects = link.board === "atlas" ? getAtlasCardRects() : getWorkspaceCardRects();
        const mag = findMagneticTarget(boardRects, e.clientX, e.clientY, link.sourceCardId);
        if (mag) {
          if (!isBoardPairConnected(link.board, link.sourceCardId, mag.cardId)) {
            completeMagneticLink(link.board, link.sourceCardId, mag.cardId);
            cancelActiveEdgeLink();
          }
          // Already connected: dashed outline stays, click has no effect (Spec §4.3)
          return;
        }
        cancelActiveEdgeLink();
        return;
      }

      const mode = portalRef.current.getMode();
      const board: "atlas" | "workspace" | null =
        mode === "atlas" ? "atlas" : mode === "workspace" ? "workspace" : null;
      if (!board) return;

      // P1-1 Priority 1b: If pointer is inside a currently visible × button's hit radius,
      // prioritize × over nearby card edge hotspots even on synthetic/overlay pointerdowns.
      // Always hit-test against the resolved offset buttonPos (never raw mid on labeled edges).
      const visibleXTarget =
        hoveredEdgeRef.current?.board === board
          ? (() => {
              const isTouch =
                selectedEdgeTouchModeRef.current &&
                selectedEdgeRef.current?.board === board &&
                selectedEdgeRef.current.edgeId === hoveredEdgeRef.current.edgeId;
              return {
                board,
                edgeId: hoveredEdgeRef.current.edgeId,
                mid: hoveredEdgeRef.current.mid,
                buttonPos: resolveEdgeDisconnectBtnPos(
                  board,
                  hoveredEdgeRef.current.edgeId,
                  hoveredEdgeRef.current.mid,
                  isTouch,
                ),
                touchMode: isTouch,
              };
            })()
          : selectedEdgeRef.current?.board === board
            ? (() => {
                const list =
                  board === "atlas" ? routedAtlasEdgesRef.current : routedWsEdgesRef.current;
                const found = list.find((r) => r.id === selectedEdgeRef.current?.edgeId);
                if (!found) {
                  return null;
                }
                const isTouch = selectedEdgeTouchModeRef.current;
                return {
                  board,
                  edgeId: found.id,
                  mid: found.mid,
                  buttonPos: resolveEdgeDisconnectBtnPos(board, found.id, found.mid, isTouch),
                  touchMode: isTouch,
                };
              })()
            : null;
      const visibleXHitRadius = visibleXTarget?.touchMode
        ? Math.max(EDGE_CONNECT_METRICS.xHitPx, 22)
        : EDGE_CONNECT_METRICS.xHitPx;
      if (
        visibleXTarget &&
        e.button === 0 &&
        Math.hypot(
          e.clientX - visibleXTarget.buttonPos[0],
          e.clientY - visibleXTarget.buttonPos[1],
        ) <= visibleXHitRadius
      ) {
        e.preventDefault();
        e.stopPropagation();
        suppressNextClickRef.current = {
          x: e.clientX,
          y: e.clientY,
          expiresAtMs: performance.now() + 250,
        };
        disconnectEdge(visibleXTarget.board, visibleXTarget.edgeId, visibleXTarget.mid);
        return;
      }

      // Priority 2: Active edge hotspot (only left click)
      const hot = edgeHotRef.current;
      if (hot && hot.board === board && e.button === 0) {
        const now = performance.now();
        if (hot.active || now - hot.dwellSinceMs >= EDGE_CONNECT_METRICS.dwellMs) {
          const boardRects = board === "atlas" ? getAtlasCardRects() : getWorkspaceCardRects();
          const srcRect = boardRects.find((r) => r.id === hot.cardId);
          if (srcRect) {
            e.preventDefault();
            e.stopPropagation();
            const z = sanitizeZoom(
              board === "atlas" ? atlasCamRef.current.zoom : wsCamRef.current.zoom,
              1,
            );
            const captureEl = board === "atlas" ? atlasLayerRef.current : workspaceLayerRef.current;
            try {
              captureEl?.setPointerCapture?.(e.pointerId);
            } catch {
              // Ignore if synthetic PointerEvent has an inactive pointerId.
            }
            edgeLinkRef.current = {
              board,
              sourceCardId: hot.cardId,
              localX: (hot.contact.x - srcRect.x) / z,
              localY: (hot.contact.y - srcRect.y) / z,
              nx: hot.contact.nx,
              ny: hot.contact.ny,
              targetCardId: null,
              targetContact: null,
              targetDuplicate: false,
              smoothedEnd: null,
              pressStartX: e.clientX,
              pressStartY: e.clientY,
              isPressing: true,
              pointerId: e.pointerId,
              captureEl,
            };
            setEdgeConnectActive(true);
            edgeHotRef.current = null;
            clearHoveredEdgeOverlay();
            document.body.classList.remove("is-edge-hover");
            document.body.classList.add("is-edge-linking");
            return;
          }
        }
      }

      // P2-5: Clicking a button/control on card B while editing card A must exit card A's editing
      // mode on the pointerdown path too (compatible with Safari/Firefox where buttons don't focus
      // and card buttons call stopPropagation() on bubble-phase pointerdown).
      if (board === "workspace" && canvasEditingNodeIdRef.current !== null) {
        const clickedCardEl = targetEl?.closest<HTMLElement>(".card[data-node-id]");
        const clickedNodeId = clickedCardEl?.getAttribute("data-node-id") ?? null;
        if (clickedNodeId && clickedNodeId !== canvasEditingNodeIdRef.current) {
          handleSelectCardRef.current?.(clickedNodeId);
        }
      }

      // P1-3: Floating left sidebar consumes blank-canvas clicks cleanly before edge curve hit-testing.
      if (
        leftSidebarOpenRef.current &&
        !leftSidebarPinnedRef.current &&
        !targetEl?.closest(".doc-card, .card")
      ) {
        return;
      }

      // Priority 3: Clicking directly on an edge curve selects it (for Delete / Backspace disconnect)
      if (e.button === 0 && !targetEl?.closest(".doc-card, .card")) {
        const routedList =
          board === "atlas" ? routedAtlasEdgesRef.current : routedWsEdgesRef.current;
        const edgeHit = hitTestRoutedEdge(routedList, e.clientX, e.clientY, null);
        if (edgeHit) {
          e.stopPropagation();
          selectedEdgeRef.current = { board, edgeId: edgeHit.edge.id };
          selectedEdgeTouchModeRef.current = false;
          setSelectedEdgeActive(true);
          const btnPos = resolveEdgeDisconnectBtnPos(
            board,
            edgeHit.edge.id,
            edgeHit.edge.mid,
            false,
          );
          hoveredEdgeRef.current = {
            board,
            edgeId: edgeHit.edge.id,
            mid: edgeHit.edge.mid,
            buttonPos: btnPos,
            lastSeenMs: performance.now(),
          };
          if (edgeDisconnectBtnRef.current) {
            edgeDisconnectBtnRef.current.style.display = "block";
            edgeDisconnectBtnRef.current.style.left = `${btnPos[0]}px`;
            edgeDisconnectBtnRef.current.style.top = `${btnPos[1]}px`;
            edgeDisconnectBtnRef.current.classList.remove("is-touch-mode");
          }
          return;
        }
      }

      // Clicking elsewhere clears selected edge
      if (selectedEdgeRef.current) {
        clearHoveredEdgeOverlay();
      }
    };

    const onPointerUp = (e: globalThis.PointerEvent) => {
      if (e.pointerType === "touch") {
        return;
      }
      pointerStateRef.current.buttons = e.buttons;
      if (cardDragRef.current && e.pointerId === cardDragRef.current.pointerId) {
        finishCardDragRef.current?.(true);
      }
      const link = edgeLinkRef.current;
      if (link?.isPressing) {
        if (link.captureEl && link.pointerId !== undefined) {
          try {
            link.captureEl.releasePointerCapture?.(link.pointerId);
          } catch {
            // Ignore if pointer capture was already released.
          }
          link.captureEl = null;
        }
        const moved =
          Math.hypot(e.clientX - link.pressStartX, e.clientY - link.pressStartY) >
          EDGE_CONNECT_METRICS.clickSlopPx;
        link.isPressing = false;
        // Arm click suppression for BOTH drag-connect end and click-to-click start so a trailing
        // click never passes through to an underlying button inside the 4px inner edge band.
        suppressNextClickRef.current = {
          x: e.clientX,
          y: e.clientY,
          expiresAtMs: performance.now() + 250,
        };
        if (moved) {
          const boardRects = link.board === "atlas" ? getAtlasCardRects() : getWorkspaceCardRects();
          const mag = findMagneticTarget(boardRects, e.clientX, e.clientY, link.sourceCardId);
          if (mag && !isBoardPairConnected(link.board, link.sourceCardId, mag.cardId)) {
            completeMagneticLink(link.board, link.sourceCardId, mag.cardId);
          }
          cancelActiveEdgeLink();
        }
      }
    };

    const onPointerCancel = (e: globalThis.PointerEvent) => {
      if (e.pointerType === "touch") {
        return;
      }
      discardingDraftWorkspaceRef.current = false;
      pointerStateRef.current = {
        ...pointerStateRef.current,
        buttons: 0,
        inside: false,
        overQuickDelete: false,
      };
      if (cardDragRef.current && e.pointerId === cardDragRef.current.pointerId) {
        finishCardDragRef.current?.(false);
      }
      if (edgeLinkRef.current) {
        cancelActiveEdgeLink();
      } else if (edgeHotRef.current) {
        edgeHotRef.current = null;
        clearEdgeHighlightClasses();
      }
    };

    const onDocumentClickCapture = (e: MouseEvent) => {
      const targetEl = e.target instanceof Element ? e.target : null;
      if (targetEl?.closest(".hud")) {
        cancelAtlasPendingClick();
      }
      const pending = suppressNextClickRef.current;
      if (!pending) return;
      if (performance.now() > pending.expiresAtMs) {
        suppressNextClickRef.current = null;
        return;
      }
      if (
        targetEl?.closest(
          ".edge-disconnect-btn, .edge-undo-pill, .hud, .popover-menu, .drawer, [data-ui-overlay]",
        )
      ) {
        suppressNextClickRef.current = null;
        return;
      }
      const dist = Math.hypot(e.clientX - pending.x, e.clientY - pending.y);
      suppressNextClickRef.current = null;
      if (dist <= 12) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onDocumentDblClickCapture = (e: MouseEvent) => {
      const suppressUntil = suppressNextDblClickUntilMsRef.current;
      if (suppressUntil < 0 || performance.now() > suppressUntil) {
        return;
      }
      const targetEl = e.target instanceof Element ? e.target : null;
      if (
        targetEl?.closest(".stage") &&
        !targetEl.closest(
          ".hud, .drawer, .popover-menu, [data-ui-overlay], [data-right-panel-resize], .unified-panel",
        )
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      if (touchCtrlRef.current.isActive()) {
        e.preventDefault();
      }
      if (edgeLinkRef.current) {
        e.preventDefault();
        cancelActiveEdgeLink();
      }
    };

    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    document.addEventListener("click", onDocumentClickCapture, true);
    document.addEventListener("dblclick", onDocumentDblClickCapture, true);
    document.addEventListener("contextmenu", onContextMenu);

    return () => {
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
      document.removeEventListener("click", onDocumentClickCapture, true);
      document.removeEventListener("dblclick", onDocumentDblClickCapture, true);
      document.removeEventListener("contextmenu", onContextMenu);
      clearEdgeHighlightClasses();
    };
  }, [
    cancelActiveEdgeLink,
    cancelAtlasPendingClick,
    clearEdgeHighlightClasses,
    clearHoveredEdgeOverlay,
    clearLongPressActionTarget,
    clearTouchConnectMode,
    completeMagneticLink,
    disconnectEdge,
    getAtlasCardRects,
    getWorkspaceCardRects,
    isBoardPairConnected,
    resolveEdgeDisconnectBtnPos,
  ]);

  // Focus inline draft canvas editor when opened (avoids a11y autoFocus attribute)
  const hasDraftWorkspace = draftWorkspace !== null;
  useEffect(() => {
    if (hasDraftWorkspace) {
      draftEditorHandleRef.current?.focus();
    }
  }, [hasDraftWorkspace]);

  // Close bottom-left creation type menu on outside click
  useEffect(() => {
    if (!dockMenuOpen) return;
    const onOutside = (e: globalThis.PointerEvent) => {
      if (dockWrapRef.current && !dockWrapRef.current.contains(e.target as Node)) {
        setDockMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onOutside, true);
    return () => document.removeEventListener("pointerdown", onOutside, true);
  }, [dockMenuOpen]);

  // ===== Home Atlas Plan B Pointer Handlers (1:1 Doc-Card Drag/Click, Blank Pan — ZERO Rotation!) =====
  const handlePanOverrideClickCapture = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    if (
      wsPanOverrideActiveRef.current ||
      atlasPanOverrideActiveRef.current ||
      (panOverrideSuppressClickUntilMsRef.current >= 0 &&
        performance.now() <= panOverrideSuppressClickUntilMsRef.current)
    ) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const handleAtlasLayerPointerDownCapture = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "touch") {
        return;
      }
      const isPanOverride = e.button === 1 || (spacePanHeldRef.current && e.button === 0);
      if (!isPanOverride) {
        return;
      }
      if (
        portalRef.current.getMode() !== "atlas" ||
        edgeLinkRef.current ||
        settingsTabRef.current !== null ||
        authGateVisibleRef.current
      ) {
        return;
      }
      const target = e.target as HTMLElement;
      if (
        target.closest(".hud") ||
        target.closest("[data-ui-overlay]") ||
        target.closest("[data-right-panel-resize], .unified-panel")
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (spacePanHeldRef.current) {
        spacePanDraggedRef.current = true;
      }
      atlasPanOverrideActiveRef.current = true;
      discardingDraftWorkspaceRef.current = false;
      cancelAtlasPendingClick();
      cameraFlyRef.current = null;
      pendingAtlasJumpRef.current = null;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      atlasCamRef.current.vx = 0;
      atlasCamRef.current.vy = 0;
      atlasPanRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        camX: atlasCamRef.current.x,
        camY: atlasCamRef.current.y,
        history: [{ x: e.clientX, y: e.clientY, timeMs: performance.now() }],
      };
    },
    [cancelAtlasPendingClick],
  );

  const handleAtlasLayerPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "touch") {
        return;
      }
      if (edgeLinkRef.current || settingsTabRef.current !== null || authGateVisibleRef.current) {
        return;
      }
      const target = e.target as HTMLElement;
      const isPanOverride = e.button === 1 || (spacePanHeldRef.current && e.button === 0);
      if (
        target.closest(".hud") ||
        target.closest("[data-ui-overlay]") ||
        target.closest("[data-right-panel-resize], .unified-panel")
      ) {
        return;
      }
      if (!isPanOverride && target.closest(".doc-card")) {
        return;
      }
      if (isPanOverride) {
        e.preventDefault();
      }
      discardingDraftWorkspaceRef.current = false;
      const mode = portalRef.current.getMode();
      if (mode !== "atlas") {
        return;
      }
      if (leftSidebarOpenRef.current && !leftSidebarPinnedRef.current) {
        e.stopPropagation();
        floatingSidebarDismissedAtRef.current = performance.now();
        setLeftSidebarVisibility(false);
        return;
      }
      cancelAtlasPendingClick();
      cameraFlyRef.current = null;
      pendingAtlasJumpRef.current = null;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      atlasCamRef.current.vx = 0;
      atlasCamRef.current.vy = 0;
      atlasPanRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        camX: atlasCamRef.current.x,
        camY: atlasCamRef.current.y,
        history: [{ x: e.clientX, y: e.clientY, timeMs: performance.now() }],
      };
    },
    [cancelAtlasPendingClick, setLeftSidebarVisibility],
  );

  const handleDocCardPointerDown = useCallback(
    (ws: Workspace, e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "touch") return;
      if (edgeLinkRef.current || authGateVisibleRef.current) return;
      if (e.button !== 0 || spacePanHeldRef.current) return;
      const targetEl = e.target as HTMLElement | null;
      if (
        targetEl?.closest(
          ".doc-card__summary-input, .card-quick-delete, [data-card-quick-delete], [data-no-drag]",
        )
      ) {
        e.stopPropagation();
        return;
      }
      const mode = portalRef.current.getMode();
      if (mode === "exiting") {
        e.stopPropagation();
        enterWorkspace(ws.id);
        return;
      }
      if (mode !== "atlas") return;

      cancelAtlasPendingClick();
      cameraFlyRef.current = null;
      pendingAtlasJumpRef.current = null;
      e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      docCardGlideRef.current.delete(ws.id);
      if (editingAtlasSummaryIdRef.current !== ws.id) {
        atlasPressedIdRef.current = ws.id;
        e.currentTarget.classList.add("is-pressed");
      }
      atlasDragRef.current = {
        workspaceId: ws.id,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startWorldX: ws.x,
        startWorldY: ws.y,
        currentWorldX: ws.x,
        currentWorldY: ws.y,
        moved: false,
      };
    },
    [cancelAtlasPendingClick, enterWorkspace],
  );

  const handleAtlasLayerPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const now = performance.now();
      if (atlasDragRef.current) {
        const drag = atlasDragRef.current;
        if (
          Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) >
          EDGE_CONNECT_METRICS.clickSlopPx
        ) {
          drag.moved = true;
          cancelAtlasPendingClick();
          docCardElementsRef.current.get(drag.workspaceId)?.classList.remove("is-pressed");
        }
        if (drag.moved) {
          const z = sanitizeZoom(atlasCamRef.current.zoom, 1);
          drag.currentWorldX = drag.startWorldX + (e.clientX - drag.startClientX) / z;
          drag.currentWorldY = drag.startWorldY + (e.clientY - drag.startClientY) / z;
          const el = docCardElementsRef.current.get(drag.workspaceId);
          if (el) {
            el.style.left = `${drag.currentWorldX}px`;
            el.style.top = `${drag.currentWorldY}px`;
            el.classList.add("is-dragging");
          }
        }
        return;
      }

      if (atlasPanRef.current) {
        if (spacePanHeldRef.current) {
          spacePanDraggedRef.current = true;
        }
        const pan = atlasPanRef.current;
        atlasCamRef.current.x = pan.camX + (e.clientX - pan.startX);
        atlasCamRef.current.y = pan.camY + (e.clientY - pan.startY);
        pan.history.push({ x: e.clientX, y: e.clientY, timeMs: now });
        while (pan.history.length > 2 && now - (pan.history[0]?.timeMs ?? now) > 80) {
          pan.history.shift();
        }
      }
    },
    [cancelAtlasPendingClick],
  );

  const handleAtlasLayerPointerUp = useCallback(() => {
    const now = performance.now();
    if (atlasDragRef.current) {
      const drag = atlasDragRef.current;
      atlasDragRef.current = null;
      const el = docCardElementsRef.current.get(drag.workspaceId);
      el?.classList.remove("is-dragging");

      if (!drag.moved) {
        if (editingAtlasSummaryIdRef.current === drag.workspaceId) {
          return;
        }
        // Owner-locked 220ms single-click delay with immediate 0.98 press scale feedback
        // to cleanly distinguish single-click enter from double-click inline summary edit.
        cancelAtlasPendingClick();
        atlasPressedIdRef.current = drag.workspaceId;
        el?.classList.add("is-pressed");
        const targetWsId = drag.workspaceId;
        atlasClickTimerRef.current = window.setTimeout(() => {
          atlasClickTimerRef.current = null;
          if (atlasPressedIdRef.current === targetWsId) {
            atlasPressedIdRef.current = null;
            docCardElementsRef.current.get(targetWsId)?.classList.remove("is-pressed");
          }
          if (
            atlasDragRef.current !== null ||
            atlasPanRef.current !== null ||
            searchOpenRef.current ||
            settingsTabRef.current !== null ||
            authGateVisibleRef.current ||
            dockMenuOpenRef.current ||
            draftWorkspaceRef.current !== null ||
            edgeLinkRef.current !== null
          ) {
            return;
          }
          if (
            isMountedRef.current &&
            portalRef.current.getMode() === "atlas" &&
            editingAtlasSummaryIdRef.current !== targetWsId
          ) {
            enterWorkspace(targetWsId);
          }
        }, ATLAS_LOD_METRICS.singleClickDelayMs);
        return;
      }

      const targetWs = workspacesRef.current.find((ws) => ws.id === drag.workspaceId);
      if (targetWs) {
        const { minWidth: fallbackDocWidth } = computeAtlasDocWidthBounds(fontScaleRef.current);
        const size = docCardSizesRef.current.get(targetWs.id);
        const w = size?.width ?? fallbackDocWidth;
        const h = size?.height ?? estimateDocCardHeight(targetWs.summary);
        const others = workspacesRef.current.map((ws) => {
          const s = docCardSizesRef.current.get(ws.id);
          return {
            id: ws.id,
            x: ws.x,
            y: ws.y,
            w: s?.width ?? fallbackDocWidth,
            h: s?.height ?? estimateDocCardHeight(ws.summary),
          };
        });
        const resolvedPos = findOpenAtlasSlot(
          drag.currentWorldX,
          drag.currentWorldY,
          w,
          h,
          others,
          targetWs.id,
          ATLAS_MIN_CARD_GAP_PX,
        );

        if (
          !reducedMotionRef.current &&
          Math.hypot(resolvedPos.x - drag.currentWorldX, resolvedPos.y - drag.currentWorldY) > 1
        ) {
          docCardGlideRef.current.set(targetWs.id, {
            x: drag.currentWorldX,
            y: drag.currentWorldY,
            vx: 0,
            vy: 0,
            tx: resolvedPos.x,
            ty: resolvedPos.y,
          });
        }

        const updatedAt = Date.now();
        const updatedWs: Workspace = {
          ...targetWs,
          x: resolvedPos.x,
          y: resolvedPos.y,
          updatedAt,
        };
        localMutationSeqRef.current += 1;
        setWorkspaces((prev) =>
          prev.map((ws) =>
            ws.id === drag.workspaceId
              ? { ...ws, x: resolvedPos.x, y: resolvedPos.y, updatedAt }
              : ws,
          ),
        );
        void persistWorkspaceToStorage(updatedWs);
      }
      void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
      return;
    }

    if (atlasPanRef.current) {
      const vel = computeReleaseVelocity(
        atlasPanRef.current.history,
        now,
        reducedMotionRef.current,
      );
      atlasCamRef.current.vx = vel.x;
      atlasCamRef.current.vy = vel.y;
      atlasPanRef.current = null;
      if (atlasPanOverrideActiveRef.current) {
        atlasPanOverrideActiveRef.current = false;
        panOverrideSuppressClickUntilMsRef.current = now + 400;
      }
    }
  }, [cancelAtlasPendingClick, enterWorkspace, persistWorkspaceToStorage]);

  const handleStartAtlasSummaryEdit = useCallback(
    (ws: Workspace, clickCoords?: { readonly x: number; readonly y: number } | null) => {
      cancelAtlasPendingClick();
      const composed = composeMarkdownDoc(ws.title, ws.summary);
      atlasEditClickCoordsRef.current = clickCoords ?? null;
      editingAtlasSummaryIdRef.current = ws.id;
      atlasSummaryDraftRef.current = composed;
      setEditingAtlasSummaryId(ws.id);
      setAtlasSummaryDraft(composed);
    },
    [cancelAtlasPendingClick],
  );

  const handleCancelAtlasSummaryEdit = useCallback(() => {
    editingAtlasSummaryIdRef.current = null;
    atlasEditClickCoordsRef.current = null;
    setEditingAtlasSummaryId(null);
  }, []);

  const handleCommitAtlasSummaryEdit = useCallback(
    (explicitDoc?: string) => {
      if (clearingLocalDataRef.current) {
        return;
      }
      const wsId = editingAtlasSummaryIdRef.current;
      if (!wsId) {
        return;
      }
      const rawDoc =
        explicitDoc !== undefined
          ? explicitDoc
          : (atlasEditorHandleRef.current?.flush() ?? atlasSummaryDraftRef.current);
      editingAtlasSummaryIdRef.current = null;
      atlasEditClickCoordsRef.current = null;
      setEditingAtlasSummaryId(null);

      const existing = workspacesRef.current.find((w) => w.id === wsId);
      if (!existing) {
        return;
      }
      const parsed = parseMarkdownDoc(rawDoc, {
        fallbackTitleWhenEmpty: existing.title || "未命名画布",
      });
      const nextTitle = parsed.title;
      const nextSummary = clampWorkspaceSummary(parsed.body);
      if (nextTitle === existing.title && nextSummary === existing.summary) {
        return;
      }
      const updatedAt = Date.now();
      const updatedWs: Workspace = {
        ...existing,
        title: nextTitle,
        summary: nextSummary,
        updatedAt,
      };
      localMutationSeqRef.current += 1;
      workspacesRef.current = workspacesRef.current.map((w) => (w.id === wsId ? updatedWs : w));
      setWorkspaces((prev) => prev.map((w) => (w.id === wsId ? updatedWs : w)));
      const screenPt = worldToScreen(atlasCamRef.current, existing.x, existing.y);
      scheduleUndoAction({
        type: "workspace_edit",
        workspaceId: wsId,
        previousTitle: existing.title,
        previousSummary: existing.summary,
        x: Math.max(80, Math.min(viewportSizeRef.current.width - 80, screenPt.x)),
        y: Math.max(80, Math.min(viewportSizeRef.current.height - 80, screenPt.y - 24)),
        expiresAt: performance.now() + EDGE_CONNECT_METRICS.undoDurationMs,
      });
      void persistWorkspaceToStorage(updatedWs);
    },
    [persistWorkspaceToStorage, scheduleUndoAction],
  );
  handleCommitAtlasSummaryEditRef.current = handleCommitAtlasSummaryEdit;

  const spawnAtlasDraftAtScreenPoint = useCallback(
    (clientX: number, clientY: number) => {
      cancelAtlasPendingClick();
      if (
        portalRef.current.getMode() !== "atlas" ||
        edgeLinkRef.current ||
        settingsTabRef.current !== null ||
        authGateVisibleRef.current
      ) {
        return;
      }
      if (leftSidebarOpenRef.current && !leftSidebarPinnedRef.current) {
        floatingSidebarDismissedAtRef.current = performance.now();
        setLeftSidebarVisibility(false);
        return;
      }
      if (performance.now() - floatingSidebarDismissedAtRef.current < 500) {
        return;
      }
      const worldPos = screenToWorld(atlasCamRef.current, clientX, clientY);
      const nextDraft = {
        x: worldPos.x - INTERACTION_METRICS.blankSpawnOffsetX,
        y: worldPos.y - INTERACTION_METRICS.blankSpawnOffsetY,
        title: "",
      };
      discardingDraftWorkspaceRef.current = false;
      draftWorkspaceRef.current = nextDraft;
      setDraftWorkspace(nextDraft);
    },
    [cancelAtlasPendingClick, setLeftSidebarVisibility],
  );

  const handleAtlasLayerDoubleClick = useCallback(
    (e: MouseEvent) => {
      if (
        suppressNextDblClickUntilMsRef.current >= 0 &&
        performance.now() <= suppressNextDblClickUntilMsRef.current
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          ".doc-card, .hud, .search-bar, .popover-menu, .drawer, .edge-disconnect-btn, .edge-undo-pill, [data-ui-overlay], [data-right-panel-resize], .unified-panel",
        )
      ) {
        return;
      }
      spawnAtlasDraftAtScreenPoint(e.clientX, e.clientY);
    },
    [spawnAtlasDraftAtScreenPoint],
  );

  const handleAtlasLayerPointerCancel = useCallback(() => {
    cancelAtlasPendingClick();
    if (atlasDragRef.current) {
      const drag = atlasDragRef.current;
      atlasDragRef.current = null;
      const el = docCardElementsRef.current.get(drag.workspaceId);
      if (el) {
        el.classList.remove("is-dragging");
        el.style.left = `${drag.startWorldX}px`;
        el.style.top = `${drag.startWorldY}px`;
      }
      void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
    }
    atlasPanRef.current = null;
    if (atlasPanOverrideActiveRef.current) {
      atlasPanOverrideActiveRef.current = false;
      panOverrideSuppressClickUntilMsRef.current = performance.now() + 400;
    }
  }, [cancelAtlasPendingClick]);

  // Native non-passive wheel & Safari gesture listeners for Atlas (Zoom-to-Dive) and Workspace
  useEffect(() => {
    const atlasLayer = atlasLayerRef.current;
    const wsLayer = workspaceLayerRef.current;
    if (!atlasLayer || !wsLayer) {
      return;
    }

    const onAtlasWheel = (e: WheelEvent) => {
      if (settingsTabRef.current !== null || authGateVisibleRef.current) {
        return;
      }
      if (shouldAllowNativeWheelScroll(e.target, e)) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
        return;
      }
      const now = performance.now();
      const action = classifyWheelInput(
        wheelSessionRef.current,
        {
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          wheelDeltaY: extractWheelDeltaY(e),
          timestampMs: e.timeStamp > 0 ? e.timeStamp : now,
        },
        canvasWheelModeRef.current,
        detectedWheelDeviceRef.current,
      );
      if (action.detectedDevice !== null) {
        recordWheelDetection(action.detectedDevice);
      }
      if (action.kind === "noop") {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
        return;
      }
      e.preventDefault();
      cancelAtlasPendingClick();
      cameraFlyRef.current = null;
      pendingAtlasJumpRef.current = null;
      if (portalRef.current.getMode() !== "atlas") return;
      lastWheelAtMsRef.current = now;
      if (action.kind === "pan") {
        atlasCamRef.current.x += action.dx;
        atlasCamRef.current.y += action.dy;
        atlasCamRef.current.vx = 0;
        atlasCamRef.current.vy = 0;
        return;
      }
      if (action.kind === "zoom") {
        const result = diveCtrlRef.current.applyPinchZoom(
          atlasCamRef.current,
          e.clientX,
          e.clientY,
          action.scaleFactor,
          getAtlasCardRects(),
          now,
        );
        if (result.committedCardId) {
          enterWorkspace(result.committedCardId, { zoomed: true });
        }
      }
    };

    const onAtlasGestureStart = (e: Event) => {
      if (settingsTabRef.current !== null || authGateVisibleRef.current) return;
      if (shouldAllowNativeWheelScroll(e.target)) {
        e.preventDefault();
        return;
      }
      const ge = e as SafariGestureEvent;
      ge.preventDefault();
      const gestureTs = ge.timeStamp > 0 ? ge.timeStamp : performance.now();
      beginSafariGestureSession(wheelSessionRef.current, gestureTs);
      recordWheelDetection("trackpad");
      cancelAtlasPendingClick();
      cameraFlyRef.current = null;
      pendingAtlasJumpRef.current = null;
      safariGestureRef.current = { scale: ge.scale || 1, rotation: ge.rotation || 0 };
    };

    const onAtlasGestureChange = (e: Event) => {
      if (settingsTabRef.current !== null || authGateVisibleRef.current) return;
      if (shouldAllowNativeWheelScroll(e.target)) {
        e.preventDefault();
        return;
      }
      const ge = e as SafariGestureEvent;
      ge.preventDefault();
      if (portalRef.current.getMode() !== "atlas") return;
      const prev = safariGestureRef.current;
      if (!prev) return;
      const now = performance.now();
      touchSafariGestureSession(wheelSessionRef.current, ge.timeStamp > 0 ? ge.timeStamp : now);
      lastWheelAtMsRef.current = now;
      const delta = classifySafariGesture(prev.scale, ge.scale, prev.rotation, ge.rotation);
      const { width, height } = viewportSizeRef.current;
      // NOTE: Home Atlas has NO rotation (Spec §1) — Safari gesture rotation is intentionally ignored!
      const result = diveCtrlRef.current.applyPinchZoom(
        atlasCamRef.current,
        ge.clientX ?? width / 2,
        ge.clientY ?? height / 2,
        delta.scaleFactor,
        getAtlasCardRects(),
        now,
      );
      if (result.committedCardId) {
        safariGestureRef.current = null;
        endSafariGestureSession(wheelSessionRef.current);
        enterWorkspace(result.committedCardId, { zoomed: true });
        return;
      }
      safariGestureRef.current = { scale: ge.scale, rotation: ge.rotation };
    };

    const onAtlasGestureEnd = () => {
      safariGestureRef.current = null;
      endSafariGestureSession(wheelSessionRef.current);
    };

    const onWsWheel = (e: WheelEvent) => {
      if (settingsTabRef.current !== null || authGateVisibleRef.current) {
        return;
      }
      if (shouldAllowNativeWheelScroll(e.target, e)) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
        return;
      }
      const now = performance.now();
      const action = classifyWheelInput(
        wheelSessionRef.current,
        {
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          wheelDeltaY: extractWheelDeltaY(e),
          timestampMs: e.timeStamp > 0 ? e.timeStamp : now,
        },
        canvasWheelModeRef.current,
        detectedWheelDeviceRef.current,
      );
      if (action.detectedDevice !== null) {
        recordWheelDetection(action.detectedDevice);
      }
      if (action.kind === "noop") {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
        }
        return;
      }
      e.preventDefault();
      cameraFlyRef.current = null;
      pendingSearchJumpRef.current = null;
      if (portalRef.current.getMode() !== "workspace") return;
      lastUserCanvasInteractionAtRef.current = Date.now();
      lastWheelAtMsRef.current = now;
      if (activeSelectionRef.current !== null) {
        clearActiveSelection(now);
      }
      movingUntilMsRef.current = now + 150;

      if (action.kind === "pan") {
        wsCamRef.current.x += action.dx;
        wsCamRef.current.y += action.dy;
        wsCamRef.current.vx = 0;
        wsCamRef.current.vy = 0;
        scheduleCurrentCameraSave("workspace");
        return;
      }

      if (action.kind === "zoom") {
        // P1-2: Enforce 300ms post-dive pinch lock so inertial trackpad momentum never blasts workspace zoom
        if (diveCtrlRef.current.isPinchSuppressed(now)) {
          return;
        }
        const minZ = MOTION_TOKENS.lod.wsMinZoom;
        if (wsCamRef.current.zoom <= minZ * 1.005 && action.scaleFactor < 1) {
          const committed = overPullCtrlRef.current.addInput(-Math.log(action.scaleFactor), now);
          const hintOpacity = overPullCtrlRef.current.getHintOpacity();
          if (overPullRef.current) {
            overPullRef.current.style.opacity = String(hintOpacity);
            lastOverPullOpacityRef.current = hintOpacity;
          }
          if (committed) {
            exitWorkspace();
          }
          return;
        }
        overPullCtrlRef.current.relieve(0.04);
        const hintOpacity = overPullCtrlRef.current.getHintOpacity();
        if (overPullRef.current) {
          overPullRef.current.style.opacity = String(hintOpacity);
          lastOverPullOpacityRef.current = hintOpacity;
        }
        zoomAtPoint(
          wsCamRef.current,
          e.clientX,
          e.clientY,
          action.scaleFactor,
          MOTION_TOKENS.lod.wsMinZoom,
          MOTION_TOKENS.lod.wsMaxZoom,
        );
        scheduleCurrentCameraSave("workspace");
      }
    };

    const onWsGestureStart = (e: Event) => {
      if (settingsTabRef.current !== null || authGateVisibleRef.current) return;
      if (shouldAllowNativeWheelScroll(e.target)) {
        e.preventDefault();
        return;
      }
      const ge = e as SafariGestureEvent;
      ge.preventDefault();
      const gestureTs = ge.timeStamp > 0 ? ge.timeStamp : performance.now();
      beginSafariGestureSession(wheelSessionRef.current, gestureTs);
      recordWheelDetection("trackpad");
      lastUserCanvasInteractionAtRef.current = Date.now();
      cameraFlyRef.current = null;
      pendingSearchJumpRef.current = null;
      safariGestureRef.current = { scale: ge.scale || 1, rotation: ge.rotation || 0 };
    };

    const onWsGestureChange = (e: Event) => {
      if (settingsTabRef.current !== null || authGateVisibleRef.current) return;
      if (shouldAllowNativeWheelScroll(e.target)) {
        e.preventDefault();
        return;
      }
      const ge = e as SafariGestureEvent;
      ge.preventDefault();
      const prev = safariGestureRef.current;
      if (!prev) return;
      const now = performance.now();
      touchSafariGestureSession(wheelSessionRef.current, ge.timeStamp > 0 ? ge.timeStamp : now);
      lastWheelAtMsRef.current = now;
      // P1-2: Continuously suppress workspace pinch zooming while transitioning in AND for 300ms after landing
      if (
        portalRef.current.getMode() !== "workspace" ||
        diveCtrlRef.current.isPinchSuppressed(now)
      ) {
        safariGestureRef.current = { scale: ge.scale, rotation: ge.rotation };
        return;
      }
      if (activeSelectionRef.current !== null) {
        clearActiveSelection(now);
      }
      const delta = classifySafariGesture(prev.scale, ge.scale, prev.rotation, ge.rotation);
      const { width, height } = viewportSizeRef.current;
      movingUntilMsRef.current = now + 150;
      const minZ = MOTION_TOKENS.lod.wsMinZoom;
      if (wsCamRef.current.zoom <= minZ * 1.005 && delta.scaleFactor < 1) {
        const committed = overPullCtrlRef.current.addInput(-Math.log(delta.scaleFactor), now);
        const hintOpacity = overPullCtrlRef.current.getHintOpacity();
        if (overPullRef.current) {
          overPullRef.current.style.opacity = String(hintOpacity);
          lastOverPullOpacityRef.current = hintOpacity;
        }
        if (committed) {
          safariGestureRef.current = null;
          endSafariGestureSession(wheelSessionRef.current);
          exitWorkspace();
          return;
        }
      } else {
        overPullCtrlRef.current.relieve(0.04);
        zoomAtPoint(
          wsCamRef.current,
          ge.clientX ?? width / 2,
          ge.clientY ?? height / 2,
          delta.scaleFactor,
          MOTION_TOKENS.lod.wsMinZoom,
          MOTION_TOKENS.lod.wsMaxZoom,
        );
      }
      safariGestureRef.current = { scale: ge.scale, rotation: ge.rotation };
    };

    const onWsGestureEnd = () => {
      safariGestureRef.current = null;
      endSafariGestureSession(wheelSessionRef.current);
      overPullCtrlRef.current.endGesture();
    };

    const onGestureSessionReset = () => {
      safariGestureRef.current = null;
      resetWheelSessionState(wheelSessionRef.current);
    };

    atlasLayer.addEventListener("wheel", onAtlasWheel, { passive: false });
    atlasLayer.addEventListener("gesturestart", onAtlasGestureStart, { passive: false });
    atlasLayer.addEventListener("gesturechange", onAtlasGestureChange, { passive: false });
    atlasLayer.addEventListener("gestureend", onAtlasGestureEnd);

    wsLayer.addEventListener("wheel", onWsWheel, { passive: false });
    wsLayer.addEventListener("gesturestart", onWsGestureStart, { passive: false });
    wsLayer.addEventListener("gesturechange", onWsGestureChange, { passive: false });
    wsLayer.addEventListener("gestureend", onWsGestureEnd);

    window.addEventListener("blur", onGestureSessionReset);
    document.addEventListener("visibilitychange", onGestureSessionReset);

    return () => {
      safariGestureRef.current = null;
      resetWheelSessionState(wheelSessionRef.current);
      atlasLayer.removeEventListener("wheel", onAtlasWheel);
      atlasLayer.removeEventListener("gesturestart", onAtlasGestureStart);
      atlasLayer.removeEventListener("gesturechange", onAtlasGestureChange);
      atlasLayer.removeEventListener("gestureend", onAtlasGestureEnd);

      wsLayer.removeEventListener("wheel", onWsWheel);
      wsLayer.removeEventListener("gesturestart", onWsGestureStart);
      wsLayer.removeEventListener("gesturechange", onWsGestureChange);
      wsLayer.removeEventListener("gestureend", onWsGestureEnd);

      window.removeEventListener("blur", onGestureSessionReset);
      document.removeEventListener("visibilitychange", onGestureSessionReset);
    };
  }, [
    cancelAtlasPendingClick,
    clearActiveSelection,
    enterWorkspace,
    exitWorkspace,
    getAtlasCardRects,
    recordWheelDetection,
    scheduleCurrentCameraSave,
  ]);

  // ===== Workspace Pan & Whole-Card RAF translate3d Drag Handlers (ZERO per-frame setState / layout reads) =====
  const finishCardDrag = useCallback(
    (commit: boolean) => {
      const drag = cardDragRef.current;
      if (!drag) {
        return;
      }
      cardDragRef.current = null;
      try {
        drag.captureEl?.releasePointerCapture?.(drag.pointerId);
      } catch {
        // Ignore if pointer capture was already released.
      }
      const el = cardElementsRef.current.get(drag.nodeId);
      if (el) {
        el.classList.remove("is-dragging");
        el.style.transform = "";
      }
      if (draggingCardIdRef.current !== null) {
        setDraggingCardId(null);
      }

      if (!drag.moved) {
        if (commit && canvasEditingNodeIdRef.current !== drag.nodeId) {
          armSuppressNextCardClick(drag.nodeId);
          if (isMobileViewportRef.current) {
            openRightPanelForNodeRef.current?.(drag.nodeId);
          } else {
            handleDesktopCardTapRef.current?.(drag.nodeId, {
              clientX: drag.startClientX,
              clientY: drag.startClientY,
              onTitleArea: drag.startedOnTitleArea,
            });
          }
        }
        return;
      }

      // Suppress trailing browser `click` after a drag so dragging NEVER toggles expanded state or panel!
      armSuppressNextCardClick(drag.nodeId);
      expandStateMachineRef.current.handleDragEnd();

      const committed = wsPhysicsRef.current.endDrag(commit);
      const wsId = activeWorkspaceIdRef.current;
      if (commit && committed && wsId) {
        if (el) {
          el.style.left = `${committed.x}px`;
          el.style.top = `${committed.y}px`;
        }
        const bundle = workspaceContentRef.current[wsId];
        const targetNode = bundle?.nodes.find((node) => node.id === drag.nodeId);
        if (bundle && targetNode) {
          markNodePinned(wsId, drag.nodeId);
          const movedStamp = Date.now();
          const dx = committed.x - targetNode.x;
          const dy = committed.y - targetNode.y;
          const collapsedHiddenIds =
            subtreeCollapseRef.current.workspaceId === wsId &&
            subtreeCollapseRef.current.isNodeCollapsed(drag.nodeId)
              ? computeSubtreeCollapseState(bundle.nodes, bundle.edges, new Set([drag.nodeId]))
                  .hiddenNodeIds
              : null;
          const movedNodesToPersist: CanvasNode[] = [];
          const nextNodes = bundle.nodes.map((node) => {
            if (node.id === drag.nodeId) {
              const movedNode: CanvasNode = {
                ...node,
                x: committed.x,
                y: committed.y,
                updatedAt: movedStamp,
              };
              movedNodesToPersist.push(movedNode);
              return movedNode;
            }
            if (collapsedHiddenIds?.has(node.id) && node.deletedAt === null) {
              const shiftedChild: CanvasNode = {
                ...node,
                x: node.x + dx,
                y: node.y + dy,
                updatedAt: movedStamp,
              };
              movedNodesToPersist.push(shiftedChild);
              return shiftedChild;
            }
            return node;
          });
          localMutationSeqRef.current += 1;
          workspaceContentRef.current = {
            ...workspaceContentRef.current,
            [wsId]: {
              ...bundle,
              nodes: nextNodes,
            },
          };
          setWorkspaceContent((prev) => {
            const cur = prev[wsId];
            if (!cur) return prev;
            return {
              ...prev,
              [wsId]: {
                ...cur,
                nodes: cur.nodes.map((node) => {
                  if (node.id === drag.nodeId) {
                    return { ...node, x: committed.x, y: committed.y, updatedAt: movedStamp };
                  }
                  if (collapsedHiddenIds?.has(node.id) && node.deletedAt === null) {
                    return { ...node, x: node.x + dx, y: node.y + dy, updatedAt: movedStamp };
                  }
                  return node;
                }),
              },
            };
          });
          for (const moved of movedNodesToPersist) {
            if (transientNewNodeIdRef.current !== moved.id) {
              void persistNodeToStorage(
                moved,
                isNodeActivelyStreaming(moved) ? { skipOutbox: true } : undefined,
              );
            }
          }
        }
      } else if (!commit) {
        // Physics node coordinates already rolled back by endDrag(false); sync DOM style cleanly.
        if (el) {
          el.style.left = `${drag.startNodeX}px`;
          el.style.top = `${drag.startNodeY}px`;
        }
      }
      void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
    },
    [armSuppressNextCardClick, isNodeActivelyStreaming, markNodePinned, persistNodeToStorage],
  );
  finishCardDragRef.current = finishCardDrag;

  const exitEditingNode = useCallback(() => {
    const prevEditingId = canvasEditingNodeIdRef.current;
    if (prevEditingId === null) {
      return;
    }
    // P1-1: Synchronously flush any pending debounced editor text BEFORE cleanupOrPromoteTransientNode
    // checks whether the card is empty!
    flushActiveNodeEditor(prevEditingId);
    canvasEditingNodeIdRef.current = null;
    setCanvasEditingNodeId(null);
    setLossyConversionNodeId(null);
    focusedCardIdsRef.current.delete(prevEditingId);

    const wsId = activeWorkspaceIdRef.current;
    if (wsId && transientNewNodeIdRef.current === prevEditingId) {
      cleanupOrPromoteTransientNode(wsId);
    }
    syncFrozenCards(performance.now());
  }, [cleanupOrPromoteTransientNode, flushActiveNodeEditor, syncFrozenCards]);

  const selectWordInAiBodyFromDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const NON_SELECTABLE_SELECTOR =
      ".md__code-head, .md__code-lang, sup, .card__anchor, [data-non-selectable]";
    const target = event.target as HTMLElement | null;
    if (target?.closest(NON_SELECTABLE_SELECTOR)) {
      return;
    }
    const bodyEl = target?.closest<HTMLElement>("[data-card-body-id]");
    if (!bodyEl || typeof window === "undefined") {
      return;
    }

    let textNode: Text | null = null;
    let charOffset = 0;

    const docWithCaret = document as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };

    if (typeof docWithCaret.caretPositionFromPoint === "function") {
      const pos = docWithCaret.caretPositionFromPoint(event.clientX, event.clientY);
      if (
        pos?.offsetNode &&
        pos.offsetNode.nodeType === Node.TEXT_NODE &&
        bodyEl.contains(pos.offsetNode) &&
        !pos.offsetNode.parentElement?.closest(NON_SELECTABLE_SELECTOR)
      ) {
        textNode = pos.offsetNode as Text;
        charOffset = pos.offset;
      }
    } else if (typeof docWithCaret.caretRangeFromPoint === "function") {
      const range = docWithCaret.caretRangeFromPoint(event.clientX, event.clientY);
      if (
        range?.startContainer &&
        range.startContainer.nodeType === Node.TEXT_NODE &&
        bodyEl.contains(range.startContainer) &&
        !range.startContainer.parentElement?.closest(NON_SELECTABLE_SELECTOR)
      ) {
        textNode = range.startContainer as Text;
        charOffset = range.startOffset;
      }
    }

    // Fallback (e.g., JSDOM or element target without caretRangeFromPoint): locate first selectable text node in clicked target
    if (!textNode && target && bodyEl.contains(target)) {
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        if (
          current.nodeType === Node.TEXT_NODE &&
          (current.textContent ?? "").trim().length > 0 &&
          !current.parentElement?.closest(NON_SELECTABLE_SELECTOR)
        ) {
          textNode = current as Text;
          const text = textNode.data;
          charOffset = Math.min(
            Math.max(0, Math.floor(text.length / 2)),
            Math.max(0, text.length - 1),
          );
          break;
        }
        current = walker.nextNode();
      }
    }

    if (!textNode || textNode.data.length === 0) {
      return;
    }

    const bounds = findWordBoundsAtOffset(textNode.data, charOffset, "zh");
    if (!bounds) {
      return;
    }

    const sel = window.getSelection();
    if (!sel) {
      return;
    }
    const wordRange = document.createRange();
    wordRange.setStart(textNode, bounds.start);
    wordRange.setEnd(textNode, bounds.end);
    sel.removeAllRanges();
    sel.addRange(wordRange);
    evaluateSelectionRef.current?.();
  }, []);

  const closeRightPanel = useCallback(() => {
    const prev = rightPanelRef.current;
    const prevId = prev.nodeId;
    if (!prev.open && prevId === null) {
      return;
    }
    unifiedPanelHandleRef.current?.flush();
    const wsId = activeWorkspaceIdRef.current;
    if (wsId) {
      savedWorkspacePanelStateRef.current.set(wsId, {
        open: false,
        mode: prev.mode,
        nodeId: prevId,
      });
      persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
    }
    rightPanelRef.current = CLOSED_RIGHT_PANEL;
    setRightPanel(CLOSED_RIGHT_PANEL);
    panelInputFocusedRef.current = false;
    setPanelInputFocused(false);
    setLossyConversionNodeId(null);
    setChatMentionOpen(false);
    setChatContextPopoverOpen(false);
    setPreviewTargetNodeIds((prev) => (prev.size === 0 ? prev : new Set()));
    setChatJumpRequest(null);
    clearChatAutoFocus();
    if (prevId && activeSelectionRef.current?.sourceNodeId === prevId) {
      window.getSelection()?.removeAllRanges();
      clearActiveSelection(performance.now());
    }
    if (
      prevId &&
      transientNewNodeIdRef.current === prevId &&
      canvasEditingNodeIdRef.current !== prevId
    ) {
      cleanupOrPromoteTransientNode(activeWorkspaceIdRef.current);
    }
  }, [cleanupOrPromoteTransientNode, clearActiveSelection, clearChatAutoFocus]);
  closeRightPanelRef.current = closeRightPanel;

  /**
   * Single unified camera avoidance formula (v0.4):
   * - When `forceCenter` is true (e.g. "定位"), smoothly centers the card in the visible area left of UnifiedRightPanel.
   * - Otherwise, if the card's right edge would be occluded by UnifiedRightPanel (or outside viewport), shifts smoothly left.
   */
  const flyCameraToCardLeftOfPanel = useCallback(
    (nodeId: string, options?: { readonly pulse?: boolean; readonly forceCenter?: boolean }) => {
      const wsId = activeWorkspaceIdRef.current;
      const targetNode = wsId
        ? workspaceContentRef.current[wsId]?.nodes.find(
            (n) => n.id === nodeId && n.deletedAt === null,
          )
        : undefined;
      if (!targetNode) {
        return;
      }
      if (wsId) {
        revealNodesInWorkspaceRef.current?.(wsId, [nodeId]);
      }
      if (suppressNextCardClickRef.current && suppressNextCardClickRef.current.nodeId !== nodeId) {
        suppressNextCardClickRef.current = null;
      }
      const { width, height } = viewportSizeRef.current;
      const cam = wsCamRef.current;
      const panelW = computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current);
      const leftEdge = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 16;
      const rightEdge = Math.max(leftEdge + 120, width - panelW - RIGHT_PANEL_EDGE_GAP_PX * 2);
      const nodeH = cardHeightsRef.current.get(nodeId) ?? targetNode.height ?? 240;

      if (isMobileViewportRef.current || width < 768) {
        let sat = 0;
        if (typeof window !== "undefined" && typeof document !== "undefined") {
          const parsedSat = Number.parseFloat(
            window.getComputedStyle(document.documentElement).getPropertyValue("--sat"),
          );
          if (Number.isFinite(parsedSat) && parsedSat > 0) sat = parsedSat;
        }
        const targetScreenCx = width / 2;
        const targetScreenCy = computeMobileHalfCardCenterY(height, sat, 48);
        const cardCx = targetNode.x + targetNode.width / 2;
        const cardCy = targetNode.y + nodeH / 2;
        const tx = targetScreenCx - cardCx * cam.zoom;
        const ty = targetScreenCy - cardCy * cam.zoom;
        if (reducedMotionRef.current) {
          cam.x = tx;
          cam.y = ty;
          cam.vx = 0;
          cam.vy = 0;
          syncVisibleNodeIds();
        } else {
          cameraFlyRef.current = {
            board: "workspace",
            tx,
            ty,
            tz: cam.zoom,
            onArrived: () => syncVisibleNodeIds(),
          };
        }
      } else if (options?.forceCenter) {
        const targetScreenCx = width < 1100 ? width / 2 : (leftEdge + rightEdge) / 2;
        const targetScreenCy = height / 2;
        const cardCx = targetNode.x + targetNode.width / 2;
        const cardCy = targetNode.y + nodeH / 2;
        const tx = targetScreenCx - cardCx * cam.zoom;
        const ty = targetScreenCy - cardCy * cam.zoom;

        if (reducedMotionRef.current) {
          cam.x = tx;
          cam.y = ty;
          cam.vx = 0;
          cam.vy = 0;
          syncVisibleNodeIds();
        } else {
          cameraFlyRef.current = {
            board: "workspace",
            tx,
            ty,
            tz: cam.zoom,
            onArrived: () => syncVisibleNodeIds(),
          };
        }
      } else if (width >= 1100) {
        const projectedLeftX = worldToScreen(cam, targetNode.x, targetNode.y).x;
        const projectedRightX = worldToScreen(cam, targetNode.x + targetNode.width, targetNode.y).x;
        if (projectedRightX > rightEdge) {
          const rawShiftX = rightEdge - projectedRightX;
          const maxAllowedLeftShift = Math.min(0, leftEdge - projectedLeftX);
          const shiftX = Math.max(rawShiftX, maxAllowedLeftShift);
          if (shiftX < -0.5) {
            if (reducedMotionRef.current) {
              cam.x += shiftX;
              cam.vx = 0;
              cam.vy = 0;
              syncVisibleNodeIds();
            } else {
              cameraFlyRef.current = {
                board: "workspace",
                tx: cam.x + shiftX,
                ty: cam.y,
                tz: cam.zoom,
                onArrived: () => syncVisibleNodeIds(),
              };
            }
          }
        }
      }
      if (options?.pulse) {
        triggerPulseNodeRef.current?.(nodeId);
      }
    },
    [syncVisibleNodeIds],
  );

  const openRightPanelForNodeRef = useRef<
    | ((
        nodeId: string,
        options?: {
          readonly forceTab?: RightPanelTab;
          readonly mobileSnap?: MobileSheetSnap;
          readonly preserveExpandTap?: boolean;
          readonly skipCameraFly?: boolean;
        },
      ) => void)
    | null
  >(null);

  const openRightPanelForNode = useCallback(
    (
      nodeId: string,
      options?: {
        readonly forceTab?: RightPanelTab;
        readonly mobileSnap?: MobileSheetSnap;
        readonly preserveExpandTap?: boolean;
        readonly skipCameraFly?: boolean;
      },
    ) => {
      const wsId = activeWorkspaceIdRef.current;
      const targetNode = wsId
        ? workspaceContentRef.current[wsId]?.nodes.find(
            (n) => n.id === nodeId && n.deletedAt === null,
          )
        : undefined;
      if (!targetNode) {
        return;
      }
      if (wsId) {
        revealNodesInWorkspaceRef.current?.(wsId, [nodeId]);
      }
      if (suppressNextCardClickRef.current && suppressNextCardClickRef.current.nodeId !== nodeId) {
        suppressNextCardClickRef.current = null;
      }
      const prev = rightPanelRef.current;
      if (prev.nodeId !== null && prev.nodeId !== nodeId) {
        unifiedPanelHandleRef.current?.flush();
        panelInputFocusedRef.current = false;
        setPanelInputFocused(false);
        if (activeSelectionRef.current) {
          window.getSelection()?.removeAllRanges();
          clearActiveSelection(performance.now());
        }
        if (
          transientNewNodeIdRef.current === prev.nodeId &&
          canvasEditingNodeIdRef.current !== prev.nodeId
        ) {
          cleanupOrPromoteTransientNode(activeWorkspaceIdRef.current);
        }
      }
      if (canvasEditingNodeIdRef.current !== null && canvasEditingNodeIdRef.current !== nodeId) {
        exitEditingNode();
      }
      const prevTab: RightPanelTab =
        options?.forceTab ?? (prev.nodeId !== null ? prev.activeTab : "detail");
      const nextTab: RightPanelTab =
        !isNoteLikeKind(targetNode.kind) && prevTab === "points" ? "detail" : prevTab;
      const nextState: RightPanelState = {
        open: true,
        mode: "card",
        nodeId,
        activeTab: nextTab,
        detailEditing: prev.nodeId === nodeId && prev.mode === "card" ? prev.detailEditing : "none",
      };
      let nextSnap: MobileSheetSnap = mobileSheetSnapRef.current;
      if (isMobileViewportRef.current) {
        if (options?.mobileSnap) {
          nextSnap = options.mobileSnap;
        } else if (!prev.open) {
          nextSnap = "half";
        }
        mobileSheetSnapRef.current = nextSnap;
        setMobileSheetSnap(nextSnap);
      }
      rightPanelRef.current = nextState;
      setRightPanel(nextState);
      if (wsId) {
        savedWorkspacePanelStateRef.current.set(wsId, {
          open: true,
          mode: "card",
          nodeId,
        });
        persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
      }
      setLossyConversionNodeId(null);
      setChatJumpRequest(null);
      clearChatAutoFocus();
      if (!options?.preserveExpandTap) {
        expandStateMachineRef.current.clearLastTap();
      }
      selectedNodeIdRef.current = nodeId;
      setSelectedNodeId(nodeId);
      if (!options?.skipCameraFly && (!isMobileViewportRef.current || nextSnap === "half")) {
        flyCameraToCardLeftOfPanel(nodeId, { forceCenter: false, pulse: false });
      }
    },
    [
      cleanupOrPromoteTransientNode,
      clearActiveSelection,
      clearChatAutoFocus,
      exitEditingNode,
      flyCameraToCardLeftOfPanel,
    ],
  );
  openRightPanelForNodeRef.current = openRightPanelForNode;

  const handleToggleRightPanelForNode = useCallback(
    (nodeId: string) => {
      if (
        rightPanelRef.current.open &&
        rightPanelRef.current.mode === "card" &&
        rightPanelRef.current.nodeId === nodeId
      ) {
        closeRightPanel();
        return;
      }
      openRightPanelForNode(nodeId);
    },
    [closeRightPanel, openRightPanelForNode],
  );

  const handleLocatePanelCard = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (wsId) {
        revealNodesInWorkspaceRef.current?.(wsId, [nodeId]);
      }
      if (isMobileViewportRef.current && mobileSheetSnapRef.current === "full") {
        mobileSheetSnapRef.current = "half";
        setMobileSheetSnap("half");
      }
      selectedNodeIdRef.current = nodeId;
      setSelectedNodeId(nodeId);
      flyCameraToCardLeftOfPanel(nodeId, { forceCenter: true, pulse: true });
    },
    [flyCameraToCardLeftOfPanel],
  );

  const handleSelectPanelTab = useCallback(
    (tab: RightPanelTab) => {
      const prev = rightPanelRef.current;
      if (prev.nodeId === null) return;
      unifiedPanelHandleRef.current?.flush();
      panelInputFocusedRef.current = false;
      setPanelInputFocused(false);
      if (activeSelectionRef.current) {
        window.getSelection()?.removeAllRanges();
        clearActiveSelection(performance.now());
      }
      const nextState: RightPanelState = {
        ...prev,
        activeTab: tab,
        detailEditing: "none",
      };
      rightPanelRef.current = nextState;
      setRightPanel(nextState);
    },
    [clearActiveSelection],
  );

  const handleChangeDetailEditing = useCallback(
    (target: DetailEditTarget) => {
      const prev = rightPanelRef.current;
      if (prev.nodeId === null || prev.detailEditing === target) return;
      if (prev.detailEditing !== "none" && target === "none") {
        unifiedPanelHandleRef.current?.flush();
      }
      if (target !== "none") {
        window.getSelection()?.removeAllRanges();
        clearActiveSelection();
      }
      const nextState: RightPanelState = {
        ...prev,
        detailEditing: target,
      };
      rightPanelRef.current = nextState;
      setRightPanel(nextState);
      if (
        prev.detailEditing !== "none" &&
        target === "none" &&
        transientNewNodeIdRef.current === prev.nodeId &&
        canvasEditingNodeIdRef.current !== prev.nodeId
      ) {
        cleanupOrPromoteTransientNode(activeWorkspaceIdRef.current);
      }
    },
    [cleanupOrPromoteTransientNode, clearActiveSelection],
  );

  const handleSwitchFromCanvasToPanelEdit = useCallback(
    (nodeId: string, target: DetailEditTarget) => {
      if (canvasEditingNodeIdRef.current === nodeId) {
        // P1-6: Handoff of the SAME node from canvas inline edit to panel edit ONLY flushes & exits
        // canvasEditingNodeId — defer blank transient cleanup until the user exits panel edit!
        flushActiveNodeEditor(nodeId);
        canvasEditingNodeIdRef.current = null;
        setCanvasEditingNodeId(null);
        setLossyConversionNodeId(null);
        focusedCardIdsRef.current.delete(nodeId);
        syncFrozenCards(performance.now());
      } else if (canvasEditingNodeIdRef.current !== null) {
        exitEditingNode();
      }
      window.getSelection()?.removeAllRanges();
      clearActiveSelection();
      const nextState: RightPanelState = {
        open: true,
        mode: "card",
        nodeId,
        activeTab: "detail",
        detailEditing: target,
      };
      rightPanelRef.current = nextState;
      setRightPanel(nextState);
      clearChatAutoFocus();
      selectedNodeIdRef.current = nodeId;
      setSelectedNodeId(nodeId);
    },
    [
      clearActiveSelection,
      clearChatAutoFocus,
      exitEditingNode,
      flushActiveNodeEditor,
      syncFrozenCards,
    ],
  );

  const enterEditingNode = useCallback(
    (nodeId: string, dblClickEvent?: ReactMouseEvent<HTMLElement>) => {
      // Mobile `< 768px`: all text editing happens inside the fullscreen bottom sheet (never inline on canvas)
      if (isMobileViewportRef.current) {
        openRightPanelForNodeRef.current?.(nodeId, { forceTab: "detail", mobileSnap: "full" });
        const wsId = activeWorkspaceIdRef.current;
        const targetNode = wsId
          ? workspaceContentRef.current[wsId]?.nodes.find(
              (n) => n.id === nodeId && n.deletedAt === null,
            )
          : undefined;
        if (targetNode && isNoteLikeKind(targetNode.kind)) {
          handleChangeDetailEditing("user");
        }
        return;
      }
      // Single Active Editor Invariant: entering canvas inline edit flushes & ends any active panel edit,
      // while keeping UnifiedRightPanel open if it was already open (showing live preview + "正在卡片中编辑")!
      panelInputFocusedRef.current = false;
      setPanelInputFocused(false);
      if (rightPanelRef.current.open) {
        const prevPanelNodeId = rightPanelRef.current.nodeId;
        const wasChatMode = rightPanelRef.current.mode === "chat";
        unifiedPanelHandleRef.current?.flush();
        if (
          wasChatMode ||
          prevPanelNodeId !== nodeId ||
          rightPanelRef.current.detailEditing !== "none"
        ) {
          const wsId = activeWorkspaceIdRef.current;
          const targetNode = wsId
            ? workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === nodeId)
            : undefined;
          const nextTab: RightPanelTab = wasChatMode
            ? "detail"
            : targetNode &&
                !isNoteLikeKind(targetNode.kind) &&
                rightPanelRef.current.activeTab === "points"
              ? "detail"
              : rightPanelRef.current.activeTab;
          const nextPanel: RightPanelState = {
            open: true,
            mode: "card",
            nodeId,
            activeTab: nextTab,
            detailEditing: "none",
          };
          rightPanelRef.current = nextPanel;
          setRightPanel(nextPanel);
          if (wsId) {
            savedWorkspacePanelStateRef.current.set(wsId, {
              open: true,
              mode: "card",
              nodeId,
            });
          }
        }
        if (
          prevPanelNodeId &&
          prevPanelNodeId !== nodeId &&
          transientNewNodeIdRef.current === prevPanelNodeId &&
          canvasEditingNodeIdRef.current !== prevPanelNodeId
        ) {
          cleanupOrPromoteTransientNode(activeWorkspaceIdRef.current);
        }
      }
      if (canvasEditingNodeIdRef.current !== null && canvasEditingNodeIdRef.current !== nodeId) {
        exitEditingNode();
      }
      clearPendingExpandCollapseTimer();
      expandStateMachineRef.current.handleDoubleClick(nodeId);
      setExpandedNodeSync(nodeId);
      canvasEditingNodeIdRef.current = nodeId;
      setCanvasEditingNodeId(nodeId);
      setLossyConversionNodeId(null);
      setChatJumpRequest(null);
      clearChatAutoFocus();
      expandStateMachineRef.current.clearLastTap();
      selectedNodeIdRef.current = nodeId;
      setSelectedNodeId(nodeId);
      syncFrozenCards(performance.now());

      if (rightPanelRef.current.open) {
        flyCameraToCardLeftOfPanel(nodeId, { forceCenter: false, pulse: false });
      }

      if (dblClickEvent) {
        selectWordInAiBodyFromDoubleClick(dblClickEvent);
      }
    },
    [
      cleanupOrPromoteTransientNode,
      clearChatAutoFocus,
      exitEditingNode,
      flyCameraToCardLeftOfPanel,
      handleChangeDetailEditing,
      selectWordInAiBodyFromDoubleClick,
      syncFrozenCards,
      setExpandedNodeSync,
      clearPendingExpandCollapseTimer,
    ],
  );

  const spawnWorkspaceCardAtScreenPoint = useCallback(
    (clientX: number, clientY: number) => {
      if (
        portalRef.current.getMode() !== "workspace" ||
        edgeLinkRef.current ||
        settingsTabRef.current !== null ||
        authGateVisibleRef.current
      ) {
        return;
      }
      if (edgeHotRef.current?.active) {
        return;
      }
      if (leftSidebarOpenRef.current && !leftSidebarPinnedRef.current) {
        floatingSidebarDismissedAtRef.current = performance.now();
        setLeftSidebarVisibility(false);
        return;
      }
      if (performance.now() - floatingSidebarDismissedAtRef.current < 500) {
        return;
      }

      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const ws = workspacesRef.current.find((w) => w.id === wsId);
      const bundle = workspaceContentRef.current[wsId];
      if (!ws || !bundle) return;

      if (canvasEditingNodeIdRef.current !== null) {
        exitEditingNode();
      }
      if (expandedNodeIdRef.current !== null) {
        collapseExpandedNode();
      }

      const worldPos = screenToWorld(wsCamRef.current, clientX, clientY);
      const defaultKind: UserVisibleNodeKind = normalizeVisibleNodeKind(
        ws.defaultCardKind ?? "note",
      );

      // P2-3: Run blank-canvas spawn through collision-free placement using Full-LOD heights
      const latestBundleForPlacement = workspaceContentRef.current[wsId] ?? bundle;
      const obstacles = collectCardRects(
        latestBundleForPlacement.nodes,
        resolveFullLodHeightMap(wsId),
        (() => {
          const overrides = new Map<string, Point2D>();
          for (const pNode of wsPhysicsRef.current.getAllNodes()) {
            if (pNode.avoiding) {
              overrides.set(pNode.id, { x: pNode.avoidTargetX, y: pNode.avoidTargetY });
            }
          }
          return overrides;
        })(),
      );
      const resolvedSpawn = findCollisionFreePosition(
        {
          x: worldPos.x - INTERACTION_METRICS.blankSpawnOffsetX,
          y: worldPos.y - INTERACTION_METRICS.blankSpawnOffsetY,
        },
        {
          width: DEFAULT_CARD_WIDTHS[defaultKind],
          height: CONSERVATIVE_CARD_HEIGHTS[defaultKind],
        },
        obstacles,
      );
      const spawnX = resolvedSpawn.x;
      const spawnY = resolvedSpawn.y;

      let newNode: CanvasNode;
      if (defaultKind === "table") {
        newNode = createTableNode({
          id: generateStorageId("tbl"),
          workspaceId: wsId,
          x: spawnX,
          y: spawnY,
          title: "",
          table: {
            columns: [
              { id: "col-1", label: "列 1" },
              { id: "col-2", label: "列 2" },
            ],
            rows: [
              { id: "row-1", cells: { "col-1": "", "col-2": "" } },
              { id: "row-2", cells: { "col-1": "", "col-2": "" } },
            ],
          },
        });
      } else if (defaultKind === "timeline_task") {
        newNode = createTimelineTaskNode({
          id: generateStorageId("tl"),
          workspaceId: wsId,
          x: spawnX,
          y: spawnY,
          title: "",
          timeline: { lane: "", items: [] },
        });
      } else {
        newNode = createNoteNode({
          id: generateStorageId("note"),
          workspaceId: wsId,
          x: spawnX,
          y: spawnY,
          title: "",
          content: "",
          summary: "",
        });
      }

      transientNewNodeIdRef.current = newNode.id;
      sessionCreatedNodeIdsRef.current.add(newNode.id);
      const latestBundle = workspaceContentRef.current[wsId] ?? bundle;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...latestBundle,
          nodes: [...latestBundle.nodes, newNode],
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: [...cur.nodes, newNode],
          },
        };
      });
      setWorkspaces((prev) =>
        prev.map((w) => (w.id === wsId ? { ...w, cardCount: w.cardCount + 1 } : w)),
      );

      const nextVisible = new Set(visibleNodeIdsRef.current);
      nextVisible.add(newNode.id);
      visibleNodeIdsRef.current = nextVisible;
      setVisibleNodeIds(nextVisible);

      enterEditingNode(newNode.id);
    },
    [
      enterEditingNode,
      exitEditingNode,
      resolveFullLodHeightMap,
      setLeftSidebarVisibility,
      collapseExpandedNode,
    ],
  );

  const handleWorkspaceDoubleClick = useCallback(
    (e: MouseEvent) => {
      if (
        suppressNextDblClickUntilMsRef.current >= 0 &&
        performance.now() <= suppressNextDblClickUntilMsRef.current
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          ".card, .hud, .search-bar, .selection-bar, .popover-menu, .drawer, .edge-disconnect-btn, .edge-undo-pill, [data-ui-overlay], [data-right-panel-resize], .unified-panel",
        )
      ) {
        return;
      }
      spawnWorkspaceCardAtScreenPoint(e.clientX, e.clientY);
    },
    [spawnWorkspaceCardAtScreenPoint],
  );

  // Native blank-canvas dblclick listeners on Atlas & Workspace layers (keeps static stage divs clean for a11y)
  useEffect(() => {
    const atlasLayer = atlasLayerRef.current;
    const wsLayer = workspaceLayerRef.current;
    if (!atlasLayer || !wsLayer) {
      return;
    }
    atlasLayer.addEventListener("dblclick", handleAtlasLayerDoubleClick);
    wsLayer.addEventListener("dblclick", handleWorkspaceDoubleClick);
    return () => {
      atlasLayer.removeEventListener("dblclick", handleAtlasLayerDoubleClick);
      wsLayer.removeEventListener("dblclick", handleWorkspaceDoubleClick);
    };
  }, [handleAtlasLayerDoubleClick, handleWorkspaceDoubleClick]);

  // Window-level pointerup/pointercancel fallback when dragging a card
  useEffect(() => {
    if (!draggingCardId) {
      return;
    }
    const onWindowPointerUp = (e: globalThis.PointerEvent) => {
      if (cardDragRef.current && e.pointerId === cardDragRef.current.pointerId) {
        finishCardDrag(true);
      }
    };
    const onWindowPointerCancel = (e: globalThis.PointerEvent) => {
      if (cardDragRef.current && e.pointerId === cardDragRef.current.pointerId) {
        finishCardDrag(false);
      }
    };
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    return () => {
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
    };
  }, [draggingCardId, finishCardDrag]);

  // P1-4: Window blur cleanup so losing focus never leaves hotspots, rubber-bands, crosshair, or drags stuck
  useEffect(() => {
    const onWindowBlur = () => {
      pointerStateRef.current = {
        x: -10000,
        y: -10000,
        buttons: 0,
        inside: false,
        overQuickDelete: false,
      };
      pointerFieldRef.current = { x: -10000, y: -10000, velocityPxPerSec: 0, inside: false };
      handleHoverGroup(null);
      cancelActiveEdgeLink();
      clearTouchConnectMode();
      clearLongPressActionTarget();
      clearHoveredEdgeOverlay();
      if (cardDragRef.current) {
        finishCardDrag(false);
      }
      if (atlasDragRef.current) {
        handleAtlasLayerPointerCancel();
      }
      atlasPanRef.current = null;
      wsPanRef.current = null;
    };
    window.addEventListener("blur", onWindowBlur);
    return () => window.removeEventListener("blur", onWindowBlur);
  }, [
    cancelActiveEdgeLink,
    clearHoveredEdgeOverlay,
    clearLongPressActionTarget,
    clearTouchConnectMode,
    finishCardDrag,
    handleAtlasLayerPointerCancel,
    handleHoverGroup,
  ]);

  const handleWorkspacePointerDownCapture = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "touch") {
        return;
      }
      const isPanOverride = e.button === 1 || (spacePanHeldRef.current && e.button === 0);
      if (!isPanOverride) {
        return;
      }
      if (
        portalRef.current.getMode() !== "workspace" ||
        settingsTabRef.current !== null ||
        authGateVisibleRef.current ||
        edgeLinkRef.current !== null
      ) {
        return;
      }
      const target = e.target as HTMLElement;
      if (
        target.closest(".selection-bar") ||
        target.closest("[data-ui-overlay]") ||
        target.closest("[data-right-panel-resize], .unified-panel")
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (spacePanHeldRef.current) {
        spacePanDraggedRef.current = true;
      }
      wsPanOverrideActiveRef.current = true;
      cameraFlyRef.current = null;
      pendingSearchJumpRef.current = null;
      lastUserCanvasInteractionAtRef.current = Date.now();
      dismissSpatialZoneHighlightsEarly();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      wsCamRef.current.vx = 0;
      wsCamRef.current.vy = 0;
      wsPanRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        camX: wsCamRef.current.x,
        camY: wsCamRef.current.y,
        history: [{ x: e.clientX, y: e.clientY, timeMs: performance.now() }],
      };
    },
    [dismissSpatialZoneHighlightsEarly],
  );

  const handleWorkspacePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "touch") {
        return;
      }
      if (
        portalRef.current.getMode() !== "workspace" ||
        settingsTabRef.current !== null ||
        authGateVisibleRef.current
      ) {
        return;
      }
      const target = e.target as HTMLElement;
      const isPanOverride = e.button === 1 || (spacePanHeldRef.current && e.button === 0);
      if (
        target.closest(".selection-bar") ||
        target.closest("[data-ui-overlay]") ||
        target.closest("[data-right-panel-resize], .unified-panel")
      ) {
        return;
      }
      if (isPanOverride) {
        e.preventDefault();
        if (spacePanHeldRef.current) {
          spacePanDraggedRef.current = true;
        }
        wsPanOverrideActiveRef.current = true;
        cameraFlyRef.current = null;
        pendingSearchJumpRef.current = null;
        lastUserCanvasInteractionAtRef.current = Date.now();
        dismissSpatialZoneHighlightsEarly();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        wsCamRef.current.vx = 0;
        wsCamRef.current.vy = 0;
        wsPanRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          camX: wsCamRef.current.x,
          camY: wsCamRef.current.y,
          history: [{ x: e.clientX, y: e.clientY, timeMs: performance.now() }],
        };
        return;
      }
      if (target.closest(".card")) {
        return;
      }
      if (leftSidebarOpenRef.current && !leftSidebarPinnedRef.current) {
        e.stopPropagation();
        floatingSidebarDismissedAtRef.current = performance.now();
        setLeftSidebarVisibility(false);
        return;
      }
      if (dockMenuOpenRef.current) {
        setDockMenuOpen(false);
      }
      cameraFlyRef.current = null;
      pendingSearchJumpRef.current = null;
      const now = performance.now();
      if (canvasEditingNodeIdRef.current !== null) {
        exitEditingNode();
      }
      if (expandedNodeIdRef.current !== null) {
        collapseExpandedNode();
      }
      // Designer §5: clicking blank canvas in "chat" mode clears selection ONLY (keeps chat panel open!)
      if (rightPanelRef.current.open && rightPanelRef.current.mode === "card") {
        closeRightPanel();
      }
      hoveredCardIdsRef.current.clear();
      focusedCardIdsRef.current.clear();
      selectedNodeIdRef.current = null;
      setSelectedNodeId(null);
      clearActiveSelection(now);
      lastUserCanvasInteractionAtRef.current = Date.now();
      dismissSpatialZoneHighlightsEarly();

      if (e.altKey && wsPhysicsRef.current.getMode() === "workspace_far") {
        const { width, height } = viewportSizeRef.current;
        const pivot = screenToWorld(wsCamRef.current, width / 2, height / 2);
        wsPhysicsRef.current.rotateStep(pivot.x, pivot.y, (15 * Math.PI) / 180, now);
        return;
      }

      e.currentTarget.setPointerCapture?.(e.pointerId);
      wsCamRef.current.vx = 0;
      wsCamRef.current.vy = 0;
      wsPanRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        camX: wsCamRef.current.x,
        camY: wsCamRef.current.y,
        history: [{ x: e.clientX, y: e.clientY, timeMs: now }],
      };
    },
    [
      clearActiveSelection,
      closeRightPanel,
      dismissSpatialZoneHighlightsEarly,
      exitEditingNode,
      setLeftSidebarVisibility,
      collapseExpandedNode,
    ],
  );

  const clearGrowingStateForNode = useCallback((nodeId: string) => {
    const existingTimer = growingNodeTimersRef.current.get(nodeId);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      growingNodeTimersRef.current.delete(nodeId);
    }
    setGrowingNodeIds((prev) => {
      if (!prev.has(nodeId)) return prev;
      const next = new Set(prev);
      next.delete(nodeId);
      return next;
    });
  }, []);

  const handleWorkspacePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const now = performance.now();
      if (cardDragRef.current) {
        const drag = cardDragRef.current;
        if (e.pointerId !== drag.pointerId) {
          return;
        }
        const safeZoom = sanitizeZoom(wsCamRef.current.zoom, 1);
        const dx = (e.clientX - drag.startClientX) / safeZoom;
        const dy = (e.clientY - drag.startClientY) / safeZoom;
        const thresholdPx = getDragThresholdPx(drag.pointerType);
        if (
          !drag.moved &&
          Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) > thresholdPx
        ) {
          drag.moved = true;
          clearPendingExpandCollapseTimer();
          expandStateMachineRef.current.handleDragStart();
          clearGrowingStateForNode(drag.nodeId);
          wsPhysicsRef.current.beginDrag(drag.nodeId);
          cardElementsRef.current.get(drag.nodeId)?.classList.add("is-dragging");
        }
        if (drag.moved) {
          lastUserCanvasInteractionAtRef.current = Date.now();
          drag.currentDx = dx;
          drag.currentDy = dy;
          wsPhysicsRef.current.moveDrag(drag.nodeId, drag.startNodeX + dx, drag.startNodeY + dy);
        }
        return;
      }

      if (wsPanRef.current) {
        if (spacePanHeldRef.current) {
          spacePanDraggedRef.current = true;
        }
        lastUserCanvasInteractionAtRef.current = Date.now();
        const pan = wsPanRef.current;
        wsCamRef.current.x = pan.camX + (e.clientX - pan.startX);
        wsCamRef.current.y = pan.camY + (e.clientY - pan.startY);
        pan.history.push({ x: e.clientX, y: e.clientY, timeMs: now });
        while (pan.history.length > 2 && now - (pan.history[0]?.timeMs ?? now) > 80) {
          pan.history.shift();
        }
        movingUntilMsRef.current = now + 150;
      }
    },
    [clearGrowingStateForNode, clearPendingExpandCollapseTimer],
  );

  const handleWorkspacePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const now = performance.now();
      if (cardDragRef.current) {
        if (e.pointerId === cardDragRef.current.pointerId) {
          finishCardDrag(true);
        }
        return;
      }

      if (wsPanRef.current) {
        const vel = computeReleaseVelocity(wsPanRef.current.history, now, reducedMotionRef.current);
        wsCamRef.current.vx = vel.x;
        wsCamRef.current.vy = vel.y;
        wsPanRef.current = null;
        if (wsPanOverrideActiveRef.current) {
          wsPanOverrideActiveRef.current = false;
          panOverrideSuppressClickUntilMsRef.current = now + 400;
        }
        syncVisibleNodeIds();
        scheduleCurrentCameraSave("workspace");
      }
    },
    [finishCardDrag, scheduleCurrentCameraSave, syncVisibleNodeIds],
  );

  const handleWorkspacePointerCancel = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (cardDragRef.current && e.pointerId === cardDragRef.current.pointerId) {
        finishCardDrag(false);
      }
      wsPanRef.current = null;
      if (wsPanOverrideActiveRef.current) {
        wsPanOverrideActiveRef.current = false;
        panOverrideSuppressClickUntilMsRef.current = performance.now() + 400;
      }
    },
    [finishCardDrag],
  );

  const handleCardDragStart = useCallback(
    (nodeId: string, event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType === "touch") return;
      if (edgeLinkRef.current) return;
      if (event.button !== 0 || spacePanHeldRef.current) return;
      const targetEl = event.target as Element | null;
      const isEditingThisCard = canvasEditingNodeIdRef.current === nodeId;
      const isDragHandle = Boolean(targetEl?.closest("[data-card-drag-handle='true']"));
      if (isEditingThisCard && !isDragHandle) {
        return;
      }
      if (!isDragHandle && targetEl?.closest("[data-card-expanded-body='true']")) {
        return;
      }
      cameraFlyRef.current = null;
      pendingSearchJumpRef.current = null;
      lastUserCanvasInteractionAtRef.current = Date.now();
      dismissSpatialZoneHighlightsEarly();
      clearSpatialGlideNow();
      event.stopPropagation();
      // Prevent native text selection when pressing & dragging over non-editing card body text
      if (!isEditingThisCard) {
        event.preventDefault();
      }
      if (canvasEditingNodeIdRef.current !== null && canvasEditingNodeIdRef.current !== nodeId) {
        exitEditingNode();
      }
      // P1-9: Synchronously select the dragged card (including when grabbing the top drag handle)
      selectedNodeIdRef.current = nodeId;
      setSelectedNodeId(nodeId);
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const node = workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      const captureEl = event.currentTarget;
      captureEl.setPointerCapture?.(event.pointerId);
      const startedOnTitleArea =
        expandedNodeIdRef.current !== nodeId ||
        Boolean(targetEl?.closest("[data-card-expand-title='true']"));
      cardDragRef.current = {
        nodeId,
        pointerId: event.pointerId,
        pointerType: event.pointerType || "mouse",
        captureEl,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startNodeX: node.x,
        startNodeY: node.y,
        currentDx: 0,
        currentDy: 0,
        moved: false,
        startedOnTitleArea,
      };
    },
    [clearSpatialGlideNow, dismissSpatialZoneHighlightsEarly, exitEditingNode],
  );

  // ===== Domain Actions: Branching, Text Selection, Notes, Timeline, New Topics =====
  const collectActivePhysicsTargets = useCallback((): Map<string, Point2D> => {
    const overrides = new Map<string, Point2D>();
    for (const pNode of wsPhysicsRef.current.getAllNodes()) {
      if (pNode.avoiding) {
        overrides.set(pNode.id, { x: pNode.avoidTargetX, y: pNode.avoidTargetY });
      }
    }
    return overrides;
  }, []);

  const spawnAiBranches = useCallback(
    (
      parentNodeId: string | null,
      prompts: string[],
      sourceSelection?: { quote: string; startOffset: number; endOffset: number },
      referenceNodeId?: string | null,
      options?: {
        readonly overrideProfileId?: string;
        readonly overrideModel?: string;
        readonly selectAndOpenPanel?: boolean;
      },
    ) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId || prompts.length === 0) return;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) return;

      const parent = parentNodeId
        ? (bundle.nodes.find((n) => n.id === parentNodeId) ?? null)
        : null;
      if (parent) {
        // Auto-expand guard #4: manually creating children under a collapsed parent reveals the branch.
        expandNodeAndAncestorsRef.current?.(wsId, parent.id);
      }
      const existingSiblingCount = parent
        ? getBranchChildCount(bundle.edges, parent.id)
        : bundle.nodes.length;

      const positionOverrides = collectActivePhysicsTargets();
      const fullLodHeights = resolveFullLodHeightMap(wsId);
      const { width: viewportWidth, height: viewportHeight } = viewportSizeRef.current;
      const viewportCenter = screenToWorld(wsCamRef.current, viewportWidth / 2, viewportHeight / 2);

      const visibleObstacleNodes = bundle.nodes.filter(
        (n) => n.deletedAt === null && !hiddenNodeIdsRef.current.has(n.id),
      );
      const positions = parent
        ? placeParentedBranches({
            parent,
            existingNodes: visibleObstacleNodes,
            count: prompts.length,
            measuredHeights: fullLodHeights,
            positionOverrides,
            cardWidth: SPAWN_AI_BRANCH_WIDTH_PX,
            cardHeight: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
          })
        : placeIndependentCards({
            existingNodes: visibleObstacleNodes,
            count: prompts.length,
            cardKind: "note",
            measuredHeights: fullLodHeights,
            positionOverrides,
            referenceNodeId: referenceNodeId ?? null,
            viewportCenter,
            cardWidth: SPAWN_AI_BRANCH_WIDTH_PX,
            cardHeight: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
          });

      const resolvedProfile = options?.overrideProfileId
        ? (cloudRuntime.providerProfiles.find((p) => p.id === options.overrideProfileId) ??
          activeProfileRef.current)
        : activeProfileRef.current;
      const newNodes: NoteNode[] = [];
      const newEdges: CanvasEdge[] = [];
      const mockStreamsToStart: Array<{ nodeId: string; text: string }> = [];
      const realStreamsToStart: Array<{
        nodeId: string;
        profileId: string;
        model: string;
        prompt: string;
        gen: number;
      }> = [];
      const nodeGenById = new Map<string, number>();
      const avoidanceRequests: AvoidanceRequest[] = [];
      const txId = generateStorageId("avoid_tx");

      prompts.forEach((prompt, idx) => {
        const nodeId = generateStorageId("note");
        const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
        streamGenerationByNodeIdRef.current.set(nodeId, gen);
        nodeGenById.set(nodeId, gen);
        const pos = positions[idx] ?? { x: 0, y: 0 };

        const selectionObj =
          parent && sourceSelection
            ? createSourceSelection({
                sourceNodeId: parent.id,
                quote: sourceSelection.quote,
                startOffset: sourceSelection.startOffset,
                endOffset: sourceSelection.endOffset,
                anchorIndex: existingSiblingCount + idx + 1,
              })
            : null;

        const firstLineTitle = parseMarkdownDoc(prompt).title.trim() || prompt;
        const resolvedModel = resolvedProfile
          ? options?.overrideModel || resolvedProfile.defaultModel || resolvedProfile.name
          : options?.overrideModel || "Demo";

        const branchNode = createNoteNode({
          id: nodeId,
          workspaceId: wsId,
          parentId: parent?.id ?? null,
          x: pos.x,
          y: pos.y,
          width: SPAWN_AI_BRANCH_WIDTH_PX,
          title: firstLineTitle,
          prompt,
          content: "",
          summary: deriveSummary(prompt),
          sourceSelection: selectionObj,
          collapsed: true,
          aiMeta: resolvedProfile
            ? {
                providerId: resolvedProfile.id,
                model: resolvedModel,
                status: "queued",
                timestampLabel: "排队中",
              }
            : {
                providerId: "mock-local",
                model: resolvedModel,
                status: "streaming",
                timestampLabel: "生成中",
              },
        });

        newNodes.push(branchNode);
        if (parent) {
          newEdges.push(
            createCanvasEdge({
              id: generateStorageId("edge"),
              workspaceId: wsId,
              sourceNodeId: parent.id,
              targetNodeId: nodeId,
              kind: "branch",
            }),
          );
        }

        if (resolvedProfile) {
          realStreamsToStart.push({
            nodeId,
            profileId: resolvedProfile.id,
            model: resolvedModel,
            prompt,
            gen,
          });
        } else {
          mockStreamsToStart.push({
            nodeId,
            text: buildMockAiAnswer(prompt, sourceSelection?.quote),
          });
        }

        avoidanceRequests.push({
          candidateId: nodeId,
          x: pos.x,
          y: pos.y,
          width: branchNode.width,
          height: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
          transactionId: txId,
        });
      });

      localMutationSeqRef.current += 1;
      // Single batched avoidance transaction: each non-frozen card moves at most once!
      wsPhysicsRef.current.requestAvoidanceBatch(avoidanceRequests, performance.now());

      const curBundleForSpawn = workspaceContentRef.current[wsId];
      if (curBundleForSpawn) {
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: {
            nodes: [...curBundleForSpawn.nodes, ...newNodes],
            edges: [...curBundleForSpawn.edges, ...newEdges],
          },
        };
      }

      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            nodes: [...cur.nodes, ...newNodes],
            edges: [...cur.edges, ...newEdges],
          },
        };
      });

      setWorkspaces((prev) =>
        prev.map((ws) =>
          ws.id === wsId ? { ...ws, cardCount: ws.cardCount + newNodes.length } : ws,
        ),
      );

      if (newNodes.length > 0) {
        const nextVisible = new Set(visibleNodeIdsRef.current);
        for (const spawned of newNodes) {
          sessionCreatedNodeIdsRef.current.add(spawned.id);
          nextVisible.add(spawned.id);
        }
        visibleNodeIdsRef.current = nextVisible;
        setVisibleNodeIds(nextVisible);
      }

      const isRealStreamBatch = realStreamsToStart.length > 0;
      if (isRealStreamBatch) {
        for (const edge of newEdges) {
          const list = pendingDeferredBranchEdgesRef.current.get(edge.targetNodeId) ?? [];
          list.push(edge);
          pendingDeferredBranchEdgesRef.current.set(edge.targetNodeId, list);
        }
      }

      // Persist newly spawned nodes & edges first (skipping outbox for BOTH node and branch edge
      // during real streams until terminal state prevents orphan edges in D1).
      // P2-7: Re-check streamGenerationByNodeIdRef before mutating/launching in case the node
      // was converted or deleted before the persistence queue drained.
      // P1-1: Never drop a live target node's structural parent->child branch edge merely because
      // `streamGenerationByNodeIdRef` changed from a non-delete event (e.g. kind conversion).
      void enqueuePersist(async () => {
        for (const node of newNodes) {
          const expectedGen = nodeGenById.get(node.id);
          if (
            expectedGen !== undefined &&
            streamGenerationByNodeIdRef.current.get(node.id) !== expectedGen
          ) {
            continue;
          }
          await storage.putEntity("nodes", canvasNodeToSyncInput(node), {
            skipOutbox: isRealStreamBatch,
          });
        }
        for (const edge of newEdges) {
          const currentBundle = workspaceContentRef.current[wsId];
          const targetStillLive = Boolean(
            currentBundle?.nodes.some((n) => n.id === edge.targetNodeId && n.deletedAt === null),
          );
          if (!targetStillLive) {
            continue;
          }
          const latestEdge = await storage.getEntity("edges", edge.id);
          if (latestEdge !== null) {
            continue;
          }
          await storage.putEntity("edges", canvasEdgeToSyncInput(edge), {
            skipOutbox: isRealStreamBatch,
          });
        }
        if (!isRealStreamBatch) {
          await notifyLocalMutationRef.current();
        }

        const coordinator = cloudRuntime.streamCoordinatorRef.current;
        if (coordinator && isRealStreamBatch) {
          await Promise.all(
            realStreamsToStart.map(async (job) => {
              if (streamGenerationByNodeIdRef.current.get(job.nodeId) !== job.gen) {
                return;
              }
              const latestNode = await storage.getEntity("nodes", job.nodeId);
              if (
                !latestNode ||
                latestNode.deleted_at !== null ||
                !isNoteLikeKind(latestNode.kind)
              ) {
                return;
              }
              if (streamGenerationByNodeIdRef.current.get(job.nodeId) !== job.gen) {
                return;
              }
              try {
                const handle = await coordinator.startBranchStream({
                  nodeId: job.nodeId,
                  profileId: job.profileId,
                  model: job.model,
                  prompt: job.prompt,
                });
                if (streamGenerationByNodeIdRef.current.get(job.nodeId) === job.gen) {
                  activeRequestIdByNodeIdRef.current.set(job.nodeId, handle.requestId);
                }
              } catch (err) {
                if (streamGenerationByNodeIdRef.current.get(job.nodeId) !== job.gen) {
                  return;
                }
                const message = err instanceof Error ? err.message : "启动流式生成失败";
                handleStreamCoordinatorEvent({
                  type: "terminal",
                  streamMode: "note",
                  result: {
                    requestId: "init-error",
                    nodeId: job.nodeId,
                    streamMode: "note",
                    status: "error",
                    content: "",
                    thinking: "",
                    errorMessage: message,
                    retryable: true,
                  },
                });
              }
            }),
          );
        }
      });

      for (const item of mockStreamsToStart) {
        streamEngineRef.current.start(item.nodeId, item.text);
      }
      const firstSpawned = newNodes[0];
      if (firstSpawned) {
        if (options?.selectAndOpenPanel) {
          openRightPanelForNodeRef.current?.(firstSpawned.id, { forceTab: "detail" });
          triggerPulseNodeRef.current?.(firstSpawned.id);
        } else if (rightPanelRef.current.open) {
          triggerPulseNodeRef.current?.(firstSpawned.id);
        }
      }
    },
    [
      cloudRuntime.providerProfiles,
      cloudRuntime.streamCoordinatorRef,
      collectActivePhysicsTargets,
      enqueuePersist,
      handleStreamCoordinatorEvent,
      resolveFullLodHeightMap,
      storage,
    ],
  );

  const handleSelectionBarAction = useCallback(
    (action: SelectionBarAction) => {
      const sel = activeSelectionRef.current;
      const wsId = activeWorkspaceIdRef.current;
      if (!sel || !wsId) return;

      if (action === "branch") {
        spawnAiBranches(sel.sourceNodeId, [`深入解释「${sel.quote}」`], {
          quote: sel.quote,
          startOffset: sel.startOffset,
          endOffset: sel.endOffset,
        });
      } else if (action === "new") {
        spawnAiBranches(
          null,
          [`围绕「${sel.quote}」另开一个独立视角`],
          undefined,
          sel.sourceNodeId,
        );
      } else if (action === "todo") {
        const taskTitle = sel.quote.slice(0, 28);
        const { width: viewportWidth, height: viewportHeight } = viewportSizeRef.current;
        const viewportCenter = screenToWorld(
          wsCamRef.current,
          viewportWidth / 2,
          viewportHeight / 2,
        );
        const positionOverrides = collectActivePhysicsTargets();
        const bundle = workspaceContentRef.current[wsId];
        if (bundle) {
          const existingTimeline = bundle.nodes.find((n) => n.kind === "timeline_task");
          let timelineNodeToPersist: CanvasNode;
          const updatedAt = Date.now();
          if (existingTimeline && existingTimeline.kind === "timeline_task") {
            revealNodesInWorkspaceRef.current?.(wsId, [existingTimeline.id]);
            const newItem = createTimelineTaskItem({
              id: generateStorageId("task"),
              title: taskTitle,
              status: "todo",
              startRatio: 0.45,
              endRatio: 0.85,
            });
            const updatedItems = [...existingTimeline.timeline.items, newItem];
            timelineNodeToPersist = {
              ...existingTimeline,
              summary: summarizeTimelineTasks(updatedItems),
              updatedAt,
              timeline: { ...existingTimeline.timeline, items: updatedItems },
            };
            localMutationSeqRef.current += 1;
            sessionCreatedNodeIdsRef.current.add(timelineNodeToPersist.id);
            const nextVisible = new Set(visibleNodeIdsRef.current);
            nextVisible.add(timelineNodeToPersist.id);
            visibleNodeIdsRef.current = nextVisible;
            setVisibleNodeIds(nextVisible);
            setWorkspaceContent((prev) => {
              const cur = prev[wsId];
              if (!cur) return prev;
              return {
                ...prev,
                [wsId]: {
                  ...cur,
                  nodes: cur.nodes.map((n) =>
                    n.id === existingTimeline.id && n.kind === "timeline_task"
                      ? {
                          ...n,
                          summary: summarizeTimelineTasks([...n.timeline.items, newItem]),
                          updatedAt,
                          timeline: { ...n.timeline, items: [...n.timeline.items, newItem] },
                        }
                      : n,
                  ),
                },
              };
            });
          } else {
            const visibleObstacleNodes = bundle.nodes.filter(
              (n) => n.deletedAt === null && !hiddenNodeIdsRef.current.has(n.id),
            );
            const position = placeIndependentCard({
              existingNodes: visibleObstacleNodes,
              measuredHeights: resolveFullLodHeightMap(wsId),
              positionOverrides,
              cardKind: "timeline_task",
              cardWidth: DEFAULT_CARD_WIDTHS.timeline_task,
              referenceNodeId: sel.sourceNodeId,
              viewportCenter,
            });
            timelineNodeToPersist = createTimelineTaskNode({
              id: generateStorageId("tl"),
              workspaceId: wsId,
              x: position.x,
              y: position.y,
              title: "行动待办 · 时间线",
              timeline: {
                items: [
                  createTimelineTaskItem({
                    id: generateStorageId("task"),
                    title: taskTitle,
                    status: "todo",
                    startRatio: 0.35,
                    endRatio: 0.78,
                  }),
                ],
              },
            });
            localMutationSeqRef.current += 1;
            sessionCreatedNodeIdsRef.current.add(timelineNodeToPersist.id);
            const nextVisible = new Set(visibleNodeIdsRef.current);
            nextVisible.add(timelineNodeToPersist.id);
            visibleNodeIdsRef.current = nextVisible;
            setVisibleNodeIds(nextVisible);
            setWorkspaceContent((prev) => {
              const cur = prev[wsId];
              if (!cur) return prev;
              return {
                ...prev,
                [wsId]: { ...cur, nodes: [...cur.nodes, timelineNodeToPersist] },
              };
            });
          }
          void persistNodeToStorage(timelineNodeToPersist);
          triggerPulseNodeRef.current?.(timelineNodeToPersist.id);
        }
      }

      window.getSelection()?.removeAllRanges();
      clearActiveSelection();
    },
    [
      clearActiveSelection,
      collectActivePhysicsTargets,
      persistNodeToStorage,
      resolveFullLodHeightMap,
      spawnAiBranches,
    ],
  );

  // Text selection detection inside AI card bodies
  useEffect(() => {
    const evaluateSelection = () => {
      if (
        settingsTabRef.current !== null ||
        authGateVisibleRef.current ||
        portalRef.current.getMode() !== "workspace"
      ) {
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        if (activeSelectionRef.current) {
          clearActiveSelection();
        }
        return;
      }

      const range = sel.getRangeAt(0);
      const text =
        typeof range.cloneContents === "function"
          ? extractRangeTextWithoutSup(range)
          : sel.toString().trim();
      if (text.length === 0) {
        if (activeSelectionRef.current) {
          clearActiveSelection();
        }
        return;
      }

      const containerEl =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as HTMLElement)
          : range.commonAncestorContainer.parentElement;
      const bodyEl = containerEl?.closest<HTMLElement>("[data-card-body-id]");
      const sourceNodeId = bodyEl?.dataset.cardBodyId;
      if (!bodyEl || !sourceNodeId) {
        if (activeSelectionRef.current) {
          clearActiveSelection();
        }
        return;
      }

      const rect = range.getBoundingClientRect();
      const readingScrollEl = bodyEl.closest<HTMLElement>("[data-reading-scroll-body]");
      if (readingScrollEl) {
        const scrollRect = readingScrollEl.getBoundingClientRect();
        const hasScrollViewport = scrollRect.height > 0 && scrollRect.width > 0;
        if (hasScrollViewport) {
          const intersectsScrollViewport =
            rect.bottom > scrollRect.top &&
            rect.top < scrollRect.bottom &&
            rect.right > scrollRect.left &&
            rect.left < scrollRect.right;
          if (!intersectsScrollViewport) {
            if (activeSelectionRef.current) {
              clearActiveSelection();
            }
            return;
          }
        } else if (rect.bottom <= 0 || rect.top < 0) {
          if (activeSelectionRef.current) {
            clearActiveSelection();
          }
          return;
        }
      }
      const { width } = viewportSizeRef.current;
      const barWidth = 290;
      const rawTop = rect.top > 0 ? rect.top - 42 : 120;
      const y = rawTop < 8 ? rect.bottom + 10 : rawTop;
      const x = clamp(
        (rect.left + rect.width / 2 || width / 2) - barWidth / 2,
        8,
        Math.max(8, width - barWidth - 8),
      );

      const activeWsId = activeWorkspaceIdRef.current;
      const sourceNode = activeWsId
        ? workspaceContentRef.current[activeWsId]?.nodes.find((n) => n.id === sourceNodeId)
        : undefined;
      // P1-6: Account for prepended `# Title\n\n` prefix in NoteCard `firstLineAsTitle` mode
      // (NOT when selecting inside ReadingPanel, which renders `node.content` directly).
      const isReadingBody = bodyEl.hasAttribute("data-reading-body");
      const noteContentOffset =
        !isReadingBody && sourceNode?.kind === "note"
          ? buildRenderableNodeMarkdownWithOffset(sourceNode.title, sourceNode.content).bodyOffset
          : 0;
      const resolvedSelection = sourceNode
        ? resolveMarkdownSelectionRange(
            bodyEl,
            range,
            sourceNode.content,
            text,
            noteContentOffset > 0 ? { contentOffset: noteContentOffset } : undefined,
          )
        : null;
      if (noteContentOffset > 0 && resolvedSelection === null) {
        if (activeSelectionRef.current) {
          clearActiveSelection();
        }
        return;
      }
      const startOffset =
        resolvedSelection?.startOffset ?? computeSelectionStartOffset(bodyEl, range, text);
      const endOffset = resolvedSelection?.endOffset ?? startOffset + text.length;
      const now = performance.now();
      const nextSelection: ActiveTextSelection = {
        sourceNodeId,
        quote: resolvedSelection?.quote ?? text,
        startOffset,
        endOffset,
        x,
        y,
      };

      // Update ref BEFORE syncFrozenCards so the source card is immediately frozen!
      activeSelectionRef.current = nextSelection;
      setActiveSelection(nextSelection);
      wsPhysicsRef.current.setSelectionActive(true, now);
      syncFrozenCards(now);
    };
    evaluateSelectionRef.current = evaluateSelection;

    const handleMouseUp = (e: MouseEvent) => {
      if (settingsTabRef.current !== null || authGateVisibleRef.current) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest(".selection-bar")) {
        return;
      }
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current);
      }
      selectionTimerRef.current = window.setTimeout(evaluateSelection, 120);
    };

    document.addEventListener("mouseup", handleMouseUp);
    const handleSelectionChange = () => {
      if (
        settingsTabRef.current !== null ||
        authGateVisibleRef.current ||
        portalRef.current.getMode() !== "workspace"
      ) {
        return;
      }
      if (!isMobileViewportRef.current && lastInputTypeRef.current !== "touch") {
        return;
      }
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current);
      }
      selectionTimerRef.current = window.setTimeout(evaluateSelection, 150);
    };
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      evaluateSelectionRef.current = null;
      document.removeEventListener("mouseup", handleMouseUp);
      document.removeEventListener("selectionchange", handleSelectionChange);
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current);
      }
    };
  }, [clearActiveSelection, syncFrozenCards]);

  const handleDeleteNodeRef = useRef<((nodeId: string) => void) | null>(null);

  // Global keyboard shortcuts (Esc, ⌘Z undo, Delete edge/card, L keyboard-connect, 1/2/3 selection, Atlas pan/zoom)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // P1-7: Completely block all background canvas/app shortcuts while AuthGateModal is open.
      if (authGateVisibleRef.current) {
        return;
      }
      // P1-9: Never intercept keystrokes while Chinese/CJK IME is composing
      if (isImeComposingEvent(e)) {
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditingInput = isEditableKeyboardTarget(target);
      const isEditableActiveElement =
        typeof document !== "undefined" && isEditableKeyboardTarget(document.activeElement);

      // ⌘, / Ctrl+, toggles Unified SettingsModal (IME-guarded)
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === ",") {
        e.preventDefault();
        if (settingsTabRef.current !== null) {
          closeSettingsModal();
        } else {
          openSettingsModal("models");
        }
        return;
      }

      // ⇧⌘L / Ctrl+Shift+L toggles Paper <-> Starfield theme (guarded against blocking gates, IME, key repeat)
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        !e.altKey &&
        (e.key.toLowerCase() === "l" || e.code === "KeyL")
      ) {
        e.preventDefault();
        if (!e.repeat) {
          handleToggleTheme();
        }
        return;
      }

      // ⌘\ / Ctrl+\ toggles LeftGroupSidebar (guarded against editable inputs, IME, and SettingsModal)
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        e.key === "\\" &&
        !isEditingInput &&
        settingsTabRef.current === null
      ) {
        e.preventDefault();
        handleToggleLeftSidebar();
        return;
      }

      // ⌘J / Ctrl+J: Ask AI / Re-answer on active note-like card (IME-guarded, blocks Chrome/Firefox Downloads & Safari ⌘J)
      // Explicitly disabled inside the right-panel follow-up composer (`[data-followup-input]`),
      // when Shift is held (never hijacks DevTools Ctrl+Shift+J / ⇧⌘J), or when SettingsModal/SearchBar/dockMenu is open!
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "j" &&
        settingsTabRef.current === null &&
        !searchOpenRef.current &&
        !dockMenuOpenRef.current &&
        portalRef.current.getMode() === "workspace"
      ) {
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        const inFollowUpInput = Boolean(
          target?.closest("[data-followup-input]") ||
            (document.activeElement instanceof Element &&
              document.activeElement.closest("[data-followup-input]")),
        );
        if (inFollowUpInput) {
          e.preventDefault();
          return;
        }
        const isCardPanelActive =
          rightPanelRef.current.open &&
          rightPanelRef.current.mode === "card" &&
          rightPanelRef.current.nodeId !== null;
        const targetNodeId =
          canvasEditingNodeIdRef.current ??
          (isCardPanelActive && rightPanelRef.current.detailEditing === "user"
            ? rightPanelRef.current.nodeId
            : null) ??
          (!isEditingInput
            ? ((isCardPanelActive ? rightPanelRef.current.nodeId : null) ??
              selectedNodeIdRef.current)
            : null);
        if (targetNodeId) {
          const wsId = activeWorkspaceIdRef.current;
          const candidate = wsId
            ? workspaceContentRef.current[wsId]?.nodes.find(
                (n) => n.id === targetNodeId && n.deletedAt === null,
              )
            : undefined;
          if (candidate && isNoteLikeKind(candidate.kind)) {
            e.preventDefault();
            askAiInPlaceRef.current?.(targetNodeId);
            return;
          }
        }
        // Always prevent browser Downloads / Safari jump while in workspace mode
        e.preventDefault();
        return;
      }

      if (e.key === "Escape") {
        const hadPendingExpandFly = cameraFlyRef.current?.expandNodeId !== undefined;
        cameraFlyRef.current = null;
        // Unified SettingsModal ALWAYS closes first and NEVER exits workspace to Atlas
        if (settingsTabRef.current !== null) {
          e.preventDefault();
          closeSettingsModal();
          return;
        }
        // P1-7: Pressing Escape mid-card-drag cancels & rolls back drag instead of exiting to Atlas
        if (cardDragRef.current?.moved) {
          finishCardDragRef.current?.(false);
          return;
        }
        if (edgeLinkRef.current !== null) {
          cancelActiveEdgeLink();
          return;
        }
        if (connectingFromRef.current !== null) {
          e.preventDefault();
          clearTouchConnectMode();
          return;
        }
        if (longPressActionTargetRef.current !== null) {
          e.preventDefault();
          clearLongPressActionTarget();
          return;
        }
        if (dockMenuOpenRef.current) {
          setDockMenuOpen(false);
          return;
        }
        if (selectedEdgeRef.current !== null) {
          clearHoveredEdgeOverlay();
          return;
        }

        // Step 1 (Designer §3.3): Clear active text selection / SelectionFloatingBar first
        if (activeSelectionRef.current) {
          hoveredCardIdsRef.current.clear();
          focusedCardIdsRef.current.clear();
          clearActiveSelection();
          window.getSelection()?.removeAllRanges();
          return;
        }
        if (rightPanelRef.current.open && !isEditingInput) {
          const domSel = window.getSelection();
          if (domSel && !domSel.isCollapsed && domSel.toString().trim().length > 0) {
            const anchorEl =
              domSel.anchorNode instanceof Element
                ? domSel.anchorNode
                : domSel.anchorNode?.parentElement;
            if (anchorEl?.closest("[data-unified-panel]")) {
              e.preventDefault();
              domSel.removeAllRanges();
              clearActiveSelection();
              return;
            }
          }
        }

        // Step 2: Exit active edit (panel detailEditing, canvas inline edit, table cell, or Atlas summary edit)
        if (isEditingInput) {
          const isTableCellInput = target?.hasAttribute("data-table-cell") ?? false;
          target?.blur();
          if (rightPanelRef.current.detailEditing !== "none") {
            handleChangeDetailEditing("none");
            return;
          }
          if (
            !isTableCellInput &&
            canvasEditingNodeIdRef.current !== null &&
            target?.closest(`[data-node-id="${canvasEditingNodeIdRef.current}"]`)
          ) {
            exitEditingNode();
          }
          return;
        }
        if (rightPanelRef.current.detailEditing !== "none") {
          e.preventDefault();
          handleChangeDetailEditing("none");
          return;
        }
        if (editingAtlasSummaryIdRef.current !== null) {
          handleCommitAtlasSummaryEdit();
          return;
        }
        if (draftWorkspaceRef.current !== null) {
          e.preventDefault();
          const val = draftEditorHandleRef.current?.flush() ?? draftWorkspaceRef.current.title;
          handleCommitDraftWorkspaceRef.current?.(val);
          return;
        }
        if (canvasEditingNodeIdRef.current !== null) {
          e.preventDefault();
          expandStateMachineRef.current.handleEscape(true);
          exitEditingNode();
          return;
        }

        // Floating unpinned LeftGroupSidebar is an overlay above canvas cards; close it before collapsing cards.
        if (leftSidebarOpenRef.current && !leftSidebarPinnedRef.current) {
          e.preventDefault();
          setLeftSidebarVisibility(false);
          return;
        }

        // Step 2.5 (v0.8-M2): Second Escape collapses floating expanded card (or cancels pending far-zoom fly-to-expand) without closing chat sidebar
        if (expandedNodeIdRef.current !== null || hadPendingExpandFly) {
          e.preventDefault();
          collapseExpandedNode();
          return;
        }

        // Step 3: Close UnifiedRightPanel
        if (rightPanelRef.current.open) {
          e.preventDefault();
          closeRightPanel();
          return;
        }

        // Step 4: Exit workspace to Atlas
        if (portalRef.current.getMode() !== "atlas") {
          exitWorkspace();
        }
        return;
      }

      if (settingsTabRef.current !== null) {
        return;
      }

      if (activeSelectionRef.current && !isEditingInput) {
        if (e.key === "1") {
          e.preventDefault();
          handleSelectionBarAction("branch");
          return;
        }
        if (e.key === "2") {
          e.preventDefault();
          handleSelectionBarAction("new");
          return;
        }
        if (e.key === "3") {
          e.preventDefault();
          handleSelectionBarAction("todo");
          return;
        }
      }

      if (isEditingInput || dockMenuOpenRef.current || searchOpenRef.current) {
        return;
      }

      // Session-wide LIFO ⌘Z / Ctrl+Z tombstone-safe undo (blocked inside any editable target / CM6 / IME / open modal)
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "z" &&
        !isEditableActiveElement
      ) {
        if (undoStackRef.current.length > 0) {
          e.preventDefault();
          handleUndoAction();
          return;
        }
      }

      // P0-1 & P1-6: Global ⇧⌘Z / Ctrl+Shift+Z / Ctrl+Y redo shortcut (strictly respecting editable focus exemption)
      const isRedoShortcut =
        !isEditableActiveElement &&
        !e.altKey &&
        (((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "z") ||
          (e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === "y"));
      if (isRedoShortcut) {
        if (redoStackRef.current.length > 0) {
          if (handleRedoAction()) {
            e.preventDefault();
            return;
          }
        }
        const wsId = activeWorkspaceIdRef.current;
        if (
          wsId &&
          portalRef.current.getMode() === "workspace" &&
          brainstormControllerRef.current &&
          !brainstormControllerRef.current.isStreaming(wsId) &&
          brainstormControllerRef.current.canRedo(wsId)
        ) {
          e.preventDefault();
          void brainstormControllerRef.current.redoTurn(wsId);
          return;
        }
      }

      // Keyboard edge-connect navigation (Spec §4.7: L -> Tab/Shift+Tab -> Enter / Esc)
      if (edgeLinkRef.current?.keyboardMode) {
        const link = edgeLinkRef.current;
        const boardRects = (link.board === "atlas" ? getAtlasCardRects() : getWorkspaceCardRects())
          .filter((r) => r.id !== link.sourceCardId)
          .sort((a, b) => a.y - b.y || a.x - b.x);
        if (e.key === "Tab" && boardRects.length > 0) {
          e.preventDefault();
          const curIdx = boardRects.findIndex((r) => r.id === link.targetCardId);
          const delta = e.shiftKey ? -1 : 1;
          const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + boardRects.length) % boardRects.length;
          const nextRect = boardRects[nextIdx];
          if (nextRect) {
            const dup = isBoardPairConnected(link.board, link.sourceCardId, nextRect.id);
            link.targetCardId = nextRect.id;
            link.targetContact = {
              sd: 0,
              x: nextRect.x,
              y: nextRect.y + nextRect.h / 2,
              nx: -1,
              ny: 0,
            };
            link.targetDuplicate = dup;
            const map =
              link.board === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
            for (const [id, el] of map.entries()) {
              el.classList.toggle("is-edge-hot", id === nextRect.id && !dup);
              el.classList.toggle("is-edge-duplicate", id === nextRect.id && dup);
            }
          }
          return;
        }
        if (e.key === "Enter" && link.targetCardId) {
          e.preventDefault();
          if (!isBoardPairConnected(link.board, link.sourceCardId, link.targetCardId)) {
            completeMagneticLink(link.board, link.sourceCardId, link.targetCardId);
          }
          cancelActiveEdgeLink();
          return;
        }
      }

      // Delete / Backspace disconnects selected edge (Spec §4.5), OR soft-deletes selected card (P0-2 guarded)
      if (e.key === "Backspace" || e.key === "Delete") {
        if (selectedEdgeRef.current) {
          e.preventDefault();
          const sel = selectedEdgeRef.current;
          disconnectEdge(sel.board, sel.edgeId);
          return;
        }
        if (
          portalRef.current.getMode() === "workspace" &&
          cardDragRef.current === null &&
          edgeLinkRef.current === null &&
          openCardMenuIdsRef.current.size === 0 &&
          canvasEditingNodeIdRef.current === null &&
          rightPanelRef.current.detailEditing === "none" &&
          !searchOpenRef.current &&
          selectedNodeIdRef.current !== null
        ) {
          e.preventDefault();
          handleDeleteNodeRef.current?.(selectedNodeIdRef.current);
          return;
        }
      }

      // UnifiedRightPanel open: intercept ArrowLeft/ArrowRight so cards behind panel never nudge,
      // and scroll panel body via ArrowUp / ArrowDown / PageUp / PageDown when focus is outside inputs
      if (
        portalRef.current.getMode() === "workspace" &&
        rightPanelRef.current.open &&
        !isEditingInput &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          return;
        }
        if (
          e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "PageUp" ||
          e.key === "PageDown"
        ) {
          const scrollBody = document.querySelector<HTMLElement>("[data-panel-scroll-body]");
          if (scrollBody) {
            e.preventDefault();
            const delta =
              e.key === "ArrowUp"
                ? -80
                : e.key === "ArrowDown"
                  ? 80
                  : e.key === "PageUp"
                    ? -Math.max(240, scrollBody.clientHeight * 0.85)
                    : Math.max(240, scrollBody.clientHeight * 0.85);
            if (typeof scrollBody.scrollBy === "function") {
              scrollBody.scrollBy({
                top: delta,
                behavior: reducedMotionRef.current ? "auto" : "smooth",
              });
            } else {
              scrollBody.scrollTop += delta;
            }
            return;
          }
        }
      }

      // Space supports both hold-and-drag panning (Space + left-drag) and quick-tap right-panel toggle (on keyup without drag).
      if (
        (e.key === " " || e.code === "Space") &&
        canvasEditingNodeIdRef.current === null &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        const activeEl = document.activeElement instanceof Element ? document.activeElement : null;
        const targetEl = e.target instanceof Element ? e.target : null;
        const inEditableOrInteractive = Boolean(
          targetEl?.closest(
            'input, textarea, [contenteditable="true"], .cm-editor, button, a, [role="button"]',
          ) ||
            activeEl?.closest(
              'input, textarea, [contenteditable="true"], .cm-editor, button, a, [role="button"]',
            ),
        );
        if (!inEditableOrInteractive) {
          e.preventDefault();
          if (e.repeat) {
            return;
          }
          spacePanHeldRef.current = true;
          spacePanDraggedRef.current = false;
          spacePanToggleEligibleRef.current =
            portalRef.current.getMode() === "workspace" &&
            edgeLinkRef.current === null &&
            openCardMenuIdsRef.current.size === 0 &&
            activeSelectionRef.current === null &&
            selectedNodeIdRef.current !== null;
          return;
        }
      }

      // P1-6 (Design Spec §3.3): Selected card Enter enters editing; Arrow nudges 8px (Shift+Arrow 40px)
      if (
        portalRef.current.getMode() === "workspace" &&
        canvasEditingNodeIdRef.current === null &&
        edgeLinkRef.current === null &&
        openCardMenuIdsRef.current.size === 0 &&
        activeSelectionRef.current === null &&
        selectedNodeIdRef.current !== null &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        if (e.key === "Enter") {
          const activeEl =
            document.activeElement instanceof Element ? document.activeElement : null;
          const targetEl = e.target instanceof Element ? e.target : null;
          if (
            activeEl?.closest('button, a, [role="button"]') ||
            targetEl?.closest('button, a, [role="button"]')
          ) {
            return;
          }
          e.preventDefault();
          enterEditingNode(selectedNodeIdRef.current);
          return;
        }
        if (
          e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight"
        ) {
          const wsId = activeWorkspaceIdRef.current;
          const nodeId = selectedNodeIdRef.current;
          const bundle = wsId ? workspaceContentRef.current[wsId] : undefined;
          const targetNode = bundle?.nodes.find((n) => n.id === nodeId);
          if (wsId && bundle && targetNode) {
            e.preventDefault();
            lastUserCanvasInteractionAtRef.current = Date.now();
            const step = e.shiftKey ? 40 : 8;
            const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
            const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
            const nextX = targetNode.x + dx;
            const nextY = targetNode.y + dy;
            const movedStamp = Date.now();
            const collapsedHiddenIds =
              subtreeCollapseRef.current.workspaceId === wsId &&
              subtreeCollapseRef.current.isNodeCollapsed(nodeId)
                ? computeSubtreeCollapseState(bundle.nodes, bundle.edges, new Set([nodeId]))
                    .hiddenNodeIds
                : null;
            const movedNodesToPersist: CanvasNode[] = [];
            const nextNodes = bundle.nodes.map((n) => {
              if (n.id === nodeId) {
                const movedNode: CanvasNode = {
                  ...n,
                  x: nextX,
                  y: nextY,
                  updatedAt: movedStamp,
                };
                movedNodesToPersist.push(movedNode);
                return movedNode;
              }
              if (collapsedHiddenIds?.has(n.id) && n.deletedAt === null) {
                const shiftedChild: CanvasNode = {
                  ...n,
                  x: n.x + dx,
                  y: n.y + dy,
                  updatedAt: movedStamp,
                };
                movedNodesToPersist.push(shiftedChild);
                return shiftedChild;
              }
              return n;
            });
            const pNode = wsPhysicsRef.current.getNode(nodeId);
            if (pNode) {
              pNode.baseX = nextX;
              pNode.baseY = nextY;
              pNode.hx = nextX;
              pNode.hy = nextY;
              pNode.px = nextX;
              pNode.py = nextY;
              pNode.vx = 0;
              pNode.vy = 0;
              pNode.avoiding = false;
            }
            const cardEl = cardElementsRef.current.get(nodeId);
            if (cardEl) {
              cardEl.style.left = `${nextX}px`;
              cardEl.style.top = `${nextY}px`;
            }
            markNodePinned(wsId, nodeId);
            localMutationSeqRef.current += 1;
            workspaceContentRef.current = {
              ...workspaceContentRef.current,
              [wsId]: {
                ...bundle,
                nodes: nextNodes,
              },
            };
            setWorkspaceContent((prev) => {
              const cur = prev[wsId];
              if (!cur) return prev;
              return {
                ...prev,
                [wsId]: {
                  ...cur,
                  nodes: cur.nodes.map((n) => {
                    if (n.id === nodeId) {
                      return { ...n, x: nextX, y: nextY, updatedAt: movedStamp };
                    }
                    if (collapsedHiddenIds?.has(n.id) && n.deletedAt === null) {
                      return { ...n, x: n.x + dx, y: n.y + dy, updatedAt: movedStamp };
                    }
                    return n;
                  }),
                },
              };
            });
            for (const moved of movedNodesToPersist) {
              if (transientNewNodeIdRef.current !== moved.id) {
                void persistNodeToStorage(
                  moved,
                  isNodeActivelyStreaming(moved) ? { skipOutbox: true } : undefined,
                );
              }
            }
            return;
          }
        }
      }

      // v1.1 Subtree collapse/expand shortcut `.` or `⌘.` / `Ctrl+.` for selected or expanded branch node
      if (
        e.key === "." &&
        !e.altKey &&
        !e.shiftKey &&
        !isEditableActiveElement &&
        portalRef.current.getMode() === "workspace" &&
        canvasEditingNodeIdRef.current === null &&
        !panelInputFocusedRef.current &&
        edgeLinkRef.current === null &&
        openCardMenuIdsRef.current.size === 0 &&
        !panelMobileMenuOpenRef.current &&
        !syncPopoverOpenRef.current &&
        longPressActionTargetRef.current === null &&
        connectingFromRef.current === null &&
        activeSelectionRef.current === null &&
        rightPanelRef.current.detailEditing === "none"
      ) {
        const activeEl = document.activeElement instanceof Element ? document.activeElement : null;
        const targetEl = e.target instanceof Element ? e.target : null;
        const editableSelector =
          'input, textarea, [contenteditable]:not([contenteditable="false"]), .cm-editor';
        const inEditable = Boolean(
          targetEl?.closest(editableSelector) || activeEl?.closest(editableSelector),
        );
        const branchNodeId = selectedNodeIdRef.current ?? expandedNodeIdRef.current;
        if (
          !inEditable &&
          branchNodeId !== null &&
          (getSubtreeChildCountRef.current?.(branchNodeId) ?? 0) > 0
        ) {
          e.preventDefault();
          lastUserCanvasInteractionAtRef.current = Date.now();
          toggleSubtreeRef.current?.(branchNodeId);
          return;
        }
      }

      // Press L on focused/selected card to start keyboard edge connect from right midpoint (Spec §4.7)
      // P2-3: Guard with editingNodeIdRef.current === null so editing mode never starts edge-linking.
      if (
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.key.toLowerCase() === "l" &&
        canvasEditingNodeIdRef.current === null
      ) {
        const mode = portalRef.current.getMode();
        const board: "atlas" | "workspace" | null =
          mode === "atlas" ? "atlas" : mode === "workspace" ? "workspace" : null;
        const sourceId = board === "atlas" ? focusedAtlasIdRef.current : selectedNodeIdRef.current;
        if (board && sourceId) {
          const boardRects = board === "atlas" ? getAtlasCardRects() : getWorkspaceCardRects();
          const srcRect = boardRects.find((r) => r.id === sourceId);
          if (srcRect) {
            e.preventDefault();
            const z = sanitizeZoom(
              board === "atlas" ? atlasCamRef.current.zoom : wsCamRef.current.zoom,
              1,
            );
            edgeLinkRef.current = {
              board,
              sourceCardId: sourceId,
              localX: srcRect.w / z,
              localY: srcRect.h / (2 * z),
              nx: 1,
              ny: 0,
              targetCardId: null,
              targetContact: null,
              targetDuplicate: false,
              smoothedEnd: null,
              pressStartX: srcRect.x + srcRect.w,
              pressStartY: srcRect.y + srcRect.h / 2,
              isPressing: false,
              keyboardMode: true,
            };
            setEdgeConnectActive(true);
            clearHoveredEdgeOverlay();
            document.body.classList.add("is-edge-linking");
            return;
          }
        }
      }

      if (portalRef.current.getMode() === "atlas") {
        const { width, height } = viewportSizeRef.current;
        if (e.key === "0") {
          atlasCamRef.current = createCamera(width / 2, height / 2, 1);
        } else if (e.key === "=" || e.key === "+") {
          zoomAtPoint(
            atlasCamRef.current,
            width / 2,
            height / 2,
            1.15,
            EDGE_CONNECT_METRICS.atlasMinZoom,
            EDGE_CONNECT_METRICS.diveStart,
          );
        } else if (e.key === "-") {
          zoomAtPoint(
            atlasCamRef.current,
            width / 2,
            height / 2,
            1 / 1.15,
            EDGE_CONNECT_METRICS.atlasMinZoom,
            EDGE_CONNECT_METRICS.diveStart,
          );
        } else if (e.key === "ArrowLeft") {
          atlasCamRef.current.x += 64;
        } else if (e.key === "ArrowRight") {
          atlasCamRef.current.x -= 64;
        } else if (e.key === "ArrowUp") {
          atlasCamRef.current.y += 64;
        } else if (e.key === "ArrowDown") {
          atlasCamRef.current.y -= 64;
        } else if (e.key === "Enter" && focusedAtlasIdRef.current) {
          enterWorkspace(focusedAtlasIdRef.current);
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " || e.code === "Space") {
        const wasHeld = spacePanHeldRef.current;
        const didDrag = spacePanDraggedRef.current;
        const toggleEligible = spacePanToggleEligibleRef.current;
        spacePanHeldRef.current = false;
        spacePanDraggedRef.current = false;
        spacePanToggleEligibleRef.current = false;
        if (
          wasHeld &&
          !didDrag &&
          toggleEligible &&
          portalRef.current.getMode() === "workspace" &&
          canvasEditingNodeIdRef.current === null &&
          edgeLinkRef.current === null &&
          openCardMenuIdsRef.current.size === 0 &&
          activeSelectionRef.current === null &&
          selectedNodeIdRef.current !== null
        ) {
          handleToggleRightPanelForNode(selectedNodeIdRef.current);
        }
      }
    };
    const handleWindowBlur = () => {
      spacePanHeldRef.current = false;
      spacePanDraggedRef.current = false;
      spacePanToggleEligibleRef.current = false;
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [
    cancelActiveEdgeLink,
    clearActiveSelection,
    clearHoveredEdgeOverlay,
    clearLongPressActionTarget,
    clearTouchConnectMode,
    closeRightPanel,
    closeSettingsModal,
    completeMagneticLink,
    disconnectEdge,
    enterEditingNode,
    enterWorkspace,
    exitEditingNode,
    exitWorkspace,
    getAtlasCardRects,
    getWorkspaceCardRects,
    handleChangeDetailEditing,
    handleCommitAtlasSummaryEdit,
    handleSelectionBarAction,
    handleToggleLeftSidebar,
    handleRedoAction,
    handleToggleRightPanelForNode,
    handleToggleTheme,
    handleUndoAction,
    isBoardPairConnected,
    isNodeActivelyStreaming,
    markNodePinned,
    openSettingsModal,
    persistNodeToStorage,
    setLeftSidebarVisibility,
    collapseExpandedNode,
  ]);

  const handleCreateNote = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const bundle = workspaceContentRef.current[wsId];
    if (!bundle) return;
    const { width, height } = viewportSizeRef.current;
    const center = screenToWorld(wsCamRef.current, width / 2, height / 2);
    const visibleObstacleNodes = bundle.nodes.filter(
      (n) => n.deletedAt === null && !hiddenNodeIdsRef.current.has(n.id),
    );
    const position = placeIndependentCard({
      existingNodes: visibleObstacleNodes,
      measuredHeights: resolveFullLodHeightMap(wsId),
      positionOverrides: collectActivePhysicsTargets(),
      cardKind: "note",
      cardWidth: DEFAULT_CARD_WIDTHS.note,
      viewportCenter: center,
    });
    const noteNode = createNoteNode({
      id: generateStorageId("note"),
      workspaceId: wsId,
      x: position.x,
      y: position.y,
      title: "新自由笔记",
      content: "",
    });
    localMutationSeqRef.current += 1;
    sessionCreatedNodeIdsRef.current.add(noteNode.id);
    workspaceContentRef.current = {
      ...workspaceContentRef.current,
      [wsId]: { ...bundle, nodes: [...bundle.nodes, noteNode] },
    };
    setWorkspaceContent((prev) => {
      const cur = prev[wsId];
      if (!cur) return prev;
      return {
        ...prev,
        [wsId]: {
          ...cur,
          nodes: [...cur.nodes, noteNode],
        },
      };
    });
    const nextVisible = new Set(visibleNodeIdsRef.current);
    nextVisible.add(noteNode.id);
    visibleNodeIdsRef.current = nextVisible;
    setVisibleNodeIds(nextVisible);
    selectedNodeIdRef.current = noteNode.id;
    setSelectedNodeId(noteNode.id);
    syncFrozenCards(performance.now());
    void persistNodeToStorage(noteNode);
    if (isMobileViewportRef.current) {
      openRightPanelForNodeRef.current?.(noteNode.id, { forceTab: "detail", mobileSnap: "full" });
      handleChangeDetailEditing("user");
    }
  }, [
    collectActivePhysicsTargets,
    handleChangeDetailEditing,
    persistNodeToStorage,
    resolveFullLodHeightMap,
    syncFrozenCards,
  ]);

  const handleCreateTable = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const bundle = workspaceContentRef.current[wsId];
    if (!bundle) return;
    const { width, height } = viewportSizeRef.current;
    const leftOffset = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
    const center = screenToWorld(
      wsCamRef.current,
      leftOffset + (width - leftOffset) / 2,
      height / 2,
    );
    const visibleObstacleNodes = bundle.nodes.filter(
      (n) => n.deletedAt === null && !hiddenNodeIdsRef.current.has(n.id),
    );
    const position = placeIndependentCard({
      existingNodes: visibleObstacleNodes,
      measuredHeights: resolveFullLodHeightMap(wsId),
      positionOverrides: collectActivePhysicsTargets(),
      cardKind: "table",
      cardWidth: DEFAULT_CARD_WIDTHS.table,
      viewportCenter: center,
    });
    const tableNode = createTableNode({
      id: generateStorageId("tbl"),
      workspaceId: wsId,
      x: position.x,
      y: position.y,
      title: "新表格",
      table: {
        columns: [
          { id: "col-1", label: "列 1" },
          { id: "col-2", label: "列 2" },
        ],
        rows: [
          { id: "row-1", cells: { "col-1": "", "col-2": "" } },
          { id: "row-2", cells: { "col-1": "", "col-2": "" } },
        ],
      },
    });
    localMutationSeqRef.current += 1;
    sessionCreatedNodeIdsRef.current.add(tableNode.id);
    workspaceContentRef.current = {
      ...workspaceContentRef.current,
      [wsId]: { ...bundle, nodes: [...bundle.nodes, tableNode] },
    };
    setWorkspaceContent((prev) => {
      const cur = prev[wsId];
      if (!cur) return prev;
      return { ...prev, [wsId]: { ...cur, nodes: [...cur.nodes, tableNode] } };
    });
    setWorkspaces((prev) =>
      prev.map((ws) => (ws.id === wsId ? { ...ws, cardCount: ws.cardCount + 1 } : ws)),
    );
    const nextVisible = new Set(visibleNodeIdsRef.current);
    nextVisible.add(tableNode.id);
    visibleNodeIdsRef.current = nextVisible;
    setVisibleNodeIds(nextVisible);
    selectedNodeIdRef.current = tableNode.id;
    setSelectedNodeId(tableNode.id);
    syncFrozenCards(performance.now());
    void persistNodeToStorage(tableNode);
    if (isMobileViewportRef.current) {
      openRightPanelForNodeRef.current?.(tableNode.id, { forceTab: "detail", mobileSnap: "full" });
    }
  }, [collectActivePhysicsTargets, persistNodeToStorage, resolveFullLodHeightMap, syncFrozenCards]);

  const handleCreateTimeline = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const bundle = workspaceContentRef.current[wsId];
    if (!bundle) return;
    const { width, height } = viewportSizeRef.current;
    const leftOffset = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
    const center = screenToWorld(
      wsCamRef.current,
      leftOffset + (width - leftOffset) / 2,
      height / 2,
    );
    const visibleObstacleNodes = bundle.nodes.filter(
      (n) => n.deletedAt === null && !hiddenNodeIdsRef.current.has(n.id),
    );
    const position = placeIndependentCard({
      existingNodes: visibleObstacleNodes,
      measuredHeights: resolveFullLodHeightMap(wsId),
      positionOverrides: collectActivePhysicsTargets(),
      cardKind: "timeline_task",
      cardWidth: DEFAULT_CARD_WIDTHS.timeline_task,
      viewportCenter: center,
    });
    const timelineNode = createTimelineTaskNode({
      id: generateStorageId("tl"),
      workspaceId: wsId,
      x: position.x,
      y: position.y,
      title: "本周计划",
      timeline: { lane: "本周计划", items: [] },
    });
    localMutationSeqRef.current += 1;
    sessionCreatedNodeIdsRef.current.add(timelineNode.id);
    workspaceContentRef.current = {
      ...workspaceContentRef.current,
      [wsId]: { ...bundle, nodes: [...bundle.nodes, timelineNode] },
    };
    setWorkspaceContent((prev) => {
      const cur = prev[wsId];
      if (!cur) return prev;
      return { ...prev, [wsId]: { ...cur, nodes: [...cur.nodes, timelineNode] } };
    });
    setWorkspaces((prev) =>
      prev.map((ws) => (ws.id === wsId ? { ...ws, cardCount: ws.cardCount + 1 } : ws)),
    );
    const nextVisible = new Set(visibleNodeIdsRef.current);
    nextVisible.add(timelineNode.id);
    visibleNodeIdsRef.current = nextVisible;
    setVisibleNodeIds(nextVisible);
    selectedNodeIdRef.current = timelineNode.id;
    setSelectedNodeId(timelineNode.id);
    syncFrozenCards(performance.now());
    void persistNodeToStorage(timelineNode);
    if (isMobileViewportRef.current) {
      openRightPanelForNodeRef.current?.(timelineNode.id, {
        forceTab: "detail",
        mobileSnap: "full",
      });
    }
  }, [collectActivePhysicsTargets, persistNodeToStorage, resolveFullLodHeightMap, syncFrozenCards]);

  const handleCreateCardByKind = useCallback(
    (kind: CanvasNodeKind) => {
      setDockMenuOpen(false);
      const visibleKind = normalizeVisibleNodeKind(kind);
      if (visibleKind === "table") {
        handleCreateTable();
      } else if (visibleKind === "timeline_task") {
        handleCreateTimeline();
      } else {
        handleCreateNote();
      }
    },
    [handleCreateNote, handleCreateTable, handleCreateTimeline],
  );

  // Inline document-card creation on Home Atlas (Spec §2.2: + 新画布 appears in open viewport center slot)
  const handleStartDraftWorkspace = useCallback(() => {
    const { width, height } = viewportSizeRef.current;
    const center = screenToWorld(atlasCamRef.current, width / 2, height / 2);
    const { minWidth: fallbackDocWidth } = computeAtlasDocWidthBounds(fontScaleRef.current);
    const others = workspacesRef.current.map((ws) => {
      const s = docCardSizesRef.current.get(ws.id);
      return {
        id: ws.id,
        x: ws.x,
        y: ws.y,
        w: s?.width ?? fallbackDocWidth,
        h: s?.height ?? estimateDocCardHeight(ws.summary),
      };
    });
    const slot = findOpenAtlasSlot(
      center.x - fallbackDocWidth / 2,
      center.y - DEFAULT_DOC_CARD_HEIGHT / 2,
      fallbackDocWidth,
      DEFAULT_DOC_CARD_HEIGHT,
      others,
      undefined,
      ATLAS_MIN_CARD_GAP_PX,
    );
    const nextDraft = { x: slot.x, y: slot.y, title: "" };
    discardingDraftWorkspaceRef.current = false;
    draftWorkspaceRef.current = nextDraft;
    setDraftWorkspace(nextDraft);
  }, []);

  // P0-2: Read draftWorkspaceRef.current directly in the event handler — ZERO side effects inside
  // React state updaters, so React 19 <StrictMode> never double-creates canvases or storage writes!
  const handleCommitDraftWorkspace = useCallback(
    (explicitDoc?: string) => {
      if (clearingLocalDataRef.current || discardingDraftWorkspaceRef.current) {
        return;
      }
      const current = draftWorkspaceRef.current;
      if (!current) {
        return;
      }
      const rawDoc =
        explicitDoc !== undefined
          ? explicitDoc
          : (draftEditorHandleRef.current?.getValue() ?? current.title);
      draftWorkspaceRef.current = null;
      setDraftWorkspace(null);

      const parsed = parseMarkdownDoc(rawDoc);
      const title = parsed.title.trim();
      const summary = clampWorkspaceSummary(parsed.body);
      // Designer §5: Empty title on newly created blank Atlas card removes cleanly without writing Outbox
      if (!title) {
        return;
      }

      const newWsId = generateStorageId("ws_topic");
      newlyCreatedWorkspaceIdsRef.current.add(newWsId);
      const newWs = createWorkspace({
        id: newWsId,
        title,
        summary,
        hub: true,
        cardCount: 0,
        defaultCardKind: normalizeVisibleNodeKind(defaultNewWorkspaceCardKindRef.current),
        x: current.x,
        y: current.y,
        lastVisitedDaysAgo: 0,
      });
      localMutationSeqRef.current += 1;
      setWorkspaces((prev) => [...prev, newWs]);
      setWorkspaceContent((prev) => ({
        ...prev,
        [newWsId]: { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[] },
      }));
      workspacesRef.current = [...workspacesRef.current, newWs];
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [newWsId]: { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[] },
      };
      void persistWorkspaceToStorage(newWs);
    },
    [persistWorkspaceToStorage],
  );
  handleCommitDraftWorkspaceRef.current = handleCommitDraftWorkspace;

  const handleUpdateNote = useCallback(
    (
      nodeId: string,
      patch: { title?: string; content?: string },
      mappedAnchors?: readonly Cm6AnchorSpan[],
      options?: { readonly skipOutbox?: boolean },
    ) => {
      if (clearingLocalDataRef.current) return;
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && isNoteLikeKind(n.kind));
      if (!bundle || !existing || !isNoteLikeKind(existing.kind)) return;
      // P0-1 defensive guard: never let a late unmount/debounced edit callback clobber an actively streaming node
      if (isNodeActivelyStreaming(existing)) return;
      const nextTitle = patch.title ?? existing.title;
      const nextContentText = patch.content ?? existing.content;
      const updatedAt = Date.now();
      const updatedNote: CanvasNode = {
        ...existing,
        title: nextTitle,
        content: nextContentText,
        summary: deriveSummary(nextContentText || nextTitle),
        updatedAt,
      };
      const { nextNodes, modifiedChildren } = remapChildSourceSelections(
        bundle.nodes,
        nodeId,
        updatedNote,
        mappedAnchors,
        updatedAt,
      );
      const isTransient = transientNewNodeIdRef.current === nodeId;
      const skipOutbox = Boolean(options?.skipOutbox || flushingForAskAiRef.current);
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: nextNodes,
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: nextNodes,
          },
        };
      });
      // P1-5: Keep newly spawned blank note transient (0 D1 outbox push) until editing exits with real content
      if (!isTransient) {
        void persistNodeToStorage(updatedNote, skipOutbox ? { skipOutbox: true } : undefined);
      }
      for (const child of modifiedChildren) {
        void persistNodeToStorage(child, skipOutbox ? { skipOutbox: true } : undefined);
      }
    },
    [isNodeActivelyStreaming, persistNodeToStorage],
  );

  const handleUpdateUserPrompt = useCallback(
    (nodeId: string, promptDoc: string, options?: { readonly skipOutbox?: boolean }) => {
      if (clearingLocalDataRef.current) return;
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && isNoteLikeKind(n.kind));
      if (!bundle || !existing || !isNoteLikeKind(existing.kind)) return;
      const parsedTitle = parseMarkdownDoc(promptDoc).title.trim();
      const updatedAt = Date.now();
      const updatedNode: CanvasNode = {
        ...existing,
        prompt: promptDoc,
        title: parsedTitle || existing.title,
        updatedAt,
      };
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      if (transientNewNodeIdRef.current !== nodeId) {
        const skipOutbox = Boolean(
          options?.skipOutbox ||
            flushingForAskAiRef.current ||
            existing.aiMeta?.status === "streaming" ||
            existing.aiMeta?.status === "queued",
        );
        void enqueuePersist(async () => {
          const latestStored = await storage.getEntity("nodes", nodeId);
          if (latestStored && latestStored.deleted_at !== null) {
            return;
          }
          const base = latestStored ?? canvasNodeToSyncInput(updatedNode);
          await storage.putEntity(
            "nodes",
            {
              ...base,
              prompt: promptDoc,
              title: updatedNode.title,
            },
            { skipOutbox, now: updatedAt },
          );
        });
      }
    },
    [enqueuePersist, storage],
  );

  const handleUpdateAiAnswer = useCallback(
    (nodeId: string, nextContent: string, mappedAnchors?: readonly Cm6AnchorSpan[]) => {
      if (clearingLocalDataRef.current) return;
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && isNoteLikeKind(n.kind));
      if (!bundle || !existing || !isNoteLikeKind(existing.kind) || !existing.aiMeta) return;
      const updatedAt = Date.now();
      const updatedParent: CanvasNode = {
        ...existing,
        content: nextContent,
        summary: deriveSummary(nextContent || existing.prompt || existing.title),
        updatedAt,
        aiMeta: {
          ...existing.aiMeta,
          editedByUser: true,
        },
      };

      const { nextNodes, modifiedChildren } = remapChildSourceSelections(
        bundle.nodes,
        nodeId,
        updatedParent,
        mappedAnchors,
        updatedAt,
      );

      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: { ...bundle, nodes: nextNodes },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: { ...cur, nodes: nextNodes },
        };
      });
      void persistNodeToStorage(updatedParent);
      for (const child of modifiedChildren) {
        void persistNodeToStorage(child);
      }
    },
    [persistNodeToStorage],
  );

  const handleToggleTaskStatus = useCallback(
    (nodeId: string, taskId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "timeline_task");
      if (!bundle || !existing || existing.kind !== "timeline_task") return;
      const updatedAt = Date.now();
      const nextItems = existing.timeline.items.map((item) =>
        item.id === taskId ? { ...item, status: cycleTimelineTaskStatus(item.status) } : item,
      );
      const updatedNode: CanvasNode = {
        ...existing,
        summary: summarizeTimelineTasks(nextItems),
        updatedAt,
        timeline: { ...existing.timeline, items: nextItems },
      };
      localMutationSeqRef.current += 1;
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((node) => {
              if (node.id !== nodeId || node.kind !== "timeline_task") return node;
              const items = node.timeline.items.map((item) =>
                item.id === taskId
                  ? { ...item, status: cycleTimelineTaskStatus(item.status) }
                  : item,
              );
              return {
                ...node,
                summary: summarizeTimelineTasks(items),
                updatedAt,
                timeline: { ...node.timeline, items },
              };
            }),
          },
        };
      });
      void persistNodeToStorage(updatedNode);
    },
    [persistNodeToStorage],
  );

  const handleAddTimelineTask = useCallback(
    (
      nodeId: string,
      input: { readonly title: string; readonly startRatio: number; readonly endRatio: number },
    ) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "timeline_task");
      if (!bundle || !existing || existing.kind !== "timeline_task") return;
      const updatedAt = Date.now();
      const newItem = createTimelineTaskItem({
        id: generateStorageId("task"),
        title: input.title,
        status: "todo",
        startRatio: input.startRatio,
        endRatio: input.endRatio,
      });
      const nextItems = [...existing.timeline.items, newItem];
      const updatedNode: CanvasNode = {
        ...existing,
        summary: summarizeTimelineTasks(nextItems),
        updatedAt,
        timeline: { ...existing.timeline, items: nextItems },
      };
      if (transientNewNodeIdRef.current === nodeId) {
        transientNewNodeIdRef.current = null;
      }
      localMutationSeqRef.current += 1;
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((node) => {
              if (node.id !== nodeId || node.kind !== "timeline_task") return node;
              const items = [...node.timeline.items, newItem];
              return {
                ...node,
                summary: summarizeTimelineTasks(items),
                updatedAt,
                timeline: { ...node.timeline, items },
              };
            }),
          },
        };
      });
      void persistNodeToStorage(updatedNode);
    },
    [persistNodeToStorage],
  );

  const handleUpdateTimelineTask = useCallback(
    (nodeId: string, taskId: string, patch: TimelineTaskEditPatch) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "timeline_task");
      if (!bundle || !existing || existing.kind !== "timeline_task") return;
      const updatedAt = Date.now();
      const applyPatch = (items: typeof existing.timeline.items) =>
        items.map((item) => {
          if (item.id !== taskId) return item;
          return createTimelineTaskItem({
            id: item.id,
            title: patch.title ?? item.title,
            status: item.status,
            priority: item.priority,
            startRatio: patch.startRatio ?? item.startRatio,
            endRatio: patch.endRatio ?? item.endRatio,
          });
        });
      const nextItems = applyPatch(existing.timeline.items);
      const updatedNode: CanvasNode = {
        ...existing,
        summary: summarizeTimelineTasks(nextItems),
        updatedAt,
        timeline: { ...existing.timeline, items: nextItems },
      };
      localMutationSeqRef.current += 1;
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((node) => {
              if (node.id !== nodeId || node.kind !== "timeline_task") return node;
              const items = applyPatch(node.timeline.items);
              return {
                ...node,
                summary: summarizeTimelineTasks(items),
                updatedAt,
                timeline: { ...node.timeline, items },
              };
            }),
          },
        };
      });
      void persistNodeToStorage(updatedNode);
    },
    [persistNodeToStorage],
  );

  const handleDeleteTimelineTask = useCallback(
    (nodeId: string, taskId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "timeline_task");
      if (!bundle || !existing || existing.kind !== "timeline_task") return;
      const updatedAt = Date.now();
      const nextItems = existing.timeline.items.filter((item) => item.id !== taskId);
      const updatedNode: CanvasNode = {
        ...existing,
        summary: summarizeTimelineTasks(nextItems),
        updatedAt,
        timeline: { ...existing.timeline, items: nextItems },
      };
      localMutationSeqRef.current += 1;
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((node) => {
              if (node.id !== nodeId || node.kind !== "timeline_task") return node;
              const items = node.timeline.items.filter((item) => item.id !== taskId);
              return {
                ...node,
                summary: summarizeTimelineTasks(items),
                updatedAt,
                timeline: { ...node.timeline, items },
              };
            }),
          },
        };
      });
      void persistNodeToStorage(updatedNode);
    },
    [persistNodeToStorage],
  );

  const handleUpdateTimelineHeader = useCallback(
    (nodeId: string, patch: { title?: string; description?: string }) => {
      if (clearingLocalDataRef.current) return;
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "timeline_task");
      if (!bundle || !existing || existing.kind !== "timeline_task") return;
      const isTransient = transientNewNodeIdRef.current === nodeId;
      const nextTitle = patch.title ?? existing.title;
      const nextDescription =
        patch.description !== undefined
          ? patch.description.trim()
          : (existing.timeline.description ?? "").trim();
      const updatedAt = Date.now();
      // P1-4: Store timeline's optional header description in `timeline.description` (`timeline_json`),
      // NEVER mutating `node.content` so lossless sidecar content from note/ai_branch stays isolated!
      const { description: _prevDesc, ...timelineRest } = existing.timeline;
      const updatedNode: CanvasNode = {
        ...existing,
        title: nextTitle,
        updatedAt,
        timeline: {
          ...timelineRest,
          lane: nextTitle || existing.timeline.lane,
          ...(nextDescription.length > 0 ? { description: nextDescription } : {}),
        },
      };
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      // P1-5: Keep newly spawned blank timeline transient until editing exits with real content
      if (!isTransient) {
        void persistNodeToStorage(updatedNode);
      }
    },
    [persistNodeToStorage],
  );

  const handleUpdateTimelineTitle = useCallback(
    (nodeId: string, title: string) => {
      handleUpdateTimelineHeader(nodeId, { title });
    },
    [handleUpdateTimelineHeader],
  );

  const handleUpdateTable = useCallback(
    (nodeId: string, patch: { title?: string; table?: TableData }) => {
      if (clearingLocalDataRef.current) return;
      const coordinatorStatus =
        cloudRuntime.streamCoordinatorRef.current?.getNodeStatus(nodeId) ?? null;
      if (
        streamingTableNodeIdsRef.current.has(nodeId) ||
        coordinatorStatus !== null ||
        streamEngineRef.current.isStreaming(nodeId)
      ) {
        return;
      }
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "table");
      if (!bundle || !existing || existing.kind !== "table") return;
      const nextTitle = patch.title ?? existing.title;
      const nextTable = patch.table ?? existing.table;
      // P0-1: Strict 256 KiB UTF-8 + schema backstop before mutating state or persisting to storage/outbox
      if (!isTableData(nextTable) || !isValidTableJson(JSON.stringify(nextTable))) {
        showCanvasBanner("已达表格容量上限（最多 20 列 × 200 行，256 KiB）", true);
        return;
      }
      const isTransient = transientNewNodeIdRef.current === nodeId;
      const updatedAt = Date.now();
      const updatedNode: TableNode = {
        ...existing,
        title: nextTitle,
        table: nextTable,
        content: serializeTableToMarkdown(nextTable),
        summary: summarizeTableData(nextTable),
        updatedAt,
      };
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      // P1-5: Keep newly spawned blank table transient until editing exits with real content
      if (!isTransient) {
        void persistNodeToStorage(updatedNode);
      }
    },
    [cloudRuntime.streamCoordinatorRef, persistNodeToStorage, showCanvasBanner],
  );

  const handleAbortTableStream = useCallback(
    (nodeId: string) => {
      // P0-4: Mirror handleAbortStream generation isolation & wasSuperseded handling
      const nextGen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, nextGen);
      const wasSuperseded = supersededStreamNodeIdsRef.current.delete(nodeId);
      activeRequestIdByNodeIdRef.current.delete(nodeId);

      markTableNodeStreaming(nodeId, false);

      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      if (coordinator && coordinator.getNodeStatus(nodeId) !== null) {
        coordinator.abort(nodeId);
        if (wasSuperseded) {
          void enqueuePersist(async () => {
            await coordinator.abortAndWait(nodeId, { skipOutbox: true });
          });
        }
        return;
      }

      if (wasSuperseded && coordinator) {
        void enqueuePersist(async () => {
          await coordinator.abortAndWait(nodeId, { skipOutbox: true });
        });
      }

      // P1-12: When stopping Demo MockStreamEngine table generation, persist already-streamed rows!
      const abortedMock = streamEngineRef.current.abort(nodeId);
      if (abortedMock) {
        let latestTableNode: TableNode | undefined;
        for (const bundle of Object.values(workspaceContentRef.current)) {
          const found = bundle.nodes.find((n) => n.id === nodeId && n.kind === "table");
          if (found && found.kind === "table") {
            latestTableNode = found;
            break;
          }
        }
        if (
          latestTableNode &&
          isTableData(latestTableNode.table) &&
          isValidTableJson(JSON.stringify(latestTableNode.table))
        ) {
          localMutationSeqRef.current += 1;
          void persistNodeToStorage({
            ...latestTableNode,
            updatedAt: Date.now(),
          });
        }
      }
    },
    [
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      markTableNodeStreaming,
      persistNodeToStorage,
    ],
  );

  const handleGenerateTableWithAi = useCallback(
    (nodeId: string, prompt: string) => {
      const trimmed = prompt.trim();
      if (trimmed.length === 0) return;
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "table");
      if (!bundle || !existing || existing.kind !== "table") return;

      const wasTransient = transientNewNodeIdRef.current === nodeId;
      if (wasTransient) {
        transientNewNodeIdRef.current = null;
      }

      // P1-4: Starting a new AI table stream clears any pending convert undo targeting this node.
      clearConvertUndoForNode(nodeId);

      // P0-4: Advance generation, abort superseded stream cleanly, clear stale error
      const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, gen);
      streamEngineRef.current.abort(nodeId);
      localMutationSeqRef.current += 1;
      setTableAiErrorByNodeId((prev) => {
        if (!(nodeId in prev)) return prev;
        const next = { ...prev };
        delete next[nodeId];
        return next;
      });
      markTableNodeStreaming(nodeId, true);

      const withPromptNode: TableNode = {
        ...existing,
        prompt: trimmed,
        updatedAt: Date.now(),
      };
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? withPromptNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? withPromptNode : n)),
          },
        };
      });

      const activeProfile = activeProfileRef.current;
      const coordinator = cloudRuntime.streamCoordinatorRef.current;

      if (activeProfile && coordinator) {
        supersededStreamNodeIdsRef.current.add(nodeId);
        activeRequestIdByNodeIdRef.current.delete(nodeId);
        coordinator.abort(nodeId, { skipOutbox: true });

        const resolvedModel = activeProfile.defaultModel || activeProfile.name;

        void enqueuePersist(async () => {
          if (wasTransient) {
            if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
              return;
            }
            const alreadyStored = await storage.getEntity("nodes", nodeId);
            if (!alreadyStored) {
              await storage.putEntity("nodes", canvasNodeToSyncInput(withPromptNode), {
                skipOutbox: true,
              });
            }
          }

          await coordinator.abortAndWait(nodeId, { skipOutbox: true });
          if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
            return;
          }

          // P0-4: Re-read latest stored node after abortAndWait and strictly verify it still exists & is a table!
          const latestNode = await storage.getEntity("nodes", nodeId);
          if (!latestNode || latestNode.deleted_at !== null || latestNode.kind !== "table") {
            supersededStreamNodeIdsRef.current.delete(nodeId);
            markTableNodeStreaming(nodeId, false);
            return;
          }

          await storage.putEntity(
            "nodes",
            {
              ...latestNode,
              prompt: trimmed,
            },
            { skipOutbox: true, now: Date.now() },
          );

          if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
            return;
          }

          // P0-4: Register active requestId BEFORE awaiting startBranchStream so stale events are dropped cleanly
          const requestId = generateStorageId("stream_req");
          supersededStreamNodeIdsRef.current.delete(nodeId);
          activeRequestIdByNodeIdRef.current.set(nodeId, requestId);

          try {
            const handle = await coordinator.startBranchStream({
              nodeId,
              profileId: activeProfile.id,
              requestId,
              model: resolvedModel,
              prompt: trimmed,
              enableStructuredSummary: false,
            });
            if (streamGenerationByNodeIdRef.current.get(nodeId) === gen) {
              activeRequestIdByNodeIdRef.current.set(nodeId, handle.requestId);
            }
          } catch (err) {
            if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
              return;
            }
            activeRequestIdByNodeIdRef.current.delete(nodeId);
            const message = err instanceof Error ? err.message : "启动表格生成失败";
            setTableAiErrorByNodeId((prev) => ({ ...prev, [nodeId]: message }));
            markTableNodeStreaming(nodeId, false);
          }
        });
        return;
      }

      // Zero-config Demo fallback: stream realistic GFM pipe-table via MockStreamEngine!
      supersededStreamNodeIdsRef.current.delete(nodeId);
      const mockTableMd = buildMockTableMarkdown(trimmed);
      void persistNodeToStorage(withPromptNode, { skipOutbox: true });
      streamEngineRef.current.start(nodeId, mockTableMd, "table");
    },
    [
      clearConvertUndoForNode,
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      markTableNodeStreaming,
      persistNodeToStorage,
      storage,
    ],
  );

  const handleAbortStream = useCallback(
    (nodeId: string) => {
      const nextGen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, nextGen);
      const wasSuperseded = supersededStreamNodeIdsRef.current.delete(nodeId);
      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      if (coordinator && coordinator.getNodeStatus(nodeId) !== null) {
        coordinator.abort(nodeId);
        if (!wasSuperseded) {
          return;
        }
      }
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      streamEngineRef.current.abort(nodeId);
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && isNoteLikeKind(n.kind));
      if (!bundle || !existing || !isNoteLikeKind(existing.kind) || !existing.aiMeta) return;
      const updatedAt = Date.now();
      const abortClock = formatCurrentClock();
      const abortedNode: CanvasNode = {
        ...existing,
        updatedAt,
        aiMeta: {
          ...existing.aiMeta,
          status: "aborted",
          timestampLabel: abortClock,
        },
      };
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((node) => (node.id === nodeId ? abortedNode : node)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((node) =>
              node.id === nodeId && isNoteLikeKind(node.kind) && node.aiMeta
                ? {
                    ...node,
                    updatedAt,
                    aiMeta: {
                      ...node.aiMeta,
                      status: "aborted",
                      timestampLabel: abortClock,
                    },
                  }
                : node,
            ),
          },
        };
      });
      if (wasSuperseded && coordinator) {
        const thinking = thinkingByNodeIdRef.current[nodeId];
        void enqueuePersist(async () => {
          await coordinator.abortAndWait(nodeId, { skipOutbox: true });
          if (streamGenerationByNodeIdRef.current.get(nodeId) !== nextGen) {
            return;
          }
          const latest = await storage.getEntity("nodes", nodeId);
          if (latest && latest.deleted_at !== null) {
            return;
          }
          await storage.putEntity(
            "nodes",
            canvasNodeToSyncInput(
              abortedNode,
              thinking && thinking.length > 0 ? { thinking } : undefined,
            ),
          );
          await notifyLocalMutationRef.current();
        });
        return;
      }
      void persistNodeToStorage(abortedNode);
    },
    [cloudRuntime.streamCoordinatorRef, enqueuePersist, persistNodeToStorage, storage],
  );

  const handleUpdateAiKeyPoints = useCallback(
    (nodeId: string, keyPoints: string[]) => {
      if (clearingLocalDataRef.current) return;
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const target = bundle?.nodes.find((n) => n.id === nodeId);
      if (!bundle || !target || !isNoteLikeKind(target.kind)) return;

      const sanitizedPoints = keyPoints
        .map((line) => line.replace(/^[-*+•]\s*/, "").trim())
        .filter((line) => line.length > 0)
        .slice(0, Math.min(6, AI_META_BOUNDS.maxKeyPoints))
        .map((line) => sliceUtf16Safe(line, AI_META_BOUNDS.maxKeyPointChars));

      // P2-2: No-op guard — identical keyPoints never trigger dirty Outbox writes or promote blank transient cards!
      const existingPoints = target.aiMeta?.keyPoints ?? [];
      const pointsIdentical =
        existingPoints.length === sanitizedPoints.length &&
        existingPoints.every((point, idx) => point === sanitizedPoints[idx]);
      if (
        pointsIdentical &&
        !(
          sanitizedPoints.length === 0 &&
          target.aiMeta &&
          !hasAiAnswer(target) &&
          target.kind === "note"
        )
      ) {
        return;
      }

      if (transientNewNodeIdRef.current === nodeId) {
        transientNewNodeIdRef.current = null;
      }

      const updatedAt = Date.now();
      let updatedNode: CanvasNode;
      if (target.aiMeta) {
        if (sanitizedPoints.length === 0 && !hasAiAnswer(target) && target.kind === "note") {
          const { aiMeta: _dropped, ...rest } = target;
          updatedNode = { ...rest, updatedAt };
        } else {
          updatedNode = {
            ...target,
            updatedAt,
            aiMeta: {
              ...target.aiMeta,
              ...(sanitizedPoints.length > 0
                ? {
                    keyPoints: sanitizedPoints,
                    keyPointsSource: "manual" as const,
                  }
                : {
                    keyPoints: undefined,
                    keyPointsSource: undefined,
                  }),
            },
          };
        }
      } else if (sanitizedPoints.length > 0) {
        // Plain handwritten note gaining manual keyPoints: lightweight draft aiMeta keeps hasAiAnswer(node) === false!
        updatedNode = {
          ...target,
          updatedAt,
          aiMeta: {
            providerId: "",
            model: "",
            status: "draft",
            timestampLabel: "",
            keyPoints: sanitizedPoints,
            keyPointsSource: "manual",
          },
        };
      } else {
        return;
      }

      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      void persistNodeToStorage(updatedNode);
    },
    [persistNodeToStorage],
  );

  const handleExtractKeyPoints = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const target = bundle?.nodes.find((n) => n.id === nodeId);
      if (!bundle || !target || !isNoteLikeKind(target.kind)) return;
      if (isNodeActivelyStreaming(target)) return;

      const sourceText =
        hasAiAnswer(target) && target.content.trim().length > 0
          ? target.content
          : composeMarkdownDoc(target.title, target.content);
      const extracted = extractFallbackKeyPoints(sourceText, 3);
      if (extracted.length === 0) return;

      if (transientNewNodeIdRef.current === nodeId) {
        transientNewNodeIdRef.current = null;
      }

      const { width, height } = viewportSizeRef.current;
      const nodeH = cardHeightsRef.current.get(nodeId) ?? target.height ?? 160;
      const centerScreen = worldToScreen(
        wsCamRef.current,
        target.x + target.width / 2,
        target.y + nodeH / 2,
      );
      const nowMs = Date.now();
      const prevAiMetaSnap = sanitizeAiMetaForSnapshot(target.aiMeta, nowMs);
      scheduleUndoAction({
        type: "ai_enrich",
        workspaceId: wsId,
        nodeId,
        prevTitle: target.title,
        prevContent: target.content,
        ...(target.prompt !== undefined ? { prevPrompt: target.prompt } : {}),
        ...(prevAiMetaSnap !== undefined ? { prevAiMeta: prevAiMetaSnap } : {}),
        ...(thinkingByNodeIdRef.current[nodeId]
          ? { prevThinking: thinkingByNodeIdRef.current[nodeId] }
          : {}),
        x: clamp(centerScreen.x, 48, Math.max(48, width - 48)),
        y: clamp(centerScreen.y, 48, Math.max(48, height - 48)),
        expiresAt: nowMs + EDGE_CONNECT_METRICS.undoDurationMs,
      });

      const updatedNode: CanvasNode = target.aiMeta
        ? {
            ...target,
            updatedAt: nowMs,
            aiMeta: {
              ...target.aiMeta,
              keyPoints: extracted,
              keyPointsSource: "fallback",
            },
          }
        : {
            ...target,
            updatedAt: nowMs,
            aiMeta: {
              providerId: "",
              model: "",
              status: "draft",
              timestampLabel: "",
              keyPoints: extracted,
              keyPointsSource: "fallback",
            },
          };

      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      void persistNodeToStorage(updatedNode);
    },
    [isNodeActivelyStreaming, persistNodeToStorage, scheduleUndoAction],
  );

  /**
   * Owner Final Decision (v0.4-M2): In-place Ask AI / Re-answer (`问 AI ⌘J` / `重新回答 ⌘J`).
   * - Synchronously flushes & exits inline/panel edit before streaming.
   * - Preserves user's handwritten content in `node.prompt` & line 1 in `node.title`.
   * - Snapshots previous state into session `⌘Z` undo stack (`ai_enrich`) AND previous-version store (`上一版`).
   * - Uses M1 `coordinator.startBranchStream` (branch DAG + 1-hop `cross_link` `<related>` context),
   *   falling back to built-in Demo answer (`model: "Demo"`) with a one-time setup hint when unconfigured.
   */
  const handleAskAiInPlace = useCallback(
    (nodeId: string, overrideDoc?: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;

      // P1-1: Immediate streaming re-entrancy guard before flushing or exiting edit state
      const initialTarget = workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === nodeId);
      if (!initialTarget || !isNoteLikeKind(initialTarget.kind)) return;
      if (isNodeActivelyStreaming(initialTarget)) return;

      // Flush & exit active canvas or panel edit synchronously so latest user text is captured
      // without polluting local_outbox before streaming completes!
      flushingForAskAiRef.current = true;
      try {
        if (canvasEditingNodeIdRef.current === nodeId) {
          flushActiveNodeEditor(nodeId);
          canvasEditingNodeIdRef.current = null;
          setCanvasEditingNodeId(null);
          focusedCardIdsRef.current.delete(nodeId);
          syncFrozenCards(performance.now());
        }
        if (
          rightPanelRef.current.open &&
          rightPanelRef.current.mode === "card" &&
          rightPanelRef.current.nodeId === nodeId &&
          rightPanelRef.current.detailEditing !== "none"
        ) {
          // P0-1: ALWAYS flush panel editor unconditionally BEFORE exiting detailEditing so unmount never writes stale text!
          unifiedPanelHandleRef.current?.flush();
          panelInputFocusedRef.current = false;
          setPanelInputFocused(false);
          const nextPanel: RightPanelState = { ...rightPanelRef.current, detailEditing: "none" };
          rightPanelRef.current = nextPanel;
          setRightPanel(nextPanel);
        }
      } finally {
        flushingForAskAiRef.current = false;
      }

      const bundle = workspaceContentRef.current[wsId];
      const target = bundle?.nodes.find((n) => n.id === nodeId);
      if (!bundle || !target || !isNoteLikeKind(target.kind)) return;
      if (isNodeActivelyStreaming(target)) return;

      const hadExistingAiAnswer = hasAiAnswer(target);
      const rawUserText =
        overrideDoc !== undefined
          ? overrideDoc.trim()
          : hadExistingAiAnswer
            ? target.prompt?.trim() || target.title.trim()
            : composeMarkdownDoc(target.title, target.content).trim();

      if (rawUserText.length === 0) {
        setEmptyHintSeqByNodeId((prev) => ({ ...prev, [nodeId]: (prev[nodeId] ?? 0) + 1 }));
        return;
      }

      if (transientNewNodeIdRef.current === nodeId) {
        transientNewNodeIdRef.current = null;
      }

      clearConvertUndoForNode(nodeId);

      // Snapshot previous state BEFORE streaming for BOTH ⌘Z undo AND Style tab "上一版"!
      const nowMs = Date.now();
      const prevThinking = thinkingByNodeIdRef.current[nodeId];
      const prevAiMetaClone = sanitizeAiMetaForSnapshot(target.aiMeta, nowMs);

      if (hadExistingAiAnswer) {
        const snapshot: PreviousAiVersionSnapshot = {
          title: target.title,
          content: target.content,
          ...(target.prompt !== undefined ? { prompt: target.prompt } : {}),
          ...(prevAiMetaClone !== undefined ? { aiMeta: prevAiMetaClone } : {}),
          ...(prevThinking ? { thinking: prevThinking } : {}),
        };
        previousAiVersionByNodeIdRef.current = {
          ...previousAiVersionByNodeIdRef.current,
          [nodeId]: snapshot,
        };
        setPreviousAiVersionByNodeId((prev) => ({ ...prev, [nodeId]: snapshot }));
      }

      const { width, height } = viewportSizeRef.current;
      const nodeH = cardHeightsRef.current.get(nodeId) ?? target.height ?? 160;
      const centerScreen = worldToScreen(
        wsCamRef.current,
        target.x + target.width / 2,
        target.y + nodeH / 2,
      );
      scheduleUndoAction({
        type: "ai_enrich",
        workspaceId: wsId,
        nodeId,
        prevTitle: target.title,
        prevContent: target.content,
        ...(target.prompt !== undefined ? { prevPrompt: target.prompt } : {}),
        ...(prevAiMetaClone !== undefined ? { prevAiMeta: prevAiMetaClone } : {}),
        ...(prevThinking ? { prevThinking } : {}),
        x: clamp(centerScreen.x, 48, Math.max(48, width - 48)),
        y: clamp(centerScreen.y, 48, Math.max(48, height - 48)),
        expiresAt: nowMs + EDGE_CONNECT_METRICS.undoDurationMs,
      });

      const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, gen);
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      streamEngineRef.current.abort(nodeId);
      clearThinkingForNode(nodeId);
      localMutationSeqRef.current += 1;

      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      if (coordinator) {
        supersededStreamNodeIdsRef.current.add(nodeId);
        activeRequestIdByNodeIdRef.current.delete(nodeId);
        coordinator.abort(nodeId, { skipOutbox: true });
      }

      const firstLineTitle =
        parseMarkdownDoc(rawUserText).title.trim() || target.title || rawUserText;
      const preserveManual = target.aiMeta?.keyPointsSource === "manual";
      const existingProfile =
        target.aiMeta?.providerId && target.aiMeta.providerId !== "mock-local"
          ? cloudRuntime.providerProfiles.find((p) => p.id === target.aiMeta?.providerId)
          : undefined;
      const resolvedProfile = existingProfile ?? activeProfileRef.current;

      selectedNodeIdRef.current = nodeId;
      setSelectedNodeId(nodeId);

      if (resolvedProfile && coordinator) {
        const resolvedModel = existingProfile
          ? target.aiMeta?.model || existingProfile.defaultModel || existingProfile.name
          : resolvedProfile.defaultModel || resolvedProfile.name;

        const queuedNode: CanvasNode = {
          ...target,
          prompt: rawUserText,
          title: firstLineTitle,
          content: "",
          summary: deriveSummary(rawUserText),
          updatedAt: nowMs,
          aiMeta: {
            ...(target.aiMeta ?? {}),
            providerId: resolvedProfile.id,
            model: resolvedModel,
            status: "queued" as const,
            timestampLabel: "排队中",
            error: undefined,
            editedByUser: undefined,
            ...(preserveManual ? {} : { keyPoints: undefined, keyPointsSource: undefined }),
            usage: undefined,
          },
        };

        const { nextNodes, modifiedChildren } = remapChildSourceSelections(
          bundle.nodes,
          nodeId,
          queuedNode,
          [],
          nowMs,
        );

        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: {
            ...bundle,
            nodes: nextNodes,
          },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return {
            ...prev,
            [wsId]: {
              ...cur,
              nodes: remapChildSourceSelections(cur.nodes, nodeId, queuedNode, [], nowMs).nextNodes,
            },
          };
        });

        void enqueuePersist(async () => {
          await coordinator.abortAndWait(nodeId, { skipOutbox: true });
          if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
            return;
          }
          const latestStored = await storage.getEntity("nodes", nodeId);
          if (latestStored && latestStored.deleted_at !== null) {
            supersededStreamNodeIdsRef.current.delete(nodeId);
            return;
          }
          const baseRecord = latestStored ?? canvasNodeToSyncInput(queuedNode);
          const latestMeta = parseStoredAiNodeMeta(baseRecord.ai_meta_json);
          const keepManual =
            latestMeta.keyPointsSource === "manual" && Array.isArray(latestMeta.keyPoints);
          const queuedMeta: StoredAiNodeMeta = {
            providerId: resolvedProfile.id,
            model: resolvedModel,
            status: "queued",
            timestampLabel: "排队中",
            ...(keepManual && latestMeta.keyPoints
              ? { keyPoints: [...latestMeta.keyPoints], keyPointsSource: "manual" as const }
              : {}),
          };
          await storage.putEntity(
            "nodes",
            {
              ...baseRecord,
              prompt: rawUserText,
              title: firstLineTitle,
              content: "",
              summary: deriveSummary(rawUserText),
              ai_meta_json: JSON.stringify(queuedMeta),
            },
            { skipOutbox: true, now: Date.now() },
          );
          for (const child of modifiedChildren) {
            await storage.putEntity("nodes", canvasNodeToSyncInput(child), { skipOutbox: true });
          }
          if (modifiedChildren.length > 0) {
            const existingIds = pendingInvalidatedAnchorChildrenRef.current.get(nodeId) ?? [];
            const mergedIds = Array.from(
              new Set([...existingIds, ...modifiedChildren.map((c) => c.id)]),
            );
            pendingInvalidatedAnchorChildrenRef.current.set(nodeId, mergedIds);
          }
          if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
            return;
          }
          supersededStreamNodeIdsRef.current.delete(nodeId);
          activeRequestIdByNodeIdRef.current.delete(nodeId);

          try {
            const handle = await coordinator.startBranchStream({
              nodeId,
              profileId: resolvedProfile.id,
              model: resolvedModel,
              prompt: rawUserText,
            });
            if (streamGenerationByNodeIdRef.current.get(nodeId) === gen) {
              activeRequestIdByNodeIdRef.current.set(nodeId, handle.requestId);
            }
          } catch (err) {
            if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
              return;
            }
            const message = err instanceof Error ? err.message : "请求 AI 失败";
            const currentStored = await storage.getEntity("nodes", nodeId);
            if (currentStored && currentStored.deleted_at === null) {
              const currentMeta = parseStoredAiNodeMeta(currentStored.ai_meta_json);
              const errorMeta: StoredAiNodeMeta = {
                ...currentMeta,
                providerId: resolvedProfile.id,
                model: resolvedModel,
                status: "error",
                timestampLabel: "出错",
                error: message,
                errorCode: "PROVIDER_ERROR",
                retryable: true,
              };
              await storage.putEntity(
                "nodes",
                { ...currentStored, ai_meta_json: JSON.stringify(errorMeta) },
                { skipOutbox: true, now: Date.now() },
              );
            }
            activeRequestIdByNodeIdRef.current.delete(nodeId);
            handleStreamCoordinatorEvent({
              type: "terminal",
              streamMode: target.kind === "note" ? "note" : "ai_branch",
              result: {
                requestId: "ask-ai-error",
                nodeId,
                streamMode: target.kind === "note" ? "note" : "ai_branch",
                status: "error",
                content: "",
                thinking: "",
                errorMessage: message,
                retryable: true,
              },
            });
          }
        });
        return;
      }

      // Demo mode fallback (when no real model profile is configured): model = "Demo", one-time setup hint!
      if (!demoHintShownRef.current) {
        demoHintShownRef.current = true;
        setDemoHintVisible(true);
        if (demoHintTimerRef.current !== null) clearTimeout(demoHintTimerRef.current);
        demoHintTimerRef.current = setTimeout(() => {
          demoHintTimerRef.current = null;
          setDemoHintVisible(false);
        }, 5000);
      }

      supersededStreamNodeIdsRef.current.delete(nodeId);
      const answer = buildMockAiAnswer(rawUserText, target.sourceSelection?.quote);
      const streamingNode: CanvasNode = {
        ...target,
        prompt: rawUserText,
        title: firstLineTitle,
        content: "",
        summary: deriveSummary(rawUserText),
        updatedAt: nowMs,
        aiMeta: {
          ...(target.aiMeta ?? {}),
          providerId: "mock-local",
          model: "Demo",
          status: "streaming",
          timestampLabel: "生成中",
          error: undefined,
          editedByUser: undefined,
          ...(preserveManual ? {} : { keyPoints: undefined, keyPointsSource: undefined }),
          usage: undefined,
        },
      };

      const { nextNodes: demoNextNodes, modifiedChildren: demoModifiedChildren } =
        remapChildSourceSelections(bundle.nodes, nodeId, streamingNode, [], nowMs);

      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: demoNextNodes,
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: remapChildSourceSelections(cur.nodes, nodeId, streamingNode, [], nowMs)
              .nextNodes,
          },
        };
      });

      void persistNodeToStorage(streamingNode, { skipOutbox: true });
      for (const child of demoModifiedChildren) {
        void persistNodeToStorage(child, { skipOutbox: true });
      }
      if (demoModifiedChildren.length > 0) {
        const existingIds = pendingInvalidatedAnchorChildrenRef.current.get(nodeId) ?? [];
        const mergedIds = Array.from(
          new Set([...existingIds, ...demoModifiedChildren.map((c) => c.id)]),
        );
        pendingInvalidatedAnchorChildrenRef.current.set(nodeId, mergedIds);
      }
      streamEngineRef.current.start(nodeId, answer);
    },
    [
      clearConvertUndoForNode,
      clearThinkingForNode,
      cloudRuntime.providerProfiles,
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      flushActiveNodeEditor,
      handleStreamCoordinatorEvent,
      isNodeActivelyStreaming,
      persistNodeToStorage,
      scheduleUndoAction,
      storage,
      syncFrozenCards,
    ],
  );
  askAiInPlaceRef.current = handleAskAiInPlace;

  const handleForkWithModel = useCallback(
    (sourceNodeId: string, overrideProfileId?: string, overrideModel?: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const sourceNode = bundle?.nodes.find((n) => n.id === sourceNodeId);
      if (!sourceNode || !isNoteLikeKind(sourceNode.kind)) return;
      const promptText =
        sourceNode.prompt?.trim() ||
        composeMarkdownDoc(sourceNode.title, sourceNode.content).trim();
      if (!promptText) return;

      // Pick alternate configured model if available when none explicitly passed
      let targetProfileId = overrideProfileId;
      let targetModel = overrideModel;
      if (!targetProfileId && cloudRuntime.availableModels.length > 1) {
        const alternate = cloudRuntime.availableModels.find(
          (m) =>
            m.profileId !== sourceNode.aiMeta?.providerId || m.model !== sourceNode.aiMeta?.model,
        );
        if (alternate) {
          targetProfileId = alternate.profileId;
          targetModel = alternate.model;
        }
      }

      spawnAiBranches(sourceNode.parentId, [promptText], undefined, sourceNode.id, {
        overrideProfileId: targetProfileId,
        overrideModel: targetModel,
        selectAndOpenPanel: true,
      });
    },
    [cloudRuntime.availableModels, spawnAiBranches],
  );

  const handleRestorePreviousAiVersion = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const prevSnapshot = previousAiVersionByNodeIdRef.current[nodeId];
      if (!prevSnapshot) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId);
      if (!bundle || !existing || !isNoteLikeKind(existing.kind)) return;

      const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, gen);
      activeRequestIdByNodeIdRef.current.delete(nodeId);
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      streamEngineRef.current.abort(nodeId);
      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      if (coordinator && coordinator.getNodeStatus(nodeId) !== null) {
        supersededStreamNodeIdsRef.current.add(nodeId);
        coordinator.abort(nodeId, { skipOutbox: true });
      }

      const nowMs = Date.now();
      const { width, height } = viewportSizeRef.current;
      const nodeH = cardHeightsRef.current.get(nodeId) ?? existing.height ?? 160;
      const centerScreen = worldToScreen(
        wsCamRef.current,
        existing.x + existing.width / 2,
        existing.y + nodeH / 2,
      );
      const existingMetaSnap = sanitizeAiMetaForSnapshot(existing.aiMeta, nowMs);
      scheduleUndoAction({
        type: "ai_enrich",
        workspaceId: wsId,
        nodeId,
        prevTitle: existing.title,
        prevContent: existing.content,
        ...(existing.prompt !== undefined ? { prevPrompt: existing.prompt } : {}),
        ...(existingMetaSnap !== undefined ? { prevAiMeta: existingMetaSnap } : {}),
        ...(thinkingByNodeIdRef.current[nodeId]
          ? { prevThinking: thinkingByNodeIdRef.current[nodeId] }
          : {}),
        x: clamp(centerScreen.x, 48, Math.max(48, width - 48)),
        y: clamp(centerScreen.y, 48, Math.max(48, height - 48)),
        expiresAt: nowMs + EDGE_CONNECT_METRICS.undoDurationMs,
      });

      const restoredMetaSnap = sanitizeAiMetaForSnapshot(prevSnapshot.aiMeta, nowMs);
      const restoredNode: CanvasNode = {
        ...existing,
        title: prevSnapshot.title,
        content: prevSnapshot.content,
        ...(prevSnapshot.prompt !== undefined ? { prompt: prevSnapshot.prompt } : {}),
        ...(restoredMetaSnap !== undefined ? { aiMeta: restoredMetaSnap } : {}),
        summary: deriveSummary(prevSnapshot.content || prevSnapshot.title),
        updatedAt: nowMs,
      } as CanvasNode;

      // Clear consumed previous version snapshot
      clearPreviousAiVersion(nodeId);

      if (prevSnapshot.thinking) {
        thinkingByNodeIdRef.current = {
          ...thinkingByNodeIdRef.current,
          [nodeId]: prevSnapshot.thinking,
        };
        setThinkingByNodeId((prev) => ({ ...prev, [nodeId]: prevSnapshot.thinking ?? "" }));
      } else {
        clearThinkingForNode(nodeId);
      }

      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? restoredNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? restoredNode : n)),
          },
        };
      });

      void enqueuePersist(async () => {
        if (coordinator) {
          await coordinator.abortAndWait(nodeId, { skipOutbox: true });
        }
        if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) return;
        supersededStreamNodeIdsRef.current.delete(nodeId);
        await storage.putEntity(
          "nodes",
          canvasNodeToSyncInput(
            restoredNode,
            prevSnapshot.thinking ? { thinking: prevSnapshot.thinking } : undefined,
          ),
        );
        await notifyLocalMutationRef.current();
      });
    },
    [
      clearPreviousAiVersion,
      clearThinkingForNode,
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      scheduleUndoAction,
      storage,
    ],
  );

  const handleDeleteAiAnswer = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId);
      if (!bundle || !existing || !isNoteLikeKind(existing.kind) || !hasAiAnswer(existing)) return;

      const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, gen);
      activeRequestIdByNodeIdRef.current.delete(nodeId);
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      streamEngineRef.current.abort(nodeId);
      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      if (coordinator && coordinator.getNodeStatus(nodeId) !== null) {
        supersededStreamNodeIdsRef.current.add(nodeId);
        coordinator.abort(nodeId, { skipOutbox: true });
      }

      const nowMs = Date.now();
      const { width, height } = viewportSizeRef.current;
      const nodeH = cardHeightsRef.current.get(nodeId) ?? existing.height ?? 160;
      const centerScreen = worldToScreen(
        wsCamRef.current,
        existing.x + existing.width / 2,
        existing.y + nodeH / 2,
      );
      const existingMetaSnap = sanitizeAiMetaForSnapshot(existing.aiMeta, nowMs);
      scheduleUndoAction({
        type: "ai_enrich",
        workspaceId: wsId,
        nodeId,
        prevTitle: existing.title,
        prevContent: existing.content,
        ...(existing.prompt !== undefined ? { prevPrompt: existing.prompt } : {}),
        ...(existingMetaSnap !== undefined ? { prevAiMeta: existingMetaSnap } : {}),
        ...(thinkingByNodeIdRef.current[nodeId]
          ? { prevThinking: thinkingByNodeIdRef.current[nodeId] }
          : {}),
        x: clamp(centerScreen.x, 48, Math.max(48, width - 48)),
        y: clamp(centerScreen.y, 48, Math.max(48, height - 48)),
        expiresAt: nowMs + EDGE_CONNECT_METRICS.undoDurationMs,
      });

      clearPreviousAiVersion(nodeId);
      clearThinkingForNode(nodeId);
      const userDoc = existing.prompt?.trim() || existing.title.trim();
      const parsed = parseMarkdownDoc(userDoc);
      const plainNote: NoteNode = {
        ...existing,
        kind: "note",
        title: parsed.title || existing.title,
        content: parsed.body,
        summary: deriveSummary(parsed.body || parsed.title || existing.title),
        updatedAt: nowMs,
      };
      delete plainNote.aiMeta;
      delete plainNote.prompt;

      const { nextNodes, modifiedChildren } = remapChildSourceSelections(
        bundle.nodes,
        nodeId,
        plainNote,
        [],
        nowMs,
      );

      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: nextNodes,
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: remapChildSourceSelections(cur.nodes, nodeId, plainNote, [], nowMs).nextNodes,
          },
        };
      });

      void enqueuePersist(async () => {
        if (coordinator) {
          await coordinator.abortAndWait(nodeId, { skipOutbox: true });
        }
        if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) return;
        supersededStreamNodeIdsRef.current.delete(nodeId);
        await storage.putEntity("nodes", canvasNodeToSyncInput(plainNote));
        for (const child of modifiedChildren) {
          await storage.putEntity("nodes", canvasNodeToSyncInput(child));
        }
        await notifyLocalMutationRef.current();
      });
    },
    [
      clearPreviousAiVersion,
      clearThinkingForNode,
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      scheduleUndoAction,
      storage,
    ],
  );

  const handleRetryStream = useCallback(
    (nodeId: string, overrideProfileId?: string, overrideModel?: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const target = bundle?.nodes.find((n) => n.id === nodeId);
      if (!bundle || !target || !isNoteLikeKind(target.kind)) return;
      if (transientNewNodeIdRef.current === nodeId) {
        transientNewNodeIdRef.current = null;
      }
      const promptText =
        target.prompt?.trim() || composeMarkdownDoc(target.title, target.content).trim();
      if (promptText.length === 0) return;

      // P1-4: Starting a retry stream clears any pending convert undo targeting this node.
      clearConvertUndoForNode(nodeId);

      // Immediately clear stale thinking & advance generation so no superseded events can leak.
      const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, gen);
      clearThinkingForNode(nodeId);
      localMutationSeqRef.current += 1;
      streamEngineRef.current.abort(nodeId);

      const baseAiMeta: AiNodeMeta = target.aiMeta ?? {
        providerId: "mock-local",
        model: "Demo",
        status: "error",
        timestampLabel: "出错",
      };
      const preserveManual = baseAiMeta.keyPointsSource === "manual";
      const existingProfile =
        baseAiMeta.providerId && baseAiMeta.providerId !== "mock-local"
          ? cloudRuntime.providerProfiles.find((p) => p.id === baseAiMeta.providerId)
          : undefined;
      const resolvedProfileId =
        overrideProfileId ?? existingProfile?.id ?? activeProfileRef.current?.id;
      const coordinator = cloudRuntime.streamCoordinatorRef.current;

      if (resolvedProfileId && coordinator) {
        supersededStreamNodeIdsRef.current.add(nodeId);
        activeRequestIdByNodeIdRef.current.delete(nodeId);
        coordinator.abort(nodeId, { skipOutbox: true });

        const resolvedModel =
          overrideModel ??
          (overrideProfileId
            ? cloudRuntime.providerProfiles.find((p) => p.id === overrideProfileId)?.defaultModel
            : existingProfile
              ? baseAiMeta.model || existingProfile.defaultModel
              : activeProfileRef.current?.defaultModel) ??
          baseAiMeta.model;

        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return {
            ...prev,
            [wsId]: {
              ...cur,
              nodes: cur.nodes.map((n) =>
                n.id === nodeId && isNoteLikeKind(n.kind)
                  ? {
                      ...n,
                      content: "",
                      aiMeta: {
                        ...(n.aiMeta ?? baseAiMeta),
                        providerId: resolvedProfileId,
                        model: resolvedModel,
                        status: "queued",
                        timestampLabel: "排队中",
                        error: undefined,
                        ...(preserveManual
                          ? {}
                          : { keyPoints: undefined, keyPointsSource: undefined }),
                        usage: undefined,
                      },
                    }
                  : n,
              ),
            },
          };
        });

        void enqueuePersist(async () => {
          await coordinator.abortAndWait(nodeId, { skipOutbox: true });
          if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
            return;
          }
          const existing = await storage.getEntity("nodes", nodeId);
          if (!existing) {
            await storage.putEntity("nodes", canvasNodeToSyncInput(target), { skipOutbox: true });
          } else if (existing.deleted_at !== null) {
            supersededStreamNodeIdsRef.current.delete(nodeId);
            return;
          }
          supersededStreamNodeIdsRef.current.delete(nodeId);
          activeRequestIdByNodeIdRef.current.delete(nodeId);

          try {
            const handle = await coordinator.retry(nodeId, {
              profileId: resolvedProfileId,
              ...(overrideModel ? { model: overrideModel } : {}),
            });
            if (streamGenerationByNodeIdRef.current.get(nodeId) === gen) {
              activeRequestIdByNodeIdRef.current.set(nodeId, handle.requestId);
            }
          } catch (err) {
            if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
              return;
            }
            const message = err instanceof Error ? err.message : "重试失败";
            const rollbackNow = Date.now();
            const currentStored = await storage.getEntity("nodes", nodeId);
            if (currentStored && currentStored.deleted_at === null) {
              const currentMeta = parseStoredAiNodeMeta(currentStored.ai_meta_json);
              const errorMeta: StoredAiNodeMeta = {
                ...currentMeta,
                providerId: resolvedProfileId,
                model: resolvedModel,
                status: "error",
                timestampLabel: "出错",
                error: message,
                errorCode: "PROVIDER_ERROR",
                retryable: true,
              };
              await storage.putEntity(
                "nodes",
                {
                  ...currentStored,
                  ai_meta_json: JSON.stringify(errorMeta),
                },
                { skipOutbox: true, now: rollbackNow },
              );
            }
            activeRequestIdByNodeIdRef.current.delete(nodeId);
            handleStreamCoordinatorEvent({
              type: "terminal",
              streamMode: target.kind === "note" ? "note" : "ai_branch",
              result: {
                requestId: "retry-error",
                nodeId,
                streamMode: target.kind === "note" ? "note" : "ai_branch",
                status: "error",
                content: target.content,
                thinking: "",
                errorMessage: message,
                retryable: true,
              },
            });
          }
        });
        return;
      }

      // Demo fallback retry
      supersededStreamNodeIdsRef.current.delete(nodeId);
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      const answer = buildMockAiAnswer(promptText, target.sourceSelection?.quote);
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) =>
              n.id === nodeId && isNoteLikeKind(n.kind)
                ? {
                    ...n,
                    content: "",
                    aiMeta: {
                      ...(n.aiMeta ?? baseAiMeta),
                      providerId: "mock-local",
                      model: baseAiMeta.model || "Demo",
                      status: "streaming",
                      timestampLabel: "生成中",
                      error: undefined,
                      ...(preserveManual
                        ? {}
                        : { keyPoints: undefined, keyPointsSource: undefined }),
                      usage: undefined,
                    },
                  }
                : n,
            ),
          },
        };
      });
      streamEngineRef.current.start(nodeId, answer);
    },
    [
      clearConvertUndoForNode,
      clearThinkingForNode,
      cloudRuntime.providerProfiles,
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      handleStreamCoordinatorEvent,
      storage,
    ],
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      pointerStateRef.current.overQuickDelete = false;
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) return;
      const targetNode = bundle.nodes.find((n) => n.id === nodeId);
      if (!targetNode) return;
      cameraFlyRef.current = null;

      const savedThinking = thinkingByNodeIdRef.current[nodeId];
      const nextGen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, nextGen);
      supersededStreamNodeIdsRef.current.delete(nodeId);
      activeRequestIdByNodeIdRef.current.delete(nodeId);
      cloudRuntime.streamCoordinatorRef.current?.abort(nodeId);
      streamEngineRef.current.abort(nodeId);
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      pendingDeferredBranchEdgesRef.current.delete(nodeId);
      clearPreviousAiVersion(nodeId);
      clearThinkingForNode(nodeId);
      openCardMenuIdsRef.current.delete(nodeId);
      hoveredCardIdsRef.current.delete(nodeId);
      focusedCardIdsRef.current.delete(nodeId);
      handleHoverGroup(null);

      // P0-2: Synchronously clear canvasEditingNodeId, transientNewNodeId, streamingTableNodeIds, and table errors
      if (canvasEditingNodeIdRef.current === nodeId) {
        canvasEditingNodeIdRef.current = null;
        setCanvasEditingNodeId(null);
      }
      if (expandedNodeIdRef.current === nodeId) {
        collapseExpandedNode();
      }
      collapsedCardSizesRef.current.delete(nodeId);
      const isUnpersistedTransient = transientNewNodeIdRef.current === nodeId;
      if (isUnpersistedTransient) {
        transientNewNodeIdRef.current = null;
      }
      markTableNodeStreaming(nodeId, false);
      setTableAiErrorByNodeId((prev) => {
        if (!(nodeId in prev)) return prev;
        const next = { ...prev };
        delete next[nodeId];
        return next;
      });

      const incidentEdges = bundle.edges.filter(
        (e) => e.deletedAt === null && (e.sourceNodeId === nodeId || e.targetNodeId === nodeId),
      );
      removeCollapsedNodeIdRef.current?.(nodeId);

      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          nodes: bundle.nodes.filter((n) => n.id !== nodeId),
          edges: bundle.edges.filter((e) => e.sourceNodeId !== nodeId && e.targetNodeId !== nodeId),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            nodes: cur.nodes.filter((n) => n.id !== nodeId),
            edges: cur.edges.filter((e) => e.sourceNodeId !== nodeId && e.targetNodeId !== nodeId),
          },
        };
      });
      setWorkspaces((prev) =>
        prev.map((ws) =>
          ws.id === wsId ? { ...ws, cardCount: Math.max(0, ws.cardCount - 1) } : ws,
        ),
      );
      if (selectedNodeIdRef.current === nodeId) {
        selectedNodeIdRef.current = null;
        setSelectedNodeId(null);
      }
      setChatPinnedFocusByWorkspace((prev) =>
        prev[wsId] === nodeId ? { ...prev, [wsId]: null } : prev,
      );
      if (rightPanelRef.current.nodeId === nodeId) {
        if (rightPanelRef.current.open && rightPanelRef.current.mode === "chat") {
          const nextPanel: RightPanelState = { ...rightPanelRef.current, nodeId: null };
          rightPanelRef.current = nextPanel;
          setRightPanel(nextPanel);
        } else {
          rightPanelRef.current = CLOSED_RIGHT_PANEL;
          setRightPanel(CLOSED_RIGHT_PANEL);
          panelInputFocusedRef.current = false;
          setPanelInputFocused(false);
        }
      }
      if (activeSelectionRef.current?.sourceNodeId === nodeId) {
        clearActiveSelection();
      }
      if (
        edgeLinkRef.current?.board === "workspace" &&
        edgeLinkRef.current.sourceCardId === nodeId
      ) {
        cancelActiveEdgeLink();
      }
      if (
        connectingFromRef.current?.board === "workspace" &&
        connectingFromRef.current.id === nodeId
      ) {
        clearTouchConnectMode();
      }
      if (
        longPressActionTargetRef.current?.board === "workspace" &&
        longPressActionTargetRef.current.id === nodeId
      ) {
        clearLongPressActionTarget();
      }
      if (
        touchCardDragRef.current?.board === "workspace" &&
        touchCardDragRef.current.cardId === nodeId
      ) {
        cancelAllTouches();
      }

      // P1-5: Deleting an unpersisted transient card silently removes it in memory ONLY
      // (NO tombstone written, NO undo stack entry, NO D1 outbox push!)
      if (isUnpersistedTransient && incidentEdges.length === 0) {
        return;
      }

      localMutationSeqRef.current += 1;

      const { width, height } = viewportSizeRef.current;
      const nodeH = cardHeightsRef.current.get(nodeId) ?? targetNode.height ?? 160;
      const centerScreen = worldToScreen(
        wsCamRef.current,
        targetNode.x + targetNode.width / 2,
        targetNode.y + nodeH / 2,
      );
      const pillX = clamp(centerScreen.x, 48, Math.max(48, width - 48));
      const pillY = clamp(centerScreen.y, 48, Math.max(48, height - 48));

      const deleteNowMs = Date.now();
      // P1-3: Snapshot active streaming/queued AI cards as `aborted` with a formatted HH:MM clock
      // so ⌘Z undo never resurrects a stuck zombie streaming card.
      const snapshotNode: CanvasNode =
        isNoteLikeKind(targetNode.kind) && targetNode.aiMeta
          ? ({
              ...targetNode,
              aiMeta: sanitizeAiMetaForSnapshot(targetNode.aiMeta, deleteNowMs),
            } as CanvasNode)
          : targetNode;

      scheduleUndoAction({
        type: "card",
        workspaceId: wsId,
        node: snapshotNode,
        ...(savedThinking && savedThinking.length > 0 ? { thinking: savedThinking } : {}),
        incidentEdges,
        x: pillX,
        y: pillY,
        expiresAt: deleteNowMs + EDGE_CONNECT_METRICS.undoDurationMs,
      });

      void enqueuePersist(async () => {
        await storage.deleteEntity("nodes", nodeId);
        for (const edge of incidentEdges) {
          await storage.deleteEntity("edges", edge.id);
        }
        await notifyLocalMutationRef.current();
      });
    },
    [
      cancelActiveEdgeLink,
      cancelAllTouches,
      clearActiveSelection,
      clearLongPressActionTarget,
      clearPreviousAiVersion,
      clearThinkingForNode,
      clearTouchConnectMode,
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      handleHoverGroup,
      markTableNodeStreaming,
      scheduleUndoAction,
      storage,
      collapseExpandedNode,
    ],
  );
  handleDeleteNodeRef.current = handleDeleteNode;

  const handleDiscardDraftWorkspace = useCallback(() => {
    discardingDraftWorkspaceRef.current = false;
    cancelAtlasPendingClick();
    pointerStateRef.current.overQuickDelete = false;
    draftWorkspaceRef.current = null;
    setDraftWorkspace(null);
  }, [cancelAtlasPendingClick]);

  const handleDeleteWorkspace = useCallback(
    (wsId: string) => {
      cancelAtlasPendingClick();
      pointerStateRef.current.overQuickDelete = false;
      if (edgeHotRef.current) {
        edgeHotRef.current = null;
        clearEdgeHighlightClasses();
      }
      clearHoveredEdgeOverlay();
      if (edgeLinkRef.current?.board === "atlas" && edgeLinkRef.current.sourceCardId === wsId) {
        cancelActiveEdgeLink();
      }
      if (connectingFromRef.current?.board === "atlas" && connectingFromRef.current.id === wsId) {
        clearTouchConnectMode();
      }
      if (
        longPressActionTargetRef.current?.board === "atlas" &&
        longPressActionTargetRef.current.id === wsId
      ) {
        clearLongPressActionTarget();
      }
      if (touchCardDragRef.current?.board === "atlas" && touchCardDragRef.current.cardId === wsId) {
        cancelAllTouches();
      }

      const targetWs = workspacesRef.current.find((w) => w.id === wsId && w.deletedAt === null);
      if (!targetWs) {
        return;
      }

      const bundle = workspaceContentRef.current[wsId];
      const activeNodes = (bundle?.nodes ?? []).filter((n) => n.deletedAt === null);
      const activeEdges = (bundle?.edges ?? []).filter((e) => e.deletedAt === null);
      const discardBrainstormPromise = brainstormControllerRef.current?.abortAndDiscard(wsId);
      pinnedNodeIdsRef.current.delete(wsId);
      if (activeWorkspaceIdRef.current === wsId) {
        pendingBrainstormGrowthOriginsRef.current.clear();
        pendingBrainstormMovesRef.current.clear();
      } else {
        for (const node of activeNodes) {
          pendingBrainstormGrowthOriginsRef.current.delete(node.id);
          pendingBrainstormMovesRef.current.delete(node.id);
        }
      }
      undoStackRef.current = undoStackRef.current.filter(
        (entry) => !(entry.type === "brainstorm_turn" && entry.workspaceId === wsId),
      );
      redoStackRef.current = redoStackRef.current.filter(
        (entry) => !(entry.type === "subtree_collapse" && entry.workspaceId === wsId),
      );
      const incidentLinks = workspaceLinksRef.current.filter(
        (l) =>
          l.deletedAt === null && (l.sourceWorkspaceId === wsId || l.targetWorkspaceId === wsId),
      );

      const savedThinkingByNodeId: Record<string, string> = {};
      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      for (const node of activeNodes) {
        const savedThinking = thinkingByNodeIdRef.current[node.id];
        if (savedThinking && savedThinking.length > 0) {
          savedThinkingByNodeId[node.id] = savedThinking;
        }
        const nextGen = (streamGenerationByNodeIdRef.current.get(node.id) ?? 0) + 1;
        streamGenerationByNodeIdRef.current.set(node.id, nextGen);
        supersededStreamNodeIdsRef.current.delete(node.id);
        activeRequestIdByNodeIdRef.current.delete(node.id);
        coordinator?.abort(node.id);
        streamEngineRef.current.abort(node.id);
        demoPreviewStreamNodeIdsRef.current.delete(node.id);
        pendingDeferredBranchEdgesRef.current.delete(node.id);
        markTableNodeStreaming(node.id, false);
        clearPreviousAiVersion(node.id);
        clearThinkingForNode(node.id);
        openCardMenuIdsRef.current.delete(node.id);
        hoveredCardIdsRef.current.delete(node.id);
        focusedCardIdsRef.current.delete(node.id);
      }

      if (editingAtlasSummaryIdRef.current === wsId) {
        editingAtlasSummaryIdRef.current = null;
        atlasEditClickCoordsRef.current = null;
        setEditingAtlasSummaryId(null);
        atlasSummaryDraftRef.current = "";
        setAtlasSummaryDraft("");
      }
      if (hoveredAtlasIdRef.current === wsId) {
        hoveredAtlasIdRef.current = null;
      }
      setFocusedAtlasId((prev) => (prev === wsId ? null : prev));
      setPulsingWorkspaceId((prev) => (prev === wsId ? null : prev));
      docCardGlideRef.current.delete(wsId);
      docCardDriftYRef.current.delete(wsId);
      savedCamerasRef.current.delete(wsId);
      savedCameraPinnedRef.current.delete(wsId);
      removeCollapsedBranchesForWorkspace(wsId);
      viewportMemoryRef.current.pruneWorkspaces(
        workspacesRef.current.filter((w) => w.deletedAt === null && w.id !== wsId).map((w) => w.id),
      );
      seededStreamWorkspacesRef.current.delete(wsId);
      savedWorkspacePanelStateRef.current.delete(wsId);
      persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
      chatScrollTopRef.current.delete(wsId);
      activeTurnUserMetaRef.current.delete(wsId);
      activeTurnIdByWsRef.current.delete(wsId);
      activeTurnAssistantMsgIdByWsRef.current.delete(wsId);
      pendingNewChatCutoffByWsRef.current.delete(wsId);
      retryingFailedMessageIdByWsRef.current.delete(wsId);
      brainstormControllerRef.current?.cancelExploreClarification(wsId);
      if (wsId === activeWorkspaceIdRef.current) {
        clearSpatialGlideNow();
      }
      const deletedMsgIds = new Set(
        (chatMessagesByWorkspaceRef.current[wsId] ?? []).map((m) => m.id),
      );
      if (deletedMsgIds.size > 0) {
        setCompletedExploreProgressByMessageId((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const msgId of deletedMsgIds) {
            if (msgId in next) {
              delete next[msgId];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
      setPendingClarificationByWs((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setResolvedClarificationsByWs((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setExploreProgressByWs((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setSteeringChipsByWs((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setAttachedSourcesByWs((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setSpatialZoneHighlights((prev) => {
        const remaining = prev.filter((item) => item.workspaceId !== wsId);
        return remaining.length === prev.length ? prev : remaining;
      });
      setChatMessagesByWorkspace((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setLiveBrainstormByWorkspace((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setChatDraftByWorkspace((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setChatReferencedIdsByWorkspace((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setChatPinnedFocusByWorkspace((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setChatSelectedModelByWorkspace((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      if (wsId in chatThreadCutoffsByWorkspaceRef.current) {
        const nextCutoffs = { ...chatThreadCutoffsByWorkspaceRef.current };
        delete nextCutoffs[wsId];
        chatThreadCutoffsByWorkspaceRef.current = nextCutoffs;
        setChatThreadCutoffsByWorkspace(nextCutoffs);
        persistChatThreadCutoffs(nextCutoffs);
      }
      setActiveChatThreadIdxByWorkspace((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setBrainstormSessionActiveByWs((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setBrainstormNodeIdRemapByWs((prev) => {
        if (!(wsId in prev)) return prev;
        const next = { ...prev };
        delete next[wsId];
        return next;
      });
      setOffscreenChangePill((prev) => {
        if (prev?.workspaceId !== wsId) return prev;
        if (offscreenPillTimerRef.current !== null) {
          clearTimeout(offscreenPillTimerRef.current);
          offscreenPillTimerRef.current = null;
        }
        return null;
      });
      if (activeWorkspaceIdRef.current === wsId) {
        returnToAtlasImmediately();
      }

      const deleteNowMs = Date.now();
      const snapshotNodes: CanvasNode[] = activeNodes.map((node) =>
        isNoteLikeKind(node.kind) && node.aiMeta
          ? ({
              ...node,
              aiMeta: sanitizeAiMetaForSnapshot(node.aiMeta, deleteNowMs),
            } as CanvasNode)
          : node,
      );

      const { width, height } = viewportSizeRef.current;
      const { minWidth: fallbackDocWidth } = computeAtlasDocWidthBounds(fontScaleRef.current);
      const size = docCardSizesRef.current.get(wsId);
      const cardW = size?.width ?? fallbackDocWidth;
      const cardH = size?.height ?? estimateDocCardHeight(targetWs.summary);
      const centerScreen = worldToScreen(
        atlasCamRef.current,
        targetWs.x + cardW / 2,
        targetWs.y + cardH / 2,
      );
      const pillX = clamp(centerScreen.x, 48, Math.max(48, width - 48));
      const pillY = clamp(centerScreen.y, 48, Math.max(48, height - 48));

      localMutationSeqRef.current += 1;
      workspacesRef.current = workspacesRef.current.filter((w) => w.id !== wsId);
      setWorkspaces((prev) => prev.filter((w) => w.id !== wsId));
      workspaceLinksRef.current = workspaceLinksRef.current.filter(
        (l) => l.sourceWorkspaceId !== wsId && l.targetWorkspaceId !== wsId,
      );
      setWorkspaceLinks((prev) =>
        prev.filter((l) => l.sourceWorkspaceId !== wsId && l.targetWorkspaceId !== wsId),
      );
      const nextContent = { ...workspaceContentRef.current };
      delete nextContent[wsId];
      workspaceContentRef.current = nextContent;
      setWorkspaceContent((prev) => {
        if (!(wsId in prev)) return prev;
        const copy = { ...prev };
        delete copy[wsId];
        return copy;
      });

      let resolveChatMessagesSnapshot!: (messages: readonly ChatMessage[]) => void;
      const chatMessagesReady = new Promise<readonly ChatMessage[]>((resolve) => {
        resolveChatMessagesSnapshot = resolve;
      });

      scheduleUndoAction({
        type: "workspace",
        workspace: targetWs,
        nodes: snapshotNodes,
        edges: activeEdges,
        incidentLinks,
        thinkingByNodeId: savedThinkingByNodeId,
        chatMessagesReady,
        x: pillX,
        y: pillY,
        expiresAt: deleteNowMs + UNDO_TOAST_HIDE_MS,
      });

      void enqueuePersist(async () => {
        let resolvedChatSnapshot = false;
        try {
          if (discardBrainstormPromise) {
            await discardBrainstormPromise.catch(() => {});
          }
          const persistNow = Date.now();
          await storage.deleteEntity("workspaces", wsId, { now: persistNow });
          for (const link of incidentLinks) {
            await storage.deleteEntity("workspace_links", link.id, { now: persistNow });
          }
          const storedNodes = await storage.listEntities("nodes", { workspaceId: wsId });
          const nodeIdsToDelete = new Set<string>([
            ...activeNodes.map((n) => n.id),
            ...storedNodes.filter((n) => n.deleted_at === null).map((n) => n.id),
          ]);
          for (const nid of nodeIdsToDelete) {
            await storage.deleteEntity("nodes", nid, { now: persistNow });
          }
          const storedEdges = await storage.listEntities("edges", { workspaceId: wsId });
          const edgeIdsToDelete = new Set<string>([
            ...activeEdges.map((e) => e.id),
            ...storedEdges.filter((e) => e.deleted_at === null).map((e) => e.id),
          ]);
          for (const eid of edgeIdsToDelete) {
            await storage.deleteEntity("edges", eid, { now: persistNow });
          }
          const storedChatMessages = await storage.listChatMessages(wsId);
          const activeChatSnapshots = storedChatMessages
            .filter((msg) => msg.deleted_at === null)
            .sort((a, b) =>
              a.created_at !== b.created_at
                ? a.created_at - b.created_at
                : a.id < b.id
                  ? -1
                  : a.id > b.id
                    ? 1
                    : 0,
            )
            .map(syncChatMessageRecordToDomain);
          resolvedChatSnapshot = true;
          resolveChatMessagesSnapshot(activeChatSnapshots);
          for (const msg of storedChatMessages) {
            if (msg.deleted_at === null) {
              await storage.deleteChatMessage(msg.id, { now: persistNow });
            }
          }
          await notifyLocalMutationRef.current();
        } finally {
          if (!resolvedChatSnapshot) {
            resolveChatMessagesSnapshot([]);
          }
        }
      });
    },
    [
      cancelActiveEdgeLink,
      cancelAllTouches,
      cancelAtlasPendingClick,
      clearEdgeHighlightClasses,
      clearHoveredEdgeOverlay,
      clearLongPressActionTarget,
      clearPreviousAiVersion,
      clearThinkingForNode,
      clearSpatialGlideNow,
      clearTouchConnectMode,
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      markTableNodeStreaming,
      returnToAtlasImmediately,
      scheduleUndoAction,
      storage,
    ],
  );

  const handleCreateBlankWorkspace = useCallback(
    async (rawTitle?: string) => {
      const title = rawTitle?.trim() || `空白画布 ${workspacesRef.current.length + 1}`;
      const newWsId = generateStorageId("ws_blank");
      newlyCreatedWorkspaceIdsRef.current.add(newWsId);
      const { width, height } = viewportSizeRef.current;
      const center = screenToWorld(atlasCamRef.current, width / 2, height / 2);
      const { minWidth: fallbackDocWidth } = computeAtlasDocWidthBounds(fontScaleRef.current);
      const others = workspacesRef.current.map((ws) => {
        const s = docCardSizesRef.current.get(ws.id);
        return {
          id: ws.id,
          x: ws.x,
          y: ws.y,
          w: s?.width ?? fallbackDocWidth,
          h: s?.height ?? estimateDocCardHeight(ws.summary),
        };
      });
      const slot = findOpenAtlasSlot(
        center.x - fallbackDocWidth / 2,
        center.y - DEFAULT_DOC_CARD_HEIGHT / 2,
        fallbackDocWidth,
        DEFAULT_DOC_CARD_HEIGHT,
        others,
        undefined,
        ATLAS_MIN_CARD_GAP_PX,
      );
      const newWs = createWorkspace({
        id: newWsId,
        title,
        hub: true,
        cardCount: 0,
        defaultCardKind: normalizeVisibleNodeKind(defaultNewWorkspaceCardKindRef.current),
        x: slot.x,
        y: slot.y,
        lastVisitedDaysAgo: 0,
      });

      localMutationSeqRef.current += 1;
      setWorkspaces((prev) => [...prev, newWs]);
      setWorkspaceContent((prev) => ({
        ...prev,
        [newWsId]: { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[] },
      }));
      workspacesRef.current = [...workspacesRef.current, newWs];
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [newWsId]: { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[] },
      };

      await persistWorkspaceToStorage(newWs);
      closeSettingsModal();
      enterWorkspace(newWsId);
    },
    [closeSettingsModal, enterWorkspace, persistWorkspaceToStorage],
  );

  const handleResetDemoDataset = useCallback(async () => {
    cameraFlyRef.current = null;
    clearUndoStack();
    cancelAtlasPendingClick();
    finishCardDragRef.current?.(false);
    cancelActiveEdgeLink();
    clearHoveredEdgeOverlay();
    clearActiveSelection(performance.now());
    handleHoverGroup(null);
    transientNewNodeIdRef.current = null;
    canvasEditingNodeIdRef.current = null;
    setCanvasEditingNodeId(null);
    rightPanelRef.current = CLOSED_RIGHT_PANEL;
    setRightPanel(CLOSED_RIGHT_PANEL);
    panelInputFocusedRef.current = false;
    setPanelInputFocused(false);
    savedWorkspacePanelStateRef.current.clear();
    persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
    newlyCreatedWorkspaceIdsRef.current.clear();
    chatReloadSeqRef.current += 1;
    setChatMessagesByWorkspace({});
    setLiveBrainstormByWorkspace({});
    setFailedBrainstormByMessageId({});
    setChatDraftByWorkspace({});
    setChatReferencedIdsByWorkspace({});
    setChatPinnedFocusByWorkspace({});
    setChatSelectedModelByWorkspace({});
    chatThreadCutoffsByWorkspaceRef.current = {};
    setChatThreadCutoffsByWorkspace({});
    persistChatThreadCutoffs({});
    setActiveChatThreadIdxByWorkspace({});
    setBrainstormSessionActiveByWs({});
    setBrainstormNodeIdRemapByWs({});
    setChatMentionOpen(false);
    setChatContextPopoverOpen(false);
    setPreviewTargetNodeIds(new Set());
    setChatJumpRequest(null);
    clearChatAutoFocus();
    setChipTriggeredUserMsgIds(new Set());
    clearStoredChipTriggeredMsgIds();
    turnIdByChatMessageIdRef.current.clear();
    activeTurnUserMetaRef.current.clear();
    activeTurnIdByWsRef.current.clear();
    activeTurnAssistantMsgIdByWsRef.current.clear();
    pendingNewChatCutoffByWsRef.current.clear();
    retryingFailedMessageIdByWsRef.current.clear();
    chatScrollTopRef.current.clear();
    for (const t of growingNodeTimersRef.current.values()) clearTimeout(t);
    growingNodeTimersRef.current.clear();
    setGrowingNodeIds(new Set());
    for (const t of updatedFlashTimersRef.current.values()) clearTimeout(t);
    updatedFlashTimersRef.current.clear();
    setUpdatedFlashNodeIds(new Set());
    if (spatialZoneHoldTimerRef.current !== null) {
      clearTimeout(spatialZoneHoldTimerRef.current);
      spatialZoneHoldTimerRef.current = null;
    }
    if (spatialZoneFadeTimerRef.current !== null) {
      clearTimeout(spatialZoneFadeTimerRef.current);
      spatialZoneFadeTimerRef.current = null;
    }
    if (spatialGlideTimerRef.current !== null) {
      clearTimeout(spatialGlideTimerRef.current);
      spatialGlideTimerRef.current = null;
    }
    setSpatialZoneHighlights([]);
    setSpatialGlidingNodeIds(new Set());
    setPendingClarificationByWs({});
    setResolvedClarificationsByWs({});
    setExploreProgressByWs({});
    setCompletedExploreProgressByMessageId({});
    setSteeringChipsByWs({});
    setAttachedSourcesByWs({});
    setAgentMode("fast");
    agentModeRef.current = "fast";
    setOffscreenChangePill(null);
    if (offscreenPillTimerRef.current !== null) {
      clearTimeout(offscreenPillTimerRef.current);
      offscreenPillTimerRef.current = null;
    }
    if (expandCollapseTimerRef.current !== null) {
      window.clearTimeout(expandCollapseTimerRef.current);
      expandCollapseTimerRef.current = null;
    }
    expandStateMachineRef.current.collapse();
    expandedNodeIdRef.current = null;
    setExpandedNodeId(null);
    collapsedCardSizesRef.current.clear();
    clearPreviousAiVersion();
    setPanelSessionResetSeq((seq) => seq + 1);
    setLossyConversionNodeId(null);
    selectedNodeIdRef.current = null;
    setSelectedNodeId(null);
    setTableAiErrorByNodeId({});
    setActiveTableCellByNodeId({});
    editingAtlasSummaryIdRef.current = null;
    setEditingAtlasSummaryId(null);
    atlasSummaryDraftRef.current = "";
    setAtlasSummaryDraft("");
    discardingDraftWorkspaceRef.current = false;
    draftWorkspaceRef.current = null;
    setDraftWorkspace(null);
    if (openCardMenuIdsRef.current.size > 0) {
      openCardMenuIdsRef.current.clear();
      setCardMenuCloseSeq((s) => s + 1);
    }
    reloadSeqRef.current += 1;
    streamEngineRef.current.clear();
    streamingTableNodeIdsRef.current.clear();
    setStreamingTableNodeIds(new Set());
    demoPreviewStreamNodeIdsRef.current.clear();
    pendingDeferredBranchEdgesRef.current.clear();
    pendingInvalidatedAnchorChildrenRef.current.clear();
    localMutationSeqRef.current += 1;

    const coordinator = cloudRuntime.streamCoordinatorRef.current;
    if (coordinator) {
      await coordinator.abortAllAndWait();
    }
    await brainstormControllerRef.current?.abortAllAndClear();
    pinnedNodeIdsRef.current.clear();
    pendingBrainstormGrowthOriginsRef.current.clear();
    pendingBrainstormMovesRef.current.clear();
    pendingDeferredBranchEdgesRef.current.clear();
    pendingInvalidatedAnchorChildrenRef.current.clear();
    reloadSeqRef.current += 1;
    localMutationSeqRef.current += 1;

    await enqueuePersist(async () => {
      const freshDemo = await resetDemoDatasetInStorage(storage);
      if (!isMountedRef.current) return;
      setWorkspaces(freshDemo.workspaces);
      setWorkspaceLinks(freshDemo.workspaceLinks);
      setWorkspaceContent(freshDemo.workspaceContent);
      setThinkingByNodeId({});
      workspacesRef.current = freshDemo.workspaces;
      workspaceLinksRef.current = freshDemo.workspaceLinks;
      workspaceContentRef.current = freshDemo.workspaceContent;
      thinkingByNodeIdRef.current = {};
      seededStreamWorkspacesRef.current.clear();
      cameraFlyRef.current = null;
      const { width, height } = viewportSizeRef.current;
      const isMobile = isMobileViewportRef.current || width < 768;
      const resetAtlasZoom = isMobile ? MOBILE_ATLAS_INITIAL_ZOOM : 1;
      atlasCamRef.current = createCamera(width / 2, height / 2, resetAtlasZoom);
      atlasLeftPinnedOffsetActiveRef.current = false;
      isFreshDemoSessionRef.current = activeProfileRef.current === null;
      if (
        activeWorkspaceIdRef.current &&
        !freshDemo.workspaceContent[activeWorkspaceIdRef.current]
      ) {
        wsCamRef.current = createCamera(width / 2, height / 2, DEFAULT_WS_ZOOM_MIN);
        wsLeftPinnedOffsetActiveRef.current = false;
        returnToAtlasImmediately();
      } else if (activeWorkspaceIdRef.current) {
        const nowPinned = leftSidebarOpenRef.current && leftSidebarPinnedRef.current;
        wsCamRef.current = computeInitialWorkspaceCamera(
          activeWorkspaceIdRef.current,
          freshDemo.workspaceContent,
          width,
          height,
          nowPinned ? LEFT_SIDEBAR_RESERVED_PX : 0,
        );
        wsLeftPinnedOffsetActiveRef.current = nowPinned;
        syncVisibleNodeIds();
      } else {
        wsCamRef.current = createCamera(width / 2, height / 2, DEFAULT_WS_ZOOM_MIN);
        wsLeftPinnedOffsetActiveRef.current = false;
      }
      handleSessionBoundaryReset();
      await cloudRuntime.refreshProfilesAndOutbox();
    });
  }, [
    cancelActiveEdgeLink,
    cancelAtlasPendingClick,
    clearActiveSelection,
    clearChatAutoFocus,
    clearHoveredEdgeOverlay,
    clearPreviousAiVersion,
    clearUndoStack,
    cloudRuntime,
    enqueuePersist,
    handleHoverGroup,
    handleSessionBoundaryReset,
    returnToAtlasImmediately,
    storage,
    syncVisibleNodeIds,
  ]);

  const handleExportCurrentWorkspace = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const ws = workspacesRef.current.find((w) => w.id === wsId);
    const bundle = workspaceContentRef.current[wsId];
    if (!ws || !bundle) return;
    const md = exportWorkspaceToMarkdown(ws, bundle.nodes, bundle.edges);
    downloadMarkdownFile(sanitizeMarkdownFilename(ws.title), md);
  }, []);

  const handleExportAtlas = useCallback(() => {
    const nodesByWs: Record<string, readonly CanvasNode[]> = {};
    const edgesByWs: Record<string, readonly CanvasEdge[]> = {};
    for (const [id, bundle] of Object.entries(workspaceContentRef.current)) {
      nodesByWs[id] = bundle.nodes;
      edgesByWs[id] = bundle.edges;
    }
    const md = exportAtlasToMarkdown(
      workspacesRef.current,
      workspaceLinksRef.current,
      nodesByWs,
      edgesByWs,
    );
    downloadMarkdownFile("adhd-brainstorm-atlas.md", md);
  }, []);

  const handleExportCurrentWorkspaceJson = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const ws = workspacesRef.current.find((w) => w.id === wsId);
    const bundle = workspaceContentRef.current[wsId];
    if (!ws || !bundle) return;
    const json = exportWorkspaceToJson(ws, bundle.nodes, bundle.edges);
    downloadJsonFile(sanitizeJsonFilename(ws.title), json);
  }, []);

  const handleExportAtlasJson = useCallback(() => {
    const nodesByWs: Record<string, readonly CanvasNode[]> = {};
    const edgesByWs: Record<string, readonly CanvasEdge[]> = {};
    for (const [id, bundle] of Object.entries(workspaceContentRef.current)) {
      nodesByWs[id] = bundle.nodes;
      edgesByWs[id] = bundle.edges;
    }
    const json = exportAtlasToJson(
      workspacesRef.current,
      workspaceLinksRef.current,
      nodesByWs,
      edgesByWs,
    );
    downloadJsonFile("adhd-brainstorm-atlas.json", json);
  }, []);

  const handleToggleNodeRoot = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId);
      if (!bundle || !existing) return;
      const isTransient = transientNewNodeIdRef.current === nodeId;
      const updatedNode: CanvasNode = {
        ...existing,
        isRoot: !existing.isRoot,
        updatedAt: Date.now(),
      };
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      if (!isTransient) {
        void persistNodeToStorage(
          updatedNode,
          isNodeActivelyStreaming(updatedNode) ? { skipOutbox: true } : undefined,
        );
      }
    },
    [isNodeActivelyStreaming, persistNodeToStorage],
  );

  const handleSwitchAiModel = useCallback(
    (nodeId: string, profileId: string, model: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && isNoteLikeKind(n.kind));
      if (!bundle || !existing || !isNoteLikeKind(existing.kind)) return;
      if (isNodeActivelyStreaming(existing)) return;
      const isTransient = transientNewNodeIdRef.current === nodeId;
      const updatedNode: CanvasNode = {
        ...existing,
        updatedAt: Date.now(),
        aiMeta: {
          ...(existing.aiMeta ?? {
            providerId: profileId,
            model,
            status: "draft" as const,
            timestampLabel: "",
          }),
          providerId: profileId,
          model,
        },
      };
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      if (!isTransient) {
        void persistNodeToStorage(updatedNode);
      }
    },
    [isNodeActivelyStreaming, persistNodeToStorage],
  );

  const handleUpdateTimelineRange = useCallback(
    (nodeId: string, preset: TimelineRangePreset) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "timeline_task");
      if (!bundle || !existing || existing.kind !== "timeline_task") return;
      const isTransient = transientNewNodeIdRef.current === nodeId;
      const dayMs = 24 * 60 * 60 * 1000;
      const durationDays = preset === "month" ? 30 : preset === "two_weeks" ? 14 : 7;
      const axisLabels =
        preset === "month"
          ? ["第 1 周", "第 2 周", "第 3 周", "第 4 周"]
          : preset === "two_weeks"
            ? ["W1 一", "W1 四", "W1 日", "W2 三", "W2 六", "W2 日"]
            : ["一", "二", "三", "四", "五", "六", "日"];
      const updatedNode: TimelineTaskNode = {
        ...existing,
        updatedAt: Date.now(),
        timeline: {
          ...existing.timeline,
          endAt: existing.timeline.startAt + durationDays * dayMs,
          axisLabels,
        },
      };
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      if (!isTransient) {
        void persistNodeToStorage(updatedNode);
      }
    },
    [persistNodeToStorage],
  );

  const handleUpdateTimelineLane = useCallback(
    (nodeId: string, lane: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "timeline_task");
      if (!bundle || !existing || existing.kind !== "timeline_task") return;
      const isTransient = transientNewNodeIdRef.current === nodeId;
      const updatedNode: TimelineTaskNode = {
        ...existing,
        updatedAt: Date.now(),
        timeline: {
          ...existing.timeline,
          lane,
        },
      };
      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? updatedNode : n)),
          },
        };
      });
      if (!isTransient) {
        void persistNodeToStorage(updatedNode);
      }
    },
    [persistNodeToStorage],
  );

  const handleUpdateWorkspaceMetadata = useCallback(
    (workspaceId: string, patch: WorkspaceMetadataPatch) => {
      const existing = workspacesRef.current.find(
        (w) => w.id === workspaceId && w.deletedAt === null,
      );
      if (!existing) return;
      const nextTitle =
        patch.title !== undefined && patch.title.trim().length > 0
          ? patch.title.trim()
          : existing.title;
      const nextSummary =
        patch.summary !== undefined ? clampWorkspaceSummary(patch.summary) : existing.summary;
      const nextDefaultKind = patch.defaultCardKind ?? existing.defaultCardKind;
      if (
        nextTitle === existing.title &&
        nextSummary === existing.summary &&
        nextDefaultKind === existing.defaultCardKind
      ) {
        return;
      }
      const updatedWs: Workspace = {
        ...existing,
        title: nextTitle,
        summary: nextSummary,
        defaultCardKind: nextDefaultKind,
        updatedAt: Date.now(),
      };
      localMutationSeqRef.current += 1;
      workspacesRef.current = workspacesRef.current.map((w) =>
        w.id === workspaceId ? updatedWs : w,
      );
      setWorkspaces((prev) => prev.map((w) => (w.id === workspaceId ? updatedWs : w)));
      void persistWorkspaceToStorage(updatedWs);
    },
    [persistWorkspaceToStorage],
  );

  const handleConvertNodeKind = useCallback(
    (nodeId: string, rawTargetKind: CanvasNodeKind) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId);
      const targetKind = normalizeVisibleNodeKind(rawTargetKind);
      // PR #23 P2-4: Clicking "笔记" on an existing "note" or legacy "ai_branch" is a clean no-op!
      if (!bundle || !existing || normalizeVisibleNodeKind(existing.kind) === targetKind) return;

      const nowMs = Date.now();
      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      const hadActiveCoordinatorStream =
        coordinator !== null && coordinator.getNodeStatus(nodeId) !== null;
      const hadActiveMockStream = streamEngineRef.current.isStreaming(nodeId);
      const wasStreamingOrQueued =
        hadActiveCoordinatorStream ||
        hadActiveMockStream ||
        streamingTableNodeIdsRef.current.has(nodeId) ||
        (isNoteLikeKind(existing.kind) &&
          (existing.aiMeta?.status === "queued" || existing.aiMeta?.status === "streaming"));

      // Streaming race guard: bump generation, abort mock & coordinator streams synchronously BEFORE converting
      const gen = (streamGenerationByNodeIdRef.current.get(nodeId) ?? 0) + 1;
      streamGenerationByNodeIdRef.current.set(nodeId, gen);
      activeRequestIdByNodeIdRef.current.delete(nodeId);
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      streamEngineRef.current.abort(nodeId);
      markTableNodeStreaming(nodeId, false);
      clearPreviousAiVersion(nodeId);
      setTableAiErrorByNodeId((prev) => {
        if (!(nodeId in prev)) return prev;
        const next = { ...prev };
        delete next[nodeId];
        return next;
      });
      if (wasStreamingOrQueued) {
        clearThinkingForNode(nodeId);
      }
      if (coordinator && (hadActiveCoordinatorStream || wasStreamingOrQueued)) {
        supersededStreamNodeIdsRef.current.add(nodeId);
        coordinator.abort(nodeId, { skipOutbox: true });
      }

      const isTransient = transientNewNodeIdRef.current === nodeId;
      const isBlankTransient = isTransient && isNodeBlankForCleanup(existing);
      const activeProfile = activeProfileRef.current;

      let convertedNode: CanvasNode;
      if (isBlankTransient) {
        // Keep transient blank card strictly blank under targetKind so exiting edit still discards it cleanly!
        if (targetKind === "note") {
          convertedNode = createNoteNode({
            id: existing.id,
            workspaceId: existing.workspaceId,
            parentId: existing.parentId,
            x: existing.x,
            y: existing.y,
            width: DEFAULT_CARD_WIDTHS.note,
            title: "",
            content: "",
            summary: "",
            isRoot: existing.isRoot,
            createdAt: existing.createdAt,
            updatedAt: nowMs,
          });
        } else if (targetKind === "table") {
          convertedNode = createTableNode({
            id: existing.id,
            workspaceId: existing.workspaceId,
            parentId: existing.parentId,
            x: existing.x,
            y: existing.y,
            width: DEFAULT_CARD_WIDTHS.table,
            title: "",
            isRoot: existing.isRoot,
            createdAt: existing.createdAt,
            updatedAt: nowMs,
            table: {
              columns: [
                { id: "col-1", label: "列 1" },
                { id: "col-2", label: "列 2" },
              ],
              rows: [
                { id: "row-1", cells: { "col-1": "", "col-2": "" } },
                { id: "row-2", cells: { "col-1": "", "col-2": "" } },
              ],
            },
          });
        } else {
          convertedNode = createTimelineTaskNode({
            id: existing.id,
            workspaceId: existing.workspaceId,
            parentId: existing.parentId,
            x: existing.x,
            y: existing.y,
            width: DEFAULT_CARD_WIDTHS.timeline_task,
            title: "",
            isRoot: existing.isRoot,
            createdAt: existing.createdAt,
            updatedAt: nowMs,
            timeline: { lane: "", items: [] },
          });
        }
      } else {
        convertedNode = ensureSafeTableNode(
          convertNodeKind(existing, targetKind, {
            now: nowMs,
            defaultProviderId: activeProfile?.id ?? "mock-local",
            defaultModel: activeProfile?.defaultModel ?? "claude-sonnet",
            defaultTimestampLabel: formatClockLabel(nowMs),
          }),
        );
      }
      convertedNode = ensureSafeTableNode(convertedNode);

      const isProjectedConversion =
        !isBlankTransient &&
        (existing.kind === "table" ||
          existing.kind === "timeline_task" ||
          targetKind === "table" ||
          targetKind === "timeline_task");

      localMutationSeqRef.current += 1;
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((n) => (n.id === nodeId ? convertedNode : n)),
        },
      };
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) => (n.id === nodeId ? convertedNode : n)),
          },
        };
      });

      if (isTransient) {
        setLossyConversionNodeId(isProjectedConversion ? nodeId : null);
        return;
      }

      // Push Undo entry for persisted card conversion
      const { width, height } = viewportSizeRef.current;
      const nodeH = cardHeightsRef.current.get(nodeId) ?? existing.height ?? 160;
      const centerScreen = worldToScreen(
        wsCamRef.current,
        existing.x + existing.width / 2,
        existing.y + nodeH / 2,
      );
      const snapshotPrev: CanvasNode =
        isNoteLikeKind(existing.kind) &&
        existing.aiMeta &&
        (existing.aiMeta.status === "streaming" || existing.aiMeta.status === "queued")
          ? {
              ...existing,
              aiMeta: {
                ...existing.aiMeta,
                status: "aborted",
                timestampLabel: formatClockLabel(nowMs),
              },
            }
          : existing;
      scheduleUndoAction({
        type: "convert",
        workspaceId: wsId,
        nodeId,
        previousNode: snapshotPrev,
        x: clamp(centerScreen.x, 48, Math.max(48, width - 48)),
        y: clamp(centerScreen.y, 48, Math.max(48, height - 48)),
        expiresAt: nowMs + EDGE_CONNECT_METRICS.undoDurationMs,
      });
      setLossyConversionNodeId(isProjectedConversion ? nodeId : null);

      const nodeToPersist = convertedNode;
      const thinking = thinkingByNodeIdRef.current[nodeId];
      void enqueuePersist(async () => {
        if (coordinator) {
          await coordinator.abortAndWait(nodeId, { skipOutbox: true });
        }
        if (streamGenerationByNodeIdRef.current.get(nodeId) !== gen) {
          return;
        }
        supersededStreamNodeIdsRef.current.delete(nodeId);
        const latest = await storage.getEntity("nodes", nodeId);
        if (latest && latest.deleted_at !== null) {
          return;
        }
        await storage.putEntity(
          "nodes",
          canvasNodeToSyncInput(
            nodeToPersist,
            thinking && thinking.length > 0 ? { thinking } : undefined,
          ),
        );
        // P1-6: Flush any deferred branch edges targeting this node (e.g. converted mid-stream in cloud mode)
        // AFTER persisting the node itself so D1 never receives orphan edges.
        await flushDeferredBranchEdgesInStorage(nodeId, wsId);
        await notifyLocalMutationRef.current();
      });
    },
    [
      clearPreviousAiVersion,
      clearThinkingForNode,
      cloudRuntime.streamCoordinatorRef,
      enqueuePersist,
      flushDeferredBranchEdgesInStorage,
      markTableNodeStreaming,
      scheduleUndoAction,
      storage,
    ],
  );

  const handleTableActiveCellChange = useCallback(
    (nodeId: string, cell: ActiveTableCell | null) => {
      setActiveTableCellByNodeId((prev) => {
        const cur = prev[nodeId];
        if (cur?.rowIdx === cell?.rowIdx && cur?.colIdx === cell?.colIdx) {
          return prev;
        }
        return { ...prev, [nodeId]: cell };
      });
    },
    [],
  );

  const triggerPulseNode = useCallback((targetNodeId: string) => {
    setPulsingNodeId(targetNodeId);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    pulseTimerRef.current = window.setTimeout(() => {
      pulseTimerRef.current = null;
      setPulsingNodeId((cur) => (cur === targetNodeId ? null : cur));
    }, 1300);
  }, []);
  triggerPulseNodeRef.current = triggerPulseNode;

  const triggerPulseWorkspace = useCallback((targetWsId: string) => {
    setPulsingWorkspaceId(targetWsId);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    pulseTimerRef.current = window.setTimeout(() => {
      pulseTimerRef.current = null;
      setPulsingWorkspaceId((cur) => (cur === targetWsId ? null : cur));
    }, 1300);
  }, []);
  triggerPulseWorkspaceRef.current = triggerPulseWorkspace;

  const flyToWorkspaceNode = useCallback(
    (wsId: string, targetNodeId: string) => {
      // Auto-expand guards #1 & #2: reveal any collapsed ancestors before locating (SearchBar & chat receipt).
      revealNodesInWorkspaceRef.current?.(wsId, [targetNodeId]);
      const node = workspaceContentRef.current[wsId]?.nodes.find(
        (n) => n.id === targetNodeId && n.deletedAt === null,
      );
      if (!node) return;
      const { width, height } = viewportSizeRef.current;
      const leftOffset = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
      const rightOffset =
        rightPanelRef.current.open && !isMobileViewportRef.current && width >= 768
          ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
            RIGHT_PANEL_EDGE_GAP_PX * 2
          : 0;
      const availW = Math.max(240, width - leftOffset - rightOffset);
      const nodeW = Math.max(200, node.width);
      const nodeH = Math.max(120, resolveFullLodNodeHeight(node));
      const targetZoom = clamp(Math.min((availW - 80) / nodeW, (height - 160) / nodeH), 0.5, 1.0);
      const targetX = leftOffset + availW / 2 - (node.x + nodeW / 2) * targetZoom;
      const targetY = height / 2 - (node.y + nodeH / 2) * targetZoom;

      // Ensure target card mounts right away so pulse animation is immediately visible
      if (!visibleNodeIdsRef.current.has(targetNodeId)) {
        const nextVisible = new Set(visibleNodeIdsRef.current);
        nextVisible.add(targetNodeId);
        visibleNodeIdsRef.current = nextVisible;
        setVisibleNodeIds(nextVisible);
      }

      if (reducedMotionRef.current) {
        wsCamRef.current.x = targetX;
        wsCamRef.current.y = targetY;
        wsCamRef.current.zoom = targetZoom;
        wsCamRef.current.vx = 0;
        wsCamRef.current.vy = 0;
        syncVisibleNodeIds();
        triggerPulseNode(targetNodeId);
        return;
      }

      triggerPulseNode(targetNodeId);
      cameraFlyRef.current = {
        board: "workspace",
        tx: targetX,
        ty: targetY,
        tz: targetZoom,
        onArrived: () => {
          syncVisibleNodeIds();
          triggerPulseNode(targetNodeId);
        },
      };
    },
    [resolveFullLodNodeHeight, syncVisibleNodeIds, triggerPulseNode],
  );
  flyToWorkspaceNodeRef.current = flyToWorkspaceNode;

  const flyToWorkspaceGroup = useCallback(
    (memberIds: readonly string[]) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId || memberIds.length === 0) return;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) return;
      const idSet = new Set(memberIds);
      const hiddenNow = hiddenNodeIdsRef.current;
      const members = bundle.nodes.filter(
        (n) => n.deletedAt === null && idSet.has(n.id) && !hiddenNow.has(n.id),
      );
      if (members.length === 0) return;

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const node of members) {
        const h = resolveFullLodNodeHeight(node);
        minX = Math.min(minX, node.x);
        minY = Math.min(minY, node.y);
        maxX = Math.max(maxX, node.x + node.width);
        maxY = Math.max(maxY, node.y + h);
      }
      const { width, height } = viewportSizeRef.current;
      const leftOffset = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
      const rightOffset =
        rightPanelRef.current.open && !isMobileViewportRef.current && width >= 768
          ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
            RIGHT_PANEL_EDGE_GAP_PX * 2
          : 0;
      const availW = Math.max(240, width - leftOffset - rightOffset);
      const boxW = Math.max(160, maxX - minX);
      const boxH = Math.max(120, maxY - minY);
      const targetZoom = clamp(Math.min((availW - 160) / boxW, (height - 160) / boxH), 0.5, 1.0);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const targetX = leftOffset + availW / 2 - cx * targetZoom;
      const targetY = height / 2 - cy * targetZoom;

      if (reducedMotionRef.current) {
        wsCamRef.current.x = targetX;
        wsCamRef.current.y = targetY;
        wsCamRef.current.zoom = targetZoom;
        wsCamRef.current.vx = 0;
        wsCamRef.current.vy = 0;
        syncVisibleNodeIds();
        return;
      }

      cameraFlyRef.current = {
        board: "workspace",
        tx: targetX,
        ty: targetY,
        tz: targetZoom,
        onArrived: () => syncVisibleNodeIds(),
      };
    },
    [resolveFullLodNodeHeight, syncVisibleNodeIds],
  );

  const handleFocusSidebarNode = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      selectedNodeIdRef.current = nodeId;
      setSelectedNodeId(nodeId);
      if (
        rightPanelRef.current.open &&
        rightPanelRef.current.mode === "card" &&
        rightPanelRef.current.nodeId !== nodeId
      ) {
        openRightPanelForNode(nodeId);
      }
      flyToWorkspaceNode(wsId, nodeId);
    },
    [flyToWorkspaceNode, openRightPanelForNode],
  );

  const flyToAtlasWorkspace = useCallback(
    (targetWsId: string) => {
      const ws = workspacesRef.current.find((w) => w.id === targetWsId && w.deletedAt === null);
      if (!ws) return;
      const { width, height } = viewportSizeRef.current;
      const leftOffset = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
      const availW = Math.max(240, width - leftOffset);
      const size = docCardSizesRef.current.get(ws.id);
      const w = size?.width ?? computeAtlasDocWidthBounds(fontScaleRef.current).minWidth;
      const h = size?.height ?? estimateDocCardHeight(ws.summary);
      const targetZoom = 1.0;
      const targetX = leftOffset + availW / 2 - (ws.x + w / 2) * targetZoom;
      const targetY = height / 2 - (ws.y + h / 2) * targetZoom;

      triggerPulseWorkspace(targetWsId);
      if (reducedMotionRef.current) {
        atlasCamRef.current.x = targetX;
        atlasCamRef.current.y = targetY;
        atlasCamRef.current.zoom = targetZoom;
        atlasCamRef.current.vx = 0;
        atlasCamRef.current.vy = 0;
        return;
      }
      cameraFlyRef.current = {
        board: "atlas",
        tx: targetX,
        ty: targetY,
        tz: targetZoom,
        onArrived: () => {
          triggerPulseWorkspace(targetWsId);
        },
      };
    },
    [triggerPulseWorkspace],
  );
  flyToAtlasWorkspaceRef.current = flyToAtlasWorkspace;

  const handleSelectSearchHit = useCallback(
    (hit: SearchDocumentHit) => {
      // P1-2: Cancel any pending 220ms Home Atlas single-click timer
      cancelAtlasPendingClick();
      pendingSearchJumpRef.current = null;
      pendingAtlasJumpRef.current = null;

      if (hit.entity === "workspace") {
        const targetWs = workspacesRef.current.find(
          (w) => w.id === hit.workspaceId && w.deletedAt === null,
        );
        if (!targetWs) return;
        if (portalRef.current.getMode() !== "atlas") {
          exitWorkspace();
          if (portalRef.current.getMode() === "atlas") {
            flyToAtlasWorkspace(hit.workspaceId);
          } else {
            pendingAtlasJumpRef.current = hit.workspaceId;
          }
          return;
        }
        flyToAtlasWorkspace(hit.workspaceId);
        return;
      }

      // P1-3: Verify target node still exists and is NOT deleted before flying/pulsing
      const targetNode = workspaceContentRef.current[hit.workspaceId]?.nodes.find(
        (n) => n.id === hit.id && n.deletedAt === null,
      );
      if (!targetNode) return;

      const currentMode = portalRef.current.getMode();
      const currentWsId = activeWorkspaceIdRef.current;
      if (currentMode === "workspace" && currentWsId === hit.workspaceId) {
        // Same workspace: sync selection & open panel (if already in card mode), smoothly fly camera + two-pulse highlight
        selectedNodeIdRef.current = hit.id;
        setSelectedNodeId(hit.id);
        if (
          rightPanelRef.current.open &&
          rightPanelRef.current.mode === "card" &&
          rightPanelRef.current.nodeId !== hit.id
        ) {
          openRightPanelForNode(hit.id);
        }
        flyToWorkspaceNode(hit.workspaceId, hit.id);
        return;
      }

      if (currentMode === "workspace" && currentWsId !== hit.workspaceId) {
        // P2-3: Snapshot source workspace panel state BEFORE switching, clear offscreen pill & interaction clock,
        // then cleanly restore target workspace panel state!
        exitEditingNode();
        unifiedPanelHandleRef.current?.flush();
        if (currentWsId) {
          savedCamerasRef.current.set(currentWsId, { ...wsCamRef.current });
          savedCameraPinnedRef.current.set(currentWsId, wsLeftPinnedOffsetActiveRef.current);
          savedWorkspacePanelStateRef.current.set(currentWsId, {
            open: rightPanelRef.current.open,
            mode: rightPanelRef.current.mode,
            nodeId: rightPanelRef.current.nodeId,
          });
          persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
          cleanupOrPromoteTransientNode(currentWsId);
        }
        if (offscreenPillTimerRef.current !== null) {
          clearTimeout(offscreenPillTimerRef.current);
          offscreenPillTimerRef.current = null;
        }
        setOffscreenChangePill(null);
        lastUserCanvasInteractionAtRef.current = 0;
        panelInputFocusedRef.current = false;
        setPanelInputFocused(false);
        setLossyConversionNodeId(null);
        setChatMentionOpen(false);
        hoveredCardIdsRef.current.clear();
        focusedCardIdsRef.current.clear();
        openCardMenuIdsRef.current.clear();
        handleHoverGroup(null);
        selectedNodeIdRef.current = hit.id;
        setSelectedNodeId(hit.id);
        cancelActiveEdgeLink();
        clearHoveredEdgeOverlay();
        hideUndoToast();
        window.getSelection()?.removeAllRanges();
        clearActiveSelection(performance.now());
        activeWorkspaceIdRef.current = hit.workspaceId;
        setActiveWorkspaceId(hit.workspaceId);
        clearChatAutoFocus();

        const targetRemembered = savedWorkspacePanelStateRef.current.get(hit.workspaceId);
        const targetBundleNodes = workspaceContentRef.current[hit.workspaceId]?.nodes ?? [];
        const targetValidCardId =
          targetRemembered?.nodeId &&
          targetBundleNodes.some((n) => n.id === targetRemembered.nodeId && n.deletedAt === null)
            ? targetRemembered.nodeId
            : null;
        if (targetRemembered?.open && targetRemembered.mode === "chat") {
          const restored: RightPanelState = {
            open: true,
            mode: "chat",
            nodeId: targetValidCardId,
            activeTab: "detail",
            detailEditing: "none",
          };
          rightPanelRef.current = restored;
          setRightPanel(restored);
        } else if (
          targetRemembered?.open &&
          targetRemembered.mode === "card" &&
          targetValidCardId
        ) {
          const restored: RightPanelState = {
            open: true,
            mode: "card",
            nodeId: targetValidCardId,
            activeTab: "detail",
            detailEditing: "none",
          };
          rightPanelRef.current = restored;
          setRightPanel(restored);
        } else {
          rightPanelRef.current = CLOSED_RIGHT_PANEL;
          setRightPanel(CLOSED_RIGHT_PANEL);
        }

        void reloadWorkspaceChatMessagesRef.current?.(hit.workspaceId);
        portalRef.current.snapToWorkspace(hit.workspaceId);
        setUiMode("workspace");
        fitWorkspaceCamera(hit.workspaceId);
        viewportMemoryRef.current.recordLocation("workspace", hit.workspaceId);
        flyToWorkspaceNode(hit.workspaceId, hit.id);
        return;
      }

      // P1-3: From Atlas (or transitioning): wait until portal transition finishes landing before
      // starting cameraFlyRef + two-pulse highlight (if reducedMotion snapped immediately, fly now!)
      enterWorkspace(hit.workspaceId);
      if (portalRef.current.getMode() === "workspace") {
        flyToWorkspaceNode(hit.workspaceId, hit.id);
      } else {
        pendingSearchJumpRef.current = { workspaceId: hit.workspaceId, nodeId: hit.id };
      }
    },
    [
      cancelActiveEdgeLink,
      cancelAtlasPendingClick,
      cleanupOrPromoteTransientNode,
      clearActiveSelection,
      clearChatAutoFocus,
      clearHoveredEdgeOverlay,
      enterWorkspace,
      exitEditingNode,
      exitWorkspace,
      fitWorkspaceCamera,
      flyToAtlasWorkspace,
      flyToWorkspaceNode,
      hideUndoToast,
      handleHoverGroup,
      openRightPanelForNode,
    ],
  );

  const handleSearchOpenChange = useCallback(
    (isOpen: boolean) => {
      searchOpenRef.current = isOpen;
      setSearchOpen(isOpen);
      // P1-4 & P2-3 & P1-1: Cancel pending Atlas click, clear stale edgeHotRef & group dimming when opening SearchBar
      if (isOpen) {
        cancelAtlasPendingClick();
        handleHoverGroup(null);
        if (edgeHotRef.current) {
          edgeHotRef.current = null;
          clearEdgeHighlightClasses();
        }
      }
    },
    [cancelAtlasPendingClick, clearEdgeHighlightClasses, handleHoverGroup],
  );

  const handleJumpToNode = useCallback(
    (targetNodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      revealNodesInWorkspaceRef.current?.(wsId, [targetNodeId]);
      const node = workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === targetNodeId);
      if (!node) return;
      const { width, height } = viewportSizeRef.current;
      const z = sanitizeZoom(wsCamRef.current.zoom, 1);
      const panelW =
        rightPanelRef.current.open && !isMobileViewportRef.current && width >= 768
          ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
            RIGHT_PANEL_EDGE_GAP_PX
          : 0;
      const leftEdge = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
      const rightEdge = Math.max(leftEdge + 120, width - panelW);
      const centerScreenX =
        rightPanelRef.current.open && !isMobileViewportRef.current && width >= 768
          ? (leftEdge + rightEdge) / 2
          : width / 2;
      wsCamRef.current.x = centerScreenX - (node.x + node.width / 2) * z;
      wsCamRef.current.y = height / 2 - (node.y + 110) * z;
      setFlashingNodeId(targetNodeId);
      syncVisibleNodeIds();
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null;
        setFlashingNodeId((cur) => (cur === targetNodeId ? null : cur));
      }, 650);
    },
    [syncVisibleNodeIds],
  );

  // Referentially stable card callbacks so React.memo prevents non-changing cards from re-rendering
  const handleSelectCard = useCallback(
    (id: string) => {
      // P2-3: Cleanly exit card A's editing mode when selecting/clicking a control on card B
      if (canvasEditingNodeIdRef.current !== null && canvasEditingNodeIdRef.current !== id) {
        exitEditingNode();
      }
      selectedNodeIdRef.current = id;
      setSelectedNodeId(id);
      syncFrozenCards(performance.now());
    },
    [exitEditingNode, syncFrozenCards],
  );
  handleSelectCardRef.current = handleSelectCard;

  const handleDesktopCardTapRef = useRef<((nodeId: string, meta: CardClickMeta) => void) | null>(
    null,
  );

  const ensureExpandedCardInSafeArea = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      const targetNode = wsId
        ? workspaceContentRef.current[wsId]?.nodes.find(
            (n) => n.id === nodeId && n.deletedAt === null,
          )
        : undefined;
      if (!targetNode) {
        return;
      }
      const { width, height } = viewportSizeRef.current;
      if (width < 768 || isMobileViewportRef.current) {
        return;
      }
      const cam = wsCamRef.current;
      const z = sanitizeZoom(cam.zoom, 1);
      const fontScaleFactor =
        FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
      const expandedSize = estimateNodeSize(targetNode, {
        expanded: true,
        fontScaleFactor,
      });
      const panelW =
        rightPanelRef.current.open && !isMobileViewportRef.current && width >= 768
          ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
            RIGHT_PANEL_EDGE_GAP_PX * 2
          : 16;
      const leftEdge = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX + 12 : 16;
      const rightEdge = Math.max(leftEdge + 200, width - panelW);
      const topEdge = 56;
      const bottomEdge = Math.max(topEdge + 160, height - 20);

      const topLeft = worldToScreen(cam, targetNode.x, targetNode.y);
      const cardScreenW = expandedSize.width * z;
      const cardScreenH = expandedSize.height * z;
      const bottomRightX = topLeft.x + cardScreenW;
      const bottomRightY = topLeft.y + cardScreenH;

      let shiftX = 0;
      let shiftY = 0;
      if (bottomRightX > rightEdge) {
        shiftX = Math.max(rightEdge - bottomRightX, leftEdge - topLeft.x);
      } else if (topLeft.x < leftEdge) {
        shiftX = leftEdge - topLeft.x;
      }
      if (bottomRightY > bottomEdge) {
        shiftY = Math.max(bottomEdge - bottomRightY, topEdge - topLeft.y);
      } else if (topLeft.y < topEdge) {
        shiftY = topEdge - topLeft.y;
      }

      if (Math.abs(shiftX) < 1 && Math.abs(shiftY) < 1) {
        return;
      }
      if (reducedMotionRef.current) {
        cam.x += shiftX;
        cam.y += shiftY;
        cam.vx = 0;
        cam.vy = 0;
        syncVisibleNodeIds();
      } else {
        cameraFlyRef.current = {
          board: "workspace",
          tx: cam.x + shiftX,
          ty: cam.y + shiftY,
          tz: cam.zoom,
          onArrived: () => syncVisibleNodeIds(),
        };
      }
    },
    [syncVisibleNodeIds],
  );

  const flyZoomAndExpandNode = useCallback(
    (nodeId: string, targetZoom: number) => {
      const targetWsId = activeWorkspaceIdRef.current;
      const targetNode = targetWsId
        ? workspaceContentRef.current[targetWsId]?.nodes.find(
            (n) => n.id === nodeId && n.deletedAt === null,
          )
        : undefined;
      if (!targetWsId || !targetNode) {
        return;
      }
      const { width, height } = viewportSizeRef.current;
      const fontScaleFactor =
        FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
      const tierMeta = nodeTreeMetaByIdRef.current.get(nodeId);
      const isRootTier = tierMeta ? tierMeta.tier === "root" : targetNode.isRoot;
      const collapsed =
        collapsedCardSizesRef.current.get(nodeId) ??
        estimateNodeSize(targetNode, { expanded: false, fontScaleFactor, isRoot: isRootTier });
      const panelW =
        rightPanelRef.current.open && !isMobileViewportRef.current && width >= 768
          ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
            RIGHT_PANEL_EDGE_GAP_PX
          : 0;
      const leftEdge = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
      const rightEdge = Math.max(leftEdge + 160, width - panelW);
      const centerScreenX = (leftEdge + rightEdge) / 2;
      const centerScreenY = height / 2;

      const cardCx = targetNode.x + collapsed.width / 2;
      const cardCy = targetNode.y + collapsed.height / 2;
      const tx = centerScreenX - cardCx * targetZoom;
      const ty = centerScreenY - cardCy * targetZoom;

      const commitExpand = () => {
        if (
          activeWorkspaceIdRef.current !== targetWsId ||
          portalRef.current.getMode() !== "workspace" ||
          isMobileViewportRef.current
        ) {
          return;
        }
        const liveNode = workspaceContentRef.current[targetWsId]?.nodes.find(
          (n) => n.id === nodeId && n.deletedAt === null,
        );
        if (!liveNode) {
          return;
        }
        wsLodStateRef.current = "full";
        if (worldRef.current) {
          worldRef.current.dataset.lod = "full";
        }
        expandStateMachineRef.current.markExpanded(nodeId, performance.now());
        setExpandedNodeSync(nodeId);
        ensureExpandedCardInSafeArea(nodeId);
        syncVisibleNodeIds();
      };

      if (reducedMotionRef.current) {
        wsCamRef.current.x = tx;
        wsCamRef.current.y = ty;
        wsCamRef.current.zoom = targetZoom;
        wsCamRef.current.vx = 0;
        wsCamRef.current.vy = 0;
        commitExpand();
        if (worldRef.current) {
          worldRef.current.style.transform = `translate(${wsCamRef.current.x}px, ${wsCamRef.current.y}px) scale(${wsCamRef.current.zoom})`;
        }
      } else {
        cameraFlyRef.current = {
          board: "workspace",
          tx,
          ty,
          tz: targetZoom,
          expandNodeId: nodeId,
          onArrived: commitExpand,
        };
      }
    },
    [ensureExpandedCardInSafeArea, setExpandedNodeSync, syncVisibleNodeIds],
  );

  const handleDesktopCardTap = useCallback(
    (id: string, meta: CardClickMeta) => {
      const activeDomSelection =
        typeof window !== "undefined" ? (window.getSelection()?.toString().trim() ?? "") : "";
      const decision = expandStateMachineRef.current.handleCardTap({
        nodeId: id,
        clientX: meta.clientX,
        clientY: meta.clientY,
        timeMs: performance.now(),
        zoom: sanitizeZoom(wsCamRef.current.zoom, 1),
        onTitleArea: meta.onTitleArea,
        hasNonEmptySelection: activeDomSelection.length > 0,
        isEditing: canvasEditingNodeIdRef.current === id,
      });

      if (decision.kind === "expand_now") {
        clearPendingExpandCollapseTimer();
        if (canvasEditingNodeIdRef.current !== null && canvasEditingNodeIdRef.current !== id) {
          exitEditingNode();
        }
        setExpandedNodeSync(id);
        selectedNodeIdRef.current = id;
        setSelectedNodeId(id);
        // v0.8-M2 Sidebar Collaboration Rule:
        // - Card tab already open -> sync card detail smoothly (preserving double-tap window & avoiding redundant fly)
        // - Chat tab open -> NEVER switch away from chat (selected bar updates via selectedNodeId)
        // - Panel closed -> ONLY float-expand in place on canvas
        if (rightPanelRef.current.open && rightPanelRef.current.mode === "card") {
          openRightPanelForNode(id, { preserveExpandTap: true, skipCameraFly: true });
        }
        ensureExpandedCardInSafeArea(id);
        return;
      }

      if (decision.kind === "zoom_and_expand") {
        clearPendingExpandCollapseTimer();
        if (canvasEditingNodeIdRef.current !== null && canvasEditingNodeIdRef.current !== id) {
          exitEditingNode();
        }
        if (expandedNodeIdRef.current !== null) {
          setExpandedNodeSync(null);
        }
        selectedNodeIdRef.current = id;
        setSelectedNodeId(id);
        if (rightPanelRef.current.open && rightPanelRef.current.mode === "card") {
          openRightPanelForNode(id, { preserveExpandTap: true, skipCameraFly: true });
        }
        flyZoomAndExpandNode(id, decision.targetZoom);
        return;
      }

      if (decision.kind === "arm_collapse") {
        if (expandCollapseTimerRef.current !== null) {
          window.clearTimeout(expandCollapseTimerRef.current);
        }
        expandCollapseTimerRef.current = window.setTimeout(() => {
          expandCollapseTimerRef.current = null;
          if (expandStateMachineRef.current.commitPendingCollapse(id)) {
            setExpandedNodeSync(null);
          }
        }, decision.delayMs);
        return;
      }

      if (decision.kind === "enter_edit") {
        clearPendingExpandCollapseTimer();
        const wsId = activeWorkspaceIdRef.current;
        const targetNode = wsId
          ? workspaceContentRef.current[wsId]?.nodes.find(
              (n) => n.id === id && n.deletedAt === null,
            )
          : undefined;
        if (!targetNode || isNodeActivelyStreaming(targetNode)) {
          return;
        }
        setExpandedNodeSync(id);
        enterEditingNode(id);
      }
    },
    [
      clearPendingExpandCollapseTimer,
      ensureExpandedCardInSafeArea,
      enterEditingNode,
      exitEditingNode,
      flyZoomAndExpandNode,
      isNodeActivelyStreaming,
      openRightPanelForNode,
      setExpandedNodeSync,
    ],
  );
  handleDesktopCardTapRef.current = handleDesktopCardTap;

  const handleCardClick = useCallback(
    (id: string, meta?: CardClickMeta) => {
      const suppressed = suppressNextCardClickRef.current;
      if (suppressed && suppressed.nodeId === id) {
        suppressNextCardClickRef.current = null;
        if (performance.now() <= suppressed.expiresAtMs) {
          return;
        }
      }
      // Mobile < 768px: preserve v0.5 bottom sheet interaction (zero canvas floating expand)
      if (isMobileViewportRef.current) {
        openRightPanelForNode(id);
        return;
      }
      handleDesktopCardTap(id, meta ?? { clientX: 0, clientY: 0, onTitleArea: false });
    },
    [handleDesktopCardTap, openRightPanelForNode],
  );

  const handleExitEditNode = useCallback(
    (nodeId: string) => {
      if (canvasEditingNodeIdRef.current === nodeId) {
        exitEditingNode();
      }
    },
    [exitEditingNode],
  );

  const handleCardHoverChange = useCallback(
    (id: string, hovered: boolean) => {
      if (hovered) hoveredCardIdsRef.current.add(id);
      else hoveredCardIdsRef.current.delete(id);
      syncFrozenCards(performance.now());
    },
    [syncFrozenCards],
  );

  const handleCardFocusChange = useCallback(
    (id: string, focused: boolean) => {
      if (focused) focusedCardIdsRef.current.add(id);
      else focusedCardIdsRef.current.delete(id);
      syncFrozenCards(performance.now());
    },
    [syncFrozenCards],
  );

  const handleHighlightEdge = useCallback((targetId: string | null) => {
    highlightedEdgeTargetRef.current = targetId;
  }, []);

  const handleCardMenuOpenChange = useCallback((nodeId: string, open: boolean) => {
    if (open) {
      openCardMenuIdsRef.current.add(nodeId);
    } else {
      openCardMenuIdsRef.current.delete(nodeId);
    }
  }, []);

  // ===== v0.5-M1 Multi-Touch Gesture Engine (STRICT pointerType === "touch" Isolation) =====
  // Desktop mouse, pen, and trackpad wheel NEVER enter this pipeline.
  useEffect(() => {
    const suppressTrailingTouchClick = (
      x: number,
      y: number,
      now: number,
      clearStartCard: boolean,
    ) => {
      suppressNextClickRef.current = {
        x,
        y,
        expiresAtMs: now + 350,
      };
      const startCard = touchStartCardRef.current;
      if (startCard?.board === "workspace") {
        armSuppressNextCardClick(startCard.cardId, 350);
      }
      if (clearStartCard) {
        touchStartCardRef.current = null;
      }
    };

    const commitTouchDrag = () => {
      const drag = touchCardDragRef.current;
      touchCardDragRef.current = null;
      clearTouchLiftedVisual();
      if (!drag) return;

      if (drag.board === "workspace") {
        const el = cardElementsRef.current.get(drag.cardId);
        el?.classList.remove("is-dragging", "is-touch-lifted");
        const committed = drag.startedPhysics
          ? wsPhysicsRef.current.endDrag(true)
          : { x: drag.currentWorldX, y: drag.currentWorldY };
        const wsId = activeWorkspaceIdRef.current;
        if (el) {
          el.style.transform = "";
        }
        if (committed && wsId) {
          if (el) {
            el.style.left = `${committed.x}px`;
            el.style.top = `${committed.y}px`;
          }
          const bundle = workspaceContentRef.current[wsId];
          const targetNode = bundle?.nodes.find((node) => node.id === drag.cardId);
          if (bundle && targetNode) {
            markNodePinned(wsId, drag.cardId);
            const movedStamp = Date.now();
            const dx = committed.x - targetNode.x;
            const dy = committed.y - targetNode.y;
            const collapsedHiddenIds =
              subtreeCollapseRef.current.workspaceId === wsId &&
              subtreeCollapseRef.current.isNodeCollapsed(drag.cardId)
                ? computeSubtreeCollapseState(bundle.nodes, bundle.edges, new Set([drag.cardId]))
                    .hiddenNodeIds
                : null;
            const movedNodesToPersist: CanvasNode[] = [];
            const nextNodes = bundle.nodes.map((node) => {
              if (node.id === drag.cardId) {
                const movedNode: CanvasNode = {
                  ...node,
                  x: committed.x,
                  y: committed.y,
                  updatedAt: movedStamp,
                };
                movedNodesToPersist.push(movedNode);
                return movedNode;
              }
              if (collapsedHiddenIds?.has(node.id) && node.deletedAt === null) {
                const shiftedChild: CanvasNode = {
                  ...node,
                  x: node.x + dx,
                  y: node.y + dy,
                  updatedAt: movedStamp,
                };
                movedNodesToPersist.push(shiftedChild);
                return shiftedChild;
              }
              return node;
            });
            localMutationSeqRef.current += 1;
            workspaceContentRef.current = {
              ...workspaceContentRef.current,
              [wsId]: {
                ...bundle,
                nodes: nextNodes,
              },
            };
            setWorkspaceContent((prev) => {
              const cur = prev[wsId];
              if (!cur) return prev;
              return {
                ...prev,
                [wsId]: {
                  ...cur,
                  nodes: cur.nodes.map((node) => {
                    if (node.id === drag.cardId) {
                      return { ...node, x: committed.x, y: committed.y, updatedAt: movedStamp };
                    }
                    if (collapsedHiddenIds?.has(node.id) && node.deletedAt === null) {
                      return { ...node, x: node.x + dx, y: node.y + dy, updatedAt: movedStamp };
                    }
                    return node;
                  }),
                },
              };
            });
            for (const moved of movedNodesToPersist) {
              if (transientNewNodeIdRef.current !== moved.id) {
                void persistNodeToStorage(
                  moved,
                  isNodeActivelyStreaming(moved) ? { skipOutbox: true } : undefined,
                );
              }
            }
          }
        }
        void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
        return;
      }

      // Atlas doc card commit with collision-free slot resolution
      const el = docCardElementsRef.current.get(drag.cardId);
      if (el) {
        el.classList.remove("is-dragging", "is-touch-lifted");
        el.style.transform = "";
      }
      const targetWs = workspacesRef.current.find((ws) => ws.id === drag.cardId);
      if (!targetWs) {
        void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
        return;
      }
      const { minWidth: fallbackDocWidth } = computeAtlasDocWidthBounds(fontScaleRef.current);
      const size = docCardSizesRef.current.get(targetWs.id);
      const w = size?.width ?? fallbackDocWidth;
      const h = size?.height ?? estimateDocCardHeight(targetWs.summary);
      const others = workspacesRef.current.map((ws) => {
        const s = docCardSizesRef.current.get(ws.id);
        return {
          id: ws.id,
          x: ws.x,
          y: ws.y,
          w: s?.width ?? fallbackDocWidth,
          h: s?.height ?? estimateDocCardHeight(ws.summary),
        };
      });
      const resolvedPos = findOpenAtlasSlot(
        drag.currentWorldX,
        drag.currentWorldY,
        w,
        h,
        others,
        targetWs.id,
        ATLAS_MIN_CARD_GAP_PX,
      );
      if (el) {
        el.style.left = `${resolvedPos.x}px`;
        el.style.top = `${resolvedPos.y}px`;
      }
      if (
        !reducedMotionRef.current &&
        Math.hypot(resolvedPos.x - drag.currentWorldX, resolvedPos.y - drag.currentWorldY) > 1
      ) {
        docCardGlideRef.current.set(targetWs.id, {
          x: drag.currentWorldX,
          y: drag.currentWorldY,
          vx: 0,
          vy: 0,
          tx: resolvedPos.x,
          ty: resolvedPos.y,
        });
      }
      const updatedAt = Date.now();
      const updatedWs: Workspace = {
        ...targetWs,
        x: resolvedPos.x,
        y: resolvedPos.y,
        updatedAt,
      };
      localMutationSeqRef.current += 1;
      setWorkspaces((prev) =>
        prev.map((ws) =>
          ws.id === drag.cardId ? { ...ws, x: resolvedPos.x, y: resolvedPos.y, updatedAt } : ws,
        ),
      );
      void persistWorkspaceToStorage(updatedWs);
      void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
    };

    const onTouchPointerDown = (e: globalThis.PointerEvent) => {
      if (e.pointerType !== "touch") {
        return;
      }

      const targetEl = e.target instanceof Element ? e.target : null;

      // P2-4: Dismiss floating touch action bar when tapping outside it (including HUD buttons/overlays)
      if (
        longPressActionTargetRef.current !== null &&
        !targetEl?.closest("[data-touch-action-bar]")
      ) {
        clearLongPressActionTarget();
      }

      // Let interactive overlays, HUD buttons, drawers, modals, disconnect ×, and touch bars handle their own taps
      if (
        targetEl?.closest(
          ".hud, .popover-menu, .drawer, .lab-panel, .selection-bar, .edge-undo-pill, .search-bar, .edge-disconnect-btn, [data-ui-overlay], [data-right-panel-resize], .unified-panel, [data-touch-connect-banner], [data-touch-action-bar]",
        )
      ) {
        return;
      }

      if (settingsTabRef.current !== null || authGateVisibleRef.current || searchOpenRef.current) {
        return;
      }

      if (dockMenuOpenRef.current) {
        setDockMenuOpen(false);
      }

      const mode = portalRef.current.getMode();
      const board: "atlas" | "workspace" | null =
        mode === "atlas" ? "atlas" : mode === "workspace" ? "workspace" : null;
      if (!board) {
        return;
      }

      // P2-5: Recover cleanly from any missed pointerup/pointercancel when a fresh primary touch begins
      if (e.isPrimary && touchCtrlRef.current.isActive()) {
        cancelAllTouches();
      }

      const activeCountBefore = touchCtrlRef.current.getSnapshot().activePointerCount;

      if (activeCountBefore === 0) {
        // Floating left sidebar consumes blank canvas touch first
        if (
          leftSidebarOpenRef.current &&
          !leftSidebarPinnedRef.current &&
          !targetEl?.closest(".doc-card, .card")
        ) {
          e.stopPropagation();
          floatingSidebarDismissedAtRef.current = performance.now();
          setLeftSidebarVisibility(false);
          return;
        }

        // Let native buttons / quick-delete / active editing inputs & CM6 editors work untouched on 1st finger
        const cardEl =
          board === "atlas"
            ? targetEl?.closest<HTMLElement>(".doc-card[data-workspace-id]")
            : targetEl?.closest<HTMLElement>(".card[data-node-id]");
        const cardId =
          board === "atlas"
            ? (cardEl?.getAttribute("data-workspace-id") ?? null)
            : (cardEl?.getAttribute("data-node-id") ?? null);
        const isEditingThisCard =
          cardId !== null &&
          (board === "atlas"
            ? editingAtlasSummaryIdRef.current === cardId
            : canvasEditingNodeIdRef.current === cardId);

        if (
          targetEl?.closest(
            ".card-quick-delete, [data-card-quick-delete], [data-node-control], [data-subtree-toggle], .doc-card.is-creating, .doc-card.is-editing, .cm-editor",
          ) ||
          isEditingThisCard ||
          isNonDraggableControlTarget(targetEl, isEditingThisCard)
        ) {
          return;
        }

        touchBoardRef.current = board;
        touchStartCardRef.current = cardId ? { board, cardId } : null;
        cameraFlyRef.current = null;
        pendingSearchJumpRef.current = null;
        pendingAtlasJumpRef.current = null;
        // Stop propagation so desktop card onPointerDown (onSelect / onDragStart) never runs prematurely on touch
        e.stopPropagation();

        const now = performance.now();
        const result = touchCtrlRef.current.pointerDown({
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          timeMs: now,
          cardId,
        });

        if (result.type === "pan_start") {
          const cam = board === "atlas" ? atlasCamRef.current : wsCamRef.current;
          cam.vx = 0;
          cam.vy = 0;
        } else if (result.type === "card_pending") {
          clearTouchLongPressTimer();
          const pendingBoard = board;
          const pendingCardId = result.cardId;
          touchLongPressTimerRef.current = window.setTimeout(() => {
            touchLongPressTimerRef.current = null;
            const lift = touchCtrlRef.current.triggerLongPress();
            if (lift.type !== "card_lifted") {
              return;
            }
            const map =
              pendingBoard === "atlas" ? docCardElementsRef.current : cardElementsRef.current;
            const liftedEl = map.get(lift.cardId);
            if (liftedEl) {
              liftedEl.classList.add("is-touch-lifted");
              liftedEl.dataset.touchLifted = "true";
            }
            touchLiftedCardRef.current = { board: pendingBoard, cardId: lift.cardId };
            navigator.vibrate?.(10);

            // Snapshot initial world coordinates once so subsequent drag frames do ZERO DOM reads
            if (pendingBoard === "workspace") {
              const wsId = activeWorkspaceIdRef.current;
              const node = wsId
                ? workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === pendingCardId)
                : undefined;
              if (node) {
                touchCardDragRef.current = {
                  board: "workspace",
                  cardId: pendingCardId,
                  startWorldX: node.x,
                  startWorldY: node.y,
                  currentWorldX: node.x,
                  currentWorldY: node.y,
                  currentDx: 0,
                  currentDy: 0,
                  moved: false,
                  startedPhysics: false,
                };
              }
            } else {
              const ws = workspacesRef.current.find((w) => w.id === pendingCardId);
              if (ws) {
                docCardGlideRef.current.delete(ws.id);
                touchCardDragRef.current = {
                  board: "atlas",
                  cardId: pendingCardId,
                  startWorldX: ws.x,
                  startWorldY: ws.y,
                  currentWorldX: ws.x,
                  currentWorldY: ws.y,
                  currentDx: 0,
                  currentDy: 0,
                  moved: false,
                  startedPhysics: false,
                };
              }
            }
          }, result.scheduleLongPressMs);
        }
        return;
      }

      // 2nd+ finger landing ANYWHERE on stage enters two-finger midpoint pinch zoom!
      e.stopPropagation();
      const activeBoard = touchBoardRef.current ?? board;
      touchBoardRef.current = activeBoard;
      const now = performance.now();
      const result = touchCtrlRef.current.pointerDown({
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        timeMs: now,
        cardId: null,
      });

      if (result.type === "pinch_start") {
        clearHoveredEdgeOverlay();
        if (result.cancelLongPress) {
          clearTouchLongPressTimer();
        }
        if (result.rollbackCardId !== null) {
          rollbackTouchDrag();
        } else {
          clearTouchLiftedVisual();
        }
        const cam = activeBoard === "atlas" ? atlasCamRef.current : wsCamRef.current;
        cam.vx = 0;
        cam.vy = 0;
        cameraFlyRef.current = null;
      }
    };

    const onTouchPointerMove = (e: globalThis.PointerEvent) => {
      if (e.pointerType !== "touch" || !touchCtrlRef.current.isActive()) {
        return;
      }
      const board = touchBoardRef.current;
      if (!board) {
        return;
      }
      const now = performance.now();
      const result = touchCtrlRef.current.pointerMove({
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        timeMs: now,
      });

      if (result.type === "pan_move") {
        if (result.cancelLongPress) {
          clearTouchLongPressTimer();
        }
        if (board === "workspace") {
          lastUserCanvasInteractionAtRef.current = Date.now();
        }
        const cam = board === "atlas" ? atlasCamRef.current : wsCamRef.current;
        cam.x += result.dx;
        cam.y += result.dy;
        cam.vx = 0;
        cam.vy = 0;
        movingUntilMsRef.current = now + 150;
        return;
      }

      if (result.type === "pinch_move") {
        lastWheelAtMsRef.current = now;
        movingUntilMsRef.current = now + 150;
        if (board === "atlas") {
          const atlasRes = diveCtrlRef.current.applyPinchZoom(
            atlasCamRef.current,
            result.step.prevMid.x,
            result.step.prevMid.y,
            result.step.scaleFactor,
            getAtlasCardRects(),
            now,
          );
          atlasCamRef.current.x += result.step.dx;
          atlasCamRef.current.y += result.step.dy;
          atlasCamRef.current.vx = 0;
          atlasCamRef.current.vy = 0;
          if (atlasRes.committedCardId) {
            cancelAllTouches();
            enterWorkspace(atlasRes.committedCardId, { zoomed: true });
          }
        } else {
          lastUserCanvasInteractionAtRef.current = Date.now();
          applyPinchCameraStep(
            wsCamRef.current,
            result.step,
            MOTION_TOKENS.lod.wsMinZoom,
            MOTION_TOKENS.lod.wsMaxZoom,
          );
        }
        return;
      }

      if (result.type === "card_drag_start" || result.type === "card_drag_move") {
        const drag = touchCardDragRef.current;
        if (!drag || drag.cardId !== result.cardId) {
          return;
        }
        if (result.type === "card_drag_start") {
          if (drag.board === "workspace") {
            clearGrowingStateForNode(drag.cardId);
          }
          clearHoveredEdgeOverlay();
          if (connectingFromRef.current) {
            clearTouchConnectMode();
          }
        }
        const cam = board === "atlas" ? atlasCamRef.current : wsCamRef.current;
        const z = sanitizeZoom(cam.zoom, 1);
        const dxWorld = result.dx / z;
        const dyWorld = result.dy / z;
        const nextX = drag.startWorldX + dxWorld;
        const nextY = drag.startWorldY + dyWorld;
        drag.currentWorldX = nextX;
        drag.currentWorldY = nextY;
        drag.currentDx = dxWorld;
        drag.currentDy = dyWorld;
        drag.moved = true;

        if (board === "workspace") {
          lastUserCanvasInteractionAtRef.current = Date.now();
          const el = cardElementsRef.current.get(drag.cardId);
          if (result.type === "card_drag_start" && !drag.startedPhysics) {
            dismissSpatialZoneHighlightsEarly();
            clearSpatialGlideNow();
            wsPhysicsRef.current.beginDrag(drag.cardId);
            drag.startedPhysics = true;
            el?.classList.add("is-dragging");
          }
          wsPhysicsRef.current.moveDrag(drag.cardId, nextX, nextY);
          if (el) {
            el.style.transform = `translate3d(${dxWorld.toFixed(2)}px, ${dyWorld.toFixed(2)}px, 0) scale(1.03)`;
          }
        } else {
          const el = docCardElementsRef.current.get(drag.cardId);
          if (el) {
            el.classList.add("is-dragging");
            el.style.transform = `translate3d(${dxWorld.toFixed(2)}px, ${dyWorld.toFixed(2)}px, 0) scale(1.03)`;
          }
        }
      }
    };

    const onTouchPointerUp = (e: globalThis.PointerEvent) => {
      if (e.pointerType !== "touch" || !touchCtrlRef.current.isActive()) {
        return;
      }
      const board = touchBoardRef.current;
      const now = performance.now();
      const result = touchCtrlRef.current.pointerUp({
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        timeMs: now,
      });

      if (result.type === "pinch_release_settle") {
        if (board) {
          const cam = board === "atlas" ? atlasCamRef.current : wsCamRef.current;
          cam.vx = 0;
          cam.vy = 0;
        }
        suppressTrailingTouchClick(e.clientX, e.clientY, now, false);
        return;
      }

      if (result.type === "card_tap") {
        clearTouchLongPressTimer();
        clearHoveredEdgeOverlay();
        touchBoardRef.current = null;
        touchStartCardRef.current = null;
        suppressNextClickRef.current = {
          x: result.x,
          y: result.y,
          expiresAtMs: now + 350,
        };
        if (result.isDoubleTap) {
          suppressNextDblClickUntilMsRef.current = now + 350;
        }

        // P2-3: Resolve tap-to-connect target on card_tap so users can pan & pinch-zoom freely while connecting
        const activeConnect = connectingFromRef.current;
        if (activeConnect && board && activeConnect.board === board) {
          if (board === "workspace") {
            armSuppressNextCardClick(result.cardId, 350);
          }
          if (result.cardId !== activeConnect.id) {
            const created = completeMagneticLink(board, activeConnect.id, result.cardId);
            if (created) {
              navigator.vibrate?.(10);
            }
          }
          clearTouchConnectMode();
          return;
        }

        if (board === "atlas") {
          // 0ms immediate portal dive on touch tap (bypasses desktop 220ms delay!)
          cancelAtlasPendingClick();
          if (portalRef.current.getMode() === "atlas") {
            enterWorkspace(result.cardId);
          }
        } else if (board === "workspace") {
          // 0ms immediate select & open/switch UnifiedRightPanel (double-tap enters edit for note-like cards)
          armSuppressNextCardClick(result.cardId, 350);
          if (result.isDoubleTap) {
            suppressNextDblClickUntilMsRef.current = now + 350;
            openRightPanelForNode(result.cardId, { forceTab: "detail", mobileSnap: "full" });
            const wsId = activeWorkspaceIdRef.current;
            const tappedNode = wsId
              ? workspaceContentRef.current[wsId]?.nodes.find(
                  (n) => n.id === result.cardId && n.deletedAt === null,
                )
              : undefined;
            if (tappedNode && isNoteLikeKind(tappedNode.kind)) {
              handleChangeDetailEditing("user");
            }
          } else if (rightPanelRef.current.open && rightPanelRef.current.mode === "chat") {
            selectedNodeIdRef.current = result.cardId;
            setSelectedNodeId(result.cardId);
          } else {
            openRightPanelForNode(result.cardId);
          }
        }
        return;
      }

      if (result.type === "card_longpress_action") {
        clearTouchLiftedVisual();
        clearHoveredEdgeOverlay();
        if (connectingFromRef.current) {
          clearTouchConnectMode();
        }
        touchCardDragRef.current = null;
        void cloudRuntimeControlsRef.current?.flushDeferredHydration().catch(() => {});
        touchBoardRef.current = null;
        suppressTrailingTouchClick(result.x, result.y, now, true);
        if (board === "workspace") {
          armSuppressNextCardClick(result.cardId, 350);
        }
        if (board) {
          const target = { board, id: result.cardId, x: result.x, y: result.y } as const;
          longPressActionTargetRef.current = target;
          setLongPressActionTarget(target);
        }
        return;
      }

      if (result.type === "card_drag_commit") {
        touchBoardRef.current = null;
        suppressTrailingTouchClick(result.clientX, result.clientY, now, true);
        if (board === "workspace") {
          armSuppressNextCardClick(result.cardId, 350);
        }
        commitTouchDrag();
        return;
      }

      if (result.type === "pan_end") {
        touchBoardRef.current = null;
        suppressTrailingTouchClick(e.clientX, e.clientY, now, true);
        if (board) {
          const vel = computeReleaseVelocity(result.history, now, reducedMotionRef.current);
          const cam = board === "atlas" ? atlasCamRef.current : wsCamRef.current;
          cam.vx = vel.x;
          cam.vy = vel.y;
          if (board === "workspace") {
            syncVisibleNodeIds();
          }
        }
        return;
      }

      if (result.type === "blank_tap") {
        touchBoardRef.current = null;
        touchStartCardRef.current = null;
        if (!board) return;

        // P2-3: Blank tap cancels active tap-to-connect mode cleanly
        if (connectingFromRef.current && connectingFromRef.current.board === board) {
          clearTouchConnectMode();
          return;
        }

        const routedList =
          board === "atlas" ? routedAtlasEdgesRef.current : routedWsEdgesRef.current;

        // R3 P2-2: If a touch-selected edge's × button is currently visible, hit-test its
        // offset 32px touch position (44×44px target = 22px radius) BEFORE curve selection so
        // tapping the offset touch × disconnects while tapping the label pill at mid never does.
        if (selectedEdgeRef.current?.board === board && selectedEdgeTouchModeRef.current) {
          const selId = selectedEdgeRef.current.edgeId;
          const selRouted = routedList.find((r) => r.id === selId);
          const selMid =
            selRouted?.mid ??
            (hoveredEdgeRef.current?.board === board && hoveredEdgeRef.current.edgeId === selId
              ? hoveredEdgeRef.current.mid
              : null);
          if (selMid) {
            const touchBtnPos = resolveEdgeDisconnectBtnPos(board, selId, selMid, true);
            if (Math.hypot(result.x - touchBtnPos[0], result.y - touchBtnPos[1]) <= 22) {
              disconnectEdge(board, selId, selMid);
              return;
            }
          }
        }

        const edgeHit = hitTestTouchEdge(
          routedList,
          result.x,
          result.y,
          TOUCH_GESTURE_METRICS.edgeTapHitPx,
        );
        if (edgeHit) {
          selectedEdgeRef.current = { board, edgeId: edgeHit.id };
          selectedEdgeTouchModeRef.current = true;
          setSelectedEdgeActive(true);
          const btnPos = resolveEdgeDisconnectBtnPos(board, edgeHit.id, edgeHit.mid, true);
          hoveredEdgeRef.current = {
            board,
            edgeId: edgeHit.id,
            mid: edgeHit.mid,
            buttonPos: btnPos,
            lastSeenMs: now,
          };
          if (edgeDisconnectBtnRef.current) {
            edgeDisconnectBtnRef.current.style.display = "block";
            edgeDisconnectBtnRef.current.style.left = `${btnPos[0]}px`;
            edgeDisconnectBtnRef.current.style.top = `${btnPos[1]}px`;
            edgeDisconnectBtnRef.current.classList.add("is-touch-mode");
            edgeDisconnectBtnRef.current.classList.remove("is-hovered");
          }
          if (touchSelectedEdgeTimerRef.current !== null) {
            window.clearTimeout(touchSelectedEdgeTimerRef.current);
          }
          touchSelectedEdgeTimerRef.current = window.setTimeout(() => {
            touchSelectedEdgeTimerRef.current = null;
            if (selectedEdgeTouchModeRef.current) {
              clearHoveredEdgeOverlay();
            }
          }, 4_000);
          return;
        }

        clearHoveredEdgeOverlay();

        // P1-6: Double-tap blank canvas spawns a new workspace card or Atlas workspace draft
        if (result.isDoubleTap) {
          suppressNextDblClickUntilMsRef.current = now + 350;
          if (board === "workspace") {
            spawnWorkspaceCardAtScreenPoint(result.x, result.y);
          } else {
            spawnAtlasDraftAtScreenPoint(result.x, result.y);
          }
          return;
        }

        if (board === "workspace") {
          lastUserCanvasInteractionAtRef.current = Date.now();
          if (canvasEditingNodeIdRef.current !== null) {
            exitEditingNode();
          }
          if (rightPanelRef.current.open && rightPanelRef.current.mode === "card") {
            closeRightPanel();
          }
          selectedNodeIdRef.current = null;
          setSelectedNodeId(null);
          clearActiveSelection(now);
        }
        return;
      }

      if (result.type === "idle") {
        touchBoardRef.current = null;
        suppressTrailingTouchClick(e.clientX, e.clientY, now, true);
      }
    };

    const onTouchPointerCancel = (e: globalThis.PointerEvent) => {
      if (e.pointerType !== "touch") {
        return;
      }
      cancelAllTouches();
    };

    const onWindowBlur = () => {
      if (touchCtrlRef.current.isActive()) {
        cancelAllTouches();
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden" && touchCtrlRef.current.isActive()) {
        cancelAllTouches();
      }
    };

    document.addEventListener("pointerdown", onTouchPointerDown, true);
    document.addEventListener("pointermove", onTouchPointerMove, true);
    document.addEventListener("pointerup", onTouchPointerUp, true);
    document.addEventListener("pointercancel", onTouchPointerCancel, true);
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelAllTouches();
      document.removeEventListener("pointerdown", onTouchPointerDown, true);
      document.removeEventListener("pointermove", onTouchPointerMove, true);
      document.removeEventListener("pointerup", onTouchPointerUp, true);
      document.removeEventListener("pointercancel", onTouchPointerCancel, true);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [
    armSuppressNextCardClick,
    cancelAllTouches,
    cancelAtlasPendingClick,
    clearActiveSelection,
    clearGrowingStateForNode,
    clearHoveredEdgeOverlay,
    clearLongPressActionTarget,
    clearSpatialGlideNow,
    clearTouchConnectMode,
    clearTouchLiftedVisual,
    clearTouchLongPressTimer,
    closeRightPanel,
    completeMagneticLink,
    disconnectEdge,
    dismissSpatialZoneHighlightsEarly,
    enterWorkspace,
    exitEditingNode,
    getAtlasCardRects,
    handleChangeDetailEditing,
    isNodeActivelyStreaming,
    markNodePinned,
    openRightPanelForNode,
    persistNodeToStorage,
    persistWorkspaceToStorage,
    resolveEdgeDisconnectBtnPos,
    rollbackTouchDrag,
    setLeftSidebarVisibility,
    spawnAtlasDraftAtScreenPoint,
    spawnWorkspaceCardAtScreenPoint,
    syncVisibleNodeIds,
  ]);

  const cacheDocCardChildren = useCallback((wsId: string, element: HTMLDivElement) => {
    docCardChildElsRef.current.set(wsId, {
      frameEl: element.querySelector<HTMLElement>(".doc-card__frame"),
      inkEl: element.querySelector<HTMLElement>(".doc-card__ink"),
      titleEl: element.querySelector<HTMLElement>(".doc-card__title"),
      summaryEl: element.querySelector<HTMLElement>(".doc-card__summary"),
      metaEl: element.querySelector<HTMLElement>(".doc-card__meta"),
      pgEl: element.querySelector<HTMLElement>(".doc-card__progress"),
    });
  }, []);

  const handleRegisterDocCard = useCallback(
    (wsId: string, element: HTMLDivElement | null) => {
      const prevEl = docCardElementsRef.current.get(wsId);
      if (prevEl && prevEl !== element) {
        resizeObserverRef.current?.unobserve(prevEl);
      }
      if (element) {
        if (prevEl !== element) {
          docCardElementsRef.current.set(wsId, element);
          resizeObserverRef.current?.observe(element);
        }
        cacheDocCardChildren(wsId, element);
        measureDocCardLayout(wsId, element);
      } else {
        docCardElementsRef.current.delete(wsId);
        docCardChildElsRef.current.delete(wsId);
        docCardSizesRef.current.delete(wsId);
      }
    },
    [cacheDocCardChildren, measureDocCardLayout],
  );
  const handleRegisterDocCardRef = useRef(handleRegisterDocCard);
  handleRegisterDocCardRef.current = handleRegisterDocCard;

  const getDocCardRefCallback = useCallback((wsId: string) => {
    let cb = docCardRefCallbacksRef.current.get(wsId);
    if (!cb) {
      cb = (el: HTMLDivElement | null) => {
        handleRegisterDocCardRef.current(wsId, el);
        if (el === null) {
          docCardRefCallbacksRef.current.delete(wsId);
        }
      };
      docCardRefCallbacksRef.current.set(wsId, cb);
    }
    return cb;
  }, []);

  useEffect(() => {
    if (!draftWorkspace) {
      discardingDraftWorkspaceRef.current = false;
    }
  }, [draftWorkspace]);

  // Refresh cached Atlas child DOM references and measured heights outside RAF whenever summary presence or edit mode changes
  useLayoutEffect(() => {
    void workspaces;
    void editingAtlasSummaryId;
    for (const [wsId, el] of docCardElementsRef.current.entries()) {
      cacheDocCardChildren(wsId, el);
      measureDocCardLayout(wsId, el);
    }
  }, [cacheDocCardChildren, editingAtlasSummaryId, measureDocCardLayout, workspaces]);

  const handleRegisterElement = useCallback(
    (nodeId: string, element: HTMLDivElement | null) => {
      const prevEl = cardElementsRef.current.get(nodeId);
      if (prevEl && prevEl !== element) {
        resizeObserverRef.current?.unobserve(prevEl);
      }
      if (element) {
        cardElementsRef.current.set(nodeId, element);
        resizeObserverRef.current?.observe(element);
        measureCardLayout(nodeId, element);
        const hlSet = highlightedGroupMemberIdsRef.current;
        element.classList.toggle("is-group-highlighted", Boolean(hlSet?.has(nodeId)));
        element.classList.toggle("is-group-dimmed", hlSet !== null && !hlSet.has(nodeId));
      } else {
        cardElementsRef.current.delete(nodeId);
        cardAnchorsRef.current.delete(nodeId);
      }
    },
    [measureCardLayout],
  );

  // PR #2 P2 #2: Memoize anchorsByParentId strictly on actual sourceSelection signature so
  // streaming delta ticks (every 45ms / SSE chunk) NEVER rebuild the Map or re-trigger anchor layout reads.
  const currentNodesRef = useRef(currentBundle.nodes);
  currentNodesRef.current = currentBundle.nodes;
  let anchorSignature = "";
  for (const node of currentBundle.nodes) {
    if (isNoteLikeKind(node.kind) && node.sourceSelection) {
      const s = node.sourceSelection;
      anchorSignature += `${node.id}\u001f${s.sourceNodeId}\u001f${s.startOffset}\u001f${s.endOffset}\u001f${s.anchorIndex ?? ""}\u001f${s.quote}\u001e`;
    }
  }

  const prevAnchorsCacheRef = useRef<Map<string, AnchorLinkTarget[]>>(new Map());
  const anchorsByParentId = useMemo(() => {
    void anchorSignature;
    const rawMap = new Map<string, AnchorLinkTarget[]>();
    for (const node of currentNodesRef.current) {
      if (isNoteLikeKind(node.kind) && node.sourceSelection) {
        if (node.sourceSelection.startOffset === 0 && node.sourceSelection.endOffset === 0) {
          continue;
        }
        const list = rawMap.get(node.sourceSelection.sourceNodeId) ?? [];
        list.push({
          targetNodeId: node.id,
          quote: node.sourceSelection.quote,
          startOffset: node.sourceSelection.startOffset,
          endOffset: node.sourceSelection.endOffset,
          anchorIndex: node.sourceSelection.anchorIndex ?? list.length + 1,
        });
        rawMap.set(node.sourceSelection.sourceNodeId, list);
      }
    }

    const stableMap = new Map<string, AnchorLinkTarget[]>();
    for (const [parentId, list] of rawMap.entries()) {
      const prev = prevAnchorsCacheRef.current.get(parentId);
      const same =
        prev !== undefined &&
        prev.length === list.length &&
        prev.every((item, idx) => {
          const next = list[idx];
          return (
            next !== undefined &&
            item.targetNodeId === next.targetNodeId &&
            item.quote === next.quote &&
            item.startOffset === next.startOffset &&
            item.endOffset === next.endOffset &&
            item.anchorIndex === next.anchorIndex
          );
        });
      stableMap.set(parentId, same ? prev : list);
    }
    prevAnchorsCacheRef.current = stableMap;
    return stableMap;
  }, [anchorSignature]);

  // Refresh cached anchor vertical positions whenever anchor targets change (outside RAF)
  useEffect(() => {
    for (const [parentId] of anchorsByParentId.entries()) {
      const el = cardElementsRef.current.get(parentId);
      if (el) {
        measureCardLayout(parentId, el);
      }
    }
  }, [anchorsByParentId, measureCardLayout]);

  // Spatial-order sorted Atlas document cards
  const sortedAtlasTopics = useMemo(() => {
    return [...workspaces].sort((a, b) => a.y - b.y || a.x - b.x);
  }, [workspaces]);

  // Memoized flattened node list across all workspaces for SearchBar index
  const allWorkspaceNodes = useMemo(() => {
    const out: CanvasNode[] = [];
    for (const bundle of Object.values(workspaceContent)) {
      for (const node of bundle.nodes) {
        out.push(node);
      }
    }
    return out;
  }, [workspaceContent]);

  // Topology-only memo for LeftGroupSidebar groups (ZERO recomputation on card drags or AI streaming deltas!)
  const currentEdgesRef = useRef(currentBundle.edges);
  currentEdgesRef.current = currentBundle.edges;
  let groupTopologySignature = `${activeWorkspaceId ?? ""}\u001d`;
  for (const node of currentBundle.nodes) {
    const promptPart = isNoteLikeKind(node.kind) ? (node.prompt ?? "") : "";
    groupTopologySignature += `${node.id}\u001f${node.kind}\u001f${node.isRoot ? "1" : "0"}\u001f${node.title}\u001f${promptPart}\u001f${node.createdAt}\u001f${node.deletedAt ?? ""}\u001e`;
  }
  groupTopologySignature += "\u001d";
  for (const edge of currentBundle.edges) {
    groupTopologySignature += `${edge.id}\u001f${edge.sourceNodeId}\u001f${edge.targetNodeId}\u001f${edge.kind}\u001f${edge.deletedAt ?? ""}\u001e`;
  }
  const derivedWorkspaceGroups = useMemo(() => {
    void groupTopologySignature;
    return deriveWorkspaceGroups({
      nodes: currentNodesRef.current,
      edges: currentEdgesRef.current,
    }).groups;
  }, [groupTopologySignature]);

  const workspaceCardCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [wsId, bundle] of Object.entries(workspaceContent)) {
      counts[wsId] = bundle.nodes.filter((n) => n.deletedAt === null).length;
    }
    return counts;
  }, [workspaceContent]);

  const activeDefaultCardKind: UserVisibleNodeKind = normalizeVisibleNodeKind(
    activeWorkspace?.defaultCardKind ?? "note",
  );

  const panelNode = useMemo(() => {
    if (uiMode !== "workspace" || !rightPanel.open || !rightPanel.nodeId) {
      return null;
    }
    return (
      currentBundle.nodes.find((n) => n.id === rightPanel.nodeId && n.deletedAt === null) ?? null
    );
  }, [currentBundle.nodes, rightPanel.nodeId, rightPanel.open, uiMode]);

  const rightPanelVisible = uiMode === "workspace" && rightPanel.open;

  const selectedWorkspaceNode = useMemo(() => {
    if (uiMode !== "workspace" || !selectedNodeId) {
      return null;
    }
    return currentBundle.nodes.find((n) => n.id === selectedNodeId && n.deletedAt === null) ?? null;
  }, [currentBundle.nodes, selectedNodeId, uiMode]);

  const panelContextCrossLinkNodes = useMemo<readonly IncludedCrossLinkNode[]>(() => {
    if (!panelNode || !isNoteLikeKind(panelNode.kind)) {
      return [];
    }
    return buildPromptMessages(
      { nodes: currentBundle.nodes, edges: currentBundle.edges },
      panelNode.id,
      { includeCrossLinks: true },
    ).includedCrossLinkNodes;
  }, [currentBundle.edges, currentBundle.nodes, panelNode]);

  // ===== v0.6-M3 Brainstorm Chat Sync, Threading, Safe Camera Follow & Actions =====
  const reloadWorkspaceChatMessages = useCallback(
    async (wsId: string) => {
      if (!wsId || clearingLocalDataRef.current) return;
      const seq = ++chatReloadSeqRef.current;
      try {
        const records = await storage.listChatMessages(wsId);
        if (
          clearingLocalDataRef.current ||
          !isMountedRef.current ||
          seq !== chatReloadSeqRef.current
        ) {
          return;
        }
        const sorted = [...records]
          .map((rec) => syncChatMessageRecordToDomain(rec))
          .filter((msg) => msg.deletedAt === null)
          .sort((a, b) =>
            a.createdAt !== b.createdAt
              ? a.createdAt - b.createdAt
              : a.id < b.id
                ? -1
                : a.id > b.id
                  ? 1
                  : 0,
          );
        setChatMessagesByWorkspace((prev) => ({ ...prev, [wsId]: sorted }));
        if (sorted.length > 0) {
          setBrainstormSessionActiveByWs((prev) => (prev[wsId] ? prev : { ...prev, [wsId]: true }));
        }
      } catch {
        // Non-fatal storage read error
      }
    },
    [storage],
  );
  reloadWorkspaceChatMessagesRef.current = reloadWorkspaceChatMessages;

  // Initial load of chat_messages when workspace becomes active
  useEffect(() => {
    if (uiMode === "workspace" && activeWorkspaceId) {
      void reloadWorkspaceChatMessages(activeWorkspaceId);
    }
  }, [activeWorkspaceId, reloadWorkspaceChatMessages, uiMode]);

  const computeSafeWorkspaceViewportRect = useCallback(() => {
    const { width, height } = viewportSizeRef.current;
    const isMobile = isMobileViewportRef.current || width < 768;
    const panelOpen = rightPanelRef.current.open;
    const margin = BRAINSTORM_SAFE_MARGIN_PX;

    if (isMobile) {
      const vvHeight =
        typeof window !== "undefined" &&
        typeof window.visualViewport?.height === "number" &&
        Number.isFinite(window.visualViewport.height) &&
        window.visualViewport.height > 0
          ? window.visualViewport.height
          : height;
      let sat = 0;
      if (typeof window !== "undefined" && typeof document !== "undefined") {
        const parsedSat = Number.parseFloat(
          window.getComputedStyle(document.documentElement).getPropertyValue("--sat"),
        );
        if (Number.isFinite(parsedSat) && parsedSat > 0) {
          sat = parsedSat;
        }
      }
      const kbOpen =
        typeof document !== "undefined" && document.documentElement.dataset.kbOpen === "true";
      const snap = mobileSheetSnapRef.current;
      const isCompact =
        panelOpen && rightPanelRef.current.mode === "chat" && kbOpen && snap !== "full";
      const sheetRatio = !panelOpen ? 0 : isCompact ? 0.45 : snap === "full" ? 0.92 : 0.56;
      const topBarBottom = 48 + sat;
      const rawVisibleBottom = vvHeight * (1 - sheetRatio);
      const top = Math.min(topBarBottom + margin, Math.max(topBarBottom, vvHeight - 48));
      const bottom = Math.min(vvHeight, Math.max(top + 48, rawVisibleBottom - margin));
      const left = Math.min(width / 2 - 24, margin);
      const right = Math.max(left + 48, width - margin);
      return { left, top, right, bottom };
    }

    const leftOffset = leftSidebarOpenRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
    const rightOffset =
      panelOpen && !isMobileViewportRef.current && width >= 768
        ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
          RIGHT_PANEL_EDGE_GAP_PX
        : 0;
    const left = leftOffset + margin;
    const right = Math.max(left + 120, width - rightOffset - margin);
    const top = 52 + margin;
    const bottom = Math.max(top + 120, height - margin);
    return { left, top, right, bottom };
  }, []);

  const findOffscreenAffectedNodes = useCallback(
    (wsId: string, affectedNodeIds: readonly string[]): string[] => {
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle || affectedNodeIds.length === 0) return [];
      const safe = computeSafeWorkspaceViewportRect();
      const cam = wsCamRef.current;
      const offscreen: string[] = [];
      const seen = new Set<string>();
      for (const rawId of affectedNodeIds) {
        if (seen.has(rawId)) continue;
        seen.add(rawId);
        const node = bundle.nodes.find((n) => n.id === rawId && n.deletedAt === null);
        if (!node) continue;
        const h = resolveFullLodNodeHeight(node);
        const topLeft = worldToScreen(cam, node.x, node.y);
        const bottomRight = worldToScreen(cam, node.x + node.width, node.y + h);
        const outside =
          topLeft.x < safe.left ||
          bottomRight.x > safe.right ||
          topLeft.y < safe.top ||
          bottomRight.y > safe.bottom;
        if (outside) {
          offscreen.push(node.id);
        }
      }
      return offscreen;
    },
    [computeSafeWorkspaceViewportRect, resolveFullLodNodeHeight],
  );

  const computeViewportFramingInsets = useCallback(() => {
    const { width, height } = viewportSizeRef.current;
    const isMobile = isMobileViewportRef.current || width < 768;
    const panelOpen = rightPanelRef.current.open;
    if (isMobile) {
      const safe = computeSafeWorkspaceViewportRect();
      return {
        viewportWidth: width,
        viewportHeight: height,
        leftSidebarWidth: Math.max(0, safe.left - BRAINSTORM_SAFE_MARGIN_PX),
        rightPanelWidth: Math.max(0, width - safe.right - BRAINSTORM_SAFE_MARGIN_PX),
        topInset: Math.max(0, safe.top - BRAINSTORM_SAFE_MARGIN_PX),
        bottomInset: Math.max(0, height - safe.bottom - BRAINSTORM_SAFE_MARGIN_PX),
        padding: BRAINSTORM_SAFE_MARGIN_PX,
      };
    }
    const leftSidebarWidth =
      leftSidebarOpenRef.current && leftSidebarPinnedRef.current ? LEFT_SIDEBAR_RESERVED_PX : 0;
    const rightPanelWidth =
      panelOpen && width >= 768
        ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
          RIGHT_PANEL_EDGE_GAP_PX
        : 0;
    return {
      viewportWidth: width,
      viewportHeight: height,
      leftSidebarWidth,
      rightPanelWidth,
      topInset: 52,
      bottomInset: 44,
      padding: 40,
    };
  }, [computeSafeWorkspaceViewportRect]);

  const applyWorkspaceCameraFrame = useCallback(
    (
      wsId: string,
      target: { readonly tx: number; readonly ty: number; readonly zoom: number },
      ensureNodeIds?: readonly string[],
    ) => {
      if (ensureNodeIds && ensureNodeIds.length > 0) {
        const nextVisible = new Set(visibleNodeIdsRef.current);
        let addedVisible = false;
        const hiddenNow = hiddenNodeIdsRef.current;
        for (const id of ensureNodeIds) {
          if (!hiddenNow.has(id) && !nextVisible.has(id)) {
            nextVisible.add(id);
            addedVisible = true;
          }
        }
        if (addedVisible) {
          visibleNodeIdsRef.current = nextVisible;
          setVisibleNodeIds(nextVisible);
        }
      }

      if (reducedMotionRef.current) {
        cameraFlyRef.current = null;
        wsCamRef.current.x = target.tx;
        wsCamRef.current.y = target.ty;
        wsCamRef.current.zoom = target.zoom;
        wsCamRef.current.vx = 0;
        wsCamRef.current.vy = 0;
        if (worldRef.current) {
          worldRef.current.style.transform = `translate(${target.tx}px, ${target.ty}px) scale(${target.zoom})`;
        }
        syncVisibleNodeIds();
        scheduleCurrentCameraSave("workspace", wsId);
        return;
      }

      cameraFlyRef.current = {
        board: "workspace",
        tx: target.tx,
        ty: target.ty,
        tz: target.zoom,
        onArrived: () => {
          syncVisibleNodeIds();
          scheduleCurrentCameraSave("workspace", wsId);
        },
      };
    },
    [scheduleCurrentCameraSave, syncVisibleNodeIds],
  );

  const flyCameraToFrameBrainstormNodes = useCallback(
    (wsId: string, nodeIds: readonly string[]) => {
      revealNodesInWorkspaceRef.current?.(wsId, nodeIds);
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle || bundle.nodes.length === 0) return;

      const nodeSizes = resolveFullLodNodeSizes(wsId);
      const fontScaleFactor =
        FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
      const hiddenNodeIds =
        wsId === activeWorkspaceIdRef.current ? hiddenNodeIdsRef.current : undefined;
      const framed = computeSmartViewportFrame({
        nodes: bundle.nodes,
        edges: bundle.edges,
        affectedNodeIds: nodeIds,
        nodeSizes,
        hiddenNodeIds,
        minZoom: DEFAULT_BALANCED_TREE_MIN_ZOOM,
        maxZoom: DEFAULT_BALANCED_TREE_MAX_ZOOM,
        fontScaleFactor,
        ...computeViewportFramingInsets(),
      });
      applyWorkspaceCameraFrame(wsId, framed, nodeIds);
    },
    [applyWorkspaceCameraFrame, computeViewportFramingInsets, resolveFullLodNodeSizes],
  );

  const handleBrainstormFollowAfterTurn = useCallback(
    (wsId: string, affectedNodeIds: readonly string[]) => {
      if (wsId !== activeWorkspaceIdRef.current || portalRef.current.getMode() !== "workspace") {
        return;
      }
      if (affectedNodeIds.length === 0) {
        return;
      }

      const userActiveRecently =
        wsPanRef.current !== null ||
        cardDragRef.current !== null ||
        touchCardDragRef.current !== null ||
        touchCtrlRef.current.isActive() ||
        canvasEditingNodeIdRef.current !== null ||
        edgeLinkRef.current !== null ||
        (lastUserCanvasInteractionAtRef.current > 0 &&
          Date.now() - lastUserCanvasInteractionAtRef.current < BRAINSTORM_FOLLOW_IDLE_MS);

      if (!userActiveRecently) {
        if (offscreenPillTimerRef.current !== null) {
          clearTimeout(offscreenPillTimerRef.current);
          offscreenPillTimerRef.current = null;
        }
        setOffscreenChangePill(null);
        const bundle = workspaceContentRef.current[wsId];
        const hiddenNow = hiddenNodeIdsRef.current;
        const visibleActiveNodes = bundle
          ? bundle.nodes.filter((n) => n.deletedAt === null && !hiddenNow.has(n.id))
          : [];
        const affectedSet = new Set(affectedNodeIds);
        const affectedVisibleCount = visibleActiveNodes.filter((n) => affectedSet.has(n.id)).length;
        const totalVisibleCount = visibleActiveNodes.length;
        const isLargeScaleChange =
          totalVisibleCount > 0 && affectedVisibleCount / totalVisibleCount >= 0.5;
        if (isLargeScaleChange) {
          flyCameraToFrameBrainstormNodes(wsId, affectedNodeIds);
          return;
        }
        if (findOffscreenAffectedNodes(wsId, affectedNodeIds).length === 0) {
          return;
        }
        flyCameraToFrameBrainstormNodes(wsId, affectedNodeIds);
        return;
      }

      const offscreenIds = findOffscreenAffectedNodes(wsId, affectedNodeIds);
      if (offscreenIds.length === 0) {
        if (offscreenPillTimerRef.current !== null) {
          clearTimeout(offscreenPillTimerRef.current);
          offscreenPillTimerRef.current = null;
        }
        setOffscreenChangePill(null);
        return;
      }

      // User interacted within last 8s -> NEVER hijack camera! Show monochrome offscreen change pill (8s auto-dismiss)
      setOffscreenChangePill({
        count: offscreenIds.length,
        nodeIds: affectedNodeIds,
        workspaceId: wsId,
      });
      if (offscreenPillTimerRef.current !== null) {
        clearTimeout(offscreenPillTimerRef.current);
      }
      offscreenPillTimerRef.current = setTimeout(() => {
        offscreenPillTimerRef.current = null;
        setOffscreenChangePill(null);
      }, BRAINSTORM_FOLLOW_IDLE_MS);
    },
    [findOffscreenAffectedNodes, flyCameraToFrameBrainstormNodes],
  );
  handleBrainstormFollowAfterTurnRef.current = handleBrainstormFollowAfterTurn;

  const openRightPanelForChat = useCallback(
    (options?: { readonly autoFocus?: boolean }) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      unifiedPanelHandleRef.current?.flush();
      expandStateMachineRef.current.clearLastTap();
      const prev = rightPanelRef.current;
      const nextState: RightPanelState = {
        open: true,
        mode: "chat",
        nodeId: prev.nodeId ?? selectedNodeIdRef.current ?? null,
        activeTab: "detail",
        detailEditing: "none",
      };
      if (isMobileViewportRef.current && !prev.open) {
        mobileSheetSnapRef.current = "half";
        setMobileSheetSnap("half");
      }
      rightPanelRef.current = nextState;
      setRightPanel(nextState);
      savedWorkspacePanelStateRef.current.set(wsId, {
        open: true,
        mode: "chat",
        nodeId: nextState.nodeId,
      });
      persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
      setBrainstormSessionActiveByWs((prevMap) =>
        prevMap[wsId] ? prevMap : { ...prevMap, [wsId]: true },
      );
      if (options?.autoFocus !== false) {
        requestChatAutoFocus(wsId);
      } else {
        clearChatAutoFocus();
      }
      void reloadWorkspaceChatMessages(wsId);
    },
    [clearChatAutoFocus, reloadWorkspaceChatMessages, requestChatAutoFocus],
  );

  const handleChangeRightPanelMode = useCallback(
    (nextMode: RightPanelMode) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      setChatJumpRequest(null);
      expandStateMachineRef.current.clearLastTap();
      const prev = rightPanelRef.current;
      if (prev.open && prev.mode === nextMode) return;
      unifiedPanelHandleRef.current?.flush();
      const targetNodeId =
        nextMode === "card" ? (prev.nodeId ?? selectedNodeIdRef.current ?? null) : prev.nodeId;
      const nextState: RightPanelState = {
        open: true,
        mode: nextMode,
        nodeId: targetNodeId,
        activeTab: nextMode === "card" ? prev.activeTab : "detail",
        detailEditing: "none",
      };
      rightPanelRef.current = nextState;
      setRightPanel(nextState);
      savedWorkspacePanelStateRef.current.set(wsId, {
        open: true,
        mode: nextMode,
        nodeId: targetNodeId,
      });
      persistWorkspacePanelStates(savedWorkspacePanelStateRef.current);
      if (nextMode === "chat") {
        setBrainstormSessionActiveByWs((prevMap) =>
          prevMap[wsId] ? prevMap : { ...prevMap, [wsId]: true },
        );
        requestChatAutoFocus(wsId);
        void reloadWorkspaceChatMessages(wsId);
      } else {
        clearChatAutoFocus();
      }
    },
    [clearChatAutoFocus, reloadWorkspaceChatMessages, requestChatAutoFocus],
  );

  // Thread segmentation for "新对话" & "历史对话" (preserves graph & stored chat_messages losslessly)
  const activeWsAllChatMessages = useMemo(
    () => (activeWorkspaceId ? (chatMessagesByWorkspace[activeWorkspaceId] ?? []) : []),
    [activeWorkspaceId, chatMessagesByWorkspace],
  );

  const activeWsThreadCutoffs = useMemo(
    () => (activeWorkspaceId ? (chatThreadCutoffsByWorkspace[activeWorkspaceId] ?? []) : []),
    [activeWorkspaceId, chatThreadCutoffsByWorkspace],
  );

  const activeWsThreadRanges = useMemo(() => {
    const boundaries = [0, ...activeWsThreadCutoffs];
    return boundaries.map((startMs, idx) => {
      const endMs = boundaries[idx + 1] ?? Number.POSITIVE_INFINITY;
      const threadMsgs = activeWsAllChatMessages.filter(
        (m) => m.createdAt >= startMs && m.createdAt < endMs,
      );
      const firstUser = threadMsgs.find((m) => m.role === "user");
      const rawTitle =
        firstUser?.content.trim() || (idx === boundaries.length - 1 ? "新对话" : `对话 ${idx + 1}`);
      const label = rawTitle.length > 16 ? `${rawTitle.slice(0, 15)}…` : rawTitle;
      return {
        id: `thread-${idx}`,
        idx,
        startMs,
        endMs,
        label,
        messages: threadMsgs,
      };
    });
  }, [activeWsAllChatMessages, activeWsThreadCutoffs]);

  const activeChatThreadIdx = activeWorkspaceId
    ? Math.min(
        activeChatThreadIdxByWorkspace[activeWorkspaceId] ?? activeWsThreadRanges.length - 1,
        Math.max(0, activeWsThreadRanges.length - 1),
      )
    : 0;

  const visibleChatMessages = useMemo(
    () => activeWsThreadRanges[activeChatThreadIdx]?.messages ?? activeWsAllChatMessages,
    [activeChatThreadIdx, activeWsAllChatMessages, activeWsThreadRanges],
  );

  const chatHistoryThreads = useMemo<readonly ChatHistoryThreadOption[]>(
    () =>
      activeWsThreadRanges.map((t) => ({
        id: t.id,
        label: t.label,
        count: t.messages.length,
        active: t.idx === activeChatThreadIdx,
      })),
    [activeChatThreadIdx, activeWsThreadRanges],
  );

  const latestChatThreadIdx = Math.max(0, activeWsThreadRanges.length - 1);
  const isViewingHistoricalThread = activeChatThreadIdx < latestChatThreadIdx;

  const handleReturnToLatestChatThread = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const cutoffs = chatThreadCutoffsByWorkspaceRef.current[wsId] ?? [];
    setActiveChatThreadIdxByWorkspace((prev) => ({ ...prev, [wsId]: cutoffs.length }));
  }, []);

  const handleSendBrainstormMessage = useCallback(
    (
      text: string,
      referencedNodeIds: readonly string[],
      attachedSourcesOrRetryId?: readonly AttachedSourceItem[] | string,
      explicitRetryMessageId?: string,
    ): boolean => {
      const wsId = activeWorkspaceIdRef.current;
      const ctrl = brainstormControllerRef.current;
      if (!wsId || !ctrl || ctrl.isStreaming(wsId)) return false;
      const trimmed = text.trim();
      const attachedSources = Array.isArray(attachedSourcesOrRetryId)
        ? attachedSourcesOrRetryId
        : undefined;
      const retryingFailedMessageId =
        typeof attachedSourcesOrRetryId === "string"
          ? attachedSourcesOrRetryId
          : explicitRetryMessageId;
      if (!trimmed && (!attachedSources || attachedSources.length === 0)) return false;
      clearSpatialGlideNow();

      // P0-4: If viewing a historical thread, automatically switch back to the latest thread before sending
      // so the newly created message can NEVER silently disappear into a filtered-out historical cutoff!
      const cutoffs = chatThreadCutoffsByWorkspaceRef.current[wsId] ?? [];
      const latestIdx = cutoffs.length;
      const currentIdx = Math.min(
        activeChatThreadIdxByWorkspaceRef.current[wsId] ?? latestIdx,
        latestIdx,
      );
      if (currentIdx !== latestIdx) {
        activeChatThreadIdxByWorkspaceRef.current = {
          ...activeChatThreadIdxByWorkspaceRef.current,
          [wsId]: latestIdx,
        };
        setActiveChatThreadIdxByWorkspace((prev) => ({ ...prev, [wsId]: latestIdx }));
      }
      const latestCutoffMs = latestIdx > 0 ? (cutoffs[latestIdx - 1] ?? 0) : 0;
      const allWsMsgs = chatMessagesByWorkspaceRef.current[wsId] ?? [];
      const latestThreadMsgs = allWsMsgs.filter((m) => m.createdAt >= latestCutoffMs);

      const modelOverride = chatSelectedModelByWorkspace[wsId];
      const profile =
        (modelOverride
          ? cloudRuntime.providerProfiles.find(
              (p) => p.id === modelOverride.profileId && p.deletedAt === null,
            )
          : null) ?? cloudRuntime.activeProfile;
      const resolvedModel = modelOverride?.model || profile?.defaultModel || undefined;

      // P1-11: Pass concise changeSummaryText through historical assistant messages into buildBrainstormPromptMessages!
      const threadHistory: BrainstormHistoryTurn[] = latestThreadMsgs.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.role === "assistant"
          ? { changeSummaryText: summarizeForHistory(m.appliedSummaryJson) }
          : {}),
      }));

      const wsNodes = workspaceContentRef.current[wsId]?.nodes ?? [];
      const activeNodeIds = new Set(wsNodes.filter((n) => n.deletedAt === null).map((n) => n.id));
      const rawPinnedFocus = chatPinnedFocusByWorkspace[wsId] ?? null;
      const validPinnedFocus =
        rawPinnedFocus && activeNodeIds.has(rawPinnedFocus) ? rawPinnedFocus : null;
      if (rawPinnedFocus && !validPinnedFocus) {
        setChatPinnedFocusByWorkspace((prev) =>
          prev[wsId] === rawPinnedFocus ? { ...prev, [wsId]: null } : prev,
        );
      }
      const rawSelectedId = selectedNodeIdRef.current ?? null;
      const validSelectedId =
        rawSelectedId && activeNodeIds.has(rawSelectedId) ? rawSelectedId : null;
      const effectiveSelectedId = validPinnedFocus ?? validSelectedId ?? null;

      activeTurnUserMetaRef.current.set(wsId, {
        userContent: trimmed,
        referencedNodeIds: [...referencedNodeIds],
      });
      if (retryingFailedMessageId) {
        retryingFailedMessageIdByWsRef.current.set(wsId, retryingFailedMessageId);
      } else {
        retryingFailedMessageIdByWsRef.current.delete(wsId);
      }
      setBrainstormSessionActiveByWs((prev) => (prev[wsId] ? prev : { ...prev, [wsId]: true }));

      try {
        const handle = ctrl.startTurn({
          workspaceId: wsId,
          userMessage: trimmed,
          mode: agentModeRef.current,
          ...(attachedSources && attachedSources.length > 0 ? { attachedSources } : {}),
          referencedNodeIds,
          selectedNodeId: effectiveSelectedId,
          profile: profile ?? null,
          ...(resolvedModel ? { model: resolvedModel } : {}),
          history: threadHistory,
          ...(latestCutoffMs > 0 ? { minCreatedAt: latestCutoffMs } : {}),
        });
        activeTurnIdByWsRef.current.set(wsId, handle.turnId);
        return true;
      } catch {
        activeTurnUserMetaRef.current.delete(wsId);
        activeTurnIdByWsRef.current.delete(wsId);
        retryingFailedMessageIdByWsRef.current.delete(wsId);
        return false;
      }
    },
    [
      chatPinnedFocusByWorkspace,
      chatSelectedModelByWorkspace,
      clearSpatialGlideNow,
      cloudRuntime.activeProfile,
      cloudRuntime.providerProfiles,
    ],
  );

  const handleChangeAgentMode = useCallback(
    (nextMode: AgentExecutionMode) => {
      setAgentMode(nextMode);
      agentModeRef.current = nextMode;
      void cloudRuntime.updateDefaultAgentMode(nextMode);
    },
    [cloudRuntime],
  );

  const handleSubmitExploreClarification = useCallback(
    (submission: ExploreClarifySubmission, turnId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const ctrl = brainstormControllerRef.current;
      if (!ctrl) return;
      const accepted = ctrl.submitExploreClarification(wsId, submission, turnId);
      if (!accepted) return;
      const item = pendingClarificationByWsRef.current[wsId];
      if (!item || item.turnId !== turnId) return;
      setPendingClarificationByWs((prev) =>
        prev[wsId]?.turnId === turnId ? { ...prev, [wsId]: null } : prev,
      );
      setResolvedClarificationsByWs((resolvedPrev) => {
        const existing = resolvedPrev[wsId] ?? [];
        if (existing.some((c) => c.turnId === item.turnId && c.toolCallId === item.toolCallId)) {
          return resolvedPrev;
        }
        return {
          ...resolvedPrev,
          [wsId]: [...existing, { ...item, submission }],
        };
      });
    },
    [],
  );

  const handleSkipExploreClarification = useCallback(
    (submission: ExploreClarifySubmission, turnId: string) => {
      handleSubmitExploreClarification({ ...submission, skipped: true }, turnId);
    },
    [handleSubmitExploreClarification],
  );

  const handleEnqueueSteeringMessage = useCallback((text: string): boolean => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return false;
    const ctrl = brainstormControllerRef.current;
    if (!ctrl) return false;
    const msg = ctrl.enqueueSteeringMessage(wsId, text);
    if (!msg) return false;
    const turnId = activeTurnIdByWsRef.current.get(wsId) ?? "";
    setSteeringChipsByWs((prev) => ({
      ...prev,
      [wsId]: [
        ...(prev[wsId] ?? []),
        { id: msg.id, turnId, text: msg.text, createdAt: msg.createdAt },
      ],
    }));
    return true;
  }, []);

  const handleSkipExploreCritic = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    brainstormControllerRef.current?.skipExploreCritic(wsId);
  }, []);

  const handleOpenExternalUrl = useCallback((url: string) => {
    void getPlatformBridge().openExternalUrl(url);
  }, []);

  const handleRemoveNodeSource = useCallback(
    (nodeId: string, url: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) return;
      const target = bundle.nodes.find((n) => n.id === nodeId && n.deletedAt === null);
      if (!target?.aiMeta?.sources || target.aiMeta.sources.length === 0) return;
      const normalizedSources = sanitizeNodeSourceCitations(target.aiMeta.sources);
      const nextSources = normalizedSources.filter((s) => s.url !== url);
      if (nextSources.length === normalizedSources.length) {
        return;
      }
      const updatedNode: CanvasNode = {
        ...target,
        aiMeta: {
          ...target.aiMeta,
          sources: nextSources,
        },
        updatedAt: Date.now(),
      };
      const nextNodes = bundle.nodes.map((n) => (n.id === nodeId ? updatedNode : n));
      workspaceContentRef.current = {
        ...workspaceContentRef.current,
        [wsId]: { ...bundle, nodes: nextNodes },
      };
      setWorkspaceContent((prev) => ({
        ...prev,
        [wsId]: { ...bundle, nodes: nextNodes },
      }));
      void enqueuePersist(async () => {
        await storage.putEntity("nodes", canvasNodeToSyncInput(updatedNode));
        await cloudRuntime.notifyLocalMutation();
      });
    },
    [cloudRuntime, enqueuePersist, storage],
  );

  const handleStopBrainstorm = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    brainstormControllerRef.current?.stop(wsId);
  }, []);

  const handlePreviewTargetNodes = useCallback((nodeIds: readonly string[]) => {
    setPreviewTargetNodeIds((prev) => {
      if (nodeIds.length === 0) {
        return prev.size === 0 ? prev : new Set();
      }
      if (prev.size === nodeIds.length && nodeIds.every((id) => prev.has(id))) {
        return prev;
      }
      return new Set(nodeIds);
    });
  }, []);

  // Clear hover preview, jump request, zone highlights, glide & stale auto-focus immediately when switching workspace
  useEffect(() => {
    void activeWorkspaceId;
    clearSpatialZoneHighlightsNow();
    clearSpatialGlideNow();
    setPreviewTargetNodeIds((prev) => (prev.size === 0 ? prev : new Set()));
    setChatJumpRequest(null);
    setChatContextPopoverOpen(false);
    if (chatAutoFocusTargetWsIdRef.current !== activeWorkspaceId) {
      clearChatAutoFocus();
    }
  }, [activeWorkspaceId, clearChatAutoFocus, clearSpatialGlideNow, clearSpatialZoneHighlightsNow]);

  const handleExecuteBrainstormNextAction = useCallback(
    (
      action: BrainstormSuggestedAction,
      sourceSummary: BrainstormAppliedSummary,
      sourceMessageId: string,
    ): boolean => {
      const wsId = activeWorkspaceIdRef.current;
      const ctrl = brainstormControllerRef.current;
      if (!wsId || !ctrl || ctrl.isStreaming(wsId)) return false;

      const labelText = action.label.trim();
      if (!labelText) return false;
      clearSpatialGlideNow();
      const promptText = action.prompt.trim() || labelText;

      // Auto-return to latest thread if viewing historical thread
      const cutoffs = chatThreadCutoffsByWorkspaceRef.current[wsId] ?? [];
      const latestIdx = cutoffs.length;
      const currentIdx = Math.min(
        activeChatThreadIdxByWorkspaceRef.current[wsId] ?? latestIdx,
        latestIdx,
      );
      if (currentIdx !== latestIdx) {
        activeChatThreadIdxByWorkspaceRef.current = {
          ...activeChatThreadIdxByWorkspaceRef.current,
          [wsId]: latestIdx,
        };
        setActiveChatThreadIdxByWorkspace((prev) => ({ ...prev, [wsId]: latestIdx }));
      }
      const latestCutoffMs = latestIdx > 0 ? (cutoffs[latestIdx - 1] ?? 0) : 0;
      const allWsMsgs = chatMessagesByWorkspaceRef.current[wsId] ?? [];
      const latestThreadMsgs = allWsMsgs.filter((m) => m.createdAt >= latestCutoffMs);

      const modelOverride = chatSelectedModelByWorkspace[wsId];
      const profile =
        (modelOverride
          ? cloudRuntime.providerProfiles.find(
              (p) => p.id === modelOverride.profileId && p.deletedAt === null,
            )
          : null) ?? cloudRuntime.activeProfile;
      const resolvedModel = modelOverride?.model || profile?.defaultModel || undefined;

      const threadHistory: BrainstormHistoryTurn[] = latestThreadMsgs.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.role === "assistant"
          ? { changeSummaryText: summarizeForHistory(m.appliedSummaryJson) }
          : {}),
      }));

      const wsNodes = workspaceContentRef.current[wsId]?.nodes ?? [];
      const activeNodeById = new Map(
        wsNodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
      );
      const remap = brainstormNodeIdRemapByWs[wsId];

      const rawPinnedFocus = chatPinnedFocusByWorkspace[wsId] ?? null;
      const validPinnedFocus =
        rawPinnedFocus && activeNodeById.has(rawPinnedFocus) ? rawPinnedFocus : null;
      const rawSelectedId = selectedNodeIdRef.current ?? null;
      const validSelectedId =
        rawSelectedId && activeNodeById.has(rawSelectedId) ? rawSelectedId : null;
      const effectiveSelectedId = validPinnedFocus ?? validSelectedId ?? null;

      const resolveValidTargetIds = (rawIds: readonly string[] | undefined): string[] => {
        if (!rawIds || rawIds.length === 0) return [];
        const seen = new Set<string>();
        const out: string[] = [];
        for (const rawId of rawIds) {
          const resolved = resolveRemappedNodeId(rawId, remap);
          if (activeNodeById.has(resolved) && !seen.has(resolved)) {
            seen.add(resolved);
            out.push(resolved);
          }
        }
        return out;
      };

      setPreviewTargetNodeIds((prev) => (prev.size === 0 ? prev : new Set()));

      if (action.kind === "continue_expand") {
        const candidateRemaining: BrainstormRemainingTarget[] = [];
        const seen = new Set<string>();
        const fromSummary = sourceSummary.remainingTargets ?? [];
        for (const t of fromSummary) {
          const resolved = resolveRemappedNodeId(t.nodeId, remap);
          const liveNode = activeNodeById.get(resolved);
          if (liveNode && !seen.has(resolved)) {
            seen.add(resolved);
            candidateRemaining.push({
              nodeId: resolved,
              title: liveNode.title.trim() || t.title,
            });
          }
        }
        if (candidateRemaining.length === 0) {
          for (const id of resolveValidTargetIds(action.targetNodeIds)) {
            const liveNode = activeNodeById.get(id);
            if (liveNode && !seen.has(id)) {
              seen.add(id);
              candidateRemaining.push({
                nodeId: id,
                title: getNodeDisplayTitle(liveNode),
              });
            }
          }
        }
        if (candidateRemaining.length === 0) {
          showCanvasBanner("待继续的目标节点已不存在", false, 3000);
          return false;
        }
        activeTurnUserMetaRef.current.set(wsId, {
          userContent: labelText,
          referencedNodeIds: [],
          chipTriggered: true,
        });
        retryingFailedMessageIdByWsRef.current.delete(wsId);
        setBrainstormSessionActiveByWs((prev) => (prev[wsId] ? prev : { ...prev, [wsId]: true }));
        try {
          const handle = ctrl.continueRemainingTargets({
            workspaceId: wsId,
            remainingTargets: candidateRemaining,
            userMessage: promptText,
            userDisplayContent: labelText,
            referencedNodeIds: [],
            selectedNodeId: effectiveSelectedId,
            profile: profile ?? null,
            ...(resolvedModel ? { model: resolvedModel } : {}),
            history: threadHistory,
            ...(latestCutoffMs > 0 ? { minCreatedAt: latestCutoffMs } : {}),
          });
          if (!ctrl.isStreaming(wsId)) {
            activeTurnUserMetaRef.current.delete(wsId);
            activeTurnIdByWsRef.current.delete(wsId);
            return false;
          }
          activeTurnIdByWsRef.current.set(wsId, handle.turnId);
          return true;
        } catch {
          activeTurnUserMetaRef.current.delete(wsId);
          activeTurnIdByWsRef.current.delete(wsId);
          return false;
        }
      }

      const validTargetIds = resolveValidTargetIds(action.targetNodeIds);
      if (action.kind === "retry_failed") {
        activeTurnUserMetaRef.current.set(wsId, {
          userContent: labelText,
          referencedNodeIds: [],
          chipTriggered: true,
        });
        retryingFailedMessageIdByWsRef.current.set(wsId, sourceMessageId);
        setBrainstormSessionActiveByWs((prev) => (prev[wsId] ? prev : { ...prev, [wsId]: true }));
        try {
          const handle = ctrl.retryTurn({
            workspaceId: wsId,
            userMessage: promptText,
            userDisplayContent: labelText,
            referencedNodeIds: [],
            ...(validTargetIds.length > 0 ? { targetNodeIds: validTargetIds } : {}),
            selectedNodeId: effectiveSelectedId,
            profile: profile ?? null,
            ...(resolvedModel ? { model: resolvedModel } : {}),
            history: threadHistory,
            ...(latestCutoffMs > 0 ? { minCreatedAt: latestCutoffMs } : {}),
          });
          if (!ctrl.isStreaming(wsId)) {
            activeTurnUserMetaRef.current.delete(wsId);
            activeTurnIdByWsRef.current.delete(wsId);
            retryingFailedMessageIdByWsRef.current.delete(wsId);
            return false;
          }
          activeTurnIdByWsRef.current.set(wsId, handle.turnId);
          return true;
        } catch {
          activeTurnUserMetaRef.current.delete(wsId);
          activeTurnIdByWsRef.current.delete(wsId);
          retryingFailedMessageIdByWsRef.current.delete(wsId);
          return false;
        }
      }

      // fill_content / add_cross_links -> startTurn with optional explicit targetNodeIds
      activeTurnUserMetaRef.current.set(wsId, {
        userContent: labelText,
        referencedNodeIds: [],
        chipTriggered: true,
      });
      retryingFailedMessageIdByWsRef.current.delete(wsId);
      setBrainstormSessionActiveByWs((prev) => (prev[wsId] ? prev : { ...prev, [wsId]: true }));
      try {
        const handle = ctrl.startTurn({
          workspaceId: wsId,
          userMessage: promptText,
          userDisplayContent: labelText,
          referencedNodeIds: [],
          ...(validTargetIds.length > 0 ? { targetNodeIds: validTargetIds } : {}),
          selectedNodeId: effectiveSelectedId,
          profile: profile ?? null,
          ...(resolvedModel ? { model: resolvedModel } : {}),
          history: threadHistory,
          ...(latestCutoffMs > 0 ? { minCreatedAt: latestCutoffMs } : {}),
        });
        if (!ctrl.isStreaming(wsId)) {
          activeTurnUserMetaRef.current.delete(wsId);
          activeTurnIdByWsRef.current.delete(wsId);
          return false;
        }
        activeTurnIdByWsRef.current.set(wsId, handle.turnId);
        return true;
      } catch {
        activeTurnUserMetaRef.current.delete(wsId);
        activeTurnIdByWsRef.current.delete(wsId);
        return false;
      }
    },
    [
      brainstormNodeIdRemapByWs,
      chatPinnedFocusByWorkspace,
      chatSelectedModelByWorkspace,
      clearSpatialGlideNow,
      cloudRuntime.activeProfile,
      cloudRuntime.providerProfiles,
      showCanvasBanner,
    ],
  );

  // Resolve per-node Brainstorm chat turn provenance ("第 N 轮生成") for Detail tab & card-face meta suppression
  const nodeChatProvenanceByNodeId = useMemo<
    ReadonlyMap<string, NodeChatProvenance & { readonly threadIdx: number }>
  >(() => {
    const map = new Map<string, NodeChatProvenance & { readonly threadIdx: number }>();
    if (!activeWorkspaceId) return map;
    const remap = brainstormNodeIdRemapByWs[activeWorkspaceId];
    for (const thread of activeWsThreadRanges) {
      let assistantTurn = 0;
      for (const msg of thread.messages) {
        if (msg.role !== "assistant") continue;
        assistantTurn += 1;
        if (!msg.appliedSummaryJson) continue;
        let parsed: Partial<BrainstormAppliedSummary> | null = null;
        try {
          parsed = JSON.parse(msg.appliedSummaryJson) as Partial<BrainstormAppliedSummary>;
        } catch {
          parsed = null;
        }
        if (!parsed || typeof parsed !== "object" || parsed.undone === true) continue;
        const prov = {
          messageId: msg.id,
          turnNumber: assistantTurn,
          model: msg.model,
          createdAt: msg.createdAt,
          threadIdx: thread.idx,
        };
        if (Array.isArray(parsed.entries)) {
          for (const entry of parsed.entries) {
            if (
              entry &&
              entry.symbol === "+" &&
              !entry.deleted &&
              typeof entry.nodeId === "string"
            ) {
              const resolved = resolveRemappedNodeId(entry.nodeId, remap);
              if (!map.has(resolved) || thread.idx === activeChatThreadIdx) {
                map.set(resolved, prov);
              }
            }
          }
        }
      }
    }
    return map;
  }, [activeChatThreadIdx, activeWorkspaceId, activeWsThreadRanges, brainstormNodeIdRemapByWs]);

  const handleConsumeChatJumpRequest = useCallback(() => {
    setChatJumpRequest(null);
  }, []);

  const handleJumpToChatMessage = useCallback(
    (messageId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const targetThread = activeWsThreadRanges.find((t) =>
        t.messages.some((m) => m.id === messageId),
      );
      if (targetThread && targetThread.idx !== activeChatThreadIdx) {
        activeChatThreadIdxByWorkspaceRef.current = {
          ...activeChatThreadIdxByWorkspaceRef.current,
          [wsId]: targetThread.idx,
        };
        setActiveChatThreadIdxByWorkspace((prev) => ({ ...prev, [wsId]: targetThread.idx }));
      }
      if (isMobileViewportRef.current) {
        if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        if (mobileSheetSnapRef.current !== "full") {
          mobileSheetSnapRef.current = "half";
          setMobileSheetSnap("half");
        }
      }
      openRightPanelForChat({ autoFocus: false });
      chatJumpSeqRef.current += 1;
      setChatJumpRequest({ messageId, seq: chatJumpSeqRef.current });
    },
    [activeChatThreadIdx, activeWsThreadRanges, openRightPanelForChat],
  );

  const handleNewChatThread = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const ctrl = brainstormControllerRef.current;
    const isStreamingNow = Boolean(ctrl?.isStreaming(wsId));
    const existingCutoffs = chatThreadCutoffsByWorkspaceRef.current[wsId] ?? [];
    const allMsgs = chatMessagesByWorkspaceRef.current[wsId] ?? [];
    const latestCutoffMs =
      existingCutoffs.length > 0 ? (existingCutoffs[existingCutoffs.length - 1] ?? 0) : 0;
    const latestMsgs = allMsgs.filter((m) => m.createdAt >= latestCutoffMs);

    const activeTurnId = isStreamingNow
      ? (activeTurnIdByWsRef.current.get(wsId) ?? liveBrainstormByWorkspace[wsId]?.turnId)
      : undefined;

    // R3 P1-3: Deduplicate rapid "New Chat" clicks while the same streaming turn is still aborting!
    if (activeTurnId && pendingNewChatCutoffByWsRef.current.get(wsId)?.turnId === activeTurnId) {
      setActiveChatThreadIdxByWorkspace((prev) => ({ ...prev, [wsId]: existingCutoffs.length }));
      requestChatAutoFocus(wsId);
      return;
    }

    // P0-4: If the latest thread is already empty AND no stream is running, do NOT push duplicate empty cutoffs!
    if (latestMsgs.length === 0 && !isStreamingNow) {
      ctrl?.cancelExploreClarification(wsId);
      clearSpatialZoneHighlightsNow();
      clearSpatialGlideNow();
      setActiveChatThreadIdxByWorkspace((prev) => ({ ...prev, [wsId]: existingCutoffs.length }));
      setChatDraftByWorkspace((prev) => ({ ...prev, [wsId]: "" }));
      setChatReferencedIdsByWorkspace((prev) => ({ ...prev, [wsId]: [] }));
      setPendingClarificationByWs((prev) => (prev[wsId] ? { ...prev, [wsId]: null } : prev));
      setExploreProgressByWs((prev) => (prev[wsId] ? { ...prev, [wsId]: null } : prev));
      setSteeringChipsByWs((prev) =>
        (prev[wsId]?.length ?? 0) > 0 ? { ...prev, [wsId]: [] } : prev,
      );
      setAttachedSourcesByWs((prev) =>
        (prev[wsId]?.length ?? 0) > 0 ? { ...prev, [wsId]: [] } : prev,
      );
      requestChatAutoFocus(wsId);
      return;
    }

    const maxCreated = allMsgs.reduce((acc, m) => Math.max(acc, m.createdAt), 0);
    const cutoff = Math.max(Date.now(), maxCreated + 1);
    const nextCutoffs = [...existingCutoffs, cutoff];
    const nextMap = { ...chatThreadCutoffsByWorkspaceRef.current, [wsId]: nextCutoffs };

    if (isStreamingNow) {
      if (activeTurnId) {
        pendingNewChatCutoffByWsRef.current.set(wsId, {
          turnId: activeTurnId,
          cutoffIdx: nextCutoffs.length - 1,
        });
      }
      ctrl?.cancelExploreClarification(wsId);
      ctrl?.stop(wsId);
    }

    // P1-10: Flat setState updates (zero nested setState inside updaters!) + P2-4 localStorage persistence
    chatThreadCutoffsByWorkspaceRef.current = nextMap;
    setChatThreadCutoffsByWorkspace(nextMap);
    persistChatThreadCutoffs(nextMap);
    clearSpatialZoneHighlightsNow();
    clearSpatialGlideNow();
    setActiveChatThreadIdxByWorkspace((prev) => ({ ...prev, [wsId]: nextCutoffs.length }));
    setChatDraftByWorkspace((prev) => ({ ...prev, [wsId]: "" }));
    setChatReferencedIdsByWorkspace((prev) => ({ ...prev, [wsId]: [] }));
    setPendingClarificationByWs((prev) => (prev[wsId] ? { ...prev, [wsId]: null } : prev));
    setExploreProgressByWs((prev) => (prev[wsId] ? { ...prev, [wsId]: null } : prev));
    setSteeringChipsByWs((prev) =>
      (prev[wsId]?.length ?? 0) > 0 ? { ...prev, [wsId]: [] } : prev,
    );
    setAttachedSourcesByWs((prev) =>
      (prev[wsId]?.length ?? 0) > 0 ? { ...prev, [wsId]: [] } : prev,
    );
    setResolvedClarificationsByWs((prev) => {
      const list = prev[wsId];
      if (!list || list.length === 0) return prev;
      const kept = list.filter((item) => Boolean(item.assistantMessageId));
      return kept.length === list.length ? prev : { ...prev, [wsId]: kept };
    });
    requestChatAutoFocus(wsId);
  }, [
    clearSpatialGlideNow,
    clearSpatialZoneHighlightsNow,
    liveBrainstormByWorkspace,
    requestChatAutoFocus,
  ]);

  const handleSelectChatThread = useCallback((threadId: string) => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const match = /^thread-(\d+)$/.exec(threadId);
    if (!match) return;
    const idx = Number.parseInt(match[1] ?? "0", 10);
    if (!Number.isFinite(idx) || idx < 0) return;
    setActiveChatThreadIdxByWorkspace((prev) => ({ ...prev, [wsId]: idx }));
  }, []);

  const handleOrganizeWorkspaceLayout = useCallback(
    (options?: { readonly forceRebalance?: boolean; readonly fitViewport?: boolean }) => {
      if (authGateVisibleRef.current) return;
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle || bundle.nodes.length === 0) return;
      const nodeSizes = resolveFullLodNodeSizes(wsId);
      const fontScaleFactor =
        FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
      const isMobile = isMobileViewportRef.current || viewportSizeRef.current.width < 768;
      const hiddenNodeIds =
        wsId === activeWorkspaceIdRef.current ? hiddenNodeIdsRef.current : undefined;
      const delta = organizeWorkspaceLayout({
        nodes: bundle.nodes,
        edges: bundle.edges,
        nodeSizes,
        pinnedNodeIds: pinnedNodeIdsRef.current.get(wsId),
        respectPinned: true,
        layoutMode: isMobile ? "right" : "balanced",
        forceRebalance: options?.forceRebalance ?? true,
        ...(hiddenNodeIds && hiddenNodeIds.size > 0 ? { hiddenNodeIds } : {}),
        scope: "workspace",
        fontScaleFactor,
      });

      let finalNodes = bundle.nodes;
      if (delta.movedNodeIds.length > 0) {
        const nowMs = Date.now();
        const previousPositions: Record<string, { readonly x: number; readonly y: number }> = {};
        const movedNodes: CanvasNode[] = [];
        finalNodes = bundle.nodes.map((node) => {
          const targetPos = delta.positions.get(node.id);
          if (!targetPos) return node;
          previousPositions[node.id] = { x: node.x, y: node.y };
          if (!reducedMotionRef.current) {
            pendingBrainstormMovesRef.current.set(node.id, {
              prevX: node.x,
              prevY: node.y,
              targetX: targetPos.x,
              targetY: targetPos.y,
            });
          }
          const updated: CanvasNode = {
            ...node,
            x: targetPos.x,
            y: targetPos.y,
            updatedAt: Math.max(nowMs, node.updatedAt + 1),
          };
          movedNodes.push(updated);
          return updated;
        });

        localMutationSeqRef.current += 1;
        workspaceContentRef.current = {
          ...workspaceContentRef.current,
          [wsId]: { ...bundle, nodes: finalNodes },
        };
        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return { ...prev, [wsId]: { ...cur, nodes: finalNodes } };
        });

        redoStackRef.current = [];
        const nextStack: PendingUndoAction[] = [
          ...undoStackRef.current,
          {
            type: "organize_layout",
            workspaceId: wsId,
            previousPositions,
            x: 0,
            y: 0,
            expiresAt: 0,
          },
        ];
        if (nextStack.length > MAX_UNDO_STACK_DEPTH) {
          nextStack.splice(0, nextStack.length - MAX_UNDO_STACK_DEPTH);
        }
        undoStackRef.current = nextStack;

        for (const moved of movedNodes) {
          void persistNodeToStorage(moved);
        }
      }

      if (options?.fitViewport !== false) {
        const framed = computeBalancedTreeCamera({
          nodes: finalNodes,
          nodeSizes,
          hiddenNodeIds,
          minZoom: DEFAULT_BALANCED_TREE_MIN_ZOOM,
          maxZoom: DEFAULT_BALANCED_TREE_MAX_ZOOM,
          fontScaleFactor,
          ...computeViewportFramingInsets(),
        });
        applyWorkspaceCameraFrame(wsId, framed);
      }
    },
    [
      applyWorkspaceCameraFrame,
      computeViewportFramingInsets,
      persistNodeToStorage,
      resolveFullLodNodeSizes,
    ],
  );

  const resolveTurnIdForChatMessage = useCallback(
    (wsId: string, chatMessageId: string): string | undefined => {
      const cached = turnIdByChatMessageIdRef.current.get(chatMessageId);
      if (cached) return cached;
      const ctrl = brainstormControllerRef.current;
      if (!ctrl) return undefined;
      const undoMatch = ctrl.getUndoStack(wsId).find((e) => e.chatMessageId === chatMessageId);
      if (undoMatch) return undoMatch.turnId;
      const redoMatch = ctrl.getRedoStack(wsId).find((e) => e.chatMessageId === chatMessageId);
      return redoMatch?.turnId;
    },
    [],
  );

  const canUndoChatMessage = useCallback(
    (chatMessageId: string): boolean => {
      const wsId = activeWorkspaceIdRef.current;
      const ctrl = brainstormControllerRef.current;
      if (!wsId || !ctrl || ctrl.isStreaming(wsId)) return false;
      const turnId = resolveTurnIdForChatMessage(wsId, chatMessageId);
      if (!turnId) return false;
      // P1-11: Restrict receipt undo strictly to LIFO stack top so out-of-order undos never falsely trigger skipExternallyModified
      const undoStack = ctrl.getUndoStack(wsId);
      const top = undoStack[undoStack.length - 1];
      return top?.turnId === turnId;
    },
    [resolveTurnIdForChatMessage],
  );

  const getUndoDisabledTitle = useCallback(
    (chatMessageId: string): string | undefined => {
      const wsId = activeWorkspaceIdRef.current;
      const ctrl = brainstormControllerRef.current;
      if (!wsId || !ctrl) return "仅支持撤回本次会话内的操作";
      if (ctrl.isStreaming(wsId)) return "生成中暂不可撤回";
      const turnId = resolveTurnIdForChatMessage(wsId, chatMessageId);
      if (turnId && ctrl.hasUndoTurn(wsId, turnId)) {
        return "请先撤回更新的一轮操作";
      }
      return "仅支持撤回本次会话内的操作";
    },
    [resolveTurnIdForChatMessage],
  );

  const canRedoChatMessage = useCallback(
    (chatMessageId: string): boolean => {
      const wsId = activeWorkspaceIdRef.current;
      const ctrl = brainstormControllerRef.current;
      if (!wsId || !ctrl || ctrl.isStreaming(wsId)) return false;
      const turnId = resolveTurnIdForChatMessage(wsId, chatMessageId);
      if (!turnId) return false;
      const redoStack = ctrl.getRedoStack(wsId);
      const top = redoStack[redoStack.length - 1];
      return top?.turnId === turnId;
    },
    [resolveTurnIdForChatMessage],
  );

  const getRedoDisabledTitle = useCallback(
    (chatMessageId: string): string | undefined => {
      const wsId = activeWorkspaceIdRef.current;
      const ctrl = brainstormControllerRef.current;
      if (!wsId || !ctrl) return "仅支持重做本次会话内已撤回的操作";
      if (ctrl.isStreaming(wsId)) return "生成中暂不可重做";
      const turnId = resolveTurnIdForChatMessage(wsId, chatMessageId);
      if (turnId && ctrl.getRedoStack(wsId).some((e) => e.turnId === turnId)) {
        return "请先重做更早撤回的一轮操作";
      }
      return "仅支持重做本次会话内已撤回的操作";
    },
    [resolveTurnIdForChatMessage],
  );

  const handleUndoChatMessage = useCallback(
    (chatMessageId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      const ctrl = brainstormControllerRef.current;
      if (!wsId || !ctrl) return;
      const turnId = resolveTurnIdForChatMessage(wsId, chatMessageId);
      if (!turnId) return;
      clearSpatialGlideNow();
      void ctrl.undoTurn(wsId, turnId).then((outcome) => {
        if (outcome?.noChangesApplied) {
          undoStackRef.current = undoStackRef.current.filter(
            (entry) => !(entry.type === "brainstorm_turn" && entry.turnId === turnId),
          );
          showCanvasBanner(
            "本轮涉及的节点均已被你修改，未执行撤回；可继续撤回更早的轮次",
            false,
            4000,
          );
        }
      });
    },
    [clearSpatialGlideNow, resolveTurnIdForChatMessage, showCanvasBanner],
  );

  const handleRedoChatMessage = useCallback(
    (chatMessageId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      const ctrl = brainstormControllerRef.current;
      if (!wsId || !ctrl) return;
      const turnId = resolveTurnIdForChatMessage(wsId, chatMessageId);
      if (!turnId) return;
      clearSpatialGlideNow();
      void ctrl.redoTurn(wsId, turnId).then((outcome) => {
        if (outcome?.noChangesApplied) {
          showCanvasBanner("本轮涉及的节点均已被你修改，未执行重做", false, 4000);
        }
      });
    },
    [clearSpatialGlideNow, resolveTurnIdForChatMessage, showCanvasBanner],
  );

  const handleLocateBrainstormNode = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      if (isMobileViewportRef.current && mobileSheetSnapRef.current === "full") {
        mobileSheetSnapRef.current = "half";
        setMobileSheetSnap("half");
      }
      // Designer §2.2 & §5: Fly camera to node and pulse twice while STAYING in "chat" view!
      flyToWorkspaceNode(wsId, nodeId);
    },
    [flyToWorkspaceNode],
  );

  const handleLocateBrainstormNodes = useCallback(
    (nodeIds: readonly string[]) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId || nodeIds.length === 0) return;
      if (isMobileViewportRef.current && mobileSheetSnapRef.current === "full") {
        mobileSheetSnapRef.current = "half";
        setMobileSheetSnap("half");
      }
      flyCameraToFrameBrainstormNodes(wsId, nodeIds);
      if (nodeIds.length === 1 && nodeIds[0]) {
        triggerPulseNode(nodeIds[0]);
      }
    },
    [flyCameraToFrameBrainstormNodes, triggerPulseNode],
  );

  const activeWsBrainstormActive = activeWorkspaceId
    ? Boolean(
        brainstormSessionActiveByWs[activeWorkspaceId] ||
          (chatMessagesByWorkspace[activeWorkspaceId]?.length ?? 0) > 0,
      )
    : false;

  const handlePanelFollowUp = useCallback(
    (sourceNodeId: string, prompt: string) => {
      const wsId = activeWorkspaceIdRef.current;
      const isBrainstormActive =
        wsId !== null &&
        Boolean(
          brainstormSessionActiveByWsRef.current[wsId] ||
            (chatMessagesByWorkspaceRef.current[wsId]?.length ?? 0) > 0,
        );
      if (isBrainstormActive && wsId && brainstormControllerRef.current) {
        const sourceNode = workspaceContentRef.current[wsId]?.nodes.find(
          (n) => n.id === sourceNodeId && n.deletedAt === null,
        );
        const cardTitle = sourceNode ? getNodeDisplayTitle(sourceNode) : "该卡片";
        const trimmedPrompt = prompt.trim();
        openRightPanelForChat();

        // P1-7: Empty one-tap jump OR Brainstorm currently streaming -> switch to Chat and populate draft
        // pre-filled with `@<title> ` (NEVER silently discard user's typed text while streaming!).
        if (trimmedPrompt.length === 0 || brainstormControllerRef.current.isStreaming(wsId)) {
          const prefill =
            trimmedPrompt.length === 0
              ? `@${cardTitle} `
              : trimmedPrompt.includes(`@${cardTitle}`)
                ? trimmedPrompt
                : `@${cardTitle} ${trimmedPrompt}`;
          setChatDraftByWorkspace((prev) => {
            const rawExisting = prev[wsId] ?? "";
            const trimmedExisting = rawExisting.trim();
            if (trimmedExisting.length === 0) {
              return { ...prev, [wsId]: prefill };
            }
            if (trimmedPrompt.length === 0) {
              const sep = /\s$/.test(rawExisting) ? "" : " ";
              return { ...prev, [wsId]: `${rawExisting}${sep}@${cardTitle} ` };
            }
            return { ...prev, [wsId]: `${trimmedExisting}\n${prefill}` };
          });
          setChatReferencedIdsByWorkspace((prev) => {
            const existing = prev[wsId] ?? [];
            return existing.includes(sourceNodeId)
              ? prev
              : { ...prev, [wsId]: [...existing, sourceNodeId] };
          });
          return;
        }

        const messageText = trimmedPrompt.includes(`@${cardTitle}`)
          ? trimmedPrompt
          : `@${cardTitle} ${trimmedPrompt}`;
        handleSendBrainstormMessage(messageText, [sourceNodeId]);
        return;
      }
      const trimmed = prompt.trim();
      if (!trimmed) return;
      // Classic v0.4 manual card follow-up when workspace has no active Brainstorm session
      spawnAiBranches(sourceNodeId, [trimmed], undefined, sourceNodeId, {
        selectAndOpenPanel: true,
      });
    },
    [handleSendBrainstormMessage, openRightPanelForChat, spawnAiBranches],
  );

  const handleExpandChildrenFromCard = useCallback(
    (nodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      // Auto-expand guard #4: expanding children from a collapsed node expands it first.
      expandNodeAndAncestorsRef.current?.(wsId, nodeId);
      const sourceNode = workspaceContentRef.current[wsId]?.nodes.find(
        (n) => n.id === nodeId && n.deletedAt === null,
      );
      const rawCardTitle = sourceNode ? getNodeDisplayTitle(sourceNode) : "该节点";
      const cardTitle =
        rawCardTitle
          .replace(/[\r\n]+/g, " ")
          .replace(/\s+/g, " ")
          .trim() || "该节点";
      openRightPanelForChat();

      const expandPrompt = `@${cardTitle} 请把这个节点拆解成 3–5 个清晰的子节点，直接用子节点延展细节，不要把要点或长段落堆在这个父节点卡片里`;

      // Respect Brainstorm streaming concurrency guard: prefill draft if busy, otherwise dispatch cleanly
      if (brainstormControllerRef.current?.isStreaming(wsId)) {
        setChatDraftByWorkspace((prev) => {
          const existing = (prev[wsId] ?? "").trim();
          return {
            ...prev,
            [wsId]: existing.length > 0 ? `${existing}\n${expandPrompt}` : expandPrompt,
          };
        });
        setChatReferencedIdsByWorkspace((prev) => {
          const existing = prev[wsId] ?? [];
          return existing.includes(nodeId) ? prev : { ...prev, [wsId]: [...existing, nodeId] };
        });
        return;
      }
      handleSendBrainstormMessage(expandPrompt, [nodeId]);
    },
    [handleSendBrainstormMessage, openRightPanelForChat],
  );

  const nativeRuntimeActive = isNativeRuntime();
  const isSameOriginCloud =
    !nativeRuntimeActive && !isCrossOriginApiBaseUrl(cloudRuntime.apiBaseUrl);
  const isProbingSameOriginGate =
    isSameOriginCloud && !cloudRuntime.authProbeSettled && !localTrialDismissed;
  const showBlockingAuthGate =
    isSameOriginCloud &&
    cloudRuntime.authProbeSettled &&
    cloudRuntime.authStatus.reachable &&
    !cloudRuntime.authStatus.authenticated &&
    !localTrialDismissed;
  const showDialogAuthGate =
    !nativeRuntimeActive &&
    authGateDialogOpen &&
    cloudRuntime.authStatus.reachable &&
    !cloudRuntime.authStatus.authenticated;
  const showAutoNativeConnectGate =
    nativeRuntimeActive &&
    cloudRuntime.nativeHydrated &&
    !cloudRuntime.authStatus.authenticated &&
    !cloudRuntime.nativeOfflineMode &&
    !nativeMergeConfirm.open &&
    (cloudRuntime.apiBaseUrl.length === 0 || cloudRuntime.authProbeSettled);
  const showNativeConnectGate =
    nativeRuntimeActive &&
    !nativeMergeConfirm.open &&
    (nativeConnectDialogOpen || showAutoNativeConnectGate);
  const authGateVisible =
    isProbingSameOriginGate ||
    showBlockingAuthGate ||
    showDialogAuthGate ||
    showNativeConnectGate ||
    nativeMergeConfirm.open ||
    closeSyncDialog.open;
  authGateVisibleRef.current = authGateVisible;

  const isPendingCloudHydration =
    authGateVisible ||
    !cloudRuntime.authProbeSettled ||
    (cloudRuntime.authStatus.reachable &&
      cloudRuntime.authStatus.authenticated &&
      !cloudRuntime.initialCloudSyncSettled);
  isPendingCloudHydrationRef.current = isPendingCloudHydration;

  // P1-3 & P1-4: Once auth gate & initial cloud sync settle, reconcile any deferred cold-start
  // workspace restore/pruning and guarantee `isInitialRestoreHandled()` transitions to true.
  useEffect(() => {
    if (isPendingCloudHydration) {
      return;
    }
    if (
      !pendingColdStartViewportReconcileRef.current &&
      viewportMemoryRef.current.isInitialRestoreHandled()
    ) {
      return;
    }
    pendingColdStartViewportReconcileRef.current = false;
    const activeWsIds = workspacesRef.current.filter((w) => w.deletedAt === null).map((w) => w.id);
    const currentWsId = activeWorkspaceIdRef.current;
    if (currentWsId && !workspaceContentRef.current[currentWsId]) {
      const wasRestoredFromMemory =
        initialWorkspaceId === null &&
        !viewportMemoryRef.current.isInitialRestoreHandled() &&
        viewportMemoryRef.current.initialMemory?.mode === "workspace" &&
        viewportMemoryRef.current.initialMemory.activeWorkspaceId === currentWsId;
      returnToAtlasImmediately();
      viewportMemoryRef.current.pruneWorkspaces(activeWsIds);
      viewportMemoryRef.current.markInitialRestoreHandled();
      if (wasRestoredFromMemory) {
        showCanvasBannerRef.current?.("上次打开的画布已不存在", false, 3000);
      }
      return;
    }
    if (
      currentWsId &&
      workspaceContentRef.current[currentWsId] &&
      !viewportMemoryRef.current.isInitialRestoreHandled()
    ) {
      const bundle = workspaceContentRef.current[currentWsId];
      const { width, height } = viewportSizeRef.current;
      const nowPinned = leftSidebarOpenRef.current && leftSidebarPinnedRef.current;
      const persistedCollapsed = loadCollapsedBranchesForWorkspace(currentWsId);
      const hydratedHiddenSet =
        persistedCollapsed.length > 0
          ? computeSubtreeCollapseState(bundle.nodes, bundle.edges, new Set(persistedCollapsed))
              .hiddenNodeIds
          : hiddenNodeIdsRef.current;
      if (viewportMemoryRef.current.hasRestoredWorkspaceCamera(currentWsId)) {
        const restoredSnap = viewportMemoryRef.current.initialMemory?.workspaceCameras[currentWsId];
        if (restoredSnap) {
          const restoredCam = viewportSnapshotToCameraState(restoredSnap);
          const wasPinned = restoredSnap.leftSidebarPinned ?? false;
          const pinDeltaX =
            nowPinned === wasPinned
              ? 0
              : nowPinned
                ? LEFT_SIDEBAR_PIN_SHIFT_PX
                : -LEFT_SIDEBAR_PIN_SHIFT_PX;
          wsCamRef.current = { ...restoredCam, x: restoredCam.x + pinDeltaX, vx: 0, vy: 0 };
          wsLeftPinnedOffsetActiveRef.current = nowPinned;
        }
        const visibleActiveNodes = bundle.nodes.filter(
          (n) => n.deletedAt === null && !hydratedHiddenSet.has(n.id),
        );
        if (visibleActiveNodes.length > 0 && width > 0 && height > 0) {
          const cam = wsCamRef.current;
          const fontScaleFactor =
            FONT_SCALE_FACTORS[fontScaleRef.current] ?? FONT_SCALE_FACTORS.standard;
          let anyVisibleInViewport = false;
          for (const n of visibleActiveNodes) {
            const sz = estimateNodeSize(n, {
              expanded: false,
              fontScaleFactor,
              isRoot: n.isRoot,
            });
            const tl = worldToScreen(cam, n.x, n.y);
            const br = worldToScreen(cam, n.x + sz.width, n.y + sz.height);
            if (br.x >= 0 && tl.x <= width && br.y >= 0 && tl.y <= height) {
              anyVisibleInViewport = true;
              break;
            }
          }
          if (!anyVisibleInViewport) {
            const fit = computeBalancedTreeCamera({
              nodes: visibleActiveNodes,
              hiddenNodeIds: hydratedHiddenSet,
              viewportWidth: width,
              viewportHeight: height,
              leftSidebarWidth: nowPinned ? LEFT_SIDEBAR_RESERVED_PX : 0,
              rightPanelWidth:
                rightPanelRef.current.open && !isMobileViewportRef.current && width >= 768
                  ? computeReadingPanelWidthPx(width, customRightPanelWidthPxRef.current) +
                    RIGHT_PANEL_EDGE_GAP_PX
                  : 0,
              topInset: 52,
              bottomInset: 44,
              fontScaleFactor,
            });
            if (reducedMotionRef.current) {
              cameraFlyRef.current = null;
              wsCamRef.current = { x: fit.tx, y: fit.ty, zoom: fit.zoom, vx: 0, vy: 0 };
            } else {
              cameraFlyRef.current = {
                board: "workspace",
                tx: fit.tx,
                ty: fit.ty,
                tz: fit.zoom,
              };
            }
          }
        }
        if (worldRef.current) {
          const cam = wsCamRef.current;
          worldRef.current.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
        }
      }
      syncVisibleNodeIds();
    }
    viewportMemoryRef.current.pruneWorkspaces(activeWsIds);
    viewportMemoryRef.current.markInitialRestoreHandled();
  }, [initialWorkspaceId, isPendingCloudHydration, returnToAtlasImmediately, syncVisibleNodeIds]);

  // Initialize native shell hooks, signal first frame ready, and keep native window theme in sync.
  useEffect(() => {
    const cleanupShell = initPlatformShell();
    let rafId: number | null = null;
    if (isNativeRuntime()) {
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        rafId = window.requestAnimationFrame(() => {
          void getPlatformBridge().signalFirstFrameReady();
        });
      } else {
        void getPlatformBridge().signalFirstFrameReady();
      }
    }
    return () => {
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
      cleanupShell();
    };
  }, []);

  useEffect(() => {
    if (!isNativeRuntime()) {
      return;
    }
    void getPlatformBridge().windowControls.setTheme(theme === "star" ? "dark" : "light");
  }, [theme]);

  // Listen for native macOS menu events requiring React-owned state (e.g. View -> Toggle Theme).
  useEffect(() => {
    const handleMacosMenuEvent = (event: Event) => {
      if (authGateVisibleRef.current) {
        return;
      }
      const detail = (event as CustomEvent<{ action?: unknown } | null>).detail;
      if (detail?.action === "toggle-theme") {
        event.preventDefault();
        handleToggleTheme();
      }
    };
    window.addEventListener(MACOS_MENU_EVENT, handleMacosMenuEvent);
    return () => {
      window.removeEventListener(MACOS_MENU_EVENT, handleMacosMenuEvent);
    };
  }, [handleToggleTheme]);

  const clearCloseSyncTimer = useCallback(() => {
    if (closeSyncTimeoutRef.current !== null) {
      clearTimeout(closeSyncTimeoutRef.current);
      closeSyncTimeoutRef.current = null;
    }
  }, []);

  const finishWindowCloseNow = useCallback(() => {
    clearCloseSyncTimer();
    allowImmediateCloseRef.current = true;
    closeGuardActiveRef.current = false;
    setCloseSyncDialog({
      open: false,
      pendingCount: 0,
      initialPendingCount: 0,
      statusText: null,
    });
    void getPlatformBridge().windowControls.close();
  }, [clearCloseSyncTimer]);

  const armCloseSyncTimeout = useCallback(() => {
    clearCloseSyncTimer();
    closeSyncTimeoutRef.current = setTimeout(() => {
      closeSyncTimeoutRef.current = null;
      finishWindowCloseNow();
    }, 10_000);
  }, [clearCloseSyncTimer, finishWindowCloseNow]);

  const flushAllActiveEditorsForClose = useCallback(() => {
    flushActiveNodeEditor();
    unifiedPanelHandleRef.current?.flush();
    if (editingAtlasSummaryIdRef.current !== null) {
      const atlasVal = atlasEditorHandleRef.current?.flush() ?? atlasSummaryDraftRef.current;
      handleCommitAtlasSummaryEdit(atlasVal);
    }
    if (draftWorkspaceRef.current !== null) {
      const draftVal = draftEditorHandleRef.current?.flush() ?? draftWorkspaceRef.current.title;
      handleCommitDraftWorkspaceRef.current?.(draftVal);
    }
    viewportMemoryRef.current.flushNow();
  }, [flushActiveNodeEditor, handleCommitAtlasSummaryEdit]);

  const closeGuardDepsRef = useRef({
    authenticated: cloudRuntime.authStatus.authenticated,
    pendingOutboxCount: cloudRuntime.pendingOutboxCount,
    syncEngineRef: cloudRuntime.syncEngineRef,
    handleSyncNow: cloudRuntime.handleSyncNow,
    flushAllActiveEditorsForClose,
    flushPendingPersistence,
    storage,
  });
  closeGuardDepsRef.current = {
    authenticated: cloudRuntime.authStatus.authenticated,
    pendingOutboxCount: cloudRuntime.pendingOutboxCount,
    syncEngineRef: cloudRuntime.syncEngineRef,
    handleSyncNow: cloudRuntime.handleSyncNow,
    flushAllActiveEditorsForClose,
    flushPendingPersistence,
    storage,
  };

  const runCloseSyncAndCheck = useCallback(async () => {
    const deps = closeGuardDepsRef.current;
    await deps.handleSyncNow().catch(() => {});
    if (!closeGuardActiveRef.current) {
      return;
    }
    const remainingStorage = await deps.storage.countOutbox().catch(() => 0);
    const latestSnap = deps.syncEngineRef.current?.getSnapshot() ?? null;
    const effectiveRemaining = Math.max(remainingStorage, latestSnap?.pendingOutboxCount ?? 0);
    if (!closeGuardActiveRef.current) {
      return;
    }
    if (remainingStorage <= 0 && effectiveRemaining <= 0) {
      finishWindowCloseNow();
      return;
    }
    setCloseSyncDialog((prev) =>
      prev.open ? { ...prev, pendingCount: effectiveRemaining } : prev,
    );
  }, [finishWindowCloseNow]);

  const handleWaitForCloseSync = useCallback(() => {
    if (!closeGuardActiveRef.current) {
      return;
    }
    armCloseSyncTimeout();
    setCloseSyncDialog((prev) =>
      prev.open ? { ...prev, statusText: "已延长等待 10 秒，正在重试同步…" } : prev,
    );
    void runCloseSyncAndCheck();
  }, [armCloseSyncTimeout, runCloseSyncAndCheck]);

  // Desktop native window close guard:
  // - Flushes all active CM6/node/panel/atlas/draft editors + debounced persistence BEFORE checking outbox
  // - Offline / unauthenticated / 0 live pending outbox -> allow immediate close with ZERO dialog
  // - Online + authenticated + live pending outbox > 0 -> show monochrome 380px sync dialog with real
  //   live pending count, trigger sync, and auto-close ONLY after sync finishes and storage.countOutbox() === 0
  //   (or after 10000ms max timeout).
  useEffect(() => {
    if (!isDesktopNativeRuntime()) {
      return;
    }
    const bridge = getPlatformBridge();
    const unsub = bridge.windowControls.onCloseRequested(async () => {
      if (allowImmediateCloseRef.current) {
        return true;
      }
      if (closeGuardActiveRef.current) {
        return false;
      }
      closeGuardActiveRef.current = true;
      try {
        const deps = closeGuardDepsRef.current;
        deps.flushAllActiveEditorsForClose();
        await deps.flushPendingPersistence().catch(() => {});
        const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
        const snap = deps.syncEngineRef.current?.getSnapshot() ?? null;
        const storagePending = await deps.storage.countOutbox().catch(() => 0);
        const livePending = Math.max(snap ? snap.pendingOutboxCount : 0, storagePending);
        const isOfflineState = snap?.state === "offline";
        const isCloudActive =
          deps.authenticated || (snap !== null && snap.state !== "auth_required");

        if (!isOnline || isOfflineState || !isCloudActive || livePending <= 0) {
          allowImmediateCloseRef.current = true;
          closeGuardActiveRef.current = false;
          return true;
        }

        setCloseSyncDialog({
          open: true,
          pendingCount: livePending,
          initialPendingCount: livePending,
          statusText: null,
        });
        armCloseSyncTimeout();
        void runCloseSyncAndCheck();
        return false;
      } catch {
        allowImmediateCloseRef.current = true;
        closeGuardActiveRef.current = false;
        return true;
      }
    });

    return () => {
      unsub();
      clearCloseSyncTimer();
      closeGuardActiveRef.current = false;
    };
  }, [armCloseSyncTimeout, clearCloseSyncTimer, runCloseSyncAndCheck]);

  // Keep live progress count updated while close sync dialog is open, WITHOUT premature first-frame close.
  useEffect(() => {
    if (!closeSyncDialog.open || cloudRuntime.pendingOutboxCount <= 0) {
      return;
    }
    setCloseSyncDialog((prev) =>
      prev.open && prev.pendingCount !== cloudRuntime.pendingOutboxCount
        ? { ...prev, pendingCount: cloudRuntime.pendingOutboxCount }
        : prev,
    );
  }, [closeSyncDialog.open, cloudRuntime.pendingOutboxCount]);

  const countOfflineLocalCanvasesForMerge = useCallback(
    async (targetBaseUrl?: string): Promise<number> => {
      const normalizedTarget = targetBaseUrl ? normalizeServerUrlInput(targetBaseUrl) : null;
      const targetUrl = normalizedTarget?.ok ? normalizedTarget.value : "";
      const isSwitchingServer =
        targetUrl.length > 0 &&
        cloudRuntime.apiBaseUrl.length > 0 &&
        targetUrl !== cloudRuntime.apiBaseUrl;

      if (cloudRuntime.authStatus.authenticated && !isSwitchingServer) {
        return 0;
      }
      const activeWorkspaces = workspacesRef.current.filter((ws) => ws.deletedAt === null);
      if (activeWorkspaces.length === 0) {
        return 0;
      }
      const nonEmptyWorkspaces = activeWorkspaces.filter((ws) => {
        const hasActiveNodes =
          workspaceContentRef.current[ws.id]?.nodes.some((n) => n.deletedAt === null) ?? false;
        const isCustom = !ws.id.startsWith("ws-hub-");
        return hasActiveNodes || isCustom;
      });
      if (nonEmptyWorkspaces.length === 0) {
        return 0;
      }
      if (isSwitchingServer) {
        return nonEmptyWorkspaces.length;
      }
      const outboxCount = await storage.countOutbox().catch(() => 0);
      const hasCustomWorkspace = activeWorkspaces.some((ws) => !ws.id.startsWith("ws-hub-"));
      if (cloudRuntime.nativeOfflineMode || outboxCount > 0 || hasCustomWorkspace) {
        return nonEmptyWorkspaces.length;
      }
      const persistedWorkspaces = await storage.listEntities("workspaces").catch(() => []);
      if (
        persistedWorkspaces.some(
          (ws) => ws.deleted_at === null && (!ws.id.startsWith("ws-hub-") || ws.seq > 0),
        )
      ) {
        return nonEmptyWorkspaces.length;
      }
      return 0;
    },
    [
      cloudRuntime.apiBaseUrl,
      cloudRuntime.authStatus.authenticated,
      cloudRuntime.nativeOfflineMode,
      storage,
    ],
  );

  const handleOpenNativeConnect = useCallback(
    (prefillUrl?: string) => {
      closeSettingsModal();
      setNativeConnectPrefillUrl(prefillUrl !== undefined ? prefillUrl : cloudRuntime.apiBaseUrl);
      setNativeConnectDialogOpen(true);
    },
    [closeSettingsModal, cloudRuntime.apiBaseUrl],
  );

  const handleNativeConnectLogin = useCallback(
    async (baseUrl: string, password: string, username?: string) => {
      const localCount = await countOfflineLocalCanvasesForMerge(baseUrl);
      const shouldAskMerge = localCount > 0;
      const res = await cloudRuntime.handleLogin(password, username, {
        baseUrl,
        deferSync: shouldAskMerge,
      });
      if (res.ok) {
        setNativeConnectDialogOpen(false);
        if (shouldAskMerge) {
          setNativeMergeConfirm({
            open: true,
            localCanvasCount: localCount,
            busy: false,
            error: null,
          });
        }
      }
      return res;
    },
    [cloudRuntime, countOfflineLocalCanvasesForMerge],
  );

  const handleNativeConnectSetup = useCallback(
    async (baseUrl: string, password: string, username?: string) => {
      const localCount = await countOfflineLocalCanvasesForMerge(baseUrl);
      const shouldAskMerge = localCount > 0;
      const res = await cloudRuntime.handleSetupPassword(password, username, {
        baseUrl,
        deferSync: shouldAskMerge,
      });
      if (res.ok) {
        setNativeConnectDialogOpen(false);
        if (shouldAskMerge) {
          setNativeMergeConfirm({
            open: true,
            localCanvasCount: localCount,
            busy: false,
            error: null,
          });
        }
      }
      return res;
    },
    [cloudRuntime, countOfflineLocalCanvasesForMerge],
  );

  const handleResolveNativeMerge = useCallback(
    async (strategy: "merge" | "cloud_only") => {
      setNativeMergeConfirm((prev) => ({ ...prev, busy: true, error: null }));
      try {
        await cloudRuntime.completeDeferredCloudSync(strategy);
        setNativeMergeConfirm({ open: false, localCanvasCount: 0, busy: false, error: null });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "同步本地数据时发生错误，请稍后重试";
        setNativeMergeConfirm((prev) => ({ ...prev, busy: false, error: msg }));
        setCanvasBanner({ text: msg, warning: true });
      }
    },
    [cloudRuntime],
  );

  const mobileAtlasEditSheetOpen =
    isMobileViewport && (editingAtlasSummaryId !== null || draftWorkspace !== null);

  // ===== v0.5-M1 & M2 Android Hardware / Gesture Back Button Single-Sentinel Navigation Stack =====
  // P2-1 & P1-9: Disable back-nav interception when fullscreen blocking AuthGate / NativeConnectGate /
  // NativeMergeConfirmDialog is visible; wire dismissible NativeConnectGate dialog as top layer.
  useMobileBackNavigation({
    enabled: !(
      isProbingSameOriginGate ||
      showBlockingAuthGate ||
      showAutoNativeConnectGate ||
      nativeMergeConfirm.open
    ),
    state: {
      nativeConnectDialogOpen:
        nativeRuntimeActive && nativeConnectDialogOpen && !nativeMergeConfirm.open,
      chatMentionOpen,
      chatContextPopoverOpen,
      mobileActionSheetOpen: panelMobileMenuOpen || modelRowMenuOpen,
      settingsOpen: settingsTab !== null,
      searchOpen,
      syncPopoverOpen,
      authGateDialogOpen: showDialogAuthGate,
      dockMenuOpen,
      connectingActive: connectingFrom !== null || edgeConnectActive,
      longPressActionOpen: longPressActionTarget !== null,
      activeSelectionOpen: activeSelection !== null,
      selectedEdgeActive,
      atlasEditSheetOpen: mobileAtlasEditSheetOpen,
      detailEditingActive: rightPanel.detailEditing !== "none",
      canvasEditingActive: canvasEditingNodeId !== null,
      atlasSummaryEditingActive: !isMobileViewport && editingAtlasSummaryId !== null,
      draftWorkspaceOpen: !isMobileViewport && draftWorkspace !== null,
      leftSidebarOpen: isMobileViewport ? leftSidebarOpen : leftSidebarOpen && !leftSidebarPinned,
      rightPanelOpen: rightPanelVisible,
      inWorkspace:
        (uiMode === "workspace" || uiMode === "entering") &&
        activeWorkspaceId !== null &&
        Boolean(workspaceContent[activeWorkspaceId]),
    },
    handlers: {
      onCloseNativeConnectDialog: () => setNativeConnectDialogOpen(false),
      onCloseChatMention: () => {
        setChatMentionOpen(false);
        setChatMentionCloseSignal((seq) => seq + 1);
      },
      onCloseChatContextPopover: () => {
        setChatContextPopoverOpen(false);
        setChatContextPopoverCloseSignal((seq) => seq + 1);
      },
      onCloseMobileActionSheet: () => {
        if (modelRowMenuOpenRef.current) {
          setModelRowMenuCloseSignal((seq) => seq + 1);
        } else {
          setPanelMobileMenuCloseSignal((seq) => seq + 1);
        }
      },
      onCloseSettings: closeSettingsModal,
      onCloseSearch: () => {
        searchOpenRef.current = false;
        setSearchOpen(false);
        setSearchCloseSignal((seq) => seq + 1);
      },
      onCloseSyncPopover: () => setSyncPopoverCloseSignal((seq) => seq + 1),
      onCloseAuthGate: () => setAuthGateDialogOpen(false),
      onCloseDockMenu: () => setDockMenuOpen(false),
      onCancelConnect: () => {
        clearTouchConnectMode();
        cancelActiveEdgeLink();
      },
      onCloseLongPressAction: clearLongPressActionTarget,
      onClearActiveSelection: () => clearActiveSelection(performance.now()),
      onClearSelectedEdge: clearHoveredEdgeOverlay,
      onCloseAtlasEditSheet: () => {
        if (draftWorkspaceRef.current) {
          const val = draftEditorHandleRef.current?.flush() ?? draftWorkspaceRef.current.title;
          handleCommitDraftWorkspace(val);
        } else {
          const val = atlasEditorHandleRef.current?.flush() ?? atlasSummaryDraftRef.current;
          handleCommitAtlasSummaryEdit(val);
        }
      },
      onExitDetailEdit: () => handleChangeDetailEditing("none"),
      onExitCanvasEdit: exitEditingNode,
      onExitAtlasSummaryEdit: () => handleCommitAtlasSummaryEdit(),
      onDiscardDraftWorkspace: handleDiscardDraftWorkspace,
      onCloseLeftSidebar: () => setLeftSidebarVisibility(false),
      onCloseRightPanel: closeRightPanel,
      onExitWorkspace: exitWorkspace,
    },
  });

  // P1-7 & P0-1: Immediately close SettingsModal (on fullscreen gate) and cancel any pending Atlas
  // 220ms dive timer, active drag, edge-connect, or text selection whenever AuthGateModal becomes visible.
  useEffect(() => {
    if (!authGateVisible) {
      return;
    }
    if ((showBlockingAuthGate || showAutoNativeConnectGate) && settingsTabRef.current !== null) {
      settingsTabRef.current = null;
      setSettingsTab(null);
    }
    setDockMenuOpen(false);
    cancelAtlasPendingClick();
    cancelAllTouches();
    handleAtlasLayerPointerCancel();
    finishCardDragRef.current?.(false);
    wsPanRef.current = null;
    cancelActiveEdgeLink();
    clearTouchConnectMode();
    clearLongPressActionTarget();
    clearActiveSelection(performance.now());
  }, [
    authGateVisible,
    cancelActiveEdgeLink,
    cancelAllTouches,
    cancelAtlasPendingClick,
    clearActiveSelection,
    clearLongPressActionTarget,
    clearTouchConnectMode,
    handleAtlasLayerPointerCancel,
    showAutoNativeConnectGate,
    showBlockingAuthGate,
  ]);

  // P1-9: Clear localTrialDismissed & stale authGateDialogOpen whenever authentication succeeds
  // (same tab or via BroadcastChannel) so future logouts or 401 session expirations properly show
  // the fullscreen AuthGateModal again and no ghost auth-gate back-navigation layer remains.
  useEffect(() => {
    if (!cloudRuntime.authStatus.authenticated) {
      return;
    }
    if (localTrialDismissed) {
      writeLocalTrialPreference(false);
      setLocalTrialDismissed(false);
    }
    if (authGateDialogOpen) {
      setAuthGateDialogOpen(false);
    }
  }, [authGateDialogOpen, cloudRuntime.authStatus.authenticated, localTrialDismissed]);

  const handleAuthGateSetupPassword = useCallback(
    async (password: string, username?: string) => {
      const res = await cloudRuntime.handleSetupPassword(password, username);
      if (res.ok) {
        writeLocalTrialPreference(false);
        setLocalTrialDismissed(false);
        setAuthGateDialogOpen(false);
      }
      return res;
    },
    [cloudRuntime],
  );

  const handleAuthGateLogin = useCallback(
    async (password: string, username?: string) => {
      const res = await cloudRuntime.handleLogin(password, username);
      if (res.ok) {
        writeLocalTrialPreference(false);
        setLocalTrialDismissed(false);
        setAuthGateDialogOpen(false);
      }
      return res;
    },
    [cloudRuntime],
  );

  const handleContinueLocalTrial = useCallback(() => {
    writeLocalTrialPreference(true);
    setLocalTrialDismissed(true);
    setAuthGateDialogOpen(false);
  }, []);

  const handleLegacyLoginSuccess = useCallback(() => {
    if (legacyUsernameBannerTimerRef.current !== null) {
      clearTimeout(legacyUsernameBannerTimerRef.current);
    }
    setLegacyUsernameBannerVisible(true);
    legacyUsernameBannerTimerRef.current = setTimeout(() => {
      legacyUsernameBannerTimerRef.current = null;
      setLegacyUsernameBannerVisible(false);
    }, 8000);
  }, []);

  useEffect(() => {
    return () => {
      if (legacyUsernameBannerTimerRef.current !== null) {
        clearTimeout(legacyUsernameBannerTimerRef.current);
        legacyUsernameBannerTimerRef.current = null;
      }
    };
  }, []);

  const suppressFloatingSelBar =
    activeSelection !== null &&
    rightPanelVisible &&
    rightPanel.mode === "card" &&
    rightPanel.activeTab === "detail" &&
    rightPanel.detailEditing === "none" &&
    canvasEditingNodeId !== rightPanel.nodeId &&
    activeSelection.sourceNodeId === rightPanel.nodeId &&
    (isMobileViewport || lastInputTypeRef.current === "touch");

  const mobileUndoLabel = undoAction
    ? undoAction.type === "card"
      ? `已删除「${undoAction.node.title.trim() || "卡片"}」`
      : undoAction.type === "workspace"
        ? `已删除「${undoAction.workspace.title.trim() || "画布"}」`
        : undoAction.type === "edge"
          ? "已断开连线"
          : undoAction.type === "convert"
            ? "已切换形态"
            : "已修改画布"
    : "";

  const pureTouchDevice = detectPureTouchDevice();

  // P0-1: NEVER unmount `.stage` or `<canvas>` when `showBlockingAuthGate` is true so
  // ResizeObserver, RAF loop, Canvas2D context, wheel, and dblclick listeners initialize once
  // and remain intact after login or "暂不同步，仅本地试用".
  return (
    <div
      ref={spatialRootRef}
      className="spatial-root"
      data-service={APP_METADATA.service}
      data-version={APP_METADATA.version}
      data-view-mode={uiMode}
      data-mobile={isMobileViewport ? "true" : "false"}
      data-mobile-sheet-snap={isMobileViewport && rightPanelVisible ? mobileSheetSnap : undefined}
    >
      <div
        className="stage"
        inert={authGateVisible}
        aria-hidden={authGateVisible || undefined}
        onContextMenu={(e) => {
          if (touchCtrlRef.current.isActive()) {
            e.preventDefault();
          }
        }}
      >
        {/* Layer 1: Home Atlas Plan B (Canvas 2D background + binary edges + DOM floating document cards) */}
        <div
          ref={atlasLayerRef}
          className="stage-layer atlas-layer"
          onPointerDownCapture={handleAtlasLayerPointerDownCapture}
          onClickCapture={handlePanOverrideClickCapture}
          onAuxClickCapture={handlePanOverrideClickCapture}
          onPointerDown={handleAtlasLayerPointerDown}
          onPointerMove={handleAtlasLayerPointerMove}
          onPointerUp={handleAtlasLayerPointerUp}
          onPointerCancel={handleAtlasLayerPointerCancel}
          onPointerLeave={(e) => {
            if (
              e.relatedTarget instanceof Element &&
              e.relatedTarget.closest(".edge-disconnect-btn, .edge-undo-pill")
            ) {
              return;
            }
            pointerStateRef.current = {
              ...pointerStateRef.current,
              inside: false,
              overQuickDelete: false,
            };
            pointerFieldRef.current = { ...pointerFieldRef.current, inside: false };
            if (!edgeLinkRef.current && edgeHotRef.current) {
              edgeHotRef.current = null;
              clearEdgeHighlightClasses();
            }
          }}
        >
          <canvas ref={atlasCanvasRef} className="atlas-canvas" aria-label="总图谱空间画布" />
          <div
            ref={atlasWorldRef}
            className="world-container atlas-world"
            role="tree"
            aria-label="总图谱主题列表"
          >
            {sortedAtlasTopics.map((ws) => {
              const bundle = workspaceContent[ws.id];
              const liveCardCount = bundle ? bundle.nodes.length : ws.cardCount;
              const isStreaming =
                bundle?.nodes.some(
                  (n) =>
                    isNoteLikeKind(n.kind) &&
                    (n.aiMeta?.status === "streaming" || n.aiMeta?.status === "queued"),
                ) ?? false;
              const metaText = isStreaming
                ? `${liveCardCount} 张卡 · 生成中`
                : liveCardCount === 0
                  ? "空白"
                  : `${liveCardCount} 张卡 · ${formatRelativeAge(ws.lastVisitedDaysAgo)}`;

              const isEditingSummary = !isMobileViewport && editingAtlasSummaryId === ws.id;
              const hasSummary = ws.summary.trim().length > 0;
              const isPulsingWs = pulsingWorkspaceId === ws.id;

              return (
                <div
                  key={ws.id}
                  ref={getDocCardRefCallback(ws.id)}
                  className={[
                    "doc-card",
                    hasSummary || isEditingSummary ? "has-summary" : "",
                    isEditingSummary ? "is-editing" : "",
                    isPulsingWs ? "is-pulsing" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  data-workspace-id={ws.id}
                  role="treeitem"
                  tabIndex={0}
                  aria-label={ws.title}
                  aria-selected={focusedAtlasId === ws.id}
                  style={{ left: `${ws.x}px`, top: `${ws.y}px` }}
                  onFocus={() => setFocusedAtlasId(ws.id)}
                  onMouseEnter={() => {
                    hoveredAtlasIdRef.current = ws.id;
                  }}
                  onMouseLeave={() => {
                    if (hoveredAtlasIdRef.current === ws.id) {
                      hoveredAtlasIdRef.current = null;
                    }
                  }}
                  onPointerDown={(e) => handleDocCardPointerDown(ws, e)}
                  onDoubleClick={(e) => {
                    if (authGateVisibleRef.current) return;
                    if (portalRef.current.getMode() !== "atlas" || edgeLinkRef.current) {
                      return;
                    }
                    e.stopPropagation();
                    handleStartAtlasSummaryEdit(ws, { x: e.clientX, y: e.clientY });
                  }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (authGateVisibleRef.current) return;
                    if (isImeComposingEvent(e)) return;
                    if (isEditingSummary) return;
                    if (
                      (e.key === "Enter" || e.key === " ") &&
                      portalRef.current.getMode() === "atlas" &&
                      !edgeLinkRef.current
                    ) {
                      e.preventDefault();
                      enterWorkspace(ws.id);
                    }
                  }}
                  onClick={(e) => {
                    if (authGateVisibleRef.current) return;
                    // Support synthetic click (e.g., keyboard/AT or testing-library fireEvent.click)
                    if (
                      e.detail === 0 &&
                      !isEditingSummary &&
                      portalRef.current.getMode() === "atlas"
                    ) {
                      enterWorkspace(ws.id);
                    }
                  }}
                >
                  <div className="doc-card__frame" aria-hidden="true">
                    <i className="doc-card__ink" />
                  </div>
                  {!isEditingSummary && !edgeConnectActive && !atlasDotMode ? (
                    <CardQuickDeleteButton
                      targetId={ws.id}
                      ariaLabel="删除画布"
                      onBeforeInteract={() => {
                        cancelAtlasPendingClick();
                        if (edgeHotRef.current) {
                          edgeHotRef.current = null;
                          clearEdgeHighlightClasses();
                        }
                        clearHoveredEdgeOverlay();
                      }}
                      onDelete={() => handleDeleteWorkspace(ws.id)}
                    />
                  ) : null}
                  <div className="doc-card__content">
                    {isEditingSummary ? (
                      <UnifiedMarkdownEditor
                        value={atlasSummaryDraft}
                        ariaLabel="画布标题与简介"
                        placeholder="画布标题"
                        variant="atlas"
                        disableTab={true}
                        saveOnModEnter={true}
                        autoFocus={true}
                        debounceMs={0}
                        initialClickCoords={atlasEditClickCoordsRef.current}
                        editorHandleRef={atlasEditorHandleRef}
                        onChange={(nextDoc) => {
                          atlasSummaryDraftRef.current = nextDoc;
                          setAtlasSummaryDraft(nextDoc);
                        }}
                        onBlurDoc={(finalDoc) => {
                          atlasSummaryDraftRef.current = finalDoc;
                          handleCommitAtlasSummaryEdit(finalDoc);
                        }}
                        onSaveAndExit={(finalDoc) => {
                          atlasSummaryDraftRef.current = finalDoc;
                          handleCommitAtlasSummaryEdit(finalDoc);
                        }}
                      />
                    ) : (
                      <>
                        <div className="doc-card__title" title={ws.title}>
                          {ws.title}
                        </div>
                        {hasSummary ? (
                          <div className="doc-card__summary" data-doc-summary={ws.id}>
                            {ws.summary}
                          </div>
                        ) : null}
                      </>
                    )}
                    <div className="doc-card__meta">
                      {isStreaming ? (
                        <i className="doc-card__stream-dot" aria-hidden="true" />
                      ) : null}
                      <span
                        className={
                          !hasSummary && !isEditingSummary
                            ? "doc-card__meta-text--hide-on-hover"
                            : undefined
                        }
                      >
                        {metaText}
                      </span>
                      {!hasSummary && !isEditingSummary ? (
                        <span className="doc-card__summary-hint">添加简介…</span>
                      ) : null}
                    </div>
                  </div>
                  {isEditingSummary ? (
                    <div className="doc-card__edit-hint" aria-hidden="true">
                      ↵ 换行 · ⌘↵ 保存 · Esc 保存并退出
                    </div>
                  ) : null}
                  <i className="doc-card__progress" aria-hidden="true" />
                </div>
              );
            })}

            {!isMobileViewport && draftWorkspace ? (
              <div
                className="doc-card is-creating is-editing"
                style={{ left: `${draftWorkspace.x}px`, top: `${draftWorkspace.y}px` }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <CardQuickDeleteButton
                  targetId="__draft_workspace__"
                  ariaLabel="删除画布"
                  onBeforeInteract={() => {
                    discardingDraftWorkspaceRef.current = true;
                    cancelAtlasPendingClick();
                  }}
                  onDelete={handleDiscardDraftWorkspace}
                />
                <div className="doc-card__content">
                  <UnifiedMarkdownEditor
                    value={draftWorkspace.title}
                    ariaLabel="新画布名称"
                    placeholder="画布标题"
                    variant="atlas"
                    disableTab={true}
                    saveOnModEnter={true}
                    autoFocus={true}
                    debounceMs={0}
                    editorHandleRef={draftEditorHandleRef}
                    onChange={(nextDoc) => {
                      discardingDraftWorkspaceRef.current = false;
                      if (draftWorkspaceRef.current) {
                        const next = { ...draftWorkspaceRef.current, title: nextDoc };
                        draftWorkspaceRef.current = next;
                        setDraftWorkspace(next);
                      }
                    }}
                    onBlurDoc={(finalDoc) => {
                      if (discardingDraftWorkspaceRef.current) {
                        return;
                      }
                      if (draftWorkspaceRef.current) {
                        draftWorkspaceRef.current = {
                          ...draftWorkspaceRef.current,
                          title: finalDoc,
                        };
                      }
                      handleCommitDraftWorkspace(finalDoc);
                    }}
                    onSaveAndExit={(finalDoc) => {
                      discardingDraftWorkspaceRef.current = false;
                      if (draftWorkspaceRef.current) {
                        draftWorkspaceRef.current = {
                          ...draftWorkspaceRef.current,
                          title: finalDoc,
                        };
                      }
                      handleCommitDraftWorkspace(finalDoc);
                    }}
                  />
                  <div className="doc-card__meta">
                    <span>空白</span>
                  </div>
                </div>
                <div className="doc-card__edit-hint" aria-hidden="true">
                  ↵ 换行 · ⌘↵ 保存 · Esc 保存并退出
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {/* Layer 2: Child Workspace (Dual-layer Canvas 2D edges/nodes + Virtualized DOM cards) */}
        <div
          ref={workspaceLayerRef}
          className="stage-layer workspace-layer"
          onPointerDownCapture={handleWorkspacePointerDownCapture}
          onClickCapture={handlePanOverrideClickCapture}
          onAuxClickCapture={handlePanOverrideClickCapture}
          onPointerDown={handleWorkspacePointerDown}
          onPointerMove={handleWorkspacePointerMove}
          onPointerUp={handleWorkspacePointerUp}
          onPointerCancel={handleWorkspacePointerCancel}
          onPointerLeave={(e) => {
            if (
              e.relatedTarget instanceof Element &&
              e.relatedTarget.closest(".edge-disconnect-btn, .edge-undo-pill")
            ) {
              return;
            }
            pointerStateRef.current = {
              ...pointerStateRef.current,
              inside: false,
              overQuickDelete: false,
            };
            pointerFieldRef.current = { ...pointerFieldRef.current, inside: false };
            if (!edgeLinkRef.current && edgeHotRef.current) {
              edgeHotRef.current = null;
              clearEdgeHighlightClasses();
            }
          }}
        >
          <canvas ref={wsCanvasRef} className="workspace-canvas" />
          <div ref={worldRef} className="world-container" data-lod="full">
            {/* Transient 1800ms -> 500ms Agent spatial rearrangement zone highlights (world coordinates) */}
            {spatialZoneHighlights
              .filter((item) => item.workspaceId === activeWorkspaceId)
              .map((item) => (
                <div
                  key={item.highlight.id}
                  className={`spatial-zone-highlight ${item.fading ? "is-fading" : ""}`.trim()}
                  data-spatial-zone-highlight={item.highlight.id}
                  data-spatial-zone-fading={item.fading ? "true" : "false"}
                  aria-hidden="true"
                  style={{
                    left: `${item.highlight.x - 18}px`,
                    top: `${item.highlight.y - 18}px`,
                    width: `${Math.max(40, item.highlight.width + 36)}px`,
                    height: `${Math.max(40, item.highlight.height + 36)}px`,
                  }}
                >
                  <span className="spatial-zone-highlight__label">{item.highlight.label}</span>
                </div>
              ))}
            {domMounted
              ? currentBundle.nodes.map((node) => {
                  if (subtreeCollapse.collapseState.hiddenNodeIds.has(node.id)) {
                    return null;
                  }
                  const subtreeChildCount =
                    subtreeCollapse.collapseState.childCountByNodeId.get(node.id) ?? 0;
                  const subtreeDescendantCount =
                    subtreeCollapse.collapseState.descendantCountByNodeId.get(node.id) ?? 0;
                  const subtreeCollapsed = subtreeCollapse.isNodeCollapsed(node.id);
                  const subtreeHiddenDescendantCount =
                    subtreeCollapse.collapseState.hiddenDescendantCountByNodeId.get(node.id) ?? 0;
                  const subtreeToggleSide = nodeBranchSideById.get(node.id) ?? "right";
                  const isPinnedVisible =
                    node.id === canvasEditingNodeId ||
                    node.id === expandedNodeId ||
                    node.id === selectedNodeId ||
                    node.id === rightPanel.nodeId ||
                    node.id === transientNewNodeIdRef.current ||
                    sessionCreatedNodeIdsRef.current.has(node.id) ||
                    (isNoteLikeKind(node.kind) &&
                      (node.aiMeta?.status === "streaming" || node.aiMeta?.status === "queued"));
                  const treeMeta = nodeTreeMetaById.get(node.id);
                  const nodeTier = treeMeta?.tier ?? (node.isRoot ? "root" : "leaf");
                  const parentTitle = treeMeta?.parentTitle ?? null;
                  const fontScaleFactor =
                    FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
                  const collapsedSize = estimateNodeSize(node, {
                    expanded: false,
                    fontScaleFactor,
                    isRoot: nodeTier === "root",
                  });
                  const isNodeExpanded = !isMobileViewport && expandedNodeId === node.id;

                  if (!visibleNodeIds.has(node.id) && !isPinnedVisible) {
                    return (
                      <div
                        key={node.id}
                        className="card--placeholder"
                        style={{
                          left: `${node.x}px`,
                          top: `${node.y}px`,
                          width: `${collapsedSize.width}px`,
                          height: `${collapsedSize.height}px`,
                        }}
                      />
                    );
                  }

                  if (node.kind === "note" || node.kind === "ai_branch") {
                    return (
                      <NoteCard
                        key={node.id}
                        node={node}
                        anchors={anchorsByParentId.get(node.id) ?? EMPTY_ANCHORS}
                        selected={selectedNodeId === node.id}
                        expanded={isNodeExpanded}
                        editing={canvasEditingNodeId === node.id}
                        panelOpen={
                          rightPanelVisible &&
                          rightPanel.mode === "card" &&
                          rightPanel.nodeId === node.id
                        }
                        nodeTier={nodeTier}
                        parentTitle={parentTitle}
                        collapsedWidth={collapsedSize.width}
                        flashing={flashingNodeId === node.id || updatedFlashNodeIds.has(node.id)}
                        pulsing={pulsingNodeId === node.id}
                        growing={growingNodeIds.has(node.id)}
                        spatialGliding={spatialGlidingNodeIds.has(node.id)}
                        previewOutline={previewTargetNodeIds.has(node.id)}
                        isBrainstormGenerated={
                          nodeChatProvenanceByNodeId.has(node.id) &&
                          !(
                            (node.prompt?.trim().length ?? 0) > 0 &&
                            (node.aiMeta?.timestampLabel?.trim().length ?? 0) > 0
                          )
                            ? true
                            : undefined
                        }
                        dragging={draggingCardId === node.id}
                        emptyHintSeq={emptyHintSeqByNodeId[node.id] ?? 0}
                        demoHintVisible={
                          demoHintVisible &&
                          (canvasEditingNodeId === node.id || selectedNodeId === node.id)
                        }
                        menuCloseSeq={cardMenuCloseSeq}
                        onMenuOpenChange={handleCardMenuOpenChange}
                        onSelect={handleSelectCard}
                        onClickCard={handleCardClick}
                        onEnterEdit={enterEditingNode}
                        onExitEdit={handleExitEditNode}
                        onHoverChange={handleCardHoverChange}
                        onFocusChange={handleCardFocusChange}
                        onDragStart={handleCardDragStart}
                        onJumpToNode={handleJumpToNode}
                        onHighlightEdge={handleHighlightEdge}
                        onUpdateNote={handleUpdateNote}
                        onUpdateUserPrompt={handleUpdateUserPrompt}
                        onAskAi={handleAskAiInPlace}
                        onExpandChildren={handleExpandChildrenFromCard}
                        onOpenInSidebar={openRightPanelForNode}
                        onStartConnect={(targetId) => startTouchConnectMode("workspace", targetId)}
                        onToggleRoot={handleToggleNodeRoot}
                        onAbortStream={handleAbortStream}
                        onRetryStream={handleRetryStream}
                        onOpenModelSettings={() => openSettingsModal("models")}
                        onOpenExternalUrl={handleOpenExternalUrl}
                        onDeleteNode={handleDeleteNode}
                        quickDeleteHidden={edgeConnectActive}
                        subtreeChildCount={subtreeChildCount}
                        subtreeDescendantCount={subtreeDescendantCount}
                        subtreeCollapsed={subtreeCollapsed}
                        subtreeHiddenDescendantCount={subtreeHiddenDescendantCount}
                        subtreeToggleSide={subtreeToggleSide}
                        onToggleSubtree={handleToggleSubtree}
                        onRegisterEditorFlush={handleRegisterNodeEditorFlush}
                        onRegisterElement={handleRegisterElement}
                      />
                    );
                  }

                  if (node.kind === "timeline_task") {
                    return (
                      <TimelineTaskCard
                        key={node.id}
                        node={node}
                        selected={selectedNodeId === node.id}
                        expanded={isNodeExpanded}
                        editing={canvasEditingNodeId === node.id}
                        readingOpen={
                          rightPanelVisible &&
                          rightPanel.mode === "card" &&
                          rightPanel.nodeId === node.id
                        }
                        nodeTier={nodeTier}
                        parentTitle={parentTitle}
                        collapsedWidth={collapsedSize.width}
                        flashing={flashingNodeId === node.id || updatedFlashNodeIds.has(node.id)}
                        pulsing={pulsingNodeId === node.id}
                        growing={growingNodeIds.has(node.id)}
                        spatialGliding={spatialGlidingNodeIds.has(node.id)}
                        previewOutline={previewTargetNodeIds.has(node.id)}
                        dragging={draggingCardId === node.id}
                        onSelect={handleSelectCard}
                        onClickCard={handleCardClick}
                        onEnterEdit={enterEditingNode}
                        onExitEdit={handleExitEditNode}
                        onHoverChange={handleCardHoverChange}
                        onFocusChange={handleCardFocusChange}
                        onDragStart={handleCardDragStart}
                        onUpdateTitle={handleUpdateTimelineTitle}
                        onUpdateHeader={handleUpdateTimelineHeader}
                        onToggleTaskStatus={handleToggleTaskStatus}
                        onAddTask={handleAddTimelineTask}
                        onUpdateTask={handleUpdateTimelineTask}
                        onDeleteTask={handleDeleteTimelineTask}
                        onOpenReading={openRightPanelForNode}
                        onOpenInSidebar={openRightPanelForNode}
                        onOpenExternalUrl={handleOpenExternalUrl}
                        onDeleteNode={handleDeleteNode}
                        quickDeleteHidden={edgeConnectActive}
                        subtreeChildCount={subtreeChildCount}
                        subtreeDescendantCount={subtreeDescendantCount}
                        subtreeCollapsed={subtreeCollapsed}
                        subtreeHiddenDescendantCount={subtreeHiddenDescendantCount}
                        subtreeToggleSide={subtreeToggleSide}
                        onToggleSubtree={handleToggleSubtree}
                        menuCloseSeq={cardMenuCloseSeq}
                        onMenuOpenChange={handleCardMenuOpenChange}
                        onRegisterEditorFlush={handleRegisterNodeEditorFlush}
                        onRegisterElement={handleRegisterElement}
                      />
                    );
                  }

                  if (node.kind === "table") {
                    return (
                      <TableCard
                        key={node.id}
                        node={node}
                        selected={selectedNodeId === node.id}
                        expanded={isNodeExpanded}
                        editing={canvasEditingNodeId === node.id}
                        readingOpen={
                          rightPanelVisible &&
                          rightPanel.mode === "card" &&
                          rightPanel.nodeId === node.id
                        }
                        nodeTier={nodeTier}
                        parentTitle={parentTitle}
                        collapsedWidth={collapsedSize.width}
                        flashing={flashingNodeId === node.id || updatedFlashNodeIds.has(node.id)}
                        pulsing={pulsingNodeId === node.id}
                        growing={growingNodeIds.has(node.id)}
                        spatialGliding={spatialGlidingNodeIds.has(node.id)}
                        previewOutline={previewTargetNodeIds.has(node.id)}
                        dragging={draggingCardId === node.id}
                        streaming={streamingTableNodeIds.has(node.id)}
                        aiError={tableAiErrorByNodeId[node.id] ?? null}
                        onSelect={handleSelectCard}
                        onClickCard={handleCardClick}
                        onEnterEdit={enterEditingNode}
                        onExitEdit={handleExitEditNode}
                        onHoverChange={handleCardHoverChange}
                        onFocusChange={handleCardFocusChange}
                        onDragStart={handleCardDragStart}
                        onUpdateTable={handleUpdateTable}
                        onActiveCellChange={handleTableActiveCellChange}
                        onGenerateTableWithAi={handleGenerateTableWithAi}
                        onAbortTableStream={handleAbortTableStream}
                        onOpenInSidebar={openRightPanelForNode}
                        onOpenExternalUrl={handleOpenExternalUrl}
                        onDeleteNode={handleDeleteNode}
                        quickDeleteHidden={edgeConnectActive}
                        subtreeChildCount={subtreeChildCount}
                        subtreeDescendantCount={subtreeDescendantCount}
                        subtreeCollapsed={subtreeCollapsed}
                        subtreeHiddenDescendantCount={subtreeHiddenDescendantCount}
                        subtreeToggleSide={subtreeToggleSide}
                        onToggleSubtree={handleToggleSubtree}
                        menuCloseSeq={cardMenuCloseSeq}
                        onMenuOpenChange={handleCardMenuOpenChange}
                        onRegisterEditorFlush={handleRegisterNodeEditorFlush}
                        onRegisterElement={handleRegisterElement}
                      />
                    );
                  }

                  return null;
                })
              : null}
          </div>
        </div>
      </div>

      {/* Unified Edge Anchor Dot, Midpoint × Disconnect Button, and 3s In-Place Undo Pill */}
      <div ref={edgeAnchorElRef} className="edge-anchor-dot" aria-hidden="true" />
      <button
        ref={edgeDisconnectBtnRef}
        type="button"
        className="edge-disconnect-btn"
        data-edge-disconnect-btn
        aria-label="断开连线"
        title="断开"
        inert={authGateVisible}
        aria-hidden={authGateVisible || undefined}
        onPointerEnter={() => {
          pointerStateRef.current = {
            ...pointerStateRef.current,
            inside: true,
            overQuickDelete: false,
          };
          pointerFieldRef.current = { ...pointerFieldRef.current, inside: true };
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          const target = hoveredEdgeRef.current ?? selectedEdgeRef.current;
          if (target) {
            const mid =
              hoveredEdgeRef.current && hoveredEdgeRef.current.edgeId === target.edgeId
                ? hoveredEdgeRef.current.mid
                : undefined;
            disconnectEdge(target.board, target.edgeId, mid);
          }
        }}
      >
        <span className="edge-disconnect-btn__circle" aria-hidden="true" />
      </button>
      {undoAction ? (
        <button
          type="button"
          className={`edge-undo-pill ${isMobileViewport ? "is-mobile-toast" : ""} ${isMobileViewport && rightPanelVisible ? `is-above-sheet is-snap-${mobileSheetSnap}` : ""}`.trim()}
          data-edge-undo-pill
          data-undo-type={undoAction.type}
          data-mobile-undo-toast={isMobileViewport ? "true" : undefined}
          inert={authGateVisible}
          aria-hidden={authGateVisible || undefined}
          style={
            isMobileViewport ? undefined : { left: `${undoAction.x}px`, top: `${undoAction.y}px` }
          }
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            handleUndoAction();
          }}
        >
          {isMobileViewport ? (
            <>
              <span className="edge-undo-pill__msg">{mobileUndoLabel}</span>
              <strong className="edge-undo-pill__action">撤销</strong>
            </>
          ) : (
            "撤销"
          )}
        </button>
      ) : null}

      {connectingFrom ? (
        <div
          className="touch-connect-banner"
          data-touch-connect-banner="true"
          data-ui-overlay="true"
          role="status"
          aria-live="polite"
          inert={authGateVisible}
          aria-hidden={authGateVisible || undefined}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span>点另一张卡片完成连线</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="touch-connect-banner__cancel"
            onClick={clearTouchConnectMode}
          >
            取消
          </button>
        </div>
      ) : null}

      {longPressActionTarget ? (
        <div
          className="touch-action-bar"
          data-touch-action-bar="true"
          data-ui-overlay="true"
          role="toolbar"
          aria-label="卡片操作"
          inert={authGateVisible}
          aria-hidden={authGateVisible || undefined}
          style={
            {
              left: `${clamp(longPressActionTarget.x, 110, Math.max(110, viewportSizeRef.current.width - 110))}px`,
              "--touch-action-y": `${clamp(longPressActionTarget.y, 76, Math.max(76, viewportSizeRef.current.height - 24))}px`,
            } as ReactCSSProperties
          }
          onPointerDown={(e) => e.stopPropagation()}
        >
          {longPressActionTarget.board === "workspace" &&
          (subtreeCollapse.collapseState.childCountByNodeId.get(longPressActionTarget.id) ?? 0) >
            0 ? (
            <>
              <button
                type="button"
                className="touch-action-bar__btn"
                data-longpress-subtree-toggle={longPressActionTarget.id}
                onClick={() => {
                  const target = longPressActionTarget;
                  clearLongPressActionTarget();
                  handleToggleSubtree(target.id);
                }}
              >
                {subtreeCollapse.isNodeCollapsed(longPressActionTarget.id)
                  ? "展开分支"
                  : "收起分支"}
              </button>
              <span className="touch-action-bar__sep" aria-hidden="true" />
            </>
          ) : null}
          <button
            type="button"
            className="touch-action-bar__btn"
            onClick={() => {
              const target = longPressActionTarget;
              clearLongPressActionTarget();
              if (target.board === "workspace") {
                openRightPanelForNode(target.id, { forceTab: "detail", mobileSnap: "full" });
                const wsId = activeWorkspaceIdRef.current;
                const node = wsId
                  ? workspaceContentRef.current[wsId]?.nodes.find(
                      (n) => n.id === target.id && n.deletedAt === null,
                    )
                  : undefined;
                if (node && isNoteLikeKind(node.kind)) {
                  handleChangeDetailEditing("user");
                }
              } else {
                const ws = workspacesRef.current.find((w) => w.id === target.id);
                if (ws) {
                  handleStartAtlasSummaryEdit(ws);
                }
              }
            }}
          >
            编辑
          </button>
          <span className="touch-action-bar__sep" aria-hidden="true" />
          <button
            type="button"
            className="touch-action-bar__btn"
            onClick={() => {
              startTouchConnectMode(longPressActionTarget.board, longPressActionTarget.id);
            }}
          >
            连线
          </button>
          <span className="touch-action-bar__sep" aria-hidden="true" />
          <button
            type="button"
            className="touch-action-bar__btn"
            onClick={() => {
              const target = longPressActionTarget;
              clearLongPressActionTarget();
              if (target.board === "workspace") {
                handleDeleteNode(target.id);
              } else {
                handleDeleteWorkspace(target.id);
              }
            }}
          >
            删除
          </button>
        </div>
      ) : null}

      {/* Top HUD: Minimal 48px 4-element Mobile Topbar (< 768px) OR Desktop v0.4 Top-left + Top-right */}
      {isMobileViewport ? (
        <header
          className="hud hud--mobile-topbar"
          data-mobile-topbar="true"
          data-ui-overlay="true"
          inert={authGateVisible}
          aria-hidden={authGateVisible || undefined}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className={`hud__icon-btn mobile-topbar__btn ${leftSidebarOpen ? "is-active" : ""}`}
            data-left-sidebar-toggle="true"
            aria-label="侧边栏"
            aria-expanded={leftSidebarOpen}
            onClick={handleToggleLeftSidebar}
          >
            <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true">
              <rect
                x="1.75"
                y="2.75"
                width="12.5"
                height="10.5"
                rx="2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <path d="M6 3v10" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>

          {uiMode === "atlas" ? (
            <span className="mobile-topbar__title" data-mobile-topbar-title="atlas">
              Atlas
            </span>
          ) : (
            <button
              type="button"
              className="mobile-topbar__back-title"
              data-mobile-topbar-title="workspace"
              aria-label={`返回 Atlas，当前画布 ${activeWorkspace?.title ?? "子画布"}`}
              onClick={exitWorkspace}
            >
              <span className="mobile-topbar__chev" aria-hidden="true">
                ‹
              </span>
              <span className="mobile-topbar__title-text">
                {activeWorkspace?.title ?? "子画布"}
              </span>
            </button>
          )}

          <SearchBar
            workspaces={workspaces}
            nodes={allWorkspaceNodes}
            mode={uiMode === "atlas" ? "atlas" : "workspace"}
            activeWorkspaceId={activeWorkspaceId}
            disabled={settingsTab !== null || authGateVisible}
            mobileMode={true}
            closeSignal={searchCloseSignal}
            onSelectHit={handleSelectSearchHit}
            onOpenChange={handleSearchOpenChange}
          />

          <SyncStatusIndicator
            authStatus={cloudRuntime.authStatus}
            syncSnapshot={cloudRuntime.syncSnapshot}
            pendingOutboxCount={cloudRuntime.pendingOutboxCount}
            localTrialDismissed={localTrialDismissed}
            inspectorOpen={false}
            readingPanelOpen={false}
            mobileCompact={true}
            inert={authGateVisible}
            sessionExpiresAt={cloudRuntime.sessionExpiresAt}
            onOpenAuthGate={() => {
              if (nativeRuntimeActive) {
                handleOpenNativeConnect(cloudRuntime.apiBaseUrl);
              } else {
                setAuthGateDialogOpen(true);
              }
            }}
            onOpenSyncSettings={() => openSettingsModal("sync")}
            onRetrySync={cloudRuntime.handleSyncNow}
            onPopoverOpenChange={setSyncPopoverOpen}
            popoverCloseSignal={syncPopoverCloseSignal}
          />
        </header>
      ) : (
        <>
          {/* Top-left Sidebar Toggle + SearchBar + Breadcrumb HUD (Top-right intentionally empty) */}
          <div
            className={`hud hud--top-left ${searchOpen ? "is-search-open" : ""} ${rightPanelVisible && !isMobileViewport ? "is-right-panel-open" : ""}`.trim()}
            inert={authGateVisible}
            aria-hidden={authGateVisible || undefined}
          >
            <button
              type="button"
              className={`hud__icon-btn ${leftSidebarOpen ? "is-active" : ""}`}
              data-left-sidebar-toggle="true"
              aria-label="侧边栏"
              aria-expanded={leftSidebarOpen}
              title="侧边栏 (⌘\)"
              onClick={handleToggleLeftSidebar}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <rect
                  x="1.75"
                  y="2.75"
                  width="12.5"
                  height="10.5"
                  rx="2"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                <path d="M6 3v10" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </button>
            <SearchBar
              workspaces={workspaces}
              nodes={allWorkspaceNodes}
              mode={uiMode === "atlas" ? "atlas" : "workspace"}
              activeWorkspaceId={activeWorkspaceId}
              disabled={settingsTab !== null || authGateVisible}
              closeSignal={searchCloseSignal}
              onSelectHit={handleSelectSearchHit}
              onOpenChange={handleSearchOpenChange}
            />
            <nav className="hud--crumb" aria-label="空间导航">
              {uiMode === "atlas" ? (
                <strong>Atlas</strong>
              ) : (
                <>
                  <button type="button" className="hud__link" onClick={exitWorkspace}>
                    Atlas
                  </button>
                  <span aria-hidden="true">/</span>
                  <strong>{activeWorkspace?.title ?? "子画布"}</strong>
                </>
              )}
            </nav>
            {uiMode === "workspace" &&
            activeWorkspaceId &&
            exploreProgressByWs[activeWorkspaceId] &&
            exploreProgressByWs[activeWorkspaceId]?.mode === "explore" &&
            exploreProgressByWs[activeWorkspaceId]?.phase !== "converged" &&
            exploreProgressByWs[activeWorkspaceId]?.phase !== "aborted" ? (
              <div
                className="hud__explore-status-pill"
                data-explore-canvas-pill="true"
                role="status"
                aria-live="polite"
              >
                <span className="hud__explore-status-dot" aria-hidden="true" />
                <span>
                  {exploreProgressByWs[activeWorkspaceId]?.createdNodeCount
                    ? `调研中 · 已长出 ${exploreProgressByWs[activeWorkspaceId]?.createdNodeCount} 节点`
                    : "探索调研中…"}
                </span>
              </div>
            ) : null}
          </div>
        </>
      )}

      {/* Left Group & Node List Sidebar (Collapsed by default, ⌘\ toggles, floating/pinned desktop or overlay drawer mobile) */}
      <LeftGroupSidebar
        open={leftSidebarOpen}
        pinned={leftSidebarPinned}
        mode={uiMode === "atlas" ? "atlas" : "workspace"}
        workspaces={workspaces}
        workspaceCardCounts={workspaceCardCounts}
        groups={derivedWorkspaceGroups}
        nodes={currentBundle.nodes}
        activeNodeId={
          canvasEditingNodeId ??
          (rightPanel.open && rightPanel.mode === "card" ? rightPanel.nodeId : null) ??
          selectedNodeId
        }
        isMobileViewport={isMobileViewport}
        inert={authGateVisible}
        onClose={() => setLeftSidebarVisibility(false)}
        onTogglePin={handleToggleLeftSidebarPin}
        onHoverGroup={handleHoverGroup}
        onFocusGroup={flyToWorkspaceGroup}
        onFocusNode={handleFocusSidebarNode}
        onToggleNodeRoot={handleToggleNodeRoot}
        onFocusWorkspace={flyToAtlasWorkspace}
      />

      {/* Fused Single Right-Panel Container: 对话 | 卡片 (Desktop side panel OR Mobile 2-snap draggable Bottom Sheet) */}
      <UnifiedRightPanel
        node={panelNode}
        nodeChatProvenance={
          panelNode ? (nodeChatProvenanceByNodeId.get(panelNode.id) ?? null) : null
        }
        onJumpToChatMessage={handleJumpToChatMessage}
        panelOpen={rightPanelVisible}
        panelMode={rightPanel.mode}
        onChangePanelMode={handleChangeRightPanelMode}
        brainstormSessionActive={activeWsBrainstormActive}
        onNewChat={handleNewChatThread}
        onOrganizeLayout={() =>
          handleOrganizeWorkspaceLayout({ forceRebalance: true, fitViewport: true })
        }
        chatHistoryThreads={chatHistoryThreads}
        onSelectChatThread={handleSelectChatThread}
        chatPanelProps={
          activeWorkspaceId
            ? {
                workspaceId: activeWorkspaceId,
                nodes: currentBundle.nodes,
                edges: currentBundle.edges,
                messages: visibleChatMessages,
                streamingState: (() => {
                  const live = liveBrainstormByWorkspace[activeWorkspaceId] ?? null;
                  if (!live || isViewingHistoricalThread) return null;
                  const pendingNewChat = pendingNewChatCutoffByWsRef.current.get(activeWorkspaceId);
                  if (pendingNewChat && pendingNewChat.turnId === live.turnId) return null;
                  return live;
                })(),
                failedTurnByMessageId: failedBrainstormByMessageId,
                chipTriggeredUserMsgIds,
                selectedNode: selectedWorkspaceNode,
                pinnedFocusNodeId: chatPinnedFocusByWorkspace[activeWorkspaceId] ?? null,
                onPinFocusNode: (nodeId) =>
                  setChatPinnedFocusByWorkspace((prev) => ({
                    ...prev,
                    [activeWorkspaceId]: nodeId,
                  })),
                onClearFocusNode: () => {
                  setChatPinnedFocusByWorkspace((prev) => ({
                    ...prev,
                    [activeWorkspaceId]: null,
                  }));
                  if (selectedNodeIdRef.current !== null) {
                    selectedNodeIdRef.current = null;
                    setSelectedNodeId(null);
                  }
                },
                isViewingHistoricalThread,
                onReturnToLatestThread: handleReturnToLatestChatThread,
                availableModels: cloudRuntime.availableModels,
                selectedProfileId:
                  chatSelectedModelByWorkspace[activeWorkspaceId]?.profileId ??
                  cloudRuntime.activeProfile?.id ??
                  null,
                selectedModel:
                  chatSelectedModelByWorkspace[activeWorkspaceId]?.model ??
                  cloudRuntime.activeProfile?.defaultModel ??
                  null,
                onSelectModel: (profileId, model) =>
                  setChatSelectedModelByWorkspace((prev) => ({
                    ...prev,
                    [activeWorkspaceId]: { profileId, model },
                  })),
                onOpenModelSettings: () => openSettingsModal("models"),
                agentMode,
                onChangeAgentMode: handleChangeAgentMode,
                searchProvider: cloudRuntime.researchSettings.defaultSearchProvider,
                savedSearchKeyProviders: cloudRuntime.savedResearchKeyProviders,
                onOpenResearchSettings: () => openSettingsModal("research"),
                pendingClarification: (() => {
                  const pending = pendingClarificationByWs[activeWorkspaceId] ?? null;
                  if (!pending || isViewingHistoricalThread) return null;
                  const pendingNewChat = pendingNewChatCutoffByWsRef.current.get(activeWorkspaceId);
                  if (pendingNewChat && pendingNewChat.turnId === pending.turnId) return null;
                  return pending;
                })(),
                resolvedClarifications: (() => {
                  const all = resolvedClarificationsByWs[activeWorkspaceId] ?? [];
                  if (all.length === 0) return all;
                  const visibleMsgIds = new Set(visibleChatMessages.map((m) => m.id));
                  const live = liveBrainstormByWorkspace[activeWorkspaceId] ?? null;
                  const pendingNewChat = pendingNewChatCutoffByWsRef.current.get(activeWorkspaceId);
                  const liveMasked =
                    isViewingHistoricalThread ||
                    Boolean(live && pendingNewChat && pendingNewChat.turnId === live.turnId);
                  const activeLiveTurnId = !liveMasked ? (live?.turnId ?? null) : null;
                  return all.filter((item) => {
                    if (pendingNewChat && pendingNewChat.turnId === item.turnId) {
                      return false;
                    }
                    if (activeLiveTurnId !== null && item.turnId === activeLiveTurnId) {
                      return true;
                    }
                    if (item.assistantMessageId) {
                      return visibleMsgIds.has(item.assistantMessageId);
                    }
                    return false;
                  });
                })(),
                onSubmitClarification: handleSubmitExploreClarification,
                onSkipClarification: handleSkipExploreClarification,
                exploreProgress: (() => {
                  const progress = exploreProgressByWs[activeWorkspaceId] ?? null;
                  if (!progress || isViewingHistoricalThread) return null;
                  const pendingNewChat = pendingNewChatCutoffByWsRef.current.get(activeWorkspaceId);
                  if (pendingNewChat && pendingNewChat.turnId === progress.turnId) return null;
                  return progress;
                })(),
                completedExploreProgressByMessageId,
                onSkipExploreCritic: handleSkipExploreCritic,
                steeringChips: (() => {
                  if (isViewingHistoricalThread) return [];
                  const chips = steeringChipsByWs[activeWorkspaceId] ?? [];
                  const pendingNewChat = pendingNewChatCutoffByWsRef.current.get(activeWorkspaceId);
                  if (!pendingNewChat) return chips;
                  return chips.filter((chip) => chip.turnId !== pendingNewChat.turnId);
                })(),
                onEnqueueSteering: handleEnqueueSteeringMessage,
                attachedSources: attachedSourcesByWs[activeWorkspaceId] ?? [],
                onAttachedSourcesChange: (updater) =>
                  setAttachedSourcesByWs((prev) => {
                    const current = prev[activeWorkspaceId] ?? [];
                    const next = typeof updater === "function" ? updater(current) : updater;
                    return { ...prev, [activeWorkspaceId]: next };
                  }),
                onOpenExternalUrl: handleOpenExternalUrl,
                draftText: chatDraftByWorkspace[activeWorkspaceId] ?? "",
                onDraftChange: (text) =>
                  setChatDraftByWorkspace((prev) => ({ ...prev, [activeWorkspaceId]: text })),
                referencedNodeIds: chatReferencedIdsByWorkspace[activeWorkspaceId] ?? [],
                onReferencedNodeIdsChange: (ids) =>
                  setChatReferencedIdsByWorkspace((prev) => ({
                    ...prev,
                    [activeWorkspaceId]: ids,
                  })),
                savedScrollTopRef: chatScrollTopRef,
                autoFocusSeq: chatAutoFocusSeq,
                onConsumeAutoFocusSeq: handleConsumeChatAutoFocusSeq,
                nodeIdRemap: brainstormNodeIdRemapByWs[activeWorkspaceId],
                canUndoMessage: canUndoChatMessage,
                getUndoDisabledTitle,
                canRedoMessage: canRedoChatMessage,
                getRedoDisabledTitle,
                onSendMessage: handleSendBrainstormMessage,
                onExecuteNextAction: handleExecuteBrainstormNextAction,
                onPreviewTargetNodes: handlePreviewTargetNodes,
                onStopStreaming: handleStopBrainstorm,
                onRetryTurn: (userContent, refs, failedMessageId) =>
                  handleSendBrainstormMessage(userContent, refs, failedMessageId),
                onUndoMessage: handleUndoChatMessage,
                onRedoMessage: handleRedoChatMessage,
                onLocateNode: handleLocateBrainstormNode,
                onLocateNodes: handleLocateBrainstormNodes,
                onOpenCard: (nodeId) => openRightPanelForNode(nodeId, { forceTab: "detail" }),
                onMentionOpenChange: setChatMentionOpen,
                mentionCloseSignal: chatMentionCloseSignal,
                onContextPopoverOpenChange: setChatContextPopoverOpen,
                contextPopoverCloseSignal: chatContextPopoverCloseSignal,
                jumpToMessageRequest: chatJumpRequest,
                onConsumeJumpRequest: handleConsumeChatJumpRequest,
              }
            : undefined
        }
        activeTab={rightPanel.activeTab}
        detailEditing={rightPanel.detailEditing}
        canvasEditingThisNode={panelNode !== null && canvasEditingNodeId === panelNode.id}
        anchors={panelNode ? (anchorsByParentId.get(panelNode.id) ?? EMPTY_ANCHORS) : EMPTY_ANCHORS}
        thinking={panelNode ? thinkingByNodeId[panelNode.id] : undefined}
        contextCrossLinkNodes={panelContextCrossLinkNodes}
        availableModels={cloudRuntime.availableModels}
        activeTableCell={panelNode ? (activeTableCellByNodeId[panelNode.id] ?? null) : null}
        tableStreaming={panelNode ? streamingTableNodeIds.has(panelNode.id) : false}
        tableAiError={panelNode ? (tableAiErrorByNodeId[panelNode.id] ?? null) : null}
        lossyConversionHint={panelNode !== null && lossyConversionNodeId === panelNode.id}
        hasPreviousAiVersion={
          panelNode !== null && Boolean(previousAiVersionByNodeId[panelNode.id])
        }
        demoHintVisible={demoHintVisible}
        inert={authGateVisible}
        sessionResetSeq={panelSessionResetSeq}
        panelHandleRef={unifiedPanelHandleRef}
        isMobileViewport={isMobileViewport}
        desktopResizable={!isMobileViewport && !isTabletViewport}
        customPanelWidthPx={customRightPanelWidthPx}
        panelWidthTargetRef={spatialRootRef}
        onCommitPanelWidth={handleCommitRightPanelWidth}
        onResetPanelWidth={handleResetRightPanelWidth}
        mobileSheetSnap={mobileSheetSnap}
        onMobileSheetSnapChange={(nextSnap) => {
          mobileSheetSnapRef.current = nextSnap;
          setMobileSheetSnap(nextSnap);
        }}
        onStartConnect={(targetNodeId) => startTouchConnectMode("workspace", targetNodeId)}
        subtreeChildCount={
          panelNode ? (subtreeCollapse.collapseState.childCountByNodeId.get(panelNode.id) ?? 0) : 0
        }
        subtreeDescendantCount={
          panelNode
            ? (subtreeCollapse.collapseState.descendantCountByNodeId.get(panelNode.id) ?? 0)
            : 0
        }
        subtreeCollapsed={panelNode ? subtreeCollapse.isNodeCollapsed(panelNode.id) : false}
        subtreeHiddenDescendantCount={
          panelNode
            ? (subtreeCollapse.collapseState.hiddenDescendantCountByNodeId.get(panelNode.id) ?? 0)
            : 0
        }
        onToggleSubtree={handleToggleSubtree}
        touchInlineSelection={suppressFloatingSelBar ? activeSelection : null}
        onSelectionBarAction={handleSelectionBarAction}
        onMobileMenuOpenChange={setPanelMobileMenuOpen}
        mobileMenuCloseSignal={panelMobileMenuCloseSignal}
        onSelectTab={handleSelectPanelTab}
        onChangeDetailEditing={handleChangeDetailEditing}
        onSwitchFromCanvasToPanelEdit={handleSwitchFromCanvasToPanelEdit}
        onEditableFocusChange={handlePanelEditableFocusChange}
        onClose={closeRightPanel}
        onLocateCard={handleLocatePanelCard}
        onEnterCanvasEdit={enterEditingNode}
        onToggleRoot={handleToggleNodeRoot}
        onConvertKind={handleConvertNodeKind}
        onSwitchAiModel={handleSwitchAiModel}
        onUpdateNote={handleUpdateNote}
        onUpdateUserPrompt={handleUpdateUserPrompt}
        onUpdateAiAnswer={handleUpdateAiAnswer}
        onUpdateKeyPoints={handleUpdateAiKeyPoints}
        onExtractKeyPoints={handleExtractKeyPoints}
        onAskAi={handleAskAiInPlace}
        onAbortStream={handleAbortStream}
        onRetryAi={handleRetryStream}
        onForkWithModel={handleForkWithModel}
        onRestorePreviousAiVersion={handleRestorePreviousAiVersion}
        onDeleteAiAnswer={handleDeleteAiAnswer}
        onSubmitFollowUp={handlePanelFollowUp}
        onUpdateTable={handleUpdateTable}
        onGenerateTableWithAi={handleGenerateTableWithAi}
        onAbortTableStream={handleAbortTableStream}
        onUpdateTimelineHeader={handleUpdateTimelineHeader}
        onUpdateTimelineRange={handleUpdateTimelineRange}
        onUpdateTimelineLane={handleUpdateTimelineLane}
        onToggleTaskStatus={handleToggleTaskStatus}
        onAddTimelineTask={handleAddTimelineTask}
        onUpdateTimelineTask={handleUpdateTimelineTask}
        onDeleteTimelineTask={handleDeleteTimelineTask}
        onJumpToNode={handleJumpToNode}
        onHighlightEdge={handleHighlightEdge}
        onDoubleClickProseWord={selectWordInAiBodyFromDoubleClick}
        onClearSelection={clearActiveSelection}
        onOpenModelSettings={() => openSettingsModal("models")}
        onOpenExternalUrl={handleOpenExternalUrl}
        onRemoveNodeSource={handleRemoveNodeSource}
        onDeleteNode={handleDeleteNode}
      />

      {/* Bottom-left Minimalist Creation Dock (Shifts right when LeftGroupSidebar is open; fades out when mobile sheet is open) */}
      <div
        ref={dockWrapRef}
        className={`hud hud--dock ${leftSidebarOpen && !isMobileViewport ? "is-left-shifted" : ""} ${rightPanelVisible && !isMobileViewport ? "is-right-panel-open" : ""} ${isMobileViewport && rightPanelVisible ? "is-sheet-hidden" : ""}`.trim()}
        data-hud-dock
        inert={authGateVisible || (isMobileViewport && rightPanelVisible)}
        aria-hidden={authGateVisible || (isMobileViewport && rightPanelVisible) || undefined}
      >
        {uiMode === "atlas" ? (
          <button type="button" className="hud__pill" onClick={handleStartDraftWorkspace}>
            + 新画布
          </button>
        ) : (
          <>
            <div className="hud__split-create">
              <button
                type="button"
                className="hud__pill hud__create-main"
                data-dock-create-default={activeDefaultCardKind}
                onClick={() => handleCreateCardByKind(activeDefaultCardKind)}
              >
                + {CARD_KIND_META[activeDefaultCardKind].label}
              </button>
              <button
                type="button"
                className={`hud__pill hud__create-more ${dockMenuOpen ? "is-active" : ""}`}
                data-dock-create-more="true"
                aria-label="选择新建卡片类型"
                aria-haspopup="menu"
                aria-expanded={dockMenuOpen && !authGateVisible}
                onClick={() => {
                  if (authGateVisible) return;
                  setDockMenuOpen((prev) => !prev);
                }}
              >
                ▾
              </button>
              {dockMenuOpen && !isMobileViewport && !authGateVisible ? (
                <div
                  className="popover-menu dock-create-menu"
                  role="menu"
                  aria-label="新建卡片类型"
                >
                  {ORDERED_CARD_KINDS.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      role="menuitem"
                      className="popover-menu__item"
                      data-dock-create-kind={kind}
                      onClick={() => handleCreateCardByKind(kind)}
                    >
                      <span className="dock-create-menu__label">
                        <CardKindGlyph kind={kind} size={10} />
                        <span>{CARD_KIND_META[kind].label}</span>
                      </span>
                      {kind === activeDefaultCardKind ? <kbd>默认</kbd> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="hud__pill hud__organize-btn"
              data-workspace-organize-btn="true"
              aria-label="整理画布布局"
              title="整理排版并适配全图"
              disabled={currentBundle.nodes.length === 0}
              onClick={() =>
                handleOrganizeWorkspaceLayout({ forceRebalance: true, fitViewport: true })
              }
            >
              <svg
                className="hud__organize-icon"
                viewBox="0 0 16 16"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="1.75" y="6" width="3.5" height="4" rx="1" />
                <rect x="10.75" y="2.25" width="3.5" height="3.5" rx="1" />
                <rect x="10.75" y="10.25" width="3.5" height="3.5" rx="1" />
                <path d="M5.25 8H8M8 8V4h2.75M8 8v4h2.75" />
              </svg>
              <span className="hud__organize-label">整理</span>
            </button>
          </>
        )}
      </div>

      {/* Mobile Bottom Action Sheet for + 笔记 ▾ New Card Kind Menu */}
      {isMobileViewport && dockMenuOpen && !authGateVisible ? (
        <div
          className="mobile-action-sheet-layer"
          data-mobile-action-sheet="dock-create"
          data-ui-overlay="true"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="mobile-action-sheet__scrim"
            aria-label="关闭新建卡片菜单"
            tabIndex={-1}
            onClick={() => setDockMenuOpen(false)}
          />
          <div className="mobile-action-sheet" role="menu" aria-label="新建卡片类型">
            {ORDERED_CARD_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                role="menuitem"
                className="mobile-action-sheet__item"
                data-dock-create-kind={kind}
                onClick={() => handleCreateCardByKind(kind)}
              >
                <span className="dock-create-menu__label">
                  <CardKindGlyph kind={kind} size={12} />
                  <span>{CARD_KIND_META[kind].label}</span>
                </span>
                {kind === activeDefaultCardKind ? (
                  <span className="mobile-action-sheet__badge">默认</span>
                ) : null}
              </button>
            ))}
            <div className="mobile-action-sheet__gap" aria-hidden="true" />
            <button
              type="button"
              className="mobile-action-sheet__cancel"
              onClick={() => setDockMenuOpen(false)}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {/* Top-right Minimal Realtime Sync Status Indicator (Desktop only — mobile renders compact dot inside topbar) */}
      {!isMobileViewport ? (
        <SyncStatusIndicator
          authStatus={cloudRuntime.authStatus}
          syncSnapshot={cloudRuntime.syncSnapshot}
          pendingOutboxCount={cloudRuntime.pendingOutboxCount}
          localTrialDismissed={localTrialDismissed}
          inspectorOpen={false}
          readingPanelOpen={rightPanelVisible}
          inert={authGateVisible}
          sessionExpiresAt={cloudRuntime.sessionExpiresAt}
          onOpenAuthGate={() => {
            if (nativeRuntimeActive) {
              handleOpenNativeConnect(cloudRuntime.apiBaseUrl);
            } else {
              setAuthGateDialogOpen(true);
            }
          }}
          onOpenSyncSettings={() => openSettingsModal("sync")}
          onRetrySync={cloudRuntime.handleSyncNow}
          onPopoverOpenChange={setSyncPopoverOpen}
          popoverCloseSignal={syncPopoverCloseSignal}
        />
      ) : null}

      {/* Top-center Offscreen Brainstorm Change Pill (8s anti-hijack guard, auto-dismisses after 8s; hidden under 92dvh full mobile sheet) */}
      {uiMode === "workspace" &&
      offscreenChangePill !== null &&
      offscreenChangePill.workspaceId === activeWorkspaceId &&
      !(isMobileViewport && rightPanelVisible && mobileSheetSnap === "full") ? (
        <button
          type="button"
          className={`hud hud--offscreen-pill ${isMobileViewport ? "is-mobile" : ""}`.trim()}
          data-offscreen-change-pill="true"
          data-ui-overlay="true"
          inert={authGateVisible}
          aria-hidden={authGateVisible || undefined}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            const pill = offscreenChangePill;
            if (offscreenPillTimerRef.current !== null) {
              clearTimeout(offscreenPillTimerRef.current);
              offscreenPillTimerRef.current = null;
            }
            setOffscreenChangePill(null);
            flyCameraToFrameBrainstormNodes(pill.workspaceId, pill.nodeIds);
          }}
        >
          {offscreenChangePill.count} 处变化在视野外 · 定位
        </button>
      ) : null}

      {/* Bottom-right Brainstorm "对话" Launch Pill + Unified Settings Gear Button */}
      {!rightPanelVisible ||
      (rightPanel.mode === "chat" && !isMobileViewport) ||
      isMobileViewport ? (
        <div
          className={`hud hud--sys ${!isMobileViewport && rightPanelVisible && rightPanel.mode === "chat" ? "is-panel-shifted" : ""} ${isMobileViewport && rightPanelVisible ? "is-sheet-hidden" : ""}`.trim()}
          data-hud-sys
          inert={authGateVisible || (isMobileViewport && rightPanelVisible)}
          aria-hidden={authGateVisible || (isMobileViewport && rightPanelVisible) || undefined}
        >
          {uiMode === "workspace" && !(rightPanelVisible && rightPanel.mode === "chat") ? (
            <button
              type="button"
              className="hud__pill hud__chat-btn"
              data-brainstorm-launch-btn="true"
              aria-label="对话"
              onClick={() => openRightPanelForChat()}
            >
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                <path
                  d="M3 3.5h10a1.5 1.5 0 0 1 1.5 1.5v5.5A1.5 1.5 0 0 1 13 12H7.2l-3.2 2.2V12H3a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 3 3.5Z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
              <span>对话</span>
            </button>
          ) : null}
          <button
            type="button"
            className={`hud__pill hud__gear-btn ${settingsTab !== null ? "is-active" : ""}`}
            data-settings-trigger="true"
            aria-label="设置"
            title="设置 (⌘,)"
            aria-haspopup="dialog"
            aria-expanded={settingsTab !== null}
            data-active-model={
              cloudRuntime.activeProfile ? cloudRuntime.activeProfile.defaultModel : "Demo"
            }
            onClick={() => {
              if (settingsTab !== null) {
                closeSettingsModal();
              } else {
                openSettingsModal("models");
              }
            }}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
              <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      ) : null}

      {/* One-time Post-Legacy-Login Username Setup Pill (Designer §1.3, 8s auto-dismiss) */}
      {legacyUsernameBannerVisible ? (
        <div
          className="hud hud--legacy-banner"
          data-legacy-username-banner="true"
          role="status"
          aria-live="polite"
          inert={authGateVisible}
          aria-hidden={authGateVisible || undefined}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span>可以给这个空间补一个账号名，换设备时更好记</span>
          <div className="hud__legacy-actions">
            <button
              type="button"
              className="hud__legacy-primary"
              onClick={() => {
                setLegacyUsernameBannerVisible(false);
                openSettingsModal("sync");
              }}
            >
              设置
            </button>
            <button
              type="button"
              className="hud__legacy-secondary"
              onClick={() => setLegacyUsernameBannerVisible(false)}
            >
              不用了
            </button>
          </div>
        </div>
      ) : null}

      {/* Same-Origin AuthGate (Web only; Native uses NativeConnectGate) */}
      <AuthGateModal
        authStatus={cloudRuntime.authStatus}
        authProbeSettled={cloudRuntime.authProbeSettled}
        isSameOrigin={isSameOriginCloud}
        localTrialDismissed={localTrialDismissed}
        forceOpenDialog={showDialogAuthGate}
        onSetupPassword={handleAuthGateSetupPassword}
        onLogin={handleAuthGateLogin}
        onContinueLocalTrial={handleContinueLocalTrial}
        onCloseDialog={() => setAuthGateDialogOpen(false)}
        onLegacyLoginSuccess={handleLegacyLoginSuccess}
      />

      {/* Native-only Cloud Connection Gate, Offline Merge Confirmation & Desktop Close Sync Guard */}
      <NativeConnectGate
        open={showNativeConnectGate}
        dismissible={nativeConnectDialogOpen}
        initialUrl={nativeConnectDialogOpen ? nativeConnectPrefillUrl : cloudRuntime.apiBaseUrl}
        recentServerUrls={cloudRuntime.recentServerUrls}
        fetchImpl={fetchImpl}
        onRemoveRecentUrl={cloudRuntime.removeRecentServer}
        onConnectLogin={handleNativeConnectLogin}
        onConnectSetup={handleNativeConnectSetup}
        onContinueOffline={() => {
          cloudRuntime.chooseNativeOfflineMode();
          setNativeConnectDialogOpen(false);
        }}
        onClose={() => setNativeConnectDialogOpen(false)}
      />

      <NativeMergeConfirmDialog
        open={nativeMergeConfirm.open}
        localCanvasCount={nativeMergeConfirm.localCanvasCount}
        busy={nativeMergeConfirm.busy}
        error={nativeMergeConfirm.error}
        onUploadAndMerge={() => handleResolveNativeMerge("merge")}
        onUseCloudOnly={() => handleResolveNativeMerge("cloud_only")}
      />

      <NativeCloseSyncDialog
        open={closeSyncDialog.open}
        pendingCount={closeSyncDialog.pendingCount}
        initialPendingCount={closeSyncDialog.initialPendingCount}
        statusText={closeSyncDialog.statusText}
        onCloseImmediately={finishWindowCloseNow}
        onWaitForSync={handleWaitForCloseSync}
      />

      {/* Real Error / Persistence Notice Banner */}
      {canvasBanner ? (
        <div
          className={`hud hud--banner ${canvasBanner.warning ? "is-warning" : ""}`}
          role={canvasBanner.warning ? "alert" : "status"}
          inert={authGateVisible}
          aria-hidden={authGateVisible || undefined}
        >
          <span>{canvasBanner.text}</span>
          <button type="button" className="hud__link" onClick={() => setCanvasBanner(null)}>
            关闭
          </button>
        </div>
      ) : null}

      {/* Mobile Fullscreen Single-Zone Atlas Edit Sheet (Designer §7 — zero tabs; line 1 = title, rest = summary) */}
      {mobileAtlasEditSheetOpen ? (
        <div
          className="mobile-atlas-edit-sheet"
          role="dialog"
          aria-modal="true"
          aria-label={draftWorkspace ? "新建画布" : "编辑画布"}
          data-mobile-atlas-edit-sheet="true"
          data-ui-overlay="true"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div className="mobile-atlas-edit-sheet__head">
            <button
              type="button"
              className="mobile-atlas-edit-sheet__btn"
              data-mobile-atlas-cancel="true"
              onClick={() => {
                if (draftWorkspaceRef.current) {
                  handleDiscardDraftWorkspace();
                } else {
                  handleCancelAtlasSummaryEdit();
                }
              }}
            >
              取消
            </button>
            <h2 className="mobile-atlas-edit-sheet__title">
              {draftWorkspace ? "新建画布" : "编辑画布"}
            </h2>
            <button
              type="button"
              className="mobile-atlas-edit-sheet__btn mobile-atlas-edit-sheet__btn--done"
              data-mobile-atlas-done="true"
              onClick={() => {
                if (draftWorkspaceRef.current) {
                  const val =
                    draftEditorHandleRef.current?.flush() ?? draftWorkspaceRef.current.title;
                  handleCommitDraftWorkspace(val);
                } else {
                  const val = atlasEditorHandleRef.current?.flush() ?? atlasSummaryDraftRef.current;
                  handleCommitAtlasSummaryEdit(val);
                }
              }}
            >
              完成
            </button>
          </div>
          <div className="mobile-atlas-edit-sheet__body sheet__body">
            {draftWorkspace ? (
              <UnifiedMarkdownEditor
                value={draftWorkspace.title}
                ariaLabel="新画布名称"
                placeholder="第一行输入画布标题，换行输入简介…"
                variant="atlas"
                firstLineAsTitle={true}
                disableTab={true}
                saveOnModEnter={true}
                autoFocus={true}
                debounceMs={0}
                editorHandleRef={draftEditorHandleRef}
                onChange={(nextDoc) => {
                  discardingDraftWorkspaceRef.current = false;
                  if (draftWorkspaceRef.current) {
                    const next = { ...draftWorkspaceRef.current, title: nextDoc };
                    draftWorkspaceRef.current = next;
                    setDraftWorkspace(next);
                  }
                }}
                onSaveAndExit={(finalDoc) => {
                  discardingDraftWorkspaceRef.current = false;
                  if (draftWorkspaceRef.current) {
                    draftWorkspaceRef.current = {
                      ...draftWorkspaceRef.current,
                      title: finalDoc,
                    };
                  }
                  handleCommitDraftWorkspace(finalDoc);
                }}
              />
            ) : (
              <UnifiedMarkdownEditor
                value={atlasSummaryDraft}
                ariaLabel="画布标题与简介"
                placeholder="第一行输入画布标题，换行输入简介…"
                variant="atlas"
                firstLineAsTitle={true}
                disableTab={true}
                saveOnModEnter={true}
                autoFocus={true}
                debounceMs={0}
                editorHandleRef={atlasEditorHandleRef}
                onChange={(nextDoc) => {
                  atlasSummaryDraftRef.current = nextDoc;
                  setAtlasSummaryDraft(nextDoc);
                }}
                onSaveAndExit={(finalDoc) => {
                  atlasSummaryDraftRef.current = finalDoc;
                  handleCommitAtlasSummaryEdit(finalDoc);
                }}
              />
            )}
          </div>
        </div>
      ) : null}

      {/* Unified 5-Tab Settings Center Modal (⌘,) */}
      <SettingsModal
        open={settingsTab !== null}
        activeTab={settingsTab ?? "models"}
        isMobileViewport={isMobileViewport}
        onSelectTab={setSettingsTab}
        onClose={closeSettingsModal}
        mode={uiMode === "atlas" ? "atlas" : "workspace"}
        activeWorkspace={uiMode === "atlas" ? null : activeWorkspace}
        workspaces={workspaces}
        profiles={cloudRuntime.providerProfiles}
        defaultProfileId={cloudRuntime.defaultProfileId}
        localSecretProfileIds={cloudRuntime.localSecretProfileIds}
        statusNotice={cloudRuntime.oauthNotice}
        masterKeyReady={cloudRuntime.masterKeyReady}
        legacyVaultProfileIds={cloudRuntime.legacyVaultProfileIds}
        enablePromptCache={localPrefs.enablePromptCache}
        onTogglePromptCache={(enabled) => updateLocalPrefs({ enablePromptCache: enabled })}
        onSaveProfile={cloudRuntime.saveProfile}
        onDeleteProfile={cloudRuntime.deleteProfile}
        onSetDefaultProfile={cloudRuntime.setDefaultProfile}
        onTestProfileConnection={cloudRuntime.testProfileConnection}
        onMigrateLegacyVaultSecrets={cloudRuntime.migrateLegacyVaultSecrets}
        onDismissLegacyVaultMigration={cloudRuntime.dismissLegacyVaultMigration}
        onConnectOpenRouter={cloudRuntime.connectOpenRouter}
        onMobileRowMenuOpenChange={setModelRowMenuOpen}
        mobileRowMenuCloseSignal={modelRowMenuCloseSignal}
        researchSettings={cloudRuntime.researchSettings}
        savedResearchKeyProviders={cloudRuntime.savedResearchKeyProviders}
        onSaveResearchSettings={cloudRuntime.saveResearchSettings}
        onTestResearchSearch={cloudRuntime.testResearchSearch}
        authStatus={cloudRuntime.authStatus}
        syncSnapshot={cloudRuntime.syncSnapshot}
        pendingOutboxCount={cloudRuntime.pendingOutboxCount}
        apiBaseUrl={cloudRuntime.apiBaseUrl}
        sessionExpiresAt={cloudRuntime.sessionExpiresAt}
        onChangeApiBaseUrl={cloudRuntime.setApiBaseUrl}
        onReprobe={cloudRuntime.handleReprobe}
        onOpenAuthGate={() => {
          closeSettingsModal();
          if (nativeRuntimeActive) {
            handleOpenNativeConnect(cloudRuntime.apiBaseUrl);
          } else {
            setAuthGateDialogOpen(true);
          }
        }}
        onOpenNativeConnect={handleOpenNativeConnect}
        onUnbindServer={cloudRuntime.handleUnbindServer}
        onSetUsername={cloudRuntime.handleSetUsername}
        onLogout={cloudRuntime.handleLogout}
        onChangePassword={cloudRuntime.handleChangePassword}
        defaultNewWorkspaceCardKind={localPrefs.defaultNewWorkspaceCardKind}
        onChangeDefaultNewWorkspaceCardKind={(kind) =>
          updateLocalPrefs({ defaultNewWorkspaceCardKind: kind })
        }
        onUpdateWorkspace={handleUpdateWorkspaceMetadata}
        canvasWheelMode={canvasWheelMode}
        detectedWheelDevice={detectedWheelDevice}
        onChangeCanvasWheelMode={handleChangeCanvasWheelMode}
        onRedetectWheelDevice={handleRedetectWheelDevice}
        isPureTouchDevice={pureTouchDevice}
        theme={theme}
        onChangeTheme={handleChangeTheme}
        fontScale={fontScale}
        onChangeFontScale={(nextScale) => updateLocalPrefs({ fontScale: nextScale })}
        reducedMotion={reducedMotion}
        motionPreference={localPrefs.motionPreference}
        onChangeMotionPreference={(pref) => updateLocalPrefs({ motionPreference: pref })}
        atlasFloatEnabled={localPrefs.atlasFloatEnabled}
        onToggleAtlasFloat={(enabled) => updateLocalPrefs({ atlasFloatEnabled: enabled })}
        onExportCurrentWorkspace={handleExportCurrentWorkspace}
        onExportAtlas={handleExportAtlas}
        onExportCurrentWorkspaceJson={handleExportCurrentWorkspaceJson}
        onExportAtlasJson={handleExportAtlasJson}
        onCreateBlankWorkspace={handleCreateBlankWorkspace}
        onResetDemoDataset={handleResetDemoDataset}
      />

      {/* First-Detection Desktop Wheel Input 6s Monochrome Capsule Toast (imperative ref-driven: zero React re-renders on wheel!) */}
      <div
        ref={wheelHintToastElRef}
        className={`wheel-detect-toast ${rightPanelVisible ? "is-panel-open" : ""}`.trim()}
        aria-live="polite"
        data-ui-overlay="true"
        hidden
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span ref={wheelHintToastTextRef} className="wheel-detect-toast__text" />
        <button
          ref={wheelHintToastBtnRef}
          type="button"
          className="wheel-detect-toast__btn"
          onClick={handleSwitchModeFromWheelToast}
        />
      </div>

      {/* Pinch-out Over-pull Return Hint (hidden unless over-pulling) */}
      <div
        ref={overPullRef}
        className="hud hud--overpull"
        inert={authGateVisible}
        aria-hidden={authGateVisible || undefined}
      >
        继续缩小 · 返回总图谱
      </div>

      {/* Floating Selection Bar & Lab Controls (inert while AuthGateModal is open) */}
      <div
        style={{ display: "contents" }}
        inert={authGateVisible}
        aria-hidden={authGateVisible || undefined}
      >
        <SelectionFloatingBar
          selection={suppressFloatingSelBar ? null : activeSelection}
          onAction={handleSelectionBarAction}
        />

        {/* Lightweight ?lab=1 Tuning Panel & Zoom Readout (Strictly absent unless ?lab=1 is set) */}
        {labEnabled ? (
          <>
            <div
              ref={labZoomReadoutRef}
              className="hud hud--lab-zoom"
              data-lab-zoom
              title="画布缩放倍率"
            >
              100%
            </div>
            <LabPanel
              params={labParams}
              theme={theme}
              reducedMotion={reducedMotion}
              onUpdateParams={(patch) => setLabParams((prev) => ({ ...prev, ...patch }))}
              onResetParams={() => setLabParams(DEFAULT_LAB_PARAMS)}
              onChangeTheme={handleChangeTheme}
              onToggleReducedMotion={(next) =>
                updateLocalPrefs({ motionPreference: next ? "reduced" : "full" })
              }
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
