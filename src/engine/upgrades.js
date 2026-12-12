import { DASH_COOLDOWN_TICKS } from './constants.js';

export const UPGRADE_CATALOG = Object.freeze([
  Object.freeze({
    id: 'forked_plasma',
    name: 'Forked Plasma',
    tag: 'OFFENSE',
    description: 'Adds angled twin plasma streams and accelerates fire cadence at higher stacks.',
    maxStacks: 3,
    accent: '#38f9ff',
  }),
  Object.freeze({
    id: 'gravity_tether',
    name: 'Gravity Tether',
    tag: 'GRAVITY',
    description: 'Player shots curve strongly toward nearby enemies near gravity wells and deal +20% damage.',
    maxStacks: 3,
    accent: '#b56bff',
  }),
  Object.freeze({
    id: 'chrono_leech',
    name: 'Chrono Leech',
    tag: 'CHRONO',
    description: '+50% Chrono charge from grazing and kills, plus slower Chrono-Shift energy drain.',
    maxStacks: 3,
    accent: '#5ce1ff',
  }),
  Object.freeze({
    id: 'grazing_nova',
    name: 'Grazing Nova',
    tag: 'DEFENSE',
    description: 'Every 10 grazes triggers a radial shockwave clearing nearby enemy bullets and blasting foes.',
    maxStacks: 3,
    accent: '#ff66d9',
  }),
  Object.freeze({
    id: 'ricochet_prism',
    name: 'Ricochet Prism',
    tag: 'OFFENSE',
    description: 'Player bullets bounce off arena walls with +25% damage per ricochet (+1 bounce per stack).',
    maxStacks: 3,
    accent: '#ffea5c',
  }),
  Object.freeze({
    id: 'overdrive_drones',
    name: 'Overdrive Drones',
    tag: 'DRONE',
    description: 'Deploys orbital mini-drones firing synchronized plasma bolts at nearby threats.',
    maxStacks: 3,
    accent: '#5cff9d',
  }),
  Object.freeze({
    id: 'phase_capacitor',
    name: 'Phase Capacitor',
    tag: 'MOBILITY',
    description: '-30% Phase-Dash cooldown and leaves a damaging dimensional rift wake along your dash path.',
    maxStacks: 3,
    accent: '#9d7dff',
  }),
  Object.freeze({
    id: 'hull_nanites',
    name: 'Hull Nanites',
    tag: 'SURVIVAL',
    description: '+1 Max Hull Integrity and immediately restores +1 Hull Integrity.',
    maxStacks: 5,
    accent: '#4cffb0',
  }),
]);

export function getUpgradeById(upgradeId) {
  for (let i = 0; i < UPGRADE_CATALOG.length; i++) {
    if (UPGRADE_CATALOG[i].id === upgradeId) {
      return UPGRADE_CATALOG[i];
    }
  }
  return null;
}

export function getUpgradeStacks(player, upgradeId) {
  if (!player || !player.upgrades) return 0;
  const val = player.upgrades[upgradeId];
  return typeof val === 'number' && val > 0 ? val : 0;
}

export function getDashCooldownTicks(player) {
  const stacks = getUpgradeStacks(player, 'phase_capacitor');
  if (stacks <= 0) return DASH_COOLDOWN_TICKS;
  return Math.max(12, Math.round(DASH_COOLDOWN_TICKS * Math.pow(0.7, stacks)));
}

export function getPlayerDamageMultiplier(player) {
  const tetherStacks = getUpgradeStacks(player, 'gravity_tether');
  const forkedStacks = getUpgradeStacks(player, 'forked_plasma');
  const tetherBonus = 1 + 0.2 * tetherStacks;
  const forkedOverclock = forkedStacks >= 3 ? 1.15 : 1.0;
  return tetherBonus * forkedOverclock;
}

export function getChronoGainMultiplier(player) {
  const stacks = getUpgradeStacks(player, 'chrono_leech');
  return 1 + 0.5 * stacks;
}

export function getChronoDrainMultiplier(player) {
  const stacks = getUpgradeStacks(player, 'chrono_leech');
  if (stacks <= 0) return 1.0;
  return Math.pow(0.76, stacks);
}

export function getGrazingNovaThreshold(player) {
  const stacks = getUpgradeStacks(player, 'grazing_nova');
  if (stacks <= 1) return 10;
  return Math.max(6, 10 - (stacks - 1) * 2);
}

export function syncPlayerDrones(player) {
  const desired = Math.min(3, getUpgradeStacks(player, 'overdrive_drones'));
  if (!Array.isArray(player.drones)) {
    player.drones = [];
  }
  if (player.drones.length === desired) return;

  const baseAngle = player.drones.length > 0 ? player.drones[0].angle : 0;
  const nextDrones = [];
  const orbitRadius = 38;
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

export function rollUpgradeChoices(prng, ownedCounts = {}, count = 3) {
  const counts = ownedCounts || {};
  const eligible = [];
  for (let i = 0; i < UPGRADE_CATALOG.length; i++) {
    const u = UPGRADE_CATALOG[i];
    const owned = counts[u.id] || 0;
    if (owned < u.maxStacks) {
      eligible.push(u);
    }
  }

  // Fallback if player maxed nearly everything in deep endless mode
  const pool = eligible.length >= count ? eligible : UPGRADE_CATALOG.slice();
  const desired = Math.min(count, pool.length);

  // Deterministic partial Fisher-Yates shuffle
  for (let i = 0; i < desired; i++) {
    const swapIdx = prng.int(i, pool.length - 1);
    const tmp = pool[i];
    pool[i] = pool[swapIdx];
    pool[swapIdx] = tmp;
  }

  const out = [];
  for (let i = 0; i < desired; i++) {
    const u = pool[i];
    out.push({
      id: u.id,
      name: u.name,
      tag: u.tag,
      description: u.description,
      maxStacks: u.maxStacks,
      accent: u.accent,
      currentStacks: counts[u.id] || 0,
    });
  }
  return out;
}

export function applyUpgrade(player, upgradeId) {
  const def = getUpgradeById(upgradeId);
  if (!def || !player) return false;

  if (!player.upgrades) {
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
  }

  return def;
}
