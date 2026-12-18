-- Persist explicit currency metadata on orders and carts.
-- Existing pre-V7 rows are backfilled with 'USD' to preserve historical transaction semantics,
-- after which the column defaults switch to 'INR' for newly created rows.

ALTER TABLE orders
    ADD COLUMN currency VARCHAR(3) NOT NULL DEFAULT 'USD' AFTER final_amount;

ALTER TABLE orders
    MODIFY COLUMN currency VARCHAR(3) NOT NULL DEFAULT 'INR';

ALTER TABLE carts
    ADD COLUMN currency VARCHAR(3) NOT NULL DEFAULT 'USD' AFTER customer_id;

ALTER TABLE carts
    MODIFY COLUMN currency VARCHAR(3) NOT NULL DEFAULT 'INR';
