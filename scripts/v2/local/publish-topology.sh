#!/bin/bash
# AWSops v2 — local mode: publish the service topology snapshot (/topology/services).
# Upstream runs scripts/v2/service-topology-rebuild.mjs on a private host as awsops_worker; same here.
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$REPO_DIR"
[ -f web/.service-topology/publisher.mjs ] || (cd web && npm run build:service-topology >/dev/null)
AURORA_USER=awsops_worker node scripts/v2/service-topology-rebuild.mjs --publish-host
