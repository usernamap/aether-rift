/**
 * AETHER RIFT v2.0 — 3-Tier Buildcrafting + Void Pacts Engine (SSOT)
 * Hard Invariant INV-NO-DEAD-MAX-UPGRADE:
 * - Tier-1 modules at `owned >= maxStacks` NEVER appear in `rollUpgradeChoices`.
 * - Maxed compatible Tier-1 pairs unlock Tier-2 Overclock Synergies (guaranteed slot #0).
 * - Tier-3 Infinite Ascensions seamlessly backfill depleted pools with real uncapped scaling.
 * - Tier-4 Void Pacts offer high-stakes wildcard risk/reward trade-offs on wave 4+.
 *
 * Pure ES module, zero external dependencies, deterministic across Node & browser.
 */

import {
  CHRONO_MAX,
  CHRONO_TIME_SCALE,
  DASH_COOLDOWN_TICKS,
  PLAYER_GRAZE_RADIUS,
} from './constants.js';

export const UPGRADE_CATALOG = Object.freeze([
  // --- Original 8 Core Tactical Modules (IDs preserved for V1 parity) ---
  Object.freeze({
    id: 'forked_plasma',
    name: 'Forked Plasma',
    tag: 'OFFENSE',
    rarity: 'COMMON',
    tier: 1,
    description: 'Adds angled twin plasma streams and accelerates fire cadence at higher stacks.',
    maxStacks: 3,
    accent: '#38f9ff',
    synergyHint: 'Max with Ricochet Prism -> Prism Annihilator',
  }),
  Object.freeze({
    id: 'gravity_tether',
    name: 'Gravity Tether',
    tag: 'GRAVITY',
    rarity: 'RARE',
    tier: 1,
    description: 'Player shots curve strongly toward nearby enemies near gravity wells and deal +20% damage.',
    maxStacks: 3,
    accent: '#b56bff',
    synergyHint: 'Max with Void Anchor -> Horizon Cannon',
  }),
  Object.freeze({
    id: 'chrono_leech',
    name: 'Chrono Leech',
    tag: 'CHRONO',
    rarity: 'COMMON',
    tier: 1,
    description: '+50% Chrono charge from grazing and kills, plus slower Chrono-Shift energy drain.',
    maxStacks: 3,
    accent: '#5ce1ff',
    synergyHint: 'Max with Grazing Nova -> Temporal Supernova',
  }),
  Object.freeze({
    id: 'grazing_nova',
    name: 'Grazing Nova',
    tag: 'DEFENSE',
    rarity: 'RARE',
    tier: 1,
    description: 'Every 10 grazes triggers a radial shockwave clearing nearby enemy bullets and blasting foes.',
    maxStacks: 3,
    accent: '#ff66d9',
    synergyHint: 'Max with Chrono Leech -> Temporal Supernova',
  }),
  Object.freeze({
    id: 'ricochet_prism',
    name: 'Ricochet Prism',
    tag: 'OFFENSE',
    rarity: 'RARE',
    tier: 1,
    description: 'Player bullets bounce off arena walls with +25% damage per ricochet (+1 bounce per stack).',
    maxStacks: 3,
    accent: '#ffea5c',
    synergyHint: 'Max with Forked Plasma -> Prism Annihilator',
  }),
  Object.freeze({
    id: 'overdrive_drones',
    name: 'Overdrive Drones',
    tag: 'DRONE',
    rarity: 'RARE',
    tier: 1,
    description: 'Deploys orbital mini-drones firing synchronized plasma bolts at nearby threats.',
    maxStacks: 3,
    accent: '#5cff9d',
    synergyHint: 'Max with Arc Conduit -> Swarm Matrix',
  }),
  Object.freeze({
    id: 'phase_capacitor',
    name: 'Phase Capacitor',
    tag: 'MOBILITY',
    rarity: 'RARE',
    tier: 1,
    description: '-30% Phase-Dash cooldown and leaves a damaging dimensional rift wake along your dash path.',
    maxStacks: 3,
    accent: '#9d7dff',
    synergyHint: 'Max with Kinetic Thruster -> Blink Singularity',
  }),
  Object.freeze({
    id: 'hull_nanites',
    name: 'Hull Nanites',
    tag: 'SURVIVAL',
    rarity: 'COMMON',
    tier: 1,
    description: '+1 Max Hull Integrity and immediately restores +1 Hull Integrity.',
    maxStacks: 5,
    accent: '#4cffb0',
    synergyHint: 'Max with Reactive Plating -> Immortal Chassis',
  }),

  // --- 10 New V2 Tactical Modules ---
  Object.freeze({
    id: 'void_anchor',
    name: 'Void Anchor',
    tag: 'GRAVITY',
    rarity: 'RARE',
    tier: 1,
    description: 'Dampens gravity-well pull on your hull by 35% per stack and boosts weapon damage +8% (+14% near wells).',
    maxStacks: 3,
    accent: '#8a5cff',
    synergyHint: 'Max with Gravity Tether -> Horizon Cannon',
  }),
  Object.freeze({
    id: 'arc_conduit',
    name: 'Arc Conduit',
    tag: 'DRONE',
    rarity: 'RARE',
    tier: 1,
    description: 'Chains high-voltage arcs to nearby foes on hit and speeds up drone cadence by +18% per stack.',
    maxStacks: 3,
    accent: '#33f3c8',
    synergyHint: 'Max with Overdrive Drones -> Swarm Matrix',
  }),
  Object.freeze({
    id: 'kinetic_thruster',
    name: 'Kinetic Thruster',
    tag: 'MOBILITY',
    rarity: 'COMMON',
    tier: 1,
    description: '+12% thruster speed and +10% graze halo radius per stack for razor-thin weaves.',
    maxStacks: 3,
    accent: '#52d6ff',
    synergyHint: 'Max with Phase Capacitor -> Blink Singularity',
  }),
  Object.freeze({
    id: 'reactive_plating',
    name: 'Reactive Plating',
    tag: 'SURVIVAL',
    rarity: 'RARE',
    tier: 1,
    description: 'Grants +1 Aegis shield charge on install and widens your damage-triggered bullet purge pulse.',
    maxStacks: 3,
    accent: '#63ff9e',
    synergyHint: 'Max with Hull Nanites -> Immortal Chassis',
  }),
  Object.freeze({
    id: 'singularity_lance',
    name: 'Singularity Lance',
    tag: 'OFFENSE',
    rarity: 'EPIC',
    tier: 1,
    description: 'Primary plasma bolt pierces hostiles (+1 pierce per stack) and deals +22% damage against bosses.',
    maxStacks: 2,
    accent: '#ff52b8',
    synergyHint: 'Boss-melter core — amplifies Quantum Crit',
  }),
  Object.freeze({
    id: 'temporal_echo',
    name: 'Temporal Echo',
    tag: 'CHRONO',
    rarity: 'EPIC',
    tier: 1,
    description: '+25% fire rate and +18% damage during Chrono-Shift, plus +15 Max Chrono capacity.',
    maxStacks: 2,
    accent: '#78b7ff',
    synergyHint: 'Chrono burst engine — pairs with Chrono Leech',
  }),
  Object.freeze({
    id: 'plasma_capacitor',
    name: 'Plasma Capacitor',
    tag: 'OFFENSE',
    rarity: 'COMMON',
    tier: 1,
    description: '+12% base weapon fire cadence and +8% projectile velocity per stack.',
    maxStacks: 4,
    accent: '#ffaa44',
    synergyHint: 'Universal fire-rate accelerator',
  }),
  Object.freeze({
    id: 'magnetic_harvester',
    name: 'Magnetic Harvester',
    tag: 'SCORE',
    rarity: 'COMMON',
    tier: 1,
    description: '+45% shard magnet pull range and +18% score yield across kills, grazes, and shards.',
    maxStacks: 3,
    accent: '#ffd166',
    synergyHint: 'High-score multiplier engine',
  }),
  Object.freeze({
    id: 'quantum_crit',
    name: 'Quantum Crit',
    tag: 'OFFENSE',
    rarity: 'RARE',
    tier: 1,
    description: '+12% critical hit chance and +25% critical damage multiplier per stack.',
    maxStacks: 4,
    accent: '#ff4f79',
    synergyHint: 'Precision burst engine — scales with Quantum Overclock',
  }),
  Object.freeze({
    id: 'aegis_shroud',
    name: 'Aegis Shroud',
    tag: 'DEFENSE',
    rarity: 'EPIC',
    tier: 1,
    description: 'Grants +1 Aegis shield charge, +15% graze radius, and +10 Phase-Dash invulnerability ticks.',
    maxStacks: 2,
    accent: '#7cf2ff',
    synergyHint: 'Defensive halo & extended graze envelope',
  }),
]);

