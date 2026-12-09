#!/usr/bin/env bash
# After copying a new version of the project onto the server:
#   sudo bash deploy/update.sh
# Your data, backups and .env are kept.
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose run --rm app node --disable-warning=ExperimentalWarning src/backup.ts || true
# Voice comms runs only once deploy/voice-setup.sh has added its keys to .env.
if grep -q '^LIVEKIT_API_KEY=' .env 2>/dev/null; then PROFILE="--profile voice"; else PROFILE=""; fi
docker compose $PROFILE up -d --build
# Pick up any change to the web-address settings (Caddyfile).
docker compose up -d --force-recreate caddy
# The media server reads deploy/livekit.yaml when it starts: restart it so a changed file takes effect.
[ -n "$PROFILE" ] && docker compose $PROFILE restart livekit || true
docker compose ps
