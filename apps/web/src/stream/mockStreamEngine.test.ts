import { describe, expect, it } from "vitest";
import { buildMockAiAnswer } from "../data/demoDataset.js";
import { MockStreamEngine } from "./mockStreamEngine.js";

describe("MockStreamEngine", () => {
  it("streams multiple nodes concurrently and allows independent abort without disrupting siblings", () => {
    const engine = new MockStreamEngine(4);
    engine.start("node-a", "ABCDEFGHIJKL");
    engine.start("node-b", "12345678");

    expect(engine.activeCount()).toBe(2);
    expect(engine.isStreaming("node-a")).toBe(true);
    expect(engine.isStreaming("node-b")).toBe(true);

    const tick1 = engine.tick();
    expect(tick1).toEqual([
      { nodeId: "node-a", streamMode: "ai_branch", content: "ABCD", completed: false },
      { nodeId: "node-b", streamMode: "ai_branch", content: "1234", completed: false },
    ]);

    // Abort node-a mid-stream; node-b must continue uninterrupted to completion
    expect(engine.abort("node-a")).toBe(true);
    expect(engine.isStreaming("node-a")).toBe(false);
    expect(engine.activeCount()).toBe(1);

    const tick2 = engine.tick();
    expect(tick2).toEqual([
      { nodeId: "node-b", streamMode: "ai_branch", content: "12345678", completed: true },
    ]);
    expect(engine.activeCount()).toBe(0);
  });

  it("guards against NaN charsPerTick and never splits UTF-16 surrogate pairs", () => {
    const engine = new MockStreamEngine(Number.NaN);
    engine.start("emoji-node", "🧠🚀✨完成");

    const tick1 = engine.tick();
    expect(tick1).toEqual([
      { nodeId: "emoji-node", streamMode: "ai_branch", content: "🧠🚀✨", completed: false },
    ]);
    expect(tick1[0]?.content.includes("\uFFFD")).toBe(false);

    const tick2 = engine.tick();
    expect(tick2).toEqual([
      { nodeId: "emoji-node", streamMode: "ai_branch", content: "🧠🚀✨完成", completed: true },
    ]);
  });

  it("streams Plan-A demo responses through createStructuredOutputParser with zero marker leakage, live keyPoints, and rich Markdown", () => {
    const engine = new MockStreamEngine(7);
    const planAAnswer = buildMockAiAnswer("如何利用空间结构减轻工作记忆负担？");
    expect(planAAnswer).toContain("<!--POINTS-->");
    expect(planAAnswer).toContain("<!--DETAIL-->");

    engine.start("plan-a-node", planAAnswer);
    let sawLiveKeyPointsBeforeDetail = false;
    let finalUpdate: ReturnType<MockStreamEngine["tick"]>[number] | undefined;

    while (engine.activeCount() > 0) {
      const updates = engine.tick();
      const upd = updates[0];
      expect(upd).toBeDefined();
      if (!upd) break;
      expect(upd.content).not.toContain("<!--POINTS");
      expect(upd.content).not.toContain("<!--DETAIL");
      if ((upd.keyPoints?.length ?? 0) > 0 && upd.content.length === 0) {
        sawLiveKeyPointsBeforeDetail = true;
      }
      finalUpdate = upd;
    }

    expect(sawLiveKeyPointsBeforeDetail).toBe(true);
    expect(finalUpdate?.completed).toBe(true);
    expect(finalUpdate?.keyPointsSource).toBe("stream");
    expect(finalUpdate?.keyPoints?.length).toBeGreaterThanOrEqual(3);
    expect(finalUpdate?.content).toContain("### ");
    expect(finalUpdate?.content).toContain("| 维度 |");
    expect(finalUpdate?.content).toContain("```ts");
  });

  it("[PR12 R2 P2-9] does not prematurely emit keyPointsSource: 'stream' while still in detecting phase", () => {
    const engine = new MockStreamEngine(4);
    engine.start("detect-node", "<!--POINTS-->\n- Point A\n<!--DETAIL-->\nBody");

    // Tick 1 consumes "<!--" -> parser is still in "detecting" phase
    const tick1 = engine.tick();
    expect(tick1).toHaveLength(1);
    expect(tick1[0]?.completed).toBe(false);
    expect(tick1[0]?.keyPointsSource).toBeUndefined();
    expect(tick1[0]?.keyPoints).toBeUndefined();
  });
});