export const SYNERGY_CATALOG = Object.freeze([
  Object.freeze({
    id: 'syn_prism_annihilator',
    name: 'Prism Annihilator',
    tag: 'OVERCLOCK SYNERGY',
    rarity: 'SYNERGY',
    tier: 2,
    requires: Object.freeze(['forked_plasma', 'ricochet_prism']),
    description: 'OVERCLOCK: Triple piercing prism beams that split into twin refracted shards on every wall bounce (+20% DMG, +12% cadence).',
    maxStacks: 1,
    accent: '#fff066',
  }),
  Object.freeze({
    id: 'syn_horizon_cannon',
    name: 'Horizon Cannon',
    tag: 'OVERCLOCK SYNERGY',
    rarity: 'SYNERGY',
    tier: 2,
    requires: Object.freeze(['gravity_tether', 'void_anchor']),
    description: 'OVERCLOCK: Launches micro-singularity bolts that pull hostiles inward and detonate in radial shockwaves (+25% DMG).',
    maxStacks: 1,
    accent: '#c47dff',
  }),
  Object.freeze({
    id: 'syn_temporal_supernova',
    name: 'Temporal Supernova',
    tag: 'OVERCLOCK SYNERGY',
    rarity: 'SYNERGY',
    tier: 2,
    requires: Object.freeze(['chrono_leech', 'grazing_nova']),
    description: 'OVERCLOCK: Grazing Nova converts nearby enemy bullets into homing plasma shards and triggers an instant Chrono refill.',
    maxStacks: 1,
    accent: '#ff70e2',
  }),
  Object.freeze({
    id: 'syn_swarm_matrix',
    name: 'Swarm Matrix',
    tag: 'OVERCLOCK SYNERGY',
    rarity: 'SYNERGY',
    tier: 2,
    requires: Object.freeze(['overdrive_drones', 'arc_conduit']),
    description: 'OVERCLOCK: Expands your array to 4 hyper-drones linked by lethal arcing lightning conduits.',
    maxStacks: 1,
    accent: '#3effb3',
  }),
  Object.freeze({
    id: 'syn_blink_singularity',
    name: 'Blink Singularity',
    tag: 'OVERCLOCK SYNERGY',
    rarity: 'SYNERGY',
    tier: 2,
    requires: Object.freeze(['phase_capacitor', 'kinetic_thruster']),
    description: 'OVERCLOCK: Phase-Dash teleports with explosive gravity implosions at both origin and arrival (-15% cooldown, +12% speed).',
    maxStacks: 1,
    accent: '#78a6ff',
  }),
  Object.freeze({
    id: 'syn_immortal_chassis',
    name: 'Immortal Chassis',
    tag: 'OVERCLOCK SYNERGY',
    rarity: 'SYNERGY',
    tier: 2,
    requires: Object.freeze(['hull_nanites', 'reactive_plating']),
    description: 'OVERCLOCK: Regenerates +1 Aegis barrier every wave and unleashes an arena-wide bullet purge on hull hit.',
    maxStacks: 1,
    accent: '#5effc8',
  }),
]);

