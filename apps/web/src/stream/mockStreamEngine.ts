export interface MockStreamHandle {
  readonly nodeId: string;
  readonly fullText: string;
  cursor: number;
  status: "streaming" | "completed" | "aborted";
}

export interface MockStreamTickUpdate {
  readonly nodeId: string;
  readonly content: string;
  readonly completed: boolean;
}

/**
 * Pure concurrent mock streaming scheduler for Phase 0 playable prototype.
 * Supports multiple nodes streaming simultaneously without blocking one another,
 * and allows independent aborting of any single branch.
 */
export class MockStreamEngine {
  private readonly streams = new Map<string, MockStreamHandle>();
  private readonly charsPerTick: number;

  constructor(charsPerTick = 3) {
    this.charsPerTick = Math.max(1, charsPerTick);
  }

  start(nodeId: string, fullText: string): void {
    this.streams.set(nodeId, {
      nodeId,
      fullText,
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
   * Advances every active stream by one staggered tick and returns updated node payloads.
   */
  tick(): MockStreamTickUpdate[] {
    const updates: MockStreamTickUpdate[] = [];
    for (const [nodeId, handle] of this.streams.entries()) {
      if (handle.status !== "streaming") {
        continue;
      }
      handle.cursor = Math.min(handle.fullText.length, handle.cursor + this.charsPerTick);
      const completed = handle.cursor >= handle.fullText.length;
      if (completed) {
        handle.status = "completed";
        this.streams.delete(nodeId);
      }
      updates.push({
        nodeId,
        content: handle.fullText.slice(0, handle.cursor),
        completed,
      });
    }
    return updates;
  }

  clear(): void {
    this.streams.clear();
  }
}
