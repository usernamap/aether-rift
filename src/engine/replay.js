import { REPLAY_VERSION, TICK_RATE } from './constants.js';
import { computeStateHash } from './prng.js';

const REPLAY_PREFIX = 'AR1.';
export const MAX_REPLAY_CODE_CHARS = 600 * 1024;
const MAX_REPLAY_FRAMES = 60 * 60 * 60; // 216,000 ticks (1 hour at 60 Hz)
const MAX_UPGRADE_CHOICES = 4096;
const MAX_UPGRADE_CHOICE_INDEX = 15;
const MIN_BINARY_BYTES = 14; // header(7) + upgradeCount(1) + totalFrames(1) + runCount(1) + checksum(4)

const DIFFICULTY_TO_BYTE = Object.freeze({
  standard: 0,
  hardcore: 1,
});
const BYTE_TO_DIFFICULTY = Object.freeze(['standard', 'hardcore']);

const MODE_TO_BYTE = Object.freeze({
  arcade: 0,
  daily: 1,
  custom: 2,
  endless: 3,
});
const BYTE_TO_MODE = Object.freeze(['arcade', 'daily', 'custom', 'endless']);

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_DECODE = new Uint8Array(128);
B64URL_DECODE.fill(255);
for (let i = 0; i < B64URL_ALPHABET.length; i += 1) {
  B64URL_DECODE[B64URL_ALPHABET.charCodeAt(i)] = i;
}

const DEFAULT_AIM_BYTE = 128; // dequantizes cleanly to 0 rad

/**
 * Quantizes an angle in radians to an integer byte in [0, 255].
 * Exact parity with SA-2 simulation input quantization.
 * @param {number} rad
 * @returns {number}
 */
export function quantizeAngleToByte(rad) {
  if (typeof rad !== 'number' || !Number.isFinite(rad)) {
    return DEFAULT_AIM_BYTE;
  }
  return ((Math.round(((rad + Math.PI) / (Math.PI * 2)) * 256) % 256) + 256) % 256;
}

/**
 * Converts a quantized aim byte in [0, 255] back to radians in [-Math.PI, Math.PI).
 * Exact parity with SA-2 simulation input dequantization.
 * @param {number} b
 * @returns {number}
 */
export function dequantizeByteToAngle(b) {
  const byte = typeof b === 'number' && Number.isFinite(b) ? (((Math.trunc(b) % 256) + 256) % 256) : 0;
  return (byte / 256) * Math.PI * 2 - Math.PI;
}

/**
 * Packs an input frame into a 15-bit value stored in an unsigned 16-bit integer:
 * bits [14..8] = buttons & 0x7F, bits [7..0] = aimByte & 0xFF (bit 15 reserved for RLE flag).
 * @param {{ buttons?: number, aimByte?: number, aimAngle?: number } | null | undefined} input
 * @returns {number}
 */
export function packInput(input) {
  if (!input || typeof input !== 'object') {
    return DEFAULT_AIM_BYTE;
  }
  const buttons =
    typeof input.buttons === 'number' && Number.isFinite(input.buttons)
      ? Math.trunc(input.buttons) & 0x7f
      : 0;
  let aimByte;
  if (typeof input.aimByte === 'number' && Number.isFinite(input.aimByte)) {
    aimByte = (((Math.trunc(input.aimByte) % 256) + 256) % 256) & 0xff;
  } else if (typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
    aimByte = quantizeAngleToByte(input.aimAngle);
  } else {
    aimByte = DEFAULT_AIM_BYTE;
  }
  return ((buttons & 0x7f) << 8) | (aimByte & 0xff);
}

/**
 * Unpacks a 16-bit packed input word into `{ buttons, aimByte, aimAngle }`.
 * @param {number} word
 * @returns {{ buttons: number, aimByte: number, aimAngle: number }}
 */
export function unpackInput(word) {
  const w = (Number.isFinite(word) ? Math.trunc(word) : 0) & 0x7fff;
  const buttons = (w >>> 8) & 0x7f;
  const aimByte = w & 0xff;
  const aimAngle = dequantizeByteToAngle(aimByte);
  return { buttons, aimByte, aimAngle };
}

