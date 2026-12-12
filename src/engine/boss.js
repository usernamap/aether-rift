import {
  ARENA_W,
  ARENA_H,
  CHRONO_MAX,
  CHRONO_KILL_GAIN,
} from './constants.js';
import { clampArena } from './physics.js';
import { getBiomeForWave } from './biomes.js';
import {
  createBullet,
  createGravityWell,
  createShard,
  createLaser,
  createHazard,
  pushBulletCapped,
  pushWellCapped,
  pushHazardCapped,
} from './entities.js';
import {
  getChronoGainMultiplier,
  getPlayerScoreMultiplier,
  getPlayerBossDamageMultiplier,
} from './upgrades.js';

const TWO_PI = Math.PI * 2;

const CHRONOS_QUADRANTS = Object.freeze([
  Object.freeze({ x: 255, y: 185 }),
  Object.freeze({ x: ARENA_W - 255, y: 185 }),
  Object.freeze({ x: ARENA_W - 255, y: ARENA_H - 185 }),
  Object.freeze({ x: 255, y: ARENA_H - 185 }),
]);

export const BOSS_CATALOG = Object.freeze({
  architect: Object.freeze({
    bossId: 'architect',
    name: 'THE SINGULARITY ARCHITECT',
    radius: 42,
    color: '#d946ff',
    pylonColor: '#3cf2ff',
    baseHp: 950,
    hpPerTier: 550,
  }),
  helios: Object.freeze({
    bossId: 'helios',
    name: 'HELIOS VORTEX',
    radius: 46,
    color: '#ff8a3d',
    pylonColor: '#ffd166',
    baseHp: 1120,
    hpPerTier: 560,
  }),
  chronos: Object.freeze({
    bossId: 'chronos',
    name: 'CHRONOS WEAVER',
    radius: 38,
    color: '#2ef2b8',
    pylonColor: '#5cff9d',
    baseHp: 1040,
    hpPerTier: 540,
  }),
  leviathan: Object.freeze({
    bossId: 'leviathan',
    name: 'FRACTAL LEVIATHAN',
    radius: 44,
    color: '#7cc8ff',
    pylonColor: '#9cd8ff',
    baseHp: 1240,
    hpPerTier: 600,
  }),
  sovereign: Object.freeze({
    bossId: 'sovereign',
    name: 'THE NULL SOVEREIGN',
    radius: 48,
    color: '#ff44cc',
    pylonColor: '#ffd166',
    baseHp: 1450,
    hpPerTier: 660,
  }),
});

function hasPact(player, pactId) {
  return Boolean(player && Array.isArray(player.pacts) && player.pacts.includes(pactId));
}

function getEnemyBulletSpeedMul(sim) {
  const diffMul = sim.difficultyConfig?.bulletSpeedMul ?? 1.0;
  const mutMul = sim.activeMutator?.bulletSpeedMul ?? 1.0;
  const greedMul = hasPact(sim.player, 'pact_singularity_greed') ? 1.18 : 1.0;
  return diffMul * mutMul * greedMul;
}

function getAscendedCadenceMul(boss) {
  const extraLoops = Math.max(0, (boss.loopCount || 1) - 1);
  return Math.max(0.64, 1 - extraLoops * 0.12);
}

function createPylons(sim, boss, count, hpPerPylon, options = {}) {
  const pylons = [];
  const baseOrbit = options.orbitRadius || 92;
  const altOrbit = options.altOrbitRadius || baseOrbit;
  const radius = options.radius || 15;
  const color = options.color || '#3cf2ff';

  for (let i = 0; i < count; i++) {
    const angleOffset = (i * TWO_PI) / count;
    const orbitRadius = i % 2 === 0 ? baseOrbit : altOrbit;
    const angle = boss.pylonAngle + angleOffset;
    pylons.push({
      id: sim.nextEntityId++,
      angleOffset,
      orbitRadius,
      x: boss.x + Math.cos(angle) * orbitRadius,
      y: boss.y + Math.sin(angle) * orbitRadius,
      radius,
      hp: hpPerPylon,
      maxHp: hpPerPylon,
      alive: true,
      dead: false,
      hitFlashTicks: 0,
      color,
    });
  }
  return pylons;
}

function countAlivePylons(boss) {
  let alive = 0;
  for (let i = 0; i < boss.pylons.length; i++) {
    if (boss.pylons[i].alive && !boss.pylons[i].dead) alive++;
  }
  return alive;
}

function updatePylonPositions(boss) {
  for (let i = 0; i < boss.pylons.length; i++) {
    const p = boss.pylons[i];
    if (!p.alive || p.dead) continue;
    const angle = boss.pylonAngle + p.angleOffset;
    p.x = boss.x + Math.cos(angle) * p.orbitRadius;
    p.y = boss.y + Math.sin(angle) * p.orbitRadius;
    if (p.hitFlashTicks > 0) p.hitFlashTicks -= 1;
  }
}

function spawnBossWell(sim, boss, sign, eventsOut) {
  const angle = sim.prng.range(0, TWO_PI);
  const dist = sim.prng.range(170, 290);
  const wx = Math.max(150, Math.min(ARENA_W - 150, boss.x + Math.cos(angle) * dist));
  const wy = Math.max(120, Math.min(ARENA_H - 120, boss.y + Math.sin(angle) * dist));
  const well = createGravityWell(
    sim.nextEntityId++,
    wx,
    wy,
    820 + boss.tier * 120,
    165,
    sign,
    420
  );
  pushWellCapped(sim, well);
  eventsOut.push({
    type: 'well_spawn',
    x: well.x,
    y: well.y,
    value: well.sign,
    color: well.color,
    id: well.id,
  });
  return well;
}

function ensureSovereignBinaryWells(sim, boss, eventsOut) {
  if (!Array.isArray(boss.binaryWellIds)) {
    boss.binaryWellIds = [];
  }
  const activeWells = [];
  for (let i = 0; i < sim.wells.length; i++) {
    const w = sim.wells[i];
    if (!w.dead && boss.binaryWellIds.includes(w.id)) {
      activeWells.push(w);
    }
  }

  while (activeWells.length < 2) {
    const idx = activeWells.length;
    const sign = idx === 0 ? 1 : -1;
    const a = boss.binaryAngle + idx * Math.PI;
    const wx = Math.max(95, Math.min(ARENA_W - 95, boss.x + Math.cos(a) * 175));
    const wy = Math.max(95, Math.min(ARENA_H - 95, boss.y + Math.sin(a) * 175));
    const well = createGravityWell(
      sim.nextEntityId++,
      wx,
      wy,
      900 + boss.phase * 150,
      170,
      sign,
      2400
    );
    well.bossBinary = true;
    pushWellCapped(sim, well);
    activeWells.push(well);
    if (eventsOut) {
      eventsOut.push({
        type: 'well_spawn',
        x: well.x,
        y: well.y,
        value: well.sign,
        color: well.color,
        id: well.id,
      });
    }
  }

  boss.binaryWellIds = activeWells.map((w) => w.id);
  const orbitR = boss.phase === 3 ? 195 : 165;
  for (let i = 0; i < activeWells.length; i++) {
    const w = activeWells[i];
    const a = boss.binaryAngle + i * Math.PI;
    w.x = Math.max(85, Math.min(ARENA_W - 85, boss.x + Math.cos(a) * orbitR));
    w.y = Math.max(85, Math.min(ARENA_H - 85, boss.y + Math.sin(a) * orbitR));
    w.mass = 880 + boss.phase * 160 + (boss.loopCount - 1) * 140;
    w.ttlTicks = Math.max(w.ttlTicks, 600);
  }
}

