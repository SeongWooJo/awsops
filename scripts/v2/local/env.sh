#!/bin/bash
# AWSops v2 — local mode shared settings (docs/local-mode.md). Override by exporting before running.
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
LOCAL_ENV_FILE="${AWSOPS_LOCAL_ENV_FILE:-$HOME/.config/awsops-v2/local.env}"   # DB secrets, never committed
[ -f "$LOCAL_ENV_FILE" ] && { set -a; . "$LOCAL_ENV_FILE"; set +a; }

# Node 26 (the web requires >=26.13), kept out of the default PATH on purpose
AWSOPS_NODE_DIR="${AWSOPS_NODE_DIR:-$HOME/.local/share/awsops-node/current}"
export PATH="$AWSOPS_NODE_DIR/bin:$PATH"

export AWS_PROFILE="${AWS_PROFILE:-awsops-local}"     # read-only viewer role
export AWS_REGION="${AWS_REGION:-ap-northeast-2}"

export AWSOPS_LOCAL_MODE=1
export AWSOPS_LOCAL_USER="${AWSOPS_LOCAL_USER:-local-admin}"
export AWSOPS_LOCAL_DB_HOST="${AWSOPS_LOCAL_DB_HOST:-127.0.0.1}"
export AWSOPS_LOCAL_DB_PORT="${AWSOPS_LOCAL_DB_PORT:-15432}"
# Many routes only test that AURORA_ENDPOINT is set before touching the DB; in local mode getPool()
# connects with the AWSOPS_LOCAL_DB_* settings above and ignores this value.
export AURORA_ENDPOINT="${AURORA_ENDPOINT:-$AWSOPS_LOCAL_DB_HOST}"
export AURORA_DATABASE="${AURORA_DATABASE:-awsops}"
# Host account id seeds the accounts host row (resolved at runtime — never committed)
if [ -z "${HOST_ACCOUNT_ID:-}" ]; then
    HOST_ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text 2>/dev/null || true)"
fi
export HOST_ACCOUNT_ID AWS_ACCOUNT_ID="${AWS_ACCOUNT_ID:-$HOST_ACCOUNT_ID}"

# Explicitly empty = disable AWS-hosted discovery (SSM parameters, AgentCore, queues)
export SSM_ADMIN_EMAILS_PARAM="" SSM_RUNTIME_ARN_PARAM="" SSM_INTERPRETER_ID_PARAM="" SSM_MEMORY_ID_PARAM=""
export HOST_ACCOUNT_ALIAS="${HOST_ACCOUNT_ALIAS:-Host}"

# Topology pages read graphs the refresh pipeline (web/lib/local-refresh.ts) rebuilds after each sync.
# The web's own periodic graph timer stays OFF — nothing runs on a schedule unless
# scripts/v2/local/schedule.sh is given an interval.
export TOPOLOGY_ENTITIES_ENABLED="${TOPOLOGY_ENTITIES_ENABLED:-true}"
export GRAPH_REBUILD_INTERVAL_MINS="${GRAPH_REBUILD_INTERVAL_MINS:-0}"

# Refresh buttons: routes check INV_SYNC_FUNCTION is set; in local mode triggerSync() runs the
# local pipeline instead of invoking a Lambda, so this is only a marker.
export INV_SYNC_FUNCTION="${INV_SYNC_FUNCTION:-local-mode}"
# Jobs: routes check JOBS_QUEUE_URL is set; in local mode enqueueJob() wakes scripts/v2/local/run-jobs.sh
# instead of sending to SQS, so this is only a marker. Feature gates for the job types run locally:
export JOBS_QUEUE_URL="${JOBS_QUEUE_URL:-local-mode}"
export FINOPS_BASELINE_ENABLED="${FINOPS_BASELINE_ENABLED:-true}"
export NETWORK_PATH_CHECK_ENABLED="${NETWORK_PATH_CHECK_ENABLED:-true}"
export POWERPIPE_MOD_DIR="${POWERPIPE_MOD_DIR:-$HOME/.local/share/awsops-v2/powerpipe}"
# Datasources reached through SSM tunnels (scripts/v2/local/tunnel.sh) live on 127.0.0.1:<local-port>.
# Loopback is normally always blocked by the SSRF guards; local mode allows exactly these ports.
if [ -z "${AWSOPS_LOCAL_DATASOURCE_PORTS:-}" ] && [ -f "$HOME/.config/awsops-v2/tunnels.conf" ]; then
    AWSOPS_LOCAL_DATASOURCE_PORTS="$(awk '!/^#/ && NF>=4 {print $4}' "$HOME/.config/awsops-v2/tunnels.conf" | paste -sd, -)"
fi
export AWSOPS_LOCAL_DATASOURCE_PORTS="${AWSOPS_LOCAL_DATASOURCE_PORTS:-}"
# Datasource indexing (schema → dashboard cards, diagnostic signals, graph queries): web enqueue
# gate + worker gate. The LLM-generated variants stay off (they need Bedrock).
export DATASOURCE_DIAGNOSIS_ENABLED="${DATASOURCE_DIAGNOSIS_ENABLED:-true}"
export DIAG_DATASOURCES_ENABLED="${DIAG_DATASOURCES_ENABLED:-true}"
# Service map from Tempo: count every span of the last hour inside Tempo (TraceQL metrics) instead
# of fetching a newest-20-trace sample, so low-volume calls are not lost behind health checks.
export TEMPO_TRACE_AGGREGATE_ENABLED="${TEMPO_TRACE_AGGREGATE_ENABLED:-true}"
export AWSOPS_LOCAL_REPO_DIR="$REPO_DIR"

WEB_HOST=127.0.0.1
WEB_PORT="${AWSOPS_V2_PORT:-3000}"   # the single dashboard (v1 retired on this Mac, 2026-11-28)
export AWSOPS_LOG_DIR="${AWSOPS_LOG_DIR:-$HOME/Library/Logs/awsops}"
LOG_DIR="$AWSOPS_LOG_DIR"
PG_CONTAINER="${AWSOPS_PG_CONTAINER:-awsops-v2-pg}"

steampipe_password() {
    steampipe service status --show-password 2>&1 | awk '/Password/{print $2; exit}'
}
