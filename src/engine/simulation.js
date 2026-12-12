import {
  ARENA_W,
  ARENA_H,
  FIXED_DT,
  PLAYER_RADIUS,
  PLAYER_GRAZE_RADIUS,
  PLAYER_SPEED,
  DASH_SPEED,
  DASH_DURATION_TICKS,
  DASH_IFRAMES_TICKS,
  CHRONO_TIME_SCALE,
  CHRONO_MAX,
  CHRONO_DRAIN_PER_SEC,
  CHRONO_GRAZE_GAIN,
  CHRONO_KILL_GAIN,
  DIFFICULTIES,
  INPUT_BITS,
  SPATIAL_CELL_SIZE,
} from './constants.js';
import { createPRNG, computeStateHash } from './prng.js';
import { SpatialHashGrid } from './spatialHash.js';
import {
  clamp,
  normalizeVec,
  clampArena,
  circleIntersects,
  pointToSegmentDistSq,
  applyGravityWells,
} from './physics.js';
import {
  MAX_BULLETS,
  createPlayer,
  createEnemy,
  createBullet,
  createGravityWell,
  createShard,
  createLaser,
  pushBulletCapped,
  pushWellCapped,
} from './entities.js';
import {
  rollUpgradeChoices,
  applyUpgrade,
  getUpgradeStacks,
  getDashCooldownTicks,
  getPlayerDamageMultiplier,
  getChronoGainMultiplier,
  getChronoDrainMultiplier,
  getGrazingNovaThreshold,
  syncPlayerDrones,
} from './upgrades.js';
import { spawnWaveEntities, spawnEnemyAtSafeEdge } from './waves.js';
import {
  updateBoss,
  damageBossCore,
  damageBossPylon,
} from './boss.js';

const TWO_PI = Math.PI * 2;
const COMBO_DURATION_SEC = 4.2;

function compactInPlace(arr) {
  let write = 0;
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (!item.dead) {
      arr[write++] = item;
    }
  }
  arr.length = write;
}

function quantizeInput(input, fallbackAimByte) {
  const buttons = input ? ((input.buttons | 0) & 0x7f) : 0;
  let aimByte = fallbackAimByte;

  if (input && input.aimByte !== undefined && input.aimByte !== null) {
    aimByte = ((input.aimByte | 0) & 255);
  } else if (input && typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
    const angle = input.aimAngle;
    aimByte = ((Math.round(((angle + Math.PI) / TWO_PI) * 256) % 256) + 256) % 256;
  }

  const aimAngle = (aimByte / 256) * TWO_PI - Math.PI;
  return { buttons, aimByte, aimAngle };
}

function getComboMultiplier(combo) {
  return 1 + Math.min(4.0, combo * 0.1);
}

function incrementCombo(sim, amount = 1) {
  const p = sim.player;
  p.combo += amount;
  p.comboTimer = COMBO_DURATION_SEC;
  if (p.combo > p.maxCombo) {
    p.maxCombo = p.combo;
  }
  sim.combo = p.combo;
}

function triggerGrazingNova(sim, eventsOut) {
  const p = sim.player;
  const novaStacks = getUpgradeStacks(p, 'grazing_nova');
  if (novaStacks <= 0) return;

  const novaRadius = 220 + (novaStacks - 1) * 70;
  const novaRadiusSq = novaRadius * novaRadius;
  const novaDamage = 35 * novaStacks;
  let clearedCount = 0;

  // Clear enemy bullets within shockwave radius
  for (let i = 0; i < sim.bullets.length; i++) {
    const b = sim.bullets[i];
    if (b.dead || b.owner !== 'enemy') continue;
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    if (dx * dx + dy * dy <= novaRadiusSq) {
      b.dead = true;
      clearedCount++;
    }
  }

  // Blast & knockback nearby enemies
  const enemyLen = sim.enemies.length;
  for (let i = 0; i < enemyLen; i++) {
    const e = sim.enemies[i];
    if (e.dead) continue;
    const dx = e.x - p.x;
    const dy = e.y - p.y;
    const dSq = dx * dx + dy * dy;
    if (dSq <= novaRadiusSq) {
      const dist = Math.sqrt(dSq) || 1;
      const nx = dx / dist;
      const ny = dy / dist;
      e.vx += nx * 240;
      e.vy += ny * 240;
      damageEnemy(sim, e, novaDamage, nx * 200, ny * 200, eventsOut);
    }
  }

  // Also damage boss / pylons if inside nova radius
  if (sim.boss && !sim.boss.dead) {
    for (let i = 0; i < sim.boss.pylons.length; i++) {
      const py = sim.boss.pylons[i];
      if (!py.alive || py.dead) continue;
      const dx = py.x - p.x;
      const dy = py.y - p.y;
      if (dx * dx + dy * dy <= novaRadiusSq) {
        damageBossPylon(sim, sim.boss, py, novaDamage, eventsOut);
      }
    }
    if (sim.boss && !sim.boss.dead) {
      const bdx = sim.boss.x - p.x;
      const bdy = sim.boss.y - p.y;
      if (bdx * bdx + bdy * bdy <= novaRadiusSq) {
        damageBossCore(sim, sim.boss, novaDamage, eventsOut);
      }
    }
  }

  const bonusScore = Math.round(clearedCount * 15 * sim.difficultyConfig.scoreMul);
  sim.score += bonusScore;
  p.novaPulseTicks = 22;
  sim.shakeIntensity = Math.max(sim.shakeIntensity, 9);

  eventsOut.push({
    type: 'player_graze',
    x: p.x,
    y: p.y,
    value: clearedCount,
    color: '#ff66d9',
    intensity: 2.2,
    id: 'grazing_nova',
  });
}

function handlePlayerGraze(sim, grazeX, grazeY, eventsOut) {
  const p = sim.player;
  p.grazeCount += 1;
  p.grazeNovaCounter += 1;
  incrementCombo(sim, 1);

  const chronoGain = CHRONO_GRAZE_GAIN * getChronoGainMultiplier(p);
  p.chrono = Math.min(CHRONO_MAX, p.chrono + chronoGain);

  const grazeScore = Math.round(25 * getComboMultiplier(p.combo) * sim.difficultyConfig.scoreMul);
  sim.score += grazeScore;

  eventsOut.push({
    type: 'player_graze',
    x: grazeX,
    y: grazeY,
    value: p.combo,
    intensity: 1.0,
  });

  const novaStacks = getUpgradeStacks(p, 'grazing_nova');
  if (novaStacks > 0) {
    const threshold = getGrazingNovaThreshold(p);
    if (p.grazeNovaCounter >= threshold) {
      p.grazeNovaCounter -= threshold;
      triggerGrazingNova(sim, eventsOut);
    }
  }
}

