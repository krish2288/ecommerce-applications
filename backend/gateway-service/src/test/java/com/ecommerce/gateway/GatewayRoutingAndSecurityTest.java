package com.ecommerce.gateway;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webtestclient.autoconfigure.AutoConfigureWebTestClient;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.reactive.server.WebTestClient;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Date;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * End-to-end reactive WebTestClient verification against local ephemeral HTTP stubs
 * covering routing for all six microservices, method-aware JWT security, header sanitization,
 * CORS preflight handling, correlation IDs, timeouts, and zero automatic retries.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@AutoConfigureWebTestClient
class GatewayRoutingAndSecurityTest {

    private static final String TEST_JWT_SECRET =
            "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=";

    private static final AtomicInteger sessionStatus = new AtomicInteger(204);
    private static final AtomicReference<String> checkedBearer = new AtomicReference<>();
    private static HttpServer mockBackend;
    private static int mockPort;
    private static int closedPort;
    private static final AtomicReference<Headers> lastCapturedHeaders = new AtomicReference<>();
    private static final AtomicReference<String> lastCapturedPathAndQuery = new AtomicReference<>();
    private static final AtomicReference<String> lastCapturedBody = new AtomicReference<>();
    private static final Map<String, AtomicInteger> hitCounts = new ConcurrentHashMap<>();

    @Autowired
    private WebTestClient webTestClient;

