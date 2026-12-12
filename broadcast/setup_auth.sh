#!/usr/bin/env bash
# AETHER RIFT v2.0 — Secure Broadcast Credentials Bootstrap (INV-SEC / INV-POSIX-0600)
#
# Creates ~/.config/aether-rift (0700) and ~/.config/aether-rift/stream.env (0600)
# without ever overwriting existing non-empty keys or printing secret values.

set -euo pipefail

CONFIG_DIR="${HOME}/.config/aether-rift"
ENV_FILE="${CONFIG_DIR}/stream.env"

mkdir -p "${CONFIG_DIR}"
chmod 700 "${CONFIG_DIR}"

REQUIRED_KEYS=(
  "YOUTUBE_STREAM_KEY"
  "TWITCH_STREAM_KEY"
  "YOUTUBE_CLIENT_ID"
  "YOUTUBE_CLIENT_SECRET"
  "YOUTUBE_REFRESH_TOKEN"
  "YOUTUBE_BROADCAST_ID"
  "TWITCH_BOT_USERNAME"
  "TWITCH_OAUTH_TOKEN"
  "TWITCH_CHANNEL"
  "AETHER_BRAIN_MODE"
  "AETHER_CODEX_MODEL"
  "AETHER_OLLAMA_MODEL"
  "FFMPEG_PATH"
  "CHROME_PATH"
)

if [[ ! -f "${ENV_FILE}" ]]; then
  (
    umask 077
    cat > "${ENV_FILE}" <<'EOF'
# =============================================================================
# AETHER RIFT v2.0 — Multi-Platform Broadcast Studio Secrets (chmod 0600)
# NEVER commit this file or paste its contents into logs, issues, or chat.
# =============================================================================

# --- 1. RTMP Live Ingest Stream Keys -----------------------------------------
# YouTube Studio -> Go Live -> Stream Settings -> Stream key
YOUTUBE_STREAM_KEY=

# Twitch Creator Dashboard -> Settings -> Stream -> Primary Stream key
TWITCH_STREAM_KEY=

# --- 2. YouTube Data API v3 Live Chat OAuth2 (Optional for Chat Voting) ------
# Google Cloud Console -> APIs & Services -> Credentials -> OAuth Desktop App
# After setting CLIENT_ID and CLIENT_SECRET, run:
#   node broadcast/youtube_chat.mjs --auth
# to populate YOUTUBE_REFRESH_TOKEN automatically.
YOUTUBE_CLIENT_ID=
YOUTUBE_CLIENT_SECRET=
YOUTUBE_REFRESH_TOKEN=
# Optional: pin a specific YouTube broadcast ID (leave blank to auto-detect active live)
YOUTUBE_BROADCAST_ID=

# --- 3. Twitch IRC Live Chat Bot (Optional for Chat Voting) ------------------
# Generate an oauth:... token with chat:read + chat:edit scopes
TWITCH_BOT_USERNAME=
TWITCH_OAUTH_TOKEN=
# Target channel name without leading #
TWITCH_CHANNEL=

# --- 4. Dual-Brain LLM & Local Runtime Overrides -----------------------------
# heuristic (0 quota, instant) | codex (bare-metal codex app-server) | ollama
AETHER_BRAIN_MODE=heuristic
AETHER_CODEX_MODEL=gpt-6.2-sol
AETHER_OLLAMA_MODEL=llama3.2
FFMPEG_PATH=/opt/homebrew/bin/ffmpeg
CHROME_PATH=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome
EOF
  )
  chmod 600 "${ENV_FILE}"
  echo "[auth:setup] Created ${ENV_FILE} with strict permissions (0600)."
else
  chmod 600 "${ENV_FILE}"
  added=0
  for key in "${REQUIRED_KEYS[@]}"; do
    if ! grep -Eq "^[[:space:]]*(export[[:space:]]+)?${key}=" "${ENV_FILE}"; then
      printf '\n%s=\n' "${key}" >> "${ENV_FILE}"
      added=$((added + 1))
    fi
  done
  echo "[auth:setup] Verified existing ${ENV_FILE} (0600 preserved, existing keys untouched, ${added} missing key(s) appended)."
fi

echo ""
echo "=== Credential Status (values strictly redacted) ==="
for key in \
  YOUTUBE_STREAM_KEY \
  TWITCH_STREAM_KEY \
  YOUTUBE_CLIENT_ID \
  YOUTUBE_CLIENT_SECRET \
  YOUTUBE_REFRESH_TOKEN \
  TWITCH_BOT_USERNAME \
  TWITCH_OAUTH_TOKEN \
  TWITCH_CHANNEL; do
  val="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "${ENV_FILE}" | tail -n 1 | cut -d '=' -f 2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
  if [[ -n "${val}" ]]; then
    printf '  %-24s [SET]\n' "${key}"
  else
    printf '  %-24s [EMPTY]\n' "${key}"
  fi
done

echo ""
echo "Next steps:"
echo "  1. Edit ${ENV_FILE} and paste your YouTube / Twitch RTMP stream keys."
echo "  2. (Optional YouTube Chat) Set YOUTUBE_CLIENT_ID & YOUTUBE_CLIENT_SECRET, then run:"
echo "       node broadcast/youtube_chat.mjs --auth"
echo "  3. Verify locally (no keys required):"
echo "       npm run broadcast:test"
echo "  4. Go live:"
echo "       npm run broadcast:youtube   # YouTube Live only"
echo "       npm run broadcast:twitch    # Twitch Live only"
echo "       npm run broadcast:dual      # Single-encode YouTube + Twitch simulcast"
