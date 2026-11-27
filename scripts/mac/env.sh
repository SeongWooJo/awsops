#!/bin/bash
# AWSops local (Mac) — shared settings for scripts/mac/*.sh (ADR-010)
# Override any value by exporting it before running a script.

WORK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# AWS CLI profile that assumes the read-only viewer role (see scripts/mac/README.md)
export AWSOPS_AWS_PROFILE="${AWSOPS_AWS_PROFILE:-awsops-local}"
export AWS_REGION="${AWS_REGION:-ap-northeast-2}"

# Local-mode switches read by the app (src/lib/local-mode.ts)
export AWSOPS_LOCAL_MODE=1
export AWSOPS_LOCAL_USER="${AWSOPS_LOCAL_USER:-local-admin}"

# Bind everything to this Mac only
APP_HOST="127.0.0.1"
APP_PORT="${AWSOPS_PORT:-3000}"
SP_PORT=9193

LOG_DIR="${AWSOPS_LOG_DIR:-$HOME/Library/Logs/awsops}"
CONFIG_FILE="$WORK_DIR/data/config.json"

GREEN='\033[0;32m'; RED='\033[0;31m'; CYAN='\033[0;36m'; YELLOW='\033[1;33m'; NC='\033[0m'

sp_running() {
    # "Service is not running" also contains "running" — match "is running" only
    steampipe service status 2>&1 | grep -q "is running"
}

port_pids() {
    # loopback only: `tailscale serve` (scripts/mac/tailscale.sh) listens on the same port number
    # on the tailnet address, and must not be mistaken for (or killed as) the dashboard
    lsof -nP -tiTCP@"$APP_HOST":"$1" -sTCP:LISTEN 2>/dev/null
}
