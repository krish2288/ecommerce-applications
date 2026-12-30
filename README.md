# BREVIK

[![Continuous Integration](https://github.com/krish2288/ecommerce-applications/actions/workflows/ci.yml/badge.svg)](https://github.com/krish2288/ecommerce-applications/actions/workflows/ci.yml)
[![QA & Security Checks](https://github.com/krish2288/ecommerce-applications/actions/workflows/qa-and-security.yml/badge.svg)](https://github.com/krish2288/ecommerce-applications/actions/workflows/qa-and-security.yml)
[![Java 17](https://img.shields.io/badge/Java-17-ED8B00?logo=openjdk&logoColor=white)](https://adoptium.net/)
[![Spring Boot 4.1.4](https://img.shields.io/badge/Spring%20Boot-4.1.4-6DB33F?logo=springboot&logoColor=white)](https://spring.io/projects/spring-boot)
[![Angular 22](https://img.shields.io/badge/Angular-22.3-DD0031?logo=angular&logoColor=white)](https://angular.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

BREVIK is a full-stack, event-driven e-commerce platform built with seven Spring Boot microservices, a reactive Spring Cloud Gateway, Apache Kafka, MySQL (database-per-service), and a standalone zoneless Angular 22 frontend.

The repository focuses on real distributed-systems concerns: pessimistic stock locking, idempotent order/payment/refund mutations, transactional outbox publishing, compensating inventory releases, strict service-to-service boundaries, containerized TLS deployment, and automated security/recovery testing.

> **Important scope disclosure:** Payment settlement and external email/SMS notifications use **simulated adapters** for safe local, portfolio, and CI execution. No live payment processor, SMS provider, or public cloud deployment is active.

---

## Table of Contents

- [Key Features](#key-features)
- [System Architecture](#system-architecture)
- [Project Workflow](#project-workflow)
- [Technology Stack](#technology-stack)
- [Microservices Overview](#microservices-overview)
- [Engineering Design](#engineering-design)
- [Security](#security)
- [Repository Structure](#repository-structure)
- [Getting Started](#getting-started)
- [API Documentation](#api-documentation)
- [Testing and Quality Assurance](#testing-and-quality-assurance)
- [CI/CD and Deployment](#cicd-and-deployment)
- [Performance and Reliability](#performance-and-reliability)
- [Contributing](#contributing)
- [License](#license)
- [Author](#author)

---

## Key Features

### Implemented Storefront & Customer Flows

- **Authentication & Profile:** Registration, JWT sign-in, session expiration handling, and authenticated profile management (`/auth/login`, `/auth/register`, `/account/profile`).
- **Product Discovery:** Category browsing, filtered catalog listing, sorting, pagination, keyword search, and product detail views with live stock availability checks (`/`, `/catalog`, `/catalog/search`, `/products/:id`).
- **Shopping Cart & Checkout:** Server-backed cart synchronized across header badge, drawer, and cart page; isolated Buy Now checkout; INR pricing with product-specific GST-inclusive calculation and shipping thresholds; idempotent order creation (`/cart`, `/checkout`, `/checkout/order/:orderId`).
- **Simulated Payments & Receipts:** Order-eligibility validation, idempotent simulated `CARD`/`UPI`/`NET_BANKING` settlement, retry-event recovery (`202 Accepted`), and printable receipts with refund adjustments (`/checkout/payment/:orderId`, `/orders/:orderId/confirmation`).
- **Account History & Notifications:** Paginated order history, pre-settlement self-cancellation, payment/refund history, and in-app notification inbox with unread count badge, type/unread filters, and mark-read/mark-all-read (`/account/orders`, `/account/payments`, `/account/notifications`).

### Implemented Admin Operations (`/admin/**`)

- **Operational Overview:** Role-protected dashboard aggregating independent domain counts across products, categories, orders, inventory, payments, and notifications.
- **Catalog Management:** Product creation/editing (immutable SKU), soft-deactivation, and category CRUD with `DUPLICATE_SKU`, `INACTIVE_CATEGORY`, and `CATEGORY_IN_USE` protections.
- **Inventory Operations:** Stock replenishment, reorder threshold updates, warehouse location management, low-stock views, and server-side pagination. The overview requests five low-stock rows and uses the full result count. Inventory searches filter before paging while stock totals and warehouse choices cover all records.
- **Inventory search.** A nonempty search uses admin-only `POST /api/products/name-matches` to find active products by literal name across the catalog. The query returns IDs and names only. When more than 500 names match, the UI prompts for a narrower term and shows only SKU, ID and warehouse matches. The 500-product preview used for provisioning stays separate.
- **Order Fulfillment:** Enforced lifecycle transitions (`ALLOWED_TRANSITIONS`) with safeguards preventing cancellation of paid orders and fulfillment-vs-refund race fences.
- **Payments, Refunds & Notification Ops:** Filtered payment inspection, idempotent partial/full simulated refunds with balance checks, and failed notification retry management (max 3 attempts).

### Simulated / External Integrations

| Capability                                   | Implementation Status                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------- |
| In-app storefront, cart, orders, stock, RBAC | **Implemented** (MySQL + Kafka)                                                       |
| Payment gateway charging & refunds           | **Simulated adapter** (`PAYMENT_SIMULATED_GATEWAY_ENABLED`, no real money movement)   |
| Email / SMS delivery                         | **Simulated adapter** (`NOTIFICATION_SIMULATED_ENABLED`, in-app inbox is real)        |
| Cloud hosting & custom domain                | **Infrastructure defined** (Compose + Caddy TLS + CD workflow; not publicly deployed) |

---

## System Architecture

```mermaid
flowchart LR
    Client["Browser Client"] -->|HTTPS 443| Caddy["Caddy 2.11.9<br/>Optional TLS Overlay"]
    Caddy -->|HTTP 8080| Nginx["Angular 22 + Nginx 1.30<br/>Static Assets and API Proxy"]
    Client -.->|Direct HTTP 80 without TLS| Nginx
    Nginx -->|HTTP/1.1 Keepalive| GW["gateway-service :8080<br/>Spring Cloud Gateway"]

    subgraph Internal["Private Docker Network"]
        GW --> US["user-service :8081"]
        GW --> CS["catalog-service :8082"]
        GW --> IS["inventory-service :8083"]
        GW --> OS["order-service :8084"]
        GW --> PS["payment-service :8085"]
        GW --> NS["notification-service :8086"]

        OS -.->|Sync REST| CS
        OS -.->|Sync REST| IS
        OS -.->|REST + Internal Token| PS
        PS -.->|REST + Internal Token| OS

        OS <-->|Events| K[("Apache Kafka 4.3.2<br/>KRaft Broker :9092")]
        IS <-->|Events| K
        PS <-->|Events| K
        K -->|Events| NS

        US --> DB1[("ecommerce_user")]
        CS --> DB2[("ecommerce_catalog")]
        IS --> DB3[("ecommerce_inventory")]
        OS --> DB4[("ecommerce_order")]
        PS --> DB5[("ecommerce_payment")]
        NS --> DB6[("ecommerce_notification")]
    end
```

- **Synchronous REST:** Client traffic enters through Nginx and `gateway-service` (JWT validation, CORS, header sanitization, edge RBAC). `order-service` performs bounded-timeout `RestClient` lookups against `catalog-service`, `inventory-service`, and `payment-service`; `payment-service` coordinates payment claims and fulfillment fences with `order-service` over `/api/internal/**` using a shared internal secret header.
- **Asynchronous Event-Driven Messaging:** Order creation, inventory reservation/release/deduction, payment settlement/failure, and refund outcomes publish via Kafka topics (`order-events`, `inventory-events`, `payment-events`) backed by per-service transactional outbox tables.
- **Database Isolation:** All six schemas run inside MySQL with Flyway-managed migrations and `spring.jpa.open-in-view: false`. No service reads another service's database tables directly.

---

## Project Workflow

### Customer Purchase Journey

`Product Discovery → Cart → Checkout → Inventory Reservation → Payment → Order Confirmation → Notification`

```mermaid
sequenceDiagram
    actor User
    participant UI as Angular SPA
    participant GW as API Gateway
    participant Ord as order-service
    participant Inv as inventory-service
    participant Pay as payment-service
    participant K as Kafka
    participant Not as notification-service

    User->>UI: Add product & submit checkout
    UI->>GW: POST /api/orders (Idempotency-Key)
    GW->>Ord: Forward with verified JWT
    Ord->>Ord: Persist PENDING order + outbox event
    Ord-->>UI: 201 Created (orderId, PENDING)

    Ord->>K: Publish order-events (ORDER_CREATED)
    K->>Inv: Consume ORDER_CREATED
    Inv->>Inv: Row-lock & reserve stock + outbox event
    Inv->>K: Publish inventory-events (INVENTORY_RESERVED)
    K->>Ord: Mark order inventoryStatus=RESERVED
    K->>Not: Record customer notification

    User->>UI: Select CARD / UPI / NET_BANKING
    UI->>GW: POST /api/payments (Idempotency-Key)
    GW->>Pay: Forward with verified JWT
    Pay->>Ord: Acquire payment claim (/api/internal/orders/...)
    Pay->>Pay: Execute simulated settlement + outbox event
    Pay->>K: Publish payment-events (PAYMENT_COMPLETED)

    K->>Ord: Mark CONFIRMED / COMPLETED
    Ord->>K: Publish order-events (ORDER_CONFIRMED)
    K->>Inv: Deduct reserved stock (idempotent)
    Inv->>K: Publish inventory-events (INVENTORY_DEDUCTED)
    K->>Ord: Mark inventoryStatus=CONFIRMED
    K->>Not: Record confirmation notification
```

### Order Lifecycle, Cancellation & Refunds

- **Standard Fulfillment Progression:** `PENDING` → `CONFIRMED` → `PROCESSING` → `SHIPPED` → `OUT_FOR_DELIVERY` → `DELIVERED` (enforced by `ALLOWED_TRANSITIONS` in `OrderService`).
- **Pre-Settlement Cancellation:** Unpaid eligible orders can be cancelled (`CANCELLED`). Cancellation writes a durable pre-reservation `CANCELLED` tombstone in `inventory-service` so delayed `ORDER_CREATED` events cannot reserve stock after cancellation; already-reserved units are released back to `available_quantity`.
- **Payment-vs-Cancellation Protection:** `order-service` enforces a pessimistic `FOR UPDATE` payment-claim mutex (`NONE`, `ACTIVE`, `COMPLETED`, `FAILED`, `UNKNOWN`) preventing concurrent settlement and cancellation.
- **Simulated Refunds & Fulfillment Fence:** Admin refunds validate remaining refundable balance and global idempotency keys. `payment-service` and `order-service` coordinate a fulfillment fence token so delayed full refunds cannot conflict with concurrent order fulfillment transitions.
- **Failure Recovery:** If Kafka publishing fails after committing a payment, `POST /api/payments` returns `202 Accepted` and customers/UI can trigger `POST /api/payments/{id}/retry-event`. Background outbox pollers retry unpublished events with manual consumer offset acknowledgment (`manual_immediate`).

---

## Technology Stack

| Layer                         | Technology & Verified Version                                                                                                                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Frontend**                  | Angular `22.3.3` (`@angular/cli` `22.3.1`, `@angular/cdk` `22.3.3`, standalone, zoneless, Signals, `OnPush`), TypeScript `6.0.3`, RxJS `7.8.2`, GSAP `3.15.1` (homepage only), SCSS                                                     |
| **Backend**                   | Java `17` (`Eclipse Temurin 17`), Spring Boot `4.1.4`, Spring Cloud `2025.1.6`, Spring Cloud Gateway Server WebFlux `5.0.6`, Spring Data JPA / Hibernate, Spring Security, Spring Validation, Springdoc OpenAPI `3.1.1`, Maven Wrapper `3.9.16` |
| **Database**                  | MySQL `8.4` LTS (production Compose, rebuilt `gosu 1.19` on Go `1.27.5`), Flyway migrations, HikariCP                                                                                                                                   |
| **Messaging**                 | Apache Kafka `4.3.2` (KRaft production Compose; `kafka-clients` `4.2.2` in services; `confluentinc/cp-kafka:7.5.0` + ZooKeeper `7.5.0` in local dev Compose)                                                                            |
| **Security**                  | Auth0 `java-jwt 4.6.2` (signed JWT with session revocation), internal token filter, RBAC, Nginx security headers & CSP, `at.yawk.lz4:lz4-java:1.11.4`, `org.xerial.snappy:snappy-java:1.1.10.9`                                                          |
| **Proxy & TLS**               | Nginx `1.30-alpine` (`nginx/nginx-unprivileged`), Caddy `2.11.9-alpine` (rebuilt with Go `1.27.5`, `x/net@v0.64.0`, `compress@v1.20.3`)                                                                                                 |
| **Container / Ops**           | Docker multi-stage non-root builds (`Dockerfile`), Docker Compose (`prod` + optional `tls` overlay), Bash backup/restore/smoke scripts                                                                                                  |
| **Testing**                   | Vitest `5.1.2` + `jsdom` `31.2.0`, Playwright `1.66.0`, JUnit / Spring Boot Test / `MockMvc` / `WebFluxTest`, isolated MySQL concurrency test group                                                                                     |
| **CI/CD & Security Scanning** | GitHub Actions (`ci.yml`, `qa-and-security.yml`, `prod-stack-validation.yml`, `cd.yml`), Trivy `v0.77.0`, `npm audit`, GHCR                                                                                                             |

---

## Microservices Overview

All seven backend services bind internal container ports on the isolated Docker network (`internal: true`) and are **not** published directly to the host in production Compose.

| Service                | Responsibilities                                                                               | Internal Port | Database Schema          | Primary Communication                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------- | ------------: | ------------------------ | -------------------------------------------------------------------- |
| `gateway-service`      | Reactive routing, JWT verification, CORS, header sanitization, edge RBAC                       |        `8080` | None                     | WebFlux/Netty REST proxy (publicly reachable only via Nginx `/api/`) |
| `user-service`         | Registration, login, JWT issuance, profile reads/updates                                       |        `8081` | `ecommerce_user`         | REST via Gateway                                                     |
| `catalog-service`      | Products, categories, search/filter/sort, soft-deactivation                                    |        `8082` | `ecommerce_catalog`      | REST via Gateway; queried by `order-service`                         |
| `inventory-service`    | Stock balances, reservations, low-stock checks, paged admin view, Kafka reserve/release/deduct |        `8083` | `ecommerce_inventory`    | REST + Kafka (`order-events`, `inventory-events`)                    |
| `order-service`        | Cart, checkout pricing (INR/GST), idempotent orders, payment claims, cancellation, lifecycle   |        `8084` | `ecommerce_order`        | REST + Kafka (`order-events`, `inventory-events`, `payment-events`)  |
| `payment-service`      | Simulated settlement, `202` dispatch recovery, refunds, fulfillment fence                      |        `8085` | `ecommerce_payment`      | REST + Kafka (`order-events`, `payment-events`)                      |
| `notification-service` | Kafka consumer, in-app inbox, unread counts, simulated delivery & retry                        |        `8086` | `ecommerce_notification` | REST + Kafka (`order-events`, `payment-events`, `inventory-events`)  |

In the production Compose stack, only `frontend` (port `80`, or `caddy` on ports `80`/`443` when the TLS overlay is active) binds host ports.

---

## Engineering Design

- **Database-per-Service & Flyway Validation:** Each stateful microservice owns its schema with versioned Flyway migrations and `spring.jpa.hibernate.ddl-auto: validate` plus `spring.jpa.open-in-view: false`.
- **Transactional Outbox Pattern:** `inventory-service`, `order-service`, and `payment-service` persist domain events inside the same database transaction as state updates (`inventory_outbox_events`, `order_outbox_events`, `payment_outbox_events`) with composite `(status, next_retry_at)` indexes and scheduled polling (`fixedDelayString = "${app.outbox.retry-delay-ms:5000}"`).
- **Idempotency & Duplicate Prevention:** `Idempotency-Key` headers guard order creation, payment execution, and refunds, backed by database uniqueness constraints (`orders` `(customer_id, idempotency_key)`, `payment_refunds` global key, `inventory_reservations` `reservation_key`).
- **Pessimistic Concurrency Control:** `SELECT ... FOR UPDATE` locks protect stock adjustments/reservations, cart updates, order cancellation/payment claims, and category deactivation races against concurrent assignments.
- **Compensating Actions & Fencing:** Inventory release on cancellation, pre-reservation `CANCELLED` tombstones for out-of-order Kafka messages, and monotonic fulfillment fence tokens between `order-service` and `payment-service`.
- **Single-Query & Paginated Data Access:** Grouped `GROUP BY` order/payment stats queries, `LEFT JOIN FETCH` on `CartRepository.findByCustomerId` (avoiding extra SELECTs while preserving `FetchType.EAGER` and lock semantics), and paged inventory reads (maximum 100 rows, allowlisted sorting). The admin screen uses read-only `POST /api/inventory/paged` with separate lists of up to 500 IDs for product-name matches and provisioning checks. The drawer checks up to 50 search candidates with `POST /api/inventory/provisioned`. Both avoid per-product requests. Legacy GET routes remain available.
- **Lean Packaging & Upstream Pooling:** `gateway-service` excludes unused transitive `bcprov-jdk18on` and `netty-codec-http3` (plus its five OS-specific `netty-codec-native-quic` binaries). Nginx configures `upstream gateway_backend` with `zone`, `resolve` (`127.0.0.11`), and `keepalive 16`.
- **Resilience Controls:** Bounded `connect`/`read` timeouts on `RestClient` and Gateway Netty clients, graceful shutdown (`20s` drain / `25s` Compose stop period), readiness/liveness probes, manual Kafka offset acknowledgment, and tab-scoped frontend reconciliation for uncertain mutations.

_(Patterns not present in this repository—such as CQRS, Event Sourcing, or Resilience4j Circuit Breakers—are intentionally omitted.)_

---

## Security

### Implemented Controls

- **JWT Authentication:** All seven services compile the same [access token verifier](backend/shared-security/src/main/java/com/ecommerce/security/AccessTokenVerifier.java). The Base64-decoded `JWT_SECRET` selects HS256 (32–47 bytes), HS384 (48–63 bytes), or HS512 (64+ bytes). Startup fails for missing, invalid or shorter keys. Only signed, uncompressed tokens with an expiration and identity claims are accepted.
- **Current session:** The user service issues a unique session ID per sign-in. POST `/api/auth/logout` revokes that session in MySQL until token expiry. Older tokens without a session ID require a fresh login. The user service checks account status, role, email and revocation directly. For other authenticated routes the gateway asks the private user service before forwarding, with a two-second timeout. An unavailable session check prevents forwarding. Downstream services must remain private.
- **Login and registration limits:** Each fixed minute allows 10 login and 4 registration attempts per normalized email, with separate site-wide limits of 120 and 60 for the single demo. Validated requests count before password processing. HTTP 429 includes `Retry-After`. Counters persist in MySQL. No external cache is required.
- **Defense-in-Depth RBAC:** Both `gateway-service` and all six downstream services independently validate Bearer JWTs and enforce `ADMIN` vs. `CUSTOMER` access and ownership checks.
- **Edge Header Sanitization & Internal Auth:** `CorrelationAndSanitizationFilter` strips client-supplied `X-User-Id`, `X-User-Role`, `X-User-Email`, and `X-Internal-Service-Token` headers. `/api/internal/**` is blocked at both Nginx (`404`) and Gateway (`denyAll()`) and verified by `InternalServiceAuthenticationFilter`.
- **Network Isolation & Least-Privilege DB:** Production Compose isolates MySQL, Kafka, and all seven Java services on `internal: true`. `01-init-databases.sh` creates least-privilege application grants scoped to the six schemas.
- **Reverse Proxy Hardening & Compression Boundary:** Non-root containers (`UID 101` Nginx, `UID 10001` Java, `appuser` Kafka), read-only root filesystems with bounded `tmpfs`, `cap_drop: [ALL]`, `no-new-privileges:true`, security headers (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy`). Production API docs (`/v3/api-docs`, `/swagger-ui`), `/actuator`, and `/api/internal` return `404` at Nginx. `gzip_proxied any;` compresses static JS/CSS/SVG behind Caddy while `gzip off;` inside `location ^~ /api/` keeps API responses uncompressed.
- **HTTPS & Vulnerability Gates:** Optional Caddy TLS overlay (`80`/`443` redirect and automatic certs). Pinning Trivy `v0.77.0` with fail-closed container and dependency scans, plus hardened base images (`brevik-mysql`, `brevik-kafka`, `brevik-caddy`).

### Recommended Production Hardening (Before Commercial Launch)

- Replace simulated payment and email/SMS adapters with real PCI-compliant and verified messaging providers.
- Store secrets in a managed secret manager (e.g., AWS Secrets Manager / SSM Parameter Store) and enforce TLS on internal MySQL/Kafka links in multi-host setups.
- Move from single-host Compose to managed Multi-AZ database/messaging with automated off-host backups, rate limiting, and centralized observability/alerting.

---

## Repository Structure

```text
ecommerce-applications/
├── .github/
│   ├── scripts/                 # Shared image build & Trivy scan scripts
│   └── workflows/               # ci.yml, qa-and-security.yml, prod-stack-validation.yml, cd.yml
├── backend/
│   ├── pom.xml                  # Multi-module Maven parent POM (Spring Boot 4.1.4)
│   ├── mvnw / mvnw.cmd          # SHA-256-verified Maven Wrapper 3.9.16
│   ├── Dockerfile               # Multi-stage non-root Java 17 image build
│   ├── shared-api/              # Flat pagination response for the five paginated services
│   ├── shared-security/         # Access token verifier compiled into all seven services
│   ├── gateway-service/         # Reactive API Gateway (8080)
│   ├── user-service/            # Auth & profiles (8081)
│   ├── catalog-service/         # Products & categories (8082)
│   ├── inventory-service/       # Stock & reservations (8083)
│   ├── order-service/           # Cart, checkout & orders (8084)
│   ├── payment-service/         # Simulated payments & refunds (8085)
│   └── notification-service/    # Inbox & simulated delivery (8086)
├── frontend/
│   ├── Dockerfile               # Multi-stage Angular 22 + Nginx 1.30 image build
│   ├── nginx/                   # nginx.conf, default.conf, security-headers.conf
│   ├── public/                  # Local product/category WebP imagery & WOFF2 fonts
│   └── src/app/                 # core/, shared/, layouts/, features/
├── infrastructure/
│   ├── database/                # Local MySQL schema init script
│   ├── docker/                  # Dev & prod Compose, TLS overlay, hardened Dockerfiles
│   └── ops/                     # backup-mysql.sh, restore-mysql.sh, smoke-check.sh
├── tests/
│   ├── e2e/                     # Playwright E2E, recovery & security specs
│   └── qa/                      # Isolated local Windows/Linux QA runners & helpers
├── docs/                        # Supporting architecture notes
├── .env.example                 # Local development environment template
├── LICENSE                      # MIT License
└── README.md
```

---

## Getting Started

### Prerequisites

- **Git**
- **Java 17** (Eclipse Temurin JDK 17 recommended)
- **Node.js 24 LTS** (Angular 22 requires `^22.22.3 || ^24.15.0 || >=26.0.0`) & npm
- **Docker Engine + Docker Compose v2** (for containerized stack or local Kafka)
- **MySQL 8.x** (when running backend services directly outside Compose)

### 1. Clone & Configure Environment

```bash
git clone https://github.com/krish2288/ecommerce-applications.git
cd ecommerce-applications
```

For **local development**:

```bash
cp .env.example .env
```

Edit `.env` and replace placeholder values (`MYSQL_APP_PASSWORD`, `JWT_SECRET`, `INTERNAL_SERVICE_SECRET`) with strong local secrets. Never commit `.env`.

### 2. Option A — Production-Style Container Stack (Docker Compose)

```bash
cp infrastructure/docker/.env.prod.example infrastructure/docker/.env.prod
```

Populate required secrets in `infrastructure/docker/.env.prod` (e.g., `openssl rand -base64 32` for `JWT_SECRET`, `openssl rand -hex 24` for `INTERNAL_SERVICE_SECRET`, strong passwords for `MYSQL_ROOT_PASSWORD` and `MYSQL_APP_PASSWORD`, and your real `CORS_ALLOWED_ORIGINS`).

Build and start the 10-container stack:

```bash
docker compose \
  -f infrastructure/docker/docker-compose.prod.yml \
  --env-file infrastructure/docker/.env.prod \
  up -d --build --wait
```

Optional HTTPS TLS overlay (requires DNS pointing to your host for Let's Encrypt):

```bash
BREVIK_DOMAIN=shop.example.com docker compose \
  -f infrastructure/docker/docker-compose.prod.yml \
  -f infrastructure/docker/docker-compose.tls.yml \
  --env-file infrastructure/docker/.env.prod \
  up -d --build --wait
```

Access URLs (production Compose):

- **Storefront & API Proxy:** `http://localhost` (or `https://shop.example.com` with TLS overlay)
- **Health Check (Nginx):** `http://localhost/nginx-health`

### 3. Option B — Local Development (Backend + Angular + Dev Kafka)

1. Initialize local MySQL schemas using `infrastructure/database/init-databases.sql` (update the placeholder user/password first).
2. Start local Kafka + ZooKeeper (`127.0.0.1:9092` / `2181`):
   ```bash
   docker compose -f infrastructure/docker/docker-compose.yml up -d
   ```
3. Build and run each backend service from `backend/` using the Maven Wrapper (e.g., `user-service`, `catalog-service`, `inventory-service`, `order-service`, `payment-service`, `notification-service`, `gateway-service`):
   ```bash
   cd backend
   ./mvnw -B -pl user-service spring-boot:run
   ```
   _(On Windows PowerShell, use `.\mvnw.cmd`.)_
4. Install and start the Angular frontend (`http://localhost:4200`):
   ```bash
   cd frontend
   npm ci --ignore-scripts
   npm start
   ```

For automated isolated local QA execution on Windows/Linux without touching port `3306`, see [tests/qa/README.md](tests/qa/README.md).

### 4. Shutdown and Cleanup

Stop containers while preserving database and Kafka data volumes:

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file infrastructure/docker/.env.prod down
```

> **Destructive cleanup warning:** Adding `-v` (`down -v`) **permanently deletes** `mysql_data`, `kafka_data`, and (if TLS overlay is active) `caddy_data`/`caddy_config` volumes, wiping all persisted orders, users, inventory, and TLS certificates. Use only for disposable test stacks.

---

## API Documentation

In **development** (`SPRING_PROFILES_ACTIVE=dev`, `GATEWAY_DOCS_PUBLIC=true`), Springdoc OpenAPI specs are proxied through API Gateway:

- `http://localhost:8080/v3/api-docs/user`
- `http://localhost:8080/v3/api-docs/catalog`
- `http://localhost:8080/v3/api-docs/inventory`
- `http://localhost:8080/v3/api-docs/order`
- `http://localhost:8080/v3/api-docs/payment`
- `http://localhost:8080/v3/api-docs/notification`

In **production** (`SPRING_PROFILES_ACTIVE=prod`), `api-docs` and `swagger-ui` are disabled across all services, `GATEWAY_DOCS_PUBLIC=false`, and Nginx returns `404` for `/v3/api-docs`, `/swagger-ui`, `/actuator`, and `/api/internal`.

### Representative Endpoint Groups

| Base Path (via Gateway)                                                           | Service                             | Access Level                                                                                                     |
| --------------------------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/register`, `POST /api/auth/login`                                 | `user-service`                      | Public                                                                                                           |
| `GET/PUT /api/users/me`                                                           | `user-service`                      | Authenticated (`CUSTOMER` / `ADMIN`)                                                                             |
| `GET /api/products/**`, `GET /api/categories/**`                                  | `catalog-service`                   | Public (`POST`/`PUT`/`PATCH`/`DELETE` require `ADMIN`)                                                           |
| `GET /api/inventory/{productId}`, `GET /api/inventory/check/{productId}`          | `inventory-service`                 | Public                                                                                                           |
| `GET /api/inventory`, `/paged`, `/low-stock`, `POST /paged`, `POST /provisioned`, stock mutations              | `inventory-service`                 | `ADMIN` only                                                                                                     |
| `/api/cart/**`                                                                    | `order-service`                     | Authenticated owner                                                                                              |
| `POST /api/orders`, `GET /api/orders/my`, `/{id}`, `PUT /{id}/cancel`             | `order-service`                     | Authenticated owner (`GET /api/orders`, `/stats`, `PUT /{id}/status` require `ADMIN`)                            |
| `POST /api/payments`, `/{id}/retry-event`, `GET /my`, `/{id}`, `/order/{orderId}` | `payment-service`                   | Authenticated owner (`GET /api/payments`, `/stats`, `/{id}/refunds/lookup`, `POST /{id}/refund` require `ADMIN`) |
| `GET /api/notifications/**`, `PUT/PATCH /{id}/read`, `/read-all`                  | `notification-service`              | Authenticated owner (`GET /admin`, `POST /{id}/retry` require `ADMIN`)                                           |
| `/api/internal/**`                                                                | `order-service` / `payment-service` | **Denied publicly** (internal shared-token service-to-service only)                                              |

---

## Testing and Quality Assurance

| Suite                                    | Command                                                                                          | Scope                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Backend unit & security tests**        | `cd backend && ./mvnw -B package`                                                                | Standard JUnit, `MockMvc`, `WebFluxTest`, and executable JAR packaging across all 7 services (`mysql-concurrency` excluded by default)                   |
| **Real MySQL concurrency tests**         | `cd backend && ./mvnw -B -Dgroups=mysql-concurrency -DexcludedGroups= -Dqa.mysql.port=3307 test` | InnoDB pessimistic locking, cart/inventory/order/refund race tests against an isolated MySQL `8.4` instance on port `3307`                               |
| **Frontend unit & component tests**      | `cd frontend && npm test -- --watch=false`                                                       | Vitest + `jsdom` suite across components, stores, guards, and utilities                                                                                  |
| **Frontend production build**            | `cd frontend && npm run build`                                                                   | Angular AOT production build with budget checks                                                                                                          |
| **Playwright E2E / recovery / security** | `cd tests/e2e && npm run test:e2e`                                                               | Cross-service browser flows, failure recovery, and auth/financial safety checks (expects running QA stack; see [tests/qa/README.md](tests/qa/README.md)) |
| **Production smoke check**               | `BASE_URL=http://localhost bash infrastructure/ops/smoke-check.sh`                               | Edge routing, headers, and restricted path checks (`SMOKE_CA_CERT` / `SMOKE_RESOLVE` supported for trusted HTTPS)                                        |

_(Run `./mvnw.cmd` and `npm.cmd` on Windows PowerShell where `.ps1` script execution is restricted.)_

---

## CI/CD and Deployment

| Workflow                                                                 | Trigger                        | Purpose                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ci.yml](.github/workflows/ci.yml)                                       | Push / PR to `main`, manual    | Backend build & standard tests (Java 17), real MySQL `8.4` concurrency tests (`3307`), frontend Vitest & Angular production build (Node 24)                                                                                                                                                                                                                   |
| [qa-and-security.yml](.github/workflows/qa-and-security.yml)             | Push / PR to `main`, weekly, manual | Isolated Linux stack startup, live Playwright E2E/recovery/security suites, Trivy & `npm audit` scans                                                                                                                                                                                                                                                         |
| [prod-stack-validation.yml](.github/workflows/prod-stack-validation.yml) | Manual (`workflow_dispatch`)   | Builds & Trivy-scans all 11 images (8 app + MySQL + Kafka + Caddy), validates base + TLS Compose, private network isolation, Flyway, MySQL atomic backup/tamper-reject/restore, restart persistence, Nginx gzip/no-gzip boundaries, bounded HTTPS benchmark, Kafka offset advancement/lag, private authenticated JVM/Hikari metrics, and cgroup v2 OOM checks |
| [cd.yml](.github/workflows/cd.yml)                                       | Manual (`deploy` / `rollback`) | OIDC-based GHCR build/scan/push and bounded SSM rollout infrastructure                                                                                                                                                                                                                                                                                        |

**Deployment Status:** Automated CI, image security scanning, and containerized production-stack validation workflows are implemented. **No live public cloud environment is currently provisioned or running.**

---

## Performance and Reliability

- **Bounded Container Limits (`docker-compose.prod.yml` + `docker-compose.tls.yml`):** Combined `mem_limit` ceiling across 11 containers is `3,760 MiB` (`512m` MySQL, `512m` Kafka, `320m–416m` per Java service, `64m` Nginx, `64m` Caddy).
- **JVM & Runtime Tuning:** `MALLOC_ARENA_MAX=2`, `UseSerialGC`, `MaxMetaspaceSize=128m`, `CompressedClassSpaceSize=64m`, `ReservedCodeCacheSize=64m`, `MaxDirectMemorySize=32m` (`48m` Gateway), `-Xss512k`, `-XX:+ExitOnOutOfMemoryError`, Tomcat `32/4` threads, HikariCP `max=5 / min-idle=1`, MySQL `--innodb-buffer-pool-size=128M` / `--performance-schema=OFF`, Kafka `-Xms192m -Xmx256m` broker + `-Xms32m -Xmx64m` `UseSerialGC` healthcheck.
- **Verified Hosted Validation Results ([`prod-stack-validation.yml`](.github/workflows/prod-stack-validation.yml), run [`50437210228`](https://github.com/krish2288/ecommerce-applications/actions/runs/50437210228)):**
  - `54/54` runtime checks passed (base + TLS stack, private networking, Flyway, MySQL backup/tamper-reject/restore, restart persistence, Nginx static gzip / API no-gzip boundaries, and private authenticated JVM/Hikari metrics).
  - `11/11` container image Trivy scans passed with zero High or Critical vulnerabilities.
  - `88/88` concurrent HTTPS benchmark requests succeeded with zero errors.
  - Zero final Kafka consumer lag across all order, inventory, payment, and notification groups after the isolated order-to-payment lifecycle.
  - `2.63 GiB` total post-benchmark memory usage across all 11 containers (`3,760 MiB` combined limits), with zero OOM kills and zero unexpected restarts.
- **Measured Local Artifact & Compression Results:**
  - `gateway-service-1.0.0.jar` shrank from `56.45 MiB` to `34.44 MiB` (`-39.00%`, `95` → `87` libs) after excluding unused `bcprov-jdk18on` and `netty-codec-http3` / five `netty-codec-native-quic` OS classifiers. _(Artifact size savings do not imply equivalent RAM savings.)_
  - Local gzip level-5 compression across `frontend/dist/brevik-frontend/browser` measured `2,159.07 KiB` → `600.56 KiB` (`72.18%` saved across 84 JS files; `main-*.js` `417,984 B` → `129,227 B`, `69.08%`).
- **Bounded CI Benchmark Scope:** These checks run inside ephemeral GitHub-hosted Linux runners with a bounded concurrent HTTPS workload (`88` measured GET requests across catalog, search, inventory, `/users/me`, and `/cart`) and one isolated order-to-payment Kafka lifecycle. They are **bounded CI verification checks, not production-scale load tests**.
- **Operational Safety:** Atomic single-transaction `backup-mysql.sh`, SHA-256 tamper-checking `restore-mysql.sh`, and container restart persistence checks for MySQL, Kafka, Gateway DNS re-resolution, and Caddy certificates.

---

## Contributing

1. Fork the repository on GitHub.
2. Create a feature branch from `main` (`git checkout -b feat/your-change`).
3. Follow existing project conventions (strict TypeScript/Angular standalone style, Java 17 Spring Boot layering, parameterized queries, no hardcoded secrets).
4. Run the relevant backend, frontend, and/or E2E tests for the areas you changed.
5. Open a pull request describing the change, motivation, and verification executed.

---

## License

This project's original source code and documentation are licensed under the **[MIT License](LICENSE)** — Copyright (c) 2026 Krish Singh.

Third-party libraries, frameworks, container base images, fonts, and dependencies remain governed by their own respective upstream licenses and copyright notices; the MIT License in [`LICENSE`](LICENSE) applies only to the original BREVIK work owned by Krish Singh.

---

## Author

**Krish Singh** — Independent Software Engineering Project

- GitHub: [@krish2288](https://github.com/krish2288)
- Repository: [krish2288/ecommerce-applications](https://github.com/krish2288/ecommerce-applications)
