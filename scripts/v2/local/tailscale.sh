#!/bin/bash
# AWSops v2 — local mode: expose the web to your tailnet only (docs/local-mode.md)
#
#   bash scripts/v2/local/tailscale.sh on       # http://<machine>:<port> on the tailnet (not the internet)
#   bash scripts/v2/local/tailscale.sh off
#   bash scripts/v2/local/tailscale.sh status
#
# Uses `tailscale serve` (tailnet-only proxy) — never `funnel` (public internet). The web stays bound
# to 127.0.0.1; only this port's handler is added/removed, other serve entries are left alone.
# Everyone who reaches this machine on the tailnet sees the dashboard as AWSOPS_LOCAL_USER (admin),
# so keep the tailnet (or its ACLs) limited to your own devices.
set -euo pipefail
source "$(dirname "$0")/env.sh"

TS="$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)"
[ -x "$TS" ] || { echo "tailscale CLI not found"; exit 1; }
TS_PORT="${AWSOPS_TS_PORT:-$WEB_PORT}"

case "${1:-status}" in
  on)
    "$TS" serve --bg --http="$TS_PORT" "http://${WEB_HOST}:${WEB_PORT}" >/dev/null
    HOST=$("$TS" status --json | python3 -c "import json,sys; print(json.load(sys.stdin)['Self']['DNSName'].rstrip('.'))")
    echo "tailnet: http://${HOST%%.*}:${TS_PORT}  (http://${HOST}:${TS_PORT})"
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
