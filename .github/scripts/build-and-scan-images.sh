#!/usr/bin/env bash
set -euo pipefail

# Builds and Trivy-scans all 10 required BREVIK production images (8 app + 2 core
# infra: mysql, kafka) plus optional advisory scan for the TLS overlay (caddy),
# WITHOUT stopping on the first failure. Generates summary.json + summary.md and
# fails closed at the end if any required image failed to build, failed to scan,
# produced invalid output, or has fixed CRITICAL/HIGH vulnerabilities.

IMAGE_PREFIX="${IMAGE_PREFIX:?IMAGE_PREFIX must be set}"
IMAGE_TAG="${IMAGE_TAG:?IMAGE_TAG must be set}"
TRIVY_CACHE_DIR="${TRIVY_CACHE_DIR:?TRIVY_CACHE_DIR must be set}"
REPORT_DIR="${REPORT_DIR:-reports/image-security}"
SCAN_INFRA="${SCAN_INFRA:-0}"

export DOCKER_BUILDKIT=1

LOWER_PREFIX="$(printf '%s' "${IMAGE_PREFIX}" | tr '[:upper:]' '[:lower:]')"
mkdir -p "${REPORT_DIR}/json"
RESULTS_NDJSON="${REPORT_DIR}/results.ndjson"
: > "${RESULTS_NDJSON}"

# Pull each upstream base image once before the loop to pick up fresh patches
# without repeating registry requests or hitting Docker Hub rate limits.
for base_img in eclipse-temurin:17-jdk-noble eclipse-temurin:17-jre-noble node:24-alpine nginx/nginx-unprivileged:1.30-alpine golang:1.27-alpine mysql:8.4 apache/kafka:4.3.2; do
  echo "=== Pulling base image ${base_img} ==="
  docker pull "${base_img}" >/dev/null || echo "WARN: failed to refresh base image ${base_img}; falling back to local/build pull" >&2
done

record_result() {
  local name="$1"
  local kind="$2"
  local image="$3"
  local build_status="$4"
  local scan_status="$5"
  local json_path="$6"
  local note="$7"

  python3 - "${name}" "${kind}" "${image}" "${build_status}" "${scan_status}" "${json_path}" "${note}" >> "${RESULTS_NDJSON}" <<'PY'
import json, os, sys

name, kind, image, build_status, scan_status, json_path, note = sys.argv[1:8]
entry = {
    "name": name,
    "kind": kind,
    "image": image,
    "buildStatus": build_status,
    "scanStatus": scan_status,
    "critical": 0,
    "high": 0,
    "cves": [],
    "note": note,
}

if scan_status == "SCANNED":
    if not json_path or not os.path.isfile(json_path) or os.path.getsize(json_path) == 0:
        entry["scanStatus"] = "UNAVAILABLE"
        entry["note"] = (note + "; " if note else "") + "missing or empty Trivy JSON report"
    else:
        try:
            with open(json_path, encoding="utf-8") as fh:
                data = json.load(fh)
            if not isinstance(data, dict) or not isinstance(data.get("Results"), list):
                entry["scanStatus"] = "UNAVAILABLE"
                entry["note"] = (note + "; " if note else "") + "invalid Trivy JSON structure"
            else:
                crit = high = 0
                cves = []
                seen = set()
                for res in data["Results"]:
                    for v in (res.get("Vulnerabilities") or []):
                        sev = str(v.get("Severity", "")).upper()
                        vid = str(v.get("VulnerabilityID", "UNKNOWN"))
                        pkg = str(v.get("PkgName", ""))
                        if sev == "CRITICAL":
                            crit += 1
                        elif sev == "HIGH":
                            high += 1
                        else:
                            continue
                        key = (vid, sev, pkg)
                        if key not in seen:
                            seen.add(key)
                            cves.append(f"{vid}({sev}:{pkg})")
                entry["critical"] = crit
                entry["high"] = high
                entry["cves"] = sorted(cves)[:20]
        except Exception as exc:
            entry["scanStatus"] = "UNAVAILABLE"
            entry["note"] = (note + "; " if note else "") + f"failed to parse Trivy JSON: {exc}"

print(json.dumps(entry))
PY
}

