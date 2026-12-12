/**
 * AETHER RIFT — Procedural Web Audio API Synthesizer & Adaptive Sound Engine
 *
 * 100% procedural synthesis with zero external audio assets or URLs.
 * Signal chain:
 *   [SFX Bus + Adaptive Dark-Synth Drone Bus]
 *     -> Master GainNode
 *     -> Master Low-Pass BiquadFilterNode (14000 Hz <-> 650 Hz in Chrono-Shift)
 *     -> DynamicsCompressorNode
 *     -> AudioContext.destination
 */

const ARENA_W = 1280;
const EPS_GAIN = 0.0001;
const MASTER_CUTOFF_NORMAL = 14000;
const MASTER_CUTOFF_CHRONO = 650;
const MASTER_Q_NORMAL = 0.7;
const MASTER_Q_CHRONO = 2.4;
const MAX_ACTIVE_VOICES = 28;
const MAX_PRIORITY_VOICES = 36;

/**
 * D minor pentatonic scale across 3 octaves (D4..D7) for musical combo chimes.
 * Harmonically locked to the D1/D2/A2 dark-synth drone.
 */
const GRAZE_PENTATONIC_HZ = [
  293.66, 349.23, 392.0, 440.0, 523.25,
  587.33, 698.46, 783.99, 880.0, 1046.5,
  1174.66, 1396.91, 1567.98, 1760.0, 2093.0, 2349.32,
];

/**
 * Per-sound rate-limiting cooldowns (milliseconds) to prevent audio clipping
 * or speaker fatigue when many collisions/grazes happen in the same tick.
 */
const SFX_COOLDOWNS_MS = Object.freeze({
  player_shoot: 42,
  player_graze: 35,
  player_dash: 55,
  player_hit: 60,
  enemy_hit: 48,
  enemy_kill: 38,
  shard_pickup: 32,
  laser_fire: 55,
  boss_pylon_break: 50,
  boss_spawn: 120,
  boss_phase: 120,
  boss_kill: 150,
  wave_clear: 120,
  wave_start: 120,
  upgrade_offer: 120,
  upgrade_pick: 60,
  chrono_start: 60,
  chrono_end: 60,
  well_spawn: 90,
  game_over: 200,
});

const HIGH_PRIORITY_EVENTS = new Set([
  'player_hit',
  'boss_spawn',
  'boss_phase',
  'boss_pylon_break',
  'boss_kill',
  'wave_clear',
  'upgrade_pick',
  'chrono_start',
  'chrono_end',
  'game_over',
]);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Lightweight local xorshift32 PRNG for procedural noise buffers and subtle
 * organic voice micro-variation (keeps synthesis deterministic & self-contained).
 */
function createLocalNoiseRng(seed = 0x9e3779b9) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function createNoiseBuffer(ctx, durationSec, lowpassAlpha = 1.0, seed = 0x51a7f3) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  const rand = createLocalNoiseRng(seed);
  let prev = 0;
  for (let i = 0; i < length; i++) {
    const white = rand() * 2 - 1;
    if (lowpassAlpha < 1.0) {
      prev += lowpassAlpha * (white - prev);
      data[i] = clamp(prev * 2.2, -1, 1);
    } else {
      data[i] = white;
    }
  }
  return buffer;
}

function createDistortionCurve(amount = 28, samples = 256) {
  const curve = new Float32Array(samples);
  const k = Math.max(1, amount);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Asymmetric soft-to-hard saturation for crunchy arcade impact
    const shaped = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
    curve[i] = clamp(shaped + 0.08 * x * x, -1, 1);
  }
  return curve;
}

function safeCallPromise(maybePromise) {
  if (maybePromise && typeof maybePromise.catch === 'function') {
    maybePromise.catch(() => {});
  }
}

function safeDisconnect(node) {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    // Node may already be disconnected or context closed.
  }
}

function safeStop(node) {
  if (!node) return;
  try {
    node.stop();
  } catch {
    // Source may already have stopped.
  }
}

/**
 * Creates the procedural Web Audio API sound engine for AETHER RIFT.
 * Safe in headless/Node/restricted environments where AudioContext is absent or blocked.
 */
