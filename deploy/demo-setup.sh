#!/usr/bin/env bash
# One-time: make demo.sport101.ae, a second copy of the app with its own database and settings.
#   cd ~/rugby-match-centre && sudo bash deploy/demo-setup.sh
# - copies today's database (with all the demo data) to demo/data/
# - writes .env.demo: its own admin key, email off (log only), no Match Comms
# - starts the demo copy; Caddy serves it at demo.sport101.ae (needs the DNS A record)
# Run it BEFORE cleaning the live site, so the demo keeps today's data. Safe to run again: it never
# overwrites an existing demo database (delete demo/data/match-centre.db first to copy again).
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" = 0 ] || { echo "Run with sudo." >&2; exit 1; }
[ -f .env ] || { echo "No .env here: wrong folder?" >&2; exit 1; }
mkdir -p demo/data demo/backups

if [ -f demo/data/match-centre.db ]; then
  echo "demo/data/match-centre.db exists already: kept."
else
  # A consistent copy of the live database, made inside the running app container.
  docker compose exec -T app node --disable-warning=ExperimentalWarning -e "
    const { DatabaseSync } = require('node:sqlite');
    new DatabaseSync(process.env.DB_FILE ?? 'data/match-centre.db').exec(\"VACUUM INTO 'backups/demo-seed.db'\");"
  mv backups/demo-seed.db demo/data/match-centre.db
  cp demo/data/match-centre.db demo/backups/demo-seed.db   # kept: the demo can be reset to this copy
  echo "Copied today's database to the demo."
fi

if [ -f .env.demo ]; then
  echo ".env.demo exists already: kept."
else
  KEY=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 32)
  # Only these settings come over from .env: no email account, no Match Comms keys.
  grep -E '^(DISPLAY_TZ|SITE_NAME)=' .env > .env.demo || true
  {
    echo "DOMAIN=demo.sport101.ae"
    echo "PUBLIC_URL=https://demo.sport101.ae"
    echo "ADMIN_KEY=$KEY"
    echo "MAIL_MODE=log"
  } >> .env.demo
  chmod 600 .env.demo
  echo "Made .env.demo with its own admin key (see it with: sudo grep ADMIN_KEY .env.demo)."
fi

docker compose --profile demo up -d --build demo
docker compose up -d --force-recreate caddy
echo
echo "Demo copy running. Open https://demo.sport101.ae once the DNS record for demo points to this server."
