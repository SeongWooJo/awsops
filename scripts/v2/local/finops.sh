#!/bin/bash
# AWSops v2 — local mode: run the FinOps baseline (ADR-020) now. Upstream runs it daily from an
# EventBridge dispatcher; here it is manual. Results show on /cost (FINOPS_BASELINE_ENABLED=true).
#   bash scripts/v2/local/finops.sh            # once per UTC day
#   bash scripts/v2/local/finops.sh --force    # run again today
set -euo pipefail
source "$(dirname "$0")/env.sh"
LOCK="${TMPDIR:-/tmp}/awsops-v2-jobs.lock"
if ! mkdir "$LOCK" 2>/dev/null; then echo "job runner busy — try again shortly"; exit 1; fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT
AWSOPS_STEAMPIPE_PASSWORD="$(steampipe_password)"
export AWSOPS_STEAMPIPE_PASSWORD POWERPIPE_MOD_DIR
cd "$REPO_DIR"
uv run --quiet --no-project --python 3.12 --with boto3 --with pg8000 \
    python -I scripts/v2/local/worker_local.py --enqueue-finops "$@"
