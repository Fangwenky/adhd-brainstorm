import type { InspectSpatialScope } from "../model/agentTools.js";
import { escapePromptControlTags } from "../model/promptTags.js";
import { type CanvasEdge, type CanvasNode, normalizeVisibleNodeKind } from "../schema/domain.js";
import {
  computeRectAxisGap,
  type LayoutRect,
  type LayoutSize,
  type NodeBranchSide,
  resolveLayoutNodeSize,
  resolveNodeBranchSide,
} from "./autoLayout.js";
import { deriveWorkspaceGroups } from "./groups.js";
import { computeSubtreeCollapseState } from "./subtreeCollapse.js";
import { clampUtf16Safe } from "./tableClamp.js";

export interface SpatialViewportBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zoom?: number;
}

export interface SpatialLayoutContextInput {
  readonly workspaceTitle?: string;
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeSizes?: ReadonlyMap<string, LayoutSize>;
  readonly pinnedNodeIds?: ReadonlySet<string>;
  readonly hiddenNodeIds?: ReadonlySet<string>;
  readonly collapsedNodeIds?: ReadonlySet<string>;
  readonly selectedNodeId?: string | null;
  readonly viewport?: SpatialViewportBounds | null;
  readonly realIdToAlias?: Readonly<Record<string, string>>;
  readonly scope?: InspectSpatialScope;
  readonly groupKey?: string;
  readonly targetIds?: readonly string[];
  readonly includeViewport?: boolean;
  readonly fontScaleFactor?: number;
}

export interface SpatialBranchSummary {
  readonly nodeId: string;
  readonly alias: string;
  readonly title: string;
  readonly side: NodeBranchSide | "center";
  readonly nodeCount: number;
  readonly hiddenCount: number;
  readonly pinned: boolean;
  readonly collapsed: boolean;
  readonly minY: number;
  readonly maxY: number;
}

export interface SpatialGroupOverview {
  readonly groupKey: string;
  readonly rootNodeId: string;
  readonly rootAlias: string;
  readonly title: string;
  readonly bbox: LayoutRect;
  readonly aspectRatio: number;
  readonly nodeCount: number;
  readonly visibleNodeCount: number;
  readonly pinnedNodeIds: readonly string[];
  readonly collapsedNodeIds: readonly string[];
  readonly leftBranchCount: number;
  readonly leftNodeCount: number;
  readonly rightBranchCount: number;
  readonly rightNodeCount: number;
  readonly branches: readonly SpatialBranchSummary[];
  readonly relativePosition?: string;
}

export type SpatialDiagnosticKind = "overlap" | "imbalance" | "crowding" | "offscreen" | "isolated";

export interface SpatialDiagnostic {
  readonly kind: SpatialDiagnosticKind;
  readonly severity: "info" | "warning";
  readonly message: string;
  readonly nodeIds: readonly string[];
  readonly groupKey?: string;
}

export interface SpatialLayoutSnapshot {
  readonly workspaceTitle?: string;
  readonly viewport: SpatialViewportBounds | null;
  readonly visibleNodeIds: readonly string[];
  readonly totalNodeCount: number;
  readonly groups: readonly SpatialGroupOverview[];
  readonly diagnostics: readonly SpatialDiagnostic[];
  readonly openRegions: readonly string[];
  readonly summaryText: string;
}

const DEFAULT_OVERVIEW_MAX_CHARS = 1_600;
const DEFAULT_PROMPT_SUMMARY_MAX_CHARS = 560;
const MAX_OVERLAP_DIAGNOSTICS = 6;
const CROWDING_GAP_THRESHOLD_PX = 6;
const MIN_FREE_QUADRANT_WIDTH_PX = 140;
const MIN_FREE_QUADRANT_HEIGHT_PX = 36;

/**
 * Preserves canonical workspace-level group labels (`G1`, `G2`, ...) across scoped snapshots
 * without mutating or extending the frozen Stage 0 `SpatialGroupOverview` contract.
 */
const CANONICAL_GROUP_LABEL_MAP = new WeakMap<SpatialGroupOverview, string>();

function getCanonicalGroupLabel(group: SpatialGroupOverview, fallbackIndex: number): string {
  return CANONICAL_GROUP_LABEL_MAP.get(group) ?? `G${fallbackIndex + 1}`;
}

function finiteOr(value: number | undefined | null, fallback: number): number {
  return value !== undefined && value !== null && Number.isFinite(value) ? value : fallback;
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

function stripControlAndBidiChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // Replace CR/LF/TAB with space.
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += " ";
      continue;
    }
    // Strip C0 control chars (0x00..0x1f), DEL (0x7f), and BiDi override/isolate controls.
    if (
      code <= 0x1f ||
      code === 0x7f ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      continue;
    }
    out += text[i] ?? "";
  }
  return out;
}

function sanitizeSpatialText(text: string, maxChars: number): string {
  const escaped = escapePromptControlTags(stripControlAndBidiChars(text))
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (escaped.length <= maxChars) {
    return escaped;
  }
  if (maxChars <= 1) {
    return "…";
  }
  return `${clampUtf16Safe(escaped, maxChars - 1).trimEnd()}…`;
}

function rectsIntersect(a: Readonly<LayoutRect>, b: Readonly<LayoutRect>): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function buildBranchChildrenMap(
  activeNodes: readonly CanvasNode[],
  activeEdges: readonly CanvasEdge[],
): Map<string, Set<string>> {
  const activeIds = new Set<string>(activeNodes.map((n) => n.id));
  const childrenByParent = new Map<string, Set<string>>();

  const addLink = (parentId: string, childId: string): void => {
    if (parentId === childId || !activeIds.has(parentId) || !activeIds.has(childId)) {
      return;
    }
    let set = childrenByParent.get(parentId);
    if (!set) {
      set = new Set<string>();
      childrenByParent.set(parentId, set);
    }
    set.add(childId);
  };

  for (const edge of activeEdges) {
    if (edge.kind === "branch") {
      addLink(edge.sourceNodeId, edge.targetNodeId);
    }
  }
  for (const node of activeNodes) {
    if (node.parentId !== null) {
      addLink(node.parentId, node.id);
    }
  }
  return childrenByParent;
}

