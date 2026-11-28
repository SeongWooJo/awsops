#!/bin/bash
# AWSops v2 — local mode: stop the web and Steampipe. The Postgres container keeps running
# (it is light and restarts with Docker); pass --db to stop it too. Schedules are left as they are.
set -uo pipefail
source "$(dirname "$0")/env.sh"
bash "$(dirname "$0")/stop-web.sh"
bash "$(dirname "$0")/tunnel.sh" down
if steampipe service status 2>&1 | grep -q "is running"; then
    steampipe service stop >/dev/null 2>&1 || steampipe service stop --force >/dev/null 2>&1
    echo "steampipe stopped"
fi
if [ "${1:-}" = "--db" ]; then docker stop "$PG_CONTAINER" >/dev/null && echo "postgres stopped"; fi
