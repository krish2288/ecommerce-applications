#!/usr/bin/env bash
set -euo pipefail

# Creates an atomic single-transaction backup across all 6 BREVIK schemas with
# relative SHA-256 verification and a BACKUP_COMPLETE marker.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="${COMPOSE_DIR:-$(cd "${SCRIPT_DIR}/../docker" && pwd)}"
COMPOSE_FILE="${COMPOSE_FILE:-${COMPOSE_DIR}/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-${COMPOSE_DIR}/.env.prod}"
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/brevik}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

load_dotenv_literal() {
  local file="$1" line key val
  while IFS= read -r line || [[ -n "${line}" ]]; do
    line="${line%$'\r'}"
    [[ -z "${line}" || "${line}" =~ ^[[:space:]]*# ]] && continue
    [[ "${line}" == *=* ]] || continue
    key="${line%%=*}"
    val="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "${key}" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [[ "${val}" =~ ^\".*\"$ || "${val}" =~ ^\'.*\'$ ]]; then
      val="${val:1:${#val}-2}"
    fi
    if [[ -z "${!key+x}" ]]; then
      export "${key}=${val}"
    fi
  done < "${file}"
}

COMPOSE_ARGS=(-f "${COMPOSE_FILE}")
if [[ -f "${ENV_FILE}" ]]; then
  load_dotenv_literal "${ENV_FILE}"
  COMPOSE_ARGS+=(--env-file "${ENV_FILE}")
fi

: "${MYSQL_ROOT_PASSWORD:?MYSQL_ROOT_PASSWORD must be set}"

SCHEMAS=(
  "${MYSQL_USER_DB:-ecommerce_user}"
  "${MYSQL_CATALOG_DB:-ecommerce_catalog}"
  "${MYSQL_INVENTORY_DB:-ecommerce_inventory}"
  "${MYSQL_ORDER_DB:-ecommerce_order}"
  "${MYSQL_PAYMENT_DB:-ecommerce_payment}"
  "${MYSQL_NOTIFICATION_DB:-ecommerce_notification}"
)

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_NAME="brevik-all-schemas.sql.gz"
umask 077
mkdir -p "${BACKUP_ROOT}"
OUT_DIR="$(mktemp -d "${BACKUP_ROOT}/${STAMP}.XXXXXX")"

# Single mysqldump --single-transaction captures one consistent InnoDB snapshot across all 6 schemas.
# Pass MYSQL_PWD via environment name only (-e MYSQL_PWD) so the secret never enters process argv.
MYSQL_PWD="${MYSQL_ROOT_PASSWORD}" docker compose "${COMPOSE_ARGS[@]}" exec -T \
  -e MYSQL_PWD mysql \
  mysqldump -u root --single-transaction --routines --triggers --databases "${SCHEMAS[@]}" \
  | gzip -c > "${OUT_DIR}/${ARCHIVE_NAME}"

test -s "${OUT_DIR}/${ARCHIVE_NAME}"

(
  cd "${OUT_DIR}"
  sha256sum "${ARCHIVE_NAME}" > SHA256SUMS
  sha256sum -c SHA256SUMS >/dev/null
  printf '%s\n' "${ARCHIVE_NAME}" > BACKUP_COMPLETE
)

echo "Backup verified at ${OUT_DIR}/${ARCHIVE_NAME} (${#SCHEMAS[@]} schemas)"

find "${BACKUP_ROOT}" -mindepth 1 -maxdepth 1 -type d -mtime +"${RETENTION_DAYS}" -exec rm -rf {} +