function collectSubtreeIds(
  rootId: string,
  childrenByParent: ReadonlyMap<string, ReadonlySet<string>>,
  allowedIds?: ReadonlySet<string>,
): string[] {
  const visited = new Set<string>([rootId]);
  const ordered: string[] = [rootId];
  let head = 0;

  while (head < ordered.length) {
    const cur = ordered[head];
    head += 1;
    if (!cur) break;
    const children = childrenByParent.get(cur);
    if (!children) continue;
    for (const childId of children) {
      if (allowedIds && !allowedIds.has(childId)) {
        continue;
      }
      if (!visited.has(childId)) {
        visited.add(childId);
        ordered.push(childId);
      }
    }
  }

  return ordered;
}

function computeRelativePositionLabel(
  target: Readonly<LayoutRect>,
  reference: Readonly<LayoutRect>,
  refLabel: string,
): string {
  const tol = 10;
  const isBelow = target.y >= reference.y + reference.height - tol;
  const isAbove = target.y + target.height <= reference.y + tol;
  const isRight = target.x >= reference.x + reference.width - tol;
  const isLeft = target.x + target.width <= reference.x + tol;

  if (isBelow && isRight) return `bottom_right of ${refLabel}`;
  if (isBelow && isLeft) return `bottom_left of ${refLabel}`;
  if (isBelow) return `below ${refLabel}`;
  if (isAbove && isRight) return `top_right of ${refLabel}`;
  if (isAbove && isLeft) return `top_left of ${refLabel}`;
  if (isAbove) return `above ${refLabel}`;
  if (isRight) return `right_of ${refLabel}`;
  if (isLeft) return `left_of ${refLabel}`;
  return `overlapping ${refLabel}`;
}