function spawnBossRadialBurst(sim, boss, count, speed, angleOffset, color, flags = {}) {
  const speedMul = getEnemyBulletSpeedMul(sim);
  const finalSpeed = speed * speedMul;
  const f = { gravityMul: 0.9, ttlTicks: 340, ...flags };
  for (let i = 0; i < count; i++) {
    const a = angleOffset + (i * TWO_PI) / count;
    const vx = Math.cos(a) * finalSpeed;
    const vy = Math.sin(a) * finalSpeed;
    pushBulletCapped(
      sim,
      createBullet(
        sim.nextEntityId++,
        'enemy',
        boss.x + Math.cos(a) * (boss.radius + 6),
        boss.y + Math.sin(a) * (boss.radius + 6),
        vx,
        vy,
        f.bulletRadius || 5,
        1,
        color,
        f
      )
    );
  }
}

function spawnBossAimedFan(sim, boss, count, spread, speed, color, originX = boss.x, originY = boss.y, flags = {}) {
  const speedMul = getEnemyBulletSpeedMul(sim);
  const finalSpeed = speed * speedMul;
  const dx = sim.player.x - originX;
  const dy = sim.player.y - originY;
  const baseAngle = Math.atan2(dy, dx);
  const half = (count - 1) * 0.5;
  const offsetR = originX === boss.x && originY === boss.y ? boss.radius + 6 : 16;
  const f = { gravityMul: 0.75, ttlTicks: 320, ...flags };

  for (let i = 0; i < count; i++) {
    const a = baseAngle + (i - half) * spread;
    pushBulletCapped(
      sim,
      createBullet(
        sim.nextEntityId++,
        'enemy',
        originX + Math.cos(a) * offsetR,
        originY + Math.sin(a) * offsetR,
        Math.cos(a) * finalSpeed,
        Math.sin(a) * finalSpeed,
        f.bulletRadius || 5,
        1,
        color,
        f
      )
    );
  }
}

function spawnBossLaser(sim, boss, angle, telegraphTicks, activeTicks, width = 14, color = '#ff2e7a', angularVel = 0) {
  const laser = createLaser(
    sim.nextEntityId++,
    boss.id,
    boss.x,
    boss.y,
    angle,
    1550,
    telegraphTicks,
    activeTicks,
    width,
    1,
    color,
    angularVel
  );
  sim.lasers.push(laser);
  return laser;
}

function performChronosBlink(sim, boss, eventsOut) {
  const prevX = boss.x;
  const prevY = boss.y;

  // Choose a quadrant distinct from current and preferably away from player
  const candidates = [];
  for (let i = 0; i < CHRONOS_QUADRANTS.length; i++) {
    if (i === boss.quadrantIndex) continue;
    const q = CHRONOS_QUADRANTS[i];
    const pdx = q.x - sim.player.x;
    const pdy = q.y - sim.player.y;
    const distSq = pdx * pdx + pdy * pdy;
    candidates.push({ idx: i, q, safe: distSq >= 190 * 190 });
  }
  const safePool = candidates.filter((c) => c.safe);
  const pool = safePool.length > 0 ? safePool : candidates;
  const chosen = pool[sim.prng.int(0, pool.length - 1)] || candidates[0];

  boss.quadrantIndex = chosen.idx;
  boss.x = chosen.q.x;
  boss.y = chosen.q.y;
  boss.vx = 0;
  boss.vy = 0;

  // Leave a mirage clone at the departure anchor
  const maxClones = Math.min(4, boss.phase + (boss.ascended ? 1 : 0));
  boss.clones.push({
    id: sim.nextEntityId++,
    x: prevX,
    y: prevY,
    angle: Math.atan2(sim.player.y - prevY, sim.player.x - prevX),
    fireTimer: 0.65,
    ttlTicks: 270,
    maxTtlTicks: 270,
    alpha: 0.85,
  });
  while (boss.clones.length > maxClones) {
    boss.clones.shift();
  }

  eventsOut.push({
    type: 'boss_blink',
    x: prevX,
    y: prevY,
    toX: boss.x,
    toY: boss.y,
    color: '#2ef2b8',
    intensity: 1.6,
    id: boss.id,
  });
}

