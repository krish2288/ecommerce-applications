ALTER TABLE payments
    ADD COLUMN fulfillment_committed BOOLEAN NOT NULL DEFAULT FALSE AFTER fulfillment_fence_expires_at,
    ADD COLUMN fulfillment_version BIGINT NOT NULL DEFAULT 0 AFTER fulfillment_committed;
