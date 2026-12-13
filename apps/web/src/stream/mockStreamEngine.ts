import {
  createStructuredOutputParser,
  type KeyPointsSource,
  type StructuredOutputParser,
  type StructuredParserPhase,
  serializeTableToMarkdown,
  type TableData,
} from "@adhd-brainstorm/shared";
import { parseAiTableMarkdown } from "./tableSanitizer.js";

export type MockStreamMode = "structured" | "table";

export interface MockStreamHandle {
  readonly nodeId: string;
  readonly fullText: string;
  readonly chars: readonly string[];
  readonly mode: MockStreamMode;
  readonly parser: StructuredOutputParser | null;
  cursor: number;
  accumulatedRaw: string;
  lastTableLineCount: number;
  lastTable: TableData | undefined;
  status: "streaming" | "completed" | "aborted";
}

export interface MockStreamTickUpdate {
  readonly nodeId: string;
  readonly streamMode: "table" | "ai_branch";
  readonly content: string;
  readonly completed: boolean;
  readonly keyPoints?: readonly string[];
  readonly keyPointsSource?: KeyPointsSource;
  readonly structuredPhase?: StructuredParserPhase;
  readonly table?: TableData;
  readonly errorMessage?: string;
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

  start(nodeId: string, fullText: string, mode: MockStreamMode = "structured"): void {
    const chars = Array.from(fullText);
    this.streams.set(nodeId, {
      nodeId,
      fullText,
      chars,
      mode,
      parser: mode === "structured" ? createStructuredOutputParser() : null,
      cursor: 0,
      accumulatedRaw: "",
      lastTableLineCount: 0,
      lastTable: undefined,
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
      const stepChars =
        handle.mode === "table" ? Math.max(this.charsPerTick, 10) : this.charsPerTick;
      const nextCursor = Math.min(handle.chars.length, safeCursor + stepChars);
      const chunk = handle.chars.slice(safeCursor, nextCursor).join("");
      handle.cursor = nextCursor;
      const completed = handle.cursor >= handle.chars.length;

      if (handle.mode === "table" || handle.parser === null) {
        handle.accumulatedRaw += chunk;
        let nextTable: TableData | undefined;
        let errorMessage: string | undefined;
        if (completed) {
          const parsed = parseAiTableMarkdown(handle.accumulatedRaw);
          if (parsed && parsed.columns.length > 0) {
            handle.lastTable = parsed;
            nextTable = parsed;
          } else {
            handle.lastTable = undefined;
            errorMessage = "AI 输出未能解析为有效表格，已保留原表格内容";
          }
          handle.status = "completed";
          this.streams.delete(nodeId);
        } else {
          const lastNl = handle.accumulatedRaw.lastIndexOf("\n");
          if (lastNl > 0) {
            const completePrefix = handle.accumulatedRaw.slice(0, lastNl);
            const lineCount = completePrefix.split("\n").length;
            if (lineCount > handle.lastTableLineCount) {
              handle.lastTableLineCount = lineCount;
              const parsed = parseAiTableMarkdown(completePrefix);
              if (parsed && parsed.columns.length > 0) {
                handle.lastTable = parsed;
                nextTable = parsed;
              }
            }
          }
        }
        const finalContent =
          completed && handle.lastTable
            ? serializeTableToMarkdown(handle.lastTable)
            : nextTable !== undefined
              ? serializeTableToMarkdown(nextTable)
              : "";
        updates.push({
          nodeId,
          streamMode: "table",
          content: finalContent,
          completed,
          ...(nextTable !== undefined
            ? { table: nextTable }
            : completed && handle.lastTable !== undefined
              ? { table: handle.lastTable }
              : {}),
          ...(errorMessage !== undefined ? { errorMessage } : {}),
        });
        continue;
      }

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
        streamMode: "ai_branch",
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