function damagePlayer(sim, amount, hitX, hitY, eventsOut) {
  const p = sim.player;
  if (p.dead || p.invulnTicks > 0 || sim.status !== 'playing') return;

  p.hp = Math.max(0, p.hp - Math.max(1, amount));
  p.combo = 0;
  p.comboTimer = 0;
  sim.combo = 0;
  p.invulnTicks = 64;
  p.hitFlashTicks = 18;
  sim.hitStopTicks = Math.max(sim.hitStopTicks, 5);
  sim.shakeIntensity = Math.max(sim.shakeIntensity, 14);

  // Small mercy pulse clearing immediate overlapping bullets on hit
  const mercySq = 105 * 105;
  for (let i = 0; i < sim.bullets.length; i++) {
    const b = sim.bullets[i];
    if (b.dead || b.owner !== 'enemy') continue;
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    if (dx * dx + dy * dy <= mercySq) {
      b.dead = true;
    }
  }

  eventsOut.push({
    type: 'player_hit',
    x: hitX,
    y: hitY,
    value: p.hp,
    intensity: 1.6,
  });

  if (p.hp <= 0) {
    p.dead = true;
    p.chronoActive = false;
    sim.timeScale = 1.0;
    sim.status = 'game_over';
    eventsOut.push({
      type: 'game_over',
      x: p.x,
      y: p.y,
      value: sim.score,
    });
  }
}

function spawnFractalSplit(sim, parent, impactVx, impactVy, eventsOut) {
  const norm = normalizeVec(impactVx, impactVy);
  // Perpendicular eject vector
  const px = norm.len > 0.001 ? -norm.y : 0;
  const py = norm.len > 0.001 ? norm.x : 1;

  for (let s = -1; s <= 1; s += 2) {
    const cx = clamp(parent.x + px * s * 18, 24, ARENA_W - 24);
    const cy = clamp(parent.y + py * s * 18, 24, ARENA_H - 24);
    const child = createEnemy(
      sim.nextEntityId++,
      'fractal',
      cx,
      cy,
      sim.wave,
      sim.difficultyConfig
    );
    child.splitGen = 1;
    child.radius = 12;
    child.hp = Math.max(12, Math.round(parent.maxHp * 0.45));
    child.maxHp = child.hp;
    child.speed = parent.speed * 1.32;
    child.scoreValue = 90;
    child.vx = px * s * 185;
    child.vy = py * s * 185;
    child.spawnAnimTicks = 8;
    sim.enemies.push(child);

    eventsOut.push({
      type: 'enemy_spawn',
      x: child.x,
      y: child.y,
      color: child.color,
      id: child.id,
    });
  }
}

function damageEnemy(sim, enemy, amount, impactVx, impactVy, eventsOut) {
  if (!enemy || enemy.dead) return;
  enemy.hp -= amount;
  enemy.hitFlashTicks = 5;

  if (enemy.hp <= 0) {
    enemy.hp = 0;
    enemy.dead = true;
    sim.kills += 1;
    incrementCombo(sim, 1);

    const scoreAward = Math.round(
      enemy.scoreValue * getComboMultiplier(sim.player.combo) * sim.difficultyConfig.scoreMul
    );
    sim.score += scoreAward;

    const chronoGain = CHRONO_KILL_GAIN * getChronoGainMultiplier(sim.player);
    sim.player.chrono = Math.min(CHRONO_MAX, sim.player.chrono + chronoGain);

    // Drop magnetized energy shards
    const shardCount = enemy.kind === 'juggernaut' ? 5 : (enemy.kind === 'weaver' ? 3 : 2);
    const shardValue = enemy.kind === 'juggernaut' ? 60 : 35;
    for (let i = 0; i < shardCount; i++) {
      const a = sim.prng.range(0, TWO_PI);
      const spd = sim.prng.range(70, 150);
      sim.shards.push(
        createShard(
          sim.nextEntityId++,
          enemy.x,
          enemy.y,
          Math.cos(a) * spd,
          Math.sin(a) * spd,
          shardValue
        )
      );
    }

    // Fractal splits into 2 fast sub-prisms on first-generation death
    if (enemy.kind === 'fractal' && enemy.splitGen === 0) {
      spawnFractalSplit(sim, enemy, impactVx, impactVy, eventsOut);
    }

    if (enemy.kind === 'juggernaut') {
      sim.hitStopTicks = Math.max(sim.hitStopTicks, 3);
      sim.shakeIntensity = Math.max(sim.shakeIntensity, 8);
    } else {
      sim.shakeIntensity = Math.max(sim.shakeIntensity, 2.5);
    }

    eventsOut.push({
      type: 'enemy_kill',
      x: enemy.x,
      y: enemy.y,
      value: scoreAward,
      color: enemy.color,
      intensity: enemy.kind === 'juggernaut' ? 1.6 : 1.0,
      id: enemy.id,
    });
  } else {
    eventsOut.push({
      type: 'enemy_hit',
      x: enemy.x,
      y: enemy.y,
      value: amount,
      color: enemy.color,
      id: enemy.id,
    });
  }
}

function firePlayerWeapon(sim, eventsOut) {
  const p = sim.player;
  const forkedStacks = getUpgradeStacks(p, 'forked_plasma');
  const tetherStacks = getUpgradeStacks(p, 'gravity_tether');
  const ricochetStacks = getUpgradeStacks(p, 'ricochet_prism');

  const fireInterval = forkedStacks >= 3 ? 5 : (forkedStacks === 2 ? 6 : 7);
  const baseDamage = 16 * getPlayerDamageMultiplier(p);
  const bulletSpeed = 760;

  let offsets;
  if (forkedStacks <= 0) {
    offsets = [0];
  } else if (forkedStacks === 1) {
    offsets = [0, -0.17, 0.17];
  } else {
    offsets = [0, -0.13, 0.13, -0.26, 0.26];
  }

  const color = tetherStacks > 0 ? '#7de8ff' : '#3cf2ff';
  for (let i = 0; i < offsets.length; i++) {
    const a = p.aimAngle + offsets[i];
    const cosA = Math.cos(a);
    const sinA = Math.sin(a);
    // Side streams do 82% damage for balanced power scaling
    const dmg = i === 0 ? baseDamage : baseDamage * 0.82;
    pushBulletCapped(
      sim,
      createBullet(
        sim.nextEntityId++,
        'player',
        p.x + cosA * 14,
        p.y + sinA * 14,
        cosA * bulletSpeed,
        sinA * bulletSpeed,
        4.5,
        dmg,
        color,
        {
          bouncesLeft: ricochetStacks,
          gravityTether: tetherStacks,
          gravityMul: tetherStacks > 0 ? 0.35 : 0.42,
          ttlTicks: 115 + ricochetStacks * 35,
        }
      )
    );
  }

  p.fireCooldown = fireInterval;
  eventsOut.push({
    type: 'player_shoot',
    x: p.x,
    y: p.y,
    value: p.aimAngle,
  });
}

