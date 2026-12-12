import {
  ARENA_W,
  ARENA_H,
  PLAYER_RADIUS,
  FIXED_DT,
} from '../engine/constants.js';
import {
  createSpacetimeGrid,
  addGridImpulse,
  updateSpacetimeGrid,
  drawSpacetimeGrid,
} from './spacetimeGrid.js';
import {
  createParticleSystem,
  resetParticleSystem,
  emitFromEvents,
  updateParticles,
  drawParticles,
} from './particles.js';
import {
  createHudState,
  resetHudState,
  updateHudState,
  drawPlayerDiegeticHud,
  drawHudOverlay,
} from './hudCanvas.js';

const TWO_PI = Math.PI * 2;
const MAX_AFTERIMAGES = 16;
const STAR_COUNT = 132;
const DEFAULT_OPTIONS = Object.freeze({
  reducedMotion: false,
  showTelemetry: false,
  isReplay: false,
});

// ---------------------------------------------------------------------------
// Offscreen Pre-Baked Sprite & Backdrop Cache (Zero shadowBlur in hot loops!)
// ---------------------------------------------------------------------------

function makeOffscreenCanvas(w, h) {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  return null;
}

function parseHexToRgb(hex) {
  if (typeof hex !== 'string') return { r: 92, g: 246, b: 255 };
  let clean = hex.trim();
  if (clean.startsWith('#')) clean = clean.slice(1);
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  if (clean.length !== 6) return { r: 92, g: 246, b: 255 };
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) return { r: 92, g: 246, b: 255 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function createSpriteCache() {
  return {
    backdrop: null,
    enemyBullets: new Map(),
    playerBolts: new Map(),
    glowBlobs: new Map(),
    riftWake: null,
    shardGem: null,
  };
}

function getBackdropCanvas(cache) {
  if (cache.backdrop) return cache.backdrop;
  const c = makeOffscreenCanvas(ARENA_W, ARENA_H);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;

  // Deep obsidian void base
  g.fillStyle = '#05070e';
  g.fillRect(0, 0, ARENA_W, ARENA_H);

  // Subtle multi-pocket cosmic nebula washes (baked once, zero per-frame gradient cost)
  const neb1 = g.createRadialGradient(260, 170, 10, 260, 170, 440);
  neb1.addColorStop(0, 'rgba(24, 52, 118, 0.22)');
  neb1.addColorStop(0.55, 'rgba(13, 24, 62, 0.09)');
  neb1.addColorStop(1, 'rgba(5, 7, 14, 0)');
  g.fillStyle = neb1;
  g.fillRect(0, 0, ARENA_W, ARENA_H);

  const neb2 = g.createRadialGradient(1020, 560, 10, 1020, 560, 460);
  neb2.addColorStop(0, 'rgba(68, 22, 118, 0.20)');
  neb2.addColorStop(0.55, 'rgba(30, 12, 58, 0.08)');
  neb2.addColorStop(1, 'rgba(5, 7, 14, 0)');
  g.fillStyle = neb2;
  g.fillRect(0, 0, ARENA_W, ARENA_H);

  const neb3 = g.createRadialGradient(640, 350, 20, 640, 350, 520);
  neb3.addColorStop(0, 'rgba(10, 46, 68, 0.14)');
  neb3.addColorStop(1, 'rgba(5, 7, 14, 0)');
  g.fillStyle = neb3;
  g.fillRect(0, 0, ARENA_W, ARENA_H);

  cache.backdrop = c;
  return c;
}

function getEnemyBulletSprite(cache, colorHex) {
  const key = colorHex || '#ff4f8b';
  let sprite = cache.enemyBullets.get(key);
  if (sprite) return sprite;

  const size = 48;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size, size);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;

  const { r, g: gr, b } = parseHexToRgb(key);

  // Soft wide additive neon halo
  const halo = g.createRadialGradient(half, half, 2, half, half, half - 1);
  halo.addColorStop(0, `rgba(${r}, ${gr}, ${b}, 0.95)`);
  halo.addColorStop(0.28, `rgba(${r}, ${gr}, ${b}, 0.58)`);
  halo.addColorStop(0.58, `rgba(${r}, ${gr}, ${b}, 0.18)`);
  halo.addColorStop(1, `rgba(${r}, ${gr}, ${b}, 0)`);
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  // Crisp saturated mid ring
  g.fillStyle = `rgba(${r}, ${gr}, ${b}, 0.95)`;
  g.beginPath();
  g.arc(half, half, 8.2, 0, TWO_PI);
  g.fill();

  // Incandescent pure-white center core (readable in dense bullet hell!)
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(half, half, 4.6, 0, TWO_PI);
  g.fill();

  cache.enemyBullets.set(key, c);
  return c;
}

function getPlayerBoltSprite(cache, colorHex) {
  const key = colorHex || '#5cf6ff';
  let sprite = cache.playerBolts.get(key);
  if (sprite) return sprite;

  const w = 64;
  const h = 32;
  const cy = h * 0.5;
  const c = makeOffscreenCanvas(w, h);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;

  const { r, g: gr, b } = parseHexToRgb(key);

  // Soft elongated outer glow
  const outer = g.createRadialGradient(w * 0.6, cy, 2, w * 0.52, cy, w * 0.48);
  outer.addColorStop(0, `rgba(${r}, ${gr}, ${b}, 0.85)`);
  outer.addColorStop(0.45, `rgba(${r}, ${gr}, ${b}, 0.28)`);
  outer.addColorStop(1, `rgba(${r}, ${gr}, ${b}, 0)`);
  g.fillStyle = outer;
  g.fillRect(0, 0, w, h);

  // Tapered plasma lance body
  const bodyGrad = g.createLinearGradient(8, cy, w - 6, cy);
  bodyGrad.addColorStop(0, `rgba(${r}, ${gr}, ${b}, 0)`);
  bodyGrad.addColorStop(0.35, `rgba(${r}, ${gr}, ${b}, 0.92)`);
  bodyGrad.addColorStop(1, '#ffffff');
  g.fillStyle = bodyGrad;
  g.beginPath();
  g.moveTo(w - 6, cy);
  g.lineTo(w * 0.52, cy - 4.8);
  g.lineTo(8, cy);
  g.lineTo(w * 0.52, cy + 4.8);
  g.closePath();
  g.fill();

  // Bright core filament
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.ellipse(w * 0.64, cy, 11, 2.2, 0, 0, TWO_PI);
  g.fill();

  cache.playerBolts.set(key, c);
  return c;
}

