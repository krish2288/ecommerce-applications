import json, os, subprocess, sys

host = sys.argv[1]
token = os.environ["METRICS_TOKEN"]
services = [
    ("user-service", 8081, True),
    ("catalog-service", 8082, True),
    ("inventory-service", 8083, True),
    ("order-service", 8084, True),
    ("payment-service", 8085, True),
    ("notification-service", 8086, True),
    ("gateway-service", 8080, False),
]
jvm_metrics = [
    ("heap_used", "jvm.memory.used?tag=area:heap"),
    ("heap_committed", "jvm.memory.committed?tag=area:heap"),
    ("nonheap_used", "jvm.memory.used?tag=area:nonheap"),
    ("nonheap_committed", "jvm.memory.committed?tag=area:nonheap"),
    ("threads_live", "jvm.threads.live"),
]
hikari_metrics = [
    ("hikari_active", "hikaricp.connections.active"),
    ("hikari_max", "hikaricp.connections.max"),
]

failures = []
print("=== Private Authenticated Actuator JVM & Hikari Metrics ===")
for svc, port, has_db in services:
    cid_proc = subprocess.run(
        ["docker", "compose", "-f", "infrastructure/docker/docker-compose.prod.yml",
         "-f", "infrastructure/docker/docker-compose.tls.yml",
         "-f", os.path.join(os.environ["RUNNER_TEMP"], "docker-compose.tls-loopback.yml"),
         "--env-file", os.path.join(os.environ["RUNNER_TEMP"], "brevik-val.env"),
         "ps", "-q", svc],
        env={**os.environ, "BREVIK_DOMAIN": host},
        text=True, capture_output=True, check=False,
    )
    cid = cid_proc.stdout.strip()
    if not cid:
        failures.append(f"{svc}: container id missing")
        continue
    parts = []
    for key, path in jvm_metrics + hikari_metrics:
        is_hikari = key.startswith("hikari_")
        if is_hikari and not has_db:
            parts.append(f"{key}=NOT_APPLICABLE")
            continue
        cfg = "\n".join([
            "silent", "show-error", "max-time = 4",
            'write-out = "\\n%{http_code}"',
            f'header = "Authorization: Bearer {token}"',
            f'url = "http://127.0.0.1:{port}/actuator/metrics/{path}"',
        ]) + "\n"
        proc = subprocess.run(
            ["docker", "exec", "-i", cid, "curl", "-K", "-"],
            input=cfg, text=True, capture_output=True, check=False,
        )
        raw, _, status_str = proc.stdout.rpartition("\n")
        status = int(status_str.strip()) if status_str.strip().isdigit() else 0
        if proc.returncode != 0 or status != 200:
            failures.append(f"{svc}.{key}: HTTP {status} rc={proc.returncode}")
            parts.append(f"{key}=COLLECTION_ERROR(http={status})")
            continue
        try:
            payload = json.loads(raw)
            val = payload["measurements"][0]["value"]
            if not isinstance(val, (int, float)):
                raise ValueError("non-numeric value")
            parts.append(f"{key}={val}")
        except Exception as exc:
            failures.append(f"{svc}.{key}: JSON parse error ({exc})")
            parts.append(f"{key}=COLLECTION_ERROR(parse)")
    print(f"{svc}: " + " ".join(parts))

if failures:
    print("FAIL metrics collection: " + "; ".join(failures), file=sys.stderr)
    sys.exit(1)
