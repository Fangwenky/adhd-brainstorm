import { createHealthResponse, type HealthResponse } from "@adhd-brainstorm/shared";
import { Hono } from "hono";

export interface Bindings {
  DB: D1Database;
}

export function createApp() {
  const app = new Hono<{ Bindings: Bindings }>();

  app.get("/api/health", (c) => {
    const payload: HealthResponse = createHealthResponse();
    return c.json(payload, 200);
  });

  app.all("/api/*", (c) => {
    return c.json({ error: "Not Found" }, 404);
  });

  return app;
}
