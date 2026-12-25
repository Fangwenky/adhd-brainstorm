export interface HtmlToMarkdownOptions {
  /** Base URL used to resolve relative links into absolute http(s) links. */
  readonly baseUrl?: string;
  /** Optional UTF-16-safe character limit on the resulting Markdown. */
  readonly maxChars?: number;
}

export interface HtmlToMarkdownResult {
  readonly title: string;
  readonly markdown: string;
  readonly truncated: boolean;
}

export const HTML_TO_MARKDOWN_MAX_TITLE_CHARS = 200;

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
};

const NOISY_HTML_CONTAINERS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "noscript",
  "iframe",
  "nav",
  "footer",
  "svg",
  "template",
  "object",
  "embed",
  "canvas",
  "form",
]);

const RAW_TEXT_NOISY_TAGS: ReadonlySet<string> = new Set(["script", "style"]);

const VOID_HTML_TAGS: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const BLOCK_BREAK_TAGS: ReadonlySet<string> = new Set([
  "p",
  "div",
  "section",
  "article",
  "ul",
  "ol",
  "table",
  "header",
  "main",
]);

function clampUtf16Safe(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  if (maxChars <= 0) {
    return "";
  }
  let end = maxChars;
  const lastCode = value.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return value.slice(0, end);
}

/**
 * Decodes common named, decimal numeric, and hexadecimal numeric HTML entities in a single pass.
 */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) {
    return input;
  }
  return input.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,12}));/gi,
    (match, dec, hex, name) => {
      if (typeof dec === "string") {
        const code = Number.parseInt(dec, 10);
        if (Number.isFinite(code) && code >= 0x20 && code <= 0x10ffff) {
          try {
            return String.fromCodePoint(code);
          } catch {
            return match;
          }
        }
        return match;
      }
      if (typeof hex === "string") {
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code) && code >= 0x20 && code <= 0x10ffff) {
          try {
            return String.fromCodePoint(code);
          } catch {
            return match;
          }
        }
        return match;
      }
      if (typeof name === "string") {
        return NAMED_HTML_ENTITIES[name.toLowerCase()] ?? match;
      }
      return match;
    },
  );
}

function resolveSafeHttpLink(rawHref: string, baseUrl?: string): string | null {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (decoded.length === 0 || decoded.startsWith("#")) {
    return null;
  }
  try {
    const resolved = baseUrl ? new URL(decoded, baseUrl) : new URL(decoded);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.href.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/g, "%20");
  } catch {
    return null;
  }
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return isAsciiAlpha(code) || (code >= 48 && code <= 57) || code === 45 || code === 58;
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function findRawTextCloseTagEnd(html: string, startIndex: number, tagName: string): number {
  const len = html.length;
  const tagLen = tagName.length;
  let pos = startIndex;
  while (pos < len) {
    const found = html.indexOf("</", pos);
    if (found === -1) {
      return len;
    }
    const nameStart = found + 2;
    if (nameStart + tagLen <= len) {
      let matched = true;
      for (let k = 0; k < tagLen; k += 1) {
        const code = html.charCodeAt(nameStart + k);
        const lowerCode = code >= 65 && code <= 90 ? code | 0x20 : code;
        if (lowerCode !== tagName.charCodeAt(k)) {
          matched = false;
          break;
        }
      }
      if (matched) {
        let after = nameStart + tagLen;
        while (after < len && isAsciiSpace(html.charCodeAt(after))) {
          after += 1;
        }
        if (after < len && html.charCodeAt(after) === 62) {
          return after + 1;
        }
      }
    }
    pos = found + 2;
  }
  return len;
}

function findCommentCloseEnd(html: string, startIndex: number): number {
  const len = html.length;
  for (let idx = startIndex; idx < len - 2; idx += 1) {
    if (html.charCodeAt(idx) === 45 && html.charCodeAt(idx + 1) === 45) {
      const next = html.charCodeAt(idx + 2);
      if (next === 62) {
        return idx + 3;
      }
      if (next === 33 && idx + 3 < len && html.charCodeAt(idx + 3) === 62) {
        return idx + 4;
      }
    }
  }
  return len;
}

