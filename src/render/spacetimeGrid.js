import { ARENA_W, ARENA_H } from '../engine/constants.js';

const EMPTY_WELLS = Object.freeze([]);
const MAX_IMPULSES = 10;

// Tier buckets for zero-allocation batched strokes:
// 0 = calm baseline, 1 = mid attractor, 2 = high attractor, 3 = mid repulsor, 4 = high repulsor
const TIER_STYLES_NORMAL = [
  { color: 'rgba(54, 122, 208, 0.14)', width: 0.9 },
  { color: 'rgba(58, 206, 255, 0.36)', width: 1.2 },
  { color: 'rgba(130, 246, 255, 0.78)', width: 1.65 },
  { color: 'rgba(196, 92, 255, 0.38)', width: 1.2 },
  { color: 'rgba(255, 118, 220, 0.80)', width: 1.65 },
];

const TIER_STYLES_CHRONO = [
  { color: 'rgba(84, 194, 255, 0.19)', width: 0.95 },
  { color: 'rgba(104, 232, 255, 0.45)', width: 1.25 },
  { color: 'rgba(186, 252, 255, 0.86)', width: 1.7 },
  { color: 'rgba(176, 124, 255, 0.44)', width: 1.25 },
  { color: 'rgba(232, 166, 255, 0.84)', width: 1.7 },
];

// Cached biome theme bundles (zero per-frame string/object allocations!)
const BIOME_THEME_CACHE = new Map();

