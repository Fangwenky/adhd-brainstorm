import { composeMarkdownDoc } from "../markdown/nodeDocument.js";
import type { ContextMessage } from "../model/adapter.js";
import {
  type CanvasEdge,
  type CanvasEdgeKind,
  type CanvasNode,
  hasAiAnswer,
  isNoteLikeKind,
  type TableNode,
  type TimelineTaskNode,
} from "../schema/domain.js";
import { serializeTableToMarkdown } from "./convert.js";

export const DEFAULT_MAX_ANCESTOR_DEPTH = 32;
export const DEFAULT_MAX_CONTEXT_CHARS = 24_000;
export const DEFAULT_MAX_CROSS_LINK_NODES = 8;

export interface BranchEdgeLike {
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly kind: CanvasEdgeKind;
  readonly deletedAt?: number | null;
}

export interface PromptGraph {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
}

export interface BuildPromptOptions {
  maxDepth?: number;
  maxContextChars?: number;
  systemPrompt?: string;
  promptOverride?: string;
  includeCrossLinks?: boolean;
  maxCrossLinkNodes?: number;
}

export interface IncludedCrossLinkNode {
  readonly id: string;
  readonly title: string;
}

export interface BuildPromptMessagesResult {
  readonly messages: ContextMessage[];
  readonly includedCrossLinkNodes: readonly IncludedCrossLinkNode[];
}

type NodeRenderMode =
  | { readonly kind: "full" }
  | { readonly kind: "summary" }
  | { readonly kind: "dropped" }
  | {
      readonly kind: "excerpt";
      readonly promptMaxChars: number;
      readonly bodyMaxChars: number;
    };

const DEFAULT_EXCERPT_CHARS = 240;
const RELATED_NODE_FULL_MAX_CHARS = 1_200;
const MERGE_BRANCHES_HEADER = "以下是需要你综合对比/汇聚的并行探索分支：\n";
const RELATED_NODES_HEADER = "以下是与当前卡片直接关联的参考内容：\n";
const SUMMARY_PREFIX = "[摘要] ";
const BRANCH_PROMPT_PREFIX = "[提问] ";
const BRANCH_BODY_PREFIX = "[结论] ";

function isAiTurnNode(node: CanvasNode): boolean {
  return isNoteLikeKind(node.kind) && hasAiAnswer(node) && Boolean(node.prompt?.trim());
}

function resolveNodeDisplayTitle(node: CanvasNode): string {
  const cleanTitle = sanitizeInlineText(node.title);
  if (cleanTitle.length > 0) {
    return cleanTitle;
  }
  if (isNoteLikeKind(node.kind)) {
    const cleanPrompt = sanitizeInlineText(node.prompt ?? "");
    if (cleanPrompt.length > 0) {
      return cleanPrompt;
    }
  }
  return node.id;
}

/**
 * Checks whether adding a directed `branch` edge `sourceId -> targetId` would introduce a cycle.
 *
 * - Rejects self-loops (`sourceId === targetId`) and cycles of any length.
 * - Ignores `kind === "cross_link"` edges and soft-deleted edges.
 */
export function wouldCreateCycle(
  edges: readonly BranchEdgeLike[],
  sourceId: string,
  targetId: string,
): boolean {
  if (sourceId === targetId) {
    return true;
  }

  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.kind !== "branch" || (edge.deletedAt !== null && edge.deletedAt !== undefined)) {
      continue;
    }
    const targets = outgoing.get(edge.sourceNodeId);
    if (targets) {
      targets.push(edge.targetNodeId);
    } else {
      outgoing.set(edge.sourceNodeId, [edge.targetNodeId]);
    }
  }

  const visited = new Set<string>();
  const queue: string[] = [targetId];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === undefined) {
      break;
    }
    if (current === sourceId) {
      return true;
    }
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);
    const nextNodes = outgoing.get(current);
    if (nextNodes) {
      for (const next of nextNodes) {
        if (!visited.has(next)) {
          queue.push(next);
        }
      }
    }
  }

  return false;
}

function compareNodesDeterministic(a: CanvasNode, b: CanvasNode): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  if (a.id < b.id) {
    return -1;
  }
  if (a.id > b.id) {
    return 1;
  }
  return 0;
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function escapeClosingTags(content: string): string {
  return content.replace(/<\/(related|branch)(\s*)>/gi, (_match, tag: string, ws: string) => {
    return `&lt;/${tag}${ws}&gt;`;
  });
}

