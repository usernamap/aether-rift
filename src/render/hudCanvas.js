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
const ROMAN_PHASES = ['I', 'II', 'III', 'IV'];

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
    bannerIsBoss: false,
    bannerTimer: 0,
    bannerDuration: 2.6,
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
}

function triggerWaveBanner(hudState, waveNum, subtitle, isBoss) {
  const numStr = String(waveNum).padStart(2, '0');
  hudState.bannerActive = true;
  hudState.bannerIsBoss = Boolean(isBoss);
  hudState.bannerTitle = isBoss ? `SINGULARITY WAVE ${numStr}` : `SECTOR WAVE ${numStr}`;
  hudState.bannerSubtitle = subtitle || (isBoss ? 'THE SINGULARITY ARCHITECT APPROACHES' : 'GRAVITATIONAL ANOMALY DETECTED');
  hudState.bannerTimer = 0;
  hudState.bannerDuration = isBoss ? 3.2 : 2.5;
}

/**
 * Updates smooth HUD animations, banners, boss damage trail, and graze/dash pulses.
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
        const isBoss = w > 0 && w % 3 === 0;
        const sub = (typeof ev.id === 'string' && ev.id) ? ev.id : (sim?.waveTitle || '');
        triggerWaveBanner(hudState, w, sub, isBoss);
        hudState.lastWave = w;
      } else if (ev.type === 'boss_spawn') {
        const w = sim?.wave ?? 3;
        triggerWaveBanner(hudState, w, sim?.boss?.name || 'THE SINGULARITY ARCHITECT', true);
        hudState.lastWave = w;
      }
    }
  }

  if (!sim) return;

  // Fallback wave-change detection in case wave_start event occurred on a skipped/init tick
  if (typeof sim.wave === 'number' && sim.wave > 0 && sim.wave !== hudState.lastWave) {
    const isBoss = Boolean(sim.boss) || sim.wave % 3 === 0;
    triggerWaveBanner(hudState, sim.wave, sim.waveTitle || '', isBoss);
    hudState.lastWave = sim.wave;
  }

  // Advance wave banner timer
  if (hudState.bannerActive) {
    hudState.bannerTimer += clampedDt;
    if (hudState.bannerTimer >= hudState.bannerDuration) {
      hudState.bannerActive = false;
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
 * - Phase-Dash cooldown arc & Chrono-Shift energy arc
 */
export function drawPlayerDiegeticHud(ctx, hudState, sim, reducedMotion = false) {
  const player = sim && sim.player;
  if (!player || sim.status === 'game_over') return;

  const px = player.x;
  const py = player.y;
  const pulse = hudState.grazePulse;
  const grazeR = PLAYER_GRAZE_RADIUS + (reducedMotion ? 0 : pulse * 4.5);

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
  const chronoVal = Math.max(0, Math.min(CHRONO_MAX, player.chrono || 0));
  const chronoRatio = chronoVal / CHRONO_MAX;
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

  ctx.restore();
}

function ensureGradients(ctx, hudState) {
  if (hudState._cachedCtx === ctx && hudState._chronoGrad && hudState._damageGrad) return;
  hudState._cachedCtx = ctx;

  const cx = ARENA_W * 0.5;
  const cy = ARENA_H * 0.5;
  const innerR = ARENA_H * 0.42;
  const outerR = Math.hypot(cx, cy);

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
}

