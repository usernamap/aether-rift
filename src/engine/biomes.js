/**
 * AETHER RIFT v2.0 — Cosmic Biomes & Sector Mutators (SSOT)
 * Pure ES module, zero external dependencies, deterministic across Node & browser.
 */

export const BIOMES = Object.freeze([
  Object.freeze({
    index: 0,
    id: 'accretion_rim',
    name: 'ACCRETION RIM',
    subtitle: 'Event Horizon Perimeter · Gravitational Shear',
    hazard: 'gravity_surge',
    hazardName: 'Gravity Surge',
    bossId: 'architect',
    bossName: 'THE SINGULARITY ARCHITECT',
    bg: '#050814',
    gridPrimary: '#38f9ff',
    gridSecondary: '#1c3d7a',
    accent: '#38f9ff',
    accentSecondary: '#b56bff',
    hazardColor: '#7c4dff',
    palette: Object.freeze({
      bg: '#050814',
      gridPrimary: '#38f9ff',
      gridSecondary: '#1c3d7a',
      accent: '#38f9ff',
      accentSecondary: '#b56bff',
      hazardColor: '#7c4dff',
      glowColor: 'rgba(56, 249, 255, 0.35)',
    }),
  }),
  Object.freeze({
    index: 1,
    id: 'solar_corona',
    name: 'SOLAR CORONA',
    subtitle: 'Magnetar Photosphere · Plasma Prominences',
    hazard: 'solar_flare',
    hazardName: 'Solar Flare',
    bossId: 'helios',
    bossName: 'HELIOS VORTEX',
    bg: '#16070a',
    gridPrimary: '#ff8a3d',
    gridSecondary: '#6e1b24',
    accent: '#ff8a3d',
    accentSecondary: '#ffd166',
    hazardColor: '#ff4e2a',
    palette: Object.freeze({
      bg: '#16070a',
      gridPrimary: '#ff8a3d',
      gridSecondary: '#6e1b24',
      accent: '#ff8a3d',
      accentSecondary: '#ffd166',
      hazardColor: '#ff4e2a',
      glowColor: 'rgba(255, 138, 61, 0.35)',
    }),
  }),
  Object.freeze({
    index: 2,
    id: 'quantum_lattice',
    name: 'QUANTUM LATTICE',
    subtitle: 'Tachyon Folding Matrix · Spatial Tears',
    hazard: 'phase_rifts',
    hazardName: 'Phase Rifts',
    bossId: 'chronos',
    bossName: 'CHRONOS WEAVER',
    bg: '#041212',
    gridPrimary: '#2ef2b8',
    gridSecondary: '#104d49',
    accent: '#2ef2b8',
    accentSecondary: '#5cff9d',
    hazardColor: '#00ffcc',
    palette: Object.freeze({
      bg: '#041212',
      gridPrimary: '#2ef2b8',
      gridSecondary: '#104d49',
      accent: '#2ef2b8',
      accentSecondary: '#5cff9d',
      hazardColor: '#00ffcc',
      glowColor: 'rgba(46, 242, 184, 0.35)',
    }),
  }),
  Object.freeze({
    index: 3,
    id: 'cryo_nebula',
    name: 'CRYO NEBULA',
    subtitle: 'Sub-Zero Stasis Cloud · Entropic Frost',
    hazard: 'temporal_drift',
    hazardName: 'Temporal Drift',
    bossId: 'leviathan',
    bossName: 'FRACTAL LEVIATHAN',
    bg: '#0b071a',
    gridPrimary: '#9cd8ff',
    gridSecondary: '#36246b',
    accent: '#9cd8ff',
    accentSecondary: '#c699ff',
    hazardColor: '#7ce8ff',
    palette: Object.freeze({
      bg: '#0b071a',
      gridPrimary: '#9cd8ff',
      gridSecondary: '#36246b',
      accent: '#9cd8ff',
      accentSecondary: '#c699ff',
      hazardColor: '#7ce8ff',
      glowColor: 'rgba(156, 216, 255, 0.35)',
    }),
  }),
  Object.freeze({
    index: 4,
    id: 'void_singularity',
    name: 'VOID SINGULARITY',
    subtitle: 'Null Horizon Core · Binary Collapse',
    hazard: 'binary_collapse',
    hazardName: 'Binary Collapse',
    bossId: 'sovereign',
    bossName: 'THE NULL SOVEREIGN',
    bg: '#07030d',
    gridPrimary: '#ff44cc',
    gridSecondary: '#4f1448',
    accent: '#ff44cc',
    accentSecondary: '#ffd166',
    hazardColor: '#ffd166',
    palette: Object.freeze({
      bg: '#07030d',
      gridPrimary: '#ff44cc',
      gridSecondary: '#4f1448',
      accent: '#ff44cc',
      accentSecondary: '#ffd166',
      hazardColor: '#ffd166',
      glowColor: 'rgba(255, 68, 204, 0.35)',
    }),
  }),
]);

