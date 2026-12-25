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
  /** Request timeout in ms (defaults to 15_000). */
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
export const RESEARCH_CLIENT_MAX_FETCH_BYTES = 512 * 1024;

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

const AUTO_PROVIDER_PRIORITY_WEB_DIRECT: readonly ConcreteSearchProviderId[] = [
  "tavily",
  "serper",
  "jina",
  "exa",
  "brave",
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

function redactSecrets(message: string, secrets: readonly (string | null | undefined)[]): string {
  let cleaned = message;
  for (const secret of secrets) {
    if (!secret) {
      continue;
    }
    const trimmed = secret.trim();
    if (trimmed.length === 0) {
      continue;
    }
    cleaned = cleaned.split(trimmed).join("[REDACTED]");
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      cleaned = cleaned.split(encoded).join("[REDACTED]");
    }
  }
  return cleaned;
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
    if (err.name === "TimeoutError") return "timeout";
    if (err.name === "AbortError") return "aborted";
  }
  if (err instanceof Error) {
    if (err.name === "TimeoutError") return "timeout";
    if (err.name === "AbortError") return "aborted";
  }
  return null;
}

function createRequestSignal(parentSignal: AbortSignal | undefined, timeoutMs: number) {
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
 * (which prioritizes configured BYOK keys, then model-native web search, then keyless Jina).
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

  // "auto" mode: prefer configured BYOK keys first (favoring CORS-friendly keys in web_direct).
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

  // No BYOK search key configured: prefer model-native web search when supported.
  if (context.supportsProviderNativeWebSearch === true) {
    return {
      provider: "provider_native",
      apiKey: null,
      useProviderNativeWebSearch: true,
    };
  }

  // Otherwise fall back to keyless Jina search.
  return {
    provider: "jina",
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
      title: clampUtf16Safe(title, 200),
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
  const maxResults = Math.min(
    RESEARCH_CLIENT_MAX_RESULTS_CAP,
    Math.max(1, Math.floor(args.maxResults ?? RESEARCH_CLIENT_DEFAULT_MAX_RESULTS)),
  );
  const recency: ResearchRecency = args.recency ?? "any";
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

  if (concreteProvider !== "jina" && (!apiKey || apiKey.length === 0)) {
    return {
      ok: false,
      provider: concreteProvider,
      transport,
      query,
      results: [],
      fetchedAt: now(),
      code: "API_KEY_REQUIRED",
      error: `搜索源 ${concreteProvider} 需要先配置 API Key`,
      hint: "请在设置中填写对应搜索源的 API Key，或切换为自动/模型内置联网模式。",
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

  const timeoutHandle = createRequestSignal(
    context.signal,
    context.timeoutMs ?? RESEARCH_CLIENT_DEFAULT_TIMEOUT_MS,
  );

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
        signal: timeoutHandle.signal,
      });

      const rawBody = await response.text();
      let parsed: unknown = null;
      try {
        parsed = rawBody.length > 0 ? JSON.parse(rawBody) : null;
      } catch {
        parsed = null;
      }

      if (!response.ok) {
        const errMsg =
          isPlainRecord(parsed) && typeof parsed.error === "string"
            ? redactSecrets(parsed.error, [apiKey, context.authToken])
            : `HTTP ${response.status}`;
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
          error: errMsg,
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
      signal: timeoutHandle.signal,
    });

    if (!response.ok) {
      const errText = redactSecrets((await response.text()).slice(0, 240), [apiKey]);
      return {
        ok: false,
        provider: concreteProvider,
        transport,
        query,
        results: [],
        fetchedAt: now(),
        code:
          response.status === 401 || response.status === 403
            ? "AUTH_REQUIRED"
            : response.status === 429
              ? "RATE_LIMITED"
              : "UPSTREAM_ERROR",
        error:
          errText.length > 0
            ? `${concreteProvider} HTTP ${response.status}: ${errText}`
            : `${concreteProvider} HTTP ${response.status}`,
      };
    }

    const payload: unknown = await response.json();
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
    if (abortKind === "timeout" || timeoutHandle.isTimedOut()) {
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
      error: rawMsg || "搜索网络请求失败",
    };
  } finally {
    timeoutHandle.cleanup();
  }
}

