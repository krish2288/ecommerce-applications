ALTER TABLE orders
    ADD COLUMN payment_claim_status VARCHAR(30) NOT NULL DEFAULT 'NONE' AFTER payment_status,
    ADD COLUMN payment_claim_attempt_id VARCHAR(64) NULL AFTER payment_claim_status,
    ADD COLUMN payment_claim_updated_at TIMESTAMP NULL AFTER payment_claim_attempt_id,
    ADD COLUMN reconciliation_status VARCHAR(30) NOT NULL DEFAULT 'NONE' AFTER inventory_status,
    ADD INDEX idx_order_payment_claim_status (payment_claim_status),
    ADD INDEX idx_order_reconciliation_status (reconciliation_status);

CREATE TABLE IF NOT EXISTS order_outbox_events (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    event_id VARCHAR(64) NOT NULL UNIQUE,
    aggregate_id BIGINT NOT NULL,
    topic VARCHAR(100) NOT NULL,
    partition_key VARCHAR(100) NOT NULL,
    event_type VARCHAR(60) NOT NULL,
    payload_json TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    retry_count INT NOT NULL DEFAULT 0,
    next_retry_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_error VARCHAR(500) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_order_outbox_status_next (status, next_retry_at),
    INDEX idx_order_outbox_aggregate (aggregate_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