export const SECTOR_MUTATORS = Object.freeze([
  Object.freeze({
    id: 'gravity_inversion',
    name: 'GRAVITY INVERSION',
    description: 'Repulsor anomalies invert spacetime pull; +1 gravity well, +20% score.',
    accent: '#ff6a3d',
    bulletSpeedMul: 1.04,
    grazeMul: 1.1,
    scoreMul: 1.2,
    wellCountBonus: 1,
  }),
  Object.freeze({
    id: 'hyper_graze',
    name: 'HYPER-GRAZE PROTOCOL',
    description: 'Hostile fire accelerates +15%, boosting graze charge +50% and score +25%.',
    accent: '#38f9ff',
    bulletSpeedMul: 1.15,
    grazeMul: 1.5,
    scoreMul: 1.25,
    wellCountBonus: 0,
  }),
  Object.freeze({
    id: 'twin_wells',
    name: 'BINARY WELLS',
    description: 'Twin singularities bend fire lanes; +2 gravity wells, +25% score.',
    accent: '#b56bff',
    bulletSpeedMul: 1.06,
    grazeMul: 1.15,
    scoreMul: 1.25,
    wellCountBonus: 2,
  }),
  Object.freeze({
    id: 'solar_overcharge',
    name: 'SOLAR OVERCHARGE',
    description: 'Superheated plasma drives enemy bolts +18% faster; +30% score yield.',
    accent: '#ff8a3d',
    bulletSpeedMul: 1.18,
    grazeMul: 1.2,
    scoreMul: 1.3,
    wellCountBonus: 0,
  }),
  Object.freeze({
    id: 'void_pressure',
    name: 'VOID PRESSURE',
    description: 'Null-field compression: +12% bullet velocity, +1 gravity well, +35% score.',
    accent: '#ff44cc',
    bulletSpeedMul: 1.12,
    grazeMul: 1.25,
    scoreMul: 1.35,
    wellCountBonus: 1,
  }),
  Object.freeze({
    id: 'prism_storm',
    name: 'PRISM STORM',
    description: 'Refractive crossfire saturates space: +10% bullet speed, +35% graze gain, +30% score.',
    accent: '#2ef2b8',
    bulletSpeedMul: 1.1,
    grazeMul: 1.35,
    scoreMul: 1.3,
    wellCountBonus: 1,
  }),
]);

/**
 * Look up a cosmic biome definition by its canonical ID.
 * @param {string} biomeId
 */
export function getBiomeById(biomeId) {
  for (let i = 0; i < BIOMES.length; i++) {
    if (BIOMES[i].id === biomeId) return BIOMES[i];
  }
  return null;
}

/**
 * Look up a sector mutator definition by its canonical ID.
 * @param {string} mutatorId
 */
export function getMutatorById(mutatorId) {
  for (let i = 0; i < SECTOR_MUTATORS.length; i++) {
    if (SECTOR_MUTATORS[i].id === mutatorId) return SECTOR_MUTATORS[i];
  }
  return null;
}

/**
 * Resolve the cosmic biome, loop count, and sector index for a 1-based wave number.
 * Cycles every 3 waves across all 5 biomes; sectorInBiome === 3 is always a Boss wave.
 *
 * @param {number} waveNum
 * @returns {{
 *   biome: (typeof BIOMES)[number],
 *   biomeIndex: number,
 *   loopCount: number,
 *   sectorInBiome: number,
 *   isBossSector: boolean
 * }}
 */
export function getBiomeForWave(waveNum) {
  const w = Math.max(1, Math.floor(Number(waveNum) || 1));
  const zeroBased = w - 1;
  const biomeBlock = Math.floor(zeroBased / 3);
  const biomeIndex = biomeBlock % BIOMES.length;
  const loopCount = Math.floor(biomeBlock / BIOMES.length) + 1;
  const sectorInBiome = (zeroBased % 3) + 1;

  return {
    biome: BIOMES[biomeIndex],
    biomeIndex,
    loopCount,
    sectorInBiome,
    isBossSector: sectorInBiome === 3,
  };
}

/**
 * Deterministically roll an active Sector Mutator for a given wave and loop count.
 * Returns null on introductory waves 1-3, and an active mutator on wave 4+,
 * escalating in intensity on Loop II+ (`loopCount >= 2`).
 *
 * @param {{ int?: Function, pick?: Function, next?: Function }} prng
 * @param {number} waveNum
 * @param {number} [loopCount=1]
 */
export function rollSectorMutator(prng, waveNum, loopCount = 1) {
  const w = Math.max(1, Math.floor(Number(waveNum) || 1));
  if (w < 4) return null;

  const loop = Math.max(1, Math.floor(Number(loopCount) || 1));
  let idx = 0;
  if (prng && typeof prng.int === 'function') {
    idx = prng.int(0, SECTOR_MUTATORS.length - 1);
  } else if (prng && typeof prng.next === 'function') {
    idx = Math.floor(prng.next() * SECTOR_MUTATORS.length) % SECTOR_MUTATORS.length;
  } else {
    idx = (w + loop) % SECTOR_MUTATORS.length;
  }

  const base = SECTOR_MUTATORS[idx];
  const extraLoops = loop - 1;
  if (extraLoops <= 0) {
    return Object.freeze({
      ...base,
      intensity: 1,
    });
  }

  return Object.freeze({
    id: base.id,
    name: `${base.name} MK.${loop}`,
    description: `${base.description} [Loop ${loop} escalation]`,
    accent: base.accent,
    bulletSpeedMul: Math.round((base.bulletSpeedMul + Math.min(0.24, extraLoops * 0.05)) * 1000) / 1000,
    grazeMul: Math.round((base.grazeMul + Math.min(0.6, extraLoops * 0.1)) * 1000) / 1000,
    scoreMul: Math.round((base.scoreMul + extraLoops * 0.15) * 1000) / 1000,
    wellCountBonus: base.wellCountBonus + Math.min(2, extraLoops),
    intensity: loop,
  });
}
