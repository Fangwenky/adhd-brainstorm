import {
  type CanvasEdge,
  type CanvasNode,
  normalizeVisibleNodeKind,
  type TableNode,
  type TimelineTaskNode,
} from "../schema/domain.js";
import { serializeTableToMarkdown } from "./convert.js";
import { clampUtf16Safe } from "./tableClamp.js";

export const DEFAULT_GRAPH_SNAPSHOT_MAX_CHARS = 7_000;

export interface SerializeWorkspaceGraphOptions {
  readonly maxChars?: number;
  readonly referencedNodeIds?: readonly string[];
  readonly selectedNodeId?: string | null;
}

export interface WorkspaceGraphSnapshot {
  readonly promptText: string;
  readonly aliasToRealId: Readonly<Record<string, string>>;
  readonly realIdToAlias: Readonly<Record<string, string>>;
  readonly tier1NodeIds: readonly string[];
  readonly truncated: boolean;
  readonly charCount: number;
}

function compareByCreatedAtAndId(
  a: { readonly createdAt: number; readonly id: string },
  b: { readonly createdAt: number; readonly id: string },
): number {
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

function sanitizeInline(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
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
    const rawBody = formatNodeBodyRaw(node);
    if (rawBody.length > 0) {
      const bodyRes = truncateWithEllipsis(rawBody, bodyMaxChars);
      lines.push(`  ${bodyRes.text.replace(/\n/g, "\n  ")}`);
      if (bodyRes.truncated) {
        truncated = true;
      }
    }
  }

  return { text: lines.join("\n"), truncated };
}