function formatHeadTailExcerpt(text: string, maxChars: number): string {
  const limit = Math.max(0, Math.floor(maxChars));
  if (limit === 0) {
    return "";
  }
  const trimmed = text.trim();
  if (trimmed.length <= limit) {
    return trimmed;
  }
  if (limit === 1) {
    return "…";
  }
  const marker = "\n…[已省略]…\n";
  if (limit <= marker.length + 8) {
    return `${trimmed.slice(0, limit - 1)}…`;
  }
  const budget = limit - marker.length;
  const headLen = Math.ceil(budget * 0.6);
  const tailLen = budget - headLen;
  return `${trimmed.slice(0, headLen)}${marker}${trimmed.slice(trimmed.length - tailLen)}`;
}

function formatTimelineBody(node: TimelineTaskNode): string {
  const parts: string[] = [];
  if (node.content.trim().length > 0) {
    parts.push(node.content.trim());
  }
  if (node.timeline.items.length > 0) {
    const itemLines = node.timeline.items.map(
      (item) => `- [${item.status}] ${item.title} (${item.priority})`,
    );
    parts.push(itemLines.join("\n"));
  } else if (parts.length === 0 && node.summary.trim().length > 0) {
    parts.push(node.summary.trim());
  }
  return parts.join("\n");
}

