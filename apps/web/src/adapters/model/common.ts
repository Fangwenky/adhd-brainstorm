import type { AdapterRuntimeContext, StreamChunk, StreamErrorCode } from "@adhd-brainstorm/shared";

export const DEFAULT_WORKER_PROXY_PATH = "/api/proxy/stream";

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
  if (
    signal.aborted ||
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  ) {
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

  if (
    lower.includes("cors") ||
    lower.includes("cross-origin") ||
    lower.includes("access-control-allow-origin")
  ) {
    return {
      type: "error",
      code: "CORS_BLOCKED",
      message: sanitized || "Request blocked by browser CORS policy.",
      retryable: false,
    };
  }

  return {
    type: "error",
    code: "NETWORK_ERROR",
    message: sanitized || "Network error during model stream.",
    retryable: true,
  };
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
  return DEFAULT_WORKER_PROXY_PATH;
}

export async function readSafeErrorBody(
  response: Response,
  secrets: readonly (string | null | undefined)[],
): Promise<string> {
  try {
    const raw = await response.text();
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null) {
        const rec = parsed as Record<string, unknown>;
        const nestedError = rec.error;
        if (typeof nestedError === "string" && nestedError.trim().length > 0) {
          return truncateErrorBody(sanitizeErrorMessage(nestedError, secrets));
        }
        if (
          typeof nestedError === "object" &&
          nestedError !== null &&
          typeof (nestedError as Record<string, unknown>).message === "string"
        ) {
          return truncateErrorBody(
            sanitizeErrorMessage(String((nestedError as Record<string, unknown>).message), secrets),
          );
        }
        if (typeof rec.message === "string" && rec.message.trim().length > 0) {
          return truncateErrorBody(sanitizeErrorMessage(rec.message, secrets));
        }
      }
    } catch {
      // Plain text error body
    }
    // Sanitize secrets FIRST, then truncate, so keys straddling the 500-char boundary never leak.
    return truncateErrorBody(sanitizeErrorMessage(raw, secrets));
  } catch {
    return "";
  }
}

export async function executeStreamingFetch(
  options: AdapterFetchOptions,
): Promise<
  | { readonly ok: true; readonly response: Response }
  | { readonly ok: false; readonly errorChunk: Extract<StreamChunk, { type: "error" }> }
> {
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

  const proxyUrl = resolveProxyUrl(runtime);

  let response: Response;
  try {
    if (proxyUrl) {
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
      response = await fetchImpl(proxyUrl, {
        method: "POST",
        headers: proxyHeaders,
        body: JSON.stringify(envelope),
        credentials: trimmedAuthToken.length > 0 || crossOriginProxy ? "omit" : "include",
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
    return {
      ok: false,
      errorChunk: mapThrownErrorToStreamError(err, signal, secretsToRedact),
    };
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response, secretsToRedact);
    return {
      ok: false,
      errorChunk: mapHttpStatusToStreamError(response.status, detail, secretsToRedact),
    };
  }

  if (!response.body) {
    return {
      ok: false,
      errorChunk: {
        type: "error",
        code: "PROVIDER_ERROR",
        message: "Provider returned an empty response body.",
        retryable: true,
      },
    };
  }

  return { ok: true, response };
}
