import {
  ARENA_W,
  ARENA_H,
  FIXED_DT,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  DASH_SPEED,
  DASH_DURATION_TICKS,
  DASH_IFRAMES_TICKS,
  CHRONO_MAX,
  CHRONO_DRAIN_PER_SEC,
  CHRONO_GRAZE_GAIN,
  CHRONO_KILL_GAIN,
  DIFFICULTIES,
  INPUT_BITS,
  SPATIAL_CELL_SIZE,
  DRAFT_ACTION_KINDS,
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
  createHazard,
  pushBulletCapped,
  pushWellCapped,
  pushHazardCapped,
} from './entities.js';
import {
  rollUpgradeChoices,
  applyUpgrade,
  getUpgradeStacks,
  hasSynergy,
  hasPact,
  getAscensionStacks,
  getTotalAscensionLevel,
  getDashCooldownTicks,
  getPlayerDamageMultiplier,
  getPlayerFireRateMultiplier,
  getPlayerSpeedMultiplier,
  getPlayerScoreMultiplier,
  getPlayerCritStats,
  getPlayerGrazeRadius,
  getPlayerMaxChrono,
  getPlayerChronoTimeScale,
  getPlayerShardMagnetMultiplier,
  getChronoGainMultiplier,
  getChronoDrainMultiplier,
  getGrazingNovaThreshold,
  syncPlayerDrones,
} from './upgrades.js';
import {
  getTransmissionForEvent,
  rollAnomalyEvent,
  checkLoreUnlocks,
  getLoreById,
} from './narrative.js';
import {
  ODYSSEY_STAGES_PER_LEVEL,
  CHAT_WORLD_EVENTS,
  getOdysseyLevelSpec,
} from './odyssey.js';
import { spawnWaveEntities, spawnOdysseyStage, spawnEnemyAtSafeEdge } from './waves.js';
import {
  updateBoss,
  damageBossCore,
  damageBossPylon,
} from './boss.js';

const TWO_PI = Math.PI * 2;
const COMBO_DURATION_SEC = 4.2;

const NARRATIVE_EVENT_TYPES = new Set([
  'wave_start',
  'biome_shift',
  'loop_ascension',
  'boss_spawn',
  'boss_phase',
  'boss_kill',
  'synergy_unlock',
  'upgrade_pick',
  'anomaly_offer',
  'anomaly_resolve',
]);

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

function getEnemyBulletSpeedMul(sim) {
  const diffMul = sim.difficultyConfig?.bulletSpeedMul ?? 1.0;
  const mutMul = sim.activeMutator?.bulletSpeedMul ?? 1.0;
  const greedMul = hasPact(sim.player, 'pact_singularity_greed') ? 1.18 : 1.0;
  return diffMul * mutMul * greedMul;
}

function getTotalScoreMul(sim) {
  const diffMul = sim.difficultyConfig?.scoreMul ?? 1.0;
  const mutMul = sim.activeMutator?.scoreMul ?? 1.0;
  const playerMul = getPlayerScoreMultiplier(sim.player);
  const overdriveMul = sim.overdriveTicks > 0 ? 1.5 : 1.0;
  return diffMul * mutMul * playerMul * overdriveMul;
}

function syncSimMeta(sim) {
  const p = sim.player;
  if (!p) return;
  sim.combo = p.combo;
  sim.rerolls = p.rerolls || 0;
  sim.banishes = p.banishes || 0;
  sim.activeSynergies = p.synergies || [];
  sim.activePacts = p.pacts || [];
  sim.ascensionLevel = getTotalAscensionLevel(p);
  p.chronoMax = getPlayerMaxChrono(p);
  p.grazeRadius = getPlayerGrazeRadius(p);
}

function buildRollOptions(sim, extra = null) {
  const p = sim.player;
  const base = {
    banishedIds: p.banishedIds || [],
    wave: sim.wave || 1,
    activeSynergies: p.synergies || [],
    activePacts: p.pacts || [],
    ascensions: p.ascensions || {},
  };
  if (extra) {
    return { ...base, ...extra };
  }
  return base;
}

function processNarrativeEvents(sim, eventsOut, startIndex) {
  const endIndex = eventsOut.length;
  let hasRelevant = false;
  for (let i = startIndex; i < endIndex; i++) {
    const ev = eventsOut[i];
    if (ev && NARRATIVE_EVENT_TYPES.has(ev.type)) {
      hasRelevant = true;
      break;
    }
  }
  if (!hasRelevant) return;

  const slice = startIndex === 0 ? eventsOut.slice(0, endIndex) : eventsOut.slice(startIndex, endIndex);

  for (let i = 0; i < slice.length; i++) {
    const ev = slice[i];
    if (!ev || !NARRATIVE_EVENT_TYPES.has(ev.type)) continue;
    const tx = getTransmissionForEvent(ev, sim);
    if (tx) {
      sim.lastTransmission = {
        speaker: tx.speaker,
        title: tx.title,
        text: tx.text,
        accent: tx.accent,
        ttlTicks: tx.ttlTicks,
        tick: sim.tick,
      };
      eventsOut.push({
        type: 'transmission',
        speaker: tx.speaker,
        title: tx.title,
        text: tx.text,
        accent: tx.accent,
        ttlTicks: tx.ttlTicks,
      });
    }
  }

  const newlyUnlocked = checkLoreUnlocks(sim, slice);
  if (newlyUnlocked.length > 0) {
    if (!Array.isArray(sim.unlockedLoreIds)) {
      sim.unlockedLoreIds = [];
    }
    for (let i = 0; i < newlyUnlocked.length; i++) {
      const loreId = newlyUnlocked[i];
      if (!sim.unlockedLoreIds.includes(loreId)) {
        sim.unlockedLoreIds.push(loreId);
        const entry = getLoreById(loreId);
        eventsOut.push({
          type: 'lore_unlock',
          id: loreId,
          title: entry ? entry.title : loreId,
          category: entry ? entry.category : 'SECTOR',
        });
      }
    }
  }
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

function triggerArcConduit(sim, originX, originY, sourceEnemyId, baseDamage, eventsOut) {
  const p = sim.player;
  const arcStacks = getUpgradeStacks(p, 'arc_conduit');
  if (arcStacks <= 0) return;

  const maxJumps = arcStacks;
  const range = 145 + arcStacks * 25;
  const rangeSq = range * range;
  const arcDamage = baseDamage * (0.28 + 0.1 * arcStacks);

  let jumps = 0;
  for (let i = 0; i < sim.enemies.length && jumps < maxJumps; i++) {
    const e = sim.enemies[i];
    if (e.dead || e.id === sourceEnemyId) continue;
    const dx = e.x - originX;
    const dy = e.y - originY;
    if (dx * dx + dy * dy <= rangeSq) {
      jumps += 1;
      damageEnemy(sim, e, arcDamage, dx, dy, eventsOut, true);
      eventsOut.push({
        type: 'arc_chain',
        x: originX,
        y: originY,
        toX: e.x,
        toY: e.y,
        color: '#33f3c8',
        id: e.id,
      });
    }
  }
}

function triggerHorizonDetonation(sim, x, y, damage, eventsOut) {
  const radius = 142;
  const radiusSq = radius * radius;

  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (e.dead) continue;
    const dx = e.x - x;
    const dy = e.y - y;
    const dSq = dx * dx + dy * dy;
    if (dSq <= radiusSq) {
      const dist = Math.sqrt(dSq) || 1;
      // Pull briefly toward singularity detonation
      e.vx -= (dx / dist) * 140;
      e.vy -= (dy / dist) * 140;
      damageEnemy(sim, e, damage, -dx, -dy, eventsOut, true);
    }
  }

  if (sim.boss && !sim.boss.dead) {
    for (let i = 0; i < sim.boss.pylons.length; i++) {
      const py = sim.boss.pylons[i];
      if (!py.alive || py.dead) continue;
      const dx = py.x - x;
      const dy = py.y - y;
      if (dx * dx + dy * dy <= radiusSq) {
        damageBossPylon(sim, sim.boss, py, damage, eventsOut);
      }
    }
    if (sim.boss && !sim.boss.dead) {
      const bdx = sim.boss.x - x;
      const bdy = sim.boss.y - y;
      if (bdx * bdx + bdy * bdy <= (radius + sim.boss.radius) * (radius + sim.boss.radius)) {
        damageBossCore(sim, sim.boss, damage, eventsOut);
      }
    }
  }

  sim.shakeIntensity = Math.max(sim.shakeIntensity, 6);
  eventsOut.push({
    type: 'horizon_detonate',
    x,
    y,
    color: '#c47dff',
    intensity: 1.5,
  });
}

function triggerBlinkImplosion(sim, x, y, eventsOut) {
  const p = sim.player;
  const clearSq = 128 * 128;
  const blastR = 152;
  const blastSq = blastR * blastR;
  const blastDmg = 42 * getPlayerDamageMultiplier(p);

  for (let i = 0; i < sim.bullets.length; i++) {
    const b = sim.bullets[i];
    if (b.dead || b.owner !== 'enemy') continue;
    const dx = b.x - x;
    const dy = b.y - y;
    if (dx * dx + dy * dy <= clearSq) {
      b.dead = true;
    }
  }

  for (let i = 0; i < sim.enemies.length; i++) {
    const e = sim.enemies[i];
    if (e.dead) continue;
    const dx = e.x - x;
    const dy = e.y - y;
    const dSq = dx * dx + dy * dy;
    if (dSq <= blastSq) {
      const dist = Math.sqrt(dSq) || 1;
      e.vx -= (dx / dist) * 190;
      e.vy -= (dy / dist) * 190;
      damageEnemy(sim, e, blastDmg, -dx, -dy, eventsOut, true);
    }
  }

  if (sim.boss && !sim.boss.dead) {
    const bdx = sim.boss.x - x;
    const bdy = sim.boss.y - y;
    if (bdx * bdx + bdy * bdy <= (blastR + sim.boss.radius) * (blastR + sim.boss.radius)) {
      damageBossCore(sim, sim.boss, blastDmg, eventsOut);
    }
  }

  sim.shakeIntensity = Math.max(sim.shakeIntensity, 7);
  eventsOut.push({
    type: 'blink_implosion',
    x,
    y,
    color: '#78a6ff',
    intensity: 1.5,
  });
}

function triggerGrazingNova(sim, eventsOut) {
  const p = sim.player;
  const novaStacks = getUpgradeStacks(p, 'grazing_nova');
  if (novaStacks <= 0) return;

  const hasSupernova = hasSynergy(p, 'syn_temporal_supernova');
  const novaRadius = 220 + (novaStacks - 1) * 70 + (hasSupernova ? 60 : 0);
  const novaRadiusSq = novaRadius * novaRadius;
  const novaDamage = 35 * novaStacks * (hasSupernova ? 1.45 : 1.0);
  let clearedCount = 0;
  let convertedCount = 0;
  const shardDmg = 22 * getPlayerDamageMultiplier(p);

  // Clear enemy bullets within shockwave radius (or convert to homing shards with Temporal Supernova!)
  const bulletLen = sim.bullets.length;
  for (let i = 0; i < bulletLen; i++) {
    const b = sim.bullets[i];
    if (b.dead || b.owner !== 'enemy') continue;
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    if (dx * dx + dy * dy <= novaRadiusSq) {
      b.dead = true;
      clearedCount++;
      if (hasSupernova && convertedCount < 16) {
        convertedCount++;
        const angle = Math.atan2(dy, dx);
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'player',
            b.x,
            b.y,
            Math.cos(angle) * 560,
            Math.sin(angle) * 560,
            4.5,
            shardDmg,
            '#ff70e2',
            {
              homingShard: true,
              gravityTether: 3,
              gravityMul: 0.25,
              ttlTicks: 110,
            }
          )
        );
      }
    }
  }

  if (hasSupernova) {
    p.chrono = p.chronoMax || CHRONO_MAX;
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
      damageEnemy(sim, e, novaDamage, nx * 200, ny * 200, eventsOut, true);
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

  const bonusScore = Math.round(clearedCount * 15 * getTotalScoreMul(sim));
  sim.score += bonusScore;
  p.novaPulseTicks = 22;
  sim.shakeIntensity = Math.max(sim.shakeIntensity, hasSupernova ? 12 : 9);

  eventsOut.push({
    type: 'player_graze',
    x: p.x,
    y: p.y,
    value: clearedCount,
    color: hasSupernova ? '#ff70e2' : '#ff66d9',
    intensity: hasSupernova ? 2.6 : 2.2,
    id: hasSupernova ? 'syn_temporal_supernova' : 'grazing_nova',
  });
}