function triggerPhaseTransition(sim, boss, nextPhase, eventsOut) {
  boss.phase = nextPhase;
  boss.phaseFlashTicks = 30;
  sim.hitStopTicks = Math.max(sim.hitStopTicks, 5);
  sim.shakeIntensity = Math.max(sim.shakeIntensity, 14);

  eventsOut.push({
    type: 'boss_phase',
    x: boss.x,
    y: boss.y,
    value: nextPhase,
    bossId: boss.bossId,
    bossName: boss.name,
    intensity: 1.8,
    id: boss.id,
  });

  const enemyHpMul = sim.difficultyConfig?.enemyHpMul ?? 1.0;
  const loopMul = boss.ascended ? Math.pow(1.25, boss.loopCount - 1) : 1.0;

  if (boss.bossId === 'architect') {
    if (nextPhase === 2) {
      spawnBossRadialBurst(sim, boss, 16, 215, boss.spiralAngle, '#ff66d9');
      spawnBossWell(sim, boss, 1, eventsOut);
      if (countAlivePylons(boss) === 0) {
        const pylonHp = Math.round((95 + (boss.tier - 1) * 40) * enemyHpMul * loopMul);
        boss.pylons = createPylons(sim, boss, 2, pylonHp, { color: '#3cf2ff' });
      }
    } else if (nextPhase === 3) {
      spawnBossRadialBurst(sim, boss, 22, 240, boss.spiralAngle, '#ff335c');
      spawnBossWell(sim, boss, 1, eventsOut);
      spawnBossWell(sim, boss, -1, eventsOut);
      boss.attackTimer = 0.25;
      boss.wellTimer = 2.6;
      boss.laserTimer = 2.2;
    }
  } else if (boss.bossId === 'helios') {
    if (nextPhase === 2) {
      spawnBossRadialBurst(sim, boss, 18, 230, boss.spiralAngle, '#ff8a3d');
      spawnBossRadialBurst(sim, boss, 12, 165, boss.spiralAngle + 0.25, '#ffd166');
      boss.laserTimer = 0.55;
    } else if (nextPhase === 3) {
      spawnBossRadialBurst(sim, boss, 24, 250, boss.spiralAngle, '#ff4e2a');
      if (countAlivePylons(boss) === 0) {
        const pylonHp = Math.round((115 + (boss.tier - 1) * 42) * enemyHpMul * loopMul);
        boss.pylons = createPylons(sim, boss, 2, pylonHp, { orbitRadius: 86, color: '#ffd166' });
      }
      boss.laserTimer = 0.4;
      boss.attackTimer = 0.3;
    }
  } else if (boss.bossId === 'chronos') {
    performChronosBlink(sim, boss, eventsOut);
    spawnBossRadialBurst(sim, boss, nextPhase === 3 ? 20 : 14, 245, boss.spiralAngle, '#2ef2b8');
    spawnBossRadialBurst(sim, boss, nextPhase === 3 ? 16 : 10, 165, boss.spiralAngle + 0.18, '#a6ffe5');
    if (nextPhase === 3) {
      const drift = createHazard(
        sim.nextEntityId++,
        'temporal_drift',
        ARENA_W * 0.5,
        ARENA_H * 0.5,
        0,
        145,
        0,
        36,
        240
      );
      pushHazardCapped(sim, drift);
      boss.blinkTimer = 1.6;
    }
  } else if (boss.bossId === 'leviathan') {
    const pylonHp = Math.round((105 + (boss.tier - 1) * 44) * enemyHpMul * loopMul);
    if (nextPhase === 2) {
      spawnBossRadialBurst(sim, boss, 14, 220, boss.spiralAngle, '#7cc8ff', {
        prismSplit: true,
        prismSplitTicks: 42,
      });
      if (countAlivePylons(boss) <= 1) {
        boss.pylons = createPylons(sim, boss, 3, pylonHp, {
          orbitRadius: 84,
          altOrbitRadius: 112,
          radius: 17,
          color: '#9cd8ff',
        });
      }
    } else if (nextPhase === 3) {
      spawnBossRadialBurst(sim, boss, 20, 235, boss.spiralAngle, '#9cd8ff');
      if (countAlivePylons(boss) <= 1) {
        boss.pylons = createPylons(sim, boss, 4, pylonHp, {
          orbitRadius: 84,
          altOrbitRadius: 114,
          radius: 17,
          color: '#c699ff',
        });
      }
      boss.laserTimer = 1.2;
    }
  } else {
    // Null Sovereign
    ensureSovereignBinaryWells(sim, boss, eventsOut);
    if (nextPhase === 2) {
      spawnBossRadialBurst(sim, boss, 18, 225, boss.spiralAngle, '#ff44cc', { gravityMul: 1.3 });
      spawnBossRadialBurst(sim, boss, 14, 175, boss.spiralAngle + 0.2, '#ffd166', { gravityMul: 1.25 });
      boss.laserTimer = 0.7;
    } else if (nextPhase === 3) {
      spawnBossRadialBurst(sim, boss, 24, 245, boss.spiralAngle, '#ff44cc', { gravityMul: 1.35 });
      spawnBossRadialBurst(sim, boss, 18, 185, boss.spiralAngle + 0.14, '#ffd166', { gravityMul: 1.3 });
      if (countAlivePylons(boss) === 0) {
        const pylonHp = Math.round((125 + (boss.tier - 1) * 45) * enemyHpMul * loopMul);
        boss.pylons = createPylons(sim, boss, 4, pylonHp, {
          orbitRadius: 98,
          radius: 16,
          color: '#ffd166',
        });
      }
      boss.laserTimer = 0.6;
      boss.attackTimer = 0.22;
    }
  }
}

export function checkBossPhaseTransition(sim, boss, eventsOut = []) {
  if (!boss || boss.dead) return;
  if (boss.hp <= 0) {
    killBoss(sim, boss, eventsOut);
    return;
  }

  const ratio = boss.hp / boss.maxHp;
  const targetPhase = ratio <= 0.33 ? 3 : (ratio <= 0.66 ? 2 : 1);
  while (boss.phase < targetPhase) {
    triggerPhaseTransition(sim, boss, boss.phase + 1, eventsOut);
  }
}

export function killBoss(sim, boss, eventsOut = []) {
  if (!boss || boss.dead) return;
  boss.hp = 0;
  boss.dead = true;

  // Mark remaining pylons destroyed
  for (let i = 0; i < boss.pylons.length; i++) {
    boss.pylons[i].alive = false;
    boss.pylons[i].dead = true;
  }

  // Clean up Chronos clones & Sovereign binary wells
  if (Array.isArray(boss.clones)) {
    boss.clones.length = 0;
  }
  if (Array.isArray(boss.binaryWellIds) && boss.binaryWellIds.length > 0) {
    for (let i = 0; i < sim.wells.length; i++) {
      if (boss.binaryWellIds.includes(sim.wells[i].id)) {
        sim.wells[i].dead = true;
      }
    }
    boss.binaryWellIds.length = 0;
  }

  // Score & kills reward
  const comboMul = 1 + Math.min(4.0, (sim.player.combo || 0) * 0.1);
  const playerScoreMul = typeof getPlayerScoreMultiplier === 'function'
    ? getPlayerScoreMultiplier(sim.player)
    : 1.0;
  const mutScoreMul = sim.activeMutator?.scoreMul ?? 1.0;
  const scoreAward = Math.round(
    2500 * boss.tier * (sim.difficultyConfig?.scoreMul ?? 1.0) * comboMul * playerScoreMul * mutScoreMul
  );
  sim.score += scoreAward;
  sim.kills += 1;

  // Reward +1 Reroll on every Boss defeat
  sim.player.rerolls = (sim.player.rerolls || 0) + 1;
  sim.rerolls = sim.player.rerolls;

  // Combo & Chrono surge
  sim.player.combo = (sim.player.combo || 0) + 5;
  sim.player.comboTimer = 4.5;
  if (sim.player.combo > sim.player.maxCombo) {
    sim.player.maxCombo = sim.player.combo;
  }
  const chronoGainMul = typeof getChronoGainMultiplier === 'function'
    ? getChronoGainMultiplier(sim.player)
    : (1 + 0.5 * (sim.player.upgrades?.chrono_leech || 0));
  const chronoBonus = CHRONO_KILL_GAIN * 4 * chronoGainMul;
  const chronoCap = sim.player.chronoMax || CHRONO_MAX;
  sim.player.chrono = Math.min(chronoCap, sim.player.chrono + chronoBonus);

  // Fountain of high-value energy shards
  const shardCount = 14 + Math.min(8, (boss.loopCount - 1) * 2);
  for (let i = 0; i < shardCount; i++) {
    const a = (i * TWO_PI) / shardCount;
    const spd = 130 + (i % 3) * 45;
    sim.shards.push(
      createShard(
        sim.nextEntityId++,
        boss.x + Math.cos(a) * 18,
        boss.y + Math.sin(a) * 18,
        Math.cos(a) * spd,
        Math.sin(a) * spd,
        85 + boss.tier * 10
      )
    );
  }

  // Bullet cancel reward & clear pending boss escorts
  for (let i = 0; i < sim.bullets.length; i++) {
    if (sim.bullets[i].owner === 'enemy') {
      sim.bullets[i].dead = true;
    }
  }
  for (let i = 0; i < sim.lasers.length; i++) {
    if (sim.lasers[i].ownerId === boss.id) {
      sim.lasers[i].dead = true;
    }
  }
  if (Array.isArray(sim.wavePendingSpawns)) {
    sim.wavePendingSpawns.length = 0;
  }
  for (let i = 0; i < sim.enemies.length; i++) {
    sim.enemies[i].dead = true;
  }

  sim.hitStopTicks = Math.max(sim.hitStopTicks, 10);
  sim.shakeIntensity = Math.max(sim.shakeIntensity, 22);

  eventsOut.push({
    type: 'boss_kill',
    x: boss.x,
    y: boss.y,
    value: scoreAward,
    bossId: boss.bossId,
    bossName: boss.name,
    loopCount: boss.loopCount,
    rerollAwarded: 1,
    intensity: 2.5,
    id: boss.id,
  });

  sim.boss = null;
}

