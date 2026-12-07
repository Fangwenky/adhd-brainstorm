import type {
  AiBranchNode,
  CanvasEdge,
  CanvasNode,
  TimelineTaskItem,
  Workspace,
  WorkspaceLink,
} from "@adhd-brainstorm/shared";

function compareNodesDeterministic(a: CanvasNode, b: CanvasNode): number {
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

function formatRatioPercent(ratio: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return `${Math.round(clamped * 100)}%`;
}

function formatTimelineChecklistItem(item: TimelineTaskItem): string {
  const range = `${formatRatioPercent(item.startRatio)}–${formatRatioPercent(item.endRatio)}`;
  if (item.status === "done") {
    return `- [x] ${item.title} (${range})`;
  }
  if (item.status === "doing") {
    return `- [-] ${item.title} (进行中 · ${range})`;
  }
  return `- [ ] ${item.title} (${range})`;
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

  // Deduplicate parallel branch edges between the same (source, target) pair
  const seenPairs = new Set<string>();
  for (const edge of edges) {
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
  if (node.kind === "ai_branch") {
    return node.prompt.trim() || node.title.trim() || node.id;
  }
  return node.title.trim() || node.id;
}

function renderAiBranchSection(
  node: AiBranchNode,
  headingPrefix: string,
  nodeById: ReadonlyMap<string, CanvasNode>,
  branchParentsByTarget: ReadonlyMap<string, string[]>,
  crossLinksForNode: readonly CanvasEdge[],
): string {
  const lines: string[] = [];
  const heading = getNodeDisplayLabel(node);
  lines.push(`${headingPrefix} ${heading}`);

  const metaParts: string[] = [];
  if (node.aiMeta.model.trim().length > 0) {
    metaParts.push(`模型：\`${node.aiMeta.model}\``);
  }
  if (node.aiMeta.status !== "completed") {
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
    lines.push("");
    lines.push(`> 摘自「${sourceLabel}」：${node.sourceSelection.quote}`);
  }

  if (node.content.trim().length > 0) {
    lines.push("");
    lines.push(node.content.trim());
  }

  if (crossLinksForNode.length > 0) {
    lines.push("");
    for (const link of crossLinksForNode) {
      const otherId = link.sourceNodeId === node.id ? link.targetNodeId : link.sourceNodeId;
      const otherNode = nodeById.get(otherId);
      const otherLabel = otherNode ? getNodeDisplayLabel(otherNode) : otherId;
      const suffix = link.label.trim().length > 0 ? `（${link.label.trim()}）` : "";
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

  const activeEdges = edges.filter(
    (edge) =>
      edge.deletedAt === null && nodeById.has(edge.sourceNodeId) && nodeById.has(edge.targetNodeId),
  );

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

  const sections: string[] = [];
  const headerLines = [`${hRoot} ${workspace.title}`];
  if (workspace.summary.trim().length > 0) {
    headerLines.push("", workspace.summary.trim());
  }
  sections.push(headerLines.join("\n"));

  for (const node of orderedNodes) {
    const nodeCrossLinks = crossLinksByNode.get(node.id) ?? [];

    if (node.kind === "ai_branch") {
      sections.push(
        renderAiBranchSection(node, hSection, nodeById, branchParentsByTarget, nodeCrossLinks),
      );
      continue;
    }

    if (node.kind === "note") {
      const noteLines = [`${hSection} 笔记：${node.title.trim() || "自由笔记"}`];
      if (node.content.trim().length > 0) {
        noteLines.push("", node.content.trim());
      }
      if (nodeCrossLinks.length > 0) {
        noteLines.push("");
        for (const link of nodeCrossLinks) {
          const target = nodeById.get(link.targetNodeId);
          const targetLabel = target ? getNodeDisplayLabel(target) : link.targetNodeId;
          const suffix = link.label.trim().length > 0 ? `（${link.label.trim()}）` : "";
          noteLines.push(`- 跨分支关联：[[${targetLabel}]]${suffix}`);
        }
      }
      sections.push(noteLines.join("\n"));
      continue;
    }

    // timeline_task
    const tlLines = [`${hSection} 时间线：${node.title.trim() || node.timeline.lane}`];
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
        const suffix = link.label.trim().length > 0 ? `（${link.label.trim()}）` : "";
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
      const labelPart = link.label.trim().length > 0 ? `：${link.label.trim()}` : "";
      linkLines.push(`- [[${srcLabel}]] ↔ [[${tgtLabel}]]${labelPart}`);
    }
    sections.push(linkLines.join("\n"));
  }

  return `${sections.join("\n\n")}\n`;
}

/**
 * Exports a single child workspace to clean, Obsidian-compatible Markdown in deterministic DAG order.
 */
export function exportWorkspaceToMarkdown(
  workspace: Workspace,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): string {
  return renderWorkspaceMarkdownBody(workspace, nodes, edges, 1);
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
    overviewLines.push(`- [[${ws.title}]]（${tag} · ${activeNodeCount} 节点）`);
  }
  sections.push(overviewLines.join("\n"));

  const activeLinks = workspaceLinks.filter(
    (link) =>
      link.deletedAt === null &&
      wsById.has(link.sourceWorkspaceId) &&
      wsById.has(link.targetWorkspaceId),
  );
  if (activeLinks.length > 0) {
    const linkLines = ["## 跨主题关联", ""];
    for (const link of activeLinks) {
      const src = wsById.get(link.sourceWorkspaceId);
      const tgt = wsById.get(link.targetWorkspaceId);
      if (!src || !tgt) continue;
      const relation = link.weak ? "弱关联" : "主关联";
      const labelPart = link.label.trim().length > 0 ? ` · ${link.label.trim()}` : "";
      linkLines.push(`- [[${src.title}]] ↔ [[${tgt.title}]]（${relation}${labelPart}）`);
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
  const cleaned = rawName
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${cleaned.length > 0 ? cleaned : "adhd-brainstorm"}.md`;
}

/**
 * Triggers a pure-frontend browser `.md` download and revokes the temporary object URL cleanly.
 */
export function downloadMarkdownFile(filename: string, markdown: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return;
  }
  const safeName = filename.endsWith(".md") ? filename : sanitizeMarkdownFilename(filename);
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
    URL.revokeObjectURL(objectUrl);
  }
}
