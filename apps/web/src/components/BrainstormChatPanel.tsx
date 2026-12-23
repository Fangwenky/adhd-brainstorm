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
  readonly onClearFocusNode: () => void;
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
  readonly canRedoMessage: (chatMessageId: string) => boolean;
  readonly onSendMessage: (text: string, referencedNodeIds: readonly string[]) => void;
  readonly onStopStreaming: () => void;
  readonly onRetryTurn: (userContent: string, referencedNodeIds: readonly string[]) => void;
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

function getNodeDisplayTitle(node: CanvasNode): string {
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

function detectMentionTrigger(text: string, caret: number): ActiveMentionTrigger | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const prefix = text.slice(0, safeCaret);
  const atIndex = prefix.lastIndexOf("@");
  if (atIndex < 0) return null;
  if (atIndex > 0) {
    const prevChar = prefix[atIndex - 1] ?? "";
    if (!/\s/.test(prevChar)) {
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

function isImeComposingKeyboardEvent(
  e: ReactKeyboardEvent<HTMLTextAreaElement>,
  composingRef: MutableRefObject<boolean>,
): boolean {
  return Boolean(
    composingRef.current ||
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
  const resolvedRefs: Array<{
    readonly token: string;
    readonly nodeId: string;
    readonly title: string;
  }> = [];
  const seenTokens = new Set<string>();

  for (const rawId of referencedNodeIds) {
    const resolvedId = resolveCurrentNodeId(rawId, remap);
    const node = nodeById.get(resolvedId);
    if (!node) continue;
    const title = getNodeDisplayTitle(node);
    const token = `@${title}`;
    if (!seenTokens.has(token)) {
      seenTokens.add(token);
      resolvedRefs.push({ token, nodeId: resolvedId, title });
    }
  }

  if (resolvedRefs.length === 0) {
    return content;
  }

  // Sort longest token first so overlapping titles match greedily
  resolvedRefs.sort((a, b) => b.token.length - a.token.length);

  const pieces: ReactNode[] = [];
  let cursor = 0;
  let keySeq = 0;

  while (cursor < content.length) {
    let bestMatch: {
      readonly index: number;
      readonly ref: (typeof resolvedRefs)[number];
    } | null = null;
    for (const ref of resolvedRefs) {
      const idx = content.indexOf(ref.token, cursor);
      if (idx >= 0 && (!bestMatch || idx < bestMatch.index)) {
        bestMatch = { index: idx, ref };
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
    const matchedRef = bestMatch.ref;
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
    cursor = bestMatch.index + matchedRef.token.length;
  }

  return pieces;
}

export const BrainstormChatPanel = memo(function BrainstormChatPanel({
  workspaceId,
  nodes,
  messages,
  streamingState,
  failedTurnByMessageId,
  selectedNode,
  pinnedFocusNodeId,
  onClearFocusNode,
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
  canRedoMessage,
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
  const modelMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const lastAutoFocusSeqRef = useRef<number>(0);
  const lastMentionCloseSignalRef = useRef<number>(mentionCloseSignal);
  const stickyBottomRef = useRef<boolean>(true);

  const [expandedReceipts, setExpandedReceipts] = useState<Readonly<Record<string, boolean>>>({});
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [mentionTrigger, setMentionTrigger] = useState<ActiveMentionTrigger | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [mentionAnchorRect, setMentionAnchorRect] = useState<{
    readonly left: number;
    readonly bottom: number;
    readonly width: number;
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

  const mentionMenuVisible =
    !inert && !compactMobileMode && mentionTrigger !== null && mentionCandidates.length > 0;

  // Report mention popover state to parent (for Android back-nav Tier 1 LIFO)
  useEffect(() => {
    onMentionOpenChange?.(mentionMenuVisible);
    return () => {
      onMentionOpenChange?.(false);
    };
  }, [mentionMenuVisible, onMentionOpenChange]);

  // Close overlays immediately when panel becomes inert (e.g. AuthGateModal visible)
  useEffect(() => {
    if (inert) {
      setMentionTrigger(null);
      setModelMenuOpen(false);
    }
  }, [inert]);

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

  // Measure anchor rect for portaled @ mention popover
  const refreshMentionAnchorRect = useCallback(() => {
    const box = inputBoxRef.current;
    if (!box || typeof window === "undefined") return;
    const rect = box.getBoundingClientRect();
    const viewportH = window.innerHeight || 900;
    const viewportW = window.innerWidth || 1440;
    const width = rect.width > 0 ? Math.min(rect.width, viewportW - 24) : 340;
    const left =
      rect.width > 0
        ? Math.max(12, Math.min(rect.left, viewportW - width - 12))
        : Math.max(12, viewportW - width - 24);
    const bottom = rect.top > 0 ? Math.max(12, viewportH - rect.top + 8) : 96;
    setMentionAnchorRect({ left, bottom, width });
  }, []);

  useLayoutEffect(() => {
    if (!mentionMenuVisible) return;
    refreshMentionAnchorRect();
    if (typeof window === "undefined") return;
    window.addEventListener("resize", refreshMentionAnchorRect);
    return () => {
      window.removeEventListener("resize", refreshMentionAnchorRect);
    };
  }, [mentionMenuVisible, refreshMentionAnchorRect]);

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
    } else {
      el.scrollTop = el.scrollHeight;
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

  // Auto-resize textarea cleanly (min 1 row / 48px desktop, max 8 lines)
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || draftText.length < 0) return;
    el.style.height = "auto";
    const maxPx = isMobile ? 120 : 196;
    const nextH = Math.min(maxPx, Math.max(isMobile ? 44 : 48, el.scrollHeight));
    el.style.height = `${nextH}px`;
  }, [draftText, isMobile]);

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

  const insertMentionCandidate = useCallback(
    (node: CanvasNode) => {
      const title = getNodeDisplayTitle(node);
      const token = `@${title} `;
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
    [draftText, mentionTrigger, onDraftChange, onReferencedNodeIdsChange, referencedNodeIds],
  );

  const handleQuoteSelectedNode = useCallback(() => {
    if (!selectedNode) return;
    setMentionTrigger(null);
    const title = getNodeDisplayTitle(selectedNode);
    const el = textareaRef.current;
    const caret = el ? (el.selectionStart ?? draftText.length) : draftText.length;
    const prefix = draftText.slice(0, caret);
    const suffix = draftText.slice(caret);
    const needsSpace = prefix.length > 0 && !/\s$/.test(prefix);
    const insertion = `${needsSpace ? " " : ""}@${title} `;
    const nextText = prefix + insertion + suffix;
    const nextCaret = prefix.length + insertion.length;

    onDraftChange(nextText);
    if (!referencedNodeIds.includes(selectedNode.id)) {
      onReferencedNodeIdsChange([...referencedNodeIds, selectedNode.id]);
    }
    if (el) {
      el.focus();
      try {
        el.setSelectionRange(nextCaret, nextCaret);
      } catch {
        // Ignore in JSDOM
      }
    }
  }, [draftText, onDraftChange, onReferencedNodeIdsChange, referencedNodeIds, selectedNode]);

  const handleSubmit = useCallback(() => {
    if (inert || isStreaming) return;
    const trimmed = draftText.trim();
    if (trimmed.length === 0) return;

    // Collect referenced node IDs that are either explicitly tracked or matched by @<title> in text
    const finalRefs: string[] = [];
    const seen = new Set<string>();
    for (const id of referencedNodeIds) {
      const resolved = resolveCurrentNodeId(id, nodeIdRemap);
      if (nodeById.has(resolved) && !seen.has(resolved)) {
        seen.add(resolved);
        finalRefs.push(resolved);
      }
    }
    for (const node of activeNodes) {
      const title = getNodeDisplayTitle(node);
      if (trimmed.includes(`@${title}`) && !seen.has(node.id)) {
        seen.add(node.id);
        finalRefs.push(node.id);
      }
    }

    setMentionTrigger(null);
    stickyBottomRef.current = true;
    onSendMessage(trimmed, finalRefs);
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
  ]);

  const handleInputChange = useCallback(
    (nextValue: string, selectionStart: number | null) => {
      onDraftChange(nextValue);
      const trigger = detectMentionTrigger(nextValue, selectionStart ?? nextValue.length);
      setMentionTrigger(trigger);
      setMentionActiveIdx(0);
    },
    [onDraftChange],
  );

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      // Strict IME composition guard (Designer §2.3 & §9 item 12): NEVER send during composition!
      if (isImeComposingKeyboardEvent(e, composingRef)) {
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
          className="brainstorm-chat__stream sheet__body"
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
                    <span>生成中断</span>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="chat-msg__retry-btn"
                      data-chat-retry-btn={msg.id}
                      onClick={() =>
                        onRetryTurn(failedInfo.userContent, failedInfo.referencedNodeIds)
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
              {effectiveFocusNode ? (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    className="brainstorm-chat__focus-btn"
                    data-chat-focus-btn="true"
                    title={pinnedFocusNodeId ? "点击清除聚焦" : "当前聚焦节点"}
                    onClick={onClearFocusNode}
                  >
                    聚焦 {getNodeDisplayTitle(effectiveFocusNode)}
                  </button>
                </>
              ) : null}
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
                className="brainstorm-mention-menu"
                role="listbox"
                aria-label="引用画布节点"
                data-chat-mention-menu="true"
                data-ui-overlay="true"
                style={{
                  left: `${mentionAnchorRect.left}px`,
                  bottom: `${mentionAnchorRect.bottom}px`,
                  width: `${mentionAnchorRect.width}px`,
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