    @DynamicPropertySource
    static void registerDynamicProperties(DynamicPropertyRegistry registry) throws IOException {
        mockBackend = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        mockPort = mockBackend.getAddress().getPort();
        mockBackend.setExecutor(Executors.newCachedThreadPool());
        mockBackend.createContext("/api/internal/sessions/current", exchange -> {
            checkedBearer.set(exchange.getRequestHeaders().getFirst(HttpHeaders.AUTHORIZATION));
            exchange.sendResponseHeaders(sessionStatus.get(), -1);
            exchange.close();
        });
        mockBackend.createContext("/", exchange -> {
            String rawPath = exchange.getRequestURI().getRawPath();
            String query = exchange.getRequestURI().getRawQuery();
            lastCapturedPathAndQuery.set(query != null ? rawPath + "?" + query : rawPath);

            Headers copy = new Headers();
            exchange.getRequestHeaders().forEach((k, v) -> copy.put(k, v));
            lastCapturedHeaders.set(copy);

            byte[] reqBytes = exchange.getRequestBody().readAllBytes();
            lastCapturedBody.set(new String(reqBytes, StandardCharsets.UTF_8));
            hitCounts.computeIfAbsent(rawPath, k -> new AtomicInteger()).incrementAndGet();

            if ("/api/payments/slow-timeout".equals(rawPath)) {
                try {
                    Thread.sleep(2500L);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }

            int status = 200;
            String body = String.format("{\"success\":true,\"path\":\"%s\",\"method\":\"%s\"}",
                    rawPath, exchange.getRequestMethod());
            if ("/api/orders/conflict-test".equals(rawPath)) {
                status = 409;
                body = "{\"success\":false,\"errorCode\":\"ORDER_CONFLICT\",\"message\":\"Conflict preserved\"}";
            }

            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(status, bytes.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(bytes);
            }
        });
        mockBackend.start();

        try (ServerSocket socket = new ServerSocket(0)) {
            closedPort = socket.getLocalPort();
        }

        String baseUrl = "http://127.0.0.1:" + mockPort;
        registry.add("jwt.secret", () -> TEST_JWT_SECRET);
        registry.add("USER_SERVICE_URL", () -> baseUrl);
        registry.add("CATALOG_SERVICE_URL", () -> baseUrl);
        registry.add("INVENTORY_SERVICE_URL", () -> baseUrl);
        registry.add("ORDER_SERVICE_URL", () -> baseUrl);
        registry.add("PAYMENT_SERVICE_URL", () -> baseUrl);
        registry.add("NOTIFICATION_SERVICE_URL", () -> "http://127.0.0.1:" + closedPort);
        registry.add("spring.cloud.gateway.server.webflux.httpclient.response-timeout", () -> "1s");
        registry.add("gateway.cors.allowed-origins", () -> "http://localhost:4200");
    }

    @AfterAll
    static void tearDownBackend() {
        if (mockBackend != null) {
            mockBackend.stop(0);
        }
    }

    @BeforeEach
    void resetCaptures() {
        lastCapturedHeaders.set(null);
        lastCapturedPathAndQuery.set(null);
        lastCapturedBody.set(null);
        sessionStatus.set(204);
        checkedBearer.set(null);
        hitCounts.clear();
    }

    @Test
    void publicEndpoints_permitAllowedMethodsAndStripSpoofedIdentityHeaders() {
        webTestClient.post().uri("/api/auth/login")
                .header("X-User-Id", "999")
                .header("X-User-Role", "ADMIN")
                .header("X-User-Email", "spoof@evil.com")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{\"email\":\"cust@example.com\",\"password\":\"secret\"}")
                .exchange()
                .expectStatus().isOk()
                .expectHeader().exists("X-Request-Id");

        assertThat(lastCapturedPathAndQuery.get()).isEqualTo("/api/auth/login");
        assertThat(lastCapturedHeaders.get().containsKey("X-User-Id")).isFalse();
        assertThat(lastCapturedHeaders.get().containsKey("X-User-Role")).isFalse();
        assertThat(lastCapturedHeaders.get().containsKey("X-User-Email")).isFalse();
        assertThat(lastCapturedHeaders.get().getFirst("X-Request-Id")).isNotBlank();

        webTestClient.get().uri("/api/products?page=0&size=5&keyword=laptop")
                .header("X-Request-Id", "req-catalog-123")
                .exchange()
                .expectStatus().isOk()
                .expectHeader().valueEquals("X-Request-Id", "req-catalog-123");
        assertThat(lastCapturedPathAndQuery.get()).isEqualTo("/api/products?page=0&size=5&keyword=laptop");

        webTestClient.get().uri("/api/categories").exchange().expectStatus().isOk();
        webTestClient.get().uri("/api/inventory/check/1?quantity=2").exchange().expectStatus().isOk();
        webTestClient.get().uri("/api/inventory/1").exchange().expectStatus().isOk();
        webTestClient.get().uri("/v3/api-docs/catalog").exchange().expectStatus().isOk();
        assertThat(lastCapturedPathAndQuery.get()).isEqualTo("/v3/api-docs");

        webTestClient.get().uri("/actuator/health").exchange()
                .expectStatus().isOk()
                .expectBody().jsonPath("$.status").isEqualTo("UP");
    }

    @Test
    void protectedAndAdminRoutes_enforceJwtAndMethodAwareRbac() {
        // Missing token on protected routes (including former notification vulnerability & unclassified auth routes)
        webTestClient.get().uri("/api/notifications").exchange().expectStatus().isUnauthorized()
                .expectBody().jsonPath("$.errorCode").isEqualTo("UNAUTHORIZED");
        webTestClient.get().uri("/api/auth/me").exchange().expectStatus().isUnauthorized();
        webTestClient.get().uri("/api/users/me").exchange().expectStatus().isUnauthorized();
        webTestClient.post().uri("/api/products").exchange().expectStatus().isUnauthorized();
        webTestClient.put().uri("/api/products/1").exchange().expectStatus().isUnauthorized();
        webTestClient.delete().uri("/api/products/1").exchange().expectStatus().isUnauthorized();
        webTestClient.get().uri("/api/inventory/low-stock").exchange().expectStatus().isUnauthorized();
        webTestClient.get().uri("/api/inventory").exchange().expectStatus().isUnauthorized();
        webTestClient.post().uri("/api/inventory/reserve").exchange().expectStatus().isUnauthorized();
        webTestClient.get().uri("/api/cart").exchange().expectStatus().isUnauthorized();
        webTestClient.post().uri("/api/orders").exchange().expectStatus().isUnauthorized();
        webTestClient.post().uri("/api/payments").exchange().expectStatus().isUnauthorized();

        // Expired / tampered / malformed tokens rejected with 401
        String expired = createToken(10L, "cust@example.com", "CUSTOMER", -60_000L);
        webTestClient.get().uri("/api/orders/my")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + expired)
                .exchange().expectStatus().isUnauthorized();

        webTestClient.get().uri("/api/orders/my")
                .header(HttpHeaders.AUTHORIZATION, "Bearer invalid.jwt.value")
                .exchange().expectStatus().isUnauthorized();

        webTestClient.get().uri("/api/orders/my")
                .header(HttpHeaders.AUTHORIZATION, "Basic dXNlcjpwYXNz")
                .exchange().expectStatus().isUnauthorized();

        // Customer JWT allowed on customer routes, blocked with 403 on admin routes (even with spoofed X-User-Role)
        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);
        webTestClient.post().uri("/api/orders")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .header("Idempotency-Key", "ord-idem-1")
                .header("X-User-Role", "ADMIN")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{\"shippingAddress\":\"221B Baker St\"}")
                .exchange()
                .expectStatus().isOk();
        assertThat(lastCapturedHeaders.get().getFirst(HttpHeaders.AUTHORIZATION)).isEqualTo("Bearer " + customerToken);
        assertThat(lastCapturedHeaders.get().getFirst("Idempotency-Key")).isEqualTo("ord-idem-1");
        assertThat(lastCapturedHeaders.get().containsKey("X-User-Role")).isFalse();
        assertThat(lastCapturedBody.get()).contains("221B Baker St");

