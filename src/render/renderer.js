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
const MONO_FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const DEFAULT_OPTIONS = Object.freeze({
  reducedMotion: false,
  showTelemetry: false,
  isReplay: false,
  showAiOverlay: true,
  aiTelemetry: null,
});

const ELITE_AFFIX_STYLE = Object.freeze({
  PHANTOM: Object.freeze({ color: '#7df9ff', label: 'PHANTOM' }),
  VOLATILE: Object.freeze({ color: '#ff5522', label: 'VOLATILE' }),
  GRAV_BOUND: Object.freeze({ color: '#a855f7', label: 'GRAV-BOUND' }),
  OVERCHARGED: Object.freeze({ color: '#ffe64d', label: 'OVERCHARGED' }),
});

const AI_POSTURE_STYLE = Object.freeze({
  AGGRESSIVE: Object.freeze({ color: '#38f9ff', label: 'AGGRESSIVE' }),
  GRAZE_FARM: Object.freeze({ color: '#2ef2b8', label: 'GRAZE FARM' }),
  SURVIVE: Object.freeze({ color: '#9cd8ff', label: 'SURVIVE' }),
  BOSS_BURST: Object.freeze({ color: '#ff5cd8', label: 'BOSS BURST' }),
});

const BIOME_STAR_TINTS = Object.freeze([
  // 0: Kepler Accretion Belt / Accretion Rim
  ['194, 224, 255', '124, 242, 255', '255, 206, 128'],
  // 1: Helios Photosphere / Solar Corona
  ['255, 218, 186', '255, 168, 92', '255, 232, 142'],
  // 2: Vela Magnetar / Quantum Lattice
  ['214, 196, 255', '134, 224, 255', '188, 134, 255'],
  // 3: Carina Cryo Nebula
  ['214, 242, 255', '128, 255, 220', '166, 214, 255'],
  // 4: Kardashev Dyson Lattice
  ['196, 248, 236', '88, 250, 202', '255, 220, 122'],
  // 5: Einstein Ring
  ['246, 212, 255', '255, 218, 128', '174, 206, 255'],
  // 6: Crab Supernova Remnant
  ['196, 246, 255', '255, 134, 174', '214, 184, 255'],
  // 7: Gargantua Event Horizon
  ['255, 244, 216', '255, 118, 214', '142, 242, 255'],
]);

const BIOME_BG_FALLBACKS = Object.freeze([
  '#040814',
  '#170608',
  '#06071c',
  '#05101c',
  '#041312',
  '#0c061a',
  '#090917',
  '#04020a',
]);

// ---------------------------------------------------------------------------
// Offscreen Pre-Baked Sprite & Biome Backdrop Cache (Zero shadowBlur!)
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

