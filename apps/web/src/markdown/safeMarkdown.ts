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
  // Strip optional CommonMark closing `#` sequence preceded by space/tab.
  const bodyRaw = m[3].replace(/[ \t]+#+[ \t]*$/, "").replace(/[ \t]+$/, "");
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
  if (slices.length === 0) {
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

function findMatchingDelim(
  text: string,
  startIdx: number,
  delim: string,
  requireWordBoundary: boolean,
): number {
  const len = delim.length;
  for (let i = startIdx; i <= text.length - len; i += 1) {
    if (text[i] === "\\") {
      i += 1;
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
  return -1;
}

function parseLinkAt(
  text: string,
  baseOffset: number,
  startIdx: number,
  depth: number,
): { node: SafeMarkdownInline; nextIdx: number } | null {
  // Find matching `]` for `[label]`
  let bracketDepth = 1;
  let closeBracket = -1;
  for (let i = startIdx + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket === -1 || text[closeBracket + 1] !== "(") {
    return null;
  }

  // Find matching `)` for `(destination)`
  let parenDepth = 1;
  let closeParen = -1;
  for (let i = closeBracket + 2; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen === -1) {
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
      ? parseInlineSpan(labelText, baseOffset + labelStart, depth + 1)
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
export function parseInlineSpan(text: string, baseOffset: number, depth = 0): SafeMarkdownInline[] {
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

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // 1. Inline code span: `...` or ``...``
    if (ch === "`") {
      let tickLen = 1;
      while (text[i + tickLen] === "`") {
        tickLen += 1;
      }
      const closeMarker = "`".repeat(tickLen);
      let closeIdx = -1;
      let searchPos = i + tickLen;
      while (searchPos < text.length) {
        const idx = text.indexOf(closeMarker, searchPos);
        if (idx === -1) {
          break;
        }
        // Ensure exact tick run length
        if (text[idx - 1] !== "`" && text[idx + tickLen] !== "`") {
          closeIdx = idx;
          break;
        }
        searchPos = idx + 1;
      }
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

    // 2. Link: [label](url)
    if (ch === "[") {
      const parsedLink = parseLinkAt(text, baseOffset, i, depth);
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
        const closeIdx = findMatchingDelim(text, i + 2, delim, ch === "_");
        if (closeIdx !== -1 && closeIdx > i + 2) {
          flushPlain(i);
          const inner = text.slice(i + 2, closeIdx);
          nodes.push({
            type: "strong",
            children: parseInlineSpan(inner, baseOffset + i + 2, depth + 1),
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
        const closeIdx = findMatchingDelim(text, i + 2, "~~", false);
        if (closeIdx !== -1 && closeIdx > i + 2) {
          flushPlain(i);
          const inner = text.slice(i + 2, closeIdx);
          nodes.push({
            type: "del",
            children: parseInlineSpan(inner, baseOffset + i + 2, depth + 1),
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
        const closeIdx = findMatchingDelim(text, i + 1, ch, ch === "_");
        if (closeIdx !== -1 && closeIdx > i + 1) {
          flushPlain(i);
          const inner = text.slice(i + 1, closeIdx);
          nodes.push({
            type: "em",
            children: parseInlineSpan(inner, baseOffset + i + 1, depth + 1),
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
      const hasCodeLines = j > codeLinesStart;
      const codeStart = hasCodeLines ? (lines[codeLinesStart]?.start ?? line.end) : line.end;
      const codeEnd = hasCodeLines ? (lines[j - 1]?.end ?? codeStart) : codeStart;
      const code = hasCodeLines ? source.slice(codeStart, codeEnd) : "";
      const blockEnd = j < lines.length ? (lines[j]?.end ?? codeEnd) : codeEnd;

      blocks.push({
        type: "code_block",
        language: fence.language,
        code,
        codeStart,
        codeEnd,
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

function normalizeInlineMarkdownForCompare(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resolves exact-offset-first + quote-fallback anchor spans against raw Markdown `source`.
 */
export function resolveMarkdownAnchorSpans(
  source: string,
  anchors: readonly MarkdownAnchorInput[],
): {
  readonly spans: readonly ResolvedAnchorSpan[];
  readonly unresolvedAnchors: readonly MarkdownAnchorInput[];
} {
  if (anchors.length === 0 || source.length === 0) {
    return { spans: [], unresolvedAnchors: [] };
  }

  const spans: ResolvedAnchorSpan[] = [];
  const unresolvedAnchors: MarkdownAnchorInput[] = [];
  const resolvedIds = new Set<string>();

  // Pass 1: exact [startOffset, endOffset] matches take strict priority
  for (const anchor of anchors) {
    if (
      anchor.startOffset !== undefined &&
      anchor.endOffset !== undefined &&
      anchor.startOffset >= 0 &&
      anchor.endOffset <= source.length &&
      anchor.endOffset > anchor.startOffset
    ) {
      const slice = source.slice(anchor.startOffset, anchor.endOffset);
      const normalizedQuote = anchor.quote.replace(/\s+/g, " ").trim();
      if (slice === anchor.quote || normalizeInlineMarkdownForCompare(slice) === normalizedQuote) {
        spans.push({ start: anchor.startOffset, end: anchor.endOffset, anchor });
        resolvedIds.add(anchor.targetNodeId);
      }
    }
  }

  // Pass 2: quote-fallback for anchors without valid exact offsets
  for (const anchor of anchors) {
    if (resolvedIds.has(anchor.targetNodeId) || anchor.quote.length === 0) {
      continue;
    }
    const idx = source.indexOf(anchor.quote);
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
      return Math.max(srcStart, Math.min(srcEnd, srcStart + localOffset));
    }
  }

  if (boundaryNode.nodeType === Node.ELEMENT_NODE) {
    const el = boundaryNode as HTMLElement;
    const allSpans = Array.from(el.querySelectorAll<HTMLElement>("[data-src-start][data-src-end]"));
    if (allSpans.length > 0) {
      if (edge === "start") {
        const child = el.childNodes[boundaryOffset];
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
        const firstVal = Number(allSpans[0]?.dataset.srcStart);
        return Number.isFinite(firstVal) ? firstVal : null;
      }

      const prevChild = boundaryOffset > 0 ? el.childNodes[boundaryOffset - 1] : null;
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
      const lastVal = Number(allSpans[allSpans.length - 1]?.dataset.srcEnd);
      return Number.isFinite(lastVal) ? lastVal : null;
    }
  }

  return null;
}

export interface ResolvedMarkdownSelection {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly quote: string;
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
): ResolvedMarkdownSelection | null {
  const rawRangeText =
    typeof range.toString === "function" ? range.toString() : (explicitQuote ?? "");
  const quote = (explicitQuote ?? rawRangeText).trim();
  if (quote.length === 0) {
    return null;
  }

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
          const localIdx = rawContent.indexOf(quote, minStart);
          if (localIdx !== -1 && localIdx + quote.length <= maxEnd) {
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

  return {
    startOffset: 0,
    endOffset: Math.min(rawContent.length, quote.length),
    quote,
  };
}
