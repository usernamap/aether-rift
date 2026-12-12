import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ARENA_W, ARENA_H, INPUT_BITS } from '../src/engine/constants.js';
import { createEnemy, createBullet, createGravityWell } from '../src/engine/entities.js';
import {
  createSimulation,
  stepSimulation,
  chooseUpgrade,
  chooseAnomaly,
} from '../src/engine/simulation.js';
import { createAIPilot, computeAIInput } from '../src/engine/aiPilot.js';

const ENEMY_KINDS = ['swarm', 'sniper', 'weaver', 'fractal', 'juggernaut', 'lancer', 'prism', 'leech'];

/**
 * Ensures the live simulation sustains >= targetEntities active entities
 * (bullets + enemies + gravity wells) without dying or pausing in draft.
 */
function maintainHighEntityLoad(sim, targetEntities = 1240) {
  if (sim.status === 'anomaly_event') {
    chooseAnomaly(sim, 0);
  }
  if (sim.status === 'upgrade_draft') {
    chooseUpgrade(sim, 0);
  }
  sim.player.hp = sim.player.maxHp;
  sim.player.invulnTicks = 60;

  // Keep 6 active gravity wells (3 attractors + 3 repulsors, respecting MAX_WELLS=6)
  while (sim.wells.length < 6) {
    const idx = sim.wells.length;
    const x = 220 + (idx % 3) * 420;
    const y = idx < 3 ? 220 : 500;
    const sign = idx % 2 === 0 ? 1 : -1;
    sim.wells.push(createGravityWell(sim.nextEntityId++, x, y, 9000, 190, sign, 4000));
  }

  // Keep >= 80 active enemies distributed across arena
  while (sim.enemies.length < 80) {
    const i = sim.enemies.length;
    const kind = ENEMY_KINDS[i % ENEMY_KINDS.length];
    const x = 90 + ((i * 137) % (ARENA_W - 180));
    const y = 80 + ((i * 89) % (ARENA_H - 160));
    sim.enemies.push(createEnemy(sim.nextEntityId++, kind, x, y, 2, sim.difficultyConfig));
  }

  // Top up active bullets (mix of enemy & player projectiles) to exceed targetEntities
  const currentTotal = sim.bullets.length + sim.enemies.length + sim.wells.length;
  const neededBullets = Math.max(0, targetEntities - currentTotal);
  for (let i = 0; i < neededBullets; i += 1) {
    const id = sim.nextEntityId++;
    const owner = (id & 3) === 0 ? 'player' : 'enemy';
    const x = 90 + ((id * 193) % (ARENA_W - 180));
    const y = 70 + ((id * 127) % (ARENA_H - 140));
    const angle = ((id % 360) * Math.PI) / 180;
    const speed = 55 + (id % 75);
    const vx = Math.cos(angle) * speed;
    const vy = Math.sin(angle) * speed;
    const color = owner === 'player' ? '#00f0ff' : '#ff3388';
    sim.bullets.push(createBullet(id, owner, x, y, vx, vy, 4, 1, color, {}));
  }
}

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(sortedValues.length - 1, Math.floor((p / 100) * sortedValues.length));
  return sortedValues[idx];
}

