import {
  ARENA_W,
  ARENA_H,
  CHRONO_MAX,
  CHRONO_KILL_GAIN,
} from './constants.js';
import { clampArena } from './physics.js';
import {
  createBullet,
  createGravityWell,
  createShard,
  createLaser,
  pushBulletCapped,
  pushWellCapped,
} from './entities.js';

function createPylons(sim, boss, count, hpPerPylon) {
  const pylons = [];
  const orbitRadius = 92;
  for (let i = 0; i < count; i++) {
    const angleOffset = (i * Math.PI * 2) / count;
    const angle = boss.pylonAngle + angleOffset;
    pylons.push({
      id: sim.nextEntityId++,
      angleOffset,
      orbitRadius,
      x: boss.x + Math.cos(angle) * orbitRadius,
      y: boss.y + Math.sin(angle) * orbitRadius,
      radius: 15,
      hp: hpPerPylon,
      maxHp: hpPerPylon,
      alive: true,
      dead: false,
      hitFlashTicks: 0,
      color: '#3cf2ff',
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
  const angle = sim.prng.range(0, Math.PI * 2);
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
}

function spawnBossRadialBurst(sim, boss, count, speed, angleOffset, color) {
  const speedMul = sim.difficultyConfig?.bulletSpeedMul ?? 1.0;
  const finalSpeed = speed * speedMul;
  for (let i = 0; i < count; i++) {
    const a = angleOffset + (i * Math.PI * 2) / count;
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
        5,
        1,
        color,
        { gravityMul: 0.9, ttlTicks: 340 }
      )
    );
  }
}

function spawnBossAimedFan(sim, boss, count, spread, speed, color) {
  const speedMul = sim.difficultyConfig?.bulletSpeedMul ?? 1.0;
  const finalSpeed = speed * speedMul;
  const dx = sim.player.x - boss.x;
  const dy = sim.player.y - boss.y;
  const baseAngle = Math.atan2(dy, dx);
  const half = (count - 1) * 0.5;
  for (let i = 0; i < count; i++) {
    const a = baseAngle + (i - half) * spread;
    pushBulletCapped(
      sim,
      createBullet(
        sim.nextEntityId++,
        'enemy',
        boss.x + Math.cos(a) * (boss.radius + 6),
        boss.y + Math.sin(a) * (boss.radius + 6),
        Math.cos(a) * finalSpeed,
        Math.sin(a) * finalSpeed,
        5,
        1,
        color,
        { gravityMul: 0.75, ttlTicks: 320 }
      )
    );
  }
}

function spawnBossLaser(sim, boss, angle, telegraphTicks, activeTicks) {
  const laser = createLaser(
    sim.nextEntityId++,
    boss.id,
    boss.x,
    boss.y,
    angle,
    1550,
    telegraphTicks,
    activeTicks,
    14,
    1,
    '#ff2e7a'
  );
  sim.lasers.push(laser);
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
    intensity: 1.8,
    id: boss.id,
  });

  // Dramatic ring burst + gravity well shift on every phase shift
  if (nextPhase === 2) {
    spawnBossRadialBurst(sim, boss, 16, 215, boss.spiralAngle, '#ff66d9');
    spawnBossWell(sim, boss, 1, eventsOut);

    // Reform 2 supercharged orbital pylons if all were broken
    if (countAlivePylons(boss) === 0) {
      const pylonHp = Math.round((95 + (boss.tier - 1) * 40) * (sim.difficultyConfig?.enemyHpMul ?? 1.0));
      boss.pylons = createPylons(sim, boss, 2, pylonHp);
    }
  } else if (nextPhase === 3) {
    spawnBossRadialBurst(sim, boss, 22, 240, boss.spiralAngle, '#ff335c');
    spawnBossWell(sim, boss, 1, eventsOut);
    spawnBossWell(sim, boss, -1, eventsOut);
    boss.attackTimer = 0.25;
    boss.wellTimer = 2.6;
    boss.laserTimer = 2.2;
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

  // Score & kills reward
  const comboMul = 1 + Math.min(4.0, (sim.player.combo || 0) * 0.1);
  const scoreAward = Math.round(2500 * boss.tier * (sim.difficultyConfig?.scoreMul ?? 1.0) * comboMul);
  sim.score += scoreAward;
  sim.kills += 1;

  // Combo & Chrono surge
  sim.player.combo = (sim.player.combo || 0) + 5;
  sim.player.comboTimer = 4.5;
  if (sim.player.combo > sim.player.maxCombo) {
    sim.player.maxCombo = sim.player.combo;
  }
  const leechStacks = sim.player.upgrades?.chrono_leech || 0;
  const chronoBonus = CHRONO_KILL_GAIN * 4 * (1 + 0.5 * leechStacks);
  sim.player.chrono = Math.min(CHRONO_MAX, sim.player.chrono + chronoBonus);

  // Fountain of high-value energy shards
  const shardCount = 14;
  for (let i = 0; i < shardCount; i++) {
    const a = (i * Math.PI * 2) / shardCount;
    const spd = 130 + (i % 3) * 45;
    sim.shards.push(
      createShard(
        sim.nextEntityId++,
        boss.x + Math.cos(a) * 18,
        boss.y + Math.sin(a) * 18,
        Math.cos(a) * spd,
        Math.sin(a) * spd,
        85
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
    intensity: 2.5,
    id: boss.id,
  });

  sim.boss = null;
}

export function createBoss(sim, waveNum = 3) {
  const tier = Math.max(1, Math.floor(waveNum / 3));
  const enemyHpMul = sim.difficultyConfig?.enemyHpMul ?? 1.0;
  const maxHp = Math.round((950 + (tier - 1) * 550) * enemyHpMul);
  const pylonCount = tier >= 2 ? 4 : 3;
  const pylonHp = Math.round((110 + (tier - 1) * 45) * enemyHpMul);

  const boss = {
    id: sim.nextEntityId++,
    name: 'THE SINGULARITY ARCHITECT',
    tier,
    waveNum,
    x: ARENA_W * 0.5,
    y: 155,
    vx: 0,
    vy: 0,
    radius: 42,
    hp: maxHp,
    maxHp,
    phase: 1,
    pylons: [],
    pylonAngle: 0,
    attackTimer: 0.75,
    burstTimer: 2.4,
    wellTimer: 4.5,
    laserTimer: 4.8,
    wellSignToggle: 1,
    spiralAngle: 0,
    counterSpiralAngle: 0,
    moveTime: 0,
    hitFlashTicks: 0,
    phaseFlashTicks: 0,
    color: '#d946ff',
    dead: false,
  };

  boss.pylons = createPylons(sim, boss, pylonCount, pylonHp);
  return boss;
}

export function damageBossPylon(sim, boss, pylon, amount, eventsOut = []) {
  if (!boss || boss.dead || !pylon || !pylon.alive || pylon.dead) return;
  pylon.hp -= amount;
  pylon.hitFlashTicks = 6;

  if (pylon.hp <= 0) {
    pylon.hp = 0;
    pylon.alive = false;
    pylon.dead = true;

    const scoreAward = Math.round(350 * boss.tier * (sim.difficultyConfig?.scoreMul ?? 1.0));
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
      intensity: 1.5,
      id: pylon.id,
    });
  } else {
    eventsOut.push({
      type: 'enemy_hit',
      x: pylon.x,
      y: pylon.y,
      value: amount,
      id: pylon.id,
    });
  }
}

