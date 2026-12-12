/**
 * AETHER RIFT — Zero-Allocation Spatial Hash Grid
 * Uses reusable cell buckets + numeric Uint32Array stamp deduplication so
 * query(x, y, radius, outArray) performs zero per-call heap allocations.
 */

import { ARENA_W, ARENA_H, SPATIAL_CELL_SIZE } from './constants.js';

const INITIAL_STAMP_CAPACITY = 65537; // Covers entity IDs 0..65536 inclusive without resize
const FLAT_MAX_CELLS = 4096;
const FLAT_PAD_CELLS = 4;
const KEY_BIAS = 16777216; // 2^24
const KEY_STRIDE = 33554432; // 2^25

function overflowCellKey(cx, cy) {
  if (cx >= -KEY_BIAS && cx < KEY_BIAS && cy >= -KEY_BIAS && cy < KEY_BIAS) {
    return (cx + KEY_BIAS) * KEY_STRIDE + (cy + KEY_BIAS);
  }
  return `${cx},${cy}`;
}

export class SpatialHashGrid {
  /**
   * @param {number} [cellSize=64]
   */
  constructor(cellSize = SPATIAL_CELL_SIZE) {
    const validCellSize = Number.isFinite(cellSize) && cellSize > 0 ? cellSize : SPATIAL_CELL_SIZE;
    this.cellSize = validCellSize;
    this._invCellSize = 1 / validCellSize;

    // Flat fast-path grid covering the arena + offscreen padding
    const flatMinCx = -FLAT_PAD_CELLS;
    const flatMinCy = -FLAT_PAD_CELLS;
    const flatCols = Math.ceil(ARENA_W / validCellSize) + FLAT_PAD_CELLS * 2;
    const flatRows = Math.ceil(ARENA_H / validCellSize) + FLAT_PAD_CELLS * 2;

    if (flatCols * flatRows <= FLAT_MAX_CELLS) {
      this._useFlat = true;
      this._flatMinCx = flatMinCx;
      this._flatMinCy = flatMinCy;
      this._flatCols = flatCols;
      this._flatRows = flatRows;
      this._flatCells = new Array(flatCols * flatRows);
    } else {
      this._useFlat = false;
      this._flatMinCx = 0;
      this._flatMinCy = 0;
      this._flatCols = 0;
      this._flatRows = 0;
      this._flatCells = null;
    }

    /** @type {Map<number|string, number[]>} */
    this._overflow = new Map();

    /** @type {number[][]} */
    this._activeBuckets = [];
    this._activeCount = 0;
    this._totalInsertions = 0;

    // Stamp-array deduplication (auto-grows for IDs > 65536)
    this._stamps = new Uint32Array(INITIAL_STAMP_CAPACITY);
    this._queryStamp = 0;
  }

  /**
   * Grow stamp TypedArray if an entity ID exceeds current capacity.
   * @param {number} id
   */
  _ensureStampCapacity(id) {
    if (id < this._stamps.length) return;
    let newLen = this._stamps.length;
    while (newLen <= id) {
      newLen *= 2;
    }
    const next = new Uint32Array(newLen);
    next.set(this._stamps);
    this._stamps = next;
  }

  /**
   * Retrieve (and optionally create) a reusable bucket array for cell (cx, cy).
   * @param {number} cx
   * @param {number} cy
   * @param {boolean} create
   * @returns {number[] | undefined}
   */
  _getBucket(cx, cy, create) {
    if (this._useFlat) {
      const fx = cx - this._flatMinCx;
      const fy = cy - this._flatMinCy;
      if (fx >= 0 && fx < this._flatCols && fy >= 0 && fy < this._flatRows) {
        const idx = fy * this._flatCols + fx;
        let bucket = this._flatCells[idx];
        if (bucket === undefined && create) {
          bucket = [];
          this._flatCells[idx] = bucket;
        }
        return bucket;
      }
    }

    const key = overflowCellKey(cx, cy);
    let bucket = this._overflow.get(key);
    if (bucket === undefined && create) {
      bucket = [];
      this._overflow.set(key, bucket);
    }
    return bucket;
  }

  /**
   * Reset all active buckets in place with zero allocations.
   */
  clear() {
    const active = this._activeBuckets;
    const count = this._activeCount;
    for (let i = 0; i < count; i++) {
      active[i].length = 0;
    }
    this._activeCount = 0;
    this._totalInsertions = 0;
  }

  /**
   * Insert a numeric entity ID covering circle (x, y, radius).
   *
   * @param {number} id
   * @param {number} x
   * @param {number} y
   * @param {number} [radius=0]
   */
  insert(id, x, y, radius = 0) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const numericId = id | 0;
    if (numericId >= 0) {
      this._ensureStampCapacity(numericId);
    }

    const r = Number.isFinite(radius) && radius > 0 ? radius : 0;
    const inv = this._invCellSize;
    const minCx = Math.floor((x - r) * inv);
    const maxCx = Math.floor((x + r) * inv);
    const minCy = Math.floor((y - r) * inv);
    const maxCy = Math.floor((y + r) * inv);

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this._getBucket(cx, cy, true);
        if (bucket.length === 0) {
          this._activeBuckets[this._activeCount++] = bucket;
        }
        bucket.push(numericId);
      }
    }

    this._totalInsertions++;
  }

  /**
   * Populate `outArray` with unique entity IDs whose cells overlap (x, y, radius).
   * Clears `outArray.length = 0` first and performs zero heap allocations per call.
   *
   * @param {number} x
   * @param {number} y
   * @param {number} radius
   * @param {number[]} [outArray]
   * @returns {number[]}
   */
  query(x, y, radius, outArray) {
    const out = outArray !== undefined ? outArray : [];
    out.length = 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return out;
    }

    let stamp = (this._queryStamp + 1) >>> 0;
    if (stamp === 0) {
      this._stamps.fill(0);
      stamp = 1;
    }
    this._queryStamp = stamp;

    const r = Number.isFinite(radius) && radius > 0 ? radius : 0;
    const inv = this._invCellSize;
    const minCx = Math.floor((x - r) * inv);
    const maxCx = Math.floor((x + r) * inv);
    const minCy = Math.floor((y - r) * inv);
    const maxCy = Math.floor((y + r) * inv);

    const stamps = this._stamps;

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this._getBucket(cx, cy, false);
        if (bucket === undefined) continue;
        const len = bucket.length;
        if (len === 0) continue;
        for (let i = 0; i < len; i++) {
          const id = bucket[i];
          if (id >= 0) {
            if (stamps[id] !== stamp) {
              stamps[id] = stamp;
              out.push(id);
            }
          } else if (out.indexOf(id) === -1) {
            out.push(id);
          }
        }
      }
    }

    return out;
  }

  /**
   * Return current occupancy statistics.
   * @returns {{ activeCells: number, totalInsertions: number }}
   */
  stats() {
    return {
      activeCells: this._activeCount,
      totalInsertions: this._totalInsertions,
    };
  }
}
