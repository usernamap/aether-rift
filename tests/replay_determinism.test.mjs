import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ARENA_W,
  ARENA_H,
  INPUT_BITS,
  REPLAY_VERSION,
} from '../src/engine/constants.js';

import { hashStringToSeed, computeStateHash } from '../src/engine/prng.js';
import {
  createSimulation,
  stepSimulation,
  chooseUpgrade,
} from '../src/engine/simulation.js';

import {
  MAX_REPLAY_CODE_CHARS,
  quantizeAngleToByte,
  dequantizeByteToAngle,
  packInput,
  unpackInput,
  ReplayRecorder,
  encodeReplay,
  decodeReplay,
  verifyReplay,
  ReplayPlayer,
} from '../src/engine/replay.js';

import {
  getDailySeedString,
  getDailySeedUint32,
  parseCustomSeed,
} from '../src/engine/dailySeed.js';

import {
  STORAGE_KEYS,
  DEFAULT_SETTINGS,
  loadLeaderboard,
  saveRunRecord,
  loadSettings,
  saveSettings,
} from '../src/engine/storage.js';

function createMockStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

/**
 * Deterministic automated pilot that exercises movement, dodging, spiral/target aiming,
 * firing, Phase-Dash, and Chrono-Shift using only deterministic simulation state.
 */
function computeDeterministicPilotInput(sim) {
  const t = sim.tick;
  const p = sim.player;
  let buttons = INPUT_BITS.FIRE;

  // Dodge nearest incoming enemy bullet or enemy; otherwise patrol elliptical orbit
  let avoidX = 0;
  let avoidY = 0;
  let threatClose = false;

  for (let i = 0; i < sim.bullets.length; i += 1) {
    const b = sim.bullets[i];
    if (b.owner !== 'enemy') continue;
    const dx = p.x - b.x;
    const dy = p.y - b.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < 140 * 140 && d2 > 0.01) {
      const inv = 1 / Math.sqrt(d2);
      avoidX += dx * inv * (140 - Math.sqrt(d2));
      avoidY += dy * inv * (140 - Math.sqrt(d2));
      if (d2 < 52 * 52) threatClose = true;
    }
  }

  for (let i = 0; i < sim.enemies.length; i += 1) {
    const e = sim.enemies[i];
    const dx = p.x - e.x;
    const dy = p.y - e.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < 170 * 170 && d2 > 0.01) {
      const inv = 1 / Math.sqrt(d2);
      avoidX += dx * inv * 100;
      avoidY += dy * inv * 100;
      if (d2 < 65 * 65) threatClose = true;
    }
  }

  // Soft pull toward orbital waypoint so player doesn't get pinned in corners
  const orbitAngle = t * 0.025;
  const targetX = ARENA_W * 0.5 + Math.cos(orbitAngle) * 280;
  const targetY = ARENA_H * 0.5 + Math.sin(orbitAngle * 1.3) * 160;
  const moveX = avoidX + (targetX - p.x) * 0.35;
  const moveY = avoidY + (targetY - p.y) * 0.35;

  if (moveX < -15) buttons |= INPUT_BITS.LEFT;
  else if (moveX > 15) buttons |= INPUT_BITS.RIGHT;
  if (moveY < -15) buttons |= INPUT_BITS.UP;
  else if (moveY > 15) buttons |= INPUT_BITS.DOWN;

  // Periodic Phase-Dash (or emergency dodge)
  if ((threatClose || t % 95 === 20) && p.dashCooldown === 0) {
    buttons |= INPUT_BITS.DASH;
  }

  // Toggle Chrono-Shift in bursts whenever sufficiently charged
  const chronoWindow = (t % 180) < 40;
  if ((chronoWindow && p.chrono >= 25) || (p.chronoActive && p.chrono > 10 && (t % 180) < 55)) {
    buttons |= INPUT_BITS.CHRONO;
  }

  // Aim at boss or nearest enemy, falling back to smooth spiral sweep
  let aimAngle = ((t * 0.11) % (Math.PI * 2)) - Math.PI;
  if (sim.boss && sim.boss.hp > 0) {
    aimAngle = Math.atan2(sim.boss.y - p.y, sim.boss.x - p.x);
  } else if (sim.enemies.length > 0) {
    let best = sim.enemies[0];
    let bestD2 = Infinity;
    for (let i = 0; i < sim.enemies.length; i += 1) {
      const e = sim.enemies[i];
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = e;
      }
    }
    aimAngle = Math.atan2(best.y - p.y, best.x - p.x);
  }

  const aimByte = quantizeAngleToByte(aimAngle);
  return {
    buttons,
    aimByte,
    aimAngle: dequantizeByteToAngle(aimByte),
  };
}

