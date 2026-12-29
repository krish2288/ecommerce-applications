package com.ecommerce.catalog.security;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.auth0.jwt.exceptions.JWTVerificationException;
import com.auth0.jwt.exceptions.TokenExpiredException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Base64;
import java.util.Date;

import static org.junit.jupiter.api.Assertions.*;

@DisplayName("Catalog JwtUtil Unit Tests")
class JwtUtilTest {

    private static final String TEST_SECRET =
            "dGVzdC1zZWNyZXQta2V5LWZvci1qd3QtdG9rZW4tZ2VuZXJhdGlvbi11c2UtYS12ZXJ5LWxvbmctc2VjdXJlLXN0cmluZw==";

    private static final String OTHER_SECRET =
            "YW5vdGhlci1kaWZmZXJlbnQtc2VjcmV0LWtleS1mb3Itc2lnbmF0dXJlLW1pc21hdGNoLXRlc3RpbmctMTIzNDU2";

    static String signTestToken(String secret, Long userId, String email, String role, long ttlMillis) {
        long now = System.currentTimeMillis();
        return JWT.create()
                .withSubject(String.valueOf(userId))
                .withClaim("email", email)
                .withClaim("role", role)
                .withIssuedAt(new Date(now))
                .withExpiresAt(new Date(now + ttlMillis))
                .sign(Algorithm.HMAC512(Base64.getDecoder().decode(secret)));
    }

    @Test
    @DisplayName("Parses valid JWT claims into AuthenticatedUser")
    void parseAuthenticatedUser_ValidToken() {
        JwtUtil jwtUtil = new JwtUtil(TEST_SECRET);
        String token = signTestToken(TEST_SECRET, 7L, "admin@example.com", "ADMIN", 60000L);

        AuthenticatedUser principal = jwtUtil.parseAuthenticatedUser(token);
        assertEquals(7L, principal.getUserId());
        assertEquals("admin@example.com", principal.getEmail());
        assertEquals("ADMIN", principal.getRole());
    }

    @Test
    @DisplayName("Rejects token signed with wrong secret key")
    void parseAuthenticatedUser_InvalidSignature_ThrowsJWTVerificationException() {
        JwtUtil verifier = new JwtUtil(TEST_SECRET);
        String forged = signTestToken(OTHER_SECRET, 7L, "admin@example.com", "ADMIN", 60000L);

        assertThrows(JWTVerificationException.class, () -> verifier.parseAuthenticatedUser(forged));
    }

    @Test
    @DisplayName("Rejects expired JWT token")
    void parseAuthenticatedUser_ExpiredToken_ThrowsTokenExpiredException() {
        JwtUtil verifier = new JwtUtil(TEST_SECRET);
        String expired = signTestToken(TEST_SECRET, 7L, "admin@example.com", "ADMIN", -5000L);

        assertThrows(TokenExpiredException.class, () -> verifier.parseAuthenticatedUser(expired));
    }

    @Test
    @DisplayName("Fails fast when configured Base64 secret is too short")
    void constructor_ShortSecret_ThrowsIllegalState() {
        String shortSecret = Base64.getEncoder().encodeToString("short".getBytes());
        assertThrows(IllegalStateException.class, () -> new JwtUtil(shortSecret));
        assertThrows(IllegalStateException.class, () -> new JwtUtil(" "));
    }
}