function hexAlpha(hex, alpha) {
  const { r, g, b } = parseHexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function createSpriteCache(scale = 1) {
  const safeScale = scale >= 2.1 ? 3 : scale >= 1.35 ? 2 : 1;
  return {
    scale: safeScale,
    backdrops: [null, null, null, null, null, null, null, null],
    enemyBullets: new Map(),
    playerBolts: new Map(),
    glowBlobs: new Map(),
    riftWake: null,
    horizonOrb: null,
    shardGem: null,
  };
}

function paintRadialCloud(g, x, y, r0, r1, c0, c1, c2) {
  const grad = g.createRadialGradient(x, y, r0, x, y, r1);
  grad.addColorStop(0, c0);
  grad.addColorStop(0.55, c1);
  grad.addColorStop(1, c2);
  g.fillStyle = grad;
  g.fillRect(0, 0, ARENA_W, ARENA_H);
}

/**
 * Lazily pre-bakes 5 distinct cosmic nebula backdrops (1 per biome) scaled up to
 * native 4K UHD (3840×2160 when cache.scale === 3) for razor-sharp rendering!
 * Zero per-frame radial gradient cost during gameplay.
 */
function getBackdropCanvas(cache, biomeIndex = 0) {
  const idx = ((biomeIndex | 0) % 8 + 8) % 8;
  if (cache.backdrops[idx]) return cache.backdrops[idx];

  const sc = cache.scale || 1;
  const c = makeOffscreenCanvas(ARENA_W * sc, ARENA_H * sc);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;
  if (sc !== 1) g.scale(sc, sc);

  g.fillStyle = BIOME_BG_FALLBACKS[idx] || '#040814';
  g.fillRect(0, 0, ARENA_W, ARENA_H);

  if (idx === 0) {
    // 0: KEPLER ACCRETION BELT — Obsidian Deep + Sapphire Cyan & Amber Orbital Nebula
    paintRadialCloud(g, 240, 170, 10, 480, 'rgba(24, 78, 156, 0.28)', 'rgba(13, 28, 72, 0.11)', 'rgba(4, 8, 20, 0)');
    paintRadialCloud(g, 1040, 560, 10, 500, 'rgba(196, 114, 28, 0.22)', 'rgba(72, 34, 16, 0.09)', 'rgba(4, 8, 20, 0)');
    paintRadialCloud(g, 640, 360, 20, 520, 'rgba(14, 68, 96, 0.18)', 'rgba(8, 22, 42, 0.06)', 'rgba(4, 8, 20, 0)');
  } else if (idx === 1) {
    // 1: HELIOS PHOTOSPHERE — Blazing Crimson + Molten Gold Solar Limb
    paintRadialCloud(g, 1080, 580, 24, 640, 'rgba(255, 134, 42, 0.32)', 'rgba(168, 36, 22, 0.15)', 'rgba(23, 6, 8, 0)');
    paintRadialCloud(g, 210, 140, 15, 480, 'rgba(196, 48, 32, 0.24)', 'rgba(92, 18, 24, 0.09)', 'rgba(23, 6, 8, 0)');
    paintRadialCloud(g, 640, 340, 25, 510, 'rgba(255, 198, 78, 0.11)', 'rgba(116, 28, 18, 0.05)', 'rgba(23, 6, 8, 0)');
  } else if (idx === 2) {
    // 2: VELA MAGNETAR — Electric Ultramarine + Violet Pulsar Magnetosphere
    paintRadialCloud(g, 640, 360, 20, 540, 'rgba(114, 72, 232, 0.26)', 'rgba(34, 24, 98, 0.11)', 'rgba(6, 7, 28, 0)');
    paintRadialCloud(g, 260, 190, 15, 440, 'rgba(42, 148, 235, 0.20)', 'rgba(16, 42, 92, 0.08)', 'rgba(6, 7, 28, 0)');
    paintRadialCloud(g, 1020, 530, 15, 460, 'rgba(154, 68, 224, 0.20)', 'rgba(48, 18, 86, 0.08)', 'rgba(6, 7, 28, 0)');
  } else if (idx === 3) {
    // 3: CARINA CRYO NEBULA — Glacial Ice Cyan + Aurora Emerald Clouds
    paintRadialCloud(g, 280, 500, 15, 520, 'rgba(42, 178, 218, 0.26)', 'rgba(18, 62, 102, 0.10)', 'rgba(5, 16, 28, 0)');
    paintRadialCloud(g, 960, 190, 15, 500, 'rgba(36, 198, 152, 0.24)', 'rgba(14, 72, 68, 0.10)', 'rgba(5, 16, 28, 0)');
    paintRadialCloud(g, 640, 360, 20, 540, 'rgba(140, 216, 255, 0.12)', 'rgba(22, 54, 94, 0.05)', 'rgba(5, 16, 28, 0)');
  } else if (idx === 4) {
    // 4: KARDASHEV DYSON LATTICE — Deep Emerald-Titanium Megastructure + Baked Hex Matrix
    paintRadialCloud(g, 310, 210, 15, 490, 'rgba(16, 148, 116, 0.24)', 'rgba(8, 56, 54, 0.09)', 'rgba(4, 19, 18, 0)');
    paintRadialCloud(g, 970, 520, 15, 490, 'rgba(214, 148, 32, 0.18)', 'rgba(72, 48, 16, 0.08)', 'rgba(4, 19, 18, 0)');
    g.strokeStyle = 'rgba(46, 242, 184, 0.055)';
    g.lineWidth = 1.1;
    const hexR = 48;
    const dx = hexR * 1.5;
    const dy = hexR * Math.sqrt(3);
    g.beginPath();
    for (let row = -1; row * dy < ARENA_H + hexR; row++) {
      for (let col = -1; col * dx < ARENA_W + hexR; col++) {
        const cx = col * dx;
        const cy = row * dy + ((col & 1) ? dy * 0.5 : 0);
        for (let s = 0; s < 6; s++) {
          const a = (s * Math.PI) / 3;
          const px = cx + Math.cos(a) * hexR;
          const py = cy + Math.sin(a) * hexR;
          if (s === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.closePath();
      }
    }
    g.stroke();
  } else if (idx === 5) {
    // 5: EINSTEIN RING — Royal Indigo + Iridescent Magenta & Prismatic Gold Lensing Clouds
    paintRadialCloud(g, 640, 360, 30, 520, 'rgba(182, 58, 224, 0.24)', 'rgba(64, 20, 96, 0.11)', 'rgba(12, 6, 26, 0)');
    paintRadialCloud(g, 340, 240, 10, 420, 'rgba(244, 178, 62, 0.16)', 'rgba(84, 48, 28, 0.07)', 'rgba(12, 6, 26, 0)');
    paintRadialCloud(g, 940, 480, 10, 420, 'rgba(88, 142, 255, 0.18)', 'rgba(28, 34, 88, 0.07)', 'rgba(12, 6, 26, 0)');
  } else if (idx === 6) {
    // 6: CRAB SUPERNOVA REMNANT — Shockwave Turquoise + Synchrotron Magenta Filaments
    paintRadialCloud(g, 360, 320, 15, 500, 'rgba(24, 188, 216, 0.25)', 'rgba(12, 62, 86, 0.10)', 'rgba(9, 9, 23, 0)');
    paintRadialCloud(g, 900, 400, 15, 500, 'rgba(226, 48, 108, 0.25)', 'rgba(86, 18, 52, 0.10)', 'rgba(9, 9, 23, 0)');
    paintRadialCloud(g, 640, 360, 20, 460, 'rgba(136, 72, 224, 0.16)', 'rgba(34, 18, 62, 0.06)', 'rgba(9, 9, 23, 0)');
  } else {
    // 7: GARGANTUA EVENT HORIZON — Pure Abyss + Relativistic White-Gold & Hawking Magenta
    paintRadialCloud(g, 410, 360, 15, 460, 'rgba(198, 36, 146, 0.25)', 'rgba(72, 14, 68, 0.10)', 'rgba(4, 2, 10, 0)');
    paintRadialCloud(g, 870, 360, 15, 460, 'rgba(232, 158, 42, 0.22)', 'rgba(96, 44, 24, 0.08)', 'rgba(4, 2, 10, 0)');
    paintRadialCloud(g, 640, 360, 25, 360, 'rgba(255, 209, 102, 0.14)', 'rgba(42, 10, 46, 0.07)', 'rgba(4, 2, 10, 0)');
  }

  cache.backdrops[idx] = c;
  return c;
}

function getEnemyBulletSprite(cache, colorHex) {
  const key = colorHex || '#ff4f8b';
  let sprite = cache.enemyBullets.get(key);
  if (sprite) return sprite;

  const sc = cache.scale || 1;
  const size = 48;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size * sc, size * sc);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;
  if (sc !== 1) g.scale(sc, sc);

  const { r, g: gr, b } = parseHexToRgb(key);

  const halo = g.createRadialGradient(half, half, 2, half, half, half - 1);
  halo.addColorStop(0, `rgba(${r}, ${gr}, ${b}, 0.95)`);
  halo.addColorStop(0.28, `rgba(${r}, ${gr}, ${b}, 0.58)`);
  halo.addColorStop(0.58, `rgba(${r}, ${gr}, ${b}, 0.18)`);
  halo.addColorStop(1, `rgba(${r}, ${gr}, ${b}, 0)`);
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  g.fillStyle = `rgba(${r}, ${gr}, ${b}, 0.95)`;
  g.beginPath();
  g.arc(half, half, 8.2, 0, TWO_PI);
  g.fill();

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

  const sc = cache.scale || 1;
  const w = 64;
  const h = 32;
  const cy = h * 0.5;
  const c = makeOffscreenCanvas(w * sc, h * sc);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;
  if (sc !== 1) g.scale(sc, sc);

  const { r, g: gr, b } = parseHexToRgb(key);

  const outer = g.createRadialGradient(w * 0.6, cy, 2, w * 0.52, cy, w * 0.48);
  outer.addColorStop(0, `rgba(${r}, ${gr}, ${b}, 0.85)`);
  outer.addColorStop(0.45, `rgba(${r}, ${gr}, ${b}, 0.28)`);
  outer.addColorStop(1, `rgba(${r}, ${gr}, ${b}, 0)`);
  g.fillStyle = outer;
  g.fillRect(0, 0, w, h);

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

  const sc = cache.scale || 1;
  const size = 96;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size * sc, size * sc);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;
  if (sc !== 1) g.scale(sc, sc);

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
  const sc = cache.scale || 1;
  const size = 64;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size * sc, size * sc);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;
  if (sc !== 1) g.scale(sc, sc);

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

function getHorizonOrbSprite(cache) {
  if (cache.horizonOrb) return cache.horizonOrb;
  const sc = cache.scale || 1;
  const size = 72;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size * sc, size * sc);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;
  if (sc !== 1) g.scale(sc, sc);

  const halo = g.createRadialGradient(half, half, 5, half, half, half);
  halo.addColorStop(0, 'rgba(255, 214, 118, 0.92)');
  halo.addColorStop(0.36, 'rgba(196, 125, 255, 0.65)');
  halo.addColorStop(0.7, 'rgba(124, 77, 255, 0.22)');
  halo.addColorStop(1, 'rgba(124, 77, 255, 0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  g.fillStyle = '#060312';
  g.beginPath();
  g.arc(half, half, 9, 0, TWO_PI);
  g.fill();

  g.strokeStyle = '#ffd166';
  g.lineWidth = 2.0;
  g.beginPath();
  g.arc(half, half, 10, 0, TWO_PI);
  g.stroke();

  cache.horizonOrb = c;
  return c;
}

function getShardSprite(cache) {
  if (cache.shardGem) return cache.shardGem;
  const sc = cache.scale || 1;
  const size = 40;
  const half = size * 0.5;
  const c = makeOffscreenCanvas(size * sc, size * sc);
  if (!c) return null;
  const g = c.getContext('2d');
  if (!g) return null;
  if (sc !== 1) g.scale(sc, sc);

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
// Deterministic Parallax Starfield (Biome-Tinted)
// ---------------------------------------------------------------------------

function createStarfield(count = STAR_COUNT) {
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const r = new Float32Array(count);
  const depth = new Float32Array(count);
  const phase = new Float32Array(count);
  const tint = new Uint8Array(count);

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

function drawStarfield(ctx, stars, player, clock, reducedMotion, biomeIndex = 0, warpTicks = 0) {
  const pxOff = player ? (player.x - ARENA_W * 0.5) : 0;
  const pyOff = player ? (player.y - ARENA_H * 0.5) : 0;
  const palette = BIOME_STAR_TINTS[((biomeIndex | 0) % 8 + 8) % 8] || BIOME_STAR_TINTS[0];
  const warpFrac = !reducedMotion && warpTicks > 0 ? Math.min(1, warpTicks / 90) : 0;

  ctx.save();
  for (let i = 0; i < stars.count; i++) {
    const d = reducedMotion ? 0 : stars.depth[i];
    let sx = stars.x[i] - pxOff * d;
    let sy = stars.y[i] - pyOff * d;
    if (sx < 0) sx += ARENA_W;
    else if (sx >= ARENA_W) sx -= ARENA_W;
    if (sy < 0) sy += ARENA_H;
    else if (sy >= ARENA_H) sy -= ARENA_H;

    const twinkle = reducedMotion
      ? 0.55
      : 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(clock * (1.2 + stars.depth[i] * 55) + stars.phase[i]));
    const t = stars.tint[i];
    const alpha = t === 0 ? twinkle * 0.78 : twinkle;

    if (warpFrac > 0.04) {
      // Luminous radial hyperspace star-streaks during seamless level jumps!
      const dx = sx - ARENA_W * 0.5;
      const dy = sy - ARENA_H * 0.5;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const streak = (14 + dist * 0.24) * warpFrac * (0.6 + d * 22);
      ctx.strokeStyle = `rgba(${palette[t]}, ${Math.min(1, alpha * 1.15).toFixed(3)})`;
      ctx.lineWidth = stars.r[i] * (0.7 + warpFrac * 0.8);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + (dx / dist) * streak, sy + (dy / dist) * streak);
      ctx.stroke();
    } else {
      ctx.fillStyle = `rgba(${palette[t]}, ${alpha.toFixed(3)})`;
      const rad = stars.r[i] * 0.55;
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, TWO_PI);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Draws an unmistakable animated deep-space celestial landmark unique to each of the 8 Realms
 * behind the spacetime grid (zero heavy gradients per frame, < 0.3ms GPU cost!).
 */
function drawCosmicLandmark(ctx, sim, clock, reducedMotion) {
  const landmark = sim?.biome?.landmark;
  if (!landmark) return;
  const pxOff = sim?.player ? (sim.player.x - ARENA_W * 0.5) * 0.025 : 0;
  const pyOff = sim?.player ? (sim.player.y - ARENA_H * 0.5) * 0.025 : 0;
  const t = reducedMotion ? 0 : clock;

  ctx.save();
  ctx.translate(ARENA_W * 0.5 - pxOff, ARENA_H * 0.5 - pyOff);

  if (landmark === 'accretion_disk') {
    // 1. KEPLER ACCRETION BELT: Tilted glowing amber-cyan accretion disk & dark planetary core
    ctx.rotate(-0.22);
    ctx.globalCompositeOperation = 'lighter';
    for (let r = 0; r < 4; r++) {
      const rx = 250 + r * 58;
      const ry = 82 + r * 19;
      ctx.strokeStyle = r % 2 === 0 ? 'rgba(56, 249, 255, 0.13)' : 'rgba(255, 184, 77, 0.14)';
      ctx.lineWidth = 4 - r * 0.5;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, t * (0.14 - r * 0.02), t * (0.14 - r * 0.02) + Math.PI * 1.65);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(4, 10, 26, 0.78)';
    ctx.beginPath();
    ctx.arc(0, 0, 74, 0, TWO_PI);
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 249, 255, 0.28)';
    ctx.lineWidth = 2;
    ctx.stroke();
  } else if (landmark === 'solar_limb') {
    // 2. HELIOS PHOTOSPHERE: Massive glowing curved solar horizon + breathing magnetic loops
    ctx.translate(390, 310);
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = 'rgba(255, 148, 56, 0.20)';
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.arc(0, 0, 420, Math.PI * 0.92, Math.PI * 1.56);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 224, 128, 0.28)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, 0, 412, Math.PI * 0.94, Math.PI * 1.54);
    ctx.stroke();
    // Animated magnetic prominence loops rising off the solar limb
    for (let k = 0; k < 3; k++) {
      const a = Math.PI * (1.05 + k * 0.18) + Math.sin(t * 0.5 + k) * 0.03;
      const lx = Math.cos(a) * 412;
      const ly = Math.sin(a) * 412;
      const loopR = 46 + k * 14 + Math.sin(t * 1.4 + k * 2) * 8;
      ctx.strokeStyle = 'rgba(255, 120, 46, 0.22)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(lx, ly, loopR, a - 1.2, a + 1.2);
      ctx.stroke();
    }
  } else if (landmark === 'magnetar_pulsar') {
    // 3. VELA MAGNETAR: Spinning neutron core with sweeping twin lighthouse gamma jets & dipole arcs
    ctx.globalCompositeOperation = 'lighter';
    const spin = t * 0.65;
    ctx.save();
    ctx.rotate(spin);
    ctx.fillStyle = 'rgba(157, 125, 255, 0.08)';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(780, -95);
    ctx.lineTo(780, 95);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-780, -95);
    ctx.lineTo(-780, 95);
    ctx.closePath();
    ctx.fill();
    // Dipole field loops
    ctx.strokeStyle = 'rgba(56, 249, 255, 0.14)';
    ctx.lineWidth = 1.6;
    for (let k = 1; k <= 3; k++) {
      ctx.beginPath();
      ctx.ellipse(0, -55 * k, 44 * k, 58 * k, 0, 0, TWO_PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 55 * k, 44 * k, 58 * k, 0, 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = 'rgba(220, 200, 255, 0.36)';
    ctx.beginPath();
    ctx.arc(0, 0, 18 + Math.sin(t * 6) * 2.5, 0, TWO_PI);
    ctx.fill();
  } else if (landmark === 'aurora_curtain') {
    // 4. CARINA CRYO NEBULA: Rippling multi-wave emerald & glacial ice aurora curtains
    ctx.globalCompositeOperation = 'lighter';
    for (let band = 0; band < 3; band++) {
      ctx.strokeStyle = band === 1 ? 'rgba(78, 242, 184, 0.15)' : 'rgba(124, 232, 255, 0.13)';
      ctx.lineWidth = 22 - band * 4;
      ctx.beginPath();
      for (let x = -660; x <= 660; x += 60) {
        const y =
          -140 +
          band * 115 +
          Math.sin(x * 0.0055 + t * (0.45 + band * 0.12) + band) * 58 +
          Math.cos(x * 0.009 - t * 0.3) * 24;
        if (x === -660) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  } else if (landmark === 'dyson_megastructure') {
    // 5. KARDASHEV DYSON LATTICE: Colossal counter-rotating hexagonal megastructure rings
    ctx.globalCompositeOperation = 'lighter';
    for (let ring = 0; ring < 3; ring++) {
      ctx.save();
      ctx.rotate(t * (ring % 2 === 0 ? 0.07 : -0.05) + ring * 0.5);
      const rad = 175 + ring * 95;
      ctx.strokeStyle = ring === 1 ? 'rgba(251, 191, 36, 0.13)' : 'rgba(46, 242, 184, 0.14)';
      ctx.lineWidth = ring === 0 ? 3.2 : 1.8;
      ctx.beginPath();
      for (let s = 0; s < 6; s++) {
        const a = (s * TWO_PI) / 6;
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
  } else if (landmark === 'einstein_lens') {
    // 6. EINSTEIN RING: Prismatic gravitational lensing halos & warped starlight arcs
    ctx.globalCompositeOperation = 'lighter';
    for (let k = 0; k < 4; k++) {
      const r = 135 + k * 64;
      const rot = t * (0.12 - k * 0.025) * (k % 2 === 0 ? 1 : -1);
      ctx.strokeStyle = k % 2 === 0 ? 'rgba(255, 209, 102, 0.17)' : 'rgba(232, 121, 249, 0.15)';
      ctx.lineWidth = 3.5 - k * 0.5;
      ctx.beginPath();
      ctx.arc(0, 0, r, rot, rot + Math.PI * 1.15);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r, rot + Math.PI * 1.32, rot + Math.PI * 1.85);
      ctx.stroke();
    }
  } else if (landmark === 'supernova_shell') {
    // 7. CRAB SUPERNOVA REMNANT: Expanding pulsar-wind synchrotron shock rings
    ctx.globalCompositeOperation = 'lighter';
    for (let k = 0; k < 4; k++) {
      const phase = ((t * 0.16 + k * 0.25) % 1);
      const r = 70 + phase * 440;
      const alpha = (1 - phase) * 0.2;
      ctx.strokeStyle = k % 2 === 0 ? `rgba(34, 211, 238, ${alpha.toFixed(3)})` : `rgba(244, 63, 94, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 3.2 * (1 - phase * 0.5);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TWO_PI);
      ctx.stroke();
    }
  } else if (landmark === 'black_hole_horizon') {
    // 8. GARGANTUA EVENT HORIZON: Relativistic black-hole shadow + glowing white-gold photon ring
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.24)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.ellipse(0, 0, 340, 74, -0.14, 0, TWO_PI);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 82, 184, 0.18)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(0, 0, 410, 96, -0.14, t * 0.15, t * 0.15 + Math.PI * 1.7);
    ctx.stroke();
    // Photon sphere ring
    ctx.strokeStyle = 'rgba(255, 244, 204, 0.34)';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(0, 0, 128, 0, TWO_PI);
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(2, 1, 6, 0.90)';
    ctx.beginPath();
    ctx.arc(0, 0, 124, 0, TWO_PI);
    ctx.fill();
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

function hasSynergy(player, synId) {
  return Boolean(player && Array.isArray(player.synergies) && player.synergies.includes(synId));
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

function drawLightningSegment(ctx, x1, y1, x2, y2, clock, seed, col, width = 1.7) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 2) return;
  const nx = -dy / dist;
  const ny = dx / dist;
  const amp = Math.min(9, dist * 0.14);

  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    for (let s = 1; s < 5; s++) {
      const u = s * 0.2;
      const offset = Math.sin(clock * 28 + seed + s * 4.3) * amp * Math.sin(u * Math.PI);
      ctx.lineTo(x1 + dx * u + nx * offset, y1 + dy * u + ny * offset);
    }
    ctx.lineTo(x2, y2);
  };

  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = col;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = width * 2.8;
  trace();
  ctx.stroke();

  ctx.strokeStyle = '#ffffff';
  ctx.globalAlpha = 0.88;
  ctx.lineWidth = width;
  trace();
  ctx.stroke();
}

// ---------------------------------------------------------------------------
// Arena Frame, Gravity Wells, Biome Hazards & Lasers
// ---------------------------------------------------------------------------

function drawArenaFrame(ctx, sim, chronoRatio) {
  const hasBoss = Boolean(sim && sim.boss && sim.boss.hp > 0);
  const biomeAccent = sim?.biome?.accent || '#56d4ff';
  const cornerCol = chronoRatio > 0.35
    ? '#7df6ff'
    : hasBoss
      ? (sim?.boss?.color || biomeAccent)
      : biomeAccent;
  const borderCol = chronoRatio > 0.35
    ? 'rgba(92, 238, 255, 0.42)'
    : hexAlpha(cornerCol, hasBoss ? 0.40 : 0.28);

  ctx.save();
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(1, 1, ARENA_W - 2, ARENA_H - 2);

  // Precision sci-fi corner L-brackets
  const len = 24;
  ctx.strokeStyle = cornerCol;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(2, len);
  ctx.lineTo(2, 2);
  ctx.lineTo(len, 2);
  ctx.moveTo(ARENA_W - len, 2);
  ctx.lineTo(ARENA_W - 2, 2);
  ctx.lineTo(ARENA_W - 2, len);
  ctx.moveTo(2, ARENA_H - len);
  ctx.lineTo(2, ARENA_H - 2);
  ctx.lineTo(len, ARENA_H - 2);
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
    const isBinary = Boolean(w.bossBinary);
    const primary = isBinary
      ? (isAttractor ? '#ff44cc' : '#ffd166')
      : (isAttractor ? '#4df0ff' : '#ff6b4a');
    const secondary = isBinary
      ? (isAttractor ? '#ffd166' : '#ff44cc')
      : (isAttractor ? '#9f5cff' : '#ff4ec8');
    const wellR = (w.radius > 0 ? w.radius : 145) * lifeScale;
    const coreR = (isAttractor ? 16 : 14) * lifeScale;
    const rot = reducedMotion ? 0 : clock * (isAttractor ? 1.85 : -2.1) + (w.id || i) * 1.1;

    ctx.save();
    ctx.translate(w.x, w.y);

    const glow = getGlowBlobSprite(cache, isBinary ? '#ff44cc' : (isAttractor ? '#7b4dff' : '#ff5a6e'));
    if (glow) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.52 * lifeScale;
      const gSize = wellR * 1.45;
      ctx.drawImage(glow, -gSize * 0.5, -gSize * 0.5, gSize, gSize);
    }

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 0.24 * lifeScale;
    ctx.strokeStyle = primary;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([6, 9]);
    ctx.beginPath();
    ctx.arc(0, 0, wellR * 0.66, 0, TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);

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

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = lifeScale;
    if (isAttractor) {
      ctx.fillStyle = '#02040a';
      ctx.beginPath();
      ctx.arc(0, 0, coreR, 0, TWO_PI);
      ctx.fill();

      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = isBinary ? '#ffd166' : '#c4fbff';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, coreR + 0.8, 0, TWO_PI);
      ctx.stroke();

      ctx.strokeStyle = secondary;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, coreR + 4.2, rot, rot + Math.PI * 1.4);
      ctx.stroke();
    } else {
      ctx.fillStyle = isBinary ? '#ff8833' : '#ff5a78';
      ctx.beginPath();
      ctx.arc(0, 0, coreR * 0.92, 0, TWO_PI);
      ctx.fill();

      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = '#fff3df';
      ctx.beginPath();
      ctx.arc(0, 0, coreR * 0.52, 0, TWO_PI);
      ctx.fill();

      ctx.strokeStyle = isBinary ? '#ffd166' : '#ff9c66';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(0, 0, coreR + 3.5, 0, TWO_PI);
      ctx.stroke();
    }

    ctx.restore();
  }
}

/**
 * Renders V2 Biome Hazards:
 * - `solar_flare`: telegraph corridor warning rails + blinding active plasma sweep
 * - `phase_rift`: emerald spacetime fissures pulsing with quantum warp rings
 * - `temporal_drift`: translucent cryo-violet stasis slow bubbles
 */
function drawBiomeHazards(ctx, cache, hazards, clock, reducedMotion) {
  if (!Array.isArray(hazards) || hazards.length === 0) return;

  ctx.save();
  for (let i = 0; i < hazards.length; i++) {
    const hz = hazards[i];
    if (!hz || hz.dead) continue;

    const isTelegraph = hz.state === 'telegraph';

    if (hz.kind === 'solar_flare') {
      const angle = hz.angle || 0;
      const len = hz.length || 1600;
      const width = hz.width || 52;
      const halfW = width * 0.5;
      const halfL = len * 0.5;

      ctx.save();
      ctx.translate(hz.x, hz.y);
      ctx.rotate(angle);

      if (isTelegraph) {
        const maxT = hz.maxTelegraphTicks || 68;
        const progress = Math.max(0, Math.min(1, 1 - (hz.telegraphTicks ?? hz.timer ?? maxT) / maxT));
        const blink = reducedMotion ? 0.72 : 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(clock * (12 + progress * 22)));

        // Translucent warning danger corridor
        ctx.fillStyle = `rgba(255, 92, 36, ${(0.08 + progress * 0.16).toFixed(3)})`;
        ctx.fillRect(-halfL, -halfW, len, width);

        // Converging inner charge band
        const chargeH = Math.max(2, width * progress * 0.72);
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = `rgba(255, 194, 84, ${(0.12 + progress * 0.24).toFixed(3)})`;
        ctx.fillRect(-halfL, -chargeH * 0.5, len, chargeH);

        // Outer warning rails (dashed amber-crimson)
        ctx.strokeStyle = progress > 0.75 ? '#ffd166' : '#ff6b2b';
        ctx.globalAlpha = (0.45 + progress * 0.5) * blink;
        ctx.lineWidth = 1.6 + progress * 1.2;
        ctx.setLineDash([18, 12]);
        ctx.lineDashOffset = reducedMotion ? 0 : -clock * 160;
        ctx.beginPath();
        ctx.moveTo(-halfL, -halfW);
        ctx.lineTo(halfL, -halfW);
        ctx.moveTo(-halfL, halfW);
        ctx.lineTo(halfL, halfW);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        // Active scorching solar prominence sweep!
        const maxA = hz.maxActiveTicks || 72;
        const remA = hz.activeTicks ?? hz.timer ?? maxA;
        const fadeOut = remA < 14 ? Math.max(0, remA / 14) : 1;
        const pulse = reducedMotion ? 1 : 0.92 + 0.14 * Math.sin(clock * 46 + i * 2.1);

        ctx.globalCompositeOperation = 'lighter';
        // Layer 1: wide molten bloom
        ctx.fillStyle = `rgba(255, 78, 32, ${(0.28 * fadeOut).toFixed(3)})`;
        ctx.fillRect(-halfL, -halfW * 1.65 * pulse, len, width * 1.65 * pulse);

        // Layer 2: vivid solar orange ribbon
        ctx.fillStyle = `rgba(255, 148, 56, ${(0.72 * fadeOut).toFixed(3)})`;
        ctx.fillRect(-halfL, -halfW * 0.92 * pulse, len, width * 0.92 * pulse);

        // Layer 3: blinding gold-white solar core
        ctx.fillStyle = `rgba(255, 246, 206, ${(0.95 * fadeOut).toFixed(3)})`;
        ctx.fillRect(-halfL, -halfW * 0.36, len, width * 0.36);

        // Crisp high-energy plasma edge filaments
        ctx.strokeStyle = `rgba(255, 224, 128, ${(0.85 * fadeOut).toFixed(3)})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(-halfL, -halfW * 0.85);
        ctx.lineTo(halfL, -halfW * 0.85);
        ctx.moveTo(-halfL, halfW * 0.85);
        ctx.lineTo(halfL, halfW * 0.85);
        ctx.stroke();
      }

      ctx.restore();
    } else if (hz.kind === 'phase_rift') {
      const r = hz.radius || 66;
      const rot = reducedMotion ? 0 : clock * 1.6 + (hz.id || i);

      ctx.save();
      ctx.translate(hz.x, hz.y);

      if (isTelegraph) {
        const maxT = hz.maxTelegraphTicks || 48;
        const progress = Math.max(0, Math.min(1, 1 - (hz.telegraphTicks ?? hz.timer ?? maxT) / maxT));

        ctx.strokeStyle = `rgba(46, 242, 184, ${(0.35 + progress * 0.55).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([7, 7]);
        ctx.beginPath();
        ctx.arc(0, 0, r * (1.2 - progress * 0.2), 0, TWO_PI);
        ctx.stroke();
        ctx.setLineDash([]);

        // Forming vertical spatial tear hairline
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = '#a8ffe5';
        ctx.lineWidth = 1.5 + progress * 2.0;
        ctx.beginPath();
        ctx.moveTo(0, -r * 0.62 * progress);
        ctx.lineTo(0, r * 0.62 * progress);
        ctx.stroke();
      } else {
        const remA = hz.activeTicks ?? hz.timer ?? 100;
        const lifeFade = remA < 22 ? Math.max(0, remA / 22) : 1;

        const glow = getGlowBlobSprite(cache, '#2ef2b8');
        if (glow) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.45 * lifeFade;
          const gs = r * 2.8;
          ctx.drawImage(glow, -gs * 0.5, -gs * 0.5, gs, gs);
        }

        // Translucent emerald distortion field
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = lifeFade;
        ctx.fillStyle = 'rgba(14, 72, 62, 0.22)';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.75, 0, TWO_PI);
        ctx.fill();

        // Counter-rotating quantum rift arcs
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = '#2ef2b8';
        ctx.lineWidth = 2.0;
        ctx.globalAlpha = 0.78 * lifeFade;
        for (let k = 0; k < 3; k++) {
          const a = rot + (k * TWO_PI) / 3;
          ctx.beginPath();
          ctx.arc(0, 0, r * 0.76, a, a + 1.25);
          ctx.stroke();
        }

        // Jagged glowing spacetime fissure slit at center
        ctx.fillStyle = '#031c18';
        ctx.strokeStyle = '#9effe2';
        ctx.lineWidth = 2.2;
        ctx.globalAlpha = 0.95 * lifeFade;
        ctx.beginPath();
        ctx.moveTo(0, -r * 0.64);
        ctx.lineTo(r * 0.18, -r * 0.16);
        ctx.lineTo(r * 0.10, r * 0.18);
        ctx.lineTo(0, r * 0.64);
        ctx.lineTo(-r * 0.18, r * 0.14);
        ctx.lineTo(-r * 0.11, -r * 0.20);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, -r * 0.48);
        ctx.lineTo(3, -r * 0.10);
        ctx.lineTo(-3, r * 0.14);
        ctx.lineTo(0, r * 0.48);
        ctx.stroke();
      }

      ctx.restore();
    } else if (hz.kind === 'temporal_drift') {
      const r = hz.radius || 132;
      const rot = reducedMotion ? 0 : clock * 0.55 + (hz.id || i);

      ctx.save();
      ctx.translate(hz.x, hz.y);

      if (isTelegraph) {
        const maxT = hz.maxTelegraphTicks || 40;
        const progress = Math.max(0, Math.min(1, 1 - (hz.telegraphTicks ?? hz.timer ?? maxT) / maxT));
        ctx.strokeStyle = `rgba(156, 216, 255, ${(0.25 + progress * 0.45).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 8]);
        ctx.beginPath();
        ctx.arc(0, 0, r * (0.5 + progress * 0.5), 0, TWO_PI);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        const remA = hz.activeTicks ?? hz.timer ?? 100;
        const lifeFade = remA < 26 ? Math.max(0, remA / 26) : 1;

        // Soft frost-violet slow bubble fill
        ctx.globalAlpha = lifeFade;
        ctx.fillStyle = 'rgba(116, 174, 255, 0.08)';
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TWO_PI);
        ctx.fill();

        // Inner stasis ring
        ctx.fillStyle = 'rgba(176, 134, 255, 0.06)';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.62, 0, TWO_PI);
        ctx.fill();

        // Outer crystalline boundary
        ctx.strokeStyle = 'rgba(156, 216, 255, 0.52)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([10, 6]);
        ctx.lineDashOffset = reducedMotion ? 0 : clock * 18;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TWO_PI);
        ctx.stroke();
        ctx.setLineDash([]);

        // Rotating cryo hexagon & 6 crystalline frost spokes
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(186, 224, 255, 0.30)';
        ctx.lineWidth = 1.2;
        drawPolygonPath(ctx, 6, r * 0.86, rot);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(198, 153, 255, 0.28)';
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = -rot * 0.7 + (k * TWO_PI) / 6;
          ctx.moveTo(Math.cos(a) * r * 0.22, Math.sin(a) * r * 0.22);
          ctx.lineTo(Math.cos(a) * r * 0.72, Math.sin(a) * r * 0.72);
        }
        ctx.stroke();

        // Center frost diamond
        ctx.fillStyle = 'rgba(206, 240, 255, 0.45)';
        drawPolygonPath(ctx, 4, 8, rot * 1.4);
        ctx.fill();
      }

      ctx.restore();
    } else if (hz.kind === 'pulsar_beam' || hz.kind === 'laser_gate') {
      const isPulsar = hz.kind === 'pulsar_beam';
      const angle = hz.angle || 0;
      const len = hz.length || 1600;
      const width = hz.width || 30;
      const halfW = width * 0.5;
      const halfL = len * 0.5;
      const primaryRgb = isPulsar ? '167, 139, 250' : '46, 242, 184';
      const coreHex = isPulsar ? '#f5d0fe' : '#fef08a';

      ctx.save();
      ctx.translate(hz.x, hz.y);
      ctx.rotate(angle);
      if (isTelegraph) {
        const maxT = hz.maxTelegraphTicks || 56;
        const prog = Math.max(0, Math.min(1, 1 - (hz.telegraphTicks ?? hz.timer ?? maxT) / maxT));
        ctx.fillStyle = `rgba(${primaryRgb}, ${(0.08 + prog * 0.16).toFixed(3)})`;
        ctx.fillRect(-halfL, -halfW, len, width);
        ctx.strokeStyle = `rgba(${primaryRgb}, ${(0.45 + prog * 0.5).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([14, 10]);
        ctx.lineDashOffset = reducedMotion ? 0 : -clock * 150;
        ctx.beginPath();
        ctx.moveTo(-halfL, -halfW);
        ctx.lineTo(halfL, -halfW);
        ctx.moveTo(-halfL, halfW);
        ctx.lineTo(halfL, halfW);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        const remA = hz.activeTicks ?? hz.timer ?? 90;
        const fadeOut = remA < 14 ? Math.max(0, remA / 14) : 1;
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = `rgba(${primaryRgb}, ${(0.32 * fadeOut).toFixed(3)})`;
        ctx.fillRect(-halfL, -halfW * 1.5, len, width * 1.5);
        ctx.fillStyle = `rgba(${primaryRgb}, ${(0.76 * fadeOut).toFixed(3)})`;
        ctx.fillRect(-halfL, -halfW * 0.82, len, width * 0.82);
        ctx.fillStyle = coreHex;
        ctx.globalAlpha = 0.92 * fadeOut;
        ctx.fillRect(-halfL, -halfW * 0.3, len, width * 0.3);
      }
      if (isPulsar) {
        // Spinning neutron anchor core
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = '#e9d5ff';
        ctx.beginPath();
        ctx.arc(0, 0, 12, 0, TWO_PI);
        ctx.fill();
      }
      ctx.restore();
    } else if (hz.kind === 'shockwave_ring') {
      const r = hz.radius || 28;
      const gapAng = hz.gapAngle || 0;
      const halfGap = (hz.gapArc || 0.74) * 0.5;
      const ringW = hz.ringWidth || 24;
      ctx.save();
      ctx.translate(hz.x, hz.y);
      if (isTelegraph) {
        const maxT = hz.maxTelegraphTicks || 46;
        const prog = Math.max(0, Math.min(1, 1 - (hz.telegraphTicks ?? hz.timer ?? maxT) / maxT));
        ctx.strokeStyle = `rgba(34, 211, 238, ${(0.35 + prog * 0.55).toFixed(3)})`;
        ctx.lineWidth = 2.2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, 26 + prog * 28, 0, TWO_PI);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        const fade = Math.max(0.15, 1 - r / (hz.maxRadius || 820));
        ctx.globalCompositeOperation = 'lighter';
        // Lethal cyan-magenta expanding arc (omitting the safe harmonic gap!)
        const startA = gapAng + halfGap;
        const endA = gapAng + TWO_PI - halfGap;
        ctx.strokeStyle = `rgba(244, 63, 94, ${(0.34 * fade).toFixed(3)})`;
        ctx.lineWidth = ringW;
        ctx.beginPath();
        ctx.arc(0, 0, r, startA, endA);
        ctx.stroke();

        ctx.strokeStyle = `rgba(34, 211, 238, ${(0.88 * fade).toFixed(3)})`;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(0, 0, r, startA, endA);
        ctx.stroke();

        // Crisp glowing emerald markers flanking the safe passage gap!
        ctx.strokeStyle = `rgba(52, 211, 153, ${(0.78 * fade).toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, r, gapAng - halfGap, gapAng + halfGap);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    } else if (hz.kind === 'meteor') {
      const r = hz.radius || 20;
      const ang = Math.atan2(hz.vy || 1, hz.vx || 1);
      ctx.save();
      ctx.translate(hz.x, hz.y);
      ctx.rotate(ang);
      ctx.globalCompositeOperation = 'lighter';
      // Fiery tapered comet plasma tail
      const tailLen = r * 5.2;
      const grad = ctx.createLinearGradient(r, 0, -tailLen, 0);
      grad.addColorStop(0, 'rgba(255, 245, 200, 0.95)');
      grad.addColorStop(0.32, 'rgba(255, 138, 61, 0.72)');
      grad.addColorStop(1, 'rgba(255, 56, 36, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(r * 0.9, 0);
      ctx.lineTo(-tailLen, -r * 0.95);
      ctx.lineTo(-tailLen * 0.7, 0);
      ctx.lineTo(-tailLen, r * 0.95);
      ctx.closePath();
      ctx.fill();
      // Molten rock core
      ctx.fillStyle = '#fff3c4';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    } else if (hz.kind === 'aegis_pod') {
      const r = hz.radius || 22;
      const pulse = reducedMotion ? 1 : 0.92 + 0.12 * Math.sin(clock * 7);
      ctx.save();
      ctx.translate(hz.x, hz.y);
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.85)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, r * pulse, 0, TWO_PI);
      ctx.stroke();
      ctx.fillStyle = 'rgba(52, 211, 153, 0.25)';
      ctx.fill();
      // Glowing shield cross inside pod
      ctx.fillStyle = '#ecfdf5';
      ctx.fillRect(-3, -10, 6, 20);
      ctx.fillRect(-10, -3, 20, 6);
      if (hz.ownerLabel) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.font = '700 10px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#a7f3d0';
        ctx.fillText(hz.ownerLabel.slice(0, 16), 0, -r - 8);
      }
      ctx.restore();
    }
  }
  ctx.restore();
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

      ctx.globalAlpha = 0.4 + progress * 0.6;
      ctx.strokeStyle = '#ffcf70';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(x1, y1, 6 + (1 - progress) * 16, 0, TWO_PI);
      ctx.stroke();
    } else {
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

      ctx.globalAlpha = 0.28 * intensity;
      ctx.strokeStyle = col;
      ctx.lineWidth = w * 3.2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.globalAlpha = 0.85 * intensity;
      ctx.lineWidth = w * 1.3;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.globalAlpha = 0.96 * intensity;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.5, w * 0.5);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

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

