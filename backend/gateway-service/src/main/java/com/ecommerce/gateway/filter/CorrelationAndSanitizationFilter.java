package com.ecommerce.gateway.filter;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cloud.gateway.route.Route;
import org.springframework.cloud.gateway.support.ServerWebExchangeUtils;
import org.springframework.core.Ordered;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Runs at highest precedence to establish a safe {@code X-Request-Id} correlation header,
 * strip untrusted client-supplied identity headers, and emit non-blocking access logs.
 */
@Component
public class CorrelationAndSanitizationFilter implements WebFilter, Ordered {

    private static final Logger logger = LoggerFactory.getLogger(CorrelationAndSanitizationFilter.class);

    public static final String REQUEST_ID_HEADER = "X-Request-Id";
    private static final Pattern VALID_REQUEST_ID = Pattern.compile("^[A-Za-z0-9._-]{1,64}$");

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
        long startNanos = System.nanoTime();
        String requestId = resolveRequestId(exchange.getRequest().getHeaders().getFirst(REQUEST_ID_HEADER));

        // Remove client-controlled identity headers before authentication or routing.
        // Downstream services derive identity strictly from the verified Bearer JWT.
        ServerHttpRequest sanitizedRequest = exchange.getRequest().mutate()
                .headers(headers -> {
                    headers.remove("X-User-Id");
                    headers.remove("X-User-Role");
                    headers.remove("X-User-Email");
                    headers.remove("X-Internal-Service-Token");
                    headers.set(REQUEST_ID_HEADER, requestId);
                })
                .build();

        exchange.getResponse().getHeaders().set(REQUEST_ID_HEADER, requestId);
        ServerWebExchange mutatedExchange = exchange.mutate().request(sanitizedRequest).build();

        String method = sanitizedRequest.getMethod().name();
        String path = sanitizedRequest.getURI().getRawPath();

        return chain.filter(mutatedExchange)
                .doFinally(signalType -> {
                    Route route = mutatedExchange.getAttribute(ServerWebExchangeUtils.GATEWAY_ROUTE_ATTR);
                    String routeId = route != null ? route.getId() : "unmatched";
                    HttpStatusCode status = mutatedExchange.getResponse().getStatusCode();
                    int statusValue = status != null ? status.value() : 0;
                    long durationMs = (System.nanoTime() - startNanos) / 1_000_000L;

                    logger.info("requestId={} method={} path={} route={} status={} durationMs={}",
                            requestId, method, path, routeId, statusValue, durationMs);
                });
    }

    private String resolveRequestId(String incoming) {
        if (incoming != null && VALID_REQUEST_ID.matcher(incoming.trim()).matches()) {
            return incoming.trim();
        }
        return UUID.randomUUID().toString();
    }

    @Override
    public int getOrder() {
        return Ordered.HIGHEST_PRECEDENCE;
    }
}

