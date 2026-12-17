/**
 * Zero-dependency, zero-XSS, offset-preserving Markdown parser & selection resolver (v0.2-M2).
 *
 * Guarantees:
 * - Pure TypeScript AST with ZERO raw HTML execution or innerHTML injection.
 * - Strict link URL whitelist: ONLY `^(https?:|mailto:)` after trimming & control-char rejection.
 * - Every text leaf carries exact `[srcStart, srcEnd]` UTF-16 character offsets into the original
 *   Markdown `source` string, enabling 100% compatibility with `AnchorLinkTarget` highlighting,
 *   click-to-jump, and cross-format DOM selection mapping (`resolveMarkdownSelectionRange`).
 * - Linear-time bounded recursion so deeply nested / malformed Markdown never triggers ReDoS or
 *   stack overflow.
 */

export interface SourceSpan {
  readonly srcStart: number;
  readonly srcEnd: number;
}

export type SafeMarkdownInline =
  | (SourceSpan & { readonly type: "text"; readonly text: string })
  | (SourceSpan & {
      readonly type: "code";
      readonly code: string;
      readonly codeStart: number;
      readonly codeEnd: number;
    })
  | (SourceSpan & { readonly type: "strong"; readonly children: readonly SafeMarkdownInline[] })
  | (SourceSpan & { readonly type: "em"; readonly children: readonly SafeMarkdownInline[] })
  | (SourceSpan & { readonly type: "del"; readonly children: readonly SafeMarkdownInline[] })
  | (SourceSpan & {
      readonly type: "link";
      readonly href: string;
      readonly children: readonly SafeMarkdownInline[];
    })
  | (SourceSpan & { readonly type: "break" });

export interface SafeMarkdownListItem extends SourceSpan {
  readonly checked?: boolean;
  readonly children: readonly SafeMarkdownInline[];
  readonly nestedLists: readonly SafeMarkdownListBlock[];
}

export interface SafeMarkdownListBlock extends SourceSpan {
  readonly type: "list";
  readonly ordered: boolean;
  readonly start?: number;
  readonly items: readonly SafeMarkdownListItem[];
}

export interface SafeMarkdownTableCell extends SourceSpan {
  readonly children: readonly SafeMarkdownInline[];
}

export type SafeMarkdownTableAlign = "left" | "center" | "right";

export interface SafeMarkdownCodeLine extends SourceSpan {
  readonly text: string;
}

export type SafeMarkdownBlock =
  | (SourceSpan & {
      readonly type: "heading";
      readonly level: 1 | 2 | 3 | 4;
      readonly children: readonly SafeMarkdownInline[];
    })
  | (SourceSpan & {
      readonly type: "paragraph";
      readonly children: readonly SafeMarkdownInline[];
    })
  | (SourceSpan & {
      readonly type: "code_block";
      readonly language: string;
      readonly code: string;
      readonly codeStart: number;
      readonly codeEnd: number;
      readonly codeLines: readonly SafeMarkdownCodeLine[];
    })
  | SafeMarkdownListBlock
  | (SourceSpan & {
      readonly type: "blockquote";
      readonly children: readonly SafeMarkdownBlock[];
    })
  | (SourceSpan & {
      readonly type: "table";
      readonly alignments: readonly SafeMarkdownTableAlign[];
      readonly headers: readonly SafeMarkdownTableCell[];
      readonly rows: readonly (readonly SafeMarkdownTableCell[])[];
    })
  | (SourceSpan & { readonly type: "hr" });

export interface SafeMarkdownDocument {
  readonly source: string;
  readonly blocks: readonly SafeMarkdownBlock[];
}

interface SourceLine {
  readonly raw: string;
  readonly start: number;
  readonly end: number;
}

const MAX_BLOCK_DEPTH = 6;
const MAX_INLINE_DEPTH = 6;
const MAX_LIST_DEPTH = 4;
export const MAX_TABLE_COLUMNS = 50;

const ESCAPABLE_INLINE_CHARS = new Set(["*", "_", "[", "]", "`", "\\", "~"]);

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional security check rejecting ASCII control characters in URLs
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ALLOWED_URL_SCHEME_RE = /^(https?:|mailto:)/i;
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

/**
 * Strictly validates a Markdown link destination.
 * Whitelists ONLY `http:`, `https:`, and `mailto:` after trimming and rejecting control characters.
 * Returns `null` for `javascript:`, `data:`, `vbscript:`, relative paths, or malformed URLs.
 */
export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  let candidate = rawUrl.trim();
  if (candidate.length === 0 || CONTROL_CHAR_RE.test(candidate)) {
    return null;
  }
  if (candidate.startsWith("<") && candidate.endsWith(">")) {
    candidate = candidate.slice(1, -1).trim();
    if (candidate.length === 0 || CONTROL_CHAR_RE.test(candidate)) {
      return null;
    }
  }
  if (!ALLOWED_URL_SCHEME_RE.test(candidate)) {
    return null;
  }
  if (/^mailto:/i.test(candidate)) {
    const rest = candidate.slice(7).trim();
    if (rest.length === 0 || /\s/.test(rest)) {
      return null;
    }
    return candidate;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function splitSourceLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let lineStart = 0;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\n") {
      const end = i > lineStart && source[i - 1] === "\r" ? i - 1 : i;
      lines.push({ raw: source.slice(lineStart, end), start: lineStart, end });
      lineStart = i + 1;
    }
  }
  if (lineStart <= source.length) {
    const end =
      source.length > lineStart && source[source.length - 1] === "\r"
        ? source.length - 1
        : source.length;
    lines.push({ raw: source.slice(lineStart, end), start: lineStart, end });
  }
  return lines;
}

function isHorizontalRuleLine(raw: string): boolean {
  const m = raw.match(/^[ ]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/);
  return m !== null;
}

