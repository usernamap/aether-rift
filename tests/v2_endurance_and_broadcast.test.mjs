import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  ARENA_W,
  ARENA_H,
  INPUT_BITS,
  AI_POSTURES,
  DRAFT_ACTION_KINDS,
  DIFFICULTIES,
} from '../src/engine/constants.js';
import { createPRNG, computeStateHash } from '../src/engine/prng.js';
import {
  BIOMES,
  SECTOR_MUTATORS,
  getBiomeById,
  getMutatorById,
  getBiomeForWave,
  rollSectorMutator,
} from '../src/engine/biomes.js';
import {
  SPEAKERS,
  LORE_CODEX,
  ANOMALY_EVENTS,
  getLoreById,
  getTransmissionForEvent,
  rollAnomalyEvent,
  checkLoreUnlocks,
} from '../src/engine/narrative.js';
import {
  UPGRADE_CATALOG,
  SYNERGY_CATALOG,
  ASCENSION_CATALOG,
  PACT_CATALOG,
  getUpgradeById,
  getAvailableSynergies,
  getTotalAscensionLevel,
  getDashCooldownTicks,
  getPlayerDamageMultiplier,
  getPlayerBossDamageMultiplier,
  getPlayerFireRateMultiplier,
  getPlayerSpeedMultiplier,
  getPlayerScoreMultiplier,
  getPlayerCritStats,
  getPlayerGrazeRadius,
  getPlayerMaxChrono,
  getPlayerChronoTimeScale,
  getChronoDrainMultiplier,
  getGrazingNovaThreshold,
  rollUpgradeChoices,
  applyUpgrade,
} from '../src/engine/upgrades.js';
import {
  ENEMY_ARCHETYPES,
  ELITE_AFFIXES,
  ELITE_AFFIX_IDS,
  createEnemy,
  createBullet,
} from '../src/engine/entities.js';
import { getWaveConfig } from '../src/engine/waves.js';
import {
  createSimulation,
  stepSimulation,
  chooseUpgrade,
  rerollUpgradeDraft,
  banishUpgradeChoice,
  chooseAnomaly,
  getSimulationSummary,
} from '../src/engine/simulation.js';
import {
  createAIPilot,
  computeAIInput,
  decideAIDraftAction,
  setAIPosture,
  generateLiveCommentary,
} from '../src/engine/aiPilot.js';
import {
  ReplayRecorder,
  decodeReplay,
  verifyReplay,
} from '../src/engine/replay.js';
import {
  STORAGE_KEYS,
  loadLoreCodex,
  saveLoreCodex,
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

function assertDraftInvariants(offers, player, contextLabel) {
  assert.ok(Array.isArray(offers) && offers.length === 3, `${contextLabel}: expected 3 offers, got ${offers?.length}`);
  const seenIds = new Set();
  for (const card of offers) {
    assert.ok(card && typeof card.id === 'string', `${contextLabel}: invalid card object`);
    assert.ok(!seenIds.has(card.id), `${contextLabel}: duplicate card offered (${card.id})`);
    seenIds.add(card.id);

    assert.ok(
      !player.banishedIds.includes(card.id),
      `${contextLabel}: INV-BANISH violated — banished module "${card.id}" was offered!`,
    );

    const def = getUpgradeById(card.id);
    assert.ok(def, `${contextLabel}: unknown upgrade id "${card.id}"`);

    if (card.tier === 1) {
      const owned = player.upgrades[card.id] || 0;
      assert.ok(
        owned < def.maxStacks,
        `${contextLabel}: INV-NO-DEAD-MAX-UPGRADE violated — Tier-1 "${card.id}" offered at ${owned}/${def.maxStacks}!`,
      );
      assert.equal(card.currentStacks, owned, `${contextLabel}: currentStacks drift on ${card.id}`);
      assert.equal(card.nextStacks, owned + 1, `${contextLabel}: nextStacks drift on ${card.id}`);
      assert.ok(card.nextStacks <= def.maxStacks, `${contextLabel}: nextStacks exceeds maxStacks on ${card.id}`);
    } else if (card.tier === 2) {
      assert.ok(
        !player.synergies.includes(card.id),
        `${contextLabel}: already-owned Tier-2 Synergy "${card.id}" re-offered!`,
      );
      assert.equal(card.badgeText, 'OVERCLOCK');
    } else if (card.tier === 3) {
      assert.equal(card.maxStacks, Infinity);
      assert.equal(card.isInfinite, true);
      const ownedAsc = player.ascensions[card.id] || 0;
      assert.equal(card.currentStacks, ownedAsc);
      assert.equal(card.nextStacks, ownedAsc + 1);
      assert.equal(card.badgeText, `ASC +${ownedAsc + 1}`);
    } else if (card.tier === 4) {
      assert.ok(
        !player.pacts.includes(card.id),
        `${contextLabel}: already-owned Tier-4 Void Pact "${card.id}" re-offered!`,
      );
      assert.equal(card.badgeText, 'VOID PACT');
    }
  }
}

function advanceWaveToInteractive(sim, eventsOut = []) {
  sim.enemies.length = 0;
  sim.wavePendingSpawns.length = 0;
  sim.boss = null;
  for (let i = 0; i < 120; i += 1) {
    if (sim.status === 'upgrade_draft' || sim.status === 'anomaly_event') {
      return;
    }
    sim.player.hp = sim.player.maxHp;
    sim.player.invulnTicks = 60;
    stepSimulation(sim, { buttons: 0, aimAngle: 0 }, eventsOut);
  }
  assert.fail(`Wave ${sim.wave} failed to transition to draft/anomaly within 120 ticks (status=${sim.status})`);
}

function isPylonAlive(pylon) {
  return Boolean(pylon && pylon.alive !== false && !pylon.dead && (pylon.hp ?? 0) > 0);
}

describe('V2 Endurance: 60-Wave Zero-x/x-Bug, 3-Tier Buildcrafting, Reroll & Banish', () => {
  it('60 consecutive AI drafts enforce ZERO x/x dead cards, ZERO banished offers, Tier-2 Synergy priority & Tier-3 Ascension scaling', () => {
    const prng = createPRNG(20260417);
    const sim = createSimulation({ seed: 20260417, difficulty: 'standard', mode: 'arcade' });
    const pilot = createAIPilot({ posture: AI_POSTURES.AGGRESSIVE, personality: 'TRYHARD' });

    let tier1Picks = 0;
    let tier2Picks = 0;
    let tier3Picks = 0;
    let tier4Picks = 0;
    let banishesTriggered = 0;
    let rerollsTriggered = 0;
    let synergySlot0Checks = 0;

    let statsAtWave40 = null;

    for (let wave = 1; wave <= 60; wave += 1) {
      sim.wave = wave;
      sim.tick = wave * 120;
      sim.status = 'upgrade_draft';
      // Keep player healthy so AI optimizes buildcraft rather than emergency healing
      sim.player.hp = sim.player.maxHp;
      if (wave % 3 === 0) {
        sim.player.rerolls += 1;
        sim.rerolls = sim.player.rerolls;
      }

      // Cycle posture across late waves (41..60) so AI exercises Offense, Score & Crit Ascensions
      if (wave === 41) setAIPosture(pilot, AI_POSTURES.GRAZE_FARM);
      else if (wave === 48) setAIPosture(pilot, AI_POSTURES.BOSS_BURST);
      else if (wave === 55) setAIPosture(pilot, AI_POSTURES.AGGRESSIVE);

      sim.pendingUpgrades = rollUpgradeChoices(prng, sim.player.upgrades, 3, {
        banishedIds: sim.player.banishedIds,
        wave,
        activeSynergies: sim.player.synergies,
        activePacts: sim.player.pacts,
        ascensions: sim.player.ascensions,
      });

      let draftSteps = 0;
      while (draftSteps < 6) {
        draftSteps += 1;
        assertDraftInvariants(sim.pendingUpgrades, sim.player, `wave=${wave} step=${draftSteps}`);

        // Whenever an unbanished Tier-2 Overclock Synergy is unlocked, slot #0 MUST be a Tier-2 Synergy!
        const unlockedSyns = getAvailableSynergies(sim.player.upgrades, sim.player.synergies).filter(
          (s) => !sim.player.banishedIds.includes(s.id),
        );
        if (unlockedSyns.length > 0) {
          assert.equal(
            sim.pendingUpgrades[0].tier,
            2,
            `wave=${wave}: unlocked Tier-2 Synergy must be prioritized at slot #0`,
          );
          synergySlot0Checks += 1;
        }

        const decision = decideAIDraftAction(sim, pilot);

        if (unlockedSyns.length > 0) {
          assert.equal(decision.kind, 'pick', `wave=${wave}: AI must immediately pick unlocked Tier-2 Synergy`);
          assert.equal(
            sim.pendingUpgrades[decision.index].tier,
            2,
            `wave=${wave}: AI must prioritize Tier-2 Synergy over lower tiers`,
          );
        }

        if (decision.kind === 'reroll' && sim.player.rerolls > 0) {
          const prevRerolls = sim.player.rerolls;
          assert.equal(rerollUpgradeDraft(sim, []), true);
          assert.equal(sim.player.rerolls, prevRerolls - 1);
          rerollsTriggered += 1;
          continue;
        }

        if (decision.kind === 'banish' && sim.player.banishes > 0) {
          const prevBanishes = sim.player.banishes;
          const banishedId = sim.pendingUpgrades[decision.index].id;
          assert.equal(banishUpgradeChoice(sim, decision.index, []), true);
          assert.equal(sim.player.banishes, prevBanishes - 1);
          assert.ok(sim.player.banishedIds.includes(banishedId));
          banishesTriggered += 1;
          continue;
        }

        const picked = sim.pendingUpgrades[decision.index];
        assert.ok(picked, `wave=${wave}: AI returned out-of-bounds pick index ${decision.index}`);
        const applied = applyUpgrade(sim.player, picked.id);
        assert.ok(applied, `wave=${wave}: applyUpgrade failed for ${picked.id}`);
        if (picked.tier === 1) tier1Picks += 1;
        else if (picked.tier === 2) tier2Picks += 1;
        else if (picked.tier === 3) tier3Picks += 1;
        else if (picked.tier === 4) tier4Picks += 1;
        break;
      }

      if (wave === 40) {
        statsAtWave40 = {
          damage: getPlayerDamageMultiplier(sim.player),
          fireRate: getPlayerFireRateMultiplier(sim.player),
          scoreMul: getPlayerScoreMultiplier(sim.player),
          critMult: getPlayerCritStats(sim.player).multiplier,
          grazeR: getPlayerGrazeRadius(sim.player),
          ascLevel: getTotalAscensionLevel(sim.player),
        };
      }
    }

    const statsAtWave60 = {
      damage: getPlayerDamageMultiplier(sim.player),
      fireRate: getPlayerFireRateMultiplier(sim.player),
      scoreMul: getPlayerScoreMultiplier(sim.player),
      critMult: getPlayerCritStats(sim.player).multiplier,
      grazeR: getPlayerGrazeRadius(sim.player),
      ascLevel: getTotalAscensionLevel(sim.player),
    };

    assert.equal(tier1Picks + tier2Picks + tier3Picks + tier4Picks, 60, 'expected 60 total picks');
    assert.ok(tier2Picks >= 3, `expected >= 3 Tier-2 Overclock Synergies unlocked over 60 waves, got ${tier2Picks}`);
    assert.ok(synergySlot0Checks >= 3, 'expected unlocked Tier-2 Synergies to take slot #0');
    assert.ok(tier3Picks >= 6, `expected >= 6 Tier-3 Infinite Ascension picks by wave 60, got ${tier3Picks}`);
    assert.ok(banishesTriggered >= 1, `expected AI to use Banish strategically, got ${banishesTriggered}`);
    assert.ok(rerollsTriggered >= 0);

    // Genuine stat scaling from Wave 40 -> Wave 60 via Tier-3 Infinite Ascensions!
    assert.ok(
      statsAtWave60.ascLevel > statsAtWave40.ascLevel,
      `expected Ascension level to increase wave 40->60 (${statsAtWave40.ascLevel} -> ${statsAtWave60.ascLevel})`,
    );
    assert.ok(
      statsAtWave60.damage > statsAtWave40.damage,
      `expected damage multiplier to scale wave 40->60 (${statsAtWave40.damage} -> ${statsAtWave60.damage})`,
    );
    assert.ok(
      statsAtWave60.fireRate > statsAtWave40.fireRate,
      `expected fire-rate multiplier to scale wave 40->60 (${statsAtWave40.fireRate} -> ${statsAtWave60.fireRate})`,
    );
    assert.ok(
      statsAtWave60.critMult > statsAtWave40.critMult,
      `expected crit multiplier to scale wave 40->60 (${statsAtWave40.critMult} -> ${statsAtWave60.critMult})`,
    );
    assert.ok(
      statsAtWave60.grazeR > statsAtWave40.grazeR || statsAtWave60.scoreMul > statsAtWave40.scoreMul,
      `expected GRAZE_FARM ascension scaling (grazeR ${statsAtWave40.grazeR}->${statsAtWave60.grazeR} or scoreMul ${statsAtWave40.scoreMul}->${statsAtWave60.scoreMul})`,
    );

    // Exhaust ALL Tier-1, Tier-2, Tier-4 pools completely -> 25 more drafts MUST seamlessly offer ONLY Tier-3 Ascensions
    // and scale every Ascension stat (damage, scoreMul, critMult, grazeR, maxChrono, speedMul)!
    for (const u of UPGRADE_CATALOG) {
      sim.player.upgrades[u.id] = u.maxStacks;
    }
    sim.player.synergies = SYNERGY_CATALOG.map((s) => s.id);
    sim.player.pacts = PACT_CATALOG.map((p) => p.id);

    const scoreBeforeSat = getPlayerScoreMultiplier(sim.player);
    const dmgBeforeSat = getPlayerDamageMultiplier(sim.player);
    const critBeforeSat = getPlayerCritStats(sim.player).multiplier;
    const chronoBeforeSat = getPlayerMaxChrono(sim.player);
    const speedBeforeSat = getPlayerSpeedMultiplier(sim.player);

    for (let k = 0; k < 25; k += 1) {
      const offers = rollUpgradeChoices(prng, sim.player.upgrades, 3, {
        banishedIds: sim.player.banishedIds,
        wave: 61 + k,
        activeSynergies: sim.player.synergies,
        activePacts: sim.player.pacts,
        ascensions: sim.player.ascensions,
      });
      assertDraftInvariants(offers, sim.player, `fully-saturated wave=${61 + k}`);
      for (const card of offers) {
        assert.equal(card.tier, 3, `fully-saturated pool must backfill strictly with Tier-3 Ascensions, got tier ${card.tier}`);
      }
      // Pick the least-owned offered Ascension so all 5 Infinite Ascensions genuinely stack
      let bestCard = offers[0];
      for (const c of offers) {
        if ((sim.player.ascensions[c.id] || 0) < (sim.player.ascensions[bestCard.id] || 0)) {
          bestCard = c;
        }
      }
      applyUpgrade(sim.player, bestCard.id);
    }
    assert.ok(getTotalAscensionLevel(sim.player) >= statsAtWave60.ascLevel + 25);
    assert.ok(getPlayerDamageMultiplier(sim.player) > dmgBeforeSat, 'asc_hyper_offense must scale damage');
    assert.ok(getPlayerScoreMultiplier(sim.player) > scoreBeforeSat, 'asc_singularity_score must scale scoreMul');
    assert.ok(getPlayerCritStats(sim.player).multiplier > critBeforeSat, 'asc_quantum_overclock must scale crit');
    assert.ok(getPlayerMaxChrono(sim.player) > chronoBeforeSat, 'asc_chrono_mastery must scale maxChrono');
    assert.ok(getPlayerSpeedMultiplier(sim.player) > speedBeforeSat, 'asc_aegis_surge must scale speed');
  });

  it('live simulation.js 60-wave draft transition loop + deterministic rerollUpgradeDraft & banishUpgradeChoice', () => {
    // 1. Determinism & boundary verification for rerollUpgradeDraft & banishUpgradeChoice
    const simA = createSimulation({ seed: 8888, difficulty: 'standard', mode: 'arcade' });
    const simB = createSimulation({ seed: 8888, difficulty: 'standard', mode: 'arcade' });
    advanceWaveToInteractive(simA);
    advanceWaveToInteractive(simB);
    assert.equal(simA.status, 'upgrade_draft');
    assert.equal(simB.status, 'upgrade_draft');

    // Out-of-bounds / invalid banish indices fail safely without spending counters
    const origBanishes = simA.player.banishes;
    assert.equal(banishUpgradeChoice(simA, -1, []), false);
    assert.equal(banishUpgradeChoice(simA, 3, []), false);
    assert.equal(banishUpgradeChoice(simA, 1.5, []), false);
    assert.equal(simA.player.banishes, origBanishes);

    // Deterministic reroll on both sims
    const evA = [];
    const evB = [];
    assert.equal(rerollUpgradeDraft(simA, evA), true);
    assert.equal(rerollUpgradeDraft(simB, evB), true);
    assert.equal(simA.player.rerolls, 1);
    assert.equal(simA.rerolls, 1);
    assert.ok(evA.some((e) => e.type === 'upgrade_reroll'));
    assert.deepEqual(
      simA.pendingUpgrades.map((u) => u.id),
      simB.pendingUpgrades.map((u) => u.id),
      'rerollUpgradeDraft must be 100% deterministic',
    );
    assert.equal(simA.stateHash, simB.stateHash);

    // Deterministic banish on both sims
    const banishedTarget = simA.pendingUpgrades[1].id;
    assert.equal(banishUpgradeChoice(simA, 1, evA), true);
    assert.equal(banishUpgradeChoice(simB, 1, evB), true);
    assert.equal(simA.player.banishes, 1);
    assert.equal(simA.banishes, 1);
    assert.ok(evA.some((e) => e.type === 'upgrade_banish' && e.id === banishedTarget));
    assert.ok(!simA.pendingUpgrades.some((u) => u.id === banishedTarget), 'banished card must be replaced immediately');
    assert.deepEqual(
      simA.pendingUpgrades.map((u) => u.id),
      simB.pendingUpgrades.map((u) => u.id),
      'banishUpgradeChoice must be 100% deterministic',
    );
    assert.equal(simA.stateHash, simB.stateHash);

    // Burn remaining reroll & banish down to 0, then verify further attempts return false cleanly
    assert.equal(rerollUpgradeDraft(simA, []), true);
    assert.equal(simA.player.rerolls, 0);
    assert.equal(rerollUpgradeDraft(simA, []), false, 'reroll must fail when 0 remaining');

    assert.equal(banishUpgradeChoice(simA, 0, []), true);
    assert.equal(simA.player.banishes, 0);
    assert.equal(banishUpgradeChoice(simA, 0, []), false, 'banish must fail when 0 remaining');

    // 2. Drive live simulation.js across 60 full waves verifying ZERO x/x & ZERO banished cards in pendingUpgrades
    const sim = createSimulation({ seed: 55555, difficulty: 'standard', mode: 'arcade' });
    const pilot = createAIPilot({ posture: AI_POSTURES.AGGRESSIVE });
    let anomaliesResolved = 0;
    let liveAscensionDrafts = 0;

    for (let w = 1; w <= 60; w += 1) {
      assert.equal(sim.wave, w);
      advanceWaveToInteractive(sim);

      if (sim.status === 'anomaly_event') {
        assert.equal(w % 3, 2, `unexpected anomaly_event on wave ${w}`);
        const anomDec = decideAIDraftAction(sim, pilot);
        assert.equal(anomDec.kind, 'anomaly');
        assert.equal(chooseAnomaly(sim, anomDec.index, []), true);
        anomaliesResolved += 1;
      }

      assert.equal(sim.status, 'upgrade_draft', `wave ${w} must enter upgrade_draft`);
      assertDraftInvariants(sim.pendingUpgrades, sim.player, `live sim wave=${w}`);

      if (sim.pendingUpgrades.some((c) => c.tier === 3)) {
        liveAscensionDrafts += 1;
      }

      // Pick first card deterministically via AI decision (resolving any reroll/banish safely)
      let guard = 0;
      while (sim.status === 'upgrade_draft' && guard < 5) {
        guard += 1;
        assertDraftInvariants(sim.pendingUpgrades, sim.player, `live sim wave=${w} step=${guard}`);
        const dec = decideAIDraftAction(sim, pilot);
        if (dec.kind === 'reroll' && sim.player.rerolls > 0) {
          assert.equal(rerollUpgradeDraft(sim, []), true);
        } else if (dec.kind === 'banish' && sim.player.banishes > 0) {
          assert.equal(banishUpgradeChoice(sim, dec.index, []), true);
        } else {
          assert.equal(chooseUpgrade(sim, dec.index, []), true);
        }
      }
      assert.equal(sim.status, 'playing');
    }

    assert.equal(sim.wave, 61);
    assert.equal(sim.loopCount, 5, 'wave 61 should be in Loop V');
    assert.equal(anomaliesResolved, 20, 'waves 2,5,8..59 should trigger 20 Sector Anomalies');
    assert.ok(liveAscensionDrafts >= 5, `expected Tier-3 Ascensions in live 60-wave simulation, got ${liveAscensionDrafts}`);
    assert.ok(sim.player.synergies.length >= 2, 'expected >= 2 Tier-2 Overclock Synergies in live 60-wave simulation');
  });

  it('unlocks all 6 Tier-2 Overclock Synergies and applies all 4 Tier-4 Void Pacts with real combat effects', () => {
    for (const syn of SYNERGY_CATALOG) {
      const sim = createSimulation({ seed: 7001, difficulty: 'standard', mode: 'arcade' });
      // Before maxing prerequisites, synergy must NOT be available
      assert.equal(getAvailableSynergies(sim.player.upgrades, sim.player.synergies).length, 0);

      for (const reqId of syn.requires) {
        const reqDef = getUpgradeById(reqId);
        for (let s = 0; s < reqDef.maxStacks; s += 1) {
          applyUpgrade(sim.player, reqId);
        }
      }

      const avail = getAvailableSynergies(sim.player.upgrades, sim.player.synergies);
      assert.ok(
        avail.some((a) => a.id === syn.id),
        `expected ${syn.id} to unlock after maxing ${syn.requires.join(' + ')}`,
      );

      // rollUpgradeChoices MUST place unlocked synergy at slot #0
      const cards = rollUpgradeChoices(createPRNG(99), sim.player.upgrades, 3, {
        wave: 5,
        activeSynergies: sim.player.synergies,
      });
      assert.equal(cards[0].id, syn.id, `expected ${syn.id} at guaranteed slot #0`);

      const dmgBefore = getPlayerDamageMultiplier(sim.player);
      const rateBefore = getPlayerFireRateMultiplier(sim.player);
      const speedBefore = getPlayerSpeedMultiplier(sim.player);
      const dashCdBefore = getDashCooldownTicks(sim.player);
      const novaThreshBefore = getGrazingNovaThreshold(sim.player);
      const grazeRBefore = getPlayerGrazeRadius(sim.player);

      assert.ok(applyUpgrade(sim.player, syn.id));
      assert.ok(sim.player.synergies.includes(syn.id));

      // Verify specific mechanical evolution per synergy
      if (syn.id === 'syn_prism_annihilator') {
        assert.ok(getPlayerDamageMultiplier(sim.player) > dmgBefore);
        assert.ok(getPlayerFireRateMultiplier(sim.player) > rateBefore);
      } else if (syn.id === 'syn_horizon_cannon') {
        assert.ok(getPlayerDamageMultiplier(sim.player) > dmgBefore);
      } else if (syn.id === 'syn_temporal_supernova') {
        assert.ok(getGrazingNovaThreshold(sim.player) < novaThreshBefore);
        assert.ok(getPlayerGrazeRadius(sim.player) > grazeRBefore);
        assert.equal(sim.player.chrono, sim.player.chronoMax);
      } else if (syn.id === 'syn_swarm_matrix') {
        assert.equal(sim.player.drones.length, 4, 'Swarm Matrix must deploy 4 orbital drones');
      } else if (syn.id === 'syn_blink_singularity') {
        assert.ok(getPlayerSpeedMultiplier(sim.player) > speedBefore);
        assert.ok(getDashCooldownTicks(sim.player) <= dashCdBefore);
        const dashEvents = [];
        stepSimulation(sim, { buttons: INPUT_BITS.DASH | INPUT_BITS.RIGHT, aimAngle: 0 }, dashEvents);
        assert.ok(
          dashEvents.some((e) => e.type === 'blink_implosion'),
          'Blink Singularity dash must trigger blink_implosion event',
        );
      } else if (syn.id === 'syn_immortal_chassis') {
        sim.player.aegisShield = 0;
        advanceWaveToInteractive(sim);
        chooseUpgrade(sim, 0);
        assert.ok(sim.player.aegisShield >= 1, 'Immortal Chassis must regenerate Aegis barrier on wave start');
      }
    }

    // Verify all 4 Tier-4 Void Pacts
    const simPact = createSimulation({ seed: 7002, difficulty: 'standard', mode: 'arcade' });
    const baseDmg = getPlayerDamageMultiplier(simPact.player);
    const baseScore = getPlayerScoreMultiplier(simPact.player);
    const baseBossDmg = getPlayerBossDamageMultiplier(simPact.player);
    const baseMaxHp = simPact.player.maxHp;

    applyUpgrade(simPact.player, 'pact_glass_cannon');
    assert.equal(simPact.player.maxHp, baseMaxHp - 1);
    assert.ok(getPlayerDamageMultiplier(simPact.player) > baseDmg * 1.6);
    assert.ok(getPlayerScoreMultiplier(simPact.player) > baseScore * 1.2);

    // Glass Cannon must never drop maxHp below 1
    const lowHpPlayer = { maxHp: 1, hp: 1, pacts: [] };
    applyUpgrade(lowHpPlayer, 'pact_glass_cannon');
    assert.equal(lowHpPlayer.maxHp, 1);

    const scoreAfterGlass = getPlayerScoreMultiplier(simPact.player);
    applyUpgrade(simPact.player, 'pact_singularity_greed');
    assert.ok(getPlayerScoreMultiplier(simPact.player) > scoreAfterGlass * 1.5);

    applyUpgrade(simPact.player, 'pact_chrono_overburn');
    assert.equal(getPlayerChronoTimeScale(simPact.player), 0.22);
    assert.ok(getChronoDrainMultiplier(simPact.player) > 1.3);
    simPact.player.chronoActive = true;
    const dmgChrono = getPlayerDamageMultiplier(simPact.player);
    simPact.player.chronoActive = false;
    assert.ok(dmgChrono > getPlayerDamageMultiplier(simPact.player) * 1.35);

    applyUpgrade(simPact.player, 'pact_apex_hunter');
    assert.ok(getPlayerBossDamageMultiplier(simPact.player) > baseBossDmg * 1.45);
    assert.ok(getPlayerMaxChrono(simPact.player) >= 100);
  });

  it('Wave 105+ saturated pool enforces Tier-3 Banish immunity, 0 banish consumption, and 3 distinct cards on every roll/reroll', () => {
    const sim = createSimulation({ seed: 105105, difficulty: 'standard', mode: 'arcade' });

    // Fully saturate all 18 Tier-1 modules + all 6 Synergies + all 4 Void Pacts
    for (const u of UPGRADE_CATALOG) {
      sim.player.upgrades[u.id] = u.maxStacks;
    }
    sim.player.synergies = SYNERGY_CATALOG.map((s) => s.id);
    sim.player.pacts = PACT_CATALOG.map((p) => p.id);
    sim.player.banishes = 10;
    sim.banishes = 10;
    sim.player.rerolls = 10;
    sim.rerolls = 10;
    sim.wave = 105;
    sim.status = 'upgrade_draft';
    sim.pendingUpgrades = rollUpgradeChoices(sim.prng, sim.player.upgrades, 3, {
      banishedIds: sim.player.banishedIds,
      wave: 105,
      activeSynergies: sim.player.synergies,
      activePacts: sim.player.pacts,
      ascensions: sim.player.ascensions,
    });

    assertDraftInvariants(sim.pendingUpgrades, sim.player, 'wave=105 initial saturated draft');
    for (const c of sim.pendingUpgrades) {
      assert.equal(c.tier, 3, 'Wave 105 saturated draft must contain strictly Tier-3 Infinite Ascensions');
    }

    const beforeIds = sim.pendingUpgrades.map((c) => c.id);
    const banishEvents = [];

    // Attempting to banish any Tier-3 Infinite Ascension slot (0, 1, 2) MUST fail safely & consume 0 banishes
    for (let slot = 0; slot < 3; slot += 1) {
      const ok = banishUpgradeChoice(sim, slot, banishEvents);
      assert.equal(ok, false, `banishUpgradeChoice(sim, ${slot}) on Tier-3 Ascension must return false`);
      assert.equal(sim.player.banishes, 10, 'banish attempt on Tier-3 Ascension must consume 0 banishes');
      assert.equal(sim.banishes, 10, 'sim.banishes mirror must remain 10');
      assert.equal(sim.player.banishedIds.length, 0, 'Tier-3 Ascension must never be added to banishedIds');
      assert.equal(new Set(sim.pendingUpgrades.map((c) => c.id)).size, 3, 'must never produce duplicate cards');
    }
    assert.equal(banishEvents.length, 0, 'rejected Tier-3 banish must emit no upgrade_banish events');
    assert.deepEqual(
      sim.pendingUpgrades.map((c) => c.id),
      beforeIds,
      'rejected Tier-3 banish must leave pendingUpgrades untouched',
    );

    // 10 consecutive rerollUpgradeDraft calls at Wave 105 ALWAYS produce 3 distinct Tier-3 cards
    for (let r = 0; r < 10; r += 1) {
      const prevRerolls = sim.player.rerolls;
      assert.equal(rerollUpgradeDraft(sim, []), true, `reroll #${r + 1} at Wave 105 must succeed`);
      assert.equal(sim.player.rerolls, prevRerolls - 1);
      assertDraftInvariants(sim.pendingUpgrades, sim.player, `wave=105 reroll=${r + 1}`);
      assert.equal(new Set(sim.pendingUpgrades.map((c) => c.id)).size, 3);
      for (const c of sim.pendingUpgrades) {
        assert.equal(c.tier, 3);
      }
    }

    // Even if banishedIds hypothetically contained all Ascension IDs, rollUpgradeChoices at Wave 105..115
    // STILL returns 3 distinct Tier-3 Infinite Ascension cards!
    const allAscIds = ASCENSION_CATALOG.map((a) => a.id);
    for (let w = 105; w <= 115; w += 1) {
      const offers = rollUpgradeChoices(sim.prng, sim.player.upgrades, 3, {
        banishedIds: allAscIds,
        wave: w,
        activeSynergies: sim.player.synergies,
        activePacts: sim.player.pacts,
        ascensions: sim.player.ascensions,
      });
      assert.equal(offers.length, 3, `wave=${w}: expected 3 distinct cards`);
      assert.equal(new Set(offers.map((c) => c.id)).size, 3, `wave=${w}: duplicate cards in saturated roll`);
      for (const c of offers) {
        assert.equal(c.tier, 3);
        assert.equal(c.isInfinite, true);
      }
      applyUpgrade(sim.player, offers[0].id);
    }
  });
});

describe('V2 Biomes, Sector Mutators, 5 Distinct 3-Phase Bosses & 8 Enemy Archetypes', () => {
  it('cycles waves 1-30 across all 5 Cosmic Biomes into Loop II/III and escalates all 6 Sector Mutators', () => {
    assert.equal(BIOMES.length, 5);
    assert.equal(SECTOR_MUTATORS.length, 6);

    const expectedOrder = [
      { id: 'accretion_rim', bossId: 'architect' },
      { id: 'solar_corona', bossId: 'helios' },
      { id: 'quantum_lattice', bossId: 'chronos' },
      { id: 'cryo_nebula', bossId: 'leviathan' },
      { id: 'void_singularity', bossId: 'sovereign' },
    ];

    for (let i = 0; i < expectedOrder.length; i += 1) {
      assert.equal(BIOMES[i].id, expectedOrder[i].id);
      assert.equal(BIOMES[i].bossId, expectedOrder[i].bossId);
      assert.strictEqual(getBiomeById(expectedOrder[i].id), BIOMES[i]);
    }
    assert.equal(getBiomeById('nonexistent'), null);

    // Check Waves 1..18 exact biome, sectorInBiome, boss flag, and Loop II transition at Wave 16
    for (let w = 1; w <= 18; w += 1) {
      const info = getBiomeForWave(w);
      const expectedIdx = Math.floor((w - 1) / 3) % 5;
      const expectedLoop = w <= 15 ? 1 : 2;
      const expectedSector = ((w - 1) % 3) + 1;
      assert.equal(info.biomeIndex, expectedIdx, `wave ${w} biomeIndex mismatch`);
      assert.equal(info.biome.id, expectedOrder[expectedIdx].id, `wave ${w} biome id mismatch`);
      assert.equal(info.loopCount, expectedLoop, `wave ${w} loopCount mismatch`);
      assert.equal(info.sectorInBiome, expectedSector, `wave ${w} sectorInBiome mismatch`);
      assert.equal(info.isBossSector, w % 3 === 0, `wave ${w} isBossSector mismatch`);
    }
    assert.equal(getBiomeForWave(31).loopCount, 3);
    assert.equal(getBiomeForWave(31).biome.id, 'accretion_rim');

    // Sector Mutators: null on waves 1-3, active & deterministic on wave 4+, all 6 reachable, MK.2 on Loop II
    for (let w = 1; w <= 3; w += 1) {
      assert.equal(rollSectorMutator(createPRNG(w * 97), w, 1), null);
    }
    const seenMutators = new Set();
    for (let s = 1; s <= 120; s += 1) {
      const m1 = rollSectorMutator(createPRNG(s * 131), 4 + (s % 12), 1);
      const m2 = rollSectorMutator(createPRNG(s * 131), 4 + (s % 12), 1);
      assert.ok(m1 && m1.id);
      assert.deepEqual(m1, m2);
      assert.equal(m1.intensity, 1);
      assert.strictEqual(getMutatorById(m1.id).id, m1.id);
      seenMutators.add(m1.id);
    }
    assert.equal(seenMutators.size, 6, `expected all 6 Sector Mutators to be rollable, saw ${[...seenMutators]}`);
    assert.equal(getMutatorById('nonexistent'), null);

    // Loop II escalation
    const mLoop1 = rollSectorMutator(createPRNG(4242), 6, 1);
    const mLoop2 = rollSectorMutator(createPRNG(4242), 21, 2);
    assert.equal(mLoop1.id, mLoop2.id);
    assert.equal(mLoop2.intensity, 2);
    assert.ok(mLoop2.name.includes('MK.2'));
    assert.ok(mLoop2.scoreMul > mLoop1.scoreMul);
    assert.ok(mLoop2.bulletSpeedMul > mLoop1.bulletSpeedMul);
  });

  it('spawns and defeats all 5 distinct 3-phase Bosses (Waves 3, 6, 9, 12, 15) + Loop II Ascended Architect (Wave 18)', () => {
    const sim = createSimulation({ seed: 31415, difficulty: 'standard', mode: 'arcade' });

    const expectedBossWaves = new Map([
      [3, { bossId: 'architect', baseName: 'THE SINGULARITY ARCHITECT', loop: 1 }],
      [6, { bossId: 'helios', baseName: 'HELIOS VORTEX', loop: 1 }],
      [9, { bossId: 'chronos', baseName: 'CHRONOS WEAVER', loop: 1 }],
      [12, { bossId: 'leviathan', baseName: 'FRACTAL LEVIATHAN', loop: 1 }],
      [15, { bossId: 'sovereign', baseName: 'THE NULL SOVEREIGN', loop: 1 }],
      [18, { bossId: 'architect', baseName: 'THE SINGULARITY ARCHITECT', loop: 2 }],
    ]);

    const defeatedBosses = [];
    let wave3ArchitectHp = 0;
    let sawLoopAscensionEvent = false;
    const seenBiomeShifts = new Set();
    const seenArchetypesInWaves = new Set();

    for (let wave = 1; wave <= 18; wave += 1) {
      assert.equal(sim.wave, wave);
      for (const e of sim.enemies) seenArchetypesInWaves.add(e.kind);
      for (const sp of sim.wavePendingSpawns) seenArchetypesInWaves.add(sp.kind);

      if (expectedBossWaves.has(wave)) {
        const expected = expectedBossWaves.get(wave);
        assert.ok(sim.boss, `Wave ${wave}: expected boss ${expected.bossId} to spawn`);
        assert.equal(sim.boss.bossId, expected.bossId, `Wave ${wave}: wrong bossId`);
        assert.equal(sim.boss.baseName, expected.baseName, `Wave ${wave}: wrong boss baseName`);
        assert.equal(sim.boss.loopCount, expected.loop, `Wave ${wave}: wrong boss loopCount`);
        assert.equal(sim.boss.phase, 1);

        if (wave === 3) {
          wave3ArchitectHp = sim.boss.maxHp;
        }
        if (wave === 18) {
          assert.equal(sim.boss.ascended, true, 'Wave 18 Architect must be Ascended');
          assert.ok(sim.boss.name.includes('ASCENDED 2'));
          assert.ok(sim.boss.maxHp > wave3ArchitectHp * 2, 'Loop II Ascended Architect must scale HP significantly');
        }

        // Clear escorts & step boss combat live to exercise unique boss signatures + phases 1 -> 2 -> 3 -> boss_kill
        sim.enemies.length = 0;
        sim.wavePendingSpawns.length = 0;
        const bossEvents = [];
        const seenPhases = new Set([sim.boss.phase]);
        let sawRotatingLaser = false;
        let sawChronosBlink = false;
        let sawChronosClone = false;
        let sawPrismSplitBullet = false;
        let sawBinaryWells = false;
        const rerollsBeforeKill = sim.player.rerolls;

        // First let the boss execute ~240 ticks of its signature attack patterns while damaging it steadily
        const perShotDmg = Math.max(24, Math.ceil(sim.boss.maxHp * 0.045));
        for (let t = 0; t < 480 && sim.boss && !sim.boss.dead; t += 1) {
          sim.player.hp = sim.player.maxHp;
          sim.player.invulnTicks = 60;

          if (sim.boss.bossId === 'sovereign' && sim.boss.binaryWellIds.length === 2 && sim.wells.some((w) => w.bossBinary)) {
            sawBinaryWells = true;
          }
          if (sim.boss.bossId === 'chronos' && sim.boss.clones.length > 0) {
            sawChronosClone = true;
          }
          if (sim.lasers.some((l) => l.angularVel !== 0)) {
            sawRotatingLaser = true;
          }
          if (sim.bullets.some((b) => b.prismSplit)) {
            sawPrismSplitBullet = true;
          }

          // Deal controlled damage every 4 ticks so boss has time to run Phase 1, 2, 3 patterns
          if (t >= 30 && t % 4 === 0) {
            const activePylon = sim.boss.pylons?.find(isPylonAlive);
            if (activePylon) {
              sim.bullets.push(
                createBullet(
                  sim.nextEntityId++,
                  'player',
                  activePylon.x,
                  activePylon.y,
                  0,
                  0,
                  18,
                  Math.max(40, activePylon.hp + 20),
                  '#38f9ff',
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
                  20,
                  perShotDmg,
                  '#38f9ff',
                  {},
                ),
              );
            }
          }

          stepSimulation(sim, { buttons: 0, aimAngle: 0 }, bossEvents);
          if (sim.boss) {
            assert.ok(Number.isFinite(sim.boss.x) && Number.isFinite(sim.boss.y), `Boss ${expected.bossId} coords NaN`);
            seenPhases.add(sim.boss.phase);
          }
          if (bossEvents.some((e) => e.type === 'boss_blink')) {
            sawChronosBlink = true;
          }
        }

        assert.equal(sim.boss, null, `Wave ${wave} (${expected.bossId}) should be defeated`);
        assert.ok(seenPhases.has(1) && seenPhases.has(2) && seenPhases.has(3), `Wave ${wave} (${expected.bossId}) must transition 1->2->3, saw ${[...seenPhases]}`);
        assert.ok(
          bossEvents.filter((e) => e.type === 'boss_phase').length >= 2,
          `Wave ${wave} (${expected.bossId}) must emit >= 2 boss_phase events`,
        );
        assert.ok(
          bossEvents.some((e) => e.type === 'boss_kill' && e.bossId === expected.bossId),
          `Wave ${wave} (${expected.bossId}) must emit boss_kill event`,
        );
        assert.equal(sim.player.rerolls, rerollsBeforeKill + 1, `Wave ${wave} boss kill must award +1 Reroll`);

        if (expected.bossId === 'helios') {
          assert.equal(sawRotatingLaser, true, 'HELIOS VORTEX must spawn rotating solar cross-lasers');
        } else if (expected.bossId === 'chronos') {
          assert.equal(sawChronosBlink, true, 'CHRONOS WEAVER must phase-blink (boss_blink)');
          assert.equal(sawChronosClone, true, 'CHRONOS WEAVER must leave mirage clones');
        } else if (expected.bossId === 'leviathan') {
          assert.equal(sawPrismSplitBullet, true, 'FRACTAL LEVIATHAN must fire prism-splitting bullets');
        } else if (expected.bossId === 'sovereign') {
          assert.equal(sawBinaryWells, true, 'THE NULL SOVEREIGN must maintain twin orbiting binary gravity wells');
        }

        defeatedBosses.push(`${wave}:${expected.bossId}`);
      }

      if (wave < 18) {
        const transEvents = [];
        advanceWaveToInteractive(sim, transEvents);
        if (sim.status === 'anomaly_event') {
          assert.equal(chooseAnomaly(sim, 0, transEvents), true);
        }
        assert.equal(sim.status, 'upgrade_draft');
        assert.equal(chooseUpgrade(sim, 0, transEvents), true);
        for (const ev of transEvents) {
          if (ev.type === 'biome_shift') seenBiomeShifts.add(ev.biomeId);
          if (ev.type === 'loop_ascension' && ev.value === 2) sawLoopAscensionEvent = true;
        }
      }
    }

    assert.deepEqual(defeatedBosses, [
      '3:architect',
      '6:helios',
      '9:chronos',
      '12:leviathan',
      '15:sovereign',
      '18:architect',
    ]);
    assert.equal(sawLoopAscensionEvent, true, 'Entering Wave 16 must emit loop_ascension (Loop II)');
    for (const b of BIOMES) {
      assert.ok(seenBiomeShifts.has(b.id), `expected biome_shift for ${b.id}`);
    }
    for (const arch of ENEMY_ARCHETYPES) {
      assert.ok(seenArchetypesInWaves.has(arch), `expected enemy archetype "${arch}" to spawn across Waves 1-18`);
    }
  });

  it('validates all 8 enemy archetypes and all 4 Elite Affixes in live simulation without NaN', () => {
    assert.deepEqual(ENEMY_ARCHETYPES, [
      'swarm',
      'sniper',
      'weaver',
      'fractal',
      'juggernaut',
      'lancer',
      'prism',
      'leech',
    ]);
    assert.deepEqual(ELITE_AFFIX_IDS, ['PHANTOM', 'VOLATILE', 'GRAV_BOUND', 'OVERCHARGED']);

    // Check Elite quota escalates on Wave 5+
    assert.equal(getWaveConfig(1, DIFFICULTIES.standard).eliteQuota, 0);
    assert.ok(getWaveConfig(5, DIFFICULTIES.standard).eliteQuota >= 1);
    assert.ok(getWaveConfig(16, DIFFICULTIES.hardcore).eliteQuota >= 3);

    // 1. Live archetype mechanics: leech slow aura, lancer charge dash, prism splitting bullets
    const sim = createSimulation({ seed: 9191, difficulty: 'standard', mode: 'arcade' });
    sim.enemies.length = 0;
    sim.wavePendingSpawns.length = 0;
    sim.bullets.length = 0;
    sim.wells.length = 0;

    // Spawn all 8 archetypes cleanly
    const leech = createEnemy(sim.nextEntityId++, 'leech', sim.player.x + 80, sim.player.y, 7, sim.difficultyConfig);
    const lancer = createEnemy(sim.nextEntityId++, 'lancer', sim.player.x - 240, sim.player.y, 4, sim.difficultyConfig);
    lancer.specialTimer = 0.05;
    const prism = createEnemy(sim.nextEntityId++, 'prism', sim.player.x, sim.player.y - 200, 7, sim.difficultyConfig);
    prism.fireTimer = 0.05;
    const extras = ['swarm', 'sniper', 'weaver', 'fractal', 'juggernaut'].map((kind, idx) =>
      createEnemy(sim.nextEntityId++, kind, 140 + idx * 180, 120, 6, sim.difficultyConfig),
    );
    sim.enemies.push(leech, lancer, prism, ...extras);

    let sawLeechSlow = false;
    let sawLancerCharge = false;
    let sawPrismBullet = false;

    for (let t = 0; t < 150; t += 1) {
      sim.player.hp = sim.player.maxHp;
      sim.player.invulnTicks = 60;
      stepSimulation(sim, { buttons: 0, aimAngle: 0 }, []);
      if (sim.player.slowedFactor < 0.99) sawLeechSlow = true;
      if (lancer.chargeState !== 'idle') sawLancerCharge = true;
      if (sim.bullets.some((b) => b.owner === 'enemy' && b.prismSplit)) sawPrismBullet = true;
    }

    assert.equal(sawLeechSlow, true, 'leech enemy must slow player inside its tether aura');
    assert.equal(sawLancerCharge, true, 'lancer enemy must execute telegraphed charge dash');
    assert.equal(sawPrismBullet, true, 'prism enemy must fire prism-splitting bullets');
    for (const e of sim.enemies) {
      assert.ok(Number.isFinite(e.x) && Number.isFinite(e.y), `enemy ${e.kind} coordinates became NaN`);
    }

    // 2. All 4 Elite Affixes stat scaling + VOLATILE death burst
    const baseEnemy = createEnemy(9000, 'weaver', 400, 300, 6, DIFFICULTIES.standard, null);
    for (const affixId of ELITE_AFFIX_IDS) {
      const spec = ELITE_AFFIXES[affixId];
      assert.ok(spec && spec.hpMul > 1 && spec.scoreMul > 1);
      const elite = createEnemy(9001, 'weaver', 400, 300, 6, DIFFICULTIES.standard, affixId);
      assert.equal(elite.eliteAffix, affixId);
      assert.ok(elite.hp > baseEnemy.hp, `${affixId} elite must have higher HP than base`);
      assert.ok(elite.scoreValue > baseEnemy.scoreValue, `${affixId} elite must award higher score`);
    }

    // Kill a VOLATILE elite -> must emit elite_volatile and burst 8 enemy bullets!
    const simVol = createSimulation({ seed: 9292, difficulty: 'standard', mode: 'arcade' });
    simVol.enemies.length = 0;
    simVol.wavePendingSpawns.length = 0;
    simVol.bullets.length = 0;
    const volatileEnemy = createEnemy(
      simVol.nextEntityId++,
      'swarm',
      simVol.player.x + 180,
      simVol.player.y,
      5,
      simVol.difficultyConfig,
      'VOLATILE',
    );
    simVol.enemies.push(volatileEnemy);
    simVol.bullets.push(
      createBullet(
        simVol.nextEntityId++,
        'player',
        volatileEnemy.x,
        volatileEnemy.y,
        0,
        0,
        16,
        volatileEnemy.hp + 100,
        '#38f9ff',
        {},
      ),
    );
    const volEvents = [];
    stepSimulation(simVol, { buttons: 0, aimAngle: 0 }, volEvents);
    assert.ok(volEvents.some((e) => e.type === 'elite_volatile'), 'VOLATILE elite death must emit elite_volatile');
    const enemyBurstCount = simVol.bullets.filter((b) => b.owner === 'enemy').length;
    assert.ok(enemyBurstCount >= 8, `VOLATILE elite death must spawn 8 radial enemy bullets, got ${enemyBurstCount}`);
  });
});

describe('V2 Emergent Narrative, Sector Anomalies & Persistent Lore Codex', () => {
  it('validates all 20 Lore Codex entries, all 8 Sector Anomalies (both choices NaN-free & deterministic), and rollAnomalyEvent cycling', () => {
    assert.equal(LORE_CODEX.length, 20);
    const byCategory = { SECTOR: 0, BOSS: 0, SYNERGY: 0, ANOMALY: 0 };
    const seenLoreIds = new Set();
    const seenTriggers = new Set();
    for (const entry of LORE_CODEX) {
      assert.ok(typeof entry.id === 'string' && entry.id.length > 0);
      assert.ok(typeof entry.title === 'string' && entry.title.length > 0);
      assert.ok(typeof entry.text === 'string' && entry.text.length > 20);
      assert.ok(entry.category in byCategory, `unexpected lore category: ${entry.category}`);
      byCategory[entry.category] += 1;
      assert.ok(!seenLoreIds.has(entry.id), `duplicate lore id: ${entry.id}`);
      assert.ok(!seenTriggers.has(entry.triggerKey), `duplicate lore triggerKey: ${entry.triggerKey}`);
      seenLoreIds.add(entry.id);
      seenTriggers.add(entry.triggerKey);
      assert.strictEqual(getLoreById(entry.id), entry);
    }
    assert.deepEqual(byCategory, { SECTOR: 5, BOSS: 5, SYNERGY: 6, ANOMALY: 4 });
    assert.equal(getLoreById('missing_lore'), null);

    // All 8 Sector Anomalies: test BOTH choice 0 and choice 1 deterministically with zero NaN
    assert.equal(ANOMALY_EVENTS.length, 8);
    for (const anomaly of ANOMALY_EVENTS) {
      assert.ok(anomaly.id && anomaly.title && anomaly.speaker && anomaly.transmission);
      assert.equal(anomaly.choices.length, 2, `anomaly ${anomaly.id} must have exactly 2 choices`);

      for (let choiceIdx = 0; choiceIdx < 2; choiceIdx += 1) {
        const sim1 = createSimulation({ seed: 4444, difficulty: 'standard', mode: 'arcade' });
        const sim2 = createSimulation({ seed: 4444, difficulty: 'standard', mode: 'arcade' });
        for (const s of [sim1, sim2]) {
          s.player.hp = 3;
          s.player.banishedIds = ['magnetic_harvester'];
          s.status = 'anomaly_event';
          s.pendingAnomaly = anomaly;
        }

        const ev1 = [];
        const ev2 = [];
        assert.equal(chooseAnomaly(sim1, choiceIdx, ev1), true, `${anomaly.id} choice ${choiceIdx} failed`);
        assert.equal(chooseAnomaly(sim2, choiceIdx, ev2), true);

        assert.equal(sim1.status, 'upgrade_draft', `${anomaly.id} must transition cleanly to upgrade_draft`);
        assert.equal(sim1.pendingAnomaly, null);
        assert.equal(sim1.stateHash, sim2.stateHash, `${anomaly.id} choice ${choiceIdx} must be deterministic`);
        assert.ok(ev1.some((e) => e.type === 'anomaly_resolve' && e.id === anomaly.id));

        const p = sim1.player;
        for (const [k, v] of Object.entries({
          hp: p.hp,
          maxHp: p.maxHp,
          chrono: p.chrono,
          chronoMax: p.chronoMax,
          aegisShield: p.aegisShield,
          rerolls: p.rerolls,
          banishes: p.banishes,
          score: sim1.score,
          ascensionLevel: sim1.ascensionLevel,
        })) {
          assert.ok(Number.isFinite(v), `${anomaly.id} choice ${choiceIdx} produced non-finite ${k}=${v}`);
        }
        assert.ok(p.maxHp >= 1 && p.hp >= 1 && p.hp <= p.maxHp, `${anomaly.id} choice ${choiceIdx} violated HP bounds`);
      }
    }

    // rollAnomalyEvent determinism + exhausts all 8 anomalies before cycling cleanly without back-to-back repeat
    const rngA = createPRNG(2026);
    const rngB = createPRNG(2026);
    const seen = [];
    for (let i = 0; i < 8; i += 1) {
      const a = rollAnomalyEvent(rngA, i * 3 + 2, seen);
      const b = rollAnomalyEvent(rngB, i * 3 + 2, seen);
      assert.strictEqual(a, b);
      assert.ok(!seen.includes(a.id), `rollAnomalyEvent repeated unseen anomaly ${a.id} at step ${i}`);
      seen.push(a.id);
    }
    assert.equal(seen.length, 8);
    // 9th roll cycles cleanly and avoids immediate repeat of seen[7]
    const ninth = rollAnomalyEvent(rngA, 26, seen);
    assert.ok(ninth && ninth.id);
    assert.notEqual(ninth.id, seen[7], 'cycled anomaly should avoid immediate back-to-back repeat');
  });

  it('generates English comms via getTransmissionForEvent, unlocks all 20 Lore entries, and persists Codex safely', () => {
    assert.ok(SPEAKERS.VEX && SPEAKERS.ORACLE && SPEAKERS.BOSS);

    // Transmissions across all major narrative events
    const sampleEvents = [
      { type: 'wave_start', value: 1 },
      ...BIOMES.map((b) => ({ type: 'biome_shift', biomeId: b.id, name: b.name, loopCount: 1 })),
      { type: 'biome_shift', biomeId: 'accretion_rim', name: 'ACCRETION RIM', loopCount: 2 },
      { type: 'loop_ascension', value: 2 },
      ...BIOMES.map((b) => ({ type: 'boss_spawn', bossId: b.bossId, name: b.bossName })),
      { type: 'boss_phase', value: 2 },
      { type: 'boss_phase', value: 3 },
      { type: 'boss_kill' },
      ...SYNERGY_CATALOG.map((s) => ({ type: 'synergy_unlock', id: s.id })),
      { type: 'upgrade_pick', id: 'pact_glass_cannon' },
      { type: 'anomaly_offer' },
      { type: 'anomaly_resolve' },
    ];

    for (const ev of sampleEvents) {
      const tx = getTransmissionForEvent(ev, { wave: 1, loopCount: 1 });
      assert.ok(tx, `expected transmission for ${ev.type} (${ev.id || ev.biomeId || ev.bossId || ev.value})`);
      assert.ok(tx.speaker && tx.speaker.id);
      assert.ok(typeof tx.title === 'string' && tx.title.length > 0);
      assert.ok(typeof tx.text === 'string' && tx.text.length > 10);
      assert.ok(typeof tx.ttlTicks === 'number' && tx.ttlTicks > 0);
    }

    // Routine combat noise events must return null so comms strip never spams
    assert.equal(getTransmissionForEvent({ type: 'enemy_hit' }, {}), null);
    assert.equal(getTransmissionForEvent({ type: 'player_shoot' }, {}), null);
    assert.equal(getTransmissionForEvent(null, {}), null);

    // checkLoreUnlocks unlocks all 20 Lore Codex entries when triggered
    const unlockedSet = new Set();
    const triggerEvents = [
      ...BIOMES.map((b) => ({ type: 'biome_shift', biomeId: b.id })),
      ...BIOMES.map((b) => ({ type: 'boss_spawn', bossId: b.bossId })),
      ...SYNERGY_CATALOG.map((s) => ({ type: 'synergy_unlock', id: s.id })),
      { type: 'anomaly_resolve' },
      { type: 'upgrade_pick', id: 'pact_glass_cannon' },
      { type: 'loop_ascension', value: 2 },
      { type: 'upgrade_pick', id: 'asc_hyper_offense' },
    ];
    const mockSim = { unlockedLoreIds: [] };
    const firstPass = checkLoreUnlocks(mockSim, triggerEvents);
    for (const id of firstPass) unlockedSet.add(id);
    assert.equal(unlockedSet.size, 20, `expected all 20 lore entries unlocked, got ${unlockedSet.size}`);

    // Already-unlocked entries are never re-emitted
    mockSim.unlockedLoreIds = Array.from(unlockedSet);
    assert.deepEqual(checkLoreUnlocks(mockSim, triggerEvents), []);

    // Persistent Lore Codex storage CRUD, sanitization & corruption resilience
    const storage = createMockStorage();
    assert.deepEqual(loadLoreCodex(storage), []);

    const saved = saveLoreCodex(storage, [
      'lore_sector_accretion',
      'lore_boss_architect',
      'lore_sector_accretion', // duplicate
      '<script>alert(1)</script>', // unsafe chars stripped -> rejected or sanitized cleanly
      12345, // wrong type ignored
      '',
    ]);
    assert.ok(saved.includes('lore_sector_accretion'));
    assert.ok(saved.includes('lore_boss_architect'));
    assert.equal(new Set(saved).size, saved.length, 'saved codex IDs must be deduplicated');
    assert.ok(!saved.some((s) => s.includes('<') || s.includes('>')));
    assert.deepEqual(loadLoreCodex(storage), saved);

    // Set input support
    const fromSet = saveLoreCodex(storage, new Set(['lore_boss_sovereign', 'lore_anom_loop_ascension']));
    assert.deepEqual(fromSet, ['lore_boss_sovereign', 'lore_anom_loop_ascension']);
    assert.deepEqual(loadLoreCodex(storage), fromSet);

    // Corruption resilience
    storage.setItem(STORAGE_KEYS.LORE_CODEX, '{broken json!!!');
    assert.deepEqual(loadLoreCodex(storage), []);
    storage.setItem(STORAGE_KEYS.LORE_CODEX, '{"not":"array"}');
    assert.deepEqual(loadLoreCodex(storage), []);

    const throwingStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    assert.deepEqual(loadLoreCodex(throwingStorage), []);
    assert.doesNotThrow(() => saveLoreCodex(throwingStorage, ['lore_sector_accretion']));
  });
});

describe('V2 60 Hz Deterministic Tryhard AI Pilot & AR2. Replay Parity', () => {
  const fullEngine = {
    createSimulation,
    stepSimulation,
    chooseUpgrade,
    rerollUpgradeDraft,
    banishUpgradeChoice,
    chooseAnomaly,
  };

  it('AI Pilot clears multi-wave combat including Wave 3 Boss, emits commentary, and passes bit-exact AR2. verifyReplay (PICK + REROLL + BANISH + ANOMALY)', () => {
    const seed = 4242;
    const sim = createSimulation({ seed, difficulty: 'standard', mode: 'arcade' });
    const pilot = createAIPilot({ posture: AI_POSTURES.AGGRESSIVE, personality: 'TRYHARD' });
    const recorder = new ReplayRecorder({ seed, difficulty: 'standard', mode: 'arcade' });

    const events = [];
    const commentaryLines = [];
    let bossKills = 0;
    let forcedOneReroll = false;

    // Fight live until Wave 3 Boss is killed AND Wave 4 is cleared into Wave 5!
    while (sim.tick < 12000 && sim.status !== 'game_over' && sim.wave <= 4) {
      while (sim.status === 'anomaly_event' || sim.status === 'upgrade_draft') {
        if (sim.status === 'upgrade_draft' && !forcedOneReroll && sim.wave === 4 && sim.player.rerolls > 0) {
          forcedOneReroll = true;
          recorder.recordDraftAction(sim.tick, DRAFT_ACTION_KINDS.REROLL, 0);
          assert.equal(rerollUpgradeDraft(sim, events), true);
          events.length = 0;
          continue;
        }
        const dec = decideAIDraftAction(sim, pilot);
        if (dec.kind === 'anomaly') {
          recorder.recordDraftAction(sim.tick, DRAFT_ACTION_KINDS.ANOMALY, dec.index);
          assert.equal(chooseAnomaly(sim, dec.index, events), true);
        } else if (dec.kind === 'reroll') {
          recorder.recordDraftAction(sim.tick, DRAFT_ACTION_KINDS.REROLL, 0);
          assert.equal(rerollUpgradeDraft(sim, events), true);
        } else if (dec.kind === 'banish') {
          recorder.recordDraftAction(sim.tick, DRAFT_ACTION_KINDS.BANISH, dec.index);
          assert.equal(banishUpgradeChoice(sim, dec.index, events), true);
        } else {
          recorder.recordUpgrade(sim.tick, dec.index);
          assert.equal(chooseUpgrade(sim, dec.index, events), true);
        }
        const line = generateLiveCommentary(events, sim, pilot);
        if (line) commentaryLines.push(line);
        events.length = 0;
      }

      if (sim.status !== 'playing') break;

      if (sim.boss && pilot.posture !== AI_POSTURES.BOSS_BURST) {
        setAIPosture(pilot, AI_POSTURES.BOSS_BURST, 'Apex boss detected');
      } else if (!sim.boss && pilot.posture === AI_POSTURES.BOSS_BURST) {
        setAIPosture(pilot, AI_POSTURES.AGGRESSIVE, 'Returning to sweep tempo');
      }

      const aiFrame = computeAIInput(sim, pilot);
      assert.ok(aiFrame.telemetry && Number.isFinite(aiFrame.telemetry.dangerLevel));
      assert.ok(Array.isArray(aiFrame.telemetry.lookaheadPoints) && aiFrame.telemetry.lookaheadPoints.length === 3);

      recorder.recordTick(aiFrame);
      stepSimulation(sim, aiFrame, events);

      if (events.some((e) => e.type === 'boss_kill')) {
        bossKills += 1;
      }
      const line = generateLiveCommentary(events, sim, pilot);
      if (line) commentaryLines.push(line);
      events.length = 0;
    }

    assert.equal(sim.status, 'playing', `AI Pilot should survive through Wave 4 into Wave 5, ended ${sim.status}`);
    assert.equal(sim.wave, 5, `expected AI Pilot to reach Wave 5, reached Wave ${sim.wave}`);
    assert.ok(sim.kills >= 25, `expected AI Pilot kills >= 25, got ${sim.kills}`);
    assert.ok(bossKills >= 1, 'expected AI Pilot to defeat Wave 3 Boss (THE SINGULARITY ARCHITECT)');
    assert.ok(commentaryLines.length >= 2, `expected live commentary callouts, got ${commentaryLines.length}`);

    const summary = getSimulationSummary(sim);
    const liveHash = sim.stateHash || computeStateHash(sim);
    assert.equal(summary.stateHash, liveHash);

    const code = recorder.toCode();
    assert.ok(code.startsWith('AR2.'), `expected AR2. prefix, got ${code.slice(0, 8)}`);

    // Verify all 4 DRAFT_ACTION_KINDS were recorded and round-trip cleanly in AR2.
    const decoded = decodeReplay(code);
    const actionKinds = new Set(decoded.draftActions.map((a) => a.kind));
    assert.ok(actionKinds.has(DRAFT_ACTION_KINDS.PICK), 'expected PICK action in AR2 replay');
    assert.ok(actionKinds.has(DRAFT_ACTION_KINDS.REROLL), 'expected REROLL action in AR2 replay');
    assert.ok(actionKinds.has(DRAFT_ACTION_KINDS.BANISH), 'expected BANISH action in AR2 replay');
    assert.ok(actionKinds.has(DRAFT_ACTION_KINDS.ANOMALY), 'expected ANOMALY action in AR2 replay');

    // Bit-exact verification via verifyReplay!
    const verified = verifyReplay(code, fullEngine, liveHash);
    assert.equal(verified.valid, true, `AR2. verifyReplay failed: ${verified.error}`);
    assert.equal(verified.hashMatched, true);
    assert.equal(verified.finalHash, liveHash);
    assert.equal(verified.score, sim.score);
    assert.equal(verified.wave, sim.wave);
    assert.equal(verified.kills, sim.kills);
    assert.equal(verified.ticks, sim.tick);
  });

  it('produces 100% identical AR2. replay codes and stateHashes across two independent AI Pilot runs', () => {
    const runAI = () => {
      const sim = createSimulation({ seed: 1337, difficulty: 'standard', mode: 'arcade' });
      const pilot = createAIPilot({ posture: AI_POSTURES.AGGRESSIVE });
      const rec = new ReplayRecorder({ seed: 1337, difficulty: 'standard', mode: 'arcade' });
      const events = [];
      for (let i = 0; i < 900 && sim.status !== 'game_over'; i += 1) {
        while (sim.status === 'anomaly_event' || sim.status === 'upgrade_draft') {
          const dec = decideAIDraftAction(sim, pilot);
          if (dec.kind === 'anomaly') {
            rec.recordDraftAction(sim.tick, DRAFT_ACTION_KINDS.ANOMALY, dec.index);
            chooseAnomaly(sim, dec.index, events);
          } else if (dec.kind === 'reroll') {
            rec.recordDraftAction(sim.tick, DRAFT_ACTION_KINDS.REROLL, 0);
            rerollUpgradeDraft(sim, events);
          } else if (dec.kind === 'banish') {
            rec.recordDraftAction(sim.tick, DRAFT_ACTION_KINDS.BANISH, dec.index);
            banishUpgradeChoice(sim, dec.index, events);
          } else {
            rec.recordUpgrade(sim.tick, dec.index);
            chooseUpgrade(sim, dec.index, events);
          }
          events.length = 0;
        }
        const input = computeAIInput(sim, pilot);
        rec.recordTick(input);
        stepSimulation(sim, input, events);
        events.length = 0;
      }
      return { code: rec.toCode(), hash: sim.stateHash, score: sim.score, ticks: sim.tick };
    };

    const r1 = runAI();
    const r2 = runAI();
    assert.equal(r1.code, r2.code, 'independent AI Pilot runs on the same seed must emit identical AR2 codes');
    assert.equal(r1.hash, r2.hash);
    assert.equal(r1.score, r2.score);
    assert.equal(r1.ticks, r2.ticks);
  });

  it('setAIPosture validates postures and decideAIDraftAction enforces Synergy > Low-HP Survival priority', () => {
    const pilot = createAIPilot({ posture: AI_POSTURES.AGGRESSIVE });
    assert.equal(pilot.posture, 'AGGRESSIVE');

    assert.ok(setAIPosture(pilot, 'graze_farm', 'Farming Chrono'));
    assert.equal(pilot.posture, 'GRAZE_FARM');
    assert.equal(pilot.postureReason, 'Farming Chrono');

    assert.equal(setAIPosture(pilot, 'INVALID_MODE'), null);
    assert.equal(pilot.posture, 'GRAZE_FARM', 'invalid posture must leave existing posture unchanged');

    // Low-HP emergency survival priority when no Tier-2 Synergy is offered
    const lowHpSim = createSimulation({ seed: 500, difficulty: 'standard' });
    lowHpSim.status = 'upgrade_draft';
    lowHpSim.player.hp = 1;
    lowHpSim.pendingUpgrades = [
      { id: 'quantum_crit', name: 'Quantum Crit', tier: 1, rarity: 'RARE', maxStacks: 4, currentStacks: 0 },
      { id: 'hull_nanites', name: 'Hull Nanites', tier: 1, rarity: 'COMMON', maxStacks: 5, currentStacks: 0 },
      { id: 'singularity_lance', name: 'Singularity Lance', tier: 1, rarity: 'EPIC', maxStacks: 2, currentStacks: 0 },
    ];
    const emergDec = decideAIDraftAction(lowHpSim, pilot);
    assert.equal(emergDec.kind, 'pick');
    assert.equal(emergDec.index, 1, 'AI at 1 HP must prioritize Hull Nanites');

    // Tier-2 Synergy overrides even low-HP survival
    lowHpSim.pendingUpgrades[0] = {
      id: 'syn_immortal_chassis',
      name: 'Immortal Chassis',
      tier: 2,
      rarity: 'SYNERGY',
      maxStacks: 1,
      currentStacks: 0,
    };
    const synDec = decideAIDraftAction(lowHpSim, pilot);
    assert.equal(synDec.kind, 'pick');
    assert.equal(synDec.index, 0, 'AI must always prioritize Tier-2 Overclock Synergy');
  });
});

describe('V2 Broadcast Studio Unit Tests (YouTube Chat, Twitch IRC, Vote Aggregator & FFmpeg Pipeline)', () => {
  const youtubeChatUrl = new URL('../broadcast/youtube_chat.mjs', import.meta.url);
  const twitchChatUrl = new URL('../broadcast/twitch_chat.mjs', import.meta.url);
  const ffmpegPipelineUrl = new URL('../broadcast/ffmpeg_pipeline.mjs', import.meta.url);

  const hasYoutubeChat = existsSync(fileURLToPath(youtubeChatUrl));
  const hasTwitchChat = existsSync(fileURLToPath(twitchChatUrl));
  const hasFfmpegPipeline = existsSync(fileURLToPath(ffmpegPipelineUrl));

  it('parses !1/!2/!3/!reroll/!banish 2/!aggro/!graze/!survive/!boss commands and tallies YouTube + Twitch votes', async (t) => {
    if (!hasYoutubeChat) {
      t.skip('broadcast/youtube_chat.mjs not yet present on disk (awaiting V2-SA7)');
      return;
    }

    const ytMod = await import(youtubeChatUrl.href);
    const { parseChatCommand, createVoteAggregator } = ytMod;
    assert.equal(typeof parseChatCommand, 'function', 'broadcast/youtube_chat.mjs must export parseChatCommand');
    assert.equal(typeof createVoteAggregator, 'function', 'broadcast/youtube_chat.mjs must export createVoteAggregator');

    // Exact draft commands: !1, !2, !3, !reroll, !banish 2
    assert.deepEqual(
      { kind: parseChatCommand('!1').kind, index: parseChatCommand('!1').index },
      { kind: 'pick', index: 0 },
    );
    assert.deepEqual(
      { kind: parseChatCommand('!2').kind, index: parseChatCommand('!2').index },
      { kind: 'pick', index: 1 },
    );
    assert.deepEqual(
      { kind: parseChatCommand('!3').kind, index: parseChatCommand('!3').index },
      { kind: 'pick', index: 2 },
    );
    assert.equal(parseChatCommand('!reroll').kind, 'reroll');

    const banish2 = parseChatCommand('!banish 2');
    assert.equal(banish2.kind, 'banish');
    assert.equal(banish2.index, 1);
    assert.equal(parseChatCommand('!banish 4'), null, 'out-of-range !banish 4 must be rejected');

    // Exact posture commands: !aggro, !graze, !survive, !boss
    assert.equal(parseChatCommand('!aggro').posture, 'AGGRESSIVE');
    assert.equal(parseChatCommand('!graze').posture, 'GRAZE_FARM');
    assert.equal(parseChatCommand('!survive').posture, 'SURVIVE');
    assert.equal(parseChatCommand('!boss').posture, 'BOSS_BURST');

    // Non-command chatter must return null
    assert.equal(parseChatCommand('gg awesome phase-dash!'), null);
    assert.equal(parseChatCommand(''), null);

    // Multi-platform YouTube + Twitch vote tallying + per-user deduplication + reset
    const agg = createVoteAggregator({ postureWindowMs: 45000 });
    const now = 1_700_000_000_000;

    assert.equal(agg.recordVote({ platform: 'youtube', userId: 'yt-1', text: '!2', now }).accepted, true);
    assert.equal(agg.recordVote({ platform: 'twitch', userId: 'tw-1', text: '!2', now }).accepted, true);
    assert.equal(agg.recordVote({ platform: 'youtube', userId: 'yt-2', text: '!1', now }).accepted, true);
    // Same YouTube user changing vote from !1 -> !banish 2 replaces (never double-counts!)
    assert.equal(agg.recordVote({ platform: 'youtube', userId: 'yt-2', text: '!banish 2', now }).accepted, true);
    assert.equal(agg.recordVote({ platform: 'twitch', userId: 'tw-2', text: '!reroll', now }).accepted, true);
    // Cross-platform posture votes
    assert.equal(agg.recordVote({ platform: 'youtube', userId: 'yt-1', text: '!graze', now }).accepted, true);
    assert.equal(agg.recordVote({ platform: 'twitch', userId: 'tw-3', text: '!graze', now }).accepted, true);
    assert.equal(agg.recordVote({ platform: 'twitch', userId: 'tw-4', text: '!boss', now }).accepted, true);
    // Non-command ignored
    assert.equal(agg.recordVote({ platform: 'twitch', userId: 'tw-5', text: 'hello chat', now }).accepted, false);

    const summary = agg.getSummary(now);
    assert.equal(summary.totalDraftVotes, 4);
    assert.deepEqual(summary.draft.pick, [0, 2, 0]);
    assert.equal(summary.draft.reroll, 1);
    assert.deepEqual(summary.draft.banish, [0, 1, 0]);
    assert.equal(summary.draftWinner.kind, 'pick');
    assert.equal(summary.draftWinner.index, 1);
    assert.equal(summary.draftWinner.votes, 2);

    assert.equal(summary.totalPostureVotes, 3);
    assert.equal(summary.posture.GRAZE_FARM, 2);
    assert.equal(summary.posture.BOSS_BURST, 1);
    assert.equal(summary.postureWinner.posture, 'GRAZE_FARM');
    assert.equal(summary.postureWinner.votes, 2);
    assert.equal(summary.counts['!2'], 2);
    assert.equal(summary.counts['!banish 2'], 1);
    assert.equal(summary.counts['!graze'], 2);

    agg.resetDraftVotes();
    assert.equal(agg.getSummary(now).totalDraftVotes, 0);
    assert.equal(agg.getSummary(now).totalPostureVotes, 3);
  });

  it('parses Twitch IRC PRIVMSG (plain & IRCv3 tagged) and PING keepalive lines cleanly', async (t) => {
    if (!hasTwitchChat) {
      t.skip('broadcast/twitch_chat.mjs not yet present on disk (awaiting V2-SA7)');
      return;
    }

    const { parseIrcLine, createTwitchChatBridge } = await import(twitchChatUrl.href);
    assert.equal(typeof parseIrcLine, 'function', 'broadcast/twitch_chat.mjs must export parseIrcLine');

    const ping = parseIrcLine('PING :tmi.twitch.tv\r\n');
    assert.ok(ping);
    assert.equal(ping.command, 'PING');
    assert.equal(ping.text, 'tmi.twitch.tv');

    const plainPriv = parseIrcLine(':viewer42!viewer42@viewer42.tmi.twitch.tv PRIVMSG #aetherrift :!banish 2');
    assert.ok(plainPriv);
    assert.equal(plainPriv.command, 'PRIVMSG');
    assert.equal(plainPriv.nick, 'viewer42');
    assert.equal(plainPriv.channel, 'aetherrift');
    assert.equal(plainPriv.text, '!banish 2');

    const taggedPriv = parseIrcLine(
      '@badge-info=;badges=moderator/1;color=#38F9FF;display-name=PilotZero;mod=1;user-id=9001 :pilotzero!pilotzero@pilotzero.tmi.twitch.tv PRIVMSG #aetherrift :!graze',
    );
    assert.ok(taggedPriv);
    assert.equal(taggedPriv.command, 'PRIVMSG');
    assert.equal(taggedPriv.author, 'PilotZero');
    assert.equal(taggedPriv.authorId, '9001');
    assert.equal(taggedPriv.channel, 'aetherrift');
    assert.equal(taggedPriv.text, '!graze');
    assert.equal(taggedPriv.isMod, true);

    // Also verify createTwitchChatBridge PING->PONG & PRIVMSG->onCommand via mock WebSocket (zero network)
    if (typeof createTwitchChatBridge === 'function') {
      const sentLines = [];
      const receivedCommands = [];
      let mockSocket = null;
      class MockWebSocket {
        constructor() {
          this.readyState = 1;
          this.listeners = new Map();
          mockSocket = this;
        }
        addEventListener(type, fn) {
          this.listeners.set(type, fn);
        }
        send(data) {
          sentLines.push(String(data));
        }
        close() {
          this.readyState = 3;
        }
        emit(type, payload) {
          const fn = this.listeners.get(type);
          if (fn) fn(payload);
        }
      }

      const bridge = createTwitchChatBridge({
        username: 'aetherbot',
        oauthToken: 'secret_twitch_oauth_token_1234',
        channel: '#aetherrift',
        WebSocketImpl: MockWebSocket,
        onCommand: (cmd) => receivedCommands.push(cmd),
      });
      bridge.start();
      mockSocket.emit('open', {});
      mockSocket.emit('message', { data: 'PING :tmi.twitch.tv\r\n' });
      mockSocket.emit('message', {
        data: ':viewer42!viewer42@viewer42.tmi.twitch.tv PRIVMSG #aetherrift :!boss\r\n',
      });
      bridge.stop();

      assert.ok(sentLines.some((l) => l.startsWith('PONG :tmi.twitch.tv')), 'bridge must reply PONG to Twitch PING');
      assert.equal(receivedCommands.length, 1);
      assert.equal(receivedCommands[0].platform, 'twitch');
      assert.equal(receivedCommands[0].command.posture, 'BOSS_BURST');
    }
  });

  it('builds FFmpeg args for local, youtube, twitch, and dual (-f tee) and strictly redacts stream keys', async (t) => {
    if (!hasFfmpegPipeline) {
      t.skip('broadcast/ffmpeg_pipeline.mjs not yet present on disk (awaiting V2-SA7)');
      return;
    }

    const { buildFfmpegArgs, redactFfmpegArgs } = await import(ffmpegPipelineUrl.href);
    assert.equal(typeof buildFfmpegArgs, 'function', 'ffmpeg_pipeline.mjs must export buildFfmpegArgs');
    assert.equal(typeof redactFfmpegArgs, 'function', 'ffmpeg_pipeline.mjs must export redactFfmpegArgs');

    const ytSecret = 'yt-live-super-secret-99887766';
    const twSecret = 'live_99887766_twitchSuperSecretKey';

    // 1. local MP4
    const localArgs = buildFfmpegArgs({
      target: 'local',
      outFile: '/tmp/aether_test_capture.mp4',
      resolution: '1280x720',
      fps: 60,
    });
    assert.ok(Array.isArray(localArgs) && localArgs.length > 6);
    assert.ok(localArgs.includes('-movflags') && localArgs.includes('+faststart'));
    assert.equal(localArgs[localArgs.length - 1], '/tmp/aether_test_capture.mp4');

    // 2. youtube RTMPS (with 2s GOP = 120 @ 60fps & AAC 48kHz)
    const ytArgs = buildFfmpegArgs({
      target: 'youtube',
      youtubeKey: ytSecret,
      resolution: '1920x1080',
      fps: 60,
    });
    assert.ok(ytArgs.includes('-g') && ytArgs[ytArgs.indexOf('-g') + 1] === '120');
    assert.ok(ytArgs.includes('flv'));
    assert.ok(ytArgs.some((a) => a === `rtmp://a.rtmp.youtube.com/live2/${ytSecret}`));

    // 3. twitch RTMP
    const twArgs = buildFfmpegArgs({
      target: 'twitch',
      twitchKey: twSecret,
      resolution: '1280x720',
      fps: 60,
    });
    assert.ok(twArgs.includes('flv'));
    assert.ok(twArgs.some((a) => a === `rtmp://live.twitch.tv/app/${twSecret}`));

    // 4. dual (-f tee single-encode fanout to YouTube + Twitch)
    const dualArgs = buildFfmpegArgs({
      target: 'dual',
      youtubeKey: ytSecret,
      twitchKey: twSecret,
      resolution: '1280x720',
      fps: 60,
    });
    const teeFlagIdx = dualArgs.indexOf('-f');
    assert.ok(teeFlagIdx >= 0 && dualArgs.includes('tee'), 'dual target must use ffmpeg -f tee muxer');
    assert.ok(dualArgs.includes('+global_header'), 'dual tee output must enable +global_header for FLV slaves');
    const teeSpec = dualArgs[dualArgs.length - 1];
    assert.ok(teeSpec.includes(ytSecret) && teeSpec.includes(twSecret));

    // 5. Missing stream key validation fails closed
    assert.throws(() => buildFfmpegArgs({ target: 'youtube' }), Error);
    assert.throws(() => buildFfmpegArgs({ target: 'twitch' }), Error);
    assert.throws(() => buildFfmpegArgs({ target: 'dual', youtubeKey: ytSecret }), Error);

    // 6. Strict secret redaction (INV-SEC) with explicit secret list AND automatic URL pattern scrubbing
    const redactedWithSecrets = redactFfmpegArgs(dualArgs, [ytSecret, twSecret]);
    const strWithSecrets = redactedWithSecrets.join(' ');
    assert.ok(!strWithSecrets.includes(ytSecret), 'INV-SEC violated: youtubeKey leaked in redactFfmpegArgs!');
    assert.ok(!strWithSecrets.includes(twSecret), 'INV-SEC violated: twitchKey leaked in redactFfmpegArgs!');
    assert.ok(strWithSecrets.includes('<REDACTED>'));

    const redactedAuto = redactFfmpegArgs(dualArgs);
    const strAuto = redactedAuto.join(' ');
    assert.ok(!strAuto.includes(ytSecret), 'INV-SEC violated: auto redactFfmpegArgs leaked youtubeKey!');
    assert.ok(!strAuto.includes(twSecret), 'INV-SEC violated: auto redactFfmpegArgs leaked twitchKey!');
    assert.ok(strAuto.includes('rtmp://a.rtmp.youtube.com/live2/<REDACTED>'));
    assert.ok(strAuto.includes('rtmp://live.twitch.tv/app/<REDACTED>'));
  });

  it('rejects FFmpeg -f tee stream key injection characters (|, [, ], whitespace, newline) while accepting valid keys', async (t) => {
    if (!hasFfmpegPipeline) {
      t.skip('broadcast/ffmpeg_pipeline.mjs not yet present on disk (awaiting V2-SA7)');
      return;
    }

    const { buildFfmpegArgs, redactFfmpegArgs } = await import(ffmpegPipelineUrl.href);

    const validKey = 'abcd-1234_ef.56';
    const validTwinKey = 'tw_9876-gh.01';
    const maliciousKeys = [
      'valid|evil',
      'valid|[f=null]/dev/null',
      'bad[key',
      'bad]key',
      'bad key',
      'bad\tkey',
      'bad\nkey',
      'bad\rkey',
      'evil/path',
    ];

    for (const badKey of maliciousKeys) {
      assert.throws(
        () => buildFfmpegArgs({ target: 'youtube', youtubeKey: badKey }),
        /Invalid YOUTUBE_STREAM_KEY|disallowed characters/i,
        `youtube target must reject malicious key: ${JSON.stringify(badKey)}`,
      );
      assert.throws(
        () => buildFfmpegArgs({ target: 'twitch', twitchKey: badKey }),
        /Invalid TWITCH_STREAM_KEY|disallowed characters/i,
        `twitch target must reject malicious key: ${JSON.stringify(badKey)}`,
      );
      assert.throws(
        () => buildFfmpegArgs({ target: 'dual', youtubeKey: badKey, twitchKey: validTwinKey }),
        /Invalid YOUTUBE_STREAM_KEY|disallowed characters/i,
        `dual (-f tee) must reject malicious youtubeKey: ${JSON.stringify(badKey)}`,
      );
      assert.throws(
        () => buildFfmpegArgs({ target: 'dual', youtubeKey: validKey, twitchKey: badKey }),
        /Invalid TWITCH_STREAM_KEY|disallowed characters/i,
        `dual (-f tee) must reject malicious twitchKey: ${JSON.stringify(badKey)}`,
      );
    }

    // Valid keys with letters, digits, hyphens, underscores, and dots MUST be accepted cleanly
    const ytValidArgs = buildFfmpegArgs({ target: 'youtube', youtubeKey: validKey, resolution: '1280x720', fps: 60 });
    assert.ok(ytValidArgs.includes(`rtmp://a.rtmp.youtube.com/live2/${validKey}`));

    const twValidArgs = buildFfmpegArgs({ target: 'twitch', twitchKey: validKey, resolution: '1280x720', fps: 60 });
    assert.ok(twValidArgs.includes(`rtmp://live.twitch.tv/app/${validKey}`));

    const dualValidArgs = buildFfmpegArgs({
      target: 'dual',
      youtubeKey: validKey,
      twitchKey: validTwinKey,
      resolution: '1280x720',
      fps: 60,
    });
    assert.ok(dualValidArgs.includes('tee'));
    const teeTarget = dualValidArgs[dualValidArgs.length - 1];
    assert.ok(teeTarget.includes(validKey) && teeTarget.includes(validTwinKey));

    // And redactFfmpegArgs strictly hides valid keys with dots/hyphens/underscores
    const redacted = redactFfmpegArgs(dualValidArgs).join(' ');
    assert.ok(!redacted.includes(validKey), 'validKey with dots/hyphens must be redacted');
    assert.ok(!redacted.includes(validTwinKey), 'validTwinKey with dots/hyphens must be redacted');
  });

  it('falls back to Twitch anonymous read-only IRC (justinfan) on auth rejection so viewer votes stay active', async (t) => {
    if (!hasTwitchChat) {
      t.skip('broadcast/twitch_chat.mjs not present');
      return;
    }

    const { createTwitchChatBridge } = await import(twitchChatUrl.href);
    const sockets = [];
    const commands = [];
    const errors = [];

    class FallbackMockSocket {
      constructor() {
        this.readyState = 1;
        this.listeners = new Map();
        this.sent = [];
        sockets.push(this);
      }
      addEventListener(type, fn) {
        this.listeners.set(type, fn);
      }
      send(data) {
        this.sent.push(String(data));
      }
      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        const fn = this.listeners.get('close');
        if (fn) fn({});
      }
      emit(type, payload) {
        const fn = this.listeners.get(type);
        if (fn) fn(payload);
      }
    }

    const bridge = createTwitchChatBridge({
      username: 'broadcaster1',
      oauthToken: 'bad_token_value',
      channel: 'broadcaster1',
      WebSocketImpl: FallbackMockSocket,
      reconnectDelayMs: 10,
      onCommand: (cmd) => commands.push(cmd),
      onError: (err) => errors.push(err.message),
    });

    bridge.start();
    assert.equal(sockets.length, 1);
    sockets[0].emit('open', {});
    assert.ok(sockets[0].sent.some((l) => l.startsWith('PASS oauth:bad_token_value')));

    // Simulate Twitch rejecting token
    sockets[0].emit('message', {
      data: ':tmi.twitch.tv NOTICE * :Login authentication failed\r\n',
    });

    // Wait briefly for the 10ms reconnect timer to spin up anonymous socket
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(sockets.length, 2, 'bridge should reconnect cleanly in anonymous read-only mode');
    sockets[1].emit('open', {});
    assert.ok(
      !sockets[1].sent.some((l) => l.startsWith('PASS ')),
      'anonymous read-only reconnect must NOT send PASS',
    );
    assert.ok(
      sockets[1].sent.some((l) => /^NICK justinfan\d+/.test(l)),
      'anonymous read-only reconnect must use justinfan nick',
    );
    assert.ok(sockets[1].sent.some((l) => l.startsWith('JOIN #broadcaster1')));
    sockets[1].emit('message', { data: ':tmi.twitch.tv 001 justinfan12345 :Welcome, GLHF!\r\n' });

    assert.equal(bridge.getStatus().readOnly, true);
    assert.equal(bridge.getStatus().joined, true);
    assert.equal(bridge.sendChat('hello'), false, 'sendChat must be suppressed in read-only mode');

    // Even the broadcaster voting in their own chat must be delivered in read-only mode
    sockets[1].emit('message', {
      data: ':broadcaster1!broadcaster1@broadcaster1.tmi.twitch.tv PRIVMSG #broadcaster1 :!2\r\n',
    });
    assert.equal(commands.length, 1);
    assert.equal(commands[0].command.kind, 'pick');
    assert.equal(commands[0].command.index, 1);
    assert.equal(errors.length, 1);
    assert.ok(!errors[0].includes('bad_token_value'), 'INV-SEC: rejected token must never leak in error message');

    bridge.stop();
  });

  it('backs off quietly on YouTube Data API v3 403 SERVICE_DISABLED and logs the enable URL once', async (t) => {
    if (!hasYoutubeChat) {
      t.skip('broadcast/youtube_chat.mjs not present');
      return;
    }

    const { createYouTubeChatBridge } = await import(youtubeChatUrl.href);
    const errors = [];
    const enableUrl = 'https://console.developers.google.com/apis/api/youtube.googleapis.com/overview?project=123456';

    const mockFetch = async (url) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: 'mock_access_token_xyz', expires_in: 3600 }),
        };
      }
      return {
        ok: false,
        status: 403,
        text: async () => JSON.stringify({
          error: {
            code: 403,
            message: `YouTube Data API v3 has not been used in project 123456 before or it is disabled. Enable it by visiting ${enableUrl}`,
          },
        }),
      };
    };

    const bridge = createYouTubeChatBridge({
      clientId: 'cid',
      clientSecret: 'csec_secret_1234',
      refreshToken: 'rtok_secret_5678',
      fetchImpl: mockFetch,
      onError: (err) => errors.push(err.message),
    });

    await bridge.start();
    // Second manual poll should remain silent (no duplicate error spam)
    await bridge.pollOnce();
    bridge.stop();

    assert.equal(bridge.getStatus().apiDisabled, true);
    assert.equal(errors.length, 1, 'SERVICE_DISABLED 403 must only log once instead of spamming');
    assert.ok(errors[0].includes(enableUrl), 'error message must surface exact GCP enable URL');
    assert.ok(!errors[0].includes('mock_access_token_xyz'), 'INV-SEC: access_token must never leak');
  });

  it('counter-audit P0-7: AI Pilot targets active boss shield pylons (no py variable-shadowing NaN bug)', async () => {
    const sim = createSimulation({ seed: 20260404, difficulty: 'standard', mode: 'arcade' });
    sim.wave = 3;
    sim.enemies.length = 0;
    sim.bullets.length = 0;
    const { createBoss } = await import(new URL('../src/engine/boss.js', import.meta.url).href);
    sim.boss = createBoss(sim, 3);
    assert.ok(sim.boss && Array.isArray(sim.boss.pylons) && sim.boss.pylons.length > 0, 'Wave 3 boss must have shield pylons');

    const pilot = createAIPilot({ posture: 'BOSS_BURST', personality: 'TRYHARD' });
    const aiFrame = computeAIInput(sim, pilot);
    assert.equal(
      aiFrame.telemetry.targetKind,
      'boss_pylon',
      `AI must lock onto boss_pylon first (got ${aiFrame.telemetry.targetKind})`,
    );
    assert.ok(
      Number.isFinite(aiFrame.aimAngle) &&
        Number.isFinite(aiFrame.telemetry.targetX) &&
        Number.isFinite(aiFrame.telemetry.targetY),
      'aim angle and pylon target coordinates must never be NaN',
    );
  });

  it('counter-audit P0-1/P0-3/P1-5: 4K60 dual pipeline streams bit-exact H.264 copy to YouTube + 1080p60 6000k CBR scale_vt to Twitch with FIFO recovery', async () => {
    const { buildFfmpegArgs, redactFfmpegArgs } = await import(ffmpegPipelineUrl.href);
    const ytKey = 'yt-4k-secret-key-9999';
    const twKey = 'live_tw_1080p60_secret_8888';

    const args = buildFfmpegArgs({
      target: 'dual',
      youtubeKey: ytKey,
      twitchKey: twKey,
      resolution: '3840x2160',
      twitchResolution: '1920x1080',
      twitchBitrate: '6000k',
      fps: 60,
      inputCodec: 'h264',
      platform: 'darwin',
    });

    assert.ok(args.includes('-progress') && args.includes('pipe:1'), 'must emit -progress pipe:1 for real-time /health telemetry');
    assert.ok(args.includes('copy'), 'YouTube 4K60 branch must stream-copy H.264 with zero generational loss');
    assert.ok(args.includes('scale=1920:1080:flags=bilinear,format=yuv420p'), 'Twitch branch must downscale cleanly to 1080p');
    assert.ok(args.includes('libx264') && args.includes('superfast'), 'Twitch branch uses CPU superfast to avoid VideoToolbox contention with Chrome 4K60');
    assert.ok(args.includes('-b:v') && args.includes('6000k') && args.includes('-maxrate'), 'Twitch branch must enforce 6000k CBR cap');
    assert.ok(args.includes('fifo') && args.includes('flvflags=no_duration_filesize'), 'both outputs must isolate via FIFO muxer with auto-recovery');
    assert.ok(!args.includes('tee'), '4K dual mode must NOT use single-bitrate -f tee (would break Twitch 6000k cap)');

    const redacted = redactFfmpegArgs(args, [ytKey, twKey]).join(' ');
    assert.ok(!redacted.includes(ytKey) && !redacted.includes(twKey), 'INV-SEC: stream keys must be redacted');
    assert.ok(redacted.includes('rtmp://a.rtmp.youtube.com/live2/<REDACTED>'));
    assert.ok(redacted.includes('rtmp://live.twitch.tv/app/<REDACTED>'));
  });

  it('counter-audit P0-4: zero-copy chunk-queue WS decoder handles split 128 KiB masked 4K media frames bit-for-bit', async () => {
    const { createWsFrameDecoder } = await import(new URL('../broadcast/stream_server.mjs', import.meta.url).href);
    const payload = Buffer.alloc(131072);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 17) & 0xff;
    const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);

    // Build masked binary frame with 64-bit extended length (127)
    const header = Buffer.alloc(14);
    header[0] = 0x82; // FIN + binary
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
    mask.copy(header, 10);

    const maskedPayload = Buffer.allocUnsafe(payload.length);
    for (let i = 0; i < payload.length; i += 1) {
      maskedPayload[i] = payload[i] ^ mask[i & 3];
    }
    const wire = Buffer.concat([header, maskedPayload]);

    const received = [];
    const decoder = createWsFrameDecoder({
      onMessage: (op, data) => received.push({ op, data }),
      onError: (err) => {
        throw err;
      },
    });

    // Feed in jagged TCP chunks (e.g. 7 bytes, 1021 bytes, 4099 bytes...)
    let pos = 0;
    const stepSizes = [7, 13, 1021, 4099, 16381, 32771];
    let stepIdx = 0;
    while (pos < wire.length) {
      const sz = stepSizes[stepIdx % stepSizes.length];
      stepIdx += 1;
      decoder.push(wire.subarray(pos, Math.min(wire.length, pos + sz)));
      pos += sz;
    }

    assert.equal(received.length, 1);
    assert.equal(received[0].op, 0x2);
    assert.ok(received[0].data.equals(payload), 'decoded 128 KiB 4K frame must match original bytes bit-for-bit');
  });

  it('counter-audit P0-6: renderer scales offscreen sprite/backdrop cache to 3x for native 4K UHD canvas', async () => {
    const { createRenderer, resizeRenderer } = await import(new URL('../src/render/renderer.js', import.meta.url).href);
    const mockCanvas = {
      width: 1280,
      height: 720,
      clientWidth: 1280,
      clientHeight: 720,
      getContext: () => null,
    };
    const r = createRenderer(mockCanvas, { desynchronized: false });
    assert.equal(r.sprites.scale, 1);

    resizeRenderer(r, 1920, 1080, 1);
    assert.equal(r.sprites.scale, 2, '1080p viewport must select 2x offscreen cache');

    resizeRenderer(r, 2880, 1620, 1);
    assert.equal(r.sprites.scale, 3, '4K UHD arena viewport (2880x1620) must select 3x native 4K offscreen cache');
  });

  it('counter-audit P0-9: detects Matroska/WebM EBML session headers cleanly to prevent Non-monotonic DTS corruption on Chrome restarts', async () => {
    const { isEbmlHeader } = await import(ffmpegPipelineUrl.href);
    assert.equal(isEbmlHeader(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42])), true);
    assert.equal(isEbmlHeader(Buffer.from([0x1f, 0x43, 0xb6, 0x75])), false, 'Matroska Cluster header must not trigger full session recycle');
    assert.equal(isEbmlHeader(Buffer.from([0x1a, 0x45])), false, 'truncated buffer must return false');
    assert.equal(isEbmlHeader(null), false);
  });
});

