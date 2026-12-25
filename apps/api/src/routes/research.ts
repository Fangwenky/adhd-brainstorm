import {
  type ResearchFetchResult,
  type ResearchRecency,
  type ResearchSearchResultItem,
  validatePublicResearchUrl,
} from "@adhd-brainstorm/shared";
import { Hono } from "hono";
import { requireOwnerAuth } from "../auth.js";
import { hasJsonContentType } from "../middleware/security.js";
import { isBlockedIpv4, isBlockedIpv6, parseIpv4Literal, parseIpv6ToBigInt } from "../ssrf.js";
import type { AppEnv } from "../types.js";

export const RESEARCH_SEARCH_PROVIDERS = ["tavily", "brave", "exa", "serper", "jina"] as const;

export type ResearchProxySearchProvider = (typeof RESEARCH_SEARCH_PROVIDERS)[number];

const RESEARCH_SEARCH_PROVIDER_SET: ReadonlySet<string> = new Set(RESEARCH_SEARCH_PROVIDERS);

export const RESEARCH_SEARCH_ENDPOINTS: Readonly<Record<ResearchProxySearchProvider, string>> = {
  tavily: "https://api.tavily.com/search",
  brave: "https://api.search.brave.com/res/v1/web/search",
  exa: "https://api.exa.ai/search",
  serper: "https://google.serper.dev/search",
  jina: "https://s.jina.ai/",
};

export const RESEARCH_RATE_LIMIT_WINDOW_MS = 60_000;
export const RESEARCH_SEARCH_RATE_LIMIT = 30;
export const RESEARCH_FETCH_RATE_LIMIT = 30;
export const RESEARCH_MAX_REDIRECT_HOPS = 3;
export const RESEARCH_FETCH_TIMEOUT_MS = 10_000;
export const RESEARCH_MAX_REQUEST_BODY_BYTES = 64 * 1024; // 64 KiB
export const RESEARCH_MAX_FETCH_BYTES = 512 * 1024; // 512 KiB
export const RESEARCH_DEFAULT_MAX_CHARS = 8_000;
export const RESEARCH_MIN_MAX_CHARS = 256;
export const RESEARCH_MAX_CONTENT_CHARS = 16_000;
export const RESEARCH_DEFAULT_MAX_RESULTS = 5;
export const RESEARCH_MAX_RESULTS_CAP = 8;
export const RESEARCH_MAX_QUERY_CHARS = 500;
export const RESEARCH_USER_AGENT = "adhd-brainstorm-research/1.2";

export const ALLOWED_RESEARCH_FETCH_MIMES: ReadonlySet<string> = new Set([
  "text/html",
  "text/plain",
  "text/markdown",
  "application/xhtml+xml",
  "application/json",
  "application/xml",
]);

const ALLOWED_RECENCY_SET: ReadonlySet<string> = new Set(["day", "week", "month", "year", "any"]);
const FOLLOWABLE_REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const RESEARCH_CSP_HEADER = "default-src 'none'; sandbox";
const VALID_API_KEY_REGEX = /^[\x21-\x7e]{1,512}$/;
const CLOUDFLARE_DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export type ResearchDnsResolver = (
  hostname: string,
  signal: AbortSignal,
) => Promise<readonly string[]>;

export interface ResearchRoutesOptions {
  /** Optional injectable DNS resolver for SSRF DNS-rebinding precheck (and deterministic tests). */
  readonly resolveDns?: ResearchDnsResolver;
  /** Enables Cloudflare DoH A/AAAA precheck when `resolveDns` is not injected. */
  readonly enableDohPrecheck?: boolean;
  /** Override upstream fetch timeout in milliseconds (defaults to 10_000). */
  readonly fetchTimeoutMs?: number;
}

type ResearchUrlValidationResult =
  | { readonly ok: true; readonly url: URL; readonly hostname: string }
  | { readonly ok: false; readonly reason: string };

type BodyReadResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

interface RawAuthorityInfo {
  readonly host: string;
  readonly port: string | null;
  readonly hasAtSign: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createSlidingWindowLimiter(limit: number, windowMs: number) {
  const timestamps: number[] = [];

  return (currentMs: number): RateLimitDecision => {
    const cutoff = currentMs - windowMs;
    while (timestamps.length > 0 && (timestamps[0] ?? 0) <= cutoff) {
      timestamps.shift();
    }
    if (timestamps.length >= limit) {
      const oldest = timestamps[0] ?? currentMs;
      const retryAfterMs = Math.max(1_000, oldest + windowMs - currentMs);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1_000)),
      };
    }
    timestamps.push(currentMs);
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

function applyResearchSecurityHeaders(headers: Headers): void {
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Content-Security-Policy", RESEARCH_CSP_HEADER);
}

function redactSecret(text: string, secret: string | null): string {
  if (!secret) {
    return text;
  }
  const trimmed = secret.trim();
  if (trimmed.length === 0) {
    return text;
  }
  let cleaned = text.split(trimmed).join("[REDACTED]");
  const encoded = encodeURIComponent(trimmed);
  if (encoded !== trimmed) {
    cleaned = cleaned.split(encoded).join("[REDACTED]");
  }
  return cleaned;
}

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

