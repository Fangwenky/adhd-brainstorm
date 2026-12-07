import { describe, expect, it } from "vitest";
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
      { nodeId: "node-a", content: "ABCD", completed: false },
      { nodeId: "node-b", content: "1234", completed: false },
    ]);

    // Abort node-a mid-stream; node-b must continue uninterrupted to completion
    expect(engine.abort("node-a")).toBe(true);
    expect(engine.isStreaming("node-a")).toBe(false);
    expect(engine.activeCount()).toBe(1);

    const tick2 = engine.tick();
    expect(tick2).toEqual([{ nodeId: "node-b", content: "12345678", completed: true }]);
    expect(engine.activeCount()).toBe(0);
  });

  it("guards against NaN charsPerTick and never splits UTF-16 surrogate pairs", () => {
    const engine = new MockStreamEngine(Number.NaN);
    engine.start("emoji-node", "🧠🚀✨完成");

    const tick1 = engine.tick();
    expect(tick1).toEqual([{ nodeId: "emoji-node", content: "🧠🚀✨", completed: false }]);
    expect(tick1[0]?.content.includes("\uFFFD")).toBe(false);

    const tick2 = engine.tick();
    expect(tick2).toEqual([{ nodeId: "emoji-node", content: "🧠🚀✨完成", completed: true }]);
  });
});
