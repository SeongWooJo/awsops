"""AWSops v2 — local mode job runner.

Upstream: web enqueue -> worker_jobs ledger + SQS -> dispatcher -> Step Functions -> Lambda/Fargate
worker (scripts/v2/workers/fargate_worker.py) -> handlers.REGISTRY[type]. Here the ledger write is
unchanged and the web wakes this runner instead of SQS. It drains queued jobs and runs the SAME
handlers, unmodified; only two connection factories are swapped:

  db.connect()                     -> local PostgreSQL as awsops_worker (IAM token on Aurora)
  compliance.steampipe_db_url()    -> local Steampipe (password from `steampipe service status`)

Job types that need AWS-hosted pieces we do not run locally (AI report/insight, datasource indexing,
connector registration, SG-rule Athena scan) are failed immediately with a clear message instead of
staying queued forever.

Usage (via scripts/v2/local/run-jobs.sh):
  uv run --no-project --python 3.12 --with boto3 --with pg8000 python -I worker_local.py
"""
import os
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "workers"))
os.environ.setdefault(
    "POWERPIPE_MOD_DIR", os.path.join(os.path.expanduser("~"), ".local", "share", "awsops-v2", "powerpipe")
)

import pg8000.native  # noqa: E402
import compliance  # noqa: E402  (reads POWERPIPE_MOD_DIR at import)
import db  # noqa: E402
import handlers  # noqa: E402

LOCAL_TYPES = {"compliance", "finops_baseline", "network_path", "datasource_index", "noop", "noop-heavy"}
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
BATCH = 20


def _require(name):
    value = os.environ.get(name, "")
    if not value:
        sys.exit(f"worker-local: {name} is not set")
    return value


def _local_connect():
    host = os.environ.get("AWSOPS_LOCAL_DB_HOST", "127.0.0.1")
    if host not in LOOPBACK:
        raise RuntimeError("worker-local: local database must be on a loopback address")
    return pg8000.native.Connection(
        user="awsops_worker",
        password=_require("AWSOPS_LOCAL_DB_WORKER_PASSWORD"),
        host=host,
        port=int(os.environ.get("AWSOPS_LOCAL_DB_PORT", "15432")),
        database="awsops",
    )


def _local_steampipe_url():
    return f"postgres://steampipe:{_require('AWSOPS_STEAMPIPE_PASSWORD')}@127.0.0.1:9193/steampipe"


db.connect = _local_connect
compliance.steampipe_db_url = _local_steampipe_url


class _LocalConnectorLambda:
    """Stands in for boto3's Lambda client in datasource_index: `<project>-agent-<kind>-mcp` invokes
    run the same connector handler locally (scripts/v2/local/connector.sh). Returns the Lambda-shaped
    response so the upstream parsing/error classification is untouched."""

    _CONNECTOR = os.path.join(HERE, "connector.sh")

    def invoke(self, FunctionName, Payload, **_kwargs):  # noqa: N803 — boto3 signature
        import io
        import subprocess
        kind = FunctionName.rsplit("-agent-", 1)[-1].removesuffix("-mcp")
        proc = subprocess.run(["bash", self._CONNECTOR, kind], input=Payload, capture_output=True, timeout=90)
        if proc.returncode != 0:
            return {"FunctionError": "Unhandled", "Payload": io.BytesIO(b"{}")}
        last = proc.stdout.strip().splitlines()[-1] if proc.stdout.strip() else b"{}"
        return {"Payload": io.BytesIO(last)}


class _LocalBoto3:
    def __init__(self, real):
        self._real = real

    def client(self, name, *args, **kwargs):
        return _LocalConnectorLambda() if name == "lambda" else self._real.client(name, *args, **kwargs)

    def __getattr__(self, attr):
        return getattr(self._real, attr)


import datasource_index  # noqa: E402
datasource_index.boto3 = _LocalBoto3(datasource_index.boto3)


def _log(msg):
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}", flush=True)


def run_job(conn, job_id, type_):
    if type_ not in LOCAL_TYPES:
        db.finish_job(conn, job_id, "failed", error=f"job type {type_!r} is not available in local mode (docs/local-mode.md)")
        _log(f"{job_id} {type_}: not available in local mode -> failed")
        return
    if db.claim_running(conn, job_id, runtime="fargate") == 0:
        return  # already terminal / claimed elsewhere
    job = db.get_job(conn, job_id)
    payload = job["payload"] if isinstance(job.get("payload"), dict) else {}
    fn, _runtime = handlers.REGISTRY[type_]
    started = time.monotonic()
    try:
        result, _artifact = fn(payload, bool(job.get("dry_run")))
        db.finish_job(conn, job_id, "succeeded", result=result)
        _log(f"{job_id} {type_}: succeeded in {time.monotonic() - started:.1f}s")
    except Exception as exc:  # noqa: BLE001 — mirror fargate_worker: record, keep draining
        db.finish_job(conn, job_id, "failed", error=str(exc)[:500])
        _log(f"{job_id} {type_}: failed in {time.monotonic() - started:.1f}s: {type(exc).__name__}")
        traceback.print_exc()


def enqueue_finops(conn, force=False):
    """What the daily EventBridge finops_dispatcher does, minus SQS: one finops_baseline job per UTC
    day (same idempotency key). --force adds a timestamped key for a manual re-run the same day."""
    import uuid
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)
    key = f"finops_baseline:{now.strftime('%Y-%m-%d')}"
    if force:
        key += f":local-{now.strftime('%H%M%S')}"
    if conn.run("SELECT 1 FROM worker_jobs WHERE type='finops_baseline' AND idempotency_key=:k", k=key):
        _log(f"finops_baseline already enqueued for {key} (use --force to run again today)")
        return
    db.insert_job(conn, str(uuid.uuid4()), "finops_baseline", {"source": "local"}, idempotency_key=key)
    _log(f"finops_baseline enqueued ({key})")


def main():
    conn = db.connect()
    try:
        if "--enqueue-finops" in sys.argv:
            enqueue_finops(conn, force="--force" in sys.argv)
        while True:
            rows = conn.run(
                "SELECT job_id, type FROM worker_jobs WHERE status = 'queued' ORDER BY created_at LIMIT :n",
                n=BATCH,
            )
            if not rows:
                break
            for job_id, type_ in rows:
                run_job(conn, str(job_id), str(type_))
    finally:
        conn.close()


if __name__ == "__main__":
    main()
