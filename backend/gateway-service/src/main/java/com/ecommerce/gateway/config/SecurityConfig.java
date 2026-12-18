package com.ecommerce.gateway.config;

import com.ecommerce.gateway.filter.CorrelationAndSanitizationFilter;
import com.ecommerce.gateway.security.BearerTokenServerAuthenticationConverter;
import com.ecommerce.gateway.security.JwtReactiveAuthenticationManager;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.server.reactive.ServerHttpResponse;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.method.configuration.EnableReactiveMethodSecurity;
import org.springframework.security.config.annotation.web.reactive.EnableWebFluxSecurity;
import org.springframework.security.config.web.server.SecurityWebFiltersOrder;
import org.springframework.security.config.web.server.ServerHttpSecurity;
import org.springframework.security.web.server.SecurityWebFilterChain;
import org.springframework.security.web.server.authentication.AuthenticationWebFilter;
import org.springframework.security.web.server.authentication.ServerAuthenticationEntryPointFailureHandler;
import org.springframework.security.web.server.context.NoOpServerSecurityContextRepository;
import org.springframework.security.web.server.header.ReferrerPolicyServerHttpHeadersWriter.ReferrerPolicy;
import org.springframework.security.web.server.header.XFrameOptionsServerHttpHeadersWriter;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.reactive.CorsConfigurationSource;
import org.springframework.web.cors.reactive.UrlBasedCorsConfigurationSource;
import reactor.core.publisher.Mono;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Reactive WebFlux security, method-aware authorization, and Angular CORS configuration.
 *
 * <p>Gateway authentication provides edge defense-in-depth; all six downstream services
 * remain independently responsible for JWT validation and fine-grained ownership checks.</p>
 */
@Configuration
@EnableWebFluxSecurity
@EnableReactiveMethodSecurity
public class SecurityConfig {

    private final JwtReactiveAuthenticationManager authenticationManager;
    private final BearerTokenServerAuthenticationConverter authenticationConverter;
    private final ObjectMapper objectMapper;
    private final List<String> allowedOrigins;
    private final boolean docsPublicEnabled;

    public SecurityConfig(
            JwtReactiveAuthenticationManager authenticationManager,
            BearerTokenServerAuthenticationConverter authenticationConverter,
            ObjectMapper objectMapper,
            @Value("${gateway.cors.allowed-origins:http://localhost:4200}") String allowedOriginsCsv,
            @Value("${gateway.docs.public-enabled:true}") boolean docsPublicEnabled) {
        this.authenticationManager = authenticationManager;
        this.authenticationConverter = authenticationConverter;
        this.objectMapper = objectMapper;
        this.allowedOrigins = Arrays.stream(allowedOriginsCsv.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();
        this.docsPublicEnabled = docsPublicEnabled;
    }

    @Bean
    public SecurityWebFilterChain securityWebFilterChain(ServerHttpSecurity http) {
        AuthenticationWebFilter jwtFilter = new AuthenticationWebFilter(authenticationManager);
        jwtFilter.setServerAuthenticationConverter(authenticationConverter);
        jwtFilter.setSecurityContextRepository(NoOpServerSecurityContextRepository.getInstance());
        jwtFilter.setAuthenticationFailureHandler(new ServerAuthenticationEntryPointFailureHandler(
                (exchange, ex) -> writeErrorResponse(
                        exchange.getResponse(),
                        HttpStatus.UNAUTHORIZED,
                        "UNAUTHORIZED",
                        ex.getMessage() != null ? ex.getMessage() : "Authentication is required")));

        return http
                .csrf(ServerHttpSecurity.CsrfSpec::disable)
                .httpBasic(ServerHttpSecurity.HttpBasicSpec::disable)
                .formLogin(ServerHttpSecurity.FormLoginSpec::disable)
                .logout(ServerHttpSecurity.LogoutSpec::disable)
                .securityContextRepository(NoOpServerSecurityContextRepository.getInstance())
                .headers(headers -> headers
                        .contentTypeOptions(Customizer.withDefaults())
                        .frameOptions(frame -> frame.mode(XFrameOptionsServerHttpHeadersWriter.Mode.DENY))
                        .referrerPolicy(referrer -> referrer.policy(ReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN))
                        .permissionsPolicy(permissions -> permissions.policy("geolocation=(), microphone=(), camera=()")))
                .cors(cors -> cors.configurationSource(corsConfigurationSource()))
                .exceptionHandling(exceptions -> exceptions
                        .authenticationEntryPoint((exchange, ex) -> writeErrorResponse(
                                exchange.getResponse(),
                                HttpStatus.UNAUTHORIZED,
                                "UNAUTHORIZED",
                                "Authentication is required"))
                        .accessDeniedHandler((exchange, ex) -> writeErrorResponse(
                                exchange.getResponse(),
                                HttpStatus.FORBIDDEN,
                                "FORBIDDEN",
                                "You do not have permission to access this resource")))
                .authorizeExchange(exchanges -> {
                    // Handle CORS preflight requests before JWT authentication.
                    exchanges.pathMatchers(HttpMethod.OPTIONS, "/**").permitAll();

                    // Public authentication endpoints (never open /api/auth/** blindly).
                    exchanges.pathMatchers(HttpMethod.POST, "/api/auth/register", "/api/auth/login").permitAll();

                    // Gateway health/info only; sensitive actuator endpoints remain blocked.
                    exchanges.pathMatchers(HttpMethod.GET, "/actuator/health", "/actuator/health/**", "/actuator/info")
                            .permitAll();

                    // Development OpenAPI spec proxy routes.
                    String[] docPaths = {
                            "/v3/api-docs/user",
                            "/v3/api-docs/catalog",
                            "/v3/api-docs/inventory",
                            "/v3/api-docs/order",
                            "/v3/api-docs/payment",
                            "/v3/api-docs/notification"
                    };
                    if (docsPublicEnabled) {
                        exchanges.pathMatchers(HttpMethod.GET, docPaths).permitAll();
                    } else {
                        exchanges.pathMatchers(HttpMethod.GET, docPaths).hasRole("ADMIN");
                    }

                    // Public access depends on both HTTP method and path; write operations require ADMIN.
                    exchanges.pathMatchers(HttpMethod.GET, "/api/products", "/api/products/**").permitAll();
                    exchanges.pathMatchers(HttpMethod.GET, "/api/categories", "/api/categories/**").permitAll();
                    exchanges.pathMatchers(HttpMethod.POST, "/api/products/**", "/api/categories/**").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.PUT, "/api/products/**", "/api/categories/**").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.PATCH, "/api/products/**", "/api/categories/**").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.DELETE, "/api/products/**", "/api/categories/**").hasRole("ADMIN");

                    // Specific admin inventory paths must be matched before public product stock lookups.
                    exchanges.pathMatchers(HttpMethod.GET, "/api/inventory", "/api/inventory/low-stock").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.GET, "/api/inventory/check/*").permitAll();
                    exchanges.pathMatchers(HttpMethod.GET, "/api/inventory/{productId:[0-9]+}").permitAll();
                    exchanges.pathMatchers("/api/inventory/**").hasRole("ADMIN");

