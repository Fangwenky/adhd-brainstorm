import type { KeyPointsSource } from "../schema/domain.js";

export const STRUCTURED_POINTS_MARKER = "<!--POINTS-->";
export const STRUCTURED_DETAIL_MARKER = "<!--DETAIL-->";
export const STRUCTURED_DETECT_MAX_CHARS = 64;
export const DEFAULT_MAX_KEY_POINTS = 5;
export const DEFAULT_FALLBACK_KEY_POINTS = 4;

/**
 * Lightweight Plan-A system prompt instruction guiding models to stream concise key points
 * followed by the complete Markdown answer in a single request.
 */
export const STRUCTURED_OUTPUT_SYSTEM_PROMPT = [
  "Format your response in two parts using these exact marker lines:",
  STRUCTURED_POINTS_MARKER,
  "- 3 to 5 concise bullet takeaways (each under 28 words)",
  STRUCTURED_DETAIL_MARKER,
  "Complete detailed Markdown answer.",
].join("\n");

export type StructuredParserPhase =
  | "detecting"
  | "in_points"
  | "in_detail"
  | "fallback_raw"
  | "done";

export interface StructuredOutputParserOptions {
  readonly maxKeyPoints?: number;
  readonly detectMaxChars?: number;
}

export interface StructuredOutputSnapshot {
  readonly phase: StructuredParserPhase;
  readonly keyPoints: readonly string[];
  readonly keyPointsSource: KeyPointsSource;
  readonly detailMarkdown: string;
  /** Newly committed clean detail text emitted by the most recent `push()` or `finish()` call. */
  readonly detailDelta: string;
  readonly usedFallback: boolean;
  readonly done: boolean;
}

export interface StructuredOutputParser {
  push(chunk: string): StructuredOutputSnapshot;
  finish(): StructuredOutputSnapshot;
  getSnapshot(): StructuredOutputSnapshot;
}

const PROTOCOL_MARKERS = [STRUCTURED_POINTS_MARKER, STRUCTURED_DETAIL_MARKER] as const;

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanBulletPoint(rawLine: string): string | null {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed === STRUCTURED_POINTS_MARKER || trimmed === STRUCTURED_DETAIL_MARKER) {
    return null;
  }
  const stripped = trimmed
    .replace(/^[-*+•]\s+\[[ xX\-~]\]\s+/, "")
    .replace(/^[-*+•]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .trim();
  const clean = stripInlineMarkdown(stripped);
  return clean.length > 0 ? clean : null;
}

function truncateKeyPoint(text: string, maxChars = 120): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Pure fallback extractor for historical v0.1 Markdown cards or non-compliant model responses.
 * Never mutates the original content; extracts clean bullet/heading/sentence takeaways.
 */
export function extractFallbackKeyPoints(
  content: string,
  maxPoints: number = DEFAULT_FALLBACK_KEY_POINTS,
): string[] {
  const limit = Math.max(0, Math.floor(maxPoints));
  if (limit === 0 || content.trim().length === 0) {
    return [];
  }

  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  const structuredCandidates: string[] = [];
  const paragraphLines: string[] = [];
  let insideFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      insideFence = !insideFence;
      continue;
    }
    if (insideFence || trimmed.length === 0) {
      continue;
    }
    // Skip horizontal rules and GFM table delimiter rows.
    if (/^[-*_]{3,}$/.test(trimmed) || /^\|?[\s:|-]+\|?$/.test(trimmed)) {
      continue;
    }
    // Strip accidental protocol markers if ever passed directly.
    if (trimmed === STRUCTURED_POINTS_MARKER || trimmed === STRUCTURED_DETAIL_MARKER) {
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      const cleaned = stripInlineMarkdown(headingMatch[1] ?? "");
      if (cleaned.length >= 2) {
        structuredCandidates.push(cleaned);
      }
      continue;
    }

    const listMatch = trimmed.match(/^(?:[-*+•]\s+(?:\[[ xX\-~]\]\s+)?|\d+[.)]\s+)(.+)$/);
    if (listMatch) {
      const cleaned = stripInlineMarkdown(listMatch[1] ?? "");
      if (cleaned.length >= 2) {
        structuredCandidates.push(cleaned);
      }
      continue;
    }

    const quoteStripped = trimmed.replace(/^>\s*/, "").trim();
    if (quoteStripped.length > 0) {
      paragraphLines.push(quoteStripped);
    }
  }

  const results: string[] = [];
  const seen = new Set<string>();

  const tryAdd = (candidate: string): boolean => {
    const cleaned = truncateKeyPoint(stripInlineMarkdown(candidate));
    if (cleaned.length < 2) {
      return false;
    }
    const key = cleaned.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    results.push(cleaned);
    return results.length >= limit;
  };

  for (const item of structuredCandidates) {
    if (tryAdd(item)) {
      return results;
    }
  }

  // Fill remaining slots from prose sentences across paragraphs.
  const prose = paragraphLines.join("\n");
  if (prose.length > 0) {
    const sentences = prose
      .split(/(?<=[。！？!?]|\.(?=\s|$))|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    for (const sentence of sentences) {
      if (tryAdd(sentence)) {
        return results;
      }
    }
  }

  return results;
}

