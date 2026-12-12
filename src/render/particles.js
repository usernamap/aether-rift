const MAX_RINGS = 48;
const MAX_CALLOUTS = 36;
const COMBO_MILESTONES = [10, 25, 50, 75, 100, 150, 200, 300, 500];

const DEFAULT_PALETTE = [
  '#5cf6ff', // 0: electric cyan (player / graze / plasma)
  '#ffffff', // 1: incandescent white (core flash)
  '#b86bff', // 2: quantum violet (dash / weaver / boss p1)
  '#ff4878', // 3: neon crimson (swarm / hull hit / boss p3)
  '#ffb84d', // 4: solar amber (sniper / juggernaut / nova / combo)
  '#3cf5b4', // 5: prism emerald (fractal / shards / upgrade)
  '#ff5cd8', // 6: hyper magenta (repulsor / boss p2 / laser)
  '#7ec2ff', // 7: ice blue (chrono shift)
];

const TWO_PI = Math.PI * 2;
const ALPHA_BANDS = [0.22, 0.56, 0.92];

/**
 * Pre-allocated zero-GC ring-buffer particle, shockwave ring, and floating callout system.
 */
export class ParticleSystem {
  constructor(maxParticles = 1024) {
    this.maxParticles = maxParticles;
    this.palette = DEFAULT_PALETTE.slice();
    this.colorMap = new Map();
    for (let i = 0; i < this.palette.length; i++) {
      this.colorMap.set(this.palette[i].toLowerCase(), i);
    }

    // Structure-of-Arrays particle ring buffer
    this.active = new Uint8Array(maxParticles);
    this.x = new Float32Array(maxParticles);
    this.y = new Float32Array(maxParticles);
    this.vx = new Float32Array(maxParticles);
    this.vy = new Float32Array(maxParticles);
    this.size = new Float32Array(maxParticles);
    this.life = new Float32Array(maxParticles);
    this.maxLife = new Float32Array(maxParticles);
    this.drag = new Float32Array(maxParticles);
    this.kind = new Uint8Array(maxParticles); // 0=spark streak, 1=glow orb, 2=diamond shard
    this.colorIdx = new Uint8Array(maxParticles);
    this.cursor = 0;
    this.activeCount = 0;

    // Pre-allocated shockwave ring pool
    this.ringActive = new Uint8Array(MAX_RINGS);
    this.ringX = new Float32Array(MAX_RINGS);
    this.ringY = new Float32Array(MAX_RINGS);
    this.ringStartR = new Float32Array(MAX_RINGS);
    this.ringMaxR = new Float32Array(MAX_RINGS);
    this.ringLife = new Float32Array(MAX_RINGS);
    this.ringMaxLife = new Float32Array(MAX_RINGS);
    this.ringWidth = new Float32Array(MAX_RINGS);
    this.ringColorIdx = new Uint8Array(MAX_RINGS);
    this.ringCursor = 0;
    this.activeRingCount = 0;

    // Pre-allocated floating callout text pool (mutated in-place, zero GC)
    this.callouts = new Array(MAX_CALLOUTS);
    for (let i = 0; i < MAX_CALLOUTS; i++) {
      this.callouts[i] = {
        active: false,
        x: 0,
        y: 0,
        vy: -44,
        text: '',
        color: '#5cf6ff',
        scale: 1,
        life: 0,
        maxLife: 0.9,
      };
    }
    this.calloutCursor = 0;

    // Visual-only fast xorshift32 PRNG (avoids Math.random)
    this.rngState = 0x9e3779b9;

    // Coalescing / milestone trackers
    this.grazeCalloutCooldown = 0;
    this.grazeBurstAccum = 0;
    this.chronoCalloutCooldown = 0;
    this.lastComboMilestone = 0;
    this.lastGrazeCount = 0;
  }

  nextRand() {
    let s = this.rngState | 0;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rngState = s;
    return ((s >>> 0) / 4294967296);
  }

  randRange(lo, hi) {
    return lo + (hi - lo) * this.nextRand();
  }

