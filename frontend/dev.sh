#!/usr/bin/env bash
# Dev launcher: kills any previous process on the dev port, then starts the server.
set -euo pipefail
PORT="${PORT:-3000}"
DIR="$(cd "$(dirname "$0")" && pwd)"

# 1. Free the port
if command -v fuser &>/dev/null; then
  fuser -k "${PORT}/tcp" 2>/dev/null || true
elif command -v lsof &>/dev/null; then
  lsof -ti :"${PORT}" 2>/dev/null | xargs -r kill 2>/dev/null || true
elif command -v ss &>/dev/null; then
  ss -tlpn "sport = :${PORT}" 2>/dev/null \
    | awk '/pid=/ { match($0,/pid=([0-9]+)/,a); print a[1] }' \
    | sort -u \
    | xargs -r kill 2>/dev/null || true
fi

# 2. Brief pause so the OS releases the socket
sleep 0.5

# 3. Start the Next.js dev server (npm run dev) using Webpack for stability
cd "$DIR"
rm -rf .next/cache/turbopack 2>/dev/null || true
exec npx next dev --webpack -p "${PORT}"
