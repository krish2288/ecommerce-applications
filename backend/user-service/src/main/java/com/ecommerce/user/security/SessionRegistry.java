package com.ecommerce.user.security;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.Instant;

/** Only revoked token IDs are stored. The account and its current role remain authoritative. */
@Service
public class SessionRegistry {

    private final JdbcTemplate jdbc;

    public SessionRegistry(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public boolean isActive(AuthenticatedUser user) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (
                    SELECT 1 FROM users
                    WHERE id = ? AND status = 'ACTIVE' AND role = ? AND email = ?
                      AND NOT EXISTS (SELECT 1 FROM revoked_sessions WHERE token_id = ?)
                )
                """, Boolean.class, user.getUserId(), user.getRole(), user.getEmail(), user.getTokenId()));
    }

    public void revoke(AuthenticatedUser user) {
        jdbc.update("""
                INSERT INTO revoked_sessions (token_id, expires_at) VALUES (?, ?)
                ON DUPLICATE KEY UPDATE token_id = token_id
                """, user.getTokenId(), user.getExpiresAt());
        jdbc.update("DELETE FROM revoked_sessions WHERE expires_at <= ?", Instant.now().getEpochSecond());
    }
}
