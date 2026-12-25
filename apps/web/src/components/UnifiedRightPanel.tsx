import {
  type AiNodeMeta,
  type CanvasNode,
  type CanvasNodeKind,
  clampUtf16Safe,
  composeMarkdownDoc,
  hasAiAnswer,
  type IncludedCrossLinkNode,
  isNoteLikeKind,
  isTableData,
  isValidTableJson,
  normalizeVisibleNodeKind,
  parseMarkdownDoc,
  serializeTableToMarkdown,
  TABLE_BOUNDS,
  type TableColumn,
  type TableData,
  type TableRow,
} from "@adhd-brainstorm/shared";
import {
  type FormEvent,
  type MutableRefObject,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { formatClockLabel, generateStorageId } from "../adapters/storage.js";
import { exportDocumentToMarkdown } from "../export/markdownExport.js";
import { useIsMobileViewport } from "../hooks/useIsMobileViewport.js";
import type { AnchorLinkTarget, AvailableModelOption } from "./AiBranchCard.js";
import { BrainstormChatPanel, type BrainstormChatPanelProps } from "./BrainstormChatPanel.js";
import { CARD_KIND_META, CardKindGlyph, ORDERED_CARD_KINDS } from "./CardKindGlyph.js";
import type { Cm6AnchorSpan } from "./cm6EditorLoader.js";
import {
  clampSheetDragHeightPx,
  computeSheetSnapHeightPx,
  computeSheetVelocityPxPerSec,
  MOBILE_SHEET_METRICS,
  type MobileSheetSnap,
  resolveSheetRelease,
  type SheetVelocitySample,
  shouldAnimateSheetSnap,
} from "./mobileSheetGestures.js";
import { getAskAiShortcutLabel } from "./NoteCard.js";
import { SafeMarkdown } from "./SafeMarkdown.js";
import type { ActiveTextSelection, SelectionBarAction } from "./SelectionFloatingBar.js";
import { SourceCitationList } from "./SourceCitationList.js";
import type { TimelineTaskEditPatch } from "./TimelineTaskCard.js";
import {
  UnifiedMarkdownEditor,
  type UnifiedMarkdownEditorHandle,
} from "./UnifiedMarkdownEditor.js";

export type RightPanelMode = "chat" | "card";
export type RightPanelTab = "detail" | "points" | "settings";
export type DetailEditTarget = "none" | "user" | "answer";
export type TimelineRangePreset = "week" | "two_weeks" | "month";

export const RIGHT_PANEL_WIDTH_STORAGE_KEY = "adhd-brainstorm:right-panel-width-px";
export const RIGHT_PANEL_DEFAULT_MIN_PX = 340;
export const RIGHT_PANEL_DEFAULT_MAX_PX = 400;
export const RIGHT_PANEL_DEFAULT_VW_RATIO = 0.26;
export const RIGHT_PANEL_RESIZE_MIN_PX = 320;
export const RIGHT_PANEL_RESIZE_MAX_PX = 560;
export const RIGHT_PANEL_NARROW_DESKTOP_WIDTH_PX = 340;
export const RIGHT_PANEL_RESIZE_MIN_VIEWPORT_PX = 1100;
export const RIGHT_PANEL_EDGE_GAP_PX = 8;
export const RIGHT_PANEL_KEYBOARD_STEP_PX = 16;
export const RIGHT_PANEL_RESIZE_DRAG_THRESHOLD_PX = 2;

export function computeDefaultRightPanelWidthPx(viewportWidth: number): number {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  if (safeVw < 768) {
    return safeVw;
  }
  if (safeVw < RIGHT_PANEL_RESIZE_MIN_VIEWPORT_PX) {
    return RIGHT_PANEL_NARROW_DESKTOP_WIDTH_PX;
  }
  return Math.round(
    Math.min(
      RIGHT_PANEL_DEFAULT_MAX_PX,
      Math.max(RIGHT_PANEL_DEFAULT_MIN_PX, safeVw * RIGHT_PANEL_DEFAULT_VW_RATIO),
    ),
  );
}

export function computeRightPanelMaxResizeWidthPx(viewportWidth: number): number {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  return Math.max(
    RIGHT_PANEL_RESIZE_MIN_PX,
    Math.min(RIGHT_PANEL_RESIZE_MAX_PX, Math.floor(safeVw - 440)),
  );
}

export function clampRightPanelWidthPx(rawWidthPx: number, viewportWidth: number): number {
  const safeRaw = Number.isFinite(rawWidthPx)
    ? rawWidthPx
    : computeDefaultRightPanelWidthPx(viewportWidth);
  const maxPx = computeRightPanelMaxResizeWidthPx(viewportWidth);
  return Math.round(Math.min(maxPx, Math.max(RIGHT_PANEL_RESIZE_MIN_PX, safeRaw)));
}

export function computeEffectiveRightPanelWidthPx(
  viewportWidth: number,
  customWidthPx?: number | null,
): number {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  if (safeVw < 768) {
    return safeVw;
  }
  if (safeVw < RIGHT_PANEL_RESIZE_MIN_VIEWPORT_PX) {
    return RIGHT_PANEL_NARROW_DESKTOP_WIDTH_PX;
  }
  if (typeof customWidthPx === "number" && Number.isFinite(customWidthPx) && customWidthPx > 0) {
    return clampRightPanelWidthPx(customWidthPx, safeVw);
  }
  return computeDefaultRightPanelWidthPx(safeVw);
}

export function loadRightPanelWidthPx(): number | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < RIGHT_PANEL_RESIZE_MIN_PX) {
      return null;
    }
    return Math.round(
      Math.min(RIGHT_PANEL_RESIZE_MAX_PX, Math.max(RIGHT_PANEL_RESIZE_MIN_PX, parsed)),
    );
  } catch {
    return null;
  }
}

export function saveRightPanelWidthPx(widthPx: number): void {
  if (typeof window === "undefined" || !Number.isFinite(widthPx)) {
    return;
  }
  try {
    const clamped = Math.round(
      Math.min(RIGHT_PANEL_RESIZE_MAX_PX, Math.max(RIGHT_PANEL_RESIZE_MIN_PX, widthPx)),
    );
    window.localStorage.setItem(RIGHT_PANEL_WIDTH_STORAGE_KEY, String(clamped));
  } catch {
    // Ignore storage quota or private-browsing errors gracefully.
  }
}

export function clearRightPanelWidthPx(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.removeItem(RIGHT_PANEL_WIDTH_STORAGE_KEY);
  } catch {
    // Ignore storage errors gracefully.
  }
}

export interface RightPanelState {
  readonly open: boolean;
  readonly mode: RightPanelMode;
  readonly nodeId: string | null;
  readonly activeTab: RightPanelTab;
  readonly detailEditing: DetailEditTarget;
}

export interface ChatHistoryThreadOption {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly active: boolean;
}

export interface ActiveTableCell {
  readonly rowIdx: number;
  readonly colIdx: number;
}

export interface PreviousAiVersionSnapshot {
  readonly title: string;
  readonly content: string;
  readonly prompt?: string;
  readonly aiMeta?: AiNodeMeta;
  readonly thinking?: string;
}

export interface UnifiedRightPanelHandle {
  readonly flush: () => void;
}

export interface NodeChatProvenance {
  readonly messageId: string;
  readonly turnNumber: number;
  readonly model?: string | null;
  readonly createdAt?: number;
}

export interface UnifiedRightPanelProps {
  readonly node: CanvasNode | null;
  readonly nodeChatProvenance?: NodeChatProvenance | null;
  readonly onJumpToChatMessage?: (messageId: string) => void;
  /** v0.6-M3 single right-panel segmented mode (`"chat"` | `"card"`). Optional for standalone card tests. */
  readonly panelOpen?: boolean;
  readonly panelMode?: RightPanelMode;
  readonly onChangePanelMode?: (mode: RightPanelMode) => void;
  readonly brainstormSessionActive?: boolean;
  readonly chatPanelProps?: Omit<
    BrainstormChatPanelProps,
    "isMobile" | "compactMobileMode" | "inert" | "onEditableFocusChange" | "onBodyPointerDown"
  >;
  readonly onNewChat?: () => void;
  readonly onOrganizeLayout?: () => void;
  readonly chatHistoryThreads?: readonly ChatHistoryThreadOption[];
  readonly onSelectChatThread?: (threadId: string) => void;
  readonly activeTab: RightPanelTab;
  readonly detailEditing: DetailEditTarget;
  readonly canvasEditingThisNode: boolean;
  readonly anchors: readonly AnchorLinkTarget[];
  readonly thinking?: string;
  readonly contextCrossLinkNodes: readonly IncludedCrossLinkNode[];
  readonly availableModels: readonly AvailableModelOption[];
  readonly activeTableCell: ActiveTableCell | null;
  readonly tableStreaming: boolean;
  readonly tableAiError: string | null;
  readonly lossyConversionHint: boolean;
  readonly hasPreviousAiVersion: boolean;
  readonly demoHintVisible?: boolean;
  readonly inert?: boolean;
  readonly sessionResetSeq?: number;
  readonly panelHandleRef?: MutableRefObject<UnifiedRightPanelHandle | null>;
  /** v0.5-M2 mobile `< 768px` bottom-sheet mode (auto-detected via `useIsMobileViewport` when omitted). */
  readonly isMobileViewport?: boolean;
  /** v0.8-M1 desktop left-edge drag resize (`>= 1100px` desktop only; disabled on narrow desktop & mobile). */
  readonly desktopResizable?: boolean;
  readonly customPanelWidthPx?: number | null;
  readonly panelWidthTargetRef?: MutableRefObject<HTMLElement | null>;
  readonly onCommitPanelWidth?: (widthPx: number) => void;
  readonly onResetPanelWidth?: () => void;
  readonly mobileSheetSnap?: MobileSheetSnap;
  readonly onMobileSheetSnapChange?: (snap: MobileSheetSnap) => void;
  readonly onStartConnect?: (nodeId: string) => void;
  readonly subtreeChildCount?: number;
  readonly subtreeDescendantCount?: number;
  readonly subtreeCollapsed?: boolean;
  readonly subtreeHiddenDescendantCount?: number;
  readonly onToggleSubtree?: (nodeId: string) => void;
  readonly touchInlineSelection?: ActiveTextSelection | null;
  readonly onSelectionBarAction?: (action: SelectionBarAction) => void;
  readonly onMobileMenuOpenChange?: (open: boolean) => void;
  readonly mobileMenuCloseSignal?: number;

  readonly onSelectTab: (tab: RightPanelTab) => void;
  readonly onChangeDetailEditing: (target: DetailEditTarget) => void;
  readonly onSwitchFromCanvasToPanelEdit: (nodeId: string, target: DetailEditTarget) => void;
  readonly onEditableFocusChange?: (focused: boolean) => void;
  readonly onClose: () => void;
  readonly onLocateCard: (nodeId: string) => void;
  readonly onEnterCanvasEdit: (nodeId: string) => void;
  readonly onToggleRoot: (nodeId: string) => void;
  readonly onConvertKind: (nodeId: string, targetKind: CanvasNodeKind) => void;
  readonly onSwitchAiModel: (nodeId: string, profileId: string, model: string) => void;
  readonly onUpdateNote: (
    nodeId: string,
    patch: { title?: string; content?: string },
    mappedAnchors?: readonly Cm6AnchorSpan[],
    options?: { readonly skipOutbox?: boolean },
  ) => void;
  readonly onUpdateUserPrompt: (
    nodeId: string,
    promptDoc: string,
    options?: { readonly skipOutbox?: boolean },
  ) => void;
  readonly onUpdateAiAnswer: (
    nodeId: string,
    nextContent: string,
    mappedAnchors?: readonly Cm6AnchorSpan[],
  ) => void;
  readonly onUpdateKeyPoints: (nodeId: string, keyPoints: string[]) => void;
  readonly onExtractKeyPoints: (nodeId: string) => void;
  readonly onAskAi: (nodeId: string, overrideDoc?: string) => void;
  readonly onAbortStream: (nodeId: string) => void;
  readonly onRetryAi: (nodeId: string) => void;
  readonly onForkWithModel: (nodeId: string, profileId?: string, model?: string) => void;
  readonly onRestorePreviousAiVersion: (nodeId: string) => void;
  readonly onDeleteAiAnswer: (nodeId: string) => void;
  readonly onSubmitFollowUp: (sourceNodeId: string, prompt: string) => void;
  readonly onUpdateTable: (nodeId: string, patch: { title?: string; table?: TableData }) => void;
  readonly onGenerateTableWithAi: (nodeId: string, prompt: string) => void;
  readonly onAbortTableStream: (nodeId: string) => void;
  readonly onUpdateTimelineHeader: (
    nodeId: string,
    patch: { title?: string; description?: string },
  ) => void;
  readonly onUpdateTimelineRange: (nodeId: string, preset: TimelineRangePreset) => void;
  readonly onUpdateTimelineLane: (nodeId: string, lane: string) => void;
  readonly onToggleTaskStatus: (nodeId: string, taskId: string) => void;
  readonly onAddTimelineTask: (
    nodeId: string,
    input: { readonly title: string; readonly startRatio: number; readonly endRatio: number },
  ) => void;
  readonly onUpdateTimelineTask?: (
    nodeId: string,
    taskId: string,
    patch: TimelineTaskEditPatch,
  ) => void;
  readonly onDeleteTimelineTask?: (nodeId: string, taskId: string) => void;
  readonly onJumpToNode: (nodeId: string) => void;
  readonly onHighlightEdge: (targetNodeId: string | null) => void;
  readonly onDoubleClickProseWord?: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onClearSelection?: () => void;
  readonly onOpenModelSettings?: () => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onRemoveNodeSource?: (nodeId: string, url: string) => void;
  readonly onDeleteNode: (nodeId: string) => void;
}

const MAX_KEY_POINTS = 6;
const POINTS_DEBOUNCE_MS = 150;

const TIMELINE_STATUS_LABELS = {
  todo: "待办",
  doing: "进行中",
  done: "已完成",
} as const;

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

function readOwnCell(cells: Record<string, string>, colId: string): string {
  return Object.hasOwn(cells, colId) ? (cells[colId] ?? "") : "";
}

function inferTimelinePreset(startAt: number, endAt: number): TimelineRangePreset {
  const days = Math.max(1, Math.round((endAt - startAt) / (24 * 60 * 60 * 1000)));
  if (days >= 24) return "month";
  if (days >= 11) return "two_weeks";
  return "week";
}

function getPanelDisplayTitle(node: CanvasNode): string {
  const title = node.title.trim();
  if (title.length > 0) return title;
  if (isNoteLikeKind(node.kind)) {
    const promptFirst = node.prompt ? parseMarkdownDoc(node.prompt).title.trim() : "";
    if (promptFirst.length > 0) return promptFirst;
    return "自由笔记";
  }
  if (node.kind === "table") return "未命名表格";
  return "未命名时间线";
}

function serializeNodeForCopy(node: CanvasNode): string {
  if (node.kind === "note" || node.kind === "ai_branch") {
    if (hasAiAnswer(node)) {
      const userPart = node.prompt?.trim() || node.title.trim();
      const kps = (node.aiMeta?.keyPoints ?? []).filter((p) => p.trim().length > 0);
      const parts: string[] = [];
      if (userPart) parts.push(userPart);
      if (kps.length > 0) {
        parts.push(`> 要点\n${kps.map((p) => `> - ${p}`).join("\n")}`);
      }
      if (node.content.trim().length > 0) {
        parts.push(`### AI 回答\n\n${node.content.trim()}`);
      }
      return parts.join("\n\n");
    }
    return exportDocumentToMarkdown(node.title, node.content);
  }
  if (node.kind === "table") {
    const heading = node.title.trim() ? `# ${node.title.trim()}\n\n` : "";
    const caption = node.table.caption?.trim() ? `${node.table.caption.trim()}\n\n` : "";
    return `${heading}${caption}${serializeTableToMarkdown(node.table)}`;
  }
  const heading = node.title.trim() ? `# ${node.title.trim()}\n\n` : "";
  const desc = node.timeline.description?.trim() ? `${node.timeline.description.trim()}\n\n` : "";
  const lines = node.timeline.items.map(
    (item) => `- [${item.status === "done" ? "x" : " "}] ${item.title}`,
  );
  return `${heading}${desc}${lines.join("\n")}`;
}

function resolveClickSourceOffset(
  event: ReactMouseEvent<HTMLElement>,
  containerEl: HTMLElement | null,
): { readonly offset: number; readonly inBody: boolean } | null {
  if (!containerEl) return null;
  const docWithCaret = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let offsetNode: Node | null = null;
  let localOffset = 0;

  if (typeof docWithCaret.caretPositionFromPoint === "function") {
    const pos = docWithCaret.caretPositionFromPoint(event.clientX, event.clientY);
    if (pos?.offsetNode && containerEl.contains(pos.offsetNode)) {
      offsetNode = pos.offsetNode;
      localOffset = pos.offset;
    }
  } else if (typeof docWithCaret.caretRangeFromPoint === "function") {
    const range = docWithCaret.caretRangeFromPoint(event.clientX, event.clientY);
    if (range?.startContainer && containerEl.contains(range.startContainer)) {
      offsetNode = range.startContainer;
      localOffset = range.startOffset;
    }
  }

  const probeEl =
    offsetNode instanceof Element
      ? offsetNode
      : (offsetNode?.parentElement ?? (event.target instanceof Element ? event.target : null));
  const srcSpan = probeEl?.closest<HTMLElement>("[data-src-start]");
  if (!srcSpan || !containerEl.contains(srcSpan)) {
    return null;
  }
  const srcStart = Number(srcSpan.dataset.srcStart);
  const srcEnd = Number(srcSpan.dataset.srcEnd);
  if (!Number.isFinite(srcStart)) {
    return null;
  }
  const resolved = srcStart + Math.max(0, localOffset);
  return {
    offset: Number.isFinite(srcEnd) ? Math.min(srcEnd, resolved) : resolved,
    inBody: Boolean(srcSpan.closest("[data-card-body-id]")),
  };
}

function isEditablePanelTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return !target.disabled;
  }
  const cmContent = target.closest(".cm-content");
  if (cmContent) {
    if (cmContent.getAttribute("contenteditable") === "false") {
      return false;
    }
    return !target.closest("[aria-disabled='true']");
  }
  if (target.isContentEditable || target.closest("[contenteditable='true']")) {
    return !target.closest("[aria-disabled='true']");
  }
  return false;
}

function hasNonEmptySelection(): boolean {
  if (typeof window === "undefined") return false;
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

export const UnifiedRightPanel = memo(function UnifiedRightPanel({
  node,
  nodeChatProvenance = null,
  onJumpToChatMessage,
  panelOpen,
  panelMode = "card",
  onChangePanelMode,
  brainstormSessionActive = false,
  chatPanelProps,
  onNewChat,
  onOrganizeLayout,
  chatHistoryThreads = [],
  onSelectChatThread,
  activeTab,
  detailEditing,
  canvasEditingThisNode,
  anchors,
  thinking,
  contextCrossLinkNodes,
  availableModels,
  activeTableCell,
  tableStreaming,
  tableAiError,
  lossyConversionHint,
  hasPreviousAiVersion,
  demoHintVisible = false,
  inert = false,
  sessionResetSeq = 0,
  panelHandleRef,
  isMobileViewport: isMobileViewportProp,
  desktopResizable: desktopResizableProp,
  customPanelWidthPx,
  panelWidthTargetRef,
  onCommitPanelWidth,
  onResetPanelWidth,
  mobileSheetSnap,
  onMobileSheetSnapChange,
  onStartConnect,
  subtreeChildCount = 0,
  subtreeDescendantCount = 0,
  subtreeCollapsed = false,
  subtreeHiddenDescendantCount = 0,
  onToggleSubtree,
  touchInlineSelection,
  onSelectionBarAction,
  onMobileMenuOpenChange,
  mobileMenuCloseSignal = 0,
  onSelectTab,
  onChangeDetailEditing,
  onSwitchFromCanvasToPanelEdit,
  onEditableFocusChange,
  onClose,
  onLocateCard,
  onEnterCanvasEdit,
  onToggleRoot,
  onConvertKind,
  onSwitchAiModel,
  onUpdateNote,
  onUpdateUserPrompt,
  onUpdateAiAnswer,
  onUpdateKeyPoints,
  onExtractKeyPoints,
  onAskAi,
  onAbortStream,
  onRetryAi,
  onForkWithModel,
  onRestorePreviousAiVersion,
  onDeleteAiAnswer,
  onSubmitFollowUp,
  onUpdateTable,
  onGenerateTableWithAi,
  onAbortTableStream,
  onUpdateTimelineHeader,
  onUpdateTimelineRange,
  onUpdateTimelineLane,
  onToggleTaskStatus,
  onAddTimelineTask,
  onUpdateTimelineTask,
  onDeleteTimelineTask,
  onJumpToNode,
  onHighlightEdge,
  onDoubleClickProseWord,
  onClearSelection,
  onOpenModelSettings,
  onOpenExternalUrl,
  onRemoveNodeSource,
  onDeleteNode,
}: UnifiedRightPanelProps) {
  const detectedMobileViewport = useIsMobileViewport();
  const isMobile = isMobileViewportProp ?? detectedMobileViewport;
  const [viewportWidthPx, setViewportWidthPx] = useState<number>(() =>
    typeof window === "undefined" ? 1440 : window.innerWidth || 1440,
  );
  const [localCommittedWidthPx, setLocalCommittedWidthPx] = useState<number | null>(() =>
    loadRightPanelWidthPx(),
  );

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleViewportResize = () => {
      setViewportWidthPx(window.innerWidth || 1440);
    };
    handleViewportResize();
    window.addEventListener("resize", handleViewportResize);
    return () => window.removeEventListener("resize", handleViewportResize);
  }, []);

  const standaloneCanResize = viewportWidthPx >= RIGHT_PANEL_RESIZE_MIN_VIEWPORT_PX;
  const effectiveDesktopResizable = !isMobile && (desktopResizableProp ?? standaloneCanResize);
  const resolvedCustomPanelWidthPx =
    customPanelWidthPx !== undefined ? customPanelWidthPx : localCommittedWidthPx;
  const maxResizeWidthPx = computeRightPanelMaxResizeWidthPx(viewportWidthPx);
  const currentPanelWidthPx = computeEffectiveRightPanelWidthPx(
    viewportWidthPx,
    resolvedCustomPanelWidthPx,
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const [contextExpanded, setContextExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [followUpText, setFollowUpText] = useState("");
  const [emptyHintVisible, setEmptyHintVisible] = useState(false);
  const [initialCaretOffset, setInitialCaretOffset] = useState<number | null>(null);
  const [pointsDraft, setPointsDraft] = useState<string[]>([]);
  const [draggingPointIdx, setDraggingPointIdx] = useState<number | null>(null);
  const [tableAiOpen, setTableAiOpen] = useState(false);
  const [tableAiPrompt, setTableAiPrompt] = useState("");
  const [timelineTaskDraft, setTimelineTaskDraft] = useState("");
  const [laneDraft, setLaneDraft] = useState("");
  const [tableBoundsNotice, setTableBoundsNotice] = useState<string | null>(null);
  const [internalSheetSnap, setInternalSheetSnap] = useState<MobileSheetSnap>("half");
  const [localTouchSelectionActive, setLocalTouchSelectionActive] = useState(false);
  const [kbOpen, setKbOpen] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.documentElement.dataset.kbOpen === "true" : false,
  );
  const [chatHistorySubmenuOpen, setChatHistorySubmenuOpen] = useState(false);

  const effectiveMode: RightPanelMode = panelMode;
  const effectiveOpen = panelOpen ?? node !== null;
  const isChatMode = effectiveMode === "chat";
  const compactChatMobile =
    isMobile && isChatMode && kbOpen && (mobileSheetSnap ?? internalSheetSnap) !== "full";
  const compactChatMobileRef = useRef<boolean>(compactChatMobile);
  compactChatMobileRef.current = compactChatMobile;

  const effectiveSheetSnap: MobileSheetSnap = mobileSheetSnap ?? internalSheetSnap;
  const effectiveSheetSnapRef = useRef<MobileSheetSnap>(effectiveSheetSnap);
  effectiveSheetSnapRef.current = effectiveSheetSnap;

  const setSheetSnap = useCallback(
    (nextSnap: MobileSheetSnap) => {
      effectiveSheetSnapRef.current = nextSnap;
      if (mobileSheetSnap === undefined) {
        setInternalSheetSnap(nextSnap);
      }
      onMobileSheetSnapChange?.(nextSnap);
    },
    [mobileSheetSnap, onMobileSheetSnapChange],
  );
  const setSheetSnapRef = useRef(setSheetSnap);
  setSheetSnapRef.current = setSheetSnap;

  const sheetDragRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly startHeight: number;
    readonly startSnap: MobileSheetSnap;
    readonly startedCompactChat: boolean;
    readonly source: "handle" | "body";
    dragging: boolean;
    samples: SheetVelocitySample[];
  } | null>(null);
  const selectionDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastMobileMenuCloseSignalRef = useRef<number>(mobileMenuCloseSignal);

  const panelRef = useRef<HTMLElement | null>(null);
  const desktopResizeCleanupRef = useRef<(() => void) | null>(null);
  const onCommitPanelWidthRef = useRef(onCommitPanelWidth);
  onCommitPanelWidthRef.current = onCommitPanelWidth;
  const onResetPanelWidthRef = useRef(onResetPanelWidth);
  onResetPanelWidthRef.current = onResetPanelWidth;

  const stopDesktopResizeSession = useCallback(() => {
    const cleanup = desktopResizeCleanupRef.current;
    desktopResizeCleanupRef.current = null;
    cleanup?.();
  }, []);

  useEffect(() => {
    return () => {
      stopDesktopResizeSession();
    };
  }, [stopDesktopResizeSession]);

  useEffect(() => {
    if (!effectiveDesktopResizable || !effectiveOpen) {
      stopDesktopResizeSession();
    }
  }, [effectiveDesktopResizable, effectiveOpen, stopDesktopResizeSession]);

  const handleResizePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!effectiveDesktopResizable || inert) return;
      if (e.button !== 0 || e.pointerType === "touch") return;
      const panelEl = panelRef.current;
      if (!panelEl || typeof window === "undefined") return;

      // Do NOT call e.preventDefault() on pointerdown: per W3C Pointer Events spec,
      // preventing default on primary pointerdown suppresses compatible mousedown/dblclick.
      e.stopPropagation();
      stopDesktopResizeSession();

      const targetEl = panelWidthTargetRef?.current ?? panelEl;
      const rectWidth = panelEl.getBoundingClientRect().width;
      const inlineVarWidth = Number.parseFloat(targetEl.style.getPropertyValue("--right-panel-w"));
      const startWidth =
        rectWidth > 0
          ? rectWidth
          : Number.isFinite(inlineVarWidth) && inlineVarWidth > 0
            ? inlineVarWidth
            : computeEffectiveRightPanelWidthPx(window.innerWidth, loadRightPanelWidthPx());

      const handleEl = e.currentTarget;
      const startX = e.clientX;
      const startY = e.clientY;
      const pointerId = e.pointerId;
      let latestWidth = clampRightPanelWidthPx(startWidth, window.innerWidth);
      let dragging = false;
      let moved = false;
      let finished = false;
      let rafId: number | null = null;

      const applyCssWidth = (widthPx: number) => {
        targetEl.style.setProperty("--right-panel-w", `${widthPx}px`);
      };

      const finish = (commit: boolean) => {
        if (finished) return;
        finished = true;
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        window.removeEventListener("pointercancel", handleCancel);
        window.removeEventListener("blur", handleBlur);
        if (dragging) {
          try {
            if (handleEl.hasPointerCapture?.(pointerId)) {
              handleEl.releasePointerCapture?.(pointerId);
            }
          } catch {
            // Ignore release errors when handle is detached or capture was already released.
          }
          panelEl.classList.remove("is-resizing");
          document.body.classList.remove("is-panel-resizing");
        }
        if (desktopResizeCleanupRef.current === cleanup) {
          desktopResizeCleanupRef.current = null;
        }
        if (commit && dragging && moved) {
          applyCssWidth(latestWidth);
          setLocalCommittedWidthPx(latestWidth);
          if (onCommitPanelWidthRef.current) {
            onCommitPanelWidthRef.current(latestWidth);
          } else {
            saveRightPanelWidthPx(latestWidth);
          }
        }
      };

      const handleMove = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = startX - ev.clientX;
        const dy = ev.clientY - startY;
        if (!dragging) {
          if (Math.hypot(dx, dy) <= RIGHT_PANEL_RESIZE_DRAG_THRESHOLD_PX) {
            return;
          }
          dragging = true;
          try {
            handleEl.setPointerCapture?.(pointerId);
          } catch {
            // Ignore unsupported or synthetic pointerId capture errors.
          }
          panelEl.classList.add("is-resizing");
          document.body.classList.add("is-panel-resizing");
        }
        if (Math.abs(dx) >= 1) {
          moved = true;
        }
        latestWidth = clampRightPanelWidthPx(startWidth + dx, window.innerWidth);
        if (rafId === null) {
          rafId = requestAnimationFrame(() => {
            rafId = null;
            applyCssWidth(latestWidth);
          });
        }
      };

      const handleUp = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finish(true);
      };

      const handleCancel = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finish(true);
      };

      const handleBlur = () => {
        finish(true);
      };

      const cleanup = () => {
        finish(false);
      };

      desktopResizeCleanupRef.current = cleanup;
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
      window.addEventListener("pointercancel", handleCancel);
      window.addEventListener("blur", handleBlur);
    },
    [effectiveDesktopResizable, inert, panelWidthTargetRef, stopDesktopResizeSession],
  );

  const handleResizeClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
  }, []);

  const handleResizeDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      e.stopPropagation();
      if (!effectiveDesktopResizable || inert) return;
      e.preventDefault();
      stopDesktopResizeSession();
      const targetEl = panelWidthTargetRef?.current ?? panelRef.current;
      targetEl?.style.removeProperty("--right-panel-w");
      setLocalCommittedWidthPx(null);
      if (onResetPanelWidthRef.current) {
        onResetPanelWidthRef.current();
      } else {
        clearRightPanelWidthPx();
      }
    },
    [effectiveDesktopResizable, inert, panelWidthTargetRef, stopDesktopResizeSession],
  );

  const handleResizeKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!effectiveDesktopResizable || inert || typeof window === "undefined") return;
      if (isImeComposingEvent(e)) return;
      const panelEl = panelRef.current;
      if (!panelEl) return;
      const targetEl = panelWidthTargetRef?.current ?? panelEl;

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        stopDesktopResizeSession();
        const inlineVarWidth = Number.parseFloat(
          targetEl.style.getPropertyValue("--right-panel-w"),
        );
        const rectWidth = panelEl.getBoundingClientRect().width;
        const baseWidth =
          Number.isFinite(inlineVarWidth) && inlineVarWidth > 0
            ? inlineVarWidth
            : rectWidth > 0
              ? rectWidth
              : currentPanelWidthPx;
        const delta =
          e.key === "ArrowLeft" ? RIGHT_PANEL_KEYBOARD_STEP_PX : -RIGHT_PANEL_KEYBOARD_STEP_PX;
        const nextWidth = clampRightPanelWidthPx(baseWidth + delta, window.innerWidth);
        targetEl.style.setProperty("--right-panel-w", `${nextWidth}px`);
        setLocalCommittedWidthPx(nextWidth);
        if (onCommitPanelWidthRef.current) {
          onCommitPanelWidthRef.current(nextWidth);
        } else {
          saveRightPanelWidthPx(nextWidth);
        }
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        stopDesktopResizeSession();
        targetEl.style.removeProperty("--right-panel-w");
        setLocalCommittedWidthPx(null);
        if (onResetPanelWidthRef.current) {
          onResetPanelWidthRef.current();
        } else {
          clearRightPanelWidthPx();
        }
      }
    },
    [
      currentPanelWidthPx,
      effectiveDesktopResizable,
      inert,
      panelWidthTargetRef,
      stopDesktopResizeSession,
    ],
  );
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const userEditBoxRef = useRef<HTMLDivElement | null>(null);
  const userEditorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const answerEditorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const headerEditorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const followUpInputRef = useRef<HTMLTextAreaElement | null>(null);
  const followUpDraftByNodeIdRef = useRef<Map<string, string>>(new Map());
  const followUpTextRef = useRef("");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emptyHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clickEditTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prosePointerDownRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const pointsDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointsDirtyRef = useRef(false);
  const pointsDraftRef = useRef<string[]>([]);
  const pointsNodeIdRef = useRef<string | null>(null);
  const pointsInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const mountedRef = useRef(true);
  const flushingForAskAiRef = useRef(false);
  const pinnedToBottomRef = useRef(false);
  const prevNodeIdRef = useRef<string | null>(null);
  const prevIsStreamingRef = useRef(false);

  const nodeId = node?.id ?? null;
  const nodeKind = node?.kind ?? null;
  const isNoteLike = node !== null && isNoteLikeKind(node.kind);
  const nodeHasAi = node !== null && hasAiAnswer(node);
  const aiStatus = isNoteLike ? node.aiMeta?.status : undefined;
  const isStreaming = nodeHasAi && (aiStatus === "streaming" || aiStatus === "queued");
  const isError = nodeHasAi && aiStatus === "error";
  const hasCacheHit = isNoteLike && (node.aiMeta?.usage?.cacheReadInputTokens ?? 0) > 0;
  const isEditedAnswer = isNoteLike && Boolean(node.aiMeta?.editedByUser);
  const effectiveTab: RightPanelTab = !isNoteLike && activeTab === "points" ? "detail" : activeTab;
  const nodeContent = node?.content ?? "";
  const shortcutLabel = useMemo(() => getAskAiShortcutLabel(), []);

  const flashEmptyHint = useCallback(() => {
    setEmptyHintVisible(true);
    if (emptyHintTimerRef.current !== null) {
      clearTimeout(emptyHintTimerRef.current);
    }
    emptyHintTimerRef.current = setTimeout(() => {
      emptyHintTimerRef.current = null;
      if (mountedRef.current) {
        setEmptyHintVisible(false);
      }
    }, 1500);
  }, []);

  const cancelPendingClickEdit = useCallback(() => {
    if (clickEditTimerRef.current !== null) {
      clearTimeout(clickEditTimerRef.current);
      clickEditTimerRef.current = null;
    }
  }, []);

  const flushPointsDraft = useCallback(() => {
    if (pointsDebounceTimerRef.current !== null) {
      clearTimeout(pointsDebounceTimerRef.current);
      pointsDebounceTimerRef.current = null;
    }
    if (pointsDirtyRef.current && pointsNodeIdRef.current) {
      const targetId = pointsNodeIdRef.current;
      pointsDirtyRef.current = false;
      const cleaned = pointsDraftRef.current
        .map((p) => p.trim())
        .filter((p) => p.length > 0)
        .slice(0, MAX_KEY_POINTS);
      onUpdateKeyPoints(targetId, cleaned);
    }
  }, [onUpdateKeyPoints]);

  const flushAllDrafts = useCallback(() => {
    cancelPendingClickEdit();
    userEditorHandleRef.current?.flush();
    answerEditorHandleRef.current?.flush();
    headerEditorHandleRef.current?.flush();
    flushPointsDraft();
  }, [cancelPendingClickEdit, flushPointsDraft]);

  useEffect(() => {
    if (!panelHandleRef) return;
    panelHandleRef.current = { flush: flushAllDrafts };
    return () => {
      panelHandleRef.current = null;
    };
  }, [flushAllDrafts, panelHandleRef]);

  // Synchronously flush drafts on window blur
  useEffect(() => {
    if (!nodeId) return;
    const handleWindowBlur = () => {
      flushAllDrafts();
    };
    window.addEventListener("blur", handleWindowBlur);
    return () => window.removeEventListener("blur", handleWindowBlur);
  }, [flushAllDrafts, nodeId]);

  const flushPointsDraftRef = useRef(flushPointsDraft);
  flushPointsDraftRef.current = flushPointsDraft;
  const onEditableFocusChangeRef = useRef(onEditableFocusChange);
  onEditableFocusChangeRef.current = onEditableFocusChange;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelPendingClickEdit();
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (emptyHintTimerRef.current !== null) {
        clearTimeout(emptyHintTimerRef.current);
        emptyHintTimerRef.current = null;
      }
      flushPointsDraftRef.current();
      onEditableFocusChangeRef.current?.(false);
    };
  }, [cancelPendingClickEdit]);

  // Clear cached follow-up drafts on logout / reset demo dataset
  useEffect(() => {
    if (sessionResetSeq === 0) return;
    followUpDraftByNodeIdRef.current.clear();
    followUpTextRef.current = "";
    setFollowUpText("");
    if (followUpInputRef.current) {
      followUpInputRef.current.style.height = "auto";
    }
  }, [sessionResetSeq]);

  // P0-5 & P1-1: Reconcile editable focus whenever panel UI transitions unmount, close, switch mode,
  // or disable focused controls (browsers & JSDOM do not fire blur on unmount/disable).
  useEffect(() => {
    void effectiveTab;
    void detailEditing;
    void canvasEditingThisNode;
    void tableAiOpen;
    void tableStreaming;
    void nodeKind;
    void effectiveMode;
    void nodeId;
    if (!effectiveOpen || inert) {
      onEditableFocusChangeRef.current?.(false);
      return;
    }
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    const stillEditableInPanel = Boolean(
      activeEl instanceof HTMLElement &&
        panelRef.current?.contains(activeEl) &&
        isEditablePanelTarget(activeEl),
    );
    if (!stillEditableInPanel) {
      onEditableFocusChangeRef.current?.(false);
    }
  }, [
    effectiveOpen,
    effectiveMode,
    inert,
    nodeId,
    effectiveTab,
    detailEditing,
    canvasEditingThisNode,
    tableAiOpen,
    tableStreaming,
    nodeKind,
  ]);

  // Sync per-card state when switching nodes (flushing outgoing node's points draft first!)
  const nodeTimelineLane = node?.kind === "timeline_task" ? node.timeline.lane : "";
  const nodePromptForTable = node?.prompt ?? "";

  useEffect(() => {
    if (pointsNodeIdRef.current !== nodeId) {
      flushPointsDraftRef.current();
      pointsNodeIdRef.current = nodeId;
    }
    cancelPendingClickEdit();
    setMenuOpen(false);
    setThinkingExpanded(false);
    setContextExpanded(false);
    setCopied(false);
    setInitialCaretOffset(null);
    setTableAiOpen(false);
    setTimelineTaskDraft("");
    setTableBoundsNotice(null);
    setLocalTouchSelectionActive(false);

    const savedFollowUp = nodeId ? (followUpDraftByNodeIdRef.current.get(nodeId) ?? "") : "";
    followUpTextRef.current = savedFollowUp;
    setFollowUpText(savedFollowUp);
    if (followUpInputRef.current) {
      followUpInputRef.current.style.height = "auto";
    }
  }, [cancelPendingClickEdit, nodeId]);

  useLayoutEffect(() => {
    const el = followUpInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (followUpText.length > 0 && el.scrollHeight > 0) {
      el.style.height = `${Math.min(144, el.scrollHeight)}px`;
    }
  }, [followUpText]);

  // Keep pointsDraft synchronized with node.aiMeta.keyPoints when not holding dirty local edits
  useEffect(() => {
    if (!node || !isNoteLikeKind(node.kind)) {
      pointsDraftRef.current = [];
      setPointsDraft([]);
      return;
    }
    if (pointsDirtyRef.current && pointsNodeIdRef.current === node.id) {
      return;
    }
    const incoming = (node.aiMeta?.keyPoints ?? []).slice(0, MAX_KEY_POINTS);
    pointsDraftRef.current = incoming;
    setPointsDraft(incoming);
  }, [node]);

  useEffect(() => {
    void nodeId;
    setTableAiPrompt(nodeKind === "table" ? nodePromptForTable : "");
  }, [nodeId, nodeKind, nodePromptForTable]);

  useEffect(() => {
    void nodeId;
    void nodeKind;
    setLaneDraft(nodeTimelineLane);
  }, [nodeId, nodeKind, nodeTimelineLane]);

  // Streaming auto-scroll positioning (preserved from v0.3.2 ReadingPanel)
  useLayoutEffect(() => {
    const bodyEl = bodyRef.current;
    const nodeChanged = prevNodeIdRef.current !== nodeId;
    const enteredStreaming = !prevIsStreamingRef.current && isStreaming;
    prevNodeIdRef.current = nodeId;
    prevIsStreamingRef.current = isStreaming;

    if (nodeChanged) {
      if (isStreaming) {
        pinnedToBottomRef.current = true;
        if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
      } else {
        pinnedToBottomRef.current = false;
        if (bodyEl) bodyEl.scrollTop = 0;
      }
      return;
    }

    if (enteredStreaming) {
      pinnedToBottomRef.current = true;
      if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
    }
  }, [nodeId, isStreaming]);

  useLayoutEffect(() => {
    if (!isStreaming || !pinnedToBottomRef.current || nodeContent.length < 0) {
      return;
    }
    const bodyEl = bodyRef.current;
    if (bodyEl) {
      bodyEl.scrollTop = bodyEl.scrollHeight;
    }
  }, [isStreaming, nodeContent]);

  // Complete wheel / pinch / gesture isolation from spatial canvas (BOTH Chat and Card modes!)
  useEffect(() => {
    void effectiveMode;
    void nodeId;
    const el = panelRef.current;
    if (!el || !effectiveOpen) {
      return;
    }
    const handleWheel = (ev: WheelEvent) => {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
      }
      ev.stopPropagation();
    };
    const handleGesture = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    el.addEventListener("gesturestart", handleGesture);
    el.addEventListener("gesturechange", handleGesture);
    return () => {
      el.removeEventListener("wheel", handleWheel);
      el.removeEventListener("gesturestart", handleGesture);
      el.removeEventListener("gesturechange", handleGesture);
    };
  }, [effectiveMode, effectiveOpen, nodeId]);

  // Close header overflow menu on outside pointerdown (desktop popover) or Escape (desktop & mobile)
  useEffect(() => {
    if (!menuOpen || inert) return;
    const handleOutside = (ev: globalThis.PointerEvent) => {
      if (isMobile) return;
      if (menuWrapRef.current && !menuWrapRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (isImeComposingEvent(ev)) return;
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleOutside, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutside, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [inert, isMobile, menuOpen]);

  // Close overflow menu / portaled mobile action sheet whenever panel becomes inert (e.g. blocking AuthGateModal)
  useEffect(() => {
    if (inert) {
      setMenuOpen(false);
      setChatHistorySubmenuOpen(false);
    }
  }, [inert]);

  // Reset submenu when menu closes or mode switches
  useEffect(() => {
    if (!menuOpen) {
      setChatHistorySubmenuOpen(false);
    }
  }, [menuOpen]);

  useEffect(() => {
    if (effectiveMode) {
      setMenuOpen(false);
      setChatHistorySubmenuOpen(false);
    }
  }, [effectiveMode]);

  // Report mobile ··· action sheet open state to parent (for Android back-nav Tier 1 LIFO)
  useEffect(() => {
    onMobileMenuOpenChange?.(isMobile && menuOpen && !inert && effectiveOpen);
    return () => {
      onMobileMenuOpenChange?.(false);
    };
  }, [effectiveOpen, inert, isMobile, menuOpen, onMobileMenuOpenChange]);

  // Programmatic close trigger for mobile ··· action sheet (Android back button)
  useEffect(() => {
    if (mobileMenuCloseSignal !== lastMobileMenuCloseSignalRef.current) {
      lastMobileMenuCloseSignalRef.current = mobileMenuCloseSignal;
      if (menuOpen) {
        setMenuOpen(false);
      }
    }
  }, [menuOpen, mobileMenuCloseSignal]);

  // Track mobile soft-keyboard state (`data-kb-open="true"`):
  // - In "card" mode: preserve v0.5 auto-promotion half -> full.
  // - In "chat" mode: keep half snap in compact chat mode (<= 45% vvh) so live canvas stays visible above keyboard!
  useEffect(() => {
    if (!isMobile || !effectiveOpen || typeof document === "undefined") {
      return;
    }
    const root = document.documentElement;
    let prevKbOpen = root.dataset.kbOpen === "true";
    setKbOpen(prevKbOpen);
    if (!isChatMode && prevKbOpen && effectiveSheetSnapRef.current === "half") {
      setSheetSnapRef.current("full");
    }
    if (typeof MutationObserver === "undefined") {
      return;
    }
    const observer = new MutationObserver(() => {
      const nextKbOpen = root.dataset.kbOpen === "true";
      setKbOpen(nextKbOpen);
      if (!isChatMode && nextKbOpen && !prevKbOpen && effectiveSheetSnapRef.current === "half") {
        setSheetSnapRef.current("full");
      }
      prevKbOpen = nextKbOpen;
    });
    observer.observe(root, { attributes: true, attributeFilter: ["data-kb-open"] });
    return () => {
      observer.disconnect();
    };
  }, [effectiveOpen, isChatMode, isMobile]);

  // Reset mobile touch selection bar when entering edit or switching tabs
  useEffect(() => {
    if (detailEditing !== "none" || effectiveTab !== "detail" || !nodeId) {
      setLocalTouchSelectionActive(false);
    }
  }, [detailEditing, effectiveTab, nodeId]);

  // 150ms debounced selectionchange listener inside detail prose on mobile (anti-Android toolbar overlap)
  useEffect(() => {
    if (!isMobile || !nodeId || effectiveTab !== "detail" || detailEditing !== "none") {
      return;
    }
    if (typeof document === "undefined") {
      return;
    }
    const checkSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed || sel.toString().trim().length === 0) {
        setLocalTouchSelectionActive(false);
        return;
      }
      const range = sel.getRangeAt(0);
      const containerEl =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as HTMLElement)
          : range.commonAncestorContainer.parentElement;
      const cardBodyEl = containerEl?.closest<HTMLElement>("[data-card-body-id]");
      const inPanelProse = Boolean(
        cardBodyEl &&
          bodyRef.current?.contains(cardBodyEl) &&
          cardBodyEl.dataset.cardBodyId === nodeId,
      );
      setLocalTouchSelectionActive(inPanelProse);
    };
    const onSelectionChange = () => {
      if (selectionDebounceTimerRef.current !== null) {
        clearTimeout(selectionDebounceTimerRef.current);
      }
      selectionDebounceTimerRef.current = setTimeout(() => {
        selectionDebounceTimerRef.current = null;
        if (mountedRef.current) {
          checkSelection();
        }
      }, 150);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      if (selectionDebounceTimerRef.current !== null) {
        clearTimeout(selectionDebounceTimerRef.current);
        selectionDebounceTimerRef.current = null;
      }
    };
  }, [detailEditing, effectiveTab, isMobile, nodeId]);

  const handleBodyScroll = useCallback(() => {
    const bodyEl = bodyRef.current;
    if (!bodyEl) return;
    const distFromBottom = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight;
    pinnedToBottomRef.current = distFromBottom <= 24;
    setLocalTouchSelectionActive(false);
    onClearSelection?.();
  }, [onClearSelection]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!node) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(serializeNodeForCopy(node));
        if (!mountedRef.current) return;
        setCopied(true);
        if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          if (mountedRef.current) setCopied(false);
        }, 1200);
      } catch {
        // Ignore clipboard errors
      }
    }
    setMenuOpen(false);
  }, [node]);

  const handleTabSwitch = useCallback(
    (nextTab: RightPanelTab) => {
      if (nextTab === effectiveTab) return;
      flushAllDrafts();
      setLocalTouchSelectionActive(false);
      onClearSelection?.();
      onSelectTab(nextTab);
    },
    [effectiveTab, flushAllDrafts, onClearSelection, onSelectTab],
  );

  const handleClosePanel = useCallback(() => {
    flushAllDrafts();
    onClose();
  }, [flushAllDrafts, onClose]);
  const handleClosePanelRef = useRef(handleClosePanel);
  handleClosePanelRef.current = handleClosePanel;

  const readMobileViewportHeight = useCallback((): number => {
    if (typeof window === "undefined") return 800;
    const vvH = window.visualViewport?.height;
    if (typeof vvH === "number" && Number.isFinite(vvH) && vvH > 0) {
      return vvH;
    }
    return window.innerHeight > 0 ? window.innerHeight : 800;
  }, []);

  const readMobileSafeAreaTop = useCallback((): number => {
    if (typeof window === "undefined" || typeof document === "undefined") return 0;
    const raw = window.getComputedStyle(document.documentElement).getPropertyValue("--sat");
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, []);

  // 60fps zero-per-frame-setState bottom-sheet drag listener (grabber/header + body scrollTop <= 0 pull-down in BOTH Chat & Card modes)
  const hasActiveCardNode = node !== null;
  useEffect(() => {
    void effectiveMode;
    void hasActiveCardNode;
    if (!isMobile || !effectiveOpen || typeof window === "undefined") {
      return;
    }
    const getActiveScrollBody = (): HTMLElement | null =>
      panelRef.current?.querySelector<HTMLElement>(
        ".brainstorm-chat__messages, .brainstorm-chat__stream, .unified-panel__body, [data-panel-scroll-body='true']",
      ) ?? bodyRef.current;

    const onPointerMove = (e: globalThis.PointerEvent) => {
      const drag = sheetDragRef.current;
      const panelEl = panelRef.current;
      if (!drag || !panelEl || drag.pointerId !== e.pointerId) {
        return;
      }
      const dy = e.clientY - drag.startY;
      const dx = e.clientX - drag.startX;

      if (!drag.dragging) {
        if (drag.source === "body") {
          const scrollBody = getActiveScrollBody();
          if (
            dy < -4 ||
            (scrollBody && scrollBody.scrollTop > 0) ||
            Math.abs(dx) > Math.abs(dy) + 6
          ) {
            sheetDragRef.current = null;
            return;
          }
          if (dy <= 8 || Math.abs(dy) <= Math.abs(dx)) {
            return;
          }
        } else if (Math.abs(dy) <= 4) {
          return;
        }
        drag.dragging = true;
        panelEl.classList.add("is-sheet-dragging");
        if (
          dy > 0 &&
          typeof document !== "undefined" &&
          document.documentElement.dataset.kbOpen === "true" &&
          document.activeElement instanceof HTMLElement
        ) {
          document.activeElement.blur();
        }
      }

      if (e.cancelable) {
        e.preventDefault();
      }
      const now = e.timeStamp > 0 ? e.timeStamp : performance.now();
      drag.samples.push({ y: e.clientY, t: now });
      if (drag.samples.length > 8) {
        drag.samples.shift();
      }
      const vh = readMobileViewportHeight();
      const sat = readMobileSafeAreaTop();
      const nextHeight = clampSheetDragHeightPx(drag.startHeight - dy, vh, sat);
      panelEl.style.height = `${nextHeight}px`;
    };

    const finishDrag = (e: globalThis.PointerEvent, cancelled: boolean) => {
      const drag = sheetDragRef.current;
      const panelEl = panelRef.current;
      if (!drag || drag.pointerId !== e.pointerId) {
        return;
      }
      sheetDragRef.current = null;
      if (panelEl) {
        panelEl.classList.remove("is-sheet-dragging");
        panelEl.style.height = "";
      }
      if (!drag.dragging || cancelled) {
        return;
      }
      const now = e.timeStamp > 0 ? e.timeStamp : performance.now();
      drag.samples.push({ y: e.clientY, t: now });
      const vh = readMobileViewportHeight();
      const sat = readMobileSafeAreaTop();
      const dy = e.clientY - drag.startY;
      const currentHeightPx = clampSheetDragHeightPx(drag.startHeight - dy, vh, sat);
      const velocityYPxPerSec = computeSheetVelocityPxPerSec(drag.samples, now);
      let outcome = resolveSheetRelease({
        startSnap: drag.startSnap,
        currentHeightPx,
        viewportHeight: vh,
        velocityYPxPerSec,
        safeAreaTopPx: sat,
      });
      // P0-1: Compact mobile chat mode starts <= 45% vvh; ONLY allow "close" when the user deliberately pulls downward!
      if (drag.startedCompactChat && outcome === "close") {
        const deliberateDownPull =
          dy > 32 || velocityYPxPerSec > MOBILE_SHEET_METRICS.flingVelocityPxPerSec;
        if (!deliberateDownPull) {
          outcome = "half";
        }
      }
      if (outcome === "close") {
        handleClosePanelRef.current();
      } else {
        setSheetSnapRef.current(outcome);
      }
    };

    const onPointerUp = (e: globalThis.PointerEvent) => finishDrag(e, false);
    const onPointerCancel = (e: globalThis.PointerEvent) => finishDrag(e, true);
    const onWindowBlur = () => {
      const drag = sheetDragRef.current;
      if (!drag) return;
      sheetDragRef.current = null;
      if (panelRef.current) {
        panelRef.current.classList.remove("is-sheet-dragging");
        panelRef.current.style.height = "";
      }
    };
    const panelEl = panelRef.current;
    const onPanelTouchMove = (e: TouchEvent) => {
      const drag = sheetDragRef.current;
      const scrollBody = getActiveScrollBody();
      if (drag?.source !== "body" || !scrollBody || scrollBody.scrollTop > 0) {
        return;
      }
      const touch = e.touches[0];
      if (!touch) return;
      const dy = touch.clientY - drag.startY;
      const dx = touch.clientX - drag.startX;
      if (dy > 0 && Math.abs(dy) > Math.abs(dx) && e.cancelable) {
        e.preventDefault();
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("blur", onWindowBlur);
    panelEl?.addEventListener("touchmove", onPanelTouchMove, { passive: false });
    return () => {
      sheetDragRef.current = null;
      if (panelRef.current) {
        panelRef.current.classList.remove("is-sheet-dragging");
        panelRef.current.style.height = "";
      }
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("blur", onWindowBlur);
      panelEl?.removeEventListener("touchmove", onPanelTouchMove);
    };
  }, [
    effectiveMode,
    effectiveOpen,
    hasActiveCardNode,
    isMobile,
    readMobileSafeAreaTop,
    readMobileViewportHeight,
  ]);

  const startSheetDrag = useCallback(
    (e: ReactPointerEvent<HTMLElement>, source: "handle" | "body") => {
      if (!isMobile || e.button > 0) return;
      const targetEl = e.target as HTMLElement | null;
      if (
        source === "handle" &&
        targetEl?.closest(
          "button, a, input, select, textarea, [role='menu'], [data-mobile-action-sheet]",
        )
      ) {
        return;
      }
      if (source === "body") {
        if (detailEditing !== "none") return;
        if (
          targetEl?.closest(
            "input, textarea, select, button, a, .cm-content, .cm-editor, [contenteditable='true'], table, pre, .unified-panel__table-wrap",
          )
        ) {
          return;
        }
        const scrollEl =
          panelRef.current?.querySelector<HTMLElement>(
            ".brainstorm-chat__messages, .brainstorm-chat__stream, .unified-panel__body, [data-panel-scroll-body='true']",
          ) ?? (e.currentTarget as HTMLElement | null);
        if ((scrollEl?.scrollTop ?? 0) > 0) {
          return;
        }
      }
      const panelEl = panelRef.current;
      const vh = readMobileViewportHeight();
      const sat = readMobileSafeAreaTop();
      const measuredHeight = panelEl?.getBoundingClientRect().height ?? 0;
      const startHeight =
        measuredHeight > 0
          ? measuredHeight
          : computeSheetSnapHeightPx(effectiveSheetSnapRef.current, vh, sat);
      const now = e.timeStamp > 0 ? e.timeStamp : performance.now();
      sheetDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startHeight,
        startSnap: effectiveSheetSnapRef.current,
        startedCompactChat: compactChatMobileRef.current,
        source,
        dragging: false,
        samples: [{ y: e.clientY, t: now }],
      };
    },
    [detailEditing, isMobile, readMobileSafeAreaTop, readMobileViewportHeight],
  );

  // --- Detail Tab: User Content & AI Answer edit handlers ---
  const composedUserDoc = useMemo(() => {
    if (!node || !isNoteLikeKind(node.kind)) return "";
    if (nodeHasAi) {
      const promptText = node.prompt?.trim() ?? "";
      return promptText.length > 0 ? promptText : node.title;
    }
    return composeMarkdownDoc(node.title, node.content);
  }, [node, nodeHasAi]);

  const userBodyOffset = useMemo(() => {
    if (!node || !isNoteLikeKind(node.kind) || nodeHasAi) return 0;
    const normalizedBody = node.content.replace(/\r\n?/g, "\n");
    if (normalizedBody.length === 0) {
      return composedUserDoc.length;
    }
    if (composedUserDoc === normalizedBody) {
      return 0;
    }
    return Math.max(0, composedUserDoc.length - normalizedBody.length);
  }, [composedUserDoc, node, nodeHasAi]);

  const userAnchorSpans = useMemo<readonly Cm6AnchorSpan[] | undefined>(() => {
    if (!node || !isNoteLikeKind(node.kind) || nodeHasAi || anchors.length === 0) {
      return undefined;
    }
    const spans: Cm6AnchorSpan[] = [];
    for (const anchor of anchors) {
      if (
        anchor.startOffset !== undefined &&
        anchor.endOffset !== undefined &&
        anchor.endOffset > anchor.startOffset
      ) {
        spans.push({
          targetNodeId: anchor.targetNodeId,
          from: anchor.startOffset + userBodyOffset,
          to: anchor.endOffset + userBodyOffset,
        });
      }
    }
    return spans;
  }, [anchors, node, nodeHasAi, userBodyOffset]);

  const answerAnchorSpans = useMemo<readonly Cm6AnchorSpan[]>(() => {
    if (!node || !nodeHasAi || anchors.length === 0) return [];
    const spans: Cm6AnchorSpan[] = [];
    for (const anchor of anchors) {
      if (
        anchor.startOffset !== undefined &&
        anchor.endOffset !== undefined &&
        anchor.endOffset > anchor.startOffset
      ) {
        spans.push({
          targetNodeId: anchor.targetNodeId,
          from: anchor.startOffset,
          to: anchor.endOffset,
        });
      }
    }
    return spans;
  }, [anchors, node, nodeHasAi]);

  const handleUserDocChange = useCallback(
    (nextDoc: string, mappedAnchors?: readonly Cm6AnchorSpan[]) => {
      if (!node || !isNoteLikeKind(node.kind) || nextDoc === composedUserDoc) return;
      const persistOpts = flushingForAskAiRef.current ? { skipOutbox: true } : undefined;
      if (nodeHasAi) {
        onUpdateUserPrompt(node.id, nextDoc, persistOpts);
      } else {
        const parsed = parseMarkdownDoc(nextDoc);
        let bodyAnchors: Cm6AnchorSpan[] | undefined;
        if (mappedAnchors !== undefined) {
          const normalized = nextDoc.replace(/\r\n?/g, "\n");
          const nextBodyOffset =
            parsed.body.length === 0 ? normalized.length : normalized.length - parsed.body.length;
          bodyAnchors = [];
          for (const span of mappedAnchors) {
            const from = Math.max(0, span.from - nextBodyOffset);
            const to = Math.max(0, Math.min(parsed.body.length, span.to - nextBodyOffset));
            if (to > from) {
              bodyAnchors.push({ targetNodeId: span.targetNodeId, from, to });
            }
          }
        }
        onUpdateNote(
          node.id,
          { title: parsed.title, content: parsed.body },
          bodyAnchors,
          persistOpts,
        );
      }
    },
    [composedUserDoc, node, nodeHasAi, onUpdateNote, onUpdateUserPrompt],
  );

  const handleAnswerDocChange = useCallback(
    (nextDoc: string, mappedAnchors?: readonly Cm6AnchorSpan[]) => {
      if (!node || !isNoteLikeKind(node.kind) || nextDoc === node.content) return;
      onUpdateAiAnswer(node.id, nextDoc, mappedAnchors);
    },
    [node, onUpdateAiAnswer],
  );

  const handleEnterDetailEdit = useCallback(
    (target: "user" | "answer", caretOffset: number | null) => {
      if (!node) return;
      if (target === "answer" && isStreaming) return;
      if (isMobile && effectiveSheetSnapRef.current === "half") {
        setSheetSnap("full");
      }
      setInitialCaretOffset(caretOffset);
      if (canvasEditingThisNode) {
        onSwitchFromCanvasToPanelEdit(node.id, target);
      } else {
        onChangeDetailEditing(target);
      }
    },
    [
      canvasEditingThisNode,
      isMobile,
      isStreaming,
      node,
      onChangeDetailEditing,
      onSwitchFromCanvasToPanelEdit,
      setSheetSnap,
    ],
  );

  const handleProseClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>, target: "user" | "answer") => {
      if (!node) return;
      if (target === "answer" && isStreaming) return;
      const targetEl = event.target as HTMLElement | null;
      if (
        targetEl?.closest(
          "a, button, .card__anchor, .md__code-copy, .md__code-head, [data-non-selectable]",
        )
      ) {
        return;
      }
      if (event.detail >= 2) {
        cancelPendingClickEdit();
        return;
      }
      if (prosePointerDownRef.current) {
        const dist = Math.hypot(
          event.clientX - prosePointerDownRef.current.x,
          event.clientY - prosePointerDownRef.current.y,
        );
        prosePointerDownRef.current = null;
        const tapSlopPx = isMobile ? 8 : 4;
        if (dist > tapSlopPx) {
          cancelPendingClickEdit();
          return;
        }
      }
      if (hasNonEmptySelection()) {
        cancelPendingClickEdit();
        return;
      }
      const clickHit = resolveClickSourceOffset(event, event.currentTarget);
      let caretOffset = clickHit?.offset ?? null;
      if (caretOffset !== null && target === "user" && !nodeHasAi && clickHit?.inBody) {
        caretOffset += userBodyOffset;
      }
      // Synthetic fireEvent.click (detail === 0) or mobile touch tap enters edit immediately;
      // desktop pointer click (detail === 1) uses a brief 180ms window so double-clicking a word
      // cleanly opens SelectionFloatingBar instead.
      if (event.detail === 0 || isMobile) {
        cancelPendingClickEdit();
        handleEnterDetailEdit(target, caretOffset);
        return;
      }
      cancelPendingClickEdit();
      clickEditTimerRef.current = setTimeout(() => {
        clickEditTimerRef.current = null;
        if (!mountedRef.current || hasNonEmptySelection()) {
          return;
        }
        handleEnterDetailEdit(target, caretOffset);
      }, 180);
    },
    [
      cancelPendingClickEdit,
      handleEnterDetailEdit,
      isMobile,
      isStreaming,
      node,
      nodeHasAi,
      userBodyOffset,
    ],
  );

  const handlePanelAskAi = useCallback(
    (docOverride?: string) => {
      if (!node) return;
      const currentDoc =
        docOverride !== undefined
          ? docOverride
          : detailEditing === "user"
            ? (userEditorHandleRef.current?.getValue() ?? composedUserDoc)
            : composedUserDoc;
      if (currentDoc.trim().length === 0) {
        flashEmptyHint();
        return;
      }
      flushingForAskAiRef.current = true;
      try {
        userEditorHandleRef.current?.flush();
      } finally {
        flushingForAskAiRef.current = false;
      }
      onAskAi(node.id, currentDoc);
    },
    [composedUserDoc, detailEditing, flashEmptyHint, node, onAskAi],
  );

  // --- Follow-up Composer (Bottom 64px on Detail Tab) ---
  const handleFollowUpChange = useCallback(
    (nextVal: string) => {
      followUpTextRef.current = nextVal;
      setFollowUpText(nextVal);
      if (nodeId) {
        if (nextVal.length > 0) {
          followUpDraftByNodeIdRef.current.set(nodeId, nextVal);
        } else {
          followUpDraftByNodeIdRef.current.delete(nodeId);
        }
      }
      const el = followUpInputRef.current;
      if (el) {
        el.style.height = "auto";
        if (el.scrollHeight > 0) {
          el.style.height = `${Math.min(144, el.scrollHeight)}px`;
        }
      }
    },
    [nodeId],
  );

  const handleSubmitFollowUp = useCallback(() => {
    if (!node) return;
    const trimmed = followUpTextRef.current.trim();
    if (!brainstormSessionActive && (isStreaming || trimmed.length === 0)) {
      return;
    }
    followUpTextRef.current = "";
    followUpDraftByNodeIdRef.current.delete(node.id);
    setFollowUpText("");
    if (followUpInputRef.current) {
      followUpInputRef.current.style.height = "auto";
    }
    onSubmitFollowUp(node.id, trimmed);
  }, [brainstormSessionActive, isStreaming, node, onSubmitFollowUp]);

  // --- Points Tab (150ms debounced sync back to canvas card face) ---
  const schedulePointsCommit = useCallback(
    (nextRows: string[], immediate = false) => {
      if (!node) return;
      pointsNodeIdRef.current = node.id;
      pointsDraftRef.current = nextRows;
      pointsDirtyRef.current = true;
      setPointsDraft(nextRows);
      if (pointsDebounceTimerRef.current !== null) {
        clearTimeout(pointsDebounceTimerRef.current);
        pointsDebounceTimerRef.current = null;
      }
      if (immediate) {
        pointsDirtyRef.current = false;
        const cleaned = nextRows
          .map((p) => p.trim())
          .filter((p) => p.length > 0)
          .slice(0, MAX_KEY_POINTS);
        onUpdateKeyPoints(node.id, cleaned);
        return;
      }
      const targetId = node.id;
      pointsDebounceTimerRef.current = setTimeout(() => {
        pointsDebounceTimerRef.current = null;
        if (!mountedRef.current || pointsNodeIdRef.current !== targetId) return;
        pointsDirtyRef.current = false;
        const cleaned = pointsDraftRef.current
          .map((p) => p.trim())
          .filter((p) => p.length > 0)
          .slice(0, MAX_KEY_POINTS);
        onUpdateKeyPoints(targetId, cleaned);
      }, POINTS_DEBOUNCE_MS);
    },
    [node, onUpdateKeyPoints],
  );

  const focusPointRow = useCallback((idx: number) => {
    queueMicrotask(() => {
      const el = pointsInputRefs.current[idx];
      if (el) {
        el.focus();
        const len = el.value.length;
        try {
          el.setSelectionRange(len, len);
        } catch {
          // Ignore
        }
      }
    });
  }, []);

  const handleInsertPointRow = useCallback(
    (afterIdx: number) => {
      if (pointsDraftRef.current.length >= MAX_KEY_POINTS) return;
      const insertAt = Math.max(0, Math.min(pointsDraftRef.current.length, afterIdx + 1));
      const next = [
        ...pointsDraftRef.current.slice(0, insertAt),
        "",
        ...pointsDraftRef.current.slice(insertAt),
      ];
      pointsDraftRef.current = next;
      setPointsDraft(next);
      focusPointRow(insertAt);
    },
    [focusPointRow],
  );

  const handleRemovePointRow = useCallback(
    (idx: number) => {
      const next = pointsDraftRef.current.filter((_, i) => i !== idx);
      schedulePointsCommit(next);
      if (next.length > 0 && !isMobile) {
        focusPointRow(Math.max(0, idx - 1));
      }
    },
    [focusPointRow, isMobile, schedulePointsCommit],
  );

  const handleMovePointRow = useCallback(
    (fromIdx: number, toIdx: number) => {
      const list = [...pointsDraftRef.current];
      if (fromIdx < 0 || fromIdx >= list.length || toIdx < 0 || toIdx >= list.length) {
        return;
      }
      if (fromIdx === toIdx) return;
      const [moved] = list.splice(fromIdx, 1);
      if (moved === undefined) return;
      list.splice(toIdx, 0, moved);
      schedulePointsCommit(list);
      if (!isMobile) {
        focusPointRow(toIdx);
      }
    },
    [focusPointRow, isMobile, schedulePointsCommit],
  );

  // --- Table & Timeline Detail/Settings helpers ---
  const composedTableHeaderDoc = useMemo(() => {
    if (node?.kind !== "table") return "";
    return composeMarkdownDoc(node.title, node.table.caption ?? "");
  }, [node]);

  const handleTableHeaderDocChange = useCallback(
    (nextDoc: string) => {
      if (node?.kind !== "table" || tableStreaming || nextDoc === composedTableHeaderDoc) {
        return;
      }
      const parsed = parseMarkdownDoc(nextDoc);
      const nextCaption = clampUtf16Safe(parsed.body.trim(), TABLE_BOUNDS.maxCaptionChars);
      const prevCaption = (node.table.caption ?? "").trim();
      const patch: { title?: string; table?: TableData } = {};
      if (parsed.title !== node.title) {
        patch.title = parsed.title;
      }
      if (nextCaption !== prevCaption) {
        const { caption: _prev, ...rest } = node.table;
        const candidate: TableData =
          nextCaption.length > 0 ? { ...rest, caption: nextCaption } : rest;
        if (isTableData(candidate) && isValidTableJson(JSON.stringify(candidate))) {
          setTableBoundsNotice(null);
          patch.table = candidate;
        } else {
          setTableBoundsNotice("已达表格容量上限（最多 20 列 × 200 行，256 KiB）");
        }
      }
      if (patch.title !== undefined || patch.table !== undefined) {
        onUpdateTable(node.id, patch);
      }
    },
    [composedTableHeaderDoc, node, onUpdateTable, tableStreaming],
  );

  const commitTableCandidate = useCallback(
    (candidate: TableData) => {
      if (node?.kind !== "table" || tableStreaming) return;
      if (!isTableData(candidate) || !isValidTableJson(JSON.stringify(candidate))) {
        setTableBoundsNotice("已达表格容量上限（最多 20 列 × 200 行，256 KiB）");
        return;
      }
      setTableBoundsNotice(null);
      onUpdateTable(node.id, { table: candidate });
    },
    [node, onUpdateTable, tableStreaming],
  );

  const handleTableAddRow = useCallback(() => {
    if (node?.kind !== "table" || tableStreaming) return;
    if (node.table.rows.length >= TABLE_BOUNDS.maxRows) return;
    const insertIdx =
      activeTableCell !== null
        ? Math.min(node.table.rows.length, activeTableCell.rowIdx + 1)
        : node.table.rows.length;
    const cells: Record<string, string> = {};
    for (const col of node.table.columns) {
      cells[col.id] = "";
    }
    const newRow: TableRow = { id: generateStorageId("row"), cells };
    const nextRows = [
      ...node.table.rows.slice(0, insertIdx),
      newRow,
      ...node.table.rows.slice(insertIdx),
    ];
    commitTableCandidate({ ...node.table, rows: nextRows });
  }, [activeTableCell, commitTableCandidate, node, tableStreaming]);

  const handleTableDeleteRow = useCallback(() => {
    if (node?.kind !== "table" || tableStreaming) return;
    if (node.table.rows.length <= 1) return;
    const targetIdx =
      activeTableCell !== null && activeTableCell.rowIdx < node.table.rows.length
        ? activeTableCell.rowIdx
        : node.table.rows.length - 1;
    const targetRow = node.table.rows[targetIdx];
    if (!targetRow) return;
    commitTableCandidate({
      ...node.table,
      rows: node.table.rows.filter((r) => r.id !== targetRow.id),
    });
  }, [activeTableCell, commitTableCandidate, node, tableStreaming]);

  const handleTableAddCol = useCallback(() => {
    if (node?.kind !== "table" || tableStreaming) return;
    if (node.table.columns.length >= TABLE_BOUNDS.maxColumns) return;
    const insertIdx =
      activeTableCell !== null
        ? Math.min(node.table.columns.length, activeTableCell.colIdx + 1)
        : node.table.columns.length;
    const newColId = generateStorageId("col");
    const newCol: TableColumn = {
      id: newColId,
      label: `列 ${node.table.columns.length + 1}`,
    };
    const nextColumns = [
      ...node.table.columns.slice(0, insertIdx),
      newCol,
      ...node.table.columns.slice(insertIdx),
    ];
    const nextRows = node.table.rows.map((row) => ({
      ...row,
      cells: { ...row.cells, [newColId]: "" },
    }));
    commitTableCandidate({ ...node.table, columns: nextColumns, rows: nextRows });
  }, [activeTableCell, commitTableCandidate, node, tableStreaming]);

  const handleTableDeleteCol = useCallback(() => {
    if (node?.kind !== "table" || tableStreaming) return;
    if (node.table.columns.length <= 1) return;
    const targetIdx =
      activeTableCell !== null && activeTableCell.colIdx < node.table.columns.length
        ? activeTableCell.colIdx
        : node.table.columns.length - 1;
    const targetCol = node.table.columns[targetIdx];
    if (!targetCol) return;
    const nextColumns = node.table.columns.filter((c) => c.id !== targetCol.id);
    const nextRows = node.table.rows.map((row) => {
      const cleanedCells: Record<string, string> = {};
      for (const col of nextColumns) {
        cleanedCells[col.id] = readOwnCell(row.cells, col.id);
      }
      return { id: row.id, cells: cleanedCells };
    });
    commitTableCandidate({ ...node.table, columns: nextColumns, rows: nextRows });
  }, [activeTableCell, commitTableCandidate, node, tableStreaming]);

  const composedTimelineHeaderDoc = useMemo(() => {
    if (node?.kind !== "timeline_task") return "";
    return composeMarkdownDoc(node.title, node.timeline.description ?? "");
  }, [node]);

  const handleTimelineHeaderDocChange = useCallback(
    (nextDoc: string) => {
      if (node?.kind !== "timeline_task" || nextDoc === composedTimelineHeaderDoc) return;
      const parsed = parseMarkdownDoc(nextDoc);
      onUpdateTimelineHeader(node.id, { title: parsed.title, description: parsed.body });
    },
    [composedTimelineHeaderDoc, node, onUpdateTimelineHeader],
  );

  const handleSubmitTableAi = (e: FormEvent) => {
    e.preventDefault();
    if (node?.kind !== "table") return;
    const trimmed = tableAiPrompt.trim();
    if (!trimmed) return;
    onGenerateTableWithAi(node.id, trimmed);
  };

  const handleSubmitTimelineTask = (e: FormEvent) => {
    e.preventDefault();
    if (node?.kind !== "timeline_task") return;
    const trimmed = timelineTaskDraft.trim();
    if (!trimmed) return;
    onAddTimelineTask(node.id, {
      title: trimmed,
      startRatio: 0.2,
      endRatio: 0.65,
    });
    setTimelineTaskDraft("");
  };

  const handleModeSwitch = useCallback(
    (nextMode: RightPanelMode) => {
      if (nextMode === effectiveMode) return;
      flushAllDrafts();
      setMenuOpen(false);
      setLocalTouchSelectionActive(false);
      onClearSelection?.();
      onChangePanelMode?.(nextMode);
    },
    [effectiveMode, flushAllDrafts, onChangePanelMode, onClearSelection],
  );

  if (!effectiveOpen || (!isChatMode && !node && !onChangePanelMode)) {
    return null;
  }

  const reducedMotionActive =
    typeof document !== "undefined" &&
    (document.documentElement.classList.contains("reduced-motion") ||
      document.documentElement.dataset.motion === "reduced" ||
      document.documentElement.dataset.reducedMotion === "true" ||
      (typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches));
  const animateSheetSnap = shouldAnimateSheetSnap(reducedMotionActive);

  // ==================== CHAT MODE OR EMPTY CARD STATE (Single Right-Panel Container) ====================
  if (isChatMode || !node) {
    return (
      <aside
        ref={panelRef}
        className={`unified-panel ${isMobile ? "is-mobile-sheet" : ""} ${compactChatMobile ? "is-chat-compact" : ""}`.trim()}
        aria-label={isChatMode ? "Brainstorm 对话右侧栏" : "融合右侧栏"}
        data-unified-panel="true"
        data-panel-mode={effectiveMode}
        data-mobile-sheet={isMobile ? "true" : undefined}
        data-sheet-snap={isMobile ? effectiveSheetSnap : undefined}
        data-sheet-animate={isMobile ? (animateSheetSnap ? "true" : "false") : undefined}
        data-chat-compact={compactChatMobile ? "true" : undefined}
        data-ui-overlay="true"
        inert={inert}
        aria-hidden={inert || undefined}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onFocusCapture={(e) => {
          if (isEditablePanelTarget(e.target)) {
            onEditableFocusChange?.(true);
          }
        }}
        onBlurCapture={(e) => {
          const nextTarget = e.relatedTarget;
          const stillEditingInPanel = Boolean(
            nextTarget instanceof Node &&
              panelRef.current?.contains(nextTarget) &&
              isEditablePanelTarget(nextTarget),
          );
          if (!stillEditingInPanel) {
            onEditableFocusChange?.(false);
          }
        }}
      >
        {effectiveDesktopResizable ? (
          // biome-ignore lint/a11y/useSemanticElements: interactive resize splitter requires div container with role="separator"
          <div
            className="unified-panel__resize-handle"
            data-right-panel-resize="true"
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="调整右侧栏宽度（双击或按回车恢复默认）"
            aria-valuemin={RIGHT_PANEL_RESIZE_MIN_PX}
            aria-valuemax={maxResizeWidthPx}
            aria-valuenow={currentPanelWidthPx}
            onPointerDown={handleResizePointerDown}
            onClick={handleResizeClick}
            onDoubleClick={handleResizeDoubleClick}
            onKeyDown={handleResizeKeyDown}
          >
            <span className="unified-panel__resize-pill" aria-hidden="true" />
          </div>
        ) : null}

        {isMobile ? (
          <div
            className="unified-panel__grabber"
            data-sheet-grabber="true"
            aria-hidden="true"
            onPointerDown={(e) => startSheetDrag(e, "handle")}
          >
            <span className="unified-panel__grabber-pill" />
          </div>
        ) : null}

        <div
          className="unified-panel__head"
          onPointerDown={isMobile ? (e) => startSheetDrag(e, "handle") : undefined}
        >
          {onChangePanelMode ? (
            <fieldset
              className="unstyled-fieldset unified-panel__mode-seg"
              aria-label="面板视图切换"
              data-panel-mode-seg="true"
            >
              <button
                type="button"
                className={`unified-panel__mode-btn ${isChatMode ? "is-active" : ""}`.trim()}
                data-panel-mode-btn="chat"
                aria-pressed={isChatMode}
                onClick={() => handleModeSwitch("chat")}
              >
                对话
              </button>
              <button
                type="button"
                className={`unified-panel__mode-btn ${!isChatMode ? "is-active" : ""}`.trim()}
                data-panel-mode-btn="card"
                aria-pressed={!isChatMode}
                onClick={() => handleModeSwitch("card")}
              >
                卡片
              </button>
            </fieldset>
          ) : null}

          <div className="unified-panel__head-actions">
            {isChatMode && onNewChat ? (
              <button
                type="button"
                className="unified-panel__head-btn unified-panel__new-chat-btn"
                data-chat-new-btn="true"
                onClick={onNewChat}
              >
                新对话
              </button>
            ) : null}

            {isChatMode ? (
              <div ref={menuWrapRef} className="unified-panel__menu-wrap">
                <button
                  type="button"
                  className="unified-panel__head-btn"
                  aria-label="侧栏更多操作"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen && !inert}
                  onClick={() => {
                    if (inert) return;
                    setMenuOpen((prev) => !prev);
                  }}
                >
                  ···
                </button>

                {menuOpen && !isMobile && !inert ? (
                  <div
                    className="popover-menu unified-panel__menu"
                    role="menu"
                    aria-label="对话更多操作"
                  >
                    {onOrganizeLayout ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="popover-menu__item"
                        data-chat-organize-layout="true"
                        onClick={() => {
                          setMenuOpen(false);
                          onOrganizeLayout();
                        }}
                      >
                        <span>一键整理布局</span>
                      </button>
                    ) : null}
                    {chatHistoryThreads.length > 1 && onSelectChatThread ? (
                      <>
                        <hr className="popover-menu__sep" />
                        <button
                          type="button"
                          role="menuitem"
                          className="popover-menu__item"
                          onClick={() => setChatHistorySubmenuOpen((prev) => !prev)}
                        >
                          <span>历史对话 ({chatHistoryThreads.length})</span>
                          <span aria-hidden="true">{chatHistorySubmenuOpen ? "▴" : "▾"}</span>
                        </button>
                        {chatHistorySubmenuOpen
                          ? chatHistoryThreads.map((thread) => (
                              <button
                                key={thread.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={thread.active}
                                className={`popover-menu__item unified-panel__history-item ${thread.active ? "is-active" : ""}`.trim()}
                                onClick={() => {
                                  setMenuOpen(false);
                                  onSelectChatThread(thread.id);
                                }}
                              >
                                <span>{thread.label}</span>
                                <span className="unified-panel__history-count">{thread.count}</span>
                              </button>
                            ))
                          : null}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              className="unified-panel__head-btn unified-panel__close-btn"
              aria-label="关闭右侧栏"
              onClick={handleClosePanel}
            >
              ×
            </button>
          </div>
        </div>

        {isChatMode && chatPanelProps ? (
          <BrainstormChatPanel
            {...chatPanelProps}
            isMobile={isMobile}
            compactMobileMode={compactChatMobile}
            inert={inert}
            onEditableFocusChange={onEditableFocusChange}
            onBodyPointerDown={isMobile ? (e) => startSheetDrag(e, "body") : undefined}
          />
        ) : (
          <div className="unified-panel__empty-card" data-panel-empty-card="true">
            <p className="unified-panel__empty-card-title">未选中卡片</p>
            <p className="unified-panel__empty-card-desc">
              点击画布上的任意卡片查看详情，或回到对话继续头脑风暴。
            </p>
            {onChangePanelMode ? (
              <button
                type="button"
                className="unified-panel__empty-card-btn"
                data-back-to-chat-btn="true"
                onClick={() => handleModeSwitch("chat")}
              >
                ‹ 返回对话
              </button>
            ) : null}
          </div>
        )}

        {/* Mobile Bottom Action Sheet for Chat ··· Menu (portaled to document.body, inert-safe) */}
        {isMobile && isChatMode && menuOpen && !inert
          ? (() => {
              const actionSheet = (
                <div
                  className="mobile-action-sheet-layer"
                  data-mobile-action-sheet="chat-menu"
                  data-ui-overlay="true"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="mobile-action-sheet__scrim"
                    aria-label="关闭菜单"
                    tabIndex={-1}
                    onClick={() => setMenuOpen(false)}
                  />
                  <div className="mobile-action-sheet" role="menu" aria-label="对话更多操作">
                    {onOrganizeLayout ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="mobile-action-sheet__item"
                        data-chat-organize-layout="true"
                        onClick={() => {
                          setMenuOpen(false);
                          onOrganizeLayout();
                        }}
                      >
                        一键整理布局
                      </button>
                    ) : null}
                    {chatHistoryThreads.length > 1 && onSelectChatThread
                      ? chatHistoryThreads.map((thread) => (
                          <button
                            key={thread.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={thread.active}
                            className="mobile-action-sheet__item"
                            onClick={() => {
                              setMenuOpen(false);
                              onSelectChatThread(thread.id);
                            }}
                          >
                            <span>
                              {thread.label}（{thread.count} 条）
                            </span>
                            {thread.active ? (
                              <span className="mobile-action-sheet__badge">当前</span>
                            ) : null}
                          </button>
                        ))
                      : null}
                    <div className="mobile-action-sheet__gap" aria-hidden="true" />
                    <button
                      type="button"
                      className="mobile-action-sheet__cancel"
                      onClick={() => setMenuOpen(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              );
              return typeof document !== "undefined"
                ? createPortal(actionSheet, document.body)
                : actionSheet;
            })()
          : null}
      </aside>
    );
  }

  const displayTitle = getPanelDisplayTitle(node);
  const visibleKind = normalizeVisibleNodeKind(node.kind);
  const effectiveThinking = (
    thinking ??
    (isNoteLike ? node.aiMeta?.thinking : undefined) ??
    ""
  ).trim();
  const pointsCount = isNoteLike
    ? (node.aiMeta?.keyPoints ?? []).filter((p) => p.trim().length > 0).length
    : 0;

  const metaParts: string[] = [];
  if (node.kind === "note" || node.kind === "ai_branch") {
    if (nodeHasAi && node.aiMeta) {
      const resolvedModel = node.aiMeta.model.trim() || nodeChatProvenance?.model?.trim() || "";
      if (resolvedModel.length > 0) {
        metaParts.push(resolvedModel);
      }
      const statusText =
        aiStatus === "streaming"
          ? "生成中"
          : aiStatus === "queued"
            ? "排队中"
            : aiStatus === "error"
              ? "出错"
              : aiStatus === "aborted"
                ? "已停止"
                : node.aiMeta.timestampLabel.trim() ||
                  formatClockLabel(nodeChatProvenance?.createdAt ?? node.createdAt);
      metaParts.push(statusText);
      if (!nodeChatProvenance) {
        metaParts.push(`${node.content.trim().length.toLocaleString("en-US")} 字`);
      }
      if (hasCacheHit) metaParts.push("已缓存");
      if (isEditedAnswer) metaParts.push("已编辑");
    } else if (nodeChatProvenance) {
      if (nodeChatProvenance.model && nodeChatProvenance.model.trim().length > 0) {
        metaParts.push(nodeChatProvenance.model.trim());
      }
      metaParts.push(formatClockLabel(nodeChatProvenance.createdAt ?? node.createdAt));
    } else {
      metaParts.push("笔记");
      metaParts.push(formatClockLabel(node.updatedAt));
      metaParts.push(`${node.content.trim().length.toLocaleString("en-US")} 字`);
    }
  } else if (node.kind === "table") {
    metaParts.push(nodeChatProvenance?.model?.trim() || "表格");
    metaParts.push(formatClockLabel(nodeChatProvenance?.createdAt ?? node.updatedAt));
    metaParts.push(`${node.table.columns.length} 列 × ${node.table.rows.length} 行`);
  } else {
    metaParts.push(nodeChatProvenance?.model?.trim() || "时间线");
    metaParts.push(formatClockLabel(nodeChatProvenance?.createdAt ?? node.updatedAt));
    metaParts.push(`共 ${node.timeline.items.length} 项`);
  }

  const contextTooltip =
    contextCrossLinkNodes.length > 0
      ? contextCrossLinkNodes.map((item) => item.title).join("、")
      : "";

  const currentProviderId = isNoteLike ? (node.aiMeta?.providerId ?? "") : "";
  const currentModelName = isNoteLike ? (node.aiMeta?.model ?? "") : "";
  const modelSelectOptions = isNoteLike
    ? (() => {
        const list = availableModels.map((opt) => ({
          value: `${opt.profileId}::${opt.model}`,
          profileId: opt.profileId,
          model: opt.model,
          label: `${opt.name} · ${opt.model}`,
        }));
        const currentValue = `${currentProviderId}::${currentModelName}`;
        if (
          currentModelName.trim().length > 0 &&
          !list.some((item) => item.value === currentValue)
        ) {
          list.unshift({
            value: currentValue,
            profileId: currentProviderId,
            model: currentModelName,
            label: currentModelName,
          });
        }
        if (list.length === 0) {
          list.push({
            value: "mock-local::Demo",
            profileId: "mock-local",
            model: "Demo",
            label: "Demo（内置演示模型）",
          });
        }
        return list;
      })()
    : [];

  const activeModelSelectValue = (() => {
    const candidate = `${currentProviderId}::${currentModelName}`;
    if (modelSelectOptions.some((opt) => opt.value === candidate)) {
      return candidate;
    }
    return modelSelectOptions[0]?.value ?? "";
  })();

  const timelinePreset =
    node.kind === "timeline_task"
      ? inferTimelinePreset(node.timeline.startAt, node.timeline.endAt)
      : "week";

  const tabs: readonly {
    readonly id: RightPanelTab;
    readonly label: string;
    readonly count?: number;
  }[] = isNoteLike
    ? [
        { id: "detail", label: "详情" },
        { id: "points", label: "要点", count: pointsCount },
        { id: "settings", label: "样式" },
      ]
    : [
        { id: "detail", label: "详情" },
        { id: "settings", label: "样式" },
      ];

  const userHasContent = composedUserDoc.trim().length > 0;
  const askButtonVariant = !userHasContent ? "is-empty" : nodeHasAi ? "is-outlined" : "is-solid";
  const askButtonLabel = nodeHasAi ? "重新回答" : "问 AI";
  const showMobileEditFooter =
    isMobile && effectiveTab === "detail" && detailEditing !== "none" && !canvasEditingThisNode;
  const hasControlledSelection = touchInlineSelection !== undefined;
  const selectionMatchesNode = hasControlledSelection
    ? touchInlineSelection !== null && touchInlineSelection.sourceNodeId === node.id
    : isMobile && localTouchSelectionActive;
  const showMobileSelectionBar =
    effectiveTab === "detail" &&
    detailEditing === "none" &&
    !canvasEditingThisNode &&
    selectionMatchesNode;

  return (
    <aside
      ref={panelRef}
      className={`unified-panel ${isMobile ? "is-mobile-sheet" : ""}`.trim()}
      aria-label="融合右侧栏"
      data-unified-panel="true"
      data-panel-mode="card"
      data-mobile-sheet={isMobile ? "true" : undefined}
      data-sheet-snap={isMobile ? effectiveSheetSnap : undefined}
      data-sheet-animate={isMobile ? (animateSheetSnap ? "true" : "false") : undefined}
      data-panel-node-id={node.id}
      data-panel-tab={effectiveTab}
      data-detail-editing={detailEditing}
      data-ui-overlay="true"
      inert={inert}
      aria-hidden={inert || undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onFocusCapture={(e) => {
        if (isEditablePanelTarget(e.target)) {
          onEditableFocusChange?.(true);
        }
      }}
      onBlurCapture={(e) => {
        const nextTarget = e.relatedTarget;
        const stillEditingInPanel = Boolean(
          nextTarget instanceof Node &&
            panelRef.current?.contains(nextTarget) &&
            isEditablePanelTarget(nextTarget),
        );
        if (!stillEditingInPanel) {
          onEditableFocusChange?.(false);
        }
      }}
    >
      {effectiveDesktopResizable ? (
        // biome-ignore lint/a11y/useSemanticElements: interactive resize splitter requires div container with role="separator"
        <div
          className="unified-panel__resize-handle"
          data-right-panel-resize="true"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整右侧栏宽度（双击或按回车恢复默认）"
          aria-valuemin={RIGHT_PANEL_RESIZE_MIN_PX}
          aria-valuemax={maxResizeWidthPx}
          aria-valuenow={currentPanelWidthPx}
          onPointerDown={handleResizePointerDown}
          onClick={handleResizeClick}
          onDoubleClick={handleResizeDoubleClick}
          onKeyDown={handleResizeKeyDown}
        >
          <span className="unified-panel__resize-pill" aria-hidden="true" />
        </div>
      ) : null}

      {/* Mobile Bottom Sheet Grabber (20px height, 36×4px pill) */}
      {isMobile ? (
        <div
          className="unified-panel__grabber"
          data-sheet-grabber="true"
          aria-hidden="true"
          onPointerDown={(e) => startSheetDrag(e, "handle")}
        >
          <span className="unified-panel__grabber-pill" />
        </div>
      ) : null}

      {/* Header (52px desktop / 44px mobile) */}
      <div
        className="unified-panel__head"
        onPointerDown={isMobile ? (e) => startSheetDrag(e, "handle") : undefined}
      >
        {onChangePanelMode ? (
          <fieldset
            className="unstyled-fieldset unified-panel__mode-seg"
            aria-label="面板视图切换"
            data-panel-mode-seg="true"
          >
            <button
              type="button"
              className="unified-panel__mode-btn"
              data-panel-mode-btn="chat"
              aria-pressed={false}
              onClick={() => handleModeSwitch("chat")}
            >
              对话
            </button>
            <button
              type="button"
              className="unified-panel__mode-btn is-active"
              data-panel-mode-btn="card"
              aria-pressed={true}
              onClick={() => handleModeSwitch("card")}
            >
              卡片
            </button>
          </fieldset>
        ) : (
          <div className="unified-panel__title-wrap">
            <CardKindGlyph
              kind={node.kind}
              hasAiAnswer={nodeHasAi}
              streaming={isStreaming}
              size={13}
            />
            <h2 className="unified-panel__title" title={displayTitle}>
              {displayTitle}
            </h2>
          </div>
        )}

        <div className="unified-panel__head-actions">
          {!isMobile ? (
            <button
              type="button"
              className="unified-panel__head-btn"
              aria-label="定位原卡片"
              onClick={() => onLocateCard(node.id)}
            >
              定位
            </button>
          ) : null}

          <div ref={menuWrapRef} className="unified-panel__menu-wrap">
            <button
              type="button"
              className="unified-panel__head-btn"
              aria-label="侧栏更多操作"
              aria-haspopup="menu"
              aria-expanded={menuOpen && !inert}
              onClick={() => {
                if (inert) return;
                setMenuOpen((prev) => !prev);
              }}
            >
              ···
            </button>

            {menuOpen && !isMobile && !inert ? (
              <div
                className="popover-menu unified-panel__menu"
                role="menu"
                aria-label="卡片操作菜单"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="popover-menu__item"
                  onClick={() => {
                    setMenuOpen(false);
                    flushAllDrafts();
                    onEnterCanvasEdit(node.id);
                  }}
                >
                  <span>在卡片中编辑</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="popover-menu__item"
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleRoot(node.id);
                  }}
                >
                  <span>{node.isRoot ? "取消根节点" : "设为根节点"}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="popover-menu__item"
                  onClick={() => void handleCopyMarkdown()}
                >
                  <span>{copied ? "已复制" : "复制 Markdown"}</span>
                </button>
                <hr className="popover-menu__sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="popover-menu__item"
                  onClick={() => {
                    setMenuOpen(false);
                    onDeleteNode(node.id);
                  }}
                >
                  <span>删除卡片</span>
                </button>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="unified-panel__head-btn unified-panel__close-btn"
            aria-label="关闭右侧栏"
            onClick={handleClosePanel}
          >
            ×
          </button>
        </div>
      </div>

      {/* Tab Bar (36px desktop / 40px mobile) with compact ‹ 对话 back button */}
      <div className="unified-panel__tabs-bar">
        {onChangePanelMode ? (
          <button
            type="button"
            className="unified-panel__back-chat-btn"
            data-back-to-chat-btn="true"
            aria-label="返回对话"
            onClick={() => handleModeSwitch("chat")}
          >
            ‹ 对话
          </button>
        ) : null}
        <div className="unified-panel__tabs" role="tablist" aria-label="右侧栏标签页">
          {tabs.map((tab) => {
            const isSelected = effectiveTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-panel-tab-btn={tab.id}
                className={`unified-panel__tab ${isSelected ? "is-active" : ""}`}
                onClick={() => handleTabSwitch(tab.id)}
              >
                <span>{tab.label}</span>
                {tab.id === "points" && (tab.count ?? 0) > 0 ? (
                  <span className="unified-panel__tab-count" data-points-count={tab.count}>
                    {tab.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      {onChangePanelMode ? (
        <div className="unified-panel__card-title-row">
          <CardKindGlyph
            kind={node.kind}
            hasAiAnswer={nodeHasAi}
            streaming={isStreaming}
            size={13}
          />
          <h2 className="unified-panel__title" title={displayTitle}>
            {displayTitle}
          </h2>
        </div>
      ) : null}

      {/* Scrollable Body */}
      <div
        ref={bodyRef}
        className="unified-panel__body sheet__body"
        data-panel-scroll-body="true"
        data-reading-scroll-body="true"
        onPointerDown={isMobile ? (e) => startSheetDrag(e, "body") : undefined}
        onScroll={handleBodyScroll}
      >
        <div key={`${node.id}-${effectiveTab}`} className="unified-panel__content">
          {/* ==================== TAB 1: DETAIL ==================== */}
          {effectiveTab === "detail" ? (
            <>
              <div className="unified-panel__meta-row" data-panel-meta-row="true">
                <span className="unified-panel__meta">
                  <span>{metaParts.join(" · ")}</span>
                  {nodeChatProvenance ? (
                    <>
                      <span aria-hidden="true"> · </span>
                      {onJumpToChatMessage ? (
                        <button
                          type="button"
                          className="unified-panel__provenance-btn"
                          data-jump-to-chat-turn={nodeChatProvenance.turnNumber}
                          data-jump-to-chat-msg={nodeChatProvenance.messageId}
                          onClick={() => {
                            flushAllDrafts();
                            setMenuOpen(false);
                            setLocalTouchSelectionActive(false);
                            onClearSelection?.();
                            onJumpToChatMessage(nodeChatProvenance.messageId);
                          }}
                        >
                          第 {nodeChatProvenance.turnNumber} 轮生成
                        </button>
                      ) : (
                        <span data-jump-to-chat-turn={nodeChatProvenance.turnNumber}>
                          第 {nodeChatProvenance.turnNumber} 轮生成
                        </span>
                      )}
                    </>
                  ) : null}
                </span>
                {isNoteLike && contextCrossLinkNodes.length > 0 ? (
                  <button
                    type="button"
                    className="unified-panel__context-badge"
                    data-context-badge="true"
                    aria-expanded={contextExpanded}
                    title={contextTooltip}
                    onClick={() => setContextExpanded((prev) => !prev)}
                  >
                    上下文：本卡 + {contextCrossLinkNodes.length} 张相连卡片
                  </button>
                ) : null}
              </div>

              {isMobile && detailEditing === "none" && subtreeChildCount > 0 && onToggleSubtree ? (
                <button
                  type="button"
                  className="unified-panel__mobile-subtree-btn"
                  data-mobile-sheet-subtree-toggle={node.id}
                  onClick={() => onToggleSubtree(node.id)}
                >
                  <span className="unified-panel__mobile-subtree-left">
                    <span className="unified-panel__mobile-subtree-icon" aria-hidden="true">
                      {subtreeCollapsed ? "+" : "−"}
                    </span>
                    <span>{subtreeCollapsed ? "展开分支" : "收起分支"}</span>
                  </span>
                  <span className="unified-panel__mobile-subtree-count">
                    {subtreeCollapsed
                      ? `${subtreeDescendantCount > 0 ? subtreeDescendantCount : subtreeHiddenDescendantCount > 0 ? subtreeHiddenDescendantCount : subtreeChildCount} 个节点`
                      : `${subtreeDescendantCount > 0 ? subtreeDescendantCount : subtreeChildCount} 个节点`}
                  </span>
                </button>
              ) : null}

              {isNoteLike && contextExpanded && contextCrossLinkNodes.length > 0 ? (
                <div className="unified-panel__context-list" data-context-list="true">
                  {contextCrossLinkNodes.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="unified-panel__context-item"
                      onClick={() => onJumpToNode(item.id)}
                    >
                      {item.title}
                    </button>
                  ))}
                </div>
              ) : null}

              {node.sourceSelection && node.sourceSelection.quote.trim().length > 0 ? (
                <button
                  type="button"
                  className="card__source-quote unified-panel__source-quote"
                  data-source-quote-to={node.sourceSelection.sourceNodeId}
                  title={node.sourceSelection.quote}
                  onClick={() => {
                    const srcId = node.sourceSelection?.sourceNodeId;
                    if (srcId) {
                      onJumpToNode(srcId);
                    }
                  }}
                >
                  ↳ “{node.sourceSelection.quote.trim()}”
                </button>
              ) : null}

              {canvasEditingThisNode ? (
                <div
                  className="unified-panel__canvas-editing-banner"
                  role="status"
                  data-canvas-editing-banner="true"
                >
                  正在卡片中编辑
                </div>
              ) : null}

              {isNoteLike ? (
                <>
                  {/* Block A: User Content ("你的内容") */}
                  <div className="unified-panel__section" data-panel-section="user">
                    {detailEditing === "user" && !canvasEditingThisNode ? (
                      <div
                        ref={userEditBoxRef}
                        className="unified-panel__edit-box"
                        data-panel-edit-box="user"
                      >
                        <UnifiedMarkdownEditor
                          value={composedUserDoc}
                          ariaLabel="编辑你的内容"
                          placeholder="写点想法或问题…"
                          variant="panel"
                          firstLineAsTitle={true}
                          initialAnchorSpans={userAnchorSpans}
                          debounceMs={300}
                          autoFocus={true}
                          initialCaretOffset={initialCaretOffset}
                          editorHandleRef={userEditorHandleRef}
                          onChange={handleUserDocChange}
                          onAskAi={(doc) => handlePanelAskAi(doc)}
                          onSaveAndExit={() => {
                            onChangeDetailEditing("none");
                          }}
                          onBlurDoc={(_finalDoc, _mappedAnchors, relatedTarget) => {
                            const nextFocusEl =
                              relatedTarget instanceof Node
                                ? relatedTarget
                                : typeof document !== "undefined"
                                  ? document.activeElement
                                  : null;
                            if (nextFocusEl && userEditBoxRef.current?.contains(nextFocusEl)) {
                              return;
                            }
                            if (
                              isMobile &&
                              nextFocusEl &&
                              panelRef.current?.contains(nextFocusEl)
                            ) {
                              return;
                            }
                            onChangeDetailEditing("none");
                          }}
                        />
                        {!isMobile ? (
                          <div className="unified-panel__edit-foot">
                            <span className="note__edit-hint">Esc 完成</span>
                            <div className="note__ask-wrap">
                              {emptyHintVisible ? (
                                <div
                                  className="note__ask-toast"
                                  role="status"
                                  data-ask-empty-hint="true"
                                >
                                  先写点内容
                                </div>
                              ) : demoHintVisible ? (
                                <div
                                  className="note__ask-toast"
                                  role="status"
                                  data-ask-demo-hint="true"
                                >
                                  <span>正在用演示模型 · </span>
                                  <button
                                    type="button"
                                    className="note__ask-toast-link"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => onOpenModelSettings?.()}
                                  >
                                    去设置
                                  </button>
                                </div>
                              ) : null}
                              <button
                                type="button"
                                className={`ask-ai-btn ${askButtonVariant}`}
                                data-panel-ask-ai-btn={node.id}
                                onPointerDown={(e) => e.preventDefault()}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handlePanelAskAi()}
                              >
                                <span>{askButtonLabel}</span>
                                <kbd className="ask-ai-btn__kbd">{shortcutLabel}</kbd>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      // biome-ignore lint/a11y/noStaticElementInteractions: Click-to-edit selectable Markdown prose container with Enter-to-edit support and nested links/anchors.
                      <section
                        className="unified-panel__prose unified-panel__prose--clickable"
                        data-panel-prose="user"
                        onPointerDown={(e) => {
                          prosePointerDownRef.current = { x: e.clientX, y: e.clientY };
                        }}
                        onMouseDown={(e) => {
                          if (e.detail >= 2) {
                            cancelPendingClickEdit();
                          }
                        }}
                        onClick={(e) => handleProseClick(e, "user")}
                        onKeyDown={(e) => {
                          if (e.target === e.currentTarget && e.key === "Enter") {
                            e.preventDefault();
                            handleEnterDetailEdit("user", null);
                          }
                        }}
                        onDoubleClick={(e) => {
                          cancelPendingClickEdit();
                          if (!nodeHasAi) {
                            onDoubleClickProseWord?.(e);
                          }
                        }}
                      >
                        {nodeHasAi ? (
                          <SafeMarkdown
                            content={composedUserDoc || displayTitle}
                            firstLineAsTitle={true}
                          />
                        ) : (
                          <>
                            {node.title.trim().length > 0 ? (
                              <h1
                                className="md__h1"
                                data-src-start={0}
                                data-src-end={node.title.length}
                              >
                                {node.title}
                              </h1>
                            ) : null}
                            <div data-card-body-id={node.id} data-reading-body="true">
                              {node.content.trim().length > 0 ? (
                                <SafeMarkdown
                                  content={node.content}
                                  anchors={anchors}
                                  onJumpToNode={onJumpToNode}
                                  onHighlightEdge={onHighlightEdge}
                                />
                              ) : node.title.trim().length === 0 ? (
                                <p className="unified-panel__empty">单击此处输入笔记内容…</p>
                              ) : null}
                            </div>
                          </>
                        )}
                      </section>
                    )}
                  </div>

                  {/* Block B: AI Answer ("AI 回答") — shown ONLY when hasAiAnswer(node) */}
                  {nodeHasAi ? (
                    <div className="unified-panel__answer-section" data-panel-section="answer">
                      <div className="unified-panel__section-divider">
                        <span>AI 回答</span>
                      </div>

                      {effectiveThinking.length > 0 ? (
                        <div className="unified-panel__thinking">
                          <button
                            type="button"
                            className="card__thinking-toggle"
                            aria-expanded={thinkingExpanded}
                            onClick={() => setThinkingExpanded((prev) => !prev)}
                          >
                            {thinkingExpanded ? "▾ 思考过程" : "▸ 思考过程"}
                          </button>
                          {thinkingExpanded ? (
                            <div className="card__thinking-body">{effectiveThinking}</div>
                          ) : null}
                        </div>
                      ) : null}

                      {detailEditing === "answer" && !canvasEditingThisNode && !isStreaming ? (
                        <div className="unified-panel__edit-box" data-panel-edit-box="answer">
                          <UnifiedMarkdownEditor
                            value={node.content}
                            ariaLabel="编辑 AI 回答"
                            placeholder="AI 回答内容…"
                            variant="panel"
                            firstLineAsTitle={false}
                            initialAnchorSpans={answerAnchorSpans}
                            debounceMs={300}
                            autoFocus={true}
                            initialCaretOffset={initialCaretOffset}
                            editorHandleRef={answerEditorHandleRef}
                            onChange={handleAnswerDocChange}
                            onSaveAndExit={() => {
                              onChangeDetailEditing("none");
                            }}
                            onBlurDoc={(_finalDoc, _mappedAnchors, relatedTarget) => {
                              const nextFocusEl =
                                relatedTarget instanceof Node
                                  ? relatedTarget
                                  : typeof document !== "undefined"
                                    ? document.activeElement
                                    : null;
                              if (
                                isMobile &&
                                nextFocusEl &&
                                panelRef.current?.contains(nextFocusEl)
                              ) {
                                return;
                              }
                              onChangeDetailEditing("none");
                            }}
                          />
                        </div>
                      ) : (
                        // biome-ignore lint/a11y/noStaticElementInteractions: Click-to-edit selectable Markdown answer prose container with Enter-to-edit support and nested anchor buttons.
                        <section
                          className="unified-panel__prose unified-panel__prose--clickable"
                          data-card-body-id={node.id}
                          data-reading-body="true"
                          data-panel-prose="answer"
                          onPointerDown={(e) => {
                            prosePointerDownRef.current = { x: e.clientX, y: e.clientY };
                          }}
                          onMouseDown={(e) => {
                            if (e.detail >= 2) {
                              cancelPendingClickEdit();
                            }
                          }}
                          onClick={(e) => handleProseClick(e, "answer")}
                          onKeyDown={(e) => {
                            if (e.target === e.currentTarget && e.key === "Enter" && !isStreaming) {
                              e.preventDefault();
                              handleEnterDetailEdit("answer", null);
                            }
                          }}
                          onDoubleClick={(e) => {
                            cancelPendingClickEdit();
                            onDoubleClickProseWord?.(e);
                          }}
                        >
                          <SafeMarkdown
                            content={node.content}
                            anchors={anchors}
                            showCaret={isStreaming}
                            onJumpToNode={onJumpToNode}
                            onHighlightEdge={onHighlightEdge}
                          />
                        </section>
                      )}

                      {isStreaming ? (
                        <div className="unified-panel__stream-bar">
                          <button
                            type="button"
                            className="note__stop-btn"
                            onClick={() => onAbortStream(node.id)}
                          >
                            ■ 停止
                          </button>
                        </div>
                      ) : null}

                      {isError ? (
                        <div className="note__error-line" role="status">
                          <span>生成中断 · </span>
                          <button
                            type="button"
                            className="note__retry-link"
                            onClick={() => onRetryAi(node.id)}
                          >
                            重试
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : null}

              {/* Table Detail View (interactive title/caption + table cells at panel width; read-only live preview while canvasEditingThisNode) */}
              {node.kind === "table" ? (
                canvasEditingThisNode ? (
                  // biome-ignore lint/a11y/noStaticElementInteractions: Click-to-handoff read-only preview preserves Single Active Editor invariant while card is edited on canvas.
                  // biome-ignore lint/a11y/useKeyWithClickEvents: Pointer handoff from canvas edit to panel edit.
                  <div
                    className="unified-panel__table-section unified-panel__readonly-preview"
                    data-panel-readonly-preview="table"
                    onClick={() => onSwitchFromCanvasToPanelEdit(node.id, "none")}
                  >
                    <h1 className="md__h1">{node.title.trim() || "未命名表格"}</h1>
                    {node.table.caption?.trim() ? (
                      <p className="unified-panel__caption">{node.table.caption.trim()}</p>
                    ) : null}
                    <div className="unified-panel__table-wrap">
                      <table className="md__table unified-panel__table">
                        <thead>
                          <tr>
                            {node.table.columns.map((col) => (
                              <th
                                key={col.id}
                                style={col.align ? { textAlign: col.align } : undefined}
                              >
                                {col.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {node.table.rows.map((row) => (
                            <tr key={row.id}>
                              {node.table.columns.map((col) => (
                                <td
                                  key={col.id}
                                  style={col.align ? { textAlign: col.align } : undefined}
                                >
                                  {readOwnCell(row.cells, col.id)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <div className="unified-panel__table-section">
                    <UnifiedMarkdownEditor
                      value={composedTableHeaderDoc}
                      ariaLabel="表格标题与说明"
                      placeholder="表格标题"
                      variant="header"
                      debounceMs={300}
                      autoFocus={false}
                      disabled={tableStreaming}
                      editorHandleRef={headerEditorHandleRef}
                      onChange={handleTableHeaderDocChange}
                    />

                    <div className="unified-panel__table-wrap">
                      <table className="md__table unified-panel__table">
                        <thead>
                          <tr>
                            {node.table.columns.map((col) => (
                              <th
                                key={col.id}
                                style={col.align ? { textAlign: col.align } : undefined}
                              >
                                <input
                                  type="text"
                                  className="unified-panel__table-input unified-panel__table-input--head"
                                  aria-label={`列标题 ${col.label}`}
                                  value={col.label}
                                  disabled={tableStreaming}
                                  onChange={(e) => {
                                    const nextLabel = clampUtf16Safe(
                                      e.target.value,
                                      TABLE_BOUNDS.maxLabelChars,
                                    );
                                    commitTableCandidate({
                                      ...node.table,
                                      columns: node.table.columns.map((c) =>
                                        c.id === col.id ? { ...c, label: nextLabel } : c,
                                      ),
                                    });
                                  }}
                                />
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {node.table.rows.map((row, rIdx) => (
                            <tr key={row.id}>
                              {node.table.columns.map((col, cIdx) => (
                                <td
                                  key={col.id}
                                  style={col.align ? { textAlign: col.align } : undefined}
                                >
                                  <input
                                    type="text"
                                    className="unified-panel__table-input"
                                    aria-label={`第 ${rIdx + 1} 行 ${col.label}`}
                                    data-panel-table-cell={`${rIdx}:${cIdx}`}
                                    value={readOwnCell(row.cells, col.id)}
                                    disabled={tableStreaming}
                                    onChange={(e) => {
                                      const nextVal = clampUtf16Safe(
                                        e.target.value,
                                        TABLE_BOUNDS.maxCellChars,
                                      );
                                      commitTableCandidate({
                                        ...node.table,
                                        rows: node.table.rows.map((r) =>
                                          r.id === row.id
                                            ? { ...r, cells: { ...r.cells, [col.id]: nextVal } }
                                            : r,
                                        ),
                                      });
                                    }}
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="unified-panel__inline-actions">
                      <button
                        type="button"
                        className="drawer__btn-ghost"
                        disabled={tableStreaming || node.table.rows.length >= TABLE_BOUNDS.maxRows}
                        onClick={handleTableAddRow}
                      >
                        + 行
                      </button>
                      <button
                        type="button"
                        className="drawer__btn-ghost"
                        disabled={
                          tableStreaming || node.table.columns.length >= TABLE_BOUNDS.maxColumns
                        }
                        onClick={handleTableAddCol}
                      >
                        + 列
                      </button>
                      {tableBoundsNotice ? (
                        <span className="unified-panel__hint" role="status">
                          {tableBoundsNotice}
                        </span>
                      ) : null}
                    </div>
                  </div>
                )
              ) : null}

              {/* Timeline Detail View (interactive title/description + task list at panel width; read-only live preview while canvasEditingThisNode) */}
              {node.kind === "timeline_task" ? (
                canvasEditingThisNode ? (
                  // biome-ignore lint/a11y/noStaticElementInteractions: Click-to-handoff read-only preview preserves Single Active Editor invariant while card is edited on canvas.
                  // biome-ignore lint/a11y/useKeyWithClickEvents: Pointer handoff from canvas edit to panel edit.
                  <div
                    className="unified-panel__timeline-section unified-panel__readonly-preview"
                    data-panel-readonly-preview="timeline"
                    onClick={() => onSwitchFromCanvasToPanelEdit(node.id, "none")}
                  >
                    <h1 className="md__h1">{node.title.trim() || "未命名时间线"}</h1>
                    {node.timeline.description?.trim() ? (
                      <p className="unified-panel__caption">{node.timeline.description.trim()}</p>
                    ) : null}
                    <div className="timeline__body unified-panel__timeline-body">
                      <div className="timeline__axis">
                        <span />
                        <div className="timeline__ticks">
                          {node.timeline.axisLabels.map((label) => (
                            <span key={label}>{label}</span>
                          ))}
                        </div>
                      </div>
                      {node.timeline.items.map((item) => (
                        <div
                          key={item.id}
                          className={`timeline__task ${item.status === "done" ? "is-done" : ""}`}
                          data-reading-task-id={item.id}
                          data-task-status={item.status}
                        >
                          <div className="timeline__task-name">
                            <span className="timeline__task-label">{item.title}</span>
                          </div>
                          <div className="timeline__track-wrap">
                            <div className="timeline__track">
                              <span
                                className="timeline__bar"
                                style={{
                                  left: `${item.startRatio * 100}%`,
                                  width: `${Math.max(4, (item.endRatio - item.startRatio) * 100)}%`,
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="unified-panel__timeline-section">
                    <UnifiedMarkdownEditor
                      value={composedTimelineHeaderDoc}
                      ariaLabel="时间线标题与说明"
                      placeholder="时间线标题"
                      variant="header"
                      debounceMs={300}
                      autoFocus={false}
                      editorHandleRef={headerEditorHandleRef}
                      onChange={handleTimelineHeaderDocChange}
                    />

                    <div className="timeline__body unified-panel__timeline-body">
                      <div className="timeline__axis">
                        <span />
                        <div className="timeline__ticks">
                          {node.timeline.axisLabels.map((label) => (
                            <span key={label}>{label}</span>
                          ))}
                        </div>
                      </div>
                      {node.timeline.items.map((item) => (
                        <div
                          key={item.id}
                          className={`timeline__task ${item.status === "done" ? "is-done" : ""}`}
                          data-reading-task-id={item.id}
                          data-task-status={item.status}
                        >
                          <div className="timeline__task-name">
                            <input
                              type="checkbox"
                              checked={item.status === "done"}
                              aria-checked={
                                item.status === "done"
                                  ? "true"
                                  : item.status === "doing"
                                    ? "mixed"
                                    : "false"
                              }
                              aria-label={`${item.title}（${TIMELINE_STATUS_LABELS[item.status]}）`}
                              className={`timeline__checkbox is-${item.status}`}
                              onChange={() => onToggleTaskStatus(node.id, item.id)}
                            />
                            {onUpdateTimelineTask ? (
                              <input
                                type="text"
                                className="unified-panel__timeline-task-input"
                                aria-label={`编辑任务 ${item.title}`}
                                value={item.title}
                                onChange={(e) =>
                                  onUpdateTimelineTask(node.id, item.id, { title: e.target.value })
                                }
                              />
                            ) : (
                              <span className="timeline__task-label">{item.title}</span>
                            )}
                          </div>
                          <div className="timeline__track-wrap">
                            <div className="timeline__track">
                              <span
                                className="timeline__bar"
                                style={{
                                  left: `${item.startRatio * 100}%`,
                                  width: `${Math.max(4, (item.endRatio - item.startRatio) * 100)}%`,
                                }}
                              />
                            </div>
                            {onDeleteTimelineTask ? (
                              <button
                                type="button"
                                className="unified-panel__row-del"
                                aria-label={`删除任务 ${item.title}`}
                                onClick={() => onDeleteTimelineTask(node.id, item.id)}
                              >
                                ×
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                      <i
                        className="timeline__now"
                        aria-hidden="true"
                        style={{
                          left: `calc(144px + (100% - 144px) * ${node.timeline.nowRatio})`,
                        }}
                      />
                    </div>

                    <form
                      className="unified-panel__timeline-add"
                      onSubmit={handleSubmitTimelineTask}
                    >
                      <input
                        type="text"
                        className="drawer__input"
                        aria-label="在详情页添加任务"
                        placeholder="输入新任务标题…"
                        value={timelineTaskDraft}
                        onChange={(e) => setTimelineTaskDraft(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="drawer__btn-ghost"
                        disabled={timelineTaskDraft.trim().length === 0}
                      >
                        + 添加任务
                      </button>
                    </form>
                  </div>
                )
              ) : null}
              {/* Verified Web Research Source Citations (detailed list in Card Tab for any node kind) */}
              {node.aiMeta?.sources && node.aiMeta.sources.length > 0 ? (
                <SourceCitationList
                  sources={node.aiMeta.sources}
                  variant="detailed"
                  className="unified-panel__sources"
                  onOpenUrl={onOpenExternalUrl ? (url) => onOpenExternalUrl(url) : undefined}
                  onRemoveSource={
                    onRemoveNodeSource ? (url) => onRemoveNodeSource(node.id, url) : undefined
                  }
                />
              ) : null}
            </>
          ) : null}

          {/* ==================== TAB 2: POINTS (Note-like cards ONLY) ==================== */}
          {effectiveTab === "points" && isNoteLike ? (
            <div className="unified-panel__points-tab" data-panel-points-tab="true">
              <div className="unified-panel__points-caption">显示在画布卡面上 · 最多 6 条</div>

              <ul className="unified-panel__points-list">
                {pointsDraft.map((point, idx) => {
                  const rowKey = `${node.id}-slot-${String.fromCharCode(97 + idx)}`;
                  return (
                    <li
                      key={rowKey}
                      className={`unified-panel__point-row ${draggingPointIdx === idx ? "is-dragging" : ""}`}
                      data-point-row={idx}
                      onDragOver={(e) => {
                        e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const transferRaw = e.dataTransfer?.getData("text/plain");
                        const parsedTransfer =
                          transferRaw !== undefined && transferRaw.trim().length > 0
                            ? Number.parseInt(transferRaw, 10)
                            : Number.NaN;
                        const from =
                          draggingPointIdx !== null
                            ? draggingPointIdx
                            : Number.isInteger(parsedTransfer)
                              ? parsedTransfer
                              : null;
                        setDraggingPointIdx(null);
                        if (from !== null && from !== idx) {
                          handleMovePointRow(from, idx);
                        }
                      }}
                      onDragEnd={() => setDraggingPointIdx(null)}
                    >
                      <span
                        className="unified-panel__point-handle"
                        aria-hidden="true"
                        title="拖动排序"
                        draggable={true}
                        onDragStart={(e) => {
                          setDraggingPointIdx(idx);
                          e.dataTransfer?.setData("text/plain", String(idx));
                        }}
                        onDragEnd={() => setDraggingPointIdx(null)}
                      >
                        ⋮⋮
                      </span>
                      <input
                        ref={(el) => {
                          pointsInputRefs.current[idx] = el;
                        }}
                        type="text"
                        className="unified-panel__point-input"
                        aria-label={`要点 ${idx + 1}`}
                        data-keypoint-input={idx}
                        placeholder="输入一条要点…"
                        value={point}
                        onChange={(e) => {
                          const next = [...pointsDraftRef.current];
                          next[idx] = e.target.value;
                          schedulePointsCommit(next);
                        }}
                        onBlur={() => flushPointsDraft()}
                        onKeyDown={(e) => {
                          if (isImeComposingEvent(e)) return;
                          if (e.key === "Tab") {
                            e.preventDefault();
                            return;
                          }
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            handleInsertPointRow(idx);
                            return;
                          }
                          if (e.key === "Backspace" && point.length === 0) {
                            e.preventDefault();
                            handleRemovePointRow(idx);
                            return;
                          }
                          if (e.altKey && e.key === "ArrowUp") {
                            e.preventDefault();
                            handleMovePointRow(idx, idx - 1);
                            return;
                          }
                          if (e.altKey && e.key === "ArrowDown") {
                            e.preventDefault();
                            handleMovePointRow(idx, idx + 1);
                          }
                        }}
                      />
                      <div className="unified-panel__point-actions">
                        <button
                          type="button"
                          className="unified-panel__point-move"
                          aria-label={`上移要点 ${idx + 1}`}
                          disabled={idx === 0}
                          onClick={() => handleMovePointRow(idx, idx - 1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="unified-panel__point-move"
                          aria-label={`下移要点 ${idx + 1}`}
                          disabled={idx === pointsDraft.length - 1}
                          onClick={() => handleMovePointRow(idx, idx + 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="unified-panel__point-del"
                          aria-label={`删除要点 ${idx + 1}`}
                          onClick={() => handleRemovePointRow(idx)}
                        >
                          ×
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {pointsDraft.length < MAX_KEY_POINTS ? (
                <button
                  type="button"
                  className="unified-panel__add-point-btn"
                  data-add-keypoint-btn="true"
                  onClick={() => handleInsertPointRow(pointsDraft.length - 1)}
                >
                  + 添加要点
                </button>
              ) : null}

              <div className="unified-panel__points-extract">
                <button
                  type="button"
                  className="drawer__btn-ghost"
                  data-extract-keypoints-btn="true"
                  disabled={
                    isStreaming ||
                    (node.content.trim().length === 0 && (node.prompt?.trim().length ?? 0) === 0)
                  }
                  onClick={() => {
                    flushPointsDraft();
                    onExtractKeyPoints(node.id);
                  }}
                >
                  {pointsDraft.some((p) => p.trim().length > 0)
                    ? "用 AI 重新提炼"
                    : "用 AI 提炼要点"}
                </button>
              </div>
            </div>
          ) : null}

          {/* ==================== TAB 3: SETTINGS (样式) ==================== */}
          {effectiveTab === "settings" ? (
            <div className="unified-panel__settings-tab" data-panel-settings-tab="true">
              <div className="right-inspector__section-label">形态</div>
              <fieldset
                className="kind-tile-grid kind-tile-grid--three unstyled-fieldset"
                aria-label="切换卡片形态"
              >
                {ORDERED_CARD_KINDS.map((kind) => {
                  const active = visibleKind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={active}
                      data-inspector-kind={kind}
                      className={`kind-tile ${active ? "is-active" : ""}`}
                      onClick={() => {
                        if (!active) {
                          flushAllDrafts();
                          onConvertKind(node.id, kind);
                        }
                      }}
                    >
                      <CardKindGlyph kind={kind} hasAiAnswer={false} size={12} />
                      <span>{CARD_KIND_META[kind].label}</span>
                    </button>
                  );
                })}
              </fieldset>

              {lossyConversionHint ? (
                <div className="right-inspector__hint" role="status" data-lossy-hint="true">
                  已保留原内容，可撤销
                </div>
              ) : null}

              <div className="right-inspector__section-label">属性</div>
              <div className="right-inspector__row">
                <span>设为根节点</span>
                <button
                  type="button"
                  role="switch"
                  aria-label="设为根节点"
                  aria-checked={node.isRoot}
                  data-inspector-root-switch="true"
                  className={`toggle-switch ${node.isRoot ? "is-on" : ""}`}
                  onClick={() => onToggleRoot(node.id)}
                />
              </div>

              {isNoteLike ? (
                <div className="right-inspector__row right-inspector__row--stack">
                  <label className="right-inspector__field">
                    <span className="right-inspector__field-label">AI 模型</span>
                    <select
                      className="drawer__input right-inspector__select"
                      aria-label="卡片模型"
                      disabled={isStreaming}
                      value={activeModelSelectValue}
                      onChange={(e) => {
                        const selected = modelSelectOptions.find(
                          (opt) => opt.value === e.target.value,
                        );
                        if (selected) {
                          onSwitchAiModel(node.id, selected.profileId, selected.model);
                        }
                      }}
                    >
                      {modelSelectOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : null}

              {isNoteLike && nodeHasAi ? (
                <>
                  <div className="right-inspector__section-label">AI 回答</div>
                  <div className="right-inspector__actions" data-panel-ai-actions="true">
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      disabled={isStreaming}
                      onClick={() => onAskAi(node.id)}
                    >
                      重新回答
                    </button>
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      disabled={isStreaming}
                      onClick={() => onForkWithModel(node.id)}
                    >
                      换模型分叉
                    </button>
                    {hasPreviousAiVersion ? (
                      <button
                        type="button"
                        className="drawer__btn-ghost"
                        data-restore-prev-version-btn="true"
                        onClick={() => onRestorePreviousAiVersion(node.id)}
                      >
                        上一版
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="drawer__btn-ghost"
                      data-delete-ai-answer-btn="true"
                      onClick={() => onDeleteAiAnswer(node.id)}
                    >
                      删除回答
                    </button>
                  </div>
                </>
              ) : null}

              {node.kind === "table" ? (
                <>
                  <div className="right-inspector__section-label">表格</div>
                  <div className="right-inspector__row">
                    <span>尺寸</span>
                    <span className="right-inspector__meta-val" data-inspector-table-dims>
                      {node.table.columns.length} 列 × {node.table.rows.length} 行
                    </span>
                  </div>
                  <div className="right-inspector__row">
                    <span>行与列</span>
                    <fieldset className="seg-control unstyled-fieldset" aria-label="表格行列操作">
                      <button
                        type="button"
                        className="seg-control__btn"
                        disabled={tableStreaming || node.table.rows.length >= TABLE_BOUNDS.maxRows}
                        onClick={handleTableAddRow}
                      >
                        + 行
                      </button>
                      <button
                        type="button"
                        className="seg-control__btn"
                        disabled={
                          tableStreaming || node.table.columns.length >= TABLE_BOUNDS.maxColumns
                        }
                        onClick={handleTableAddCol}
                      >
                        + 列
                      </button>
                      <button
                        type="button"
                        className="seg-control__btn"
                        disabled={tableStreaming || node.table.rows.length <= 1}
                        onClick={handleTableDeleteRow}
                      >
                        − 行
                      </button>
                      <button
                        type="button"
                        className="seg-control__btn"
                        disabled={tableStreaming || node.table.columns.length <= 1}
                        onClick={handleTableDeleteCol}
                      >
                        − 列
                      </button>
                    </fieldset>
                  </div>

                  <div className="right-inspector__row">
                    <span>由 AI 生成</span>
                    <button
                      type="button"
                      className="right-inspector__link-btn"
                      aria-expanded={tableAiOpen}
                      onClick={() => setTableAiOpen((prev) => !prev)}
                    >
                      {tableAiOpen ? "收起" : "描述表格 ›"}
                    </button>
                  </div>

                  {tableAiOpen ? (
                    <form className="right-inspector__subform" onSubmit={handleSubmitTableAi}>
                      <input
                        type="text"
                        className="drawer__input"
                        aria-label="由 AI 生成表格"
                        placeholder="例如：对比 3 种学习策略…"
                        value={tableAiPrompt}
                        disabled={tableStreaming}
                        onChange={(e) => setTableAiPrompt(e.target.value)}
                        onKeyDown={(e) => {
                          if (isImeComposingEvent(e)) return;
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setTableAiOpen(false);
                          }
                        }}
                      />
                      <div className="right-inspector__subform-actions">
                        {tableStreaming ? (
                          <button
                            type="button"
                            className="drawer__btn-ghost"
                            onClick={() => onAbortTableStream(node.id)}
                          >
                            停止生成
                          </button>
                        ) : (
                          <button
                            type="submit"
                            className="drawer__btn-primary"
                            disabled={tableAiPrompt.trim().length === 0}
                          >
                            开始生成
                          </button>
                        )}
                      </div>
                      {tableAiError ? (
                        <div className="drawer__error" role="status">
                          {tableAiError}
                        </div>
                      ) : null}
                    </form>
                  ) : null}
                </>
              ) : null}

              {node.kind === "timeline_task" ? (
                <>
                  <div className="right-inspector__section-label">时间线</div>
                  <div className="right-inspector__row">
                    <span>时间范围</span>
                    <fieldset className="seg-control unstyled-fieldset" aria-label="时间线范围">
                      {(
                        [
                          ["week", "本周"],
                          ["two_weeks", "两周"],
                          ["month", "本月"],
                        ] as const
                      ).map(([presetId, presetLabel]) => (
                        <button
                          key={presetId}
                          type="button"
                          aria-pressed={timelinePreset === presetId}
                          className={`seg-control__btn ${timelinePreset === presetId ? "is-active" : ""}`}
                          onClick={() => onUpdateTimelineRange(node.id, presetId)}
                        >
                          {presetLabel}
                        </button>
                      ))}
                    </fieldset>
                  </div>

                  <div className="right-inspector__row right-inspector__row--stack">
                    <label className="right-inspector__field">
                      <span className="right-inspector__field-label">泳道名称</span>
                      <input
                        type="text"
                        className="drawer__input"
                        aria-label="时间线分组名称"
                        placeholder="例如：本周专题"
                        value={laneDraft}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setLaneDraft(nextVal);
                          onUpdateTimelineLane(node.id, nextVal);
                        }}
                      />
                    </label>
                  </div>

                  <form className="right-inspector__subform" onSubmit={handleSubmitTimelineTask}>
                    <input
                      type="text"
                      className="drawer__input"
                      aria-label="快速添加时间线任务"
                      placeholder="输入新任务标题…"
                      value={timelineTaskDraft}
                      onChange={(e) => setTimelineTaskDraft(e.target.value)}
                    />
                    <div className="right-inspector__subform-actions">
                      <button
                        type="submit"
                        className="drawer__btn-ghost"
                        disabled={timelineTaskDraft.trim().length === 0}
                      >
                        + 添加任务
                      </button>
                    </div>
                  </form>
                </>
              ) : null}

              {isMobile && onStartConnect ? (
                <div className="right-inspector__row right-inspector__row--action-mobile">
                  <button
                    type="button"
                    className="right-inspector__connect-btn"
                    data-panel-connect-btn="true"
                    onClick={() => {
                      flushAllDrafts();
                      onStartConnect(node.id);
                    }}
                  >
                    <span>连线到其他卡片</span>
                    <span aria-hidden="true">›</span>
                  </button>
                </div>
              ) : null}

              <div className="unified-panel__settings-foot">
                <button
                  type="button"
                  className="right-inspector__delete-btn"
                  data-inspector-delete="true"
                  onClick={() => onDeleteNode(node.id)}
                >
                  删除卡片
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom Sticky Bar (ONLY on Detail Tab): Mobile Edit Bar / Touch Selection Inline Bar / Follow-Up Composer */}
      {effectiveTab === "detail" ? (
        <div className="unified-panel__foot">
          {showMobileEditFooter ? (
            <div className="unified-panel__mobile-edit-foot" data-mobile-edit-footer="true">
              <button
                type="button"
                className="unified-panel__mobile-done-btn"
                data-mobile-edit-done="true"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  flushAllDrafts();
                  onChangeDetailEditing("none");
                }}
              >
                完成
              </button>

              {detailEditing === "user" ? (
                <div className="note__ask-wrap unified-panel__mobile-ask-wrap">
                  {emptyHintVisible ? (
                    <div className="note__ask-toast" role="status" data-ask-empty-hint="true">
                      先写点内容
                    </div>
                  ) : demoHintVisible ? (
                    <div className="note__ask-toast" role="status" data-ask-demo-hint="true">
                      <span>正在用演示模型 · </span>
                      <button
                        type="button"
                        className="note__ask-toast-link"
                        onPointerDown={(e) => e.preventDefault()}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => onOpenModelSettings?.()}
                      >
                        去设置
                      </button>
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className={`ask-ai-btn unified-panel__mobile-ask-btn ${askButtonVariant}`}
                    data-panel-ask-ai-btn={node.id}
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handlePanelAskAi()}
                  >
                    <span>{askButtonLabel}</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : showMobileSelectionBar ? (
            <div
              className="unified-panel__mobile-selbar"
              role="toolbar"
              aria-label="划词操作"
              data-mobile-selection-bar="true"
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
            >
              <button
                type="button"
                className="unified-panel__mobile-selbar-btn"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setLocalTouchSelectionActive(false);
                  onSelectionBarAction?.("branch");
                }}
              >
                追问分支
              </button>
              <button
                type="button"
                className="unified-panel__mobile-selbar-btn"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setLocalTouchSelectionActive(false);
                  onSelectionBarAction?.("new");
                }}
              >
                另开问题
              </button>
              <button
                type="button"
                className="unified-panel__mobile-selbar-btn"
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setLocalTouchSelectionActive(false);
                  onSelectionBarAction?.("todo");
                }}
              >
                转待办
              </button>
            </div>
          ) : (
            <div
              className="unified-panel__composer"
              data-brainstorm-followup={brainstormSessionActive ? "true" : undefined}
            >
              <textarea
                ref={followUpInputRef}
                className="unified-panel__input"
                aria-label="追问输入框"
                data-followup-input="true"
                rows={1}
                placeholder={
                  brainstormSessionActive
                    ? "围绕它继续聊…"
                    : isMobile
                      ? "追问…"
                      : "追问，生成一张子卡片…"
                }
                value={followUpText}
                onFocus={(e) => {
                  if (isMobile) {
                    if (effectiveSheetSnapRef.current === "half") {
                      setSheetSnap("full");
                    }
                    if (typeof e.currentTarget.scrollIntoView === "function") {
                      e.currentTarget.scrollIntoView({ block: "nearest" });
                    }
                  }
                }}
                onChange={(e) => handleFollowUpChange(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
                  // Designer §3.3: ⌘J / Ctrl+J is explicitly disabled inside the follow-up composer!
                  if (
                    (e.metaKey || e.ctrlKey) &&
                    !e.altKey &&
                    !e.shiftKey &&
                    e.key.toLowerCase() === "j"
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  if (e.repeat) return;
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSubmitFollowUp();
                    return;
                  }
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    e.currentTarget.blur();
                  }
                }}
              />
              <button
                type="button"
                className="unified-panel__send-btn"
                data-followup-send-btn="true"
                aria-label={
                  isMobile
                    ? isStreaming
                      ? "生成中"
                      : brainstormSessionActive
                        ? "围绕它继续聊"
                        : "发送追问"
                    : brainstormSessionActive
                      ? "围绕它继续聊"
                      : undefined
                }
                disabled={
                  brainstormSessionActive ? false : isStreaming || followUpText.trim().length === 0
                }
                onClick={handleSubmitFollowUp}
              >
                {isMobile
                  ? isStreaming
                    ? "…"
                    : "↑"
                  : isStreaming
                    ? "生成中…"
                    : brainstormSessionActive
                      ? "围绕它继续聊"
                      : "发送 ⌘↵"}
              </button>
            </div>
          )}
        </div>
      ) : null}

      {/* Mobile Bottom Action Sheet for Panel ··· Menu (portaled to document.body to escape aside stacking context) */}
      {isMobile && menuOpen && !inert
        ? (() => {
            const actionSheet = (
              <div
                className="mobile-action-sheet-layer"
                data-mobile-action-sheet="panel-menu"
                data-ui-overlay="true"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="mobile-action-sheet__scrim"
                  aria-label="关闭菜单"
                  tabIndex={-1}
                  onClick={() => setMenuOpen(false)}
                />
                <div className="mobile-action-sheet" role="menu" aria-label="卡片操作菜单">
                  {subtreeChildCount > 0 && onToggleSubtree ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="mobile-action-sheet__item"
                      data-mobile-menu-subtree-toggle={node.id}
                      onClick={() => {
                        setMenuOpen(false);
                        onToggleSubtree(node.id);
                      }}
                    >
                      <span>{subtreeCollapsed ? "展开分支" : "收起分支"}</span>
                      <span className="mobile-action-sheet__badge">
                        {subtreeCollapsed
                          ? `${subtreeDescendantCount > 0 ? subtreeDescendantCount : subtreeHiddenDescendantCount > 0 ? subtreeHiddenDescendantCount : subtreeChildCount} 个`
                          : `${subtreeDescendantCount > 0 ? subtreeDescendantCount : subtreeChildCount} 个`}
                      </span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-action-sheet__item"
                    onClick={() => {
                      setMenuOpen(false);
                      onLocateCard(node.id);
                    }}
                  >
                    定位原卡片
                  </button>
                  {onStartConnect ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="mobile-action-sheet__item"
                      onClick={() => {
                        setMenuOpen(false);
                        flushAllDrafts();
                        onStartConnect(node.id);
                      }}
                    >
                      连线到其他卡片
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-action-sheet__item"
                    onClick={() => {
                      setMenuOpen(false);
                      onToggleRoot(node.id);
                    }}
                  >
                    {node.isRoot ? "取消根节点" : "设为根节点"}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-action-sheet__item"
                    onClick={() => void handleCopyMarkdown()}
                  >
                    {copied ? "已复制" : "复制 Markdown"}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-action-sheet__item"
                    onClick={() => {
                      setMenuOpen(false);
                      onDeleteNode(node.id);
                    }}
                  >
                    删除卡片
                  </button>
                  <div className="mobile-action-sheet__gap" aria-hidden="true" />
                  <button
                    type="button"
                    className="mobile-action-sheet__cancel"
                    onClick={() => setMenuOpen(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            );
            return typeof document !== "undefined"
              ? createPortal(actionSheet, document.body)
              : actionSheet;
          })()
        : null}
    </aside>
  );
});