export function createBoss(sim, waveNum = 3) {
  const biomeInfo = getBiomeForWave(waveNum);
  const bossId = biomeInfo.biome?.bossId || 'architect';
  const spec = BOSS_CATALOG[bossId] || BOSS_CATALOG.architect;

  const tier = Math.max(1, Math.floor(waveNum / 3));
  const loopCount = Math.max(1, biomeInfo.loopCount || 1);
  const ascended = loopCount >= 2;
  const loopHpMul = ascended ? Math.pow(1.36, loopCount - 1) : 1.0;
  const enemyHpMul = sim.difficultyConfig?.enemyHpMul ?? 1.0;
  const maxHp = Math.round((spec.baseHp + (tier - 1) * spec.hpPerTier) * enemyHpMul * loopHpMul);

  const name = ascended ? `${spec.name} · ASCENDED ${loopCount}` : spec.name;
  const startX = bossId === 'chronos' ? CHRONOS_QUADRANTS[0].x : ARENA_W * 0.5;
  const startY = bossId === 'chronos' ? CHRONOS_QUADRANTS[0].y : 155;

  const boss = {
    id: sim.nextEntityId++,
    bossId: spec.bossId,
    kind: spec.bossId,
    name,
    baseName: spec.name,
    tier,
    loopCount,
    ascended,
    waveNum,
    x: startX,
    y: startY,
    vx: 0,
    vy: 0,
    radius: spec.radius,
    hp: maxHp,
    maxHp,
    phase: 1,
    pylons: [],
    pylonAngle: 0,
    clones: [],
    quadrantIndex: 0,
    blinkTimer: 3.4,
    binaryWellIds: [],
    binaryAngle: 0,
    nodeFireTimer: 2.2,
    laserSweepSign: 1,
    attackTimer: 0.75,
    burstTimer: 2.4,
    wellTimer: 4.5,
    laserTimer: bossId === 'helios' ? 1.8 : (bossId === 'sovereign' ? 2.8 : 4.8),
    wellSignToggle: 1,
    spiralAngle: 0,
    counterSpiralAngle: 0,
    moveTime: 0,
    hitFlashTicks: 0,
    phaseFlashTicks: 0,
    color: spec.color,
    dead: false,
  };

  const pylonHp = Math.round((110 + (tier - 1) * 45) * enemyHpMul * (ascended ? Math.pow(1.25, loopCount - 1) : 1.0));
  if (bossId === 'architect') {
    const pylonCount = tier >= 2 || ascended ? 4 : 3;
    boss.pylons = createPylons(sim, boss, pylonCount, pylonHp, {
      orbitRadius: 92,
      radius: 15,
      color: spec.pylonColor,
    });
  } else if (bossId === 'helios') {
    const pylonCount = ascended ? 3 : 2;
    boss.pylons = createPylons(sim, boss, pylonCount, pylonHp, {
      orbitRadius: 86,
      radius: 15,
      color: spec.pylonColor,
    });
  } else if (bossId === 'leviathan') {
    boss.pylons = createPylons(sim, boss, 4, Math.round(pylonHp * 0.95), {
      orbitRadius: 84,
      altOrbitRadius: 112,
      radius: 17,
      color: spec.pylonColor,
    });
  } else if (bossId === 'sovereign') {
    boss.pylons = createPylons(sim, boss, 4, Math.round(pylonHp * 1.05), {
      orbitRadius: 98,
      radius: 16,
      color: spec.pylonColor,
    });
    ensureSovereignBinaryWells(sim, boss, null);
  }

  return boss;
}

export function damageBossPylon(sim, boss, pylon, amount, eventsOut = []) {
  if (!boss || boss.dead || !pylon || !pylon.alive || pylon.dead) return;
  const bossMul = getPlayerBossDamageMultiplier(sim.player);
  const dmg = amount * bossMul;
  pylon.hp -= dmg;
  pylon.hitFlashTicks = 6;

  if (pylon.hp <= 0) {
    pylon.hp = 0;
    pylon.alive = false;
    pylon.dead = true;

    const playerScoreMul = typeof getPlayerScoreMultiplier === 'function'
      ? getPlayerScoreMultiplier(sim.player)
      : 1.0;
    const mutScoreMul = sim.activeMutator?.scoreMul ?? 1.0;
    const scoreAward = Math.round(
      350 * boss.tier * (sim.difficultyConfig?.scoreMul ?? 1.0) * playerScoreMul * mutScoreMul
    );
    sim.score += scoreAward;
    sim.hitStopTicks = Math.max(sim.hitStopTicks, 4);
    sim.shakeIntensity = Math.max(sim.shakeIntensity, 10);

    // Drop 3 energy shards from shattered pylon
    for (let i = 0; i < 3; i++) {
      const a = pylon.angleOffset + i * 2.094;
      sim.shards.push(
        createShard(
          sim.nextEntityId++,
          pylon.x,
          pylon.y,
          Math.cos(a) * 110,
          Math.sin(a) * 110,
          55
        )
      );
    }

    eventsOut.push({
      type: 'boss_pylon_break',
      x: pylon.x,
      y: pylon.y,
      value: countAlivePylons(boss),
      bossId: boss.bossId,
      intensity: 1.5,
      id: pylon.id,
    });
  } else {
    eventsOut.push({
      type: 'enemy_hit',
      x: pylon.x,
      y: pylon.y,
      value: dmg,
      id: pylon.id,
    });
  }
}

