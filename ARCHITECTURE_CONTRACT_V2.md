# AETHER RIFT v2.0 — SSOT Architecture & Interface Contract

This document extends `ARCHITECTURE_CONTRACT.md` for **AETHER RIFT v2.0**: a complete, zero-redundancy, tryhard competitive endless roguelite with emergent English sci-fi narrative, 5 cosmic biomes, 5 distinct multi-phase bosses, 3-tier buildcrafting (zero `x/x` dead upgrades!), a 60 Hz deterministic Dual-Brain AI Pilot, `AR2.` verifiable replays, and a 16:9 YouTube + Twitch Live Broadcast Studio (`?broadcast=1&agent=1`).

## Core V2 Invariants
1. **100 % Determinism in `src/engine/*`**: Zero `Math.random()`, zero `Date.now()`/`performance.now()`, zero DOM access inside `src/engine/*` (except optional default `new Date()` in `dailySeed.js`).
2. **ZERO Dead `x/x` Upgrades (`INV-NO-DEAD-MAX-UPGRADE`)**:
   - A Tier-1 module at `owned >= maxStacks` MUST NEVER appear in `rollUpgradeChoices` again!
   - Reaching `maxStacks` on compatible pairs unlocks Tier-2 **Overclock Synergies** (priority-weighted into drafts!).
   - Once Tier-1/Tier-2 pools thin out (high waves 15–100+), Tier-3 **Infinite Ascensions** (uncapped genuine stat gains) + **Void Pacts** (risk/reward trade-offs) guarantee every single draft card ALWAYS has a real, exciting mechanical effect!
3. **100 % English Narrative & Broadcast Tone**: Concise, punchy cosmic cyber-sci-fi (never pauses or blocks combat with verbose popups; transmissions appear in a sleek non-blocking radio strip; Anomaly dilemmas appear cleanly between waves).
4. **Zero Runtime npm Dependencies** for the browser game (`dist/` stays 100 % vanilla ESM) AND zero external dependencies for `broadcast/` Node.js 24 scripts (uses native `fetch`, `WebSocket`/RFC6455 or Node 24 built-in `WebSocket` + `http` + `crypto`, `/Applications/Google Chrome.app` CDP + `ffmpeg`).
5. **Strict Secret Hygiene**: NEVER hardcode or commit YouTube/Twitch keys or OAuth tokens. Runtime broadcast scripts load from `~/.config/aether-rift/stream.env` (mode `0600`) or environment variables.
6. **Zero File Ownership Overlap**: Every sub-agent modifies ONLY its assigned files.

---

## Module Contracts & Strict File Ownership (8 Parallel V2 Sub-Agents)

### V2-SA1: Biomes, Emergent Narrative, 3-Tier Buildcrafting & Constants
**Owned files**: `src/engine/constants.js`, `src/engine/prng.js`, `src/engine/biomes.js`, `src/engine/narrative.js`, `src/engine/upgrades.js`

#### `src/engine/constants.js`
Keep ALL existing exports (`ARENA_W`, `ARENA_H`, `TICK_RATE`, `FIXED_DT`, `PLAYER_RADIUS`, `PLAYER_GRAZE_RADIUS`, `PLAYER_SPEED`, `DASH_SPEED`, `DASH_DURATION_TICKS`, `DASH_COOLDOWN_TICKS`, `DASH_IFRAMES_TICKS`, `CHRONO_TIME_SCALE`, `CHRONO_MAX`, `CHRONO_DRAIN_PER_SEC`, `CHRONO_GRAZE_GAIN`, `CHRONO_KILL_GAIN`, `DIFFICULTIES`, `INPUT_BITS`, `SPATIAL_CELL_SIZE`) and ADD:
- `REPLAY_VERSION = 2` (and `REPLAY_VERSION_V1 = 1` for backward compat)
- `AI_POSTURES = Object.freeze({ AGGRESSIVE: 'AGGRESSIVE', GRAZE_FARM: 'GRAZE_FARM', SURVIVE: 'SURVIVE', BOSS_BURST: 'BOSS_BURST' })`
- `DRAFT_ACTION_KINDS = Object.freeze({ PICK: 0, REROLL: 1, BANISH: 2, ANOMALY: 3 })`

#### `src/engine/prng.js`
Keep ALL existing exports (`hashStringToSeed`, `fnv1a32Step`, `createPRNG`, `computeStateHash`). Update `computeStateHash(sim)` to also hash `sim.biomeIndex`, `sim.loopCount`, `sim.rerolls`, `sim.banishes`, `sim.activeMutator?.id`, `sim.activeSynergies?.length`, `sim.activePacts?.length`, `sim.ascensionLevel`, `sim.pendingAnomaly?.id` (gracefully defaulting to 0 when absent so V1 unit tests keep passing!).

