# AETHER RIFT

A deterministic, zero-dependency relativistic twin-stick bullet-hell arena shooter built with pure ES modules, HTML5 Canvas 2D spacetime distortion, procedural Web Audio synthesis, and cryptographically verifiable bit-packed replays.

**Live Play:** https://usernamap.github.io/aether-rift/

---

## Core Mechanics

- **Relativistic Gravity Wells:** Dynamic **Attractors** (`sign = +1`) and **Repulsors** (`sign = -1`) bend both enemy and player trajectories via softened inverse-square physics while warping the underlying spacetime mesh.
- **Graze → Chrono Charge → Chrono-Shift:** Skimming enemy projectiles within the graze halo (`38 px` radius vs `11 px` hitbox) charges the Chrono gauge (`+9` per graze, `+6` per kill). Activating **Chrono-Shift** dilates enemy & projectile simulation time to `0.35×` (`CHRONO_TIME_SCALE`) and sweeps the live Web Audio low-pass filter while keeping responsive player control.
- **Phase-Dash:** High-velocity burst (`780 px/s`, `11` ticks) granting `16` ticks of invulnerability frames (i-frames) on a `55`-tick cooldown.
- **Tactical Upgrade Draft:** Clearing each wave opens a 3-card draft drawn deterministically from 8 stackable modules:
  1. `forked_plasma` — Angled twin plasma streams
  2. `gravity_tether` — Curving shots near gravity wells + `+20%` damage
  3. `chrono_leech` — `+50%` Chrono gain from grazes/kills + slower drain
  4. `grazing_nova` — Radial bullet-clearing shockwave every 10 grazes
  5. `ricochet_prism` — Arena wall bounce with `+25%` damage
  6. `overdrive_drones` — Orbital mini-drones firing synchronized bolts
  7. `phase_capacitor` — `-30%` Dash cooldown + damaging rift wake
  8. `hull_nanites` — `+1` Max HP and immediate `+1` HP restoration
- **Multi-Phase Boss Encounters:** Every 3rd wave (`3, 6, 9, ...`) summons **THE SINGULARITY ARCHITECT**, featuring destructible orbital shield pylons and escalating 3-phase bullet-hell patterns.
- **Modes & Daily Seeds:** Play **Standard** (`5 HP`) or **Hardcore** (`3 HP`, `1.24×` bullet speed, `1.25×` enemy HP, `1.5×` score) in Arcade, Daily UTC Seed (`AETHER-DAILY-YYYY-MM-DD`), or Custom Seed runs.

---

## Controls

| Action | Keyboard / Mouse | Touch (`pointer: coarse`) |
| --- | --- | --- |
| Move | `W A S D` or Arrow Keys | Left virtual stick |
| Aim | Mouse cursor | Right virtual stick |
| Fire | Left-Click / `J` / Auto-fire toggle | Right stick / Fire button |
| Phase-Dash | `Space` / `Shift` | Dash button |
| Chrono-Shift | `E` / Right-Click | Chrono button |
| Choose Upgrade | `1` / `2` / `3` or click card | Tap card |
| Pause / Settings | `P` / `Esc` | Pause button |
| Telemetry HUD | `F3` | Pause → Telemetry toggle |

---

## Architecture

AETHER RIFT runs with **zero runtime npm dependencies** and identical ES module semantics in Node.js 24 and modern browsers.

```text
aether-rift/
├── index.html                  # Semantic shell, HiDPI canvas & native <dialog> modals
├── styles/main.css             # Responsive layout, reduced-motion & :modal styling
├── sw.js                       # Offline PWA Service Worker
├── manifest.webmanifest        # Installable PWA manifest
├── src/
│   ├── engine/                 # 100% deterministic headless 60 Hz simulation (no DOM/Math.random)
│   │   ├── constants.js        # Arena (1280×720), tick rate (60 Hz), difficulty & input bitmasks
│   │   ├── prng.js             # Mulberry32 PRNG, FNV-1a hashing & computeStateHash
│   │   ├── spatialHash.js      # Zero-allocation SpatialHashGrid with stamp-array deduplication
│   │   ├── physics.js          # Gravity wells, segment/circle math, arena clamp & ObjectPool
│   │   ├── entities.js         # Player, 5 enemy archetypes, bullets, wells & shards
│   │   ├── upgrades.js         # 8-module catalog, deterministic drafting & stat application
│   │   ├── waves.js            # Escalating wave composer & boss wave triggers
│   │   ├── boss.js             # THE SINGULARITY ARCHITECT (pylons + phases 1→2→3)
│   │   ├── simulation.js       # Fixed-timestep stepSimulation, chooseUpgrade & summary API
│   │   ├── replay.js           # 16-bit input packing, RLE + Base64URL AR1. codec & verifier
│   │   ├── dailySeed.js        # Deterministic UTC daily seed & custom seed parser
│   │   └── storage.js          # Corruption-resilient leaderboard & settings persistence
│   ├── render/                 # Canvas 2D renderer, spacetime grid warp, particles & HUD
│   ├── audio/synth.js          # Procedural Web Audio synthesizer with live Chrono low-pass filter
│   ├── input/controller.js     # Keyboard, mouse & dual-stick touch input sampler
│   └── app.js                  # Game loop, <dialog> flows, ghost replay & __AETHER_RIFT__ hook
├── tests/                      # Headless node:test verification & performance stress suites
├── scripts/verify_build.mjs    # Syntax, determinism, import, secret audit & dist/ bundler
└── .github/workflows/deploy.yml# Automated Node 24 verification + GitHub Pages deployment
```

---

## Deterministic Replay Verification

Every tick captures a compact 16-bit input word:

- Upper 7 bits: `INPUT_BITS` (`UP`, `DOWN`, `LEFT`, `RIGHT`, `FIRE`, `DASH`, `CHRONO`)
- Lower 8 bits: quantized aim angle byte (`0..255` mapped to `[−π, π)`)

`ReplayRecorder` run-length encodes (RLE) the tick stream together with seed, difficulty, mode, and upgrade picks into a shareable `AR1.<base64url>` code. Replaying that code headless via `verifyReplay(...)` or visually via the **Replay & Ghost Verification** modal reproduces the exact tick-by-tick trajectory, score, wave, kill count, and 8-hex-character FNV-1a `stateHash`.

---

## Local Verification & Development

Requires **Node.js 20+** (CI runs **Node.js 24**). No `npm install` is needed.

```bash
# Run all unit, simulation, 10,000-tick replay determinism, and 1,200-entity stress tests
npm test

# Syntax-check all JS/MJS files, audit determinism/imports/secrets, and assemble dist/
npm run build

# Run full CI verification gate (tests + build)
npm run check
```

To play locally in a browser, serve the repository root (or `dist/`) over HTTP:

```bash
python3 -m http.server 8080 --directory dist
# Open http://localhost:8080
```

---

## CI/CD

Pushes to `main` (or manual `workflow_dispatch` runs) trigger `.github/workflows/deploy.yml`, which executes `npm run check` on Node 24, uploads `dist/` via `actions/upload-pages-artifact@v3`, and publishes to GitHub Pages via `actions/deploy-pages@v4`.
