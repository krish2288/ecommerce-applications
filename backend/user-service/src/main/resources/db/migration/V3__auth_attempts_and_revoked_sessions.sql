CREATE TABLE auth_attempts (
    window_start BIGINT NOT NULL,
    bucket BINARY(32) NOT NULL,
    attempts INT NOT NULL,
    PRIMARY KEY (window_start, bucket)
) ENGINE=InnoDB;

CREATE TABLE revoked_sessions (
    token_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    expires_at BIGINT NOT NULL,
    INDEX idx_revoked_expiry (expires_at)
) ENGINE=InnoDB;
