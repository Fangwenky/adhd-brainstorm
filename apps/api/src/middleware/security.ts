import type { MiddlewareHandler } from "hono";
import { SESSION_COOKIE_NAME } from "../auth.js";
import type { AppEnv } from "../types.js";

export function hasJsonContentType(request: Request): boolean {
  const raw = request.headers.get("content-type");
  if (!raw) {
    return false;
  }
  const mediaType = raw.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

function hasSessionCookie(request: Request): boolean {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return false;
  }
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    if (part.slice(0, eqIndex).trim() === SESSION_COOKIE_NAME) {
      return true;
    }
  }
  return false;
}

function isStateChangingMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper !== "GET" && upper !== "HEAD" && upper !== "OPTIONS";
}

export const TAURI_EXACT_ORIGINS = [
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
] as const;

const TAURI_EXACT_ORIGIN_SET: ReadonlySet<string> = new Set(TAURI_EXACT_ORIGINS);

function normalizeOriginValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed === "*" || trimmed === "null") {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return null;
    }
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      if (
        parsed.origin &&
        parsed.origin !== "null" &&
        parsed.pathname === "/" &&
        parsed.search === "" &&
        parsed.hash === "" &&
        trimmed === parsed.origin
      ) {
        return parsed.origin;
      }
      return null;
    }
    if (parsed.protocol === "tauri:") {
      if (
        parsed.hostname.toLowerCase() === "localhost" &&
        parsed.port === "" &&
        (parsed.pathname === "" || parsed.pathname === "/") &&
        parsed.search === "" &&
        parsed.hash === "" &&
        trimmed === "tauri://localhost"
      ) {
        return "tauri://localhost";
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

export function isExactTauriOrigin(rawOrigin: string): boolean {
  const normalized = normalizeOriginValue(rawOrigin);
  return normalized !== null && TAURI_EXACT_ORIGIN_SET.has(normalized);
}

export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  const allowed = new Set<string>();
  if (!raw) {
    return allowed;
  }
  for (const entry of raw.split(",")) {
    const normalized = normalizeOriginValue(entry);
    if (normalized !== null) {
      allowed.add(normalized);
    }
  }
  return allowed;
}

function normalizeRequestOrigin(rawOrigin: string): string | null {
  return normalizeOriginValue(rawOrigin);
}

function isSensitiveApiPath(path: string): boolean {
  return (
    path.startsWith("/api/auth") ||
    path.startsWith("/api/sync") ||
    path.startsWith("/api/proxy") ||
    path.startsWith("/api/research")
  );
}

function ensureVaryOrigin(headers: Headers): void {
  const existing = headers.get("vary");
  if (!existing) {
    headers.set("Vary", "Origin");
    return;
  }
  const values = existing.split(",").map((part) => part.trim().toLowerCase());
  if (!values.includes("origin")) {
    headers.set("Vary", `${existing}, Origin`);
  }
}

function applySecurityHeaders(headers: Headers, path: string): void {
  ensureVaryOrigin(headers);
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
          "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Search-Api-Key",
          "Access-Control-Max-Age": "86400",
          Vary: "Origin",
        });
        applySecurityHeaders(preflightHeaders, path);
        return new Response(null, { status: 204, headers: preflightHeaders });
      }

      await next();

      c.res.headers.set("Access-Control-Allow-Origin", normalizedOrigin);
      c.res.headers.set("Access-Control-Allow-Credentials", "true");
      applySecurityHeaders(c.res.headers, path);
      return;
    }

    // Defense-in-depth CSRF check for cookie-bearing state-changing requests missing Origin.
    if (isStateChangingMethod(c.req.method) && hasSessionCookie(c.req.raw)) {
      const secFetchSite = c.req.header("sec-fetch-site")?.trim().toLowerCase();
      if (secFetchSite === "cross-site" || secFetchSite === "same-site") {
        const responseHeaders = new Headers({
          "Content-Type": "application/json; charset=utf-8",
          Vary: "Origin",
        });
        applySecurityHeaders(responseHeaders, path);
        return new Response(
          JSON.stringify({ error: "Cross-site request blocked by CSRF policy" }),
          {
            status: 403,
            headers: responseHeaders,
          },
        );
      }
    }

    await next();
    applySecurityHeaders(c.res.headers, path);
  };
}
