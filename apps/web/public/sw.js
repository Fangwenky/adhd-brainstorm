// ADHD-Brainstorm Safe Service Worker (v0.5-M1)
// Build-time Vite closeBundle plugin stamps __BUILD_CACHE_VERSION__ ONLY inside dist/sw.js.
const CACHE_PREFIX = "ab-shell-";
const CACHE_NAME = "ab-shell-__BUILD_CACHE_VERSION__";

function hasNoStore(res) {
  const cc = (
    res?.headers && typeof res.headers.get === "function"
      ? res.headers.get("cache-control") || ""
      : ""
  ).toLowerCase();
  return cc.includes("no-store");
}

function getContentType(res) {
  return (
    res?.headers && typeof res.headers.get === "function"
      ? res.headers.get("content-type") || ""
      : ""
  ).toLowerCase();
}

function isBasicOk200(res) {
  return Boolean(
    res && res.status === 200 && res.type === "basic" && !res.redirected && !hasNoStore(res),
  );
}

function isCacheableHtmlResponse(res) {
  if (!isBasicOk200(res)) {
    return false;
  }
  return getContentType(res).includes("text/html");
}

function isCacheableAssetResponse(res, isIcon) {
  if (!isBasicOk200(res)) {
    return false;
  }
  const contentType = getContentType(res);
  if (
    !contentType ||
    contentType.includes("text/html") ||
    contentType.includes("application/xhtml")
  ) {
    return false;
  }
  if (isIcon && !contentType.startsWith("image/")) {
    return false;
  }
  return true;
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  if (event && typeof event.waitUntil === "function") {
    event.waitUntil(
      (async () => {
        try {
          const cache = await caches.open(CACHE_NAME);
          const shellResponse = await fetch("/");
          if (isCacheableHtmlResponse(shellResponse)) {
            try {
              await cache.put("/", shellResponse.clone());
            } catch {
              // Ignore QuotaExceededError during best-effort precache
            }
          }
        } catch {
          // Best-effort shell precache; never fail SW install
        }
      })(),
    );
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Hard Safety Rule 1: 100% bypass for non-http(s), non-GET, cross-origin, Authorization, Range, and /api* variants.
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    request.headers.has("authorization") ||
    request.headers.has("range")
  ) {
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return;
  }
  // Block dot-segment traversal (e.g. /assets/%2e%2e/api/sync, /assets/..%2fapi/sync)
  if (/(^|[\\/])\.\.($|[\\/])/.test(url.pathname) || /(^|[\\/])\.\.($|[\\/])/.test(decodedPath)) {
    return;
  }
  let resolvedPath;
  try {
    resolvedPath = new URL(
      decodedPath.replace(/\\/g, "/").replace(/\/{2,}/g, "/"),
      self.location.origin,
    ).pathname;
  } catch {
    return;
  }
  const normalizedPath = resolvedPath.replace(/\/{2,}/g, "/").toLowerCase();
  if (normalizedPath === "/api" || normalizedPath.startsWith("/api/")) {
    return;
  }

  // Hard Safety Rule 2: HTML navigation is STRICT Network-First with offline shell fallback.
  // Only cache root "/" with empty query string (never /oauth/* or ?code=... PKCE URLs) and valid HTML.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkResponse = await fetch(request);
          if (
            normalizedPath === "/" &&
            url.search === "" &&
            isCacheableHtmlResponse(networkResponse)
          ) {
            try {
              await cache.put("/", networkResponse.clone());
            } catch {
              // Ignore QuotaExceededError so network response still resolves cleanly
            }
          }
          return networkResponse;
        } catch (error) {
          const cachedShell = await cache.match("/");
          if (cachedShell) {
            return cachedShell;
          }
          throw error;
        }
      })(),
    );
    return;
  }

  // Hard Safety Rule 3: Hashed /assets/* and /icons/* use Cache-First, strictly rejecting SPA HTML fallbacks.
  const isAsset = normalizedPath.startsWith("/assets/");
  const isIcon = normalizedPath.startsWith("/icons/");
  if (isAsset || isIcon) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        const networkResponse = await fetch(request);
        if (isCacheableAssetResponse(networkResponse, isIcon)) {
          try {
            await cache.put(request, networkResponse.clone());
          } catch {
            // Ignore QuotaExceededError so valid network response still resolves cleanly
          }
        }
        return networkResponse;
      })(),
    );
  }
});
