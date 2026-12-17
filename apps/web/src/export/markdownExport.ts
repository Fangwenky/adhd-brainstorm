import {
  type AiBranchNode,
  type CanvasEdge,
  type CanvasNode,
  clampUtf16Safe,
  composeMarkdownDoc,
  ensureMarkdownH1Prefix,
  hasAiAnswer,
  isNoteLikeKind,
  type NoteNode,
  parseMarkdownDoc,
  serializeTableToMarkdown,
  type TimelineTaskItem,
  type Workspace,
  type WorkspaceLink,
} from "@adhd-brainstorm/shared";

const MAX_MARKDOWN_FILENAME_BASE_LENGTH = 120;

function compareNodesDeterministic(a: CanvasNode, b: CanvasNode): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareEdgesDeterministic(a: CanvasEdge, b: CanvasEdge): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareWorkspacesDeterministic(a: Workspace, b: Workspace): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareWorkspaceLinksDeterministic(a: WorkspaceLink, b: WorkspaceLink): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function flattenSingleLine(raw: string): string {
  return raw
    .replace(/\r\n?|\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatRatioPercent(ratio: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return `${Math.round(clamped * 100)}%`;
}

function formatTimelineChecklistItem(item: TimelineTaskItem): string {
  const range = `${formatRatioPercent(item.startRatio)}–${formatRatioPercent(item.endRatio)}`;
  const title = flattenSingleLine(item.title) || "未命名任务";
  if (item.status === "done") {
    return `- [x] ${title} (${range})`;
  }
  if (item.status === "doing") {
    return `- [-] ${title} (进行中 · ${range})`;
  }
  return `- [ ] ${title} (${range})`;
}

/**
 * Computes a deterministic topological order of active workspace nodes over active `branch` edges.
 *
 * - Multi-parent merges emit each node exactly once after all of its branch parents.
 * - Disconnected roots are ordered deterministically by `(createdAt ASC, id ASC)`.
 * - Gracefully handles dirty cycles (if any exist in legacy/corrupted data) without infinite loops
 *   or dropped nodes by appending remaining unvisited nodes in deterministic order.
 */
export function sortWorkspaceNodesTopologically(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): CanvasNode[] {
  const activeNodes = nodes
    .filter((node) => node.deletedAt === null)
    .sort(compareNodesDeterministic);
  const nodeById = new Map<string, CanvasNode>();
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const node of activeNodes) {
    nodeById.set(node.id, node);
    inDegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }

  // Sort edges deterministically and deduplicate parallel branch edges between the same (source, target) pair
  const sortedEdges = [...edges].sort(compareEdgesDeterministic);
  const seenPairs = new Set<string>();
  for (const edge of sortedEdges) {
    if (edge.deletedAt !== null || edge.kind !== "branch") {
      continue;
    }
    if (!nodeById.has(edge.sourceNodeId) || !nodeById.has(edge.targetNodeId)) {
      continue;
    }
    if (edge.sourceNodeId === edge.targetNodeId) {
      continue;
    }
    const pairKey = `${edge.sourceNodeId}->${edge.targetNodeId}`;
    if (seenPairs.has(pairKey)) {
      continue;
    }
    seenPairs.add(pairKey);
    outgoing.get(edge.sourceNodeId)?.push(edge.targetNodeId);
    inDegree.set(edge.targetNodeId, (inDegree.get(edge.targetNodeId) ?? 0) + 1);
  }

  const ready: CanvasNode[] = [];
  for (const node of activeNodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      ready.push(node);
    }
  }
  ready.sort(compareNodesDeterministic);

  const ordered: CanvasNode[] = [];
  const emitted = new Set<string>();

  while (ready.length > 0) {
    const current = ready.shift();
    if (!current || emitted.has(current.id)) {
      continue;
    }
    emitted.add(current.id);
    ordered.push(current);

    const children = outgoing.get(current.id) ?? [];
    for (const childId of children) {
      const nextDeg = (inDegree.get(childId) ?? 1) - 1;
      inDegree.set(childId, nextDeg);
      if (nextDeg === 0) {
        const childNode = nodeById.get(childId);
        if (childNode && !emitted.has(childNode.id)) {
          ready.push(childNode);
          ready.sort(compareNodesDeterministic);
        }
      }
    }
  }

  // Graceful fallback if dirty cycles prevented some nodes from reaching in-degree 0
  if (ordered.length < activeNodes.length) {
    for (const node of activeNodes) {
      if (!emitted.has(node.id)) {
        emitted.add(node.id);
        ordered.push(node);
      }
    }
  }

  return ordered;
}

