#!/usr/bin/env bash
# One-off: switch on voice comms on the live server.
#   sudo bash deploy/voice-setup.sh
# Makes a random API key and secret for the media server and adds them to .env (never shown on screen),
# then starts the media server. Before the first match, open these ports in the AWS security group:
#   TCP 7881 and UDP 7882, from anywhere (0.0.0.0/0).
set -euo pipefail
cd "$(dirname "$0")/.."
if grep -q '^LIVEKIT_API_KEY=' .env; then echo "Voice is already set up in .env."; else
  DOMAIN=$(grep '^DOMAIN=' .env | cut -d= -f2)
  { echo "LIVEKIT_URL=wss://${DOMAIN}"; echo "LIVEKIT_API_KEY=API$(openssl rand -hex 6)"; echo "LIVEKIT_API_SECRET=$(openssl rand -base64 33 | tr -d '/+=' | cut -c1-40)"; } | tee -a .env > /dev/null
  echo "Voice keys added to .env."
fi
docker compose --profile voice up -d --build
docker compose up -d --force-recreate caddy
docker compose ps
