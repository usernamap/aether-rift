/**
 * AETHER RIFT v2.0 — 60 Hz Deterministic Tryhard AI Pilot & Autonomous Strategic Brain
 *
 * Pure ES module:
 * - Zero nondeterministic randomness or wall-clock timer dependencies
 * - Zero DOM access or runtime platform bindings
 * - Bit-exact aim quantization via quantizeAngleToByte / dequantizeByteToAngle
 *   so live AI runs and AR2. replay verification match hash-for-hash.
 */

import {
  ARENA_W,
  ARENA_H,
  FIXED_DT,
  PLAYER_RADIUS,
  PLAYER_GRAZE_RADIUS,
  PLAYER_SPEED,
  DASH_SPEED,
  DASH_DURATION_TICKS,
  CHRONO_MAX,
  INPUT_BITS,
  AI_POSTURES,
} from './constants.js';
import { clamp, pointToSegmentDistSq } from './physics.js';
import { quantizeAngleToByte, dequantizeByteToAngle } from './replay.js';
import * as Upgrades from './upgrades.js';

const TWO_PI = Math.PI * 2;
const LOOKAHEAD_SEC = 0.42;
const MID_LOOKAHEAD_SEC = 0.22;
const SHORT_LOOKAHEAD_SEC = 0.08;
const BASE_PLAYER_BULLET_SPEED = 760;

const MAX_TRACKED_BULLETS = 96;
const MAX_TRACKED_LASERS = 24;
const MAX_TRACKED_HAZARDS = 16;
const MAX_TRACKED_ENEMIES = 48;
const MAX_TRACKED_WELLS = 8;

const VALID_POSTURES = Object.freeze(new Set(Object.values(AI_POSTURES)));

// Precomputed 17 candidate unit vectors: index 0 = stop, indices 1..16 = 16 compass angles (22.5 deg steps)
const NUM_CANDIDATES = 17;
const CAND_COS = new Float64Array(NUM_CANDIDATES);
const CAND_SIN = new Float64Array(NUM_CANDIDATES);
const CAND_ANGLES = new Float64Array(NUM_CANDIDATES);
CAND_COS[0] = 0;
CAND_SIN[0] = 0;
CAND_ANGLES[0] = 0;
for (let k = 0; k < 16; k += 1) {
  const angle = (k * TWO_PI) / 16;
  CAND_ANGLES[k + 1] = angle;
  CAND_COS[k + 1] = Math.cos(angle);
  CAND_SIN[k + 1] = Math.sin(angle);
}

// Exact 8-way digital INPUT_BITS for the 8 cardinal/diagonal directions (k = 0, 2, 4, 6, 8, 10, 12, 14)
const DIR8_BITS = Object.freeze([
  INPUT_BITS.RIGHT,
  INPUT_BITS.RIGHT | INPUT_BITS.DOWN,
  INPUT_BITS.DOWN,
  INPUT_BITS.LEFT | INPUT_BITS.DOWN,
  INPUT_BITS.LEFT,
  INPUT_BITS.LEFT | INPUT_BITS.UP,
  INPUT_BITS.UP,
  INPUT_BITS.RIGHT | INPUT_BITS.UP,
]);
const DIR8_COS = new Float64Array(8);
const DIR8_SIN = new Float64Array(8);
for (let d = 0; d < 8; d += 1) {
  const a = (d * TWO_PI) / 8;
  DIR8_COS[d] = Math.cos(a);
  DIR8_SIN[d] = Math.sin(a);
}

// Target priority tiers: Boss Pylons -> Snipers -> Leeches -> Weavers -> Prisms -> Lancers -> Fractals -> Boss Core -> Juggernauts -> Swarms
const TARGET_PRIORITY = Object.freeze({
  boss_pylon: 1000,
  sniper: 900,
  leech: 800,
  weaver: 700,
  prism: 600,
  lancer: 500,
  fractal: 400,
  boss: 300,
  juggernaut: 200,
  swarm: 100,
});

const FALLBACK_SYNERGIES = Object.freeze([
  Object.freeze({ id: 'syn_prism_annihilator', name: 'Prism Annihilator', requires: ['forked_plasma', 'ricochet_prism'] }),
  Object.freeze({ id: 'syn_horizon_cannon', name: 'Horizon Cannon', requires: ['gravity_tether', 'void_anchor'] }),
  Object.freeze({ id: 'syn_temporal_supernova', name: 'Temporal Supernova', requires: ['chrono_leech', 'grazing_nova'] }),
  Object.freeze({ id: 'syn_swarm_matrix', name: 'Swarm Matrix', requires: ['overdrive_drones', 'arc_conduit'] }),
  Object.freeze({ id: 'syn_blink_singularity', name: 'Blink Singularity', requires: ['phase_capacitor', 'kinetic_thruster'] }),
  Object.freeze({ id: 'syn_immortal_chassis', name: 'Immortal Chassis', requires: ['hull_nanites', 'reactive_plating'] }),
]);

const DEFAULT_POSTURE_REASONS = Object.freeze({
  AGGRESSIVE: 'High-tempo DPS pressure & priority elimination.',
  GRAZE_FARM: 'Precision edge-grazing for Chrono & Nova scaling.',
  SURVIVE: 'Wide defensive kiting & maximum clearance margin.',
  BOSS_BURST: 'Focused boss phase melt & Chrono burst windows.',
});

// Posture-aware base fit scores for Tier-1 modules, Tier-3 ascensions, and Tier-4 pacts
const MODULE_POSTURE_WEIGHTS = Object.freeze({
  // Tier-1 Core & V2 Modules
  forked_plasma:      { AGGRESSIVE: 76, GRAZE_FARM: 64, SURVIVE: 60, BOSS_BURST: 80 },
  ricochet_prism:     { AGGRESSIVE: 70, GRAZE_FARM: 62, SURVIVE: 56, BOSS_BURST: 68 },
  gravity_tether:     { AGGRESSIVE: 74, GRAZE_FARM: 66, SURVIVE: 64, BOSS_BURST: 78 },
  void_anchor:        { AGGRESSIVE: 56, GRAZE_FARM: 60, SURVIVE: 68, BOSS_BURST: 62 },
  chrono_leech:       { AGGRESSIVE: 64, GRAZE_FARM: 82, SURVIVE: 74, BOSS_BURST: 76 },
  grazing_nova:       { AGGRESSIVE: 68, GRAZE_FARM: 84, SURVIVE: 76, BOSS_BURST: 66 },
  overdrive_drones:   { AGGRESSIVE: 72, GRAZE_FARM: 68, SURVIVE: 72, BOSS_BURST: 74 },
  arc_conduit:        { AGGRESSIVE: 66, GRAZE_FARM: 60, SURVIVE: 58, BOSS_BURST: 64 },
  phase_capacitor:    { AGGRESSIVE: 62, GRAZE_FARM: 66, SURVIVE: 76, BOSS_BURST: 62 },
  kinetic_thruster:   { AGGRESSIVE: 60, GRAZE_FARM: 72, SURVIVE: 74, BOSS_BURST: 58 },
  hull_nanites:       { AGGRESSIVE: 52, GRAZE_FARM: 56, SURVIVE: 82, BOSS_BURST: 54 },
  reactive_plating:   { AGGRESSIVE: 54, GRAZE_FARM: 58, SURVIVE: 84, BOSS_BURST: 58 },
  singularity_lance:  { AGGRESSIVE: 80, GRAZE_FARM: 66, SURVIVE: 62, BOSS_BURST: 88 },
  temporal_echo:      { AGGRESSIVE: 72, GRAZE_FARM: 78, SURVIVE: 70, BOSS_BURST: 86 },
  plasma_capacitor:   { AGGRESSIVE: 74, GRAZE_FARM: 62, SURVIVE: 60, BOSS_BURST: 78 },
  magnetic_harvester: { AGGRESSIVE: 52, GRAZE_FARM: 74, SURVIVE: 40, BOSS_BURST: 44 },
  quantum_crit:       { AGGRESSIVE: 78, GRAZE_FARM: 64, SURVIVE: 56, BOSS_BURST: 84 },
  aegis_shroud:       { AGGRESSIVE: 66, GRAZE_FARM: 76, SURVIVE: 86, BOSS_BURST: 68 },
  // Tier-3 Infinite Ascensions
  asc_hyper_offense:     { AGGRESSIVE: 84, GRAZE_FARM: 72, SURVIVE: 66, BOSS_BURST: 88 },
  asc_singularity_score: { AGGRESSIVE: 66, GRAZE_FARM: 84, SURVIVE: 50, BOSS_BURST: 62 },
  asc_chrono_mastery:    { AGGRESSIVE: 68, GRAZE_FARM: 86, SURVIVE: 74, BOSS_BURST: 76 },
  asc_aegis_surge:       { AGGRESSIVE: 68, GRAZE_FARM: 70, SURVIVE: 90, BOSS_BURST: 70 },
  asc_quantum_overclock: { AGGRESSIVE: 82, GRAZE_FARM: 70, SURVIVE: 62, BOSS_BURST: 86 },
  // Tier-4 Void Pacts (adjusted dynamically by HP/risk in scorer)
  pact_glass_cannon:      { AGGRESSIVE: 84, GRAZE_FARM: 68, SURVIVE: 18, BOSS_BURST: 88 },
  pact_singularity_greed: { AGGRESSIVE: 70, GRAZE_FARM: 86, SURVIVE: 24, BOSS_BURST: 58 },
  pact_chrono_overburn:   { AGGRESSIVE: 72, GRAZE_FARM: 82, SURVIVE: 46, BOSS_BURST: 86 },
  pact_apex_hunter:       { AGGRESSIVE: 80, GRAZE_FARM: 66, SURVIVE: 34, BOSS_BURST: 90 },
});

const EMERGENCY_SURVIVAL_PRIORITY = Object.freeze({
  asc_aegis_surge: 4,
  hull_nanites: 3,
  reactive_plating: 2,
  aegis_shroud: 1,
});

function normalizePosture(posture, fallback = AI_POSTURES.AGGRESSIVE) {
  if (typeof posture !== 'string') return fallback;
  const upper = posture.trim().toUpperCase();
  return VALID_POSTURES.has(upper) ? upper : fallback;
}

function getSynergyCatalog() {
  return Array.isArray(Upgrades.SYNERGY_CATALOG) && Upgrades.SYNERGY_CATALOG.length > 0
    ? Upgrades.SYNERGY_CATALOG
    : FALLBACK_SYNERGIES;
}

/**
 * Creates a stateful, 100% deterministic 60 Hz Tryhard AI Pilot with pre-allocated
 * typed scratch buffers for zero-GC inner-loop potential-field scoring.
 *
 * @param {{ posture?: string, personality?: string }} [opts]
 */
