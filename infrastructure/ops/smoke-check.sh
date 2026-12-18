#!/usr/bin/env bash
set -euo pipefail

# Non-destructive post-deploy smoke verification for production stack.
# Usage: BASE_URL=http://127.0.0.1 ./smoke-check.sh

BASE_URL="${BASE_URL:-http://127.0.0.1}"
BASE_URL="${BASE_URL%/}"
# Optional TLS trust/DNS overrides for isolated CA verification (never disables cert validation).
CURL_TLS_ARGS=()
if [[ -n "${SMOKE_CA_CERT:-}" ]]; then
  CURL_TLS_ARGS+=(--cacert "${SMOKE_CA_CERT}")
fi
if [[ -n "${SMOKE_RESOLVE:-}" ]]; then
  CURL_TLS_ARGS+=(--resolve "${SMOKE_RESOLVE}")
fi

check_response() {
  local method="$1"
  local path="$2"
  local expected_regex="$3"
  local expected_ctype="${4:-}"
  local meta code ctype
  meta="$(curl -sS "${CURL_TLS_ARGS[@]}" --connect-timeout 5 --max-time 15 -o /dev/null -w '%{http_code}|%{content_type}' -X "${method}" "${BASE_URL}${path}")"
  code="${meta%%|*}"
  ctype="${meta#*|}"
  if [[ ! "${code}" =~ ${expected_regex} ]]; then
    echo "FAIL ${method} ${path}: expected ${expected_regex}, got ${code} (content-type=${ctype})" >&2
    exit 1
  fi
  if [[ -n "${expected_ctype}" ]] && ! grep -qi "${expected_ctype}" <<<"${ctype}"; then
    echo "FAIL ${method} ${path}: expected content-type matching '${expected_ctype}', got '${ctype}'" >&2
    exit 1
  fi
  echo "PASS ${method} ${path} -> ${code}${ctype:+ (${ctype})}"
}

check_response GET "/nginx-health" "^200$" "text/plain"
check_response GET "/" "^200$" "text/html"
check_response GET "/catalog" "^200$" "text/html"
check_response GET "/auth/login" "^200$" "text/html"
check_response GET "/api/products?page=0&size=5" "^200$" "application/json"
check_response GET "/api/categories" "^200$" "application/json"
check_response GET "/api/orders/my" "^401$"
check_response GET "/api/internal" "^(401|403|404)$"
check_response GET "/api/internal/orders/1" "^(401|403|404)$"
check_response GET "/v3/api-docs" "^(401|403|404)$"
check_response GET "/v3/api-docs/user" "^(401|403|404)$"
check_response GET "/swagger-ui.html" "^(401|403|404)$"
check_response GET "/swagger-ui/index.html" "^(401|403|404)$"
check_response GET "/swagger-ui/swagger-ui.css" "^(401|403|404)$"
check_response GET "/actuator/health" "^(401|403|404)$"
check_response GET "/actuator/metrics" "^(401|403|404)$"

headers="$(curl -sSI "${CURL_TLS_ARGS[@]}" --connect-timeout 5 --max-time 15 "${BASE_URL}/" | tr -d '\r')"
for required in "X-Content-Type-Options: nosniff" "X-Frame-Options: DENY" "Content-Security-Policy:"; do
  if ! grep -qi "^${required}" <<<"${headers}"; then
    echo "FAIL missing security header matching: ${required}" >&2
    exit 1
  fi
done

echo "PASS edge security headers verified"