// ---------------------------------------------------------------------------
// 8 Enemy Archetypes + Glowing Elite Affix Rings/Crowns
// ---------------------------------------------------------------------------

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

function drawEliteAffixAura(ctx, e, r, clock, reducedMotion) {
  const affix = e.eliteAffix;
  if (!affix) return;
  const spec = ELITE_AFFIX_STYLE[affix] || { color: e.affixColor || '#ffe64d', label: affix };
  const col = e.affixColor || spec.color;
  const rot = reducedMotion ? 0 : clock * 2.1 + (e.id || 0);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  if (affix === 'PHANTOM') {
    // Ghosted double phase ring + side diamonds
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(0, 0, r + 7, rot, rot + TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.85;
    for (let k = 0; k < 2; k++) {
      const a = rot * 1.3 + k * Math.PI;
      const px = Math.cos(a) * (r + 9);
      const py = Math.sin(a) * (r + 9);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, py, 2.4, 0, TWO_PI);
      ctx.fill();
    }
  } else if (affix === 'VOLATILE') {
    // Pulsing jagged 8-spike hazard corona
    const pulse = reducedMotion ? 1 : 0.92 + 0.14 * Math.sin(clock * 11 + (e.id || 0));
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.82;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let k = 0; k < 16; k++) {
      const a = rot * 0.6 + (k * TWO_PI) / 16;
      const rad = (k & 1) === 0 ? (r + 9.5) * pulse : r + 4.5;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  } else if (affix === 'GRAV_BOUND') {
    // Dual orbiting gravity tether arcs + inward pull ticks
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.78;
    ctx.lineWidth = 2.0;
    for (let k = 0; k < 2; k++) {
      const a = -rot + k * Math.PI;
      ctx.beginPath();
      ctx.arc(0, 0, r + 8, a, a + 2.0);
      ctx.stroke();
    }
    ctx.lineWidth = 1.3;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    for (let k = 0; k < 4; k++) {
      const a = rot * 0.5 + k * (Math.PI * 0.5);
      ctx.moveTo(Math.cos(a) * (r + 13), Math.sin(a) * (r + 13));
      ctx.lineTo(Math.cos(a) * (r + 6), Math.sin(a) * (r + 6));
    }
    ctx.stroke();
  } else {
    // OVERCHARGED: blazing golden 4-point crown chevrons + electric ring
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, r + 6.5, 0, TWO_PI);
    ctx.stroke();

    ctx.lineWidth = 2.0;
    ctx.globalAlpha = 0.92;
    for (let k = 0; k < 4; k++) {
      const a = rot * 0.9 + k * (Math.PI * 0.5);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const bx = ca * (r + 11.5);
      const by = sa * (r + 11.5);
      ctx.beginPath();
      ctx.moveTo(ca * (r + 6.5) - sa * 3.5, sa * (r + 6.5) + ca * 3.5);
      ctx.lineTo(bx, by);
      ctx.lineTo(ca * (r + 6.5) + sa * 3.5, sa * (r + 6.5) - ca * 3.5);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function drawEliteMiniTag(ctx, e, r) {
  if (!e.eliteAffix) return;
  const spec = ELITE_AFFIX_STYLE[e.eliteAffix] || { color: e.affixColor || '#ffe64d', label: e.eliteAffix };
  const col = e.affixColor || spec.color;
  const text = spec.label;
  const tagY = e.y - r - 17;
  const padW = text.length * 5.2 + 10;
  const tagH = 12;

  ctx.save();
  ctx.fillStyle = 'rgba(6, 9, 20, 0.86)';
  ctx.strokeStyle = hexAlpha(col, 0.78);
  ctx.lineWidth = 1;
  roundedRectPath(ctx, e.x - padW * 0.5, tagY - tagH * 0.5, padW, tagH, 3);
  ctx.fill();
  ctx.stroke();

  ctx.font = `700 8px ${MONO_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = col;
  ctx.fillText(text, e.x, tagY + 0.5);
  ctx.restore();
}

function drawEnemies(ctx, cache, enemies, hitFlashMap, player, clock, reducedMotion) {
  if (!Array.isArray(enemies) || enemies.length === 0) return;

  // Pass 0: Leech translucent tether aura rings drawn beneath all enemy hulls
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e || e.dead || e.kind !== 'leech') continue;
    const auraR = e.auraRadius || 195;
    const pulse = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(clock * 4.2 + (e.id || i));

    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.fillStyle = 'rgba(136, 48, 212, 0.055)';
    ctx.beginPath();
    ctx.arc(0, 0, auraR, 0, TWO_PI);
    ctx.fill();

    ctx.strokeStyle = `rgba(198, 82, 255, ${(0.24 + pulse * 0.16).toFixed(3)})`;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([7, 8]);
    ctx.lineDashOffset = reducedMotion ? 0 : clock * 26;
    ctx.beginPath();
    ctx.arc(0, 0, auraR, 0, TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);

    // Inward pulsing drain wave ring
    if (!reducedMotion) {
      const waveFrac = 1 - ((clock * 0.65 + (e.id || i) * 0.3) % 1);
      ctx.strokeStyle = `rgba(198, 82, 255, ${(waveFrac * 0.22).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(0, 0, auraR * waveFrac, 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();

    // Wavy drain tether when player is inside leech aura
    if (player && !player.dead) {
      const dx = player.x - e.x;
      const dy = player.y - e.y;
      if (dx * dx + dy * dy <= auraR * auraR) {
        ctx.save();
        drawLightningSegment(ctx, e.x, e.y, player.x, player.y, clock * 0.5, e.id || i, '#c652ff', 1.35);
        ctx.restore();
      }
    }
  }

  // Pass 1: Enemy bodies, Elite rings, and mini HP / affix tags
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e || e.dead) continue;

    const r = e.radius > 0 ? e.radius : 15;
    const col = e.color || '#ff4f8b';
    const isFlashing = (e.hitFlashTicks > 0) || (hitFlashMap.get(e.id) > 0);
    const strokeCol = isFlashing ? '#ffffff' : col;
    const fillCore = isFlashing ? 'rgba(255, 255, 255, 0.72)' : '#090e1f';

    let spawnScale = 1;
    if (e.spawnAnimTicks > 0) {
      const p = Math.max(0, Math.min(1, 1 - e.spawnAnimTicks / 16));
      spawnScale = 0.28 + 0.72 * (1 - (1 - p) * (1 - p));
    }

    ctx.save();
    ctx.translate(e.x, e.y);

    // Subtle additive glow stamp behind enemy (zero shadowBlur)
    const glow = getGlowBlobSprite(cache, isFlashing ? '#ffffff' : (e.affixColor || col));
    if (glow) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = isFlashing ? 0.55 : (e.eliteAffix ? 0.38 : 0.28);
      const gs = r * (e.eliteAffix ? 4.0 : 3.4) * spawnScale;
      ctx.drawImage(glow, -gs * 0.5, -gs * 0.5, gs, gs);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }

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

    // Glowing Elite Affix ring / crown around hull
    if (e.eliteAffix) {
      drawEliteAffixAura(ctx, e, r, clock, reducedMotion);
    }

    const heading = typeof e.angle === 'number' && (e.kind === 'sniper' || e.kind === 'lancer' || e.angle !== 0)
      ? e.angle
      : (e.vx || e.vy)
        ? Math.atan2(e.vy, e.vx)
        : 0;

    switch (e.kind) {
      case 'swarm': {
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
        ctx.rotate(heading);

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
        const spin = reducedMotion ? 0 : clock * 1.2 + (e.id || i);
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.2;
        drawPolygonPath(ctx, 6, r, spin * 0.45);
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = isFlashing ? '#ffffff' : '#e0b3ff';
        ctx.lineWidth = 1.2;
        drawPolygonPath(ctx, 6, r * 0.56, -spin * 0.8);
        ctx.stroke();

        ctx.fillStyle = isFlashing ? '#ffffff' : '#d59aff';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.24, 0, TWO_PI);
        ctx.fill();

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
        const spin = reducedMotion ? 0 : clock * 1.55 * (e.strafeDir || 1) + (e.id || i);
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.2;
        drawPolygonPath(ctx, 3, r * 1.12, spin);
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = isFlashing ? '#ffffff' : '#a8ffe9';
        ctx.lineWidth = 1.4;
        drawPolygonPath(ctx, 3, r * 0.58, -spin * 1.35 + Math.PI);
        ctx.stroke();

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
        const slowRot = reducedMotion ? 0 : clock * 0.42;
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.8;
        drawPolygonPath(ctx, 8, r, slowRot);
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = isFlashing ? '#ffffff' : '#ff8a5c';
        ctx.lineWidth = 3.2;
        for (let k = 0; k < 4; k++) {
          const a = slowRot + k * (Math.PI * 0.5);
          ctx.beginPath();
          ctx.arc(0, 0, r + 4.5, a - 0.36, a + 0.36);
          ctx.stroke();
        }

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

      case 'lancer': {
        // V2 Enemy #6: Sleek twin-blade spearhead dart + high-speed charge telegraph streak
        const lanceAngle = (e.chargeState === 'telegraph' || e.chargeState === 'dash')
          ? (typeof e.chargeAngle === 'number' ? e.chargeAngle : heading)
          : heading;
        ctx.rotate(lanceAngle);

        if (e.chargeState === 'telegraph') {
          const frac = Math.max(0, Math.min(1, 1 - (e.chargeTicks || 0) / 32));
          ctx.globalCompositeOperation = 'lighter';
          // Locking charge lane streak ahead of lancer
          ctx.strokeStyle = `rgba(255, 142, 64, ${(0.35 + frac * 0.55).toFixed(3)})`;
          ctx.lineWidth = 2.2 + frac * 1.8;
          ctx.setLineDash([12, 7]);
          ctx.lineDashOffset = reducedMotion ? 0 : -clock * 190;
          ctx.beginPath();
          ctx.moveTo(r * 1.4, 0);
          ctx.lineTo(r * 1.4 + 210 + frac * 110, 0);
          ctx.stroke();
          ctx.setLineDash([]);

          // Forward warning chevrons
          ctx.strokeStyle = '#ffd166';
          ctx.lineWidth = 1.6;
          for (let c = 0; c < 3; c++) {
            const cx = r * 2.4 + c * 42;
            ctx.beginPath();
            ctx.moveTo(cx - 7, -6);
            ctx.lineTo(cx, 0);
            ctx.lineTo(cx - 7, 6);
            ctx.stroke();
          }

          // Converging nose lock ring
          ctx.strokeStyle = '#ffe28a';
          ctx.beginPath();
          ctx.arc(r * 0.9, 0, 5 + (1 - frac) * 14, 0, TWO_PI);
          ctx.stroke();
          ctx.globalCompositeOperation = 'source-over';
        } else if (e.chargeState === 'dash') {
          // Blazing plasma afterburner speed-cone behind dashing lancer
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = 'rgba(255, 123, 57, 0.55)';
          ctx.beginPath();
          ctx.moveTo(-r * 0.7, -r * 0.55);
          ctx.lineTo(-r * 4.4, 0);
          ctx.lineTo(-r * 0.7, r * 0.55);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = 'rgba(255, 240, 178, 0.92)';
          ctx.beginPath();
          ctx.moveTo(-r * 0.7, -r * 0.24);
          ctx.lineTo(-r * 2.6, 0);
          ctx.lineTo(-r * 0.7, r * 0.24);
          ctx.closePath();
          ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
        }

        // Twin-blade spearhead chassis
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(r * 1.6, -r * 0.16);   // Upper twin blade tip
        ctx.lineTo(r * 0.35, -r * 0.78);
        ctx.lineTo(-r * 1.05, -r * 0.95); // Swept upper fin
        ctx.lineTo(-r * 0.65, -r * 0.24);
        ctx.lineTo(-r * 1.15, 0);         // Tail thruster notch
        ctx.lineTo(-r * 0.65, r * 0.24);
        ctx.lineTo(-r * 1.05, r * 0.95);  // Swept lower fin
        ctx.lineTo(r * 0.35, r * 0.78);
        ctx.lineTo(r * 1.6, r * 0.16);    // Lower twin blade tip
        ctx.lineTo(r * 0.68, 0);          // Central split prong groove
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Molten spear core
        ctx.fillStyle = isFlashing ? '#ffffff' : '#ffd166';
        ctx.beginPath();
        ctx.moveTo(r * 0.55, 0);
        ctx.lineTo(-r * 0.25, -r * 0.26);
        ctx.lineTo(-r * 0.5, 0);
        ctx.lineTo(-r * 0.25, r * 0.26);
        ctx.closePath();
        ctx.fill();
        break;
      }

      case 'prism': {
        // V2 Enemy #7: Rotating crystalline diamond refract-core
        const spin = reducedMotion ? 0.35 : clock * 1.35 * (e.strafeDir || 1) + (e.id || i);

        // Outer crystalline diamond
        ctx.fillStyle = fillCore;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.2;
        drawPolygonPath(ctx, 4, r * 1.16, spin);
        ctx.fill();
        ctx.stroke();

        // Counter-rotating refract facet square
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = isFlashing ? '#ffffff' : '#c49eff';
        ctx.lineWidth = 1.4;
        drawPolygonPath(ctx, 4, r * 0.76, -spin * 1.3 + Math.PI * 0.25);
        ctx.stroke();

        // Internal crystalline refraction cross-spokes
        ctx.strokeStyle = 'rgba(182, 252, 255, 0.7)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (let k = 0; k < 4; k++) {
          const a = spin + (k * Math.PI) * 0.5;
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * r * 1.16, Math.sin(a) * r * 1.16);
        }
        ctx.stroke();

        // Brilliant white-cyan prism core + 4 facet vertices
        ctx.fillStyle = '#ffffff';
        drawPolygonPath(ctx, 4, r * 0.34, spin);
        ctx.fill();

        ctx.fillStyle = '#9ef7ff';
        for (let k = 0; k < 4; k++) {
          const a = spin + (k * Math.PI) * 0.5;
          ctx.beginPath();
          ctx.arc(Math.cos(a) * r * 1.16, Math.sin(a) * r * 1.16, 2.6, 0, TWO_PI);
          ctx.fill();
        }
        ctx.globalCompositeOperation = 'source-over';
        break;
      }

      case 'leech': {
        // V2 Enemy #8: Dark-violet siphon emitter with 3 rotating scythe prongs + void eye
        const spin = reducedMotion ? 0 : clock * 1.4 + (e.id || i);

        // Outer emitter ring
        ctx.fillStyle = isFlashing ? 'rgba(255, 255, 255, 0.72)' : '#120724';
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.88, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();

        // 3 curved siphon-mandible blades orbiting core
        ctx.strokeStyle = isFlashing ? '#ffffff' : '#e08aff';
        ctx.lineWidth = 2.4;
        for (let k = 0; k < 3; k++) {
          const a = spin + (k * TWO_PI) / 3;
          ctx.beginPath();
          ctx.arc(0, 0, r * 1.18, a, a + 0.95);
          ctx.stroke();
        }

        // Pulsing violet siphon core eye
        ctx.fillStyle = isFlashing ? '#ffffff' : '#ff66e0';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.38, 0, TWO_PI);
        ctx.fill();

        ctx.fillStyle = '#180528';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.16, 0, TWO_PI);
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

    drawEnemyMiniHp(ctx, e.x, e.y, r, e.hp, e.maxHp, col);
    if (e.eliteAffix) {
      drawEliteMiniTag(ctx, e, r);
    }
  }
}

