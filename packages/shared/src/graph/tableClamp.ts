import {
  createTableData,
  isTableData,
  TABLE_BOUNDS,
  type TableColumn,
  type TableColumnAlign,
  type TableData,
  type TableRow,
} from "../schema/domain.js";
import { isValidTableJson } from "../sync/protocol.js";

const VALID_ALIGNS: ReadonlySet<string> = new Set<TableColumnAlign>(["left", "center", "right"]);
const FORBIDDEN_COLUMN_IDS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Truncates `value` to at most `maxChars` UTF-16 code units without splitting a UTF-16
 * surrogate pair (high surrogate U+D800..U+DBFF at the cut boundary).
 */
export function clampUtf16Safe(value: string, maxChars: number): string {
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

function isSafeColumnId(id: string): boolean {
  return (
    id.trim().length > 0 &&
    id.length <= TABLE_BOUNDS.maxIdChars &&
    !FORBIDDEN_COLUMN_IDS.has(id) &&
    !(id in Object.prototype)
  );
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
  const seenColIds = new Set<string>();
  const colMappings: Array<{ readonly origId: string; readonly col: TableColumn }> = [];

  for (
    let i = 0;
    i < table.columns.length && colMappings.length < TABLE_BOUNDS.maxColumns;
    i += 1
  ) {
    const rawCol = table.columns[i];
    if (!rawCol) continue;
    let safeId = isSafeColumnId(rawCol.id) ? rawCol.id : `col-${i + 1}`;
    if (seenColIds.has(safeId)) {
      let suffix = i + 1;
      while (seenColIds.has(`col-${suffix}`)) {
        suffix += 1;
      }
      safeId = `col-${suffix}`;
    }
    seenColIds.add(safeId);

    const align =
      rawCol.align !== undefined && VALID_ALIGNS.has(rawCol.align) ? rawCol.align : undefined;
    const width =
      rawCol.width !== undefined && Number.isFinite(rawCol.width)
        ? Math.max(TABLE_BOUNDS.minColumnWidth, Math.min(TABLE_BOUNDS.maxColumnWidth, rawCol.width))
        : undefined;

    colMappings.push({
      origId: rawCol.id,
      col: {
        id: safeId,
        label: clampUtf16Safe(rawCol.label, TABLE_BOUNDS.maxLabelChars),
        ...(align !== undefined ? { align } : {}),
        ...(width !== undefined ? { width } : {}),
      },
    });
  }

  const columns: TableColumn[] = colMappings.map((m) => m.col);

  const seenRowIds = new Set<string>();
  const rows: TableRow[] = [];
  for (let r = 0; r < table.rows.length && rows.length < TABLE_BOUNDS.maxRows; r += 1) {
    const rawRow = table.rows[r];
    if (!rawRow) continue;
    let safeRowId =
      typeof rawRow.id === "string" &&
      rawRow.id.trim().length > 0 &&
      rawRow.id.length <= TABLE_BOUNDS.maxIdChars
        ? rawRow.id
        : `row-${r + 1}`;
    if (seenRowIds.has(safeRowId)) {
      let suffix = r + 1;
      while (seenRowIds.has(`row-${suffix}`)) {
        suffix += 1;
      }
      safeRowId = `row-${suffix}`;
    }
    seenRowIds.add(safeRowId);

    const cells: Record<string, string> = {};
    for (const { origId, col } of colMappings) {
      const rawCell = Object.hasOwn(rawRow.cells, origId)
        ? (rawRow.cells[origId] ?? "")
        : Object.hasOwn(rawRow.cells, col.id)
          ? (rawRow.cells[col.id] ?? "")
          : "";
      cells[col.id] = clampUtf16Safe(rawCell, TABLE_BOUNDS.maxCellChars);
    }
    rows.push({ id: safeRowId, cells });
  }

  return {
    columns,
    rows,
    ...(table.caption !== undefined
      ? { caption: clampUtf16Safe(table.caption, TABLE_BOUNDS.maxCaptionChars) }
      : {}),
  };
}

/**
 * Ensures `TableData` strictly passes `isTableData(result) && isValidTableJson(JSON.stringify(result))`
 * (enforcing `TABLE_BOUNDS.maxColumns`, `TABLE_BOUNDS.maxRows`, and the `256 KiB` UTF-8 JSON byte cap).
 * Fast-paths already valid tables untouched; for oversized tables, trims trailing rows via binary
 * search, and if a single row or header still exceeds the byte cap, safely truncates cell text /
 * caption / headers / trailing columns without splitting UTF-16 surrogate pairs.
 */
export function fitTableDataToByteCap(table: TableData): TableData | null {
  if (table.columns.length === 0) {
    return null;
  }
  if (serializeIfValid(table)) {
    return table;
  }

  const normalized = normalizeTableBounds(table);
  if (normalized.columns.length === 0) {
    return null;
  }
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

  // 2. If 0 rows fit but row 0 alone exceeded the cap, truncate cells of row 0 safely.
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
 * Guarantees a valid `TableData` satisfying both `isTableData` and `isValidTableJson` (<= 256 KiB UTF-8),
 * falling back to a minimal empty table if the input has zero usable columns.
 */
export function ensureValidTableData(table: TableData): TableData {
  return fitTableDataToByteCap(table) ?? createTableData();
}