function findNearestHostileTarget(sim, x, y, maxRange) {
  let bestTarget = null;
  let bestDistSq = maxRange * maxRange;

  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (e.dead) continue;
    const dx = e.x - x;
    const dy = e.y - y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestTarget = e;
    }
  }

  if (sim.boss && !sim.boss.dead) {
    for (let i = 0; i < sim.boss.pylons.length; i++) {
      const py = sim.boss.pylons[i];
      if (!py.alive || py.dead) continue;
      const dx = py.x - x;
      const dy = py.y - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestTarget = py;
      }
    }
    const bdx = sim.boss.x - x;
    const bdy = sim.boss.y - y;
    const bdSq = bdx * bdx + bdy * bdy;
    if (bdSq < bestDistSq) {
      bestDistSq = bdSq;
      bestTarget = sim.boss;
    }
  }

  return bestTarget;
}

function updateOverdriveDrones(sim, playerDt, isFiring) {
  const p = sim.player;
  syncPlayerDrones(p);
  if (p.drones.length === 0) return;

  const orbitRadius = 38;
  const tetherStacks = getUpgradeStacks(p, 'gravity_tether');
  const ricochetStacks = getUpgradeStacks(p, 'ricochet_prism');
  const dmg = 11 * getPlayerDamageMultiplier(p);

  for (let i = 0; i < p.drones.length; i++) {
    const d = p.drones[i];
    d.angle += 2.6 * playerDt;
    d.x = p.x + Math.cos(d.angle) * orbitRadius;
    d.y = p.y + Math.sin(d.angle) * orbitRadius;

    if (d.fireCooldown > 0) {
      d.fireCooldown -= 1;
      continue;
    }

    const target = findNearestHostileTarget(sim, d.x, d.y, 520);
    if (!isFiring && !target) continue;

    const aim = target
      ? Math.atan2(target.y - d.y, target.x - d.x)
      : p.aimAngle;
    const spd = 710;
    pushBulletCapped(
      sim,
      createBullet(
        sim.nextEntityId++,
        'player',
        d.x,
        d.y,
        Math.cos(aim) * spd,
        Math.sin(aim) * spd,
        3.5,
        dmg,
        '#5cff9d',
        {
          bouncesLeft: ricochetStacks,
          gravityTether: tetherStacks,
          ttlTicks: 95 + ricochetStacks * 30,
        }
      )
    );
    d.fireCooldown = isFiring ? 16 : 24;
  }
}