export const ASCENSION_CATALOG = Object.freeze([
  Object.freeze({
    id: 'asc_hyper_offense',
    name: 'Hyper Offense',
    tag: 'ASCENSION',
    rarity: 'ASCENSION',
    tier: 3,
    description: 'INFINITE ASCENSION: +15% weapon damage and +8% fire cadence. Stacks infinitely.',
    maxStacks: Infinity,
    accent: '#ff6b4a',
  }),
  Object.freeze({
    id: 'asc_singularity_score',
    name: 'Singularity Score',
    tag: 'ASCENSION',
    rarity: 'ASCENSION',
    tier: 3,
    description: 'INFINITE ASCENSION: +30% score multiplier and +15% shard value. Stacks infinitely.',
    maxStacks: Infinity,
    accent: '#ffd166',
  }),
  Object.freeze({
    id: 'asc_chrono_mastery',
    name: 'Chrono Mastery',
    tag: 'ASCENSION',
    rarity: 'ASCENSION',
    tier: 3,
    description: 'INFINITE ASCENSION: +20% Chrono capacity and +18% graze radius. Stacks infinitely.',
    maxStacks: Infinity,
    accent: '#38f9ff',
  }),
  Object.freeze({
    id: 'asc_aegis_surge',
    name: 'Aegis Surge',
    tag: 'ASCENSION',
    rarity: 'ASCENSION',
    tier: 3,
    description: 'INFINITE ASCENSION: Full Hull repair, +1 Aegis shield charge, and +10% cruise speed. Stacks infinitely.',
    maxStacks: Infinity,
    accent: '#5cffb0',
  }),
  Object.freeze({
    id: 'asc_quantum_overclock',
    name: 'Quantum Overclock',
    tag: 'ASCENSION',
    rarity: 'ASCENSION',
    tier: 3,
    description: 'INFINITE ASCENSION: +12% crit chance and +35% crit damage multiplier. Stacks infinitely.',
    maxStacks: Infinity,
    accent: '#ff52d9',
  }),
]);

export const PACT_CATALOG = Object.freeze([
  Object.freeze({
    id: 'pact_glass_cannon',
    name: 'Glass Cannon Pact',
    tag: 'VOID PACT',
    rarity: 'PACT',
    tier: 4,
    riskSummary: '-1 Max Hull (min 1)',
    description: 'VOID PACT: +65% weapon damage & +25% score multiplier, at the cost of -1 Max Hull (min 1).',
    maxStacks: 1,
    accent: '#ff3366',
  }),
  Object.freeze({
    id: 'pact_singularity_greed',
    name: 'Singularity Greed Pact',
    tag: 'VOID PACT',
    rarity: 'PACT',
    tier: 4,
    riskSummary: '+18% Enemy Bullet Speed',
    description: 'VOID PACT: +55% score & shard value, while enemy projectiles accelerate +18%.',
    maxStacks: 1,
    accent: '#ffb833',
  }),
  Object.freeze({
    id: 'pact_chrono_overburn',
    name: 'Chrono Overburn Pact',
    tag: 'VOID PACT',
    rarity: 'PACT',
    tier: 4,
    riskSummary: '+35% Chrono Drain',
    description: 'VOID PACT: Chrono-Shift drops time scale to 0.22x and grants +40% damage during dilation, but drains +35% faster.',
    maxStacks: 1,
    accent: '#9d6bff',
  }),
  Object.freeze({
    id: 'pact_apex_hunter',
    name: 'Apex Hunter Pact',
    tag: 'VOID PACT',
    rarity: 'PACT',
    tier: 4,
    riskSummary: '+1 Elite per Wave',
    description: 'VOID PACT: +50% damage against Bosses & Elites and +20% score, but spawns +1 Elite affix enemy every wave.',
    maxStacks: 1,
    accent: '#ff44cc',
  }),
]);

