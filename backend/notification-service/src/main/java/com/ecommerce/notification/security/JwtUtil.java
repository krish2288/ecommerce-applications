package com.ecommerce.notification.security;

import com.auth0.jwt.interfaces.DecodedJWT;
import com.ecommerce.security.AccessTokenVerifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class JwtUtil {

    private final AccessTokenVerifier verifier;

    public JwtUtil(@Value("${jwt.secret}") String jwtSecret) {
        this.verifier = new AccessTokenVerifier(jwtSecret);
    }

    public AuthenticatedUser parseAuthenticatedUser(String token) {
        DecodedJWT jwt = verifier.verify(token);
        String email = jwt.getClaim("email").asString();
        String role = jwt.getClaim("role").asString();
        return new AuthenticatedUser(Long.parseLong(jwt.getSubject()), email, role);
    }
}
