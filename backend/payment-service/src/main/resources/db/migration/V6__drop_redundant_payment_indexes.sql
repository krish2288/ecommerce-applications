ALTER TABLE payments
    DROP INDEX idx_payments_order_id,
    DROP INDEX idx_payments_reference;
