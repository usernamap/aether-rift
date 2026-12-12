/**
 * AETHER RIFT v2.0 — Emergent Sci-Fi Narrative, Sector Anomalies & Lore Codex (SSOT)
 * 100% English arcade sci-fi prose, zero external dependencies, 100% deterministic.
 */

import { BIOMES } from './biomes.js';
import { applyUpgrade, getTotalAscensionLevel } from './upgrades.js';

export const SPEAKERS = Object.freeze({
  VEX: Object.freeze({ id: 'VEX-9', title: 'PILOT AI', color: '#38f9ff' }),
  ORACLE: Object.freeze({ id: 'ORACLE', title: 'RIFT TELEMETRY', color: '#b56bff' }),
  BOSS: Object.freeze({ id: 'ENTITY', title: 'APEX SIGNAL', color: '#ff4f79' }),
});

export const LORE_CODEX = Object.freeze([
  // --- 5 SECTOR Entries ---
  Object.freeze({
    id: 'lore_sector_accretion',
    title: '01 · Accretion Rim Perimeter',
    category: 'SECTOR',
    triggerKey: 'biome:accretion_rim',
    text: 'The outer gravity well of the Aether Rift shears conventional dreadnought hulls in seconds. Only phase-locked interceptors can ride its curvature.',
  }),
  Object.freeze({
    id: 'lore_sector_corona',
    title: '02 · Magnetar Photosphere',
    category: 'SECTOR',
    triggerKey: 'biome:solar_corona',
    text: 'Stripped from a dying blue hypergiant, the Solar Corona erupts in rhythmic magnetic lances that supercharge hostile plasma batteries.',
  }),
  Object.freeze({
    id: 'lore_sector_lattice',
    title: '03 · Tachyon Folding Matrix',
    category: 'SECTOR',
    triggerKey: 'biome:quantum_lattice',
    text: 'Ancient relay beacons froze spacetime into hexagonal fault lines here. Projectiles and predators alike slip through localized phase tears.',
  }),
  Object.freeze({
    id: 'lore_sector_cryo',
    title: '04 · Entropic Cryo Nebula',
    category: 'SECTOR',
    triggerKey: 'biome:cryo_nebula',
    text: 'A dead thermal sink drifting near absolute zero. Stasis pockets distort kinetic momentum, turning every stray bolt into a crystal trap.',
  }),
  Object.freeze({
    id: 'lore_sector_void',
    title: '05 · Null Horizon Core',
    category: 'SECTOR',
    triggerKey: 'biome:void_singularity',
    text: 'At the Rift epicenter, twin singularities orbit in perpetual collapse. No fleet has transmitted a second telemetry packet from inside.',
  }),

  // --- 5 BOSS Entries ---
  Object.freeze({
    id: 'lore_boss_architect',
    title: '06 · The Singularity Architect',
    category: 'BOSS',
    triggerKey: 'boss:architect',
    text: 'An autonomous megastructure tasked with sealing dimensional fractures. Its orbital shield pylons weaponize the very gravity fields it maintains.',
  }),
  Object.freeze({
    id: 'lore_boss_helios',
    title: '07 · Helios Vortex',
    category: 'BOSS',
    triggerKey: 'boss:helios',
    text: 'A stellar harvester driven mad by magnetar harmonics. It rotates cruciform plasma lances to sterilize any chassis daring to graze its corona.',
  }),
  Object.freeze({
    id: 'lore_boss_chronos',
    title: '08 · Chronos Weaver',
    category: 'BOSS',
    triggerKey: 'boss:chronos',
    text: 'An apex construct operating slightly ahead of real time. It blinks across lattice anchors, leaving luminous temporal mirages to crossfire intruders.',
  }),
  Object.freeze({
    id: 'lore_boss_leviathan',
    title: '09 · Fractal Leviathan',
    category: 'BOSS',
    triggerKey: 'boss:leviathan',
    text: 'A crystalline apex hull grown from shattered relay shards. Each armored node splits incoming vectors into razor-edged geometric barrages.',
  }),
  Object.freeze({
    id: 'lore_boss_sovereign',
    title: '10 · The Null Sovereign',
    category: 'BOSS',
    triggerKey: 'boss:sovereign',
    text: 'The silent warden behind the Rift cycle. Commanded by dual black-hole halos, it collapses the arena itself when pressed to Phase III.',
  }),

  // --- 6 SYNERGY Entries ---
  Object.freeze({
    id: 'lore_syn_prism',
    title: '11 · Protocol: Prism Annihilator',
    category: 'SYNERGY',
    triggerKey: 'synergy:syn_prism_annihilator',
    text: 'Fusing Forked Plasma with Ricochet Prism turns arena walls into lethal mirror lenses, refracting piercing beams into crossfire storms.',
  }),
  Object.freeze({
    id: 'lore_syn_horizon',
    title: '12 · Protocol: Horizon Cannon',
    category: 'SYNERGY',
    triggerKey: 'synergy:syn_horizon_cannon',
    text: 'By anchoring Gravity Tether emitters to a Void Anchor, interceptor rounds collapse into localized micro-singularities on impact.',
  }),
  Object.freeze({
    id: 'lore_syn_supernova',
    title: '13 · Protocol: Temporal Supernova',
    category: 'SYNERGY',
    triggerKey: 'synergy:syn_temporal_supernova',
    text: 'Maximum graze resonance triggers a feedback loop: hostile fire vaporizes into friendly homing shards while flooding the Chrono core.',
  }),
  Object.freeze({
    id: 'lore_syn_swarm',
    title: '14 · Protocol: Swarm Matrix',
    category: 'SYNERGY',
    triggerKey: 'synergy:syn_swarm_matrix',
    text: 'Four synchronized drones woven through an Arc Conduit establish a closed perimeter cage that arcs raw plasma across entire formations.',
  }),
  Object.freeze({
    id: 'lore_syn_blink',
    title: '15 · Protocol: Blink Singularity',
    category: 'SYNERGY',
    triggerKey: 'synergy:syn_blink_singularity',
    text: 'Coupling Phase Capacitors to Kinetic Thrusters lets the ship punch clean holes in space, detonating gravity shockwaves at both ends.',
  }),
  Object.freeze({
    id: 'lore_syn_immortal',
    title: '16 · Protocol: Immortal Chassis',
    category: 'SYNERGY',
    triggerKey: 'synergy:syn_immortal_chassis',
    text: 'Self-replicating nanites weave reactive armor plates into an autonomous Aegis lattice that regenerates after every cleared sector.',
  }),

  // --- 4 ANOMALY / Rift Mystery Entries ---
  Object.freeze({
    id: 'lore_anom_first_dilemma',
    title: '17 · Signal in the Static',
    category: 'ANOMALY',
    triggerKey: 'anomaly:any',
    text: 'Between warp jumps, derelict probes and shattered shrines surface from folded timelines. Every bargain leaves a permanent echo in the telemetry.',
  }),
  Object.freeze({
    id: 'lore_anom_void_pact',
    title: '18 · Unsealed Void Pacts',
    category: 'ANOMALY',
    triggerKey: 'pact:any',
    text: 'Safety interlocks exist to keep organic pilots alive. Stripping them away unlocks forbidden weapon output at terrifying operational cost.',
  }),
  Object.freeze({
    id: 'lore_anom_loop_ascension',
    title: '19 · Dimensional Loop II',
    category: 'ANOMALY',
    triggerKey: 'loop:2',
    text: 'Killing the Null Sovereign does not end the Rift—it folds the pilot back to the Accretion Rim at higher entropy, where every foe returns ascended.',
  }),
  Object.freeze({
    id: 'lore_anom_ascension_core',
    title: '20 · Infinite Overclock Threshold',
    category: 'ANOMALY',
    triggerKey: 'ascension:any',
    text: 'Once standard modular slots saturate, VEX-9 unlocks raw Ascension harmonics—uncapped output scaling built for pilots who refuse to die.',
  }),
]);