/**
 * Fetches a public webpage and extracts clean Markdown across all 3 adaptive transport tiers:
 * - Native (`hasNativeHttp`): client SSRF precheck + direct `httpFetch` + `htmlToMarkdown`;
 * - Authenticated Web: Worker `/api/research/fetch` (6-gate SSRF proxy + edge HTML->MD);
 * - Pure Offline Web: keyless Jina Reader (`https://r.jina.ai/<url>`) with structured CORS fallback.
 */
export async function executeFetchUrl(
  args: FetchUrlArgs,
  context: ResearchClientContext = {},
): Promise<ResearchFetchClientResult> {
  const now = context.now ?? (() => Date.now());
  const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
  const maxChars = Math.min(
    RESEARCH_CLIENT_MAX_FETCH_CHARS,
    Math.max(256, Math.floor(args.maxChars ?? RESEARCH_CLIENT_DEFAULT_FETCH_MAX_CHARS)),
  );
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

  const timeoutHandle = createRequestSignal(
    context.signal,
    context.timeoutMs ?? RESEARCH_CLIENT_DEFAULT_TIMEOUT_MS,
  );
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
        signal: timeoutHandle.signal,
      });

      const rawText = await response.text();
      let parsed: unknown = null;
      try {
        parsed = rawText.length > 0 ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }

      if (!response.ok || !isPlainRecord(parsed) || parsed.ok !== true) {
        const errMsg =
          isPlainRecord(parsed) && typeof parsed.error === "string"
            ? redactSecrets(parsed.error, [context.authToken])
            : `HTTP ${response.status}`;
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

      return {
        ok: true,
        url: typeof parsed.url === "string" ? parsed.url : validatedUrl,
        finalUrl: typeof parsed.finalUrl === "string" ? parsed.finalUrl : validatedUrl,
        title: typeof parsed.title === "string" ? parsed.title : siteName,
        siteName: typeof parsed.siteName === "string" ? parsed.siteName : siteName,
        content: typeof parsed.content === "string" ? parsed.content : "",
        truncated: parsed.truncated === true,
        fetchedAt: typeof parsed.fetchedAt === "number" ? parsed.fetchedAt : now(),
        transport,
      };
    }

    // Tier 1: Native shell direct fetch + client-side htmlToMarkdown
    if (transport === "native") {
      const response = await fetchImpl(validatedUrl, {
        method: "GET",
        headers: {
          Accept:
            "text/html, text/markdown, text/plain, application/xhtml+xml, application/json, application/xml;q=0.9",
        },
        signal: timeoutHandle.signal,
      });

      const finalUrl = response.url && response.url.length > 0 ? response.url : validatedUrl;
      const finalCheck = validatePublicResearchUrl(finalUrl);
      if (!finalCheck.ok) {
        return {
          ok: false,
          url: validatedUrl,
          finalUrl,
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

      if (!response.ok) {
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
          title: converted.title || finalSiteName,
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
        title: finalSiteName,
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
      signal: timeoutHandle.signal,
    });

    if (!response.ok) {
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
      title: clampUtf16Safe(extractedTitle, 200),
      siteName,
      content: charTruncated ? clampUtf16Safe(normalizedText, maxChars) : normalizedText,
      truncated: byteTruncated || charTruncated,
      fetchedAt: now(),
      transport,
    };
  } catch (err) {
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
    if (abortKind === "timeout" || timeoutHandle.isTimedOut()) {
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
      error: redactSecrets(err instanceof Error ? err.message : String(err), [
        jinaKey,
        context.authToken,
      ]),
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
