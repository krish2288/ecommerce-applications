# syntax=docker/dockerfile:1.7

FROM eclipse-temurin:17-jdk-noble AS builder
ARG SERVICE_NAME
WORKDIR /build

# Install unzip so mvnw fetches apache-maven-*-bin.zip matching distributionSha256Sum
# instead of silently falling back to .tar.gz (which has a different SHA-256 checksum).
RUN apt-get update \
    && apt-get install -y --no-install-recommends unzip \
    && rm -rf /var/lib/apt/lists/*

# Copy Maven wrapper and POM hierarchy first so dependencies cache across code edits.
COPY mvnw pom.xml ./
COPY .mvn .mvn
COPY user-service/pom.xml user-service/pom.xml
COPY catalog-service/pom.xml catalog-service/pom.xml
COPY inventory-service/pom.xml inventory-service/pom.xml
COPY order-service/pom.xml order-service/pom.xml
COPY payment-service/pom.xml payment-service/pom.xml
COPY notification-service/pom.xml notification-service/pom.xml
COPY gateway-service/pom.xml gateway-service/pom.xml

RUN test -n "${SERVICE_NAME}" \
    && sed -i 's/\r$//' mvnw \
    && chmod +x mvnw \
    && ./mvnw -B -pl "${SERVICE_NAME}" dependency:go-offline

COPY ${SERVICE_NAME}/src ${SERVICE_NAME}/src
RUN ./mvnw -B -pl "${SERVICE_NAME}" -DskipTests package \
    && cp "${SERVICE_NAME}/target/${SERVICE_NAME}-1.0.0.jar" /build/app.jar

FROM eclipse-temurin:17-jre-noble AS runtime
ARG SERVICE_PORT=8080
ENV SERVICE_PORT=${SERVICE_PORT}

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 brevik \
    && useradd --system --uid 10001 --gid brevik --no-create-home brevik

WORKDIR /app
COPY --from=builder --chown=10001:10001 /build/app.jar /app/app.jar

USER 10001:10001
EXPOSE ${SERVICE_PORT}

HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=4 \
    CMD curl -sf "http://127.0.0.1:${SERVICE_PORT}/actuator/health/readiness" || exit 1

ENTRYPOINT ["sh", "-c", "exec java ${JAVA_OPTS:--XX:+UseContainerSupport -XX:MaxRAMPercentage=70.0} -jar /app/app.jar"]