export function createAIPilot({ posture = AI_POSTURES.AGGRESSIVE, personality = 'TRYHARD' } = {}) {
  const validPosture = normalizePosture(posture, AI_POSTURES.AGGRESSIVE);
  return {
    posture: validPosture,
    postureReason: DEFAULT_POSTURE_REASONS[validPosture],
    personality: typeof personality === 'string' && personality.trim() ? personality.trim().toUpperCase() : 'TRYHARD',
    strafeSign: 1,
    lastMoveDirX: 0,
    lastMoveDirY: 0,
    lastDangerLevel: 0,
    lastCommentaryTick: -999,
    lastComboMilestone: 0,
    lastLoopAnnounced: 1,
    lastDraftTick: -1,
    draftNonPickCountOnTick: 0,

    // Pre-allocated typed scratch buffers for inner-loop zero allocation
    _candScores: new Float64Array(NUM_CANDIDATES),
    _candBulletDanger: new Float64Array(NUM_CANDIDATES),
    _bX: new Float64Array(MAX_TRACKED_BULLETS),
    _bY: new Float64Array(MAX_TRACKED_BULLETS),
    _bVx: new Float64Array(MAX_TRACKED_BULLETS),
    _bVy: new Float64Array(MAX_TRACKED_BULLETS),
    _bR: new Float64Array(MAX_TRACKED_BULLETS),
    _bGrazed: new Uint8Array(MAX_TRACKED_BULLETS),
    _bDistSq: new Float64Array(MAX_TRACKED_BULLETS),

    _lX1: new Float64Array(MAX_TRACKED_LASERS),
    _lY1: new Float64Array(MAX_TRACKED_LASERS),
    _lX2: new Float64Array(MAX_TRACKED_LASERS),
    _lY2: new Float64Array(MAX_TRACKED_LASERS),
    _lFX2: new Float64Array(MAX_TRACKED_LASERS),
    _lFY2: new Float64Array(MAX_TRACKED_LASERS),
    _lHalfW: new Float64Array(MAX_TRACKED_LASERS),
    _lUrgency: new Float64Array(MAX_TRACKED_LASERS),
    _lActive: new Uint8Array(MAX_TRACKED_LASERS),

    _hKind: new Uint8Array(MAX_TRACKED_HAZARDS), // 0=beam(solar_flare/pulsar/laser_gate), 1=phase_rift, 2=temporal_drift, 3=shockwave_ring, 4=meteor, 5=aegis_pod
    _hX: new Float64Array(MAX_TRACKED_HAZARDS),
    _hY: new Float64Array(MAX_TRACKED_HAZARDS),
    _hX1: new Float64Array(MAX_TRACKED_HAZARDS),
    _hY1: new Float64Array(MAX_TRACKED_HAZARDS),
    _hX2: new Float64Array(MAX_TRACKED_HAZARDS),
    _hY2: new Float64Array(MAX_TRACKED_HAZARDS),
    _hR: new Float64Array(MAX_TRACKED_HAZARDS),
    _hGapAngle: new Float64Array(MAX_TRACKED_HAZARDS),
    _hGapArc: new Float64Array(MAX_TRACKED_HAZARDS),
    _hVx: new Float64Array(MAX_TRACKED_HAZARDS),
    _hVy: new Float64Array(MAX_TRACKED_HAZARDS),
    _hActive: new Uint8Array(MAX_TRACKED_HAZARDS),

    _eX: new Float64Array(MAX_TRACKED_ENEMIES),
    _eY: new Float64Array(MAX_TRACKED_ENEMIES),
    _eVx: new Float64Array(MAX_TRACKED_ENEMIES),
    _eVy: new Float64Array(MAX_TRACKED_ENEMIES),
    _eR: new Float64Array(MAX_TRACKED_ENEMIES),
    _eAura: new Float64Array(MAX_TRACKED_ENEMIES),

    _wX: new Float64Array(MAX_TRACKED_WELLS),
    _wY: new Float64Array(MAX_TRACKED_WELLS),
    _wR: new Float64Array(MAX_TRACKED_WELLS),
    _wSign: new Int8Array(MAX_TRACKED_WELLS),
  };
}

/**
 * Updates the active AI tactical posture cleanly.
 *
 * @param {ReturnType<typeof createAIPilot>} pilot
 * @param {string} posture
 * @param {string} [reason]
 */
export function setAIPosture(pilot, posture, reason = '') {
  if (!pilot || typeof pilot !== 'object') return null;
  const upper = typeof posture === 'string' ? posture.trim().toUpperCase() : '';
  if (!VALID_POSTURES.has(upper)) return null;
  pilot.posture = upper;
  pilot.postureReason =
    typeof reason === 'string' && reason.trim().length > 0
      ? reason.trim()
      : DEFAULT_POSTURE_REASONS[upper];
  return pilot;
}

function getEffectivePlayerSpeed(player) {
  let mul = 1.0;
  if (typeof Upgrades.getPlayerSpeedMultiplier === 'function') {
    const res = Upgrades.getPlayerSpeedMultiplier(player);
    if (Number.isFinite(res) && res > 0) mul = res;
  }
  const slow = Number.isFinite(player.slowedFactor) && player.slowedFactor > 0 ? player.slowedFactor : 1.0;
  return PLAYER_SPEED * mul * slow;
}

function getEffectiveGrazeRadius(player) {
  if (typeof Upgrades.getPlayerGrazeRadius === 'function') {
    const r = Upgrades.getPlayerGrazeRadius(player);
    if (Number.isFinite(r) && r > 0) return r;
  }
  return Number.isFinite(player.grazeRadius) && player.grazeRadius > 0
    ? player.grazeRadius
    : PLAYER_GRAZE_RADIUS;
}

function getPlayerBulletSpeed(player) {
  const capStacks =
    player && player.upgrades && typeof player.upgrades.plasma_capacitor === 'number'
      ? player.upgrades.plasma_capacitor
      : 0;
  return BASE_PLAYER_BULLET_SPEED * (1 + 0.08 * capStacks);
}

function selectPrimaryTarget(sim, px, py) {
  let bestId = null;
  let bestKind = null;
  let bestX = ARENA_W * 0.5;
  let bestY = ARENA_H * 0.35;
  let bestVx = 0;
  let bestVy = 0;
  let bestScore = -Infinity;

  // 1. Boss Pylons & Boss Core
  const boss = sim.boss;
  if (boss && !boss.dead && boss.hp > 0) {
    const pylons = Array.isArray(boss.pylons) ? boss.pylons : null;
    const pylonRotSpeed = boss.phase === 1 ? 1.15 : boss.phase === 2 ? 1.75 : 2.35;
    if (pylons) {
      for (let i = 0; i < pylons.length; i += 1) {
        const pylon = pylons[i];
        if (!pylon || !pylon.alive || pylon.dead || pylon.hp <= 0) continue;
        const dx = pylon.x - px;
        const dy = pylon.y - py;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const hpFrac = pylon.maxHp > 0 ? clamp(pylon.hp / pylon.maxHp, 0, 1) : 1;
        const score = TARGET_PRIORITY.boss_pylon - dist * 0.1 + (1 - hpFrac) * 22;
        if (score > bestScore) {
          bestScore = score;
          bestId = pylon.id ?? boss.id;
          bestKind = 'boss_pylon';
          bestX = pylon.x;
          bestY = pylon.y;
          const orbAngle = (boss.pylonAngle || 0) + (pylon.angleOffset || 0);
          const orbR = pylon.orbitRadius || 92;
          bestVx = (boss.vx || 0) - Math.sin(orbAngle) * orbR * pylonRotSpeed;
          bestVy = (boss.vy || 0) + Math.cos(orbAngle) * orbR * pylonRotSpeed;
        }
      }
    }

    const bdx = boss.x - px;
    const bdy = boss.y - py;
    const bDist = Math.sqrt(bdx * bdx + bdy * bdy);
    const bHpFrac = boss.maxHp > 0 ? clamp(boss.hp / boss.maxHp, 0, 1) : 1;
    const bossScore = TARGET_PRIORITY.boss - bDist * 0.08 + (1 - bHpFrac) * 20;
    if (bossScore > bestScore) {
      bestScore = bossScore;
      bestId = boss.id;
      bestKind = 'boss';
      bestX = boss.x;
      bestY = boss.y;
      bestVx = boss.vx || 0;
      bestVy = boss.vy || 0;
    }
  }

  // 2. Hostile enemies using strict priority hierarchy
  const enemies = sim.enemies;
  if (Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i += 1) {
      const e = enemies[i];
      if (!e || e.dead || e.hp <= 0) continue;
      const dx = e.x - px;
      const dy = e.y - py;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const basePrio = TARGET_PRIORITY[e.kind] || TARGET_PRIORITY.swarm;
      const eliteBonus = e.eliteAffix ? 24 : 0;
      const hpFrac = e.maxHp > 0 ? clamp(e.hp / e.maxHp, 0, 1) : 1;
      const finishBonus = (1 - hpFrac) * 16;
      // Point-blank self-defense override if an enemy is practically colliding with ship
      const pointBlankBonus = dist < 88 ? 420 : 0;
      const score = basePrio + eliteBonus + finishBonus + pointBlankBonus - dist * 0.08;
      if (score > bestScore) {
        bestScore = score;
        bestId = e.id;
        bestKind = e.kind || 'swarm';
        bestX = e.x;
        bestY = e.y;
        bestVx = e.vx || 0;
        bestVy = e.vy || 0;
      }
    }
  }

  return {
    found: bestId !== null,
    id: bestId,
    kind: bestKind,
    x: bestX,
    y: bestY,
    vx: bestVx,
    vy: bestVy,
  };
}

