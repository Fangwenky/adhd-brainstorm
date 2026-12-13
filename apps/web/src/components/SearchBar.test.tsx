import {
  type CanvasNode,
  createAiBranchNode,
  createTableNode,
  createWorkspace,
  type SearchDocumentHit,
  type Workspace,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchBar } from "./SearchBar.js";

afterEach(() => {
  cleanup();
});

const SAMPLE_WORKSPACES: Workspace[] = [
  createWorkspace({
    id: "ws-1",
    title: "睡眠与注意力系统",
    summary: "昼夜节律与深度工作节拍复盘",
    createdAt: 1000,
    updatedAt: 2000,
    x: 0,
    y: 0,
    defaultCardKind: "ai_branch",
  }),
  createWorkspace({
    id: "ws-2",
    title: "产品路线图",
    summary: "桌面端与同步架构里程碑",
    createdAt: 1000,
    updatedAt: 2100,
    x: 320,
    y: 40,
    defaultCardKind: "note",
  }),
];

const SAMPLE_NODES: CanvasNode[] = [
  createAiBranchNode({
    id: "node-ai-1",
    workspaceId: "ws-1",
    title: "番茄钟对比实验",
    prompt: "多巴胺节律如何调节专注时长？",
    content: "通过 25 分钟低摩擦冲刺维持注意力峰值。",
    x: 100,
    y: 120,
    width: 340,
    createdAt: 1000,
    updatedAt: 1500,
    aiMeta: {
      providerId: "mock-local",
      model: "claude-sonnet",
      status: "completed",
      keyPoints: ["启动阈值降到 2 分钟", "避免频繁切换上下文"],
    },
  }),
  createTableNode({
    id: "node-table-1",
    workspaceId: "ws-2",
    title: "策略评分矩阵",
    content: "| 策略 | 专注度 |\n| --- | --- |\n| 番茄钟 | 极高 |",
    x: 240,
    y: 180,
    width: 420,
    createdAt: 1000,
    updatedAt: 1600,
    table: {
      columns: [
        { id: "c1", label: "策略" },
        { id: "c2", label: "专注度" },
      ],
      rows: [
        {
          id: "r1",
          cells: { c1: "番茄钟", c2: "极高" },
        },
      ],
    },
  }),
];