function handlePlayerGraze(sim, grazeX, grazeY, eventsOut) {
  const p = sim.player;
  p.grazeCount += 1;
  p.grazeNovaCounter += 1;
  incrementCombo(sim, 1);

  const mutGrazeMul = sim.activeMutator?.grazeMul ?? 1.0;
  const chronoGain = CHRONO_GRAZE_GAIN * getChronoGainMultiplier(p) * mutGrazeMul;
  const chronoCap = p.chronoMax || CHRONO_MAX;
  p.chrono = Math.min(chronoCap, p.chrono + chronoGain);

  const grazeScore = Math.round(25 * getComboMultiplier(p.combo) * getTotalScoreMul(sim) * mutGrazeMul);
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

function applyReactivePurge(sim, baseRadius, eventsOut) {
  const p = sim.player;
  const reactiveStacks = getUpgradeStacks(p, 'reactive_plating');
  const immortal = hasSynergy(p, 'syn_immortal_chassis');
  const clearR = immortal ? 1800 : baseRadius + reactiveStacks * 55;
  const clearSq = clearR * clearR;

  for (let i = 0; i < sim.bullets.length; i++) {
    const b = sim.bullets[i];
    if (b.dead || b.owner !== 'enemy') continue;
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    if (dx * dx + dy * dy <= clearSq) {
      b.dead = true;
    }
  }

  if (reactiveStacks > 0 || immortal) {
    const blastR = immortal ? 260 : 155 + reactiveStacks * 40;
    const blastSq = blastR * blastR;
    const blastDmg = (26 * Math.max(1, reactiveStacks) + (immortal ? 30 : 0)) * getPlayerDamageMultiplier(p);
    for (let i = 0; i < sim.enemies.length; i++) {
      const e = sim.enemies[i];
      if (e.dead) continue;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= blastSq) {
        const dist = Math.sqrt(dSq) || 1;
        e.vx += (dx / dist) * 260;
        e.vy += (dy / dist) * 260;
        damageEnemy(sim, e, blastDmg, dx, dy, eventsOut, true);
      }
    }
  }
}

function damagePlayer(sim, amount, hitX, hitY, eventsOut) {
  const p = sim.player;
  if (p.dead || p.invulnTicks > 0 || sim.status !== 'playing') return;

  // Aegis Shield absorbs full incoming hit without hull loss or combo break!
  if ((p.aegisShield || 0) > 0) {
    p.aegisShield -= 1;
    p.invulnTicks = 44;
    p.hitFlashTicks = 12;
    sim.hitStopTicks = Math.max(sim.hitStopTicks, 4);
    sim.shakeIntensity = Math.max(sim.shakeIntensity, 10);
    applyReactivePurge(sim, 130, eventsOut);
    eventsOut.push({
      type: 'aegis_break',
      x: hitX,
      y: hitY,
      value: p.aegisShield,
      color: '#7cf2ff',
      intensity: 1.5,
    });
    return;
  }

  p.hp = Math.max(0, p.hp - Math.max(1, amount));
  p.combo = 0;
  p.comboTimer = 0;
  sim.combo = 0;
  const reactiveStacks = getUpgradeStacks(p, 'reactive_plating');
  p.invulnTicks = 64 + reactiveStacks * 10;
  p.hitFlashTicks = 18;
  sim.hitStopTicks = Math.max(sim.hitStopTicks, 5);
  sim.shakeIntensity = Math.max(sim.shakeIntensity, 14);

  // Mercy pulse (+ Reactive Plating / Immortal Chassis arena purge)
  applyReactivePurge(sim, 105, eventsOut);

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
      sim.difficultyConfig,
      null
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
      kind: child.kind,
      id: child.id,
    });
  }
}

function damageEnemy(sim, enemy, amount, impactVx, impactVy, eventsOut, isSecondary = false) {
  if (!enemy || enemy.dead) return;
  const eliteMul = enemy.eliteAffix && hasPact(sim.player, 'pact_apex_hunter') ? 1.5 : 1.0;
  const finalAmount = amount * eliteMul;
  enemy.hp -= finalAmount;
  enemy.hitFlashTicks = 5;

  // Void Anchor micro-stagger on direct hits
  const voidAnchorStacks = getUpgradeStacks(sim.player, 'void_anchor');
  if (!isSecondary && voidAnchorStacks > 0) {
    const damp = Math.max(0.55, 1 - 0.12 * voidAnchorStacks);
    enemy.vx *= damp;
    enemy.vy *= damp;
  }

  // Arc Conduit chain lightning on direct hits
  if (!isSecondary) {
    triggerArcConduit(sim, enemy.x, enemy.y, enemy.id, finalAmount, eventsOut);
  }

  if (enemy.hp <= 0) {
    enemy.hp = 0;
    enemy.dead = true;
    sim.kills += 1;
    incrementCombo(sim, 1);

    const scoreAward = Math.round(
      enemy.scoreValue * getComboMultiplier(sim.player.combo) * getTotalScoreMul(sim)
    );
    sim.score += scoreAward;

    const chronoGain = CHRONO_KILL_GAIN * getChronoGainMultiplier(sim.player);
    const chronoCap = sim.player.chronoMax || CHRONO_MAX;
    sim.player.chrono = Math.min(chronoCap, sim.player.chrono + chronoGain);

    // Drop magnetized energy shards
    const baseShards =
      enemy.kind === 'juggernaut' ? 5 : (enemy.kind === 'weaver' || enemy.kind === 'prism' ? 3 : 2);
    const shardCount = baseShards + (enemy.eliteAffix ? 2 : 0);
    const shardValue = (enemy.kind === 'juggernaut' ? 60 : 35) + (enemy.eliteAffix ? 20 : 0);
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

    // VOLATILE Elite Affix bursts a radial bullet ring on death!
    if (enemy.eliteAffix === 'VOLATILE') {
      const burstCount = 8;
      const spd = 205 * getEnemyBulletSpeedMul(sim);
      const baseAngle = enemy.angle || 0;
      for (let k = 0; k < burstCount; k++) {
        const a = baseAngle + (k * TWO_PI) / burstCount;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            enemy.x + Math.cos(a) * 10,
            enemy.y + Math.sin(a) * 10,
            Math.cos(a) * spd,
            Math.sin(a) * spd,
            5,
            1,
            '#ff5522',
            { gravityMul: 0.85, ttlTicks: 240 }
          )
        );
      }
      eventsOut.push({
        type: 'elite_volatile',
        x: enemy.x,
        y: enemy.y,
        color: '#ff5522',
        intensity: 1.4,
        id: enemy.id,
      });
    }

    // Fractal splits into 2 fast sub-prisms on first-generation death
    if (enemy.kind === 'fractal' && enemy.splitGen === 0) {
      spawnFractalSplit(sim, enemy, impactVx, impactVy, eventsOut);
    }

    if (enemy.kind === 'juggernaut' || enemy.eliteAffix) {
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
      color: enemy.affixColor || enemy.color,
      kind: enemy.kind,
      eliteAffix: enemy.eliteAffix,
      intensity: enemy.kind === 'juggernaut' || enemy.eliteAffix ? 1.6 : 1.0,
      id: enemy.id,
    });
  } else {
    eventsOut.push({
      type: 'enemy_hit',
      x: enemy.x,
      y: enemy.y,
      value: finalAmount,
      color: enemy.color,
      id: enemy.id,
    });
  }
}

function isNearAnyWell(sim, x, y, extraMargin = 1.45) {
  for (let w = 0; w < sim.wells.length; w++) {
    const well = sim.wells[w];
    if (well.dead) continue;
    const dx = well.x - x;
    const dy = well.y - y;
    const r = well.radius * extraMargin;
    if (dx * dx + dy * dy <= r * r) {
      return true;
    }
  }
  return false;
}

