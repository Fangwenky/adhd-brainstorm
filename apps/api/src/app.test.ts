import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

describe("API worker", () => {
  it("returns 200 JSON with the health payload for GET /api/health", async () => {
    const app = createApp();
    const response = await app.request("/api/health");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      ok: true,
      service: "adhd-brainstorm",
      version: "0.1.0",
    });
  });

  it("returns 404 JSON for unknown /api/* routes", async () => {
    const app = createApp();
    const response = await app.request("/api/does-not-exist");

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Not Found" });
  });
});