function getNodeDisplayLabel(node: CanvasNode): string {
  const cleanTitle = flattenSingleLine(node.title);
  if (cleanTitle.length > 0) {
    return cleanTitle;
  }
  if (isNoteLikeKind(node.kind)) {
    const parsedPromptTitle = flattenSingleLine(parseMarkdownDoc(node.prompt ?? "").title);
    if (parsedPromptTitle.length > 0) {
      return parsedPromptTitle;
    }
    const cleanPrompt = flattenSingleLine(node.prompt ?? "");
    if (cleanPrompt.length > 0) {
      return cleanPrompt;
    }
  }
  return node.id;
}

function renderUnifiedNoteSection(
  node: NoteNode | AiBranchNode,
  headingPrefix: string,
  nodeById: ReadonlyMap<string, CanvasNode>,
  branchParentsByTarget: ReadonlyMap<string, string[]>,
  crossLinksForNode: readonly CanvasEdge[],
): string {
  const lines: string[] = [];
  const nodeHasAi = hasAiAnswer(node);
  const heading = getNodeDisplayLabel(node);
  lines.push(`${headingPrefix} ${heading}`);

  const metaParts: string[] = [];
  if (node.isRoot) {
    metaParts.push("根节点");
  }
  if (nodeHasAi && node.aiMeta && node.aiMeta.model.trim().length > 0) {
    metaParts.push(`模型：\`${flattenSingleLine(node.aiMeta.model)}\``);
  }
  if (nodeHasAi && node.aiMeta && node.aiMeta.status !== "completed") {
    metaParts.push(`状态：${node.aiMeta.status}`);
  }
  const parents = branchParentsByTarget.get(node.id) ?? [];
  if (parents.length >= 2) {
    const parentLabels = parents
      .map((pid) => {
        const parentNode = nodeById.get(pid);
        return parentNode ? `「${getNodeDisplayLabel(parentNode)}」` : pid;
      })
      .join(" + ");
    metaParts.push(`多父汇聚：${parentLabels}`);
  } else if (parents.length === 1 && !node.sourceSelection) {
    const onlyParent = nodeById.get(parents[0] ?? "");
    if (onlyParent) {
      metaParts.push(`承接自：「${getNodeDisplayLabel(onlyParent)}」`);
    }
  }
  if (metaParts.length > 0) {
    lines.push(`_${metaParts.join(" · ")}_`);
  }

  if (node.sourceSelection) {
    const sourceNode = nodeById.get(node.sourceSelection.sourceNodeId);
    const sourceLabel = sourceNode
      ? getNodeDisplayLabel(sourceNode)
      : node.sourceSelection.sourceNodeId;
    const quoteLines = node.sourceSelection.quote.replace(/\r\n?/g, "\n").split("\n");
    lines.push("");
    lines.push(`> 摘自「${sourceLabel}」：${quoteLines[0] ?? ""}`);
    for (let i = 1; i < quoteLines.length; i += 1) {
      lines.push(`> ${quoteLines[i] ?? ""}`);
    }
  }

  // 1. User content (Designer §6 order: Content -> > 要点 -> ### AI 回答)
  if (nodeHasAi) {
    const rawPrompt = (node.prompt ?? "").trim();
    if (rawPrompt.length > 0) {
      const parsedPrompt = parseMarkdownDoc(rawPrompt);
      const promptContent =
        flattenSingleLine(parsedPrompt.title) === heading ? parsedPrompt.body.trim() : rawPrompt;
      if (promptContent.length > 0) {
        lines.push("");
        lines.push(promptContent);
      }
    }
  } else if (node.content.trim().length > 0) {
    lines.push("");
    lines.push(node.content.trim());
  }

  // 2. Key points (`> 要点` blockquote list, when present)
  const keyPoints = (node.aiMeta?.keyPoints ?? [])
    .map((point) => flattenSingleLine(point))
    .filter((point) => point.length > 0);
  if (keyPoints.length > 0) {
    lines.push("");
    lines.push("> 要点");
    for (const point of keyPoints) {
      lines.push(`> - ${point}`);
    }
  }

  // 3. AI answer (`### AI 回答` + body, when hasAiAnswer)
  if (nodeHasAi && node.content.trim().length > 0) {
    lines.push("");
    lines.push("### AI 回答");
    lines.push("");
    lines.push(node.content.trim());
  }

  if (crossLinksForNode.length > 0) {
    lines.push("");
    for (const link of crossLinksForNode) {
      const otherId = link.sourceNodeId === node.id ? link.targetNodeId : link.sourceNodeId;
      const otherNode = nodeById.get(otherId);
      const otherLabel = otherNode ? getNodeDisplayLabel(otherNode) : otherId;
      const cleanLabel = flattenSingleLine(link.label);
      const suffix = cleanLabel.length > 0 ? `（${cleanLabel}）` : "";
      lines.push(`- 跨分支关联：[[${otherLabel}]]${suffix}`);
    }
  }

  return lines.join("\n");
}