function matchHeadingLine(
  line: SourceLine,
): { level: 1 | 2 | 3 | 4; content: string; contentStart: number; contentEnd: number } | null {
  const m = line.raw.match(/^([ ]{0,3})(#{1,6})[ \t]+(.*)$/);
  if (!m || m[1] === undefined || m[2] === undefined || m[3] === undefined) {
    return null;
  }
  const rawLevel = m[2].length;
  const level = Math.min(rawLevel, 4) as 1 | 2 | 3 | 4;
  const prefixLen = m[0].length - m[3].length;
  // Strip optional CommonMark closing `#` sequence preceded by space/tab in strict O(N) time.
  const rest = m[3];
  let end = rest.length;
  while (end > 0 && (rest[end - 1] === " " || rest[end - 1] === "\t")) {
    end -= 1;
  }
  const afterTrailingWs = end;
  while (end > 0 && rest[end - 1] === "#") {
    end -= 1;
  }
  if (end < afterTrailingWs) {
    if (end > 0 && (rest[end - 1] === " " || rest[end - 1] === "\t")) {
      while (end > 0 && (rest[end - 1] === " " || rest[end - 1] === "\t")) {
        end -= 1;
      }
    } else {
      end = afterTrailingWs;
    }
  }
  const bodyRaw = rest.slice(0, end);
  const contentStart = line.start + prefixLen;
  const contentEnd = contentStart + bodyRaw.length;
  return { level, content: bodyRaw, contentStart, contentEnd };
}

function matchFenceOpen(
  raw: string,
): { fenceChar: "`" | "~"; fenceLen: number; language: string } | null {
  const m = raw.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m || m[1] === undefined) {
    return null;
  }
  const marker = m[1];
  const info = (m[2] ?? "").trim();
  const fenceChar = marker[0] as "`" | "~";
  if (fenceChar === "`" && info.includes("`")) {
    return null;
  }
  const language = info.split(/\s+/)[0] ?? "";
  return { fenceChar, fenceLen: marker.length, language };
}

function isFenceClose(raw: string, fenceChar: "`" | "~", fenceLen: number): boolean {
  const m = raw.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
  return m !== null && m[1] !== undefined && m[1][0] === fenceChar && m[1].length >= fenceLen;
}

interface TableRowSlice {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

function splitTableRowWithOffsets(line: SourceLine): TableRowSlice[] | null {
  const raw = line.raw;
  const leadingWs = raw.length - raw.trimStart().length;
  const trailingTrimmed = raw.trimEnd();
  if (trailingTrimmed.length <= leadingWs) {
    return null;
  }
  const trimmed = trailingTrimmed.slice(leadingWs);
  if (!trimmed.includes("|")) {
    return null;
  }

  const slices: Array<{ startIdx: number; endIdx: number }> = [];
  let segStart = leadingWs;
  let escaped = false;
  let hasUnescapedPipe = false;
  let startedWithPipe = false;
  let endedWithUnescapedPipe = false;

  for (let i = leadingWs; i < trailingTrimmed.length; i += 1) {
    const ch = trailingTrimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "|") {
      hasUnescapedPipe = true;
      if (i === leadingWs) {
        startedWithPipe = true;
      }
      if (i === trailingTrimmed.length - 1) {
        endedWithUnescapedPipe = true;
      }
      slices.push({ startIdx: segStart, endIdx: i });
      if (slices.length > MAX_TABLE_COLUMNS + 2) {
        return null;
      }
      segStart = i + 1;
    }
  }

  if (!hasUnescapedPipe) {
    return null;
  }
  slices.push({ startIdx: segStart, endIdx: trailingTrimmed.length });

  if (startedWithPipe && slices.length > 0) {
    slices.shift();
  }
  if (endedWithUnescapedPipe && slices.length > 0) {
    slices.pop();
  }
  if (slices.length === 0 || slices.length > MAX_TABLE_COLUMNS) {
    return null;
  }

  return slices.map((seg) => {
    let s = seg.startIdx;
    let e = seg.endIdx;
    while (s < e && (raw[s] === " " || raw[s] === "\t")) {
      s += 1;
    }
    while (e > s && (raw[e - 1] === " " || raw[e - 1] === "\t")) {
      e -= 1;
    }
    return {
      text: raw.slice(s, e),
      start: line.start + s,
      end: line.start + e,
    };
  });
}

const TABLE_DELIM_RE = /^:?-{1,}:?$/;

function parseTableAlignments(
  line: SourceLine,
  expectedCols: number,
): SafeMarkdownTableAlign[] | null {
  const cells = splitTableRowWithOffsets(line);
  if (!cells || cells.length !== expectedCols) {
    return null;
  }
  const alignments: SafeMarkdownTableAlign[] = [];
  for (const cell of cells) {
    if (!TABLE_DELIM_RE.test(cell.text)) {
      return null;
    }
    const left = cell.text.startsWith(":");
    const right = cell.text.endsWith(":");
    if (left && right) {
      alignments.push("center");
    } else if (right) {
      alignments.push("right");
    } else {
      alignments.push("left");
    }
  }
  return alignments;
}

interface ListMarkerMatch {
  readonly indent: number;
  readonly ordered: boolean;
  readonly startNumber?: number;
  readonly checked?: boolean;
  readonly content: string;
  readonly contentStart: number;
  readonly contentEnd: number;
}

function measureIndent(raw: string): number {
  let spaces = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === " ") {
      spaces += 1;
    } else if (ch === "\t") {
      spaces += 2;
    } else {
      break;
    }
  }
  return spaces;
}

function matchListLine(line: SourceLine): ListMarkerMatch | null {
  const indent = measureIndent(line.raw);
  const leadingWsLen = line.raw.length - line.raw.trimStart().length;
  const rest = line.raw.slice(leadingWsLen);

  // Task list item: `- [ ] text` or `- [x] text`
  const taskMatch = rest.match(/^([-*+])[ \t]+\[([ xX])\][ \t]+(.*)$/);
  if (taskMatch && taskMatch[2] !== undefined && taskMatch[3] !== undefined) {
    const content = taskMatch[3];
    const prefixLen = leadingWsLen + (rest.length - content.length);
    return {
      indent,
      ordered: false,
      checked: taskMatch[2].toLowerCase() === "x",
      content,
      contentStart: line.start + prefixLen,
      contentEnd: line.end,
    };
  }

  // Unordered list item: `- text`, `* text`, `+ text`
  const ulMatch = rest.match(/^([-*+])[ \t]+(.*)$/);
  if (ulMatch && ulMatch[2] !== undefined) {
    const content = ulMatch[2];
    const prefixLen = leadingWsLen + (rest.length - content.length);
    return {
      indent,
      ordered: false,
      content,
      contentStart: line.start + prefixLen,
      contentEnd: line.end,
    };
  }

  // Ordered list item: `1. text` or `1) text`
  const olMatch = rest.match(/^(\d{1,9})[.)][ \t]+(.*)$/);
  if (olMatch && olMatch[1] !== undefined && olMatch[2] !== undefined) {
    const content = olMatch[2];
    const prefixLen = leadingWsLen + (rest.length - content.length);
    return {
      indent,
      ordered: true,
      startNumber: Number.parseInt(olMatch[1], 10),
      content,
      contentStart: line.start + prefixLen,
      contentEnd: line.end,
    };
  }

  return null;
}

function isBlockquoteLine(raw: string): boolean {
  return /^[ ]{0,3}>/.test(raw);
}

function stripBlockquotePrefix(line: SourceLine): SourceLine {
  const m = line.raw.match(/^[ ]{0,3}>[ ]?/);
  const stripLen = m ? m[0].length : 0;
  return {
    raw: line.raw.slice(stripLen),
    start: line.start + stripLen,
    end: line.end,
  };
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}

interface CodeSpanIndex {
  /** Maps an opening backtick run start index to `{ tickLen, closeIdx }` (closing run start). */
  findClosingBacktick(openIdx: number, tickLen: number): number;
}

function buildCodeSpanIndex(text: string): CodeSpanIndex | null {
  if (!text.includes("`")) {
    return null;
  }
  const runsByLen = new Map<number, number[]>();
  const cursorByLen = new Map<number, number>();
  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === "`") {
      let runLen = 1;
      while (text[i + runLen] === "`") {
        runLen += 1;
      }
      let list = runsByLen.get(runLen);
      if (!list) {
        list = [];
        runsByLen.set(runLen, list);
        cursorByLen.set(runLen, 0);
      }
      list.push(i);
      i += runLen;
      continue;
    }
    i += 1;
  }

  return {
    findClosingBacktick(openIdx: number, tickLen: number): number {
      const list = runsByLen.get(tickLen);
      if (!list || list.length === 0) {
        return -1;
      }
      let cursor = cursorByLen.get(tickLen) ?? 0;
      // Binary search if a caller queried out of order (e.g. lookahead inside findMatchingDelim),
      // otherwise advance linearly in amortized O(1).
      if (cursor > 0 && (list[cursor - 1] ?? -1) > openIdx) {
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if ((list[mid] ?? -1) <= openIdx) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        return lo < list.length ? (list[lo] ?? -1) : -1;
      }
      while (cursor < list.length && (list[cursor] ?? -1) <= openIdx) {
        cursor += 1;
      }
      cursorByLen.set(tickLen, cursor);
      return cursor < list.length ? (list[cursor] ?? -1) : -1;
    },
  };
}

