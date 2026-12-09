#!/usr/bin/env bash
# First-time setup on a fresh Ubuntu server. Run from the project folder:
#   sudo bash deploy/install.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker…"
  apt-get update -y
  apt-get install -y docker.io openssl
  systemctl enable --now docker
fi
# Compose: the package name differs between Ubuntu releases; fall back to the official binary.
if ! docker compose version >/dev/null 2>&1; then
  apt-get install -y docker-compose-v2 2>/dev/null || apt-get install -y docker-compose-plugin 2>/dev/null || {
    ARCH=$(uname -m); [ "$ARCH" = "arm64" ] && ARCH=aarch64
    mkdir -p /usr/local/lib/docker/cli-plugins
    curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-$ARCH" -o /usr/local/lib/docker/cli-plugins/docker-compose
    chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
  }
fi
docker compose version

if [ ! -f .env ]; then
  read -rp "Web address for the site [app.sport101.ae]: " DOMAIN
  DOMAIN=${DOMAIN:-app.sport101.ae}
  KEY=$(openssl rand -base64 30 | tr -dc 'A-Za-z0-9' | cut -c1-32)
  cat > .env <<ENV
DOMAIN=$DOMAIN
ADMIN_KEY=$KEY
SITE_NAME=UAE Rugby Match Centre
DISPLAY_TZ=Asia/Dubai
ENV
  chmod 600 .env
  echo
  echo "=============================================================="
  echo " Your admin key (save it in a password manager now):"
  echo "   $KEY"
  echo " You can see it again later with:  sudo grep ADMIN_KEY .env"
  echo "=============================================================="
  echo
fi

mkdir -p data backups
docker compose up -d --build
sleep 5
docker compose ps
echo
echo "Done. Open https://$(grep ^DOMAIN= .env | cut -d= -f2) (the certificate can take a minute on first start)."