#### `src/engine/biomes.js` (NEW)
Exports:
- `BIOMES`: Frozen array of **5 Cosmic Biomes** (cycling every 3 waves: waves 1–3 Biome 0, 4–6 Biome 1, 7–9 Biome 2, 10–12 Biome 3, 13–15 Biome 4, 16–18 Biome 0 Loop II, etc.):
  0. `accretion_rim` — **Accretion Rim** (Cyan `#38f9ff` / Deep Indigo `#050814`, hazard: `'gravity_surge'`, bossId: `'architect'`)
  1. `solar_corona` — **Solar Corona** (Amber `#ff8a3d` / Crimson `#16070a`, hazard: `'solar_flare'`, bossId: `'helios'`)
  2. `quantum_lattice` — **Quantum Lattice** (Emerald `#2ef2b8` / Slate `#041212`, hazard: `'phase_rifts'`, bossId: `'chronos'`)
  3. `cryo_nebula` — **Cryo Nebula** (Ice `#9cd8ff` / Violet `#0b071a`, hazard: `'temporal_drift'`, bossId: `'leviathan'`)
  4. `void_singularity` — **Void Singularity** (Magenta `#ff44cc` / Gold `#ffd166` / Obsidian `#07030d`, hazard: `'binary_collapse'`, bossId: `'sovereign'`)
- `SECTOR_MUTATORS`: Frozen array of 6 high-wave mutators (`gravity_inversion`, `hyper_graze`, `twin_wells`, `solar_overcharge`, `void_pressure`, `prism_storm`) with `{ id, name, description, accent, bulletSpeedMul, grazeMul, scoreMul, wellCountBonus }`.
- `getBiomeForWave(waveNum)` -> `{ biome, biomeIndex, loopCount, sectorInBiome }` (`sectorInBiome` is `1`, `2`, or `3` where `3` is Boss Wave!).
- `rollSectorMutator(prng, waveNum, loopCount)` -> `null` on waves 1–2, active mutator object on wave 4+ (escalating intensity in `loopCount >= 2`).

#### `src/engine/narrative.js` (NEW)
Exports:
- `SPEAKERS`: `{ VEX: { id: 'VEX-9', title: 'PILOT AI', color: '#38f9ff' }, ORACLE: { id: 'ORACLE', title: 'RIFT TELEMETRY', color: '#b56bff' }, BOSS: { id: 'ENTITY', title: 'APEX SIGNAL', color: '#ff4f79' } }`
- `LORE_CODEX`: Frozen array of **20 unlockable English lore entries** (`{ id, title, category: 'SECTOR'|'BOSS'|'SYNERGY'|'ANOMALY', triggerKey, text }`) covering all 5 biomes, 5 bosses, 6 synergies, and 4 rift mysteries.
- `ANOMALY_EVENTS`: Frozen array of **8 deterministic Sector Anomaly Dilemmas** offered every 2 non-boss waves (`wave % 3 === 2` or after wave 4) with `{ id, title, speaker, transmission, choices: [ { id, label, effectSummary, riskTag, apply(sim, eventsOut) }, { ... } ] }` (always 2 distinct high-stakes tactical choices, e.g., Gain +2 Rerolls & +1500 Score vs Spawn Extra Elite next wave; Restore +2 Hull vs Gain +25% permanent damage + Void Pact; Purge Banished Pool & Gain Overclock Charge vs Gain +1 Max Hull & +100% Chrono!).
- `getTransmissionForEvent(event, sim)` -> `{ speaker, title, text, accent, ttlTicks }` or `null` (generates punchy 1-line English comms for biome entry, boss arrival, boss phase transitions, synergy awakenings, anomaly triggers, and loop ascensions!).
- `rollAnomalyEvent(prng, waveNum, seenIds)` -> deterministic Anomaly definition.
- `checkLoreUnlocks(sim, events)` -> array of newly unlocked `loreId` strings.

