package com.ecommerce.order.service;

import com.ecommerce.order.client.CatalogClient;
import com.ecommerce.order.client.InventoryClient;
import com.ecommerce.order.client.PaymentClient;
import com.ecommerce.order.dto.CartDTO;
import com.ecommerce.order.dto.CatalogProductResponse;
import com.ecommerce.order.dto.InternalPaymentSummaryResponse;
import com.ecommerce.order.dto.OrderDTO;
import com.ecommerce.order.entity.Cart;
import com.ecommerce.order.entity.Order;
import com.ecommerce.order.entity.OrderItem;
import com.ecommerce.order.entity.OrderOutboxEvent;
import com.ecommerce.order.event.InventoryEventConsumer;
import com.ecommerce.order.exception.OrderStateException;
import tools.jackson.databind.ObjectMapper;
import com.ecommerce.order.repository.CartRepository;
import com.ecommerce.order.repository.OrderOutboxEventRepository;
import com.ecommerce.order.repository.OrderRepository;
import com.ecommerce.order.security.AuthenticatedUser;
import tools.jackson.databind.JsonNode;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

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
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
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
    private CartRepository cartRepository;

    @Autowired
    private EntityManagerFactory entityManagerFactory;
    @Autowired
    private OrderOutboxEventRepository outboxRepository;
    @Autowired
    private OrderOutboxService outboxService;
    @Autowired
    private ObjectMapper objectMapper;

    @MockitoBean
    private KafkaTemplate<String, String> kafkaTemplate;
    @MockitoBean
    private CatalogClient catalogClient;
    @MockitoBean
    private InventoryClient inventoryClient;
    @MockitoBean
    private PaymentClient paymentClient;

    private final AuthenticatedUser customerUser = new AuthenticatedUser(10L, "qa@brevik.test", "CUSTOMER");
    private final AuthenticatedUser adminUser = new AuthenticatedUser(1L, "admin@brevik.test", "ADMIN");
    private final AtomicBoolean kafkaShouldFail = new AtomicBoolean(false);

    @BeforeEach
    void setUp() {
        kafkaShouldFail.set(false);
        when(paymentClient.getPaymentSummaryByOrderId(anyLong())).thenAnswer(inv -> {
            InternalPaymentSummaryResponse summary = new InternalPaymentSummaryResponse();
            summary.setOrderId(inv.getArgument(0));
            summary.setStatus("COMPLETED");
            summary.setRefunds(List.of());
            return summary;
        });
        when(paymentClient.authorizeFulfillment(anyLong(), anyString())).thenAnswer(inv -> {
            InternalPaymentSummaryResponse summary = new InternalPaymentSummaryResponse();
            summary.setOrderId(inv.getArgument(0));
            summary.setStatus("COMPLETED");
            summary.setRefunds(List.of());
            return summary;
        });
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
                    assertOrderCancelledOutboxComposition(cancelEvents, persisted.getId(), 1, List.of(1L));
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
            try (var rs = stmt.executeQuery("SELECT id, payment_claim_status, reconciliation_status, currency FROM orders WHERE id IN (7001, 7002) ORDER BY id")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getLong("id")).isEqualTo(7001L);
                assertThat(rs.getString("payment_claim_status")).isEqualTo("NONE");
                assertThat(rs.getString("reconciliation_status")).isEqualTo("NONE");
                assertThat(rs.getString("currency")).isEqualTo("USD");
                assertThat(rs.next()).isTrue();
                assertThat(rs.getLong("id")).isEqualTo(7002L);
                assertThat(rs.getString("payment_claim_status")).isEqualTo("NONE");
                assertThat(rs.getString("reconciliation_status")).isEqualTo("NONE");
                assertThat(rs.getString("currency")).isEqualTo("USD");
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

    @Test
    void waveB1_pendingPartiallyReservedAndMixedCancellationSafety() {
        // 1. Cancelled PENDING order MUST NOT be marked RELEASED before confirmation, MUST enqueue ORDER_CANCELLED,
        //    and MUST settle cleanly once INVENTORY_RELEASED confirms.
        Order pendingOrder = persistMultiItemOrder(10L, Order.InventoryStatus.PENDING,
                OrderItem.ReservationStatus.PENDING, OrderItem.ReservationStatus.PENDING);

        OrderDTO cancelledPending = orderService.cancelOrder(pendingOrder.getId(), customerUser);
        assertThat(cancelledPending.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(cancelledPending.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PENDING);
        assertOrderCancelledOutboxComposition(
                outboxRepository.findByAggregateIdAndEventType(pendingOrder.getId(), "ORDER_CANCELLED"),
                pendingOrder.getId(), 1, List.of(1L, 2L));

        // Duplicate cancellation must be idempotent and enqueue ZERO additional ORDER_CANCELLED summary or item events.
        orderService.cancelOrder(pendingOrder.getId(), customerUser);
        assertOrderCancelledOutboxComposition(
                outboxRepository.findByAggregateIdAndEventType(pendingOrder.getId(), "ORDER_CANCELLED"),
                pendingOrder.getId(), 1, List.of(1L, 2L));

        // Delayed PAYMENT_FAILED on an already CANCELLED order must NOT re-emit duplicate ORDER_CANCELLED events.
        orderService.handlePaymentFailed(pendingOrder.getId(), "PAY-LATE", "Timeout");
        assertOrderCancelledOutboxComposition(
                outboxRepository.findByAggregateIdAndEventType(pendingOrder.getId(), "ORDER_CANCELLED"),
                pendingOrder.getId(), 1, List.of(1L, 2L));

        // Direct PAYMENT_FAILED on a multi-item PENDING order must emit item-level stock releases ONLY (zero order-level summary).
        Order payFailedOrder = persistMultiItemOrder(10L, Order.InventoryStatus.RESERVED,
                OrderItem.ReservationStatus.RESERVED, OrderItem.ReservationStatus.RESERVED);
        orderService.handlePaymentFailed(payFailedOrder.getId(), "PAY-FAIL-COMP", "Simulated gateway decline");
        Order failedPersisted = orderRepository.findWithItemsById(payFailedOrder.getId()).orElseThrow();
        assertThat(failedPersisted.getOrderStatus()).isEqualTo(Order.OrderStatus.FAILED);
        assertOrderCancelledOutboxComposition(
                outboxRepository.findByAggregateIdAndEventType(payFailedOrder.getId(), "ORDER_CANCELLED"),
                payFailedOrder.getId(), 0, List.of(1L, 2L));

        // Contradictory release payload (e.g., negative, mismatched positive, or zero against RESERVED)
        // must NOT transition partialOrder or already settled orders; valid zero-qty release settles PENDING.
        Order zeroPendingOrder = persistMultiItemOrder(10L, Order.InventoryStatus.PENDING,
                OrderItem.ReservationStatus.PENDING, OrderItem.ReservationStatus.PENDING);
        orderService.cancelOrder(zeroPendingOrder.getId(), customerUser);

        InventoryEventConsumer consumer = new InventoryEventConsumer(orderService, objectMapper);
        consumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":" + zeroPendingOrder.getId() + ",\"productId\":1,\"quantity\":-2}",
                mock(org.springframework.kafka.support.Acknowledgment.class));
        consumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":" + zeroPendingOrder.getId() + ",\"productId\":1,\"quantity\":99}",
                mock(org.springframework.kafka.support.Acknowledgment.class));
        Order unchangedAfterBad = orderRepository.findWithItemsById(zeroPendingOrder.getId()).orElseThrow();
        assertThat(unchangedAfterBad.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PENDING);
        assertThat(unchangedAfterBad.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.PENDING);

        consumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":" + zeroPendingOrder.getId() + ",\"productId\":1,\"quantity\":0}",
                mock(org.springframework.kafka.support.Acknowledgment.class));
        consumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":" + zeroPendingOrder.getId() + ",\"productId\":1,\"quantity\":0}",
                mock(org.springframework.kafka.support.Acknowledgment.class));
        consumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":" + zeroPendingOrder.getId() + ",\"productId\":2,\"quantity\":0}",
                mock(org.springframework.kafka.support.Acknowledgment.class));
        Order settledZero = orderRepository.findWithItemsById(zeroPendingOrder.getId()).orElseThrow();
        assertThat(settledZero.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(settledZero.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
        assertThat(settledZero.getItems())
                .extracting(OrderItem::getReservationStatus)
                .containsOnly(OrderItem.ReservationStatus.RELEASED);

        // 2. Cancelled PARTIALLY_RESERVED order (item1=RESERVED, item2=PENDING) MUST NOT claim RELEASED until BOTH confirm.
        Order partialOrder = persistMultiItemOrder(10L, Order.InventoryStatus.PARTIALLY_RESERVED,
                OrderItem.ReservationStatus.RESERVED, OrderItem.ReservationStatus.PENDING);
        OrderDTO cancelledPartial = orderService.cancelOrder(partialOrder.getId(), customerUser);
        assertThat(cancelledPartial.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(cancelledPartial.getInventoryStatus())
                .as("PARTIALLY_RESERVED order must NOT mark RELEASED synchronously before inventory confirmation")
                .isEqualTo(Order.InventoryStatus.PARTIALLY_RESERVED);
        assertThat(cancelledPartial.getItems())
                .extracting(OrderDTO.OrderItemDTO::getReservationStatus)
                .containsExactly(OrderItem.ReservationStatus.RESERVED, OrderItem.ReservationStatus.PENDING);

        // First item release confirms -> order remains PARTIALLY_RESERVED while item2 is still PENDING
        orderService.handleInventoryReleased(partialOrder.getId(), 1L);
        Order afterItem1Release = orderRepository.findWithItemsById(partialOrder.getId()).orElseThrow();
        assertThat(afterItem1Release.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PARTIALLY_RESERVED);

        // Second item release (from durable CANCELLED tombstone confirmation) arrives -> order completes RELEASED!
        orderService.handleInventoryReleased(partialOrder.getId(), 2L);
        Order afterBothReleased = orderRepository.findWithItemsById(partialOrder.getId()).orElseThrow();
        assertThat(afterBothReleased.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(afterBothReleased.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
        assertThat(afterBothReleased.getItems())
                .extracting(OrderItem::getReservationStatus)
                .containsOnly(OrderItem.ReservationStatus.RELEASED);

        // Late stale INVENTORY_RESERVED after RELEASED must NEVER flip back to RESERVED or allow payment
        orderService.handleInventoryReserved(partialOrder.getId(), 1L, 1);
        Order afterLateReserve = orderRepository.findWithItemsById(partialOrder.getId()).orElseThrow();
        assertThat(afterLateReserve.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(afterLateReserve.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
        assertThat(afterLateReserve.getItems())
                .extracting(OrderItem::getReservationStatus)
                .containsOnly(OrderItem.ReservationStatus.RELEASED);
        assertThatThrownBy(() -> orderService.acquirePaymentClaim(
                partialOrder.getId(), 10L, "TXN-LATE-PAY", new BigDecimal("118.00")))
                .isInstanceOf(OrderStateException.class);
    }

    @Test
    void waveB1_mixedReservedFailedItemsAndLatePayment_preserveConsistency() {
        Order mixedOrder = persistMultiItemOrder(10L, Order.InventoryStatus.PARTIALLY_RESERVED,
                OrderItem.ReservationStatus.RESERVED, OrderItem.ReservationStatus.FAILED);
        OrderDTO cancelled = orderService.cancelOrder(mixedOrder.getId(), customerUser);

        // Must enqueue 1 order-level ORDER_CANCELLED summary PLUS release ONLY for RESERVED/PENDING item1, NOT failed item2
        assertOrderCancelledOutboxComposition(
                outboxRepository.findByAggregateIdAndEventType(mixedOrder.getId(), "ORDER_CANCELLED"),
                mixedOrder.getId(), 1, List.of(1L));
        assertThat(cancelled.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PARTIALLY_RESERVED);

        // Inventory confirms release for item1 -> mixed (RELEASED + FAILED) settles to RELEASED without getting stuck
        orderService.handleInventoryReleased(mixedOrder.getId(), 1L);
        Order settled = orderRepository.findWithItemsById(mixedOrder.getId()).orElseThrow();
        assertThat(settled.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(settled.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
        assertThat(settled.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RELEASED);
        assertThat(settled.getItems().get(1).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.FAILED);

        // Subsequent INVENTORY_FAILED on another item of a RELEASED cancelled order must NOT overwrite RELEASED -> FAILED
        Order twoItemCancelled = persistMultiItemOrder(10L, Order.InventoryStatus.PARTIALLY_RESERVED,
                OrderItem.ReservationStatus.RESERVED, OrderItem.ReservationStatus.PENDING);
        orderService.cancelOrder(twoItemCancelled.getId(), customerUser);
        orderService.handleInventoryReleased(twoItemCancelled.getId(), 1L);
        orderService.handleInventoryFailed(twoItemCancelled.getId(), 2L, "Absent stock");
        Order mixedSettled = orderRepository.findWithItemsById(twoItemCancelled.getId()).orElseThrow();
        assertThat(mixedSettled.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(mixedSettled.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
    }

    @Test
    void waveB1_concurrentCancelVsLateInventoryReserved_bothOrdersStayNonPayableAndReleaseCleanly() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            for (int trial = 0; trial < 8; trial++) {
                Order order = persistMultiItemOrder(10L, Order.InventoryStatus.PENDING,
                        OrderItem.ReservationStatus.PENDING, OrderItem.ReservationStatus.PENDING);

                CyclicBarrier barrier = new CyclicBarrier(2);
                var cancelF = pool.submit(() -> {
                    barrier.await();
                    orderService.cancelOrder(order.getId(), customerUser);
                    return true;
                });
                var reservedF = pool.submit(() -> {
                    barrier.await();
                    orderService.handleInventoryReserved(order.getId(), 1L, 1);
                    return true;
                });

                cancelF.get();
                reservedF.get();

                Order afterRace = orderRepository.findWithItemsById(order.getId()).orElseThrow();
                assertThat(afterRace.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
                assertThat(afterRace.getInventoryStatus()).isNotEqualTo(Order.InventoryStatus.RESERVED);
                List<OrderOutboxEvent> raceEvents =
                        outboxRepository.findByAggregateIdAndEventType(order.getId(), "ORDER_CANCELLED");
                assertThat(raceEvents).hasSizeGreaterThanOrEqualTo(3);

                orderService.handleInventoryReleased(order.getId(), 1L);
                orderService.handleInventoryReleased(order.getId(), 2L);

                Order settled = orderRepository.findWithItemsById(order.getId()).orElseThrow();
                assertThat(settled.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
                assertThat(settled.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
                assertThat(settled.getItems())
                        .extracting(OrderItem::getReservationStatus)
                        .containsOnly(OrderItem.ReservationStatus.RELEASED);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentAdminFulfillmentTransitions_serializeStrictlyAndBlockReconciliationRequired() throws Exception {
        Order order = persistReservedPendingOrder(10L, "admin-fulfill");
        order.setOrderStatus(Order.OrderStatus.CONFIRMED);
        order.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        order.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        order.setInventoryStatus(Order.InventoryStatus.CONFIRMED);
        for (OrderItem item : order.getItems()) {
            item.setReservationStatus(OrderItem.ReservationStatus.CONFIRMED);
        }
        order = orderRepository.saveAndFlush(order);
        final Long orderId = order.getId();

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier barrier = new CyclicBarrier(2);
            var first = pool.submit(() -> {
                barrier.await();
                return orderService.updateOrderStatus(orderId, Order.OrderStatus.PROCESSING).getOrderStatus().name();
            });
            var second = pool.submit(() -> {
                barrier.await();
                return orderService.updateOrderStatus(orderId, Order.OrderStatus.PROCESSING).getOrderStatus().name();
            });

            boolean firstOk = outcomeSucceeded(first);
            boolean secondOk = outcomeSucceeded(second);
            assertThat(firstOk ^ secondOk).as("Exactly one concurrent CONFIRMED->PROCESSING wins").isTrue();

            Order reloaded = orderRepository.findById(orderId).orElseThrow();
            assertThat(reloaded.getOrderStatus()).isEqualTo(Order.OrderStatus.PROCESSING);
            assertThat(outboxRepository.findByAggregateIdAndEventType(orderId, "ORDER_PROCESSING")).hasSize(1);

            // Advance sequentially to OUT_FOR_DELIVERY and verify DELIVERED outbox event,
            // plus block PROCESSING progression if reconciliation becomes required.
            assertThat(orderService.updateOrderStatus(orderId, Order.OrderStatus.SHIPPED).getOrderStatus())
                    .isEqualTo(Order.OrderStatus.SHIPPED);
            assertThat(orderService.updateOrderStatus(orderId, Order.OrderStatus.OUT_FOR_DELIVERY).getOrderStatus())
                    .isEqualTo(Order.OrderStatus.OUT_FOR_DELIVERY);
            assertThat(orderService.updateOrderStatus(orderId, Order.OrderStatus.DELIVERED).getOrderStatus())
                    .isEqualTo(Order.OrderStatus.DELIVERED);
            assertThat(outboxRepository.findByAggregateIdAndEventType(orderId, "ORDER_OUT_FOR_DELIVERY")).hasSize(1);
            assertThat(outboxRepository.findByAggregateIdAndEventType(orderId, "ORDER_DELIVERED")).hasSize(1);

            Order reconOrder = persistReservedPendingOrder(10L, "admin-recon");
            reconOrder.setOrderStatus(Order.OrderStatus.CONFIRMED);
            reconOrder.setPaymentStatus(Order.PaymentStatus.COMPLETED);
            reconOrder.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
            reconOrder.setReconciliationStatus(Order.ReconciliationStatus.INVENTORY_RECONCILIATION_REQUIRED);
            final Long reconId = orderRepository.saveAndFlush(reconOrder).getId();

            assertThatThrownBy(() -> orderService.updateOrderStatus(reconId, Order.OrderStatus.PROCESSING))
                    .isInstanceOf(OrderStateException.class)
                    .hasMessageContaining("reconciliation");

            // Paid CONFIRMED order with RESERVED or PARTIALLY_CONFIRMED inventory must wait for inventory confirmation
            Order awaitingDeduction = persistMultiItemOrder(
                    10L,
                    Order.InventoryStatus.RESERVED,
                    OrderItem.ReservationStatus.RESERVED,
                    OrderItem.ReservationStatus.RESERVED);
            awaitingDeduction.setOrderStatus(Order.OrderStatus.CONFIRMED);
            awaitingDeduction.setPaymentStatus(Order.PaymentStatus.COMPLETED);
            awaitingDeduction.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
            final Long dedId = orderRepository.saveAndFlush(awaitingDeduction).getId();

            assertThatThrownBy(() -> orderService.updateOrderStatus(dedId, Order.OrderStatus.PROCESSING))
                    .isInstanceOf(OrderStateException.class)
                    .hasMessageContaining("Waiting for inventory confirmation");

            orderService.handleInventoryDeducted(dedId, 1L);
            Order partial = orderRepository.findById(dedId).orElseThrow();
            assertThat(partial.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PARTIALLY_CONFIRMED);
            assertThatThrownBy(() -> orderService.updateOrderStatus(dedId, Order.OrderStatus.PROCESSING))
                    .isInstanceOf(OrderStateException.class)
                    .hasMessageContaining("Waiting for inventory confirmation");

            CyclicBarrier dedBarrier = new CyclicBarrier(2);
            var deductF = pool.submit(() -> {
                dedBarrier.await();
                orderService.handleInventoryDeducted(dedId, 2L);
                return "DEDUCTED";
            });
            var advanceF = pool.submit(() -> {
                dedBarrier.await();
                return orderService.updateOrderStatus(dedId, Order.OrderStatus.PROCESSING).getOrderStatus().name();
            });
            assertThat(outcomeSucceeded(deductF)).isTrue();
            boolean advanceWon = outcomeSucceeded(advanceF);
            Order postRace = orderRepository.findById(dedId).orElseThrow();
            assertThat(postRace.getInventoryStatus()).isEqualTo(Order.InventoryStatus.CONFIRMED);
            if (!advanceWon) {
                assertThat(postRace.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
                assertThat(orderService.updateOrderStatus(dedId, Order.OrderStatus.PROCESSING).getOrderStatus())
                        .isEqualTo(Order.OrderStatus.PROCESSING);
            } else {
                assertThat(postRace.getOrderStatus()).isEqualTo(Order.OrderStatus.PROCESSING);
            }

            // Refunded or refund-pending payments block fulfillment even when Order.paymentStatus is COMPLETED
            Order refundedBehindScenes = persistReservedPendingOrder(10L, "admin-refund-block");
            refundedBehindScenes.setOrderStatus(Order.OrderStatus.CONFIRMED);
            refundedBehindScenes.setPaymentStatus(Order.PaymentStatus.COMPLETED);
            refundedBehindScenes.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
            refundedBehindScenes.setInventoryStatus(Order.InventoryStatus.CONFIRMED);
            for (OrderItem item : refundedBehindScenes.getItems()) {
                item.setReservationStatus(OrderItem.ReservationStatus.CONFIRMED);
            }
            final Long refundedOrderId = orderRepository.saveAndFlush(refundedBehindScenes).getId();

            InternalPaymentSummaryResponse fullRefundSummary = new InternalPaymentSummaryResponse();
            fullRefundSummary.setOrderId(refundedOrderId);
            fullRefundSummary.setStatus("REFUNDED");
            when(paymentClient.authorizeFulfillment(eq(refundedOrderId), anyString())).thenReturn(fullRefundSummary);
            assertThatThrownBy(() -> orderService.updateOrderStatus(refundedOrderId, Order.OrderStatus.PROCESSING))
                    .isInstanceOf(OrderStateException.class)
                    .hasMessageContaining("refunded");
            assertThat(orderRepository.findById(refundedOrderId).orElseThrow().getOrderStatus())
                    .isEqualTo(Order.OrderStatus.CONFIRMED);

            // Fail closed when Payment Service fulfillment authorization is temporarily unavailable
            when(paymentClient.authorizeFulfillment(eq(refundedOrderId), anyString())).thenThrow(
                    new com.ecommerce.order.exception.ServiceUnavailableException(
                            "Payment service unavailable", "PAYMENT_VERIFICATION_UNAVAILABLE"));
            assertThatThrownBy(() -> orderService.updateOrderStatus(refundedOrderId, Order.OrderStatus.PROCESSING))
                    .isInstanceOf(com.ecommerce.order.exception.ServiceUnavailableException.class);
            assertThat(orderRepository.findById(refundedOrderId).orElseThrow().getOrderStatus())
                    .isEqualTo(Order.OrderStatus.CONFIRMED);

            InternalPaymentSummaryResponse partialRefundSummary = new InternalPaymentSummaryResponse();
            partialRefundSummary.setOrderId(refundedOrderId);
            partialRefundSummary.setStatus("PARTIALLY_REFUNDED");
            partialRefundSummary.setRefunds(List.of());
            when(paymentClient.authorizeFulfillment(eq(refundedOrderId), anyString())).thenReturn(partialRefundSummary);
            assertThat(orderService.updateOrderStatus(refundedOrderId, Order.OrderStatus.PROCESSING).getOrderStatus())
                    .isEqualTo(Order.OrderStatus.PROCESSING);
        } finally {
            pool.shutdownNow();
        }
    }

    private void assertOrderCancelledOutboxComposition(
            List<OrderOutboxEvent> events,
            Long expectedOrderId,
            int expectedSummaryCount,
            List<Long> expectedItemProductIds) {
        int summaryCount = 0;
        List<Long> actualItemProductIds = new ArrayList<>();
        java.util.Set<String> seenEventIds = new java.util.HashSet<>();

        for (OrderOutboxEvent evt : events) {
            assertThat(evt.getEventType()).isEqualTo("ORDER_CANCELLED");
            assertThat(evt.getEventId()).isNotBlank();
            assertThat(seenEventIds.add(evt.getEventId())).as("Unique eventId").isTrue();
            try {
                JsonNode node = objectMapper.readTree(evt.getPayloadJson());
                assertThat(node.path("eventType").asString()).isEqualTo("ORDER_CANCELLED");
                assertThat(node.path("orderId").asLong()).isEqualTo(expectedOrderId);
                if (node.hasNonNull("productId")) {
                    actualItemProductIds.add(node.path("productId").asLong());
                    assertThat(node.path("quantity").asInt()).isGreaterThan(0);
                } else {
                    summaryCount++;
                    assertThat(node.path("orderStatus").asString()).isEqualTo("CANCELLED");
                    assertThat(node.hasNonNull("customerId")).isTrue();
                    assertThat(node.path("orderNumber").asString()).isNotBlank();
                }
            } catch (Exception ex) {
                throw new AssertionError("Invalid ORDER_CANCELLED outbox JSON", ex);
            }
        }

        assertThat(summaryCount).as("Order-level summary event count").isEqualTo(expectedSummaryCount);
        assertThat(actualItemProductIds).containsExactlyInAnyOrderElementsOf(expectedItemProductIds);
    }

    private Order persistMultiItemOrder(
            Long customerId,
            Order.InventoryStatus inventoryStatus,
            OrderItem.ReservationStatus item1Status,
            OrderItem.ReservationStatus item2Status) {
        Order order = new Order();
        order.setOrderNumber("ORD-WB1-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase());
        order.setCustomerId(customerId);
        order.setTotalAmount(new BigDecimal("100.00"));
        order.setTaxAmount(new BigDecimal("18.00"));
        order.setShippingAmount(BigDecimal.ZERO.setScale(2));
        order.setFinalAmount(new BigDecimal("118.00"));
        order.setOrderStatus(Order.OrderStatus.PENDING);
        order.setPaymentStatus(Order.PaymentStatus.PENDING);
        order.setPaymentClaimStatus(Order.PaymentClaimStatus.NONE);
        order.setInventoryStatus(inventoryStatus);
        order.setReconciliationStatus(Order.ReconciliationStatus.NONE);
        order.setShippingAddress("420 Mercer Street, New York, NY 10013");
        order.setItems(new ArrayList<>());

        OrderItem i1 = new OrderItem();
        i1.setProductId(1L);
        i1.setProductName("Studio Headphones");
        i1.setProductSku("ELEC-001");
        i1.setQuantity(1);
        i1.setUnitPrice(new BigDecimal("50.00"));
        i1.setSubtotal(new BigDecimal("50.00"));
        i1.setReservationStatus(item1Status);
        order.addItem(i1);

        OrderItem i2 = new OrderItem();
        i2.setProductId(2L);
        i2.setProductName("Desk Lamp");
        i2.setProductSku("HK-001");
        i2.setQuantity(1);
        i2.setUnitPrice(new BigDecimal("50.00"));
        i2.setSubtotal(new BigDecimal("50.00"));
        i2.setReservationStatus(item2Status);
        order.addItem(i2);

        return orderRepository.saveAndFlush(order);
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

    @Test
    void checkB_supersededFulfillmentTokenOrUncertainCommitFailure_blocksStaleCommitAndPreservesFailClosedFence() {
        Order order = persistReservedPendingOrder(10L, "fence-superseded");
        order.setOrderStatus(Order.OrderStatus.CONFIRMED);
        order.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        order.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        order.setInventoryStatus(Order.InventoryStatus.CONFIRMED);
        for (OrderItem item : order.getItems()) {
            item.setReservationStatus(OrderItem.ReservationStatus.CONFIRMED);
        }
        final Long orderId = orderRepository.saveAndFlush(order).getId();

        // Subcase 1: Concurrent replacement coordination supersedes Order's TX1 fence token before TX2 commits ->
        // original operation MUST reject with ORDER_CONCURRENTLY_MODIFIED and MUST NOT clear replacement token.
        java.util.concurrent.atomic.AtomicReference<String> originalTokenRef = new java.util.concurrent.atomic.AtomicReference<>();
        String replacementToken = "newer-fence-" + orderId;
        when(paymentClient.authorizeFulfillment(eq(orderId), anyString())).thenAnswer(inv -> {
            originalTokenRef.set(inv.getArgument(1));
            orderRepository.findById(orderId).ifPresent(o -> {
                o.setFulfillmentFenceToken(replacementToken);
                orderRepository.saveAndFlush(o);
            });
            InternalPaymentSummaryResponse summary = new InternalPaymentSummaryResponse();
            summary.setOrderId(orderId);
            summary.setStatus("COMPLETED");
            summary.setRefunds(List.of());
            return summary;
        });

        assertThatThrownBy(() -> orderService.updateOrderStatus(orderId, Order.OrderStatus.PROCESSING))
                .isInstanceOf(OrderStateException.class)
                .satisfies(ex -> assertThat(((OrderStateException) ex).getErrorCode())
                        .isEqualTo("ORDER_CONCURRENTLY_MODIFIED"));
        Order afterSuperseded = orderRepository.findById(orderId).orElseThrow();
        assertThat(afterSuperseded.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
        assertThat(afterSuperseded.getFulfillmentFenceToken()).isEqualTo(replacementToken);
        org.mockito.Mockito.verify(paymentClient).releaseFulfillmentSafely(orderId, originalTokenRef.get(), false);

        // Clean recovery commit with committed=true propagation
        afterSuperseded.setFulfillmentFenceToken(null);
        orderRepository.saveAndFlush(afterSuperseded);
        org.mockito.Mockito.reset(paymentClient);
        when(paymentClient.authorizeFulfillment(eq(orderId), anyString())).thenAnswer(inv -> {
            originalTokenRef.set(inv.getArgument(1));
            InternalPaymentSummaryResponse summary = new InternalPaymentSummaryResponse();
            summary.setOrderId(orderId);
            summary.setStatus("COMPLETED");
            summary.setRefunds(List.of());
            return summary;
        });
        assertThat(orderService.updateOrderStatus(orderId, Order.OrderStatus.PROCESSING).getOrderStatus())
                .isEqualTo(Order.OrderStatus.PROCESSING);
        org.mockito.Mockito.verify(paymentClient).releaseFulfillmentSafely(orderId, originalTokenRef.get(), true);
        assertThat(orderRepository.findById(orderId).orElseThrow().getFulfillmentFenceToken()).isNull();
    }

    @Test
    void f02_concurrentFirstCartCreationAndAdditions_preserveSingleCartAndExactQuantities() throws Exception {
        stubCatalogAndStock(1L, "Studio Headphones", "ELEC-001", new BigDecimal("50.00"));
        stubCatalogAndStock(2L, "Desk Lamp", "HK-001", new BigDecimal("35.00"));

        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            // 1. Concurrent first-cart creation across fresh customers MUST converge to 1 cart and preserve all items.
            for (int trial = 0; trial < 5; trial++) {
                long freshCustomerId = 7000L + trial;
                cartRepository.findByCustomerId(freshCustomerId).ifPresent(cartRepository::delete);

                CyclicBarrier barrier = new CyclicBarrier(2);
                CompletableFuture<CartDTO> c1 = CompletableFuture.supplyAsync(() -> {
                    awaitBarrier(barrier);
                    return orderService.addToCart(freshCustomerId, addItemReq(1L, 2));
                }, pool);
                CompletableFuture<CartDTO> c2 = CompletableFuture.supplyAsync(() -> {
                    awaitBarrier(barrier);
                    return orderService.addToCart(freshCustomerId, addItemReq(2L, 3));
                }, pool);

                CompletableFuture.allOf(c1, c2).join();
                Cart persisted = cartRepository.findByCustomerId(freshCustomerId).orElseThrow();
                assertThat(persisted.getTotalItems()).isEqualTo(5);
                assertThat(persisted.getItems()).hasSize(2);
            }

            // 2. Concurrent increments on existing cart MUST NOT drop quantities under REPEATABLE READ.
            long existingCustomerId = 7999L;
            cartRepository.findByCustomerId(existingCustomerId).ifPresent(cartRepository::delete);
            orderService.addToCart(existingCustomerId, addItemReq(1L, 1));

            CyclicBarrier qtyBarrier = new CyclicBarrier(4);
            List<CompletableFuture<CartDTO>> futures = new ArrayList<>();
            for (int i = 0; i < 4; i++) {
                futures.add(CompletableFuture.supplyAsync(() -> {
                    awaitBarrier(qtyBarrier);
                    return orderService.addToCart(existingCustomerId, addItemReq(1L, 1));
                }, pool));
            }
            CompletableFuture.allOf(futures.toArray(new CompletableFuture[0])).join();

            Cart finalCart = cartRepository.findByCustomerId(existingCustomerId).orElseThrow();
            assertThat(finalCart.getTotalItems()).isEqualTo(5);
            assertThat(finalCart.getItems()).hasSize(1);
            assertThat(finalCart.getItems().get(0).getQuantity()).isEqualTo(5);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void f04_getDashboardStats_executesSingleGroupedQueryOnMySql() {
        Order outForDelivery = persistReservedPendingOrder(10L, "f04-ofd");
        outForDelivery.setOrderStatus(Order.OrderStatus.OUT_FOR_DELIVERY);
        orderRepository.saveAndFlush(outForDelivery);

        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        statistics.clear();

        java.util.Map<String, Object> stats = orderService.getDashboardStats();

        assertThat(statistics.getPrepareStatementCount()).isEqualTo(1L);
        List<Order> allOrders = orderRepository.findAll();
        assertThat(stats.get("totalOrders")).isEqualTo((long) allOrders.size());
        assertThat(stats.get("pendingOrders"))
                .isEqualTo(allOrders.stream().filter(o -> o.getOrderStatus() == Order.OrderStatus.PENDING).count());
        assertThat(stats.get("cancelledOrders"))
                .isEqualTo(allOrders.stream().filter(o -> o.getOrderStatus() == Order.OrderStatus.CANCELLED).count());
    }

    private void stubCatalogAndStock(Long productId, String name, String sku, BigDecimal price) {
        CatalogProductResponse p = new CatalogProductResponse();
        p.setId(productId);
        p.setName(name);
        p.setSku(sku);
        p.setPrice(price);
        p.setFinalPrice(price);
        p.setStatus("ACTIVE");
        when(catalogClient.getProductById(productId)).thenReturn(p);
        when(inventoryClient.checkAvailability(eq(productId), org.mockito.ArgumentMatchers.anyInt())).thenReturn(true);
    }

    private CartDTO.AddItemRequest addItemReq(Long productId, int qty) {
        CartDTO.AddItemRequest req = new CartDTO.AddItemRequest();
        req.setProductId(productId);
        req.setQuantity(qty);
        return req;
    }

    private void awaitBarrier(CyclicBarrier barrier) {
        try {
            barrier.await();
        } catch (Exception ex) {
            throw new RuntimeException(ex);
        }
    }
}
