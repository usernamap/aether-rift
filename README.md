# AETHER RIFT v2.0

A deterministic, zero-dependency relativistic twin-stick bullet-hell endless roguelite built with pure ES modules, biome-reactive HTML5 Canvas 2D spacetime distortion, procedural Web Audio synthesis, a **60 Hz deterministic Dual-Brain AI Pilot**, cryptographically verifiable **`AR2.`** replays, and a turnkey **16:9 YouTube & Twitch Live Broadcast Studio**.

**Live Play & AI Spectator Mode:** https://usernamap.github.io/aether-rift/  
**Instant 16:9 Broadcast Studio:** `https://usernamap.github.io/aether-rift/?broadcast=1&agent=1`

---

## What's New in v2.0

- **5 Cosmic Biomes & Endless Loop Scaling:** Every 3 waves shifts the spacetime arena, audio harmonics, and environmental hazards across 5 sectors before escalating into Loop II / III+ with **6 Sector Mutators** (`gravity_inversion`, `hyper_graze`, `twin_wells`, `solar_overcharge`, `void_pressure`, `prism_storm`):
  1. **Accretion Rim** (`Gravity Surge`) — Boss: **THE SINGULARITY ARCHITECT**
  2. **Solar Corona** (`Solar Flare`) — Boss: **HELIOS VORTEX**
  3. **Quantum Lattice** (`Phase Rifts`) — Boss: **CHRONOS WEAVER**
  4. **Cryo Nebula** (`Temporal Drift`) — Boss: **FRACTAL LEVIATHAN**
  5. **Void Singularity** (`Binary Collapse`) — Boss: **THE NULL SOVEREIGN**
- **5 Distinct 3-Phase Bosses & 8 Enemy Archetypes:** `swarm`, `sniper`, `weaver`, `fractal`, `juggernaut`, plus `lancer`, `prism`, and `leech` — augmented on higher waves by **4 Elite Affixes** (`PHANTOM`, `VOLATILE`, `GRAV_BOUND`, `OVERCHARGED`).
- **3-Tier Zero-Dead-Card Buildcrafting + Void Pacts (`INV-NO-DEAD-MAX-UPGRADE`):**
  - **18 Tier-1 Tactical Modules** — maxed modules (`owned >= maxStacks`) are permanently removed from drafts (zero `x/x` dead upgrades!).
  - **6 Tier-2 Overclock Synergies** — automatically unlocked and priority-slotted when compatible Tier-1 pairs reach `maxStacks` (`Prism Annihilator`, `Horizon Cannon`, `Temporal Supernova`, `Swarm Matrix`, `Blink Singularity`, `Immortal Chassis`).
  - **5 Tier-3 Infinite Ascensions** — uncapped genuine stat scaling (`ASC +N`) seamlessly backfilling high-wave endless loops (Waves 25–100+).
  - **4 Tier-4 Void Pacts** — high-stakes risk/reward wildcards offered on Wave 4+.
  - **Draft Reroll (`R`) & Banish (`B`)** — deterministic deck-shaping controls recorded directly into `AR2.` replays.
- **Emergent Sci-Fi Narrative:** Non-blocking radio comms strip (`VEX-9`, `ORACLE`, `ENTITY`), **8 Sector Anomaly Dilemmas**, and a persistent **20-entry Rift Lore Codex**.
- **60 Hz Dual-Brain AI Pilot:**
  - **Brain 1 (60 Hz Deterministic Reflex Pilot — `src/engine/aiPilot.js`):** 17-direction potential-field bullet/laser/hazard avoidance (`0.42s` forward projection), intentional edge-grazing for Chrono & Nova scaling, priority target lead-aiming, Phase-Dash curtain escapes, and 4 tactical postures (`AGGRESSIVE`, `GRAZE_FARM`, `SURVIVE`, `BOSS_BURST`).
  - **Brain 2 (Strategic Co-Pilot — `broadcast/agent_brain.mjs`):** Supports `heuristic` (zero quota), bare-metal `codex` (`codex app-server --listen stdio://`), or local `ollama` (`3.5s` hard timeout fallback) combining game state with live viewer chat votes.
