package com.ecommerce.security;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.auth0.jwt.exceptions.JWTVerificationException;
import com.auth0.jwt.interfaces.DecodedJWT;
import com.auth0.jwt.interfaces.JWTVerifier;

import java.util.Base64;
import java.util.List;

/** One verification policy for the gateway and all six downstream services. */
public final class AccessTokenVerifier {

    private static final List<String> IDENTITY_CLAIMS = List.of("sub", "email", "role");

    private final JWTVerifier verifier;

    public AccessTokenVerifier(String secret) {
        this(algorithmFor(secret));
    }

    public AccessTokenVerifier(Algorithm algorithm) {
        this.verifier = JWT.require(algorithm).build();
    }

    public static Algorithm algorithmFor(String secret) {
        if (secret == null || secret.isBlank()) {
            throw new IllegalStateException("JWT secret must be configured via JWT_SECRET");
        }
        byte[] key;
        try {
            key = Base64.getDecoder().decode(secret.trim());
        } catch (IllegalArgumentException ex) {
            throw new IllegalStateException("JWT_SECRET must be Base64 encoded", ex);
        }
        // Match the existing issuer's key sizes. Never select an algorithm from a token header.
        if (key.length >= 64) return Algorithm.HMAC512(key);
        if (key.length >= 48) return Algorithm.HMAC384(key);
        if (key.length >= 32) return Algorithm.HMAC256(key);
        throw new IllegalStateException("JWT secret must decode to at least 256 bits (32 bytes)");
    }

    public DecodedJWT verify(String token) {
        if (token == null || token.isBlank()) {
            throw new JWTVerificationException("Missing access token");
        }
        // java-jwt verifies compact JWS signatures and checks exp, nbf and iat when present.
        DecodedJWT jwt = verifier.verify(token);
        if (!jwt.getHeaderClaim("zip").isMissing() || !jwt.getHeaderClaim("crit").isMissing()
                || !jwt.getHeaderClaim("b64").isMissing()) {
            throw new JWTVerificationException("Unsupported access token header");
        }
        if (jwt.getExpiresAtAsInstant() == null) {
            throw new JWTVerificationException("Missing access token expiration");
        }
        for (String name : IDENTITY_CLAIMS) {
            String value = jwt.getClaim(name).asString();
            if (value == null || value.isBlank()) {
                throw new JWTVerificationException("Missing or invalid identity claim");
            }
        }
        return jwt;
    }
}
