/**
 * AETHER RIFT — Deterministic PRNG (Mulberry32) & FNV-1a State Hashing
 * Pure ES module, zero external dependencies, bit-exact across Node.js & browsers.
 */

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const UINT32_SCALE = 4294967296; // 2^32

/**
 * Hash an arbitrary string to an unsigned 32-bit seed using FNV-1a.
 * Matches standard 32-bit FNV-1a byte-for-byte on ASCII strings and folds
 * the upper byte for non-ASCII UTF-16 code units.
 *
 * @param {string} str
 * @returns {number} Unsigned 32-bit integer (>>> 0)
 */
export function hashStringToSeed(str) {
  const s = String(str ?? '');
  let h = FNV_OFFSET_BASIS;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    h = Math.imul(h ^ (code & 0xff), FNV_PRIME) >>> 0;
    if (code > 0xff) {
      h = Math.imul(h ^ ((code >>> 8) & 0xff), FNV_PRIME) >>> 0;
    }
  }
  return h >>> 0;
}

/**
 * Single 32-bit integer step for FNV-1a (feeds all 4 bytes of int32Val).
 *
 * @param {number} hashUint32
 * @param {number} int32Val
 * @returns {number} Unsigned 32-bit integer (>>> 0)
 */
export function fnv1a32Step(hashUint32, int32Val) {
  let h = hashUint32 >>> 0;
  const v = int32Val | 0;
  h = Math.imul(h ^ (v & 0xff), FNV_PRIME) >>> 0;
  h = Math.imul(h ^ ((v >>> 8) & 0xff), FNV_PRIME) >>> 0;
  h = Math.imul(h ^ ((v >>> 16) & 0xff), FNV_PRIME) >>> 0;
  h = Math.imul(h ^ ((v >>> 24) & 0xff), FNV_PRIME) >>> 0;
  return h;
}

/**
 * Create a deterministic Mulberry32 PRNG instance.
 *
 * @param {number} seedUint32
 */
export function createPRNG(seedUint32 = 0) {
  let state = seedUint32 >>> 0;

  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / UINT32_SCALE;
  }

  function range(min, max) {
    return min + next() * (max - min);
  }

  function int(min, maxInclusive) {
    const lo = Math.ceil(min);
    const hi = Math.floor(maxInclusive);
    const r = next();
    if (hi <= lo) return lo;
    return lo + Math.floor(r * (hi - lo + 1));
  }

  function pick(arr) {
    if (!arr || arr.length === 0) return undefined;
    return arr[Math.floor(next() * arr.length)];
  }

  function getState() {
    return state >>> 0;
  }

  function setState(s) {
    state = s >>> 0;
  }

  return {
    next,
    range,
    int,
    pick,
    getState,
    setState,
  };
}

function quantize(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) | 0;
}

function statusToCode(status) {
  if (status === 'playing') return 1;
  if (status === 'upgrade_draft') return 2;
  if (status === 'game_over') return 3;
  return 0;
}

/**
 * Compute an 8-character lowercase hex FNV-1a checksum of the simulation state.
 * Hashes tick, score, wave, combo, PRNG state, quantized player/enemies/bullets/wells/boss fields.
 *
 * @param {object} sim
 * @returns {string} 8-char lowercase hex string
 */