describe('Input Packing & Replay Codec', () => {
  it('packInput / unpackInput round-trips every button combination (0..127) and aimByte (0..255)', () => {
    // Exhaustive aimByte check 0..255
    for (let aimByte = 0; aimByte < 256; aimByte += 1) {
      const buttons = aimByte & 0x7f;
      const word = packInput({ buttons, aimByte });
      assert.equal(word, ((buttons & 0x7f) << 8) | aimByte);
      const unpacked = unpackInput(word);
      assert.equal(unpacked.buttons, buttons);
      assert.equal(unpacked.aimByte, aimByte);
      assert.ok(Math.abs(unpacked.aimAngle - dequantizeByteToAngle(aimByte)) < 1e-12);
    }

    // Exhaustive all 128 button masks across key angles
    const keyBytes = [0, 1, 64, 127, 128, 192, 255];
    for (let buttons = 0; buttons < 128; buttons += 1) {
      for (const aimByte of keyBytes) {
        const word = packInput({ buttons, aimByte });
        const unpacked = unpackInput(word);
        assert.equal(unpacked.buttons, buttons);
        assert.equal(unpacked.aimByte, aimByte);
      }
    }

    // Angle quantization wraps cleanly into [0, 255]
    for (const rad of [-Math.PI * 3, -Math.PI, -Math.PI / 2, 0, Math.PI / 2, Math.PI, Math.PI * 2.5]) {
      const b = quantizeAngleToByte(rad);
      assert.ok(Number.isInteger(b) && b >= 0 && b <= 255, `invalid aimByte ${b} for rad=${rad}`);
      const back = dequantizeByteToAngle(b);
      assert.ok(back >= -Math.PI - 1e-9 && back <= Math.PI + 1e-9);
    }
  });

  it('encodeReplay / decodeReplay round-trips payloads with RLE compression and rejects corrupted codes', () => {
    const recorder = new ReplayRecorder({ seed: 424242, difficulty: 'hardcore', mode: 'daily' });

    // Record 400 ticks with repeated runs (exercises RLE) + varied ticks
    for (let i = 0; i < 400; i += 1) {
      const buttons = i < 150 ? INPUT_BITS.RIGHT | INPUT_BITS.FIRE : (i % 64);
      const aimByte = i < 150 ? 128 : (i * 7) & 0xff;
      recorder.recordTick({ buttons, aimByte });
    }
    recorder.recordUpgrade(180, 2);
    recorder.recordUpgrade(340, 0);

    assert.equal(recorder.getFrameCount(), 400);
    const payload = recorder.exportPayload();
    const code = encodeReplay(payload);
    assert.equal(code, recorder.toCode());
    assert.ok(code.startsWith('AR1.'), `expected AR1. prefix, got ${code.slice(0, 8)}`);

    const decoded = decodeReplay(code);
    assert.equal(decoded.version, REPLAY_VERSION);
    assert.equal(decoded.seed, 424242);
    assert.equal(decoded.difficulty, 'hardcore');
    assert.equal(decoded.mode, 'daily');
    assert.equal(decoded.frames.length, 400);
    assert.equal(decoded.upgradeChoices.length, 2);

    const player = new ReplayPlayer(decoded);
    assert.equal(player.totalTicks(), 400);
    assert.equal(player.getInputForTick(0).buttons, INPUT_BITS.RIGHT | INPUT_BITS.FIRE);
    assert.equal(player.getInputForTick(0).aimByte, 128);
    assert.equal(player.getUpgradeForTick(180), 2);
    assert.equal(player.getUpgradeForTick(340), 0);
    assert.equal(player.isFinished(399), false);
    assert.equal(player.isFinished(400), true);

    // Corruption & tamper rejection
    const invalidCodes = [
      '',
      '   ',
      null,
      undefined,
      12345,
      'AR2.' + code.slice(4),
      'BADPREFIX.' + code.slice(4),
      'AR1.',
      'AR1.!!!@@@###$$$',
      code.slice(0, 7),
      code.slice(0, Math.floor(code.length / 2)),
      code.slice(0, code.length - 2),
    ];

    for (const bad of invalidCodes) {
      assert.throws(() => decodeReplay(bad), Error, `expected decodeReplay to reject: ${String(bad)}`);
    }

    // Flipped character tamper test: checksum / integrity guard must strictly reject
    const midIdx = 4 + Math.floor((code.length - 4) / 2);
    const origCh = code[midIdx];
    const flippedCh = origCh === 'A' ? 'B' : 'A';
    const tampered = code.slice(0, midIdx) + flippedCh + code.slice(midIdx + 1);
    assert.throws(
      () => decodeReplay(tampered),
      Error,
      'flipped bit in AR1 payload must be rejected by integrity verification',
    );
  });
});