  resolveColor(colorOrIdx) {
    if (typeof colorOrIdx === 'number') {
      const idx = colorOrIdx | 0;
      return idx >= 0 && idx < this.palette.length ? idx : 0;
    }
    if (typeof colorOrIdx !== 'string' || !colorOrIdx) return 0;
    const key = colorOrIdx.trim().toLowerCase();
    const existing = this.colorMap.get(key);
    if (existing !== undefined) return existing;

    // Heuristic map for common simulation colors to stay within tight batched palette
    if (key.includes('ff3') || key.includes('ff4') || key.includes('f43') || key.includes('ef4') || key === 'red' || key === 'crimson') return 3;
    if (key.includes('ff5c') || key.includes('f0f') || key.includes('ec4') || key === 'magenta' || key === 'pink') return 6;
    if (key.includes('ffb') || key.includes('ffa') || key.includes('f59') || key.includes('fb9') || key === 'amber' || key === 'orange' || key === 'gold') return 4;
    if (key.includes('a85') || key.includes('b75') || key.includes('9d5') || key.includes('8b5') || key === 'violet' || key === 'purple') return 2;
    if (key.includes('34d') || key.includes('2ef') || key.includes('10b') || key.includes('4ad') || key === 'emerald' || key === 'green') return 5;
    if (key === '#fff' || key === '#ffffff' || key === 'white') return 1;

    if (this.palette.length < 16) {
      const idx = this.palette.length;
      this.palette.push(colorOrIdx);
      this.colorMap.set(key, idx);
      return idx;
    }
    return 0;
  }

  reset() {
    this.active.fill(0);
    this.ringActive.fill(0);
    this.cursor = 0;
    this.activeCount = 0;
    this.ringCursor = 0;
    this.activeRingCount = 0;
    for (let i = 0; i < MAX_CALLOUTS; i++) {
      this.callouts[i].active = false;
    }
    this.calloutCursor = 0;
    this.grazeCalloutCooldown = 0;
    this.grazeBurstAccum = 0;
    this.chronoCalloutCooldown = 0;
    this.lastComboMilestone = 0;
    this.lastGrazeCount = 0;
  }
}

export function createParticleSystem(maxParticles = 1024) {
  return new ParticleSystem(maxParticles);
}

export function resetParticleSystem(ps) {
  if (ps) ps.reset();
}

export function spawnParticle(ps, x, y, vx, vy, size, life, colorOrIdx, kind = 0, drag = 0.94) {
  const slot = ps.cursor;
  ps.cursor = (slot + 1) % ps.maxParticles;

  if (!ps.active[slot]) {
    ps.active[slot] = 1;
    ps.activeCount++;
  }

  ps.x[slot] = x;
  ps.y[slot] = y;
  ps.vx[slot] = vx;
  ps.vy[slot] = vy;
  ps.size[slot] = size;
  ps.life[slot] = life;
  ps.maxLife[slot] = life > 0.01 ? life : 0.01;
  ps.drag[slot] = drag;
  ps.kind[slot] = kind;
  ps.colorIdx[slot] = ps.resolveColor(colorOrIdx);
}

export function spawnRing(ps, x, y, startR, maxR, life, colorOrIdx, lineWidth = 2.4) {
  const slot = ps.ringCursor;
  ps.ringCursor = (slot + 1) % MAX_RINGS;

  if (!ps.ringActive[slot]) {
    ps.ringActive[slot] = 1;
    ps.activeRingCount++;
  }

  ps.ringX[slot] = x;
  ps.ringY[slot] = y;
  ps.ringStartR[slot] = startR;
  ps.ringMaxR[slot] = maxR;
  ps.ringLife[slot] = life;
  ps.ringMaxLife[slot] = life > 0.01 ? life : 0.01;
  ps.ringWidth[slot] = lineWidth;
  ps.ringColorIdx[slot] = ps.resolveColor(colorOrIdx);
}

export function spawnCallout(ps, x, y, text, color = '#5cf6ff', scale = 1.0, life = 0.95) {
  if (!text) return;
  const slot = ps.calloutCursor;
  ps.calloutCursor = (slot + 1) % MAX_CALLOUTS;
  const c = ps.callouts[slot];
  c.active = true;
  // Clamp safely inside logical arena margins so callouts never clip offscreen
  c.x = x < 64 ? 64 : x > 1216 ? 1216 : x;
  c.y = y < 48 ? 48 : y > 690 ? 690 : y;
  c.vy = -38 - scale * 12;
  c.text = text;
  c.color = color;
  c.scale = scale;
  c.life = life;
  c.maxLife = life > 0.05 ? life : 0.05;
}