function fnv1a32Bytes(bytes, start = 0, end = bytes.length) {
  let hash = 0x811c9dc5;
  for (let i = start; i < end; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function encodeBase64Url(bytes) {
  const len = bytes.length;
  const chunks = [];
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunks.push(
      B64URL_ALPHABET[(n >>> 18) & 0x3f],
      B64URL_ALPHABET[(n >>> 12) & 0x3f],
      B64URL_ALPHABET[(n >>> 6) & 0x3f],
      B64URL_ALPHABET[n & 0x3f]
    );
  }
  const rem = len - i;
  if (rem === 1) {
    const b0 = bytes[i];
    chunks.push(B64URL_ALPHABET[b0 >>> 2], B64URL_ALPHABET[(b0 & 0x03) << 4]);
  } else if (rem === 2) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    chunks.push(
      B64URL_ALPHABET[b0 >>> 2],
      B64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)],
      B64URL_ALPHABET[(b1 & 0x0f) << 2]
    );
  }
  return chunks.join('');
}

function decodeBase64Url(str) {
  const len = str.length;
  if (len === 0) {
    throw new Error('Replay payload body is empty');
  }
  const rem = len & 3;
  if (rem === 1) {
    throw new Error('Invalid Base64URL length in replay code');
  }

  const outLen = Math.floor((len * 3) / 4);
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let i = 0;
  const fullLen = len - rem;

  for (; i < fullLen; i += 4) {
    const code0 = str.charCodeAt(i);
    const code1 = str.charCodeAt(i + 1);
    const code2 = str.charCodeAt(i + 2);
    const code3 = str.charCodeAt(i + 3);
    if ((code0 | code1 | code2 | code3) >= 128) {
      throw new Error('Invalid non-ASCII character in replay code');
    }
    const v0 = B64URL_DECODE[code0];
    const v1 = B64URL_DECODE[code1];
    const v2 = B64URL_DECODE[code2];
    const v3 = B64URL_DECODE[code3];
    if ((v0 | v1 | v2 | v3) === 255) {
      throw new Error('Invalid Base64URL character in replay code');
    }
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outPos++] = (n >>> 16) & 0xff;
    out[outPos++] = (n >>> 8) & 0xff;
    out[outPos++] = n & 0xff;
  }

  if (rem === 2) {
    const code0 = str.charCodeAt(i);
    const code1 = str.charCodeAt(i + 1);
    if ((code0 | code1) >= 128) {
      throw new Error('Invalid non-ASCII character in replay code');
    }
    const v0 = B64URL_DECODE[code0];
    const v1 = B64URL_DECODE[code1];
    if ((v0 | v1) === 255) {
      throw new Error('Invalid Base64URL character in replay code');
    }
    if ((v1 & 0x0f) !== 0) {
      throw new Error('Non-canonical Base64URL trailing bits in replay code');
    }
    out[outPos++] = (v0 << 2) | (v1 >>> 4);
  } else if (rem === 3) {
    const code0 = str.charCodeAt(i);
    const code1 = str.charCodeAt(i + 1);
    const code2 = str.charCodeAt(i + 2);
    if ((code0 | code1 | code2) >= 128) {
      throw new Error('Invalid non-ASCII character in replay code');
    }
    const v0 = B64URL_DECODE[code0];
    const v1 = B64URL_DECODE[code1];
    const v2 = B64URL_DECODE[code2];
    if ((v0 | v1 | v2) === 255) {
      throw new Error('Invalid Base64URL character in replay code');
    }
    if ((v2 & 0x03) !== 0) {
      throw new Error('Non-canonical Base64URL trailing bits in replay code');
    }
    out[outPos++] = (v0 << 2) | (v1 >>> 4);
    out[outPos++] = ((v1 & 0x0f) << 4) | (v2 >>> 2);
  }

  return out;
}

function writeVarUint(out, value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`Invalid unsigned varint value: ${String(value)}`);
  }
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
}

function readVarUint(bytes, cursor, end) {
  let result = 0;
  let shift = 0;
  let byteCount = 0;

  while (true) {
    if (cursor.offset >= end) {
      throw new Error('Unexpected end of replay payload while reading varint');
    }
    const byte = bytes[cursor.offset++];
    byteCount += 1;
    if (byteCount > 5) {
      throw new Error('Varint length overflow in replay payload');
    }
    if (byteCount === 5 && (byte & 0xf0) !== 0) {
      throw new Error('32-bit varint overflow in replay payload');
    }
    if (byteCount > 1 && byte === 0) {
      throw new Error('Non-canonical varint encoding in replay payload');
    }
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      return result >>> 0;
    }
    shift += 7;
  }
}

