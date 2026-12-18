#!/usr/bin/env bash
set -euo pipefail

# Validates BACKUP_COMPLETE marker, literal SHA-256 manifest entry, and gzip stream
# before restoring the atomic 6-schema snapshot.

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <backup-directory>" >&2
  exit 2
fi

BACKUP_DIR="$1"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="${COMPOSE_DIR:-$(cd "${SCRIPT_DIR}/../docker" && pwd)}"
COMPOSE_FILE="${COMPOSE_FILE:-${COMPOSE_DIR}/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-${COMPOSE_DIR}/.env.prod}"
ARCHIVE_NAME="brevik-all-schemas.sql.gz"

if [[ ! -d "${BACKUP_DIR}" ]] || [[ ! -f "${BACKUP_DIR}/SHA256SUMS" ]] || [[ ! -f "${BACKUP_DIR}/BACKUP_COMPLETE" ]]; then
  echo "Incomplete backup directory (missing SHA256SUMS or BACKUP_COMPLETE): ${BACKUP_DIR}" >&2
  exit 1
fi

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

(
  cd "${BACKUP_DIR}"
  grep -Fxq "${ARCHIVE_NAME}" BACKUP_COMPLETE || { echo "Missing ${ARCHIVE_NAME} in BACKUP_COMPLETE" >&2; exit 1; }
  awk -v target="${ARCHIVE_NAME}" '
    NF == 2 && length($1) == 64 && $1 ~ /^[0-9a-fA-F]+$/ && ($2 == target || $2 == "*" target) { found = 1 }
    END { exit(found ? 0 : 1) }
  ' SHA256SUMS || { echo "Missing exact SHA256SUMS entry for ${ARCHIVE_NAME}" >&2; exit 1; }
  test -s "${ARCHIVE_NAME}"
  gzip -t "${ARCHIVE_NAME}"
  sha256sum -c SHA256SUMS >/dev/null
)

# Pass MYSQL_PWD via environment name only (-e MYSQL_PWD) so the secret never enters process argv.
gzip -dc "${BACKUP_DIR}/${ARCHIVE_NAME}" | MYSQL_PWD="${MYSQL_ROOT_PASSWORD}" docker compose "${COMPOSE_ARGS[@]}" exec -T \
  -e MYSQL_PWD mysql \
  mysql -u root

echo "Restore verified and completed from ${BACKUP_DIR}/${ARCHIVE_NAME}. Restart application services cleanly to reload caches."
