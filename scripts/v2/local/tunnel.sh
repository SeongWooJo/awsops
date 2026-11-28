#!/bin/bash
# AWSops v2 — local mode: SSM port-forward tunnels to private datasources (docs/local-mode.md)
#
#   bash scripts/v2/local/tunnel.sh up        # start every tunnel in the config (supervised, reconnects)
#   bash scripts/v2/local/tunnel.sh down
#   bash scripts/v2/local/tunnel.sh status
#
# Config (never committed): ~/.config/awsops-v2/tunnels.conf, one tunnel per line:
#   <name> <target> <remote-port> <local-port>
#   target = i-xxxxxxxx | stack:<CloudFormation stack with an InstanceId output>
# e.g.  prometheus stack:my-monitoring-server 9090 19090
#
# Tunnels listen on 127.0.0.1 only. Starting an SSM session needs ssm:StartSession, which the
# read-only viewer role does not have — tunnels use AWSOPS_TUNNEL_PROFILE (default: "default").
# Register the datasource as http://127.0.0.1:<local-port>; local mode allows exactly these loopback
# ports (AWSOPS_LOCAL_DATASOURCE_PORTS, derived from this config in env.sh).
set -uo pipefail
source "$(dirname "$0")/env.sh"
CONF="${AWSOPS_TUNNELS_CONF:-$HOME/.config/awsops-v2/tunnels.conf}"
STATE="${AWSOPS_TUNNEL_STATE:-$HOME/.cache/awsops-v2/tunnels}"
PROFILE="${AWSOPS_TUNNEL_PROFILE:-default}"
mkdir -p "$STATE" "$LOG_DIR"

resolve_instance() {
    case "$1" in
        i-*) echo "$1" ;;
        stack:*) aws cloudformation describe-stacks --profile "$PROFILE" --region "$AWS_REGION" --stack-name "${1#stack:}" \
                    --query "Stacks[0].Outputs[?OutputKey=='InstanceId'].OutputValue" --output text 2>/dev/null ;;
        *) return 1 ;;
    esac
}

listening() { lsof -nP -tiTCP@127.0.0.1:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

run_one() {   # supervisor loop for one tunnel (runs in the background)
    local name="$1" target="$2" rport="$3" lport="$4" session=""
    trap '[ -n "$session" ] && { pkill -P "$session" 2>/dev/null; kill "$session" 2>/dev/null; }; exit 0' TERM INT
    while true; do
        id=$(resolve_instance "$target")
        if [ -z "$id" ] || [ "$id" = None ]; then echo "$(date '+%F %T') $name: cannot resolve $target"; sleep 30; continue; fi
        echo "$(date '+%F %T') $name: 127.0.0.1:$lport -> $id:$rport"
        aws ssm start-session --profile "$PROFILE" --region "$AWS_REGION" --target "$id" \
            --document-name AWS-StartPortForwardingSession \
            --parameters "{\"portNumber\":[\"$rport\"],\"localPortNumber\":[\"$lport\"]}" >/dev/null 2>&1 &
        session=$!
        wait "$session"
        echo "$(date '+%F %T') $name: session ended — reconnecting in 5s"
        sleep 5
    done
}

case "${1:-status}" in
    up)
        [ -f "$CONF" ] || { echo "no tunnel config: $CONF"; exit 1; }
        command -v session-manager-plugin >/dev/null || { echo "session-manager-plugin is required"; exit 1; }
        while read -r name target rport lport; do
            [[ -z "$name" || "$name" == \#* ]] && continue
            pidf="$STATE/$name.pid"
            if [ -f "$pidf" ] && kill -0 "$(cat "$pidf")" 2>/dev/null; then echo "$name: already up"; continue; fi
            if listening "$lport"; then echo "$name: local port $lport is taken by another process — skipped"; continue; fi
            nohup bash "$0" _run "$name" "$target" "$rport" "$lport" >> "$LOG_DIR/v2-tunnels.log" 2>&1 &
            echo $! > "$pidf"
            for _ in $(seq 1 30); do listening "$lport" && break; sleep 1; done
            listening "$lport" && echo "$name: http://127.0.0.1:$lport" || echo "$name: not listening yet (see $LOG_DIR/v2-tunnels.log)"
        done < "$CONF"
        ;;
    down)
        for pidf in "$STATE"/*.pid; do
            [ -f "$pidf" ] || continue
            kill "$(cat "$pidf")" 2>/dev/null && echo "$(basename "$pidf" .pid): down"
            rm -f "$pidf"
        done
        ;;
    status)
        [ -f "$CONF" ] || { echo "no tunnel config: $CONF"; exit 0; }
        while read -r name target rport lport; do
            [[ -z "$name" || "$name" == \#* ]] && continue
            listening "$lport" && s=up || s=down
            echo "$name 127.0.0.1:$lport -> $target:$rport ($s)"
        done < "$CONF"
        ;;
    _run) shift; run_one "$@" ;;
    *) echo "usage: $0 up|down|status"; exit 1 ;;
esac