describe('10,000-Tick Deterministic Parity Stress Test', () => {
  it('reproduces bit-exact stateHash, score, wave, kills, and ticks across >= 10,000 verified ticks', () => {
    const TARGET_TOTAL_TICKS = 10_000;
    const seeds = [1337, 424242, 9001, 20260417, 777777, 314159, 271828, 161803, 8675309, 1010101];

    let totalVerifiedTicks = 0;
    let totalKills = 0;
    let runsExecuted = 0;

    for (let runIdx = 0; totalVerifiedTicks < TARGET_TOTAL_TICKS; runIdx += 1) {
      const seed = seeds[runIdx % seeds.length] + Math.floor(runIdx / seeds.length) * 7919;
      const difficulty = runIdx % 2 === 0 ? 'standard' : 'hardcore';
      const mode = runIdx % 3 === 0 ? 'daily' : 'arcade';
      const remainingTicks = TARGET_TOTAL_TICKS - totalVerifiedTicks;
      const maxTicksThisRun = Math.max(600, remainingTicks);

      // --- RUN 1: Live simulation with scripted deterministic pilot + ReplayRecorder ---
      const sim1 = createSimulation({ seed, difficulty, mode });
      const recorder = new ReplayRecorder({ seed, difficulty, mode });
      const events = [];

      while (sim1.tick < maxTicksThisRun && sim1.status !== 'game_over') {
        if (sim1.status === 'upgrade_draft') {
          const choiceIdx = (sim1.wave + sim1.tick) % sim1.pendingUpgrades.length;
          recorder.recordUpgrade(sim1.tick, choiceIdx);
          const ok = chooseUpgrade(sim1, choiceIdx, events);
          assert.equal(ok, true);
          events.length = 0;
        }
        const input = computeDeterministicPilotInput(sim1);
        recorder.recordTick(input);
        stepSimulation(sim1, input, events);
        events.length = 0;

        // Resolve upgrade_draft immediately after step if we hit our tick limit so no run ends mid-draft
        if (sim1.status === 'upgrade_draft' && sim1.tick >= maxTicksThisRun) {
          const choiceIdx = (sim1.wave + sim1.tick) % sim1.pendingUpgrades.length;
          recorder.recordUpgrade(sim1.tick, choiceIdx);
          chooseUpgrade(sim1, choiceIdx, events);
          const tailInput = computeDeterministicPilotInput(sim1);
          recorder.recordTick(tailInput);
          stepSimulation(sim1, tailInput, events);
          events.length = 0;
        }
      }

      const run1Hash = sim1.stateHash || computeStateHash(sim1);
      const code = recorder.toCode();
      assert.ok(code.startsWith('AR1.'));
      assert.equal(recorder.getFrameCount(), sim1.tick);

      // --- RUN 2: Independent simulation driven strictly by ReplayPlayer ---
      const decoded = decodeReplay(code);
      const replayPlayer = new ReplayPlayer(decoded);
      const sim2 = createSimulation({
        seed: decoded.seed,
        difficulty: decoded.difficulty,
        mode: decoded.mode,
      });

      while (!replayPlayer.isFinished(sim2.tick) && sim2.status !== 'game_over') {
        if (sim2.status === 'upgrade_draft') {
          const choiceIdx = replayPlayer.getUpgradeForTick(sim2.tick);
          assert.notEqual(choiceIdx, null, `missing recorded upgrade at tick ${sim2.tick}`);
          assert.notEqual(choiceIdx, undefined, `missing recorded upgrade at tick ${sim2.tick}`);
          chooseUpgrade(sim2, choiceIdx, events);
          events.length = 0;
        }
        const input = replayPlayer.getInputForTick(sim2.tick);
        stepSimulation(sim2, input, events);
        events.length = 0;
      }
      if (sim2.status === 'upgrade_draft') {
        const trailingChoice = replayPlayer.getUpgradeForTick(sim2.tick);
        if (trailingChoice !== null && trailingChoice !== undefined) {
          chooseUpgrade(sim2, trailingChoice, events);
        }
      }

      const run2Hash = sim2.stateHash || computeStateHash(sim2);

      // --- RUN 3: Official verifyReplay(...) verification ---
      const verified = verifyReplay(code, {
        createSimulation,
        stepSimulation,
        chooseUpgrade,
      });

      assert.equal(verified.valid, true, `verifyReplay failed on run ${runIdx} (seed=${seed})`);
      assert.equal(run1Hash, run2Hash, `Run1 vs Run2 stateHash drift on seed=${seed}`);
      assert.equal(run1Hash, verified.finalHash, `Run1 vs verifyReplay stateHash drift on seed=${seed}`);
      assert.equal(sim1.score, sim2.score);
      assert.equal(sim1.score, verified.score);
      assert.equal(sim1.wave, sim2.wave);
      assert.equal(sim1.wave, verified.wave);
      assert.equal(sim1.kills, sim2.kills);
      assert.equal(sim1.kills, verified.kills);
      assert.equal(sim1.tick, sim2.tick);
      assert.equal(sim1.tick, verified.ticks);

      totalVerifiedTicks += sim1.tick;
      totalKills += sim1.kills;
      runsExecuted += 1;
      assert.ok(runsExecuted <= 50, 'safety guard: runs terminated unexpectedly early');
    }

    assert.ok(
      totalVerifiedTicks >= TARGET_TOTAL_TICKS,
      `expected >= ${TARGET_TOTAL_TICKS} verified ticks, got ${totalVerifiedTicks}`,
    );
    assert.ok(totalKills > 0, 'pilot should score kills during 10,000-tick parity stress test');
  });
});