function parseHex(hex, fallback) {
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

function mixRgb(a, b, t) {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

function rgbaStr(rgb, alpha) {
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

const WHITE_RGB = { r: 255, g: 255, b: 255 };
const DEFAULT_PRIMARY_RGB = { r: 56, g: 249, b: 255 };
const DEFAULT_SECONDARY_RGB = { r: 28, g: 61, b: 122 };
const DEFAULT_ACCENT2_RGB = { r: 181, g: 107, b: 255 };

// Pre-baked signature themes for the 5 V2 Cosmic Biomes
const PRESET_BIOME_THEMES = {
  accretion_rim: {
    id: 'accretion_rim',
    character: 'crosshair',
    normal: TIER_STYLES_NORMAL,
    chrono: TIER_STYLES_CHRONO,
    reducedBase: 'rgba(64, 128, 210, 0.12)',
    reducedBaseChrono: 'rgba(84, 186, 245, 0.16)',
    reducedWarp: 'rgba(92, 206, 255, 0.28)',
    markerNormal: 'rgba(92, 168, 255, 0.20)',
    markerChrono: 'rgba(128, 224, 255, 0.26)',
    nodePos: 'rgba(155, 248, 255, 0.72)',
    nodeNeg: 'rgba(255, 148, 232, 0.75)',
  },
  solar_corona: {
    id: 'solar_corona',
    character: 'flare',
    normal: [
      { color: 'rgba(176, 68, 44, 0.16)', width: 0.9 },
      { color: 'rgba(255, 138, 61, 0.38)', width: 1.2 },
      { color: 'rgba(255, 214, 110, 0.80)', width: 1.65 },
      { color: 'rgba(255, 86, 64, 0.42)', width: 1.25 },
      { color: 'rgba(255, 184, 96, 0.84)', width: 1.7 },
    ],
    chrono: [
      { color: 'rgba(206, 138, 120, 0.18)', width: 0.95 },
      { color: 'rgba(255, 188, 124, 0.45)', width: 1.25 },
      { color: 'rgba(255, 240, 178, 0.86)', width: 1.7 },
      { color: 'rgba(164, 194, 255, 0.44)', width: 1.25 },
      { color: 'rgba(220, 244, 255, 0.84)', width: 1.7 },
    ],
    reducedBase: 'rgba(178, 82, 52, 0.13)',
    reducedBaseChrono: 'rgba(218, 152, 118, 0.17)',
    reducedWarp: 'rgba(255, 154, 84, 0.30)',
    markerNormal: 'rgba(255, 168, 88, 0.22)',
    markerChrono: 'rgba(255, 218, 148, 0.26)',
    nodePos: 'rgba(255, 224, 132, 0.78)',
    nodeNeg: 'rgba(255, 112, 86, 0.78)',
  },
  quantum_lattice: {
    id: 'quantum_lattice',
    character: 'hex',
    normal: [
      { color: 'rgba(32, 136, 118, 0.16)', width: 0.9 },
      { color: 'rgba(46, 242, 184, 0.38)', width: 1.2 },
      { color: 'rgba(154, 255, 220, 0.80)', width: 1.65 },
      { color: 'rgba(84, 224, 255, 0.38)', width: 1.2 },
      { color: 'rgba(166, 255, 200, 0.82)', width: 1.65 },
    ],
    chrono: [
      { color: 'rgba(66, 190, 186, 0.20)', width: 0.95 },
      { color: 'rgba(92, 248, 222, 0.46)', width: 1.25 },
      { color: 'rgba(196, 255, 240, 0.86)', width: 1.7 },
      { color: 'rgba(130, 210, 255, 0.44)', width: 1.25 },
      { color: 'rgba(210, 248, 255, 0.84)', width: 1.7 },
    ],
    reducedBase: 'rgba(40, 148, 126, 0.13)',
    reducedBaseChrono: 'rgba(84, 206, 198, 0.17)',
    reducedWarp: 'rgba(72, 240, 192, 0.30)',
    markerNormal: 'rgba(56, 232, 182, 0.22)',
    markerChrono: 'rgba(130, 248, 224, 0.28)',
    nodePos: 'rgba(154, 255, 224, 0.78)',
    nodeNeg: 'rgba(104, 238, 255, 0.76)',
  },
  cryo_nebula: {
    id: 'cryo_nebula',
    character: 'frost',
    normal: [
      { color: 'rgba(92, 88, 178, 0.16)', width: 0.9 },
      { color: 'rgba(156, 216, 255, 0.38)', width: 1.2 },
      { color: 'rgba(220, 244, 255, 0.82)', width: 1.65 },
      { color: 'rgba(194, 140, 255, 0.40)', width: 1.2 },
      { color: 'rgba(232, 196, 255, 0.82)', width: 1.65 },
    ],
    chrono: [
      { color: 'rgba(116, 152, 230, 0.20)', width: 0.95 },
      { color: 'rgba(176, 228, 255, 0.48)', width: 1.25 },
      { color: 'rgba(238, 250, 255, 0.88)', width: 1.7 },
      { color: 'rgba(202, 162, 255, 0.46)', width: 1.25 },
      { color: 'rgba(240, 216, 255, 0.86)', width: 1.7 },
    ],
    reducedBase: 'rgba(102, 112, 192, 0.13)',
    reducedBaseChrono: 'rgba(146, 198, 248, 0.17)',
    reducedWarp: 'rgba(164, 218, 255, 0.30)',
    markerNormal: 'rgba(166, 214, 255, 0.22)',
    markerChrono: 'rgba(210, 238, 255, 0.28)',
    nodePos: 'rgba(218, 244, 255, 0.78)',
    nodeNeg: 'rgba(212, 168, 255, 0.78)',
  },
  void_singularity: {
    id: 'void_singularity',
    character: 'singularity',
    normal: [
      { color: 'rgba(138, 42, 128, 0.17)', width: 0.9 },
      { color: 'rgba(255, 68, 204, 0.38)', width: 1.25 },
      { color: 'rgba(255, 209, 102, 0.84)', width: 1.7 },
      { color: 'rgba(255, 184, 78, 0.42)', width: 1.25 },
      { color: 'rgba(255, 116, 224, 0.84)', width: 1.7 },
    ],
    chrono: [
      { color: 'rgba(156, 86, 188, 0.20)', width: 0.95 },
      { color: 'rgba(255, 128, 226, 0.46)', width: 1.25 },
      { color: 'rgba(255, 232, 152, 0.88)', width: 1.7 },
      { color: 'rgba(146, 220, 255, 0.46)', width: 1.25 },
      { color: 'rgba(246, 196, 255, 0.86)', width: 1.7 },
    ],
    reducedBase: 'rgba(148, 52, 136, 0.13)',
    reducedBaseChrono: 'rgba(182, 116, 212, 0.17)',
    reducedWarp: 'rgba(255, 126, 212, 0.30)',
    markerNormal: 'rgba(255, 204, 112, 0.22)',
    markerChrono: 'rgba(255, 226, 162, 0.28)',
    nodePos: 'rgba(255, 214, 118, 0.82)',
    nodeNeg: 'rgba(255, 112, 224, 0.80)',
  },
};

function resolveBiomeTheme(biome) {
  if (!biome) return PRESET_BIOME_THEMES.accretion_rim;
  const id = typeof biome.id === 'string' ? biome.id : '';
  if (id && PRESET_BIOME_THEMES[id]) {
    return PRESET_BIOME_THEMES[id];
  }

  const pal = biome.palette || biome;
  const pHex = pal.gridPrimary || pal.accent || '#38f9ff';
  const sHex = pal.gridSecondary || '#1c3d7a';
  const aHex = pal.accentSecondary || pal.accent || '#b56bff';
  const cacheKey = `${pHex}|${sHex}|${aHex}`;

  let cached = BIOME_THEME_CACHE.get(cacheKey);
  if (cached) return cached;

  const pRgb = parseHex(pHex, DEFAULT_PRIMARY_RGB);
  const sRgb = parseHex(sHex, DEFAULT_SECONDARY_RGB);
  const aRgb = parseHex(aHex, DEFAULT_ACCENT2_RGB);
  const pBright = mixRgb(pRgb, WHITE_RGB, 0.45);
  const aBright = mixRgb(aRgb, WHITE_RGB, 0.42);
  const baseMid = mixRgb(sRgb, pRgb, 0.32);

  cached = {
    id: id || 'custom',
    character: 'crosshair',
    normal: [
      { color: rgbaStr(baseMid, 0.16), width: 0.9 },
      { color: rgbaStr(pRgb, 0.38), width: 1.2 },
      { color: rgbaStr(pBright, 0.80), width: 1.65 },
      { color: rgbaStr(aRgb, 0.40), width: 1.2 },
      { color: rgbaStr(aBright, 0.82), width: 1.65 },
    ],
    chrono: TIER_STYLES_CHRONO,
    reducedBase: rgbaStr(baseMid, 0.13),
    reducedBaseChrono: rgbaStr(pRgb, 0.17),
    reducedWarp: rgbaStr(pRgb, 0.30),
    markerNormal: rgbaStr(pRgb, 0.21),
    markerChrono: rgbaStr(pBright, 0.26),
    nodePos: rgbaStr(pBright, 0.76),
    nodeNeg: rgbaStr(aBright, 0.76),
  };

  if (BIOME_THEME_CACHE.size < 16) {
    BIOME_THEME_CACHE.set(cacheKey, cached);
  }
  return cached;
}

/**
 * Creates a pre-allocated spacetime distortion mesh spanning the logical arena.
 * Zero per-frame heap allocations during update and draw.
 */
export function createSpacetimeGrid(width = ARENA_W, height = ARENA_H, spacing = 40) {
  const cols = Math.floor(width / spacing) + 1;
  const rows = Math.floor(height / spacing) + 1;
  const count = cols * rows;

  const baseX = new Float32Array(count);
  const baseY = new Float32Array(count);
  const posX = new Float32Array(count);
  const posY = new Float32Array(count);
  const edgeMask = new Float32Array(count);
  const strain = new Float32Array(count);
  const polarity = new Float32Array(count);

  const stepX = cols > 1 ? width / (cols - 1) : width;
  const stepY = rows > 1 ? height / (rows - 1) : height;

  for (let r = 0; r < rows; r++) {
    const y = r * stepY;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const x = c * stepX;
      baseX[idx] = x;
      baseY[idx] = y;
      posX[idx] = x;
      posY[idx] = y;

      // Anchor outer border vertices to arena edges so the playfield frame stays crisp
      const borderDist = Math.min(c, cols - 1 - c, r, rows - 1 - r);
      if (borderDist === 0) {
        edgeMask[idx] = 0;
      } else if (borderDist === 1) {
        edgeMask[idx] = 0.68;
      } else {
        edgeMask[idx] = 1.0;
      }
    }
  }

  const hCount = (cols - 1) * rows;
  const vCount = cols * (rows - 1);

  return {
    width,
    height,
    spacing,
    cols,
    rows,
    count,
    baseX,
    baseY,
    posX,
    posY,
    edgeMask,
    strain,
    polarity,
    hTier: new Uint8Array(hCount),
    vTier: new Uint8Array(vCount),
    tierCounts: new Uint16Array(5),
    // Fixed ring-buffer of gravitational wave impulses (nova, dash, boss phase, kills)
    impActive: new Uint8Array(MAX_IMPULSES),
    impX: new Float32Array(MAX_IMPULSES),
    impY: new Float32Array(MAX_IMPULSES),
    impStrength: new Float32Array(MAX_IMPULSES),
    impRadius: new Float32Array(MAX_IMPULSES),
    impAge: new Float32Array(MAX_IMPULSES),
    impMaxAge: new Float32Array(MAX_IMPULSES),
    impCursor: 0,
  };
}

/**
 * Triggers a propagating gravitational wave ripple across the spacetime mesh.
 */
export function addGridImpulse(grid, x, y, strength = 22, radius = 260, duration = 0.55) {
  if (!grid) return;
  const slot = grid.impCursor;
  grid.impCursor = (slot + 1) % MAX_IMPULSES;
  grid.impActive[slot] = 1;
  grid.impX[slot] = x;
  grid.impY[slot] = y;
  grid.impStrength[slot] = strength;
  grid.impRadius[slot] = radius;
  grid.impAge[slot] = 0;
  grid.impMaxAge[slot] = duration > 0.05 ? duration : 0.55;
}

/**
 * Deforms mesh vertices toward attractors (sign > 0), away from repulsors (sign < 0),
 * and along propagating gravitational impulses.
 */
export function updateSpacetimeGrid(grid, wells, simTime = 0, reducedMotion = false, dt = 1 / 60) {
  const {
    count,
    baseX,
    baseY,
    posX,
    posY,
    edgeMask,
    strain,
    polarity,
    impActive,
    impX,
    impY,
    impStrength,
    impRadius,
    impAge,
    impMaxAge,
  } = grid;

  const wellList = Array.isArray(wells) ? wells : EMPTY_WELLS;
  const wellCount = wellList.length;

  // Advance gravitational wave impulses (disabled in reduced motion)
  let activeImpulseCount = 0;
  for (let k = 0; k < MAX_IMPULSES; k++) {
    if (!impActive[k]) continue;
    if (reducedMotion) {
      impActive[k] = 0;
      continue;
    }
    impAge[k] += dt;
    if (impAge[k] >= impMaxAge[k]) {
      impActive[k] = 0;
    } else {
      activeImpulseCount++;
    }
  }

  // Smooth exponential spring lerp toward target distortion
  const lerpAlpha = reducedMotion ? 0.35 : Math.min(1, dt * 11.5);
  const ambientAmp = reducedMotion ? 0 : 1.55;
  const t1 = simTime * 0.72;
  const t2 = simTime * 0.58;

  for (let i = 0; i < count; i++) {
    const mask = edgeMask[i];
    const bx = baseX[i];
    const by = baseY[i];

    if (mask === 0) {
      posX[i] = bx;
      posY[i] = by;
      strain[i] = 0;
      polarity[i] = 0;
      continue;
    }

    let offX = ambientAmp !== 0 ? Math.sin(bx * 0.0085 + t1) * ambientAmp : 0;
    let offY = ambientAmp !== 0 ? Math.cos(by * 0.0105 + t2) * ambientAmp : 0;
    let polAcc = 0;
    let rippleStrain = 0;

    // 1. Gravity Wells (Attractors pull inward with slight frame-dragging swirl; Repulsors push outward)
    for (let w = 0; w < wellCount; w++) {
      const well = wellList[w];
      if (!well) continue;

      const wx = well.x;
      const wy = well.y;
      const dx = wx - bx;
      const dy = wy - by;
      const wellR = well.radius > 0 ? well.radius : 130;
      const infR = wellR * 2.35 > 250 ? wellR * 2.35 : 250;
      const distSq = dx * dx + dy * dy;

      if (distSq >= infR * infR) continue;

      const dist = Math.sqrt(distSq) + 0.001;
      const nx = dx / dist;
      const ny = dy / dist;

      // Graceful spawn-in and expiry fade using well.age and well.ttlTicks
      let lifeFade = 1.0;
      if (typeof well.ttlTicks === 'number' && well.ttlTicks < 24) {
        lifeFade = well.ttlTicks > 0 ? well.ttlTicks / 24 : 0;
      }
      if (typeof well.age === 'number' && well.age < 16) {
        const spawnFade = well.age > 0 ? well.age / 16 : 0.08;
        if (spawnFade < lifeFade) lifeFade = spawnFade;
      }

      const normDist = dist / infR;
      const edgeTaper = (1 - normDist) * (1 - normDist);
      const softR = wellR * 0.78 > 64 ? wellR * 0.78 : 64;
      const massScale = well.mass ? Math.min(1.5, Math.max(0.7, Math.abs(well.mass) / 750)) : 1.0;
      const falloff = (edgeTaper / (1 + distSq / (softR * softR))) * massScale * lifeFade;

      const sign = well.sign < 0 ? -1 : 1;
      const motionScale = reducedMotion ? 0.42 : 1.0;

      if (sign > 0) {
        // Attractor: pinch mesh toward event horizon without inverting across singularity
        const maxPull = dist * 0.74 < 56 ? dist * 0.74 : 56;
        const pull = Math.min(maxPull, falloff * 112 * motionScale);
        offX += nx * pull;
        offY += ny * pull;

        // Subtle relativistic frame-dragging swirl when motion enabled
        if (!reducedMotion) {
          const swirl = Math.min(11, falloff * 24);
          offX += -ny * swirl;
          offY += nx * swirl;
        }
        polAcc += falloff * 2.2;
      } else {
        // Repulsor: expand spacetime cavity radially outward
        const push = Math.min(48, falloff * 105 * motionScale);
        offX -= nx * push;
        offY -= ny * push;
        polAcc -= falloff * 2.4;
      }
    }

    // 2. Propagating Gravitational Wave Impulses
    if (activeImpulseCount > 0) {
      for (let k = 0; k < MAX_IMPULSES; k++) {
        if (!impActive[k]) continue;
        const progress = impAge[k] / impMaxAge[k];
        const waveR = progress * impRadius[k];
        const dx = bx - impX[k];
        const dy = by - impY[k];
        const distSq = dx * dx + dy * dy;
        const maxReach = waveR + 95;
        if (distSq > maxReach * maxReach || distSq < 1) continue;

        const dist = Math.sqrt(distSq);
        const delta = dist - waveR;
        const band = 44;
        const envelope = Math.exp(-(delta * delta) / (2 * band * band)) * (1 - progress);
        if (envelope < 0.02) continue;

        const push = impStrength[k] * envelope;
        offX += (dx / dist) * push;
        offY += (dy / dist) * push;
        rippleStrain += envelope * 0.65;
        polAcc += impStrength[k] < 0 ? -envelope : envelope * 0.5;
      }
    }

    const tx = bx + offX * mask;
    const ty = by + offY * mask;
    const nextX = posX[i] + (tx - posX[i]) * lerpAlpha;
    const nextY = posY[i] + (ty - posY[i]) * lerpAlpha;
    posX[i] = nextX;
    posY[i] = nextY;

    const dispX = nextX - bx;
    const dispY = nextY - by;
    const dispMag = Math.sqrt(dispX * dispX + dispY * dispY);
    const s = Math.min(1, dispMag / 30 + rippleStrain);
    strain[i] = s;
    polarity[i] = polAcc > 1 ? 1 : polAcc < -1 ? -1 : polAcc;
  }

  classifySegments(grid);
}

function classifySegments(grid) {
  const { cols, rows, strain, polarity, hTier, vTier, tierCounts } = grid;
  tierCounts[0] = 0;
  tierCounts[1] = 0;
  tierCounts[2] = 0;
  tierCounts[3] = 0;
  tierCounts[4] = 0;

  let hIdx = 0;
  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    for (let c = 0; c < cols - 1; c++) {
      const a = rowOff + c;
      const b = a + 1;
      const s = (strain[a] + strain[b]) * 0.5;
      let tier = 0;
      if (s >= 0.13) {
        const pol = polarity[a] + polarity[b];
        if (pol < -0.05) {
          tier = s >= 0.42 ? 4 : 3;
        } else {
          tier = s >= 0.42 ? 2 : 1;
        }
      }
      hTier[hIdx++] = tier;
      tierCounts[tier]++;
    }
  }

  let vIdx = 0;
  for (let r = 0; r < rows - 1; r++) {
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const a = rowOff + c;
      const b = a + cols;
      const s = (strain[a] + strain[b]) * 0.5;
      let tier = 0;
      if (s >= 0.13) {
        const pol = polarity[a] + polarity[b];
        if (pol < -0.05) {
          tier = s >= 0.42 ? 4 : 3;
        } else {
          tier = s >= 0.42 ? 2 : 1;
        }
      }
      vTier[vIdx++] = tier;
      tierCounts[tier]++;
    }
  }
}