        webTestClient.post().uri("/api/products")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .header("X-User-Role", "ADMIN")
                .exchange().expectStatus().isForbidden()
                .expectBody().jsonPath("$.errorCode").isEqualTo("FORBIDDEN");
        webTestClient.put().uri("/api/products/1")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange().expectStatus().isForbidden();
        webTestClient.delete().uri("/api/products/1")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange().expectStatus().isForbidden();
        webTestClient.get().uri("/api/inventory/low-stock")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange().expectStatus().isForbidden();
        webTestClient.post().uri("/api/payments/1/refund")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange().expectStatus().isForbidden();
        webTestClient.post().uri("/api/notifications/1/retry")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange().expectStatus().isForbidden();
        webTestClient.get().uri("/api/payments/1/refunds/lookup?idempotencyKey=refund-key-1")
                .exchange().expectStatus().isUnauthorized()
                .expectBody().jsonPath("$.errorCode").isEqualTo("UNAUTHORIZED");
        webTestClient.get().uri("/api/payments/1/refunds/lookup?idempotencyKey=refund-key-1")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .header("X-User-Role", "ADMIN")
                .exchange().expectStatus().isForbidden()
                .expectBody().jsonPath("$.errorCode").isEqualTo("FORBIDDEN");
        assertThat(hitCounts.getOrDefault("/api/payments/1/refunds/lookup", new AtomicInteger()).get()).isZero();
        webTestClient.get().uri("/api/payments/1/refunds")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange().expectStatus().isOk();
        webTestClient.get().uri("/api/payments/my")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange().expectStatus().isOk();