function spawnBurst(ps, x, y, count, speedMin, speedMax, sizeMin, sizeMax, lifeMin, lifeMax, colorA, colorB, kind = 0, drag = 0.93) {
  for (let i = 0; i < count; i++) {
    const angle = ps.nextRand() * TWO_PI;
    const speed = ps.randRange(speedMin, speedMax);
    const size = ps.randRange(sizeMin, sizeMax);
    const life = ps.randRange(lifeMin, lifeMax);
    const col = (i & 3) === 0 ? colorB : colorA;
    spawnParticle(
      ps,
      x,
      y,
      Math.cos(angle) * speed,
      Math.sin(angle) * speed,
      size,
      life,
      col,
      kind,
      drag
    );
  }
}

/**
 * Translates simulation events into zero-GC particles, shockwaves, and floating callouts.
 * Optional 4th `sim` parameter enables automatic combo milestone & graze nova callouts.
 */
export function emitFromEvents(ps, events, reducedMotion = false, sim = null) {
  if (!ps) return;
  const density = reducedMotion ? 0.25 : 1.0;

  if (Array.isArray(events)) {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || !ev.type) continue;
      const ex = typeof ev.x === 'number' ? ev.x : (sim?.player?.x ?? 640);
      const ey = typeof ev.y === 'number' ? ev.y : (sim?.player?.y ?? 360);
      const col = ev.color ? ps.resolveColor(ev.color) : 0;

      switch (ev.type) {
        case 'player_shoot': {
          if (!reducedMotion) {
            const count = 2;
            const aim = sim?.player?.aimAngle ?? 0;
            for (let k = 0; k < count; k++) {
              const a = aim + ps.randRange(-0.42, 0.42);
              const sp = ps.randRange(130, 260);
              spawnParticle(ps, ex, ey, Math.cos(a) * sp, Math.sin(a) * sp, 1.7, 0.14, 0, 0, 0.86);
            }
          }
          break;
        }

        case 'player_dash': {
          spawnRing(ps, ex, ey, 10, reducedMotion ? 48 : 74, 0.34, 2, 2.8);
          const count = Math.max(4, Math.round(18 * density));
          spawnBurst(ps, ex, ey, count, 70, 290, 1.8, 3.4, 0.22, 0.44, 2, 0, 0, 0.90);
          break;
        }

        case 'player_hit': {
          spawnRing(ps, ex, ey, 12, reducedMotion ? 75 : 130, 0.48, 3, 3.6);
          const count = Math.max(6, Math.round(30 * density));
          spawnBurst(ps, ex, ey, count, 110, 420, 2.0, 4.2, 0.28, 0.58, 3, 1, 0, 0.91);
          spawnCallout(ps, ex, ey - 28, 'HULL HIT', '#ff547a', 1.15, 0.95);
          break;
        }

        case 'player_graze': {
          if (ev.id === 'grazing_nova' || ev.value === 'nova' || (ev.intensity && ev.intensity >= 2.0)) {
            spawnRing(ps, ex, ey, 16, 235, 0.54, 6, 4.0);
            spawnRing(ps, ex, ey, 10, 180, 0.40, 0, 2.5);
            spawnBurst(ps, ex, ey, Math.max(8, Math.round(38 * density)), 140, 470, 2.0, 3.8, 0.30, 0.62, 6, 4, 0, 0.92);
            spawnCallout(ps, ex, ey - 38, 'NOVA!', '#ffcf63', 1.42, 1.15);
            break;
          }
          const count = Math.max(2, Math.round(6 * density));
          spawnBurst(ps, ex, ey, count, 80, 220, 1.4, 2.4, 0.16, 0.30, 0, 1, 1, 0.90);
          ps.grazeBurstAccum++;
          if (ps.grazeCalloutCooldown <= 0) {
            const label = ps.grazeBurstAccum > 2 ? `+GRAZE ×${ps.grazeBurstAccum}` : '+GRAZE';
            spawnCallout(ps, ex + ps.randRange(-18, 18), ey - 22, label, '#6ff7ff', 0.88, 0.68);
            ps.grazeCalloutCooldown = 0.24;
            ps.grazeBurstAccum = 0;
          }
          break;
        }

        case 'grazing_nova':
        case 'graze_nova':
        case 'nova': {
          spawnRing(ps, ex, ey, 16, 240, 0.54, 0, 4.0);
          spawnRing(ps, ex, ey, 10, 185, 0.40, 4, 2.4);
          spawnBurst(ps, ex, ey, Math.max(8, Math.round(40 * density)), 140, 490, 2.0, 4.0, 0.32, 0.62, 0, 4, 0, 0.92);
          spawnCallout(ps, ex, ey - 36, 'NOVA!', '#ffcf63', 1.42, 1.15);
          break;
        }

        case 'chrono_start': {
          spawnRing(ps, ex, ey, 14, reducedMotion ? 110 : 210, 0.48, 7, 2.6);
          if (ps.chronoCalloutCooldown <= 0) {
            spawnCallout(ps, ex, ey - 34, 'CHRONO SHIFT', '#8ad6ff', 1.02, 0.85);
            ps.chronoCalloutCooldown = 1.6;
          }
          break;
        }

        case 'chrono_end': {
          spawnRing(ps, ex, ey, 50, 14, 0.25, 7, 1.6);
          break;
        }

        case 'enemy_spawn': {
          spawnRing(ps, ex, ey, 28, 6, 0.28, col || 2, 1.6);
          if (!reducedMotion) {
            spawnBurst(ps, ex, ey, 6, 40, 120, 1.4, 2.2, 0.18, 0.30, col || 2, 1, 1, 0.88);
          }
          break;
        }

        case 'enemy_hit': {
          const count = Math.max(2, Math.round(5 * density));
          spawnBurst(ps, ex, ey, count, 70, 210, 1.3, 2.3, 0.12, 0.24, col || 0, 1, 0, 0.89);
          break;
        }

        case 'enemy_kill': {
          const mainCol = ev.color ? col : 3;
          spawnRing(ps, ex, ey, 8, reducedMotion ? 44 : 68, 0.36, mainCol, 2.4);
          const streakCount = Math.max(4, Math.round(16 * density));
          const shardCount = Math.max(2, Math.round(6 * density));
          spawnBurst(ps, ex, ey, streakCount, 90, 340, 1.8, 3.4, 0.22, 0.48, mainCol, 1, 0, 0.92);
          spawnBurst(ps, ex, ey, shardCount, 60, 220, 2.4, 4.2, 0.28, 0.56, mainCol, 4, 2, 0.94);
          break;
        }

        case 'shard_pickup': {
          const count = Math.max(2, Math.round(6 * density));
          spawnBurst(ps, ex, ey, count, 45, 160, 1.5, 2.6, 0.16, 0.32, 5, 4, 1, 0.90);
          break;
        }

        case 'boss_spawn': {
          spawnRing(ps, ex, ey, 24, 290, 0.82, 2, 4.2);
          spawnRing(ps, ex, ey, 14, 200, 0.62, 0, 2.6);
          spawnBurst(ps, ex, ey, Math.max(12, Math.round(48 * density)), 120, 460, 2.2, 4.4, 0.4, 0.82, 2, 0, 0, 0.93);
          spawnCallout(ps, ex, ey - 76, 'SINGULARITY DETECTED', '#d18aff', 1.32, 1.55);
          break;
        }

        case 'boss_phase': {
          const phase = typeof ev.value === 'number' ? ev.value : (sim?.boss?.phase ?? 2);
          const phaseCol = phase >= 3 ? 3 : 6;
          const phaseHex = phase >= 3 ? '#ff647c' : '#ff72e0';
          spawnRing(ps, ex, ey, 20, 320, 0.78, phaseCol, 4.5);
          spawnRing(ps, ex, ey, 10, 220, 0.55, 4, 2.6);
          spawnBurst(ps, ex, ey, Math.max(14, Math.round(54 * density)), 140, 520, 2.2, 4.6, 0.38, 0.84, phaseCol, 4, 0, 0.93);
          spawnCallout(ps, ex, ey - 68, `PHASE ${phase}`, phaseHex, 1.55, 1.45);
          break;
        }

        case 'boss_pylon_break': {
          spawnRing(ps, ex, ey, 10, 118, 0.48, 4, 3.2);
          spawnBurst(ps, ex, ey, Math.max(8, Math.round(26 * density)), 110, 380, 2.0, 4.2, 0.28, 0.58, 4, 2, 2, 0.92);
          spawnCallout(ps, ex, ey - 24, 'PYLON SHATTERED', '#ffc966', 1.08, 1.05);
          break;
        }

        case 'boss_kill': {
          spawnRing(ps, ex, ey, 24, 420, 1.05, 0, 5.2);
          spawnRing(ps, ex, ey, 16, 320, 0.82, 4, 3.6);
          spawnRing(ps, ex, ey, 10, 220, 0.62, 6, 2.8);
          spawnBurst(ps, ex, ey, Math.max(20, Math.round(78 * density)), 120, 620, 2.4, 5.2, 0.45, 1.15, 4, 0, 0, 0.94);
          spawnBurst(ps, ex, ey, Math.max(10, Math.round(32 * density)), 80, 380, 3.2, 5.8, 0.55, 1.25, 6, 1, 2, 0.95);
          spawnCallout(ps, ex, ey - 44, 'ARCHITECT COLLAPSED!', '#ffe078', 1.6, 1.75);
          break;
        }

        case 'wave_clear': {
          const px = sim?.player?.x ?? 640;
          const py = sim?.player?.y ?? 360;
          spawnRing(ps, px, py, 16, 210, 0.62, 5, 2.4);
          spawnCallout(ps, 640, 210, 'WAVE CLEAR', '#5effc6', 1.32, 1.25);
          break;
        }

        case 'upgrade_pick': {
          const px = sim?.player?.x ?? ex;
          const py = sim?.player?.y ?? ey;
          const accentIdx = ev.color ? ps.resolveColor(ev.color) : 5;
          spawnRing(ps, px, py, 12, 130, 0.52, accentIdx, 2.8);
          spawnBurst(ps, px, py, Math.max(6, Math.round(22 * density)), 80, 260, 1.8, 3.4, 0.25, 0.55, accentIdx, 0, 1, 0.91);
          const rawLabel = typeof ev.id === 'string' && ev.id
            ? ev.id.replace(/_/g, ' ').toUpperCase()
            : (typeof ev.value === 'string' && ev.value.length <= 26 ? ev.value.toUpperCase() : 'UPGRADE ONLINE');
          spawnCallout(ps, px, py - 38, rawLabel, ev.color || '#66ffd0', 1.08, 1.15);
          break;
        }

        case 'well_spawn': {
          const isRepulsor = (typeof ev.value === 'number' && ev.value < 0) || ev.color === '#ff5cd8';
          spawnRing(ps, ex, ey, 14, 140, 0.54, isRepulsor ? 6 : 0, 2.2);
          break;
        }

        case 'laser_fire': {
          const count = Math.max(3, Math.round(12 * density));
          spawnBurst(ps, ex, ey, count, 90, 300, 1.6, 3.0, 0.16, 0.34, 4, 6, 0, 0.89);
          break;
        }

        case 'game_over': {
          spawnRing(ps, ex, ey, 16, 260, 0.88, 3, 4.0);
          spawnBurst(ps, ex, ey, Math.max(12, Math.round(52 * density)), 100, 480, 2.0, 4.6, 0.4, 0.95, 3, 1, 2, 0.93);
          break;
        }

        default:
          break;
      }
    }
  }

  // Automatic Combo Milestone & Grazing Nova detection from live simulation state
  if (sim && sim.player) {
    const combo = sim.player.combo | 0;
    if (combo < ps.lastComboMilestone) {
      ps.lastComboMilestone = 0;
    } else if (combo >= 10) {
      for (let m = 0; m < COMBO_MILESTONES.length; m++) {
        const milestone = COMBO_MILESTONES[m];
        if (combo >= milestone && ps.lastComboMilestone < milestone) {
          ps.lastComboMilestone = milestone;
          const px = sim.player.x;
          const py = sim.player.y;
          const tag = milestone >= 100 ? `${milestone}× OVERLORD!` : milestone >= 50 ? `${milestone}× SINGULARITY!` : `${milestone}× COMBO!`;
          spawnCallout(ps, px, py - 46, tag, '#ffd15c', milestone >= 50 ? 1.32 : 1.14, 1.15);
          spawnRing(ps, px, py, 14, 115, 0.42, 4, 2.2);
          spawnBurst(ps, px, py, Math.max(5, Math.round(16 * density)), 90, 290, 1.6, 3.2, 0.22, 0.46, 4, 0, 1, 0.92);
        }
      }
    }

    ps.lastGrazeCount = sim.player.grazeCount | 0;
  }
}