#### `src/engine/upgrades.js` (OVERHAULED — 3-TIER ZERO-`x/x` SYSTEM)
Keep existing helper exports (`UPGRADE_CATALOG`, `getUpgradeById`, `getUpgradeStacks`, `getDashCooldownTicks`, `getPlayerDamageMultiplier`, `getChronoGainMultiplier`, `getChronoDrainMultiplier`, `getGrazingNovaThreshold`, `syncPlayerDrones`, `rollUpgradeChoices`, `applyUpgrade`) AND expand cleanly:
- **`UPGRADE_CATALOG` (18 Tier-1 Modules)** — keeps ALL 8 original IDs (`forked_plasma`, `gravity_tether`, `chrono_leech`, `grazing_nova`, `ricochet_prism`, `overdrive_drones`, `phase_capacitor`, `hull_nanites`) + **10 new modules** (`void_anchor`, `arc_conduit`, `kinetic_thruster`, `reactive_plating`, `singularity_lance`, `temporal_echo`, `plasma_capacitor`, `magnetic_harvester`, `quantum_crit`, `aegis_shroud`) with `rarity: 'COMMON' | 'RARE' | 'EPIC'`, `tier: 1`, `maxStacks` (`2..5`), `synergyHint`.
- **`SYNERGY_CATALOG` (6 Tier-2 Overclock Evolutions)** — unlocked ONLY when both `requires: [modA, modB]` are at `maxStacks` and the synergy is not yet owned (`tier: 2`, `maxStacks: 1`):
  1. `syn_prism_annihilator` (`forked_plasma` + `ricochet_prism`) — Triple piercing prism beams + split on wall bounce!
  2. `syn_horizon_cannon` (`gravity_tether` + `void_anchor`) — Launches micro-singularity bolts that pull enemies & detonate!
  3. `syn_temporal_supernova` (`chrono_leech` + `grazing_nova`) — Grazing Nova freezes enemy bullets into homing shards + instant Chrono refill!
  4. `syn_swarm_matrix` (`overdrive_drones` + `arc_conduit`) — 4 chained lightning drones arcing between nearby enemies!
  5. `syn_blink_singularity` (`phase_capacitor` + `kinetic_thruster`) — Phase-Dash teleports with explosive gravity implosion at origin & destination!
  6. `syn_immortal_chassis` (`hull_nanites` + `reactive_plating`) — Regenerating Aegis barrier every wave + burst-clear on damage!
- **`ASCENSION_CATALOG` (5 Tier-3 Infinite Ascensions, `tier: 3`, `maxStacks: Infinity`)**:
  - `asc_hyper_offense` (+15% weapon damage & +8% fire cadence, stacks infinitely)
  - `asc_singularity_score` (+30% score multiplier & +15% shard value, stacks infinitely)
  - `asc_chrono_mastery` (+20% Chrono capacity & +18% graze radius, stacks infinitely)
  - `asc_aegis_surge` (Full heal + +1 Aegis shield charge + +10% speed, stacks infinitely)
  - `asc_quantum_overclock` (+12% crit chance & +35% crit multiplier, stacks infinitely)
- **`PACT_CATALOG` (4 Risk/Reward Void Pacts, `tier: 4`, `maxStacks: 1`, offered as rare wildcard slot on wave 4+)**:
  - `pact_glass_cannon` (+65% damage, -1 Max Hull [min 1], +25% Score)
  - `pact_singularity_greed` (+55% Score & Shards, +18% Enemy Bullet Speed)
  - `pact_chrono_overburn` (Chrono time scale drops to 0.22× & +40% DMG during Chrono, +35% Chrono Drain)
  - `pact_apex_hunter` (+50% Boss & Elite damage, +1 Elite affix spawn per wave)
- **`rollUpgradeChoices(prng, ownedCounts = {}, count = 3, options = {})`** where `options = { banishedIds = [], wave = 1, activeSynergies = [], activePacts = [], ascensions = {} }`:
  - **INVARIANT**: NEVER returns ANY Tier-1 module where `(ownedCounts[id] || 0) >= maxStacks`!
  - **INVARIANT**: NEVER returns any `banishedIds` module!
  - Priority: (1) Any newly unlocked unowned **Tier-2 Synergy** gets guaranteed slot #0; (2) Remaining slots draw from unmaxed non-banished **Tier-1 Modules** (rarity-weighted) + occasional unowned **Tier-4 Void Pact** (wave >= 4); (3) Whenever eligible Tier-1 + Tier-2 < `count`, seamlessly fills remaining slots with **Tier-3 Infinite Ascensions** (always genuinely stackable with visible `ASC +N` badge and real stat scaling!).
- **`applyUpgrade(player, upgradeId)`**: Handles ALL 4 tiers cleanly (Tier-1, Tier-2 Synergy -> `player.synergies`, Tier-3 Ascension -> `player.ascensions[id] = prev + 1` uncapped!, Tier-4 Pact -> `player.pacts`). Also export `getAvailableSynergies(ownedCounts, activeSynergies)`, `getPlayerFireRateMultiplier(player)`, `getPlayerSpeedMultiplier(player)`, `getPlayerScoreMultiplier(player)`, `getPlayerCritStats(player)`, `getPlayerGrazeRadius(player)`.

