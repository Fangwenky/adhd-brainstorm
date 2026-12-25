import type {
  AdapterRuntimeContext,
  PlatformBridge,
  StreamChunk,
  StreamErrorCode,
} from "@adhd-brainstorm/shared";
import { getPlatformBridge, isNativeRuntime } from "../../platform/index.js";

export const DEFAULT_WORKER_PROXY_PATH = "/api/proxy/stream";

export const PROXY_AUTH_REQUIRED_ERROR_MESSAGE =
  "云端代理需要先登录账号（或该接口不支持浏览器直连 CORS）";

export const DIRECT_CORS_FAILED_ERROR_MESSAGE =
  "浏览器直连失败（多为接口未开放 CORS），请开启「经由我的 Worker 代理」或检查 URL";

export const LOCAL_MODEL_UNREACHABLE_ERROR_MESSAGE =
  "无法连接到本地模型服务，请确认服务已启动并检查 URL";

export const PROXY_UNREACHABLE_ERROR_MESSAGE = "云端代理连接失败，请检查网络或代理地址配置";

export const NATIVE_PROXY_UNCONNECTED_ERROR_MESSAGE =
  "未连接云端服务，无法使用 Worker 代理（请先连接云端或关闭「经由我的 Worker 代理」使用原生直连）";

function stripTrailingDotsAndBrackets(hostname: string): string {
  let clean = hostname.trim().toLowerCase();
  if (clean.startsWith("[") && clean.endsWith("]")) {
    clean = clean.slice(1, -1);
  }
  return clean.replace(/\.+$/, "");
}

function parseDottedIpv4Octets(host: string): readonly [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0];
}

/**
 * Returns `true` when `hostname` refers to a loopback address (`localhost`, `*.localhost`,
 * `127.*`, `0.0.0.0`, `::1`, `[::1]`).
 */
export function isLoopbackHostname(hostname: string): boolean {
  const host = stripTrailingDotsAndBrackets(hostname);
  if (host.length === 0) {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0") {
    return true;
  }
  if (host.startsWith("::ffff:")) {
    const tail = host.slice("::ffff:".length);
    if (tail === "7f00:1" || tail === "0:0" || isLoopbackHostname(tail)) {
      return true;
    }
  }
  const ipv4 = parseDottedIpv4Octets(host);
  if (ipv4) {
    return ipv4[0] === 127 || (ipv4[0] === 0 && ipv4[1] === 0 && ipv4[2] === 0 && ipv4[3] === 0);
  }
  return false;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = stripTrailingDotsAndBrackets(hostname);
  if (host.length === 0) {
    return true;
  }
  if (
    isLoopbackHostname(host) ||
    host === "::" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  if (host.includes(":")) {
    // Reject IPv6 loopback/unspecified, ULA (fc00::/7), link-local (fe80::/10), and mapped private IPv4.
    if (host.startsWith("::ffff:")) {
      const tail = host.slice("::ffff:".length);
      if (tail.includes(".")) {
        return isPrivateOrLocalHostname(tail);
      }
      return true;
    }
    if (
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb")
    ) {
      return true;
    }
    return false;
  }
  const ipv4 = parseDottedIpv4Octets(host);
  if (ipv4) {
    const [a, b] = ipv4;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
    return false;
  }
  // Single-label hostnames (e.g. intranet, ollama) cannot be reached via public Worker proxy.
  return !host.includes(".");
}

/**
 * Returns `true` ONLY for public remote `https://` URLs eligible for Worker `/api/proxy/stream`
 * fallback (strictly excluding `http://`, loopback, RFC1918/link-local IPs, `::1`, and `*.local`).
 */
export function isRemoteHttpsProxyEligible(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") {
    return false;
  }
  return !isPrivateOrLocalHostname(parsed.hostname);
}

/**
 * Determines the recommended default `useProxy` toggle state for a new model profile:
 * - Requires cloud proxy availability (same-origin Worker deployment OR configured API base URL).
 * - Defaults `true` for remote `https://` endpoints, and `false` for loopback/local endpoints.
 */
