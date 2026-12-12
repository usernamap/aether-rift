import {
  REPLAY_VERSION,
  REPLAY_VERSION_V1,
  TICK_RATE,
  DRAFT_ACTION_KINDS,
} from './constants.js';
import { computeStateHash } from './prng.js';

const REPLAY_PREFIX_V1 = 'AR1.';
const REPLAY_PREFIX_V2 = 'AR2.';
export const MAX_REPLAY_CODE_CHARS = 600 * 1024;
const MAX_REPLAY_FRAMES = 60 * 60 * 60; // 216,000 ticks (1 hour at 60 Hz)
const MAX_DRAFT_ACTIONS = 4096;
const MAX_DRAFT_ACTION_INDEX = 15;
const MIN_BINARY_BYTES = 14; // header(7) + actionCount(1) + totalFrames(1) + runCount(1) + checksum(4)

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

const KIND_STRING_TO_INT = Object.freeze({
  pick: DRAFT_ACTION_KINDS.PICK,
  PICK: DRAFT_ACTION_KINDS.PICK,
  reroll: DRAFT_ACTION_KINDS.REROLL,
  REROLL: DRAFT_ACTION_KINDS.REROLL,
  banish: DRAFT_ACTION_KINDS.BANISH,
  BANISH: DRAFT_ACTION_KINDS.BANISH,
  anomaly: DRAFT_ACTION_KINDS.ANOMALY,
  ANOMALY: DRAFT_ACTION_KINDS.ANOMALY,
});

const KIND_INT_TO_LABEL = Object.freeze(['PICK', 'REROLL', 'BANISH', 'ANOMALY']);

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_DECODE = new Uint8Array(128);
B64URL_DECODE.fill(255);
for (let i = 0; i < B64URL_ALPHABET.length; i += 1) {
  B64URL_DECODE[B64URL_ALPHABET.charCodeAt(i)] = i;
}

const DEFAULT_AIM_BYTE = 128; // dequantizes cleanly to 0 rad

/**
 * Quantizes an angle in radians to an integer byte in [0, 255].
 * Exact parity with simulation input quantization.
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
 * Exact parity with simulation input dequantization.
 * @param {number} b
 * @returns {number}
 */