function normalizeUpgradeEntry(entry) {
  let tick;
  let choiceIndex;
  if (Array.isArray(entry) && entry.length >= 2) {
    tick = entry[0];
    choiceIndex = entry[1];
  } else if (entry && typeof entry === 'object') {
    tick = entry.tick;
    choiceIndex = entry.choiceIndex !== undefined ? entry.choiceIndex : entry.index;
  } else {
    throw new Error('Invalid upgrade choice entry in replay payload');
  }

  if (!Number.isInteger(tick) || tick < 0 || tick > MAX_REPLAY_FRAMES) {
    throw new Error(`Invalid upgrade tick in replay payload: ${String(tick)}`);
  }
  if (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex > MAX_UPGRADE_CHOICE_INDEX) {
    throw new Error(`Invalid upgrade choiceIndex in replay payload: ${String(choiceIndex)}`);
  }
  return [tick >>> 0, choiceIndex & 0x0f];
}

function normalizeFramesInput(frames) {
  if (frames === undefined || frames === null) {
    return [];
  }
  if (!Array.isArray(frames) && !(frames instanceof Uint16Array)) {
    throw new Error('Replay payload frames must be an array or Uint16Array');
  }
  if (frames.length > MAX_REPLAY_FRAMES) {
    throw new Error(`Replay exceeds maximum frame count (${MAX_REPLAY_FRAMES})`);
  }
  const normalized = new Array(frames.length);
  for (let i = 0; i < frames.length; i += 1) {
    const item = frames[i];
    if (typeof item === 'number' && Number.isFinite(item)) {
      normalized[i] = Math.trunc(item) & 0x7fff;
    } else if (item && typeof item === 'object') {
      normalized[i] = packInput(item);
    } else {
      throw new Error(`Invalid input frame at index ${i}`);
    }
  }
  return normalized;
}

/**
 * Encodes a replay payload into a compact, integrity-checked `AR1.<base64url>` string.
 *
 * Binary layout (big-endian fixed fields, unsigned LEB128 varints):
 * - Header: `version` (u8), `seed` (u32 BE), `difficulty` (u8), `mode` (u8)
 * - Upgrades: `upgradeCount` (varuint), repeated `[tick (varuint), choiceIndex (u8)]`
 * - RLE Frames: `totalFrames` (varuint), `runCount` (varuint), repeated:
 *   - Single frame: `hi` (bit7=0, bits6..0=buttons), `lo` (aimByte)
 *   - Multi-frame run (>=2): `hi` (bit7=1, bits6..0=buttons), `lo` (aimByte), `varuint(runLen - 2)`
 * - Trailer: 4-byte FNV-1a 32-bit BE checksum computed over all preceding payload bytes.
 *
 * @param {{
 *   version?: number,
 *   seed: number,
 *   difficulty?: string,
 *   mode?: string,
 *   frames: Array<number | { buttons?: number, aimByte?: number, aimAngle?: number }> | Uint16Array,
 *   upgradeChoices?: Array<[number, number] | { tick: number, choiceIndex?: number, index?: number }>
 * }} payload
 * @returns {string}
 */
