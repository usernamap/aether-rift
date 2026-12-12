import { ARENA_W, ARENA_H } from './constants.js';
import { getBiomeForWave, rollSectorMutator } from './biomes.js';
import {
  ELITE_AFFIX_IDS,
  createEnemy,
  createGravityWell,
  pushWellCapped,
} from './entities.js';
import {
  hasPact,
  hasSynergy,
  getUpgradeStacks,
} from './upgrades.js';
import { createBoss } from './boss.js';

function addGroup(spawns, kind, count, startDelay, stepDelay = 0) {
  const n = Math.max(0, count | 0);
  for (let i = 0; i < n; i++) {
    spawns.push({
      kind,
      delayTicks: startDelay + i * stepDelay,
      eliteAffix: null,
    });
  }
}

export function getWaveConfig(waveNum, difficultyConfig, options = {}) {
  const w = Math.max(1, waveNum | 0);
  const biomeInfo = getBiomeForWave(w);
  const { biome, biomeIndex, loopCount, sectorInBiome, isBossSector } = biomeInfo;
  const isBossWave = isBossSector;
  const tier = Math.floor((w - 1) / 3);
  const loopScale = Math.max(0, loopCount - 1);
  const isHardcore = difficultyConfig?.id === 'hardcore';
  const extraElites = Math.max(0, options.extraElites | 0);
  const spawns = [];

  if (w === 1) {
    // Crisp onboarding wave (exact V1 parity)
    addGroup(spawns, 'swarm', 4, 0);
    addGroup(spawns, 'fractal', 1, 0);
    addGroup(spawns, 'swarm', 2, 110);
    addGroup(spawns, 'sniper', 1, 150);
  } else if (w === 2) {
    addGroup(spawns, 'swarm', 3, 0);
    addGroup(spawns, 'weaver', 1, 0);
    addGroup(spawns, 'sniper', 1, 0);
    addGroup(spawns, 'lancer', 1, 60);
    addGroup(spawns, 'fractal', 2, 110);
    addGroup(spawns, 'juggernaut', 1, 165);
    if (isHardcore) {
      addGroup(spawns, 'weaver', 1, 210);
    }
  } else if (isBossWave) {
    // Biome Boss + thematic timed escorts scaling across loops
    const bossId = biome.bossId;
    const escortBonus = Math.min(3, loopScale + (isHardcore ? 1 : 0));
    if (bossId === 'architect') {
      addGroup(spawns, 'swarm', 2 + Math.min(3, tier + loopScale), 240, 20);
      if (tier >= 1 || isHardcore || loopScale > 0) {
        addGroup(spawns, 'weaver', 1 + Math.min(1, loopScale), 420, 40);
      }
    } else if (bossId === 'helios') {
      addGroup(spawns, 'swarm', 2 + escortBonus, 230, 18);
      addGroup(spawns, 'lancer', 1 + Math.min(2, loopScale), 350, 45);
      if (isHardcore || loopScale > 0) {
        addGroup(spawns, 'prism', 1, 460);
      }
    } else if (bossId === 'chronos') {
      addGroup(spawns, 'prism', 1 + Math.min(2, loopScale), 240, 35);
      addGroup(spawns, 'swarm', 2 + escortBonus, 330, 18);
      addGroup(spawns, 'leech', 1, 440);
    } else if (bossId === 'leviathan') {
      addGroup(spawns, 'fractal', 2 + Math.min(2, loopScale), 240, 28);
      addGroup(spawns, 'prism', 1 + Math.min(2, loopScale), 340, 35);
      addGroup(spawns, 'leech', 1 + Math.min(1, loopScale), 450, 45);
    } else {
      // Null Sovereign apex escorts
      addGroup(spawns, 'lancer', 2 + Math.min(2, loopScale), 230, 30);
      addGroup(spawns, 'prism', 1 + Math.min(2, loopScale), 340, 35);
      addGroup(spawns, 'leech', 1 + Math.min(1, loopScale), 430, 40);
      addGroup(spawns, 'weaver', 1 + Math.min(1, escortBonus), 520, 45);
    }
  } else {
    // Dynamic endless sectors (Wave 4+ across Loops I, II, III+ — no Wave 10 flat ceiling!)
    const extra = (isHardcore ? 1 : 0) + loopScale;
    const isSecondSector = sectorInBiome === 2;
    const pressure = Math.min(14, Math.floor((w - 1) * 0.45) + loopScale * 2);

    const swarmCount = Math.min(14, 3 + Math.floor(pressure * 0.7) + extra);
    const sniperCount = Math.min(6, 1 + Math.floor(pressure * 0.35) + (isSecondSector ? 1 : 0));
    const weaverCount = Math.min(5, 1 + Math.floor(pressure * 0.28) + (isSecondSector ? 1 : 0));
    const fractalCount = Math.min(7, 1 + Math.floor(pressure * 0.4) + (sectorInBiome === 1 ? 1 : 0));
    const juggernautCount = Math.min(5, (w >= 5 ? 1 : 0) + Math.floor(pressure * 0.25) + (isSecondSector ? 1 : 0));
    const lancerCount = Math.min(6, 1 + Math.floor(pressure * 0.35) + (biomeIndex === 1 || biomeIndex === 4 ? 1 : 0));
    const prismCount = Math.min(6, (w >= 4 ? 1 : 0) + Math.floor(pressure * 0.32) + (biomeIndex === 2 || biomeIndex === 3 ? 1 : 0));
    const leechCount = Math.min(4, (w >= 7 ? 1 : 0) + Math.floor(Math.max(0, pressure - 2) * 0.25) + (biomeIndex === 3 || biomeIndex === 4 ? 1 : 0));

    // Biome-weighted opening formation
    addGroup(spawns, 'swarm', Math.ceil(swarmCount * 0.45), 0);
    if (biomeIndex === 0) {
      addGroup(spawns, 'fractal', Math.ceil(fractalCount * 0.5), 0);
      addGroup(spawns, 'weaver', 1, 0);
      addGroup(spawns, 'lancer', Math.ceil(lancerCount * 0.5), 25, 18);
    } else if (biomeIndex === 1) {
      // Solar Corona: fast lancers + armored fire
      addGroup(spawns, 'lancer', Math.ceil(lancerCount * 0.6), 0, 14);
      addGroup(spawns, 'sniper', 1, 0);
      addGroup(spawns, 'prism', 1, 35);
    } else if (biomeIndex === 2) {
      // Quantum Lattice: prism fans + weavers + snipers
      addGroup(spawns, 'prism', Math.ceil(prismCount * 0.6), 0, 16);
      addGroup(spawns, 'weaver', 1, 0);
      addGroup(spawns, 'sniper', 1, 20);
    } else if (biomeIndex === 3) {
      // Cryo Nebula: leech slow rings + prisms + fractals
      addGroup(spawns, 'leech', Math.max(1, Math.ceil(leechCount * 0.5)), 0, 20);
      addGroup(spawns, 'prism', Math.ceil(prismCount * 0.5), 0, 16);
      addGroup(spawns, 'fractal', Math.ceil(fractalCount * 0.5), 25, 14);
    } else {
      // Void Singularity: full apex combined arms
      addGroup(spawns, 'lancer', Math.ceil(lancerCount * 0.5), 0, 14);
      addGroup(spawns, 'prism', Math.ceil(prismCount * 0.5), 0, 16);
      addGroup(spawns, 'leech', Math.max(1, Math.ceil(leechCount * 0.5)), 20, 20);
      addGroup(spawns, 'weaver', 1, 25);
    }

    // Staggered mid-wave & late-wave reinforcements
    addGroup(spawns, 'swarm', Math.floor(swarmCount * 0.55), 105, 10);
    if (sniperCount > 1) addGroup(spawns, 'sniper', sniperCount - 1, 130, 28);
    if (lancerCount > 1) addGroup(spawns, 'lancer', Math.floor(lancerCount * 0.5), 145, 24);
    if (fractalCount > 1) addGroup(spawns, 'fractal', Math.floor(fractalCount * 0.5), 160, 16);
    if (prismCount > 1) addGroup(spawns, 'prism', Math.floor(prismCount * 0.5), 175, 26);
    if (weaverCount > 1) addGroup(spawns, 'weaver', weaverCount - 1, 195, 32);
    if (leechCount > 1) addGroup(spawns, 'leech', Math.floor(leechCount * 0.5), 210, 36);
    if (juggernautCount > 0) addGroup(spawns, 'juggernaut', juggernautCount, 185, 52);
  }

  spawns.sort((a, b) => a.delayTicks - b.delayTicks);

  // Elite affix quota escalates smoothly from Wave 5+ & Loop II+ (and via Pact / Anomaly)
  let baseElites = 0;
  if (w >= 5 && !isBossWave) {
    baseElites = Math.min(8, 1 + Math.floor((w - 5) / 3) + loopScale * 2 + (isHardcore ? 1 : 0));
  } else if (isBossWave && (loopScale > 0 || w >= 9)) {
    baseElites = Math.min(3, 1 + loopScale);
  }
  const eliteQuota = Math.min(spawns.length, baseElites + extraElites);

  const wellCount = isBossWave
    ? (biome.bossId === 'sovereign' ? 0 : 1)
    : Math.min(4, 1 + Math.floor((w - 1) / 3) + Math.min(1, loopScale));

  let title;
  if (w === 1) {
    title = 'EVENT HORIZON';
  } else if (w === 2) {
    title = 'CROSSFIRE SINGULARITY';
  } else if (isBossWave) {
    title = loopCount >= 2 ? `LOOP ${loopCount} · ${biome.bossName}` : biome.bossName;
  } else {
    title = loopCount >= 2
      ? `LOOP ${loopCount} · ${biome.name} · SECTOR ${sectorInBiome}`
      : `${biome.name} · SECTOR ${sectorInBiome}`;
  }

  return {
    waveNum: w,
    isBossWave,
    spawns,
    wellCount,
    eliteQuota,
    title,
    biome,
    biomeIndex,
    loopCount,
    sectorInBiome,
  };
}

