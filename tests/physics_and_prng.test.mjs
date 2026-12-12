import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ARENA_W,
  ARENA_H,
  TICK_RATE,
  FIXED_DT,
  PLAYER_RADIUS,
  PLAYER_GRAZE_RADIUS,
  PLAYER_SPEED,
  DASH_SPEED,
  DASH_DURATION_TICKS,
  DASH_COOLDOWN_TICKS,
  DASH_IFRAMES_TICKS,
  CHRONO_TIME_SCALE,
  CHRONO_MAX,
  CHRONO_DRAIN_PER_SEC,
  CHRONO_GRAZE_GAIN,
  CHRONO_KILL_GAIN,
  DIFFICULTIES,
  INPUT_BITS,
  REPLAY_VERSION,
  REPLAY_VERSION_V1,
  SPATIAL_CELL_SIZE,
  AI_POSTURES,
  DRAFT_ACTION_KINDS,
} from '../src/engine/constants.js';

import {
  hashStringToSeed,
  createPRNG,
  fnv1a32Step,
  computeStateHash,
} from '../src/engine/prng.js';

import { SpatialHashGrid } from '../src/engine/spatialHash.js';

import {
  clamp,
  normalizeVec,
  clampArena,
  circleIntersects,
  circleDistance,
  pointToSegmentDistSq,
  applyGravityWells,
  ObjectPool,
} from '../src/engine/physics.js';

import {
  createRenderer,
  resizeRenderer,
  screenToArena,
} from '../src/render/renderer.js';

describe('Engine Constants Contract', () => {
  it('defines canonical arena, tick, player, dash, chrono, and difficulty constants', () => {
    assert.equal(ARENA_W, 1280);
    assert.equal(ARENA_H, 720);
    assert.equal(TICK_RATE, 60);
    assert.ok(Math.abs(FIXED_DT - 1 / 60) < 1e-12);
    assert.equal(PLAYER_RADIUS, 11);
    assert.equal(PLAYER_GRAZE_RADIUS, 38);
    assert.equal(PLAYER_SPEED, 310);
    assert.equal(DASH_SPEED, 780);
    assert.equal(DASH_DURATION_TICKS, 11);
    assert.equal(DASH_COOLDOWN_TICKS, 55);
    assert.equal(DASH_IFRAMES_TICKS, 16);
    assert.equal(CHRONO_TIME_SCALE, 0.35);
    assert.equal(CHRONO_MAX, 100);
    assert.equal(CHRONO_DRAIN_PER_SEC, 34);
    assert.equal(CHRONO_GRAZE_GAIN, 9);
    assert.equal(CHRONO_KILL_GAIN, 6);
    assert.equal(REPLAY_VERSION, 2);
    assert.equal(REPLAY_VERSION_V1, 1);
    assert.equal(SPATIAL_CELL_SIZE, 64);

    assert.deepEqual(AI_POSTURES, {
      AGGRESSIVE: 'AGGRESSIVE',
      GRAZE_FARM: 'GRAZE_FARM',
      SURVIVE: 'SURVIVE',
      BOSS_BURST: 'BOSS_BURST',
    });
    assert.deepEqual(DRAFT_ACTION_KINDS, {
      PICK: 0,
      REROLL: 1,
      BANISH: 2,
      ANOMALY: 3,
    });

    assert.equal(DIFFICULTIES.standard.hp, 5);
    assert.equal(DIFFICULTIES.hardcore.hp, 3);
    assert.ok(DIFFICULTIES.hardcore.scoreMul > DIFFICULTIES.standard.scoreMul);

    const expectedBits = [
      INPUT_BITS.UP,
      INPUT_BITS.DOWN,
      INPUT_BITS.LEFT,
      INPUT_BITS.RIGHT,
      INPUT_BITS.FIRE,
      INPUT_BITS.DASH,
      INPUT_BITS.CHRONO,
    ];
    assert.deepEqual(expectedBits, [1, 2, 4, 8, 16, 32, 64]);
  });
});