function collectThreats(sim, pilot, px, py, timeScale) {
  // 1. Collect up to MAX_TRACKED_BULLETS closest/threatening enemy bullets (zero alloc)
  let bCount = 0;
  let worstTrackedIdx = 0;
  let worstTrackedDistSq = -1;
  let closeBulletCount = 0;
  let denseCurtainCount = 0;
  let grazeCandidates = 0;
  let threatVecX = 0;
  let threatVecY = 0;

  const bullets = sim.bullets;
  const bX = pilot._bX;
  const bY = pilot._bY;
  const bVx = pilot._bVx;
  const bVy = pilot._bVy;
  const bR = pilot._bR;
  const bGrazed = pilot._bGrazed;
  const bDistSq = pilot._bDistSq;

  if (Array.isArray(bullets)) {
    for (let i = 0; i < bullets.length; i += 1) {
      const b = bullets[i];
      if (!b || b.dead || b.owner !== 'enemy') continue;
      const dx = b.x - px;
      const dy = b.y - py;
      const dSq = dx * dx + dy * dy;
      if (dSq > 440 * 440) continue;

      const evx = b.vx * timeScale;
      const evy = b.vy * timeScale;

      // Skip bullets already far away and flying strictly away from player
      const approaching = dx * evx + dy * evy < 0;
      if (dSq > 260 * 260 && !approaching) continue;

      if (dSq < 150 * 150) closeBulletCount += 1;
      if (dSq < 235 * 235) denseCurtainCount += 1;
      if (!b.grazed && dSq >= 18 * 18 && dSq <= 110 * 110) {
        grazeCandidates += 1;
      }

      if (dSq < 210 * 210 && dSq > 0.01) {
        const dist = Math.sqrt(dSq);
        const w = (210 - dist) / 210;
        const boost = approaching ? 1.55 : 0.7;
        threatVecX += (dx / dist) * w * boost;
        threatVecY += (dy / dist) * w * boost;
      }

      if (bCount < MAX_TRACKED_BULLETS) {
        bX[bCount] = b.x;
        bY[bCount] = b.y;
        bVx[bCount] = evx;
        bVy[bCount] = evy;
        bR[bCount] = b.radius || 4.5;
        bGrazed[bCount] = b.grazed ? 1 : 0;
        bDistSq[bCount] = dSq;
        if (dSq > worstTrackedDistSq) {
          worstTrackedDistSq = dSq;
          worstTrackedIdx = bCount;
        }
        bCount += 1;
      } else if (dSq < worstTrackedDistSq) {
        bX[worstTrackedIdx] = b.x;
        bY[worstTrackedIdx] = b.y;
        bVx[worstTrackedIdx] = evx;
        bVy[worstTrackedIdx] = evy;
        bR[worstTrackedIdx] = b.radius || 4.5;
        bGrazed[worstTrackedIdx] = b.grazed ? 1 : 0;
        bDistSq[worstTrackedIdx] = dSq;
        // Recompute farthest tracked bullet
        let newWorstIdx = 0;
        let newWorstDist = bDistSq[0];
        for (let k = 1; k < MAX_TRACKED_BULLETS; k += 1) {
          if (bDistSq[k] > newWorstDist) {
            newWorstDist = bDistSq[k];
            newWorstIdx = k;
          }
        }
        worstTrackedIdx = newWorstIdx;
        worstTrackedDistSq = newWorstDist;
      }
    }
  }

  // 2. Collect active & telegraphing lasers (with rotational forward projection!)
  let lCount = 0;
  const lasers = sim.lasers;
  const lX1 = pilot._lX1;
  const lY1 = pilot._lY1;
  const lX2 = pilot._lX2;
  const lY2 = pilot._lY2;
  const lFX2 = pilot._lFX2;
  const lFY2 = pilot._lFY2;
  const lHalfW = pilot._lHalfW;
  const lUrgency = pilot._lUrgency;
  const lActive = pilot._lActive;

  if (Array.isArray(lasers)) {
    for (let i = 0; i < lasers.length && lCount < MAX_TRACKED_LASERS; i += 1) {
      const l = lasers[i];
      if (!l || l.dead || (l.state !== 'active' && l.state !== 'telegraph')) continue;
      const isActive = l.state === 'active';
      const len = l.length || 1500;
      const ang = l.angle || 0;
      const angVel = Number.isFinite(l.angularVel) ? l.angularVel : 0;
      const futAng = ang + angVel * MID_LOOKAHEAD_SEC * timeScale;

      lX1[lCount] = l.x1;
      lY1[lCount] = l.y1;
      lX2[lCount] = l.x2 !== undefined ? l.x2 : l.x1 + Math.cos(ang) * len;
      lY2[lCount] = l.y2 !== undefined ? l.y2 : l.y1 + Math.sin(ang) * len;
      lFX2[lCount] = l.x1 + Math.cos(futAng) * len;
      lFY2[lCount] = l.y1 + Math.sin(futAng) * len;
      lHalfW[lCount] = (l.width || 10) * 0.5;
      lActive[lCount] = isActive ? 1 : 0;
      if (isActive) {
        lUrgency[lCount] = 2.4;
      } else {
        const maxT = l.maxTelegraphTicks || 50;
        const fracLeft = clamp((l.telegraphTicks ?? maxT) / maxT, 0, 1);
        lUrgency[lCount] = 0.95 + (1 - fracLeft) * 1.35;
      }
      lCount += 1;
    }
  }

  // 3. Collect biome hazards
  let hCount = 0;
  const hazards = sim.hazards;
  const hKind = pilot._hKind;
  const hX = pilot._hX;
  const hY = pilot._hY;
  const hX1 = pilot._hX1;
  const hY1 = pilot._hY1;
  const hX2 = pilot._hX2;
  const hY2 = pilot._hY2;
  const hR = pilot._hR;
  const hGapAngle = pilot._hGapAngle;
  const hGapArc = pilot._hGapArc;
  const hVx = pilot._hVx;
  const hVy = pilot._hVy;
  const hActive = pilot._hActive;

  if (Array.isArray(hazards)) {
    for (let i = 0; i < hazards.length && hCount < MAX_TRACKED_HAZARDS; i += 1) {
      const h = hazards[i];
      if (!h || h.dead) continue;
      if (h.kind === 'solar_flare' || h.kind === 'pulsar_beam' || h.kind === 'laser_gate') {
        hKind[hCount] = 0;
        const len = h.length || 1600;
        const futAng = (h.angle || 0) + (h.angularVel || 0) * MID_LOOKAHEAD_SEC * timeScale;
        const cosA = Math.cos(futAng);
        const sinA = Math.sin(futAng);
        hX[hCount] = h.x;
        hY[hCount] = h.y;
        hX1[hCount] = h.x - cosA * len * 0.5;
        hY1[hCount] = h.y - sinA * len * 0.5;
        hX2[hCount] = h.x + cosA * len * 0.5;
        hY2[hCount] = h.y + sinA * len * 0.5;
        hR[hCount] = (h.width || h.radius || 46) * 0.5;
      } else if (h.kind === 'phase_rift') {
        hKind[hCount] = 1;
        hX[hCount] = h.x;
        hY[hCount] = h.y;
        hR[hCount] = h.radius || 62;
      } else if (h.kind === 'shockwave_ring') {
        hKind[hCount] = 3;
        hX[hCount] = h.x;
        hY[hCount] = h.y;
        hR[hCount] = (h.radius || 28) + (h.state === 'active' ? (h.expandSpeed || 200) * MID_LOOKAHEAD_SEC * timeScale : 0);
        hGapAngle[hCount] = h.gapAngle || 0;
        hGapArc[hCount] = h.gapArc || 0.72;
      } else if (h.kind === 'meteor') {
        hKind[hCount] = 4;
        hX[hCount] = h.x;
        hY[hCount] = h.y;
        hVx[hCount] = (h.vx || 0) * timeScale;
        hVy[hCount] = (h.vy || 0) * timeScale;
        hR[hCount] = h.radius || 22;
      } else if (h.kind === 'aegis_pod') {
        hKind[hCount] = 5;
        hX[hCount] = h.x;
        hY[hCount] = h.y;
        hR[hCount] = h.radius || 22;
      } else {
        hKind[hCount] = 2; // temporal_drift
        hX[hCount] = h.x;
        hY[hCount] = h.y;
        hR[hCount] = h.radius || 110;
      }
      hActive[hCount] = h.state === 'active' ? 1 : 0;
      hCount += 1;
    }
  }

  // 4. Collect enemies + boss + pylons for contact avoidance
  let eCount = 0;
  const eX = pilot._eX;
  const eY = pilot._eY;
  const eVx = pilot._eVx;
  const eVy = pilot._eVy;
  const eR = pilot._eR;
  const eAura = pilot._eAura;

  const enemies = sim.enemies;
  if (Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length && eCount < MAX_TRACKED_ENEMIES; i += 1) {
      const e = enemies[i];
      if (!e || e.dead) continue;
      eX[eCount] = e.x;
      eY[eCount] = e.y;
      eVx[eCount] = (e.vx || 0) * timeScale;
      eVy[eCount] = (e.vy || 0) * timeScale;
      eR[eCount] = e.radius || 16;
      eAura[eCount] = e.kind === 'leech' ? (e.auraRadius || 195) : (e.kind === 'lancer' ? 75 : 0);
      eCount += 1;
    }
  }

  const boss = sim.boss;
  if (boss && !boss.dead && eCount < MAX_TRACKED_ENEMIES) {
    eX[eCount] = boss.x;
    eY[eCount] = boss.y;
    eVx[eCount] = (boss.vx || 0) * timeScale;
    eVy[eCount] = (boss.vy || 0) * timeScale;
    eR[eCount] = (boss.radius || 42) + 18;
    eAura[eCount] = 0;
    eCount += 1;

    if (Array.isArray(boss.pylons)) {
      for (let i = 0; i < boss.pylons.length && eCount < MAX_TRACKED_ENEMIES; i += 1) {
        const py = boss.pylons[i];
        if (!py || !py.alive || py.dead) continue;
        eX[eCount] = py.x;
        eY[eCount] = py.y;
        eVx[eCount] = (boss.vx || 0) * timeScale;
        eVy[eCount] = (boss.vy || 0) * timeScale;
        eR[eCount] = (py.radius || 15) + 10;
        eAura[eCount] = 0;
        eCount += 1;
      }
    }
  }

  // 5. Collect gravity wells
  let wCount = 0;
  const wells = sim.wells;
  const wX = pilot._wX;
  const wY = pilot._wY;
  const wR = pilot._wR;
  const wSign = pilot._wSign;
  if (Array.isArray(wells)) {
    for (let i = 0; i < wells.length && wCount < MAX_TRACKED_WELLS; i += 1) {
      const w = wells[i];
      if (!w || w.dead) continue;
      wX[wCount] = w.x;
      wY[wCount] = w.y;
      wR[wCount] = w.radius || 150;
      wSign[wCount] = w.sign < 0 ? -1 : 1;
      wCount += 1;
    }
  }

  const tMag = Math.sqrt(threatVecX * threatVecX + threatVecY * threatVecY);
  if (tMag > 1e-4) {
    threatVecX /= tMag;
    threatVecY /= tMag;
  }

  return {
    bCount,
    lCount,
    hCount,
    eCount,
    wCount,
    closeBulletCount,
    denseCurtainCount,
    grazeCandidates,
    threatVecX,
    threatVecY,
  };
}

