import {
  APP_VERSION,
  createHealthResponse,
  type HealthResponse,
  SERVICE_NAME,
} from "@adhd-brainstorm/shared";
import { describe, expect, it } from "vitest";
import { APP_METADATA, parseHealthResponse } from "./health.js";

describe("web shared health utilities", () => {
  it("exposes service metadata sourced from @adhd-brainstorm/shared", () => {
    expect(APP_METADATA).toEqual({
      service: SERVICE_NAME,
      version: APP_VERSION,
    });
  });

  it("parses valid HealthResponse payloads and rejects invalid ones", () => {
    const valid: HealthResponse = createHealthResponse();
    expect(parseHealthResponse(valid)).toEqual(valid);
    expect(parseHealthResponse({ ok: false })).toBeNull();
    expect(parseHealthResponse([])).toBeNull();
  });
});
