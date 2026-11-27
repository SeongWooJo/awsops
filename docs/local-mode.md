# Local mode — run AWSops v2 on a single operator's Mac

Local mode runs the v2 web on `127.0.0.1` with no AWS-hosted pieces in front of it, for one
operator who cannot pay for the cloud deployment. It is **off by default**: every switch is
env-gated (`AWSOPS_LOCAL_MODE=1`), so an ECS deployment behaves exactly as upstream.

Decision record: ADR-010 in the v1 line of this repository
(`docs/decisions/010-local-mac-single-operator.md` on `SeongWooJo/awsops-mac-연결`).

## What changes

| Upstream (cloud) | Local mode |
|---|---|
| Aurora Serverless v2, IAM DB auth, TLS | PostgreSQL 17 container on `127.0.0.1:15432`, password auth per role (`awsops_web`, `awsops_worker`) — `web/lib/local-mode.ts`, `web/lib/db.ts` |
| CloudFront + Lambda@Edge + Cognito, BFF re-verifies the JWT | one local operator (`AWSOPS_LOCAL_USER`, admin group); the web binds to `127.0.0.1` only — `web/lib/auth.ts` |
| Migrations as a Fargate task (Secrets Manager master secret) | same `migrateDatabase()` via `scripts/v2/local/migrate-local.mjs`; it pre-creates `rds_iam` and sets local role passwords |
| Inventory sync Lambda every 15 min, self-invoking per type | `scripts/v2/steampipe/sync_lambda.py` imported **unmodified**; `scripts/v2/local/sync_local.py` swaps its two connection factories and loops over types |
| Graph rebuild timer (`GRAPH_REBUILD_INTERVAL_MINS`) | same timer in the local web process (env set in `scripts/v2/local/env.sh`) |
| Service topology publisher on a private host | `scripts/v2/local/publish-topology.sh` (as `awsops_worker`) |
| Task role credentials | AWS CLI profile that assumes a **read-only viewer role** (`AWS_PROFILE`, default `awsops-local`) |

## Not available (yet)

- Jobs that go SQS → Step Functions → Lambda/Fargate: compliance runs, FinOps baseline,
  network-path checks, diagnosis, insights (`JOBS_QUEUE_URL` unset → 503).
- Datasource queries and connector registration (they invoke agent Lambdas), integration
  credentials (Secrets Manager).
- AgentCore / AI with live data.
- SG rule traffic evidence (S3 Flow Logs + Athena broker Lambda).

## Run

```bash
bash scripts/v2/local/setup.sh            # once: Node 26 (private), local.env, Postgres, deps, migrations, build
bash scripts/v2/local/sync.sh             # inventory sync (all types) — rerun when you want fresh data
bash scripts/v2/local/start-web.sh        # http://127.0.0.1:3001
bash scripts/v2/local/publish-topology.sh # service topology snapshot
bash scripts/v2/local/stop-web.sh
```

Secrets live in `~/.config/awsops-v2/local.env` (mode 600), outside the repository. Logs go to
`~/Library/Logs/awsops/` (`v2-web.log`, `v2-sync.jsonl`).
