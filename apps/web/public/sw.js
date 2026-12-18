// ADHD-Brainstorm Safe Service Worker (v0.5-M1)
// Build-time Vite closeBundle plugin stamps __BUILD_CACHE_VERSION__ ONLY inside dist/sw.js.
const CACHE_NAME = "ab-shell-__BUILD_CACHE_VERSION__";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Hard Safety Rule 1: 100% bypass for non-GET, cross-origin, /api/*, and Range requests.
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    request.headers.has("range")
  ) {
    return;
  }

  // Hard Safety Rule 2: HTML navigation is STRICT Network-First with offline shell fallback.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkResponse = await fetch(request);
          if (networkResponse?.ok && networkResponse.type === "basic") {
            await cache.put("/", networkResponse.clone());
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

  // Hard Safety Rule 3: Hashed /assets/* and /icons/* use Cache-First (basic + ok responses only).
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        const networkResponse = await fetch(request);
        if (networkResponse?.ok && networkResponse.type === "basic") {
          await cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      })(),
    );
  }
});