interface LinkMatchTable {
  readonly closeBracketByOpen: ReadonlyMap<number, number>;
  readonly closeParenByOpen: ReadonlyMap<number, number>;
}

function buildLinkMatchTable(text: string, codeIndex: CodeSpanIndex | null): LinkMatchTable | null {
  if (!text.includes("[") || !text.includes("](")) {
    return null;
  }
  const closeBracketByOpen = new Map<number, number>();
  const closeParenByOpen = new Map<number, number>();
  const bracketStack: number[] = [];
  const parenStack: number[] = [];

  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`" && codeIndex !== null) {
      let tickLen = 1;
      while (text[i + tickLen] === "`") {
        tickLen += 1;
      }
      const closeTick = codeIndex.findClosingBacktick(i, tickLen);
      if (closeTick !== -1 && closeTick > i + tickLen) {
        i = closeTick + tickLen;
        continue;
      }
      i += tickLen;
      continue;
    }
    if (ch === "[") {
      bracketStack.push(i);
    } else if (ch === "]") {
      const openIdx = bracketStack.pop();
      if (openIdx !== undefined) {
        closeBracketByOpen.set(openIdx, i);
      }
    } else if (ch === "(") {
      parenStack.push(i);
    } else if (ch === ")") {
      const openIdx = parenStack.pop();
      if (openIdx !== undefined) {
        closeParenByOpen.set(openIdx, i);
      }
    }
    i += 1;
  }

  return { closeBracketByOpen, closeParenByOpen };
}

function findMatchingDelim(
  text: string,
  startIdx: number,
  delim: string,
  requireWordBoundary: boolean,
  codeIndex: CodeSpanIndex | null,
  noClosingDelim: Set<string>,
): number {
  if (noClosingDelim.has(delim)) {
    return -1;
  }
  const len = delim.length;
  for (let i = startIdx; i <= text.length - len; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "`" && codeIndex !== null) {
      let tickLen = 1;
      while (text[i + tickLen] === "`") {
        tickLen += 1;
      }
      const closeTick = codeIndex.findClosingBacktick(i, tickLen);
      if (closeTick !== -1 && closeTick > i + tickLen) {
        i = closeTick + tickLen - 1;
        continue;
      }
      i += tickLen - 1;
      continue;
    }
    if (text.startsWith(delim, i)) {
      // Closing delimiter must not be preceded by whitespace.
      const prev = text[i - 1];
      if (prev === undefined || /\s/.test(prev)) {
        continue;
      }
      // For single `*` / `_`, skip doubled delimiters (`**` / `__`) when searching for single.
      if (len === 1 && text[i + 1] === delim) {
        i += 1;
        continue;
      }
      if (requireWordBoundary && isWordChar(text[i + len])) {
        continue;
      }
      return i;
    }
  }
  noClosingDelim.add(delim);
  return -1;
}

function parseLinkAt(
  text: string,
  baseOffset: number,
  startIdx: number,
  depth: number,
  linkTable: LinkMatchTable | null,
): { node: SafeMarkdownInline; nextIdx: number } | null {
  if (linkTable === null) {
    return null;
  }
  const closeBracket = linkTable.closeBracketByOpen.get(startIdx);
  if (closeBracket === undefined || text[closeBracket + 1] !== "(") {
    return null;
  }

  const closeParen = linkTable.closeParenByOpen.get(closeBracket + 1);
  if (closeParen === undefined) {
    return null;
  }

  const labelStart = startIdx + 1;
  const labelText = text.slice(labelStart, closeBracket);
  const rawDest = text.slice(closeBracket + 2, closeParen).trim();
  // Strip optional Markdown title: `https://example.com "title"` -> `https://example.com`
  const destToken = rawDest.match(/^<[^>]+>|^\S+/)?.[0] ?? rawDest;
  const safeHref = sanitizeMarkdownUrl(destToken);

  if (safeHref === null) {
    // Rejected scheme (e.g. javascript:, data:, vbscript:): render label harmlessly as plain text!
    return {
      node: {
        type: "text",
        text: labelText,
        srcStart: baseOffset + labelStart,
        srcEnd: baseOffset + closeBracket,
      },
      nextIdx: closeParen + 1,
    };
  }

  const children =
    depth < MAX_INLINE_DEPTH
      ? parseInlineSpan(labelText, baseOffset + labelStart, depth + 1, true)
      : [
          {
            type: "text" as const,
            text: labelText,
            srcStart: baseOffset + labelStart,
            srcEnd: baseOffset + closeBracket,
          },
        ];

  return {
    node: {
      type: "link",
      href: safeHref,
      children,
      srcStart: baseOffset + startIdx,
      srcEnd: baseOffset + closeParen + 1,
    },
    nextIdx: closeParen + 1,
  };
}

/**
 * Linear-time inline Markdown parser preserving exact UTF-16 source offsets `[srcStart, srcEnd]`.
 */
