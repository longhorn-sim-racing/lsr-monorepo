#!/usr/bin/env bash
# Short, read-only load test of the site from inside its host (straight to the container, not through
# Cloudflare). Ramps concurrency per page and stops a page early on errors or a slow p95.
# Needs ab (sudo apt-get install apache2-utils). Run on the host:  bash load-test.sh
# It hits the production database, so run it at a quiet time; each page stops early once it slows down.
set -uo pipefail
BASE=http://127.0.0.1:3000
SECS=15
LEVELS="5 10 25 50"
PAGES="/ /events /lone-star-cup"
APP=$(docker compose -f /opt/lsr/compose.yaml ps -q app)

sample() {  # app CPU and memory, and VM load, partway through a run
  sleep 9
  docker stats --no-stream --format '{{.CPUPerc}} {{.MemUsage}}' "$APP" | awk '{printf "cpu %s mem %s", $1, $2}'
  awk '{printf "  load %s", $1}' /proc/loadavg
}

printf "%-15s %4s %8s %7s %7s %7s %6s  %s\n" page conc req/s p50ms p95ms p99ms fail "during the run"
for page in $PAGES; do
  for c in $LEVELS; do
    out=$(mktemp)
    ab -q -t "$SECS" -n 1000000 -c "$c" -s 30 "$BASE$page" > "$out" 2>&1 &
    abpid=$!
    during=$(sample)
    wait "$abpid"
    rps=$(awk '/Requests per second/{print $4}' "$out")
    p50=$(awk '$1=="50%"{print $2}' "$out"); p95=$(awk '$1=="95%"{print $2}' "$out"); p99=$(awk '$1=="99%"{print $2}' "$out")
    done_n=$(awk '/Complete requests/{print $3}' "$out")
    failed=$(awk '/Failed requests/{print $3}' "$out"); non2xx=$(awk '/Non-2xx responses/{print $3}' "$out")
    bad=$(( ${failed:-0} + ${non2xx:-0} ))
    printf "%-15s %4s %8s %7s %7s %7s %6s  %s\n" "$page" "$c" "${rps:-?}" "${p50:-?}" "${p95:-?}" "${p99:-?}" "$bad/${done_n:-0}" "$during"
    rm -f "$out"
    # Stop this page if more than 1% failed or p95 went past 3 s
    if [ "${done_n:-0}" -gt 0 ] && { [ $(( bad * 100 )) -gt "${done_n}" ] || [ "${p95:-0}" -gt 3000 ]; }; then
      echo "  (stopping $page here: errors or p95 over 3 s)"; break
    fi
    sleep 3
  done
done
echo
id=$(docker inspect -f '{{.Id}}' "$APP")
awk '{printf "app peak memory since it started: %d MB\n", $1/1048576}' "/sys/fs/cgroup/system.slice/docker-$id.scope/memory.peak" 2>/dev/null
docker compose -f /opt/lsr/compose.yaml logs --since 5m app 2>&1 | grep -icE "error|timed out" | sed 's/^/error lines in the app log during the test: /'