function drawChronoAndDamageVignette(ctx, hudState, reducedMotion) {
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
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = cb * 0.9;
    ctx.font = '700 11px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#9ef4ff';
    ctx.fillText('CHRONO-SHIFT ACTIVE  //  0.35× TIME DILATION', ARENA_W * 0.5, ARENA_H - 18);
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

function drawBossHealthBar(ctx, hudState, boss) {
  if (!boss || boss.hp <= 0 || boss.maxHp <= 0) return;

  const barW = 472;
  const barH = 14;
  const bx = (ARENA_W - barW) * 0.5;
  const by = 40;
  const hpRatio = Math.max(0, Math.min(1, boss.hp / boss.maxHp));
  const trailRatio = Math.max(hpRatio, Math.min(1, hudState.bossTrailHp));
  const phase = boss.phase || 1;
  const bossName = boss.name || 'THE SINGULARITY ARCHITECT';

  // Count living pylons if present
  let alivePylons = 0;
  let totalPylons = 0;
  if (Array.isArray(boss.pylons)) {
    totalPylons = boss.pylons.length;
    for (let i = 0; i < totalPylons; i++) {
      const p = boss.pylons[i];
      if (p && p.alive !== false && (p.hp === undefined || p.hp > 0)) {
        alivePylons++;
      }
    }
  }

  ctx.save();

  // Dark obsidian chamfered backing panel
  const padX = 16;
  const padY = 24;
  const panelX = bx - padX;
  const panelY = by - padY;
  const panelW = barW + padX * 2;
  const panelH = barH + 36;

  ctx.fillStyle = 'rgba(7, 11, 24, 0.84)';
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

  const accent = phase >= 3 ? '#ff4e74' : phase === 2 ? '#ff62d8' : '#a86eff';
  ctx.strokeStyle = phase >= 3
    ? 'rgba(255, 86, 122, 0.65)'
    : phase === 2
      ? 'rgba(255, 102, 220, 0.58)'
      : 'rgba(130, 170, 255, 0.5)';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // Boss Title (left) & Phase label + 3 Phase Pips (right)
  ctx.font = '700 12px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#eaf4ff';
  ctx.fillText(bossName, bx, by - 12);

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

  ctx.textAlign = 'right';
  ctx.font = '700 11px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  ctx.fillStyle = accent;
  const roman = ROMAN_PHASES[Math.min(ROMAN_PHASES.length - 1, Math.max(0, phase - 1))];
  const shieldTag = alivePylons > 0 ? `  [PYLONS ${alivePylons}/${totalPylons}]` : '';
  ctx.fillText(`PHASE ${roman}${shieldTag}`, pipStartX - 46, by - 12);

  // Health Bar Track
  ctx.fillStyle = 'rgba(16, 24, 46, 0.95)';
  ctx.fillRect(bx, by, barW, barH);

  // Trailing damage bar
  if (trailRatio > hpRatio + 0.002) {
    ctx.fillStyle = 'rgba(255, 224, 150, 0.65)';
    ctx.fillRect(bx, by, barW * trailRatio, barH);
  }

  // Active HP fill (sleek horizontal dual-tone gradient)
  const fillW = barW * hpRatio;
  if (fillW > 0.5) {
    const grad = ctx.createLinearGradient(bx, by, bx + barW, by);
    if (phase >= 3) {
      grad.addColorStop(0, '#ff3562');
      grad.addColorStop(1, '#ffb84d');
    } else if (phase === 2) {
      grad.addColorStop(0, '#9f4dff');
      grad.addColorStop(1, '#ff5cd6');
    } else {
      grad.addColorStop(0, '#3be8ff');
      grad.addColorStop(0.55, '#8f62ff');
      grad.addColorStop(1, '#d95cff');
    }
    ctx.fillStyle = grad;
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
  ctx.strokeStyle = 'rgba(190, 226, 255, 0.35)';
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
  const isBoss = hudState.bannerIsBoss;
  const accent = isBoss ? '#ff64c8' : '#5ef5ff';
  const lineW = (reducedMotion ? 220 : 120 + alpha * 140);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

  // Translucent horizontal glow strip behind text
  const stripGrad = ctx.createLinearGradient(cx - 260, cy, cx + 260, cy);
  stripGrad.addColorStop(0, 'rgba(5, 7, 14, 0)');
  stripGrad.addColorStop(0.25, 'rgba(8, 14, 30, 0.68)');
  stripGrad.addColorStop(0.75, 'rgba(8, 14, 30, 0.68)');
  stripGrad.addColorStop(1, 'rgba(5, 7, 14, 0)');
  ctx.fillStyle = stripGrad;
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
  ctx.font = '800 22px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(5, 7, 14, 0.9)';
  ctx.strokeText(hudState.bannerTitle, cx, cy - 11);
  ctx.fillStyle = '#f2f8ff';
  ctx.fillText(hudState.bannerTitle, cx, cy - 11);

  // Subtitle
  ctx.font = '600 11px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  ctx.fillStyle = accent;
  ctx.fillText(hudState.bannerSubtitle.toUpperCase(), cx, cy + 18);

  ctx.restore();
}

function drawReplayBadge(ctx, hudState, sim, reducedMotion) {
  const w = 178;
  const h = 30;
  const x = ARENA_W - w - 18;
  const y = 18;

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
  ctx.font = '700 11px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  ctx.fillStyle = '#d8f6ff';
  ctx.fillText('REPLAY', x + 26, y + h * 0.5);

  const tickStr = `T:${String(sim?.tick ?? 0).padStart(5, '0')}`;
  ctx.textAlign = 'right';
  ctx.font = '600 10px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  ctx.fillStyle = '#73e8ff';
  ctx.fillText(tickStr, x + w - 10, y + h * 0.5);

  ctx.restore();
}

function drawTelemetryOverlay(ctx, hudState, sim, perfStats) {
  const x = 16;
  const w = 246;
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

  ctx.font = '700 10px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#73ecff';
  ctx.fillText('F3 TELEMETRY // ENGINE PROFILER', x + 9, y + 11);

  // Metrics rows
  ctx.font = '600 11px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
  const leftX = x + 10;
  const rightX = x + w - 10;
  let rowY = y + 34;
  const step = 15;

  const fpsColor = fps >= 55 ? '#54f5b4' : fps >= 35 ? '#ffd066' : '#ff5678';
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('FPS / FRAME', leftX, rowY);
  ctx.textAlign = 'right';
  ctx.fillStyle = fpsColor;
  const msText = simMs !== null
    ? `${fps.toFixed(1)}  (${frameMs.toFixed(2)}ms | sim ${simMs.toFixed(2)})`
    : `${fps.toFixed(1)}  (${frameMs.toFixed(2)} ms)`;
  ctx.fillText(msText, rightX, rowY);

  rowY += step;
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('BULLETS / ENEMIES', leftX, rowY);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#e8f4ff';
  ctx.fillText(`${bulletsCount} / ${enemiesCount}`, rightX, rowY);

  rowY += step;
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('SPATIAL GRID CELLS', leftX, rowY);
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
  ctx.fillText(`${sim?.tick ?? 0} / W${sim?.wave ?? 1}`, rightX, rowY);

  rowY += step;
  ctx.fillStyle = '#8fa9cc';
  ctx.textAlign = 'left';
  ctx.fillText('STATE HASH', leftX, rowY);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#5cf6ff';
  ctx.fillText(`0x${stateHash}`, rightX, rowY);

  // Mini live frame-time sparkline (bottom 38px)
  const gx = x + 10;
  const gy = y + h - 46;
  const gw = w - 20;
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
 * Boss bar, Wave banner, Replay badge, and optional F3 telemetry panel.
 */
export function drawHudOverlay(ctx, hudState, sim, perfStats, options = {}) {
  if (!hudState) return;
  const reducedMotion = Boolean(options && options.reducedMotion);
  const showTelemetry = Boolean(options && options.showTelemetry);
  const isReplay = Boolean(options && options.isReplay);

  drawChronoAndDamageVignette(ctx, hudState, reducedMotion);

  if (sim && sim.boss && sim.boss.hp > 0) {
    drawBossHealthBar(ctx, hudState, sim.boss);
  }

  drawWaveBanner(ctx, hudState, reducedMotion);

  if (isReplay) {
    drawReplayBadge(ctx, hudState, sim, reducedMotion);
  }

  if (showTelemetry) {
    drawTelemetryOverlay(ctx, hudState, sim, perfStats);
  }
}
