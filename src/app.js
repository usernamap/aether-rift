/**
 * AETHER RIFT v2.0 — Application Orchestrator & Broadcast Studio Runtime
 * Fixed-timestep 60 Hz simulation loop, accessible native <dialog> UI,
 * Dual-Brain AI Pilot, 3-Tier Draft (Reroll/Banish), Sector Anomalies, Rift Lore Codex,
 * AR2./AR1. deterministic replay verification/playback, Web Audio, Broadcast Studio (?broadcast=1),
 * Local WebSocket Bridge (?bridge=ws://...), and Headless 60 FPS Video+Audio Capture (?capture=1).
 */

import {
  ARENA_W,
  ARENA_H,
  FIXED_DT,
  TICK_RATE,
  CHRONO_MAX,
  DIFFICULTIES,
  AI_POSTURES,
  DRAFT_ACTION_KINDS,
} from './engine/constants.js';
import {
  createSimulation,
  stepSimulation,
  chooseUpgrade,
  rerollUpgradeDraft,
  banishUpgradeChoice,
  chooseAnomaly,
  getSimulationSummary,
} from './engine/simulation.js';
import {
  getUpgradeById,
  getTotalAscensionLevel,
} from './engine/upgrades.js';
import {
  LORE_CODEX,
  getLoreById,
} from './engine/narrative.js';
import {
  createAIPilot,
  computeAIInput,
  decideAIDraftAction,
  setAIPosture as setPilotPosture,
  generateLiveCommentary,
} from './engine/aiPilot.js';
import {
  ReplayRecorder,
  ReplayPlayer,
  encodeReplay,
  decodeReplay,
  verifyReplay,
  stepReplayTick,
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
  loadLoreCodex,
  saveLoreCodex,
} from './engine/storage.js';
import { createRenderer, resizeRenderer, renderFrame } from './render/renderer.js';
import { createAudioEngine } from './audio/synth.js';
import { createInputController } from './input/controller.js';

const MAX_FRAME_DT = 0.1;
const MAX_STEPS_PER_FRAME = 6;
const VALID_MODES = new Set(['arcade', 'daily', 'custom']);
const VALID_DIFFICULTIES = new Set(Object.keys(DIFFICULTIES));
const POSTURE_ORDER = Object.freeze([
  AI_POSTURES.AGGRESSIVE,
  AI_POSTURES.GRAZE_FARM,
  AI_POSTURES.SURVIVE,
  AI_POSTURES.BOSS_BURST,
]);
const POSTURE_SHORT = Object.freeze({
  AGGRESSIVE: 'AGGRO',
  GRAZE_FARM: 'GRAZE',
  SURVIVE: 'SURV',
  BOSS_BURST: 'BOSS',
});
const ROMAN_LOOPS = Object.freeze(['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X']);

const AI_DRAFT_PREVIEW_MS = 650;
const AI_DRAFT_COMMIT_MS = 1800;
const AI_BROADCAST_DRAFT_WAIT_MS = 6500;
const BROADCAST_RESTART_SECONDS = 6;
const MAX_FEED_ITEMS = 6;
const MAX_CHAT_ITEMS = 5;
const MAX_BROADCAST_REPLAY_TICKS = 36000; // 10 min cap in 24/7 broadcast to avoid unbounded heap/WS 1009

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

function formatScore(value) {
  return Math.max(0, Math.floor(Number(value) || 0)).toLocaleString('en-US');
}

function formatCombo(value) {
  const count = Math.max(0, Math.floor(Number(value) || 0));
  const mult = 1 + Math.min(4.0, count * 0.1);
  if (count >= 10) {
    return `×${mult.toFixed(1)} (${count})`;
  }
  return `×${mult.toFixed(1)}`;
}

function formatModeLabel(mode) {
  if (mode === 'daily') return 'Daily';
  if (mode === 'custom') return 'Custom';
  return 'Arcade';
}

function formatDifficultyLabel(diff) {
  return DIFFICULTIES[diff]?.label || 'Standard';
}

function formatLoopRoman(loopCount) {
  const n = Math.max(1, Math.floor(Number(loopCount) || 1));
  return ROMAN_LOOPS[n - 1] || String(n);
}

function normalizeBridgeWsUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
    return trimmed;
  }
  if (trimmed.startsWith('http://')) {
    return `ws://${trimmed.slice('http://'.length)}`;
  }
  if (trimmed.startsWith('https://')) {
    return `wss://${trimmed.slice('https://'.length)}`;
  }
  return `ws://${trimmed}`;
}

function deriveMediaWsUrl(baseUrl) {
  const normalized = normalizeBridgeWsUrl(baseUrl);
  if (!normalized) return '';
  try {
    const parsed = new URL(normalized);
    parsed.pathname = '/media';
    parsed.search = '';
    return parsed.toString();
  } catch {
    return normalized.replace(/\/(?:control|ws)\/?$/, '/media');
  }
}

function parseResolutionParam(raw) {
  if (typeof raw !== 'string') return { w: 1280, h: 720 };
  const clean = raw.trim().toLowerCase();
  if (clean === '4k' || clean === 'uhd' || clean === '2160p') return { w: 3840, h: 2160 };
  if (clean === '1440p' || clean === '2k' || clean === 'qhd') return { w: 2560, h: 1440 };
  if (clean === '1080p' || clean === 'fhd') return { w: 1920, h: 1080 };
  if (clean === '720p' || clean === 'hd') return { w: 1280, h: 720 };
  const m = /^(\d{3,4})x(\d{3,4})$/i.exec(clean);
  if (!m) return { w: 1280, h: 720 };
  const w = Math.max(640, Math.min(3840, Number(m[1]) || 1280));
  const h = Math.max(360, Math.min(2160, Number(m[2]) || 720));
  return { w, h };
}

function formatUpgradeRarityLabel(upg) {
  const tier = Number(upg?.tier) || 1;
  if (tier === 2 || upg?.rarity === 'SYNERGY') return 'OVERCLOCK SYNERGY';
  if (tier === 3 || upg?.rarity === 'ASCENSION') {
    const nextStack = Number(upg?.nextStacks) || (Number(upg?.currentStacks) || 0) + 1;
    return `ASCENSION +${nextStack}`;
  }
  if (tier === 4 || upg?.rarity === 'PACT') return 'VOID PACT';
  return String(upg?.rarity || 'COMMON').toUpperCase();
}

function formatUpgradeStackLabel(upg, playerUpgrades) {
  const tier = Number(upg?.tier) || 1;
  if (tier === 2) return 'SYNERGY';
  if (tier === 3) {
    const nextStack = Number(upg?.nextStacks) || (Number(upg?.currentStacks) || 0) + 1;
    return `ASC +${nextStack}`;
  }
  if (tier === 4) return 'PACT';
  const current =
    typeof upg?.currentStacks === 'number'
      ? upg.currentStacks
      : Number(playerUpgrades?.[upg?.id]) || 0;
  const maxStacks = Number.isFinite(upg?.maxStacks) ? upg.maxStacks : 3;
  const next = Math.min(maxStacks, current + 1);
  return `${next}/${maxStacks}`;
}

function getUpgradeHintText(upg) {
  if (!upg) return null;
  if (upg.tier === 4 && upg.riskSummary) {
    return { text: `RISK: ${upg.riskSummary}`, isRisk: true };
  }
  if (upg.tier === 2 && Array.isArray(upg.requires) && upg.requires.length > 0) {
    const reqNames = upg.requires.map((id) => getUpgradeById(id)?.name || id);
    return { text: `FUSED FROM: ${reqNames.join(' + ')}`, isRisk: false };
  }
  if (upg.synergyHint) {
    return { text: String(upg.synergyHint), isRisk: false };
  }
  return null;
}

function parseExternalDecisionAction(dec, sim) {
  if (!dec || typeof dec !== 'object') return null;

  let rawKind = null;
  let rawIdx = 0;

  if (dec.action && typeof dec.action === 'object') {
    rawKind = dec.action.kind ?? dec.action.type ?? dec.action.action;
    rawIdx = dec.action.index ?? dec.action.choiceIndex ?? 0;
  } else if (typeof dec.action === 'string') {
    const act = dec.action.trim().toLowerCase();
    if (act === '1' || act === '2' || act === '3') {
      rawKind = sim?.status === 'anomaly_event' ? 'anomaly' : 'pick';
      rawIdx = Number(act) - 1;
    } else if (act.startsWith('banish')) {
      rawKind = 'banish';
      const parts = act.split(/\s+/);
      rawIdx = parts.length > 1 ? Math.max(0, Number(parts[1]) - 1) : (Number(dec.index) || 0);
    } else if (act === 'reroll') {
      rawKind = 'reroll';
      rawIdx = 0;
    } else if (act === 'pick' || act === 'anomaly') {
      rawKind = act;
      rawIdx = Number(dec.index ?? dec.choiceIndex ?? 0);
    }
  } else if (typeof dec.kind === 'string') {
    rawKind = dec.kind;
    rawIdx = Number(dec.index ?? dec.choiceIndex ?? 0);
  }

  if (!rawKind) return null;
  const k = String(rawKind).trim().toLowerCase();
  if (!['pick', 'reroll', 'banish', 'anomaly'].includes(k)) return null;
  const idx = Number.isInteger(rawIdx) ? rawIdx : Math.max(0, Math.floor(Number(rawIdx) || 0));
  return {
    kind: k,
    index: idx,
    reason: String(dec.commentary || dec.reason || 'External tactical override committed.'),
  };
}

