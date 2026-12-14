import { describe, expect, it } from "vitest";
import { AI_META_BOUNDS, isAiNodeMeta } from "../schema/domain.js";
import {
  createStructuredOutputParser,
  extractFallbackKeyPoints,
  parseStructuredOutput,
  STRUCTURED_DETAIL_MARKER,
  STRUCTURED_OUTPUT_SYSTEM_PROMPT,
  STRUCTURED_POINTS_MARKER,
} from "./structuredOutput.js";

describe("Plan-A streaming structured output parser (<!--POINTS--> / <!--DETAIL-->)", () => {
  it("exports the v0.3.2 concise ADHD-friendly system prompt with exact markers and length bounds", () => {
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain(STRUCTURED_POINTS_MARKER);
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain(STRUCTURED_DETAIL_MARKER);
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain("3 bullets (max 4)");
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain("24 Chinese characters");
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain("16 English words");
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain("at most 300 Chinese characters");
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain("at most 1200");
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain('At most 3 "###" sections');
    expect(STRUCTURED_OUTPUT_SYSTEM_PROMPT).toContain("No preamble");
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

  it("[PR11 R2 P1-7] drops truncated <!--DET prefixes in in_points and never swallows trailing < during DoneRepair", () => {
    // 1. Stream ends mid-marker `<!--DET` before `<!--DETAIL-->` arrives -> NEVER leaks into keyPoints!
    const truncatedMarker = "<!--POINTS-->\n- 第一条结论\n- 第二条结论\n<!--DET";
    const single = parseStructuredOutput(truncatedMarker);
    const charByCharParser = createStructuredOutputParser();
    for (const ch of truncatedMarker) {
      charByCharParser.push(ch);
    }
    const streamed = charByCharParser.finish();

    expect(single.keyPoints).toEqual(["第一条结论", "第二条结论"]);
    expect(streamed.keyPoints).toEqual(["第一条结论", "第二条结论"]);
    expect(single.detailMarkdown).not.toContain("<!--DET");
    expect(streamed.detailMarkdown).toBe(single.detailMarkdown);

    // 2. DoneRepair backfilling text ending with `<` MUST NOT swallow the trailing `<`!
    const trailingLt = "<!--POINTS-->\n- Condition a < b\n- Trailing check x <";
    const repairedSingle = parseStructuredOutput(trailingLt);
    const repairedStreamParser = createStructuredOutputParser();
    let acc = "";
    for (const ch of trailingLt) {
      acc += repairedStreamParser.push(ch).detailDelta;
    }
    const repairedStream = repairedStreamParser.finish();
    acc += repairedStream.detailDelta;

    expect(repairedSingle.detailMarkdown).toBe("- Condition a < b\n- Trailing check x <");
    expect(repairedStream.detailMarkdown).toBe(repairedSingle.detailMarkdown);
    expect(acc).toBe(repairedStream.detailMarkdown);
    expect(repairedSingle.keyPoints).toEqual(["Condition a < b", "Trailing check x <"]);
  });

  it("[PR11 R2 P1-8] strictly enforces AI_META_BOUNDS (<= 20 points, <= 500 UTF-16 chars, surrogate-pair safe) on streamed keyPoints", () => {
    const emojiFiller = "🚀".repeat(300); // 600 UTF-16 code units (300 surrogate pairs)
    const manyPoints = Array.from({ length: 30 }, (_, i) => `- Point ${i + 1}: ${emojiFiller}`);
    const raw = ["<!--POINTS-->", ...manyPoints, "<!--DETAIL-->", "Body text."].join("\n");

    const parsed = parseStructuredOutput(raw, { maxKeyPoints: 50 });
    expect(parsed.keyPoints).toHaveLength(AI_META_BOUNDS.maxKeyPoints);
    for (const point of parsed.keyPoints) {
      expect(point.length).toBeLessThanOrEqual(AI_META_BOUNDS.maxKeyPointChars);
      // Verify no unpaired high/low surrogates
      for (let i = 0; i < point.length; i += 1) {
        const code = point.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = point.charCodeAt(i + 1);
          expect(next).toBeGreaterThanOrEqual(0xdc00);
          expect(next).toBeLessThanOrEqual(0xdfff);
          i += 1;
        }
      }
    }

    // Produced aiMeta MUST pass strict isAiNodeMeta contract!
    expect(
      isAiNodeMeta({
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: [...parsed.keyPoints],
        keyPointsSource: parsed.keyPointsSource,
      }),
    ).toBe(true);
  });

  it("[PR11 R2 P1-9] preserves markers inside ``` / ~~~ fences & inline code spans and guarantees 100% 1-char vs single-chunk equivalence", () => {
    const cases: Array<{
      readonly name: string;
      readonly input: string;
      readonly expectedDetail: string;
    }> = [
      {
        name: "markers inside ``` fence, ~~~ fence with inner ```, and inline backticks",
        input: [
          "<!--POINTS-->",
          "- Protocol guide",
          "<!--DETAIL-->",
          "Inline example: `<!--DETAIL-->` and ``<!--POINTS-->`` and ```<!--DETAIL-->```.",
          "",
          "```html",
          "<!--POINTS-->",
          "<!--DETAIL-->",
          "```",
          "",
          "~~~md",
          "```",
          "<!--DETAIL-->",
          "~~~",
          "",
          "<!--DETAIL-->",
          "<!--POINTS-->",
          "After real markers.",
        ].join("\n"),
        expectedDetail: [
          "Inline example: `<!--DETAIL-->` and ``<!--POINTS-->`` and ```<!--DETAIL-->```.",
          "",
          "```html",
          "<!--POINTS-->",
          "<!--DETAIL-->",
          "```",
          "",
          "~~~md",
          "```",
          "<!--DETAIL-->",
          "~~~",
          "",
          "After real markers.",
        ].join("\n"),
      },
      {
        name: "inline marker at end of non-empty line preserves trailing newline",
        input: "<!--POINTS-->\n- A\n<!--DETAIL-->\nHello <!--DETAIL-->\nNext line",
        expectedDetail: "Hello \nNext line",
      },
      {
        name: "consecutive standalone markers with spaces and CRLF",
        input:
          "<!--POINTS-->\r\n- A\r\n<!--DETAIL-->\r\nLine 1\r\n  <!--DETAIL-->  \r\n<!--POINTS-->\r\nLine 2",
        expectedDetail: "Line 1\r\nLine 2",
      },
      {
        name: "trailing < inside detail is preserved on finish",
        input: "<!--POINTS-->\n- A\n<!--DETAIL-->\nValue x <",
        expectedDetail: "Value x <",
      },
    ];

    for (const testCase of cases) {
      const single = parseStructuredOutput(testCase.input);
      const p = createStructuredOutputParser();
      let streamedDetail = "";
      for (const ch of testCase.input) {
        streamedDetail += p.push(ch).detailDelta;
      }
      const finalSnap = p.finish();
      streamedDetail += finalSnap.detailDelta;

      expect(single.detailMarkdown, `${testCase.name} (single)`).toBe(testCase.expectedDetail);
      expect(finalSnap.detailMarkdown, `${testCase.name} (1-char)`).toBe(single.detailMarkdown);
      expect(streamedDetail, `${testCase.name} (delta sum)`).toBe(single.detailMarkdown);
      expect(finalSnap.keyPoints, `${testCase.name} (keyPoints)`).toEqual(single.keyPoints);
      expect(finalSnap.usedFallback, `${testCase.name} (usedFallback)`).toBe(single.usedFallback);
    }
  });

  it("[PR11 R2 P2-3] preserves snake_case & arithmetic *, avoids splitting URLs with ?/!, filters punctuation-only, guards NaN, and keeps 64-char whitespace threshold chunk-equivalent", () => {
    // 1. snake_case and `*` arithmetic expressions are NOT mangled by stripInlineMarkdown
    const rawIdentifiers = [
      "<!--POINTS-->",
      "- Keep foo_bar_baz and compute 2 * 3 * 4 = 24 with **bold** and _italic_.",
      "<!--DETAIL-->",
      "Body.",
    ].join("\n");
    const parsedIds = parseStructuredOutput(rawIdentifiers);
    expect(parsedIds.keyPoints).toEqual([
      "Keep foo_bar_baz and compute 2 * 3 * 4 = 24 with bold and italic.",
    ]);

    // 2. extractFallbackKeyPoints never splits inside URLs with ? or ! and filters punctuation-only fragments
    const urlProse = [
      "...",
      "!!!",
      "---",
      "Read https://example.com/search?q=adhd&mode=1!fast for full benchmarks. Next takeaway works cleanly.",
    ].join("\n");
    const fallbackPoints = extractFallbackKeyPoints(urlProse, 4);
    expect(fallbackPoints).toEqual([
      "Read https://example.com/search?q=adhd&mode=1!fast for full benchmarks.",
      "Next takeaway works cleanly.",
    ]);

    // 3. NaN / invalid numeric options are guarded cleanly
    expect(extractFallbackKeyPoints("Valid sentence one.", Number.NaN)).toEqual([
      "Valid sentence one.",
    ]);
    const nanOptParsed = parseStructuredOutput("<!--POINTS-->\n- A\n<!--DETAIL-->\nBody", {
      maxKeyPoints: Number.NaN,
      detectMaxChars: Number.NaN,
    });
    expect(nanOptParsed.keyPoints).toEqual(["A"]);
    expect(nanOptParsed.detailMarkdown).toBe("Body");

    // 4. Chunk-equivalence when leading whitespace + `<!--POINTS-->` sits right at / crosses 64-char threshold
    for (const spaces of [51, 52, 60]) {
      const payload = `${" ".repeat(spaces)}<!--POINTS-->\n- Point A\n<!--DETAIL-->\nBody text`;
      const single = parseStructuredOutput(payload);
      const p = createStructuredOutputParser();
      let acc = "";
      for (const ch of payload) {
        acc += p.push(ch).detailDelta;
      }
      const streamed = p.finish();
      acc += streamed.detailDelta;

      expect(streamed.usedFallback, `spaces=${spaces}`).toBe(single.usedFallback);
      expect(streamed.detailMarkdown, `spaces=${spaces}`).toBe(single.detailMarkdown);
      expect(acc, `spaces=${spaces}`).toBe(single.detailMarkdown);
      expect(streamed.keyPoints, `spaces=${spaces}`).toEqual(single.keyPoints);
      // 51 + 13 = 64 <= 64 -> protocol recognized; 52 + 13 = 65 > 64 -> lossless fallback_raw
      expect(single.usedFallback, `spaces=${spaces} fallback expectation`).toBe(spaces > 51);
    }
  });

  it("[PR11 R2 P2 follow-up] enforces CommonMark 0-3 leading spaces on fences, filters truncated <!--POINTS in DoneRepair, and splits Chinese semicolon ；", () => {
    // 1. CommonMark 0-3 leading spaces on ``` / ~~~ fences ARE recognized; 4+ spaces are NOT fences
    const indentedFence = [
      "<!--POINTS-->",
      "- Indented fence rule",
      "<!--DETAIL-->",
      "   ```html",
      "<!--DETAIL-->",
      "   ```",
      "   ~~~md",
      "<!--POINTS-->",
      "   ~~~",
      "    ```",
      "<!--DETAIL-->",
      "After 4-space non-fence.",
    ].join("\n");
    const singleFence = parseStructuredOutput(indentedFence);
    const streamFenceParser = createStructuredOutputParser();
    let streamedAcc = "";
    for (const ch of indentedFence) {
      streamedAcc += streamFenceParser.push(ch).detailDelta;
    }
    const streamedFence = streamFenceParser.finish();
    streamedAcc += streamedFence.detailDelta;

    const expectedFenceDetail = [
      "   ```html",
      "<!--DETAIL-->",
      "   ```",
      "   ~~~md",
      "<!--POINTS-->",
      "   ~~~",
      "    ```",
      "After 4-space non-fence.",
    ].join("\n");
    expect(singleFence.detailMarkdown).toBe(expectedFenceDetail);
    expect(streamedFence.detailMarkdown).toBe(expectedFenceDetail);
    expect(streamedAcc).toBe(expectedFenceDetail);

    // Also verify extractFallbackKeyPoints respects 0-3 space fences (ignores lines inside 3-space fence, does not swallow after 4-space)
    const fallbackWithIndentedFence = [
      "   ```ts",
      "- inside-3-space-fence-ignored",
      "   ```",
      "第一条关键结论；第二条补充说明；第三条落地动作。",
    ].join("\n");
    expect(extractFallbackKeyPoints(fallbackWithIndentedFence, 4)).toEqual([
      "第一条关键结论；",
      "第二条补充说明；",
      "第三条落地动作。",
    ]);

    // 2. DoneRepair filters truncated `<!--POINTS` prefixes identically to `<!--DETAIL`
    const truncatedPointsTail = "<!--POINTS-->\n- Keep point one\n<!--POIN";
    const repaired = parseStructuredOutput(truncatedPointsTail);
    expect(repaired.keyPoints).toEqual(["Keep point one"]);
    expect(repaired.detailMarkdown).not.toContain("<!--POIN");
  });
});