describe('V3 Unbroken Odyssey: 8 Distinct Realms, Infinite Narrative, Zero-Pause Flow & Live World Events', () => {
  it('generates 8 distinct cosmic realms + infinite Horizon II/III/IV+ levels with unique science dispatches & crescendo difficulty', async () => {
    const {
      ODYSSEY_REALMS,
      DEEP_SCIENCE_CHAPTERS,
      getOdysseyLevelSpec,
      getOdysseyStageDispatch,
    } = await import(new URL('../src/engine/odyssey.js', import.meta.url).href);

    assert.equal(ODYSSEY_REALMS.length, 8);
    assert.ok(DEEP_SCIENCE_CHAPTERS.length >= 24);

    const realmIds = new Set(ODYSSEY_REALMS.map((r) => r.id));
    const landmarks = new Set(ODYSSEY_REALMS.map((r) => r.landmark));
    assert.equal(realmIds.size, 8, 'all 8 cosmic realms must have unique IDs');
    assert.equal(landmarks.size, 8, 'all 8 cosmic realms must have unique animated celestial landmarks');

    let prevScale = 0;
    const seenScience = new Set();
    for (let lvl = 1; lvl <= 32; lvl += 1) {
      const spec = getOdysseyLevelSpec(lvl);
      assert.equal(spec.level, lvl);
      assert.ok(spec.difficultyScale > prevScale, `level ${lvl} difficulty must crescendo monotonically`);
      prevScale = spec.difficultyScale;
      if (lvl >= 9) {
        assert.equal(spec.dualHazards, true, `Horizon II+ level ${lvl} must activate dual cosmic hazards`);
      }
      seenScience.add(spec.scienceTitle);
      for (let stg = 1; stg <= 4; stg += 1) {
        const tx = getOdysseyStageDispatch(lvl, stg);
        assert.ok(tx && tx.text && tx.text.length > 24, `level ${lvl} stage ${stg} must emit rich narrative prose`);
      }
    }
    assert.equal(seenScience.size, 32, 'Levels 1..32 must each teach a unique real astrophysics phenomenon');
  });

  it('runs zero-pause Odyssey flow across multi-stage combat, live non-blocking relic evolution, and all 6 real-time viewer world events', async () => {
    const {
      createSimulation: createSim,
      stepSimulation: stepSim,
      resolveLiveDraft,
      rerollLiveDraft,
      triggerViewerWorldEvent,
    } = await import(new URL('../src/engine/simulation.js', import.meta.url).href);
    const { parseChatCommand } = await import(new URL('../broadcast/youtube_chat.mjs', import.meta.url).href);

    // Verify all 6 non-interruptive viewer world commands parse cleanly
    for (const [raw, expectedId] of [
      ['!overdrive', 'overdrive'],
      ['!emp', 'emp'],
      ['!chrono', 'chrono'],
      ['!meteor', 'meteor'],
      ['!surge', 'surge'],
      ['!chaos', 'surge'],
      ['!aegis', 'aegis'],
      ['!heal', 'aegis'],
    ]) {
      const parsed = parseChatCommand(raw);
      assert.equal(parsed?.kind, 'event', `${raw} must parse as live world event`);
      assert.equal(parsed?.eventId, expectedId);
    }

    const sim = createSim({ seed: 20261212, difficulty: 'standard', mode: 'odyssey', continuousFlow: true });
    assert.equal(sim.continuousFlow, true);
    assert.equal(sim.odysseyLevel, 1);
    assert.equal(sim.odysseyStage, 1);

    const pilot = createAIPilot({ posture: 'AGGRESSIVE', personality: 'TRYHARD' });
    const events = [];

    // Trigger all 6 real-time viewer world events mid-flight without pausing!
    for (const evId of ['overdrive', 'emp', 'chrono', 'meteor', 'surge', 'aegis']) {
      const res = triggerViewerWorldEvent(sim, evId, 'TestViewer', events);
      assert.equal(res.ok, true, `viewer event ${evId} must trigger cleanly`);
      // Verify cooldown prevents immediate spam
      const spam = triggerViewerWorldEvent(sim, evId, 'Spammer', events);
      assert.equal(spam.ok, false);
      assert.equal(spam.reason, 'cooldown');
    }
    assert.ok(sim.overdriveTicks > 0, '!overdrive must activate overdriveTicks');
    assert.ok(sim.forcedChronoTicks > 0, '!chrono must activate forcedChronoTicks');
    assert.ok(sim.hazards.some((h) => h.kind === 'meteor'), '!meteor must spawn physical comets');
    assert.ok(sim.hazards.some((h) => h.kind === 'aegis_pod'), '!aegis must drop physical repair pod');

    // Clear stage 1 -> 2 -> 3 -> 4 -> Level 2 Stage 1 while verifying status NEVER freezes!
    for (let step = 0; step < 5; step += 1) {
      sim.enemies.length = 0;
      sim.wavePendingSpawns.length = 0;
      sim.boss = null;
      for (let t = 0; t < 45; t += 1) {
        const aiFrame = computeAIInput(sim, pilot);
        assert.ok(Number.isFinite(aiFrame.aimAngle), 'AI aim must never be NaN across new hazards');
        stepSim(sim, aiFrame, events);
        assert.equal(sim.status, 'playing', 'Odyssey flow MUST NEVER freeze into upgrade_draft or anomaly_event');
      }
      if (sim.liveDraft) {
        assert.equal(rerollLiveDraft(sim, events), true, 'live mid-flight reroll must succeed without pausing');
        assert.equal(resolveLiveDraft(sim, 0, events), true, 'live mid-flight relic resolution must succeed');
        assert.equal(sim.status, 'playing');
      }
    }
    assert.ok(sim.odysseyLevel >= 2, `expected seamless progression into Level 2+, got Level ${sim.odysseyLevel}`);
    assert.equal(sim.biome?.id, 'helios_photosphere', 'Level 2 must seamlessly enter Helios Photosphere');
  });
});
