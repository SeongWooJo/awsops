#!/bin/bash
# AWSops local (Mac) — stop the dashboard and Steampipe (ADR-010)
set -uo pipefail
source "$(dirname "$0")/env.sh"

PIDS=$(port_pids "$APP_PORT")
if [ -n "$PIDS" ]; then
    # only stop a Next.js server — never an unrelated process that happens to use the port
    for pid in $PIDS; do
        if ps -o command= -p "$pid" | grep -q "next"; then kill "$pid" && echo "dashboard stopped (pid $pid)"
        else echo -e "${YELLOW}port ${APP_PORT} is held by a non-Next process (pid $pid) — left alone${NC}"; fi
    done
else
    echo "dashboard not running"
fi

if sp_running; then
    steampipe service stop >/dev/null 2>&1 || steampipe service stop --force >/dev/null 2>&1
    echo "steampipe stopped"
else
    echo "steampipe not running"
fi
