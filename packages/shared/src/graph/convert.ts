import {
  type AiBranchNode,
  type AiNodeMeta,
  type CanvasNode,
  type CanvasNodeKind,
  clampCardWidth,
  createTimelineTaskItem,
  DEFAULT_CARD_WIDTHS,
  deriveSummary,
  isSourceSelection,
  isTableData,
  type NoteNode,
  type SourceSelection,
  summarizeTableData,
  summarizeTimelineTasks,
  TABLE_BOUNDS,
  type TableColumn,
  type TableColumnAlign,
  type TableData,
  type TableNode,
  type TableRow,
  type TimelinePriority,
  type TimelineTask,
  type TimelineTaskItem,
  type TimelineTaskNode,
  type TimelineTaskStatus,
} from "../schema/domain.js";

import { clampUtf16Safe, ensureValidTableData, fitTableDataToByteCap } from "./tableClamp.js";

export interface ParseMarkdownTableOptions {
  readonly maxColumns?: number;
  readonly maxRows?: number;
  readonly caption?: string;
}

export interface ConvertNodeKindOptions {
  readonly now?: number;
  readonly defaultProviderId?: string;
  readonly defaultModel?: string;
  readonly defaultTimestampLabel?: string;
}

function getOwnCell(cells: Record<string, string>, colId: string): string {
  return Object.hasOwn(cells, colId) ? (cells[colId] ?? "") : "";
}

/**
 * Splits a single GFM pipe-table row into trimmed cell strings while symmetrically unescaping
 * `\\` -> `\` and `\|` -> `|`, and tracking trailing unescaped pipe boundaries accurately.
 */
function splitGfmTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) {
    return null;
  }

  const cells: string[] = [];
  let current = "";
  let escaped = false;
  let hasUnescapedPipe = false;
  let endedWithUnescapedPipe = false;
  const startedWithPipe = trimmed.startsWith("|");

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === undefined) {
      break;
    }
    if (escaped) {
      if (ch === "|" || ch === "\\") {
        current += ch;
      } else {
        current += `\\${ch}`;
      }
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "|") {
      hasUnescapedPipe = true;
      if (i === trimmed.length - 1) {
        endedWithUnescapedPipe = true;
      }
      cells.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (!hasUnescapedPipe) {
    return null;
  }
  if (escaped) {
    current += "\\";
  }
  cells.push(current);

  // Strip optional leading and trailing empty segments caused by unescaped outer pipes `| a | b |`.
  if (startedWithPipe && cells.length > 0) {
    cells.shift();
  }
  if (endedWithUnescapedPipe && cells.length > 0) {
    cells.pop();
  }

  if (cells.length === 0) {
    return null;
  }

  return cells.map((cell) => cell.trim());
}

const DELIMITER_CELL_RE = /^:?-{1,}:?$/;

function parseDelimiterRow(line: string, expectedCols: number): TableColumnAlign[] | null {
  const cells = splitGfmTableRow(line);
  if (!cells || cells.length !== expectedCols) {
    return null;
  }
  const alignments: TableColumnAlign[] = [];
  for (const rawCell of cells) {
    const cell = rawCell.trim();
    if (!DELIMITER_CELL_RE.test(cell)) {
      return null;
    }
    const startsColon = cell.startsWith(":");
    const endsColon = cell.endsWith(":");
    if (startsColon && endsColon) {
      alignments.push("center");
    } else if (endsColon) {
      alignments.push("right");
    } else {
      alignments.push("left");
    }
  }
  return alignments;
}

/**
 * Parses the first valid GFM Markdown pipe table in `markdown` into a bounded, validated `TableData`.
 * Respects escaped pipes (`\|`) and strictly enforces `TABLE_BOUNDS` (max 20 columns × 200 rows).
 */
