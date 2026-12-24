import { escapePromptControlTags } from "../model/promptTags.js";
import {
  type CanvasEdge,
  type CanvasNode,
  isNoteLikeKind,
  normalizeVisibleNodeKind,
  type TableNode,
  type TimelineTaskNode,
} from "../schema/domain.js";
import { serializeTableToMarkdown } from "./convert.js";
import { deriveWorkspaceGroups } from "./groups.js";
import { clampUtf16Safe } from "./tableClamp.js";

export const DEFAULT_GRAPH_SNAPSHOT_MAX_CHARS = 8_500;

export interface SerializeWorkspaceGraphOptions {
  readonly maxChars?: number;
  readonly referencedNodeIds?: readonly string[];
  readonly focusTargetNodeIds?: readonly string[];
  readonly selectedNodeId?: string | null;
}

export interface GraphModuleCoverage {
  readonly nodeId: string;
  readonly alias: string;
  readonly title: string;
  readonly depth: number;
  readonly maxSubtreeDepth: number;
  readonly directChildCount: number;
  readonly totalDescendantCount: number;
  readonly bodyChars: number;
  readonly isLeaf: boolean;
}

export interface WorkspaceGraphSnapshot {
  readonly promptText: string;
  readonly aliasToRealId: Readonly<Record<string, string>>;
  readonly realIdToAlias: Readonly<Record<string, string>>;
  readonly tier1NodeIds: readonly string[];
  readonly truncated: boolean;
  readonly charCount: number;
  readonly moduleCoverage: readonly GraphModuleCoverage[];
  readonly leafNodeIds: readonly string[];
  readonly emptyBodyNodeIds: readonly string[];
}

interface OutlineNodeMeta {
  readonly node: CanvasNode;
  readonly alias: string;
  readonly depth: number;
  directChildCount: number;
  totalDescendantCount: number;
  maxSubtreeDepth: number;
  readonly bodyChars: number;
  isLeaf: boolean;
}

type OutlineMode = "full" | "title_only" | "compact" | "ultra_compact";

function compareByCreatedAtAndId(
  a: { readonly createdAt: number; readonly id: string },
  b: { readonly createdAt: number; readonly id: string },
): number {
  const aCreatedAt = Number.isFinite(a.createdAt) ? a.createdAt : Number.MAX_SAFE_INTEGER;
  const bCreatedAt = Number.isFinite(b.createdAt) ? b.createdAt : Number.MAX_SAFE_INTEGER;
  if (aCreatedAt !== bCreatedAt) {
    return aCreatedAt - bCreatedAt;
  }
  if (a.id < b.id) {
    return -1;
  }
  if (a.id > b.id) {
    return 1;
  }
  return 0;
}

