#!/bin/bash
# AWSops local (Mac) — start Steampipe + the dashboard on 127.0.0.1 (ADR-010)
#
#   bash scripts/mac/start.sh        # requires a prior `npm run build`
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$WORK_DIR"
mkdir -p "$LOG_DIR"

[ -f .next/BUILD_ID ] || { echo -e "${RED}No production build. Run: npm run build${NC}"; exit 1; }
[ -f "$CONFIG_FILE" ] || { echo -e "${RED}No data/config.json. Run: bash scripts/mac/setup.sh${NC}"; exit 1; }

echo -e "${CYAN}[1/2] Steampipe (127.0.0.1:${SP_PORT})${NC}"
if sp_running; then
    echo "  already running"
else
    SP_PW=$(python3 -c "import json; print(json.load(open('$CONFIG_FILE')).get('steampipePassword',''))")
    steampipe service start --database-listen local --database-port "$SP_PORT" \
        ${SP_PW:+--database-password "$SP_PW"} >/dev/null
    echo "  started"
fi

echo -e "${CYAN}[2/2] Dashboard (http://${APP_HOST}:${APP_PORT})${NC}"
if [ -n "$(port_pids "$APP_PORT")" ]; then
    echo -e "${YELLOW}  port ${APP_PORT} is already in use — run scripts/mac/stop.sh first${NC}"
    exit 1
fi
AWS_PROFILE="$AWSOPS_AWS_PROFILE" nohup npx next start -H "$APP_HOST" -p "$APP_PORT" \
    > "$LOG_DIR/dashboard.log" 2>&1 &
for _ in $(seq 1 30); do
    code=$(curl -s -o /dev/null -w "%{http_code}" "http://${APP_HOST}:${APP_PORT}/" || true)
    [ "$code" = "200" ] && break
    sleep 1
done
if [ "${code:-000}" = "200" ]; then
    echo -e "${GREEN}  http://${APP_HOST}:${APP_PORT}  (log: $LOG_DIR/dashboard.log)${NC}"
else
    echo -e "${RED}  not responding (HTTP ${code:-000}) — see $LOG_DIR/dashboard.log${NC}"
    exit 1
fi
