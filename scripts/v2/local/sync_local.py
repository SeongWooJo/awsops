"""AWSops v2 — local mode inventory sync.

Runs the upstream inventory sync (scripts/v2/steampipe/sync_lambda.py) on the operator's Mac
instead of in Lambda. The module is imported unmodified; only its two connection factories are
swapped:

  _aurora()    -> local PostgreSQL (127.0.0.1, awsops_admin — the Lambda uses the Aurora master)
  _steampipe() -> local Steampipe   (127.0.0.1:9193, no TLS)

and the "all" fan-out (which re-invokes the Lambda asynchronously per type) becomes a plain loop.
AWS calls (STS caller identity, boto3 SDK syncs) use the default credential chain — run with
AWS_PROFILE set to the read-only viewer profile.

Usage:
  uv run --no-project --python 3.12 --with boto3 --with pg8000 \
      python -I scripts/v2/local/sync_local.py [type ...]      # no args = every type

Env: AWSOPS_LOCAL_DB_HOST/PORT, AWSOPS_LOCAL_DB_ADMIN_PASSWORD, AWSOPS_STEAMPIPE_PASSWORD,
     AWS_PROFILE, AWS_REGION.
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "steampipe"))

import pg8000.native  # noqa: E402
import sync_lambda as sl  # noqa: E402

LOOPBACK = {"127.0.0.1", "localhost", "::1"}


def _require(name):
    value = os.environ.get(name, "")
    if not value:
        sys.exit(f"sync-local: {name} is not set")
    return value


def _local_aurora():
    host = os.environ.get("AWSOPS_LOCAL_DB_HOST", "127.0.0.1")
    if host not in LOOPBACK:
        raise RuntimeError("sync-local: local database must be on a loopback address")
    return pg8000.native.Connection(
        user="awsops_admin",
        password=_require("AWSOPS_LOCAL_DB_ADMIN_PASSWORD"),
        host=host,
        port=int(os.environ.get("AWSOPS_LOCAL_DB_PORT", "15432")),
        database="awsops",
    )


def _local_steampipe(statement_timeout_s=sl.DEFAULT_STATEMENT_TIMEOUT_S):
    # Same validation as upstream: the value is interpolated into SET.
    if not isinstance(statement_timeout_s, int) or not (1 <= statement_timeout_s <= sl.DEFAULT_STATEMENT_TIMEOUT_S):
        raise ValueError(f"statement_timeout_s out of range: {statement_timeout_s!r}")
    conn = pg8000.native.Connection(
        user="steampipe",
        password=_require("AWSOPS_STEAMPIPE_PASSWORD"),
        host="127.0.0.1",
        port=9193,
        database="steampipe",
        timeout=statement_timeout_s + 15,
    )
    conn.run(f"SET statement_timeout = '{statement_timeout_s}s'")
    return conn


sl._aurora = _local_aurora
sl._steampipe = _local_steampipe


def main(argv):
    all_types = list(sl.QUERIES) + list(sl.SDK_SYNCS)
    types = argv or all_types
    unknown = [t for t in types if t not in all_types]
    if unknown:
        sys.exit(f"sync-local: unknown type(s): {', '.join(unknown)}")
    started = time.monotonic()
    summary = {}
    for rtype in types:
        t0 = time.monotonic()
        try:
            result = sl.sync(rtype) or {}
            status = result.get("status", "ok") if isinstance(result, dict) else "ok"
            count = result.get("count", result.get("synced")) if isinstance(result, dict) else None
        except Exception as exc:  # keep going; the ledger row records the failure
            status, count = f"error: {type(exc).__name__}", None
        summary[rtype] = status
        print(f"{rtype:28s} {status:10s} {'' if count is None else count:>6} {time.monotonic() - t0:6.1f}s", flush=True)
    ok = sum(1 for s in summary.values() if not str(s).startswith(("error", "failed")))
    print(json.dumps({"types": len(types), "ok": ok, "elapsed_s": round(time.monotonic() - started, 1)}))


if __name__ == "__main__":
    main(sys.argv[1:])