function sanitizeInline(text: string): string {
  return escapePromptControlTags(
    text
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function truncateWithEllipsis(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  const limit = Math.max(0, Math.floor(maxChars));
  if (limit === 0) {
    return { text: "", truncated: text.length > 0 };
  }
  if (text.length <= limit) {
    return { text, truncated: false };
  }
  if (limit === 1) {
    return { text: "…", truncated: true };
  }
  return {
    text: `${clampUtf16Safe(text, limit - 1).trimEnd()}…`,
    truncated: true,
  };
}

function formatNodeBodyRaw(node: CanvasNode): string {
  if (node.kind === "table") {
    const tableNode = node as TableNode;
    const parts: string[] = [];
    if (tableNode.table.caption) {
      const caption = sanitizeInline(tableNode.table.caption);
      if (caption.length > 0) {
        parts.push(caption);
      }
    }
    const gfm = serializeTableToMarkdown(tableNode.table).trim();
    if (gfm.length > 0) {
      parts.push(gfm);
    } else if (tableNode.content.trim().length > 0) {
      parts.push(tableNode.content.trim());
    }
    return parts.join("\n");
  }

  if (node.kind === "timeline_task") {
    const timelineNode = node as TimelineTaskNode;
    const parts: string[] = [];
    if (timelineNode.content.trim().length > 0) {
      parts.push(timelineNode.content.trim());
    }
    if (timelineNode.timeline.items.length > 0) {
      parts.push(
        timelineNode.timeline.items
          .map((item) => `- [${item.status}] ${sanitizeInline(item.title)} (${item.priority})`)
          .join("\n"),
      );
    }
    return parts.join("\n");
  }

  return node.content.trim();
}

function formatNodeBodySafe(node: CanvasNode): string {
  return escapePromptControlTags(formatNodeBodyRaw(node));
}

function computeBodyChars(node: CanvasNode): number {
  if (isNoteLikeKind(node.kind)) {
    return node.content.trim().length;
  }
  return formatNodeBodyRaw(node).length;
}

function formatTier1Node(
  node: CanvasNode,
  alias: string,
  isReferenced: boolean,
  bodyMaxChars: number,
  includeKeyPoints: boolean,
  titleMaxChars = 120,
): { text: string; truncated: boolean } {
  const visibleKind = normalizeVisibleNodeKind(node.kind);
  const tags = [alias, visibleKind];
  if (node.isRoot) {
    tags.push("root");
  }
  if (isReferenced) {
    tags.push("@ref");
  }
  if (node.aiMeta?.editedByUser === true) {
    tags.push("edited");
  }

  const rawTitle = sanitizeInline(node.title) || alias;
  const titleRes = truncateWithEllipsis(rawTitle, titleMaxChars);
  const lines: string[] = [`[${tags.join("|")}] ${titleRes.text}`];
  let truncated = titleRes.truncated;

  if (includeKeyPoints && node.aiMeta?.keyPoints && node.aiMeta.keyPoints.length > 0) {
    const cleanPoints = node.aiMeta.keyPoints
      .map((p) => sanitizeInline(p))
      .filter((p) => p.length > 0);
    if (cleanPoints.length > 0) {
      const joined = cleanPoints.join("; ");
      const kpRes = truncateWithEllipsis(joined, Math.max(80, Math.min(240, bodyMaxChars)));
      lines.push(`  要点: ${kpRes.text}`);
      if (kpRes.truncated) {
        truncated = true;
      }
    }
  }

  if (bodyMaxChars > 0) {
    const safeBody = formatNodeBodySafe(node);
    if (safeBody.length > 0) {
      const bodyRes = truncateWithEllipsis(safeBody, bodyMaxChars);
      lines.push(`  ${bodyRes.text.replace(/\n/g, "\n  ")}`);
      if (bodyRes.truncated) {
        truncated = true;
      }
    }
  }

  return { text: lines.join("\n"), truncated };
}

function formatOutlineNode(
  entry: OutlineNodeMeta,
  mode: OutlineMode,
): { text: string; truncated: boolean } {
  const { node, alias, depth, directChildCount, bodyChars, isLeaf } = entry;
  const indent = "  ".repeat(Math.min(depth, 6));
  const visibleKind = normalizeVisibleNodeKind(node.kind);
  const rawTitle = sanitizeInline(node.title) || alias;

  if (mode === "ultra_compact") {
    const tags = isLeaf
      ? [alias, `d${depth}`, "LEAF"]
      : [alias, `d${depth}`, "HUB", `ch:${directChildCount}`];
    const titleRes = truncateWithEllipsis(rawTitle, 18);
    return {
      text: `${indent}- [${tags.join("|")}] ${titleRes.text}`,
      truncated: true,
    };
  }

  const tags: string[] = [alias];
  if (visibleKind !== "note") {
    tags.push(visibleKind);
  }
  if (node.isRoot) {
    tags.push("root");
  }
  tags.push(`d${depth}`);
  if (isLeaf) {
    tags.push("LEAF");
    if (bodyChars > 0) {
      tags.push(`note:${bodyChars}c`);
    }
  } else {
    tags.push("HUB", `ch:${directChildCount}`);
  }
  const tagHeader = `[${tags.join("|")}]`;

  if (mode === "compact") {
    const titleRes = truncateWithEllipsis(rawTitle, 28);
    return {
      text: `${indent}- ${tagHeader} ${titleRes.text}`,
      truncated:
        titleRes.truncated ||
        (node.aiMeta?.keyPoints !== undefined && node.aiMeta.keyPoints.length > 0),
    };
  }

  if (mode === "title_only") {
    const titleRes = truncateWithEllipsis(rawTitle, 48);
    return {
      text: `${indent}- ${tagHeader} ${titleRes.text}`,
      truncated:
        titleRes.truncated ||
        (node.aiMeta?.keyPoints !== undefined && node.aiMeta.keyPoints.length > 0),
    };
  }

  const titleRes = truncateWithEllipsis(rawTitle, 64);
  const keyPoints = node.aiMeta?.keyPoints
    ?.map((p) => sanitizeInline(p))
    .filter((p) => p.length > 0);
  if (keyPoints && keyPoints.length > 0) {
    const kpRes = truncateWithEllipsis(keyPoints.join("; "), 80);
    return {
      text: `${indent}- ${tagHeader} ${titleRes.text} :: ${kpRes.text}`,
      truncated: titleRes.truncated || kpRes.truncated,
    };
  }
  const summary = sanitizeInline(node.summary);
  if (summary.length > 0 && summary !== rawTitle) {
    const sumRes = truncateWithEllipsis(summary, 56);
    return {
      text: `${indent}- ${tagHeader} ${titleRes.text} :: ${sumRes.text}`,
      truncated: titleRes.truncated || sumRes.truncated,
    };
  }
  return {
    text: `${indent}- ${tagHeader} ${titleRes.text}`,
    truncated: titleRes.truncated,
  };
}

function formatEdgeCompact(
  edge: CanvasEdge,
  realIdToAlias: Readonly<Record<string, string>>,
  compactMode: boolean,
): string | null {
  const src = realIdToAlias[edge.sourceNodeId];
  const tgt = realIdToAlias[edge.targetNodeId];
  if (!src || !tgt) {
    return null;
  }
  const label = sanitizeInline(edge.label);
  if (edge.kind === "branch") {
    if (compactMode) {
      return label.length > 0 ? `${src}->${tgt}:${label}` : `${src}->${tgt}`;
    }
    return label.length > 0 ? `${src}->${tgt}(branch:${label})` : `${src}->${tgt}(branch)`;
  }
  if (compactMode) {
    return label.length > 0 ? `${src}--${tgt}:${label}` : `${src}--${tgt}`;
  }
  return label.length > 0 ? `${src}--${tgt}(cross:${label})` : `${src}--${tgt}(cross)`;
}

function assembleSections(
  outlineLines: readonly string[],
  tier1Lines: readonly string[],
  edgeItems: readonly string[],
  omittedOutlineCount = 0,
  omittedEdgeCount = 0,
): string {
  const sections: string[] = [];
  if (outlineLines.length > 0 || omittedOutlineCount > 0) {
    const body = [...outlineLines];
    if (omittedOutlineCount > 0) {
      body.push(`... (+${omittedOutlineCount} more nodes omitted)`);
    }
    sections.push(`# Tree Outline\n${body.join("\n")}`);
  }
  if (tier1Lines.length > 0) {
    sections.push(`# Focus Nodes\n${tier1Lines.join("\n")}`);
  }
  if (edgeItems.length > 0 || omittedEdgeCount > 0) {
    const edgeLine =
      edgeItems.length > 0
        ? omittedEdgeCount > 0
          ? `${edgeItems.join(", ")}, ... (+${omittedEdgeCount} more)`
          : edgeItems.join(", ")
        : `... (+${omittedEdgeCount} more)`;
    sections.push(`# Edges\n${edgeLine}`);
  }
  return sections.join("\n\n");
}

function buildDfsOutlineAndCoverage(
  activeNodes: readonly CanvasNode[],
  activeEdges: readonly CanvasEdge[],
  activeNodeById: ReadonlyMap<string, CanvasNode>,
  realIdToAlias: Readonly<Record<string, string>>,
): {
  readonly outlineEntries: readonly OutlineNodeMeta[];
  readonly moduleCoverage: readonly GraphModuleCoverage[];
  readonly leafNodeIds: readonly string[];
  readonly emptyBodyNodeIds: readonly string[];
} {
  const { groups } = deriveWorkspaceGroups({ nodes: activeNodes, edges: activeEdges });
  const visited = new Set<string>();
  const outlineEntries: OutlineNodeMeta[] = [];

  for (const group of groups) {
    const memberSet = new Set<string>(group.memberIds);
    const parentByChild = new Map<string, string>();
    // Only protect an explicit root node from accepting incoming edges; for 0-root components
    // (`rootNodeId === null`), allow ALL nodes to receive incoming parent links so creating a
    // child earlier than its parent never flattens the hierarchy!
    const protectedRootId = group.rootNodeId;

    // Primary parent links from active directed branch edges inside this group
    for (const edge of activeEdges) {
      if (
        edge.kind === "branch" &&
        memberSet.has(edge.sourceNodeId) &&
        memberSet.has(edge.targetNodeId) &&
        edge.sourceNodeId !== edge.targetNodeId &&
        edge.targetNodeId !== protectedRootId &&
        !parentByChild.has(edge.targetNodeId)
      ) {
        parentByChild.set(edge.targetNodeId, edge.sourceNodeId);
      }
    }

    // Secondary parent links from node.parentId inside this group
    for (const memberId of group.memberIds) {
      if (memberId === protectedRootId || parentByChild.has(memberId)) {
        continue;
      }
      const node = activeNodeById.get(memberId);
      if (
        node &&
        node.parentId !== null &&
        node.parentId !== memberId &&
        memberSet.has(node.parentId)
      ) {
        parentByChild.set(memberId, node.parentId);
      }
    }

    const compareMemberIds = (aId: string, bId: string): number => {
      const aNode = activeNodeById.get(aId);
      const bNode = activeNodeById.get(bId);
      if (aNode && bNode) {
        return compareByCreatedAtAndId(aNode, bNode);
      }
      return aId < bId ? -1 : aId > bId ? 1 : 0;
    };

    const childrenByParent = new Map<string, string[]>();
    for (const [childId, parentId] of parentByChild.entries()) {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(childId);
      childrenByParent.set(parentId, list);
    }
    for (const list of childrenByParent.values()) {
      list.sort(compareMemberIds);
    }

    const dfs = (nodeId: string, depth: number): OutlineNodeMeta | null => {
      if (visited.has(nodeId)) {
        return null;
      }
      const node = activeNodeById.get(nodeId);
      if (!node) {
        return null;
      }
      visited.add(nodeId);

      const entry: OutlineNodeMeta = {
        node,
        alias: realIdToAlias[node.id] ?? node.id,
        depth,
        directChildCount: 0,
        totalDescendantCount: 0,
        maxSubtreeDepth: depth,
        bodyChars: computeBodyChars(node),
        isLeaf: true,
      };
      outlineEntries.push(entry);

      const candidateChildren = childrenByParent.get(nodeId) ?? [];
      let directCount = 0;
      let descendantCount = 0;
      let maxDepth = depth;

      for (const childId of candidateChildren) {
        const childEntry = dfs(childId, depth + 1);
        if (childEntry) {
          directCount += 1;
          descendantCount += 1 + childEntry.totalDescendantCount;
          if (childEntry.maxSubtreeDepth > maxDepth) {
            maxDepth = childEntry.maxSubtreeDepth;
          }
        }
      }

      entry.directChildCount = directCount;
      entry.totalDescendantCount = descendantCount;
      entry.maxSubtreeDepth = maxDepth;
      entry.isLeaf = directCount === 0;
      return entry;
    };

    if (protectedRootId !== null) {
      dfs(protectedRootId, 0);
    }

    // Start DFS from all zero-in-degree nodes deterministically by (createdAt ASC, id ASC)
    const zeroInDegreeIds = group.memberIds
      .filter((id) => !visited.has(id) && !parentByChild.has(id))
      .sort(compareMemberIds);
    for (const seedId of zeroInDegreeIds) {
      if (!visited.has(seedId)) {
        dfs(seedId, 0);
      }
    }

    // Fallback to remaining unvisited group members ONLY for pure cycles
    const remaining = group.memberIds.filter((id) => !visited.has(id)).sort(compareMemberIds);
    for (const memberId of remaining) {
      if (!visited.has(memberId)) {
        dfs(memberId, 0);
      }
    }
  }

  // Defensive pass for any active node not covered by groups
  for (const node of activeNodes) {
    if (!visited.has(node.id)) {
      visited.add(node.id);
      outlineEntries.push({
        node,
        alias: realIdToAlias[node.id] ?? node.id,
        depth: 0,
        directChildCount: 0,
        totalDescendantCount: 0,
        maxSubtreeDepth: 0,
        bodyChars: computeBodyChars(node),
        isLeaf: true,
      });
    }
  }

  const moduleCoverage: GraphModuleCoverage[] = [];
  const leafNodeIds: string[] = [];
  const emptyBodyNodeIds: string[] = [];

  for (const entry of outlineEntries) {
    if (entry.depth === 1) {
      moduleCoverage.push({
        nodeId: entry.node.id,
        alias: entry.alias,
        title: entry.node.title,
        depth: entry.depth,
        maxSubtreeDepth: entry.maxSubtreeDepth,
        directChildCount: entry.directChildCount,
        totalDescendantCount: entry.totalDescendantCount,
        bodyChars: entry.bodyChars,
        isLeaf: entry.isLeaf,
      });
    }
    if (entry.isLeaf) {
      leafNodeIds.push(entry.node.id);
      if (isNoteLikeKind(entry.node.kind) && entry.bodyChars === 0) {
        emptyBodyNodeIds.push(entry.node.id);
      }
    }
  }

  return { outlineEntries, moduleCoverage, leafNodeIds, emptyBodyNodeIds };
}

/**
 * Serializes a workspace canvas graph into a Token-budgeted L1/L2 prompt snapshot using deterministic
 * short aliases (`N1..Nk` sorted by `createdAt ASC, id ASC`), an indented L1 Tree Topology Outline
 * with `[HUB]` vs `[LEAF]` layered signals (`[N#|root?|d#|HUB|ch:#]` for hubs without `body:0c`
 * pressure; `[N#|d#|LEAF]` / `[N#|d#|LEAF|note:#c]` for leaves), L2 Focused Context, compact
 * cross-link / edge topology, and progressive budget tightening.
 *
 * Guarantees:
 * - Strictly `promptText.length <= maxChars` (default `8_500`).
 * - Never drops any `@referencedNodeIds`.
 */
export function serializeWorkspaceGraphForAi(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  options: SerializeWorkspaceGraphOptions = {},
): WorkspaceGraphSnapshot {
  const maxChars =
    options.maxChars !== undefined && Number.isFinite(options.maxChars)
      ? Math.max(1, Math.floor(options.maxChars))
      : DEFAULT_GRAPH_SNAPSHOT_MAX_CHARS;

  // 1. Filter active nodes & sort deterministically by (createdAt ASC, id ASC)
  const activeNodes = nodes.filter((n) => n.deletedAt === null).sort(compareByCreatedAtAndId);
  const aliasToRealId: Record<string, string> = {};
  const realIdToAlias: Record<string, string> = {};
  const activeNodeById = new Map<string, CanvasNode>();

  for (let i = 0; i < activeNodes.length; i += 1) {
    const node = activeNodes[i];
    if (!node) {
      continue;
    }
    const alias = `N${i + 1}`;
    aliasToRealId[alias] = node.id;
    realIdToAlias[node.id] = alias;
    activeNodeById.set(node.id, node);
  }

  if (activeNodes.length === 0) {
    const emptyRes = truncateWithEllipsis("(empty canvas)", maxChars);
    return {
      promptText: emptyRes.text,
      aliasToRealId,
      realIdToAlias,
      tier1NodeIds: [],
      truncated: emptyRes.truncated,
      charCount: emptyRes.text.length,
      moduleCoverage: [],
      leafNodeIds: [],
      emptyBodyNodeIds: [],
    };
  }

  const activeEdges = edges
    .filter(
      (e) =>
        e.deletedAt === null &&
        activeNodeById.has(e.sourceNodeId) &&
        activeNodeById.has(e.targetNodeId),
    )
    .sort(compareByCreatedAtAndId);

  // 2. Build L1 DFS Tree Topology Outline & structured coverage metadata
  const { outlineEntries, moduleCoverage, leafNodeIds, emptyBodyNodeIds } =
    buildDfsOutlineAndCoverage(activeNodes, activeEdges, activeNodeById, realIdToAlias);

  // 3. Determine L2 Focus Nodes (@referencedNodeIds + focusTargetNodeIds + selectedNodeId + 1-hop neighbors)
  const referencedSet = new Set<string>();
  for (const rawId of options.referencedNodeIds ?? []) {
    if (activeNodeById.has(rawId)) {
      referencedSet.add(rawId);
    }
  }
  const focusTargetSet = new Set<string>();
  for (const rawId of options.focusTargetNodeIds ?? []) {
    if (activeNodeById.has(rawId)) {
      focusTargetSet.add(rawId);
    }
  }
  const selectedId =
    options.selectedNodeId && activeNodeById.has(options.selectedNodeId)
      ? options.selectedNodeId
      : null;

  const focusSeeds = new Set<string>([...referencedSet, ...focusTargetSet]);
  if (selectedId) {
    focusSeeds.add(selectedId);
  }

  const tier1Set = new Set<string>(focusSeeds);
  if (focusSeeds.size > 0) {
    for (const edge of activeEdges) {
      if (focusSeeds.has(edge.sourceNodeId)) {
        tier1Set.add(edge.targetNodeId);
      }
      if (focusSeeds.has(edge.targetNodeId)) {
        tier1Set.add(edge.sourceNodeId);
      }
    }
    for (const node of activeNodes) {
      if (node.parentId !== null && focusSeeds.has(node.parentId)) {
        tier1Set.add(node.id);
      }
      if (focusSeeds.has(node.id) && node.parentId !== null && activeNodeById.has(node.parentId)) {
        tier1Set.add(node.parentId);
      }
    }
  }

  const tier1Nodes = activeNodes.filter((n) => tier1Set.has(n.id));
  const tier1NodeIds = tier1Nodes.map((n) => n.id);

  // Under tighter stages, branch edges are already represented by indentation in L1 Tree Outline,
  // so only cross_link and labeled branch edges need explicit listing in # Edges.
  const crossAndLabeledEdges = activeEdges.filter(
    (e) => e.kind === "cross_link" || sanitizeInline(e.label).length > 0,
  );

  // Helper to evaluate a complete compression stage
  const renderStage = (config: {
    outlineMode: OutlineMode;
    refBodyChars: number;
    tier1BodyChars: number;
    tier1KeyPoints: boolean;
    compactEdges: boolean;
    crossAndLabeledEdgesOnly: boolean;
    markTruncated: boolean;
  }): { text: string; truncated: boolean } => {
    let anyTruncated = config.markTruncated;

    const outlineLines: string[] = [];
    for (const entry of outlineEntries) {
      const res = formatOutlineNode(entry, config.outlineMode);
      outlineLines.push(res.text);
      if (res.truncated) {
        anyTruncated = true;
      }
    }

    const t1Lines: string[] = [];
    for (const node of tier1Nodes) {
      const alias = realIdToAlias[node.id] ?? node.id;
      const isRef = referencedSet.has(node.id);
      const res = formatTier1Node(
        node,
        alias,
        isRef,
        isRef ? config.refBodyChars : config.tier1BodyChars,
        config.tier1KeyPoints,
      );
      t1Lines.push(res.text);
      if (res.truncated) {
        anyTruncated = true;
      }
    }

    const edgeSource = config.crossAndLabeledEdgesOnly ? crossAndLabeledEdges : activeEdges;
    const edgeItems: string[] = [];
    for (const edge of edgeSource) {
      const formatted = formatEdgeCompact(edge, realIdToAlias, config.compactEdges);
      if (formatted) {
        edgeItems.push(formatted);
      }
    }

    return {
      text: assembleSections(outlineLines, t1Lines, edgeItems),
      truncated: anyTruncated,
    };
  };

  // Progressive compression stages:
  // Stage 0: Full L1 outline (with keyPoints) + Full L2 focus (600c) + Full edges
  // Stage 1: Full L1 outline + Shrank L2 focus (300c @ref / 200c other) + Cross/labeled edges
  // Stage 2: Title-only L1 outline + L2 focus (240c @ref / 160c other) + Cross/labeled edges
  // Stage 3: Compact L1 outline (preserves [N#|d#|HUB|ch:#] / [N#|d#|LEAF|note:#c]) + Compact L2 + Compact cross/labeled edges
  // Stage 4a: Ultra-compact L1 outline + Minimal L2 + Compact cross/labeled edges
  const stages = [
    {
      outlineMode: "full" as const,
      refBodyChars: 600,
      tier1BodyChars: 600,
      tier1KeyPoints: true,
      compactEdges: false,
      crossAndLabeledEdgesOnly: false,
      markTruncated: false,
    },
    {
      outlineMode: "full" as const,
      refBodyChars: 300,
      tier1BodyChars: 200,
      tier1KeyPoints: true,
      compactEdges: false,
      crossAndLabeledEdgesOnly: true,
      markTruncated: true,
    },
    {
      outlineMode: "title_only" as const,
      refBodyChars: 240,
      tier1BodyChars: 160,
      tier1KeyPoints: true,
      compactEdges: false,
      crossAndLabeledEdgesOnly: true,
      markTruncated: true,
    },
    {
      outlineMode: "compact" as const,
      refBodyChars: 200,
      tier1BodyChars: 80,
      tier1KeyPoints: false,
      compactEdges: true,
      crossAndLabeledEdgesOnly: true,
      markTruncated: true,
    },
    {
      outlineMode: "ultra_compact" as const,
      refBodyChars: 140,
      tier1BodyChars: 40,
      tier1KeyPoints: false,
      compactEdges: true,
      crossAndLabeledEdgesOnly: true,
      markTruncated: true,
    },
  ];

  for (const stage of stages) {
    const candidate = renderStage(stage);
    if (candidate.text.length <= maxChars) {
      return {
        promptText: candidate.text,
        aliasToRealId,
        realIdToAlias,
        tier1NodeIds,
        truncated: candidate.truncated,
        charCount: candidate.text.length,
        moduleCoverage,
        leafNodeIds,
        emptyBodyNodeIds,
      };
    }
  }

  // Stage 5 (Extreme narrow budget / huge 100+ node graph):
  // Pack strictly in priority order: @ref > focusTarget > selected > 1-hop neighbors > L1 outline > edges.
  // Reserve omission footer space FIRST, then dynamically allocate per-@ref budget so even
  // under extreme narrow `maxChars`, ALL `[N#|@ref]` identifiers are preserved at minimum.
  const refNodes = tier1Nodes.filter((n) => referencedSet.has(n.id));
  const focusTargetOnlyNodes = tier1Nodes.filter(
    (n) => !referencedSet.has(n.id) && focusTargetSet.has(n.id),
  );
  const selectedOnlyNodes =
    selectedId !== null && !referencedSet.has(selectedId) && !focusTargetSet.has(selectedId)
      ? tier1Nodes.filter((n) => n.id === selectedId)
      : [];
  const neighborTier1Nodes = tier1Nodes.filter(
    (n) => !referencedSet.has(n.id) && !focusTargetSet.has(n.id) && n.id !== selectedId,
  );
  const orderedNonRefTier1Nodes = [
    ...focusTargetOnlyNodes,
    ...selectedOnlyNodes,
    ...neighborTier1Nodes,
  ];
  const nonTier1OutlineEntries = outlineEntries.filter((e) => !tier1Set.has(e.node.id));
  const totalNonRefNodes = orderedNonRefTier1Nodes.length + nonTier1OutlineEntries.length;

  // Prioritize cross_link & focus-connected edges first
  const prioritizedEdges = [...activeEdges].sort((a, b) => {
    const aFocus = tier1Set.has(a.sourceNodeId) || tier1Set.has(a.targetNodeId) ? 0 : 1;
    const bFocus = tier1Set.has(b.sourceNodeId) || tier1Set.has(b.targetNodeId) ? 0 : 1;
    const aCross = a.kind === "cross_link" ? 0 : 1;
    const bCross = b.kind === "cross_link" ? 0 : 1;
    return aFocus - bFocus || aCross - bCross || compareByCreatedAtAndId(a, b);
  });

  const buildRefLines = (bodyBudget: number, titleBudget: number): string[] =>
    refNodes.map(
      (node) =>
        formatTier1Node(
          node,
          realIdToAlias[node.id] ?? node.id,
          true,
          bodyBudget,
          false,
          titleBudget,
        ).text,
    );

  const buildRefFullTagLines = (): string[] =>
    refNodes.map((node) => {
      const alias = realIdToAlias[node.id] ?? node.id;
      const visibleKind = normalizeVisibleNodeKind(node.kind);
      const tags = [alias, visibleKind];
      if (node.isRoot) {
        tags.push("root");
      }
      tags.push("@ref");
      if (node.aiMeta?.editedByUser === true) {
        tags.push("edited");
      }
      return `[${tags.join("|")}]`;
    });

  const buildRefMinimalIdLines = (): string[] =>
    refNodes.map((node) => `[${realIdToAlias[node.id] ?? node.id}|@ref]`);

  let refLines: string[] = [];
  if (refNodes.length > 0) {
    const fitsWithFooters = (lines: readonly string[]): boolean =>
      assembleSections([], lines, [], totalNonRefNodes, prioritizedEdges.length).length <= maxChars;

    const candidates: Array<() => string[]> = [
      () => buildRefLines(120, 64),
      () => buildRefLines(40, 40),
      () => buildRefLines(0, 24),
      () => {
        const footerOnly = assembleSections([], [], [], totalNonRefNodes, prioritizedEdges.length);
        const focusHeaderOverhead =
          "# Focus Nodes\n".length + (footerOnly.length > 0 ? 2 : 0) + (refNodes.length - 1);
        const availForRefs = Math.max(0, maxChars - footerOnly.length - focusHeaderOverhead);
        const perRefBudget = Math.floor(availForRefs / refNodes.length);
        const fullTagHeaders = buildRefFullTagLines();
        return refNodes.map((node, idx) => {
          const alias = realIdToAlias[node.id] ?? node.id;
          const header = fullTagHeaders[idx] ?? `[${alias}|@ref]`;
          const titleRoom = perRefBudget - header.length - 1;
          if (titleRoom >= 2) {
            return formatTier1Node(node, alias, true, 0, false, titleRoom).text;
          }
          if (header.length <= perRefBudget) {
            return header;
          }
          return `[${alias}|@ref]`;
        });
      },
      () => buildRefFullTagLines(),
      () => buildRefMinimalIdLines(),
    ];

    let matched = false;
    for (const buildCandidate of candidates) {
      const candidateLines = buildCandidate();
      if (fitsWithFooters(candidateLines)) {
        refLines = candidateLines;
        matched = true;
        break;
      }
    }

    if (!matched) {
      // Extreme narrow maxChars: drop omission footers to guarantee ALL [N#|@ref] identifiers survive!
      const minimalLines = buildRefMinimalIdLines();
      const focusOnly = assembleSections([], minimalLines, [], 0, 0);
      if (focusOnly.length <= maxChars) {
        return {
          promptText: focusOnly,
          aliasToRealId,
          realIdToAlias,
          tier1NodeIds: refNodes.map((n) => n.id),
          truncated: true,
          charCount: focusOnly.length,
          moduleCoverage,
          leafNodeIds,
          emptyBodyNodeIds,
        };
      }
      const compactInline = minimalLines.join(" ");
      if (compactInline.length <= maxChars) {
        return {
          promptText: compactInline,
          aliasToRealId,
          realIdToAlias,
          tier1NodeIds: refNodes.map((n) => n.id),
          truncated: true,
          charCount: compactInline.length,
          moduleCoverage,
          leafNodeIds,
          emptyBodyNodeIds,
        };
      }
      const clamped = truncateWithEllipsis(compactInline, maxChars).text;
      const survivingRefIds = refNodes
        .filter((n) => {
          const alias = realIdToAlias[n.id] ?? n.id;
          return clamped.includes(`[${alias}|`);
        })
        .map((n) => n.id);
      return {
        promptText: clamped,
        aliasToRealId,
        realIdToAlias,
        tier1NodeIds: survivingRefIds,
        truncated: true,
        charCount: clamped.length,
        moduleCoverage,
        leafNodeIds,
        emptyBodyNodeIds,
      };
    }
  }

  const chosenTier1Lines: string[] = [...refLines];
  const writtenTier1NodeIds: string[] = refNodes.map((n) => n.id);
  let writtenNonRefTier1Count = 0;

  for (const node of orderedNonRefTier1Nodes) {
    const alias = realIdToAlias[node.id] ?? node.id;
    let line = formatTier1Node(node, alias, false, 0, false, 32).text;
    let trial = assembleSections(
      [],
      [...chosenTier1Lines, line],
      [],
      totalNonRefNodes - (writtenNonRefTier1Count + 1),
      prioritizedEdges.length,
    );
    if (trial.length > maxChars && (node.id === selectedId || focusTargetSet.has(node.id))) {
      line = formatTier1Node(node, alias, false, 0, false, 12).text;
      trial = assembleSections(
        [],
        [...chosenTier1Lines, line],
        [],
        totalNonRefNodes - (writtenNonRefTier1Count + 1),
        prioritizedEdges.length,
      );
    }
    if (trial.length <= maxChars) {
      chosenTier1Lines.push(line);
      writtenTier1NodeIds.push(node.id);
      writtenNonRefTier1Count += 1;
    } else {
      break;
    }
  }

  const droppedNonRefTier1Count = orderedNonRefTier1Nodes.length - writtenNonRefTier1Count;
  const chosenOutlineLines: string[] = [];
  const chosenEdgeItems: string[] = [];

  // Interleave budget: reserve up to 35% of remaining budget for edges and rest for L1 tree outline
  const baseWithOmitted = assembleSections(
    [],
    chosenTier1Lines,
    [],
    droppedNonRefTier1Count + nonTier1OutlineEntries.length,
    prioritizedEdges.length,
  );
  const remainingBudget = Math.max(0, maxChars - baseWithOmitted.length);
  const edgeBudgetCap = Math.floor(remainingBudget * 0.35);

  let usedEdgeChars = 0;
  for (let i = 0; i < prioritizedEdges.length; i += 1) {
    const edge = prioritizedEdges[i];
    if (!edge) {
      continue;
    }
    const formatted = formatEdgeCompact(edge, realIdToAlias, true);
    if (!formatted) {
      continue;
    }
    const delta = formatted.length + (chosenEdgeItems.length > 0 ? 2 : 0);
    if (usedEdgeChars + delta > edgeBudgetCap) {
      break;
    }
    const trial = assembleSections(
      chosenOutlineLines,
      chosenTier1Lines,
      [...chosenEdgeItems, formatted],
      droppedNonRefTier1Count + (nonTier1OutlineEntries.length - chosenOutlineLines.length),
      prioritizedEdges.length - (chosenEdgeItems.length + 1),
    );
    if (trial.length <= maxChars) {
      chosenEdgeItems.push(formatted);
      usedEdgeChars += delta;
    } else {
      break;
    }
  }

  for (let i = 0; i < nonTier1OutlineEntries.length; i += 1) {
    const entry = nonTier1OutlineEntries[i];
    if (!entry) {
      continue;
    }
    const line = formatOutlineNode(entry, "ultra_compact").text;
    const trial = assembleSections(
      [...chosenOutlineLines, line],
      chosenTier1Lines,
      chosenEdgeItems,
      droppedNonRefTier1Count + (nonTier1OutlineEntries.length - (chosenOutlineLines.length + 1)),
      prioritizedEdges.length - chosenEdgeItems.length,
    );
    if (trial.length <= maxChars) {
      chosenOutlineLines.push(line);
    } else {
      break;
    }
  }

  // Use any leftover budget for additional edges
  for (let i = chosenEdgeItems.length; i < prioritizedEdges.length; i += 1) {
    const edge = prioritizedEdges[i];
    if (!edge) {
      continue;
    }
    const formatted = formatEdgeCompact(edge, realIdToAlias, true);
    if (!formatted) {
      continue;
    }
    const trial = assembleSections(
      chosenOutlineLines,
      chosenTier1Lines,
      [...chosenEdgeItems, formatted],
      droppedNonRefTier1Count + (nonTier1OutlineEntries.length - chosenOutlineLines.length),
      prioritizedEdges.length - (chosenEdgeItems.length + 1),
    );
    if (trial.length <= maxChars) {
      chosenEdgeItems.push(formatted);
    } else {
      break;
    }
  }

  let finalText = assembleSections(
    chosenOutlineLines,
    chosenTier1Lines,
    chosenEdgeItems,
    droppedNonRefTier1Count + (nonTier1OutlineEntries.length - chosenOutlineLines.length),
    prioritizedEdges.length - chosenEdgeItems.length,
  );

  // Absolute hard safety clamp for pathological tiny `maxChars` values
  let finalTier1NodeIds = writtenTier1NodeIds;
  if (finalText.length > maxChars) {
    finalText = truncateWithEllipsis(finalText, maxChars).text;
    finalTier1NodeIds = writtenTier1NodeIds.filter((id) => {
      const alias = realIdToAlias[id] ?? id;
      return finalText.includes(`[${alias}|`);
    });
  }

  return {
    promptText: finalText,
    aliasToRealId,
    realIdToAlias,
    tier1NodeIds: finalTier1NodeIds,
    truncated: true,
    charCount: finalText.length,
    moduleCoverage,
    leafNodeIds,
    emptyBodyNodeIds,
  };
}

export const buildGraphSnapshot = serializeWorkspaceGraphForAi;
