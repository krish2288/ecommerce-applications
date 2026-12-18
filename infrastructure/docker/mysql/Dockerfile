# Rebuild gosu 1.19 with Go 1.27.5+ to eliminate embedded Go 1.24.6 stdlib CVEs (incl. CVE-2025-68121).
FROM golang:1.27-alpine AS gosu-builder
RUN apk add --no-cache git \
    && git clone --depth 1 --branch 1.19 https://github.com/tianon/gosu.git /src \
    && test "$(git -C /src rev-parse HEAD)" = "6456aaa0f3c854d199d0f037f068eb97515b7513" \
    && cd /src \
    && CGO_ENABLED=0 GOTOOLCHAIN=local go build -trimpath -ldflags='-s -w' -o /gosu .

# Official MySQL 8.4 LTS (Oracle Linux 9.9, UID 999 for seamless mysql:8.0 volume continuity).
FROM mysql:8.4
COPY --from=gosu-builder /gosu /usr/local/bin/gosu
RUN chmod 0755 /usr/local/bin/gosu \
    && gosu --version \
    && gosu nobody true \
    && microdnf upgrade -y \
    && microdnf remove -y mysql-shell \
    && microdnf clean all