export function encodeReplay(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Replay payload must be an object');
  }

  const version = payload.version === undefined ? REPLAY_VERSION : payload.version;
  if (version !== REPLAY_VERSION) {
    throw new Error(`Unsupported replay version: ${String(version)}`);
  }

  if (typeof payload.seed !== 'number' || !Number.isFinite(payload.seed)) {
    throw new Error('Replay seed must be a finite number');
  }
  const seed = Math.trunc(payload.seed) >>> 0;

  const difficulty = payload.difficulty === undefined ? 'standard' : payload.difficulty;
  const difficultyByte = DIFFICULTY_TO_BYTE[difficulty];
  if (difficultyByte === undefined) {
    throw new Error(`Unsupported replay difficulty: ${String(difficulty)}`);
  }

  const mode = payload.mode === undefined ? 'arcade' : payload.mode;
  const modeByte = MODE_TO_BYTE[mode];
  if (modeByte === undefined) {
    throw new Error(`Unsupported replay mode: ${String(mode)}`);
  }

  const rawUpgrades = payload.upgradeChoices === undefined ? [] : payload.upgradeChoices;
  if (!Array.isArray(rawUpgrades)) {
    throw new Error('Replay upgradeChoices must be an array');
  }
  if (rawUpgrades.length > MAX_UPGRADE_CHOICES) {
    throw new Error(`Replay exceeds maximum upgrade choices (${MAX_UPGRADE_CHOICES})`);
  }
  const upgrades = rawUpgrades.map(normalizeUpgradeEntry);
  const frames = normalizeFramesInput(payload.frames);

  // Build RLE runs of consecutive identical 15-bit packed input words
  const runs = [];
  for (let i = 0; i < frames.length; ) {
    const word = frames[i];
    let runLen = 1;
    while (i + runLen < frames.length && frames[i + runLen] === word) {
      runLen += 1;
    }
    runs.push([word, runLen]);
    i += runLen;
  }

  const bytes = [];
  // Header
  bytes.push(version & 0xff);
  bytes.push((seed >>> 24) & 0xff, (seed >>> 16) & 0xff, (seed >>> 8) & 0xff, seed & 0xff);
  bytes.push(difficultyByte & 0xff);
  bytes.push(modeByte & 0xff);

  // Upgrade choices
  writeVarUint(bytes, upgrades.length);
  for (let i = 0; i < upgrades.length; i += 1) {
    writeVarUint(bytes, upgrades[i][0]);
    bytes.push(upgrades[i][1] & 0xff);
  }

  // RLE frames
  writeVarUint(bytes, frames.length);
  writeVarUint(bytes, runs.length);
  for (let i = 0; i < runs.length; i += 1) {
    const word = runs[i][0];
    const runLen = runs[i][1];
    const hi = (word >>> 8) & 0x7f;
    const lo = word & 0xff;
    if (runLen === 1) {
      bytes.push(hi, lo);
    } else {
      bytes.push(hi | 0x80, lo);
      writeVarUint(bytes, runLen - 2);
    }
  }

  const payloadLen = bytes.length;
  const full = new Uint8Array(payloadLen + 4);
  for (let i = 0; i < payloadLen; i += 1) {
    full[i] = bytes[i];
  }

  const checksum = fnv1a32Bytes(full, 0, payloadLen);
  full[payloadLen] = (checksum >>> 24) & 0xff;
  full[payloadLen + 1] = (checksum >>> 16) & 0xff;
  full[payloadLen + 2] = (checksum >>> 8) & 0xff;
  full[payloadLen + 3] = checksum & 0xff;

  const encoded = REPLAY_PREFIX + encodeBase64Url(full);
  if (encoded.length > MAX_REPLAY_CODE_CHARS) {
    throw new Error(`Encoded replay exceeds maximum allowed length (${MAX_REPLAY_CODE_CHARS})`);
  }
  return encoded;
}

/**
 * Decodes and strictly validates an `AR1.<base64url>` replay string.
 * Throws a descriptive Error on any malformed, truncated, out-of-bounds, or tampered input.
 * @param {string} code
 * @returns {{
 *   version: number,
 *   seed: number,
 *   difficulty: string,
 *   mode: string,
 *   frames: number[],
 *   upgradeChoices: Array<[number, number]>
 * }}
 */
