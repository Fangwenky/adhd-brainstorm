import {
  createTableNode as createSharedTableNode,
  isTableData,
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
  });
});
