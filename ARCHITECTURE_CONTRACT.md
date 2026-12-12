# AETHER RIFT — Architecture & SSOT Interface Contract

This document is the **Single Source of Truth (SSOT)** for all parallel sub-agents building **AETHER RIFT**. Every module MUST strictly respect these file paths, exported function signatures, data shapes, and invariants.

## Global Invariants
1. **Pure ES Modules (`type: "module"`)**, zero external runtime npm packages. Runs identically in Node.js 24 (`node:test`) and modern browsers.
2. **100 % Determinism in `src/engine/*`**:
   - NEVER call `Math.random()`, `Date.now()`, `performance.now()`, or read `window`/`document` inside `src/engine/*` (except `dailySeed.js` accepting an optional `date = new Date()` parameter).
   - Fixed timestep: `TICK_RATE = 60`, `FIXED_DT = 1 / 60`.
   - Logical arena: `ARENA_W = 1280`, `ARENA_H = 720`.
   - All physics calculations MUST use `Math.fround` or deterministic IEEE-754 float arithmetic with deterministic iteration order (arrays / integer IDs, never unordered object keys).
3. **Zero File Ownership Overlap**: Each sub-agent edits ONLY its assigned files.
4. **Modern Web Guidance Compliance**:
   - Native `<dialog>` opened via `.showModal()`, closed via `<form method="dialog">` or `.close()`, resetting `dialog.returnValue = ''` on close.
   - NO `role="dialog"`, NO `aria-modal`, NO manual focus trap, NO `overflow: hidden` on `html`/`body` for modals (use `dialog:modal { overscroll-behavior: contain; }` and `dialog::backdrop { overflow: hidden; overscroll-behavior: contain; }`).
   - Respect `@media (prefers-reduced-motion: reduce)` and `document.visibilityState === 'hidden'` auto-pause.

---

## Module Ownership & Exact Contracts

### SA-1: Core Physics & Determinism (`src/engine/constants.js`, `prng.js`, `spatialHash.js`, `physics.js`)

#### `src/engine/constants.js`
Exports:
- `ARENA_W = 1280`, `ARENA_H = 720`
- `TICK_RATE = 60`, `FIXED_DT = 1 / 60`
- `PLAYER_RADIUS = 11`, `PLAYER_GRAZE_RADIUS = 38`, `PLAYER_SPEED = 310`
- `DASH_SPEED = 780`, `DASH_DURATION_TICKS = 11`, `DASH_COOLDOWN_TICKS = 55`, `DASH_IFRAMES_TICKS = 16`
- `CHRONO_TIME_SCALE = 0.35`, `CHRONO_MAX = 100`, `CHRONO_DRAIN_PER_SEC = 34`, `CHRONO_GRAZE_GAIN = 9`, `CHRONO_KILL_GAIN = 6`
- `DIFFICULTIES = { standard: { id: 'standard', label: 'Standard', hp: 5, bulletSpeedMul: 1.0, enemyHpMul: 1.0, scoreMul: 1.0 }, hardcore: { id: 'hardcore', label: 'Hardcore', hp: 3, bulletSpeedMul: 1.24, enemyHpMul: 1.25, scoreMul: 1.5 } }`
- `INPUT_BITS = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, FIRE: 16, DASH: 32, CHRONO: 64 }`
- `REPLAY_VERSION = 1`
- `SPATIAL_CELL_SIZE = 64`

#### `src/engine/prng.js`
Exports:
- `hashStringToSeed(str)` -> unsigned 32-bit integer (`>>> 0`) via FNV-1a.
- `createPRNG(seedUint32)` -> `{ next(), range(min, max), int(min, maxInclusive), pick(arr), getState(), setState(s) }`, using Mulberry32 (`>>> 0`).
- `fnv1a32Step(hashUint32, int32Val)` -> unsigned 32-bit integer.
- `computeStateHash(sim)` -> 8-char lowercase hex string (`>>> 0` formatted with `padStart(8, '0')`), hashing `tick`, `score`, `wave`, `combo`, `prng.getState()`, quantized player `x,y,hp,chrono`, enemy count + quantized sum of positions/hp, bullet count + quantized sum of positions, well count.

