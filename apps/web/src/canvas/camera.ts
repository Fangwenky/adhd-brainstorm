import { clamp, sanitizeZoom } from "./math.js";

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
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    zoom: sanitizeZoom(zoom, 1),
    vx: 0,
    vy: 0,
  };
}

export function worldToScreen(cam: Readonly<CameraState>, wx: number, wy: number): Point2D {
  const safeZoom = sanitizeZoom(cam.zoom, 1);
  const cx = Number.isFinite(cam.x) ? cam.x : 0;
  const cy = Number.isFinite(cam.y) ? cam.y : 0;
  const x = Number.isFinite(wx) ? wx : 0;
  const y = Number.isFinite(wy) ? wy : 0;
  return {
    x: x * safeZoom + cx,
    y: y * safeZoom + cy,
  };
}

export function screenToWorld(cam: Readonly<CameraState>, sx: number, sy: number): Point2D {
  const safeZoom = sanitizeZoom(cam.zoom, 1);
  const cx = Number.isFinite(cam.x) ? cam.x : 0;
  const cy = Number.isFinite(cam.y) ? cam.y : 0;
  const x = Number.isFinite(sx) ? sx : 0;
  const y = Number.isFinite(sy) ? sy : 0;
  return {
    x: (x - cx) / safeZoom,
    y: (y - cy) / safeZoom,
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
  const safeMin = sanitizeZoom(minZoom, 1e-4);
  const safeMax = Math.max(safeMin, sanitizeZoom(maxZoom, safeMin));
  const safeZoom = sanitizeZoom(cam.zoom, 1);
  const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  const safeSx = Number.isFinite(screenX) ? screenX : 0;
  const safeSy = Number.isFinite(screenY) ? screenY : 0;
  const cx = Number.isFinite(cam.x) ? cam.x : 0;
  const cy = Number.isFinite(cam.y) ? cam.y : 0;

  const nextZoom = clamp(safeZoom * safeScale, safeMin, safeMax);
  const actualFactor = nextZoom / safeZoom;
  cam.x = safeSx - (safeSx - cx) * actualFactor;
  cam.y = safeSy - (safeSy - cy) * actualFactor;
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
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return false;
  }
  if (!Number.isFinite(cam.vx) || !Number.isFinite(cam.vy)) {
    cam.vx = 0;
    cam.vy = 0;
    return false;
  }
  if (cam.vx === 0 && cam.vy === 0) {
    return false;
  }
  const safeDt = Math.min(dtSec, 0.25);
  const safeTau =
    Number.isFinite(params.tauPanSec) && params.tauPanSec > 0 ? params.tauPanSec : 0.35;
  const decay = Math.exp(-safeDt / safeTau);
  cam.x = (Number.isFinite(cam.x) ? cam.x : 0) + cam.vx * safeDt;
  cam.y = (Number.isFinite(cam.y) ? cam.y : 0) + cam.vy * safeDt;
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
  const safeZoom = sanitizeZoom(preferredZoom, 0.78);
  const minX = Number.isFinite(bounds.minX) ? bounds.minX : 0;
  const maxX = Number.isFinite(bounds.maxX) ? bounds.maxX : minX;
  const minY = Number.isFinite(bounds.minY) ? bounds.minY : 0;
  const maxY = Number.isFinite(bounds.maxY) ? bounds.maxY : minY;
  const vw = Number.isFinite(viewportWidth) ? viewportWidth : 1280;
  const vh = Number.isFinite(viewportHeight) ? viewportHeight : 800;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  return {
    x: vw / 2 - centerX * safeZoom,
    y: vh / 2 - centerY * safeZoom,
    zoom: safeZoom,
    vx: 0,
    vy: 0,
  };
}
