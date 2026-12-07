import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types.js";

export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const allowed = new Set<string>();
  if (!raw) {
    return allowed;
  }
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (trimmed.length === 0 || trimmed === "*") {
      continue;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin && parsed.origin !== "null") {
        allowed.add(parsed.origin);
      } else if (trimmed.startsWith("tauri://")) {
        // Handle runtimes where custom scheme URL.origin may be "null"
        const normalized = trimmed.replace(/\/+$/, "");
        allowed.add(normalized);
      }
    } catch {
      // Ignore malformed origin entries in env configuration.
    }
  }
  return allowed;
}

function normalizeRequestOrigin(rawOrigin: string): string | null {
  const trimmed = rawOrigin.trim();
  if (trimmed.length === 0 || trimmed === "*" || trimmed === "null") {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin && parsed.origin !== "null") {
      return parsed.origin;
    }
    if (trimmed.startsWith("tauri://")) {
      return trimmed.replace(/\/+$/, "");
    }
    return null;
  } catch {
    return null;
  }
}

function isSensitiveApiPath(path: string): boolean {
  return (
    path.startsWith("/api/auth") || path.startsWith("/api/sync") || path.startsWith("/api/proxy")
  );
}

function applySecurityHeaders(headers: Headers, path: string): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  if (isSensitiveApiPath(path)) {
    headers.set("Cache-Control", "no-store");
  }
}

export function securityAndCorsMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const path = c.req.path;
    const rawOrigin = c.req.header("origin");

    if (rawOrigin !== undefined) {
      const normalizedOrigin = normalizeRequestOrigin(rawOrigin);
      const requestOrigin = new URL(c.req.url).origin;
      const allowedOrigins = parseAllowedOrigins(c.env?.ALLOWED_ORIGINS);
      const isSameOrigin = normalizedOrigin !== null && normalizedOrigin === requestOrigin;
      const isExplicitlyAllowed = normalizedOrigin !== null && allowedOrigins.has(normalizedOrigin);

      if (!isSameOrigin && !isExplicitlyAllowed) {
        const responseHeaders = new Headers({
          "Content-Type": "application/json; charset=utf-8",
          Vary: "Origin",
        });
        applySecurityHeaders(responseHeaders, path);
        return new Response(JSON.stringify({ error: "Origin not allowed" }), {
          status: 403,
          headers: responseHeaders,
        });
      }

      if (c.req.method === "OPTIONS") {
        const preflightHeaders = new Headers({
          "Access-Control-Allow-Origin": normalizedOrigin,
          "Access-Control-Allow-Credentials": "true",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Max-Age": "86400",
          Vary: "Origin",
        });
        applySecurityHeaders(preflightHeaders, path);
        return new Response(null, { status: 204, headers: preflightHeaders });
      }

      await next();

      c.res.headers.set("Access-Control-Allow-Origin", normalizedOrigin);
      c.res.headers.set("Access-Control-Allow-Credentials", "true");
      c.res.headers.set("Vary", "Origin");
      applySecurityHeaders(c.res.headers, path);
      return;
    }

    await next();
    applySecurityHeaders(c.res.headers, path);
  };
}
