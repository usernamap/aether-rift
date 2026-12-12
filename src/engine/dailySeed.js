import { hashStringToSeed } from './prng.js';

const DEFAULT_CUSTOM_SEED = 1337;
const MAX_CUSTOM_SEED_LEN = 64;
const MAX_UINT32 = 0xffffffff;
const DECIMAL_UINT32_RE = /^\d{1,10}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

function resolveUtcDate(date) {
  if (date instanceof Date) {
    return Number.isNaN(date.getTime()) ? new Date() : date;
  }
  if (typeof date === 'number' || typeof date === 'string') {
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
}

/**
 * Returns the UTC calendar day string in `YYYY-MM-DD` format.
 * @param {Date | number | string} [date]
 * @returns {string}
 */
export function getDailySeedString(date = new Date()) {
  const d = resolveUtcDate(date);
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Computes the deterministic unsigned 32-bit daily seed for a UTC date.
 * @param {Date | number | string} [date]
 * @returns {number}
 */
export function getDailySeedUint32(date = new Date()) {
  return hashStringToSeed(`AETHER-DAILY-${getDailySeedString(date)}`) >>> 0;
}

/**
 * Parses a custom user-provided seed (numeric string, number, free-form text, or empty fallback)
 * into a deterministic unsigned 32-bit seed and display label.
 * @param {unknown} raw
 * @returns {{ seedUint32: number, label: string }}
 */
export function parseCustomSeed(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const seedUint32 = Math.trunc(raw) >>> 0;
    return { seedUint32, label: String(seedUint32) };
  }

  if (typeof raw !== 'string') {
    return { seedUint32: DEFAULT_CUSTOM_SEED, label: String(DEFAULT_CUSTOM_SEED) };
  }

  const cleaned = raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, MAX_CUSTOM_SEED_LEN);
  if (cleaned.length === 0) {
    return { seedUint32: DEFAULT_CUSTOM_SEED, label: String(DEFAULT_CUSTOM_SEED) };
  }

  if (DECIMAL_UINT32_RE.test(cleaned)) {
    const numeric = Number(cleaned);
    if (numeric >= 0 && numeric <= MAX_UINT32) {
      const seedUint32 = numeric >>> 0;
      return { seedUint32, label: String(seedUint32) };
    }
  }

  const seedUint32 = hashStringToSeed(cleaned) >>> 0;
  return { seedUint32, label: cleaned };
}