---

### V2-SA2: 5 Distinct Bosses, 8 Enemy Archetypes, Biomes/Anomalies & Simulation V2
**Owned files**: `src/engine/entities.js`, `src/engine/waves.js`, `src/engine/boss.js`, `src/engine/simulation.js`

- **`entities.js`**:
  - Support **8 enemy archetypes**: `swarm`, `sniper`, `weaver`, `fractal`, `juggernaut` + **`lancer`** (telegraphed high-speed charge dash), **`prism`** (splits incoming/outgoing shots into angular prisms), **`leech`** (emits slowing/tether ring).
  - Support **Elite Affixes** (`enemy.eliteAffix`: `null | 'PHANTOM' | 'VOLATILE' | 'GRAV_BOUND' | 'OVERCHARGED'`) with distinct HP/score scaling & visual tags.
  - Support **Biome Hazards** (`sim.hazards` array: `{ id, kind: 'solar_flare'|'phase_rift'|'temporal_drift', x, y, angle, radius, width, state: 'telegraph'|'active', timer, maxTimer }`).
  - Expand `createPlayer`: add `synergies: []`, `pacts: []`, `ascensions: {}`, `aegisShield: 0`, `critHits: 0`, `rerolls: 2`, `banishes: 2`, `banishedIds: []`.
- **`boss.js`**:
  - Implement **5 radically distinct 3-phase Bosses** keyed by `biome.bossId` (scaling into Ascended Loop II+ variants!):
    1. `architect` — **THE SINGULARITY ARCHITECT**: orbital shield pylons + counter-rotating spirals + gravity wells.
    2. `helios` — **HELIOS VORTEX**: rotating solar flare laser crosses + expanding corona bullet rings + radial embers.
    3. `chronos` — **CHRONOS WEAVER**: periodic phase-blinks between 4 arena nodes + mirage clone crossfire + expanding time-ripple rings.
    4. `leviathan` — **FRACTAL LEVIATHAN**: armored serpentine core with 4 destructible fractal segment nodes + prism-splitting bullet fans.
    5. `sovereign` — **THE NULL SOVEREIGN**: twin orbiting binary gravity singularities + collapsing void rings + sweeping lance beams + multi-pattern apex curtains.
  - Maintain backward compatibility: Wave 3 STILL spawns `THE SINGULARITY ARCHITECT` with destructible `pylons` and phases `1 -> 2 -> 3` so existing boss tests keep passing!
- **`waves.js`**:
  - Uses `getBiomeForWave(waveNum)` and `rollSectorMutator(sim.prng, waveNum, loopCount)`!
  - Eliminates the Wave 10 flat ceiling: waves scale continuously across Loops I, II, III+ with new enemies (`lancer`, `prism`, `leech`), Elite affixes, Sector Mutators, and Biome Hazards!
- **`simulation.js`**:
  - Keep ALL existing exports (`createSimulation`, `stepSimulation`, `chooseUpgrade`, `getSimulationSummary`) and ADD:
    - `rerollUpgradeDraft(sim, eventsOut = [])` -> consumes 1 reroll, deterministically re-rolls `sim.pendingUpgrades` excluding previous offer when possible, emits `'upgrade_reroll'`.
    - `banishUpgradeChoice(sim, choiceIndex, eventsOut = [])` -> consumes 1 banish, adds `pendingUpgrades[choiceIndex].id` to `player.banishedIds`, replaces that card deterministically, emits `'upgrade_banish'`.
    - `chooseAnomaly(sim, choiceIndex, eventsOut = [])` -> resolves `sim.status === 'anomaly_event'` (applies deterministic risk/reward dilemma, transitions to `'upgrade_draft'` or next wave, emits `'anomaly_resolve'`).
  - Wire ALL 18 modules + 6 Overclock Synergies + 5 Infinite Ascensions + 4 Void Pacts into real combat math!
  - Emit non-blocking `'transmission'` events (`{ type: 'transmission', speaker, title, text, accent }`) and `'lore_unlock'` events (`{ type: 'lore_unlock', id, title }`) cleanly via `narrative.js`!
  - `sim.status` can be: `'playing' | 'upgrade_draft' | 'anomaly_event' | 'game_over'`.
  - Keep `sim.biome`, `sim.biomeIndex`, `sim.loopCount`, `sim.activeMutator`, `sim.hazards`, `sim.pendingAnomaly`, `sim.lastTransmission`, `sim.unlockedLoreIds`, `sim.draftHistory` (array of `{ tick, kind, index }` supporting `PICK`, `REROLL`, `BANISH`, `ANOMALY`).