function extractRawAuthority(rawUrl: string): RawAuthorityInfo | null {
  const schemeEnd = rawUrl.indexOf("://");
  if (schemeEnd === -1) {
    return null;
  }
  const afterScheme = rawUrl.slice(schemeEnd + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  const atIndex = authority.lastIndexOf("@");
  const hasAtSign = atIndex !== -1;
  const hostPort = hasAtSign ? authority.slice(atIndex + 1) : authority;

  if (hostPort.startsWith("[")) {
    const closeBracket = hostPort.indexOf("]");
    if (closeBracket === -1) {
      return { host: hostPort, port: null, hasAtSign };
    }
    const host = hostPort.slice(0, closeBracket + 1);
    const rest = hostPort.slice(closeBracket + 1);
    const port = rest.startsWith(":") ? rest.slice(1) : null;
    return { host, port, hasAtSign };
  }

  const colonIndex = hostPort.indexOf(":");
  if (colonIndex === -1) {
    return { host: hostPort, port: null, hasAtSign };
  }
  return {
    host: hostPort.slice(0, colonIndex),
    port: hostPort.slice(colonIndex + 1),
    hasAtSign,
  };
}

/**
 * Combines `@adhd-brainstorm/shared`'s `validatePublicResearchUrl` with `apps/api/src/ssrf.ts`
 * IPv4/IPv6 obfuscated & reserved range checks for deep SSRF protection on `/api/research/fetch`.
 */
export function validateResearchFetchUrl(rawUrl: string): ResearchUrlValidationResult {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return { ok: false, reason: "Target URL must be a non-empty string" };
  }

  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional SSRF control-char defense
  if (/[\x00-\x1f\x7f]/.test(rawUrl)) {
    return { ok: false, reason: "Control characters in target URL are forbidden" };
  }

  const trimmed = rawUrl.trim();
  if (!/^https?:\/\/[^/\\]/i.test(trimmed)) {
    return { ok: false, reason: "Only http:// and https:// target URLs are allowed" };
  }

  const rawAuthority = extractRawAuthority(trimmed);
  if (rawAuthority?.hasAtSign) {
    return { ok: false, reason: "Credentials or userinfo in target URL are forbidden" };
  }
  if (
    rawAuthority?.port !== null &&
    rawAuthority?.port !== undefined &&
    rawAuthority.port.length > 0 &&
    rawAuthority.port !== "80" &&
    rawAuthority.port !== "443"
  ) {
    return { ok: false, reason: "Only default ports (80/443) are permitted" };
  }

  const sharedCheck = validatePublicResearchUrl(trimmed);
  if (!sharedCheck.ok) {
    return { ok: false, reason: sharedCheck.error };
  }

  let parsed: URL;
  try {
    parsed = new URL(sharedCheck.url);
  } catch {
    return { ok: false, reason: "Malformed target URL" };
  }

  const candidates = [parsed.hostname];
  if (rawAuthority?.host && rawAuthority.host.toLowerCase() !== parsed.hostname.toLowerCase()) {
    candidates.push(rawAuthority.host);
  }

  for (const candidate of candidates) {
    const clean = candidate.trim();
    if (clean.length === 0) {
      return { ok: false, reason: "Empty hostname" };
    }
    if (clean.startsWith("[") || clean.includes(":")) {
      const ipv6 = parseIpv6ToBigInt(clean);
      if (ipv6 === null) {
        return { ok: false, reason: "Invalid or unsupported IPv6 address" };
      }
      if (isBlockedIpv6(ipv6)) {
        return { ok: false, reason: "Target IPv6 address is in a blocked range" };
      }
      continue;
    }
    if (clean.startsWith(".") || clean.includes("..")) {
      return { ok: false, reason: "Invalid hostname syntax" };
    }
    const ipv4 = parseIpv4Literal(clean);
    if (ipv4 !== null) {
      if (isBlockedIpv4(ipv4)) {
        return { ok: false, reason: "Target IPv4 address is in a blocked range" };
      }
    }
  }

  return { ok: true, url: parsed, hostname: sharedCheck.hostname };
}

export function isIpLiteralHost(hostname: string): boolean {
  const clean = hostname.trim();
  if (clean.startsWith("[") || clean.includes(":")) {
    return parseIpv6ToBigInt(clean) !== null;
  }
  return parseIpv4Literal(clean) !== null;
}

export function isBlockedResolvedIp(rawIp: string): boolean {
  const clean = rawIp.trim();
  if (clean.length === 0) {
    return true;
  }
  if (clean.includes(":")) {
    const ipv6 = parseIpv6ToBigInt(clean);
    return ipv6 === null ? true : isBlockedIpv6(ipv6);
  }
  const ipv4 = parseIpv4Literal(clean);
  if (ipv4 !== null) {
    return isBlockedIpv4(ipv4);
  }
  return false;
}

async function resolveHostViaCloudflareDoh(
  hostname: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<readonly string[]> {
  const normalizedHost = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (normalizedHost.length === 0 || isIpLiteralHost(normalizedHost)) {
    return [];
  }

  const queryType = async (recordType: "A" | "AAAA"): Promise<string[]> => {
    const dohUrl = `${CLOUDFLARE_DOH_ENDPOINT}?name=${encodeURIComponent(normalizedHost)}&type=${recordType}`;
    const response = await fetchImpl(dohUrl, {
      method: "GET",
      headers: { Accept: "application/dns-json" },
      redirect: "manual",
      signal,
    });
    if (!response.ok) {
      await cancelBodySafely(response.body);
      return [];
    }
    const payload: unknown = await response.json();
    if (!isPlainRecord(payload) || !Array.isArray(payload.Answer)) {
      return [];
    }
    const ips: string[] = [];
    for (const answer of payload.Answer) {
      if (!isPlainRecord(answer)) {
        continue;
      }
      const typeCode = answer.type;
      const data = answer.data;
      if (
        (typeCode === 1 || typeCode === 28) &&
        typeof data === "string" &&
        data.trim().length > 0
      ) {
        ips.push(data.trim());
      }
    }
    return ips;
  };

  const [aResult, aaaaResult] = await Promise.allSettled([queryType("A"), queryType("AAAA")]);
  const resolved: string[] = [];
  if (aResult.status === "fulfilled") {
    resolved.push(...aResult.value);
  }
  if (aaaaResult.status === "fulfilled") {
    resolved.push(...aaaaResult.value);
  }
  return resolved;
}

async function runDnsSsrfPrecheck(
  hostname: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  options: ResearchRoutesOptions,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  if (isIpLiteralHost(hostname)) {
    return { ok: true };
  }

  let resolvedIps: readonly string[];
  if (options.resolveDns) {
    try {
      resolvedIps = await options.resolveDns(hostname, signal);
    } catch {
      return { ok: false, reason: "DNS SSRF precheck failed for target hostname" };
    }
  } else if (options.enableDohPrecheck) {
    try {
      resolvedIps = await resolveHostViaCloudflareDoh(hostname, fetchImpl, signal);
    } catch {
      // DoH precheck is defense-in-depth over Cloudflare's network; if DoH is unreachable,
      // allow the fetch to proceed rather than failing closed on transient 1.1.1.1 errors.
      return { ok: true };
    }
  } else {
    return { ok: true };
  }

  for (const ip of resolvedIps) {
    if (isBlockedResolvedIp(ip)) {
      return {
        ok: false,
        reason: "DNS resolution returned a blocked private or reserved IP address",
      };
    }
  }
  return { ok: true };
}

async function readRequestTextWithLimit(
  request: Request,
  maxBytes: number,
): Promise<BodyReadResult> {
  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const trimmed = rawContentLength.trim();
    if (/^\d+$/.test(trimmed)) {
      const declaredBytes = Number.parseInt(trimmed, 10);
      if (!Number.isSafeInteger(declaredBytes) || declaredBytes > maxBytes) {
        return {
          ok: false,
          status: 413,
          error: `Request body exceeds maximum size of ${maxBytes} bytes`,
        };
      }
    }
  }

  if (!request.body) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancellation errors on oversized request streams.
        }
        return {
          ok: false,
          status: 413,
          error: `Request body exceeds maximum size of ${maxBytes} bytes`,
        };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "Failed to read request body" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: utf8Decoder.decode(combined) };
}

