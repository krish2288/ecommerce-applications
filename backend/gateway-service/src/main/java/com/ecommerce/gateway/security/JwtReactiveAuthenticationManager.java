package com.ecommerce.gateway.security;

import com.auth0.jwt.exceptions.JWTVerificationException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.ReactiveAuthenticationManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.stereotype.Component;
import reactor.core.publisher.Mono;

import java.util.List;

/**
 * Non-blocking reactive authentication manager verifying Bearer JWT credentials.
 */
@Component
public class JwtReactiveAuthenticationManager implements ReactiveAuthenticationManager {

    private static final Logger logger = LoggerFactory.getLogger(JwtReactiveAuthenticationManager.class);

    private final JwtUtil jwtUtil;

    public JwtReactiveAuthenticationManager(JwtUtil jwtUtil) {
        this.jwtUtil = jwtUtil;
    }

    @Override
    public Mono<Authentication> authenticate(Authentication authentication) {
        Object credentials = authentication.getCredentials();
        if (!(credentials instanceof String token) || token.isBlank()) {
            return Mono.error(new BadCredentialsException("Invalid Authorization header"));
        }
        try {
            AuthenticatedUser principal = jwtUtil.parseAuthenticatedUser(token);
            SimpleGrantedAuthority authority = new SimpleGrantedAuthority("ROLE_" + principal.getRole());
            return Mono.just(new UsernamePasswordAuthenticationToken(principal, token, List.of(authority)));
        } catch (JWTVerificationException | IllegalArgumentException ex) {
            logger.debug("Rejected invalid or expired JWT at gateway: {}", ex.getClass().getSimpleName());
            return Mono.error(new BadCredentialsException("Invalid or expired authentication token", ex));
        }
    }
}

