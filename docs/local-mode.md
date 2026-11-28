# Local mode — run AWSops v2 on a single operator's Mac

Local mode runs the v2 web on `127.0.0.1` with no AWS-hosted pieces in front of it, for one
operator who cannot pay for the cloud deployment. It is **off by default**: every switch is
env-gated (`AWSOPS_LOCAL_MODE=1`), so an ECS deployment behaves exactly as upstream.

Decision record: [L-001](decisions/L001-local-mac-single-operator.md) (ADR-010 on the v1 line,
`SeongWooJo/awsops-mac-연결`).

## What changes

| Upstream (cloud) | Local mode |
|---|---|
| Aurora Serverless v2, IAM DB auth, TLS | PostgreSQL 17 container on `127.0.0.1:15432`, password auth per role (`awsops_web`, `awsops_worker`) — `web/lib/local-mode.ts`, `web/lib/db.ts` |
| CloudFront + Lambda@Edge + Cognito, BFF re-verifies the JWT | one local operator (`AWSOPS_LOCAL_USER`, admin group); the web binds to `127.0.0.1` only — `web/lib/auth.ts` |
| Migrations as a Fargate task (Secrets Manager master secret) | same `migrateDatabase()` via `scripts/v2/local/migrate-local.mjs`; it pre-creates `rds_iam` and sets local role passwords |
| Inventory sync Lambda every 15 min, self-invoking per type | `scripts/v2/steampipe/sync_lambda.py` imported **unmodified**; `scripts/v2/local/sync_local.py` swaps its two connection factories and loops over types |
| Refresh buttons invoke the sync Lambda (`triggerSync`) | `web/lib/local-refresh.ts`: run `sync.sh`, then rebuild flow/infra/trace graphs in-process, then publish the service topology — one at a time, later requests merged |
| EventBridge `rate(15 minutes)` sync + graph rebuild timer | **off by default**; `scripts/v2/local/schedule.sh <minutes>` installs a LaunchAgent that runs `refresh.sh` (`GRAPH_REBUILD_INTERVAL_MINS=0`) |
| Service topology publisher on a private host | `scripts/v2/local/publish-topology.sh` (as `awsops_worker`) |
| Jobs: `worker_jobs` ledger + SQS → Step Functions → Lambda/Fargate worker | ledger unchanged; `enqueueJob()` wakes `scripts/v2/local/run-jobs.sh` (`web/lib/local-jobs.ts`), which runs the **unmodified** `handlers.REGISTRY` via `worker_local.py` (only `db.connect` and the Steampipe URL are swapped). Local types: `compliance`, `finops_baseline`, `network_path`, `noop`; any other type is failed at once with "not available in local mode" |
| Daily FinOps dispatcher (EventBridge) | manual: `scripts/v2/local/finops.sh` (`--force` to rerun the same day) |
| Task role credentials | AWS CLI profile that assumes a **read-only viewer role** (`AWS_PROFILE`, default `awsops-local`) |

## Not available (yet)

- Jobs that need AWS-hosted pieces: AI diagnosis report, insights, datasource indexing,
  connector registration, SG-rule Athena scan (failed immediately with a clear message).
- Network Path Check runs: upstream itself answers `unimplemented` for new runs in this release
  (live re-read not implemented) — not a local-mode limitation.
- FinOps rightsizing rules need Compute Optimizer read access (and the account enrolled); the
  unattached-EBS rule works with inventory alone.
- Datasource queries and connector registration (they invoke agent Lambdas), integration
  credentials (Secrets Manager).
- AgentCore / AI with live data.
- SG rule traffic evidence (S3 Flow Logs + Athena broker Lambda).

## Prerequisites

- **Read-only viewer role** in each account (the web never uses write-capable credentials):

  ```bash
  aws cloudformation deploy --stack-name awsops-local-viewer \
    --template-file scripts/v2/local/awsops-local-viewer-role.yaml \
    --capabilities CAPABILITY_NAMED_IAM \
    --parameter-overrides TrustedPrincipalArn=<IAM user or SSO role ARN used on the Mac>
  ```

  `ViewOnlyAccess` + `SecurityAudit` (metadata/config only) + CloudWatch metrics, CloudTrail event
  lookup, Cost Explorer and Compute Optimizer reads, Bedrock invoke. No S3 object / DynamoDB item /
  log body reads, no writes. Then add a profile to `~/.aws/config`:

  ```ini
  [profile awsops-local]
  role_arn = arn:aws:iam::<account-id>:role/AWSopsLocalViewerRole
  source_profile = default
  role_session_name = awsops-local
  region = ap-northeast-2
  ```

- **Steampipe** on `127.0.0.1:9193` (`steampipe service start --database-listen local`) with the AWS
  plugin and one connection per account plus the `aws` aggregator in `~/.steampipe/config/aws.spc`
  (`profile = "awsops-local"`). **Powerpipe**, **Docker**, **uv**.

## Run

```bash
bash scripts/v2/local/setup.sh            # once: Node 26 (private), local.env, Postgres, deps, migrations, build
bash scripts/v2/local/start-web.sh        # http://127.0.0.1:3000 (or start-all.sh: Steampipe → Postgres → web)
bash scripts/v2/local/refresh.sh          # manual refresh: sync → graphs → service topology (= "전체 동기화" button)
bash scripts/v2/local/stop-web.sh
```

After a reboot: `bash scripts/v2/local/start-all.sh` (Steampipe → Postgres → web, no refresh, no schedule).
`stop-all.sh` stops the web and Steampipe (`--db` also stops Postgres).

Lower-level pieces: `sync.sh [type ...]` (inventory only), `publish-topology.sh`.

Periodic refresh is **off** until you give it an interval:

```bash
bash scripts/v2/local/schedule.sh status      # off by default
bash scripts/v2/local/schedule.sh 15          # every 15 minutes (5–1440); launchd runs once on wake if missed
bash scripts/v2/local/schedule.sh off
bash scripts/v2/local/schedule.sh render 15   # print the LaunchAgent plist without installing it
```

Each refresh is read-only AWS API calls through the viewer profile (about 15–40 s for one account).

Other devices (optional): `bash scripts/v2/local/tailscale.sh on|off|status` — `tailscale serve`
on the tailnet only (never `funnel`); open it by machine name. Everyone who reaches it is the local
admin, so keep the tailnet to your own devices.

Local-line extra: inventory pages have **XLSX 내보내기** (`/api/inventory/export`) — a Summary sheet
plus one sheet per resource type for the current scope, from the synced inventory (no AWS calls).

Secrets live in `~/.config/awsops-v2/local.env` (mode 600), outside the repository. Logs go to
`~/Library/Logs/awsops/` (`v2-web.log`, `v2-sync.jsonl`).