export function parseInlineSpan(
  text: string,
  baseOffset: number,
  depth = 0,
  insideLink = false,
): SafeMarkdownInline[] {
  if (text.length === 0) {
    return [];
  }
  if (depth >= MAX_INLINE_DEPTH) {
    return [
      {
        type: "text",
        text,
        srcStart: baseOffset,
        srcEnd: baseOffset + text.length,
      },
    ];
  }

  const nodes: SafeMarkdownInline[] = [];
  let plainStart = 0;

  const flushPlain = (endIdx: number): void => {
    if (endIdx > plainStart) {
      nodes.push({
        type: "text",
        text: text.slice(plainStart, endIdx),
        srcStart: baseOffset + plainStart,
        srcEnd: baseOffset + endIdx,
      });
    }
  };

  const codeIndex = buildCodeSpanIndex(text);
  const linkTable = !insideLink ? buildLinkMatchTable(text, codeIndex) : null;
  const noClosingDelim = new Set<string>();

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // 0. Standard backslash escapes (\*, \_, \[, \], \`, \\, \~)
    if (ch === "\\" && i + 1 < text.length) {
      const escapedChar = text[i + 1];
      if (escapedChar !== undefined && ESCAPABLE_INLINE_CHARS.has(escapedChar)) {
        flushPlain(i);
        nodes.push({
          type: "text",
          text: escapedChar,
          srcStart: baseOffset + i + 1,
          srcEnd: baseOffset + i + 2,
        });
        i += 2;
        plainStart = i;
        continue;
      }
    }

    // 1. Inline code span: `...` or ``...``
    if (ch === "`") {
      let tickLen = 1;
      while (text[i + tickLen] === "`") {
        tickLen += 1;
      }
      const closeIdx = codeIndex !== null ? codeIndex.findClosingBacktick(i, tickLen) : -1;
      if (closeIdx !== -1 && closeIdx > i + tickLen) {
        flushPlain(i);
        const codeStart = i + tickLen;
        const codeEnd = closeIdx;
        nodes.push({
          type: "code",
          code: text.slice(codeStart, codeEnd),
          codeStart: baseOffset + codeStart,
          codeEnd: baseOffset + codeEnd,
          srcStart: baseOffset + i,
          srcEnd: baseOffset + closeIdx + tickLen,
        });
        i = closeIdx + tickLen;
        plainStart = i;
        continue;
      }
      i += tickLen;
      continue;
    }

    // 2. Link: [label](url) — never nested inside an outer link
    if (ch === "[" && !insideLink) {
      const parsedLink = parseLinkAt(text, baseOffset, i, depth, linkTable);
      if (parsedLink) {
        flushPlain(i);
        nodes.push(parsedLink.node);
        i = parsedLink.nextIdx;
        plainStart = i;
        continue;
      }
      i += 1;
      continue;
    }

    // 3. Bold: **...** or __...__
    if (
      (ch === "*" && text[i + 1] === "*") ||
      (ch === "_" && text[i + 1] === "_" && !isWordChar(text[i - 1]))
    ) {
      const delim = ch === "*" ? "**" : "__";
      const nextCh = text[i + 2];
      if (nextCh !== undefined && !/\s/.test(nextCh)) {
        const closeIdx = findMatchingDelim(
          text,
          i + 2,
          delim,
          ch === "_",
          codeIndex,
          noClosingDelim,
        );
        if (closeIdx !== -1 && closeIdx > i + 2) {
          flushPlain(i);
          const inner = text.slice(i + 2, closeIdx);
          nodes.push({
            type: "strong",
            children: parseInlineSpan(inner, baseOffset + i + 2, depth + 1, insideLink),
            srcStart: baseOffset + i,
            srcEnd: baseOffset + closeIdx + 2,
          });
          i = closeIdx + 2;
          plainStart = i;
          continue;
        }
      }
      i += 2;
      continue;
    }

    // 4. Strikethrough: ~~...~~
    if (ch === "~" && text[i + 1] === "~") {
      const nextCh = text[i + 2];
      if (nextCh !== undefined && !/\s/.test(nextCh)) {
        const closeIdx = findMatchingDelim(text, i + 2, "~~", false, codeIndex, noClosingDelim);
        if (closeIdx !== -1 && closeIdx > i + 2) {
          flushPlain(i);
          const inner = text.slice(i + 2, closeIdx);
          nodes.push({
            type: "del",
            children: parseInlineSpan(inner, baseOffset + i + 2, depth + 1, insideLink),
            srcStart: baseOffset + i,
            srcEnd: baseOffset + closeIdx + 2,
          });
          i = closeIdx + 2;
          plainStart = i;
          continue;
        }
      }
      i += 2;
      continue;
    }

    // 5. Italic: *...* or _..._
    if (ch === "*" || (ch === "_" && !isWordChar(text[i - 1]))) {
      const nextCh = text[i + 1];
      if (nextCh !== undefined && nextCh !== ch && !/\s/.test(nextCh)) {
        const closeIdx = findMatchingDelim(text, i + 1, ch, ch === "_", codeIndex, noClosingDelim);
        if (closeIdx !== -1 && closeIdx > i + 1) {
          flushPlain(i);
          const inner = text.slice(i + 1, closeIdx);
          nodes.push({
            type: "em",
            children: parseInlineSpan(inner, baseOffset + i + 1, depth + 1, insideLink),
            srcStart: baseOffset + i,
            srcEnd: baseOffset + closeIdx + 1,
          });
          i = closeIdx + 1;
          plainStart = i;
          continue;
        }
      }
      i += 1;
      continue;
    }

    i += 1;
  }

  flushPlain(text.length);
  return nodes;
}

function parseListBlock(
  lines: readonly SourceLine[],
  startIndex: number,
  baseIndent: number,
  ordered: boolean,
  listDepth: number,
): { block: SafeMarkdownListBlock; nextIndex: number } {
  const items: SafeMarkdownListItem[] = [];
  let idx = startIndex;
  let startNumber: number | undefined;
  const blockStart = lines[startIndex]?.start ?? 0;
  let blockEnd = blockStart;

  while (idx < lines.length) {
    const line = lines[idx];
    if (!line || line.raw.trim().length === 0) {
      break;
    }
    const matched = matchListLine(line);
    if (!matched) {
      break;
    }
    if (matched.indent < baseIndent) {
      break;
    }
    if (matched.indent > baseIndent) {
      // Nested list attached to previous item (if any)
      if (items.length > 0 && listDepth < MAX_LIST_DEPTH) {
        const nested = parseListBlock(lines, idx, matched.indent, matched.ordered, listDepth + 1);
        const prev = items[items.length - 1];
        if (prev) {
          items[items.length - 1] = {
            ...prev,
            srcEnd: nested.block.srcEnd,
            nestedLists: [...prev.nestedLists, nested.block],
          };
          blockEnd = nested.block.srcEnd;
        }
        idx = nested.nextIndex;
        continue;
      }
      break;
    }
    // Same indent level: stop if list kind switches (unordered <-> ordered)
    if (matched.ordered !== ordered) {
      break;
    }

    if (items.length === 0 && ordered && matched.startNumber !== undefined) {
      startNumber = matched.startNumber;
    }

    const itemChildren = parseInlineSpan(matched.content, matched.contentStart);
    const nestedLists: SafeMarkdownListBlock[] = [];
    let itemEnd = line.end;
    idx += 1;

    // Collect nested sub-lists immediately following this item
    while (idx < lines.length) {
      const nextLine = lines[idx];
      if (!nextLine || nextLine.raw.trim().length === 0) {
        break;
      }
      const nextMatch = matchListLine(nextLine);
      if (nextMatch && nextMatch.indent > baseIndent && listDepth < MAX_LIST_DEPTH) {
        const nested = parseListBlock(
          lines,
          idx,
          nextMatch.indent,
          nextMatch.ordered,
          listDepth + 1,
        );
        nestedLists.push(nested.block);
        itemEnd = nested.block.srcEnd;
        idx = nested.nextIndex;
        continue;
      }
      break;
    }

    items.push({
      srcStart: line.start,
      srcEnd: itemEnd,
      ...(matched.checked !== undefined ? { checked: matched.checked } : {}),
      children: itemChildren,
      nestedLists,
    });
    blockEnd = itemEnd;
  }

  return {
    block: {
      type: "list",
      ordered,
      ...(ordered && startNumber !== undefined && startNumber !== 1 ? { start: startNumber } : {}),
      items,
      srcStart: blockStart,
      srcEnd: blockEnd,
    },
    nextIndex: idx,
  };
}

function startsSpecialBlock(lines: readonly SourceLine[], idx: number): boolean {
  const line = lines[idx];
  if (!line || line.raw.trim().length === 0) {
    return true;
  }
  if (
    matchFenceOpen(line.raw) !== null ||
    matchHeadingLine(line) !== null ||
    isHorizontalRuleLine(line.raw) ||
    isBlockquoteLine(line.raw) ||
    matchListLine(line) !== null
  ) {
    return true;
  }
  const nextLine = lines[idx + 1];
  if (nextLine) {
    const headerCells = splitTableRowWithOffsets(line);
    if (headerCells && parseTableAlignments(nextLine, headerCells.length) !== null) {
      return true;
    }
  }
  return false;
}