export function dequantizeByteToAngle(b) {
  const byte =
    typeof b === 'number' && Number.isFinite(b) ? (((Math.trunc(b) % 256) + 256) % 256) : 0;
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

function normalizeDraftActionKind(rawKind) {
  if (typeof rawKind === 'number' && Number.isInteger(rawKind) && rawKind >= 0 && rawKind <= 3) {
    return rawKind;
  }
  if (typeof rawKind === 'string') {
    const mapped = KIND_STRING_TO_INT[rawKind] ?? KIND_STRING_TO_INT[rawKind.toLowerCase()];
    if (mapped !== undefined) {
      return mapped;
    }
  }
  throw new Error(`Invalid draft action kind in replay payload: ${String(rawKind)}`);
}

function normalizeDraftActionEntry(entry) {
  let tick;
  let kind;
  let index;

  if (Array.isArray(entry)) {
    if (entry.length === 2) {
      tick = entry[0];
      kind = DRAFT_ACTION_KINDS.PICK;
      index = entry[1];
    } else if (entry.length >= 3) {
      tick = entry[0];
      kind = normalizeDraftActionKind(entry[1]);
      index = entry[2];
    } else {
      throw new Error('Invalid draft action tuple in replay payload');
    }
  } else if (entry && typeof entry === 'object') {
    tick = entry.tick;
    kind = entry.kind === undefined ? DRAFT_ACTION_KINDS.PICK : normalizeDraftActionKind(entry.kind);
    if (entry.index !== undefined) {
      index = entry.index;
    } else if (entry.choiceIndex !== undefined) {
      index = entry.choiceIndex;
    } else if (kind === DRAFT_ACTION_KINDS.REROLL) {
      index = 0;
    } else {
      index = undefined;
    }
  } else {
    throw new Error('Invalid draft action entry in replay payload');
  }

  if (!Number.isInteger(tick) || tick < 0 || tick > MAX_REPLAY_FRAMES) {
    throw new Error(`Invalid draft action tick in replay payload: ${String(tick)}`);
  }
  if (kind === DRAFT_ACTION_KINDS.REROLL && (index === undefined || index === null)) {
    index = 0;
  }
  if (!Number.isInteger(index) || index < 0 || index > MAX_DRAFT_ACTION_INDEX) {
    throw new Error(`Invalid draft action index in replay payload: ${String(index)}`);
  }

  return {
    tick: tick >>> 0,
    kind: kind & 0x03,
    index: index & 0x0f,
  };
}

function normalizeUpgradeEntryToDraftAction(entry) {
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
  if (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex > MAX_DRAFT_ACTION_INDEX) {
    throw new Error(`Invalid upgrade choiceIndex in replay payload: ${String(choiceIndex)}`);
  }
  return {
    tick: tick >>> 0,
    kind: DRAFT_ACTION_KINDS.PICK,
    index: choiceIndex & 0x0f,
  };
}

function extractUpgradeChoicesFromDraftActions(draftActions) {
  const out = [];
  for (let i = 0; i < draftActions.length; i += 1) {
    const a = draftActions[i];
    if (a.kind === DRAFT_ACTION_KINDS.PICK) {
      out.push([a.tick, a.index]);
    }
  }
  return out;
}

function picksMatchUpgradeList(draftActions, upgradeActions) {
  let pickCount = 0;
  for (let i = 0; i < draftActions.length; i += 1) {
    const a = draftActions[i];
    if (a.kind !== DRAFT_ACTION_KINDS.PICK) continue;
    if (pickCount >= upgradeActions.length) return false;
    const u = upgradeActions[pickCount];
    if (a.tick !== u.tick || a.index !== u.index) return false;
    pickCount += 1;
  }
  return pickCount === upgradeActions.length;
}

function extractPayloadDraftActions(payload) {
  const upgradeDesc = Object.getOwnPropertyDescriptor(payload, 'upgradeChoices');
  const hasExplicitUpgradeData = Boolean(
    upgradeDesc && Object.prototype.hasOwnProperty.call(upgradeDesc, 'value') && upgradeDesc.value !== undefined
  );
  const hasDraftActions = payload.draftActions !== undefined;

  let normalizedUpgrades = null;
  if (hasExplicitUpgradeData) {
    if (!Array.isArray(payload.upgradeChoices)) {
      throw new Error('Replay upgradeChoices must be an array');
    }
    if (payload.upgradeChoices.length > MAX_DRAFT_ACTIONS) {
      throw new Error(`Replay exceeds maximum upgrade choices (${MAX_DRAFT_ACTIONS})`);
    }
    normalizedUpgrades = payload.upgradeChoices.map(normalizeUpgradeEntryToDraftAction);
  }

  let normalizedDraft = null;
  if (hasDraftActions) {
    if (!Array.isArray(payload.draftActions)) {
      throw new Error('Replay draftActions must be an array');
    }
    if (payload.draftActions.length > MAX_DRAFT_ACTIONS) {
      throw new Error(`Replay exceeds maximum draft actions (${MAX_DRAFT_ACTIONS})`);
    }
    normalizedDraft = payload.draftActions.map(normalizeDraftActionEntry);
  }

  if (normalizedUpgrades !== null && normalizedDraft !== null) {
    // Honor explicit caller overrides like `{ ...recorder.exportPayload(), upgradeChoices: [...] }`
    return picksMatchUpgradeList(normalizedDraft, normalizedUpgrades)
      ? normalizedDraft
      : normalizedUpgrades;
  }
  if (normalizedDraft !== null) {
    return normalizedDraft;
  }
  if (normalizedUpgrades !== null) {
    return normalizedUpgrades;
  }
  return [];
}

function attachUpgradeChoicesGetter(obj, draftActions) {
  Object.defineProperty(obj, 'upgradeChoices', {
    enumerable: false,
    configurable: true,
    get() {
      return extractUpgradeChoicesFromDraftActions(draftActions);
    },
  });
  return obj;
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
 * Encodes a replay payload into a compact, integrity-checked `AR2.<base64url>` string
 * (or `AR1.<base64url>` when `payload.version === 1` is explicitly requested).
 *
 * AR2 binary layout (big-endian fixed fields, unsigned LEB128 varints):
 * - Header: `version` (u8 = 2), `seed` (u32 BE), `difficulty` (u8), `mode` (u8)
 * - Draft Actions: `actionCount` (varuint), repeated `[tick (varuint), packed ((kind << 4) | index) (u8)]`
 *   where `kind` is `0=PICK, 1=REROLL, 2=BANISH, 3=ANOMALY`, `index` is `0..15`, bits 7..6 = 0.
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
 *   draftActions?: Array<{ tick: number, kind?: number | string, index?: number } | [number, number] | [number, number | string, number]>,
 *   upgradeChoices?: Array<[number, number] | { tick: number, choiceIndex?: number, index?: number }>
 * }} payload
 * @returns {string}
 */