function extractHrefFromAttrSlice(attrSlice: string): string | null {
  const len = attrSlice.length;
  let i = 0;
  while (i < len) {
    while (i < len && isAsciiSpace(attrSlice.charCodeAt(i))) {
      i += 1;
    }
    const nameStart = i;
    while (
      i < len &&
      !isAsciiSpace(attrSlice.charCodeAt(i)) &&
      attrSlice.charCodeAt(i) !== 61 &&
      attrSlice.charCodeAt(i) !== 47
    ) {
      i += 1;
    }
    const attrName = attrSlice.slice(nameStart, i).toLowerCase();
    while (i < len && isAsciiSpace(attrSlice.charCodeAt(i))) {
      i += 1;
    }
    let attrVal = "";
    if (i < len && attrSlice.charCodeAt(i) === 61) {
      i += 1;
      while (i < len && isAsciiSpace(attrSlice.charCodeAt(i))) {
        i += 1;
      }
      if (i < len && (attrSlice.charCodeAt(i) === 34 || attrSlice.charCodeAt(i) === 39)) {
        const quote = attrSlice.charCodeAt(i);
        i += 1;
        const valStart = i;
        while (i < len && attrSlice.charCodeAt(i) !== quote) {
          i += 1;
        }
        attrVal = attrSlice.slice(valStart, i);
        if (i < len) {
          i += 1;
        }
      } else {
        const valStart = i;
        while (i < len && !isAsciiSpace(attrSlice.charCodeAt(i))) {
          i += 1;
        }
        attrVal = attrSlice.slice(valStart, i);
      }
    } else if (i < len && attrSlice.charCodeAt(i) === 47) {
      i += 1;
    }
    if (attrName === "href") {
      return attrVal;
    }
  }
  return null;
}

interface LinearBuffer {
  readonly fullParts: string[];
  readonly mainParts: string[];
  mainDepth: number;
}

function appendToBuffer(buf: LinearBuffer, text: string): void {
  if (text.length === 0) {
    return;
  }
  buf.fullParts.push(text);
  if (buf.mainDepth > 0) {
    buf.mainParts.push(text);
  }
}