function parseBlocks(
  lines: readonly SourceLine[],
  source: string,
  blockDepth: number,
): SafeMarkdownBlock[] {
  const blocks: SafeMarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line) {
      break;
    }
    if (line.raw.trim().length === 0) {
      i += 1;
      continue;
    }

    // 1. Fenced code block (``` or ~~~)
    const fence = matchFenceOpen(line.raw);
    if (fence) {
      const blockStart = line.start;
      const codeLinesStart = i + 1;
      let j = codeLinesStart;
      while (j < lines.length) {
        const candidate = lines[j];
        if (candidate && isFenceClose(candidate.raw, fence.fenceChar, fence.fenceLen)) {
          break;
        }
        j += 1;
      }
      const rawCodeLines = j > codeLinesStart ? lines.slice(codeLinesStart, j) : [];
      const codeLines: SafeMarkdownCodeLine[] = rawCodeLines.map((cl) => ({
        text: cl.raw,
        srcStart: cl.start,
        srcEnd: cl.end,
      }));
      const codeStart = rawCodeLines[0]?.start ?? line.end;
      const codeEnd = rawCodeLines[rawCodeLines.length - 1]?.end ?? codeStart;
      const code = rawCodeLines.map((cl) => cl.raw).join("\n");
      const blockEnd = j < lines.length ? (lines[j]?.end ?? codeEnd) : codeEnd;

      blocks.push({
        type: "code_block",
        language: fence.language,
        code,
        codeStart,
        codeEnd,
        codeLines,
        srcStart: blockStart,
        srcEnd: blockEnd,
      });
      i = j < lines.length ? j + 1 : j;
      continue;
    }

    // 2. Heading (h1-h4)
    const heading = matchHeadingLine(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading.level,
        children: parseInlineSpan(heading.content, heading.contentStart),
        srcStart: line.start,
        srcEnd: line.end,
      });
      i += 1;
      continue;
    }

    // 3. Horizontal rule (--- / *** / ___)
    if (isHorizontalRuleLine(line.raw)) {
      blocks.push({
        type: "hr",
        srcStart: line.start,
        srcEnd: line.end,
      });
      i += 1;
      continue;
    }

    // 4. Blockquote (>)
    if (isBlockquoteLine(line.raw)) {
      const quoteLines: SourceLine[] = [];
      const blockStart = line.start;
      let blockEnd = line.end;
      while (i < lines.length) {
        const qLine = lines[i];
        if (!qLine || !isBlockquoteLine(qLine.raw)) {
          break;
        }
        quoteLines.push(stripBlockquotePrefix(qLine));
        blockEnd = qLine.end;
        i += 1;
      }
      const children: SafeMarkdownBlock[] =
        blockDepth < MAX_BLOCK_DEPTH
          ? parseBlocks(quoteLines, source, blockDepth + 1)
          : [
              {
                type: "paragraph",
                children: quoteLines.flatMap((ql, qIdx) => {
                  const inlines = parseInlineSpan(ql.raw, ql.start);
                  return qIdx > 0
                    ? [{ type: "break" as const, srcStart: ql.start, srcEnd: ql.start }, ...inlines]
                    : inlines;
                }),
                srcStart: blockStart,
                srcEnd: blockEnd,
              },
            ];
      blocks.push({
        type: "blockquote",
        children,
        srcStart: blockStart,
        srcEnd: blockEnd,
      });
      continue;
    }

    // 5. GFM Pipe Table
    const nextLine = lines[i + 1];
    if (nextLine) {
      const headerSlices = splitTableRowWithOffsets(line);
      const alignments = headerSlices ? parseTableAlignments(nextLine, headerSlices.length) : null;
      if (headerSlices && alignments) {
        const blockStart = line.start;
        let blockEnd = nextLine.end;
        const colCount = headerSlices.length;
        const headers: SafeMarkdownTableCell[] = headerSlices.map((cell) => ({
          srcStart: cell.start,
          srcEnd: cell.end,
          children: parseInlineSpan(cell.text, cell.start),
        }));

        const rows: SafeMarkdownTableCell[][] = [];
        i += 2;
        while (i < lines.length) {
          const rowLine = lines[i];
          if (!rowLine || rowLine.raw.trim().length === 0) {
            break;
          }
          const rowSlices = splitTableRowWithOffsets(rowLine);
          if (!rowSlices) {
            break;
          }
          const cells: SafeMarkdownTableCell[] = [];
          for (let c = 0; c < colCount; c += 1) {
            const slice = rowSlices[c];
            if (slice) {
              cells.push({
                srcStart: slice.start,
                srcEnd: slice.end,
                children: parseInlineSpan(slice.text, slice.start),
              });
            } else {
              cells.push({
                srcStart: rowLine.end,
                srcEnd: rowLine.end,
                children: [],
              });
            }
          }
          rows.push(cells);
          blockEnd = rowLine.end;
          i += 1;
        }

        blocks.push({
          type: "table",
          alignments,
          headers,
          rows,
          srcStart: blockStart,
          srcEnd: blockEnd,
        });
        continue;
      }
    }

    // 6. List (unordered, ordered, task, nested)
    const listMatch = matchListLine(line);
    if (listMatch) {
      const parsedList = parseListBlock(lines, i, listMatch.indent, listMatch.ordered, 0);
      blocks.push(parsedList.block);
      i = parsedList.nextIndex;
      continue;
    }

    // 7. Paragraph (consecutive plain lines until blank line or next special block)
    const paraStart = line.start;
    let paraEnd = line.end;
    const paraChildren: SafeMarkdownInline[] = [];
    let firstParaLine = true;

    while (i < lines.length) {
      const pLine = lines[i];
      if (!pLine || pLine.raw.trim().length === 0) {
        break;
      }
      if (!firstParaLine && startsSpecialBlock(lines, i)) {
        break;
      }
      if (!firstParaLine) {
        paraChildren.push({
          type: "break",
          srcStart: pLine.start,
          srcEnd: pLine.start,
        });
      }
      paraChildren.push(...parseInlineSpan(pLine.raw, pLine.start));
      paraEnd = pLine.end;
      firstParaLine = false;
      i += 1;
    }

    blocks.push({
      type: "paragraph",
      children: paraChildren,
      srcStart: paraStart,
      srcEnd: paraEnd,
    });
  }

  return blocks;
}

/**
 * Parses Markdown into an immutable, offset-preserving, zero-XSS AST.
 */
export function parseSafeMarkdown(source: string): SafeMarkdownDocument {
  if (source.length === 0) {
    return { source, blocks: [] };
  }
  const lines = splitSourceLines(source);
  return {
    source,
    blocks: parseBlocks(lines, source, 0),
  };
}

export interface MarkdownAnchorInput {
  readonly targetNodeId: string;
  readonly quote: string;
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly anchorIndex: number;
}

export interface ResolvedAnchorSpan {
  readonly start: number;
  readonly end: number;
  readonly anchor: MarkdownAnchorInput;
}

export interface RenderedTextLeaf {
  readonly text: string;
  readonly srcStart: number;
  readonly srcEnd: number;
  readonly separatedFromPrev: boolean;
}

/**
 * Collects all rendered text leaves in document order with exact `[srcStart, srcEnd]` source spans.
 */
export function collectRenderedTextLeaves(doc: SafeMarkdownDocument): RenderedTextLeaf[] {
  const leaves: RenderedTextLeaf[] = [];
  let needSep = false;

  const pushLeaf = (text: string, srcStart: number, srcEnd: number): void => {
    if (text.length === 0) {
      return;
    }
    leaves.push({
      text,
      srcStart,
      srcEnd,
      separatedFromPrev: needSep && leaves.length > 0,
    });
    needSep = false;
  };

  const walkInlines = (inlines: readonly SafeMarkdownInline[]): void => {
    for (const node of inlines) {
      switch (node.type) {
        case "text":
          pushLeaf(node.text, node.srcStart, node.srcEnd);
          break;
        case "code":
          pushLeaf(node.code, node.codeStart, node.codeEnd);
          break;
        case "strong":
        case "em":
        case "del":
        case "link":
          walkInlines(node.children);
          break;
        case "break":
          needSep = true;
          break;
      }
    }
  };

  const walkList = (list: SafeMarkdownListBlock): void => {
    for (const item of list.items) {
      needSep = true;
      walkInlines(item.children);
      for (const nested of item.nestedLists) {
        walkList(nested);
      }
    }
  };

  const walkBlocks = (blocks: readonly SafeMarkdownBlock[]): void => {
    for (const block of blocks) {
      needSep = true;
      switch (block.type) {
        case "heading":
        case "paragraph":
          walkInlines(block.children);
          break;
        case "code_block":
          for (const codeLine of block.codeLines) {
            needSep = true;
            pushLeaf(codeLine.text, codeLine.srcStart, codeLine.srcEnd);
          }
          break;
        case "list":
          walkList(block);
          break;
        case "blockquote":
          walkBlocks(block.children);
          break;
        case "table":
          for (const header of block.headers) {
            needSep = true;
            walkInlines(header.children);
          }
          for (const row of block.rows) {
            for (const cell of row) {
              needSep = true;
              walkInlines(cell.children);
            }
          }
          break;
        case "hr":
          break;
      }
    }
  };

  walkBlocks(doc.blocks);
  return leaves;
}