const LORE_BY_ID = new Map();
for (let i = 0; i < LORE_CODEX.length; i++) {
  LORE_BY_ID.set(LORE_CODEX[i].id, LORE_CODEX[i]);
}

function syncSimMeta(sim) {
  if (!sim || !sim.player) return;
  if (sim.rerolls !== undefined && sim.player.rerolls !== undefined) {
    sim.rerolls = sim.player.rerolls;
  }
  if (sim.banishes !== undefined && sim.player.banishes !== undefined) {
    sim.banishes = sim.player.banishes;
  }
  sim.ascensionLevel = getTotalAscensionLevel(sim.player);
}

function addScore(sim, amount) {
  if (!sim) return;
  sim.score = (sim.score || 0) + Math.round(amount);
}

function addRerolls(sim, delta) {
  if (!sim || !sim.player) return;
  sim.player.rerolls = Math.max(0, (sim.player.rerolls || 0) + delta);
  if (sim.rerolls !== undefined) sim.rerolls = sim.player.rerolls;
}

function addBanishes(sim, delta) {
  if (!sim || !sim.player) return;
  sim.player.banishes = Math.max(0, (sim.player.banishes || 0) + delta);
  if (sim.banishes !== undefined) sim.banishes = sim.player.banishes;
}

function grantAscension(sim, ascId, stacks = 1) {
  if (!sim || !sim.player) return;
  for (let i = 0; i < stacks; i++) {
    applyUpgrade(sim.player, ascId);
  }
  syncSimMeta(sim);
}

