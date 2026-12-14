import { AI_META_BOUNDS, type KeyPointsSource } from "../schema/domain.js";

export const STRUCTURED_POINTS_MARKER = "<!--POINTS-->";
export const STRUCTURED_DETAIL_MARKER = "<!--DETAIL-->";
export const STRUCTURED_DETECT_MAX_CHARS = 64;
export const DEFAULT_MAX_KEY_POINTS = 5;
export const DEFAULT_FALLBACK_KEY_POINTS = 4;

/**
 * Concise ADHD-friendly bilingual Plan-A system prompt instruction guiding models to stream
 * crisp bullet takeaways followed by a brief, scannable Markdown answer in a single request.
 */
export const STRUCTURED_OUTPUT_SYSTEM_PROMPT = [
  "Answer in the user's language. Be brief and scannable.",
  "Use these exact marker lines:",
  STRUCTURED_POINTS_MARKER,
  "- 3 bullets (max 4). Each under 24 Chinese characters or 16 English words. Lead with the conclusion. No trailing period.",
  STRUCTURED_DETAIL_MARKER,
  "Markdown, at most 300 Chinese characters (about 180 English words) unless the user explicitly asks for detail, then at most 1200.",
  'At most 3 "###" sections. Paragraphs of at most 3 sentences. Lists of at most 5 items, nested at most one level.',
  "No preamble, no restating the question, no closing summary or pleasantries, do not repeat the bullets verbatim.",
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

function isProtocolMarkerPrefix(candidate: string): boolean {
  if (candidate.length === 0) {
    return false;
  }
  for (const marker of PROTOCOL_MARKERS) {
    if (marker.startsWith(candidate)) {
      return true;
    }
  }
  return false;
}

/**
 * Truncates `text` to at most `maxChars` UTF-16 code units without splitting a surrogate pair.
 */
function sliceUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  if (text.length <= maxChars) {
    return text;
  }
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^\s*](?:(?!\*\*)[\s\S])*?[^\s*]|[^\s*])\*\*/g, "$1")
    .replace(/(?<![\p{L}\p{N}_])__([^\s_](?:[^_]*[^\s_])?)__(?![\p{L}\p{N}_])/gu, "$1")
    .replace(/(?<!\*)\*([^\s*](?:[^*]*[^\s*])?)\*(?!\*)/g, "$1")
    .replace(/(?<![\p{L}\p{N}_])_([^\s_](?:[^_]*[^\s_])?)_(?![\p{L}\p{N}_])/gu, "$1")
    .replace(/~~([^\s~](?:[^~]*[^\s~])?)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function hasMeaningfulContent(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function truncateKeyPoint(text: string, maxChars = 120): string {
  const rawMax = Number.isFinite(maxChars) ? Math.floor(maxChars) : 120;
  const safeMax = Math.min(AI_META_BOUNDS.maxKeyPointChars, Math.max(1, rawMax));
  if (text.length <= safeMax) {
    return text;
  }
  if (safeMax === 1) {
    return "…";
  }
  return `${sliceUtf16Safe(text, safeMax - 1).trimEnd()}…`;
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
  if (clean.length === 0 || !hasMeaningfulContent(clean)) {
    return null;
  }
  return truncateKeyPoint(clean, AI_META_BOUNDS.maxKeyPointChars);
}

const URL_SPAN_RE = /https?:\/\/[^\s<>()]+/gi;

/**
 * Splits prose into sentences while never splitting inside URLs (e.g. `?query=1` or `#!hash`).
 */
function splitProseSentences(prose: string): string[] {
  const results: string[] = [];

  for (const line of prose.split(/\n+/)) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0) {
      continue;
    }

    const urlRanges: Array<{ start: number; end: number }> = [];
    URL_SPAN_RE.lastIndex = 0;
    let urlMatch: RegExpExecArray | null = URL_SPAN_RE.exec(trimmedLine);
    while (urlMatch !== null) {
      let end = urlMatch.index + urlMatch[0].length;
      // Exclude trailing sentence-ending punctuation immediately followed by whitespace or end-of-line.
      while (
        end > urlMatch.index &&
        /[.!?。！？；]/.test(trimmedLine[end - 1] ?? "") &&
        (end === trimmedLine.length || /\s/.test(trimmedLine[end] ?? ""))
      ) {
        end -= 1;
      }
      if (end > urlMatch.index) {
        urlRanges.push({ start: urlMatch.index, end });
      }
      urlMatch = URL_SPAN_RE.exec(trimmedLine);
    }

    const isInsideUrl = (idx: number): boolean =>
      urlRanges.some((range) => idx >= range.start && idx < range.end);

    let start = 0;
    for (let i = 0; i < trimmedLine.length; i += 1) {
      const ch = trimmedLine[i];
      if (ch === undefined || isInsideUrl(i)) {
        continue;
      }
      const next = trimmedLine[i + 1];
      const isCjkTerminator = ch === "。" || ch === "！" || ch === "？" || ch === "；";
      const isAsciiTerminator =
        (ch === "." || ch === "!" || ch === "?") &&
        (next === undefined || /\s/.test(next) || /["'”’)\]]/.test(next));
      if (isCjkTerminator || isAsciiTerminator) {
        let endIdx = i + 1;
        while (endIdx < trimmedLine.length && /["'”’)\]]/.test(trimmedLine[endIdx] ?? "")) {
          endIdx += 1;
        }
        const piece = trimmedLine.slice(start, endIdx).trim();
        if (piece.length > 0) {
          results.push(piece);
        }
        start = endIdx;
        i = endIdx - 1;
      }
    }

    const tail = trimmedLine.slice(start).trim();
    if (tail.length > 0) {
      results.push(tail);
    }
  }

  return results;
}

/**
 * Pure fallback extractor for historical v0.1 Markdown cards or non-compliant model responses.
 * Never mutates the original content; extracts clean bullet/heading/sentence takeaways.
 */
export function extractFallbackKeyPoints(
  content: string,
  maxPoints: number = DEFAULT_FALLBACK_KEY_POINTS,
): string[] {
  const rawLimit = Number.isFinite(maxPoints) ? Math.floor(maxPoints) : DEFAULT_FALLBACK_KEY_POINTS;
  const limit = Math.min(AI_META_BOUNDS.maxKeyPoints, Math.max(0, rawLimit));
  if (limit === 0 || content.trim().length === 0) {
    return [];
  }

  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  const structuredCandidates: string[] = [];
  const paragraphLines: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (fenceChar !== null) {
      const closeMatch = rawLine.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
      if (
        closeMatch &&
        closeMatch[1] !== undefined &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = rawLine.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
    if (openMatch && openMatch[1] !== undefined) {
      const marker = openMatch[1];
      const info = openMatch[2] ?? "";
      const ch = marker[0] as "`" | "~";
      if (!(ch === "`" && info.includes("`"))) {
        fenceChar = ch;
        fenceLen = marker.length;
        continue;
      }
    }

    if (trimmed.length === 0) {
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
      if (cleaned.length >= 2 && hasMeaningfulContent(cleaned)) {
        structuredCandidates.push(cleaned);
      }
      continue;
    }

    const listMatch = trimmed.match(/^(?:[-*+•]\s+(?:\[[ xX\-~]\]\s+)?|\d+[.)]\s+)(.+)$/);
    if (listMatch) {
      const cleaned = stripInlineMarkdown(listMatch[1] ?? "");
      if (cleaned.length >= 2 && hasMeaningfulContent(cleaned)) {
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
    if (cleaned.length < 2 || !hasMeaningfulContent(cleaned)) {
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
    const sentences = splitProseSentences(prose);
    for (const sentence of sentences) {
      if (tryAdd(sentence)) {
        return results;
      }
    }
  }

  return results;
}

interface DetailStreamFilter {
  push(chunk: string): string;
  flush(): string;
}

/**
 * Character-driven deterministic streaming transducer for the `in_detail` phase:
 * - Guarantees 100% byte-identical output under any chunking (including 1-char-at-a-time).
 * - Never strips protocol markers inside fenced code blocks (distinguishing ``` vs ~~~)
 *   or inline backtick code spans (including single-line ```inline``` spans).
 * - Swallows the trailing newline ONLY when a protocol marker occupies its own standalone line.
 * - Flushes trailing partial prefixes (such as a literal `<`) cleanly on `flush()` with zero dropped chars.
 */
function createDetailStreamFilter(): DetailStreamFilter {
  let detailStarted = false;
  let leadingCr = false;

  // Mode 1: Fenced code block state
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let fenceClosePossible = false;
  let fenceCloseLeadingSpaces = 0;
  let fenceCloseRun = 0;
  let fenceCloseSawTrailingWs = false;
  let fenceCloseSawCr = false;

  // Mode 2: Inline backtick code span state
  let inlineCodeTicks = 0;
  let inlineClosingTicks = 0;
  let inlineBlankLineStage = 0;

  // Mode 3: Normal Markdown text state
  let atLineStart = true;
  let pendingWs = "";
  let swallowAfterStandalone = false;
  let postMarkerWs = "";
  let postMarkerSawCr = false;
  let markerBuf = "";

  // Potential opening fence line buffer at line start (``` or ~~~)
  let openFenceChar: "`" | "~" | null = null;
  let openFenceCand = "";
  let openFenceRun = 0;
  let openFenceInRun = false;

  // Inline opening backtick run counter (when not at line start)
  let openTickRun = 0;
  let skipInlineTicksThisLine = false;

  let out = "";

  const emitChar = (c: string): void => {
    if (!detailStarted) {
      if (c === "\r") {
        if (leadingCr) {
          detailStarted = true;
          out += "\r\r";
          leadingCr = false;
        } else {
          leadingCr = true;
        }
        return;
      }
      if (c === "\n") {
        leadingCr = false;
        return;
      }
      detailStarted = true;
      if (leadingCr) {
        out += "\r";
        leadingCr = false;
      }
      out += c;
      return;
    }
    out += c;
  };

  const emitStr = (s: string): void => {
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (ch !== undefined) {
        emitChar(ch);
      }
    }
  };

  const feedChar = (ch: string): void => {
    // Mode 1: Inside fenced code block — emit verbatim, never strip markers.
    if (fenceChar !== null) {
      emitChar(ch);
      if (ch === "\n") {
        if (fenceClosePossible && fenceCloseRun >= fenceLen) {
          fenceChar = null;
          fenceLen = 0;
          atLineStart = true;
        }
        fenceClosePossible = true;
        fenceCloseLeadingSpaces = 0;
        fenceCloseRun = 0;
        fenceCloseSawTrailingWs = false;
        fenceCloseSawCr = false;
        return;
      }
      if (fenceClosePossible) {
        if (fenceCloseSawCr) {
          fenceClosePossible = false;
        } else if (ch === "\r") {
          fenceCloseSawCr = true;
        } else if (ch === fenceChar && !fenceCloseSawTrailingWs) {
          fenceCloseRun += 1;
        } else if (ch === " " || ch === "\t") {
          if (fenceCloseRun > 0) {
            fenceCloseSawTrailingWs = true;
          } else if (ch === " " && fenceCloseLeadingSpaces < 3) {
            fenceCloseLeadingSpaces += 1;
          } else {
            // CommonMark: closing code fences allow at most 0-3 leading spaces (no tabs).
            fenceClosePossible = false;
          }
        } else {
          fenceClosePossible = false;
        }
      }
      return;
    }

    // Mode 2: Inside inline backtick code span — emit verbatim, never strip markers.
    if (inlineCodeTicks > 0) {
      if (ch === "`") {
        inlineClosingTicks += 1;
        inlineBlankLineStage = 0;
        emitChar(ch);
        return;
      }
      if (inlineClosingTicks > 0) {
        if (inlineClosingTicks === inlineCodeTicks) {
          inlineCodeTicks = 0;
          inlineClosingTicks = 0;
          inlineBlankLineStage = 0;
          atLineStart = false;
          // Fall through to Mode 3 to process `ch` outside the closed inline code span.
        } else {
          inlineClosingTicks = 0;
        }
      }
      if (inlineCodeTicks > 0) {
        if (ch === "\n") {
          if (inlineBlankLineStage === 1) {
            // CommonMark: inline code spans cannot cross blank lines.
            inlineCodeTicks = 0;
            inlineClosingTicks = 0;
            inlineBlankLineStage = 0;
            emitChar(ch);
            atLineStart = true;
            return;
          }
          inlineBlankLineStage = 1;
        } else if (inlineBlankLineStage === 1 && (ch === " " || ch === "\t" || ch === "\r")) {
          // Still potentially a blank line.
        } else {
          inlineBlankLineStage = 0;
        }
        emitChar(ch);
        return;
      }
    }

    // Mode 3a: Counting opening backticks for an inline code span (not at line start).
    if (openTickRun > 0) {
      if (ch === "`") {
        openTickRun += 1;
        emitChar(ch);
        return;
      }
      inlineCodeTicks = openTickRun;
      openTickRun = 0;
      inlineClosingTicks = 0;
      inlineBlankLineStage = 0;
      feedChar(ch);
      return;
    }

    // Mode 3b: Buffering potential opening fence line (` or ~ at line start).
    if (openFenceChar !== null) {
      if (openFenceInRun) {
        if (ch === openFenceChar) {
          openFenceRun += 1;
          openFenceCand += ch;
          return;
        }
        openFenceInRun = false;
        if (openFenceRun < 3) {
          const wasBacktick = openFenceChar === "`";
          const run = openFenceRun;
          const cand = openFenceCand;
          openFenceChar = null;
          openFenceCand = "";
          openFenceRun = 0;
          if (pendingWs.length > 0) {
            emitStr(pendingWs);
            pendingWs = "";
          }
          emitStr(cand);
          atLineStart = false;
          if (wasBacktick) {
            inlineCodeTicks = run;
            inlineClosingTicks = 0;
            inlineBlankLineStage = 0;
          }
          feedChar(ch);
          return;
        }
      }

      // CommonMark: backtick fence info strings cannot contain backticks -> single-line inline code span!
      if (openFenceChar === "`" && ch === "`") {
        const run = openFenceRun;
        const infoPart = openFenceCand.slice(run);
        openFenceChar = null;
        openFenceCand = "";
        openFenceRun = 0;
        if (pendingWs.length > 0) {
          emitStr(pendingWs);
          pendingWs = "";
        }
        emitStr("`".repeat(run));
        atLineStart = false;
        inlineCodeTicks = run;
        inlineClosingTicks = 0;
        inlineBlankLineStage = 0;
        for (let i = 0; i < infoPart.length; i += 1) {
          const infoCh = infoPart[i];
          if (infoCh !== undefined) {
            feedChar(infoCh);
          }
        }
        feedChar(ch);
        return;
      }

      if (ch === "\n") {
        const openedChar = openFenceChar;
        const openedLen = openFenceRun;
        const lineText = `${pendingWs}${openFenceCand}\n`;
        pendingWs = "";
        openFenceChar = null;
        openFenceCand = "";
        openFenceRun = 0;
        emitStr(lineText);
        fenceChar = openedChar;
        fenceLen = openedLen;
        fenceClosePossible = true;
        fenceCloseLeadingSpaces = 0;
        fenceCloseRun = 0;
        fenceCloseSawTrailingWs = false;
        fenceCloseSawCr = false;
        atLineStart = true;
        return;
      }

      openFenceCand += ch;
      return;
    }

    // Mode 3c: Accumulating a potential protocol marker prefix.
    if (markerBuf.length > 0) {
      const next = markerBuf + ch;
      if (next === STRUCTURED_POINTS_MARKER || next === STRUCTURED_DETAIL_MARKER) {
        markerBuf = "";
        if (atLineStart) {
          swallowAfterStandalone = true;
        }
        return;
      }
      if (isProtocolMarkerPrefix(next)) {
        markerBuf = next;
        return;
      }
      // Diverged from protocol marker — flush buffered prefix and re-process `ch`.
      const failed = markerBuf;
      markerBuf = "";
      if (swallowAfterStandalone) {
        emitStr(pendingWs + postMarkerWs);
        pendingWs = "";
        postMarkerWs = "";
        postMarkerSawCr = false;
        swallowAfterStandalone = false;
      } else if (pendingWs.length > 0) {
        emitStr(pendingWs);
        pendingWs = "";
      }
      atLineStart = false;
      emitStr(failed);
      feedChar(ch);
      return;
    }

    // Mode 3d: Waiting for line end after a standalone protocol marker.
    if (swallowAfterStandalone) {
      if (postMarkerSawCr) {
        if (ch === "\n") {
          pendingWs = "";
          postMarkerWs = "";
          postMarkerSawCr = false;
          swallowAfterStandalone = false;
          atLineStart = true;
          return;
        }
        emitStr(pendingWs + postMarkerWs);
        pendingWs = "";
        postMarkerWs = "";
        postMarkerSawCr = false;
        swallowAfterStandalone = false;
        atLineStart = false;
        feedChar(ch);
        return;
      }
      if (ch === "\n") {
        pendingWs = "";
        postMarkerWs = "";
        swallowAfterStandalone = false;
        atLineStart = true;
        return;
      }
      if (ch === "\r") {
        postMarkerWs += ch;
        postMarkerSawCr = true;
        return;
      }
      if (ch === " " || ch === "\t") {
        postMarkerWs += ch;
        return;
      }
      if (ch === "<") {
        markerBuf = "<";
        return;
      }
      // Non-whitespace followed the marker on the same line -> NOT standalone!
      emitStr(pendingWs + postMarkerWs);
      pendingWs = "";
      postMarkerWs = "";
      swallowAfterStandalone = false;
      atLineStart = false;
      feedChar(ch);
      return;
    }

    // Mode 3e: Regular normal Markdown character.
    if (ch === "\n") {
      if (pendingWs.length > 0) {
        emitStr(pendingWs);
        pendingWs = "";
      }
      emitChar("\n");
      atLineStart = true;
      skipInlineTicksThisLine = false;
      return;
    }

    if (atLineStart) {
      if (ch === " " || ch === "\t") {
        pendingWs += ch;
        return;
      }
      if (ch === "<") {
        markerBuf = "<";
        return;
      }
      if (ch === "`" || ch === "~") {
        // CommonMark: fenced code blocks may only be indented by 0-3 leading spaces (never tabs or 4+ spaces).
        if (pendingWs.length <= 3 && !pendingWs.includes("\t")) {
          openFenceChar = ch;
          openFenceCand = ch;
          openFenceRun = 1;
          openFenceInRun = true;
          return;
        }
        emitStr(pendingWs);
        pendingWs = "";
        atLineStart = false;
        skipInlineTicksThisLine = true;
        emitChar(ch);
        return;
      }
      if (pendingWs.length > 0) {
        emitStr(pendingWs);
        pendingWs = "";
      }
      atLineStart = false;
      emitChar(ch);
      return;
    }

    if (ch === "<") {
      markerBuf = "<";
      return;
    }
    if (ch === "`" && !skipInlineTicksThisLine) {
      openTickRun = 1;
      emitChar(ch);
      return;
    }
    emitChar(ch);
  };

  return {
    push(chunk: string): string {
      if (chunk.length === 0) {
        return "";
      }
      out = "";
      for (let i = 0; i < chunk.length; i += 1) {
        const ch = chunk[i];
        if (ch !== undefined) {
          feedChar(ch);
        }
      }
      return out;
    },

    flush(): string {
      out = "";
      if (openFenceChar !== null) {
        emitStr(pendingWs + openFenceCand);
        pendingWs = "";
        openFenceChar = null;
        openFenceCand = "";
        openFenceRun = 0;
        openFenceInRun = false;
      } else if (markerBuf.length > 0) {
        const prefix = swallowAfterStandalone ? pendingWs + postMarkerWs : pendingWs;
        emitStr(prefix + markerBuf);
        pendingWs = "";
        postMarkerWs = "";
        postMarkerSawCr = false;
        swallowAfterStandalone = false;
        markerBuf = "";
      } else if (swallowAfterStandalone) {
        // Standalone protocol marker at EOF: drop trailing whitespace on that marker line cleanly.
        pendingWs = "";
        postMarkerWs = "";
        postMarkerSawCr = false;
        swallowAfterStandalone = false;
      } else if (pendingWs.length > 0) {
        emitStr(pendingWs);
        pendingWs = "";
      }

      if (leadingCr) {
        detailStarted = true;
        out += "\r";
        leadingCr = false;
      }

      openTickRun = 0;
      inlineClosingTicks = 0;
      return out;
    },
  };
}

/**
 * Creates a stateful incremental Plan-A streaming parser for `<!--POINTS-->` / `<!--DETAIL-->`.
 *
 * Guarantees:
 * - Tail holdback prevents half-received marker prefixes (even under 1-char chunking) from leaking.
 * - Non-compliant responses transition to `fallback_raw` within `detectMaxChars` (default 64)
 *   with ZERO dropped characters and identical behavior under any chunking.
 * - Final `detailMarkdown` is strictly free of non-code `<!--POINTS-->` and `<!--DETAIL-->` tags,
 *   while preserving protocol marker examples inside fenced code blocks and inline code spans.
 * - Enforces `AI_META_BOUNDS` (<= 20 points, <= 500 UTF-16 chars each) on all produced keyPoints.
 */
export function createStructuredOutputParser(
  options: StructuredOutputParserOptions = {},
): StructuredOutputParser {
  const rawMaxKeyPoints =
    options.maxKeyPoints !== undefined && Number.isFinite(options.maxKeyPoints)
      ? Math.floor(options.maxKeyPoints)
      : DEFAULT_MAX_KEY_POINTS;
  const maxKeyPoints = Math.min(AI_META_BOUNDS.maxKeyPoints, Math.max(1, rawMaxKeyPoints));

  const rawDetectMaxChars =
    options.detectMaxChars !== undefined && Number.isFinite(options.detectMaxChars)
      ? Math.floor(options.detectMaxChars)
      : STRUCTURED_DETECT_MAX_CHARS;
  const detectMaxChars = Math.max(STRUCTURED_POINTS_MARKER.length, rawDetectMaxChars);

  let phase: StructuredParserPhase = "detecting";
  let usedFallback = false;
  let detectBuffer = "";
  let pointsLineBuffer = "";
  let detailMarkdown = "";
  let keyPoints: string[] = [];
  let keyPointsSource: KeyPointsSource = "stream";
  const rawPointLines: string[] = [];
  const detailFilter = createDetailStreamFilter();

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
    const delta = detailFilter.push(raw);
    if (delta.length > 0) {
      detailMarkdown += delta;
    }
    return delta;
  };

  const flushDetailFilter = (): string => {
    const flushed = detailFilter.flush();
    if (flushed.length > 0) {
      detailMarkdown += flushed;
    }
    return flushed;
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
    const leadingWsLen = detectBuffer.length - trimmedStart.length;

    // Chunk-invariant rule: `<!--POINTS-->` must complete within the first `detectMaxChars` characters.
    if (
      trimmedStart.startsWith(STRUCTURED_POINTS_MARKER) &&
      leadingWsLen + STRUCTURED_POINTS_MARKER.length <= detectMaxChars
    ) {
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

    // Still a strict prefix of `<!--POINTS-->` (or only leading whitespace) within the detection cap.
    if (
      STRUCTURED_POINTS_MARKER.startsWith(trimmedStart) &&
      detectBuffer.length < detectMaxChars &&
      leadingWsLen + STRUCTURED_POINTS_MARKER.length <= detectMaxChars
    ) {
      return "";
    }

    // Diverged from protocol marker or crossed the detection cap: lossless FallbackRaw.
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
        const trimmedStart = detectBuffer.trimStart();
        const leadingWsLen = detectBuffer.length - trimmedStart.length;
        const trimmed = trimmedStart.trimEnd();
        if (
          trimmed === STRUCTURED_POINTS_MARKER &&
          leadingWsLen + STRUCTURED_POINTS_MARKER.length <= detectMaxChars
        ) {
          detectBuffer = "";
        } else if (detectBuffer.length > 0) {
          usedFallback = true;
          keyPointsSource = "fallback";
          detailDelta += emitDetailChunk(detectBuffer, false);
          detectBuffer = "";
        }
      } else if (phase === "in_points") {
        // DoneRepair: stream ended before `<!--DETAIL-->` completed.
        const remaining = pointsLineBuffer.trim();
        pointsLineBuffer = "";
        if (remaining.length > 0 && !isProtocolMarkerPrefix(remaining)) {
          const markerIdx = remaining.indexOf(STRUCTURED_DETAIL_MARKER);
          if (markerIdx !== -1) {
            const before = remaining.slice(0, markerIdx).trim();
            const after = remaining.slice(markerIdx + STRUCTURED_DETAIL_MARKER.length).trim();
            if (before.length > 0 && !isProtocolMarkerPrefix(before)) {
              appendPointLine(before);
            }
            if (after.length > 0) {
              detailDelta += emitDetailChunk(after, true);
              detailDelta += flushDetailFilter();
            }
          } else {
            appendPointLine(remaining);
          }
        }
        if (detailMarkdown.trim().length === 0 && rawPointLines.length > 0) {
          const repaired = rawPointLines.join("\n");
          detailDelta += emitDetailChunk(repaired, true);
          detailDelta += flushDetailFilter();
        }
      } else if (phase === "in_detail") {
        detailDelta += flushDetailFilter();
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
