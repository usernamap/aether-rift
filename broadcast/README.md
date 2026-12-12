# AETHER RIFT v2.0 — Multi-Platform Live Broadcast Studio

Zero-dependency Node.js 24 broadcast runner for streaming the 60 Hz Dual-Brain AI Pilot live to **YouTube Live**, **Twitch**, **simultaneous Dual Simulcast** (single H.264+AAC encode via FFmpeg `-f tee`), or local **MP4** preview captures — complete with cross-platform interactive viewer voting (`!1`, `!2`, `!3`, `!reroll`, `!banish 1..3`, `!aggro`, `!graze`, `!survive`, `!boss`).

---

## Architecture

```text
+-------------------------------------------------------------------+
|  Headless Chrome (?broadcast=1&agent=1&capture=1)                 |
|  - 60 Hz Canvas 2D + Biome Spacetime Grid + AI Mind Overlay       |
|  - Procedural Web Audio Synth tapped via MediaStreamDestination   |
|  - MediaRecorder (WebM VP8/Opus) ──> ws://127.0.0.1:8795/media    |
|  - HUD & Dual-Brain Telemetry   <──> ws://127.0.0.1:8795/control  |
+-------------------------------------------------------------------+
                         |                             ^
                         v                             |
         +------------------------------+   +-----------------------+
         |  ffmpeg_pipeline.mjs         |   |  agent_brain.mjs      |
         |  Single H.264+AAC 48kHz enc  |   |  Brain 2 Strategist   |
         |  - local  -> faststart MP4   |   |  heuristic | codex |  |
         |  - youtube-> RTMPS FLV       |   |  ollama (3.5s guard)  |
         |  - twitch -> RTMP FLV        |   +-----------------------+
         |  - dual   -> -f tee simulcast|              ^
         +------------------------------+              |
                                          +-------------------------+
                                          |  Vote Aggregator        |
                                          |  youtube_chat.mjs (v3)  |
                                          |  twitch_chat.mjs (WSS)  |
                                          +-------------------------+
```

---

## Prerequisites

- **Node.js 24+** (uses built-in `fetch`, `WebSocket`, `http`, `crypto` — zero `npm install`)
- **FFmpeg** (`/opt/homebrew/bin/ffmpeg` on macOS Apple Silicon)
- **Google Chrome** (`/Applications/Google Chrome.app`) — or **OBS Studio** when using `--no-chrome`

---

## Quickstart

### 1. Build the production bundle (`dist/`)
```bash
npm run build
```

### 2. Run a 15-second local MP4 preview test (zero credentials needed)
```bash
npm run broadcast:test
# Produces /tmp/aether-rift-preview.mp4 (H.264 yuv420p + AAC 48 kHz +faststart)
```

### 3. Configure live credentials securely (`0600`)
```bash
npm run auth:setup
```
This creates `~/.config/aether-rift/stream.env` with `chmod 0600` (and `~/.config/aether-rift` at `0700`) without overwriting existing keys. Add your keys:

| Variable | Purpose |
| --- | --- |
| `YOUTUBE_STREAM_KEY` | YouTube Studio -> Go Live -> Stream key |
| `TWITCH_STREAM_KEY` | Twitch Creator Dashboard -> Settings -> Stream -> Primary Stream key |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` | Google Cloud Desktop OAuth2 app (for live chat polling & replies) |
| `YOUTUBE_REFRESH_TOKEN` | Generated automatically via `node broadcast/youtube_chat.mjs --auth` |
| `TWITCH_BOT_USERNAME` / `TWITCH_OAUTH_TOKEN` / `TWITCH_CHANNEL` | Twitch IRC bot credentials (`oauth:...` with `chat:read` + `chat:edit`) |

To generate `YOUTUBE_REFRESH_TOKEN` interactively over loopback:
```bash
node broadcast/youtube_chat.mjs --auth
```

### 4. Go Live
```bash
# YouTube Live (RTMPS 1280x720@60 CBR 4500k, 2s keyframe, AAC 48kHz 128k)
npm run broadcast:youtube

# Twitch Live (RTMP 1280x720@60 CBR 4500k, 2s keyframe, AAC 48kHz 128k)
npm run broadcast:twitch

# Dual Simulcast (ONE H.264+AAC encode piped to YouTube + Twitch via -f tee)
npm run broadcast:dual

# 1080p60 with Codex bare-metal strategic LLM Brain 2
node broadcast/stream_server.mjs --target dual --resolution 1920x1080 --bitrate 6000k --brain codex
```

---

## OBS Browser Source Hybrid Mode (`--no-chrome`)

Prefer capturing in OBS while keeping the Dual-Brain LLM and YouTube/Twitch live chat voting active?

```bash
node broadcast/stream_server.mjs --no-chrome --brain codex
```
Then add an **OBS Browser Source** (`1920×1080`, 60 fps, control audio via OBS):
```text
http://127.0.0.1:8795/?broadcast=1&agent=1&bridge=ws://127.0.0.1:8795/control
```

---

## Viewer Live Chat Commands (YouTube + Twitch)

Viewers on both platforms vote in the same deduplicated poll (1 active draft vote + 1 active posture vote per viewer):

| Command | Effect |
| --- | --- |
| `!1`, `!2`, `!3` | Vote for Upgrade Draft card #1/#2/#3 or Sector Anomaly option #1/#2 |
| `!reroll` | Vote to spend a Reroll charge on the current draft |
| `!banish 1` .. `!banish 3` | Vote to permanently Banish a draft slot for the rest of the run |
| `!aggro` | Shift AI Pilot posture to `AGGRESSIVE` |
| `!graze` | Shift AI Pilot posture to `GRAZE_FARM` (Chrono & Nova scaling) |
| `!survive` | Shift AI Pilot posture to `SURVIVE` (maximum dodge clearance) |
| `!boss` | Shift AI Pilot posture to `BOSS_BURST` (Chrono burst vs bosses) |

---

## Strategic Brain 2 Modes

- **`--brain heuristic`** (default): Instant, zero-quota esports strategist combining viewer majority, Tier-2 Overclock Synergy completion, and low-HP survival overrides.
- **`--brain codex`**: Persistent bare-metal `codex app-server --listen stdio://` with stderr drained to a temp file (preventing the 64 KiB macOS pipe deadlock) and a hard `3500 ms` timeout fallback to heuristic so the stream never freezes.
- **`--brain ollama`**: Local `http://127.0.0.1:11434/api/generate` JSON inference with the same `3500 ms` automatic fallback.

---

## Secret Hygiene (`INV-SEC`)

- Credentials are read strictly from `~/.config/aether-rift/stream.env` (`0600`) or environment variables.
- `maskSecret()` and `redactFfmpegArgs()` replace all RTMP stream keys, OAuth tokens, and Bearer credentials with `<REDACTED>` before any log output or error trace.
