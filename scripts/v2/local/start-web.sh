#!/bin/bash
# AWSops v2 — local mode: start the web (standalone build) on 127.0.0.1 (docs/local-mode.md)
#   bash scripts/v2/local/start-web.sh      # requires `npm run build` in web/ (Node 26)
set -euo pipefail
source "$(dirname "$0")/env.sh"
WEB="$REPO_DIR/web"
mkdir -p "$LOG_DIR"

[ -f "$WEB/.next/standalone/server.js" ] || { echo "no standalone build — run: (cd web && npm run build)"; exit 1; }
[ -n "${AWSOPS_LOCAL_DB_WEB_PASSWORD:-}" ] || { echo "AWSOPS_LOCAL_DB_WEB_PASSWORD missing ($LOCAL_ENV_FILE)"; exit 1; }
docker ps --format '{{.Names}}' | grep -qx "$PG_CONTAINER" || docker start "$PG_CONTAINER" >/dev/null
# loopback only: `tailscale serve` listens on the same port number on the tailnet address
if lsof -nP -tiTCP@"$WEB_HOST":"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "port $WEB_PORT already in use"; exit 1
fi

# standalone output does not include static assets/public — same copy the Dockerfile does
rm -rf "$WEB/.next/standalone/.next/static" && cp -R "$WEB/.next/static" "$WEB/.next/standalone/.next/static"
[ -d "$WEB/public" ] && rm -rf "$WEB/.next/standalone/public" && cp -R "$WEB/public" "$WEB/.next/standalone/public"

cd "$WEB/.next/standalone"
HOSTNAME="$WEB_HOST" PORT="$WEB_PORT" nohup node server.js > "$LOG_DIR/v2-web.log" 2>&1 &
for _ in $(seq 1 30); do
    code=$(curl -s -o /dev/null -w "%{http_code}" "http://$WEB_HOST:$WEB_PORT/" || true)
    [ "$code" != "000" ] && break; sleep 1
done
echo "v2 web: http://$WEB_HOST:$WEB_PORT  (HTTP ${code:-000}, log $LOG_DIR/v2-web.log)"
