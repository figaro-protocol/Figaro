#!/usr/bin/env bash
# probe-export.sh — serve a static export as any host would (serve-export.mjs,
# plain files over HTTP) and read it as a visitor: each route named must answer
# 200 with a body, and a page the export does not hold must answer 404. The one
# probe of a built export: frontend-ci.yml and site-export.yml both run it.
#
#   scripts/probe-export.sh <export dir> <port> <route>...
#       e.g. scripts/probe-export.sh out 3200 / /orders/
#
# Exit 0 when every route is served and the unknown page is refused; 1
# otherwise, after printing the server's log. The server is stopped at the end.
set -euo pipefail

dir="${1:?usage: probe-export.sh <export dir> <port> <route>...}"
port="${2:?usage: probe-export.sh <export dir> <port> <route>...}"
shift 2
[ "$#" -gt 0 ] || { echo "probe-export.sh: no route to read"; exit 1; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
base="http://127.0.0.1:$port"

node "$here/serve-export.mjs" "$dir" "$port" > "$tmp/serve.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; rm -rf "$tmp"' EXIT
failed() { echo "$1"; cat "$tmp/serve.log"; exit 1; }

for _ in $(seq 1 30); do
    curl -s -o /dev/null "$base/" && break
    sleep 1
done
for route in "$@"; do
    code=$(curl -s -o "$tmp/page" -w '%{http_code}' "$base$route") || true
    size=$(wc -c < "$tmp/page" | tr -d ' ')
    echo "$route -> HTTP $code, $size bytes"
    if [ "$code" != "200" ] || [ "$size" -eq 0 ]; then failed "not served: $route"; fi
done
code=$(curl -s -o /dev/null -w '%{http_code}' "$base/no-such-page/") || true
[ "$code" = "404" ] || failed "an unknown page answered $code, not 404"
echo "/no-such-page/ -> HTTP 404"