describe('PRNG (Mulberry32) & FNV-1a Hashing', () => {
  it('hashStringToSeed is deterministic uint32 and separates distinct strings', () => {
    const a1 = hashStringToSeed('AETHER-RIFT-2026');
    const a2 = hashStringToSeed('AETHER-RIFT-2026');
    const b = hashStringToSeed('AETHER-RIFT-2027');
    const empty = hashStringToSeed('');
    const unicode = hashStringToSeed('Σ-rift-Ω');

    assert.equal(a1, a2);
    assert.notEqual(a1, b);
    assert.notEqual(a1, empty);
    assert.notEqual(a1, unicode);

    for (const val of [a1, b, empty, unicode]) {
      assert.equal(typeof val, 'number');
      assert.equal(val, val >>> 0, 'seed must be an unsigned 32-bit integer');
    }
  });

  it('fnv1a32Step produces deterministic uint32 values across negative and positive ints', () => {
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    const inputs = [0, 1, -1, 42, -99999, 2147483647, -2147483648];

    for (const v of inputs) {
      h1 = fnv1a32Step(h1, v);
      h2 = fnv1a32Step(h2, v);
      assert.equal(h1, h2);
      assert.equal(h1, h1 >>> 0);
    }

    const hFlipped = fnv1a32Step(0x811c9dc5, 1);
    const hZero = fnv1a32Step(0x811c9dc5, 0);
    assert.notEqual(hFlipped, hZero);
  });

  it('createPRNG Mulberry32 is deterministic, bounded, and supports state snapshot/restore', () => {
    const rngA = createPRNG(0xdeadbeef);
    const rngB = createPRNG(0xdeadbeef);
    const rngDiff = createPRNG(0xdeadbee0);

    let sum = 0;
    let diffCount = 0;
    for (let i = 0; i < 1000; i += 1) {
      const va = rngA.next();
      const vb = rngB.next();
      const vd = rngDiff.next();
      assert.equal(va, vb);
      assert.ok(va >= 0 && va < 1, `next() out of [0,1): ${va}`);
      if (va !== vd) diffCount += 1;
      sum += va;
    }
    assert.ok(diffCount > 990, 'different seeds must diverge');
    const mean = sum / 1000;
    assert.ok(mean > 0.4 && mean < 0.6, `unexpected uniform mean: ${mean}`);

    // range(min, max)
    for (let i = 0; i < 200; i += 1) {
      const r = rngA.range(-50, 75);
      assert.ok(r >= -50 && r <= 75);
    }

    // int(min, maxInclusive)
    const seenInts = new Set();
    for (let i = 0; i < 500; i += 1) {
      const n = rngA.int(3, 7);
      assert.ok(Number.isInteger(n) && n >= 3 && n <= 7);
      seenInts.add(n);
    }
    assert.deepEqual([...seenInts].sort((a, b) => a - b), [3, 4, 5, 6, 7]);

    // pick(arr)
    const items = ['alpha', 'beta', 'gamma', 'delta'];
    const picked = new Set();
    for (let i = 0; i < 200; i += 1) {
      const chosen = rngA.pick(items);
      assert.ok(items.includes(chosen));
      picked.add(chosen);
    }
    assert.equal(picked.size, items.length);

    // getState() / setState()
    const savedState = rngA.getState();
    const firstSeq = Array.from({ length: 128 }, () => rngA.next());
    rngA.setState(savedState);
    const replaySeq = Array.from({ length: 128 }, () => rngA.next());
    assert.deepEqual(replaySeq, firstSeq);
  });

  it('computeStateHash returns an 8-char lowercase hex digest sensitive to state changes', () => {
    const makeMockSim = (overrides = {}) => ({
      tick: 120,
      score: 4500,
      wave: 2,
      combo: 7,
      prng: createPRNG(1337),
      player: { x: 640.5, y: 360.25, hp: 5, chrono: 42.5, combo: 7 },
      enemies: [{ id: 1, x: 200, y: 150, hp: 30 }],
      bullets: [{ id: 2, x: 500, y: 300, vx: 100, vy: 0 }],
      wells: [{ id: 3, x: 900, y: 400, mass: 5000, sign: 1 }],
      shards: [],
      lasers: [],
      boss: null,
      ...overrides,
    });

    const h1 = computeStateHash(makeMockSim());
    const h2 = computeStateHash(makeMockSim());
    assert.match(h1, /^[0-9a-f]{8}$/);
    assert.equal(h1, h2);

    const hTick = computeStateHash(makeMockSim({ tick: 121 }));
    const hScore = computeStateHash(makeMockSim({ score: 4501 }));
    const hPos = computeStateHash(makeMockSim({
      player: { x: 655.5, y: 360.25, hp: 5, chrono: 42.5, combo: 7 },
    }));
    assert.notEqual(h1, hTick);
    assert.notEqual(h1, hScore);
    assert.notEqual(h1, hPos);

    // V2 state hash extensions remain sensitive to biome/loop/draft/mutator/anomaly/synergy changes
    const hBiome = computeStateHash(makeMockSim({ biomeIndex: 3 }));
    const hLoop = computeStateHash(makeMockSim({ loopCount: 2 }));
    const hRerolls = computeStateHash(makeMockSim({ rerolls: 4 }));
    const hBanishes = computeStateHash(makeMockSim({ banishes: 1 }));
    const hMutator = computeStateHash(makeMockSim({ activeMutator: { id: 'hyper_graze' } }));
    const hAnomaly = computeStateHash(makeMockSim({ pendingAnomaly: { id: 'anom_null_shrine' } }));
    const hSynergy = computeStateHash(makeMockSim({ activeSynergies: ['syn_prism_annihilator'] }));
    const hPact = computeStateHash(makeMockSim({ activePacts: ['pact_glass_cannon'] }));
    const hAsc = computeStateHash(makeMockSim({ ascensionLevel: 3 }));

    for (const hv of [hBiome, hLoop, hRerolls, hBanishes, hMutator, hAnomaly, hSynergy, hPact, hAsc]) {
      assert.match(hv, /^[0-9a-f]{8}$/);
      assert.notEqual(hv, h1);
    }
  });
});

