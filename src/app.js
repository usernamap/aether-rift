/**
 * AETHER RIFT — Application Orchestrator
 * Fixed-timestep 60 Hz simulation loop, accessible native <dialog> UI,
 * deterministic replay verification/playback, persistence, Web Audio, and PWA registration.
 */

import { FIXED_DT, TICK_RATE, CHRONO_MAX, DIFFICULTIES } from './engine/constants.js';
import {
  createSimulation,
  stepSimulation,
  chooseUpgrade,
  getSimulationSummary,
} from './engine/simulation.js';
import {
  ReplayRecorder,
  ReplayPlayer,
  encodeReplay,
  decodeReplay,
  verifyReplay,
} from './engine/replay.js';
import {
  getDailySeedString,
  getDailySeedUint32,
  parseCustomSeed,
} from './engine/dailySeed.js';
import {
  loadLeaderboard,
  saveRunRecord,
  loadSettings,
  saveSettings,
} from './engine/storage.js';
import { createRenderer, resizeRenderer, renderFrame } from './render/renderer.js';
import { createAudioEngine } from './audio/synth.js';
import { createInputController } from './input/controller.js';

const MAX_FRAME_DT = 0.1;
const MAX_STEPS_PER_FRAME = 6;
const VALID_MODES = new Set(['arcade', 'daily', 'custom']);
const VALID_DIFFICULTIES = new Set(Object.keys(DIFFICULTIES));

/**
 * Safe localStorage wrapper with in-memory fallback for restricted sandboxes.
 */
function createSafeStorage() {
  try {
    const testKey = '__aether_rift_probe__';
    window.localStorage.setItem(testKey, '1');
    window.localStorage.removeItem(testKey);
    return window.localStorage;
  } catch {
    const mem = new Map();
    return {
      getItem(key) {
        return mem.has(key) ? mem.get(key) : null;
      },
      setItem(key, value) {
        mem.set(key, String(value));
      },
      removeItem(key) {
        mem.delete(key);
      },
    };
  }
}

function generateRandomSeedUint32() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] >>> 0;
  }
  return ((Date.now() & 0xffffffff) ^ 0x9e3779b9) >>> 0;
}

function getUpgradeStackCount(upgrades, id) {
  if (!upgrades) return 0;
  if (upgrades instanceof Map) return Number(upgrades.get(id)) || 0;
  if (Array.isArray(upgrades)) return upgrades.filter((item) => item === id).length;
  if (typeof upgrades === 'object') return Number(upgrades[id]) || 0;
  return 0;
}

function formatScore(value) {
  return Math.max(0, Math.floor(Number(value) || 0)).toLocaleString('en-US');
}

function formatCombo(value) {
  const num = Number(value) || 1;
  return `×${num.toFixed(1)}`;
}

function formatModeLabel(mode) {
  if (mode === 'daily') return 'Daily';
  if (mode === 'custom') return 'Custom';
  return 'Arcade';
}

function formatDifficultyLabel(diff) {
  return DIFFICULTIES[diff]?.label || 'Standard';
}