async function cancelBodySafely(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!body) {
    return;
  }
  try {
    await body.cancel();
  } catch {
    // Ignore cancellation errors on upstream bodies.
  }
}

async function readUpstreamBytesWithCap(
  response: Response,
  maxBytes: number,
): Promise<{ readonly bytes: Uint8Array; readonly truncated: boolean }> {
  if (!response.body) {
    const raw = new Uint8Array(await response.arrayBuffer());
    if (raw.byteLength > maxBytes) {
      return { bytes: raw.slice(0, maxBytes), truncated: true };
    }
    return { bytes: raw, truncated: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      if (totalBytes + value.byteLength > maxBytes) {
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        truncated = true;
        try {
          await reader.cancel();
        } catch {
          // Ignore stream cancellation error after hitting byte cap.
        }
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Lock may already be released after cancel.
    }
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: combined, truncated };
}

interface TimeoutSignalHandle {
  readonly signal: AbortSignal;
  readonly isTimedOut: () => boolean;
  readonly cleanup: () => void;
}

function createCascadedTimeoutSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): TimeoutSignalHandle {
  let timedOut = false;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const onTimeout = () => {
    timedOut = true;
  };
  timeoutSignal.addEventListener("abort", onTimeout, { once: true });

  const cleanup = () => {
    timeoutSignal.removeEventListener("abort", onTimeout);
  };

  if (!parentSignal) {
    return { signal: timeoutSignal, isTimedOut: () => timedOut || timeoutSignal.aborted, cleanup };
  }

  if (typeof AbortSignal.any === "function") {
    const combined = AbortSignal.any([parentSignal, timeoutSignal]);
    return {
      signal: combined,
      isTimedOut: () => timedOut || timeoutSignal.aborted,
      cleanup,
    };
  }

  const controller = new AbortController();
  const abortFromParent = () => controller.abort(parentSignal.reason);
  const abortFromTimeout = () => {
    timedOut = true;
    controller.abort(timeoutSignal.reason);
  };
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
  } else {
    parentSignal.addEventListener("abort", abortFromParent, { once: true });
    timeoutSignal.addEventListener("abort", abortFromTimeout, { once: true });
  }
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut || timeoutSignal.aborted,
    cleanup: () => {
      cleanup();
      parentSignal.removeEventListener("abort", abortFromParent);
      timeoutSignal.removeEventListener("abort", abortFromTimeout);
    },
  };
}

function isTimeoutError(err: unknown, handle: TimeoutSignalHandle): boolean {
  if (handle.isTimedOut()) {
    return true;
  }
  if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return err.name === "TimeoutError";
  }
  if (err instanceof Error && err.name === "TimeoutError") {
    return true;
  }
  return false;
}

function normalizeSiteName(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function decodeHtmlEntities(input: string): string {
  const named: Readonly<Record<string, string>> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "–",
    mdash: "—",
    hellip: "…",
    copy: "©",
    reg: "®",
    trade: "™",
  };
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
      return named[name.toLowerCase()] ?? match;
    }
    return match;
  });
}