function updateEnemies(sim, effDt, eventsOut) {
  const p = sim.player;
  const speedMul = sim.difficultyConfig.bulletSpeedMul;

  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (e.dead) continue;

    e.age += sim.timeScale;
    if (e.hitFlashTicks > 0) e.hitFlashTicks -= 1;
    if (e.spawnAnimTicks > 0) e.spawnAnimTicks -= 1;

    const dx = p.x - e.x;
    const dy = p.y - e.y;
    const distSq = dx * dx + dy * dy;
    const dist = Math.sqrt(distSq) || 1;
    const dirX = dx / dist;
    const dirY = dy / dist;
    e.angle = Math.atan2(dy, dx);

    // Archetype steering
    let desiredVx = 0;
    let desiredVy = 0;
    let wellPull = 0.2;

    if (e.kind === 'swarm') {
      const weave = Math.sin(e.age * 0.09 + e.id * 1.3) * 0.52;
      desiredVx = (dirX - dirY * weave) * e.speed;
      desiredVy = (dirY + dirX * weave) * e.speed;
      wellPull = 0.28;
    } else if (e.kind === 'sniper') {
      const strafeX = -dirY * e.strafeDir;
      const strafeY = dirX * e.strafeDir;
      if (dist < 290) {
        desiredVx = (-dirX * 0.8 + strafeX * 0.6) * e.speed;
        desiredVy = (-dirY * 0.8 + strafeY * 0.6) * e.speed;
      } else if (dist > 470) {
        desiredVx = (dirX * 0.8 + strafeX * 0.5) * e.speed;
        desiredVy = (dirY * 0.8 + strafeY * 0.5) * e.speed;
      } else {
        desiredVx = strafeX * e.speed * 0.85;
        desiredVy = strafeY * e.speed * 0.85;
      }
      wellPull = 0.14;
    } else if (e.kind === 'weaver') {
      const strafeX = -dirY * e.strafeDir;
      const strafeY = dirX * e.strafeDir;
      const radial = dist < 240 ? -0.6 : (dist > 360 ? 0.6 : 0.05);
      desiredVx = (dirX * radial + strafeX * 0.9) * e.speed;
      desiredVy = (dirY * radial + strafeY * 0.9) * e.speed;
      wellPull = 0.12;
    } else if (e.kind === 'fractal') {
      const zig = Math.sin(e.age * 0.11 + e.id) >= 0 ? 0.45 : -0.45;
      desiredVx = (dirX - dirY * zig) * e.speed;
      desiredVy = (dirY + dirX * zig) * e.speed;
      wellPull = 0.24;
    } else if (e.kind === 'juggernaut') {
      desiredVx = dirX * e.speed;
      desiredVy = dirY * e.speed;
      wellPull = 0.07;
    }

    const blend = Math.min(1, effDt * 4.5);
    e.vx += (desiredVx - e.vx) * blend;
    e.vy += (desiredVy - e.vy) * blend;

    if (sim.wells.length > 0 && wellPull > 0) {
      applyGravityWells(e, sim.wells, effDt, wellPull);
    }

    e.x += e.vx * effDt;
    e.y += e.vy * effDt;
    const clamped = clampArena(e.x, e.y, e.radius + 4);
    e.x = clamped.x;
    e.y = clamped.y;
    if (clamped.hitWall) {
      e.strafeDir = -e.strafeDir;
    }

    // Archetype attacks
    if (e.spawnAnimTicks > 0) continue;

    e.fireTimer -= effDt;
    if (e.kind === 'swarm' && e.fireTimer <= 0) {
      e.fireTimer = e.fireInterval;
      if (dist > 110) {
        const spd = 255 * speedMul;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            e.x + dirX * (e.radius + 4),
            e.y + dirY * (e.radius + 4),
            dirX * spd,
            dirY * spd,
            4.5,
            1,
            '#ff4f8b',
            { gravityMul: 0.95 }
          )
        );
      }
    } else if (e.kind === 'sniper') {
      e.specialTimer -= effDt;
      if (e.specialTimer <= 0) {
        e.specialTimer = e.specialInterval;
        const laser = createLaser(
          sim.nextEntityId++,
          e.id,
          e.x,
          e.y,
          e.angle,
          1500,
          52,
          18,
          10,
          1,
          '#ffae33'
        );
        sim.lasers.push(laser);
      }
    } else if (e.kind === 'weaver') {
      if (e.fireTimer <= 0) {
        e.fireTimer = e.fireInterval;
        const spd = 225 * speedMul;
        for (let k = -1; k <= 1; k++) {
          const a = e.angle + k * 0.24;
          pushBulletCapped(
            sim,
            createBullet(
              sim.nextEntityId++,
              'enemy',
              e.x + Math.cos(a) * (e.radius + 4),
              e.y + Math.sin(a) * (e.radius + 4),
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              5,
              1,
              '#b56bff',
              { gravityMul: 1.2 }
            )
          );
        }
      }
      e.specialTimer -= effDt;
      if (e.specialTimer <= 0) {
        e.specialTimer = e.specialInterval;
        const sign = (e.burstPhase % 2 === 0) ? 1 : -1;
        e.burstPhase += 1;
        const wx = clamp((e.x + p.x) * 0.5 + sim.prng.range(-70, 70), 140, ARENA_W - 140);
        const wy = clamp((e.y + p.y) * 0.5 + sim.prng.range(-70, 70), 120, ARENA_H - 120);
        const well = createGravityWell(
          sim.nextEntityId++,
          wx,
          wy,
          760,
          150,
          sign,
          380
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
    } else if (e.kind === 'fractal' && e.fireTimer <= 0) {
      e.fireTimer = e.fireInterval;
      const spd = 240 * speedMul;
      const spread = e.splitGen === 0 ? 0.19 : 0.12;
      for (let s = -1; s <= 1; s += 2) {
        const a = e.angle + s * spread;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            e.x + Math.cos(a) * (e.radius + 4),
            e.y + Math.sin(a) * (e.radius + 4),
            Math.cos(a) * spd,
            Math.sin(a) * spd,
            4.5,
            1,
            '#33f3c8',
            { gravityMul: 0.9 }
          )
        );
      }
    } else if (e.kind === 'juggernaut' && e.fireTimer <= 0) {
      e.fireTimer = e.fireInterval;
      const count = sim.wave >= 5 ? 16 : 12;
      const offset = (e.burstPhase % 2) * (Math.PI / count);
      e.burstPhase += 1;
      const spd = 195 * speedMul;
      for (let k = 0; k < count; k++) {
        const a = offset + (k * TWO_PI) / count;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            e.x + Math.cos(a) * (e.radius + 5),
            e.y + Math.sin(a) * (e.radius + 5),
            Math.cos(a) * spd,
            Math.sin(a) * spd,
            5.5,
            1,
            '#ff3b4e',
            { gravityMul: 0.95, ttlTicks: 340 }
          )
        );
      }
    }
  }
}

function findLaserOwner(sim, ownerId) {
  if (sim.boss && !sim.boss.dead && sim.boss.id === ownerId) {
    return { entity: sim.boss, isBoss: true };
  }
  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (!e.dead && e.id === ownerId) {
      return { entity: e, isBoss: false };
    }
  }
  return null;
}

function updateLasers(sim, eventsOut) {
  const p = sim.player;
  for (let i = 0; i < sim.lasers.length; i++) {
    const l = sim.lasers[i];
    if (l.dead) continue;

    if (l.state === 'telegraph') {
      const owner = findLaserOwner(sim, l.ownerId);
      if (!owner) {
        l.dead = true;
        continue;
      }
      l.x1 = owner.entity.x;
      l.y1 = owner.entity.y;
      // Snipers track player until the final 18-tick aim-lock telegraph interval
      if (!owner.isBoss && l.telegraphTicks > 18) {
        l.angle = Math.atan2(p.y - l.y1, p.x - l.x1);
      }
      l.x2 = l.x1 + Math.cos(l.angle) * l.length;
      l.y2 = l.y1 + Math.sin(l.angle) * l.length;

      l.telegraphTicks -= sim.timeScale;
      if (l.telegraphTicks <= 0) {
        l.state = 'active';
        sim.shakeIntensity = Math.max(sim.shakeIntensity, 4.5);
        eventsOut.push({
          type: 'laser_fire',
          x: l.x1,
          y: l.y1,
          value: l.angle,
          color: l.color,
          intensity: 1.25,
          id: l.id,
        });
      }
    } else if (l.state === 'active') {
      const owner = findLaserOwner(sim, l.ownerId);
      if (owner) {
        l.x1 = owner.entity.x;
        l.y1 = owner.entity.y;
        l.x2 = l.x1 + Math.cos(l.angle) * l.length;
        l.y2 = l.y1 + Math.sin(l.angle) * l.length;
      }

      const distSq = pointToSegmentDistSq(p.x, p.y, l.x1, l.y1, l.x2, l.y2);
      const hitR = PLAYER_RADIUS + l.width * 0.45;
      const grazeR = PLAYER_GRAZE_RADIUS + l.width * 0.5;
      if (distSq <= hitR * hitR) {
        if (p.invulnTicks <= 0) {
          damagePlayer(sim, l.damage || 1, p.x, p.y, eventsOut);
        } else if (!l.grazed) {
          l.grazed = true;
          handlePlayerGraze(sim, p.x, p.y, eventsOut);
        }
      } else if (!l.grazed && distSq <= grazeR * grazeR) {
        l.grazed = true;
        handlePlayerGraze(sim, p.x, p.y, eventsOut);
      }

      l.activeTicks -= sim.timeScale;
      if (l.activeTicks <= 0) {
        l.state = 'fade';
      }
    } else {
      l.fadeTicks -= sim.timeScale;
      if (l.fadeTicks <= 0) {
        l.dead = true;
      }
    }
  }
  compactInPlace(sim.lasers);
}

