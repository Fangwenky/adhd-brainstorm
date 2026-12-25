import {
  type AgentExecutionMode,
  type BrainstormAppliedSummary,
  type BrainstormDiffEntry,
  type BrainstormRemainingTarget,
  type BrainstormStepReasonCode,
  type BrainstormStepStatus,
  type BrainstormStepSummary,
  type BrainstormSuggestedAction,
  type CanvasEdge,
  type CanvasNode,
  type ChatMessage,
  type ExploreClarifyQuestion,
  type ExploreClarifySubmission,
  type ExploreConvergenceSummary,
  type ExplorePhase,
  type ExploreProgressSourceDomain,
  type ExploreProgressStatus,
  type ExploreProgressStep,
  type GraphOpSkipReason,
  type SearchProviderId,
  serializeWorkspaceGraphForAi,
  validatePublicResearchUrl,
} from "@adhd-brainstorm/shared";
import {
  Fragment,
  type MutableRefObject,
  memo,
  type ChangeEvent as ReactChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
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
import {
  type AttachedSourceItem,
  buildLongTextAttachment,
  extractUrlsFromText,
  ingestMarkdownOrTextBlob,
} from "../research/sourceIngest.js";
import type { AvailableModelOption } from "./AiBranchCard.js";
import { CardKindGlyph } from "./CardKindGlyph.js";
import { ExploreClarifyCard } from "./ExploreClarifyCard.js";
import { SafeMarkdown } from "./SafeMarkdown.js";

export interface BrainstormLiveStepState {
  readonly step: number;
  readonly id: string;
  readonly goal: string;
  readonly status: BrainstormStepStatus;
  readonly targetNodeIds: readonly string[];
  readonly createdNodes: number;
  readonly updatedNodes: number;
  readonly createdEdges: number;
  readonly skippedOps: number;
  readonly reasonCode?: BrainstormStepReasonCode;
  readonly reasonText?: string;
  readonly finishReason?: "stop" | "length" | "aborted";
}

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
  readonly stepsPlanned?: number;
  readonly currentStep?: number;
  readonly steps?: readonly BrainstormLiveStepState[];
  readonly chipTriggered?: boolean;
}

export interface BrainstormFailedTurnInfo {
  readonly assistantMessageId: string;
  readonly userContent: string;
  readonly referencedNodeIds: readonly string[];
  readonly errorMessage?: string;
  readonly partialCompleted: boolean;
}

export const CHAT_CHIP_USER_MSG_IDS_KEY = "adhd-brainstorm:v07:chip-user-msg-ids";

export interface BrainstormChatJumpRequest {
  readonly messageId: string;
  readonly seq: number;
}

export interface ExploreClarifyCardItem {
  readonly turnId: string;
  readonly toolCallId: string;
  readonly assistantMessageId?: string;
  readonly summary?: string;
  readonly questions: readonly ExploreClarifyQuestion[];
  readonly submission: ExploreClarifySubmission | null;
  readonly summaryLine?: string | null;
}

export interface ExploreLiveProgressState {
  readonly turnId: string;
  readonly mode: AgentExecutionMode;
  readonly phase: ExplorePhase;
  readonly steps: readonly ExploreProgressStep[];
  readonly searchQueries: readonly string[];
  readonly sourceDomains: readonly ExploreProgressSourceDomain[];
  readonly createdNodeCount: number;
  readonly updatedNodeCount: number;
  readonly searchCount: number;
  readonly fetchedSourceCount: number;
  readonly researchDegraded: boolean;
  readonly researchDegradedDetail?: string;
  readonly clarifySummary?: string | null;
  readonly convergenceSummary?: ExploreConvergenceSummary | null;
}

export interface ExploreSteeringChipItem {
  readonly id: string;
  readonly turnId: string;
  readonly text: string;
  readonly createdAt: number;
}

export interface BrainstormChatPanelProps {
  readonly workspaceId: string;
  readonly nodes: readonly CanvasNode[];
  readonly edges?: readonly CanvasEdge[];
  readonly messages: readonly ChatMessage[];
  readonly streamingState: BrainstormLiveStreamState | null;
  readonly failedTurnByMessageId?: Readonly<Record<string, BrainstormFailedTurnInfo>>;
  readonly chipTriggeredUserMsgIds?: ReadonlySet<string>;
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
  /** v1.2 Explore Mode & Research Controls */
  readonly agentMode?: AgentExecutionMode;
  readonly onChangeAgentMode?: (mode: AgentExecutionMode) => void;
  readonly searchProvider?: SearchProviderId;
  readonly savedSearchKeyProviders?: ReadonlySet<SearchProviderId> | readonly SearchProviderId[];
  readonly onOpenResearchSettings?: () => void;
  readonly pendingClarification?: ExploreClarifyCardItem | null;
  readonly resolvedClarifications?: readonly ExploreClarifyCardItem[];
  readonly onSubmitClarification?: (submission: ExploreClarifySubmission, turnId: string) => void;
  readonly onSkipClarification?: (submission: ExploreClarifySubmission, turnId: string) => void;
  readonly exploreProgress?: ExploreLiveProgressState | null;
  readonly completedExploreProgressByMessageId?: Readonly<Record<string, ExploreLiveProgressState>>;
  readonly onSkipExploreCritic?: () => void;
  readonly steeringChips?: readonly ExploreSteeringChipItem[];
  readonly onEnqueueSteering?: (text: string) => boolean;
  readonly attachedSources?: readonly AttachedSourceItem[];
  readonly onAttachedSourcesChange?: (
    updater:
      | readonly AttachedSourceItem[]
      | ((prev: readonly AttachedSourceItem[]) => readonly AttachedSourceItem[]),
  ) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly draftText: string;
  readonly onDraftChange: (text: string) => void;
  readonly referencedNodeIds: readonly string[];
  readonly onReferencedNodeIdsChange: (ids: readonly string[]) => void;
  readonly savedScrollTopRef?: MutableRefObject<Map<string, number>>;
  readonly autoFocusSeq?: number;
  readonly onConsumeAutoFocusSeq?: (seq: number) => void;
  readonly isMobile: boolean;
  readonly compactMobileMode: boolean;
  readonly inert?: boolean;
  readonly nodeIdRemap?: ReadonlyMap<string, string>;
  readonly canUndoMessage: (chatMessageId: string) => boolean;
  readonly getUndoDisabledTitle?: (chatMessageId: string) => string | undefined;
  readonly canRedoMessage: (chatMessageId: string) => boolean;
  readonly getRedoDisabledTitle?: (chatMessageId: string) => string | undefined;
  readonly onSendMessage: (
    text: string,
    referencedNodeIds: readonly string[],
    attachedSources?: readonly AttachedSourceItem[],
  ) => boolean;
  readonly onExecuteNextAction?: (
    action: BrainstormSuggestedAction,
    sourceSummary: BrainstormAppliedSummary,
    sourceMessageId: string,
  ) => boolean;
  readonly onPreviewTargetNodes?: (nodeIds: readonly string[]) => void;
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
  readonly onContextPopoverOpenChange?: (open: boolean) => void;
  readonly contextPopoverCloseSignal?: number;
  readonly jumpToMessageRequest?: BrainstormChatJumpRequest | null;
  readonly onConsumeJumpRequest?: () => void;
  readonly onEditableFocusChange?: (focused: boolean) => void;
  readonly onBodyPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
}

const MAX_RECEIPT_COLLAPSED_ROWS = 5;
const MAX_MERGED_UPDATES_INLINE = 3;
const MAX_MENTION_CANDIDATES = 6;
const MAX_STREAMING_VISIBLE_STEPS = 4;
const EMPTY_EDGES: readonly CanvasEdge[] = [];

const FACT_SUMMARY_PREFIX_RE = /^(部分完成：|完成：|已停止：|没有新增节点。|这一轮没有改动图谱。)/;

function splitFactSummaryPrefix(fact: string): {
  readonly prefix: string;
  readonly rest: string;
} {
  const trimmed = fact.trim();
  const match = FACT_SUMMARY_PREFIX_RE.exec(trimmed);
  if (!match?.[1]) {
    return { prefix: "", rest: trimmed };
  }
  return {
    prefix: match[1],
    rest: trimmed.slice(match[1].length),
  };
}

function formatSkipReasonLabel(reason: GraphOpSkipReason | string): string {
  switch (reason) {
    case "busy":
      return "节点被你锁定";
    case "not_found":
      return "目标节点不存在";
    case "malformed_json":
    case "invalid_schema":
    case "invalid_op":
      return "格式错误";
    case "cycle":
    case "self_loop":
      return "会形成环路";
    case "duplicate":
      return "重复操作";
    case "max_created_exceeded":
      return "超出单步节点上限";
    default:
      return "操作未生效";
  }
}

function resolveStepReasonText(step: {
  readonly status?: BrainstormStepStatus;
  readonly reasonCode?: BrainstormStepReasonCode;
  readonly reasonText?: string;
  readonly skippedOps?: number;
  readonly finishReason?: "stop" | "length" | "aborted";
}): string | null {
  if (step.reasonText && step.reasonText.trim().length > 0) {
    return step.reasonText.trim();
  }
  if (step.status === "done" || step.status === "pending" || step.status === "running") {
    return null;
  }
  switch (step.reasonCode) {
    case "truncated":
      return "输出被截断";
    case "busy":
      return "节点被你锁定";
    case "aborted":
      return "用户已停止";
    case "malformed":
      return "格式错误";
    case "all_skipped":
      return "操作均未生效";
    case "intent_drift":
      return "未新增子节点";
    case "stalled":
      return "未产生新进展";
    case "max_steps":
      return "达到步数上限";
    case "timeout":
      return "请求超时";
    case "error":
      return "执行出错";
    default:
      if (step.finishReason === "length") return "输出被截断";
      if ((step.skippedOps ?? 0) > 0) return `${step.skippedOps} 项操作未生效`;
      return null;
  }
}

function formatStepMetric(
  step: {
    readonly status?: BrainstormStepStatus;
    readonly createdNodes: number;
    readonly updatedNodes: number;
    readonly createdEdges: number;
  },
  isLiveRunning: boolean,
): string {
  const status = step.status ?? "done";
  if (status === "pending") {
    return "";
  }
  if (step.createdNodes > 0) {
    return isLiveRunning ? `+${step.createdNodes}` : `+${step.createdNodes} 节点`;
  }
  if (step.updatedNodes > 0) {
    return `↻${step.updatedNodes}`;
  }
  if (step.createdEdges > 0) {
    return `+${step.createdEdges} 连线`;
  }
  if (isLiveRunning || status === "running" || status === "retrying") {
    return "";
  }
  return "+0";
}

