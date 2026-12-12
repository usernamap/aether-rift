/**
 * AETHER RIFT — Core Simulation Constants (SSOT)
 * Pure ES module, zero external dependencies, deterministic across Node & browser.
 */

export const ARENA_W = 1280;
export const ARENA_H = 720;

export const TICK_RATE = 60;
export const FIXED_DT = 1 / TICK_RATE;

export const PLAYER_RADIUS = 11;
export const PLAYER_GRAZE_RADIUS = 38;
export const PLAYER_SPEED = 310;

export const DASH_SPEED = 780;
export const DASH_DURATION_TICKS = 11;
export const DASH_COOLDOWN_TICKS = 55;
export const DASH_IFRAMES_TICKS = 16;

export const CHRONO_TIME_SCALE = 0.35;
export const CHRONO_MAX = 100;
export const CHRONO_DRAIN_PER_SEC = 34;
export const CHRONO_GRAZE_GAIN = 9;
export const CHRONO_KILL_GAIN = 6;

export const DIFFICULTIES = Object.freeze({
  standard: Object.freeze({
    id: 'standard',
    label: 'Standard',
    hp: 5,
    bulletSpeedMul: 1.0,
    enemyHpMul: 1.0,
    scoreMul: 1.0,
  }),
  hardcore: Object.freeze({
    id: 'hardcore',
    label: 'Hardcore',
    hp: 3,
    bulletSpeedMul: 1.24,
    enemyHpMul: 1.25,
    scoreMul: 1.5,
  }),
});

export const INPUT_BITS = Object.freeze({
  UP: 1,
  DOWN: 2,
  LEFT: 4,
  RIGHT: 8,
  FIRE: 16,
  DASH: 32,
  CHRONO: 64,
});

export const REPLAY_VERSION_V1 = 1;
export const REPLAY_VERSION = 2;
export const SPATIAL_CELL_SIZE = 64;

export const AI_POSTURES = Object.freeze({
  AGGRESSIVE: 'AGGRESSIVE',
  GRAZE_FARM: 'GRAZE_FARM',
  SURVIVE: 'SURVIVE',
  BOSS_BURST: 'BOSS_BURST',
});

export const DRAFT_ACTION_KINDS = Object.freeze({
  PICK: 0,
  REROLL: 1,
  BANISH: 2,
  ANOMALY: 3,
});
