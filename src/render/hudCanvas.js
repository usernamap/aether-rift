import {
  ARENA_W,
  ARENA_H,
  PLAYER_GRAZE_RADIUS,
  DASH_COOLDOWN_TICKS,
  CHRONO_MAX,
} from '../engine/constants.js';

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const FRAME_HIST_LEN = 48;
const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const MONO_FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function toRoman(n) {
  const v = Math.max(1, n | 0);
  return v <= ROMAN_NUMERALS.length ? ROMAN_NUMERALS[v - 1] : String(v);
}

function measureTextWidth(ctx, text, fallbackPxPerChar = 6.6) {
  if (!text) return 0;
  if (typeof ctx.measureText === 'function') {
    const m = ctx.measureText(text);
    if (m && typeof m.width === 'number' && Number.isFinite(m.width)) {
      return m.width;
    }
  }
  return text.length * fallbackPxPerChar;
}

function fitTextToWidth(ctx, text, maxWidth, fallbackPxPerChar = 6.6) {
  if (!text) return '';
  if (measureTextWidth(ctx, text, fallbackPxPerChar) <= maxWidth) return text;
  let out = text;
  while (out.length > 4 && measureTextWidth(ctx, `${out}…`, fallbackPxPerChar) > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

function parseHexToRgb(hex, fallback = { r: 56, g: 249, b: 255 }) {
  if (typeof hex !== 'string') return fallback;
  let clean = hex.trim();
  if (clean.startsWith('#')) clean = clean.slice(1);
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  if (clean.length !== 6) return fallback;
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) return fallback;
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function hexAlpha(hex, alpha, fallbackRgb) {
  const { r, g, b } = parseHexToRgb(hex, fallbackRgb);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function roundedRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function chamferRectPath(ctx, x, y, w, h, c = 7) {
  const cut = Math.min(c, w * 0.3, h * 0.45);
  ctx.beginPath();
  ctx.moveTo(x + cut, y);
  ctx.lineTo(x + w - cut, y);
  ctx.lineTo(x + w, y + cut);
  ctx.lineTo(x + w, y + h - cut);
  ctx.lineTo(x + w - cut, y + h);
  ctx.lineTo(x + cut, y + h);
  ctx.lineTo(x, y + h - cut);
  ctx.lineTo(x, y + cut);
  ctx.closePath();
}

/**
 * Creates mutable state for canvas-rendered tactical HUD overlays and smooth transitions.
 */
export function createHudState() {
  return {
    grazePulse: 0,
    dashReadyFlash: 0,
    prevDashCooldown: 0,
    observedDashMax: DASH_COOLDOWN_TICKS,
    chronoBlend: 0,
    damageFlash: 0,
    bossTrailHp: 1,
    lastBossId: null,
    lastWave: 0,
    lastTick: -1,
    // Wave banner animation state
    bannerActive: false,
    bannerTitle: '',
    bannerSubtitle: '',
    bannerAccent: '#5ef5ff',
    bannerIsBoss: false,
    bannerTimer: 0,
    bannerDuration: 2.6,
    // Non-blocking Rift Comms Transmission Strip state
    txActive: false,
    txSpeakerId: 'VEX-9',
    txSpeakerColor: '#38f9ff',
    txTitle: '',
    txText: '',
    txAccent: '#38f9ff',
    txTimer: 0,
    txDuration: 4.5,
    lastTxKey: '',
    // Pre-allocated ring buffer for F3 telemetry frame-time graph
    frameHistory: new Float32Array(FRAME_HIST_LEN),
    frameHistCursor: 0,
    clock: 0,
    // Cached vignette gradients (built lazily per ctx)
    _cachedCtx: null,
    _chronoGrad: null,
    _damageGrad: null,
  };
}

export function resetHudState(hudState) {
  if (!hudState) return;
  hudState.grazePulse = 0;
  hudState.dashReadyFlash = 0;
  hudState.prevDashCooldown = 0;
  hudState.observedDashMax = DASH_COOLDOWN_TICKS;
  hudState.chronoBlend = 0;
  hudState.damageFlash = 0;
  hudState.bossTrailHp = 1;
  hudState.lastBossId = null;
  hudState.lastWave = 0;
  hudState.lastTick = -1;
  hudState.bannerActive = false;
  hudState.bannerTimer = 0;
  hudState.txActive = false;
  hudState.txTimer = 0;
  hudState.lastTxKey = '';
}

function triggerWaveBanner(hudState, waveNum, subtitle, isBoss, sim = null) {
  const numStr = String(waveNum).padStart(2, '0');
  const loopCount = sim?.loopCount || 1;
  const biomeAccent = sim?.biome?.accent || (isBoss ? '#ff64c8' : '#5ef5ff');

  if (sim?.continuousFlow) {
    const lvlStr = String(sim.odysseyLevel || waveNum || 1).padStart(2, '0');
    const stage = sim.odysseyStage || 1;
    // Show monumental full banner ONLY on new Cosmic Realm entry (Stage 1) or Sovereign Boss (Stage 4)!
    if (stage !== 1 && !isBoss) return;
    const horizonPrefix = loopCount >= 2 ? `HORIZON ${toRoman(loopCount)} · ` : '';
    hudState.bannerActive = true;
    hudState.bannerIsBoss = Boolean(isBoss);
    hudState.bannerAccent = isBoss ? (sim?.boss?.color || biomeAccent) : biomeAccent;
    hudState.bannerTitle = isBoss
      ? (sim?.boss?.name || sim?.biome?.bossName || 'REALM SOVEREIGN')
      : `${horizonPrefix}LEVEL ${lvlStr} · ${sim?.biome?.name || 'COSMIC SECTOR'}`;
    hudState.bannerSubtitle = isBoss
      ? `${sim?.biome?.name || 'SECTOR'} · SOVEREIGN ENCOUNTER`
      : (sim?.biome?.subtitle || sim?.odysseySpec?.scienceTitle || 'DEEP SPACE EXPEDITION');
    hudState.bannerTimer = 0;
    hudState.bannerDuration = isBoss ? 3.2 : 3.4;
    return;
  }

  const loopPrefix = loopCount >= 2 ? `LOOP ${toRoman(loopCount)} · ` : '';

  hudState.bannerActive = true;
  hudState.bannerIsBoss = Boolean(isBoss);
  hudState.bannerAccent = isBoss ? (sim?.boss?.color || biomeAccent) : biomeAccent;
  hudState.bannerTitle = isBoss
    ? `${loopPrefix}APEX WAVE ${numStr}`
    : `${loopPrefix}SECTOR WAVE ${numStr}`;
  hudState.bannerSubtitle =
    subtitle ||
    (isBoss
      ? (sim?.boss?.name || sim?.biome?.bossName || 'THE SINGULARITY ARCHITECT')
      : (sim?.biome?.name || 'GRAVITATIONAL ANOMALY DETECTED'));
  hudState.bannerTimer = 0;
  hudState.bannerDuration = isBoss ? 3.2 : 2.5;
}

function activateTransmission(hudState, tx, dedupeKey) {
  if (!tx || !tx.text) return;
  if (dedupeKey && hudState.lastTxKey === dedupeKey) return;
  hudState.lastTxKey = dedupeKey || `${tx.title || ''}|${tx.text}`;

  const speakerObj = tx.speaker && typeof tx.speaker === 'object' ? tx.speaker : null;
  const speakerId = speakerObj
    ? (speakerObj.id || 'VEX-9')
    : (typeof tx.speaker === 'string' && tx.speaker ? tx.speaker : 'VEX-9');
  const speakerColor = speakerObj?.color || tx.accent || '#38f9ff';

  const rawSec = typeof tx.ttlTicks === 'number' && tx.ttlTicks > 0 ? tx.ttlTicks / 60 : 5.2;
  const duration = Math.max(4.0, Math.min(6.4, rawSec));

  hudState.txActive = true;
  hudState.txSpeakerId = String(speakerId).toUpperCase();
  hudState.txSpeakerColor = speakerColor;
  hudState.txTitle = tx.title ? String(tx.title).toUpperCase() : '';
  hudState.txText = String(tx.text);
  hudState.txAccent = tx.accent || speakerColor;
  hudState.txTimer = 0;
  hudState.txDuration = duration;
}

/**
 * Updates smooth HUD animations, banners, comms transmissions, boss damage trail, and graze/dash pulses.
 */
export function updateHudState(hudState, sim, events, dt, perfStats = null) {
  if (!hudState) return;
  const clampedDt = dt > 0.05 ? 0.05 : dt > 0 ? dt : 1 / 60;
  hudState.clock += clampedDt;

  // Detect new run / replay restart
  if (sim && typeof sim.tick === 'number') {
    if (sim.tick < hudState.lastTick) {
      resetHudState(hudState);
    }
    hudState.lastTick = sim.tick;
  }

  // Record frame time sample for F3 sparkline
  if (perfStats) {
    const ms = typeof perfStats.frameMs === 'number'
      ? perfStats.frameMs
      : typeof perfStats.renderMs === 'number'
        ? perfStats.renderMs
        : clampedDt * 1000;
    hudState.frameHistory[hudState.frameHistCursor] = ms;
    hudState.frameHistCursor = (hudState.frameHistCursor + 1) % FRAME_HIST_LEN;
  }

  // Decay pulses
  hudState.grazePulse = Math.max(0, hudState.grazePulse - clampedDt * 3.4);
  hudState.dashReadyFlash = Math.max(0, hudState.dashReadyFlash - clampedDt * 2.8);
  hudState.damageFlash = Math.max(0, hudState.damageFlash - clampedDt * 2.6);

  // Process events
  if (Array.isArray(events)) {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || !ev.type) continue;
      if (ev.type === 'player_graze') {
        hudState.grazePulse = 1.0;
      } else if (ev.type === 'player_hit') {
        hudState.damageFlash = 1.0;
      } else if (ev.type === 'wave_start') {
        const w = typeof ev.value === 'number' ? ev.value : (sim?.wave ?? 1);
        const isBoss = ev.isOdyssey ? Boolean(ev.isBossStage) : (w > 0 && w % 3 === 0);
        const sub = (typeof ev.id === 'string' && ev.id) ? ev.id : (sim?.waveTitle || '');
        triggerWaveBanner(hudState, w, sub, isBoss, sim);
        hudState.lastWave = w;
      } else if (ev.type === 'boss_spawn') {
        const w = sim?.wave ?? 3;
        const bName = ev.name || sim?.boss?.name || sim?.biome?.bossName || 'THE SINGULARITY ARCHITECT';
        triggerWaveBanner(hudState, w, bName, true, sim);
        hudState.lastWave = w;
      } else if (ev.type === 'transmission') {
        const key = `${sim?.tick ?? 0}|${ev.text || ''}`;
        activateTransmission(hudState, ev, key);
      }
    }
  }

  if (!sim) return;

  // Fallback sync for sim.lastTransmission (e.g., if emitted outside events batch)
  const lastTx = sim.lastTransmission;
  if (lastTx && lastTx.text && (lastTx.ttlTicks === undefined || lastTx.ttlTicks > 0)) {
    const key = `${lastTx.tick ?? sim.tick ?? 0}|${lastTx.text}`;
    if (hudState.lastTxKey !== key) {
      activateTransmission(hudState, lastTx, key);
    }
  }

  // Fallback wave-change detection in case wave_start event occurred on a skipped/init tick
  if (typeof sim.wave === 'number' && sim.wave > 0 && sim.wave !== hudState.lastWave) {
    const isBoss = Boolean(sim.boss) || sim.wave % 3 === 0;
    triggerWaveBanner(hudState, sim.wave, sim.waveTitle || '', isBoss, sim);
    hudState.lastWave = sim.wave;
  }

  // Advance wave banner timer
  if (hudState.bannerActive) {
    hudState.bannerTimer += clampedDt;
    if (hudState.bannerTimer >= hudState.bannerDuration) {
      hudState.bannerActive = false;
    }
  }

  // Advance Rift Comms transmission strip timer
  if (hudState.txActive) {
    hudState.txTimer += clampedDt;
    if (hudState.txTimer >= hudState.txDuration) {
      hudState.txActive = false;
    }
  }

  // Player Chrono-Shift blend & Dash recharge tracking
  const player = sim.player;
  if (player) {
    const chronoOn = Boolean(player.chronoActive) || (typeof sim.timeScale === 'number' && sim.timeScale < 0.9);
    const targetChrono = chronoOn ? 1 : 0;
    hudState.chronoBlend += (targetChrono - hudState.chronoBlend) * Math.min(1, clampedDt * 10);

    const dashCd = player.dashCooldown || 0;
    if (dashCd > hudState.prevDashCooldown) {
      hudState.observedDashMax = Math.max(12, dashCd);
    } else if (hudState.prevDashCooldown > 0 && dashCd === 0) {
      hudState.dashReadyFlash = 1.0;
    }
    hudState.prevDashCooldown = dashCd;
  }

  // Boss HP trailing damage indicator
  const boss = sim.boss;
  if (boss && boss.hp > 0 && boss.maxHp > 0) {
    const bossKey = boss.id ?? sim.wave;
    const ratio = Math.max(0, Math.min(1, boss.hp / boss.maxHp));
    if (hudState.lastBossId !== bossKey) {
      hudState.lastBossId = bossKey;
      hudState.bossTrailHp = ratio;
    } else if (ratio < hudState.bossTrailHp) {
      hudState.bossTrailHp += (ratio - hudState.bossTrailHp) * Math.min(1, clampedDt * 4.5);
    } else {
      hudState.bossTrailHp = ratio;
    }
  } else {
    hudState.lastBossId = null;
  }
}

/**
 * Draws diegetic player-space rings directly around the ship:
 * - Pulsing Graze boundary ring (+ Grazing Nova charge pips when owned)
 * - Phase-Dash cooldown arc, Chrono-Shift energy arc & Aegis Shield charge pips
 */
export function drawPlayerDiegeticHud(ctx, hudState, sim, reducedMotion = false) {
  const player = sim && sim.player;
  if (!player || sim.status === 'game_over') return;

  const px = player.x;
  const py = player.y;
  const pulse = hudState.grazePulse;
  const baseGrazeR = player.grazeRadius > 0 ? player.grazeRadius : PLAYER_GRAZE_RADIUS;
  const grazeR = baseGrazeR + (reducedMotion ? 0 : pulse * 4.5);

  ctx.save();

  // 1. Graze Detection Ring
  ctx.lineWidth = 1.15 + pulse * 1.45;
  ctx.strokeStyle = pulse > 0.05
    ? `rgba(110, 248, 255, ${(0.22 + pulse * 0.68).toFixed(3)})`
    : 'rgba(84, 214, 255, 0.19)';

  ctx.setLineDash([5, 6]);
  ctx.lineDashOffset = reducedMotion ? 0 : -hudState.clock * 22;
  ctx.beginPath();
  ctx.arc(px, py, grazeR, 0, TWO_PI);
  ctx.stroke();
  ctx.setLineDash([]);

  // Crisp additive flare halo right when a graze lands
  if (pulse > 0.04 && !reducedMotion) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `rgba(130, 250, 255, ${(pulse * 0.55).toFixed(3)})`;
    ctx.lineWidth = 3.2 * pulse;
    ctx.beginPath();
    ctx.arc(px, py, grazeR + 1.5, 0, TWO_PI);
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
  }

  // Optional Grazing Nova pip ring counter around graze radius matching stack threshold (10/8/6)
  const novaStacks = (player.upgrades && player.upgrades.grazing_nova) || 0;
  if (novaStacks > 0) {
    const novaThreshold = novaStacks <= 1 ? 10 : Math.max(6, 10 - (novaStacks - 1) * 2);
    const filledPips = (player.grazeNovaCounter ?? (player.grazeCount % novaThreshold)) % novaThreshold;
    const pipR = grazeR + 5.5;
    for (let k = 0; k < novaThreshold; k++) {
      const a = -HALF_PI + (k / novaThreshold) * TWO_PI;
      const sx = px + Math.cos(a) * pipR;
      const sy = py + Math.sin(a) * pipR;
      ctx.fillStyle = k < filledPips
        ? 'rgba(255, 214, 102, 0.92)'
        : 'rgba(92, 180, 224, 0.22)';
      ctx.beginPath();
      ctx.arc(sx, sy, k < filledPips ? 2.1 : 1.3, 0, TWO_PI);
      ctx.fill();
    }
  }

  // 2. Inner Twin Diegetic Arcs (Left arc = Phase-Dash cooldown, Right arc = Chrono Charge)
  const arcR = 23.5;
  const dashMax = hudState.observedDashMax > 0 ? hudState.observedDashMax : DASH_COOLDOWN_TICKS;
  const dashCd = Math.max(0, player.dashCooldown || 0);
  const dashReadyRatio = Math.max(0, Math.min(1, 1 - dashCd / dashMax));
  const isDashing = (player.dashTicks || 0) > 0;

  // Left hemisphere track (Phase-Dash)
  const dashStart = Math.PI * 0.64;
  const dashSpan = Math.PI * 0.72;
  ctx.lineCap = 'round';
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = 'rgba(30, 48, 84, 0.55)';
  ctx.beginPath();
  ctx.arc(px, py, arcR, dashStart, dashStart + dashSpan);
  ctx.stroke();

  if (dashReadyRatio > 0.01 || isDashing) {
    const readyGlow = hudState.dashReadyFlash;
    ctx.strokeStyle = isDashing
      ? '#e29eff'
      : dashReadyRatio >= 0.999
        ? (readyGlow > 0.05 ? '#ffffff' : 'rgba(184, 118, 255, 0.92)')
        : 'rgba(146, 102, 240, 0.65)';
    ctx.lineWidth = isDashing || readyGlow > 0.1 ? 3.2 : 2.3;
    ctx.beginPath();
    ctx.arc(px, py, arcR, dashStart, dashStart + dashSpan * (isDashing ? 1 : dashReadyRatio));
    ctx.stroke();
  }

  // Right hemisphere track (Chrono-Shift energy)
  const chronoMax = player.chronoMax > 0 ? player.chronoMax : CHRONO_MAX;
  const chronoVal = Math.max(0, Math.min(chronoMax, player.chrono || 0));
  const chronoRatio = chronoVal / chronoMax;
  const chronoStart = -Math.PI * 0.36;
  const chronoSpan = Math.PI * 0.72;
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = 'rgba(30, 48, 84, 0.55)';
  ctx.beginPath();
  ctx.arc(px, py, arcR, chronoStart, chronoStart + chronoSpan);
  ctx.stroke();

  if (chronoRatio > 0.01) {
    const chronoOn = Boolean(player.chronoActive);
    ctx.strokeStyle = chronoOn
      ? '#9ef4ff'
      : chronoRatio >= 0.25
        ? 'rgba(84, 224, 255, 0.85)'
        : 'rgba(84, 162, 220, 0.45)';
    ctx.lineWidth = chronoOn ? 3.2 : 2.2;
    ctx.beginPath();
    ctx.arc(px, py, arcR, chronoStart + chronoSpan * (1 - chronoRatio), chronoStart + chronoSpan);
    ctx.stroke();
  }

  // 3. Aegis Shield charge diamonds beneath inner diegetic arc
  const aegisCount = Math.min(6, player.aegisShield | 0);
  if (aegisCount > 0) {
    const spacing = 8.5;
    const startX = px - ((aegisCount - 1) * spacing) * 0.5;
    const pyBottom = py + arcR + 6.5;
    ctx.fillStyle = '#8ef8ff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 0.9;
    for (let i = 0; i < aegisCount; i++) {
      const dx = startX + i * spacing;
      ctx.beginPath();
      ctx.moveTo(dx, pyBottom - 3.2);
      ctx.lineTo(dx + 2.8, pyBottom);
      ctx.lineTo(dx, pyBottom + 3.2);
      ctx.lineTo(dx - 2.8, pyBottom);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  ctx.restore();
}

function ensureGradients(ctx, hudState) {
  if (hudState._cachedCtx === ctx && hudState._chronoGrad && hudState._damageGrad) return;
  hudState._cachedCtx = ctx;

  const cx = ARENA_W * 0.5;
  const cy = ARENA_H * 0.5;
  const innerR = ARENA_H * 0.42;
  const outerR = Math.hypot(cx, cy);

  if (typeof ctx.createRadialGradient === 'function') {
    const chronoGrad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
    chronoGrad.addColorStop(0, 'rgba(30, 130, 255, 0)');
    chronoGrad.addColorStop(0.68, 'rgba(40, 165, 255, 0.14)');
    chronoGrad.addColorStop(1, 'rgba(72, 214, 255, 0.42)');
    hudState._chronoGrad = chronoGrad;

    const damageGrad = ctx.createRadialGradient(cx, cy, innerR * 0.9, cx, cy, outerR);
    damageGrad.addColorStop(0, 'rgba(255, 42, 92, 0)');
    damageGrad.addColorStop(0.7, 'rgba(255, 42, 92, 0.12)');
    damageGrad.addColorStop(1, 'rgba(255, 48, 98, 0.44)');
    hudState._damageGrad = damageGrad;
  } else {
    hudState._chronoGrad = 'rgba(40, 165, 255, 0.16)';
    hudState._damageGrad = 'rgba(255, 48, 98, 0.20)';
  }
}

function drawChronoAndDamageVignette(ctx, hudState, sim, reducedMotion) {
  ensureGradients(ctx, hudState);

  // 1. Chrono-Shift Cool-Blue Vignette + Chromatic Border Split
  const cb = hudState.chronoBlend;
  if (cb > 0.01) {
    ctx.save();
    ctx.globalAlpha = cb * (reducedMotion ? 0.65 : 1.0);
    ctx.fillStyle = hudState._chronoGrad;
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);

    // Chromatic cyan/violet precision border rails
    const split = reducedMotion ? 1.5 : 2.5 + Math.sin(hudState.clock * 8) * 0.8;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineWidth = 2.0;

    ctx.strokeStyle = `rgba(74, 232, 255, ${(0.58 * cb).toFixed(3)})`;
    ctx.strokeRect(3, 3, ARENA_W - 6, ARENA_H - 6);

    ctx.strokeStyle = `rgba(164, 114, 255, ${(0.42 * cb).toFixed(3)})`;
    ctx.strokeRect(3 + split, 3 + split, ARENA_W - 6 - split * 2, ARENA_H - 6 - split * 2);

    // Subtle time dilation readout pill at bottom center
    const ts = sim && typeof sim.timeScale === 'number' && sim.timeScale < 0.95 ? sim.timeScale : 0.35;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = cb * 0.9;
    ctx.font = `700 11px ${MONO_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#9ef4ff';
    ctx.fillText(`CHRONO-SHIFT ACTIVE  //  ${ts.toFixed(2)}× TIME DILATION`, ARENA_W * 0.5, ARENA_H - 16);
    ctx.restore();
  }

  // 2. Hull Damage Rim Flash
  const df = hudState.damageFlash;
  if (df > 0.01) {
    ctx.save();
    ctx.globalAlpha = df * (reducedMotion ? 0.45 : 0.95);
    ctx.fillStyle = hudState._damageGrad;
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);
    ctx.restore();
  }
}