function sanitizeSafeLinkHref(rawHref: string, baseUrl: string): string | null {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (decoded.length === 0 || decoded.startsWith("#")) {
    return null;
  }
  try {
    const resolved = new URL(decoded, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.href;
  } catch {
    return null;
  }
}

/**
 * Deterministic pure-function HTML -> clean Markdown sanitizer used as the fallback
 * in Node/Vitest environments and as the post-pass after Cloudflare `HTMLRewriter`.
 * Never returns raw HTML tags.
 */
export function convertHtmlToCleanMarkdown(
  rawHtml: string,
  baseUrl: string,
): { readonly title: string; readonly markdown: string } {
  const withoutComments = rawHtml.replace(/<!--[\s\S]*?-->/g, "");
  const titleMatch = withoutComments.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim()
    : "";

  // Remove script/style/noscript/iframe/nav/footer/svg/head/template blocks completely.
  let working = withoutComments.replace(
    /<(script|style|noscript|iframe|nav|footer|svg|head|template|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi,
    "\n",
  );
  // Also strip any unclosed noisy tags (e.g. truncated at 512 KiB mid-script).
  working = working.replace(
    /<(script|style|noscript|iframe|nav|footer|svg|template)\b[^>]*>[\s\S]*$/gi,
    "\n",
  );

  // Prefer <main> or <article> body when substantial.
  const mainMatch = working.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i);
  if (mainMatch?.[2]) {
    const candidatePlain = mainMatch[2]
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (candidatePlain.length >= 80) {
      working = mainMatch[2];
    }
  } else {
    const bodyMatch = working.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch?.[1]) {
      working = bodyMatch[1];
    }
  }

  // Extract fenced pre/code blocks and inline code into placeholders so `<` inside code
  // is never accidentally stripped by the final HTML tag scrubbing pass.
  const codePlaceholders: string[] = [];
  const stashCode = (rendered: string): string => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(rendered);
    return `\uE000CODE${idx}\uE001`;
  };

  working = working.replace(
    /<pre\b[^>]*>\s*(?:<code\b[^>]*>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi,
    (_m, inner: string) => {
      const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
        .replace(/\r\n/g, "\n")
        .trim();
      return code.length > 0 ? `\n\n${stashCode(`\`\`\`\n${code}\n\`\`\``)}\n\n` : "\n";
    },
  );

  // Convert inline code.
  working = working.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
      .replace(/\s+/g, " ")
      .trim();
    return code.length > 0 ? stashCode(`\`${code}\``) : "";
  });

  // Convert links with safe http/https URLs only.
  working = working.replace(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (
      _m,
      dQuote: string | undefined,
      sQuote: string | undefined,
      bare: string | undefined,
      text: string,
    ) => {
      const rawHref = dQuote ?? sQuote ?? bare ?? "";
      const label = decodeHtmlEntities(text.replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      if (label.length === 0) {
        return "";
      }
      const safeHref = sanitizeSafeLinkHref(rawHref, baseUrl);
      return safeHref ? `[${label}](${safeHref})` : label;
    },
  );

  // Headings h1-h6.
  working = working.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_m, level: string, inner: string) => {
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      if (text.length === 0) {
        return "\n";
      }
      return `\n\n${"#".repeat(Number.parseInt(level, 10))} ${text}\n\n`;
    },
  );

  // Blockquotes.
  working = working.replace(
    /<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi,
    (_m, inner: string) => {
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      return text.length > 0 ? `\n\n> ${text}\n\n` : "\n";
    },
  );

  // Emphasis & bold.
  working = working.replace(
    /<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi,
    (_m, _t: string, inner: string) => {
      const text = inner
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim();
      return text.length > 0 ? `**${text}**` : "";
    },
  );
  working = working.replace(
    /<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi,
    (_m, _t: string, inner: string) => {
      const text = inner
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim();
      return text.length > 0 ? `*${text}*` : "";
    },
  );

  // List items & table cells & breaks.
  working = working.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => {
    const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
      .replace(/\s+/g, " ")
      .trim();
    return text.length > 0 ? `\n- ${text}` : "";
  });
  working = working.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_m, inner: string) => {
    const cells: string[] = [];
    const cellRegex = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
    let cellMatch = cellRegex.exec(inner);
    while (cellMatch !== null) {
      const cellText = decodeHtmlEntities((cellMatch[1] ?? "").replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      cells.push(cellText);
      cellMatch = cellRegex.exec(inner);
    }
    return cells.length > 0 ? `\n| ${cells.join(" | ")} |` : "";
  });
  working = working.replace(/<br\s*\/?>/gi, "\n");
  working = working.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");
  working = working.replace(/<\/(p|div|section|article|ul|ol|table|header|main)>/gi, "\n\n");

  // Strip every remaining HTML tag so raw HTML is NEVER returned.
  working = working.replace(/<[^>]+>/g, "");
  working = decodeHtmlEntities(working);
  // Restore stashed code blocks after tag stripping & entity decoding.
  working = working.replace(
    /\uE000CODE(\d+)\uE001/g,
    (_m, idx: string) => codePlaceholders[Number.parseInt(idx, 10)] ?? "",
  );
  // Final safety scrub for line endings.
  working = working.replace(/\r\n?/g, "\n");

  const normalizedLines = working.split("\n").map((line) => line.replace(/[ \t]+/g, " ").trimEnd());

  const collapsed = normalizedLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, markdown: collapsed };
}

/**
 * Uses Cloudflare Workers built-in zero-dependency `HTMLRewriter` when present to strip
 * `<script>`, `<style>`, `<noscript>`, `<iframe>`, `<nav>`, `<footer>`, and HTML comments
 * at the edge, then converts the stripped HTML to clean Markdown. Falls back transparently
 * to `convertHtmlToCleanMarkdown` in Node/Vitest runtimes where `HTMLRewriter` is absent.
 */
