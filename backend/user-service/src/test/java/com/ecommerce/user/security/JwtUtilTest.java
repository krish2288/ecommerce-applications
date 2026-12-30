package com.ecommerce.user.security;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.auth0.jwt.exceptions.JWTVerificationException;
import com.auth0.jwt.exceptions.TokenExpiredException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.time.Instant;
import java.util.Base64;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

@DisplayName("JwtUtil Unit Tests")
class JwtUtilTest {

    private static final String TEST_SECRET =
            "dGVzdC1zZWNyZXQta2V5LWZvci1qd3QtdG9rZW4tZ2VuZXJhdGlvbi11c2UtYS12ZXJ5LWxvbmctc2VjdXJlLXN0cmluZw==";

    private static final String OTHER_SECRET =
            "YW5vdGhlci1kaWZmZXJlbnQtc2VjcmV0LWtleS1mb3Itc2lnbmF0dXJlLW1pc21hdGNoLXRlc3RpbmctMTIzNDU2";

    @Test
    void sessionsForTheSameAccountHaveUniqueIdsAndRequireReauthenticationForLegacyTokens() {
        JwtUtil util = new JwtUtil(TEST_SECRET, 60_000);
        String first = util.generateToken(1L, "alice@example.com", "CUSTOMER");
        String second = util.generateToken(1L, "alice@example.com", "CUSTOMER");
        assertNotEquals(util.parseToken(first).getId(), util.parseToken(second).getId());
        String legacy = JWT.create().withSubject("1").withClaim("role", "CUSTOMER")
                .withClaim("email", "alice@example.com").withExpiresAt(Instant.now().plusSeconds(60))
                .sign(Algorithm.HMAC512(Base64.getDecoder().decode(TEST_SECRET)));
        assertFalse(util.validateToken(legacy));
    }

    @Test
    @DisplayName("Generate and parse token extracts verified identity claims")
    void generateAndParseToken_Success() {
        JwtUtil jwtUtil = new JwtUtil(TEST_SECRET, 60000L);
        String token = jwtUtil.generateToken(42L, "alice@example.com", "CUSTOMER");

        assertTrue(jwtUtil.validateToken(token));
        AuthenticatedUser principal = jwtUtil.parseAuthenticatedUser(token);
        assertEquals(42L, principal.getUserId());
        assertEquals("alice@example.com", principal.getEmail());
        assertEquals("CUSTOMER", principal.getRole());
    }

    @Test
    @DisplayName("Rejects token signed with a different secret key")
    void validateToken_InvalidSignature_Rejected() {
        JwtUtil signer = new JwtUtil(TEST_SECRET, 60000L);
        JwtUtil verifier = new JwtUtil(OTHER_SECRET, 60000L);

        String token = signer.generateToken(1L, "alice@example.com", "CUSTOMER");

        assertFalse(verifier.validateToken(token));
        assertThrows(JWTVerificationException.class, () -> verifier.parseAuthenticatedUser(token));
    }

    @Test
    @DisplayName("Rejects expired JWT tokens")
    void validateToken_ExpiredToken_Rejected() {
        JwtUtil jwtUtil = new JwtUtil(TEST_SECRET, -5000L);
        String expiredToken = jwtUtil.generateToken(1L, "alice@example.com", "CUSTOMER");

        assertFalse(jwtUtil.validateToken(expiredToken));
        assertThrows(TokenExpiredException.class, () -> jwtUtil.parseAuthenticatedUser(expiredToken));
    }

    @Test
    @DisplayName("Rejects malformed and blank tokens")
    void validateToken_MalformedToken_Rejected() {
        JwtUtil jwtUtil = new JwtUtil(TEST_SECRET, 60000L);

        assertFalse(jwtUtil.validateToken("not.a.jwt"));
        assertFalse(jwtUtil.validateToken(""));
        assertFalse(jwtUtil.validateToken(null));
    }

    @Test
    @DisplayName("Fails fast when Base64 secret is shorter than 256 bits")
    void constructor_ShortSecret_ThrowsException() {
        String shortSecret = Base64.getEncoder().encodeToString("too-short".getBytes());

        assertThrows(IllegalStateException.class, () -> new JwtUtil(shortSecret, 60000L));
        assertThrows(IllegalStateException.class, () -> new JwtUtil("   ", 60000L));
    }

    @ParameterizedTest
    @CsvSource({"32,HS256", "47,HS256", "48,HS384", "63,HS384", "64,HS512", "70,HS512"})
    void preservesIssuerAlgorithmAtKeySizeBoundaries(int bytes, String expected) {
        String secret = Base64.getEncoder().encodeToString(new byte[bytes]);
        JwtUtil util = new JwtUtil(secret, 60_000);
        String token = util.generateToken(42L, "alice@example.com", "CUSTOMER");

        assertEquals(expected, util.parseToken(token).getAlgorithm());
        assertEquals("42", util.extractUserId(token));
        assertEquals("alice@example.com", util.extractEmail(token));
        assertEquals("CUSTOMER", util.extractRole(token));
    }

    @Test
    void rejectsCompressedHeadersAndNonJwsTokens() {
        JwtUtil util = new JwtUtil(TEST_SECRET, 60_000);
        String token = JWT.create().withHeader(Map.of("zip", "DEF"))
                .withSubject("42").withClaim("email", "alice@example.com").withClaim("role", "CUSTOMER")
                .withExpiresAt(Instant.now().plusSeconds(60))
                .sign(Algorithm.HMAC512(Base64.getDecoder().decode(TEST_SECRET)));

        assertThrows(JWTVerificationException.class, () -> util.parseAuthenticatedUser(token));
        assertFalse(util.validateToken("one.two.three.four.five"));
    }

    @Test
    void requiresExpiryAndIdentityAndPinsTheConfiguredAlgorithm() {
        JwtUtil util = new JwtUtil(TEST_SECRET, 60_000);
        byte[] key = Base64.getDecoder().decode(TEST_SECRET);
        Algorithm signer = Algorithm.HMAC512(key);
        Instant expiry = Instant.now().plusSeconds(60);
        String missingExpiry = JWT.create().withSubject("42").withClaim("role", "ADMIN")
                .withClaim("email", "alice@example.com").sign(signer);
        String missingRole = JWT.create().withSubject("42").withClaim("email", "alice@example.com")
                .withExpiresAt(expiry).sign(signer);
        String wrongAlgorithm = JWT.create().withSubject("42").withClaim("role", "ADMIN")
                .withClaim("email", "alice@example.com").withExpiresAt(expiry).sign(Algorithm.HMAC256(key));

        assertFalse(util.validateToken(missingExpiry));
        assertFalse(util.validateToken(missingRole));
        assertFalse(util.validateToken(wrongAlgorithm));
        assertThrows(IllegalStateException.class, () -> new JwtUtil("invalid!base64", 60_000));
    }
}
