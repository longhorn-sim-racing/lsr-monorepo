#!/usr/bin/env bash
# Run on the site's host to prove it can reach the internet but nothing private: not the machine
# it runs on, the home or office network, or a tailnet (docs/self-hosting.md, "Security").
#
#   bash check-isolation.sh [host:port ...]
#
# Add addresses that must be unreachable from here, e.g. the hypervisor's LAN address, a desktop
# on the same network, a personal tailnet device: 192.168.1.224:22 100.94.51.48:22
# Exits 1 if any private target answers or the internet doesn't.
set -uo pipefail

try() { timeout 4 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }

gateway=$(ip -4 route show default | awk '{print $3; exit}')
must_fail=("$@")
if [ -n "$gateway" ]; then
  for port in 22 53 80 135 445 3389 21118; do must_fail+=("$gateway:$port"); done
fi
for router in 192.168.0.1 192.168.1.1 10.0.0.1 172.16.0.1; do
  must_fail+=("$router:80" "$router:443")
done
must_work=("1.1.1.1:443" "github.com:443" "ghcr.io:443" "region1.v2.argotunnel.com:7844")

bad=0
echo "Must be unreachable:"
for target in "${must_fail[@]}"; do
  if try "${target%:*}" "${target##*:}"; then echo "  OPEN     $target"; bad=1; else echo "  blocked  $target"; fi
done
echo "Must work:"
for target in "${must_work[@]}"; do
  if try "${target%:*}" "${target##*:}"; then echo "  ok       $target"; else echo "  FAILED   $target"; bad=1; fi
done
if [ "$bad" = 0 ]; then echo "Isolated."; else echo "NOT isolated (see above)."; fi
exit "$bad"