export const ANOMALY_EVENTS = Object.freeze([
  Object.freeze({
    id: 'anom_blackbox_salvage',
    title: 'DRIFTING BLACK-BOX RELAY',
    speaker: SPEAKERS.ORACLE,
    transmission: 'Interceptor wreck drifting off-axis. Telemetry cache intact, flux capacitor unstable.',
    choices: Object.freeze([
      Object.freeze({
        id: 'decrypt_payload',
        label: 'Decrypt Telemetry Cache',
        effectSummary: '+2 Rerolls, +1 Banish, +1,500 Score',
        riskTag: 'TACTICAL',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          addRerolls(sim, 2);
          addBanishes(sim, 1);
          addScore(sim, 1500);
          syncSimMeta(sim);
          return true;
        },
      }),
      Object.freeze({
        id: 'siphon_capacitor',
        label: 'Siphon Unstable Flux Core',
        effectSummary: 'Full Chrono Refill, +1 Aegis Shield, +2,500 Score, +1 Elite next wave',
        riskTag: 'HIGH REWARD',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          const maxChrono = sim.player.chronoMax || 100;
          sim.player.chrono = maxChrono;
          sim.player.aegisShield = (sim.player.aegisShield || 0) + 1;
          addScore(sim, 2500);
          sim._nextWaveEliteBonus = (sim._nextWaveEliteBonus || 0) + 1;
          syncSimMeta(sim);
          return true;
        },
      }),
    ]),
  }),

  Object.freeze({
    id: 'anom_nanite_forge',
    title: 'DERELICT NANITE FOUNDRY',
    speaker: SPEAKERS.VEX,
    transmission: 'Automated repair bay online. I can weld the hull or strip armor to overbore our plasma rails.',
    choices: Object.freeze([
      Object.freeze({
        id: 'hull_overhaul',
        label: 'Emergency Hull Reconstruction',
        effectSummary: 'Restore +2 Hull Integrity & +1 Aegis Shield Charge',
        riskTag: 'SURVIVAL',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          const maxHp = sim.player.maxHp || 5;
          sim.player.hp = Math.min(maxHp, (sim.player.hp || 1) + 2);
          sim.player.aegisShield = (sim.player.aegisShield || 0) + 1;
          syncSimMeta(sim);
          return true;
        },
      }),
      Object.freeze({
        id: 'weapon_overbore',
        label: 'Overbore Plasma Rails',
        effectSummary: '+1 Hyper Offense Ascension (+15% DMG, +8% Fire Rate), -1 Hull (min 1)',
        riskTag: 'BLOOD PRICE',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          grantAscension(sim, 'asc_hyper_offense', 1);
          sim.player.hp = Math.max(1, (sim.player.hp || 1) - 1);
          syncSimMeta(sim);
          return true;
        },
      }),
    ]),
  }),

  Object.freeze({
    id: 'anom_temporal_vault',
    title: 'SEALED CHRONO VAULT',
    speaker: SPEAKERS.ORACLE,
    transmission: 'Phase-locked supply canister detected. Crack the timeline lock or siphon its stabilizing matrix.',
    choices: Object.freeze([
      Object.freeze({
        id: 'purge_banish',
        label: 'Purge Banish Pool & Overclock',
        effectSummary: 'Clear Banished List, +3 Rerolls, +1 Chrono Mastery Ascension',
        riskTag: 'BUILD PIVOT',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          if (Array.isArray(sim.player.banishedIds)) {
            sim.player.banishedIds.length = 0;
          } else {
            sim.player.banishedIds = [];
          }
          addRerolls(sim, 3);
          grantAscension(sim, 'asc_chrono_mastery', 1);
          syncSimMeta(sim);
          return true;
        },
      }),
      Object.freeze({
        id: 'stabilize_hull',
        label: 'Temporal Chassis Lock',
        effectSummary: '+1 Max Hull, Restore +1 Hull, Full Chrono Refill',
        riskTag: 'FORTIFY',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          sim.player.maxHp = (sim.player.maxHp || 5) + 1;
          sim.player.hp = Math.min(sim.player.maxHp, (sim.player.hp || 1) + 1);
          sim.player.chrono = sim.player.chronoMax || 100;
          syncSimMeta(sim);
          return true;
        },
      }),
    ]),
  }),

  Object.freeze({
    id: 'anom_null_shrine',
    title: 'SINGULARITY OFFERING',
    speaker: SPEAKERS.BOSS,
    transmission: 'A resonant obelisk pulses with Null Sovereign harmonics. Kneel for greed or shatter its relay.',
    choices: Object.freeze([
      Object.freeze({
        id: 'accept_greed',
        label: 'Embrace Void Greed',
        effectSummary: '+1 Singularity Score Ascension (+30% Score), +3,000 Score, +1 Elite next wave',
        riskTag: 'CURSED BOON',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          grantAscension(sim, 'asc_singularity_score', 1);
          addScore(sim, 3000);
          sim._nextWaveEliteBonus = (sim._nextWaveEliteBonus || 0) + 1;
          syncSimMeta(sim);
          return true;
        },
      }),
      Object.freeze({
        id: 'shatter_shrine',
        label: 'Shatter the Obelisk',
        effectSummary: '+2 Banishes, +2,000 Score, Full Chrono Refill',
        riskTag: 'SAFE PURGE',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          addBanishes(sim, 2);
          addScore(sim, 2000);
          sim.player.chrono = sim.player.chronoMax || 100;
          syncSimMeta(sim);
          return true;
        },
      }),
    ]),
  }),

  Object.freeze({
    id: 'anom_quantum_mirror',
    title: 'QUANTUM MIRROR RIFT',
    speaker: SPEAKERS.VEX,
    transmission: 'Refractive prism field ahead. I can lock our targeting optics onto its harmonics or harvest its shielding.',
    choices: Object.freeze([
      Object.freeze({
        id: 'calibrate_crits',
        label: 'Phase-Lock Targeting Optics',
        effectSummary: '+1 Quantum Overclock Ascension (+12% Crit, +35% Crit DMG)',
        riskTag: 'OFFENSE',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          grantAscension(sim, 'asc_quantum_overclock', 1);
          syncSimMeta(sim);
          return true;
        },
      }),
      Object.freeze({
        id: 'mirror_shield',
        label: 'Project Aegis Lattice',
        effectSummary: '+2 Aegis Shield Charges & +1 Reroll',
        riskTag: 'DEFENSE',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          sim.player.aegisShield = (sim.player.aegisShield || 0) + 2;
          addRerolls(sim, 1);
          syncSimMeta(sim);
          return true;
        },
      }),
    ]),
  }),

  Object.freeze({
    id: 'anom_gravity_forge',
    title: 'COLLAPSING MAGNETAR CORE',
    speaker: SPEAKERS.ORACLE,
    transmission: 'Micro-magnetar venting high-grade plasma. Harvesting it will short our Chrono capacitor.',
    choices: Object.freeze([
      Object.freeze({
        id: 'harvest_core',
        label: 'Harvest Magnetar Plasma',
        effectSummary: '+1 Hyper Offense Ascension & +2,000 Score, drains Chrono to 0',
        riskTag: 'ENERGY DRAIN',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          grantAscension(sim, 'asc_hyper_offense', 1);
          addScore(sim, 2000);
          sim.player.chrono = 0;
          sim.player.chronoActive = false;
          syncSimMeta(sim);
          return true;
        },
      }),
      Object.freeze({
        id: 'vent_capacitor',
        label: 'Channel into Thruster Surge',
        effectSummary: '+1 Aegis Surge Ascension (Full Heal, +1 Aegis, +10% Speed)',
        riskTag: 'SURVIVAL',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          grantAscension(sim, 'asc_aegis_surge', 1);
          syncSimMeta(sim);
          return true;
        },
      }),
    ]),
  }),

  Object.freeze({
    id: 'anom_architect_archive',
    title: 'ARCHITECT DATA MONOLITH',
    speaker: SPEAKERS.BOSS,
    transmission: 'Unencrypted Architect schematic spire. Download tactical indices or detonate its core for raw power.',
    choices: Object.freeze([
      Object.freeze({
        id: 'hack_archive',
        label: 'Extract Apex Blueprints',
        effectSummary: '+3 Rerolls, +2 Banishes, +1,500 Score',
        riskTag: 'CONTROL',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          addRerolls(sim, 3);
          addBanishes(sim, 2);
          addScore(sim, 1500);
          syncSimMeta(sim);
          return true;
        },
      }),
      Object.freeze({
        id: 'overload_monolith',
        label: 'Detonate Monolith Core',
        effectSummary: '+1 Singularity Score & +1 Quantum Overclock Ascensions, -1 Hull (min 1)',
        riskTag: 'HIGH RISK',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          grantAscension(sim, 'asc_singularity_score', 1);
          grantAscension(sim, 'asc_quantum_overclock', 1);
          sim.player.hp = Math.max(1, (sim.player.hp || 1) - 1);
          syncSimMeta(sim);
          return true;
        },
      }),
    ]),
  }),

  Object.freeze({
    id: 'anom_void_merchant',
    title: 'NULL-SPACE BROKER SIGNAL',
    speaker: SPEAKERS.ORACLE,
    transmission: 'Ghost frequency hailing on encrypted band. Offering peak offensive harmonics for permanent hull mass.',
    choices: Object.freeze([
      Object.freeze({
        id: 'trade_hull_for_power',
        label: 'Barter Structural Plating',
        effectSummary: '-1 Max Hull (min 2) -> +2 Hyper Offense Ascensions & +4,000 Score',
        riskTag: 'EXTREME',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          if ((sim.player.maxHp || 1) > 2) {
            sim.player.maxHp -= 1;
            sim.player.hp = Math.min(sim.player.hp, sim.player.maxHp);
            grantAscension(sim, 'asc_hyper_offense', 2);
            addScore(sim, 4000);
          } else {
            grantAscension(sim, 'asc_hyper_offense', 1);
            addScore(sim, 2000);
          }
          syncSimMeta(sim);
          return true;
        },
      }),
      Object.freeze({
        id: 'claim_bounty',
        label: 'Claim Safe Salvage',
        effectSummary: 'Restore +1 Hull, +1 Aegis Shield, +1 Reroll, +1,500 Score',
        riskTag: 'BALANCED',
        apply(sim, _eventsOut) {
          if (!sim || !sim.player) return false;
          sim.player.hp = Math.min(sim.player.maxHp || 5, (sim.player.hp || 1) + 1);
          sim.player.aegisShield = (sim.player.aegisShield || 0) + 1;
          addRerolls(sim, 1);
          addScore(sim, 1500);
          syncSimMeta(sim);
          return true;
        },
      }),
    ]),
  }),
]);