function renderWorkspaceMarkdownBody(
  workspace: Workspace,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  rootHeadingLevel: 1 | 2,
): string {
  const hRoot = "#".repeat(rootHeadingLevel);
  const hSection = "#".repeat(rootHeadingLevel + 1);

  const orderedNodes = sortWorkspaceNodesTopologically(nodes, edges);
  const nodeById = new Map<string, CanvasNode>();
  for (const node of orderedNodes) {
    nodeById.set(node.id, node);
  }

  const activeEdges = edges
    .filter(
      (edge) =>
        edge.deletedAt === null &&
        nodeById.has(edge.sourceNodeId) &&
        nodeById.has(edge.targetNodeId),
    )
    .sort(compareEdgesDeterministic);

  const branchParentsByTarget = new Map<string, string[]>();
  const crossLinksByNode = new Map<string, CanvasEdge[]>();
  const allCrossLinks: CanvasEdge[] = [];

  for (const edge of activeEdges) {
    if (edge.kind === "branch") {
      const list = branchParentsByTarget.get(edge.targetNodeId) ?? [];
      if (!list.includes(edge.sourceNodeId)) {
        list.push(edge.sourceNodeId);
        branchParentsByTarget.set(edge.targetNodeId, list);
      }
    } else if (edge.kind === "cross_link") {
      allCrossLinks.push(edge);
      const srcList = crossLinksByNode.get(edge.sourceNodeId) ?? [];
      srcList.push(edge);
      crossLinksByNode.set(edge.sourceNodeId, srcList);
    }
  }

  for (const parentIds of branchParentsByTarget.values()) {
    parentIds.sort((a, b) => {
      const nodeA = nodeById.get(a);
      const nodeB = nodeById.get(b);
      if (nodeA && nodeB) {
        return compareNodesDeterministic(nodeA, nodeB);
      }
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }

  const sections: string[] = [];
  const wsTitle = flattenSingleLine(workspace.title) || "未命名画布";
  const headerLines = [`${hRoot} ${wsTitle}`];
  if (workspace.summary.trim().length > 0) {
    headerLines.push("", workspace.summary.trim());
  }
  sections.push(headerLines.join("\n"));

  for (const node of orderedNodes) {
    const nodeCrossLinks = crossLinksByNode.get(node.id) ?? [];

    if (node.kind === "note" || node.kind === "ai_branch") {
      sections.push(
        renderUnifiedNoteSection(node, hSection, nodeById, branchParentsByTarget, nodeCrossLinks),
      );
      continue;
    }

    if (node.kind === "table") {
      const tableTitle = flattenSingleLine(node.title) || "表格";
      const tableLines = [`${hSection} 表格：${tableTitle}`];
      if (node.isRoot) {
        tableLines.push("_根节点_");
      }
      const caption = (node.table.caption ?? "").trim();
      if (caption.length > 0) {
        tableLines.push("", caption);
      }
      const renderedTable = serializeTableToMarkdown(node.table).trim();
      if (renderedTable.length > 0) {
        tableLines.push("", renderedTable);
      }
      if (nodeCrossLinks.length > 0) {
        tableLines.push("");
        for (const link of nodeCrossLinks) {
          const target = nodeById.get(link.targetNodeId);
          const targetLabel = target ? getNodeDisplayLabel(target) : link.targetNodeId;
          const cleanLabel = flattenSingleLine(link.label);
          const suffix = cleanLabel.length > 0 ? `（${cleanLabel}）` : "";
          tableLines.push(`- 跨分支关联：[[${targetLabel}]]${suffix}`);
        }
      }
      sections.push(tableLines.join("\n"));
      continue;
    }

    // timeline_task
    const tlTitle =
      flattenSingleLine(node.title) || flattenSingleLine(node.timeline.lane) || "时间线";
    const tlLines = [`${hSection} 时间线：${tlTitle}`];
    if (node.isRoot) {
      tlLines.push("_根节点_");
    }
    const tlDesc = (node.timeline.description ?? "").trim();
    if (tlDesc.length > 0) {
      tlLines.push("", tlDesc);
    }
    if (node.timeline.items.length > 0) {
      tlLines.push("");
      for (const item of node.timeline.items) {
        tlLines.push(formatTimelineChecklistItem(item));
      }
    }
    if (nodeCrossLinks.length > 0) {
      tlLines.push("");
      for (const link of nodeCrossLinks) {
        const target = nodeById.get(link.targetNodeId);
        const targetLabel = target ? getNodeDisplayLabel(target) : link.targetNodeId;
        const cleanLabel = flattenSingleLine(link.label);
        const suffix = cleanLabel.length > 0 ? `（${cleanLabel}）` : "";
        tlLines.push(`- 跨分支关联：[[${targetLabel}]]${suffix}`);
      }
    }
    sections.push(tlLines.join("\n"));
  }

  if (allCrossLinks.length > 0) {
    const linkLines = [`${hSection} 跨分支关联索引`, ""];
    for (const link of allCrossLinks) {
      const src = nodeById.get(link.sourceNodeId);
      const tgt = nodeById.get(link.targetNodeId);
      const srcLabel = src ? getNodeDisplayLabel(src) : link.sourceNodeId;
      const tgtLabel = tgt ? getNodeDisplayLabel(tgt) : link.targetNodeId;
      const cleanLabel = flattenSingleLine(link.label);
      const labelPart = cleanLabel.length > 0 ? `：${cleanLabel}` : "";
      linkLines.push(`- [[${srcLabel}]] ↔ [[${tgtLabel}]]${labelPart}`);
    }
    sections.push(linkLines.join("\n"));
  }

  return `${sections.join("\n\n")}\n`;
}

/**
 * Formats a standalone single-zone Markdown document (e.g. a NoteCard or Atlas card copy/export)
 * so its first line always carries `# ` when it does not already start with `#`.
 */
export function exportDocumentToMarkdown(title: string, body: string): string {
  const composed = composeMarkdownDoc(title, body);
  return ensureMarkdownH1Prefix(composed);
}

/**
 * Exports a single child workspace to clean, Obsidian-compatible Markdown in deterministic DAG order.
 */
export function exportWorkspaceToMarkdown(
  workspace: Workspace,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): string {
  return ensureMarkdownH1Prefix(renderWorkspaceMarkdownBody(workspace, nodes, edges, 1));
}

/**
 * Exports the entire macro knowledge atlas (topic index, cross-topic links, and all active
 * workspaces' DAG contents) as a single clean Obsidian-compatible Markdown document.
 */
export function exportAtlasToMarkdown(
  workspaces: readonly Workspace[],
  workspaceLinks: readonly WorkspaceLink[],
  nodesByWorkspace: Readonly<Record<string, readonly CanvasNode[]>>,
  edgesByWorkspace: Readonly<Record<string, readonly CanvasEdge[]>>,
): string {
  const activeWorkspaces = workspaces
    .filter((ws) => ws.deletedAt === null)
    .sort(compareWorkspacesDeterministic);
  const wsById = new Map<string, Workspace>();
  for (const ws of activeWorkspaces) {
    wsById.set(ws.id, ws);
  }

  const sections: string[] = [];
  const overviewLines = ["# ADHD-Brainstorm 知识总图谱", "", "## 主题目录", ""];
  for (const ws of activeWorkspaces) {
    const activeNodeCount = (nodesByWorkspace[ws.id] ?? []).filter(
      (n) => n.deletedAt === null,
    ).length;
    const tag = ws.hub ? "枢纽" : "子主题";
    const safeTitle = flattenSingleLine(ws.title) || "未命名画布";
    overviewLines.push(`- [[${safeTitle}]]（${tag} · ${activeNodeCount} 节点）`);
  }
  sections.push(overviewLines.join("\n"));

  const activeLinks = workspaceLinks
    .filter(
      (link) =>
        link.deletedAt === null &&
        wsById.has(link.sourceWorkspaceId) &&
        wsById.has(link.targetWorkspaceId),
    )
    .sort(compareWorkspaceLinksDeterministic);
  if (activeLinks.length > 0) {
    const linkLines = ["## 跨主题关联", ""];
    for (const link of activeLinks) {
      const src = wsById.get(link.sourceWorkspaceId);
      const tgt = wsById.get(link.targetWorkspaceId);
      if (!src || !tgt) continue;
      const srcTitle = flattenSingleLine(src.title) || "未命名画布";
      const tgtTitle = flattenSingleLine(tgt.title) || "未命名画布";
      const relation = link.weak ? "弱关联" : "主关联";
      const cleanLabel = flattenSingleLine(link.label);
      const labelPart = cleanLabel.length > 0 ? ` · ${cleanLabel}` : "";
      linkLines.push(`- [[${srcTitle}]] ↔ [[${tgtTitle}]]（${relation}${labelPart}）`);
    }
    sections.push(linkLines.join("\n"));
  }

  for (const ws of activeWorkspaces) {
    const wsNodes = nodesByWorkspace[ws.id] ?? [];
    const wsEdges = edgesByWorkspace[ws.id] ?? [];
    const body = renderWorkspaceMarkdownBody(ws, wsNodes, wsEdges, 2).trimEnd();
    sections.push(`---\n\n${body}`);
  }

  return `${sections.join("\n\n")}\n`;
}

export function sanitizeMarkdownFilename(rawName: string): string {
  // Strip control characters and repeatedly strip trailing dots and `.md` extensions
  // (case-insensitive) before sanitizing traversal/separator sequences so `../../evil.md`,
  // `notes.md.md`, and `foo.md..` all produce clean single-extension `.md` filenames.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Explicitly removing ASCII control characters for safe filenames.
  let base = rawName.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  while (/(\.md|\.+)$/i.test(base)) {
    base = base.replace(/\.+$/, "").replace(/\.md$/i, "").trim();
  }

  let cleaned = base
    .replace(/\.{2,}/g, "-")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");

  if (cleaned.length > MAX_MARKDOWN_FILENAME_BASE_LENGTH) {
    cleaned = clampUtf16Safe(cleaned, MAX_MARKDOWN_FILENAME_BASE_LENGTH).replace(/[.-]+$/g, "");
  }

  return `${cleaned.length > 0 ? cleaned : "adhd-brainstorm"}.md`;
}

export function sanitizeJsonFilename(rawName: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Explicitly removing ASCII control characters for safe filenames.
  let base = rawName.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  while (/(\.json|\.+)$/i.test(base)) {
    base = base
      .replace(/\.+$/, "")
      .replace(/\.json$/i, "")
      .trim();
  }

  let cleaned = base
    .replace(/\.{2,}/g, "-")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");

  if (cleaned.length > MAX_MARKDOWN_FILENAME_BASE_LENGTH) {
    cleaned = clampUtf16Safe(cleaned, MAX_MARKDOWN_FILENAME_BASE_LENGTH).replace(/[.-]+$/g, "");
  }

  return `${cleaned.length > 0 ? cleaned : "adhd-brainstorm"}.json`;
}

export function exportWorkspaceToJson(
  workspace: Workspace,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): string {
  const activeNodes = sortWorkspaceNodesTopologically(nodes, edges);
  const activeNodeIds = new Set(activeNodes.map((n) => n.id));
  const activeEdges = edges
    .filter(
      (e) =>
        e.deletedAt === null &&
        activeNodeIds.has(e.sourceNodeId) &&
        activeNodeIds.has(e.targetNodeId),
    )
    .sort(compareEdgesDeterministic);

  return `${JSON.stringify(
    {
      schemaVersion: 2,
      kind: "workspace",
      workspace,
      nodes: activeNodes,
      edges: activeEdges,
    },
    null,
    2,
  )}\n`;
}

export function exportAtlasToJson(
  workspaces: readonly Workspace[],
  workspaceLinks: readonly WorkspaceLink[],
  nodesByWorkspace: Readonly<Record<string, readonly CanvasNode[]>>,
  edgesByWorkspace: Readonly<Record<string, readonly CanvasEdge[]>>,
): string {
  const activeWorkspaces = workspaces
    .filter((ws) => ws.deletedAt === null)
    .sort(compareWorkspacesDeterministic);
  const activeWsIds = new Set(activeWorkspaces.map((ws) => ws.id));
  const activeLinks = workspaceLinks
    .filter(
      (link) =>
        link.deletedAt === null &&
        activeWsIds.has(link.sourceWorkspaceId) &&
        activeWsIds.has(link.targetWorkspaceId),
    )
    .sort(compareWorkspaceLinksDeterministic);

  const workspacesPayload = activeWorkspaces.map((ws) => {
    const rawNodes = nodesByWorkspace[ws.id] ?? [];
    const rawEdges = edgesByWorkspace[ws.id] ?? [];
    const activeNodes = sortWorkspaceNodesTopologically(rawNodes, rawEdges);
    const activeNodeIds = new Set(activeNodes.map((n) => n.id));
    const activeEdges = rawEdges
      .filter(
        (e) =>
          e.deletedAt === null &&
          activeNodeIds.has(e.sourceNodeId) &&
          activeNodeIds.has(e.targetNodeId),
      )
      .sort(compareEdgesDeterministic);
    return {
      workspace: ws,
      nodes: activeNodes,
      edges: activeEdges,
    };
  });

  return `${JSON.stringify(
    {
      schemaVersion: 2,
      kind: "atlas",
      workspaceLinks: activeLinks,
      workspaces: workspacesPayload,
    },
    null,
    2,
  )}\n`;
}

/**
 * Triggers a pure-frontend browser `.md` download and defers object URL revocation
 * for Safari/Firefox download reliability.
 */
export function downloadMarkdownFile(filename: string, markdown: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return;
  }
  const safeName = sanitizeMarkdownFilename(filename);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = safeName;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

export function downloadJsonFile(filename: string, jsonText: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return;
  }
  const safeName = sanitizeJsonFilename(filename);
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = safeName;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}