function sanitizeInlineText(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function formatTableBody(node: TableNode): string {
  const parts: string[] = [];
  if (node.table.caption) {
    const cleanCaption = sanitizeInlineText(node.table.caption);
    if (cleanCaption.length > 0) {
      parts.push(cleanCaption);
    }
  }
  const markdownTable = serializeTableToMarkdown(node.table).trim();
  if (markdownTable.length > 0) {
    parts.push(markdownTable);
  } else if (node.content.trim().length > 0) {
    parts.push(node.content.trim());
  } else if (node.summary.trim().length > 0) {
    parts.push(node.summary.trim());
  }
  return parts.join("\n");
}

function formatReferenceHeader(node: CanvasNode): string {
  const title = sanitizeInlineText(node.title) || node.id;
  if (node.kind === "table") {
    return `[参考表格: ${title}]`;
  }
  return `[参考笔记/任务块: ${title}]`;
}

function resolveFullNodeBody(node: CanvasNode, bodyCache?: Map<string, string>): string {
  if (bodyCache) {
    const cached = bodyCache.get(node.id);
    if (cached !== undefined) {
      return cached;
    }
  }
  let body: string;
  if (node.kind === "timeline_task") {
    body = formatTimelineBody(node);
  } else if (node.kind === "table") {
    body = formatTableBody(node);
  } else {
    body = node.content.trim();
  }
  bodyCache?.set(node.id, body);
  return body;
}

function resolveNodeBody(
  node: CanvasNode,
  mode: NodeRenderMode,
  bodyCache?: Map<string, string>,
): string {
  const fullBody = resolveFullNodeBody(node, bodyCache);

  if (mode.kind === "full") {
    return fullBody;
  }
  if (mode.kind === "dropped") {
    return "";
  }
  if (mode.kind === "excerpt") {
    return formatHeadTailExcerpt(fullBody, mode.bodyMaxChars);
  }
  // mode.kind === "summary": cap output so the `[摘要] ` wrapper never inflates length above fullBody.
  const summary = node.summary.trim();
  const maxAllowed = Math.min(fullBody.length, DEFAULT_EXCERPT_CHARS);
  if (summary.length > 0 && maxAllowed > SUMMARY_PREFIX.length) {
    const summaryExcerpt = formatHeadTailExcerpt(summary, maxAllowed - SUMMARY_PREFIX.length);
    if (
      summaryExcerpt.length > 0 &&
      SUMMARY_PREFIX.length + summaryExcerpt.length <= fullBody.length
    ) {
      return `${SUMMARY_PREFIX}${summaryExcerpt}`;
    }
  }
  return formatHeadTailExcerpt(fullBody, maxAllowed);
}

function resolveNodePrompt(node: CanvasNode, mode: NodeRenderMode): string {
  if (!isAiTurnNode(node)) {
    return "";
  }
  const prompt = (node.prompt ?? "").trim();
  if (mode.kind === "dropped") {
    return "";
  }
  if (mode.kind === "summary") {
    return formatHeadTailExcerpt(prompt, Math.min(prompt.length, DEFAULT_EXCERPT_CHARS));
  }
  if (mode.kind === "excerpt") {
    return formatHeadTailExcerpt(prompt, mode.promptMaxChars);
  }
  return prompt;
}

function resolveFullRelatedBody(node: CanvasNode, bodyCache?: Map<string, string>): string {
  let raw = "";
  if (isNoteLikeKind(node.kind)) {
    const keyPoints = (node.aiMeta?.keyPoints ?? [])
      .map((pt) => pt.trim())
      .filter((pt) => pt.length > 0);
    if (keyPoints.length > 0) {
      raw = keyPoints.map((pt) => `- ${pt}`).join("\n");
    } else if (isAiTurnNode(node)) {
      const prompt = (node.prompt ?? "").trim();
      const body = resolveFullNodeBody(node, bodyCache);
      const cleanTitle = sanitizeInlineText(node.title);
      const parts: string[] = [];
      if (prompt.length > 0 && prompt !== cleanTitle) {
        parts.push(`${BRANCH_PROMPT_PREFIX}${prompt}`);
      }
      if (body.length > 0) {
        parts.push(parts.length > 0 ? `${BRANCH_BODY_PREFIX}${body}` : body);
      }
      raw = parts.join("\n");
    } else {
      raw = resolveFullNodeBody(node, bodyCache);
    }
  } else {
    raw = resolveFullNodeBody(node, bodyCache);
  }

  if (raw.length === 0) {
    raw = node.summary.trim() || resolveNodeDisplayTitle(node);
  }
  return formatHeadTailExcerpt(raw, RELATED_NODE_FULL_MAX_CHARS);
}

function resolveRelatedNodeBody(
  node: CanvasNode,
  mode: NodeRenderMode,
  bodyCache?: Map<string, string>,
): string {
  if (mode.kind === "dropped") {
    return "";
  }
  const fullRelated = resolveFullRelatedBody(node, bodyCache);
  if (mode.kind === "full") {
    return fullRelated;
  }
  if (mode.kind === "excerpt") {
    return formatHeadTailExcerpt(fullRelated, mode.bodyMaxChars);
  }
  // mode.kind === "summary": cap output so summary wrapper never inflates length above fullRelated.
  const maxAllowed = Math.min(fullRelated.length, DEFAULT_EXCERPT_CHARS);
  const summary = node.summary.trim();
  if (summary.length > 0 && maxAllowed > SUMMARY_PREFIX.length) {
    const summaryExcerpt = formatHeadTailExcerpt(summary, maxAllowed - SUMMARY_PREFIX.length);
    if (
      summaryExcerpt.length > 0 &&
      SUMMARY_PREFIX.length + summaryExcerpt.length <= fullRelated.length
    ) {
      return `${SUMMARY_PREFIX}${summaryExcerpt}`;
    }
  }
  return formatHeadTailExcerpt(fullRelated, maxAllowed);
}

function allocateParentExcerptMode(
  node: CanvasNode,
  contentBudget: number,
  insideBranch: boolean,
  bodyCache?: Map<string, string>,
): NodeRenderMode {
  const budget = Math.floor(contentBudget);
  if (budget <= 0) {
    return { kind: "dropped" };
  }

  if (isAiTurnNode(node)) {
    const fullPrompt = (node.prompt ?? "").trim();
    const fullBody = node.content.trim();
    const promptPrefixLen = insideBranch ? BRANCH_PROMPT_PREFIX.length : 0;
    const bodyPrefixLen = insideBranch ? BRANCH_BODY_PREFIX.length : 0;
    const sepLen = insideBranch ? 1 : 0;

    if (fullPrompt.length > 0 && fullBody.length > 0) {
      const bothOverhead = promptPrefixLen + sepLen + bodyPrefixLen;
      if (budget >= bothOverhead + 2) {
        const textBudget = budget - bothOverhead;
        let promptMaxChars = Math.min(
          fullPrompt.length,
          Math.max(1, Math.floor(textBudget * 0.35)),
        );
        const bodyMaxChars = Math.min(fullBody.length, textBudget - promptMaxChars);
        const leftover = textBudget - promptMaxChars - bodyMaxChars;
        if (leftover > 0 && promptMaxChars < fullPrompt.length) {
          promptMaxChars = Math.min(fullPrompt.length, promptMaxChars + leftover);
        }
        return { kind: "excerpt", promptMaxChars, bodyMaxChars };
      }
      if (budget >= bodyPrefixLen + 1) {
        return { kind: "excerpt", promptMaxChars: 0, bodyMaxChars: budget - bodyPrefixLen };
      }
      if (budget >= promptPrefixLen + 1) {
        return { kind: "excerpt", promptMaxChars: budget - promptPrefixLen, bodyMaxChars: 0 };
      }
      return { kind: "dropped" };
    }

    if (fullBody.length > 0) {
      if (budget >= bodyPrefixLen + 1) {
        return { kind: "excerpt", promptMaxChars: 0, bodyMaxChars: budget - bodyPrefixLen };
      }
      return { kind: "dropped" };
    }

    if (fullPrompt.length > 0) {
      if (budget >= promptPrefixLen + 1) {
        return { kind: "excerpt", promptMaxChars: budget - promptPrefixLen, bodyMaxChars: 0 };
      }
      return { kind: "dropped" };
    }

    return { kind: "dropped" };
  }

  // note, table, or timeline_task parent
  const headerLen = formatReferenceHeader(node).length;
  const fullBody = resolveFullNodeBody(node, bodyCache);
  if (fullBody.length > 0 && budget >= headerLen + 2) {
    return { kind: "excerpt", promptMaxChars: 0, bodyMaxChars: budget - headerLen - 1 };
  }
  if (budget >= headerLen) {
    return { kind: "excerpt", promptMaxChars: 0, bodyMaxChars: 0 };
  }
  return { kind: "dropped" };
}

function kahnTopologicalSort(
  nodeIds: ReadonlySet<string>,
  nodeById: ReadonlyMap<string, CanvasNode>,
  parentsOf: ReadonlyMap<string, readonly string[]>,
  childrenOf: ReadonlyMap<string, readonly string[]>,
): CanvasNode[] {
  const inDegree = new Map<string, number>();
  const ready: CanvasNode[] = [];

  for (const id of nodeIds) {
    const parents = parentsOf.get(id) ?? [];
    let deg = 0;
    for (const parentId of parents) {
      if (nodeIds.has(parentId)) {
        deg += 1;
      }
    }
    inDegree.set(id, deg);
    if (deg === 0) {
      const node = nodeById.get(id);
      if (node) {
        ready.push(node);
      }
    }
  }

  ready.sort(compareNodesDeterministic);
  const ordered: CanvasNode[] = [];

  while (ready.length > 0) {
    const current = ready.shift();
    if (!current) {
      break;
    }
    ordered.push(current);

    const children = childrenOf.get(current.id) ?? [];
    let pushed = false;
    for (const childId of children) {
      if (!nodeIds.has(childId)) {
        continue;
      }
      const nextDeg = (inDegree.get(childId) ?? 0) - 1;
      inDegree.set(childId, nextDeg);
      if (nextDeg === 0) {
        const childNode = nodeById.get(childId);
        if (childNode) {
          ready.push(childNode);
          pushed = true;
        }
      }
    }
    if (pushed) {
      ready.sort(compareNodesDeterministic);
    }
  }

  if (ordered.length < nodeIds.size) {
    // Dirty persisted graph contains a cycle: deterministically append unvisited nodes
    // (`createdAt ASC, id ASC`) so direct parents and ancestors are never silently dropped.
    const visited = new Set<string>(ordered.map((node) => node.id));
    const remaining: CanvasNode[] = [];
    for (const id of nodeIds) {
      if (!visited.has(id)) {
        const node = nodeById.get(id);
        if (node) {
          remaining.push(node);
        }
      }
    }
    remaining.sort(compareNodesDeterministic);
    ordered.push(...remaining);
  }

  return ordered;
}

function collectReachableAncestors(
  startIds: readonly string[],
  allowedSet: ReadonlySet<string>,
  parentsOf: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const result = new Set<string>();
  const queue: string[] = [];
  for (const id of startIds) {
    if (allowedSet.has(id) && !result.has(id)) {
      result.add(id);
      queue.push(id);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === undefined) {
      break;
    }
    const parents = parentsOf.get(current) ?? [];
    for (const parentId of parents) {
      if (allowedSet.has(parentId) && !result.has(parentId)) {
        result.add(parentId);
        queue.push(parentId);
      }
    }
  }
  return result;
}

function appendNormalTurn(
  messages: ContextMessage[],
  node: CanvasNode,
  mode: NodeRenderMode,
  bodyCache?: Map<string, string>,
): void {
  if (mode.kind === "dropped") {
    return;
  }
  if (isAiTurnNode(node)) {
    const prompt = resolveNodePrompt(node, mode);
    const body = resolveNodeBody(node, mode, bodyCache);
    if (prompt.length > 0) {
      messages.push({ role: "user", content: prompt });
    }
    if (body.length > 0) {
      messages.push({ role: "assistant", content: body });
    }
    return;
  }

  // Plain handwritten note (with or without manual keyPoints), table, or timeline_task ancestor
  const header = formatReferenceHeader(node);
  const body = resolveNodeBody(node, mode, bodyCache);
  const content = body.length > 0 ? `${header}\n${body}` : header;
  messages.push({ role: "user", content });
}

function formatNodeInsideBranch(
  node: CanvasNode,
  mode: NodeRenderMode,
  bodyCache?: Map<string, string>,
): string | null {
  if (mode.kind === "dropped") {
    return null;
  }
  if (isAiTurnNode(node)) {
    const prompt = resolveNodePrompt(node, mode);
    const body = resolveNodeBody(node, mode, bodyCache);
    const lines: string[] = [];
    if (prompt.length > 0) {
      lines.push(`${BRANCH_PROMPT_PREFIX}${prompt}`);
    }
    if (body.length > 0) {
      lines.push(`${BRANCH_BODY_PREFIX}${body}`);
    }
    return lines.length > 0 ? lines.join("\n") : null;
  }

  const header = formatReferenceHeader(node);
  const body = resolveNodeBody(node, mode, bodyCache);
  return body.length > 0 ? `${header}\n${body}` : header;
}

function buildTargetUserMessage(targetNode: CanvasNode, promptOverride?: string): ContextMessage {
  const overrideTrimmed = promptOverride?.trim() ?? "";
  let promptText: string;

  if (overrideTrimmed.length > 0) {
    promptText = overrideTrimmed;
  } else if (targetNode.kind === "timeline_task") {
    const body = formatTimelineBody(targetNode);
    promptText = body.trim().length > 0 ? body : targetNode.title;
  } else if (targetNode.kind === "table") {
    const body = formatTableBody(targetNode);
    promptText = body.trim().length > 0 ? body : targetNode.title;
  } else {
    const rawPrompt = targetNode.prompt ?? "";
    if (rawPrompt.trim().length > 0) {
      promptText = rawPrompt;
    } else {
      promptText = composeMarkdownDoc(targetNode.title, targetNode.content).trim();
    }
  }

  if (
    isNoteLikeKind(targetNode.kind) &&
    targetNode.sourceSelection !== undefined &&
    targetNode.sourceSelection !== null
  ) {
    return {
      role: "user",
      content: `> 针对上一节点中划选的片段：「${targetNode.sourceSelection.quote}」\n\n${promptText}`,
    };
  }

  return { role: "user", content: promptText };
}

function countMessageChars(messages: readonly ContextMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    total += msg.content.length;
  }
  return total;
}

