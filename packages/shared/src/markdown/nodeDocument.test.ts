import { describe, expect, it } from "vitest";
import { convertNodeKind } from "../graph/convert.js";
import {
  createNoteNode,
  createTimelineTaskNode,
  createWorkspace,
  isCanvasNode,
} from "../schema/domain.js";
import { createSearchIndex } from "../search/searchIndex.js";
import {
  buildRenderableNodeMarkdown,
  buildRenderableNodeMarkdownWithOffset,
  composeMarkdownDoc,
  ensureMarkdownH1Prefix,
  parseMarkdownDoc,
} from "./nodeDocument.js";

describe("nodeDocument bidirectional first-line H1 Markdown contract", () => {
  it("round-trips (title, body) losslessly without manual # prefix", () => {
    const composed = composeMarkdownDoc("多巴胺与专注力", "第一段正文\n\n- 列表项 A\n- 列表项 B");
    expect(composed).toBe("多巴胺与专注力\n\n第一段正文\n\n- 列表项 A\n- 列表项 B");

    const parsed = parseMarkdownDoc(composed);
    expect(parsed).toEqual({
      title: "多巴胺与专注力",
      body: "第一段正文\n\n- 列表项 A\n- 列表项 B",
      hasHeadingPrefix: false,
    });

    // Second round-trip is 100% idempotent
    expect(composeMarkdownDoc(parsed.title, parsed.body)).toBe(composed);
  });

  it("handles single newline between line 0 and body and stays idempotent", () => {
    const parsed = parseMarkdownDoc("画布标题\n这是一行简介\n第二行简介");
    expect(parsed).toEqual({
      title: "画布标题",
      body: "这是一行简介\n第二行简介",
      hasHeadingPrefix: false,
    });

    const recomposed = composeMarkdownDoc(parsed.title, parsed.body);
    expect(recomposed).toBe("画布标题\n\n这是一行简介\n第二行简介");
    expect(parseMarkdownDoc(recomposed)).toEqual(parsed);
  });

  it("preserves intentional extra blank lines after the separator", () => {
    const composed = composeMarkdownDoc("标题", "\n保留的空行后正文");
    expect(composed).toBe("标题\n\n\n保留的空行后正文");
    expect(parseMarkdownDoc(composed)).toEqual({
      title: "标题",
      body: "\n保留的空行后正文",
      hasHeadingPrefix: false,
    });
  });

  it("strips optional leading ATX # markers from line 0 and sets hasHeadingPrefix", () => {
    expect(parseMarkdownDoc("# 手动标题\n\n正文内容")).toEqual({
      title: "手动标题",
      body: "正文内容",
      hasHeadingPrefix: true,
    });
    expect(parseMarkdownDoc("## 二级标记\n第一行正文")).toEqual({
      title: "二级标记",
      body: "第一行正文",
      hasHeadingPrefix: true,
    });
    expect(parseMarkdownDoc("#   \n正文", { fallbackTitleWhenEmpty: "未命名画布" })).toEqual({
      title: "未命名画布",
      body: "正文",
      hasHeadingPrefix: true,
    });
  });

  it("prevents duplicate titles on legacy notes whose body already starts with # title", () => {
    const legacyBody = "# 旧版笔记\n\n这里是旧版正文";
    expect(composeMarkdownDoc("旧版笔记", legacyBody)).toBe(legacyBody);
    expect(buildRenderableNodeMarkdown("旧版笔记", legacyBody)).toBe(legacyBody);
  });

  it("does not promote fenced code blocks (``` or ~~~) on line 0 into title", () => {
    const codeBacktick = "```ts\nconst x = 1;\n```";
    expect(parseMarkdownDoc(codeBacktick)).toEqual({
      title: "",
      body: codeBacktick,
      hasHeadingPrefix: false,
    });

    const codeTilde = "~~~\nplain block\n~~~";
    expect(parseMarkdownDoc(codeTilde, { fallbackTitleWhenEmpty: "默认标题" })).toEqual({
      title: "默认标题",
      body: codeTilde,
      hasHeadingPrefix: false,
    });
  });

  it("does not promote GFM table rows on line 0 into title", () => {
    const pipedTable = "| 指标 | 数值 |\n| --- | --- |\n| 延迟 | 12ms |";
    expect(parseMarkdownDoc(pipedTable)).toEqual({
      title: "",
      body: pipedTable,
      hasHeadingPrefix: false,
    });

    const borderlessTable = "指标 | 数值\n--- | ---\n延迟 | 12ms";
    expect(parseMarkdownDoc(borderlessTable)).toEqual({
      title: "",
      body: borderlessTable,
      hasHeadingPrefix: false,
    });
  });

  it("applies fallbackTitleWhenEmpty when line 0 is cleared on existing Atlas workspace cards", () => {
    const clearedTitleWithSummary = parseMarkdownDoc("\n保留下来的简介", {
      fallbackTitleWhenEmpty: "既有画布",
    });
    expect(clearedTitleWithSummary).toEqual({
      title: "既有画布",
      body: "保留下来的简介",
      hasHeadingPrefix: false,
    });

    const fullyEmpty = parseMarkdownDoc("", { fallbackTitleWhenEmpty: "未命名画布" });
    expect(fullyEmpty).toEqual({
      title: "未命名画布",
      body: "",
      hasHeadingPrefix: false,
    });

    // Without fallback (e.g. newly created blank card), returns empty title so caller can remove it
    expect(parseMarkdownDoc("   \n")).toEqual({
      title: "",
      body: "",
      hasHeadingPrefix: false,
    });
  });

  it("renders non-empty title as H1 in buildRenderableNodeMarkdown", () => {
    expect(buildRenderableNodeMarkdown("核心结论", "正文段落\n\n## 次级标题")).toBe(
      "# 核心结论\n\n正文段落\n\n## 次级标题",
    );
    expect(buildRenderableNodeMarkdown("仅标题", "")).toBe("# 仅标题");
    expect(buildRenderableNodeMarkdown("", "无标题正文")).toBe("无标题正文");
  });

  it("prepends # only when line 0 does not already start with # or block syntax in ensureMarkdownH1Prefix", () => {
    expect(ensureMarkdownH1Prefix("工作流总结\n\n正文内容")).toBe("# 工作流总结\n\n正文内容");
    expect(ensureMarkdownH1Prefix("# 已有标题\n\n正文内容")).toBe("# 已有标题\n\n正文内容");
    expect(ensureMarkdownH1Prefix("## 二级标题\n正文")).toBe("## 二级标题\n正文");
    expect(ensureMarkdownH1Prefix("```js\nconsole.log(1)\n```")).toBe("```js\nconsole.log(1)\n```");
    expect(ensureMarkdownH1Prefix("| a | b |\n| - | - |")).toBe("| a | b |\n| - | - |");
    expect(ensureMarkdownH1Prefix("   ")).toBe("");
  });

  it("remains fully compatible with convertNodeKind and searchIndex", () => {
    const parsed = parseMarkdownDoc("执行计划\n\n- [ ] 梳理架构\n- [x] 验证单测");
    const note = createNoteNode({
      id: "n-md-1",
      workspaceId: "ws-1",
      title: parsed.title,
      content: parsed.body,
    });

    const convertedTimeline = convertNodeKind(note, "timeline_task");
    expect(convertedTimeline.kind).toBe("timeline_task");
    expect(convertedTimeline.title).toBe("执行计划");
    expect(convertedTimeline.timeline.items.length).toBe(2);

    const ws = createWorkspace({
      id: "ws-1",
      title: "实验画布",
      summary: "简介文本",
    });
    const index = createSearchIndex({ workspaces: [ws], nodes: [note] });
    const hits = index.search("执行计划");
    expect(hits.some((h) => h.id === "n-md-1" && h.matchedField === "title")).toBe(true);
    const bodyHits = index.search("梳理架构");
    expect(bodyHits.some((h) => h.id === "n-md-1" && h.matchedField === "content")).toBe(true);
  });

  it("[P2-3] avoids double-prefixing legacy '# Old' titles, prefixes '#hashtag', and reports exact bodyOffset", () => {
    // Legacy stored title already starting with `# ` must NOT produce `# # Old`
    expect(buildRenderableNodeMarkdown("# Old", "正文段落")).toBe("# Old\n\n正文段落");
    expect(buildRenderableNodeMarkdown("# Old", "")).toBe("# Old");
    expect(buildRenderableNodeMarkdown("# Old", "# Old\n\n正文段落")).toBe("# Old\n\n正文段落");

    // Exact bodyOffset alignment for NoteCard anchor offset shifting (P1-6)
    const plain = buildRenderableNodeMarkdownWithOffset("核心结论", "正文内容");
    expect(plain).toEqual({
      markdown: "# 核心结论\n\n正文内容",
      bodyOffset: "# 核心结论\n\n".length,
    });
    expect(plain.markdown.slice(plain.bodyOffset)).toBe("正文内容");

    const legacy = buildRenderableNodeMarkdownWithOffset("# Old", "正文内容");
    expect(legacy).toEqual({
      markdown: "# Old\n\n正文内容",
      bodyOffset: "# Old\n\n".length,
    });
    expect(legacy.markdown.slice(legacy.bodyOffset)).toBe("正文内容");

    const emptyTitle = buildRenderableNodeMarkdownWithOffset("", "无标题正文");
    expect(emptyTitle).toEqual({ markdown: "无标题正文", bodyOffset: 0 });

    // `#hashtag` (no space after `#`) is NOT an ATX heading -> MUST get `# ` prefixed
    expect(ensureMarkdownH1Prefix("#hashtag\n\n正文")).toBe("# #hashtag\n\n正文");
    expect(ensureMarkdownH1Prefix("#tag 标题\n正文")).toBe("# #tag 标题\n正文");
    expect(ensureMarkdownH1Prefix("# 真正标题\n\n正文")).toBe("# 真正标题\n\n正文");
  });

  it("[P1-4] isolates TimelineTask.description from lossless sidecar node.content and preserves both description and checklist on timeline_task -> note", () => {
    const note = createNoteNode({
      id: "n-tl-sidecar",
      workspaceId: "ws-1",
      title: "季度计划",
      content: "- [ ] 调研架构\n- [x] 完成原型",
    });

    const timeline = convertNodeKind(note, "timeline_task");
    expect(timeline.kind).toBe("timeline_task");
    // Sidecar `node.content` is preserved for lossless undo, while timeline.description starts undefined
    expect(timeline.content).toBe("- [ ] 调研架构\n- [x] 完成原型");
    expect(timeline.timeline.description).toBeUndefined();

    // Editing timeline.description stays in timeline_json (ZERO collision with sidecar node.content)
    const editedTimeline = createTimelineTaskNode({
      ...timeline,
      timeline: {
        ...timeline.timeline,
        description: "本季度重点目标说明",
      },
    });
    expect(isCanvasNode(editedTimeline)).toBe(true);
    expect(editedTimeline.timeline.description).toBe("本季度重点目标说明");

    // SearchIndex indexes timeline.description cleanly
    const ws = createWorkspace({ id: "ws-1", title: "实验画布" });
    const searchIdx = createSearchIndex({ workspaces: [ws], nodes: [editedTimeline] });
    const descHits = searchIdx.search("重点目标说明");
    expect(descHits.some((h) => h.id === "n-tl-sidecar" && h.matchedField === "timeline")).toBe(
      true,
    );

    // Converting timeline_task -> note preserves BOTH timeline.description AND checklist items!
    const backToNote = convertNodeKind(editedTimeline, "note");
    expect(backToNote.kind).toBe("note");
    expect(backToNote.content).toContain("本季度重点目标说明");
    expect(backToNote.content).toContain("- [ ] 调研架构");
    expect(backToNote.content).toContain("- [x] 完成原型");
  });
});
