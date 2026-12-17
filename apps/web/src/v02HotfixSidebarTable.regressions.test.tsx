import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CARD_WIDTH_BOUNDS,
  createNoteNode,
  createTableNode,
  DEFAULT_CARD_WIDTHS,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { TableCard } from "./components/TableCard.js";
import { createDemoDataset } from "./data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
  workspaceToSyncInput,
} from "./persistence/spatialPersistence.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>preview</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

interface ParsedCssRule {
  readonly selectors: readonly string[];
  readonly declarations: Readonly<Record<string, string>>;
}

function parseCssRules(cssText: string): ParsedCssRule[] {
  const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: ParsedCssRule[] = [];
  const blockRe = /([^{}@]+)\{([^{}]+)\}/g;
  for (const match of withoutComments.matchAll(blockRe)) {
    const rawSelector = match[1]?.trim() ?? "";
    const rawBody = match[2]?.trim() ?? "";
    if (!rawSelector || !rawBody) continue;
    const selectors = rawSelector
      .split(",")
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const declarations: Record<string, string> = {};
    for (const part of rawBody.split(";")) {
      const colonIdx = part.indexOf(":");
      if (colonIdx === -1) continue;
      const prop = part.slice(0, colonIdx).trim().toLowerCase();
      const val = part
        .slice(colonIdx + 1)
        .replace(/\s+/g, " ")
        .trim();
      if (prop && val) {
        declarations[prop] = val;
      }
    }
    rules.push({ selectors, declarations });
  }
  return rules;
}

