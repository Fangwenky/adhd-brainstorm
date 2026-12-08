import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SafeMarkdown } from "../components/SafeMarkdown.js";
import {
  extractRangeTextWithoutSup,
  MAX_TABLE_COLUMNS,
  parseSafeMarkdown,
  resolveMarkdownAnchorSpans,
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
  it("renders h1-h4, fenced ``` / ~~~ code blocks with non-dragging Copy button, 2-level nested lists & task lists, blockquotes, GFM tables, hr, inline styles, and safe links", async () => {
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
    await waitFor(() => {
      expect(copyBtns[0]?.textContent).toBe("已复制");
    });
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

  it("[PR12 R2 P1-1] parses adversarial unclosed inline & heading ReDoS payloads in strict O(N) time (< 50ms each)", () => {
    const payloads = [
      "[".repeat(8000),
      "**a ".repeat(4000),
      `# ${" ".repeat(15000)}#${" ".repeat(15000)}a`,
    ];

    for (const payload of payloads) {
      const t0 = performance.now();
      const ast = parseSafeMarkdown(payload);
      const elapsed = performance.now() - t0;
      expect(ast.blocks.length).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(50);
    }
  });

  it("[PR12 R2 P1-2 & P2-2] validates cross-format/cross-block/inline_code (snake_case) exact offsets via AST plain text and renders <sup> when span.end lands on closing syntax", () => {
    const content = [
      "调用 `snake_case_fn` 和 **加粗词** 完成任务。",
      "",
      "> 引用中的关键段落",
      "",
      "第二段结尾",
    ].join("\n");

    const codeQuote = "调用 snake_case_fn 和 加粗词";
    const codeStart = 0;
    const codeEnd = content.indexOf("** 完成") + 2; // intentionally ends on closing `**` syntax!

    const crossBlockStart = content.indexOf("引用中的关键段落");
    const crossBlockEnd = content.indexOf("第二段结尾") + "第二段结尾".length;
    const crossBlockQuote = "引用中的关键段落\n第二段结尾";

    const resolved = resolveMarkdownAnchorSpans(content, [
      {
        targetNodeId: "anchor-snake",
        quote: codeQuote,
        startOffset: codeStart,
        endOffset: codeEnd,
        anchorIndex: 1,
      },
      {
        targetNodeId: "anchor-cross-block",
        quote: crossBlockQuote,
        startOffset: crossBlockStart,
        endOffset: crossBlockEnd,
        anchorIndex: 2,
      },
    ]);
    expect(resolved.unresolvedAnchors).toEqual([]);
    expect(resolved.spans).toHaveLength(2);

    const { container } = render(
      <SafeMarkdown
        content={content}
        anchors={[
          {
            targetNodeId: "anchor-snake",
            quote: codeQuote,
            startOffset: codeStart,
            endOffset: codeEnd,
            anchorIndex: 1,
          },
        ]}
      />,
    );
    // Even though codeEnd landed on closing `**`, `<sup>1</sup>` MUST still render on the last matched text leaf!
    const sups = container.querySelectorAll('[data-anchor-to="anchor-snake"] sup');
    expect(sups).toHaveLength(1);
    expect(sups[0]?.textContent).toBe("1");
    // inline code retains underscores intact
    expect(container.querySelector("code.md__inline-code")?.textContent).toBe("snake_case_fn");
  });

  it("[PR12 R2 P1-3] strips blockquote '> ' prefix from nested fenced code blocks on render, copy, and per-line anchor offsets", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const content = ["> ```ts", "> const firstLine = 1;", "> const secondLine = 2;", "> ```"].join(
      "\n",
    );
    const secondStart = content.indexOf("secondLine");

    const onJump = vi.fn();
    const { container } = render(
      <SafeMarkdown
        content={content}
        anchors={[
          {
            targetNodeId: "bq-code-anchor",
            quote: "secondLine",
            startOffset: secondStart,
            endOffset: secondStart + "secondLine".length,
            anchorIndex: 1,
          },
        ]}
        onJumpToNode={onJump}
      />,
    );

    const codeEl = container.querySelector("blockquote pre code");
    expect(codeEl?.textContent).toContain("const firstLine = 1;");
    expect(codeEl?.textContent).toContain("const secondLine1 = 2;");
    expect(codeEl?.textContent).not.toContain("> ");

    // Copy button copies clean code with ZERO `> ` prefix
    const copyBtn = container.querySelector<HTMLButtonElement>(".md__code-copy");
    expect(copyBtn).toBeTruthy();
    fireEvent.click(copyBtn as HTMLButtonElement);
    expect(writeText).toHaveBeenCalledWith("const firstLine = 1;\nconst secondLine = 2;");
    await waitFor(() => {
      expect(copyBtn?.textContent).toBe("已复制");
    });

    // Anchor on line 2 matches exact per-line offset cleanly
    const anchorBtn = container.querySelector<HTMLButtonElement>(
      '[data-anchor-to="bq-code-anchor"]',
    );
    expect(anchorBtn).toBeTruthy();
    expect(anchorBtn?.textContent).toBe("secondLine1");
    fireEvent.click(anchorBtn as HTMLButtonElement);
    expect(onJump).toHaveBeenCalledWith("bq-code-anchor");
  });

  it("[PR12 R2 P1-4] eliminates nested <a> inside <a> and <button> inside <a> while preventing external navigation on anchor click", () => {
    const nestedLinksMd = [
      "[[inner](https://inner.example.com)](https://outer.example.com)",
      "",
      "[outer **[nested](https://nested.example.com)**](https://outer2.example.com)",
      "",
      "Visit [read docs here](https://docs.example.com) now.",
    ].join("\n");

    const docsStart = nestedLinksMd.indexOf("docs");
    const onJump = vi.fn();
    const { container } = render(
      <SafeMarkdown
        content={nestedLinksMd}
        anchors={[
          {
            targetNodeId: "anchor-in-link",
            quote: "docs",
            startOffset: docsStart,
            endOffset: docsStart + "docs".length,
            anchorIndex: 1,
          },
        ]}
        onJumpToNode={onJump}
      />,
    );

    // ZERO <a> inside <a> and ZERO <button> inside <a>
    expect(container.querySelectorAll("a a")).toHaveLength(0);
    expect(container.querySelectorAll("a button")).toHaveLength(0);

    const anchorBtn = container.querySelector<HTMLButtonElement>(
      '[data-anchor-to="anchor-in-link"]',
    );
    expect(anchorBtn).toBeTruthy();
    expect(anchorBtn?.closest("a")).toBeNull();

    const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
    anchorBtn?.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(onJump).toHaveBeenCalledWith("anchor-in-link");

    // Non-anchored parts of the link remain clickable external links
    const docLinks = Array.from(container.querySelectorAll<HTMLAnchorElement>("a")).filter(
      (a) => a.getAttribute("href") === "https://docs.example.com/",
    );
    expect(docLinks.length).toBeGreaterThanOrEqual(2);
    expect(docLinks.map((a) => a.textContent).join("")).toBe("read  here");
  });

  it("[PR12 R2 P1-5 & P2-6] resolves triple-click paragraph selection (endOffset === 0), scans past non-span children on start, and returns null when unmappable", () => {
    const content = "First paragraph\n\nSecond paragraph";
    const { container } = render(<SafeMarkdown content={content} />);
    const paragraphs = container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);

    // Triple-click on first paragraph sets endContainer to second <p> with endOffset === 0
    const tripleRange = document.createRange();
    tripleRange.setStart(paragraphs[0] as HTMLElement, 0);
    tripleRange.setEnd(paragraphs[1] as HTMLElement, 0);

    const resolvedTriple = resolveMarkdownSelectionRange(container, tripleRange, content);
    expect(resolvedTriple).not.toBeNull();
    expect(resolvedTriple?.startOffset).toBe(0);
    expect(resolvedTriple?.endOffset).toBe("First paragraph".length);
    expect(content.slice(resolvedTriple?.startOffset, resolvedTriple?.endOffset)).toBe(
      "First paragraph",
    );

    // Non-span child (<br>) at startOffset scans forward to next span cleanly
    const brContent = "Line one\nLine two";
    const { container: brContainer } = render(<SafeMarkdown content={brContent} />);
    const pWithBr = brContainer.querySelector("p") as HTMLElement;
    const brIndex = Array.from(pWithBr.childNodes).findIndex(
      (n) => n.nodeType === Node.ELEMENT_NODE && (n as Element).tagName === "BR",
    );
    expect(brIndex).toBeGreaterThan(0);

    const afterBrRange = document.createRange();
    afterBrRange.setStart(pWithBr, brIndex); // points at <br>, non-span child!
    afterBrRange.setEnd(pWithBr, pWithBr.childNodes.length);
    const resolvedAfterBr = resolveMarkdownSelectionRange(brContainer, afterBrRange, brContent);
    expect(resolvedAfterBr).not.toBeNull();
    expect(resolvedAfterBr?.startOffset).toBe(brContent.indexOf("Line two"));
    expect(resolvedAfterBr?.endOffset).toBe(brContent.length);

    // Unmappable selection returns null instead of fabricating [0, quote.length]
    const detachedDiv = document.createElement("div");
    detachedDiv.textContent = "unmappable-text-xyz";
    const unmappableRange = document.createRange();
    unmappableRange.selectNodeContents(detachedDiv);
    expect(resolveMarkdownSelectionRange(container, unmappableRange, content)).toBeNull();
  });

  it("[PR12 R2 P2-3, P2-4, P2-5] handles backslash escapes, skips backticks during delimiter scanning, caps GFM tables at 50 cols, and does not show '已复制' on clipboard rejection", async () => {
    const rejectingWriteText = vi.fn(async () => {
      throw new Error("Clipboard permission denied");
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: rejectingWriteText },
      configurable: true,
    });

    const escapeAndCodeMd = [
      "Literal \\*star\\*, \\_under\\_, \\[bracket\\], \\`tick\\`, \\\\slash, \\~tilde\\~",
      "",
      "**bold with `code ** inside` stays bold**",
      "",
      "```js",
      "console.log(1);",
      "```",
    ].join("\n");

    const { container } = render(<SafeMarkdown content={escapeAndCodeMd} />);
    expect(container.querySelector("em")).toBeNull();
    expect(container.querySelector("del")).toBeNull();
    expect(container.querySelector("p")?.textContent).toBe(
      "Literal *star*, _under_, [bracket], `tick`, \\slash, ~tilde~",
    );
    const strong = container.querySelector("strong");
    expect(strong?.textContent).toBe("bold with code ** inside stays bold");
    expect(strong?.querySelector("code")?.textContent).toBe("code ** inside");

    // Clipboard write rejection MUST NOT show "已复制"
    const copyBtn = container.querySelector<HTMLButtonElement>(".md__code-copy");
    expect(copyBtn?.textContent).toBe("复制");
    fireEvent.click(copyBtn as HTMLButtonElement);
    await waitFor(() => {
      expect(rejectingWriteText).toHaveBeenCalledTimes(1);
    });
    expect(copyBtn?.textContent).toBe("复制");

    // 50-column table cap: 50 cols parses as table; 51 cols degrades safely to paragraph
    const cols50Header = `| ${Array.from({ length: MAX_TABLE_COLUMNS }, (_, i) => `H${i}`).join(" | ")} |`;
    const cols50Delim = `| ${Array.from({ length: MAX_TABLE_COLUMNS }, () => "---").join(" | ")} |`;
    const cols50Row = `| ${Array.from({ length: MAX_TABLE_COLUMNS }, (_, i) => `V${i}`).join(" | ")} |`;
    const ast50 = parseSafeMarkdown([cols50Header, cols50Delim, cols50Row].join("\n"));
    expect(ast50.blocks[0]?.type).toBe("table");

    const cols51Header = `| ${Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, i) => `H${i}`).join(" | ")} |`;
    const cols51Delim = `| ${Array.from({ length: MAX_TABLE_COLUMNS + 1 }, () => "---").join(" | ")} |`;
    const ast51 = parseSafeMarkdown([cols51Header, cols51Delim].join("\n"));
    expect(ast51.blocks[0]?.type).toBe("paragraph");
  });

  it("[PR12 R3 P1-1] strips .md__code-head across cross-code-block selections, resolves anchor highlights cleanly, and returns empty string for selections wholly inside <sup>", () => {
    const content = ["Intro paragraph", "", "```ts", "const x = 1;", "```"].join("\n");
    const { container, rerender } = render(<SafeMarkdown content={content} />);

    const introSpan = container.querySelector("p [data-src-start]") as HTMLElement;
    const codeSpan = container.querySelector("pre code [data-src-start]") as HTMLElement;
    expect(introSpan && codeSpan).toBeTruthy();

    const range = document.createRange();
    range.setStart(introSpan.firstChild as Text, 0);
    range.setEnd(codeSpan.firstChild as Text, "const x = 1;".length);

    const extracted = extractRangeTextWithoutSup(range);
    expect(extracted).not.toContain("ts");
    expect(extracted).not.toContain("复制");
    expect(extracted).toBe("Intro paragraph\nconst x = 1;");

    const resolved = resolveMarkdownSelectionRange(container, range, content);
    expect(resolved).not.toBeNull();
    expect(resolved?.quote).toBe("Intro paragraph\nconst x = 1;");
    expect(resolved?.startOffset).toBe(0);
    expect(resolved?.endOffset).toBe(content.indexOf("const x = 1;") + "const x = 1;".length);

    const anchorCheck = resolveMarkdownAnchorSpans(content, [
      {
        targetNodeId: "cross-code-anchor",
        quote: resolved?.quote ?? "",
        startOffset: resolved?.startOffset,
        endOffset: resolved?.endOffset,
        anchorIndex: 12,
      },
    ]);
    expect(anchorCheck.unresolvedAnchors).toEqual([]);
    expect(anchorCheck.spans).toHaveLength(1);

    rerender(
      <SafeMarkdown
        content={content}
        anchors={[
          {
            targetNodeId: "cross-code-anchor",
            quote: resolved?.quote ?? "",
            startOffset: resolved?.startOffset,
            endOffset: resolved?.endOffset,
            anchorIndex: 12,
          },
        ]}
      />,
    );
    const anchorButtons = container.querySelectorAll('[data-anchor-to="cross-code-anchor"]');
    expect(anchorButtons).toHaveLength(2);

    // Selection wholly inside <sup>12</sup> MUST return ""
    const supEl = container.querySelector(
      '[data-anchor-to="cross-code-anchor"] sup',
    ) as HTMLElement;
    expect(supEl?.textContent).toBe("12");
    const supRange = document.createRange();
    supRange.setStart(supEl.firstChild as Text, 0);
    supRange.setEnd(supEl.firstChild as Text, 2);
    expect(extractRangeTextWithoutSup(supRange)).toBe("");

    // Selection wholly inside .md__code-head MUST also return ""
    const codeLangEl = container.querySelector(".md__code-lang") as HTMLElement;
    expect(codeLangEl?.textContent).toBe("ts");
    const codeHeadRange = document.createRange();
    codeHeadRange.setStart(codeLangEl.firstChild as Text, 0);
    codeHeadRange.setEnd(codeLangEl.firstChild as Text, 2);
    expect(extractRangeTextWithoutSup(codeHeadRange)).toBe("");
  });

  it("[PR12 R3 P2-3] clamps start-boundary fallback to last span end (trailing caret) and maps raw '\\n' text nodes in CodeBlockView cleanly", () => {
    // 1. Start landing on trailing <span class="card__caret"> inside first block must fall back to
    //    the first block's last span end instead of jumping back to offset 0.
    const twoParas = "First paragraph\n\nSecond paragraph";
    const { container: caretContainer } = render(<SafeMarkdown content={twoParas} />);
    const paras = caretContainer.querySelectorAll("p");
    expect(paras).toHaveLength(2);
    const p0 = paras[0] as HTMLElement;
    const p1 = paras[1] as HTMLElement;
    const caret = document.createElement("span");
    caret.className = "card__caret";
    caret.setAttribute("aria-hidden", "true");
    p0.appendChild(caret);

    const caretIdx = Array.from(p0.childNodes).indexOf(caret);
    expect(caretIdx).toBeGreaterThan(0);

    const fromCaretRange = document.createRange();
    fromCaretRange.setStart(p0, caretIdx); // points at trailing non-span caret
    fromCaretRange.setEnd(p1, p1.childNodes.length);
    const resolvedFromCaret = resolveMarkdownSelectionRange(
      caretContainer,
      fromCaretRange,
      twoParas,
    );
    expect(resolvedFromCaret).not.toBeNull();
    expect(resolvedFromCaret?.startOffset).toBe(twoParas.indexOf("Second paragraph"));
    expect(resolvedFromCaret?.endOffset).toBe(twoParas.length);

    // 2. Raw "\n" text node between code lines in CodeBlockView maps to adjacent span's srcStart/srcEnd
    const codeMd = ["```ts", "const a = 1;", "const a = 1;", "```"].join("\n");
    const { container: codeContainer } = render(<SafeMarkdown content={codeMd} />);
    const codeEl = codeContainer.querySelector("pre code") as HTMLElement;
    expect(codeEl).toBeTruthy();

    const newlineNode = Array.from(codeEl.childNodes).find(
      (n) => n.nodeType === Node.TEXT_NODE && n.nodeValue === "\n",
    ) as Text | undefined;
    expect(newlineNode).toBeTruthy();

    const lineSpans = Array.from(codeEl.querySelectorAll<HTMLElement>("[data-src-start]"));
    expect(lineSpans).toHaveLength(2);
    const secondLineStart = codeMd.lastIndexOf("const a = 1;");
    const firstLineEnd = codeMd.indexOf("const a = 1;") + "const a = 1;".length;

    // Range starting on the raw "\n" node and ending at the end of line 2 -> MUST resolve to line 2
    // (NOT line 1 via rawContent.indexOf fallback!)
    const startAtNlRange = document.createRange();
    startAtNlRange.setStart(newlineNode as Text, 0);
    startAtNlRange.setEnd((lineSpans[1] as HTMLElement).firstChild as Text, "const a = 1;".length);
    const resolvedStartNl = resolveMarkdownSelectionRange(codeContainer, startAtNlRange, codeMd);
    expect(resolvedStartNl).not.toBeNull();
    expect(resolvedStartNl?.startOffset).toBe(secondLineStart);
    expect(resolvedStartNl?.endOffset).toBe(secondLineStart + "const a = 1;".length);

    // Range starting at line 1 and ending on the raw "\n" node -> maps cleanly to line 1's srcEnd
    const endAtNlRange = document.createRange();
    endAtNlRange.setStart((lineSpans[0] as HTMLElement).firstChild as Text, 0);
    endAtNlRange.setEnd(newlineNode as Text, 1);
    const resolvedEndNl = resolveMarkdownSelectionRange(codeContainer, endAtNlRange, codeMd);
    expect(resolvedEndNl).not.toBeNull();
    expect(resolvedEndNl?.startOffset).toBe(codeMd.indexOf("const a = 1;"));
    expect(resolvedEndNl?.endOffset).toBe(firstLineEnd);
  });
});
