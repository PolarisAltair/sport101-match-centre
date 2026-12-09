#!/usr/bin/env bash
# One-time server setup for automatic deploys from GitHub (run as root):
#   ssh -i ~/.ssh/sport101-key.pem ubuntu@98.95.29.30 \
#     "sudo bash -s -- '$(cat ~/.ssh/sport101_deploy_key.pub)'" < deploy/setup-auto-deploy.sh
#
# What it sets up:
#   - user sport101-deploy: may log in with ONE key (the GitHub Actions key), may write only
#     to its own folder /home/sport101-deploy/incoming, and may run exactly one command as
#     root: /usr/local/sbin/sport101-release. It is NOT in the docker group.
#   - /usr/local/sbin/sport101-release: copies incoming/ into ~ubuntu/rugby-match-centre
#     (never data, backups, .env) and runs deploy/update.sh (backup, rebuild, restart).
# It does not touch claude-deploy, /opt/studsandstraps, edge-net or anything of Studs & Straps.
# Safe to run again (e.g. to replace the key).
set -euo pipefail
PUBKEY="${1:-}"
case "$PUBKEY" in ssh-ed25519\ *) ;; *) echo "Give the PUBLIC key (ssh-ed25519 ...) as the argument." >&2; exit 1;; esac
[ "$(id -u)" = 0 ] || { echo "Run with sudo." >&2; exit 1; }
LIVE=/home/ubuntu/rugby-match-centre
[ -f "$LIVE/docker-compose.yml" ] || { echo "No $LIVE/docker-compose.yml: wrong server?" >&2; exit 1; }

id sport101-deploy >/dev/null 2>&1 || useradd -m -s /bin/bash sport101-deploy
install -d -m 700 -o sport101-deploy -g sport101-deploy /home/sport101-deploy/.ssh
install -d -m 755 -o sport101-deploy -g sport101-deploy /home/sport101-deploy/incoming
# The key can only be used for the deploy (no port forwarding, no agent, no terminal).
printf 'no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty %s\n' "$PUBKEY" \
  > /home/sport101-deploy/.ssh/authorized_keys
chown sport101-deploy:sport101-deploy /home/sport101-deploy/.ssh/authorized_keys
chmod 600 /home/sport101-deploy/.ssh/authorized_keys

cat > /usr/local/sbin/sport101-release <<'RELEASE'
#!/usr/bin/env bash
# Called by GitHub Actions (as sport101-deploy, through sudo). Copies the uploaded code
# into the live folder and runs deploy/update.sh. Installed by deploy/setup-auto-deploy.sh.
set -euo pipefail
SRC=/home/sport101-deploy/incoming
LIVE=/home/ubuntu/rugby-match-centre
ALLOW_REMOVALS=no
[ "${1:-}" = "--allow-config-removals" ] && ALLOW_REMOVALS=yes
exec 9>/run/sport101-release.lock
flock -n 9 || { echo "Another deploy is running." >&2; exit 1; }
[ -f "$SRC/package.json" ] && [ -f "$SRC/deploy/update.sh" ] || { echo "Nothing uploaded." >&2; exit 1; }

# Studs & Straps shares Caddy: never deploy a config that drops their pieces.
grep -q 'beta.studsandstraps.com' "$SRC/deploy/Caddyfile" || { echo "STOP: new Caddyfile lacks the beta.studsandstraps.com block." >&2; exit 1; }
grep -q 'edge-net' "$SRC/docker-compose.yml" || { echo "STOP: new docker-compose.yml lacks the edge-net network." >&2; exit 1; }
# Lines someone added on the server (e.g. a new Studs & Straps domain) must be in the repo first.
for f in deploy/Caddyfile docker-compose.yml; do
  [ -f "$LIVE/$f" ] || continue
  echo "== changes to $f =="; diff -u "$LIVE/$f" "$SRC/$f" || true
  gone=$(diff --unchanged-line-format= --new-line-format= --old-line-format='%L' "$LIVE/$f" "$SRC/$f" | grep -v '^[[:space:]]*\(#.*\)\?$' || true)
  if [ -n "$gone" ] && [ "$ALLOW_REMOVALS" != yes ]; then
    echo "STOP: this deploy would remove these lines from $f on the server:" >&2
    echo "$gone" >&2
    echo "Copy them into the repo's $f (or re-run with allow_config_removals if intended)." >&2
    exit 1
  fi
done

rsync -a --chown=ubuntu:ubuntu \
  --exclude /data --exclude /backups --exclude /.env --exclude node_modules \
  --exclude /watch --exclude /wear --exclude /officials --exclude /builds \
  "$SRC/" "$LIVE/"
cd "$LIVE"
bash deploy/update.sh
echo "Deployed $(cat REVISION 2>/dev/null || echo '?') at $(date -u +%FT%TZ)"
RELEASE
chown root:root /usr/local/sbin/sport101-release
chmod 755 /usr/local/sbin/sport101-release

echo 'sport101-deploy ALL=(root) NOPASSWD: /usr/local/sbin/sport101-release, /usr/local/sbin/sport101-release --allow-config-removals' \
  > /etc/sudoers.d/sport101-deploy.tmp
chmod 440 /etc/sudoers.d/sport101-deploy.tmp
visudo -cf /etc/sudoers.d/sport101-deploy.tmp >/dev/null
mv /etc/sudoers.d/sport101-deploy.tmp /etc/sudoers.d/sport101-deploy

echo
echo "Done. Server key line for the GitHub secret DEPLOY_KNOWN_HOSTS:"
echo "ec2-98-95-29-30.compute-1.amazonaws.com $(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
