import type {
  AdapterKind,
  AdapterRuntimeContext,
  ContextMessage,
  ModelAdapter,
  StreamChunk,
  StreamRequest,
  SyncEdgeRecord,
  SyncNodeRecord,
  SyncProviderProfileRecord,
} from "@adhd-brainstorm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import { type PutEntityOptions, parseStoredAiNodeMeta } from "../adapters/storage.js";
import { StreamCoordinator, type StreamCoordinatorEvent } from "./streamCoordinator.js";

function makeNode(
  id: string,
  overrides: Partial<SyncNodeRecord> = {},
): Omit<
  SyncNodeRecord,
  "created_at" | "updated_at" | "deleted_at" | "client_rev" | "client_id" | "seq"
> &
  Partial<SyncNodeRecord> {
  return {
    id,
    workspace_id: "ws-stream",
    kind: "ai_branch",
    parent_id: null,
    x: 0,
    y: 0,
    width: 360,
    height: null,
    title: `Node ${id}`,
    prompt: `Prompt for ${id}`,
    content: "",
    summary: "",
    source_selection_json: null,
    timeline_json: null,
    ai_meta_json: null,
    collapsed: 0,
    ...overrides,
  };
}

function makeEdge(
  id: string,
  sourceNodeId: string,
  targetNodeId: string,
): Omit<
  SyncEdgeRecord,
  "created_at" | "updated_at" | "deleted_at" | "client_rev" | "client_id" | "seq"
> {
  return {
    id,
    workspace_id: "ws-stream",
    source_node_id: sourceNodeId,
    target_node_id: targetNodeId,
    kind: "branch",
    label: "",
  };
}

function makeProfile(
  id: string,
  adapterKind: AdapterKind,
  model: string,
): Omit<
  SyncProviderProfileRecord,
  "created_at" | "updated_at" | "deleted_at" | "client_rev" | "client_id" | "seq"
> {
  return {
    id,
    name: `Profile ${id}`,
    adapter_kind: adapterKind,
    base_url: "https://mock.provider",
    default_model: model,
    config_json: "{}",
    encrypted_secret: null,
    sync_scope: "cloud",
  };
}

class Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve!: (value: T) => void;
  constructor() {
    this.promise = new Promise<T>((resolve) => {
      this.resolve = resolve;
    });
  }
}