        // Admin JWT allowed on admin endpoints
        String adminToken = createToken(1L, "admin@example.com", "ADMIN", 300_000L);
        webTestClient.post().uri("/api/products")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + adminToken)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{\"name\":\"Laptop\"}")
                .exchange().expectStatus().isOk();
        webTestClient.get().uri("/api/inventory/low-stock")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + adminToken)
                .exchange().expectStatus().isOk();
        webTestClient.post().uri("/api/payments/1/refund")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + adminToken)
                .exchange().expectStatus().isOk();
        webTestClient.get().uri("/api/payments/1/refunds/lookup?idempotencyKey=refund-key-1")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + adminToken)
                .exchange().expectStatus().isOk();
        assertThat(lastCapturedPathAndQuery.get()).isEqualTo("/api/payments/1/refunds/lookup?idempotencyKey=refund-key-1");

        // Gateway blocks all /api/internal/** calls even for ADMIN callers or forged internal headers
        webTestClient.post().uri("/api/internal/orders/1/payment-claim")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + adminToken)
                .header("X-Internal-Service-Token", "any-forged-token")
                .exchange().expectStatus().isForbidden()
                .expectBody().jsonPath("$.errorCode").isEqualTo("FORBIDDEN");
        assertThat(hitCounts.getOrDefault("/api/internal/orders/1/payment-claim", new AtomicInteger()).get()).isZero();
    }

    @Test
    void corsPreflight_allowsConfiguredAngularOriginAndRejectsUnauthorizedOrigin() {
        webTestClient.options().uri("/api/orders")
                .header("Origin", "http://localhost:4200")
                .header("Access-Control-Request-Method", "POST")
                .header("Access-Control-Request-Headers", "Authorization,Content-Type,Idempotency-Key")
                .exchange()
                .expectStatus().isOk()
                .expectHeader().valueEquals("Access-Control-Allow-Origin", "http://localhost:4200")
                .expectHeader().values("Access-Control-Allow-Origin", values -> assertThat(values).hasSize(1));

        webTestClient.options().uri("/api/orders")
                .header("Origin", "https://malicious.example.com")
                .header("Access-Control-Request-Method", "POST")
                .exchange()
                .expectStatus().isForbidden()
                .expectHeader().doesNotExist("Access-Control-Allow-Origin");
    }

    @Test
    void failureHandling_preservesDownstreamErrorsReturns503And504WithoutRetryAndHandlesUnknownRoutes() {
        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);

        // Unknown route with valid auth -> 404 ROUTE_NOT_FOUND
        webTestClient.get().uri("/api/unknown-service/items")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange()
                .expectStatus().isNotFound()
                .expectHeader().exists("X-Request-Id")
                .expectBody().jsonPath("$.errorCode").isEqualTo("ROUTE_NOT_FOUND");

        // Downstream 409 conflict preserved verbatim
        webTestClient.get().uri("/api/orders/conflict-test")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange()
                .expectStatus().isEqualTo(409)
                .expectBody().jsonPath("$.errorCode").isEqualTo("ORDER_CONFLICT");

        // Closed downstream port (notification-service stub port) -> 503 SERVICE_UNAVAILABLE
        webTestClient.get().uri("/api/notifications")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange()
                .expectStatus().isEqualTo(503)
                .expectHeader().exists("X-Request-Id")
                .expectBody().jsonPath("$.errorCode").isEqualTo("SERVICE_UNAVAILABLE");

        // Slow downstream payment response -> 504 GATEWAY_TIMEOUT and verified hit count == 1 (never auto-retried!)
        webTestClient.post().uri("/api/payments/slow-timeout")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{\"orderId\":1,\"paymentMethod\":\"CARD\"}")
                .exchange()
                .expectStatus().isEqualTo(504)
                .expectHeader().valueEquals("X-Content-Type-Options", "nosniff")
                .expectHeader().valueEquals("X-Frame-Options", "DENY")
                .expectHeader().valueEquals("Referrer-Policy", "strict-origin-when-cross-origin")
                .expectHeader().valueEquals("Permissions-Policy", "geolocation=(), microphone=(), camera=()")
                .expectBody().jsonPath("$.errorCode").isEqualTo("GATEWAY_TIMEOUT");

        assertThat(hitCounts.get("/api/payments/slow-timeout").get()).isEqualTo(1);
    }

    @Test
    void sessionRejectionAndUnavailableChecksNeverReachBusinessRoutes() {
        String token = createToken(1L, "customer@example.com", "CUSTOMER", 60_000L);
        sessionStatus.set(401);
        webTestClient.get().uri("/api/orders/my").headers(h -> h.setBearerAuth(token))
                .exchange().expectStatus().isUnauthorized();
        assertThat(checkedBearer.get()).isEqualTo("Bearer " + token);
        for (int code : new int[]{200, 500}) {
            sessionStatus.set(code);
            webTestClient.get().uri("/api/orders/my").headers(h -> h.setBearerAuth(token))
                    .exchange().expectStatus().isEqualTo(503);
        }
        assertThat(hitCounts).doesNotContainKey("/api/orders/my");
        webTestClient.get().uri("/api/products").exchange().expectStatus().isOk();
    }

    private String createToken(Long userId, String email, String role, long ttlMillis) {
        long now = System.currentTimeMillis();
        return JWT.create()
                .withSubject(String.valueOf(userId))
                .withClaim("email", email)
                .withClaim("role", role)
                .withIssuedAt(new Date(now))
                .withExpiresAt(new Date(now + ttlMillis))
                .sign(Algorithm.HMAC384(Base64.getDecoder().decode(TEST_JWT_SECRET)));
    }
}