/**
 * Draws biome-specific batched intersection glyphs (1 single stroke call, zero GC).
 */
function drawBiomeSectorGlyphs(ctx, grid, theme, chronoRatio) {
  const { cols, rows, posX, posY } = grid;
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = chronoRatio > 0.35 ? theme.markerChrono : theme.markerNormal;
  ctx.lineWidth = 1;
  ctx.beginPath();

  const character = theme.character;
  if (character === 'hex') {
    // Quantum Lattice: subtle warped hex-lattice diagonal connectors every 2nd cell
    for (let r = 1; r < rows - 1; r += 2) {
      const rowOff = r * cols;
      const cStart = (r & 2) === 0 ? 1 : 2;
      for (let c = cStart; c < cols - 1; c += 2) {
        const idx = rowOff + c;
        const x = posX[idx];
        const y = posY[idx];
        ctx.moveTo(x - 6, y);
        ctx.lineTo(x - 3, y - 5.2);
        ctx.lineTo(x + 3, y - 5.2);
        ctx.lineTo(x + 6, y);
        ctx.lineTo(x + 3, y + 5.2);
        ctx.lineTo(x - 3, y + 5.2);
        ctx.closePath();
      }
    }
  } else if (character === 'frost') {
    // Cryo Nebula: delicate 6-point crystalline star ticks at major intersections
    for (let r = 2; r < rows - 1; r += 4) {
      const rowOff = r * cols;
      for (let c = 2; c < cols - 1; c += 4) {
        const idx = rowOff + c;
        const x = posX[idx];
        const y = posY[idx];
        ctx.moveTo(x - 5, y);
        ctx.lineTo(x + 5, y);
        ctx.moveTo(x - 2.5, y - 4.3);
        ctx.lineTo(x + 2.5, y + 4.3);
        ctx.moveTo(x - 2.5, y + 4.3);
        ctx.lineTo(x + 2.5, y - 4.3);
      }
    }
  } else if (character === 'flare') {
    // Solar Corona: angled magnetar X-ticks at major intersections
    for (let r = 2; r < rows - 1; r += 4) {
      const rowOff = r * cols;
      for (let c = 2; c < cols - 1; c += 4) {
        const idx = rowOff + c;
        const x = posX[idx];
        const y = posY[idx];
        ctx.moveTo(x - 4, y - 4);
        ctx.lineTo(x + 4, y + 4);
        ctx.moveTo(x - 4, y + 4);
        ctx.lineTo(x + 4, y - 4);
      }
    }
  } else if (character === 'singularity') {
    // Void Singularity: gilded diamond horizon anchors
    for (let r = 2; r < rows - 1; r += 4) {
      const rowOff = r * cols;
      for (let c = 2; c < cols - 1; c += 4) {
        const idx = rowOff + c;
        const x = posX[idx];
        const y = posY[idx];
        ctx.moveTo(x, y - 5);
        ctx.lineTo(x + 5, y);
        ctx.lineTo(x, y + 5);
        ctx.lineTo(x - 5, y);
        ctx.closePath();
      }
    }
  } else {
    // Accretion Rim default: crisp relativistic crosshairs every 4 cells
    for (let r = 2; r < rows - 1; r += 4) {
      const rowOff = r * cols;
      for (let c = 2; c < cols - 1; c += 4) {
        const idx = rowOff + c;
        const x = posX[idx];
        const y = posY[idx];
        ctx.moveTo(x - 4, y);
        ctx.lineTo(x + 4, y);
        ctx.moveTo(x, y - 4);
        ctx.lineTo(x, y + 4);
      }
    }
  }
  ctx.stroke();
}