function evaluateDashLandingScore(pilot, landX, landY, threats, playerR) {
  let score = 0;

  // Arena margin safety
  const wallX = Math.min(landX, ARENA_W - landX);
  const wallY = Math.min(landY, ARENA_H - landY);
  if (wallX < 70) score -= (70 - wallX) * 6;
  if (wallY < 70) score -= (70 - wallY) * 6;
  if (wallX < 105 && wallY < 105) score -= 180;

  // Avoid landing inside enemy bullets at end of dash (~0.18s ahead)
  const dashDurSec = DASH_DURATION_TICKS * FIXED_DT;
  const bX = pilot._bX;
  const bY = pilot._bY;
  const bVx = pilot._bVx;
  const bVy = pilot._bVy;
  const bR = pilot._bR;
  for (let i = 0; i < threats.bCount; i += 1) {
    const fx = bX[i] + bVx[i] * dashDurSec;
    const fy = bY[i] + bVy[i] * dashDurSec;
    const dx = fx - landX;
    const dy = fy - landY;
    const dSq = dx * dx + dy * dy;
    const safeR = playerR + bR[i] + 18;
    if (dSq < safeR * safeR) {
      const dist = Math.sqrt(dSq);
      score -= 680 + (safeR - dist) * 32;
    }
  }

  // Avoid landing inside active/telegraphing lasers
  const lX1 = pilot._lX1;
  const lY1 = pilot._lY1;
  const lFX2 = pilot._lFX2;
  const lFY2 = pilot._lFY2;
  const lHalfW = pilot._lHalfW;
  const lUrgency = pilot._lUrgency;
  for (let i = 0; i < threats.lCount; i += 1) {
    const dSq = pointToSegmentDistSq(landX, landY, lX1[i], lY1[i], lFX2[i], lFY2[i]);
    const safeR = playerR + lHalfW[i] + 24;
    if (dSq < safeR * safeR) {
      score -= 1600 * lUrgency[i];
    }
  }

  // Avoid landing inside biome hazards
  const hKind = pilot._hKind;
  const hX = pilot._hX;
  const hY = pilot._hY;
  const hX1 = pilot._hX1;
  const hY1 = pilot._hY1;
  const hX2 = pilot._hX2;
  const hY2 = pilot._hY2;
  const hR = pilot._hR;
  for (let i = 0; i < threats.hCount; i += 1) {
    if (hKind[i] === 0) {
      const dSq = pointToSegmentDistSq(landX, landY, hX1[i], hY1[i], hX2[i], hY2[i]);
      const safeR = hR[i] + playerR + 18;
      if (dSq < safeR * safeR) score -= 1400;
    } else if (hKind[i] === 1) {
      const dx = landX - hX[i];
      const dy = landY - hY[i];
      const safeR = hR[i] + playerR + 16;
      if (dx * dx + dy * dy < safeR * safeR) score -= 900;
    }
  }

  // Avoid landing on enemies / boss
  const eX = pilot._eX;
  const eY = pilot._eY;
  const eVx = pilot._eVx;
  const eVy = pilot._eVy;
  const eR = pilot._eR;
  for (let i = 0; i < threats.eCount; i += 1) {
    const fx = eX[i] + eVx[i] * dashDurSec;
    const fy = eY[i] + eVy[i] * dashDurSec;
    const dx = landX - fx;
    const dy = landY - fy;
    const safeR = eR[i] + playerR + 34;
    if (dx * dx + dy * dy < safeR * safeR) {
      score -= 1200;
    }
  }

  // Avoid attractor well core
  const wX = pilot._wX;
  const wY = pilot._wY;
  const wR = pilot._wR;
  const wSign = pilot._wSign;
  for (let i = 0; i < threats.wCount; i += 1) {
    if (wSign[i] < 0) continue;
    const dx = landX - wX[i];
    const dy = landY - wY[i];
    const coreR = Math.max(76, wR[i] * 0.58);
    if (dx * dx + dy * dy < coreR * coreR) score -= 650;
  }

  // Mild center-arena bias for breathing room
  const cdx = landX - ARENA_W * 0.5;
  const cdy = landY - ARENA_H * 0.5;
  score -= Math.sqrt(cdx * cdx + cdy * cdy) * 0.14;

  return score;
}

/**
 * Computes the 60 Hz deterministic AI Pilot control frame + rich HUD telemetry.
 * Evaluates 17 candidate velocities (16 compass angles + stop) via a fast potential-field
 * scorer with 0.42s linear bullet projection, perpendicular laser/flare escape, edge-grazing,
 * lead-aim targeting, and smart Phase-Dash & Chrono-Shift activation.
 *
 * @param {object} sim
 * @param {ReturnType<typeof createAIPilot>} pilot
 */