function StepStatusGlyph({ status }: { readonly status: BrainstormStepStatus }) {
  if (status === "running" || status === "retrying") {
    return (
      <span
        className="chat-steps__glyph chat-steps__glyph--running"
        data-step-status={status}
        aria-hidden="true"
      >
        <span className="chat-steps__breath-dot" />
      </span>
    );
  }
  if (status === "done") {
    return (
      <span
        className="chat-steps__glyph chat-steps__glyph--done"
        data-step-status="done"
        aria-hidden="true"
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <circle cx="6" cy="6" r="5.5" fill="currentColor" />
          <path
            d="M3.6 6.2 5.2 7.8 8.5 4.4"
            fill="none"
            stroke="var(--on-ink)"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }
  if (status === "partial") {
    return (
      <span
        className="chat-steps__glyph chat-steps__glyph--partial"
        data-step-status="partial"
        aria-hidden="true"
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.9" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M6 1.1 A4.9 4.9 0 0 0 6 10.9 Z" fill="currentColor" />
        </svg>
      </span>
    );
  }
  if (status === "skipped") {
    return (
      <span
        className="chat-steps__glyph chat-steps__glyph--skipped"
        data-step-status="skipped"
        aria-hidden="true"
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.9" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <line
            x1="2.7"
            y1="9.3"
            x2="9.3"
            y2="2.7"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      </span>
    );
  }
  return (
    <span
      className="chat-steps__glyph chat-steps__glyph--pending"
      data-step-status="pending"
      aria-hidden="true"
    >
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
        <circle cx="6" cy="6" r="4.9" fill="none" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    </span>
  );
}

type MergedReceiptRow =
  | {
      readonly kind: "single";
      readonly entry: BrainstormDiffEntry;
    }
  | {
      readonly kind: "merged_content_updates";
      readonly symbol: "↻";
      readonly nodes: readonly {
        readonly nodeId: string;
        readonly title: string;
      }[];
    };

function buildMergedReceiptRows(entries: readonly BrainstormDiffEntry[]): MergedReceiptRow[] {
  const contentUpdateEntries: BrainstormDiffEntry[] = [];
  const uniqueNodes: Array<{ readonly nodeId: string; readonly title: string }> = [];
  const seenIds = new Set<string>();
  for (const entry of entries) {
    if (entry.symbol === "↻" && !entry.deleted && entry.description.endsWith("（内容）")) {
      contentUpdateEntries.push(entry);
      if (!seenIds.has(entry.nodeId)) {
        seenIds.add(entry.nodeId);
        const cleanTitle = entry.description.replace(/（内容）$/, "").trim() || entry.description;
        uniqueNodes.push({ nodeId: entry.nodeId, title: cleanTitle });
      }
    }
  }
  if (uniqueNodes.length < 2) {
    return entries.map((entry) => ({ kind: "single", entry }));
  }

  const contentUpdateSet = new Set(contentUpdateEntries);
  const rows: MergedReceiptRow[] = [];
  let insertedMerged = false;

  for (const entry of entries) {
    if (contentUpdateSet.has(entry)) {
      if (!insertedMerged) {
        insertedMerged = true;
        rows.push({
          kind: "merged_content_updates",
          symbol: "↻",
          nodes: uniqueNodes,
        });
      }
      continue;
    }
    rows.push({ kind: "single", entry });
  }
  return rows;
}

function hasAbnormalStepSummaries(summary: BrainstormAppliedSummary): boolean {
  if (
    summary.truncated === true ||
    summary.skippedOps > 0 ||
    summary.intentDriftDetected === true
  ) {
    return true;
  }
  if ((summary.stepsPlanned ?? 0) > 1) {
    return true;
  }
  const steps = summary.stepSummaries ?? [];
  return steps.some(
    (s) =>
      (s.status !== undefined && s.status !== "done") ||
      s.reasonCode !== undefined ||
      (s.reasonText !== undefined && s.reasonText.trim().length > 0) ||
      s.skippedOps > 0 ||
      s.finishReason !== "stop",
  );
}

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
    const stepSummaries = Array.isArray(parsed.stepSummaries)
      ? parsed.stepSummaries.filter(
          (item): item is BrainstormStepSummary =>
            typeof item === "object" &&
            item !== null &&
            typeof item.step === "number" &&
            typeof item.goal === "string",
        )
      : undefined;
    const remainingTargets = Array.isArray(parsed.remainingTargets)
      ? parsed.remainingTargets.filter(
          (item): item is BrainstormRemainingTarget =>
            typeof item === "object" &&
            item !== null &&
            typeof item.nodeId === "string" &&
            typeof item.title === "string",
        )
      : undefined;
    const suggestedNextActions = Array.isArray(parsed.suggestedNextActions)
      ? parsed.suggestedNextActions
          .filter(
            (item): item is BrainstormSuggestedAction =>
              typeof item === "object" &&
              item !== null &&
              typeof item.kind === "string" &&
              typeof item.label === "string" &&
              typeof item.prompt === "string" &&
              typeof item.primary === "boolean",
          )
          .slice(0, 2)
      : undefined;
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
      ...(typeof parsed.stepsCompleted === "number"
        ? { stepsCompleted: parsed.stepsCompleted }
        : {}),
      ...(typeof parsed.stepsPlanned === "number" ? { stepsPlanned: parsed.stepsPlanned } : {}),
      ...(typeof parsed.truncated === "boolean" ? { truncated: parsed.truncated } : {}),
      ...(typeof parsed.intentDriftDetected === "boolean"
        ? { intentDriftDetected: parsed.intentDriftDetected }
        : {}),
      ...(remainingTargets && remainingTargets.length > 0 ? { remainingTargets } : {}),
      ...(stepSummaries && stepSummaries.length > 0 ? { stepSummaries } : {}),
      ...(typeof parsed.factSummary === "string" && parsed.factSummary.trim().length > 0
        ? { factSummary: parsed.factSummary.trim() }
        : {}),
      ...(typeof parsed.honestSupplement === "string" && parsed.honestSupplement.trim().length > 0
        ? { honestSupplement: parsed.honestSupplement.trim() }
        : {}),
      ...(suggestedNextActions && suggestedNextActions.length > 0 ? { suggestedNextActions } : {}),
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
  if (summary.skippedOps > 0) parts.push(`⊘${summary.skippedOps} 未生效`);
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
    summary.deletedEdges > 0 ||
    summary.skippedOps > 0 ||
    summary.truncated === true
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

function mapExploreStatusToStepGlyph(status: ExploreProgressStatus): BrainstormStepStatus {
  switch (status) {
    case "active":
      return "running";
    case "done":
      return "done";
    case "degraded":
    case "aborted":
      return "partial";
    default:
      return "pending";
  }
}

function formatSearchChipLabels(
  provider: SearchProviderId,
  savedKeyProviders?: ReadonlySet<SearchProviderId> | readonly SearchProviderId[],
): {
  readonly enabled: boolean;
  readonly full: string;
  readonly short: string;
} {
  const savedSet =
    savedKeyProviders === undefined
      ? null
      : savedKeyProviders instanceof Set
        ? savedKeyProviders
        : new Set<SearchProviderId>(savedKeyProviders);
  const hasAnyDedicatedKey =
    savedSet !== null &&
    (savedSet.has("tavily") ||
      savedSet.has("brave") ||
      savedSet.has("exa") ||
      savedSet.has("serper"));

  switch (provider) {
    case "off":
      return { enabled: false, full: "仅模型", short: "仅模型" };
    case "tavily":
      return savedSet !== null && !savedSet.has("tavily")
        ? { enabled: false, full: "Tavily · 缺 Key", short: "缺 Key" }
        : { enabled: true, full: "Tavily 联网", short: "联网" };
    case "brave":
      return savedSet !== null && !savedSet.has("brave")
        ? { enabled: false, full: "Brave · 缺 Key", short: "缺 Key" }
        : { enabled: true, full: "Brave 联网", short: "联网" };
    case "exa":
      return savedSet !== null && !savedSet.has("exa")
        ? { enabled: false, full: "Exa · 缺 Key", short: "缺 Key" }
        : { enabled: true, full: "Exa 联网", short: "联网" };
    case "serper":
      return savedSet !== null && !savedSet.has("serper")
        ? { enabled: false, full: "Serper · 缺 Key", short: "缺 Key" }
        : { enabled: true, full: "Serper 联网", short: "联网" };
    case "jina":
      return { enabled: true, full: "Jina 联网", short: "联网" };
    case "provider_native":
      return { enabled: true, full: "模型联网", short: "联网" };
    default:
      if (savedSet !== null && !hasAnyDedicatedKey) {
        return { enabled: false, full: "自动联网 · 缺 Key", short: "缺 Key" };
      }
      return { enabled: true, full: "自动联网", short: "联网" };
  }
}

function formatExploreActivePhaseTitle(
  progress: ExploreLiveProgressState,
  isLive: boolean,
): string {
  if (!isLive) {
    if (progress.phase === "aborted") {
      return `已停止 · 已保留 ${progress.createdNodeCount} 个节点`;
    }
    return `探索 ${progress.steps.length || 4} 阶段`;
  }
  switch (progress.phase) {
    case "clarifying":
      return "正在思考探索框架";
    case "waiting_user_answer":
      return "等待确认探索方向";
    case "critic_self_check":
      return "正在优化空间排布与自检";
    case "planning_and_executing":
      return progress.searchCount > 0 || progress.fetchedSourceCount > 0
        ? "正在联网调研并建图"
        : "正在实时构建图谱节点";
    case "converged":
      return `探索 ${progress.steps.length || 4} 阶段`;
    case "aborted":
      return `已停止 · 已保留 ${progress.createdNodeCount} 个节点`;
    default:
      return "正在准备探索…";
  }
}

export const BrainstormChatPanel = memo(function BrainstormChatPanel({
  workspaceId,
  nodes,
  edges = EMPTY_EDGES,
  messages,
  streamingState,
  failedTurnByMessageId,
  chipTriggeredUserMsgIds,
  selectedNode,
  pinnedFocusNodeId,
  onPinFocusNode: _onPinFocusNode,
  onClearFocusNode,
  isViewingHistoricalThread = false,
  onReturnToLatestThread,
  availableModels,
  selectedProfileId,
  selectedModel,
  onSelectModel,
  onOpenModelSettings,
  agentMode = "fast",
  onChangeAgentMode,
  searchProvider = "auto",
  savedSearchKeyProviders,
  onOpenResearchSettings,
  pendingClarification = null,
  resolvedClarifications = [],
  onSubmitClarification,
  onSkipClarification,
  exploreProgress = null,
  completedExploreProgressByMessageId,
  onSkipExploreCritic,
  steeringChips = [],
  onEnqueueSteering,
  attachedSources,
  onAttachedSourcesChange,
  onOpenExternalUrl,
  draftText,
  onDraftChange,
  referencedNodeIds,
  onReferencedNodeIdsChange,
  savedScrollTopRef,
  autoFocusSeq = 0,
  onConsumeAutoFocusSeq,
  isMobile,
  compactMobileMode,
  inert = false,
  nodeIdRemap,
  canUndoMessage,
  getUndoDisabledTitle,
  canRedoMessage,
  getRedoDisabledTitle,
  onSendMessage,
  onExecuteNextAction,
  onPreviewTargetNodes,
  onStopStreaming,
  onRetryTurn,
  onUndoMessage,
  onRedoMessage,
  onLocateNode,
  onLocateNodes,
  onOpenCard,
  onMentionOpenChange,
  mentionCloseSignal = 0,
  onContextPopoverOpenChange,
  contextPopoverCloseSignal = 0,
  jumpToMessageRequest = null,
  onConsumeJumpRequest,
  onEditableFocusChange,
  onBodyPointerDown,
}: BrainstormChatPanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inputBoxRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const contextRowRef = useRef<HTMLDivElement | null>(null);
  const contextPopoverRef = useRef<HTMLDivElement | null>(null);
  const mentionMenuRef = useRef<HTMLDivElement | null>(null);
  const modelMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const lastCompositionEndAtRef = useRef<number>(0);
  const lastAutoFocusSeqRef = useRef<number>(0);
  const lastMentionCloseSignalRef = useRef<number>(mentionCloseSignal);
  const lastContextCloseSignalRef = useRef<number>(contextPopoverCloseSignal);
  const lastJumpSeqRef = useRef<number>(0);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chipDispatchLockRef = useRef<boolean>(false);
  const chipDispatchLockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevDraftTextRef = useRef<string>(draftText);
  const stickyBottomRef = useRef<boolean>(true);
  const trackedMentionsByWsRef = useRef<
    Map<string, Array<{ readonly id: string; readonly token: string }>>
  >(new Map());

  const [expandedReceipts, setExpandedReceipts] = useState<Readonly<Record<string, boolean>>>({});
  const [expandedMergedUpdates, setExpandedMergedUpdates] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [stepCardExpandedOverrides, setStepCardExpandedOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [exploreProgressExpandedOverrides, setExploreProgressExpandedOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [localAttachedSources, setLocalAttachedSources] = useState<readonly AttachedSourceItem[]>(
    [],
  );
  const [attachError, setAttachError] = useState<string | null>(null);
  const [steeringNotice, setSteeringNotice] = useState<string | null>(null);
  const [criticSkipClickedTurnId, setCriticSkipClickedTurnId] = useState<string | null>(null);
  const workspaceIdRef = useRef<string>(workspaceId);
  workspaceIdRef.current = workspaceId;
  const ingestGenerationRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [contextPopoverOpen, setContextPopoverOpen] = useState(false);
  const [contextPopoverAnchorRect, setContextPopoverAnchorRect] = useState<{
    readonly left: number;
    readonly bottom: number;
    readonly width: number;
    readonly maxHeight: number;
  } | null>(null);
  const [mentionTrigger, setMentionTrigger] = useState<ActiveMentionTrigger | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [mentionAnchorRect, setMentionAnchorRect] = useState<{
    readonly left: number;
    readonly bottom: number;
    readonly width: number;
    readonly maxHeight: number;
  } | null>(null);

  const isStreaming = streamingState?.status === "streaming";
  const streamingStatus = streamingState?.status ?? null;
  const isWaitingClarification = Boolean(
    !isViewingHistoricalThread &&
      ((pendingClarification && pendingClarification.submission === null) ||
        (exploreProgress && exploreProgress.phase === "waiting_user_answer")),
  );

  const activeNodes = useMemo(() => nodes.filter((n) => n.deletedAt === null), [nodes]);
  const activeEdges = useMemo(() => edges.filter((e) => e.deletedAt === null), [edges]);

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
  const contextPopoverVisible = !inert && !compactMobileMode && contextPopoverOpen;

  // Mutual exclusion: opening @ mention closes context popover
  useEffect(() => {
    if (mentionMenuVisible && contextPopoverOpen) {
      setContextPopoverOpen(false);
    }
  }, [contextPopoverOpen, mentionMenuVisible]);

  // Report mention popover state to parent (for Android back-nav Tier 1 LIFO)
  useEffect(() => {
    onMentionOpenChange?.(mentionMenuVisible);
    return () => {
      onMentionOpenChange?.(false);
    };
  }, [mentionMenuVisible, onMentionOpenChange]);

  // Report context popover state to parent (for Android back-nav Tier 1 LIFO)
  useEffect(() => {
    onContextPopoverOpenChange?.(contextPopoverVisible);
    return () => {
      onContextPopoverOpenChange?.(false);
    };
  }, [contextPopoverVisible, onContextPopoverOpenChange]);

  // Close overlays & clear target previews immediately when panel becomes inert, compact, or workspace changes
  useEffect(() => {
    if (inert) {
      setMentionTrigger(null);
      setContextPopoverOpen(false);
      setModelMenuOpen(false);
      onPreviewTargetNodes?.([]);
    }
  }, [inert, onPreviewTargetNodes]);

  useEffect(() => {
    if (compactMobileMode) {
      setContextPopoverOpen(false);
    }
  }, [compactMobileMode]);

  const clearChipDispatchLockTimer = useCallback(() => {
    if (chipDispatchLockTimerRef.current !== null) {
      clearTimeout(chipDispatchLockTimerRef.current);
      chipDispatchLockTimerRef.current = null;
    }
  }, []);

  const currentAttachedSources = attachedSources ?? localAttachedSources;
  const updateAttachedSources = useCallback(
    (
      updater:
        | readonly AttachedSourceItem[]
        | ((prev: readonly AttachedSourceItem[]) => readonly AttachedSourceItem[]),
    ) => {
      if (onAttachedSourcesChange) {
        onAttachedSourcesChange(updater);
      } else {
        setLocalAttachedSources((prev) =>
          typeof updater === "function" ? updater(prev) : updater,
        );
      }
    },
    [onAttachedSourcesChange],
  );

  const appendAttachedSources = useCallback(
    (incoming: readonly AttachedSourceItem[]) => {
      if (incoming.length === 0) return;
      updateAttachedSources((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const next = [...prev];
        for (const item of incoming) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            next.push(item);
          }
        }
        return next;
      });
      setAttachError(null);
    },
    [updateAttachedSources],
  );

  const removeAttachedSource = useCallback(
    (id: string) => {
      updateAttachedSources((prev) => prev.filter((item) => item.id !== id));
    },
    [updateAttachedSources],
  );

  const handleIngestFiles = useCallback(
    async (files: FileList | readonly File[] | null | undefined) => {
      if (!files || files.length === 0 || inert || isStreaming) return;
      const targetWsId = workspaceIdRef.current;
      const gen = ingestGenerationRef.current;
      const added: AttachedSourceItem[] = [];
      let lastError: string | null = null;
      for (const file of Array.from(files)) {
        const res = await ingestMarkdownOrTextBlob(file);
        if (
          !isMountedRef.current ||
          workspaceIdRef.current !== targetWsId ||
          ingestGenerationRef.current !== gen
        ) {
          return;
        }
        if (res.ok) {
          added.push(res.attachment);
        } else {
          lastError = res.error;
        }
      }
      if (
        !isMountedRef.current ||
        workspaceIdRef.current !== targetWsId ||
        ingestGenerationRef.current !== gen
      ) {
        return;
      }
      if (added.length > 0) {
        appendAttachedSources(added);
      }
      if (lastError) {
        setAttachError(lastError);
      }
    },
    [appendAttachedSources, inert, isStreaming],
  );

  const handleFileInputChange = useCallback(
    (e: ReactChangeEvent<HTMLInputElement>) => {
      const files = e.currentTarget.files;
      if (!inert && !isStreaming) {
        void handleIngestFiles(files);
      }
      e.currentTarget.value = "";
    },
    [handleIngestFiles, inert, isStreaming],
  );

  const handleComposerPaste = useCallback(
    (e: ReactClipboardEvent<HTMLTextAreaElement>) => {
      if (inert || isStreaming || composingRef.current) {
        return;
      }
      const pastedText = e.clipboardData?.getData("text/plain") ?? "";
      if (pastedText.length === 0) {
        return;
      }
      const longTextAttachment = buildLongTextAttachment(pastedText);
      if (longTextAttachment) {
        e.preventDefault();
        appendAttachedSources([longTextAttachment]);
        return;
      }
      const urls = extractUrlsFromText(pastedText);
      if (urls.length > 0) {
        const urlAttachments: AttachedSourceItem[] = urls.map((u) => ({
          id: u.id,
          kind: "url",
          title: u.hostname,
          label: u.label,
          content: u.url,
          url: u.url,
          charCount: u.url.length,
          truncated: false,
        }));
        appendAttachedSources(urlAttachments);
      }
    },
    [appendAttachedSources, inert, isStreaming],
  );

  const handleComposerDragOver = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      if (inert || isStreaming || composingRef.current) {
        setComposerDragOver(false);
        return;
      }
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        setComposerDragOver(true);
      }
    },
    [inert, isStreaming],
  );

  const handleComposerDragLeave = useCallback((e: ReactDragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setComposerDragOver(false);
    }
  }, []);

  const handleComposerDrop = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      setComposerDragOver(false);
      if (inert || isStreaming || composingRef.current) {
        return;
      }
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        void handleIngestFiles(e.dataTransfer.files);
      }
    },
    [handleIngestFiles, inert, isStreaming],
  );

  useEffect(() => {
    void workspaceId;
    ingestGenerationRef.current += 1;
    setLocalAttachedSources([]);
    setMentionTrigger(null);
    setContextPopoverOpen(false);
    setModelMenuOpen(false);
    setStepCardExpandedOverrides({});
    setExploreProgressExpandedOverrides({});
    setAttachError(null);
    setSteeringNotice(null);
    setCriticSkipClickedTurnId(null);
    setComposerDragOver(false);
    clearChipDispatchLockTimer();
    chipDispatchLockRef.current = false;
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    setHighlightedMessageId(null);
    onPreviewTargetNodes?.([]);
  }, [clearChipDispatchLockTimer, onPreviewTargetNodes, workspaceId]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      ingestGenerationRef.current += 1;
      onPreviewTargetNodes?.([]);
      clearChipDispatchLockTimer();
      chipDispatchLockRef.current = false;
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, [clearChipDispatchLockTimer, onPreviewTargetNodes]);

  // Programmatic close trigger for context popover (Android hardware back button)
  useEffect(() => {
    if (contextPopoverCloseSignal !== lastContextCloseSignalRef.current) {
      lastContextCloseSignalRef.current = contextPopoverCloseSignal;
      setContextPopoverOpen(false);
    }
  }, [contextPopoverCloseSignal]);

  // Jump-to-message scroll + brief monochrome pulse highlight (from Card Detail "第 N 轮生成")
  useEffect(() => {
    if (!jumpToMessageRequest || jumpToMessageRequest.seq === lastJumpSeqRef.current) {
      return;
    }
    if (compactMobileMode) return;
    lastJumpSeqRef.current = jumpToMessageRequest.seq;
    const targetMsgId = jumpToMessageRequest.messageId;
    const container = scrollRef.current;
    const scrollAndPulse = () => {
      const escapedMsgId =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(targetMsgId)
          : targetMsgId.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const msgEl = container?.querySelector<HTMLElement>(`[data-chat-msg-id="${escapedMsgId}"]`);
      if (msgEl) {
        stickyBottomRef.current = false;
        const reducedMotion =
          typeof document !== "undefined" &&
          (document.documentElement.classList.contains("reduced-motion") ||
            document.documentElement.dataset.motion === "reduced" ||
            document.documentElement.dataset.reducedMotion === "true");
        if (typeof msgEl.scrollIntoView === "function") {
          try {
            msgEl.scrollIntoView({
              behavior: reducedMotion ? "auto" : "smooth",
              block: "center",
            });
          } catch {
            // Ignore in JSDOM
          }
        }
        setHighlightedMessageId(targetMsgId);
        if (highlightTimerRef.current !== null) {
          clearTimeout(highlightTimerRef.current);
        }
        highlightTimerRef.current = setTimeout(
          () => {
            highlightTimerRef.current = null;
            setHighlightedMessageId((cur) => (cur === targetMsgId ? null : cur));
          },
          reducedMotion ? 450 : 1400,
        );
      }
    };
    scrollAndPulse();
    onConsumeJumpRequest?.();
  }, [compactMobileMode, jumpToMessageRequest, onConsumeJumpRequest]);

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
    setMentionAnchorRect((prev) =>
      prev &&
      prev.left === left &&
      prev.bottom === bottom &&
      prev.width === width &&
      prev.maxHeight === maxHeight
        ? prev
        : { left, bottom, width, maxHeight },
    );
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

  // Measure anchor rect & dynamic maxHeight for portaled context popover ("Agent 这一轮看到的")
  const refreshContextPopoverAnchorRect = useCallback(() => {
    const anchorEl = contextRowRef.current ?? inputBoxRef.current;
    if (!anchorEl || typeof window === "undefined") return;
    const rect = anchorEl.getBoundingClientRect();
    const vv = window.visualViewport;
    const vvTop = vv?.offsetTop ?? 0;
    const vvLeft = vv?.offsetLeft ?? 0;
    const vvHeight = vv?.height ?? (window.innerHeight || 900);
    const vvWidth = vv?.width ?? (window.innerWidth || 1440);
    const layoutH = window.innerHeight || vvHeight;
    const width = Math.min(330, Math.max(200, vvWidth - 24));
    const minLeft = vvLeft + 12;
    const maxLeft = Math.max(minLeft, vvLeft + vvWidth - width - 12);
    const left = rect.width > 0 ? Math.max(minLeft, Math.min(rect.left, maxLeft)) : minLeft;
    const effectiveTop = rect.top > 0 ? rect.top : vvTop + vvHeight - 108;
    const topSafeInset = vvTop + 12;
    const bottom = Math.max(12, layoutH - effectiveTop + 8);
    const availableAbove = effectiveTop - topSafeInset - 8;
    const maxHeight = Math.max(96, Math.min(360, availableAbove));
    setContextPopoverAnchorRect((prev) =>
      prev &&
      prev.left === left &&
      prev.bottom === bottom &&
      prev.width === width &&
      prev.maxHeight === maxHeight
        ? prev
        : { left, bottom, width, maxHeight },
    );
  }, []);

  useLayoutEffect(() => {
    if (!contextPopoverVisible) return;
    void activeNodes.length;
    void compactMobileMode;
    refreshContextPopoverAnchorRect();
    if (typeof window === "undefined") return;
    const vv = window.visualViewport;
    let pendingRafId: number | null = null;
    const scheduleRefresh = () => {
      refreshContextPopoverAnchorRect();
      if (typeof window.requestAnimationFrame === "function") {
        if (pendingRafId !== null) {
          window.cancelAnimationFrame(pendingRafId);
        }
        pendingRafId = window.requestAnimationFrame(() => {
          pendingRafId = null;
          refreshContextPopoverAnchorRect();
        });
      }
    };
    const handleWindowScroll = (ev: Event) => {
      const target = ev.target;
      if (
        target instanceof Node &&
        (contextPopoverRef.current?.contains(target) || scrollRef.current?.contains(target))
      ) {
        return;
      }
      scheduleRefresh();
    };
    window.addEventListener("resize", scheduleRefresh);
    window.addEventListener("scroll", handleWindowScroll, true);
    vv?.addEventListener("resize", scheduleRefresh);
    vv?.addEventListener("scroll", scheduleRefresh);

    const panelEl =
      (contextRowRef.current ?? inputBoxRef.current)?.closest<HTMLElement>(".unified-panel") ??
      null;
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
          setContextPopoverOpen(false);
        } else {
          scheduleRefresh();
        }
      });
      mo.observe(panelEl, { attributes: true, attributeFilter: ["class"] });
    }

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        refreshContextPopoverAnchorRect();
      });
      if (contextRowRef.current) ro.observe(contextRowRef.current);
      if (panelEl) ro.observe(panelEl);
    }
    return () => {
      if (pendingRafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(pendingRafId);
        pendingRafId = null;
      }
      window.removeEventListener("resize", scheduleRefresh);
      window.removeEventListener("scroll", handleWindowScroll, true);
      vv?.removeEventListener("resize", scheduleRefresh);
      vv?.removeEventListener("scroll", scheduleRefresh);
      panelEl?.removeEventListener("transitionend", onPanelTransitionEnd);
      mo?.disconnect();
      ro?.disconnect();
    };
  }, [
    activeNodes.length,
    compactMobileMode,
    contextPopoverVisible,
    refreshContextPopoverAnchorRect,
  ]);

  // Close context popover on outside pointerdown (capture) or Escape (capture, keeping panel open)
  useEffect(() => {
    if (!contextPopoverVisible || inert) return;
    const onOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (contextPopoverRef.current?.contains(target) || contextRowRef.current?.contains(target)) {
        return;
      }
      setContextPopoverOpen(false);
    };
    const onEscapeKeyDown = (e: KeyboardEvent) => {
      if (composingRef.current || e.isComposing || e.keyCode === 229) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setContextPopoverOpen(false);
      }
    };
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    window.addEventListener("keydown", onEscapeKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onOutsidePointerDown, true);
      window.removeEventListener("keydown", onEscapeKeyDown, true);
    };
  }, [contextPopoverVisible, inert]);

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
    if (autoFocusSeq === 0) {
      lastAutoFocusSeqRef.current = 0;
      return;
    }
    if (inert || autoFocusSeq === lastAutoFocusSeqRef.current) {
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
    onConsumeAutoFocusSeq?.(autoFocusSeq);
  }, [autoFocusSeq, inert, onConsumeAutoFocusSeq]);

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

  // Auto-scroll to bottom when new messages or streaming text/steps arrive if user was near bottom
  const streamTextLen = streamingState?.chatText.length ?? 0;
  const streamOpsLen = streamingState?.appliedOpsCount ?? 0;
  const streamTurnId = streamingState?.turnId ?? null;
  const streamStepsLen = streamingState?.steps?.length ?? 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || compactMobileMode || !stickyBottomRef.current) return;
    if (messages.length + streamTextLen + streamOpsLen + streamStepsLen < 0) return;
    void streamTurnId;
    el.scrollTop = el.scrollHeight;
    savedScrollTopRef?.current.set(workspaceId, el.scrollTop);
  }, [
    compactMobileMode,
    messages.length,
    savedScrollTopRef,
    streamOpsLen,
    streamStepsLen,
    streamTextLen,
    streamTurnId,
    workspaceId,
  ]);

  useEffect(() => {
    if (inert) {
      setComposerFocused(false);
    }
  }, [inert]);

  // Auto-resize textarea cleanly (clamped tightly in mobile compact keyboard mode)
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || draftText.length < 0) return;
    el.style.height = "auto";
    const maxPx = compactMobileMode ? 68 : isMobile ? 120 : 140;
    const nextH = Math.min(maxPx, Math.max(isMobile ? 44 : 30, el.scrollHeight));
    el.style.height = `${nextH}px`;
  }, [compactMobileMode, draftText, isMobile]);

  // Release rapid-click chip dispatch lock and clear hover preview when streaming state settles
  useEffect(() => {
    void streamingStatus;
    if (isStreaming) {
      clearChipDispatchLockTimer();
      onPreviewTargetNodes?.([]);
      setContextPopoverOpen(false);
    } else {
      clearChipDispatchLockTimer();
      chipDispatchLockRef.current = false;
      setSteeringNotice(null);
      setCriticSkipClickedTurnId(null);
    }
  }, [clearChipDispatchLockTimer, isStreaming, onPreviewTargetNodes, streamingStatus]);

  useEffect(() => {
    if (criticSkipClickedTurnId !== null && exploreProgress?.turnId !== criticSkipClickedTurnId) {
      setCriticSkipClickedTurnId(null);
    }
  }, [criticSkipClickedTurnId, exploreProgress?.turnId]);

  // Also release chip dispatch lock whenever messages update (e.g. fast completion or new turn appended)
  useEffect(() => {
    void messages.length;
    clearChipDispatchLockTimer();
    chipDispatchLockRef.current = false;
  }, [clearChipDispatchLockTimer, messages.length]);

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
        const isFocused =
          typeof document !== "undefined" && el !== null && document.activeElement === el;
        const rawStart = el?.selectionStart ?? draftText.length;
        const rawEnd = el?.selectionEnd ?? rawStart;
        const shouldAppendToEnd =
          !isFocused && rawStart === 0 && rawEnd === 0 && draftText.length > 0;
        const selStart = shouldAppendToEnd ? draftText.length : rawStart;
        const selEnd = shouldAppendToEnd ? draftText.length : Math.max(selStart, rawEnd);
        const prefix = draftText.slice(0, selStart);
        const suffix = draftText.slice(selEnd);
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
    const isFocused =
      typeof document !== "undefined" && el !== null && document.activeElement === el;
    const rawStart = el?.selectionStart ?? draftText.length;
    const rawEnd = el?.selectionEnd ?? rawStart;
    const shouldAppendToEnd = !isFocused && rawStart === 0 && rawEnd === 0 && draftText.length > 0;
    const selStart = shouldAppendToEnd ? draftText.length : rawStart;
    const selEnd = shouldAppendToEnd ? draftText.length : Math.max(selStart, rawEnd);
    const prefix = draftText.slice(0, selStart);
    const suffix = draftText.slice(selEnd);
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
    if (inert) return;
    const trimmed = draftText.trim();

    // Mid-run live steering while streaming (v1.2 Explore Mode)
    if (isStreaming) {
      if (isWaitingClarification) {
        setSteeringNotice("请先确认或跳过上方澄清卡片，再继续输入");
        return;
      }
      if (trimmed.length === 0 || !onEnqueueSteering) {
        return;
      }
      const enqueued = onEnqueueSteering(trimmed);
      if (enqueued) {
        setSteeringNotice(null);
        onDraftChange("");
        setMentionTrigger(null);
        stickyBottomRef.current = true;
      } else {
        setSteeringNotice("当前阶段暂不支持中途纠偏，原输入已保留");
      }
      return;
    }

    const hasAttachments = currentAttachedSources.length > 0;
    if (trimmed.length === 0 && !hasAttachments) return;
    const effectiveMessage =
      trimmed.length > 0
        ? trimmed
        : currentAttachedSources.length === 1 && currentAttachedSources[0]?.url
          ? `请分析并拆解网页资料：${currentAttachedSources[0].url}`
          : "请分析并拆解已附资料";

    // Collect referenced node IDs via span-masked working copy across all 3 passes so longer tokens
    // like "@AI 架构" mask their matched span with "\0" and NEVER also match shorter prefixes like "@AI".
    const matchedRefs: Array<{ readonly index: number; readonly id: string }> = [];
    const seen = new Set<string>();
    const tracked = trackedMentionsByWsRef.current.get(workspaceId) ?? [];
    const trackedTokenSet = new Set<string>();
    const trackedIdSet = new Set<string>(tracked.map((entry) => entry.id));
    let workingText = effectiveMessage;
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

    const sourcesSnapshot = hasAttachments ? [...currentAttachedSources] : undefined;
    const accepted = sourcesSnapshot
      ? onSendMessage(effectiveMessage, finalRefs, sourcesSnapshot)
      : onSendMessage(effectiveMessage, finalRefs);
    if (!accepted) {
      return;
    }

    trackedMentionsByWsRef.current.delete(workspaceId);
    ingestGenerationRef.current += 1;
    setMentionTrigger(null);
    setAttachError(null);
    setSteeringNotice(null);
    stickyBottomRef.current = true;
    onDraftChange("");
    onReferencedNodeIdsChange([]);
    if (hasAttachments) {
      updateAttachedSources([]);
    }

    // Designer §6: on mobile, keep keyboard focus on input for rapid continuous brainstorming
    if (isMobile) {
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [
    activeNodes,
    currentAttachedSources,
    draftText,
    inert,
    isMobile,
    isStreaming,
    isWaitingClarification,
    nodeById,
    nodeIdRemap,
    onDraftChange,
    onEnqueueSteering,
    onReferencedNodeIdsChange,
    onSendMessage,
    referencedNodeIds,
    updateAttachedSources,
    workspaceId,
  ]);

  const handleInputChange = useCallback(
    (nextValue: string, selectionStart: number | null) => {
      onDraftChange(nextValue);
      setSteeringNotice(null);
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

      // Shift+Tab toggles 快速 ↔ 探索 when composer textarea is focused (Designer §1.1)
      if (!mentionMenuVisible && e.key === "Tab" && e.shiftKey && onChangeAgentMode) {
        e.preventDefault();
        e.stopPropagation();
        onChangeAgentMode(agentMode === "explore" ? "fast" : "explore");
        return;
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
    [
      agentMode,
      handleSubmit,
      insertMentionCandidate,
      mentionActiveIdx,
      mentionCandidates,
      mentionMenuVisible,
      onChangeAgentMode,
    ],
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

  const contextSnapshot = useMemo(
    () =>
      serializeWorkspaceGraphForAi(activeNodes, activeEdges, {
        referencedNodeIds,
        selectedNodeId: effectiveFocusNode?.id ?? null,
      }),
    [activeEdges, activeNodes, effectiveFocusNode?.id, referencedNodeIds],
  );

  const moduleCoverageStats = useMemo(() => {
    const modules = contextSnapshot.moduleCoverage;
    const expandedCount = modules.filter((m) => !m.isLeaf).length;
    return {
      modules,
      expandedCount,
      totalCount: modules.length,
    };
  }, [contextSnapshot.moduleCoverage]);

  const latestAssistantEntry = useMemo<{
    readonly message: ChatMessage;
    readonly summary: BrainstormAppliedSummary | null;
  } | null>(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m && m.role === "assistant") {
        return { message: m, summary: parseAppliedSummary(m.appliedSummaryJson) };
      }
    }
    return null;
  }, [messages]);

  const latestAssistantMessageId = latestAssistantEntry?.message.id ?? null;
  const lastMessageId = messages[messages.length - 1]?.id ?? null;
  const isLatestMessageAssistant =
    latestAssistantMessageId !== null && lastMessageId === latestAssistantMessageId;

  // Clear canvas target dashed preview immediately whenever next-step chips hide or unmount
  useEffect(() => {
    void compactMobileMode;
    void isViewingHistoricalThread;
    void latestAssistantMessageId;
    void isLatestMessageAssistant;
    onPreviewTargetNodes?.([]);
    return () => {
      onPreviewTargetNodes?.([]);
    };
  }, [
    compactMobileMode,
    isLatestMessageAssistant,
    isViewingHistoricalThread,
    latestAssistantMessageId,
    onPreviewTargetNodes,
  ]);

  const activeStreamingStep = useMemo<BrainstormLiveStepState | null>(() => {
    if (streamingState?.status !== "streaming") return null;
    const steps = streamingState.steps ?? [];
    if (steps.length === 0) return null;
    const running = steps.find((s) => s.status === "running" || s.status === "retrying");
    if (running) return running;
    const byCurrent = streamingState.currentStep
      ? steps.find((s) => s.step === streamingState.currentStep)
      : undefined;
    return byCurrent ?? steps[steps.length - 1] ?? null;
  }, [streamingState]);

  const handleNextActionChipClick = useCallback(
    (
      action: BrainstormSuggestedAction,
      sourceSummary: BrainstormAppliedSummary,
      sourceMessageId: string,
    ) => {
      if (inert || isStreaming || chipDispatchLockRef.current) return;
      chipDispatchLockRef.current = true;
      onPreviewTargetNodes?.([]);
      setContextPopoverOpen(false);
      setMentionTrigger(null);
      stickyBottomRef.current = true;

      let accepted = false;
      try {
        if (onExecuteNextAction) {
          accepted = onExecuteNextAction(action, sourceSummary, sourceMessageId);
        } else {
          const validRefs = (action.targetNodeIds ?? [])
            .map((id) => resolveCurrentNodeId(id, nodeIdRemap))
            .filter((id) => nodeById.has(id));
          accepted = onSendMessage(action.label, validRefs);
        }
      } finally {
        clearChipDispatchLockTimer();
        if (!accepted) {
          chipDispatchLockRef.current = false;
        } else {
          chipDispatchLockTimerRef.current = setTimeout(() => {
            chipDispatchLockTimerRef.current = null;
            chipDispatchLockRef.current = false;
          }, 500);
        }
      }
    },
    [
      clearChipDispatchLockTimer,
      inert,
      isStreaming,
      nodeById,
      nodeIdRemap,
      onExecuteNextAction,
      onPreviewTargetNodes,
      onSendMessage,
    ],
  );

  const handleContextModuleSelect = useCallback(
    (nodeId: string, fallbackTitle: string) => {
      const resolvedId = resolveCurrentNodeId(nodeId, nodeIdRemap);
      const targetNode = nodeById.get(resolvedId);
      setContextPopoverOpen(false);
      if (targetNode) {
        onLocateNode(targetNode.id);
        insertMentionCandidate(targetNode);
      } else {
        onLocateNode(resolvedId);
        const token = `@${fallbackTitle} `;
        const sep = draftText.length > 0 && !/\s$/.test(draftText) ? " " : "";
        onDraftChange(`${draftText}${sep}${token}`);
      }
    },
    [draftText, insertMentionCandidate, nodeById, nodeIdRemap, onDraftChange, onLocateNode],
  );

  const renderStepCard = useCallback(
    (params: {
      readonly keyId: string;
      readonly mode: "streaming" | "completed";
      readonly steps: readonly {
        readonly step: number;
        readonly id?: string;
        readonly goal: string;
        readonly status?: BrainstormStepStatus;
        readonly createdNodes: number;
        readonly updatedNodes: number;
        readonly createdEdges: number;
        readonly skippedOps: number;
        readonly reasonCode?: BrainstormStepReasonCode;
        readonly reasonText?: string;
        readonly finishReason?: "stop" | "length" | "aborted";
      }[];
      readonly stepsPlanned: number;
      readonly stepsCompleted?: number;
      readonly currentStep?: number;
      readonly defaultExpanded: boolean;
    }) => {
      const { keyId, mode, steps, stepsPlanned, stepsCompleted, currentStep, defaultExpanded } =
        params;
      const isLive = mode === "streaming";
      const totalSteps = Math.max(stepsPlanned, steps.length);
      const isExpanded = isLive ? true : (stepCardExpandedOverrides[keyId] ?? defaultExpanded);

      const completedCount =
        stepsCompleted ??
        steps.filter((s) => (s.status ?? "done") === "done" || s.status === "partial").length;

      let displayedSteps = steps;
      let hiddenLeadingStepCount = 0;
      let hiddenStepCount = 0;
      if (isLive && steps.length > MAX_STREAMING_VISIBLE_STEPS) {
        const runningIdx = steps.findIndex(
          (s) => s.status === "running" || s.status === "retrying",
        );
        const startIdx =
          runningIdx > 2 ? Math.min(runningIdx - 1, Math.max(0, steps.length - 3)) : 0;
        displayedSteps = steps.slice(startIdx, startIdx + 3);
        hiddenLeadingStepCount = startIdx;
        hiddenStepCount = Math.max(0, steps.length - (startIdx + displayedSteps.length));
      }

      const activeStepNum =
        currentStep && currentStep > 0
          ? currentStep
          : (steps.find((s) => s.status === "running" || s.status === "retrying")?.step ??
            Math.max(1, steps.length));

      const totalCreatedNodes = steps.reduce((acc, s) => acc + (s.createdNodes ?? 0), 0);
      const totalCreatedEdges = steps.reduce((acc, s) => acc + (s.createdEdges ?? 0), 0);
      const totalUpdatedNodes = steps.reduce((acc, s) => acc + (s.updatedNodes ?? 0), 0);
      const collapsedStepStatsParts: string[] = [];
      if (totalCreatedNodes > 0) collapsedStepStatsParts.push(`+${totalCreatedNodes} 节点`);
      if (totalCreatedEdges > 0) collapsedStepStatsParts.push(`+${totalCreatedEdges} 连线`);
      if (totalUpdatedNodes > 0) collapsedStepStatsParts.push(`↻${totalUpdatedNodes}`);
      const collapsedStepStats = collapsedStepStatsParts.join(" · ");
      const hasStepPartialOrSkipped = steps.some(
        (s) => s.status === "partial" || s.status === "skipped",
      );

      return (
        <div
          className={`chat-steps ${isLive ? "is-streaming" : "is-completed"} ${isExpanded ? "is-expanded" : "is-collapsed"}`.trim()}
          data-chat-step-card={keyId}
          data-step-card-mode={mode}
          data-step-card-expanded={isExpanded ? "true" : "false"}
        >
          <div className="chat-steps__head">
            <div className="chat-steps__title-group">
              {isLive ? (
                <>
                  <span className="chat-steps__title">
                    {totalSteps > 1 ? "正在展开" : "正在执行"}
                  </span>
                  {totalSteps > 0 ? (
                    <span className="chat-steps__counter" data-step-counter="true">
                      步骤 {Math.min(activeStepNum, totalSteps)} / {totalSteps}
                    </span>
                  ) : null}
                </>
              ) : (
                <>
                  <StepStatusGlyph status={hasStepPartialOrSkipped ? "partial" : "done"} />
                  <span className="chat-steps__title">执行步骤</span>
                  <span className="chat-steps__counter" data-step-counter="true">
                    {completedCount} / {Math.max(1, totalSteps)} 完成
                  </span>
                  {!isExpanded && collapsedStepStats ? (
                    <span className="chat-steps__summary-stats">{collapsedStepStats}</span>
                  ) : null}
                </>
              )}
            </div>

            {isLive ? (
              <button
                type="button"
                className="chat-steps__action-btn"
                data-step-stop-btn="true"
                onClick={onStopStreaming}
              >
                停止
              </button>
            ) : (
              <button
                type="button"
                className="chat-steps__action-btn"
                data-step-toggle={keyId}
                aria-expanded={isExpanded}
                onClick={() =>
                  setStepCardExpandedOverrides((prev) => ({
                    ...prev,
                    [keyId]: !isExpanded,
                  }))
                }
              >
                {isExpanded ? "收起" : "展开"}
              </button>
            )}
          </div>

          {isExpanded ? (
            <ul className="chat-steps__list" data-step-list="true">
              {hiddenLeadingStepCount > 0 ? (
                <li className="chat-steps__more-hint" data-step-prev-hint="true">
                  前 {hiddenLeadingStepCount} 步已完成
                </li>
              ) : null}
              {displayedSteps.length === 0 && isLive ? (
                <li className="chat-steps__row" data-step-row="preparing">
                  <div className="chat-steps__row-main">
                    <StepStatusGlyph status="running" />
                    <span className="chat-steps__goal">正在规划执行步骤…</span>
                  </div>
                </li>
              ) : (
                displayedSteps.map((st) => {
                  const status: BrainstormStepStatus = st.status ?? "done";
                  const metric = formatStepMetric(
                    st,
                    isLive && (status === "running" || status === "retrying"),
                  );
                  const reasonText = resolveStepReasonText({ ...st, status });
                  const showReason =
                    reasonText !== null &&
                    (status === "partial" ||
                      status === "skipped" ||
                      status === "retrying" ||
                      Boolean(st.reasonText));

                  return (
                    <li
                      key={`${keyId}-step-${st.id ?? st.step}-${st.goal}`}
                      className={`chat-steps__row is-${status}`}
                      data-step-row={st.step}
                      data-step-row-status={status}
                    >
                      <div className="chat-steps__row-main">
                        <StepStatusGlyph status={status} />
                        <span className="chat-steps__goal">{st.goal}</span>
                        {metric ? (
                          <span className="chat-steps__metric" data-step-metric={st.step}>
                            {metric}
                          </span>
                        ) : null}
                      </div>
                      {showReason ? (
                        <div className="chat-steps__reason" data-step-reason={st.step}>
                          {reasonText}
                        </div>
                      ) : null}
                    </li>
                  );
                })
              )}
              {hiddenStepCount > 0 ? (
                <li className="chat-steps__more-hint" data-step-more-hint="true">
                  还有 {hiddenStepCount} 步
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>
      );
    },
    [onStopStreaming, stepCardExpandedOverrides],
  );

  const renderExploreProgressCard = useCallback(
    (keyId: string, progress: ExploreLiveProgressState, isLive: boolean) => {
      const override = exploreProgressExpandedOverrides[keyId];
      // Default collapsed on completed turns; live turns start compact & expandable (Designer §3.1)
      const isExpanded = override !== undefined ? override : false;
      const totalSteps = Math.max(progress.steps.length, 4);
      const activeIdx = progress.steps.findIndex((s) => s.status === "active");
      const doneCount = progress.steps.filter(
        (s) => s.status === "done" || s.status === "degraded",
      ).length;
      const stageNumber =
        activeIdx >= 0 ? activeIdx + 1 : Math.min(totalSteps, Math.max(1, doneCount));
      const headline = formatExploreActivePhaseTitle(progress, isLive);
      const sourceCount = Math.max(progress.fetchedSourceCount, progress.sourceDomains.length);
      const statsParts: string[] = [];
      if (sourceCount > 0) {
        statsParts.push(`${sourceCount} 篇来源`);
      }
      if (progress.createdNodeCount > 0) {
        statsParts.push(`+${progress.createdNodeCount} 节点`);
      }
      const statsLabel = statsParts.join(" · ");
      const isCriticActive =
        isLive &&
        (progress.phase === "critic_self_check" ||
          progress.steps.some((s) => s.id === "critic" && s.status === "active"));
      const hasActiveCriticRow =
        isExpanded &&
        isLive &&
        progress.steps.some((s) => s.id === "critic" && s.status === "active");
      const isCriticSkipPending = criticSkipClickedTurnId === progress.turnId;
      const handleClickSkipCritic = () => {
        if (isCriticSkipPending || !onSkipExploreCritic) return;
        setCriticSkipClickedTurnId(progress.turnId);
        onSkipExploreCritic();
      };

      return (
        <section
          className={`explore-progress ${isLive ? "is-live" : "is-done"} ${isExpanded ? "is-expanded" : "is-collapsed"}`.trim()}
          data-explore-progress={isLive ? "live" : "done"}
          data-explore-phase={progress.phase}
          data-explore-expanded={isExpanded ? "true" : "false"}
          aria-label="探索进度"
        >
          <div className="explore-progress__head">
            <div className="explore-progress__head-left">
              <StepStatusGlyph
                status={
                  isLive
                    ? "running"
                    : progress.phase === "aborted" || progress.researchDegraded
                      ? "partial"
                      : "done"
                }
              />
              <span className="explore-progress__title">{headline}</span>
              {isLive ? (
                <span className="explore-progress__stage-count">
                  {stageNumber} / {totalSteps}
                </span>
              ) : null}
            </div>
            <div className="explore-progress__head-right">
              {statsLabel ? <span className="explore-progress__stats">{statsLabel}</span> : null}
              {isCriticActive && !hasActiveCriticRow && onSkipExploreCritic ? (
                <button
                  type="button"
                  className="explore-progress__skip-critic"
                  data-explore-skip-critic="true"
                  disabled={isCriticSkipPending}
                  onClick={handleClickSkipCritic}
                >
                  {isCriticSkipPending ? "已跳过" : "跳过自检"}
                </button>
              ) : null}
              <button
                type="button"
                className="explore-progress__toggle"
                data-explore-progress-toggle={keyId}
                aria-expanded={isExpanded}
                onClick={() =>
                  setExploreProgressExpandedOverrides((prev) => ({
                    ...prev,
                    [keyId]: !isExpanded,
                  }))
                }
              >
                {isExpanded ? "收起" : "展开"}
              </button>
            </div>
          </div>

          {isExpanded ? (
            <ul className="explore-progress__steps" data-explore-progress-steps="true">
              {progress.steps.map((step) => {
                const stepQueries =
                  step.id === "research" ? (step.queries ?? progress.searchQueries) : [];
                const stepDomains =
                  step.id === "research" ? (step.domains ?? progress.sourceDomains) : [];
                const safeDomains = stepDomains.filter((d) => validatePublicResearchUrl(d.url).ok);
                const isCriticRowActive =
                  isLive && step.id === "critic" && step.status === "active";
                return (
                  <li
                    key={`${keyId}-${step.id}`}
                    className={`explore-progress__step is-${step.status}`}
                    data-explore-step={step.id}
                    data-explore-step-status={step.status}
                  >
                    <div className="explore-progress__step-main">
                      <StepStatusGlyph status={mapExploreStatusToStepGlyph(step.status)} />
                      <span className="explore-progress__step-label">{step.label}</span>
                      {step.metric ? (
                        <span className="explore-progress__step-metric">{step.metric}</span>
                      ) : step.status === "pending" ? (
                        <span className="explore-progress__step-metric is-muted">待执行</span>
                      ) : null}
                      {isCriticRowActive && onSkipExploreCritic ? (
                        <button
                          type="button"
                          className="explore-progress__skip-critic"
                          data-explore-skip-critic="true"
                          data-explore-skip-critic-row="true"
                          disabled={isCriticSkipPending}
                          onClick={handleClickSkipCritic}
                        >
                          {isCriticSkipPending ? "已跳过" : "跳过自检"}
                        </button>
                      ) : null}
                    </div>

                    {step.id === "research" &&
                    (stepQueries.length > 0 || safeDomains.length > 0) ? (
                      <div className="explore-progress__tags">
                        {stepQueries.map((query) => (
                          <span
                            key={`${keyId}-q-${query}`}
                            className="explore-progress__qtag"
                            data-explore-query-chip="true"
                          >
                            ⌕ {query}
                          </span>
                        ))}
                        {safeDomains.map((dom) => (
                          <a
                            key={`${keyId}-d-${dom.url}`}
                            href={dom.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="explore-progress__dtag"
                            data-explore-domain-chip="true"
                            title={dom.title ? `${dom.title} (${dom.domain})` : dom.domain}
                            onClick={(e) => {
                              if (onOpenExternalUrl) {
                                e.preventDefault();
                                onOpenExternalUrl(dom.url);
                              }
                            }}
                          >
                            {dom.domain} ↗
                          </a>
                        ))}
                      </div>
                    ) : null}

                    {step.id === "research" && progress.researchDegraded ? (
                      <div className="explore-progress__degraded" data-explore-degraded="true">
                        {progress.researchDegradedDetail || "联网受限，已切换模型内置知识继续探索"}
                      </div>
                    ) : step.detail ? (
                      <div className="explore-progress__detail">{step.detail}</div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>
      );
    },
    [
      criticSkipClickedTurnId,
      exploreProgressExpandedOverrides,
      onOpenExternalUrl,
      onSkipExploreCritic,
    ],
  );

  const renderReceiptCard = useCallback(
    (
      messageId: string,
      turnNumber: number,
      summary: BrainstormAppliedSummary,
      partialCompleted: boolean,
    ) => {
      const isUndone = summary.undone === true;
      const isMultiStep = (summary.stepSummaries?.length ?? 0) > 1;
      const isExpanded = Boolean(expandedReceipts[messageId]);

      const mergedRows = buildMergedReceiptRows(summary.entries);
      const visibleRows = isExpanded
        ? mergedRows
        : isMultiStep
          ? []
          : mergedRows.slice(0, MAX_RECEIPT_COLLAPSED_ROWS);
      const hiddenCount = isMultiStep ? 0 : Math.max(0, mergedRows.length - visibleRows.length);
      const statsText = formatReceiptStats(summary);

      const resolvedAffectedIds = summary.affectedNodeIds
        .map((id) => resolveCurrentNodeId(id, nodeIdRemap))
        .filter((id) => nodeById.has(id));

      const canUndo = !isUndone && !isStreaming && canUndoMessage(messageId);
      const canRedo = isUndone && !isStreaming && canRedoMessage(messageId);

      const headerSuffix = isUndone ? " · 已撤回" : partialCompleted ? " · 部分完成" : "";

      const warningParts: string[] = [];
      if (summary.truncated === true) {
        warningParts.push("输出被截断");
      }
      if (summary.skippedOps > 0) {
        const topReasons = Array.from(
          new Set(summary.skipped.map((s) => formatSkipReasonLabel(s.reason))),
        ).slice(0, 2);
        const reasonSuffix = topReasons.length > 0 ? `（${topReasons.join("、")}）` : "";
        warningParts.push(`${summary.skippedOps} 项操作被跳过${reasonSuffix}`);
      }
      const warningText = warningParts.join(" · ");

      const isCompactCollapsedReceipt = isMultiStep && !isExpanded;
      const showInlineCollapsedActions = isCompactCollapsedReceipt && !isMobile;

      return (
        <div
          className={`chat-receipt ${isUndone ? "is-undone" : ""} ${isCompactCollapsedReceipt ? "is-collapsed" : ""}`.trim()}
          data-chat-receipt={messageId}
          data-receipt-undone={isUndone ? "true" : "false"}
          data-receipt-expanded={isExpanded ? "true" : "false"}
          data-receipt-multistep={isMultiStep ? "true" : "false"}
        >
          <div className="chat-receipt__head">
            <div className="chat-receipt__head-left">
              <StepStatusGlyph status={partialCompleted || isUndone ? "partial" : "done"} />
              <span className="chat-receipt__title">
                图谱 · 第 {turnNumber} 轮{headerSuffix}
              </span>
              {statsText ? <span className="chat-receipt__stats">{statsText}</span> : null}
            </div>
            <div className="chat-receipt__head-actions">
              {showInlineCollapsedActions ? (
                <>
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
                            : (getRedoDisabledTitle?.(messageId) ??
                              "仅支持重做本次会话内已撤回的操作")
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
                </>
              ) : null}
              {isMultiStep && mergedRows.length > 0 ? (
                <button
                  type="button"
                  className="chat-receipt__toggle-btn"
                  data-receipt-toggle={messageId}
                  aria-expanded={isExpanded}
                  onClick={() =>
                    setExpandedReceipts((prev) => ({ ...prev, [messageId]: !isExpanded }))
                  }
                >
                  {isExpanded ? "收起" : "展开"}
                </button>
              ) : null}
            </div>
          </div>

          {warningText.length > 0 ? (
            <div className="chat-receipt__warning" data-receipt-warning="true" role="status">
              {warningText}
            </div>
          ) : null}

          {visibleRows.length > 0 ? (
            <ul className="chat-receipt__list">
              {visibleRows.map((row, idx) => {
                if (row.kind === "merged_content_updates") {
                  const mergedKey = `${messageId}-merged-${idx}`;
                  const showAllMerged =
                    Boolean(expandedMergedUpdates[mergedKey]) || (isMultiStep && isExpanded);
                  const shownNodes = showAllMerged
                    ? row.nodes
                    : row.nodes.slice(0, MAX_MERGED_UPDATES_INLINE);
                  const hiddenMergedCount = Math.max(0, row.nodes.length - shownNodes.length);
                  return (
                    <li
                      key={mergedKey}
                      className="chat-receipt__row chat-receipt__row--merged"
                      data-receipt-merged-updates="true"
                    >
                      <span className="chat-receipt__sym" aria-hidden="true">
                        {row.symbol}
                      </span>
                      <span className="chat-receipt__merged-body">
                        <span className="chat-receipt__merged-lead">
                          {row.nodes.length} 个节点补充了正文：
                        </span>
                        {shownNodes.map((item, nIdx) => {
                          const resolvedId = resolveCurrentNodeId(item.nodeId, nodeIdRemap);
                          const exists = nodeById.has(resolvedId);
                          return (
                            <Fragment key={`${mergedKey}-n-${item.nodeId}`}>
                              {nIdx > 0 ? (
                                <span className="chat-receipt__merged-sep" aria-hidden="true">
                                  {" "}
                                  ·{" "}
                                </span>
                              ) : null}
                              {exists ? (
                                <button
                                  type="button"
                                  className="chat-receipt__node-btn"
                                  data-receipt-node-id={resolvedId}
                                  onClick={() => onLocateNode(resolvedId)}
                                >
                                  {item.title}
                                </button>
                              ) : (
                                <span className="chat-receipt__plain">{item.title}</span>
                              )}
                            </Fragment>
                          );
                        })}
                        {hiddenMergedCount > 0 ? (
                          <>
                            <span className="chat-receipt__merged-sep" aria-hidden="true">
                              {" "}
                              ·{" "}
                            </span>
                            <button
                              type="button"
                              className="chat-receipt__merged-more"
                              data-receipt-merged-expand={messageId}
                              onClick={() =>
                                setExpandedMergedUpdates((prev) => ({
                                  ...prev,
                                  [mergedKey]: true,
                                }))
                              }
                            >
                              … 其余 {hiddenMergedCount} 个
                            </button>
                          </>
                        ) : null}
                      </span>
                    </li>
                  );
                }

                const entry = row.entry;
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

          {!isMultiStep && hiddenCount > 0 ? (
            <button
              type="button"
              className="chat-receipt__more"
              data-receipt-expand={messageId}
              onClick={() => setExpandedReceipts((prev) => ({ ...prev, [messageId]: true }))}
            >
              还有 {hiddenCount} 项 ›
            </button>
          ) : !isMultiStep && isExpanded && mergedRows.length > MAX_RECEIPT_COLLAPSED_ROWS ? (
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

          {!showInlineCollapsedActions ? (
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
          ) : null}
        </div>
      );
    },
    [
      canRedoMessage,
      canUndoMessage,
      expandedMergedUpdates,
      expandedReceipts,
      getRedoDisabledTitle,
      getUndoDisabledTitle,
      isMobile,
      isStreaming,
      nodeById,
      nodeIdRemap,
      onLocateNode,
      onLocateNodes,
      onRedoMessage,
      onUndoMessage,
    ],
  );

  // Compact mobile soft-keyboard line (streaming 1-line step progress, or completed factSummary + primary chip)
  const compactStreamingLabel = useMemo(() => {
    if (streamingState?.status !== "streaming") return "";
    const total = Math.max(streamingState.stepsPlanned ?? 0, streamingState.steps?.length ?? 0);
    if (activeStreamingStep) {
      return total > 0
        ? `步骤 ${activeStreamingStep.step} / ${total} · ${activeStreamingStep.goal}`
        : activeStreamingStep.goal;
    }
    if (streamingState.appliedOpsCount > 0) {
      return `正在整理图谱… 已应用 ${streamingState.appliedOpsCount} 项`;
    }
    return "正在规划执行步骤…";
  }, [activeStreamingStep, streamingState]);

  const compactLatestCompleted = useMemo<{
    readonly text: string;
    readonly primaryAction: BrainstormSuggestedAction | null;
    readonly summary: BrainstormAppliedSummary | null;
    readonly messageId: string | null;
  }>(() => {
    if (!latestAssistantEntry) {
      return { text: "", primaryAction: null, summary: null, messageId: null };
    }
    const { message, summary } = latestAssistantEntry;
    const factText = summary?.factSummary?.trim() ?? "";
    const fallbackText = message.content.trim().split(/\r?\n/)[0]?.trim() ?? "";
    const primaryAction =
      isLatestMessageAssistant &&
      !isViewingHistoricalThread &&
      summary?.suggestedNextActions?.length
        ? (summary.suggestedNextActions.find((a) => a.primary) ?? null)
        : null;
    return {
      text: factText || fallbackText,
      primaryAction,
      summary,
      messageId: message.id,
    };
  }, [isLatestMessageAssistant, isViewingHistoricalThread, latestAssistantEntry]);

  // Context row display label (Designer §4.1)
  const contextRowDisplayLabel = useMemo(() => {
    if (isStreaming && activeStreamingStep) {
      const total = Math.max(streamingState?.stepsPlanned ?? 0, streamingState?.steps?.length ?? 0);
      return total > 0
        ? `步骤 ${activeStreamingStep.step} / ${total} · ${activeStreamingStep.goal}`
        : activeStreamingStep.goal;
    }
    const focusTitle = effectiveFocusNode ? getNodeDisplayTitle(effectiveFocusNode) : "";
    const { expandedCount, totalCount } = moduleCoverageStats;
    if (focusTitle.length > 0) {
      if (totalCount > 0 && expandedCount < totalCount) {
        return `聚焦 ${focusTitle} · 已展开 ${expandedCount} / ${totalCount} 个模块`;
      }
      if (totalCount > 0 && expandedCount >= totalCount) {
        return `聚焦 ${focusTitle} · 共 ${activeNodes.length} 个节点`;
      }
      return `聚焦 ${focusTitle} · ${activeNodes.length} 个节点`;
    }
    if (totalCount > 0 && expandedCount < totalCount) {
      return `已展开 ${expandedCount} / ${totalCount} 个模块`;
    }
    return `${activeNodes.length} 个节点`;
  }, [
    activeNodes.length,
    activeStreamingStep,
    effectiveFocusNode,
    isStreaming,
    moduleCoverageStats,
    streamingState?.steps?.length,
    streamingState?.stepsPlanned,
  ]);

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

      {/* Mobile Compact Soft-Keyboard Preview (Designer §5.3: 1-line live step + stop OR factSummary + primary chip) */}
      {compactMobileMode ? (
        <div className="brainstorm-chat__compact-preview" data-chat-compact-preview="true">
          {isStreaming ? (
            <div
              className="brainstorm-chat__compact-row brainstorm-chat__compact-row--streaming"
              data-chat-compact-streaming="true"
            >
              <span className="brainstorm-chat__breath-dot" aria-hidden="true" />
              <span className="brainstorm-chat__compact-line">{compactStreamingLabel}</span>
              <button
                type="button"
                className="brainstorm-chat__compact-stop-btn"
                data-compact-stop-btn="true"
                onClick={onStopStreaming}
              >
                停止
              </button>
            </div>
          ) : compactLatestCompleted.text ? (
            <div
              className="brainstorm-chat__compact-row brainstorm-chat__compact-row--done"
              data-chat-compact-done="true"
            >
              <span className="brainstorm-chat__compact-line">{compactLatestCompleted.text}</span>
              {compactLatestCompleted.primaryAction &&
              compactLatestCompleted.summary &&
              compactLatestCompleted.messageId ? (
                <button
                  type="button"
                  className={`brainstorm-chat__compact-chip ${compactLatestCompleted.primaryAction.primary ? "" : "brainstorm-chat__compact-chip--secondary"}`.trim()}
                  data-compact-next-chip="true"
                  data-compact-next-primary={
                    compactLatestCompleted.primaryAction.primary ? "true" : "false"
                  }
                  onClick={() => {
                    if (
                      compactLatestCompleted.primaryAction &&
                      compactLatestCompleted.summary &&
                      compactLatestCompleted.messageId
                    ) {
                      handleNextActionChipClick(
                        compactLatestCompleted.primaryAction,
                        compactLatestCompleted.summary,
                        compactLatestCompleted.messageId,
                      );
                    }
                  }}
                >
                  <span className="chat-next-chip__label">
                    {compactLatestCompleted.primaryAction.label}
                  </span>
                </button>
              ) : null}
            </div>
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
            const isHighlighted = highlightedMessageId === msg.id;
            if (msg.role === "user") {
              const isChipMsg = Boolean(chipTriggeredUserMsgIds?.has(msg.id));
              return (
                <div
                  key={msg.id}
                  className={`chat-msg chat-msg--user ${isHighlighted ? "is-highlighted" : ""}`.trim()}
                  data-chat-msg-id={msg.id}
                  data-chat-msg-highlighted={isHighlighted ? "true" : undefined}
                >
                  <div
                    className={`chat-msg__bubble ${isChipMsg ? "chat-msg__bubble--chip" : ""}`.trim()}
                    data-chat-bubble-style={isChipMsg ? "outlined-chip" : "solid"}
                  >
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
            const hasFactSummary = Boolean(summary?.factSummary && summary.factSummary.length > 0);
            const factParts =
              hasFactSummary && summary?.factSummary
                ? splitFactSummaryPrefix(summary.factSummary)
                : null;
            const honestSupplement =
              hasFactSummary &&
              summary?.honestSupplement &&
              summary.honestSupplement !== summary.factSummary
                ? summary.honestSupplement
                : null;

            const stepSummaries = summary?.stepSummaries ?? [];
            const showStepCard =
              summary !== null &&
              stepSummaries.length > 0 &&
              (stepSummaries.length > 1 || hasAbnormalStepSummaries(summary));

            const isLatestAssistant = msg.id === latestAssistantMessageId;
            const suggestedActions =
              isLatestAssistant &&
              isLatestMessageAssistant &&
              !isStreaming &&
              !isViewingHistoricalThread &&
              summary
                ? (summary.suggestedNextActions ?? []).slice(0, 2)
                : [];
            let primaryClaimed = false;

            const boundClarifications = resolvedClarifications.filter(
              (item) => item.assistantMessageId === msg.id,
            );

            return (
              <Fragment key={msg.id}>
                {boundClarifications.map((item) => (
                  <div
                    key={`clarify-resolved-${item.turnId}-${item.toolCallId}`}
                    className="chat-msg chat-msg--ai chat-msg--clarify"
                    data-chat-clarify-turn={item.turnId}
                  >
                    <ExploreClarifyCard
                      key={`${item.turnId}:${item.toolCallId}`}
                      requestId={`${item.turnId}:${item.toolCallId}`}
                      questions={item.questions}
                      summary={item.summary}
                      submission={item.submission}
                      summaryLine={item.summaryLine}
                      onSubmit={(sub) => onSubmitClarification?.(sub, item.turnId)}
                      onSkip={(sub) => onSkipClarification?.(sub, item.turnId)}
                    />
                  </div>
                ))}
                <div
                  className={`chat-msg chat-msg--ai ${isHighlighted ? "is-highlighted" : ""}`.trim()}
                  data-chat-msg-id={msg.id}
                  data-chat-msg-highlighted={isHighlighted ? "true" : undefined}
                >
                  {hasFactSummary && factParts ? (
                    <div className="chat-msg__fact-block">
                      <p className="chat-msg__fact" data-chat-fact-summary="true">
                        {factParts.prefix ? (
                          <strong className="chat-msg__fact-prefix">{factParts.prefix}</strong>
                        ) : null}
                        <span>{factParts.rest}</span>
                      </p>
                      {honestSupplement ? (
                        <p className="chat-msg__supplement" data-chat-honest-supplement="true">
                          {honestSupplement}
                        </p>
                      ) : null}
                    </div>
                  ) : msg.content.trim().length > 0 ? (
                    <div className="chat-msg__ai-text">
                      <SafeMarkdown content={msg.content} />
                    </div>
                  ) : null}

                  {completedExploreProgressByMessageId?.[msg.id]
                    ? renderExploreProgressCard(
                        `done-explore-${msg.id}`,
                        completedExploreProgressByMessageId[msg.id] as ExploreLiveProgressState,
                        false,
                      )
                    : showStepCard && summary
                      ? renderStepCard({
                          keyId: msg.id,
                          mode: "completed",
                          steps: stepSummaries,
                          stepsPlanned: Math.max(summary.stepsPlanned ?? 0, stepSummaries.length),
                          ...(summary.stepsCompleted !== undefined
                            ? { stepsCompleted: summary.stepsCompleted }
                            : {}),
                          defaultExpanded: isLatestAssistant && !isStreaming,
                        })
                      : null}

                  {showReceipt
                    ? renderReceiptCard(
                        msg.id,
                        turnNum,
                        summary,
                        Boolean(failedInfo?.partialCompleted),
                      )
                    : null}

                  {suggestedActions.length > 0 && summary ? (
                    <div className="chat-next-actions" data-chat-next-actions="true">
                      {suggestedActions.map((action) => {
                        const isPrimary = action.primary && !primaryClaimed;
                        if (isPrimary) {
                          primaryClaimed = true;
                        }
                        const resolvedTargets = (action.targetNodeIds ?? [])
                          .map((id) => resolveCurrentNodeId(id, nodeIdRemap))
                          .filter((id) => nodeById.has(id));
                        return (
                          <button
                            key={`${msg.id}-next-${action.kind}-${action.label}`}
                            type="button"
                            className={`chat-next-chip ${isPrimary ? "chat-next-chip--primary" : "chat-next-chip--secondary"}`}
                            data-chat-next-chip={action.kind}
                            data-chat-next-primary={isPrimary ? "true" : "false"}
                            disabled={isStreaming}
                            onMouseEnter={() => {
                              if (resolvedTargets.length > 0) {
                                onPreviewTargetNodes?.(resolvedTargets);
                              }
                            }}
                            onMouseLeave={() => onPreviewTargetNodes?.([])}
                            onFocus={() => {
                              if (resolvedTargets.length > 0) {
                                onPreviewTargetNodes?.(resolvedTargets);
                              }
                            }}
                            onBlur={() => onPreviewTargetNodes?.([])}
                            onClick={() => handleNextActionChipClick(action, summary, msg.id)}
                          >
                            <span className="chat-next-chip__label">{action.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {failedInfo && !suggestedActions.some((a) => a.kind === "retry_failed") ? (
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
              </Fragment>
            );
          })}

          {/* Unbound resolved clarifications (e.g. standalone panel usage without assistantMessageId) */}
          {!isViewingHistoricalThread
            ? resolvedClarifications
                .filter(
                  (item) =>
                    !item.assistantMessageId &&
                    (!streamingState || item.turnId !== streamingState.turnId),
                )
                .map((item) => (
                  <div
                    key={`clarify-resolved-${item.turnId}-${item.toolCallId}`}
                    className="chat-msg chat-msg--ai chat-msg--clarify"
                    data-chat-clarify-turn={item.turnId}
                  >
                    <ExploreClarifyCard
                      key={`${item.turnId}:${item.toolCallId}`}
                      requestId={`${item.turnId}:${item.toolCallId}`}
                      questions={item.questions}
                      summary={item.summary}
                      submission={item.submission}
                      summaryLine={item.summaryLine}
                      onSubmit={(sub) => onSubmitClarification?.(sub, item.turnId)}
                      onSkip={(sub) => onSkipClarification?.(sub, item.turnId)}
                    />
                  </div>
                ))
            : null}

          {/* Live in-flight turn */}
          {!isViewingHistoricalThread && streamingState && streamingState.status === "streaming" ? (
            <>
              {!messages.some((m) => m.id === streamingState.userMessageId) ? (
                <div
                  className="chat-msg chat-msg--user"
                  data-chat-msg-id={streamingState.userMessageId}
                >
                  <div
                    className={`chat-msg__bubble ${streamingState.chipTriggered ? "chat-msg__bubble--chip" : ""}`.trim()}
                    data-chat-bubble-style={
                      streamingState.chipTriggered ? "outlined-chip" : "solid"
                    }
                  >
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

              {resolvedClarifications
                .filter(
                  (item) =>
                    item.turnId === streamingState.turnId &&
                    (!item.assistantMessageId ||
                      !messages.some((m) => m.id === item.assistantMessageId)),
                )
                .map((item) => (
                  <div
                    key={`clarify-resolved-live-${item.turnId}-${item.toolCallId}`}
                    className="chat-msg chat-msg--ai chat-msg--clarify"
                    data-chat-clarify-turn={item.turnId}
                  >
                    <ExploreClarifyCard
                      key={`${item.turnId}:${item.toolCallId}`}
                      requestId={`${item.turnId}:${item.toolCallId}`}
                      questions={item.questions}
                      summary={item.summary}
                      submission={item.submission}
                      summaryLine={item.summaryLine}
                      onSubmit={(sub) => onSubmitClarification?.(sub, item.turnId)}
                      onSkip={(sub) => onSkipClarification?.(sub, item.turnId)}
                    />
                  </div>
                ))}

              {pendingClarification && pendingClarification.submission === null ? (
                <div
                  className="chat-msg chat-msg--ai chat-msg--clarify"
                  data-chat-clarify-pending="true"
                  data-chat-clarify-turn={pendingClarification.turnId}
                >
                  <ExploreClarifyCard
                    key={`${pendingClarification.turnId}:${pendingClarification.toolCallId}`}
                    requestId={`${pendingClarification.turnId}:${pendingClarification.toolCallId}`}
                    questions={pendingClarification.questions}
                    summary={pendingClarification.summary}
                    submission={pendingClarification.submission}
                    summaryLine={pendingClarification.summaryLine}
                    onSubmit={(sub) => onSubmitClarification?.(sub, pendingClarification.turnId)}
                    onSkip={(sub) => onSkipClarification?.(sub, pendingClarification.turnId)}
                  />
                </div>
              ) : null}

              {steeringChips
                .filter((chip) => chip.turnId === streamingState.turnId)
                .map((chip) => (
                  <div
                    key={chip.id}
                    className="chat-msg chat-msg--steering"
                    data-chat-steering-chip="true"
                  >
                    <span className="chat-steering-pill">已补充纠偏 · {chip.text}</span>
                  </div>
                ))}

              {!pendingClarification || pendingClarification.submission !== null ? (
                <div
                  className="chat-msg chat-msg--ai is-streaming"
                  data-chat-streaming="true"
                  data-chat-msg-id={streamingState.assistantMessageId}
                >
                  {exploreProgress && exploreProgress.mode === "explore"
                    ? renderExploreProgressCard(
                        `live-explore-${streamingState.turnId}`,
                        exploreProgress,
                        true,
                      )
                    : renderStepCard({
                        keyId: `live-${streamingState.turnId}`,
                        mode: "streaming",
                        steps: streamingState.steps ?? [],
                        stepsPlanned: Math.max(
                          streamingState.stepsPlanned ?? 0,
                          streamingState.steps?.length ?? 0,
                        ),
                        ...(streamingState.currentStep !== undefined
                          ? { currentStep: streamingState.currentStep }
                          : {}),
                        defaultExpanded: true,
                      })}
                </div>
              ) : null}
            </>
          ) : !isViewingHistoricalThread &&
            pendingClarification &&
            pendingClarification.submission === null ? (
            <div
              className="chat-msg chat-msg--ai chat-msg--clarify"
              data-chat-clarify-pending="true"
              data-chat-clarify-turn={pendingClarification.turnId}
            >
              <ExploreClarifyCard
                key={`${pendingClarification.turnId}:${pendingClarification.toolCallId}`}
                requestId={`${pendingClarification.turnId}:${pendingClarification.toolCallId}`}
                questions={pendingClarification.questions}
                summary={pendingClarification.summary}
                submission={pendingClarification.submission}
                summaryLine={pendingClarification.summaryLine}
                onSubmit={(sub) => onSubmitClarification?.(sub, pendingClarification.turnId)}
                onSkip={(sub) => onSkipClarification?.(sub, pendingClarification.turnId)}
              />
            </div>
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

        {/* Context Row (clickable dotted-underline trigger for "Agent 这一轮看到的"; hidden in compact mobile keyboard mode) */}
        {!compactMobileMode ? (
          <div
            ref={contextRowRef}
            className="brainstorm-chat__context-row"
            data-chat-context-row="true"
          >
            <div className="brainstorm-chat__context-left">
              <button
                type="button"
                className={`brainstorm-chat__focus-btn brainstorm-chat__context-trigger ${contextPopoverVisible ? "is-open" : ""}`.trim()}
                data-chat-focus-btn="true"
                data-chat-context-trigger="true"
                aria-haspopup="dialog"
                aria-expanded={contextPopoverVisible}
                title="查看 Agent 这一轮看到的上下文"
                onClick={() => {
                  if (inert) return;
                  setMentionTrigger(null);
                  setModelMenuOpen(false);
                  setContextPopoverOpen((prev) => !prev);
                }}
              >
                <span className="brainstorm-chat__focus-label">{contextRowDisplayLabel}</span>
              </button>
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
                      setContextPopoverOpen(false);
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

        {/* Composer Input Box (v1.2 two-row monochrome composer: attachments + textarea + mode/research/actions toolbar) */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: file drop zone wrapping interactive composer textarea and file attach button */}
        <div
          ref={inputBoxRef}
          className={`brainstorm-chat__input-box brainstorm-chat__input-box--v12 ${composerDragOver ? "is-drag-over" : ""}`.trim()}
          data-composer-mode={agentMode}
          onDragOver={handleComposerDragOver}
          onDragLeave={handleComposerDragLeave}
          onDrop={handleComposerDrop}
        >
          {currentAttachedSources.length > 0 ? (
            <div className="brainstorm-chat__attachments" data-chat-attachments="true">
              {currentAttachedSources.map((src) => (
                <span
                  key={src.id}
                  className="brainstorm-chat__attachment-pill"
                  data-attached-source-kind={src.kind}
                  data-attached-source-id={src.id}
                  title={src.url ?? src.title}
                >
                  <span className="brainstorm-chat__attachment-label">{src.label}</span>
                  <button
                    type="button"
                    className="brainstorm-chat__attachment-remove"
                    aria-label={`移除资料 ${src.label}`}
                    data-remove-attachment={src.id}
                    onClick={() => removeAttachedSource(src.id)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          {attachError ? (
            <div
              className="brainstorm-chat__attach-error"
              role="status"
              data-chat-attach-error="true"
            >
              <span>{attachError}</span>
              <button
                type="button"
                className="brainstorm-chat__attach-error-close"
                aria-label="关闭提示"
                onClick={() => setAttachError(null)}
              >
                ×
              </button>
            </div>
          ) : null}

          {steeringNotice ? (
            <div
              className="brainstorm-chat__attach-error"
              role="status"
              data-chat-steering-notice="true"
            >
              <span>{steeringNotice}</span>
              <button
                type="button"
                className="brainstorm-chat__attach-error-close"
                aria-label="关闭提示"
                onClick={() => setSteeringNotice(null)}
              >
                ×
              </button>
            </div>
          ) : null}

          <textarea
            ref={textareaRef}
            className="brainstorm-chat__textarea brainstorm-chat__textarea--v12"
            aria-label="Brainstorm 对话输入框"
            data-brainstorm-input="true"
            rows={1}
            enterKeyHint={isMobile ? "send" : undefined}
            placeholder={
              isWaitingClarification
                ? isMobile
                  ? "请先确认或跳过上方澄清…"
                  : "请先确认或跳过上方澄清卡片，再继续输入…"
                : isStreaming
                  ? exploreProgress?.mode === "explore"
                    ? isMobile
                      ? "随时补充纠偏…"
                      : "探索进行中，可随时输入补充纠偏…"
                    : isMobile
                      ? "正在生成…"
                      : "正在生成中…"
                  : agentMode === "explore"
                    ? isMobile
                      ? "输入想深度探索的主题…"
                      : "输入想深度探索的主题，我会先反问再调研建图…"
                    : isMobile
                      ? "继续说…"
                      : "输入想法、拆解目标，或输入 @ 引用画布节点…"
            }
            value={draftText}
            onFocus={() => {
              setComposerFocused(true);
              onEditableFocusChange?.(true);
            }}
            onBlur={() => {
              setComposerFocused(false);
              onEditableFocusChange?.(false);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              lastCompositionEndAtRef.current = performance.now();
            }}
            onPaste={handleComposerPaste}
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

          <input
            ref={fileInputRef}
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            className="sr-only"
            aria-label="导入 Markdown 或文本文件"
            data-chat-file-input="true"
            onChange={handleFileInputChange}
          />

          <div className="brainstorm-chat__toolbar" data-chat-composer-toolbar="true">
            <div className="brainstorm-chat__toolbar-left">
              <fieldset
                className="brainstorm-chat__mode-pill unstyled-fieldset"
                aria-label="对话模式"
                data-agent-mode-switch="true"
              >
                <button
                  type="button"
                  className={`brainstorm-chat__mode-btn ${agentMode === "fast" ? "is-active" : ""}`.trim()}
                  data-agent-mode-option="fast"
                  aria-pressed={agentMode === "fast"}
                  onClick={() => onChangeAgentMode?.("fast")}
                >
                  快速
                </button>
                <button
                  type="button"
                  className={`brainstorm-chat__mode-btn brainstorm-chat__mode-btn--explore ${agentMode === "explore" ? "is-active" : ""}`.trim()}
                  data-agent-mode-option="explore"
                  aria-pressed={agentMode === "explore"}
                  onClick={() => onChangeAgentMode?.("explore")}
                >
                  探索
                </button>
              </fieldset>

              {(() => {
                const chipInfo = formatSearchChipLabels(searchProvider, savedSearchKeyProviders);
                return (
                  <button
                    type="button"
                    className={`brainstorm-chat__research-chip ${chipInfo.enabled ? "is-enabled" : "is-off"}`.trim()}
                    data-research-status-chip="true"
                    data-research-provider={searchProvider}
                    title="打开联网研究设置"
                    onClick={() => onOpenResearchSettings?.()}
                  >
                    <span
                      className={`brainstorm-chat__research-dot ${chipInfo.enabled ? "is-solid" : "is-hollow"}`.trim()}
                      aria-hidden="true"
                    />
                    <span className="brainstorm-chat__research-label-full">{chipInfo.full}</span>
                    <span className="brainstorm-chat__research-label-short">{chipInfo.short}</span>
                  </button>
                );
              })()}

              <button
                type="button"
                className="brainstorm-chat__attach-btn"
                data-chat-attach-btn="true"
                aria-label="添加 Markdown 或文本资料"
                title="导入 .md / .txt 资料"
                disabled={isStreaming}
                onClick={() => fileInputRef.current?.click()}
              >
                + 资料
              </button>
            </div>

            <div className="brainstorm-chat__toolbar-right">
              {isStreaming ? (
                <>
                  {!isWaitingClarification && onEnqueueSteering && draftText.trim().length > 0 ? (
                    <button
                      type="button"
                      className="brainstorm-chat__steer-btn"
                      data-chat-steer-btn="true"
                      aria-label="发送纠偏"
                      title="补充纠偏"
                      onClick={handleSubmit}
                    >
                      纠偏
                    </button>
                  ) : null}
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
                </>
              ) : (
                <button
                  type="button"
                  className={`brainstorm-chat__send-btn ${draftText.trim().length > 0 || currentAttachedSources.length > 0 ? "is-ready" : ""}`.trim()}
                  data-chat-send-btn="true"
                  aria-label="发送"
                  title="发送"
                  disabled={draftText.trim().length === 0 && currentAttachedSources.length === 0}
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
          </div>
        </div>

        {/* Desktop-only Keyboard Hint Row: reveals when composer is focused and empty */}
        {!isMobile ? (
          <div
            className={`brainstorm-chat__hints ${composerFocused && draftText.length === 0 ? "is-visible" : ""}`.trim()}
            data-chat-hints-visible={composerFocused && draftText.length === 0 ? "true" : "false"}
            aria-hidden="true"
          >
            <span>↵ 发送 · ⇧Tab 切探索 · @ 引用节点</span>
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

      {/* Portaled Context Transparency Popover ("Agent 这一轮看到的", z-index 45, inert-safe) */}
      {contextPopoverVisible && contextPopoverAnchorRect
        ? (() => {
            const scopeDesc = effectiveFocusNode ? "聚焦节点及其下两层" : "当前画布全貌";
            const recentMsgCount = Math.min(messages.length, 20);
            const hasPinned = Boolean(
              pinnedFocusNodeId &&
                nodeById.has(resolveCurrentNodeId(pinnedFocusNodeId, nodeIdRemap)),
            );
            const popoverNode = (
              <div
                ref={contextPopoverRef}
                className="brainstorm-context-popover"
                role="dialog"
                aria-label="Agent 这一轮看到的"
                data-chat-context-popover="true"
                data-ui-overlay="true"
                style={{
                  left: `${contextPopoverAnchorRect.left}px`,
                  bottom: `${contextPopoverAnchorRect.bottom}px`,
                  width: `${contextPopoverAnchorRect.width}px`,
                  maxHeight: `${contextPopoverAnchorRect.maxHeight}px`,
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                }}
              >
                <div className="brainstorm-context-popover__head">
                  <div className="brainstorm-context-popover__title">Agent 这一轮看到的</div>
                  {hasPinned ? (
                    <button
                      type="button"
                      className="brainstorm-context-popover__clear-btn"
                      data-context-clear-focus="true"
                      onClick={() => {
                        onClearFocusNode();
                        setContextPopoverOpen(false);
                      }}
                    >
                      清除聚焦
                    </button>
                  ) : null}
                </div>
                <div className="brainstorm-context-popover__meta" data-context-popover-meta="true">
                  {scopeDesc} · {activeNodes.length} 个节点 · 最近 {recentMsgCount} 条消息
                </div>

                {moduleCoverageStats.modules.length > 0 ? (
                  <ul className="brainstorm-context-popover__list" data-context-module-list="true">
                    {moduleCoverageStats.modules.map((mod) => {
                      const depthDots = Math.min(3, Math.max(1, mod.maxSubtreeDepth));
                      return (
                        <li key={mod.nodeId} className="brainstorm-context-popover__row">
                          <button
                            type="button"
                            className={`brainstorm-context-popover__item ${mod.isLeaf ? "is-leaf" : "is-expanded"}`}
                            data-context-module-id={mod.nodeId}
                            data-context-module-depth={depthDots}
                            onClick={() => handleContextModuleSelect(mod.nodeId, mod.title)}
                          >
                            <span className="brainstorm-context-popover__name">{mod.title}</span>
                            <span
                              className="brainstorm-context-popover__dots"
                              role="img"
                              aria-label={`深度 ${depthDots} / 3`}
                            >
                              {[1, 2, 3].map((level) => (
                                <span
                                  key={level}
                                  className={`brainstorm-context-popover__dot ${level <= depthDots ? "is-filled" : ""}`.trim()}
                                  aria-hidden="true"
                                />
                              ))}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="brainstorm-context-popover__empty">
                    当前画布暂无一级模块（共 {activeNodes.length} 个节点）
                  </div>
                )}
              </div>
            );
            return typeof document !== "undefined"
              ? createPortal(popoverNode, document.body)
              : popoverNode;
          })()
        : null}
    </div>
  );
});
