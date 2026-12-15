# E-Commerce Microservices Application

Enterprise-style Maven multi-module e-commerce platform built on Java 17, Spring Boot, Spring Cloud, Kafka, MySQL, and Angular.

> **Current Status:** Phase 1 — Project Foundation & Scaffolding completed. No service business logic, REST endpoints, entities, Kafka handlers, Docker containers, or Angular UI have been implemented yet.

## Pinned Technology Stack

### Backend
- **Java:** 17 (`Eclipse Temurin JDK/JRE 17` target)
- **Spring Boot:** `3.2.5`
- **Spring Cloud:** `2023.0.1`
- **Spring Kafka:** `3.1.4`
- **JJWT:** `0.12.5`
- **MapStruct:** `1.5.5.Final`
- **Build Tool:** Apache Maven (project version `1.0.0`)

### Frontend (Angular 22 Foundation)
- **Angular Core:** `22.3.x` (standalone, zoneless, no `Zone.js`)
- **Angular CLI:** `22.3.1`
- **TypeScript:** `6.0.3`
- **RxJS:** `7.8.2`
- **Testing:** `Vitest` (`5.1.x`) + `jsdom`

### Database & Infrastructure (Planned)
- **MySQL:** `8.0`
- **Confluent Kafka:** `7.5.0`
- **Confluent ZooKeeper:** `7.5.0`
- **Docker Compose Format:** `3.8`

## Project Structure

```text
ecommerceApplication/
├── backend/
│   ├── pom.xml                  # Backend Maven parent POM
│   ├── user-service/            # com.ecommerce.user
│   ├── catalog-service/         # com.ecommerce.catalog
│   ├── inventory-service/       # com.ecommerce.inventory
│   ├── order-service/           # com.ecommerce.order
│   ├── payment-service/         # com.ecommerce.payment
│   ├── notification-service/    # com.ecommerce.notification
│   └── gateway-service/         # com.ecommerce.gateway
├── frontend/                    # BREVIK Angular 22 frontend workspace (zoneless, standalone)
├── infrastructure/
│   ├── database/                # Database schemas & scripts (planned)
│   ├── docker/                  # Container definitions (planned)
│   └── monitoring/              # Observability configuration (planned)
├── tests/                       # Reusable QA automation (`tests/qa/`) & cross-service suites
├── docs/                        # Architecture & project documentation
├── .github/
│   └── workflows/               # CI/CD pipelines (planned)
├── .env.example                 # Placeholder environment variables
├── .gitignore                   # Root ignore rules
└── README.md
```

## Tooling Compatibility Notes

- **Maven:** Requires Maven `3.6.3+` (Maven `3.9.x` recommended) for Spring Boot `3.2.5`.
- **Java:** Target bytecode and compilation release are pinned to Java `17`.
- **Node.js (for Frontend development):** Angular `22.3.x` officially requires Node.js `^22.22.3 || ^24.15.0 || >=26.0.0` (portable `24.24.0` LTS verified).

## Environment Setup

1. Copy `.env.example` to `.env` before running local services in future phases.
2. Replace all placeholder credentials in `.env` with local development values (`.env` is git-ignored).
3. Validate the Maven reactor from the `backend` directory once Maven is installed:
   ```bash
   cd backend
   mvn validate
   ```
4. To run isolated local QA startup, shutdown, and test modes without Docker, see [tests/qa/README.md](tests/qa/README.md).