#### `src/engine/spatialHash.js`
Exports:
- `class SpatialHashGrid { constructor(cellSize = 64); clear(); insert(id, x, y, radius); query(x, y, radius, outArray); stats(); }`
  - `query` pushes unique numeric `id`s into `outArray` (clears `outArray.length = 0` first) without allocating new arrays or Sets per call (uses stamp-array deduplication!).
  - `stats()` returns `{ activeCells, totalInsertions }`.

#### `src/engine/physics.js`
Exports:
- `clamp(v, lo, hi)`
- `normalizeVec(x, y)` -> `{ x, y, len }`
- `clampArena(x, y, r)` -> `{ x, y, hitWall }`
- `circleIntersects(ax, ay, ar, bx, by, br)` -> `boolean`
- `circleDistance(ax, ay, bx, by)` -> `number`
- `pointToSegmentDistSq(px, py, x1, y1, x2, y2)` -> `number`
- `applyGravityWells(entity, wells, dt, strengthMul = 1.0)` -> mutates `entity.vx, entity.vy` using softened inverse-square gravity (`G * mass / (distSq + softening)`), capped by max acceleration; repulsor wells have negative `sign = -1`, attractors have `sign = +1`.
- `class ObjectPool { constructor(factoryFn, resetFn, initialCap = 64); acquire(); release(obj); activeCount(); capacity(); }`

---

### SA-2: Gameplay, AI Director, Boss & Simulation (`src/engine/entities.js`, `upgrades.js`, `waves.js`, `boss.js`, `simulation.js`)

#### Input Frame Shape (passed into `stepSimulation`)
```js
{
  buttons: 0,       // bitmask of INPUT_BITS (UP|DOWN|LEFT|RIGHT|FIRE|DASH|CHRONO)
  aimAngle: 0,      // quantized radians in [-Math.PI, Math.PI] (0..255 byte quantized for determinism!)
}
```
Note: `aimByte` (`0..255`) maps to angle `(aimByte / 256) * Math.PI * 2 - Math.PI`. Both `input.aimByte` (integer `0..255`, preferred) and `input.aimAngle` are supported (`stepSimulation` quantizes `aimAngle` to `aimByte` if `aimByte` is absent so live play and replay match bit-for-bit!).

#### Simulation Event Objects (pushed into `eventsOut` array each tick)
Each event is `{ type, x, y, value?, color?, intensity?, id? }`. Event types:
- `'player_shoot'`, `'player_dash'`, `'player_hit'`, `'player_graze'`, `'chrono_start'`, `'chrono_end'`
- `'enemy_spawn'`, `'enemy_hit'`, `'enemy_kill'`, `'shard_pickup'`
- `'boss_spawn'`, `'boss_phase'`, `'boss_pylon_break'`, `'boss_kill'`
- `'wave_start'`, `'wave_clear'`, `'upgrade_offer'`, `'upgrade_pick'`, `'game_over'`
- `'well_spawn'`, `'laser_fire'`

#### `src/engine/upgrades.js`
Exports:
- `UPGRADE_CATALOG`: Array of 8 distinct tactical upgrades (`id`, `name`, `tag`, `description`, `maxStacks`):
  1. `forked_plasma` — Adds angled twin plasma streams
  2. `gravity_tether` — Player shots curve strongly toward nearby enemies near gravity wells + +20% damage
  3. `chrono_leech` — +50% Chrono charge from grazing & kills + slower Chrono drain
  4. `grazing_nova` — Every 10 grazes triggers a radial shockwave clearing nearby enemy bullets
  5. `ricochet_prism` — Player bullets bounce off arena walls once with +25% damage
  6. `overdrive_drones` — Spawns orbital mini-drone(s) firing synchronized bolts
  7. `phase_capacitor` — -30% Dash cooldown + Phase-Dash leaves damaging rift wake
  8. `hull_nanites` — +1 Max HP and immediately restores +1 HP