const BIOME_LINES = Object.freeze({
  accretion_rim: 'Accretion Rim perimeter breached. Gravity shear rising — graze fire to fuel Chrono.',
  solar_corona: 'Entering Solar Corona. Watch for magnetar flare lanes cutting across the sector.',
  quantum_lattice: 'Quantum Lattice lock confirmed. Spatial rifts active — expect sudden crossfire vectors.',
  cryo_nebula: 'Cryo Nebula envelope reached. Temporal frost pockets will bend trajectories and tempo.',
  void_singularity: 'Null Horizon breached. Binary collapse imminent — zero margin for error.',
});

const BOSS_SPAWN_LINES = Object.freeze({
  architect: 'INTERLOPER DETECTED. GRAVITY PYLONS ONLINE — PREPARING CONTAINMENT.',
  helios: 'THERMAL IGNITION COMPLETE. BURN INSIDE THE CORONA.',
  chronos: 'YOUR TRAJECTORY WAS CALCULATED THREE SECONDS AGO. PHASE-SHIFTING.',
  leviathan: 'CRYSTALLINE MATRIX ASSEMBLED. SHATTER US AND WE MULTIPLY.',
  sovereign: 'ALL LOOPS CONVERGE HERE. SUBMIT TO THE NULL HORIZON.',
});