function extractRenderedTextAcrossRange(
  leaves: readonly RenderedTextLeaf[],
  startOffset: number,
  endOffset: number,
): { readonly spaced: string; readonly direct: string } {
  const spacedParts: string[] = [];
  const directParts: string[] = [];
  for (const leaf of leaves) {
    if (leaf.srcEnd <= startOffset) {
      continue;
    }
    if (leaf.srcStart >= endOffset) {
      break;
    }
    const clippedStart = Math.max(leaf.srcStart, startOffset);
    const clippedEnd = Math.min(leaf.srcEnd, endOffset);
    if (clippedEnd <= clippedStart) {
      continue;
    }
    const slice = leaf.text.slice(clippedStart - leaf.srcStart, clippedEnd - leaf.srcStart);
    if (spacedParts.length > 0 && leaf.separatedFromPrev) {
      spacedParts.push(" ");
    }
    spacedParts.push(slice);
    directParts.push(slice);
  }
  return {
    spaced: spacedParts.join("").replace(/\s+/g, " ").trim(),
    direct: directParts.join("").replace(/\s+/g, " ").trim(),
  };
}

/**
 * Resolves exact-offset-first + quote-fallback anchor spans against parsed Markdown AST & `source`.
 */
function isRemappedSliceSimilarToQuote(candidate: string, quote: string): boolean {
  const a = candidate.replace(/\s+/g, "").toLowerCase();
  const b = quote.replace(/\s+/g, "").toLowerCase();
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);

  // Substring containment (e.g. "alpha" -> "alphas" or "alpha" -> "alph")
  if (a.includes(b) || b.includes(a)) {
    return minLen === 1 ? maxLen <= 2 : minLen / maxLen >= 0.35;
  }

  // Shared prefix + suffix (handles insertions/deletions/substitutions inside an anchored phrase)
  let prefix = 0;
  while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  const affixMatched = prefix + suffix;
  if (maxLen <= 2 ? affixMatched >= 1 : affixMatched >= 2 && affixMatched / maxLen >= 0.4) {
    return true;
  }

  // Character bigram Dice similarity (handles edits touching both ends while rejecting unrelated prose)
  if (a.length < 2 || b.length < 2) {
    return false;
  }
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }
  let sharedBigrams = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      sharedBigrams += 1;
      bigramsA.set(bg, count - 1);
    }
  }
  const totalBigrams = a.length - 1 + (b.length - 1);
  return sharedBigrams > 0 && (2 * sharedBigrams) / totalBigrams >= 0.35;
}

export function resolveMarkdownAnchorSpans(
  source: string,
  anchors: readonly MarkdownAnchorInput[],
  preParsedDoc?: SafeMarkdownDocument,
  options?: { readonly minOffset?: number },
): {
  readonly spans: readonly ResolvedAnchorSpan[];
  readonly unresolvedAnchors: readonly MarkdownAnchorInput[];
} {
  if (anchors.length === 0 || source.length === 0) {
    return { spans: [], unresolvedAnchors: [] };
  }

  const minOffset = Math.max(0, options?.minOffset ?? 0);
  const doc = preParsedDoc ?? parseSafeMarkdown(source);
  const leaves = collectRenderedTextLeaves(doc);

  const spans: ResolvedAnchorSpan[] = [];
  const unresolvedAnchors: MarkdownAnchorInput[] = [];
  const resolvedIds = new Set<string>();

  // Pass 1: exact [startOffset, endOffset] matches take strict priority, validated against AST plain text
  // (never stripping `_` from raw Markdown so inline code like `snake_case` matches accurately).
  for (const anchor of anchors) {
    if (
      anchor.startOffset !== undefined &&
      anchor.endOffset !== undefined &&
      anchor.startOffset >= minOffset &&
      anchor.endOffset <= source.length &&
      anchor.endOffset > anchor.startOffset
    ) {
      const slice = source.slice(anchor.startOffset, anchor.endOffset);
      const normalizedQuote = anchor.quote.replace(/\s+/g, " ").trim();
      if (slice === anchor.quote) {
        spans.push({ start: anchor.startOffset, end: anchor.endOffset, anchor });
        resolvedIds.add(anchor.targetNodeId);
        continue;
      }
      const rendered = extractRenderedTextAcrossRange(leaves, anchor.startOffset, anchor.endOffset);
      if (
        normalizedQuote.length > 0 &&
        (rendered.spaced === normalizedQuote || rendered.direct === normalizedQuote)
      ) {
        spans.push({ start: anchor.startOffset, end: anchor.endOffset, anchor });
        resolvedIds.add(anchor.targetNodeId);
      }
    }
  }

  // Pass 2: Guarded remapped-offset match FIRST (so partial edits inside the 2nd occurrence
  // of a repeated word stay anchored at occurrence #2 instead of being hijacked to #1 by indexOf,
  // while completely unrelated substrings at stale offsets are cleanly rejected),
  // followed by unanchored quote fallback (`indexOf`) for legacy/unmapped anchors.
  for (const anchor of anchors) {
    if (resolvedIds.has(anchor.targetNodeId) || anchor.quote.length === 0) {
      continue;
    }
    const explicitlyInvalidated =
      anchor.startOffset !== undefined &&
      anchor.endOffset !== undefined &&
      anchor.endOffset <= anchor.startOffset;
    if (explicitlyInvalidated) {
      unresolvedAnchors.push(anchor);
      continue;
    }
    if (
      anchor.startOffset !== undefined &&
      anchor.endOffset !== undefined &&
      anchor.startOffset >= minOffset &&
      anchor.endOffset <= source.length &&
      anchor.endOffset > anchor.startOffset
    ) {
      const slice = source.slice(anchor.startOffset, anchor.endOffset);
      if (slice.trim().length > 0) {
        const rendered = extractRenderedTextAcrossRange(
          leaves,
          anchor.startOffset,
          anchor.endOffset,
        );
        if (
          isRemappedSliceSimilarToQuote(slice, anchor.quote) ||
          isRemappedSliceSimilarToQuote(rendered.spaced, anchor.quote) ||
          isRemappedSliceSimilarToQuote(rendered.direct, anchor.quote)
        ) {
          spans.push({ start: anchor.startOffset, end: anchor.endOffset, anchor });
          resolvedIds.add(anchor.targetNodeId);
          continue;
        }
      }
    }
    const idx = source.indexOf(anchor.quote, minOffset);
    if (idx >= 0) {
      spans.push({ start: idx, end: idx + anchor.quote.length, anchor });
      resolvedIds.add(anchor.targetNodeId);
    } else {
      unresolvedAnchors.push(anchor);
    }
  }

  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  return { spans, unresolvedAnchors };
}

