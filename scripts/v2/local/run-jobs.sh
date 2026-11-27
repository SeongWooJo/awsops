#!/bin/bash
# AWSops v2 — local mode: drain queued worker jobs on this Mac (docs/local-mode.md).
# The web starts this automatically after it enqueues a job; you can also run it by hand.
set -euo pipefail
source "$(dirname "$0")/env.sh"
command -v uv >/dev/null || { echo "uv is required"; exit 1; }
steampipe service status 2>&1 | grep -q "is running" || { echo "Steampipe is not running"; exit 1; }

LOCK="${TMPDIR:-/tmp}/awsops-v2-jobs.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
    echo "job runner already active ($LOCK) — it will pick up new jobs"; exit 0
fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

AWSOPS_STEAMPIPE_PASSWORD="$(steampipe_password)"
export AWSOPS_STEAMPIPE_PASSWORD POWERPIPE_MOD_DIR
cd "$REPO_DIR"
uv run --quiet --no-project --python 3.12 --with boto3 --with pg8000 \
    python -I scripts/v2/local/worker_local.py
