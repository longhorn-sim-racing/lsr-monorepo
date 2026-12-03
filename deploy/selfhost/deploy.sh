#!/usr/bin/env bash
# Switch the site to an image tag, and go back to the image it was running if the new one doesn't
# come up healthy. Lives in /opt/lsr (docs/self-hosting.md).
#
#   ./deploy.sh                 pull the current tag again and switch if the image changed
#   ./deploy.sh main            follow main: the newest image the GitHub "Image" workflow built
#   ./deploy.sh sha-1a2b3c4     pin one build (the update timer then stays on it)
#   ./deploy.sh --if-changed    what the update timer runs: quiet when there's nothing new
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

QUIET=0
TAG=""
for arg in "$@"; do
  case "$arg" in
    --if-changed) QUIET=1 ;;
    -*) echo "unknown option $arg" >&2; exit 2 ;;
    *) TAG="$arg" ;;
  esac
done

say() { [ "$QUIET" = 1 ] || echo "$@"; }
log() { echo "[deploy] $*"; }

for f in app.env tunnel.env; do
  [ -f "$f" ] || { log "$f is missing; copy it from ${f}.example (or see docs/self-hosting.md)"; exit 1; }
  if grep -q CHANGE_ME "$f"; then log "$f still has CHANGE_ME values; fill them in first"; exit 1; fi
done

touch .env
current_tag=$(sed -n 's/^LSR_TAG=//p' .env | tail -1)
TAG=${TAG:-${current_tag:-main}}
image_repo=$(sed -n 's/^LSR_IMAGE=//p' .env | tail -1)
image_repo=${image_repo:-ghcr.io/longhorn-sim-racing/lsr-platform}
image="$image_repo:$TAG"

set_tag() {
  grep -v '^LSR_TAG=' .env > .env.next || true
  echo "LSR_TAG=$1" >> .env.next
  mv .env.next .env
}

say "Pulling $image"
docker pull -q "$image" >/dev/null
new_id=$(docker image inspect -f '{{.Id}}' "$image")
container=$(docker compose ps -q app 2>/dev/null || true)
running_id=""
[ -n "$container" ] && running_id=$(docker inspect -f '{{.Image}}' "$container" 2>/dev/null || true)

if [ "$new_id" = "$running_id" ] && [ "$TAG" = "$current_tag" ]; then
  say "Already running $image"
  exit 0
fi
# An image that already failed its health check isn't retried by the timer, only by hand
if [ "$QUIET" = 1 ] && [ -f .failed-image ] && [ "$(cat .failed-image)" = "$new_id" ]; then
  exit 0
fi
rm -f .failed-image

# Keep the running image under a local tag, so a failed switch has something to go back to
if [ -n "$running_id" ]; then
  docker tag "$running_id" "$image_repo:rollback"
fi

log "Switching to $image"
set_tag "$TAG"
docker compose up -d --remove-orphans --quiet-pull

healthy=0
for _ in $(seq 1 40); do
  sleep 5
  state=$(docker inspect -f '{{.State.Health.Status}} {{.RestartCount}}' "$(docker compose ps -q app)" 2>/dev/null || echo "starting 0")
  if [ "${state% *}" = healthy ]; then healthy=1; break; fi
  # A server that keeps exiting won't get healthy; don't wait out the full 200 s
  if [ "${state#* }" -ge 3 ]; then break; fi
done

if [ "$healthy" = 1 ]; then
  log "Healthy on $image"
  docker image prune -f >/dev/null
  exit 0
fi

log "$image didn't become healthy; recent logs:"
docker compose logs --tail 40 app || true
echo "$new_id" > .failed-image
if [ -n "$running_id" ]; then
  log "Going back to the image that was running before"
  # .env keeps the tag, so the timer picks up the next image pushed to it and skips this one
  LSR_TAG=rollback docker compose up -d --quiet-pull app
fi
exit 1