export function shouldDefaultUseProxyForUrl(
  rawBaseUrl: string,
  cloudProxyAvailable: boolean,
): boolean {
  if (isNativeRuntime()) {
    return false;
  }
  if (!cloudProxyAvailable) {
    return false;
  }
  const trimmed = rawBaseUrl.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return isRemoteHttpsProxyEligible(trimmed);
}

function isAbortError(err: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

function isRawBrowserFetchFailureMessage(lowerMessage: string): boolean {
  return (
    lowerMessage === "failed to fetch" ||
    lowerMessage.includes("failed to fetch") ||
    lowerMessage === "load failed" ||
    lowerMessage.includes("load failed") ||
    lowerMessage.includes("networkerror when attempting to fetch") ||
    lowerMessage.includes("fetch failed")
  );
}

function isExplicitCorsMessage(lowerMessage: string): boolean {
  return (
    lowerMessage.includes("cors") ||
    lowerMessage.includes("cross-origin") ||
    lowerMessage.includes("access-control-allow-origin")
  );
}

export interface ProxyStreamEnvelope {
  readonly targetUrl: string;
  readonly method: "POST";
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export interface AdapterFetchOptions {
  readonly targetUrl: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
  readonly runtime: AdapterRuntimeContext;
  readonly signal: AbortSignal;
  readonly secretsToRedact: readonly (string | null | undefined)[];
}

export function normalizeBaseUrl(rawUrl: string | undefined, fallback: string): string {
  const candidate = rawUrl && rawUrl.trim().length > 0 ? rawUrl.trim() : fallback;
  return candidate.replace(/\/+$/, "");
}

/**
 * Coerces a provider-reported token count into a safe non-negative integer, returning `undefined`
 * for `NaN`, `Infinity`, negative numbers, or non-number values so invalid telemetry can NEVER
 * poison `/api/sync/push` validation.
 */
export function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value) + 0
    : undefined;
}

/**
 * Coerces a numeric limit (e.g. `maxTokens`) into a safe positive finite integer (`>= 1`),
 * returning `undefined` for `0`, negative numbers, `NaN`, `Infinity`, or non-numbers.
 */
export function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;
}

/**
 * Redacts all known API secrets (raw, trimmed, and URL-encoded forms) from error messages so user
 * keys can NEVER leak into logs, UI errors, or thrown exceptions.
 */
export function sanitizeErrorMessage(
  message: string,
  secrets: readonly (string | null | undefined)[],
): string {
  let sanitized = message;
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

  // Redact longest tokens first so padded or URL-encoded forms never leave fragments behind.
  const ordered = Array.from(variants).sort((a, b) => b.length - a.length);
  for (const token of ordered) {
    sanitized = sanitized.split(token).join("[REDACTED]");
  }
  return sanitized;
}

export function mapHttpStatusToStreamError(
  status: number,
  rawDetail: string,
  secrets: readonly (string | null | undefined)[],
): Extract<StreamChunk, { type: "error" }> {
  const detail = sanitizeErrorMessage(rawDetail.trim(), secrets);
  let code: StreamErrorCode;
  let retryable: boolean;

  if (status === 401 || status === 403) {
    code = "AUTH_FAILED";
    retryable = false;
  } else if (status === 429) {
    code = "RATE_LIMITED";
    retryable = true;
  } else if (status === 408 || status >= 500) {
    code = "PROVIDER_ERROR";
    retryable = true;
  } else {
    code = "PROVIDER_ERROR";
    retryable = false;
  }

  return {
    type: "error",
    code,
    message: detail.length > 0 ? `HTTP ${status}: ${detail}` : `HTTP ${status} error from provider`,
    retryable,
  };
}

