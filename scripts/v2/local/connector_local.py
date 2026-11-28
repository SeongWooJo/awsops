"""AWSops v2 — local mode: run one datasource connector call on this Mac.

Upstream the BFF (and the datasource_index worker) invoke `${PROJECT}-agent-<kind>-mcp` Lambdas.
Here the SAME handler module (agent/lambda/<kind>_mcp.py) is imported unmodified and called with the
same event. Two things are swapped in datasource_http BEFORE the connector module is imported (it
binds these names at import time):

  assert_host_allowed  -> also accepts exactly http://127.0.0.1:<AWSOPS_LOCAL_DATASOURCE_PORTS>
                          (the operator's SSM tunnels); every other endpoint goes through the
                          unmodified upstream check (loopback/metadata/link-local still blocked)
  _load_secret_map     -> the local credentials file instead of Secrets Manager

Reads the event JSON on stdin, prints the handler's return value (the Lambda Payload) as JSON.
Usage: python -I connector_local.py <kind> < event.json
"""
import json
import os
import socket
import sys
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "..", "agent", "lambda"))

import datasource_http as dh  # noqa: E402

KINDS = {"prometheus", "mimir", "loki", "tempo", "clickhouse", "jaeger", "dynatrace", "datadog"}
ALLOWED_PORTS = {int(p) for p in os.environ.get("AWSOPS_LOCAL_DATASOURCE_PORTS", "").split(",") if p.strip().isdigit()}
_upstream_assert = dh.assert_host_allowed


def _local_assert_host_allowed(endpoint, resolver=socket.getaddrinfo):
    text = str(endpoint)
    if "\\" not in text:
        parsed = urlparse(text)
        if parsed.scheme == "http" and parsed.hostname == "127.0.0.1" and parsed.port in ALLOWED_PORTS:
            dh._PINNED_IP_CACHE["127.0.0.1"] = ["127.0.0.1"]
            return
    return _upstream_assert(endpoint, resolver)


def _local_secret_map():
    path = os.environ.get("AWSOPS_LOCAL_CREDENTIALS_FILE") or os.path.join(
        os.path.expanduser("~"), ".config", "awsops-v2", "integrations-credentials.json")
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


dh.assert_host_allowed = _local_assert_host_allowed
dh._load_secret_map = _local_secret_map


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in KINDS:
        sys.exit("usage: connector_local.py <kind>")
    module = __import__(f"{sys.argv[1]}_mcp")
    event = json.loads(sys.stdin.read() or "{}")
    print(json.dumps(module.lambda_handler(event, None), default=str))


if __name__ == "__main__":
    main()