const ALL_CATALOGS = Object.freeze([
  UPGRADE_CATALOG,
  SYNERGY_CATALOG,
  ASCENSION_CATALOG,
  PACT_CATALOG,
]);

const UPGRADE_BY_ID = new Map();
for (let c = 0; c < ALL_CATALOGS.length; c++) {
  const cat = ALL_CATALOGS[c];
  for (let i = 0; i < cat.length; i++) {
    UPGRADE_BY_ID.set(cat[i].id, cat[i]);
  }
}

const RARITY_WEIGHTS = Object.freeze({
  COMMON: 10,
  RARE: 7,
  EPIC: 4.5,
});

function toIdSet(input) {
  const set = new Set();
  if (!input) return set;
  if (input instanceof Set) {
    for (const v of input) set.add(v);
  } else if (Array.isArray(input)) {
    for (let i = 0; i < input.length; i++) {
      if (input[i]) set.add(input[i]);
    }
  }
  return set;
}

/**
 * Look up any upgrade, synergy, ascension, or void pact definition across all 4 tiers.
 * @param {string} upgradeId
 */
export function getUpgradeById(upgradeId) {
  return UPGRADE_BY_ID.get(upgradeId) || null;
}

/**
 * Return current stacks owned by `player` for any Tier 1-4 upgrade ID.
 * @param {object} player
 * @param {string} upgradeId
 */
export function getUpgradeStacks(player, upgradeId) {
  if (!player || !upgradeId) return 0;
  if (player.upgrades && typeof player.upgrades[upgradeId] === 'number' && player.upgrades[upgradeId] > 0) {
    return player.upgrades[upgradeId];
  }
  if (player.ascensions && typeof player.ascensions[upgradeId] === 'number' && player.ascensions[upgradeId] > 0) {
    return player.ascensions[upgradeId];
  }
  if (Array.isArray(player.synergies) && player.synergies.includes(upgradeId)) {
    return 1;
  }
  if (Array.isArray(player.pacts) && player.pacts.includes(upgradeId)) {
    return 1;
  }
  return 0;
}

export function hasSynergy(player, synergyId) {
  return Boolean(player && Array.isArray(player.synergies) && player.synergies.includes(synergyId));
}

export function hasPact(player, pactId) {
  return Boolean(player && Array.isArray(player.pacts) && player.pacts.includes(pactId));
}

export function getAscensionStacks(player, ascensionId) {
  if (!player || !player.ascensions) return 0;
  const val = player.ascensions[ascensionId];
  return typeof val === 'number' && val > 0 ? val : 0;
}

export function getTotalAscensionLevel(player) {
  if (!player || !player.ascensions) return 0;
  let total = 0;
  const keys = Object.keys(player.ascensions);
  for (let i = 0; i < keys.length; i++) {
    const val = player.ascensions[keys[i]];
    if (typeof val === 'number' && val > 0) {
      total += val;
    }
  }
  return total;
}

/**
 * Return all Tier-2 Overclock Synergies whose prerequisites are both at maxStacks
 * and which have not yet been acquired.
 *
 * @param {Record<string, number>} [ownedCounts={}]
 * @param {string[] | Set<string>} [activeSynergies=[]]
 */
export function getAvailableSynergies(ownedCounts = {}, activeSynergies = []) {
  const counts = ownedCounts && ownedCounts.upgrades ? ownedCounts.upgrades : (ownedCounts || {});
  const ownedSyn = toIdSet(activeSynergies);
  const available = [];

  for (let i = 0; i < SYNERGY_CATALOG.length; i++) {
    const syn = SYNERGY_CATALOG[i];
    if (ownedSyn.has(syn.id) || (counts[syn.id] || 0) >= 1) continue;

    let unlocked = true;
    for (let r = 0; r < syn.requires.length; r++) {
      const reqId = syn.requires[r];
      const reqDef = UPGRADE_BY_ID.get(reqId);
      if (!reqDef || (counts[reqId] || 0) < reqDef.maxStacks) {
        unlocked = false;
        break;
      }
    }
    if (unlocked) {
      available.push(syn);
    }
  }

  return available;
}

export function getDashCooldownTicks(player) {
  const stacks = getUpgradeStacks(player, 'phase_capacitor');
  const blinkSyn = hasSynergy(player, 'syn_blink_singularity');
  if (stacks <= 0 && !blinkSyn) return DASH_COOLDOWN_TICKS;
  let cd = DASH_COOLDOWN_TICKS * Math.pow(0.7, stacks);
  if (blinkSyn) cd *= 0.85;
  return Math.max(blinkSyn ? 10 : 12, Math.round(cd));
}

