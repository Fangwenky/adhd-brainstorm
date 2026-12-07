export function clamp(value: number, min: number, max: number): number {
  const lo = Number.isFinite(min) ? min : 0;
  const hi = Number.isFinite(max) ? Math.max(lo, max) : lo;
  if (Number.isNaN(value)) {
    return lo;
  }
  return Math.max(lo, Math.min(hi, value));
}

export function sanitizeDt(dtSec: number, maxDtSec: number): number {
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return 0;
  }
  const safeMax = Number.isFinite(maxDtSec) && maxDtSec > 0 ? maxDtSec : 0.05;
  return Math.min(dtSec, safeMax);
}

export function sanitizeZoom(zoom: number, fallback = 1): number {
  const safeFallback = Number.isFinite(fallback) && fallback > 0 ? Math.max(1e-4, fallback) : 1;
  if (!Number.isFinite(zoom)) {
    return safeFallback;
  }
  return Math.max(1e-4, zoom);
}

export function lerp(start: number, end: number, t: number): number {
  const safeStart = Number.isFinite(start) ? start : 0;
  const safeEnd = Number.isFinite(end) ? end : safeStart;
  const safeT = Number.isFinite(t) ? t : 0;
  return safeStart + (safeEnd - safeStart) * safeT;
}

export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(edge0) || !Number.isFinite(edge1)) {
    return 0;
  }
  if (edge0 === edge1) {
    return value < edge0 ? 0 : 1;
  }
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
