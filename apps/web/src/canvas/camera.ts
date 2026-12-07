import { clamp } from "./math.js";

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
  vx: number;
  vy: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface PointerSample {
  x: number;
  y: number;
  timeMs: number;
}

export interface CameraInertiaParams {
  tauPanSec: number;
  minVelocityPxPerSec: number;
  maxVelocityPxPerSec: number;
  stopSpeedPxPerSec: number;
}

export const DEFAULT_CAMERA_INERTIA: CameraInertiaParams = {
  tauPanSec: 0.35,
  minVelocityPxPerSec: 80,
  maxVelocityPxPerSec: 4000,
  stopSpeedPxPerSec: 8,
};

export function createCamera(x = 0, y = 0, zoom = 1): CameraState {
  return { x, y, zoom, vx: 0, vy: 0 };
}

export function worldToScreen(cam: Readonly<CameraState>, wx: number, wy: number): Point2D {
  return {
    x: wx * cam.zoom + cam.x,
    y: wy * cam.zoom + cam.y,
  };
}

export function screenToWorld(cam: Readonly<CameraState>, sx: number, sy: number): Point2D {
  return {
    x: (sx - cam.x) / cam.zoom,
    y: (sy - cam.y) / cam.zoom,
  };
}

/**
 * Applies cursor-anchored zoom so the world point under `(screenX, screenY)` stays stationary.
 */
export function zoomAtPoint(
  cam: CameraState,
  screenX: number,
  screenY: number,
  scaleFactor: number,
  minZoom: number,
  maxZoom: number,
): number {
  const nextZoom = clamp(cam.zoom * scaleFactor, minZoom, maxZoom);
  const actualFactor = nextZoom / cam.zoom;
  cam.x = screenX - (screenX - cam.x) * actualFactor;
  cam.y = screenY - (screenY - cam.y) * actualFactor;
  cam.zoom = nextZoom;
  return nextZoom;
}

/**
 * Computes inertial release velocity from recent pointer samples (last ~80ms).
 */
export function computeReleaseVelocity(
  samples: readonly PointerSample[],
  nowMs: number,
  reducedMotion: boolean,
  params: CameraInertiaParams = DEFAULT_CAMERA_INERTIA,
): Point2D {
  if (reducedMotion || samples.length < 2) {
    return { x: 0, y: 0 };
  }
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last) {
    return { x: 0, y: 0 };
  }

  const dtSec = (last.timeMs - first.timeMs) / 1000;
  if (dtSec <= 0 || nowMs - last.timeMs >= 60) {
    return { x: 0, y: 0 };
  }

  const vx = (last.x - first.x) / dtSec;
  const vy = (last.y - first.y) / dtSec;
  const speed = Math.hypot(vx, vy);
  if (speed < params.minVelocityPxPerSec) {
    return { x: 0, y: 0 };
  }
  const scale = Math.min(1, params.maxVelocityPxPerSec / speed);
  return { x: vx * scale, y: vy * scale };
}

/**
 * Integrates exponential inertial deceleration for camera panning.
 * Returns true if the camera moved on this frame.
 */
export function stepCameraInertia(
  cam: CameraState,
  dtSec: number,
  params: CameraInertiaParams = DEFAULT_CAMERA_INERTIA,
): boolean {
  if (cam.vx === 0 && cam.vy === 0) {
    return false;
  }
  const decay = Math.exp(-dtSec / params.tauPanSec);
  cam.x += cam.vx * dtSec;
  cam.y += cam.vy * dtSec;
  cam.vx *= decay;
  cam.vy *= decay;

  if (Math.hypot(cam.vx, cam.vy) < params.stopSpeedPxPerSec) {
    cam.vx = 0;
    cam.vy = 0;
  }
  return true;
}

export interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function fitBoundsToCamera(
  bounds: WorldBounds,
  viewportWidth: number,
  viewportHeight: number,
  preferredZoom = 0.78,
): CameraState {
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  return {
    x: viewportWidth / 2 - centerX * preferredZoom,
    y: viewportHeight / 2 - centerY * preferredZoom,
    zoom: preferredZoom,
    vx: 0,
    vy: 0,
  };
}
