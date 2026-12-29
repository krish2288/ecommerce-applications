package com.ecommerce.gateway;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webtestclient.autoconfigure.AutoConfigureWebTestClient;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.reactive.server.WebTestClient;

import java.util.Base64;
import java.util.Date;

/**
 * Verifies production OpenAPI proxy restriction when {@code gateway.docs.public-enabled=false}.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {
                "jwt.secret=dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=",
                "gateway.docs.public-enabled=false",
                "gateway.cors.allowed-origins=https://shop.example.com"
        })
@AutoConfigureWebTestClient
class GatewayProdDocsSecurityTest {

    private static final String TEST_JWT_SECRET =
            "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=";

    @Autowired
    private WebTestClient webTestClient;

    @Test
    void whenDocsPublicDisabled_anonymousAndCustomerRequestsAreBlocked() {
        webTestClient.get().uri("/v3/api-docs/user")
                .exchange()
                .expectStatus().isUnauthorized();

        webTestClient.get().uri("/api/internal/orders/1")
                .exchange()
                .expectStatus().isUnauthorized();

        String customerToken = JWT.create()
                .withSubject("10")
                .withClaim("email", "cust@example.com")
                .withClaim("role", "CUSTOMER")
                .withIssuedAt(new Date())
                .withExpiresAt(new Date(System.currentTimeMillis() + 300_000L))
                .sign(Algorithm.HMAC384(Base64.getDecoder().decode(TEST_JWT_SECRET)));

        webTestClient.get().uri("/v3/api-docs/user")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange()
                .expectStatus().isForbidden();

        webTestClient.get().uri("/api/internal/orders/1")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + customerToken)
                .exchange()
                .expectStatus().isForbidden();
    }
}
