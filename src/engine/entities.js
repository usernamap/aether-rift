import {
  ARENA_W,
  ARENA_H,
  PLAYER_RADIUS,
  PLAYER_GRAZE_RADIUS,
  CHRONO_MAX,
  DIFFICULTIES,
} from './constants.js';

export const MAX_BULLETS = 2000;
export const MAX_ENEMY_BULLETS = 1880;
export const MAX_WELLS = 6;
export const MAX_HAZARDS = 12;

export const ENEMY_ARCHETYPES = Object.freeze([
  'swarm',
  'sniper',
  'weaver',
  'fractal',
  'juggernaut',
  'lancer',
  'prism',
  'leech',
]);

export const ELITE_AFFIXES = Object.freeze({
  PHANTOM: Object.freeze({
    id: 'PHANTOM',
    label: 'PHANTOM',
    color: '#7df9ff',
    hpMul: 1.55,
    scoreMul: 2.25,
    speedMul: 1.15,
    cadenceMul: 0.92,
  }),
  VOLATILE: Object.freeze({
    id: 'VOLATILE',
    label: 'VOLATILE',
    color: '#ff5522',
    hpMul: 1.6,
    scoreMul: 2.25,
    speedMul: 1.04,
    cadenceMul: 0.95,
  }),
  GRAV_BOUND: Object.freeze({
    id: 'GRAV_BOUND',
    label: 'GRAV-BOUND',
    color: '#a855f7',
    hpMul: 1.8,
    scoreMul: 2.35,
    speedMul: 0.96,
    cadenceMul: 0.95,
  }),
  OVERCHARGED: Object.freeze({
    id: 'OVERCHARGED',
    label: 'OVERCHARGED',
    color: '#ffe64d',
    hpMul: 1.65,
    scoreMul: 2.4,
    speedMul: 1.08,
    cadenceMul: 0.65,
  }),
});

export const ELITE_AFFIX_IDS = Object.freeze([
  'PHANTOM',
  'VOLATILE',
  'GRAV_BOUND',
  'OVERCHARGED',
]);

const ENEMY_SPECS = Object.freeze({
  swarm: Object.freeze({
    radius: 13,
    baseHp: 18,
    speed: 158,
    color: '#ff4f8b',
    scoreValue: 100,
    fireInterval: 2.35,
    specialInterval: 0,
    auraRadius: 0,
  }),
  sniper: Object.freeze({
    radius: 16,
    baseHp: 38,
    speed: 96,
    color: '#ffae33',
    scoreValue: 220,
    fireInterval: 3.1,
    specialInterval: 3.25,
    auraRadius: 0,
  }),
  weaver: Object.freeze({
    radius: 19,
    baseHp: 58,
    speed: 80,
    color: '#b56bff',
    scoreValue: 280,
    fireInterval: 2.0,
    specialInterval: 4.4,
    auraRadius: 0,
  }),
  fractal: Object.freeze({
    radius: 20,
    baseHp: 46,
    speed: 106,
    color: '#33f3c8',
    scoreValue: 200,
    fireInterval: 1.95,
    specialInterval: 0,
    auraRadius: 0,
  }),
  juggernaut: Object.freeze({
    radius: 27,
    baseHp: 155,
    speed: 58,
    color: '#ff3b4e',
    scoreValue: 450,
    fireInterval: 2.1,
    specialInterval: 0,
    auraRadius: 0,
  }),
  lancer: Object.freeze({
    radius: 15,
    baseHp: 44,
    speed: 132,
    color: '#ff7b39',
    scoreValue: 240,
    fireInterval: 2.8,
    specialInterval: 2.7,
    auraRadius: 0,
  }),
  prism: Object.freeze({
    radius: 18,
    baseHp: 62,
    speed: 88,
    color: '#6ef7ff',
    scoreValue: 310,
    fireInterval: 2.15,
    specialInterval: 3.6,
    auraRadius: 0,
  }),
  leech: Object.freeze({
    radius: 17,
    baseHp: 54,
    speed: 92,
    color: '#c652ff',
    scoreValue: 270,
    fireInterval: 2.5,
    specialInterval: 0,
    auraRadius: 195,
  }),
});

