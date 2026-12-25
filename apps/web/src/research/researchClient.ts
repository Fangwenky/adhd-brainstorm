import {
  type FetchUrlArgs,
  type ResearchFetchResult,
  type ResearchRecency,
  type ResearchSearchResultItem,
  type SearchProviderId,
  validatePublicResearchUrl,
  type WebSearchArgs,
  wrapExternalWebContentForPrompt,
} from "@adhd-brainstorm/shared";
import { htmlToMarkdown } from "./htmlToMarkdown.js";

export type ConcreteSearchProviderId = "tavily" | "brave" | "exa" | "serper" | "jina";

export type ResearchTransportTier = "native" | "worker" | "web_direct";

export type ResearchErrorCode =
  | "SEARCH_DISABLED"
  | "API_KEY_REQUIRED"
  | "UPSTREAM_AUTH_FAILED"
  | "INVALID_URL"
  | "SSRF_BLOCKED"
  | "WEB_CORS_REQUIRES_CLOUD_OR_DESKTOP"
  | "AUTH_REQUIRED"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "UNSUPPORTED_CONTENT_TYPE"
  | "UPSTREAM_ERROR"
  | "NETWORK_ERROR"
  | "ABORTED";

export interface ResearchClientContext {
  /** Selected search provider (defaults to "auto"). */
  readonly provider?: SearchProviderId;
  /** Single BYOK API key for the active provider. */
  readonly apiKey?: string | null;
  /** Optional per-provider BYOK API key map (used in "auto" mode and multi-provider settings). */
  readonly apiKeys?: Readonly<Partial<Record<ConcreteSearchProviderId, string | null | undefined>>>;
  /** True on native Tauri / Capacitor builds with CORS-free HTTP capability. */
  readonly hasNativeHttp?: boolean;
  /** Cloudflare Worker base URL ("" for same-origin Worker, or "https://api.example.com"). */
  readonly apiBaseUrl?: string | null;
  /** Whether the user is authenticated against their Cloudflare Worker. */
  readonly isAuthenticated?: boolean;
  /** Optional Bearer session token for cross-origin or native Worker requests. */
  readonly authToken?: string | null;
  /** True when the active LLM supports provider-native web search (e.g. Gemini / OpenRouter). */
  readonly supportsProviderNativeWebSearch?: boolean;
  /** Injectable HTTP fetch implementation (native bridge wrapper or test mock). */
  readonly httpFetch?: typeof fetch;
  /** Injectable wall-clock timestamp source (defaults to Date.now). */
  readonly now?: () => number;
  /** Optional cancellation signal. */
  readonly signal?: AbortSignal;
  /** Request timeout in ms (defaults to 15_000, clamped to 1..120_000). */
  readonly timeoutMs?: number;
}

export interface ResearchSearchResponse {
  readonly ok: boolean;
  readonly provider: SearchProviderId;
  readonly transport: ResearchTransportTier | "none";
  readonly query: string;
  readonly results: readonly ResearchSearchResultItem[];
  readonly fetchedAt: number;
  /** When true, caller should enable model-native web search (e.g. Gemini google_search / OpenRouter :online). */
  readonly useProviderNativeWebSearch?: boolean;
  readonly code?: ResearchErrorCode;
  readonly error?: string;
  readonly hint?: string;
}

export interface ResearchFetchClientResult extends ResearchFetchResult {
  readonly code?: ResearchErrorCode;
  readonly transport?: ResearchTransportTier | "none";
}

export interface ResearchProviderTestResult {
  readonly ok: boolean;
  readonly provider: SearchProviderId;
  readonly transport: ResearchTransportTier | "none";
  readonly latencyMs: number;
  readonly resultCount: number;
  readonly useProviderNativeWebSearch?: boolean;
  readonly code?: ResearchErrorCode;
  readonly message: string;
  readonly hint?: string;
}

export const RESEARCH_CLIENT_DEFAULT_MAX_RESULTS = 5;
export const RESEARCH_CLIENT_MAX_RESULTS_CAP = 8;
export const RESEARCH_CLIENT_DEFAULT_FETCH_MAX_CHARS = 8_000;
export const RESEARCH_CLIENT_MAX_FETCH_CHARS = 16_000;
export const RESEARCH_CLIENT_DEFAULT_TIMEOUT_MS = 15_000;
export const RESEARCH_CLIENT_MAX_TIMEOUT_MS = 120_000;
export const RESEARCH_CLIENT_MAX_FETCH_BYTES = 512 * 1024;
export const RESEARCH_CLIENT_MAX_ERROR_BYTES = 4_096;
export const RESEARCH_CLIENT_MAX_REDIRECT_HOPS = 3;
export const RESEARCH_CLIENT_MAX_TITLE_CHARS = 200;

const ALLOWED_RECENCY_SET: ReadonlySet<string> = new Set(["day", "week", "month", "year", "any"]);
const FOLLOWABLE_REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

const BROWSER_CORS_FRIENDLY_PROVIDERS: ReadonlySet<ConcreteSearchProviderId> = new Set([
  "tavily",
  "serper",
  "jina",
]);

const AUTO_PROVIDER_PRIORITY_FULL: readonly ConcreteSearchProviderId[] = [
  "tavily",
  "serper",
  "exa",
  "brave",
  "jina",
];

// Offline Web direct mode only auto-selects browser CORS-friendly providers with a configured key;
// if none exist, "auto" falls back to model-native web search or degrades cleanly without network I/O.
const AUTO_PROVIDER_PRIORITY_WEB_DIRECT: readonly ConcreteSearchProviderId[] = [
  "tavily",
  "serper",
  "jina",
];

const CONCRETE_PROVIDER_ENDPOINTS: Readonly<Record<ConcreteSearchProviderId, string>> = {
  tavily: "https://api.tavily.com/search",
  brave: "https://api.search.brave.com/res/v1/web/search",
  exa: "https://api.exa.ai/search",
  serper: "https://google.serper.dev/search",
  jina: "https://s.jina.ai/",
};

const JINA_READER_BASE = "https://r.jina.ai/";

const ALLOWED_DIRECT_FETCH_MIMES: ReadonlySet<string> = new Set([
  "text/html",
  "text/plain",
  "text/markdown",
  "application/xhtml+xml",
  "application/json",
  "application/xml",
]);

const AUTO_NO_KEY_DEGRADED_MESSAGE =
  "未配置搜索 API Key，已基于模型内置知识继续探索（可在「设置 → 联网研究」配置 Tavily / Brave / Exa / Serper）";

const UPSTREAM_AUTH_FAILED_MESSAGE = "搜索引擎鉴权失败，请在「设置 → 联网研究」检查 API Key。";