export function damageBossCore(sim, boss, amount, eventsOut = []) {
  if (!boss || boss.dead) return;
  const alivePylons = countAlivePylons(boss);
  // Each intact pylon mitigates 20% damage (capped at 60%), rewarding pylon breaks without soft-locking
  const shieldFactor = 1 - Math.min(0.6, alivePylons * 0.2);
  const bossMul = getPlayerBossDamageMultiplier(sim.player);
  const actualDamage = Math.max(1, amount * bossMul * shieldFactor);

  boss.hp -= actualDamage;
  boss.hitFlashTicks = 5;

  eventsOut.push({
    type: 'enemy_hit',
    x: boss.x,
    y: boss.y,
    value: actualDamage,
    id: boss.id,
  });

  checkBossPhaseTransition(sim, boss, eventsOut);
}

function updateArchitect(sim, boss, effDt, eventsOut) {
  const cadence = getAscendedCadenceMul(boss);
  const speedMul = getEnemyBulletSpeedMul(sim);
  const extraArms = boss.ascended ? 1 : 0;

  // Smooth deterministic Lissajous orbital motion per phase
  const speedFreq = boss.phase === 1 ? 0.65 : (boss.phase === 2 ? 0.95 : 1.25);
  const centerX = ARENA_W * 0.5;
  const centerY = boss.phase === 3 ? ARENA_H * 0.42 : 185;
  const ampX = boss.phase === 3 ? 210 : 320;
  const ampY = boss.phase === 3 ? 85 : 68;

  const targetX = centerX + Math.sin(boss.moveTime * speedFreq) * ampX;
  const targetY = centerY + Math.sin(boss.moveTime * speedFreq * 2) * ampY;

  const lerpRate = Math.min(1, effDt * 2.8);
  const nextX = boss.x + (targetX - boss.x) * lerpRate;
  const nextY = boss.y + (targetY - boss.y) * lerpRate;

  boss.vx = effDt > 0 ? (nextX - boss.x) / effDt : 0;
  boss.vy = effDt > 0 ? (nextY - boss.y) / effDt : 0;

  const clamped = clampArena(nextX, nextY, boss.radius + 14);
  boss.x = clamped.x;
  boss.y = clamped.y;

  const pylonRotSpeed = boss.phase === 1 ? 1.15 : (boss.phase === 2 ? 1.75 : 2.35);
  boss.pylonAngle += pylonRotSpeed * effDt;
  updatePylonPositions(boss);

  boss.attackTimer -= effDt;
  if (boss.attackTimer <= 0) {
    if (boss.phase === 1) {
      boss.attackTimer = 0.26 * cadence;
      boss.spiralAngle += 0.29;
      const arms = 4 + extraArms;
      const spd = 215 * speedMul;
      for (let i = 0; i < arms; i++) {
        const a = boss.spiralAngle + (i * TWO_PI) / arms;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            boss.x + Math.cos(a) * (boss.radius + 4),
            boss.y + Math.sin(a) * (boss.radius + 4),
            Math.cos(a) * spd,
            Math.sin(a) * spd,
            5,
            1,
            '#ff4fd8',
            { gravityMul: 1.0, ttlTicks: 340 }
          )
        );
      }
    } else if (boss.phase === 2) {
      boss.attackTimer = 0.21 * cadence;
      boss.spiralAngle += 0.24;
      const arms = 6 + extraArms;
      for (let i = 0; i < arms; i++) {
        const a = boss.spiralAngle + (i * TWO_PI) / arms;
        const spd = (i % 2 === 0 ? 245 : 185) * speedMul;
        const color = i % 2 === 0 ? '#ff4fd8' : '#a96bff';
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            boss.x + Math.cos(a) * (boss.radius + 4),
            boss.y + Math.sin(a) * (boss.radius + 4),
            Math.cos(a) * spd,
            Math.sin(a) * spd,
            5,
            1,
            color,
            { gravityMul: 1.05, ttlTicks: 350 }
          )
        );
      }
    } else {
      boss.attackTimer = 0.19 * cadence;
      boss.spiralAngle += 0.23;
      boss.counterSpiralAngle -= 0.19;
      const arms = 5 + extraArms;
      const cwSpd = 250 * speedMul;
      const ccwSpd = 195 * speedMul;
      for (let i = 0; i < arms; i++) {
        const a1 = boss.spiralAngle + (i * TWO_PI) / arms;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            boss.x + Math.cos(a1) * (boss.radius + 4),
            boss.y + Math.sin(a1) * (boss.radius + 4),
            Math.cos(a1) * cwSpd,
            Math.sin(a1) * cwSpd,
            5,
            1,
            '#ff3366',
            { gravityMul: 1.1, ttlTicks: 350 }
          )
        );
        const a2 = boss.counterSpiralAngle + (i * TWO_PI) / arms;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            boss.x + Math.cos(a2) * (boss.radius + 4),
            boss.y + Math.sin(a2) * (boss.radius + 4),
            Math.cos(a2) * ccwSpd,
            Math.sin(a2) * ccwSpd,
            4.5,
            1,
            '#ffae33',
            { gravityMul: 1.0, ttlTicks: 350 }
          )
        );
      }
    }
  }

  boss.burstTimer -= effDt;
  if (boss.burstTimer <= 0) {
    if (boss.phase === 1) {
      boss.burstTimer = 2.6 * cadence;
      spawnBossAimedFan(sim, boss, 5, 0.17, 265, '#ff8552');
    } else if (boss.phase === 2) {
      boss.burstTimer = 2.35 * cadence;
      spawnBossAimedFan(sim, boss, 7, 0.14, 285, '#ff8552');
    } else {
      boss.burstTimer = 2.45 * cadence;
      spawnBossRadialBurst(sim, boss, 16 + extraArms * 2, 230, boss.spiralAngle * 0.5, '#ffea5c');
    }
  }

  boss.wellTimer -= effDt;
  if (boss.wellTimer <= 0) {
    boss.wellTimer = (boss.phase === 1 ? 5.6 : (boss.phase === 2 ? 4.1 : 3.5)) * cadence;
    const sign = boss.phase === 1 ? 1 : boss.wellSignToggle;
    boss.wellSignToggle = -boss.wellSignToggle;
    spawnBossWell(sim, boss, sign, eventsOut);
  }

  if (boss.phase >= 2) {
    boss.laserTimer -= effDt;
    if (boss.laserTimer <= 0) {
      const aimAngle = Math.atan2(sim.player.y - boss.y, sim.player.x - boss.x);
      if (boss.phase === 2) {
        boss.laserTimer = 4.6 * cadence;
        spawnBossLaser(sim, boss, aimAngle, 54, 20, 14, '#ff2e7a', 0);
      } else {
        boss.laserTimer = 3.9 * cadence;
        spawnBossLaser(sim, boss, aimAngle - 0.24, 52, 22, 14, '#ff2e7a', 0);
        spawnBossLaser(sim, boss, aimAngle + 0.24, 52, 22, 14, '#ff2e7a', 0);
      }
    }
  }
}

