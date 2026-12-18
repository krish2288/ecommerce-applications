# Rebuild Caddy v2.11.9 with Go 1.27.5+ and patched x/net + compress to clear all 10 Go HIGH CVEs.
FROM golang:1.27-alpine AS caddy-builder
RUN apk add --no-cache git \
    && git clone --depth 1 --branch v2.11.9 https://github.com/caddyserver/caddy.git /src \
    && test "$(git -C /src rev-parse HEAD)" = "0d98caea58f794f88e709b1bef2880996a471bca" \
    && cd /src \
    && go get golang.org/x/net@v0.64.0 github.com/klauspost/compress@v1.20.3 \
    && go mod tidy \
    && CGO_ENABLED=0 GOTOOLCHAIN=local go build -trimpath -ldflags='-s -w' -o /caddy ./cmd/caddy

# Patch Alpine OS packages (clearing all 13 busybox/openssl HIGH CVEs) while preserving upstream layout.
FROM caddy:2.11.9-alpine
RUN apk update && apk upgrade --no-cache
COPY --from=caddy-builder /caddy /usr/bin/caddy
RUN chmod 0755 /usr/bin/caddy \
    && setcap cap_net_bind_service=+p /usr/bin/caddy \
    && caddy version