function firePlayerWeapon(sim, eventsOut) {
  const p = sim.player;
  const forkedStacks = getUpgradeStacks(p, 'forked_plasma');
  const tetherStacks = getUpgradeStacks(p, 'gravity_tether');
  const ricochetStacks = getUpgradeStacks(p, 'ricochet_prism');
  const voidAnchorStacks = getUpgradeStacks(p, 'void_anchor');
  const lanceStacks = getUpgradeStacks(p, 'singularity_lance');
  const temporalEchoStacks = getUpgradeStacks(p, 'temporal_echo');
  const plasmaCapStacks = getUpgradeStacks(p, 'plasma_capacitor');

  const prismSyn = hasSynergy(p, 'syn_prism_annihilator');
  const horizonSyn = hasSynergy(p, 'syn_horizon_cannon');

  const baseInterval = forkedStacks >= 3 ? 5 : (forkedStacks === 2 ? 6 : 7);
  const overdriveRate = sim.overdriveTicks > 0 ? 1.45 : 1.0;
  const fireRateMul = getPlayerFireRateMultiplier(p) * overdriveRate;
  const fireInterval = Math.max(2, Math.round(baseInterval / Math.max(0.5, fireRateMul)));

  let baseDamage = 16 * getPlayerDamageMultiplier(p) * (sim.overdriveTicks > 0 ? 1.2 : 1.0);
  if (voidAnchorStacks > 0 && isNearAnyWell(sim, p.x, p.y, 1.5)) {
    baseDamage *= 1 + 0.14 * voidAnchorStacks;
  }

  const critStats = getPlayerCritStats(p);
  const isCrit = critStats.chance > 0 && sim.prng.next() < critStats.chance;
  if (isCrit) {
    baseDamage *= critStats.multiplier;
  }

  const bulletSpeed = 760 * (1 + 0.08 * plasmaCapStacks);

  let offsets;
  if (forkedStacks <= 0) {
    offsets = [0];
  } else if (forkedStacks === 1) {
    offsets = [0, -0.17, 0.17];
  } else {
    offsets = [0, -0.13, 0.13, -0.26, 0.26];
  }

  const defaultColor = isCrit
    ? '#fff066'
    : (prismSyn ? '#fff066' : (tetherStacks > 0 ? '#7de8ff' : '#3cf2ff'));

  for (let i = 0; i < offsets.length; i++) {
    const a = p.aimAngle + offsets[i];
    const cosA = Math.cos(a);
    const sinA = Math.sin(a);
    const isCenter = i === 0;
    const isPrismBeam = prismSyn && i < 3;
    const dmg = isCenter ? baseDamage : baseDamage * 0.82;
    const pierce = isPrismBeam || (isCenter && lanceStacks >= 2);
    const pierceLeft = !pierce && isCenter && lanceStacks > 0 ? lanceStacks : 0;

    const b = createBullet(
      sim.nextEntityId++,
      'player',
      p.x + cosA * 14,
      p.y + sinA * 14,
      cosA * bulletSpeed,
      sinA * bulletSpeed,
      isCenter && lanceStacks > 0 ? 5.5 : 4.5,
      dmg,
      isCenter && lanceStacks > 0 && !isCrit ? '#ff52b8' : defaultColor,
      {
        bouncesLeft: isPrismBeam ? Math.max(2, ricochetStacks) : ricochetStacks,
        gravityTether: tetherStacks,
        voidAnchor: voidAnchorStacks,
        gravityMul: tetherStacks > 0 ? 0.35 : 0.42,
        pierce,
        prismBeam: isPrismBeam,
        lance: isCenter && lanceStacks > 0,
        crit: isCrit,
        ttlTicks: 115 + ricochetStacks * 35,
      }
    );
    b.pierceLeft = pierceLeft;
    b.lastHitId = -1;
    pushBulletCapped(sim, b);
  }

  // Temporal Echo ghost shot during Chrono-Shift
  if (temporalEchoStacks > 0 && p.chronoActive) {
    p.echoFireCounter = (p.echoFireCounter || 0) + 1;
    const echoDir = p.echoFireCounter % 2 === 0 ? 1 : -1;
    const ea = p.aimAngle + echoDir * 0.065;
    pushBulletCapped(
      sim,
      createBullet(
        sim.nextEntityId++,
        'player',
        p.x + Math.cos(ea) * 14,
        p.y + Math.sin(ea) * 14,
        Math.cos(ea) * (bulletSpeed * 1.08),
        Math.sin(ea) * (bulletSpeed * 1.08),
        4,
        baseDamage * (0.45 + 0.15 * temporalEchoStacks),
        '#78b7ff',
        {
          bouncesLeft: ricochetStacks,
          gravityTether: tetherStacks,
          crit: isCrit,
          ttlTicks: 110,
        }
      )
    );
  }

  // Horizon Cannon Overclock Synergy: periodic micro-singularity bolt!
  if (horizonSyn) {
    p.horizonShotCounter = (p.horizonShotCounter || 0) + 1;
    if (p.horizonShotCounter >= 4) {
      p.horizonShotCounter = 0;
      const cosA = Math.cos(p.aimAngle);
      const sinA = Math.sin(p.aimAngle);
      pushBulletCapped(
        sim,
        createBullet(
          sim.nextEntityId++,
          'player',
          p.x + cosA * 18,
          p.y + sinA * 18,
          cosA * 440,
          sinA * 440,
          10,
          baseDamage * 2.1,
          '#c47dff',
          {
            horizonOrb: true,
            gravityTether: Math.max(2, tetherStacks),
            gravityMul: 0.2,
            crit: isCrit,
            ttlTicks: 95,
          }
        )
      );
    }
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

function updateOverdriveDrones(sim, playerDt, isFiring, eventsOut) {
  const p = sim.player;
  syncPlayerDrones(p);
  if (p.drones.length === 0) return;

  const swarmMatrix = hasSynergy(p, 'syn_swarm_matrix');
  const orbitRadius = swarmMatrix ? 42 : 38;
  const tetherStacks = getUpgradeStacks(p, 'gravity_tether');
  const ricochetStacks = getUpgradeStacks(p, 'ricochet_prism');
  const arcStacks = getUpgradeStacks(p, 'arc_conduit');
  const cadenceDiv = 1 + 0.18 * arcStacks + (swarmMatrix ? 0.25 : 0);
  const dmg = 11 * getPlayerDamageMultiplier(p);

  for (let i = 0; i < p.drones.length; i++) {
    const d = p.drones[i];
    d.angle += (swarmMatrix ? 3.2 : 2.6) * playerDt;
    d.x = p.x + Math.cos(d.angle) * orbitRadius;
    d.y = p.y + Math.sin(d.angle) * orbitRadius;

    if (d.fireCooldown > 0) {
      d.fireCooldown -= 1;
      continue;
    }

    const target = findNearestHostileTarget(sim, d.x, d.y, 540);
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
        swarmMatrix ? '#3effb3' : '#5cff9d',
        {
          bouncesLeft: ricochetStacks,
          gravityTether: tetherStacks,
          ttlTicks: 95 + ricochetStacks * 30,
        }
      )
    );
    const baseCd = isFiring ? 16 : 24;
    d.fireCooldown = Math.max(6, Math.round(baseCd / cadenceDiv));
  }

  // Swarm Matrix Overclock Synergy: periodic chained lightning between drones and nearby hostiles!
  if (swarmMatrix) {
    if (p.arcCooldown > 0) {
      p.arcCooldown -= 1;
    } else {
      p.arcCooldown = 18;
      const arcDmg = 15 * getPlayerDamageMultiplier(p);
      const rangeSq = 215 * 215;
      for (let i = 0; i < p.drones.length; i++) {
        const d = p.drones[i];
        let hitEnemy = null;
        let bestSq = rangeSq;
        for (let k = 0; k < sim.enemies.length; k++) {
          const e = sim.enemies[k];
          if (e.dead) continue;
          const dx = e.x - d.x;
          const dy = e.y - d.y;
          const dSq = dx * dx + dy * dy;
          if (dSq < bestSq) {
            bestSq = dSq;
            hitEnemy = e;
          }
        }
        if (hitEnemy) {
          damageEnemy(sim, hitEnemy, arcDmg, hitEnemy.x - d.x, hitEnemy.y - d.y, eventsOut, true);
          eventsOut.push({
            type: 'arc_chain',
            x: d.x,
            y: d.y,
            toX: hitEnemy.x,
            toY: hitEnemy.y,
            color: '#3effb3',
            id: hitEnemy.id,
          });
        } else if (sim.boss && !sim.boss.dead) {
          const bdx = sim.boss.x - d.x;
          const bdy = sim.boss.y - d.y;
          if (bdx * bdx + bdy * bdy <= rangeSq) {
            damageBossCore(sim, sim.boss, arcDmg, eventsOut);
            eventsOut.push({
              type: 'arc_chain',
              x: d.x,
              y: d.y,
              toX: sim.boss.x,
              toY: sim.boss.y,
              color: '#3effb3',
              id: sim.boss.id,
            });
          }
        }
      }
    }
  }
}

function updateEnemies(sim, effDt, eventsOut) {
  const p = sim.player;
  const speedMul = getEnemyBulletSpeedMul(sim);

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

    // Elite Affix: PHANTOM tangential micro-blink
    if (e.eliteAffix === 'PHANTOM' && e.spawnAnimTicks <= 0) {
      e.affixTimer -= effDt;
      if (e.affixTimer <= 0) {
        e.affixTimer = 3.1;
        const oldX = e.x;
        const oldY = e.y;
        const side = e.strafeDir;
        const step = 115;
        const candX = clamp(e.x + (-dirY * side) * step, e.radius + 24, ARENA_W - e.radius - 24);
        const candY = clamp(e.y + (dirX * side) * step, e.radius + 24, ARENA_H - e.radius - 24);
        const pdx = candX - p.x;
        const pdy = candY - p.y;
        if (pdx * pdx + pdy * pdy >= 115 * 115) {
          e.x = candX;
          e.y = candY;
          eventsOut.push({
            type: 'enemy_blink',
            x: oldX,
            y: oldY,
            toX: e.x,
            toY: e.y,
            color: '#7df9ff',
            id: e.id,
          });
        }
      }
    }

    // Elite Affix: GRAV_BOUND light gravity tether pull on player
    if (e.eliteAffix === 'GRAV_BOUND' && dist < 210 && dist > 30 && p.dashTicks <= 0) {
      const pull = 125 * effDt;
      p.vx -= dirX * pull;
      p.vy -= dirY * pull;
    }

    // Archetype steering
    let desiredVx = 0;
    let desiredVy = 0;
    let wellPull = 0.2;
    let overrideMove = false;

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
    } else if (e.kind === 'lancer') {
      if (e.chargeState === 'telegraph') {
        overrideMove = true;
        e.vx *= 0.84;
        e.vy *= 0.84;
        e.angle = e.chargeAngle;
        e.chargeTicks -= sim.timeScale;
        if (e.chargeTicks <= 0) {
          e.chargeState = 'dash';
          e.chargeTicks = 22;
          const dashSpd = e.speed * 4.35;
          e.vx = e.chargeDirX * dashSpd;
          e.vy = e.chargeDirY * dashSpd;
        }
      } else if (e.chargeState === 'dash') {
        overrideMove = true;
        wellPull = 0.05;
        e.angle = e.chargeAngle;
        e.chargeTicks -= sim.timeScale;
        if (Math.floor(e.chargeTicks) % 8 === 0 && e.chargeTicks > 2) {
          // Drop trailing plasma spark during charge
          pushBulletCapped(
            sim,
            createBullet(
              sim.nextEntityId++,
              'enemy',
              e.x,
              e.y,
              -e.chargeDirX * 85 * speedMul,
              -e.chargeDirY * 85 * speedMul,
              4,
              1,
              '#ff7b39',
              { gravityMul: 0.6, ttlTicks: 150 }
            )
          );
        }
        if (e.chargeTicks <= 0) {
          e.chargeState = 'idle';
          e.specialTimer = e.specialInterval;
        }
      } else {
        const strafeX = -dirY * e.strafeDir;
        const strafeY = dirX * e.strafeDir;
        const radial = dist < 210 ? -0.35 : (dist > 360 ? 0.75 : 0.25);
        desiredVx = (dirX * radial + strafeX * 0.75) * e.speed;
        desiredVy = (dirY * radial + strafeY * 0.75) * e.speed;
        wellPull = 0.18;
      }
    } else if (e.kind === 'prism') {
      const strafeX = -dirY * e.strafeDir;
      const strafeY = dirX * e.strafeDir;
      const radial = dist < 250 ? -0.55 : (dist > 410 ? 0.65 : 0.05);
      desiredVx = (dirX * radial + strafeX * 0.85) * e.speed;
      desiredVy = (dirY * radial + strafeY * 0.85) * e.speed;
      wellPull = 0.15;
    } else if (e.kind === 'leech') {
      const strafeX = -dirY * e.strafeDir;
      const strafeY = dirX * e.strafeDir;
      const radial = dist < 135 ? -0.25 : (dist > 220 ? 0.85 : 0.15);
      desiredVx = (dirX * radial + strafeX * 0.75) * e.speed;
      desiredVy = (dirY * radial + strafeY * 0.75) * e.speed;
      wellPull = 0.2;

      // Leech slowing tether aura chills player inside radius
      const auraR = e.auraRadius || 195;
      if (distSq <= auraR * auraR) {
        p.slowedFactor = Math.min(p.slowedFactor, 0.68);
        if (!p.chronoActive && p.chrono > 0) {
          p.chrono = Math.max(0, p.chrono - 3.2 * effDt);
        }
      }
    }

    if (!overrideMove) {
      const blend = Math.min(1, effDt * 4.5);
      e.vx += (desiredVx - e.vx) * blend;
      e.vy += (desiredVy - e.vy) * blend;
    }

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
      if (e.kind === 'lancer' && e.chargeState === 'dash') {
        e.chargeState = 'idle';
        e.specialTimer = e.specialInterval * 0.85;
      }
    }

    // Archetype attacks
    if (e.spawnAnimTicks > 0) continue;

    const overchargedExtra = e.eliteAffix === 'OVERCHARGED' ? 1 : 0;
    e.fireTimer -= effDt;

    if (e.kind === 'swarm' && e.fireTimer <= 0) {
      e.fireTimer = e.fireInterval;
      if (dist > 110) {
        const spd = 255 * speedMul;
        const shotCount = 1 + overchargedExtra * 2;
        const half = (shotCount - 1) * 0.5;
        for (let s = 0; s < shotCount; s++) {
          const a = e.angle + (s - half) * 0.2;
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
              '#ff4f8b',
              { gravityMul: 0.95 }
            )
          );
        }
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
        const span = 1 + overchargedExtra;
        for (let k = -span; k <= span; k++) {
          const a = e.angle + k * 0.22;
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
      const count = (sim.wave >= 5 ? 16 : 12) + overchargedExtra * 4;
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
    } else if (e.kind === 'lancer') {
      if (e.chargeState === 'idle') {
        e.specialTimer -= effDt;
        if (e.specialTimer <= 0 && dist < 560) {
          e.chargeState = 'telegraph';
          e.chargeTicks = 32;
          e.chargeDirX = dirX;
          e.chargeDirY = dirY;
          e.chargeAngle = e.angle;
          eventsOut.push({
            type: 'enemy_telegraph',
            x: e.x,
            y: e.y,
            value: e.chargeAngle,
            color: '#ff7b39',
            id: e.id,
          });
        } else if (e.fireTimer <= 0) {
          e.fireTimer = e.fireInterval;
          const spd = 275 * speedMul;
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
              '#ff7b39',
              { gravityMul: 0.65 }
            )
          );
        }
      }
    } else if (e.kind === 'prism' && e.fireTimer <= 0) {
      e.fireTimer = e.fireInterval;
      const spd = 215 * speedMul;
      const bolts = 1 + overchargedExtra;
      for (let k = 0; k < bolts; k++) {
        const a = e.angle + (k - (bolts - 1) * 0.5) * 0.25;
        pushBulletCapped(
          sim,
          createBullet(
            sim.nextEntityId++,
            'enemy',
            e.x + Math.cos(a) * (e.radius + 5),
            e.y + Math.sin(a) * (e.radius + 5),
            Math.cos(a) * spd,
            Math.sin(a) * spd,
            6,
            1,
            '#6ef7ff',
            {
              prismSplit: true,
              prismSplitGen: 0,
              prismSplitTicks: 38,
              gravityMul: 0.75,
              ttlTicks: 260,
            }
          )
        );
      }
    } else if (e.kind === 'leech' && e.fireTimer <= 0) {
      e.fireTimer = e.fireInterval;
      const spd = 195 * speedMul;
      const fanCount = 3 + overchargedExtra * 2;
      const half = (fanCount - 1) * 0.5;
      for (let k = 0; k < fanCount; k++) {
        const a = e.angle + (k - half) * 0.26;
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
            '#c652ff',
            { gravityMul: 1.05, ttlTicks: 300 }
          )
        );
      }
    }
  }
}