export function mapThrownErrorToStreamError(
  err: unknown,
  signal: AbortSignal,
  secrets: readonly (string | null | undefined)[],
): Extract<StreamChunk, { type: "error" }> {
  if (isAbortError(err, signal)) {
    return {
      type: "error",
      code: "ABORTED",
      message: "Stream aborted.",
      retryable: false,
    };
  }

  const rawMessage = err instanceof Error ? err.message : String(err);
  const sanitized = sanitizeErrorMessage(rawMessage, secrets);
  const lower = sanitized.toLowerCase();

  if (isExplicitCorsMessage(lower)) {
    return {
      type: "error",
      code: "CORS_BLOCKED",
      message: sanitized || DIRECT_CORS_FAILED_ERROR_MESSAGE,
      retryable: false,
    };
  }

  if (isRawBrowserFetchFailureMessage(lower)) {
    return {
      type: "error",
      code: "NETWORK_ERROR",
      message: DIRECT_CORS_FAILED_ERROR_MESSAGE,
      retryable: true,
    };
  }

  return {
    type: "error",
    code: "NETWORK_ERROR",
    message: sanitized || "Network error during model stream.",
    retryable: true,
  };
}

function buildDirectFetchFailureChunk(
  err: unknown,
  targetUrl: string,
  secrets: readonly (string | null | undefined)[],
): Extract<StreamChunk, { type: "error" }> {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const sanitized = sanitizeErrorMessage(rawMessage, secrets);
  const lower = sanitized.toLowerCase();
  const explicitCors = isExplicitCorsMessage(lower);

  let isLocalOrNonHttpsTarget = false;
  try {
    const parsed = new URL(targetUrl);
    isLocalOrNonHttpsTarget =
      parsed.protocol !== "https:" || isPrivateOrLocalHostname(parsed.hostname);
  } catch {
    isLocalOrNonHttpsTarget = false;
  }

  if (isLocalOrNonHttpsTarget && !explicitCors) {
    return {
      type: "error",
      code: "NETWORK_ERROR",
      message: LOCAL_MODEL_UNREACHABLE_ERROR_MESSAGE,
      retryable: true,
    };
  }

  if (isNativeRuntime() && !explicitCors) {
    return {
      type: "error",
      code: "NETWORK_ERROR",
      message: sanitized || "原生网络请求失败，请检查网络或服务地址",
      retryable: true,
    };
  }

  return {
    type: "error",
    code: explicitCors ? "CORS_BLOCKED" : "NETWORK_ERROR",
    message: DIRECT_CORS_FAILED_ERROR_MESSAGE,
    retryable: !explicitCors,
  };
}

async function fetchViaWorkerProxy(
  proxyUrl: string,
  options: AdapterFetchOptions,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const { targetUrl, headers, body, runtime, signal } = options;
  const proxyHeaders: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const trimmedAuthToken = runtime.authToken?.trim() ?? "";
  if (trimmedAuthToken.length > 0) {
    proxyHeaders.Authorization = `Bearer ${trimmedAuthToken}`;
  }
  const envelope: ProxyStreamEnvelope = {
    targetUrl,
    method: "POST",
    headers,
    body,
  };
  const crossOriginProxy = isCrossOriginProxyUrl(proxyUrl);
  return fetchImpl(proxyUrl, {
    method: "POST",
    headers: proxyHeaders,
    body: JSON.stringify(envelope),
    credentials: trimmedAuthToken.length > 0 || crossOriginProxy ? "omit" : "include",
    signal,
  });
}

const MAX_ERROR_BODY_CHARS = 500;

function truncateErrorBody(text: string, maxChars = MAX_ERROR_BODY_CHARS): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

function isCrossOriginProxyUrl(proxyUrl: string): boolean {
  if (proxyUrl.startsWith("/") && !proxyUrl.startsWith("//")) {
    return false;
  }
  if (
    typeof window === "undefined" ||
    typeof window.location?.origin !== "string" ||
    window.location.origin === "null" ||
    window.location.origin.trim().length === 0
  ) {
    return /^https?:\/\//i.test(proxyUrl) || proxyUrl.startsWith("//");
  }
  try {
    return new URL(proxyUrl, window.location.origin).origin !== window.location.origin;
  } catch {
    return false;
  }
}