describe('Headless Performance Stress Benchmark (>= 1,200 entities x 1,200 ticks)', () => {
  it('sustains >= 1,200 active entities for 1,200 ticks with mean < 8 ms/tick and p95 < 12 ms/tick', () => {
    const sim = createSimulation({ seed: 99999, difficulty: 'hardcore', mode: 'arcade' });
    const events = [];

    // JIT warmup (60 unmeasured ticks at full target load)
    for (let w = 0; w < 60; w += 1) {
      maintainHighEntityLoad(sim, 1240);
      events.length = 0;
      stepSimulation(
        sim,
        {
          buttons: INPUT_BITS.FIRE | (w % 2 === 0 ? INPUT_BITS.RIGHT : INPUT_BITS.LEFT),
          aimAngle: ((w * 0.2) % (Math.PI * 2)) - Math.PI,
        },
        events,
      );
    }

    const MEASURED_TICKS = 1200;
    const timingsMs = new Float64Array(MEASURED_TICKS);
    let minEntities = Infinity;
    let maxEntities = 0;
    let sumEntities = 0;
    let peakGridInsertions = 0;
    let totalEvents = 0;

    for (let t = 0; t < MEASURED_TICKS; t += 1) {
      maintainHighEntityLoad(sim, 1240);
      const activeCount = sim.bullets.length + sim.enemies.length + sim.wells.length;
      if (activeCount < minEntities) minEntities = activeCount;
      if (activeCount > maxEntities) maxEntities = activeCount;
      sumEntities += activeCount;

      const input = {
        buttons:
          INPUT_BITS.FIRE |
          (t % 120 < 60 ? INPUT_BITS.RIGHT : INPUT_BITS.LEFT) |
          (t % 90 < 45 ? INPUT_BITS.DOWN : INPUT_BITS.UP),
        aimAngle: ((t * 0.09) % (Math.PI * 2)) - Math.PI,
      };

      events.length = 0;
      const t0 = performance.now();
      stepSimulation(sim, input, events);
      const elapsed = performance.now() - t0;

      timingsMs[t] = elapsed;
      totalEvents += events.length;

      const gStats = sim.grid.stats();
      if (gStats.totalInsertions > peakGridInsertions) {
        peakGridInsertions = gStats.totalInsertions;
      }
    }

    const sorted = Array.from(timingsMs).sort((a, b) => a - b);
    const totalMs = sorted.reduce((acc, v) => acc + v, 0);
    const meanMs = totalMs / MEASURED_TICKS;
    const p50Ms = percentile(sorted, 50);
    const p95Ms = percentile(sorted, 95);
    const p99Ms = percentile(sorted, 99);
    const maxMs = sorted[sorted.length - 1];

    const metrics = {
      ticks: MEASURED_TICKS,
      min_entities: minEntities,
      avg_entities: Number((sumEntities / MEASURED_TICKS).toFixed(1)),
      max_entities: maxEntities,
      peak_grid_insertions: peakGridInsertions,
      total_events: totalEvents,
      mean_ms: Number(meanMs.toFixed(4)),
      p50_ms: Number(p50Ms.toFixed(4)),
      p95_ms: Number(p95Ms.toFixed(4)),
      p99_ms: Number(p99Ms.toFixed(4)),
      max_ms: Number(maxMs.toFixed(4)),
      total_ms: Number(totalMs.toFixed(2)),
      fps_equivalent: Number((1000 / Math.max(meanMs, 1e-6)).toFixed(1)),
    };

    console.log(`PERF_STRESS_JSON:${JSON.stringify(metrics)}`);

    assert.ok(minEntities >= 1200, `expected >= 1200 active entities every tick, min was ${minEntities}`);
    assert.ok(Number.isFinite(sim.player.x) && Number.isFinite(sim.player.y), 'player coords must remain finite');
    assert.ok(
      sim.bullets.every((b) => Number.isFinite(b.x) && Number.isFinite(b.y)),
      'all bullet coords must remain finite under high gravity-well load',
    );
    assert.ok(meanMs < 8, `expected mean_ms < 8 ms/tick, got ${meanMs.toFixed(4)} ms`);
    assert.ok(p95Ms < 12, `expected p95_ms < 12 ms/tick, got ${p95Ms.toFixed(4)} ms`);
  });

  it('keeps 60 Hz deterministic AI Pilot (computeAIInput) well below 2 ms/tick under heavy bullet-hell load', () => {
    const sim = createSimulation({ seed: 24680, difficulty: 'hardcore', mode: 'arcade' });
    const pilot = createAIPilot({ posture: 'AGGRESSIVE', personality: 'TRYHARD' });
    const events = [];

    // Warmup under heavy 400-entity load
    for (let w = 0; w < 30; w += 1) {
      maintainHighEntityLoad(sim, 420);
      const ai = computeAIInput(sim, pilot);
      events.length = 0;
      stepSimulation(sim, ai, events);
    }

    const SAMPLES = 300;
    const aiTimings = new Float64Array(SAMPLES);
    for (let t = 0; t < SAMPLES; t += 1) {
      maintainHighEntityLoad(sim, 420);
      const t0 = performance.now();
      const ai = computeAIInput(sim, pilot);
      aiTimings[t] = performance.now() - t0;

      assert.ok(Number.isInteger(ai.buttons) && ai.buttons >= 0 && ai.buttons <= 0x7f);
      assert.ok(Number.isInteger(ai.aimByte) && ai.aimByte >= 0 && ai.aimByte <= 255);
      assert.ok(Number.isFinite(ai.telemetry.dangerLevel));

      events.length = 0;
      stepSimulation(sim, ai, events);
    }

    const sorted = Array.from(aiTimings).sort((a, b) => a - b);
    const meanMs = sorted.reduce((acc, v) => acc + v, 0) / SAMPLES;
    const p95Ms = percentile(sorted, 95);
    assert.ok(meanMs < 2.0, `expected AI computeAIInput mean < 2.0 ms/tick, got ${meanMs.toFixed(4)} ms`);
    assert.ok(p95Ms < 4.0, `expected AI computeAIInput p95 < 4.0 ms/tick, got ${p95Ms.toFixed(4)} ms`);
  });
});