export function createPlayer(difficultyConfig) {
  const cfg = difficultyConfig || DIFFICULTIES.standard;
  const maxHp = cfg.hp ?? 5;
  return {
    x: ARENA_W * 0.5,
    y: ARENA_H * 0.5,
    vx: 0,
    vy: 0,
    radius: PLAYER_RADIUS,
    grazeRadius: PLAYER_GRAZE_RADIUS,
    aimAngle: 0,
    aimByte: 128,
    hp: maxHp,
    maxHp,
    chrono: 40,
    chronoMax: CHRONO_MAX,
    chronoActive: false,
    dashTicks: 0,
    dashCooldown: 0,
    dashDirX: 1,
    dashDirY: 0,
    invulnTicks: 0,
    hitFlashTicks: 0,
    fireCooldown: 0,
    grazeCount: 0,
    grazeNovaCounter: 0,
    novaPulseTicks: 0,
    combo: 0,
    comboTimer: 0,
    maxCombo: 0,
    upgrades: {},
    synergies: [],
    pacts: [],
    ascensions: {},
    aegisShield: 0,
    critHits: 0,
    rerolls: 2,
    banishes: 2,
    banishedIds: [],
    drones: [],
    echoFireCounter: 0,
    lanceCounter: 0,
    plasmaChargeTicks: 0,
    arcCooldown: 0,
    horizonShotCounter: 0,
    slowedFactor: 1.0,
    dead: false,
  };
}

export function createEnemy(
  id,
  kind,
  x,
  y,
  waveNum = 1,
  difficultyConfig = DIFFICULTIES.standard,
  eliteAffix = null
) {
  const resolvedKind = ENEMY_SPECS[kind] ? kind : 'swarm';
  const spec = ENEMY_SPECS[resolvedKind];
  const cfg = difficultyConfig || DIFFICULTIES.standard;
  const w = Math.max(1, waveNum | 0);
  const loopExtra = Math.max(0, w - 10) * 0.06;
  const waveScale = 1 + Math.max(0, w - 1) * 0.16 + loopExtra;

  const affixSpec = eliteAffix && ELITE_AFFIXES[eliteAffix] ? ELITE_AFFIXES[eliteAffix] : null;
  const resolvedAffix = affixSpec ? affixSpec.id : null;

  const hpMul = (cfg.enemyHpMul ?? 1.0) * (affixSpec ? affixSpec.hpMul : 1.0);
  const hp = Math.max(1, Math.round(spec.baseHp * waveScale * hpMul));
  const scoreValue = Math.round(spec.scoreValue * (affixSpec ? affixSpec.scoreMul : 1.0));
  const speed = spec.speed * (affixSpec ? affixSpec.speedMul : 1.0);
  const cadenceMul = affixSpec ? affixSpec.cadenceMul : 1.0;
  const fireInterval = spec.fireInterval * cadenceMul;
  const specialInterval = spec.specialInterval > 0 ? spec.specialInterval * cadenceMul : 0;
  const radius = affixSpec ? Math.round(spec.radius * 1.18) : spec.radius;

  // Deterministic initial attack stagger derived from entity id
  const stagger = ((id * 37) % 100) * 0.01;
  const fireTimer = fireInterval * (0.45 + stagger * 0.55);
  const specialTimer = specialInterval > 0
    ? specialInterval * (0.5 + stagger * 0.5)
    : 0;

  return {
    id,
    kind: resolvedKind,
    eliteAffix: resolvedAffix,
    affixColor: affixSpec ? affixSpec.color : null,
    affixTimer: resolvedAffix === 'PHANTOM' ? 2.4 + stagger * 1.2 : 0,
    x,
    y,
    vx: 0,
    vy: 0,
    radius,
    hp,
    maxHp: hp,
    speed,
    color: spec.color,
    scoreValue,
    angle: 0,
    fireTimer,
    fireInterval,
    specialTimer,
    specialInterval,
    auraRadius: spec.auraRadius + (resolvedAffix === 'GRAV_BOUND' ? 25 : 0),
    chargeState: 'idle',
    chargeTicks: 0,
    chargeDirX: 0,
    chargeDirY: 0,
    chargeAngle: 0,
    burstPhase: 0,
    strafeDir: id % 2 === 0 ? 1 : -1,
    splitGen: 0,
    age: 0,
    hitFlashTicks: 0,
    spawnAnimTicks: 16,
    dead: false,
  };
}