export function resolveProxyUrl(
  runtime: AdapterRuntimeContext,
  useProxyOverride?: boolean,
): string | null {
  const shouldUseProxy =
    useProxyOverride !== undefined ? useProxyOverride : runtime.profile.config.useProxy === true;
  if (!shouldUseProxy) {
    return null;
  }
  if (typeof runtime.proxyUrl === "string" && runtime.proxyUrl.trim().length > 0) {
    return runtime.proxyUrl.trim();
  }
  if (isNativeRuntime()) {
    return null;
  }
  return DEFAULT_WORKER_PROXY_PATH;
}

interface SafeErrorBodyInfo {
  readonly detail: string;
  readonly isJsonObject: boolean;
  readonly isWorkerUnauthorized: boolean;
}

async function readSafeErrorBodyInfo(
  response: Response,
  secrets: readonly (string | null | undefined)[],
): Promise<SafeErrorBodyInfo> {
  try {
    const raw = await response.text();
    const trimmedRaw = raw.trim();
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const keys = Object.keys(rec);
        const isWorkerUnauthorized = keys.length === 1 && rec.error === "Unauthorized";
        const nestedError = rec.error;
        if (typeof nestedError === "string" && nestedError.trim().length > 0) {
          return {
            detail: truncateErrorBody(sanitizeErrorMessage(nestedError, secrets)),
            isJsonObject: true,
            isWorkerUnauthorized,
          };
        }
        if (
          typeof nestedError === "object" &&
          nestedError !== null &&
          typeof (nestedError as Record<string, unknown>).message === "string"
        ) {
          return {
            detail: truncateErrorBody(
              sanitizeErrorMessage(
                String((nestedError as Record<string, unknown>).message),
                secrets,
              ),
            ),
            isJsonObject: true,
            isWorkerUnauthorized: false,
          };
        }
        if (typeof rec.message === "string" && rec.message.trim().length > 0) {
          return {
            detail: truncateErrorBody(sanitizeErrorMessage(rec.message, secrets)),
            isJsonObject: true,
            isWorkerUnauthorized: false,
          };
        }
        return {
          detail: truncateErrorBody(sanitizeErrorMessage(raw, secrets)),
          isJsonObject: true,
          isWorkerUnauthorized: false,
        };
      }
    } catch {
      // Plain text error body
    }
    // Sanitize secrets FIRST, then truncate, so keys straddling the 500-char boundary never leak.
    return {
      detail: truncateErrorBody(sanitizeErrorMessage(raw, secrets)),
      isJsonObject: false,
      isWorkerUnauthorized: trimmedRaw.length === 0 || trimmedRaw === "Unauthorized",
    };
  } catch {
    return {
      detail: "",
      isJsonObject: false,
      isWorkerUnauthorized: true,
    };
  }
}

export async function readSafeErrorBody(
  response: Response,
  secrets: readonly (string | null | undefined)[],
): Promise<string> {
  const { detail } = await readSafeErrorBodyInfo(response, secrets);
  return detail;
}

export type StreamingFetchResult =
  | { readonly ok: true; readonly response: Response; readonly usedProxy: boolean }
  | {
      readonly ok: false;
      readonly errorChunk: Extract<StreamChunk, { type: "error" }>;
      readonly httpStatus?: number;
      readonly usedProxy?: boolean;
    };

function normalizeHeadersRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) {
    return out;
  }
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      out[key] = value;
    }
  }
  return out;
}

function buildSafeResponseHeaders(
  rawHeaders: Readonly<Record<string, string>> | undefined,
): Headers {
  const headers = new Headers();
  if (!rawHeaders) {
    return headers;
  }
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (typeof key !== "string" || typeof value !== "string") {
      continue;
    }
    try {
      headers.append(key, value);
    } catch {
      // Ignore invalid/malformed header names or values from upstream responses.
    }
  }
  return headers;
}