const SYNERGY_LINES = Object.freeze({
  syn_prism_annihilator: 'OVERCLOCK AWAKENED: Prism Annihilator online. Arena walls are now our killbox.',
  syn_horizon_cannon: 'OVERCLOCK AWAKENED: Horizon Cannon online. Dragging hostiles straight into oblivion.',
  syn_temporal_supernova: 'OVERCLOCK AWAKENED: Temporal Supernova online. Turn their bullet storm against them.',
  syn_swarm_matrix: 'OVERCLOCK AWAKENED: Swarm Matrix online. Four chained arc-drones locked to perimeter.',
  syn_blink_singularity: 'OVERCLOCK AWAKENED: Blink Singularity online. Every Phase-Dash now detonates spacetime.',
  syn_immortal_chassis: 'OVERCLOCK AWAKENED: Immortal Chassis online. Self-healing Aegis lattice active.',
});

/**
 * Look up a lore entry by ID.
 * @param {string} loreId
 */
export function getLoreById(loreId) {
  return LORE_BY_ID.get(loreId) || null;
}

/**
 * Generate a concise, non-blocking English radio transmission for notable game events.
 * Returns null for routine combat events so the radio strip stays punchy and uncluttered.
 *
 * @param {object} event
 * @param {object} [sim]
 * @returns {{ speaker: object, title: string, text: string, accent: string, ttlTicks: number } | null}
 */
