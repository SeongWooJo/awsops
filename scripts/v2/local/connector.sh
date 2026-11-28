#!/bin/bash
# AWSops v2 — local mode: run one datasource connector call (event JSON on stdin). Called by the web
# (web/lib/mcp-lambda-invoke.ts) instead of invoking the connector Lambda. docs/local-mode.md
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$REPO_DIR"
exec uv run --quiet --no-project --python 3.12 --with boto3 \
    python -I scripts/v2/local/connector_local.py "$1"