function applyGravityTetherHoming(sim, b, bDt, enemyCount, queryBuf) {
  let nearWell = false;
  for (let w = 0; w < sim.wells.length; w++) {
    const well = sim.wells[w];
    if (well.dead) continue;
    const dx = well.x - b.x;
    const dy = well.y - b.y;
    const r = well.radius * 1.45;
    if (dx * dx + dy * dy <= r * r) {
      nearWell = true;
      break;
    }
  }

  const searchR = nearWell ? 330 : 210;
  let bestTarget = null;
  let bestDistSq = searchR * searchR;

  sim.grid.query(b.x, b.y, searchR, queryBuf);
  for (let i = 0; i < queryBuf.length; i++) {
    const id = queryBuf[i];
    if (id >= enemyCount) continue;
    const e = sim.enemies[id];
    if (!e || e.dead) continue;
    const dx = e.x - b.x;
    const dy = e.y - b.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestTarget = e;
    }
  }

  if (sim.boss && !sim.boss.dead) {
    for (let i = 0; i < sim.boss.pylons.length; i++) {
      const py = sim.boss.pylons[i];
      if (!py.alive || py.dead) continue;
      const dx = py.x - b.x;
      const dy = py.y - b.y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestTarget = py;
      }
    }
    const bdx = sim.boss.x - b.x;
    const bdy = sim.boss.y - b.y;
    const bdSq = bdx * bdx + bdy * bdy;
    if (bdSq < bestDistSq) {
      bestDistSq = bdSq;
      bestTarget = sim.boss;
    }
  }

  if (!bestTarget) return;

  const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
  if (speed < 1e-3) return;

  const curAngle = Math.atan2(b.vy, b.vx);
  const targetAngle = Math.atan2(bestTarget.y - b.y, bestTarget.x - b.x);
  let delta = targetAngle - curAngle;
  while (delta > Math.PI) delta -= TWO_PI;
  while (delta < -Math.PI) delta += TWO_PI;

  const turnRate = (nearWell ? 5.8 : 2.2) * b.gravityTether * bDt;
  const clampedDelta = clamp(delta, -turnRate, turnRate);
  const nextAngle = curAngle + clampedDelta;
  b.vx = Math.cos(nextAngle) * speed;
  b.vy = Math.sin(nextAngle) * speed;
}

function updateBulletsAndPopulateGrid(sim, effDt) {
  const p = sim.player;
  const grid = sim.grid;
  const queryBuf = sim._queryBuf;
  const enemyCount = sim.enemies.length;
  const maxEnemySpeed = 620 * sim.difficultyConfig.bulletSpeedMul;
  const maxEnemySpeedSq = maxEnemySpeed * maxEnemySpeed;
  const maxPlayerSpeed = 960;
  const maxPlayerSpeedSq = maxPlayerSpeed * maxPlayerSpeed;

  // Populate spatial hash with final enemy positions for this tick
  grid.clear();
  for (let i = 0; i < enemyCount; i++) {
    const e = sim.enemies[i];
    if (!e.dead) {
      grid.insert(i, e.x, e.y, e.radius);
    }
  }

  const playerBulletDt = FIXED_DT * (p.chronoActive ? 0.85 : 1.0);
  const bulletCount = sim.bullets.length;

  for (let j = 0; j < bulletCount; j++) {
    const b = sim.bullets[j];
    if (b.dead) continue;

    const isPlayer = b.owner === 'player';
    const bDt = isPlayer ? playerBulletDt : effDt;
    const tickStep = isPlayer ? 1 : sim.timeScale;

    b.prevX = b.x;
    b.prevY = b.y;
    if (b.age !== undefined) b.age += tickStep;
    if (b.ttlTicks !== undefined) {
      b.ttlTicks -= tickStep;
      if (b.ttlTicks <= 0) {
        b.dead = true;
        continue;
      }
    }

    if (b.riftWake) {
      if (b.hitCooldown > 0) b.hitCooldown -= 1;
      grid.insert(enemyCount + j, b.x, b.y, b.radius);
      continue;
    }

    if (b.gravityAffected !== false && sim.wells.length > 0) {
      applyGravityWells(b, sim.wells, bDt, b.gravityMul !== undefined ? b.gravityMul : 1.0);
    }

    if (isPlayer && b.gravityTether > 0) {
      applyGravityTetherHoming(sim, b, bDt, enemyCount, queryBuf);
    }

    // Clamp bullet velocity to prevent slingshot tunneling
    const vSq = b.vx * b.vx + b.vy * b.vy;
    const maxSq = isPlayer ? maxPlayerSpeedSq : maxEnemySpeedSq;
    if (vSq > maxSq) {
      const scale = (isPlayer ? maxPlayerSpeed : maxEnemySpeed) / Math.sqrt(vSq);
      b.vx *= scale;
      b.vy *= scale;
    }

    b.x += b.vx * bDt;
    b.y += b.vy * bDt;

    // Wall ricochet prism for player bullets or arena bounds cull
    if (b.bouncesLeft > 0) {
      let bounced = false;
      const r = b.radius || 4;
      if (b.x < r) {
        b.x = r;
        b.vx = Math.abs(b.vx);
        bounced = true;
      } else if (b.x > ARENA_W - r) {
        b.x = ARENA_W - r;
        b.vx = -Math.abs(b.vx);
        bounced = true;
      }
      if (b.y < r) {
        b.y = r;
        b.vy = Math.abs(b.vy);
        bounced = true;
      } else if (b.y > ARENA_H - r) {
        b.y = ARENA_H - r;
        b.vy = -Math.abs(b.vy);
        bounced = true;
      }
      if (bounced) {
        b.bouncesLeft -= 1;
        b.bouncesDone = (b.bouncesDone || 0) + 1;
        b.damage = b.damage * 1.25;
        b.vx *= 1.06;
        b.vy *= 1.06;
        b.color = '#ffea5c';
      }
    } else if (
      b.x < -36 ||
      b.x > ARENA_W + 36 ||
      b.y < -36 ||
      b.y > ARENA_H + 36
    ) {
      b.dead = true;
      continue;
    }

    grid.insert(enemyCount + j, b.x, b.y, b.radius || 4);
  }

  return enemyCount;
}