function updateHelios(sim, boss, effDt) {
  const cadence = getAscendedCadenceMul(boss);
  const speedMul = getEnemyBulletSpeedMul(sim);

  // Grand sweeping solar arc near center-high / center
  const freq = boss.phase === 1 ? 0.5 : (boss.phase === 2 ? 0.7 : 0.95);
  const targetX = ARENA_W * 0.5 + Math.cos(boss.moveTime * freq) * (boss.phase === 3 ? 170 : 240);
  const targetY = (boss.phase === 3 ? ARENA_H * 0.48 : 245) + Math.sin(boss.moveTime * freq * 1.5) * 80;
  const lerpRate = Math.min(1, effDt * 2.4);
  const nextX = boss.x + (targetX - boss.x) * lerpRate;
  const nextY = boss.y + (targetY - boss.y) * lerpRate;
  boss.vx = effDt > 0 ? (nextX - boss.x) / effDt : 0;
  boss.vy = effDt > 0 ? (nextY - boss.y) / effDt : 0;
  const clamped = clampArena(nextX, nextY, boss.radius + 18);
  boss.x = clamped.x;
  boss.y = clamped.y;

  boss.pylonAngle += (1.5 + boss.phase * 0.45) * effDt;
  updatePylonPositions(boss);

  // Expanding corona rings with wave-crest speed modulation
  boss.attackTimer -= effDt;
  if (boss.attackTimer <= 0) {
    boss.attackTimer = (boss.phase === 1 ? 1.45 : (boss.phase === 2 ? 1.2 : 0.98)) * cadence;
    boss.spiralAngle += 0.22;
    const count = (boss.phase === 1 ? 14 : (boss.phase === 2 ? 18 : 22)) + (boss.ascended ? 4 : 0);
    for (let i = 0; i < count; i++) {
      const a = boss.spiralAngle + (i * TWO_PI) / count;
      const crest = i % 2 === 0 ? 1.18 : 0.82;
      const spd = (195 + boss.phase * 18) * crest * speedMul;
      pushBulletCapped(
        sim,
        createBullet(
          sim.nextEntityId++,
          'enemy',
          boss.x + Math.cos(a) * (boss.radius + 6),
          boss.y + Math.sin(a) * (boss.radius + 6),
          Math.cos(a) * spd,
          Math.sin(a) * spd,
          5.5,
          1,
          i % 2 === 0 ? '#ffd166' : '#ff6b2b',
          { gravityMul: 0.65, ttlTicks: 340 }
        )
      );
    }
  }

  // Magma burst embers aimed toward player
  boss.burstTimer -= effDt;
  if (boss.burstTimer <= 0) {
    boss.burstTimer = (boss.phase === 1 ? 2.1 : (boss.phase === 2 ? 1.75 : 1.45)) * cadence;
    const count = boss.phase === 1 ? 5 : (boss.phase === 2 ? 7 : 9);
    spawnBossAimedFan(sim, boss, count, 0.13, 295 + boss.phase * 20, '#ff4e2a', boss.x, boss.y, {
      gravityMul: 0.45,
      bulletRadius: 5,
    });
  }

  // Signature Rotating Solar Cross-Lasers
  boss.laserTimer -= effDt;
  if (boss.laserTimer <= 0) {
    const sweepDir = boss.laserSweepSign;
    boss.laserSweepSign = -boss.laserSweepSign;
    const baseAngle = boss.spiralAngle;

    if (boss.phase === 1) {
      boss.laserTimer = 4.6 * cadence;
      const rotVel = 0.42 * sweepDir;
      spawnBossLaser(sim, boss, baseAngle, 56, 62, 14, '#ff8a3d', rotVel);
      spawnBossLaser(sim, boss, baseAngle + Math.PI, 56, 62, 14, '#ff8a3d', rotVel);
    } else if (boss.phase === 2) {
      boss.laserTimer = 4.2 * cadence;
      const rotVel = 0.52 * sweepDir;
      for (let k = 0; k < 4; k++) {
        spawnBossLaser(sim, boss, baseAngle + k * (Math.PI * 0.5), 54, 72, 15, '#ff5e2b', rotVel);
      }
    } else {
      boss.laserTimer = 3.7 * cadence;
      const rotVel = 0.64 * sweepDir;
      for (let k = 0; k < 4; k++) {
        spawnBossLaser(sim, boss, baseAngle + k * (Math.PI * 0.5), 48, 80, 16, '#ffd166', rotVel);
      }
    }
  }
}