function getMergedDeclarations(
  rules: readonly ParsedCssRule[],
  selector: string,
): Record<string, string> {
  const normalized = selector.replace(/\s+/g, " ").trim();
  const merged: Record<string, string> = {};
  for (const rule of rules) {
    if (rule.selectors.includes(normalized)) {
      Object.assign(merged, rule.declarations);
    }
  }
  return merged;
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  document.documentElement.dataset.theme = "paper";
  document.documentElement.removeAttribute("data-reduced-motion");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("v0.2 Acceptance Hotfix: Sidebar Grid Overflow + Blank AI Card Default Collapsed + TableCard Readability", () => {
  it("[P1] enforces CSS grid minmax(0, 1fr), min-width: 0, truncation chain, and overflow-x: hidden across left & right sidebars", () => {
    const stylesPath = resolve(__dirname, "./styles.css");
    const cssText = readFileSync(stylesPath, "utf-8");
    const rules = parseCssRules(cssText);

    // 1. Shared side-panel body clips horizontal overflow
    const sidePanelBody = getMergedDeclarations(rules, ".side-panel__body");
    expect(sidePanelBody["overflow-x"]).toBe("hidden");

    // 2. Left sidebar CSS Grid containers MUST constrain column track to minmax(0, 1fr)
    for (const gridSelector of [
      ".left-sidebar__groups",
      ".left-sidebar__list",
      ".left-sidebar__group",
      ".left-sidebar__members",
      ".left-sidebar__flat-view",
      ".left-sidebar__ws-row",
    ]) {
      const decls = getMergedDeclarations(rules, gridSelector);
      expect(decls.display, `${gridSelector} display`).toBe("grid");
      expect(decls["grid-template-columns"], `${gridSelector} grid-template-columns`).toBe(
        "minmax(0, 1fr)",
      );
    }

    // 3. Left sidebar rows & inner focus buttons enforce min-width: 0 + max-width: 100%
    for (const rowSelector of [
      ".left-sidebar__group-row",
      ".left-sidebar__node-row",
      ".left-sidebar__group-focus",
      ".left-sidebar__node-focus",
    ]) {
      const decls = getMergedDeclarations(rules, rowSelector);
      expect(decls["min-width"], `${rowSelector} min-width`).toBe("0");
      expect(decls["max-width"], `${rowSelector} max-width`).toBe("100%");
    }

    // 4. Complete ellipsis truncation chain on group & node titles
    for (const titleSelector of [".left-sidebar__group-title", ".left-sidebar__row-title"]) {
      const decls = getMergedDeclarations(rules, titleSelector);
      expect(decls["min-width"], `${titleSelector} min-width`).toBe("0");
      expect(decls.overflow, `${titleSelector} overflow`).toBe("hidden");
      expect(decls["text-overflow"], `${titleSelector} text-overflow`).toBe("ellipsis");
      expect(decls["white-space"], `${titleSelector} white-space`).toBe("nowrap");
    }

    // 5. Right inspector grid containers & kind-tile-grid hardened against horizontal overflow
    for (const rightGridSelector of [
      ".right-inspector__row--stack",
      ".right-inspector__field",
      ".right-inspector__subform",
    ]) {
      const decls = getMergedDeclarations(rules, rightGridSelector);
      expect(decls["grid-template-columns"], `${rightGridSelector} grid-template-columns`).toBe(
        "minmax(0, 1fr)",
      );
      expect(decls["min-width"], `${rightGridSelector} min-width`).toBe("0");
    }
    const kindTileGrid = getMergedDeclarations(rules, ".kind-tile-grid");
    expect(kindTileGrid["grid-template-columns"]).toContain("minmax(0, 1fr)");
    expect(getMergedDeclarations(rules, ".kind-tile")["min-width"]).toBe("0");
  });

  it("[P2-1] double-clicking blank canvas creates blank ai_branch draft with collapsed=true, renders prompt+send cleanly, and stays in collapsed Plan-A key-points mode after streaming", async () => {
    const storage = new MemoryStorage({ clientId: "hotfix-p2-1-blank-ai" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const ws0 = await storage.getEntity("workspaces", "ws-hub-0");
    if (ws0) {
      await storage.putEntity(
        "workspaces",
        { ...ws0, default_card_kind: "ai_branch" },
        { skipOutbox: true },
      );
    }

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const wsLayer = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Double-click blank canvas (workspace defaultCardKind defaults to "ai_branch")
    fireEvent.doubleClick(wsLayer, { clientX: 680, clientY: 360 });

    const draftCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-node-kind="ai_branch"][data-ai-status="draft"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    const draftNodeId = draftCard.getAttribute("data-node-id") as string;
    expect(draftCard.getAttribute("data-ai-collapsed")).toBe("true");

    // Draft UI MUST render prompt textarea and "发送 ⌘↵" button completely unaffected by collapsed=true
    const promptInput = draftCard.querySelector<HTMLTextAreaElement>(
      `[data-draft-prompt-input="${draftNodeId}"]`,
    );
    expect(promptInput).toBeTruthy();
    const sendBtn = within(draftCard).getByRole("button", { name: "发送 ⌘↵" }) as HTMLButtonElement;
    expect(sendBtn).toBeTruthy();
    expect(sendBtn.disabled).toBe(true);
    expect(draftCard.querySelector("[data-card-keypoints]")).toBeNull();

    // Type prompt and submit
    fireEvent.change(promptInput as HTMLTextAreaElement, {
      target: { value: "如何建立稳定的日常启动仪式？" },
    });
    expect(sendBtn.disabled).toBe(false);
    fireEvent.click(sendBtn);

    // Wait for MockStreamEngine completion -> MUST stay in collapsed Plan-A key-points mode!
    await waitFor(
      () => {
        const card = document.querySelector<HTMLElement>(`[data-node-id="${draftNodeId}"]`);
        expect(card?.getAttribute("data-ai-status")).toBe("completed");
      },
      { timeout: 6000 },
    );

    const completedCard = document.querySelector<HTMLElement>(
      `[data-node-id="${draftNodeId}"]`,
    ) as HTMLElement;
    expect(completedCard.getAttribute("data-ai-collapsed")).toBe("true");

    const keyPointsItems = completedCard.querySelectorAll(".card__keypoints-list li");
    expect(keyPointsItems.length).toBeGreaterThanOrEqual(3);
    expect(keyPointsItems.length).toBeLessThanOrEqual(5);

    const expandBtn = completedCard.querySelector<HTMLButtonElement>(".card__expand-toggle");
    expect(expandBtn?.textContent).toContain("展开完整回答");
  });

  it("[P2-2] newly spawned and converted table cards default to 480px width within CARD_WIDTH_BOUNDS and non-editing cells wrap naturally without single-line truncation", async () => {
    const stylesPath = resolve(__dirname, "./styles.css");
    const cssText = readFileSync(stylesPath, "utf-8");
    const rules = parseCssRules(cssText);

    // 1. Verify CSS cell wrapping rules for non-editing display layer
    for (const displaySelector of [".table-card__cell-display", ".table-card__header-display"]) {
      const decls = getMergedDeclarations(rules, displaySelector);
      expect(decls["white-space"], `${displaySelector} white-space`).toBe("normal");
      expect(decls["overflow-wrap"], `${displaySelector} overflow-wrap`).toBe("break-word");
      expect(decls["word-break"], `${displaySelector} word-break`).toBe("break-word");
      expect(decls["text-overflow"], `${displaySelector} text-overflow`).toBeUndefined();
    }

    // 2. Verify TableCard renders wrapped display text for 3-column Chinese content in browse mode
    const chineseTableNode = createTableNode({
      id: "tbl-3col-cn",
      workspaceId: "ws-1",
      title: "三种专注策略对比",
      table: {
        columns: [
          { id: "c1", label: "策略名称" },
          { id: "c2", label: "核心多巴胺机制" },
          { id: "c3", label: "最适用场景" },
        ],
        rows: [
          {
            id: "r1",
            cells: {
              c1: "小块化微步启动",
              c2: "缩短反馈回路并频繁触发正奖赏预测误差",
              c3: "面对大型复杂文档启动阻力偏高时",
            },
          },
        ],
      },
    });
    expect(chineseTableNode.width).toBe(DEFAULT_CARD_WIDTHS.table);
    expect(chineseTableNode.width).toBeGreaterThanOrEqual(480);
    expect(chineseTableNode.width).toBeGreaterThanOrEqual(CARD_WIDTH_BOUNDS.min);
    expect(chineseTableNode.width).toBeLessThanOrEqual(CARD_WIDTH_BOUNDS.max);

    const { unmount } = render(
      <TableCard
        node={chineseTableNode}
        selected={false}
        editing={false}
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateTable={vi.fn()}
        onRegisterElement={vi.fn()}
      />,
    );

    const renderedArticle = document.querySelector<HTMLElement>('[data-node-id="tbl-3col-cn"]');
    expect(renderedArticle?.style.width).toBe("480px");
    const cellDisplays = Array.from(
      document.querySelectorAll<HTMLElement>(".table-card__cell-display"),
    ).map((el) => el.textContent?.replace(/\u200b/g, ""));
    expect(cellDisplays).toEqual([
      "小块化微步启动",
      "缩短反馈回路并频繁触发正奖赏预测误差",
      "面对大型复杂文档启动阻力偏高时",
    ]);
    unmount();

    // 3. Verify newly spawned table card via double-click AND note->table conversion via Right Inspector both use 480px width
    const storage = new MemoryStorage({ clientId: "hotfix-p2-2-table-width" });
    const dataset = createDemoDataset();
    await seedDemoDatasetIntoStorage(storage, dataset);

    const ws0 = dataset.workspaces.find((w) => w.id === "ws-hub-0");
    if (ws0) {
      await storage.putEntity(
        "workspaces",
        workspaceToSyncInput({ ...ws0, defaultCardKind: "table" }),
        { skipOutbox: true },
      );
    }
    const narrowNote = createNoteNode({
      id: "note-convert-to-table",
      workspaceId: "ws-hub-0",
      x: 120,
      y: 120,
      width: 340,
      title: "待转换三列表",
      content:
        "| 策略 | 核心机制 | 适用场景 |\n| --- | --- | --- |\n| 换媒介 | 制造新奇 | 注意力衰减 |",
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(narrowNote), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const wsLayer = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Spawn a brand-new table via blank-canvas double-click
    fireEvent.doubleClick(wsLayer, { clientX: 700, clientY: 360 });
    const spawnedTable = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-node-kind="table"][data-editing="true"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const spawnedWidth = Number.parseFloat(spawnedTable.style.width);
    expect(spawnedWidth).toBeGreaterThanOrEqual(480);
    expect(spawnedWidth).toBeLessThanOrEqual(CARD_WIDTH_BOUNDS.max);

    // Exit blank table editing (2-stage Escape)
    fireEvent.keyDown(document.activeElement ?? window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });

    // Double-click the narrow 340px note -> convert to table via Right Inspector -> width relaxes to 480px!
    const noteEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="note-convert-to-table"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(noteEl.style.width).toBe("340px");
    fireEvent.doubleClick(noteEl);

    const inspector = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-right-inspector="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    fireEvent.click(within(inspector).getByRole("button", { name: /表格/ }));

    await waitFor(() => {
      const convertedEl = document.querySelector<HTMLElement>(
        '[data-node-id="note-convert-to-table"][data-node-kind="table"]',
      );
      expect(convertedEl).toBeTruthy();
      const convertedWidth = Number.parseFloat(convertedEl?.style.width ?? "0");
      expect(convertedWidth).toBeGreaterThanOrEqual(480);
      expect(convertedWidth).toBeLessThanOrEqual(CARD_WIDTH_BOUNDS.max);
    });
  });
});