export function decodeReplay(code) {
  if (typeof code !== 'string') {
    throw new Error('Replay code must be a string');
  }
  const trimmed = code.trim();
  if (trimmed.length === 0) {
    throw new Error('Replay code is empty');
  }
  if (trimmed.length > MAX_REPLAY_CODE_CHARS) {
    throw new Error(`Replay code exceeds maximum allowed length (${MAX_REPLAY_CODE_CHARS})`);
  }
  if (!trimmed.startsWith(REPLAY_PREFIX)) {
    throw new Error(`Invalid replay prefix: expected "${REPLAY_PREFIX}"`);
  }

  const body = trimmed.slice(REPLAY_PREFIX.length);
  const bytes = decodeBase64Url(body);
  if (bytes.length < MIN_BINARY_BYTES) {
    throw new Error('Replay payload is truncated');
  }

  const payloadEnd = bytes.length - 4;
  const expectedChecksum =
    ((bytes[payloadEnd] << 24) |
      (bytes[payloadEnd + 1] << 16) |
      (bytes[payloadEnd + 2] << 8) |
      bytes[payloadEnd + 3]) >>>
    0;
  const actualChecksum = fnv1a32Bytes(bytes, 0, payloadEnd);
  if (actualChecksum !== expectedChecksum) {
    throw new Error('Replay integrity checksum mismatch (corrupted or tampered code)');
  }

  const cursor = { offset: 0 };

  const version = bytes[cursor.offset++];
  if (version !== REPLAY_VERSION) {
    throw new Error(`Unsupported replay version: ${version}`);
  }

  const seed =
    ((bytes[cursor.offset] << 24) |
      (bytes[cursor.offset + 1] << 16) |
      (bytes[cursor.offset + 2] << 8) |
      bytes[cursor.offset + 3]) >>>
    0;
  cursor.offset += 4;

  const difficultyByte = bytes[cursor.offset++];
  if (difficultyByte >= BYTE_TO_DIFFICULTY.length) {
    throw new Error(`Unsupported replay difficulty byte: ${difficultyByte}`);
  }
  const difficulty = BYTE_TO_DIFFICULTY[difficultyByte];

  const modeByte = bytes[cursor.offset++];
  if (modeByte >= BYTE_TO_MODE.length) {
    throw new Error(`Unsupported replay mode byte: ${modeByte}`);
  }
  const mode = BYTE_TO_MODE[modeByte];

  const upgradeCount = readVarUint(bytes, cursor, payloadEnd);
  if (upgradeCount > MAX_UPGRADE_CHOICES) {
    throw new Error(`Replay upgrade choice count out of bounds: ${upgradeCount}`);
  }
  const upgradeChoices = new Array(upgradeCount);
  for (let i = 0; i < upgradeCount; i += 1) {
    const tick = readVarUint(bytes, cursor, payloadEnd);
    if (tick > MAX_REPLAY_FRAMES) {
      throw new Error(`Replay upgrade tick out of bounds: ${tick}`);
    }
    if (cursor.offset >= payloadEnd) {
      throw new Error('Unexpected end of replay payload while reading upgrade choiceIndex');
    }
    const choiceIndex = bytes[cursor.offset++];
    if (choiceIndex > MAX_UPGRADE_CHOICE_INDEX) {
      throw new Error(`Replay upgrade choiceIndex out of bounds: ${choiceIndex}`);
    }
    upgradeChoices[i] = [tick, choiceIndex];
  }

  const totalFrames = readVarUint(bytes, cursor, payloadEnd);
  if (totalFrames > MAX_REPLAY_FRAMES) {
    throw new Error(`Replay frame count out of bounds: ${totalFrames}`);
  }
  const runCount = readVarUint(bytes, cursor, payloadEnd);
  if (runCount > totalFrames) {
    throw new Error(`Replay RLE run count (${runCount}) exceeds totalFrames (${totalFrames})`);
  }

  const frames = new Array(totalFrames);
  let writePos = 0;
  for (let r = 0; r < runCount; r += 1) {
    if (cursor.offset + 2 > payloadEnd) {
      throw new Error('Unexpected end of replay payload while reading RLE frame entry');
    }
    const hi = bytes[cursor.offset++];
    const lo = bytes[cursor.offset++];
    const isRun = (hi & 0x80) !== 0;
    const word = ((hi & 0x7f) << 8) | lo;
    const runLen = isRun ? readVarUint(bytes, cursor, payloadEnd) + 2 : 1;
    if (runLen < 1 || writePos + runLen > totalFrames) {
      throw new Error('Replay RLE frame expansion exceeds declared totalFrames');
    }
    for (let k = 0; k < runLen; k += 1) {
      frames[writePos++] = word;
    }
  }

  if (writePos !== totalFrames) {
    throw new Error(`Replay RLE frame count mismatch: decoded ${writePos}, expected ${totalFrames}`);
  }
  if (cursor.offset !== payloadEnd) {
    throw new Error('Unexpected trailing bytes in replay payload');
  }

  return {
    version,
    seed,
    difficulty,
    mode,
    frames,
    upgradeChoices,
  };
}

/**
 * Records per-tick packed inputs and upgrade selections during live play.
 */
export class ReplayRecorder {
  constructor({ seed = 1337, difficulty = 'standard', mode = 'arcade' } = {}) {
    this.version = REPLAY_VERSION;
    this.seed = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 1337;
    this.difficulty = DIFFICULTY_TO_BYTE[difficulty] !== undefined ? difficulty : 'standard';
    this.mode = MODE_TO_BYTE[mode] !== undefined ? mode : 'arcade';
    this.frames = [];
    this.upgradeChoices = [];
  }