/**
 * Renders the biome-reactive spacetime mesh in <= 7 batched Canvas draw calls with zero shadowBlur.
 */
export function drawSpacetimeGrid(ctx, grid, chronoRatio = 0, reducedMotion = false, biome = null) {
  const { cols, rows, posX, posY, strain, polarity, hTier, vTier, tierCounts } = grid;
  const theme = resolveBiomeTheme(biome);

  ctx.save();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  if (reducedMotion) {
    // Clean, calm low-contrast static/gently-curved grid without vibrant flashing
    ctx.strokeStyle = chronoRatio > 0.25 ? theme.reducedBaseChrono : theme.reducedBase;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let r = 0; r < rows; r++) {
      const rowOff = r * cols;
      ctx.moveTo(posX[rowOff], posY[rowOff]);
      for (let c = 1; c < cols; c++) {
        ctx.lineTo(posX[rowOff + c], posY[rowOff + c]);
      }
    }
    for (let c = 0; c < cols; c++) {
      ctx.moveTo(posX[c], posY[c]);
      for (let r = 1; r < rows; r++) {
        const idx = r * cols + c;
        ctx.lineTo(posX[idx], posY[idx]);
      }
    }
    ctx.stroke();

    // Subtle static accent for warped well zones
    if (tierCounts[1] + tierCounts[2] + tierCounts[3] + tierCounts[4] > 0) {
      ctx.strokeStyle = theme.reducedWarp;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      let hi = 0;
      for (let r = 0; r < rows; r++) {
        const rowOff = r * cols;
        for (let c = 0; c < cols - 1; c++) {
          if (hTier[hi++] !== 0) {
            const a = rowOff + c;
            ctx.moveTo(posX[a], posY[a]);
            ctx.lineTo(posX[a + 1], posY[a + 1]);
          }
        }
      }
      let vi = 0;
      for (let r = 0; r < rows - 1; r++) {
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          if (vTier[vi++] !== 0) {
            const a = rowOff + c;
            ctx.moveTo(posX[a], posY[a]);
            ctx.lineTo(posX[a + cols], posY[a + cols]);
          }
        }
      }
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  const styles = chronoRatio > 0.35 ? theme.chrono : theme.normal;

  // Draw Tier 0 in normal blend mode, then high-energy Tiers 1..4 in additive 'lighter' mode
  for (let tier = 0; tier < 5; tier++) {
    if (tierCounts[tier] === 0) continue;
    if (tier === 1) {
      ctx.globalCompositeOperation = 'lighter';
    }

    const style = styles[tier];
    ctx.strokeStyle = style.color;
    ctx.lineWidth = style.width;
    ctx.beginPath();

    let hIdx = 0;
    for (let r = 0; r < rows; r++) {
      const rowOff = r * cols;
      for (let c = 0; c < cols - 1; c++) {
        if (hTier[hIdx++] === tier) {
          const a = rowOff + c;
          ctx.moveTo(posX[a], posY[a]);
          ctx.lineTo(posX[a + 1], posY[a + 1]);
        }
      }
    }

    let vIdx = 0;
    for (let r = 0; r < rows - 1; r++) {
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        if (vTier[vIdx++] === tier) {
          const a = rowOff + c;
          ctx.moveTo(posX[a], posY[a]);
          ctx.lineTo(posX[a + cols], posY[a + cols]);
        }
      }
    }

    ctx.stroke();
  }

  // Biome-specific major-sector intersection glyphs for spatial orientation
  drawBiomeSectorGlyphs(ctx, grid, theme, chronoRatio);

  // Luminous vertex nodes at peak spacetime curvature (batched fillRects, additive)
  if (tierCounts[2] + tierCounts[4] > 0) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = theme.nodePos;
    for (let i = 0; i < grid.count; i++) {
      if (strain[i] > 0.44 && polarity[i] >= -0.05) {
        ctx.fillRect(posX[i] - 1.5, posY[i] - 1.5, 3, 3);
      }
    }
    ctx.fillStyle = theme.nodeNeg;
    for (let i = 0; i < grid.count; i++) {
      if (strain[i] > 0.44 && polarity[i] < -0.05) {
        ctx.fillRect(posX[i] - 1.5, posY[i] - 1.5, 3, 3);
      }
    }
  }

  ctx.restore();
}