function resolveCollisions(sim, enemyCount, eventsOut) {
  const p = sim.player;
  const grid = sim.grid;
  const queryBuf = sim._queryBuf;
  const bulletCount = sim.bullets.length;

  // 1. Player projectiles vs enemies, boss pylons & boss core
  for (let j = 0; j < bulletCount; j++) {
    const b = sim.bullets[j];
    if (b.dead || b.owner !== 'player') continue;

    const isWake = Boolean(b.riftWake);
    if (isWake && b.hitCooldown > 0) continue;

    let wakeHitAny = false;
    const bRadius = b.radius || 4;
    grid.query(b.x, b.y, bRadius + 30, queryBuf);

    for (let k = 0; k < queryBuf.length; k++) {
      const id = queryBuf[k];
      if (id >= enemyCount) continue;
      const e = sim.enemies[id];
      if (!e || e.dead) continue;
      if (circleIntersects(b.x, b.y, bRadius, e.x, e.y, e.radius)) {
        damageEnemy(sim, e, b.damage, b.vx, b.vy, eventsOut);
        wakeHitAny = true;
        if (!b.pierce) {
          b.dead = true;
          break;
        }
      }
    }

    if (!b.dead && sim.boss && !sim.boss.dead) {
      // Check orbital pylons first so shields intercept outer trajectories
      for (let m = 0; m < sim.boss.pylons.length; m++) {
        const py = sim.boss.pylons[m];
        if (!py.alive || py.dead) continue;
        if (circleIntersects(b.x, b.y, bRadius, py.x, py.y, py.radius)) {
          damageBossPylon(sim, sim.boss, py, b.damage, eventsOut);
          wakeHitAny = true;
          if (!b.pierce) {
            b.dead = true;
            break;
          }
        }
      }
      if (!b.dead && sim.boss && !sim.boss.dead) {
        if (circleIntersects(b.x, b.y, bRadius, sim.boss.x, sim.boss.y, sim.boss.radius)) {
          damageBossCore(sim, sim.boss, b.damage, eventsOut);
          wakeHitAny = true;
          if (!b.pierce) {
            b.dead = true;
          }
        }
      }
    }

    if (isWake && wakeHitAny) {
      b.hitCooldown = 7;
    }
  }

  // 2. Enemy bullets & enemies vs Player (Graze + Direct Hit)
  if (sim.status !== 'playing' || p.dead) return;

  grid.query(p.x, p.y, PLAYER_GRAZE_RADIUS + 34, queryBuf);
  for (let k = 0; k < queryBuf.length; k++) {
    const id = queryBuf[k];
    if (id < enemyCount) {
      const e = sim.enemies[id];
      if (!e || e.dead) continue;
      if (circleIntersects(p.x, p.y, PLAYER_RADIUS, e.x, e.y, e.radius)) {
        damagePlayer(sim, 1, e.x, e.y, eventsOut);
        // Gentle knockback separation
        const n = normalizeVec(e.x - p.x, e.y - p.y);
        e.vx += n.x * 160;
        e.vy += n.y * 160;
        if (p.dead) return;
      }
    } else {
      const b = sim.bullets[id - enemyCount];
      if (!b || b.dead || b.owner !== 'enemy') continue;
      const bRadius = b.radius || 4;
      if (circleIntersects(p.x, p.y, PLAYER_RADIUS, b.x, b.y, bRadius)) {
        if (p.invulnTicks <= 0) {
          b.dead = true;
          damagePlayer(sim, b.damage || 1, b.x, b.y, eventsOut);
          if (p.dead) return;
        } else if (!b.grazed) {
          // Phase-Dash i-frames grant safe graze right through bullets!
          b.grazed = true;
          handlePlayerGraze(sim, b.x, b.y, eventsOut);
        }
      } else if (!b.grazed && circleIntersects(p.x, p.y, PLAYER_GRAZE_RADIUS, b.x, b.y, bRadius)) {
        b.grazed = true;
        handlePlayerGraze(sim, b.x, b.y, eventsOut);
      }
    }
  }

  // 3. Boss & pylons body contact vs Player
  if (sim.boss && !sim.boss.dead && !p.dead) {
    if (circleIntersects(p.x, p.y, PLAYER_RADIUS, sim.boss.x, sim.boss.y, sim.boss.radius)) {
      damagePlayer(sim, 1, sim.boss.x, sim.boss.y, eventsOut);
    }
    if (sim.boss && !sim.boss.dead && !p.dead) {
      for (let m = 0; m < sim.boss.pylons.length; m++) {
        const py = sim.boss.pylons[m];
        if (!py.alive || py.dead) continue;
        if (circleIntersects(p.x, p.y, PLAYER_RADIUS, py.x, py.y, py.radius)) {
          damagePlayer(sim, 1, py.x, py.y, eventsOut);
          if (p.dead) break;
        }
      }
    }
  }
}

function updateShards(sim, eventsOut) {
  const p = sim.player;
  const magnetRadius = p.chronoActive || sim._waveCleared ? 1600 : 210;
  const magnetSq = magnetRadius * magnetRadius;
  const pickupR = PLAYER_RADIUS + 14;
  const pickupSq = pickupR * pickupR;
  const chronoGainMul = getChronoGainMultiplier(p);

  for (let i = 0; i < sim.shards.length; i++) {
    const s = sim.shards[i];
    if (s.dead) continue;

    s.age += 1;
    s.ttlTicks -= 1;
    if (s.ttlTicks <= 0) {
      s.dead = true;
      continue;
    }

    const dx = p.x - s.x;
    const dy = p.y - s.y;
    const dSq = dx * dx + dy * dy;

    if (dSq <= pickupSq) {
      s.dead = true;
      const award = Math.round(s.value * getComboMultiplier(p.combo) * sim.difficultyConfig.scoreMul);
      sim.score += award;
      p.chrono = Math.min(CHRONO_MAX, p.chrono + 1.5 * chronoGainMul);
      if (p.combo > 0) {
        p.comboTimer = Math.max(p.comboTimer, 3.2);
      }
      eventsOut.push({
        type: 'shard_pickup',
        x: s.x,
        y: s.y,
        value: award,
      });
      continue;
    }

    if (s.magnetized || dSq <= magnetSq) {
      s.magnetized = true;
      const dist = Math.sqrt(dSq) || 1;
      const pullSpeed = 540 + (sim._waveCleared ? 240 : 0);
      s.vx += ((dx / dist) * pullSpeed - s.vx) * 0.25;
      s.vy += ((dy / dist) * pullSpeed - s.vy) * 0.25;
    } else {
      s.vx *= 0.93;
      s.vy *= 0.93;
    }

    s.x += s.vx * FIXED_DT;
    s.y += s.vy * FIXED_DT;
    const clamped = clampArena(s.x, s.y, s.radius);
    s.x = clamped.x;
    s.y = clamped.y;
  }

  compactInPlace(sim.shards);
}