function spawnSpecificHazard(sim, hazardKind, eventsOut) {
  const p = sim.player;

  if (hazardKind === 'gravity_surge') {
    if (!sim.continuousFlow && sim.wave < 2) return;
    const angle = sim.prng.range(0, TWO_PI);
    const dist = sim.prng.range(185, 310);
    const wx = clamp(p.x + Math.cos(angle) * dist, 150, ARENA_W - 150);
    const wy = clamp(p.y + Math.sin(angle) * dist, 120, ARENA_H - 120);
    const sign = sim.prng.next() < 0.5 ? 1 : -1;
    const well = createGravityWell(sim.nextEntityId++, wx, wy, 920, 170, sign, 300);
    pushWellCapped(sim, well);
    eventsOut.push({
      type: 'well_spawn',
      x: well.x,
      y: well.y,
      value: well.sign,
      color: well.color,
      id: well.id,
    });
    return;
  }

  if (hazardKind === 'pulsar_beam') {
    const cx = clamp(ARENA_W * 0.5 + sim.prng.range(-240, 240), 220, ARENA_W - 220);
    const cy = clamp(ARENA_H * 0.5 + sim.prng.range(-130, 130), 160, ARENA_H - 160);
    const startAng = sim.prng.range(0, TWO_PI);
    const dir = sim.prng.next() < 0.5 ? 1 : -1;
    const hz = createHazard(sim.nextEntityId++, 'pulsar_beam', cx, cy, startAng, 26, 30, 62, 165, {
      angularVel: dir * (0.48 + Math.min(0.35, (sim.loopCount - 1) * 0.12)),
      color: '#a78bfa',
    });
    pushHazardCapped(sim, hz);
    return;
  }

  if (hazardKind === 'shockwave_ring') {
    const cx = clamp(ARENA_W * 0.5 + sim.prng.range(-260, 260), 220, ARENA_W - 220);
    const cy = clamp(ARENA_H * 0.5 + sim.prng.range(-140, 140), 160, ARENA_H - 160);
    const gapAngle = Math.atan2(p.y - cy, p.x - cx) + sim.prng.range(-0.9, 0.9);
    const hz = createHazard(sim.nextEntityId++, 'shockwave_ring', cx, cy, 0, 28, 24, 46, 210, {
      expandSpeed: 195 + Math.min(90, (sim.odysseyLevel || sim.wave) * 7),
      maxRadius: 820,
      ringWidth: 24,
      gapAngle,
      gapArc: Math.max(0.58, 0.86 - (sim.loopCount - 1) * 0.08),
      color: sim.biome?.accent || '#22d3ee',
    });
    pushHazardCapped(sim, hz);
    return;
  }

  if (hazardKind === 'laser_gate') {
    const horizontal = sim.prng.next() < 0.5;
    const x = horizontal ? ARENA_W * 0.5 : clamp(p.x + sim.prng.range(-190, 190), 140, ARENA_W - 140);
    const y = horizontal ? clamp(p.y + sim.prng.range(-150, 150), 110, ARENA_H - 110) : ARENA_H * 0.5;
    const angle = horizontal ? 0 : Math.PI * 0.5;
    const hz = createHazard(sim.nextEntityId++, 'laser_gate', x, y, angle, 0, 28, 54, 76, {
      color: '#2ef2b8',
    });
    pushHazardCapped(sim, hz);
    return;
  }

  if (hazardKind === 'meteor_shower') {
    const count = 2;
    for (let m = 0; m < count; m++) {
      const fromTop = sim.prng.next() < 0.65;
      const sx = fromTop ? sim.prng.range(80, ARENA_W - 80) : (sim.prng.next() < 0.5 ? -20 : ARENA_W + 20);
      const sy = fromTop ? -20 : sim.prng.range(60, ARENA_H * 0.6);
      const tx = sim.prng.range(180, ARENA_W - 180);
      const ty = sim.prng.range(220, ARENA_H - 120);
      const ang = Math.atan2(ty - sy, tx - sx);
      const spd = sim.prng.range(360, 480);
      const hz = createHazard(sim.nextEntityId++, 'meteor', sx, sy, ang, 20, 0, 18, 220, {
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        color: '#ff9d3b',
      });
      pushHazardCapped(sim, hz);
    }
    return;
  }

  let kind = 'solar_flare';
  if (hazardKind === 'solar_flare') {
    kind = 'solar_flare';
  } else if (hazardKind === 'phase_rifts' || hazardKind === 'phase_rift') {
    kind = 'phase_rift';
  } else if (hazardKind === 'temporal_drift') {
    kind = 'temporal_drift';
  } else if (hazardKind === 'binary_collapse') {
    const roll = sim.prng.int(0, 2);
    kind = roll === 0 ? 'solar_flare' : (roll === 1 ? 'phase_rift' : 'temporal_drift');
  }

  if (kind === 'solar_flare') {
    const horizontal = sim.prng.next() < 0.55;
    const x = horizontal ? ARENA_W * 0.5 : clamp(p.x + sim.prng.range(-180, 180), 160, ARENA_W - 160);
    const y = horizontal ? clamp(p.y + sim.prng.range(-140, 140), 120, ARENA_H - 120) : ARENA_H * 0.5;
    const angle = horizontal
      ? sim.prng.range(-0.18, 0.18)
      : Math.PI * 0.5 + sim.prng.range(-0.18, 0.18);
    const hz = createHazard(sim.nextEntityId++, 'solar_flare', x, y, angle, 0, 52, 68, 72);
    pushHazardCapped(sim, hz);
  } else if (kind === 'phase_rift') {
    const a = sim.prng.range(0, TWO_PI);
    const dist = sim.prng.range(180, 320);
    const x = clamp(p.x + Math.cos(a) * dist, 130, ARENA_W - 130);
    const y = clamp(p.y + Math.sin(a) * dist, 110, ARENA_H - 110);
    const hz = createHazard(sim.nextEntityId++, 'phase_rift', x, y, 0, 66, 0, 48, 220);
    pushHazardCapped(sim, hz);
  } else {
    const a = sim.prng.range(0, TWO_PI);
    const dist = sim.prng.range(140, 290);
    const x = clamp(p.x + Math.cos(a) * dist, 150, ARENA_W - 150);
    const y = clamp(p.y + Math.sin(a) * dist, 130, ARENA_H - 130);
    const hz = createHazard(sim.nextEntityId++, 'temporal_drift', x, y, 0, 132, 0, 40, 260);
    pushHazardCapped(sim, hz);
  }
}

function spawnBiomeHazard(sim, eventsOut) {
  const primary = sim.biome?.hazard || 'gravity_surge';
  if (sim.continuousFlow && sim.biome?.secondaryHazard && (sim.biome.dualHazards || sim.odysseyStage >= 2)) {
    const useSecondary = sim.prng.next() < (sim.biome.dualHazards ? 0.48 : 0.34);
    spawnSpecificHazard(sim, useSecondary ? sim.biome.secondaryHazard : primary, eventsOut);
    return;
  }
  spawnSpecificHazard(sim, primary, eventsOut);
}