export function getPlayerDamageMultiplier(player) {
  const tetherStacks = getUpgradeStacks(player, 'gravity_tether');
  const forkedStacks = getUpgradeStacks(player, 'forked_plasma');
  const voidAnchorStacks = getUpgradeStacks(player, 'void_anchor');
  const temporalEchoStacks = getUpgradeStacks(player, 'temporal_echo');
  const hyperOffenseAsc = getAscensionStacks(player, 'asc_hyper_offense');

  let mul = (1 + 0.2 * tetherStacks) * (forkedStacks >= 3 ? 1.15 : 1.0);
  if (voidAnchorStacks > 0) mul *= 1 + 0.08 * voidAnchorStacks;
  if (temporalEchoStacks > 0 && player && player.chronoActive) {
    mul *= 1 + 0.18 * temporalEchoStacks;
  }
  if (hasSynergy(player, 'syn_prism_annihilator')) mul *= 1.2;
  if (hasSynergy(player, 'syn_horizon_cannon')) mul *= 1.25;
  if (hyperOffenseAsc > 0) mul *= 1 + 0.15 * hyperOffenseAsc;
  if (hasPact(player, 'pact_glass_cannon')) mul *= 1.65;
  if (hasPact(player, 'pact_chrono_overburn') && player && player.chronoActive) {
    mul *= 1.4;
  }

  return mul;
}

export function getPlayerBossDamageMultiplier(player) {
  const lanceStacks = getUpgradeStacks(player, 'singularity_lance');
  let mul = 1 + 0.22 * lanceStacks;
  if (hasPact(player, 'pact_apex_hunter')) mul *= 1.5;
  return mul;
}

export function getPlayerFireRateMultiplier(player) {
  const plasmaCapStacks = getUpgradeStacks(player, 'plasma_capacitor');
  const temporalEchoStacks = getUpgradeStacks(player, 'temporal_echo');
  const hyperOffenseAsc = getAscensionStacks(player, 'asc_hyper_offense');

  let mul = 1 + 0.12 * plasmaCapStacks;
  if (temporalEchoStacks > 0 && player && player.chronoActive) {
    mul *= 1 + 0.25 * temporalEchoStacks;
  }
  if (hyperOffenseAsc > 0) mul *= 1 + 0.08 * hyperOffenseAsc;
  if (hasSynergy(player, 'syn_prism_annihilator')) mul *= 1.12;
  return mul;
}

export function getPlayerSpeedMultiplier(player) {
  const kineticStacks = getUpgradeStacks(player, 'kinetic_thruster');
  const aegisSurgeAsc = getAscensionStacks(player, 'asc_aegis_surge');
  let mul = 1 + 0.12 * kineticStacks;
  if (aegisSurgeAsc > 0) mul *= 1 + 0.1 * aegisSurgeAsc;
  if (hasSynergy(player, 'syn_blink_singularity')) mul *= 1.12;
  return mul;
}

export function getPlayerScoreMultiplier(player) {
  const harvesterStacks = getUpgradeStacks(player, 'magnetic_harvester');
  const scoreAsc = getAscensionStacks(player, 'asc_singularity_score');

  let mul = 1 + 0.18 * harvesterStacks;
  if (scoreAsc > 0) mul *= 1 + 0.3 * scoreAsc;
  if (hasPact(player, 'pact_glass_cannon')) mul *= 1.25;
  if (hasPact(player, 'pact_singularity_greed')) mul *= 1.55;
  if (hasPact(player, 'pact_apex_hunter')) mul *= 1.2;
  return mul;
}

export function getPlayerCritStats(player) {
  const critStacks = getUpgradeStacks(player, 'quantum_crit');
  const critAsc = getAscensionStacks(player, 'asc_quantum_overclock');
  const rawChance = critStacks * 0.12 + critAsc * 0.12;
  const baseMultiplier = 1.75 + critStacks * 0.25 + critAsc * 0.35;
  // Over-100% crit chance converts cleanly into bonus critical multiplier for infinite scaling
  const overcritBonus = Math.max(0, rawChance - 1.0) * 1.5;
  return {
    chance: Math.min(1.0, rawChance),
    multiplier: Math.round((baseMultiplier + overcritBonus) * 10000) / 10000,
    rawChance: Math.round(rawChance * 10000) / 10000,
  };
}

export function getPlayerGrazeRadius(player) {
  const kineticStacks = getUpgradeStacks(player, 'kinetic_thruster');
  const shroudStacks = getUpgradeStacks(player, 'aegis_shroud');
  const chronoAsc = getAscensionStacks(player, 'asc_chrono_mastery');
  let mul = 1 + 0.1 * kineticStacks + 0.15 * shroudStacks + 0.18 * chronoAsc;
  if (hasSynergy(player, 'syn_temporal_supernova')) mul *= 1.2;
  return PLAYER_GRAZE_RADIUS * mul;
}

export function getPlayerMaxChrono(player) {
  const temporalEchoStacks = getUpgradeStacks(player, 'temporal_echo');
  const chronoAsc = getAscensionStacks(player, 'asc_chrono_mastery');
  return Math.round((CHRONO_MAX + temporalEchoStacks * 15) * (1 + 0.2 * chronoAsc));
}

export function getPlayerChronoTimeScale(player) {
  return hasPact(player, 'pact_chrono_overburn') ? 0.22 : CHRONO_TIME_SCALE;
}

