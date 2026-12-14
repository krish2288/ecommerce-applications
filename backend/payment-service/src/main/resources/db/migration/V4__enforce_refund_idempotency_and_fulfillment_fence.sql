ALTER TABLE payments
    ADD COLUMN fulfillment_fence_token VARCHAR(64) NULL AFTER claim_acquired,
    ADD COLUMN fulfillment_fence_expires_at TIMESTAMP NULL AFTER fulfillment_fence_token,
    ADD INDEX idx_payments_fulfillment_fence (fulfillment_fence_expires_at);

ALTER TABLE payment_refunds
    ADD CONSTRAINT uk_payment_refund_global_idempotency UNIQUE (idempotency_key);
