import type {
  BrainstormAppliedSummary,
  BrainstormDiffEntry,
  CanvasNode,
  ChatMessage,
} from "@adhd-brainstorm/shared";
import {
  Fragment,
  type MutableRefObject,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AvailableModelOption } from "./AiBranchCard.js";
import { CardKindGlyph } from "./CardKindGlyph.js";
import { SafeMarkdown } from "./SafeMarkdown.js";

export interface BrainstormLiveStreamState {
  readonly turnId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly userContent: string;
  readonly userReferencedNodeIds: readonly string[];
  readonly chatText: string;
  readonly appliedOpsCount: number;
  readonly totalOpsSeen: number;
  readonly status: "streaming" | "error" | "aborted";
  readonly errorMessage?: string;
  readonly summary: BrainstormAppliedSummary | null;
}

export interface BrainstormFailedTurnInfo {
  readonly assistantMessageId: string;
  readonly userContent: string;
  readonly referencedNodeIds: readonly string[];
  readonly errorMessage?: string;
  readonly partialCompleted: boolean;
}

export interface BrainstormChatPanelProps {
  readonly workspaceId: string;
  readonly nodes: readonly CanvasNode[];
  readonly messages: readonly ChatMessage[];
  readonly streamingState: BrainstormLiveStreamState | null;
  readonly failedTurnByMessageId?: Readonly<Record<string, BrainstormFailedTurnInfo>>;
  readonly selectedNode: CanvasNode | null;
  readonly pinnedFocusNodeId: string | null;
  readonly onPinFocusNode?: (nodeId: string) => void;
  readonly onClearFocusNode: () => void;
  readonly isViewingHistoricalThread?: boolean;
  readonly onReturnToLatestThread?: () => void;
  readonly availableModels: readonly AvailableModelOption[];
  readonly selectedProfileId: string | null;
  readonly selectedModel: string | null;
  readonly onSelectModel: (profileId: string, model: string) => void;
  readonly onOpenModelSettings: () => void;
  readonly draftText: string;
  readonly onDraftChange: (text: string) => void;
  readonly referencedNodeIds: readonly string[];
  readonly onReferencedNodeIdsChange: (ids: readonly string[]) => void;
  readonly savedScrollTopRef?: MutableRefObject<Map<string, number>>;
  readonly autoFocusSeq?: number;
  readonly isMobile: boolean;
  readonly compactMobileMode: boolean;
  readonly inert?: boolean;
  readonly nodeIdRemap?: ReadonlyMap<string, string>;
  readonly canUndoMessage: (chatMessageId: string) => boolean;
  readonly getUndoDisabledTitle?: (chatMessageId: string) => string | undefined;
  readonly canRedoMessage: (chatMessageId: string) => boolean;
  readonly getRedoDisabledTitle?: (chatMessageId: string) => string | undefined;
  readonly onSendMessage: (text: string, referencedNodeIds: readonly string[]) => boolean;
  readonly onStopStreaming: () => void;
  readonly onRetryTurn: (
    userContent: string,
    referencedNodeIds: readonly string[],
    failedMessageId?: string,
  ) => void;
  readonly onUndoMessage: (chatMessageId: string) => void;
  readonly onRedoMessage: (chatMessageId: string) => void;
  readonly onLocateNode: (nodeId: string) => void;
  readonly onLocateNodes: (nodeIds: readonly string[]) => void;
  readonly onOpenCard: (nodeId: string) => void;
  readonly onMentionOpenChange?: (open: boolean) => void;
  readonly mentionCloseSignal?: number;
  readonly onEditableFocusChange?: (focused: boolean) => void;
  readonly onBodyPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
}

const MAX_RECEIPT_COLLAPSED_ROWS = 5;
const MAX_MENTION_CANDIDATES = 6;

const EMPTY_CANVAS_CHIPS: readonly string[] = [
  "把脑子里的想法都倒出来",
  "帮我拆解一个目标",
  "用思维导图梳理一个主题",
];

const POPULATED_CANVAS_CHIPS: readonly string[] = [
  "把脑子里的想法都倒出来",
  "帮我拆解一个目标",
  "整理这张画布上已有的笔记",
];

interface ActiveMentionTrigger {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly query: string;
}

export function getNodeDisplayTitle(node: CanvasNode): string {
  const trimmed = node.title.trim();
  if (trimmed.length > 0) return trimmed;
  if (node.kind === "table") return "未命名表格";
  if (node.kind === "timeline_task") return "未命名时间线";
  return "自由笔记";
}

function resolveCurrentNodeId(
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

function parseAppliedSummary(summaryJson: string | null): BrainstormAppliedSummary | null {
  if (!summaryJson) return null;
  try {
    const parsed = JSON.parse(summaryJson) as Partial<BrainstormAppliedSummary>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return {
      createdNodes: typeof parsed.createdNodes === "number" ? parsed.createdNodes : 0,
      updatedNodes: typeof parsed.updatedNodes === "number" ? parsed.updatedNodes : 0,
      deletedNodes: typeof parsed.deletedNodes === "number" ? parsed.deletedNodes : 0,
      createdEdges: typeof parsed.createdEdges === "number" ? parsed.createdEdges : 0,
      deletedEdges: typeof parsed.deletedEdges === "number" ? parsed.deletedEdges : 0,
      skippedOps: typeof parsed.skippedOps === "number" ? parsed.skippedOps : 0,
      entries: Array.isArray(parsed.entries) ? (parsed.entries as BrainstormDiffEntry[]) : [],
      affectedNodeIds: Array.isArray(parsed.affectedNodeIds)
        ? (parsed.affectedNodeIds as string[])
        : [],
      skipped: Array.isArray(parsed.skipped) ? parsed.skipped : [],
      ...(parsed.undone === true ? { undone: true } : {}),
      ...(typeof parsed.partialUndoSkippedCount === "number"
        ? { partialUndoSkippedCount: parsed.partialUndoSkippedCount }
        : {}),
    };
  } catch {
    return null;
  }
}

function formatReceiptStats(summary: BrainstormAppliedSummary): string {
  const parts: string[] = [];
  if (summary.createdNodes > 0) parts.push(`+${summary.createdNodes} 节点`);
  if (summary.createdEdges > 0) parts.push(`+${summary.createdEdges} 连线`);
  if (summary.updatedNodes > 0) parts.push(`↻${summary.updatedNodes}`);
  if (summary.deletedNodes > 0) parts.push(`−${summary.deletedNodes} 节点`);
  if (summary.deletedEdges > 0) parts.push(`−${summary.deletedEdges} 连线`);
  return parts.join(" · ");
}

function hasReceiptChanges(
  summary: BrainstormAppliedSummary | null,
): summary is BrainstormAppliedSummary {
  if (!summary) return false;
  return (
    summary.entries.length > 0 ||
    summary.createdNodes > 0 ||
    summary.updatedNodes > 0 ||
    summary.deletedNodes > 0 ||
    summary.createdEdges > 0 ||
    summary.deletedEdges > 0
  );
}

const ASCII_EMAIL_PREFIX_RE = /[A-Za-z0-9._+-]/;
const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_]/;

