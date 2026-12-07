import { describe, expect, it } from "vitest";
import {
  APP_VERSION,
  createHealthResponse,
  GRAPH_SCHEMA_VERSION,
  isHealthResponse,
  SERVICE_NAME,
  SYNC_PROTOCOL_VERSION,
} from "./index.js";

describe("health contract", () => {
  it("creates the default health response payload", () => {
    expect(createHealthResponse()).toEqual({
      ok: true,
      service: SERVICE_NAME,
      version: APP_VERSION,
    });
  });

  it("supports an explicit version override", () => {
    expect(createHealthResponse("0.2.0")).toEqual({
      ok: true,
      service: "adhd-brainstorm",
      version: "0.2.0",
    });
  });

  it("rejects empty or whitespace-only version strings", () => {
    expect(() => createHealthResponse("")).toThrow(RangeError);
    expect(() => createHealthResponse("   ")).toThrow(RangeError);
    expect(() => createHealthResponse("\t\n")).toThrow(RangeError);
  });

  it("validates well-formed health payloads and rejects invalid ones", () => {
    const arrayWithHealthProps = Object.assign([], {
      ok: true,
      service: SERVICE_NAME,
      version: APP_VERSION,
    });

    expect(isHealthResponse(createHealthResponse())).toBe(true);
    expect(isHealthResponse({ ok: false, service: SERVICE_NAME, version: APP_VERSION })).toBe(
      false,
    );
    expect(isHealthResponse({ ok: true, service: "other", version: APP_VERSION })).toBe(false);
    expect(isHealthResponse({ ok: true, service: SERVICE_NAME, version: "" })).toBe(false);
    expect(isHealthResponse({ ok: true, service: SERVICE_NAME, version: "   " })).toBe(false);
    expect(isHealthResponse([])).toBe(false);
    expect(isHealthResponse(arrayWithHealthProps)).toBe(false);
    expect(isHealthResponse(null)).toBe(false);
    expect(isHealthResponse("ok")).toBe(false);
  });

  it("exposes positive integer protocol and schema versions", () => {
    expect(Number.isInteger(GRAPH_SCHEMA_VERSION) && GRAPH_SCHEMA_VERSION >= 1).toBe(true);
    expect(Number.isInteger(SYNC_PROTOCOL_VERSION) && SYNC_PROTOCOL_VERSION >= 1).toBe(true);
  });
});