const CORS_HINT_MESSAGE =
  "当前为纯离线 Web 模式，浏览器 CORS 限制阻止直接访问该接口；请登录你的 Cloudflare Worker 或使用桌面端/原生端解锁完整联网能力。";

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function normalizeTimeoutMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return RESEARCH_CLIENT_DEFAULT_TIMEOUT_MS;
  }
  return Math.min(RESEARCH_CLIENT_MAX_TIMEOUT_MS, Math.max(1, Math.floor(raw)));
}

function normalizeMaxResults(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return RESEARCH_CLIENT_DEFAULT_MAX_RESULTS;
  }
  return Math.min(RESEARCH_CLIENT_MAX_RESULTS_CAP, Math.max(1, Math.floor(raw)));
}

function normalizeFetchMaxChars(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return RESEARCH_CLIENT_DEFAULT_FETCH_MAX_CHARS;
  }
  return Math.min(RESEARCH_CLIENT_MAX_FETCH_CHARS, Math.max(256, Math.floor(raw)));
}

function normalizeRecency(raw?: unknown): ResearchRecency {
  if (typeof raw === "string" && ALLOWED_RECENCY_SET.has(raw)) {
    return raw as ResearchRecency;
  }
  return "any";
}

function redactSecrets(message: string, secrets: readonly (string | null | undefined)[]): string {
  const variants = new Set<string>();
  for (const secret of secrets) {
    if (!secret || secret.length === 0) {
      continue;
    }
    const trimmed = secret.trim();
    if (trimmed.length === 0) {
      continue;
    }
    variants.add(secret);
    variants.add(trimmed);
    variants.add(encodeURIComponent(secret));
    variants.add(encodeURIComponent(trimmed));
  }
  const ordered = Array.from(variants).sort((a, b) => b.length - a.length);
  let cleaned = message;
  for (const token of ordered) {
    cleaned = cleaned.split(token).join("[REDACTED]");
  }
  return cleaned;
}

async function cancelBodySafely(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!body) {
    return;
  }
  try {
    await body.cancel();
  } catch {
    // Ignore cancellation errors on early-exit streams.
  }
}

function extractSiteName(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isLikelyBrowserCorsOrFetchFailure(err: unknown): boolean {
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    message.includes("cors") ||
    message.includes("cross-origin") ||
    message.includes("access-control-allow-origin") ||
    message.includes("failed to fetch") ||
    message.includes("load failed") ||
    message.includes("networkerror when attempting to fetch")
  );
}

function isAbortOrTimeoutError(err: unknown, signal?: AbortSignal): "aborted" | "timeout" | null {
  if (signal?.aborted) {
    return "aborted";
  }
  if (err instanceof DOMException) {
    if (err.name === "AbortError") return "aborted";
    if (err.name === "TimeoutError") return "timeout";
  }
  if (err instanceof Error) {
    if (err.name === "AbortError") return "aborted";
    if (err.name === "TimeoutError") return "timeout";
  }
  return null;
}

function createRequestSignal(parentSignal: AbortSignal | undefined, rawTimeoutMs?: number) {
  const safeTimeoutMs = normalizeTimeoutMs(rawTimeoutMs);
  let timedOut = false;
  const timeoutSignal = AbortSignal.timeout(safeTimeoutMs);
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
    return {
      signal: AbortSignal.any([parentSignal, timeoutSignal]),
      isTimedOut: () => timedOut || timeoutSignal.aborted,
      cleanup,
    };
  }

  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal.reason);
  const onTimeoutAbort = () => {
    timedOut = true;
    controller.abort(timeoutSignal.reason);
  };
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
  } else {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
    timeoutSignal.addEventListener("abort", onTimeoutAbort, { once: true });
  }
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut || timeoutSignal.aborted,
    cleanup: () => {
      cleanup();
      parentSignal.removeEventListener("abort", onParentAbort);
      timeoutSignal.removeEventListener("abort", onTimeoutAbort);
    },
  };
}

/**
 * Resolves the active 3-tier research transport:
 * 1. `"native"` when `hasNativeHttp === true` (direct CORS-free HTTP via native shell);
 * 2. `"worker"` when authenticated against a configured Cloudflare Worker (`apiBaseUrl !== null && !== undefined`);
 * 3. `"web_direct"` for pure offline Web mode (browser CORS-friendly endpoints only).
 */
export function resolveResearchTransportTier(
  context: ResearchClientContext = {},
): ResearchTransportTier {
  if (context.hasNativeHttp === true) {
    return "native";
  }
  if (
    context.isAuthenticated === true &&
    context.apiBaseUrl !== null &&
    context.apiBaseUrl !== undefined
  ) {
    return "worker";
  }
  return "web_direct";
}

function getApiKeyForProvider(
  provider: ConcreteSearchProviderId,
  context: ResearchClientContext,
): string | null {
  const fromMap = context.apiKeys?.[provider]?.trim();
  if (fromMap && fromMap.length > 0) {
    return fromMap;
  }
  if (context.provider === provider) {
    const direct = context.apiKey?.trim();
    if (direct && direct.length > 0) {
      return direct;
    }
  }
  return null;
}

export interface ResolvedSearchStrategy {
  readonly provider: SearchProviderId;
  readonly apiKey: string | null;
  readonly useProviderNativeWebSearch: boolean;
}

/**
 * Resolves the concrete search strategy for any `SearchProviderId`, including `"auto"`
 * (which prioritizes configured BYOK keys, then model-native web search, and otherwise
 * remains `"auto"` with `apiKey: null` so callers degrade cleanly without hitting auth-required `s.jina.ai`).
 */
export function resolveEffectiveSearchProvider(
  context: ResearchClientContext = {},
  transport: ResearchTransportTier = resolveResearchTransportTier(context),
): ResolvedSearchStrategy {
  const requested: SearchProviderId = context.provider ?? "auto";

  if (requested === "off") {
    return { provider: "off", apiKey: null, useProviderNativeWebSearch: false };
  }
  if (requested === "provider_native") {
    return { provider: "provider_native", apiKey: null, useProviderNativeWebSearch: true };
  }
  if (requested !== "auto") {
    return {
      provider: requested,
      apiKey: getApiKeyForProvider(requested, context),
      useProviderNativeWebSearch: false,
    };
  }

  // "auto" mode: prefer configured BYOK keys first (strictly CORS-friendly in web_direct).
  const priority =
    transport === "web_direct" ? AUTO_PROVIDER_PRIORITY_WEB_DIRECT : AUTO_PROVIDER_PRIORITY_FULL;
  for (const candidate of priority) {
    const key = context.apiKeys?.[candidate]?.trim();
    if (key && key.length > 0) {
      return {
        provider: candidate,
        apiKey: key,
        useProviderNativeWebSearch: false,
      };
    }
  }

  // No compatible BYOK search key configured: prefer model-native web search when supported.
  if (context.supportsProviderNativeWebSearch === true) {
    return {
      provider: "provider_native",
      apiKey: null,
      useProviderNativeWebSearch: true,
    };
  }

  // s.jina.ai search now requires authentication (only r.jina.ai reader works keyless);
  // never fall back to sending a doomed keyless s.jina.ai search request.
  return {
    provider: "auto",
    apiKey: null,
    useProviderNativeWebSearch: false,
  };
}