function getGlowBlobSprite(cache, colorHex) {
  const key = colorHex || '#5cf6ff';
  let sprite = cache.glowBlobs.get(key);
  if (sprite) return sprite;

  const size = 96;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size, size);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;

  const { r, g: gr, b } = parseHexToRgb(key);
  const grad = g.createRadialGradient(half, half, 2, half, half, half);
  grad.addColorStop(0, `rgba(${r}, ${gr}, ${b}, 0.62)`);
  grad.addColorStop(0.35, `rgba(${r}, ${gr}, ${b}, 0.24)`);
  grad.addColorStop(0.7, `rgba(${r}, ${gr}, ${b}, 0.07)`);
  grad.addColorStop(1, `rgba(${r}, ${gr}, ${b}, 0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);

  cache.glowBlobs.set(key, c);
  return c;
}

function getRiftWakeSprite(cache) {
  if (cache.riftWake) return cache.riftWake;
  const size = 64;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size, size);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;

  const halo = g.createRadialGradient(half, half, 3, half, half, half);
  halo.addColorStop(0, 'rgba(218, 174, 255, 0.92)');
  halo.addColorStop(0.35, 'rgba(155, 86, 255, 0.55)');
  halo.addColorStop(0.72, 'rgba(72, 212, 255, 0.16)');
  halo.addColorStop(1, 'rgba(72, 212, 255, 0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  g.strokeStyle = 'rgba(220, 248, 255, 0.85)';
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(half, half, 12, 0, TWO_PI);
  g.stroke();

  cache.riftWake = c;
  return c;
}

function getShardSprite(cache) {
  if (cache.shardGem) return cache.shardGem;
  const size = 40;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size, size);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;

  const halo = g.createRadialGradient(half, half, 1, half, half, half);
  halo.addColorStop(0, 'rgba(116, 255, 246, 0.72)');
  halo.addColorStop(0.45, 'rgba(54, 242, 206, 0.24)');
  halo.addColorStop(1, 'rgba(54, 242, 206, 0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  cache.shardGem = c;
  return c;
}

// ---------------------------------------------------------------------------
// Deterministic Parallax Starfield
// ---------------------------------------------------------------------------

function createStarfield(count = STAR_COUNT) {
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const r = new Float32Array(count);
  const depth = new Float32Array(count);
  const phase = new Float32Array(count);
  const tint = new Uint8Array(count); // 0=silver-blue, 1=cyan, 2=violet

  let s = 0x51f29a3d;
  const next = () => {
    s |= 0;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };

  for (let i = 0; i < count; i++) {
    x[i] = next() * ARENA_W;
    y[i] = next() * ARENA_H;
    const layer = i % 3;
    depth[i] = layer === 0 ? 0.008 : layer === 1 ? 0.018 : 0.032;
    r[i] = layer === 0 ? 0.85 : layer === 1 ? 1.25 : 1.75;
    phase[i] = next() * TWO_PI;
    tint[i] = (i % 7 === 0) ? 1 : (i % 11 === 0) ? 2 : 0;
  }

  return { count, x, y, r, depth, phase, tint };
}

function drawStarfield(ctx, stars, player, clock, reducedMotion) {
  const pxOff = player ? (player.x - ARENA_W * 0.5) : 0;
  const pyOff = player ? (player.y - ARENA_H * 0.5) : 0;

  ctx.save();
  for (let i = 0; i < stars.count; i++) {
    const d = reducedMotion ? 0 : stars.depth[i];
    let sx = stars.x[i] - pxOff * d;
    let sy = stars.y[i] - pyOff * d;
    if (sx < 0) sx += ARENA_W;
    else if (sx >= ARENA_W) sx -= ARENA_W;
    if (sy < 0) sy += ARENA_H;
    else if (sy >= ARENA_H) sy -= ARENA_H;

    const twinkle = reducedMotion ? 0.55 : 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(clock * (1.2 + stars.depth[i] * 55) + stars.phase[i]));
    const t = stars.tint[i];
    ctx.fillStyle = t === 1
      ? `rgba(124, 242, 255, ${twinkle.toFixed(3)})`
      : t === 2
        ? `rgba(196, 152, 255, ${twinkle.toFixed(3)})`
        : `rgba(182, 206, 245, ${(twinkle * 0.78).toFixed(3)})`;

    const rad = stars.r[i];
    ctx.fillRect(sx - rad * 0.5, sy - rad * 0.5, rad, rad);
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Entity Renderers
// ---------------------------------------------------------------------------

function drawArenaFrame(ctx, sim, chronoRatio) {
  const hasBoss = Boolean(sim && sim.boss && sim.boss.hp > 0);
  const borderCol = chronoRatio > 0.35
    ? 'rgba(92, 238, 255, 0.42)'
    : hasBoss
      ? 'rgba(182, 108, 255, 0.38)'
      : 'rgba(64, 146, 232, 0.28)';
  const cornerCol = chronoRatio > 0.35
    ? '#7df6ff'
    : hasBoss
      ? '#d47cff'
      : '#56d4ff';

  ctx.save();
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(1, 1, ARENA_W - 2, ARENA_H - 2);

  // Precision sci-fi corner L-brackets
  const len = 24;
  ctx.strokeStyle = cornerCol;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  // Top-left
  ctx.moveTo(2, len);
  ctx.lineTo(2, 2);
  ctx.lineTo(len, 2);
  // Top-right
  ctx.moveTo(ARENA_W - len, 2);
  ctx.lineTo(ARENA_W - 2, 2);
  ctx.lineTo(ARENA_W - 2, len);
  // Bottom-left
  ctx.moveTo(2, ARENA_H - len);
  ctx.lineTo(2, ARENA_H - 2);
  ctx.lineTo(len, ARENA_H - 2);
  // Bottom-right
  ctx.moveTo(ARENA_W - len, ARENA_H - 2);
  ctx.lineTo(ARENA_W - 2, ARENA_H - 2);
  ctx.lineTo(ARENA_W - 2, ARENA_H - len);
  ctx.stroke();
  ctx.restore();
}

function drawGravityWells(ctx, cache, wells, clock, reducedMotion) {
  if (!Array.isArray(wells) || wells.length === 0) return;

  for (let i = 0; i < wells.length; i++) {
    const w = wells[i];
    if (!w || w.dead) continue;

    let lifeScale = 1;
    if (typeof w.ttlTicks === 'number' && w.ttlTicks < 24) {
      lifeScale = Math.max(0, w.ttlTicks / 24);
    }
    if (typeof w.age === 'number' && w.age < 15) {
      lifeScale = Math.min(lifeScale, Math.max(0.1, w.age / 15));
    }
    if (lifeScale <= 0.02) continue;

    const isAttractor = w.sign >= 0;
    const primary = isAttractor ? '#4df0ff' : '#ff6b4a';
    const secondary = isAttractor ? '#9f5cff' : '#ff4ec8';
    const wellR = (w.radius > 0 ? w.radius : 145) * lifeScale;
    const coreR = (isAttractor ? 16 : 14) * lifeScale;
    const rot = reducedMotion ? 0 : clock * (isAttractor ? 1.85 : -2.1) + (w.id || i) * 1.1;

    ctx.save();
    ctx.translate(w.x, w.y);

    // 1. Volumetric additive ambient glow stamp
    const glow = getGlowBlobSprite(cache, isAttractor ? '#7b4dff' : '#ff5a6e');
    if (glow) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.52 * lifeScale;
      const gSize = wellR * 1.45;
      ctx.drawImage(glow, -gSize * 0.5, -gSize * 0.5, gSize, gSize);
    }

    // 2. Outer influence horizon dashed ring
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 0.24 * lifeScale;
    ctx.strokeStyle = primary;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([6, 9]);
    ctx.beginPath();
    ctx.arc(0, 0, wellR * 0.66, 0, TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);

    // 3. Swirling accretion disk rings (additive)
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.72 * lifeScale;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 2.0;
    for (let ring = 0; ring < 2; ring++) {
      const rr = coreR * (1.75 + ring * 0.95);
      const a0 = rot * (ring === 0 ? 1.3 : -0.85) + ring * 1.7;
      ctx.beginPath();
      ctx.arc(0, 0, rr, a0, a0 + Math.PI * 1.15);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, rr, a0 + Math.PI * 1.38, a0 + Math.PI * 1.82);
      ctx.stroke();
    }

    // Polarity chevrons (inward for attractor, outward for repulsor)
    ctx.strokeStyle = primary;
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.62 * lifeScale;
    const chevR = coreR * 2.25;
    for (let k = 0; k < 4; k++) {
      const a = rot * 0.5 + (k * Math.PI * 0.5);
      const dir = isAttractor ? -1 : 1;
      const cx = Math.cos(a) * chevR;
      const cy = Math.sin(a) * chevR;
      const tx = -Math.sin(a) * 4.5;
      const ty = Math.cos(a) * 4.5;
      const rx = Math.cos(a) * 5 * dir;
      const ry = Math.sin(a) * 5 * dir;
      ctx.beginPath();
      ctx.moveTo(cx - rx + tx, cy - ry + ty);
      ctx.lineTo(cx + rx, cy + ry);
      ctx.lineTo(cx - rx - tx, cy - ry - ty);
      ctx.stroke();
    }

    // 4. Event-Horizon Singularity Core
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = lifeScale;
    if (isAttractor) {
      // Pitch-black singularity disc with incandescent photon sphere
      ctx.fillStyle = '#02040a';
      ctx.beginPath();
      ctx.arc(0, 0, coreR, 0, TWO_PI);
      ctx.fill();

      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = '#c4fbff';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, coreR + 0.8, 0, TWO_PI);
      ctx.stroke();

      ctx.strokeStyle = '#9f5cff';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, coreR + 4.2, rot, rot + Math.PI * 1.4);
      ctx.stroke();
    } else {
      // Radiant white-hole repulsor core
      ctx.fillStyle = '#ff5a78';
      ctx.beginPath();
      ctx.arc(0, 0, coreR * 0.92, 0, TWO_PI);
      ctx.fill();

      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = '#fff3df';
      ctx.beginPath();
      ctx.arc(0, 0, coreR * 0.52, 0, TWO_PI);
      ctx.fill();

      ctx.strokeStyle = '#ff9c66';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(0, 0, coreR + 3.5, 0, TWO_PI);
      ctx.stroke();
    }

    ctx.restore();
  }
}

function drawLasers(ctx, cache, lasers, clock, reducedMotion) {
  if (!Array.isArray(lasers) || lasers.length === 0) return;

  ctx.save();
  for (let i = 0; i < lasers.length; i++) {
    const l = lasers[i];
    if (!l || l.dead) continue;

    const x1 = l.x1 ?? l.x ?? 0;
    const y1 = l.y1 ?? l.y ?? 0;
    const angle = l.angle ?? Math.atan2((l.y2 ?? y1) - y1, (l.x2 ?? x1) - x1);
    const len = l.length ?? 1500;
    const x2 = l.x2 !== undefined ? l.x2 : x1 + Math.cos(angle) * len;
    const y2 = l.y2 !== undefined ? l.y2 : y1 + Math.sin(angle) * len;
    const col = l.color || '#ff3b6b';
    const baseW = l.width || 10;
    const state = l.state || (l.active ? 'active' : 'telegraph');

    if (state === 'telegraph') {
      const maxT = l.maxTelegraphTicks || 50;
      const remT = l.telegraphTicks ?? maxT;
      const progress = Math.max(0, Math.min(1, 1 - remT / maxT));
      const blink = reducedMotion ? 0.7 : 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(clock * (14 + progress * 24)));

      // Converging lock-on guide rails closing onto beam axis
      const spread = (1 - progress) * (baseW * 1.9 + 6);
      const nx = -Math.sin(angle) * spread;
      const ny = Math.cos(angle) * spread;

      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = col;
      ctx.globalAlpha = (0.2 + progress * 0.45) * blink;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x1 + nx, y1 + ny);
      ctx.lineTo(x2 + nx, y2 + ny);
      ctx.moveTo(x1 - nx, y1 - ny);
      ctx.lineTo(x2 - nx, y2 - ny);
      ctx.stroke();

      // Central dashed targeting laser sightline
      ctx.strokeStyle = progress > 0.78 ? '#ffe28a' : col;
      ctx.globalAlpha = 0.45 + progress * 0.5;
      ctx.lineWidth = 1.2 + progress * 1.6;
      ctx.setLineDash([12, 8]);
      ctx.lineDashOffset = reducedMotion ? 0 : -clock * 140;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Charging muzzle focus ring
      ctx.globalAlpha = 0.4 + progress * 0.6;
      ctx.strokeStyle = '#ffcf70';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(x1, y1, 6 + (1 - progress) * 16, 0, TWO_PI);
      ctx.stroke();
    } else {
      // 'active' or 'fade' beam
      let intensity = 1;
      if (state === 'fade') {
        const maxF = l.maxFadeTicks || 12;
        intensity = Math.max(0, Math.min(1, (l.fadeTicks ?? 0) / maxF));
      }
      const jitter = (state === 'active' && !reducedMotion)
        ? 0.9 + 0.2 * Math.sin(clock * 65 + i * 3.1)
        : 1;
      const w = baseW * intensity * jitter;

      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';

      // Layer 1: wide outer plasma bloom
      ctx.globalAlpha = 0.28 * intensity;
      ctx.strokeStyle = col;
      ctx.lineWidth = w * 3.2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // Layer 2: vivid mid plasma beam
      ctx.globalAlpha = 0.85 * intensity;
      ctx.lineWidth = w * 1.3;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // Layer 3: sizzling pure-white inner filament
      ctx.globalAlpha = 0.96 * intensity;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.5, w * 0.5);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // Muzzle flare stamp
      const flare = getGlowBlobSprite(cache, col);
      if (flare) {
        const fSize = (baseW * 5.2 + 24) * intensity;
        ctx.globalAlpha = 0.85 * intensity;
        ctx.drawImage(flare, x1 - fSize * 0.5, y1 - fSize * 0.5, fSize, fSize);
      }
    }
  }
  ctx.restore();
}

function drawPolygonPath(ctx, sides, radius, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (i * TWO_PI) / sides;
    const px = Math.cos(a) * radius;
    const py = Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawEnemyMiniHp(ctx, x, y, radius, hp, maxHp, color) {
  if (!maxHp || hp >= maxHp || hp <= 0) return;
  const w = Math.max(24, radius * 1.75);
  const h = 3.5;
  const bx = x - w * 0.5;
  const by = y + radius + 7;
  const ratio = Math.max(0, Math.min(1, hp / maxHp));

  ctx.fillStyle = 'rgba(5, 8, 18, 0.82)';
  ctx.fillRect(bx - 1, by - 1, w + 2, h + 2);
  ctx.fillStyle = color;
  ctx.fillRect(bx, by, w * ratio, h);
}

function drawEnemies(ctx, cache, enemies, hitFlashMap, clock, reducedMotion) {
  if (!Array.isArray(enemies) || enemies.length === 0) return;

  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e || e.dead) continue;

    const r = e.radius > 0 ? e.radius : 15;
    const col = e.color || '#ff4f8b';
    const isFlashing = (e.hitFlashTicks > 0) || (hitFlashMap.get(e.id) > 0);
    const strokeCol = isFlashing ? '#ffffff' : col;
    const fillCore = isFlashing ? 'rgba(255, 255, 255, 0.72)' : '#090e1f';

    // Warp-in spawn scale animation
    let spawnScale = 1;
    if (e.spawnAnimTicks > 0) {
      const p = Math.max(0, Math.min(1, 1 - e.spawnAnimTicks / 16));
      spawnScale = 0.28 + 0.72 * (1 - (1 - p) * (1 - p));
    }

    ctx.save();
    ctx.translate(e.x, e.y);

    // Subtle additive glow stamp behind enemy (zero shadowBlur)
    const glow = getGlowBlobSprite(cache, isFlashing ? '#ffffff' : col);
    if (glow) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = isFlashing ? 0.55 : 0.28;
      const gs = r * 3.4 * spawnScale;
      ctx.drawImage(glow, -gs * 0.5, -gs * 0.5, gs, gs);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }

    // Spawn teleport ring
    if (e.spawnAnimTicks > 0) {
      const frac = e.spawnAnimTicks / 16;
      ctx.strokeStyle = col;
      ctx.globalAlpha = frac * 0.75;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, r * (1 + frac * 1.4), 0, TWO_PI);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    ctx.scale(spawnScale, spawnScale);

    const heading = typeof e.angle === 'number' && (e.kind === 'sniper' || e.angle !== 0)
      ? e.angle
      : (e.vx || e.vy)
        ? Math.atan2(e.vy, e.vx)
        : 0;

    switch (e.kind) {
      case 'swarm': {
        // Sleek razor diamond oriented along flight vector
        ctx.rotate(heading);
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(r * 1.25, 0);
        ctx.lineTo(0, -r * 0.85);
        ctx.lineTo(-r * 1.05, 0);
        ctx.lineTo(0, r * 0.85);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Inner hot chevron core
        ctx.fillStyle = isFlashing ? '#ffffff' : '#ff8fb8';
        ctx.beginPath();
        ctx.moveTo(r * 0.55, 0);
        ctx.lineTo(-r * 0.2, -r * 0.34);
        ctx.lineTo(-r * 0.02, 0);
        ctx.lineTo(-r * 0.2, r * 0.34);
        ctx.closePath();
        ctx.fill();
        break;
      }

      case 'sniper': {
        // Predatory needle-dagger silhouette + subtle pre-shot charge sightline
        ctx.rotate(heading);

        // Pre-charge glint sightline when sniper is close to firing laser
        if (!reducedMotion && e.specialInterval > 0 && e.specialTimer > 0 && e.specialTimer < 0.75) {
          const charge = 1 - e.specialTimer / 0.75;
          ctx.globalCompositeOperation = 'lighter';
          ctx.strokeStyle = `rgba(255, 190, 74, ${(0.18 + charge * 0.45).toFixed(3)})`;
          ctx.lineWidth = 1 + charge;
          ctx.setLineDash([6, 8]);
          ctx.beginPath();
          ctx.moveTo(r * 1.5, 0);
          ctx.lineTo(r * 1.5 + 180 + charge * 260, 0);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalCompositeOperation = 'source-over';
        }

        // Long razor needle hull
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(r * 1.65, 0);
        ctx.lineTo(-r * 0.35, -r * 0.42);
        ctx.lineTo(-r * 1.05, -r * 0.92);
        ctx.lineTo(-r * 0.65, 0);
        ctx.lineTo(-r * 1.05, r * 0.92);
        ctx.lineTo(-r * 0.35, r * 0.42);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Glowing sniper rail spine & focusing tip
        ctx.strokeStyle = isFlashing ? '#ffffff' : '#ffe082';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(-r * 0.45, 0);
        ctx.lineTo(r * 1.35, 0);
        ctx.stroke();

        ctx.fillStyle = '#fff5d6';
        ctx.beginPath();
        ctx.arc(r * 1.35, 0, 2.4, 0, TWO_PI);
        ctx.fill();
        break;
      }

      case 'weaver': {
        // Crystalline orbiting hexagon + 3 orbiting resonance nodes
        const spin = reducedMotion ? 0 : clock * 1.2 + (e.id || i);
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.2;
        drawPolygonPath(ctx, 6, r, spin * 0.45);
        ctx.fill();
        ctx.stroke();

        // Counter-rotating inner hex frame
        ctx.strokeStyle = isFlashing ? '#ffffff' : '#e0b3ff';
        ctx.lineWidth = 1.2;
        drawPolygonPath(ctx, 6, r * 0.56, -spin * 0.8);
        ctx.stroke();

        // Glowing heart
        ctx.fillStyle = isFlashing ? '#ffffff' : '#d59aff';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.24, 0, TWO_PI);
        ctx.fill();

        // 3 orbiting satellite spheres
        const orbR = r * 1.38;
        ctx.strokeStyle = 'rgba(181, 107, 255, 0.32)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(0, 0, orbR, 0, TWO_PI);
        ctx.stroke();

        ctx.fillStyle = isFlashing ? '#ffffff' : '#8df4ff';
        for (let k = 0; k < 3; k++) {
          const oa = spin * 1.6 + (k * TWO_PI) / 3;
          ctx.beginPath();
          ctx.arc(Math.cos(oa) * orbR, Math.sin(oa) * orbR, 3.3, 0, TWO_PI);
          ctx.fill();
        }
        break;
      }

      case 'fractal': {
        // Geometric emerald tri-prism with nested counter-rotating fractal triangle
        const spin = reducedMotion ? 0 : clock * 1.55 * (e.strafeDir || 1) + (e.id || i);
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.2;
        drawPolygonPath(ctx, 3, r * 1.12, spin);
        ctx.fill();
        ctx.stroke();

        // Nested inverted fractal triangle
        ctx.strokeStyle = isFlashing ? '#ffffff' : '#a8ffe9';
        ctx.lineWidth = 1.4;
        drawPolygonPath(ctx, 3, r * 0.58, -spin * 1.35 + Math.PI);
        ctx.stroke();

        // Bright prism vertices
        ctx.fillStyle = '#e0fff7';
        for (let k = 0; k < 3; k++) {
          const va = spin + (k * TWO_PI) / 3;
          ctx.beginPath();
          ctx.arc(Math.cos(va) * r * 1.12, Math.sin(va) * r * 1.12, 2.5, 0, TWO_PI);
          ctx.fill();
        }
        break;
      }

      case 'juggernaut': {
        // Armored heavy octagon + chamfered shield plates + tracking turret
        const slowRot = reducedMotion ? 0 : clock * 0.42;
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.8;
        drawPolygonPath(ctx, 8, r, slowRot);
        ctx.fill();
        ctx.stroke();

        // Outer segmented armor arcs
        ctx.strokeStyle = isFlashing ? '#ffffff' : '#ff8a5c';
        ctx.lineWidth = 3.2;
        for (let k = 0; k < 4; k++) {
          const a = slowRot + k * (Math.PI * 0.5);
          ctx.beginPath();
          ctx.arc(0, 0, r + 4.5, a - 0.36, a + 0.36);
          ctx.stroke();
        }

        // Inner armored core + directional cannon turret
        ctx.strokeStyle = 'rgba(255, 130, 148, 0.55)';
        ctx.lineWidth = 1.4;
        drawPolygonPath(ctx, 8, r * 0.62, -slowRot);
        ctx.stroke();

        ctx.rotate(heading);
        ctx.fillStyle = isFlashing ? '#ffffff' : '#ff4d6a';
        ctx.fillRect(0, -4.5, r * 0.78, 3);
        ctx.fillRect(0, 1.5, r * 0.78, 3);

        ctx.fillStyle = '#ffe5c8';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.28, 0, TWO_PI);
        ctx.fill();
        break;
      }

      default: {
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();
        break;
      }
    }

    ctx.restore();

    // Compact HP bar for wounded multi-HP enemies
    drawEnemyMiniHp(ctx, e.x, e.y, r, e.hp, e.maxHp, col);
  }
}

function drawBoss(ctx, cache, boss, clock, reducedMotion) {
  if (!boss || boss.dead || boss.hp <= 0) return;

  const r = boss.radius || 42;
  const phase = boss.phase || 1;
  const isFlashing = (boss.hitFlashTicks || 0) > 0 || (boss.phaseFlashTicks || 0) > 0;

  const primary = phase >= 3 ? '#ff3b62' : phase === 2 ? '#ff5cd8' : '#4df0ff';
  const secondary = phase >= 3 ? '#ffd15c' : phase === 2 ? '#b56bff' : '#9c5cff';
  const strokeMain = isFlashing ? '#ffffff' : primary;

  // Count active pylons for shield dome rendering
  const pylons = Array.isArray(boss.pylons) ? boss.pylons : [];
  let alivePylons = 0;
  for (let i = 0; i < pylons.length; i++) {
    const p = pylons[i];
    if (p && p.alive !== false && !p.dead && (p.hp === undefined || p.hp > 0)) {
      alivePylons++;
    }
  }

  ctx.save();

  // 1. Pylon Energy Tethers (drawn beneath boss and pylons)
  if (alivePylons > 0) {
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < pylons.length; i++) {
      const p = pylons[i];
      if (!p || p.alive === false || p.dead || (p.hp !== undefined && p.hp <= 0)) continue;
      const px = p.x !== undefined ? p.x : boss.x + Math.cos((boss.pylonAngle || 0) + (p.angleOffset || 0)) * (p.orbitRadius || 92);
      const py = p.y !== undefined ? p.y : boss.y + Math.sin((boss.pylonAngle || 0) + (p.angleOffset || 0)) * (p.orbitRadius || 92);

      // Soft outer energy conduit
      ctx.strokeStyle = secondary;
      ctx.globalAlpha = 0.28;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(boss.x, boss.y);
      ctx.lineTo(px, py);
      ctx.stroke();

      // Razor inner tether beam
      ctx.strokeStyle = '#9cf8ff';
      ctx.globalAlpha = 0.78;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(boss.x, boss.y);
      ctx.lineTo(px, py);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  // 2. Boss Core Chassis
  ctx.save();
  ctx.translate(boss.x, boss.y);

  // Volumetric aura bloom
  const aura = getGlowBlobSprite(cache, isFlashing ? '#ffffff' : secondary);
  if (aura) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = isFlashing ? 0.75 : 0.48;
    const auraSize = r * 4.8;
    ctx.drawImage(aura, -auraSize * 0.5, -auraSize * 0.5, auraSize, auraSize);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  const outerRot = reducedMotion ? 0 : (boss.spiralAngle || clock * 0.9) * 0.65;
  const innerRot = reducedMotion ? 0 : -(boss.counterSpiralAngle || clock * 1.4) * 0.85;

  // Phase Shield Forcefield Dome (visible whenever pylons are protecting the core)
  if (alivePylons > 0) {
    const shieldR = r + 17;
    const pulse = reducedMotion ? 0.42 : 0.34 + 0.16 * Math.sin(clock * 5.2);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgba(77, 240, 255, ${(pulse * 0.24).toFixed(3)})`;
    drawPolygonPath(ctx, 12, shieldR, outerRot * 0.35);
    ctx.fill();

    ctx.strokeStyle = `rgba(116, 246, 255, ${(0.55 + pulse * 0.35).toFixed(3)})`;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([12, 6]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalCompositeOperation = 'source-over';
  }

  // Outer rotating segmented astrolabe armor ring
  ctx.strokeStyle = strokeMain;
  ctx.lineWidth = 4.2;
  const segCount = phase >= 3 ? 8 : 6;
  const segArc = (TWO_PI / segCount) * 0.62;
  for (let k = 0; k < segCount; k++) {
    const a = outerRot + (k * TWO_PI) / segCount;
    ctx.beginPath();
    ctx.arc(0, 0, r + 5, a, a + segArc);
    ctx.stroke();
  }

  // Main obsidian dodecagon hull
  ctx.fillStyle = isFlashing ? 'rgba(255, 255, 255, 0.75)' : '#070a18';
  ctx.strokeStyle = secondary;
  ctx.lineWidth = 2.6;
  drawPolygonPath(ctx, 12, r * 0.94, -outerRot * 0.5);
  ctx.fill();
  ctx.stroke();

  // Counter-rotating geometric singularity sigil (6-point dual triangle star)
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = strokeMain;
  ctx.lineWidth = 1.8;
  drawPolygonPath(ctx, 3, r * 0.74, innerRot);
  ctx.stroke();
  drawPolygonPath(ctx, 3, r * 0.74, innerRot + Math.PI);
  ctx.stroke();

  // Central Black-Hole Singularity Core + Burning Photon Sphere
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#02030a';
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.36, 0, TWO_PI);
  ctx.fill();

  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.38, 0, TWO_PI);
  ctx.stroke();

  ctx.strokeStyle = primary;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.48, outerRot * 2, outerRot * 2 + Math.PI * 1.25);
  ctx.stroke();

  ctx.restore();

  // 3. Glowing Orbital Shield Pylons
  for (let i = 0; i < pylons.length; i++) {
    const p = pylons[i];
    if (!p || p.alive === false || p.dead || (p.hp !== undefined && p.hp <= 0)) continue;

    const px = p.x !== undefined ? p.x : boss.x + Math.cos((boss.pylonAngle || 0) + (p.angleOffset || 0)) * (p.orbitRadius || 92);
    const py = p.y !== undefined ? p.y : boss.y + Math.sin((boss.pylonAngle || 0) + (p.angleOffset || 0)) * (p.orbitRadius || 92);
    const pr = p.radius || 15;
    const pFlash = (p.hitFlashTicks || 0) > 0;
    const pCol = pFlash ? '#ffffff' : (p.color || '#3cf2ff');

    ctx.save();
    ctx.translate(px, py);

    const pGlow = getGlowBlobSprite(cache, pCol);
    if (pGlow) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = pFlash ? 0.75 : 0.42;
      const gs = pr * 3.8;
      ctx.drawImage(pGlow, -gs * 0.5, -gs * 0.5, gs, gs);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }

    const pRot = reducedMotion ? 0 : clock * 2.2 + i * 1.4;
    ctx.fillStyle = pFlash ? '#ffffff' : '#09142a';
    ctx.strokeStyle = pCol;
    ctx.lineWidth = 2.2;
    drawPolygonPath(ctx, 4, pr, pRot);
    ctx.fill();
    ctx.stroke();

    // Inner bright pylon core
    ctx.fillStyle = '#e8fcff';
    ctx.beginPath();
    ctx.arc(0, 0, pr * 0.34, 0, TWO_PI);
    ctx.fill();

    // Radial HP arc when pylon is damaged
    if (p.maxHp > 0 && p.hp < p.maxHp) {
      const ratio = Math.max(0, p.hp / p.maxHp);
      ctx.strokeStyle = '#ffcf63';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, pr + 4.5, -Math.PI * 0.5, -Math.PI * 0.5 + TWO_PI * ratio);
      ctx.stroke();
    }

    ctx.restore();
  }

  ctx.restore();
}