  recordTick(input) {
    const word =
      typeof input === 'number' && Number.isFinite(input)
        ? Math.trunc(input) & 0x7fff
        : packInput(input);
    this.frames.push(word);
    return word;
  }

  recordUpgrade(tick, choiceIndex) {
    const t = Number.isFinite(tick) ? Math.max(0, Math.trunc(tick)) >>> 0 : 0;
    const idx =
      Number.isFinite(choiceIndex)
        ? Math.max(0, Math.min(MAX_UPGRADE_CHOICE_INDEX, Math.trunc(choiceIndex)))
        : 0;
    this.upgradeChoices.push([t, idx]);
  }

  exportPayload() {
    return {
      version: this.version,
      seed: this.seed,
      difficulty: this.difficulty,
      mode: this.mode,
      frames: this.frames.slice(),
      upgradeChoices: this.upgradeChoices.map(([tick, choiceIndex]) => [tick, choiceIndex]),
    };
  }

  toCode() {
    return encodeReplay(this.exportPayload());
  }

  getFrameCount() {
    return this.frames.length;
  }
}

/**
 * Plays back a decoded replay deterministically tick by tick.
 */
export class ReplayPlayer {
  constructor(decoded) {
    const source = typeof decoded === 'string' ? decodeReplay(decoded) : decoded;
    if (!source || typeof source !== 'object') {
      throw new Error('ReplayPlayer requires a decoded replay object');
    }
    this.version = source.version === undefined ? REPLAY_VERSION : source.version;
    this.seed = Number.isFinite(source.seed) ? Math.trunc(source.seed) >>> 0 : 0;
    this.difficulty = source.difficulty || 'standard';
    this.mode = source.mode || 'arcade';
    this.frames = normalizeFramesInput(source.frames);
    this.upgradeChoices = Array.isArray(source.upgradeChoices)
      ? source.upgradeChoices.map(normalizeUpgradeEntry)
      : [];
    this._upgradesByTick = new Map();
    for (let i = 0; i < this.upgradeChoices.length; i += 1) {
      const [tick, choiceIndex] = this.upgradeChoices[i];
      if (!this._upgradesByTick.has(tick)) {
        this._upgradesByTick.set(tick, choiceIndex);
      }
    }
  }

  getInputForTick(tick) {
    if (!Number.isInteger(tick) || tick < 0 || tick >= this.frames.length) {
      return null;
    }
    return unpackInput(this.frames[tick]);
  }

  getUpgradeForTick(tick) {
    if (!Number.isInteger(tick) || tick < 0) {
      return null;
    }
    return this._upgradesByTick.has(tick) ? this._upgradesByTick.get(tick) : null;
  }

  isFinished(tick) {
    if (!Number.isInteger(tick) || tick < 0) {
      return false;
    }
    return tick >= this.frames.length;
  }

  totalTicks() {
    return this.frames.length;
  }
}

/**
 * Advances a replay-driven simulation by one strict deterministic tick.
 * Shared verifier/player rules:
 * - Only applies an upgrade choice when `sim.status === 'upgrade_draft'` and an exact
 *   recorded choice exists for `sim.tick` (no frame-index fallback).
 * - Requires `chooseUpgrade(sim, choiceIndex, eventsOut)` to return truthy.
 * - Requires each stepped frame while `sim.status === 'playing'` to advance `sim.tick` by 1.
 * - Rejects trailing frames after `sim.status === 'game_over'` or stuck `upgrade_draft`.
 *
 * @param {any} sim
 * @param {ReplayPlayer} player
 * @param {{
 *   stepSimulation: (sim: any, input: { buttons: number, aimByte: number, aimAngle: number }, eventsOut?: any[]) => any,
 *   chooseUpgrade: (sim: any, choiceIndex: number, eventsOut?: any[]) => boolean
 * }} engine
 * @param {{
 *   eventsOut?: any[],
 *   consumeUpgrade?: (tick: number) => number | null
 * }} [options]
 * @returns {{ ok: boolean, stepped: boolean, finished: boolean, error: string | null }}
 */