function pickSafeSpawnPoint(prng, player, margin, minPlayerDist) {
  const minDistSq = minPlayerDist * minPlayerDist;
  for (let attempt = 0; attempt < 16; attempt++) {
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

function assignEliteAffixes(prng, spawns, eliteQuota) {
  if (eliteQuota <= 0 || spawns.length === 0) return;

  // Prefer non-swarm archetypes first so elites feel impactful
  const preferred = [];
  const secondary = [];
  for (let i = 0; i < spawns.length; i++) {
    if (spawns[i].kind !== 'swarm') {
      preferred.push(i);
    } else {
      secondary.push(i);
    }
  }

  const candidateIndices = preferred.concat(secondary);
  let remaining = Math.min(eliteQuota, candidateIndices.length);
  for (let i = 0; i < remaining; i++) {
    const pickPos = prng.int(i, Math.min(candidateIndices.length - 1, Math.max(i, preferred.length - 1)));
    const tmp = candidateIndices[i];
    candidateIndices[i] = candidateIndices[pickPos];
    candidateIndices[pickPos] = tmp;

    const spawnIdx = candidateIndices[i];
    spawns[spawnIdx].eliteAffix = prng.pick(ELITE_AFFIX_IDS) || 'OVERCHARGED';
  }
}

export function spawnEnemyAtSafeEdge(sim, kind, waveNum, eventsOut = [], eliteAffix = null) {
  const pt = pickSafeSpawnPoint(sim.prng, sim.player, 42, 230);
  const enemy = createEnemy(
    sim.nextEntityId++,
    kind,
    pt.x,
    pt.y,
    waveNum,
    sim.difficultyConfig,
    eliteAffix
  );
  sim.enemies.push(enemy);
  eventsOut.push({
    type: 'enemy_spawn',
    x: enemy.x,
    y: enemy.y,
    color: enemy.affixColor || enemy.color,
    kind: enemy.kind,
    eliteAffix: enemy.eliteAffix,
    id: enemy.id,
  });
  return enemy;
}

export function spawnWaveEntities(sim, waveNum, eventsOut = []) {
  const pactElites = hasPact(sim.player, 'pact_apex_hunter') ? 1 : 0;
  const anomalyElites = Math.max(0, sim._nextWaveEliteBonus || 0);
  sim._nextWaveEliteBonus = 0;

  const config = getWaveConfig(waveNum, sim.difficultyConfig, {
    extraElites: pactElites + anomalyElites,
  });

  const prevBiomeIndex = sim.biomeIndex;
  const prevLoopCount = sim.loopCount || 1;

  sim.wave = config.waveNum;
  sim.waveTitle = config.title;
  sim.biome = config.biome;
  sim.biomeIndex = config.biomeIndex;
  sim.loopCount = config.loopCount;
  sim.sectorInBiome = config.sectorInBiome;
  sim.activeMutator = rollSectorMutator(sim.prng, config.waveNum, config.loopCount);
  sim.wavePendingSpawns = [];
  sim.waveClearDelay = 0;
  sim._waveCleared = false;
  if (!Array.isArray(sim.hazards)) {
    sim.hazards = [];
  } else {
    sim.hazards.length = 0;
  }
  sim.hazardTimer = config.waveNum >= 4 ? Math.max(2.2, 4.2 - (config.loopCount - 1) * 0.45) : 5.5;

  // Wave-start Aegis shield regeneration for Immortal Chassis & Aegis Shroud
  if (config.waveNum > 1 && sim.player && !sim.player.dead) {
    const shroudStacks = getUpgradeStacks(sim.player, 'aegis_shroud');
    if (hasSynergy(sim.player, 'syn_immortal_chassis')) {
      const cap = 4 + shroudStacks;
      sim.player.aegisShield = Math.min(cap, (sim.player.aegisShield || 0) + 1);
    } else if (shroudStacks > 0 && (sim.player.aegisShield || 0) < 1) {
      sim.player.aegisShield = 1;
    }
  }

  eventsOut.push({
    type: 'wave_start',
    x: ARENA_W * 0.5,
    y: ARENA_H * 0.5,
    value: config.waveNum,
    id: config.title,
    biomeId: config.biome.id,
    loopCount: config.loopCount,
  });

  if (
    config.waveNum > 1 &&
    (prevBiomeIndex !== config.biomeIndex || prevLoopCount !== config.loopCount)
  ) {
    eventsOut.push({
      type: 'biome_shift',
      x: ARENA_W * 0.5,
      y: ARENA_H * 0.5,
      value: config.biomeIndex,
      biomeId: config.biome.id,
      name: config.biome.name,
      loopCount: config.loopCount,
      color: config.biome.accent,
    });
    if (config.loopCount > prevLoopCount) {
      eventsOut.push({
        type: 'loop_ascension',
        x: ARENA_W * 0.5,
        y: ARENA_H * 0.5,
        value: config.loopCount,
        color: '#ffd166',
      });
    }
  }

  // Spawn ambient spacetime gravity wells for this sector (+ Mutator bonus)
  const mutWellBonus = sim.activeMutator?.wellCountBonus || 0;
  const totalWells = Math.min(5, config.wellCount + mutWellBonus);
  const invertWells = sim.activeMutator?.id === 'gravity_inversion';
  for (let i = 0; i < totalWells; i++) {
    const pt = pickSafeWellPoint(sim.prng, sim.player, sim.wells);
    let sign = (config.waveNum + i) % 2 === 0 ? -1 : 1;
    if (invertWells) sign = -sign;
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

  // Assign deterministic Elite Affixes across wave spawns
  assignEliteAffixes(sim.prng, config.spawns, config.eliteQuota);

  // Spawn immediate enemies and schedule staggered reinforcements
  for (let i = 0; i < config.spawns.length; i++) {
    const entry = config.spawns[i];
    if (entry.delayTicks <= 0) {
      spawnEnemyAtSafeEdge(sim, entry.kind, config.waveNum, eventsOut, entry.eliteAffix);
    } else {
      sim.wavePendingSpawns.push({
        kind: entry.kind,
        spawnAtTick: sim.tick + entry.delayTicks,
        eliteAffix: entry.eliteAffix || null,
      });
    }
  }

  // Spawn Biome Boss on every 3rd wave
  if (config.isBossWave) {
    const boss = createBoss(sim, config.waveNum);
    sim.boss = boss;
    eventsOut.push({
      type: 'boss_spawn',
      x: boss.x,
      y: boss.y,
      value: config.waveNum,
      bossId: boss.bossId,
      name: boss.name,
      loopCount: boss.loopCount,
      intensity: 2.0,
      id: boss.id,
    });
  }

  return config;
}
