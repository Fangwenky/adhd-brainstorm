import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SafeMarkdown } from "../components/SafeMarkdown.js";
import {
  parseSafeMarkdown,
  resolveMarkdownSelectionRange,
  sanitizeMarkdownUrl,
} from "./safeMarkdown.js";

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SafeMarkdown security, XSS defense, and static audit (v0.2-M2)", () => {
  it("neutralizes all XSS vectors (<script>, <img onerror>, javascript:/JaVaScRiPt:/data:/vbscript: links) and deeply nested malformed Markdown", () => {
    const payloads = [
      "<script>alert(1)</script>",
      "<img src=x onerror=alert(1)>",
      "[click-js](javascript:alert(1))",
      "[click-mixed](JaVaScRiPt:alert(1))",
      "[click-data](data:text/html,<script>alert(1)</script>)",
      "[click-vbs](vbscript:msgbox(1))",
      "[click-ctrl](https://example.com/\u0000evil)",
      `${"[".repeat(120)}nested${"]".repeat(120)}`,
      `${"> ".repeat(60)}deep quote`,
      `${"**".repeat(80)}unclosed`,
    ].join("\n\n");

    const t0 = performance.now();
    const { container } = render(<SafeMarkdown content={payloads} />);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(200);
    // ZERO <script>, <img>, <iframe>, <svg>, or any DOM on* event-handler attribute
    expect(container.querySelectorAll("script, img, iframe, svg")).toHaveLength(0);
    expect(container.innerHTML.toLowerCase()).not.toContain("<script");
    expect(container.innerHTML.toLowerCase()).not.toContain("<img");
    const allElements = Array.from(container.querySelectorAll("*"));
    for (const el of allElements) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase().startsWith("on")).toBe(false);
      }
    }
    // ZERO <a> links produced for any dangerous URL scheme
    expect(container.querySelectorAll("a")).toHaveLength(0);
    // Plain harmless text labels are still safely displayed
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(container.textContent).toContain("click-js");
    expect(container.textContent).toContain("click-mixed");
    expect(container.textContent).toContain("click-data");
    expect(container.textContent).toContain("click-vbs");
    expect(container.textContent).toContain("deep quote");

    // Unit-check sanitizeMarkdownUrl directly
    expect(sanitizeMarkdownUrl("https://example.com/docs?q=1")).toBe(
      "https://example.com/docs?q=1",
    );
    expect(sanitizeMarkdownUrl("http://localhost:8787/health")).toBe(
      "http://localhost:8787/health",
    );
    expect(sanitizeMarkdownUrl("mailto:owner@example.com")).toBe("mailto:owner@example.com");
    expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("  JaVaScRiPt:alert(1)  ")).toBeNull();
    expect(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeMarkdownUrl("vbscript:msgbox(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("https://example.com/\nfoo")).toBeNull();
  });

  it("enforces ZERO occurrences of dangerouslySetInnerHTML across apps/web/src/", () => {
    const markdownDir = dirname(fileURLToPath(import.meta.url));
    const webSrcDir = dirname(markdownDir);
    const files = walkSourceFiles(webSrcDir).filter(
      (file) =>
        /\.(ts|tsx|js|jsx)$/.test(file) &&
        !file.endsWith(".test.ts") &&
        !file.endsWith(".test.tsx"),
    );

    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      if (content.includes("dangerouslySetInnerHTML")) {
        violations.push(relative(webSrcDir, file));
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("SafeMarkdown rich B&W syntax, code copy, AnchorLinkTarget & cross-format selection", () => {
  it("renders h1-h4, fenced ``` / ~~~ code blocks with non-dragging Copy button, 2-level nested lists & task lists, blockquotes, GFM tables, hr, inline styles, and safe links", () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const markdown = [
      "# Heading 1",
      "## Heading 2",
      "### Heading 3",
      "#### Heading 4",
      "",
      "Paragraph with **bold**, __altbold__, *italic*, _altitalic_, ~~strike~~, `inline_code`, [Safe](https://example.com/a), and [Mail](mailto:hi@example.com).",
      "",
      "> Quoted insight line",
      "",
      "---",
      "",
      "- Parent bullet",
      "  - Nested bullet A",
      "  - Nested bullet B",
      "- [ ] Open task",
      "- [x] Done task",
      "",
      "1. Ordered first",
      "2. Ordered second",
      "",
      "| Strategy | Effect | Score |",
      "| :--- | :---: | ---: |",
      "| Chunking | High | 9.5 |",
      "",
      "```ts",
      "const ok = true;",
      "```",
      "",
      "~~~bash",
      "echo hello",
      "~~~",
    ].join("\n");

    const parentPointerDown = vi.fn();
    const { container } = render(
      <div onPointerDown={parentPointerDown}>
        <SafeMarkdown content={markdown} />
      </div>,
    );

    expect(container.querySelector("h1")?.textContent).toBe("Heading 1");
    expect(container.querySelector("h2")?.textContent).toBe("Heading 2");
    expect(container.querySelector("h3")?.textContent).toBe("Heading 3");
    expect(container.querySelector("h4")?.textContent).toBe("Heading 4");
    expect(container.querySelectorAll("strong")).toHaveLength(2);
    expect(container.querySelectorAll("em")).toHaveLength(2);
    expect(container.querySelector("del")?.textContent).toBe("strike");
    expect(container.querySelector("code.md__inline-code")?.textContent).toBe("inline_code");
    expect(container.querySelector("blockquote")?.textContent).toContain("Quoted insight line");
    expect(container.querySelector("hr")).toBeTruthy();

    // Safe links have target="_blank" & rel="noopener noreferrer" for http(s)
    const links = Array.from(container.querySelectorAll("a"));
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/a");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[1]?.getAttribute("href")).toBe("mailto:hi@example.com");

    // 2-level nested lists + task lists + ordered lists
    expect(container.querySelectorAll("ul ul li")).toHaveLength(2);
    expect(container.querySelectorAll(".md__task-box")).toHaveLength(2);
    expect(container.querySelectorAll(".md__task-box.is-checked")).toHaveLength(1);
    expect(container.querySelectorAll("ol li")).toHaveLength(2);

    // GFM table with alignments
    expect(container.querySelectorAll("table th")).toHaveLength(3);
    expect(container.querySelectorAll("table td")).toHaveLength(3);
    expect((container.querySelectorAll("table th")[1] as HTMLElement)?.style.textAlign).toBe(
      "center",
    );
    expect((container.querySelectorAll("table th")[2] as HTMLElement)?.style.textAlign).toBe(
      "right",
    );

    // Fenced code blocks (``` and ~~~) + Copy button stops pointerDown propagation
    const copyBtns = Array.from(container.querySelectorAll<HTMLButtonElement>(".md__code-copy"));
    expect(copyBtns).toHaveLength(2);
    expect(container.querySelectorAll(".md__code-lang")[0]?.textContent).toBe("ts");
    expect(container.querySelectorAll(".md__code-lang")[1]?.textContent).toBe("bash");

    fireEvent.pointerDown(copyBtns[0] as HTMLButtonElement);
    expect(parentPointerDown).not.toHaveBeenCalled();
    fireEvent.click(copyBtns[0] as HTMLButtonElement);
    expect(writeText).toHaveBeenCalledWith("const ok = true;");
    expect(copyBtns[0]?.textContent).toBe("已复制");
  });

  it("supports exact-offset AND quote-fallback AnchorLinkTarget highlighting & jump callbacks across bold, lists, code blocks, and GFM tables", () => {
    const content = [
      "引言里的 **多巴胺信号** 是核心。",
      "",
      "- 列表项中的 反馈回路 很重要",
      "",
      "| 机制 | 指标 |",
      "| --- | --- |",
      "| 表格项 | 保持率提升 |",
      "",
      "```ts",
      "const anchorToken = 42;",
      "```",
    ].join("\n");

    const boldStart = content.indexOf("多巴胺信号");
    const tableStart = content.indexOf("保持率提升");
    const codeStart = content.indexOf("anchorToken");

    const onJump = vi.fn();
    const onHighlight = vi.fn();

    const { container } = render(
      <SafeMarkdown
        content={content}
        anchors={[
          {
            targetNodeId: "child-bold",
            quote: "多巴胺信号",
            startOffset: boldStart,
            endOffset: boldStart + "多巴胺信号".length,
            anchorIndex: 1,
          },
          {
            targetNodeId: "child-list-fallback",
            quote: "反馈回路",
            anchorIndex: 2,
          },
          {
            targetNodeId: "child-table",
            quote: "保持率提升",
            startOffset: tableStart,
            endOffset: tableStart + "保持率提升".length,
            anchorIndex: 3,
          },
          {
            targetNodeId: "child-code",
            quote: "anchorToken",
            startOffset: codeStart,
            endOffset: codeStart + "anchorToken".length,
            anchorIndex: 4,
          },
        ]}
        onJumpToNode={onJump}
        onHighlightEdge={onHighlight}
      />,
    );

    for (const id of ["child-bold", "child-list-fallback", "child-table", "child-code"]) {
      const btn = container.querySelector<HTMLButtonElement>(`[data-anchor-to="${id}"]`);
      expect(btn, `Expected anchor button for ${id}`).toBeTruthy();
      fireEvent.mouseEnter(btn as HTMLButtonElement);
      expect(onHighlight).toHaveBeenLastCalledWith(id);
      fireEvent.mouseLeave(btn as HTMLButtonElement);
      expect(onHighlight).toHaveBeenLastCalledWith(null);
      fireEvent.click(btn as HTMLButtonElement);
      expect(onJump).toHaveBeenLastCalledWith(id);
    }

    // Verify AST preserves exact source offsets
    const ast = parseSafeMarkdown(content);
    expect(ast.blocks.length).toBe(4);
  });

  it("maps cross-format DOM Range selections (spanning bold + plain + italic) back to exact rawContent offsets via resolveMarkdownSelectionRange", () => {
    const rawContent = "这是 **关键机制** 与 *稳定反馈* 的组合。";
    const { container, rerender } = render(<SafeMarkdown content={rawContent} />);

    const strongSpan = container.querySelector("strong [data-src-start]") as HTMLElement;
    const emSpan = container.querySelector("em [data-src-start]") as HTMLElement;
    expect(strongSpan && emSpan).toBeTruthy();

    const startTextNode = strongSpan.firstChild as Text;
    const endTextNode = emSpan.firstChild as Text;
    const range = document.createRange();
    range.setStart(startTextNode, 0); // start of "关键机制"
    range.setEnd(endTextNode, 4); // end of "稳定反馈"

    const resolved = resolveMarkdownSelectionRange(container, range, rawContent);
    expect(resolved).not.toBeNull();
    expect(resolved?.quote).toBe("关键机制 与 稳定反馈");
    expect(resolved?.startOffset).toBe(rawContent.indexOf("关键机制"));
    expect(resolved?.endOffset).toBe(rawContent.indexOf("稳定反馈") + "稳定反馈".length);

    // Feeding resolved offsets back into SafeMarkdown highlights all spans across the cross-format range
    const onJump = vi.fn();
    rerender(
      <SafeMarkdown
        content={rawContent}
        anchors={[
          {
            targetNodeId: "cross-child",
            quote: resolved?.quote ?? "",
            startOffset: resolved?.startOffset,
            endOffset: resolved?.endOffset,
            anchorIndex: 1,
          },
        ]}
        onJumpToNode={onJump}
      />,
    );

    const anchorButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-anchor-to="cross-child"]'),
    );
    expect(anchorButtons.length).toBeGreaterThanOrEqual(3);
    // Superscript anchor index appears strictly once at the end of the cross-format highlight
    expect(container.querySelectorAll('[data-anchor-to="cross-child"] sup')).toHaveLength(1);
    fireEvent.click(anchorButtons[0] as HTMLButtonElement);
    expect(onJump).toHaveBeenCalledWith("cross-child");
  });
});