function buildWorkerEndpointUrl(apiBaseUrl: string, path: string): string {
  const cleanBase = apiBaseUrl.trim().replace(/\/+$/, "");
  return cleanBase.length > 0 ? `${cleanBase}${path}` : path;
}

function buildWorkerHeaders(
  context: ResearchClientContext,
  searchApiKey?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const authToken = context.authToken?.trim();
  if (authToken && authToken.length > 0) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  const key = searchApiKey?.trim();
  if (key && key.length > 0) {
    headers["X-Search-Api-Key"] = key;
  }
  return headers;
}

function resolveWorkerCredentials(
  endpointUrl: string,
  context: ResearchClientContext,
): RequestCredentials {
  if (context.authToken?.trim()) {
    return "omit";
  }
  if (endpointUrl.startsWith("/") && !endpointUrl.startsWith("//")) {
    return "include";
  }
  if (
    typeof window !== "undefined" &&
    typeof window.location?.origin === "string" &&
    window.location.origin !== "null"
  ) {
    try {
      return new URL(endpointUrl, window.location.origin).origin === window.location.origin
        ? "include"
        : "omit";
    } catch {
      return "omit";
    }
  }
  return "omit";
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
  const seen = new Set<string>();
  const out: ResearchSearchResultItem[] = [];

  for (const raw of rawItems) {
    if (out.length >= maxResults) {
      break;
    }
    if (typeof raw.url !== "string") {
      continue;
    }
    const urlCheck = validatePublicResearchUrl(raw.url);
    if (!urlCheck.ok || seen.has(urlCheck.url)) {
      continue;
    }
    seen.add(urlCheck.url);

    const siteName =
      typeof raw.siteName === "string" && raw.siteName.trim().length > 0
        ? raw.siteName.trim()
        : extractSiteName(urlCheck.url);
    const title =
      typeof raw.title === "string" && raw.title.trim().length > 0
        ? raw.title.replace(/\s+/g, " ").trim()
        : siteName || urlCheck.url;
    const snippet = typeof raw.snippet === "string" ? raw.snippet.replace(/\s+/g, " ").trim() : "";
    const publishedAt =
      typeof raw.publishedAt === "string" && raw.publishedAt.trim().length > 0
        ? raw.publishedAt.trim().slice(0, 64)
        : undefined;

    out.push({
      title: clampUtf16Safe(title, RESEARCH_CLIENT_MAX_TITLE_CHARS),
      url: urlCheck.url,
      siteName: clampUtf16Safe(siteName, 64),
      snippet: clampUtf16Safe(snippet, 500),
      ...(publishedAt ? { publishedAt } : {}),
    });
  }
  return out;
}

