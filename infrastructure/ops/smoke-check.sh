#!/usr/bin/env bash
set -euo pipefail

# Non-destructive post-deploy smoke verification for production stack.
# Usage: BASE_URL=http://127.0.0.1 ./smoke-check.sh

BASE_URL="${BASE_URL:-http://127.0.0.1}"
BASE_URL="${BASE_URL%/}"

check_code() {
  local method="$1"
  local path="$2"
  local expected_regex="$3"
  local code
  code="$(curl -sS --connect-timeout 5 --max-time 15 -o /dev/null -w '%{http_code}' -X "${method}" "${BASE_URL}${path}")"
  if [[ ! "${code}" =~ ${expected_regex} ]]; then
    echo "FAIL ${method} ${path}: expected ${expected_regex}, got ${code}" >&2
    exit 1
  fi
  echo "PASS ${method} ${path} -> ${code}"
}

check_code GET "/nginx-health" "^200$"
check_code GET "/" "^200$"
check_code GET "/api/products?page=0&size=5" "^200$"
check_code GET "/api/categories" "^200$"
check_code GET "/api/orders/my" "^401$"
check_code GET "/v3/api-docs/user" "^(401|403|404)$"

headers="$(curl -sSI --connect-timeout 5 --max-time 15 "${BASE_URL}/" | tr -d '\r')"
for required in "X-Content-Type-Options: nosniff" "X-Frame-Options: DENY" "Content-Security-Policy:"; do
  if ! grep -qi "^${required}" <<<"${headers}"; then
    echo "FAIL missing security header matching: ${required}" >&2
    exit 1
  fi
done

echo "PASS edge security headers verified"