/**
 * Computes the length of the longest trailing suffix of `text` that is a non-empty strict prefix
 * of any protocol marker (`<!--POINTS-->` or `<!--DETAIL-->`).
 */
function findTrailingMarkerPrefixLength(text: string): number {
  let maxLen = 0;
  for (const marker of PROTOCOL_MARKERS) {
    const upper = Math.min(text.length, marker.length - 1);
    for (let len = upper; len >= 1; len -= 1) {
      if (len <= maxLen) {
        break;
      }
      if (text.endsWith(marker.slice(0, len))) {
        maxLen = len;
        break;
      }
    }
  }
  return maxLen;
}

/**
 * Strips any complete protocol markers (`<!--POINTS-->` / `<!--DETAIL-->`) from committed detail text.
 */
function stripCompleteProtocolMarkers(text: string): {
  readonly text: string;
  readonly strippedAtEnd: boolean;
} {
  let out = text;
  let strippedAtEnd = false;
  for (const marker of PROTOCOL_MARKERS) {
    if (out.includes(marker)) {
      if (new RegExp(`${marker}[ \\t]*$`).test(out)) {
        strippedAtEnd = true;
      }
      const standaloneRe = new RegExp(`(^|\\r?\\n)[ \\t]*${marker}[ \\t]*(?:\\r?\\n|$)`, "g");
      out = out
        .replace(standaloneRe, (_match, leading: string) => (leading.length > 0 ? "\n" : ""))
        .replaceAll(marker, "");
    }
  }
  return { text: out, strippedAtEnd };
}

/**
 * Creates a stateful incremental Plan-A streaming parser for `<!--POINTS-->` / `<!--DETAIL-->`.
 *
 * Guarantees:
 * - Tail holdback prevents half-received marker prefixes (even under 1-char chunking) from leaking.
 * - Non-compliant responses transition to `fallback_raw` within `detectMaxChars` (default 64)
 *   with ZERO dropped characters.
 * - Final `detailMarkdown` is strictly free of `<!--POINTS-->` and `<!--DETAIL-->` tags.
 */