/**
 * Advances all particles, shockwaves, and floating callouts in-place with zero allocations.
 */
export function updateParticles(ps, dt) {
  if (!ps || dt <= 0) return;
  const clampedDt = dt > 0.05 ? 0.05 : dt;
  const dragExp = clampedDt * 60;

  if (ps.grazeCalloutCooldown > 0) ps.grazeCalloutCooldown -= clampedDt;
  if (ps.chronoCalloutCooldown > 0) ps.chronoCalloutCooldown -= clampedDt;

  // Update particles
  if (ps.activeCount > 0) {
    const { maxParticles, active, x, y, vx, vy, life, drag } = ps;
    let remaining = 0;
    for (let i = 0; i < maxParticles; i++) {
      if (!active[i]) continue;
      const nextLife = life[i] - clampedDt;
      if (nextLife <= 0) {
        active[i] = 0;
        continue;
      }
      life[i] = nextLife;
      const d = dragExp === 1 ? drag[i] : Math.pow(drag[i], dragExp);
      const nvx = vx[i] * d;
      const nvy = vy[i] * d;
      vx[i] = nvx;
      vy[i] = nvy;
      x[i] += nvx * clampedDt;
      y[i] += nvy * clampedDt;
      remaining++;
    }
    ps.activeCount = remaining;
  }

  // Update shockwave rings
  if (ps.activeRingCount > 0) {
    let ringsLeft = 0;
    for (let i = 0; i < MAX_RINGS; i++) {
      if (!ps.ringActive[i]) continue;
      const nl = ps.ringLife[i] - clampedDt;
      if (nl <= 0) {
        ps.ringActive[i] = 0;
        continue;
      }
      ps.ringLife[i] = nl;
      ringsLeft++;
    }
    ps.activeRingCount = ringsLeft;
  }

  // Update floating callouts
  for (let i = 0; i < MAX_CALLOUTS; i++) {
    const c = ps.callouts[i];
    if (!c.active) continue;
    c.life -= clampedDt;
    if (c.life <= 0) {
      c.active = false;
      continue;
    }
    c.y += c.vy * clampedDt;
    c.vy *= 0.94;
  }
}