function computeOpenRegions(
  allWorkspaceVisibleRects: readonly LayoutRect[],
  viewport: SpatialViewportBounds | null,
): string[] {
  if (allWorkspaceVisibleRects.length === 0) {
    if (viewport) {
      const cx = Math.round(viewport.x + viewport.width / 2);
      const cy = Math.round(viewport.y + viewport.height / 2);
      return [`viewport-center around (${cx},${cy})`];
    }
    return [];
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of allWorkspaceVisibleRects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const pad = 48;

  // Check interior quadrants of the full workspace bounding box with a minimum usable card clearance
  // (>= 140x36px) so tiny slivers are never advertised as open quadrants.
  const quadRects: ReadonlyArray<{
    readonly label: string;
    readonly rect: LayoutRect;
    readonly anchorX: number;
    readonly anchorY: number;
  }> = [
    {
      label: "top-left",
      rect: { x: minX, y: minY, width: Math.max(0, cx - minX), height: Math.max(0, cy - minY) },
      anchorX: Math.round(minX + (cx - minX) / 2),
      anchorY: Math.round(minY + (cy - minY) / 2),
    },
    {
      label: "top-right",
      rect: { x: cx, y: minY, width: Math.max(0, maxX - cx), height: Math.max(0, cy - minY) },
      anchorX: Math.round(cx + (maxX - cx) / 2),
      anchorY: Math.round(minY + (cy - minY) / 2),
    },
    {
      label: "bottom-left",
      rect: { x: minX, y: cy, width: Math.max(0, cx - minX), height: Math.max(0, maxY - cy) },
      anchorX: Math.round(minX + (cx - minX) / 2),
      anchorY: Math.round(cy + (maxY - cy) / 2),
    },
    {
      label: "bottom-right",
      rect: { x: cx, y: cy, width: Math.max(0, maxX - cx), height: Math.max(0, maxY - cy) },
      anchorX: Math.round(cx + (maxX - cx) / 2),
      anchorY: Math.round(cy + (maxY - cy) / 2),
    },
  ];

  const regions: string[] = [];
  if (allWorkspaceVisibleRects.length >= 2) {
    for (const q of quadRects) {
      if (
        q.rect.width < MIN_FREE_QUADRANT_WIDTH_PX ||
        q.rect.height < MIN_FREE_QUADRANT_HEIGHT_PX
      ) {
        continue;
      }
      const occupied = allWorkspaceVisibleRects.some((r) => rectsIntersect(r, q.rect));
      if (!occupied) {
        regions.push(`${q.label} around (${q.anchorX},${q.anchorY})`);
      }
    }
  }

  // Always offer exterior open regions (below & right) so callers have deterministic open slots.
  if (regions.length < 2) {
    regions.push(`below around (${Math.round(cx)},${Math.round(maxY + pad)})`);
  }
  if (regions.length < 3) {
    regions.push(`right around (${Math.round(maxX + pad)},${Math.round(cy)})`);
  }
  return regions.slice(0, 3);
}

interface ScopedNodeDetailLine {
  readonly alias: string;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly side: string;
  readonly pinned: boolean;
  readonly hiddenCount: number;
}

function buildSpatialOverviewText(
  snapshot: Omit<SpatialLayoutSnapshot, "summaryText">,
  options?: {
    readonly realIdToAlias?: Readonly<Record<string, string>>;
    readonly kindById?: ReadonlyMap<string, string>;
    readonly selectedAlias?: string | null;
    readonly scopedNodeLines?: readonly ScopedNodeDetailLine[];
    readonly maxChars?: number;
  },
): string {
  if (snapshot.totalNodeCount === 0 && snapshot.groups.length === 0 && snapshot.viewport === null) {
    return "";
  }

  const maxChars = Math.max(
    180,
    Math.floor(finiteOr(options?.maxChars, DEFAULT_OVERVIEW_MAX_CHARS)),
  );
  const aliasOf = (id: string): string =>
    sanitizeSpatialText(options?.realIdToAlias?.[id] ?? id, 32);

  const attrs: string[] = [];
  if (snapshot.workspaceTitle && snapshot.workspaceTitle.trim().length > 0) {
    attrs.push(`workspace="${sanitizeSpatialText(snapshot.workspaceTitle, 40)}"`);
  }
  if (snapshot.viewport) {
    const vp = snapshot.viewport;
    const cx = Math.round(vp.x + vp.width / 2);
    const cy = Math.round(vp.y + vp.height / 2);
    const zoomPart =
      vp.zoom !== undefined && Number.isFinite(vp.zoom) ? ` zoom=${vp.zoom.toFixed(2)}` : "";
    attrs.push(
      `viewport="${Math.round(vp.width)}x${Math.round(vp.height)}${zoomPart} center=(${cx},${cy})"`,
    );
  }
  if (options?.selectedAlias) {
    attrs.push(`selected="${sanitizeSpatialText(options.selectedAlias, 32)}"`);
  }
  attrs.push(`nodes="${snapshot.totalNodeCount}"`);

  const header = `<spatial_layout ${attrs.join(" ")}>`;
  const footer = "</spatial_layout>";

  // 1. Always build & reserve budget for <diagnostics> first so diagnostics are never truncated away.
  const diagLines: string[] = ["  <diagnostics>"];
  const overlaps = snapshot.diagnostics.filter((d) => d.kind === "overlap");
  const imbalances = snapshot.diagnostics.filter((d) => d.kind === "imbalance");
  const others = snapshot.diagnostics.filter((d) => d.kind !== "overlap" && d.kind !== "imbalance");

  for (const imb of imbalances.slice(0, 4)) {
    diagLines.push(`    - IMBALANCE: ${sanitizeSpatialText(imb.message, 96)}`);
  }
  if (overlaps.length === 0) {
    diagLines.push("    - OVERLAP: none");
  } else {
    for (const ov of overlaps.slice(0, 4)) {
      diagLines.push(`    - OVERLAP: ${sanitizeSpatialText(ov.message, 96)}`);
    }
  }
  for (const other of others.slice(0, 3)) {
    diagLines.push(`    - ${other.kind.toUpperCase()}: ${sanitizeSpatialText(other.message, 96)}`);
  }
  if (snapshot.openRegions.length > 0) {
    diagLines.push(
      `    - FREE_QUADRANT: ${snapshot.openRegions
        .slice(0, 2)
        .map((r) => sanitizeSpatialText(r, 48))
        .join("; ")}`,
    );
  }
  diagLines.push("  </diagnostics>");
  const diagnosticsBlock = diagLines.join("\n");

  // 2. Build bounded <nodes> block (when scoped to nodes/subtree), capped so groups + diagnostics fit.
  let nodesBlock = "";
  if (options?.scopedNodeLines && options.scopedNodeLines.length > 0) {
    const maxNodesBudget = Math.max(
      120,
      Math.floor((maxChars - header.length - diagnosticsBlock.length - footer.length) * 0.45),
    );
    const openNodeTag = "  <nodes>";
    const nodeLines: string[] = [openNodeTag];
    const closeNodeTag = "  </nodes>";
    let used = openNodeTag.length + 1 + closeNodeTag.length;
    let shown = 0;
    for (const n of options.scopedNodeLines.slice(0, 16)) {
      const tags: string[] = [n.side];
      if (n.pinned) tags.push("PINNED");
      if (n.hiddenCount > 0) tags.push(`COLLAPSED:+${n.hiddenCount}`);
      const line = `    ${sanitizeSpatialText(n.alias, 24)} (${n.kind}) [${Math.round(n.x)},${Math.round(n.y)} ${Math.round(n.width)}x${Math.round(n.height)}] ${tags.join(",")}`;
      const remaining = options.scopedNodeLines.length - (shown + 1);
      const moreReserve = remaining > 0 ? 28 : 0;
      if (shown > 0 && used + line.length + 1 + moreReserve > maxNodesBudget) {
        break;
      }
      nodeLines.push(line);
      used += line.length + 1;
      shown += 1;
    }
    if (shown < options.scopedNodeLines.length) {
      nodeLines.push(`    <!-- +${options.scopedNodeLines.length - shown} more nodes -->`);
    }
    nodeLines.push(closeNodeTag);
    nodesBlock = nodeLines.join("\n");
  }

  const fixedParts = [header, ...(nodesBlock ? [nodesBlock] : []), diagnosticsBlock, footer];
  const fixedChars = fixedParts.join("\n").length;
  const groupBudget = Math.max(0, maxChars - fixedChars - 1);

  const formatGroupBlock = (
    g: SpatialGroupOverview,
    idx: number,
    compactBranches: boolean,
    maxBranchesPerSide: number,
  ): string => {
    const gId = getCanonicalGroupLabel(g, idx);
    const minX = Math.round(g.bbox.x);
    const minY = Math.round(g.bbox.y);
    const maxX = Math.round(g.bbox.x + g.bbox.width);
    const maxY = Math.round(g.bbox.y + g.bbox.height);
    const w = Math.round(g.bbox.width);
    const h = Math.round(g.bbox.height);

    const gAttrs: string[] = [
      `id="${gId}"`,
      `root="${sanitizeSpatialText(g.rootAlias, 32)}"`,
      `bbox="[${minX},${minY}->${maxX},${maxY}] (${w}x${h}, r=${g.aspectRatio.toFixed(2)})"`,
    ];
    if (g.relativePosition) {
      gAttrs.push(`pos="${sanitizeSpatialText(g.relativePosition, 32)}"`);
    }
    if (g.pinnedNodeIds.length > 0) {
      const pinnedLabels = g.pinnedNodeIds.slice(0, 6).map(aliasOf).join(",");
      gAttrs.push(`pinned="${pinnedLabels}"`);
    }

    const lines: string[] = [`  <group ${gAttrs.join(" ")}>`];

    if (g.branches.length === 0) {
      const kindLabel = options?.kindById?.get(g.rootNodeId) ?? "note";
      const flags: string[] = [];
      if (g.pinnedNodeIds.includes(g.rootNodeId)) flags.push("PINNED");
      if (g.collapsedNodeIds.includes(g.rootNodeId)) {
        const hidden = Math.max(0, g.nodeCount - g.visibleNodeCount);
        flags.push(`COLLAPSED:+${hidden}`);
      }
      const flagSuffix = flags.length > 0 ? `, ${flags.join(",")}` : "";
      const safeTitle = sanitizeSpatialText(g.title, 28);
      lines.push(
        `    STANDALONE: ${sanitizeSpatialText(g.rootAlias, 32)}(${kindLabel}, "${safeTitle}"${flagSuffix})`,
      );
    } else {
      const leftBranches = g.branches.filter((b) => b.side === "left");
      const rightBranches = g.branches.filter((b) => b.side === "right");
      const centerBranches = g.branches.filter((b) => b.side === "center");

      const formatBranchEntry = (b: SpatialBranchSummary): string => {
        const parts: string[] = [`${b.nodeCount}n`];
        if (b.pinned) parts.push("PINNED");
        if (b.collapsed || b.hiddenCount > 0) parts.push(`COLLAPSED:+${b.hiddenCount}`);
        if (!compactBranches) {
          parts.push(`y:${Math.round(b.minY)}..${Math.round(b.maxY)}`);
        }
        return `${sanitizeSpatialText(b.alias, 24)}[${parts.join(",")}]`;
      };

      const formatSideList = (branchList: readonly SpatialBranchSummary[]): string => {
        const shown = branchList.slice(0, maxBranchesPerSide);
        const omitted = branchList.length - shown.length;
        const text = shown.map(formatBranchEntry).join(", ");
        return omitted > 0 ? `${text}, ...+${omitted} more` : text;
      };

      if (leftBranches.length > 0) {
        lines.push(
          `    LEFT(${g.leftBranchCount}b,${g.leftNodeCount}n): ${formatSideList(leftBranches)}`,
        );
      }
      if (rightBranches.length > 0) {
        lines.push(
          `    RIGHT(${g.rightBranchCount}b,${g.rightNodeCount}n): ${formatSideList(rightBranches)}`,
        );
      }
      if (centerBranches.length > 0) {
        const centerNodes = centerBranches.reduce((sum, b) => sum + b.nodeCount, 0);
        lines.push(
          `    CENTER(${centerBranches.length}b,${centerNodes}n): ${formatSideList(centerBranches)}`,
        );
      }
    }

    lines.push("  </group>");
    return lines.join("\n");
  };

  const renderGroupsWithinBudget = (
    compactBranches: boolean,
    maxBranchesPerSide: number,
  ): { readonly blocks: string[]; readonly allFit: boolean } => {
    const blocks: string[] = [];
    let used = 0;
    for (let i = 0; i < snapshot.groups.length; i += 1) {
      const g = snapshot.groups[i];
      if (!g) continue;
      const block = formatGroupBlock(g, i, compactBranches, maxBranchesPerSide);
      const remainingAfter = snapshot.groups.length - (i + 1);
      const moreComment = remainingAfter > 0 ? `  <!-- +${remainingAfter} more groups -->` : "";
      const nextUsed = used + (blocks.length > 0 ? 1 : 0) + block.length;
      const neededWithMore = nextUsed + (moreComment ? 1 + moreComment.length : 0);
      if (neededWithMore <= groupBudget) {
        blocks.push(block);
        used = nextUsed;
      } else {
        const omittedCount = snapshot.groups.length - i;
        const comment = `  <!-- +${omittedCount} more groups -->`;
        if (used + (blocks.length > 0 ? 1 : 0) + comment.length <= groupBudget) {
          blocks.push(comment);
        }
        return { blocks, allFit: false };
      }
    }
    return { blocks, allFit: true };
  };

  // Progressively compact branch detail before dropping trailing groups so XML stays 100% valid
  // and <diagnostics> is always preserved intact.
  const tiers: ReadonlyArray<readonly [boolean, number]> = [
    [false, Number.POSITIVE_INFINITY],
    [true, Number.POSITIVE_INFINITY],
    [true, 6],
    [true, 3],
    [true, 1],
  ];

  let chosenGroupBlocks: string[] = [];
  for (const [compact, branchCap] of tiers) {
    const attempt = renderGroupsWithinBudget(compact, branchCap);
    chosenGroupBlocks = attempt.blocks;
    if (attempt.allFit) {
      break;
    }
  }

  const finalSections: string[] = [
    header,
    ...chosenGroupBlocks,
    ...(nodesBlock ? [nodesBlock] : []),
    diagnosticsBlock,
    footer,
  ];
  return finalSections.join("\n");
}

/**
 * Builds a deterministic, collapse-aware two-layer spatial layout snapshot of the active workspace
 * (or requested scope), including group bounding boxes, bilateral branch counts, pinned/collapsed
 * markers, overlap/imbalance diagnostics, and open quadrant regions.
 */
export function buildSpatialLayoutSnapshot(
  input: SpatialLayoutContextInput,
): SpatialLayoutSnapshot {
  const activeNodes = input.nodes.filter((node) => node.deletedAt === null);
  const activeById = new Map<string, CanvasNode>();
  for (const node of activeNodes) {
    activeById.set(node.id, node);
  }
  const activeEdges = input.edges.filter(
    (edge) =>
      edge.deletedAt === null &&
      edge.sourceNodeId !== edge.targetNodeId &&
      activeById.has(edge.sourceNodeId) &&
      activeById.has(edge.targetNodeId),
  );

  const includeViewport = input.includeViewport !== false;
  const rawViewport = includeViewport ? (input.viewport ?? null) : null;
  const effectiveViewport: SpatialViewportBounds | null = rawViewport
    ? {
        x: finiteOr(rawViewport.x, 0),
        y: finiteOr(rawViewport.y, 0),
        width: Math.max(1, finiteOr(rawViewport.width, 1)),
        height: Math.max(1, finiteOr(rawViewport.height, 1)),
        ...(rawViewport.zoom !== undefined && Number.isFinite(rawViewport.zoom)
          ? { zoom: rawViewport.zoom }
          : {}),
      }
    : null;

  if (activeNodes.length === 0) {
    const emptyBase = {
      ...(input.workspaceTitle !== undefined ? { workspaceTitle: input.workspaceTitle } : {}),
      viewport: effectiveViewport,
      visibleNodeIds: [] as readonly string[],
      totalNodeCount: 0,
      groups: [] as readonly SpatialGroupOverview[],
      diagnostics: [] as readonly SpatialDiagnostic[],
      openRegions: effectiveViewport ? computeOpenRegions([], effectiveViewport) : ([] as string[]),
    };
    return {
      ...emptyBase,
      summaryText: buildSpatialOverviewText(emptyBase),
    };
  }

  const aliasOf = (id: string): string => input.realIdToAlias?.[id] ?? id;
  const pinnedSet = input.pinnedNodeIds ?? new Set<string>();
  const collapseState = computeSubtreeCollapseState(
    activeNodes,
    activeEdges,
    input.collapsedNodeIds ?? new Set<string>(),
  );

  const effectiveHiddenIds = new Set<string>(collapseState.hiddenNodeIds);
  if (input.hiddenNodeIds) {
    for (const id of input.hiddenNodeIds) {
      if (activeById.has(id)) {
        effectiveHiddenIds.add(id);
      }
    }
  }

  // Only visible nodes can be reported as active collapsed handles (never hidden nested collapsed nodes).
  const effectiveCollapsedIds = new Set<string>();
  for (const id of collapseState.prunedCollapsedIds) {
    if (!effectiveHiddenIds.has(id)) {
      effectiveCollapsedIds.add(id);
    }
  }
  const childrenByParent = buildBranchChildrenMap(activeNodes, activeEdges);

  // Also detect visible parents whose direct children were explicitly passed in hiddenNodeIds.
  if (input.hiddenNodeIds && input.hiddenNodeIds.size > 0) {
    for (const [parentId, children] of childrenByParent.entries()) {
      if (effectiveHiddenIds.has(parentId)) continue;
      for (const childId of children) {
        if (effectiveHiddenIds.has(childId)) {
          effectiveCollapsedIds.add(parentId);
          break;
        }
      }
    }
  }

  const visibleActiveNodes = activeNodes.filter((n) => !effectiveHiddenIds.has(n.id));
  const visibleById = new Map<string, CanvasNode>();
  for (const node of visibleActiveNodes) {
    visibleById.set(node.id, node);
  }
  const visibleEdges = activeEdges.filter(
    (e) => visibleById.has(e.sourceNodeId) && visibleById.has(e.targetNodeId),
  );

  const derived = deriveWorkspaceGroups({ nodes: activeNodes, edges: activeEdges });
  const visibleDerived = deriveWorkspaceGroups({ nodes: visibleActiveNodes, edges: visibleEdges });
  const implicitRootIds = new Set<string>();
  const groupRootNodeIds = new Set<string>();
  for (const group of visibleDerived.groups) {
    groupRootNodeIds.add(group.anchorNodeId);
    if (group.rootNodeId !== null) {
      groupRootNodeIds.add(group.rootNodeId);
    }
    if (group.memberIds.length > 1) {
      implicitRootIds.add(group.anchorNodeId);
      if (group.rootNodeId !== null) {
        implicitRootIds.add(group.rootNodeId);
      }
    }
  }

  const sizeOpts =
    input.fontScaleFactor !== undefined ? { fontScaleFactor: input.fontScaleFactor } : undefined;
  const rectById = new Map<string, LayoutRect>();
  const kindById = new Map<string, string>();
  const allVisibleRects: LayoutRect[] = [];

  for (const node of visibleActiveNodes) {
    const isRoot = node.isRoot || implicitRootIds.has(node.id);
    const size = resolveLayoutNodeSize(
      node,
      input.nodeSizes,
      isRoot ? { ...sizeOpts, isRoot: true } : sizeOpts,
    );
    const rect: LayoutRect = {
      id: node.id,
      x: finiteOr(node.x, 0),
      y: finiteOr(node.y, 0),
      width: size.width,
      height: size.height,
    };
    rectById.set(node.id, rect);
    allVisibleRects.push(rect);
    kindById.set(node.id, normalizeVisibleNodeKind(node.kind));
  }

  const branchSideById = resolveNodeBranchSide(
    visibleActiveNodes,
    visibleEdges,
    input.nodeSizes,
    input.fontScaleFactor,
  );

  // Compute viewport-visible node IDs when viewport is provided; otherwise all non-hidden active node IDs.
  const viewportVisibleIds: string[] = [];
  if (effectiveViewport) {
    const vpRect: LayoutRect = {
      x: effectiveViewport.x,
      y: effectiveViewport.y,
      width: effectiveViewport.width,
      height: effectiveViewport.height,
    };
    for (const node of visibleActiveNodes) {
      const rect = rectById.get(node.id);
      if (rect && rectsIntersect(rect, vpRect)) {
        viewportVisibleIds.push(node.id);
      }
    }
  } else {
    for (const node of visibleActiveNodes) {
      viewportVisibleIds.push(node.id);
    }
  }
  const viewportVisibleSet = new Set<string>(viewportVisibleIds);

  // Build full group overviews first and freeze canonical workspace labels (G1, G2, ...) for all scopes.
  const allGroups: SpatialGroupOverview[] = [];
  for (let gIdx = 0; gIdx < derived.groups.length; gIdx += 1) {
    const group = derived.groups[gIdx];
    if (!group) continue;
    const memberSet = new Set<string>(group.memberIds);
    const visibleMembers = group.memberIds.filter((id) => visibleById.has(id));
    if (visibleMembers.length === 0) {
      continue;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of visibleMembers) {
      const r = rectById.get(id);
      if (!r) continue;
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.width);
      maxY = Math.max(maxY, r.y + r.height);
    }

    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);
    const bbox: LayoutRect = {
      x: Math.round(minX),
      y: Math.round(minY),
      width: Math.round(width),
      height: Math.round(height),
    };
    const aspectRatio = Number((width / height).toFixed(2));

    const rootNodeId = group.anchorNodeId;
    const rootRect = rectById.get(rootNodeId);
    const rootCx = rootRect ? rootRect.x + rootRect.width / 2 : bbox.x + bbox.width / 2;

    const directChildren = Array.from(childrenByParent.get(rootNodeId) ?? [])
      .filter((cid) => memberSet.has(cid) && visibleById.has(cid))
      .map((cid) => activeById.get(cid))
      .filter((n): n is CanvasNode => n !== undefined)
      .sort(compareNodesDeterministic);

    const branches: SpatialBranchSummary[] = [];
    let leftBranchCount = 0;
    let leftNodeCount = 0;
    let rightBranchCount = 0;
    let rightNodeCount = 0;

    for (const branchNode of directChildren) {
      const subtreeIds = collectSubtreeIds(branchNode.id, childrenByParent, memberSet);
      const visibleSubtreeIds = subtreeIds.filter((id) => visibleById.has(id));
      const hiddenCount = subtreeIds.length - visibleSubtreeIds.length;
      const bRect = rectById.get(branchNode.id);
      const bCx = bRect ? bRect.x + bRect.width / 2 : rootCx;
      let side: NodeBranchSide | "center" = branchSideById.get(branchNode.id) ?? "right";
      if (Math.abs(bCx - rootCx) <= 1) {
        side = "center";
      }

      let bMinY = Infinity;
      let bMaxY = -Infinity;
      for (const sid of visibleSubtreeIds) {
        const sr = rectById.get(sid);
        if (!sr) continue;
        bMinY = Math.min(bMinY, sr.y);
        bMaxY = Math.max(bMaxY, sr.y + sr.height);
      }
      if (!Number.isFinite(bMinY)) {
        bMinY = bRect?.y ?? bbox.y;
        bMaxY = (bRect?.y ?? bbox.y) + (bRect?.height ?? 0);
      }

      // Only visible nodes contribute to visible branch counts, pinned status, and side balance;
      // collapsed descendants remain explicitly reported via `hiddenCount` / `COLLAPSED:+N`.
      const branchPinned = visibleSubtreeIds.some((id) => pinnedSet.has(id));
      const branchCollapsed = effectiveCollapsedIds.has(branchNode.id);
      const visibleBranchCount = visibleSubtreeIds.length;

      branches.push({
        nodeId: branchNode.id,
        alias: aliasOf(branchNode.id),
        title: sanitizeSpatialText(branchNode.title || aliasOf(branchNode.id), 32),
        side,
        nodeCount: visibleBranchCount,
        hiddenCount,
        pinned: branchPinned,
        collapsed: branchCollapsed,
        minY: Math.round(bMinY),
        maxY: Math.round(bMaxY),
      });

      if (side === "left") {
        leftBranchCount += 1;
        leftNodeCount += visibleBranchCount;
      } else if (side === "right") {
        rightBranchCount += 1;
        rightNodeCount += visibleBranchCount;
      }
    }

    const pinnedNodeIds = visibleMembers.filter((id) => pinnedSet.has(id));
    const collapsedNodeIds = visibleMembers.filter((id) => effectiveCollapsedIds.has(id));
    const firstGroup = allGroups[0];
    const relativePosition =
      firstGroup !== undefined
        ? computeRelativePositionLabel(bbox, firstGroup.bbox, "G1")
        : undefined;

    const overview: SpatialGroupOverview = {
      groupKey: group.groupKey,
      rootNodeId,
      rootAlias: aliasOf(rootNodeId),
      title: sanitizeSpatialText(group.title, 40),
      bbox,
      aspectRatio,
      nodeCount: group.memberIds.length,
      visibleNodeCount: visibleMembers.length,
      pinnedNodeIds,
      collapsedNodeIds,
      leftBranchCount,
      leftNodeCount,
      rightBranchCount,
      rightNodeCount,
      branches,
      ...(relativePosition !== undefined ? { relativePosition } : {}),
    };
    const canonicalLabel = `G${allGroups.length + 1}`;
    CANONICAL_GROUP_LABEL_MAP.set(overview, canonicalLabel);
    allGroups.push(overview);
  }

  // Apply scope filtering while preserving canonical workspace group labels (G1/G2/...).
  const scope: InspectSpatialScope = input.scope ?? (input.groupKey ? "group" : "workspace");
  let scopedGroups = allGroups;
  let scopedNodeIds: Set<string> | null = null;

  if (scope === "group" && input.groupKey) {
    const query = input.groupKey.trim();
    const upper = query.toUpperCase();
    scopedGroups = allGroups.filter((g, idx) => {
      if (g.groupKey === query || g.rootNodeId === query || g.rootAlias === query) {
        return true;
      }
      return getCanonicalGroupLabel(g, idx) === upper;
    });
    const matchedGroupKeys = new Set(scopedGroups.map((g) => g.groupKey));
    scopedNodeIds = new Set<string>();
    for (const dg of derived.groups) {
      if (matchedGroupKeys.has(dg.groupKey)) {
        for (const id of dg.memberIds) {
          if (visibleById.has(id)) scopedNodeIds.add(id);
        }
      }
    }
  } else if (scope === "viewport" && effectiveViewport) {
    scopedNodeIds = new Set<string>(viewportVisibleIds);
    const touchedKeys = new Set<string>();
    for (const id of viewportVisibleIds) {
      const gk = derived.groupKeyByNodeId.get(id);
      if (gk) touchedKeys.add(gk);
    }
    scopedGroups = allGroups.filter((g) => touchedKeys.has(g.groupKey));
  } else if (
    (scope === "subtree" || scope === "nodes") &&
    input.targetIds &&
    input.targetIds.length > 0
  ) {
    const targetSet = new Set<string>();
    for (const rawTarget of input.targetIds) {
      if (visibleById.has(rawTarget)) {
        if (scope === "subtree") {
          for (const sid of collectSubtreeIds(rawTarget, childrenByParent)) {
            if (visibleById.has(sid)) targetSet.add(sid);
          }
        } else {
          targetSet.add(rawTarget);
        }
      }
    }
    scopedNodeIds = targetSet;
    const touchedKeys = new Set<string>();
    for (const id of targetSet) {
      const gk = derived.groupKeyByNodeId.get(id);
      if (gk) touchedKeys.add(gk);
    }
    scopedGroups = allGroups.filter((g) => touchedKeys.has(g.groupKey));
  }

  const scopedVisibleRects: LayoutRect[] = [];
  for (const node of visibleActiveNodes) {
    if (scopedNodeIds && !scopedNodeIds.has(node.id)) {
      continue;
    }
    const r = rectById.get(node.id);
    if (r) scopedVisibleRects.push(r);
  }

  // Compute spatial diagnostics (strictly on visible non-hidden nodes!).
  const diagnostics: SpatialDiagnostic[] = [];

  // 1. Imbalance diagnostics per multi-branch group (strictly based on visible L/R node counts).
  for (let i = 0; i < scopedGroups.length; i += 1) {
    const g = scopedGroups[i];
    if (!g || g.branches.length < 2) continue;
    const left = g.leftNodeCount;
    const right = g.rightNodeCount;
    const maxSide = Math.max(left, right);
    const minSide = Math.min(left, right);
    const heavyLabel = right >= left ? "right" : "left";
    const lightLabel = right >= left ? "left" : "right";
    const isImbalanced =
      (minSide === 0 && maxSide >= 2) ||
      (minSide > 0 && maxSide / minSide >= 2 && maxSide - minSide >= 3);
    if (isImbalanced) {
      const ratioStr = minSide > 0 ? ` (${(maxSide / minSide).toFixed(1)}x)` : "";
      const gLabel = getCanonicalGroupLabel(g, i);
      diagnostics.push({
        kind: "imbalance",
        severity: "warning",
        message: `${gLabel} ${heavyLabel}=${maxSide}n vs ${lightLabel}=${minSide}n${ratioStr}`,
        nodeIds: g.branches.map((b) => b.nodeId),
        groupKey: g.groupKey,
      });
    }
  }

  // 2. Overlap & crowding diagnostics across visible nodes in scope.
  let overlapCount = 0;
  const crowdingNodeIds = new Set<string>();
  let crowdingPairs = 0;

  for (let i = 0; i < scopedVisibleRects.length; i += 1) {
    const a = scopedVisibleRects[i];
    if (!a?.id) continue;
    for (let j = i + 1; j < scopedVisibleRects.length; j += 1) {
      const b = scopedVisibleRects[j];
      if (!b?.id) continue;
      const gap = computeRectAxisGap(a, b);
      if (gap < 0) {
        overlapCount += 1;
        if (overlapCount <= MAX_OVERLAP_DIAGNOSTICS) {
          const overlapPx = Math.max(1, Math.round(-gap));
          const groupKey = derived.groupKeyByNodeId.get(a.id);
          diagnostics.push({
            kind: "overlap",
            severity: "warning",
            message: `${aliasOf(a.id)} ↔ ${aliasOf(b.id)} (${overlapPx}px)`,
            nodeIds: [a.id, b.id],
            ...(groupKey !== undefined ? { groupKey } : {}),
          });
        }
      } else if (gap < CROWDING_GAP_THRESHOLD_PX) {
        crowdingPairs += 1;
        crowdingNodeIds.add(a.id);
        crowdingNodeIds.add(b.id);
      }
    }
  }

  if (overlapCount === 0 && crowdingPairs >= 2) {
    diagnostics.push({
      kind: "crowding",
      severity: "info",
      message: `${crowdingPairs} tight pairs (<${CROWDING_GAP_THRESHOLD_PX}px gap)`,
      nodeIds: Array.from(crowdingNodeIds),
    });
  }

  // 3. Offscreen diagnostic when viewport is present.
  if (effectiveViewport) {
    const offscreenIds = visibleActiveNodes
      .filter((n) => !viewportVisibleSet.has(n.id))
      .map((n) => n.id);
    if (offscreenIds.length > 0) {
      diagnostics.push({
        kind: "offscreen",
        severity: "info",
        message: `${offscreenIds.length}/${visibleActiveNodes.length} visible nodes outside viewport`,
        nodeIds: offscreenIds.slice(0, 12),
      });
    }
  }

  // 4. Isolated single-node groups diagnostic.
  const isolatedGroups = scopedGroups.filter((g) => g.nodeCount === 1);
  if (isolatedGroups.length >= 3) {
    diagnostics.push({
      kind: "isolated",
      severity: "info",
      message: `${isolatedGroups.length} standalone cards can be arranged or grouped`,
      nodeIds: isolatedGroups.map((g) => g.rootNodeId),
    });
  }

  // Always check all workspace visible rects so scoped queries never advertise occupied canvas regions as open.
  const openRegions = computeOpenRegions(allVisibleRects, effectiveViewport);

  // Build compact per-node detail lines for targeted scopes (nodes / subtree).
  let scopedNodeLines: ScopedNodeDetailLine[] | undefined;
  if (scope === "nodes" || scope === "subtree") {
    scopedNodeLines = scopedVisibleRects
      .filter((r): r is LayoutRect & { readonly id: string } => r.id !== undefined)
      .map((r) => {
        const node = activeById.get(r.id);
        const subtreeIds = collectSubtreeIds(r.id, childrenByParent);
        const hiddenCount = subtreeIds.filter(
          (id) => id !== r.id && effectiveHiddenIds.has(id),
        ).length;
        const sideRaw = branchSideById.get(r.id);
        const isCenterRoot =
          node?.isRoot === true || implicitRootIds.has(r.id) || groupRootNodeIds.has(r.id);
        const sideLabel = isCenterRoot ? "C" : sideRaw === "left" ? "L" : "R";
        return {
          alias: aliasOf(r.id),
          kind: kindById.get(r.id) ?? "note",
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          side: sideLabel,
          pinned: pinnedSet.has(r.id),
          hiddenCount,
        };
      });
  }

  const selectedAlias =
    input.selectedNodeId && activeById.has(input.selectedNodeId)
      ? aliasOf(input.selectedNodeId)
      : null;

  const baseSnapshot = {
    ...(input.workspaceTitle !== undefined ? { workspaceTitle: input.workspaceTitle } : {}),
    viewport: effectiveViewport,
    visibleNodeIds: viewportVisibleIds,
    totalNodeCount: activeNodes.length,
    groups: scopedGroups,
    diagnostics,
    openRegions,
  };

  const summaryText = buildSpatialOverviewText(baseSnapshot, {
    ...(input.realIdToAlias !== undefined ? { realIdToAlias: input.realIdToAlias } : {}),
    kindById,
    selectedAlias,
    ...(scopedNodeLines !== undefined ? { scopedNodeLines } : {}),
  });

  return {
    ...baseSnapshot,
    summaryText,
  };
}

