package com.ecommerce.user.security;

/**
 * Immutable authenticated user principal derived exclusively from a verified JWT.
 * Replaces untrusted client-supplied identity headers.
 */
public final class AuthenticatedUser {

    private final Long userId;
    private final String email;
    private final String role;
    private final String tokenId;
    private final long expiresAt;

    public AuthenticatedUser(Long userId, String email, String role, String tokenId, long expiresAt) {
        this.userId = userId;
        this.email = email;
        this.role = role;
        this.tokenId = tokenId;
        this.expiresAt = expiresAt;
    }

    public String getTokenId() {
        return tokenId;
    }

    public long getExpiresAt() {
        return expiresAt;
    }

    public Long getUserId() {
        return userId;
    }

    public String getEmail() {
        return email;
    }

    public String getRole() {
        return role;
    }
}