function initApp() {
  const storage = createSafeStorage();

  // --- DOM References ---
  const arenaStage = document.getElementById('arena-main');
  const canvas = document.getElementById('game-canvas');
  const startOverlay = document.getElementById('start-overlay');
  const launchForm = document.getElementById('launch-form');
  const startDailyDate = document.getElementById('start-daily-date');
  const customSeedRow = document.getElementById('custom-seed-row');
  const customSeedInput = document.getElementById('custom-seed-input');

  const hudSeedBadge = document.getElementById('hud-seed-badge');
  const hudScore = document.getElementById('hud-score');
  const hudWave = document.getElementById('hud-wave');
  const hudHpPips = document.getElementById('hud-hp-pips');
  const hudHpText = document.getElementById('hud-hp-text');
  const hudChronoBar = document.getElementById('hud-chrono-bar');
  const hudChronoVal = document.getElementById('hud-chrono-val');
  const hudCombo = document.getElementById('hud-combo');

  const btnPause = document.getElementById('btn-pause');
  const btnOpenReplay = document.getElementById('btn-open-replay');
  const btnOpenLeaderboard = document.getElementById('btn-open-leaderboard');
  const btnOpenHelp = document.getElementById('btn-open-help');
  const btnToggleSound = document.getElementById('btn-toggle-sound');
  const btnToggleTelemetry = document.getElementById('btn-toggle-telemetry');

  const btnStartReplay = document.getElementById('btn-start-replay');
  const btnStartLeaderboard = document.getElementById('btn-start-leaderboard');
  const btnStartHelp = document.getElementById('btn-start-help');

  const replayBar = document.getElementById('replay-bar');
  const replayProgressText = document.getElementById('replay-progress-text');
  const replayVerifyBadge = document.getElementById('replay-verify-badge');
  const replaySpeedBtns = Array.from(document.querySelectorAll('[data-replay-speed]'));
  const btnReplayPause = document.getElementById('btn-replay-pause');
  const btnReplayExit = document.getElementById('btn-replay-exit');

  const touchControlsEl = document.getElementById('touch-controls');
  const footerAutoFireState = document.getElementById('footer-autofire-state');
  const footerPwaState = document.getElementById('footer-pwa-state');
  const srAnnouncer = document.getElementById('sr-announcer');

  // Native <dialog> Modals
  const dialogPause = document.getElementById('dialog-pause');
  const dialogUpgrade = document.getElementById('dialog-upgrade');
  const dialogGameOver = document.getElementById('dialog-gameover');
  const dialogReplay = document.getElementById('dialog-replay');
  const dialogLeaderboard = document.getElementById('dialog-leaderboard');
  const dialogHelp = document.getElementById('dialog-help');

  const allDialogs = [
    dialogPause,
    dialogUpgrade,
    dialogGameOver,
    dialogReplay,
    dialogLeaderboard,
    dialogHelp,
  ];

  // Pause dialog controls
  const pauseWave = document.getElementById('pause-wave');
  const pauseScore = document.getElementById('pause-score');
  const pauseSeed = document.getElementById('pause-seed');
  const pauseHash = document.getElementById('pause-hash');
  const settingVolume = document.getElementById('setting-volume');
  const settingVolumeVal = document.getElementById('setting-volume-val');
  const settingMuted = document.getElementById('setting-muted');
  const settingAutoFire = document.getElementById('setting-autofire');
  const settingReducedMotion = document.getElementById('setting-reduced-motion');
  const settingTelemetry = document.getElementById('setting-telemetry');

  // Upgrade dialog controls
  const upgradeWaveBadge = document.getElementById('upgrade-wave-badge');
  const upgradeCardsContainer = document.getElementById('upgrade-cards');

  // Game over dialog controls
  const goRecordBadge = document.getElementById('go-record-badge');
  const goScore = document.getElementById('go-score');
  const goWave = document.getElementById('go-wave');
  const goKills = document.getElementById('go-kills');
  const goCombo = document.getElementById('go-combo');
  const goGrazes = document.getElementById('go-grazes');
  const goModeDiff = document.getElementById('go-mode-diff');
  const goSeed = document.getElementById('go-seed');
  const goHash = document.getElementById('go-hash');
  const goReplayCode = document.getElementById('go-replay-code');
  const btnCopyReplay = document.getElementById('btn-copy-replay');
  const btnGoWatchReplay = dialogGameOver.querySelector('button[value="watch-replay"]');
  const goCopyStatus = document.getElementById('go-copy-status');

  // Replay dialog controls
  const replayCodeInput = document.getElementById('replay-code-input');
  const btnVerifyReplay = document.getElementById('btn-verify-replay');
  const btnWatchReplay = document.getElementById('btn-watch-replay');
  const btnLoadLastReplay = document.getElementById('btn-load-last-replay');
  const replayVerifyResult = document.getElementById('replay-verify-result');
  const rvStatusBadge = document.getElementById('rv-status-badge');
  const rvElapsed = document.getElementById('rv-elapsed');
  const rvMessage = document.getElementById('rv-message');
  const rvMetrics = document.getElementById('rv-metrics');
  const rvHash = document.getElementById('rv-hash');
  const rvScore = document.getElementById('rv-score');
  const rvWave = document.getElementById('rv-wave');
  const rvTicks = document.getElementById('rv-ticks');
  const rvKills = document.getElementById('rv-kills');

  // Leaderboard dialog controls
  const leaderboardEmpty = document.getElementById('leaderboard-empty');
  const leaderboardTableWrap = document.getElementById('leaderboard-table-wrap');
  const leaderboardTbody = document.getElementById('leaderboard-tbody');

  // --- Core Subsystems ---
  const renderer = createRenderer(canvas);
  const audio = createAudioEngine();
  let settings = loadSettings(storage);

  const systemReducedMotionQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  function effectiveReducedMotion() {
    return Boolean(settings.reducedMotion || systemReducedMotionQuery?.matches);
  }

  // --- Application State ---
  /** @type {'title'|'playing'|'paused'|'upgrade_draft'|'game_over'|'replay'} */
  let appPhase = 'title';
  let pausedByInfoDialog = false;

  let activeSim = null;
  let previewSim = createSimulation({
    seed: getDailySeedUint32(),
    difficulty: 'standard',
    mode: 'daily',
  });
  let recorder = null;
  let currentRunConfig = {
    mode: 'arcade',
    difficulty: VALID_DIFFICULTIES.has(settings.difficulty) ? settings.difficulty : 'standard',
    seed: 1337,
    seedLabel: '1337',
  };
  let lastReplayCode = null;
  let lastRunStateHash = null;

  // Replay playback state
  let replayPlayer = null;
  let activeReplayCode = null;
  let replaySpeed = 1;
  let replayPaused = false;
  let replayFinished = false;
  let replayExpectedVerify = null;
  let replayExpectedHash = null;
  let replayExpectedMatched = null; // null | true | false
  let replayLiveVerified = null; // null | true | false
  let replayFrameIndex = 0;
  let replayConsumedUpgradeTicks = new Set();
  let replayHadError = false;

  // Timing & Perf Telemetry
  let accumulator = 0;
  let lastFrameTime = performance.now();
  let fpsEma = 60;
  const perfStats = {
    fps: 60,
    frameMs: 16.67,
    frameTimeMs: 16.67,
    simMs: 0,
    simStepMs: 0,
    renderMs: 0,
    tickMs: 0,
    ticksThisFrame: 0,
    tickRate: TICK_RATE,
    entities: 0,
    bullets: 0,
    enemies: 0,
    wells: 0,
    shards: 0,
    gridCells: 0,
    spatialCells: 0,
  };

  // Dirty-checked HUD cache to avoid redundant DOM writes at 60 FPS
  const hudCache = {
    score: '',
    wave: '',
    hp: -1,
    maxHp: -1,
    chronoPct: -1,
    chronoActive: null,
    combo: '',
    comboHot: null,
    replayProgress: '',
  };

  // Pending events triggered outside simulation step (e.g., upgrade pick)
  const pendingEvents = [];

  // --- Screen Reader Announcer ---
  let lastAnnouncement = '';
  function announce(message) {
    if (!srAnnouncer || !message) return;
    // Note: Keep live region outside inert dialogs and announce before showModal().
    if (message === lastAnnouncement) {
      srAnnouncer.textContent = '';
      queueMicrotask(() => {
        srAnnouncer.textContent = message;
      });
    } else {
      srAnnouncer.textContent = message;
    }
    lastAnnouncement = message;
  }

  // --- Settings Synchronization ---
  function applySettingsToRuntime() {
    audio.setMuted(Boolean(settings.muted));
    audio.setVolume(typeof settings.volume === 'number' ? settings.volume : 0.65);

    document.documentElement.dataset.reducedMotion = effectiveReducedMotion() ? 'true' : 'false';

    btnToggleSound.setAttribute('aria-pressed', settings.muted ? 'true' : 'false');
    btnToggleTelemetry.setAttribute('aria-pressed', settings.showTelemetry ? 'true' : 'false');

    const volPct = Math.round((typeof settings.volume === 'number' ? settings.volume : 0.65) * 100);
    settingVolume.value = String(volPct);
    settingVolumeVal.textContent = `${volPct}%`;
    settingMuted.checked = Boolean(settings.muted);
    settingReducedMotion.checked = Boolean(settings.reducedMotion);
    settingTelemetry.checked = Boolean(settings.showTelemetry);

    const diffRadio = launchForm.querySelector(
      `input[name="run-difficulty"][value="${settings.difficulty}"]`
    );
    if (diffRadio) diffRadio.checked = true;
  }

  function updateSettings(partial) {
    settings = saveSettings(storage, partial);
    applySettingsToRuntime();
  }

  function syncAutoFireIndicators(isAutoFire) {
    settingAutoFire.checked = isAutoFire;
    footerAutoFireState.textContent = isAutoFire ? 'Auto-Fire: On (F)' : 'Auto-Fire: Off (F)';
  }

  // --- Input Controller ---
  const inputController = createInputController(canvas, renderer, touchControlsEl, {
    onPause: () => {
      if (appPhase === 'playing') {
        pauseGame();
      }
    },
    onTelemetryToggle: () => {
      const next = !settings.showTelemetry;
      updateSettings({ showTelemetry: next });
      announce(next ? 'Telemetry overlay enabled.' : 'Telemetry overlay hidden.');
    },
    onAutoFireChange: (enabled) => {
      syncAutoFireIndicators(enabled);
      announce(enabled ? 'Auto-fire enabled.' : 'Auto-fire disabled.');
    },
    onFirstGesture: () => {
      audio.unlock();
    },
  });

  // --- Canvas Sizing ---
  function handleResize() {
    if (!arenaStage) return;
    const rect = arenaStage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    resizeRenderer(renderer, rect.width, rect.height, dpr);
  }

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => handleResize());
    ro.observe(arenaStage);
  }
  window.addEventListener('resize', handleResize);
  handleResize();

  // --- Modern Web Guidance: `closedby="any"` progressive fallback for Safari ---
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutsideDialog = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutsideDialog(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutsideDialog(e, dialog)) {
          dialog.close('');
        }
        pressedOutside = false;
      });
    }
  }

  // --- Dialog Utilities ---
  function getOpenDialog() {
    return allDialogs.find((d) => d && d.open) || null;
  }

  function closeAllDialogs() {
    for (const d of allDialogs) {
      if (d && d.open) {
        d.returnValue = '';
        d.close('');
      }
    }
  }

  function syncHudActionAvailability() {
    const canPause = appPhase === 'playing' || appPhase === 'paused';
    btnPause.disabled = !canPause;
    touchControlsEl.hidden = appPhase !== 'playing';
  }

  function updateSeedBadge(mode, label, isReplayMode = false) {
    if (isReplayMode) {
      hudSeedBadge.textContent = `REPLAY · ${label}`;
      hudSeedBadge.dataset.mode = 'replay';
      return;
    }
    if (mode === 'daily') {
      hudSeedBadge.textContent = `DAILY · ${label}`;
      hudSeedBadge.dataset.mode = 'daily';
    } else if (mode === 'custom') {
      hudSeedBadge.textContent = `SEED · ${label}`;
      hudSeedBadge.dataset.mode = 'custom';
    } else {
      hudSeedBadge.textContent = `ARCADE · #${label}`;
      hudSeedBadge.dataset.mode = 'arcade';
    }
  }

  // --- HUD Synchronization ---
  function syncHud(sim) {
    if (!sim) return;

    const scoreStr = formatScore(sim.score);
    if (scoreStr !== hudCache.score) {
      hudScore.textContent = scoreStr;
      hudCache.score = scoreStr;
    }

    const waveStr =
      sim.boss && sim.boss.hp > 0 ? `W${sim.wave} BOSS P${sim.boss.phase || 1}` : `W${sim.wave}`;
    if (waveStr !== hudCache.wave) {
      hudWave.textContent = waveStr;
      hudCache.wave = waveStr;
    }

    const hp = Math.max(0, Math.floor(sim.player?.hp ?? 0));
    const maxHp = Math.max(1, Math.floor(sim.player?.maxHp ?? 5));
    if (hp !== hudCache.hp || maxHp !== hudCache.maxHp) {
      hudHpText.textContent = `${hp}/${maxHp}`;
      hudHpPips.replaceChildren();
      const isLow = hp <= 1;
      for (let i = 0; i < maxHp; i++) {
        const pip = document.createElement('span');
        pip.className = 'hp-pip';
        pip.dataset.filled = i < hp ? 'true' : 'false';
        pip.dataset.low = isLow ? 'true' : 'false';
        hudHpPips.appendChild(pip);
      }
      hudCache.hp = hp;
      hudCache.maxHp = maxHp;
    }

    const chrono = Math.max(0, Math.min(CHRONO_MAX, Number(sim.player?.chrono) || 0));
    const chronoPct = Math.round((chrono / CHRONO_MAX) * 100);
    const chronoActive = Boolean(sim.player?.chronoActive);
    if (chronoPct !== hudCache.chronoPct || chronoActive !== hudCache.chronoActive) {
      hudChronoBar.value = chronoPct;
      hudChronoBar.dataset.active = chronoActive ? 'true' : 'false';
      hudChronoVal.textContent = `${chronoPct}%`;
      hudCache.chronoPct = chronoPct;
      hudCache.chronoActive = chronoActive;
    }

    const comboVal = Number(sim.player?.combo) || 1;
    const comboStr = formatCombo(comboVal);
    const comboHot = comboVal >= 3;
    if (comboStr !== hudCache.combo || comboHot !== hudCache.comboHot) {
      hudCombo.textContent = comboStr;
      hudCombo.dataset.hot = comboHot ? 'true' : 'false';
      hudCache.combo = comboStr;
      hudCache.comboHot = comboHot;
    }
  }

  // --- Title / Start Screen ---
  function refreshDailyDateLabel() {
    const utcDate = getDailySeedString();
    startDailyDate.textContent = `UTC ${utcDate}`;
    if (appPhase === 'title') {
      updateSeedBadge('daily', utcDate, false);
    }
  }

  function resetReplayState() {
    replayPlayer = null;
    activeReplayCode = null;
    replayPaused = false;
    replayFinished = false;
    replayExpectedVerify = null;
    replayExpectedHash = null;
    replayExpectedMatched = null;
    replayLiveVerified = null;
    replayFrameIndex = 0;
    replayConsumedUpgradeTicks = new Set();
    replayHadError = false;
  }

  function showTitleScreen() {
    closeAllDialogs();
    appPhase = 'title';
    pausedByInfoDialog = false;
    activeSim = null;
    recorder = null;
    resetReplayState();

    inputController.setEnabled(false);
    audio.suspend();

    replayBar.hidden = true;
    startOverlay.hidden = false;

    previewSim = createSimulation({
      seed: getDailySeedUint32(),
      difficulty: settings.difficulty || 'standard',
      mode: 'daily',
    });
    syncHud(previewSim);
    refreshDailyDateLabel();
    syncHudActionAvailability();
    document.title = 'AETHER RIFT — Gravity Bullet-Hell Arena';
  }

  // --- Run Lifecycle ---
  function resolveRunSeed(mode, explicitSeed) {
    if (typeof explicitSeed === 'number' && Number.isFinite(explicitSeed)) {
      const seedUint32 = explicitSeed >>> 0;
      return { seedUint32, label: String(seedUint32) };
    }
    if (typeof explicitSeed === 'string' && explicitSeed.trim().length > 0) {
      return parseCustomSeed(explicitSeed);
    }
    if (mode === 'daily') {
      return {
        seedUint32: getDailySeedUint32(),
        label: getDailySeedString(),
      };
    }
    if (mode === 'custom') {
      return parseCustomSeed(customSeedInput.value);
    }
    const seedUint32 = generateRandomSeedUint32();
    return {
      seedUint32,
      label: String(seedUint32),
    };
  }

  function startRun(opts = {}) {
    audio.unlock();
    closeAllDialogs();

    const mode = VALID_MODES.has(opts.mode) ? opts.mode : getSelectedMode();
    const difficulty = VALID_DIFFICULTIES.has(opts.difficulty)
      ? opts.difficulty
      : getSelectedDifficulty();
    const { seedUint32, label } = resolveRunSeed(mode, opts.seed);

    updateSettings({ difficulty });

    currentRunConfig = {
      mode,
      difficulty,
      seed: seedUint32,
      seedLabel: label,
    };

    activeSim = createSimulation({
      seed: seedUint32,
      difficulty,
      mode,
    });
    recorder = new ReplayRecorder({
      seed: seedUint32,
      difficulty,
      mode,
    });

    resetReplayState();
    pausedByInfoDialog = false;
    pendingEvents.length = 0;

    appPhase = 'playing';
    accumulator = 0;
    lastFrameTime = performance.now();

    startOverlay.hidden = true;
    replayBar.hidden = true;
    updateSeedBadge(mode, label, false);
    syncHud(activeSim);
    syncHudActionAvailability();

    inputController.setEnabled(true);
    if (!settings.muted) {
      audio.resume();
    }

    document.title = `Wave 1 | AETHER RIFT`;
    announce(`Run started. ${formatModeLabel(mode)} mode, ${formatDifficultyLabel(difficulty)} difficulty, Wave 1.`);
    return getStateSummary();
  }

  function pauseGame() {
    if (appPhase !== 'playing' || !activeSim) return;
    appPhase = 'paused';
    inputController.setEnabled(false);
    audio.suspend();

    const summary = getSimulationSummary(activeSim);
    pauseWave.textContent = `Wave ${summary.wave}`;
    pauseScore.textContent = formatScore(summary.score);
    pauseSeed.textContent = currentRunConfig.seedLabel;
    pauseHash.textContent = summary.stateHash || '00000000';

    syncHudActionAvailability();
    announce('Simulation paused.');

    if (!dialogPause.open) {
      dialogPause.showModal();
    }
  }

  function resumeGame() {
    if (!activeSim || activeSim.status !== 'playing') return;
    appPhase = 'playing';
    pausedByInfoDialog = false;
    accumulator = 0;
    lastFrameTime = performance.now();
    inputController.setEnabled(true);
    if (!settings.muted) {
      audio.resume();
    }
    syncHudActionAvailability();
    announce('Simulation resumed.');
  }

  // --- Upgrade Draft ---
  function openUpgradeDraft() {
    if (!activeSim || activeSim.status !== 'upgrade_draft') return;
    appPhase = 'upgrade_draft';
    inputController.setEnabled(false);
    syncHudActionAvailability();

    upgradeWaveBadge.textContent = `WAVE ${activeSim.wave} CLEARED`;
    upgradeCardsContainer.replaceChildren();

    const choices = Array.isArray(activeSim.pendingUpgrades) ? activeSim.pendingUpgrades : [];
    choices.forEach((upg, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'upgrade-card';
      btn.dataset.upgradeIndex = String(index);
      if (index === 0) {
        btn.autofocus = true;
      }

      const topRow = document.createElement('div');
      topRow.className = 'upgrade-card-top';

      const keyBadge = document.createElement('span');
      keyBadge.className = 'upgrade-key';
      keyBadge.textContent = String(index + 1);

      const tagEl = document.createElement('span');
      tagEl.className = 'upgrade-tag';
      tagEl.textContent = String(upg.tag || 'MODULE');

      topRow.append(keyBadge, tagEl);

      const nameEl = document.createElement('span');
      nameEl.className = 'upgrade-name';
      nameEl.textContent = String(upg.name || `Upgrade ${index + 1}`);

      const descEl = document.createElement('span');
      descEl.className = 'upgrade-desc';
      descEl.textContent = String(upg.description || '');

      const owned = getUpgradeStackCount(activeSim.player?.upgrades, upg.id);
      const maxStacks = Number(upg.maxStacks) || 1;
      const stacksEl = document.createElement('span');
      stacksEl.className = 'upgrade-stacks';
      stacksEl.textContent = `Stack ${owned} / ${maxStacks}`;

      btn.append(topRow, nameEl, descEl, stacksEl);
      btn.addEventListener('click', () => {
        triggerUpgradeChoice(index);
      });

      upgradeCardsContainer.appendChild(btn);
    });

    announce(`Wave ${activeSim.wave} cleared. Choose one of ${choices.length} tactical upgrades.`);

    if (!dialogUpgrade.open) {
      dialogUpgrade.showModal();
    }
  }

  function triggerUpgradeChoice(choiceIndex) {
    if (
      appPhase !== 'upgrade_draft' ||
      !activeSim ||
      activeSim.status !== 'upgrade_draft' ||
      !recorder
    ) {
      return false;
    }
    const idx = Number(choiceIndex);
    const choices = activeSim.pendingUpgrades || [];
    if (!Number.isInteger(idx) || idx < 0 || idx >= choices.length) return false;

    const chosen = choices[idx];
    const tickBefore = activeSim.tick;

    const upgradeEvents = [];
    const ok = chooseUpgrade(activeSim, idx, upgradeEvents);
    if (!ok) return false;

    recorder.recordUpgrade(tickBefore, idx);

    if (upgradeEvents.length > 0) {
      audio.processEvents(upgradeEvents, activeSim);
      pendingEvents.push(...upgradeEvents);
    }

    if (dialogUpgrade.open) {
      dialogUpgrade.returnValue = 'picked';
      dialogUpgrade.close('picked');
    }

    appPhase = 'playing';
    accumulator = 0;
    lastFrameTime = performance.now();
    inputController.setEnabled(true);
    syncHud(activeSim);
    syncHudActionAvailability();
    document.title = `Wave ${activeSim.wave} | AETHER RIFT`;
    announce(`${chosen?.name || 'Upgrade'} installed. Wave ${activeSim.wave} engaged.`);
    return true;
  }

  // --- Game Over & Export ---
  function encodeCurrentRecorder() {
    if (!recorder) return null;
    try {
      return encodeReplay(recorder.exportPayload());
    } catch {
      try {
        return recorder.toCode();
      } catch {
        return null;
      }
    }
  }

  function handleGameOver() {
    if (!activeSim) return;
    appPhase = 'game_over';
    inputController.setEnabled(false);
    syncHudActionAvailability();

    const summary = getSimulationSummary(activeSim);
    const encodedReplay = encodeCurrentRecorder();
    lastReplayCode = encodedReplay;
    lastRunStateHash = encodedReplay ? summary.stateHash : null;

    const record = {
      id: `${Date.now().toString(36)}-${summary.stateHash}`,
      dateIso: new Date().toISOString(),
      score: summary.score,
      wave: summary.wave,
      kills: summary.kills,
      maxCombo: summary.maxCombo,
      difficulty: summary.difficulty,
      mode: summary.mode,
      seed: summary.seed,
      stateHash: summary.stateHash,
      replayCode: encodedReplay || '',
    };

    const updatedBoard = saveRunRecord(storage, record);
    const isTopRecord = updatedBoard.length > 0 && updatedBoard[0].id === record.id;

    goScore.textContent = formatScore(summary.score);
    goWave.textContent = `Wave ${summary.wave}`;
    goKills.textContent = formatScore(summary.kills);
    goCombo.textContent = formatCombo(summary.maxCombo);
    goGrazes.textContent = formatScore(summary.grazeCount);
    goModeDiff.textContent = `${formatModeLabel(summary.mode)} · ${formatDifficultyLabel(summary.difficulty)}`;
    goSeed.textContent = String(summary.seed);
    goHash.textContent = String(summary.stateHash || '00000000');

    if (encodedReplay) {
      goReplayCode.value = encodedReplay;
      btnCopyReplay.disabled = false;
      if (btnGoWatchReplay) btnGoWatchReplay.disabled = false;
    } else {
      goReplayCode.value = 'Replay unavailable';
      btnCopyReplay.disabled = true;
      if (btnGoWatchReplay) btnGoWatchReplay.disabled = true;
    }
    goCopyStatus.textContent = '';

    goRecordBadge.hidden = false;
    goRecordBadge.textContent = isTopRecord ? 'NEW #1 HIGH SCORE' : 'SAVED TO HALL OF FAME';

    document.title = `Run Complete (${formatScore(summary.score)}) | AETHER RIFT`;
    announce(
      `Game over. Final score ${formatScore(summary.score)}, reached Wave ${summary.wave}, deterministic hash ${summary.stateHash}.`
    );

    if (!dialogGameOver.open) {
      dialogGameOver.showModal();
    }
  }

  // --- Replay Verification & Live Ghost Playback ---
  function setReplaySpeed(nextSpeed) {
    const speed = [1, 2, 4].includes(nextSpeed) ? nextSpeed : 1;
    replaySpeed = speed;
    for (const btn of replaySpeedBtns) {
      const btnSpeed = Number(btn.dataset.replaySpeed);
      btn.setAttribute('aria-pressed', btnSpeed === speed ? 'true' : 'false');
    }
  }

  function updateReplayVerificationBadge(state, text) {
    replayVerifyBadge.dataset.state = state;
    replayVerifyBadge.textContent = text;
  }

  function applyReplayUpgradeAtExactTick() {
    if (!activeSim || !replayPlayer || activeSim.status !== 'upgrade_draft') {
      return { applied: false, ok: true };
    }
    const exactTick = activeSim.tick;
    if (replayConsumedUpgradeTicks.has(exactTick)) {
      return { applied: false, ok: true };
    }
    const rawChoice = replayPlayer.getUpgradeForTick(exactTick);
    if (rawChoice === null || rawChoice === undefined) {
      return { applied: false, ok: true };
    }
    const choiceIdx =
      typeof rawChoice === 'number'
        ? rawChoice
        : rawChoice && typeof rawChoice.index === 'number'
          ? rawChoice.index
          : -1;
    replayConsumedUpgradeTicks.add(exactTick);
    tickEvents.length = 0;
    const applied = chooseUpgrade(activeSim, choiceIdx, tickEvents);
    if (!applied) {
      replayHadError = true;
      return { applied: true, ok: false };
    }
    for (let i = 0; i < tickEvents.length; i++) {
      frameEvents.push(tickEvents[i]);
    }
    return { applied: true, ok: true };
  }

  function finishReplayPlayback() {
    if (replayFinished || !activeSim) return;
    replayFinished = true;
    const liveSummary = getSimulationSummary(activeSim);
    const verifyHash = replayExpectedVerify?.finalHash || '';
    const liveMatchesHeadless = Boolean(
      !replayHadError &&
        replayExpectedVerify?.valid &&
        verifyHash &&
        liveSummary.stateHash === verifyHash
    );

    if (replayExpectedHash) {
      const isVerified = liveMatchesHeadless && liveSummary.stateHash === replayExpectedHash;
      replayLiveVerified = isVerified;
      if (isVerified) {
        updateReplayVerificationBadge('verified', `VERIFIED · ${liveSummary.stateHash}`);
        announce(
          `Replay complete. Deterministic hash ${liveSummary.stateHash} verified against original run.`
        );
      } else {
        updateReplayVerificationBadge('mismatch', `MISMATCH · ${liveSummary.stateHash}`);
        announce('Replay complete with hash mismatch.');
      }
    } else {
      replayLiveVerified = liveMatchesHeadless;
      if (liveMatchesHeadless) {
        updateReplayVerificationBadge('verified', `VALIDATED · ${liveSummary.stateHash}`);
        announce(
          `Replay complete. Deterministic simulation validated with hash ${liveSummary.stateHash}.`
        );
      } else {
        updateReplayVerificationBadge('mismatch', `MISMATCH · ${liveSummary.stateHash}`);
        announce('Replay complete with deterministic divergence.');
      }
    }

    btnReplayPause.textContent = 'Restart';
  }

  function loadReplayCode(code, { autoPlay = true, expectedHash = null } = {}) {
    const trimmed = typeof code === 'string' ? code.trim() : '';
    if (!trimmed) {
      return { ok: false, valid: false, error: 'Replay code is empty.' };
    }

    const knownHash =
      typeof expectedHash === 'string' && expectedHash.trim().length > 0
        ? expectedHash.trim().toLowerCase()
        : null;

    let decoded;
    let verified;
    let verifyWallMs = 0;
    try {
      const t0 = performance.now();
      decoded = decodeReplay(trimmed);
      verified = verifyReplay(trimmed, {
        createSimulation,
        stepSimulation,
        chooseUpgrade,
      });
      verifyWallMs = performance.now() - t0;
    } catch (err) {
      return {
        ok: false,
        valid: false,
        error: err instanceof Error ? err.message : 'Invalid replay payload.',
      };
    }

    const matchesKnownHash = knownHash
      ? Boolean(verified.valid && verified.finalHash === knownHash)
      : null;
    const honestValid = knownHash ? matchesKnownHash : Boolean(verified.valid);
    const statusLabel = !honestValid ? 'MISMATCH' : knownHash ? 'VERIFIED' : 'VALIDATED';

    if (!autoPlay) {
      return {
        ok: true,
        ...verified,
        valid: honestValid,
        expectedHash: knownHash,
        hashMatched: matchesKnownHash,
        statusLabel,
        verifyWallMs,
        decoded,
      };
    }

    audio.unlock();
    closeAllDialogs();

    activeSim = createSimulation({
      seed: decoded.seed,
      difficulty: decoded.difficulty,
      mode: decoded.mode,
    });
    recorder = null;
    replayPlayer = new ReplayPlayer(decoded);
    activeReplayCode = trimmed;
    replayExpectedVerify = verified;
    replayExpectedHash = knownHash;
    replayExpectedMatched = honestValid;
    replayLiveVerified = null;
    replayPaused = false;
    replayFinished = false;
    replayFrameIndex = 0;
    replayConsumedUpgradeTicks = new Set();
    replayHadError = false;
    pausedByInfoDialog = false;
    pendingEvents.length = 0;

    setReplaySpeed(1);
    appPhase = 'replay';
    accumulator = 0;
    lastFrameTime = performance.now();

    startOverlay.hidden = true;
    replayBar.hidden = false;
    btnReplayPause.textContent = 'Pause';

    updateSeedBadge(decoded.mode, String(decoded.seed), true);
    if (honestValid) {
      updateReplayVerificationBadge('verified', `${statusLabel} · ${verified.finalHash}`);
    } else {
      updateReplayVerificationBadge('mismatch', 'MISMATCH');
    }

    const totalTicks = replayPlayer.totalTicks();
    replayProgressText.textContent = `0 / ${totalTicks}`;
    hudCache.replayProgress = replayProgressText.textContent;

    inputController.setEnabled(false);
    if (!settings.muted) {
      audio.resume();
    }
    syncHud(activeSim);
    syncHudActionAvailability();

    document.title = `Ghost Replay | AETHER RIFT`;
    announce(
      `Replay playback started. ${statusLabel} hash ${verified.finalHash}, ${totalTicks} ticks.`
    );

    return {
      ok: true,
      ...verified,
      valid: honestValid,
      expectedHash: knownHash,
      hashMatched: matchesKnownHash,
      statusLabel,
    };
  }

  function renderReplayVerificationPanel(result) {
    replayVerifyResult.hidden = false;
    if (!result.ok) {
      replayCodeInput.setAttribute('aria-invalid', 'true');
      rvStatusBadge.dataset.state = 'error';
      rvStatusBadge.textContent = 'INVALID';
      rvElapsed.textContent = '';
      rvMessage.textContent = result.error || 'Could not decode replay code.';
      rvMetrics.hidden = true;
      announce(`Replay error: ${rvMessage.textContent}`);
      return;
    }

    replayCodeInput.removeAttribute('aria-invalid');
    const isValid = Boolean(result.valid);
    const label = result.statusLabel || (isValid ? 'VALIDATED' : 'MISMATCH');
    rvStatusBadge.dataset.state = isValid ? 'verified' : 'mismatch';
    rvStatusBadge.textContent = label;
    rvElapsed.textContent =
      typeof result.verifyWallMs === 'number'
        ? `Simulated in ${result.verifyWallMs.toFixed(1)} ms`
        : typeof result.elapsedMs === 'number'
          ? `${(result.elapsedMs / 1000).toFixed(1)} s run`
          : '';
    if (!isValid) {
      rvMessage.textContent = result.expectedHash
        ? `Expected hash ${result.expectedHash}, but deterministic simulation produced ${result.finalHash}.`
        : 'Replay decoded, but deterministic simulation flagged an error or divergence.';
    } else if (result.expectedHash) {
      rvMessage.textContent = 'Deterministic headless simulation matched the original run state hash.';
    } else {
      rvMessage.textContent =
        'External AR1 checksum and deterministic headless simulation validated cleanly.';
    }

    rvMetrics.hidden = false;
    rvHash.textContent = String(result.finalHash || '00000000');
    rvScore.textContent = formatScore(result.score);
    rvWave.textContent = `Wave ${result.wave}`;
    rvTicks.textContent = String(result.ticks ?? 0);
    rvKills.textContent = formatScore(result.kills);

    announce(
      `Replay ${label.toLowerCase()}. Score ${formatScore(result.score)}, hash ${result.finalHash}.`
    );
  }

  // --- Leaderboard Rendering (DOM textContent only) ---
  function renderLeaderboard() {
    const runs = loadLeaderboard(storage);
    leaderboardTbody.replaceChildren();

    if (!runs || runs.length === 0) {
      leaderboardEmpty.hidden = false;
      leaderboardTableWrap.hidden = true;
      return;
    }

    leaderboardEmpty.hidden = true;
    leaderboardTableWrap.hidden = false;

    runs.forEach((run, index) => {
      const tr = document.createElement('tr');

      const tdRank = document.createElement('td');
      tdRank.textContent = `#${index + 1}`;

      const tdScore = document.createElement('td');
      tdScore.className = 'mono';
      tdScore.textContent = formatScore(run.score);

      const tdWave = document.createElement('td');
      tdWave.textContent = `W${run.wave ?? 1}`;

      const tdMode = document.createElement('td');
      tdMode.textContent = formatModeLabel(run.mode);

      const tdDiff = document.createElement('td');
      tdDiff.textContent = formatDifficultyLabel(run.difficulty);

      const tdHash = document.createElement('td');
      tdHash.className = 'mono';
      tdHash.textContent = String(run.stateHash || '—').slice(0, 8);

      const tdReplay = document.createElement('td');
      if (run.replayCode) {
        const watchBtn = document.createElement('button');
        watchBtn.type = 'button';
        watchBtn.className = 'btn btn-secondary btn-compact';
        watchBtn.textContent = 'Watch';
        watchBtn.setAttribute(
          'aria-label',
          `Watch replay for rank ${index + 1} score ${formatScore(run.score)}`
        );
        watchBtn.addEventListener('click', () => {
          loadReplayCode(run.replayCode, {
            autoPlay: true,
            expectedHash: run.stateHash || null,
          });
        });
        tdReplay.appendChild(watchBtn);
      } else {
        tdReplay.textContent = '—';
      }

      tr.append(tdRank, tdScore, tdWave, tdMode, tdDiff, tdHash, tdReplay);
      leaderboardTbody.appendChild(tr);
    });
  }

  // --- Info Dialog Helpers (Pause active run/replay cleanly while inspecting Help/Ranks/Replay) ---
  function openModalByName(nameOrId) {
    const normalized = String(nameOrId || '').replace(/^dialog-/, '');
    const map = {
      pause: dialogPause,
      upgrade: dialogUpgrade,
      gameover: dialogGameOver,
      replay: dialogReplay,
      leaderboard: dialogLeaderboard,
      help: dialogHelp,
    };
    const target = map[normalized];
    if (!target) return false;

    // Strict phase guards BEFORE mutating pause flags, input state, or open dialogs
    if (target === dialogGameOver) {
      if (appPhase !== 'game_over') return false;
      if (!dialogGameOver.open) {
        dialogGameOver.showModal();
      }
      return true;
    }

    if (target === dialogUpgrade) {
      if (appPhase !== 'upgrade_draft' || activeSim?.status !== 'upgrade_draft') {
        return false;
      }
      openUpgradeDraft();
      return true;
    }

    if (target === dialogPause) {
      if (appPhase === 'playing') {
        pauseGame();
        return true;
      }
      if (appPhase === 'replay') {
        pausedByInfoDialog = true;
        audio.suspend();
      }
      if (!dialogPause.open) {
        dialogPause.showModal();
      }
      return true;
    }

    if (appPhase === 'playing') {
      pausedByInfoDialog = true;
      inputController.setEnabled(false);
      audio.suspend();
    } else if (appPhase === 'replay') {
      pausedByInfoDialog = true;
      audio.suspend();
    }

    closeAllDialogs();

    if (target === dialogLeaderboard) {
      renderLeaderboard();
    } else if (target === dialogReplay) {
      btnLoadLastReplay.disabled = !lastReplayCode;
      replayVerifyResult.hidden = true;
      replayCodeInput.removeAttribute('aria-invalid');
    }

    if (!target.open) {
      target.showModal();
    }
    return true;
  }

  function resumeIfPausedByInfoDialog() {
    if (!pausedByInfoDialog) return;
    pausedByInfoDialog = false;

    if (appPhase === 'playing' && activeSim?.status === 'playing') {
      accumulator = 0;
      lastFrameTime = performance.now();
      inputController.setEnabled(true);
      if (!settings.muted) {
        audio.resume();
      }
    } else if (appPhase === 'replay') {
      accumulator = 0;
      lastFrameTime = performance.now();
      if (!replayPaused && !replayFinished && !settings.muted) {
        audio.resume();
      }
    }
  }

  // --- Form & Button Event Wiring ---
  function getSelectedMode() {
    const checked = launchForm.querySelector('input[name="run-mode"]:checked');
    return checked ? checked.value : 'arcade';
  }

  function getSelectedDifficulty() {
    const checked = launchForm.querySelector('input[name="run-difficulty"]:checked');
    return checked ? checked.value : 'standard';
  }

  launchForm.addEventListener('change', (e) => {
    if (e.target && e.target.name === 'run-mode') {
      const mode = getSelectedMode();
      customSeedRow.hidden = mode !== 'custom';
      if (mode === 'custom') {
        customSeedInput.focus();
      }
    }
  });

  launchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    startRun({
      mode: getSelectedMode(),
      difficulty: getSelectedDifficulty(),
    });
  });

  btnPause.addEventListener('click', () => {
    if (appPhase === 'playing') {
      pauseGame();
    } else if (appPhase === 'paused' && dialogPause.open) {
      dialogPause.close('resume');
    }
  });

  btnOpenReplay.addEventListener('click', () => openModalByName('replay'));
  btnOpenLeaderboard.addEventListener('click', () => openModalByName('leaderboard'));
  btnOpenHelp.addEventListener('click', () => openModalByName('help'));

  btnStartReplay.addEventListener('click', () => openModalByName('replay'));
  btnStartLeaderboard.addEventListener('click', () => openModalByName('leaderboard'));
  btnStartHelp.addEventListener('click', () => openModalByName('help'));

  btnToggleSound.addEventListener('click', () => {
    audio.unlock();
    const nextMuted = !settings.muted;
    updateSettings({ muted: nextMuted });
    if (nextMuted) {
      audio.suspend();
    } else if (appPhase === 'playing' || appPhase === 'replay') {
      audio.resume();
    }
    announce(nextMuted ? 'Audio muted.' : 'Audio unmuted.');
  });

  btnToggleTelemetry.addEventListener('click', () => {
    const next = !settings.showTelemetry;
    updateSettings({ showTelemetry: next });
    announce(next ? 'Telemetry overlay enabled.' : 'Telemetry overlay hidden.');
  });

  // Pause dialog settings controls
  settingVolume.addEventListener('input', () => {
    const vol = Math.max(0, Math.min(1, Number(settingVolume.value) / 100));
    updateSettings({ volume: vol });
  });

  settingMuted.addEventListener('change', () => {
    updateSettings({ muted: settingMuted.checked });
  });

  settingAutoFire.addEventListener('change', () => {
    inputController.setAutoFire(settingAutoFire.checked);
  });

  settingReducedMotion.addEventListener('change', () => {
    updateSettings({ reducedMotion: settingReducedMotion.checked });
  });

  settingTelemetry.addEventListener('change', () => {
    updateSettings({ showTelemetry: settingTelemetry.checked });
  });

  // Dialog close handlers (ALWAYS reset dialog.returnValue = '' per Modern Web Guidance!)
  dialogPause.addEventListener('close', () => {
    const action = dialogPause.returnValue;
    dialogPause.returnValue = '';

    if (action === 'restart') {
      startRun({
        mode: currentRunConfig.mode,
        difficulty: currentRunConfig.difficulty,
        seed: currentRunConfig.mode === 'arcade' ? undefined : currentRunConfig.seed,
      });
    } else if (action === 'menu') {
      showTitleScreen();
    } else if (appPhase === 'paused') {
      resumeGame();
    } else {
      resumeIfPausedByInfoDialog();
    }
  });

  // Prevent dismissing upgrade draft without choosing a module
  dialogUpgrade.addEventListener('cancel', (e) => {
    if (activeSim?.status === 'upgrade_draft') {
      e.preventDefault();
    }
  });

  dialogUpgrade.addEventListener('close', () => {
    dialogUpgrade.returnValue = '';
  });

  // Keyboard 1 / 2 / 3 instant upgrade selection while upgrade modal is open
  window.addEventListener('keydown', (e) => {
    if (!dialogUpgrade.open || activeSim?.status !== 'upgrade_draft') return;
    if (e.key === '1' || e.key === '2' || e.key === '3') {
      e.preventDefault();
      triggerUpgradeChoice(Number(e.key) - 1);
    }
  });

  dialogGameOver.addEventListener('close', () => {
    const action = dialogGameOver.returnValue;
    dialogGameOver.returnValue = '';

    if (action === 'play-again') {
      startRun({
        mode: currentRunConfig.mode,
        difficulty: currentRunConfig.difficulty,
        seed: currentRunConfig.mode === 'arcade' ? undefined : currentRunConfig.seed,
      });
    } else if (action === 'watch-replay' && lastReplayCode) {
      loadReplayCode(lastReplayCode, {
        autoPlay: true,
        expectedHash: lastRunStateHash,
      });
    } else if (appPhase === 'game_over') {
      showTitleScreen();
    }
  });

  dialogReplay.addEventListener('close', () => {
    dialogReplay.returnValue = '';
    resumeIfPausedByInfoDialog();
  });

  dialogLeaderboard.addEventListener('close', () => {
    dialogLeaderboard.returnValue = '';
    resumeIfPausedByInfoDialog();
  });

  dialogHelp.addEventListener('close', () => {
    dialogHelp.returnValue = '';
    resumeIfPausedByInfoDialog();
  });

  // Copy Replay Code button
  btnCopyReplay.addEventListener('click', async () => {
    if (!lastReplayCode || btnCopyReplay.disabled) return;
    const code = goReplayCode.value;
    if (!code) return;
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(code);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      try {
        goReplayCode.focus();
        goReplayCode.select();
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
    }
    goCopyStatus.textContent = copied
      ? 'Replay code copied to clipboard.'
      : 'Select the code above and press Ctrl+C / Cmd+C to copy.';
    announce(goCopyStatus.textContent);
  });

  // Replay Verifier modal controls
  btnLoadLastReplay.addEventListener('click', () => {
    if (!lastReplayCode) return;
    replayCodeInput.value = lastReplayCode;
    replayCodeInput.removeAttribute('aria-invalid');
    const result = loadReplayCode(lastReplayCode, {
      autoPlay: false,
      expectedHash: lastRunStateHash,
    });
    renderReplayVerificationPanel(result);
  });

  btnVerifyReplay.addEventListener('click', () => {
    const pasted = replayCodeInput.value.trim();
    const knownHash = pasted && pasted === lastReplayCode ? lastRunStateHash : null;
    const result = loadReplayCode(pasted, { autoPlay: false, expectedHash: knownHash });
    renderReplayVerificationPanel(result);
  });

  btnWatchReplay.addEventListener('click', () => {
    const pasted = replayCodeInput.value.trim();
    const knownHash = pasted && pasted === lastReplayCode ? lastRunStateHash : null;
    const result = loadReplayCode(pasted, { autoPlay: true, expectedHash: knownHash });
    if (!result.ok) {
      renderReplayVerificationPanel(result);
    }
  });

  // Replay floating playback bar controls
  for (const btn of replaySpeedBtns) {
    btn.addEventListener('click', () => {
      setReplaySpeed(Number(btn.dataset.replaySpeed));
    });
  }

  btnReplayPause.addEventListener('click', () => {
    if (appPhase !== 'replay') return;
    if (replayFinished && replayExpectedVerify && replayPlayer) {
      // Restart playback from tick 0 preserving expected hash context
      const code = activeReplayCode || replayCodeInput.value.trim() || lastReplayCode;
      if (code) {
        loadReplayCode(code, {
          autoPlay: true,
          expectedHash: replayExpectedHash,
        });
      }
      return;
    }
    replayPaused = !replayPaused;
    btnReplayPause.textContent = replayPaused ? 'Resume' : 'Pause';
    if (replayPaused) {
      audio.suspend();
    } else if (!settings.muted) {
      audio.resume();
    }
    lastFrameTime = performance.now();
  });

  btnReplayExit.addEventListener('click', () => {
    showTitleScreen();
    announce('Exited replay playback.');
  });

  // --- Visibility Auto-Pause ---
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      audio.suspend();
      if (appPhase === 'playing' && activeSim?.status === 'playing' && !getOpenDialog()) {
        pauseGame();
      } else if (appPhase === 'replay' && !replayPaused && !replayFinished) {
        replayPaused = true;
        btnReplayPause.textContent = 'Resume';
      }
    } else {
      lastFrameTime = performance.now();
    }
  });

  if (systemReducedMotionQuery && typeof systemReducedMotionQuery.addEventListener === 'function') {
    systemReducedMotionQuery.addEventListener('change', () => {
      document.documentElement.dataset.reducedMotion = effectiveReducedMotion() ? 'true' : 'false';
    });
  }

  // --- Event Announcements during Live Play ---
  function announceNotableEvents(events, sim) {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'boss_spawn') {
        announce(`Warning: ${sim.boss?.name || 'The Singularity Architect'} has entered the arena.`);
      } else if (ev.type === 'boss_phase') {
        announce(`Boss entered Phase ${ev.value || sim.boss?.phase || 2}.`);
      } else if (ev.type === 'boss_kill') {
        announce('Singularity Architect destroyed.');
      } else if (ev.type === 'wave_start' && sim.wave > 1) {
        document.title = `Wave ${sim.wave} | AETHER RIFT`;
      }
    }
  }

  // --- Main Fixed-Timestep Simulation & Render Loop ---
  const frameEvents = [];
  const tickEvents = [];

  function frameLoop(now) {
    const rawDt = Math.max(0, (now - lastFrameTime) / 1000);
    lastFrameTime = now;
    const dt = Math.min(rawDt, MAX_FRAME_DT);

    if (rawDt > 0.0001) {
      const instFps = Math.min(240, 1 / rawDt);
      fpsEma = fpsEma * 0.9 + instFps * 0.1;
    }

    frameEvents.length = 0;
    if (pendingEvents.length > 0) {
      frameEvents.push(...pendingEvents);
      pendingEvents.length = 0;
    }

    let simStepMs = 0;
    let ticksRan = 0;

    if (appPhase === 'playing' && !pausedByInfoDialog && activeSim && activeSim.status === 'playing') {
      accumulator += dt;
      const tSimStart = performance.now();

      while (
        accumulator >= FIXED_DT &&
        ticksRan < MAX_STEPS_PER_FRAME &&
        activeSim.status === 'playing'
      ) {
        const input = inputController.sampleInput(activeSim.player.x, activeSim.player.y);
        if (recorder) {
          recorder.recordTick(input);
        }

        tickEvents.length = 0;
        stepSimulation(activeSim, input, tickEvents);
        for (let i = 0; i < tickEvents.length; i++) {
          frameEvents.push(tickEvents[i]);
        }

        accumulator -= FIXED_DT;
        ticksRan++;
      }

      if (ticksRan >= MAX_STEPS_PER_FRAME && accumulator > FIXED_DT) {
        accumulator = FIXED_DT;
      }

      simStepMs = performance.now() - tSimStart;

      if (frameEvents.length > 0) {
        audio.processEvents(frameEvents, activeSim);
        announceNotableEvents(frameEvents, activeSim);
      }
      audio.updateAmbience(activeSim);

      if (activeSim.status === 'upgrade_draft') {
        openUpgradeDraft();
      } else if (activeSim.status === 'game_over') {
        handleGameOver();
      }
    } else if (
      appPhase === 'replay' &&
      !pausedByInfoDialog &&
      !replayPaused &&
      !replayFinished &&
      activeSim &&
      replayPlayer
    ) {
      accumulator += dt * replaySpeed;
      const maxReplaySteps = MAX_STEPS_PER_FRAME * replaySpeed;
      const tSimStart = performance.now();

      while (accumulator >= FIXED_DT && ticksRan < maxReplaySteps && !replayFinished) {
        if (activeSim.status === 'game_over') {
          finishReplayPlayback();
          break;
        }

        if (activeSim.status === 'upgrade_draft') {
          const pre = applyReplayUpgradeAtExactTick();
          if (!pre.ok) {
            finishReplayPlayback();
            break;
          }
          if (!pre.applied) {
            finishReplayPlayback();
            break;
          }
        }

        if (activeSim.status === 'game_over' || replayPlayer.isFinished(replayFrameIndex)) {
          finishReplayPlayback();
          break;
        }

        const input = replayPlayer.getInputForTick(replayFrameIndex);
        if (!input) {
          finishReplayPlayback();
          break;
        }

        tickEvents.length = 0;
        stepSimulation(activeSim, input, tickEvents);
        replayFrameIndex += 1;
        for (let i = 0; i < tickEvents.length; i++) {
          frameEvents.push(tickEvents[i]);
        }

        if (activeSim.status === 'upgrade_draft') {
          const post = applyReplayUpgradeAtExactTick();
          if (!post.ok) {
            finishReplayPlayback();
            break;
          }
        }

        accumulator -= FIXED_DT;
        ticksRan++;

        if (activeSim.status === 'game_over' || replayPlayer.isFinished(replayFrameIndex)) {
          finishReplayPlayback();
          break;
        }
      }

      if (ticksRan >= maxReplaySteps && accumulator > FIXED_DT) {
        accumulator = FIXED_DT;
      }

      simStepMs = performance.now() - tSimStart;

      if (frameEvents.length > 0) {
        audio.processEvents(frameEvents, activeSim);
      }
      audio.updateAmbience(activeSim);

      const progStr = `${replayFrameIndex} / ${replayPlayer.totalTicks()}`;
      if (progStr !== hudCache.replayProgress) {
        replayProgressText.textContent = progStr;
        hudCache.replayProgress = progStr;
      }
    }

    const renderSim = activeSim || previewSim;
    const gridStats =
      renderSim && renderSim.grid && typeof renderSim.grid.stats === 'function'
        ? renderSim.grid.stats()
        : null;

    const enemyCount = renderSim?.enemies?.length || 0;
    const bulletCount = renderSim?.bullets?.length || 0;
    const wellCount = renderSim?.wells?.length || 0;
    const shardCount = renderSim?.shards?.length || 0;

    perfStats.fps = Math.round(fpsEma);
    perfStats.frameMs = Number((rawDt * 1000).toFixed(2));
    perfStats.frameTimeMs = perfStats.frameMs;
    perfStats.simMs = Number(simStepMs.toFixed(2));
    perfStats.simStepMs = perfStats.simMs;
    perfStats.tickMs = ticksRan > 0 ? Number((simStepMs / ticksRan).toFixed(2)) : 0;
    perfStats.ticksThisFrame = ticksRan;
    perfStats.enemies = enemyCount;
    perfStats.bullets = bulletCount;
    perfStats.wells = wellCount;
    perfStats.shards = shardCount;
    perfStats.entities = enemyCount + bulletCount + wellCount + shardCount + (renderSim?.boss ? 1 : 0);
    perfStats.gridCells = gridStats?.activeCells ?? 0;
    perfStats.spatialCells = perfStats.gridCells;

    const tRenderStart = performance.now();
    renderFrame(renderer, renderSim, frameEvents, perfStats, {
      reducedMotion: effectiveReducedMotion(),
      showTelemetry: Boolean(settings.showTelemetry),
      isReplay: appPhase === 'replay',
      replaySpeed,
    });
    perfStats.renderMs = Number((performance.now() - tRenderStart).toFixed(2));

    syncHud(renderSim);

    requestAnimationFrame(frameLoop);
  }

  // --- E2E & Inspection Public API ---
  function getStateSummary() {
    const simSummary = activeSim ? getSimulationSummary(activeSim) : null;
    const openDialog = getOpenDialog();
    return {
      ...(simSummary || {
        tick: 0,
        score: 0,
        wave: 0,
        kills: 0,
        maxCombo: 1,
        grazeCount: 0,
        hp: 0,
        maxHp: 0,
        status: 'idle',
        seed: currentRunConfig.seed,
        difficulty: currentRunConfig.difficulty,
        mode: currentRunConfig.mode,
        stateHash: '00000000',
      }),
      appPhase,
      isReplay: appPhase === 'replay',
      replaySpeed,
      replayVerified: replayLiveVerified ?? replayExpectedMatched ?? null,
      activeDialog: openDialog ? openDialog.id : null,
      autoFire: inputController.isAutoFire(),
      reducedMotion: effectiveReducedMotion(),
      showTelemetry: Boolean(settings.showTelemetry),
    };
  }

  function getPerfStats() {
    return { ...perfStats };
  }

  function exportLastReplay() {
    if (recorder && recorder.getFrameCount() > 0 && appPhase !== 'game_over') {
      return encodeCurrentRecorder();
    }
    return lastReplayCode;
  }

  window.__AETHER_RIFT__ = {
    getStateSummary,
    getPerfStats,
    exportLastReplay,
    loadReplayCode,
    startRun,
    triggerUpgradeChoice,
    openDialog: openModalByName,
  };

  // --- PWA Service Worker Registration ---
  if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
    footerPwaState.textContent = 'Caching Offline…';
    const registerSw = () => {
      navigator.serviceWorker
        .register('./sw.js', { updateViaCache: 'none' })
        .then(() => navigator.serviceWorker.ready)
        .then((registration) => {
          footerPwaState.textContent =
            registration && registration.active ? 'Offline Cached' : 'Online Mode';
        })
        .catch(() => {
          footerPwaState.textContent = 'Online Mode';
        });
    };
    if (document.readyState === 'complete') {
      registerSw();
    } else {
      window.addEventListener('load', registerSw, { once: true });
    }
  } else {
    footerPwaState.textContent = 'Local Mode';
  }

  // --- Bootstrap Initial State ---
  applySettingsToRuntime();
  syncAutoFireIndicators(false);
  showTitleScreen();
  requestAnimationFrame(frameLoop);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp, { once: true });
} else {
  initApp();
}