async function sanitizeHtmlAtEdge(
  rawHtml: string,
  baseUrl: string,
): Promise<{ readonly title: string; readonly markdown: string }> {
  const GlobalRewriter = (globalThis as { HTMLRewriter?: typeof HTMLRewriter }).HTMLRewriter;
  if (typeof GlobalRewriter === "function") {
    try {
      let extractedTitle = "";
      const rewriter = new GlobalRewriter()
        .on("title", {
          text(chunk) {
            extractedTitle += chunk.text;
          },
        })
        .on("script, style, noscript, iframe, nav, footer, svg, template, object, embed", {
          element(el) {
            el.remove();
          },
        })
        .onDocument({
          comments(comment) {
            comment.remove();
          },
        });

      const transformed = rewriter.transform(
        new Response(rawHtml, {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );
      const strippedHtml = await transformed.text();
      const converted = convertHtmlToCleanMarkdown(strippedHtml, baseUrl);
      const cleanTitle = decodeHtmlEntities(extractedTitle).replace(/\s+/g, " ").trim();
      return {
        title: cleanTitle.length > 0 ? cleanTitle : converted.title,
        markdown: converted.markdown,
      };
    } catch {
      // Fall back to deterministic sanitizer if runtime HTMLRewriter fails.
    }
  }
  return convertHtmlToCleanMarkdown(rawHtml, baseUrl);
}

function normalizeSearchItems(
  rawItems: readonly {
    title?: unknown;
    url?: unknown;
    siteName?: unknown;
    snippet?: unknown;
    publishedAt?: unknown;
  }[],
  maxResults: number,
): ResearchSearchResultItem[] {
  const seenUrls = new Set<string>();
  const normalized: ResearchSearchResultItem[] = [];

  for (const raw of rawItems) {
    if (normalized.length >= maxResults) {
      break;
    }
    if (typeof raw.url !== "string") {
      continue;
    }
    const urlCheck = validatePublicResearchUrl(raw.url);
    if (!urlCheck.ok) {
      continue;
    }
    if (seenUrls.has(urlCheck.url)) {
      continue;
    }
    seenUrls.add(urlCheck.url);

    const siteNameRaw =
      typeof raw.siteName === "string" && raw.siteName.trim().length > 0
        ? raw.siteName.trim()
        : normalizeSiteName(urlCheck.url);
    const titleRaw =
      typeof raw.title === "string" && raw.title.trim().length > 0
        ? raw.title.replace(/\s+/g, " ").trim()
        : siteNameRaw || urlCheck.url;
    const snippetRaw =
      typeof raw.snippet === "string" ? raw.snippet.replace(/\s+/g, " ").trim() : "";
    const publishedAt =
      typeof raw.publishedAt === "string" && raw.publishedAt.trim().length > 0
        ? raw.publishedAt.trim().slice(0, 64)
        : undefined;

    normalized.push({
      title: clampUtf16Safe(titleRaw, 200),
      url: urlCheck.url,
      siteName: clampUtf16Safe(siteNameRaw, 64),
      snippet: clampUtf16Safe(snippetRaw, 500),
      ...(publishedAt ? { publishedAt } : {}),
    });
  }

  return normalized;
}

function computeExaStartPublishedDate(recency: ResearchRecency, currentMs: number): string | null {
  const dayMs = 86_400_000;
  switch (recency) {
    case "day":
      return new Date(currentMs - dayMs).toISOString();
    case "week":
      return new Date(currentMs - 7 * dayMs).toISOString();
    case "month":
      return new Date(currentMs - 30 * dayMs).toISOString();
    case "year":
      return new Date(currentMs - 365 * dayMs).toISOString();
    default:
      return null;
  }
}

function mapRecencyToBraveFreshness(recency: ResearchRecency): string | null {
  switch (recency) {
    case "day":
      return "pd";
    case "week":
      return "pw";
    case "month":
      return "pm";
    case "year":
      return "py";
    default:
      return null;
  }
}

function mapRecencyToSerperTbs(recency: ResearchRecency): string | null {
  switch (recency) {
    case "day":
      return "qdr:d";
    case "week":
      return "qdr:w";
    case "month":
      return "qdr:m";
    case "year":
      return "qdr:y";
    default:
      return null;
  }
}

function parseProviderSearchPayload(
  provider: ResearchProxySearchProvider,
  payload: unknown,
  maxResults: number,
): ResearchSearchResultItem[] {
  if (provider === "tavily") {
    if (!isPlainRecord(payload) || !Array.isArray(payload.results)) {
      return [];
    }
    return normalizeSearchItems(
      payload.results.filter(isPlainRecord).map((item) => ({
        title: item.title,
        url: item.url,
        snippet: item.content ?? item.snippet,
        publishedAt: item.published_date,
      })),
      maxResults,
    );
  }

  if (provider === "brave") {
    const web = isPlainRecord(payload) && isPlainRecord(payload.web) ? payload.web : null;
    const results = web && Array.isArray(web.results) ? web.results : [];
    return normalizeSearchItems(
      results.filter(isPlainRecord).map((item) => ({
        title: item.title,
        url: item.url,
        siteName: isPlainRecord(item.profile) ? item.profile.name : undefined,
        snippet: item.description,
        publishedAt: item.page_age ?? item.age,
      })),
      maxResults,
    );
  }

  if (provider === "exa") {
    if (!isPlainRecord(payload) || !Array.isArray(payload.results)) {
      return [];
    }
    return normalizeSearchItems(
      payload.results.filter(isPlainRecord).map((item) => {
        const highlights = Array.isArray(item.highlights)
          ? item.highlights.filter((h): h is string => typeof h === "string").join(" ")
          : undefined;
        return {
          title: item.title,
          url: item.url,
          snippet: highlights || item.text || item.summary,
          publishedAt: item.publishedDate,
        };
      }),
      maxResults,
    );
  }

  if (provider === "serper") {
    if (!isPlainRecord(payload) || !Array.isArray(payload.organic)) {
      return [];
    }
    return normalizeSearchItems(
      payload.organic.filter(isPlainRecord).map((item) => ({
        title: item.title,
        url: item.link ?? item.url,
        snippet: item.snippet,
        publishedAt: item.date,
      })),
      maxResults,
    );
  }

  // Jina JSON response: { data: [{ title, url, description, content, date }] }
  const dataArray =
    isPlainRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload)
        ? payload
        : [];
  return normalizeSearchItems(
    dataArray.filter(isPlainRecord).map((item) => ({
      title: item.title,
      url: item.url,
      snippet: item.description ?? item.content,
      publishedAt: item.date ?? item.publishedTime,
    })),
    maxResults,
  );
}

export function createResearchRoutes(
  now: () => number,
  fetchImpl: typeof fetch,
  options: ResearchRoutesOptions = {},
) {
  const research = new Hono<AppEnv>();
  const checkSearchLimit = createSlidingWindowLimiter(
    RESEARCH_SEARCH_RATE_LIMIT,
    RESEARCH_RATE_LIMIT_WINDOW_MS,
  );
  const checkFetchLimit = createSlidingWindowLimiter(
    RESEARCH_FETCH_RATE_LIMIT,
    RESEARCH_RATE_LIMIT_WINDOW_MS,
  );
  const timeoutMs = options.fetchTimeoutMs ?? RESEARCH_FETCH_TIMEOUT_MS;

  // Gate 6: Security headers on EVERY response (including 401/429/403/400/502/504).
  research.use("*", async (c, next) => {
    await next();
    applyResearchSecurityHeaders(c.res.headers);
  });

  // Gate 1: Mandatory owner authentication (cookie or native Bearer token).
  research.use("*", requireOwnerAuth(now));

  // ---------------------------------------------------------------------------
  // POST /api/research/search (Whitelisted official search upstreams only)
  // ---------------------------------------------------------------------------
  research.post("/search", async (c) => {
    const limitDecision = checkSearchLimit(now());
    if (!limitDecision.allowed) {
      c.header("Retry-After", String(limitDecision.retryAfterSeconds));
      return c.json(
        {
          ok: false,
          error: "Research search rate limit exceeded. Please retry later.",
        },
        429,
      );
    }

    if (!hasJsonContentType(c.req.raw)) {
      return c.json({ ok: false, error: "Content-Type must be application/json" }, 415);
    }

    const bodyRead = await readRequestTextWithLimit(c.req.raw, RESEARCH_MAX_REQUEST_BODY_BYTES);
    if (!bodyRead.ok) {
      return c.json({ ok: false, error: bodyRead.error }, bodyRead.status);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyRead.text);
    } catch {
      return c.json({ ok: false, error: "Invalid JSON payload" }, 400);
    }

    if (!isPlainRecord(parsed)) {
      return c.json({ ok: false, error: "Search payload must be a JSON object" }, 400);
    }

    // Gate 2: Strictly enforce hardcoded official provider allowlist.
    if (typeof parsed.provider !== "string" || !RESEARCH_SEARCH_PROVIDER_SET.has(parsed.provider)) {
      return c.json(
        {
          ok: false,
          error:
            "Unsupported or disallowed search provider. Allowed providers: tavily, brave, exa, serper, jina.",
        },
        400,
      );
    }
    const provider = parsed.provider as ResearchProxySearchProvider;

    if (typeof parsed.query !== "string" || parsed.query.trim().length === 0) {
      return c.json({ ok: false, error: "query must be a non-empty string" }, 400);
    }
    const query = parsed.query.trim();
    if (query.length > RESEARCH_MAX_QUERY_CHARS) {
      return c.json(
        { ok: false, error: `query exceeds maximum length of ${RESEARCH_MAX_QUERY_CHARS} chars` },
        400,
      );
    }

    let maxResults = RESEARCH_DEFAULT_MAX_RESULTS;
    if (parsed.maxResults !== undefined) {
      if (
        typeof parsed.maxResults !== "number" ||
        !Number.isFinite(parsed.maxResults) ||
        parsed.maxResults < 1
      ) {
        return c.json({ ok: false, error: "maxResults must be a positive number" }, 400);
      }
      maxResults = Math.min(RESEARCH_MAX_RESULTS_CAP, Math.floor(parsed.maxResults));
    }

    let recency: ResearchRecency = "any";
    if (parsed.recency !== undefined) {
      if (typeof parsed.recency !== "string" || !ALLOWED_RECENCY_SET.has(parsed.recency)) {
        return c.json(
          { ok: false, error: "recency must be one of: day, week, month, year, any" },
          400,
        );
      }
      recency = parsed.recency as ResearchRecency;
    }

    // Memory-only BYOK search API key passthrough via X-Search-Api-Key (never logged or persisted).
    const rawApiKey = c.req.header("x-search-api-key");
    const apiKey = rawApiKey ? rawApiKey.trim() : null;
    if (apiKey !== null && apiKey.length > 0 && !VALID_API_KEY_REGEX.test(apiKey)) {
      return c.json({ ok: false, error: "Invalid X-Search-Api-Key header format" }, 400);
    }
    if (provider !== "jina" && (!apiKey || apiKey.length === 0)) {
      return c.json(
        { ok: false, error: `X-Search-Api-Key header is required for provider "${provider}"` },
        400,
      );
    }

    const timeoutHandle = createCascadedTimeoutSignal(c.req.raw.signal, timeoutMs);
    try {
      const baseEndpoint = RESEARCH_SEARCH_ENDPOINTS[provider];
      let targetUrl = baseEndpoint;
      let method: "GET" | "POST" = "POST";
      const headers = new Headers({
        Accept: "application/json",
        "User-Agent": RESEARCH_USER_AGENT,
      });
      let requestBody: string | undefined;

      if (provider === "tavily") {
        headers.set("Content-Type", "application/json");
        headers.set("Authorization", `Bearer ${apiKey}`);
        requestBody = JSON.stringify({
          query,
          max_results: maxResults,
          search_depth: "basic",
          include_answer: false,
          ...(recency !== "any" ? { time_range: recency } : {}),
        });
      } else if (provider === "brave") {
        method = "GET";
        const url = new URL(baseEndpoint);
        url.searchParams.set("q", query);
        url.searchParams.set("count", String(maxResults));
        const freshness = mapRecencyToBraveFreshness(recency);
        if (freshness) {
          url.searchParams.set("freshness", freshness);
        }
        targetUrl = url.toString();
        headers.set("X-Subscription-Token", apiKey ?? "");
      } else if (provider === "exa") {
        headers.set("Content-Type", "application/json");
        headers.set("x-api-key", apiKey ?? "");
        const startPublishedDate = computeExaStartPublishedDate(recency, now());
        requestBody = JSON.stringify({
          query,
          numResults: maxResults,
          contents: {
            highlights: { numSentences: 3 },
            text: { maxCharacters: 400 },
          },
          ...(startPublishedDate ? { startPublishedDate } : {}),
        });
      } else if (provider === "serper") {
        headers.set("Content-Type", "application/json");
        headers.set("X-API-KEY", apiKey ?? "");
        const tbs = mapRecencyToSerperTbs(recency);
        requestBody = JSON.stringify({
          q: query,
          num: maxResults,
          ...(tbs ? { tbs } : {}),
        });
      } else {
        // jina
        method = "GET";
        const url = new URL(baseEndpoint);
        url.searchParams.set("q", query);
        targetUrl = url.toString();
        headers.set("X-Retain-Images", "none");
        if (apiKey && apiKey.length > 0) {
          headers.set("Authorization", `Bearer ${apiKey}`);
        }
      }

      const upstream = await fetchImpl(targetUrl, {
        method,
        headers,
        ...(requestBody !== undefined ? { body: requestBody } : {}),
        redirect: "manual",
        signal: timeoutHandle.signal,
      });

      if (upstream.type === "opaqueredirect" || (upstream.status >= 300 && upstream.status < 400)) {
        await cancelBodySafely(upstream.body);
        return c.json({ ok: false, error: "Search upstream redirects are blocked" }, 403);
      }

      if (!upstream.ok) {
        const { bytes } = await readUpstreamBytesWithCap(upstream, 4_096);
        const rawErr = redactSecret(utf8Decoder.decode(bytes).slice(0, 300), apiKey);
        if (upstream.status === 429) {
          const retryAfter = upstream.headers.get("retry-after");
          if (retryAfter) {
            c.header("Retry-After", retryAfter);
          }
          return c.json(
            {
              ok: false,
              error: `Search provider "${provider}" rate limited the request`,
              upstreamStatus: 429,
            },
            429,
          );
        }
        return c.json(
          {
            ok: false,
            error:
              rawErr.length > 0
                ? `Search provider "${provider}" returned HTTP ${upstream.status}: ${rawErr}`
                : `Search provider "${provider}" returned HTTP ${upstream.status}`,
            upstreamStatus: upstream.status,
          },
          upstream.status === 401 || upstream.status === 403 ? 401 : 502,
        );
      }

      const { bytes } = await readUpstreamBytesWithCap(upstream, RESEARCH_MAX_FETCH_BYTES);
      const rawText = utf8Decoder.decode(bytes);
      let payload: unknown;
      try {
        payload = JSON.parse(rawText);
      } catch {
        return c.json(
          { ok: false, error: `Search provider "${provider}" returned invalid JSON` },
          502,
        );
      }

      const results = parseProviderSearchPayload(provider, payload, maxResults);
      return c.json(
        {
          ok: true,
          provider,
          query,
          results,
          fetchedAt: now(),
        },
        200,
      );
    } catch (err) {
      if (isTimeoutError(err, timeoutHandle)) {
        return c.json(
          { ok: false, error: `Upstream search request timed out after ${timeoutMs}ms` },
          504,
        );
      }
      return c.json({ ok: false, error: "Upstream search request failed" }, 502);
    } finally {
      timeoutHandle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // POST /api/research/fetch (SSRF-hardened read-only webpage fetcher + HTML->MD)
  // ---------------------------------------------------------------------------
  research.post("/fetch", async (c) => {
    const limitDecision = checkFetchLimit(now());
    if (!limitDecision.allowed) {
      c.header("Retry-After", String(limitDecision.retryAfterSeconds));
      return c.json(
        {
          ok: false,
          error: "Research fetch rate limit exceeded. Please retry later.",
        },
        429,
      );
    }

    if (!hasJsonContentType(c.req.raw)) {
      return c.json({ ok: false, error: "Content-Type must be application/json" }, 415);
    }

    const bodyRead = await readRequestTextWithLimit(c.req.raw, RESEARCH_MAX_REQUEST_BODY_BYTES);
    if (!bodyRead.ok) {
      return c.json({ ok: false, error: bodyRead.error }, bodyRead.status);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyRead.text);
    } catch {
      return c.json({ ok: false, error: "Invalid JSON payload" }, 400);
    }

    if (!isPlainRecord(parsed)) {
      return c.json({ ok: false, error: "Fetch payload must be a JSON object" }, 400);
    }

    if (typeof parsed.url !== "string" || parsed.url.trim().length === 0) {
      return c.json({ ok: false, error: "url must be a non-empty string" }, 400);
    }
    const requestedUrl = parsed.url.trim();

    let maxChars = RESEARCH_DEFAULT_MAX_CHARS;
    if (parsed.maxChars !== undefined) {
      if (
        typeof parsed.maxChars !== "number" ||
        !Number.isFinite(parsed.maxChars) ||
        parsed.maxChars < 1
      ) {
        return c.json({ ok: false, error: "maxChars must be a positive number" }, 400);
      }
      maxChars = Math.min(
        RESEARCH_MAX_CONTENT_CHARS,
        Math.max(RESEARCH_MIN_MAX_CHARS, Math.floor(parsed.maxChars)),
      );
    }

    // Gate 3: Initial deep SSRF validation.
    const initialCheck = validateResearchFetchUrl(requestedUrl);
    if (!initialCheck.ok) {
      return c.json({ ok: false, error: initialCheck.reason }, 403);
    }

    const timeoutHandle = createCascadedTimeoutSignal(c.req.raw.signal, timeoutMs);
    try {
      let currentUrl = initialCheck.url;
      let currentHostname = initialCheck.hostname;
      let hops = 0;
      let upstream: Response | null = null;

      while (true) {
        // Gate 3b: Optional DoH / injected DNS private-IP precheck per hop.
        const dnsCheck = await runDnsSsrfPrecheck(
          currentHostname,
          fetchImpl,
          timeoutHandle.signal,
          options,
        );
        if (!dnsCheck.ok) {
          return c.json({ ok: false, error: dnsCheck.reason }, 403);
        }

        // Gate 4: GET-only, manual redirect, cascaded 10s timeout, zero forwarded credentials.
        const response = await fetchImpl(currentUrl.toString(), {
          method: "GET",
          headers: {
            Accept:
              "text/html, text/markdown, text/plain, application/xhtml+xml, application/json, application/xml;q=0.9",
            "User-Agent": RESEARCH_USER_AGENT,
          },
          redirect: "manual",
          signal: timeoutHandle.signal,
        });

        if (response.type === "opaqueredirect") {
          await cancelBodySafely(response.body);
          return c.json({ ok: false, error: "Opaque redirects are blocked by SSRF policy" }, 403);
        }

        if (FOLLOWABLE_REDIRECT_STATUSES.has(response.status)) {
          await cancelBodySafely(response.body);
          if (hops >= RESEARCH_MAX_REDIRECT_HOPS) {
            return c.json(
              {
                ok: false,
                error: `Too many redirects (maximum ${RESEARCH_MAX_REDIRECT_HOPS} hops allowed)`,
              },
              403,
            );
          }

          const rawLocation = response.headers.get("location");
          if (!rawLocation || rawLocation.trim().length === 0) {
            return c.json({ ok: false, error: "Upstream redirect missing Location header" }, 502);
          }

          // Reject control characters in raw Location header before URL resolution.
          // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional SSRF control-char defense
          if (/[\x00-\x1f\x7f]/.test(rawLocation)) {
            return c.json(
              { ok: false, error: "Control characters in redirect Location are forbidden" },
              403,
            );
          }

          let resolvedNext: URL;
          try {
            resolvedNext = new URL(rawLocation.trim(), currentUrl);
          } catch {
            return c.json({ ok: false, error: "Malformed redirect Location URL" }, 403);
          }

          // Forbid protocol downgrade from https: to http:.
          if (currentUrl.protocol === "https:" && resolvedNext.protocol === "http:") {
            return c.json(
              { ok: false, error: "HTTPS to HTTP redirect downgrade is forbidden" },
              403,
            );
          }

          // Re-validate redirect hop against full SSRF policy (also checking raw absolute Location if applicable).
          const hopCheck = validateResearchFetchUrl(resolvedNext.href);
          if (!hopCheck.ok) {
            return c.json(
              { ok: false, error: `Redirect blocked by SSRF policy: ${hopCheck.reason}` },
              403,
            );
          }
          if (/^https?:\/\//i.test(rawLocation.trim())) {
            const rawHopCheck = validateResearchFetchUrl(rawLocation.trim());
            if (!rawHopCheck.ok) {
              return c.json(
                { ok: false, error: `Redirect blocked by SSRF policy: ${rawHopCheck.reason}` },
                403,
              );
            }
          }

          currentUrl = hopCheck.url;
          currentHostname = hopCheck.hostname;
          hops += 1;
          continue;
        }

        if (response.status >= 300 && response.status < 400) {
          await cancelBodySafely(response.body);
          return c.json(
            { ok: false, error: `Unsupported redirect status HTTP ${response.status}` },
            403,
          );
        }

        upstream = response;
        break;
      }

      if (upstream.status < 200 || upstream.status >= 300) {
        await cancelBodySafely(upstream.body);
        return c.json(
          {
            ok: false,
            url: requestedUrl,
            finalUrl: currentUrl.toString(),
            error: `Upstream returned HTTP ${upstream.status}`,
            upstreamStatus: upstream.status,
          },
          502,
        );
      }

      // Gate 4b: Strict MIME allowlist.
      const rawContentType = upstream.headers.get("content-type") ?? "";
      const mediaType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!ALLOWED_RESEARCH_FETCH_MIMES.has(mediaType)) {
        await cancelBodySafely(upstream.body);
        return c.json(
          {
            ok: false,
            url: requestedUrl,
            finalUrl: currentUrl.toString(),
            error: `Unsupported upstream Content-Type "${mediaType || "unknown"}"`,
          },
          415,
        );
      }

      // Gate 4c: Streaming 512 KiB hard byte cap with immediate reader.cancel().
      const { bytes, truncated: byteTruncated } = await readUpstreamBytesWithCap(
        upstream,
        RESEARCH_MAX_FETCH_BYTES,
      );
      const rawText = utf8Decoder.decode(bytes);
      const finalUrlString = currentUrl.toString();
      const siteName = normalizeSiteName(finalUrlString);

      // Gate 5: Edge HTML -> clean Markdown sanitization (never return raw HTML).
      let title = siteName || finalUrlString;
      let cleanedContent: string;

      if (mediaType === "text/html" || mediaType === "application/xhtml+xml") {
        const sanitized = await sanitizeHtmlAtEdge(rawText, finalUrlString);
        if (sanitized.title.length > 0) {
          title = clampUtf16Safe(sanitized.title, 200);
        }
        cleanedContent = sanitized.markdown;
      } else if (mediaType === "application/json") {
        try {
          cleanedContent = JSON.stringify(JSON.parse(rawText), null, 2);
        } catch {
          cleanedContent = rawText.replace(/\r\n?/g, "\n").trim();
        }
      } else {
        cleanedContent = rawText.replace(/\r\n?/g, "\n").trim();
      }

      const charTruncated = cleanedContent.length > maxChars;
      const finalContent = charTruncated
        ? clampUtf16Safe(cleanedContent, maxChars)
        : cleanedContent;

      const payload: ResearchFetchResult = {
        ok: true,
        url: requestedUrl,
        finalUrl: finalUrlString,
        title,
        siteName,
        content: finalContent,
        truncated: byteTruncated || charTruncated,
        fetchedAt: now(),
      };

      return c.json(payload, 200);
    } catch (err) {
      if (isTimeoutError(err, timeoutHandle)) {
        return c.json(
          {
            ok: false,
            url: requestedUrl,
            error: `Upstream fetch timed out after ${timeoutMs}ms`,
          },
          504,
        );
      }
      return c.json({ ok: false, url: requestedUrl, error: "Upstream fetch failed" }, 502);
    } finally {
      timeoutHandle.cleanup();
    }
  });

  return research;
}
