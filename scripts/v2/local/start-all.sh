#!/bin/bash
# AWSops v2 — local mode: bring everything up after a reboot (docs/local-mode.md)
#   Steampipe (127.0.0.1:9193) → local Postgres container → web (127.0.0.1:$WEB_PORT)
# Does not refresh data or install any schedule — use refresh.sh / schedule.sh for that.
set -euo pipefail
source "$(dirname "$0")/env.sh"

echo "[1/3] Steampipe"
if steampipe service status 2>&1 | grep -q "is running"; then
    echo "  already running"
else
    steampipe service start --database-listen local --database-port 9193 >/dev/null
    echo "  started (127.0.0.1:9193)"
fi

echo "[2/3] PostgreSQL ($PG_CONTAINER)"
docker info >/dev/null 2>&1 || { echo "  Docker is not running — start Docker Desktop first"; exit 1; }
docker start "$PG_CONTAINER" >/dev/null
for _ in $(seq 1 30); do docker exec "$PG_CONTAINER" pg_isready -U awsops_admin -d awsops >/dev/null 2>&1 && break; sleep 1; done
echo "  ready (127.0.0.1:$AWSOPS_LOCAL_DB_PORT)"

if [ -f "$HOME/.config/awsops-v2/tunnels.conf" ]; then
    echo "[2b] Datasource tunnels"
    bash "$(dirname "$0")/tunnel.sh" up | sed 's/^/  /'
fi

echo "[3/3] Web"
if lsof -nP -tiTCP@"$WEB_HOST":"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "  already running on http://$WEB_HOST:$WEB_PORT"
else
    bash "$(dirname "$0")/start-web.sh" | sed 's/^/  /'
fi
bash "$(dirname "$0")/schedule.sh" status | sed 's/^/  /'