export function encodeReplay(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Replay payload must be an object');
  }

  const version = payload.version === undefined ? REPLAY_VERSION : payload.version;
  if (version !== REPLAY_VERSION && version !== REPLAY_VERSION_V1) {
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

  const draftActions = extractPayloadDraftActions(payload);
  if (version === REPLAY_VERSION_V1) {
    for (let i = 0; i < draftActions.length; i += 1) {
      if (draftActions[i].kind !== DRAFT_ACTION_KINDS.PICK) {
        throw new Error(
          `AR1. v1 replay format only supports PICK upgrade actions (found ${KIND_INT_TO_LABEL[draftActions[i].kind]})`
        );
      }
    }
  }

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

  // Draft actions (AR2) or upgrade choices (AR1)
  writeVarUint(bytes, draftActions.length);
  if (version === REPLAY_VERSION_V1) {
    for (let i = 0; i < draftActions.length; i += 1) {
      writeVarUint(bytes, draftActions[i].tick);
      bytes.push(draftActions[i].index & 0x0f);
    }
  } else {
    for (let i = 0; i < draftActions.length; i += 1) {
      const a = draftActions[i];
      writeVarUint(bytes, a.tick);
      bytes.push(((a.kind & 0x03) << 4) | (a.index & 0x0f));
    }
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

  const prefix = version === REPLAY_VERSION_V1 ? REPLAY_PREFIX_V1 : REPLAY_PREFIX_V2;
  const encoded = prefix + encodeBase64Url(full);
  if (encoded.length > MAX_REPLAY_CODE_CHARS) {
    throw new Error(`Encoded replay exceeds maximum allowed length (${MAX_REPLAY_CODE_CHARS})`);
  }
  return encoded;
}

/**
 * Decodes and strictly validates both `AR2.<base64url>` (v2) and `AR1.<base64url>` (v1) replay strings.
 * Throws a descriptive Error on any malformed, truncated, out-of-bounds, or tampered input.
 * @param {string} code
 * @returns {{
 *   version: number,
 *   seed: number,
 *   difficulty: string,
 *   mode: string,
 *   frames: number[],
 *   draftActions: Array<{ tick: number, kind: number, index: number }>,
 *   readonly upgradeChoices: Array<[number, number]>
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

  let expectedVersion;
  let body;
  if (trimmed.startsWith(REPLAY_PREFIX_V2)) {
    expectedVersion = REPLAY_VERSION;
    body = trimmed.slice(REPLAY_PREFIX_V2.length);
  } else if (trimmed.startsWith(REPLAY_PREFIX_V1)) {
    expectedVersion = REPLAY_VERSION_V1;
    body = trimmed.slice(REPLAY_PREFIX_V1.length);
  } else {
    throw new Error(
      `Invalid replay prefix: expected "${REPLAY_PREFIX_V2}" or "${REPLAY_PREFIX_V1}"`
    );
  }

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
  if (version !== expectedVersion) {
    throw new Error(
      `Replay version mismatch: prefix expects v${expectedVersion}, payload has v${version}`
    );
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

  const actionCount = readVarUint(bytes, cursor, payloadEnd);
  if (actionCount > MAX_DRAFT_ACTIONS) {
    throw new Error(`Replay draft action count out of bounds: ${actionCount}`);
  }
  const draftActions = new Array(actionCount);
  if (version === REPLAY_VERSION_V1) {
    for (let i = 0; i < actionCount; i += 1) {
      const tick = readVarUint(bytes, cursor, payloadEnd);
      if (tick > MAX_REPLAY_FRAMES) {
        throw new Error(`Replay upgrade tick out of bounds: ${tick}`);
      }
      if (cursor.offset >= payloadEnd) {
        throw new Error('Unexpected end of replay payload while reading upgrade choiceIndex');
      }
      const choiceIndex = bytes[cursor.offset++];
      if (choiceIndex > MAX_DRAFT_ACTION_INDEX) {
        throw new Error(`Replay upgrade choiceIndex out of bounds: ${choiceIndex}`);
      }
      draftActions[i] = {
        tick,
        kind: DRAFT_ACTION_KINDS.PICK,
        index: choiceIndex,
      };
    }
  } else {
    for (let i = 0; i < actionCount; i += 1) {
      const tick = readVarUint(bytes, cursor, payloadEnd);
      if (tick > MAX_REPLAY_FRAMES) {
        throw new Error(`Replay draft action tick out of bounds: ${tick}`);
      }
      if (cursor.offset >= payloadEnd) {
        throw new Error('Unexpected end of replay payload while reading draft action byte');
      }
      const packed = bytes[cursor.offset++];
      if ((packed & 0xc0) !== 0) {
        throw new Error(`Invalid reserved bits in replay draft action byte: ${packed}`);
      }
      const kind = (packed >>> 4) & 0x03;
      const index = packed & 0x0f;
      draftActions[i] = { tick, kind, index };
    }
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

  const result = {
    version,
    seed,
    difficulty,
    mode,
    frames,
    draftActions,
  };
  return attachUpgradeChoicesGetter(result, draftActions);
}

/**
 * Records per-tick packed inputs and draft/upgrade/anomaly actions during live play.
 */
export class ReplayRecorder {
  constructor({ seed = 1337, difficulty = 'standard', mode = 'arcade', version = REPLAY_VERSION } = {}) {
    this.version = version === REPLAY_VERSION_V1 ? REPLAY_VERSION_V1 : REPLAY_VERSION;
    this.seed = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 1337;
    this.difficulty = DIFFICULTY_TO_BYTE[difficulty] !== undefined ? difficulty : 'standard';
    this.mode = MODE_TO_BYTE[mode] !== undefined ? mode : 'arcade';
    this.frames = [];
    this.draftActions = [];
  }

  get upgradeChoices() {
    return extractUpgradeChoicesFromDraftActions(this.draftActions);
  }

  recordTick(input) {
    const word =
      typeof input === 'number' && Number.isFinite(input)
        ? Math.trunc(input) & 0x7fff
        : packInput(input);
    this.frames.push(word);
    return word;
  }

  recordDraftAction(tick, kind, index = 0) {
    const t = Number.isFinite(tick) ? Math.max(0, Math.trunc(tick)) >>> 0 : 0;
    const k = normalizeDraftActionKind(kind);
    const rawIdx = k === DRAFT_ACTION_KINDS.REROLL && (index === undefined || index === null) ? 0 : index;
    const idx = Number.isFinite(rawIdx)
      ? Math.max(0, Math.min(MAX_DRAFT_ACTION_INDEX, Math.trunc(rawIdx)))
      : 0;
    const entry = { tick: t, kind: k, index: idx };
    this.draftActions.push(entry);
    return entry;
  }

  recordUpgrade(tick, choiceIndex) {
    return this.recordDraftAction(tick, DRAFT_ACTION_KINDS.PICK, choiceIndex);
  }

  exportPayload() {
    const draftActions = this.draftActions.map((a) => ({
      tick: a.tick,
      kind: a.kind,
      index: a.index,
    }));
    const payload = {
      version: this.version,
      seed: this.seed,
      difficulty: this.difficulty,
      mode: this.mode,
      frames: this.frames.slice(),
      draftActions,
    };
    return attachUpgradeChoicesGetter(payload, draftActions);
  }

  toCode() {
    return encodeReplay(this.exportPayload());
  }

  getFrameCount() {
    return this.frames.length;
  }
}

/**
 * Plays back a decoded `AR2.` or `AR1.` replay deterministically tick by tick.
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
    this.draftActions = extractPayloadDraftActions(source);
    this.upgradeChoices = extractUpgradeChoicesFromDraftActions(this.draftActions);

    this._actionsByTick = new Map();
    this._upgradesByTick = new Map();
    this._consumedByTick = new Map();

    for (let i = 0; i < this.draftActions.length; i += 1) {
      const action = this.draftActions[i];
      let list = this._actionsByTick.get(action.tick);
      if (!list) {
        list = [];
        this._actionsByTick.set(action.tick, list);
      }
      list.push(action);
      if (action.kind === DRAFT_ACTION_KINDS.PICK && !this._upgradesByTick.has(action.tick)) {
        this._upgradesByTick.set(action.tick, action.index);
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

  getDraftActionsForTick(tick) {
    if (!Number.isInteger(tick) || tick < 0) {
      return [];
    }
    const list = this._actionsByTick.get(tick);
    return list ? list.map((a) => ({ tick: a.tick, kind: a.kind, index: a.index })) : [];
  }

  consumeDraftActionForTick(tick) {
    if (!Number.isInteger(tick) || tick < 0) {
      return null;
    }
    const list = this._actionsByTick.get(tick);
    if (!list || list.length === 0) {
      return null;
    }
    const cursor = this._consumedByTick.get(tick) || 0;
    if (cursor >= list.length) {
      return null;
    }
    this._consumedByTick.set(tick, cursor + 1);
    return list[cursor];
  }

  resetCursor() {
    this._consumedByTick.clear();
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

function isInteractiveDraftStatus(status) {
  return status === 'upgrade_draft' || status === 'anomaly_event';
}

function applyRecordedDraftAction(sim, action, engine, eventsOut) {
  const { chooseUpgrade, rerollUpgradeDraft, banishUpgradeChoice, chooseAnomaly } = engine;
  const kindLabel = KIND_INT_TO_LABEL[action.kind] || String(action.kind);

  if (sim.status === 'anomaly_event') {
    if (action.kind !== DRAFT_ACTION_KINDS.ANOMALY) {
      return {
        ok: false,
        error: `Expected ANOMALY action while in anomaly_event at tick ${sim.tick}, got ${kindLabel}`,
      };
    }
    if (typeof chooseAnomaly !== 'function') {
      return {
        ok: false,
        error: `Engine missing chooseAnomaly required for ANOMALY action at tick ${sim.tick}`,
      };
    }
    const applied = chooseAnomaly(sim, action.index, eventsOut);
    if (!applied) {
      return {
        ok: false,
        error: `chooseAnomaly rejected choice ${action.index} at tick ${sim.tick}`,
      };
    }
    return { ok: true, error: null };
  }

  if (sim.status === 'upgrade_draft') {
    if (action.kind === DRAFT_ACTION_KINDS.PICK) {
      const applied = chooseUpgrade(sim, action.index, eventsOut);
      if (!applied) {
        return {
          ok: false,
          error: `chooseUpgrade rejected choice ${action.index} at tick ${sim.tick}`,
        };
      }
      return { ok: true, error: null };
    }
    if (action.kind === DRAFT_ACTION_KINDS.REROLL) {
      if (typeof rerollUpgradeDraft !== 'function') {
        return {
          ok: false,
          error: `Engine missing rerollUpgradeDraft required for REROLL action at tick ${sim.tick}`,
        };
      }
      const applied = rerollUpgradeDraft(sim, eventsOut);
      if (!applied) {
        return {
          ok: false,
          error: `rerollUpgradeDraft rejected at tick ${sim.tick}`,
        };
      }
      return { ok: true, error: null };
    }
    if (action.kind === DRAFT_ACTION_KINDS.BANISH) {
      if (typeof banishUpgradeChoice !== 'function') {
        return {
          ok: false,
          error: `Engine missing banishUpgradeChoice required for BANISH action at tick ${sim.tick}`,
        };
      }
      const applied = banishUpgradeChoice(sim, action.index, eventsOut);
      if (!applied) {
        return {
          ok: false,
          error: `banishUpgradeChoice rejected choice ${action.index} at tick ${sim.tick}`,
        };
      }
      return { ok: true, error: null };
    }
    return {
      ok: false,
      error: `Unexpected ${kindLabel} action while in upgrade_draft at tick ${sim.tick}`,
    };
  }

  return {
    ok: false,
    error: `Cannot apply ${kindLabel} action at tick ${sim.tick} during status "${String(sim.status)}"`,
  };
}

function drainDraftActionsAtCurrentTick(sim, consumeAction, engine, eventsOut) {
  let guard = 0;
  while (isInteractiveDraftStatus(sim.status)) {
    const action = consumeAction(sim.tick);
    if (action === null || action === undefined) {
      return { ok: true, error: null };
    }
    const res = applyRecordedDraftAction(sim, action, engine, eventsOut);
    if (!res.ok) {
      return res;
    }
    guard += 1;
    if (guard > MAX_DRAFT_ACTIONS) {
      return {
        ok: false,
        error: `Exceeded maximum draft actions on tick ${sim.tick}`,
      };
    }
  }
  return { ok: true, error: null };
}

/**
 * Advances a replay-driven simulation by one strict deterministic tick.
 * Shared verifier/player rules:
 * - Applies exact recorded draft actions (`PICK`, `REROLL`, `BANISH`, `ANOMALY`) at `sim.tick`,
 *   supporting multiple sequential actions on the same draft tick (e.g. ANOMALY -> REROLL -> PICK).
 * - Requires every invoked engine handler to return truthy.
 * - Requires each stepped frame while `sim.status === 'playing'` to advance `sim.tick` by 1.
 * - Rejects trailing frames after `sim.status === 'game_over'` or stuck draft/anomaly states.
 *
 * @param {any} sim
 * @param {ReplayPlayer} player
 * @param {{
 *   stepSimulation: (sim: any, input: { buttons: number, aimByte: number, aimAngle: number }, eventsOut?: any[]) => any,
 *   chooseUpgrade: (sim: any, choiceIndex: number, eventsOut?: any[]) => boolean,
 *   rerollUpgradeDraft?: (sim: any, eventsOut?: any[]) => boolean,
 *   banishUpgradeChoice?: (sim: any, choiceIndex: number, eventsOut?: any[]) => boolean,
 *   chooseAnomaly?: (sim: any, choiceIndex: number, eventsOut?: any[]) => boolean
 * }} engine
 * @param {{
 *   eventsOut?: any[],
 *   consumeDraftAction?: (tick: number) => { tick: number, kind: number, index: number } | null,
 *   consumeUpgrade?: (tick: number) => number | null
 * }} [options]
 * @returns {{ ok: boolean, stepped: boolean, finished: boolean, error: string | null }}
 */
export function stepReplayTick(sim, player, engine, options = {}) {
  const { stepSimulation } = engine;
  const eventsOut = Array.isArray(options.eventsOut) ? options.eventsOut : [];

  let consumeAction;
  if (typeof options.consumeDraftAction === 'function') {
    consumeAction = options.consumeDraftAction;
  } else if (typeof options.consumeUpgrade === 'function') {
    consumeAction = (tick) => {
      const idx = options.consumeUpgrade(tick);
      return idx === null || idx === undefined
        ? null
        : { tick, kind: DRAFT_ACTION_KINDS.PICK, index: idx };
    };
  } else {
    consumeAction = (tick) => player.consumeDraftActionForTick(tick);
  }

  eventsOut.length = 0;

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

  if (isInteractiveDraftStatus(sim.status)) {
    const preDrain = drainDraftActionsAtCurrentTick(sim, consumeAction, engine, eventsOut);
    if (!preDrain.ok) {
      return {
        ok: false,
        stepped: false,
        finished: true,
        error: preDrain.error,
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

    if (isInteractiveDraftStatus(sim.status)) {
      if (!player.isFinished(sim.tick)) {
        return {
          ok: false,
          stepped: false,
          finished: true,
          error: `Stuck in ${sim.status} at tick ${sim.tick} with trailing frame(s) and no matching draft action`,
        };
      }
      return { ok: true, stepped: false, finished: true, error: null };
    }

    if (sim.status !== 'playing') {
      return {
        ok: false,
        stepped: false,
        finished: true,
        error: `Simulation remained in status "${String(sim.status)}" after draft actions at tick ${sim.tick}`,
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

  stepSimulation(sim, input, eventsOut);

  if (sim.tick !== tickBefore + 1) {
    return {
      ok: false,
      stepped: false,
      finished: true,
      error: `Input frame at tick ${tickBefore} did not advance sim.tick by 1 (got ${sim.tick})`,
    };
  }

  if (isInteractiveDraftStatus(sim.status)) {
    const postDrain = drainDraftActionsAtCurrentTick(sim, consumeAction, engine, eventsOut);
    if (!postDrain.ok) {
      return {
        ok: false,
        stepped: true,
        finished: true,
        error: postDrain.error,
      };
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
 * Headlessly replays a serialized `AR2.` or `AR1.` replay string against the simulation engine
 * and returns the strict deterministic verification summary.
 *
 * @param {string} code
 * @param {{
 *   createSimulation: (opts: { seed: number, difficulty: string, mode: string }) => any,
 *   stepSimulation: (sim: any, input: { buttons: number, aimByte: number, aimAngle: number }, eventsOut?: any[]) => any,
 *   chooseUpgrade: (sim: any, choiceIndex: number, eventsOut?: any[]) => boolean,
 *   rerollUpgradeDraft?: (sim: any, eventsOut?: any[]) => boolean,
 *   banishUpgradeChoice?: (sim: any, choiceIndex: number, eventsOut?: any[]) => boolean,
 *   chooseAnomaly?: (sim: any, choiceIndex: number, eventsOut?: any[]) => boolean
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

  const {
    createSimulation,
    stepSimulation,
    chooseUpgrade,
    rerollUpgradeDraft,
    banishUpgradeChoice,
    chooseAnomaly,
  } = engine;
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

  const actionQueues = new Map();
  let remainingActions = 0;
  for (let i = 0; i < player.draftActions.length; i += 1) {
    const action = player.draftActions[i];
    let queue = actionQueues.get(action.tick);
    if (!queue) {
      queue = [];
      actionQueues.set(action.tick, queue);
    }
    queue.push(action);
    remainingActions += 1;
  }

  function consumeDraftActionAtTick(tick) {
    const queue = actionQueues.get(tick);
    if (!queue || queue.length === 0) {
      return null;
    }
    remainingActions -= 1;
    return queue.shift();
  }

  const stepEngine = {
    stepSimulation,
    chooseUpgrade,
    rerollUpgradeDraft,
    banishUpgradeChoice,
    chooseAnomaly,
  };

  const totalTicks = player.totalTicks();
  const events = [];
  let valid = true;
  let error = null;

  if (totalTicks === 0) {
    if (isInteractiveDraftStatus(sim.status)) {
      const drainRes = drainDraftActionsAtCurrentTick(
        sim,
        consumeDraftActionAtTick,
        stepEngine,
        events
      );
      if (!drainRes.ok) {
        valid = false;
        error = drainRes.error;
      }
    }
  } else {
    for (let i = 0; i < totalTicks; i += 1) {
      const stepRes = stepReplayTick(sim, player, stepEngine, {
        eventsOut: events,
        consumeDraftAction: consumeDraftActionAtTick,
      });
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

  if (valid && remainingActions > 0) {
    const unconsumedTicks = [];
    for (const [tick, queue] of actionQueues.entries()) {
      for (let k = 0; k < queue.length; k += 1) {
        unconsumedTicks.push(tick);
      }
    }
    unconsumedTicks.sort((a, b) => a - b);
    valid = false;
    error = `Unconsumed draft/upgrade action(s) for tick(s) that never entered draft/anomaly: ${unconsumedTicks.join(', ')}`;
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