---

### V2-SA3: 60 Hz Deterministic Tryhard AI Pilot, AR2 Replay Codec & Codex Storage
**Owned files**: `src/engine/aiPilot.js`, `src/engine/replay.js`, `src/engine/storage.js`

- **`src/engine/aiPilot.js` (NEW — 100 % Deterministic 60 Hz Reflex Pilot + Strategic Heuristics)**:
  - Exports:
    - `createAIPilot({ posture = 'AGGRESSIVE', personality = 'TRYHARD' } = {})`
    - `computeAIInput(sim, pilot)` -> `{ buttons, aimByte, aimAngle, telemetry: { dangerLevel, targetId, targetKind, desiredPosture, grazeOpportunity, threatVecX, threatVecY, lookaheadPoints } }`
      - Pure deterministic 60 Hz steering: evaluates 16 candidate movement directions (8 cardinal/diagonal + 8 fine angles) + stay using potential-field scoring over bullets (0.4s forward projection!), lasers (telegraph & active!), biome hazards, enemies/boss contact, gravity well pull, and arena walls!
      - Intentionally **edge-grazes** when `posture === 'GRAZE_FARM'` or Chrono < 65% and safe margin exists!
      - Predictive lead-aim targeting prioritizing: Boss Pylons -> Snipers -> Leeches -> Weavers -> Prisms -> Boss Core -> nearest threat!
      - Triggers **Phase-Dash** cleanly to escape trapped high-danger corners or dash through bullet curtains using i-frames!
      - Triggers **Chrono-Shift** strategically during high bullet density (`dangerLevel > 0.65`) or `BOSS_BURST`!
    - `decideAIDraftAction(sim, pilot)` -> `{ kind: 'pick'|'reroll'|'banish'|'anomaly', index: 0..2, reason: string }`
      - Smart buildcrafter: ALWAYS prioritizes Tier-2 Overclock Synergies, actively completes synergy pairs, uses Banish on low-fit cards, uses Reroll if no strong fit, picks Hull/Aegis when HP low, chooses synergistic Void Pacts in `AGGRESSIVE`/`GRAZE_FARM`!
    - `setAIPosture(pilot, posture, reason?)` -> updates active posture (`AGGRESSIVE`, `GRAZE_FARM`, `SURVIVE`, `BOSS_BURST`) cleanly.
    - `generateLiveCommentary(events, sim, pilot)` -> short punchy English broadcast callout when exciting moments occur (boss phase, synergy awakened, clutch graze nova, loop ascension, anomaly pact!).
- **`src/engine/replay.js`**:
  - Upgrade to **`AR2.` binary RLE format** recording full `draftActions` (`{ tick, kind: 0=PICK|1=REROLL|2=BANISH|3=ANOMALY, index }`) PLUS backward-compatible decoding of `AR1.` codes!
  - Keep ALL existing exports (`quantizeAngleToByte`, `dequantizeByteToAngle`, `packInput`, `unpackInput`, `ReplayRecorder`, `ReplayPlayer`, `encodeReplay`, `decodeReplay`, `verifyReplay`, `stepReplayTick`, `MAX_REPLAY_CODE_CHARS`) AND add `recordDraftAction(tick, kind, index)` on `ReplayRecorder` (`recordUpgrade(tick, idx)` delegates to `kind = PICK` for full backward compatibility!).
  - `verifyReplay(code, engineFns, expectedHash = null)` supports optional `rerollUpgradeDraft`, `banishUpgradeChoice`, `chooseAnomaly` in `engineFns` (gracefully compatible with existing 3-fn calls!).
- **`src/engine/storage.js`**:
  - Keep ALL existing exports AND add `loadLoreCodex(storage)` / `saveLoreCodex(storage, idsArray)` (`STORAGE_KEYS.LORE_CODEX = 'aether_rift_codex_v2'`) + `DEFAULT_SETTINGS.agentMode = false`, `DEFAULT_SETTINGS.aiOverlay = true`.

---

### V2-SA4: Biome Renderer, 5 Boss Visuals, 8 Enemies, Synergy FX & AI Mind HUD
**Owned files**: `src/render/spacetimeGrid.js`, `src/render/particles.js`, `src/render/hudCanvas.js`, `src/render/renderer.js`

