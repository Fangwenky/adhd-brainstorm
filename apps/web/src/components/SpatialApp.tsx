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
  deriveSummary,
  getBranchChildCount,
  MOTION_TOKENS,
  resolveTheme,
  summarizeTimelineTasks,
  type ThemeId,
  type Workspace,
  type WorkspaceLink,
} from "@adhd-brainstorm/shared";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type CameraState,
  computeReleaseVelocity,
  createCamera,
  fitBoundsToCamera,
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
import { computeLodMetrics } from "../canvas/lod.js";
import { clamp, lerp, smoothstep } from "../canvas/math.js";
import { PhysicsEngine, type PointerFieldState } from "../canvas/physicsEngine.js";
import { PortalFlipController, type PortalMode } from "../canvas/portalFlip.js";
import { buildMockAiAnswer, createDemoDataset, pickMockModel } from "../data/demoDataset.js";
import { APP_METADATA } from "../health.js";
import { MockStreamEngine } from "../stream/mockStreamEngine.js";
import { AiBranchCard, type AnchorLinkTarget } from "./AiBranchCard.js";
import { LabPanel, type LabTuningParams } from "./LabPanel.js";
import { NoteCard } from "./NoteCard.js";
import {
  type ActiveTextSelection,
  type SelectionBarAction,
  SelectionFloatingBar,
} from "./SelectionFloatingBar.js";
import { TimelineTaskCard } from "./TimelineTaskCard.js";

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

function readInitialReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

export interface SpatialAppProps {
  /** Optional override for lab panel visibility (defaults to reading `?lab=1` from window.location.search). */
  readonly forceLab?: boolean;
  /** Optional initial workspace ID to open directly (primarily for deterministic UI behavior tests). */
  readonly initialWorkspaceId?: string | null;
}

