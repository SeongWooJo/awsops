#!/bin/bash
# AWSops v2 — local mode: stop the web (leaves Postgres and Steampipe running)
set -uo pipefail
source "$(dirname "$0")/env.sh"
STANDALONE_DIR="$REPO_DIR/web/.next/standalone"
for pid in $(lsof -nP -tiTCP@"$WEB_HOST":"$WEB_PORT" -sTCP:LISTEN 2>/dev/null); do
    # the standalone server renames its process title to "next-server", so identify it by cwd
    cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
    if [ "$cwd" = "$STANDALONE_DIR" ]; then kill "$pid" && echo "v2 web stopped (pid $pid)"
    else echo "port $WEB_PORT held by another process (pid $pid, cwd $cwd) — left alone"; fi
done