function isNullBodyHttpStatus(status: number): boolean {
  return status === 101 || status === 204 || status === 205 || status === 304;
}

/**
 * Adapts `PlatformBridge.streamHttp` (Rust `reqwest` + Tauri `Channel`) into a standard streaming
 * Web `Response` (`ReadableStream<Uint8Array>`) so native BYOK model calls bypass WebView CORS
 * while keeping incremental SSE streaming and `AbortController` cancellation intact.
 */
export function executeNativeStreamHttpAsResponse(
  url: string,
  init: RequestInit,
  bridge: PlatformBridge = getPlatformBridge(),
): Promise<Response> {
  return new Promise<Response>((resolveResponse, rejectResponse) => {
    const internalAbort = new AbortController();
    const externalSignal = init.signal;

    const forwardAbort = () => {
      internalAbort.abort(externalSignal?.reason);
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        internalAbort.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener("abort", forwardAbort, { once: true });
      }
    }

    let responseResolved = false;
    let streamClosed = false;
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const earlyChunks: Uint8Array[] = [];

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        while (earlyChunks.length > 0) {
          const next = earlyChunks.shift();
          if (next) {
            controller.enqueue(next);
          }
        }
        if (streamClosed) {
          try {
            controller.close();
          } catch {
            // Already closed
          }
        }
      },
      cancel() {
        streamClosed = true;
        internalAbort.abort();
      },
    });

    const cleanupExternalAbort = () => {
      externalSignal?.removeEventListener("abort", forwardAbort);
    };

    const closeStreamSafely = () => {
      if (streamClosed) {
        return;
      }
      streamClosed = true;
      try {
        streamController?.close();
      } catch {
        // Already closed
      }
    };

    const errorStreamSafely = (error: Error) => {
      if (streamClosed) {
        return;
      }
      streamClosed = true;
      try {
        streamController?.error(error);
      } catch {
        // Already errored
      }
    };

    const method = (init.method ?? "POST").toUpperCase();
    const headers = normalizeHeadersRecord(init.headers);
    if (bridge.isNative && (init.redirect === "manual" || init.redirect === "follow")) {
      for (const existingKey of Object.keys(headers)) {
        if (existingKey.toLowerCase() === "x-ab-redirect-policy") {
          delete headers[existingKey];
        }
      }
      headers["x-ab-redirect-policy"] = init.redirect;
    }
    const body = typeof init.body === "string" ? init.body : undefined;

    const streamRequest = {
      url,
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      ...(init.redirect ? { redirect: init.redirect } : {}),
      signal: internalAbort.signal,
    };

    void bridge
      .streamHttp(streamRequest, {
        onMeta(meta) {
          if (responseResolved) return;
          const status = meta.status >= 200 && meta.status <= 599 ? meta.status : 500;
          const nullBody = isNullBodyHttpStatus(status);
          const safeHeaders = buildSafeResponseHeaders(meta.headers);
          const metaWithFinalUrl = meta as typeof meta & { readonly finalUrl?: string };
          const resolvedFinalUrl =
            typeof metaWithFinalUrl.finalUrl === "string" &&
            metaWithFinalUrl.finalUrl.trim().length > 0
              ? metaWithFinalUrl.finalUrl.trim()
              : typeof meta.headers["x-native-final-url"] === "string" &&
                  meta.headers["x-native-final-url"].trim().length > 0
                ? meta.headers["x-native-final-url"].trim()
                : url;
          let response: Response;
          try {
            try {
              safeHeaders.set("x-native-final-url", resolvedFinalUrl);
            } catch {
              // Ignore non-header-safe characters while still exposing response.url.
            }
            response = new Response(nullBody ? null : stream, {
              status,
              headers: safeHeaders,
            });
            Object.defineProperty(response, "url", {
              value: resolvedFinalUrl,
              configurable: true,
            });
          } catch (err) {
            cleanupExternalAbort();
            const error = err instanceof Error ? err : new Error(String(err));
            errorStreamSafely(error);
            internalAbort.abort();
            responseResolved = true;
            rejectResponse(error);
            return;
          }
          if (nullBody) {
            closeStreamSafely();
          }
          responseResolved = true;
          resolveResponse(response);
        },
        onChunk(chunk) {
          if (streamClosed) return;
          if (streamController) {
            try {
              streamController.enqueue(chunk);
            } catch {
              // Stream already closed/errored
            }
          } else {
            earlyChunks.push(chunk);
          }
        },
        onDone() {
          cleanupExternalAbort();
          if (!responseResolved) {
            try {
              const response = new Response(stream, { status: 200 });
              responseResolved = true;
              resolveResponse(response);
            } catch (err) {
              const error = err instanceof Error ? err : new Error(String(err));
              errorStreamSafely(error);
              responseResolved = true;
              rejectResponse(error);
              return;
            }
          }
          closeStreamSafely();
        },
        onError(error) {
          cleanupExternalAbort();
          if (!responseResolved) {
            responseResolved = true;
            errorStreamSafely(error);
            rejectResponse(error);
            return;
          }
          errorStreamSafely(error);
        },
      })
      .catch((err: unknown) => {
        cleanupExternalAbort();
        const error = err instanceof Error ? err : new Error(String(err));
        if (!responseResolved) {
          responseResolved = true;
          errorStreamSafely(error);
          rejectResponse(error);
        } else {
          errorStreamSafely(error);
        }
      });
  });
}