export function getPlayerShardMagnetMultiplier(player) {
  const harvesterStacks = getUpgradeStacks(player, 'magnetic_harvester');
  const scoreAsc = getAscensionStacks(player, 'asc_singularity_score');
  return (1 + 0.45 * harvesterStacks) * (1 + 0.15 * scoreAsc);
}

export function getChronoGainMultiplier(player) {
  const stacks = getUpgradeStacks(player, 'chrono_leech');
  let mul = 1 + 0.5 * stacks;
  if (hasSynergy(player, 'syn_temporal_supernova')) mul *= 1.25;
  return mul;
}

export function getChronoDrainMultiplier(player) {
  const stacks = getUpgradeStacks(player, 'chrono_leech');
  let mul = stacks > 0 ? Math.pow(0.76, stacks) : 1.0;
  if (hasPact(player, 'pact_chrono_overburn')) mul *= 1.35;
  return mul;
}

export function getGrazingNovaThreshold(player) {
  const stacks = getUpgradeStacks(player, 'grazing_nova');
  const base = stacks <= 1 ? 10 : Math.max(6, 10 - (stacks - 1) * 2);
  if (hasSynergy(player, 'syn_temporal_supernova')) {
    return Math.max(4, base - 2);
  }
  return base;
}

export function syncPlayerDrones(player) {
  if (!player) return;
  const baseDesired = Math.min(3, getUpgradeStacks(player, 'overdrive_drones'));
  const desired = hasSynergy(player, 'syn_swarm_matrix') ? 4 : baseDesired;
  if (!Array.isArray(player.drones)) {
    player.drones = [];
  }
  if (player.drones.length === desired) return;

  const baseAngle = player.drones.length > 0 ? player.drones[0].angle : 0;
  const nextDrones = [];
  const orbitRadius = desired >= 4 ? 42 : 38;
  for (let i = 0; i < desired; i++) {
    const angle = baseAngle + (i * Math.PI * 2) / desired;
    const prev = player.drones[i];
    nextDrones.push({
      angle,
      x: player.x + Math.cos(angle) * orbitRadius,
      y: player.y + Math.sin(angle) * orbitRadius,
      radius: 7,
      fireCooldown: prev ? prev.fireCooldown : i * 6,
    });
  }
  player.drones = nextDrones;
}

function drawWeightedTier1(prng, pool, counts, need, out, selectedIds) {
  const working = pool.slice();
  while (out.length < need && working.length > 0) {
    let totalWeight = 0;
    const weights = new Array(working.length);
    for (let i = 0; i < working.length; i++) {
      const u = working[i];
      let w = RARITY_WEIGHTS[u.rarity] || 8;
      // Subtle synergy-momentum boost for already-started modules
      if ((counts[u.id] || 0) > 0) {
        w *= 1.25;
      }
      weights[i] = w;
      totalWeight += w;
    }

    let roll = (prng && typeof prng.next === 'function' ? prng.next() : 0) * totalWeight;
    let chosenIdx = working.length - 1;
    for (let i = 0; i < working.length; i++) {
      roll -= weights[i];
      if (roll <= 0) {
        chosenIdx = i;
        break;
      }
    }

    const picked = working.splice(chosenIdx, 1)[0];
    if (!selectedIds.has(picked.id)) {
      selectedIds.add(picked.id);
      out.push(picked);
    }
  }
}

function formatDraftCard(def, counts, ascMap) {
  let currentStacks = 0;
  if (def.tier === 1) {
    currentStacks = counts[def.id] || 0;
  } else if (def.tier === 3) {
    currentStacks = Math.max(ascMap[def.id] || 0, counts[def.id] || 0);
  }
  const nextStacks = currentStacks + 1;
  const isInfinite = def.maxStacks === Infinity;

  let badgeText;
  if (def.tier === 3) {
    badgeText = `ASC +${nextStacks}`;
  } else if (def.tier === 2) {
    badgeText = 'OVERCLOCK';
  } else if (def.tier === 4) {
    badgeText = 'VOID PACT';
  } else {
    badgeText = `${nextStacks}/${def.maxStacks}`;
  }

  return {
    id: def.id,
    name: def.name,
    tag: def.tag,
    rarity: def.rarity,
    tier: def.tier,
    description: def.description,
    maxStacks: def.maxStacks,
    accent: def.accent,
    currentStacks,
    nextStacks,
    synergyHint: def.synergyHint || null,
    requires: def.requires || null,
    riskSummary: def.riskSummary || null,
    isInfinite,
    badgeText,
  };
}

/**
 * Deterministically roll tactical upgrade draft choices with ZERO dead `x/x` cards.
 *
 * Guarantees:
 * - NEVER returns any Tier-1 module where `(ownedCounts[id] || 0) >= maxStacks`.
 * - NEVER returns any Tier-1/2/4 ID in `options.banishedIds`.
 * - NEVER returns any ID in `options.omitIds` (hard exclusion for single-slot replacement).
 * - NEVER returns already-owned Tier-2 Synergies or Tier-4 Void Pacts.
 * - Guarantees slot #0 to an unlocked unowned Tier-2 Overclock Synergy when available.
 * - Offers occasional unowned Tier-4 Void Pact on wave >= 4.
 * - Seamlessly backfills with Tier-3 Infinite Ascensions (never filtered by `banishedIds`)
 *   when eligible Tier-1+2 < count so waves 25..1000+ always have distinct valid cards.
 *
 * @param {{ next: Function, int: Function }} prng
 * @param {Record<string, number>} [ownedCounts={}]
 * @param {number} [count=3]
 * @param {{
 *   banishedIds?: string[] | Set<string>,
 *   omitIds?: string[] | Set<string>,
 *   excludeIds?: string[] | Set<string>,
 *   wave?: number,
 *   activeSynergies?: string[] | Set<string>,
 *   activePacts?: string[] | Set<string>,
 *   ascensions?: Record<string, number>
 * }} [options={}]
 */