scan_one_image() {
  local name="$1"
  local kind="$2"
  local img="$3"
  local json_out="${REPORT_DIR}/json/${name}.json"

  set +e
  trivy image \
    --cache-dir "${TRIVY_CACHE_DIR}" \
    --skip-db-update \
    --ignore-unfixed \
    --severity CRITICAL,HIGH \
    --format json \
    --output "${json_out}" \
    "${img}" 2> "${REPORT_DIR}/json/${name}.trivy.stderr.log"
  local scan_rc=$?
  set -e

  if [ "${scan_rc}" -ne 0 ]; then
    record_result "${name}" "${kind}" "${img}" "OK" "SCAN_FAILED" "" "trivy exit=${scan_rc}"
    return 0
  fi

  record_result "${name}" "${kind}" "${img}" "OK" "SCANNED" "${json_out}" ""
}

build_and_scan_backend() {
  local svc="$1"
  local port="$2"
  local img="${LOWER_PREFIX}/brevik-${svc}:${IMAGE_TAG}"

  echo "=== Building ${img} ==="
  set +e
  docker build -f backend/Dockerfile \
    --build-arg "SERVICE_NAME=${svc}" \
    --build-arg "SERVICE_PORT=${port}" \
    -t "${img}" backend
  local build_rc=$?
  set -e

  if [ "${build_rc}" -ne 0 ]; then
    record_result "${svc}" "app" "${img}" "BUILD_FAILED" "UNAVAILABLE" "" "docker build exit=${build_rc}"
    return 0
  fi

  echo "=== Scanning ${img} ==="
  scan_one_image "${svc}" "app" "${img}"
}

BACKEND_SERVICES=(
  "user-service:8081"
  "catalog-service:8082"
  "inventory-service:8083"
  "order-service:8084"
  "payment-service:8085"
  "notification-service:8086"
  "gateway-service:8080"
)

for entry in "${BACKEND_SERVICES[@]}"; do
  svc="${entry%%:*}"
  port="${entry##*:}"
  build_and_scan_backend "${svc}" "${port}"
done

fe_img="${LOWER_PREFIX}/brevik-frontend:${IMAGE_TAG}"
echo "=== Building ${fe_img} ==="
set +e
docker build -f frontend/Dockerfile -t "${fe_img}" frontend
fe_build_rc=$?
set -e

if [ "${fe_build_rc}" -ne 0 ]; then
  record_result "frontend" "app" "${fe_img}" "BUILD_FAILED" "UNAVAILABLE" "" "docker build exit=${fe_build_rc}"
else
  echo "=== Scanning ${fe_img} ==="
  scan_one_image "frontend" "app" "${fe_img}"
fi

build_and_scan_infra() {
  local svc="$1"
  local ctx="$2"
  local img="${LOWER_PREFIX}/brevik-${svc}:${IMAGE_TAG}"

  echo "=== Building required infra image ${img} ==="
  set +e
  docker build -f "${ctx}/Dockerfile" -t "${img}" "${ctx}"
  local build_rc=$?
  set -e

  if [ "${build_rc}" -ne 0 ]; then
    record_result "${svc}" "infra-required" "${img}" "BUILD_FAILED" "UNAVAILABLE" "" "docker build exit=${build_rc}"
    return 0
  fi

  echo "=== Scanning required infra image ${img} ==="
  scan_one_image "${svc}" "infra-required" "${img}"
}

build_and_scan_infra "mysql" "infrastructure/docker/mysql"
build_and_scan_infra "kafka" "infrastructure/docker/kafka"

