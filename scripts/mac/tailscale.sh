#!/bin/bash
# AWSops local (Mac) — expose the dashboard to your tailnet only (ADR-010)
#
#   bash scripts/mac/tailscale.sh on       # http://<machine>:<port> on the tailnet (not the internet)
#   bash scripts/mac/tailscale.sh off
#   bash scripts/mac/tailscale.sh status
#
# Uses `tailscale serve` (tailnet-only proxy) — never `funnel` (public internet). The app itself stays
# bound to 127.0.0.1; only this port's handler is added/removed, other serve entries are left alone.
# Everyone who can reach this machine on the tailnet sees the dashboard as AWSOPS_LOCAL_USER, so keep
# the tailnet (or its ACLs) limited to your own devices.
set -euo pipefail
source "$(dirname "$0")/env.sh"

TS="$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)"
[ -x "$TS" ] || { echo -e "${RED}tailscale CLI not found${NC}"; exit 1; }
TS_PORT="${AWSOPS_TS_PORT:-$APP_PORT}"

case "${1:-status}" in
  on)
    "$TS" serve --bg --http="$TS_PORT" "http://${APP_HOST}:${APP_PORT}" >/dev/null
    HOST=$("$TS" status --json | python3 -c "import json,sys; print(json.load(sys.stdin)['Self']['DNSName'].rstrip('.'))")
    echo -e "${GREEN}tailnet: http://${HOST%%.*}:${TS_PORT}  (http://${HOST}:${TS_PORT})${NC}"
    echo "  open it by machine name — the raw 100.x IP does not match the serve handler"
    ;;
  off)
    "$TS" serve --http="$TS_PORT" off
    echo "tailnet access on :${TS_PORT} removed"
    ;;
  status)
    "$TS" serve status | grep -A1 ":${TS_PORT} " || echo "not served on :${TS_PORT}"
    ;;
  *)
    echo "usage: $0 on|off|status"; exit 1 ;;
esac
