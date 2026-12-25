import {
  clampUtf16Safe,
  composeMarkdownDoc,
  estimateNodeSize,
  isTableData,
  isValidTableJson,
  parseMarkdownDoc,
  sanitizeNodeSourceCitations,
  serializeTableToMarkdown,
  summarizeTableData,
  TABLE_BOUNDS,
  type TableColumn,
  type TableData,
  type TableNode,
  type TableRow,
} from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  memo,
  type PointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { generateStorageId } from "../adapters/storage.js";
import { isNonDraggableControlTarget } from "../canvas/interactionStateMachine.js";
import type { NodeTreeTier } from "../canvas/nodeExpandStateMachine.js";
import { CardQuickDeleteButton } from "./CardQuickDeleteButton.js";
import type { CardClickMeta } from "./NoteCard.js";
import { SourceCitationList } from "./SourceCitationList.js";
import { SubtreeCollapseToggle, type SubtreeCollapseToggleSide } from "./SubtreeCollapseToggle.js";
import {
  UnifiedMarkdownEditor,
  type UnifiedMarkdownEditorHandle,
} from "./UnifiedMarkdownEditor.js";

export interface TableCardProps {
  readonly node: TableNode;
  readonly selected: boolean;
  readonly expanded?: boolean;
  readonly editing: boolean;
  readonly readingOpen?: boolean;
  readonly nodeTier?: NodeTreeTier;
  readonly parentTitle?: string | null;
  readonly collapsedWidth?: number;
  readonly flashing?: boolean;
  readonly pulsing?: boolean;
  readonly growing?: boolean;
  readonly spatialGliding?: boolean;
  readonly previewOutline?: boolean;
  readonly dragging: boolean;
  readonly streaming?: boolean;
  readonly aiError?: string | null;
  readonly onSelect: (nodeId: string) => void;
  readonly onClickCard?: (nodeId: string, meta?: CardClickMeta) => void;
  readonly onEnterEdit?: (nodeId: string) => void;
  readonly onExitEdit?: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onFocusChange: (nodeId: string, focused: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onUpdateTable: (nodeId: string, patch: { title?: string; table?: TableData }) => void;
  readonly onActiveCellChange?: (
    nodeId: string,
    cell: { readonly rowIdx: number; readonly colIdx: number } | null,
  ) => void;
  readonly onGenerateTableWithAi?: (nodeId: string, prompt: string) => void;
  readonly onAbortTableStream?: (nodeId: string) => void;
  readonly onOpenReading?: (nodeId: string) => void;
  readonly onOpenInSidebar?: (nodeId: string) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onDeleteNode?: (nodeId: string) => void;
  readonly quickDeleteHidden?: boolean;
  readonly subtreeChildCount?: number;
  readonly subtreeDescendantCount?: number;
  readonly subtreeCollapsed?: boolean;
  readonly subtreeHiddenDescendantCount?: number;
  readonly subtreeToggleSide?: SubtreeCollapseToggleSide;
  readonly onToggleSubtree?: (nodeId: string) => void;
  readonly menuCloseSeq?: number;
  readonly onMenuOpenChange?: (nodeId: string, open: boolean) => void;
  readonly onRegisterEditorFlush?: (nodeId: string, flush: (() => void) | null) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

function isImeComposingEvent(e: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
}): boolean {
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}

function clampUtf16(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  let end = maxChars;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return value.slice(0, end);
}

function readOwnCell(row: TableRow, colId: string): string {
  return Object.hasOwn(row.cells, colId) ? (row.cells[colId] ?? "") : "";
}

function createEmptyCells(columns: readonly TableColumn[]): Record<string, string> {
  const cells: Record<string, string> = {};
  for (const col of columns) {
    cells[col.id] = "";
  }
  return cells;
}

export const TableCard = memo(function TableCard({
  node,
  selected,
  expanded = false,
  editing,
  readingOpen = false,
  nodeTier,
  parentTitle = null,
  collapsedWidth,
  flashing = false,
  pulsing = false,
  growing = false,
  spatialGliding = false,
  previewOutline = false,
  dragging,
  streaming = false,
  aiError = null,
  onSelect,
  onClickCard,
  onEnterEdit,
  onExitEdit,
  onHoverChange,
  onFocusChange,
  onDragStart,
  onUpdateTable,
  onActiveCellChange,
  onGenerateTableWithAi,
  onAbortTableStream,
  onOpenReading,
  onOpenInSidebar,
  onOpenExternalUrl,
  onDeleteNode,
  quickDeleteHidden = false,
  subtreeChildCount = 0,
  subtreeDescendantCount = 0,
  subtreeCollapsed = false,
  subtreeHiddenDescendantCount = 0,
  subtreeToggleSide = "right",
  onToggleSubtree,
  menuCloseSeq = 0,
  onMenuOpenChange,
  onRegisterEditorFlush,
  onRegisterElement,
}: TableCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [aiBarOpen, setAiBarOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState(node.prompt ?? "");
  const [boundsNotice, setBoundsNotice] = useState<string | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const cardElRef = useRef<HTMLElement | null>(null);
  const headerEditorHandleRef = useRef<UnifiedMarkdownEditorHandle | null>(null);
  const aiInputRef = useRef<HTMLInputElement | null>(null);
  const pendingFocusCellRef = useRef<{ rowIdx: number; colIdx: number } | null>(null);
  const pendingFocusHeaderIdxRef = useRef<number | null>(null);
  const pendingFocusTitleRef = useRef<boolean>(false);
  const pendingHeaderClickCoordsRef = useRef<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const prevEditingRef = useRef<boolean>(false);

  const columns = node.table.columns;
  const rows = node.table.rows;
  const atMaxColumns = columns.length >= TABLE_BOUNDS.maxColumns;
  const atMaxRows = rows.length >= TABLE_BOUNDS.maxRows;
  const canEditFields = editing && !streaming;
  const effectiveTier: NodeTreeTier = nodeTier ?? (node.isRoot ? "root" : "leaf");
  const isRootTier = effectiveTier === "root" || node.isRoot;
  const isExpandedView = expanded || editing;

  const recordPendingFocusTarget = useCallback(
    (targetEl: Element | null, clientX: number, clientY: number) => {
      pendingFocusCellRef.current = null;
      pendingFocusHeaderIdxRef.current = null;
      pendingFocusTitleRef.current = false;
      pendingHeaderClickCoordsRef.current = null;
      if (!targetEl) {
        return;
      }
      const cellEl =
        targetEl.closest<HTMLElement>("[data-table-cell]") ??
        targetEl.closest("td.table-card__td")?.querySelector<HTMLElement>("[data-table-cell]");
      if (cellEl) {
        const raw = cellEl.dataset.tableCell;
        const [rStr, cStr] = raw ? raw.split(":") : [];
        const rowIdx = Number(rStr);
        const colIdx = Number(cStr);
        if (Number.isInteger(rowIdx) && Number.isInteger(colIdx)) {
          pendingFocusCellRef.current = { rowIdx, colIdx };
          return;
        }
      }
      const headerEl =
        targetEl.closest<HTMLElement>("[data-table-header]") ??
        targetEl.closest("th.table-card__th")?.querySelector<HTMLElement>("[data-table-header]");
      if (headerEl) {
        const colIdx = Number(headerEl.dataset.tableHeader);
        if (Number.isInteger(colIdx)) {
          pendingFocusHeaderIdxRef.current = colIdx;
          return;
        }
      }
      if (targetEl.closest(".table-card__title-row")) {
        pendingFocusTitleRef.current = true;
        pendingHeaderClickCoordsRef.current = { x: clientX, y: clientY };
      }
    },
    [],
  );

  useEffect(() => {
    if (menuCloseSeq > 0 || !isExpandedView) {
      setMenuOpen(false);
    }
  }, [isExpandedView, menuCloseSeq]);

  useEffect(() => {
    onMenuOpenChange?.(node.id, menuOpen);
    return () => {
      onMenuOpenChange?.(node.id, false);
    };
  }, [menuOpen, node.id, onMenuOpenChange]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (ev: globalThis.PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (isImeComposingEvent(ev)) return;
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleOutside, true);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutside, true);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (aiBarOpen) {
      aiInputRef.current?.focus();
    }
  }, [aiBarOpen]);

  const focusCellAt = useCallback((rowIdx: number, colIdx: number) => {
    const el = cardElRef.current?.querySelector<HTMLTextAreaElement | HTMLInputElement>(
      `[data-table-cell="${rowIdx}:${colIdx}"]`,
    );
    if (el) {
      el.focus();
      el.select?.();
    }
  }, []);

  const focusHeaderAt = useCallback((colIdx: number) => {
    const el = cardElRef.current?.querySelector<HTMLInputElement>(
      `[data-table-header="${colIdx}"]`,
    );
    if (el) {
      el.focus();
      el.select?.();
    }
  }, []);

  // P1-1: Register synchronous header editor flush while editing so fast pointerdown exits persist typed text.
  useEffect(() => {
    if (!editing) {
      pendingHeaderClickCoordsRef.current = null;
      pendingFocusTitleRef.current = false;
      pendingFocusHeaderIdxRef.current = null;
      pendingFocusCellRef.current = null;
      return;
    }
    if (!onRegisterEditorFlush) {
      return;
    }
    onRegisterEditorFlush(node.id, () => {
      headerEditorHandleRef.current?.flush();
    });
    return () => {
      onRegisterEditorFlush(node.id, null);
    };
  }, [editing, node.id, onRegisterEditorFlush]);

  // Apply queued focus (cell / header / title) or auto-focus top-left (0, 0) cell on entering edit mode (§3.4)
  useEffect(() => {
    const enteredEditing = editing && !prevEditingRef.current;
    prevEditingRef.current = editing;
    if (!editing || streaming) {
      return;
    }
    if (pendingFocusTitleRef.current) {
      pendingFocusTitleRef.current = false;
      if (pendingHeaderClickCoordsRef.current === null) {
        headerEditorHandleRef.current?.focus();
      }
      return;
    }
    if (pendingFocusHeaderIdxRef.current !== null) {
      const targetCol = pendingFocusHeaderIdxRef.current;
      pendingFocusHeaderIdxRef.current = null;
      if (columns.length > 0) {
        focusHeaderAt(Math.max(0, Math.min(columns.length - 1, targetCol)));
      }
      return;
    }
    if (pendingFocusCellRef.current && rows.length > 0 && columns.length > 0) {
      const target = pendingFocusCellRef.current;
      pendingFocusCellRef.current = null;
      const clampedRow = Math.max(0, Math.min(rows.length - 1, target.rowIdx));
      const clampedCol = Math.max(0, Math.min(columns.length - 1, target.colIdx));
      focusCellAt(clampedRow, clampedCol);
      return;
    }
    if (enteredEditing) {
      if (rows.length > 0 && columns.length > 0) {
        focusCellAt(0, 0);
      } else {
        headerEditorHandleRef.current?.focus();
      }
    }
  }, [editing, streaming, focusCellAt, focusHeaderAt, rows.length, columns.length]);

  const composedHeaderDoc = useMemo(
    () => composeMarkdownDoc(node.title, node.table.caption ?? ""),
    [node.table.caption, node.title],
  );

  const handleHeaderDocChange = useCallback(
    (nextDoc: string) => {
      if (streaming || nextDoc === composedHeaderDoc) return;
      const parsed = parseMarkdownDoc(nextDoc);
      // P1-5: Clamp caption to TABLE_BOUNDS.maxCaptionChars (500) and enforce 256 KiB table_json budget.
      const nextCaption = clampUtf16Safe(parsed.body.trim(), TABLE_BOUNDS.maxCaptionChars);
      const prevCaption = (node.table.caption ?? "").trim();
      const patch: { title?: string; table?: TableData } = {};
      if (parsed.title !== node.title) {
        patch.title = parsed.title;
      }
      if (nextCaption !== prevCaption) {
        const { caption: _prevCap, ...tableRest } = node.table;
        const candidateTable: TableData =
          nextCaption.length > 0 ? { ...tableRest, caption: nextCaption } : tableRest;
        if (isTableData(candidateTable) && isValidTableJson(JSON.stringify(candidateTable))) {
          setBoundsNotice(null);
          patch.table = candidateTable;
        } else {
          setBoundsNotice("已达表格容量上限（最多 20 列 × 200 行，256 KiB），说明未保存");
        }
      }
      if (patch.title !== undefined || patch.table !== undefined) {
        onUpdateTable(node.id, patch);
      }
    },
    [composedHeaderDoc, node.id, node.table, node.title, onUpdateTable, streaming],
  );

  const handleHeaderSaveAndExit = useCallback(
    (finalDoc: string) => {
      handleHeaderDocChange(finalDoc);
      onExitEdit?.(node.id);
    },
    [handleHeaderDocChange, node.id, onExitEdit],
  );

  const setArticleRef = useCallback(
    (el: HTMLElement | null) => {
      cardElRef.current = el;
      onRegisterElement(node.id, el as HTMLDivElement | null);
    },
    [node.id, onRegisterElement],
  );

  const commitTableData = useCallback(
    (candidate: TableData): boolean => {
      if (streaming) {
        return false;
      }
      if (!isTableData(candidate) || !isValidTableJson(JSON.stringify(candidate))) {
        setBoundsNotice("已达表格容量上限（最多 20 列 × 200 行，256 KiB）");
        return false;
      }
      setBoundsNotice(null);
      onUpdateTable(node.id, { table: candidate });
      return true;
    },
    [node.id, onUpdateTable, streaming],
  );

  const handleUpdateHeader = useCallback(
    (colId: string, rawLabel: string) => {
      if (streaming) return;
      const nextLabel = clampUtf16(rawLabel, TABLE_BOUNDS.maxLabelChars);
      const nextTable: TableData = {
        ...node.table,
        columns: node.table.columns.map((col) =>
          col.id === colId ? { ...col, label: nextLabel } : col,
        ),
      };
      commitTableData(nextTable);
    },
    [commitTableData, node.table, streaming],
  );

  const handleUpdateCell = useCallback(
    (rowId: string, colId: string, rawValue: string) => {
      if (streaming) return;
      const nextVal = clampUtf16(rawValue, TABLE_BOUNDS.maxCellChars);
      const nextTable: TableData = {
        ...node.table,
        rows: node.table.rows.map((row) =>
          row.id === rowId
            ? {
                ...row,
                cells: {
                  ...row.cells,
                  [colId]: nextVal,
                },
              }
            : row,
        ),
      };
      commitTableData(nextTable);
    },
    [commitTableData, node.table, streaming],
  );

  const handleInsertRowAt = useCallback(
    (insertIndex: number, focusColIdx?: number): boolean => {
      if (streaming) return false;
      if (node.table.rows.length >= TABLE_BOUNDS.maxRows) {
        setBoundsNotice(`最多 ${TABLE_BOUNDS.maxRows} 行`);
        return false;
      }
      const newRow: TableRow = {
        id: generateStorageId("row"),
        cells: createEmptyCells(node.table.columns),
      };
      const clampedIdx = Math.max(0, Math.min(node.table.rows.length, insertIndex));
      const nextRows = [
        ...node.table.rows.slice(0, clampedIdx),
        newRow,
        ...node.table.rows.slice(clampedIdx),
      ];
      const ok = commitTableData({
        ...node.table,
        rows: nextRows,
      });
      if (ok && focusColIdx !== undefined) {
        pendingFocusCellRef.current = { rowIdx: clampedIdx, colIdx: focusColIdx };
      }
      return ok;
    },
    [commitTableData, node.table, streaming],
  );

  const handleDeleteRow = useCallback(
    (rowId: string) => {
      if (streaming) return;
      const nextRows = node.table.rows.filter((row) => row.id !== rowId);
      commitTableData({
        ...node.table,
        rows: nextRows,
      });
    },
    [commitTableData, node.table, streaming],
  );

  const handleInsertColumnAt = useCallback(
    (insertIndex: number): boolean => {
      if (streaming) return false;
      if (node.table.columns.length >= TABLE_BOUNDS.maxColumns) {
        setBoundsNotice(`最多 ${TABLE_BOUNDS.maxColumns} 列`);
        return false;
      }
      const newColId = generateStorageId("col");
      const newCol: TableColumn = {
        id: newColId,
        label: `列 ${node.table.columns.length + 1}`,
      };
      const clampedIdx = Math.max(0, Math.min(node.table.columns.length, insertIndex));
      const nextColumns = [
        ...node.table.columns.slice(0, clampedIdx),
        newCol,
        ...node.table.columns.slice(clampedIdx),
      ];
      const nextRows = node.table.rows.map((row) => ({
        ...row,
        cells: {
          ...row.cells,
          [newColId]: "",
        },
      }));
      return commitTableData({
        ...node.table,
        columns: nextColumns,
        rows: nextRows,
      });
    },
    [commitTableData, node.table, streaming],
  );

  const handleDeleteColumn = useCallback(
    (colId: string) => {
      if (streaming || node.table.columns.length <= 1) {
        return;
      }
      const nextColumns = node.table.columns.filter((col) => col.id !== colId);
      const allowedColIds = new Set(nextColumns.map((col) => col.id));
      // Strip deleted colId (and any stray orphan keys) from every row so `/api/sync/push` ALWAYS validates!
      const nextRows = node.table.rows.map((row) => {
        const cleanedCells: Record<string, string> = {};
        for (const col of nextColumns) {
          if (allowedColIds.has(col.id)) {
            cleanedCells[col.id] = readOwnCell(row, col.id);
          }
        }
        return {
          id: row.id,
          cells: cleanedCells,
        };
      });
      commitTableData({
        ...node.table,
        columns: nextColumns,
        rows: nextRows,
      });
    },
    [commitTableData, node.table, streaming],
  );

  const handleCellKeyDown = useCallback(
    (
      e: ReactKeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
      rowIdx: number,
      colIdx: number,
    ) => {
      if (!editing || streaming) {
        return;
      }
      if (isImeComposingEvent(e)) {
        return;
      }
      if (e.key === "Escape") {
        e.stopPropagation();
        e.nativeEvent.stopPropagation();
        onFocusChange(node.id, false);
        e.currentTarget.blur();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Backspace") {
        const targetRow = rows[rowIdx];
        if (targetRow) {
          e.preventDefault();
          e.stopPropagation();
          if (rows.length > 1) {
            pendingFocusCellRef.current = {
              rowIdx: Math.min(rowIdx, rows.length - 2),
              colIdx,
            };
          }
          handleDeleteRow(targetRow.id);
        }
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const totalCols = columns.length;
        const totalRows = rows.length;
        if (totalCols === 0 || totalRows === 0) return;
        const flat = rowIdx * totalCols + colIdx + (e.shiftKey ? -1 : 1);
        if (flat >= 0 && flat < totalRows * totalCols) {
          const nextRow = Math.floor(flat / totalCols);
          const nextCol = flat % totalCols;
          focusCellAt(nextRow, nextCol);
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (rowIdx < rows.length - 1) {
          focusCellAt(rowIdx + 1, colIdx);
        } else {
          handleInsertRowAt(rows.length, colIdx);
        }
      }
    },
    [
      columns.length,
      editing,
      focusCellAt,
      handleDeleteRow,
      handleInsertRowAt,
      node.id,
      onFocusChange,
      rows,
      streaming,
    ],
  );

  const handleCopyMarkdown = useCallback(() => {
    const md = serializeTableToMarkdown(node.table);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(md);
    }
    setMenuOpen(false);
  }, [node.table]);

  const handleSubmitAiGenerate = useCallback(() => {
    const trimmed = aiPrompt.trim();
    if (!trimmed || !onGenerateTableWithAi) {
      return;
    }
    onGenerateTableWithAi(node.id, trimmed);
  }, [aiPrompt, node.id, onGenerateTableWithAi]);

  const resolvedCollapsedWidth = useMemo(
    () => collapsedWidth ?? estimateNodeSize(node, { expanded: false, isRoot: isRootTier }).width,
    [collapsedWidth, isRootTier, node],
  );

  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${isExpandedView ? Math.min(460, Math.max(360, node.width)) : resolvedCollapsedWidth}px`,
  };

  const verifiedSources = useMemo(
    () => sanitizeNodeSourceCitations(node.aiMeta?.sources ?? []),
    [node.aiMeta?.sources],
  );
  const metaSummary = summarizeTableData(node.table);
  const compactBadgeLabel = `${rows.length}×${columns.length} 表`;
  const hasDetailContent = rows.length > 0 || (node.table.caption?.trim().length ?? 0) > 0;
  const displayTitle = node.title || "未命名表格";
  const leafBarPercent = Math.max(36, Math.min(92, Math.round(34 + displayTitle.length * 4.5)));
  const isRowsTruncated = !editing && rows.length > 8;
  const displayedRows = isRowsTruncated ? rows.slice(0, 8) : rows;
  const openSidebarHandler = onOpenInSidebar ?? onOpenReading;

  return (
    <article
      ref={setArticleRef}
      data-node-id={node.id}
      data-node-kind="table"
      data-node-tier={effectiveTier}
      data-expanded={isExpandedView ? "true" : "false"}
      data-editing={editing ? "true" : "false"}
      data-reading-active={readingOpen ? "true" : "false"}
      data-preview-target={previewOutline ? "true" : undefined}
      className={[
        "card",
        "card--table",
        `card--tier-${effectiveTier}`,
        isExpandedView ? "is-expanded" : "is-collapsed",
        selected ? "is-selected" : "",
        editing ? "is-editing" : "",
        readingOpen ? "is-reading" : "",
        flashing ? "is-flashing" : "",
        pulsing ? "is-pulsing" : "",
        growing ? "is-growing" : "",
        spatialGliding ? "is-spatial-gliding" : "",
        previewOutline ? "is-preview-target" : "",
        dragging ? "is-dragging" : "",
        streaming ? "is-streaming" : "",
        menuOpen ? "has-menu-open" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={style}
      onMouseEnter={() => onHoverChange(node.id, true)}
      onMouseLeave={() => onHoverChange(node.id, false)}
      onPointerDown={(e) => {
        onSelect(node.id);
        const targetEl = e.target as Element | null;
        if (!editing) {
          if (!targetEl?.closest("button, [data-no-drag], .popover-menu")) {
            recordPendingFocusTarget(targetEl, e.clientX, e.clientY);
          }
          if (
            !isNonDraggableControlTarget(targetEl, false) &&
            !targetEl?.closest("[data-card-expanded-body='true']")
          ) {
            onDragStart(node.id, e);
          }
        }
      }}
      onClick={(e) => {
        if (editing) return;
        const targetEl = e.target as Element | null;
        if (targetEl?.closest("button, [data-no-drag], .popover-menu")) {
          return;
        }
        const inputEl = targetEl?.closest("input, textarea");
        if (
          inputEl &&
          !inputEl.classList.contains("table-card__header-input") &&
          !inputEl.classList.contains("table-card__cell-input")
        ) {
          return;
        }
        recordPendingFocusTarget(targetEl, e.clientX, e.clientY);
        const onTitleArea =
          !isExpandedView || Boolean(targetEl?.closest("[data-card-expand-title='true']"));
        onClickCard?.(node.id, {
          clientX: e.clientX,
          clientY: e.clientY,
          onTitleArea,
        });
      }}
      onKeyDown={(e) => {
        if (!editing && e.target === e.currentTarget && e.key === " ") {
          e.preventDefault();
          onClickCard?.(node.id, { clientX: 0, clientY: 0, onTitleArea: true });
        }
      }}
      onDoubleClick={(e) => {
        if (!editing && onEnterEdit) {
          const targetEl = e.target as Element | null;
          if (!targetEl?.closest("button, [data-no-drag], .popover-menu")) {
            e.stopPropagation();
            if (targetEl?.closest(".table-card__title-row")) {
              pendingFocusTitleRef.current = true;
              pendingHeaderClickCoordsRef.current = { x: e.clientX, y: e.clientY };
            }
            onEnterEdit(node.id);
          }
        }
      }}
      onFocus={() => onSelect(node.id)}
    >
      {onDeleteNode && !editing && !dragging && !quickDeleteHidden ? (
        <CardQuickDeleteButton
          targetId={node.id}
          ariaLabel="删除卡片"
          onDelete={() => onDeleteNode(node.id)}
        />
      ) : null}
      {!isExpandedView && !dragging && subtreeChildCount > 0 && onToggleSubtree ? (
        <SubtreeCollapseToggle
          nodeId={node.id}
          childCount={subtreeChildCount}
          descendantCount={subtreeDescendantCount}
          collapsed={subtreeCollapsed}
          hiddenDescendantCount={subtreeHiddenDescendantCount}
          side={subtreeToggleSide}
          onToggle={onToggleSubtree}
        />
      ) : null}
      {!isExpandedView ? (
        <>
          <div className="card__pill" data-card-expand-title="true">
            {isRootTier ? (
              <span
                className="card__root-diamond"
                data-root-badge="true"
                role="img"
                aria-label="根节点"
              >
                ◆
              </span>
            ) : null}
            {streaming ? <span className="card__dot" aria-hidden="true" /> : null}
            <span className="card__pill-title" data-node-title="true">
              {displayTitle}
            </span>
            <span className="card__kind-badge" data-node-kind-badge="true">
              {compactBadgeLabel}
            </span>
            {verifiedSources.length > 0 ? (
              <span
                className="card__source-arrow"
                data-node-source-arrow="true"
                role="img"
                title={`含 ${verifiedSources.length} 篇参考来源`}
                aria-label="附参考来源"
              >
                ↗
              </span>
            ) : hasDetailContent ? (
              <span
                className="card__detail-dot"
                data-node-has-detail-dot="true"
                aria-hidden="true"
              />
            ) : null}
          </div>
          {effectiveTier === "leaf" ? (
            <div className="card__leaf-bar" data-leaf-lod-bar="true" aria-hidden="true">
              <span className="card__leaf-bar-fill" style={{ width: `${leafBarPercent}%` }} />
            </div>
          ) : null}
        </>
      ) : (
        <div className="card__full" data-node-expanded-card="true">
          <div
            className="card__meta table-card__meta"
            data-card-drag-handle="true"
            data-card-expand-title="true"
            onPointerDown={(e) => onDragStart(node.id, e)}
            title="拖动表格卡"
          >
            <span className="card__meta-left">
              {streaming ? <span className="card__dot" aria-hidden="true" /> : null}
              <span>
                {parentTitle ? `${parentTitle} › ` : ""}
                表格 · {metaSummary}
                {streaming ? " · AI 生成中" : ""}
              </span>
            </span>

            <div
              ref={menuWrapRef}
              className="table-card__header-actions"
              data-no-drag="true"
              onPointerDown={(e) => e.stopPropagation()}
            >
              {streaming && !aiBarOpen && onAbortTableStream ? (
                <button
                  type="button"
                  className="card__action-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAbortTableStream(node.id);
                  }}
                >
                  停止
                </button>
              ) : onGenerateTableWithAi ? (
                <button
                  type="button"
                  className="card__action-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpen(false);
                    setAiBarOpen((prev) => !prev);
                  }}
                >
                  AI 生成表格
                </button>
              ) : null}
              <button
                type="button"
                className="card__action-btn card__more-btn"
                aria-label="表格更多操作"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen((prev) => !prev);
                }}
              >
                ···
              </button>

              {menuOpen ? (
                <div
                  className="popover-menu table-card__menu"
                  role="menu"
                  aria-label="表格操作菜单"
                >
                  {onGenerateTableWithAi ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="popover-menu__item"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuOpen(false);
                        setAiBarOpen(true);
                      }}
                    >
                      <span>AI 生成/填充表格</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    className="popover-menu__item"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCopyMarkdown();
                    }}
                  >
                    <span>复制 Markdown</span>
                  </button>
                  {onDeleteNode ? (
                    <>
                      <hr className="popover-menu__sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="popover-menu__item"
                        aria-label="删除表格"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuOpen(false);
                          onDeleteNode(node.id);
                        }}
                      >
                        <span>删除</span>
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          <div className="card__title-row table-card__title-row" data-card-expand-title="true">
            {node.isRoot ? (
              <span
                className="card__root-badge"
                data-root-badge="true"
                role="img"
                aria-label="根节点"
              />
            ) : null}
            {editing ? (
              <UnifiedMarkdownEditor
                value={composedHeaderDoc}
                ariaLabel="表格标题"
                placeholder="未命名表格"
                variant="header"
                autoFocus={
                  pendingFocusTitleRef.current ||
                  pendingHeaderClickCoordsRef.current !== null ||
                  rows.length === 0 ||
                  columns.length === 0
                }
                disabled={streaming}
                initialClickCoords={pendingHeaderClickCoordsRef.current}
                editorHandleRef={headerEditorHandleRef}
                onChange={handleHeaderDocChange}
                onSaveAndExit={handleHeaderSaveAndExit}
                onFocusChange={(focused) => onFocusChange(node.id, focused)}
              />
            ) : (
              <div className="card__header-browse">
                <h4 className="table-card__title" data-table-title="true">
                  {node.title || "未命名表格"}
                </h4>
                {node.table.caption && node.table.caption.trim().length > 0 ? (
                  <p className="card__header-desc table-card__desc">{node.table.caption}</p>
                ) : null}
              </div>
            )}
          </div>

          {aiBarOpen && onGenerateTableWithAi ? (
            <div
              className="table-card__ai-bar"
              data-no-drag="true"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <input
                ref={aiInputRef}
                type="text"
                className="table-card__ai-input"
                aria-label="AI 表格生成提示"
                placeholder="描述你想生成的表格，如：对比 3 种学习策略…"
                value={aiPrompt}
                disabled={streaming}
                onFocus={() => onFocusChange(node.id, true)}
                onBlur={() => onFocusChange(node.id, false)}
                onChange={(e) => setAiPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSubmitAiGenerate();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setAiBarOpen(false);
                    onFocusChange(node.id, false);
                  }
                }}
              />
              {streaming && onAbortTableStream ? (
                <button
                  type="button"
                  className="card__action-btn"
                  onClick={() => onAbortTableStream(node.id)}
                >
                  停止
                </button>
              ) : (
                <button
                  type="button"
                  className="card__action-btn card__action-btn--primary"
                  disabled={aiPrompt.trim().length === 0}
                  onClick={handleSubmitAiGenerate}
                >
                  生成
                </button>
              )}
            </div>
          ) : null}

          {aiError ? (
            <div className="table-card__error-line" role="status">
              {aiError}
            </div>
          ) : null}

          <div
            className={`table-card__scroll-wrap card__expanded-body ${isRowsTruncated ? "is-capped" : ""}`}
            data-card-expanded-body="true"
          >
            <table className="table-card__table">
              <thead>
                <tr>
                  {columns.map((col, colIdx) => (
                    <th
                      key={col.id}
                      className="table-card__th"
                      style={{ textAlign: col.align ?? "left" }}
                      onDoubleClick={(e) => {
                        if (!editing && onEnterEdit) {
                          e.stopPropagation();
                          pendingFocusHeaderIdxRef.current = colIdx;
                          onEnterEdit(node.id);
                        }
                      }}
                    >
                      <div className="table-card__th-inner">
                        <div className="table-card__cell-wrap">
                          <div className="table-card__header-display" aria-hidden="true">
                            {col.label || "\u00a0"}
                          </div>
                          <input
                            type="text"
                            className="table-card__header-input"
                            data-table-header={colIdx}
                            aria-label={`列标题 ${colIdx + 1}`}
                            value={col.label}
                            readOnly={!canEditFields}
                            disabled={streaming}
                            tabIndex={canEditFields ? 0 : -1}
                            onFocus={() => {
                              onFocusChange(node.id, true);
                              onActiveCellChange?.(node.id, { rowIdx: 0, colIdx });
                            }}
                            onBlur={() => onFocusChange(node.id, false)}
                            onKeyDown={(e) => {
                              if (!editing || streaming || isImeComposingEvent(e)) return;
                              if (e.key === "Escape") {
                                e.stopPropagation();
                                onFocusChange(node.id, false);
                                e.currentTarget.blur();
                                onExitEdit?.(node.id);
                              } else if ((e.metaKey || e.ctrlKey) && e.key === "Backspace") {
                                e.preventDefault();
                                e.stopPropagation();
                                if (columns.length > 1) {
                                  pendingFocusHeaderIdxRef.current = Math.max(
                                    0,
                                    Math.min(colIdx, columns.length - 2),
                                  );
                                }
                                handleDeleteColumn(col.id);
                              }
                            }}
                            onChange={(e) => handleUpdateHeader(col.id, e.target.value)}
                          />
                        </div>
                        {editing ? (
                          <span className="table-card__col-controls" data-no-drag="true">
                            <button
                              type="button"
                              className="table-card__add-btn"
                              aria-label={`在第 ${colIdx + 1} 列后插入列`}
                              title="插入列"
                              disabled={streaming || atMaxColumns}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleInsertColumnAt(colIdx + 1);
                              }}
                            >
                              +
                            </button>
                            {columns.length > 1 ? (
                              <button
                                type="button"
                                className="table-card__del-btn"
                                aria-label={`删除列 ${col.label || colIdx + 1}`}
                                title="删除列"
                                disabled={streaming}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteColumn(col.id);
                                }}
                              >
                                ×
                              </button>
                            ) : null}
                          </span>
                        ) : null}
                      </div>
                    </th>
                  ))}
                  {editing ? <th className="table-card__th-actions" /> : null}
                </tr>
              </thead>
              <tbody>
                {displayedRows.map((row, rowIdx) => (
                  <tr key={row.id} className="table-card__tr">
                    {columns.map((col, colIdx) => {
                      const cellValue = readOwnCell(row, col.id);
                      return (
                        <td
                          key={col.id}
                          className="table-card__td"
                          style={{ textAlign: col.align ?? "left" }}
                          onDoubleClick={(e) => {
                            if (!editing && onEnterEdit) {
                              e.stopPropagation();
                              pendingFocusCellRef.current = { rowIdx, colIdx };
                              onEnterEdit(node.id);
                            }
                          }}
                        >
                          <div className="table-card__cell-wrap">
                            <div className="table-card__cell-display" aria-hidden="true">
                              {cellValue ? `${cellValue}\u200b` : "\u00a0"}
                            </div>
                            <textarea
                              rows={1}
                              className="table-card__cell-input"
                              data-table-cell={`${rowIdx}:${colIdx}`}
                              aria-label={`第 ${rowIdx + 1} 行第 ${colIdx + 1} 列`}
                              value={cellValue}
                              readOnly={!canEditFields}
                              disabled={streaming}
                              tabIndex={canEditFields ? 0 : -1}
                              onFocus={() => {
                                onFocusChange(node.id, true);
                                onActiveCellChange?.(node.id, { rowIdx, colIdx });
                              }}
                              onBlur={() => onFocusChange(node.id, false)}
                              onKeyDown={(e) => handleCellKeyDown(e, rowIdx, colIdx)}
                              onChange={(e) => handleUpdateCell(row.id, col.id, e.target.value)}
                            />
                          </div>
                        </td>
                      );
                    })}
                    {editing ? (
                      <td className="table-card__td-actions" data-no-drag="true">
                        <span className="table-card__row-controls">
                          <button
                            type="button"
                            className="table-card__add-btn"
                            aria-label={`在第 ${rowIdx + 1} 行后插入行`}
                            title="插入行"
                            disabled={streaming || atMaxRows}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleInsertRowAt(rowIdx + 1, 0);
                            }}
                          >
                            +
                          </button>
                          <button
                            type="button"
                            className="table-card__del-btn"
                            aria-label={`删除第 ${rowIdx + 1} 行`}
                            title="删除行"
                            disabled={streaming}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteRow(row.id);
                            }}
                          >
                            ×
                          </button>
                        </span>
                      </td>
                    ) : null}
                  </tr>
                ))}
                {streaming ? (
                  <tr className="table-card__skeleton-row">
                    {columns.map((col) => (
                      <td key={`skel-${col.id}`} className="table-card__td">
                        <i className="table-card__skeleton-bar" />
                      </td>
                    ))}
                    {editing ? <td className="table-card__td-actions" /> : null}
                  </tr>
                ) : null}
              </tbody>
            </table>
            {isRowsTruncated ? <div className="card__body-fade" aria-hidden="true" /> : null}
          </div>

          {editing ? (
            <div
              className="table-card__edit-footer"
              data-no-drag="true"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="card__action-btn"
                disabled={streaming || atMaxRows}
                onClick={() => handleInsertRowAt(rows.length, 0)}
              >
                + 行
              </button>
              <button
                type="button"
                className="card__action-btn"
                disabled={streaming || atMaxColumns}
                onClick={() => handleInsertColumnAt(columns.length)}
              >
                + 列
              </button>
              {boundsNotice ? (
                <span className="table-card__bounds-note" role="status">
                  {boundsNotice}
                </span>
              ) : null}
            </div>
          ) : null}
          {!editing && verifiedSources.length > 0 ? (
            <SourceCitationList
              sources={verifiedSources}
              variant="compact"
              className="card__expanded-sources"
              onOpenUrl={onOpenExternalUrl ? (url) => onOpenExternalUrl(url) : undefined}
              onViewAll={openSidebarHandler ? () => openSidebarHandler(node.id) : undefined}
            />
          ) : null}
          {!editing && (openSidebarHandler || (subtreeChildCount > 0 && onToggleSubtree)) ? (
            <div
              className="card__expanded-actions"
              data-no-drag="true"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="card__expanded-actions-group">
                {subtreeChildCount > 0 && onToggleSubtree ? (
                  <button
                    type="button"
                    className="card__expanded-action-btn card__expanded-action-btn--subtree"
                    data-expanded-subtree-toggle={node.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSubtree(node.id);
                    }}
                  >
                    {subtreeCollapsed
                      ? `展开分支 · ${subtreeDescendantCount > 0 ? subtreeDescendantCount : subtreeHiddenDescendantCount > 0 ? subtreeHiddenDescendantCount : subtreeChildCount}`
                      : `收起分支 · ${subtreeDescendantCount > 0 ? subtreeDescendantCount : subtreeChildCount}`}
                  </button>
                ) : null}
              </div>
              {openSidebarHandler ? (
                <button
                  type="button"
                  className="card__expanded-action-btn"
                  data-open-in-sidebar-btn={node.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    openSidebarHandler(node.id);
                  }}
                >
                  在侧栏打开
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </article>
  );
});
