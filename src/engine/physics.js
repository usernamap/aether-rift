/**
 * AETHER RIFT — Deterministic 2D Physics, Geometry, Softened N-Body Gravity & ObjectPool
 * Pure ES module, zero external dependencies, deterministic IEEE-754 arithmetic.
 */

import { ARENA_W, ARENA_H } from './constants.js';

export const GRAVITY_G = 12000;
export const GRAVITY_SOFTENING = 2400;
export const GRAVITY_MAX_ACCEL = 1400;
const GRAVITY_MAX_TOTAL_ACCEL = GRAVITY_MAX_ACCEL * 2;
const EPSILON_SQ = 1e-12;

/**
 * Clamp `v` into inclusive interval `[lo, hi]`.
 *
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
export function clamp(v, lo, hi) {
  if (Number.isNaN(v)) return lo;
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

/**
 * Normalize a 2D vector, returning `{ x, y, len }`.
 * Safely returns `{ x: 0, y: 0, len: 0 }` for zero/degenerate vectors.
 *
 * @param {number} x
 * @param {number} y
 * @returns {{ x: number, y: number, len: number }}
 */
export function normalizeVec(x, y) {
  const lenSq = x * x + y * y;
  if (!Number.isFinite(lenSq) || lenSq <= 0) {
    return { x: 0, y: 0, len: 0 };
  }
  const len = Math.sqrt(lenSq);
  if (len <= 1e-12) {
    return { x: 0, y: 0, len: 0 };
  }
  return { x: x / len, y: y / len, len };
}

/**
 * Clamp position `(x, y)` inside logical arena `[r, ARENA_W - r] x [r, ARENA_H - r]`.
 *
 * @param {number} x
 * @param {number} y
 * @param {number} [r=0]
 * @returns {{ x: number, y: number, hitWall: boolean }}
 */
export function clampArena(x, y, r = 0) {
  const radius = Number.isFinite(r) && r > 0 ? r : 0;
  const minX = radius;
  const maxX = ARENA_W - radius;
  const minY = radius;
  const maxY = ARENA_H - radius;

  let nx = x;
  let ny = y;
  let hitWall = false;

  if (minX > maxX) {
    nx = ARENA_W * 0.5;
    hitWall = true;
  } else if (nx < minX) {
    nx = minX;
    hitWall = true;
  } else if (nx > maxX) {
    nx = maxX;
    hitWall = true;
  }

  if (minY > maxY) {
    ny = ARENA_H * 0.5;
    hitWall = true;
  } else if (ny < minY) {
    ny = minY;
    hitWall = true;
  } else if (ny > maxY) {
    ny = maxY;
    hitWall = true;
  }

  return { x: nx, y: ny, hitWall };
}

/**
 * Inclusive circle-circle intersection test (no square root).
 *
 * @param {number} ax
 * @param {number} ay
 * @param {number} ar
 * @param {number} bx
 * @param {number} by
 * @param {number} br
 * @returns {boolean}
 */
export function circleIntersects(ax, ay, ar, bx, by, br) {
  const sumR = ar + br;
  if (sumR < 0) return false;
  const dx = bx - ax;
  const dy = by - ay;
  return dx * dx + dy * dy <= sumR * sumR;
}

/**
 * Euclidean distance between centers `(ax, ay)` and `(bx, by)`.
 *
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @returns {number}
 */
