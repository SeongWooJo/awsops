#!/bin/bash
# AWSops v2 — local mode: run the inventory sync on this Mac (docs/local-mode.md)
#   bash scripts/v2/local/sync.sh             # every type
#   bash scripts/v2/local/sync.sh ec2 vpc     # selected types
set -euo pipefail
source "$(dirname "$0")/env.sh"
command -v uv >/dev/null || { echo "uv is required (https://docs.astral.sh/uv/)"; exit 1; }
steampipe service status 2>&1 | grep -q "is running" || { echo "Steampipe is not running"; exit 1; }
docker ps --format '{{.Names}}' | grep -qx "$PG_CONTAINER" || docker start "$PG_CONTAINER" >/dev/null
AWSOPS_STEAMPIPE_PASSWORD="$(steampipe_password)"
export AWSOPS_STEAMPIPE_PASSWORD
mkdir -p "$LOG_DIR"
cd "$REPO_DIR"
uv run --quiet --no-project --python 3.12 --with boto3 --with pg8000 \
    python -I scripts/v2/local/sync_local.py "$@" 2>>"$LOG_DIR/v2-sync.jsonl" | grep -v '^{"event"'
