-- Update default column currency to INR for newly inserted rows while preserving
-- historical USD records untouched on payments, payment_transactions, and payment_refunds.

ALTER TABLE payments
    MODIFY COLUMN currency VARCHAR(3) NOT NULL DEFAULT 'INR';

ALTER TABLE payment_transactions
    MODIFY COLUMN currency VARCHAR(3) NOT NULL DEFAULT 'INR';

ALTER TABLE payment_refunds
    MODIFY COLUMN currency VARCHAR(3) NOT NULL DEFAULT 'INR';