function initApp() {
  const storage = createSafeStorage();
  const urlParams = new URLSearchParams(window.location.search);

  const isBroadcastMode =
    urlParams.get('broadcast') === '1' || urlParams.get('broadcast') === 'true';
  const urlAgentMode =
    isBroadcastMode || urlParams.get('agent') === '1' || urlParams.get('agent') === 'true';
  const isCaptureMode =
    urlParams.get('capture') === '1' || urlParams.get('capture') === 'true';
  const isLocalAudioMuted =
    isCaptureMode ||
    urlParams.get('local_mute') === '1' ||
    urlParams.get('local_mute') === 'true';
  const bridgeUrlParam = normalizeBridgeWsUrl(urlParams.get('bridge') || '');
  const mediaUrlParam = normalizeBridgeWsUrl(urlParams.get('media') || '');
  const captureFps = Math.max(15, Math.min(60, Number(urlParams.get('fps')) || 60));
  const captureResolution = parseResolutionParam(urlParams.get('resolution') || '');
  const captureVideoBpsParam = Number(urlParams.get('vbps')) || 0;
  const draftWaitMsParam = Number(urlParams.get('draftWaitMs')) || 0;
  const urlPostureParam = (urlParams.get('posture') || '').trim().toUpperCase();
  const urlModeParam = (urlParams.get('mode') || '').trim().toLowerCase();
  const urlDiffParam = (urlParams.get('difficulty') || '').trim().toLowerCase();
  const urlSeedParam = urlParams.get('seed') || '';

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
  const hudAegisPips = document.getElementById('hud-aegis-pips');
  const hudHpText = document.getElementById('hud-hp-text');
  const hudChronoBar = document.getElementById('hud-chrono-bar');
  const hudChronoVal = document.getElementById('hud-chrono-val');
  const hudCombo = document.getElementById('hud-combo');

  const btnToggleAi = document.getElementById('btn-toggle-ai');
  const btnAiLabel = document.getElementById('btn-ai-label');
  const btnOpenCodex = document.getElementById('btn-open-codex');
  const btnPause = document.getElementById('btn-pause');
  const btnOpenReplay = document.getElementById('btn-open-replay');
  const btnOpenLeaderboard = document.getElementById('btn-open-leaderboard');
  const btnOpenHelp = document.getElementById('btn-open-help');
  const btnToggleSound = document.getElementById('btn-toggle-sound');
  const btnToggleTelemetry = document.getElementById('btn-toggle-telemetry');

  const btnStartCodex = document.getElementById('btn-start-codex');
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

  // Broadcast Studio DOM references
  const broadcastSidebar = document.getElementById('broadcast-sidebar');
  const bcPilotBadge = document.getElementById('bc-pilot-badge');
  const bcBridgeStatus = document.getElementById('bc-bridge-status');
  const bcPosturePill = document.getElementById('bc-posture-pill');
  const bcDangerVal = document.getElementById('bc-danger-val');
  const bcDangerBar = document.getElementById('bc-danger-bar');
  const bcSectorName = document.getElementById('bc-sector-name');
  const bcLoopBadge = document.getElementById('bc-loop-badge');
  const bcMutatorName = document.getElementById('bc-mutator-name');
  const bcMutatorDesc = document.getElementById('bc-mutator-desc');
  const bcSynergiesList = document.getElementById('bc-synergies-list');
  const bcPactsList = document.getElementById('bc-pacts-list');
  const bcAscensionsList = document.getElementById('bc-ascensions-list');
  const bcModulesList = document.getElementById('bc-modules-list');
  const bcFeedList = document.getElementById('bc-feed-list');
  const bcVoteStatus = document.getElementById('bc-vote-status');
  const bcVoteBars = document.getElementById('bc-vote-bars');
  const bcChatList = document.getElementById('bc-chat-list');
  const bcMarathonRun = document.getElementById('bc-marathon-run');
  const bcMarathonBestWave = document.getElementById('bc-marathon-best-wave');
  const bcMarathonBestScore = document.getElementById('bc-marathon-best-score');
  const bcMarathonHash = document.getElementById('bc-marathon-hash');

  const broadcastGameOverBanner = document.getElementById('broadcast-gameover-banner');
  const bcGoRun = document.getElementById('bc-go-run');
  const bcGoScore = document.getElementById('bc-go-score');
  const bcGoWave = document.getElementById('bc-go-wave');
  const bcGoKills = document.getElementById('bc-go-kills');
  const bcGoHash = document.getElementById('bc-go-hash');
  const bcGoCountdown = document.getElementById('bc-go-countdown');

  // Native <dialog> Modals
  const dialogPause = document.getElementById('dialog-pause');
  const dialogUpgrade = document.getElementById('dialog-upgrade');
  const dialogAnomaly = document.getElementById('dialog-anomaly');
  const dialogCodex = document.getElementById('dialog-codex');
  const dialogGameOver = document.getElementById('dialog-gameover');
  const dialogReplay = document.getElementById('dialog-replay');
  const dialogLeaderboard = document.getElementById('dialog-leaderboard');
  const dialogHelp = document.getElementById('dialog-help');

  const allDialogs = [
    dialogPause,
    dialogUpgrade,
    dialogAnomaly,
    dialogCodex,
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
  const settingAgentMode = document.getElementById('setting-agent-mode');
  const settingAiOverlay = document.getElementById('setting-ai-overlay');
  const settingAiPosture = document.getElementById('setting-ai-posture');
  const settingReducedMotion = document.getElementById('setting-reduced-motion');
  const settingTelemetry = document.getElementById('setting-telemetry');

  // Upgrade dialog controls
  const upgradeWaveBadge = document.getElementById('upgrade-wave-badge');
  const upgradeAiBanner = document.getElementById('upgrade-ai-banner');
  const btnDraftReroll = document.getElementById('btn-draft-reroll');
  const draftRerollCount = document.getElementById('draft-reroll-count');
  const draftBanishStatus = document.getElementById('draft-banish-status');
  const upgradeCardsContainer = document.getElementById('upgrade-cards');

  // Anomaly dialog controls
  const anomalyTitle = document.getElementById('anomaly-title');
  const anomalyWaveBadge = document.getElementById('anomaly-wave-badge');
  const anomalySpeaker = document.getElementById('anomaly-speaker');
  const anomalyText = document.getElementById('anomaly-text');
  const anomalyAiBanner = document.getElementById('anomaly-ai-banner');
  const anomalyChoicesContainer = document.getElementById('anomaly-choices');

  // Codex dialog controls
  const codexProgressBadge = document.getElementById('codex-progress-badge');
  const codexFilterBtns = Array.from(document.querySelectorAll('[data-codex-filter]'));
  const codexList = document.getElementById('codex-list');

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
  const renderer = createRenderer(canvas, { desynchronized: !isCaptureMode });
  const audio = createAudioEngine({ muteLocalMonitor: isLocalAudioMuted });
  let settings = loadSettings(storage);
  let unlockedLoreSet = new Set(loadLoreCodex(storage));
  let codexCategoryFilter = 'ALL';

  const systemReducedMotionQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  function effectiveReducedMotion() {
    return Boolean(settings.reducedMotion || systemReducedMotionQuery?.matches);
  }

  // --- Dual-Brain AI Pilot State ---
  let aiEnabled = Boolean(urlAgentMode || settings.agentMode);
  const initialPosture = POSTURE_ORDER.includes(urlPostureParam)
    ? urlPostureParam
    : AI_POSTURES.AGGRESSIVE;
  const aiPilot = createAIPilot({ posture: initialPosture, personality: 'TRYHARD' });
  let lastAITelemetry = null;
  let externalPostureLockUntil = 0;
  let lastAutoPostureTick = 0;

  let aiDraftPreviewTimer = null;
  let aiDraftCommitTimer = null;
  let aiDraftCommitDeadlineMs = 0;
  let aiPendingExternalDecision = null;
  let aiPlannedDraftDecision = null;

  // --- Broadcast Studio State ---
  const marathonStats = {
    runNumber: 0,
    bestWave: 1,
    bestScore: 0,
    lastHash: '00000000',
  };
  let broadcastRestartInterval = null;
  let broadcastRestartRemaining = 0;
  const tacticalFeed = [];
  const liveChatItems = [];
  let activeVoteState = {
    votes: null,
    secondsLeft: 0,
    updatedAt: 0,
  };

  // Bridge WebSocket State
  let bridgeWs = null;
  let bridgeConnected = false;
  let bridgeReconnectTimer = null;
  let bridgeReconnectDelayMs = 2000;
  let lastBridgeSnapshotMs = 0;

  // Zero-Driver Headless Video+Audio Capture State
  let captureCanvas = null;
  let captureCtx = null;
  let captureVideoTrack = null;
  let captureMediaRecorder = null;
  let captureMediaWs = null;
  let captureCombinedStream = null;
  let captureReconnectTimer = null;
  let captureWantActive = false;
  let captureActive = false;
  let captureMimeType = '';
  let captureTargetUrl = '';
  let captureDroppedBackpressure = 0;

  // --- Application State ---
  /** @type {'title'|'playing'|'paused'|'upgrade_draft'|'anomaly_event'|'game_over'|'replay'} */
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
    mode: VALID_MODES.has(urlModeParam) ? urlModeParam : 'arcade',
    difficulty: VALID_DIFFICULTIES.has(urlDiffParam)
      ? urlDiffParam
      : (VALID_DIFFICULTIES.has(settings.difficulty) ? settings.difficulty : 'standard'),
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
  let replayExpectedMatched = null;
  let replayLiveVerified = null;
  let replayFrameIndex = 0;
  let replayHadError = false;

  const replayEngineApi = {
    createSimulation,
    stepSimulation,
    chooseUpgrade,
    rerollUpgradeDraft,
    banishUpgradeChoice,
    chooseAnomaly,
  };

  // Timing & Perf Telemetry
  let accumulator = 0;
  let lastFrameTime = performance.now();
  let lastTickLoopWallMs = performance.now();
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

  // Dirty-checked HUD & Broadcast Sidebar caches
  const hudCache = {
    score: '',
    wave: '',
    hp: -1,
    maxHp: -1,
    aegis: -1,
    chronoPct: -1,
    chronoActive: null,
    combo: '',
    comboHot: null,
    replayProgress: '',
  };

  const bcCache = {
    posture: '',
    dangerPct: -1,
    sectorKey: '',
    mutatorKey: '',
    buildSig: '',
    marathonSig: '',
    bridgeState: '',
  };

  const pendingEvents = [];
  let focusedDraftIndex = 0;

  // --- Screen Reader Announcer ---
  let lastAnnouncement = '';
  function announce(message) {
    if (!srAnnouncer || !message) return;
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

  function isAIOverlayActive() {
    return Boolean(aiEnabled && (isBroadcastMode || settings.aiOverlay !== false));
  }

  // --- Broadcast Feed & Chat Helpers ---
  function pushTacticalFeed(text, kind = 'info') {
    if (!text) return;
    const clean = String(text).trim().slice(0, 140);
    if (!clean) return;
    if (tacticalFeed.length > 0 && tacticalFeed[0].text === clean) return;
    tacticalFeed.unshift({ text: clean, kind, ts: Date.now() });
    if (tacticalFeed.length > MAX_FEED_ITEMS) {
      tacticalFeed.length = MAX_FEED_ITEMS;
    }
    renderBroadcastFeed();
  }

  function renderBroadcastFeed() {
    if (!bcFeedList) return;
    bcFeedList.replaceChildren();
    if (tacticalFeed.length === 0) {
      const li = document.createElement('li');
      li.className = 'bc-feed-item';
      li.textContent = 'Dual-Brain AI initialized. Scanning sector vectors…';
      bcFeedList.appendChild(li);
      return;
    }
    for (let i = 0; i < tacticalFeed.length; i += 1) {
      const item = tacticalFeed[i];
      const li = document.createElement('li');
      li.className = 'bc-feed-item';
      li.dataset.kind = item.kind;
      li.textContent = item.text;
      bcFeedList.appendChild(li);
    }
  }

  function renderVoteBars() {
    if (!bcVoteBars || !bcVoteStatus) return;
    const votes = activeVoteState.votes;
    if (!votes || typeof votes !== 'object' || Object.keys(votes).length === 0) {
      bcVoteBars.hidden = true;
      bcVoteBars.replaceChildren();
      bcVoteStatus.textContent = 'LIVE COMMANDS';
      return;
    }

    const entries = Object.entries(votes)
      .map(([k, v]) => [String(k).slice(0, 12), Math.max(0, Number(v) || 0)])
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);

    if (entries.length === 0) {
      bcVoteBars.hidden = true;
      bcVoteBars.replaceChildren();
      bcVoteStatus.textContent = 'LIVE COMMANDS';
      return;
    }

    const total = entries.reduce((acc, [, v]) => acc + v, 0) || 1;
    bcVoteBars.hidden = false;
    bcVoteBars.replaceChildren();

    if (activeVoteState.secondsLeft > 0) {
      bcVoteStatus.textContent = `VOTE · ${activeVoteState.secondsLeft.toFixed(1)}s`;
    } else {
      bcVoteStatus.textContent = `VOTES (${total})`;
    }

    for (let i = 0; i < entries.length; i += 1) {
      const [label, count] = entries[i];
      const pct = Math.round((count / total) * 100);
      const row = document.createElement('div');
      row.className = 'bc-vote-row';

      const lbl = document.createElement('span');
      lbl.textContent = label;

      const track = document.createElement('div');
      track.className = 'bc-vote-track';
      const fill = document.createElement('div');
      fill.className = 'bc-vote-fill';
      fill.style.inlineSize = `${pct}%`;
      track.appendChild(fill);

      const cnt = document.createElement('span');
      cnt.textContent = String(count);

      row.append(lbl, track, cnt);
      bcVoteBars.appendChild(row);
    }
  }

  function renderBroadcastChat() {
    if (!bcChatList) return;
    bcChatList.replaceChildren();
    if (liveChatItems.length === 0) {
      const li = document.createElement('li');
      li.className = 'bc-chat-item';
      const span = document.createElement('span');
      span.className = 'bc-chat-text';
      span.textContent = 'Awaiting YouTube / Twitch chat commands…';
      li.appendChild(span);
      bcChatList.appendChild(li);
      return;
    }
    for (let i = 0; i < liveChatItems.length; i += 1) {
      const msg = liveChatItems[i];
      const li = document.createElement('li');
      li.className = 'bc-chat-item';

      const plat = document.createElement('span');
      plat.className = 'bc-chat-platform';
      const isYt = msg.platform === 'youtube';
      plat.dataset.platform = isYt ? 'youtube' : 'twitch';
      plat.textContent = isYt ? 'YT' : 'TTV';

      const user = document.createElement('span');
      user.className = 'bc-chat-user';
      user.textContent = `${msg.user}:`;

      const txt = document.createElement('span');
      txt.className = 'bc-chat-text';
      txt.textContent = msg.text;

      li.append(plat, user, txt);
      bcChatList.appendChild(li);
    }
  }

  function pushChatOverlay(msg) {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.votes && typeof msg.votes === 'object') {
      activeVoteState.votes = msg.votes;
      activeVoteState.secondsLeft = Math.max(0, Number(msg.voteSecondsLeft) || 0);
      activeVoteState.updatedAt = Date.now();
      renderVoteBars();
    }
    const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 120) : '';
    const user = typeof msg.user === 'string' ? msg.user.trim().slice(0, 28) : '';
    if (text) {
      const platform = String(msg.platform || 'twitch').toLowerCase() === 'youtube' ? 'youtube' : 'twitch';
      liveChatItems.unshift({
        platform,
        user: user || 'Viewer',
        text,
        ts: Date.now(),
      });
      if (liveChatItems.length > MAX_CHAT_ITEMS) {
        liveChatItems.length = MAX_CHAT_ITEMS;
      }
      renderBroadcastChat();
    }
    return true;
  }

  // --- Lore Codex Persistence & Rendering ---
  function syncLoreUnlocksFromSim(sim, events) {
    let changed = false;
    if (Array.isArray(events)) {
      for (let i = 0; i < events.length; i += 1) {
        const ev = events[i];
        if (ev && ev.type === 'lore_unlock' && ev.id && !unlockedLoreSet.has(ev.id)) {
          unlockedLoreSet.add(ev.id);
          changed = true;
          const entry = getLoreById(ev.id);
          const title = entry ? entry.title : ev.title || ev.id;
          pushTacticalFeed(`CODEX UNLOCKED: ${title}`, 'synergy');
          announce(`Lore Codex unlocked: ${title}.`);
        }
      }
    }
    if (sim && Array.isArray(sim.unlockedLoreIds)) {
      for (let i = 0; i < sim.unlockedLoreIds.length; i += 1) {
        const id = sim.unlockedLoreIds[i];
        if (id && !unlockedLoreSet.has(id)) {
          unlockedLoreSet.add(id);
          changed = true;
        }
      }
    }
    if (changed) {
      const persisted = saveLoreCodex(storage, Array.from(unlockedLoreSet));
      unlockedLoreSet = new Set(persisted);
      if (dialogCodex && dialogCodex.open) {
        renderLoreCodex();
      }
    }
  }

  function renderLoreCodex() {
    if (!codexList || !codexProgressBadge) return;
    const total = LORE_CODEX.length;
    let unlockedCount = 0;
    for (let i = 0; i < total; i += 1) {
      if (unlockedLoreSet.has(LORE_CODEX[i].id)) unlockedCount += 1;
    }
    codexProgressBadge.textContent = `Unlocked ${unlockedCount} / ${total}`;

    codexList.replaceChildren();
    for (let i = 0; i < total; i += 1) {
      const entry = LORE_CODEX[i];
      if (codexCategoryFilter !== 'ALL' && entry.category !== codexCategoryFilter) {
        continue;
      }
      const isUnlocked = unlockedLoreSet.has(entry.id);
      const card = document.createElement('article');
      card.className = 'codex-entry';
      card.dataset.unlocked = isUnlocked ? 'true' : 'false';

      const head = document.createElement('div');
      head.className = 'codex-entry-head';

      const cat = document.createElement('span');
      cat.className = 'codex-cat';
      cat.textContent = entry.category;

      const state = document.createElement('span');
      state.className = 'codex-state';
      state.textContent = isUnlocked ? 'DECRYPTED' : 'ENCRYPTED';

      head.append(cat, state);

      const title = document.createElement('h2');
      title.className = 'codex-entry-title';
      title.textContent = isUnlocked ? entry.title : `${entry.title.slice(0, 4)} · [ENCRYPTED SIGNAL]`;

      const text = document.createElement('p');
      text.className = 'codex-entry-text';
      text.textContent = isUnlocked
        ? entry.text
        : 'Encounter this sector, apex boss, overclock synergy, or rift anomaly during a run to decrypt telemetry.';

      card.append(head, title, text);
      codexList.appendChild(card);
    }
  }

  // --- Settings & AI Controls Synchronization ---
  function syncAiButtonUI() {
    if (!btnToggleAi || !btnAiLabel) return;
    btnToggleAi.setAttribute('aria-pressed', aiEnabled ? 'true' : 'false');
    const shortP = POSTURE_SHORT[aiPilot.posture] || 'AGGRO';
    btnAiLabel.textContent = aiEnabled ? `AI·${shortP}` : 'AI';
    if (settingAgentMode) settingAgentMode.checked = aiEnabled;
    if (settingAiPosture) settingAiPosture.value = aiPilot.posture;
    const pilotRadio = launchForm.querySelector(
      `input[name="run-pilot"][value="${aiEnabled ? 'ai' : 'human'}"]`
    );
    if (pilotRadio) pilotRadio.checked = true;
  }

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
    if (settingAiOverlay) settingAiOverlay.checked = settings.aiOverlay !== false;

    const diffRadio = launchForm.querySelector(
      `input[name="run-difficulty"][value="${settings.difficulty}"]`
    );
    if (diffRadio) diffRadio.checked = true;

    syncAiButtonUI();
  }

  function updateSettings(partial) {
    settings = saveSettings(storage, partial);
    applySettingsToRuntime();
  }

  function syncAutoFireIndicators(isAutoFire) {
    settingAutoFire.checked = isAutoFire;
    footerAutoFireState.textContent = isAutoFire ? 'Auto-Fire: On (F)' : 'Auto-Fire: Off (F)';
  }

  function clearAIDraftTimers() {
    if (aiDraftPreviewTimer !== null) {
      window.clearTimeout(aiDraftPreviewTimer);
      aiDraftPreviewTimer = null;
    }
    if (aiDraftCommitTimer !== null) {
      window.clearTimeout(aiDraftCommitTimer);
      aiDraftCommitTimer = null;
    }
    aiPlannedDraftDecision = null;
  }

  function clearBroadcastRestartTimer() {
    if (broadcastRestartInterval !== null) {
      window.clearInterval(broadcastRestartInterval);
      broadcastRestartInterval = null;
    }
    broadcastRestartRemaining = 0;
    if (broadcastGameOverBanner) {
      broadcastGameOverBanner.hidden = true;
    }
  }

  function setAIPilot(enabled) {
    const next = Boolean(enabled);
    aiEnabled = next;
    if (!isBroadcastMode) {
      updateSettings({ agentMode: next });
    } else {
      syncAiButtonUI();
    }

    if (appPhase === 'playing') {
      inputController.setEnabled(!aiEnabled && !pausedByInfoDialog);
    }

    if (!aiEnabled) {
      clearAIDraftTimers();
      lastAITelemetry = null;
      if (upgradeAiBanner) upgradeAiBanner.hidden = true;
      if (anomalyAiBanner) anomalyAiBanner.hidden = true;
    } else if (appPhase === 'upgrade_draft' && activeSim?.status === 'upgrade_draft') {
      scheduleAIDraftTurn();
    } else if (appPhase === 'anomaly_event' && activeSim?.status === 'anomaly_event') {
      scheduleAIDraftTurn();
    }

    syncHudActionAvailability();
    pushTacticalFeed(
      aiEnabled ? `Dual-Brain AI ENGAGED (${aiPilot.posture}).` : 'Manual Human Pilot control restored.',
      'info'
    );
    announce(aiEnabled ? `AI Autopilot enabled in ${aiPilot.posture} posture.` : 'Human pilot control enabled.');
    return aiEnabled;
  }

  function setAIPosture(posture, reason = '', lockMs = 0) {
    const updated = setPilotPosture(aiPilot, posture, reason);
    if (!updated) return null;
    if (lockMs > 0) {
      externalPostureLockUntil = Date.now() + lockMs;
    }
    if (lastAITelemetry) {
      lastAITelemetry.posture = aiPilot.posture;
    }
    syncAiButtonUI();
    pushTacticalFeed(`POSTURE -> ${aiPilot.posture}: ${aiPilot.postureReason}`, 'info');
    return aiPilot.posture;
  }

  function cycleAIPosture() {
    if (!aiEnabled) return;
    const idx = POSTURE_ORDER.indexOf(aiPilot.posture);
    const next = POSTURE_ORDER[(idx + 1) % POSTURE_ORDER.length];
    setAIPosture(next, '', 15000);
    announce(`AI posture shifted to ${next}.`);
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
    onAIToggle: () => {
      if (appPhase === 'playing' || appPhase === 'title') {
        setAIPilot(!aiEnabled);
      }
    },
    onCyclePosture: () => {
      if (aiEnabled && appPhase === 'playing') {
        cycleAIPosture();
      }
    },
    onFirstGesture: () => {
      audio.unlock();
    },
  });

  // --- Canvas Sizing ---
  function handleResize() {
    if (isCaptureMode) {
      // Render #game-canvas at exact 16:9 physical pixels of the captured arena panel
      // (e.g. 2880x1620 at 4K UHD) — 0.00% aspect squash & true native 4K sprite/backdrop caches!
      const arenaPhysW = Math.max(960, Math.round(960 * (captureResolution.w / 1280)));
      const arenaPhysH = Math.max(540, Math.round(540 * (captureResolution.h / 720)));
      resizeRenderer(renderer, arenaPhysW, arenaPhysH, 1);
      return;
    }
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
    touchControlsEl.hidden = appPhase !== 'playing' || aiEnabled || isBroadcastMode;
  }

  function updateSeedBadge(mode, label, isReplayMode = false) {
    if (isReplayMode) {
      hudSeedBadge.textContent = `REPLAY · ${label}`;
      hudSeedBadge.dataset.mode = 'replay';
      return;
    }
    if (isBroadcastMode) {
      hudSeedBadge.textContent = `LIVE #${marathonStats.runNumber || 1} · ${label}`;
      hudSeedBadge.dataset.mode = 'broadcast';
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

  // --- HUD & Broadcast Cockpit Synchronization ---
  function syncHud(sim) {
    if (!sim) return;

    const scoreStr = formatScore(sim.score);
    if (scoreStr !== hudCache.score) {
      hudScore.textContent = scoreStr;
      hudCache.score = scoreStr;
    }

    const loopSuffix = (sim.loopCount || 1) >= 2 ? ` L${sim.loopCount}` : '';
    const waveStr =
      sim.boss && sim.boss.hp > 0
        ? `W${sim.wave}${loopSuffix} P${sim.boss.phase || 1}`
        : `W${sim.wave}${loopSuffix}`;
    if (waveStr !== hudCache.wave) {
      hudWave.textContent = waveStr;
      hudCache.wave = waveStr;
    }

    const hp = Math.max(0, Math.floor(sim.player?.hp ?? 0));
    const maxHp = Math.max(1, Math.floor(sim.player?.maxHp ?? 5));
    const aegis = Math.max(0, Math.floor(sim.player?.aegisShield ?? 0));
    if (hp !== hudCache.hp || maxHp !== hudCache.maxHp || aegis !== hudCache.aegis) {
      hudHpText.textContent = aegis > 0 ? `${hp}/${maxHp}+${aegis}` : `${hp}/${maxHp}`;
      hudHpPips.replaceChildren();
      const isLow = hp <= 1 && aegis <= 0;
      for (let i = 0; i < maxHp; i += 1) {
        const pip = document.createElement('span');
        pip.className = 'hp-pip';
        pip.dataset.filled = i < hp ? 'true' : 'false';
        pip.dataset.low = isLow ? 'true' : 'false';
        hudHpPips.appendChild(pip);
      }

      if (hudAegisPips) {
        hudAegisPips.replaceChildren();
        const cappedAegis = Math.min(6, aegis);
        for (let i = 0; i < cappedAegis; i += 1) {
          const ap = document.createElement('span');
          ap.className = 'aegis-pip';
          hudAegisPips.appendChild(ap);
        }
      }

      hudCache.hp = hp;
      hudCache.maxHp = maxHp;
      hudCache.aegis = aegis;
    }

    const chronoMax = Math.max(1, Number(sim.player?.chronoMax) || CHRONO_MAX);
    const chrono = Math.max(0, Math.min(chronoMax, Number(sim.player?.chrono) || 0));
    const chronoPct = Math.round((chrono / chronoMax) * 100);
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

    if (isBroadcastMode) {
      syncBroadcastSidebar(sim);
    }
  }

  function renderChipList(container, items, chipClass) {
    if (!container) return;
    container.replaceChildren();
    for (let i = 0; i < items.length; i += 1) {
      const chip = document.createElement('span');
      chip.className = `bc-chip ${chipClass}`;
      chip.textContent = items[i];
      container.appendChild(chip);
    }
  }

  function syncBroadcastSidebar(sim) {
    if (!broadcastSidebar || broadcastSidebar.hidden || !sim) return;

    const bridgeState = bridgeConnected ? 'connected' : 'autonomous';
    if (bridgeState !== bcCache.bridgeState) {
      bcBridgeStatus.dataset.state = bridgeState;
      bcBridgeStatus.textContent = bridgeConnected ? 'BRIDGE LIVE' : 'AUTONOMOUS';
      bcCache.bridgeState = bridgeState;
    }

    if (bcPilotBadge) {
      bcPilotBadge.textContent = aiEnabled ? 'DUAL-BRAIN AI · 60Hz' : 'HUMAN PILOT · LIVE';
    }

    const posture = aiPilot.posture;
    if (posture !== bcCache.posture) {
      bcPosturePill.textContent = posture;
      bcPosturePill.dataset.posture = posture;
      bcCache.posture = posture;
    }

    const dangerPct = Math.round(
      Math.max(0, Math.min(1, Number(lastAITelemetry?.dangerLevel) || 0)) * 100
    );
    if (dangerPct !== bcCache.dangerPct) {
      bcDangerVal.textContent = `${dangerPct}%`;
      bcDangerBar.value = dangerPct;
      bcCache.dangerPct = dangerPct;
    }

    const biomeName = sim.biome?.name || 'ACCRETION RIM';
    const loopNum = sim.loopCount || 1;
    const sectorKey = `${biomeName}|${loopNum}`;
    if (sectorKey !== bcCache.sectorKey) {
      bcSectorName.textContent = biomeName;
      bcLoopBadge.textContent = `LOOP ${formatLoopRoman(loopNum)}`;
      bcCache.sectorKey = sectorKey;
    }

    const mut = sim.activeMutator;
    const mutKey = mut ? mut.id : 'none';
    if (mutKey !== bcCache.mutatorKey) {
      bcMutatorName.textContent = mut ? mut.name : 'STANDARD GRAVITY';
      bcMutatorDesc.textContent = mut ? mut.description : 'Baseline orbital stability.';
      bcCache.mutatorKey = mutKey;
    }

    // Live Build Tree (dirty-checked by concise signature)
    const p = sim.player || {};
    const syns = Array.isArray(p.synergies) ? p.synergies : [];
    const pacts = Array.isArray(p.pacts) ? p.pacts : [];
    const ascObj = p.ascensions && typeof p.ascensions === 'object' ? p.ascensions : {};
    const upgObj = p.upgrades && typeof p.upgrades === 'object' ? p.upgrades : {};

    const buildSig = `${syns.join(',')}|${pacts.join(',')}|${JSON.stringify(ascObj)}|${JSON.stringify(upgObj)}`;
    if (buildSig !== bcCache.buildSig) {
      renderChipList(
        bcSynergiesList,
        syns.map((id) => `★ ${getUpgradeById(id)?.name || id}`),
        'bc-chip-synergy'
      );
      renderChipList(
        bcPactsList,
        pacts.map((id) => `☠ ${getUpgradeById(id)?.name || id}`),
        'bc-chip-pact'
      );
      renderChipList(
        bcAscensionsList,
        Object.entries(ascObj)
          .filter(([, v]) => v > 0)
          .map(([id, v]) => `${getUpgradeById(id)?.name || id} +${v}`),
        'bc-chip-ascension'
      );

      const topMods = Object.entries(upgObj)
        .filter(([, v]) => v > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([id, v]) => {
          const def = getUpgradeById(id);
          const max = def && Number.isFinite(def.maxStacks) ? def.maxStacks : 3;
          return `${def?.name || id} ${v}/${max}`;
        });
      renderChipList(
        bcModulesList,
        topMods.length > 0 ? topMods : ['No modules installed yet'],
        'bc-chip-module'
      );

      bcCache.buildSig = buildSig;
    }

    // Marathon Footer
    const liveWave = Math.max(marathonStats.bestWave, sim.wave || 1);
    const liveScore = Math.max(marathonStats.bestScore, Math.floor(sim.score || 0));
    const hashStr = String(sim.stateHash || marathonStats.lastHash || '00000000').slice(0, 8);
    const marathonSig = `${marathonStats.runNumber}|${liveWave}|${liveScore}|${hashStr}`;
    if (marathonSig !== bcCache.marathonSig) {
      bcMarathonRun.textContent = `RUN #${Math.max(1, marathonStats.runNumber)}`;
      bcMarathonBestWave.textContent = `BEST W${liveWave}`;
      bcMarathonBestScore.textContent = `BEST ${formatScore(liveScore)}`;
      bcMarathonHash.textContent = hashStr;
      bcCache.marathonSig = marathonSig;
    }
  }

  // --- Broadcast Snapshot & Telemetry API ---
  function getAITelemetry() {
    return {
      enabled: aiEnabled,
      posture: aiPilot.posture,
      postureReason: aiPilot.postureReason,
      personality: aiPilot.personality,
      telemetry: lastAITelemetry ? { ...lastAITelemetry } : null,
    };
  }

  function getBroadcastSnapshot() {
    const sim = activeSim || previewSim;
    const p = sim?.player || {};
    return {
      ts: Date.now(),
      broadcastMode: isBroadcastMode,
      appPhase,
      runNumber: marathonStats.runNumber,
      bestWave: marathonStats.bestWave,
      bestScore: marathonStats.bestScore,
      tick: sim?.tick || 0,
      wave: sim?.wave || 1,
      loopCount: sim?.loopCount || 1,
      biome: sim?.biome ? { id: sim.biome.id, name: sim.biome.name, hazard: sim.biome.hazard } : null,
      mutator: sim?.activeMutator ? { id: sim.activeMutator.id, name: sim.activeMutator.name } : null,
      score: Math.floor(sim?.score || 0),
      kills: sim?.kills || 0,
      status: sim?.status || 'idle',
      stateHash: sim?.stateHash || '00000000',
      seed: sim?.seed || currentRunConfig.seed,
      difficulty: sim?.difficulty || currentRunConfig.difficulty,
      rerolls: p.rerolls || 0,
      banishes: p.banishes || 0,
      player: {
        hp: p.hp || 0,
        maxHp: p.maxHp || 5,
        aegisShield: p.aegisShield || 0,
        chrono: Math.round(p.chrono || 0),
        chronoMax: Math.round(p.chronoMax || CHRONO_MAX),
        combo: p.combo || 0,
        rerolls: p.rerolls || 0,
        banishes: p.banishes || 0,
        synergies: Array.isArray(p.synergies) ? p.synergies.slice() : [],
        pacts: Array.isArray(p.pacts) ? p.pacts.slice() : [],
        ascensionLevel: getTotalAscensionLevel(p),
        upgrades: p.upgrades ? { ...p.upgrades } : {},
      },
      boss: sim?.boss && !sim.boss.dead
        ? {
            id: sim.boss.bossId || sim.boss.id,
            name: sim.boss.name,
            hp: Math.round(sim.boss.hp),
            maxHp: Math.round(sim.boss.maxHp),
            phase: sim.boss.phase || 1,
          }
        : null,
      pendingUpgrades: Array.isArray(sim?.pendingUpgrades)
        ? sim.pendingUpgrades.map((u, idx) => ({
            index: idx,
            id: u.id,
            name: u.name,
            tier: u.tier,
            rarity: u.rarity,
            badgeText: u.badgeText,
            stacks: typeof u.currentStacks === 'number' ? u.currentStacks : Number(p.upgrades?.[u.id]) || 0,
            maxStacks: Number.isFinite(u.maxStacks) ? u.maxStacks : 3,
          }))
        : [],
      pendingAnomaly: sim?.pendingAnomaly
        ? {
            id: sim.pendingAnomaly.id,
            title: sim.pendingAnomaly.title,
            choices: sim.pendingAnomaly.choices.map((c, idx) => ({
              index: idx,
              id: c.id,
              label: c.label,
              riskTag: c.riskTag,
              effectSummary: c.effectSummary,
            })),
          }
        : null,
      ai: getAITelemetry(),
      perf: { fps: perfStats.fps, simMs: perfStats.simMs, renderMs: perfStats.renderMs },
      capture: {
        active: captureActive,
        width: captureCanvas?.width || 0,
        height: captureCanvas?.height || 0,
        mimeType: captureMimeType || '',
        fps: captureFps,
        droppedBackpressure: captureDroppedBackpressure,
      },
    };
  }

  // --- Local Broadcast Bridge (WebSocket) ---
  function sendBridgeMessage(payload) {
    if (!bridgeWs || bridgeWs.readyState !== WebSocket.OPEN) return false;
    try {
      bridgeWs.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function connectBroadcastBridge(wsUrl) {
    const normalized = normalizeBridgeWsUrl(wsUrl);
    if (!normalized || typeof WebSocket !== 'function') return;

    if (bridgeReconnectTimer !== null) {
      window.clearTimeout(bridgeReconnectTimer);
      bridgeReconnectTimer = null;
    }

    try {
      const ws = new WebSocket(normalized);
      bridgeWs = ws;

      ws.addEventListener('open', () => {
        bridgeConnected = true;
        bridgeReconnectDelayMs = 2000;
        const preferredMime = captureMimeType || pickSupportedMediaMime();
        const preferredCodec = /avc1|h264/i.test(preferredMime) ? 'h264' : 'webm';
        sendBridgeMessage({
          type: 'hello',
          version: 2,
          broadcast: isBroadcastMode,
          capture: isCaptureMode,
          resolution: captureResolution,
          codec: preferredCodec,
          mimeType: preferredMime || 'video/webm',
          fps: captureFps,
          videoBitsPerSecond: resolveCaptureVideoBitsPerSecond(),
        });
        if (captureActive) {
          sendBridgeMessage({
            type: 'media_init',
            codec: preferredCodec,
            mimeType: preferredMime || 'video/webm',
            width: captureCanvas?.width || captureResolution.w,
            height: captureCanvas?.height || captureResolution.h,
            fps: captureFps,
            videoBitsPerSecond: resolveCaptureVideoBitsPerSecond(),
          });
        }
        pushTacticalFeed('Local Broadcast Bridge connected.', 'info');
        if (isCaptureMode && !captureActive) {
          startBroadcastCapture(mediaUrlParam || deriveMediaWsUrl(normalized));
        }
      });

      ws.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return;
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'studio_ready') {
          if (msg.votes?.counts) {
            activeVoteState.votes = msg.votes.counts;
            activeVoteState.updatedAt = Date.now();
            renderVoteBars();
          }
          if (isCaptureMode && msg.mediaUrl && !captureActive) {
            startBroadcastCapture(msg.mediaUrl);
          }
        } else if (msg.type === 'votes') {
          activeVoteState.votes = msg.votes?.counts || msg.votes || null;
          activeVoteState.updatedAt = Date.now();
          renderVoteBars();
        } else if (msg.type === 'decision') {
          pushExternalDecision(msg);
        } else if (msg.type === 'chat') {
          pushChatOverlay(msg);
        } else if (msg.type === 'posture' && msg.posture) {
          setAIPosture(msg.posture, msg.reason || 'Bridge tactical override.', 12000);
        } else if (msg.type === 'start_capture') {
          startBroadcastCapture(msg.mediaUrl || mediaUrlParam || deriveMediaWsUrl(normalized));
        } else if (msg.type === 'restart_capture') {
          const nextUrl = msg.mediaUrl || captureTargetUrl || mediaUrlParam || deriveMediaWsUrl(normalized);
          stopBroadcastCapture({ keepReconnect: false });
          if (nextUrl) {
            window.setTimeout(() => {
              startBroadcastCapture(nextUrl);
            }, 250);
          }
        } else if (msg.type === 'stop_capture') {
          stopBroadcastCapture({ keepReconnect: false });
        }
      });

      const handleDisconnect = () => {
        if (bridgeWs !== ws) return;
        bridgeConnected = false;
        bridgeWs = null;
        bridgeReconnectTimer = window.setTimeout(() => {
          bridgeReconnectDelayMs = Math.min(8000, bridgeReconnectDelayMs * 1.5);
          connectBroadcastBridge(normalized);
        }, bridgeReconnectDelayMs);
      };

      ws.addEventListener('close', handleDisconnect);
      ws.addEventListener('error', () => {
        // Silent graceful fallback to 100% autonomous mode
      });
    } catch {
      bridgeConnected = false;
    }
  }

  function pushExternalDecision(dec) {
    if (!dec || typeof dec !== 'object') return false;
    let handled = false;

    if (dec.posture) {
      const appliedPosture = setAIPosture(dec.posture, dec.commentary || dec.reason || '', 12000);
      if (appliedPosture) handled = true;
    }

    if (dec.commentary && typeof dec.commentary === 'string') {
      pushTacticalFeed(dec.commentary, 'draft');
      handled = true;
    }

    const parsedAction = parseExternalDecisionAction(dec, activeSim);
    if (parsedAction) {
      aiPendingExternalDecision = parsedAction;
      handled = true;
      if (activeSim && (activeSim.status === 'upgrade_draft' || activeSim.status === 'anomaly_event')) {
        aiPlannedDraftDecision = parsedAction;
        highlightDraftDecision(parsedAction);
      }
    }

    return handled;
  }

  // --- Zero-Driver Headless Video + Audio Capture Compositor ---
  function drawCaptureRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.rect(x, y, w, h);
    }
  }

  function drawBroadcastWrappedText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    let line = '';
    let drawn = 0;
    let curY = y;
    for (let i = 0; i < words.length; i += 1) {
      const candidate = line ? `${line} ${words[i]}` : words[i];
      if (ctx.measureText(candidate).width > maxWidth && line) {
        ctx.fillText(line, x, curY);
        drawn += 1;
        if (drawn >= maxLines) return curY + lineHeight;
        line = words[i];
        curY += lineHeight;
      } else {
        line = candidate;
      }
    }
    if (line && drawn < maxLines) {
      ctx.fillText(line, x, curY);
      curY += lineHeight;
    }
    return curY;
  }

  function renderBroadcastCaptureComposite(sim) {
    if (!captureActive || !captureCtx || !captureCanvas || !canvas) return;

    const cw = captureCanvas.width;
    const ch = captureCanvas.height;
    const sx = cw / 1280;
    const sy = ch / 720;
    const ctx = captureCtx;

    ctx.save();
    ctx.setTransform(sx, 0, 0, sy, 0, 0);

    // 1. Studio Obsidian Background
    ctx.fillStyle = '#05070f';
    ctx.fillRect(0, 0, 1280, 720);

    // 2. Top Studio Bar (1280 x 44) with dynamic measureText() layout (zero collisions!)
    ctx.fillStyle = '#0a1022';
    ctx.fillRect(0, 0, 1280, 44);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 44.5);
    ctx.lineTo(1280, 44.5);
    ctx.stroke();

    ctx.textBaseline = 'middle';
    let topX = 16;
    ctx.font = '800 14px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = '#f1f5f9';
    const titleStr = 'AETHER RIFT v2.0';
    ctx.fillText(titleStr, topX, 22);
    topX += Math.ceil(ctx.measureText(titleStr).width) + 12;

    const resBadge = ch >= 2160 ? '4K60 STUDIO' : ch >= 1440 ? '1440P STUDIO' : ch >= 1080 ? '1080P STUDIO' : '720P STUDIO';
    const pillText = `LIVE · ${resBadge}`;
    ctx.font = '800 10.5px ui-monospace, Menlo, Consolas, monospace';
    const pillW = Math.max(134, Math.ceil(ctx.measureText(pillText).width) + 20);
    ctx.fillStyle = 'rgba(225, 29, 72, 0.28)';
    drawCaptureRoundedRect(ctx, topX, 11, pillW, 22, 11);
    ctx.fill();
    ctx.strokeStyle = '#fb7185';
    ctx.stroke();
    ctx.fillStyle = '#fecdd3';
    ctx.fillText(pillText, topX + 10, 22);
    topX += pillW + 16;

    const p = sim?.player || {};
    const aegisStr = (p.aegisShield || 0) > 0 ? `+${p.aegisShield} AEG` : '';
    const cPct = Math.round(((p.chrono || 0) / Math.max(1, p.chronoMax || CHRONO_MAX)) * 100);
    const topMetrics = [
      { text: `SCORE ${formatScore(sim?.score || 0)}`, color: '#7dd3fc' },
      { text: `W${sim?.wave || 1}·L${formatLoopRoman(sim?.loopCount || 1)}`, color: '#f1f5f9' },
      {
        text: `HULL ${p.hp || 0}/${p.maxHp || 5}${aegisStr ? ` ${aegisStr}` : ''}`,
        color: (p.hp || 0) <= 1 && (p.aegisShield || 0) <= 0 ? '#fb7185' : '#38bdf8',
      },
      { text: `CHR ${cPct}%`, color: '#a78bfa' },
      { text: `COMBO ${formatCombo(p.combo || 0)}`, color: '#fbbf24' },
    ];

    ctx.font = '700 12.5px ui-monospace, Menlo, Consolas, monospace';
    for (let i = 0; i < topMetrics.length; i += 1) {
      const m = topMetrics[i];
      const w = Math.ceil(ctx.measureText(m.text).width);
      if (topX + w > 1132) break;
      ctx.fillStyle = m.color;
      ctx.fillText(m.text, topX, 22);
      topX += w + 18;
    }

    // Right-aligned posture pill in top bar
    const postureLabel = aiPilot.posture;
    ctx.font = '800 11.5px ui-monospace, Menlo, Consolas, monospace';
    const postW = Math.ceil(ctx.measureText(postureLabel).width) + 20;
    const postX = 1264 - postW;
    ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
    drawCaptureRoundedRect(ctx, postX, 11, postW, 22, 6);
    ctx.fill();
    ctx.strokeStyle = '#34d399';
    ctx.stroke();
    ctx.fillStyle = '#6ee7b7';
    ctx.fillText(postureLabel, postX + 10, 22);

    // 3. Main Exact-16:9 Arena Stage (960 x 540 at x=14, y=54 -> 2880x1620 exact in 4K!)
    // Crop strictly to renderer's logical arena viewport to guarantee 0.00% aspect squash!
    const ax = 14;
    const ay = 54;
    const aw = 960;
    const ah = 540;
    try {
      const vp = renderer?.viewport;
      const cropW = vp && vp.physScale > 0 ? Math.min(canvas.width, ARENA_W * vp.physScale) : canvas.width;
      const cropH = vp && vp.physScale > 0 ? Math.min(canvas.height, ARENA_H * vp.physScale) : canvas.height;
      const cropX = vp && vp.physScale > 0 ? Math.max(0, vp.physOffsetX) : 0;
      const cropY = vp && vp.physScale > 0 ? Math.max(0, vp.physOffsetY) : 0;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas, cropX, cropY, cropW, cropH, ax, ay, aw, ah);
    } catch {
      // Canvas may not be drawable yet
    }
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ax, ay, aw, ah);

    const voteCounts = activeVoteState.votes || {};

    // If Upgrade Draft or Anomaly Modal is open, composite crisp broadcast cards right onto the video stream!
    if (sim && sim.status === 'upgrade_draft' && Array.isArray(sim.pendingUpgrades) && sim.pendingUpgrades.length > 0) {
      const boxX = ax + 14;
      const boxY = ay + 46;
      const boxW = aw - 28;
      const boxH = 446;
      ctx.fillStyle = 'rgba(5, 8, 18, 0.88)';
      drawCaptureRoundedRect(ctx, boxX, boxY, boxW, boxH, 10);
      ctx.fill();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#7dd3fc';
      ctx.font = '800 18px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`RIFT RESONANCE — WAVE ${sim.wave} DRAFT`, boxX + 20, boxY + 28);

      const rerollsLeft = Math.max(0, Math.floor(p.rerolls || 0));
      const banishesLeft = Math.max(0, Math.floor(p.banishes || 0));
      const msLeft = Math.max(0, aiDraftCommitDeadlineMs - Date.now());
      const secLeftStr = msLeft > 0 ? `${(msLeft / 1000).toFixed(1)}s` : 'LOCKING';
      ctx.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = rerollsLeft > 0 ? '#38bdf8' : '#64748b';
      ctx.fillText(`!reroll (${rerollsLeft})`, boxX + boxW - 328, boxY + 28);
      ctx.fillStyle = banishesLeft > 0 ? '#fb7185' : '#64748b';
      ctx.fillText(`!banish (${banishesLeft})`, boxX + boxW - 224, boxY + 28);
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(`LOCK: ${secLeftStr}`, boxX + boxW - 110, boxY + 28);

      const totalWait = Math.max(1000, getEffectiveDraftWaitMs());
      const frac = Math.max(0, Math.min(1, msLeft / totalWait));
      ctx.fillStyle = '#14203b';
      ctx.fillRect(boxX + 20, boxY + 46, boxW - 40, 5);
      ctx.fillStyle = frac < 0.25 ? '#fb7185' : '#38bdf8';
      ctx.fillRect(boxX + 20, boxY + 46, (boxW - 40) * frac, 5);

      ctx.fillStyle = '#a7f3d0';
      ctx.font = '700 12px ui-monospace, Menlo, Consolas, monospace';
      const rationale = aiPlannedDraftDecision?.reason || 'Vote !1 !2 !3 !reroll !banish 1-3 in chat — AI syncing…';
      ctx.fillText(rationale.slice(0, 102), boxX + 20, boxY + 68);

      const cards = sim.pendingUpgrades;
      const cardGap = 16;
      const cardW = Math.floor((boxW - 40 - cardGap * 2) / 3);
      const startX = boxX + 20;
      for (let i = 0; i < cards.length; i += 1) {
        const u = cards[i];
        const cx = startX + i * (cardW + cardGap);
        const cy = boxY + 86;
        const chCard = 340;
        const isPickSelected =
          aiPlannedDraftDecision &&
          aiPlannedDraftDecision.kind === 'pick' &&
          aiPlannedDraftDecision.index === i;
        const isBanishSelected =
          aiPlannedDraftDecision &&
          aiPlannedDraftDecision.kind === 'banish' &&
          aiPlannedDraftDecision.index === i;

        ctx.fillStyle = u.tier === 2 ? '#2b1e0a' : u.tier === 4 ? '#2d0c18' : '#0f1830';
        drawCaptureRoundedRect(ctx, cx, cy, cardW, chCard, 10);
        ctx.fill();
        ctx.strokeStyle = isBanishSelected
          ? '#fb7185'
          : isPickSelected
            ? '#34d399'
            : u.tier === 2
              ? '#fbbf24'
              : u.tier === 4
                ? '#fb7185'
                : '#38bdf8';
        ctx.lineWidth = isPickSelected || isBanishSelected ? 3.2 : 1.5;
        ctx.stroke();

        ctx.fillStyle = u.tier === 4 ? '#fda4af' : '#fbbf24';
        ctx.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
        ctx.fillText(`[${i + 1}] ${formatUpgradeRarityLabel(u)}`, cx + 14, cy + 24);

        const cardVotes = Number(voteCounts[`!${i + 1}`]) || 0;
        if (cardVotes > 0) {
          const vLabel = `${cardVotes} VOTE${cardVotes > 1 ? 'S' : ''}`;
          ctx.font = '800 10px ui-monospace, Menlo, Consolas, monospace';
          const vw = Math.ceil(ctx.measureText(vLabel).width) + 12;
          ctx.fillStyle = 'rgba(52, 211, 153, 0.25)';
          drawCaptureRoundedRect(ctx, cx + cardW - vw - 12, cy + 14, vw, 18, 9);
          ctx.fill();
          ctx.fillStyle = '#6ee7b7';
          ctx.fillText(vLabel, cx + cardW - vw - 6, cy + 23);
        }

        ctx.fillStyle = '#f1f5f9';
        ctx.font = '800 16px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(String(u.name || '').slice(0, 26), cx + 14, cy + 54);

        ctx.fillStyle = '#cbd5e1';
        ctx.font = '500 12.5px ui-sans-serif, system-ui, sans-serif';
        const nextY = drawBroadcastWrappedText(ctx, u.description || '', cx + 14, cy + 84, cardW - 28, 18, 6);

        const hint = getUpgradeHintText(u);
        const hintText = typeof hint === 'string' ? hint : (hint && typeof hint.text === 'string' ? hint.text : '');
        if (hintText) {
          ctx.fillStyle = (hint && hint.isRisk) || u.tier === 4 ? '#fda4af' : '#fde68a';
          ctx.font = '700 11px ui-monospace, Menlo, Consolas, monospace';
          drawBroadcastWrappedText(ctx, hintText, cx + 14, Math.max(nextY + 8, cy + 216), cardW - 28, 16, 3);
        }

        ctx.fillStyle = isBanishSelected ? '#fda4af' : isPickSelected ? '#6ee7b7' : '#fbbf24';
        ctx.font = '800 12px ui-monospace, Menlo, Consolas, monospace';
        const footerTag = isBanishSelected
          ? 'BANISHING CARD'
          : isPickSelected
            ? 'SELECTED'
            : formatUpgradeStackLabel(u, p.upgrades);
        ctx.fillText(footerTag, cx + 14, cy + chCard - 20);
        if (isPickSelected || isBanishSelected) {
          ctx.fillStyle = '#94a3b8';
          const stLabel = formatUpgradeStackLabel(u, p.upgrades);
          ctx.fillText(stLabel, cx + cardW - Math.ceil(ctx.measureText(stLabel).width) - 14, cy + chCard - 20);
        }
      }
    } else if (sim && sim.status === 'anomaly_event' && sim.pendingAnomaly) {
      const anom = sim.pendingAnomaly;
      const boxX = ax + 24;
      const boxY = ay + 68;
      const boxW = aw - 48;
      const boxH = 384;
      ctx.fillStyle = 'rgba(10, 8, 26, 0.90)';
      drawCaptureRoundedRect(ctx, boxX, boxY, boxW, boxH, 10);
      ctx.fill();
      ctx.strokeStyle = '#a78bfa';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#ddd6fe';
      ctx.font = '800 18px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`SECTOR ANOMALY · ${anom.title}`, boxX + 22, boxY + 30);

      const msLeft = Math.max(0, aiDraftCommitDeadlineMs - Date.now());
      ctx.fillStyle = '#fbbf24';
      ctx.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`VOTE !1 / !2 · ${(msLeft / 1000).toFixed(1)}s`, boxX + boxW - 155, boxY + 30);

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 13px ui-sans-serif, system-ui, sans-serif';
      drawBroadcastWrappedText(ctx, anom.transmission || '', boxX + 22, boxY + 60, boxW - 44, 19, 2);

      const choices = anom.choices || [];
      const cardW = Math.floor((boxW - 60) / 2);
      for (let i = 0; i < choices.length; i += 1) {
        const c = choices[i];
        const cx = boxX + 22 + i * (cardW + 16);
        const cy = boxY + 114;
        const isSel = aiPlannedDraftDecision?.kind === 'anomaly' && aiPlannedDraftDecision.index === i;
        ctx.fillStyle = '#141936';
        drawCaptureRoundedRect(ctx, cx, cy, cardW, 244, 10);
        ctx.fill();
        ctx.strokeStyle = isSel ? '#34d399' : '#a78bfa';
        ctx.lineWidth = isSel ? 3 : 1.5;
        ctx.stroke();

        ctx.fillStyle = '#fbbf24';
        ctx.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
        ctx.fillText(`[${i + 1}] ${c.riskTag || 'PROTOCOL'}`, cx + 16, cy + 28);
        ctx.fillStyle = '#f1f5f9';
        ctx.font = '800 16px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(String(c.label || '').slice(0, 34), cx + 16, cy + 62);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '500 13px ui-sans-serif, system-ui, sans-serif';
        drawBroadcastWrappedText(ctx, c.effectSummary || '', cx + 16, cy + 96, cardW - 32, 20, 5);
      }
    } else if (appPhase === 'game_over' && broadcastRestartRemaining > 0) {
      ctx.fillStyle = 'rgba(8, 13, 28, 0.92)';
      drawCaptureRoundedRect(ctx, ax + 160, ay + 160, aw - 320, 210, 12);
      ctx.fill();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#fbbf24';
      ctx.font = '800 15px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`RUN #${marathonStats.runNumber} COMPLETE · AR2 HASH ${sim?.stateHash || '00000000'}`, ax + 188, ay + 198);
      ctx.fillStyle = '#f1f5f9';
      ctx.font = '800 22px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`SCORE ${formatScore(sim?.score || 0)} · W${sim?.wave || 1} LOOP ${formatLoopRoman(sim?.loopCount || 1)}`, ax + 188, ay + 244);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '700 13px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`KILLS ${formatScore(sim?.kills || 0)} · MAX COMBO ${formatCombo(p.maxCombo || 0)}`, ax + 188, ay + 282);
      ctx.fillStyle = '#7dd3fc';
      ctx.font = '700 14px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`AUTO-DEPLOYING NEXT RUN IN ${broadcastRestartRemaining}s…`, ax + 188, ay + 328);
    }

    // 4. Bottom Live Ticker Bar (960 x 106 at x=14, y=602)
    ctx.fillStyle = '#0b1226';
    drawCaptureRoundedRect(ctx, 14, 602, 960, 106, 8);
    ctx.fill();
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.3)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#7dd3fc';
    ctx.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
    const biomeLabel = `${sim?.biome?.name || 'ACCRETION RIM'} · ${sim?.activeMutator?.name || 'STANDARD GRAVITY'}`;
    ctx.fillText(`SECTOR: ${biomeLabel}`, 28, 620);

    ctx.fillStyle = '#94a3b8';
    const cmdLine = 'VOTE: !1 !2 !3 !reroll !banish !boss  |  PLAY: usernamap.github.io/aether-rift';
    const cmdX = Math.max(360, 962 - Math.ceil(ctx.measureText(cmdLine).width));
    ctx.fillText(cmdLine, cmdX, 620);

    for (let i = 0; i < Math.min(3, tacticalFeed.length); i += 1) {
      ctx.fillStyle = i === 0 ? '#f1f5f9' : '#94a3b8';
      ctx.font = '600 12px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`▸ ${tacticalFeed[i].text.slice(0, 110)}`, 28, 646 + i * 21);
    }

    // 5. Right Studio Cockpit Panel (282 x 654 at x=984, y=54)
    const rx = 984;
    const rw = 282;
    ctx.fillStyle = '#0a1022';
    drawCaptureRoundedRect(ctx, rx, 54, rw, 654, 8);
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
    ctx.stroke();

    ctx.font = '800 10px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = bridgeConnected ? '#34d399' : '#fbbf24';
    ctx.fillText(bridgeConnected ? '● STUDIO BRIDGE LIVE' : '● AUTONOMOUS PILOT', rx + 14, 72);
    ctx.fillStyle = '#7dd3fc';
    const fpsText = `${perfStats.fps || captureFps} FPS`;
    ctx.fillText(fpsText, rx + rw - Math.ceil(ctx.measureText(fpsText).width) - 14, 72);

    ctx.fillStyle = '#94a3b8';
    ctx.fillText('AI THREAT DENSITY', rx + 14, 94);
    const dPct = Math.round(Math.max(0, Math.min(1, Number(lastAITelemetry?.dangerLevel) || 0)) * 100);
    ctx.fillStyle = dPct > 70 ? '#fb7185' : dPct > 40 ? '#fbbf24' : '#34d399';
    ctx.fillText(`${dPct}%`, rx + rw - 42, 94);
    ctx.fillStyle = '#15213b';
    ctx.fillRect(rx + 14, 105, rw - 28, 7);
    ctx.fillStyle = dPct > 70 ? '#e11d48' : dPct > 40 ? '#fbbf24' : '#34d399';
    ctx.fillRect(rx + 14, 105, ((rw - 28) * dPct) / 100, 7);

    // Build Tree in Capture Panel
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('LIVE BUILD TREE', rx + 14, 130);
    let by = 150;
    const syns = Array.isArray(p.synergies) ? p.synergies : [];
    for (let i = 0; i < syns.length && by < 325; i += 1) {
      ctx.fillStyle = '#fef08a';
      ctx.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`★ ${getUpgradeById(syns[i])?.name || syns[i]}`, rx + 14, by);
      by += 17;
    }
    const pacts = Array.isArray(p.pacts) ? p.pacts : [];
    for (let i = 0; i < pacts.length && by < 325; i += 1) {
      ctx.fillStyle = '#fda4af';
      ctx.font = '700 11px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`☠ ${getUpgradeById(pacts[i])?.name || pacts[i]}`, rx + 14, by);
      by += 17;
    }
    const ascEntries = Object.entries(p.ascensions || {}).filter(([, v]) => v > 0);
    for (let i = 0; i < ascEntries.length && by < 340; i += 1) {
      const [id, v] = ascEntries[i];
      const def = getUpgradeById(id);
      ctx.fillStyle = '#fed7aa';
      ctx.font = '700 11px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`▲ ${def?.name || id} +${v}`, rx + 14, by);
      by += 16;
    }
    const mods = Object.entries(p.upgrades || {})
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
    for (let i = 0; i < mods.length && by < 355; i += 1) {
      const [id, v] = mods[i];
      const def = getUpgradeById(id);
      ctx.fillStyle = '#7dd3fc';
      ctx.font = '600 10.5px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText(`• ${def?.name || id} (${v}/${def?.maxStacks || 3})`, rx + 14, by);
      by += 16;
    }
    if (syns.length === 0 && pacts.length === 0 && ascEntries.length === 0 && mods.length === 0) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      drawCaptureRoundedRect(ctx, rx + 14, 142, rw - 28, 48, 6);
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.24)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 11px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText('Awaiting Wave 1 Draft', rx + 24, 159);
      ctx.fillStyle = '#7dd3fc';
      ctx.font = '600 10px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText('0/6 Synergies · 18 Modules Pool', rx + 24, 177);
    }

    // Live Viewer Votes Bar Section (visible directly on YouTube & Twitch video!)
    ctx.fillStyle = '#94a3b8';
    ctx.font = '800 10px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText('LIVE VIEWER VOTES', rx + 14, 378);
    const activeVoteEntries = Object.entries(voteCounts)
      .filter(([, v]) => Number(v) > 0)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, 4);
    const totalVoteSum = activeVoteEntries.reduce((acc, [, v]) => acc + Number(v), 0);
    if (totalVoteSum > 0) {
      for (let i = 0; i < activeVoteEntries.length; i += 1) {
        const [cmd, cnt] = activeVoteEntries[i];
        const vy = 398 + i * 20;
        const pct = Math.min(1, Number(cnt) / totalVoteSum);
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '700 10.5px ui-monospace, Menlo, Consolas, monospace';
        ctx.fillText(cmd.slice(0, 10), rx + 14, vy);
        ctx.fillStyle = '#16213e';
        ctx.fillRect(rx + 84, vy - 5, 146, 9);
        ctx.fillStyle = cmd.startsWith('!banish') ? '#fb7185' : cmd === '!reroll' ? '#fbbf24' : '#34d399';
        ctx.fillRect(rx + 84, vy - 5, Math.max(4, Math.round(146 * pct)), 9);
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(String(cnt), rx + 238, vy);
      }
    } else {
      ctx.fillStyle = '#64748b';
      ctx.font = '600 10.5px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText('Vote !1 !2 !3 !reroll · !aggro !boss', rx + 14, 398);
    }

    // Live Chat in Capture Panel
    ctx.fillStyle = '#94a3b8';
    ctx.font = '800 10px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText('LIVE VIEWER CHAT', rx + 14, 492);
    if (liveChatItems.length === 0) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      drawCaptureRoundedRect(ctx, rx + 14, 506, rw - 28, 70, 6);
      ctx.fill();
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '700 10.5px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText('YouTube & Twitch Live Chat Ready', rx + 24, 524);
      ctx.fillStyle = '#7dd3fc';
      ctx.font = '600 10px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillText('Type !1 !2 !3 !reroll !banish', rx + 24, 544);
      ctx.fillStyle = '#a78bfa';
      ctx.fillText('!aggro !graze !survive !boss', rx + 24, 562);
    } else {
      for (let i = 0; i < Math.min(5, liveChatItems.length); i += 1) {
        const msg = liveChatItems[i];
        ctx.fillStyle = msg.platform === 'youtube' ? '#fda4af' : '#ddd6fe';
        ctx.font = '700 10.5px ui-monospace, Menlo, Consolas, monospace';
        const prefix = msg.platform === 'youtube' ? '[YT]' : '[TTV]';
        ctx.fillText(`${prefix} ${msg.user}: ${msg.text}`.slice(0, 36), rx + 14, 514 + i * 20);
      }
    }

    // Marathon Footer in Capture Panel
    ctx.fillStyle = '#060a16';
    ctx.fillRect(rx + 10, 646, rw - 20, 52);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.strokeRect(rx + 10, 646, rw - 20, 52);
    ctx.fillStyle = '#7dd3fc';
    ctx.font = '800 11px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText(
      `RUN #${Math.max(1, marathonStats.runNumber)} · BEST W${Math.max(marathonStats.bestWave, sim?.wave || 1)}`,
      rx + 20,
      664
    );
    ctx.fillStyle = '#fbbf24';
    ctx.fillText(
      `BEST ${formatScore(Math.max(marathonStats.bestScore, sim?.score || 0))} · ${(sim?.stateHash || '00000000').slice(0, 8)}`,
      rx + 20,
      682
    );

    ctx.restore();
  }

  function pickSupportedMediaMime() {
    if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
      return '';
    }
    // Prefer hardware-accelerated H.264 High Profile (enables zero-reencode 4K60 stream-copy!)
    const candidates = [
      'video/webm;codecs=avc1.640034,opus',
      'video/webm;codecs=avc1.640033,opus',
      'video/webm;codecs=h264,opus',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    for (let i = 0; i < candidates.length; i += 1) {
      if (MediaRecorder.isTypeSupported(candidates[i])) {
        return candidates[i];
      }
    }
    return '';
  }

  function resolveCaptureVideoBitsPerSecond() {
    if (Number.isFinite(captureVideoBpsParam) && captureVideoBpsParam >= 1_000_000) {
      return Math.min(80_000_000, Math.round(captureVideoBpsParam));
    }
    if (captureResolution.h >= 2160) return 20_000_000;
    if (captureResolution.h >= 1440) return 18_000_000;
    if (captureResolution.h >= 1080) return 10_000_000;
    return 5_500_000;
  }

  function stopBroadcastCapture(opts = {}) {
    if (!opts.keepReconnect) {
      captureWantActive = false;
    }
    if (captureReconnectTimer !== null) {
      window.clearTimeout(captureReconnectTimer);
      captureReconnectTimer = null;
    }
    captureActive = false;
    captureVideoTrack = null;
    if (captureMediaRecorder) {
      try {
        if (captureMediaRecorder.state !== 'inactive') {
          captureMediaRecorder.stop();
        }
      } catch {
        // Ignore stop failure
      }
      captureMediaRecorder = null;
    }
    if (captureMediaWs) {
      try {
        captureMediaWs.close();
      } catch {
        // Ignore close failure
      }
      captureMediaWs = null;
    }
    if (captureCombinedStream) {
      try {
        for (const t of captureCombinedStream.getVideoTracks()) {
          t.stop();
        }
      } catch {
        // Ignore stop error
      }
      captureCombinedStream = null;
    }
    return true;
  }

  function startBroadcastCapture(wsUrl) {
    const targetUrl =
      normalizeBridgeWsUrl(wsUrl) || mediaUrlParam || deriveMediaWsUrl(bridgeUrlParam);
    if (!targetUrl) {
      return { ok: false, error: 'Missing media WebSocket URL for broadcast capture.' };
    }
    if (typeof MediaRecorder === 'undefined') {
      return { ok: false, error: 'MediaRecorder API unavailable in this browser.' };
    }

    stopBroadcastCapture({ keepReconnect: true });
    captureWantActive = true;

    if (!captureCanvas) {
      captureCanvas = document.createElement('canvas');
      captureCanvas.width = captureResolution.w;
      captureCanvas.height = captureResolution.h;
      captureCtx = captureCanvas.getContext('2d', { alpha: false });
    } else if (captureCanvas.width !== captureResolution.w || captureCanvas.height !== captureResolution.h) {
      captureCanvas.width = captureResolution.w;
      captureCanvas.height = captureResolution.h;
    }

    handleResize();

    if (typeof audio.setLocalMonitorMuted === 'function') {
      audio.setLocalMonitorMuted(true);
    }
    audio.unlock();
    if (!settings.muted) {
      audio.resume();
    }

    // Draw initial frame immediately before calling captureStream(0) + manual requestFrame()
    captureActive = true;
    renderBroadcastCaptureComposite(activeSim || previewSim);

    const videoStream =
      typeof captureCanvas.captureStream === 'function'
        ? captureCanvas.captureStream(0)
        : canvas.captureStream(captureFps);
    const vTracks = videoStream.getVideoTracks();
    captureVideoTrack = vTracks[0] || null;
    if (captureVideoTrack && typeof captureVideoTrack.requestFrame === 'function') {
      captureVideoTrack.requestFrame();
    }

    const audioStream = typeof audio.getMediaStream === 'function' ? audio.getMediaStream() : null;
    const tracks = [...vTracks];
    if (audioStream && typeof audioStream.getAudioTracks === 'function') {
      tracks.push(...audioStream.getAudioTracks());
    }
    captureCombinedStream = new MediaStream(tracks);

    captureMimeType = pickSupportedMediaMime();
    captureTargetUrl = targetUrl;
    const inputCodec = /avc1|h264/i.test(captureMimeType) ? 'h264' : 'webm';
    const targetVideoBps = resolveCaptureVideoBitsPerSecond();

    sendBridgeMessage({
      type: 'media_init',
      codec: inputCodec,
      mimeType: captureMimeType || 'video/webm',
      width: captureCanvas.width,
      height: captureCanvas.height,
      fps: captureFps,
      videoBitsPerSecond: targetVideoBps,
    });

    try {
      const ws = new WebSocket(targetUrl);
      ws.binaryType = 'arraybuffer';
      captureMediaWs = ws;

      ws.addEventListener('open', () => {
        try {
          const recOpts = {
            videoBitsPerSecond: targetVideoBps,
            audioBitsPerSecond: 192_000,
          };
          if (captureMimeType) {
            recOpts.mimeType = captureMimeType;
          }
          captureMediaRecorder = new MediaRecorder(captureCombinedStream, recOpts);
        } catch {
          captureMediaRecorder = new MediaRecorder(captureCombinedStream);
        }

        const MAX_WS_BUFFERED_BYTES = 16 * 1024 * 1024;
        captureMediaRecorder.addEventListener('dataavailable', (ev) => {
          if (
            ev.data &&
            ev.data.size > 0 &&
            captureMediaWs &&
            captureMediaWs.readyState === WebSocket.OPEN
          ) {
            if (captureMediaWs.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
              captureDroppedBackpressure += 1;
              return;
            }
            try {
              captureMediaWs.send(ev.data);
            } catch {
              // Drop chunk cleanly on transient socket backpressure
            }
          }
        });

        captureMediaRecorder.start(250);
        pushTacticalFeed(
          `Capture LIVE: ${captureCanvas.width}×${captureCanvas.height}@${captureFps} (${inputCodec.toUpperCase()} ${(targetVideoBps / 1e6).toFixed(0)}M).`,
          'info',
        );
      });

      ws.addEventListener('close', () => {
        if (captureMediaWs === ws) {
          stopBroadcastCapture({ keepReconnect: true });
          if (captureWantActive) {
            captureReconnectTimer = window.setTimeout(() => {
              captureReconnectTimer = null;
              if (captureWantActive) {
                startBroadcastCapture(targetUrl);
              }
            }, 1500);
          }
        }
      });

      ws.addEventListener('error', () => {
        // Handled by close reconnect timer
      });
    } catch (err) {
      stopBroadcastCapture({ keepReconnect: false });
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to open capture WebSocket.',
      };
    }

    return {
      ok: true,
      active: captureActive,
      mimeType: captureMimeType || 'video/webm',
      wsUrl: captureTargetUrl,
      width: captureCanvas.width,
      height: captureCanvas.height,
    };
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
    replayHadError = false;
  }

  function showTitleScreen() {
    clearAIDraftTimers();
    clearBroadcastRestartTimer();
    closeAllDialogs();
    appPhase = 'title';
    pausedByInfoDialog = false;
    activeSim = null;
    recorder = null;
    lastAITelemetry = null;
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
    document.title = 'AETHER RIFT v2.0 — Gravity Bullet-Hell Arena';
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
    clearAIDraftTimers();
    clearBroadcastRestartTimer();
    closeAllDialogs();

    const mode = VALID_MODES.has(opts.mode) ? opts.mode : getSelectedMode();
    const difficulty = VALID_DIFFICULTIES.has(opts.difficulty)
      ? opts.difficulty
      : getSelectedDifficulty();
    const { seedUint32, label } = resolveRunSeed(mode, opts.seed);

    if (typeof opts.agentMode === 'boolean') {
      aiEnabled = opts.agentMode;
    } else if (!isBroadcastMode && opts.fromForm) {
      aiEnabled = getSelectedPilot() === 'ai';
    }

    if (!isBroadcastMode) {
      updateSettings({ difficulty, agentMode: aiEnabled });
    } else {
      syncAiButtonUI();
    }

    marathonStats.runNumber += 1;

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

    aiPilot.lastCommentaryTick = -999;
    aiPilot.lastComboMilestone = 0;
    aiPilot.lastLoopAnnounced = 1;
    aiPilot.lastDraftTick = -1;
    aiPilot.draftNonPickCountOnTick = 0;
    lastAITelemetry = null;
    lastAutoPostureTick = 0;
    aiPendingExternalDecision = null;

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

    inputController.setEnabled(!aiEnabled);
    if (!settings.muted) {
      audio.resume();
    }

    pushTacticalFeed(
      `RUN #${marathonStats.runNumber} DEPLOYED · ${formatModeLabel(mode)} · Seed ${label} (${aiEnabled ? 'AI PILOT' : 'HUMAN'}).`,
      'info'
    );
    sendBridgeMessage({
      type: 'event',
      eventType: 'run_start',
      runNumber: marathonStats.runNumber,
      seed: seedUint32,
      mode,
      difficulty,
    });

    document.title = `Wave 1 | AETHER RIFT v2.0`;
    announce(
      `Run started. ${formatModeLabel(mode)} mode, ${formatDifficultyLabel(difficulty)} difficulty, ${aiEnabled ? 'AI Dual-Brain Pilot' : 'Human Pilot'}, Wave 1.`
    );
    return getStateSummary();
  }

  function pauseGame() {
    if (appPhase !== 'playing' || !activeSim) return;
    appPhase = 'paused';
    inputController.setEnabled(false);
    audio.suspend();

    const summary = getSimulationSummary(activeSim);
    pauseWave.textContent = `Wave ${summary.wave} · Loop ${formatLoopRoman(summary.loopCount)}`;
    pauseScore.textContent = formatScore(summary.score);
    pauseSeed.textContent = currentRunConfig.seedLabel;
    pauseHash.textContent = summary.stateHash || '00000000';

    syncAiButtonUI();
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
    inputController.setEnabled(!aiEnabled);
    if (!settings.muted) {
      audio.resume();
    }
    syncHudActionAvailability();
    announce('Simulation resumed.');
  }

  // --- AI Draft & Anomaly Showcase Decision Orchestrator ---
  function highlightDraftDecision(decision) {
    if (!decision) return;
    if (appPhase === 'upgrade_draft' && dialogUpgrade.open) {
      const cards = upgradeCardsContainer.querySelectorAll('.upgrade-card');
      cards.forEach((card, idx) => {
        const match = (decision.kind === 'pick' || decision.kind === 'banish') && idx === decision.index;
        card.dataset.aiSelected = match ? 'true' : 'false';
      });
      if (upgradeAiBanner) {
        upgradeAiBanner.hidden = false;
        const actionTag =
          decision.kind === 'reroll'
            ? 'REROLL'
            : decision.kind === 'banish'
              ? `BANISH #${decision.index + 1}`
              : `LOCK #${decision.index + 1}`;
        upgradeAiBanner.textContent = `DUAL-BRAIN AI [${actionTag}] — ${decision.reason}`;
      }
    } else if (appPhase === 'anomaly_event' && dialogAnomaly.open) {
      const cards = anomalyChoicesContainer.querySelectorAll('.anomaly-card');
      cards.forEach((card, idx) => {
        card.dataset.aiSelected = idx === decision.index ? 'true' : 'false';
      });
      if (anomalyAiBanner) {
        anomalyAiBanner.hidden = false;
        anomalyAiBanner.textContent = `DUAL-BRAIN AI [PROTOCOL #${decision.index + 1}] — ${decision.reason}`;
      }
    }
  }

  function executePlannedAIDraftDecision(decision) {
    if (!aiEnabled || !activeSim || !decision) return;
    if (activeSim.status === 'anomaly_event') {
      const idx = Math.max(
        0,
        Math.min((activeSim.pendingAnomaly?.choices?.length || 1) - 1, Number(decision.index) || 0)
      );
      pushTacticalFeed(decision.reason, 'draft');
      triggerAnomalyChoice(idx);
      return;
    }
    if (activeSim.status === 'upgrade_draft') {
      pushTacticalFeed(decision.reason, 'draft');
      if (decision.kind === 'reroll' && (activeSim.player?.rerolls || 0) > 0) {
        triggerReroll();
        return;
      }
      if (decision.kind === 'banish' && (activeSim.player?.banishes || 0) > 0) {
        const bIdx = Math.max(
          0,
          Math.min((activeSim.pendingUpgrades?.length || 1) - 1, Number(decision.index) || 0)
        );
        if (triggerBanish(bIdx)) return;
      }
      const pIdx = Math.max(
        0,
        Math.min((activeSim.pendingUpgrades?.length || 1) - 1, Number(decision.index) || 0)
      );
      triggerUpgradeChoice(pIdx);
    }
  }

  function getEffectiveDraftWaitMs() {
    if (Number.isFinite(draftWaitMsParam) && draftWaitMsParam >= 800) {
      return Math.min(20000, Math.round(draftWaitMsParam));
    }
    if (isBroadcastMode && bridgeConnected) return AI_BROADCAST_DRAFT_WAIT_MS;
    return AI_DRAFT_COMMIT_MS;
  }

  function scheduleAIDraftTurn() {
    clearAIDraftTimers();
    if (!aiEnabled || !activeSim) return;
    if (activeSim.status !== 'upgrade_draft' && activeSim.status !== 'anomaly_event') return;

    aiPendingExternalDecision = null;
    const commitDelayMs = getEffectiveDraftWaitMs();
    aiDraftCommitDeadlineMs = Date.now() + commitDelayMs;

    if (!captureActive) {
      if (activeSim.status === 'upgrade_draft' && upgradeAiBanner) {
        upgradeAiBanner.hidden = false;
        upgradeAiBanner.textContent = 'DUAL-BRAIN AI — Evaluating 3-tier synergies & viewer votes…';
      } else if (activeSim.status === 'anomaly_event' && anomalyAiBanner) {
        anomalyAiBanner.hidden = false;
        anomalyAiBanner.textContent = 'DUAL-BRAIN AI — Analyzing anomaly risk/reward matrix…';
      }
    }

    sendBridgeMessage({
      type: 'draft_request',
      status: activeSim.status,
      tick: activeSim.tick,
      wave: activeSim.wave,
      commitDelayMs,
      pendingUpgrades: activeSim.pendingUpgrades || [],
      pendingAnomaly: activeSim.pendingAnomaly
        ? {
            id: activeSim.pendingAnomaly.id,
            title: activeSim.pendingAnomaly.title,
            transmission: activeSim.pendingAnomaly.transmission,
            choices: activeSim.pendingAnomaly.choices.map((c) => ({
              id: c.id,
              label: c.label,
              effectSummary: c.effectSummary,
              riskTag: c.riskTag,
            })),
          }
        : null,
      snapshot: getBroadcastSnapshot(),
    });

    aiDraftPreviewTimer = window.setTimeout(() => {
      aiDraftPreviewTimer = null;
      if (!aiEnabled || !activeSim) return;
      if (activeSim.status !== 'upgrade_draft' && activeSim.status !== 'anomaly_event') return;
      const decision = aiPendingExternalDecision || decideAIDraftAction(activeSim, aiPilot);
      aiPlannedDraftDecision = decision;
      highlightDraftDecision(decision);
    }, AI_DRAFT_PREVIEW_MS);

    aiDraftCommitTimer = window.setTimeout(() => {
      aiDraftCommitTimer = null;
      aiDraftCommitDeadlineMs = 0;
      if (!aiEnabled || !activeSim) return;
      if (activeSim.status !== 'upgrade_draft' && activeSim.status !== 'anomaly_event') return;
      const finalDecision =
        aiPendingExternalDecision || aiPlannedDraftDecision || decideAIDraftAction(activeSim, aiPilot);
      aiPendingExternalDecision = null;
      aiPlannedDraftDecision = null;
      executePlannedAIDraftDecision(finalDecision);
    }, commitDelayMs);
  }

  // --- Upgraded 3-Tier Draft Modal (Reroll + Per-Card Banish) ---
  function renderUpgradeDraftCards() {
    if (!activeSim || activeSim.status !== 'upgrade_draft') return;

    const p = activeSim.player || {};
    const rerolls = Math.max(0, Math.floor(p.rerolls ?? 0));
    const banishes = Math.max(0, Math.floor(p.banishes ?? 0));

    upgradeWaveBadge.textContent = `WAVE ${activeSim.wave} · ${activeSim.biome?.name || 'RIFT'}`;
    draftRerollCount.textContent = String(rerolls);
    btnDraftReroll.disabled = rerolls <= 0;
    draftBanishStatus.textContent = `Banishes: ${banishes}`;

    upgradeCardsContainer.replaceChildren();
    focusedDraftIndex = 0;

    const choices = Array.isArray(activeSim.pendingUpgrades) ? activeSim.pendingUpgrades : [];
    choices.forEach((upg, index) => {
      const slot = document.createElement('div');
      slot.className = 'upgrade-slot';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'upgrade-card';
      btn.dataset.upgradeIndex = String(index);
      btn.dataset.tier = String(upg.tier || 1);
      btn.dataset.rarity = String(upg.rarity || 'COMMON');
      if (index === 0) {
        btn.autofocus = true;
      }

      const topRow = document.createElement('div');
      topRow.className = 'upgrade-card-top';

      const keyBadge = document.createElement('span');
      keyBadge.className = 'upgrade-key';
      keyBadge.textContent = String(index + 1);

      const rarityBadge = document.createElement('span');
      rarityBadge.className = 'upgrade-rarity-badge';
      rarityBadge.dataset.rarity = String(upg.rarity || 'COMMON');
      rarityBadge.textContent = formatUpgradeRarityLabel(upg);

      topRow.append(keyBadge, rarityBadge);

      const nameEl = document.createElement('span');
      nameEl.className = 'upgrade-name';
      nameEl.textContent = String(upg.name || `Upgrade ${index + 1}`);

      const descEl = document.createElement('span');
      descEl.className = 'upgrade-desc';
      descEl.textContent = String(upg.description || '');

      btn.append(topRow, nameEl, descEl);

      const hint = getUpgradeHintText(upg);
      if (hint) {
        const hintEl = document.createElement('span');
        hintEl.className = 'upgrade-hint';
        if (hint.isRisk) hintEl.dataset.risk = 'true';
        hintEl.textContent = hint.text;
        btn.appendChild(hintEl);
      }

      const footRow = document.createElement('div');
      footRow.className = 'upgrade-card-foot';

      const tagEl = document.createElement('span');
      tagEl.className = 'upgrade-tag';
      tagEl.textContent = String(upg.tag || 'MODULE');

      const stacksEl = document.createElement('span');
      stacksEl.className = 'upgrade-stacks';
      stacksEl.textContent = formatUpgradeStackLabel(upg, p.upgrades);

      footRow.append(tagEl, stacksEl);
      btn.appendChild(footRow);

      btn.addEventListener('focus', () => {
        focusedDraftIndex = index;
      });
      btn.addEventListener('click', () => {
        triggerUpgradeChoice(index);
      });

      const isInfiniteAsc =
        upg.tier === 3 || upg.isInfinite || upg.maxStacks === Infinity;
      const banishBtn = document.createElement('button');
      banishBtn.type = 'button';
      banishBtn.className = 'btn-banish';
      banishBtn.dataset.banishIndex = String(index);
      banishBtn.disabled = banishes <= 0 || isInfiniteAsc;
      if (isInfiniteAsc) {
        banishBtn.textContent = 'Ascension Locked';
        banishBtn.title = 'Ascensions cannot be banished';
        banishBtn.setAttribute('aria-label', `${upg.name || `Card ${index + 1}`}: Ascensions cannot be banished`);
      } else {
        banishBtn.textContent = banishes > 0 ? `Banish Card (${banishes})` : 'No Banishes Left';
        banishBtn.setAttribute('aria-label', `Banish ${upg.name || `card ${index + 1}`} (${banishes} remaining)`);
      }
      banishBtn.addEventListener('click', () => {
        triggerBanish(index);
      });

      slot.append(btn, banishBtn);
      upgradeCardsContainer.appendChild(slot);
    });
  }

  function openUpgradeDraft() {
    if (!activeSim || activeSim.status !== 'upgrade_draft') return;
    appPhase = 'upgrade_draft';
    inputController.setEnabled(false);
    syncHudActionAvailability();

    if (!isCaptureMode) {
      if (upgradeAiBanner) {
        upgradeAiBanner.hidden = !aiEnabled;
      }
      renderUpgradeDraftCards();
    }

    const choices = Array.isArray(activeSim.pendingUpgrades) ? activeSim.pendingUpgrades : [];
    announce(`Wave ${activeSim.wave} cleared. Choose one of ${choices.length} tactical upgrades, or press R to reroll.`);

    if (!isCaptureMode && !dialogUpgrade.open) {
      dialogUpgrade.showModal();
    }

    if (aiEnabled) {
      scheduleAIDraftTurn();
    }
  }

  function triggerReroll() {
    if (
      appPhase !== 'upgrade_draft' ||
      !activeSim ||
      activeSim.status !== 'upgrade_draft' ||
      !recorder
    ) {
      return false;
    }

    const tickBefore = activeSim.tick;
    const rerollEvents = [];
    const ok = rerollUpgradeDraft(activeSim, rerollEvents);
    if (!ok) return false;
    clearAIDraftTimers();

    recorder.recordDraftAction(tickBefore, DRAFT_ACTION_KINDS.REROLL, 0);

    if (rerollEvents.length > 0) {
      audio.processEvents(rerollEvents, activeSim);
      pendingEvents.push(...rerollEvents);
    }

    renderUpgradeDraftCards();
    announce(`Draft rerolled. ${activeSim.player?.rerolls ?? 0} rerolls remaining.`);

    if (aiEnabled) {
      scheduleAIDraftTurn();
    }
    return true;
  }

  function triggerBanish(choiceIndex) {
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

    const removedName = choices[idx]?.name || `Card ${idx + 1}`;
    const tickBefore = activeSim.tick;
    const banishEvents = [];
    const ok = banishUpgradeChoice(activeSim, idx, banishEvents);
    if (!ok) return false;
    clearAIDraftTimers();

    recorder.recordDraftAction(tickBefore, DRAFT_ACTION_KINDS.BANISH, idx);

    if (banishEvents.length > 0) {
      audio.processEvents(banishEvents, activeSim);
      pendingEvents.push(...banishEvents);
    }

    renderUpgradeDraftCards();
    announce(`${removedName} banished from pool. ${activeSim.player?.banishes ?? 0} banishes remaining.`);

    if (aiEnabled) {
      scheduleAIDraftTurn();
    }
    return true;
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
    clearAIDraftTimers();

    recorder.recordDraftAction(tickBefore, DRAFT_ACTION_KINDS.PICK, idx);

    if (upgradeEvents.length > 0) {
      audio.processEvents(upgradeEvents, activeSim);
      syncLoreUnlocksFromSim(activeSim, upgradeEvents);
      pendingEvents.push(...upgradeEvents);
    }

    if (dialogUpgrade.open) {
      dialogUpgrade.returnValue = 'picked';
      dialogUpgrade.close('picked');
    }

    if (chosen?.tier === 2) {
      pushTacticalFeed(`OVERCLOCK SYNERGY AWAKENED: ${chosen.name}!`, 'synergy');
      sendBridgeMessage({ type: 'event', eventType: 'synergy_unlock', id: chosen.id, name: chosen.name });
    } else if (chosen?.tier === 4) {
      pushTacticalFeed(`VOID PACT SEALED: ${chosen.name}!`, 'boss');
    }
    sendBridgeMessage({ type: 'draft_resolved', id: chosen?.id || null, index: idx });

    appPhase = 'playing';
    accumulator = 0;
    lastFrameTime = performance.now();
    inputController.setEnabled(!aiEnabled);
    syncHud(activeSim);
    syncHudActionAvailability();
    document.title = `Wave ${activeSim.wave} | AETHER RIFT v2.0`;
    announce(`${chosen?.name || 'Upgrade'} installed. Wave ${activeSim.wave} engaged.`);
    return true;
  }

  // --- Sector Anomaly Modal ---
  function openAnomalyDialog() {
    if (!activeSim || activeSim.status !== 'anomaly_event' || !activeSim.pendingAnomaly) return;
    appPhase = 'anomaly_event';
    inputController.setEnabled(false);
    syncHudActionAvailability();

    const anomaly = activeSim.pendingAnomaly;
    anomalyTitle.textContent = anomaly.title || 'Sector Anomaly Detected';
    anomalyWaveBadge.textContent = `WAVE ${activeSim.wave} ANOMALY`;
    const spk = anomaly.speaker || { id: 'ORACLE', title: 'RIFT TELEMETRY', color: '#b56bff' };
    anomalySpeaker.textContent = `${spk.id} · ${spk.title}`;
    anomalyText.textContent = anomaly.transmission || '';

    if (anomalyAiBanner) {
      anomalyAiBanner.hidden = !aiEnabled;
    }

    anomalyChoicesContainer.replaceChildren();
    const choices = Array.isArray(anomaly.choices) ? anomaly.choices : [];
    choices.forEach((choice, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'anomaly-card';
      btn.dataset.anomalyIndex = String(index);
      if (index === 0) btn.autofocus = true;

      const topRow = document.createElement('div');
      topRow.className = 'upgrade-card-top';

      const keyBadge = document.createElement('span');
      keyBadge.className = 'upgrade-key';
      keyBadge.textContent = String(index + 1);

      const riskTag = document.createElement('span');
      riskTag.className = 'anomaly-risk-tag';
      riskTag.textContent = String(choice.riskTag || 'PROTOCOL');

      topRow.append(keyBadge, riskTag);

      const titleEl = document.createElement('span');
      titleEl.className = 'anomaly-card-title';
      titleEl.textContent = String(choice.label || `Option ${index + 1}`);

      const effectEl = document.createElement('span');
      effectEl.className = 'anomaly-card-effect';
      effectEl.textContent = String(choice.effectSummary || '');

      btn.append(topRow, titleEl, effectEl);
      btn.addEventListener('click', () => {
        triggerAnomalyChoice(index);
      });

      anomalyChoicesContainer.appendChild(btn);
    });

    announce(`Sector anomaly: ${anomaly.title}. Press 1 or 2 to commit.`);

    if (!isCaptureMode && !dialogAnomaly.open) {
      dialogAnomaly.showModal();
    }

    if (aiEnabled) {
      scheduleAIDraftTurn();
    }
  }

  function triggerAnomalyChoice(choiceIndex) {
    if (
      appPhase !== 'anomaly_event' ||
      !activeSim ||
      activeSim.status !== 'anomaly_event' ||
      !recorder
    ) {
      return false;
    }

    const idx = Number(choiceIndex);
    const choices = activeSim.pendingAnomaly?.choices || [];
    if (!Number.isInteger(idx) || idx < 0 || idx >= choices.length) return false;

    const chosen = choices[idx];
    const tickBefore = activeSim.tick;
    const anomEvents = [];
    const ok = chooseAnomaly(activeSim, idx, anomEvents);
    if (!ok) return false;
    clearAIDraftTimers();

    recorder.recordDraftAction(tickBefore, DRAFT_ACTION_KINDS.ANOMALY, idx);

    if (anomEvents.length > 0) {
      audio.processEvents(anomEvents, activeSim);
      syncLoreUnlocksFromSim(activeSim, anomEvents);
      pendingEvents.push(...anomEvents);
    }

    if (dialogAnomaly.open) {
      dialogAnomaly.returnValue = 'chosen';
      dialogAnomaly.close('chosen');
    }

    pushTacticalFeed(`ANOMALY RESOLVED: ${chosen?.label || `Option ${idx + 1}`}.`, 'draft');
    sendBridgeMessage({ type: 'anomaly_resolved', choiceId: chosen?.id || null, index: idx });
    syncHud(activeSim);

    if (activeSim.status === 'upgrade_draft') {
      openUpgradeDraft();
    } else if (activeSim.status === 'game_over') {
      handleGameOver();
    } else {
      appPhase = 'playing';
      accumulator = 0;
      lastFrameTime = performance.now();
      inputController.setEnabled(!aiEnabled);
      syncHudActionAvailability();
    }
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
    clearAIDraftTimers();
    appPhase = 'game_over';
    inputController.setEnabled(false);
    syncHudActionAvailability();

    const summary = getSimulationSummary(activeSim);
    syncLoreUnlocksFromSim(activeSim, []);

    // Skip heavyweight synchronous replay encoding in headless broadcast capture to avoid 4K frame drops / WS 1009
    const encodedReplay = isCaptureMode ? '' : encodeCurrentRecorder();
    lastReplayCode = encodedReplay || null;
    lastRunStateHash = encodedReplay ? summary.stateHash : null;

    marathonStats.bestWave = Math.max(marathonStats.bestWave, summary.wave || 1);
    marathonStats.bestScore = Math.max(marathonStats.bestScore, Math.floor(summary.score || 0));
    marathonStats.lastHash = String(summary.stateHash || '00000000');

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

    // Never push > 64 KiB replay blobs over /control WS (prevents WS 1009 frame-size disconnects on long runs)
    const safeBridgeReplay =
      typeof encodedReplay === 'string' && encodedReplay.length <= 65536 ? encodedReplay : '';
    sendBridgeMessage({
      type: 'event',
      eventType: 'game_over',
      runNumber: marathonStats.runNumber,
      summary,
      replayCode: safeBridgeReplay,
    });

    pushTacticalFeed(
      `RUN #${marathonStats.runNumber} COMPLETE: ${formatScore(summary.score)} pts · W${summary.wave} · #${summary.stateHash}`,
      'boss'
    );

    // Zero-Downtime Auto-Restart in Broadcast Studio Mode!
    if (isBroadcastMode) {
      closeAllDialogs();
      clearBroadcastRestartTimer();
      broadcastRestartRemaining = BROADCAST_RESTART_SECONDS;
      if (bcGoRun) bcGoRun.textContent = `RUN #${marathonStats.runNumber}`;
      if (bcGoScore) bcGoScore.textContent = formatScore(summary.score);
      if (bcGoWave) bcGoWave.textContent = `W${summary.wave} · L${summary.loopCount || 1}`;
      if (bcGoKills) bcGoKills.textContent = formatScore(summary.kills);
      if (bcGoHash) bcGoHash.textContent = String(summary.stateHash || '00000000');
      if (bcGoCountdown) {
        bcGoCountdown.textContent = `AUTO-DEPLOYING NEXT RUN IN ${broadcastRestartRemaining}s…`;
      }
      if (broadcastGameOverBanner) {
        broadcastGameOverBanner.hidden = false;
      }

      document.title = `Run #${marathonStats.runNumber} Complete | AETHER RIFT LIVE`;
      broadcastRestartInterval = window.setInterval(() => {
        broadcastRestartRemaining -= 1;
        if (broadcastRestartRemaining <= 0) {
          clearBroadcastRestartTimer();
          startRun({
            mode: 'arcade',
            difficulty: currentRunConfig.difficulty,
            agentMode: true,
          });
        } else if (bcGoCountdown) {
          bcGoCountdown.textContent = `AUTO-DEPLOYING NEXT RUN IN ${broadcastRestartRemaining}s…`;
        }
      }, 1000);
      return;
    }

    goScore.textContent = formatScore(summary.score);
    goWave.textContent = `Wave ${summary.wave} · Loop ${formatLoopRoman(summary.loopCount)}`;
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

    document.title = `Run Complete (${formatScore(summary.score)}) | AETHER RIFT v2.0`;
    announce(
      `Game over. Final score ${formatScore(summary.score)}, reached Wave ${summary.wave}, deterministic hash ${summary.stateHash}.`
    );

    if (!dialogGameOver.open) {
      dialogGameOver.showModal();
    }
  }

  // --- Replay Verification & Live Ghost Playback (AR2. + AR1.) ---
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
      verified = verifyReplay(trimmed, replayEngineApi);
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
    clearAIDraftTimers();
    clearBroadcastRestartTimer();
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
    replayHadError = false;
    pausedByInfoDialog = false;
    pendingEvents.length = 0;
    lastAITelemetry = null;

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

    document.title = `Ghost Replay | AETHER RIFT v2.0`;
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
    const fmtTag = result.decoded?.version === 1 ? 'AR1' : 'AR2';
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
        : result.error || 'Replay decoded, but deterministic simulation flagged an error or divergence.';
    } else if (result.expectedHash) {
      rvMessage.textContent = `Deterministic ${fmtTag} headless simulation matched the original run state hash.`;
    } else {
      rvMessage.textContent =
        `External ${fmtTag} checksum and deterministic headless simulation validated cleanly.`;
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

  // --- Info Dialog Helpers ---
  function openModalByName(nameOrId) {
    const normalized = String(nameOrId || '').replace(/^dialog-/, '');
    const map = {
      pause: dialogPause,
      upgrade: dialogUpgrade,
      anomaly: dialogAnomaly,
      codex: dialogCodex,
      gameover: dialogGameOver,
      replay: dialogReplay,
      leaderboard: dialogLeaderboard,
      help: dialogHelp,
    };
    const target = map[normalized];
    if (!target) return false;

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

    if (target === dialogAnomaly) {
      if (appPhase !== 'anomaly_event' || activeSim?.status !== 'anomaly_event') {
        return false;
      }
      openAnomalyDialog();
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
    } else if (target === dialogCodex) {
      renderLoreCodex();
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
      inputController.setEnabled(!aiEnabled);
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

  function getSelectedPilot() {
    const checked = launchForm.querySelector('input[name="run-pilot"]:checked');
    return checked ? checked.value : 'human';
  }

  launchForm.addEventListener('change', (e) => {
    if (e.target && e.target.name === 'run-mode') {
      const mode = getSelectedMode();
      customSeedRow.hidden = mode !== 'custom';
      if (mode === 'custom') {
        customSeedInput.focus();
      }
    } else if (e.target && e.target.name === 'run-pilot') {
      setAIPilot(getSelectedPilot() === 'ai');
    }
  });

  launchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    startRun({
      mode: getSelectedMode(),
      difficulty: getSelectedDifficulty(),
      fromForm: true,
    });
  });

  btnToggleAi.addEventListener('click', () => {
    audio.unlock();
    setAIPilot(!aiEnabled);
  });

  btnOpenCodex.addEventListener('click', () => openModalByName('codex'));
  btnStartCodex.addEventListener('click', () => openModalByName('codex'));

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

  btnDraftReroll.addEventListener('click', () => {
    triggerReroll();
  });

  for (const filterBtn of codexFilterBtns) {
    filterBtn.addEventListener('click', () => {
      codexCategoryFilter = filterBtn.dataset.codexFilter || 'ALL';
      for (const b of codexFilterBtns) {
        b.setAttribute('aria-pressed', b === filterBtn ? 'true' : 'false');
      }
      renderLoreCodex();
    });
  }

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

  if (settingAgentMode) {
    settingAgentMode.addEventListener('change', () => {
      setAIPilot(settingAgentMode.checked);
    });
  }

  if (settingAiOverlay) {
    settingAiOverlay.addEventListener('change', () => {
      updateSettings({ aiOverlay: settingAiOverlay.checked });
    });
  }

  if (settingAiPosture) {
    settingAiPosture.addEventListener('change', () => {
      setAIPosture(settingAiPosture.value, '', 20000);
    });
  }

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

  dialogUpgrade.addEventListener('cancel', (e) => {
    if (activeSim?.status === 'upgrade_draft') {
      e.preventDefault();
    }
  });

  dialogUpgrade.addEventListener('close', () => {
    dialogUpgrade.returnValue = '';
  });

  dialogAnomaly.addEventListener('cancel', (e) => {
    if (activeSim?.status === 'anomaly_event') {
      e.preventDefault();
    }
  });

  dialogAnomaly.addEventListener('close', () => {
    dialogAnomaly.returnValue = '';
  });

  dialogCodex.addEventListener('close', () => {
    dialogCodex.returnValue = '';
    resumeIfPausedByInfoDialog();
  });

  // Keyboard shortcuts for Upgrade Draft (1/2/3 pick, R reroll, B banish) & Anomaly (1/2)
  window.addEventListener('keydown', (e) => {
    if (dialogUpgrade.open && activeSim?.status === 'upgrade_draft') {
      if (e.key === '1' || e.key === '2' || e.key === '3') {
        e.preventDefault();
        triggerUpgradeChoice(Number(e.key) - 1);
      } else if ((e.key === 'r' || e.key === 'R') && !e.repeat) {
        e.preventDefault();
        triggerReroll();
      } else if ((e.key === 'b' || e.key === 'B') && !e.repeat) {
        e.preventDefault();
        triggerBanish(focusedDraftIndex);
      }
      return;
    }

    if (dialogAnomaly.open && activeSim?.status === 'anomaly_event') {
      if (e.key === '1' || e.key === '2') {
        e.preventDefault();
        triggerAnomalyChoice(Number(e.key) - 1);
      }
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
      ? 'AR2 replay code copied to clipboard.'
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

  // --- Visibility Auto-Pause (disabled during Broadcast/Capture for 24/7 headless streaming!) ---
  document.addEventListener('visibilitychange', () => {
    if (isBroadcastMode || isCaptureMode) {
      lastFrameTime = performance.now();
      return;
    }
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

  // --- Event Announcements & Tactical Feed during Live Play ---
  function announceNotableEvents(events, sim) {
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev || !ev.type) continue;

      if (ev.type === 'boss_spawn') {
        const bName = sim.boss?.name || ev.name || 'APEX ENTITY';
        announce(`Warning: ${bName} has entered the arena.`);
        pushTacticalFeed(`APEX BREACH: ${bName} deployed!`, 'boss');
        sendBridgeMessage({ type: 'event', eventType: 'boss_spawn', name: bName, wave: sim.wave });
      } else if (ev.type === 'boss_phase') {
        announce(`Boss entered Phase ${ev.value || sim.boss?.phase || 2}.`);
      } else if (ev.type === 'boss_kill') {
        const bName = ev.name || sim.biome?.bossName || 'Apex Boss';
        announce(`${bName} destroyed.`);
        sendBridgeMessage({ type: 'event', eventType: 'boss_kill', name: bName, wave: sim.wave });
      } else if (ev.type === 'biome_shift') {
        const bName = sim.biome?.name || ev.name || 'NEW SECTOR';
        pushTacticalFeed(`SECTOR JUMP: ${bName} (Loop ${formatLoopRoman(sim.loopCount)}).`, 'info');
        sendBridgeMessage({
          type: 'event',
          eventType: 'biome_shift',
          biome: bName,
          loopCount: sim.loopCount,
          wave: sim.wave,
        });
      } else if (ev.type === 'wave_start' && sim.wave > 1) {
        document.title = `Wave ${sim.wave} | AETHER RIFT v2.0`;
      }
    }

    if (aiEnabled) {
      const callout = generateLiveCommentary(events, sim, aiPilot);
      if (callout) {
        pushTacticalFeed(callout, 'info');
      }
    }
  }

  // --- Main Fixed-Timestep Simulation & Render Step ---
  const frameEvents = [];
  const tickEvents = [];

  function tickAndRender(now) {
    lastTickLoopWallMs = now;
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
        let input;
        if (aiEnabled) {
          const aiFrame = computeAIInput(activeSim, aiPilot);
          lastAITelemetry = aiFrame.telemetry;
          input = aiFrame;

          // Autonomous Brain-2 posture adaptation when no external bridge/user override is locked
          if (
            activeSim.tick - lastAutoPostureTick >= 90 &&
            Date.now() >= externalPostureLockUntil &&
            aiFrame.telemetry?.desiredPosture &&
            aiFrame.telemetry.desiredPosture !== aiPilot.posture
          ) {
            lastAutoPostureTick = activeSim.tick;
            setPilotPosture(aiPilot, aiFrame.telemetry.desiredPosture);
            syncAiButtonUI();
          }
        } else {
          input = inputController.sampleInput(activeSim.player.x, activeSim.player.y);
        }

        if (recorder && (!isBroadcastMode || activeSim.tick < MAX_BROADCAST_REPLAY_TICKS)) {
          recorder.recordTick(input);
        }

        tickEvents.length = 0;
        stepSimulation(activeSim, input, tickEvents);
        for (let i = 0; i < tickEvents.length; i += 1) {
          frameEvents.push(tickEvents[i]);
        }

        accumulator -= FIXED_DT;
        ticksRan += 1;
      }

      if (ticksRan >= MAX_STEPS_PER_FRAME && accumulator > FIXED_DT) {
        accumulator = FIXED_DT;
      }

      simStepMs = performance.now() - tSimStart;

      if (frameEvents.length > 0) {
        audio.processEvents(frameEvents, activeSim);
        syncLoreUnlocksFromSim(activeSim, frameEvents);
        announceNotableEvents(frameEvents, activeSim);
      }
      audio.updateAmbience(activeSim);

      if (activeSim.status === 'anomaly_event') {
        openAnomalyDialog();
      } else if (activeSim.status === 'upgrade_draft') {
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
        const stepRes = stepReplayTick(activeSim, replayPlayer, replayEngineApi, {
          eventsOut: tickEvents,
        });
        for (let i = 0; i < tickEvents.length; i += 1) {
          frameEvents.push(tickEvents[i]);
        }
        if (!stepRes.ok) {
          replayHadError = true;
          finishReplayPlayback();
          break;
        }
        if (stepRes.stepped) {
          replayFrameIndex = activeSim.tick;
        }
        if (stepRes.finished || !stepRes.stepped || activeSim.status === 'game_over') {
          finishReplayPlayback();
          break;
        }

        accumulator -= FIXED_DT;
        ticksRan += 1;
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
      aiTelemetry: isAIOverlayActive() ? lastAITelemetry : null,
      showAiOverlay: isAIOverlayActive(),
      aiOverlay: isAIOverlayActive(),
      isBroadcast: isBroadcastMode,
    });
    perfStats.renderMs = Number((performance.now() - tRenderStart).toFixed(2));

    if (captureActive) {
      renderBroadcastCaptureComposite(renderSim);
      if (captureVideoTrack && typeof captureVideoTrack.requestFrame === 'function') {
        captureVideoTrack.requestFrame();
      }
    } else {
      syncHud(renderSim);
    }

    // Send 4 Hz telemetry snapshots over local broadcast bridge when connected
    if (bridgeConnected && now - lastBridgeSnapshotMs >= 250) {
      lastBridgeSnapshotMs = now;
      sendBridgeMessage({
        type: 'snapshot',
        snapshot: getBroadcastSnapshot(),
      });
    }
  }

  function frameLoop(now) {
    if (!isCaptureMode) {
      tickAndRender(now);
      requestAnimationFrame(frameLoop);
    }
  }

  // Drift-corrected true 60.000 FPS headless pacer when ?capture=1 (eliminates 30fps rAF throttle & FFmpeg dup frames!)
  if (isCaptureMode) {
    const frameIntervalMs = 1000 / captureFps;
    let nextFrameAt = performance.now();
    const runHeadlessPacer = () => {
      const now = performance.now();
      tickAndRender(now);
      nextFrameAt += frameIntervalMs;
      if (nextFrameAt < now - frameIntervalMs * 2) {
        nextFrameAt = now + frameIntervalMs;
      }
      const delay = Math.max(1, Math.round(nextFrameAt - performance.now()));
      window.setTimeout(runHeadlessPacer, delay);
    };
    window.setTimeout(runHeadlessPacer, Math.round(frameIntervalMs));
  } else if (isBroadcastMode) {
    // Non-capture OBS Browser Source watchdog (16ms cadence instead of 32ms!)
    window.setInterval(() => {
      const now = performance.now();
      if (now - lastTickLoopWallMs >= 16) {
        tickAndRender(now);
      }
    }, 16);
  }

  // --- E2E & Broadcast Public API ---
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
        aegisShield: 0,
        rerolls: 0,
        banishes: 0,
        biomeIndex: 0,
        biomeId: 'accretion_rim',
        biomeName: 'ACCRETION RIM',
        loopCount: 1,
        synergies: [],
        pacts: [],
        ascensionLevel: 0,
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
      aiEnabled,
      aiPosture: aiPilot.posture,
      broadcastMode: isBroadcastMode,
      unlockedLoreCount: unlockedLoreSet.size,
      captureActive,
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
    triggerReroll,
    triggerBanish,
    triggerAnomalyChoice,
    openDialog: openModalByName,
    setAIPilot,
    setAIPosture,
    getAITelemetry,
    getBroadcastSnapshot,
    pushExternalDecision,
    pushChatOverlay,
    startBroadcastCapture,
    stopBroadcastCapture,
    getAudioStream: () => (typeof audio.getMediaStream === 'function' ? audio.getMediaStream() : null),
  };

  // --- PWA Service Worker Registration (skipped in Broadcast/Capture mode to prevent stale cache) ---
  if (!isBroadcastMode && !isCaptureMode && 'serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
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
  renderBroadcastFeed();
  renderBroadcastChat();

  if (bridgeUrlParam) {
    connectBroadcastBridge(bridgeUrlParam);
  }

  if (isBroadcastMode) {
    document.body.dataset.broadcast = 'true';
    broadcastSidebar.hidden = false;
    aiEnabled = true;
    syncAiButtonUI();
    handleResize();
    audio.unlock();
    startRun({
      mode: currentRunConfig.mode,
      difficulty: currentRunConfig.difficulty,
      seed: urlSeedParam || undefined,
      agentMode: true,
    });
    if (isCaptureMode && (mediaUrlParam || bridgeUrlParam) && !captureActive) {
      startBroadcastCapture(mediaUrlParam || deriveMediaWsUrl(bridgeUrlParam));
    }
  } else {
    showTitleScreen();
    if (urlAgentMode) {
      setAIPilot(true);
    }
  }

  requestAnimationFrame(frameLoop);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp, { once: true });
} else {
  initApp();
}