export function parseMarkdownTable(
  markdown: string,
  options: ParseMarkdownTableOptions = {},
): TableData | null {
  const maxColumns = Math.min(
    TABLE_BOUNDS.maxColumns,
    Math.max(1, Math.floor(options.maxColumns ?? TABLE_BOUNDS.maxColumns)),
  );
  const maxRows = Math.min(
    TABLE_BOUNDS.maxRows,
    Math.max(0, Math.floor(options.maxRows ?? TABLE_BOUNDS.maxRows)),
  );

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length - 1; i += 1) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (fenceChar !== null) {
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/);
      if (
        closeMatch &&
        closeMatch[1] !== undefined &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (openMatch && openMatch[1] !== undefined) {
      const marker = openMatch[1];
      const info = openMatch[2] ?? "";
      const ch = marker[0] as "`" | "~";
      // CommonMark: backtick fence info strings cannot contain backticks (excludes single-line ```inline``` spans).
      if (!(ch === "`" && info.includes("`"))) {
        fenceChar = ch;
        fenceLen = marker.length;
        continue;
      }
    }

    const headerCells = splitGfmTableRow(rawLine);
    if (!headerCells || headerCells.length === 0) {
      continue;
    }
    const alignments = parseDelimiterRow(lines[i + 1] ?? "", headerCells.length);
    if (!alignments) {
      continue;
    }

    const colCount = Math.min(headerCells.length, maxColumns);
    const columns: TableColumn[] = [];
    for (let c = 0; c < colCount; c += 1) {
      const align = alignments[c];
      columns.push({
        id: `col-${c + 1}`,
        label: clampUtf16Safe(headerCells[c] ?? "", TABLE_BOUNDS.maxLabelChars),
        ...(align !== undefined && align !== "left" ? { align } : {}),
      });
    }

    const rows: TableRow[] = [];
    for (let r = i + 2; r < lines.length && rows.length < maxRows; r += 1) {
      const bodyLine = lines[r] ?? "";
      if (bodyLine.trim().length === 0) {
        break;
      }
      const bodyCells = splitGfmTableRow(bodyLine);
      if (!bodyCells) {
        break;
      }
      const cells: Record<string, string> = {};
      for (let c = 0; c < colCount; c += 1) {
        const col = columns[c];
        if (!col) {
          continue;
        }
        const rawCell = bodyCells[c] ?? "";
        cells[col.id] = clampUtf16Safe(
          rawCell.replace(/<br\s*\/?>/gi, "\n"),
          TABLE_BOUNDS.maxCellChars,
        );
      }
      rows.push({
        id: `row-${rows.length + 1}`,
        cells,
      });
    }

    const table: TableData = {
      columns,
      rows,
      ...(options.caption !== undefined
        ? { caption: clampUtf16Safe(options.caption, TABLE_BOUNDS.maxCaptionChars) }
        : {}),
    };
    const fitted = fitTableDataToByteCap(table);
    return fitted !== null && isTableData(fitted) ? fitted : null;
  }

  return null;
}

function escapeMarkdownTableCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r\n?|\n/g, " ")
    .trim();
}

function formatDelimiterCell(align?: TableColumnAlign): string {
  if (align === "center") {
    return ":---:";
  }
  if (align === "right") {
    return "---:";
  }
  return "---";
}

/**
 * Serializes a `TableData` object into a standard GFM pipe table with proper backslash/pipe/newline escaping.
 */
export function serializeTableToMarkdown(table: TableData): string {
  if (table.columns.length === 0) {
    return "";
  }
  const cols = table.columns.slice(0, TABLE_BOUNDS.maxColumns);
  const rows = table.rows.slice(0, TABLE_BOUNDS.maxRows);

  const headerLine = `| ${cols.map((col) => escapeMarkdownTableCell(col.label)).join(" | ")} |`;
  const sepLine = `| ${cols.map((col) => formatDelimiterCell(col.align)).join(" | ")} |`;
  const bodyLines = rows.map(
    (row) =>
      `| ${cols.map((col) => escapeMarkdownTableCell(getOwnCell(row.cells, col.id))).join(" | ")} |`,
  );

  return [headerLine, sepLine, ...bodyLines].join("\n");
}