function parseDirectProviderResults(
  provider: ConcreteSearchProviderId,
  payload: unknown,
  maxResults: number,
): ResearchSearchResultItem[] {
  if (provider === "tavily") {
    const items = isPlainRecord(payload) && Array.isArray(payload.results) ? payload.results : [];
    return normalizeSearchItems(
      items.filter(isPlainRecord).map((item) => ({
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
    const items = web && Array.isArray(web.results) ? web.results : [];
    return normalizeSearchItems(
      items.filter(isPlainRecord).map((item) => ({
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
    const items = isPlainRecord(payload) && Array.isArray(payload.results) ? payload.results : [];
    return normalizeSearchItems(
      items.filter(isPlainRecord).map((item) => {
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
    const items = isPlainRecord(payload) && Array.isArray(payload.organic) ? payload.organic : [];
    return normalizeSearchItems(
      items.filter(isPlainRecord).map((item) => ({
        title: item.title,
        url: item.link ?? item.url,
        snippet: item.snippet,
        publishedAt: item.date,
      })),
      maxResults,
    );
  }
  // jina
  const items =
    isPlainRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload)
        ? payload
        : [];
  return normalizeSearchItems(
    items.filter(isPlainRecord).map((item) => ({
      title: item.title,
      url: item.url,
      snippet: item.description ?? item.content,
      publishedAt: item.date ?? item.publishedTime,
    })),
    maxResults,
  );
}

function buildDirectProviderRequest(
  provider: ConcreteSearchProviderId,
  query: string,
  maxResults: number,
  recency: ResearchRecency,
  apiKey: string | null,
  currentMs: number,
): { readonly url: string; readonly init: RequestInit } {
  const endpoint = CONCRETE_PROVIDER_ENDPOINTS[provider];

  if (provider === "tavily") {
    return {
      url: endpoint,
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${apiKey ?? ""}`,
        },
        body: JSON.stringify({
          query,
          max_results: maxResults,
          search_depth: "basic",
          include_answer: false,
          ...(recency !== "any" ? { time_range: recency } : {}),
        }),
      },
    };
  }

  if (provider === "brave") {
    const url = new URL(endpoint);
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(maxResults));
    const freshnessMap: Partial<Record<ResearchRecency, string>> = {
      day: "pd",
      week: "pw",
      month: "pm",
      year: "py",
    };
    const freshness = freshnessMap[recency];
    if (freshness) {
      url.searchParams.set("freshness", freshness);
    }
    return {
      url: url.toString(),
      init: {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-Subscription-Token": apiKey ?? "",
        },
      },
    };
  }

  if (provider === "exa") {
    const dayMs = 86_400_000;
    const lookbackDays: Partial<Record<ResearchRecency, number>> = {
      day: 1,
      week: 7,
      month: 30,
      year: 365,
    };
    const days = lookbackDays[recency];
    const startPublishedDate = days ? new Date(currentMs - days * dayMs).toISOString() : undefined;
    return {
      url: endpoint,
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-api-key": apiKey ?? "",
        },
        body: JSON.stringify({
          query,
          numResults: maxResults,
          contents: {
            highlights: { numSentences: 3 },
            text: { maxCharacters: 400 },
          },
          ...(startPublishedDate ? { startPublishedDate } : {}),
        }),
      },
    };
  }

  if (provider === "serper") {
    const tbsMap: Partial<Record<ResearchRecency, string>> = {
      day: "qdr:d",
      week: "qdr:w",
      month: "qdr:m",
      year: "qdr:y",
    };
    const tbs = tbsMap[recency];
    return {
      url: endpoint,
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-API-KEY": apiKey ?? "",
        },
        body: JSON.stringify({
          q: query,
          num: maxResults,
          ...(tbs ? { tbs } : {}),
        }),
      },
    };
  }

  // jina
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-Retain-Images": "none",
  };
  if (apiKey && apiKey.length > 0) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return {
    url: url.toString(),
    init: {
      method: "GET",
      headers,
    },
  };
}

async function readResponseWithByteCap(
  response: Response,
  maxBytes: number,
): Promise<{ readonly text: string; readonly truncated: boolean }> {
  if (!response.body) {
    const raw = new Uint8Array(await response.arrayBuffer());
    if (raw.byteLength > maxBytes) {
      return { text: utf8Decoder.decode(raw.subarray(0, maxBytes)), truncated: true };
    }
    return { text: utf8Decoder.decode(raw), truncated: false };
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
          // Ignore cancel error after cap.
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
      // Lock may already be released.
    }
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: utf8Decoder.decode(combined), truncated };
}

function resolveFetchFunction(context: ResearchClientContext): typeof fetch | null {
  if (context.httpFetch) {
    return context.httpFetch;
  }
  if (typeof globalThis.fetch === "function") {
    return (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init);
  }
  return null;
}

/**
 * Executes a web search across all 3 adaptive transport tiers (Native direct -> Authenticated Worker
 * -> Offline Web CORS-friendly direct) and normalizes responses for all 5 concrete providers.
 */
export async function executeWebSearch(
  args: WebSearchArgs,
  context: ResearchClientContext = {},
): Promise<ResearchSearchResponse> {
  const now = context.now ?? (() => Date.now());
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const maxResults = normalizeMaxResults(args.maxResults);
  const recency = normalizeRecency(args.recency);
  const transport = resolveResearchTransportTier(context);
  const strategy = resolveEffectiveSearchProvider(context, transport);

  if (strategy.provider === "off") {
    return {
      ok: false,
      provider: "off",
      transport: "none",
      query,
      results: [],
      fetchedAt: now(),
      code: "SEARCH_DISABLED",
      error: "联网调研当前已关闭",
      hint: "可在设置中开启联网调研并选择搜索源或模型内置联网。",
    };
  }

  if (strategy.provider === "provider_native") {
    return {
      ok: true,
      provider: "provider_native",
      transport,
      query,
      results: [],
      fetchedAt: now(),
      useProviderNativeWebSearch: true,
      hint: "当前将使用模型内置联网能力执行搜索。",
    };
  }

  if (strategy.provider === "auto") {
    return {
      ok: false,
      provider: "auto",
      transport: "none",
      query,
      results: [],
      fetchedAt: now(),
      code: "API_KEY_REQUIRED",
      error: AUTO_NO_KEY_DEGRADED_MESSAGE,
    };
  }

  if (query.length === 0) {
    return {
      ok: false,
      provider: strategy.provider,
      transport,
      query,
      results: [],
      fetchedAt: now(),
      code: "UPSTREAM_ERROR",
      error: "搜索关键词不能为空",
    };
  }

  const concreteProvider = strategy.provider as ConcreteSearchProviderId;
  const apiKey = strategy.apiKey;

  if (!apiKey || apiKey.length === 0) {
    return {
      ok: false,
      provider: concreteProvider,
      transport: "none",
      query,
      results: [],
      fetchedAt: now(),
      code: "API_KEY_REQUIRED",
      error:
        concreteProvider === "jina"
          ? "Jina 搜索需要配置 API Key（仅网页正文抓取 r.jina.ai 免 Key）"
          : `搜索源 ${concreteProvider} 需要先配置 API Key`,
      hint: "请在「设置 → 联网研究」填写对应搜索源的 API Key，或切换为自动/模型内置联网模式。",
    };
  }

  // Offline Web tier: block non-CORS providers cleanly without crashing.
  if (transport === "web_direct" && !BROWSER_CORS_FRIENDLY_PROVIDERS.has(concreteProvider)) {
    return {
      ok: false,
      provider: concreteProvider,
      transport,
      query,
      results: [],
      fetchedAt: now(),
      code: "WEB_CORS_REQUIRES_CLOUD_OR_DESKTOP",
      error: `${concreteProvider} 不支持浏览器离线直连 (CORS)`,
      hint: CORS_HINT_MESSAGE,
    };
  }

  const fetchImpl = resolveFetchFunction(context);
  if (!fetchImpl) {
    return {
      ok: false,
      provider: concreteProvider,
      transport,
      query,
      results: [],
      fetchedAt: now(),
      code: "NETWORK_ERROR",
      error: "当前运行环境缺少 HTTP Fetch 能力",
    };
  }

  const timeoutHandle = createRequestSignal(context.signal, context.timeoutMs);

  try {
    // Tier 2: Authenticated Web -> Cloudflare Worker /api/research/search
    if (transport === "worker") {
      const endpointUrl = buildWorkerEndpointUrl(context.apiBaseUrl ?? "", "/api/research/search");
      const response = await fetchImpl(endpointUrl, {
        method: "POST",
        headers: buildWorkerHeaders(context, apiKey),
        body: JSON.stringify({
          provider: concreteProvider,
          query,
          maxResults,
          recency,
        }),
        credentials: resolveWorkerCredentials(endpointUrl, context),
        redirect: "manual",
        signal: timeoutHandle.signal,
      });

      if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
        await cancelBodySafely(response.body);
        return {
          ok: false,
          provider: concreteProvider,
          transport,
          query,
          results: [],
          fetchedAt: now(),
          code: "SSRF_BLOCKED",
          error: "Worker 搜索接口重定向已被拦截以保护密钥",
        };
      }

      const { text: rawBody } = await readResponseWithByteCap(
        response,
        response.ok ? RESEARCH_CLIENT_MAX_FETCH_BYTES : RESEARCH_CLIENT_MAX_ERROR_BYTES,
      );
      let parsed: unknown = null;
      try {
        parsed = rawBody.length > 0 ? JSON.parse(rawBody) : null;
      } catch {
        parsed = null;
      }

      if (!response.ok) {
        const parsedCode =
          isPlainRecord(parsed) && typeof parsed.code === "string" ? parsed.code : null;
        if (parsedCode === "UPSTREAM_AUTH_FAILED") {
          const friendlyErr =
            isPlainRecord(parsed) &&
            typeof parsed.error === "string" &&
            parsed.error.trim().length > 0
              ? clampUtf16Safe(redactSecrets(parsed.error, [apiKey, context.authToken]), 240)
              : UPSTREAM_AUTH_FAILED_MESSAGE;
          return {
            ok: false,
            provider: concreteProvider,
            transport,
            query,
            results: [],
            fetchedAt: now(),
            code: "UPSTREAM_AUTH_FAILED",
            error: friendlyErr,
          };
        }
        const trimmedRaw = rawBody.trim();
        const rawErr =
          isPlainRecord(parsed) &&
          typeof parsed.error === "string" &&
          parsed.error.trim().length > 0
            ? parsed.error
            : parsed === null && trimmedRaw.length > 0 && !trimmedRaw.startsWith("{")
              ? trimmedRaw
              : `搜索服务请求失败 (HTTP ${response.status})`;
        const redactedErr = clampUtf16Safe(redactSecrets(rawErr, [apiKey, context.authToken]), 240);
        const code: ResearchErrorCode =
          response.status === 401
            ? "AUTH_REQUIRED"
            : response.status === 429
              ? "RATE_LIMITED"
              : response.status === 504
                ? "TIMEOUT"
                : "UPSTREAM_ERROR";
        return {
          ok: false,
          provider: concreteProvider,
          transport,
          query,
          results: [],
          fetchedAt: now(),
          code,
          error: redactedErr,
        };
      }

      const rawResults =
        isPlainRecord(parsed) && Array.isArray(parsed.results)
          ? (parsed.results as ResearchSearchResultItem[])
          : [];
      return {
        ok: true,
        provider: concreteProvider,
        transport,
        query,
        results: normalizeSearchItems(rawResults, maxResults),
        fetchedAt:
          isPlainRecord(parsed) && typeof parsed.fetchedAt === "number" ? parsed.fetchedAt : now(),
      };
    }

    // Tier 1 (native) & Tier 3 (web_direct CORS-friendly) direct upstream request.
    const directReq = buildDirectProviderRequest(
      concreteProvider,
      query,
      maxResults,
      recency,
      apiKey,
      now(),
    );
    const urlCheck = validatePublicResearchUrl(directReq.url);
    if (!urlCheck.ok) {
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: "SSRF_BLOCKED",
        error: urlCheck.error,
      };
    }

    const response = await fetchImpl(urlCheck.url, {
      ...directReq.init,
      redirect: "manual",
      signal: timeoutHandle.signal,
    });

    // Block all 3xx / opaqueredirect on direct search so X-API-KEY / X-Subscription-Token / Bearer can never leak.
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await cancelBodySafely(response.body);
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: "SSRF_BLOCKED",
        error: "搜索上游重定向已被安全策略拦截以防止密钥泄露",
      };
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        await cancelBodySafely(response.body);
        return {
          ok: false,
          provider: concreteProvider,
          transport,
          query,
          results: [],
          fetchedAt: now(),
          code: "UPSTREAM_AUTH_FAILED",
          error: UPSTREAM_AUTH_FAILED_MESSAGE,
        };
      }
      const { text: rawErrText } = await readResponseWithByteCap(
        response,
        RESEARCH_CLIENT_MAX_ERROR_BYTES,
      );
      // Redact full bounded buffer FIRST, then truncate so keys straddling 240 chars never leak.
      const safeErrText = clampUtf16Safe(redactSecrets(rawErrText, [apiKey]), 240);
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
        error:
          safeErrText.length > 0
            ? `${concreteProvider} HTTP ${response.status}: ${safeErrText}`
            : `${concreteProvider} HTTP ${response.status}`,
      };
    }

    const { text: rawJsonText } = await readResponseWithByteCap(
      response,
      RESEARCH_CLIENT_MAX_FETCH_BYTES,
    );
    let payload: unknown;
    try {
      payload = JSON.parse(rawJsonText);
    } catch {
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: "UPSTREAM_ERROR",
        error: `${concreteProvider} 返回了无效的 JSON 响应`,
      };
    }

    const results = parseDirectProviderResults(concreteProvider, payload, maxResults);
    return {
      ok: true,
      provider: concreteProvider,
      transport,
      query,
      results,
      fetchedAt: now(),
    };
  } catch (err) {
    // Check caller abort FIRST, then internal timeout BEFORE generic AbortError classification
    // (native/custom bridges may throw AbortError when AbortSignal.timeout fires).
    if (context.signal?.aborted) {
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: "ABORTED",
        error: "搜索请求已取消",
      };
    }
    if (timeoutHandle.isTimedOut()) {
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: "TIMEOUT",
        error: "搜索请求超时",
      };
    }
    const abortKind = isAbortOrTimeoutError(err, context.signal);
    if (abortKind === "aborted") {
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: "ABORTED",
        error: "搜索请求已取消",
      };
    }
    if (abortKind === "timeout") {
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: "TIMEOUT",
        error: "搜索请求超时",
      };
    }
    if (transport === "web_direct" && isLikelyBrowserCorsOrFetchFailure(err)) {
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code: "WEB_CORS_REQUIRES_CLOUD_OR_DESKTOP",
        error: "浏览器直连搜索被 CORS 或网络策略拦截",
        hint: CORS_HINT_MESSAGE,
      };
    }
    const rawMsg = redactSecrets(err instanceof Error ? err.message : String(err), [
      apiKey,
      context.authToken,
    ]);
    return {
      ok: false,
      provider: concreteProvider,
      transport,
      query,
      results: [],
      fetchedAt: now(),
      code: "NETWORK_ERROR",
      error: clampUtf16Safe(rawMsg, 240) || "搜索网络请求失败",
    };
  } finally {
    timeoutHandle.cleanup();
  }
}

/**
 * Fetches a public webpage and extracts clean Markdown across all 3 adaptive transport tiers:
 * - Native (`hasNativeHttp`): client SSRF precheck + `redirect: "manual"` hop-by-hop validation
 *   (<= 3 hops, no https->http downgrade, no opaqueredirect) + `htmlToMarkdown`;
 * - Authenticated Web: Worker `/api/research/fetch` (6-gate SSRF proxy + edge HTML->MD);
 * - Pure Offline Web: keyless Jina Reader (`https://r.jina.ai/<url>`) with structured CORS fallback.
 */
export async function executeFetchUrl(
  args: FetchUrlArgs,
  context: ResearchClientContext = {},
): Promise<ResearchFetchClientResult> {
  const now = context.now ?? (() => Date.now());
  const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
  const maxChars = normalizeFetchMaxChars(args.maxChars);
  const transport = resolveResearchTransportTier(context);

  if (context.provider === "off") {
    return {
      ok: false,
      url: rawUrl,
      finalUrl: rawUrl,
      title: "",
      siteName: "",
      content: "",
      truncated: false,
      fetchedAt: now(),
      transport: "none",
      code: "SEARCH_DISABLED",
      error: "联网调研当前已关闭",
      hint: "请在设置中启用联网调研后再读取网页。",
    };
  }

  // Client-side SSRF precheck on every tier before any network I/O.
  const urlCheck = validatePublicResearchUrl(rawUrl);
  if (!urlCheck.ok) {
    return {
      ok: false,
      url: rawUrl,
      finalUrl: rawUrl,
      title: "",
      siteName: "",
      content: "",
      truncated: false,
      fetchedAt: now(),
      transport,
      code: "SSRF_BLOCKED",
      error: urlCheck.error,
    };
  }

  const validatedUrl = urlCheck.url;
  const siteName = extractSiteName(validatedUrl);
  const fetchImpl = resolveFetchFunction(context);
  if (!fetchImpl) {
    return {
      ok: false,
      url: validatedUrl,
      finalUrl: validatedUrl,
      title: "",
      siteName,
      content: "",
      truncated: false,
      fetchedAt: now(),
      transport,
      code: "NETWORK_ERROR",
      error: "当前运行环境缺少 HTTP Fetch 能力",
    };
  }

  const timeoutHandle = createRequestSignal(context.signal, context.timeoutMs);
  const jinaKey = getApiKeyForProvider("jina", context);

  try {
    // Tier 2: Authenticated Web -> Worker /api/research/fetch
    if (transport === "worker") {
      const endpointUrl = buildWorkerEndpointUrl(context.apiBaseUrl ?? "", "/api/research/fetch");
      const response = await fetchImpl(endpointUrl, {
        method: "POST",
        headers: buildWorkerHeaders(context),
        body: JSON.stringify({ url: validatedUrl, maxChars }),
        credentials: resolveWorkerCredentials(endpointUrl, context),
        redirect: "manual",
        signal: timeoutHandle.signal,
      });

      if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
        await cancelBodySafely(response.body);
        return {
          ok: false,
          url: validatedUrl,
          finalUrl: validatedUrl,
          title: "",
          siteName,
          content: "",
          truncated: false,
          fetchedAt: now(),
          transport,
          code: "SSRF_BLOCKED",
          error: "Worker 抓取接口重定向已被拦截",
        };
      }

      const { text: rawText } = await readResponseWithByteCap(
        response,
        response.ok ? RESEARCH_CLIENT_MAX_FETCH_BYTES : RESEARCH_CLIENT_MAX_ERROR_BYTES,
      );
      let parsed: unknown = null;
      try {
        parsed = rawText.length > 0 ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }

      if (!response.ok || !isPlainRecord(parsed) || parsed.ok !== true) {
        const rawErr =
          isPlainRecord(parsed) && typeof parsed.error === "string"
            ? parsed.error
            : rawText || `HTTP ${response.status}`;
        const errMsg = clampUtf16Safe(redactSecrets(rawErr, [context.authToken]), 240);
        const code: ResearchErrorCode =
          response.status === 401
            ? "AUTH_REQUIRED"
            : response.status === 403
              ? "SSRF_BLOCKED"
              : response.status === 415
                ? "UNSUPPORTED_CONTENT_TYPE"
                : response.status === 429
                  ? "RATE_LIMITED"
                  : response.status === 504
                    ? "TIMEOUT"
                    : "UPSTREAM_ERROR";
        return {
          ok: false,
          url: validatedUrl,
          finalUrl:
            isPlainRecord(parsed) && typeof parsed.finalUrl === "string"
              ? parsed.finalUrl
              : validatedUrl,
          title: "",
          siteName,
          content: "",
          truncated: false,
          fetchedAt: now(),
          transport,
          code,
          error: errMsg,
        };
      }

      const resolvedTitle =
        typeof parsed.title === "string" && parsed.title.trim().length > 0
          ? clampUtf16Safe(parsed.title.trim(), RESEARCH_CLIENT_MAX_TITLE_CHARS)
          : siteName;
      return {
        ok: true,
        url: typeof parsed.url === "string" ? parsed.url : validatedUrl,
        finalUrl: typeof parsed.finalUrl === "string" ? parsed.finalUrl : validatedUrl,
        title: resolvedTitle,
        siteName: typeof parsed.siteName === "string" ? parsed.siteName : siteName,
        content: typeof parsed.content === "string" ? parsed.content : "",
        truncated: parsed.truncated === true,
        fetchedAt: typeof parsed.fetchedAt === "number" ? parsed.fetchedAt : now(),
        transport,
      };
    }

    // Tier 1: Native shell direct fetch with symmetric `redirect: "manual"` SSRF hop loop
    if (transport === "native") {
      let currentUrl = new URL(validatedUrl);
      let hops = 0;
      let response: Response | null = null;

      while (true) {
        const hopResponse = await fetchImpl(currentUrl.toString(), {
          method: "GET",
          headers: {
            Accept:
              "text/html, text/markdown, text/plain, application/xhtml+xml, application/json, application/xml;q=0.9",
          },
          redirect: "manual",
          signal: timeoutHandle.signal,
        });

        if (hopResponse.type === "opaqueredirect") {
          await cancelBodySafely(hopResponse.body);
          return {
            ok: false,
            url: validatedUrl,
            finalUrl: currentUrl.toString(),
            title: "",
            siteName,
            content: "",
            truncated: false,
            fetchedAt: now(),
            transport,
            code: "SSRF_BLOCKED",
            error: "Opaque 重定向已被安全策略拦截",
          };
        }

        if (FOLLOWABLE_REDIRECT_STATUSES.has(hopResponse.status)) {
          await cancelBodySafely(hopResponse.body);
          if (hops >= RESEARCH_CLIENT_MAX_REDIRECT_HOPS) {
            return {
              ok: false,
              url: validatedUrl,
              finalUrl: currentUrl.toString(),
              title: "",
              siteName,
              content: "",
              truncated: false,
              fetchedAt: now(),
              transport,
              code: "SSRF_BLOCKED",
              error: `重定向次数过多（最多允许 ${RESEARCH_CLIENT_MAX_REDIRECT_HOPS} 跳）`,
            };
          }

          const rawLocation = hopResponse.headers.get("location");
          if (!rawLocation || rawLocation.trim().length === 0) {
            return {
              ok: false,
              url: validatedUrl,
              finalUrl: currentUrl.toString(),
              title: "",
              siteName,
              content: "",
              truncated: false,
              fetchedAt: now(),
              transport,
              code: "UPSTREAM_ERROR",
              error: "上游重定向缺少 Location 响应头",
            };
          }

          // Reject control characters in Location header before resolving.
          // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional SSRF defense
          if (/[\x00-\x1f\x7f]/.test(rawLocation)) {
            return {
              ok: false,
              url: validatedUrl,
              finalUrl: currentUrl.toString(),
              title: "",
              siteName,
              content: "",
              truncated: false,
              fetchedAt: now(),
              transport,
              code: "SSRF_BLOCKED",
              error: "重定向 Location 包含非法控制字符",
            };
          }

          let nextUrl: URL;
          try {
            nextUrl = new URL(rawLocation.trim(), currentUrl);
          } catch {
            return {
              ok: false,
              url: validatedUrl,
              finalUrl: currentUrl.toString(),
              title: "",
              siteName,
              content: "",
              truncated: false,
              fetchedAt: now(),
              transport,
              code: "SSRF_BLOCKED",
              error: "重定向 Location URL 格式非法",
            };
          }

          // Block https: -> http: protocol downgrade.
          if (currentUrl.protocol === "https:" && nextUrl.protocol === "http:") {
            return {
              ok: false,
              url: validatedUrl,
              finalUrl: nextUrl.href,
              title: "",
              siteName,
              content: "",
              truncated: false,
              fetchedAt: now(),
              transport,
              code: "SSRF_BLOCKED",
              error: "禁止从 HTTPS 降级重定向至 HTTP",
            };
          }

          const nextCheck = validatePublicResearchUrl(nextUrl.href);
          if (!nextCheck.ok) {
            return {
              ok: false,
              url: validatedUrl,
              finalUrl: nextUrl.href,
              title: "",
              siteName,
              content: "",
              truncated: false,
              fetchedAt: now(),
              transport,
              code: "SSRF_BLOCKED",
              error: `重定向目标被安全策略拦截: ${nextCheck.error}`,
            };
          }

          currentUrl = new URL(nextCheck.url);
          hops += 1;
          continue;
        }

        if (hopResponse.status >= 300 && hopResponse.status < 400) {
          await cancelBodySafely(hopResponse.body);
          return {
            ok: false,
            url: validatedUrl,
            finalUrl: currentUrl.toString(),
            title: "",
            siteName,
            content: "",
            truncated: false,
            fetchedAt: now(),
            transport,
            code: "SSRF_BLOCKED",
            error: `不支持的重定向状态码 HTTP ${hopResponse.status}`,
          };
        }

        response = hopResponse;
        break;
      }

      // Defense-in-depth: if an injected custom fetch silently followed redirects, re-check finalUrl.
      const reportedFinalUrl =
        response.url && response.url.length > 0
          ? response.url
          : response.headers.get("x-native-final-url") || currentUrl.toString();
      const finalCheck = validatePublicResearchUrl(reportedFinalUrl);
      if (!finalCheck.ok) {
        await cancelBodySafely(response.body);
        return {
          ok: false,
          url: validatedUrl,
          finalUrl: reportedFinalUrl,
          title: "",
          siteName,
          content: "",
          truncated: false,
          fetchedAt: now(),
          transport,
          code: "SSRF_BLOCKED",
          error: `重定向目标被安全策略拦截: ${finalCheck.error}`,
        };
      }
      if (currentUrl.protocol === "https:" && new URL(finalCheck.url).protocol === "http:") {
        await cancelBodySafely(response.body);
        return {
          ok: false,
          url: validatedUrl,
          finalUrl: finalCheck.url,
          title: "",
          siteName,
          content: "",
          truncated: false,
          fetchedAt: now(),
          transport,
          code: "SSRF_BLOCKED",
          error: "禁止从 HTTPS 降级重定向至 HTTP",
        };
      }

      if (!response.ok) {
        await cancelBodySafely(response.body);
        return {
          ok: false,
          url: validatedUrl,
          finalUrl: finalCheck.url,
          title: "",
          siteName: extractSiteName(finalCheck.url),
          content: "",
          truncated: false,
          fetchedAt: now(),
          transport,
          code: "UPSTREAM_ERROR",
          error: `网页读取失败 (HTTP ${response.status})`,
        };
      }

      const rawMime = response.headers.get("content-type") ?? "";
      const mediaType = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
      if (mediaType.length > 0 && !ALLOWED_DIRECT_FETCH_MIMES.has(mediaType)) {
        await cancelBodySafely(response.body);
        return {
          ok: false,
          url: validatedUrl,
          finalUrl: finalCheck.url,
          title: "",
          siteName: extractSiteName(finalCheck.url),
          content: "",
          truncated: false,
          fetchedAt: now(),
          transport,
          code: "UNSUPPORTED_CONTENT_TYPE",
          error: `不支持的内容类型: ${mediaType}`,
        };
      }

      const { text: rawBody, truncated: byteTruncated } = await readResponseWithByteCap(
        response,
        RESEARCH_CLIENT_MAX_FETCH_BYTES,
      );
      const finalSiteName = extractSiteName(finalCheck.url);

      if (mediaType === "text/html" || mediaType === "application/xhtml+xml" || mediaType === "") {
        const converted = htmlToMarkdown(rawBody, { baseUrl: finalCheck.url, maxChars });
        return {
          ok: true,
          url: validatedUrl,
          finalUrl: finalCheck.url,
          title: clampUtf16Safe(converted.title || finalSiteName, RESEARCH_CLIENT_MAX_TITLE_CHARS),
          siteName: finalSiteName,
          content: converted.markdown,
          truncated: byteTruncated || converted.truncated,
          fetchedAt: now(),
          transport,
        };
      }

      const cleaned = rawBody.replace(/\r\n?/g, "\n").trim();
      const charTruncated = cleaned.length > maxChars;
      return {
        ok: true,
        url: validatedUrl,
        finalUrl: finalCheck.url,
        title: clampUtf16Safe(finalSiteName, RESEARCH_CLIENT_MAX_TITLE_CHARS),
        siteName: finalSiteName,
        content: charTruncated ? clampUtf16Safe(cleaned, maxChars) : cleaned,
        truncated: byteTruncated || charTruncated,
        fetchedAt: now(),
        transport,
      };
    }

    // Tier 3: Pure Offline Web -> keyless Jina Reader (CORS-friendly)
    const readerUrl = `${JINA_READER_BASE}${validatedUrl}`;
    const readerHeaders: Record<string, string> = {
      Accept: "text/plain",
      "X-Retain-Images": "none",
    };
    if (jinaKey && jinaKey.length > 0) {
      readerHeaders.Authorization = `Bearer ${jinaKey}`;
    }

    const response = await fetchImpl(readerUrl, {
      method: "GET",
      headers: readerHeaders,
      redirect: "manual",
      signal: timeoutHandle.signal,
    });

    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await cancelBodySafely(response.body);
      return {
        ok: false,
        url: validatedUrl,
        finalUrl: validatedUrl,
        title: "",
        siteName,
        content: "",
        truncated: false,
        fetchedAt: now(),
        transport,
        code: "SSRF_BLOCKED",
        error: "Jina Reader 重定向已被安全策略拦截",
      };
    }

    if (!response.ok) {
      await cancelBodySafely(response.body);
      return {
        ok: false,
        url: validatedUrl,
        finalUrl: validatedUrl,
        title: "",
        siteName,
        content: "",
        truncated: false,
        fetchedAt: now(),
        transport,
        code: response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
        error: `Jina Reader 返回 HTTP ${response.status}`,
        hint: CORS_HINT_MESSAGE,
      };
    }

    const { text: readerBody, truncated: byteTruncated } = await readResponseWithByteCap(
      response,
      RESEARCH_CLIENT_MAX_FETCH_BYTES,
    );
    const normalizedText = readerBody.replace(/\r\n?/g, "\n").trim();
    const titleMatch = normalizedText.match(/^Title:\s*(.+)$/m);
    const extractedTitle = titleMatch?.[1]?.trim() || siteName;
    const charTruncated = normalizedText.length > maxChars;

    return {
      ok: true,
      url: validatedUrl,
      finalUrl: validatedUrl,
      title: clampUtf16Safe(extractedTitle, RESEARCH_CLIENT_MAX_TITLE_CHARS),
      siteName,
      content: charTruncated ? clampUtf16Safe(normalizedText, maxChars) : normalizedText,
      truncated: byteTruncated || charTruncated,
      fetchedAt: now(),
      transport,
    };
  } catch (err) {
    // Check caller abort FIRST, then internal timeout BEFORE generic AbortError classification
    // (native/custom bridges may throw AbortError when AbortSignal.timeout fires).
    if (context.signal?.aborted) {
      return {
        ok: false,
        url: validatedUrl,
        finalUrl: validatedUrl,
        title: "",
        siteName,
        content: "",
        truncated: false,
        fetchedAt: now(),
        transport,
        code: "ABORTED",
        error: "网页读取已取消",
      };
    }
    if (timeoutHandle.isTimedOut()) {
      return {
        ok: false,
        url: validatedUrl,
        finalUrl: validatedUrl,
        title: "",
        siteName,
        content: "",
        truncated: false,
        fetchedAt: now(),
        transport,
        code: "TIMEOUT",
        error: "网页读取超时",
      };
    }
    const abortKind = isAbortOrTimeoutError(err, context.signal);
    if (abortKind === "aborted") {
      return {
        ok: false,
        url: validatedUrl,
        finalUrl: validatedUrl,
        title: "",
        siteName,
        content: "",
        truncated: false,
        fetchedAt: now(),
        transport,
        code: "ABORTED",
        error: "网页读取已取消",
      };
    }
    if (abortKind === "timeout") {
      return {
        ok: false,
        url: validatedUrl,
        finalUrl: validatedUrl,
        title: "",
        siteName,
        content: "",
        truncated: false,
        fetchedAt: now(),
        transport,
        code: "TIMEOUT",
        error: "网页读取超时",
      };
    }
    if (transport === "web_direct" && isLikelyBrowserCorsOrFetchFailure(err)) {
      return {
        ok: false,
        url: validatedUrl,
        finalUrl: validatedUrl,
        title: "",
        siteName,
        content: "",
        truncated: false,
        fetchedAt: now(),
        transport,
        code: "WEB_CORS_REQUIRES_CLOUD_OR_DESKTOP",
        error: "纯离线 Web 模式直连网页读取被 CORS 阻断",
        hint: CORS_HINT_MESSAGE,
      };
    }
    return {
      ok: false,
      url: validatedUrl,
      finalUrl: validatedUrl,
      title: "",
      siteName,
      content: "",
      truncated: false,
      fetchedAt: now(),
      transport,
      code: "NETWORK_ERROR",
      error: clampUtf16Safe(
        redactSecrets(err instanceof Error ? err.message : String(err), [
          jinaKey,
          context.authToken,
        ]),
        240,
      ),
    };
  } finally {
    timeoutHandle.cleanup();
  }
}

/**
 * Connectivity check used by Settings -> Research "测试搜索" button.
 * Returns latency in ms and normalized result count without throwing.
 */
export async function testResearchProviderConnection(
  context: ResearchClientContext & { readonly query?: string } = {},
): Promise<ResearchProviderTestResult> {
  const now = context.now ?? (() => Date.now());
  const startedAt = now();
  const res = await executeWebSearch(
    {
      query: context.query?.trim() || "Cloudflare Workers",
      maxResults: 2,
      recency: "any",
    },
    context,
  );
  const latencyMs = Math.max(0, now() - startedAt);

  if (!res.ok) {
    return {
      ok: false,
      provider: res.provider,
      transport: res.transport,
      latencyMs,
      resultCount: 0,
      ...(res.code ? { code: res.code } : {}),
      message: res.error ?? "搜索连接测试失败",
      ...(res.hint ? { hint: res.hint } : {}),
    };
  }

  if (res.useProviderNativeWebSearch) {
    return {
      ok: true,
      provider: res.provider,
      transport: res.transport,
      latencyMs,
      resultCount: 0,
      useProviderNativeWebSearch: true,
      message: "已就绪：将使用当前模型内置联网能力（免独立搜索 Key）",
    };
  }

  return {
    ok: true,
    provider: res.provider,
    transport: res.transport,
    latencyMs,
    resultCount: res.results.length,
    message: `连接成功（${res.provider}，返回 ${res.results.length} 条结果，耗时 ${latencyMs}ms）`,
  };
}

/**
 * Wraps fetched webpage content inside `<external_web_content>` isolation tags using
 * `@adhd-brainstorm/shared`'s `wrapExternalWebContentForPrompt`.
 */
export function formatFetchResultForPrompt(result: ResearchFetchResult): string {
  if (!result.ok) {
    const reason = result.error ?? "Fetch failed";
    const hint = result.hint ? ` (${result.hint})` : "";
    return wrapExternalWebContentForPrompt(
      `[FETCH_ERROR] ${reason}${hint}`,
      result.finalUrl || result.url,
      result.title || undefined,
    );
  }
  const suffix = result.truncated ? "\n\n[Note: content truncated to fit budget]" : "";
  return wrapExternalWebContentForPrompt(
    `${result.content}${suffix}`,
    result.finalUrl || result.url,
    result.title || result.siteName || undefined,
  );
}

/**
 * Wraps normalized web search results inside `<external_web_content>` isolation tags so
 * untrusted snippets/titles can never inject prompt control tags.
 */
export function formatSearchResultsForPrompt(
  query: string,
  results: readonly ResearchSearchResultItem[],
): string {
  if (results.length === 0) {
    return wrapExternalWebContentForPrompt(
      `No public web results found for query: ${query}`,
      `search://${encodeURIComponent(query)}`,
      "Web Search Results",
    );
  }
  const lines = results.map((item, idx) => {
    const published = item.publishedAt ? ` | ${item.publishedAt}` : "";
    const snippet = item.snippet ? `\n   ${item.snippet}` : "";
    return `${idx + 1}. ${item.title} (${item.siteName}${published})\n   URL: ${item.url}${snippet}`;
  });
  return wrapExternalWebContentForPrompt(
    lines.join("\n\n"),
    `search://${encodeURIComponent(query)}`,
    `Search: ${query}`,
  );
}
