#!/bin/bash
# AWSops v2 — local mode one-time setup (idempotent). docs/local-mode.md
#
# Prerequisites: Steampipe running on 127.0.0.1:9193 with the AWS plugin and an aws.spc that has
# one connection per account plus the "aws" aggregator; an AWS CLI profile that assumes a
# read-only viewer role (default: awsops-local); Docker; uv.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
C="$HOME/.config/awsops-v2"; F="$C/local.env"
NODE_ROOT="$HOME/.local/share/awsops-node"

echo "[1/6] Node 26 (private, not on the default PATH)"
if [ ! -x "$NODE_ROOT/current/bin/node" ]; then
    mkdir -p "$NODE_ROOT"; cd "$NODE_ROOT"
    SUMS=$(curl -fsSL https://nodejs.org/dist/latest-v26.x/SHASUMS256.txt)
    PKG=$(echo "$SUMS" | grep -oE 'node-v26\.[0-9]+\.[0-9]+-darwin-arm64\.tar\.gz' | head -1)
    curl -fsSLO "https://nodejs.org/dist/latest-v26.x/$PKG"
    echo "$SUMS" | grep " $PKG\$" | shasum -a 256 -c -
    tar -xzf "$PKG" && rm "$PKG" && ln -sfn "$NODE_ROOT/${PKG%.tar.gz}" "$NODE_ROOT/current"
fi
"$NODE_ROOT/current/bin/node" -v

echo "[2/6] Local secrets ($F)"
mkdir -p "$C" && chmod 700 "$C"
if [ ! -f "$F" ]; then
    umask 077
    gen() { python3 -c "import secrets; print(secrets.token_urlsafe(24))"; }
    {
        echo "# AWSops v2 local mode — local Postgres secrets (never commit)"
        echo "AWSOPS_LOCAL_DB_HOST=127.0.0.1"
        echo "AWSOPS_LOCAL_DB_PORT=15432"
        echo "AWSOPS_LOCAL_DB_ADMIN_PASSWORD=$(gen)"
        echo "AWSOPS_LOCAL_DB_WEB_PASSWORD=$(gen)"
        echo "AWSOPS_LOCAL_DB_WORKER_PASSWORD=$(gen)"
        echo "AWSOPS_LOCAL_DB_STEAMPIPE_READER_PASSWORD=$(gen)"
    } > "$F"
fi
source "$HERE/env.sh"

echo "[3/6] PostgreSQL 17 container ($PG_CONTAINER on 127.0.0.1:$AWSOPS_LOCAL_DB_PORT)"
if ! docker ps -a --format '{{.Names}}' | grep -qx "$PG_CONTAINER"; then
    docker run -d --name "$PG_CONTAINER" --restart unless-stopped \
        -e POSTGRES_USER=awsops_admin -e POSTGRES_PASSWORD="$AWSOPS_LOCAL_DB_ADMIN_PASSWORD" -e POSTGRES_DB=awsops \
        -p "127.0.0.1:$AWSOPS_LOCAL_DB_PORT:5432" -v awsops-v2-pgdata:/var/lib/postgresql/data postgres:17 >/dev/null
fi
docker start "$PG_CONTAINER" >/dev/null
for _ in $(seq 1 30); do docker exec "$PG_CONTAINER" pg_isready -U awsops_admin -d awsops >/dev/null 2>&1 && break; sleep 1; done

echo "[4/6] npm deps (web, scripts/v2)"
(cd "$REPO_DIR/scripts/v2" && npm ci --no-audit --no-fund >/dev/null)
(cd "$REPO_DIR/web" && npm ci --no-audit --no-fund >/dev/null)

echo "[4b] Powerpipe CIS mod for compliance jobs ($POWERPIPE_MOD_DIR)"
mkdir -p "$POWERPIPE_MOD_DIR"
(cd "$POWERPIPE_MOD_DIR" && { [ -f mod.pp ] || powerpipe mod init >/dev/null; } \
    && powerpipe mod install github.com/turbot/steampipe-mod-aws-compliance >/dev/null)

echo "[5/6] Migrations"
node "$REPO_DIR/scripts/v2/local/migrate-local.mjs"

echo "[6/6] Build (web + service-topology publisher)"
(cd "$REPO_DIR/web" && npm run build >/dev/null && npm run build:service-topology >/dev/null)

echo "Done. Next: bash scripts/v2/local/sync.sh && bash scripts/v2/local/start-web.sh"