function stripListPrefix(line: string): string {
  return line
    .trim()
    .replace(/^[-*+•]\s+\[[ xX\-~]\]\s+/, "")
    .replace(/^[-*+•]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/^#{1,6}\s+/, "")
    .trim();
}

function firstNonEmptyLine(text: string): string {
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    const cleaned = stripListPrefix(rawLine);
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  return "";
}

function buildTableFromText(content: string): TableData {
  const parsed = parseMarkdownTable(content);
  if (parsed) {
    return parsed;
  }

  const lines = content
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => stripListPrefix(line))
    .filter((line) => line.length > 0)
    .slice(0, TABLE_BOUNDS.maxRows);

  const columns: TableColumn[] = [
    { id: "col-1", label: "条目" },
    { id: "col-2", label: "内容" },
  ];

  const rows: TableRow[] =
    lines.length > 0
      ? lines.map((line, idx) => {
          const splitMatch = line.match(/^([^:：]{1,40})[:：]\s*(.+)$/);
          const itemLabel = splitMatch ? (splitMatch[1]?.trim() ?? `${idx + 1}`) : `${idx + 1}`;
          const itemContent = splitMatch ? (splitMatch[2]?.trim() ?? line) : line;
          return {
            id: `row-${idx + 1}`,
            cells: {
              "col-1": clampUtf16Safe(itemLabel, TABLE_BOUNDS.maxCellChars),
              "col-2": clampUtf16Safe(itemContent, TABLE_BOUNDS.maxCellChars),
            },
          };
        })
      : [{ id: "row-1", cells: { "col-1": "", "col-2": "" } }];

  return ensureValidTableData({ columns, rows });
}

function statusToLabel(status: TimelineTaskStatus): string {
  switch (status) {
    case "done":
      return "已完成";
    case "doing":
      return "进行中";
    case "todo":
      return "待办";
  }
}

function priorityToLabel(priority: TimelinePriority): string {
  switch (priority) {
    case "high":
      return "高";
    case "medium":
      return "中";
    case "low":
      return "低";
  }
}

function buildTableFromTimeline(timeline: TimelineTask): TableData {
  const columns: TableColumn[] = [
    { id: "col-1", label: "任务" },
    { id: "col-2", label: "状态" },
    { id: "col-3", label: "优先级" },
  ];
  const rows: TableRow[] = timeline.items.slice(0, TABLE_BOUNDS.maxRows).map((item, idx) => ({
    id: `row-${idx + 1}`,
    cells: {
      "col-1": clampUtf16Safe(item.title, TABLE_BOUNDS.maxCellChars),
      "col-2": statusToLabel(item.status),
      "col-3": priorityToLabel(item.priority),
    },
  }));
  return ensureValidTableData({ columns, rows });
}

function serializeTimelineToChecklist(timeline: TimelineTask): string {
  return timeline.items
    .map((item) => {
      const box = item.status === "done" ? "x" : item.status === "doing" ? "-" : " ";
      return `- [${box}] ${item.title}`;
    })
    .join("\n");
}

function projectTimelineToMarkdown(timeline: TimelineTask): string {
  const desc = (timeline.description ?? "").trim();
  const checklist = serializeTimelineToChecklist(timeline).trim();
  if (desc.length > 0 && checklist.length > 0) {
    return `${desc}\n\n${checklist}`;
  }
  return desc.length > 0 ? desc : checklist;
}

