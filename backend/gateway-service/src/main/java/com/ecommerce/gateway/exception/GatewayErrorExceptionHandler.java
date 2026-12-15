package com.ecommerce.gateway.exception;

import com.ecommerce.gateway.filter.CorrelationAndSanitizationFilter;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import io.netty.handler.timeout.TimeoutException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.webflux.error.ErrorWebExceptionHandler;
import org.springframework.cloud.gateway.support.NotFoundException;
import org.springframework.core.annotation.Order;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.server.reactive.ServerHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;
import reactor.netty.http.client.PrematureCloseException;

import java.io.IOException;
import java.net.ConnectException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Translates gateway routing, timeout, and connection failures into uniform JSON payloads
 * without leaking downstream addresses, stack traces, or internal configuration.
 */
@Component
@Order(-2)
public class GatewayErrorExceptionHandler implements ErrorWebExceptionHandler {

    private static final Logger logger = LoggerFactory.getLogger(GatewayErrorExceptionHandler.class);

    private final ObjectMapper objectMapper;

    public GatewayErrorExceptionHandler(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    @Override
    public Mono<Void> handle(ServerWebExchange exchange, Throwable ex) {
        ServerHttpResponse response = exchange.getResponse();
        if (response.isCommitted()) {
            return Mono.error(ex);
        }

        ResolvedError resolved = resolveError(ex);
        logger.warn("Gateway error handled: status={} code={} path={} reason={}",
                resolved.status().value(), resolved.errorCode(),
                exchange.getRequest().getURI().getRawPath(), ex.getClass().getSimpleName());

        response.setStatusCode(resolved.status());
        response.getHeaders().setContentType(MediaType.APPLICATION_JSON);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", false);
        body.put("message", resolved.message());
        body.put("errorCode", resolved.errorCode());
        body.put("timestamp", Instant.now().toString());
        String requestId = response.getHeaders().getFirst(CorrelationAndSanitizationFilter.REQUEST_ID_HEADER);
        if (requestId != null) {
            body.put("requestId", requestId);
        }

        byte[] payload;
        try {
            payload = objectMapper.writeValueAsBytes(body);
        } catch (JacksonException jsonEx) {
            payload = ("{\"success\":false,\"message\":\"Gateway error\",\"errorCode\":\"GATEWAY_ERROR\"}")
                    .getBytes(StandardCharsets.UTF_8);
        }

        DataBuffer buffer = response.bufferFactory().wrap(payload);
        return response.writeWith(Mono.just(buffer));
    }

    private ResolvedError resolveError(Throwable ex) {
        if (hasCause(ex, TimeoutException.class) || hasCause(ex, java.util.concurrent.TimeoutException.class)) {
            return new ResolvedError(
                    HttpStatus.GATEWAY_TIMEOUT,
                    "GATEWAY_TIMEOUT",
                    "Downstream service timed out before completing the response");
        }
        if (hasCause(ex, ConnectException.class) || hasCause(ex, UnknownHostException.class)
                || hasCause(ex, NotFoundException.class)) {
            return new ResolvedError(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "SERVICE_UNAVAILABLE",
                    "Requested backend service is currently unavailable");
        }
        if (hasCause(ex, PrematureCloseException.class) || hasCause(ex, IOException.class)) {
            return new ResolvedError(
                    HttpStatus.BAD_GATEWAY,
                    "BAD_GATEWAY",
                    "Downstream service closed the connection unexpectedly");
        }
        if (ex instanceof ResponseStatusException rse) {
            HttpStatusCode statusCode = rse.getStatusCode();
            HttpStatus httpStatus = HttpStatus.resolve(statusCode.value());
            if (httpStatus == HttpStatus.NOT_FOUND) {
                return new ResolvedError(HttpStatus.NOT_FOUND, "ROUTE_NOT_FOUND", "Requested API route was not found");
            }
            return new ResolvedError(
                    httpStatus != null ? httpStatus : HttpStatus.INTERNAL_SERVER_ERROR,
                    httpStatus != null ? httpStatus.name() : "GATEWAY_ERROR",
                    rse.getReason() != null ? rse.getReason() : "Request could not be routed");
        }
        return new ResolvedError(
                HttpStatus.INTERNAL_SERVER_ERROR,
                "GATEWAY_ERROR",
                "An unexpected gateway error occurred");
    }

    private boolean hasCause(Throwable ex, Class<? extends Throwable> targetType) {
        Throwable current = ex;
        int depth = 0;
        while (current != null && depth++ < 12) {
            if (targetType.isInstance(current)) {
                return true;
            }
            current = current.getCause();
        }
        return false;
    }

    private record ResolvedError(HttpStatus status, String errorCode, String message) {}
}

