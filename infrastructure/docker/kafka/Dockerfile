# Supported Apache Kafka 4.3.2 (KRaft-only, Eclipse Temurin 21 JRE Alpine, zero JAR CVEs).
FROM apache/kafka:4.3.2
USER root
# Patch Alpine OS packages (e.g., brotli-libs, busybox, openssl) while preserving non-root runtime user.
RUN apk update && apk upgrade --no-cache
USER appuser
