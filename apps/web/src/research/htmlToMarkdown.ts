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
 * Decodes common named, decimal numeric, and hexadecimal numeric HTML entities.
 */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, dec, hex, name) => {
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
  });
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
    return resolved.href;
  } catch {
    return null;
  }
}

function stripTagsAndCollapseWhitespace(fragment: string): string {
  return decodeHtmlEntities(fragment.replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Pure, zero-dependency HTML -> clean Markdown sanitizer for client-side webpage ingestion.
 * Strips `<script>`, `<style>`, `<noscript>`, `<iframe>`, `<nav>`, `<footer>`, `<svg>`, `<head>`,
 * and HTML comments, extracts `<title>`, converts core semantic elements to Markdown, blocks
 * unsafe link schemes (`javascript:`, `data:`), and never outputs raw HTML tags.
 */
export function htmlToMarkdown(
  rawHtml: string,
  options: HtmlToMarkdownOptions = {},
): HtmlToMarkdownResult {
  const withoutComments = rawHtml.replace(/<!--[\s\S]*?-->/g, "");
  const titleMatch = withoutComments.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? stripTagsAndCollapseWhitespace(titleMatch[1]) : "";

  // Strip noisy/dangerous blocks completely (tag + content).
  let working = withoutComments.replace(
    /<(script|style|noscript|iframe|nav|footer|svg|head|template|object|embed|canvas|form)\b[^>]*>[\s\S]*?<\/\1>/gi,
    "\n",
  );
  // Strip any unclosed noisy tags (e.g. truncated responses).
  working = working.replace(
    /<(script|style|noscript|iframe|nav|footer|svg|template)\b[^>]*>[\s\S]*$/gi,
    "\n",
  );

  // Prefer <main> or <article> when substantial, else <body>.
  const mainMatch = working.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i);
  if (mainMatch?.[2]) {
    const plainCandidate = stripTagsAndCollapseWhitespace(mainMatch[2]);
    if (plainCandidate.length >= 80) {
      working = mainMatch[2];
    }
  } else {
    const bodyMatch = working.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch?.[1]) {
      working = bodyMatch[1];
    }
  }

  // Stash fenced code blocks and inline code into placeholders so `<` inside code is
  // never eaten by the final HTML tag-stripping pass.
  const codePlaceholders: string[] = [];
  const stashCode = (rendered: string): string => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(rendered);
    return `\uE000CODE${idx}\uE001`;
  };

  // Fenced code blocks (<pre><code>...</code></pre> or <pre>...</pre>).
  working = working.replace(
    /<pre\b[^>]*>\s*(?:<code\b[^>]*>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi,
    (_m, inner: string) => {
      const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
        .replace(/\r\n?/g, "\n")
        .trim();
      return code.length > 0 ? `\n\n${stashCode(`\`\`\`\n${code}\n\`\`\``)}\n\n` : "\n";
    },
  );

  // Inline code.
  working = working.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const code = stripTagsAndCollapseWhitespace(inner);
    return code.length > 0 ? stashCode(`\`${code}\``) : "";
  });

  // Anchor links (http/https only).
  working = working.replace(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (
      _m,
      dQuote: string | undefined,
      sQuote: string | undefined,
      bare: string | undefined,
      inner: string,
    ) => {
      const rawHref = dQuote ?? sQuote ?? bare ?? "";
      const label = stripTagsAndCollapseWhitespace(inner);
      if (label.length === 0) {
        return "";
      }
      const safeHref = resolveSafeHttpLink(rawHref, options.baseUrl);
      return safeHref ? `[${label}](${safeHref})` : label;
    },
  );

  // Headings h1-h6.
  working = working.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_m, level: string, inner: string) => {
      const heading = stripTagsAndCollapseWhitespace(inner);
      if (heading.length === 0) {
        return "\n";
      }
      return `\n\n${"#".repeat(Number.parseInt(level, 10))} ${heading}\n\n`;
    },
  );

  // Blockquotes.
  working = working.replace(
    /<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi,
    (_m, inner: string) => {
      const quote = stripTagsAndCollapseWhitespace(inner);
      return quote.length > 0 ? `\n\n> ${quote}\n\n` : "\n";
    },
  );

  // Strong / italic formatting.
  working = working.replace(
    /<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi,
    (_m, _tag: string, inner: string) => {
      const text = stripTagsAndCollapseWhitespace(inner);
      return text.length > 0 ? `**${text}**` : "";
    },
  );
  working = working.replace(
    /<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi,
    (_m, _tag: string, inner: string) => {
      const text = stripTagsAndCollapseWhitespace(inner);
      return text.length > 0 ? `*${text}*` : "";
    },
  );

  // Ordered lists (numbered items) before generic <li> fallback.
  working = working.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, listInner: string) => {
    let idx = 0;
    const rendered = listInner.replace(
      /<li\b[^>]*>([\s\S]*?)<\/li>/gi,
      (_li, itemInner: string) => {
        const itemText = stripTagsAndCollapseWhitespace(itemInner);
        if (itemText.length === 0) {
          return "";
        }
        idx += 1;
        return `\n${idx}. ${itemText}`;
      },
    );
    return `\n${rendered}\n`;
  });

  // Unordered list items.
  working = working.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => {
    const itemText = stripTagsAndCollapseWhitespace(inner);
    return itemText.length > 0 ? `\n- ${itemText}` : "";
  });

  // Simple table rows.
  working = working.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_m, inner: string) => {
    const cells: string[] = [];
    const cellRegex = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
    let match = cellRegex.exec(inner);
    while (match !== null) {
      cells.push(stripTagsAndCollapseWhitespace(match[1] ?? ""));
      match = cellRegex.exec(inner);
    }
    return cells.length > 0 ? `\n| ${cells.join(" | ")} |` : "";
  });

  // Line/block separators.
  working = working.replace(/<br\s*\/?>/gi, "\n");
  working = working.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");
  working = working.replace(/<\/(p|div|section|article|ul|ol|table|header|main)>/gi, "\n\n");

  // Strip every remaining HTML tag so raw HTML is never emitted.
  working = working.replace(/<[^>]+>/g, "");
  working = decodeHtmlEntities(working);
  working = working.replace(
    /\uE000CODE(\d+)\uE001/g,
    (_m, idx: string) => codePlaceholders[Number.parseInt(idx, 10)] ?? "",
  );
  working = working.replace(/\r\n?/g, "\n");

  const collapsed = working
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (
    options.maxChars !== undefined &&
    options.maxChars > 0 &&
    collapsed.length > options.maxChars
  ) {
    return {
      title,
      markdown: clampUtf16Safe(collapsed, options.maxChars),
      truncated: true,
    };
  }

  return {
    title,
    markdown: collapsed,
    truncated: false,
  };
}