function updateBiomeHazards(sim, effDt, eventsOut) {
  if (!Array.isArray(sim.hazards)) {
    sim.hazards = [];
  }

  // Spawn periodic biome hazards (wave 2+ in arcade, or immediately in Odyssey!)
  if ((sim.continuousFlow || sim.wave >= 2) && !sim._waveCleared) {
    sim.hazardTimer -= effDt;
    if (sim.hazardTimer <= 0) {
      if (sim.continuousFlow && sim.odysseySpec) {
        sim.hazardTimer = Math.max(2.1, sim.odysseySpec.hazardCadenceSec * (sim.odysseyStage >= 3 ? 0.78 : 1.0));
      } else {
        const loopRed = Math.min(2.2, (sim.loopCount - 1) * 0.6);
        sim.hazardTimer = Math.max(3.0, 6.2 - loopRed);
      }
      spawnBiomeHazard(sim, eventsOut);
    }
  }

  if (sim.hazards.length === 0) return;

  const p = sim.player;
  const grazeRadius = getPlayerGrazeRadius(p);
  const speedMul = getEnemyBulletSpeedMul(sim);

  for (let i = 0; i < sim.hazards.length; i++) {
    const hz = sim.hazards[i];
    if (hz.dead) continue;
    hz.age += sim.timeScale;

    if (hz.state === 'telegraph') {
      hz.telegraphTicks -= sim.timeScale;
      hz.timer = Math.max(0, hz.telegraphTicks);
      if (hz.telegraphTicks <= 0) {
        hz.state = 'active';
        hz.timer = hz.activeTicks;
        hz.maxTimer = hz.maxActiveTicks;
        if (hz.kind === 'solar_flare') {
          sim.shakeIntensity = Math.max(sim.shakeIntensity, 6);
          eventsOut.push({
            type: 'solar_flare',
            x: hz.x,
            y: hz.y,
            value: hz.angle,
            color: hz.color,
            intensity: 1.4,
            id: hz.id,
          });
        } else if (hz.kind === 'phase_rift') {
          // Trigger opening shimmer pulse immediately when rift tears open
          hz.pulseTimer = 54;
        }
      }
      continue;
    }

    // Active hazard tick
    hz.activeTicks -= sim.timeScale;
    hz.timer = Math.max(0, hz.activeTicks);
    if (hz.activeTicks <= 0) {
      hz.dead = true;
      continue;
    }

    if (hz.kind === 'solar_flare' || hz.kind === 'laser_gate' || hz.kind === 'pulsar_beam') {
      if (hz.kind === 'pulsar_beam' && hz.angularVel) {
        hz.angle += hz.angularVel * effDt;
        const halfL = (hz.length || 1600) * 0.5;
        const cosA = Math.cos(hz.angle);
        const sinA = Math.sin(hz.angle);
        hz.x1 = hz.x - cosA * halfL;
        hz.y1 = hz.y - sinA * halfL;
        hz.x2 = hz.x + cosA * halfL;
        hz.y2 = hz.y + sinA * halfL;
      }
      const distSq = pointToSegmentDistSq(p.x, p.y, hz.x1, hz.y1, hz.x2, hz.y2);
      const hitR = PLAYER_RADIUS + hz.width * 0.42;
      const grazeR = grazeRadius + hz.width * 0.46;
      if (distSq <= hitR * hitR) {
        if (p.invulnTicks <= 0) {
          damagePlayer(sim, 1, p.x, p.y, eventsOut);
        } else if (!hz.grazed) {
          hz.grazed = true;
          handlePlayerGraze(sim, p.x, p.y, eventsOut);
        }
      } else if (!hz.grazed && distSq <= grazeR * grazeR) {
        hz.grazed = true;
        handlePlayerGraze(sim, p.x, p.y, eventsOut);
      }
    } else if (hz.kind === 'shockwave_ring') {
      hz.radius += (hz.expandSpeed || 200) * effDt;
      if (hz.radius >= (hz.maxRadius || 820)) {
        hz.dead = true;
        continue;
      }
      const dx = p.x - hz.x;
      const dy = p.y - hz.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const ringBand = (hz.ringWidth || 24) * 0.5;
      const radialDiff = Math.abs(dist - hz.radius);
      // Check whether player angle lies inside the safe harmonic opening gap
      const pAng = Math.atan2(dy, dx);
      let angDiff = Math.abs(pAng - (hz.gapAngle || 0)) % TWO_PI;
      if (angDiff > Math.PI) angDiff = TWO_PI - angDiff;
      const inSafeGap = angDiff <= (hz.gapArc || 0.72) * 0.5;
      if (!inSafeGap) {
        if (radialDiff <= PLAYER_RADIUS + ringBand * 0.72) {
          if (p.invulnTicks <= 0) {
            damagePlayer(sim, 1, p.x, p.y, eventsOut);
          } else if (!hz.grazed) {
            hz.grazed = true;
            handlePlayerGraze(sim, p.x, p.y, eventsOut);
          }
        } else if (!hz.grazed && radialDiff <= grazeRadius + ringBand) {
          hz.grazed = true;
          handlePlayerGraze(sim, p.x, p.y, eventsOut);
        }
      }
    } else if (hz.kind === 'meteor') {
      hz.x += hz.vx * effDt;
      hz.y += hz.vy * effDt;
      if (hz.x < -80 || hz.x > ARENA_W + 80 || hz.y < -80 || hz.y > ARENA_H + 80) {
        hz.dead = true;
        continue;
      }
      // Meteors smash enemies & boss for exhilarating environmental destruction!
      for (let ei = 0; ei < sim.enemies.length; ei++) {
        const e = sim.enemies[ei];
        if (!e || e.dead) continue;
        const edx = e.x - hz.x;
        const edy = e.y - hz.y;
        const hitDist = (e.radius || 16) + hz.radius;
        if (edx * edx + edy * edy <= hitDist * hitDist) {
          damageEnemy(sim, e, 85, hz.vx, hz.vy, eventsOut, true);
        }
      }
      if (sim.boss && !sim.boss.dead) {
        const bdx = sim.boss.x - hz.x;
        const bdy = sim.boss.y - hz.y;
        const bHit = (sim.boss.radius || 44) + hz.radius;
        if (bdx * bdx + bdy * bdy <= bHit * bHit) {
          damageBossCore(sim, sim.boss, 65, eventsOut);
          hz.dead = true;
          continue;
        }
      }
      const pdx = p.x - hz.x;
      const pdy = p.y - hz.y;
      const pDistSq = pdx * pdx + pdy * pdy;
      const pHit = PLAYER_RADIUS + hz.radius * 0.85;
      const pGraze = grazeRadius + hz.radius;
      if (pDistSq <= pHit * pHit) {
        if (p.invulnTicks <= 0) {
          damagePlayer(sim, 1, p.x, p.y, eventsOut);
        } else if (!hz.grazed) {
          hz.grazed = true;
          handlePlayerGraze(sim, p.x, p.y, eventsOut);
        }
      } else if (!hz.grazed && pDistSq <= pGraze * pGraze) {
        hz.grazed = true;
        handlePlayerGraze(sim, p.x, p.y, eventsOut);
      }
    } else if (hz.kind === 'aegis_pod') {
      // Gentle orbital bobbing until collected by the player/AI
      hz.x = clamp(hz.x + Math.cos(hz.age * 0.05) * 18 * FIXED_DT, 90, ARENA_W - 90);
      hz.y = clamp(hz.y + Math.sin(hz.age * 0.07) * 18 * FIXED_DT, 90, ARENA_H - 90);
      const pdx = p.x - hz.x;
      const pdy = p.y - hz.y;
      const pickupR = PLAYER_RADIUS + (hz.radius || 22) + 16;
      if (pdx * pdx + pdy * pdy <= pickupR * pickupR) {
        hz.dead = true;
        p.aegisShield = Math.min(6, (p.aegisShield || 0) + 1);
        if (p.hp < p.maxHp) {
          p.hp = Math.min(p.maxHp, p.hp + 1);
        }
        sim.score += Math.round(1500 * getTotalScoreMul(sim));
        sim.shakeIntensity = Math.max(sim.shakeIntensity, 5);
        eventsOut.push({
          type: 'aegis_collect',
          x: hz.x,
          y: hz.y,
          color: '#34d399',
          intensity: 1.5,
          label: hz.ownerLabel || 'AEGIS DROP',
        });
      }
    } else if (hz.kind === 'phase_rift') {
      hz.pulseTimer += sim.timeScale;
      if (hz.pulseTimer >= 54) {
        hz.pulseTimer -= 54;
        const count = 6;
        const offset = (hz.age * 0.05) % TWO_PI;
        const spd = 195 * speedMul;
        for (let k = 0; k < count; k++) {
          const a = offset + (k * TWO_PI) / count;
          pushBulletCapped(
            sim,
            createBullet(
              sim.nextEntityId++,
              'enemy',
              hz.x + Math.cos(a) * 18,
              hz.y + Math.sin(a) * 18,
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              4.5,
              1,
              '#2ef2b8',
              { gravityMul: 0.75, ttlTicks: 220 }
            )
          );
        }
      }
    } else if (hz.kind === 'temporal_drift') {
      const dx = p.x - hz.x;
      const dy = p.y - hz.y;
      if (dx * dx + dy * dy <= hz.radius * hz.radius) {
        p.slowedFactor = Math.min(p.slowedFactor, 0.72);
      }
    }
  }

  compactInPlace(sim.hazards);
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

function updateLasers(sim, effDt, eventsOut) {
  const p = sim.player;
  const grazeRadius = getPlayerGrazeRadius(p);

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
      if (l.angularVel) {
        l.angle += l.angularVel * effDt;
      }
      if (owner) {
        l.x1 = owner.entity.x;
        l.y1 = owner.entity.y;
      }
      l.x2 = l.x1 + Math.cos(l.angle) * l.length;
      l.y2 = l.y1 + Math.sin(l.angle) * l.length;

      const distSq = pointToSegmentDistSq(p.x, p.y, l.x1, l.y1, l.x2, l.y2);
      const hitR = PLAYER_RADIUS + l.width * 0.45;
      const grazeR = grazeRadius + l.width * 0.5;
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
  const nearWell = isNearAnyWell(sim, b.x, b.y, 1.45);
  const anchorBonus = (b.voidAnchor || 0) * 45;
  const searchR = (nearWell ? 330 : 210) + anchorBonus;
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

function updateBulletsAndPopulateGrid(sim, effDt, eventsOut) {
  const p = sim.player;
  const grid = sim.grid;
  const queryBuf = sim._queryBuf;
  const enemyCount = sim.enemies.length;
  const maxEnemySpeed = 620 * getEnemyBulletSpeedMul(sim);
  const maxEnemySpeedSq = maxEnemySpeed * maxEnemySpeed;
  const maxPlayerSpeed = 1080;
  const maxPlayerSpeedSq = maxPlayerSpeed * maxPlayerSpeed;

  // Check if any temporal_drift or phase_rift hazards are active (fast-path zero cost when absent)
  const driftZones = sim._driftZonesBuf;
  const riftZones = sim._riftZonesBuf;
  driftZones.length = 0;
  riftZones.length = 0;
  if (Array.isArray(sim.hazards)) {
    for (let i = 0; i < sim.hazards.length; i++) {
      const hz = sim.hazards[i];
      if (!hz.dead && hz.state === 'active') {
        if (hz.kind === 'temporal_drift') {
          driftZones.push(hz);
        } else if (hz.kind === 'phase_rift') {
          riftZones.push(hz);
        }
      }
    }
  }
  const hasDrifts = driftZones.length > 0;
  const hasRifts = riftZones.length > 0;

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
    let bDt = isPlayer ? playerBulletDt : effDt;
    const tickStep = isPlayer ? 1 : sim.timeScale;

    b.prevX = b.x;
    b.prevY = b.y;
    if (b.age !== undefined) b.age += tickStep;
    if (b.ttlTicks !== undefined) {
      b.ttlTicks -= tickStep;
      if (b.ttlTicks <= 0) {
        if (isPlayer && b.horizonOrb) {
          triggerHorizonDetonation(sim, b.x, b.y, b.damage * 0.75, eventsOut);
        }
        b.dead = true;
        continue;
      }
    }

    if (b.riftWake) {
      if (b.hitCooldown > 0) b.hitCooldown -= 1;
      grid.insert(enemyCount + j, b.x, b.y, b.radius);
      continue;
    }

    // Enemy Prism-Splitting crystal orb shatters mid-flight into a 3-way angular prism fan!
    if (!isPlayer && b.prismSplit && b.prismSplitGen === 0) {
      b.prismSplitTicks -= tickStep;
      if (b.prismSplitTicks <= 0) {
        b.dead = true;
        const baseAngle = Math.atan2(b.vy, b.vx);
        const spd = Math.sqrt(b.vx * b.vx + b.vy * b.vy) * 1.12;
        for (let s = -1; s <= 1; s++) {
          const a = baseAngle + s * 0.42;
          pushBulletCapped(
            sim,
            createBullet(
              sim.nextEntityId++,
              'enemy',
              b.x,
              b.y,
              Math.cos(a) * spd,
              Math.sin(a) * spd,
              4.5,
              1,
              '#9ef7ff',
              { prismSplit: false, prismSplitGen: 1, gravityMul: 0.75, ttlTicks: 220 }
            )
          );
        }
        continue;
      }
    }

    // Horizon Cannon micro-singularity pulls nearby enemies in flight
    if (isPlayer && b.horizonOrb) {
      grid.query(b.x, b.y, 155, queryBuf);
      for (let q = 0; q < queryBuf.length; q++) {
        const eid = queryBuf[q];
        if (eid >= enemyCount) continue;
        const e = sim.enemies[eid];
        if (!e || e.dead) continue;
        const dx = b.x - e.x;
        const dy = b.y - e.y;
        const dSq = dx * dx + dy * dy;
        if (dSq > 16 && dSq < 155 * 155) {
          const inv = 1 / Math.sqrt(dSq);
          e.vx += dx * inv * 320 * bDt;
          e.vy += dy * inv * 320 * bDt;
        }
      }
    }

    if (b.gravityAffected !== false && sim.wells.length > 0) {
      applyGravityWells(b, sim.wells, bDt, b.gravityMul !== undefined ? b.gravityMul : 1.0);
    }

    if (isPlayer && b.gravityTether > 0) {
      applyGravityTetherHoming(sim, b, bDt, enemyCount, queryBuf);
    }

    // Temporal Drift frost bubbles chill enemy projectiles inside
    if (!isPlayer && hasDrifts) {
      for (let d = 0; d < driftZones.length; d++) {
        const hz = driftZones[d];
        const dx = b.x - hz.x;
        const dy = b.y - hz.y;
        if (dx * dx + dy * dy <= hz.radius * hz.radius) {
          bDt *= 0.74;
          break;
        }
      }
    }

    // Phase Rift tears warp/teleport passing projectiles forward once
    if (hasRifts && !b.phaseWarped && b.age > 6) {
      for (let rIdx = 0; rIdx < riftZones.length; rIdx++) {
        const hz = riftZones[rIdx];
        const dx = b.x - hz.x;
        const dy = b.y - hz.y;
        const r = hz.radius * 0.75;
        if (dx * dx + dy * dy <= r * r) {
          const spd = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
          if (spd > 1) {
            b.phaseWarped = true;
            b.x += (b.vx / spd) * 58;
            b.y += (b.vy / spd) * 58;
            b.vx *= 1.12;
            b.vy *= 1.12;
          }
          break;
        }
      }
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
        b.lastHitId = -1;

        // Prism Annihilator Synergy: wall ricochets refract into twin angled shards!
        if (isPlayer && b.prismBeam && b.prismSplitGen < 1) {
          const baseA = Math.atan2(b.vy, b.vx);
          const spd = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
          for (let s = -1; s <= 1; s += 2) {
            const sa = baseA + s * 0.28;
            pushBulletCapped(
              sim,
              createBullet(
                sim.nextEntityId++,
                'player',
                b.x,
                b.y,
                Math.cos(sa) * spd,
                Math.sin(sa) * spd,
                3.8,
                b.damage * 0.65,
                '#fff066',
                {
                  pierce: false,
                  bouncesLeft: 0,
                  prismBeam: false,
                  prismSplitGen: 1,
                  gravityTether: b.gravityTether,
                  ttlTicks: 85,
                }
              )
            );
          }
        }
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
  const grazeRadius = getPlayerGrazeRadius(p);

  // 1. Player projectiles vs enemies, boss pylons & boss core
  for (let j = 0; j < bulletCount; j++) {
    const b = sim.bullets[j];
    if (b.dead || b.owner !== 'player') continue;

    const isWake = Boolean(b.riftWake);
    if (isWake && b.hitCooldown > 0) continue;

    let wakeHitAny = false;
    const bRadius = b.radius || 4;
    grid.query(b.x, b.y, bRadius + 34, queryBuf);

    for (let k = 0; k < queryBuf.length; k++) {
      const id = queryBuf[k];
      if (id >= enemyCount) continue;
      const e = sim.enemies[id];
      if (!e || e.dead) continue;
      if (b.lastHitId === e.id && !isWake) continue;
      if (circleIntersects(b.x, b.y, bRadius, e.x, e.y, e.radius)) {
        damageEnemy(sim, e, b.damage, b.vx, b.vy, eventsOut, isWake);
        if (b.crit) {
          p.critHits = (p.critHits || 0) + 1;
          eventsOut.push({ type: 'crit_hit', x: e.x, y: e.y, value: b.damage, color: '#fff066' });
        }
        if (b.horizonOrb) {
          triggerHorizonDetonation(sim, b.x, b.y, b.damage * 0.7, eventsOut);
          b.dead = true;
          break;
        }
        wakeHitAny = true;
        if (!b.pierce) {
          if (b.pierceLeft > 0) {
            b.pierceLeft -= 1;
            b.lastHitId = e.id;
          } else {
            b.dead = true;
            break;
          }
        }
      }
    }

    if (!b.dead && sim.boss && !sim.boss.dead) {
      // Check orbital pylons first so shields intercept outer trajectories
      for (let m = 0; m < sim.boss.pylons.length; m++) {
        const py = sim.boss.pylons[m];
        if (!py.alive || py.dead) continue;
        if (b.lastHitId === py.id && !isWake) continue;
        if (circleIntersects(b.x, b.y, bRadius, py.x, py.y, py.radius)) {
          damageBossPylon(sim, sim.boss, py, b.damage, eventsOut);
          if (b.crit) {
            p.critHits = (p.critHits || 0) + 1;
            eventsOut.push({ type: 'crit_hit', x: py.x, y: py.y, value: b.damage, color: '#fff066' });
          }
          if (b.horizonOrb) {
            triggerHorizonDetonation(sim, b.x, b.y, b.damage * 0.7, eventsOut);
            b.dead = true;
            break;
          }
          wakeHitAny = true;
          if (!b.pierce) {
            if (b.pierceLeft > 0) {
              b.pierceLeft -= 1;
              b.lastHitId = py.id;
            } else {
              b.dead = true;
              break;
            }
          }
        }
      }
      if (!b.dead && sim.boss && !sim.boss.dead && b.lastHitId !== sim.boss.id) {
        if (circleIntersects(b.x, b.y, bRadius, sim.boss.x, sim.boss.y, sim.boss.radius)) {
          damageBossCore(sim, sim.boss, b.damage, eventsOut);
          if (b.crit) {
            p.critHits = (p.critHits || 0) + 1;
            eventsOut.push({
              type: 'crit_hit',
              x: sim.boss ? sim.boss.x : b.x,
              y: sim.boss ? sim.boss.y : b.y,
              value: b.damage,
              color: '#fff066',
            });
          }
          if (b.horizonOrb) {
            triggerHorizonDetonation(sim, b.x, b.y, b.damage * 0.7, eventsOut);
            b.dead = true;
          } else {
            wakeHitAny = true;
            if (!b.pierce) {
              b.dead = true;
            } else if (sim.boss) {
              b.lastHitId = sim.boss.id;
            }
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

  grid.query(p.x, p.y, grazeRadius + 36, queryBuf);
  for (let k = 0; k < queryBuf.length; k++) {
    const id = queryBuf[k];
    if (id < enemyCount) {
      const e = sim.enemies[id];
      if (!e || e.dead) continue;
      if (circleIntersects(p.x, p.y, PLAYER_RADIUS, e.x, e.y, e.radius)) {
        damagePlayer(sim, 1, e.x, e.y, eventsOut);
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
      } else if (!b.grazed && circleIntersects(p.x, p.y, grazeRadius, b.x, b.y, bRadius)) {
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
  const magnetMul = getPlayerShardMagnetMultiplier(p);
  const magnetRadius = p.chronoActive || sim._waveCleared ? 1600 : 210 * magnetMul;
  const magnetSq = magnetRadius * magnetRadius;
  const pickupR = PLAYER_RADIUS + 14;
  const pickupSq = pickupR * pickupR;
  const chronoGainMul = getChronoGainMultiplier(p);
  const chronoCap = p.chronoMax || CHRONO_MAX;
  const shardAscBonus = 1 + 0.15 * getAscensionStacks(p, 'asc_singularity_score');
  const scoreMul = getTotalScoreMul(sim) * shardAscBonus;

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
      const award = Math.round(s.value * getComboMultiplier(p.combo) * scoreMul);
      sim.score += award;
      p.chrono = Math.min(chronoCap, p.chrono + 1.5 * chronoGainMul);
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
      const pullSpeed = 540 + (sim._waveCleared ? 240 : 0) + (magnetMul - 1) * 90;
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

function openUpgradeDraft(sim, eventsOut) {
  const p = sim.player;
  p.chronoActive = false;
  sim.timeScale = 1.0;
  sim.pendingUpgrades = rollUpgradeChoices(sim.prng, p.upgrades, 3, buildRollOptions(sim));
  sim.status = 'upgrade_draft';
  eventsOut.push({
    type: 'upgrade_offer',
    x: p.x,
    y: p.y,
    value: sim.wave,
  });
}

export function createSimulation({
  seed = 1337,
  difficulty = 'standard',
  mode = 'arcade',
  continuousFlow = false,
} = {}) {
  const normalizedSeed = (seed === undefined || seed === null ? 1337 : seed) >>> 0;
  const diffKey = DIFFICULTIES[difficulty] ? difficulty : 'standard';
  const difficultyConfig = DIFFICULTIES[diffKey];
  const player = createPlayer(difficultyConfig);
  const resolvedMode = mode || 'arcade';
  const isContinuous = Boolean(continuousFlow || resolvedMode === 'odyssey');

  const sim = {
    seed: normalizedSeed,
    difficulty: diffKey,
    difficultyConfig,
    mode: resolvedMode,
    continuousFlow: isContinuous,
    odysseyLevel: isContinuous ? 1 : 0,
    odysseyStage: isContinuous ? 1 : 0,
    odysseySpec: isContinuous ? getOdysseyLevelSpec(1) : null,
    warpTicks: 0,
    liveDraft: null,
    overdriveTicks: 0,
    forcedChronoTicks: 0,
    viewerCallouts: [],
    eventCooldowns: {},
    tick: 0,
    simTime: 0,
    timeScale: 1.0,
    status: 'playing',
    prng: createPRNG(normalizedSeed),
    grid: new SpatialHashGrid(SPATIAL_CELL_SIZE),
    player,
    enemies: [],
    bullets: [],
    wells: [],
    shards: [],
    lasers: [],
    hazards: [],
    boss: null,
    biome: null,
    biomeIndex: 0,
    loopCount: 1,
    sectorInBiome: 1,
    activeMutator: null,
    hazardTimer: 5.5,
    wave: 0,
    waveTitle: '',
    wavePendingSpawns: [],
    waveClearDelay: 0,
    kills: 0,
    score: 0,
    combo: 0,
    rerolls: player.rerolls,
    banishes: player.banishes,
    activeSynergies: player.synergies,
    activePacts: player.pacts,
    ascensionLevel: 0,
    pendingUpgrades: [],
    pendingAnomaly: null,
    seenAnomalyIds: [],
    resolvedAnomalies: [],
    upgradeHistory: [],
    draftHistory: [],
    lastTransmission: null,
    unlockedLoreIds: [],
    nextEntityId: 1,
    stateHash: '00000000',
    hitStopTicks: 0,
    shakeIntensity: 0,
    maxBullets: MAX_BULLETS,
    _nextWaveEliteBonus: 0,
    _waveCleared: false,
    _wave1Announced: false,
    _queryBuf: [],
    _driftZonesBuf: [],
    _riftZonesBuf: [],
  };

  // Spawn initial wave or Odyssey Level 1 Stage 1 immediately so frame 0 renders live!
  const initEvents = [];
  if (isContinuous) {
    spawnOdysseyStage(sim, 1, 1, initEvents);
  } else {
    spawnWaveEntities(sim, 1, initEvents);
  }
  syncSimMeta(sim);
  sim.stateHash = computeStateHash(sim);
  return sim;
}

export function stepSimulation(sim, input, eventsOut = []) {
  if (!sim || sim.status !== 'playing') {
    return eventsOut;
  }

  const eventsStartIdx = eventsOut.length;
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
      biomeId: sim.biome?.id,
      loopCount: sim.loopCount,
    });
  }

  const p = sim.player;
  const { buttons, aimByte, aimAngle } = quantizeInput(input, p.aimByte);
  p.aimByte = aimByte;
  p.aimAngle = aimAngle;

  // Tick down active non-blocking transmission banner & Odyssey continuous timers
  if (sim.lastTransmission && sim.lastTransmission.ttlTicks > 0) {
    sim.lastTransmission.ttlTicks -= 1;
  }
  if (sim.warpTicks > 0) sim.warpTicks -= 1;
  if (sim.overdriveTicks > 0) sim.overdriveTicks -= 1;
  if (sim.forcedChronoTicks > 0) sim.forcedChronoTicks -= 1;
  if (sim.eventCooldowns) {
    for (const k in sim.eventCooldowns) {
      if (sim.eventCooldowns[k] > 0) sim.eventCooldowns[k] -= 1;
    }
  }
  if (Array.isArray(sim.viewerCallouts) && sim.viewerCallouts.length > 0) {
    let wIdx = 0;
    for (let i = 0; i < sim.viewerCallouts.length; i++) {
      const vc = sim.viewerCallouts[i];
      vc.ttlTicks -= 1;
      if (vc.ttlTicks > 0) {
        sim.viewerCallouts[wIdx++] = vc;
      }
    }
    sim.viewerCallouts.length = wIdx;
  }
  if (sim.liveDraft && sim.liveDraft.ticksLeft > 0) {
    sim.liveDraft.ticksLeft -= 1;
  }

  const isHitStopped = sim.hitStopTicks > 0;
  if (isHitStopped) {
    sim.hitStopTicks -= 1;
  }

  sim.shakeIntensity = sim.shakeIntensity > 0.15 ? sim.shakeIntensity * 0.86 : 0;

  // 1. Chrono-Shift time dilation (also supports non-draining viewer !chrono burst)
  const chronoHeld = (buttons & INPUT_BITS.CHRONO) !== 0;
  const wasChrono = p.chronoActive;
  if (sim.forcedChronoTicks > 0) {
    p.chronoActive = true;
  } else if (chronoHeld) {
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

  sim.timeScale = p.chronoActive ? getPlayerChronoTimeScale(p) : 1.0;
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

  const blinkSyn = hasSynergy(p, 'syn_blink_singularity');
  const shroudStacks = getUpgradeStacks(p, 'aegis_shroud');
  const kineticStacks = getUpgradeStacks(p, 'kinetic_thruster');
  const dashPressed = (buttons & INPUT_BITS.DASH) !== 0;

  if (dashPressed && p.dashCooldown <= 0 && p.dashTicks <= 0) {
    p.dashDirX = moveNorm.len > 0 ? moveNorm.x : Math.cos(aimAngle);
    p.dashDirY = moveNorm.len > 0 ? moveNorm.y : Math.sin(aimAngle);
    p.dashTicks = DASH_DURATION_TICKS;
    p.dashCooldown = getDashCooldownTicks(p);
    p.invulnTicks = Math.max(p.invulnTicks, DASH_IFRAMES_TICKS + shroudStacks * 10);
    eventsOut.push({
      type: 'player_dash',
      x: p.x,
      y: p.y,
      value: aimAngle,
      intensity: 1.0,
    });
    if (blinkSyn) {
      triggerBlinkImplosion(sim, p.x, p.y, eventsOut);
    }
  }

  const phaseCapStacks = getUpgradeStacks(p, 'phase_capacitor');
  const speedMul = getPlayerSpeedMultiplier(p) * (p.slowedFactor || 1.0);
  if (p.dashTicks > 0) {
    const dashSpd = DASH_SPEED * (1 + 0.06 * kineticStacks + (blinkSyn ? 0.14 : 0));
    p.vx = p.dashDirX * dashSpd;
    p.vy = p.dashDirY * dashSpd;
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

    // Blink Singularity arrival implosion
    if (p.dashTicks === 0 && blinkSyn) {
      const clampedArrival = clampArena(p.x, p.y, PLAYER_RADIUS);
      triggerBlinkImplosion(sim, clampedArrival.x, clampedArrival.y, eventsOut);
    }
  } else {
    const moveSpeed = PLAYER_SPEED * speedMul;
    const targetVx = moveNorm.x * moveSpeed;
    const targetVy = moveNorm.y * moveSpeed;
    p.vx += (targetVx - p.vx) * 0.42;
    p.vy += (targetVy - p.vy) * 0.42;

    if (sim.wells.length > 0) {
      const voidAnchorStacks = getUpgradeStacks(p, 'void_anchor');
      const wellStrength = 0.28 * Math.max(0.1, 1 - 0.35 * voidAnchorStacks);
      applyGravityWells(p, sim.wells, playerDt, wellStrength);
    }

    const maxPlayerVel = PLAYER_SPEED * Math.max(1.0, getPlayerSpeedMultiplier(p)) * 1.65;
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

  // Reset per-tick slow factor before enemies/hazards evaluate slow fields for next tick
  p.slowedFactor = 1.0;

  // 4. Player Weapons & Overdrive Drones
  const isFiring = (buttons & INPUT_BITS.FIRE) !== 0;
  if (isFiring && p.fireCooldown <= 0) {
    firePlayerWeapon(sim, eventsOut);
  }
  updateOverdriveDrones(sim, playerDt, isFiring, eventsOut);

  // 5. Pending Wave Reinforcements
  if (sim.wavePendingSpawns.length > 0) {
    let write = 0;
    for (let i = 0; i < sim.wavePendingSpawns.length; i++) {
      const entry = sim.wavePendingSpawns[i];
      if (entry.spawnAtTick <= sim.tick) {
        spawnEnemyAtSafeEdge(sim, entry.kind, sim.wave, eventsOut, entry.eliteAffix || null);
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

  // 7. Enemies, Boss, Biome Hazards & Lasers
  updateEnemies(sim, effDt, eventsOut);
  if (sim.boss && !sim.boss.dead) {
    updateBoss(sim, sim.boss, effDt, eventsOut);
  }
  updateBiomeHazards(sim, effDt, eventsOut);
  updateLasers(sim, effDt, eventsOut);

  // 8. Bullets + SpatialHashGrid Population + Collisions
  const enemyCount = updateBulletsAndPopulateGrid(sim, effDt, eventsOut);
  resolveCollisions(sim, enemyCount, eventsOut);

  // 9. Energy Shards
  if (sim.status === 'playing') {
    updateShards(sim, eventsOut);
  }

  // 10. Compact dead entities cleanly in-place
  compactInPlace(sim.enemies);
  compactInPlace(sim.bullets);

  // 11. Wave Clear -> Anomaly Event (waves 2, 5, 8, 11, 14...) OR Tactical Upgrade Draft
  if (sim.status === 'playing') {
    const sectorEmpty =
      sim.enemies.length === 0 &&
      sim.wavePendingSpawns.length === 0 &&
      (!sim.boss || sim.boss.dead);

    if (sectorEmpty) {
      if (!sim._waveCleared) {
        sim._waveCleared = true;
        sim.waveClearDelay = 30;
        const clearBonus = Math.round(300 * sim.wave * getTotalScoreMul(sim));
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
        if (sim.continuousFlow) {
          // ZERO-PAUSE ODYSSEY FLOW: seamlessly advance stage/level & open non-blocking live relic dock!
          const curLvl = Math.max(1, sim.odysseyLevel || 1);
          const curStg = Math.max(1, sim.odysseyStage || 1);
          const nextStg = curStg >= ODYSSEY_STAGES_PER_LEVEL ? 1 : curStg + 1;
          const nextLvl = curStg >= ODYSSEY_STAGES_PER_LEVEL ? curLvl + 1 : curLvl;

          // Offer a non-blocking floating 3-Relic live evolution on Stage 3 & every new Level!
          if (!sim.liveDraft && (nextStg === 1 || nextStg === 3)) {
            const choices = rollUpgradeChoices(sim.prng, p.upgrades, 3, buildRollOptions(sim));
            if (choices.length > 0) {
              sim.liveDraft = {
                choices,
                ticksLeft: 540, // 9 seconds live mid-flight window
                maxTicks: 540,
                level: nextLvl,
                stage: nextStg,
              };
              eventsOut.push({
                type: 'live_relic_offer',
                x: p.x,
                y: p.y,
                value: nextLvl,
              });
            }
          }
          spawnOdysseyStage(sim, nextLvl, nextStg, eventsOut);
        } else if (sim.mode !== 'legacy' && sim.wave % 3 === 2) {
          p.chronoActive = false;
          sim.timeScale = 1.0;
          const anomaly = rollAnomalyEvent(sim.prng, sim.wave, sim.seenAnomalyIds);
          sim.pendingAnomaly = anomaly;
          sim.status = 'anomaly_event';
          eventsOut.push({
            type: 'anomaly_offer',
            x: p.x,
            y: p.y,
            value: sim.wave,
            id: anomaly.id,
            title: anomaly.title,
          });
        } else {
          openUpgradeDraft(sim, eventsOut);
        }
      }
    }
  }

  processNarrativeEvents(sim, eventsOut, eventsStartIdx);
  syncSimMeta(sim);
  sim.stateHash = computeStateHash(sim);
  return eventsOut;
}

export function rerollUpgradeDraft(sim, eventsOut = []) {
  if (!sim || sim.status !== 'upgrade_draft') return false;
  const p = sim.player;
  if (!p || (p.rerolls || 0) <= 0) return false;

  p.rerolls -= 1;
  const prevIds = Array.isArray(sim.pendingUpgrades)
    ? sim.pendingUpgrades.map((u) => u.id)
    : [];

  sim.pendingUpgrades = rollUpgradeChoices(
    sim.prng,
    p.upgrades,
    3,
    buildRollOptions(sim, { excludeIds: prevIds })
  );

  sim.draftHistory.push({
    tick: sim.tick,
    kind: DRAFT_ACTION_KINDS.REROLL,
    index: 0,
  });

  eventsOut.push({
    type: 'upgrade_reroll',
    x: p.x,
    y: p.y,
    value: p.rerolls,
  });

  syncSimMeta(sim);
  sim.stateHash = computeStateHash(sim);
  return true;
}

export function banishUpgradeChoice(sim, choiceIndex, eventsOut = []) {
  if (!sim || sim.status !== 'upgrade_draft') return false;
  const p = sim.player;
  if (!p || (p.banishes || 0) <= 0) return false;
  if (!Number.isInteger(choiceIndex)) return false;
  if (!Array.isArray(sim.pendingUpgrades) || choiceIndex < 0 || choiceIndex >= sim.pendingUpgrades.length) {
    return false;
  }

  const target = sim.pendingUpgrades[choiceIndex];
  if (!target || target.tier === 3 || target.isInfinite || target.maxStacks === Infinity) {
    return false;
  }

  p.banishes -= 1;
  if (!Array.isArray(p.banishedIds)) {
    p.banishedIds = [];
  }
  if (!p.banishedIds.includes(target.id)) {
    p.banishedIds.push(target.id);
  }

  // Replace ONLY the banished slot deterministically while keeping remaining cards intact
  const otherIds = [];
  for (let i = 0; i < sim.pendingUpgrades.length; i++) {
    if (i !== choiceIndex && sim.pendingUpgrades[i]) {
      otherIds.push(sim.pendingUpgrades[i].id);
    }
  }

  const replacement = rollUpgradeChoices(
    sim.prng,
    p.upgrades,
    1,
    buildRollOptions(sim, {
      omitIds: otherIds,
      excludeIds: [target.id],
    })
  );

  if (replacement.length > 0) {
    sim.pendingUpgrades[choiceIndex] = replacement[0];
  }

  sim.draftHistory.push({
    tick: sim.tick,
    kind: DRAFT_ACTION_KINDS.BANISH,
    index: choiceIndex,
    id: target.id,
  });

  eventsOut.push({
    type: 'upgrade_banish',
    x: p.x,
    y: p.y,
    value: choiceIndex,
    id: target.id,
    color: target.accent,
  });

  syncSimMeta(sim);
  sim.stateHash = computeStateHash(sim);
  return true;
}

export function chooseAnomaly(sim, choiceIndex, eventsOut = []) {
  if (!sim || sim.status !== 'anomaly_event') return false;
  const anomaly = sim.pendingAnomaly;
  if (!anomaly || !Array.isArray(anomaly.choices)) return false;
  if (!Number.isInteger(choiceIndex)) return false;
  if (choiceIndex < 0 || choiceIndex >= anomaly.choices.length) return false;

  const choice = anomaly.choices[choiceIndex];
  if (!choice) return false;

  const eventsStartIdx = eventsOut.length;

  if (typeof choice.apply === 'function') {
    choice.apply(sim, eventsOut);
  }

  if (!Array.isArray(sim.seenAnomalyIds)) sim.seenAnomalyIds = [];
  if (!sim.seenAnomalyIds.includes(anomaly.id)) {
    sim.seenAnomalyIds.push(anomaly.id);
  }
  if (!Array.isArray(sim.resolvedAnomalies)) sim.resolvedAnomalies = [];
  sim.resolvedAnomalies.push({
    tick: sim.tick,
    wave: sim.wave,
    id: anomaly.id,
    choiceId: choice.id,
    index: choiceIndex,
  });

  sim.draftHistory.push({
    tick: sim.tick,
    kind: DRAFT_ACTION_KINDS.ANOMALY,
    index: choiceIndex,
    id: anomaly.id,
    choiceId: choice.id,
  });

  sim.pendingAnomaly = null;

  eventsOut.push({
    type: 'anomaly_resolve',
    x: sim.player.x,
    y: sim.player.y,
    value: choiceIndex,
    id: anomaly.id,
    choiceId: choice.id,
    label: choice.label,
  });

  // Proceed cleanly to Tactical Upgrade Draft so the player still drafts an upgrade!
  openUpgradeDraft(sim, eventsOut);

  processNarrativeEvents(sim, eventsOut, eventsStartIdx);
  syncSimMeta(sim);
  sim.stateHash = computeStateHash(sim);
  return true;
}

export function chooseUpgrade(sim, choiceIndex, eventsOut = []) {
  if (!sim || sim.status !== 'upgrade_draft') return false;
  if (!Number.isInteger(choiceIndex)) return false;
  if (choiceIndex < 0 || choiceIndex >= sim.pendingUpgrades.length) return false;

  const chosen = sim.pendingUpgrades[choiceIndex];
  if (!chosen) return false;

  const eventsStartIdx = eventsOut.length;
  applyUpgrade(sim.player, chosen.id);

  sim.upgradeHistory.push({
    tick: sim.tick,
    index: choiceIndex,
    id: chosen.id,
  });
  sim.draftHistory.push({
    tick: sim.tick,
    kind: DRAFT_ACTION_KINDS.PICK,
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
    tier: chosen.tier || 1,
    color: chosen.accent,
  });

  if (chosen.tier === 2 || (typeof chosen.id === 'string' && chosen.id.startsWith('syn_'))) {
    eventsOut.push({
      type: 'synergy_unlock',
      x: sim.player.x,
      y: sim.player.y,
      id: chosen.id,
      name: chosen.name,
      color: chosen.accent,
      intensity: 2.0,
    });
  }

  spawnWaveEntities(sim, sim.wave + 1, eventsOut);
  processNarrativeEvents(sim, eventsOut, eventsStartIdx);
  syncSimMeta(sim);
  sim.stateHash = computeStateHash(sim);
  return true;
}

/**
 * Resolves the active non-blocking live Relic Draft mid-flight (ZERO gameplay interruption!).
 */
export function resolveLiveDraft(sim, choiceIndex, eventsOut = []) {
  if (!sim || !sim.liveDraft || !Array.isArray(sim.liveDraft.choices)) return false;
  const idx = Math.max(0, Math.min(sim.liveDraft.choices.length - 1, choiceIndex | 0));
  const chosen = sim.liveDraft.choices[idx];
  if (!chosen) return false;

  applyUpgrade(sim.player, chosen.id);
  sim.upgradeHistory.push({ tick: sim.tick, index: idx, id: chosen.id });
  sim.liveDraft = null;
  sim.shakeIntensity = Math.max(sim.shakeIntensity, 4);

  eventsOut.push({
    type: 'upgrade_pick',
    x: sim.player.x,
    y: sim.player.y,
    value: idx,
    id: chosen.id,
    name: chosen.name,
    tier: chosen.tier || 1,
    color: chosen.accent || '#38f9ff',
  });

  if (chosen.tier === 2 || (typeof chosen.id === 'string' && chosen.id.startsWith('syn_'))) {
    eventsOut.push({
      type: 'synergy_unlock',
      x: sim.player.x,
      y: sim.player.y,
      id: chosen.id,
      name: chosen.name,
      color: chosen.accent || '#ffd166',
      intensity: 2.0,
    });
  }

  syncSimMeta(sim);
  return true;
}

/**
 * Rerolls the active non-blocking live Relic Draft mid-flight without pausing.
 */
export function rerollLiveDraft(sim, eventsOut = []) {
  if (!sim || !sim.liveDraft || !sim.player) return false;
  if ((sim.player.rerolls || 0) <= 0) return false;
  sim.player.rerolls -= 1;
  const prevIds = sim.liveDraft.choices.map((u) => u.id);
  sim.liveDraft.choices = rollUpgradeChoices(
    sim.prng,
    sim.player.upgrades,
    3,
    buildRollOptions(sim, { excludeIds: prevIds })
  );
  sim.liveDraft.ticksLeft = Math.max(sim.liveDraft.ticksLeft, 360);
  eventsOut.push({
    type: 'upgrade_reroll',
    x: sim.player.x,
    y: sim.player.y,
    value: sim.player.rerolls,
  });
  syncSimMeta(sim);
  return true;
}

/**
 * Triggers a real-time non-interruptive viewer world event directly inside the active battlefield!
 * Supported eventIds: overdrive | emp | chrono | meteor | surge | aegis
 */
export function triggerViewerWorldEvent(sim, eventId, viewerName = 'VIEWER', eventsOut = []) {
  if (!sim || sim.status !== 'playing' || !sim.player || sim.player.dead) {
    return { ok: false, reason: 'not_playing' };
  }
  const key = String(eventId || '').toLowerCase();
  const def = CHAT_WORLD_EVENTS[key];
  if (!def) return { ok: false, reason: 'unknown_event' };

  if (!sim.eventCooldowns) sim.eventCooldowns = {};
  const cdLeft = sim.eventCooldowns[key] || 0;
  if (cdLeft > 0) {
    return { ok: false, reason: 'cooldown', cooldownSec: Math.ceil(cdLeft / 60) };
  }

  sim.eventCooldowns[key] = Math.round(def.cooldownSec * 60);
  const p = sim.player;
  const cleanUser = String(viewerName || 'VIEWER').slice(0, 22);

  if (!Array.isArray(sim.viewerCallouts)) sim.viewerCallouts = [];
  sim.viewerCallouts.unshift({
    id: sim.nextEntityId++,
    eventId: key,
    user: cleanUser,
    label: def.label,
    color: def.color,
    x: p.x,
    y: p.y,
    ttlTicks: 240,
    maxTtlTicks: 240,
  });
  if (sim.viewerCallouts.length > 4) sim.viewerCallouts.length = 4;

  if (key === 'overdrive') {
    sim.overdriveTicks = Math.max(sim.overdriveTicks || 0, Math.round(def.durationSec * 60));
    sim.shakeIntensity = Math.max(sim.shakeIntensity, 5);
  } else if (key === 'emp') {
    const empR = 440;
    const empRSq = empR * empR;
    let cleared = 0;
    for (let i = 0; i < sim.bullets.length; i++) {
      const b = sim.bullets[i];
      if (!b || b.dead || b.owner !== 'enemy') continue;
      const dx = b.x - p.x;
      const dy = b.y - p.y;
      if (dx * dx + dy * dy <= empRSq) {
        b.dead = true;
        cleared += 1;
      }
    }
    sim.score += Math.round((400 + cleared * 55) * getTotalScoreMul(sim));
    p.chrono = Math.min(p.chronoMax || CHRONO_MAX, (p.chrono || 0) + Math.min(40, cleared * 2));
    p.novaPulseTicks = 26;
    sim.shakeIntensity = Math.max(sim.shakeIntensity, 8);
  } else if (key === 'chrono') {
    p.chrono = p.chronoMax || CHRONO_MAX;
    sim.forcedChronoTicks = Math.max(sim.forcedChronoTicks || 0, Math.round(def.durationSec * 60));
    sim.shakeIntensity = Math.max(sim.shakeIntensity, 4);
  } else if (key === 'meteor') {
    for (let m = 0; m < 5; m++) {
      const sx = clamp(120 + m * 240 + sim.prng.range(-60, 60), 60, ARENA_W - 60);
      const sy = -24 - m * 42;
      const ang = Math.PI * 0.42 + sim.prng.range(-0.22, 0.22);
      const spd = 430 + m * 24;
      const hz = createHazard(sim.nextEntityId++, 'meteor', sx, sy, ang, 22, 0, 12 + m * 8, 220, {
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        color: '#ff8a3d',
        ownerLabel: cleanUser,
      });
      pushHazardCapped(sim, hz);
    }
    sim.shakeIntensity = Math.max(sim.shakeIntensity, 6);
  } else if (key === 'surge') {
    const kinds = ['lancer', 'prism', 'sniper'];
    for (let s = 0; s < 3; s++) {
      const e = spawnEnemyAtSafeEdge(sim, kinds[s % kinds.length], Math.max(2, sim.wave + 1), eventsOut, 'OVERCHARGED');
      if (e) {
        e.scoreValue = Math.round(e.scoreValue * 3);
        e.affixColor = '#fb7185';
      }
    }
    sim.shakeIntensity = Math.max(sim.shakeIntensity, 7);
  } else if (key === 'aegis') {
    const px = clamp(ARENA_W * 0.5 + sim.prng.range(-300, 300), 160, ARENA_W - 160);
    const py = clamp(ARENA_H * 0.5 + sim.prng.range(-180, 180), 140, ARENA_H - 140);
    const pod = createHazard(sim.nextEntityId++, 'aegis_pod', px, py, 0, 22, 0, 0, 720, {
      color: '#34d399',
      ownerLabel: cleanUser,
    });
    pushHazardCapped(sim, pod);
  }

  eventsOut.push({
    type: 'viewer_world_event',
    eventId: key,
    user: cleanUser,
    label: def.label,
    x: p.x,
    y: p.y,
    color: def.color,
    intensity: 1.6,
  });

  syncSimMeta(sim);
  return { ok: true, eventId: key, label: def.label };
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
    aegisShield: sim.player.aegisShield || 0,
    critHits: sim.player.critHits || 0,
    rerolls: sim.player.rerolls || 0,
    banishes: sim.player.banishes || 0,
    biomeIndex: sim.biomeIndex || 0,
    biomeId: sim.biome?.id || 'accretion_rim',
    biomeName: sim.biome?.name || 'ACCRETION RIM',
    loopCount: sim.loopCount || 1,
    synergies: Array.isArray(sim.player.synergies) ? sim.player.synergies.slice() : [],
    pacts: Array.isArray(sim.player.pacts) ? sim.player.pacts.slice() : [],
    ascensionLevel: sim.ascensionLevel || 0,
    unlockedLoreCount: Array.isArray(sim.unlockedLoreIds) ? sim.unlockedLoreIds.length : 0,
    status: sim.status,
    seed: sim.seed,
    difficulty: sim.difficulty,
    mode: sim.mode,
    stateHash: sim.stateHash,
  };
}