export function computeAIInput(sim, pilot) {
  const p = sim?.player;
  const activePilot = pilot || createAIPilot();
  if (!sim || !p || p.dead) {
    const aimByte = 128;
    return {
      buttons: 0,
      aimByte,
      aimAngle: dequantizeByteToAngle(aimByte),
      telemetry: {
        dangerLevel: 0,
        targetId: null,
        targetKind: null,
        targetX: ARENA_W * 0.5,
        targetY: ARENA_H * 0.5,
        posture: activePilot.posture,
        desiredPosture: activePilot.posture,
        postureReason: activePilot.postureReason,
        grazeOpportunity: 0,
        threatVecX: 0,
        threatVecY: 0,
        moveAngle: 0,
        moveMag: 0,
        lookaheadPoints: [],
      },
    };
  }

  const px = p.x;
  const py = p.y;
  const pvx = p.vx || 0;
  const pvy = p.vy || 0;
  const playerR = p.radius || PLAYER_RADIUS;
  const playerGrazeR = getEffectiveGrazeRadius(p);
  const playerSpeed = getEffectivePlayerSpeed(p);
  const timeScale = Number.isFinite(sim.timeScale) && sim.timeScale > 0 ? sim.timeScale : 1.0;
  const chronoMax = p.chronoMax || CHRONO_MAX || 100;
  const chronoRatio = clamp((p.chrono || 0) / chronoMax, 0, 1);
  const posture = activePilot.posture;
  const hasBoss = Boolean(sim.boss && !sim.boss.dead && sim.boss.hp > 0);
  const lowHp = p.hp <= 1 && (p.aegisShield || 0) <= 0;

  // Flip orbit strafe smoothly if near arena walls to avoid corner pinning
  if (px < 115 || px > ARENA_W - 115 || py < 105 || py > ARENA_H - 105) {
    if ((sim.tick % 45) === 0) {
      activePilot.strafeSign = -activePilot.strafeSign;
    }
  }

  // 1. Select priority target + compute predictive lead aim
  const target = selectPrimaryTarget(sim, px, py);
  let rawAimAngle = p.aimAngle || 0;
  let aimTargetX = target.x;
  let aimTargetY = target.y;

  if (target.found) {
    const bulletSpd = getPlayerBulletSpeed(p);
    const evx = target.vx * timeScale;
    const evy = target.vy * timeScale;
    const dx0 = target.x - px;
    const dy0 = target.y - py;
    const dist0 = Math.sqrt(dx0 * dx0 + dy0 * dy0);
    let tLead = clamp(dist0 / bulletSpd, 0, 0.55);
    const lx1 = target.x + evx * tLead;
    const ly1 = target.y + evy * tLead;
    const dist1 = Math.sqrt((lx1 - px) * (lx1 - px) + (ly1 - py) * (ly1 - py));
    tLead = clamp(dist1 / bulletSpd, 0, 0.55);
    aimTargetX = clamp(target.x + evx * tLead, 8, ARENA_W - 8);
    aimTargetY = clamp(target.y + evy * tLead, 8, ARENA_H - 8);
    rawAimAngle = Math.atan2(aimTargetY - py, aimTargetX - px);
  } else {
    // Smooth deterministic scan sweep when waiting for reinforcements
    rawAimAngle = ((sim.tick * 0.06) % TWO_PI) - Math.PI;
  }

  const aimByte = quantizeAngleToByte(rawAimAngle);
  const aimAngle = dequantizeByteToAngle(aimByte);

  // 2. Collect all local threats once (zero heap allocation)
  const threats = collectThreats(sim, activePilot, px, py, timeScale);

  // Posture-tuned potential-field parameters
  const isSurvive = posture === AI_POSTURES.SURVIVE || lowHp;
  const isGrazeFarm = posture === AI_POSTURES.GRAZE_FARM && !lowHp;
  const isBossBurst = posture === AI_POSTURES.BOSS_BURST;
  const wantGraze =
    !isSurvive &&
    (isGrazeFarm || chronoRatio < 0.6) &&
    (p.hp >= 2 || (p.aegisShield || 0) > 0);
  const grazeRewardWeight = isGrazeFarm ? 56 : chronoRatio < 0.6 ? 28 : 0;

  const idealOrbitDist = isSurvive
    ? 375
    : isBossBurst
      ? 245
      : isGrazeFarm
        ? 270
        : 225;
  const wallMargin = isSurvive ? 128 : 96;
  const grazeMinR = PLAYER_RADIUS + 10;
  const grazeMaxR = Math.max(PLAYER_GRAZE_RADIUS - 3, playerGrazeR - 4);
  const inIframes = (p.invulnTicks || 0) > 10;

  // Find nearest uncollected energy shard for gentle score/combo greed when safe
  let bestShardX = 0;
  let bestShardY = 0;
  let hasShard = false;
  let bestShardDistSq = 290 * 290;
  if (Array.isArray(sim.shards)) {
    for (let i = 0; i < sim.shards.length; i += 1) {
      const s = sim.shards[i];
      if (!s || s.dead) continue;
      const dx = s.x - px;
      const dy = s.y - py;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestShardDistSq) {
        bestShardDistSq = dSq;
        bestShardX = s.x;
        bestShardY = s.y;
        hasShard = true;
      }
    }
  }

  // 3. Evaluate all 17 candidate velocities (stop + 16 compass angles)
  const candScores = activePilot._candScores;
  const candBulletDanger = activePilot._candBulletDanger;

  const bX = activePilot._bX;
  const bY = activePilot._bY;
  const bVx = activePilot._bVx;
  const bVy = activePilot._bVy;
  const bR = activePilot._bR;
  const bGrazed = activePilot._bGrazed;

  const lX1 = activePilot._lX1;
  const lY1 = activePilot._lY1;
  const lX2 = activePilot._lX2;
  const lY2 = activePilot._lY2;
  const lFX2 = activePilot._lFX2;
  const lFY2 = activePilot._lFY2;
  const lHalfW = activePilot._lHalfW;
  const lUrgency = activePilot._lUrgency;
  const lActive = activePilot._lActive;

  const hKind = activePilot._hKind;
  const hX = activePilot._hX;
  const hY = activePilot._hY;
  const hX1 = activePilot._hX1;
  const hY1 = activePilot._hY1;
  const hX2 = activePilot._hX2;
  const hY2 = activePilot._hY2;
  const hR = activePilot._hR;
  const hGapAngle = activePilot._hGapAngle;
  const hGapArc = activePilot._hGapArc;
  const hVx = activePilot._hVx;
  const hVy = activePilot._hVy;
  const hActive = activePilot._hActive;

  const eX = activePilot._eX;
  const eY = activePilot._eY;
  const eVx = activePilot._eVx;
  const eVy = activePilot._eVy;
  const eR = activePilot._eR;
  const eAura = activePilot._eAura;

  const wX = activePilot._wX;
  const wY = activePilot._wY;
  const wR = activePilot._wR;
  const wSign = activePilot._wSign;

  let bestCand = 0;
  let bestCandScore = -Infinity;
  let laserImmediateDanger = 0;
  let hazardImmediateDanger = 0;
  let enemyImmediateDanger = 0;

  for (let c = 0; c < NUM_CANDIDATES; c += 1) {
    const dirX = CAND_COS[c];
    const dirY = CAND_SIN[c];
    const tvx = dirX * playerSpeed;
    const tvy = dirY * playerSpeed;
    // Account for 0.42 exponential velocity smoothing on immediate lookahead
    const vx1 = pvx + (tvx - pvx) * 0.72;
    const vy1 = pvy + (tvy - pvy) * 0.72;

    const x1 = clamp(px + vx1 * SHORT_LOOKAHEAD_SEC, playerR, ARENA_W - playerR);
    const y1 = clamp(py + vy1 * SHORT_LOOKAHEAD_SEC, playerR, ARENA_H - playerR);
    const x2 = clamp(px + tvx * MID_LOOKAHEAD_SEC, playerR, ARENA_W - playerR);
    const y2 = clamp(py + tvy * MID_LOOKAHEAD_SEC, playerR, ARENA_H - playerR);
    const x3 = clamp(px + tvx * LOOKAHEAD_SEC, playerR, ARENA_W - playerR);
    const y3 = clamp(py + tvy * LOOKAHEAD_SEC, playerR, ARENA_H - playerR);

    let score = 0;
    let bulletThreatSum = 0;

    // 3a. Nearby enemy bullets: exact analytic closest-approach over [0, 0.42s]
    for (let i = 0; i < threats.bCount; i += 1) {
      const rx = bX[i] - px;
      const ry = bY[i] - py;
      const rvx = bVx[i] - tvx;
      const rvy = bVy[i] - tvy;
      const rvSq = rvx * rvx + rvy * rvy;
      let tStar = 0;
      if (rvSq > 1e-4) {
        tStar = -(rx * rvx + ry * rvy) / rvSq;
        if (tStar < 0) tStar = 0;
        else if (tStar > LOOKAHEAD_SEC) tStar = LOOKAHEAD_SEC;
      }
      const cx = rx + rvx * tStar;
      const cy = ry + rvy * tStar;
      const minDistSq = cx * cx + cy * cy;

      const br = bR[i];
      const hitR = playerR + br + (isSurvive ? 8.5 : 5.5);
      const outerR = Math.max(hitR + 22, grazeMaxR + br + 8);
      if (minDistSq >= outerR * outerR) continue;

      const dist = Math.sqrt(minDistSq);
      const timeUrgency = 1.38 - tStar * 1.45; // 1.38 at t=0 -> 0.77 at t=0.42s

      if (dist < hitR) {
        if (inIframes) {
          if (!bGrazed[i]) score += 26;
        } else {
          const pen = (1450 + (hitR - dist) * 110) * timeUrgency;
          score -= pen;
          bulletThreatSum += (1.15 - tStar * 1.4) * (1 + (hitR - dist) / hitR);
        }
      } else if (
        wantGraze &&
        !bGrazed[i] &&
        dist >= grazeMinR &&
        dist <= grazeMaxR &&
        dist >= playerR + br + 5
      ) {
        // Intentional safe edge-grazing sweet spot!
        const centerBand = (grazeMinR + grazeMaxR) * 0.5;
        const bandFit = 1 - Math.abs(dist - centerBand) / Math.max(1, (grazeMaxR - grazeMinR) * 0.5);
        score += grazeRewardWeight * (0.55 + 0.45 * clamp(bandFit, 0, 1));
      } else {
        const proximity = (outerR - dist) / Math.max(1, outerR - hitR);
        const repulse = (isSurvive ? 210 : 105) * proximity * proximity * timeUrgency;
        score -= repulse;
        if (dist < hitR + 12) {
          bulletThreatSum += 0.25 * proximity * timeUrgency;
        }
      }
    }

    candBulletDanger[c] = bulletThreatSum;

    // 3b. Active & telegraphing lasers (perpendicular escape via pointToSegmentDistSq)
    for (let i = 0; i < threats.lCount; i += 1) {
      const safeR = playerR + lHalfW[i] + 24;
      const safeRSq = safeR * safeR;
      const d1Sq = pointToSegmentDistSq(x1, y1, lX1[i], lY1[i], lX2[i], lY2[i]);
      const d2Sq = pointToSegmentDistSq(x2, y2, lX1[i], lY1[i], lFX2[i], lFY2[i]);
      const d3Sq = pointToSegmentDistSq(x3, y3, lX1[i], lY1[i], lFX2[i], lFY2[i]);
      const minLSq = Math.min(d1Sq, d2Sq, d3Sq);
      const urg = lUrgency[i];

      if (minLSq < safeRSq) {
        const dist = Math.sqrt(minLSq);
        const pen = (lActive[i] ? 2600 : 1700) * urg + (safeR - dist) * 75 * urg;
        score -= pen;
        if (c === 0) {
          laserImmediateDanger = Math.max(laserImmediateDanger, lActive[i] ? 1.0 : clamp(urg * 0.42, 0, 0.92));
        }
      } else if (minLSq < (safeR + 55) * (safeR + 55)) {
        const dist = Math.sqrt(minLSq);
        // Gradient pushing cleanly perpendicular away from beam line
        score += (dist - safeR) * 2.6 * urg;
      }
    }

    // 3c. Biome hazards (solar_flare corridor, phase_rift fissure, temporal_drift frost)
    for (let i = 0; i < threats.hCount; i += 1) {
      const kind = hKind[i];
      const active = hActive[i] === 1;
      if (kind === 0) {
        // solar_flare corridor perpendicular avoidance
        const safeR = hR[i] + playerR + 18;
        const d1Sq = pointToSegmentDistSq(x1, y1, hX1[i], hY1[i], hX2[i], hY2[i]);
        const d2Sq = pointToSegmentDistSq(x2, y2, hX1[i], hY1[i], hX2[i], hY2[i]);
        const minHSq = Math.min(d1Sq, d2Sq);
        if (minHSq < safeR * safeR) {
          const dist = Math.sqrt(minHSq);
          score -= (active ? 2300 : 1150) + (safeR - dist) * 52;
          if (c === 0) {
            hazardImmediateDanger = Math.max(hazardImmediateDanger, active ? 0.96 : 0.52);
          }
        } else if (minHSq < (safeR + 60) * (safeR + 60)) {
          score += (Math.sqrt(minHSq) - safeR) * 2.2;
        }
      } else if (kind === 1) {
        // phase_rift avoidance
        const safeR = hR[i] + playerR + 18;
        const dx2 = x2 - hX[i];
        const dy2 = y2 - hY[i];
        const dSq = dx2 * dx2 + dy2 * dy2;
        if (dSq < safeR * safeR) {
          score -= active ? 1050 : 480;
          if (c === 0 && active) {
            hazardImmediateDanger = Math.max(hazardImmediateDanger, 0.65);
          }
        }
      } else if (kind === 3) {
        // shockwave_ring: steer smoothly through the safe harmonic gap angle!
        const dx2 = x2 - hX[i];
        const dy2 = y2 - hY[i];
        const dist = Math.sqrt(dx2 * dx2 + dy2 * dy2);
        const ringR = hR[i];
        const radialDiff = Math.abs(dist - ringR);
        const pAng = Math.atan2(dy2, dx2);
        let angDiff = Math.abs(pAng - hGapAngle[i]) % TWO_PI;
        if (angDiff > Math.PI) angDiff = TWO_PI - angDiff;
        const safeGap = angDiff <= hGapArc[i] * 0.42;
        if (!safeGap && radialDiff < playerR + 48) {
          score -= (active ? 2100 : 800) + (playerR + 48 - radialDiff) * 44;
          if (c === 0 && active && radialDiff < playerR + 28) {
            hazardImmediateDanger = Math.max(hazardImmediateDanger, 0.92);
          }
        } else if (radialDiff < 140) {
          // Strongly reward aligning with the harmonic gap so the AI threads shockwaves smoothly!
          score += Math.max(0, 1 - angDiff / Math.PI) * 140;
        }
      } else if (kind === 4) {
        // meteor trajectory avoidance
        const mx2 = hX[i] + hVx[i] * MID_LOOKAHEAD_SEC;
        const my2 = hY[i] + hVy[i] * MID_LOOKAHEAD_SEC;
        const dSq = pointToSegmentDistSq(x2, y2, hX[i], hY[i], mx2, my2);
        const safeR = hR[i] + playerR + 26;
        if (dSq < safeR * safeR) {
          const dist = Math.sqrt(dSq);
          score -= 1900 + (safeR - dist) * 48;
          if (c === 0 && dist < hR[i] + playerR + 14) {
            hazardImmediateDanger = Math.max(hazardImmediateDanger, 0.9);
          }
        }
      } else if (kind === 5) {
        // aegis_pod collectible! Swoop in to catch chat-dropped shield pods cleanly
        const dx2 = x2 - hX[i];
        const dy2 = y2 - hY[i];
        const dist = Math.sqrt(dx2 * dx2 + dy2 * dy2);
        const needWeight = p.hp < p.maxHp || (p.aegisShield || 0) < 3 ? 210 : 75;
        score += Math.max(0, 1 - dist / 520) * needWeight;
      } else {
        // temporal_drift slow field awareness (avoid getting bogged down near bullets)
        const safeR = hR[i] + playerR;
        const dx2 = x2 - hX[i];
        const dy2 = y2 - hY[i];
        if (dx2 * dx2 + dy2 * dy2 < safeR * safeR) {
          score -= threats.closeBulletCount > 3 ? 420 : 175;
        }
      }
    }

    // 3d. Enemy & Boss contact avoidance (with Lancer charge & Leech slow aura awareness)
    for (let i = 0; i < threats.eCount; i += 1) {
      const ex2 = eX[i] + eVx[i] * MID_LOOKAHEAD_SEC;
      const ey2 = eY[i] + eVy[i] * MID_LOOKAHEAD_SEC;
      const dx = x2 - ex2;
      const dy = y2 - ey2;
      const dSq = dx * dx + dy * dy;
      const contactR = eR[i] + playerR + 28;
      const comfortR = contactR + 52;

      if (dSq < contactR * contactR) {
        const dist = Math.sqrt(dSq);
        score -= 1350 + (contactR - dist) * 58;
        if (c === 0) {
          enemyImmediateDanger = Math.max(enemyImmediateDanger, clamp((contactR - dist) / contactR + 0.35, 0, 0.95));
        }
      } else if (dSq < comfortR * comfortR) {
        const dist = Math.sqrt(dSq);
        const ratio = (comfortR - dist) / (comfortR - contactR);
        score -= 190 * ratio * ratio;
      }

      if (eAura[i] > 0) {
        const auraR = eAura[i];
        if (dSq < auraR * auraR) {
          score -= 130 * (1 - Math.sqrt(dSq) / auraR);
        }
      }
    }

    // 3e. Gravity well core avoidance (never get sucked into attractor singularity core!)
    for (let i = 0; i < threats.wCount; i += 1) {
      const dx = x2 - wX[i];
      const dy = y2 - wY[i];
      const dSq = dx * dx + dy * dy;
      if (wSign[i] >= 0) {
        const coreR = Math.max(82, wR[i] * 0.62);
        if (dSq < coreR * coreR) {
          const dist = Math.sqrt(dSq);
          const ratio = (coreR - dist) / coreR;
          score -= 760 * ratio * ratio + 140 * ratio;
        }
      } else {
        const repR = 54;
        if (dSq < repR * repR) {
          score -= 140 * (1 - Math.sqrt(dSq) / repR);
        }
      }
    }

    // 3f. Soft arena wall repulsion + anti-corner trap
    const distLeft = x2;
    const distRight = ARENA_W - x2;
    const distTop = y2;
    const distBottom = ARENA_H - y2;
    const minWallX = distLeft < distRight ? distLeft : distRight;
    const minWallY = distTop < distBottom ? distTop : distBottom;

    if (minWallX < wallMargin) {
      const r = (wallMargin - minWallX) / wallMargin;
      score -= 340 * r * r;
    }
    if (minWallY < wallMargin) {
      const r = (wallMargin - minWallY) / wallMargin;
      score -= 340 * r * r;
    }
    if (minWallX < wallMargin * 1.15 && minWallY < wallMargin * 1.15) {
      score -= 220; // strong anti-corner-pin penalty
    }

    // 3g. Ideal combat orbit + smooth tangential strafe around target (or center patrol)
    const focusX = target.found ? target.x : ARENA_W * 0.5;
    const focusY = target.found ? target.y : ARENA_H * 0.5;
    const fdx = x2 - focusX;
    const fdy = y2 - focusY;
    const fDist = Math.sqrt(fdx * fdx + fdy * fdy);

    if (target.found) {
      const distErr = Math.abs(fDist - idealOrbitDist);
      score -= distErr * (isSurvive ? 0.24 : 0.34);

      // Tangential orbit stride so ship glides around bullet lanes instead of stalling
      if (fDist > 1 && c > 0) {
        const tangX = (-fdy / fDist) * activePilot.strafeSign;
        const tangY = (fdx / fDist) * activePilot.strafeSign;
        score += (dirX * tangX + dirY * tangY) * 26;
      }
    } else {
      // Gently recenter between waves
      score -= fDist * 0.28;
    }

    // 3h. Mild shard pickup bias when lane is clean
    if (hasShard && bulletThreatSum < 0.25) {
      const sdx = bestShardX - x2;
      const sdy = bestShardY - y2;
      const sDist = Math.sqrt(sdx * sdx + sdy * sdy);
      score += clamp((260 - sDist) * 0.14, 0, 36);
    }

    // 3i. Momentum continuity to avoid tick-to-tick micro-jitter
    if (c > 0) {
      score += (dirX * activePilot.lastMoveDirX + dirY * activePilot.lastMoveDirY) * 14;
    } else if (threats.bCount > 0 || threats.eCount > 0) {
      // Slight bias against standing dead still in active combat
      score -= 10;
    }

    candScores[c] = score;
    if (score > bestCandScore) {
      bestCandScore = score;
      bestCand = c;
    }
  }

  // 4. Compute normalized dangerLevel in [0, 1]
  const stayBulletDanger = candBulletDanger[0];
  const bestBulletDanger = candBulletDanger[bestCand];
  const bulletDensityTerm = clamp(threats.closeBulletCount / 16, 0, 0.55);
  const stayThreatTerm = clamp(stayBulletDanger * 0.42, 0, 0.85);
  const trappedTerm = bestBulletDanger > 0.45 ? clamp(bestBulletDanger * 0.45, 0, 0.55) : 0;
  const dangerLevel = clamp(
    Math.max(
      stayThreatTerm + bulletDensityTerm * 0.45 + trappedTerm,
      laserImmediateDanger,
      hazardImmediateDanger,
      enemyImmediateDanger
    ),
    0,
    1
  );
  activePilot.lastDangerLevel = dangerLevel;

  // 5. Convert winning 17-way candidate to crisp 8-way digital INPUT_BITS (with 1-bit dithering for 22.5 deg lanes)
  let moveBits = 0;
  let moveAngle = 0;
  let moveMag = 0;

  if (bestCand > 0) {
    const k = bestCand - 1; // 0..15
    moveAngle = CAND_ANGLES[bestCand];
    moveMag = 1;
    activePilot.lastMoveDirX = CAND_COS[bestCand];
    activePilot.lastMoveDirY = CAND_SIN[bestCand];

    if ((k & 1) === 0) {
      moveBits = DIR8_BITS[k >>> 1];
    } else {
      // Odd half-angle lies cleanly between two adjacent 8-way directions
      const dA = (k - 1) >>> 1;
      const dB = ((k + 1) & 15) >>> 1;
      const candAIdx = (dA << 1) + 1;
      const candBIdx = (dB << 1) + 1;
      const scoreDiff = candScores[candAIdx] - candScores[candBIdx];
      if (scoreDiff > 85) {
        moveBits = DIR8_BITS[dA];
      } else if (scoreDiff < -85) {
        moveBits = DIR8_BITS[dB];
      } else {
        // Deterministic 1-bit dithering yields true 22.5-degree net velocity via 0.42 blend
        moveBits = (sim.tick & 1) === 0 ? DIR8_BITS[dA] : DIR8_BITS[dB];
      }
    }
  } else {
    activePilot.lastMoveDirX = 0;
    activePilot.lastMoveDirY = 0;
  }

  let buttons = moveBits;

  // Always fire whenever hostiles exist (or wave reinforcements pending)
  if (target.found || (Array.isArray(sim.wavePendingSpawns) && sim.wavePendingSpawns.length > 0)) {
    buttons |= INPUT_BITS.FIRE;
  }

  // 6. Smart Phase-Dash trigger: uses i-frames cleanly to escape unavoidable density
  if (
    dangerLevel > 0.72 &&
    (p.dashCooldown || 0) <= 0 &&
    (p.dashTicks || 0) <= 0 &&
    (p.invulnTicks || 0) <= 4
  ) {
    const dashDist = DASH_SPEED * DASH_DURATION_TICKS * FIXED_DT;
    let bestDashDir = -1;
    let bestDashScore = -Infinity;
    for (let d = 0; d < 8; d += 1) {
      const lx = clamp(px + DIR8_COS[d] * dashDist, playerR, ARENA_W - playerR);
      const ly = clamp(py + DIR8_SIN[d] * dashDist, playerR, ARENA_H - playerR);
      const dScore = evaluateDashLandingScore(activePilot, lx, ly, threats, playerR);
      if (dScore > bestDashScore) {
        bestDashScore = dScore;
        bestDashDir = d;
      }
    }
    if (bestDashDir >= 0) {
      // Replace movement direction bits cleanly with safest dash escape vector
      buttons = (buttons & ~(INPUT_BITS.UP | INPUT_BITS.DOWN | INPUT_BITS.LEFT | INPUT_BITS.RIGHT)) |
        DIR8_BITS[bestDashDir] |
        INPUT_BITS.DASH;
      moveAngle = (bestDashDir * TWO_PI) / 8;
      moveMag = 1;
    }
  }

  // 7. Smart Chrono-Shift trigger with hysteresis (conserves gauge < 18% or once danger clears)
  const chronoActive = Boolean(p.chronoActive);
  let wantChrono = false;
  if (chronoActive) {
    if (chronoRatio >= 0.18) {
      if (
        dangerLevel >= 0.34 ||
        threats.denseCurtainCount >= 10 ||
        (isBossBurst && hasBoss && chronoRatio >= 0.24 && threats.denseCurtainCount >= 6)
      ) {
        wantChrono = true;
      }
    }
  } else if (chronoRatio >= 0.28) {
    if (
      dangerLevel >= 0.56 ||
      (threats.denseCurtainCount >= 13 && dangerLevel >= 0.4) ||
      (isBossBurst && hasBoss && chronoRatio >= 0.44 && (dangerLevel >= 0.36 || threats.denseCurtainCount >= 8))
    ) {
      wantChrono = true;
    }
  }
  if (wantChrono) {
    buttons |= INPUT_BITS.CHRONO;
  }

  // 8. Recommended desiredPosture for broadcast telemetry & Brain 2 hints
  let desiredPosture = posture;
  if (lowHp) {
    desiredPosture = AI_POSTURES.SURVIVE;
  } else if (hasBoss && p.hp >= 2) {
    desiredPosture = AI_POSTURES.BOSS_BURST;
  } else if (chronoRatio < 0.45 && threats.grazeCandidates >= 2 && p.hp >= 3) {
    desiredPosture = AI_POSTURES.GRAZE_FARM;
  } else if (p.hp >= 3) {
    desiredPosture = AI_POSTURES.AGGRESSIVE;
  }

  const grazeOpportunity = clamp(threats.grazeCandidates / 6, 0, 1);
  const chosenDirX = moveMag > 0 ? Math.cos(moveAngle) : 0;
  const chosenDirY = moveMag > 0 ? Math.sin(moveAngle) : 0;
  const lookaheadPoints = [
    {
      x: clamp(px + chosenDirX * playerSpeed * 0.14, playerR, ARENA_W - playerR),
      y: clamp(py + chosenDirY * playerSpeed * 0.14, playerR, ARENA_H - playerR),
      score: bestCandScore,
    },
    {
      x: clamp(px + chosenDirX * playerSpeed * 0.28, playerR, ARENA_W - playerR),
      y: clamp(py + chosenDirY * playerSpeed * 0.28, playerR, ARENA_H - playerR),
      score: bestCandScore,
    },
    {
      x: clamp(px + chosenDirX * playerSpeed * 0.42, playerR, ARENA_W - playerR),
      y: clamp(py + chosenDirY * playerSpeed * 0.42, playerR, ARENA_H - playerR),
      score: bestCandScore,
    },
  ];

  return {
    buttons,
    aimByte,
    aimAngle,
    telemetry: {
      dangerLevel,
      targetId: target.id,
      targetKind: target.kind,
      targetX: aimTargetX,
      targetY: aimTargetY,
      posture,
      desiredPosture,
      postureReason: activePilot.postureReason,
      grazeOpportunity,
      threatVecX: threats.threatVecX,
      threatVecY: threats.threatVecY,
      moveAngle,
      moveMag,
      lookaheadPoints,
    },
  };
}