describe('SpatialHashGrid', () => {
  it('supports boundary inserts, zero-duplicate multi-cell queries, stats, and clear', () => {
    const grid = new SpatialHashGrid(SPATIAL_CELL_SIZE);
    const out = [999, 888];

    // Empty state
    assert.deepEqual(grid.stats(), { activeCells: 0, totalInsertions: 0 });
    grid.query(64, 64, 32, out);
    assert.equal(out.length, 0, 'query must clear pre-populated outArray');

    // Insert entity straddling 4 cells at exact cell corner (64, 64) with radius 20
    grid.insert(10, 64, 64, 20);
    // Insert distant entity
    grid.insert(20, 600, 500, 12);
    // Insert entity at arena corners and with a large numeric ID (tests stamp-array resizing)
    grid.insert(0, 0, 0, 8);
    grid.insert(2048, ARENA_W, ARENA_H, 16);
    // Insert huge entity spanning many cells overlapping (64, 64)
    grid.insert(42, 64, 64, 96);

    const st = grid.stats();
    assert.ok(st.activeCells >= 6, `expected >= 6 active cells, got ${st.activeCells}`);
    assert.ok(st.totalInsertions >= 5, `expected >= 5 insertions, got ${st.totalInsertions}`);

    // Query spanning all 4 cells around (64, 64)
    const outRef = out;
    grid.query(64, 64, 32, out);
    assert.strictEqual(out, outRef, 'query should mutate provided outArray in-place');

    // Verify zero duplicate IDs!
    const unique = new Set(out);
    assert.equal(unique.size, out.length, `duplicate IDs returned: ${JSON.stringify(out)}`);
    assert.ok(unique.has(10), 'missing boundary entity 10');
    assert.ok(unique.has(42), 'missing large overlapping entity 42');
    assert.ok(!unique.has(20), 'distant entity 20 should not match');

    // Corner queries
    grid.query(0, 0, 4, out);
    assert.ok(out.includes(0));
    assert.equal(new Set(out).size, out.length);

    grid.query(ARENA_W, ARENA_H, 4, out);
    assert.ok(out.includes(2048));
    assert.equal(new Set(out).size, out.length);

    // Clear resets grid & stats completely
    grid.clear();
    assert.deepEqual(grid.stats(), { activeCells: 0, totalInsertions: 0 });
    grid.query(64, 64, 500, out);
    assert.equal(out.length, 0);

    // Reuse after clear works identically
    grid.insert(7, 300, 300, 10);
    grid.query(305, 300, 10, out);
    assert.deepEqual(out, [7]);
  });
});

