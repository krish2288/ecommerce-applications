#!/bin/sh
# Run in a subshell so set -eu, MYSQL_PWD, and helpers never leak if sourced by the MySQL entrypoint.
(
  set -eu

  : "${MYSQL_ROOT_PASSWORD:?MYSQL_ROOT_PASSWORD must be set}"
  : "${MYSQL_APP_USER:?MYSQL_APP_USER must be set}"
  : "${MYSQL_APP_PASSWORD:?MYSQL_APP_PASSWORD must be set}"
  export MYSQL_PWD="${MYSQL_ROOT_PASSWORD}"

  sql_escape() {
    printf '%s' "$1" | sed "s/\\\\/\\\\\\\\/g; s/'/''/g"
  }

  validate_ident() {
    case "$1" in
      ''|*[!A-Za-z0-9_]*)
        printf 'Invalid MySQL identifier: %s\n' "$1" >&2
        exit 1
        ;;
    esac
  }

  USER_DB="${MYSQL_USER_DB:-ecommerce_user}"
  CATALOG_DB="${MYSQL_CATALOG_DB:-ecommerce_catalog}"
  INVENTORY_DB="${MYSQL_INVENTORY_DB:-ecommerce_inventory}"
  ORDER_DB="${MYSQL_ORDER_DB:-ecommerce_order}"
  PAYMENT_DB="${MYSQL_PAYMENT_DB:-ecommerce_payment}"
  NOTIFICATION_DB="${MYSQL_NOTIFICATION_DB:-ecommerce_notification}"

  for db in "${USER_DB}" "${CATALOG_DB}" "${INVENTORY_DB}" "${ORDER_DB}" "${PAYMENT_DB}" "${NOTIFICATION_DB}"; do
    validate_ident "${db}"
  done

  SAFE_APP_USER="$(sql_escape "${MYSQL_APP_USER}")"
  SAFE_APP_PASS="$(sql_escape "${MYSQL_APP_PASSWORD}")"

  mysql -u root <<-EOSQL
    CREATE DATABASE IF NOT EXISTS \`${USER_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    CREATE DATABASE IF NOT EXISTS \`${CATALOG_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    CREATE DATABASE IF NOT EXISTS \`${INVENTORY_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    CREATE DATABASE IF NOT EXISTS \`${ORDER_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    CREATE DATABASE IF NOT EXISTS \`${PAYMENT_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    CREATE DATABASE IF NOT EXISTS \`${NOTIFICATION_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

    CREATE USER IF NOT EXISTS '${SAFE_APP_USER}'@'%' IDENTIFIED BY '${SAFE_APP_PASS}';
    GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER, REFERENCES ON \`${USER_DB}\`.* TO '${SAFE_APP_USER}'@'%';
    GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER, REFERENCES ON \`${CATALOG_DB}\`.* TO '${SAFE_APP_USER}'@'%';
    GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER, REFERENCES ON \`${INVENTORY_DB}\`.* TO '${SAFE_APP_USER}'@'%';
    GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER, REFERENCES ON \`${ORDER_DB}\`.* TO '${SAFE_APP_USER}'@'%';
    GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER, REFERENCES ON \`${PAYMENT_DB}\`.* TO '${SAFE_APP_USER}'@'%';
    GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER, REFERENCES ON \`${NOTIFICATION_DB}\`.* TO '${SAFE_APP_USER}'@'%';
    FLUSH PRIVILEGES;
EOSQL
)
