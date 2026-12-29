package com.ecommerce.gateway.filter;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.cloud.gateway.route.Route;
import org.springframework.cloud.gateway.support.ServerWebExchangeUtils;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

import java.time.Duration;

/** Check revocation after local JWT and route authorization, before forwarding to a private service. */
@Component
@Order(-5)
public class SessionCheckFilter implements GlobalFilter {

    private final WebClient users;

    public SessionCheckFilter(@Value("${USER_SERVICE_URL:http://localhost:8081}") String userServiceUrl) {
        this.users = WebClient.create(userServiceUrl);
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
        HttpHeaders headers = exchange.getRequest().getHeaders();
        String bearer = headers.getFirst(HttpHeaders.AUTHORIZATION);
        if (bearer != null && headers.getOrEmpty(HttpHeaders.AUTHORIZATION).size() != 1) {
            return Mono.error(new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Ambiguous authorization"));
        }
        Route route = exchange.getRequiredAttribute(ServerWebExchangeUtils.GATEWAY_ROUTE_ATTR);
        // The user service performs the same session check directly in its authentication filter.
        if (bearer == null || route.getId().equals("user-service-auth") || route.getId().equals("user-service-users")) {
            return chain.filter(exchange);
        }
        return users.get().uri("/api/internal/sessions/current")
                .header(HttpHeaders.AUTHORIZATION, bearer)
                .exchangeToMono(response -> Mono.just(response.statusCode()))
                .timeout(Duration.ofSeconds(2))
                .onErrorMap(error -> unavailable())
                .flatMap(status -> {
                    if (status.value() == 204) {
                        return chain.filter(exchange);
                    }
                    if (status.value() == 401 || status.value() == 403) {
                        return Mono.error(new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Session is no longer active"));
                    }
                    return Mono.error(unavailable());
                });
    }

    private ResponseStatusException unavailable() {
        return new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Session check unavailable");
    }
}