if [ "${SCAN_INFRA}" = "1" ]; then
  # Caddy is only used in the optional docker-compose.tls.yml overlay (outside core 10-container topology).
  INFRA_IMAGES=(
    "infra-caddy:caddy:2.11.9-alpine"
  )
  for entry in "${INFRA_IMAGES[@]}"; do
    name="${entry%%:*}"
    img="${entry#*:}"
    echo "=== Pulling & advisory-scanning optional ${img} ==="
    set +e
    docker pull "${img}" >/dev/null
    pull_rc=$?
    set -e
    if [ "${pull_rc}" -ne 0 ]; then
      record_result "${name}" "infra-advisory" "${img}" "PULL_FAILED" "UNAVAILABLE" "" "docker pull exit=${pull_rc}"
    else
      scan_one_image "${name}" "infra-advisory" "${img}"
    fi
  done
fi

# Consolidate JSON + Markdown report and enforce fail-closed gate on all 10 required images (8 app + 2 core infra).
python3 - "${RESULTS_NDJSON}" "${REPORT_DIR}/summary.json" "${REPORT_DIR}/summary.md" <<'PY'
import json, sys

ndjson_path, json_out, md_out = sys.argv[1:4]
rows = []
with open(ndjson_path, encoding="utf-8") as fh:
    for line in fh:
        line = line.strip()
        if line:
            rows.append(json.loads(line))

expected_required = {
    "user-service",
    "catalog-service",
    "inventory-service",
    "order-service",
    "payment-service",
    "notification-service",
    "gateway-service",
    "frontend",
    "mysql",
    "kafka",
}
app_rows = [r for r in rows if r["kind"] == "app"]
infra_req_rows = [r for r in rows if r["kind"] == "infra-required"]
required_rows = app_rows + infra_req_rows
infra_rows = [r for r in rows if r["kind"] == "infra-advisory"]
seen_required = {r["name"] for r in required_rows}
missing_required = sorted(expected_required - seen_required)

failures = []
for r in required_rows:
    if r["buildStatus"] != "OK":
        failures.append(f"{r['name']}: build={r['buildStatus']} ({r['note']})")
    elif r["scanStatus"] != "SCANNED":
        failures.append(f"{r['name']}: scan={r['scanStatus']} ({r['note']})")
    elif r["critical"] > 0 or r["high"] > 0:
        failures.append(f"{r['name']}: CRITICAL={r['critical']} HIGH={r['high']} ({', '.join(r['cves'][:5])})")

if missing_required:
    failures.append(f"Missing expected required image results: {', '.join(missing_required)}")

summary = {
    "overallStatus": "FAIL" if failures else "PASS",
    "expectedRequiredImages": len(expected_required),
    "recordedRequiredImages": len(required_rows),
    "missingRequiredImages": missing_required,
    "appImages": app_rows,
    "infraRequiredImages": infra_req_rows,
    "infraAdvisoryImages": infra_rows,
    "failures": failures,
}

with open(json_out, "w", encoding="utf-8") as fh:
    json.dump(summary, fh, indent=2)

lines = [
    f"# Consolidated Container Build & Security Report ({summary['overallStatus']})",
    "",
    "| Image | Scope | Build/Pull | Scan | Critical | High | Sample Findings / Notes |",
    "|---|---|---|---|---:|---:|---|",
]
for r in required_rows + infra_rows:
    details = ", ".join(r["cves"][:5]) if r["cves"] else (r["note"] or "clean")
    lines.append(
        f"| `{r['name']}` | `{r['kind']}` | {r['buildStatus']} | {r['scanStatus']} | {r['critical']} | {r['high']} | {details} |"
    )
if failures:
    lines += ["", "## Blocking Gate Failures", ""] + [f"- {f}" for f in failures]

md_text = "\n".join(lines) + "\n"
with open(md_out, "w", encoding="utf-8") as fh:
    fh.write(md_text)

print(md_text)
if failures:
    raise SystemExit(1)
PY
