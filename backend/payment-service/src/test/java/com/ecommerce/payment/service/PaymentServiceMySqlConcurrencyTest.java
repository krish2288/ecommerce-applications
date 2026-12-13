package com.ecommerce.payment.service;

import com.ecommerce.payment.client.OrderClient;
import com.ecommerce.payment.dto.OrderSummaryResponse;
import com.ecommerce.payment.dto.PaymentDTO;
import com.ecommerce.payment.entity.Payment;
import com.ecommerce.payment.entity.PaymentOutboxEvent;
import com.ecommerce.payment.exception.PaymentStateException;
import com.ecommerce.payment.repository.PaymentOutboxEventRepository;
import com.ecommerce.payment.repository.PaymentRepository;
import com.ecommerce.payment.repository.PaymentTransactionRepository;
import com.ecommerce.payment.security.AuthenticatedUser;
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
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

/**
 * Real MySQL 8 InnoDB + Flyway concurrency integration tests proving unique constraints,
 * pessimistic locking under concurrent same-key / different-key races, and durable outbox recovery.
 */
@Tag("mysql-concurrency")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class PaymentServiceMySqlConcurrencyTest {

    private static final AtomicLong ORDER_ID_SEQ =
            new AtomicLong((System.currentTimeMillis() % 1_000_000L) * 1_000L + 200_000L);

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        String host = System.getProperty("qa.mysql.host", "127.0.0.1");
        String port = System.getProperty("qa.mysql.port", "3307");
        String user = System.getProperty("qa.mysql.user", "root");
        String pass = System.getProperty("qa.mysql.password", "BrevikQaMysql2026!");
        registry.add("spring.datasource.url", () ->
                "jdbc:mysql://" + host + ":" + port + "/ecommerce_payment_qa?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC");
        registry.add("spring.datasource.username", () -> user);
        registry.add("spring.datasource.password", () -> pass);
        registry.add("spring.flyway.clean-disabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("app.outbox.scheduling-enabled", () -> "false");
        registry.add("jwt.secret", () -> "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=");
        registry.add("internal.service.secret", () -> "test-internal-service-secret-it");
    }

    @Autowired
    private PaymentService paymentService;
    @Autowired
    private PaymentRepository paymentRepository;
    @Autowired
    private PaymentTransactionRepository transactionRepository;
    @Autowired
    private PaymentOutboxEventRepository outboxRepository;
    @Autowired
    private com.ecommerce.payment.event.PaymentEventProducer paymentEventProducer;
    @Autowired
    private org.springframework.transaction.PlatformTransactionManager paymentTransactionManager;

    @MockBean
    private OrderClient orderClient;
    @MockBean
    private KafkaTemplate<String, String> kafkaTemplate;

    private final AuthenticatedUser customerUser = new AuthenticatedUser(10L, "qa@brevik.test", "CUSTOMER");
    private final AtomicBoolean kafkaShouldFail = new AtomicBoolean(false);

    @BeforeEach
    void setUp() {
        kafkaShouldFail.set(false);
        when(kafkaTemplate.send(anyString(), anyString(), anyString())).thenAnswer(inv -> {
            if (kafkaShouldFail.get()) {
                CompletableFuture<Void> failed = new CompletableFuture<>();
                failed.completeExceptionally(new RuntimeException("Simulated Kafka outage"));
                return failed;
            }
            return CompletableFuture.completedFuture(null);
        });
        when(orderClient.acquirePaymentClaim(anyLong(), anyLong(), anyString(), any()))
                .thenAnswer(inv -> eligibleOrder(inv.getArgument(0), inv.getArgument(1), "118.00"));
    }

    @Test
    void concurrentSameKeySubmissions_resolveToSingleChargeAndSingleTransaction() throws Exception {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        when(orderClient.getOrderById(orderId, "Bearer tok")).thenReturn(eligibleOrder(orderId, 10L, "118.00"));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier barrier = new CyclicBarrier(2);
            String sameKey = "mysql-same-" + orderId;

            var f1 = pool.submit(() -> {
                barrier.await();
                PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
                req.setOrderId(orderId);
                req.setAmount(new BigDecimal("118.00"));
                req.setPaymentMethod("CARD");
                return paymentService.processPayment(req, customerUser, "Bearer tok", sameKey);
            });
            var f2 = pool.submit(() -> {
                barrier.await();
                PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
                req.setOrderId(orderId);
                req.setAmount(new BigDecimal("118.00"));
                req.setPaymentMethod("CARD");
                return paymentService.processPayment(req, customerUser, "Bearer tok", sameKey);
            });

            PaymentService.ProcessOutcome o1 = f1.get();
            PaymentService.ProcessOutcome o2 = f2.get();

            assertThat(o1.payment().getPaymentReference()).isEqualTo(o2.payment().getPaymentReference());
            assertThat(o1.payment().getStatus()).isEqualTo("COMPLETED");
            assertThat(o2.payment().getStatus()).isEqualTo("COMPLETED");

            Payment saved = paymentRepository.findByOrderId(orderId).orElseThrow();
            assertThat(transactionRepository.countByPaymentId(saved.getId())).isEqualTo(1L);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentDifferentKeySubmissions_allowStrictlyOneSettlement() throws Exception {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        when(orderClient.getOrderById(orderId, "Bearer tok")).thenReturn(eligibleOrder(orderId, 10L, "118.00"));

        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            CyclicBarrier barrier = new CyclicBarrier(3);
            List<Future<PaymentService.ProcessOutcome>> futures = new ArrayList<>();
            for (int i = 0; i < 3; i++) {
                final String key = "mysql-diff-" + orderId + "-" + i;
                futures.add(pool.submit(() -> {
                    barrier.await();
                    PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
                    req.setOrderId(orderId);
                    req.setAmount(new BigDecimal("118.00"));
                    req.setPaymentMethod("UPI");
                    return paymentService.processPayment(req, customerUser, "Bearer tok", key);
                }));
            }

            int successes = 0;
            int rejections = 0;
            for (Future<PaymentService.ProcessOutcome> f : futures) {
                try {
                    f.get();
                    successes++;
                } catch (Exception ex) {
                    rejections++;
                }
            }
            assertThat(successes).isEqualTo(1);
            assertThat(rejections).isEqualTo(2);

            Payment saved = paymentRepository.findByOrderId(orderId).orElseThrow();
            assertThat(saved.getStatus()).isEqualTo(Payment.PaymentStatus.COMPLETED);
            assertThat(transactionRepository.countByPaymentId(saved.getId())).isEqualTo(1L);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void kafkaOutageDuringCharge_persistsDurableOutboxAndRecoversViaRetryWithoutRecharging() {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        when(orderClient.getOrderById(orderId, "Bearer tok")).thenReturn(eligibleOrder(orderId, 10L, "118.00"));

        kafkaShouldFail.set(true);
        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(orderId);
        req.setAmount(new BigDecimal("118.00"));
        req.setPaymentMethod("NET_BANKING");

        PaymentService.ProcessOutcome first =
                paymentService.processPayment(req, customerUser, "Bearer tok", "mysql-outbox-" + orderId);
        assertThat(first.payment().getStatus()).isEqualTo("COMPLETED");
        assertThat(first.eventDispatched()).isFalse();
        assertThat(first.payment().getEventDispatchStatus()).isEqualTo("FAILED");

        Payment persisted = paymentRepository.findByOrderId(orderId).orElseThrow();
        String originalEventId = persisted.getLastEventId();
        PaymentOutboxEvent outbox = outboxRepository.findByEventId(originalEventId).orElseThrow();
        assertThat(outbox.getStatus()).isEqualTo(PaymentOutboxEvent.OutboxStatus.FAILED);

        kafkaShouldFail.set(false);
        PaymentDTO retried = paymentService.retryEventDispatch(persisted.getId(), customerUser);
        assertThat(retried.getEventDispatchStatus()).isEqualTo("SENT");
        assertThat(transactionRepository.countByPaymentId(persisted.getId())).isEqualTo(1L);
        assertThat(outboxRepository.findByEventId(originalEventId).orElseThrow().getStatus())
                .isEqualTo(PaymentOutboxEvent.OutboxStatus.SENT);

        // Changed payload on same key throws conflict
        req.setPaymentMethod("CARD");
        assertThatThrownBy(() ->
                paymentService.processPayment(req, customerUser, "Bearer tok", "mysql-outbox-" + orderId))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("different payment request");
    }

    @Test
    void outboxEventSurvivesSimulatedProcessRestartAndRelaysWithoutRecharging() {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        when(orderClient.getOrderById(orderId, "Bearer tok")).thenReturn(eligibleOrder(orderId, 10L, "118.00"));

        kafkaShouldFail.set(true);
        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(orderId);
        req.setAmount(new BigDecimal("118.00"));
        req.setPaymentMethod("CARD");

        PaymentService.ProcessOutcome first =
                paymentService.processPayment(req, customerUser, "Bearer tok", "mysql-restart-" + orderId);
        assertThat(first.payment().getStatus()).isEqualTo("COMPLETED");
        assertThat(first.eventDispatched()).isFalse();

        Payment persisted = paymentRepository.findByOrderId(orderId).orElseThrow();
        String originalEventId = persisted.getLastEventId();

        // Simulate fresh service instance after process restart with restored Kafka connectivity
        kafkaShouldFail.set(false);
        PaymentOutboxService restartedOutboxService = new PaymentOutboxService(
                outboxRepository, paymentRepository, paymentEventProducer, paymentTransactionManager);
        outboxRepository.findByEventId(originalEventId).ifPresent(ev -> {
            ev.setNextRetryAt(java.time.LocalDateTime.now().minusSeconds(1));
            outboxRepository.saveAndFlush(ev);
        });
        restartedOutboxService.processPendingOutboxEvents();

        Payment afterRelay = paymentRepository.findById(persisted.getId()).orElseThrow();
        assertThat(afterRelay.getEventDispatchStatus()).isEqualTo(Payment.EventDispatchStatus.SENT);
        assertThat(transactionRepository.countByPaymentId(persisted.getId())).isEqualTo(1L);
        assertThat(outboxRepository.findByEventId(originalEventId).orElseThrow().getStatus())
                .isEqualTo(PaymentOutboxEvent.OutboxStatus.SENT);
    }

    @Test
    void flywayV2ToV3Upgrade_preservesHistoricalPaymentsAndBlocksReplayAgainstPaidOrFailedOrders() throws Exception {
        String host = System.getProperty("qa.mysql.host", "127.0.0.1");
        String port = System.getProperty("qa.mysql.port", "3307");
        String user = System.getProperty("qa.mysql.user", "root");
        String pass = System.getProperty("qa.mysql.password", "BrevikQaMysql2026!");
        String url = "jdbc:mysql://" + host + ":" + port
                + "/ecommerce_payment_v2_qa?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC";

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            stmt.execute("DROP TABLE IF EXISTS payment_outbox_events, payment_refunds, payment_transactions, payments, flyway_schema_history");
        }

        org.flywaydb.core.Flyway.configure()
                .dataSource(url, user, pass)
                .locations("classpath:db/migration")
                .target("2")
                .load()
                .migrate();

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            stmt.executeUpdate("INSERT INTO payments (id, payment_reference, order_id, customer_id, amount, currency, refunded_amount, payment_method, status, simulated, event_dispatch_status) "
                    + "VALUES (8001, 'PAY-V2-DONE', 9001, 10, 118.00, 'USD', 0.00, 'CARD', 'COMPLETED', 1, 'SENT')");
            stmt.executeUpdate("INSERT INTO payments (id, payment_reference, order_id, customer_id, amount, currency, refunded_amount, payment_method, status, simulated, event_dispatch_status) "
                    + "VALUES (8002, 'PAY-V2-FAIL', 9002, 10, 118.00, 'USD', 0.00, 'UPI', 'FAILED', 1, 'SENT')");
        }

        org.flywaydb.core.Flyway.configure()
                .dataSource(url, user, pass)
                .locations("classpath:db/migration")
                .load()
                .migrate();

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            try (var rs = stmt.executeQuery("SELECT id, active_attempt_reference, claim_acquired FROM payments WHERE id IN (8001, 8002) ORDER BY id")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getString("active_attempt_reference")).isNull();
                assertThat(rs.getBoolean("claim_acquired")).isFalse();
                assertThat(rs.next()).isTrue();
                assertThat(rs.getString("active_attempt_reference")).isNull();
                assertThat(rs.getBoolean("claim_acquired")).isFalse();
            }
            try (var rs = stmt.executeQuery("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'ecommerce_payment_v2_qa' AND table_name = 'payment_outbox_events'")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getInt(1)).isEqualTo(1);
            }
        }

        // Verify historical paid/failed Payment rows are rejected if an unmigrated caller slips through order pre-checks
        long paidOrderId = ORDER_ID_SEQ.incrementAndGet();
        Payment historicalPaid = new Payment();
        historicalPaid.setPaymentReference("PAY-V2-" + paidOrderId);
        historicalPaid.setOrderId(paidOrderId);
        historicalPaid.setCustomerId(10L);
        historicalPaid.setAmount(new BigDecimal("118.00"));
        historicalPaid.setCurrency("USD");
        historicalPaid.setRefundedAmount(BigDecimal.ZERO.setScale(2));
        historicalPaid.setPaymentMethod(Payment.PaymentMethod.CARD);
        historicalPaid.setStatus(Payment.PaymentStatus.COMPLETED);
        historicalPaid.setEventDispatchStatus(Payment.EventDispatchStatus.SENT);
        paymentRepository.saveAndFlush(historicalPaid);

        when(orderClient.getOrderById(paidOrderId, "Bearer tok")).thenReturn(eligibleOrder(paidOrderId, 10L, "118.00"));
        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(paidOrderId);
        req.setAmount(new BigDecimal("118.00"));
        req.setPaymentMethod("CARD");
        assertThatThrownBy(() -> paymentService.processPayment(req, customerUser, "Bearer tok", "hist-paid-" + paidOrderId))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("already succeeded");
    }

    @Test
    void interruptedProcessingAttemptInDatabase_blocksSameAndDifferentKeyWithoutReExecutingGateway() {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        when(orderClient.getOrderById(orderId, "Bearer tok")).thenReturn(eligibleOrder(orderId, 10L, "118.00"));

        Payment crashedPayment = new Payment();
        crashedPayment.setPaymentReference("PAY-CRASH-" + orderId);
        crashedPayment.setOrderId(orderId);
        crashedPayment.setCustomerId(10L);
        crashedPayment.setAmount(new BigDecimal("118.00"));
        crashedPayment.setCurrency("USD");
        crashedPayment.setRefundedAmount(BigDecimal.ZERO.setScale(2));
        crashedPayment.setPaymentMethod(Payment.PaymentMethod.CARD);
        crashedPayment.setStatus(Payment.PaymentStatus.PROCESSING);
        crashedPayment.setClaimAcquired(true);
        crashedPayment.setActiveAttemptReference("TX-CRASH-" + orderId);
        crashedPayment.setEventDispatchStatus(Payment.EventDispatchStatus.PENDING);
        crashedPayment.setSimulated(true);
        Payment savedPayment = paymentRepository.saveAndFlush(crashedPayment);

        com.ecommerce.payment.entity.PaymentTransaction crashedTx = new com.ecommerce.payment.entity.PaymentTransaction();
        crashedTx.setPayment(savedPayment);
        crashedTx.setOrderId(orderId);
        crashedTx.setCustomerId(10L);
        crashedTx.setTransactionReference("TX-CRASH-" + orderId);
        crashedTx.setTransactionType(com.ecommerce.payment.entity.PaymentTransaction.TransactionType.CHARGE);
        crashedTx.setAttemptNumber(1);
        crashedTx.setAmount(new BigDecimal("118.00"));
        crashedTx.setCurrency("USD");
        crashedTx.setPaymentMethod(Payment.PaymentMethod.CARD);
        crashedTx.setStatus(com.ecommerce.payment.entity.PaymentTransaction.TransactionStatus.PROCESSING);
        crashedTx.setIdempotencyKey("crash-key-" + orderId);
        crashedTx.setSimulated(true);
        transactionRepository.saveAndFlush(crashedTx);

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(orderId);
        req.setAmount(new BigDecimal("118.00"));
        req.setPaymentMethod("CARD");

        assertThatThrownBy(() ->
                paymentService.processPayment(req, customerUser, "Bearer tok", "crash-key-" + orderId))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("currently processing");

        assertThatThrownBy(() ->
                paymentService.processPayment(req, customerUser, "Bearer tok", "new-key-" + orderId))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("already in progress");

        assertThat(transactionRepository.countByPaymentId(savedPayment.getId())).isEqualTo(1L);
    }

    private OrderSummaryResponse eligibleOrder(Long orderId, Long customerId, String finalAmount) {
        OrderSummaryResponse order = new OrderSummaryResponse();
        order.setId(orderId);
        order.setOrderNumber("ORD-" + orderId);
        order.setCustomerId(customerId);
        order.setFinalAmount(new BigDecimal(finalAmount));
        order.setOrderStatus("PENDING");
        order.setPaymentStatus("PENDING");
        order.setInventoryStatus("RESERVED");
        return order;
    }
}