function updateChronos(sim, boss, effDt, eventsOut) {
  const cadence = getAscendedCadenceMul(boss);
  const speedMul = getEnemyBulletSpeedMul(sim);

  // Subtle hover around current quadrant anchor
  const anchor = CHRONOS_QUADRANTS[boss.quadrantIndex] || CHRONOS_QUADRANTS[0];
  const targetX = anchor.x + Math.cos(boss.moveTime * 1.9) * 34;
  const targetY = anchor.y + Math.sin(boss.moveTime * 2.5) * 28;
  const lerpRate = Math.min(1, effDt * 4.5);
  const nextX = boss.x + (targetX - boss.x) * lerpRate;
  const nextY = boss.y + (targetY - boss.y) * lerpRate;
  boss.vx = effDt > 0 ? (nextX - boss.x) / effDt : 0;
  boss.vy = effDt > 0 ? (nextY - boss.y) / effDt : 0;
  const clamped = clampArena(nextX, nextY, boss.radius + 14);
  boss.x = clamped.x;
  boss.y = clamped.y;

  // Periodic Phase-Blink across 4 quadrants
  boss.blinkTimer -= effDt;
  if (boss.blinkTimer <= 0) {
    boss.blinkTimer = (boss.phase === 1 ? 3.8 : (boss.phase === 2 ? 2.85 : 2.15)) * cadence;
    performChronosBlink(sim, boss, eventsOut);
  }

  // Update & fire Mirage Clones crossfire
  for (let i = boss.clones.length - 1; i >= 0; i--) {
    const c = boss.clones[i];
    c.ttlTicks -= sim.timeScale;
    c.alpha = Math.max(0.15, (c.ttlTicks / c.maxTtlTicks) * 0.85);
    c.angle = Math.atan2(sim.player.y - c.y, sim.player.x - c.x);
    c.fireTimer -= effDt;
    if (c.fireTimer <= 0) {
      c.fireTimer = (boss.phase === 3 ? 1.15 : 1.45) * cadence;
      const fanCount = boss.phase === 3 ? 5 : 3;
      spawnBossAimedFan(sim, boss, fanCount, 0.2, 245, '#5cff9d', c.x, c.y, {
        gravityMul: 0.6,
        bulletRadius: 4.5,
      });
    }
    if (c.ttlTicks <= 0) {
      boss.clones.splice(i, 1);
    }
  }

  // Concentric Time-Ripple Rings
  boss.attackTimer -= effDt;
  if (boss.attackTimer <= 0) {
    boss.attackTimer = (boss.phase === 1 ? 1.55 : (boss.phase === 2 ? 1.25 : 1.0)) * cadence;
    boss.spiralAngle += 0.31;
    const outerCount = (boss.phase === 1 ? 12 : (boss.phase === 2 ? 16 : 20)) + (boss.ascended ? 4 : 0);
    const innerCount = Math.max(8, outerCount - 4);
    spawnBossRadialBurst(sim, boss, outerCount, 250, boss.spiralAngle, '#2ef2b8', { gravityMul: 0.75 });
    spawnBossRadialBurst(sim, boss, innerCount, 165, boss.spiralAngle + 0.16, '#9efce0', { gravityMul: 0.8 });
  }

  // Aimed Chronos Needle Crossfire
  boss.burstTimer -= effDt;
  if (boss.burstTimer <= 0) {
    boss.burstTimer = (boss.phase === 1 ? 1.85 : (boss.phase === 2 ? 1.5 : 1.25)) * cadence;
    const count = boss.phase === 1 ? 3 : (boss.phase === 2 ? 5 : 7);
    spawnBossAimedFan(sim, boss, count, 0.15, 290 * (0.95 + boss.phase * 0.05), '#00ffcc');
  }

  // Phase 2/3 Temporal Lance
  if (boss.phase >= 2) {
    boss.laserTimer -= effDt;
    if (boss.laserTimer <= 0) {
      boss.laserTimer = (boss.phase === 3 ? 3.5 : 4.5) * cadence;
      const aimAngle = Math.atan2(sim.player.y - boss.y, sim.player.x - boss.x);
      spawnBossLaser(sim, boss, aimAngle, 48, 22, 12, '#2ef2b8', 0);
    }
  }
  void speedMul;
}

function updateLeviathan(sim, boss, effDt) {
  const cadence = getAscendedCadenceMul(boss);
  const speedMul = getEnemyBulletSpeedMul(sim);

  // Serpentine slithering orbit across upper/mid arena
  const freq = boss.phase === 1 ? 0.72 : (boss.phase === 2 ? 0.98 : 1.25);
  const targetX = ARENA_W * 0.5 + Math.sin(boss.moveTime * freq) * 350;
  const targetY = 230 + Math.cos(boss.moveTime * freq * 1.65) * 115;
  const lerpRate = Math.min(1, effDt * 2.7);
  const nextX = boss.x + (targetX - boss.x) * lerpRate;
  const nextY = boss.y + (targetY - boss.y) * lerpRate;
  boss.vx = effDt > 0 ? (nextX - boss.x) / effDt : 0;
  boss.vy = effDt > 0 ? (nextY - boss.y) / effDt : 0;
  const clamped = clampArena(nextX, nextY, boss.radius + 16);
  boss.x = clamped.x;
  boss.y = clamped.y;

  // Rotate 4 fractal body/shield nodes
  boss.pylonAngle += (1.1 + boss.phase * 0.45) * effDt;
  updatePylonPositions(boss);

  // Alive fractal nodes fire extra synchronized crystalline darts
  boss.nodeFireTimer -= effDt;
  if (boss.nodeFireTimer <= 0) {
    boss.nodeFireTimer = (boss.phase === 1 ? 2.4 : (boss.phase === 2 ? 1.95 : 1.6)) * cadence;
    const nodeSpd = 245 * speedMul;
    for (let i = 0; i < boss.pylons.length; i++) {
      const py = boss.pylons[i];
      if (!py.alive || py.dead) continue;
      const a = Math.atan2(sim.player.y - py.y, sim.player.x - py.x);
      pushBulletCapped(
        sim,
        createBullet(
          sim.nextEntityId++,
          'enemy',
          py.x + Math.cos(a) * (py.radius + 4),
          py.y + Math.sin(a) * (py.radius + 4),
          Math.cos(a) * nodeSpd,
          Math.sin(a) * nodeSpd,
          4.5,
          1,
          '#c699ff',
          { gravityMul: 0.75, ttlTicks: 300 }
        )
      );
    }
  }

  // Signature Prism-Splitting Bullet Fans
  boss.attackTimer -= effDt;
  if (boss.attackTimer <= 0) {
    boss.attackTimer = (boss.phase === 1 ? 1.85 : (boss.phase === 2 ? 1.5 : 1.2)) * cadence;
    const count = (boss.phase === 1 ? 3 : (boss.phase === 2 ? 5 : 7)) + (boss.ascended ? 2 : 0);
    spawnBossAimedFan(sim, boss, count, 0.25, 225, '#9cd8ff', boss.x, boss.y, {
      prismSplit: true,
      prismSplitGen: 0,
      prismSplitTicks: 40,
      bulletRadius: 6,
      gravityMul: 0.7,
    });
  }

  // Sweeping Crescent Wave Arcs
  boss.burstTimer -= effDt;
  if (boss.burstTimer <= 0) {
    boss.burstTimer = (boss.phase === 1 ? 2.3 : (boss.phase === 2 ? 1.9 : 1.55)) * cadence;
    const count = boss.phase === 1 ? 7 : (boss.phase === 2 ? 9 : 11);
    const baseAngle = Math.atan2(sim.player.y - boss.y, sim.player.x - boss.x);
    const half = (count - 1) * 0.5;
    for (let i = 0; i < count; i++) {
      const norm = (i - half) / Math.max(1, half);
      const a = baseAngle + norm * 0.72;
      const spd = (205 + Math.cos(norm * Math.PI * 0.5) * 95) * speedMul;
      pushBulletCapped(
        sim,
        createBullet(
          sim.nextEntityId++,
          'enemy',
          boss.x + Math.cos(a) * (boss.radius + 5),
          boss.y + Math.sin(a) * (boss.radius + 5),
          Math.cos(a) * spd,
          Math.sin(a) * spd,
          5,
          1,
          '#6ef7ff',
          { gravityMul: 0.8, ttlTicks: 320 }
        )
      );
    }
  }

  // Phase 3 Sweeping Cryo Beam
  if (boss.phase >= 3) {
    boss.laserTimer -= effDt;
    if (boss.laserTimer <= 0) {
      boss.laserTimer = 4.0 * cadence;
      const aimAngle = Math.atan2(sim.player.y - boss.y, sim.player.x - boss.x);
      const sweepDir = boss.laserSweepSign;
      boss.laserSweepSign = -boss.laserSweepSign;
      spawnBossLaser(sim, boss, aimAngle - sweepDir * 0.35, 50, 52, 14, '#9cd8ff', sweepDir * 0.45);
    }
  }
}