export function createStructuredOutputParser(
  options: StructuredOutputParserOptions = {},
): StructuredOutputParser {
  const maxKeyPoints = Math.max(1, Math.floor(options.maxKeyPoints ?? DEFAULT_MAX_KEY_POINTS));
  const detectMaxChars = Math.max(
    STRUCTURED_POINTS_MARKER.length,
    Math.floor(options.detectMaxChars ?? STRUCTURED_DETECT_MAX_CHARS),
  );

  let phase: StructuredParserPhase = "detecting";
  let usedFallback = false;
  let detectBuffer = "";
  let pointsLineBuffer = "";
  let detailHoldback = "";
  let swallowNextNewlineAfterMarker = false;
  let detailStarted = false;
  let detailMarkdown = "";
  let keyPoints: string[] = [];
  let keyPointsSource: KeyPointsSource = "stream";
  const rawPointLines: string[] = [];

  const appendPointLine = (line: string): void => {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }
    rawPointLines.push(trimmed);
    const cleaned = cleanBulletPoint(trimmed);
    if (cleaned && keyPoints.length < maxKeyPoints) {
      keyPoints.push(cleaned);
    }
  };

  const emitDetailChunk = (raw: string, stripMarkers: boolean): string => {
    if (raw.length === 0) {
      return "";
    }
    if (!stripMarkers) {
      detailMarkdown += raw;
      return raw;
    }

    let combined = detailHoldback + raw;
    detailHoldback = "";

    if (swallowNextNewlineAfterMarker) {
      if (/^[ \t]*\r?$/.test(combined)) {
        // Still waiting for the trailing newline right after a stripped marker.
        detailHoldback = combined;
        return "";
      }
      combined = combined.replace(/^[ \t]*\r?\n/, "");
      swallowNextNewlineAfterMarker = false;
    }

    // Remove any complete protocol markers that may have just completed across chunk boundaries.
    const stripped = stripCompleteProtocolMarkers(combined);
    combined = stripped.text;
    if (stripped.strippedAtEnd) {
      swallowNextNewlineAfterMarker = true;
    }

    // Hold back any trailing strict prefix of `<!--POINTS-->` or `<!--DETAIL-->` (<= 12 chars)
    // so split tags can never leak into visible detail text.
    const holdLen = findTrailingMarkerPrefixLength(combined);
    if (holdLen > 0) {
      detailHoldback = combined.slice(combined.length - holdLen);
      combined = combined.slice(0, combined.length - holdLen);
    }

    if (!detailStarted) {
      combined = combined.replace(/^(?:\r?\n)+/, "");
      if (combined.length > 0) {
        detailStarted = true;
      }
    }

    if (combined.length > 0) {
      detailMarkdown += combined;
    }
    return combined;
  };

  const processInPoints = (incoming: string): string => {
    pointsLineBuffer += incoming;
    let deltaOut = "";

    while (phase === "in_points") {
      const markerIdx = pointsLineBuffer.indexOf(STRUCTURED_DETAIL_MARKER);
      const newlineIdx = pointsLineBuffer.indexOf("\n");

      // If `<!--DETAIL-->` appears before the next newline (or without a newline yet):
      if (markerIdx !== -1 && (newlineIdx === -1 || markerIdx < newlineIdx)) {
        const beforeMarker = pointsLineBuffer.slice(0, markerIdx);
        const afterMarker = pointsLineBuffer.slice(markerIdx + STRUCTURED_DETAIL_MARKER.length);

        // Wait if only horizontal spaces or a lone `\r` follow the marker, so we consume its trailing newline cleanly.
        if (/^[ \t]*\r?$/.test(afterMarker)) {
          // Consume any complete lines strictly before the marker line first, keeping the marker in buffer.
          const lastNlBefore = beforeMarker.lastIndexOf("\n");
          if (lastNlBefore !== -1) {
            const readyPrefix = beforeMarker.slice(0, lastNlBefore);
            for (const line of readyPrefix.split("\n")) {
              appendPointLine(line.replace(/\r$/, ""));
            }
            pointsLineBuffer = pointsLineBuffer.slice(lastNlBefore + 1);
          }
          break;
        }

        // Flush any text before `<!--DETAIL-->` as point lines.
        if (beforeMarker.trim().length > 0) {
          for (const line of beforeMarker.split("\n")) {
            appendPointLine(line.replace(/\r$/, ""));
          }
        }

        // Consume optional trailing spaces and single newline right after `<!--DETAIL-->`.
        const remainder = afterMarker.replace(/^[ \t]*\r?\n/, "");
        pointsLineBuffer = "";
        phase = "in_detail";
        deltaOut += emitDetailChunk(remainder, true);
        break;
      }

      if (newlineIdx === -1) {
        break;
      }

      const rawLine = pointsLineBuffer.slice(0, newlineIdx).replace(/\r$/, "");
      pointsLineBuffer = pointsLineBuffer.slice(newlineIdx + 1);

      if (rawLine.trim() === STRUCTURED_DETAIL_MARKER) {
        phase = "in_detail";
        const remainder = pointsLineBuffer;
        pointsLineBuffer = "";
        deltaOut += emitDetailChunk(remainder, true);
        break;
      }

      appendPointLine(rawLine);
    }

    return deltaOut;
  };

  const processDetecting = (incoming: string): string => {
    detectBuffer += incoming;
    const trimmedStart = detectBuffer.trimStart();

    if (trimmedStart.startsWith(STRUCTURED_POINTS_MARKER)) {
      const afterMarker = trimmedStart.slice(STRUCTURED_POINTS_MARKER.length);
      // Hold until we either see a newline or non-whitespace character after `<!--POINTS-->`.
      if (/^[ \t]*\r?$/.test(afterMarker)) {
        return "";
      }
      const remainder = afterMarker.replace(/^[ \t]*\r?\n/, "");
      detectBuffer = "";
      phase = "in_points";
      return remainder.length > 0 ? processInPoints(remainder) : "";
    }

    // Still a strict prefix of `<!--POINTS-->` (or only leading whitespace so far).
    if (STRUCTURED_POINTS_MARKER.startsWith(trimmedStart) && detectBuffer.length < detectMaxChars) {
      return "";
    }

    // Diverged from protocol marker or reached the 64-char detection cap: lossless FallbackRaw.
    phase = "fallback_raw";
    usedFallback = true;
    keyPointsSource = "fallback";
    const flushed = detectBuffer;
    detectBuffer = "";
    return emitDetailChunk(flushed, false);
  };

  const makeSnapshot = (detailDelta: string): StructuredOutputSnapshot => ({
    phase,
    keyPoints: [...keyPoints],
    keyPointsSource,
    detailMarkdown,
    detailDelta,
    usedFallback,
    done: phase === "done",
  });

  return {
    push(chunk: string): StructuredOutputSnapshot {
      if (phase === "done" || chunk.length === 0) {
        return makeSnapshot("");
      }

      let detailDelta = "";
      if (phase === "detecting") {
        detailDelta = processDetecting(chunk);
      } else if (phase === "in_points") {
        detailDelta = processInPoints(chunk);
      } else if (phase === "in_detail") {
        detailDelta = emitDetailChunk(chunk, true);
      } else if (phase === "fallback_raw") {
        detailDelta = emitDetailChunk(chunk, false);
      }

      return makeSnapshot(detailDelta);
    },

    finish(): StructuredOutputSnapshot {
      if (phase === "done") {
        return makeSnapshot("");
      }

      let detailDelta = "";

      if (phase === "detecting") {
        const trimmed = detectBuffer.trim();
        if (trimmed === STRUCTURED_POINTS_MARKER) {
          detectBuffer = "";
        } else if (detectBuffer.length > 0) {
          usedFallback = true;
          keyPointsSource = "fallback";
          detailDelta += emitDetailChunk(detectBuffer, false);
          detectBuffer = "";
        }
      } else if (phase === "in_points") {
        // DoneRepair: stream ended before `<!--DETAIL-->` arrived.
        const remaining = pointsLineBuffer.trim();
        pointsLineBuffer = "";
        if (remaining.length > 0 && remaining !== STRUCTURED_DETAIL_MARKER) {
          const markerIdx = remaining.indexOf(STRUCTURED_DETAIL_MARKER);
          if (markerIdx !== -1) {
            const before = remaining.slice(0, markerIdx).trim();
            const after = remaining.slice(markerIdx + STRUCTURED_DETAIL_MARKER.length).trim();
            if (before.length > 0) {
              appendPointLine(before);
            }
            if (after.length > 0) {
              detailDelta += emitDetailChunk(after, true);
            }
          } else {
            appendPointLine(remaining);
          }
        }
        if (detailMarkdown.trim().length === 0 && rawPointLines.length > 0) {
          const repaired = rawPointLines.join("\n");
          detailDelta += emitDetailChunk(repaired, true);
        }
      } else if (phase === "in_detail") {
        if (detailHoldback.length > 0) {
          const flushed = stripCompleteProtocolMarkers(detailHoldback).text;
          detailHoldback = "";
          if (!detailStarted) {
            const trimmed = flushed.replace(/^(?:\r?\n)+/, "");
            if (trimmed.length > 0) {
              detailStarted = true;
              detailMarkdown += trimmed;
              detailDelta += trimmed;
            }
          } else if (flushed.length > 0) {
            detailMarkdown += flushed;
            detailDelta += flushed;
          }
        }
      }

      if (usedFallback) {
        keyPoints = extractFallbackKeyPoints(
          detailMarkdown,
          Math.min(maxKeyPoints, DEFAULT_FALLBACK_KEY_POINTS),
        );
        keyPointsSource = "fallback";
      } else if (keyPoints.length === 0 && detailMarkdown.trim().length > 0) {
        keyPoints = extractFallbackKeyPoints(
          detailMarkdown,
          Math.min(maxKeyPoints, DEFAULT_FALLBACK_KEY_POINTS),
        );
        keyPointsSource = "fallback";
      } else {
        keyPointsSource = "stream";
      }

      phase = "done";
      return makeSnapshot(detailDelta);
    },

    getSnapshot(): StructuredOutputSnapshot {
      return makeSnapshot("");
    },
  };
}

/**
 * Convenience helper that parses a complete response string through the Plan-A structured parser.
 */
export function parseStructuredOutput(
  fullText: string,
  options?: StructuredOutputParserOptions,
): StructuredOutputSnapshot {
  const parser = createStructuredOutputParser(options);
  if (fullText.length > 0) {
    parser.push(fullText);
  }
  return parser.finish();
}