describe('Physics Primitives, Gravity Wells & ObjectPool', () => {
  it('clamp and normalizeVec handle interior, boundary, and zero vectors safely', () => {
    assert.equal(clamp(5, 0, 10), 5);
    assert.equal(clamp(-3, 0, 10), 0);
    assert.equal(clamp(15, 0, 10), 10);
    assert.equal(clamp(0, 0, 10), 0);

    const n = normalizeVec(3, 4);
    assert.ok(Math.abs(n.x - 0.6) < 1e-9);
    assert.ok(Math.abs(n.y - 0.8) < 1e-9);
    assert.ok(Math.abs(n.len - 5) < 1e-9);

    const z = normalizeVec(0, 0);
    assert.equal(z.x, 0);
    assert.equal(z.y, 0);
    assert.equal(z.len, 0);
  });

  it('clampArena clamps all four walls and reports hitWall accurately', () => {
    const inside = clampArena(640, 360, 11);
    assert.deepEqual(inside, { x: 640, y: 360, hitWall: false });

    const left = clampArena(2, 360, 11);
    assert.deepEqual(left, { x: 11, y: 360, hitWall: true });

    const right = clampArena(ARENA_W + 40, 360, 11);
    assert.deepEqual(right, { x: ARENA_W - 11, y: 360, hitWall: true });

    const top = clampArena(640, -10, 11);
    assert.deepEqual(top, { x: 640, y: 11, hitWall: true });

    const bottom = clampArena(640, ARENA_H - 5, 11);
    assert.deepEqual(bottom, { x: 640, y: ARENA_H - 11, hitWall: true });
  });

  it('circleIntersects and circleDistance accurately test circle geometry', () => {
    assert.equal(circleDistance(0, 0, 3, 4), 5);
    assert.equal(circleDistance(10, 20, 10, 20), 0);
    assert.equal(circleDistance(3, 4, 0, 0), 5);

    assert.equal(circleIntersects(0, 0, 10, 15, 0, 10), true);
    assert.equal(circleIntersects(0, 0, 10, 0, 0, 5), true);
    assert.equal(circleIntersects(0, 0, 10, 25, 0, 10), false);
    assert.equal(circleIntersects(0, 0, 10, 19.9, 0, 10), true);
    assert.equal(circleIntersects(0, 0, 10, 20.1, 0, 10), false);
  });

  it('pointToSegmentDistSq handles interior projections, endpoints, and degenerate segments', () => {
    // Midpoint perpendicular: (5, 3) to segment (0,0)-(10,0) -> 3^2 = 9
    assert.ok(Math.abs(pointToSegmentDistSq(5, 3, 0, 0, 10, 0) - 9) < 1e-9);
    // On segment
    assert.ok(Math.abs(pointToSegmentDistSq(4, 0, 0, 0, 10, 0)) < 1e-9);
    // Clamped before start endpoint: (-3, 4) to (0,0) -> 25
    assert.ok(Math.abs(pointToSegmentDistSq(-3, 4, 0, 0, 10, 0) - 25) < 1e-9);
    // Clamped past end endpoint: (13, 4) to (10,0) -> 25
    assert.ok(Math.abs(pointToSegmentDistSq(13, 4, 0, 0, 10, 0) - 25) < 1e-9);
    // Diagonal segment: (0, 10) to (0,0)-(10,10) -> nearest is (5,5), distSq = 50
    assert.ok(Math.abs(pointToSegmentDistSq(0, 10, 0, 0, 10, 10) - 50) < 1e-9);
    // Degenerate zero-length segment: (5, 5) to (2, 1)-(2, 1) -> 3^2 + 4^2 = 25
    const degen = pointToSegmentDistSq(5, 5, 2, 1, 2, 1);
    assert.ok(Number.isFinite(degen));
    assert.ok(Math.abs(degen - 25) < 1e-9);
  });

  it('applyGravityWells pulls with attractors, pushes with repulsors, and softens dist=0 without NaN', () => {
    const dt = FIXED_DT;
    const attractor = [{ id: 1, x: 240, y: 100, mass: 12000, radius: 260, sign: 1, ttlTicks: 600 }];
    const repulsor = [{ id: 2, x: 240, y: 100, mass: 12000, radius: 260, sign: -1, ttlTicks: 600 }];

    const ePull = { x: 160, y: 100, vx: 0, vy: 0 };
    applyGravityWells(ePull, attractor, dt, 1.0);
    assert.ok(ePull.vx > 0, `attractor should accelerate +x, got vx=${ePull.vx}`);
    assert.ok(Math.abs(ePull.vy) < 1e-9);

    const ePush = { x: 160, y: 100, vx: 0, vy: 0 };
    applyGravityWells(ePush, repulsor, dt, 1.0);
    assert.ok(ePush.vx < 0, `repulsor should accelerate -x, got vx=${ePush.vx}`);
    assert.ok(Math.abs(ePush.vy) < 1e-9);
    assert.ok(Math.abs(ePull.vx + ePush.vx) < 1e-6, 'attractor and repulsor magnitudes should mirror');

    // strengthMul = 0 applies no force
    const eZeroMul = { x: 160, y: 100, vx: 5, vy: -3 };
    applyGravityWells(eZeroMul, attractor, dt, 0);
    assert.equal(eZeroMul.vx, 5);
    assert.equal(eZeroMul.vy, -3);

    // Exact dist = 0 MUST NOT produce NaN or Infinity
    const eCenter = { x: 240, y: 100, vx: 0, vy: 0 };
    applyGravityWells(eCenter, attractor, dt, 1.0);
    assert.ok(Number.isFinite(eCenter.vx) && Number.isFinite(eCenter.vy));

    // Near-zero distance with extreme mass stays finite and capped
    const extremeWell = [{ id: 3, x: 240, y: 100, mass: 1e12, radius: 400, sign: 1, ttlTicks: 600 }];
    const eNear = { x: 240 + 1e-7, y: 100, vx: 0, vy: 0 };
    applyGravityWells(eNear, extremeWell, dt, 1.0);
    assert.ok(Number.isFinite(eNear.vx) && Number.isFinite(eNear.vy));
    assert.ok(Math.abs(eNear.vx) < 1e6, `acceleration cap should bound extreme force, got vx=${eNear.vx}`);
  });

  it('ObjectPool recycles released instances, invokes resetFn, and tracks capacity/activeCount', () => {
    let created = 0;
    let resets = 0;
    const pool = new ObjectPool(
      () => ({ seq: ++created, value: 0 }),
      (obj) => {
        obj.value = 0;
        resets += 1;
      },
      4,
    );

    assert.equal(pool.activeCount(), 0);
    assert.ok(pool.capacity() >= 4);

    const a = pool.acquire();
    const b = pool.acquire();
    a.value = 123;
    b.value = 456;
    assert.equal(pool.activeCount(), 2);

    pool.release(a);
    assert.equal(pool.activeCount(), 1);
    assert.equal(a.value, 0, 'resetFn should clear released object');
    assert.ok(resets >= 1);

    const recycled = pool.acquire();
    assert.strictEqual(recycled, a, 'pool should reuse released instance');
    assert.equal(pool.activeCount(), 2);

    // Exceed initial capacity (4) to verify dynamic growth
    const extra = [pool.acquire(), pool.acquire(), pool.acquire(), pool.acquire()];
    assert.equal(pool.activeCount(), 6);
    assert.ok(pool.capacity() >= 6);

    pool.release(b);
    pool.release(recycled);
    for (const item of extra) pool.release(item);
    assert.equal(pool.activeCount(), 0);
  });
});