export function createSimulation({ seed = 1337, difficulty = 'standard', mode = 'arcade' } = {}) {
  const normalizedSeed = (seed === undefined || seed === null ? 1337 : seed) >>> 0;
  const diffKey = DIFFICULTIES[difficulty] ? difficulty : 'standard';
  const difficultyConfig = DIFFICULTIES[diffKey];

  const sim = {
    seed: normalizedSeed,
    difficulty: diffKey,
    difficultyConfig,
    mode: mode || 'arcade',
    tick: 0,
    simTime: 0,
    timeScale: 1.0,
    status: 'playing',
    prng: createPRNG(normalizedSeed),
    grid: new SpatialHashGrid(SPATIAL_CELL_SIZE),
    player: createPlayer(difficultyConfig),
    enemies: [],
    bullets: [],
    wells: [],
    shards: [],
    lasers: [],
    boss: null,
    wave: 0,
    waveTitle: '',
    wavePendingSpawns: [],
    waveClearDelay: 0,
    kills: 0,
    score: 0,
    combo: 0,
    pendingUpgrades: [],
    upgradeHistory: [],
    nextEntityId: 1,
    stateHash: '00000000',
    hitStopTicks: 0,
    shakeIntensity: 0,
    maxBullets: MAX_BULLETS,
    _waveCleared: false,
    _wave1Announced: false,
    _queryBuf: [],
  };

  // Spawn Wave 1 immediately so frame 0 renders a live sector cleanly
  const initEvents = [];
  spawnWaveEntities(sim, 1, initEvents);
  sim.combo = sim.player.combo;
  sim.stateHash = computeStateHash(sim);
  return sim;
}

