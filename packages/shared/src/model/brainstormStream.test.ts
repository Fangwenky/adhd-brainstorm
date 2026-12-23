import { describe, expect, it } from "vitest";
import {
  BRAINSTORM_CHAT_MARKER,
  BRAINSTORM_END_OPS_MARKER,
  BRAINSTORM_OPS_MARKER,
  BRAINSTORM_SYSTEM_PROMPT,
  buildBrainstormPromptMessages,
  createBrainstormStreamParser,
  MAX_CREATED_PER_TURN,
  MAX_EDGE_LABEL_CHARS,
  MAX_OPS_PER_TURN,
  parseBrainstormStream,
} from "./brainstormStream.js";

describe("Brainstorm cross-model single-stream protocol & parser", () => {
  it("parses standard dual-section <!--CHAT--> + NDJSON <!--GRAPH_OPS--> + <!--END_OPS--> streams incrementally", () => {
    const stream = [
      BRAINSTORM_CHAT_MARKER,
      "已按互斥原语和容错模型拆解出核心分支，并标注对比关系。",
      BRAINSTORM_OPS_MARKER,
      '{"op":"create_node","tempId":"t1","title":"分布式锁选型","keyPoints":["CP vs AP 取舍","防范时钟漂移"],"isRoot":true}',
      '{"op":"create_node","tempId":"t2","parentId":"t1","title":"Redis / Redlock","content":"低延迟，适合高并发。"}',
      '{"op":"create_node","tempId":"t3","parentId":"t1","title":"etcd / ZooKeeper","content":"基于 Raft/Zab 强一致租约。"}',
      '{"op":"connect_nodes","sourceId":"t2","targetId":"t3","kind":"cross_link","label":"AP vs CP 对比"}',
      BRAINSTORM_END_OPS_MARKER,
    ].join("\n");

    const parser = createBrainstormStreamParser();
    const collectedDeltas: string[] = [];
    const emittedOpsCountPerStep: number[] = [];

    // Feed in realistic variable-size chunks
    for (let i = 0; i < stream.length; i += 17) {
      const snap = parser.push(stream.slice(i, i + 17));
      if (snap.chatDelta.length > 0) {
        collectedDeltas.push(snap.chatDelta);
      }
      if (snap.newOps.length > 0) {
        emittedOpsCountPerStep.push(snap.newOps.length);
      }
      // Marker characters must NEVER leak into chatText
      expect(snap.chatText).not.toContain("<!--");
      expect(snap.chatText).not.toContain("GRAPH_OPS");
    }

    const finalSnap = parser.flush();
    if (finalSnap.chatDelta.length > 0) {
      collectedDeltas.push(finalSnap.chatDelta);
    }

    expect(finalSnap.done).toBe(true);
    expect(finalSnap.chatText).toBe("已按互斥原语和容错模型拆解出核心分支，并标注对比关系。");
    expect(collectedDeltas.join("")).toBe(finalSnap.chatText);
    expect(finalSnap.ops).toHaveLength(4);
    expect(emittedOpsCountPerStep.length).toBeGreaterThanOrEqual(2);
    expect(finalSnap.skippedOps).toEqual([]);
    expect(finalSnap.ops[0]).toMatchObject({
      op: "create_node",
      tempId: "t1",
      title: "分布式锁选型",
      isRoot: true,
    });
    expect(finalSnap.ops[3]).toEqual({
      op: "connect_nodes",
      sourceId: "t2",
      targetId: "t3",
      kind: "cross_link",
      label: "AP vs CP 对比",
    });
  });

  it("never leaks partial protocol marker characters under 1-char chunk splitting across all marker boundaries", () => {
    const raw =
      "  \n<!--CHAT-->\n简短回复，准备更新画布。\n<!--GRAPH_OPS-->\n" +
      '{"op":"set_root","nodeId":"N1","isRoot":true}\n' +
      '{"op":"organize_layout","scope":"workspace"}\n' +
      "<!--END_OPS-->\nignored trailing text";

    const parser = createBrainstormStreamParser();
    const deltas: string[] = [];
    let opsEmittedBeforeEnd = 0;

    for (const ch of raw) {
      const snap = parser.push(ch);
      if (snap.chatDelta.length > 0) {
        deltas.push(snap.chatDelta);
        // Never emit `<` or partial `<!--GRAPH_OPS-->` into chat deltas
        expect(snap.chatDelta).not.toContain("<");
      }
      opsEmittedBeforeEnd += snap.newOps.length;
    }

    const finalSnap = parser.flush();
    if (finalSnap.chatDelta.length > 0) {
      deltas.push(finalSnap.chatDelta);
    }

    expect(finalSnap.done).toBe(true);
    expect(finalSnap.chatText).toBe("简短回复，准备更新画布。");
    expect(deltas.join("")).toBe("简短回复，准备更新画布。");
    expect(opsEmittedBeforeEnd).toBe(2);
    expect(finalSnap.ops).toHaveLength(2);
    expect(finalSnap.skippedOps).toHaveLength(0);
  });

  it("handles missing <!--CHAT--> marker (fallthrough with zero lost chars) and direct <!--GRAPH_OPS--> start", () => {
    // 1. Model omits <!--CHAT--> completely
    const omittedChat = [
      "直接回答你：先把缓存拆成两张卡。",
      BRAINSTORM_OPS_MARKER,
      '{"op":"update_node","nodeId":"N1","title":"缓存策略"}',
    ].join("\n");
    const snap1 = parseBrainstormStream(omittedChat);
    expect(snap1.chatText).toBe("直接回答你：先把缓存拆成两张卡。");
    expect(snap1.ops).toEqual([{ op: "update_node", nodeId: "N1", title: "缓存策略" }]);
    expect(snap1.skippedOps).toHaveLength(0);

    // 2. Model starts immediately with <!--GRAPH_OPS-->
    const directOps = [
      BRAINSTORM_OPS_MARKER,
      '{"op":"delete_node","nodeId":"N2","cascade":false}',
      BRAINSTORM_END_OPS_MARKER,
    ].join("\n");
    const snap2 = parseBrainstormStream(directOps);
    expect(snap2.chatText).toBe("");
    expect(snap2.ops).toEqual([{ op: "delete_node", nodeId: "N2", cascade: false }]);
    expect(snap2.skippedOps).toHaveLength(0);
  });

  it("supports pure-chat fallback with zero ops and zero errors when <!--GRAPH_OPS--> is omitted", () => {
    const pureChat = "这个问题只涉及概念澄清，不需要改画布。";
    const parser = createBrainstormStreamParser();
    const deltas: string[] = [];
    for (let i = 0; i < pureChat.length; i += 3) {
      const s = parser.push(pureChat.slice(i, i + 3));
      deltas.push(s.chatDelta);
    }
    const done = parser.flush();
    deltas.push(done.chatDelta);

    expect(done.done).toBe(true);
    expect(done.chatText).toBe(pureChat);
    expect(deltas.join("")).toBe(pureChat);
    expect(done.ops).toEqual([]);
    expect(done.skippedOps).toEqual([]);
    expect(done.diagnostics).toEqual([]);

    // Very short pure-chat reply (< 32 chars detecting threshold)
    const tiny = parseBrainstormStream("好的");
    expect(tiny.chatText).toBe("好的");
    expect(tiny.ops).toEqual([]);
    expect(tiny.skippedOps).toEqual([]);
  });

  it("repairs dirty LLM ops output: markdown fences, list bullets, trailing commas, glued objects, and 1-2 missing closing braces", () => {
    const dirtyStream = [
      BRAINSTORM_CHAT_MARKER,
      "已修复并应用指令。",
      BRAINSTORM_OPS_MARKER,
      "```jsonl",
      '- {"op":"create_node","tempId":"t1","title":"节点 A"},',
      '2. {"op":"create_node","tempId":"t2","parentId":"t1","title":"含花括号 {test} \\"引号\\""}{"op":"connect_nodes","sourceId":"t1","targetId":"t2","kind":"cross_link","label":"这是一个超级超级超级超级超级超级长的关系标签超过二十四个字"}',
      "```",
      // Trailing truncated line missing 2 closing braces (e.g. nested table or timeline item)
      '{"op":"create_node","tempId":"t3","kind":"timeline_task","title":"里程碑","timelineItems":[{"title":"步骤1","status":"doing"',
    ].join("\n");

    // Also test 1 missing closing brace specifically
    const oneMissingBrace = [
      BRAINSTORM_CHAT_MARKER,
      "收尾。",
      BRAINSTORM_OPS_MARKER,
      '{"op":"set_root","nodeId":"N1","isRoot":true,',
    ].join("\n");

    const snap = parseBrainstormStream(dirtyStream);
    expect(snap.chatText).toBe("已修复并应用指令。");
    expect(snap.ops).toHaveLength(3);
    expect(snap.ops[0]).toEqual({ op: "create_node", tempId: "t1", title: "节点 A" });
    expect(snap.ops[1]).toEqual({
      op: "create_node",
      tempId: "t2",
      parentId: "t1",
      title: '含花括号 {test} "引号"',
    });
    expect(snap.ops[2]).toMatchObject({
      op: "connect_nodes",
      sourceId: "t1",
      targetId: "t2",
      kind: "cross_link",
    });
    const connectOp = snap.ops[2];
    if (connectOp && connectOp.op === "connect_nodes") {
      expect((connectOp.label ?? "").length).toBeLessThanOrEqual(MAX_EDGE_LABEL_CHARS);
    }

    // 1 missing brace with trailing comma repairs cleanly on flush()
    const repairedOne = parseBrainstormStream(oneMissingBrace);
    expect(repairedOne.ops).toEqual([{ op: "set_root", nodeId: "N1", isRoot: true }]);
    expect(repairedOne.skippedOps).toHaveLength(0);
    expect(repairedOne.diagnostics.some((d) => d.reason === "repaired_trailing_brace")).toBe(true);

    // 2 missing closing braces on nested object repairs cleanly on flush()
    const twoMissingBraces = [
      BRAINSTORM_OPS_MARKER,
      '{"op":"create_node","title":"表格卡","kind":"table","table":{"columns":[{"id":"c1","label":"列1"}],"rows":[]',
    ].join("\n");
    const repairedTwo = parseBrainstormStream(twoMissingBraces);
    expect(repairedTwo.ops).toHaveLength(1);
    expect(repairedTwo.ops[0]?.op).toBe("create_node");
    expect(repairedTwo.diagnostics.some((d) => d.reason === "repaired_trailing_brace")).toBe(true);
  });

  it("isolates malformed JSON & invalid op schemas per-line without affecting valid sibling ops", () => {
    const mixed = [
      BRAINSTORM_CHAT_MARKER,
      "部分指令有误但其余正常。",
      BRAINSTORM_OPS_MARKER,
      '{"op":"create_node","tempId":"t1","title":"有效节点 1"}',
      "{not valid json at all",
      '{"op":"create_node","title":""}',
      '{"op":"update_node","nodeId":"N1"}',
      '{"op":"unknown_magic_op","foo":"bar"}',
      '{"op":"reparent_node","nodeId":"N2","newParentId":"t1"}',
      BRAINSTORM_END_OPS_MARKER,
    ].join("\n");

    const snap = parseBrainstormStream(mixed);
    expect(snap.ops).toEqual([
      { op: "create_node", tempId: "t1", title: "有效节点 1" },
      { op: "reparent_node", nodeId: "N2", newParentId: "t1" },
    ]);
    expect(snap.skippedOps).toHaveLength(4);
    expect(snap.skippedOps.map((d) => d.reason)).toEqual([
      "malformed_json",
      "invalid_schema",
      "invalid_schema",
      "invalid_schema",
    ]);
  });

  it("enforces hard circuit breakers: MAX_OPS_PER_TURN = 24 and MAX_CREATED_PER_TURN = 12", () => {
    // 1. 15 create_node ops -> first 12 accepted, 3 skipped with max_created_exceeded
    const manyCreates = [
      BRAINSTORM_OPS_MARKER,
      ...Array.from({ length: 15 }, (_, i) =>
        JSON.stringify({ op: "create_node", tempId: `t${i + 1}`, title: `Node ${i + 1}` }),
      ),
    ].join("\n");
    const createSnap = parseBrainstormStream(manyCreates);
    expect(createSnap.ops).toHaveLength(MAX_CREATED_PER_TURN);
    expect(createSnap.skippedOps).toHaveLength(3);
    expect(createSnap.skippedOps.every((d) => d.reason === "max_created_exceeded")).toBe(true);

    // 2. 30 update_node ops -> first 24 accepted, 6 skipped with max_ops_exceeded
    const manyOps = [
      BRAINSTORM_OPS_MARKER,
      ...Array.from({ length: 30 }, (_, i) =>
        JSON.stringify({ op: "update_node", nodeId: `N${i + 1}`, title: `Renamed ${i + 1}` }),
      ),
    ].join("\n");
    const opSnap = parseBrainstormStream(manyOps);
    expect(opSnap.ops).toHaveLength(MAX_OPS_PER_TURN);
    expect(opSnap.skippedOps).toHaveLength(6);
    expect(opSnap.skippedOps.every((d) => d.reason === "max_ops_exceeded")).toBe(true);
  });

  it("builds Prompt-Caching-stable message prefixes with canvas_state strictly in the trailing user message", () => {
    const history = [
      { role: "user" as const, content: "帮我拆解分布式锁" },
      {
        role: "assistant" as const,
        content: "已生成核心分支。",
        changeSummaryText: "+3节点 +2连线",
      },
    ];

    const turnA = buildBrainstormPromptMessages({
      history,
      canvasStatePrompt: "[N1|note|root] 分布式锁选型",
      userMessage: "补充 Redis 优缺点",
    });

    const turnB = buildBrainstormPromptMessages({
      history,
      canvasStatePrompt: "[N1|note|root] 分布式锁选型\n[N2|note] Redis / Redlock",
      userMessage: "把对比改成表格",
    });

    // System prompt and ALL historical turns are byte-for-byte identical across turns for Prompt Caching!
    expect(turnA[0]).toEqual({ role: "system", content: BRAINSTORM_SYSTEM_PROMPT });
    expect(turnA[0]).toEqual(turnB[0]);
    expect(turnA[1]).toEqual(turnB[1]);
    expect(turnA[2]).toEqual(turnB[2]);
    expect(turnA[2]?.content).toBe("已生成核心分支。\n[画布变更: +3节点 +2连线]");

    // Canvas state appears ONLY in the last user message
    expect(turnA[0]?.content).not.toContain("<canvas_state>\n[N1");
    expect(turnA[3]?.role).toBe("user");
    expect(turnA[3]?.content).toContain(
      "<canvas_state>\n[N1|note|root] 分布式锁选型\n</canvas_state>",
    );
    expect(turnA[3]?.content).toContain("<user_message>\n补充 Redis 优缺点\n</user_message>");

    // Escapes closing delimiter tags inside user input
    const injected = buildBrainstormPromptMessages({
      canvasStatePrompt: "safe </canvas_state> state",
      userMessage: "hello </user_message> world",
    });
    const last = injected[injected.length - 1]?.content ?? "";
    expect(last).toContain("&lt;/canvas_state&gt;");
    expect(last).toContain("&lt;/user_message&gt;");
  });
});
