ALTER TABLE orders
    ADD COLUMN fulfillment_fence_token VARCHAR(64) NULL AFTER reconciliation_status;