/**
 * Renders additive shockwave rings, batched velocity-stretched sparks/orbs/shards,
 * and crisp floating callout text with zero shadowBlur overhead.
 */
export function drawParticles(ctx, ps) {
  if (!ps) return;

  ctx.save();

  // 1. Expanding Shockwave Rings (additive dual-stroke bloom without shadowBlur)
  if (ps.activeRingCount > 0) {
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < MAX_RINGS; i++) {
      if (!ps.ringActive[i]) continue;
      const t = 1 - ps.ringLife[i] / ps.ringMaxLife[i];
      const easeOut = 1 - (1 - t) * (1 - t) * (1 - t);
      const r = ps.ringStartR[i] + (ps.ringMaxR[i] - ps.ringStartR[i]) * easeOut;
      if (r <= 0.5) continue;

      const alpha = (1 - t) * (1 - t);
      const col = ps.palette[ps.ringColorIdx[i]] || '#5cf6ff';

      // Soft outer halo stroke
      ctx.globalAlpha = alpha * 0.28;
      ctx.strokeStyle = col;
      ctx.lineWidth = ps.ringWidth[i] * 3.1;
      ctx.beginPath();
      ctx.arc(ps.ringX[i], ps.ringY[i], r, 0, TWO_PI);
      ctx.stroke();

      // Crisp bright inner core ring
      ctx.globalAlpha = alpha * 0.92;
      ctx.lineWidth = Math.max(0.8, ps.ringWidth[i] * (1 - t * 0.5));
      ctx.beginPath();
      ctx.arc(ps.ringX[i], ps.ringY[i], r, 0, TWO_PI);
      ctx.stroke();
    }
  }

  // 2. Additive Batched Particles (3 alpha bands × palette colors = tiny draw-call count)
  if (ps.activeCount > 0) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    const { maxParticles, active, x, y, vx, vy, size, life, maxLife, kind, colorIdx, palette } = ps;
    const paletteLen = palette.length;

    // Pass A: Velocity-stretched spark streaks (kind === 0), batched per alpha band + color
    for (let band = 0; band < 3; band++) {
      ctx.globalAlpha = ALPHA_BANDS[band];
      ctx.lineWidth = band === 2 ? 2.2 : band === 1 ? 1.7 : 1.25;

      for (let c = 0; c < paletteLen; c++) {
        let started = false;
        for (let i = 0; i < maxParticles; i++) {
          if (!active[i] || kind[i] !== 0 || colorIdx[i] !== c) continue;
          const ratio = life[i] / maxLife[i];
          const pBand = ratio > 0.62 ? 2 : ratio > 0.28 ? 1 : 0;
          if (pBand !== band) continue;

          if (!started) {
            ctx.strokeStyle = palette[c];
            ctx.beginPath();
            started = true;
          }
          const px = x[i];
          const py = y[i];
          const tail = 0.028 + size[i] * 0.006;
          ctx.moveTo(px, py);
          ctx.lineTo(px - vx[i] * tail, py - vy[i] * tail);
        }
        if (started) ctx.stroke();
      }
    }

    // Pass B: Glowing orb motes (kind === 1) & diamond shards (kind === 2)
    for (let i = 0; i < maxParticles; i++) {
      if (!active[i]) continue;
      const k = kind[i];
      if (k === 0) continue;

      const ratio = life[i] / maxLife[i];
      const px = x[i];
      const py = y[i];
      const s = size[i] * (0.45 + ratio * 0.55);
      const col = palette[colorIdx[i]] || '#5cf6ff';

      if (k === 1) {
        // Layered radial glow orb (zero shadowBlur)
        ctx.fillStyle = col;
        ctx.globalAlpha = ratio * 0.28;
        ctx.beginPath();
        ctx.arc(px, py, s * 2.4, 0, TWO_PI);
        ctx.fill();

        ctx.globalAlpha = ratio * 0.92;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(px, py, s * 0.72, 0, TWO_PI);
        ctx.fill();
      } else {
        // Shattered geometric diamond shard
        ctx.globalAlpha = ratio * 0.9;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(px, py - s * 1.35);
        ctx.lineTo(px + s * 0.9, py);
        ctx.lineTo(px, py + s * 1.35);
        ctx.lineTo(px - s * 0.9, py);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  // 3. Floating Callout Texts (crisp high-contrast HUD-style pop-ups)
  ctx.globalCompositeOperation = 'source-over';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < MAX_CALLOUTS; i++) {
    const c = ps.callouts[i];
    if (!c.active) continue;

    const progress = 1 - c.life / c.maxLife;
    // Snappy pop-in over first 12%, crisp hold, smooth cubic fade-out over final 35%
    let alpha = 1;
    if (progress < 0.12) {
      alpha = progress / 0.12;
    } else if (progress > 0.65) {
      const f = (1 - progress) / 0.35;
      alpha = f * f;
    }

    const popScale = progress < 0.14
      ? c.scale * (0.72 + (progress / 0.14) * 0.38)
      : c.scale * (1.1 - Math.min(0.1, (progress - 0.14) * 0.35));

    const fontPx = Math.round(13 * popScale);
    ctx.globalAlpha = alpha;
    ctx.font = `700 ${fontPx}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = 'rgba(5, 7, 14, 0.92)';
    ctx.strokeText(c.text, c.x, c.y);
    ctx.fillStyle = c.color;
    ctx.fillText(c.text, c.x, c.y);
  }

  ctx.restore();
}
