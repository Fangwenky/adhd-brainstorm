import {
  createStructuredOutputParser,
  type KeyPointsSource,
  type StructuredOutputParser,
  type StructuredParserPhase,
} from "@adhd-brainstorm/shared";

export interface MockStreamHandle {
  readonly nodeId: string;
  readonly fullText: string;
  readonly chars: readonly string[];
  readonly parser: StructuredOutputParser;
  cursor: number;
  status: "streaming" | "completed" | "aborted";
}

export interface MockStreamTickUpdate {
  readonly nodeId: string;
  readonly content: string;
  readonly completed: boolean;
  readonly keyPoints?: readonly string[];
  readonly keyPointsSource?: KeyPointsSource;
  readonly structuredPhase?: StructuredParserPhase;
}

/**
 * Pure concurrent mock streaming scheduler for Demo mode.
 * Supports multiple nodes streaming simultaneously without blocking one another,
 * allows independent aborting of any single branch, and pipes every chunk through
 * the exact same Plan-A `createStructuredOutputParser()` state machine used by live models.
 */
export class MockStreamEngine {
  private readonly streams = new Map<string, MockStreamHandle>();
  private readonly charsPerTick: number;

  constructor(charsPerTick = 3) {
    this.charsPerTick = Number.isFinite(charsPerTick) ? Math.max(1, Math.floor(charsPerTick)) : 3;
  }

  start(nodeId: string, fullText: string): void {
    const chars = Array.from(fullText);
    this.streams.set(nodeId, {
      nodeId,
      fullText,
      chars,
      parser: createStructuredOutputParser(),
      cursor: 0,
      status: "streaming",
    });
  }

  abort(nodeId: string): boolean {
    const handle = this.streams.get(nodeId);
    if (handle?.status !== "streaming") {
      return false;
    }
    handle.status = "aborted";
    this.streams.delete(nodeId);
    return true;
  }

  isStreaming(nodeId: string): boolean {
    return this.streams.get(nodeId)?.status === "streaming";
  }

  activeCount(): number {
    return this.streams.size;
  }

  /**
   * Advances every active stream by one staggered tick and returns clean marker-free payloads
   * (with live incremental `keyPoints` for Plan-A formatted responses).
   */
  tick(): MockStreamTickUpdate[] {
    const updates: MockStreamTickUpdate[] = [];
    for (const [nodeId, handle] of this.streams.entries()) {
      if (handle.status !== "streaming") {
        continue;
      }
      const safeCursor = Number.isFinite(handle.cursor) && handle.cursor >= 0 ? handle.cursor : 0;
      const nextCursor = Math.min(handle.chars.length, safeCursor + this.charsPerTick);
      const chunk = handle.chars.slice(safeCursor, nextCursor).join("");
      handle.cursor = nextCursor;
      const completed = handle.cursor >= handle.chars.length;

      let snap = handle.parser.push(chunk);
      if (completed) {
        snap = handle.parser.finish();
        handle.status = "completed";
        this.streams.delete(nodeId);
      }

      const isPlanAStructured =
        !snap.usedFallback &&
        snap.phase !== "detecting" &&
        (snap.keyPoints.length > 0 || completed);
      updates.push({
        nodeId,
        content: snap.detailMarkdown,
        completed,
        ...(isPlanAStructured
          ? {
              keyPoints: [...snap.keyPoints],
              keyPointsSource: snap.keyPointsSource,
              structuredPhase: snap.phase,
            }
          : !snap.usedFallback && snap.phase !== "detecting"
            ? { structuredPhase: snap.phase }
            : {}),
      });
    }
    return updates;
  }

  clear(): void {
    this.streams.clear();
  }
}