export function rollUpgradeChoices(prng, ownedCounts = {}, count = 3, options = {}) {
  const counts = ownedCounts && ownedCounts.upgrades ? ownedCounts.upgrades : (ownedCounts || {});
  const opts = options || {};
  const desired = Math.max(1, Math.floor(Number(count) || 3));
  const wave = Math.max(1, Math.floor(Number(opts.wave) || 1));
  const banishedSet = toIdSet(opts.banishedIds);
  const omitSet = toIdSet(opts.omitIds);
  const excludeSet = toIdSet(opts.excludeIds);
  const ownedSynSet = toIdSet(opts.activeSynergies);
  const ownedPactSet = toIdSet(opts.activePacts);
  const ascMap = opts.ascensions && typeof opts.ascensions === 'object' ? opts.ascensions : {};

  const selected = [];
  const selectedIds = new Set();

  // Stage 1: Guaranteed Slot #0 for newly unlocked unowned Tier-2 Overclock Synergy
  const unlockedSynergies = getAvailableSynergies(counts, ownedSynSet).filter(
    (s) => !banishedSet.has(s.id) && !omitSet.has(s.id)
  );
  if (unlockedSynergies.length > 0 && selected.length < desired) {
    const preferredSyn = unlockedSynergies.filter((s) => !excludeSet.has(s.id));
    const synPool = preferredSyn.length > 0 ? preferredSyn : unlockedSynergies;
    const pickIdx = prng.int(0, synPool.length - 1);
    const chosenSyn = synPool[pickIdx];
    selected.push(chosenSyn);
    selectedIds.add(chosenSyn.id);
  }

  // Stage 2: Optional Tier-4 Void Pact wildcard on wave >= 4 (at most 1 per draft)
  let pactWildcard = null;
  if (wave >= 4 && selected.length < desired) {
    const eligiblePacts = [];
    for (let i = 0; i < PACT_CATALOG.length; i++) {
      const pact = PACT_CATALOG[i];
      if (ownedPactSet.has(pact.id) || (counts[pact.id] || 0) >= 1) continue;
      if (banishedSet.has(pact.id) || omitSet.has(pact.id) || excludeSet.has(pact.id)) continue;
      eligiblePacts.push(pact);
    }
    if (eligiblePacts.length > 0) {
      const pactChance = wave >= 8 ? 0.3 : 0.22;
      if (prng.next() < pactChance) {
        const pactIdx = prng.int(0, eligiblePacts.length - 1);
        pactWildcard = eligiblePacts[pactIdx];
      }
    }
  }

  // Stage 3: Unmaxed, non-banished Tier-1 Modules (STRICTLY owned < maxStacks!)
  const preferredTier1 = [];
  const fallbackTier1 = [];
  for (let i = 0; i < UPGRADE_CATALOG.length; i++) {
    const u = UPGRADE_CATALOG[i];
    const owned = counts[u.id] || 0;
    if (owned >= u.maxStacks) continue; // HARD INVARIANT: ZERO x/x dead upgrades!
    if (banishedSet.has(u.id) || omitSet.has(u.id)) continue;
    if (excludeSet.has(u.id)) {
      fallbackTier1.push(u);
    } else {
      preferredTier1.push(u);
    }
  }

  const targetBeforePact = pactWildcard ? Math.max(selected.length, desired - 1) : desired;
  drawWeightedTier1(prng, preferredTier1, counts, targetBeforePact, selected, selectedIds);

  // If reroll excludeIds hid remaining unmaxed Tier-1 modules, draw from fallbackTier1
  if (selected.length < targetBeforePact && fallbackTier1.length > 0) {
    drawWeightedTier1(prng, fallbackTier1, counts, targetBeforePact, selected, selectedIds);
  }

  // If multiple Synergies are simultaneously unlocked and slots remain, offer them next
  if (selected.length < targetBeforePact && unlockedSynergies.length > 1) {
    const extraSyns = unlockedSynergies.filter((s) => !selectedIds.has(s.id));
    while (selected.length < targetBeforePact && extraSyns.length > 0) {
      const idx = prng.int(0, extraSyns.length - 1);
      const chosen = extraSyns.splice(idx, 1)[0];
      selected.push(chosen);
      selectedIds.add(chosen.id);
    }
  }

  // Attach rolled Void Pact wildcard cleanly in trailing slot
  if (pactWildcard && selected.length < desired && !selectedIds.has(pactWildcard.id)) {
    selected.push(pactWildcard);
    selectedIds.add(pactWildcard.id);
  }

  // Stage 4: Seamless Tier-3 Infinite Ascension backfill (never dead, NEVER filtered by banishedSet!)
  if (selected.length < desired) {
    const preferredAsc = [];
    const fallbackAsc = [];
    for (let i = 0; i < ASCENSION_CATALOG.length; i++) {
      const a = ASCENSION_CATALOG[i];
      if (selectedIds.has(a.id) || omitSet.has(a.id)) continue;
      if (excludeSet.has(a.id)) {
        fallbackAsc.push(a);
      } else {
        preferredAsc.push(a);
      }
    }

    const drawFromPool = (pool) => {
      const copy = pool.slice();
      while (selected.length < desired && copy.length > 0) {
        const idx = prng.int(0, copy.length - 1);
        const picked = copy.splice(idx, 1)[0];
        if (!selectedIds.has(picked.id)) {
          selected.push(picked);
          selectedIds.add(picked.id);
        }
      }
    };

    drawFromPool(preferredAsc);
    if (selected.length < desired) {
      drawFromPool(fallbackAsc);
    }
  }

  const out = new Array(selected.length);
  for (let i = 0; i < selected.length; i++) {
    out[i] = formatDraftCard(selected[i], counts, ascMap);
  }
  return out;
}

