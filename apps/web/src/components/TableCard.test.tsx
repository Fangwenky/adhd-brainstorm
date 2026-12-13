import {
  createTableNode as createSharedTableNode,
  isTableData,
  isValidTableJson,
  resolveTheme,
  TABLE_BOUNDS,
  type TableData,
  type TableNode,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Canvas2DRenderer } from "../canvas/canvasRenderer.js";
import { computeLodMetrics } from "../canvas/lod.js";
import { TableCard } from "./TableCard.js";

afterEach(() => {
  cleanup();
});

function createTableNode(overrides: Partial<TableNode> = {}): TableNode {
  return createSharedTableNode({
    id: "tbl-1",
    workspaceId: "ws-1",
    title: "方案对比",
    content: "| 维度 | 方案 A |\n| --- | --- |\n| 延迟 | 低 |",
    x: 120,
    y: 160,
    width: 440,
    createdAt: 1000,
    updatedAt: 1000,
    table: {
      columns: [
        { id: "col-1", label: "维度" },
        { id: "col-2", label: "方案 A" },
      ],
      rows: [
        { id: "row-1", cells: { "col-1": "延迟", "col-2": "低" } },
        { id: "row-2", cells: { "col-1": "成本", "col-2": "可控" } },
      ],
    },
    ...overrides,
  });
}

function StatefulTableHarness({
  initialNode,
  editing = true,
  onUpdateSpy,
  onGenerateSpy,
}: {
  initialNode: TableNode;
  editing?: boolean;
  onUpdateSpy?: (patch: { title?: string; table?: TableData }) => void;
  onGenerateSpy?: (nodeId: string, prompt: string) => void;
}) {
  const [node, setNode] = useState<TableNode>(initialNode);
  return (
    <TableCard
      node={node}
      selected
      editing={editing}
      dragging={false}
      onSelect={vi.fn()}
      onHoverChange={vi.fn()}
      onFocusChange={vi.fn()}
      onDragStart={vi.fn()}
      onUpdateTable={(_id, patch) => {
        onUpdateSpy?.(patch);
        setNode((prev) => ({
          ...prev,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.table !== undefined ? { table: patch.table } : {}),
        }));
      }}
      onGenerateTableWithAi={onGenerateSpy}
      onRegisterElement={vi.fn()}
    />
  );
}