- **16:9 YouTube & Twitch Live Broadcast Studio (`broadcast/`):** Zero-dependency Node.js 24 runner piping headless Chrome Canvas 2D + Web Audio `MediaStreamDestination` into a single-encode FFmpeg pipeline (`local` MP4, `youtube` RTMPS, `twitch` RTMP, or `dual` simultaneous `-f tee` simulcast) plus live YouTube Data API v3 & Twitch IRC chat voting (`!1`, `!2`, `!3`, `!reroll`, `!banish 1..3`, `!aggro`, `!graze`, `!survive`, `!boss`) and OBS Browser Source mode (`--no-chrome`).

---

## Controls

| Action | Keyboard / Mouse | Touch (`pointer: coarse`) |
| --- | --- | --- |
| Move | `W A S D` or Arrow Keys | Left virtual stick |
| Aim | Mouse cursor | Right virtual stick |
| Fire | Left-Click / `J` / Auto-fire toggle | Right stick / Fire button |
| Phase-Dash | `Space` / `Shift` | Dash button |
| Chrono-Shift | `E` / Right-Click | Chrono button |
| Draft Choice / Anomaly | `1` / `2` / `3` or click card | Tap card |
| Draft Reroll / Banish | `R` (Reroll), `B` + card (Banish) | Modal buttons |
| AI Autopilot Toggle | HUD / Title switch | HUD button |
| Pause / Settings | `P` / `Esc` | Pause button |
| Telemetry HUD | `F3` | Pause → Telemetry toggle |

---

## Architecture

AETHER RIFT v2.0 runs with **zero external npm dependencies** across both the browser game (`dist/`) and the Node.js 24 live broadcast studio (`broadcast/`).

```text
aether-rift/
├── index.html                  # Semantic shell, 16:9 Broadcast Studio layout & native <dialog> modals
├── styles/main.css             # Responsive layout, Broadcast Sidebar, reduced-motion & :modal styling
├── sw.js                       # Offline PWA Service Worker (aether-rift-v5, 1:1 verified CORE_ASSETS)
├── manifest.webmanifest        # Installable PWA manifest
├── src/
│   ├── engine/                 # 100% deterministic headless 60 Hz simulation (no DOM/Math.random)
│   │   ├── constants.js        # Arena (1280×720), 60 Hz tick, AI postures, draft action kinds, AR2
│   │   ├── prng.js             # Mulberry32 PRNG, FNV-1a hashing & full V2 computeStateHash
│   │   ├── spatialHash.js      # Zero-allocation SpatialHashGrid with stamp-array deduplication
│   │   ├── physics.js          # Gravity wells, segment/circle math, arena clamp & ObjectPool
│   │   ├── entities.js         # Player, 8 enemy archetypes, 4 elite affixes, biome hazards & shards
│   │   ├── biomes.js           # 5 cosmic biomes, palettes, hazards & 6 sector mutators
│   │   ├── narrative.js        # Radio comms, 8 Sector Anomaly dilemmas & 20-entry Lore Codex
│   │   ├── upgrades.js         # 18 Tier-1, 6 Synergies, 5 Infinite Ascensions, 4 Void Pacts
│   │   ├── waves.js            # Endless Loop I/II/III+ wave composer & biome boss triggers
│   │   ├── boss.js             # 5 distinct 3-phase cosmic bosses with Loop ascension scaling
│   │   ├── simulation.js       # stepSimulation, chooseUpgrade, reroll, banish & chooseAnomaly
│   │   ├── aiPilot.js          # 60 Hz deterministic tryhard reflex pilot & buildcraft heuristics
│   │   ├── replay.js           # AR2. binary RLE codec (Pick/Reroll/Banish/Anomaly) + AR1. compat
│   │   ├── dailySeed.js        # Deterministic UTC daily seed & custom seed parser
│   │   └── storage.js          # Corruption-resilient leaderboard, settings & Lore Codex persistence
│   ├── render/                 # Biome-reactive spacetime grid, 5 bosses, 8 enemies, synergy & AI HUD
│   ├── audio/synth.js          # Procedural Web Audio V2 + MediaStreamDestination broadcast tap
│   ├── input/controller.js     # Keyboard, mouse & dual-stick touch input sampler
│   └── app.js                  # Game loop, Broadcast Studio bridge, Lore Codex & __AETHER_RIFT__ hook
├── broadcast/                  # Zero-dep Node 24 YouTube & Twitch Live Broadcast Studio
│   ├── stream_server.mjs       # Loopback static server + native RFC 6455 WS (/control & /media) + Chrome
│   ├── ffmpeg_pipeline.mjs     # Local MP4, YouTube RTMPS, Twitch RTMP & Dual -f tee (secret-redacted)
│   ├── youtube_chat.mjs        # YouTube Data API v3 live chat poller, vote aggregator & --auth helper
│   ├── twitch_chat.mjs         # Twitch IRC client over Node 24 native WebSocket + PING/PONG keepalive
│   ├── agent_brain.mjs         # Dual-Brain LLM strategist (heuristic | codex | ollama, 3.5s fallback)
│   ├── setup_auth.sh           # Secure ~/.config/aether-rift/stream.env bootstrap (chmod 0600)
│   ├── .env.example            # Documented stream/chat configuration template
│   └── README.md               # Full broadcast studio operator runbook
├── tests/                      # Headless node:test determinism, endurance, boss & broadcast suites
├── scripts/verify_build.mjs    # Syntax, determinism, imports, secrets, sw.js parity & dist/ bundler
└── .github/workflows/deploy.yml# Automated Node 24 verification + GitHub Pages deployment
```