function scoreAnomalyChoice(choice, sim, posture) {
  const p = sim.player || {};
  const hp = typeof p.hp === 'number' ? p.hp : 3;
  const maxHp = typeof p.maxHp === 'number' ? p.maxHp : 5;
  const aegis = typeof p.aegisShield === 'number' ? p.aegisShield : 0;
  const chronoPct = (p.chrono || 0) / (p.chronoMax || CHRONO_MAX || 100);
  const lowHp = hp <= 2 || (maxHp > 0 && hp / maxHp <= 0.45);
  const isSurvive = posture === AI_POSTURES.SURVIVE || lowHp;
  const isAggro = posture === AI_POSTURES.AGGRESSIVE || posture === AI_POSTURES.BOSS_BURST;
  const isGraze = posture === AI_POSTURES.GRAZE_FARM;

  const text = `${choice.id || ''} ${choice.label || ''} ${choice.effectSummary || ''} ${choice.riskTag || ''}`.toLowerCase();
  let score = 50;

  // Survival & healing signals
  const grantsHeal = /restore|heal|full hull|hull reconstruction|aegis surge|\+1 max hull|\+2 hull/.test(text);
  const grantsAegis = /aegis|shield/.test(text);
  const costsHull = /-\s*1\s*(max\s*)?hull|blood price|barter structural/.test(text);
  const spawnsElite = /\+1\s*elite|extra elite/.test(text);
  const drainsChrono = /drains chrono|chrono to 0|energy drain/.test(text);
  const grantsChrono = /full chrono|chrono mastery|chrono refill/.test(text);
  const grantsOffense = /hyper offense|quantum overclock|crit|dmg|damage|overbore/.test(text);
  const grantsScore = /singularity score|score/.test(text);
  const grantsMeta = /reroll|banish/.test(text);
  const isExtreme = /extreme|high risk|cursed/.test(text);

  if (grantsHeal) score += lowHp ? 62 : isSurvive ? 38 : 14;
  if (grantsAegis) score += aegis === 0 ? 24 : 14;
  if (grantsOffense) score += isAggro && !lowHp ? 34 : isSurvive ? 8 : 18;
  if (grantsChrono) score += chronoPct < 0.5 || isGraze ? 26 : 12;
  if (grantsScore) score += isGraze ? 22 : isAggro ? 14 : 6;
  if (grantsMeta) score += 16;

  if (costsHull) {
    if (hp <= 2 || maxHp <= 2) score -= 85;
    else if (isSurvive) score -= 55;
    else if (hp >= 4 && isAggro) score -= 8;
    else score -= 24;
  }
  if (spawnsElite) {
    score += isSurvive ? -34 : isAggro ? 6 : -8;
  }
  if (drainsChrono) {
    score += isGraze ? -24 : chronoPct > 0.7 ? -16 : -6;
  }
  if (isExtreme && isSurvive) {
    score -= 22;
  }

  return score;
}