- **`spacetimeGrid.js`**: Biome-reactive palettes & distortion effects (cyan grid in Accretion Rim, solar plasma amber in Solar Corona, geometric emerald hex-grid tint in Quantum Lattice, ice-violet crystalline grid in Cryo Nebula, obsidian-magenta double-singularity warp in Void Singularity!).
- **`renderer.js`**:
  - Distinct crisp silhouettes for all **8 enemies** (adding `lancer` sleek dart + charge trail, `prism` rotating crystalline diamond, `leech` dark-violet ring-emitter + drain tether) + glowing **Elite Affix rings/crowns**!
  - Distinct visual designs for all **5 Bosses** (`architect` astrolabe + pylons, `helios` blazing corona sun + cross-lances, `chronos` hourglass fractal + mirage clones, `leviathan` segmented crystal hydra, `sovereign` twin orbiting black-hole halo + void crown)!
  - Render **Biome Hazards** (`solar_flare` warning bands + blinding sweep, `phase_rift` glowing teleport fissures, `temporal_drift` shimmering slow-mo frost bubbles)!
  - Render **Synergy visual evolutions** on player ship & shots (e.g., prism trail, horizon mini-singularities, 4 lightning-chained drones)!
  - Render optional **AI Mind Overlay** (`options.aiTelemetry`): translucent danger gauge ring, subtle target-lock reticle on `targetId`, steering vector arrow, and active posture pill!
- **`hudCanvas.js`**:
  - Show Biome Name + Loop badge (`LOOP II · SOLAR CORONA`), Active Sector Mutator pill, Boss specific name (`HELIOS VORTEX`, `CHRONOS WEAVER`, etc.), non-blocking **Comms Transmission Strip** (speaker badge + punchy line), and updated wide `F3` telemetry panel!
- **`particles.js`**: Handle new events (`upgrade_reroll`, `upgrade_banish`, `anomaly_resolve`, `lore_unlock`, `synergy_unlock`, `biome_shift`, `boss_blink`).

---

### V2-SA5: Procedural Web Audio V2 + `MediaStreamDestination` Broadcast Tap
**Owned files**: `src/audio/synth.js`

- Keep ALL existing exports on `createAudioEngine()` AND add:
  - **`getMediaStream()`**: Returns a `MediaStream` from an internal `ctx.createMediaStreamDestination()` tapped directly after the master `DynamicsCompressorNode` — enabling **zero-driver headless Chrome + `ffmpeg` live YouTube/Twitch streaming with crystal-clear synced 48 kHz stereo audio!** (Safely returns `null` when headless/no `AudioContext`).
  - Biome-adaptive drone harmonics (5 distinct tonal roots matching the 5 biomes!) + Boss intensity harmonics!
  - New procedural SFX: `synergy_unlock` (epic ascending harmonic chord!), `upgrade_reroll` (digital shuffle), `upgrade_banish` (void shatter), `anomaly_resolve` (mystic resonant pulse), `biome_shift` (deep cosmic swell), `solar_flare` (plasma roar).

---

### V2-SA6: UI V2, Broadcast Studio (`?broadcast=1&agent=1`), Lore Codex, Anomaly Modal & Draft Reroll/Banish
**Owned files**: `index.html`, `styles/main.css`, `src/input/controller.js`, `src/app.js`, `sw.js`