- `rollUpgradeChoices(prng, ownedCounts, count = 3)` -> array of `count` upgrade definitions.
- `applyUpgrade(player, upgradeId)` -> mutates `player.upgrades` and stats deterministically.

#### `src/engine/entities.js`
Exports:
- `createPlayer(difficultyConfig)`
- `createEnemy(id, kind, x, y, waveNum, difficultyConfig)` (`kind`: `'swarm' | 'sniper' | 'weaver' | 'fractal' | 'juggernaut'`)
- `createBullet(id, owner, x, y, vx, vy, radius, damage, color, flags)`
- `createGravityWell(id, x, y, mass, radius, sign, ttlTicks)`
- `createShard(id, x, y, vx, vy, value)`

#### `src/engine/waves.js`
Exports:
- `getWaveConfig(waveNum, difficultyConfig)` -> `{ waveNum, isBossWave, spawns, wellCount, title }` (every 3rd wave is a Boss Wave: wave 3, 6, 9...)
- `spawnWaveEntities(sim, waveNum, eventsOut)`

#### `src/engine/boss.js`
Exports:
- `createBoss(sim, waveNum)` -> boss entity with `hp`, `maxHp`, `phase` (`1|2|3`), `pylons` (array of destructible orbital shields), `attackTimer`, `spiralAngle`, `name: 'THE SINGULARITY ARCHITECT'`
- `updateBoss(sim, boss, effDt, eventsOut)`

#### `src/engine/simulation.js`
Exports:
- `createSimulation({ seed = 1337, difficulty = 'standard', mode = 'arcade' } = {})` -> returns `sim` state object containing:
  - `seed`, `difficulty`, `difficultyConfig`, `mode`
  - `tick` (int, starts 0), `simTime` (float seconds), `timeScale` (`1.0` or `CHRONO_TIME_SCALE`)
  - `status`: `'playing' | 'upgrade_draft' | 'game_over'`
  - `prng`, `grid` (`SpatialHashGrid`)
  - `player`: `{ x, y, vx, vy, aimAngle, hp, maxHp, chrono, chronoActive, dashTicks, dashCooldown, invulnTicks, fireCooldown, grazeCount, grazeNovaCounter, combo, comboTimer, maxCombo, upgrades, drones }`
  - `enemies`, `bullets`, `wells`, `shards`, `lasers`, `boss` (null or boss obj)
  - `wave`, `waveTitle`, `wavePendingSpawns`, `waveClearDelay`, `kills`, `score`, `pendingUpgrades` (array of 3 upgrade objects when `status === 'upgrade_draft'`), `upgradeHistory` (array of `{ tick, index, id }`)
  - `nextEntityId`, `stateHash` (updated each tick or via `computeStateHash(sim)`), `hitStopTicks`, `shakeIntensity`
- `stepSimulation(sim, input, eventsOut = [])` -> advances exactly 1 deterministic tick (`FIXED_DT`), returns `eventsOut`.
- `chooseUpgrade(sim, choiceIndex, eventsOut = [])` -> applies `pendingUpgrades[choiceIndex]`, records `{ tick, index, id }`, resumes `status = 'playing'` and starts next wave. Returns `boolean`.
- `getSimulationSummary(sim)` -> `{ tick, score, wave, kills, maxCombo, grazeCount, hp, maxHp, status, seed, difficulty, mode, stateHash }`.

---

### SA-3: Replay, Ghost & Persistence (`src/engine/replay.js`, `dailySeed.js`, `storage.js`)