export function circleDistance(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Exact squared distance from point `(px, py)` to segment `(x1, y1)-(x2, y2)`.
 *
 * @param {number} px
 * @param {number} py
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @returns {number}
 */
export function pointToSegmentDistSq(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const segLenSq = vx * vx + vy * vy;

  if (segLenSq <= EPSILON_SQ) {
    return wx * wx + wy * wy;
  }

  let t = (wx * vx + wy * vy) / segLenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;

  const dx = px - (x1 + t * vx);
  const dy = py - (y1 + t * vy);
  return dx * dx + dy * dy;
}

/**
 * Apply softened inverse-square N-body gravity wells to `entity`, mutating
 * `entity.vx` and `entity.vy` in place with capped acceleration (no NaN/Infinity slingshots).
 *
 * Attractor wells have `sign = +1`; repulsor wells have `sign = -1`.
 *
 * @param {{ x: number, y: number, vx: number, vy: number }} entity
 * @param {Array<{ x: number, y: number, mass: number, radius?: number, sign?: number }>} wells
 * @param {number} dt
 * @param {number} [strengthMul=1.0]
 */
export function applyGravityWells(entity, wells, dt, strengthMul = 1.0) {
  if (!entity || !wells || wells.length === 0) return;
  if (!Number.isFinite(dt) || dt === 0 || !Number.isFinite(strengthMul) || strengthMul === 0) {
    return;
  }
  if (!Number.isFinite(entity.x) || !Number.isFinite(entity.y)) return;

  let totalAx = 0;
  let totalAy = 0;

  for (let i = 0; i < wells.length; i++) {
    const w = wells[i];
    if (!w) continue;
    if (!Number.isFinite(w.x) || !Number.isFinite(w.y) || !Number.isFinite(w.mass)) continue;

    const sign = w.sign === undefined ? 1 : (w.sign < 0 ? -1 : w.sign > 0 ? 1 : 0);
    if (sign === 0 || w.mass === 0) continue;

    const dx = w.x - entity.x;
    const dy = w.y - entity.y;
    const distSq = dx * dx + dy * dy;
    if (!Number.isFinite(distSq) || distSq <= 1e-6) continue;

    const wellR = Number.isFinite(w.radius) && w.radius > 0 ? w.radius : 0;
    const softening = GRAVITY_SOFTENING + wellR * wellR * 0.25;
    let accel = (GRAVITY_G * w.mass * strengthMul) / (distSq + softening);

    if (!Number.isFinite(accel)) {
      accel = w.mass * strengthMul >= 0 ? GRAVITY_MAX_ACCEL : -GRAVITY_MAX_ACCEL;
    } else if (accel > GRAVITY_MAX_ACCEL) {
      accel = GRAVITY_MAX_ACCEL;
    } else if (accel < -GRAVITY_MAX_ACCEL) {
      accel = -GRAVITY_MAX_ACCEL;
    }

    const invDist = 1 / Math.sqrt(distSq);
    const signedAccel = accel * sign;
    totalAx += dx * invDist * signedAccel;
    totalAy += dy * invDist * signedAccel;
  }

  const totalMagSq = totalAx * totalAx + totalAy * totalAy;
  if (totalMagSq > GRAVITY_MAX_TOTAL_ACCEL * GRAVITY_MAX_TOTAL_ACCEL) {
    const scale = GRAVITY_MAX_TOTAL_ACCEL / Math.sqrt(totalMagSq);
    totalAx *= scale;
    totalAy *= scale;
  }

  entity.vx += totalAx * dt;
  entity.vy += totalAy * dt;
}

/**
 * Deterministic reusable object pool to minimize GC pressure in hot simulation loops.
 */
export class ObjectPool {
  /**
   * @template T
   * @param {() => T} factoryFn
   * @param {(obj: T) => void} [resetFn]
   * @param {number} [initialCap=64]
   */
  constructor(factoryFn, resetFn, initialCap = 64) {
    if (typeof factoryFn !== 'function') {
      throw new TypeError('ObjectPool requires a factoryFn function');
    }
    this._factory = factoryFn;
    this._reset = typeof resetFn === 'function' ? resetFn : null;
    this._free = [];
    this._active = 0;

    const cap = Number.isFinite(initialCap) && initialCap > 0 ? Math.floor(initialCap) : 0;
    for (let i = 0; i < cap; i++) {
      this._free.push(this._factory());
    }
    this._capacity = cap;
  }

  acquire() {
    let obj;
    if (this._free.length > 0) {
      obj = this._free.pop();
    } else {
      obj = this._factory();
      this._capacity++;
    }
    this._active++;
    return obj;
  }

  release(obj) {
    if (obj === null || obj === undefined) return;
    if (this._reset !== null) {
      this._reset(obj);
    }
    this._free.push(obj);
    if (this._active > 0) {
      this._active--;
    } else if (this._free.length > this._capacity) {
      this._capacity = this._free.length;
    }
  }

  activeCount() {
    return this._active;
  }

  capacity() {
    return this._capacity;
  }
}
