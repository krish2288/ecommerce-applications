package com.ecommerce.gateway.security;

import com.auth0.jwt.interfaces.DecodedJWT;
import com.ecommerce.security.AccessTokenVerifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.Locale;
import java.util.Set;

@Component
public class JwtUtil {

    private static final Set<String> SUPPORTED_ROLES = Set.of("CUSTOMER", "ADMIN");

    private final AccessTokenVerifier verifier;

    public JwtUtil(@Value("${jwt.secret}") String jwtSecret) {
        this.verifier = new AccessTokenVerifier(jwtSecret);
    }

    public AuthenticatedUser parseAuthenticatedUser(String token) {
        DecodedJWT jwt = verifier.verify(token);
        String email = jwt.getClaim("email").asString();
        String role = jwt.getClaim("role").asString();
        role = role.trim().toUpperCase(Locale.ROOT);
        if (!SUPPORTED_ROLES.contains(role)) {
            throw new IllegalArgumentException("Unsupported JWT role claim");
        }
        return new AuthenticatedUser(Long.parseLong(jwt.getSubject()), email, role);
    }
}