describe('Strict Replay Verification & Audit Regressions', () => {
  const engine = { createSimulation, stepSimulation, chooseUpgrade };

  it('rejects trailing input frames appended after game_over (valid: false)', () => {
    const seed = 4242;
    const difficulty = 'hardcore';
    const mode = 'arcade';
    const sim = createSimulation({ seed, difficulty, mode });
    const recorder = new ReplayRecorder({ seed, difficulty, mode });
    const idleInput = { buttons: 0, aimByte: 128, aimAngle: 0 };
    const events = [];

    // Let idle hardcore player reach real game_over deterministically
    for (let i = 0; i < 6000 && sim.status !== 'game_over'; i += 1) {
      if (sim.status === 'upgrade_draft') {
        recorder.recordUpgrade(sim.tick, 0);
        chooseUpgrade(sim, 0, events);
      }
      recorder.recordTick(idleInput);
      stepSimulation(sim, idleInput, events);
      events.length = 0;
    }

    assert.equal(sim.status, 'game_over', 'idle hardcore pilot should reach game_over within 6,000 ticks');
    const gameOverTick = sim.tick;

    // Exact replay ending at game_over is valid
    const exactCode = recorder.toCode();
    const exactRes = verifyReplay(exactCode, engine);
    assert.equal(exactRes.valid, true, `exact game_over replay should verify cleanly: ${exactRes.error}`);
    assert.equal(exactRes.status, 'game_over');
    assert.equal(exactRes.ticks, gameOverTick);

    // Appending trailing frames after game_over MUST fail verification
    recorder.recordTick(idleInput);
    recorder.recordTick(idleInput);
    const trailingCode = recorder.toCode();
    const trailingRes = verifyReplay(trailingCode, engine);
    assert.equal(trailingRes.valid, false, 'trailing frames after game_over must be rejected');
    assert.match(trailingRes.error ?? '', /game_over|trailing/i);
  });

  it('rejects off-by-one upgrade ticks and unconsumed upgrade choices, and accepts snapshot at upgrade_draft', () => {
    const seed = 1337;
    const difficulty = 'standard';
    const mode = 'arcade';
    const sim = createSimulation({ seed, difficulty, mode });
    const recorder = new ReplayRecorder({ seed, difficulty, mode });
    const events = [];

    // Drive deterministic pilot until Wave 1 clears into upgrade_draft
    let draftTick = -1;
    for (let i = 0; i < 6000; i += 1) {
      if (sim.status === 'game_over') break;
      if (sim.status === 'upgrade_draft') {
        draftTick = sim.tick;
        break;
      }
      const input = computeDeterministicPilotInput(sim);
      recorder.recordTick(input);
      stepSimulation(sim, input, events);
      events.length = 0;
    }

    assert.ok(draftTick > 0, 'deterministic pilot should clear Wave 1 and enter upgrade_draft');
    assert.equal(sim.status, 'upgrade_draft');

    // 1. Snapshot replay ending cleanly right at upgrade_draft with 0 remaining frames -> valid: true
    const snapshotCode = recorder.toCode();
    const snapshotRes = verifyReplay(snapshotCode, engine);
    assert.equal(
      snapshotRes.valid,
      true,
      `snapshot ending right at upgrade_draft tick ${draftTick} must be valid: ${snapshotRes.error}`,
    );
    assert.equal(snapshotRes.status, 'upgrade_draft');
    assert.equal(snapshotRes.ticks, draftTick);

    // Continue 60 ticks past upgrade_draft with the valid choice at draftTick
    const choiceIdx = 1;
    recorder.recordUpgrade(draftTick, choiceIdx);
    assert.equal(chooseUpgrade(sim, choiceIdx, events), true);
    for (let i = 0; i < 60 && sim.status === 'playing'; i += 1) {
      const input = computeDeterministicPilotInput(sim);
      recorder.recordTick(input);
      stepSimulation(sim, input, events);
      events.length = 0;
    }

    const validPayload = recorder.exportPayload();
    const validRes = verifyReplay(encodeReplay(validPayload), engine);
    assert.equal(validRes.valid, true, `valid post-draft replay must pass: ${validRes.error}`);

    // 2. Off-by-one upgrade tick (draftTick + 1 instead of draftTick) -> valid: false
    const offByOnePayload = {
      ...validPayload,
      upgradeChoices: [[draftTick + 1, choiceIdx]],
    };
    const offByOneRes = verifyReplay(encodeReplay(offByOnePayload), engine);
    assert.equal(offByOneRes.valid, false, 'off-by-one upgrade tick (draftTick + 1) must be rejected');

    // 3. Unconsumed upgrade choice (extra upgrade recorded on a tick that never enters upgrade_draft) -> valid: false
    const unconsumedPayload = {
      ...validPayload,
      upgradeChoices: [
        [draftTick, choiceIdx],
        [Math.max(1, draftTick - 10), 0],
      ],
    };
    const unconsumedRes = verifyReplay(encodeReplay(unconsumedPayload), engine);
    assert.equal(unconsumedRes.valid, false, 'unconsumed upgrade choice must be rejected');
    assert.match(unconsumedRes.error ?? '', /unconsumed/i);

    // Also verify unconsumed upgrade on a short replay that never enters upgrade_draft at all
    const shortUnconsumedCode = encodeReplay({
      version: REPLAY_VERSION,
      seed: 1337,
      difficulty: 'standard',
      mode: 'arcade',
      frames: Array.from({ length: 60 }, () => packInput({ buttons: 0, aimByte: 128 })),
      upgradeChoices: [[15, 0]],
    });
    const shortUnconsumedRes = verifyReplay(shortUnconsumedCode, engine);
    assert.equal(shortUnconsumedRes.valid, false);
    assert.match(shortUnconsumedRes.error ?? '', /unconsumed/i);
  });

  it('verifies expectedHash parameter (hashMatched true/false and valid gating)', () => {
    const seed = 777;
    const sim = createSimulation({ seed, difficulty: 'standard', mode: 'arcade' });
    const recorder = new ReplayRecorder({ seed, difficulty: 'standard', mode: 'arcade' });
    const events = [];

    for (let i = 0; i < 180 && sim.status === 'playing'; i += 1) {
      const input = computeDeterministicPilotInput(sim);
      recorder.recordTick(input);
      stepSimulation(sim, input, events);
      events.length = 0;
    }

    const code = recorder.toCode();
    const expectedHash = sim.stateHash || computeStateHash(sim);

    const noExpected = verifyReplay(code, engine);
    assert.equal(noExpected.valid, true);
    assert.equal(noExpected.hashMatched, null);
    assert.equal(noExpected.finalHash, expectedHash);

    const matched = verifyReplay(code, engine, expectedHash);
    assert.equal(matched.valid, true);
    assert.equal(matched.hashMatched, true);
    assert.equal(matched.finalHash, expectedHash);

    const wrongHash = expectedHash === '00000000' ? 'ffffffff' : '00000000';
    const mismatched = verifyReplay(code, engine, wrongHash);
    assert.equal(mismatched.valid, false);
    assert.equal(mismatched.hashMatched, false);
    assert.equal(mismatched.finalHash, expectedHash);
    assert.match(mismatched.error ?? '', /mismatch/i);
  });

  it('aligns MAX_REPLAY_CODE_CHARS to 600 * 1024 and persists max-length replay codes in storage', () => {
    assert.equal(MAX_REPLAY_CODE_CHARS, 600 * 1024);

    const storage = createMockStorage();
    const maxLenReplayCode = 'AR1.' + 'A'.repeat(MAX_REPLAY_CODE_CHARS - 4);
    assert.equal(maxLenReplayCode.length, MAX_REPLAY_CODE_CHARS);

    const saved = saveRunRecord(storage, {
      id: 'max-replay-run',
      dateIso: '2026-04-05T12:00:00Z',
      score: 999999,
      wave: 12,
      kills: 420,
      maxCombo: 88,
      difficulty: 'hardcore',
      mode: 'arcade',
      seed: 1337,
      stateHash: 'abcdef01',
      replayCode: maxLenReplayCode,
    });

    assert.equal(saved.length, 1);
    assert.equal(saved[0].replayCode.length, MAX_REPLAY_CODE_CHARS);

    const loaded = loadLeaderboard(storage);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].replayCode, maxLenReplayCode);

    // Exceeding MAX_REPLAY_CODE_CHARS by 1 char must be sanitized away
    const oversizedCode = 'AR1.' + 'A'.repeat(MAX_REPLAY_CODE_CHARS - 3);
    assert.equal(oversizedCode.length, MAX_REPLAY_CODE_CHARS + 1);
    const overSaved = saveRunRecord(createMockStorage(), {
      id: 'over-max-replay-run',
      dateIso: '2026-04-05T12:00:01Z',
      score: 5000,
      wave: 2,
      kills: 20,
      maxCombo: 5,
      difficulty: 'standard',
      mode: 'arcade',
      seed: 1337,
      stateHash: '12345678',
      replayCode: oversizedCode,
    });
    assert.equal(overSaved[0].replayCode, '');
  });
});