describe("StreamCoordinator concurrent orchestration", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs 3 concurrent streams across different protocols simultaneously and FIFO-dequeues overflow beyond maxConcurrent", async () => {
    const storage = new MemoryStorage({ clientId: "client-stream" });
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-openai", "openai_compat", "gpt-4o"),
    );
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-claude", "anthropic", "claude-sonnet"),
    );
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-gemini", "gemini", "gemini-2.5-pro"),
    );

    for (const id of ["b1", "b2", "b3", "b4", "b5"]) {
      await storage.putEntity("nodes", makeNode(id, { prompt: `Question ${id}` }), {
        skipOutbox: true,
      });
    }

    const startOrder: string[] = [];
    const gates = new Map<string, Deferred<void>>();
    const startedSignals = new Map<string, Deferred<void>>();
    for (const id of ["b1", "b2", "b3", "b4", "b5"]) {
      gates.set(id, new Deferred<void>());
      startedSignals.set(id, new Deferred<void>());
    }

    const makeControllableAdapter = (kind: AdapterKind): ModelAdapter => ({
      kind,
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        startOrder.push(`${req.nodeId}:${kind}`);
        startedSignals.get(req.nodeId)?.resolve();
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: `[${kind}] ` };
        await gates.get(req.nodeId)?.promise;
        yield { type: "delta", text: `done-${req.nodeId}` };
        yield { type: "done", finishReason: "stop" };
      },
    });

    const adapters = new Map<AdapterKind, ModelAdapter>([
      ["openai_compat", makeControllableAdapter("openai_compat")],
      ["anthropic", makeControllableAdapter("anthropic")],
      ["gemini", makeControllableAdapter("gemini")],
    ]);

    let pushCount = 0;
    const coordinator = new StreamCoordinator({
      storage,
      adapters,
      maxConcurrent: 3,
      onRequestSyncPush: () => {
        pushCount += 1;
      },
    });

    // Launch 5 requests with maxConcurrent = 3 -> b1, b2, b3 start immediately; b4, b5 queue FIFO
    const h1 = await coordinator.startBranchStream({ nodeId: "b1", profileId: "p-openai" });
    const h2 = await coordinator.startBranchStream({ nodeId: "b2", profileId: "p-claude" });
    const h3 = await coordinator.startBranchStream({ nodeId: "b3", profileId: "p-gemini" });
    const h4 = await coordinator.startBranchStream({ nodeId: "b4", profileId: "p-openai" });
    const h5 = await coordinator.startBranchStream({ nodeId: "b5", profileId: "p-claude" });

    await Promise.all([
      startedSignals.get("b1")?.promise,
      startedSignals.get("b2")?.promise,
      startedSignals.get("b3")?.promise,
    ]);

    expect(coordinator.getActiveNodeIds().sort()).toEqual(["b1", "b2", "b3"]);
    expect(coordinator.getQueuedNodeIds()).toEqual(["b4", "b5"]);

    // Completing b2 immediately releases a slot and dequeues b4 (FIFO)
    gates.get("b2")?.resolve();
    const r2 = await h2.done;
    expect(r2.status).toBe("completed");
    expect(r2.content).toBe("[anthropic] done-b2");

    await startedSignals.get("b4")?.promise;
    expect(coordinator.getActiveNodeIds().sort()).toEqual(["b1", "b3", "b4"]);
    expect(coordinator.getQueuedNodeIds()).toEqual(["b5"]);

    // Completing b1 immediately dequeues b5
    gates.get("b1")?.resolve();
    await h1.done;
    await startedSignals.get("b5")?.promise;
    expect(coordinator.getQueuedNodeIds()).toEqual([]);

    // Finish remaining active streams
    gates.get("b3")?.resolve();
    gates.get("b4")?.resolve();
    gates.get("b5")?.resolve();

    const [r3, r4, r5] = await Promise.all([h3.done, h4.done, h5.done]);
    expect(r3.content).toBe("[gemini] done-b3");
    expect(r4.content).toBe("[openai_compat] done-b4");
    expect(r5.content).toBe("[anthropic] done-b5");
    expect(startOrder).toEqual([
      "b1:openai_compat",
      "b2:anthropic",
      "b3:gemini",
      "b4:openai_compat",
      "b5:anthropic",
    ]);
    expect(pushCount).toBe(5);
  });

  it("aborts a single branch via abort(nodeId) without affecting sibling concurrent streams", async () => {
    const storage = new MemoryStorage({ clientId: "client-abort" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"));
    await storage.putEntity("nodes", makeNode("n-abort", { prompt: "Cancel me" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-sibling", { prompt: "Keep running" }), {
      skipOutbox: true,
    });

    const abortFirstChunk = new Deferred<void>();
    const siblingGate = new Deferred<void>();
    let siblingSignalAborted = false;

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: Date.now() };
        if (req.nodeId === "n-abort") {
          yield { type: "delta", text: "partial-before-abort" };
          abortFirstChunk.resolve();
          await new Promise<void>((resolve) => {
            if (req.signal.aborted) {
              resolve();
              return;
            }
            req.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          yield { type: "error", code: "ABORTED", message: "aborted", retryable: false };
          return;
        }
        yield { type: "delta", text: "sibling-part-1 " };
        await siblingGate.promise;
        siblingSignalAborted = req.signal.aborted;
        yield { type: "delta", text: "sibling-part-2" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const pushCalls: string[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      onRequestSyncPush: async () => {
        const outbox = await storage.listOutbox();
        pushCalls.push(
          outbox
            .map((e) => e.id)
            .sort()
            .join(","),
        );
      },
    });

    const hAbort = await coordinator.startBranchStream({ nodeId: "n-abort", profileId: "p1" });
    const hSibling = await coordinator.startBranchStream({ nodeId: "n-sibling", profileId: "p1" });

    await abortFirstChunk.promise;
    expect(coordinator.abort("n-abort")).toBe(true);

    const abortResult = await hAbort.done;
    expect(abortResult.status).toBe("aborted");
    expect(abortResult.content).toBe("partial-before-abort");

    // Sibling is completely unaffected and completes cleanly
    siblingGate.resolve();
    const siblingResult = await hSibling.done;
    expect(siblingSignalAborted).toBe(false);
    expect(siblingResult.status).toBe("completed");
    expect(siblingResult.content).toBe("sibling-part-1 sibling-part-2");

    // Both aborted and completed nodes persisted with outbox enabled and triggered sync pushes
    expect(pushCalls).toHaveLength(2);
    const savedAborted = await storage.getEntity("nodes", "n-abort");
    expect(savedAborted?.content).toBe("partial-before-abort");
    expect(parseStoredAiNodeMeta(savedAborted?.ai_meta_json ?? null).status).toBe("aborted");
  });

  it("assembles prompt context using @adhd-brainstorm/shared buildPromptMessages (LCA deduplication + multi-parent merge + sourceSelection)", async () => {
    const storage = new MemoryStorage({ clientId: "client-ctx" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"));

    // Diamond DAG: root -> branchA, root -> branchB, (branchA + branchB) -> mergeNode
    await storage.putEntity(
      "nodes",
      makeNode("root", {
        title: "Root Topic",
        prompt: "What is our core goal?",
        content: "Build a local-first spatial AI canvas.",
        created_at: 100,
      }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("branchA", {
        parent_id: "root",
        title: "Plan A",
        prompt: "Explore Canvas 2D",
        content: "Canvas 2D gives crisp typography.",
        created_at: 200,
      }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("branchB", {
        parent_id: "root",
        title: "Plan B",
        prompt: "Explore WebGL",
        content: "WebGL accelerates particles.",
        created_at: 300,
      }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("merge", {
        parent_id: "branchA",
        title: "Synthesis",
        prompt: "Combine both plans.",
        source_selection_json: JSON.stringify({
          sourceNodeId: "branchA",
          quote: "crisp typography",
          startOffset: 16,
          endOffset: 32,
        }),
        created_at: 400,
      }),
      { skipOutbox: true },
    );

    await storage.putEntity("edges", makeEdge("e1", "root", "branchA"), { skipOutbox: true });
    await storage.putEntity("edges", makeEdge("e2", "root", "branchB"), { skipOutbox: true });
    await storage.putEntity("edges", makeEdge("e3", "branchA", "merge"), { skipOutbox: true });
    await storage.putEntity("edges", makeEdge("e4", "branchB", "merge"), { skipOutbox: true });

    const capturedMessages: ContextMessage[][] = [];
    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        capturedMessages.push(req.messages);
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: "Hybrid Canvas 2D + DOM." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
    });

    const handle = await coordinator.startBranchStream({
      nodeId: "merge",
      profileId: "p1",
      systemPrompt: "Synthesize thoughtfully.",
    });
    await handle.done;

    expect(capturedMessages).toHaveLength(1);
    const msgs = capturedMessages[0] ?? [];
    expect(msgs[0]?.role).toBe("system");
    expect(msgs[0]?.content).toContain("<!--POINTS-->");
    expect(msgs[0]?.content).toContain("<!--DETAIL-->");
    expect(msgs[0]?.content).toContain("Synthesize thoughtfully.");
    // Shared LCA `root` must appear strictly ONCE across the entire message list
    const rootOccurrences = msgs.filter((m) => m.content.includes("What is our core goal?")).length;
    expect(rootOccurrences).toBe(1);
    // Multi-parent merge block includes both Plan A and Plan B branches
    const mergeBlock = msgs.find((m) => m.content.includes("<branch index="));
    expect(mergeBlock?.content).toContain('title="Plan A"');
    expect(mergeBlock?.content).toContain('title="Plan B"');
    // Final target user message includes sourceSelection quote anchor
    const lastMsg = msgs[msgs.length - 1];
    expect(lastMsg?.role).toBe("user");
    expect(lastMsg?.content).toContain("crisp typography");
    expect(lastMsg?.content).toContain("Combine both plans.");
  });

  it("enforces zero D1 sync pushes during streaming with 1000ms-throttled skipOutbox local checkpoints and exactly 1 sync push on completion", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage({ clientId: "client-throttle" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-throttle", { prompt: "Stream slowly" }), {
      skipOutbox: true,
    });

    const recordedWrites: Array<{ skipOutbox: boolean; content: string }> = [];
    const origPut = storage.putEntity.bind(storage);
    storage.putEntity = (async (entity, input, options?: PutEntityOptions) => {
      if (entity === "nodes" && input.id === "n-throttle") {
        recordedWrites.push({
          skipOutbox: options?.skipOutbox === true,
          content: "content" in input ? String(input.content) : "",
        });
      }
      return origPut(entity, input, options);
    }) as typeof storage.putEntity;

    const step1 = new Deferred<void>();
    const step2 = new Deferred<void>();
    const step3 = new Deferred<void>();

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: "A" };
        yield { type: "delta", text: "B" };
        yield { type: "delta", text: "C" };
        await step1.promise;
        yield { type: "delta", text: "D" };
        await step2.promise;
        yield { type: "delta", text: "E" };
        await step3.promise;
        yield { type: "done", finishReason: "stop" };
      },
    };

    let syncPushCalls = 0;
    const events: StreamCoordinatorEvent[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      checkpointIntervalMs: 1_000,
      onRequestSyncPush: () => {
        syncPushCalls += 1;
      },
    });
    coordinator.subscribe((ev) => events.push(ev));

    const handle = await coordinator.startBranchStream({ nodeId: "n-throttle", profileId: "p1" });

    // Let first 3 deltas ("A", "B", "C") flush through microtasks
    await vi.advanceTimersByTimeAsync(100);
    // In-memory UI events emitted immediately for all 3 deltas
    expect(events.filter((e) => e.type === "delta")).toHaveLength(3);
    // Before 1000ms: ZERO checkpoint writes (only initial queued write) and ZERO sync pushes!
    expect(recordedWrites).toEqual([{ skipOutbox: true, content: "" }]);
    expect(syncPushCalls).toBe(0);
    expect(await storage.countOutbox()).toBe(0);

    // Advance past 1000ms -> exactly 1 local checkpoint write with skipOutbox: true, STILL 0 sync pushes!
    await vi.advanceTimersByTimeAsync(950);
    expect(recordedWrites).toEqual([
      { skipOutbox: true, content: "" },
      { skipOutbox: true, content: "ABC" },
    ]);
    expect(syncPushCalls).toBe(0);
    expect(await storage.countOutbox()).toBe(0);

    // Emit "D", advance 1000ms -> 2nd local checkpoint write with skipOutbox: true, STILL 0 sync pushes!
    step1.resolve();
    await vi.advanceTimersByTimeAsync(1_050);
    expect(recordedWrites).toEqual([
      { skipOutbox: true, content: "" },
      { skipOutbox: true, content: "ABC" },
      { skipOutbox: true, content: "ABCD" },
    ]);
    expect(syncPushCalls).toBe(0);
    expect(await storage.countOutbox()).toBe(0);

    // Emit "E" and complete -> final write with skipOutbox: false + EXACTLY 1 sync push!
    step2.resolve();
    await vi.advanceTimersByTimeAsync(50);
    step3.resolve();
    const result = await handle.done;

    expect(result.status).toBe("completed");
    expect(result.content).toBe("ABCDE");
    expect(syncPushCalls).toBe(1);
    expect(await storage.countOutbox()).toBe(1);
    expect(recordedWrites[recordedWrites.length - 1]).toEqual({
      skipOutbox: false,
      content: "ABCDE",
    });
  });

  it("preserves partial streamed prefix, StreamErrorCode, and original prompt on error and retries cleanly", async () => {
    const storage = new MemoryStorage({ clientId: "client-retry" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-flaky", { prompt: "Original important prompt" }), {
      skipOutbox: true,
    });

    let attempt = 0;
    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(
        req: StreamRequest,
        _runtime: AdapterRuntimeContext,
      ): AsyncIterable<StreamChunk> {
        attempt += 1;
        yield { type: "start", model: req.model, startedAt: Date.now() };
        if (attempt === 1) {
          yield { type: "delta", text: "Partial answer before rate limit..." };
          yield {
            type: "error",
            code: "RATE_LIMITED",
            message: "HTTP 429: Too many requests",
            retryable: true,
          };
          return;
        }
        yield { type: "delta", text: "Full clean answer on retry." };
        yield { type: "done", finishReason: "stop" };
      },
    };

    let syncPushCalls = 0;
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      onRequestSyncPush: () => {
        syncPushCalls += 1;
      },
    });

    // Attempt 1 fails mid-stream
    const firstHandle = await coordinator.startBranchStream({ nodeId: "n-flaky", profileId: "p1" });
    const firstResult = await firstHandle.done;

    expect(firstResult.status).toBe("error");
    expect(firstResult.errorCode).toBe("RATE_LIMITED");
    expect(firstResult.content).toBe("Partial answer before rate limit...");
    expect(syncPushCalls).toBe(0);
    expect(await storage.countOutbox()).toBe(0);

    const savedAfterError = await storage.getEntity("nodes", "n-flaky");
    expect(savedAfterError?.prompt).toBe("Original important prompt");
    expect(savedAfterError?.content).toBe("Partial answer before rate limit...");
    const errorMeta = parseStoredAiNodeMeta(savedAfterError?.ai_meta_json ?? null);
    expect(errorMeta.status).toBe("error");
    expect(errorMeta.errorCode).toBe("RATE_LIMITED");

    // Retry cleanly without re-supplying prompt or profileId
    const retryHandle = await coordinator.retry("n-flaky");
    const retryResult = await retryHandle.done;

    expect(retryResult.status).toBe("completed");
    expect(retryResult.content).toBe("Full clean answer on retry.");
    expect(syncPushCalls).toBe(1);
    expect(await storage.countOutbox()).toBe(1);

    const savedAfterRetry = await storage.getEntity("nodes", "n-flaky");
    expect(savedAfterRetry?.prompt).toBe("Original important prompt");
    expect(savedAfterRetry?.content).toBe("Full clean answer on retry.");
    const doneMeta = parseStoredAiNodeMeta(savedAfterRetry?.ai_meta_json ?? null);
    expect(doneMeta.status).toBe("completed");
    expect(doneMeta.error).toBeUndefined();
    expect(doneMeta.errorCode).toBeUndefined();
  });

  it("prevents concurrent double-click startBranchStream(sameNodeId) across awaits with zero duplicate slots or leaked AbortControllers", async () => {
    const storage = new MemoryStorage({ clientId: "client-toctou" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-dup", { prompt: "Double click test" }), {
      skipOutbox: true,
    });

    const getEntityGate = new Deferred<void>();
    let pausedOnce = false;
    const origGet = storage.getEntity.bind(storage);
    storage.getEntity = (async (entity, id) => {
      if (entity === "nodes" && id === "n-dup" && !pausedOnce) {
        pausedOnce = true;
        await getEntityGate.promise;
      }
      return origGet(entity, id);
    }) as typeof storage.getEntity;

    let streamInvocations = 0;
    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        streamInvocations += 1;
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: "Single run" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
    });

    const firstStart = coordinator.startBranchStream({ nodeId: "n-dup", profileId: "p1" });
    expect(coordinator.getNodeStatus("n-dup")).toBe("queued");

    // Second concurrent call while first is suspended on getEntity must reject immediately
    await expect(
      coordinator.startBranchStream({ nodeId: "n-dup", profileId: "p1" }),
    ).rejects.toThrow(/already has an active or queued stream/);

    getEntityGate.resolve();
    const handle = await firstStart;
    const result = await handle.done;

    expect(result.status).toBe("completed");
    expect(streamInvocations).toBe(1);
    expect(coordinator.getActiveNodeIds()).toEqual([]);
    expect(coordinator.getNodeStatus("n-dup")).toBeNull();
  });

  it("releases concurrency slot, wakes next queued job, sanitizes errors, and resolves handle.done when terminal storage or sync throws", async () => {
    const storage = new MemoryStorage({ clientId: "client-resilient" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-1", { prompt: "First" }), { skipOutbox: true });
    await storage.putEntity("nodes", makeNode("n-2", { prompt: "Second" }), { skipOutbox: true });
    await storage.putEntity("nodes", makeNode("n-3", { prompt: "Queued abort" }), {
      skipOutbox: true,
    });

    const paddedSecret = "  sk-super-secret-leak-999  ";
    const job1Gate = new Deferred<void>();
    const job1Started = new Deferred<void>();
    const job2Started = new Deferred<void>();

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: Date.now() };
        if (req.nodeId === "n-1") {
          job1Started.resolve();
          yield { type: "delta", text: "partial-1" };
          await job1Gate.promise;
          yield { type: "done", finishReason: "stop" };
          return;
        }
        job2Started.resolve();
        yield { type: "delta", text: "job2-ok" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const origPut = storage.putEntity.bind(storage);
    storage.putEntity = (async (entity, input, options?: PutEntityOptions) => {
      // Fail terminal write (skipOutbox === false) for n-1 and n-3 with a message containing the secret
      if (
        entity === "nodes" &&
        (input.id === "n-1" || input.id === "n-3") &&
        options?.skipOutbox === false
      ) {
        throw new Error(`IndexedDB failure with ${paddedSecret.trim()}`);
      }
      return origPut(entity, input, options);
    }) as typeof storage.putEntity;

    const terminalEvents: StreamCoordinatorEvent[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      maxConcurrent: 1,
      resolveSecret: async () => paddedSecret,
      onRequestSyncPush: async () => {
        throw new Error("Sync network failure");
      },
    });
    coordinator.subscribe((ev) => {
      if (ev.type === "terminal") {
        terminalEvents.push(ev);
      }
    });

    const h1 = await coordinator.startBranchStream({ nodeId: "n-1", profileId: "p1" });
    await job1Started.promise;
    const h2 = await coordinator.startBranchStream({ nodeId: "n-2", profileId: "p1" });
    const h3 = await coordinator.startBranchStream({ nodeId: "n-3", profileId: "p1" });

    // Abort queued n-3 while its terminal persistence throws -> must still resolve cleanly with sanitized error
    expect(coordinator.abort("n-3")).toBe(true);
    const r3 = await h3.done;
    expect(r3.status).toBe("aborted");
    expect(r3.errorMessage).toContain("[REDACTED]");
    expect(r3.errorMessage).not.toContain("sk-super-secret-leak-999");

    // Let n-1 finish; its terminal putEntity throws -> slot MUST still release and wake n-2!
    job1Gate.resolve();
    const r1 = await h1.done;
    expect(r1.status).toBe("error");
    expect(r1.errorCode).toBe("PROVIDER_ERROR");
    expect(r1.errorMessage).toContain("[REDACTED]");
    expect(r1.errorMessage).not.toContain("sk-super-secret-leak-999");

    // n-2 MUST wake up and complete even though n-1's persistence threw and sync push throws
    await job2Started.promise;
    const r2 = await h2.done;
    expect(r2.status).toBe("completed");
    expect(r2.content).toBe("job2-ok");
    expect(coordinator.getActiveNodeIds()).toEqual([]);
    expect(terminalEvents).toHaveLength(3);
  });

  it("sanitizes caught adapter exceptions before persisting to storage or emitting to subscribers", async () => {
    const storage = new MemoryStorage({ clientId: "client-sanitize" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-err", { prompt: "Trigger error" }), {
      skipOutbox: true,
    });

    const secret = "  sk-leak-adapter-err-42  ";
    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(
        req: StreamRequest,
        runtime: AdapterRuntimeContext,
      ): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: Date.now() };
        const resolved = await runtime.resolveSecret?.(runtime.profile.id);
        throw new Error(`Adapter crashed with key=${resolved?.trim()}`);
      },
    };

    const events: StreamCoordinatorEvent[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      resolveSecret: async () => secret,
    });
    coordinator.subscribe((ev) => events.push(ev));

    const handle = await coordinator.startBranchStream({ nodeId: "n-err", profileId: "p1" });
    const result = await handle.done;

    expect(result.status).toBe("error");
    expect(result.errorMessage).toContain("[REDACTED]");
    expect(result.errorMessage).not.toContain("sk-leak-adapter-err-42");

    const saved = await storage.getEntity("nodes", "n-err");
    expect(saved?.ai_meta_json).not.toContain("sk-leak-adapter-err-42");
    expect(saved?.ai_meta_json).toContain("[REDACTED]");
  });

  it("gates re-starting the same nodeId during queued abort and terminal persistence until terminal event finishes", async () => {
    const storage = new MemoryStorage({ clientId: "client-finalizing" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-busy", { prompt: "Hold slot" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-q", { prompt: "Queued" }), { skipOutbox: true });

    const busyGate = new Deferred<void>();
    const busyStarted = new Deferred<void>();
    const abortPersistStarted = new Deferred<void>();
    const abortPersistGate = new Deferred<void>();
    const pushStarted = new Deferred<void>();
    const pushGate = new Deferred<void>();

    const origPut = storage.putEntity.bind(storage);
    storage.putEntity = (async (entity, input, options?: PutEntityOptions) => {
      if (entity === "nodes" && input.id === "n-q" && options?.skipOutbox === false) {
        abortPersistStarted.resolve();
        await abortPersistGate.promise;
      }
      return origPut(entity, input, options);
    }) as typeof storage.putEntity;

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: Date.now() };
        if (req.nodeId === "n-busy") {
          busyStarted.resolve();
          await busyGate.promise;
        }
        yield { type: "delta", text: "ok" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const eventOrder: string[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      maxConcurrent: 1,
      onRequestSyncPush: async () => {
        pushStarted.resolve();
        await pushGate.promise;
      },
    });
    coordinator.subscribe((ev) => {
      if (ev.type === "terminal") {
        eventOrder.push(`terminal:${ev.result.nodeId}:${ev.result.status}`);
      } else if (ev.type === "queued") {
        eventOrder.push(`queued:${ev.nodeId}`);
      }
    });

    const hBusy = await coordinator.startBranchStream({ nodeId: "n-busy", profileId: "p1" });
    await busyStarted.promise;
    const hQ = await coordinator.startBranchStream({ nodeId: "n-q", profileId: "p1" });

    // Abort queued n-q -> enters finalizing state while terminal persistence is in flight
    expect(coordinator.abort("n-q")).toBe(true);
    await abortPersistStarted.promise;
    expect(coordinator.getNodeStatus("n-q")).toBe("streaming");

    // Re-starting n-q during terminal persistence MUST be rejected
    await expect(coordinator.startBranchStream({ nodeId: "n-q", profileId: "p1" })).rejects.toThrow(
      /already has an active or queued stream/,
    );

    // Complete terminal persistence -> terminal event fires, guard releases, sync push runs async
    abortPersistGate.resolve();
    const abortResult = await hQ.done;
    expect(abortResult.status).toBe("aborted");
    await pushStarted.promise;

    // Even while async sync push is still pending, finalizing guard is released so clean re-start succeeds!
    expect(coordinator.getNodeStatus("n-q")).toBeNull();
    const hQ2 = await coordinator.startBranchStream({ nodeId: "n-q", profileId: "p1" });

    busyGate.resolve();
    pushGate.resolve();
    await hBusy.done;
    const rQ2 = await hQ2.done;
    expect(rQ2.status).toBe("completed");
    expect(eventOrder.indexOf("terminal:n-q:aborted")).toBeLessThan(
      eventOrder.lastIndexOf("queued:n-q"),
    );
  });

  it("retry() falls back to new profile default_model when switching profileId, and dispose() stops timers/listeners/streams", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage({ clientId: "client-p2-stream" });
    await storage.putEntity("provider_profiles", makeProfile("p-old", "openai_compat", "gpt-old"), {
      skipOutbox: true,
    });
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-new", "anthropic", "claude-new-default"),
      { skipOutbox: true },
    );
    await storage.putEntity("nodes", makeNode("n-switch", { prompt: "Switch test" }), {
      skipOutbox: true,
    });

    const observedModels: string[] = [];
    const makeSimpleAdapter = (kind: AdapterKind): ModelAdapter => ({
      kind,
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        observedModels.push(`${kind}:${req.model}`);
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: `from-${req.model}` };
        yield { type: "done", finishReason: "stop" };
      },
    });

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([
        ["openai_compat", makeSimpleAdapter("openai_compat")],
        ["anthropic", makeSimpleAdapter("anthropic")],
      ]),
      checkpointIntervalMs: 1_000,
    });

    const h1 = await coordinator.startBranchStream({
      nodeId: "n-switch",
      profileId: "p-old",
      model: "gpt-custom-old",
    });
    await h1.done;

    // Switch profile without explicit model -> must use p-new's default_model, NOT gpt-custom-old
    const h2 = await coordinator.retry("n-switch", { profileId: "p-new" });
    await h2.done;
    expect(observedModels).toEqual([
      "openai_compat:gpt-custom-old",
      "anthropic:claude-new-default",
    ]);

    // Verify dispose() aborts active streams, clears timers & listeners, and blocks new starts
    await storage.putEntity("nodes", makeNode("n-disp", { prompt: "Dispose test" }), {
      skipOutbox: true,
    });
    const hangingAdapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: "streaming..." };
        await new Promise<void>((resolve) => {
          req.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };
    const disposable = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", hangingAdapter]]),
      checkpointIntervalMs: 1_000,
    });
    let eventsAfterDispose = 0;
    let disposed = false;
    disposable.subscribe(() => {
      if (disposed) {
        eventsAfterDispose += 1;
      }
    });

    const hDisp = await disposable.startBranchStream({ nodeId: "n-disp", profileId: "p-old" });
    await vi.advanceTimersByTimeAsync(100);
    disposed = true;
    disposable.dispose();
    const dispResult = await hDisp.done;
    expect(dispResult.status).toBe("aborted");
    expect(eventsAfterDispose).toBe(0);
    await expect(
      disposable.startBranchStream({ nodeId: "n-disp", profileId: "p-old" }),
    ).rejects.toThrow(/disposed/);
  });

  it("aborts in-flight startBranchStream during storage await via abort(nodeId) and abortAll() with zero upstream adapter calls", async () => {
    const storage = new MemoryStorage({ clientId: "client-abort-starting" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-start-1", { prompt: "Abort single" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-start-2", { prompt: "Abort all A" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-start-3", { prompt: "Abort all B" }), {
      skipOutbox: true,
    });

    const gate1 = new Deferred<void>();
    const gate2 = new Deferred<void>();
    const getGates = new Map<string, Deferred<void>>([
      ["n-start-1", gate1],
      ["n-start-2", gate2],
    ]);
    const getEntered = new Map<string, Deferred<void>>([
      ["n-start-1", new Deferred<void>()],
      ["n-start-2", new Deferred<void>()],
    ]);
    const putEntered3 = new Deferred<void>();
    const putGate3 = new Deferred<void>();
    let pausedPut3Once = false;

    const origGet = storage.getEntity.bind(storage);
    storage.getEntity = (async (entity, id) => {
      if (entity === "nodes" && getGates.has(id)) {
        const gate = getGates.get(id);
        getGates.delete(id);
        getEntered.get(id)?.resolve();
        await gate?.promise;
      }
      return origGet(entity, id);
    }) as typeof storage.getEntity;

    const origPut = storage.putEntity.bind(storage);
    storage.putEntity = (async (entity, input, options?: PutEntityOptions) => {
      if (
        entity === "nodes" &&
        input.id === "n-start-3" &&
        options?.skipOutbox === true &&
        !pausedPut3Once
      ) {
        pausedPut3Once = true;
        putEntered3.resolve();
        await putGate3.promise;
      }
      return origPut(entity, input, options);
    }) as typeof storage.putEntity;

    let adapterCalls = 0;
    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        adapterCalls += 1;
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: "should-never-run" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const terminalNodeIds: string[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
    });
    coordinator.subscribe((ev) => {
      if (ev.type === "terminal") {
        terminalNodeIds.push(`${ev.result.nodeId}:${ev.result.status}`);
      }
    });

    // 1. abort(nodeId) while paused in getEntity await
    const p1 = coordinator.startBranchStream({ nodeId: "n-start-1", profileId: "p1" });
    await getEntered.get("n-start-1")?.promise;
    expect(coordinator.abort("n-start-1")).toBe(true);
    gate1.resolve();
    const h1 = await p1;
    const r1 = await h1.done;
    expect(r1.status).toBe("aborted");
    expect(coordinator.getNodeStatus("n-start-1")).toBeNull();

    // 2. abortAll() while n-start-2 is paused in getEntity await and n-start-3 is paused in queued putEntity await
    const p2 = coordinator.startBranchStream({ nodeId: "n-start-2", profileId: "p1" });
    const p3 = coordinator.startBranchStream({ nodeId: "n-start-3", profileId: "p1" });
    await Promise.all([getEntered.get("n-start-2")?.promise, putEntered3.promise]);
    coordinator.abortAll();
    gate2.resolve();
    putGate3.resolve();

    const [h2, h3] = await Promise.all([p2, p3]);
    const [r2, r3] = await Promise.all([h2.done, h3.done]);
    expect(r2.status).toBe("aborted");
    expect(r3.status).toBe("aborted");
    expect(adapterCalls).toBe(0);
    expect(coordinator.getActiveNodeIds()).toEqual([]);
    expect(coordinator.getQueuedNodeIds()).toEqual([]);
    expect(coordinator.getNodeStatus("n-start-2")).toBeNull();
    expect(coordinator.getNodeStatus("n-start-3")).toBeNull();
    expect(terminalNodeIds.sort()).toEqual([
      "n-start-1:aborted",
      "n-start-2:aborted",
      "n-start-3:aborted",
    ]);
    expect(
      parseStoredAiNodeMeta((await storage.getEntity("nodes", "n-start-3"))?.ai_meta_json ?? null)
        .status,
    ).toBe("aborted");
  });

  it("isolates throwing subscribers inside #emit so sibling listeners, queue pumping, and handle.done are unaffected", async () => {
    const storage = new MemoryStorage({ clientId: "client-emit-isolation" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-emit-1", { prompt: "First" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-emit-2", { prompt: "Second" }), {
      skipOutbox: true,
    });

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: `ok-${req.nodeId}` };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      maxConcurrent: 1,
    });

    const observedBySecondListener: string[] = [];
    coordinator.subscribe(() => {
      throw new Error("Boom in first subscriber");
    });
    coordinator.subscribe((ev) => {
      if (ev.type === "terminal") {
        observedBySecondListener.push(`${ev.result.nodeId}:${ev.result.status}`);
      }
    });

    const h1 = await coordinator.startBranchStream({ nodeId: "n-emit-1", profileId: "p1" });
    const h2 = await coordinator.startBranchStream({ nodeId: "n-emit-2", profileId: "p1" });
    const [r1, r2] = await Promise.all([h1.done, h2.done]);

    expect(r1.status).toBe("completed");
    expect(r2.status).toBe("completed");
    expect(observedBySecondListener).toEqual(["n-emit-1:completed", "n-emit-2:completed"]);
  });

  it("abortAllAndWait awaits settlement of active, queued, and starting streams including slow terminal writes", async () => {
    const storage = new MemoryStorage({ clientId: "client-abort-wait" });
    await storage.putEntity("provider_profiles", makeProfile("p1", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-active", { prompt: "Active" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-queued", { prompt: "Queued" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-starting", { prompt: "Starting" }), {
      skipOutbox: true,
    });

    const activeStarted = new Deferred<void>();
    const activeTerminalWriteGate = new Deferred<void>();
    const startingGetGate = new Deferred<void>();
    const startingEntered = new Deferred<void>();
    let activeTerminalFinished = false;
    let queuedTerminalFinished = false;

    const origGetEntity = storage.getEntity.bind(storage);
    storage.getEntity = (async (entity, id) => {
      if (entity === "nodes" && id === "n-starting") {
        startingEntered.resolve();
        await startingGetGate.promise;
      }
      return origGetEntity(entity, id);
    }) as typeof storage.getEntity;

    const origPutEntity = storage.putEntity.bind(storage);
    storage.putEntity = (async (entity, input, options) => {
      const aiMetaJson =
        "ai_meta_json" in input && typeof input.ai_meta_json === "string" ? input.ai_meta_json : "";
      if (entity === "nodes" && input.id === "n-active" && aiMetaJson.includes('"aborted"')) {
        await activeTerminalWriteGate.promise;
        const out = await origPutEntity(entity, input, options);
        activeTerminalFinished = true;
        return out;
      }
      if (entity === "nodes" && input.id === "n-queued" && aiMetaJson.includes('"aborted"')) {
        const out = await origPutEntity(entity, input, options);
        queuedTerminalFinished = true;
        return out;
      }
      return origPutEntity(entity, input, options);
    }) as typeof storage.putEntity;

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: Date.now() };
        activeStarted.resolve();
        await new Promise<void>((resolve) => {
          if (req.signal.aborted) {
            resolve();
            return;
          }
          req.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        yield { type: "error", code: "ABORTED", message: "aborted", retryable: false };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      maxConcurrent: 1,
    });

    const hActive = await coordinator.startBranchStream({ nodeId: "n-active", profileId: "p1" });
    await activeStarted.promise;
    const hQueued = await coordinator.startBranchStream({ nodeId: "n-queued", profileId: "p1" });
    const startingPromise = coordinator.startBranchStream({
      nodeId: "n-starting",
      profileId: "p1",
    });
    await startingEntered.promise;

    let waitResolved = false;
    const abortWaitPromise = coordinator.abortAllAndWait().then(() => {
      waitResolved = true;
    });

    // Must NOT resolve while active terminal write & starting stream are still pending
    await new Promise((r) => setTimeout(r, 20));
    expect(waitResolved).toBe(false);

    startingGetGate.resolve();
    activeTerminalWriteGate.resolve();

    await abortWaitPromise;
    expect(waitResolved).toBe(true);
    expect(activeTerminalFinished).toBe(true);
    expect(queuedTerminalFinished).toBe(true);

    const [rActive, rQueued, hStarting] = await Promise.all([
      hActive.done,
      hQueued.done,
      startingPromise,
    ]);
    const rStarting = await hStarting.done;
    expect(rActive.status).toBe("aborted");
    expect(rActive.errorCode).toBeUndefined();
    expect(rQueued.status).toBe("aborted");
    expect(rStarting.status).toBe("aborted");
    expect(coordinator.getActiveNodeIds()).toEqual([]);
    expect(coordinator.getQueuedNodeIds()).toEqual([]);
  });

  it("resolves getAuthToken and getProxyUrl lazily per dispatch and redacts dynamic auth tokens from errors", async () => {
    const storage = new MemoryStorage({ clientId: "client-dynamic-auth" });
    await storage.putEntity(
      "provider_profiles",
      {
        ...makeProfile("p-proxy", "openai_compat", "gpt-4o-mini"),
        config_json: JSON.stringify({ useProxy: true }),
      },
      { skipOutbox: true },
    );
    await storage.putEntity("nodes", makeNode("n-1", { prompt: "One" }), { skipOutbox: true });
    await storage.putEntity("nodes", makeNode("n-2", { prompt: "Two" }), { skipOutbox: true });

    let currentToken: string | null = "tok-initial-secret";
    let currentProxyUrl = "https://worker-a.example.com/api/proxy/stream";
    const observed: Array<{ proxyUrl?: string; authToken?: string }> = [];

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req, runtime): AsyncIterable<StreamChunk> {
        observed.push({
          ...(runtime.proxyUrl !== undefined ? { proxyUrl: runtime.proxyUrl } : {}),
          ...(runtime.authToken !== undefined ? { authToken: runtime.authToken } : {}),
        });
        if (req.nodeId === "n-2") {
          yield {
            type: "error",
            code: "AUTH_FAILED",
            message: `Rejected bearer ${runtime.authToken ?? ""}`,
            retryable: false,
          };
          return;
        }
        yield { type: "start", model: req.model, startedAt: Date.now() };
        yield { type: "delta", text: "ok" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      getAuthToken: () => currentToken,
      getProxyUrl: () => currentProxyUrl,
    });

    const h1 = await coordinator.startBranchStream({ nodeId: "n-1", profileId: "p-proxy" });
    await h1.done;

    currentToken = "tok-rotated-secret-999";
    currentProxyUrl = "https://worker-b.example.com/api/proxy/stream";

    const h2 = await coordinator.startBranchStream({ nodeId: "n-2", profileId: "p-proxy" });
    const r2 = await h2.done;

    expect(observed).toEqual([
      {
        proxyUrl: "https://worker-a.example.com/api/proxy/stream",
        authToken: "tok-initial-secret",
      },
      {
        proxyUrl: "https://worker-b.example.com/api/proxy/stream",
        authToken: "tok-rotated-secret-999",
      },
    ]);
    expect(r2.status).toBe("error");
    expect(r2.errorMessage).toContain("[REDACTED]");
    expect(r2.errorMessage).not.toContain("tok-rotated-secret-999");
  });

  it("persists formatted HH:MM timestampLabel on completion and abort instead of retaining stale 排队中", async () => {
    const completionMs = new Date(2026, 4, 10, 15, 23, 0).getTime();
    const abortMs = new Date(2026, 4, 10, 15, 29, 0).getTime();
    let clock = completionMs;

    const storage = new MemoryStorage({ clientId: "client-ts-label", now: () => clock });
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-ts", "openai_compat", "mock-gpt-4o-stream"),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("n-complete", {
        prompt: "Complete with clock label",
        ai_meta_json: JSON.stringify({
          providerId: "p-ts",
          model: "mock-gpt-4o-stream",
          status: "queued",
          timestampLabel: "排队中",
        }),
      }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("n-abort", {
        prompt: "Abort with clock label",
        ai_meta_json: JSON.stringify({
          providerId: "p-ts",
          model: "mock-gpt-4o-stream",
          status: "queued",
          timestampLabel: "排队中",
        }),
      }),
      { skipOutbox: true },
    );

    const abortGate = new Deferred<void>();
    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: clock };
        if (req.nodeId === "n-abort") {
          yield { type: "delta", text: "partial" };
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) {
              resolve();
              return;
            }
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
            abortGate.resolve();
          });
          yield { type: "done", finishReason: "aborted" };
          return;
        }
        yield { type: "delta", text: "finished SSE reply" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      now: () => clock,
    });

    const completeHandle = await coordinator.startBranchStream({
      nodeId: "n-complete",
      profileId: "p-ts",
    });
    const completeResult = await completeHandle.done;
    expect(completeResult.status).toBe("completed");
    expect(completeResult.timestampLabel).toBe("15:23");
    expect(completeResult.completedAt).toBe(completionMs);

    const persistedComplete = await storage.getEntity("nodes", "n-complete");
    const completeMeta = parseStoredAiNodeMeta(persistedComplete?.ai_meta_json ?? null);
    expect(completeMeta.status).toBe("completed");
    expect(completeMeta.timestampLabel).toBe("15:23");
    expect(completeMeta.completedAt).toBe(completionMs);

    clock = abortMs;
    const abortHandle = await coordinator.startBranchStream({
      nodeId: "n-abort",
      profileId: "p-ts",
    });
    await abortGate.promise;
    abortHandle.abort();
    const abortResult = await abortHandle.done;
    expect(abortResult.status).toBe("aborted");
    expect(abortResult.timestampLabel).toBe("15:29");

    const persistedAbort = await storage.getEntity("nodes", "n-abort");
    const abortMeta = parseStoredAiNodeMeta(persistedAbort?.ai_meta_json ?? null);
    expect(abortMeta.status).toBe("aborted");
    expect(abortMeta.timestampLabel).toBe("15:29");
  });

  it("[v0.2-M2] streams Plan-A keyPoints incrementally with zero marker flicker, persists clean Markdown + usage.cacheReadInputTokens, degrades on FallbackRaw, and respects keyPointsSource === 'manual'", async () => {
    const storage = new MemoryStorage({ clientId: "client-plan-a" });
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-ant", "anthropic", "claude-sonnet"),
    );
    await storage.putEntity("nodes", makeNode("n-plan-a", { prompt: "Explain Plan-A" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-fallback", { prompt: "Ignore markers" }), {
      skipOutbox: true,
    });
    await storage.putEntity(
      "nodes",
      makeNode("n-manual", {
        prompt: "Original prompt",
        content: "Old answer",
        ai_meta_json: JSON.stringify({
          providerId: "p-ant",
          model: "claude-sonnet",
          status: "completed",
          timestampLabel: "10:00",
          keyPoints: ["User hand-edited point 1", "User hand-edited point 2"],
          keyPointsSource: "manual",
        }),
      }),
      { skipOutbox: true },
    );

    const capturedReqs: StreamRequest[] = [];
    const adapter: ModelAdapter = {
      kind: "anthropic",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        capturedReqs.push(req);
        yield { type: "start", model: req.model, startedAt: Date.now() };
        if (req.nodeId === "n-plan-a") {
          // Deliberately split <!--POINTS--> and <!--DETAIL--> across tiny chunks
          const raw = [
            "<!--POI",
            "NTS-->\n- ",
            "First takeaway\n- Sec",
            "ond takeaway\n<!--DE",
            "TAIL-->\n## Full ",
            "Markdown\n\nBody **detail**.",
          ];
          for (const piece of raw) {
            yield { type: "delta", text: piece };
          }
          yield {
            type: "usage",
            inputTokens: 1400,
            outputTokens: 85,
            cacheReadInputTokens: 1120,
            cacheCreationInputTokens: 180,
          };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        if (req.nodeId === "n-fallback") {
          yield {
            type: "delta",
            text: "Direct answer without protocol tags.\n\nSecond sentence here.",
          };
          yield { type: "done", finishReason: "stop" };
          return;
        }
        // n-manual resend emits new Plan-A output
        yield {
          type: "delta",
          text: "<!--POINTS-->\n- Model generated point\n<!--DETAIL-->\nFresh regenerated body.",
        };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const events: StreamCoordinatorEvent[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["anthropic", adapter]]),
    });
    coordinator.subscribe((ev) => events.push(ev));

    // 1. Plan-A streaming with split markers and prompt cache telemetry
    const hPlanA = await coordinator.startBranchStream({
      nodeId: "n-plan-a",
      profileId: "p-ant",
    });
    const resPlanA = await hPlanA.done;

    const planADeltas = events.filter(
      (e): e is Extract<StreamCoordinatorEvent, { type: "delta" }> =>
        e.type === "delta" && e.nodeId === "n-plan-a",
    );
    expect(planADeltas.length).toBeGreaterThanOrEqual(3);
    // ZERO protocol marker leakage in any live delta event
    for (const d of planADeltas) {
      expect(d.content).not.toContain("<!--POINTS");
      expect(d.content).not.toContain("<!--DETAIL");
      expect(d.delta).not.toContain("<!--POINTS");
      expect(d.delta).not.toContain("<!--DETAIL");
    }
    // Live keyPoints streamed incrementally BEFORE detail arrived
    expect(planADeltas.some((d) => d.keyPoints?.length === 1 && d.content === "")).toBe(true);
    expect(resPlanA.content).toBe("## Full Markdown\n\nBody **detail**.");
    expect(resPlanA.keyPoints).toEqual(["First takeaway", "Second takeaway"]);
    expect(resPlanA.keyPointsSource).toBe("stream");
    expect(resPlanA.usage).toEqual({
      inputTokens: 1400,
      outputTokens: 85,
      cacheReadInputTokens: 1120,
      cacheCreationInputTokens: 180,
    });

    const savedPlanA = await storage.getEntity("nodes", "n-plan-a");
    expect(savedPlanA?.content).toBe("## Full Markdown\n\nBody **detail**.");
    const savedPlanAMeta = parseStoredAiNodeMeta(savedPlanA?.ai_meta_json ?? null);
    expect(savedPlanAMeta.keyPoints).toEqual(["First takeaway", "Second takeaway"]);
    expect(savedPlanAMeta.keyPointsSource).toBe("stream");
    expect(savedPlanAMeta.usage).toEqual({
      inputTokens: 1400,
      outputTokens: 85,
      cacheReadInputTokens: 1120,
      cacheCreationInputTokens: 180,
    });
    expect(capturedReqs[0]?.enablePromptCache).toBe(true);

    // 2. FallbackRaw degradation for non-compliant response
    const hFallback = await coordinator.startBranchStream({
      nodeId: "n-fallback",
      profileId: "p-ant",
    });
    const resFallback = await hFallback.done;
    expect(resFallback.content).toBe(
      "Direct answer without protocol tags.\n\nSecond sentence here.",
    );
    expect(resFallback.keyPointsSource).toBe("fallback");
    expect(resFallback.keyPoints).toEqual([
      "Direct answer without protocol tags.",
      "Second sentence here.",
    ]);

    // 3. In-place resend preserves manual keyPoints (keyPointsSource === "manual") per Planner §3.2
    const hManual = await coordinator.startBranchStream({
      nodeId: "n-manual",
      profileId: "p-ant",
      prompt: "Updated prompt",
    });
    const resManual = await hManual.done;
    expect(resManual.content).toBe("Fresh regenerated body.");
    expect(resManual.keyPoints).toEqual(["User hand-edited point 1", "User hand-edited point 2"]);
    expect(resManual.keyPointsSource).toBe("manual");

    const savedManual = await storage.getEntity("nodes", "n-manual");
    const savedManualMeta = parseStoredAiNodeMeta(savedManual?.ai_meta_json ?? null);
    expect(savedManualMeta.keyPoints).toEqual([
      "User hand-edited point 1",
      "User hand-edited point 2",
    ]);
    expect(savedManualMeta.keyPointsSource).toBe("manual");
  });

  it("[PR12 R2 P1-6, P1-8, P2-7, P2-9] supports superseded skipOutbox aborts, enableStructuredSummary: false raw pass-through, starting-abort content & manual keyPoints preservation, and usage sanitization", async () => {
    const storage = new MemoryStorage({ clientId: "client-r2-coord" });
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-r2", "anthropic", "claude-sonnet"),
      { skipOutbox: true },
    );
    await storage.putEntity("nodes", makeNode("n-superseded", { prompt: "Q1" }), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-raw", { prompt: "Raw mode" }), {
      skipOutbox: true,
    });
    await storage.putEntity(
      "nodes",
      makeNode("n-start-preserve", {
        prompt: "Original prompt",
        content: "Preserved original markdown content",
        ai_meta_json: JSON.stringify({
          providerId: "p-r2",
          model: "claude-sonnet",
          status: "completed",
          timestampLabel: "10:00",
          keyPoints: ["Pinned manual takeaway"],
          keyPointsSource: "manual",
        }),
      }),
      { skipOutbox: true },
    );

    const activeFirstChunk = new Deferred<void>();
    const capturedSystemPrompts: Array<string | undefined> = [];

    const adapter: ModelAdapter = {
      kind: "anthropic",
      requiresDesktop: false,
      async *stream(req) {
        capturedSystemPrompts.push(req.messages.find((m) => m.role === "system")?.content);
        yield { type: "start", model: req.model, startedAt: 1000 };
        if (req.nodeId === "n-superseded") {
          yield { type: "delta", text: "partial Q1" };
          activeFirstChunk.resolve();
          await new Promise<void>((resolve) => {
            if (req.signal.aborted) {
              resolve();
              return;
            }
            req.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          yield { type: "error", code: "ABORTED", message: "aborted", retryable: false };
          return;
        }
        // n-raw: emit raw markdown AND invalid/float usage chunks
        yield { type: "delta", text: "<!--POINTS-->\nRaw passthrough paragraph." };
        yield {
          type: "usage",
          inputTokens: -5,
          outputTokens: Number.NaN,
          cacheReadInputTokens: Number.POSITIVE_INFINITY,
        };
        yield {
          type: "usage",
          inputTokens: 100.9,
          outputTokens: 25.4,
          cacheReadInputTokens: -2,
        };
        yield { type: "done", finishReason: "stop" };
      },
    };

    const syncPushSpy = vi.fn();
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["anthropic", adapter]]),
      onRequestSyncPush: syncPushSpy,
    });

    // 1. [P1-8] Superseded abort skips D1 outbox and does NOT trigger sync push
    const hSuperseded = await coordinator.startBranchStream({
      nodeId: "n-superseded",
      profileId: "p-r2",
    });
    await activeFirstChunk.promise;
    await coordinator.abortAndWait("n-superseded", { skipOutbox: true });
    const supersededResult = await hSuperseded.done;
    expect(supersededResult.status).toBe("aborted");
    expect(supersededResult.superseded).toBe(true);
    expect(await storage.listOutbox()).toHaveLength(0);
    expect(syncPushSpy).not.toHaveBeenCalled();

    // 2. [P2-7 & P1-6] enableStructuredSummary: false passes raw text straight through without fallback keyPoints,
    //    and invalid usage fields are sanitized (negative/NaN dropped, floats floored)
    const hRaw = await coordinator.startBranchStream({
      nodeId: "n-raw",
      profileId: "p-r2",
      enableStructuredSummary: false,
    });
    const rawResult = await hRaw.done;
    expect(rawResult.status).toBe("completed");
    expect(rawResult.content).toBe("<!--POINTS-->\nRaw passthrough paragraph.");
    expect(rawResult.keyPoints).toBeUndefined();
    expect(rawResult.keyPointsSource).toBeUndefined();
    expect(rawResult.usage).toEqual({ inputTokens: 100, outputTokens: 25 });
    expect(capturedSystemPrompts[1]).toBeUndefined();

    // 3. [P2-9] #finalizeStartingAbort preserves existing node content & manual keyPoints even after queued write
    const origPut = storage.putEntity.bind(storage);
    const queuedWriteEntered = new Deferred<void>();
    const queuedWriteGate = new Deferred<void>();
    const putSpy = vi
      .spyOn(storage, "putEntity")
      .mockImplementation(async (entity, record, opts) => {
        const res = await origPut(entity, record as never, opts);
        if (
          entity === "nodes" &&
          (record as { id?: string; ai_meta_json?: string | null }).id === "n-start-preserve" &&
          (record as { ai_meta_json?: string | null }).ai_meta_json?.includes('"queued"')
        ) {
          queuedWriteEntered.resolve();
          await queuedWriteGate.promise;
        }
        return res;
      });

    const startPreservePromise = coordinator.startBranchStream({
      nodeId: "n-start-preserve",
      profileId: "p-r2",
      prompt: "New prompt",
    });
    await queuedWriteEntered.promise;
    expect(coordinator.abort("n-start-preserve", { skipOutbox: true })).toBe(true);
    queuedWriteGate.resolve();

    const startPreserveHandle = await startPreservePromise;
    const startPreserveResult = await startPreserveHandle.done;
    putSpy.mockRestore();

    expect(startPreserveResult.status).toBe("aborted");
    expect(startPreserveResult.content).toBe("Preserved original markdown content");
    expect(startPreserveResult.keyPoints).toEqual(["Pinned manual takeaway"]);
    expect(startPreserveResult.keyPointsSource).toBe("manual");

    const savedPreserved = await storage.getEntity("nodes", "n-start-preserve");
    expect(savedPreserved?.content).toBe("Preserved original markdown content");
    const savedPreservedMeta = parseStoredAiNodeMeta(savedPreserved?.ai_meta_json ?? null);
    expect(savedPreservedMeta.keyPoints).toEqual(["Pinned manual takeaway"]);
    expect(savedPreservedMeta.keyPointsSource).toBe("manual");
  });

  it("[PR14 R2 P1-4] refuses AI stream write-back (checkpoint, abort, completion) if node was concurrently converted to another kind (note, table, or timeline_task)", async () => {
    const storage = new MemoryStorage({ clientId: "sc-p14-kind-guard" });
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-p14", "openai_compat", "gpt-4o-mini"),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("n-to-note", { prompt: "原始笔记问答", content: "初始0" }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("n-to-table", { prompt: "原始问答", content: "初始" }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("n-to-tl", { prompt: "原始时间线问答", content: "初始2" }),
      { skipOutbox: true },
    );

    const noteGate = new Deferred<void>();
    const tableGate = new Deferred<void>();
    const tlGate = new Deferred<void>();
    const noteDeltaSent = new Deferred<void>();
    const tableDeltaSent = new Deferred<void>();
    const tlDeltaSent = new Deferred<void>();

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req) {
        yield { type: "start", model: req.model, startedAt: 1000 };
        if (req.nodeId === "n-to-note") {
          yield { type: "delta", text: "STALE_AI_DELTA_FOR_NOTE" };
          noteDeltaSent.resolve();
          await noteGate.promise;
          yield { type: "done", finishReason: "stop" };
          return;
        }
        if (req.nodeId === "n-to-table") {
          yield { type: "delta", text: "STALE_AI_DELTA_FOR_TABLE" };
          tableDeltaSent.resolve();
          await tableGate.promise;
          yield { type: "done", finishReason: "stop" };
          return;
        }
        yield { type: "delta", text: "STALE_AI_DELTA_FOR_TIMELINE" };
        tlDeltaSent.resolve();
        await tlGate.promise;
        yield { type: "error", code: "ABORTED", message: "aborted", retryable: false };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      checkpointIntervalMs: 10,
    });

    // 1. ai_branch -> note concurrent conversion must reject checkpoint & completion write-back!
    const hNote = await coordinator.startBranchStream({
      nodeId: "n-to-note",
      profileId: "p-p14",
    });
    await noteDeltaSent.promise;

    const curNote = await storage.getEntity("nodes", "n-to-note");
    expect(curNote).toBeTruthy();
    if (curNote) {
      await storage.putEntity(
        "nodes",
        {
          ...curNote,
          kind: "note",
          title: "用户笔记标题",
          content: "用户已转换后的干净笔记内容",
          ai_meta_json: null,
        },
        { skipOutbox: true },
      );
    }

    await new Promise((r) => setTimeout(r, 30));
    noteGate.resolve();
    await hNote.done;

    const afterNote = await storage.getEntity("nodes", "n-to-note");
    expect(afterNote?.kind).toBe("note");
    expect(afterNote?.content).toBe("用户已转换后的干净笔记内容");
    expect(afterNote?.content).not.toContain("STALE_AI_DELTA_FOR_NOTE");
    expect(afterNote?.ai_meta_json).toBeNull();
    expect(await storage.countOutbox()).toBe(0);

    // 2. ai_branch -> table concurrent conversion
    const hTable = await coordinator.startBranchStream({
      nodeId: "n-to-table",
      profileId: "p-p14",
    });
    await tableDeltaSent.promise;

    // Simulate user converting n-to-table into a `table` while stream is still in flight
    const curTable = await storage.getEntity("nodes", "n-to-table");
    expect(curTable).toBeTruthy();
    if (curTable) {
      await storage.putEntity(
        "nodes",
        {
          ...curTable,
          kind: "table",
          title: "用户表格标题",
          content: "| 列 | 值 |\n| --- | --- |\n| A | 1 |",
          ai_meta_json: null,
        },
        { skipOutbox: true },
      );
    }

    // Wait past checkpoint interval, then let stream finish cleanly
    await new Promise((r) => setTimeout(r, 30));
    tableGate.resolve();
    await hTable.done;

    const afterTable = await storage.getEntity("nodes", "n-to-table");
    expect(afterTable?.kind).toBe("table");
    expect(afterTable?.content).toBe("| 列 | 值 |\n| --- | --- |\n| A | 1 |");
    expect(afterTable?.content).not.toContain("STALE_AI_DELTA_FOR_TABLE");
    expect(afterTable?.ai_meta_json).toBeNull();
    expect(await storage.countOutbox()).toBe(0);

    // 3. Repeat for conversion to `timeline_task` with stream abort
    const hTl = await coordinator.startBranchStream({
      nodeId: "n-to-tl",
      profileId: "p-p14",
    });
    await tlDeltaSent.promise;

    const curTl = await storage.getEntity("nodes", "n-to-tl");
    expect(curTl).toBeTruthy();
    if (curTl) {
      await storage.putEntity(
        "nodes",
        {
          ...curTl,
          kind: "timeline_task",
          title: "时间线卡片",
          content: "转换后时间线原内容",
          ai_meta_json: null,
        },
        { skipOutbox: true },
      );
    }

    tlGate.resolve();
    await coordinator.abortAndWait("n-to-tl", { skipOutbox: true });
    await hTl.done;

    const afterTl = await storage.getEntity("nodes", "n-to-tl");
    expect(afterTl?.kind).toBe("timeline_task");
    expect(afterTl?.content).toBe("转换后时间线原内容");
    expect(afterTl?.content).not.toContain("STALE_AI_DELTA_FOR_TIMELINE");
    expect(afterTl?.ai_meta_json).toBeNull();
    expect(await storage.countOutbox()).toBe(0);
  });

  it("[PR14 R3 P2-4] #finalizeStartingAbort unconditionally re-reads storage even when queuedWritten is false so concurrent conversion/deletion is never overwritten", async () => {
    const storage = new MemoryStorage({ clientId: "client-r3-p24" });
    await storage.putEntity("provider_profiles", makeProfile("p-r3", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity("nodes", makeNode("n-toctou", { prompt: "TOCTOU test" }), {
      skipOutbox: true,
    });

    const profileReadEntered = new Deferred<void>();
    const profileReadGate = new Deferred<void>();
    const origGetEntity = storage.getEntity.bind(storage);
    storage.getEntity = (async (entity, id) => {
      // Pause after node has been read (queuedWritten is still false!), while reading provider_profiles
      if (entity === "provider_profiles" && id === "p-r3") {
        profileReadEntered.resolve();
        await profileReadGate.promise;
      }
      return origGetEntity(entity, id);
    }) as typeof storage.getEntity;

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: "done", finishReason: "stop" };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
    });

    // Start stream: reads `n-toctou` (still `ai_branch`), then pauses at profile read BEFORE writing `queued`
    const startPromise = coordinator.startBranchStream({
      nodeId: "n-toctou",
      profileId: "p-r3",
    });
    await profileReadEntered.promise;

    // Concurrently convert `n-toctou` into a `note` in storage AND abort the starting stream
    const current = await origGetEntity("nodes", "n-toctou");
    expect(current).toBeTruthy();
    if (current) {
      await storage.putEntity(
        "nodes",
        {
          ...current,
          kind: "note",
          title: "已转换为笔记",
          content: "用户新编辑的笔记内容",
        },
        { skipOutbox: true },
      );
    }
    coordinator.abort("n-toctou");

    // Resume profile read -> #finalizeStartingAbort runs with queuedWritten=false
    profileReadGate.resolve();
    const handle = await startPromise;
    await handle.done;

    // Storage MUST retain the converted `note`, NOT be overwritten with the stale `ai_branch` snapshot!
    const finalNode = await origGetEntity("nodes", "n-toctou");
    expect(finalNode?.kind).toBe("note");
    expect(finalNode?.title).toBe("已转换为笔记");
    expect(finalNode?.content).toBe("用户新编辑的笔记内容");
    expect(finalNode?.ai_meta_json).toBeNull();
    expect(await storage.countOutbox()).toBe(0);
  });

  it("[PR23 R2 P1-1] rejects non-streamable node kinds (timeline_task) at startBranchStream entry without modifying storage or outbox", async () => {
    const storage = new MemoryStorage({ clientId: "client-reject-timeline" });
    await storage.putEntity("provider_profiles", makeProfile("p-tl", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    const originalTimelineJson = JSON.stringify({
      lane: "冲刺",
      items: [
        {
          id: "t1",
          title: "保持不变",
          status: "todo",
          priority: "high",
          startRatio: 0,
          endRatio: 0.5,
        },
      ],
    });
    await storage.putEntity(
      "nodes",
      makeNode("n-timeline-reject", {
        kind: "timeline_task",
        title: "时间线任务卡",
        prompt: "即便有 prompt 也不应允许流式写入",
        content: "原始时间线说明内容",
        timeline_json: originalTimelineJson,
        ai_meta_json: null,
      }),
      { skipOutbox: true },
    );
    const beforeNode = await storage.getEntity("nodes", "n-timeline-reject");

    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(): AsyncIterable<StreamChunk> {
        yield { type: "done", finishReason: "stop" };
      },
    };
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
    });

    await expect(
      coordinator.startBranchStream({
        nodeId: "n-timeline-reject",
        profileId: "p-tl",
      }),
    ).rejects.toThrow(RangeError);

    expect(coordinator.getNodeStatus("n-timeline-reject")).toBeNull();
    expect(await storage.countOutbox()).toBe(0);
    const afterNode = await storage.getEntity("nodes", "n-timeline-reject");
    expect(afterNode).toEqual(beforeNode);
  });

  it("[PR23 R2 P2-1] preserves handwritten note content when aborted while queued (#finalizeQueuedAbort)", async () => {
    const storage = new MemoryStorage({ clientId: "client-queued-abort-preserve" });
    await storage.putEntity("provider_profiles", makeProfile("p-qa", "openai_compat", "gpt-4o"), {
      skipOutbox: true,
    });
    await storage.putEntity(
      "nodes",
      makeNode("n-blocker", { kind: "note", prompt: "占用唯一并发槽", content: "阻塞节点" }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("n-queued-note", {
        kind: "note",
        title: "手写灵感卡",
        prompt: "",
        content: "用户精心写下的原始手写正文，排队取消后绝不能清空！",
      }),
      { skipOutbox: true },
    );

    const blockerStarted = new Deferred<void>();
    const blockerGate = new Deferred<void>();
    const adapter: ModelAdapter = {
      kind: "openai_compat",
      requiresDesktop: false,
      async *stream(req): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: 1000 };
        blockerStarted.resolve();
        await blockerGate.promise;
        yield { type: "done", finishReason: "stop" };
      },
    };

    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["openai_compat", adapter]]),
      maxConcurrent: 1,
    });

    // Occupy the single concurrency slot with n-blocker
    const blockerHandle = await coordinator.startBranchStream({
      nodeId: "n-blocker",
      profileId: "p-qa",
    });
    await blockerStarted.promise;

    // Queue handwritten note node behind n-blocker, then abort it while still queued
    const queuedHandle = await coordinator.startBranchStream({
      nodeId: "n-queued-note",
      profileId: "p-qa",
    });
    expect(coordinator.getNodeStatus("n-queued-note")).toBe("queued");

    expect(coordinator.abort("n-queued-note")).toBe(true);
    const queuedResult = await queuedHandle.done;

    expect(queuedResult.status).toBe("aborted");
    expect(queuedResult.streamMode).toBe("note");
    expect(queuedResult.content).toBe("用户精心写下的原始手写正文，排队取消后绝不能清空！");

    const savedNote = await storage.getEntity("nodes", "n-queued-note");
    expect(savedNote?.kind).toBe("note");
    expect(savedNote?.content).toBe("用户精心写下的原始手写正文，排队取消后绝不能清空！");
    expect(parseStoredAiNodeMeta(savedNote?.ai_meta_json ?? null).status).toBe("aborted");

    blockerGate.resolve();
    await blockerHandle.done;
  });

  it("supports v0.4 in-place streaming on note nodes with Plan-A keyPoints, 1s skipOutbox checkpoints, preserved handwritten prompt, 1-hop cross_link context, and legacy ai_branch retry compat", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage({ clientId: "client-v04-note-stream" });
    await storage.putEntity(
      "provider_profiles",
      makeProfile("p-v04", "anthropic", "claude-sonnet"),
      {
        skipOutbox: true,
      },
    );

    // 1. Seed a handwritten note (prompt="") connected via 1-hop cross_link to a reference note
    await storage.putEntity(
      "nodes",
      makeNode("n-cross-ref", {
        kind: "note",
        title: "神经机制卡片",
        prompt: "",
        content: "前额叶皮层负责抑制冲动并维持目标。",
        ai_meta_json: JSON.stringify({
          providerId: "",
          model: "",
          status: "draft",
          timestampLabel: "",
          keyPoints: ["前额叶维持目标", "新奇刺激提升多巴胺"],
          keyPointsSource: "manual",
        }),
        created_at: 100,
      }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "nodes",
      makeNode("n-handwritten", {
        kind: "note",
        title: "如何克服任务启动阻力",
        prompt: "",
        content: "每次写长文档前都会拖延半小时，怎么破局？",
        created_at: 200,
      }),
      { skipOutbox: true },
    );
    await storage.putEntity(
      "edges",
      {
        id: "e-cross-v04",
        workspace_id: "ws-stream",
        source_node_id: "n-cross-ref",
        target_node_id: "n-handwritten",
        kind: "cross_link",
        label: "",
      },
      { skipOutbox: true },
    );

    const writes: Array<{ skipOutbox: boolean; kind: string; prompt: string; content: string }> =
      [];
    const origPut = storage.putEntity.bind(storage);
    storage.putEntity = (async (entity, input, options?: PutEntityOptions) => {
      if (entity === "nodes" && input.id === "n-handwritten") {
        writes.push({
          skipOutbox: options?.skipOutbox === true,
          kind: "kind" in input ? String(input.kind) : "",
          prompt: "prompt" in input ? String(input.prompt) : "",
          content: "content" in input ? String(input.content) : "",
        });
      }
      return origPut(entity, input, options);
    }) as typeof storage.putEntity;

    const capturedRequests: StreamRequest[] = [];
    const chunkGate = new Deferred<void>();
    const midStreamReached = new Deferred<void>();

    const adapter: ModelAdapter = {
      kind: "anthropic",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        capturedRequests.push(req);
        yield { type: "start", model: req.model, startedAt: 1_770_000_000_000 };
        yield {
          type: "delta",
          text: "<!--POINTS-->\n- 先写 2 分钟粗糙提纲\n- 关联前额叶目标提示\n<!--DETAIL-->\n### 破局步骤\n\n先用 2 分钟写下最粗糙的提纲，",
        };
        midStreamReached.resolve();
        await chunkGate.promise;
        yield { type: "delta", text: "再逐步补充细节。" };
        yield { type: "done", finishReason: "stop" };
      },
    };

    let syncPushCount = 0;
    const events: StreamCoordinatorEvent[] = [];
    const coordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["anthropic", adapter]]),
      checkpointIntervalMs: 1_000,
      onRequestSyncPush: () => {
        syncPushCount += 1;
      },
    });
    coordinator.subscribe((ev) => events.push(ev));

    const handle = await coordinator.startBranchStream({
      nodeId: "n-handwritten",
      profileId: "p-v04",
    });

    await midStreamReached.promise;
    // Advance 1000ms to fire mid-stream checkpoint with skipOutbox=true
    await vi.advanceTimersByTimeAsync(1_000);
    expect(syncPushCount).toBe(0);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes.every((w) => w.skipOutbox === true)).toBe(true);
    expect(writes.every((w) => w.kind === "note")).toBe(true);
    expect(writes[writes.length - 1]?.prompt).toBe(
      "如何克服任务启动阻力\n\n每次写长文档前都会拖延半小时，怎么破局？",
    );

    // Finish stream -> single terminal Outbox push
    chunkGate.resolve();
    const result = await handle.done;

    expect(result.streamMode).toBe("note");
    expect(result.status).toBe("completed");
    expect(result.keyPoints).toEqual(["先写 2 分钟粗糙提纲", "关联前额叶目标提示"]);
    expect(result.keyPointsSource).toBe("stream");
    expect(result.content).toBe("### 破局步骤\n\n先用 2 分钟写下最粗糙的提纲，再逐步补充细节。");
    expect(result.includedCrossLinkNodes).toEqual([{ id: "n-cross-ref", title: "神经机制卡片" }]);
    expect(syncPushCount).toBe(1);
    expect(writes[writes.length - 1]?.skipOutbox).toBe(false);

    // Verify 1-hop cross_link context & handwritten prompt were sent to the model
    const sentMessages = capturedRequests[0]?.messages ?? [];
    const relatedMsg = sentMessages.find((m) => m.content.includes("<related "));
    expect(relatedMsg?.content).toContain("神经机制卡片");
    expect(relatedMsg?.content).toContain("前额叶维持目标");
    expect(sentMessages[sentMessages.length - 1]?.content).toBe(
      "如何克服任务启动阻力\n\n每次写长文档前都会拖延半小时，怎么破局？",
    );

    // Persisted record keeps kind="note", preserves handwritten prompt, and stores Plan-A keyPoints
    const persistedNote = await storage.getEntity("nodes", "n-handwritten");
    expect(persistedNote?.kind).toBe("note");
    expect(persistedNote?.prompt).toBe(
      "如何克服任务启动阻力\n\n每次写长文档前都会拖延半小时，怎么破局？",
    );
    expect(persistedNote?.content).toBe(
      "### 破局步骤\n\n先用 2 分钟写下最粗糙的提纲，再逐步补充细节。",
    );
    const persistedMeta = parseStoredAiNodeMeta(persistedNote?.ai_meta_json ?? null);
    expect(persistedMeta.status).toBe("completed");
    expect(persistedMeta.keyPoints).toEqual(["先写 2 分钟粗糙提纲", "关联前额叶目标提示"]);
    expect(events.some((ev) => ev.type === "delta" && ev.streamMode === "note")).toBe(true);

    // 2. Legacy ai_branch retry continues working identically without rewriting kind!
    await storage.putEntity(
      "nodes",
      makeNode("n-legacy-ai", {
        kind: "ai_branch",
        prompt: "历史 AI 卡片问题",
        content: "旧回答",
        ai_meta_json: JSON.stringify({
          providerId: "p-v04",
          model: "claude-sonnet",
          status: "completed",
          timestampLabel: "09:00",
        }),
      }),
      { skipOutbox: true },
    );
    const legacyAdapter: ModelAdapter = {
      kind: "anthropic",
      requiresDesktop: false,
      async *stream(req: StreamRequest): AsyncIterable<StreamChunk> {
        yield { type: "start", model: req.model, startedAt: 1_770_000_010_000 };
        yield { type: "delta", text: "<!--POINTS-->\n- 兼容要点\n<!--DETAIL-->\n兼容详细回答" };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const legacyCoordinator = new StreamCoordinator({
      storage,
      adapters: new Map([["anthropic", legacyAdapter]]),
    });
    const retryHandle = await legacyCoordinator.retry("n-legacy-ai");
    const retryResult = await retryHandle.done;
    expect(retryResult.streamMode).toBe("ai_branch");
    expect(retryResult.status).toBe("completed");
    const retriedLegacy = await storage.getEntity("nodes", "n-legacy-ai");
    expect(retriedLegacy?.kind).toBe("ai_branch");
    expect(retriedLegacy?.prompt).toBe("历史 AI 卡片问题");
    expect(retriedLegacy?.content).toBe("兼容详细回答");
  });
});