function buildTimelineItemsFromEntries(
  entries: ReadonlyArray<{
    title: string;
    status?: TimelineTaskStatus;
    priority?: TimelinePriority;
  }>,
): TimelineTaskItem[] {
  const cleaned = entries.filter((entry) => entry.title.trim().length > 0);
  const count = cleaned.length;
  if (count === 0) {
    return [];
  }
  const span = 1 / count;
  return cleaned.map((entry, idx) => {
    const startRatio = Math.min(0.95, idx * span);
    const endRatio = Math.min(1, Math.max(startRatio + 0.05, (idx + 1) * span));
    return createTimelineTaskItem({
      id: `task-${idx + 1}`,
      title: entry.title.trim(),
      status: entry.status ?? "todo",
      priority: entry.priority ?? "medium",
      startRatio,
      endRatio,
    });
  });
}

function parseStatusHint(raw: string): TimelineTaskStatus {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "done" || lowered === "已完成" || lowered === "完成" || lowered === "x") {
    return "done";
  }
  if (lowered === "doing" || lowered === "进行中" || lowered === "-" || lowered === "~") {
    return "doing";
  }
  return "todo";
}

function parsePriorityHint(raw: string): TimelinePriority {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "high" || lowered === "高") {
    return "high";
  }
  if (lowered === "low" || lowered === "低") {
    return "low";
  }
  return "medium";
}

function buildTimelineFromNode(node: CanvasNode, now: number): TimelineTask {
  let entries: Array<{
    title: string;
    status?: TimelineTaskStatus;
    priority?: TimelinePriority;
  }> = [];

  if (node.kind === "table" && node.table.columns.length > 0) {
    const firstColId = node.table.columns[0]?.id;
    const secondColId = node.table.columns[1]?.id;
    const thirdColId = node.table.columns[2]?.id;
    if (firstColId) {
      entries = node.table.rows
        .map((row) => ({
          title: getOwnCell(row.cells, firstColId).trim(),
          status: secondColId ? parseStatusHint(getOwnCell(row.cells, secondColId)) : "todo",
          priority: thirdColId ? parsePriorityHint(getOwnCell(row.cells, thirdColId)) : "medium",
        }))
        .filter((entry) => entry.title.length > 0);
    }
  } else if (
    node.kind === "ai_branch" &&
    node.aiMeta.keyPoints !== undefined &&
    node.aiMeta.keyPoints.length > 0
  ) {
    entries = node.aiMeta.keyPoints.map((point) => ({ title: point }));
  } else {
    const rawLines = node.content.replace(/\r\n?/g, "\n").split("\n");
    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const checklistMatch = trimmed.match(/^[-*+•]\s+\[([ xX\-~])\]\s+(.+)$/);
      if (checklistMatch) {
        const mark = checklistMatch[1] ?? " ";
        const title = checklistMatch[2]?.trim() ?? "";
        entries.push({
          title,
          status: parseStatusHint(mark),
        });
      } else {
        const title = stripListPrefix(trimmed);
        if (title.length > 0) {
          entries.push({ title });
        }
      }
    }
  }

  const items = buildTimelineItemsFromEntries(entries);
  const derivedStatus: TimelineTaskStatus = items.some((item) => item.status === "doing")
    ? "doing"
    : items.length > 0 && items.every((item) => item.status === "done")
      ? "done"
      : "todo";

  return {
    lane: node.title.trim() || "时间线",
    startAt: now,
    endAt: now + 7 * 24 * 60 * 60 * 1000,
    status: derivedStatus,
    priority: "medium",
    nowRatio: 0.43,
    axisLabels: ["一", "二", "三", "四", "五", "六", "日"],
    items,
  };
}

function cloneTableData(table: TableData): TableData {
  return {
    columns: table.columns.map((col) => ({ ...col })),
    rows: table.rows.map((row) => ({ id: row.id, cells: { ...row.cells } })),
    ...(table.caption !== undefined ? { caption: table.caption } : {}),
  };
}

function cloneTimelineTask(timeline: TimelineTask): TimelineTask {
  return {
    ...timeline,
    axisLabels: [...timeline.axisLabels],
    items: timeline.items.map((item) => ({ ...item })),
  };
}