#### `src/engine/replay.js`
Exports:
- `quantizeAngleToByte(rad)` -> integer `0..255`
- `dequantizeByteToAngle(b)` -> radians in `[-Math.PI, Math.PI]`
- `packInput(input)` -> 16-bit unsigned integer `((buttons & 0x7F) << 8) | (aimByte & 0xFF)`
- `unpackInput(word)` -> `{ buttons, aimByte, aimAngle }`
- `class ReplayRecorder { constructor({ seed, difficulty, mode }); recordTick(input); recordUpgrade(tick, choiceIndex); exportPayload(); toCode(); getFrameCount(); }`
- `encodeReplay(payload)` -> compact Base64URL string prefixed with `AR1.` (RLE-compressed input frames + upgrade choices + seed + difficulty + mode). Works in both Node.js and browser (no Node-only `Buffer` dependency!).
- `decodeReplay(code)` -> `{ version, seed, difficulty, mode, frames, upgradeChoices }` (throws descriptive `Error` on invalid/corrupted input).
- `verifyReplay(code, { createSimulation, stepSimulation, chooseUpgrade })` -> `{ valid, finalHash, score, wave, ticks, kills, maxCombo, grazeCount, status, elapsedMs }`.
- `class ReplayPlayer { constructor(decoded); getInputForTick(tick); getUpgradeForTick(tick); isFinished(tick); totalTicks(); }`

#### `src/engine/dailySeed.js`
Exports:
- `getDailySeedString(date = new Date())` -> `'YYYY-MM-DD'` in UTC.
- `getDailySeedUint32(date = new Date())` -> deterministic unsigned 32-bit seed from `hashStringToSeed('AETHER-DAILY-' + getDailySeedString(date))`.
- `parseCustomSeed(raw)` -> `{ seedUint32, label }` (handles numeric strings, text seeds, or empty fallback).

#### `src/engine/storage.js`
Exports:
- `STORAGE_KEYS = { LEADERBOARD: 'aether_rift_leaderboard_v1', SETTINGS: 'aether_rift_settings_v1' }`
- `DEFAULT_SETTINGS = { muted: false, volume: 0.65, reducedMotion: false, showTelemetry: false, difficulty: 'standard' }`
- `loadLeaderboard(storage)` -> array of run records sorted by score desc (max 25).
- `saveRunRecord(storage, record)` -> saves & returns updated leaderboard (`record`: `{ id, dateIso, score, wave, kills, maxCombo, difficulty, mode, seed, stateHash, replayCode }`).
- `loadSettings(storage)` -> merged settings object.
- `saveSettings(storage, partial)` -> saves & returns merged settings.

---

### SA-4: Canvas Renderer & Spacetime FX (`src/render/spacetimeGrid.js`, `particles.js`, `hudCanvas.js`, `renderer.js`)

Exports in `src/render/renderer.js`:
- `createRenderer(canvas)` -> renderer object managing 2D context, starfield, `SpacetimeGrid`, `ParticleSystem`, floating callouts, afterimages, screen-shake.
- `resizeRenderer(renderer, cssWidth, cssHeight, dpr)` -> configures logical `1280×720` letterboxed/fitted transform on HiDPI canvas without blur.
- `renderFrame(renderer, sim, events, perfStats, options = { reducedMotion: false, showTelemetry: false, isReplay: false })` -> draws full frame at 60 FPS target.
- `screenToArena(renderer, clientX, clientY)` -> `{ x, y }` in logical `0..1280, 0..720` coordinates!

---

### SA-5: Procedural Web Audio Synth (`src/audio/synth.js`)

Exports:
- `createAudioEngine()` -> `{ unlock(), setMuted(bool), setVolume(vol), isMuted(), getVolume(), updateAmbience(sim), processEvents(events, sim), suspend(), resume(), dispose() }`
  - Lazily creates `AudioContext` on first user gesture (`unlock()`).
  - Gracefully no-ops when `AudioContext` is unavailable (headless/test environments).
  - Live `BiquadFilterNode` low-pass modulation when `sim.player.chronoActive` is true!
  - Distinct procedural synthesis for shoot, graze (combo-scaled pitch!), dash, hit, enemy kill, boss phase, boss kill, wave clear, upgrade pick, laser fire, and subtle adaptive pulse drone.

---

### SA-6: UI, Accessibility, Input & PWA (`index.html`, `styles/main.css`, `src/input/controller.js`, `src/app.js`, `sw.js`, `manifest.webmanifest`)