// ---------------------------------------------------------------------------
// 5 Distinct Multi-Phase Boss Renderers (Keyed by boss.bossId)
// ---------------------------------------------------------------------------

function drawBossPylonsAndTethers(ctx, cache, boss, bossId, pylons, alivePylons, primary, secondary, clock, reducedMotion) {
  if (alivePylons <= 0) return;

  // 1. Tethers (Leviathan links adjacent nodes into a fractal spine lattice too!)
  ctx.globalCompositeOperation = 'lighter';
  const livingPts = [];
  for (let i = 0; i < pylons.length; i++) {
    const p = pylons[i];
    if (!p || p.alive === false || p.dead || (p.hp !== undefined && p.hp <= 0)) continue;
    const px = p.x !== undefined ? p.x : boss.x + Math.cos((boss.pylonAngle || 0) + (p.angleOffset || 0)) * (p.orbitRadius || 92);
    const py = p.y !== undefined ? p.y : boss.y + Math.sin((boss.pylonAngle || 0) + (p.angleOffset || 0)) * (p.orbitRadius || 92);
    livingPts.push({ p, px, py, idx: i });

    ctx.strokeStyle = secondary;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = bossId === 'leviathan' ? 7 : 5.5;
    ctx.beginPath();
    ctx.moveTo(boss.x, boss.y);
    ctx.lineTo(px, py);
    ctx.stroke();

    ctx.strokeStyle = bossId === 'helios' ? '#ffe082' : bossId === 'sovereign' ? '#ffd166' : '#9cf8ff';
    ctx.globalAlpha = 0.78;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(boss.x, boss.y);
    ctx.lineTo(px, py);
    ctx.stroke();
  }

  // Leviathan crystalline truss links between adjacent fractal segment nodes
  if (bossId === 'leviathan' && livingPts.length >= 2) {
    ctx.strokeStyle = '#9cd8ff';
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < livingPts.length; i++) {
      const a = livingPts[i];
      const b = livingPts[(i + 1) % livingPts.length];
      ctx.moveTo(a.px, a.py);
      ctx.lineTo(b.px, b.py);
    }
    ctx.stroke();
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;

  // 2. Pylons / Nodes / Crown Resonators (distinct silhouette per boss)
  for (let i = 0; i < livingPts.length; i++) {
    const { p, px, py, idx } = livingPts[i];
    const pr = p.radius || 15;
    const pFlash = (p.hitFlashTicks || 0) > 0;
    const pCol = pFlash ? '#ffffff' : (p.color || primary);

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

    const pRot = reducedMotion ? 0 : clock * 2.2 + idx * 1.4;
    ctx.fillStyle = pFlash ? '#ffffff' : '#09142a';
    ctx.strokeStyle = pCol;
    ctx.lineWidth = 2.2;

    if (bossId === 'helios') {
      // Solar prominence orb pylon
      ctx.beginPath();
      ctx.arc(0, 0, pr * 0.88, 0, TWO_PI);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#ff6b2b';
      ctx.lineWidth = 1.6;
      drawPolygonPath(ctx, 6, pr * 1.12, pRot);
      ctx.stroke();
      ctx.fillStyle = '#fff5cc';
      ctx.beginPath();
      ctx.arc(0, 0, pr * 0.42, 0, TWO_PI);
      ctx.fill();
    } else if (bossId === 'leviathan') {
      // Armored faceted crystal fractal-segment hex node
      drawPolygonPath(ctx, 6, pr * 1.08, pRot * 0.7);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#c699ff';
      ctx.lineWidth = 1.4;
      drawPolygonPath(ctx, 3, pr * 0.65, -pRot);
      ctx.stroke();
      ctx.fillStyle = '#e8f8ff';
      ctx.beginPath();
      ctx.arc(0, 0, pr * 0.28, 0, TWO_PI);
      ctx.fill();
    } else if (bossId === 'sovereign') {
      // Gilded Void-Crown resonator triangle-gem
      drawPolygonPath(ctx, 3, pr * 1.15, pRot);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#ff44cc';
      ctx.lineWidth = 1.5;
      drawPolygonPath(ctx, 3, pr * 0.72, pRot + Math.PI);
      ctx.stroke();
      ctx.fillStyle = '#fff3c4';
      ctx.beginPath();
      ctx.arc(0, 0, pr * 0.3, 0, TWO_PI);
      ctx.fill();
    } else {
      // Architect diamond shield pylon
      drawPolygonPath(ctx, 4, pr, pRot);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#e8fcff';
      ctx.beginPath();
      ctx.arc(0, 0, pr * 0.34, 0, TWO_PI);
      ctx.fill();
    }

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
}

function drawChronosClones(ctx, cache, boss, clock, reducedMotion) {
  if (!Array.isArray(boss.clones) || boss.clones.length === 0) return;
  const r = (boss.radius || 38) * 0.86;
  const rot = reducedMotion ? 0 : clock * 1.5;

  for (let i = 0; i < boss.clones.length; i++) {
    const c = boss.clones[i];
    if (!c) continue;
    const alpha = Math.max(0.18, Math.min(0.85, c.alpha ?? 0.65));

    ctx.save();
    ctx.translate(c.x, c.y);

    const glow = getGlowBlobSprite(cache, '#2ef2b8');
    if (glow) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = alpha * 0.36;
      const gs = r * 3.8;
      ctx.drawImage(glow, -gs * 0.5, -gs * 0.5, gs, gs);
    }

    // Translucent holographic mirage hourglass prism
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha * 0.85;
    ctx.strokeStyle = '#5cff9d';
    ctx.fillStyle = 'rgba(20, 128, 102, 0.24)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(0, 0, r + 5, rot + i, rot + i + TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.rotate(c.angle || 0);
    ctx.beginPath();
    ctx.moveTo(r * 0.95, 0);
    ctx.lineTo(-r * 0.15, -r * 0.72);
    ctx.lineTo(-r * 0.92, -r * 0.88);
    ctx.lineTo(-r * 0.35, 0);
    ctx.lineTo(-r * 0.92, r * 0.88);
    ctx.lineTo(-r * 0.15, r * 0.72);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#c4ffec';
    ctx.beginPath();
    ctx.arc(0, 0, 4.5, 0, TWO_PI);
    ctx.fill();

    ctx.restore();
  }
}