function updateSovereign(sim, boss, effDt, eventsOut) {
  const cadence = getAscendedCadenceMul(boss);
  const speedMul = getEnemyBulletSpeedMul(sim);

  // Regal apex drift near center of arena
  const freq = boss.phase === 1 ? 0.52 : (boss.phase === 2 ? 0.74 : 0.96);
  const targetX = ARENA_W * 0.5 + Math.sin(boss.moveTime * freq) * 215;
  const targetY = ARENA_H * 0.43 + Math.sin(boss.moveTime * freq * 2) * 92;
  const lerpRate = Math.min(1, effDt * 2.5);
  const nextX = boss.x + (targetX - boss.x) * lerpRate;
  const nextY = boss.y + (targetY - boss.y) * lerpRate;
  boss.vx = effDt > 0 ? (nextX - boss.x) / effDt : 0;
  boss.vy = effDt > 0 ? (nextY - boss.y) / effDt : 0;
  const clamped = clampArena(nextX, nextY, boss.radius + 18);
  boss.x = clamped.x;
  boss.y = clamped.y;

  // Void Crown Resonators + Twin Orbiting Binary Gravity Wells
  boss.pylonAngle -= (1.35 + boss.phase * 0.45) * effDt;
  updatePylonPositions(boss);
  boss.binaryAngle += (0.85 + boss.phase * 0.35) * effDt;
  ensureSovereignBinaryWells(sim, boss, eventsOut);

  // Collapsing Void Ring Curtains (warped by binary singularities!)
  boss.attackTimer -= effDt;
  if (boss.attackTimer <= 0) {
    if (boss.phase === 1) {
      boss.attackTimer = 1.25 * cadence;
      boss.spiralAngle += 0.27;
      spawnBossRadialBurst(sim, boss, 12 + (boss.ascended ? 4 : 0), 215, boss.spiralAngle, '#ff44cc', {
        gravityMul: 1.35,
      });
    } else if (boss.phase === 2) {
      boss.attackTimer = 1.05 * cadence;
      boss.spiralAngle += 0.24;
      boss.counterSpiralAngle -= 0.21;
      const cnt = 14 + (boss.ascended ? 4 : 0);
      spawnBossRadialBurst(sim, boss, cnt, 235, boss.spiralAngle, '#ff44cc', { gravityMul: 1.35 });
      spawnBossRadialBurst(sim, boss, Math.max(10, cnt - 4), 175, boss.counterSpiralAngle, '#ffd166', {
        gravityMul: 1.25,
      });
    } else {
      // Apex multi-pattern finale: counter-rotating petals + collapsing ring
      boss.attackTimer = 0.26 * cadence;
      boss.spiralAngle += 0.25;
      boss.counterSpiralAngle -= 0.22;
      const arms = 6 + (boss.ascended ? 2 : 0);
      for (let i = 0; i < arms; i++) {
        const a1 = boss.spiralAngle + (i * TWO_PI) / arms;
        const a2 = boss.counterSpiralAngle + (i * TWO_PI) / arms;
        const s1 = 250 * speedMul;
        const s2 = 190 * speedMul;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            boss.x + Math.cos(a1) * (boss.radius + 6),
            boss.y + Math.sin(a1) * (boss.radius + 6),
            Math.cos(a1) * s1,
            Math.sin(a1) * s1,
            5,
            1,
            '#ff44cc',
            { gravityMul: 1.35, ttlTicks: 360 }
          )
        );
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            boss.x + Math.cos(a2) * (boss.radius + 6),
            boss.y + Math.sin(a2) * (boss.radius + 6),
            Math.cos(a2) * s2,
            Math.sin(a2) * s2,
            4.5,
            1,
            '#ffd166',
            { gravityMul: 1.25, ttlTicks: 360 }
          )
        );
      }
    }
  }

  // Sovereign Spear Fans & Collapsing Shocks
  boss.burstTimer -= effDt;
  if (boss.burstTimer <= 0) {
    boss.burstTimer = (boss.phase === 1 ? 2.2 : (boss.phase === 2 ? 1.85 : 1.7)) * cadence;
    const count = boss.phase === 1 ? 5 : 7;
    spawnBossAimedFan(sim, boss, count, 0.14, 290, '#ffd166', boss.x, boss.y, { gravityMul: 0.9 });
  }

  // Sweeping Void Lances
  boss.laserTimer -= effDt;
  if (boss.laserTimer <= 0) {
    const aimAngle = Math.atan2(sim.player.y - boss.y, sim.player.x - boss.x);
    const dir = boss.laserSweepSign;
    boss.laserSweepSign = -boss.laserSweepSign;
    if (boss.phase === 1) {
      boss.laserTimer = 4.4 * cadence;
      spawnBossLaser(sim, boss, aimAngle, 52, 28, 14, '#ff44cc', 0);
    } else if (boss.phase === 2) {
      boss.laserTimer = 4.1 * cadence;
      spawnBossLaser(sim, boss, aimAngle - 0.42, 52, 56, 14, '#ff44cc', 0.46 * dir);
      spawnBossLaser(sim, boss, aimAngle + 0.42, 52, 56, 14, '#ffd166', -0.46 * dir);
    } else {
      boss.laserTimer = 3.8 * cadence;
      for (let k = 0; k < 3; k++) {
        spawnBossLaser(sim, boss, boss.spiralAngle + (k * TWO_PI) / 3, 48, 68, 15, k === 0 ? '#ffd166' : '#ff44cc', 0.56 * dir);
      }
    }
  }
}

export function updateBoss(sim, boss, effDt, eventsOut = []) {
  if (!boss || boss.dead) return;

  // Catch any external HP modifications cleanly
  checkBossPhaseTransition(sim, boss, eventsOut);
  if (boss.dead) return;

  if (boss.hitFlashTicks > 0) boss.hitFlashTicks -= 1;
  if (boss.phaseFlashTicks > 0) boss.phaseFlashTicks -= 1;

  boss.moveTime += effDt;

  if (boss.bossId === 'helios') {
    updateHelios(sim, boss, effDt);
  } else if (boss.bossId === 'chronos') {
    updateChronos(sim, boss, effDt, eventsOut);
  } else if (boss.bossId === 'leviathan') {
    updateLeviathan(sim, boss, effDt);
  } else if (boss.bossId === 'sovereign') {
    updateSovereign(sim, boss, effDt, eventsOut);
  } else {
    updateArchitect(sim, boss, effDt, eventsOut);
  }
}
