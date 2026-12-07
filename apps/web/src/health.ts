import {
  APP_VERSION,
  type HealthResponse,
  isHealthResponse,
  SERVICE_NAME,
} from "@adhd-brainstorm/shared";

export const APP_METADATA = {
  service: SERVICE_NAME,
  version: APP_VERSION,
} as const;

export function parseHealthResponse(payload: unknown): HealthResponse | null {
  return isHealthResponse(payload) ? payload : null;
}