function drawBoss(ctx, cache, boss, clock, reducedMotion) {
  if (!boss || boss.dead || boss.hp <= 0) return;

  const bossId = boss.bossId || boss.kind || 'architect';
  const r = boss.radius || 42;
  const phase = boss.phase || 1;
  const isFlashing = (boss.hitFlashTicks || 0) > 0 || (boss.phaseFlashTicks || 0) > 0;

  let primary;
  let secondary;
  if (bossId === 'helios') {
    primary = phase >= 3 ? '#ff4e2a' : '#ff8a3d';
    secondary = '#ffd166';
  } else if (bossId === 'chronos') {
    primary = phase >= 3 ? '#00ffcc' : '#2ef2b8';
    secondary = phase >= 2 ? '#a6ffe5' : '#5cff9d';
  } else if (bossId === 'leviathan') {
    primary = phase >= 3 ? '#9cd8ff' : '#7cc8ff';
    secondary = '#c699ff';
  } else if (bossId === 'sovereign') {
    primary = '#ff44cc';
    secondary = '#ffd166';
  } else {
    primary = phase >= 3 ? '#ff3b62' : phase === 2 ? '#ff5cd8' : '#4df0ff';
    secondary = phase >= 3 ? '#ffd15c' : phase === 2 ? '#b56bff' : '#9c5cff';
  }

  const strokeMain = isFlashing ? '#ffffff' : primary;

  const pylons = Array.isArray(boss.pylons) ? boss.pylons : [];
  let alivePylons = 0;
  for (let i = 0; i < pylons.length; i++) {
    const p = pylons[i];
    if (p && p.alive !== false && !p.dead && (p.hp === undefined || p.hp > 0)) {
      alivePylons++;
    }
  }

  ctx.save();

  // Chronos Weaver renders its translucent temporal mirage clones first
  if (bossId === 'chronos') {
    drawChronosClones(ctx, cache, boss, clock, reducedMotion);
  }

  // Sovereign subtle golden lensing link lines to its twin orbiting binary wells
  if (bossId === 'sovereign') {
    const orbitR = phase === 3 ? 195 : 165;
    const bAng = boss.binaryAngle || 0;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.22)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([8, 8]);
    ctx.beginPath();
    ctx.arc(boss.x, boss.y, orbitR, 0, TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(255, 68, 204, 0.34)';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(boss.x - Math.cos(bAng) * orbitR, boss.y - Math.sin(bAng) * orbitR);
    ctx.lineTo(boss.x + Math.cos(bAng) * orbitR, boss.y + Math.sin(bAng) * orbitR);
    ctx.stroke();
    ctx.restore();
  }

  // Draw Pylons/Nodes & Tethers (tethers go under boss chassis)
  drawBossPylonsAndTethers(ctx, cache, boss, bossId, pylons, alivePylons, primary, secondary, clock, reducedMotion);

  // Main Boss Chassis
  ctx.save();
  ctx.translate(boss.x, boss.y);

  // Volumetric aura bloom
  const aura = getGlowBlobSprite(cache, isFlashing ? '#ffffff' : primary);
  if (aura) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = isFlashing ? 0.78 : 0.52;
    const auraSize = r * 5.0;
    ctx.drawImage(aura, -auraSize * 0.5, -auraSize * 0.5, auraSize, auraSize);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  const outerRot = reducedMotion ? 0 : (boss.spiralAngle || clock * 0.9) * 0.65;
  const innerRot = reducedMotion ? 0 : -(boss.counterSpiralAngle || clock * 1.4) * 0.85;

  // Ascended Loop II+ golden halo crown accent
  if (boss.ascended) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.55)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([10, 6]);
    ctx.beginPath();
    ctx.arc(0, 0, r + 24, -outerRot * 0.6, -outerRot * 0.6 + TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Phase Shield Forcefield Dome whenever pylons/nodes protect the boss core
  if (alivePylons > 0) {
    const shieldR = r + 17;
    const pulse = reducedMotion ? 0.42 : 0.34 + 0.16 * Math.sin(clock * 5.2);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = hexAlpha(primary, (pulse * 0.22).toFixed(3));
    drawPolygonPath(ctx, 12, shieldR, outerRot * 0.35);
    ctx.fill();

    ctx.strokeStyle = hexAlpha(primary, (0.55 + pulse * 0.35).toFixed(3));
    ctx.lineWidth = 2.0;
    ctx.setLineDash([12, 6]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalCompositeOperation = 'source-over';
  }

  if (bossId === 'helios') {
    // --- BOSS 2: HELIOS VORTEX (Blazing Corona Sun + Solar Flare Rings) ---
    const flareCount = 12;
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = isFlashing ? '#ffffff' : 'rgba(255, 114, 42, 0.72)';
    ctx.beginPath();
    for (let k = 0; k < flareCount * 2; k++) {
      const a = outerRot * 0.7 + (k * TWO_PI) / (flareCount * 2);
      const wave = reducedMotion ? 1 : 0.86 + 0.24 * Math.sin(clock * 7 + k * 1.4);
      const rad = (k & 1) === 0 ? r * 1.38 * wave : r * 0.92;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();

    // Counter-rotating corona flare rings
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 3.4;
    for (let k = 0; k < 4; k++) {
      const a = -outerRot * 1.1 + k * (Math.PI * 0.5);
      ctx.beginPath();
      ctx.arc(0, 0, r + 9, a, a + 0.92);
      ctx.stroke();
    }

    // Photosphere fiery body
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = isFlashing ? '#ffffff' : '#2a0b08';
    ctx.strokeStyle = strokeMain;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.9, 0, TWO_PI);
    ctx.fill();
    ctx.stroke();

    // Cruciform 4-way solar lance emitter cross
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 3.0;
    for (let k = 0; k < 4; k++) {
      const a = outerRot + k * (Math.PI * 0.5);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.36, Math.sin(a) * r * 0.36);
      ctx.lineTo(Math.cos(a) * r * 0.96, Math.sin(a) * r * 0.96);
      ctx.stroke();
    }

    // Incandescent fusion core
    ctx.fillStyle = '#ff8a3d';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.5, 0, TWO_PI);
    ctx.fill();
    ctx.fillStyle = '#fff9de';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.28, 0, TWO_PI);
    ctx.fill();
  } else if (bossId === 'chronos') {
    // --- BOSS 3: CHRONOS WEAVER (Rotating Hourglass Prism + Temporal Dial Rings) ---
    // Outer temporal clockwork dial with 12 tick notches
    ctx.strokeStyle = strokeMain;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, r + 7, 0, TWO_PI);
    ctx.stroke();

    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let k = 0; k < 12; k++) {
      const a = outerRot * 0.5 + (k * TWO_PI) / 12;
      const inner = (k % 3 === 0) ? r - 1 : r + 2;
      ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
      ctx.lineTo(Math.cos(a) * (r + 11), Math.sin(a) * (r + 11));
    }
    ctx.stroke();

    // Dual counter-tilted temporal ellipses
    ctx.strokeStyle = 'rgba(46, 242, 184, 0.62)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.15, r * 0.52, outerRot, 0, TWO_PI);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(166, 255, 229, 0.55)';
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.15, r * 0.52, -outerRot + Math.PI * 0.5, 0, TWO_PI);
    ctx.stroke();

    // Rotating Hourglass Crystal Prism
    ctx.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.rotate(innerRot * 0.6);
    ctx.fillStyle = isFlashing ? 'rgba(255, 255, 255, 0.85)' : '#051c1a';
    ctx.strokeStyle = strokeMain;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(-r * 0.72, -r * 0.86);
    ctx.lineTo(r * 0.72, -r * 0.86);
    ctx.lineTo(r * 0.16, 0);
    ctx.lineTo(r * 0.72, r * 0.86);
    ctx.lineTo(-r * 0.72, r * 0.86);
    ctx.lineTo(-r * 0.16, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Glowing chrono sand filament inside hourglass
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = '#a8ffe8';
    ctx.beginPath();
    ctx.moveTo(-r * 0.36, -r * 0.62);
    ctx.lineTo(r * 0.36, -r * 0.62);
    ctx.lineTo(0, -r * 0.12);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-r * 0.36, r * 0.62);
    ctx.lineTo(r * 0.36, r * 0.62);
    ctx.lineTo(0, r * 0.12);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Central temporal nexus
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, 0, 5.5, 0, TWO_PI);
    ctx.fill();
  } else if (bossId === 'leviathan') {
    // --- BOSS 4: FRACTAL LEVIATHAN (Segmented Crystal Hydra + Articulated Tail) ---
    const moveAng = (Math.abs(boss.vx || 0) + Math.abs(boss.vy || 0) > 10)
      ? Math.atan2(boss.vy || 0, boss.vx || 1)
      : Math.PI * 0.5;

    // Trailing articulated crystalline tail segments behind velocity
    ctx.save();
    ctx.rotate(moveAng + Math.PI);
    for (let s = 3; s >= 1; s--) {
      const segDist = r * 0.62 + s * 22;
      const sway = reducedMotion ? 0 : Math.sin(clock * 4.5 - s * 1.1) * (5 + s * 3.5);
      const segR = r * (0.44 - s * 0.08);
      ctx.fillStyle = isFlashing ? '#ffffff' : '#0a142c';
      ctx.strokeStyle = s % 2 === 0 ? secondary : strokeMain;
      ctx.lineWidth = 2.0;
      ctx.save();
      ctx.translate(segDist, sway);
      drawPolygonPath(ctx, 6, segR, s * 0.4);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    // Heavy faceted hydra crystalline carapace
    ctx.fillStyle = isFlashing ? 'rgba(255, 255, 255, 0.8)' : '#081228';
    ctx.strokeStyle = strokeMain;
    ctx.lineWidth = 3.0;
    drawPolygonPath(ctx, 6, r * 1.06, outerRot * 0.35);
    ctx.fill();
    ctx.stroke();

    // Outer interlocking crystal fang fins
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 2.4;
    for (let k = 0; k < 6; k++) {
      const a = outerRot * 0.35 + (k * TWO_PI) / 6;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.72, Math.sin(a) * r * 0.72);
      ctx.lineTo(Math.cos(a) * (r + 12), Math.sin(a) * (r + 12));
      ctx.stroke();
    }

    // Nested counter-rotating fractal triangle matrix
    ctx.strokeStyle = '#d4f2ff';
    ctx.lineWidth = 1.8;
    drawPolygonPath(ctx, 3, r * 0.68, innerRot);
    ctx.stroke();
    drawPolygonPath(ctx, 3, r * 0.68, innerRot + Math.PI);
    ctx.stroke();

    // Glowing frost-prism hydra core
    ctx.fillStyle = '#9cd8ff';
    drawPolygonPath(ctx, 4, r * 0.32, outerRot);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.14, 0, TWO_PI);
    ctx.fill();
  } else if (bossId === 'sovereign') {
    // --- BOSS 5: THE NULL SOVEREIGN (Twin Orbiting Void-Crown Black Hole + Golden Event Horizon) ---
    // Twin tilted magenta/gold cosmic halo ellipses
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = 'rgba(255, 68, 204, 0.72)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.52, r * 0.56, outerRot * 0.7, 0, TWO_PI);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 209, 102, 0.76)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.52, r * 0.56, -outerRot * 0.7 + Math.PI * 0.5, 0, TWO_PI);
    ctx.stroke();

    // Regal 6-spike Void Crown diadem
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = isFlashing ? 'rgba(255, 255, 255, 0.82)' : '#0a0312';
    ctx.strokeStyle = strokeMain;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    for (let k = 0; k < 12; k++) {
      const a = innerRot * 0.55 + (k * TWO_PI) / 12;
      const rad = (k & 1) === 0 ? r * 1.24 : r * 0.78;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Pitch-black Null Singularity Event Horizon
    ctx.fillStyle = '#010105';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.56, 0, TWO_PI);
    ctx.fill();

    // Blazing Golden Event Horizon Ring
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 4.0;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.58, 0, TWO_PI);
    ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.57, 0, TWO_PI);
    ctx.stroke();

    // Swirling golden-magenta accretion arcs
    ctx.strokeStyle = '#ff44cc';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.74, outerRot * 2.1, outerRot * 2.1 + Math.PI * 1.2);
    ctx.stroke();
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.86, -outerRot * 1.6, -outerRot * 1.6 + Math.PI * 1.0);
    ctx.stroke();
  } else {
    // --- BOSS 1: THE SINGULARITY ARCHITECT (Astrolabe + Orbital Pylons) ---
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

    ctx.fillStyle = isFlashing ? 'rgba(255, 255, 255, 0.75)' : '#070a18';
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 2.6;
    drawPolygonPath(ctx, 12, r * 0.94, -outerRot * 0.5);
    ctx.fill();
    ctx.stroke();

    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = strokeMain;
    ctx.lineWidth = 1.8;
    drawPolygonPath(ctx, 3, r * 0.74, innerRot);
    ctx.stroke();
    drawPolygonPath(ctx, 3, r * 0.74, innerRot + Math.PI);
    ctx.stroke();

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
  }

  ctx.restore(); // end boss local translate
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Energy Shards, Player Ship, Synergies, Aegis Barrier & Drones
// ---------------------------------------------------------------------------