export function stepSimulation(sim, input, eventsOut = []) {
  if (!sim || sim.status !== 'playing') {
    return eventsOut;
  }

  sim.tick += 1;

  // Announce wave 1 on the very first stepped tick so audio/UI/event listeners receive it
  if (sim.tick === 1 && !sim._wave1Announced) {
    sim._wave1Announced = true;
    eventsOut.push({
      type: 'wave_start',
      x: ARENA_W * 0.5,
      y: ARENA_H * 0.5,
      value: sim.wave,
      id: sim.waveTitle,
    });
  }

  const p = sim.player;
  const { buttons, aimByte, aimAngle } = quantizeInput(input, p.aimByte);
  p.aimByte = aimByte;
  p.aimAngle = aimAngle;

  const isHitStopped = sim.hitStopTicks > 0;
  if (isHitStopped) {
    sim.hitStopTicks -= 1;
  }

  sim.shakeIntensity = sim.shakeIntensity > 0.15 ? sim.shakeIntensity * 0.86 : 0;

  // 1. Chrono-Shift time dilation
  const chronoHeld = (buttons & INPUT_BITS.CHRONO) !== 0;
  const wasChrono = p.chronoActive;
  if (chronoHeld) {
    if (!p.chronoActive && p.chrono >= 5) {
      p.chronoActive = true;
    }
    if (p.chronoActive) {
      const drain = CHRONO_DRAIN_PER_SEC * getChronoDrainMultiplier(p) * FIXED_DT;
      p.chrono = Math.max(0, p.chrono - drain);
      if (p.chrono <= 0) {
        p.chronoActive = false;
      }
    }
  } else {
    p.chronoActive = false;
  }

  if (!wasChrono && p.chronoActive) {
    eventsOut.push({ type: 'chrono_start', x: p.x, y: p.y, value: p.chrono });
  } else if (wasChrono && !p.chronoActive) {
    eventsOut.push({ type: 'chrono_end', x: p.x, y: p.y, value: p.chrono });
  }

  sim.timeScale = p.chronoActive ? CHRONO_TIME_SCALE : 1.0;
  const hitStopMul = isHitStopped ? 0.08 : 1.0;
  const effDt = FIXED_DT * sim.timeScale * hitStopMul;
  const playerDt = FIXED_DT * (p.chronoActive ? 0.78 : 1.0) * (isHitStopped ? 0.35 : 1.0);
  sim.simTime += effDt;

  // 2. Player timers & combo decay
  if (p.invulnTicks > 0) p.invulnTicks -= 1;
  if (p.hitFlashTicks > 0) p.hitFlashTicks -= 1;
  if (p.dashCooldown > 0) p.dashCooldown -= 1;
  if (p.fireCooldown > 0) p.fireCooldown -= 1;
  if (p.novaPulseTicks > 0) p.novaPulseTicks -= 1;

  if (p.combo > 0) {
    p.comboTimer -= effDt;
    if (p.comboTimer <= 0) {
      p.combo = 0;
      p.comboTimer = 0;
    }
  }

  // 3. Player Movement & Phase-Dash
  let moveX = 0;
  let moveY = 0;
  if (buttons & INPUT_BITS.LEFT) moveX -= 1;
  if (buttons & INPUT_BITS.RIGHT) moveX += 1;
  if (buttons & INPUT_BITS.UP) moveY -= 1;
  if (buttons & INPUT_BITS.DOWN) moveY += 1;
  const moveNorm = normalizeVec(moveX, moveY);

  const dashPressed = (buttons & INPUT_BITS.DASH) !== 0;
  if (dashPressed && p.dashCooldown <= 0 && p.dashTicks <= 0) {
    p.dashDirX = moveNorm.len > 0 ? moveNorm.x : Math.cos(aimAngle);
    p.dashDirY = moveNorm.len > 0 ? moveNorm.y : Math.sin(aimAngle);
    p.dashTicks = DASH_DURATION_TICKS;
    p.dashCooldown = getDashCooldownTicks(p);
    p.invulnTicks = Math.max(p.invulnTicks, DASH_IFRAMES_TICKS);
    eventsOut.push({
      type: 'player_dash',
      x: p.x,
      y: p.y,
      value: aimAngle,
      intensity: 1.0,
    });
  }

  const phaseCapStacks = getUpgradeStacks(p, 'phase_capacitor');
  if (p.dashTicks > 0) {
    p.vx = p.dashDirX * DASH_SPEED;
    p.vy = p.dashDirY * DASH_SPEED;
    p.x += p.vx * FIXED_DT;
    p.y += p.vy * FIXED_DT;
    p.dashTicks -= 1;

    // Phase Capacitor leaves damaging dimensional rift wakes along dash trail
    if (phaseCapStacks > 0 && p.dashTicks % 2 === 0) {
      pushBulletCapped(
        sim,
        createBullet(
          sim.nextEntityId++,
          'player',
          p.x,
          p.y,
          0,
          0,
          26 + phaseCapStacks * 6,
          14 * phaseCapStacks,
          '#9d7dff',
          {
            riftWake: true,
            pierce: true,
            gravityAffected: false,
            ttlTicks: 32 + phaseCapStacks * 10,
          }
        )
      );
    }
  } else {
    const targetVx = moveNorm.x * PLAYER_SPEED;
    const targetVy = moveNorm.y * PLAYER_SPEED;
    p.vx += (targetVx - p.vx) * 0.42;
    p.vy += (targetVy - p.vy) * 0.42;

    if (sim.wells.length > 0) {
      applyGravityWells(p, sim.wells, playerDt, 0.28);
    }

    const maxPlayerVel = PLAYER_SPEED * 1.65;
    const pVelSq = p.vx * p.vx + p.vy * p.vy;
    if (pVelSq > maxPlayerVel * maxPlayerVel) {
      const s = maxPlayerVel / Math.sqrt(pVelSq);
      p.vx *= s;
      p.vy *= s;
    }

    p.x += p.vx * playerDt;
    p.y += p.vy * playerDt;
  }

  const pClamped = clampArena(p.x, p.y, PLAYER_RADIUS);
  p.x = pClamped.x;
  p.y = pClamped.y;

  // 4. Player Weapons & Overdrive Drones
  const isFiring = (buttons & INPUT_BITS.FIRE) !== 0;
  if (isFiring && p.fireCooldown <= 0) {
    firePlayerWeapon(sim, eventsOut);
  }
  updateOverdriveDrones(sim, playerDt, isFiring);

  // 5. Pending Wave Reinforcements
  if (sim.wavePendingSpawns.length > 0) {
    let write = 0;
    for (let i = 0; i < sim.wavePendingSpawns.length; i++) {
      const entry = sim.wavePendingSpawns[i];
      if (entry.spawnAtTick <= sim.tick) {
        spawnEnemyAtSafeEdge(sim, entry.kind, sim.wave, eventsOut);
      } else {
        sim.wavePendingSpawns[write++] = entry;
      }
    }
    sim.wavePendingSpawns.length = write;
  }

  // 6. Gravity Wells Lifetime
  for (let i = 0; i < sim.wells.length; i++) {
    const w = sim.wells[i];
    if (w.dead) continue;
    w.age += sim.timeScale;
    if (w.ttlTicks !== undefined) {
      w.ttlTicks -= sim.timeScale;
      if (w.ttlTicks <= 0) {
        w.dead = true;
      }
    }
  }
  compactInPlace(sim.wells);

  // 7. Enemies, Boss & Lasers
  updateEnemies(sim, effDt, eventsOut);
  if (sim.boss && !sim.boss.dead) {
    updateBoss(sim, sim.boss, effDt, eventsOut);
  }
  updateLasers(sim, eventsOut);

  // 8. Bullets + SpatialHashGrid Population + Collisions
  const enemyCount = updateBulletsAndPopulateGrid(sim, effDt);
  resolveCollisions(sim, enemyCount, eventsOut);

  // 9. Energy Shards
  if (sim.status === 'playing') {
    updateShards(sim, eventsOut);
  }

  // 10. Compact dead entities cleanly in-place
  compactInPlace(sim.enemies);
  compactInPlace(sim.bullets);

  // 11. Wave Clear & Tactical Upgrade Draft transition
  if (sim.status === 'playing') {
    const sectorEmpty =
      sim.enemies.length === 0 &&
      sim.wavePendingSpawns.length === 0 &&
      (!sim.boss || sim.boss.dead);

    if (sectorEmpty) {
      if (!sim._waveCleared) {
        sim._waveCleared = true;
        sim.waveClearDelay = 30;
        const clearBonus = Math.round(300 * sim.wave * sim.difficultyConfig.scoreMul);
        sim.score += clearBonus;
        eventsOut.push({
          type: 'wave_clear',
          x: ARENA_W * 0.5,
          y: ARENA_H * 0.5,
          value: sim.wave,
        });
      } else if (sim.waveClearDelay > 0) {
        sim.waveClearDelay -= 1;
      }

      if (sim._waveCleared && sim.waveClearDelay <= 0) {
        p.chronoActive = false;
        sim.timeScale = 1.0;
        sim.pendingUpgrades = rollUpgradeChoices(sim.prng, p.upgrades, 3);
        sim.status = 'upgrade_draft';
        eventsOut.push({
          type: 'upgrade_offer',
          x: p.x,
          y: p.y,
          value: sim.wave,
        });
      }
    }
  }

  sim.combo = p.combo;
  sim.stateHash = computeStateHash(sim);
  return eventsOut;
}

export function chooseUpgrade(sim, choiceIndex, eventsOut = []) {
  if (!sim || sim.status !== 'upgrade_draft') return false;
  if (!Number.isInteger(choiceIndex)) return false;
  if (choiceIndex < 0 || choiceIndex >= sim.pendingUpgrades.length) return false;

  const chosen = sim.pendingUpgrades[choiceIndex];
  if (!chosen) return false;

  applyUpgrade(sim.player, chosen.id);
  sim.upgradeHistory.push({
    tick: sim.tick,
    index: choiceIndex,
    id: chosen.id,
  });

  sim.pendingUpgrades = [];
  sim._waveCleared = false;
  sim.waveClearDelay = 0;
  sim.status = 'playing';

  eventsOut.push({
    type: 'upgrade_pick',
    x: sim.player.x,
    y: sim.player.y,
    value: choiceIndex,
    id: chosen.id,
    color: chosen.accent,
  });

  spawnWaveEntities(sim, sim.wave + 1, eventsOut);
  sim.combo = sim.player.combo;
  sim.stateHash = computeStateHash(sim);
  return true;
}

export function getSimulationSummary(sim) {
  return {
    tick: sim.tick,
    score: sim.score,
    wave: sim.wave,
    kills: sim.kills,
    maxCombo: sim.player.maxCombo,
    grazeCount: sim.player.grazeCount,
    hp: sim.player.hp,
    maxHp: sim.player.maxHp,
    status: sim.status,
    seed: sim.seed,
    difficulty: sim.difficulty,
    mode: sim.mode,
    stateHash: sim.stateHash,
  };
}
