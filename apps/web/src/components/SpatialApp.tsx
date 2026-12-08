import {
  type AiBranchNode,
  type CanvasEdge,
  type CanvasNode,
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
  createWorkspaceLink,
  cycleTimelineTaskStatus,
  DEFAULT_CARD_WIDTHS,
  deriveSummary,
  getBranchChildCount,
  MOTION_TOKENS,
  resolveTheme,
  summarizeTimelineTasks,
  type ThemeId,
  type Workspace,
  type WorkspaceLink,
  wouldCreateCycle,
} from "@adhd-brainstorm/shared";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { generateStorageId, type StorageAdapter } from "../adapters/storage.js";
import {
  type CameraState,
  computeReleaseVelocity,
  createCamera,
  fitBoundsToCamera,
  type Point2D,
  type PointerSample,
  screenToWorld,
  stepCameraInertia,
  worldToScreen,
  zoomAtPoint,
} from "../canvas/camera.js";
import {
  type AtlasRenderEdge,
  type AtlasRenderNode,
  Canvas2DRenderer,
  type CanvasRenderer,
  type WorkspaceNodeGeometry,
} from "../canvas/canvasRenderer.js";
import {
  classifyPointerGesture,
  classifySafariGesture,
  classifyWheelGesture,
} from "../canvas/gestures.js";
import { computeDomMountHysteresis, computeLodMetrics } from "../canvas/lod.js";
import { clamp, lerp, sanitizeZoom } from "../canvas/math.js";
import {
  type AvoidanceRequest,
  PhysicsEngine,
  type PointerFieldState,
} from "../canvas/physicsEngine.js";
import {
  CONSERVATIVE_CARD_HEIGHTS,
  placeIndependentCard,
  placeIndependentCards,
  placeParentedBranches,
  SPAWN_AI_BRANCH_WIDTH_PX,
} from "../canvas/placement.js";
import { OverPullController, PortalFlipController, type PortalMode } from "../canvas/portalFlip.js";
import { buildMockAiAnswer, createDemoDataset, pickMockModel } from "../data/demoDataset.js";
import {
  downloadMarkdownFile,
  exportAtlasToMarkdown,
  exportWorkspaceToMarkdown,
  sanitizeMarkdownFilename,
} from "../export/markdownExport.js";
import { APP_METADATA } from "../health.js";
import {
  type SyncRuntimeConfig,
  useCloudAndModelRuntime,
} from "../hooks/useCloudAndModelRuntime.js";
import {
  canvasEdgeToSyncInput,
  canvasNodeToSyncInput,
  createDefaultWebStorage,
  loadSpatialStateFromStorage,
  resetDemoDatasetInStorage,
  seedDemoDatasetIntoStorage,
  workspaceLinkToSyncInput,
  workspaceToSyncInput,
} from "../persistence/spatialPersistence.js";
import { MockStreamEngine } from "../stream/mockStreamEngine.js";
import type { StreamCoordinatorEvent } from "../stream/streamCoordinator.js";
import { AiBranchCard, type AnchorLinkTarget, type PendingEdgeLinkState } from "./AiBranchCard.js";
import { ExportDrawer } from "./ExportDrawer.js";
import { LabPanel, type LabTuningParams } from "./LabPanel.js";
import { ModelDrawer } from "./ModelDrawer.js";
import { NoteCard } from "./NoteCard.js";
import {
  type ActiveTextSelection,
  type SelectionBarAction,
  SelectionFloatingBar,
} from "./SelectionFloatingBar.js";
import { getSyncMicroBadgeLabel, SyncDrawer } from "./SyncDrawer.js";
import { TimelineTaskCard, type TimelineTaskEditPatch } from "./TimelineTaskCard.js";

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

const VIEWPORT_BUFFER_PX = 200;
const EMPTY_ANCHORS: readonly AnchorLinkTarget[] = [];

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

function atlasNodeRadius(cardCount: number): number {
  return clamp(3.5 + 1.6 * Math.sqrt(Math.max(1, cardCount)), 5, 20);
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
): string | null {
  const safeZoom = sanitizeZoom(cam.zoom, 1);
  const centerX = viewportWidth / 2;
  const centerY = viewportHeight / 2;
  let bestId: string | null = null;
  let bestDist = Infinity;

  for (const node of nodes) {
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

function computeInitialWorkspaceCamera(
  wsId: string | null,
  content: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }>,
  width: number,
  height: number,
): CameraState {
  if (!wsId) {
    return createCamera(200, 180, 0.82);
  }
  const bundle = content[wsId];
  if (!bundle || bundle.nodes.length === 0) {
    return createCamera(width / 2, height / 2, 0.78);
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of bundle.nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + (node.height ?? 240));
  }
  return fitBoundsToCamera({ minX, minY, maxX, maxY }, width, height, 0.78);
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
}

type OpenDrawerKind = "none" | "model" | "sync" | "export";

