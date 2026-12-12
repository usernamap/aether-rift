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

const ENEMY_SPECS = Object.freeze({
  swarm: Object.freeze({
    radius: 13,
    baseHp: 18,
    speed: 158,
    color: '#ff4f8b',
    scoreValue: 100,
    fireInterval: 2.35,
    specialInterval: 0,
  }),
  sniper: Object.freeze({
    radius: 16,
    baseHp: 38,
    speed: 96,
    color: '#ffae33',
    scoreValue: 220,
    fireInterval: 3.1,
    specialInterval: 3.25,
  }),
  weaver: Object.freeze({
    radius: 19,
    baseHp: 58,
    speed: 80,
    color: '#b56bff',
    scoreValue: 280,
    fireInterval: 2.0,
    specialInterval: 4.4,
  }),
  fractal: Object.freeze({
    radius: 20,
    baseHp: 46,
    speed: 106,
    color: '#33f3c8',
    scoreValue: 200,
    fireInterval: 1.95,
    specialInterval: 0,
  }),
  juggernaut: Object.freeze({
    radius: 27,
    baseHp: 155,
    speed: 58,
    color: '#ff3b4e',
    scoreValue: 450,
    fireInterval: 2.1,
    specialInterval: 0,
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
    drones: [],
    dead: false,
  };
}

export function createEnemy(id, kind, x, y, waveNum = 1, difficultyConfig = DIFFICULTIES.standard) {
  const spec = ENEMY_SPECS[kind] || ENEMY_SPECS.swarm;
  const cfg = difficultyConfig || DIFFICULTIES.standard;
  const waveScale = 1 + Math.max(0, waveNum - 1) * 0.16;
  const hp = Math.max(1, Math.round(spec.baseHp * waveScale * (cfg.enemyHpMul ?? 1.0)));

  // Deterministic initial attack stagger derived from entity id
  const stagger = ((id * 37) % 100) * 0.01;
  const fireTimer = spec.fireInterval * (0.45 + stagger * 0.55);
  const specialTimer = spec.specialInterval > 0
    ? spec.specialInterval * (0.5 + stagger * 0.5)
    : 0;

  return {
    id,
    kind: ENEMY_SPECS[kind] ? kind : 'swarm',
    x,
    y,
    vx: 0,
    vy: 0,
    radius: spec.radius,
    hp,
    maxHp: hp,
    speed: spec.speed,
    color: spec.color,
    scoreValue: spec.scoreValue,
    angle: 0,
    fireTimer,
    fireInterval: spec.fireInterval,
    specialTimer,
    specialInterval: spec.specialInterval,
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
  color = '#ff3864'
) {
  return {
    id,
    ownerId,
    x1,
    y1,
    x2: x1 + Math.cos(angle) * length,
    y2: y1 + Math.sin(angle) * length,
    angle,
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
