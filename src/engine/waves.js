import { ARENA_W, ARENA_H } from './constants.js';
import {
  createEnemy,
  createGravityWell,
  pushWellCapped,
} from './entities.js';
import { createBoss } from './boss.js';

const WAVE_TITLES = Object.freeze([
  'EVENT HORIZON',
  'CROSSFIRE SINGULARITY',
  'THE SINGULARITY ARCHITECT',
  'FRACTAL CASCADE',
  'GRAVITATIONAL LENS',
  'ARCHITECT: RESURGENCE',
  'CHRONO STORM',
  'SIEGE OF THE RIFT',
  'SINGULARITY OVERDRIVE',
]);

function addGroup(spawns, kind, count, startDelay, stepDelay = 0) {
  for (let i = 0; i < count; i++) {
    spawns.push({
      kind,
      delayTicks: startDelay + i * stepDelay,
    });
  }
}

export function getWaveConfig(waveNum, difficultyConfig) {
  const w = Math.max(1, waveNum | 0);
  const isBossWave = w % 3 === 0;
  const tier = Math.floor((w - 1) / 3);
  const isHardcore = difficultyConfig?.id === 'hardcore';
  const spawns = [];

  if (w === 1) {
    addGroup(spawns, 'swarm', 4, 0);
    addGroup(spawns, 'fractal', 1, 0);
    addGroup(spawns, 'swarm', 2, 110);
    addGroup(spawns, 'sniper', 1, 150);
  } else if (w === 2) {
    addGroup(spawns, 'swarm', 3, 0);
    addGroup(spawns, 'weaver', 1, 0);
    addGroup(spawns, 'sniper', 1, 0);
    addGroup(spawns, 'fractal', 2, 100);
    addGroup(spawns, 'juggernaut', 1, 160);
    if (isHardcore) {
      addGroup(spawns, 'weaver', 1, 200);
    }
  } else if (isBossWave) {
    // Boss wave spawns the Architect immediately + light timed escorts
    addGroup(spawns, 'swarm', 2 + Math.min(2, tier), 240, 20);
    if (tier >= 1 || isHardcore) {
      addGroup(spawns, 'weaver', 1, 420);
    }
  } else {
    // Escalating procedural sectors for waves 4, 5, 7, 8, 10, 11...
    const extra = isHardcore ? 1 : 0;
    const swarmCount = Math.min(10, 3 + tier * 2 + (w % 2) + extra);
    const sniperCount = Math.min(4, 1 + tier + (w % 3 === 2 ? 1 : 0));
    const weaverCount = Math.min(3, 1 + Math.floor(tier * 0.75) + (w % 3 === 2 ? 1 : 0));
    const fractalCount = Math.min(5, 1 + tier + (w % 3 === 1 ? 1 : 0));
    const juggernautCount = Math.min(3, (w >= 5 ? 1 : 0) + Math.floor(tier * 0.7) + (w % 3 === 2 ? 1 : 0));

    // Immediate opening pack
    addGroup(spawns, 'swarm', Math.ceil(swarmCount * 0.5), 0);
    addGroup(spawns, 'fractal', Math.ceil(fractalCount * 0.5), 0);
    addGroup(spawns, 'sniper', 1, 0);
    if (weaverCount > 0) addGroup(spawns, 'weaver', 1, 0);

    // Mid-wave reinforcements
    addGroup(spawns, 'swarm', Math.floor(swarmCount * 0.5), 115, 10);
    if (sniperCount > 1) addGroup(spawns, 'sniper', sniperCount - 1, 140, 30);
    if (fractalCount > 1) addGroup(spawns, 'fractal', Math.floor(fractalCount * 0.5), 165, 15);
    if (weaverCount > 1) addGroup(spawns, 'weaver', weaverCount - 1, 200, 35);
    if (juggernautCount > 0) addGroup(spawns, 'juggernaut', juggernautCount, 185, 55);
  }

  spawns.sort((a, b) => a.delayTicks - b.delayTicks);

  const wellCount = isBossWave
    ? 1
    : Math.min(4, 1 + Math.floor((w - 1) / 2));

  const title = w <= WAVE_TITLES.length
    ? WAVE_TITLES[w - 1]
    : (isBossWave ? `ARCHITECT MK-${Math.floor(w / 3)}` : `ABYSSAL SECTOR ${w}`);

  return {
    waveNum: w,
    isBossWave,
    spawns,
    wellCount,
    title,
  };
}