export function detectMentionTrigger(text: string, caret: number): ActiveMentionTrigger | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const prefix = text.slice(0, safeCaret);
  const atIndex = prefix.lastIndexOf("@");
  if (atIndex < 0) return null;
  if (atIndex > 0) {
    const prevChar = prefix[atIndex - 1] ?? "";
    // Only block `@` when preceded by ASCII email/identifier characters; allow immediate CJK/punctuation trigger
    if (ASCII_EMAIL_PREFIX_RE.test(prevChar)) {
      return null;
    }
  }
  const query = prefix.slice(atIndex + 1);
  if (/[\s\r\n]/.test(query)) {
    return null;
  }
  return {
    startIndex: atIndex,
    endIndex: safeCaret,
    query,
  };
}

function findValidMentionTokenIndex(text: string, token: string, fromIndex = 0): number {
  let cursor = fromIndex;
  const endsWithAsciiWord =
    token.length > 1 && ASCII_WORD_CHAR_RE.test(token[token.length - 1] ?? "");
  while (cursor < text.length) {
    const idx = text.indexOf(token, cursor);
    if (idx < 0) return -1;
    const prevChar = idx > 0 ? (text[idx - 1] ?? "") : "";
    const afterIdx = idx + token.length;
    const nextChar = afterIdx < text.length ? (text[afterIdx] ?? "") : "";
    const validPrefix = idx === 0 || !ASCII_EMAIL_PREFIX_RE.test(prevChar);
    const validSuffix =
      !endsWithAsciiWord || nextChar.length === 0 || !ASCII_WORD_CHAR_RE.test(nextChar);
    if (validPrefix && validSuffix) {
      return idx;
    }
    cursor = idx + 1;
  }
  return -1;
}

function isImeComposingKeyboardEvent(
  e: ReactKeyboardEvent<HTMLTextAreaElement>,
  composingRef: MutableRefObject<boolean>,
  lastCompositionEndAtRef: MutableRefObject<number>,
): boolean {
  const recentlyEndedComposition =
    lastCompositionEndAtRef.current > 0 && performance.now() - lastCompositionEndAtRef.current < 50;
  return Boolean(
    composingRef.current ||
      recentlyEndedComposition ||
      e.nativeEvent.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent.keyCode === 229,
  );
}

function renderUserContentWithMentions(
  content: string,
  referencedNodeIds: readonly string[],
  nodeById: ReadonlyMap<string, CanvasNode>,
  remap: ReadonlyMap<string, string> | undefined,
  onLocateNode: (nodeId: string) => void,
): ReactNode {
  interface ResolvedMentionRef {
    readonly token: string;
    readonly nodeId: string;
    readonly title: string;
  }

  const uniqueRefs: ResolvedMentionRef[] = [];
  const seenNodeIds = new Set<string>();
  const tokenQueues = new Map<string, ResolvedMentionRef[]>();
  const fallbackRefByToken = new Map<string, ResolvedMentionRef>();
  const uniqueTokens: string[] = [];

  for (const rawId of referencedNodeIds) {
    const resolvedId = resolveCurrentNodeId(rawId, remap);
    if (seenNodeIds.has(resolvedId)) continue;
    const node = nodeById.get(resolvedId);
    if (!node) continue;
    seenNodeIds.add(resolvedId);
    const title = getNodeDisplayTitle(node);
    const token = `@${title}`;
    const ref: ResolvedMentionRef = { token, nodeId: resolvedId, title };
    uniqueRefs.push(ref);
    const queue = tokenQueues.get(token);
    if (queue) {
      queue.push(ref);
    } else {
      tokenQueues.set(token, [ref]);
      fallbackRefByToken.set(token, ref);
      uniqueTokens.push(token);
    }
  }

  if (uniqueRefs.length === 0) {
    return content;
  }

  // Sort longest token first so overlapping titles match greedily at the same index
  uniqueTokens.sort((a, b) => b.length - a.length);

  const pieces: ReactNode[] = [];
  const matchedNodeIds = new Set<string>();
  let cursor = 0;
  let keySeq = 0;

  while (cursor < content.length) {
    let bestMatch: {
      readonly index: number;
      readonly token: string;
    } | null = null;
    for (const token of uniqueTokens) {
      const idx = findValidMentionTokenIndex(content, token, cursor);
      if (idx >= 0 && (!bestMatch || idx < bestMatch.index)) {
        bestMatch = { index: idx, token };
      }
    }
    if (!bestMatch) {
      pieces.push(<Fragment key={`txt-${keySeq++}`}>{content.slice(cursor)}</Fragment>);
      break;
    }
    if (bestMatch.index > cursor) {
      pieces.push(
        <Fragment key={`txt-${keySeq++}`}>{content.slice(cursor, bestMatch.index)}</Fragment>,
      );
    }
    const queue = tokenQueues.get(bestMatch.token);
    const matchedRef =
      (queue && queue.length > 0 ? queue.shift() : undefined) ??
      fallbackRefByToken.get(bestMatch.token);
    if (matchedRef) {
      matchedNodeIds.add(matchedRef.nodeId);
      pieces.push(
        <button
          key={`mention-${keySeq++}`}
          type="button"
          className="chat-mention-pill"
          data-mention-node-id={matchedRef.nodeId}
          onClick={() => onLocateNode(matchedRef.nodeId)}
        >
          @{matchedRef.title}
        </button>,
      );
    }
    cursor = bestMatch.index + bestMatch.token.length;
  }

  // Render clickable fallback @<currentTitle> chips for any valid active referencedNodeIds
  // that did not match inline (e.g. node was later renamed after the message was sent).
  const unmatchedRefs = uniqueRefs.filter((ref) => !matchedNodeIds.has(ref.nodeId));
  if (unmatchedRefs.length === 0) {
    return pieces;
  }

  return (
    <>
      {pieces}
      <div className="chat-msg__fallback-mentions" data-chat-fallback-mentions="true">
        {unmatchedRefs.map((ref) => (
          <button
            key={`fallback-mention-${ref.nodeId}`}
            type="button"
            className="chat-mention-pill chat-mention-pill--fallback"
            data-mention-node-id={ref.nodeId}
            data-mention-fallback="true"
            onClick={() => onLocateNode(ref.nodeId)}
          >
            @{ref.title}
          </button>
        ))}
      </div>
    </>
  );
}

