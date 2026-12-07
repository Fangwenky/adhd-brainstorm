export const SSE_DONE_SENTINEL = "[DONE]";

export interface SseEvent {
  readonly event: string;
  readonly data: string;
  readonly id?: string;
  readonly retry?: number;
}

export interface ParseSseOptions {
  readonly signal?: AbortSignal;
  /**
   * When true (default), stops cleanly upon receiving a `data: [DONE]` sentinel event.
   */
  readonly stopOnDoneSentinel?: boolean;
}

/**
 * Streaming Server-Sent Events (SSE) parser using `TextDecoder({ stream: true })`.
 *
 * - Correctly decodes multi-byte UTF-8 characters (e.g. CJK, emoji) split across arbitrary chunks.
 * - Handles `\r\n`, `\n`, and chunk-boundary-split `\r` + `\n`.
 * - Concatenates multi-line `data:` fields, tracks `event:` / `id:` / `retry:`, ignores `:` comments.
 * - Immediately cancels the underlying `ReadableStreamDefaultReader` when `signal` aborts.
 */
export async function* parseSseStream(
  stream: ReadableStream<Uint8Array>,
  options: ParseSseOptions = {},
): AsyncGenerator<SseEvent, void, void> {
  const { signal, stopOnDoneSentinel = true } = options;
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");

  let aborted = false;
  const onAbort = () => {
    aborted = true;
    void reader.cancel(signal?.reason).catch(() => {});
  };

  if (signal) {
    if (signal.aborted) {
      aborted = true;
      await reader.cancel(signal.reason).catch(() => {});
      reader.releaseLock();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  let buffer = "";
  let pendingCr = false;
  let eventName = "message";
  let dataLines: string[] = [];
  let eventId: string | undefined;
  let eventRetry: number | undefined;

  const flushEvent = (): SseEvent | null => {
    if (dataLines.length === 0) {
      eventName = "message";
      eventRetry = undefined;
      return null;
    }
    const event: SseEvent = {
      event: eventName || "message",
      data: dataLines.join("\n"),
      ...(eventId !== undefined ? { id: eventId } : {}),
      ...(eventRetry !== undefined ? { retry: eventRetry } : {}),
    };
    eventName = "message";
    dataLines = [];
    eventRetry = undefined;
    return event;
  };

  const processLine = (line: string): SseEvent | null => {
    if (line === "") {
      return flushEvent();
    }
    // Comment line
    if (line.startsWith(":")) {
      return null;
    }
    const colonIdx = line.indexOf(":");
    let field: string;
    let value: string;
    if (colonIdx === -1) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colonIdx);
      value = line.slice(colonIdx + 1);
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }
    }

    switch (field) {
      case "event":
        eventName = value;
        break;
      case "data":
        dataLines.push(value);
        break;
      case "id":
        if (!value.includes("\u0000")) {
          eventId = value;
        }
        break;
      case "retry":
        if (/^\d+$/.test(value)) {
          eventRetry = Number.parseInt(value, 10);
        }
        break;
      default:
        break;
    }
    return null;
  };

  const extractCompleteLines = (input: string): string[] => {
    const lines: string[] = [];
    let start = 0;

    if (pendingCr) {
      pendingCr = false;
      if (input.startsWith("\n")) {
        start = 1;
      }
    }

    for (let i = start; i < input.length; i += 1) {
      const ch = input.charCodeAt(i);
      if (ch === 10) {
        // \n
        lines.push(input.slice(start, i));
        start = i + 1;
      } else if (ch === 13) {
        // \r
        lines.push(input.slice(start, i));
        if (i + 1 < input.length) {
          if (input.charCodeAt(i + 1) === 10) {
            i += 1;
          }
          start = i + 1;
        } else {
          // \r at very end of chunk — remember in case next chunk starts with \n
          pendingCr = true;
          start = i + 1;
        }
      }
    }

    buffer = input.slice(start);
    return lines;
  };

  let reachedEnd = false;
  try {
    while (!aborted) {
      const { done, value } = await reader.read();
      if (aborted) {
        break;
      }
      if (done) {
        reachedEnd = true;
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }

      const decoded = decoder.decode(value, { stream: true });
      const lines = extractCompleteLines(buffer + decoded);
      for (const line of lines) {
        const event = processLine(line);
        if (!event) {
          continue;
        }
        if (stopOnDoneSentinel && event.data.trim() === SSE_DONE_SENTINEL) {
          await reader.cancel().catch(() => {});
          reachedEnd = true;
          return;
        }
        yield event;
        if (aborted) {
          return;
        }
      }
    }

    if (!aborted && reachedEnd) {
      const tail = decoder.decode();
      const combined = buffer + tail;
      if (combined.length > 0) {
        const lines = extractCompleteLines(`${combined}\n`);
        for (const line of lines) {
          const event = processLine(line);
          if (event) {
            if (stopOnDoneSentinel && event.data.trim() === SSE_DONE_SENTINEL) {
              return;
            }
            yield event;
          }
        }
      }
      const trailing = flushEvent();
      if (trailing && !(stopOnDoneSentinel && trailing.data.trim() === SSE_DONE_SENTINEL)) {
        yield trailing;
      }
    }
  } finally {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    if (!reachedEnd) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
}
