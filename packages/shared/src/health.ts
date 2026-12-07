import { APP_VERSION, SERVICE_NAME } from "./constants.js";

export interface HealthResponse {
  ok: true;
  service: typeof SERVICE_NAME;
  version: string;
}

export function createHealthResponse(version: string = APP_VERSION): HealthResponse {
  return {
    ok: true,
    service: SERVICE_NAME,
    version,
  };
}

export function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    candidate.ok === true &&
    candidate.service === SERVICE_NAME &&
    typeof candidate.version === "string" &&
    candidate.version.length > 0
  );
}