export function stepReplayTick(sim, player, engine, options = {}) {
  const { stepSimulation, chooseUpgrade } = engine;
  const eventsOut = Array.isArray(options.eventsOut) ? options.eventsOut : [];
  const lookupUpgrade =
    typeof options.consumeUpgrade === 'function'
      ? options.consumeUpgrade
      : (tick) => player.getUpgradeForTick(tick);

  if (sim.status === 'game_over') {
    if (!player.isFinished(sim.tick)) {
      return {
        ok: false,
        stepped: false,
        finished: true,
        error: `Trailing input frame(s) after game_over at tick ${sim.tick}`,
      };
    }
    return { ok: true, stepped: false, finished: true, error: null };
  }

  if (sim.status === 'upgrade_draft') {
    const choiceIndex = lookupUpgrade(sim.tick);
    if (choiceIndex === null) {
      if (!player.isFinished(sim.tick)) {
        return {
          ok: false,
          stepped: false,
          finished: true,
          error: `Stuck in upgrade_draft at tick ${sim.tick} with trailing frame(s) and no matching upgrade choice`,
        };
      }
      return { ok: true, stepped: false, finished: true, error: null };
    }

    eventsOut.length = 0;
    const applied = chooseUpgrade(sim, choiceIndex, eventsOut);
    if (!applied) {
      return {
        ok: false,
        stepped: false,
        finished: true,
        error: `chooseUpgrade rejected choice ${choiceIndex} at tick ${sim.tick}`,
      };
    }

    if (sim.status === 'game_over') {
      if (!player.isFinished(sim.tick)) {
        return {
          ok: false,
          stepped: false,
          finished: true,
          error: `Trailing input frame(s) after game_over at tick ${sim.tick}`,
        };
      }
      return { ok: true, stepped: false, finished: true, error: null };
    }

    if (sim.status !== 'playing') {
      return {
        ok: false,
        stepped: false,
        finished: true,
        error: `Simulation remained in status "${String(sim.status)}" after chooseUpgrade at tick ${sim.tick}`,
      };
    }
  }

  if (player.isFinished(sim.tick)) {
    return { ok: true, stepped: false, finished: true, error: null };
  }

  if (sim.status !== 'playing') {
    return {
      ok: false,
      stepped: false,
      finished: true,
      error: `Unexpected simulation status "${String(sim.status)}" before tick ${sim.tick}`,
    };
  }

  const tickBefore = sim.tick;
  const input = player.getInputForTick(tickBefore);
  if (input === null) {
    return {
      ok: false,
      stepped: false,
      finished: true,
      error: `Missing input frame at tick ${tickBefore}`,
    };
  }

  eventsOut.length = 0;
  stepSimulation(sim, input, eventsOut);

  if (sim.tick !== tickBefore + 1) {
    return {
      ok: false,
      stepped: false,
      finished: true,
      error: `Input frame at tick ${tickBefore} did not advance sim.tick by 1 (got ${sim.tick})`,
    };
  }

  if (sim.status === 'upgrade_draft') {
    const postChoice = lookupUpgrade(sim.tick);
    if (postChoice !== null) {
      eventsOut.length = 0;
      const postApplied = chooseUpgrade(sim, postChoice, eventsOut);
      if (!postApplied) {
        return {
          ok: false,
          stepped: true,
          finished: true,
          error: `chooseUpgrade rejected choice ${postChoice} at tick ${sim.tick}`,
        };
      }
    }
  }

  return {
    ok: true,
    stepped: true,
    finished: player.isFinished(sim.tick),
    error: null,
  };
}

/**
 * Headlessly replays a serialized `AR1.` replay string against the simulation engine
 * and returns the strict deterministic verification summary.
 *
 * @param {string} code
 * @param {{
 *   createSimulation: (opts: { seed: number, difficulty: string, mode: string }) => any,
 *   stepSimulation: (sim: any, input: { buttons: number, aimByte: number, aimAngle: number }, eventsOut?: any[]) => any,
 *   chooseUpgrade: (sim: any, choiceIndex: number, eventsOut?: any[]) => boolean
 * }} engine
 * @param {string | null} [expectedHash]
 * @returns {{
 *   valid: boolean,
 *   finalHash: string,
 *   hashMatched: boolean | null,
 *   score: number,
 *   wave: number,
 *   ticks: number,
 *   kills: number,
 *   maxCombo: number,
 *   grazeCount: number,
 *   status: string,
 *   elapsedMs: number,
 *   error?: string
 * }}
 */
