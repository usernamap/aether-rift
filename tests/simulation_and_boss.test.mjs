import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ARENA_W,
  ARENA_H,
  PLAYER_RADIUS,
  DASH_COOLDOWN_TICKS,
  CHRONO_TIME_SCALE,
  CHRONO_GRAZE_GAIN,
  DIFFICULTIES,
  INPUT_BITS,
} from '../src/engine/constants.js';

import { createPRNG } from '../src/engine/prng.js';
import { createEnemy, createBullet } from '../src/engine/entities.js';
import {
  UPGRADE_CATALOG,
  SYNERGY_CATALOG,
  ASCENSION_CATALOG,
  PACT_CATALOG,
  rollUpgradeChoices,
  applyUpgrade,
} from '../src/engine/upgrades.js';
import { getWaveConfig } from '../src/engine/waves.js';
import {
  createSimulation,
  stepSimulation,
  chooseUpgrade,
  chooseAnomaly,
  rerollUpgradeDraft,
  banishUpgradeChoice,
  getSimulationSummary,
} from '../src/engine/simulation.js';

function getPylonWorldPos(boss, pylon) {
  if (typeof pylon.x === 'number' && typeof pylon.y === 'number') {
    return { x: pylon.x, y: pylon.y };
  }
  const angle = typeof pylon.angle === 'number' ? pylon.angle : 0;
  const dist = pylon.orbitRadius ?? pylon.dist ?? pylon.distance ?? 80;
  return {
    x: boss.x + Math.cos(angle) * dist,
    y: boss.y + Math.sin(angle) * dist,
  };
}

function isPylonAlive(pylon) {
  if (pylon.alive === false || pylon.destroyed === true) return false;
  return (pylon.hp ?? 0) > 0;
}

function clearCurrentWaveToDraft(sim, { resolveAnomaly = false } = {}) {
  sim.enemies.length = 0;
  sim.wavePendingSpawns.length = 0;
  sim.boss = null;
  const allEvents = [];
  for (let i = 0; i < 360; i += 1) {
    if (sim.status === 'upgrade_draft') break;
    if (sim.status === 'anomaly_event') {
      if (resolveAnomaly) {
        assert.equal(chooseAnomaly(sim, 0, allEvents), true);
        break;
      }
      break;
    }
    sim.player.hp = sim.player.maxHp;
    const ev = stepSimulation(sim, { buttons: 0, aimAngle: 0 }, []);
    allEvents.push(...ev);
  }
  return allEvents;
}

