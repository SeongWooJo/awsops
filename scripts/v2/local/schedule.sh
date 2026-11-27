#!/bin/bash
# AWSops v2 — local mode: periodic refresh via a macOS LaunchAgent. OFF unless given a number.
#
#   bash scripts/v2/local/schedule.sh status         # installed? interval?
#   bash scripts/v2/local/schedule.sh 15             # run refresh.sh every 15 minutes (5–1440)
#   bash scripts/v2/local/schedule.sh off            # remove the schedule (same as 0)
#   bash scripts/v2/local/schedule.sh render 15      # print the LaunchAgent plist only (dry run)
#   AWSOPS_LOCAL_REFRESH_INTERVAL_MINS=15 bash scripts/v2/local/schedule.sh apply
#
# Each run = refresh.sh (inventory sync → graph rebuild → service topology), i.e. read-only AWS API
# calls through the viewer profile. launchd skips runs while the Mac sleeps and runs once on wake.
set -euo pipefail
source "$(dirname "$0")/env.sh"

LABEL="com.awsops.v2-local-refresh"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

render() {
    local mins="$1"
    cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$REPO_DIR/scripts/v2/local/refresh.sh</string>
  </array>
  <key>StartInterval</key><integer>$((mins * 60))</integer>
  <key>RunAtLoad</key><false/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$AWSOPS_NODE_DIR/bin:$HOME/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>$HOME</string>
  </dict>
  <key>StandardOutPath</key><string>$LOG_DIR/v2-schedule.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/v2-schedule.log</string>
</dict>
</plist>
EOF
}

valid_minutes() {
    [[ "$1" =~ ^[0-9]+$ ]] && { [ "$1" -eq 0 ] || { [ "$1" -ge 5 ] && [ "$1" -le 1440 ]; }; }
}

unload() {
    launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
}

status() {
    if [ -f "$PLIST" ]; then
        secs=$(/usr/libexec/PlistBuddy -c "Print :StartInterval" "$PLIST" 2>/dev/null || echo "?")
        loaded=$(launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && echo loaded || echo "not loaded")
        echo "schedule: every $((secs / 60)) min ($loaded) — $PLIST"
    else
        echo "schedule: off (manual refresh only: bash scripts/v2/local/refresh.sh or the dashboard buttons)"
    fi
}

apply_minutes() {
    local mins="$1"
    valid_minutes "$mins" || { echo "interval must be 0 (off) or 5–1440 minutes"; exit 1; }
    unload
    if [ "$mins" -eq 0 ]; then
        rm -f "$PLIST"
    else
        mkdir -p "$(dirname "$PLIST")" "$LOG_DIR"
        render "$mins" > "$PLIST"
        plutil -lint "$PLIST" >/dev/null
        launchctl bootstrap "$DOMAIN" "$PLIST"
    fi
    status
}

case "${1:-status}" in
    status) status ;;
    off) apply_minutes 0 ;;
    apply) apply_minutes "${AWSOPS_LOCAL_REFRESH_INTERVAL_MINS:-0}" ;;
    render)
        valid_minutes "${2:-}" && [ "${2:-0}" -gt 0 ] || { echo "usage: $0 render <5-1440>"; exit 1; }
        render "$2" ;;
    *)
        apply_minutes "$1" ;;
esac
