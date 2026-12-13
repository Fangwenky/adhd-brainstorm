import {
  isTableData,
  isValidTableJson,
  parseMarkdownTable,
  TABLE_BOUNDS,
  type TableColumn,
  type TableData,
  type TableRow,
} from "@adhd-brainstorm/shared";

function clampUtf16Safe(value: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  if (value.length <= maxChars) {
    return value;
  }
  let end = maxChars;
  const lastCode = value.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return value.slice(0, end);
}

/**
 * Strips an outer Markdown fenced code block wrapper (e.g. ```` ```markdown ... ``` ```` or
 * `~~~ ... ~~~`, including incomplete/unclosed fences during live streaming) around an AI table.
 */
export function stripOuterCodeFence(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  let startIdx = 0;
  while (startIdx < lines.length && (lines[startIdx] ?? "").trim().length === 0) {
    startIdx += 1;
  }
  if (startIdx >= lines.length) {
    return normalized;
  }

  const firstTrimmed = (lines[startIdx] ?? "").trim();
  const openMatch = firstTrimmed.match(/^(`{3,}|~{3,})([^\n]*)$/);
  if (!openMatch?.[1]) {
    return normalized;
  }
  const fenceMarker = openMatch[1];
  const fenceChar = fenceMarker[0];
  const fenceLen = fenceMarker.length;
  const info = openMatch[2] ?? "";
  // CommonMark: backtick fence info string cannot contain backticks (excludes inline ```code```).
  if (fenceChar === "`" && info.includes("`")) {
    return normalized;
  }

  // Find optional matching closing fence line scanning from the end.
  let endIdx = lines.length;
  for (let i = lines.length - 1; i > startIdx; i -= 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.length === 0) {
      continue;
    }
    const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/);
    if (
      closeMatch &&
      closeMatch[1] !== undefined &&
      closeMatch[1][0] === fenceChar &&
      closeMatch[1].length >= fenceLen
    ) {
      endIdx = i;
    }
    break;
  }

  return lines.slice(startIdx + 1, endIdx).join("\n");
}

/**
 * Extracts inner text of fenced code blocks when an LLM includes explanatory prose around a fenced table.
 */
function extractFencedCodeBlocks(raw: string): string[] {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (fenceChar !== null) {
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/);
      if (
        closeMatch &&
        closeMatch[1] !== undefined &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        blocks.push(current.join("\n"));
        current = [];
        fenceChar = null;
        fenceLen = 0;
      } else {
        current.push(line);
      }
      continue;
    }

    const openMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (openMatch && openMatch[1] !== undefined) {
      const marker = openMatch[1];
      const ch = marker[0] as "`" | "~";
      const info = openMatch[2] ?? "";
      if (!(ch === "`" && info.includes("`"))) {
        fenceChar = ch;
        fenceLen = marker.length;
        current = [];
      }
    }
  }

  // Include an unclosed trailing fence block (common during incremental streaming).
  if (fenceChar !== null && current.length > 0) {
    blocks.push(current.join("\n"));
  }

  return blocks;
}

function serializeIfValid(candidate: TableData): boolean {
  if (!isTableData(candidate)) {
    return false;
  }
  try {
    return isValidTableJson(JSON.stringify(candidate));
  } catch {
    return false;
  }
}

function normalizeTableBounds(table: TableData): TableData {
  const columns: TableColumn[] = table.columns.slice(0, TABLE_BOUNDS.maxColumns).map((col) => ({
    id: col.id,
    label: clampUtf16Safe(col.label, TABLE_BOUNDS.maxLabelChars),
    ...(col.align !== undefined ? { align: col.align } : {}),
    ...(col.width !== undefined ? { width: col.width } : {}),
  }));
  const rows: TableRow[] = table.rows.slice(0, TABLE_BOUNDS.maxRows).map((row) => {
    const cells: Record<string, string> = {};
    for (const col of columns) {
      const rawCell = Object.hasOwn(row.cells, col.id) ? (row.cells[col.id] ?? "") : "";
      cells[col.id] = clampUtf16Safe(rawCell, TABLE_BOUNDS.maxCellChars);
    }
    return { id: row.id, cells };
  });
  return {
    columns,
    rows,
    ...(table.caption !== undefined
      ? { caption: clampUtf16Safe(table.caption, TABLE_BOUNDS.maxCaptionChars) }
      : {}),
  };
}