describe('Simulation Mechanics & Player Controls', () => {
  it('initializes standard and hardcore difficulties cleanly and exposes summary', () => {
    const std = createSimulation({ seed: 100, difficulty: 'standard', mode: 'arcade' });
    const hc = createSimulation({ seed: 100, difficulty: 'hardcore', mode: 'daily' });

    assert.equal(std.status, 'playing');
    assert.equal(std.tick, 0);
    assert.equal(std.player.hp, DIFFICULTIES.standard.hp);
    assert.equal(std.player.maxHp, DIFFICULTIES.standard.hp);

    assert.equal(hc.player.hp, DIFFICULTIES.hardcore.hp);
    assert.equal(hc.player.maxHp, DIFFICULTIES.hardcore.hp);
    assert.equal(hc.mode, 'daily');

    const summary = getSimulationSummary(std);
    assert.equal(summary.seed, 100);
    assert.equal(summary.difficulty, 'standard');
    assert.equal(summary.hp, DIFFICULTIES.standard.hp);
    assert.equal(summary.status, 'playing');
    assert.match(summary.stateHash, /^[0-9a-f]{8}$/);
  });

  it('handles player movement, arena clamping, and firing', () => {
    const sim = createSimulation({ seed: 101, difficulty: 'standard' });
    const startX = sim.player.x;
    const startY = sim.player.y;

    // Move RIGHT for 15 ticks
    for (let i = 0; i < 15; i += 1) {
      stepSimulation(sim, { buttons: INPUT_BITS.RIGHT, aimAngle: 0 }, []);
    }
    assert.ok(sim.player.x > startX + 30, `expected player.x > ${startX + 30}, got ${sim.player.x}`);

    // Move UP for 15 ticks
    for (let i = 0; i < 15; i += 1) {
      stepSimulation(sim, { buttons: INPUT_BITS.UP, aimAngle: 0 }, []);
    }
    assert.ok(sim.player.y < startY - 30, `expected player.y < ${startY - 30}, got ${sim.player.y}`);

    // Hold FIRE aiming right (angle 0)
    const fireEvents = [];
    for (let i = 0; i < 15; i += 1) {
      stepSimulation(sim, { buttons: INPUT_BITS.FIRE, aimAngle: 0 }, fireEvents);
    }
    assert.ok(fireEvents.some((e) => e.type === 'player_shoot'), 'expected player_shoot event');
    const playerBullets = sim.bullets.filter((b) => b.owner === 'player');
    assert.ok(playerBullets.length >= 1, 'expected at least 1 active player bullet');
    assert.ok(playerBullets.some((b) => b.vx > 0), 'aimAngle=0 bullet should travel +x');

    // Arena clamping when holding LEFT continuously
    for (let i = 0; i < 200; i += 1) {
      if (sim.status === 'anomaly_event') chooseAnomaly(sim, 0);
      if (sim.status === 'upgrade_draft') chooseUpgrade(sim, 0);
      sim.player.hp = sim.player.maxHp;
      stepSimulation(sim, { buttons: INPUT_BITS.LEFT, aimAngle: Math.PI }, []);
    }
    assert.ok(sim.player.x >= PLAYER_RADIUS && sim.player.x <= ARENA_W - PLAYER_RADIUS);
    assert.ok(sim.player.y >= PLAYER_RADIUS && sim.player.y <= ARENA_H - PLAYER_RADIUS);
  });

  it('enforces Phase-Dash i-frames and cooldown', () => {
    const sim = createSimulation({ seed: 202, difficulty: 'standard' });
    sim.player.invulnTicks = 0;
    sim.player.dashCooldown = 0;

    // Trigger Phase-Dash
    const dashEvents = stepSimulation(sim, { buttons: INPUT_BITS.DASH | INPUT_BITS.RIGHT, aimAngle: 0 }, []);
    assert.ok(dashEvents.some((e) => e.type === 'player_dash'), 'expected player_dash event');
    assert.ok(sim.player.dashTicks > 0, 'dashTicks should be active');
    assert.ok(sim.player.invulnTicks > 0, 'i-frames should be active during Phase-Dash');
    assert.ok(sim.player.dashCooldown > 0, 'dashCooldown should be set');

    // Inject enemy bullet directly on player during i-frames -> MUST NOT take damage
    const hpBefore = sim.player.hp;
    sim.bullets.push(
      createBullet(sim.nextEntityId++, 'enemy', sim.player.x, sim.player.y, 0, 0, 10, 1, '#ff3366', {}),
    );
    const iframeEvents = stepSimulation(sim, { buttons: INPUT_BITS.RIGHT, aimAngle: 0 }, []);
    assert.equal(sim.player.hp, hpBefore, 'Phase-Dash i-frames must prevent bullet damage');
    assert.ok(!iframeEvents.some((e) => e.type === 'player_hit'), 'no player_hit during i-frames');

    // Attempting second dash during cooldown must not fire
    const cooldownEvents = stepSimulation(sim, { buttons: INPUT_BITS.DASH | INPUT_BITS.LEFT, aimAngle: 0 }, []);
    assert.ok(!cooldownEvents.some((e) => e.type === 'player_dash'), 'cannot dash while on cooldown');

    // Wait out full cooldown
    for (let i = 0; i < DASH_COOLDOWN_TICKS + 10; i += 1) {
      if (sim.status === 'anomaly_event') chooseAnomaly(sim, 0);
      if (sim.status === 'upgrade_draft') chooseUpgrade(sim, 0);
      sim.player.hp = sim.player.maxHp;
      stepSimulation(sim, { buttons: 0, aimAngle: 0 }, []);
    }
    assert.equal(sim.player.dashCooldown, 0);

    const secondDashEvents = stepSimulation(sim, { buttons: INPUT_BITS.DASH | INPUT_BITS.LEFT, aimAngle: 0 }, []);
    assert.ok(secondDashEvents.some((e) => e.type === 'player_dash'), 'dash should trigger once cooldown expires');
  });

  it('detects Graze -> charges Chrono -> activates Chrono-Shift time dilation and drains gauge', () => {
    const sim = createSimulation({ seed: 303, difficulty: 'standard' });
    sim.bullets.length = 0;
    sim.player.invulnTicks = 0;
    sim.player.chrono = 0;
    sim.player.grazeCount = 0;

    // Place 4 enemy bullets strictly inside graze halo (dist = 24, outside hitbox 11+4=15, inside graze 38+4=42)
    const offsets = [
      [24, 0, 0, 30],
      [-24, 0, 0, -30],
      [0, 24, -30, 0],
      [0, -24, 30, 0],
    ];
    for (const [dx, dy, vx, vy] of offsets) {
      sim.bullets.push(
        createBullet(
          sim.nextEntityId++,
          'enemy',
          sim.player.x + dx,
          sim.player.y + dy,
          vx,
          vy,
          4,
          1,
          '#ff4488',
          {},
        ),
      );
    }

    const grazeEvents = [];
    for (let i = 0; i < 2; i += 1) {
      stepSimulation(sim, { buttons: 0, aimAngle: 0 }, grazeEvents);
    }

    assert.ok(grazeEvents.some((e) => e.type === 'player_graze'), 'expected player_graze event');
    assert.ok(sim.player.grazeCount >= 1, `expected grazeCount >= 1, got ${sim.player.grazeCount}`);
    assert.ok(
      sim.player.chrono >= CHRONO_GRAZE_GAIN,
      `expected chrono >= ${CHRONO_GRAZE_GAIN}, got ${sim.player.chrono}`,
    );

    // Activate Chrono-Shift
    const startEvents = stepSimulation(sim, { buttons: INPUT_BITS.CHRONO, aimAngle: 0 }, []);
    assert.equal(sim.player.chronoActive, true);
    assert.equal(sim.timeScale, CHRONO_TIME_SCALE);
    assert.ok(startEvents.some((e) => e.type === 'chrono_start'), 'expected chrono_start event');

    // Hold Chrono-Shift -> verify drain
    const chronoAfterStart = sim.player.chrono;
    for (let i = 0; i < 10; i += 1) {
      stepSimulation(sim, { buttons: INPUT_BITS.CHRONO, aimAngle: 0 }, []);
    }
    assert.ok(sim.player.chrono < chronoAfterStart, 'Chrono gauge must drain while Chrono-Shift is active');

    // Release Chrono-Shift -> returns to normal time scale
    const endEvents = stepSimulation(sim, { buttons: 0, aimAngle: 0 }, []);
    assert.equal(sim.player.chronoActive, false);
    assert.equal(sim.timeScale, 1.0);
    assert.ok(endEvents.some((e) => e.type === 'chrono_end'), 'expected chrono_end event');
  });

  it('registers enemy kills, score increments, and combo tracking', () => {
    const sim = createSimulation({ seed: 404, difficulty: 'standard' });
    sim.enemies.length = 0;
    const target = createEnemy(
      sim.nextEntityId++,
      'swarm',
      sim.player.x + 95,
      sim.player.y,
      1,
      sim.difficultyConfig,
    );
    sim.enemies.push(target);

    const events = [];
    for (let i = 0; i < 150 && sim.kills < 1; i += 1) {
      sim.player.hp = sim.player.maxHp;
      const aimAngle = Math.atan2(target.y - sim.player.y, target.x - sim.player.x);
      stepSimulation(sim, { buttons: INPUT_BITS.FIRE, aimAngle }, events);
    }

    assert.ok(events.some((e) => e.type === 'enemy_hit'), 'expected enemy_hit event');
    assert.ok(events.some((e) => e.type === 'enemy_kill'), 'expected enemy_kill event');
    assert.ok(sim.kills >= 1);
    assert.ok(sim.score > 0);
    assert.ok(sim.player.combo >= 1);
  });
});