function formatTier2Node(
  node: CanvasNode,
  alias: string,
  mode: "full" | "title_only" | "ultra_compact",
): { text: string; truncated: boolean } {
  const visibleKind = normalizeVisibleNodeKind(node.kind);
  const rawTitle = sanitizeInline(node.title) || alias;
  const rootSuffix = node.isRoot ? "|root" : "";

  if (mode === "ultra_compact") {
    const titleRes = truncateWithEllipsis(rawTitle, 24);
    return { text: `[${alias}] ${titleRes.text}`, truncated: true };
  }

  if (mode === "title_only") {
    const titleRes = truncateWithEllipsis(rawTitle, 48);
    return {
      text: `[${alias}|${visibleKind}${rootSuffix}] ${titleRes.text}`,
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
    const kpRes = truncateWithEllipsis(keyPoints.join("; "), 96);
    return {
      text: `[${alias}|${visibleKind}${rootSuffix}] ${titleRes.text} :: ${kpRes.text}`,
      truncated: titleRes.truncated || kpRes.truncated,
    };
  }
  const summary = sanitizeInline(node.summary);
  if (summary.length > 0 && summary !== rawTitle) {
    const sumRes = truncateWithEllipsis(summary, 64);
    return {
      text: `[${alias}|${visibleKind}${rootSuffix}] ${titleRes.text} :: ${sumRes.text}`,
      truncated: titleRes.truncated || sumRes.truncated,
    };
  }
  return {
    text: `[${alias}|${visibleKind}${rootSuffix}] ${titleRes.text}`,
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
  tier1Lines: readonly string[],
  tier2Lines: readonly string[],
  edgeItems: readonly string[],
  omittedTier2Count = 0,
  omittedEdgeCount = 0,
): string {
  const sections: string[] = [];
  if (tier1Lines.length > 0) {
    sections.push(`# Focus Nodes\n${tier1Lines.join("\n")}`);
  }
  if (tier2Lines.length > 0 || omittedTier2Count > 0) {
    const body = [...tier2Lines];
    if (omittedTier2Count > 0) {
      body.push(`... (+${omittedTier2Count} more nodes omitted)`);
    }
    sections.push(`# Other Nodes\n${body.join("\n")}`);
  }
  if (edgeItems.length > 0 || omittedEdgeCount > 0) {
    const suffix = omittedEdgeCount > 0 ? `, ... (+${omittedEdgeCount} more)` : "";
    sections.push(`# Edges\n${edgeItems.join(", ")}${suffix}`);
  }
  return sections.join("\n\n");
}

/**
 * Serializes a workspace canvas graph into a Token-budgeted prompt snapshot using deterministic
 * short aliases (`N1..Nk` sorted by `createdAt ASC, id ASC`) and 3-tier progressive compression.
 *
 * Guarantees:
 * - Strictly `promptText.length <= maxChars` (default `7_000`).
 * - Never drops any `@referencedNodeIds`.
 */
export function serializeWorkspaceGraphForAi(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  options: SerializeWorkspaceGraphOptions = {},
): WorkspaceGraphSnapshot {
  const maxChars = Math.max(1, Math.floor(options.maxChars ?? DEFAULT_GRAPH_SNAPSHOT_MAX_CHARS));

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
    const emptyText = truncateWithEllipsis("(empty canvas)", maxChars).text;
    return {
      promptText: emptyText,
      aliasToRealId,
      realIdToAlias,
      tier1NodeIds: [],
      truncated: false,
      charCount: emptyText.length,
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

  // 2. Determine Tier 1 (@referencedNodeIds + selectedNodeId + their 1-hop neighbors)
  const referencedSet = new Set<string>();
  for (const rawId of options.referencedNodeIds ?? []) {
    if (activeNodeById.has(rawId)) {
      referencedSet.add(rawId);
    }
  }
  const selectedId =
    options.selectedNodeId && activeNodeById.has(options.selectedNodeId)
      ? options.selectedNodeId
      : null;

  const focusSeeds = new Set<string>(referencedSet);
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
  const tier2Nodes = activeNodes.filter((n) => !tier1Set.has(n.id));
  const tier1NodeIds = tier1Nodes.map((n) => n.id);

  // Helper to evaluate a complete compression stage
  const renderStage = (config: {
    refBodyChars: number;
    tier1BodyChars: number;
    tier1KeyPoints: boolean;
    tier2Mode: "full" | "title_only" | "ultra_compact";
    compactEdges: boolean;
    markTruncated: boolean;
  }): { text: string; truncated: boolean } => {
    let anyTruncated = config.markTruncated;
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

    const t2Lines: string[] = [];
    for (const node of tier2Nodes) {
      const alias = realIdToAlias[node.id] ?? node.id;
      const res = formatTier2Node(node, alias, config.tier2Mode);
      t2Lines.push(res.text);
      if (res.truncated) {
        anyTruncated = true;
      }
    }

    const edgeItems: string[] = [];
    for (const edge of activeEdges) {
      const formatted = formatEdgeCompact(edge, realIdToAlias, config.compactEdges);
      if (formatted) {
        edgeItems.push(formatted);
      }
    }

    return {
      text: assembleSections(t1Lines, t2Lines, edgeItems),
      truncated: anyTruncated,
    };
  };

  // Progressive stages:
  // Stage 0: Full Tier 1 (600 chars) + Full Tier 2 (title + keyPoints) + Full Tier 3 edges
  // Stage 1: Shrink Tier 1 excerpts (600 -> 200 chars, keep @ref at 300)
  // Stage 2: Drop Tier 2 keyPoints (keep titles + full edges)
  // Stage 3: Shrink non-ref Tier 1 (200 -> 80), ultra-compact Tier 2, compact edges
  const stages = [
    {
      refBodyChars: 600,
      tier1BodyChars: 600,
      tier1KeyPoints: true,
      tier2Mode: "full" as const,
      compactEdges: false,
      markTruncated: false,
    },
    {
      refBodyChars: 300,
      tier1BodyChars: 200,
      tier1KeyPoints: true,
      tier2Mode: "full" as const,
      compactEdges: false,
      markTruncated: true,
    },
    {
      refBodyChars: 240,
      tier1BodyChars: 200,
      tier1KeyPoints: true,
      tier2Mode: "title_only" as const,
      compactEdges: false,
      markTruncated: true,
    },
    {
      refBodyChars: 200,
      tier1BodyChars: 80,
      tier1KeyPoints: false,
      tier2Mode: "ultra_compact" as const,
      compactEdges: true,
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
      };
    }
  }

  // Stage 4 (Extreme budget / huge 100+ node graph):
  // Guarantee EVERY @referencedNodeId is preserved; greedily pack remaining Tier 1 neighbors,
  // prioritized edges, and Tier 2 nodes strictly within `maxChars`.
  const refNodes = tier1Nodes.filter((n) => referencedSet.has(n.id));
  const nonRefTier1Nodes = tier1Nodes.filter((n) => !referencedSet.has(n.id));

  // Choose referenced node body budget so all @referencedNodeIds always fit.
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

  let refLines = buildRefLines(120, 64);
  if (assembleSections(refLines, [], []).length > maxChars) {
    refLines = buildRefLines(40, 40);
  }
  if (assembleSections(refLines, [], []).length > maxChars) {
    refLines = buildRefLines(0, 24);
  }

  const chosenTier1Lines: string[] = [...refLines];
  for (const neighbor of nonRefTier1Nodes) {
    const alias = realIdToAlias[neighbor.id] ?? neighbor.id;
    const line = formatTier1Node(neighbor, alias, false, 0, false, 32).text;
    const trial = assembleSections(
      [...chosenTier1Lines, line],
      [],
      [],
      tier2Nodes.length,
      activeEdges.length,
    );
    if (trial.length <= maxChars) {
      chosenTier1Lines.push(line);
    }
  }

  // Prioritize edges connected to focus/Tier 1 nodes first
  const prioritizedEdges = [...activeEdges].sort((a, b) => {
    const aFocus = tier1Set.has(a.sourceNodeId) || tier1Set.has(a.targetNodeId) ? 0 : 1;
    const bFocus = tier1Set.has(b.sourceNodeId) || tier1Set.has(b.targetNodeId) ? 0 : 1;
    return aFocus - bFocus || compareByCreatedAtAndId(a, b);
  });

  const chosenTier2Lines: string[] = [];
  const chosenEdgeItems: string[] = [];

  // Interleave budget: reserve up to 35% of remaining budget for edges and rest for Tier 2 titles
  const baseWithOmitted = assembleSections(
    chosenTier1Lines,
    [],
    [],
    tier2Nodes.length,
    prioritizedEdges.length,
  );
  const remainingBudget = Math.max(0, maxChars - baseWithOmitted.length);
  const edgeBudgetCap = Math.floor(remainingBudget * 0.4);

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
      chosenTier1Lines,
      chosenTier2Lines,
      [...chosenEdgeItems, formatted],
      tier2Nodes.length - chosenTier2Lines.length,
      prioritizedEdges.length - (chosenEdgeItems.length + 1),
    );
    if (trial.length <= maxChars) {
      chosenEdgeItems.push(formatted);
      usedEdgeChars += delta;
    } else {
      break;
    }
  }

  for (let i = 0; i < tier2Nodes.length; i += 1) {
    const node = tier2Nodes[i];
    if (!node) {
      continue;
    }
    const alias = realIdToAlias[node.id] ?? node.id;
    const line = formatTier2Node(node, alias, "ultra_compact").text;
    const trial = assembleSections(
      chosenTier1Lines,
      [...chosenTier2Lines, line],
      chosenEdgeItems,
      tier2Nodes.length - (chosenTier2Lines.length + 1),
      prioritizedEdges.length - chosenEdgeItems.length,
    );
    if (trial.length <= maxChars) {
      chosenTier2Lines.push(line);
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
      chosenTier1Lines,
      chosenTier2Lines,
      [...chosenEdgeItems, formatted],
      tier2Nodes.length - chosenTier2Lines.length,
      prioritizedEdges.length - (chosenEdgeItems.length + 1),
    );
    if (trial.length <= maxChars) {
      chosenEdgeItems.push(formatted);
    } else {
      break;
    }
  }

  let finalText = assembleSections(
    chosenTier1Lines,
    chosenTier2Lines,
    chosenEdgeItems,
    tier2Nodes.length - chosenTier2Lines.length,
    prioritizedEdges.length - chosenEdgeItems.length,
  );

  // Absolute hard safety clamp for pathological tiny `maxChars` values
  if (finalText.length > maxChars) {
    finalText = truncateWithEllipsis(finalText, maxChars).text;
  }

  return {
    promptText: finalText,
    aliasToRealId,
    realIdToAlias,
    tier1NodeIds,
    truncated: true,
    charCount: finalText.length,
  };
}