function evaluateSynergyAdvance(cardId, owned, activeSynergies) {
  const synergies = getSynergyCatalog();
  let bestBonus = 0;
  let partnerName = '';
  let synergyName = '';
  let advancesActivePair = false;

  for (let i = 0; i < synergies.length; i += 1) {
    const syn = synergies[i];
    if (!syn || !Array.isArray(syn.requires) || syn.requires.length < 2) continue;
    if (activeSynergies.includes(syn.id)) continue;

    const idx = syn.requires.indexOf(cardId);
    if (idx === -1) continue;

    const partnerId = syn.requires[idx === 0 ? 1 : 0];
    const partnerOwned = owned[partnerId] || 0;
    const selfOwned = owned[cardId] || 0;

    let bonus = 0;
    if (partnerOwned >= 2) {
      // Partner is near/at max — pushing this module unlocks Tier-2 Overclock soon!
      bonus = 46 + selfOwned * 8;
      advancesActivePair = true;
    } else if (partnerOwned >= 1) {
      bonus = 30 + selfOwned * 6;
      advancesActivePair = true;
    } else if (selfOwned >= 1) {
      bonus = 14 + selfOwned * 4;
    }

    if (bonus > bestBonus) {
      bestBonus = bonus;
      partnerName = partnerId;
      synergyName = syn.name || syn.id;
    }
  }

  return { bonus: bestBonus, advancesActivePair, partnerName, synergyName };
}

function scoreUpgradeCard(card, sim, posture) {
  const p = sim.player || {};
  const hp = typeof p.hp === 'number' ? p.hp : 3;
  const maxHp = typeof p.maxHp === 'number' ? p.maxHp : 5;
  const owned = p.upgrades || {};
  const activeSynergies = Array.isArray(p.synergies) ? p.synergies : [];
  const tier = card.tier ?? (card.id?.startsWith('syn_') ? 2 : card.id?.startsWith('asc_') ? 3 : card.id?.startsWith('pact_') ? 4 : 1);

  const weights = MODULE_POSTURE_WEIGHTS[card.id];
  let score = weights ? (weights[posture] ?? 60) : 58;

  // Rarity weight
  if (card.rarity === 'EPIC') score += 14;
  else if (card.rarity === 'RARE') score += 7;
  else if (card.rarity === 'COMMON') score += 2;

  // Tier-2 Overclock Synergy always dominates
  if (tier === 2) {
    return {
      score: 200 + score * 0.2,
      tier,
      advancesActivePair: true,
      synergyName: card.name || card.id,
    };
  }

  // Tier-3 Infinite Ascension scaling
  if (tier === 3) {
    score += 10;
    if (card.id === 'asc_aegis_surge' && hp < maxHp) {
      score += (maxHp - hp) * 14;
    }
    return {
      score,
      tier,
      advancesActivePair: false,
      synergyName: '',
    };
  }

  // Tier-4 Void Pact dynamic risk/reward adjustment
  if (tier === 4) {
    if (card.id === 'pact_glass_cannon') {
      if (hp <= 2 || maxHp <= 3 || posture === AI_POSTURES.SURVIVE) {
        score = 10;
      } else if (hp >= 4) {
        score += 12;
      }
    } else if (card.id === 'pact_singularity_greed') {
      if (hp <= 2 || posture === AI_POSTURES.SURVIVE) {
        score = 18;
      }
    } else if (card.id === 'pact_chrono_overburn') {
      const leechStacks = owned.chrono_leech || 0;
      score += leechStacks * 8;
      if (hp <= 1) score -= 18;
    } else if (card.id === 'pact_apex_hunter') {
      if (hp <= 2 || posture === AI_POSTURES.SURVIVE) {
        score = 22;
      } else if (sim.wave >= 3) {
        score += 8;
      }
    }
    return {
      score,
      tier,
      advancesActivePair: false,
      synergyName: '',
    };
  }

  // Tier-1 Synergy pair progression & completion bonus
  const synInfo = evaluateSynergyAdvance(card.id, owned, activeSynergies);
  score += synInfo.bonus;

  // Reward finishing a module that is 1 stack away from maxStacks
  const currentStacks = card.currentStacks ?? (owned[card.id] || 0);
  const maxStacks = card.maxStacks || 3;
  if (currentStacks === maxStacks - 1 && synInfo.advancesActivePair) {
    score += 16;
  }

  // Situational hull top-up when moderately damaged
  if ((card.id === 'hull_nanites' || card.id === 'reactive_plating') && hp < maxHp) {
    score += (maxHp - hp) * 8;
  }

  return {
    score,
    tier,
    advancesActivePair: synInfo.advancesActivePair,
    synergyName: synInfo.synergyName,
  };
}

/**
 * Autonomous Strategic Brain decision engine for both `anomaly_event` and `upgrade_draft`.
 *
 * Priorities in `upgrade_draft`:
 * 1. Tier-2 Overclock Synergy (`tier === 2`)
 * 2. Emergency survival (`hull_nanites` / `reactive_plating` / `asc_aegis_surge`) when `hp <= 2`
 * 3. Modules advancing an active Synergy pair (`SYNERGY_CATALOG`)
 * 4. Posture-weighted Rarity/Synergy/Pact/Ascension scoring + smart `banish` & `reroll`
 *
 * @param {object} sim
 * @param {ReturnType<typeof createAIPilot>} pilot
 * @returns {{ kind: 'pick' | 'reroll' | 'banish' | 'anomaly', index: number, reason: string }}
 */