function drawShards(ctx, cache, shards, clock, reducedMotion) {
  if (!Array.isArray(shards) || shards.length === 0) return;

  const glow = getShardSprite(cache);
  ctx.save();

  for (let i = 0; i < shards.length; i++) {
    const s = shards[i];
    if (!s || s.dead) continue;

    // Gentle blink warning when about to expire
    if (s.ttlTicks > 0 && s.ttlTicks < 85 && !reducedMotion) {
      if (((s.ttlTicks >> 2) & 1) === 0) continue;
    }

    const rad = s.radius || 6;
    const rot = reducedMotion ? 0.4 : clock * 3.8 + (s.id || i);
    const scale = s.magnetized ? 1.24 : 1.0;

    if (glow) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = s.magnetized ? 0.85 : 0.52;
      const gs = rad * 4.4 * scale;
      ctx.drawImage(glow, s.x - gs * 0.5, s.y - gs * 0.5, gs, gs);
    }

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(rot);
    ctx.scale(scale, scale);

    ctx.fillStyle = s.magnetized ? '#a8fff2' : (s.color || '#4cf8ff');
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(0, -rad * 1.25);
    ctx.lineTo(rad * 0.78, 0);
    ctx.lineTo(0, rad * 1.25);
    ctx.lineTo(-rad * 0.78, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawPlayerShipGeometry(ctx, r, isDashing, isFlashing) {
  // Sleek vector delta-interceptor silhouette pointing along +X
  ctx.fillStyle = isFlashing ? '#ffffff' : isDashing ? '#191038' : '#0b162d';
  ctx.strokeStyle = isFlashing ? '#ffffff' : isDashing ? '#d88cff' : '#5ef6ff';
  ctx.lineWidth = 2.0;

  ctx.beginPath();
  ctx.moveTo(r * 1.55, 0);          // Sharp needle nose
  ctx.lineTo(-r * 0.35, -r * 0.62); // Upper intake
  ctx.lineTo(-r * 1.15, -r * 1.08); // Swept port wingtip
  ctx.lineTo(-r * 0.72, -r * 0.28); // Inner engine notch
  ctx.lineTo(-r * 0.92, 0);         // Tail spine
  ctx.lineTo(-r * 0.72, r * 0.28);
  ctx.lineTo(-r * 1.15, r * 1.08);  // Swept starboard wingtip
  ctx.lineTo(-r * 0.35, r * 0.62);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Inner cockpit canopy trim
  ctx.strokeStyle = isFlashing ? '#ffffff' : '#b8fbff';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(r * 0.95, 0);
  ctx.lineTo(-r * 0.25, -r * 0.26);
  ctx.lineTo(-r * 0.25, r * 0.26);
  ctx.closePath();
  ctx.stroke();
}

function drawPlayerAndDrones(ctx, cache, renderer, sim, clock, reducedMotion) {
  const player = sim && sim.player;
  if (!player || player.dead || sim.status === 'game_over') return;

  const r = player.radius || PLAYER_RADIUS;
  const aim = player.aimAngle || 0;
  const isDashing = (player.dashTicks || 0) > 0;
  const isFlashing = (player.hitFlashTicks || 0) > 0;
  const isInvuln = (player.invulnTicks || 0) > 0;

  // 1. Phase-Dash & Chrono Afterimages (zero-GC pre-allocated ring buffer)
  if (!reducedMotion) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < MAX_AFTERIMAGES; i++) {
      const a = renderer.afterimages[i];
      if (!a.active) continue;
      const frac = a.life / a.maxLife;
      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(a.angle);
      ctx.globalAlpha = frac * (a.isDash ? 0.52 : 0.24);
      ctx.strokeStyle = a.isDash ? '#c87cff' : '#5ce8ff';
      ctx.fillStyle = a.isDash ? 'rgba(182, 92, 255, 0.22)' : 'rgba(84, 224, 255, 0.12)';
      ctx.lineWidth = 1.5;

      ctx.beginPath();
      ctx.moveTo(r * 1.55, 0);
      ctx.lineTo(-r * 0.35, -r * 0.62);
      ctx.lineTo(-r * 1.15, -r * 1.08);
      ctx.lineTo(-r * 0.72, 0);
      ctx.lineTo(-r * 1.15, r * 1.08);
      ctx.lineTo(-r * 0.35, r * 0.62);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  // 2. Grazing Nova active shockwave pulse ring if player.novaPulseTicks > 0
  if ((player.novaPulseTicks || 0) > 0) {
    const p = 1 - Math.min(1, player.novaPulseTicks / 18);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = '#6cf7ff';
    ctx.globalAlpha = (1 - p) * 0.8;
    ctx.lineWidth = 3.5 * (1 - p * 0.5);
    ctx.beginPath();
    ctx.arc(player.x, player.y, 26 + p * 180, 0, TWO_PI);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Overdrive Orbital Drones
  let drones = Array.isArray(player.drones) ? player.drones : null;
  if ((!drones || drones.length === 0) && player.upgrades && player.upgrades.overdrive_drones > 0) {
    // Visual fallback if upgrade stacks exist without populated drone entries
    const count = Math.min(3, player.upgrades.overdrive_drones);
    drones = renderer._fallbackDrones;
    drones.length = count;
    for (let i = 0; i < count; i++) {
      const ang = clock * 2.4 + (i * TWO_PI) / count;
      if (!drones[i]) drones[i] = { x: 0, y: 0, radius: 7 };
      drones[i].x = player.x + Math.cos(ang) * 38;
      drones[i].y = player.y + Math.sin(ang) * 38;
      drones[i].radius = 7;
    }
  }

  if (drones && drones.length > 0) {
    ctx.save();
    for (let i = 0; i < drones.length; i++) {
      const d = drones[i];
      if (!d) continue;
      const dx = d.x;
      const dy = d.y;
      const dr = d.radius || 7;

      // Subtle holographic link line from ship to drone
      ctx.strokeStyle = 'rgba(92, 246, 255, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(player.x, player.y);
      ctx.lineTo(dx, dy);
      ctx.stroke();

      const dGlow = getGlowBlobSprite(cache, '#5cf6ff');
      if (dGlow) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.35;
        ctx.drawImage(dGlow, dx - dr * 2.4, dy - dr * 2.4, dr * 4.8, dr * 4.8);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
      }

      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(aim);
      ctx.fillStyle = '#0c1c36';
      ctx.strokeStyle = '#6cf8ff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(dr * 1.35, 0);
      ctx.lineTo(-dr * 0.7, -dr * 0.85);
      ctx.lineTo(-dr * 0.35, 0);
      ctx.lineTo(-dr * 0.7, dr * 0.85);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(dr * 0.35, 0, 1.8, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  // 4. Player Ship Chassis
  ctx.save();
  ctx.translate(player.x, player.y);

  // Soft player aura glow stamp
  const shipGlow = getGlowBlobSprite(cache, isDashing ? '#c070ff' : '#5cf6ff');
  if (shipGlow) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = isDashing ? 0.65 : 0.32;
    const gs = r * 4.6;
    ctx.drawImage(shipGlow, -gs * 0.5, -gs * 0.5, gs, gs);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  // Invulnerability hex shield ring
  if (isInvuln) {
    const invAlpha = reducedMotion ? 0.55 : 0.38 + 0.42 * (0.5 + 0.5 * Math.sin(clock * 26));
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = isDashing
      ? `rgba(210, 140, 255, ${invAlpha.toFixed(3)})`
      : `rgba(124, 248, 255, ${invAlpha.toFixed(3)})`;
    ctx.lineWidth = 2.0;
    drawPolygonPath(ctx, 6, r + 7.5, reducedMotion ? 0 : clock * 3.5);
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
  }

  ctx.rotate(aim);

  // Dynamic rear plasma thruster cone
  const speed = Math.hypot(player.vx || 0, player.vy || 0);
  const thrust = isDashing ? 1.55 : Math.min(1, 0.35 + speed / 340);
  const flicker = reducedMotion ? 1.0 : 0.85 + 0.3 * Math.sin(clock * 52);
  const flameLen = r * (0.95 + thrust * 0.95) * flicker;

  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = isDashing ? 'rgba(208, 124, 255, 0.85)' : 'rgba(68, 224, 255, 0.78)';
  ctx.beginPath();
  ctx.moveTo(-r * 0.78, -r * 0.34);
  ctx.lineTo(-r * 0.78 - flameLen, 0);
  ctx.lineTo(-r * 0.78, r * 0.34);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(-r * 0.78, -r * 0.16);
  ctx.lineTo(-r * 0.78 - flameLen * 0.56, 0);
  ctx.lineTo(-r * 0.78, r * 0.16);
  ctx.closePath();
  ctx.fill();

  // Main vector ship hull
  ctx.globalCompositeOperation = 'source-over';
  drawPlayerShipGeometry(ctx, r, isDashing, isFlashing);

  // Precision bullet-hell center hitbox core dot (high contrast for micro-dodging!)
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(0, 0, 2.7, 0, TWO_PI);
  ctx.fill();

  // Subtle holographic aiming reticle chevron ahead of nose
  ctx.strokeStyle = 'rgba(116, 248, 255, 0.45)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(r + 17, -4.5);
  ctx.lineTo(r + 23, 0);
  ctx.lineTo(r + 17, 4.5);
  ctx.stroke();

  ctx.restore();
}

/**
 * Ultra-fast 60 FPS bullet renderer using pre-baked offscreen sprite stamps.
 * Handles 1,500+ bullets in < 1 ms with ZERO shadowBlur and minimal state switches!
 */
function drawBullets(ctx, cache, bullets) {
  if (!Array.isArray(bullets) || bullets.length === 0) return;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  const riftSprite = getRiftWakeSprite(cache);

  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (!b || b.dead) continue;

    const r = b.radius > 0 ? b.radius : 4;

    if (b.riftWake) {
      // Phase-Capacitor damaging rift wake anomaly
      const size = r * 4.4;
      if (riftSprite) {
        ctx.drawImage(riftSprite, b.x - size * 0.5, b.y - size * 0.5, size, size);
      } else {
        ctx.fillStyle = 'rgba(182, 108, 255, 0.75)';
        ctx.beginPath();
        ctx.arc(b.x, b.y, r * 1.2, 0, TWO_PI);
        ctx.fill();
      }
      continue;
    }

    if (b.owner === 'player') {
      // Player plasma bolts (typically 5-50 on screen): rotated elongated plasma lance stamp
      const col = b.bouncesDone > 0 ? '#ffd86b' : (b.color || '#5cf6ff');
      const sprite = getPlayerBoltSprite(cache, col);
      const angle = Math.atan2(b.vy, b.vx);
      const drawW = Math.max(22, r * 5.8);
      const drawH = Math.max(11, r * 2.9);

      if (sprite) {
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(angle);
        ctx.drawImage(sprite, -drawW * 0.58, -drawH * 0.5, drawW, drawH);
        ctx.restore();
      } else {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(b.x, b.y, r, 0, TWO_PI);
        ctx.fill();
      }
      continue;
    }

    // Enemy bullet-hell projectiles (potentially 1,500+ simultaneously!):
    // Direct axis-aligned drawImage stamp — ZERO save/restore, ZERO trig, ZERO shadowBlur!
    const col = b.color || '#ff4f8b';
    const sprite = getEnemyBulletSprite(cache, col);
    // Sprite core is ~8.2px radius inside a 48px canvas (~2.9x halo multiplier)
    const drawSize = r * 5.4;
    const half = drawSize * 0.5;

    if (sprite) {
      ctx.drawImage(sprite, b.x - half, b.y - half, drawSize, drawSize);
    } else {
      // Layered fallback when offscreen canvas is unavailable (headless test)
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.arc(b.x, b.y, r * 2.0, 0, TWO_PI);
      ctx.fill();
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(b.x, b.y, r * 0.72, 0, TWO_PI);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Screen Shake & Afterimage Recording
// ---------------------------------------------------------------------------

function updateShakeAndFx(renderer, sim, events, dt, reducedMotion) {
  const clampedDt = dt > 0.05 ? 0.05 : dt > 0 ? dt : FIXED_DT;

  // Decay enemy hit-flash fallback map
  if (renderer.hitFlashMap.size > 0) {
    for (const [id, t] of renderer.hitFlashMap) {
      const next = t - clampedDt;
      if (next <= 0) renderer.hitFlashMap.delete(id);
      else renderer.hitFlashMap.set(id, next);
    }
  }

  // Advance afterimages
  for (let i = 0; i < MAX_AFTERIMAGES; i++) {
    const a = renderer.afterimages[i];
    if (!a.active) continue;
    a.life -= clampedDt;
    if (a.life <= 0) a.active = false;
  }

  // Record player afterimage during dash (every frame) or Chrono-Shift (sparse)
  const player = sim && sim.player;
  if (player && !player.dead && !reducedMotion) {
    const isDash = (player.dashTicks || 0) > 0;
    const isChrono = Boolean(player.chronoActive);
    if (isDash || (isChrono && (renderer.frameCounter % 3 === 0))) {
      const slot = renderer.afterimageCursor;
      renderer.afterimageCursor = (slot + 1) % MAX_AFTERIMAGES;
      const a = renderer.afterimages[slot];
      a.active = true;
      a.x = player.x;
      a.y = player.y;
      a.angle = player.aimAngle || 0;
      a.isDash = isDash;
      a.maxLife = isDash ? 0.24 : 0.18;
      a.life = a.maxLife;
    }
  }

  // Process events for directional screen-shake + spacetime ripples + hit flashes
  if (Array.isArray(events)) {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || !ev.type) continue;
      const ex = typeof ev.x === 'number' ? ev.x : (player ? player.x : ARENA_W * 0.5);
      const ey = typeof ev.y === 'number' ? ev.y : (player ? player.y : ARENA_H * 0.5);

      switch (ev.type) {
        case 'enemy_hit':
          if (ev.id !== undefined) renderer.hitFlashMap.set(ev.id, 0.08);
          break;
        case 'player_dash':
          addGridImpulse(renderer.grid, ex, ey, 16, 170, 0.42);
          if (!reducedMotion && player) {
            addDirectionalShake(renderer, 4.5, -(player.dashDirX || 0), -(player.dashDirY || 0));
          }
          break;
        case 'player_hit':
          addGridImpulse(renderer.grid, ex, ey, 28, 280, 0.55);
          if (!reducedMotion) addDirectionalShake(renderer, 14, 0, 0);
          break;
        case 'enemy_kill':
          addGridImpulse(renderer.grid, ex, ey, 13, 150, 0.40);
          if (!reducedMotion) addDirectionalShake(renderer, 3.2, 0, 0);
          break;
        case 'player_graze':
          if (ev.id === 'grazing_nova' || (ev.intensity && ev.intensity >= 2.0)) {
            addGridImpulse(renderer.grid, ex, ey, 34, 340, 0.62);
            if (!reducedMotion) addDirectionalShake(renderer, 9.5, 0, 0);
          }
          break;
        case 'grazing_nova':
        case 'graze_nova':
        case 'nova':
          addGridImpulse(renderer.grid, ex, ey, 34, 340, 0.62);
          if (!reducedMotion) addDirectionalShake(renderer, 9.5, 0, 0);
          break;
        case 'well_spawn':
          addGridImpulse(renderer.grid, ex, ey, ev.value < 0 ? 22 : -18, 220, 0.52);
          break;
        case 'laser_fire':
          if (!reducedMotion) {
            const ang = typeof ev.value === 'number' ? ev.value : 0;
            addDirectionalShake(renderer, 5.5, -Math.cos(ang), -Math.sin(ang));
          }
          break;
        case 'boss_pylon_break':
          addGridImpulse(renderer.grid, ex, ey, 28, 260, 0.55);
          if (!reducedMotion) addDirectionalShake(renderer, 11, 0, 0);
          break;
        case 'boss_phase':
          addGridImpulse(renderer.grid, ex, ey, 40, 420, 0.72);
          if (!reducedMotion) addDirectionalShake(renderer, 16, 0, 0);
          break;
        case 'boss_kill':
          addGridImpulse(renderer.grid, ex, ey, 52, 560, 0.9);
          if (!reducedMotion) addDirectionalShake(renderer, 22, 0, 0);
          break;
        default:
          break;
      }
    }
  }

  // Merge simulation's authoritative shakeIntensity if present
  if (reducedMotion) {
    renderer.shakeMag = 0;
    renderer.shakeX = 0;
    renderer.shakeY = 0;
    renderer.shakeBiasX = 0;
    renderer.shakeBiasY = 0;
    return;
  }

  if (sim && typeof sim.shakeIntensity === 'number' && sim.shakeIntensity > renderer.shakeMag) {
    renderer.shakeMag = Math.min(24, sim.shakeIntensity);
  }

  if (renderer.shakeMag > 0.15) {
    // Visual deterministic oscillator + xorshift jitter (no Math.random)
    let s = renderer.shakeSeed | 0;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    renderer.shakeSeed = s;
    const rx = ((s & 0xffff) / 32768) - 1;
    const ry = (((s >>> 16) & 0xffff) / 32768) - 1;

    renderer.shakeX = rx * renderer.shakeMag + renderer.shakeBiasX;
    renderer.shakeY = ry * renderer.shakeMag + renderer.shakeBiasY;

    const decay = Math.pow(0.84, clampedDt * 60);
    renderer.shakeMag *= decay;
    renderer.shakeBiasX *= decay;
    renderer.shakeBiasY *= decay;
  } else {
    renderer.shakeMag = 0;
    renderer.shakeX = 0;
    renderer.shakeY = 0;
    renderer.shakeBiasX = 0;
    renderer.shakeBiasY = 0;
  }
}

function addDirectionalShake(renderer, magnitude, dirX, dirY) {
  renderer.shakeMag = Math.min(24, Math.max(renderer.shakeMag, magnitude));
  if (dirX || dirY) {
    renderer.shakeBiasX += dirX * magnitude * 0.55;
    renderer.shakeBiasY += dirY * magnitude * 0.55;
  }
}

// ---------------------------------------------------------------------------
// Public Renderer API (Strict Contract Exports)
// ---------------------------------------------------------------------------

/**
 * Creates the AETHER RIFT 2D Canvas Renderer managing starfield, warped
 * spacetime grid, offscreen bullet sprite cache, particle pool, afterimages,
 * directional screen-shake, and tactical HUD overlays.
 */
export function createRenderer(canvas) {
  const ctx = canvas && typeof canvas.getContext === 'function'
    ? canvas.getContext('2d', { alpha: false, desynchronized: true }) || canvas.getContext('2d')
    : null;

  const afterimages = new Array(MAX_AFTERIMAGES);
  for (let i = 0; i < MAX_AFTERIMAGES; i++) {
    afterimages[i] = {
      active: false,
      x: 0,
      y: 0,
      angle: 0,
      life: 0,
      maxLife: 0.22,
      isDash: true,
    };
  }

  const renderer = {
    canvas,
    ctx,
    viewport: {
      cssWidth: ARENA_W,
      cssHeight: ARENA_H,
      dpr: 1,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      physScale: 1,
      physOffsetX: 0,
      physOffsetY: 0,
    },
    sprites: createSpriteCache(),
    stars: createStarfield(STAR_COUNT),
    grid: createSpacetimeGrid(ARENA_W, ARENA_H, 40),
    particles: createParticleSystem(1024),
    hud: createHudState(),
    afterimages,
    afterimageCursor: 0,
    hitFlashMap: new Map(),
    _fallbackDrones: [],
    shakeMag: 0,
    shakeX: 0,
    shakeY: 0,
    shakeBiasX: 0,
    shakeBiasY: 0,
    shakeSeed: 0x2f6e2b1,
    clock: 0,
    frameCounter: 0,
    lastSimTick: -1,
    lastFrameTime: 0,
  };

  if (canvas && canvas.width > 0 && canvas.height > 0) {
    resizeRenderer(renderer, canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height, 1);
  }

  return renderer;
}

/**
 * Configures crisp HiDPI backing resolution and uniform 16:9 letterboxed
 * transform mapping logical 1280×720 arena coordinates onto the display canvas.
 */
export function resizeRenderer(renderer, cssWidth, cssHeight, dpr = 1) {
  if (!renderer) return;
  const rawW = Number(cssWidth);
  const rawH = Number(cssHeight);
  if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
    return;
  }

  const w = Math.max(1, rawW);
  const h = Math.max(1, rawH);
  const rawDpr = Number(dpr);
  const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2.5, Math.max(1, rawDpr)) : 1;

  const physW = Math.max(1, Math.round(w * safeDpr));
  const physH = Math.max(1, Math.round(h * safeDpr));

  if (renderer.canvas) {
    if (renderer.canvas.width !== physW) renderer.canvas.width = physW;
    if (renderer.canvas.height !== physH) renderer.canvas.height = physH;
  }

  const physScale = Math.min(physW / ARENA_W, physH / ARENA_H);
  const physOffsetX = (physW - ARENA_W * physScale) * 0.5;
  const physOffsetY = (physH - ARENA_H * physScale) * 0.5;

  const vp = renderer.viewport;
  vp.cssWidth = w;
  vp.cssHeight = h;
  vp.dpr = safeDpr;
  vp.scale = physScale / safeDpr;
  vp.offsetX = physOffsetX / safeDpr;
  vp.offsetY = physOffsetY / safeDpr;
  vp.physScale = physScale;
  vp.physOffsetX = physOffsetX;
  vp.physOffsetY = physOffsetY;
}

/**
 * Projects browser client pointer coordinates (clientX, clientY) into
 * logical 0..1280 × 0..720 arena coordinates via exact backing-buffer inversion.
 */
export function screenToArena(renderer, clientX, clientY) {
  if (!renderer) return { x: ARENA_W * 0.5, y: ARENA_H * 0.5 };

  const vp = renderer.viewport;
  const canvas = renderer.canvas;
  let rawX = ARENA_W * 0.5;
  let rawY = ARENA_H * 0.5;

  if (canvas && typeof canvas.getBoundingClientRect === 'function') {
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;

    if (rect.width > 0 && rect.height > 0 && canvas.width > 0 && canvas.height > 0 && vp.physScale > 0) {
      const bufX = localX * (canvas.width / rect.width);
      const bufY = localY * (canvas.height / rect.height);
      rawX = (bufX - vp.physOffsetX) / vp.physScale;
      rawY = (bufY - vp.physOffsetY) / vp.physScale;
    } else if (vp.scale > 0) {
      rawX = (localX - vp.offsetX) / vp.scale;
      rawY = (localY - vp.offsetY) / vp.scale;
    }
  } else if (vp.scale > 0) {
    rawX = (clientX - vp.offsetX) / vp.scale;
    rawY = (clientY - vp.offsetY) / vp.scale;
  }

  return {
    x: rawX < 0 ? 0 : rawX > ARENA_W ? ARENA_W : rawX,
    y: rawY < 0 ? 0 : rawY > ARENA_H ? ARENA_H : rawY,
  };
}

/**
 * Renders a complete frame of AETHER RIFT at 60 FPS target.
 */
export function renderFrame(renderer, sim, events, perfStats, options = DEFAULT_OPTIONS) {
  if (!renderer || !renderer.ctx) return;
  const ctx = renderer.ctx;
  const opts = options || DEFAULT_OPTIONS;
  const reducedMotion = Boolean(opts.reducedMotion);

  // Determine smooth visual delta time (never mutates simulation state!)
  let dt = FIXED_DT;
  if (perfStats && typeof perfStats.dt === 'number' && perfStats.dt > 0 && perfStats.dt <= 0.1) {
    dt = perfStats.dt;
  } else if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    const now = performance.now();
    if (renderer.lastFrameTime > 0) {
      const elapsed = (now - renderer.lastFrameTime) * 0.001;
      if (elapsed > 0.001 && elapsed < 0.1) dt = elapsed;
    }
    renderer.lastFrameTime = now;
  }

  renderer.clock += dt;
  renderer.frameCounter++;

  // Detect fresh simulation start / replay restart and reset transient FX cleanly
  if (sim && typeof sim.tick === 'number') {
    if (sim.tick < renderer.lastSimTick) {
      resetParticleSystem(renderer.particles);
      resetHudState(renderer.hud);
      renderer.hitFlashMap.clear();
      renderer.shakeMag = 0;
      for (let i = 0; i < MAX_AFTERIMAGES; i++) {
        renderer.afterimages[i].active = false;
      }
    }
    renderer.lastSimTick = sim.tick;
  }

  // Update FX subsystems
  updateShakeAndFx(renderer, sim, events, dt, reducedMotion);
  emitFromEvents(renderer.particles, events, reducedMotion, sim);
  updateParticles(renderer.particles, dt);
  updateHudState(renderer.hud, sim, events, dt, perfStats);

  const simTime = sim && typeof sim.simTime === 'number' ? sim.simTime : renderer.clock;
  updateSpacetimeGrid(renderer.grid, sim ? sim.wells : null, simTime, reducedMotion, dt);

  const vp = renderer.viewport;
  const physW = renderer.canvas ? renderer.canvas.width : Math.round(vp.cssWidth * vp.dpr);
  const physH = renderer.canvas ? renderer.canvas.height : Math.round(vp.cssHeight * vp.dpr);

  // 1. Clear full backing canvas (deep obsidian letterbox bars)
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#03040a';
  ctx.fillRect(0, 0, physW, physH);

  // 2. Apply letterboxed logical 1280×720 transform + clip to arena frame
  ctx.save();
  ctx.setTransform(vp.physScale, 0, 0, vp.physScale, vp.physOffsetX, vp.physOffsetY);
  ctx.beginPath();
  ctx.rect(0, 0, ARENA_W, ARENA_H);
  ctx.clip();

  // 3. Apply directional screen-shake to world-space layers
  ctx.save();
  if (!reducedMotion && (renderer.shakeX !== 0 || renderer.shakeY !== 0)) {
    ctx.translate(renderer.shakeX, renderer.shakeY);
  }

  // Layer A: Obsidian Void Nebula Backdrop
  const backdrop = getBackdropCanvas(renderer.sprites);
  if (backdrop) {
    ctx.drawImage(backdrop, 0, 0, ARENA_W, ARENA_H);
  } else {
    ctx.fillStyle = '#05070e';
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);
  }

  // Layer B: Parallax Cosmic Starfield
  drawStarfield(ctx, renderer.stars, sim ? sim.player : null, renderer.clock, reducedMotion);

  // Layer C: Dynamic Warped Spacetime Gravity Grid
  drawSpacetimeGrid(ctx, renderer.grid, renderer.hud.chronoBlend, reducedMotion);

  // Layer D: Gravity Wells (Event-Horizon Accretion Rings)
  if (sim) {
    drawGravityWells(ctx, renderer.sprites, sim.wells, renderer.clock, reducedMotion);

    // Layer E: Sniper & Boss Telegraph / Firing Lasers
    drawLasers(ctx, renderer.sprites, sim.lasers, renderer.clock, reducedMotion);

    // Layer F: Energy Shards
    drawShards(ctx, renderer.sprites, sim.shards, renderer.clock, reducedMotion);

    // Layer G: Player Diegetic Rings (Graze Ring + Dash/Chrono Arcs beneath ship)
    drawPlayerDiegeticHud(ctx, renderer.hud, sim, reducedMotion);

    // Layer H: Enemy Archetypes & Boss (with Pylons + Phase Shields)
    drawEnemies(ctx, renderer.sprites, sim.enemies, renderer.hitFlashMap, renderer.clock, reducedMotion);
    drawBoss(ctx, renderer.sprites, sim.boss, renderer.clock, reducedMotion);

    // Layer I: Player Ship, Overdrive Drones & Phase-Dash Trail
    drawPlayerAndDrones(ctx, renderer.sprites, renderer, sim, renderer.clock, reducedMotion);

    // Layer J: Pre-Baked Additive Bullets (1,500+ bullets @ 60 FPS!)
    drawBullets(ctx, renderer.sprites, sim.bullets);
  }

  // Layer K: Additive Particles, Shockwaves & Floating Callout Texts
  drawParticles(ctx, renderer.particles);

  ctx.restore(); // End world-space shake transform

  // Layer L: Crisp Arena Frame & Screen-Space Tactical HUD Overlays
  drawArenaFrame(ctx, sim, renderer.hud.chronoBlend);
  drawHudOverlay(ctx, renderer.hud, sim, perfStats, opts);

  ctx.restore(); // End viewport clip
}
