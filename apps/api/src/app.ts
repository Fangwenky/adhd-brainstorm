import { createHealthResponse, type HealthResponse } from "@adhd-brainstorm/shared";
import { Hono } from "hono";
import { securityAndCorsMiddleware } from "./middleware/security.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createProxyRoutes } from "./routes/proxy.js";
import { createResearchRoutes } from "./routes/research.js";
import { createSyncRoutes } from "./routes/sync.js";
import type { AppEnv, AppRuntimeOptions, Bindings } from "./types.js";

export type { AppRuntimeOptions, Bindings };

export function createApp(options: AppRuntimeOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const fetchImpl =
    options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  const app = new Hono<AppEnv>();

  app.use("/api/*", securityAndCorsMiddleware());

  app.get("/api/health", (c) => {
    const payload: HealthResponse = createHealthResponse();
    return c.json(payload, 200);
  });

  app.route("/api/auth", createAuthRoutes(now));
  app.route("/api/sync", createSyncRoutes(now));
  app.route("/api/proxy", createProxyRoutes(now, fetchImpl));
  app.route(
    "/api/research",
    createResearchRoutes(now, fetchImpl, {
      enableDohPrecheck: options.fetchImpl === undefined,
    }),
  );

  app.all("/api/*", (c) => {
    return c.json({ error: "Not Found" }, 404);
  });

  return app;
}