                    // Administrative order, payment, and notification endpoints.
                    exchanges.pathMatchers(HttpMethod.GET, "/api/orders", "/api/orders/stats").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.PUT, "/api/orders/*/status").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.GET, "/api/payments", "/api/payments/stats", "/api/payments/*/refunds/lookup").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.POST, "/api/payments/*/refund").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.GET, "/api/notifications/admin").hasRole("ADMIN");
                    exchanges.pathMatchers(HttpMethod.POST, "/api/notifications/*/retry").hasRole("ADMIN");

                    // Never allow external clients to invoke internal service-to-service endpoints.
                    exchanges.pathMatchers("/api/internal/**").denyAll();

                    // Every remaining path requires verified authentication.
                    exchanges.anyExchange().authenticated();
                })
                .addFilterAt(jwtFilter, SecurityWebFiltersOrder.AUTHENTICATION)
                .build();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration config = new CorsConfiguration();
        config.setAllowedOrigins(allowedOrigins);
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"));
        config.setAllowedHeaders(List.of(
                "Authorization",
                "Content-Type",
                "Accept",
                "Idempotency-Key",
                CorrelationAndSanitizationFilter.REQUEST_ID_HEADER));
        config.setExposedHeaders(List.of(CorrelationAndSanitizationFilter.REQUEST_ID_HEADER));
        config.setAllowCredentials(false);
        config.setMaxAge(3600L);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", config);
        return source;
    }

    private Mono<Void> writeErrorResponse(
            ServerHttpResponse response,
            HttpStatus status,
            String errorCode,
            String message) {
        if (response.isCommitted()) {
            return Mono.empty();
        }
        response.setStatusCode(status);
        response.getHeaders().setContentType(MediaType.APPLICATION_JSON);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", false);
        body.put("message", message);
        body.put("errorCode", errorCode);
        body.put("timestamp", Instant.now().toString());
        String requestId = response.getHeaders().getFirst(CorrelationAndSanitizationFilter.REQUEST_ID_HEADER);
        if (requestId != null) {
            body.put("requestId", requestId);
        }

        byte[] payload;
        try {
            payload = objectMapper.writeValueAsBytes(body);
        } catch (JacksonException ex) {
            payload = ("{\"success\":false,\"message\":\"Unauthorized\",\"errorCode\":\"UNAUTHORIZED\"}")
                    .getBytes(StandardCharsets.UTF_8);
        }
        DataBuffer buffer = response.bufferFactory().wrap(payload);
        return response.writeWith(Mono.just(buffer));
    }
}