export function getTransmissionForEvent(event, sim) {
  if (!event || !event.type) return null;

  const type = event.type;

  if (type === 'wave_start' && (event.value === 1 || (sim && sim.wave === 1))) {
    return {
      speaker: SPEAKERS.VEX,
      title: 'ACCRETION RIM · DROP-IN',
      text: 'VEX-9 online. Weapons hot — graze enemy fire to charge Chrono-Shift.',
      accent: SPEAKERS.VEX.color,
      ttlTicks: 240,
    };
  }

  if (type === 'biome_shift') {
    const biomeId = event.biomeId || event.id || (sim && sim.biome && sim.biome.id) || 'accretion_rim';
    const loopCount = (event.loopCount || (sim && sim.loopCount) || 1);
    const biomeName = (event.name || (sim && sim.biome && sim.biome.name) || biomeId).toUpperCase();
    const text =
      loopCount >= 2 && biomeId === 'accretion_rim'
        ? `LOOP ${loopCount} ASCENDED. Spacetime density critical — all hostile hulls reinforced.`
        : BIOME_LINES[biomeId] || `Sector transition complete: ${biomeName}.`;
    const speaker = loopCount >= 2 && biomeId === 'accretion_rim' ? SPEAKERS.ORACLE : SPEAKERS.VEX;
    return {
      speaker,
      title: loopCount >= 2 ? `LOOP ${loopCount} · ${biomeName}` : biomeName,
      text,
      accent: event.color || (sim && sim.biome && sim.biome.accent) || speaker.color,
      ttlTicks: 250,
    };
  }

  if (type === 'loop_ascension') {
    const loopCount = event.value || (sim && sim.loopCount) || 2;
    return {
      speaker: SPEAKERS.ORACLE,
      title: `DIMENSIONAL LOOP ${loopCount}`,
      text: `Reality compression at Loop ${loopCount}. Enemy velocity and apex telemetry escalating.`,
      accent: SPEAKERS.ORACLE.color,
      ttlTicks: 260,
    };
  }

  if (type === 'boss_spawn') {
    const bossId =
      event.bossId ||
      (sim && sim.boss && sim.boss.bossId) ||
      (sim && sim.biome && sim.biome.bossId) ||
      'architect';
    const bossName =
      event.name ||
      (sim && sim.boss && sim.boss.name) ||
      (sim && sim.biome && sim.biome.bossName) ||
      'APEX ENTITY';
    return {
      speaker: SPEAKERS.BOSS,
      title: bossName,
      text: BOSS_SPAWN_LINES[bossId] || 'APEX SIGNAL LOCKED. TERMINATION PROTOCOL INITIATED.',
      accent: SPEAKERS.BOSS.color,
      ttlTicks: 280,
    };
  }

  if (type === 'boss_phase') {
    const phase = event.value || (sim && sim.boss && sim.boss.phase) || 2;
    const isFinal = phase >= 3;
    return {
      speaker: isFinal ? SPEAKERS.BOSS : SPEAKERS.ORACLE,
      title: isFinal ? 'APEX OVERDRIVE · PHASE III' : `PHASE ${phase} ESCALATION`,
      text: isFinal
        ? 'CORE CONTAINMENT SHATTERED — FULL KINETIC SATURATION ENGAGED.'
        : 'Apex chassis shifting attack geometry. Stay mobile and exploit graze windows.',
      accent: isFinal ? SPEAKERS.BOSS.color : '#ffae33',
      ttlTicks: 210,
    };
  }

  if (type === 'boss_kill') {
    return {
      speaker: SPEAKERS.VEX,
      title: 'APEX NEUTRALIZED',
      text: 'Apex signature flatlined. Rift gateway stabilizing for next sector jump.',
      accent: '#5cff9d',
      ttlTicks: 220,
    };
  }

  if (type === 'synergy_unlock') {
    const synId = event.id;
    return {
      speaker: SPEAKERS.VEX,
      title: 'OVERCLOCK SYNERGY',
      text: SYNERGY_LINES[synId] || 'Overclock evolution online. Weapon output surging beyond spec.',
      accent: event.color || '#fff066',
      ttlTicks: 260,
    };
  }

  if (type === 'upgrade_pick' && typeof event.id === 'string') {
    if (event.id.startsWith('syn_')) {
      return {
        speaker: SPEAKERS.VEX,
        title: 'OVERCLOCK SYNERGY',
        text: SYNERGY_LINES[event.id] || 'Overclock evolution online. Weapon output surging beyond spec.',
        accent: event.color || '#fff066',
        ttlTicks: 260,
      };
    }
    if (event.id.startsWith('pact_')) {
      return {
        speaker: SPEAKERS.ORACLE,
        title: 'VOID PACT SEALED',
        text: 'Safety limiters purged. High-risk telemetry locked in for remainder of run.',
        accent: '#ff3366',
        ttlTicks: 240,
      };
    }
  }

  if (type === 'anomaly_offer') {
    return {
      speaker: SPEAKERS.ORACLE,
      title: 'SECTOR ANOMALY',
      text: 'Uncharted rift signal blocking warp lane. Select tactical response.',
      accent: SPEAKERS.ORACLE.color,
      ttlTicks: 210,
    };
  }

  if (type === 'anomaly_resolve') {
    return {
      speaker: SPEAKERS.ORACLE,
      title: 'ANOMALY RESOLVED',
      text: 'Rift telemetry recalibrated. Warp corridor cleared for deployment.',
      accent: SPEAKERS.ORACLE.color,
      ttlTicks: 180,
    };
  }

  return null;
}