export function createBullet(
  id,
  owner,
  x,
  y,
  vx,
  vy,
  radius = 4,
  damage = 1,
  color = '#ff5a91',
  flags = {}
) {
  const f = flags || {};
  const isPlayer = owner === 'player';
  return {
    id,
    owner,
    x,
    y,
    prevX: x,
    prevY: y,
    vx,
    vy,
    radius,
    damage,
    color,
    grazed: false,
    ttlTicks: f.ttlTicks !== undefined ? f.ttlTicks : (isPlayer ? 115 : 320),
    age: 0,
    bouncesLeft: f.bouncesLeft || 0,
    bouncesDone: 0,
    gravityAffected: f.gravityAffected !== undefined ? f.gravityAffected : true,
    gravityMul: f.gravityMul !== undefined ? f.gravityMul : (isPlayer ? 0.42 : 1.0),
    pierce: Boolean(f.pierce),
    riftWake: Boolean(f.riftWake),
    gravityTether: f.gravityTether || 0,
    voidAnchor: f.voidAnchor || 0,
    prismSplit: Boolean(f.prismSplit),
    prismSplitGen: f.prismSplitGen || 0,
    prismSplitTicks: f.prismSplitTicks || 0,
    prismBeam: Boolean(f.prismBeam),
    horizonOrb: Boolean(f.horizonOrb),
    lance: Boolean(f.lance),
    homingShard: Boolean(f.homingShard),
    crit: Boolean(f.crit),
    hitCooldown: 0,
    flags: { ...f },
    dead: false,
  };
}

export function createGravityWell(
  id,
  x,
  y,
  mass = 750,
  radius = 155,
  sign = 1,
  ttlTicks = 480
) {
  const normalizedSign = sign < 0 ? -1 : 1;
  return {
    id,
    x,
    y,
    mass,
    radius,
    sign: normalizedSign,
    ttlTicks,
    maxTtlTicks: ttlTicks,
    age: 0,
    color: normalizedSign < 0 ? '#ff6a3d' : '#7c4dff',
    dead: false,
  };
}

export function createShard(id, x, y, vx, vy, value = 40) {
  return {
    id,
    x,
    y,
    vx,
    vy,
    value,
    radius: 6,
    ttlTicks: 480,
    age: 0,
    magnetized: false,
    color: '#4cf8ff',
    dead: false,
  };
}

export function createLaser(
  id,
  ownerId,
  x1,
  y1,
  angle,
  length = 1500,
  telegraphTicks = 50,
  activeTicks = 18,
  width = 10,
  damage = 1,
  color = '#ff3864',
  angularVel = 0
) {
  return {
    id,
    ownerId,
    x1,
    y1,
    x2: x1 + Math.cos(angle) * length,
    y2: y1 + Math.sin(angle) * length,
    angle,
    angularVel,
    length,
    width,
    damage,
    color,
    state: 'telegraph',
    telegraphTicks,
    maxTelegraphTicks: telegraphTicks,
    activeTicks,
    maxActiveTicks: activeTicks,
    fadeTicks: 12,
    maxFadeTicks: 12,
    grazed: false,
    dead: false,
  };
}

const VALID_HAZARD_KINDS = new Set([
  'solar_flare',
  'phase_rift',
  'temporal_drift',
  'pulsar_beam',
  'shockwave_ring',
  'laser_gate',
  'meteor',
  'aegis_pod',
]);