/**
 * Top-left compact Biome & Loop pill (`LOOP II · SOLAR CORONA`) + Sector progress pips
 * + Active Sector Mutator pill right beneath when `sim.activeMutator` is present.
 */
function drawBiomeAndMutatorPills(ctx, sim) {
  if (!sim) return;
  const biome = sim.biome;
  const biomeName = (biome && biome.name ? biome.name : 'KEPLER ACCRETION BELT').toUpperCase();
  const accent = (biome && (biome.accent || biome.palette?.accent)) || '#38f9ff';
  const loopCount = Math.max(1, sim.loopCount || 1);
  const isOdyssey = Boolean(sim.continuousFlow);
  const totalPips = isOdyssey ? 4 : 3;
  const activePip = isOdyssey
    ? Math.max(1, Math.min(4, sim.odysseyStage || 1))
    : Math.max(1, Math.min(3, sim.sectorInBiome || (((Math.max(1, sim.wave || 1) - 1) % 3) + 1)));

  const x = 16;
  const y = 14;
  const h = 26;
  const lvlNum = String(sim.odysseyLevel || 1).padStart(2, '0');
  const label = isOdyssey
    ? (loopCount >= 2 ? `H-${toRoman(loopCount)} · LVL ${lvlNum} · ${biomeName}` : `LEVEL ${lvlNum} · ${biomeName}`)
    : `LOOP ${toRoman(loopCount)} · ${biomeName}`;

  ctx.save();
  ctx.font = `700 11px ${MONO_FONT}`;
  const textW = measureTextWidth(ctx, label, 6.7);
  const pipsWidth = totalPips * 10 + 18;
  const pillW = Math.min(390, Math.max(196, Math.ceil(textW + pipsWidth + 24)));

  // Translucent cosmic realm header pill
  ctx.fillStyle = 'rgba(5, 9, 20, 0.72)';
  ctx.strokeStyle = hexAlpha(accent, 0.48);
  ctx.lineWidth = 1.1;
  chamferRectPath(ctx, x, y, pillW, h, 6);
  ctx.fill();
  ctx.stroke();

  // Left realm accent bar
  ctx.fillStyle = accent;
  ctx.fillRect(x + 5, y + 5, 3, h - 10);

  // Label text
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#edf7ff';
  const fitted = fitTextToWidth(ctx, label, pillW - pipsWidth - 18, 6.7);
  ctx.fillText(fitted, x + 14, y + h * 0.5 + 0.5);

  // Stage progress pips inside right side of pill (final pip = Sovereign Boss!)
  const pipBaseX = x + pillW - (totalPips * 9) - 6;
  const pipY = y + h * 0.5;
  for (let s = 0; s < totalPips; s++) {
    const filled = s < activePip;
    const isBossPip = s === totalPips - 1;
    ctx.fillStyle = filled
      ? (isBossPip ? '#ff5a88' : accent)
      : 'rgba(120, 148, 190, 0.28)';
    ctx.beginPath();
    ctx.arc(pipBaseX + s * 9, pipY, isBossPip && filled ? 3.0 : 2.3, 0, TWO_PI);
    ctx.fill();
  }

  // Beneath realm pill: show clean scientific phenomenon tag in Odyssey, or mutator in Arcade
  const subTag = isOdyssey
    ? (sim.odysseySpec?.scienceTitle || sim.biome?.subtitle || '')
    : (sim.activeMutator?.name ? `MUTATOR · ${String(sim.activeMutator.name).toUpperCase()}` : '');
  const subAccent = isOdyssey
    ? (sim.biome?.accentSecondary || accent)
    : (sim.activeMutator?.accent || '#b56bff');

  if (subTag) {
    const mutY = y + h + 6;
    const mutH = 20;
    const mutLabel = String(subTag).toUpperCase();

    ctx.font = `700 9.5px ${MONO_FONT}`;
    const mutTextW = measureTextWidth(ctx, mutLabel, 6.0);
    const mutW = Math.min(310, Math.max(132, Math.ceil(mutTextW + 26)));

    ctx.fillStyle = 'rgba(6, 9, 20, 0.62)';
    ctx.strokeStyle = hexAlpha(subAccent, 0.42);
    ctx.lineWidth = 1.0;
    roundedRectPath(ctx, x, mutY, mutW, mutH, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = subAccent;
    ctx.beginPath();
    ctx.moveTo(x + 10, mutY + mutH * 0.5 - 3.2);
    ctx.lineTo(x + 13.2, mutY + mutH * 0.5);
    ctx.lineTo(x + 10, mutY + mutH * 0.5 + 3.2);
    ctx.lineTo(x + 6.8, mutY + mutH * 0.5);
    ctx.closePath();
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#dbeafe';
    ctx.fillText(fitTextToWidth(ctx, mutLabel, mutW - 22, 6.0), x + 19, mutY + mutH * 0.5 + 0.5);
  }

  ctx.restore();
}

function drawBossHealthBar(ctx, hudState, boss, sim) {
  if (!boss || boss.hp <= 0 || boss.maxHp <= 0) return;

  const barW = 486;
  const barH = 14;
  const bx = (ARENA_W - barW) * 0.5;
  const by = 40;
  const hpRatio = Math.max(0, Math.min(1, boss.hp / boss.maxHp));
  const trailRatio = Math.max(hpRatio, Math.min(1, hudState.bossTrailHp));
  const phase = boss.phase || 1;
  const bossId = boss.bossId || boss.kind || 'architect';
  const bossName = String(boss.name || sim?.biome?.bossName || 'THE SINGULARITY ARCHITECT').toUpperCase();
  const biomeAccent = sim?.biome?.accent || boss.color || '#a86eff';
  const biomeSecondary = sim?.biome?.accentSecondary || '#38f9ff';

  // Count living pylons/nodes or active Chronos clones
  let alivePylons = 0;
  let totalPylons = 0;
  if (Array.isArray(boss.pylons)) {
    totalPylons = boss.pylons.length;
    for (let i = 0; i < totalPylons; i++) {
      const p = boss.pylons[i];
      if (p && p.alive !== false && !p.dead && (p.hp === undefined || p.hp > 0)) {
        alivePylons++;
      }
    }
  }
  const activeClones = Array.isArray(boss.clones) ? boss.clones.length : 0;

  ctx.save();

  // Dark obsidian chamfered backing panel
  const padX = 16;
  const padY = 24;
  const panelX = bx - padX;
  const panelY = by - padY;
  const panelW = barW + padX * 2;
  const panelH = barH + 36;

  ctx.fillStyle = 'rgba(7, 11, 24, 0.86)';
  ctx.beginPath();
  ctx.moveTo(panelX + 12, panelY);
  ctx.lineTo(panelX + panelW - 12, panelY);
  ctx.lineTo(panelX + panelW, panelY + 12);
  ctx.lineTo(panelX + panelW, panelY + panelH - 8);
  ctx.lineTo(panelX + panelW - 10, panelY + panelH);
  ctx.lineTo(panelX + 10, panelY + panelH);
  ctx.lineTo(panelX, panelY + panelH - 8);
  ctx.lineTo(panelX, panelY + 12);
  ctx.closePath();
  ctx.fill();

  const accent = phase >= 3 ? '#ff4e74' : phase === 2 ? biomeSecondary : biomeAccent;
  ctx.strokeStyle = hexAlpha(accent, 0.68);
  ctx.lineWidth = 1.3;
  ctx.stroke();

  // Phase pips (3 hexagonal diamonds representing Phases 1, 2, 3 remaining)
  const remainingPhases = Math.max(1, 4 - phase);
  const pipStartX = bx + barW - 8;
  for (let p = 0; p < 3; p++) {
    const px = pipStartX - p * 16;
    const py = by - 12;
    const active = p < remainingPhases;
    ctx.beginPath();
    ctx.moveTo(px, py - 5);
    ctx.lineTo(px + 5, py);
    ctx.lineTo(px, py + 5);
    ctx.lineTo(px - 5, py);
    ctx.closePath();
    if (active) {
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(40, 52, 82, 0.55)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(110, 130, 175, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // Right-aligned Phase + Pylon/Node/Clone count tag
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.font = `700 10.5px ${MONO_FONT}`;
  ctx.fillStyle = accent;
  const roman = toRoman(phase);
  let unitTag = '';
  if (alivePylons > 0) {
    const unitWord = bossId === 'leviathan'
      ? 'NODES'
      : bossId === 'sovereign'
        ? 'CROWN'
        : bossId === 'helios'
          ? 'CORONA'
          : 'PYLONS';
    unitTag = ` [${unitWord} ${alivePylons}/${totalPylons}]`;
  } else if (bossId === 'chronos' && activeClones > 0) {
    unitTag = ` [MIRAGES ${activeClones}]`;
  }
  const rightStatus = `PHASE ${roman}${unitTag}`;
  const rightStatusX = pipStartX - 46;
  ctx.fillText(rightStatus, rightStatusX, by - 12);

  // Left-aligned Boss Title (dynamically fitted so it NEVER collides with right status!)
  const rightStatusW = measureTextWidth(ctx, rightStatus, 6.4);
  const maxTitleW = Math.max(120, (rightStatusX - rightStatusW - 12) - bx);
  ctx.font = `700 12px ${MONO_FONT}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#eef7ff';
  ctx.fillText(fitTextToWidth(ctx, bossName, maxTitleW, 7.2), bx, by - 12);

  // Health Bar Track
  ctx.fillStyle = 'rgba(16, 24, 46, 0.95)';
  ctx.fillRect(bx, by, barW, barH);

  // Trailing damage bar
  if (trailRatio > hpRatio + 0.002) {
    ctx.fillStyle = 'rgba(255, 224, 150, 0.65)';
    ctx.fillRect(bx, by, barW * trailRatio, barH);
  }

  // Active HP fill (biome-themed dual-tone gradient escalating per phase)
  const fillW = barW * hpRatio;
  if (fillW > 0.5) {
    if (typeof ctx.createLinearGradient === 'function') {
      const grad = ctx.createLinearGradient(bx, by, bx + barW, by);
      if (phase >= 3) {
        grad.addColorStop(0, '#ff3562');
        grad.addColorStop(0.55, biomeAccent);
        grad.addColorStop(1, '#ffd166');
      } else if (phase === 2) {
        grad.addColorStop(0, biomeAccent);
        grad.addColorStop(1, biomeSecondary);
      } else {
        grad.addColorStop(0, biomeAccent);
        grad.addColorStop(0.65, boss.color || biomeAccent);
        grad.addColorStop(1, biomeSecondary);
      }
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = accent;
    }
    ctx.fillRect(bx, by, fillW, barH);

    // Specular highlight strip along top of bar
    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.fillRect(bx, by, fillW, 3);
  }

  // Phase threshold notches at 33.3% and 66.7%
  ctx.fillStyle = 'rgba(5, 7, 14, 0.9)';
  ctx.fillRect(bx + barW * 0.333 - 1, by, 2, barH);
  ctx.fillRect(bx + barW * 0.667 - 1, by, 2, barH);

  // Crisp bar outline
  ctx.strokeStyle = hexAlpha(accent, 0.45);
  ctx.lineWidth = 1;
  ctx.strokeRect(bx + 0.5, by + 0.5, barW - 1, barH - 1);

  ctx.restore();
}

function drawWaveBanner(ctx, hudState, reducedMotion) {
  if (!hudState.bannerActive) return;

  const t = hudState.bannerTimer / hudState.bannerDuration;
  if (t >= 1) return;

  // Smooth fade-in (0..0.16), hold (0.16..0.72), fade-out (0.72..1.0)
  let alpha = 1;
  let slideY = 0;
  if (t < 0.16) {
    const k = t / 0.16;
    const ease = 1 - (1 - k) * (1 - k) * (1 - k);
    alpha = ease;
    slideY = reducedMotion ? 0 : (1 - ease) * 14;
  } else if (t > 0.72) {
    const k = (t - 0.72) / 0.28;
    const ease = 1 - k * k;
    alpha = ease;
    slideY = reducedMotion ? 0 : -k * 8;
  }

  const cx = ARENA_W * 0.5;
  const cy = 148 + slideY;
  const accent = hudState.bannerAccent || (hudState.bannerIsBoss ? '#ff64c8' : '#5ef5ff');
  const lineW = (reducedMotion ? 220 : 120 + alpha * 140);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

  // Translucent horizontal glow strip behind text
  if (typeof ctx.createLinearGradient === 'function') {
    const stripGrad = ctx.createLinearGradient(cx - 260, cy, cx + 260, cy);
    stripGrad.addColorStop(0, 'rgba(5, 7, 14, 0)');
    stripGrad.addColorStop(0.25, 'rgba(8, 14, 30, 0.68)');
    stripGrad.addColorStop(0.75, 'rgba(8, 14, 30, 0.68)');
    stripGrad.addColorStop(1, 'rgba(5, 7, 14, 0)');
    ctx.fillStyle = stripGrad;
  } else {
    ctx.fillStyle = 'rgba(8, 14, 30, 0.68)';
  }
  ctx.fillRect(cx - 260, cy - 28, 520, 58);

  // Horizontal laser hairline rule
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(cx - lineW, cy + 4);
  ctx.lineTo(cx + lineW, cy + 4);
  ctx.stroke();

  // Main wave title
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 22px ${MONO_FONT}`;
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(5, 7, 14, 0.9)';
  ctx.strokeText(hudState.bannerTitle, cx, cy - 11);
  ctx.fillStyle = '#f2f8ff';
  ctx.fillText(hudState.bannerTitle, cx, cy - 11);

  // Subtitle
  ctx.font = `600 11px ${MONO_FONT}`;
  ctx.fillStyle = accent;
  ctx.fillText(hudState.bannerSubtitle.toUpperCase(), cx, cy + 18);

  ctx.restore();
}

/**
 * Non-blocking Rift Comms Transmission Strip (bottom-center above replay bar).
 * Displays speaker badge (`[VEX-9]`, `[ORACLE]`, `[ENTITY]`) and 1-line English transmission,
 * fading smoothly after ~4.5s without ever obstructing the player or center playfield.
 */
function drawTransmissionStrip(ctx, hudState, isReplay, showTelemetry, reducedMotion) {
  if (!hudState.txActive || !hudState.txText) return;

  const dur = hudState.txDuration > 0.2 ? hudState.txDuration : 4.5;
  const elapsed = hudState.txTimer;
  if (elapsed >= dur) return;

  const fadeIn = 0.24;
  const fadeOut = 0.68;
  let alpha = 1;
  let offsetY = 0;
  if (elapsed < fadeIn) {
    const k = elapsed / fadeIn;
    const ease = 1 - (1 - k) * (1 - k);
    alpha = ease;
    offsetY = reducedMotion ? 0 : (1 - ease) * 10;
  } else if (elapsed > dur - fadeOut) {
    const k = (dur - elapsed) / fadeOut;
    alpha = k * k;
    offsetY = reducedMotion ? 0 : (1 - k) * 6;
  }

  const speakerBadge = `[${hudState.txSpeakerId}]`;
  const speakerCol = hudState.txSpeakerColor || '#38f9ff';
  const accent = hudState.txAccent || speakerCol;
  const h = 34;

  // Keep cleanly above bottom Chrono readout AND above DOM .replay-bar during replay,
  // and shifted right of the 336px F3 telemetry panel when telemetry is toggled open.
  const maxAllowedW = showTelemetry ? 660 : 940;
  const centerX = showTelemetry ? 740 : ARENA_W * 0.5;
  const baseY = isReplay ? ARENA_H - 112 : ARENA_H - 68;
  const y = baseY + offsetY;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

  ctx.font = `700 11px ${MONO_FONT}`;
  const badgeW = Math.ceil(measureTextWidth(ctx, speakerBadge, 6.8) + 14);
  ctx.font = `600 11.5px ${MONO_FONT}`;
  const rawTextW = measureTextWidth(ctx, hudState.txText, 6.7);
  const w = Math.min(maxAllowedW, Math.max(320, Math.ceil(badgeW + rawTextW + 52)));
  const x = Math.max(16, Math.min(ARENA_W - w - 16, centerX - w * 0.5));

  // Sleek dark translucent bar
  ctx.fillStyle = 'rgba(5, 9, 22, 0.86)';
  ctx.strokeStyle = hexAlpha(accent, 0.56);
  ctx.lineWidth = 1.15;
  chamferRectPath(ctx, x, y, w, h, 7);
  ctx.fill();
  ctx.stroke();

  // Top-left accent rail
  ctx.fillStyle = accent;
  ctx.fillRect(x + 8, y + 1, Math.min(110, w * 0.25), 2);

  // Subtle remaining-time progress hairline along bottom edge
  const remainFrac = Math.max(0, 1 - elapsed / dur);
  ctx.fillStyle = hexAlpha(accent, 0.38);
  ctx.fillRect(x + 8, y + h - 2.5, (w - 16) * remainFrac, 1.5);

  // Speaker badge pill (`[VEX-9]`, `[ORACLE]`, `[ENTITY]`)
  const bx = x + 10;
  const by = y + 6;
  const bh = h - 12;
  ctx.fillStyle = hexAlpha(speakerCol, 0.18);
  ctx.strokeStyle = hexAlpha(speakerCol, 0.72);
  ctx.lineWidth = 1;
  roundedRectPath(ctx, bx, by, badgeW, bh, 4);
  ctx.fill();
  ctx.stroke();

  ctx.font = `700 10.5px ${MONO_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = speakerCol;
  ctx.fillText(speakerBadge, bx + badgeW * 0.5, y + h * 0.5 + 0.5);

  // Mini animated comms signal bars (3 tiny vertical ticks)
  const sigX = bx + badgeW + 8;
  const sigBaseY = y + h * 0.5 + 5;
  ctx.fillStyle = accent;
  for (let b = 0; b < 3; b++) {
    const wave = reducedMotion
      ? (b === 1 ? 8 : 5)
      : 3 + (0.5 + 0.5 * Math.sin(hudState.clock * 11 + b * 1.9)) * 7;
    ctx.fillRect(sigX + b * 3.5, sigBaseY - wave, 2, wave);
  }

  // Crisp 1-line English transmission message
  const msgX = sigX + 16;
  const maxMsgW = Math.max(80, x + w - msgX - 14);
  ctx.font = `600 11.5px ${MONO_FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e8f3ff';
  ctx.fillText(fitTextToWidth(ctx, hudState.txText, maxMsgW, 6.7), msgX, y + h * 0.5 + 0.5);

  ctx.restore();
}

function drawReplayBadge(ctx, hudState, sim, reducedMotion) {
  const w = 178;
  const h = 30;
  const x = ARENA_W - w - 18;
  const y = 14;

  ctx.save();

  ctx.fillStyle = 'rgba(8, 13, 28, 0.84)';
  ctx.strokeStyle = 'rgba(92, 236, 255, 0.6)';
  ctx.lineWidth = 1.2;
  roundedRectPath(ctx, x, y, w, h, 6);
  ctx.fill();
  ctx.stroke();

  // Pulsing live indicator dot
  const dotAlpha = reducedMotion ? 0.9 : 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(hudState.clock * 6));
  ctx.fillStyle = `rgba(255, 78, 128, ${dotAlpha.toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x + 15, y + h * 0.5, 4.2, 0, TWO_PI);
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `700 11px ${MONO_FONT}`;
  ctx.fillStyle = '#d8f6ff';
  ctx.fillText('REPLAY', x + 26, y + h * 0.5);

  const tickStr = `T:${String(sim?.tick ?? 0).padStart(5, '0')}`;
  ctx.textAlign = 'right';
  ctx.font = `600 10px ${MONO_FONT}`;
  ctx.fillStyle = '#73e8ff';
  ctx.fillText(tickStr, x + w - 10, y + h * 0.5);

  ctx.restore();
}

function drawTelemetryOverlay(ctx, hudState, sim, perfStats) {
  const x = 16;
  const w = 336;
  const h = 168;
  const y = ARENA_H - h - 16;

  const fps = perfStats && typeof perfStats.fps === 'number' ? perfStats.fps : 60;
  const frameMs = perfStats && typeof perfStats.frameMs === 'number'
    ? perfStats.frameMs
    : perfStats && typeof perfStats.renderMs === 'number'
      ? perfStats.renderMs
      : 0;
  const simMs = perfStats && typeof perfStats.simMs === 'number' ? perfStats.simMs : null;

  const bulletsCount = sim && Array.isArray(sim.bullets) ? sim.bullets.length : 0;
  const enemiesCount = (sim && Array.isArray(sim.enemies) ? sim.enemies.length : 0) + (sim && sim.boss && sim.boss.hp > 0 ? 1 : 0);
  const gridStats = sim && sim.grid && typeof sim.grid.stats === 'function' ? sim.grid.stats() : null;
  const gridCells = gridStats ? gridStats.activeCells : 0;
  const stateHash = sim && sim.stateHash ? String(sim.stateHash) : '--------';

  ctx.save();

  // Translucent obsidian telemetry panel
  ctx.fillStyle = 'rgba(5, 9, 20, 0.86)';
  ctx.strokeStyle = 'rgba(72, 204, 255, 0.45)';
  ctx.lineWidth = 1;
  roundedRectPath(ctx, x, y, w, h, 6);
  ctx.fill();
  ctx.stroke();

  // Header strip
  ctx.fillStyle = 'rgba(42, 130, 210, 0.18)';
  ctx.fillRect(x + 1, y + 1, w - 2, 20);

  ctx.font = `700 10px ${MONO_FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#73ecff';
  ctx.fillText('F3 TELEMETRY // ENGINE PROFILER', x + 12, y + 11);

  // Metrics rows
  ctx.font = `600 11px ${MONO_FONT}`;
  const leftX = x + 12;
  const rightX = x + w - 12;
  let rowY = y + 34;
  const step = 15;

  const fpsColor = fps >= 55 ? '#54f5b4' : fps >= 35 ? '#ffd066' : '#ff5678';
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('FPS', leftX, rowY);
  ctx.textAlign = 'right';
  ctx.fillStyle = fpsColor;
  const msText = simMs !== null
    ? `${fps.toFixed(1)} (${frameMs.toFixed(2)}ms | sim ${simMs.toFixed(2)})`
    : `${fps.toFixed(1)} (${frameMs.toFixed(2)} ms)`;
  ctx.fillText(msText, rightX, rowY);

  rowY += step;
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('ENTITIES', leftX, rowY);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#e8f4ff';
  ctx.fillText(`${bulletsCount} bul · ${enemiesCount} enm`, rightX, rowY);

  rowY += step;
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('SPATIAL GRID', leftX, rowY);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#c8a6ff';
  ctx.fillText(
    gridStats && typeof gridStats.totalInsertions === 'number'
      ? `${gridCells} cells (${gridStats.totalInsertions} ins)`
      : `${gridCells} cells`,
    rightX,
    rowY
  );

  rowY += step;
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('TICK / WAVE', leftX, rowY);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#e8f4ff';
  const loopTag = (sim?.loopCount || 1) >= 2 ? ` · L${sim.loopCount}` : '';
  ctx.fillText(`${sim?.tick ?? 0} / W${sim?.wave ?? 1}${loopTag}`, rightX, rowY);

  rowY += step;
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('HASH', leftX, rowY);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#5cf6ff';
  ctx.fillText(`0x${stateHash}`, rightX, rowY);

  // Mini live frame-time sparkline (bottom 38px)
  const gx = x + 12;
  const gy = y + h - 46;
  const gw = w - 24;
  const gh = 34;

  ctx.fillStyle = 'rgba(10, 18, 36, 0.85)';
  ctx.fillRect(gx, gy, gw, gh);

  // 16.67ms (60 FPS budget) reference line
  const budgetY = gy + gh - (16.67 / 33.33) * gh;
  ctx.strokeStyle = 'rgba(92, 246, 255, 0.26)';
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(gx, budgetY);
  ctx.lineTo(gx + gw, budgetY);
  ctx.stroke();
  ctx.setLineDash([]);

  const barW = gw / FRAME_HIST_LEN;
  for (let i = 0; i < FRAME_HIST_LEN; i++) {
    const idx = (hudState.frameHistCursor + i) % FRAME_HIST_LEN;
    const ms = hudState.frameHistory[idx];
    if (ms <= 0) continue;
    const norm = Math.min(1, ms / 33.33);
    const bh = Math.max(1, norm * gh);
    ctx.fillStyle = ms <= 16.7 ? '#4ef2b8' : ms <= 24 ? '#ffc857' : '#ff4c74';
    ctx.fillRect(gx + i * barW, gy + gh - bh, Math.max(1, barW - 1), bh);
  }

  ctx.restore();
}

/**
 * Draws full-arena screen-space overlays: Chrono vignette, damage rim,
 * Top-left Biome & Mutator pills, Boss bar, Wave banner, non-blocking Rift Comms strip,
 * Replay badge, and optional F3 telemetry panel.
 */
export function drawHudOverlay(ctx, hudState, sim, perfStats, options = {}) {
  if (!hudState) return;
  const reducedMotion = Boolean(options && options.reducedMotion);
  const showTelemetry = Boolean(options && options.showTelemetry);
  const isReplay = Boolean(options && options.isReplay);

  drawChronoAndDamageVignette(ctx, hudState, sim, reducedMotion);
  drawBiomeAndMutatorPills(ctx, sim);

  if (sim && sim.boss && sim.boss.hp > 0) {
    drawBossHealthBar(ctx, hudState, sim.boss, sim);
  }

  drawWaveBanner(ctx, hudState, reducedMotion);
  drawTransmissionStrip(ctx, hudState, isReplay, showTelemetry, reducedMotion);

  // Web browser player non-blocking Odyssey Relic Bar (keys 1 / 2 / 3 / R mid-flight!)
  if (!options?.isBroadcast && sim?.continuousFlow && sim?.liveDraft?.choices?.length > 0) {
    const ld = sim.liveDraft;
    const dx = 16;
    const dw = 330;
    const dh = 96;
    const dy = ARENA_H - dh - 16;
    const secLeft = Math.max(0, ld.ticksLeft / 60);
    const frac = Math.max(0, Math.min(1, ld.ticksLeft / Math.max(1, ld.maxTicks || 540)));
    const accent = sim.biome?.accent || '#38f9ff';

    ctx.save();
    ctx.fillStyle = 'rgba(4, 9, 22, 0.80)';
    ctx.strokeStyle = hexAlpha(accent, 0.56);
    ctx.lineWidth = 1.15;
    roundedRectPath(ctx, dx, dy, dw, dh, 8);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = 'rgba(30, 41, 59, 0.78)';
    ctx.fillRect(dx + 10, dy + 22, dw - 20, 3);
    ctx.fillStyle = accent;
    ctx.fillRect(dx + 10, dy + 22, (dw - 20) * frac, 3);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 9.5px ${MONO_FONT}`;
    ctx.fillStyle = '#7dd3fc';
    ctx.fillText('PRESS 1 / 2 / 3 · R REROLL', dx + 12, dy + 12);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fbbf24';
    ctx.fillText(`${secLeft.toFixed(1)}s`, dx + dw - 12, dy + 12);

    ctx.textAlign = 'left';
    ctx.font = `600 10.5px ${MONO_FONT}`;
    for (let i = 0; i < ld.choices.length; i += 1) {
      const u = ld.choices[i];
      ctx.fillStyle = u.tier === 2 ? '#fde68a' : '#e2e8f0';
      ctx.fillText(`[${i + 1}] ${String(u.name || '').slice(0, 30)}`, dx + 12, dy + 38 + i * 20);
    }
    ctx.restore();
  }

  if (isReplay) {
    drawReplayBadge(ctx, hudState, sim, reducedMotion);
  }

  if (showTelemetry) {
    drawTelemetryOverlay(ctx, hudState, sim, perfStats);
  }
}