function finalizeParts(parts: readonly string[]): string {
  return parts
    .join("")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Pure, strictly linear O(N) single-pass HTML -> clean Markdown sanitizer.
 * - Zero paired backtracking regexes (ReDoS-proof on malformed / unclosed tags and comments);
 * - Zero code placeholder substitution (immune to placeholder amplification OOM);
 * - Depth-stacked noisy container stripping (`script`/`style`/`noscript`/`iframe`/`nav`/`footer`/`svg`/etc.),
 *   handling self-closing `<svg />`, whitespace-padded `</script >`, unclosed comments & `--!>`;
 * - Single-pass HTML entity decoding on text nodes only (never double-decodes `&amp;lt;script&amp;gt;`,
 *   while preserving literal `<T>` from `&lt;T&gt;`).
 */
export function htmlToMarkdown(
  rawHtml: string,
  options: HtmlToMarkdownOptions = {},
): HtmlToMarkdownResult {
  const len = rawHtml.length;
  const buf: LinearBuffer = { fullParts: [], mainParts: [], mainDepth: 0 };
  const titleParts: string[] = [];
  const noisyStack: string[] = [];
  const listStack: { readonly ordered: boolean; count: number }[] = [];

  let inHead = false;
  let inTitle = false;
  let preDepth = 0;
  let inlineCodeDepth = 0;
  let strongDepth = 0;
  let emDepth = 0;
  let inTableRow = false;
  let tableCells: string[] = [];
  let activeCellParts: string[] | null = null;
  let activeLinkHref: string | null = null;
  let activeLinkParts: string[] | null = null;

  const emitText = (rawSegment: string) => {
    if (rawSegment.length === 0) {
      return;
    }
    if (inTitle) {
      titleParts.push(decodeHtmlEntities(rawSegment));
      return;
    }
    if (noisyStack.length > 0 || inHead) {
      return;
    }
    const decoded = decodeHtmlEntities(rawSegment);
    if (preDepth > 0) {
      if (activeCellParts) {
        activeCellParts.push(decoded);
      } else if (activeLinkParts) {
        activeLinkParts.push(decoded);
      } else {
        appendToBuffer(buf, decoded);
      }
      return;
    }
    const collapsed = decoded.replace(/\s+/g, " ");
    if (activeLinkParts) {
      activeLinkParts.push(collapsed);
    } else if (activeCellParts) {
      activeCellParts.push(collapsed);
    } else {
      appendToBuffer(buf, collapsed);
    }
  };

  const emitMarkup = (markup: string) => {
    if (noisyStack.length > 0 || inHead) {
      return;
    }
    if (activeLinkParts) {
      activeLinkParts.push(markup);
    } else if (activeCellParts) {
      activeCellParts.push(markup);
    } else {
      appendToBuffer(buf, markup);
    }
  };

  let i = 0;
  while (i < len) {
    const nextLt = rawHtml.indexOf("<", i);
    if (nextLt === -1) {
      emitText(rawHtml.slice(i));
      break;
    }
    if (nextLt > i) {
      emitText(rawHtml.slice(i, nextLt));
    }
    i = nextLt;

    if (rawHtml.startsWith("<!--", i)) {
      i = findCommentCloseEnd(rawHtml, i + 4);
      continue;
    }

    if (i + 1 < len && (rawHtml.charCodeAt(i + 1) === 33 || rawHtml.charCodeAt(i + 1) === 63)) {
      const closeGt = rawHtml.indexOf(">", i + 2);
      i = closeGt === -1 ? len : closeGt + 1;
      continue;
    }

    let isClosing = false;
    let cursor = i + 1;
    if (cursor < len && rawHtml.charCodeAt(cursor) === 47) {
      isClosing = true;
      cursor += 1;
    }
    if (cursor >= len || !isAsciiAlpha(rawHtml.charCodeAt(cursor))) {
      emitText("<");
      i += 1;
      continue;
    }

    const nameStart = cursor;
    while (cursor < len && isTagNameChar(rawHtml.charCodeAt(cursor))) {
      cursor += 1;
    }
    const tagName = rawHtml.slice(nameStart, cursor).toLowerCase();
    const attrStart = cursor;

    let quoteChar = 0;
    let foundGt = false;
    while (cursor < len) {
      const ch = rawHtml.charCodeAt(cursor);
      if (quoteChar !== 0) {
        if (ch === quoteChar) {
          quoteChar = 0;
        }
      } else if (ch === 34 || ch === 39) {
        quoteChar = ch;
      } else if (ch === 62) {
        foundGt = true;
        break;
      }
      cursor += 1;
    }

    if (!foundGt) {
      break;
    }

    const attrSlice = rawHtml.slice(attrStart, cursor);
    let trimmedEnd = cursor - 1;
    while (trimmedEnd >= attrStart && isAsciiSpace(rawHtml.charCodeAt(trimmedEnd))) {
      trimmedEnd -= 1;
    }
    const isSelfClosing =
      !isClosing && (VOID_HTML_TAGS.has(tagName) || rawHtml.charCodeAt(trimmedEnd) === 47);

    i = cursor + 1;

    if (tagName === "head") {
      if (!isClosing && !isSelfClosing) {
        inHead = true;
      } else if (isClosing) {
        inHead = false;
        inTitle = false;
      }
      continue;
    }
    if (tagName === "title") {
      if (!isClosing && !isSelfClosing && noisyStack.length === 0) {
        inTitle = true;
      } else if (isClosing) {
        inTitle = false;
      }
      continue;
    }

    // Raw-text noisy elements (<script>, <style>) are never self-closing in HTML5.
    if (!isClosing && RAW_TEXT_NOISY_TAGS.has(tagName)) {
      i = findRawTextCloseTagEnd(rawHtml, i, tagName);
      continue;
    }

    if (NOISY_HTML_CONTAINERS.has(tagName)) {
      if (!isClosing) {
        if (!isSelfClosing) {
          noisyStack.push(tagName);
        }
      } else if (noisyStack.length > 0) {
        for (let s = noisyStack.length - 1; s >= 0; s -= 1) {
          if (noisyStack[s] === tagName) {
            noisyStack.length = s;
            break;
          }
        }
      }
      continue;
    }

    if (noisyStack.length > 0 || inHead) {
      continue;
    }

    if (tagName === "main" || tagName === "article") {
      if (!isClosing && !isSelfClosing) {
        buf.mainDepth += 1;
      } else if (isClosing && buf.mainDepth > 0) {
        buf.mainDepth -= 1;
      }
    }

    if (tagName === "pre") {
      if (!isClosing && !isSelfClosing) {
        preDepth += 1;
        if (preDepth === 1) {
          appendToBuffer(buf, "\n\n```\n");
        }
      } else if (isClosing && preDepth > 0) {
        preDepth -= 1;
        if (preDepth === 0) {
          appendToBuffer(buf, "\n```\n\n");
        }
      }
      continue;
    }

    if (tagName === "code") {
      if (preDepth === 0) {
        if (!isClosing && !isSelfClosing) {
          inlineCodeDepth += 1;
          if (inlineCodeDepth === 1) {
            emitMarkup("`");
          }
        } else if (isClosing && inlineCodeDepth > 0) {
          inlineCodeDepth -= 1;
          if (inlineCodeDepth === 0) {
            emitMarkup("`");
          }
        }
      }
      continue;
    }

    if (tagName === "a") {
      if (!isClosing && !isSelfClosing) {
        const rawHref = extractHrefFromAttrSlice(attrSlice);
        activeLinkHref = rawHref ? resolveSafeHttpLink(rawHref, options.baseUrl) : null;
        activeLinkParts = [];
      } else if (isClosing && activeLinkParts !== null) {
        const label = activeLinkParts.join("").replace(/\s+/g, " ").trim();
        const href = activeLinkHref;
        activeLinkParts = null;
        activeLinkHref = null;
        if (label.length > 0) {
          const safeLabel = label.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
          const rendered = href ? `[${safeLabel}](${href})` : label;
          if (activeCellParts) {
            activeCellParts.push(rendered);
          } else {
            appendToBuffer(buf, rendered);
          }
        }
      }
      continue;
    }

    if (tagName.length === 2 && tagName.charCodeAt(0) === 104) {
      const level = tagName.charCodeAt(1) - 48;
      if (level >= 1 && level <= 6) {
        if (!isClosing && !isSelfClosing) {
          appendToBuffer(buf, `\n\n${"#".repeat(level)} `);
        } else if (isClosing) {
          appendToBuffer(buf, "\n\n");
        }
        continue;
      }
    }

    if (tagName === "blockquote") {
      if (!isClosing && !isSelfClosing) {
        appendToBuffer(buf, "\n\n> ");
      } else if (isClosing) {
        appendToBuffer(buf, "\n\n");
      }
      continue;
    }

    if (tagName === "strong" || tagName === "b") {
      if (!isClosing && !isSelfClosing) {
        strongDepth += 1;
        if (strongDepth === 1) {
          emitMarkup("**");
        }
      } else if (isClosing && strongDepth > 0) {
        strongDepth -= 1;
        if (strongDepth === 0) {
          emitMarkup("**");
        }
      }
      continue;
    }

    if (tagName === "em" || tagName === "i") {
      if (!isClosing && !isSelfClosing) {
        emDepth += 1;
        if (emDepth === 1) {
          emitMarkup("*");
        }
      } else if (isClosing && emDepth > 0) {
        emDepth -= 1;
        if (emDepth === 0) {
          emitMarkup("*");
        }
      }
      continue;
    }

    if (tagName === "ol" || tagName === "ul") {
      if (!isClosing && !isSelfClosing) {
        listStack.push({ ordered: tagName === "ol", count: 0 });
      } else if (isClosing && listStack.length > 0) {
        listStack.pop();
        appendToBuffer(buf, "\n\n");
      }
      continue;
    }

    if (tagName === "li") {
      if (!isClosing && !isSelfClosing) {
        const top = listStack[listStack.length - 1];
        if (top?.ordered) {
          top.count += 1;
          appendToBuffer(buf, `\n${top.count}. `);
        } else {
          appendToBuffer(buf, "\n- ");
        }
      } else if (isClosing) {
        appendToBuffer(buf, "\n");
      }
      continue;
    }

    if (tagName === "tr") {
      if (!isClosing && !isSelfClosing) {
        inTableRow = true;
        tableCells = [];
      } else if (isClosing && inTableRow) {
        if (activeCellParts) {
          tableCells.push(activeCellParts.join("").replace(/\s+/g, " ").trim());
          activeCellParts = null;
        }
        inTableRow = false;
        if (tableCells.length > 0) {
          appendToBuffer(buf, `\n| ${tableCells.join(" | ")} |\n`);
        }
        tableCells = [];
      }
      continue;
    }

    if (tagName === "td" || tagName === "th") {
      if (!isClosing && !isSelfClosing && inTableRow) {
        activeCellParts = [];
      } else if (isClosing && activeCellParts !== null) {
        tableCells.push(activeCellParts.join("").replace(/\s+/g, " ").trim());
        activeCellParts = null;
      }
      continue;
    }

    if (tagName === "br") {
      emitMarkup("\n");
      continue;
    }

    if (tagName === "hr") {
      appendToBuffer(buf, "\n\n---\n\n");
      continue;
    }

    if (isClosing && BLOCK_BREAK_TAGS.has(tagName)) {
      appendToBuffer(buf, "\n\n");
    }
  }

  if (activeLinkParts !== null) {
    const label = activeLinkParts.join("").replace(/\s+/g, " ").trim();
    if (label.length > 0) {
      const safeLabel = label.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
      appendToBuffer(buf, activeLinkHref ? `[${safeLabel}](${activeLinkHref})` : label);
    }
  }
  if (preDepth > 0) {
    appendToBuffer(buf, "\n```\n");
  }

  const title = clampUtf16Safe(
    titleParts.join("").replace(/\s+/g, " ").trim(),
    HTML_TO_MARKDOWN_MAX_TITLE_CHARS,
  );
  const mainMarkdown = finalizeParts(buf.mainParts);
  const collapsed = mainMarkdown.length >= 80 ? mainMarkdown : finalizeParts(buf.fullParts);

  const safeMaxChars =
    typeof options.maxChars === "number" &&
    Number.isFinite(options.maxChars) &&
    options.maxChars > 0
      ? Math.floor(options.maxChars)
      : undefined;

  if (safeMaxChars !== undefined && collapsed.length > safeMaxChars) {
    return {
      title,
      markdown: clampUtf16Safe(collapsed, safeMaxChars),
      truncated: true,
    };
  }

  return {
    title,
    markdown: collapsed,
    truncated: false,
  };
}