export function createHazard(
  id,
  kind,
  x,
  y,
  angle = 0,
  radius = 90,
  width = 46,
  telegraphTicks = 60,
  activeTicks = 120,
  extra = null
) {
  const resolvedKind = VALID_HAZARD_KINDS.has(kind) ? kind : 'solar_flare';
  const isTelegraph = telegraphTicks > 0;
  const color =
    resolvedKind === 'solar_flare'
      ? '#ff8a3d'
      : resolvedKind === 'phase_rift'
        ? '#2ef2b8'
        : resolvedKind === 'pulsar_beam'
          ? '#a78bfa'
          : resolvedKind === 'shockwave_ring'
            ? '#22d3ee'
            : resolvedKind === 'laser_gate'
              ? '#34d399'
              : resolvedKind === 'meteor'
                ? '#ff9d3b'
                : resolvedKind === 'aegis_pod'
                  ? '#34d399'
                  : '#9cd8ff';
  const isBeam =
    resolvedKind === 'solar_flare' ||
    resolvedKind === 'pulsar_beam' ||
    resolvedKind === 'laser_gate';
  const length = isBeam ? 1600 : 0;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const ex = extra && typeof extra === 'object' ? extra : {};

  return {
    id,
    kind: resolvedKind,
    x,
    y,
    vx: Number.isFinite(ex.vx) ? ex.vx : 0,
    vy: Number.isFinite(ex.vy) ? ex.vy : 0,
    x1: isBeam ? x - cosA * (length * 0.5) : x,
    y1: isBeam ? y - sinA * (length * 0.5) : y,
    x2: isBeam ? x + cosA * (length * 0.5) : x,
    y2: isBeam ? y + sinA * (length * 0.5) : y,
    angle,
    angularVel: Number.isFinite(ex.angularVel) ? ex.angularVel : 0,
    length,
    radius,
    maxRadius: Number.isFinite(ex.maxRadius) ? ex.maxRadius : 780,
    expandSpeed: Number.isFinite(ex.expandSpeed) ? ex.expandSpeed : 210,
    ringWidth: Number.isFinite(ex.ringWidth) ? ex.ringWidth : 24,
    gapAngle: Number.isFinite(ex.gapAngle) ? ex.gapAngle : 0,
    gapArc: Number.isFinite(ex.gapArc) ? ex.gapArc : 0.78,
    width,
    ownerLabel: typeof ex.ownerLabel === 'string' ? ex.ownerLabel : '',
    state: isTelegraph ? 'telegraph' : 'active',
    telegraphTicks,
    maxTelegraphTicks: telegraphTicks,
    activeTicks,
    maxActiveTicks: activeTicks,
    timer: isTelegraph ? telegraphTicks : activeTicks,
    maxTimer: isTelegraph ? telegraphTicks : activeTicks,
    pulseTimer: 0,
    age: 0,
    grazed: false,
    color: ex.color || color,
    dead: false,
  };
}

export function pushBulletCapped(sim, bullet) {
  const maxTotal = sim.maxBullets || MAX_BULLETS;
  const cap = bullet.owner === 'player' ? maxTotal : Math.min(MAX_ENEMY_BULLETS, maxTotal);
  if (sim.bullets.length >= cap) {
    return null;
  }
  sim.bullets.push(bullet);
  return bullet;
}

export function pushWellCapped(sim, well) {
  if (sim.wells.length >= MAX_WELLS) {
    // Expire oldest well deterministically to maintain clean spacetime density
    let oldestIdx = 0;
    for (let i = 1; i < sim.wells.length; i++) {
      if (sim.wells[i].ttlTicks < sim.wells[oldestIdx].ttlTicks) {
        oldestIdx = i;
      }
    }
    sim.wells[oldestIdx].dead = true;
  }
  sim.wells.push(well);
  return well;
}

export function pushHazardCapped(sim, hazard) {
  if (!Array.isArray(sim.hazards)) {
    sim.hazards = [];
  }
  if (sim.hazards.length >= MAX_HAZARDS) {
    let oldestIdx = 0;
    for (let i = 1; i < sim.hazards.length; i++) {
      if (sim.hazards[i].age > sim.hazards[oldestIdx].age) {
        oldestIdx = i;
      }
    }
    sim.hazards[oldestIdx].dead = true;
  }
  sim.hazards.push(hazard);
  return hazard;
}