describe('Wave Clear, Upgrade Draft & Upgrade Modifiers', () => {
  it('exposes all 18 Tier-1 tactical upgrades (plus V2 catalogs) and drafts 3 deterministic choices', () => {
    const requiredIds = [
      // Original 8 V1 modules
      'forked_plasma',
      'gravity_tether',
      'chrono_leech',
      'grazing_nova',
      'ricochet_prism',
      'overdrive_drones',
      'phase_capacitor',
      'hull_nanites',
      // 10 V2 modules
      'void_anchor',
      'arc_conduit',
      'kinetic_thruster',
      'reactive_plating',
      'singularity_lance',
      'temporal_echo',
      'plasma_capacitor',
      'magnetic_harvester',
      'quantum_crit',
      'aegis_shroud',
    ];
    assert.equal(UPGRADE_CATALOG.length, 18);
    assert.equal(SYNERGY_CATALOG.length, 6);
    assert.equal(ASCENSION_CATALOG.length, 5);
    assert.equal(PACT_CATALOG.length, 4);
    const catalogIds = UPGRADE_CATALOG.map((u) => u.id);
    for (const id of requiredIds) {
      assert.ok(catalogIds.includes(id), `missing upgrade in catalog: ${id}`);
    }

    const r1 = rollUpgradeChoices(createPRNG(555), {}, 3);
    const r2 = rollUpgradeChoices(createPRNG(555), {}, 3);
    assert.equal(r1.length, 3);
    assert.deepEqual(r1.map((u) => u.id), r2.map((u) => u.id));
    assert.equal(new Set(r1.map((u) => u.id)).size, 3, 'draft choices must be unique');
  });

  it('transitions wave clear -> upgrade_draft -> chooseUpgrade and starts next wave', () => {
    const sim = createSimulation({ seed: 505, difficulty: 'standard' });
    const clearEvents = clearCurrentWaveToDraft(sim);

    assert.equal(sim.status, 'upgrade_draft');
    assert.equal(sim.pendingUpgrades.length, 3);
    assert.ok(clearEvents.some((e) => e.type === 'wave_clear'), 'expected wave_clear event');
    assert.ok(clearEvents.some((e) => e.type === 'upgrade_offer'), 'expected upgrade_offer event');

    // Out-of-bounds picks must fail safely
    assert.equal(chooseUpgrade(sim, -1, []), false);
    assert.equal(chooseUpgrade(sim, 99, []), false);
    assert.equal(sim.status, 'upgrade_draft');

    // Reroll & Banish work cleanly during upgrade_draft
    const rerollsBefore = sim.player.rerolls;
    const banishesBefore = sim.player.banishes;
    const draftEvents = [];
    assert.equal(rerollUpgradeDraft(sim, draftEvents), true);
    assert.equal(sim.player.rerolls, rerollsBefore - 1);
    assert.ok(draftEvents.some((e) => e.type === 'upgrade_reroll'));

    const banishedId = sim.pendingUpgrades[0].id;
    assert.equal(banishUpgradeChoice(sim, 0, draftEvents), true);
    assert.equal(sim.player.banishes, banishesBefore - 1);
    assert.ok(sim.player.banishedIds.includes(banishedId));
    assert.ok(draftEvents.some((e) => e.type === 'upgrade_banish'));

    // Valid pick resumes playing & advances to Wave 2
    const chosenId = sim.pendingUpgrades[1].id;
    const pickEvents = [];
    const ok = chooseUpgrade(sim, 1, pickEvents);
    assert.equal(ok, true);
    assert.equal(sim.status, 'playing');
    assert.equal(sim.wave, 2);
    assert.equal(sim.upgradeHistory.length, 1);
    assert.equal(sim.upgradeHistory[0].index, 1);
    assert.equal(sim.upgradeHistory[0].id, chosenId);
    assert.ok(pickEvents.some((e) => e.type === 'upgrade_pick'), 'expected upgrade_pick event');
  });

  it('applies hull_nanites, forked_plasma, ricochet_prism, and overdrive_drones effects in simulation', () => {
    // 1. hull_nanites (+1 Max HP and +1 HP restore)
    const simHull = createSimulation({ seed: 511, difficulty: 'standard' });
    simHull.player.hp = 2;
    const origMaxHp = simHull.player.maxHp;
    applyUpgrade(simHull.player, 'hull_nanites');
    assert.equal(simHull.player.maxHp, origMaxHp + 1);
    assert.equal(simHull.player.hp, 3);

    // 2. forked_plasma (spawns extra angled plasma bullets per shot)
    const simBase = createSimulation({ seed: 512, difficulty: 'standard' });
    const simFork = createSimulation({ seed: 512, difficulty: 'standard' });
    applyUpgrade(simFork.player, 'forked_plasma');

    simBase.bullets.length = 0;
    simFork.bullets.length = 0;
    simBase.player.fireCooldown = 0;
    simFork.player.fireCooldown = 0;

    stepSimulation(simBase, { buttons: INPUT_BITS.FIRE, aimAngle: 0 }, []);
    stepSimulation(simFork, { buttons: INPUT_BITS.FIRE, aimAngle: 0 }, []);

    const baseShotCount = simBase.bullets.filter((b) => b.owner === 'player').length;
    const forkShotCount = simFork.bullets.filter((b) => b.owner === 'player').length;
    assert.ok(baseShotCount >= 1);
    assert.ok(
      forkShotCount > baseShotCount,
      `forked_plasma should spawn more bullets (${forkShotCount}) than baseline (${baseShotCount})`,
    );

    // 3. ricochet_prism (player bullet bounces off arena wall instead of despawning)
    const simRico = createSimulation({ seed: 513, difficulty: 'standard' });
    simRico.enemies.length = 0;
    simRico.bullets.length = 0;
    applyUpgrade(simRico.player, 'ricochet_prism');
    simRico.player.x = ARENA_W - 40;
    simRico.player.y = ARENA_H / 2;
    simRico.player.fireCooldown = 0;

    // Fire one shot straight into the right wall
    stepSimulation(simRico, { buttons: INPUT_BITS.FIRE, aimAngle: 0 }, []);
    let sawRebound = false;
    for (let i = 0; i < 30; i += 1) {
      stepSimulation(simRico, { buttons: 0, aimAngle: 0 }, []);
      if (simRico.bullets.some((b) => b.owner === 'player' && b.vx < 0)) {
        sawRebound = true;
        break;
      }
    }
    assert.equal(sawRebound, true, 'ricochet_prism should bounce player bullet off right wall (vx < 0)');

    // 4. overdrive_drones (spawns orbital drone(s) that operate during simulation)
    const simDrone = createSimulation({ seed: 514, difficulty: 'standard' });
    assert.equal(simDrone.player.drones.length, 0);
    applyUpgrade(simDrone.player, 'overdrive_drones');
    assert.ok(simDrone.player.drones.length >= 1, 'overdrive_drones should spawn at least one drone');
    for (let i = 0; i < 25; i += 1) {
      stepSimulation(simDrone, { buttons: INPUT_BITS.FIRE, aimAngle: 0 }, []);
    }
    assert.ok(simDrone.player.drones.length >= 1);
  });
});