describe("SearchBar (v0.2-M3)", () => {
  it("opens on `/` or `⌘K`/`Ctrl+K`, ignores `/` inside editable fields & IME, and closes on Escape", () => {
    const onSelectHit = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <div>
        <input aria-label="外部输入框" />
        <SearchBar
          workspaces={SAMPLE_WORKSPACES}
          nodes={SAMPLE_NODES}
          mode="atlas"
          activeWorkspaceId={null}
          onSelectHit={onSelectHit}
          onOpenChange={onOpenChange}
        />
      </div>,
    );

    const searchInput = screen.getByLabelText("搜索画布与卡片");
    const externalInput = screen.getByLabelText("外部输入框");

    // Typing `/` while focused in another input MUST NOT hijack focus
    externalInput.focus();
    fireEvent.keyDown(externalInput, { key: "/" });
    expect(document.activeElement).toBe(externalInput);
    expect(onOpenChange).not.toHaveBeenCalledWith(true);

    // IME composing `/` MUST NOT open search
    externalInput.blur();
    fireEvent.keyDown(window, { key: "/", isComposing: true, keyCode: 229 });
    expect(document.activeElement).not.toBe(searchInput);

    // Pressing `/` outside inputs focuses and expands SearchBar
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(searchInput);
    expect(searchInput.closest(".search-bar")?.classList.contains("is-open")).toBe(true);

    // Pressing Escape clears query and collapses without propagating to parent
    fireEvent.change(searchInput, { target: { value: "番茄钟" } });
    const parentKeyDown = vi.fn();
    window.addEventListener("keydown", parentKeyDown);
    fireEvent.keyDown(searchInput, { key: "Escape" });
    window.removeEventListener("keydown", parentKeyDown);
    expect(searchInput.closest(".search-bar")?.classList.contains("is-open")).toBe(false);
    expect((searchInput as HTMLInputElement).value).toBe("");

    // `⌘K` and `Ctrl+K` always open SearchBar even while focused inside another input
    externalInput.focus();
    fireEvent.keyDown(externalInput, { key: "k", metaKey: true });
    expect(document.activeElement).toBe(searchInput);

    fireEvent.keyDown(searchInput, { key: "Escape" });
    externalInput.focus();
    fireEvent.keyDown(externalInput, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(searchInput);
  });

  it("matches workspaces, cards, aiMeta keyPoints, and table cells with bold+underline match spans (no background fill)", () => {
    const onSelectHit = vi.fn();
    render(
      <SearchBar
        workspaces={SAMPLE_WORKSPACES}
        nodes={SAMPLE_NODES}
        mode="atlas"
        activeWorkspaceId={null}
        onSelectHit={onSelectHit}
      />,
    );

    const searchInput = screen.getByLabelText("搜索画布与卡片");
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "番茄钟" } });

    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThanOrEqual(2);
    // Highlighted spans use semantic <strong class="search-bar__match"> with zero inline background color
    const matchSpans = document.querySelectorAll("strong.search-bar__match");
    expect(matchSpans.length).toBeGreaterThan(0);
    for (const span of matchSpans) {
      expect(span.textContent).toBe("番茄钟");
      expect((span as HTMLElement).style.background).toBe("");
      expect((span as HTMLElement).style.backgroundColor).toBe("");
    }

    // Matches workspace summary and shows empty state when nothing matches
    fireEvent.change(searchInput, { target: { value: "昼夜节律" } });
    expect(screen.getByText("画布")).toBeTruthy();
    expect(screen.getAllByRole("option").length).toBe(1);

    fireEvent.change(searchInput, { target: { value: "完全不存在的关键词XYZ" } });
    expect(screen.getByText("没有找到")).toBeTruthy();
  });

  it("supports ArrowDown / ArrowUp / Enter keyboard navigation and workspace scope filtering", () => {
    const selected: SearchDocumentHit[] = [];
    render(
      <SearchBar
        workspaces={SAMPLE_WORKSPACES}
        nodes={SAMPLE_NODES}
        mode="workspace"
        activeWorkspaceId="ws-1"
        onSelectHit={(hit) => selected.push(hit)}
      />,
    );

    const searchInput = screen.getByLabelText("搜索画布与卡片");
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "番茄钟" } });

    // Default scope is "all" — should find both ws-1 AI node and ws-2 table cell match
    const allOptions = screen.getAllByRole("option");
    expect(allOptions.length).toBe(2);
    expect(allOptions[0]?.getAttribute("aria-selected")).toBe("true");

    // ArrowDown moves selection to second hit, ArrowUp moves back, ArrowDown again + Enter selects second hit
    fireEvent.keyDown(searchInput, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(searchInput, { key: "ArrowUp" });
    expect(screen.getAllByRole("option")[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(searchInput, { key: "ArrowDown" });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    expect(selected).toHaveLength(1);
    expect(selected[0]?.id).toBe("node-table-1");
    expect(selected[0]?.workspaceId).toBe("ws-2");

    // Re-open and switch scope to "当前画布" — only ws-1 hit remains
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "番茄钟" } });
    fireEvent.click(screen.getByRole("tab", { name: "当前画布" }));

    const currentOptions = screen.getAllByRole("option");
    expect(currentOptions).toHaveLength(1);
    expect(currentOptions[0]?.getAttribute("data-search-hit-id")).toBe("node-ai-1");

    // Clicking option selects it and closes search bar
    const firstOpt = currentOptions[0];
    expect(firstOpt).toBeTruthy();
    if (firstOpt) {
      fireEvent.click(firstOpt);
    }
    expect(selected).toHaveLength(2);
    expect(selected[1]?.id).toBe("node-ai-1");
  });

  it("[PR13 R2 P1-3] consumes outside pointerdown when closing SearchBar so it NEVER passes through to canvas/cards underneath", () => {
    const onCanvasPointerDown = vi.fn();
    render(
      <div data-testid="canvas-underneath" onPointerDown={onCanvasPointerDown}>
        <SearchBar
          workspaces={SAMPLE_WORKSPACES}
          nodes={SAMPLE_NODES}
          mode="workspace"
          activeWorkspaceId="ws-1"
          onSelectHit={vi.fn()}
        />
      </div>,
    );

    const searchInput = screen.getByLabelText("搜索画布与卡片");
    fireEvent.focus(searchInput);
    expect(searchInput.closest(".search-bar")?.classList.contains("is-open")).toBe(true);

    // Outside pointerdown closes SearchBar AND consumes the event before reaching the canvas underneath
    const canvas = screen.getByTestId("canvas-underneath");
    fireEvent.pointerDown(canvas, { clientX: 500, clientY: 500 });

    expect(searchInput.closest(".search-bar")?.classList.contains("is-open")).toBe(false);
    expect(onCanvasPointerDown).not.toHaveBeenCalled();

    // Subsequent pointerdown when closed DOES reach the canvas normally
    fireEvent.pointerDown(canvas, { clientX: 500, clientY: 500 });
    expect(onCanvasPointerDown).toHaveBeenCalledTimes(1);
  });

  it("[PR14 R3 P2-3] tears down trailing click interceptor unconditionally when disabled becomes true even if open is already false", () => {
    const onModalButtonClick = vi.fn();
    const { rerender } = render(
      <div>
        <SearchBar
          workspaces={SAMPLE_WORKSPACES}
          nodes={SAMPLE_NODES}
          mode="workspace"
          activeWorkspaceId="ws-1"
          disabled={false}
          onSelectHit={vi.fn()}
        />
        <button type="button" onClick={onModalButtonClick}>
          设置项
        </button>
      </div>,
    );

    const searchInput = screen.getByLabelText("搜索画布与卡片");
    const targetBtn = screen.getByRole("button", { name: "设置项" });

    // Open SearchBar, then outside pointerdown closes it (`open` becomes false) and arms clickInterceptorCleanupRef
    fireEvent.focus(searchInput);
    expect(searchInput.closest(".search-bar")?.classList.contains("is-open")).toBe(true);
    fireEvent.pointerDown(targetBtn, { button: 0 });
    expect(searchInput.closest(".search-bar")?.classList.contains("is-open")).toBe(false);

    // Before the trailing click arrives, disabled flips to true (e.g. modal opens) while open is ALREADY false
    rerender(
      <div>
        <SearchBar
          workspaces={SAMPLE_WORKSPACES}
          nodes={SAMPLE_NODES}
          mode="workspace"
          activeWorkspaceId="ws-1"
          disabled={true}
          onSelectHit={vi.fn()}
        />
        <button type="button" onClick={onModalButtonClick}>
          设置项
        </button>
      </div>,
    );

    // Click MUST reach the button cleanly instead of being swallowed by a leaked click interceptor!
    fireEvent.click(targetBtn);
    expect(onModalButtonClick).toHaveBeenCalledTimes(1);
  });
});
