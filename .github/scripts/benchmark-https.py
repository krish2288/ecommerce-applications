import concurrent.futures, os, subprocess, sys, time

host = os.environ["BENCH_HOST"]
ca = os.environ["BENCH_CA"]
token = os.environ["BENCH_TOKEN"]

def timed_get(path, auth=False):
    cfg = [
        'silent', 'show-error', 'compressed',
        f'cacert = "{ca}"',
        f'resolve = "{host}:18443:127.0.0.1"',
        'connect-timeout = 5',
        'max-time = 10',
        'output = "/dev/null"',
        'write-out = "%{http_code}"',
        f'url = "https://{host}:18443{path}"',
    ]
    if auth:
        cfg.append(f'header = "Authorization: Bearer {token}"')
    t0 = time.perf_counter()
    proc = subprocess.run(
        ["curl", "-K", "-"],
        input="\n".join(cfg) + "\n",
        text=True,
        capture_output=True,
        check=False,
    )
    dt = (time.perf_counter() - t0) * 1000.0
    code = int(proc.stdout.strip()) if proc.returncode == 0 and proc.stdout.strip().isdigit() else 0
    return dt, 200 <= code < 300, code

def pct(vals, p):
    if not vals:
        return 0.0
    s = sorted(vals)
    k = min(len(s) - 1, max(0, int(round((p / 100.0) * (len(s) - 1)))))
    return s[k]

workloads = [
    ("catalog_list", "/api/products?page=0&size=12", False, 24, 4),
    ("catalog_search", "/api/products/search?keyword=Wireless&page=0&size=10", False, 16, 4),
    ("inventory_check", "/api/inventory/check/1?quantity=1", False, 16, 4),
    ("user_me", "/api/users/me", True, 16, 4),
    ("cart_read", "/api/cart", True, 16, 4),
]
# Warm up once per endpoint (excluded from percentiles).
for _, path, auth, _, _ in workloads:
    _, ok, code = timed_get(path, auth)
    if not ok:
        print(f"FAIL warmup {path}: HTTP {code}", file=sys.stderr)
        sys.exit(1)

total_errs = 0
print("=== Bounded HTTPS Concurrent Latency Benchmark ===")
for name, path, auth, total, workers in workloads:
    t_start = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        results = list(ex.map(lambda _: timed_get(path, auth), range(total)))
    elapsed = max(time.perf_counter() - t_start, 0.001)
    lat = [r[0] for r in results]
    errs = sum(1 for r in results if not r[1])
    total_errs += errs
    rps = len(results) / elapsed
    print(f"{name}: n={total} c={workers} p50={pct(lat,50):.1f}ms p95={pct(lat,95):.1f}ms p99={pct(lat,99):.1f}ms rps={rps:.1f} err={errs}")
if total_errs > 0:
    print(f"FAIL: benchmark recorded {total_errs} HTTP error(s)", file=sys.stderr)
    sys.exit(1)