export function decideAIDraftAction(sim, pilot) {
  const activePilot = pilot || createAIPilot();
  const posture = activePilot.posture;

  // 1. Handle Sector Anomaly Dilemma
  if (sim?.status === 'anomaly_event') {
    const anomaly = sim.pendingAnomaly;
    const choices = Array.isArray(anomaly?.choices) ? anomaly.choices : [];
    if (choices.length === 0) {
      return { kind: 'anomaly', index: 0, reason: 'Resolving sector anomaly signal.' };
    }
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < choices.length; i += 1) {
      const s = scoreAnomalyChoice(choices[i], sim, posture);
      if (s > bestScore) {
        bestScore = s;
        bestIdx = i;
      }
    }
    const chosen = choices[bestIdx];
    return {
      kind: 'anomaly',
      index: bestIdx,
      reason: `Anomaly protocol (${posture}): selecting "${chosen.label || chosen.id}".`,
    };
  }

  // 2. Handle Tactical Upgrade Draft
  const offers = Array.isArray(sim?.pendingUpgrades) ? sim.pendingUpgrades : [];
  if (offers.length === 0) {
    return { kind: 'pick', index: 0, reason: 'Confirming default upgrade slot.' };
  }

  // Reset per-tick reroll/banish loop safety counter when moving to a new draft tick
  const tick = typeof sim.tick === 'number' ? sim.tick : 0;
  if (activePilot.lastDraftTick !== tick) {
    activePilot.lastDraftTick = tick;
    activePilot.draftNonPickCountOnTick = 0;
  }

  const p = sim.player || {};
  const hp = typeof p.hp === 'number' ? p.hp : 3;
  const maxHp = typeof p.maxHp === 'number' ? p.maxHp : 5;
  const rerolls = typeof p.rerolls === 'number' ? p.rerolls : (typeof sim.rerolls === 'number' ? sim.rerolls : 0);
  const banishes = typeof p.banishes === 'number' ? p.banishes : (typeof sim.banishes === 'number' ? sim.banishes : 0);

  // Score all offered cards
  const evaluations = new Array(offers.length);
  for (let i = 0; i < offers.length; i += 1) {
    evaluations[i] = scoreUpgradeCard(offers[i], sim, posture);
  }

  // Priority 1: Any Tier-2 Overclock Synergy
  let bestSynIdx = -1;
  let bestSynScore = -Infinity;
  for (let i = 0; i < offers.length; i += 1) {
    if (evaluations[i].tier === 2 && evaluations[i].score > bestSynScore) {
      bestSynScore = evaluations[i].score;
      bestSynIdx = i;
    }
  }
  if (bestSynIdx >= 0) {
    const card = offers[bestSynIdx];
    return {
      kind: 'pick',
      index: bestSynIdx,
      reason: `OVERCLOCK SYNERGY online — locking Tier-2 ${card.name || card.id}!`,
    };
  }

  // Priority 2: Emergency Hull / Aegis stabilization when hp <= 2
  if (hp <= 2) {
    let bestEmergIdx = -1;
    let bestEmergRank = 0;
    for (let i = 0; i < offers.length; i += 1) {
      const rank = EMERGENCY_SURVIVAL_PRIORITY[offers[i].id] || 0;
      if (rank > bestEmergRank) {
        bestEmergRank = rank;
        bestEmergIdx = i;
      }
    }
    if (bestEmergIdx >= 0) {
      const card = offers[bestEmergIdx];
      return {
        kind: 'pick',
        index: bestEmergIdx,
        reason: `Critical hull (${hp}/${maxHp} HP) — securing ${card.name || card.id} immediately.`,
      };
    }
  }

  // Priority 3: Strongest module advancing an active Synergy pair
  let bestPairIdx = -1;
  let bestPairScore = -Infinity;
  for (let i = 0; i < offers.length; i += 1) {
    if (evaluations[i].advancesActivePair && evaluations[i].score > bestPairScore) {
      bestPairScore = evaluations[i].score;
      bestPairIdx = i;
    }
  }

  // Find overall best card & weakest non-synergy Tier-1 card
  let bestIdx = 0;
  let bestScore = evaluations[0].score;
  let worstTier1Idx = -1;
  let worstTier1Score = Infinity;

  for (let i = 0; i < offers.length; i += 1) {
    const ev = evaluations[i];
    if (ev.score > bestScore) {
      bestScore = ev.score;
      bestIdx = i;
    }
    if (ev.tier === 1 && !ev.advancesActivePair && ev.score < worstTier1Score) {
      worstTier1Score = ev.score;
      worstTier1Idx = i;
    }
  }

  // Priority 3 lock-in if an active Synergy pair finisher dominates
  if (bestPairIdx >= 0 && evaluations[bestPairIdx].score >= bestScore - 4) {
    const card = offers[bestPairIdx];
    const synName = evaluations[bestPairIdx].synergyName;
    return {
      kind: 'pick',
      index: bestPairIdx,
      reason: `Advancing ${synName} synergy pair via ${card.name || card.id}.`,
    };
  }

  // Priority 4: Smart Banish or Reroll before settling on a weak spread (bounded per tick)
  const canModifyDraft = activePilot.draftNonPickCountOnTick < 2;
  if (canModifyDraft && banishes > 0 && worstTier1Idx >= 0 && worstTier1Score < 58 && bestScore < 84) {
    activePilot.draftNonPickCountOnTick += 1;
    const target = offers[worstTier1Idx];
    return {
      kind: 'banish',
      index: worstTier1Idx,
      reason: `Banishing low-fit ${target.name || target.id} to sharpen ${posture} build pool.`,
    };
  }

  if (canModifyDraft && rerolls > 0 && bestScore < 68 && bestPairIdx === -1) {
    activePilot.draftNonPickCountOnTick += 1;
    return {
      kind: 'reroll',
      index: 0,
      reason: `Sub-optimal draft spread (${Math.round(bestScore)} fit) — burning Reroll for synergy spike.`,
    };
  }

  // Commit best-fit Pick
  const chosen = offers[bestIdx];
  const chosenEval = evaluations[bestIdx];
  let reason;
  if (chosenEval.tier === 3) {
    reason = `Infinite Ascension scaling: stacking ${chosen.name || chosen.id} (${posture}).`;
  } else if (chosenEval.tier === 4) {
    reason = `High-stakes Void Pact accepted: ${chosen.name || chosen.id} for massive ${posture} spike!`;
  } else if (chosenEval.advancesActivePair) {
    reason = `Building toward ${chosenEval.synergyName} with ${chosen.name || chosen.id}.`;
  } else {
    reason = `Top ${posture} fit (${Math.round(chosenEval.score)}) — installing ${chosen.name || chosen.id}.`;
  }

  return {
    kind: 'pick',
    index: bestIdx,
    reason,
  };
}

/**
 * Generates short, punchy English esports-style AI broadcast callouts for high-impact events.
 * Uses a strict deterministic tick cooldown (`sim.tick`) so commentary never spams.
 *
 * @param {Array<object>} events
 * @param {object} sim
 * @param {ReturnType<typeof createAIPilot>} pilot
 * @returns {string | null}
 */
export function generateLiveCommentary(events, sim, pilot) {
  if (!sim || !pilot) return null;

  const tick = typeof sim.tick === 'number' ? sim.tick : 0;
  const sinceLast = tick - (pilot.lastCommentaryTick ?? -999);
  const evList = Array.isArray(events) ? events : [];
  const variantSeed = (tick + (sim.wave || 0) * 7 + (sim.kills || 0) * 3) >>> 0;

  let priorityLine = null;
  let normalLine = null;

  for (let i = 0; i < evList.length; i += 1) {
    const ev = evList[i];
    if (!ev || !ev.type) continue;

    if (
      ev.type === 'synergy_unlock' ||
      (ev.type === 'upgrade_pick' && typeof ev.id === 'string' && ev.id.startsWith('syn_'))
    ) {
      const def = typeof Upgrades.getUpgradeById === 'function' ? Upgrades.getUpgradeById(ev.id) : null;
      const name = (def && def.name) || ev.title || ev.id || 'Overclock Synergy';
      const lines = [
        `OVERCLOCK AWAKENED — ${name} is live! DPS output just broke the limiter.`,
        `${name} ONLINE! Full Tier-2 Overclock online — shredding the sector!`,
      ];
      priorityLine = lines[variantSeed % lines.length];
      break;
    }

    if (ev.type === 'boss_spawn') {
      const bossName = sim.boss?.name || ev.title || ev.id || 'APEX BOSS';
      const lines = [
        `APEX CONTACT! ${bossName} entering the arena — locking onto shield pylons!`,
        `${bossName} has breached the Rift! Shifting focus to priority weakpoints.`,
      ];
      priorityLine = lines[variantSeed % lines.length];
      break;
    }

    if (ev.type === 'boss_kill') {
      const lines = [
        `APEX ELIMINATED! Boss shattered — vacuuming the shard fountain!`,
        `TARGET OBLITERATED! Clean boss clear — pushing deeper into the Rift!`,
      ];
      priorityLine = lines[variantSeed % lines.length];
      break;
    }

    if (ev.type === 'boss_phase') {
      const phase = ev.value || sim.boss?.phase || 2;
      const lines = [
        `BOSS PHASE ${phase}! Bullet curtains accelerating — threading Chrono lanes!`,
        `PHASE ${phase} ESCALATION! Keeping clean perpendicular escapes locked in.`,
      ];
      normalLine = normalLine || lines[variantSeed % lines.length];
    } else if (ev.type === 'anomaly_resolve') {
      const lines = [
        `ANOMALY PACT SEALED — recalculating flight envelope for sector fallout.`,
        `Rift anomaly resolved! Adapting tryhard routing to the new modifiers.`,
      ];
      normalLine = normalLine || lines[variantSeed % lines.length];
    } else if (
      ev.type === 'grazing_nova' ||
      (ev.type === 'player_graze' && ev.id === 'grazing_nova')
    ) {
      const cleared = typeof ev.value === 'number' && ev.value > 0 ? ev.value : 0;
      normalLine =
        normalLine ||
        (cleared > 0
          ? `CLUTCH GRAZING NOVA! Vaporized ${cleared} hostile bolts at point-blank range!`
          : `GRAZING NOVA DETONATED! Turning enemy fire into radial counter-fire!`);
    } else if (ev.type === 'biome_shift') {
      const bName = sim.biome?.name || ev.title || 'Deep Rift';
      const loop = sim.loopCount || 1;
      if (loop > (pilot.lastLoopAnnounced || 1)) {
        pilot.lastLoopAnnounced = loop;
        priorityLine = `LOOP ${loop} ASCENSION! Entering ${bName} — enemies ascended, zero mercy!`;
        break;
      }
      normalLine = normalLine || `SECTOR JUMP: ${bName} — recalibrating hazard avoidance vectors.`;
    } else if (ev.type === 'upgrade_pick' && typeof ev.id === 'string' && ev.id.startsWith('pact_')) {
      const def = typeof Upgrades.getUpgradeById === 'function' ? Upgrades.getUpgradeById(ev.id) : null;
      const name = (def && def.name) || ev.id;
      normalLine = normalLine || `VOID PACT SIGNED: ${name}! High-risk, high-ceiling tryhard play!`;
    } else if (
      ev.type === 'player_dash' &&
      sim.player &&
      sim.player.hp === 1 &&
      (pilot.lastDangerLevel || 0) > 0.72
    ) {
      normalLine = normalLine || `1-HP CLUTCH PHASE-DASH! Threading lethal density on pure i-frames!`;
    }
  }

  // Check loop ascension directly on sim if no biome_shift event carried it
  if (!priorityLine && typeof sim.loopCount === 'number' && sim.loopCount > (pilot.lastLoopAnnounced || 1)) {
    pilot.lastLoopAnnounced = sim.loopCount;
    const bName = sim.biome?.name || 'Accretion Rim';
    priorityLine = `LOOP ${sim.loopCount} ASCENSION! Back into ${bName} at escalated Rift entropy!`;
  }

  // Check high combo milestones (25, 50, 75, 100, 150, 200...)
  const combo = sim.player?.combo || sim.combo || 0;
  if (!priorityLine && !normalLine && combo >= 25) {
    const nextMilestone =
      pilot.lastComboMilestone < 25
        ? 25
        : pilot.lastComboMilestone < 50
          ? 50
          : pilot.lastComboMilestone < 100
            ? 100
            : pilot.lastComboMilestone + 50;
    if (combo >= nextMilestone) {
      pilot.lastComboMilestone = nextMilestone;
      normalLine = `${nextMilestone}x COMBO STREAK! Razor-thin edge-grazing keeping the multiplier ablaze!`;
    }
  } else if (combo === 0 && pilot.lastComboMilestone > 0) {
    pilot.lastComboMilestone = 0;
  }

  if (priorityLine && sinceLast >= 90) {
    pilot.lastCommentaryTick = tick;
    return priorityLine;
  }
  if (normalLine && sinceLast >= 210) {
    pilot.lastCommentaryTick = tick;
    return normalLine;
  }
  return null;
}