export function SpatialApp({
  forceLab,
  initialWorkspaceId = null,
  storage: injectedStorage,
  fetchImpl,
  syncConfig,
  onNavigate,
}: SpatialAppProps = {}) {
  const ownedStorageRef = useRef<boolean>(injectedStorage === undefined);
  const storageRef = useRef<StorageAdapter | null>(null);
  if (storageRef.current === null) {
    storageRef.current = injectedStorage ?? createDefaultWebStorage();
  }
  const storage = storageRef.current;
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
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
  const initialViewport = useMemo(
    () => ({
      width: typeof window !== "undefined" ? window.innerWidth || 1280 : 1280,
      height: typeof window !== "undefined" ? window.innerHeight || 800 : 800,
    }),
    [],
  );
  const initialWsCamera = useMemo(
    () =>
      computeInitialWorkspaceCamera(
        initialWorkspaceId,
        initialData.workspaceContent,
        initialViewport.width,
        initialViewport.height,
      ),
    [
      initialData.workspaceContent,
      initialViewport.height,
      initialViewport.width,
      initialWorkspaceId,
    ],
  );

  // ===== Discrete React State (NEVER updated at 60fps for transient physics coordinates) =====
  const [workspaces, setWorkspaces] = useState<Workspace[]>(initialData.workspaces);
  const [workspaceLinks, setWorkspaceLinks] = useState<WorkspaceLink[]>(initialData.workspaceLinks);
  const [workspaceContent, setWorkspaceContent] = useState(initialData.workspaceContent);

  const [theme, setTheme] = useState<ThemeId>("paper");
  const [reducedMotion, setReducedMotion] = useState<boolean>(readInitialReducedMotion);
  const [labParams, setLabParams] = useState<LabTuningParams>(DEFAULT_LAB_PARAMS);
  const [uiMode, setUiMode] = useState<PortalMode>(initialWorkspaceId ? "workspace" : "atlas");
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(initialWorkspaceId);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [flashingNodeId, setFlashingNodeId] = useState<string | null>(null);
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [activeSelection, setActiveSelection] = useState<ActiveTextSelection | null>(null);
  const [focusedAtlasId, setFocusedAtlasId] = useState<string | null>(null);
  const [atlasRotated, setAtlasRotated] = useState(false);

  const [creatingTopic, setCreatingTopic] = useState(false);
  const [newTopicTitle, setNewTopicTitle] = useState("");
  const [domMounted, setDomMounted] = useState(true);
  const [openDrawer, setOpenDrawer] = useState<OpenDrawerKind>("none");
  const [thinkingByNodeId, setThinkingByNodeId] = useState<Record<string, string>>({});
  const [pendingEdgeLink, setPendingEdgeLink] = useState<PendingEdgeLinkState | null>(null);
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
  const workspaceLayerRef = useRef<HTMLDivElement | null>(null);
  const atlasCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const lodLabelRef = useRef<HTMLSpanElement | null>(null);
  const overPullRef = useRef<HTMLDivElement | null>(null);

  const atlasRendererRef = useRef<CanvasRenderer | null>(null);
  const wsRendererRef = useRef<CanvasRenderer | null>(null);
  const atlasPhysicsRef = useRef<PhysicsEngine>(new PhysicsEngine("atlas"));
  const wsPhysicsRef = useRef<PhysicsEngine>(new PhysicsEngine("workspace_near_mid"));
  const portalRef = useRef<PortalFlipController>(
    new PortalFlipController({ reducedMotion: readInitialReducedMotion() }),
  );
  const overPullCtrlRef = useRef<OverPullController>(new OverPullController());
  const lastOverPullOpacityRef = useRef<number>(0);
  const lastPressedNodeIdRef = useRef<string | null>(null);
  const streamEngineRef = useRef<MockStreamEngine>(new MockStreamEngine(3));

  const atlasCamRef = useRef<CameraState>(createCamera(640, 420, 1));
  const wsCamRef = useRef<CameraState>(initialWsCamera);
  const savedCamerasRef = useRef<Map<string, CameraState>>(new Map());
  const seededStreamWorkspacesRef = useRef<Set<string>>(new Set());

  const viewportSizeRef = useRef<{ width: number; height: number }>(initialViewport);

  const cardElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const cardHeightsRef = useRef<Map<string, number>>(new Map());
  const cardAnchorsRef = useRef<Map<string, Map<string, number>>>(new Map());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  const hoveredCardIdsRef = useRef<Set<string>>(new Set());
  const focusedCardIdsRef = useRef<Set<string>>(new Set());
  const readingCardIdRef = useRef<string | null>(null);
  const highlightedEdgeTargetRef = useRef<string | null>(null);
  const movingUntilMsRef = useRef<number>(0);
  const farZoomIdleSinceMsRef = useRef<number | null>(null);
  const domMountedRef = useRef<boolean>(true);
  const visibleNodeIdsRef = useRef<ReadonlySet<string>>(visibleNodeIds);
  const mockModelIndexRef = useRef<number>(0);
  const reloadSeqRef = useRef<number>(0);
  const localMutationSeqRef = useRef<number>(0);
  const isFreshDemoSessionRef = useRef<boolean>(false);
  const demoPreviewStreamNodeIdsRef = useRef<Set<string>>(new Set());
  const pendingDeferredBranchEdgesRef = useRef<Map<string, CanvasEdge[]>>(new Map());
  const flashTimerRef = useRef<number | null>(null);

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
  const activeSelectionRef = useRef(activeSelection);
  activeSelectionRef.current = activeSelection;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const openDrawerRef = useRef(openDrawer);
  openDrawerRef.current = openDrawer;
  const pendingEdgeLinkRef = useRef(pendingEdgeLink);
  pendingEdgeLinkRef.current = pendingEdgeLink;
  const thinkingByNodeIdRef = useRef(thinkingByNodeId);
  thinkingByNodeIdRef.current = thinkingByNodeId;
  const draggingCardIdRef = useRef(draggingCardId);
  draggingCardIdRef.current = draggingCardId;
  const cardDragRef = useRef<{
    nodeId: string;
    pointerId: number;
    captureEl: HTMLElement | null;
    startClientX: number;
    startClientY: number;
    startNodeX: number;
    startNodeY: number;
    moved: boolean;
  } | null>(null);
  const streamCoordinatorLookupRef = useRef<{
    current: { getNodeStatus(nodeId: string): string | null } | null;
  } | null>(null);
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

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = null;
      }
    };
  }, []);

  const enqueuePersist = useCallback(
    (task: () => Promise<void>) => {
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

  const returnToAtlasImmediately = useCallback(() => {
    hoveredCardIdsRef.current.clear();
    focusedCardIdsRef.current.clear();
    selectedNodeIdRef.current = null;
    setSelectedNodeId(null);
    pendingEdgeLinkRef.current = null;
    setPendingEdgeLink(null);
    activeSelectionRef.current = null;
    setActiveSelection(null);
    wsPhysicsRef.current.setSelectionActive(false, performance.now());
    wsPhysicsRef.current.setFrozenNodes(new Set(), performance.now());
    setDraggingCardId(null);
    readingCardIdRef.current = null;
    activeWorkspaceIdRef.current = null;
    setActiveWorkspaceId(null);
    const emptyVisible = new Set<string>();
    visibleNodeIdsRef.current = emptyVisible;
    setVisibleNodeIds(emptyVisible);
    overPullCtrlRef.current.reset();
    if (overPullRef.current) {
      overPullRef.current.style.opacity = "0";
    }
    lastOverPullOpacityRef.current = 0;
    portalRef.current.snapToAtlas();
    setUiMode("atlas");
  }, []);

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
        const activeCardEl = document.activeElement.closest<HTMLElement>("[data-node-id]");
        const activeCardId = activeCardEl?.dataset.nodeId;
        if (
          activeCardId &&
          (document.activeElement.tagName === "INPUT" ||
            document.activeElement.tagName === "TEXTAREA" ||
            document.activeElement.isContentEditable)
        ) {
          protectedIds.add(activeCardId);
        }
      }
      if (draggingCardIdRef.current) {
        protectedIds.add(draggingCardIdRef.current);
      }
      if (cardDragRef.current?.nodeId) {
        protectedIds.add(cardDragRef.current.nodeId);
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
          prevNode?.kind === "ai_branch" &&
          (prevNode.aiMeta.status === "streaming" || prevNode.aiMeta.status === "queued")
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
          const nextNodes = incomingBundle.nodes.map((incomingNode) => {
            const prevNode = prevById.get(incomingNode.id);
            if (prevNode && isNodeProtected(incomingNode.id, prevNode)) {
              return prevNode;
            }
            return incomingNode;
          });
          merged[wsId] = {
            nodes: nextNodes,
            edges: incomingBundle.edges,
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

      setWorkspaces(hydrated.workspaces);
      setWorkspaceLinks(hydrated.workspaceLinks);
      setWorkspaceContent(mergeContent);
      setThinkingByNodeId(mergeThinking);

      workspacesRef.current = hydrated.workspaces;
      workspaceLinksRef.current = hydrated.workspaceLinks;
      workspaceContentRef.current = mergedSnapshot;
      thinkingByNodeIdRef.current = mergedThinkingSnapshot;

      const currentWsId = activeWorkspaceIdRef.current;
      if (currentWsId && !mergedSnapshot[currentWsId]) {
        returnToAtlasImmediately();
        return;
      }

      if (currentWsId && mergedSnapshot[currentWsId]) {
        const activeNodes = mergedSnapshot[currentWsId].nodes;
        if (
          selectedNodeIdRef.current &&
          !activeNodes.some((n) => n.id === selectedNodeIdRef.current)
        ) {
          selectedNodeIdRef.current = null;
          setSelectedNodeId(null);
        }
        if (
          pendingEdgeLinkRef.current &&
          !activeNodes.some((n) => n.id === pendingEdgeLinkRef.current?.sourceNodeId)
        ) {
          pendingEdgeLinkRef.current = null;
          setPendingEdgeLink(null);
        }
        const { width, height } = viewportSizeRef.current;
        if (mode === "initial") {
          wsCamRef.current = computeInitialWorkspaceCamera(
            currentWsId,
            mergedSnapshot,
            width,
            height,
          );
        }
        const nextVisible = computeVisibleNodeIds(
          activeNodes,
          cardHeightsRef.current,
          wsCamRef.current,
          width,
          height,
        );
        visibleNodeIdsRef.current = nextVisible;
        setVisibleNodeIds(nextVisible);
      }
    },
    [returnToAtlasImmediately],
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
      if (event.type === "thinking") {
        setThinkingByNodeId((prev) => ({ ...prev, [event.nodeId]: event.thinking }));
        return;
      }

      if (event.type === "queued" || event.type === "start") {
        clearThinkingForNode(event.nodeId);
      } else if (event.type === "terminal") {
        localMutationSeqRef.current += 1;
        const res = event.result;
        if (res.thinking.length > 0) {
          setThinkingByNodeId((prev) => ({ ...prev, [res.nodeId]: res.thinking }));
        } else {
          clearThinkingForNode(res.nodeId);
        }

        // Flush deferred branch edges into local_outbox ONLY once the real stream finishes
        // cleanly (`completed` or clean `aborted` without persistence `errorCode`), preventing
        // dangling edges in D1 while streaming, on error, or when node persistence itself failed.
        if (res.status === "completed" || (res.status === "aborted" && !res.errorCode)) {
          const deferredEdges = pendingDeferredBranchEdgesRef.current.get(res.nodeId) ?? [];
          pendingDeferredBranchEdgesRef.current.delete(res.nodeId);
          void enqueuePersist(async () => {
            const flushedEdgeIds = new Set<string>();
            let enqueuedCount = 0;

            for (const edge of deferredEdges) {
              const latestEdge = await storage.getEntity("edges", edge.id);
              if (latestEdge && latestEdge.deleted_at === null) {
                await storage.putEntity("edges", latestEdge, { skipOutbox: false });
                flushedEdgeIds.add(latestEdge.id);
                enqueuedCount += 1;
              }
            }

            // Recover any persisted `seq === 0` deferred branch edges targeting this node even
            // across a failed stream -> page reload (which clears in-memory refs) -> retry cycle.
            const targetNodeRecord = await storage.getEntity("nodes", res.nodeId);
            if (targetNodeRecord && targetNodeRecord.deleted_at === null) {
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

            if (enqueuedCount > 0) {
              await notifyLocalMutationRef.current();
            }
          });
        }
      }

      const clock = formatCurrentClock();
      setWorkspaceContent((prev) => {
        let changed = false;
        const next: typeof prev = { ...prev };
        for (const [wsId, bundle] of Object.entries(prev)) {
          let wsChanged = false;
          const nextNodes = bundle.nodes.map((node) => {
            if (node.kind !== "ai_branch") return node;
            const targetId = event.type === "terminal" ? event.result.nodeId : event.nodeId;
            if (node.id !== targetId) return node;
            wsChanged = true;

            if (event.type === "queued") {
              return {
                ...node,
                content: "",
                aiMeta: {
                  ...node.aiMeta,
                  status: "queued" as const,
                  timestampLabel: "排队中",
                  error: undefined,
                },
              };
            }
            if (event.type === "start") {
              return {
                ...node,
                aiMeta: {
                  ...node.aiMeta,
                  model: event.model,
                  status: "streaming" as const,
                  timestampLabel: "生成中",
                  error: undefined,
                },
              };
            }
            if (event.type === "delta") {
              return {
                ...node,
                content: event.content,
                updatedAt: Date.now(),
                aiMeta: {
                  ...node.aiMeta,
                  status: "streaming" as const,
                },
              };
            }
            if (event.type === "terminal") {
              const res = event.result;
              const terminalClock = res.timestampLabel || clock;
              const terminalTimestamp = res.completedAt ?? Date.now();
              return {
                ...node,
                content: res.content,
                summary: deriveSummary(res.content || node.prompt),
                updatedAt: terminalTimestamp,
                aiMeta: {
                  ...node.aiMeta,
                  status: res.status,
                  timestampLabel:
                    res.status === "completed" || res.status === "aborted" ? terminalClock : "出错",
                  ...(res.errorMessage !== undefined
                    ? { error: res.errorMessage }
                    : { error: undefined }),
                  ...(res.status === "completed" ? { completedAt: terminalTimestamp } : {}),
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
    [clearThinkingForNode, enqueuePersist, storage],
  );

  const cloudRuntime = useCloudAndModelRuntime({
    storage,
    fetchImpl,
    syncConfig,
    onNavigate,
    onRemoteDataApplied: reloadStateFromStorage,
    onFlushPendingPersistence: flushPendingPersistence,
    onStreamEvent: handleStreamCoordinatorEvent,
  });
  streamCoordinatorLookupRef.current = cloudRuntime.streamCoordinatorRef;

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
        }
        await cloudRuntime.refreshProfilesAndOutbox();
        return;
      }
      isFreshDemoSessionRef.current = false;
      if (localMutationSeqRef.current === seqBeforeHydration) {
        applyHydratedStateSafely(hydrated, "initial");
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
    reloadStateFromStorage,
    storage,
  ]);

  const persistNodeToStorage = useCallback(
    (node: CanvasNode, options?: { skipOutbox?: boolean }) => {
      const thinking = thinkingByNodeIdRef.current[node.id];
      return enqueuePersist(async () => {
        await storage.putEntity(
          "nodes",
          canvasNodeToSyncInput(node, thinking && thinking.length > 0 ? { thinking } : undefined),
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

  // Atlas pointer interaction state
  const pointerFieldRef = useRef<PointerFieldState>({
    x: -10000,
    y: -10000,
    velocityPxPerSec: 0,
    inside: false,
  });
  const pointerLastTimeRef = useRef<number>(0);
  const hoveredAtlasIdRef = useRef<string | null>(null);
  const hoverDurationSecRef = useRef<number>(0);
  const atlasDragRef = useRef<{
    nodeId: string;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const atlasPanRef = useRef<{
    startX: number;
    startY: number;
    camX: number;
    camY: number;
    history: PointerSample[];
  } | null>(null);
  const atlasRotRef = useRef<{
    active: boolean;
    baseAngle: number;
    pivotX: number;
    pivotY: number;
  }>({ active: false, baseAngle: 0, pivotX: 0, pivotY: 0 });

  // Workspace pointer interaction state
  const wsPanRef = useRef<{
    startX: number;
    startY: number;
    camX: number;
    camY: number;
    history: PointerSample[];
  } | null>(null);
  const safariGestureRef = useRef<{ scale: number; rotation: number } | null>(null);
  const selectionTimerRef = useRef<number | null>(null);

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
    const next = computeVisibleNodeIds(
      bundle.nodes,
      cardHeightsRef.current,
      wsCamRef.current,
      width,
      height,
    );
    if (!setsEqual(visibleNodeIdsRef.current, next)) {
      visibleNodeIdsRef.current = next;
      setVisibleNodeIds(next);
    }
  }, []);

  /**
   * Measures card height & anchor offsets outside the RAF write loop (zero layout thrashing)
   * and triggers 500ms-throttled downward-only avoidance when a streaming card grows taller.
   */
  const measureCardLayout = useCallback((nodeId: string, el: HTMLElement) => {
    const h = el.offsetHeight;
    if (h > 0) {
      const prevH = cardHeightsRef.current.get(nodeId) ?? 0;
      cardHeightsRef.current.set(nodeId, h);
      wsPhysicsRef.current.updateNodeHeight(nodeId, h);

      if (prevH > 0 && h > prevH + 1) {
        const wsId = activeWorkspaceIdRef.current;
        const node = wsId
          ? workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === nodeId)
          : undefined;
        if (node && node.kind === "ai_branch" && node.aiMeta.status === "streaming") {
          wsPhysicsRef.current.requestStreamingGrowthAvoidance(
            {
              candidateId: node.id,
              x: node.x,
              y: node.y,
              width: node.width,
              height: h,
            },
            performance.now(),
          );
        }
      }
    }

    if (el.dataset.nodeKind === "ai_branch") {
      const anchorButtons = el.querySelectorAll<HTMLElement>("[data-anchor-to]");
      if (anchorButtons.length > 0) {
        const anchorMap = new Map<string, number>();
        for (const btn of anchorButtons) {
          const targetId = btn.dataset.anchorTo;
          if (targetId) {
            anchorMap.set(targetId, btn.offsetTop + btn.offsetHeight / 2);
          }
        }
        cardAnchorsRef.current.set(nodeId, anchorMap);
      } else {
        cardAnchorsRef.current.delete(nodeId);
      }
    }
  }, []);

  // ===== Shared ResizeObserver for Card Heights & Anchor Offsets =====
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
        }
      }
    });
    resizeObserverRef.current = observer;
    for (const [nodeId, el] of cardElementsRef.current.entries()) {
      observer.observe(el);
      measureCardLayout(nodeId, el);
    }
    return () => {
      observer.disconnect();
      resizeObserverRef.current = null;
    };
  }, [measureCardLayout]);

  // Clean up one-shot flash timer on unmount
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
    };
  }, []);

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
      setReducedMotion(event.matches);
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

  // ===== Sync Theme & Reduced Motion to DOM + Canvas Renderers =====
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const resolved = resolveTheme(theme);
    atlasRendererRef.current?.setTheme(resolved);
    wsRendererRef.current?.setTheme(resolved);
  }, [theme]);

  useEffect(() => {
    document.body.classList.toggle("reduced-motion", reducedMotion);
    portalRef.current.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  // Sync Lab tuning parameters into PhysicsEngine & PortalFlipController
  useEffect(() => {
    atlasPhysicsRef.current.updateConfig({
      ka: labParams.ka,
      kl: labParams.kl,
      c: labParams.c,
    });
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

  // Sync Atlas graph into Atlas PhysicsEngine
  useEffect(() => {
    atlasPhysicsRef.current.loadGraph(
      workspaces.map((ws) => ({
        id: ws.id,
        x: ws.x,
        y: ws.y,
        radius: atlasNodeRadius(ws.cardCount),
      })),
      workspaceLinks.map((link) => ({
        sourceId: link.sourceWorkspaceId,
        targetId: link.targetWorkspaceId,
        weight: link.weight,
      })),
    );
  }, [workspaces, workspaceLinks]);

  // Sync active workspace nodes into Workspace PhysicsEngine & visible node set
  useEffect(() => {
    if (!activeWorkspaceId) {
      return;
    }
    const bundle = workspaceContent[activeWorkspaceId];
    if (!bundle) {
      return;
    }
    wsPhysicsRef.current.loadGraph(
      bundle.nodes.map((node) => ({
        id: node.id,
        x: node.x,
        y: node.y,
        radius: 10,
        width: node.width,
        height: cardHeightsRef.current.get(node.id) ?? node.height ?? 210,
      })),
      bundle.edges.map((edge) => ({
        sourceId: edge.sourceNodeId,
        targetId: edge.targetNodeId,
        weight: edge.kind === "branch" ? 1 : MOTION_TOKENS.network.weakWeight,
      })),
    );
    syncVisibleNodeIds();
  }, [activeWorkspaceId, workspaceContent, syncVisibleNodeIds]);

  // ===== Workspace Entry & Exit Helpers =====
  const fitWorkspaceCamera = useCallback((wsId: string) => {
    const saved = savedCamerasRef.current.get(wsId);
    if (saved) {
      wsCamRef.current = { ...saved, vx: 0, vy: 0 };
      return;
    }
    const { width, height } = viewportSizeRef.current;
    wsCamRef.current = computeInitialWorkspaceCamera(
      wsId,
      workspaceContentRef.current,
      width,
      height,
    );
  }, []);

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
    (wsId: string) => {
      const now = performance.now();
      const isReversingSame =
        portalRef.current.getMode() === "exiting" && portalRef.current.getActiveNodeId() === wsId;

      hoveredCardIdsRef.current.clear();
      focusedCardIdsRef.current.clear();
      selectedNodeIdRef.current = null;
      setSelectedNodeId(null);
      wsPhysicsRef.current.clearFrozenCooldowns();
      clearActiveSelection(now);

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
        );
        syncFrozenCards();
      }
      syncVisibleNodeIds();

      portalRef.current.startEnter(wsId, now);
      setUiMode(portalRef.current.getMode());
      hoveredAtlasIdRef.current = null;
    },
    [
      clearActiveSelection,
      fitWorkspaceCamera,
      startDemoStreamsForWorkspace,
      syncFrozenCards,
      syncVisibleNodeIds,
    ],
  );

  const exitWorkspace = useCallback(() => {
    const now = performance.now();
    const wsId = activeWorkspaceIdRef.current;
    if (wsId) {
      savedCamerasRef.current.set(wsId, { ...wsCamRef.current });
    }
    hoveredCardIdsRef.current.clear();
    focusedCardIdsRef.current.clear();
    selectedNodeIdRef.current = null;
    setSelectedNodeId(null);
    readingCardIdRef.current = null;
    clearActiveSelection(now);

    overPullCtrlRef.current.reset();
    if (overPullRef.current) {
      overPullRef.current.style.opacity = "0";
    }
    lastOverPullOpacityRef.current = 0;

    const canceledPressId = portalRef.current.startExit();
    if (canceledPressId) {
      atlasPhysicsRef.current.setNodePress(canceledPressId, 0);
      if (lastPressedNodeIdRef.current === canceledPressId) {
        lastPressedNodeIdRef.current = null;
      }
    }
    setUiMode(portalRef.current.getMode());
  }, [clearActiveSelection]);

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

      const completedNodesToPersist: AiBranchNode[] = [];
      for (const bundle of Object.values(workspaceContentRef.current)) {
        for (const node of bundle.nodes) {
          if (node.kind !== "ai_branch") continue;
          const upd = updateMap.get(node.id);
          if (!upd?.completed) continue;
          if (demoPreviewStreamNodeIdsRef.current.delete(node.id)) {
            continue;
          }
          completedNodesToPersist.push({
            ...node,
            content: upd.content,
            summary: deriveSummary(upd.content),
            updatedAt: nowMs,
            aiMeta: {
              ...node.aiMeta,
              status: "completed" as const,
              timestampLabel: clock,
            },
          });
        }
      }

      setWorkspaceContent((prev) => {
        let changed = false;
        const next: typeof prev = { ...prev };
        for (const [wsId, bundle] of Object.entries(prev)) {
          let wsChanged = false;
          const nextNodes = bundle.nodes.map((node) => {
            if (node.kind !== "ai_branch") return node;
            const upd = updateMap.get(node.id);
            if (!upd) return node;
            wsChanged = true;
            return {
              ...node,
              content: upd.content,
              summary: upd.completed ? deriveSummary(upd.content) : node.summary,
              updatedAt: nowMs,
              aiMeta: {
                ...node.aiMeta,
                status: upd.completed ? ("completed" as const) : ("streaming" as const),
                timestampLabel: upd.completed ? clock : node.aiMeta.timestampLabel,
              },
            };
          });
          if (wsChanged) {
            changed = true;
            next[wsId] = { ...bundle, nodes: nextNodes };
          }
        }
        return changed ? next : prev;
      });

      if (updates.some((u) => u.completed)) {
        localMutationSeqRef.current += 1;
      }

      for (const completed of completedNodesToPersist) {
        localMutationSeqRef.current += 1;
        void persistNodeToStorage(completed);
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
      for (const canvas of [atlasCanvas, wsCanvas]) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      atlasRenderer.resize(width, height, dpr);
      wsRenderer.resize(width, height, dpr);
      syncVisibleNodeIds();
    };

    handleResize();
    atlasCamRef.current.x = viewportSizeRef.current.width / 2;
    atlasCamRef.current.y = viewportSizeRef.current.height / 2;
    window.addEventListener("resize", handleResize);

    const fontUi =
      getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim() ||
      "system-ui, sans-serif";

    let rafId = 0;
    let lastTime = performance.now();
    let prevMode: PortalMode = portalRef.current.getMode();

    const frame = (nowMs: number) => {
      const dtSec = Math.min(
        MOTION_TOKENS.network.maxDtSec,
        Math.max(0.001, (nowMs - lastTime) / 1000),
      );
      lastTime = nowMs;
      const nowSec = nowMs / 1000;
      const { width, height } = viewportSizeRef.current;

      // 1. Step Portal Flip transition
      const portal = portalRef.current;
      const stepRes = portal.step(dtSec, nowMs);
      const activeNodeId = portal.getActiveNodeId();

      if (stepRes.clearedPressNodeId) {
        atlasPhysicsRef.current.setNodePress(stepRes.clearedPressNodeId, 0);
        if (lastPressedNodeIdRef.current === stepRes.clearedPressNodeId) {
          lastPressedNodeIdRef.current = null;
        }
      }

      if (activeNodeId && stepRes.pressFactor > 0) {
        if (lastPressedNodeIdRef.current && lastPressedNodeIdRef.current !== activeNodeId) {
          atlasPhysicsRef.current.setNodePress(lastPressedNodeIdRef.current, 0);
        }
        atlasPhysicsRef.current.setNodePress(activeNodeId, stepRes.pressFactor);
        lastPressedNodeIdRef.current = activeNodeId;
      } else if (lastPressedNodeIdRef.current) {
        atlasPhysicsRef.current.setNodePress(lastPressedNodeIdRef.current, 0);
        lastPressedNodeIdRef.current = null;
      }

      if (stepRes.justLandedNodeId && !reducedMotionRef.current) {
        atlasPhysicsRef.current.triggerLandingBounce(stepRes.justLandedNodeId, 0.12);
      }

      if (stepRes.mode !== prevMode) {
        prevMode = stepRes.mode;
        setUiMode(stepRes.mode);
      }

      // Compute node screen position for portal anchor
      const anchorNode = activeNodeId ? atlasPhysicsRef.current.getNode(activeNodeId) : undefined;
      const anchorScreen = anchorNode
        ? worldToScreen(atlasCamRef.current, anchorNode.px, anchorNode.py)
        : { x: width / 2, y: height / 2 };
      const anchorRadius = anchorNode
        ? anchorNode.radius * Math.sqrt(sanitizeZoom(atlasCamRef.current.zoom, 1))
        : 12;

      const visual = portal.computeVisualState(
        anchorScreen.x,
        anchorScreen.y,
        anchorRadius,
        width,
        height,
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
        // Let pointer events pass through to Atlas during exit so clicking a node reverses exiting -> entering.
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

      // 2. Render Atlas when visible
      if (visual.atlasVisible) {
        if (!atlasPanRef.current) {
          stepCameraInertia(atlasCamRef.current, dtSec);
        }

        atlasPhysicsRef.current.step(dtSec, {
          nowMs,
          camera: atlasCamRef.current,
          pointer: pointerFieldRef.current,
          reducedMotion: reducedMotionRef.current,
          panning: atlasPanRef.current !== null,
        });

        // Pick hovered Atlas node (sub-linear visual hit radius aligned with rendered radius)
        const pointer = pointerFieldRef.current;
        let nextHoverId: string | null = null;
        if (
          (visual.mode === "atlas" || visual.mode === "exiting") &&
          !atlasDragRef.current &&
          !atlasPanRef.current &&
          !atlasRotRef.current.active &&
          pointer.inside
        ) {
          let bestDist = Infinity;
          for (const ws of workspacesRef.current) {
            const pNode = atlasPhysicsRef.current.getNode(ws.id);
            if (!pNode) continue;
            const pos = worldToScreen(atlasCamRef.current, pNode.px, pNode.py);
            const dist = Math.hypot(pos.x - pointer.x, pos.y - pointer.y);
            const hitR = atlasNodeHitRadius(pNode.radius, atlasCamRef.current.zoom);
            if (dist < hitR && dist < bestDist) {
              bestDist = dist;
              nextHoverId = ws.id;
            }
          }
        }
        if (nextHoverId !== hoveredAtlasIdRef.current) {
          hoveredAtlasIdRef.current = nextHoverId;
          hoverDurationSecRef.current = 0;
        } else {
          hoverDurationSecRef.current += dtSec;
        }

        atlasCanvas.style.cursor = nextHoverId
          ? "pointer"
          : atlasPanRef.current
            ? "grabbing"
            : "default";

        const renderNodes: AtlasRenderNode[] = [];
        for (const ws of workspacesRef.current) {
          const physics = atlasPhysicsRef.current.getNode(ws.id);
          if (!physics) continue;
          const wsBundle = workspaceContentRef.current[ws.id];
          const isStreaming =
            wsBundle?.nodes.some(
              (n) => n.kind === "ai_branch" && n.aiMeta.status === "streaming",
            ) ?? false;
          renderNodes.push({
            id: ws.id,
            label: ws.title,
            hub: ws.hub,
            cards: ws.cardCount,
            ageDays: ws.lastVisitedDaysAgo,
            streaming: isStreaming,
            physics,
          });
        }

        const renderEdges: AtlasRenderEdge[] = workspaceLinksRef.current.map((link) => ({
          id: link.id,
          sourceId: link.sourceWorkspaceId,
          targetId: link.targetWorkspaceId,
          weak: link.weak,
        }));

        atlasRenderer.renderAtlas({
          dtSec,
          nowSec,
          camera: atlasCamRef.current,
          pointer: pointerFieldRef.current,
          nodes: renderNodes,
          edges: renderEdges,
          hoveredNodeId: hoveredAtlasIdRef.current,
          hoverDurationSec: hoverDurationSecRef.current,
          focusedNodeId: focusedAtlasIdRef.current,
          transitionProgress: visual.mode === "atlas" ? 0 : visual.progress,
          targetNodeId: activeNodeId,
          diveScale: MOTION_TOKENS.portal.diveScale,
          reducedMotion: reducedMotionRef.current,
          fontUi,
        });

        if (visual.mode === "atlas" && lodLabelRef.current) {
          lodLabelRef.current.textContent = `总图谱  ${Math.round(atlasCamRef.current.zoom * 100)}%`;
        }
      }

      // 3. Render Workspace when visible
      if (visual.workspaceVisible) {
        if (!wsPanRef.current) {
          const moved = stepCameraInertia(wsCamRef.current, dtSec);
          if (moved) {
            movingUntilMsRef.current = nowMs + 150;
          }
        }

        // Step over-pull rubber spring (k=260, c=32) & sync hint banner opacity imperatively
        overPullCtrlRef.current.step(dtSec, nowMs, reducedMotionRef.current);
        const hintOpacity = overPullCtrlRef.current.getHintOpacity();
        if (Math.abs(hintOpacity - lastOverPullOpacityRef.current) > 1e-3 && overPullRef.current) {
          overPullRef.current.style.opacity = String(hintOpacity);
          lastOverPullOpacityRef.current = hintOpacity;
        }

        // Update visible card ID set ONLY when the set actually changes (zero per-frame setState)
        syncVisibleNodeIds();

        // Apply DOM mount hysteresis near Far LOD boundary (unmount z < 0.16 idle >= 300ms; mount z > 0.18)
        const camZoom = wsCamRef.current.zoom;
        if (camZoom < 0.16 && nowMs >= movingUntilMsRef.current && !wsPanRef.current) {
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
        wsPhysicsRef.current.setMode(lod.physicsActive ? "workspace_far" : "workspace_near_mid");

        const wsId = activeWorkspaceIdRef.current;
        const bundle = wsId ? workspaceContentRef.current[wsId] : undefined;

        // Track reading card closest to viewport center in near/mid LOD & keep frozen set in sync
        if (!lod.physicsActive && bundle) {
          const nextReadingId = findReadingCardId(
            bundle.nodes,
            cardHeightsRef.current,
            wsCamRef.current,
            width,
            height,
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
          panning: wsPanRef.current !== null,
        });

        // Persist newly settled avoidance coordinates once into workspaceContent & StorageAdapter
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
                void persistNodeToStorage(moved);
              }
            }
          }
        }

        // Update single transformed DOM container imperatively (zero 60fps React re-renders)
        const worldEl = worldRef.current;
        if (worldEl) {
          const cam = wsCamRef.current;
          worldEl.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})`;
          worldEl.style.setProperty("--near", lod.nearOpacity.toFixed(3));
          worldEl.style.setProperty("--mt", `${lod.midTitleFontSizePx.toFixed(2)}px`);
          worldEl.style.opacity = lod.domOpacity.toFixed(3);
          worldEl.style.visibility = lod.domOpacity < 0.01 ? "hidden" : "visible";
          worldEl.style.pointerEvents = lod.domInteractive ? "auto" : "none";
          worldEl.classList.toggle("is-moving", nowMs < movingUntilMsRef.current);
        }

        // Write-only DOM avoidance sync + cached geometry read (ZERO forced synchronous layout reads!)
        const renderGeoms: WorkspaceNodeGeometry[] = [];
        if (bundle) {
          for (const node of bundle.nodes) {
            const el = cardElementsRef.current.get(node.id);
            const pNode = wsPhysicsRef.current.getNode(node.id);
            if (el && pNode && !cardDragRef.current && pNode.avoiding) {
              el.style.left = `${pNode.px}px`;
              el.style.top = `${pNode.py}px`;
            }

            const cachedH = cardHeightsRef.current.get(node.id) ?? node.height ?? 210;
            const anchorOffsetYByTargetId = cardAnchorsRef.current.get(node.id);
            // PR #2 P2 #3: During near-view avoidance & card dragging, edges smoothly follow live pNode.px/py
            const followLivePhysics =
              pNode !== undefined && (pNode.avoiding || cardDragRef.current?.nodeId === node.id);

            renderGeoms.push({
              node,
              height: cachedH,
              renderX: followLivePhysics ? pNode.px : node.x,
              renderY: followLivePhysics ? pNode.py : node.y,
              // Far-LOD offset relative to true unrotated baseX/baseY (zero near-view drift!)
              offsetX: pNode && !followLivePhysics ? pNode.px - pNode.baseX : 0,
              offsetY: pNode && !followLivePhysics ? pNode.py - pNode.baseY : 0,
              textLength: node.content.length + node.title.length,
              streaming: node.kind === "ai_branch" && node.aiMeta.status === "streaming",
              anchorOffsetYByTargetId,
            });
          }

          wsRenderer.renderWorkspace({
            nowSec,
            camera: wsCamRef.current,
            lod,
            nodes: renderGeoms,
            edges: bundle.edges,
            highlightedEdgeTargetId: highlightedEdgeTargetRef.current,
            reducedMotion: reducedMotionRef.current,
          });
        }

        if (visual.mode !== "atlas" && lodLabelRef.current) {
          lodLabelRef.current.textContent = `${lod.label}  ${Math.round(wsCamRef.current.zoom * 100)}%`;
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
  }, [persistNodeToStorage, syncFrozenCards, syncVisibleNodeIds]);

  // ===== Atlas Pointer & Wheel/Gesture Handlers =====
  const pickAtlasNode = useCallback((clientX: number, clientY: number): string | null => {
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const ws of workspacesRef.current) {
      const pNode = atlasPhysicsRef.current.getNode(ws.id);
      if (!pNode) continue;
      const pos = worldToScreen(atlasCamRef.current, pNode.px, pNode.py);
      const dist = Math.hypot(pos.x - clientX, pos.y - clientY);
      const hitR = atlasNodeHitRadius(pNode.radius, atlasCamRef.current.zoom);
      if (dist < hitR && dist < bestDist) {
        bestDist = dist;
        bestId = ws.id;
      }
    }
    return bestId;
  }, []);

  const handleAtlasPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      const mode = portalRef.current.getMode();
      if (mode === "exiting") {
        // Allow clicking a target node mid-exit to smoothly reverse exiting -> entering!
        const hitNodeId = pickAtlasNode(e.clientX, e.clientY);
        if (hitNodeId) {
          enterWorkspace(hitNodeId);
        }
        return;
      }
      if (mode !== "atlas") {
        return;
      }
      e.currentTarget.setPointerCapture?.(e.pointerId);
      const hitNodeId = pickAtlasNode(e.clientX, e.clientY);
      const action = classifyPointerGesture({ altKey: e.altKey, hitNodeId });

      if (action.kind === "rotate_graph") {
        const { width, height } = viewportSizeRef.current;
        const pivot = screenToWorld(atlasCamRef.current, width / 2, height / 2);
        atlasRotRef.current = {
          active: true,
          baseAngle: Math.atan2(e.clientY - height / 2, e.clientX - width / 2),
          pivotX: pivot.x,
          pivotY: pivot.y,
        };
        atlasPhysicsRef.current.beginRotation(pivot.x, pivot.y);
        return;
      }

      if (action.kind === "drag_node") {
        atlasDragRef.current = {
          nodeId: action.nodeId,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
        };
        atlasPhysicsRef.current.beginDrag(action.nodeId);
        return;
      }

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
    [enterWorkspace, pickAtlasNode],
  );

  const handleAtlasPointerMove = useCallback((e: ReactPointerEvent<HTMLCanvasElement>) => {
    const now = performance.now();
    const prev = pointerFieldRef.current;
    const dtMs = Math.max(1, now - pointerLastTimeRef.current);
    const speed = (Math.hypot(e.clientX - prev.x, e.clientY - prev.y) / dtMs) * 1000;
    pointerLastTimeRef.current = now;
    pointerFieldRef.current = {
      x: e.clientX,
      y: e.clientY,
      velocityPxPerSec: lerp(prev.velocityPxPerSec, speed, 0.3),
      inside: true,
    };

    if (atlasRotRef.current.active) {
      const { width, height } = viewportSizeRef.current;
      const angle =
        Math.atan2(e.clientY - height / 2, e.clientX - width / 2) - atlasRotRef.current.baseAngle;
      atlasPhysicsRef.current.applyRotationDelta(angle);
      setAtlasRotated(Math.abs(atlasPhysicsRef.current.getRotationRad()) > 0.01);
      return;
    }

    if (atlasDragRef.current) {
      const drag = atlasDragRef.current;
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
        drag.moved = true;
      }
      if (drag.moved) {
        const worldPos = screenToWorld(atlasCamRef.current, e.clientX, e.clientY);
        atlasPhysicsRef.current.moveDrag(drag.nodeId, worldPos.x, worldPos.y);
      }
      return;
    }

    if (atlasPanRef.current) {
      const pan = atlasPanRef.current;
      atlasCamRef.current.x = pan.camX + (e.clientX - pan.startX);
      atlasCamRef.current.y = pan.camY + (e.clientY - pan.startY);
      pan.history.push({ x: e.clientX, y: e.clientY, timeMs: now });
      while (pan.history.length > 2 && now - (pan.history[0]?.timeMs ?? now) > 80) {
        pan.history.shift();
      }
    }
  }, []);

  const handleAtlasPointerUp = useCallback(() => {
    const now = performance.now();
    if (atlasRotRef.current.active) {
      atlasRotRef.current.active = false;
      atlasPhysicsRef.current.endRotation(now);
      setAtlasRotated(Math.abs(atlasPhysicsRef.current.getRotationRad()) > 0.01);
      return;
    }

    if (atlasDragRef.current) {
      const drag = atlasDragRef.current;
      atlasDragRef.current = null;
      const committed = atlasPhysicsRef.current.endDrag(drag.moved);
      if (!drag.moved) {
        enterWorkspace(drag.nodeId);
      } else if (committed) {
        const targetWs = workspacesRef.current.find((ws) => ws.id === drag.nodeId);
        if (targetWs) {
          const updatedAt = Date.now();
          const updatedWs: Workspace = {
            ...targetWs,
            x: committed.x,
            y: committed.y,
            updatedAt,
          };
          localMutationSeqRef.current += 1;
          setWorkspaces((prev) =>
            prev.map((ws) =>
              ws.id === drag.nodeId ? { ...ws, x: committed.x, y: committed.y, updatedAt } : ws,
            ),
          );
          void persistWorkspaceToStorage(updatedWs);
        }
      }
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
    }
  }, [enterWorkspace, persistWorkspaceToStorage]);

  const handleAtlasPointerCancel = useCallback(() => {
    if (atlasRotRef.current.active) {
      atlasRotRef.current.active = false;
      atlasPhysicsRef.current.endRotation(performance.now());
      setAtlasRotated(Math.abs(atlasPhysicsRef.current.getRotationRad()) > 0.01);
    }
    if (atlasDragRef.current) {
      atlasDragRef.current = null;
      atlasPhysicsRef.current.endDrag(false);
    }
    atlasPanRef.current = null;
  }, []);

  // Native non-passive wheel & Safari gesture listeners for Atlas and Workspace
  useEffect(() => {
    const atlasCanvas = atlasCanvasRef.current;
    const wsLayer = workspaceLayerRef.current;
    if (!atlasCanvas || !wsLayer) {
      return;
    }

    const onAtlasWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (portalRef.current.getMode() !== "atlas") return;
      const action = classifyWheelGesture(e);
      if (action.kind === "pinch_zoom") {
        zoomAtPoint(
          atlasCamRef.current,
          e.clientX,
          e.clientY,
          action.scaleFactor,
          MOTION_TOKENS.lod.atlasMinZoom,
          MOTION_TOKENS.lod.atlasMaxZoom,
        );
      } else {
        atlasCamRef.current.x += action.dx;
        atlasCamRef.current.y += action.dy;
      }
    };

    const onAtlasGestureStart = (e: Event) => {
      const ge = e as SafariGestureEvent;
      ge.preventDefault();
      safariGestureRef.current = { scale: ge.scale || 1, rotation: ge.rotation || 0 };
      const { width, height } = viewportSizeRef.current;
      const pivot = screenToWorld(atlasCamRef.current, width / 2, height / 2);
      atlasPhysicsRef.current.beginRotation(pivot.x, pivot.y);
    };

    const onAtlasGestureChange = (e: Event) => {
      const ge = e as SafariGestureEvent;
      ge.preventDefault();
      const prev = safariGestureRef.current;
      if (!prev) return;
      const delta = classifySafariGesture(prev.scale, ge.scale, prev.rotation, ge.rotation);
      const { width, height } = viewportSizeRef.current;
      zoomAtPoint(
        atlasCamRef.current,
        ge.clientX ?? width / 2,
        ge.clientY ?? height / 2,
        delta.scaleFactor,
        MOTION_TOKENS.lod.atlasMinZoom,
        MOTION_TOKENS.lod.atlasMaxZoom,
      );
      if (Math.abs(delta.rotationDeltaRad) > 1e-4) {
        atlasPhysicsRef.current.applyRotationDelta((ge.rotation * Math.PI) / 180);
        setAtlasRotated(Math.abs(atlasPhysicsRef.current.getRotationRad()) > 0.01);
      }
      safariGestureRef.current = { scale: ge.scale, rotation: ge.rotation };
    };

    const onAtlasGestureEnd = () => {
      safariGestureRef.current = null;
      atlasPhysicsRef.current.endRotation(performance.now());
      setAtlasRotated(Math.abs(atlasPhysicsRef.current.getRotationRad()) > 0.01);
    };

    const onWsWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (portalRef.current.getMode() !== "workspace") return;
      const now = performance.now();
      if (activeSelectionRef.current !== null) {
        clearActiveSelection(now);
      }
      movingUntilMsRef.current = now + 150;

      const action = classifyWheelGesture(e);
      if (action.kind === "pinch_zoom") {
        const minZ = MOTION_TOKENS.lod.wsMinZoom;
        if (wsCamRef.current.zoom <= minZ * 1.005 && action.scaleFactor < 1) {
          // Continue pinching out past child minimum zoom ("捏回") triggers Portal Flip back to Atlas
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
      } else {
        wsCamRef.current.x += action.dx;
        wsCamRef.current.y += action.dy;
      }
      // NOTE: Zero per-frame setState here; RAF loop updates visibleNodeIds only if the visible ID set changes.
    };

    const onWsGestureStart = (e: Event) => {
      const ge = e as SafariGestureEvent;
      ge.preventDefault();
      safariGestureRef.current = { scale: ge.scale || 1, rotation: ge.rotation || 0 };
    };

    const onWsGestureChange = (e: Event) => {
      const ge = e as SafariGestureEvent;
      ge.preventDefault();
      const prev = safariGestureRef.current;
      if (!prev) return;
      const now = performance.now();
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
      overPullCtrlRef.current.endGesture();
    };

    atlasCanvas.addEventListener("wheel", onAtlasWheel, { passive: false });
    atlasCanvas.addEventListener("gesturestart", onAtlasGestureStart);
    atlasCanvas.addEventListener("gesturechange", onAtlasGestureChange);
    atlasCanvas.addEventListener("gestureend", onAtlasGestureEnd);

    wsLayer.addEventListener("wheel", onWsWheel, { passive: false });
    wsLayer.addEventListener("gesturestart", onWsGestureStart);
    wsLayer.addEventListener("gesturechange", onWsGestureChange);
    wsLayer.addEventListener("gestureend", onWsGestureEnd);

    return () => {
      atlasCanvas.removeEventListener("wheel", onAtlasWheel);
      atlasCanvas.removeEventListener("gesturestart", onAtlasGestureStart);
      atlasCanvas.removeEventListener("gesturechange", onAtlasGestureChange);
      atlasCanvas.removeEventListener("gestureend", onAtlasGestureEnd);

      wsLayer.removeEventListener("wheel", onWsWheel);
      wsLayer.removeEventListener("gesturestart", onWsGestureStart);
      wsLayer.removeEventListener("gesturechange", onWsGestureChange);
      wsLayer.removeEventListener("gestureend", onWsGestureEnd);
    };
  }, [clearActiveSelection, exitWorkspace]);

  // ===== Workspace Pan & Card Drag Handlers =====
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
      setDraggingCardId(null);
      const committed = wsPhysicsRef.current.endDrag(commit && drag.moved);
      const wsId = activeWorkspaceIdRef.current;
      if (commit && drag.moved && committed && wsId) {
        const bundle = workspaceContentRef.current[wsId];
        const targetNode = bundle?.nodes.find((node) => node.id === drag.nodeId);
        if (bundle && targetNode) {
          const movedStamp = Date.now();
          const movedNode: CanvasNode = {
            ...targetNode,
            x: committed.x,
            y: committed.y,
            updatedAt: movedStamp,
          };
          localMutationSeqRef.current += 1;
          setWorkspaceContent((prev) => {
            const cur = prev[wsId];
            if (!cur) return prev;
            return {
              ...prev,
              [wsId]: {
                ...cur,
                nodes: cur.nodes.map((node) =>
                  node.id === drag.nodeId
                    ? { ...node, x: committed.x, y: committed.y, updatedAt: movedStamp }
                    : node,
                ),
              },
            };
          });
          void persistNodeToStorage(movedNode);
        }
      } else if (!commit && drag.moved) {
        // PR #2 P2 #1: Physics node coordinates already rolled back by endDrag(false); sync DOM style too.
        const el = cardElementsRef.current.get(drag.nodeId);
        if (el) {
          el.style.left = `${drag.startNodeX}px`;
          el.style.top = `${drag.startNodeY}px`;
        }
      }
    },
    [persistNodeToStorage],
  );

  // Window-level pointerup/pointercancel fallback when dragging a card
  useEffect(() => {
    if (!draggingCardId) {
      return;
    }
    const onWindowPointerUp = () => finishCardDrag(true);
    const onWindowPointerCancel = () => finishCardDrag(false);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    return () => {
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
    };
  }, [draggingCardId, finishCardDrag]);

  const handleWorkspacePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (portalRef.current.getMode() !== "workspace") return;
      const target = e.target as HTMLElement;
      if (target.closest(".card") || target.closest(".selection-bar")) {
        return;
      }
      const now = performance.now();
      hoveredCardIdsRef.current.clear();
      focusedCardIdsRef.current.clear();
      selectedNodeIdRef.current = null;
      setSelectedNodeId(null);
      clearActiveSelection(now);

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
    [clearActiveSelection],
  );

  const handleWorkspacePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const now = performance.now();
    if (cardDragRef.current) {
      const drag = cardDragRef.current;
      const safeZoom = sanitizeZoom(wsCamRef.current.zoom, 1);
      const dx = (e.clientX - drag.startClientX) / safeZoom;
      const dy = (e.clientY - drag.startClientY) / safeZoom;
      if (Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) > 3) {
        drag.moved = true;
      }
      if (drag.moved) {
        const nx = drag.startNodeX + dx;
        const ny = drag.startNodeY + dy;
        wsPhysicsRef.current.moveDrag(drag.nodeId, nx, ny);
        const el = cardElementsRef.current.get(drag.nodeId);
        if (el) {
          el.style.left = `${nx}px`;
          el.style.top = `${ny}px`;
        }
      }
      return;
    }

    if (wsPanRef.current) {
      const pan = wsPanRef.current;
      wsCamRef.current.x = pan.camX + (e.clientX - pan.startX);
      wsCamRef.current.y = pan.camY + (e.clientY - pan.startY);
      pan.history.push({ x: e.clientX, y: e.clientY, timeMs: now });
      while (pan.history.length > 2 && now - (pan.history[0]?.timeMs ?? now) > 80) {
        pan.history.shift();
      }
      movingUntilMsRef.current = now + 150;
    }
  }, []);

  const handleWorkspacePointerUp = useCallback(() => {
    const now = performance.now();
    if (cardDragRef.current) {
      finishCardDrag(true);
      return;
    }

    if (wsPanRef.current) {
      const vel = computeReleaseVelocity(wsPanRef.current.history, now, reducedMotionRef.current);
      wsCamRef.current.vx = vel.x;
      wsCamRef.current.vy = vel.y;
      wsPanRef.current = null;
      syncVisibleNodeIds();
    }
  }, [finishCardDrag, syncVisibleNodeIds]);

  const handleWorkspacePointerCancel = useCallback(() => {
    if (cardDragRef.current) {
      finishCardDrag(false);
    }
    wsPanRef.current = null;
  }, [finishCardDrag]);

  const handleCardDragStart = useCallback(
    (nodeId: string, event: ReactPointerEvent<HTMLElement>) => {
      event.stopPropagation();
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const node = workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      const captureEl = event.currentTarget;
      captureEl.setPointerCapture?.(event.pointerId);
      setDraggingCardId(nodeId);
      wsPhysicsRef.current.beginDrag(nodeId);
      cardDragRef.current = {
        nodeId,
        pointerId: event.pointerId,
        captureEl,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startNodeX: node.x,
        startNodeY: node.y,
        moved: false,
      };
    },
    [],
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
    ) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId || prompts.length === 0) return;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) return;

      const parent = parentNodeId
        ? (bundle.nodes.find((n) => n.id === parentNodeId) ?? null)
        : null;
      const existingSiblingCount = parent
        ? getBranchChildCount(bundle.edges, parent.id)
        : bundle.nodes.length;

      const positionOverrides = collectActivePhysicsTargets();
      const { width: viewportWidth, height: viewportHeight } = viewportSizeRef.current;
      const viewportCenter = screenToWorld(wsCamRef.current, viewportWidth / 2, viewportHeight / 2);

      const positions = parent
        ? placeParentedBranches({
            parent,
            existingNodes: bundle.nodes,
            count: prompts.length,
            measuredHeights: cardHeightsRef.current,
            positionOverrides,
            cardWidth: SPAWN_AI_BRANCH_WIDTH_PX,
            cardHeight: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
          })
        : placeIndependentCards({
            existingNodes: bundle.nodes,
            count: prompts.length,
            cardKind: "ai_branch",
            measuredHeights: cardHeightsRef.current,
            positionOverrides,
            referenceNodeId: referenceNodeId ?? null,
            viewportCenter,
            cardWidth: SPAWN_AI_BRANCH_WIDTH_PX,
            cardHeight: CONSERVATIVE_CARD_HEIGHTS.ai_branch,
          });

      const activeProfile = activeProfileRef.current;
      const newNodes: AiBranchNode[] = [];
      const newEdges: CanvasEdge[] = [];
      const mockStreamsToStart: Array<{ nodeId: string; text: string }> = [];
      const realStreamsToStart: Array<{
        nodeId: string;
        profileId: string;
        model: string;
        prompt: string;
      }> = [];
      const avoidanceRequests: AvoidanceRequest[] = [];
      const txId = generateStorageId("avoid_tx");

      prompts.forEach((prompt, idx) => {
        const nodeId = generateStorageId("branch");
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

        const branchNode = createAiBranchNode({
          id: nodeId,
          workspaceId: wsId,
          parentId: parent?.id ?? null,
          x: pos.x,
          y: pos.y,
          width: SPAWN_AI_BRANCH_WIDTH_PX,
          prompt,
          content: "",
          summary: deriveSummary(prompt),
          sourceSelection: selectionObj,
          aiMeta: activeProfile
            ? {
                providerId: activeProfile.id,
                model: activeProfile.defaultModel || activeProfile.name,
                status: "queued",
                timestampLabel: "排队中",
              }
            : {
                providerId: "mock-local",
                model: pickMockModel(++mockModelIndexRef.current),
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

        if (activeProfile) {
          realStreamsToStart.push({
            nodeId,
            profileId: activeProfile.id,
            model: activeProfile.defaultModel || activeProfile.name,
            prompt,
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
      void enqueuePersist(async () => {
        for (const node of newNodes) {
          await storage.putEntity("nodes", canvasNodeToSyncInput(node), {
            skipOutbox: isRealStreamBatch,
          });
        }
        for (const edge of newEdges) {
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
            realStreamsToStart.map((job) =>
              coordinator
                .startBranchStream({
                  nodeId: job.nodeId,
                  profileId: job.profileId,
                  model: job.model,
                  prompt: job.prompt,
                })
                .catch((err) => {
                  const message = err instanceof Error ? err.message : "启动流式生成失败";
                  handleStreamCoordinatorEvent({
                    type: "terminal",
                    result: {
                      requestId: "init-error",
                      nodeId: job.nodeId,
                      status: "error",
                      content: "",
                      thinking: "",
                      errorMessage: message,
                      retryable: true,
                    },
                  });
                }),
            ),
          );
        }
      });

      for (const item of mockStreamsToStart) {
        streamEngineRef.current.start(item.nodeId, item.text);
      }
    },
    [
      cloudRuntime.streamCoordinatorRef,
      collectActivePhysicsTargets,
      enqueuePersist,
      handleStreamCoordinatorEvent,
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
            const position = placeIndependentCard({
              existingNodes: bundle.nodes,
              measuredHeights: cardHeightsRef.current,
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
        }
      }

      window.getSelection()?.removeAllRanges();
      clearActiveSelection();
    },
    [clearActiveSelection, collectActivePhysicsTargets, persistNodeToStorage, spawnAiBranches],
  );

  // Text selection detection inside AI card bodies
  useEffect(() => {
    const evaluateSelection = () => {
      if (portalRef.current.getMode() !== "workspace") {
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        if (activeSelectionRef.current) {
          clearActiveSelection();
        }
        return;
      }

      const text = sel.toString().trim();
      if (text.length === 0) {
        return;
      }

      const range = sel.getRangeAt(0);
      const containerEl =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as HTMLElement)
          : range.commonAncestorContainer.parentElement;
      const bodyEl = containerEl?.closest<HTMLElement>("[data-card-body-id]");
      const sourceNodeId = bodyEl?.dataset.cardBodyId;
      if (!bodyEl || !sourceNodeId) {
        return;
      }

      const rect = range.getBoundingClientRect();
      const { width } = viewportSizeRef.current;
      const barWidth = 290;
      const rawTop = rect.top > 0 ? rect.top - 42 : 120;
      const y = rawTop < 8 ? rect.bottom + 10 : rawTop;
      const x = clamp(
        (rect.left + rect.width / 2 || width / 2) - barWidth / 2,
        8,
        Math.max(8, width - barWidth - 8),
      );

      const startOffset = computeSelectionStartOffset(bodyEl, range, text);
      const endOffset = startOffset + text.length;
      const now = performance.now();
      const nextSelection: ActiveTextSelection = {
        sourceNodeId,
        quote: text,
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

    const handleMouseUp = (e: MouseEvent) => {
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
    return () => {
      document.removeEventListener("mouseup", handleMouseUp);
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current);
      }
    };
  }, [clearActiveSelection, syncFrozenCards]);

  // Global keyboard shortcuts (Esc, 1/2/3 selection actions, Atlas navigation & rotation)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;

      if (e.key === "Escape") {
        // When focus is inside an input/textarea/select, ONLY blur / close drawer and NEVER exit child workspace!
        if (isEditingInput) {
          target?.blur();
          return;
        }
        if (openDrawerRef.current !== "none") {
          setOpenDrawer("none");
          return;
        }
        if (pendingEdgeLinkRef.current !== null) {
          setPendingEdgeLink(null);
          return;
        }
        if (activeSelectionRef.current) {
          hoveredCardIdsRef.current.clear();
          focusedCardIdsRef.current.clear();
          clearActiveSelection();
          window.getSelection()?.removeAllRanges();
          return;
        }
        if (portalRef.current.getMode() !== "atlas") {
          exitWorkspace();
        }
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

      if (isEditingInput || openDrawerRef.current !== "none") {
        return;
      }

      if (portalRef.current.getMode() === "atlas") {
        const { width, height } = viewportSizeRef.current;
        if (e.key === "[") {
          const pivot = screenToWorld(atlasCamRef.current, width / 2, height / 2);
          atlasPhysicsRef.current.rotateStep(
            pivot.x,
            pivot.y,
            (-15 * Math.PI) / 180,
            performance.now(),
          );
          setAtlasRotated(Math.abs(atlasPhysicsRef.current.getRotationRad()) > 0.01);
        } else if (e.key === "]") {
          const pivot = screenToWorld(atlasCamRef.current, width / 2, height / 2);
          atlasPhysicsRef.current.rotateStep(
            pivot.x,
            pivot.y,
            (15 * Math.PI) / 180,
            performance.now(),
          );
          setAtlasRotated(Math.abs(atlasPhysicsRef.current.getRotationRad()) > 0.01);
        } else if (e.key === "0") {
          atlasCamRef.current = createCamera(width / 2, height / 2, 1);
        } else if (e.key === "=" || e.key === "+") {
          zoomAtPoint(
            atlasCamRef.current,
            width / 2,
            height / 2,
            1.15,
            MOTION_TOKENS.lod.atlasMinZoom,
            MOTION_TOKENS.lod.atlasMaxZoom,
          );
        } else if (e.key === "-") {
          zoomAtPoint(
            atlasCamRef.current,
            width / 2,
            height / 2,
            1 / 1.15,
            MOTION_TOKENS.lod.atlasMinZoom,
            MOTION_TOKENS.lod.atlasMaxZoom,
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

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [clearActiveSelection, enterWorkspace, exitWorkspace, handleSelectionBarAction]);

  const handleCreateNote = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const bundle = workspaceContentRef.current[wsId];
    if (!bundle) return;
    const { width, height } = viewportSizeRef.current;
    const center = screenToWorld(wsCamRef.current, width / 2, height / 2);
    const position = placeIndependentCard({
      existingNodes: bundle.nodes,
      measuredHeights: cardHeightsRef.current,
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
    selectedNodeIdRef.current = noteNode.id;
    setSelectedNodeId(noteNode.id);
    syncFrozenCards(performance.now());
    void persistNodeToStorage(noteNode);
  }, [collectActivePhysicsTargets, persistNodeToStorage, syncFrozenCards]);

  const handleCreateTopic = useCallback(() => {
    const title = newTopicTitle.trim();
    if (!title) return;
    const newWsId = generateStorageId("ws_topic");
    const angle = (workspacesRef.current.length * 1.15) % (Math.PI * 2);
    const x = Math.cos(angle) * 260;
    const y = Math.sin(angle) * 220;
    const newWs = createWorkspace({
      id: newWsId,
      title,
      hub: true,
      cardCount: 1,
      x,
      y,
      lastVisitedDaysAgo: 0,
    });
    const nearestHub = workspacesRef.current.find((w) => w.hub);
    localMutationSeqRef.current += 1;
    setWorkspaces((prev) => [...prev, newWs]);
    void persistWorkspaceToStorage(newWs);
    if (nearestHub) {
      const link = createWorkspaceLink({
        id: generateStorageId("wlink"),
        sourceWorkspaceId: nearestHub.id,
        targetWorkspaceId: newWsId,
        weak: true,
        weight: MOTION_TOKENS.network.weakWeight,
      });
      setWorkspaceLinks((prev) => [...prev, link]);
      void persistWorkspaceLinkToStorage(link);
    }
    const starterNode = createAiBranchNode({
      id: generateStorageId("branch"),
      workspaceId: newWsId,
      x: 0,
      y: 0,
      prompt: `开启「${title}」的第一条思考线索`,
      content: "选中任意词语即可划词分叉，或点击下方“分叉 ×N”同时展开多条并行分支。",
      summary: `「${title}」起点卡片`,
      aiMeta: {
        providerId: "mock-local",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: formatCurrentClock(),
      },
    });
    setWorkspaceContent((prev) => ({
      ...prev,
      [newWsId]: {
        nodes: [starterNode],
        edges: [],
      },
    }));
    void persistNodeToStorage(starterNode);
    setNewTopicTitle("");
    setCreatingTopic(false);
  }, [
    newTopicTitle,
    persistNodeToStorage,
    persistWorkspaceLinkToStorage,
    persistWorkspaceToStorage,
  ]);

  const handleUpdateNote = useCallback(
    (nodeId: string, patch: { title?: string; content?: string }) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "note");
      if (!bundle || !existing || existing.kind !== "note") return;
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
      localMutationSeqRef.current += 1;
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((node) => {
              if (node.id !== nodeId || node.kind !== "note") return node;
              const mergedTitle = patch.title ?? node.title;
              const mergedContent = patch.content ?? node.content;
              return {
                ...node,
                title: mergedTitle,
                content: mergedContent,
                summary: deriveSummary(mergedContent || mergedTitle),
                updatedAt,
              };
            }),
          },
        };
      });
      void persistNodeToStorage(updatedNote);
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

  const handleAbortStream = useCallback(
    (nodeId: string) => {
      const coordinator = cloudRuntime.streamCoordinatorRef.current;
      if (coordinator && coordinator.getNodeStatus(nodeId) !== null) {
        coordinator.abort(nodeId);
        return;
      }
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      streamEngineRef.current.abort(nodeId);
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const existing = bundle?.nodes.find((n) => n.id === nodeId && n.kind === "ai_branch");
      if (!bundle || !existing || existing.kind !== "ai_branch") return;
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
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((node) =>
              node.id === nodeId && node.kind === "ai_branch"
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
      void persistNodeToStorage(abortedNode);
    },
    [cloudRuntime.streamCoordinatorRef, persistNodeToStorage],
  );

  const handleRetryStream = useCallback(
    (nodeId: string, overrideProfileId?: string, overrideModel?: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      const target = bundle?.nodes.find((n) => n.id === nodeId);
      if (target?.kind !== "ai_branch") return;

      // Immediately clear stale thinking so previous model reasoning never leaks onto regeneration.
      clearThinkingForNode(nodeId);
      localMutationSeqRef.current += 1;

      const resolvedProfileId = overrideProfileId ?? activeProfileRef.current?.id;
      const coordinator = cloudRuntime.streamCoordinatorRef.current;

      if (resolvedProfileId && coordinator) {
        const resolvedModel =
          overrideModel ??
          (overrideProfileId
            ? cloudRuntime.providerProfiles.find((p) => p.id === overrideProfileId)?.defaultModel
            : activeProfileRef.current?.defaultModel) ??
          target.aiMeta.model;

        setWorkspaceContent((prev) => {
          const cur = prev[wsId];
          if (!cur) return prev;
          return {
            ...prev,
            [wsId]: {
              ...cur,
              nodes: cur.nodes.map((n) =>
                n.id === nodeId && n.kind === "ai_branch"
                  ? {
                      ...n,
                      content: "",
                      aiMeta: {
                        ...n.aiMeta,
                        providerId: resolvedProfileId,
                        model: resolvedModel,
                        status: "queued",
                        timestampLabel: "排队中",
                        error: undefined,
                      },
                    }
                  : n,
              ),
            },
          };
        });

        void enqueuePersist(async () => {
          const existing = await storage.getEntity("nodes", nodeId);
          if (!existing) {
            await storage.putEntity("nodes", canvasNodeToSyncInput(target), { skipOutbox: true });
          }
          await coordinator
            .retry(nodeId, {
              profileId: resolvedProfileId,
              ...(overrideModel ? { model: overrideModel } : {}),
            })
            .catch((err) => {
              const message = err instanceof Error ? err.message : "重试失败";
              handleStreamCoordinatorEvent({
                type: "terminal",
                result: {
                  requestId: "retry-error",
                  nodeId,
                  status: "error",
                  content: target.content,
                  thinking: "",
                  errorMessage: message,
                  retryable: true,
                },
              });
            });
        });
        return;
      }

      // Demo fallback retry
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      const answer = buildMockAiAnswer(target.prompt, target.sourceSelection?.quote);
      setWorkspaceContent((prev) => {
        const cur = prev[wsId];
        if (!cur) return prev;
        return {
          ...prev,
          [wsId]: {
            ...cur,
            nodes: cur.nodes.map((n) =>
              n.id === nodeId && n.kind === "ai_branch"
                ? {
                    ...n,
                    content: "",
                    aiMeta: {
                      ...n.aiMeta,
                      providerId: "mock-local",
                      status: "streaming",
                      timestampLabel: "生成中",
                      error: undefined,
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
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) return;

      cloudRuntime.streamCoordinatorRef.current?.abort(nodeId);
      streamEngineRef.current.abort(nodeId);
      demoPreviewStreamNodeIdsRef.current.delete(nodeId);
      pendingDeferredBranchEdgesRef.current.delete(nodeId);
      clearThinkingForNode(nodeId);
      localMutationSeqRef.current += 1;

      const incidentEdges = bundle.edges.filter(
        (e) => e.sourceNodeId === nodeId || e.targetNodeId === nodeId,
      );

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
          ws.id === wsId ? { ...ws, cardCount: Math.max(1, ws.cardCount - 1) } : ws,
        ),
      );
      if (selectedNodeIdRef.current === nodeId) {
        selectedNodeIdRef.current = null;
        setSelectedNodeId(null);
      }
      if (pendingEdgeLinkRef.current?.sourceNodeId === nodeId) {
        pendingEdgeLinkRef.current = null;
        setPendingEdgeLink(null);
      }

      void enqueuePersist(async () => {
        await storage.deleteEntity("nodes", nodeId);
        for (const edge of incidentEdges) {
          await storage.deleteEntity("edges", edge.id);
        }
        await notifyLocalMutationRef.current();
      });
    },
    [clearThinkingForNode, cloudRuntime.streamCoordinatorRef, enqueuePersist, storage],
  );

  const handleStartEdgeLink = useCallback((sourceNodeId: string, kind: "cross_link" | "branch") => {
    setPendingEdgeLink({ sourceNodeId, kind });
    setCanvasBanner(null);
  }, []);

  const handleCompleteEdgeLink = useCallback(
    (targetNodeId: string) => {
      const pending = pendingEdgeLinkRef.current;
      const wsId = activeWorkspaceIdRef.current;
      setPendingEdgeLink(null);
      if (!pending || !wsId || pending.sourceNodeId === targetNodeId) {
        return;
      }
      const bundle = workspaceContentRef.current[wsId];
      if (!bundle) return;

      const duplicate = bundle.edges.some(
        (e) =>
          e.deletedAt === null &&
          e.kind === pending.kind &&
          e.sourceNodeId === pending.sourceNodeId &&
          e.targetNodeId === targetNodeId,
      );
      if (duplicate) {
        showCanvasBanner("这两张卡片之间已存在相同类型的连线", false);
        return;
      }

      if (pending.kind === "branch") {
        if (wouldCreateCycle(bundle.edges, pending.sourceNodeId, targetNodeId)) {
          showCanvasBanner("无法汇聚：该方向会形成有向环（分支图谱必须保持无环 DAG）", true, 5000);
          return;
        }
      }

      const newEdge = createCanvasEdge({
        id: generateStorageId("edge"),
        workspaceId: wsId,
        sourceNodeId: pending.sourceNodeId,
        targetNodeId,
        kind: pending.kind,
        label: pending.kind === "cross_link" ? "跨分支关联" : "",
      });

      localMutationSeqRef.current += 1;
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
      void persistEdgeToStorage(newEdge);
      showCanvasBanner(
        pending.kind === "branch"
          ? "已建立多父汇聚边（下游生成将自动注入多分支上下文）"
          : "已建立跨分支弱关联",
        false,
      );
    },
    [persistEdgeToStorage, showCanvasBanner],
  );

  const handleCreateBlankWorkspace = useCallback(
    async (rawTitle?: string) => {
      const title = rawTitle?.trim() || `空白画布 ${workspacesRef.current.length + 1}`;
      const newWsId = generateStorageId("ws_blank");
      const angle = (workspacesRef.current.length * 1.15) % (Math.PI * 2);
      const newWs = createWorkspace({
        id: newWsId,
        title,
        hub: true,
        cardCount: 1,
        x: Math.cos(angle) * 240,
        y: Math.sin(angle) * 200,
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
      setOpenDrawer("none");
      enterWorkspace(newWsId);
    },
    [enterWorkspace, persistWorkspaceToStorage],
  );

  const handleResetDemoDataset = useCallback(async () => {
    reloadSeqRef.current += 1;
    streamEngineRef.current.clear();
    demoPreviewStreamNodeIdsRef.current.clear();
    pendingDeferredBranchEdgesRef.current.clear();
    localMutationSeqRef.current += 1;

    const coordinator = cloudRuntime.streamCoordinatorRef.current;
    if (coordinator) {
      await coordinator.abortAllAndWait();
    }
    pendingDeferredBranchEdgesRef.current.clear();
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
      isFreshDemoSessionRef.current = activeProfileRef.current === null;
      if (
        activeWorkspaceIdRef.current &&
        !freshDemo.workspaceContent[activeWorkspaceIdRef.current]
      ) {
        returnToAtlasImmediately();
      } else if (activeWorkspaceIdRef.current) {
        syncVisibleNodeIds();
      }
      await cloudRuntime.refreshProfilesAndOutbox();
    });
  }, [cloudRuntime, enqueuePersist, returnToAtlasImmediately, storage, syncVisibleNodeIds]);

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

  const handleJumpToNode = useCallback(
    (targetNodeId: string) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const node = workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === targetNodeId);
      if (!node) return;
      const { width, height } = viewportSizeRef.current;
      const z = sanitizeZoom(wsCamRef.current.zoom, 1);
      wsCamRef.current.x = width / 2 - (node.x + node.width / 2) * z;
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
      selectedNodeIdRef.current = id;
      setSelectedNodeId(id);
      syncFrozenCards(performance.now());
    },
    [syncFrozenCards],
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

  const handleSpawnFollowUps = useCallback(
    (parentId: string, prompts: string[]) => {
      spawnAiBranches(parentId, prompts);
    },
    [spawnAiBranches],
  );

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
      } else {
        cardElementsRef.current.delete(nodeId);
        cardAnchorsRef.current.delete(nodeId);
      }
    },
    [measureCardLayout],
  );

  // Pre-compute branch child counts once per edge list change
  const childCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const node of currentBundle.nodes) {
      map.set(node.id, getBranchChildCount(currentBundle.edges, node.id));
    }
    return map;
  }, [currentBundle.edges, currentBundle.nodes]);

  // PR #2 P2 #2: Memoize anchorsByParentId strictly on actual sourceSelection signature so
  // streaming delta ticks (every 45ms / SSE chunk) NEVER rebuild the Map or re-trigger anchor layout reads.
  const currentNodesRef = useRef(currentBundle.nodes);
  currentNodesRef.current = currentBundle.nodes;
  let anchorSignature = "";
  for (const node of currentBundle.nodes) {
    if (node.kind === "ai_branch" && node.sourceSelection) {
      const s = node.sourceSelection;
      anchorSignature += `${node.id}\u001f${s.sourceNodeId}\u001f${s.startOffset}\u001f${s.endOffset}\u001f${s.anchorIndex ?? ""}\u001f${s.quote}\u001e`;
    }
  }

  const prevAnchorsCacheRef = useRef<Map<string, AnchorLinkTarget[]>>(new Map());
  const anchorsByParentId = useMemo(() => {
    void anchorSignature;
    const rawMap = new Map<string, AnchorLinkTarget[]>();
    for (const node of currentNodesRef.current) {
      if (node.kind === "ai_branch" && node.sourceSelection) {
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

  // Spatial-order sorted Atlas topics for accessible screen-reader tree
  const sortedAtlasTopics = useMemo(() => {
    return [...workspaces].sort((a, b) => a.y - b.y || a.x - b.x);
  }, [workspaces]);

  return (
    <div
      className="spatial-root"
      data-service={APP_METADATA.service}
      data-version={APP_METADATA.version}
      data-view-mode={uiMode}
    >
      <div className="stage">
        {/* Layer 1: Atlas Macro Overview (Canvas 2D) */}
        <div ref={atlasLayerRef} className="stage-layer">
          <canvas
            ref={atlasCanvasRef}
            className="atlas-canvas"
            aria-label="总图谱空间画布"
            onPointerDown={handleAtlasPointerDown}
            onPointerMove={handleAtlasPointerMove}
            onPointerUp={handleAtlasPointerUp}
            onPointerCancel={handleAtlasPointerCancel}
            onPointerLeave={() => {
              pointerFieldRef.current = { ...pointerFieldRef.current, inside: false };
            }}
          />
          <div className="sr-only" role="tree" aria-label="总图谱主题列表">
            {sortedAtlasTopics.map((ws) => (
              <button
                key={ws.id}
                type="button"
                role="treeitem"
                aria-selected={focusedAtlasId === ws.id}
                onFocus={() => setFocusedAtlasId(ws.id)}
                onClick={() => enterWorkspace(ws.id)}
              >
                {ws.title}
              </button>
            ))}
          </div>
        </div>

        {/* Layer 2: Child Workspace (Dual-layer Canvas 2D edges/nodes + Virtualized DOM cards) */}
        <div
          ref={workspaceLayerRef}
          className="stage-layer workspace-layer"
          onPointerDown={handleWorkspacePointerDown}
          onPointerMove={handleWorkspacePointerMove}
          onPointerUp={handleWorkspacePointerUp}
          onPointerCancel={handleWorkspacePointerCancel}
        >
          <canvas ref={wsCanvasRef} className="workspace-canvas" />
          <div ref={worldRef} className="world-container">
            {domMounted
              ? currentBundle.nodes.map((node) => {
                  if (!visibleNodeIds.has(node.id)) {
                    return (
                      <div
                        key={node.id}
                        className="card--placeholder"
                        style={{
                          left: `${node.x}px`,
                          top: `${node.y}px`,
                          width: `${node.width}px`,
                          height: `${cardHeightsRef.current.get(node.id) ?? 210}px`,
                        }}
                      />
                    );
                  }

                  if (node.kind === "ai_branch") {
                    return (
                      <AiBranchCard
                        key={node.id}
                        node={node}
                        childCount={childCountById.get(node.id) ?? 0}
                        anchors={anchorsByParentId.get(node.id) ?? EMPTY_ANCHORS}
                        selected={selectedNodeId === node.id}
                        flashing={flashingNodeId === node.id}
                        dragging={draggingCardId === node.id}
                        isDemoMode={cloudRuntime.activeProfile === null}
                        thinking={thinkingByNodeId[node.id]}
                        availableModels={cloudRuntime.availableModels}
                        pendingEdgeLink={pendingEdgeLink}
                        onSelect={handleSelectCard}
                        onHoverChange={handleCardHoverChange}
                        onFocusChange={handleCardFocusChange}
                        onDragStart={handleCardDragStart}
                        onJumpToNode={handleJumpToNode}
                        onHighlightEdge={handleHighlightEdge}
                        onSpawnFollowUps={handleSpawnFollowUps}
                        onAbortStream={handleAbortStream}
                        onRetryStream={handleRetryStream}
                        onStartEdgeLink={handleStartEdgeLink}
                        onCompleteEdgeLink={handleCompleteEdgeLink}
                        onDeleteNode={handleDeleteNode}
                        onRegisterElement={handleRegisterElement}
                      />
                    );
                  }

                  if (node.kind === "note") {
                    return (
                      <NoteCard
                        key={node.id}
                        node={node}
                        selected={selectedNodeId === node.id}
                        dragging={draggingCardId === node.id}
                        pendingEdgeLink={pendingEdgeLink}
                        onSelect={handleSelectCard}
                        onHoverChange={handleCardHoverChange}
                        onFocusChange={handleCardFocusChange}
                        onDragStart={handleCardDragStart}
                        onUpdateNote={handleUpdateNote}
                        onStartEdgeLink={handleStartEdgeLink}
                        onCompleteEdgeLink={handleCompleteEdgeLink}
                        onDeleteNode={handleDeleteNode}
                        onRegisterElement={handleRegisterElement}
                      />
                    );
                  }

                  return (
                    <TimelineTaskCard
                      key={node.id}
                      node={node}
                      selected={selectedNodeId === node.id}
                      dragging={draggingCardId === node.id}
                      pendingEdgeLink={pendingEdgeLink}
                      onSelect={handleSelectCard}
                      onHoverChange={handleCardHoverChange}
                      onFocusChange={handleCardFocusChange}
                      onDragStart={handleCardDragStart}
                      onToggleTaskStatus={handleToggleTaskStatus}
                      onAddTask={handleAddTimelineTask}
                      onUpdateTask={handleUpdateTimelineTask}
                      onDeleteTask={handleDeleteTimelineTask}
                      onStartEdgeLink={handleStartEdgeLink}
                      onCompleteEdgeLink={handleCompleteEdgeLink}
                      onDeleteNode={handleDeleteNode}
                      onRegisterElement={handleRegisterElement}
                    />
                  );
                })
              : null}
          </div>
        </div>
      </div>

      {/* Top-left Breadcrumb HUD */}
      <nav className="hud hud--crumb" aria-label="空间导航">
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

      {/* Top-right LOD / Zoom & North Compass */}
      <div className="hud hud--top-right">
        {uiMode === "atlas" && atlasRotated ? (
          <button
            type="button"
            className="hud__compass"
            title="回到正北"
            aria-label="旋转回正北"
            onClick={() => {
              const { width, height } = viewportSizeRef.current;
              const pivot = screenToWorld(atlasCamRef.current, width / 2, height / 2);
              atlasPhysicsRef.current.resetRotationToNorth(pivot.x, pivot.y, performance.now());
              setAtlasRotated(false);
            }}
          >
            N
          </button>
        ) : null}
        <span ref={lodLabelRef}>总图谱 100%</span>
      </div>

      {/* Bottom-left Minimal Dock */}
      <div className="hud hud--dock">
        <button
          type="button"
          className="hud__pill"
          onClick={() => setTheme((prev) => (prev === "paper" ? "star" : "paper"))}
        >
          {theme === "paper" ? "纸白 / 星图" : "星图 / 纸白"}
        </button>

        {uiMode === "atlas" ? (
          creatingTopic ? (
            <form
              className="hud__inline-create"
              onSubmit={(e) => {
                e.preventDefault();
                handleCreateTopic();
              }}
            >
              <input
                type="text"
                className="hud__inline-input"
                aria-label="新主题名称"
                placeholder="输入新主题…"
                value={newTopicTitle}
                onChange={(e) => setNewTopicTitle(e.target.value)}
              />
              <button type="submit" className="hud__pill">
                创建
              </button>
              <button
                type="button"
                className="hud__pill"
                onClick={() => {
                  setCreatingTopic(false);
                  setNewTopicTitle("");
                }}
              >
                取消
              </button>
            </form>
          ) : (
            <button type="button" className="hud__pill" onClick={() => setCreatingTopic(true)}>
              + 新主题
            </button>
          )
        ) : (
          <>
            <button type="button" className="hud__pill" onClick={handleCreateNote}>
              + 笔记
            </button>
            <button
              type="button"
              className="hud__pill"
              onClick={() => spawnAiBranches(null, ["探索一个新的延伸角度"])}
            >
              + 提问
            </button>
          </>
        )}

        <button
          type="button"
          className={`hud__pill ${openDrawer === "model" ? "is-active" : ""}`}
          aria-expanded={openDrawer === "model"}
          onClick={() => setOpenDrawer((prev) => (prev === "model" ? "none" : "model"))}
        >
          模型
          <span className="hud__badge">
            {cloudRuntime.activeProfile ? cloudRuntime.activeProfile.defaultModel : "Demo"}
          </span>
        </button>

        <button
          type="button"
          className={`hud__pill ${openDrawer === "sync" ? "is-active" : ""}`}
          aria-expanded={openDrawer === "sync"}
          onClick={() => setOpenDrawer((prev) => (prev === "sync" ? "none" : "sync"))}
        >
          同步
          <span className="hud__badge" data-sync-badge>
            {getSyncMicroBadgeLabel(
              cloudRuntime.authStatus,
              cloudRuntime.syncSnapshot,
              cloudRuntime.pendingOutboxCount,
            )}
          </span>
        </button>

        <button
          type="button"
          className={`hud__pill ${openDrawer === "export" ? "is-active" : ""}`}
          aria-expanded={openDrawer === "export"}
          onClick={() => setOpenDrawer((prev) => (prev === "export" ? "none" : "export"))}
        >
          导出
        </button>
      </div>

      {/* Edge Link Mode / DAG Cycle Warning Banner */}
      {pendingEdgeLink ? (
        <div className="hud hud--banner" role="status">
          <span>
            {pendingEdgeLink.kind === "branch"
              ? "多父汇聚模式：请点击目标卡片上的「作为汇聚目标」"
              : "跨分支关联模式：请点击目标卡片上的「连接到此」"}
          </span>
          <button type="button" className="hud__link" onClick={() => setPendingEdgeLink(null)}>
            取消
          </button>
        </div>
      ) : canvasBanner ? (
        <div
          className={`hud hud--banner ${canvasBanner.warning ? "is-warning" : ""}`}
          role={canvasBanner.warning ? "alert" : "status"}
        >
          <span>{canvasBanner.text}</span>
          <button type="button" className="hud__link" onClick={() => setCanvasBanner(null)}>
            关闭
          </button>
        </div>
      ) : null}

      {/* Minimalist B&W Side Drawers (Collapsed by Default) */}
      <ModelDrawer
        open={openDrawer === "model"}
        profiles={cloudRuntime.providerProfiles}
        defaultProfileId={cloudRuntime.defaultProfileId}
        localSecretProfileIds={cloudRuntime.localSecretProfileIds}
        statusNotice={cloudRuntime.oauthNotice}
        onClose={() => setOpenDrawer("none")}
        onSaveProfile={cloudRuntime.saveProfile}
        onDeleteProfile={cloudRuntime.deleteProfile}
        onSetDefaultProfile={cloudRuntime.setDefaultProfile}
        onUnlockEncryptedSecret={cloudRuntime.unlockEncryptedSecret}
        onConnectOpenRouter={cloudRuntime.connectOpenRouter}
      />

      <SyncDrawer
        open={openDrawer === "sync"}
        authStatus={cloudRuntime.authStatus}
        syncSnapshot={cloudRuntime.syncSnapshot}
        pendingOutboxCount={cloudRuntime.pendingOutboxCount}
        apiBaseUrl={cloudRuntime.apiBaseUrl}
        onClose={() => setOpenDrawer("none")}
        onChangeApiBaseUrl={cloudRuntime.setApiBaseUrl}
        onReprobe={cloudRuntime.handleReprobe}
        onSetupPassword={cloudRuntime.handleSetupPassword}
        onLogin={cloudRuntime.handleLogin}
        onLogout={cloudRuntime.handleLogout}
        onChangePassword={cloudRuntime.handleChangePassword}
        onSyncNow={cloudRuntime.handleSyncNow}
      />

      <ExportDrawer
        open={openDrawer === "export"}
        hasActiveWorkspace={uiMode !== "atlas" && activeWorkspace !== null}
        activeWorkspaceTitle={uiMode === "atlas" ? null : (activeWorkspace?.title ?? null)}
        workspaceCount={workspaces.length}
        onClose={() => setOpenDrawer("none")}
        onExportCurrentWorkspace={handleExportCurrentWorkspace}
        onExportAtlas={handleExportAtlas}
        onCreateBlankWorkspace={handleCreateBlankWorkspace}
        onResetDemoDataset={handleResetDemoDataset}
      />

      {/* Bottom-right Subtle Gesture Hint */}
      <div className="hud hud--hint">
        {uiMode === "atlas"
          ? "悬停触动 · 拖节点 · ⌥ 拖空白旋转 · 捏合缩放 · 点击潜入"
          : "双指平移 · 捏合缩放 · 划词出浮条 · Esc / 捏回返回"}
      </div>

      {/* Pinch-out Over-pull Return Hint */}
      <div ref={overPullRef} className="hud hud--overpull">
        继续捏合 · 松开返回总图谱
      </div>

      {/* Floating Selection Bar */}
      <SelectionFloatingBar selection={activeSelection} onAction={handleSelectionBarAction} />

      {/* Lightweight ?lab=1 Tuning Panel (Strictly absent unless ?lab=1 is set) */}
      {labEnabled ? (
        <LabPanel
          params={labParams}
          theme={theme}
          reducedMotion={reducedMotion}
          onUpdateParams={(patch) => setLabParams((prev) => ({ ...prev, ...patch }))}
          onResetParams={() => setLabParams(DEFAULT_LAB_PARAMS)}
          onChangeTheme={setTheme}
          onToggleReducedMotion={setReducedMotion}
        />
      ) : null}
    </div>
  );
}