---

## Verifiable `AR2.` Replays (with `AR1.` Compatibility)

Every tick captures a compact 16-bit input word (7-bit `INPUT_BITS` + 8-bit quantized aim angle byte `0..255`). `ReplayRecorder` run-length encodes the full tick stream together with seed, difficulty, mode, and all deterministic draft decisions (`PICK`, `REROLL`, `BANISH`, `ANOMALY`) into a shareable `AR2.<base64url>` code while retaining full read compatibility with legacy `AR1.` codes. Both Human runs and 60 Hz AI Pilot runs verify hash-for-hash (`liveHash === verified.finalHash`).

---

## Local Verification & Broadcast Commands

Requires **Node.js 20+** (**Node.js 24** for native WebSocket Broadcast Studio & CI). Zero `npm install` needed.

```bash
# Run all unit, simulation, 50-wave zero-dead-upgrade endurance, AI pilot, and broadcast tests
npm test

# Syntax-check src/ & broadcast/, audit engine determinism, imports, secrets, sw.js parity & build dist/
npm run build

# Full CI verification gate (tests + build)
npm run check

# Bootstrap ~/.config/aether-rift/stream.env (chmod 0600) for YouTube / Twitch streaming
npm run auth:setup

# Record a 15-second headless 720p60 MP4 studio preview (no stream keys required)
npm run broadcast:test

# Stream live to YouTube, Twitch, or Dual Simulcast (single encode via FFmpeg -f tee)
npm run broadcast:youtube
npm run broadcast:twitch
npm run broadcast:dual
```

See [broadcast/README.md](broadcast/README.md) for OBS Browser Source mode (`--no-chrome`), YouTube OAuth setup (`node broadcast/youtube_chat.mjs --auth`), and Codex/Ollama Brain 2 flags.

---

## CI/CD

Pushes to `main` (or manual `workflow_dispatch` runs) trigger `.github/workflows/deploy.yml`, which executes `npm run check` on Node 24, uploads `dist/` via `actions/upload-pages-artifact@v3`, and publishes to GitHub Pages via `actions/deploy-pages@v4`.