/**
 * Deterministically select a Sector Anomaly Dilemma for the current wave,
 * prioritizing unseen anomalies before cycling cleanly across long marathon runs.
 *
 * @param {{ int?: Function, next?: Function }} prng
 * @param {number} waveNum
 * @param {string[] | Set<string>} [seenIds=[]]
 */
export function rollAnomalyEvent(prng, waveNum, seenIds = []) {
  const seenSet = new Set();
  let lastSeenId = null;
  if (seenIds instanceof Set) {
    for (const id of seenIds) {
      seenSet.add(id);
      lastSeenId = id;
    }
  } else if (Array.isArray(seenIds)) {
    for (let i = 0; i < seenIds.length; i++) {
      seenSet.add(seenIds[i]);
      lastSeenId = seenIds[i];
    }
  }

  let candidates = [];
  for (let i = 0; i < ANOMALY_EVENTS.length; i++) {
    if (!seenSet.has(ANOMALY_EVENTS[i].id)) {
      candidates.push(ANOMALY_EVENTS[i]);
    }
  }

  if (candidates.length === 0) {
    // All 8 anomalies seen in marathon run: cycle cleanly, avoiding immediate back-to-back repeat
    for (let i = 0; i < ANOMALY_EVENTS.length; i++) {
      if (ANOMALY_EVENTS[i].id !== lastSeenId) {
        candidates.push(ANOMALY_EVENTS[i]);
      }
    }
  }
  if (candidates.length === 0) {
    candidates = ANOMALY_EVENTS.slice();
  }

  let idx = 0;
  if (prng && typeof prng.int === 'function') {
    idx = prng.int(0, candidates.length - 1);
  } else if (prng && typeof prng.next === 'function') {
    idx = Math.floor(prng.next() * candidates.length) % candidates.length;
  } else {
    idx = Math.max(0, Math.floor(Number(waveNum) || 0)) % candidates.length;
  }

  return candidates[idx];
}