export function computeStateHash(sim) {
  let h = FNV_OFFSET_BASIS;
  if (!sim) {
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  const player = sim.player || null;
  const combo =
    sim.combo !== undefined
      ? sim.combo
      : player && player.combo !== undefined
        ? player.combo
        : 0;
  const prngState =
    sim.prng && typeof sim.prng.getState === 'function'
      ? sim.prng.getState()
      : (sim.prngState | 0);

  // Core simulation scalars
  h = fnv1a32Step(h, sim.tick | 0);
  h = fnv1a32Step(h, Math.round(sim.score || 0) | 0);
  h = fnv1a32Step(h, sim.wave | 0);
  h = fnv1a32Step(h, combo | 0);
  h = fnv1a32Step(h, sim.kills | 0);
  h = fnv1a32Step(h, prngState);
  h = fnv1a32Step(h, statusToCode(sim.status));

  // Player state
  if (player) {
    h = fnv1a32Step(h, 1);
    h = fnv1a32Step(h, quantize(player.x));
    h = fnv1a32Step(h, quantize(player.y));
    h = fnv1a32Step(h, quantize(player.vx));
    h = fnv1a32Step(h, quantize(player.vy));
    h = fnv1a32Step(h, quantize(player.hp));
    h = fnv1a32Step(h, quantize(player.maxHp));
    h = fnv1a32Step(h, quantize(player.chrono));
    h = fnv1a32Step(h, player.chronoActive ? 1 : 0);
    h = fnv1a32Step(h, player.dashTicks | 0);
    h = fnv1a32Step(h, player.dashCooldown | 0);
    h = fnv1a32Step(h, player.invulnTicks | 0);
    h = fnv1a32Step(h, player.grazeCount | 0);
    h = fnv1a32Step(h, player.combo | 0);
  } else {
    h = fnv1a32Step(h, 0);
  }

  // Enemies: count, quantized sums, and per-entity fields in deterministic array order
  const enemies = sim.enemies;
  if (Array.isArray(enemies)) {
    const len = enemies.length;
    h = fnv1a32Step(h, len);
    let sumX = 0;
    let sumY = 0;
    let sumHp = 0;
    for (let i = 0; i < len; i++) {
      const e = enemies[i];
      if (!e) continue;
      const qx = quantize(e.x);
      const qy = quantize(e.y);
      const qhp = quantize(e.hp);
      sumX = (sumX + qx) | 0;
      sumY = (sumY + qy) | 0;
      sumHp = (sumHp + qhp) | 0;
      h = fnv1a32Step(h, e.id | 0);
      h = fnv1a32Step(h, qx);
      h = fnv1a32Step(h, qy);
      h = fnv1a32Step(h, qhp);
    }
    h = fnv1a32Step(h, sumX);
    h = fnv1a32Step(h, sumY);
    h = fnv1a32Step(h, sumHp);
  } else {
    h = fnv1a32Step(h, 0);
  }

  // Bullets: count, quantized sums, and per-entity positions/velocities
  const bullets = sim.bullets;
  if (Array.isArray(bullets)) {
    const len = bullets.length;
    h = fnv1a32Step(h, len);
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < len; i++) {
      const b = bullets[i];
      if (!b) continue;
      const qx = quantize(b.x);
      const qy = quantize(b.y);
      sumX = (sumX + qx) | 0;
      sumY = (sumY + qy) | 0;
      h = fnv1a32Step(h, b.id | 0);
      h = fnv1a32Step(h, qx);
      h = fnv1a32Step(h, qy);
    }
    h = fnv1a32Step(h, sumX);
    h = fnv1a32Step(h, sumY);
  } else {
    h = fnv1a32Step(h, 0);
  }

  // Gravity wells: count + quantized parameters
  const wells = sim.wells;
  if (Array.isArray(wells)) {
    const len = wells.length;
    h = fnv1a32Step(h, len);
    for (let i = 0; i < len; i++) {
      const w = wells[i];
      if (!w) continue;
      h = fnv1a32Step(h, w.id | 0);
      h = fnv1a32Step(h, quantize(w.x));
      h = fnv1a32Step(h, quantize(w.y));
      h = fnv1a32Step(h, quantize(w.mass));
      h = fnv1a32Step(h, w.sign | 0);
      h = fnv1a32Step(h, w.ttlTicks | 0);
    }
  } else {
    h = fnv1a32Step(h, 0);
  }

  // Boss & orbital pylons
  const boss = sim.boss;
  if (boss) {
    h = fnv1a32Step(h, 1);
    h = fnv1a32Step(h, quantize(boss.x));
    h = fnv1a32Step(h, quantize(boss.y));
    h = fnv1a32Step(h, quantize(boss.hp));
    h = fnv1a32Step(h, quantize(boss.maxHp));
    h = fnv1a32Step(h, boss.phase | 0);
    h = fnv1a32Step(h, boss.attackTimer | 0);
    h = fnv1a32Step(h, quantize(boss.spiralAngle));
    const pylons = boss.pylons;
    if (Array.isArray(pylons)) {
      const plen = pylons.length;
      h = fnv1a32Step(h, plen);
      for (let i = 0; i < plen; i++) {
        const py = pylons[i];
        if (!py) continue;
        h = fnv1a32Step(h, py.alive === false ? 0 : 1);
        h = fnv1a32Step(h, quantize(py.hp));
        h = fnv1a32Step(h, quantize(py.x));
        h = fnv1a32Step(h, quantize(py.y));
      }
    } else {
      h = fnv1a32Step(h, 0);
    }
  } else {
    h = fnv1a32Step(h, 0);
  }

  return (h >>> 0).toString(16).padStart(8, '0');
}