- **URL Params & Broadcast Studio Mode**:
  - `?broadcast=1` activates **16:9 Broadcast Studio Layout** (optimized for `1920×1080` and `1280×720` OBS Browser Source & headless Chrome capture):
    - Main Arena Stage (left/center) + sleek **AI Broadcast Sidebar** (right panel: Pilot Status & Posture badge `AGGRESSIVE/GRAZE_FARM/SURVIVE/BOSS_BURST`, Danger Bar, Active Biome & Mutator, **Live Build Tree** [Modules + Glowing Synergies + Void Pacts + Ascensions], **Live AI Strategic Feed / Commentary**, **Live YouTube & Twitch Viewer Vote Widget** (`!1 !2 !3 !reroll !aggro !graze`), and **Session Marathon Stats** [Run #, Best Wave, Best Score, Live `AR2.` Hash]!).
    - Auto-starts in AI Pilot mode (`?agent=1` implied by `?broadcast=1`), auto-restarts 7 seconds after Game Over so streams run 24/7 uninterrupted!
    - Connects optionally to local broadcast bridge (`?bridge=ws://127.0.0.1:8795` or `http://127.0.0.1:8795`) for **real-time Brain 2 LLM strategic decisions, YouTube/Twitch live chat votes, and headless MediaRecorder video+audio streaming!**
    - Gracefully runs 100 % standalone on GitHub Pages even with NO local bridge connected (using Brain 1 + autonomous heuristic Brain 2!).
- **Interactive Game UI Upgrades**:
  - **Upgrade Draft Modal (`#dialog-upgrade`)**: Displays Rarity badge (`COMMON`/`RARE`/`EPIC`/`OVERCLOCK SYNERGY`/`ASCENSION`/`VOID PACT`), accurate stacks (never dead `x/x`!), **Reroll (`R`)** button with remaining count, and per-card **Banish (`B`)** action with remaining count!
  - **Sector Anomaly Modal (`#dialog-anomaly`)**: Clean native `<dialog>` presenting the transmission, lore flavor, and 2 risk/reward tactical choice cards (with keyboard `1`/`2` shortcuts)!
  - **Rift Lore Codex Modal (`#dialog-codex`)**: Accessible native `<dialog>` showing unlocked/locked count (`X / 20`) and categorized lore dossiers (Sectors, Bosses, Synergies, Rift Mysteries)!
  - **AI Autopilot Toggle** on Start Screen & HUD (`Human Pilot` vs `AI Dual-Brain Pilot` + Posture selector) so ANY visitor on `https://usernamap.github.io/aether-rift/` can play OR watch the Tryhard AI play live!
  - **Strict Modern Web Guidance Compliance** (native `<dialog>`, no `role="dialog"`/`aria-modal`, `overscroll-behavior: contain`, `textContent`-only zero `innerHTML`, `sw.js` bumped to `aether-rift-v5` with `cache: 'reload'` and all new modules in `CORE_ASSETS`!).
  - Expand `window.__AETHER_RIFT__` with `{ setAIPilot(bool), setAIPosture(p), getAITelemetry(), getBroadcastSnapshot(), pushExternalDecision(action), pushChatOverlay(msg), startBroadcastCapture(wsUrl), getAudioStream() }`.

---

### V2-SA7: Multi-Platform Broadcast Studio Runner (YouTube + Twitch RTMP & Live Chat + Dual-Brain LLM Bridge)
**Owned files**: `broadcast/ffmpeg_pipeline.mjs`, `broadcast/youtube_chat.mjs`, `broadcast/twitch_chat.mjs`, `broadcast/agent_brain.mjs`, `broadcast/stream_server.mjs`, `broadcast/setup_auth.sh`, `broadcast/.env.example`, `broadcast/README.md`, `scripts/verify_build.mjs`, `package.json`, `README.md`

- **Zero External npm Dependencies** (100 % Node.js 24 built-ins + system `/opt/homebrew/bin/ffmpeg` + `/Applications/Google Chrome.app` CDP!):
- **`broadcast/ffmpeg_pipeline.mjs`**:
  - Builds & spawns `ffmpeg` pipelines reading WebM/VP8+Opus (or raw frames+PCM) on `stdin` and outputting:
    - `local`: H.264 (`libx264` or macOS hardware `h264_videotoolbox` fallback!) + AAC 48 kHz stereo `1280×720@60` or `1920×1080@60` MP4 file (`-movflags +faststart`).
    - `youtube`: FLV over RTMP `rtmp://a.rtmp.youtube.com/live2/<KEY>` (optional RTMPS `rtmps://a.rtmps.youtube.com/live2/<KEY>`, 2s keyframe interval `-g 120`, 4500–6000 kbps CBR, AAC 128k 48 kHz — exact YouTube Live ingest spec!).
    - `twitch`: FLV over RTMP `rtmp://live.twitch.tv/app/<KEY>` (exact Twitch ingest spec!).
    - `dual`: Single encode + `ffmpeg` **`-f tee`** muxer pushing simultaneously to **YouTube Live AND Twitch Live** with zero double-CPU encoding cost!
  - Masks stream keys in ALL logs (`<REDACTED>`) — strict `INV-SEC`!
- **`broadcast/youtube_chat.mjs`**:
  - Zero-dependency YouTube Data API v3 OAuth2 client (`refresh_token` → `access_token`, discover active `liveBroadcast` → `liveChatId`, poll `liveChatMessages` honoring `pollingIntervalMillis`, parse viewer vote commands `!1`/`!2`/`!3`/`!reroll`/`!banish 1..3`/`!aggro`/`!graze`/`!survive`/`!boss`, and post AI commentary replies rate-limited!).
  - Includes OAuth helper command (`node broadcast/youtube_chat.mjs --auth`) for guided Google OAuth consent flow when the user has a Google Cloud OAuth client ID/secret!
- **`broadcast/twitch_chat.mjs`**:
  - Zero-dependency Twitch IRC client over native Node 24 `WebSocket` (`wss://irc-ws.chat.twitch.tv:443`) with `PING`/`PONG` keepalive, `PRIVMSG` parser for viewer votes (`!1`, `!2`, `!3`, `!reroll`, `!aggro`, `!graze`, `!survive`, `!boss`), and rate-limited AI chat replies!
- **`broadcast/agent_brain.mjs`**:
  - Strategic LLM Brain adapter supporting `--brain heuristic` (0 quota, instant), `--brain codex` (our winning bare-metal persistent `codex app-server --listen stdio://` with file-drained `stderr`!), or `--brain ollama` (`http://127.0.0.1:11434/api/generate`), taking game snapshots + viewer vote tallies and returning structured tactical decisions (`action`, `posture`, `commentary`) with hard 3.5s timeout fallback to heuristic so the live stream NEVER freezes!
- **`broadcast/stream_server.mjs`**:
  - Unified CLI entrypoint:
    `node broadcast/stream_server.mjs --target local|youtube|twitch|dual [--duration 20] [--out capture.mp4] [--brain heuristic|codex|ollama] [--resolution 1280x720] [--url https://usernamap.github.io/aether-rift/]`
  - Serves local `dist/` over loopback HTTP (or opens live URL), exposes an RFC6455 native WebSocket bridge (zero `ws` npm dep!) for:
    1. Receiving `MediaRecorder` live WebM (Canvas 60fps + Web Audio Synth 48 kHz!) chunks from headless/headed Chrome and piping them straight into `ffmpeg.stdin`!
    2. Pushing Brain 2 LLM decisions + YouTube/Twitch live chat messages & vote tallies to the `?broadcast=1` HUD!
  - Launches `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` cleanly with `--autoplay-policy=no-user-gesture-required` (so Web Audio unlocks automatically in headless broadcast mode!) and clean teardown on SIGINT / duration completion!
- **`broadcast/setup_auth.sh` & `broadcast/.env.example`**:
  - Creates `~/.config/aether-rift/stream.env` with strict `chmod 600` (`chmod 700` on dir) containing clear commented placeholders for `YOUTUBE_STREAM_KEY`, `TWITCH_STREAM_KEY`, `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`, `TWITCH_BOT_USERNAME`, `TWITCH_OAUTH_TOKEN`, `TWITCH_CHANNEL`.
- **`scripts/verify_build.mjs`**: Update to verify all new `src/engine/*` modules (`biomes.js`, `narrative.js`, `aiPilot.js`) for determinism & include them in `dist/`, and syntax-check `broadcast/*.mjs` too!

---

### V2-SA8: Exhaustive V2 Automated Test Suite
**Owned files**: `tests/physics_and_prng.test.mjs`, `tests/simulation_and_boss.test.mjs`, `tests/replay_determinism.test.mjs`, `tests/stress_performance.test.mjs`, `tests/v2_endurance_and_broadcast.test.mjs`

- Keep ALL existing 33 tests passing AND add comprehensive V2 suites in `tests/v2_endurance_and_broadcast.test.mjs`:
  1. **50-Wave Zero-`x/x`-Bug Endurance Test**: Drives the 60 Hz AI Pilot + `decideAIDraftAction` through **50+ sequential upgrade drafts** and proves: (a) ZERO maxed Tier-1 card (`owned >= maxStacks`) is EVER offered, (b) Overclock Synergies unlock & apply cleanly, (c) Tier-3 Infinite Ascensions genuinely scale stats beyond wave 25+, (d) Reroll and Banish work deterministically!
  2. **5 Distinct Biomes & 5 Distinct Bosses Test**: Verifies Waves 3, 6, 9, 12, 15 spawn all 5 unique bosses (`architect`, `helios`, `chronos`, `leviathan`, `sovereign`) with distinct phase transitions & Loop II escalation on Wave 16+!
  3. **60 Hz AI Pilot Live Combat Test**: Runs `createAIPilot` + `computeAIInput` against live waves (including Wave 3 Boss!) and asserts the AI actively dodges, shoots, kills enemies, grazes, survives multiple waves, and produces a **100 % bit-exact verifiable `AR2.` replay** (`liveHash === verified.finalHash`)!
  4. **Narrative, Anomaly & Lore Codex Test**: Verifies transmissions, Anomaly risk/reward choices, and persistent Lore Codex unlocks.
  5. **Broadcast Chat & FFmpeg Builder Unit Tests**: Tests YouTube/Twitch chat command parsing (`!1`, `!2`, `!3`, `!reroll`, `!aggro`, `!graze`, `!survive`, `!boss`), vote aggregation, secret masking in `ffmpeg` args, dual-RTMP `tee` arg generation, and `AR1.` backward compatibility with `AR2.` decoder!
