package com.ecommerce.order.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;

/**
 * Authenticates trusted service-to-service callers on {@code /api/internal/**} using
 * constant-time shared-secret comparison (`X-Internal-Service-Token`).
 * Fails closed when the configured secret is absent or blank and strips any prior user
 * authentication so customer or ADMIN JWTs cannot invoke internal coordination endpoints.
 */
@Component
public class InternalServiceAuthenticationFilter extends OncePerRequestFilter {

    public static final String INTERNAL_TOKEN_HEADER = "X-Internal-Service-Token";
    private static final String INTERNAL_PATH_PREFIX = "/api/internal/";

    private final byte[] expectedSecretBytes;

    public InternalServiceAuthenticationFilter(
            @Value("${internal.service.secret:}") String configuredSecret) {
        String trimmed = configuredSecret != null ? configuredSecret.trim() : "";
        this.expectedSecretBytes = trimmed.isEmpty()
                ? null
                : trimmed.getBytes(StandardCharsets.UTF_8);
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {

        String path = request.getRequestURI();
        if (path == null || !path.startsWith(INTERNAL_PATH_PREFIX)) {
            filterChain.doFilter(request, response);
            return;
        }

        // Internal endpoints require dedicated service credentials; never inherit user/ADMIN JWT roles.
        SecurityContextHolder.clearContext();

        String supplied = request.getHeader(INTERNAL_TOKEN_HEADER);
        if (expectedSecretBytes != null && supplied != null && !supplied.isBlank()) {
            byte[] suppliedBytes = supplied.trim().getBytes(StandardCharsets.UTF_8);
            if (MessageDigest.isEqual(expectedSecretBytes, suppliedBytes)) {
                UsernamePasswordAuthenticationToken serviceAuth =
                        new UsernamePasswordAuthenticationToken(
                                "internal-service",
                                null,
                                List.of(new SimpleGrantedAuthority("ROLE_INTERNAL_SERVICE")));
                serviceAuth.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));
                SecurityContextHolder.getContext().setAuthentication(serviceAuth);
            }
        }

        filterChain.doFilter(request, response);
    }
}
