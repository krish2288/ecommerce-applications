ALTER TABLE orders
    ADD INDEX idx_orders_customer_created (customer_id, created_at),
    ADD INDEX idx_orders_created_at (created_at),
    DROP INDEX idx_order_number;

ALTER TABLE carts
    DROP INDEX idx_cart_customer;