export function damageBossCore(sim, boss, amount, eventsOut = []) {
  if (!boss || boss.dead) return;
  const alivePylons = countAlivePylons(boss);
  // Each intact pylon mitigates 20% damage (capped at 60%), rewarding pylon breaks without soft-locking
  const shieldFactor = 1 - Math.min(0.6, alivePylons * 0.2);
  const actualDamage = Math.max(1, amount * shieldFactor);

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

export function updateBoss(sim, boss, effDt, eventsOut = []) {
  if (!boss || boss.dead) return;

  // Catch any external HP modifications cleanly
  checkBossPhaseTransition(sim, boss, eventsOut);
  if (boss.dead) return;

  if (boss.hitFlashTicks > 0) boss.hitFlashTicks -= 1;
  if (boss.phaseFlashTicks > 0) boss.phaseFlashTicks -= 1;

  boss.moveTime += effDt;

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

  // Rotate orbital pylons
  const pylonRotSpeed = boss.phase === 1 ? 1.15 : (boss.phase === 2 ? 1.75 : 2.35);
  boss.pylonAngle += pylonRotSpeed * effDt;
  updatePylonPositions(boss);

  // Spiral danmaku curtains
  const speedMul = sim.difficultyConfig?.bulletSpeedMul ?? 1.0;
  boss.attackTimer -= effDt;
  if (boss.attackTimer <= 0) {
    if (boss.phase === 1) {
      boss.attackTimer = 0.26;
      boss.spiralAngle += 0.29;
      const arms = 4;
      const spd = 215 * speedMul;
      for (let i = 0; i < arms; i++) {
        const a = boss.spiralAngle + (i * Math.PI * 2) / arms;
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
      boss.attackTimer = 0.21;
      boss.spiralAngle += 0.24;
      const arms = 6;
      for (let i = 0; i < arms; i++) {
        const a = boss.spiralAngle + (i * Math.PI * 2) / arms;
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
      // Phase 3: Counter-rotating twin spiral curtains
      boss.attackTimer = 0.19;
      boss.spiralAngle += 0.23;
      boss.counterSpiralAngle -= 0.19;
      const arms = 5;
      const cwSpd = 250 * speedMul;
      const ccwSpd = 195 * speedMul;
      for (let i = 0; i < arms; i++) {
        const a1 = boss.spiralAngle + (i * Math.PI * 2) / arms;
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
        const a2 = boss.counterSpiralAngle + (i * Math.PI * 2) / arms;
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

  // Secondary aimed fans / radial shock rings
  boss.burstTimer -= effDt;
  if (boss.burstTimer <= 0) {
    if (boss.phase === 1) {
      boss.burstTimer = 2.6;
      spawnBossAimedFan(sim, boss, 5, 0.17, 265, '#ff8552');
    } else if (boss.phase === 2) {
      boss.burstTimer = 2.35;
      spawnBossAimedFan(sim, boss, 7, 0.14, 285, '#ff8552');
    } else {
      boss.burstTimer = 2.45;
      spawnBossRadialBurst(sim, boss, 16, 230, boss.spiralAngle * 0.5, '#ffea5c');
    }
  }

  // Gravity well manipulation
  boss.wellTimer -= effDt;
  if (boss.wellTimer <= 0) {
    boss.wellTimer = boss.phase === 1 ? 5.6 : (boss.phase === 2 ? 4.1 : 3.5);
    const sign = boss.phase === 1 ? 1 : boss.wellSignToggle;
    boss.wellSignToggle = -boss.wellSignToggle;
    spawnBossWell(sim, boss, sign, eventsOut);
  }

  // Telegraphed singularity lasers in Phase 2 & Phase 3
  if (boss.phase >= 2) {
    boss.laserTimer -= effDt;
    if (boss.laserTimer <= 0) {
      const aimAngle = Math.atan2(sim.player.y - boss.y, sim.player.x - boss.x);
      if (boss.phase === 2) {
        boss.laserTimer = 4.6;
        spawnBossLaser(sim, boss, aimAngle, 54, 20);
      } else {
        boss.laserTimer = 3.9;
        // Twin converging V-beams flanking player trajectory
        spawnBossLaser(sim, boss, aimAngle - 0.24, 52, 22);
        spawnBossLaser(sim, boss, aimAngle + 0.24, 52, 22);
      }
    }
  }
}