function drawShards(ctx, cache, shards, clock, reducedMotion) {
  if (!Array.isArray(shards) || shards.length === 0) return;

  const glow = getShardSprite(cache);
  ctx.save();

  for (let i = 0; i < shards.length; i++) {
    const s = shards[i];
    if (!s || s.dead) continue;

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

function drawPlayerShipGeometry(ctx, r, isDashing, isFlashing, prismSyn, horizonSyn) {
  const hullStroke = isFlashing
    ? '#ffffff'
    : isDashing
      ? '#d88cff'
      : prismSyn
        ? '#ffe578'
        : horizonSyn
          ? '#c47dff'
          : '#5ef6ff';

  ctx.fillStyle = isFlashing ? '#ffffff' : isDashing ? '#191038' : '#0b162d';
  ctx.strokeStyle = hullStroke;
  ctx.lineWidth = 2.0;

  ctx.beginPath();
  ctx.moveTo(r * 1.55, 0);
  ctx.lineTo(-r * 0.35, -r * 0.62);
  ctx.lineTo(-r * 1.15, -r * 1.08);
  ctx.lineTo(-r * 0.72, -r * 0.28);
  ctx.lineTo(-r * 0.92, 0);
  ctx.lineTo(-r * 0.72, r * 0.28);
  ctx.lineTo(-r * 1.15, r * 1.08);
  ctx.lineTo(-r * 0.35, r * 0.62);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Inner cockpit canopy trim
  ctx.strokeStyle = isFlashing ? '#ffffff' : (prismSyn ? '#fff7c4' : '#b8fbff');
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(r * 0.95, 0);
  ctx.lineTo(-r * 0.25, -r * 0.26);
  ctx.lineTo(-r * 0.25, r * 0.26);
  ctx.closePath();
  ctx.stroke();

  // Prism Annihilator twin golden wingtip refraction emitters
  if (prismSyn && !isFlashing) {
    ctx.fillStyle = '#fff066';
    ctx.beginPath();
    ctx.arc(-r * 0.95, -r * 0.95, 2.3, 0, TWO_PI);
    ctx.arc(-r * 0.95, r * 0.95, 2.3, 0, TWO_PI);
    ctx.fill();
  }

  // Horizon Cannon miniature gravitational ring at ship nose
  if (horizonSyn && !isFlashing) {
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.arc(r * 1.35, 0, 3.6, 0, TWO_PI);
    ctx.stroke();
  }
}

function drawPlayerAndDrones(ctx, cache, renderer, sim, clock, reducedMotion) {
  const player = sim && sim.player;
  if (!player || player.dead || sim.status === 'game_over') return;

  const r = player.radius || PLAYER_RADIUS;
  const aim = player.aimAngle || 0;
  const isDashing = (player.dashTicks || 0) > 0;
  const isFlashing = (player.hitFlashTicks || 0) > 0;
  const isInvuln = (player.invulnTicks || 0) > 0;

  // Blazing golden Overdrive aura when !overdrive is active!
  if (sim.overdriveTicks > 0) {
    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.globalCompositeOperation = 'lighter';
    const odPulse = reducedMotion ? 1 : 0.9 + 0.16 * Math.sin(clock * 22);
    const odGlow = getGlowBlobSprite(cache, '#fbbf24');
    if (odGlow) {
      ctx.globalAlpha = 0.65;
      const gs = r * 7.2 * odPulse;
      ctx.drawImage(odGlow, -gs * 0.5, -gs * 0.5, gs, gs);
    }
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.85)';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(0, 0, r * 2.1 * odPulse, 0, TWO_PI);
    ctx.stroke();
    ctx.restore();
  }
  const aegisCount = player.aegisShield || 0;

  const prismSyn = hasSynergy(player, 'syn_prism_annihilator');
  const horizonSyn = hasSynergy(player, 'syn_horizon_cannon');
  const supernovaSyn = hasSynergy(player, 'syn_temporal_supernova');
  const swarmSyn = hasSynergy(player, 'syn_swarm_matrix');
  const blinkSyn = hasSynergy(player, 'syn_blink_singularity');
  const immortalSyn = hasSynergy(player, 'syn_immortal_chassis');

  // 1. Phase-Dash & Chrono Afterimages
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
      ctx.globalAlpha = frac * (a.isDash ? (blinkSyn ? 0.65 : 0.52) : 0.24);
      ctx.strokeStyle = a.isDash ? (blinkSyn ? '#78a6ff' : '#c87cff') : '#5ce8ff';
      ctx.fillStyle = a.isDash
        ? (blinkSyn ? 'rgba(120, 166, 255, 0.28)' : 'rgba(182, 92, 255, 0.22)')
        : 'rgba(84, 224, 255, 0.12)';
      ctx.lineWidth = blinkSyn && a.isDash ? 2.0 : 1.5;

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

  // 2. Grazing Nova / Temporal Supernova active shockwave pulse ring
  if ((player.novaPulseTicks || 0) > 0) {
    const p = 1 - Math.min(1, player.novaPulseTicks / 22);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = supernovaSyn ? '#ff70e2' : '#6cf7ff';
    ctx.globalAlpha = (1 - p) * 0.82;
    ctx.lineWidth = (supernovaSyn ? 4.4 : 3.5) * (1 - p * 0.5);
    ctx.beginPath();
    ctx.arc(player.x, player.y, 26 + p * (supernovaSyn ? 230 : 180), 0, TWO_PI);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Overdrive Orbital Drones + Swarm Matrix Chained Lightning Matrix!
  let drones = Array.isArray(player.drones) ? player.drones : null;
  if ((!drones || drones.length === 0) && player.upgrades && player.upgrades.overdrive_drones > 0) {
    const count = swarmSyn ? 4 : Math.min(3, player.upgrades.overdrive_drones);
    drones = renderer._fallbackDrones;
    drones.length = count;
    for (let i = 0; i < count; i++) {
      const ang = clock * (swarmSyn ? 3.2 : 2.4) + (i * TWO_PI) / count;
      if (!drones[i]) drones[i] = { x: 0, y: 0, radius: 7 };
      drones[i].x = player.x + Math.cos(ang) * (swarmSyn ? 42 : 38);
      drones[i].y = player.y + Math.sin(ang) * (swarmSyn ? 42 : 38);
      drones[i].radius = 7;
    }
  }

  if (drones && drones.length > 0) {
    ctx.save();

    // Swarm Matrix Synergy: crackling emerald-cyan lightning arcs chaining adjacent drones!
    if (swarmSyn && drones.length >= 2) {
      for (let i = 0; i < drones.length; i++) {
        const dA = drones[i];
        const dB = drones[(i + 1) % drones.length];
        if (!dA || !dB) continue;
        if (reducedMotion) {
          ctx.strokeStyle = 'rgba(62, 255, 179, 0.55)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(dA.x, dA.y);
          ctx.lineTo(dB.x, dB.y);
          ctx.stroke();
        } else {
          drawLightningSegment(ctx, dA.x, dA.y, dB.x, dB.y, clock, i * 11.7, '#3effb3', 1.45);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }

    for (let i = 0; i < drones.length; i++) {
      const d = drones[i];
      if (!d) continue;
      const dx = d.x;
      const dy = d.y;
      const dr = d.radius || 7;

      ctx.strokeStyle = swarmSyn ? 'rgba(62, 255, 179, 0.32)' : 'rgba(92, 246, 255, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(player.x, player.y);
      ctx.lineTo(dx, dy);
      ctx.stroke();

      const dGlow = getGlowBlobSprite(cache, swarmSyn ? '#3effb3' : '#5cf6ff');
      if (dGlow) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = swarmSyn ? 0.5 : 0.35;
        ctx.drawImage(dGlow, dx - dr * 2.5, dy - dr * 2.5, dr * 5.0, dr * 5.0);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
      }

      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(aim);
      ctx.fillStyle = swarmSyn ? '#082422' : '#0c1c36';
      ctx.strokeStyle = swarmSyn ? '#5cffb8' : '#6cf8ff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(dr * 1.35, 0);
      ctx.lineTo(-dr * 0.7, -dr * 0.85);
      ctx.lineTo(-dr * 0.35, 0);
      ctx.lineTo(-dr * 0.7, dr * 0.85);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = swarmSyn ? '#ffd166' : '#ffffff';
      ctx.beginPath();
      ctx.arc(dr * 0.35, 0, 1.9, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  // 4. Player Ship Chassis + Synergies + Translucent Hex Aegis Barrier
  ctx.save();
  ctx.translate(player.x, player.y);

  // Enhanced plasma / synergy aura glow stamp behind player
  const auraHex = isDashing
    ? '#c070ff'
    : prismSyn
      ? '#ffd166'
      : horizonSyn
        ? '#b56bff'
        : supernovaSyn
          ? '#ff70e2'
          : '#5cf6ff';
  const shipGlow = getGlowBlobSprite(cache, auraHex);
  if (shipGlow) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = isDashing ? 0.65 : (prismSyn || horizonSyn || supernovaSyn ? 0.48 : 0.32);
    const gs = r * (prismSyn || horizonSyn ? 5.3 : 4.6);
    ctx.drawImage(shipGlow, -gs * 0.5, -gs * 0.5, gs, gs);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  // Subtle chill ring when slowed by Leech or Temporal Drift
  if (typeof player.slowedFactor === 'number' && player.slowedFactor < 0.95) {
    ctx.strokeStyle = 'rgba(176, 138, 255, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(0, 0, r + 5.5, 0, TWO_PI);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Translucent Hex Aegis Shield Barrier whenever `player.aegisShield > 0`
  if (aegisCount > 0) {
    const aegisR = r + 11.5;
    const hexRot = reducedMotion ? 0 : clock * 0.9;
    const shimmer = reducedMotion ? 0.55 : 0.48 + 0.2 * Math.sin(clock * 5.6);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = immortalSyn
      ? `rgba(124, 255, 224, ${(0.11 + shimmer * 0.06).toFixed(3)})`
      : `rgba(110, 244, 255, ${(0.09 + shimmer * 0.05).toFixed(3)})`;
    drawPolygonPath(ctx, 6, aegisR, hexRot);
    ctx.fill();

    ctx.strokeStyle = immortalSyn
      ? `rgba(148, 255, 224, ${(0.62 + shimmer * 0.3).toFixed(3)})`
      : `rgba(124, 246, 255, ${(0.58 + shimmer * 0.3).toFixed(3)})`;
    ctx.lineWidth = aegisCount >= 2 ? 2.2 : 1.7;
    ctx.stroke();

    // Secondary outer reinforced hex halo when carrying 2+ Aegis charges or Immortal Chassis
    if (aegisCount >= 2 || immortalSyn) {
      ctx.strokeStyle = immortalSyn ? 'rgba(255, 214, 118, 0.52)' : 'rgba(186, 252, 255, 0.42)';
      ctx.lineWidth = 1.1;
      drawPolygonPath(ctx, 6, aegisR + 3.2, -hexRot * 0.7);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Invulnerability hex shield flash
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
  ctx.fillStyle = isDashing
    ? 'rgba(208, 124, 255, 0.85)'
    : prismSyn
      ? 'rgba(255, 214, 102, 0.85)'
      : 'rgba(68, 224, 255, 0.78)';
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
  drawPlayerShipGeometry(ctx, r, isDashing, isFlashing, prismSyn, horizonSyn);

  // Precision bullet-hell center hitbox core dot
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(0, 0, 2.7, 0, TWO_PI);
  ctx.fill();

  // Subtle holographic aiming reticle chevron ahead of nose
  ctx.strokeStyle = prismSyn ? 'rgba(255, 228, 128, 0.58)' : 'rgba(116, 248, 255, 0.45)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(r + 17, -4.5);
  ctx.lineTo(r + 23, 0);
  ctx.lineTo(r + 17, 4.5);
  ctx.stroke();

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Ultra-Fast 60 FPS Bullet Renderer (Pre-Baked Sprite Stamps + Synergy Orbs)
// ---------------------------------------------------------------------------

function drawBullets(ctx, cache, bullets, clock) {
  if (!Array.isArray(bullets) || bullets.length === 0) return;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  const riftSprite = getRiftWakeSprite(cache);
  const horizonSprite = getHorizonOrbSprite(cache);

  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (!b || b.dead) continue;

    const r = b.radius > 0 ? b.radius : 4;

    if (b.riftWake) {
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
      // Horizon Cannon micro-singularity orb!
      if (b.horizonOrb) {
        const size = r * 5.2;
        if (horizonSprite) {
          ctx.drawImage(horizonSprite, b.x - size * 0.5, b.y - size * 0.5, size, size);
        } else {
          ctx.fillStyle = '#c47dff';
          ctx.beginPath();
          ctx.arc(b.x, b.y, r * 1.4, 0, TWO_PI);
          ctx.fill();
        }
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 1.5;
        const rot = clock * 6 + (b.id || i);
        ctx.beginPath();
        ctx.arc(b.x, b.y, r * 1.35, rot, rot + Math.PI * 1.2);
        ctx.stroke();
        continue;
      }

      // Temporal Supernova converted homing shard
      if (b.homingShard) {
        const angle = Math.atan2(b.vy, b.vx);
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(angle);
        ctx.fillStyle = '#ff70e2';
        ctx.beginPath();
        ctx.moveTo(r * 2.2, 0);
        ctx.lineTo(0, -r * 1.1);
        ctx.lineTo(-r * 1.6, 0);
        ctx.lineTo(0, r * 1.1);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(r * 0.35, 0, r * 0.45, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
        continue;
      }

      // Player plasma bolts, Prism Annihilator beams, Singularity Lances, & Crits
      const isPrism = Boolean(b.prismBeam);
      const isLance = Boolean(b.lance);
      const col = b.crit
        ? '#fff066'
        : isPrism
          ? '#ffd166'
          : b.bouncesDone > 0
            ? '#ffd86b'
            : (b.color || '#5cf6ff');
      const sprite = getPlayerBoltSprite(cache, col);
      const angle = Math.atan2(b.vy, b.vx);
      const lenMul = isPrism ? 7.4 : isLance ? 7.0 : 5.8;
      const widMul = isPrism ? 3.5 : isLance ? 3.2 : 2.9;
      const drawW = Math.max(22, r * lenMul);
      const drawH = Math.max(11, r * widMul);

      if (sprite) {
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(angle);
        ctx.drawImage(sprite, -drawW * 0.58, -drawH * 0.5, drawW, drawH);
        if (isPrism) {
          // Prismatic cyan inner shimmer core
          ctx.fillStyle = 'rgba(92, 246, 255, 0.85)';
          ctx.fillRect(-drawW * 0.2, -1.3, drawW * 0.56, 2.6);
        }
        ctx.restore();
      } else {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(b.x, b.y, r, 0, TWO_PI);
        ctx.fill();
      }
      continue;
    }

    // Enemy bullet-hell projectiles (1,500+ simultaneously!):
    // Direct axis-aligned drawImage stamp — ZERO save/restore, ZERO trig, ZERO shadowBlur!
    const col = b.color || '#ff4f8b';
    const sprite = getEnemyBulletSprite(cache, col);
    const drawSize = r * 5.4;
    const half = drawSize * 0.5;

    if (sprite) {
      ctx.drawImage(sprite, b.x - half, b.y - half, drawSize, drawSize);
    } else {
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

    // Telegraph crystalline rim on enemy Prism-Split orbs about to shatter
    if (b.prismSplit && b.prismSplitGen === 0) {
      ctx.strokeStyle = '#d4fbff';
      ctx.lineWidth = 1.3;
      const s = r * 1.45;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y - s);
      ctx.lineTo(b.x + s, b.y);
      ctx.lineTo(b.x, b.y + s);
      ctx.lineTo(b.x - s, b.y);
      ctx.closePath();
      ctx.stroke();
    }
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Optional AI Mind Overlay (World-Space Tactical Vectors + Posture Indicator)
// ---------------------------------------------------------------------------

function getDangerColor(dangerLevel) {
  if (dangerLevel >= 0.68) return '#ff4e74';
  if (dangerLevel >= 0.35) return '#ffd166';
  return '#2ef2b8';
}

function drawAiMindWorldOverlay(ctx, sim, telemetry, clock, reducedMotion) {
  if (!telemetry || !sim || !sim.player || sim.player.dead) return;
  const p = sim.player;
  const danger = Math.max(0, Math.min(1, Number(telemetry.dangerLevel) || 0));
  const dangerCol = getDangerColor(danger);

  ctx.save();

  // 1. Target-Lock Reticle around (targetX, targetY)
  const hasTarget = telemetry.targetId !== null && telemetry.targetId !== undefined;
  const tx = Number(telemetry.targetX);
  const ty = Number(telemetry.targetY);
  if (hasTarget && Number.isFinite(tx) && Number.isFinite(ty)) {
    // Faint dashed sightline hint from player nose to lead-aim target
    ctx.strokeStyle = 'rgba(56, 249, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 7]);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.setLineDash([]);

    // Rotating 4-corner lock brackets
    const lockR = 16 + (reducedMotion ? 0 : Math.sin(clock * 6) * 1.6);
    const arm = 6;
    ctx.save();
    ctx.translate(tx, ty);
    ctx.rotate(reducedMotion ? 0 : clock * 0.85);
    ctx.strokeStyle = 'rgba(92, 246, 255, 0.78)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(-lockR, -lockR + arm);
    ctx.lineTo(-lockR, -lockR);
    ctx.lineTo(-lockR + arm, -lockR);
    // Top-right
    ctx.moveTo(lockR - arm, -lockR);
    ctx.lineTo(lockR, -lockR);
    ctx.lineTo(lockR, -lockR + arm);
    // Bottom-right
    ctx.moveTo(lockR, lockR - arm);
    ctx.lineTo(lockR, lockR);
    ctx.lineTo(lockR - arm, lockR);
    // Bottom-left
    ctx.moveTo(-lockR + arm, lockR);
    ctx.lineTo(-lockR, lockR);
    ctx.lineTo(-lockR, lockR - arm);
    ctx.stroke();

    ctx.fillStyle = '#7df6ff';
    ctx.beginPath();
    ctx.arc(0, 0, 2.0, 0, TWO_PI);
    ctx.fill();
    ctx.restore();

    if (telemetry.targetKind) {
      const tag = String(telemetry.targetKind).replace('boss_', '').toUpperCase();
      ctx.font = `700 8.5px ${MONO_FONT}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(124, 246, 255, 0.76)';
      ctx.fillText(`LOCK:${tag}`, Math.min(ARENA_W - 64, tx + 20), Math.max(20, ty - 14));
    }
  }

  // 2. Subtle Translucent Danger Gauge Arc around Player
  const gaugeR = (p.radius || PLAYER_RADIUS) + 31;
  ctx.strokeStyle = 'rgba(60, 92, 138, 0.22)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(p.x, p.y, gaugeR, 0, TWO_PI);
  ctx.stroke();

  if (danger > 0.02) {
    ctx.strokeStyle = hexAlpha(dangerCol, 0.72);
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(p.x, p.y, gaugeR, -Math.PI * 0.5, -Math.PI * 0.5 + TWO_PI * danger);
    ctx.stroke();
  }

  // 3. Thin Danger-Vector Indicator (threatVecX, threatVecY)
  const tvx = Number(telemetry.threatVecX) || 0;
  const tvy = Number(telemetry.threatVecY) || 0;
  const tvMag = Math.hypot(tvx, tvy);
  if (tvMag > 0.12 && danger > 0.08) {
    const ux = tvx / tvMag;
    const uy = tvy / tvMag;
    const len = 18 + danger * 28;
    const sx = p.x + ux * (gaugeR + 2);
    const sy = p.y + uy * (gaugeR + 2);
    const ex = sx + ux * len;
    const ey = sy + uy * len;

    ctx.strokeStyle = hexAlpha(dangerCol, 0.76);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    // Small threat chevron tip
    const ang = Math.atan2(uy, ux);
    ctx.fillStyle = dangerCol;
    ctx.beginPath();
    ctx.moveTo(ex + Math.cos(ang) * 4, ey + Math.sin(ang) * 4);
    ctx.lineTo(ex + Math.cos(ang + 2.4) * 5.5, ey + Math.sin(ang + 2.4) * 5.5);
    ctx.lineTo(ex + Math.cos(ang - 2.4) * 5.5, ey + Math.sin(ang - 2.4) * 5.5);
    ctx.closePath();
    ctx.fill();
  }

  // 4. Steering Vector Arrow & Lookahead Breadcrumbs
  const moveMag = Number(telemetry.moveMag) || 0;
  const moveAngle = Number(telemetry.moveAngle) || 0;
  if (moveMag > 0.05) {
    const cosM = Math.cos(moveAngle);
    const sinM = Math.sin(moveAngle);
    const startR = (p.radius || PLAYER_RADIUS) + 12;
    const arrowLen = 36 * Math.min(1, moveMag);
    const sx = p.x + cosM * startR;
    const sy = p.y + sinM * startR;
    const ex = sx + cosM * arrowLen;
    const ey = sy + sinM * arrowLen;

    ctx.strokeStyle = 'rgba(46, 242, 184, 0.75)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    ctx.fillStyle = '#5cffd2';
    ctx.beginPath();
    ctx.moveTo(ex + cosM * 5.5, ey + sinM * 5.5);
    ctx.lineTo(ex + Math.cos(moveAngle + 2.45) * 6, ey + Math.sin(moveAngle + 2.45) * 6);
    ctx.lineTo(ex + Math.cos(moveAngle - 2.45) * 6, ey + Math.sin(moveAngle - 2.45) * 6);
    ctx.closePath();
    ctx.fill();
  }

  if (Array.isArray(telemetry.lookaheadPoints) && telemetry.lookaheadPoints.length > 0) {
    for (let i = 0; i < telemetry.lookaheadPoints.length; i++) {
      const pt = telemetry.lookaheadPoints[i];
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
      ctx.fillStyle = `rgba(92, 246, 255, ${(0.52 - i * 0.14).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, Math.max(1.4, 2.6 - i * 0.5), 0, TWO_PI);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawAiMindPostureBadge(ctx, telemetry, isReplay, clock, reducedMotion) {
  if (!telemetry) return;
  const rawPosture = String(telemetry.posture || telemetry.desiredPosture || 'AGGRESSIVE').toUpperCase();
  const spec = AI_POSTURE_STYLE[rawPosture] || AI_POSTURE_STYLE.AGGRESSIVE;
  const danger = Math.max(0, Math.min(1, Number(telemetry.dangerLevel) || 0));
  const dangerCol = getDangerColor(danger);

  const w = 178;
  const h = 28;
  const x = ARENA_W - w - 18;
  const y = isReplay ? 50 : 14;

  ctx.save();
  ctx.fillStyle = 'rgba(6, 11, 24, 0.84)';
  ctx.strokeStyle = hexAlpha(spec.color, 0.58);
  ctx.lineWidth = 1.15;
  roundedRectPath(ctx, x, y, w, h, 5);
  ctx.fill();
  ctx.stroke();

  // Pulsing neural core dot
  const pulse = reducedMotion ? 0.9 : 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(clock * 7));
  ctx.fillStyle = hexAlpha(spec.color, pulse.toFixed(3));
  ctx.beginPath();
  ctx.arc(x + 13, y + h * 0.5 - 1, 3.6, 0, TWO_PI);
  ctx.fill();

  ctx.font = `700 10.5px ${MONO_FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e8f6ff';
  ctx.fillText(`AI · ${spec.label}`, x + 23, y + h * 0.5 - 1);

  ctx.textAlign = 'right';
  ctx.font = `700 9.5px ${MONO_FONT}`;
  ctx.fillStyle = dangerCol;
  ctx.fillText(`${Math.round(danger * 100)}%`, x + w - 9, y + h * 0.5 - 1);

  // Razor-thin bottom danger gauge bar
  const barX = x + 8;
  const barY = y + h - 4;
  const barW = w - 16;
  ctx.fillStyle = 'rgba(30, 44, 72, 0.7)';
  ctx.fillRect(barX, barY, barW, 2);
  if (danger > 0.01) {
    ctx.fillStyle = dangerCol;
    ctx.fillRect(barX, barY, barW * danger, 2);
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Screen Shake & Afterimage Recording
// ---------------------------------------------------------------------------

function updateShakeAndFx(renderer, sim, events, dt, reducedMotion) {
  const clampedDt = dt > 0.05 ? 0.05 : dt > 0 ? dt : FIXED_DT;

  if (renderer.hitFlashMap.size > 0) {
    for (const [id, t] of renderer.hitFlashMap) {
      const next = t - clampedDt;
      if (next <= 0) renderer.hitFlashMap.delete(id);
      else renderer.hitFlashMap.set(id, next);
    }
  }

  for (let i = 0; i < MAX_AFTERIMAGES; i++) {
    const a = renderer.afterimages[i];
    if (!a.active) continue;
    a.life -= clampedDt;
    if (a.life <= 0) a.active = false;
  }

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
        case 'aegis_break':
          addGridImpulse(renderer.grid, ex, ey, 26, 260, 0.50);
          if (!reducedMotion) addDirectionalShake(renderer, 9.5, 0, 0);
          break;
        case 'enemy_kill':
          addGridImpulse(renderer.grid, ex, ey, 13, 150, 0.40);
          if (!reducedMotion) addDirectionalShake(renderer, 3.2, 0, 0);
          break;
        case 'elite_volatile':
          addGridImpulse(renderer.grid, ex, ey, 24, 240, 0.48);
          if (!reducedMotion) addDirectionalShake(renderer, 7.5, 0, 0);
          break;
        case 'horizon_detonate':
        case 'blink_implosion':
          addGridImpulse(renderer.grid, ex, ey, -26, 260, 0.52);
          if (!reducedMotion) addDirectionalShake(renderer, 6.5, 0, 0);
          break;
        case 'player_graze':
          if (ev.id === 'grazing_nova' || ev.id === 'syn_temporal_supernova' || (ev.intensity && ev.intensity >= 2.0)) {
            addGridImpulse(renderer.grid, ex, ey, 36, 360, 0.62);
            if (!reducedMotion) addDirectionalShake(renderer, 10, 0, 0);
          }
          break;
        case 'grazing_nova':
        case 'graze_nova':
        case 'nova':
          addGridImpulse(renderer.grid, ex, ey, 34, 340, 0.62);
          if (!reducedMotion) addDirectionalShake(renderer, 9.5, 0, 0);
          break;
        case 'synergy_unlock':
          addGridImpulse(renderer.grid, ex, ey, 42, 460, 0.78);
          if (!reducedMotion) addDirectionalShake(renderer, 11, 0, 0);
          break;
        case 'biome_shift':
        case 'loop_ascension':
          addGridImpulse(renderer.grid, ARENA_W * 0.5, ARENA_H * 0.5, 34, 580, 0.85);
          if (!reducedMotion) addDirectionalShake(renderer, ev.type === 'loop_ascension' ? 12 : 6, 0, 0);
          break;
        case 'solar_flare':
          addGridImpulse(renderer.grid, ex, ey, 22, 300, 0.52);
          if (!reducedMotion) addDirectionalShake(renderer, 6.5, 0, 0);
          break;
        case 'boss_blink': {
          const tx = typeof ev.toX === 'number' ? ev.toX : ex;
          const ty = typeof ev.toY === 'number' ? ev.toY : ey;
          addGridImpulse(renderer.grid, ex, ey, -20, 200, 0.44);
          addGridImpulse(renderer.grid, tx, ty, 24, 240, 0.48);
          if (!reducedMotion) addDirectionalShake(renderer, 6.0, 0, 0);
          break;
        }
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
 * Creates the AETHER RIFT v2.0 2D Canvas Renderer managing 5 pre-baked biome
 * backdrops, starfield, biome-reactive spacetime grid, offscreen bullet sprite cache,
 * 8 enemies + Elite affixes, 5 distinct bosses, hazards, Synergy FX, AI Mind overlay,
 * particle pool, afterimages, directional screen-shake, and tactical HUD overlays.
 */
export function createRenderer(canvas, options = {}) {
  const useDesync = options && options.desynchronized !== undefined ? Boolean(options.desynchronized) : true;
  const ctx = canvas && typeof canvas.getContext === 'function'
    ? canvas.getContext('2d', { alpha: false, desynchronized: useDesync }) || canvas.getContext('2d')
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
  const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(3, Math.max(1, rawDpr)) : 1;

  const physW = Math.max(1, Math.round(w * safeDpr));
  const physH = Math.max(1, Math.round(h * safeDpr));

  if (renderer.canvas) {
    if (renderer.canvas.width !== physW) renderer.canvas.width = physW;
    if (renderer.canvas.height !== physH) renderer.canvas.height = physH;
  }

  const physScale = Math.min(physW / ARENA_W, physH / ARENA_H);
  const physOffsetX = (physW - ARENA_W * physScale) * 0.5;
  const physOffsetY = (physH - ARENA_H * physScale) * 0.5;

  const desiredSpriteScale = physScale >= 2.1 ? 3 : physScale >= 1.35 ? 2 : 1;
  if (renderer.sprites && renderer.sprites.scale !== desiredSpriteScale) {
    renderer.sprites = createSpriteCache(desiredSpriteScale);
  }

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
 * Renders a complete frame of AETHER RIFT v2.0 at 60 FPS target.
 */
export function renderFrame(renderer, sim, events, perfStats, options = DEFAULT_OPTIONS) {
  if (!renderer || !renderer.ctx) return;
  const ctx = renderer.ctx;
  const opts = options || DEFAULT_OPTIONS;
  const reducedMotion = Boolean(opts.reducedMotion);
  const showAiOverlay = Boolean(opts.aiTelemetry && opts.showAiOverlay !== false);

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

  const biomeIndex = sim && typeof sim.biomeIndex === 'number'
    ? sim.biomeIndex
    : (sim && sim.biome && typeof sim.biome.index === 'number' ? sim.biome.index : 0);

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

  // Layer A: Pre-Baked Biome Cosmic Nebula Backdrop (8 distinct realms!)
  const backdrop = getBackdropCanvas(renderer.sprites, biomeIndex);
  if (backdrop) {
    ctx.drawImage(backdrop, 0, 0, ARENA_W, ARENA_H);
  } else {
    ctx.fillStyle = (sim && sim.biome && sim.biome.bg) || BIOME_BG_FALLBACKS[((biomeIndex | 0) % 8 + 8) % 8] || '#040814';
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);
  }

  // Layer B: Biome-Tinted Parallax Cosmic Starfield (with Hyperspace Warp Streaks!)
  drawStarfield(ctx, renderer.stars, sim ? sim.player : null, renderer.clock, reducedMotion, biomeIndex, sim?.warpTicks || 0);

  // Layer B2: Animated Celestial Realm Landmark (unique to each of the 8 Realms!)
  drawCosmicLandmark(ctx, sim, renderer.clock, reducedMotion);

  // Layer C: Biome-Reactive Dynamic Warped Spacetime Gravity Grid
  drawSpacetimeGrid(ctx, renderer.grid, renderer.hud.chronoBlend, reducedMotion, sim ? sim.biome : null);

  // Layer D..J: Entities, Hazards, Bosses, Player Synergies, Bullets
  if (sim) {
    drawGravityWells(ctx, renderer.sprites, sim.wells, renderer.clock, reducedMotion);

    // Layer D2: Biome Hazards (solar_flare, phase_rift, temporal_drift)
    drawBiomeHazards(ctx, renderer.sprites, sim.hazards, renderer.clock, reducedMotion);

    // Layer E: Sniper & Boss Telegraph / Firing Lasers
    drawLasers(ctx, renderer.sprites, sim.lasers, renderer.clock, reducedMotion);

    // Layer F: Energy Shards
    drawShards(ctx, renderer.sprites, sim.shards, renderer.clock, reducedMotion);

    // Layer G: Player Diegetic Rings (Graze Ring + Dash/Chrono Arcs + Aegis Pips)
    drawPlayerDiegeticHud(ctx, renderer.hud, sim, reducedMotion);

    // Layer H: 8 Enemy Archetypes (+ Elite Affixes) & 5 Distinct Bosses
    drawEnemies(ctx, renderer.sprites, sim.enemies, renderer.hitFlashMap, sim.player, renderer.clock, reducedMotion);
    drawBoss(ctx, renderer.sprites, sim.boss, renderer.clock, reducedMotion);

    // Layer I: Player Ship, Synergy Evolutions, Aegis Barrier, Overdrive Drones & Dash Trail
    drawPlayerAndDrones(ctx, renderer.sprites, renderer, sim, renderer.clock, reducedMotion);

    // Layer J: Pre-Baked Additive Bullets (1,500+ bullets @ 60 FPS!)
    drawBullets(ctx, renderer.sprites, sim.bullets, renderer.clock);

    // Layer J2: Optional AI Mind World-Space Tactical Overlay
    if (showAiOverlay) {
      drawAiMindWorldOverlay(ctx, sim, opts.aiTelemetry, renderer.clock, reducedMotion);
    }
  }

  // Layer K: Additive Particles, Shockwaves, Electric Arcs & Floating Callout Texts
  drawParticles(ctx, renderer.particles);

  ctx.restore(); // End world-space shake transform

  // Layer L: Crisp Biome-Reactive Arena Frame & Screen-Space Tactical HUD Overlays
  drawArenaFrame(ctx, sim, renderer.hud.chronoBlend);
  drawHudOverlay(ctx, renderer.hud, sim, perfStats, opts);

  if (showAiOverlay && !opts.isBroadcast) {
    drawAiMindPostureBadge(ctx, opts.aiTelemetry, Boolean(opts.isReplay), renderer.clock, reducedMotion);
  }

  ctx.restore(); // End viewport clip
}