describe('Wave 3 Boss (THE SINGULARITY ARCHITECT) & Game Over', () => {
  it('spawns Wave 3 boss, damages/breaks pylons, transitions phases 1 -> 2 -> 3, and kills boss', () => {
    assert.equal(getWaveConfig(1, DIFFICULTIES.standard).isBossWave, false);
    assert.equal(getWaveConfig(3, DIFFICULTIES.standard).isBossWave, true);

    const sim = createSimulation({ seed: 606, difficulty: 'standard' });

    // Advance Wave 1 -> Wave 2 -> Wave 3 (handling V2 Wave 2 anomaly_event -> chooseAnomaly -> upgrade_draft!)
    clearCurrentWaveToDraft(sim);
    assert.equal(sim.status, 'upgrade_draft');
    assert.equal(chooseUpgrade(sim, 0), true);
    assert.equal(sim.wave, 2);

    const spawnEvents = [];
    const wave2ClearEvents = clearCurrentWaveToDraft(sim, { resolveAnomaly: false });
    assert.equal(sim.status, 'anomaly_event', 'Wave 2 clear should trigger a Sector Anomaly dilemma');
    assert.ok(sim.pendingAnomaly && Array.isArray(sim.pendingAnomaly.choices) && sim.pendingAnomaly.choices.length === 2);
    assert.ok(wave2ClearEvents.some((e) => e.type === 'anomaly_offer'), 'expected anomaly_offer event');

    // Invalid anomaly indices must be rejected safely
    assert.equal(chooseAnomaly(sim, -1, []), false);
    assert.equal(chooseAnomaly(sim, 99, []), false);
    assert.equal(sim.status, 'anomaly_event');

    // Resolving anomaly transitions cleanly into upgrade_draft
    assert.equal(chooseAnomaly(sim, 0, spawnEvents), true);
    assert.ok(spawnEvents.some((e) => e.type === 'anomaly_resolve'), 'expected anomaly_resolve event');
    assert.equal(sim.status, 'upgrade_draft', 'chooseAnomaly should transition into upgrade_draft');
    assert.equal(sim.pendingUpgrades.length, 3);

    assert.equal(chooseUpgrade(sim, 0, spawnEvents), true);
    assert.equal(sim.wave, 3);

    // Step until Boss spawns (if not already spawned immediately on wave start)
    for (let i = 0; i < 300 && !sim.boss; i += 1) {
      sim.player.hp = sim.player.maxHp;
      stepSimulation(sim, { buttons: 0, aimAngle: 0 }, spawnEvents);
    }

    assert.ok(sim.boss, 'expected boss to spawn on Wave 3');
    assert.equal(sim.boss.name, 'THE SINGULARITY ARCHITECT');
    assert.equal(sim.boss.phase, 1);
    assert.ok(sim.boss.hp > 0 && sim.boss.maxHp > 0);
    assert.ok(Array.isArray(sim.boss.pylons) && sim.boss.pylons.length > 0, 'boss should have orbital pylons');
    assert.ok(spawnEvents.some((e) => e.type === 'boss_spawn'), 'expected boss_spawn event');

    // Damage and destroy orbital pylons via real player bullets through stepSimulation
    const firstPylon = sim.boss.pylons[0];
    const initialPylonHp = firstPylon.hp;
    const pylonEvents = [];

    // First deal partial damage to pylon 0 to verify damage tracking
    {
      const pos = getPylonWorldPos(sim.boss, firstPylon);
      sim.bullets.push(
        createBullet(
          sim.nextEntityId++,
          'player',
          pos.x,
          pos.y,
          0,
          0,
          14,
          Math.max(1, Math.floor(initialPylonHp * 0.4)),
          '#00f0ff',
          {},
        ),
      );
      stepSimulation(sim, { buttons: 0, aimAngle: 0 }, pylonEvents);
      assert.ok(
        firstPylon.hp < initialPylonHp,
        `expected pylon HP (${firstPylon.hp}) < initial (${initialPylonHp})`,
      );
    }

    // Break all active pylons
    for (let t = 0; t < 180; t += 1) {
      sim.player.hp = sim.player.maxHp;
      sim.player.invulnTicks = 30;
      const alivePylons = sim.boss.pylons.filter(isPylonAlive);
      if (alivePylons.length === 0) break;
      const p = alivePylons[0];
      const pos = getPylonWorldPos(sim.boss, p);
      sim.bullets.push(
        createBullet(sim.nextEntityId++, 'player', pos.x, pos.y, 0, 0, 16, Math.max(25, p.hp + 10), '#00f0ff', {}),
      );
      stepSimulation(sim, { buttons: 0, aimAngle: 0 }, pylonEvents);
    }

    assert.ok(pylonEvents.some((e) => e.type === 'boss_pylon_break'), 'expected boss_pylon_break event');
    assert.equal(sim.boss.pylons.filter(isPylonAlive).length, 0, 'all initial pylons should be destroyed');

    // Drive boss through Phase 1 -> Phase 2 -> Phase 3 -> boss_kill via player bullets
    const seenPhases = new Set([sim.boss.phase]);
    const bossEvents = [];
    const perShotDamage = Math.max(12, Math.ceil(sim.boss.maxHp * 0.05));

    for (let t = 0; t < 360; t += 1) {
      if (!sim.boss || sim.boss.hp <= 0 || bossEvents.some((e) => e.type === 'boss_kill')) break;
      sim.player.hp = sim.player.maxHp;
      sim.player.invulnTicks = 30;

      // Destroy any newly regenerated pylons if present
      const activePylon = sim.boss.pylons?.find(isPylonAlive);
      if (activePylon) {
        const pos = getPylonWorldPos(sim.boss, activePylon);
        sim.bullets.push(
          createBullet(
            sim.nextEntityId++,
            'player',
            pos.x,
            pos.y,
            0,
            0,
            16,
            Math.max(25, activePylon.hp + 10),
            '#00f0ff',
            {},
          ),
        );
      } else {
        sim.bullets.push(
          createBullet(
            sim.nextEntityId++,
            'player',
            sim.boss.x,
            sim.boss.y,
            0,
            0,
            18,
            perShotDamage,
            '#00f0ff',
            {},
          ),
        );
      }

      stepSimulation(sim, { buttons: 0, aimAngle: 0 }, bossEvents);
      if (sim.boss) seenPhases.add(sim.boss.phase);
    }

    assert.ok(seenPhases.has(1), 'expected Phase 1');
    assert.ok(seenPhases.has(2), `expected Phase 2 transition, saw phases ${[...seenPhases]}`);
    assert.ok(seenPhases.has(3), `expected Phase 3 transition, saw phases ${[...seenPhases]}`);
    assert.ok(
      bossEvents.filter((e) => e.type === 'boss_phase').length >= 2,
      'expected at least two boss_phase events (1->2 and 2->3)',
    );
    assert.ok(bossEvents.some((e) => e.type === 'boss_kill'), 'expected boss_kill event');
  });

  it('transitions cleanly to game_over when player HP reaches 0', () => {
    const sim = createSimulation({ seed: 707, difficulty: 'hardcore' });
    assert.equal(sim.player.hp, 3);
    sim.bullets.length = 0;

    const allEvents = [];
    for (let t = 0; t < 360 && sim.status !== 'game_over'; t += 1) {
      if (sim.status === 'anomaly_event') chooseAnomaly(sim, 0);
      if (sim.status === 'upgrade_draft') chooseUpgrade(sim, 0);
      if (sim.player.invulnTicks === 0) {
        sim.bullets.push(
          createBullet(sim.nextEntityId++, 'enemy', sim.player.x, sim.player.y, 0, 0, 12, 1, '#ff2255', {}),
        );
      }
      stepSimulation(sim, { buttons: 0, aimAngle: 0 }, allEvents);
    }

    const hitCount = allEvents.filter((e) => e.type === 'player_hit').length;
    assert.ok(hitCount >= 3, `hardcore player with 3 HP should take >= 3 hits, got ${hitCount}`);
    assert.equal(sim.player.hp, 0);
    assert.equal(sim.status, 'game_over');
    assert.ok(allEvents.some((e) => e.type === 'game_over'), 'expected game_over event');

    // Stepping after game_over preserves terminal state
    const tickAtGameOver = sim.tick;
    for (let i = 0; i < 5; i += 1) {
      stepSimulation(sim, { buttons: INPUT_BITS.FIRE | INPUT_BITS.RIGHT, aimAngle: 0 }, []);
    }
    assert.equal(sim.status, 'game_over');
    assert.equal(sim.player.hp, 0);
    assert.ok(sim.tick >= tickAtGameOver);
  });
});
