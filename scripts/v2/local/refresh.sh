#!/bin/bash
# AWSops v2 — local mode: one full refresh = inventory sync → graph rebuild → service topology.
#   bash scripts/v2/local/refresh.sh
# This is what the dashboard's "전체 동기화" button does, and what schedule.sh runs on an interval.
# It asks the running web to do it (so graphs are rebuilt in-process); if the web is down it only
# runs the inventory sync.
set -uo pipefail
source "$(dirname "$0")/env.sh"
URL="http://$WEB_HOST:$WEB_PORT/api/inventory/all/refresh"
code=$(curl -s -m 30 -o /dev/null -w "%{http_code}" -X POST "$URL" || echo 000)
if [ "$code" = "200" ]; then
    echo "$(date '+%F %T') refresh queued in the web (progress: $LOG_DIR/v2-refresh.log)"
else
    echo "$(date '+%F %T') web not reachable (HTTP $code) — running the inventory sync only"
    bash "$(dirname "$0")/sync.sh"
fi