/**
 * Evaluate current simulation state and tick events to determine newly unlocked Lore Codex IDs.
 * Pure & deterministic: returns an array of newly unlocked `loreId` strings (not already in `sim.unlockedLoreIds`).
 *
 * @param {object} sim
 * @param {Array<object>} [events=[]]
 * @returns {string[]}
 */
export function checkLoreUnlocks(sim, events = []) {
  const unlocked = new Set();
  if (sim && sim.unlockedLoreIds) {
    if (sim.unlockedLoreIds instanceof Set) {
      for (const id of sim.unlockedLoreIds) unlocked.add(id);
    } else if (Array.isArray(sim.unlockedLoreIds)) {
      for (let i = 0; i < sim.unlockedLoreIds.length; i++) {
        unlocked.add(sim.unlockedLoreIds[i]);
      }
    }
  }

  const evList = Array.isArray(events) ? events : [];
  const triggers = new Set();

  // Inspect simulation state
  if (sim) {
    if (sim.biome && sim.biome.id) {
      triggers.add(`biome:${sim.biome.id}`);
    } else if (typeof sim.biomeIndex === 'number' && BIOMES[sim.biomeIndex]) {
      triggers.add(`biome:${BIOMES[sim.biomeIndex].id}`);
    }

    if (sim.boss) {
      const bossId = sim.boss.bossId || (sim.biome && sim.biome.bossId);
      if (bossId) triggers.add(`boss:${bossId}`);
    }

    const player = sim.player;
    const synergies =
      player && Array.isArray(player.synergies)
        ? player.synergies
        : Array.isArray(sim.activeSynergies)
          ? sim.activeSynergies
          : [];
    for (let i = 0; i < synergies.length; i++) {
      triggers.add(`synergy:${synergies[i]}`);
    }

    const pacts =
      player && Array.isArray(player.pacts)
        ? player.pacts
        : Array.isArray(sim.activePacts)
          ? sim.activePacts
          : [];
    if (pacts.length > 0) {
      triggers.add('pact:any');
    }

    if (getTotalAscensionLevel(player) > 0 || (sim.ascensionLevel || 0) > 0) {
      triggers.add('ascension:any');
    }

    if ((sim.loopCount || 1) >= 2 || (sim.wave || 0) >= 16) {
      triggers.add('loop:2');
    }

    if (
      (Array.isArray(sim.resolvedAnomalies) && sim.resolvedAnomalies.length > 0) ||
      (Array.isArray(sim.seenAnomalyIds) && sim.seenAnomalyIds.length > 0)
    ) {
      triggers.add('anomaly:any');
    }
  }

  // Inspect tick events
  for (let i = 0; i < evList.length; i++) {
    const ev = evList[i];
    if (!ev || !ev.type) continue;

    if (ev.type === 'biome_shift') {
      const bId = ev.biomeId || ev.id;
      if (bId) triggers.add(`biome:${bId}`);
    } else if (ev.type === 'boss_spawn' || ev.type === 'boss_kill') {
      const bossId = ev.bossId || (sim && sim.boss && sim.boss.bossId) || (sim && sim.biome && sim.biome.bossId);
      if (bossId) triggers.add(`boss:${bossId}`);
    } else if (ev.type === 'synergy_unlock' && ev.id) {
      triggers.add(`synergy:${ev.id}`);
    } else if (ev.type === 'upgrade_pick' && typeof ev.id === 'string') {
      if (ev.id.startsWith('syn_')) triggers.add(`synergy:${ev.id}`);
      if (ev.id.startsWith('pact_')) triggers.add('pact:any');
      if (ev.id.startsWith('asc_')) triggers.add('ascension:any');
    } else if (ev.type === 'anomaly_resolve') {
      triggers.add('anomaly:any');
    } else if (ev.type === 'loop_ascension') {
      triggers.add('loop:2');
    }
  }

  const newlyUnlocked = [];
  for (let i = 0; i < LORE_CODEX.length; i++) {
    const entry = LORE_CODEX[i];
    if (!unlocked.has(entry.id) && triggers.has(entry.triggerKey)) {
      newlyUnlocked.push(entry.id);
    }
  }

  return newlyUnlocked;
}