/**
 * Formats a `SpatialLayoutSnapshot` into a compact `<spatial_layout>` XML overview suitable for
 * the `inspect_spatial_layout` tool response. Returns `""` for empty workspaces without a viewport.
 */
export function formatSpatialLayoutOverview(snapshot: SpatialLayoutSnapshot): string {
  if (snapshot.totalNodeCount === 0 && snapshot.groups.length === 0 && snapshot.viewport === null) {
    return "";
  }
  if (snapshot.summaryText.length > 0) {
    return snapshot.summaryText;
  }
  return buildSpatialOverviewText(snapshot);
}

/**
 * Formats a lightweight Layer-1 `<spatial_summary>` strictly within a tight token budget
 * (typically 200–560 chars) for optional prompt injection.
 */
export function formatSpatialSummaryForPrompt(
  snapshot: SpatialLayoutSnapshot,
  options?: { readonly maxChars?: number },
): string {
  if (snapshot.totalNodeCount === 0 && snapshot.groups.length === 0 && snapshot.viewport === null) {
    return "";
  }

  const maxChars = Math.max(
    120,
    Math.floor(finiteOr(options?.maxChars, DEFAULT_PROMPT_SUMMARY_MAX_CHARS)),
  );
  const openTag = "<spatial_summary>";
  const closeTag = "</spatial_summary>";
  const lines: string[] = [openTag];

  if (snapshot.viewport) {
    const vp = snapshot.viewport;
    const cx = Math.round(finiteOr(vp.x, 0) + Math.max(1, finiteOr(vp.width, 1)) / 2);
    const cy = Math.round(finiteOr(vp.y, 0) + Math.max(1, finiteOr(vp.height, 1)) / 2);
    lines.push(
      `viewport: ${Math.round(Math.max(1, finiteOr(vp.width, 1)))}x${Math.round(Math.max(1, finiteOr(vp.height, 1)))} center=(${cx},${cy}) vis=${snapshot.visibleNodeIds.length}/${snapshot.totalNodeCount}`,
    );
  }

  for (let i = 0; i < Math.min(snapshot.groups.length, 4); i += 1) {
    const g = snapshot.groups[i];
    if (!g) continue;
    const gLabel = getCanonicalGroupLabel(g, i);
    const posPart = g.relativePosition ? ` ${sanitizeSpatialText(g.relativePosition, 24)}` : "";
    const sidePart =
      g.branches.length > 0 ? ` L:${g.leftNodeCount}n/R:${g.rightNodeCount}n` : " standalone";
    const flags: string[] = [];
    if (g.pinnedNodeIds.length > 0) flags.push(`pin:${g.pinnedNodeIds.length}`);
    if (g.collapsedNodeIds.length > 0) flags.push(`col:${g.collapsedNodeIds.length}`);
    const flagPart = flags.length > 0 ? ` [${flags.join(",")}]` : "";
    lines.push(
      `${gLabel}(${sanitizeSpatialText(g.rootAlias, 20)}, ${g.visibleNodeCount}n${sidePart}${posPart})${flagPart}`,
    );
  }
  if (snapshot.groups.length > 4) {
    lines.push(`+${snapshot.groups.length - 4} more groups`);
  }

  const warnings = snapshot.diagnostics.filter((d) => d.severity === "warning");
  if (warnings.length > 0) {
    lines.push(
      `issues: ${warnings
        .slice(0, 2)
        .map((w) => `${w.kind}:${sanitizeSpatialText(w.message, 48)}`)
        .join("; ")}`,
    );
  } else {
    lines.push("issues: none");
  }

  if (snapshot.openRegions.length > 0) {
    lines.push(`free: ${sanitizeSpatialText(snapshot.openRegions[0] ?? "", 44)}`);
  }

  lines.push(closeTag);
  const full = lines.join("\n");
  if (full.length <= maxChars) {
    return full;
  }
  const innerBudget = Math.max(24, maxChars - closeTag.length - 4);
  return `${clampUtf16Safe(full, innerBudget).trimEnd()}\n…\n${closeTag}`;
}