#### `src/input/controller.js`
Exports:
- `createInputController(canvas, renderer, touchControlsEl)` -> `{ sampleInput(playerX, playerY), setEnabled(bool), isTouchActive(), destroy() }`
  - Keyboard: WASD / Arrow keys (move), Space / Shift (Phase-Dash), E / Right-Click (Chrono-Shift), Left-Click / J / Auto-fire toggle (Fire), P / Esc (Pause via callback), F3 (Telemetry toggle via callback).
  - Mouse aim converted via `screenToArena(renderer, clientX, clientY)`.
  - Touch virtual dual-stick (left move stick, right aim+fire/dash/chrono buttons) shown automatically on `(pointer: coarse)`!

#### `src/app.js` & `index.html`
- Semantic landmarks (`<header>`, `<main>`, `<footer>`), single `<h1>` in main title overlay, native `<dialog>` modals:
  - `#dialog-pause` (Pause / Settings / Audio / Reduced Motion / Telemetry / Resume / Restart)
  - `#dialog-upgrade` (Tactical 3-card Upgrade Draft with keyboard `1`/`2`/`3` shortcuts + buttons)
  - `#dialog-gameover` (Run summary, Deterministic State Hash, Copy Replay Code button, Watch Replay button, Play Again)
  - `#dialog-replay` (Paste Replay Code → Verify Determinism + Watch Live Ghost Playback at 1×/2×/4× speed!)
  - `#dialog-leaderboard` (Hall of Fame table + one-click Replay playback for saved runs)
  - `#dialog-help` (Controls & Mechanics guide)
- Single `#sr-announcer` (`aria-live="polite"`) for key state changes (wave start, boss phase, upgrade draft, game over, replay verified).
- Exposes `window.__AETHER_RIFT__` read/test interface: `{ getStateSummary(), getPerfStats(), exportLastReplay(), loadReplayCode(code), startRun(opts), triggerUpgradeChoice(idx) }`.

---

### SA-7: Tests, Performance Stress, Build Verifier & CI/CD (`package.json`, `tests/*.test.mjs`, `scripts/verify_build.mjs`, `.github/workflows/deploy.yml`, `README.md`)

- `package.json`: `"type": "module"`, scripts:
  - `"test"`: `node --test tests/*.test.mjs`
  - `"build"`: `node scripts/verify_build.mjs`
  - `"check"`: `npm test && npm run build`
- Tests (`tests/`):
  - `tests/physics_and_prng.test.mjs`: Mulberry32 determinism, FNV-1a, SpatialHashGrid accuracy & zero-duplicate queries, gravity well attractor/repulsor physics, segment/circle collisions, ObjectPool.
  - `tests/simulation_and_boss.test.mjs`: Full multi-wave gameplay progression, graze -> Chrono Charge -> Chrono-Shift time dilation, Phase-Dash i-frames, upgrade draft & modifiers, 3-phase boss transitions & pylon destruction, game over.
  - `tests/replay_determinism.test.mjs`: Bit-packed RLE encode/decode round-trip, corruption rejection, **10,000-tick headless deterministic parity check (`runA.hash === runB.hash === verifiedReplay.finalHash`)**, Daily UTC seed determinism, storage CRUD.
  - `tests/stress_performance.test.mjs`: Spawns 1,200+ simultaneous bullets/enemies/wells, measures exact `ms/tick` p50/p95/mean over 1,200 ticks, asserts `< 8 ms/tick` (comfortably 60 FPS budget with >2× headroom!).
- `scripts/verify_build.mjs`: Syntax-checks all `.js`/`.mjs` files, verifies zero forbidden patterns (`Math.random` in `src/engine/`, secrets, broken relative imports), copies production bundle cleanly into `dist/`, outputs build manifest & size metrics JSON!
- `.github/workflows/deploy.yml`: Official GitHub Pages workflow (`actions/checkout`, `actions/setup-node` Node 24, `npm run check`, `actions/upload-pages-artifact` from `dist/`, `actions/deploy-pages`).
