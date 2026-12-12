import { DIFFICULTIES } from './constants.js';
import { MAX_REPLAY_CODE_CHARS } from './replay.js';

export const STORAGE_KEYS = Object.freeze({
  LEADERBOARD: 'aether_rift_leaderboard_v1',
  SETTINGS: 'aether_rift_settings_v1',
  LORE_CODEX: 'aether_rift_codex_v2',
});

export const DEFAULT_SETTINGS = Object.freeze({
  muted: false,
  volume: 0.65,
  reducedMotion: false,
  showTelemetry: false,
  difficulty: 'standard',
  agentMode: false,
  aiOverlay: true,
});

const MAX_LEADERBOARD_RECORDS = 25;
const MAX_LORE_CODEX_ENTRIES = 128;
const ALLOWED_MODES = new Set(['arcade', 'daily', 'custom', 'endless']);
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f<>'"`\\]/g;
const SAFE_HASH_RE = /^[0-9a-fA-F]{1,16}$/;
const SAFE_REPLAY_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_LORE_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function safeGetItem(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const raw = storage.getItem(key);
    return typeof raw === 'string' ? raw : null;
  } catch {
    return null;
  }
}

function safeSetItem(storage, key, value) {
  if (!storage || typeof storage.setItem !== 'function') {
    return false;
  }
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeParseJson(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sanitizeText(value, maxLen) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(UNSAFE_TEXT_RE, '').trim().slice(0, maxLen);
}

function sanitizeNonNegInt(value, fallback = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value));
}

function sanitizeDifficulty(value, fallback = DEFAULT_SETTINGS.difficulty) {
  if (typeof value === 'string' && hasOwn(DIFFICULTIES, value)) {
    return value;
  }
  return fallback;
}

function sanitizeMode(value, fallback = 'arcade') {
  if (typeof value === 'string' && ALLOWED_MODES.has(value)) {
    return value;
  }
  return fallback;
}

function sanitizeReplayCode(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_REPLAY_CODE_CHARS ||
    !SAFE_REPLAY_RE.test(trimmed)
  ) {
    return '';
  }
  return trimmed;
}

function sanitizeStateHash(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  return SAFE_HASH_RE.test(trimmed) ? trimmed.toLowerCase() : '';
}

function sanitizeRunRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  if (typeof raw.score !== 'number' || !Number.isFinite(raw.score) || raw.score < 0) {
    return null;
  }

  const score = Math.floor(raw.score);
  const wave = sanitizeNonNegInt(raw.wave, 1);
  const kills = sanitizeNonNegInt(raw.kills, 0);
  const maxCombo = sanitizeNonNegInt(raw.maxCombo, 0);
  const difficulty = sanitizeDifficulty(raw.difficulty, 'standard');
  const mode = sanitizeMode(raw.mode, 'arcade');
  const seed =
    typeof raw.seed === 'number' && Number.isFinite(raw.seed) ? Math.trunc(raw.seed) >>> 0 : 0;
  const stateHash = sanitizeStateHash(raw.stateHash);
  const replayCode = sanitizeReplayCode(raw.replayCode);
  const dateIso = sanitizeText(raw.dateIso, 40);
  const rawId = sanitizeText(raw.id, 64);
  const id = rawId || `run_${seed}_${score}_${wave}_${kills}_${stateHash || '0'}`;

  return {
    id,
    dateIso,
    score,
    wave,
    kills,
    maxCombo,
    difficulty,
    mode,
    seed,
    stateHash,
    replayCode,
  };
}