function pickSafeSpawnPoint(prng, player, margin, minPlayerDist) {
  const minDistSq = minPlayerDist * minPlayerDist;
  for (let attempt = 0; attempt < 16; attempt++) {
    // Bias toward arena perimeter edges for crisp enemy entrances
    const edge = prng.int(0, 3);
    let x;
    let y;
    if (edge === 0) {
      x = prng.range(margin, ARENA_W - margin);
      y = prng.range(margin, margin + 70);
    } else if (edge === 1) {
      x = prng.range(margin, ARENA_W - margin);
      y = prng.range(ARENA_H - margin - 70, ARENA_H - margin);
    } else if (edge === 2) {
      x = prng.range(margin, margin + 85);
      y = prng.range(margin, ARENA_H - margin);
    } else {
      x = prng.range(ARENA_W - margin - 85, ARENA_W - margin);
      y = prng.range(margin, ARENA_H - margin);
    }

    const dx = x - player.x;
    const dy = y - player.y;
    if (dx * dx + dy * dy >= minDistSq) {
      return { x, y };
    }
  }

  // Deterministic opposite-corner fallback
  return {
    x: player.x < ARENA_W * 0.5 ? ARENA_W - margin - 20 : margin + 20,
    y: player.y < ARENA_H * 0.5 ? ARENA_H - margin - 20 : margin + 20,
  };
}

function pickSafeWellPoint(prng, player, existingWells) {
  const minPlayerDistSq = 175 * 175;
  const minWellDistSq = 210 * 210;
  for (let attempt = 0; attempt < 20; attempt++) {
    const x = prng.range(180, ARENA_W - 180);
    const y = prng.range(140, ARENA_H - 140);
    const pdx = x - player.x;
    const pdy = y - player.y;
    if (pdx * pdx + pdy * pdy < minPlayerDistSq) continue;

    let tooClose = false;
    for (let i = 0; i < existingWells.length; i++) {
      const w = existingWells[i];
      if (w.dead) continue;
      const wdx = x - w.x;
      const wdy = y - w.y;
      if (wdx * wdx + wdy * wdy < minWellDistSq) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) return { x, y };
  }
  return {
    x: player.x < ARENA_W * 0.5 ? ARENA_W * 0.72 : ARENA_W * 0.28,
    y: ARENA_H * 0.5,
  };
}

export function spawnEnemyAtSafeEdge(sim, kind, waveNum, eventsOut = []) {
  const pt = pickSafeSpawnPoint(sim.prng, sim.player, 42, 230);
  const enemy = createEnemy(
    sim.nextEntityId++,
    kind,
    pt.x,
    pt.y,
    waveNum,
    sim.difficultyConfig
  );
  sim.enemies.push(enemy);
  eventsOut.push({
    type: 'enemy_spawn',
    x: enemy.x,
    y: enemy.y,
    color: enemy.color,
    id: enemy.id,
  });
  return enemy;
}

export function spawnWaveEntities(sim, waveNum, eventsOut = []) {
  const config = getWaveConfig(waveNum, sim.difficultyConfig);
  sim.wave = config.waveNum;
  sim.waveTitle = config.title;
  sim.wavePendingSpawns = [];
  sim.waveClearDelay = 0;
  sim._waveCleared = false;

  eventsOut.push({
    type: 'wave_start',
    x: ARENA_W * 0.5,
    y: ARENA_H * 0.5,
    value: config.waveNum,
    id: config.title,
  });

  // Spawn ambient spacetime gravity wells for this sector
  for (let i = 0; i < config.wellCount; i++) {
    const pt = pickSafeWellPoint(sim.prng, sim.player, sim.wells);
    const sign = (config.waveNum + i) % 2 === 0 ? -1 : 1;
    const well = createGravityWell(
      sim.nextEntityId++,
      pt.x,
      pt.y,
      720 + config.waveNum * 35,
      155,
      sign,
      620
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

  // Spawn immediate enemies and schedule staggered reinforcements
  for (let i = 0; i < config.spawns.length; i++) {
    const entry = config.spawns[i];
    if (entry.delayTicks <= 0) {
      spawnEnemyAtSafeEdge(sim, entry.kind, config.waveNum, eventsOut);
    } else {
      sim.wavePendingSpawns.push({
        kind: entry.kind,
        spawnAtTick: sim.tick + entry.delayTicks,
      });
    }
  }

  // Spawn Boss on every 3rd wave
  if (config.isBossWave) {
    const boss = createBoss(sim, config.waveNum);
    sim.boss = boss;
    eventsOut.push({
      type: 'boss_spawn',
      x: boss.x,
      y: boss.y,
      value: config.waveNum,
      intensity: 2.0,
      id: boss.id,
    });
  }

  return config;
}