export function verifyReplay(code, engine, expectedHash = null) {
  if (
    !engine ||
    typeof engine.createSimulation !== 'function' ||
    typeof engine.stepSimulation !== 'function' ||
    typeof engine.chooseUpgrade !== 'function'
  ) {
    throw new TypeError(
      'verifyReplay requires { createSimulation, stepSimulation, chooseUpgrade } functions'
    );
  }

  const { createSimulation, stepSimulation, chooseUpgrade } = engine;
  const hasExpectedHash = Boolean(expectedHash);

  let decoded;
  try {
    decoded = decodeReplay(code);
  } catch (err) {
    return {
      valid: false,
      finalHash: '',
      hashMatched: hasExpectedHash ? false : null,
      score: 0,
      wave: 0,
      ticks: 0,
      kills: 0,
      maxCombo: 0,
      grazeCount: 0,
      status: 'invalid',
      elapsedMs: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const player = new ReplayPlayer(decoded);
  const sim = createSimulation({
    seed: decoded.seed,
    difficulty: decoded.difficulty,
    mode: decoded.mode,
  });

  const upgradeQueues = new Map();
  let remainingUpgrades = 0;
  for (let i = 0; i < player.upgradeChoices.length; i += 1) {
    const [tick, choiceIndex] = player.upgradeChoices[i];
    let queue = upgradeQueues.get(tick);
    if (!queue) {
      queue = [];
      upgradeQueues.set(tick, queue);
    }
    queue.push(choiceIndex);
    remainingUpgrades += 1;
  }

  function consumeUpgradeAtTick(tick) {
    const queue = upgradeQueues.get(tick);
    if (!queue || queue.length === 0) {
      return null;
    }
    remainingUpgrades -= 1;
    return queue.shift();
  }

  const totalTicks = player.totalTicks();
  const events = [];
  let valid = true;
  let error = null;

  if (totalTicks === 0) {
    if (sim.status === 'upgrade_draft') {
      const choice = consumeUpgradeAtTick(sim.tick);
      if (choice !== null) {
        events.length = 0;
        if (!chooseUpgrade(sim, choice, events)) {
          valid = false;
          error = `chooseUpgrade rejected choice ${choice} at tick ${sim.tick}`;
        }
      }
    }
  } else {
    for (let i = 0; i < totalTicks; i += 1) {
      const stepRes = stepReplayTick(
        sim,
        player,
        { stepSimulation, chooseUpgrade },
        { eventsOut: events, consumeUpgrade: consumeUpgradeAtTick }
      );
      if (!stepRes.ok) {
        valid = false;
        error = stepRes.error;
        break;
      }
      if (!stepRes.stepped) {
        valid = false;
        error = `Replay stopped prematurely at frame ${i} (sim.tick=${sim.tick})`;
        break;
      }
    }
  }

  if (valid && remainingUpgrades > 0) {
    const unconsumedTicks = [];
    for (const [tick, queue] of upgradeQueues.entries()) {
      for (let k = 0; k < queue.length; k += 1) {
        unconsumedTicks.push(tick);
      }
    }
    unconsumedTicks.sort((a, b) => a - b);
    valid = false;
    error = `Unconsumed upgrade choice(s) for tick(s) that never entered upgrade_draft: ${unconsumedTicks.join(', ')}`;
  }

  const finalHash =
    sim && sim.prng && typeof sim.prng.getState === 'function' && sim.player
      ? computeStateHash(sim)
      : typeof sim?.stateHash === 'string'
        ? sim.stateHash
        : '00000000';

  const hashMatched = hasExpectedHash ? finalHash === expectedHash : null;
  if (hasExpectedHash && !hashMatched) {
    valid = false;
    if (error === null) {
      error = `Replay finalHash mismatch: expected ${String(expectedHash)}, got ${finalHash}`;
    }
  }

  const ticks = Number.isFinite(sim?.tick) ? sim.tick : 0;
  const elapsedMs = Math.round((ticks * 1000) / TICK_RATE);

  const summary = {
    valid,
    finalHash,
    hashMatched,
    score: Number.isFinite(sim?.score) ? sim.score : 0,
    wave: Number.isFinite(sim?.wave) ? sim.wave : 0,
    ticks,
    kills: Number.isFinite(sim?.kills) ? sim.kills : 0,
    maxCombo: Number.isFinite(sim?.player?.maxCombo) ? sim.player.maxCombo : 0,
    grazeCount: Number.isFinite(sim?.player?.grazeCount) ? sim.player.grazeCount : 0,
    status: typeof sim?.status === 'string' ? sim.status : 'unknown',
    elapsedMs,
  };

  if (error !== null) {
    summary.error = error;
  }

  return summary;
}