export async function executeStreamingFetch(
  options: AdapterFetchOptions,
): Promise<StreamingFetchResult> {
  const { targetUrl, headers, body, runtime, signal, secretsToRedact } = options;
  const fetchImpl =
    runtime.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  if (signal.aborted) {
    return {
      ok: false,
      errorChunk: {
        type: "error",
        code: "ABORTED",
        message: "Stream aborted before request started.",
        retryable: false,
      },
    };
  }

  const wantsProxy = runtime.profile.config.useProxy === true;
  const proxyUrl = resolveProxyUrl(runtime);
  if (wantsProxy && proxyUrl === null) {
    return {
      ok: false,
      usedProxy: true,
      errorChunk: {
        type: "error",
        code: "NETWORK_ERROR",
        message: NATIVE_PROXY_UNCONNECTED_ERROR_MESSAGE,
        retryable: false,
      },
    };
  }
  const useNativeDirectStream =
    proxyUrl === null && runtime.fetchImpl === undefined && isNativeRuntime();

  let response: Response;
  let usedProxy = proxyUrl !== null;
  let usedFallbackProxy = false;
  let directError: unknown = null;

  try {
    if (proxyUrl) {
      response = await fetchViaWorkerProxy(proxyUrl, options, fetchImpl);
    } else if (useNativeDirectStream) {
      response = await executeNativeStreamHttpAsResponse(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } else {
      response = await fetchImpl(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });
    }
  } catch (err) {
    if (isAbortError(err, signal)) {
      return {
        ok: false,
        usedProxy,
        errorChunk: mapThrownErrorToStreamError(err, signal, secretsToRedact),
      };
    }

    if (proxyUrl) {
      const mapped = mapThrownErrorToStreamError(err, signal, secretsToRedact);
      const rawLower = (err instanceof Error ? err.message : String(err)).toLowerCase();
      return {
        ok: false,
        usedProxy: true,
        errorChunk: isRawBrowserFetchFailureMessage(rawLower)
          ? {
              type: "error",
              code: "NETWORK_ERROR",
              message: PROXY_UNREACHABLE_ERROR_MESSAGE,
              retryable: true,
            }
          : mapped,
      };
    }

    // Native direct streaming (Rust reqwest) has no browser CORS restriction:
    // NEVER violate `useProxy: false` by falling back to Worker proxy, and surface
    // the real network/TLS error instead of misleading browser CORS guidance.
    if (useNativeDirectStream) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const sanitized = sanitizeErrorMessage(rawMessage, secretsToRedact);
      return {
        ok: false,
        usedProxy: false,
        errorChunk: {
          type: "error",
          code: "NETWORK_ERROR",
          message: sanitized || "原生网络请求失败，请检查网络或服务地址",
          retryable: true,
        },
      };
    }

    // Direct browser fetch failed with a non-abort network/CORS error.
    // If targetUrl is a remote public https:// endpoint and fallbackProxyUrl is available
    // while online, transparently retry ONCE via Worker `/api/proxy/stream`.
    directError = err;
    const fallbackProxyUrl =
      typeof runtime.fallbackProxyUrl === "string" && runtime.fallbackProxyUrl.trim().length > 0
        ? runtime.fallbackProxyUrl.trim()
        : null;
    const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
    const canFallbackToProxy =
      !isNativeRuntime() &&
      fallbackProxyUrl !== null &&
      isRemoteHttpsProxyEligible(targetUrl) &&
      isOnline &&
      !signal.aborted;

    if (!canFallbackToProxy) {
      return {
        ok: false,
        usedProxy: false,
        errorChunk: buildDirectFetchFailureChunk(err, targetUrl, secretsToRedact),
      };
    }

    try {
      usedProxy = true;
      usedFallbackProxy = true;
      response = await fetchViaWorkerProxy(fallbackProxyUrl, options, fetchImpl);
    } catch (fallbackErr) {
      if (isAbortError(fallbackErr, signal)) {
        return {
          ok: false,
          usedProxy: true,
          errorChunk: mapThrownErrorToStreamError(fallbackErr, signal, secretsToRedact),
        };
      }
      return {
        ok: false,
        usedProxy: true,
        errorChunk: buildDirectFetchFailureChunk(directError, targetUrl, secretsToRedact),
      };
    }
  }

  if (!response.ok) {
    const { detail, isJsonObject, isWorkerUnauthorized } = await readSafeErrorBodyInfo(
      response,
      secretsToRedact,
    );
    if (
      usedProxy &&
      response.status === 401 &&
      (detail.trim().length === 0 || isWorkerUnauthorized)
    ) {
      return {
        ok: false,
        httpStatus: 401,
        usedProxy: true,
        errorChunk: {
          type: "error",
          code: "AUTH_FAILED",
          message: PROXY_AUTH_REQUIRED_ERROR_MESSAGE,
          retryable: false,
        },
      };
    }
    if (
      usedFallbackProxy &&
      (response.status === 404 || response.status === 405) &&
      !isJsonObject
    ) {
      return {
        ok: false,
        httpStatus: response.status,
        usedProxy: true,
        errorChunk: buildDirectFetchFailureChunk(directError, targetUrl, secretsToRedact),
      };
    }
    return {
      ok: false,
      httpStatus: response.status,
      usedProxy,
      errorChunk: mapHttpStatusToStreamError(response.status, detail, secretsToRedact),
    };
  }

  if (usedProxy) {
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("text/html")) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false,
        httpStatus: response.status,
        usedProxy: true,
        errorChunk: usedFallbackProxy
          ? buildDirectFetchFailureChunk(directError, targetUrl, secretsToRedact)
          : {
              type: "error",
              code: "NETWORK_ERROR",
              message: PROXY_UNREACHABLE_ERROR_MESSAGE,
              retryable: true,
            },
      };
    }
  }

  if (!response.body) {
    return {
      ok: false,
      usedProxy,
      errorChunk: {
        type: "error",
        code: "PROVIDER_ERROR",
        message: "Provider returned an empty response body.",
        retryable: true,
      },
    };
  }

  return { ok: true, response, usedProxy };
}