describe('Renderer Coordinate Mapping (Narrow Viewport Regression)', () => {
  it('screenToArena maps a narrow 280x320 bounding rect with < 1e-4 error across DPRs and CSS transforms', () => {
    const rect = { left: 18, top: 44, width: 280, height: 320 };
    const noop = () => {};
    const mockCtx = {
      save: noop,
      restore: noop,
      setTransform: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      beginPath: noop,
      closePath: noop,
      rect: noop,
      clip: noop,
      fillRect: noop,
      strokeRect: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      fill: noop,
      stroke: noop,
      drawImage: noop,
      setLineDash: noop,
      fillText: noop,
      measureText: () => ({ width: 0 }),
    };
    const mockCanvas = {
      width: 280,
      height: 320,
      clientWidth: 280,
      clientHeight: 320,
      getContext: () => mockCtx,
      getBoundingClientRect: () => rect,
    };

    const renderer = createRenderer(mockCanvas);

    // 1. Direct narrow 280x320 resize at DPR = 1, 1.5, and 2
    for (const dpr of [1, 1.5, 2]) {
      resizeRenderer(renderer, 280, 320, dpr);
      const vp = renderer.viewport;

      // Exact visible 16:9 rect inside 280x320: scale = 280 / 1280 = 0.21875, height = 157.5, offsetY = 81.25
      const expectedScale = 280 / ARENA_W;
      const expectedOffsetY = (320 - ARENA_H * expectedScale) * 0.5;

      const samplePoints = [
        [0, 0],
        [ARENA_W, 0],
        [0, ARENA_H],
        [ARENA_W, ARENA_H],
        [ARENA_W * 0.5, ARENA_H * 0.5],
        [320, 180],
        [1024.5, 576.25],
      ];

      for (const [ax, ay] of samplePoints) {
        // Compute client coordinates directly from narrow 280x320 CSS geometry
        const clientX = rect.left + ax * expectedScale;
        const clientY = rect.top + expectedOffsetY + ay * expectedScale;
        const mapped = screenToArena(renderer, clientX, clientY);
        assert.ok(
          Math.abs(mapped.x - ax) < 1e-4,
          `dpr=${dpr} x error for (${ax},${ay}): got ${mapped.x}`,
        );
        assert.ok(
          Math.abs(mapped.y - ay) < 1e-4,
          `dpr=${dpr} y error for (${ax},${ay}): got ${mapped.y}`,
        );

        // Also verify exact backing-buffer projection inversion
        const bufX = ax * vp.physScale + vp.physOffsetX;
        const bufY = ay * vp.physScale + vp.physOffsetY;
        const projClientX = rect.left + bufX * (rect.width / mockCanvas.width);
        const projClientY = rect.top + bufY * (rect.height / mockCanvas.height);
        const mappedProj = screenToArena(renderer, projClientX, projClientY);
        assert.ok(Math.abs(mappedProj.x - ax) < 1e-4);
        assert.ok(Math.abs(mappedProj.y - ay) < 1e-4);
      }

      // Letterbox margin above arena clamps cleanly to y = 0 while preserving x
      const topBar = screenToArena(renderer, rect.left + 140, rect.top + 10);
      assert.ok(Math.abs(topBar.x - ARENA_W * 0.5) < 1e-4);
      assert.equal(topBar.y, 0);
    }

    // 2. Backing buffer sized larger (640x360 @ 2x) while CSS rect is squeezed to 280x320
    resizeRenderer(renderer, 640, 360, 2);
    const vp2 = renderer.viewport;
    for (const [ax, ay] of [[0, 0], [ARENA_W * 0.5, ARENA_H * 0.5], [960, 540], [ARENA_W, ARENA_H]]) {
      const bufX = ax * vp2.physScale + vp2.physOffsetX;
      const bufY = ay * vp2.physScale + vp2.physOffsetY;
      const clientX = rect.left + bufX * (rect.width / mockCanvas.width);
      const clientY = rect.top + bufY * (rect.height / mockCanvas.height);
      const mapped = screenToArena(renderer, clientX, clientY);
      assert.ok(Math.abs(mapped.x - ax) < 1e-4, `squeezed rect x drift: expected ${ax}, got ${mapped.x}`);
      assert.ok(Math.abs(mapped.y - ay) < 1e-4, `squeezed rect y drift: expected ${ay}, got ${mapped.y}`);
    }
  });
});