function getTextLengthIgnoringSup(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? "").length;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    if (el.tagName === "SUP") {
      return 0;
    }
    let total = 0;
    for (let i = 0; i < el.childNodes.length; i += 1) {
      const child = el.childNodes[i];
      if (child) {
        total += getTextLengthIgnoringSup(child);
      }
    }
    return total;
  }
  return 0;
}

function measureLocalOffsetInsideSpan(
  spanEl: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): number {
  if (targetNode === spanEl) {
    let total = 0;
    const limit = Math.min(targetOffset, spanEl.childNodes.length);
    for (let i = 0; i < limit; i += 1) {
      const child = spanEl.childNodes[i];
      if (child) {
        total += getTextLengthIgnoringSup(child);
      }
    }
    return total;
  }

  let total = 0;
  const walk = (current: Node): boolean => {
    if (current === targetNode) {
      if (current.nodeType === Node.TEXT_NODE) {
        total += targetOffset;
      } else {
        const limit = Math.min(targetOffset, current.childNodes.length);
        for (let i = 0; i < limit; i += 1) {
          const child = current.childNodes[i];
          if (child) {
            total += getTextLengthIgnoringSup(child);
          }
        }
      }
      return true;
    }
    if (current.nodeType === Node.ELEMENT_NODE && (current as Element).tagName === "SUP") {
      return false;
    }
    if (current.nodeType === Node.TEXT_NODE) {
      total += (current.nodeValue ?? "").length;
      return false;
    }
    for (let i = 0; i < current.childNodes.length; i += 1) {
      const child = current.childNodes[i];
      if (child && walk(child)) {
        return true;
      }
    }
    return false;
  };

  walk(spanEl);
  return total;
}

function findSrcSpanElement(container: HTMLElement, node: Node): HTMLElement | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  if (!el || !container.contains(el)) {
    return null;
  }
  const found = el.closest<HTMLElement>("[data-src-start][data-src-end]");
  return found && container.contains(found) ? found : null;
}

function findPrecedingSpanEnd(container: HTMLElement, targetSpan: HTMLElement): number | null {
  const containerSpans = Array.from(
    container.querySelectorAll<HTMLElement>("[data-src-start][data-src-end]"),
  );
  const idx = containerSpans.indexOf(targetSpan);
  if (idx > 0) {
    const prevEnd = Number(containerSpans[idx - 1]?.dataset.srcEnd);
    if (Number.isFinite(prevEnd)) {
      return prevEnd;
    }
  }
  return null;
}

const NON_SELECTABLE_SELECTOR = "sup, .md__code-head, [data-non-selectable]";

function findFirstSpanStartFrom(parent: ParentNode, startIndex: number): number | null {
  for (let idx = Math.max(0, startIndex); idx < parent.childNodes.length; idx += 1) {
    const child = parent.childNodes[idx];
    if (child && child.nodeType === Node.ELEMENT_NODE) {
      const childEl = child as HTMLElement;
      const childSpan = childEl.matches("[data-src-start][data-src-end]")
        ? childEl
        : childEl.querySelector<HTMLElement>("[data-src-start][data-src-end]");
      if (childSpan) {
        const val = Number(childSpan.dataset.srcStart);
        if (Number.isFinite(val)) return val;
      }
    }
  }
  return null;
}

function findLastSpanEndBefore(parent: ParentNode, endExclusive: number): number | null {
  for (let idx = Math.min(endExclusive - 1, parent.childNodes.length - 1); idx >= 0; idx -= 1) {
    const prevChild = parent.childNodes[idx];
    if (prevChild && prevChild.nodeType === Node.ELEMENT_NODE) {
      const prevEl = prevChild as HTMLElement;
      const prevSpans = prevEl.matches("[data-src-start][data-src-end]")
        ? [prevEl]
        : Array.from(prevEl.querySelectorAll<HTMLElement>("[data-src-start][data-src-end]"));
      const lastPrev = prevSpans[prevSpans.length - 1];
      if (lastPrev) {
        const val = Number(lastPrev.dataset.srcEnd);
        if (Number.isFinite(val)) return val;
      }
    }
  }
  return null;
}

function resolveBoundaryOffset(
  container: HTMLElement,
  boundaryNode: Node,
  boundaryOffset: number,
  edge: "start" | "end",
): number | null {
  const spanEl = findSrcSpanElement(container, boundaryNode);
  if (spanEl) {
    const srcStart = Number(spanEl.dataset.srcStart);
    const srcEnd = Number(spanEl.dataset.srcEnd);
    if (Number.isFinite(srcStart) && Number.isFinite(srcEnd)) {
      const localOffset = measureLocalOffsetInsideSpan(spanEl, boundaryNode, boundaryOffset);
      if (edge === "end" && localOffset === 0) {
        const prevEnd = findPrecedingSpanEnd(container, spanEl);
        if (prevEnd !== null) {
          return prevEnd;
        }
        return srcStart;
      }
      return Math.max(srcStart, Math.min(srcEnd, srcStart + localOffset));
    }
  }

  // Raw "\n" text nodes separating code lines inside `CodeBlockView`: map cleanly to the adjacent
  // code-line span's `srcStart` / `srcEnd` instead of returning null.
  if (
    boundaryNode.nodeType === Node.TEXT_NODE &&
    /^[\r\n]+$/.test(boundaryNode.nodeValue ?? "") &&
    boundaryNode.parentElement &&
    container.contains(boundaryNode.parentElement) &&
    !boundaryNode.parentElement.closest(NON_SELECTABLE_SELECTOR)
  ) {
    const parentEl = boundaryNode.parentElement;
    const childIdx = Array.prototype.indexOf.call(parentEl.childNodes, boundaryNode);
    if (childIdx >= 0) {
      if (edge === "start") {
        const nextStart = findFirstSpanStartFrom(parentEl, childIdx + 1);
        if (nextStart !== null) {
          return nextStart;
        }
        return findLastSpanEndBefore(parentEl, childIdx);
      }
      const prevEnd = findLastSpanEndBefore(parentEl, childIdx);
      if (prevEnd !== null) {
        return prevEnd;
      }
      const firstSpan = parentEl.querySelector<HTMLElement>("[data-src-start][data-src-end]");
      if (firstSpan) {
        const precedingEnd = findPrecedingSpanEnd(container, firstSpan);
        if (precedingEnd !== null) {
          return precedingEnd;
        }
        const firstStart = Number(firstSpan.dataset.srcStart);
        return Number.isFinite(firstStart) ? firstStart : null;
      }
    }
  }

  if (boundaryNode.nodeType === Node.ELEMENT_NODE) {
    const el = boundaryNode as HTMLElement;
    const allSpans = Array.from(el.querySelectorAll<HTMLElement>("[data-src-start][data-src-end]"));
    if (allSpans.length > 0) {
      if (edge === "start") {
        // Scan forward from boundaryOffset to the first child containing `[data-src-start][data-src-end]`
        const forwardStart = findFirstSpanStartFrom(el, boundaryOffset);
        if (forwardStart !== null) {
          return forwardStart;
        }
        // No span exists at or after boundaryOffset (e.g., trailing `<span class="card__caret">` or `<br>`):
        // clamp to the last span's `srcEnd` instead of jumping back to paragraph start.
        const lastVal = Number(allSpans[allSpans.length - 1]?.dataset.srcEnd);
        return Number.isFinite(lastVal) ? lastVal : null;
      }

      // edge === "end": triple-click paragraph selection sets endContainer to the next block with endOffset === 0
      if (boundaryOffset <= 0) {
        const firstSpan = allSpans[0];
        if (firstSpan) {
          const prevEnd = findPrecedingSpanEnd(container, firstSpan);
          if (prevEnd !== null) {
            return prevEnd;
          }
          const firstStart = Number(firstSpan.dataset.srcStart);
          return Number.isFinite(firstStart) ? firstStart : null;
        }
        return null;
      }

      const prevEnd = findLastSpanEndBefore(el, boundaryOffset);
      if (prevEnd !== null) {
        return prevEnd;
      }
      const firstSpan = allSpans[0];
      if (firstSpan) {
        const precedingEnd = findPrecedingSpanEnd(container, firstSpan);
        if (precedingEnd !== null) {
          return precedingEnd;
        }
        const firstStart = Number(firstSpan.dataset.srcStart);
        return Number.isFinite(firstStart) ? firstStart : null;
      }
    }
  }

  return null;
}

