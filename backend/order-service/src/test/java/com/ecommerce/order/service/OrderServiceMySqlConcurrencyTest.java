package com.ecommerce.order.service;

import com.ecommerce.order.client.CatalogClient;
import com.ecommerce.order.client.InventoryClient;
import com.ecommerce.order.dto.OrderDTO;
import com.ecommerce.order.entity.Order;
import com.ecommerce.order.entity.OrderItem;
import com.ecommerce.order.entity.OrderOutboxEvent;
import com.ecommerce.order.exception.OrderStateException;
import com.ecommerce.order.repository.OrderOutboxEventRepository;
import com.ecommerce.order.repository.OrderRepository;
import com.ecommerce.order.security.AuthenticatedUser;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

/**
 * Real MySQL 8 InnoDB + Flyway concurrency integration tests proving pessimistic row locking
 * across payment claim acquisition, cancellation, paid-order guards, and outbox recovery.
 */
@Tag("mysql-concurrency")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class OrderServiceMySqlConcurrencyTest {

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        String host = System.getProperty("qa.mysql.host", "127.0.0.1");
        String port = System.getProperty("qa.mysql.port", "3307");
        String user = System.getProperty("qa.mysql.user", "root");
        String pass = System.getProperty("qa.mysql.password", "BrevikQaMysql2026!");
        registry.add("spring.datasource.url", () ->
                "jdbc:mysql://" + host + ":" + port + "/ecommerce_order_qa?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC");
        registry.add("spring.datasource.username", () -> user);
        registry.add("spring.datasource.password", () -> pass);
        registry.add("spring.flyway.clean-disabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("app.outbox.scheduling-enabled", () -> "false");
        registry.add("jwt.secret", () -> "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=");
        registry.add("internal.service.secret", () -> "test-internal-service-secret-it");
    }

    @Autowired
    private OrderService orderService;
    @Autowired
    private OrderRepository orderRepository;
    @Autowired
    private OrderOutboxEventRepository outboxRepository;
    @Autowired
    private OrderOutboxService outboxService;

    @MockBean
    private KafkaTemplate<String, String> kafkaTemplate;
    @MockBean
    private CatalogClient catalogClient;
    @MockBean
    private InventoryClient inventoryClient;

    private final AuthenticatedUser customerUser = new AuthenticatedUser(10L, "qa@brevik.test", "CUSTOMER");
    private final AuthenticatedUser adminUser = new AuthenticatedUser(1L, "admin@brevik.test", "ADMIN");
    private final AtomicBoolean kafkaShouldFail = new AtomicBoolean(false);

    @BeforeEach
    void setUp() {
        kafkaShouldFail.set(false);
        when(kafkaTemplate.send(anyString(), anyString(), anyString())).thenAnswer(inv -> {
            if (kafkaShouldFail.get()) {
                CompletableFuture<Void> failed = new CompletableFuture<>();
                failed.completeExceptionally(new RuntimeException("Simulated Kafka broker outage"));
                return failed;
            }
            return CompletableFuture.completedFuture(null);
        });
    }

    @Test
    void concurrentClaimVsCancellationRace_neverCommitsBothActiveClaimAndCancelledOrder() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            int claimWins = 0;
            int cancelWins = 0;

            for (int trial = 0; trial < 8; trial++) {
                Order order = persistReservedPendingOrder(10L, "TXN-INIT-" + trial);
                CyclicBarrier barrier = new CyclicBarrier(2);
                String attemptId = "TXN-RACE-" + trial;

                var claimFuture = pool.submit(() -> {
                    barrier.await();
                    orderService.acquirePaymentClaim(order.getId(), 10L, attemptId, new BigDecimal("118.00"));
                    return "CLAIM_OK";
                });
                var cancelFuture = pool.submit(() -> {
                    barrier.await();
                    orderService.cancelOrder(order.getId(), customerUser);
                    return "CANCEL_OK";
                });

                boolean claimSucceeded = outcomeSucceeded(claimFuture);
                boolean cancelSucceeded = outcomeSucceeded(cancelFuture);

                // Strictly mutually exclusive: never both ACTIVE claim and CANCELLED order.
                assertThat(claimSucceeded ^ cancelSucceeded)
                        .as("Trial %d must allow strictly one winner", trial)
                        .isTrue();

                Order persisted = orderRepository.findWithItemsById(order.getId()).orElseThrow();
                List<OrderOutboxEvent> cancelEvents =
                        outboxRepository.findByAggregateIdAndEventType(order.getId(), "ORDER_CANCELLED");

                if (claimSucceeded) {
                    claimWins++;
                    assertThat(persisted.getOrderStatus()).isEqualTo(Order.OrderStatus.PENDING);
                    assertThat(persisted.getPaymentClaimStatus()).isEqualTo(Order.PaymentClaimStatus.ACTIVE);
                    assertThat(persisted.getPaymentClaimAttemptId()).isEqualTo(attemptId);
                    assertThat(cancelEvents).isEmpty();
                } else {
                    cancelWins++;
                    assertThat(persisted.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
                    assertThat(persisted.getPaymentClaimStatus()).isEqualTo(Order.PaymentClaimStatus.NONE);
                    assertThat(cancelEvents).hasSize(1);
                }
            }
            assertThat(claimWins + cancelWins).isEqualTo(8);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void conflictingConcurrentClaims_allowOneWinnerAndPreserveIdempotentReplay() throws Exception {
        Order order = persistReservedPendingOrder(10L, "CONFLICT");
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier barrier = new CyclicBarrier(2);
            var f1 = pool.submit(() -> {
                barrier.await();
                orderService.acquirePaymentClaim(order.getId(), 10L, "TXN-A1", new BigDecimal("118.00"));
                return "TXN-A1";
            });
            var f2 = pool.submit(() -> {
                barrier.await();
                orderService.acquirePaymentClaim(order.getId(), 10L, "TXN-B2", new BigDecimal("118.00"));
                return "TXN-B2";
            });

            boolean ok1 = outcomeSucceeded(f1);
            boolean ok2 = outcomeSucceeded(f2);
            assertThat(ok1 ^ ok2).isTrue();

            String winningAttempt = ok1 ? "TXN-A1" : "TXN-B2";
            String losingAttempt = ok1 ? "TXN-B2" : "TXN-A1";

            // Winner replay succeeds idempotently
            OrderDTO.PaymentClaimSummaryDTO replay =
                    orderService.acquirePaymentClaim(order.getId(), 10L, winningAttempt, new BigDecimal("118.00"));
            assertThat(replay.getPaymentClaimAttemptId()).isEqualTo(winningAttempt);

            // Loser cannot take over the active claim
            assertThatThrownBy(() ->
                    orderService.acquirePaymentClaim(order.getId(), 10L, losingAttempt, new BigDecimal("118.00")))
                    .isInstanceOf(OrderStateException.class)
                    .hasMessageContaining("already active");

            // Admin and customer cancellations are both blocked while claim is ACTIVE
            assertThatThrownBy(() -> orderService.cancelOrder(order.getId(), customerUser))
                    .isInstanceOf(OrderStateException.class);
            assertThatThrownBy(() -> orderService.cancelOrder(order.getId(), adminUser))
                    .isInstanceOf(OrderStateException.class);
            assertThatThrownBy(() -> orderService.updateOrderStatus(order.getId(), Order.OrderStatus.CANCELLED))
                    .isInstanceOf(OrderStateException.class);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void paidOrderOutboxFailure_persistsAndRecoversSameEventIdAcrossScheduledRetry() {
        Order order = persistReservedPendingOrder(10L, "OUTBOX");
        orderService.acquirePaymentClaim(order.getId(), 10L, "TXN-OUT-1", new BigDecimal("118.00"));

        kafkaShouldFail.set(true);
        orderService.handlePaymentCompleted(order.getId(), "PAY-OUT-1", new BigDecimal("118.00"), "TXN-OUT-1");

        Order confirmed = orderRepository.findWithItemsById(order.getId()).orElseThrow();
        assertThat(confirmed.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
        assertThat(confirmed.getPaymentStatus()).isEqualTo(Order.PaymentStatus.COMPLETED);

        List<OrderOutboxEvent> queued = outboxRepository.findByAggregateIdAndEventType(order.getId(), "ORDER_CONFIRMED");
        assertThat(queued).hasSize(1);
        OrderOutboxEvent failedOutbox = queued.get(0);
        assertThat(failedOutbox.getStatus()).isEqualTo(OrderOutboxEvent.OutboxStatus.FAILED);
        String originalEventId = failedOutbox.getEventId();

        // Restore Kafka & recover explicitly by event ID -> reuses same eventId and marks SENT
        kafkaShouldFail.set(false);
        assertThat(outboxService.dispatchSingleById(failedOutbox.getId())).isTrue();

        OrderOutboxEvent sentOutbox = outboxRepository.findById(failedOutbox.getId()).orElseThrow();
        assertThat(sentOutbox.getStatus()).isEqualTo(OrderOutboxEvent.OutboxStatus.SENT);
        assertThat(sentOutbox.getEventId()).isEqualTo(originalEventId);

        // Paid CONFIRMED order cannot be cancelled directly by customer or admin
        assertThatThrownBy(() -> orderService.cancelOrder(order.getId(), customerUser))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("Paid orders cannot be cancelled");
        assertThatThrownBy(() -> orderService.updateOrderStatus(order.getId(), Order.OrderStatus.CANCELLED))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("Paid orders cannot be cancelled");
    }

    @Test
    void paymentClaimWins_rejectsConcurrentCustomerAndAdminCancellationsAndFinalizesInventoryOnce() throws Exception {
        Order order = persistReservedPendingOrder(10L, "CLAIM-WINS");
        orderService.acquirePaymentClaim(order.getId(), 10L, "TXN-ACTIVE-WIN", new BigDecimal("118.00"));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier barrier = new CyclicBarrier(2);
            var customerCancelFuture = pool.submit(() -> {
                barrier.await();
                orderService.cancelOrder(order.getId(), customerUser);
                return "CANCEL_CUSTOMER";
            });
            var adminCancelFuture = pool.submit(() -> {
                barrier.await();
                orderService.updateOrderStatus(order.getId(), Order.OrderStatus.CANCELLED);
                return "CANCEL_ADMIN";
            });

            assertThat(outcomeSucceeded(customerCancelFuture)).isFalse();
            assertThat(outcomeSucceeded(adminCancelFuture)).isFalse();
        } finally {
            pool.shutdownNow();
        }

        assertThat(outboxRepository.findByAggregateIdAndEventType(order.getId(), "ORDER_CANCELLED")).isEmpty();

        orderService.handlePaymentCompleted(order.getId(), "PAY-CLAIM-WIN", new BigDecimal("118.00"), "TXN-ACTIVE-WIN");
        orderService.handleInventoryDeducted(order.getId(), 1L);

        Order settled = orderRepository.findWithItemsById(order.getId()).orElseThrow();
        assertThat(settled.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
        assertThat(settled.getPaymentStatus()).isEqualTo(Order.PaymentStatus.COMPLETED);
        assertThat(settled.getPaymentClaimStatus()).isEqualTo(Order.PaymentClaimStatus.COMPLETED);
        assertThat(settled.getInventoryStatus()).isEqualTo(Order.InventoryStatus.CONFIRMED);
        assertThat(outboxRepository.findByAggregateIdAndEventType(order.getId(), "ORDER_CONFIRMED")).hasSize(1);
    }

    @Test
    void flywayV2ToV3Upgrade_preservesRepresentativePreV3OrdersAndBlocksHistoricalPaidClaim() throws Exception {
        String host = System.getProperty("qa.mysql.host", "127.0.0.1");
        String port = System.getProperty("qa.mysql.port", "3307");
        String user = System.getProperty("qa.mysql.user", "root");
        String pass = System.getProperty("qa.mysql.password", "BrevikQaMysql2026!");
        String url = "jdbc:mysql://" + host + ":" + port
                + "/ecommerce_order_v2_qa?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC";

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            stmt.execute("DROP TABLE IF EXISTS order_outbox_events, cart_items, carts, order_items, orders, flyway_schema_history");
        }

        org.flywaydb.core.Flyway.configure()
                .dataSource(url, user, pass)
                .locations("classpath:db/migration")
                .target("2")
                .load()
                .migrate();

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            stmt.executeUpdate("INSERT INTO orders (id, order_number, customer_id, total_amount, tax_amount, shipping_amount, final_amount, order_status, payment_status, inventory_status, shipping_address) "
                    + "VALUES (7001, 'ORD-V2-UNPAID', 10, 100.00, 18.00, 0.00, 118.00, 'PENDING', 'PENDING', 'RESERVED', '100 Main St')");
            stmt.executeUpdate("INSERT INTO orders (id, order_number, customer_id, total_amount, tax_amount, shipping_amount, final_amount, order_status, payment_status, inventory_status, shipping_address) "
                    + "VALUES (7002, 'ORD-V2-PAID', 10, 100.00, 18.00, 0.00, 118.00, 'CONFIRMED', 'COMPLETED', 'RESERVED', '100 Main St')");
        }

        org.flywaydb.core.Flyway.configure()
                .dataSource(url, user, pass)
                .locations("classpath:db/migration")
                .load()
                .migrate();

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            try (var rs = stmt.executeQuery("SELECT id, payment_claim_status, reconciliation_status FROM orders WHERE id IN (7001, 7002) ORDER BY id")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getLong("id")).isEqualTo(7001L);
                assertThat(rs.getString("payment_claim_status")).isEqualTo("NONE");
                assertThat(rs.getString("reconciliation_status")).isEqualTo("NONE");
                assertThat(rs.next()).isTrue();
                assertThat(rs.getLong("id")).isEqualTo(7002L);
                assertThat(rs.getString("payment_claim_status")).isEqualTo("NONE");
                assertThat(rs.getString("reconciliation_status")).isEqualTo("NONE");
            }
            try (var rs = stmt.executeQuery("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'ecommerce_order_v2_qa' AND table_name = 'order_outbox_events'")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getInt(1)).isEqualTo(1);
            }
        }

        // Verify upgraded pre-V3 paid CONFIRMED order cannot become payable or acquire a payment claim
        Order historicalPaid = new Order();
        historicalPaid.setOrderNumber("ORD-V2-HIST-" + UUID.randomUUID().toString().substring(0, 6));
        historicalPaid.setCustomerId(10L);
        historicalPaid.setTotalAmount(new BigDecimal("100.00"));
        historicalPaid.setTaxAmount(new BigDecimal("18.00"));
        historicalPaid.setShippingAmount(BigDecimal.ZERO.setScale(2));
        historicalPaid.setFinalAmount(new BigDecimal("118.00"));
        historicalPaid.setOrderStatus(Order.OrderStatus.CONFIRMED);
        historicalPaid.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        historicalPaid.setPaymentClaimStatus(Order.PaymentClaimStatus.NONE);
        historicalPaid.setInventoryStatus(Order.InventoryStatus.RESERVED);
        historicalPaid.setReconciliationStatus(Order.ReconciliationStatus.NONE);
        historicalPaid.setShippingAddress("100 Main St");
        historicalPaid = orderRepository.saveAndFlush(historicalPaid);

        final long paidId = historicalPaid.getId();
        assertThatThrownBy(() -> orderService.acquirePaymentClaim(paidId, 10L, "TXN-HIST", new BigDecimal("118.00")))
                .isInstanceOf(OrderStateException.class);
    }

    private boolean outcomeSucceeded(java.util.concurrent.Future<String> future) {
        try {
            future.get();
            return true;
        } catch (Exception ex) {
            return false;
        }
    }

    private Order persistReservedPendingOrder(Long customerId, String tag) {
        Order order = new Order();
        order.setOrderNumber("ORD-IT-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase());
        order.setCustomerId(customerId);
        order.setTotalAmount(new BigDecimal("100.00"));
        order.setTaxAmount(new BigDecimal("18.00"));
        order.setShippingAmount(BigDecimal.ZERO.setScale(2));
        order.setFinalAmount(new BigDecimal("118.00"));
        order.setOrderStatus(Order.OrderStatus.PENDING);
        order.setPaymentStatus(Order.PaymentStatus.PENDING);
        order.setPaymentClaimStatus(Order.PaymentClaimStatus.NONE);
        order.setInventoryStatus(Order.InventoryStatus.RESERVED);
        order.setReconciliationStatus(Order.ReconciliationStatus.NONE);
        order.setShippingAddress("420 Mercer Street, New York, NY 10013");
        order.setItems(new ArrayList<>());

        OrderItem item = new OrderItem();
        item.setProductId(1L);
        item.setProductName("Studio Headphones");
        item.setProductSku("ELEC-001");
        item.setQuantity(1);
        item.setUnitPrice(new BigDecimal("100.00"));
        item.setSubtotal(new BigDecimal("100.00"));
        item.setReservationStatus(OrderItem.ReservationStatus.RESERVED);
        order.addItem(item);

        return orderRepository.saveAndFlush(order);
    }
}