function cloneAiNodeMeta(meta: AiNodeMeta): AiNodeMeta {
  const wasTransient = meta.status === "queued" || meta.status === "streaming";
  const normalizedStatus: AiNodeMeta["status"] = wasTransient ? "aborted" : meta.status;
  const trimmedLabel = meta.timestampLabel.trim();
  const normalizedTimestampLabel =
    wasTransient && (trimmedLabel === "生成中" || trimmedLabel === "排队中" || trimmedLabel === "")
      ? "已停止"
      : meta.timestampLabel;
  return {
    ...meta,
    status: normalizedStatus,
    timestampLabel: normalizedTimestampLabel,
    ...(meta.keyPoints !== undefined ? { keyPoints: [...meta.keyPoints] } : {}),
    ...(meta.usage !== undefined ? { usage: { ...meta.usage } } : {}),
  };
}

function timelineItemsMatch(
  a: readonly TimelineTaskItem[],
  b: readonly TimelineTaskItem[],
): boolean {
  return (
    a.length === b.length &&
    a.every((item, idx) => item.title === b[idx]?.title && item.status === b[idx]?.status)
  );
}

function timelineItemsMatchFull(
  a: readonly TimelineTaskItem[],
  b: readonly TimelineTaskItem[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, idx) =>
        item.title === b[idx]?.title &&
        item.status === b[idx]?.status &&
        item.priority === b[idx]?.priority,
    )
  );
}

function tablesStructurallyEqual(a: TableData, b: TableData): boolean {
  if (a.columns.length !== b.columns.length || a.rows.length !== b.rows.length) {
    return false;
  }
  if ((a.caption ?? "") !== (b.caption ?? "")) {
    return false;
  }
  for (let c = 0; c < a.columns.length; c += 1) {
    const colA = a.columns[c];
    const colB = b.columns[c];
    if (
      !colA ||
      !colB ||
      colA.id !== colB.id ||
      colA.label !== colB.label ||
      colA.align !== colB.align ||
      colA.width !== colB.width
    ) {
      return false;
    }
  }
  for (let r = 0; r < a.rows.length; r += 1) {
    const rowA = a.rows[r];
    const rowB = b.rows[r];
    if (!rowA || !rowB || rowA.id !== rowB.id) {
      return false;
    }
    for (const col of a.columns) {
      if (getOwnCell(rowA.cells, col.id) !== getOwnCell(rowB.cells, col.id)) {
        return false;
      }
    }
  }
  return true;
}

function tableValuesEqual(a: TableData, b: TableData): boolean {
  if (a.columns.length !== b.columns.length || a.rows.length !== b.rows.length) {
    return false;
  }
  for (let c = 0; c < a.columns.length; c += 1) {
    const colA = a.columns[c];
    const colB = b.columns[c];
    if (
      !colA ||
      !colB ||
      colA.label !== colB.label ||
      (colA.align ?? "left") !== (colB.align ?? "left")
    ) {
      return false;
    }
  }
  for (let r = 0; r < a.rows.length; r += 1) {
    const rowA = a.rows[r];
    const rowB = b.rows[r];
    if (!rowA || !rowB) {
      return false;
    }
    for (let c = 0; c < a.columns.length; c += 1) {
      const colA = a.columns[c];
      const colB = b.columns[c];
      if (!colA || !colB) {
        return false;
      }
      if (getOwnCell(rowA.cells, colA.id) !== getOwnCell(rowB.cells, colB.id)) {
        return false;
      }
    }
  }
  return true;
}

function resolveValidSourceSelection(node: CanvasNode): SourceSelection | null {
  const candidate = node.sourceSelection;
  if (
    candidate !== undefined &&
    candidate !== null &&
    isSourceSelection(candidate) &&
    candidate.sourceNodeId === node.parentId
  ) {
    return { ...candidate };
  }
  return null;
}