const SELECTION_BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "TR",
  "HR",
]);

/**
 * Extracts selected text from a DOM `Range` while stripping all `<sup>` anchor footnote badges,
 * `.md__code-head` headers (language label + copy button), and `[data-non-selectable]` nodes.
 */
export function extractRangeTextWithoutSup(range: Range): string {
  const commonAncestor = range.commonAncestorContainer;
  if (commonAncestor) {
    const ancestorEl =
      commonAncestor.nodeType === Node.ELEMENT_NODE
        ? (commonAncestor as Element)
        : commonAncestor.parentElement;
    if (ancestorEl?.closest(NON_SELECTABLE_SELECTOR)) {
      return "";
    }
  }
  if (typeof range.cloneContents !== "function") {
    return typeof range.toString === "function" ? range.toString().trim() : "";
  }
  const fragment = range.cloneContents();
  for (const excluded of Array.from(fragment.querySelectorAll(NON_SELECTABLE_SELECTOR))) {
    excluded.remove();
  }
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      for (let i = 0; i < node.childNodes.length; i += 1) {
        const child = node.childNodes[i];
        if (child) walk(child);
      }
      return;
    }
    const el = node as Element;
    if (el.matches(NON_SELECTABLE_SELECTOR)) {
      return;
    }
    if (el.tagName === "BR") {
      parts.push("\n");
      return;
    }
    const isBlock = SELECTION_BLOCK_TAGS.has(el.tagName);
    const isCell = el.tagName === "TD" || el.tagName === "TH";
    if (isBlock && parts.length > 0 && !/\s$/.test(parts[parts.length - 1] ?? "")) {
      parts.push("\n");
    } else if (isCell && parts.length > 0 && !/\s$/.test(parts[parts.length - 1] ?? "")) {
      parts.push(" ");
    }
    for (let i = 0; i < el.childNodes.length; i += 1) {
      const child = el.childNodes[i];
      if (child) walk(child);
    }
    if (isBlock && parts.length > 0 && !/\s$/.test(parts[parts.length - 1] ?? "")) {
      parts.push("\n");
    }
  };
  walk(fragment);
  return parts.join("").trim();
}

export interface ResolvedMarkdownSelection {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly quote: string;
}

export interface ResolveMarkdownSelectionOptions {
  /**
   * UTF-16 length of any synthetic title prefix prepended to `rawContent` (e.g. `# Title\n\n`
   * in `NoteCard` `firstLineAsTitle` mode). Selections starting inside `[0, contentOffset)` are
   * rejected (`null`), and body selections have `contentOffset` subtracted to align with `rawContent`.
   */
  readonly contentOffset?: number;
}

function readContainerContentOffset(container: HTMLElement): number {
  const direct = container.dataset.contentOffset;
  const raw =
    direct !== undefined
      ? direct
      : container.querySelector<HTMLElement>("[data-content-offset]")?.dataset.contentOffset;
  if (raw === undefined) {
    return 0;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Resolves a browser DOM `Range` inside a `SafeMarkdown` container back into exact UTF-16
 * `[startOffset, endOffset]` character indices inside `rawContent`, including selections that
 * span across bold, italic, inline code, list items, or GFM table cells.
 */
export function resolveMarkdownSelectionRange(
  container: HTMLElement,
  range: Range,
  rawContent: string,
  explicitQuote?: string,
  options?: ResolveMarkdownSelectionOptions,
): ResolvedMarkdownSelection | null {
  const rawRangeText =
    explicitQuote !== undefined ? explicitQuote : extractRangeTextWithoutSup(range);
  const quote = rawRangeText.trim();
  if (quote.length === 0) {
    return null;
  }

  const contentOffset = Math.max(
    0,
    options?.contentOffset ?? readContainerContentOffset(container),
  );

  // Primary path: exact DOM start/end boundary mapping via `data-src-start` / `data-src-end`
  if (range.startContainer && range.endContainer) {
    let startOffset = resolveBoundaryOffset(
      container,
      range.startContainer,
      range.startOffset,
      "start",
    );
    let endOffset = resolveBoundaryOffset(container, range.endContainer, range.endOffset, "end");

    if (startOffset !== null && endOffset !== null) {
      if (startOffset > endOffset) {
        const tmp = startOffset;
        startOffset = endOffset;
        endOffset = tmp;
      }
      if (contentOffset > 0) {
        // Reject selections inside or overlapping the prepended H1 title prefix
        if (startOffset < contentOffset) {
          return null;
        }
        startOffset -= contentOffset;
        endOffset -= contentOffset;
      }
      // Trim outer whitespace if raw selection had leading/trailing spaces
      while (startOffset < endOffset && /\s/.test(rawContent[startOffset] ?? "")) {
        startOffset += 1;
      }
      while (endOffset > startOffset && /\s/.test(rawContent[endOffset - 1] ?? "")) {
        endOffset -= 1;
      }
      if (startOffset >= 0 && endOffset > startOffset && endOffset <= rawContent.length) {
        return { startOffset, endOffset, quote };
      }
    }
  }

  // Secondary path: narrow search to the block enclosing `commonAncestorContainer`
  if (range.commonAncestorContainer) {
    const ancestorEl =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as HTMLElement)
        : range.commonAncestorContainer.parentElement;
    if (ancestorEl && container.contains(ancestorEl)) {
      const spans = ancestorEl.matches("[data-src-start][data-src-end]")
        ? [ancestorEl]
        : Array.from(ancestorEl.querySelectorAll<HTMLElement>("[data-src-start][data-src-end]"));
      if (spans.length > 0) {
        const minStart = Number(spans[0]?.dataset.srcStart);
        const maxEnd = Number(spans[spans.length - 1]?.dataset.srcEnd);
        if (Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd >= minStart) {
          if (contentOffset > 0 && minStart < contentOffset) {
            return null;
          }
          const bodyMinStart = Math.max(0, minStart - contentOffset);
          const bodyMaxEnd = Math.max(bodyMinStart, maxEnd - contentOffset);
          const localIdx = rawContent.indexOf(quote, bodyMinStart);
          if (localIdx !== -1 && localIdx + quote.length <= bodyMaxEnd) {
            return {
              startOffset: localIdx,
              endOffset: localIdx + quote.length,
              quote,
            };
          }
        }
      }
    }
  }

  // Final fallback: locate quote directly in rawContent
  const fallbackIdx = rawContent.indexOf(quote);
  if (fallbackIdx >= 0) {
    return {
      startOffset: fallbackIdx,
      endOffset: fallbackIdx + quote.length,
      quote,
    };
  }

  return null;
}
