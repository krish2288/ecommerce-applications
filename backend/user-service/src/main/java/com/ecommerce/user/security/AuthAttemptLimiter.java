package com.ecommerce.user.security;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.Locale;

/** A short transaction before password work. Failed logins cannot roll back their own counters. */
@Service
public class AuthAttemptLimiter {

    public enum Action {
        LOGIN(10, 120), REGISTER(4, 60);

        final int perAccount;
        final int total;

        Action(int perAccount, int total) {
            this.perAccount = perAccount;
            this.total = total;
        }
    }

    private final JdbcTemplate jdbc;

    public AuthAttemptLimiter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public int retryAfterSeconds(Action action, String email) {
        long now = Instant.now().getEpochSecond();
        long start = now - now % 60;
        int wait = (int) (start + 60 - now);
        // Always lock the action first. Bound new account keys even if emails constantly change.
        int total = increment(start, action.name());
        if (total == 1) {
            jdbc.update("DELETE FROM auth_attempts WHERE window_start < ?", start - 60);
        }
        if (total > action.total) {
            return wait;
        }
        String account = action.name() + ":" + email.trim().toLowerCase(Locale.ROOT);
        if (increment(start, account) <= action.perAccount) {
            return 0;
        }
        // Repeated denials for one account must not consume the remaining site-wide allowance.
        jdbc.update("""
                UPDATE auth_attempts SET attempts = attempts - 1
                WHERE window_start = ? AND bucket = UNHEX(SHA2(?, 256))
                """, start, action.name());
        return wait;
    }

    private int increment(long start, String bucket) {
        jdbc.update("""
                INSERT INTO auth_attempts (window_start, bucket, attempts)
                VALUES (?, UNHEX(SHA2(?, 256)), 1)
                ON DUPLICATE KEY UPDATE attempts = attempts + 1
                """, start, bucket);
        return jdbc.queryForObject("""
                SELECT attempts FROM auth_attempts WHERE window_start = ? AND bucket = UNHEX(SHA2(?, 256))
                """, Integer.class, start, bucket);
    }
}
