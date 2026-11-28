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
| Datasource queries: BFF/worker invoke `<project>-agent-<kind>-mcp` Lambdas | `web/lib/mcp-lambda-invoke.ts` runs the **unmodified** `agent/lambda/<kind>_mcp.py` handler via `scripts/v2/local/connector.sh` (event on stdin); the worker's `datasource_index` gets the same through a local stand-in for boto3's Lambda client |
| Private datasources reached from inside the VPC | `scripts/v2/local/tunnel.sh` SSM port-forwards (config `~/.config/awsops-v2/tunnels.conf`, not committed). The SSRF guards (web + connector) still block loopback, **except** exactly `http://127.0.0.1:<tunnel port>` in local mode (`AWSOPS_LOCAL_DATASOURCE_PORTS`, derived from that config) |
| Integration credentials in one Secrets Manager secret | `~/.config/awsops-v2/integrations-credentials.json` (mode 600) — same map shape |

## Not available (yet)

- Jobs that need AWS-hosted pieces: AI diagnosis report, insights, connector registration,
  SG-rule Athena scan (failed immediately with a clear message).
- Network Path Check runs: upstream itself answers `unimplemented` for new runs in this release
  (live re-read not implemented) — not a local-mode limitation.
- FinOps rightsizing rules need Compute Optimizer read access (and the account enrolled); the
  unattached-EBS rule works with inventory alone.
- LLM-generated datasource content (NL→query, generated diagnostic signals) — needs a model.
  Deterministic dashboard cards and diagnostic signals do work. Loki cards expect a
  `job`/`app`/`namespace` label (Kubernetes-style); stacks labelled only by `service_name` get none.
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

Datasources behind SSM (optional): list them in `~/.config/awsops-v2/tunnels.conf`
(`<name> <i-… | stack:<name>> <remote-port> <local-port>`), run `bash scripts/v2/local/tunnel.sh up`
(also done by `start-all.sh`), then register them on **연동** as `http://127.0.0.1:<local-port>`.
Tunnels use `AWSOPS_TUNNEL_PROFILE` (default `default`) because the viewer role cannot start SSM
sessions. Registering runs the schema fetch and the `datasource_index` job (cards, signals).
For Tempo, the **query** API (`http_listen_port`, usually 3200) must be reachable on the server —
publishing it on the server's loopback (`127.0.0.1:3200:3200` in compose) is enough for SSM; the
OTLP ingest port alone (4317) is not. A Tempo datasource feeds the service map (trace graph, rebuilt
by each refresh) and the slow/error trace cards.

Service map from Tempo (local-line changes, `TEMPO_TRACE_AGGREGATE_ENABLED=true` in `env.sh`):

- **Whole-window counts.** Upstream reads Tempo as a sample (the newest 20 traces of the hour), so
  low-volume calls disappear behind health checks. Local mode counts every span of the last hour
  inside Tempo with TraceQL metrics (`tempo_metrics_query` in `agent/lambda/tempo_mcp.py`, one
  batched call) — the same idea upstream applies to ClickHouse. Service identity is service name +
  deployment environment (Tempo groups by at most five attributes); Kubernetes workloads and span
  links are not aggregated. If the metrics API fails, the sampled reader is used instead.
- **History needs `flush_to_storage`.** TraceQL metrics only reach blocks Tempo keeps for metrics:
  without `metrics_generator.processor.local_blocks.flush_to_storage: true` that is the last
  ~30 minutes. The reader probes the window's oldest 10 minutes and marks the graph *partial*
  (`incomplete_collection`) when search has traces there but metrics have none.
- **S3 and external services.** Client spans are also drawn when they are AWS SDK S3 calls
  (`rpc.system = aws-api`, `aws.s3.bucket` → an `s3` node, bound to the host inventory bucket of the
  same name) or calls to any other address (`server.address` → one `external` node per host, labelled
  with `peer.service` when present; detail shows up to 10 path templates — query strings dropped,
  ID-like segments as `{id}`). Loopback, link-local (instance metadata) and OTLP export paths
  (`/v1/traces|metrics|logs`) are not drawn. Other AWS SDK calls are not drawn; queues still come
  from messaging attributes. These rules apply to sampled spans too.

Local-line extra: inventory pages have **XLSX 내보내기** (`/api/inventory/export`) — a Summary sheet
plus one sheet per resource type for the current scope, from the synced inventory (no AWS calls).

Secrets live in `~/.config/awsops-v2/local.env` (mode 600), outside the repository. Logs go to
`~/Library/Logs/awsops/` (`v2-web.log`, `v2-sync.jsonl`).
