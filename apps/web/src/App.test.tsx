import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";

function mockBrowserSelection(targetNode: Node, text: string) {
  const range = {
    commonAncestorContainer: targetNode,
    getBoundingClientRect: () => ({
      left: 200,
      top: 180,
      right: 340,
      bottom: 200,
      width: 140,
      height: 20,
      x: 200,
      y: 180,
      toJSON: () => ({}),
    }),
  } as unknown as Range;

  const selection = {
    rangeCount: 1,
    isCollapsed: false,
    toString: () => text,
    getRangeAt: () => range,
    removeAllRanges: vi.fn(),
  } as unknown as Selection;

  vi.spyOn(window, "getSelection").mockReturnValue(selection);
  return selection;
}

function walkFiles(dir: string): string[] {
  const entries = readdirSync(dir);
  const results: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState({}, "", "/");
  document.documentElement.dataset.theme = "paper";
  // JSDOM does not implement Canvas 2D context natively; return null cleanly so Canvas2DRenderer no-ops.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Phase 0 Spatial Prototype UI behaviors", () => {
  it("hides ?lab=1 tuning panel by default and reveals it when ?lab=1 is set", () => {
    const { unmount } = render(<App />);
    expect(screen.queryByRole("complementary", { name: "手感实验调参面板" })).toBeNull();
    unmount();

    window.history.replaceState({}, "", "/?lab=1");
    render(<App />);
    expect(screen.getByRole("complementary", { name: "手感实验调参面板" })).toBeTruthy();
  });

  it("toggles Paper Light and Starfield Dark themes cleanly via document data-theme", () => {
    render(<App />);
    expect(document.documentElement.dataset.theme).toBe("paper");

    const toggleBtn = screen.getByRole("button", { name: "纸白 / 星图" });
    fireEvent.click(toggleBtn);
    expect(document.documentElement.dataset.theme).toBe("star");

    fireEvent.click(screen.getByRole("button", { name: "星图 / 纸白" }));
    expect(document.documentElement.dataset.theme).toBe("paper");
  });

  it("creates a new topic node in the Atlas macro overview", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "+ 新主题" }));
    const input = screen.getByRole("textbox", { name: "新主题名称" });
    fireEvent.change(input, { target: { value: "具身认知实验" } });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));

    expect(screen.getByRole("treeitem", { name: "具身认知实验" })).toBeTruthy();
  });

  it("reveals floating selection bar on AI card text selection and spawns linked branch, new question, and todo task", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);

    const cardBody = document.querySelector('[data-card-body-id="A"]');
    expect(cardBody).toBeTruthy();
    const paragraph = cardBody?.querySelector("p");
    expect(paragraph).toBeTruthy();

    // 1. Select text -> floating bar appears after 120ms -> click "追问分支"
    mockBrowserSelection(paragraph as Node, "启动阈值");
    fireEvent.mouseUp(paragraph as Node);
    act(() => {
      vi.advanceTimersByTime(140);
    });

    const toolbar = screen.getByRole("toolbar", { name: "划词操作" });
    expect(toolbar).toBeTruthy();
    const branchBtn = screen.getByRole("button", { name: /追问分支/ });
    const newBtn = screen.getByRole("button", { name: /另开问题/ });
    const todoBtn = screen.getByRole("button", { name: /转待办/ });
    expect(branchBtn).toBeTruthy();
    expect(newBtn).toBeTruthy();
    expect(todoBtn).toBeTruthy();

    const aiCardsBefore = document.querySelectorAll('[data-node-kind="ai_branch"]').length;
    fireEvent.click(branchBtn);

    const aiCardsAfterBranch = document.querySelectorAll('[data-node-kind="ai_branch"]').length;
    expect(aiCardsAfterBranch).toBe(aiCardsBefore + 1);
    expect(screen.getByText(/↳ “启动阈值”/)).toBeTruthy();

    // 2. Select text -> click "另开问题" spawns an independent AI branch
    mockBrowserSelection(paragraph as Node, "新奇事物");
    fireEvent.mouseUp(paragraph as Node);
    act(() => {
      vi.advanceTimersByTime(140);
    });
    fireEvent.click(screen.getByRole("button", { name: /另开问题/ }));
    expect(document.querySelectorAll('[data-node-kind="ai_branch"]').length).toBe(
      aiCardsAfterBranch + 1,
    );

    // 3. Select text -> click "转待办" adds task item to timeline card
    mockBrowserSelection(paragraph as Node, "基线多巴胺信号");
    fireEvent.mouseUp(paragraph as Node);
    act(() => {
      vi.advanceTimersByTime(140);
    });
    fireEvent.click(screen.getByRole("button", { name: /转待办/ }));
    expect(screen.getByText("基线多巴胺信号")).toBeTruthy();
  });

  it("exits workspace back to Atlas when pressing Escape", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector('[data-view-mode="exiting"]')).toBeTruthy();
  });

  it("runs concurrent mock streaming across multiple forked branches simultaneously", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);

    const cardA = document.querySelector('[data-node-id="A"]');
    expect(cardA).toBeTruthy();
    const forkButton = Array.from(cardA?.querySelectorAll("button") ?? []).find((btn) =>
      btn.textContent?.includes("分叉 ×N"),
    );
    expect(forkButton).toBeTruthy();
    fireEvent.click(forkButton as HTMLButtonElement);

    const textarea = cardA?.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    fireEvent.change(textarea, {
      target: { value: "并行问题甲：如何量化专注？\n并行问题乙：环境如何降噪？" },
    });

    const sendBtn = Array.from(cardA?.querySelectorAll("button") ?? []).find((btn) =>
      btn.textContent?.includes("并发发出"),
    );
    expect(sendBtn).toBeTruthy();
    fireEvent.click(sendBtn as HTMLButtonElement);

    // Both new branches should immediately be mounted in streaming state
    const streamingCards = document.querySelectorAll(".card.is-streaming");
    expect(streamingCards.length).toBeGreaterThanOrEqual(2);

    // Advance mock stream ticks and verify both concurrent branches accumulate generated text
    act(() => {
      vi.advanceTimersByTime(450);
    });

    const allBodies = Array.from(document.querySelectorAll('[data-node-kind="ai_branch"]')).map(
      (el) => el.textContent ?? "",
    );
    expect(allBodies.some((text) => text.includes("并行问题甲") && text.includes("并行思路"))).toBe(
      true,
    );
    expect(allBodies.some((text) => text.includes("并行问题乙") && text.includes("并行思路"))).toBe(
      true,
    );
  });

  it("toggles timeline task checkboxes and creates new free notes interactively", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);

    const todoCheckbox = screen.getByRole("checkbox", { name: /设计番茄钟对照实验/ });
    expect(todoCheckbox.getAttribute("aria-checked")).toBe("false");

    // todo -> doing (mixed)
    fireEvent.click(todoCheckbox);
    expect(todoCheckbox.getAttribute("aria-checked")).toBe("mixed");

    // doing -> done (true)
    fireEvent.click(todoCheckbox);
    expect(todoCheckbox.getAttribute("aria-checked")).toBe("true");

    // Create a new free note card
    const notesBefore = document.querySelectorAll('[data-node-kind="note"]').length;
    fireEvent.click(screen.getByRole("button", { name: "+ 笔记" }));
    const notesAfter = document.querySelectorAll('[data-node-kind="note"]').length;
    expect(notesAfter).toBe(notesBefore + 1);
  });

  it("enforces zero hardcoded hex or rgb color literals outside apps/web/src/themes/", () => {
    const srcDir = join(process.cwd(), "src");
    const files = walkFiles(srcDir).filter(
      (file) =>
        /\.(ts|tsx|css)$/.test(file) &&
        !file.endsWith(".test.ts") &&
        !file.endsWith(".test.tsx") &&
        !relative(srcDir, file).startsWith("themes/"),
    );

    const forbiddenColorPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/;
    const violations: string[] = [];

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      if (forbiddenColorPattern.test(content)) {
        violations.push(relative(srcDir, file));
      }
    }

    expect(violations).toEqual([]);
  });
});