describe("TableCard (v0.2-M3)", () => {
  it("supports inline title/header/cell editing, Tab/Shift+Tab/Enter navigation, and last-row Enter auto-append", () => {
    const updates: Array<{ title?: string; table?: TableData }> = [];
    render(
      <StatefulTableHarness
        initialNode={createTableNode({ isRoot: true })}
        editing
        onUpdateSpy={(p) => updates.push(p)}
      />,
    );

    // 7px root diamond badge present when isRoot === true
    expect(document.querySelector('[data-root-badge="true"]')).toBeTruthy();

    // Inline title edit
    const titleInput = screen.getByLabelText("表格标题") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "架构选型矩阵" } });
    expect(titleInput.value).toBe("架构选型矩阵");

    // Inline header & cell edit
    const header2 = screen.getByLabelText("列标题 2") as HTMLInputElement;
    fireEvent.change(header2, { target: { value: "方案 B" } });
    expect(header2.value).toBe("方案 B");

    const c00 = screen.getByLabelText("第 1 行第 1 列") as HTMLInputElement;
    const c01 = screen.getByLabelText("第 1 行第 2 列") as HTMLInputElement;
    const c10 = screen.getByLabelText("第 2 行第 1 列") as HTMLInputElement;
    const c11 = screen.getByLabelText("第 2 行第 2 列") as HTMLInputElement;

    c00.focus();
    fireEvent.change(c00, { target: { value: "P99 延迟" } });
    expect(c00.value).toBe("P99 延迟");

    // Tab moves forward across cells, Shift+Tab moves back
    fireEvent.keyDown(c00, { key: "Tab" });
    expect(document.activeElement).toBe(c01);

    fireEvent.keyDown(c01, { key: "Tab" });
    expect(document.activeElement).toBe(c10);

    fireEvent.keyDown(c10, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(c01);

    // Enter moves down to next row same column
    fireEvent.keyDown(c01, { key: "Enter" });
    expect(document.activeElement).toBe(c11);

    // IME composing Enter MUST NOT append a row or move focus
    fireEvent.keyDown(c11, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(screen.queryByLabelText("第 3 行第 2 列")).toBeNull();

    // Real Enter on last row auto-appends a new row and focuses the same column
    fireEvent.keyDown(c11, { key: "Enter" });
    const c21 = screen.getByLabelText("第 3 行第 2 列");
    expect(c21).toBeTruthy();
    expect(document.activeElement).toBe(c21);

    const lastTableUpdate = updates.filter((u) => u.table).at(-1)?.table;
    expect(lastTableUpdate && isTableData(lastTableUpdate)).toBe(true);
    expect(lastTableUpdate?.rows).toHaveLength(3);
  });

  it("reads cells safely with Object.hasOwn and strips deleted column IDs from every row (0 orphan keys)", () => {
    // 1. Prototype-name column IDs never leak Object.prototype methods via Object.hasOwn reads
    const protoNode: TableNode = {
      ...createTableNode(),
      table: {
        columns: [{ id: "toString", label: "原型名列" }],
        rows: [{ id: "r-proto", cells: {} }],
      },
    };
    const { unmount } = render(<StatefulTableHarness initialNode={protoNode} editing />);
    expect((screen.getByLabelText("第 1 行第 1 列") as HTMLInputElement).value).toBe("");
    unmount();

    // 2. Deleting a column strips its colId (and any stray orphan keys) from every row and passes isTableData
    const updates: TableData[] = [];
    const multiColNode = createTableNode({
      table: {
        columns: [
          { id: "col-keep", label: "保留列" },
          { id: "col-drop", label: "待删列" },
        ],
        rows: [
          {
            id: "r1",
            cells: { "col-keep": "保留值 1", "col-drop": "旧值" },
          },
          {
            id: "r2",
            cells: { "col-keep": "保留值 2", "col-drop": "待清理" },
          },
        ],
      },
    });

    render(
      <StatefulTableHarness
        initialNode={multiColNode}
        editing
        onUpdateSpy={(p) => {
          if (p.table) updates.push(p.table);
        }}
      />,
    );

    // Delete column "待删列"
    fireEvent.click(screen.getByLabelText("删除列 待删列"));
    const latest = updates.at(-1);
    expect(latest).toBeTruthy();
    expect(latest && isTableData(latest)).toBe(true);
    expect(latest?.columns.map((c) => c.id)).toEqual(["col-keep"]);
    for (const row of latest?.rows ?? []) {
      expect(Object.hasOwn(row.cells, "col-drop")).toBe(false);
      expect(Object.keys(row.cells)).toEqual(["col-keep"]);
    }
  });

  it("enforces TABLE_BOUNDS (20 columns × 200 rows) and exposes AI table generation & `···` menu", () => {
    const onGenerate = vi.fn();
    const maxCols = Array.from({ length: TABLE_BOUNDS.maxColumns }, (_, idx) => ({
      id: `c-${idx}`,
      label: `C${idx + 1}`,
    }));
    const fullColNode = createTableNode({
      table: {
        columns: maxCols,
        rows: [{ id: "r-0", cells: Object.fromEntries(maxCols.map((c) => [c.id, ""])) }],
      },
    });

    render(<StatefulTableHarness initialNode={fullColNode} editing onGenerateSpy={onGenerate} />);

    const addColFooterBtn = screen.getByRole("button", { name: "+ 列" }) as HTMLButtonElement;
    expect(addColFooterBtn.disabled).toBe(true);

    // Open `···` menu -> card gets `.has-menu-open`
    const moreBtn = screen.getByLabelText("表格更多操作");
    fireEvent.click(moreBtn);
    const article = moreBtn.closest("article");
    expect(article?.classList.contains("has-menu-open")).toBe(true);

    // Open AI generation bar from menu & submit prompt
    fireEvent.click(screen.getByRole("menuitem", { name: "AI 生成/填充表格" }));
    const promptInput = screen.getByLabelText("AI 表格生成提示");
    fireEvent.change(promptInput, { target: { value: "对比 3 种番茄钟节奏" } });
    fireEvent.keyDown(promptInput, { key: "Enter" });
    expect(onGenerate).toHaveBeenCalledWith("tbl-1", "对比 3 种番茄钟节奏");
  });

  it("renders Far-LOD `⊞` symbol (stroked square + cross, no solid ink fill) and root outer ring in Canvas2DRenderer", () => {
    const calls: string[] = [];
    const mockCtx = {
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(() => calls.push("beginPath")),
      moveTo: vi.fn(() => calls.push("moveTo")),
      lineTo: vi.fn(() => calls.push("lineTo")),
      quadraticCurveTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      roundRect: vi.fn(() => calls.push("roundRect")),
      closePath: vi.fn(),
      arc: vi.fn(() => calls.push("arc")),
      fill: vi.fn(() => calls.push("fill")),
      stroke: vi.fn(() => calls.push("stroke")),
      setLineDash: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "round",
      lineDashOffset: 0,
    } as unknown as CanvasRenderingContext2D;

    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(mockCtx);

    const renderer = new Canvas2DRenderer(canvas, resolveTheme("paper"));
    renderer.resize(1000, 700, 1);

    const tableNode = createTableNode({ isRoot: true });
    const farZoom = 0.15;
    const lod = computeLodMetrics(farZoom);
    expect(lod.farProgress).toBeGreaterThan(0);
    expect(lod.morphProgress).toBeGreaterThan(0.5);

    renderer.renderWorkspace({
      nowSec: 1,
      nowMs: 1000,
      camera: { x: 0, y: 0, zoom: farZoom, vx: 0, vy: 0 },
      lod,
      nodes: [
        {
          node: tableNode,
          height: 220,
          offsetX: 0,
          offsetY: 0,
          textLength: 48,
          streaming: false,
        },
      ],
      edges: [],
      routedEdges: [],
      hoveredEdgeId: null,
      selectedEdgeId: null,
      highlightedEdgeTargetId: null,
      bornAtMsByEdgeId: new Map(),
      fadingEdges: [],
      rubberBand: null,
      reducedMotion: true,
    });

    // ⊞ draws: 1 paper fill for square background (NOT 2 fills like ai_branch),
    // 1 stroke for outer square + 2 moveTo/lineTo cross segments + 1 stroke for cross,
    // + 1 arc & stroke for root outer ring.
    expect(mockCtx.fill).toHaveBeenCalledTimes(1);
    expect(mockCtx.moveTo).toHaveBeenCalledTimes(2);
    expect(mockCtx.lineTo).toHaveBeenCalledTimes(2);
    expect(mockCtx.arc).toHaveBeenCalledTimes(1);
    expect(mockCtx.stroke).toHaveBeenCalledTimes(3);

    // [PR13 R2 P2-7] Far-LOD table root halo radius MUST be Math.ceil(r * Math.SQRT2) + 4
    const arcCall = (mockCtx.arc as ReturnType<typeof vi.fn>).mock.calls[0];
    const baseRadius = Math.max(6, Math.min(15, 4 + Math.sqrt(Math.max(16, 48)) / 2.2));
    expect(arcCall?.[2]).toBe(Math.ceil(baseRadius * Math.SQRT2) + 4);
  });

  it("[PR13 R2 P0-1] rejects manual TableCard edits exceeding 256 KiB UTF-8 with inline notice without mutating state", () => {
    // Build a valid table sitting right below 256 KiB (~255 KiB UTF-8) using 140 rows × 1 col of 1800 ASCII chars
    const cols = [{ id: "c1", label: "内容" }];
    const rows = Array.from({ length: 144 }, (_, idx) => ({
      id: `r-${idx}`,
      cells: { c1: "a".repeat(1800) },
    }));
    // Trim until just under 256 KiB
    while (!isValidTableJson(JSON.stringify({ columns: cols, rows })) && rows.length > 1) {
      rows.pop();
    }
    expect(isValidTableJson(JSON.stringify({ columns: cols, rows }))).toBe(true);

    const onUpdateTable = vi.fn();
    const bigNode = createTableNode({
      table: { columns: cols, rows },
    });

    render(
      <TableCard
        node={bigNode}
        selected
        editing
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateTable={onUpdateTable}
        onRegisterElement={vi.fn()}
      />,
    );

    // Editing cell 0 with 2000 multi-byte CJK chars (6000 UTF-8 bytes) pushes total past 256 KiB!
    const firstCell = screen.getByLabelText("第 1 行第 1 列") as HTMLInputElement;
    fireEvent.change(firstCell, { target: { value: "中".repeat(2000) } });

    expect(onUpdateTable).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("256 KiB");
  });

  it("[PR13 R2 P1-11 & P1-12] locks TableCard inputs & row/col buttons while streaming and displays inline aiError", () => {
    const onUpdateTable = vi.fn();
    render(
      <TableCard
        node={createTableNode()}
        selected
        editing
        streaming
        aiError="AI 输出未能解析为有效表格，已保留原表格内容"
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateTable={onUpdateTable}
        onAbortTableStream={vi.fn()}
        onRegisterElement={vi.fn()}
      />,
    );

    expect((screen.getByLabelText("表格标题") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("列标题 1") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("第 1 行第 1 列") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "+ 行" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "+ 列" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("保留原表格");

    fireEvent.change(screen.getByLabelText("第 1 行第 1 列"), { target: { value: "竞态写入" } });
    expect(onUpdateTable).not.toHaveBeenCalled();
  });

  it("[PR13 R2 P1-13 & P2-5] sets browse-mode tabIndex=-1, ignores browse keydown, supports ⌘⌫/Ctrl+Backspace row & col delete, dblclick header/0-row table, auto-focus (0,0), and wraps td-actions in inner span", () => {
    // 1. Browse mode: tabIndex=-1 on inputs, Enter/Tab does not mutate, dblclick header & 0-row table enters edit
    const onEnterEdit = vi.fn();
    const onUpdateTable = vi.fn();
    const emptyRowNode = createTableNode({
      table: {
        columns: [
          { id: "col-1", label: "列 1" },
          { id: "col-2", label: "列 2" },
        ],
        rows: [],
      },
    });
    const { unmount } = render(
      <TableCard
        node={emptyRowNode}
        selected={false}
        editing={false}
        dragging={false}
        onSelect={vi.fn()}
        onEnterEdit={onEnterEdit}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateTable={onUpdateTable}
        onRegisterElement={vi.fn()}
      />,
    );

    // Browse mode renders static unified H1 title heading (no focusable title input) and tabIndex=-1 on column headers
    expect(screen.queryByLabelText("表格标题")).toBeNull();
    expect(document.querySelector('[data-table-title="true"]')?.textContent).toBe("方案对比");
    expect((screen.getByLabelText("列标题 1") as HTMLInputElement).tabIndex).toBe(-1);

    // Double-clicking a column header <th> enters editing
    const th1 = screen.getByLabelText("列标题 1").closest("th") as HTMLElement;
    fireEvent.doubleClick(th1);
    expect(onEnterEdit).toHaveBeenCalledTimes(1);

    // Double-clicking a 0-row empty table article enters editing
    const article = th1.closest("article") as HTMLElement;
    fireEvent.doubleClick(article);
    expect(onEnterEdit).toHaveBeenCalledTimes(2);
    unmount();

    // 2. Entering editing auto-focuses top-left (0, 0) cell, wraps row actions in inner span, and supports ⌘⌫ / Ctrl+Backspace
    const updates: TableData[] = [];
    render(
      <StatefulTableHarness
        initialNode={createTableNode()}
        editing
        onUpdateSpy={(p) => {
          if (p.table) updates.push(p.table);
        }}
      />,
    );

    const c00 = screen.getByLabelText("第 1 行第 1 列") as HTMLInputElement;
    expect(document.activeElement).toBe(c00);
    expect(c00.tabIndex).toBe(0);
    // P2-5: .table-card__td-actions contains inner .table-card__row-controls span
    expect(
      document.querySelector(".table-card__td-actions > .table-card__row-controls"),
    ).toBeTruthy();

    // ⌘⌫ inside row 1 deletes row 1
    fireEvent.keyDown(c00, { key: "Backspace", metaKey: true });
    expect(updates.at(-1)?.rows).toHaveLength(1);

    // Ctrl+Backspace inside column 2 header deletes column 2 with 0 orphan keys
    const header2 = screen.getByLabelText("列标题 2") as HTMLInputElement;
    fireEvent.keyDown(header2, { key: "Backspace", ctrlKey: true });
    const afterColDel = updates.at(-1);
    expect(afterColDel?.columns).toHaveLength(1);
    expect(afterColDel && isTableData(afterColDel)).toBe(true);
    for (const row of afterColDel?.rows ?? []) {
      expect(Object.keys(row.cells)).toEqual(["col-1"]);
    }

    // Ctrl+Backspace on last remaining column preserves minimum 1 column
    const header1 = screen.getByLabelText("列标题 1") as HTMLInputElement;
    const countBeforeLastColDel = updates.length;
    fireEvent.keyDown(header1, { key: "Backspace", ctrlKey: true });
    expect(updates.length).toBe(countBeforeLastColDel);
  });
});