/**
 * Ensures `TableData` strictly passes `isValidTableJson(JSON.stringify(result))` (<= 256 KiB UTF-8).
 * Fast-paths valid tables untouched; for oversized AI-generated tables, cleanly trims trailing rows
 * via binary search, and if a single row or header still exceeds the byte cap, truncates cells /
 * caption / headers / trailing columns (keeping at least 1 valid column) until valid.
 */
export function fitTableDataToByteCap(table: TableData): TableData | null {
  if (table.columns.length === 0) {
    return null;
  }
  if (serializeIfValid(table)) {
    return table;
  }

  const normalized = normalizeTableBounds(table);
  if (serializeIfValid(normalized)) {
    return normalized;
  }

  // 1. Binary search maximum prefix of rows that fits within 256 KiB UTF-8.
  let lo = 0;
  let hi = normalized.rows.length;
  let bestRowCount = -1;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate: TableData = {
      ...normalized,
      rows: normalized.rows.slice(0, mid),
    };
    if (serializeIfValid(candidate)) {
      bestRowCount = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (bestRowCount > 0) {
    return {
      ...normalized,
      rows: normalized.rows.slice(0, bestRowCount),
    };
  }

  // 2. If 0 rows fit but row 0 alone exceeded the cap, truncate cells of row 0 so we keep data safely.
  if (bestRowCount === 0 && normalized.rows.length > 0) {
    const firstRow = normalized.rows[0];
    if (firstRow) {
      let charLo = 0;
      let charHi = TABLE_BOUNDS.maxCellChars;
      let bestChars = 0;
      while (charLo <= charHi) {
        const midChars = Math.floor((charLo + charHi) / 2);
        const truncatedCells: Record<string, string> = {};
        for (const col of normalized.columns) {
          const val = Object.hasOwn(firstRow.cells, col.id) ? (firstRow.cells[col.id] ?? "") : "";
          truncatedCells[col.id] = clampUtf16Safe(val, midChars);
        }
        const candidate: TableData = {
          ...normalized,
          rows: [{ id: firstRow.id, cells: truncatedCells }],
        };
        if (serializeIfValid(candidate)) {
          bestChars = midChars;
          charLo = midChars + 1;
        } else {
          charHi = midChars - 1;
        }
      }
      if (bestChars > 0) {
        const truncatedCells: Record<string, string> = {};
        for (const col of normalized.columns) {
          const val = Object.hasOwn(firstRow.cells, col.id) ? (firstRow.cells[col.id] ?? "") : "";
          truncatedCells[col.id] = clampUtf16Safe(val, bestChars);
        }
        return {
          ...normalized,
          rows: [{ id: firstRow.id, cells: truncatedCells }],
        };
      }
    }
    return {
      ...normalized,
      rows: [],
    };
  }

  // 3. Even 0 rows exceeded cap (extreme headers/caption): strip caption & trim columns/labels.
  let cols = normalized.columns.map((c) => ({
    ...c,
    label: clampUtf16Safe(c.label, 64),
  }));
  while (cols.length > 0) {
    const candidate: TableData = { columns: cols, rows: [] };
    if (serializeIfValid(candidate)) {
      return candidate;
    }
    cols = cols.slice(0, cols.length - 1);
  }
  return null;
}

/**
 * Parses an AI-generated Markdown pipe table (stripping outer/inline code fences like
 * ```` ```markdown ... ``` ````) and enforces the strict 256 KiB UTF-8 `table_json` byte cap.
 */
export function parseAiTableMarkdown(raw: string): TableData | null {
  const unwrapped = stripOuterCodeFence(raw);
  const direct = parseMarkdownTable(unwrapped);
  if (direct && direct.columns.length > 0) {
    return fitTableDataToByteCap(direct);
  }

  for (const block of extractFencedCodeBlocks(raw)) {
    const parsed = parseMarkdownTable(block);
    if (parsed && parsed.columns.length > 0) {
      return fitTableDataToByteCap(parsed);
    }
  }

  return null;
}
