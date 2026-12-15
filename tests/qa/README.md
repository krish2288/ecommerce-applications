# BREVIK Reusable Isolated QA Infrastructure & Test Runner

Maintains an isolated native QA environment on Windows without Docker, without touching development MySQL (`3306`), and with strict session-scoped PID and directory lifecycle guards.

## 1. Prerequisites
- **Windows PowerShell 5.1+**
- **Java 17+** (`BREVIK_JAVA_EXE` override supported; auto-discovers `JAVA_HOME`, `D:\dev-tools\java`, `C:\Program Files\Java`)
- **Node.js v22.22+ / v24 LTS** with `npm.cmd` (`BREVIK_NODE_EXE` override supported; auto-discovers `D:\dev-tools\node`, `C:\Program Files\nodejs`)
- **MySQL 8.0 Server binaries** (`mysqld.exe`, `mysql.exe`, `mysqladmin.exe` — `BREVIK_MYSQL_BIN` override supported)
- **Maven Wrapper** (`backend\mvnw.cmd`, resolves Apache Kafka `3.6.2` KRaft classpath automatically from `order-service` test dependencies on first run)

## 2. Isolated Topology & Port Mapping
- **Angular SPA Proxy (`tests/qa/spa-proxy.mjs`):** `127.0.0.1:4200` (proxies `/api/**` to Gateway `8080`)
- **Gateway Service:** `8080` (`CORS` restricted to `4200`, `GATEWAY_DOCS_PUBLIC=false` by default)
- **User / Catalog / Inventory / Order / Payment / Notification Services:** `8081`–`8086` (`-Xms32m`, `-Xmx112m..144m`, `-XX:+UseSerialGC` tuned for 8 GB hosts)
- **Native MySQL 8 QA Instance:** `127.0.0.1:3307` (`ecommerce_*_qa` schemas, ephemeral random password via `MYSQL_PWD`)
- **Native Kafka 3.6.2 KRaft:** broker `19092`, controller `19093` (started only when Kafka-enabled services run and `-SkipKafka` is not set)

## 3. Starting the QA Stack
Start the full isolated stack (automatically builds missing JARs/dist if `-BuildIfMissing` is supplied):
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Start-BrevikQaStack.ps1
```
Start only a targeted subset (for example auth + notification + gateway without Kafka):
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Start-BrevikQaStack.ps1 -Services user,notification,gateway,spa -SkipKafka
```

## 4. Running Automated Tests & Smoke Checks
Execute selectable verification modes via one entry point (`tests\qa\Invoke-BrevikTestRunner.ps1`):
- `backend-unit`: Standard Maven suite across all 7 modules + JAR packaging (`170` tests)
- `backend-mysql`: Isolated MySQL `3307` DB lifecycle + concurrency suite (`41` tests) + safe shutdown
- `frontend-unit`: Angular/Vitest unit suite (`460` tests) with JSON summary verification
- `frontend-build`: Angular production `ng build`
- `smoke`: Full isolated stack startup -> API & RBAC smoke checks (`tests/qa/smoke-check.mjs`) -> safe shutdown
- `e2e`: Full isolated stack startup -> Playwright cross-service browser suite (`tests/e2e/*.spec.mjs`, 6 scenarios) -> safe shutdown (requires one-time `npm.cmd install --ignore-scripts` inside `tests/e2e`, plus local Chrome/Edge, `%LOCALAPPDATA%\ms-playwright` Chromium, or `npx.cmd playwright install chromium` on fresh headless hosts)
- `recovery`: Full isolated stack startup -> Playwright & API failure-injection / recovery suite (`tests/e2e/recovery/*.spec.mjs`, using `tests/qa/Invoke-QaServiceControl.ps1`) -> safe shutdown (never alters host `3306`; restores stopped QA processes safely via session-tracked PIDs)
- `security`: Full isolated stack startup -> Playwright & API security / financial-safety verification suite (`tests/e2e/security/*.spec.mjs`, isolated QA stack & synthetic accounts only) -> safe shutdown
- `all`: Complete end-to-end execution of `backend-unit`, `backend-mysql`, `frontend-unit`, `frontend-build`, and `smoke` (`671` automated tests + build + `6` smoke checks; excludes browser `e2e`, `recovery`, and `security` unless invoked explicitly)

Examples:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Invoke-BrevikTestRunner.ps1 -Mode frontend-unit
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Invoke-BrevikTestRunner.ps1 -Mode backend-mysql
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Invoke-BrevikTestRunner.ps1 -Mode smoke
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Invoke-BrevikTestRunner.ps1 -Mode e2e
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Invoke-BrevikTestRunner.ps1 -Mode recovery
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Invoke-BrevikTestRunner.ps1 -Mode security
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Invoke-BrevikTestRunner.ps1 -Mode all
```

## 5. Reading Results
Reports are generated automatically (and git-ignored) under `tests\qa\.runtime\reports\`:
- `tests\qa\.runtime\reports\latest-summary.json` — machine-readable counts, durations, per-module Surefire stats, smoke results, and cleanup status
- `tests\qa\.runtime\reports\latest-report.md` — concise human-readable verification summary (never includes passwords, JWT secrets, or `Authorization` headers)

## 6. Safe Shutdown & Cleanup
Stop all QA-owned processes in reverse dependency order and remove `.brevik-qa-marker`-verified runtime state (safe and idempotent when repeated):
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Stop-BrevikQaStack.ps1
```
Pass `-KeepLogs` to preserve service logs into `tests\qa\.runtime\preserved-logs-<timestamp>\`.

If a test runner run aborts or retains `tests\qa\.runtime\runner-active` (or a custom `-RuntimeDir`) for post-failure diagnostics, pass `-RuntimeDir` explicitly when cleaning up:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\qa\Stop-BrevikQaStack.ps1 -RuntimeDir .\tests\qa\.runtime\runner-active -KeepLogs
```

## 7. Isolation & Troubleshooting
- **Port & Runner Ownership Conflicts:** `Start-BrevikQaStack.ps1` refuses to start if any requested port (`3307`, `4200`, `8080`–`8086`, `19092`, `19093`) is occupied and never kills unrelated processes. Override ports via `-MysqlPort`, `-GatewayPort`, `-SpaPort`, `-KafkaPort`, `-KafkaControllerPort`. `Invoke-BrevikTestRunner.ps1` acquires an atomic single-runner ownership lock (`tests\qa\.runtime\runner-active.json`) so competing runner invocations fail closed instead of corrupting shared runtime state or Surefire reports.
- **PID & Filesystem Safety:** `Stop-BrevikQaStack.ps1` validates `ProcessId`, process start timestamp, and literal session path before terminating any process, and refuses to delete any folder missing `.brevik-qa-marker`. Process registration failures automatically roll back newly launched processes.
- **Partial Startup Failures:** If any boot step fails, partial-failure cleanup automatically stops launched processes and saves logs under `tests\qa\.runtime\preserved-logs-<timestamp>\`.
- **Development DB & MySQL Config Isolation:** Port `3306` is rejected immediately across startup, runner, and service-control entry points, root `.env` overrides are disabled (`--spring.config.import=`), and all QA MySQL server/client invocations pass `--no-defaults` as the first argument to prevent inheriting host `my.ini`/`my.cnf` defaults.