export const BrainstormChatPanel = memo(function BrainstormChatPanel({
  workspaceId,
  nodes,
  messages,
  streamingState,
  failedTurnByMessageId,
  selectedNode,
  pinnedFocusNodeId,
  onPinFocusNode,
  onClearFocusNode,
  isViewingHistoricalThread = false,
  onReturnToLatestThread,
  availableModels,
  selectedProfileId,
  selectedModel,
  onSelectModel,
  onOpenModelSettings,
  draftText,
  onDraftChange,
  referencedNodeIds,
  onReferencedNodeIdsChange,
  savedScrollTopRef,
  autoFocusSeq = 0,
  isMobile,
  compactMobileMode,
  inert = false,
  nodeIdRemap,
  canUndoMessage,
  getUndoDisabledTitle,
  canRedoMessage,
  getRedoDisabledTitle,
  onSendMessage,
  onStopStreaming,
  onRetryTurn,
  onUndoMessage,
  onRedoMessage,
  onLocateNode,
  onLocateNodes,
  onOpenCard,
  onMentionOpenChange,
  mentionCloseSignal = 0,
  onEditableFocusChange,
  onBodyPointerDown,
}: BrainstormChatPanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inputBoxRef = useRef<HTMLDivElement | null>(null);
  const mentionMenuRef = useRef<HTMLDivElement | null>(null);
  const modelMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const lastCompositionEndAtRef = useRef<number>(0);
  const lastAutoFocusSeqRef = useRef<number>(0);
  const lastMentionCloseSignalRef = useRef<number>(mentionCloseSignal);
  const prevDraftTextRef = useRef<string>(draftText);
  const stickyBottomRef = useRef<boolean>(true);
  const trackedMentionsByWsRef = useRef<
    Map<string, Array<{ readonly id: string; readonly token: string }>>
  >(new Map());

  const [expandedReceipts, setExpandedReceipts] = useState<Readonly<Record<string, boolean>>>({});
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [mentionTrigger, setMentionTrigger] = useState<ActiveMentionTrigger | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [mentionAnchorRect, setMentionAnchorRect] = useState<{
    readonly left: number;
    readonly bottom: number;
    readonly width: number;
    readonly maxHeight: number;
  } | null>(null);

  const activeNodes = useMemo(() => nodes.filter((n) => n.deletedAt === null), [nodes]);

  const nodeById = useMemo(() => {
    const map = new Map<string, CanvasNode>();
    for (const node of activeNodes) {
      map.set(node.id, node);
    }
    return map;
  }, [activeNodes]);

  const mentionCandidates = useMemo(() => {
    if (!mentionTrigger) return [];
    const q = mentionTrigger.query.trim().toLowerCase();
    const sorted = [...activeNodes].sort((a, b) => b.updatedAt - a.updatedAt);
    const filtered =
      q.length === 0
        ? sorted
        : sorted.filter((n) => getNodeDisplayTitle(n).toLowerCase().includes(q));
    return filtered.slice(0, MAX_MENTION_CANDIDATES);
  }, [activeNodes, mentionTrigger]);

  const mentionMenuVisible = !inert && mentionTrigger !== null && mentionCandidates.length > 0;

  // Report mention popover state to parent (for Android back-nav Tier 1 LIFO)
  useEffect(() => {
    onMentionOpenChange?.(mentionMenuVisible);
    return () => {
      onMentionOpenChange?.(false);
    };
  }, [mentionMenuVisible, onMentionOpenChange]);

  // Close overlays immediately when panel becomes inert (e.g. AuthGateModal visible) or workspace changes
  useEffect(() => {
    if (inert) {
      setMentionTrigger(null);
      setModelMenuOpen(false);
    }
  }, [inert]);

  useEffect(() => {
    void workspaceId;
    setMentionTrigger(null);
    setModelMenuOpen(false);
  }, [workspaceId]);

  // Auto-close @ mention menu when draftText changes and no longer contains the active trigger token
  useEffect(() => {
    if (prevDraftTextRef.current === draftText) return;
    prevDraftTextRef.current = draftText;
    if (!mentionTrigger) return;
    const slice = draftText.slice(mentionTrigger.startIndex, mentionTrigger.endIndex);
    if (slice !== `@${mentionTrigger.query}`) {
      setMentionTrigger(null);
    }
  }, [draftText, mentionTrigger]);

  // Programmatic close trigger for @ mention menu (Android hardware back button)
  useEffect(() => {
    if (mentionCloseSignal !== lastMentionCloseSignalRef.current) {
      lastMentionCloseSignalRef.current = mentionCloseSignal;
      setMentionTrigger(null);
    }
  }, [mentionCloseSignal]);

  // Keep mention active index within candidate bounds
  useEffect(() => {
    setMentionActiveIdx((prev) => {
      if (mentionCandidates.length === 0) return 0;
      return Math.max(0, Math.min(prev, mentionCandidates.length - 1));
    });
  }, [mentionCandidates.length]);

  // Measure anchor rect & dynamic maxHeight for portaled @ mention popover using visualViewport
  const refreshMentionAnchorRect = useCallback(() => {
    const box = inputBoxRef.current;
    if (!box || typeof window === "undefined") return;
    const rect = box.getBoundingClientRect();
    const vv = window.visualViewport;
    const vvTop = vv?.offsetTop ?? 0;
    const vvLeft = vv?.offsetLeft ?? 0;
    const vvHeight = vv?.height ?? (window.innerHeight || 900);
    const vvWidth = vv?.width ?? (window.innerWidth || 1440);
    const layoutH = window.innerHeight || vvHeight;
    const width = rect.width > 0 ? Math.min(rect.width, vvWidth - 24) : Math.min(340, vvWidth - 24);
    const minLeft = vvLeft + 12;
    const maxLeft = Math.max(minLeft, vvLeft + vvWidth - width - 12);
    const left = rect.width > 0 ? Math.max(minLeft, Math.min(rect.left, maxLeft)) : maxLeft;
    const effectiveTop = rect.top > 0 ? rect.top : vvTop + vvHeight - 88;
    const topSafeInset = vvTop + 12;
    const bottom = Math.max(12, layoutH - effectiveTop + 8);
    const availableAbove = effectiveTop - topSafeInset - 8;
    const maxHeight = Math.max(48, Math.min(240, availableAbove));
    setMentionAnchorRect({ left, bottom, width, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!mentionMenuVisible) return;
    void draftText;
    void compactMobileMode;
    refreshMentionAnchorRect();
    if (typeof window === "undefined") return;
    const vv = window.visualViewport;
    let pendingRafId: number | null = null;
    const scheduleRefresh = () => {
      refreshMentionAnchorRect();
      if (typeof window.requestAnimationFrame === "function") {
        if (pendingRafId !== null) {
          window.cancelAnimationFrame(pendingRafId);
        }
        pendingRafId = window.requestAnimationFrame(() => {
          pendingRafId = null;
          refreshMentionAnchorRect();
        });
      }
    };
    window.addEventListener("resize", scheduleRefresh);
    vv?.addEventListener("resize", scheduleRefresh);
    vv?.addEventListener("scroll", scheduleRefresh);

    const panelEl = inputBoxRef.current?.closest<HTMLElement>(".unified-panel") ?? null;
    const onPanelTransitionEnd = (e: TransitionEvent) => {
      if (
        e.target === panelEl &&
        (!e.propertyName ||
          e.propertyName === "height" ||
          e.propertyName === "max-height" ||
          e.propertyName === "transform")
      ) {
        scheduleRefresh();
      }
    };
    panelEl?.addEventListener("transitionend", onPanelTransitionEnd);

    let mo: MutationObserver | null = null;
    if (panelEl && typeof MutationObserver !== "undefined") {
      mo = new MutationObserver(() => {
        if (panelEl.classList.contains("is-sheet-dragging")) {
          setMentionTrigger(null);
        } else {
          scheduleRefresh();
        }
      });
      mo.observe(panelEl, { attributes: true, attributeFilter: ["class"] });
    }

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        refreshMentionAnchorRect();
      });
      if (inputBoxRef.current) ro.observe(inputBoxRef.current);
      if (textareaRef.current) ro.observe(textareaRef.current);
    }
    return () => {
      if (pendingRafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(pendingRafId);
        pendingRafId = null;
      }
      window.removeEventListener("resize", scheduleRefresh);
      vv?.removeEventListener("resize", scheduleRefresh);
      vv?.removeEventListener("scroll", scheduleRefresh);
      panelEl?.removeEventListener("transitionend", onPanelTransitionEnd);
      mo?.disconnect();
      ro?.disconnect();
    };
  }, [compactMobileMode, draftText, mentionMenuVisible, refreshMentionAnchorRect]);

  // Close @ mention menu on outside pointerdown (capture phase) or Escape (capture phase, keeping focus & panel open)
  useEffect(() => {
    if (!mentionMenuVisible || inert) return;
    const onOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (mentionMenuRef.current?.contains(target) || inputBoxRef.current?.contains(target)) {
        return;
      }
      setMentionTrigger(null);
    };
    const onEscapeKeyDown = (e: KeyboardEvent) => {
      if (composingRef.current || e.isComposing || e.keyCode === 229) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMentionTrigger(null);
      }
    };
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    window.addEventListener("keydown", onEscapeKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onOutsidePointerDown, true);
      window.removeEventListener("keydown", onEscapeKeyDown, true);
    };
  }, [inert, mentionMenuVisible]);

  // Close model dropdown on outside pointerdown or Escape
  useEffect(() => {
    if (!modelMenuOpen || inert) return;
    const onOutside = (e: PointerEvent) => {
      if (
        modelMenuWrapRef.current &&
        e.target instanceof Node &&
        !modelMenuWrapRef.current.contains(e.target)
      ) {
        setModelMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (composingRef.current || e.isComposing || e.keyCode === 229) {
        return;
      }
      if (e.key === "Escape") {
        e.stopPropagation();
        setModelMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [inert, modelMenuOpen]);

  // Auto-focus textarea when opening chat or entering new workspace
  useEffect(() => {
    if (inert || autoFocusSeq === 0 || autoFocusSeq === lastAutoFocusSeqRef.current) {
      return;
    }
    lastAutoFocusSeqRef.current = autoFocusSeq;
    const el = textareaRef.current;
    if (el) {
      el.focus();
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // Ignore selection errors in non-interactive test environments
      }
    }
  }, [autoFocusSeq, inert]);

  // Restore saved scrollTop when returning to chat view (e.g. ‹ 对话)
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || compactMobileMode) return;
    const saved = savedScrollTopRef?.current.get(workspaceId);
    if (saved !== undefined) {
      el.scrollTop = saved;
      stickyBottomRef.current = el.scrollHeight - saved - el.clientHeight <= 36;
    } else {
      el.scrollTop = el.scrollHeight;
      stickyBottomRef.current = true;
    }
  }, [compactMobileMode, savedScrollTopRef, workspaceId]);

  // Auto-scroll to bottom when new messages or streaming text arrive if user was near bottom
  const streamTextLen = streamingState?.chatText.length ?? 0;
  const streamOpsLen = streamingState?.appliedOpsCount ?? 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || compactMobileMode || !stickyBottomRef.current) return;
    if (messages.length + streamTextLen + streamOpsLen < 0) return;
    el.scrollTop = el.scrollHeight;
    savedScrollTopRef?.current.set(workspaceId, el.scrollTop);
  }, [
    compactMobileMode,
    messages.length,
    savedScrollTopRef,
    streamOpsLen,
    streamTextLen,
    workspaceId,
  ]);

  // Auto-resize textarea cleanly (clamped tightly in mobile compact keyboard mode)
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || draftText.length < 0) return;
    el.style.height = "auto";
    const maxPx = compactMobileMode ? 68 : isMobile ? 120 : 196;
    const nextH = Math.min(maxPx, Math.max(isMobile ? 44 : 48, el.scrollHeight));
    el.style.height = `${nextH}px`;
  }, [compactMobileMode, draftText, isMobile]);

  const isStreaming = streamingState?.status === "streaming";

  // Effective focus node: pinned focus > selectedNode > last referenced node > root node
  const effectiveFocusNode = useMemo<CanvasNode | null>(() => {
    if (pinnedFocusNodeId) {
      const pinned = nodeById.get(resolveCurrentNodeId(pinnedFocusNodeId, nodeIdRemap));
      if (pinned) return pinned;
    }
    if (selectedNode && selectedNode.deletedAt === null) {
      return selectedNode;
    }
    for (let i = referencedNodeIds.length - 1; i >= 0; i -= 1) {
      const refId = referencedNodeIds[i];
      if (!refId) continue;
      const found = nodeById.get(resolveCurrentNodeId(refId, nodeIdRemap));
      if (found) return found;
    }
    const root = activeNodes.find((n) => n.isRoot);
    return root ?? activeNodes[0] ?? null;
  }, [activeNodes, nodeById, nodeIdRemap, pinnedFocusNodeId, referencedNodeIds, selectedNode]);

  const activeModelOption = useMemo(() => {
    if (availableModels.length === 0) return null;
    return (
      availableModels.find(
        (m) =>
          (selectedProfileId ? m.profileId === selectedProfileId : true) &&
          (selectedModel ? m.model === selectedModel : true),
      ) ??
      availableModels[0] ??
      null
    );
  }, [availableModels, selectedModel, selectedProfileId]);

  const recordTrackedMention = useCallback(
    (nodeId: string, token: string) => {
      const existing = trackedMentionsByWsRef.current.get(workspaceId) ?? [];
      if (!existing.some((entry) => entry.id === nodeId && entry.token === token)) {
        trackedMentionsByWsRef.current.set(workspaceId, [...existing, { id: nodeId, token }]);
      }
    },
    [workspaceId],
  );

  const insertMentionCandidate = useCallback(
    (node: CanvasNode) => {
      const title = getNodeDisplayTitle(node);
      const tokenNoSpace = `@${title}`;
      const token = `${tokenNoSpace} `;
      const el = textareaRef.current;
      let nextText: string;
      let nextCaret: number;

      if (mentionTrigger) {
        nextText =
          draftText.slice(0, mentionTrigger.startIndex) +
          token +
          draftText.slice(mentionTrigger.endIndex);
        nextCaret = mentionTrigger.startIndex + token.length;
      } else {
        const caret = el ? (el.selectionStart ?? draftText.length) : draftText.length;
        const prefix = draftText.slice(0, caret);
        const suffix = draftText.slice(caret);
        const needsSpace = prefix.length > 0 && !/\s$/.test(prefix);
        const insertion = `${needsSpace ? " " : ""}${token}`;
        nextText = prefix + insertion + suffix;
        nextCaret = prefix.length + insertion.length;
      }

      recordTrackedMention(node.id, tokenNoSpace);
      onDraftChange(nextText);
      if (!referencedNodeIds.includes(node.id)) {
        onReferencedNodeIdsChange([...referencedNodeIds, node.id]);
      }
      setMentionTrigger(null);
      setMentionActiveIdx(0);

      requestAnimationFrame(() => {
        const inputEl = textareaRef.current;
        if (inputEl) {
          inputEl.focus();
          try {
            inputEl.setSelectionRange(nextCaret, nextCaret);
          } catch {
            // Ignore in JSDOM
          }
        }
      });
    },
    [
      draftText,
      mentionTrigger,
      onDraftChange,
      onReferencedNodeIdsChange,
      recordTrackedMention,
      referencedNodeIds,
    ],
  );

  const handleQuoteSelectedNode = useCallback(() => {
    if (!selectedNode) return;
    setMentionTrigger(null);
    const title = getNodeDisplayTitle(selectedNode);
    const tokenNoSpace = `@${title}`;
    const el = textareaRef.current;
    const caret = el ? (el.selectionStart ?? draftText.length) : draftText.length;
    const prefix = draftText.slice(0, caret);
    const suffix = draftText.slice(caret);
    const needsSpace = prefix.length > 0 && !/\s$/.test(prefix);
    const insertion = `${needsSpace ? " " : ""}${tokenNoSpace} `;
    const nextText = prefix + insertion + suffix;
    const nextCaret = prefix.length + insertion.length;

    recordTrackedMention(selectedNode.id, tokenNoSpace);
    onDraftChange(nextText);
    if (!referencedNodeIds.includes(selectedNode.id)) {
      onReferencedNodeIdsChange([...referencedNodeIds, selectedNode.id]);
    }
    requestAnimationFrame(() => {
      const inputEl = textareaRef.current;
      if (inputEl) {
        inputEl.focus();
        try {
          inputEl.setSelectionRange(nextCaret, nextCaret);
        } catch {
          // Ignore in JSDOM
        }
      }
    });
  }, [
    draftText,
    onDraftChange,
    onReferencedNodeIdsChange,
    recordTrackedMention,
    referencedNodeIds,
    selectedNode,
  ]);

  const handleSubmit = useCallback(() => {
    if (inert || isStreaming) return;
    const trimmed = draftText.trim();
    if (trimmed.length === 0) return;

    // Collect referenced node IDs via span-masked working copy across all 3 passes so longer tokens
    // like "@AI 架构" mask their matched span with "\0" and NEVER also match shorter prefixes like "@AI".
    const matchedRefs: Array<{ readonly index: number; readonly id: string }> = [];
    const seen = new Set<string>();
    const tracked = trackedMentionsByWsRef.current.get(workspaceId) ?? [];
    const trackedTokenSet = new Set<string>();
    const trackedIdSet = new Set<string>(tracked.map((entry) => entry.id));
    let workingText = trimmed;
    const maskSpan = (src: string, start: number, len: number): string =>
      `${src.slice(0, start)}${"\0".repeat(len)}${src.slice(start + len)}`;

    // Pass 1: Explicit token-tracked mentions (stable longest-token-first preserves FIFO order for duplicate titles)
    const sortedTracked = [...tracked].sort((a, b) => b.token.length - a.token.length);
    for (const entry of sortedTracked) {
      const idx = findValidMentionTokenIndex(workingText, entry.token);
      if (idx >= 0) {
        workingText = maskSpan(workingText, idx, entry.token.length);
        trackedTokenSet.add(entry.token);
        const resolved = resolveCurrentNodeId(entry.id, nodeIdRemap);
        if (nodeById.has(resolved) && !seen.has(resolved)) {
          seen.add(resolved);
          matchedRefs.push({ index: idx, id: resolved });
        }
      }
    }

    // Pass 2: Preserve externally injected referencedNodeIds (e.g. from card follow-up handoff) when still valid
    const externalCandidates: Array<{ readonly resolved: string; readonly token: string }> = [];
    for (const id of referencedNodeIds) {
      if (trackedIdSet.has(id)) continue;
      const resolved = resolveCurrentNodeId(id, nodeIdRemap);
      const node = nodeById.get(resolved);
      if (!node || seen.has(resolved)) continue;
      externalCandidates.push({ resolved, token: `@${getNodeDisplayTitle(node)}` });
    }
    externalCandidates.sort((a, b) => b.token.length - a.token.length);
    for (const cand of externalCandidates) {
      if (seen.has(cand.resolved)) continue;
      const idx = findValidMentionTokenIndex(workingText, cand.token);
      if (idx >= 0) {
        workingText = maskSpan(workingText, idx, cand.token.length);
        trackedTokenSet.add(cand.token);
        seen.add(cand.resolved);
        matchedRefs.push({ index: idx, id: cand.resolved });
      }
    }

    // Pass 3: Match manually typed @<title> tokens longest-first against remaining unmasked spans
    const sortedByTitleLen = [...activeNodes].sort(
      (a, b) => getNodeDisplayTitle(b).length - getNodeDisplayTitle(a).length,
    );
    for (const node of sortedByTitleLen) {
      const token = `@${getNodeDisplayTitle(node)}`;
      if (trackedTokenSet.has(token) || seen.has(node.id)) continue;
      const idx = findValidMentionTokenIndex(workingText, token);
      if (idx >= 0) {
        workingText = maskSpan(workingText, idx, token.length);
        trackedTokenSet.add(token);
        seen.add(node.id);
        matchedRefs.push({ index: idx, id: node.id });
      }
    }

    matchedRefs.sort((a, b) => a.index - b.index);
    const finalRefs = matchedRefs.map((entry) => entry.id);

    const accepted = onSendMessage(trimmed, finalRefs);
    if (!accepted) {
      return;
    }

    trackedMentionsByWsRef.current.delete(workspaceId);
    setMentionTrigger(null);
    stickyBottomRef.current = true;
    onDraftChange("");
    onReferencedNodeIdsChange([]);

    // Designer §6: on mobile, keep keyboard focus on input for rapid continuous brainstorming
    if (isMobile) {
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [
    activeNodes,
    draftText,
    inert,
    isMobile,
    isStreaming,
    nodeById,
    nodeIdRemap,
    onDraftChange,
    onReferencedNodeIdsChange,
    onSendMessage,
    referencedNodeIds,
    workspaceId,
  ]);

  const handleInputChange = useCallback(
    (nextValue: string, selectionStart: number | null) => {
      onDraftChange(nextValue);
      const tracked = trackedMentionsByWsRef.current.get(workspaceId);
      if (tracked && tracked.length > 0) {
        const surviving = tracked.filter((entry) => nextValue.includes(entry.token));
        if (surviving.length !== tracked.length) {
          if (surviving.length > 0) {
            trackedMentionsByWsRef.current.set(workspaceId, surviving);
          } else {
            trackedMentionsByWsRef.current.delete(workspaceId);
          }
          const removedIds = new Set(
            tracked
              .filter((entry) => !surviving.some((s) => s.id === entry.id))
              .map((entry) => entry.id),
          );
          if (removedIds.size > 0) {
            onReferencedNodeIdsChange(referencedNodeIds.filter((id) => !removedIds.has(id)));
          }
        }
      }
      const trigger = detectMentionTrigger(nextValue, selectionStart ?? nextValue.length);
      setMentionTrigger(trigger);
      setMentionActiveIdx(0);
    },
    [onDraftChange, onReferencedNodeIdsChange, referencedNodeIds, workspaceId],
  );

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      // Strict IME composition guard (Designer §2.3 & §9 item 12 + Safari/WebKit <50ms compositionend guard)
      if (isImeComposingKeyboardEvent(e, composingRef, lastCompositionEndAtRef)) {
        return;
      }

      if (mentionMenuVisible) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          e.stopPropagation();
          setMentionActiveIdx((prev) => (prev + 1) % mentionCandidates.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          setMentionActiveIdx(
            (prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length,
          );
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          const picked = mentionCandidates[mentionActiveIdx] ?? mentionCandidates[0];
          if (picked) {
            e.preventDefault();
            e.stopPropagation();
            insertMentionCandidate(picked);
            return;
          }
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setMentionTrigger(null);
          return;
        }
      }

      if (e.key === "Enter" && !e.shiftKey) {
        // Plain Enter OR Cmd/Ctrl+Enter sends; Shift+Enter inserts newline
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          handleSubmit();
        }
      }
    },
    [handleSubmit, insertMentionCandidate, mentionActiveIdx, mentionCandidates, mentionMenuVisible],
  );

  const handleChipClick = useCallback(
    (chipText: string) => {
      onDraftChange(chipText);
      setMentionTrigger(null);
      const el = textareaRef.current;
      if (el) {
        el.focus();
        requestAnimationFrame(() => {
          const len = chipText.length;
          try {
            el.setSelectionRange(len, len);
          } catch {
            // Ignore
          }
        });
      }
    },
    [onDraftChange],
  );

  const renderReceiptCard = useCallback(
    (
      messageId: string,
      turnNumber: number,
      summary: BrainstormAppliedSummary,
      partialCompleted: boolean,
    ) => {
      const isUndone = summary.undone === true;
      const isExpanded = Boolean(expandedReceipts[messageId]);
      const visibleEntries = isExpanded
        ? summary.entries
        : summary.entries.slice(0, MAX_RECEIPT_COLLAPSED_ROWS);
      const hiddenCount = Math.max(0, summary.entries.length - visibleEntries.length);
      const statsText = formatReceiptStats(summary);

      const resolvedAffectedIds = summary.affectedNodeIds
        .map((id) => resolveCurrentNodeId(id, nodeIdRemap))
        .filter((id) => nodeById.has(id));

      const canUndo = !isUndone && !isStreaming && canUndoMessage(messageId);
      const canRedo = isUndone && !isStreaming && canRedoMessage(messageId);

      const headerSuffix = isUndone ? " · 已撤回" : partialCompleted ? " · 部分完成" : "";

      return (
        <div
          className={`chat-receipt ${isUndone ? "is-undone" : ""}`.trim()}
          data-chat-receipt={messageId}
          data-receipt-undone={isUndone ? "true" : "false"}
        >
          <div className="chat-receipt__head">
            <span className="chat-receipt__title">
              图谱 · 第 {turnNumber} 轮{headerSuffix}
            </span>
            {statsText ? <span className="chat-receipt__stats">{statsText}</span> : null}
          </div>

          {visibleEntries.length > 0 ? (
            <ul className="chat-receipt__list">
              {visibleEntries.map((entry, idx) => {
                const resolvedId = resolveCurrentNodeId(entry.nodeId, nodeIdRemap);
                const exists = !entry.deleted && nodeById.has(resolvedId);
                return (
                  <li key={`${messageId}-diff-${idx}`} className="chat-receipt__row">
                    <span className="chat-receipt__sym" aria-hidden="true">
                      {entry.symbol}
                    </span>
                    {entry.deleted ? (
                      <span className="chat-receipt__deleted" data-receipt-deleted="true">
                        {entry.description}
                      </span>
                    ) : exists ? (
                      <button
                        type="button"
                        className="chat-receipt__node-btn"
                        data-receipt-node-id={resolvedId}
                        onClick={() => onLocateNode(resolvedId)}
                      >
                        {entry.description}
                      </button>
                    ) : (
                      <span className="chat-receipt__plain">{entry.description}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}

          {hiddenCount > 0 ? (
            <button
              type="button"
              className="chat-receipt__more"
              data-receipt-expand={messageId}
              onClick={() => setExpandedReceipts((prev) => ({ ...prev, [messageId]: true }))}
            >
              还有 {hiddenCount} 项 ›
            </button>
          ) : isExpanded && summary.entries.length > MAX_RECEIPT_COLLAPSED_ROWS ? (
            <button
              type="button"
              className="chat-receipt__more"
              onClick={() => setExpandedReceipts((prev) => ({ ...prev, [messageId]: false }))}
            >
              收起
            </button>
          ) : null}

          {isUndone && (summary.partialUndoSkippedCount ?? 0) > 0 ? (
            <div className="chat-receipt__partial-note" data-receipt-partial-undo="true">
              部分撤回 · {summary.partialUndoSkippedCount} 项已被你修改
            </div>
          ) : null}

          <div className="chat-receipt__foot">
            <button
              type="button"
              className="chat-receipt__action"
              data-receipt-locate={messageId}
              disabled={resolvedAffectedIds.length === 0}
              onClick={() => onLocateNodes(resolvedAffectedIds)}
            >
              定位
            </button>
            {isUndone ? (
              <button
                type="button"
                className="chat-receipt__action"
                data-receipt-redo={messageId}
                disabled={!canRedo}
                title={
                  !canRedo
                    ? isStreaming
                      ? "生成中暂不可重做"
                      : (getRedoDisabledTitle?.(messageId) ?? "仅支持重做本次会话内已撤回的操作")
                    : undefined
                }
                onClick={() => onRedoMessage(messageId)}
              >
                重做
              </button>
            ) : (
              <button
                type="button"
                className="chat-receipt__action"
                data-receipt-undo={messageId}
                disabled={!canUndo}
                title={
                  !canUndo
                    ? isStreaming
                      ? "生成中暂不可撤回"
                      : (getUndoDisabledTitle?.(messageId) ?? "仅支持撤回本次会话内的操作")
                    : undefined
                }
                onClick={() => onUndoMessage(messageId)}
              >
                撤回本轮
              </button>
            )}
          </div>
        </div>
      );
    },
    [
      canRedoMessage,
      canUndoMessage,
      expandedReceipts,
      getRedoDisabledTitle,
      getUndoDisabledTitle,
      isStreaming,
      nodeById,
      nodeIdRemap,
      onLocateNode,
      onLocateNodes,
      onRedoMessage,
      onUndoMessage,
    ],
  );

  // Latest assistant reply for mobile soft-keyboard compact mode (max 3 lines)
  const latestAssistantReplyText = useMemo(() => {
    if (streamingState && streamingState.status === "streaming") {
      if (streamingState.appliedOpsCount > 0) {
        return `正在整理图谱… ${streamingState.appliedOpsCount}${
          streamingState.totalOpsSeen > streamingState.appliedOpsCount
            ? ` / ${streamingState.totalOpsSeen}`
            : ""
        }`;
      }
      return streamingState.chatText.trim() || "正在思考…";
    }
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m && m.role === "assistant" && m.content.trim().length > 0) {
        return m.content.trim();
      }
    }
    return "";
  }, [messages, streamingState]);

  const showStarterChips =
    !compactMobileMode && messages.length === 0 && !streamingState && draftText.trim().length === 0;
  const starterChips = activeNodes.length > 0 ? POPULATED_CANVAS_CHIPS : EMPTY_CANVAS_CHIPS;

  let assistantTurnCounter = 0;

  return (
    <div
      className={`brainstorm-chat ${compactMobileMode ? "is-compact" : ""}`.trim()}
      data-brainstorm-chat="true"
      data-chat-compact={compactMobileMode ? "true" : "false"}
    >
      {/* Historical Thread Banner (auto-switches to latest when sending a new message) */}
      {isViewingHistoricalThread && onReturnToLatestThread && !compactMobileMode ? (
        <div className="brainstorm-chat__history-banner" data-chat-history-banner="true">
          <span>正在查看历史对话</span>
          <button
            type="button"
            className="brainstorm-chat__history-back-btn"
            data-chat-return-latest-btn="true"
            onClick={onReturnToLatestThread}
          >
            切回最新对话
          </button>
        </div>
      ) : null}

      {/* Mobile Compact Soft-Keyboard Preview (<= 3 lines latest reply or streaming status) */}
      {compactMobileMode ? (
        <div className="brainstorm-chat__compact-preview" data-chat-compact-preview="true">
          {isStreaming ? (
            <div className="brainstorm-chat__stream-line">
              <span className="brainstorm-chat__breath-dot" aria-hidden="true" />
              <span className="brainstorm-chat__compact-text">{latestAssistantReplyText}</span>
            </div>
          ) : latestAssistantReplyText ? (
            <p className="brainstorm-chat__compact-text">{latestAssistantReplyText}</p>
          ) : (
            <p className="brainstorm-chat__compact-placeholder">
              输入想法，实时在上方画布长出思维导图…
            </p>
          )}
        </div>
      ) : (
        /* Full Scrollable Message Stream */
        <div
          ref={scrollRef}
          className="brainstorm-chat__stream brainstorm-chat__messages sheet__body"
          data-panel-scroll-body="true"
          data-chat-scroll-body="true"
          onPointerDown={onBodyPointerDown}
          onScroll={(e) => {
            const el = e.currentTarget;
            savedScrollTopRef?.current.set(workspaceId, el.scrollTop);
            const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            stickyBottomRef.current = distFromBottom <= 36;
          }}
        >
          {messages.length === 0 && !streamingState ? (
            <div className="brainstorm-chat__empty" data-chat-empty="true">
              <p className="brainstorm-chat__empty-title">边聊边长出导图</p>
              <p className="brainstorm-chat__empty-desc">
                说出零散想法，AI 会实时整理成节点与关系；每轮变更都可以一键撤回。
              </p>
            </div>
          ) : null}

          {messages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="chat-msg chat-msg--user" data-chat-msg-id={msg.id}>
                  <div className="chat-msg__bubble">
                    {renderUserContentWithMentions(
                      msg.content,
                      msg.referencedNodeIds,
                      nodeById,
                      nodeIdRemap,
                      onLocateNode,
                    )}
                  </div>
                </div>
              );
            }

            assistantTurnCounter += 1;
            const turnNum = assistantTurnCounter;
            const summary = parseAppliedSummary(msg.appliedSummaryJson);
            const failedInfo = failedTurnByMessageId?.[msg.id];
            const showReceipt = hasReceiptChanges(summary);

            return (
              <div key={msg.id} className="chat-msg chat-msg--ai" data-chat-msg-id={msg.id}>
                {msg.content.trim().length > 0 ? (
                  <div className="chat-msg__ai-text">
                    <SafeMarkdown content={msg.content} />
                  </div>
                ) : null}

                {showReceipt
                  ? renderReceiptCard(
                      msg.id,
                      turnNum,
                      summary,
                      Boolean(failedInfo?.partialCompleted),
                    )
                  : null}

                {failedInfo ? (
                  <div className="chat-msg__error-row" data-chat-error-row={msg.id}>
                    <span>
                      {failedInfo.errorMessage?.trim()
                        ? `生成中断 · ${
                            failedInfo.errorMessage.trim().length > 48
                              ? `${failedInfo.errorMessage.trim().slice(0, 47)}…`
                              : failedInfo.errorMessage.trim()
                          }`
                        : "生成中断"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="chat-msg__retry-btn"
                      data-chat-retry-btn={msg.id}
                      disabled={isStreaming}
                      onClick={() =>
                        onRetryTurn(
                          failedInfo.userContent,
                          failedInfo.referencedNodeIds,
                          failedInfo.assistantMessageId,
                        )
                      }
                    >
                      重试
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}

          {/* Live in-flight turn (not yet persisted to storage) */}
          {streamingState && streamingState.status === "streaming" ? (
            <>
              {!messages.some((m) => m.id === streamingState.userMessageId) ? (
                <div
                  className="chat-msg chat-msg--user"
                  data-chat-msg-id={streamingState.userMessageId}
                >
                  <div className="chat-msg__bubble">
                    {renderUserContentWithMentions(
                      streamingState.userContent,
                      streamingState.userReferencedNodeIds,
                      nodeById,
                      nodeIdRemap,
                      onLocateNode,
                    )}
                  </div>
                </div>
              ) : null}

              <div
                className="chat-msg chat-msg--ai is-streaming"
                data-chat-streaming="true"
                data-chat-msg-id={streamingState.assistantMessageId}
              >
                <div className="chat-msg__ai-text">
                  {streamingState.chatText.length > 0 ? (
                    <SafeMarkdown
                      content={streamingState.chatText}
                      showCaret={streamingState.appliedOpsCount === 0}
                    />
                  ) : (
                    <span className="chat-msg__cursor" role="status" aria-label="生成中" />
                  )}
                </div>

                {streamingState.appliedOpsCount > 0 || streamingState.totalOpsSeen > 0 ? (
                  <div className="brainstorm-chat__stream-line" data-chat-ops-progress="true">
                    <span className="brainstorm-chat__breath-dot" aria-hidden="true" />
                    <span>
                      {streamingState.totalOpsSeen > streamingState.appliedOpsCount
                        ? `正在整理图谱… ${streamingState.appliedOpsCount} / ${streamingState.totalOpsSeen}`
                        : `正在整理图谱… 已应用 ${streamingState.appliedOpsCount} 项变更`}
                    </span>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* Input Area */}
      <div className="brainstorm-chat__composer-area">
        {/* Starter Guide Chips (empty chat & empty input only; fill-only, never auto-send) */}
        {showStarterChips ? (
          <div className="brainstorm-chat__chips" data-chat-starter-chips="true">
            {starterChips.map((chip) => (
              <button
                key={chip}
                type="button"
                className="brainstorm-chat__chip"
                data-chat-starter-chip="true"
                onClick={() => handleChipClick(chip)}
              >
                {chip}
              </button>
            ))}
          </div>
        ) : null}

        {/* Context Row (hidden in compact mobile keyboard mode) */}
        {!compactMobileMode ? (
          <div className="brainstorm-chat__context-row" data-chat-context-row="true">
            <div className="brainstorm-chat__context-left">
              <span>{activeNodes.length} 个节点</span>
              {effectiveFocusNode
                ? (() => {
                    const resolvedPinnedFocusId = pinnedFocusNodeId
                      ? resolveCurrentNodeId(pinnedFocusNodeId, nodeIdRemap)
                      : null;
                    const hasActivePinnedFocus =
                      resolvedPinnedFocusId !== null && nodeById.has(resolvedPinnedFocusId);
                    const isEffectiveFocusPinned =
                      hasActivePinnedFocus && resolvedPinnedFocusId === effectiveFocusNode.id;
                    return (
                      <>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          className={`brainstorm-chat__focus-btn ${isEffectiveFocusPinned ? "is-pinned" : ""}`.trim()}
                          data-chat-focus-btn="true"
                          data-focus-pinned={isEffectiveFocusPinned ? "true" : "false"}
                          title={
                            hasActivePinnedFocus || selectedNode
                              ? "点击清除聚焦"
                              : "点击固定聚焦该节点"
                          }
                          onClick={() => {
                            if (hasActivePinnedFocus || selectedNode) {
                              onClearFocusNode();
                            } else if (onPinFocusNode) {
                              onPinFocusNode(effectiveFocusNode.id);
                            } else {
                              onClearFocusNode();
                            }
                          }}
                        >
                          <span className="brainstorm-chat__focus-label">
                            {isEffectiveFocusPinned ? "已聚焦" : "聚焦"}{" "}
                            {getNodeDisplayTitle(effectiveFocusNode)}
                          </span>
                        </button>
                      </>
                    );
                  })()
                : null}
            </div>

            <div ref={modelMenuWrapRef} className="brainstorm-chat__model-wrap">
              {activeModelOption ? (
                <>
                  <button
                    type="button"
                    className="brainstorm-chat__model-btn"
                    data-chat-model-trigger="true"
                    aria-haspopup="menu"
                    aria-expanded={modelMenuOpen && !inert}
                    onClick={() => {
                      if (inert) return;
                      setModelMenuOpen((prev) => !prev);
                    }}
                  >
                    <span className="brainstorm-chat__model-name">{activeModelOption.model}</span>
                    <span aria-hidden="true">▾</span>
                  </button>
                  {modelMenuOpen && !inert ? (
                    <div
                      className="popover-menu brainstorm-chat__model-menu"
                      role="menu"
                      aria-label="选择对话模型"
                    >
                      {availableModels.map((opt) => {
                        const isSelected =
                          opt.profileId === activeModelOption.profileId &&
                          opt.model === activeModelOption.model;
                        return (
                          <button
                            key={`${opt.profileId}:${opt.model}`}
                            type="button"
                            role="menuitemradio"
                            aria-checked={isSelected}
                            className={`popover-menu__item ${isSelected ? "is-active" : ""}`.trim()}
                            onClick={() => {
                              setModelMenuOpen(false);
                              onSelectModel(opt.profileId, opt.model);
                            }}
                          >
                            <span>{opt.name ? `${opt.name} · ${opt.model}` : opt.model}</span>
                            {isSelected ? <span aria-hidden="true">✓</span> : null}
                          </button>
                        );
                      })}
                      <hr className="popover-menu__sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="popover-menu__item"
                        onClick={() => {
                          setModelMenuOpen(false);
                          onOpenModelSettings();
                        }}
                      >
                        模型设置…
                      </button>
                    </div>
                  ) : null}
                </>
              ) : (
                <button
                  type="button"
                  className="brainstorm-chat__model-btn"
                  data-chat-demo-settings="true"
                  onClick={onOpenModelSettings}
                >
                  Demo 模型 · 去设置
                </button>
              )}
            </div>
          </div>
        ) : null}

        {/* Selected Node Bar (only when a canvas card is selected in chat view) */}
        {selectedNode && !compactMobileMode ? (
          <div className="brainstorm-chat__selected-bar" data-chat-selected-bar="true">
            <span className="brainstorm-chat__selected-label">
              已选中 @{getNodeDisplayTitle(selectedNode)}
            </span>
            <div className="brainstorm-chat__selected-actions">
              <button
                type="button"
                className="brainstorm-chat__selected-btn"
                data-selected-quote-btn="true"
                onClick={handleQuoteSelectedNode}
              >
                引用
              </button>
              <button
                type="button"
                className="brainstorm-chat__selected-btn"
                data-selected-open-card-btn="true"
                onClick={() => onOpenCard(selectedNode.id)}
              >
                打开卡片
              </button>
            </div>
          </div>
        ) : null}

        {/* Composer Input Box */}
        <div ref={inputBoxRef} className="brainstorm-chat__input-box">
          <textarea
            ref={textareaRef}
            className="brainstorm-chat__textarea"
            aria-label="Brainstorm 对话输入框"
            data-brainstorm-input="true"
            rows={1}
            enterKeyHint={isMobile ? "send" : undefined}
            placeholder={isMobile ? "继续说…" : "输入想法、拆解目标，或输入 @ 引用画布节点…"}
            value={draftText}
            onFocus={() => onEditableFocusChange?.(true)}
            onBlur={() => onEditableFocusChange?.(false)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              lastCompositionEndAtRef.current = performance.now();
            }}
            onChange={(e) => handleInputChange(e.target.value, e.target.selectionStart)}
            onClick={(e) => {
              const target = e.currentTarget;
              const trigger = detectMentionTrigger(
                target.value,
                target.selectionStart ?? target.value.length,
              );
              setMentionTrigger(trigger);
            }}
            onKeyUp={(e) => {
              if (
                composingRef.current ||
                e.nativeEvent.isComposing ||
                e.keyCode === 229 ||
                e.nativeEvent.keyCode === 229
              ) {
                return;
              }
              const isCursorNavKey =
                e.key === "ArrowLeft" ||
                e.key === "ArrowRight" ||
                e.key === "Home" ||
                e.key === "End" ||
                (!mentionMenuVisible && (e.key === "ArrowUp" || e.key === "ArrowDown"));
              if (!isCursorNavKey) {
                return;
              }
              const target = e.currentTarget;
              const trigger = detectMentionTrigger(
                target.value,
                target.selectionStart ?? target.value.length,
              );
              setMentionTrigger(trigger);
            }}
            onKeyDown={handleKeyDown}
          />

          {isStreaming ? (
            <button
              type="button"
              className="brainstorm-chat__stop-btn"
              data-chat-stop-btn="true"
              aria-label="停止"
              title="停止生成"
              onClick={onStopStreaming}
            >
              <span className="brainstorm-chat__stop-square" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className={`brainstorm-chat__send-btn ${draftText.trim().length > 0 ? "is-ready" : ""}`.trim()}
              data-chat-send-btn="true"
              aria-label="发送"
              title="发送"
              disabled={draftText.trim().length === 0}
              onClick={handleSubmit}
            >
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                <path
                  d="M8 12.5V3.5M4.2 7.2L8 3.4l3.8 3.8"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
        </div>

        {/* Desktop-only Keyboard Hint Row (Designer §2.3 & §6) */}
        {!isMobile ? (
          <div className="brainstorm-chat__hints" aria-hidden="true">
            <span>↵ 发送 · ⇧↵ 换行 · @ 引用节点</span>
            <span>⌘Z 撤回上一轮</span>
          </div>
        ) : null}
      </div>

      {/* Portaled @ Node Mention Autocomplete Picker (escapes panel/sheet overflow, inert-safe) */}
      {mentionMenuVisible && mentionAnchorRect
        ? (() => {
            const menuNode = (
              <div
                ref={mentionMenuRef}
                className="brainstorm-mention-menu"
                role="listbox"
                aria-label="引用画布节点"
                data-chat-mention-menu="true"
                data-ui-overlay="true"
                style={{
                  left: `${mentionAnchorRect.left}px`,
                  bottom: `${mentionAnchorRect.bottom}px`,
                  width: `${mentionAnchorRect.width}px`,
                  maxHeight: `${mentionAnchorRect.maxHeight}px`,
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
              >
                {mentionCandidates.map((candidate, idx) => {
                  const title = getNodeDisplayTitle(candidate);
                  const isActive = idx === mentionActiveIdx;
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-mention-option-id={candidate.id}
                      className={`brainstorm-mention-menu__item ${isActive ? "is-active" : ""}`.trim()}
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setMentionActiveIdx(idx)}
                      onClick={() => insertMentionCandidate(candidate)}
                    >
                      <CardKindGlyph kind={candidate.kind} size={12} />
                      <span className="brainstorm-mention-menu__title">{title}</span>
                    </button>
                  );
                })}
              </div>
            );
            return typeof document !== "undefined"
              ? createPortal(menuNode, document.body)
              : menuNode;
          })()
        : null}
    </div>
  );
});
