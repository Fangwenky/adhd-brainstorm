import { describe, expect, it } from "vitest";
import {
  createStructuredOutputParser,
  extractFallbackKeyPoints,
  parseStructuredOutput,
  STRUCTURED_DETAIL_MARKER,
  STRUCTURED_OUTPUT_SYSTEM_PROMPT,
  STRUCTURED_POINTS_MARKER,
} from "./structuredOutput.js";

describe("Plan-A streaming structured output parser (<!--POINTS--> / <!--DETAIL-->)", () => {
  it("exports the lightweight system prompt format instruction with exact markers", () => {
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain(STRUCTURED_POINTS_MARKER);
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain(STRUCTURED_DETAIL_MARKER);
  });

  it("parses standard Plan-A responses cleanly without leaking any protocol markers", () => {
    const raw = [
      "<!--POINTS-->",
      "- 新奇刺激会放大奖赏预测误差",
      "- 拆小任务可缩短反馈延迟",
      "- 切换环境有助于打破启动瘫痪",
      "<!--DETAIL-->",
      "## 详细解释",
      "",
      "ADHD 大脑对即时多巴胺反馈高度敏感，因此将任务拆解为 10 分钟可见结果最有效。",
    ].join("\n");

    const result = parseStructuredOutput(raw);
    expect(result.done).toBe(true);
    expect(result.usedFallback).toBe(false);
    expect(result.keyPointsSource).toBe("stream");
    expect(result.keyPoints).toEqual([
      "新奇刺激会放大奖赏预测误差",
      "拆小任务可缩短反馈延迟",
      "切换环境有助于打破启动瘫痪",
    ]);
    expect(result.detailMarkdown).toBe(
      "## 详细解释\n\nADHD 大脑对即时多巴胺反馈高度敏感，因此将任务拆解为 10 分钟可见结果最有效。",
    );
    expect(result.detailMarkdown).not.toContain(STRUCTURED_POINTS_MARKER);
    expect(result.detailMarkdown).not.toContain(STRUCTURED_DETAIL_MARKER);
  });

  it("handles 1-character-at-a-time chunking with split markers and zero marker leakage", () => {
    const raw = [
      "  \n<!--POINTS-->\n",
      "- First **bold** takeaway\n",
      "- Second takeaway with `code`\n",
      "<!--DETAIL-->\n",
      "Paragraph one.\n",
      "<!--DETAIL-->\n",
      "Paragraph two with <em>real html</em>.",
    ].join("");

    const parser = createStructuredOutputParser();
    let streamedDetail = "";

    for (const ch of raw) {
      const snap = parser.push(ch);
      streamedDetail += snap.detailDelta;
      // At EVERY single intermediate character step, neither protocol tag nor partial `<!--POI`/`<!--DET` leaks!
      expect(snap.detailMarkdown).not.toContain("<!--POI");
      expect(snap.detailMarkdown).not.toContain("<!--DET");
      expect(snap.detailDelta).not.toContain("<!--POI");
      expect(snap.detailDelta).not.toContain("<!--DET");
      for (const point of snap.keyPoints) {
        expect(point).not.toContain("<!--");
      }
    }

    const finalSnap = parser.finish();
    streamedDetail += finalSnap.detailDelta;

    expect(streamedDetail).toBe(finalSnap.detailMarkdown);
    expect(finalSnap.usedFallback).toBe(false);
    expect(finalSnap.keyPointsSource).toBe("stream");
    expect(finalSnap.keyPoints).toEqual(["First bold takeaway", "Second takeaway with code"]);
    expect(finalSnap.detailMarkdown).toBe("Paragraph one.\nParagraph two with <em>real html</em>.");
  });

  it("transitions losslessly to FallbackRaw within 64 chars with zero dropped characters for non-compliant models", () => {
    // Case 1: Immediate prose mismatch (1 char at a time)
    const plainText =
      "直接输出完整回答，完全不遵循协议标记。第二句话包含更多细节用于回退要点提取。\n- 列表条目一\n- 列表条目二";
    const p1 = createStructuredOutputParser();
    let acc1 = "";
    let enteredFallbackAt = -1;

    for (let i = 0; i < plainText.length; i += 1) {
      const snap = p1.push(plainText[i] ?? "");
      acc1 += snap.detailDelta;
      if (snap.phase === "fallback_raw" && enteredFallbackAt === -1) {
        enteredFallbackAt = i + 1;
      }
    }
    const done1 = p1.finish();
    acc1 += done1.detailDelta;

    expect(enteredFallbackAt).toBeGreaterThan(0);
    expect(enteredFallbackAt).toBeLessThanOrEqual(64);
    expect(done1.usedFallback).toBe(true);
    expect(done1.keyPointsSource).toBe("fallback");
    expect(done1.detailMarkdown).toBe(plainText);
    expect(acc1).toBe(plainText);
    expect(done1.keyPoints.length).toBeGreaterThan(0);

    // Case 2: Looks like marker prefix `<!--POIN` then diverges -> zero dropped chars!
    const deceptive = "<!--POIN_NOT_A_MARKER--> actual content stays intact";
    const p2 = createStructuredOutputParser();
    let acc2 = "";
    for (const ch of deceptive) {
      acc2 += p2.push(ch).detailDelta;
    }
    const done2 = p2.finish();
    acc2 += done2.detailDelta;
    expect(done2.usedFallback).toBe(true);
    expect(done2.detailMarkdown).toBe(deceptive);
    expect(acc2).toBe(deceptive);

    // Case 3: Leading whitespace exceeding 64 chars -> flushes losslessly at 64 chars
    const padded = `${" ".repeat(70)}after padding`;
    const p3 = createStructuredOutputParser();
    let acc3 = "";
    for (const ch of padded) {
      acc3 += p3.push(ch).detailDelta;
    }
    const done3 = p3.finish();
    acc3 += done3.detailDelta;
    expect(done3.usedFallback).toBe(true);
    expect(done3.detailMarkdown).toBe(padded);
    expect(acc3).toBe(padded);
  });

  it("repairs truncated streams that end in <!--POINTS--> without <!--DETAIL-->", () => {
    const truncated = "<!--POINTS-->\n- 第一条要点\n- 第二条要点";
    const result = parseStructuredOutput(truncated);
    expect(result.done).toBe(true);
    expect(result.keyPoints).toEqual(["第一条要点", "第二条要点"]);
    expect(result.keyPointsSource).toBe("stream");
    // Detail is backfilled so expanding the card is never blank.
    expect(result.detailMarkdown).toContain("第一条要点");
    expect(result.detailMarkdown).toContain("第二条要点");
  });

  it("extracts fallback key points from historical v0.1 Markdown cards without mutating content", () => {
    const v01Markdown = [
      "## 为什么会有启动困难",
      "",
      "```ts",
      "// Code block comments should never become key points",
      "const ignored = true;",
      "```",
      "",
      "- **低反馈密度**会让前额叶难以启动。",
      "- 把任务缩小到 `5 分钟` 能快速建立正反馈。",
      "- 外部提示比纯意志力更稳定。",
      "- 重复条目：外部提示比纯意志力更稳定。",
      "- 第四条额外要点。",
      "- 第五条会被截断在 maxPoints=4 之外。",
    ].join("\n");

    const originalCopy = v01Markdown;
    const points = extractFallbackKeyPoints(v01Markdown, 4);

    expect(v01Markdown).toBe(originalCopy);
    expect(points).toHaveLength(4);
    expect(points[0]).toBe("为什么会有启动困难");
    expect(points[1]).toBe("低反馈密度会让前额叶难以启动。");
    expect(points[2]).toBe("把任务缩小到 5 分钟 能快速建立正反馈。");
    expect(points[3]).toBe("外部提示比纯意志力更稳定。");
    expect(points.join(" ")).not.toContain("ignored");

    // Prose-only fallback splits sentences cleanly
    const proseOnly = "第一句解释核心原因。第二句给出具体动作！第三句补充边界条件。";
    expect(extractFallbackKeyPoints(proseOnly, 2)).toEqual([
      "第一句解释核心原因。",
      "第二句给出具体动作！",
    ]);
  });
});