export function SpatialApp({ forceLab, initialWorkspaceId = null }: SpatialAppProps = {}) {
  const initialData = useMemo(() => createDemoDataset(), []);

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
  const [viewportTick, setViewportTick] = useState(0);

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
  const streamEngineRef = useRef<MockStreamEngine>(new MockStreamEngine(3));

  const atlasCamRef = useRef<CameraState>(createCamera(640, 420, 1));
  const wsCamRef = useRef<CameraState>(createCamera(200, 180, 0.82));
  const savedCamerasRef = useRef<Map<string, CameraState>>(new Map());
  const seededStreamWorkspacesRef = useRef<Set<string>>(new Set());

  const viewportSizeRef = useRef<{ width: number; height: number }>({
    width: typeof window !== "undefined" ? window.innerWidth || 1280 : 1280,
    height: typeof window !== "undefined" ? window.innerHeight || 800 : 800,
  });

  const cardElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const cardHeightsRef = useRef<Map<string, number>>(new Map());
  const hoveredCardIdsRef = useRef<Set<string>>(new Set());
  const focusedCardIdsRef = useRef<Set<string>>(new Set());
  const highlightedEdgeTargetRef = useRef<string | null>(null);
  const movingUntilMsRef = useRef<number>(0);
  const overPullRefVal = useRef<number>(0);
  const idCounterRef = useRef<number>(100);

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
  const cardDragRef = useRef<{
    nodeId: string;
    startClientX: number;
    startClientY: number;
    startNodeX: number;
    startNodeY: number;
    moved: boolean;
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

  const syncFrozenCards = useCallback(() => {
    const frozen = new Set<string>();
    for (const id of hoveredCardIdsRef.current) frozen.add(id);
    for (const id of focusedCardIdsRef.current) frozen.add(id);
    if (selectedNodeIdRef.current) frozen.add(selectedNodeIdRef.current);
    if (activeSelectionRef.current) frozen.add(activeSelectionRef.current.sourceNodeId);
    wsPhysicsRef.current.setFrozenNodes(frozen);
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

  // Sync active workspace nodes into Workspace PhysicsEngine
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
  }, [activeWorkspaceId, workspaceContent]);

  // ===== Workspace Entry & Exit Helpers =====
  const fitWorkspaceCamera = useCallback((wsId: string) => {
    const saved = savedCamerasRef.current.get(wsId);
    if (saved) {
      wsCamRef.current = { ...saved, vx: 0, vy: 0 };
      return;
    }
    const bundle = workspaceContentRef.current[wsId];
    const { width, height } = viewportSizeRef.current;
    if (!bundle || bundle.nodes.length === 0) {
      wsCamRef.current = createCamera(width / 2, height / 2, 0.78);
      return;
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
    wsCamRef.current = fitBoundsToCamera({ minX, minY, maxX, maxY }, width, height, 0.78);
  }, []);

  // Initialize direct workspace mode if requested (e.g. in tests)
  useEffect(() => {
    if (initialWorkspaceId) {
      fitWorkspaceCamera(initialWorkspaceId);
      portalRef.current.snapToWorkspace(initialWorkspaceId);
      setUiMode("workspace");
    }
  }, [fitWorkspaceCamera, initialWorkspaceId]);

  const startDemoStreamsForWorkspace = useCallback((wsId: string) => {
    if (wsId !== "ws-hub-0" || seededStreamWorkspacesRef.current.has(wsId)) {
      return;
    }
    seededStreamWorkspacesRef.current.add(wsId);
    const bundle = workspaceContentRef.current[wsId];
    if (!bundle) {
      return;
    }
    const targetIds = ["B", "C"];
    const textsToStream = new Map<string, string>();
    for (const node of bundle.nodes) {
      if (node.kind === "ai_branch" && targetIds.includes(node.id) && node.content.length > 0) {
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
      streamEngineRef.current.start(nodeId, fullText);
    }
  }, []);

  const enterWorkspace = useCallback(
    (wsId: string) => {
      setActiveWorkspaceId(wsId);
      activeWorkspaceIdRef.current = wsId;
      setActiveSelection(null);
      fitWorkspaceCamera(wsId);
      startDemoStreamsForWorkspace(wsId);
      portalRef.current.startEnter(wsId, performance.now());
      setUiMode(portalRef.current.getMode());
      hoveredAtlasIdRef.current = null;
    },
    [fitWorkspaceCamera, startDemoStreamsForWorkspace],
  );

  const exitWorkspace = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (wsId) {
      savedCamerasRef.current.set(wsId, { ...wsCamRef.current });
    }
    setActiveSelection(null);
    wsPhysicsRef.current.setSelectionActive(false, performance.now());
    portalRef.current.startExit();
    setUiMode(portalRef.current.getMode());
  }, []);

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
              updatedAt: Date.now(),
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
    }, 45);

    return () => window.clearInterval(timer);
  }, []);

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

      if (activeNodeId && stepRes.pressFactor > 0) {
        atlasPhysicsRef.current.setNodePress(activeNodeId, stepRes.pressFactor);
      } else if (activeNodeId) {
        atlasPhysicsRef.current.setNodePress(activeNodeId, 0);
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
        ? anchorNode.radius * Math.sqrt(atlasCamRef.current.zoom)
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

        // Pick hovered Atlas node
        const pointer = pointerFieldRef.current;
        let nextHoverId: string | null = null;
        if (
          visual.mode === "atlas" &&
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
            const hitR = Math.max(
              pNode.radius * atlasCamRef.current.zoom + MOTION_TOKENS.network.hitPadPx,
              MOTION_TOKENS.network.hitMinPx,
            );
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
          renderNodes.push({
            id: ws.id,
            label: ws.title,
            hub: ws.hub,
            cards: ws.cardCount,
            ageDays: ws.lastVisitedDaysAgo,
            streaming: ws.streaming,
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

        const lod = computeLodMetrics(wsCamRef.current.zoom);
        wsPhysicsRef.current.setMode(lod.physicsActive ? "workspace_far" : "workspace_near_mid");
        wsPhysicsRef.current.step(dtSec, {
          nowMs,
          camera: wsCamRef.current,
          pointer: pointerFieldRef.current,
          reducedMotion: reducedMotionRef.current,
          panning: wsPanRef.current !== null,
        });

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

        // Sync any active near-view avoidance spring positions directly to DOM nodes
        const wsId = activeWorkspaceIdRef.current;
        const bundle = wsId ? workspaceContentRef.current[wsId] : undefined;
        const renderGeoms: WorkspaceNodeGeometry[] = [];

        if (bundle) {
          for (const node of bundle.nodes) {
            const el = cardElementsRef.current.get(node.id);
            const pNode = wsPhysicsRef.current.getNode(node.id);
            if (
              el &&
              pNode &&
              !cardDragRef.current &&
              (pNode.avoiding ||
                Math.abs(pNode.px - node.x) > 0.25 ||
                Math.abs(pNode.py - node.y) > 0.25)
            ) {
              el.style.left = `${pNode.px}px`;
              el.style.top = `${pNode.py}px`;
            }
            const measuredH = el ? el.offsetHeight : (cardHeightsRef.current.get(node.id) ?? 210);
            if (measuredH > 0) {
              cardHeightsRef.current.set(node.id, measuredH);
            }

            // Locate anchor element vertical offsets inside parent card for S-curve start points
            let anchorOffsetYByTargetId: Map<string, number> | undefined;
            if (el && node.kind === "ai_branch") {
              const anchorButtons = el.querySelectorAll<HTMLElement>("[data-anchor-to]");
              if (anchorButtons.length > 0) {
                anchorOffsetYByTargetId = new Map();
                for (const btn of anchorButtons) {
                  const targetId = btn.dataset.anchorTo;
                  if (targetId) {
                    anchorOffsetYByTargetId.set(targetId, btn.offsetTop + btn.offsetHeight / 2);
                  }
                }
              }
            }

            renderGeoms.push({
              node,
              height: measuredH || 210,
              offsetX: pNode ? pNode.px - pNode.hx : 0,
              offsetY: pNode ? pNode.py - pNode.hy : 0,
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
  }, []);

  // ===== Atlas Pointer & Wheel/Gesture Handlers =====
  const pickAtlasNode = useCallback((clientX: number, clientY: number): string | null => {
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const ws of workspacesRef.current) {
      const pNode = atlasPhysicsRef.current.getNode(ws.id);
      if (!pNode) continue;
      const pos = worldToScreen(atlasCamRef.current, pNode.px, pNode.py);
      const dist = Math.hypot(pos.x - clientX, pos.y - clientY);
      const hitR = Math.max(
        pNode.radius * atlasCamRef.current.zoom + MOTION_TOKENS.network.hitPadPx,
        MOTION_TOKENS.network.hitMinPx,
      );
      if (dist < hitR && dist < bestDist) {
        bestDist = dist;
        bestId = ws.id;
      }
    }
    return bestId;
  }, []);

  const handleAtlasPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      if (portalRef.current.getMode() !== "atlas") {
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
    [pickAtlasNode],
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
        setWorkspaces((prev) =>
          prev.map((ws) =>
            ws.id === drag.nodeId ? { ...ws, x: committed.x, y: committed.y } : ws,
          ),
        );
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
  }, [enterWorkspace]);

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
      setActiveSelection(null);
      movingUntilMsRef.current = performance.now() + 150;

      const action = classifyWheelGesture(e);
      if (action.kind === "pinch_zoom") {
        const minZ = MOTION_TOKENS.lod.wsMinZoom;
        if (wsCamRef.current.zoom <= minZ * 1.005 && action.scaleFactor < 1) {
          // Continue pinching out past child minimum zoom ("捏回") triggers Portal Flip back to Atlas
          overPullRefVal.current += -Math.log(action.scaleFactor);
          if (overPullRef.current) {
            overPullRef.current.style.opacity = String(
              smoothstep(MOTION_TOKENS.portal.overPullHintThreshold, 0.2, overPullRefVal.current),
            );
          }
          if (overPullRefVal.current >= MOTION_TOKENS.portal.overPullCommitThreshold) {
            overPullRefVal.current = 0;
            if (overPullRef.current) {
              overPullRef.current.style.opacity = "0";
            }
            exitWorkspace();
          }
          return;
        }
        overPullRefVal.current = Math.max(0, overPullRefVal.current - 0.04);
        if (overPullRef.current) {
          overPullRef.current.style.opacity = String(
            smoothstep(MOTION_TOKENS.portal.overPullHintThreshold, 0.2, overPullRefVal.current),
          );
        }
        zoomAtPoint(
          wsCamRef.current,
          e.clientX,
          e.clientY,
          action.scaleFactor,
          MOTION_TOKENS.lod.wsMinZoom,
          MOTION_TOKENS.lod.wsMaxZoom,
        );
        setViewportTick((t) => t + 1);
      } else {
        wsCamRef.current.x += action.dx;
        wsCamRef.current.y += action.dy;
        setViewportTick((t) => t + 1);
      }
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
      const delta = classifySafariGesture(prev.scale, ge.scale, prev.rotation, ge.rotation);
      const { width, height } = viewportSizeRef.current;
      movingUntilMsRef.current = performance.now() + 150;
      const minZ = MOTION_TOKENS.lod.wsMinZoom;
      if (wsCamRef.current.zoom <= minZ * 1.005 && delta.scaleFactor < 1) {
        overPullRefVal.current += -Math.log(delta.scaleFactor);
        if (overPullRef.current) {
          overPullRef.current.style.opacity = String(
            smoothstep(MOTION_TOKENS.portal.overPullHintThreshold, 0.2, overPullRefVal.current),
          );
        }
        if (overPullRefVal.current >= MOTION_TOKENS.portal.overPullCommitThreshold) {
          overPullRefVal.current = 0;
          if (overPullRef.current) {
            overPullRef.current.style.opacity = "0";
          }
          safariGestureRef.current = null;
          exitWorkspace();
          return;
        }
      } else {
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
      setViewportTick((t) => t + 1);
    };

    const onWsGestureEnd = () => {
      safariGestureRef.current = null;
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
  }, [exitWorkspace]);

  // ===== Workspace Pan & Card Drag Handlers =====
  const handleWorkspacePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (portalRef.current.getMode() !== "workspace") return;
    const target = e.target as HTMLElement;
    if (target.closest(".card") || target.closest(".selection-bar")) {
      return;
    }
    setActiveSelection(null);
    wsPhysicsRef.current.setSelectionActive(false, performance.now());
    setSelectedNodeId(null);

    if (e.altKey && wsPhysicsRef.current.getMode() === "workspace_far") {
      const { width, height } = viewportSizeRef.current;
      const pivot = screenToWorld(wsCamRef.current, width / 2, height / 2);
      wsPhysicsRef.current.rotateStep(pivot.x, pivot.y, (15 * Math.PI) / 180, performance.now());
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
      history: [{ x: e.clientX, y: e.clientY, timeMs: performance.now() }],
    };
  }, []);

  const handleWorkspacePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const now = performance.now();
    if (cardDragRef.current) {
      const drag = cardDragRef.current;
      const dx = (e.clientX - drag.startClientX) / wsCamRef.current.zoom;
      const dy = (e.clientY - drag.startClientY) / wsCamRef.current.zoom;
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
      const drag = cardDragRef.current;
      cardDragRef.current = null;
      setDraggingCardId(null);
      const committed = wsPhysicsRef.current.endDrag(true);
      const wsId = activeWorkspaceIdRef.current;
      if (drag.moved && committed && wsId) {
        setWorkspaceContent((prev) => {
          const bundle = prev[wsId];
          if (!bundle) return prev;
          return {
            ...prev,
            [wsId]: {
              ...bundle,
              nodes: bundle.nodes.map((node) =>
                node.id === drag.nodeId ? { ...node, x: committed.x, y: committed.y } : node,
              ),
            },
          };
        });
      }
      return;
    }

    if (wsPanRef.current) {
      const vel = computeReleaseVelocity(wsPanRef.current.history, now, reducedMotionRef.current);
      wsCamRef.current.vx = vel.x;
      wsCamRef.current.vy = vel.y;
      wsPanRef.current = null;
      setViewportTick((t) => t + 1);
    }
  }, []);

  const handleCardDragStart = useCallback(
    (nodeId: string, event: ReactPointerEvent<HTMLElement>) => {
      event.stopPropagation();
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      const node = workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      setDraggingCardId(nodeId);
      wsPhysicsRef.current.beginDrag(nodeId);
      cardDragRef.current = {
        nodeId,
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
  const nextId = useCallback((prefix: string): string => {
    idCounterRef.current += 1;
    return `${prefix}-${idCounterRef.current}`;
  }, []);

  const spawnAiBranches = useCallback(
    (
      parentNodeId: string | null,
      prompts: string[],
      sourceSelection?: { quote: string; startOffset: number; endOffset: number },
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

      const newNodes: AiBranchNode[] = [];
      const newEdges: CanvasEdge[] = [];
      const streamsToStart: Array<{ nodeId: string; text: string }> = [];

      prompts.forEach((prompt, idx) => {
        const nodeId = nextId("branch");
        const baseX = parent ? parent.x + parent.width + 96 : 120 + idx * 440;
        const baseY = parent ? parent.y + (existingSiblingCount + idx - 0.5) * 240 : 80 + idx * 240;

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

        const fullAnswer = buildMockAiAnswer(prompt, sourceSelection?.quote);
        const branchNode = createAiBranchNode({
          id: nodeId,
          workspaceId: wsId,
          parentId: parent?.id ?? null,
          x: baseX,
          y: baseY,
          width: 400,
          prompt,
          content: "",
          summary: deriveSummary(prompt),
          sourceSelection: selectionObj,
          aiMeta: {
            model: pickMockModel(idCounterRef.current + idx),
            status: "streaming",
            timestampLabel: "生成中",
          },
        });

        newNodes.push(branchNode);
        if (parent) {
          newEdges.push(
            createCanvasEdge({
              id: nextId("edge"),
              workspaceId: wsId,
              sourceNodeId: parent.id,
              targetNodeId: nodeId,
              kind: "branch",
            }),
          );
        }
        streamsToStart.push({ nodeId, text: fullAnswer });

        // Request critically-damped collision avoidance (respects frozen set + 600ms post-selection delay)
        wsPhysicsRef.current.requestAvoidance(
          {
            candidateId: nodeId,
            x: baseX,
            y: baseY,
            width: branchNode.width,
            height: 220,
          },
          performance.now(),
        );
      });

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

      for (const item of streamsToStart) {
        streamEngineRef.current.start(item.nodeId, item.text);
      }
    },
    [nextId],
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
        spawnAiBranches(null, [`围绕「${sel.quote}」另开一个独立视角`]);
      } else if (action === "todo") {
        const taskTitle = sel.quote.slice(0, 28);
        setWorkspaceContent((prev) => {
          const bundle = prev[wsId];
          if (!bundle) return prev;
          const existingTimeline = bundle.nodes.find((n) => n.kind === "timeline_task");
          if (existingTimeline && existingTimeline.kind === "timeline_task") {
            const newItem = createTimelineTaskItem({
              id: nextId("task"),
              title: taskTitle,
              status: "todo",
              startRatio: 0.45,
              endRatio: 0.85,
            });
            const updatedItems = [...existingTimeline.timeline.items, newItem];
            return {
              ...prev,
              [wsId]: {
                ...bundle,
                nodes: bundle.nodes.map((n) =>
                  n.id === existingTimeline.id && n.kind === "timeline_task"
                    ? {
                        ...n,
                        summary: summarizeTimelineTasks(updatedItems),
                        timeline: { ...n.timeline, items: updatedItems },
                      }
                    : n,
                ),
              },
            };
          }

          const newTimeline = createTimelineTaskNode({
            id: nextId("tl"),
            workspaceId: wsId,
            x: 40,
            y: 620,
            title: "行动待办 · 时间线",
            timeline: {
              items: [
                createTimelineTaskItem({
                  id: nextId("task"),
                  title: taskTitle,
                  status: "todo",
                  startRatio: 0.35,
                  endRatio: 0.78,
                }),
              ],
            },
          });
          return {
            ...prev,
            [wsId]: {
              ...bundle,
              nodes: [...bundle.nodes, newTimeline],
            },
          };
        });
      }

      window.getSelection()?.removeAllRanges();
      setActiveSelection(null);
      wsPhysicsRef.current.setSelectionActive(false, performance.now());
      syncFrozenCards();
    },
    [nextId, spawnAiBranches, syncFrozenCards],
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
          setActiveSelection(null);
          wsPhysicsRef.current.setSelectionActive(false, performance.now());
          syncFrozenCards();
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

      const fullBodyText = bodyEl.textContent ?? "";
      const startOffset = Math.max(0, fullBodyText.indexOf(text));
      const endOffset = startOffset + text.length;

      setActiveSelection({
        sourceNodeId,
        quote: text,
        startOffset,
        endOffset,
        x,
        y,
      });
      wsPhysicsRef.current.setSelectionActive(true, performance.now());
      syncFrozenCards();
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
  }, [syncFrozenCards]);

  // Global keyboard shortcuts (Esc, 1/2/3 selection actions, Atlas navigation & rotation)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingInput =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable;

      if (e.key === "Escape") {
        if (activeSelectionRef.current) {
          setActiveSelection(null);
          wsPhysicsRef.current.setSelectionActive(false, performance.now());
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

      if (isEditingInput) {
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
  }, [enterWorkspace, exitWorkspace, handleSelectionBarAction]);

  const handleCreateNote = useCallback(() => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const { width, height } = viewportSizeRef.current;
    const center = screenToWorld(wsCamRef.current, width / 2, height / 2);
    const noteNode = createNoteNode({
      id: nextId("note"),
      workspaceId: wsId,
      x: Math.round(center.x - 170),
      y: Math.round(center.y - 80),
      title: "新自由笔记",
      content: "",
    });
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
    setSelectedNodeId(noteNode.id);
  }, [nextId]);

  const handleCreateTopic = useCallback(() => {
    const title = newTopicTitle.trim();
    if (!title) return;
    const newWsId = nextId("ws-topic");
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
    setWorkspaces((prev) => [...prev, newWs]);
    if (nearestHub) {
      setWorkspaceLinks((prev) => [
        ...prev,
        createWorkspaceLink({
          id: nextId("wlink"),
          sourceWorkspaceId: nearestHub.id,
          targetWorkspaceId: newWsId,
          weak: true,
          weight: MOTION_TOKENS.network.weakWeight,
        }),
      ]);
    }
    setWorkspaceContent((prev) => ({
      ...prev,
      [newWsId]: {
        nodes: [
          createAiBranchNode({
            id: `${newWsId}-root`,
            workspaceId: newWsId,
            x: 0,
            y: 0,
            prompt: `开启「${title}」的第一条思考线索`,
            content: "选中任意词语即可划词分叉，或点击下方“分叉 ×N”同时展开多条并行分支。",
            summary: `「${title}」起点卡片`,
            aiMeta: {
              model: "claude-sonnet",
              status: "completed",
              timestampLabel: formatCurrentClock(),
            },
          }),
        ],
        edges: [],
      },
    }));
    setNewTopicTitle("");
    setCreatingTopic(false);
  }, [newTopicTitle, nextId]);

  const handleUpdateNote = useCallback(
    (nodeId: string, patch: { title?: string; content?: string }) => {
      const wsId = activeWorkspaceIdRef.current;
      if (!wsId) return;
      setWorkspaceContent((prev) => {
        const bundle = prev[wsId];
        if (!bundle) return prev;
        return {
          ...prev,
          [wsId]: {
            ...bundle,
            nodes: bundle.nodes.map((node) => {
              if (node.id !== nodeId || node.kind !== "note") return node;
              const nextTitle = patch.title ?? node.title;
              const nextContent = patch.content ?? node.content;
              return {
                ...node,
                title: nextTitle,
                content: nextContent,
                summary: deriveSummary(nextContent || nextTitle),
                updatedAt: Date.now(),
              };
            }),
          },
        };
      });
    },
    [],
  );

  const handleToggleTaskStatus = useCallback((nodeId: string, taskId: string) => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    setWorkspaceContent((prev) => {
      const bundle = prev[wsId];
      if (!bundle) return prev;
      return {
        ...prev,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((node) => {
            if (node.id !== nodeId || node.kind !== "timeline_task") return node;
            const nextItems = node.timeline.items.map((item) =>
              item.id === taskId ? { ...item, status: cycleTimelineTaskStatus(item.status) } : item,
            );
            return {
              ...node,
              summary: summarizeTimelineTasks(nextItems),
              updatedAt: Date.now(),
              timeline: {
                ...node.timeline,
                items: nextItems,
              },
            };
          }),
        },
      };
    });
  }, []);

  const handleAbortStream = useCallback((nodeId: string) => {
    streamEngineRef.current.abort(nodeId);
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    setWorkspaceContent((prev) => {
      const bundle = prev[wsId];
      if (!bundle) return prev;
      return {
        ...prev,
        [wsId]: {
          ...bundle,
          nodes: bundle.nodes.map((node) =>
            node.id === nodeId && node.kind === "ai_branch"
              ? {
                  ...node,
                  aiMeta: {
                    ...node.aiMeta,
                    status: "aborted",
                    timestampLabel: "已停止",
                  },
                }
              : node,
          ),
        },
      };
    });
  }, []);

  const handleJumpToNode = useCallback((targetNodeId: string) => {
    const wsId = activeWorkspaceIdRef.current;
    if (!wsId) return;
    const node = workspaceContentRef.current[wsId]?.nodes.find((n) => n.id === targetNodeId);
    if (!node) return;
    const { width, height } = viewportSizeRef.current;
    const z = wsCamRef.current.zoom;
    wsCamRef.current.x = width / 2 - (node.x + node.width / 2) * z;
    wsCamRef.current.y = height / 2 - (node.y + 110) * z;
    setFlashingNodeId(targetNodeId);
    setViewportTick((t) => t + 1);
    window.setTimeout(() => {
      setFlashingNodeId((cur) => (cur === targetNodeId ? null : cur));
    }, 650);
  }, []);

  const handleRegisterElement = useCallback((nodeId: string, element: HTMLDivElement | null) => {
    if (element) {
      cardElementsRef.current.set(nodeId, element);
    } else {
      cardElementsRef.current.delete(nodeId);
    }
  }, []);

  // Build map of source-selection anchor highlights per parent card
  const anchorsByParentId = useMemo(() => {
    const map = new Map<string, AnchorLinkTarget[]>();
    for (const node of currentBundle.nodes) {
      if (node.kind === "ai_branch" && node.sourceSelection) {
        const list = map.get(node.sourceSelection.sourceNodeId) ?? [];
        list.push({
          targetNodeId: node.id,
          quote: node.sourceSelection.quote,
          anchorIndex: node.sourceSelection.anchorIndex ?? list.length + 1,
        });
        map.set(node.sourceSelection.sourceNodeId, list);
      }
    }
    return map;
  }, [currentBundle.nodes]);

  // Spatial-order sorted Atlas topics for accessible screen-reader tree
  const sortedAtlasTopics = useMemo(() => {
    return [...workspaces].sort((a, b) => a.y - b.y || a.x - b.x);
  }, [workspaces]);

  // Viewport virtualization check (200px buffer around screen bounds)
  const isNodeInViewportBuffer = (node: CanvasNode): boolean => {
    void viewportTick;
    const cam = wsCamRef.current;
    const { width, height } = viewportSizeRef.current;
    const pos = worldToScreen(cam, node.x, node.y);
    const w = node.width * cam.zoom;
    const h = (cardHeightsRef.current.get(node.id) ?? node.height ?? 260) * cam.zoom;
    return (
      pos.x + w >= -VIEWPORT_BUFFER_PX &&
      pos.x <= width + VIEWPORT_BUFFER_PX &&
      pos.y + h >= -VIEWPORT_BUFFER_PX &&
      pos.y <= height + VIEWPORT_BUFFER_PX
    );
  };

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
          style={{ display: uiMode === "atlas" ? "none" : "block" }}
          onPointerDown={handleWorkspacePointerDown}
          onPointerMove={handleWorkspacePointerMove}
          onPointerUp={handleWorkspacePointerUp}
        >
          <canvas ref={wsCanvasRef} className="workspace-canvas" />
          <div ref={worldRef} className="world-container">
            {currentBundle.nodes.map((node) => {
              if (!isNodeInViewportBuffer(node)) {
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
                    childCount={getBranchChildCount(currentBundle.edges, node.id)}
                    anchors={anchorsByParentId.get(node.id) ?? []}
                    selected={selectedNodeId === node.id}
                    flashing={flashingNodeId === node.id}
                    dragging={draggingCardId === node.id}
                    onSelect={(id) => {
                      setSelectedNodeId(id);
                      selectedNodeIdRef.current = id;
                      syncFrozenCards();
                    }}
                    onHoverChange={(id, hovered) => {
                      if (hovered) hoveredCardIdsRef.current.add(id);
                      else hoveredCardIdsRef.current.delete(id);
                      syncFrozenCards();
                    }}
                    onDragStart={handleCardDragStart}
                    onJumpToNode={handleJumpToNode}
                    onHighlightEdge={(targetId) => {
                      highlightedEdgeTargetRef.current = targetId;
                    }}
                    onSpawnFollowUps={(parentId, prompts) => spawnAiBranches(parentId, prompts)}
                    onAbortStream={handleAbortStream}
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
                    onSelect={(id) => {
                      setSelectedNodeId(id);
                      selectedNodeIdRef.current = id;
                      syncFrozenCards();
                    }}
                    onHoverChange={(id, hovered) => {
                      if (hovered) hoveredCardIdsRef.current.add(id);
                      else hoveredCardIdsRef.current.delete(id);
                      syncFrozenCards();
                    }}
                    onFocusChange={(id, focused) => {
                      if (focused) focusedCardIdsRef.current.add(id);
                      else focusedCardIdsRef.current.delete(id);
                      syncFrozenCards();
                    }}
                    onDragStart={handleCardDragStart}
                    onUpdateNote={handleUpdateNote}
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
                  onSelect={(id) => {
                    setSelectedNodeId(id);
                    selectedNodeIdRef.current = id;
                    syncFrozenCards();
                  }}
                  onHoverChange={(id, hovered) => {
                    if (hovered) hoveredCardIdsRef.current.add(id);
                    else hoveredCardIdsRef.current.delete(id);
                    syncFrozenCards();
                  }}
                  onDragStart={handleCardDragStart}
                  onToggleTaskStatus={handleToggleTaskStatus}
                  onRegisterElement={handleRegisterElement}
                />
              );
            })}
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
      </div>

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
