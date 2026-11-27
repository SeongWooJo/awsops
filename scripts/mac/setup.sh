#!/bin/bash
# AWSops local (Mac) — one-time setup (idempotent). ADR-010
#
#   bash scripts/mac/setup.sh
#
# Installs Steampipe/Powerpipe, the AWS plugin, Powerpipe mods and npm deps, writes
# ~/.steampipe/config/aws.spc for the current account (only if it has no aws_<id> connection yet)
# and creates data/config.json (never committed). Does NOT create AWS resources — deploy the
# read-only viewer role first (scripts/mac/README.md).
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$WORK_DIR"

echo -e "${CYAN}[1/6] Steampipe + Powerpipe${NC}"
command -v brew >/dev/null || { echo -e "${RED}Homebrew is required${NC}"; exit 1; }
command -v steampipe >/dev/null || HOMEBREW_NO_AUTO_UPDATE=1 brew install steampipe
command -v powerpipe >/dev/null || { brew tap turbot/tap; HOMEBREW_NO_AUTO_UPDATE=1 brew install turbot/tap/powerpipe; }
echo "  $(steampipe --version) / $(powerpipe --version)"

echo -e "${CYAN}[2/6] Steampipe AWS plugin${NC}"
steampipe plugin list 2>/dev/null | grep -q "turbot/aws" || steampipe plugin install aws

echo -e "${CYAN}[3/6] Read-only AWS profile check (${AWSOPS_AWS_PROFILE})${NC}"
CALLER=$(aws sts get-caller-identity --profile "$AWSOPS_AWS_PROFILE" --query Arn --output text 2>/dev/null || true)
if [ -z "$CALLER" ]; then
    echo -e "${RED}  Profile '$AWSOPS_AWS_PROFILE' does not work. See scripts/mac/README.md (viewer role + profile).${NC}"
    exit 1
fi
ACCOUNT_ID=$(echo "$CALLER" | cut -d: -f5)
echo "  $CALLER"

echo -e "${CYAN}[4/6] ~/.steampipe/config/aws.spc${NC}"
SPC="$HOME/.steampipe/config/aws.spc"
if [ -f "$SPC" ] && grep -q "connection \"aws_${ACCOUNT_ID}\"" "$SPC"; then
    echo "  already has aws_${ACCOUNT_ID} — left as is"
else
    [ -f "$SPC" ] && cp "$SPC" "$SPC.bak.$(date +%Y%m%d%H%M%S)"
    cat > "$SPC" <<EOF
# AWSops local (Mac) — ADR-010. One connection per account + the "aws" aggregator.
connection "aws_${ACCOUNT_ID}" {
  plugin  = "aws"
  profile = "${AWSOPS_AWS_PROFILE}"
  regions = ["${AWS_REGION}"]
  ignore_error_codes = ["AccessDenied", "AccessDeniedException", "NotAuthorized", "UnauthorizedOperation", "UnrecognizedClientException", "AuthorizationError"]
}

connection "aws" {
  plugin      = "aws"
  type        = "aggregator"
  connections = ["aws_*"]
}
EOF
    echo "  written (previous file backed up)"
fi

echo -e "${CYAN}[5/6] Powerpipe mods + npm deps${NC}"
(cd "$WORK_DIR/powerpipe" && powerpipe mod install >/dev/null)
npm ci --no-audit --no-fund >/dev/null

echo -e "${CYAN}[6/6] data/config.json${NC}"
if ! sp_running; then
    steampipe service start --database-listen local --database-port "$SP_PORT" >/dev/null
fi
SP_PW=$(steampipe service status --show-password 2>&1 | awk '/Password/{print $2; exit}')
mkdir -p "$WORK_DIR/data"
export CONFIG_FILE ACCOUNT_ID SP_PW AWS_REGION
python3 - <<'PYEOF'
import json, os
path = os.environ['CONFIG_FILE']
cfg = json.load(open(path)) if os.path.exists(path) else {}
cfg['steampipePassword'] = os.environ['SP_PW']
cfg.setdefault('costEnabled', False)
accounts = cfg.setdefault('accounts', [])
acct = os.environ['ACCOUNT_ID']
if not any(a.get('accountId') == acct for a in accounts):
    accounts.insert(0, {
        'accountId': acct, 'alias': acct, 'connectionName': f'aws_{acct}',
        'region': os.environ['AWS_REGION'], 'isHost': True,
        'features': {'costEnabled': False, 'eksEnabled': False, 'k8sEnabled': False},
    })
json.dump(cfg, open(path, 'w'), indent=2)
os.chmod(path, 0o600)
print(f"  {path} ({len(accounts)} account(s))")
PYEOF

echo -e "${GREEN}Setup done. Next: npm run build && bash scripts/mac/start.sh${NC}"