/**
 * Builds deterministic dual-layer prompt messages for `targetNodeId`:
 * - **Layer 1 (`branch` DAG ancestors)**: Collects reachable `branch` ancestors up to `maxDepth`
 *   (default 32), runs Kahn topological sort (`createdAt ASC, id ASC`) so shared ancestors (LCA)
 *   appear strictly once, and preserves a byte-identical static prefix for Prompt Caching.
 * - **Layer 2 (1-hop undirected `cross_link` neighbors)**: When `includeCrossLinks !== false`,
 *   collects active nodes directly connected to `targetNodeId` via `cross_link` (excluding
 *   `targetNodeId` and `ancestorIds`, sorted by `createdAt ASC, id ASC`, capped at
 *   `maxCrossLinkNodes = 8`) and places them in a standalone `<related>` user message AFTER
 *   Layer 1 and BEFORE `targetMessage`.
 * - **6-Tier Budget Trimming (`<= maxContextChars = 24_000`)**:
 *   Tier 4 (intermediate `branch` ancestors) -> Tier 3 (root `branch` ancestors) ->
 *   Tier 2b (`cross_link` related nodes: shrink to summary, then drop back-to-front) ->
 *   Tier 2a (direct `branch` parents excerpt fallback) -> NEVER trims Tier 1 (`targetMessage`).
 * - Returns `{ messages, includedCrossLinkNodes }` where `includedCrossLinkNodes` lists strictly
 *   the cross-link nodes that survived trimming and appear in `messages`.
 */