describe('Daily UTC Seed & Persistent Storage', () => {
  it('getDailySeedString / getDailySeedUint32 are UTC-deterministic and parseCustomSeed handles all inputs', () => {
    const lateUtc = new Date('2026-04-05T23:59:59.999Z');
    const earlySameDay = new Date('2026-04-05T00:00:00.000Z');
    const nextDayUtc = new Date('2026-04-06T00:00:00.000Z');

    assert.equal(getDailySeedString(lateUtc), '2026-04-05');
    assert.equal(getDailySeedString(earlySameDay), '2026-04-05');
    assert.equal(getDailySeedString(nextDayUtc), '2026-04-06');

    const seedA = getDailySeedUint32(earlySameDay);
    const seedB = getDailySeedUint32(lateUtc);
    const seedNext = getDailySeedUint32(nextDayUtc);

    assert.equal(seedA, seedB);
    assert.equal(seedA, hashStringToSeed('AETHER-DAILY-2026-04-05'));
    assert.notEqual(seedA, seedNext);

    const parsedNum = parseCustomSeed('1337');
    const parsedText = parseCustomSeed('NEBULA-PRIME');
    const parsedText2 = parseCustomSeed('NEBULA-PRIME');
    const parsedEmpty = parseCustomSeed('   ');

    assert.equal(parsedNum.seedUint32, parsedNum.seedUint32 >>> 0);
    assert.equal(typeof parsedNum.label, 'string');
    assert.ok(parsedNum.label.length > 0);
    assert.equal(parsedText.seedUint32, parsedText2.seedUint32);
    assert.notEqual(parsedText.seedUint32, parsedNum.seedUint32);
    assert.equal(parsedEmpty.seedUint32, parsedEmpty.seedUint32 >>> 0);
    assert.equal(typeof parsedEmpty.label, 'string');
  });

  it('storage CRUD persists leaderboard (sorted desc, capped at 25), merges settings, and survives corruption', () => {
    assert.equal(STORAGE_KEYS.LEADERBOARD, 'aether_rift_leaderboard_v1');
    assert.equal(STORAGE_KEYS.SETTINGS, 'aether_rift_settings_v1');
    assert.deepEqual(DEFAULT_SETTINGS, {
      muted: false,
      volume: 0.65,
      reducedMotion: false,
      showTelemetry: false,
      difficulty: 'standard',
    });

    const storage = createMockStorage();
    assert.deepEqual(loadLeaderboard(storage), []);
    assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);

    // Insert 30 unsorted records -> must sort desc and cap at 25
    for (let i = 1; i <= 30; i += 1) {
      const score = ((i * 7919) % 30) * 1000 + i * 17;
      saveRunRecord(storage, {
        id: `run-${i}`,
        dateIso: `2026-04-05T00:00:${String(i).padStart(2, '0')}Z`,
        score,
        wave: 1 + (i % 5),
        kills: i * 3,
        maxCombo: i,
        difficulty: i % 2 === 0 ? 'hardcore' : 'standard',
        mode: 'arcade',
        seed: i,
        stateHash: 'deadbeef',
        replayCode: 'AR1.test',
      });
    }

    const board = loadLeaderboard(storage);
    assert.equal(board.length, 25, 'leaderboard must cap at 25 entries');
    for (let i = 1; i < board.length; i += 1) {
      assert.ok(board[i - 1].score >= board[i].score, 'leaderboard must be sorted descending by score');
    }

    // Settings partial updates preserve untouched defaults
    const updated = saveSettings(storage, { muted: true, volume: 0.35, showTelemetry: true });
    assert.equal(updated.muted, true);
    assert.equal(updated.volume, 0.35);
    assert.equal(updated.showTelemetry, true);
    assert.equal(updated.reducedMotion, false);
    assert.equal(updated.difficulty, 'standard');
    assert.deepEqual(loadSettings(storage), updated);

    // Corrupted JSON & wrong-type resilience
    storage.setItem(STORAGE_KEYS.LEADERBOARD, '{corrupt json!!!');
    storage.setItem(STORAGE_KEYS.SETTINGS, '<<<not-json>>>');
    assert.deepEqual(loadLeaderboard(storage), []);
    assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);

    storage.setItem(STORAGE_KEYS.LEADERBOARD, '{"not":"an array"}');
    storage.setItem(STORAGE_KEYS.SETTINGS, '42');
    assert.deepEqual(loadLeaderboard(storage), []);
    assert.deepEqual(loadSettings(storage), DEFAULT_SETTINGS);

    // Throwing storage adapter (e.g. Safari Private Mode QuotaExceededError)
    const brokenStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    assert.deepEqual(loadLeaderboard(brokenStorage), []);
    assert.deepEqual(loadSettings(brokenStorage), DEFAULT_SETTINGS);
    assert.doesNotThrow(() => saveSettings(brokenStorage, { muted: true }));
    assert.doesNotThrow(() =>
      saveRunRecord(brokenStorage, {
        id: 'safe-run',
        dateIso: '2026-04-05T00:00:00Z',
        score: 500,
        wave: 1,
        kills: 5,
        maxCombo: 2,
        difficulty: 'standard',
        mode: 'arcade',
        seed: 1,
        stateHash: '00000000',
        replayCode: 'AR1.x',
      }),
    );
  });
});