/**
 * Pure in-place conversion across all 4 canvas node kinds (`ai_branch`, `note`, `table`, `timeline_task`).
 *
 * Invariants:
 * - Keeps the same `node.id`, coordinates, `parentId`, `isRoot`, `collapsed`, and `deletedAt`.
 * - Preserves sidecar structures (`prompt`, `sourceSelection`, `aiMeta`, `table`, `timeline`, `content`)
 *   so accidental switches convert back 100% losslessly.
 * - Guarantees every returned node passes strict `isCanvasNode` and `/api/sync` invariants.
 */
export function convertNodeKind<K extends CanvasNodeKind>(
  node: CanvasNode,
  targetKind: K,
  options: ConvertNodeKindOptions = {},
): Extract<CanvasNode, { kind: K }> {
  const updatedAt = options.now ?? node.updatedAt;

  // Collect all valid existing sidecars from the source node.
  const preservedPrompt = node.kind === "ai_branch" ? node.prompt : node.prompt;
  const preservedSelection = resolveValidSourceSelection(node);
  const preservedAiMeta =
    node.kind === "ai_branch"
      ? cloneAiNodeMeta(node.aiMeta)
      : node.aiMeta !== undefined
        ? cloneAiNodeMeta(node.aiMeta)
        : undefined;
  const rawPreservedTable =
    node.kind === "table"
      ? cloneTableData(node.table)
      : node.table !== undefined
        ? cloneTableData(node.table)
        : undefined;
  const preservedTable =
    rawPreservedTable !== undefined
      ? (fitTableDataToByteCap(rawPreservedTable) ?? undefined)
      : undefined;
  const preservedTimeline =
    node.kind === "timeline_task"
      ? cloneTimelineTask(node.timeline)
      : node.timeline !== undefined
        ? cloneTimelineTask(node.timeline)
        : undefined;

  const sidecarFields = {
    ...(preservedPrompt !== undefined ? { prompt: preservedPrompt } : {}),
    ...(preservedSelection !== null ? { sourceSelection: preservedSelection } : {}),
    ...(preservedAiMeta !== undefined ? { aiMeta: preservedAiMeta } : {}),
    ...(preservedTable !== undefined ? { table: preservedTable } : {}),
    ...(preservedTimeline !== undefined ? { timeline: preservedTimeline } : {}),
  };

  if (node.kind === targetKind) {
    if (node.kind === "table") {
      const safeTable = preservedTable ?? ensureValidTableData(node.table);
      return {
        ...node,
        width: clampCardWidth(node.width),
        isRoot: node.isRoot ?? false,
        table: safeTable,
        summary: summarizeTableData(safeTable),
        updatedAt,
      } as Extract<CanvasNode, { kind: K }>;
    }
    return {
      ...node,
      width: clampCardWidth(node.width),
      isRoot: node.isRoot ?? false,
      ...(preservedTable !== undefined ? { table: preservedTable } : {}),
      updatedAt,
    } as Extract<CanvasNode, { kind: K }>;
  }

  const sharedBase = {
    id: node.id,
    workspaceId: node.workspaceId,
    parentId: node.parentId,
    x: node.x,
    y: node.y,
    width: clampCardWidth(node.width),
    height: node.height,
    isRoot: node.isRoot ?? false,
    collapsed: node.collapsed,
    createdAt: node.createdAt,
    updatedAt,
    deletedAt: node.deletedAt,
  };

  // Determine clean text content projection when converting away from `table` or `timeline_task`.
  const projectTextContent = (): string => {
    if (node.kind === "table") {
      // Preserve original prose content if this table was an unmodified conversion from note/ai_branch.
      if (node.content.trim().length > 0) {
        const projectedFromContent = buildTableFromText(node.content);
        if (tablesStructurallyEqual(node.table, projectedFromContent)) {
          return node.content;
        }
      }
      const md = serializeTableToMarkdown(node.table);
      return md.length > 0 ? md : node.content;
    }
    if (node.kind === "timeline_task") {
      const desc = (node.timeline.description ?? "").trim();
      const checklist = serializeTimelineToChecklist(node.timeline);
      const combinedTimelineMarkdown = projectTimelineToMarkdown(node.timeline);

      // If the user explicitly authored a timeline description, always preserve BOTH description & checklist.
      if (desc.length > 0) {
        return combinedTimelineMarkdown;
      }
      if (node.content.trim().length > 0 && node.timeline.items.length === 0) {
        return node.content;
      }
      if (node.content.trim().length > 0) {
        const projectedFromContent = buildTimelineFromNode(
          { ...node, kind: "note" } as NoteNode,
          node.timeline.startAt,
        );
        if (timelineItemsMatch(projectedFromContent.items, node.timeline.items)) {
          return node.content;
        }
        if (node.aiMeta?.keyPoints && node.aiMeta.keyPoints.length > 0) {
          const projectedFromAi = buildTimelineFromNode(
            {
              ...node,
              kind: "ai_branch",
              prompt: node.prompt ?? "",
              sourceSelection: preservedSelection,
              aiMeta: node.aiMeta,
            },
            node.timeline.startAt,
          );
          if (timelineItemsMatch(projectedFromAi.items, node.timeline.items)) {
            return node.content;
          }
        }
        return checklist.length > 0 ? checklist : node.content;
      }
      return checklist;
    }
    return node.content;
  };

  if (targetKind === "note") {
    const content = projectTextContent();
    const title =
      node.title.trim().length > 0
        ? node.title
        : node.kind === "ai_branch"
          ? clampUtf16Safe(node.prompt.trim(), 48)
          : "";
    const result: NoteNode = {
      ...sharedBase,
      ...sidecarFields,
      kind: "note",
      title,
      content,
      summary: deriveSummary(content.trim().length > 0 ? content : title),
    };
    return result as Extract<CanvasNode, { kind: K }>;
  }

  if (targetKind === "ai_branch") {
    const content = projectTextContent();
    const prompt =
      preservedPrompt !== undefined
        ? preservedPrompt
        : node.title.trim().length > 0
          ? node.title.trim()
          : firstNonEmptyLine(content);
    const aiMeta: AiNodeMeta = preservedAiMeta ?? {
      providerId: options.defaultProviderId ?? "mock-local",
      model: options.defaultModel ?? "claude-sonnet",
      status: content.trim().length > 0 ? "completed" : "draft",
      timestampLabel: options.defaultTimestampLabel ?? "刚刚",
    };
    const title = node.title.trim().length > 0 ? node.title : prompt;
    const result: AiBranchNode = {
      ...sharedBase,
      ...sidecarFields,
      kind: "ai_branch",
      title,
      prompt,
      content,
      summary: deriveSummary(content.trim().length > 0 ? content : prompt),
      sourceSelection: preservedSelection,
      aiMeta,
    };
    return result as Extract<CanvasNode, { kind: K }>;
  }

  if (targetKind === "table") {
    let table: TableData;
    if (preservedTable !== undefined) {
      if (node.kind === "timeline_task") {
        // Restore preserved table sidecar losslessly ONLY if timeline items were not edited relative
        // to the preserved table (or the timeline-derived table).
        const projectedTimelineFromPreservedTable = buildTimelineFromNode(
          { ...node, kind: "table", table: preservedTable } as TableNode,
          node.timeline.startAt,
        );
        const projectedTableFromTimeline = buildTableFromTimeline(node.timeline);
        const isUnmodifiedTimeline =
          timelineItemsMatchFull(node.timeline.items, projectedTimelineFromPreservedTable.items) ||
          tableValuesEqual(preservedTable, projectedTableFromTimeline);
        table = isUnmodifiedTimeline ? preservedTable : projectedTableFromTimeline;
      } else {
        // Restore preserved sidecar losslessly unless text content was explicitly modified while in note/ai_branch.
        const serializedPreserved = serializeTableToMarkdown(preservedTable).trim();
        const currentTrimmed = node.content.trim();
        const projectedFromText =
          currentTrimmed.length > 0 ? buildTableFromText(node.content) : null;
        const isUnmodifiedText =
          currentTrimmed.length === 0 ||
          currentTrimmed === serializedPreserved ||
          (projectedFromText !== null &&
            (tablesStructurallyEqual(preservedTable, projectedFromText) ||
              tableValuesEqual(preservedTable, projectedFromText)));

        table = isUnmodifiedText
          ? preservedTable
          : (projectedFromText ?? buildTableFromText(node.content));
      }
    } else if (node.kind === "timeline_task") {
      table = buildTableFromTimeline(node.timeline);
    } else {
      table = buildTableFromText(node.content);
    }

    const safeTable = ensureValidTableData(table);
    const title =
      node.title.trim().length > 0
        ? node.title
        : node.kind === "ai_branch"
          ? clampUtf16Safe(node.prompt.trim(), 48)
          : "表格";

    const result: TableNode = {
      ...sharedBase,
      ...sidecarFields,
      width: clampCardWidth(Math.max(node.width, DEFAULT_CARD_WIDTHS.table)),
      kind: "table",
      title,
      content: node.content,
      summary: summarizeTableData(safeTable),
      table: safeTable,
    };
    return result as Extract<CanvasNode, { kind: K }>;
  }

  // targetKind === "timeline_task"
  let timeline: TimelineTask;
  if (preservedTimeline !== undefined) {
    if (node.kind === "table") {
      const projectedTableFromPreserved = buildTableFromTimeline(preservedTimeline);
      const projectedTimelineFromCurrent = buildTimelineFromNode(node, preservedTimeline.startAt);
      const isUnmodifiedTable =
        tableValuesEqual(node.table, projectedTableFromPreserved) ||
        timelineItemsMatchFull(projectedTimelineFromCurrent.items, preservedTimeline.items);
      timeline = isUnmodifiedTable ? preservedTimeline : buildTimelineFromNode(node, updatedAt);
    } else {
      const currentTrimmed = node.content.trim();
      const preservedDesc = (preservedTimeline.description ?? "").trim();
      const serializedProjection = projectTimelineToMarkdown(preservedTimeline);
      const projectedFromCurrent = buildTimelineFromNode(node, preservedTimeline.startAt);
      const matchesProjection =
        currentTrimmed.length > 0 && currentTrimmed === serializedProjection;
      const matchesProjected =
        preservedDesc.length === 0 &&
        timelineItemsMatch(projectedFromCurrent.items, preservedTimeline.items);
      const matchesEmptyContent =
        currentTrimmed.length === 0 &&
        preservedDesc.length === 0 &&
        preservedTimeline.items.length === 0;
      const matchesAiKeyPoints =
        preservedDesc.length === 0 &&
        node.kind === "ai_branch" &&
        node.aiMeta.keyPoints !== undefined &&
        node.aiMeta.keyPoints.length > 0 &&
        timelineItemsMatch(projectedFromCurrent.items, preservedTimeline.items);
      timeline =
        matchesProjection || matchesProjected || matchesEmptyContent || matchesAiKeyPoints
          ? preservedTimeline
          : buildTimelineFromNode(node, updatedAt);
    }
  } else {
    timeline = buildTimelineFromNode(node, updatedAt);
  }
  const title =
    node.title.trim().length > 0
      ? node.title
      : node.kind === "ai_branch"
        ? clampUtf16Safe(node.prompt.trim(), 48)
        : timeline.lane || "时间线";
  const result: TimelineTaskNode = {
    ...sharedBase,
    ...sidecarFields,
    kind: "timeline_task",
    title,
    content: node.content,
    summary: summarizeTimelineTasks(timeline.items),
    timeline,
  };
  return result as Extract<CanvasNode, { kind: K }>;
}