export function buildPromptMessages(
  graph: PromptGraph,
  targetNodeId: string,
  options: BuildPromptOptions = {},
): BuildPromptMessagesResult {
  const maxDepth =
    options.maxDepth !== undefined && Number.isFinite(options.maxDepth) && options.maxDepth >= 0
      ? Math.floor(options.maxDepth)
      : DEFAULT_MAX_ANCESTOR_DEPTH;
  const maxContextChars =
    options.maxContextChars !== undefined &&
    Number.isFinite(options.maxContextChars) &&
    options.maxContextChars > 0
      ? Math.floor(options.maxContextChars)
      : DEFAULT_MAX_CONTEXT_CHARS;
  const includeCrossLinks = options.includeCrossLinks !== false;
  const maxCrossLinkNodes =
    options.maxCrossLinkNodes !== undefined && Number.isFinite(options.maxCrossLinkNodes)
      ? Math.max(0, Math.floor(options.maxCrossLinkNodes))
      : DEFAULT_MAX_CROSS_LINK_NODES;

  const nodeById = new Map<string, CanvasNode>();
  for (const node of graph.nodes) {
    if (node.deletedAt === null) {
      nodeById.set(node.id, node);
    }
  }

  const targetNode = nodeById.get(targetNodeId);
  if (!targetNode) {
    throw new RangeError(`Target node "${targetNodeId}" was not found or is deleted.`);
  }

  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  const crossLinkNeighborIds = new Set<string>();

  for (const edge of graph.edges) {
    if (edge.deletedAt !== null) {
      continue;
    }
    if (!nodeById.has(edge.sourceNodeId) || !nodeById.has(edge.targetNodeId)) {
      continue;
    }
    if (edge.sourceNodeId === edge.targetNodeId) {
      continue;
    }

    if (edge.kind === "cross_link") {
      if (includeCrossLinks) {
        if (edge.sourceNodeId === targetNodeId) {
          crossLinkNeighborIds.add(edge.targetNodeId);
        } else if (edge.targetNodeId === targetNodeId) {
          crossLinkNeighborIds.add(edge.sourceNodeId);
        }
      }
      continue;
    }

    if (edge.kind !== "branch") {
      continue;
    }

    const pList = parentsOf.get(edge.targetNodeId);
    if (pList) {
      if (!pList.includes(edge.sourceNodeId)) {
        pList.push(edge.sourceNodeId);
      }
    } else {
      parentsOf.set(edge.targetNodeId, [edge.sourceNodeId]);
    }

    const cList = childrenOf.get(edge.sourceNodeId);
    if (cList) {
      if (!cList.includes(edge.targetNodeId)) {
        cList.push(edge.targetNodeId);
      }
    } else {
      childrenOf.set(edge.sourceNodeId, [edge.targetNodeId]);
    }
  }

  // Reverse BFS from targetNodeId with maxDepth guard.
  const depthFromTarget = new Map<string, number>([[targetNodeId, 0]]);
  const ancestorIds = new Set<string>();
  const bfsQueue: string[] = [targetNodeId];
  let bfsHead = 0;

  while (bfsHead < bfsQueue.length) {
    const currentId = bfsQueue[bfsHead];
    bfsHead += 1;
    if (currentId === undefined) {
      break;
    }
    const currentDepth = depthFromTarget.get(currentId) ?? 0;
    if (currentDepth >= maxDepth) {
      continue;
    }
    const parents = parentsOf.get(currentId) ?? [];
    for (const parentId of parents) {
      if (parentId === targetNodeId || depthFromTarget.has(parentId)) {
        continue;
      }
      depthFromTarget.set(parentId, currentDepth + 1);
      ancestorIds.add(parentId);
      bfsQueue.push(parentId);
    }
  }

  const directParentIds = (parentsOf.get(targetNodeId) ?? []).filter((id) => ancestorIds.has(id));
  const directParents = directParentIds
    .map((id) => nodeById.get(id))
    .filter((node): node is CanvasNode => node !== undefined)
    .sort(compareNodesDeterministic);
  const directParentSet = new Set<string>(directParents.map((n) => n.id));

  const isMerge = directParents.length >= 2;
  const topoAncestors = kahnTopologicalSort(ancestorIds, nodeById, parentsOf, childrenOf);

  // Partition into shared ancestors and disjoint parallel branches when merging (>= 2 direct parents).
  let sharedOrdered: CanvasNode[] = topoAncestors;
  const parallelBranches: Array<{ readonly parent: CanvasNode; readonly nodes: CanvasNode[] }> = [];

  if (isMerge) {
    const parentReachCounts = new Map<string, number>();
    const branchAncestorSets = new Map<string, Set<string>>();

    for (const parent of directParents) {
      const reachable = collectReachableAncestors([parent.id], ancestorIds, parentsOf);
      branchAncestorSets.set(parent.id, reachable);
      for (const id of reachable) {
        parentReachCounts.set(id, (parentReachCounts.get(id) ?? 0) + 1);
      }
    }

    const sharedSet = new Set<string>();
    for (const [id, count] of parentReachCounts) {
      if (count >= 2) {
        sharedSet.add(id);
      }
    }

    sharedOrdered = topoAncestors.filter((node) => sharedSet.has(node.id));

    for (const parent of directParents) {
      const reachable = branchAncestorSets.get(parent.id);
      if (!reachable) {
        continue;
      }
      const exclusiveNodes = topoAncestors.filter(
        (node) => reachable.has(node.id) && !sharedSet.has(node.id),
      );
      if (exclusiveNodes.length > 0) {
        parallelBranches.push({ parent, nodes: exclusiveNodes });
      }
    }
  }

  // Classify ancestor protection tiers:
  // Tier 2: direct parents (depth === 1)
  // Tier 3: root nodes in ancestor subgraph (in-degree 0 inside ancestorIds, excluding direct parents)
  // Tier 4: intermediate ancestors (trimmed first)
  const rootAncestorIds = new Set<string>();
  for (const node of topoAncestors) {
    if (directParentSet.has(node.id)) {
      continue;
    }
    const parentsInSubgraph = (parentsOf.get(node.id) ?? []).filter((pid) => ancestorIds.has(pid));
    if (parentsInSubgraph.length === 0) {
      rootAncestorIds.add(node.id);
    }
  }

  const intermediateAncestors = topoAncestors
    .filter((node) => !directParentSet.has(node.id) && !rootAncestorIds.has(node.id))
    .sort((a, b) => {
      const depthDiff = (depthFromTarget.get(b.id) ?? 0) - (depthFromTarget.get(a.id) ?? 0);
      return depthDiff !== 0 ? depthDiff : compareNodesDeterministic(a, b);
    });

  const rootAncestors = topoAncestors
    .filter((node) => rootAncestorIds.has(node.id))
    .sort(compareNodesDeterministic);

  // Layer 2: 1-hop undirected cross_link neighbors, excluding targetNodeId and ancestorIds.
  const crossLinkNodes: CanvasNode[] =
    includeCrossLinks && maxCrossLinkNodes > 0
      ? Array.from(crossLinkNeighborIds)
          .filter((id) => id !== targetNodeId && !ancestorIds.has(id))
          .map((id) => nodeById.get(id))
          .filter((node): node is CanvasNode => node !== undefined)
          .sort(compareNodesDeterministic)
          .slice(0, maxCrossLinkNodes)
      : [];

  const modes = new Map<string, NodeRenderMode>();
  for (const node of topoAncestors) {
    modes.set(node.id, { kind: "full" });
  }

  const crossLinkModes = new Map<string, NodeRenderMode>();
  for (const node of crossLinkNodes) {
    crossLinkModes.set(node.id, { kind: "full" });
  }

  const fullBodyCache = new Map<string, string>();
  const targetMessage = buildTargetUserMessage(targetNode, options.promptOverride);
  const systemMessage: ContextMessage | null =
    options.systemPrompt && options.systemPrompt.trim().length > 0
      ? { role: "system", content: options.systemPrompt }
      : null;

  const render = (): BuildPromptMessagesResult => {
    const out: ContextMessage[] = [];
    if (systemMessage) {
      out.push(systemMessage);
    }

    for (const node of sharedOrdered) {
      appendNormalTurn(out, node, modes.get(node.id) ?? { kind: "full" }, fullBodyCache);
    }

    if (isMerge && parallelBranches.length > 0) {
      const renderedBranches: string[] = [];
      let branchIndex = 1;
      for (const branch of parallelBranches) {
        const blocks: string[] = [];
        for (const node of branch.nodes) {
          const formatted = formatNodeInsideBranch(
            node,
            modes.get(node.id) ?? { kind: "full" },
            fullBodyCache,
          );
          if (formatted) {
            blocks.push(formatted);
          }
        }
        if (blocks.length > 0) {
          const title = escapeAttribute(branch.parent.title || branch.parent.id);
          const safeBody = escapeClosingTags(blocks.join("\n\n"));
          renderedBranches.push(
            `<branch index="${branchIndex}" title="${title}">\n${safeBody}\n</branch>`,
          );
          branchIndex += 1;
        }
      }
      if (renderedBranches.length > 0) {
        out.push({
          role: "user",
          content: `${MERGE_BRANCHES_HEADER}${renderedBranches.join("\n")}`,
        });
      }
    }

    const includedCrossLinkNodes: IncludedCrossLinkNode[] = [];
    if (crossLinkNodes.length > 0) {
      const renderedRelated: string[] = [];
      let relatedIndex = 1;
      for (const node of crossLinkNodes) {
        const mode = crossLinkModes.get(node.id) ?? { kind: "full" };
        if (mode.kind === "dropped") {
          continue;
        }
        const body = resolveRelatedNodeBody(node, mode, fullBodyCache);
        if (body.length === 0) {
          continue;
        }
        const displayTitle = resolveNodeDisplayTitle(node);
        const escapedTitle = escapeAttribute(displayTitle);
        const safeBody = escapeClosingTags(body);
        renderedRelated.push(
          `<related index="${relatedIndex}" title="${escapedTitle}">\n${safeBody}\n</related>`,
        );
        includedCrossLinkNodes.push({ id: node.id, title: displayTitle });
        relatedIndex += 1;
      }
      if (renderedRelated.length > 0) {
        out.push({
          role: "user",
          content: `${RELATED_NODES_HEADER}${renderedRelated.join("\n")}`,
        });
      }
    }

    out.push(targetMessage);
    return { messages: out, includedCrossLinkNodes };
  };

  let result = render();
  if (countMessageChars(result.messages) <= maxContextChars) {
    return result;
  }

  // Stage 1: Downgrade Tier 4 (intermediate ancestors) to summary/excerpt first.
  for (const node of intermediateAncestors) {
    modes.set(node.id, { kind: "summary" });
    result = render();
    if (countMessageChars(result.messages) <= maxContextChars) {
      return result;
    }
  }

  // Stage 2: Drop Tier 4 (intermediate ancestors) farthest/oldest first.
  for (const node of intermediateAncestors) {
    modes.set(node.id, { kind: "dropped" });
    result = render();
    if (countMessageChars(result.messages) <= maxContextChars) {
      return result;
    }
  }

  // Stage 3: Downgrade Tier 3 (root context) to summary/excerpt.
  for (const node of rootAncestors) {
    modes.set(node.id, { kind: "summary" });
    result = render();
    if (countMessageChars(result.messages) <= maxContextChars) {
      return result;
    }
  }

  // Stage 4: Drop Tier 3 (root context) if still over budget.
  for (const node of rootAncestors) {
    modes.set(node.id, { kind: "dropped" });
    result = render();
    if (countMessageChars(result.messages) <= maxContextChars) {
      return result;
    }
  }

  // Stage 5a: Shrink Tier 2b (1-hop cross_link related nodes) to compact summary/excerpt (back-to-front).
  for (let i = crossLinkNodes.length - 1; i >= 0; i -= 1) {
    const node = crossLinkNodes[i];
    if (!node) {
      continue;
    }
    crossLinkModes.set(node.id, { kind: "summary" });
    result = render();
    if (countMessageChars(result.messages) <= maxContextChars) {
      return result;
    }
  }

  // Stage 5b: Drop Tier 2b (1-hop cross_link related nodes) from back to front if still over budget.
  for (let i = crossLinkNodes.length - 1; i >= 0; i -= 1) {
    const node = crossLinkNodes[i];
    if (!node) {
      continue;
    }
    crossLinkModes.set(node.id, { kind: "dropped" });
    result = render();
    if (countMessageChars(result.messages) <= maxContextChars) {
      return result;
    }
  }

  // Stage 6: Last resort — excerpt Tier 2a (direct parents) without ever trimming Tier 1 target prompt/quote.
  // Accurately deducts all merge/branch/label wrapper overhead so total chars stay strictly <= maxContextChars.
  if (directParents.length > 0 && countMessageChars(result.messages) > maxContextChars) {
    const fixedChars = targetMessage.content.length + (systemMessage?.content.length ?? 0);
    const remainingBudget = maxContextChars - fixedChars;
    const branchParentIds = new Set<string>(parallelBranches.map((branch) => branch.parent.id));

    if (remainingBudget <= 0) {
      for (const parent of directParents) {
        modes.set(parent.id, { kind: "dropped" });
      }
      result = render();
    } else {
      const activeParents = [...directParents];

      while (activeParents.length > 0) {
        const activeSet = new Set<string>(activeParents.map((p) => p.id));
        for (const parent of directParents) {
          if (!activeSet.has(parent.id)) {
            modes.set(parent.id, { kind: "dropped" });
          }
        }

        // Compute exact merge wrapper overhead for the currently active branch parents.
        let branchWrapperOverhead = 0;
        let activeBranchCount = 0;
        if (isMerge && parallelBranches.length > 0) {
          for (const branch of parallelBranches) {
            if (!activeSet.has(branch.parent.id)) {
              continue;
            }
            activeBranchCount += 1;
            const title = escapeAttribute(branch.parent.title || branch.parent.id);
            branchWrapperOverhead +=
              `<branch index="${activeBranchCount}" title="${title}">\n\n</branch>`.length;
          }
          if (activeBranchCount > 0) {
            branchWrapperOverhead += MERGE_BRANCHES_HEADER.length + (activeBranchCount - 1);
          }
        }

        const totalContentBudget = remainingBudget - branchWrapperOverhead;
        if (totalContentBudget > 0) {
          const perParentBudget = Math.floor(totalContentBudget / activeParents.length);
          for (const parent of activeParents) {
            const insideBranch = isMerge && branchParentIds.has(parent.id);
            modes.set(
              parent.id,
              allocateParentExcerptMode(parent, perParentBudget, insideBranch, fullBodyCache),
            );
          }
          result = render();
          if (countMessageChars(result.messages) <= maxContextChars) {
            break;
          }
        }

        // Wrapper overhead alone exceeded remainingBudget: drop the oldest parent and retry.
        activeParents.shift();
      }

      if (activeParents.length === 0) {
        for (const parent of directParents) {
          modes.set(parent.id, { kind: "dropped" });
        }
        result = render();
      }
    }
  }

  return result;
}
