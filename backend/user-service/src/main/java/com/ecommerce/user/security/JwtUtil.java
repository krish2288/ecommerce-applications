package com.ecommerce.user.security;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.auth0.jwt.exceptions.JWTVerificationException;
import com.auth0.jwt.interfaces.DecodedJWT;
import com.ecommerce.security.AccessTokenVerifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.UUID;

@Component
public class JwtUtil {

    private final AccessTokenVerifier verifier;
    private final Algorithm signingAlgorithm;
    private final long jwtExpirationMs;

    public JwtUtil(
            @Value("${jwt.secret}") String jwtSecret,
            @Value("${jwt.expiration}") long jwtExpirationMs) {
        this.signingAlgorithm = AccessTokenVerifier.algorithmFor(jwtSecret);
        this.verifier = new AccessTokenVerifier(signingAlgorithm);
        this.jwtExpirationMs = jwtExpirationMs;
    }

    public String generateToken(Long userId, String email, String role) {
        Instant now = Instant.now();
        return JWT.create()
                .withJWTId(UUID.randomUUID().toString())
                .withSubject(String.valueOf(userId))
                .withClaim("email", email)
                .withClaim("role", role)
                .withIssuedAt(now)
                .withExpiresAt(now.plusMillis(jwtExpirationMs))
                .sign(signingAlgorithm);
    }

    public boolean validateToken(String token) {
        try {
            parseAuthenticatedUser(token);
            return true;
        } catch (JWTVerificationException | IllegalArgumentException ex) {
            return false;
        }
    }

    public DecodedJWT parseToken(String token) {
        return verifier.verify(token);
    }

    public String extractUserId(String token) {
        return parseToken(token).getSubject();
    }

    public String extractEmail(String token) {
        return parseToken(token).getClaim("email").asString();
    }

    public String extractRole(String token) {
        return parseToken(token).getClaim("role").asString();
    }

    public AuthenticatedUser parseAuthenticatedUser(String token) {
        DecodedJWT jwt = verifier.verify(token);
        String email = jwt.getClaim("email").asString();
        String role = jwt.getClaim("role").asString();
        String id = jwt.getId();
        if (id == null || !UUID.fromString(id).toString().equals(id)) {
            throw new JWTVerificationException("Missing or invalid session identifier");
        }
        return new AuthenticatedUser(Long.parseLong(jwt.getSubject()), email, role,
                id, jwt.getExpiresAtAsInstant().getEpochSecond());
    }
}