export function createAudioEngine() {
  let ctx = null;
  let masterGain = null;
  let masterFilter = null;
  let compressor = null;
  let sfxBusGain = null;
  let droneBusGain = null;

  // Adaptive dark-synth pulse drone nodes
  let droneSubOsc = null;
  let droneMainOsc = null;
  let droneFifthOsc = null;
  let droneBossOsc = null;
  let droneBossGain = null;
  let droneFilter = null;
  let dronePulseGain = null;
  let droneLfo = null;
  let lfoFilterDepth = null;
  let lfoAmpDepth = null;
  let droneAuxNodes = [];

  // Shared procedural buffers & distortion curve
  let whiteNoiseBuffer = null;
  let darkNoiseBuffer = null;
  let crunchCurve = null;

  // State
  let muted = false;
  let volume = 0.65;
  let suspended = false;
  let disposed = false;
  let activeVoices = 0;
  let lastChronoActive = false;
  let lastShardPickupTime = -10;
  let shardStreak = 0;

  // Cached parameter targets to avoid spamming identical AudioParam events at 60 FPS
  let lastMasterCutoff = MASTER_CUTOFF_NORMAL;
  let lastMasterQ = MASTER_Q_NORMAL;
  let lastDroneGain = 0;
  let lastDroneCutoff = 160;
  let lastDroneQ = 1.6;
  let lastLfoRate = 1.65;
  let lastLfoFilterDepth = 60;
  let lastLfoAmpDepth = 0.18;
  let lastBossMix = 0;

  const lastPlayedMs = new Map();
  const microRng = createLocalNoiseRng(0xa37e51f7);

  function getAudioContextCtor() {
    if (typeof globalThis === 'undefined') return null;
    return globalThis.AudioContext || globalThis.webkitAudioContext || null;
  }

  function maxSafeFreq() {
    const sr = ctx && Number.isFinite(ctx.sampleRate) ? ctx.sampleRate : 44100;
    return Math.min(20000, sr * 0.46);
  }

  function safeFreq(hz) {
    return clamp(hz, 20, maxSafeFreq());
  }

  function applyMasterGainSmooth(tau = 0.02) {
    if (!ctx || !masterGain || disposed) return;
    const now = ctx.currentTime;
    const target = muted || suspended ? 0 : volume;
    masterGain.gain.setTargetAtTime(target, now, tau);
  }

  function applyChronoFilter(chronoActive, immediate = false) {
    if (!ctx || !masterFilter || disposed) return;
    const targetCutoff = safeFreq(chronoActive ? MASTER_CUTOFF_CHRONO : MASTER_CUTOFF_NORMAL);
    const targetQ = chronoActive ? MASTER_Q_CHRONO : MASTER_Q_NORMAL;
    if (!immediate && Math.abs(targetCutoff - lastMasterCutoff) < 0.5 && Math.abs(targetQ - lastMasterQ) < 0.01) {
      return;
    }
    const now = ctx.currentTime;
    const tau = immediate ? 0.01 : chronoActive ? 0.045 : 0.085;
    masterFilter.frequency.setTargetAtTime(targetCutoff, now, tau);
    masterFilter.Q.setTargetAtTime(targetQ, now, tau);
    lastMasterCutoff = targetCutoff;
    lastMasterQ = targetQ;
    lastChronoActive = chronoActive;
  }

  function buildAudioGraph() {
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx || disposed) return false;

    try {
      ctx = new AudioCtx();
    } catch {
      ctx = null;
      return false;
    }

    const now = ctx.currentTime;

    // Master chain: Master Gain -> Master Low-Pass BiquadFilterNode -> DynamicsCompressor -> destination
    masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0, now);

    masterFilter = ctx.createBiquadFilter();
    masterFilter.type = 'lowpass';
    masterFilter.frequency.setValueAtTime(safeFreq(MASTER_CUTOFF_NORMAL), now);
    masterFilter.Q.setValueAtTime(MASTER_Q_NORMAL, now);
    lastMasterCutoff = safeFreq(MASTER_CUTOFF_NORMAL);
    lastMasterQ = MASTER_Q_NORMAL;

    compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, now);
    compressor.knee.setValueAtTime(18, now);
    compressor.ratio.setValueAtTime(8, now);
    compressor.attack.setValueAtTime(0.003, now);
    compressor.release.setValueAtTime(0.16, now);

    masterGain.connect(masterFilter);
    masterFilter.connect(compressor);
    compressor.connect(ctx.destination);

    // Sub-buses
    sfxBusGain = ctx.createGain();
    sfxBusGain.gain.setValueAtTime(0.92, now);
    sfxBusGain.connect(masterGain);

    droneBusGain = ctx.createGain();
    droneBusGain.gain.setValueAtTime(0, now);
    droneBusGain.connect(masterGain);

    // Shared noise buffers & waveshaper curve
    whiteNoiseBuffer = createNoiseBuffer(ctx, 1.4, 1.0, 0x51a7f3);
    darkNoiseBuffer = createNoiseBuffer(ctx, 1.6, 0.14, 0x9b4c21);
    crunchCurve = createDistortionCurve(34, 256);

    // Adaptive Dark-Synth Pulse Drone (100% Web Audio native nodes, zero setInterval timers)
    droneFilter = ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.setValueAtTime(160, now);
    droneFilter.Q.setValueAtTime(1.6, now);

    dronePulseGain = ctx.createGain();
    dronePulseGain.gain.setValueAtTime(0.62, now);

    droneFilter.connect(dronePulseGain);
    dronePulseGain.connect(droneBusGain);

    // Sub-bass sine (D1 = 36.71 Hz)
    droneSubOsc = ctx.createOscillator();
    droneSubOsc.type = 'sine';
    droneSubOsc.frequency.setValueAtTime(36.71, now);
    const subMix = ctx.createGain();
    subMix.gain.setValueAtTime(0.55, now);
    droneSubOsc.connect(subMix);
    subMix.connect(droneFilter);

    // Dark-synth sawtooth core (D2 = 73.42 Hz)
    droneMainOsc = ctx.createOscillator();
    droneMainOsc.type = 'sawtooth';
    droneMainOsc.frequency.setValueAtTime(73.42, now);
    const mainMix = ctx.createGain();
    mainMix.gain.setValueAtTime(0.28, now);
    droneMainOsc.connect(mainMix);
    mainMix.connect(droneFilter);

    // Warm slightly detuned fifth (A2 = 110 Hz, +4 cents)
    droneFifthOsc = ctx.createOscillator();
    droneFifthOsc.type = 'triangle';
    droneFifthOsc.frequency.setValueAtTime(110.0, now);
    droneFifthOsc.detune.setValueAtTime(4, now);
    const fifthMix = ctx.createGain();
    fifthMix.gain.setValueAtTime(0.18, now);
    droneFifthOsc.connect(fifthMix);
    fifthMix.connect(droneFilter);

    droneAuxNodes = [subMix, mainMix, fifthMix];

    // Boss tension harmonic layer (A1 = 55 Hz dark sawtooth detuned -8 cents)
    droneBossOsc = ctx.createOscillator();
    droneBossOsc.type = 'sawtooth';
    droneBossOsc.frequency.setValueAtTime(55.0, now);
    droneBossOsc.detune.setValueAtTime(-8, now);
    droneBossGain = ctx.createGain();
    droneBossGain.gain.setValueAtTime(0, now);
    droneBossOsc.connect(droneBossGain);
    droneBossGain.connect(droneFilter);

    // Adaptive Pulse LFO modulating both drone filter cutoff and pulse gain
    droneLfo = ctx.createOscillator();
    droneLfo.type = 'sine';
    droneLfo.frequency.setValueAtTime(1.65, now);

    lfoFilterDepth = ctx.createGain();
    lfoFilterDepth.gain.setValueAtTime(60, now);
    droneLfo.connect(lfoFilterDepth);
    lfoFilterDepth.connect(droneFilter.frequency);

    lfoAmpDepth = ctx.createGain();
    lfoAmpDepth.gain.setValueAtTime(0.18, now);
    droneLfo.connect(lfoAmpDepth);
    lfoAmpDepth.connect(dronePulseGain.gain);

    droneSubOsc.start(now);
    droneMainOsc.start(now);
    droneFifthOsc.start(now);
    droneBossOsc.start(now);
    droneLfo.start(now);

    applyMasterGainSmooth(0.025);
    return true;
  }

  /**
   * Creates a lightweight voice destination (with optional subtle stereo pan from arena X)
   * and registers guaranteed cleanup on the primary source's `onended`.
   */
  function createVoiceStage(eventX) {
    if (typeof ctx.createStereoPanner === 'function' && Number.isFinite(eventX)) {
      const panner = ctx.createStereoPanner();
      const pan = clamp(((eventX / ARENA_W) * 2 - 1) * 0.52, -0.52, 0.52);
      panner.pan.setValueAtTime(pan, ctx.currentTime);
      panner.connect(sfxBusGain);
      return { input: panner, nodes: [panner] };
    }
    return { input: sfxBusGain, nodes: [] };
  }

  function registerVoiceCleanup(endSource, nodes) {
    activeVoices += 1;
    let cleaned = false;
    endSource.onended = () => {
      if (cleaned) return;
      cleaned = true;
      activeVoices = Math.max(0, activeVoices - 1);
      for (let i = 0; i < nodes.length; i++) {
        safeDisconnect(nodes[i]);
      }
    };
  }

  function canTriggerSfx(type) {
    if (!ctx || disposed || muted || suspended || ctx.state !== 'running') {
      return false;
    }
    const isPriority = HIGH_PRIORITY_EVENTS.has(type);
    const voiceCap = isPriority ? MAX_PRIORITY_VOICES : MAX_ACTIVE_VOICES;
    if (activeVoices >= voiceCap) return false;

    const cooldown = SFX_COOLDOWNS_MS[type] ?? 45;
    const nowMs = ctx.currentTime * 1000;
    const prevMs = lastPlayedMs.get(type);
    if (prevMs !== undefined && nowMs - prevMs < cooldown) {
      return false;
    }
    lastPlayedMs.set(type, nowMs);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Procedural SFX Synthesizers
  // ---------------------------------------------------------------------------

  function playPlayerShoot(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);
    const jitter = 0.96 + microRng() * 0.08;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(safeFreq(1220 * jitter), now);
    osc.frequency.exponentialRampToValueAtTime(safeFreq(255 * jitter), now + 0.068);

    const bite = ctx.createOscillator();
    bite.type = 'sawtooth';
    bite.frequency.setValueAtTime(safeFreq(2440 * jitter), now);
    bite.frequency.exponentialRampToValueAtTime(safeFreq(510 * jitter), now + 0.042);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(safeFreq(1950 * jitter), now);
    filter.frequency.exponentialRampToValueAtTime(safeFreq(620), now + 0.068);
    filter.Q.setValueAtTime(1.4, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(EPS_GAIN, now);
    env.gain.linearRampToValueAtTime(0.115, now + 0.003);
    env.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.075);

    const biteGain = ctx.createGain();
    biteGain.gain.setValueAtTime(0.32, now);

    osc.connect(filter);
    bite.connect(biteGain);
    biteGain.connect(filter);
    filter.connect(env);
    env.connect(stage.input);

    osc.start(now);
    bite.start(now);
    osc.stop(now + 0.08);
    bite.stop(now + 0.05);

    registerVoiceCleanup(osc, [...stage.nodes, osc, bite, biteGain, filter, env]);
  }

  function playPlayerGraze(ev, sim) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);
    const combo = Math.max(0, Number(sim?.player?.combo ?? ev?.value ?? 0));
    const idx = Math.min(GRAZE_PENTATONIC_HZ.length - 1, Math.floor(combo * 0.65));
    const baseHz = GRAZE_PENTATONIC_HZ[idx];
    const highComboBoost = combo > 24 ? 1.0 + Math.min(0.12, (combo - 24) * 0.005) : 1.0;
    const freq = safeFreq(baseHz * highComboBoost);

    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(safeFreq(freq * 2.004), now);

    const sparkle = ctx.createOscillator();
    sparkle.type = 'triangle';
    sparkle.frequency.setValueAtTime(safeFreq(freq * 3.0), now);

    const g1 = ctx.createGain();
    g1.gain.setValueAtTime(EPS_GAIN, now);
    g1.gain.linearRampToValueAtTime(0.12, now + 0.004);
    g1.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.23);

    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(EPS_GAIN, now);
    g2.gain.linearRampToValueAtTime(0.052, now + 0.003);
    g2.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.16);

    const g3 = ctx.createGain();
    g3.gain.setValueAtTime(EPS_GAIN, now);
    g3.gain.linearRampToValueAtTime(0.025, now + 0.002);
    g3.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.075);

    osc1.connect(g1);
    osc2.connect(g2);
    sparkle.connect(g3);
    g1.connect(stage.input);
    g2.connect(stage.input);
    g3.connect(stage.input);

    osc1.start(now);
    osc2.start(now);
    sparkle.start(now);
    osc1.stop(now + 0.24);
    osc2.stop(now + 0.17);
    sparkle.stop(now + 0.085);

    registerVoiceCleanup(osc1, [...stage.nodes, osc1, osc2, sparkle, g1, g2, g3]);
  }

  function playPlayerDash(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);

    // Filtered noise whoosh
    const noise = ctx.createBufferSource();
    noise.buffer = whiteNoiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(safeFreq(620), now);
    bp.frequency.exponentialRampToValueAtTime(safeFreq(2750), now + 0.045);
    bp.frequency.exponentialRampToValueAtTime(safeFreq(290), now + 0.21);
    bp.Q.setValueAtTime(2.4, now);

    const noiseEnv = ctx.createGain();
    noiseEnv.gain.setValueAtTime(EPS_GAIN, now);
    noiseEnv.gain.linearRampToValueAtTime(0.22, now + 0.022);
    noiseEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.22);

    // Sub-bass phase drop
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(175, now);
    sub.frequency.exponentialRampToValueAtTime(42, now + 0.18);

    const subEnv = ctx.createGain();
    subEnv.gain.setValueAtTime(EPS_GAIN, now);
    subEnv.gain.linearRampToValueAtTime(0.26, now + 0.006);
    subEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.20);

    noise.connect(bp);
    bp.connect(noiseEnv);
    noiseEnv.connect(stage.input);

    sub.connect(subEnv);
    subEnv.connect(stage.input);

    noise.start(now);
    sub.start(now);
    noise.stop(now + 0.23);
    sub.stop(now + 0.21);

    registerVoiceCleanup(noise, [...stage.nodes, noise, bp, noiseEnv, sub, subEnv]);
  }

  function playPlayerHit(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);

    // Distorted low crunch oscillators
    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.setValueAtTime(160, now);
    saw.frequency.exponentialRampToValueAtTime(38, now + 0.26);

    const sq = ctx.createOscillator();
    sq.type = 'square';
    sq.frequency.setValueAtTime(113, now);
    sq.frequency.exponentialRampToValueAtTime(31, now + 0.24);

    const shaper = ctx.createWaveShaper();
    shaper.curve = crunchCurve;
    shaper.oversample = '2x';

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(safeFreq(2600), now);
    lp.frequency.exponentialRampToValueAtTime(safeFreq(240), now + 0.26);
    lp.Q.setValueAtTime(2.6, now);

    const oscEnv = ctx.createGain();
    oscEnv.gain.setValueAtTime(EPS_GAIN, now);
    oscEnv.gain.linearRampToValueAtTime(0.27, now + 0.004);
    oscEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.29);

    // Harsh noise crunch burst
    const noise = ctx.createBufferSource();
    noise.buffer = whiteNoiseBuffer;

    const nBp = ctx.createBiquadFilter();
    nBp.type = 'bandpass';
    nBp.frequency.setValueAtTime(1050, now);
    nBp.Q.setValueAtTime(1.1, now);

    const noiseEnv = ctx.createGain();
    noiseEnv.gain.setValueAtTime(EPS_GAIN, now);
    noiseEnv.gain.linearRampToValueAtTime(0.22, now + 0.003);
    noiseEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.17);

    saw.connect(shaper);
    sq.connect(shaper);
    shaper.connect(lp);
    lp.connect(oscEnv);
    oscEnv.connect(stage.input);

    noise.connect(nBp);
    nBp.connect(noiseEnv);
    noiseEnv.connect(stage.input);

    saw.start(now);
    sq.start(now);
    noise.start(now);
    saw.stop(now + 0.3);
    sq.stop(now + 0.28);
    noise.stop(now + 0.18);

    registerVoiceCleanup(saw, [...stage.nodes, saw, sq, shaper, lp, oscEnv, noise, nBp, noiseEnv]);
  }

  function playEnemyHit(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);
    const jitter = 0.92 + microRng() * 0.16;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(safeFreq(720 * jitter), now);
    osc.frequency.exponentialRampToValueAtTime(safeFreq(220 * jitter), now + 0.03);

    const env = ctx.createGain();
    env.gain.setValueAtTime(EPS_GAIN, now);
    env.gain.linearRampToValueAtTime(0.055, now + 0.002);
    env.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.036);

    osc.connect(env);
    env.connect(stage.input);
    osc.start(now);
    osc.stop(now + 0.04);

    registerVoiceCleanup(osc, [...stage.nodes, osc, env]);
  }

  function playEnemyKill(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);
    const rootIdx = Math.floor(microRng() * 5);
    const baseHz = GRAZE_PENTATONIC_HZ[rootIdx] * 0.75; // D3..C4 range

    // Harmonic fifth burst
    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(safeFreq(baseHz), now);
    oscA.frequency.exponentialRampToValueAtTime(safeFreq(baseHz * 0.62), now + 0.17);

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(safeFreq(baseHz * 1.5), now);
    oscB.frequency.exponentialRampToValueAtTime(safeFreq(baseHz * 0.94), now + 0.17);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(safeFreq(3100), now);
    lp.frequency.exponentialRampToValueAtTime(safeFreq(420), now + 0.17);
    lp.Q.setValueAtTime(2.0, now);

    const harmEnv = ctx.createGain();
    harmEnv.gain.setValueAtTime(EPS_GAIN, now);
    harmEnv.gain.linearRampToValueAtTime(0.15, now + 0.005);
    harmEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.19);

    // Punchy sub-pop + brief air burst
    const pop = ctx.createOscillator();
    pop.type = 'sine';
    pop.frequency.setValueAtTime(165, now);
    pop.frequency.exponentialRampToValueAtTime(48, now + 0.095);

    const popEnv = ctx.createGain();
    popEnv.gain.setValueAtTime(EPS_GAIN, now);
    popEnv.gain.linearRampToValueAtTime(0.17, now + 0.003);
    popEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.105);

    const air = ctx.createBufferSource();
    air.buffer = whiteNoiseBuffer;
    const airBp = ctx.createBiquadFilter();
    airBp.type = 'bandpass';
    airBp.frequency.setValueAtTime(1750, now);
    airBp.Q.setValueAtTime(1.5, now);
    const airEnv = ctx.createGain();
    airEnv.gain.setValueAtTime(EPS_GAIN, now);
    airEnv.gain.linearRampToValueAtTime(0.085, now + 0.004);
    airEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.085);

    oscA.connect(lp);
    oscB.connect(lp);
    lp.connect(harmEnv);
    harmEnv.connect(stage.input);

    pop.connect(popEnv);
    popEnv.connect(stage.input);

    air.connect(airBp);
    airBp.connect(airEnv);
    airEnv.connect(stage.input);

    oscA.start(now);
    oscB.start(now);
    pop.start(now);
    air.start(now);
    oscA.stop(now + 0.2);
    oscB.stop(now + 0.2);
    pop.stop(now + 0.11);
    air.stop(now + 0.095);

    registerVoiceCleanup(oscA, [
      ...stage.nodes,
      oscA, oscB, lp, harmEnv, pop, popEnv, air, airBp, airEnv,
    ]);
  }

  function playBossHorn(ev, isPhaseShift) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);
    const phaseNum = Math.max(1, Number(ev?.value) || 1);
    // Deep D1 (36.71 Hz) for spawn, rising ominous tension for phase 2/3
    const fundamental = isPhaseShift ? (phaseNum >= 3 ? 46.25 : 41.2) : 36.71;
    const duration = isPhaseShift ? 0.88 : 1.22;

    // Brassy FM carrier + modulator
    const carrier = ctx.createOscillator();
    carrier.type = 'sawtooth';
    carrier.frequency.setValueAtTime(fundamental * 2, now);
    carrier.frequency.linearRampToValueAtTime(fundamental * 1.98, now + duration);

    const detuned = ctx.createOscillator();
    detuned.type = 'sawtooth';
    detuned.frequency.setValueAtTime(fundamental * 2.012, now);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(fundamental, now);

    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(fundamental * 4, now);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(145, now);
    modGain.gain.exponentialRampToValueAtTime(34, now + duration * 0.85);
    mod.connect(modGain);
    modGain.connect(carrier.frequency);

    const brassFilter = ctx.createBiquadFilter();
    brassFilter.type = 'lowpass';
    brassFilter.frequency.setValueAtTime(safeFreq(180), now);
    brassFilter.frequency.exponentialRampToValueAtTime(safeFreq(1480), now + 0.16);
    brassFilter.frequency.exponentialRampToValueAtTime(safeFreq(310), now + duration);
    brassFilter.Q.setValueAtTime(3.2, now);

    const hornEnv = ctx.createGain();
    hornEnv.gain.setValueAtTime(EPS_GAIN, now);
    hornEnv.gain.linearRampToValueAtTime(0.28, now + 0.09);
    hornEnv.gain.exponentialRampToValueAtTime(0.19, now + duration * 0.55);
    hornEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + duration);

    const subEnv = ctx.createGain();
    subEnv.gain.setValueAtTime(EPS_GAIN, now);
    subEnv.gain.linearRampToValueAtTime(0.24, now + 0.06);
    subEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + duration);

    carrier.connect(brassFilter);
    detuned.connect(brassFilter);
    brassFilter.connect(hornEnv);
    hornEnv.connect(stage.input);

    sub.connect(subEnv);
    subEnv.connect(stage.input);

    carrier.start(now);
    detuned.start(now);
    sub.start(now);
    mod.start(now);
    carrier.stop(now + duration + 0.02);
    detuned.stop(now + duration + 0.02);
    sub.stop(now + duration + 0.02);
    mod.stop(now + duration + 0.02);

    registerVoiceCleanup(carrier, [
      ...stage.nodes,
      carrier, detuned, sub, mod, modGain, brassFilter, hornEnv, subEnv,
    ]);
  }

  function playBossPylonBreak(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);
    const nodes = [...stage.nodes];

    // High-frequency glass fracture crack
    const crack = ctx.createBufferSource();
    crack.buffer = whiteNoiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(safeFreq(3400), now);
    const crackEnv = ctx.createGain();
    crackEnv.gain.setValueAtTime(EPS_GAIN, now);
    crackEnv.gain.linearRampToValueAtTime(0.19, now + 0.004);
    crackEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.12);

    crack.connect(hp);
    hp.connect(crackEnv);
    crackEnv.connect(stage.input);
    crack.start(now);
    crack.stop(now + 0.13);
    nodes.push(crack, hp, crackEnv);

    // Sparkling crystalline shatter arpeggio (glass inharmonic overtone ratio ~2.76)
    const freqs = [2349.32, 1975.53, 1760.0, 1396.91, 1174.66];
    let lastOsc = crack;
    for (let i = 0; i < freqs.length; i++) {
      const t0 = now + i * 0.032;
      const f = safeFreq(freqs[i]);

      const bell = ctx.createOscillator();
      bell.type = 'sine';
      bell.frequency.setValueAtTime(f, t0);

      const overtone = ctx.createOscillator();
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(safeFreq(f * 2.756), t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(EPS_GAIN, t0);
      env.gain.linearRampToValueAtTime(0.095 - i * 0.01, t0 + 0.004);
      env.gain.exponentialRampToValueAtTime(EPS_GAIN, t0 + 0.24);

      const ovGain = ctx.createGain();
      ovGain.gain.setValueAtTime(0.28, t0);

      bell.connect(env);
      overtone.connect(ovGain);
      ovGain.connect(env);
      env.connect(stage.input);

      bell.start(t0);
      overtone.start(t0);
      bell.stop(t0 + 0.25);
      overtone.stop(t0 + 0.14);

      nodes.push(bell, overtone, ovGain, env);
      lastOsc = bell;
    }

    registerVoiceCleanup(lastOsc, nodes);
  }

  function playBossKill(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);
    const nodes = [...stage.nodes];

    // Stage 1: Core seismic sub-boom + distorted dark roar
    const boom = ctx.createOscillator();
    boom.type = 'sine';
    boom.frequency.setValueAtTime(125, now);
    boom.frequency.exponentialRampToValueAtTime(24, now + 1.35);

    const boomEnv = ctx.createGain();
    boomEnv.gain.setValueAtTime(EPS_GAIN, now);
    boomEnv.gain.linearRampToValueAtTime(0.36, now + 0.012);
    boomEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 1.42);

    boom.connect(boomEnv);
    boomEnv.connect(stage.input);
    boom.start(now);
    boom.stop(now + 1.45);
    nodes.push(boom, boomEnv);

    const roar = ctx.createBufferSource();
    roar.buffer = darkNoiseBuffer;
    const shaper = ctx.createWaveShaper();
    shaper.curve = crunchCurve;
    const roarLp = ctx.createBiquadFilter();
    roarLp.type = 'lowpass';
    roarLp.frequency.setValueAtTime(safeFreq(2200), now);
    roarLp.frequency.exponentialRampToValueAtTime(safeFreq(130), now + 1.35);
    roarLp.Q.setValueAtTime(1.8, now);
    const roarEnv = ctx.createGain();
    roarEnv.gain.setValueAtTime(EPS_GAIN, now);
    roarEnv.gain.linearRampToValueAtTime(0.26, now + 0.02);
    roarEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 1.42);

    roar.connect(shaper);
    shaper.connect(roarLp);
    roarLp.connect(roarEnv);
    roarEnv.connect(stage.input);
    roar.start(now);
    roar.stop(now + 1.45);
    nodes.push(roar, shaper, roarLp, roarEnv);

    // Stage 2: Cascading secondary synth bursts
    const cascadeOffsets = [0.14, 0.29, 0.46, 0.65];
    const cascadeFreqs = [440, 349.23, 293.66, 220];
    for (let i = 0; i < cascadeOffsets.length; i++) {
      const t0 = now + cascadeOffsets[i];
      const burst = ctx.createBufferSource();
      burst.buffer = whiteNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(safeFreq(1600 - i * 240), t0);
      bp.frequency.exponentialRampToValueAtTime(safeFreq(220), t0 + 0.24);
      bp.Q.setValueAtTime(1.8, t0);

      const bEnv = ctx.createGain();
      bEnv.gain.setValueAtTime(EPS_GAIN, t0);
      bEnv.gain.linearRampToValueAtTime(0.16, t0 + 0.01);
      bEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, t0 + 0.26);

      const synthHit = ctx.createOscillator();
      synthHit.type = 'sawtooth';
      synthHit.frequency.setValueAtTime(safeFreq(cascadeFreqs[i]), t0);
      synthHit.frequency.exponentialRampToValueAtTime(safeFreq(cascadeFreqs[i] * 0.42), t0 + 0.22);
      const sEnv = ctx.createGain();
      sEnv.gain.setValueAtTime(EPS_GAIN, t0);
      sEnv.gain.linearRampToValueAtTime(0.11, t0 + 0.008);
      sEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, t0 + 0.24);

      burst.connect(bp);
      bp.connect(bEnv);
      bEnv.connect(stage.input);
      synthHit.connect(sEnv);
      sEnv.connect(stage.input);

      burst.start(t0);
      synthHit.start(t0);
      burst.stop(t0 + 0.28);
      synthHit.stop(t0 + 0.25);
      nodes.push(burst, bp, bEnv, synthHit, sEnv);
    }

    // Stage 3: Triumphant synth chord bloom (D major 9 shimmer)
    const chord = [293.66, 440.0, 587.33, 739.99];
    let finalOsc = boom;
    for (let i = 0; i < chord.length; i++) {
      const t0 = now + 0.34 + i * 0.055;
      const pad = ctx.createOscillator();
      pad.type = 'triangle';
      pad.frequency.setValueAtTime(safeFreq(chord[i]), t0);

      const pEnv = ctx.createGain();
      pEnv.gain.setValueAtTime(EPS_GAIN, t0);
      pEnv.gain.linearRampToValueAtTime(0.085, t0 + 0.08);
      pEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, t0 + 1.18);

      pad.connect(pEnv);
      pEnv.connect(stage.input);
      pad.start(t0);
      pad.stop(t0 + 1.2);
      nodes.push(pad, pEnv);
      finalOsc = pad;
    }

    registerVoiceCleanup(finalOsc, nodes);
  }

  function playShardPickup(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);

    // Subtle rising streak pitch when collecting consecutive shards rapidly
    if (now - lastShardPickupTime < 0.65) {
      shardStreak = Math.min(7, shardStreak + 1);
    } else {
      shardStreak = 0;
    }
    lastShardPickupTime = now;

    const baseHz = GRAZE_PENTATONIC_HZ[Math.min(GRAZE_PENTATONIC_HZ.length - 1, 5 + shardStreak)];

    const bell = ctx.createOscillator();
    bell.type = 'sine';
    bell.frequency.setValueAtTime(safeFreq(baseHz), now);

    const harmonic = ctx.createOscillator();
    harmonic.type = 'sine';
    harmonic.frequency.setValueAtTime(safeFreq(baseHz * 2.0), now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(EPS_GAIN, now);
    env.gain.linearRampToValueAtTime(0.09, now + 0.004);
    env.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.17);

    const hGain = ctx.createGain();
    hGain.gain.setValueAtTime(0.24, now);

    bell.connect(env);
    harmonic.connect(hGain);
    hGain.connect(env);
    env.connect(stage.input);

    bell.start(now);
    harmonic.start(now);
    bell.stop(now + 0.18);
    harmonic.stop(now + 0.13);

    registerVoiceCleanup(bell, [...stage.nodes, bell, harmonic, hGain, env]);
  }

  function playUpliftingTriad(ev, isUpgradePick) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);
    const nodes = [...stage.nodes];

    // Wave clear: D major 9 glow; Upgrade pick: crisp ascending A major / octave lift
    const notes = isUpgradePick
      ? [440.0, 554.37, 659.25, 880.0]
      : [293.66, 369.99, 440.0, 587.33];
    const stepSec = isUpgradePick ? 0.048 : 0.068;
    const decaySec = isUpgradePick ? 0.34 : 0.48;

    let lastOsc = null;
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + i * stepSec;
      const hz = safeFreq(notes[i]);

      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(hz, t0);

      const shimmer = ctx.createOscillator();
      shimmer.type = 'sine';
      shimmer.frequency.setValueAtTime(safeFreq(hz * 2.0), t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(EPS_GAIN, t0);
      env.gain.linearRampToValueAtTime(0.11, t0 + 0.012);
      env.gain.exponentialRampToValueAtTime(EPS_GAIN, t0 + decaySec);

      const shimGain = ctx.createGain();
      shimGain.gain.setValueAtTime(0.25, t0);

      osc.connect(env);
      shimmer.connect(shimGain);
      shimGain.connect(env);
      env.connect(stage.input);

      osc.start(t0);
      shimmer.start(t0);
      osc.stop(t0 + decaySec + 0.02);
      shimmer.stop(t0 + decaySec * 0.75);

      nodes.push(osc, shimmer, shimGain, env);
      lastOsc = osc;
    }

    if (lastOsc) {
      registerVoiceCleanup(lastOsc, nodes);
    }
  }

  function playLaserFire(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);

    // High-voltage FM arc zap
    const carrier = ctx.createOscillator();
    carrier.type = 'sawtooth';
    carrier.frequency.setValueAtTime(safeFreq(1780), now);
    carrier.frequency.exponentialRampToValueAtTime(safeFreq(390), now + 0.28);

    const mod = ctx.createOscillator();
    mod.type = 'square';
    mod.frequency.setValueAtTime(92, now);

    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(290, now);
    modGain.gain.exponentialRampToValueAtTime(45, now + 0.26);
    mod.connect(modGain);
    modGain.connect(carrier.frequency);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(safeFreq(2100), now);
    bp.frequency.exponentialRampToValueAtTime(safeFreq(680), now + 0.28);
    bp.Q.setValueAtTime(3.6, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(EPS_GAIN, now);
    env.gain.linearRampToValueAtTime(0.21, now + 0.008);
    env.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.30);

    // Electric crackle snap
    const snap = ctx.createBufferSource();
    snap.buffer = whiteNoiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(safeFreq(2600), now);
    const snapEnv = ctx.createGain();
    snapEnv.gain.setValueAtTime(EPS_GAIN, now);
    snapEnv.gain.linearRampToValueAtTime(0.14, now + 0.003);
    snapEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.095);

    carrier.connect(bp);
    bp.connect(env);
    env.connect(stage.input);

    snap.connect(hp);
    hp.connect(snapEnv);
    snapEnv.connect(stage.input);

    carrier.start(now);
    mod.start(now);
    snap.start(now);
    carrier.stop(now + 0.31);
    mod.stop(now + 0.31);
    snap.stop(now + 0.105);

    registerVoiceCleanup(carrier, [
      ...stage.nodes,
      carrier, mod, modGain, bp, env, snap, hp, snapEnv,
    ]);
  }

  function playChronoTransition(isStart) {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isStart ? 420 : 88, now);
    osc.frequency.exponentialRampToValueAtTime(isStart ? 56 : 540, now + (isStart ? 0.23 : 0.15));

    const env = ctx.createGain();
    env.gain.setValueAtTime(EPS_GAIN, now);
    env.gain.linearRampToValueAtTime(isStart ? 0.2 : 0.14, now + 0.015);
    env.gain.exponentialRampToValueAtTime(EPS_GAIN, now + (isStart ? 0.25 : 0.16));

    const noise = ctx.createBufferSource();
    noise.buffer = whiteNoiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(safeFreq(isStart ? 2800 : 480), now);
    bp.frequency.exponentialRampToValueAtTime(safeFreq(isStart ? 420 : 3400), now + (isStart ? 0.22 : 0.14));
    bp.Q.setValueAtTime(2.6, now);

    const nEnv = ctx.createGain();
    nEnv.gain.setValueAtTime(EPS_GAIN, now);
    nEnv.gain.linearRampToValueAtTime(0.11, now + 0.015);
    nEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + (isStart ? 0.23 : 0.15));

    osc.connect(env);
    env.connect(sfxBusGain);

    noise.connect(bp);
    bp.connect(nEnv);
    nEnv.connect(sfxBusGain);

    osc.start(now);
    noise.start(now);
    osc.stop(now + (isStart ? 0.26 : 0.17));
    noise.stop(now + (isStart ? 0.24 : 0.16));

    registerVoiceCleanup(osc, [osc, env, noise, bp, nEnv]);
  }

  function playWellSpawn(ev) {
    const now = ctx.currentTime;
    const stage = createVoiceStage(ev?.x);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(96, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.11);
    osc.frequency.exponentialRampToValueAtTime(78, now + 0.22);

    const env = ctx.createGain();
    env.gain.setValueAtTime(EPS_GAIN, now);
    env.gain.linearRampToValueAtTime(0.095, now + 0.03);
    env.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.24);

    osc.connect(env);
    env.connect(stage.input);
    osc.start(now);
    osc.stop(now + 0.25);

    registerVoiceCleanup(osc, [...stage.nodes, osc, env]);
  }

  function playWaveStart() {
    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(73.42, now); // D2

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(146.83, now); // D3

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(safeFreq(180), now);
    lp.frequency.exponentialRampToValueAtTime(safeFreq(920), now + 0.22);
    lp.frequency.exponentialRampToValueAtTime(safeFreq(260), now + 0.38);
    lp.Q.setValueAtTime(2.0, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(EPS_GAIN, now);
    env.gain.linearRampToValueAtTime(0.095, now + 0.12);
    env.gain.exponentialRampToValueAtTime(EPS_GAIN, now + 0.4);

    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(env);
    env.connect(sfxBusGain);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.42);
    osc2.stop(now + 0.42);

    registerVoiceCleanup(osc1, [osc1, osc2, lp, env]);
  }

  function playUpgradeOffer() {
    const now = ctx.currentTime;
    const notes = [440.0, 659.25];
    const nodes = [];
    let lastOsc = null;
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + i * 0.055;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(safeFreq(notes[i]), t0);
      const env = ctx.createGain();
      env.gain.setValueAtTime(EPS_GAIN, t0);
      env.gain.linearRampToValueAtTime(0.075, t0 + 0.015);
      env.gain.exponentialRampToValueAtTime(EPS_GAIN, t0 + 0.28);
      osc.connect(env);
      env.connect(sfxBusGain);
      osc.start(t0);
      osc.stop(t0 + 0.3);
      nodes.push(osc, env);
      lastOsc = osc;
    }
    if (lastOsc) registerVoiceCleanup(lastOsc, nodes);
  }

  function playGameOver() {
    const now = ctx.currentTime;
    const duration = 1.15;

    // Descending reactor power-down dual oscillators
    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.setValueAtTime(329.63, now);
    saw.frequency.exponentialRampToValueAtTime(46.0, now + duration);

    const tri = ctx.createOscillator();
    tri.type = 'triangle';
    tri.frequency.setValueAtTime(220.0, now);
    tri.frequency.exponentialRampToValueAtTime(32.0, now + duration);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(110.0, now);
    sub.frequency.exponentialRampToValueAtTime(26.0, now + duration);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(safeFreq(2200), now);
    lp.frequency.exponentialRampToValueAtTime(safeFreq(95), now + duration);
    lp.Q.setValueAtTime(2.8, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(EPS_GAIN, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.03);
    env.gain.exponentialRampToValueAtTime(0.12, now + duration * 0.52);
    env.gain.exponentialRampToValueAtTime(EPS_GAIN, now + duration);

    const subEnv = ctx.createGain();
    subEnv.gain.setValueAtTime(EPS_GAIN, now);
    subEnv.gain.linearRampToValueAtTime(0.22, now + 0.02);
    subEnv.gain.exponentialRampToValueAtTime(EPS_GAIN, now + duration);

    saw.connect(lp);
    tri.connect(lp);
    lp.connect(env);
    env.connect(sfxBusGain);

    sub.connect(subEnv);
    subEnv.connect(sfxBusGain);

    saw.start(now);
    tri.start(now);
    sub.start(now);
    saw.stop(now + duration + 0.02);
    tri.stop(now + duration + 0.02);
    sub.stop(now + duration + 0.02);

    registerVoiceCleanup(saw, [saw, tri, sub, lp, env, subEnv]);
  }

  // ---------------------------------------------------------------------------
  // Public Engine API
  // ---------------------------------------------------------------------------

  function unlock() {
    if (disposed) return false;
    if (!ctx) {
      if (!buildAudioGraph()) return false;
    }
    if (!suspended && ctx.state === 'suspended') {
      try {
        safeCallPromise(ctx.resume());
      } catch {
        // Autoplay restriction — will retry on next user gesture.
      }
    }
    applyMasterGainSmooth(0.02);
    return true;
  }

  function setMuted(bool) {
    muted = Boolean(bool);
    if (!ctx || disposed) return;
    const now = ctx.currentTime;
    applyMasterGainSmooth(0.015);
    if (muted && droneBusGain) {
      droneBusGain.gain.setTargetAtTime(0, now, 0.015);
      lastDroneGain = 0;
    }
  }

  function setVolume(vol) {
    const parsed = Number(vol);
    if (!Number.isFinite(parsed)) return;
    volume = clamp(parsed, 0, 1);
    applyMasterGainSmooth(0.02);
  }

  function isMuted() {
    return muted;
  }

  function getVolume() {
    return volume;
  }

  function updateAmbience(sim) {
    if (!ctx || disposed || !droneBusGain || !droneFilter || !droneLfo) return;

    const chronoActive = Boolean(sim?.player?.chronoActive);
    applyChronoFilter(chronoActive, false);

    const now = ctx.currentTime;
    const status = sim?.status ?? 'playing';
    const shouldSilenceDrone = muted || suspended || ctx.state !== 'running' || status === 'game_over';

    if (shouldSilenceDrone) {
      if (lastDroneGain > EPS_GAIN) {
        droneBusGain.gain.setTargetAtTime(0, now, 0.045);
        lastDroneGain = 0;
      }
      if (lastBossMix > EPS_GAIN && droneBossGain) {
        droneBossGain.gain.setTargetAtTime(0, now, 0.06);
        lastBossMix = 0;
      }
      return;
    }

    const isDraft = status === 'upgrade_draft';
    const wave = Math.max(1, Number(sim?.wave) || 1);
    const enemyCount = Array.isArray(sim?.enemies) ? sim.enemies.length : 0;
    const bulletCount = Array.isArray(sim?.bullets) ? sim.bullets.length : 0;
    const hasBoss = Boolean(sim?.boss);
    const bossPhase = hasBoss ? clamp(Number(sim.boss.phase) || 1, 1, 3) : 0;

    const intensity = clamp(
      (wave - 1) * 0.075 +
        Math.min(enemyCount / 16, 0.36) +
        Math.min(bulletCount / 180, 0.34) +
        (hasBoss ? 0.24 + (bossPhase - 1) * 0.1 : 0),
      0,
      1,
    );

    const targetDroneGain = isDraft ? 0.042 : 0.062 + intensity * 0.052;
    const targetCutoff = safeFreq(
      isDraft ? 155 : 155 + intensity * 300 + (hasBoss ? 115 + (bossPhase - 1) * 45 : 0),
    );
    const targetQ = isDraft ? 1.2 : 1.6 + intensity * 2.1 + (hasBoss ? 1.3 : 0);

    const baseRate = isDraft ? 0.65 : 1.65 + intensity * 1.45 + (hasBoss ? 0.22 * bossPhase : 0);
    const targetLfoRate = chronoActive ? baseRate * 0.38 : baseRate;
    const targetLfoFilterDepth = isDraft ? 24 : 58 + intensity * 185 + (hasBoss ? 70 : 0);
    const targetLfoAmpDepth = isDraft ? 0.08 : 0.16 + intensity * 0.18;
    const targetBossMix = hasBoss && !isDraft ? 0.28 + (bossPhase - 1) * 0.09 : 0;

    if (Math.abs(targetDroneGain - lastDroneGain) > 0.002) {
      droneBusGain.gain.setTargetAtTime(targetDroneGain, now, 0.14);
      lastDroneGain = targetDroneGain;
    }
    if (Math.abs(targetCutoff - lastDroneCutoff) > 2) {
      droneFilter.frequency.setTargetAtTime(targetCutoff, now, 0.12);
      lastDroneCutoff = targetCutoff;
    }
    if (Math.abs(targetQ - lastDroneQ) > 0.05) {
      droneFilter.Q.setTargetAtTime(targetQ, now, 0.12);
      lastDroneQ = targetQ;
    }
    if (Math.abs(targetLfoRate - lastLfoRate) > 0.03) {
      droneLfo.frequency.setTargetAtTime(targetLfoRate, now, 0.1);
      lastLfoRate = targetLfoRate;
    }
    if (Math.abs(targetLfoFilterDepth - lastLfoFilterDepth) > 2) {
      lfoFilterDepth.gain.setTargetAtTime(targetLfoFilterDepth, now, 0.12);
      lastLfoFilterDepth = targetLfoFilterDepth;
    }
    if (Math.abs(targetLfoAmpDepth - lastLfoAmpDepth) > 0.01) {
      lfoAmpDepth.gain.setTargetAtTime(targetLfoAmpDepth, now, 0.12);
      lastLfoAmpDepth = targetLfoAmpDepth;
    }
    if (droneBossGain && Math.abs(targetBossMix - lastBossMix) > 0.01) {
      droneBossGain.gain.setTargetAtTime(targetBossMix, now, 0.2);
      lastBossMix = targetBossMix;
    }
  }

  function processEvents(events, sim) {
    if (!ctx || disposed || muted || suspended || ctx.state !== 'running') return;
    if (!Array.isArray(events) || events.length === 0) return;

    // Keep Chrono filter synchronized immediately if state transitioned
    if (sim?.player && Boolean(sim.player.chronoActive) !== lastChronoActive) {
      applyChronoFilter(Boolean(sim.player.chronoActive), false);
    }

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || typeof ev.type !== 'string') continue;

      const type = ev.type;
      if (type === 'chrono_start') {
        applyChronoFilter(true, false);
      } else if (type === 'chrono_end') {
        applyChronoFilter(false, false);
      }

      if (!canTriggerSfx(type)) continue;

      switch (type) {
        case 'player_shoot':
          playPlayerShoot(ev);
          break;
        case 'player_graze':
          playPlayerGraze(ev, sim);
          break;
        case 'player_dash':
          playPlayerDash(ev);
          break;
        case 'player_hit':
          playPlayerHit(ev);
          break;
        case 'enemy_hit':
          playEnemyHit(ev);
          break;
        case 'enemy_kill':
          playEnemyKill(ev);
          break;
        case 'boss_spawn':
          playBossHorn(ev, false);
          break;
        case 'boss_phase':
          playBossHorn(ev, true);
          break;
        case 'boss_pylon_break':
          playBossPylonBreak(ev);
          break;
        case 'boss_kill':
          playBossKill(ev);
          break;
        case 'shard_pickup':
          playShardPickup(ev);
          break;
        case 'wave_clear':
          playUpliftingTriad(ev, false);
          break;
        case 'upgrade_pick':
          playUpliftingTriad(ev, true);
          break;
        case 'laser_fire':
          playLaserFire(ev);
          break;
        case 'chrono_start':
          playChronoTransition(true);
          break;
        case 'chrono_end':
          playChronoTransition(false);
          break;
        case 'well_spawn':
          playWellSpawn(ev);
          break;
        case 'wave_start':
          playWaveStart();
          break;
        case 'upgrade_offer':
          playUpgradeOffer();
          break;
        case 'game_over':
          playGameOver();
          break;
        default:
          break;
      }
    }
  }

  function suspend() {
    suspended = true;
    if (!ctx || disposed) return;
    const now = ctx.currentTime;
    if (masterGain) masterGain.gain.setTargetAtTime(0, now, 0.012);
    if (droneBusGain) {
      droneBusGain.gain.setTargetAtTime(0, now, 0.012);
      lastDroneGain = 0;
    }
    if (ctx.state === 'running' && typeof ctx.suspend === 'function') {
      try {
        safeCallPromise(ctx.suspend());
      } catch {
        // Ignore suspend failure in restricted runtimes.
      }
    }
  }

  function resume() {
    suspended = false;
    if (!ctx || disposed) return;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        safeCallPromise(ctx.resume());
      } catch {
        // Ignore resume failure until next user gesture.
      }
    }
    applyMasterGainSmooth(0.025);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    suspended = true;

    safeStop(droneSubOsc);
    safeStop(droneMainOsc);
    safeStop(droneFifthOsc);
    safeStop(droneBossOsc);
    safeStop(droneLfo);

    for (let i = 0; i < droneAuxNodes.length; i++) {
      safeDisconnect(droneAuxNodes[i]);
    }
    droneAuxNodes = [];

    safeDisconnect(droneSubOsc);
    safeDisconnect(droneMainOsc);
    safeDisconnect(droneFifthOsc);
    safeDisconnect(droneBossOsc);
    safeDisconnect(droneBossGain);
    safeDisconnect(droneLfo);
    safeDisconnect(lfoFilterDepth);
    safeDisconnect(lfoAmpDepth);
    safeDisconnect(droneFilter);
    safeDisconnect(dronePulseGain);
    safeDisconnect(droneBusGain);
    safeDisconnect(sfxBusGain);
    safeDisconnect(masterGain);
    safeDisconnect(masterFilter);
    safeDisconnect(compressor);

    if (ctx && typeof ctx.close === 'function') {
      try {
        safeCallPromise(ctx.close());
      } catch {
        // Ignore close errors.
      }
    }

    ctx = null;
    masterGain = null;
    masterFilter = null;
    compressor = null;
    sfxBusGain = null;
    droneBusGain = null;
    droneSubOsc = null;
    droneMainOsc = null;
    droneFifthOsc = null;
    droneBossOsc = null;
    droneBossGain = null;
    droneFilter = null;
    dronePulseGain = null;
    droneLfo = null;
    lfoFilterDepth = null;
    lfoAmpDepth = null;
    whiteNoiseBuffer = null;
    darkNoiseBuffer = null;
    crunchCurve = null;
    activeVoices = 0;
    lastPlayedMs.clear();
  }

  return {
    unlock,
    setMuted,
    setVolume,
    isMuted,
    getVolume,
    updateAmbience,
    processEvents,
    suspend,
    resume,
    dispose,
  };
}