function compareRunRecords(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  if (b.wave !== a.wave) return b.wave - a.wave;
  if (b.kills !== a.kills) return b.kills - a.kills;
  if (b.maxCombo !== a.maxCombo) return b.maxCombo - a.maxCombo;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function sanitizeLoreId(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const cleaned = sanitizeText(value, 64);
  return SAFE_LORE_ID_RE.test(cleaned) ? cleaned : '';
}

function sanitizeLoreIds(raw) {
  const source = raw instanceof Set ? Array.from(raw) : raw;
  if (!Array.isArray(source)) {
    return null;
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < source.length && out.length < MAX_LORE_CODEX_ENTRIES; i += 1) {
    const id = sanitizeLoreId(source[i]);
    if (id.length > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function sanitizeSettings(raw, base = DEFAULT_SETTINGS) {
  const next = {
    muted: base.muted,
    volume: base.volume,
    reducedMotion: base.reducedMotion,
    showTelemetry: base.showTelemetry,
    difficulty: base.difficulty,
    agentMode: base.agentMode,
    aiOverlay: base.aiOverlay,
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return next;
  }

  if (typeof raw.muted === 'boolean') {
    next.muted = raw.muted;
  }
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) {
    next.volume = Math.max(0, Math.min(1, raw.volume));
  }
  if (typeof raw.reducedMotion === 'boolean') {
    next.reducedMotion = raw.reducedMotion;
  }
  if (typeof raw.showTelemetry === 'boolean') {
    next.showTelemetry = raw.showTelemetry;
  }
  if (typeof raw.difficulty === 'string') {
    next.difficulty = sanitizeDifficulty(raw.difficulty, next.difficulty);
  }
  if (typeof raw.agentMode === 'boolean') {
    next.agentMode = raw.agentMode;
  }
  if (typeof raw.aiOverlay === 'boolean') {
    next.aiOverlay = raw.aiOverlay;
  }

  return next;
}

/**
 * Loads, validates, and sorts the top 25 leaderboard run records by score descending.
 * Gracefully falls back to `[]` if storage is unavailable or JSON is corrupt.
 * @param {Storage | null | undefined} storage
 * @returns {Array<{
 *   id: string,
 *   dateIso: string,
 *   score: number,
 *   wave: number,
 *   kills: number,
 *   maxCombo: number,
 *   difficulty: string,
 *   mode: string,
 *   seed: number,
 *   stateHash: string,
 *   replayCode: string
 * }>}
 */
export function loadLeaderboard(storage) {
  const parsed = safeParseJson(safeGetItem(storage, STORAGE_KEYS.LEADERBOARD));
  if (!Array.isArray(parsed)) {
    return [];
  }

  const deduped = new Map();
  for (let i = 0; i < parsed.length; i += 1) {
    const clean = sanitizeRunRecord(parsed[i]);
    if (clean !== null) {
      const existing = deduped.get(clean.id);
      if (!existing || compareRunRecords(clean, existing) < 0) {
        deduped.set(clean.id, clean);
      }
    }
  }

  return Array.from(deduped.values()).sort(compareRunRecords).slice(0, MAX_LEADERBOARD_RECORDS);
}

/**
 * Validates, merges, sorts (score desc, max 25), and persists a run record.
 * Falls back gracefully under quota errors or missing storage.
 * @param {Storage | null | undefined} storage
 * @param {Record<string, unknown>} record
 * @returns {Array<ReturnType<typeof loadLeaderboard>[number]>}
 */
export function saveRunRecord(storage, record) {
  const current = loadLeaderboard(storage);
  const clean = sanitizeRunRecord(record);
  if (clean === null) {
    return current;
  }

  const byId = new Map();
  for (let i = 0; i < current.length; i += 1) {
    byId.set(current[i].id, current[i]);
  }
  byId.set(clean.id, clean);

  const next = Array.from(byId.values()).sort(compareRunRecords).slice(0, MAX_LEADERBOARD_RECORDS);

  if (!safeSetItem(storage, STORAGE_KEYS.LEADERBOARD, JSON.stringify(next))) {
    // Under tight storage quotas, strip older replayCode payloads from lowest-ranked entries first
    const trimmed = next.map((entry) => ({ ...entry }));
    for (let i = trimmed.length - 1; i >= 0; i -= 1) {
      if (trimmed[i].id === clean.id || trimmed[i].replayCode.length === 0) {
        continue;
      }
      trimmed[i].replayCode = '';
      if (safeSetItem(storage, STORAGE_KEYS.LEADERBOARD, JSON.stringify(trimmed))) {
        return trimmed;
      }
    }
    const withoutNewReplay = trimmed.map((entry) =>
      entry.id === clean.id ? { ...entry, replayCode: '' } : entry
    );
    if (safeSetItem(storage, STORAGE_KEYS.LEADERBOARD, JSON.stringify(withoutNewReplay))) {
      return withoutNewReplay;
    }
  }

  return next;
}

/**
 * Loads persisted user settings merged with `DEFAULT_SETTINGS`.
 * @param {Storage | null | undefined} storage
 * @returns {{ muted: boolean, volume: number, reducedMotion: boolean, showTelemetry: boolean, difficulty: string, agentMode: boolean, aiOverlay: boolean }}
 */
export function loadSettings(storage) {
  const parsed = safeParseJson(safeGetItem(storage, STORAGE_KEYS.SETTINGS));
  return sanitizeSettings(parsed, DEFAULT_SETTINGS);
}

/**
 * Merges a partial settings patch into current settings, sanitizes, persists, and returns it.
 * @param {Storage | null | undefined} storage
 * @param {Record<string, unknown>} partial
 * @returns {{ muted: boolean, volume: number, reducedMotion: boolean, showTelemetry: boolean, difficulty: string, agentMode: boolean, aiOverlay: boolean }}
 */
export function saveSettings(storage, partial) {
  const current = loadSettings(storage);
  const merged = sanitizeSettings(partial, current);
  safeSetItem(storage, STORAGE_KEYS.SETTINGS, JSON.stringify(merged));
  return merged;
}

/**
 * Loads and sanitizes the persisted deduplicated array of unlocked Lore Codex IDs.
 * Gracefully falls back to `[]` if storage is unavailable or JSON is corrupt.
 * @param {Storage | null | undefined} storage
 * @returns {string[]}
 */
export function loadLoreCodex(storage) {
  const parsed = safeParseJson(safeGetItem(storage, STORAGE_KEYS.LORE_CODEX));
  const clean = sanitizeLoreIds(parsed);
  return clean !== null ? clean : [];
}

/**
 * Sanitizes, deduplicates, persists, and returns the array of unlocked Lore Codex IDs.
 * Gracefully handles storage errors or invalid inputs without throwing.
 * @param {Storage | null | undefined} storage
 * @param {string[] | Set<string>} idsArray
 * @returns {string[]}
 */
export function saveLoreCodex(storage, idsArray) {
  const clean = sanitizeLoreIds(idsArray);
  if (clean === null) {
    return loadLoreCodex(storage);
  }
  safeSetItem(storage, STORAGE_KEYS.LORE_CODEX, JSON.stringify(clean));
  return clean;
}