/**
 * Apply any Tier 1-4 upgrade, synergy, infinite ascension, or void pact to `player`.
 * Returns the applied definition object on success, or `false` on invalid input.
 *
 * @param {object} player
 * @param {string} upgradeId
 */
export function applyUpgrade(player, upgradeId) {
  const def = getUpgradeById(upgradeId);
  if (!def || !player) return false;

  if (def.tier === 1) {
    if (!player.upgrades || typeof player.upgrades !== 'object') {
      player.upgrades = {};
    }
    const prevStacks = player.upgrades[upgradeId] || 0;
    const nextStacks = Math.min(def.maxStacks, prevStacks + 1);
    player.upgrades[upgradeId] = nextStacks;

    if (upgradeId === 'hull_nanites') {
      player.maxHp += 1;
      player.hp = Math.min(player.maxHp, player.hp + 1);
    } else if (upgradeId === 'overdrive_drones') {
      syncPlayerDrones(player);
    } else if (upgradeId === 'phase_capacitor') {
      const maxCd = getDashCooldownTicks(player);
      if (player.dashCooldown > maxCd) {
        player.dashCooldown = maxCd;
      }
    } else if (upgradeId === 'reactive_plating') {
      player.aegisShield = (player.aegisShield || 0) + 1;
    } else if (upgradeId === 'aegis_shroud') {
      player.aegisShield = (player.aegisShield || 0) + 1;
      player.grazeRadius = getPlayerGrazeRadius(player);
    } else if (upgradeId === 'kinetic_thruster') {
      player.grazeRadius = getPlayerGrazeRadius(player);
    } else if (upgradeId === 'temporal_echo') {
      player.chronoMax = getPlayerMaxChrono(player);
      player.chrono = Math.min(player.chronoMax, (player.chrono || 0) + 15);
    }
    return def;
  }

  if (def.tier === 2) {
    if (!Array.isArray(player.synergies)) {
      player.synergies = [];
    }
    if (!player.synergies.includes(upgradeId)) {
      player.synergies.push(upgradeId);
    }
    if (upgradeId === 'syn_swarm_matrix') {
      syncPlayerDrones(player);
    } else if (upgradeId === 'syn_immortal_chassis') {
      player.aegisShield = (player.aegisShield || 0) + 1;
      player.hp = Math.min(player.maxHp, (player.hp || 0) + 1);
    } else if (upgradeId === 'syn_temporal_supernova') {
      player.chronoMax = getPlayerMaxChrono(player);
      player.chrono = player.chronoMax;
      player.grazeRadius = getPlayerGrazeRadius(player);
    } else if (upgradeId === 'syn_blink_singularity') {
      const maxCd = getDashCooldownTicks(player);
      if (player.dashCooldown > maxCd) {
        player.dashCooldown = maxCd;
      }
    }
    return def;
  }

  if (def.tier === 3) {
    if (!player.ascensions || typeof player.ascensions !== 'object') {
      player.ascensions = {};
    }
    player.ascensions[upgradeId] = (player.ascensions[upgradeId] || 0) + 1;

    if (upgradeId === 'asc_chrono_mastery') {
      player.chronoMax = getPlayerMaxChrono(player);
      player.chrono = Math.min(player.chronoMax, (player.chrono || 0) + 20);
      player.grazeRadius = getPlayerGrazeRadius(player);
    } else if (upgradeId === 'asc_aegis_surge') {
      player.hp = player.maxHp;
      player.aegisShield = (player.aegisShield || 0) + 1;
    }
    return def;
  }

  if (def.tier === 4) {
    if (!Array.isArray(player.pacts)) {
      player.pacts = [];
    }
    if (!player.pacts.includes(upgradeId)) {
      player.pacts.push(upgradeId);
    }
    if (upgradeId === 'pact_glass_cannon') {
      player.maxHp = Math.max(1, (player.maxHp || 1) - 1);
      player.hp = Math.min(player.hp, player.maxHp);
    }
    return def;
  }

  return false;
}
