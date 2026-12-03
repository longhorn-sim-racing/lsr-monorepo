#!/usr/bin/env bash
# Turn a fresh Ubuntu Server 24.04 machine (a VM, an LXC with nesting, a VPS or bare metal) into
# an LSR site host. Safe to run again. From a checkout of this folder on the machine:
#
#   sudo bash bootstrap.sh         # or: TS_AUTHKEY=tskey-... sudo -E bash bootstrap.sh
#
# Installs Docker and Tailscale, puts compose.yaml and deploy.sh in /opt/lsr, turns on the update
# timer and automatic security updates. It doesn't start the site: fill in /opt/lsr/app.env and
# tunnel.env, then run /opt/lsr/deploy.sh main (docs/self-hosting.md).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }
SRC=$(dirname "$(readlink -f "$0")")
DEST=/opt/lsr
ADMIN=${SUDO_USER:-}
. /etc/os-release

echo "== Packages"
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg unattended-upgrades
install -m 0755 -d /etc/apt/keyrings

if ! command -v docker >/dev/null; then
  echo "== Docker (Docker's own apt repository)"
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker
[ -n "$ADMIN" ] && usermod -aG docker "$ADMIN"

if ! command -v tailscale >/dev/null; then
  echo "== Tailscale (Tailscale's apt repository), for admin access from anywhere"
  curl -fsSL "https://pkgs.tailscale.com/stable/$ID/$VERSION_CODENAME.noarmor.gpg" -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL "https://pkgs.tailscale.com/stable/$ID/$VERSION_CODENAME.tailscale-keyring.list" -o /etc/apt/sources.list.d/tailscale.list
  apt-get update -q
  apt-get install -y -q tailscale
fi
if ! tailscale status >/dev/null 2>&1; then
  if [ -n "${TS_AUTHKEY:-}" ]; then
    tailscale up --authkey="$TS_AUTHKEY" --ssh --advertise-tags=tag:lsr-host --hostname="$(hostname)"
  else
    echo "   Tailscale is installed but not signed in: run  sudo tailscale up --ssh --advertise-tags=tag:lsr-host"
  fi
fi

echo "== $DEST"
install -d -m 0750 "$DEST"
install -m 0644 "$SRC/compose.yaml" "$DEST/compose.yaml"
install -m 0755 "$SRC/deploy.sh" "$DEST/deploy.sh"
for f in app.env tunnel.env; do
  if [ ! -f "$DEST/$f" ]; then
    install -m 0600 "$SRC/$f.example" "$DEST/$f"
    echo "   created $DEST/$f from the example: fill it in"
  fi
done
[ -n "$ADMIN" ] && chown -R "$ADMIN:$ADMIN" "$DEST"

echo "== Update timer (pulls new images; does nothing until app.env and tunnel.env are filled in, then starts the site)"
install -m 0644 "$SRC/lsr-update.service" "$SRC/lsr-update.timer" /etc/systemd/system/
# Run it as the admin user, not root: it only needs Docker, and files it writes in $DEST (.env)
# stay editable by the admin's own ./deploy.sh
if [ -n "$ADMIN" ]; then
  mkdir -p /etc/systemd/system/lsr-update.service.d
  printf '[Service]\nUser=%s\nGroup=%s\nSupplementaryGroups=docker\n' "$ADMIN" "$ADMIN" \
    > /etc/systemd/system/lsr-update.service.d/user.conf
fi
systemctl daemon-reload
systemctl enable --now lsr-update.timer

echo "== Network buffers for the tunnel (cloudflared's QUIC warns below about 7 MB)"
printf 'net.core.rmem_max=7500000\nnet.core.wmem_max=7500000\n' > /etc/sysctl.d/90-lsr-cloudflared.conf
sysctl -q --system

echo "== Automatic security updates, rebooting at 04:30 when an update needs it"
cat > /etc/apt/apt.conf.d/52lsr-unattended <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
EOF
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null

echo "== Keep logs from filling the disk"
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=500M\n' > /etc/systemd/journald.conf.d/lsr.conf
systemctl restart systemd-journald

echo
echo "Done. Next: fill in $DEST/app.env and $DEST/tunnel.env, then run  $DEST/deploy.sh main"
if [ -n "$ADMIN" ]; then echo "(log out and back in once so $ADMIN can run docker without sudo)"; fi
