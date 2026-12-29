package com.ecommerce.user.security;

import com.auth0.jwt.exceptions.JWTVerificationException;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.List;

/**
 * Authenticates incoming requests by validating the Bearer JWT in the Authorization header.
 * Never trusts client-supplied identity headers such as {@code X-User-Id}.
 */
@Component
public class JwtAuthenticationFilter extends OncePerRequestFilter {

    private static final Logger logger = LoggerFactory.getLogger(JwtAuthenticationFilter.class);
    private static final String BEARER_PREFIX = "Bearer ";

    private final JwtUtil jwtUtil;
    private final SessionRegistry sessions;

    public JwtAuthenticationFilter(JwtUtil jwtUtil, SessionRegistry sessions) {
        this.sessions = sessions;
        this.jwtUtil = jwtUtil;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {

        String authHeader = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (authHeader == null || !authHeader.startsWith(BEARER_PREFIX)) {
            filterChain.doFilter(request, response);
            return;
        }

        String token = authHeader.substring(BEARER_PREFIX.length()).trim();
        if (token.isEmpty()) {
            SecurityContextHolder.clearContext();
            filterChain.doFilter(request, response);
            return;
        }

        try {
            AuthenticatedUser principal = jwtUtil.parseAuthenticatedUser(token);
            if (!sessions.isActive(principal)) {
                throw new JWTVerificationException("Inactive session");
            }
            SimpleGrantedAuthority authority = new SimpleGrantedAuthority("ROLE_" + principal.getRole());

            UsernamePasswordAuthenticationToken authentication =
                    new UsernamePasswordAuthenticationToken(principal, null, List.of(authority));
            authentication.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));

            SecurityContextHolder.getContext().setAuthentication(authentication);
        } catch (JWTVerificationException | IllegalArgumentException ex) {
            // Clear any partial security state so Spring Security rejects the request with 401.
            SecurityContextHolder.clearContext();
            logger.debug("Rejected invalid or expired JWT: {}", ex.getClass().getSimpleName());
        }

        filterChain.doFilter(request, response);
    }
}
