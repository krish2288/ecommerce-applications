package com.ecommerce.payment.service;

import com.ecommerce.payment.client.OrderClient;
import com.ecommerce.payment.dto.OrderSummaryResponse;
import com.ecommerce.payment.dto.PaymentDTO;
import com.ecommerce.payment.entity.Payment;
import com.ecommerce.payment.entity.PaymentOutboxEvent;
import com.ecommerce.payment.entity.PaymentRefund;
import com.ecommerce.payment.exception.InvalidRequestException;
import com.ecommerce.payment.exception.PaymentStateException;
import com.ecommerce.payment.repository.PaymentOutboxEventRepository;
import com.ecommerce.payment.repository.PaymentRefundRepository;
import com.ecommerce.payment.repository.PaymentRepository;
import com.ecommerce.payment.repository.PaymentTransactionRepository;
import com.ecommerce.payment.security.AuthenticatedUser;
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
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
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
    private PaymentRefundRepository refundRepository;
    @Autowired
    private com.ecommerce.payment.event.PaymentEventProducer paymentEventProducer;
    @Autowired
    private org.springframework.transaction.PlatformTransactionManager paymentTransactionManager;

    @MockitoBean
    private OrderClient orderClient;
    @MockitoBean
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
        when(orderClient.acquirePaymentClaim(anyLong(), anyLong(), anyString(), any(), any()))
                .thenAnswer(inv -> eligibleOrder(inv.getArgument(0), inv.getArgument(1), "118.00"));
        when(orderClient.acquirePaymentClaim(anyLong(), anyLong(), anyString(), any()))
                .thenAnswer(inv -> eligibleOrder(inv.getArgument(0), inv.getArgument(1), "118.00"));
        when(orderClient.getOrderSummaryInternal(anyLong())).thenAnswer(inv -> {
            OrderSummaryResponse confirmed = eligibleOrder(inv.getArgument(0), 10L, "100.00");
            confirmed.setOrderStatus("CONFIRMED");
            confirmed.setPaymentStatus("COMPLETED");
            return confirmed;
        });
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
            try (var rs = stmt.executeQuery("SELECT id, currency, active_attempt_reference, claim_acquired FROM payments WHERE id IN (8001, 8002) ORDER BY id")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getString("currency")).isEqualTo("USD");
                assertThat(rs.getString("active_attempt_reference")).isNull();
                assertThat(rs.getBoolean("claim_acquired")).isFalse();
                assertThat(rs.next()).isTrue();
                assertThat(rs.getString("currency")).isEqualTo("USD");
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

    @Test
    void concurrentRefundsOnRealMySql_enforceRowLockingBalanceBoundsIdempotencyAndOutboxAtomicity() throws Exception {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        Payment settled = new Payment();
        settled.setPaymentReference("PAY-RF-RACE-" + orderId);
        settled.setOrderId(orderId);
        settled.setCustomerId(10L);
        settled.setAmount(new BigDecimal("100.00"));
        settled.setCurrency("USD");
        settled.setRefundedAmount(BigDecimal.ZERO.setScale(2));
        settled.setPaymentMethod(Payment.PaymentMethod.CARD);
        settled.setStatus(Payment.PaymentStatus.COMPLETED);
        settled.setGatewayTransactionId("SIM-GW-RF-" + orderId);
        settled.setEventDispatchStatus(Payment.EventDispatchStatus.SENT);
        settled.setSimulated(true);
        Payment savedPayment = paymentRepository.saveAndFlush(settled);

        // Invalid TIMEOUT outcome leaves COMPLETED payment untouched and inserts zero refund rows
        PaymentDTO.RefundRequest invalidReq = new PaymentDTO.RefundRequest();
        invalidReq.setAmount(new BigDecimal("25.00"));
        invalidReq.setReason("Invalid outcome test");
        invalidReq.setSimulatedOutcome("TIMEOUT");
        assertThatThrownBy(() -> paymentService.refundPayment(savedPayment.getId(), invalidReq, "rf-timeout-" + orderId))
                .isInstanceOf(InvalidRequestException.class);
        assertThat(paymentRepository.findById(savedPayment.getId()).orElseThrow().getStatus())
                .isEqualTo(Payment.PaymentStatus.COMPLETED);
        assertThat(refundRepository.findByPaymentIdOrderByCreatedAtDesc(savedPayment.getId())).isEmpty();

        // Race 1: two competing 60.00 partial refunds with distinct keys against 100.00 balance
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier partialBarrier = new CyclicBarrier(2);
            List<Future<PaymentService.RefundOutcome>> partialFutures = new ArrayList<>();
            for (int i = 0; i < 2; i++) {
                final String key = "rf-partial-" + orderId + "-" + i;
                partialFutures.add(pool.submit(() -> {
                    partialBarrier.await();
                    PaymentDTO.RefundRequest req = new PaymentDTO.RefundRequest();
                    req.setAmount(new BigDecimal("60.00"));
                    req.setReason("Competing partial refund");
                    return paymentService.refundPayment(savedPayment.getId(), req, key);
                }));
            }

            int partialSuccess = 0;
            int partialConflict = 0;
            for (Future<PaymentService.RefundOutcome> f : partialFutures) {
                try {
                    PaymentService.RefundOutcome out = f.get();
                    partialSuccess++;
                    assertThat(out.refund().getStatus()).isEqualTo("COMPLETED");
                } catch (Exception ex) {
                    partialConflict++;
                    assertThat(ex.getCause()).isInstanceOf(PaymentStateException.class);
                }
            }
            assertThat(partialSuccess).isEqualTo(1);
            assertThat(partialConflict).isEqualTo(1);

            Payment afterPartial = paymentRepository.findById(savedPayment.getId()).orElseThrow();
            assertThat(afterPartial.getStatus()).isEqualTo(Payment.PaymentStatus.PARTIALLY_REFUNDED);
            assertThat(afterPartial.getRefundedAmount()).isEqualByComparingTo("60.00");
            assertThat(afterPartial.getRefundableBalance()).isEqualByComparingTo("40.00");

            // Race 2: two competing identical full-remaining refunds with the SAME idempotency key
            CyclicBarrier sameKeyBarrier = new CyclicBarrier(2);
            String sharedKey = "rf-rest-shared-" + orderId;
            List<Future<PaymentService.RefundOutcome>> restFutures = new ArrayList<>();
            for (int i = 0; i < 2; i++) {
                restFutures.add(pool.submit(() -> {
                    sameKeyBarrier.await();
                    PaymentDTO.RefundRequest req = new PaymentDTO.RefundRequest();
                    req.setReason("Remaining balance refund");
                    return paymentService.refundPayment(savedPayment.getId(), req, sharedKey);
                }));
            }

            List<PaymentService.RefundOutcome> restOutcomes = new ArrayList<>();
            int inProgressConflicts = 0;
            for (Future<PaymentService.RefundOutcome> f : restFutures) {
                try {
                    restOutcomes.add(f.get());
                } catch (Exception ex) {
                    assertThat(ex.getCause()).isInstanceOf(PaymentStateException.class);
                    inProgressConflicts++;
                }
            }
            assertThat(restOutcomes).isNotEmpty();
            assertThat(restOutcomes.size() + inProgressConflicts).isEqualTo(2);
            assertThat(restOutcomes)
                    .allSatisfy(o -> assertThat(o.refund().getStatus()).isEqualTo("COMPLETED"));
            if (restOutcomes.size() == 2) {
                assertThat(restOutcomes.get(0).refund().getRefundReference())
                        .isEqualTo(restOutcomes.get(1).refund().getRefundReference());
            }

            // Deterministic post-settlement replay with the same key returns COMPLETED without second deduction
            PaymentDTO.RefundRequest replayReq = new PaymentDTO.RefundRequest();
            replayReq.setReason("Remaining balance refund");
            PaymentService.RefundOutcome settledReplay =
                    paymentService.refundPayment(savedPayment.getId(), replayReq, sharedKey);
            assertThat(settledReplay.idempotentReplay()).isTrue();
            assertThat(settledReplay.refund().getStatus()).isEqualTo("COMPLETED");
            assertThat(settledReplay.refund().getRefundReference())
                    .isEqualTo(restOutcomes.get(0).refund().getRefundReference());

            Payment finalPayment = paymentRepository.findById(savedPayment.getId()).orElseThrow();
            assertThat(finalPayment.getStatus()).isEqualTo(Payment.PaymentStatus.REFUNDED);
            assertThat(finalPayment.getRefundedAmount()).isEqualByComparingTo("100.00");
            assertThat(finalPayment.getRefundableBalance()).isEqualByComparingTo("0.00");

            List<PaymentRefund> savedRefunds = refundRepository.findByPaymentIdOrderByCreatedAtDesc(savedPayment.getId());
            assertThat(savedRefunds).hasSize(2);
            assertThat(savedRefunds)
                    .allSatisfy(r -> assertThat(r.getStatus()).isEqualTo(PaymentRefund.RefundStatus.COMPLETED));

            List<PaymentOutboxEvent> outboxEvents =
                    outboxRepository.findByAggregateIdAndEventType(savedPayment.getId(), "PAYMENT_REFUNDED");
            assertThat(outboxEvents).hasSize(2);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentCrossPaymentSameIdempotencyKey_enforcesGlobalUniquenessAndPreventsDualExecution() throws Exception {
        long orderIdA = ORDER_ID_SEQ.incrementAndGet();
        long orderIdB = ORDER_ID_SEQ.incrementAndGet();
        Payment paymentA = persistCompletedPayment(orderIdA, "100.00");
        Payment paymentB = persistCompletedPayment(orderIdB, "100.00");

        String sharedCrossKey = "cross-pay-idem-" + orderIdA + "-" + orderIdB;
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier barrier = new CyclicBarrier(2);
            Future<PaymentService.RefundOutcome> fA = pool.submit(() -> {
                barrier.await();
                PaymentDTO.RefundRequest req = new PaymentDTO.RefundRequest();
                req.setAmount(new BigDecimal("25.00"));
                req.setReason("Cross-payment A");
                return paymentService.refundPayment(paymentA.getId(), req, sharedCrossKey);
            });
            Future<PaymentService.RefundOutcome> fB = pool.submit(() -> {
                barrier.await();
                PaymentDTO.RefundRequest req = new PaymentDTO.RefundRequest();
                req.setAmount(new BigDecimal("25.00"));
                req.setReason("Cross-payment B");
                return paymentService.refundPayment(paymentB.getId(), req, sharedCrossKey);
            });

            int succeeded = 0;
            int conflicted = 0;
            for (Future<PaymentService.RefundOutcome> f : List.of(fA, fB)) {
                try {
                    f.get();
                    succeeded++;
                } catch (Exception ex) {
                    assertThat(ex.getCause()).isInstanceOf(PaymentStateException.class);
                    assertThat(((PaymentStateException) ex.getCause()).getErrorCode()).isEqualTo("IDEMPOTENCY_CONFLICT");
                    conflicted++;
                }
            }
            assertThat(succeeded).isEqualTo(1);
            assertThat(conflicted).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void authorizeFulfillmentFenceVsConcurrentRefund_enforcesMutualExclusionAndBlocksPostFulfillmentFullRefund() throws Exception {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        Payment payment = persistCompletedPayment(orderId, "100.00");
        String fenceToken = "fence-" + orderId;

        // 1. Fulfillment acquires fence first: concurrent full/partial refund rejects with CONCURRENT_FULFILLMENT_IN_PROGRESS
        paymentService.authorizeFulfillment(orderId, fenceToken);
        PaymentDTO.RefundRequest fencedReq = new PaymentDTO.RefundRequest();
        fencedReq.setAmount(new BigDecimal("100.00"));
        fencedReq.setReason("Refund during fulfillment fence");
        assertThatThrownBy(() -> paymentService.refundPayment(payment.getId(), fencedReq, "rf-fenced-" + orderId))
                .isInstanceOf(PaymentStateException.class)
                .satisfies(ex -> assertThat(((PaymentStateException) ex).getErrorCode())
                        .isEqualTo("CONCURRENT_FULFILLMENT_IN_PROGRESS"));

        // Release fence cleanly and allow concurrent race on real MySQL between authorizeFulfillment and full refund
        paymentService.releaseFulfillment(orderId, fenceToken);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier barrier = new CyclicBarrier(2);
            Future<String> fenceFuture = pool.submit(() -> {
                barrier.await();
                paymentService.authorizeFulfillment(orderId, "fence-race-" + orderId);
                return "FENCE_OK";
            });
            Future<String> refundFuture = pool.submit(() -> {
                barrier.await();
                PaymentDTO.RefundRequest req = new PaymentDTO.RefundRequest();
                req.setAmount(new BigDecimal("100.00"));
                req.setReason("Competing full refund");
                paymentService.refundPayment(payment.getId(), req, "rf-race-fulfill-" + orderId);
                return "REFUND_OK";
            });

            boolean fenceWon = false;
            boolean refundWon = false;
            try {
                fenceFuture.get();
                fenceWon = true;
            } catch (Exception ex) {
                assertThat(ex.getCause()).isInstanceOf(PaymentStateException.class);
            }
            try {
                refundFuture.get();
                refundWon = true;
            } catch (Exception ex) {
                assertThat(ex.getCause()).isInstanceOf(PaymentStateException.class);
            }
            assertThat(fenceWon ^ refundWon).as("Exactly one side acquires exclusive coordination").isTrue();
            if (fenceWon) {
                paymentService.releaseFulfillment(orderId, "fence-race-" + orderId);
            }
        } finally {
            pool.shutdownNow();
        }

        // 2. Post-fulfillment policy: PROCESSING blocks full refund while preserving partial refunds
        long fulfilledOrderId = ORDER_ID_SEQ.incrementAndGet();
        Payment fulfilledPayment = persistCompletedPayment(fulfilledOrderId, "100.00");
        OrderSummaryResponse shippedOrder = eligibleOrder(fulfilledOrderId, 10L, "100.00");
        shippedOrder.setOrderStatus("PROCESSING");
        shippedOrder.setPaymentStatus("COMPLETED");
        when(orderClient.getOrderSummaryInternal(fulfilledOrderId)).thenReturn(shippedOrder);

        PaymentDTO.RefundRequest postFulfillFull = new PaymentDTO.RefundRequest();
        postFulfillFull.setAmount(new BigDecimal("100.00"));
        postFulfillFull.setReason("Full refund after processing");
        assertThatThrownBy(() -> paymentService.refundPayment(
                fulfilledPayment.getId(), postFulfillFull, "rf-post-full-" + fulfilledOrderId))
                .isInstanceOf(PaymentStateException.class)
                .satisfies(ex -> assertThat(((PaymentStateException) ex).getErrorCode())
                        .isEqualTo("FULFILLMENT_BLOCKS_FULL_REFUND"));

        PaymentDTO.RefundRequest postFulfillPartial = new PaymentDTO.RefundRequest();
        postFulfillPartial.setAmount(new BigDecimal("25.00"));
        postFulfillPartial.setReason("Courtesy partial refund after processing");
        PaymentService.RefundOutcome partialOut = paymentService.refundPayment(
                fulfilledPayment.getId(), postFulfillPartial, "rf-post-partial-" + fulfilledOrderId);
        assertThat(partialOut.refund().getStatus()).isEqualTo("COMPLETED");
        assertThat(paymentRepository.findById(fulfilledPayment.getId()).orElseThrow().getStatus())
                .isEqualTo(Payment.PaymentStatus.PARTIALLY_REFUNDED);

        // 3. Interrupted TX1 PENDING refund locks capacity, blocks overlapping different-key refunds & fulfillment,
        // and rejects same-key replay with REFUND_IN_PROGRESS
        long stuckOrderId = ORDER_ID_SEQ.incrementAndGet();
        Payment stuckPayment = persistCompletedPayment(stuckOrderId, "100.00");
        stuckPayment.setStatus(Payment.PaymentStatus.REFUND_PENDING);
        paymentRepository.saveAndFlush(stuckPayment);

        PaymentRefund stuckRefund = new PaymentRefund();
        stuckRefund.setRefundReference("RFND-STUCK-" + stuckOrderId);
        stuckRefund.setPayment(stuckPayment);
        stuckRefund.setOrderId(stuckOrderId);
        stuckRefund.setCustomerId(10L);
        stuckRefund.setAmount(new BigDecimal("40.00"));
        stuckRefund.setCurrency("USD");
        stuckRefund.setStatus(PaymentRefund.RefundStatus.PENDING);
        stuckRefund.setReason("Interrupted TX1");
        stuckRefund.setIdempotencyKey("stuck-key-" + stuckOrderId);
        refundRepository.saveAndFlush(stuckRefund);

        assertThatThrownBy(() -> paymentService.authorizeFulfillment(stuckOrderId, "fence-stuck"))
                .isInstanceOf(PaymentStateException.class)
                .satisfies(ex -> assertThat(((PaymentStateException) ex).getErrorCode())
                        .isEqualTo("PAYMENT_REFUND_BLOCKS_FULFILLMENT"));

        PaymentDTO.RefundRequest replayStuck = new PaymentDTO.RefundRequest();
        replayStuck.setAmount(new BigDecimal("40.00"));
        replayStuck.setReason("Interrupted TX1");
        assertThatThrownBy(() -> paymentService.refundPayment(stuckPayment.getId(), replayStuck, "stuck-key-" + stuckOrderId))
                .isInstanceOf(PaymentStateException.class)
                .satisfies(ex -> assertThat(((PaymentStateException) ex).getErrorCode())
                        .isEqualTo("REFUND_IN_PROGRESS"));

        PaymentDTO.RefundRequest overlapReq = new PaymentDTO.RefundRequest();
        overlapReq.setAmount(new BigDecimal("20.00"));
        overlapReq.setReason("Different key overlap");
        assertThatThrownBy(() -> paymentService.refundPayment(stuckPayment.getId(), overlapReq, "other-key-" + stuckOrderId))
                .isInstanceOf(PaymentStateException.class)
                .satisfies(ex -> assertThat(((PaymentStateException) ex).getErrorCode())
                        .isEqualTo("PAYMENT_NOT_REFUNDABLE"));

        PaymentDTO.AdminRefundOperationLookupDTO exactLookup =
                paymentService.lookupRefundOperation(stuckPayment.getId(), "stuck-key-" + stuckOrderId);
        assertThat(exactLookup.isFound()).isTrue();
        assertThat(exactLookup.getRefund().getRefundReference()).isEqualTo("RFND-STUCK-" + stuckOrderId);
        assertThat(exactLookup.getRefund().getStatus()).isEqualTo("PENDING");
    }

    private Payment persistCompletedPayment(long orderId, String amount) {
        Payment p = new Payment();
        p.setOrderId(orderId);
        p.setCustomerId(10L);
        p.setAmount(new BigDecimal(amount));
        p.setCurrency("USD");
        p.setRefundedAmount(BigDecimal.ZERO);
        p.setPaymentMethod(Payment.PaymentMethod.CARD);
        p.setStatus(Payment.PaymentStatus.COMPLETED);
        p.setPaymentReference("PAY-CONC-" + orderId);
        p.setGatewayTransactionId("SIM-CONC-" + orderId);
        p.setSimulated(true);
        return paymentRepository.saveAndFlush(p);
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

    @Test
    void checkA_delayedFullRefundWithStaleConfirmedSnapshotAfterFenceRelease_mustBeRejected() throws Exception {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        Payment payment = persistCompletedPayment(orderId, "100.00");

        CountDownLatch staleReadCaptured = new CountDownLatch(1);
        CountDownLatch fulfillmentCommittedAndReleased = new CountDownLatch(1);
        AtomicInteger orderSummaryReads = new AtomicInteger(0);

        when(orderClient.getOrderSummaryInternal(orderId)).thenAnswer(inv -> {
            int call = orderSummaryReads.incrementAndGet();
            OrderSummaryResponse summary = eligibleOrder(orderId, 10L, "100.00");
            summary.setPaymentStatus("COMPLETED");
            if (call == 1) {
                summary.setOrderStatus("CONFIRMED");
                staleReadCaptured.countDown();
                assertThat(fulfillmentCommittedAndReleased.await(10, TimeUnit.SECONDS)).isTrue();
            } else {
                summary.setOrderStatus("PROCESSING");
            }
            return summary;
        });

        ExecutorService pool = Executors.newFixedThreadPool(1);
        try {
            Future<Throwable> delayedRefundFailure = pool.submit(() -> {
                try {
                    PaymentDTO.RefundRequest req = new PaymentDTO.RefundRequest();
                    req.setAmount(new BigDecimal("100.00"));
                    req.setReason("Delayed full refund on stale CONFIRMED snapshot");
                    paymentService.refundPayment(payment.getId(), req, "rf-stale-" + orderId);
                    return null;
                } catch (Throwable ex) {
                    return ex;
                }
            });

            assertThat(staleReadCaptured.await(10, TimeUnit.SECONDS)).isTrue();

            String fenceToken = "fence-stale-" + orderId;
            paymentService.authorizeFulfillment(orderId, fenceToken);
            // Simulate Order Service committing PROCESSING and releasing fence with committed=true
            paymentService.releaseFulfillment(orderId, fenceToken, true);
            fulfillmentCommittedAndReleased.countDown();

            Throwable result = delayedRefundFailure.get(15, TimeUnit.SECONDS);
            assertThat(result)
                    .as("Delayed full refund with stale CONFIRMED snapshot must fail closed after fulfillment")
                    .isInstanceOf(PaymentStateException.class);
            assertThat(((PaymentStateException) result).getErrorCode())
                    .isEqualTo("FULFILLMENT_BLOCKS_FULL_REFUND");

            Payment reloaded = paymentRepository.findById(payment.getId()).orElseThrow();
            assertThat(reloaded.getStatus()).isEqualTo(Payment.PaymentStatus.COMPLETED);
            assertThat(reloaded.isFulfillmentCommitted()).isTrue();
            assertThat(reloaded.getFulfillmentVersion()).isEqualTo(2L);
            assertThat(reloaded.getFulfillmentFenceToken()).isNull();
            assertThat(reloaded.getRefundedAmount()).isEqualByComparingTo("0.00");
            assertThat(refundRepository.findByPaymentIdOrderByCreatedAtDesc(payment.getId())).isEmpty();
            assertThat(outboxRepository.findByAggregateIdAndEventType(payment.getId(), "PAYMENT_REFUNDED")).isEmpty();

            // Partial refunds remain permitted after fulfillment has committed
            PaymentDTO.RefundRequest partialReq = new PaymentDTO.RefundRequest();
            partialReq.setAmount(new BigDecimal("20.00"));
            partialReq.setReason("Partial courtesy refund after fulfillment commit");
            PaymentService.RefundOutcome partial = paymentService.refundPayment(
                    payment.getId(), partialReq, "rf-stale-partial-" + orderId);
            assertThat(partial.refund().getStatus()).isEqualTo("COMPLETED");
            assertThat(paymentRepository.findById(payment.getId()).orElseThrow().getStatus())
                    .isEqualTo(Payment.PaymentStatus.PARTIALLY_REFUNDED);

            // Clean uncommitted abort (committed=false) does NOT lock out legitimate pre-fulfillment full refund
            long abortedOrderId = ORDER_ID_SEQ.incrementAndGet();
            Payment abortedOrderPayment = persistCompletedPayment(abortedOrderId, "100.00");
            OrderSummaryResponse abortedOrderSummary = eligibleOrder(abortedOrderId, 10L, "100.00");
            abortedOrderSummary.setOrderStatus("CONFIRMED");
            abortedOrderSummary.setPaymentStatus("COMPLETED");
            when(orderClient.getOrderSummaryInternal(abortedOrderId)).thenReturn(abortedOrderSummary);
            paymentService.authorizeFulfillment(abortedOrderId, "fence-abort-" + abortedOrderId);
            paymentService.releaseFulfillment(abortedOrderId, "fence-abort-" + abortedOrderId, false);
            Payment abortedReloaded = paymentRepository.findById(abortedOrderPayment.getId()).orElseThrow();
            assertThat(abortedReloaded.isFulfillmentCommitted()).isFalse();
            PaymentDTO.RefundRequest afterAbortFull = new PaymentDTO.RefundRequest();
            afterAbortFull.setAmount(new BigDecimal("100.00"));
            afterAbortFull.setReason("Full refund after clean uncommitted fulfillment abort");
            assertThat(paymentService.refundPayment(
                    abortedOrderPayment.getId(), afterAbortFull, "rf-after-abort-" + abortedOrderId)
                    .refund().getStatus()).isEqualTo("COMPLETED");
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void checkB_expiredOrSupersededFulfillmentFence_blocksConflictingFullRefundUntilResolved() {
        long orderId = ORDER_ID_SEQ.incrementAndGet();
        Payment payment = persistCompletedPayment(orderId, "100.00");
        payment.setFulfillmentFenceToken("expired-fence-" + orderId);
        payment.setFulfillmentFenceExpiresAt(LocalDateTime.now().minusSeconds(10));
        payment.setFulfillmentVersion(1L);
        paymentRepository.saveAndFlush(payment);

        // 1. If Order Service failed before commit (or is unreachable), expiration alone must NOT permit full refund
        when(orderClient.getOrderSummaryInternal(orderId)).thenThrow(
                new com.ecommerce.payment.exception.ServiceUnavailableException(
                        "Order service temporarily unavailable", "ORDER_SERVICE_UNAVAILABLE"));
        PaymentDTO.RefundRequest fullReq = new PaymentDTO.RefundRequest();
        fullReq.setAmount(new BigDecimal("100.00"));
        fullReq.setReason("Attempt full refund over expired fence while order unreachable");

        assertThatThrownBy(() -> paymentService.refundPayment(payment.getId(), fullReq, "rf-exp-unreachable-" + orderId))
                .isInstanceOf(RuntimeException.class);

        // 2. Even when Order Service still temporarily reports CONFIRMED right before TX2 commit,
        // an expired unclosed fulfillment fence must NOT convert timeout into permission for full refund!
        OrderSummaryResponse unconfirmedYet = eligibleOrder(orderId, 10L, "100.00");
        unconfirmedYet.setOrderStatus("CONFIRMED");
        unconfirmedYet.setPaymentStatus("COMPLETED");
        org.mockito.Mockito.doReturn(unconfirmedYet).when(orderClient).getOrderSummaryInternal(orderId);

        assertThatThrownBy(() -> paymentService.refundPayment(payment.getId(), fullReq, "rf-exp-conflict-" + orderId))
                .isInstanceOf(PaymentStateException.class)
                .satisfies(ex -> assertThat(((PaymentStateException) ex).getErrorCode())
                        .isEqualTo("CONCURRENT_FULFILLMENT_IN_PROGRESS"));

        // 3. Replacement authorizeFulfillment cannot blindly steal an unresolved expired fence
        assertThatThrownBy(() -> paymentService.authorizeFulfillment(orderId, "stolen-replacement-" + orderId))
                .isInstanceOf(PaymentStateException.class)
                .satisfies(ex -> assertThat(((PaymentStateException) ex).getErrorCode())
                        .isEqualTo("CONCURRENT_FULFILLMENT_IN_PROGRESS"));

        // 4. Explicit clean rollback of expired fence restores availability, then replacement fence cannot be
        // cleared by delayed release of the old/expired token
        paymentService.releaseFulfillment(orderId, "expired-fence-" + orderId, false);
        paymentService.authorizeFulfillment(orderId, "newer-fence-" + orderId);
        paymentService.releaseFulfillment(orderId, "expired-fence-" + orderId, true);
        Payment afterStaleRelease = paymentRepository.findById(payment.getId()).orElseThrow();
        assertThat(afterStaleRelease.getFulfillmentFenceToken()).isEqualTo("newer-fence-" + orderId);
        assertThat(afterStaleRelease.isFulfillmentCommitted()).isFalse();

        // 5. Committed fulfillment with interrupted release keeps fail-closed fence intact against refund
        paymentService.releaseFulfillment(orderId, "newer-fence-" + orderId, true);
        long crashAfterCommitOrderId = ORDER_ID_SEQ.incrementAndGet();
        Payment crashAfterCommit = persistCompletedPayment(crashAfterCommitOrderId, "100.00");
        paymentService.authorizeFulfillment(crashAfterCommitOrderId, "crash-commit-" + crashAfterCommitOrderId);
        OrderSummaryResponse processingSummary = eligibleOrder(crashAfterCommitOrderId, 10L, "100.00");
        processingSummary.setOrderStatus("PROCESSING");
        processingSummary.setPaymentStatus("COMPLETED");
        org.mockito.Mockito.doReturn(processingSummary).when(orderClient).getOrderSummaryInternal(crashAfterCommitOrderId);
        assertThatThrownBy(() -> paymentService.refundPayment(crashAfterCommit.getId(), fullReq, "rf-crash-" + crashAfterCommitOrderId))
                .isInstanceOf(PaymentStateException.class)
                .satisfies(ex -> assertThat(((PaymentStateException) ex).getErrorCode())
                        .isEqualTo("CONCURRENT_FULFILLMENT_IN_PROGRESS"));
    }

    @Autowired
    private EntityManagerFactory entityManagerFactory;

    @Test
    void f04_getPaymentStats_executesSingleGroupedQueryOnMySql() {
        long pendingOrderId = ORDER_ID_SEQ.incrementAndGet();
        Payment pending = new Payment();
        pending.setPaymentReference("PAY-F04-" + pendingOrderId);
        pending.setOrderId(pendingOrderId);
        pending.setCustomerId(10L);
        pending.setAmount(new BigDecimal("49.99"));
        pending.setPaymentMethod(Payment.PaymentMethod.CARD);
        pending.setStatus(Payment.PaymentStatus.PENDING);
        paymentRepository.saveAndFlush(pending);

        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        statistics.clear();

        java.util.Map<String, Object> stats = paymentService.getPaymentStats();

        assertThat(statistics.getPrepareStatementCount()).isEqualTo(1L);
        List<Payment> allPayments = paymentRepository.findAll();
        assertThat(stats.get("totalPayments")).isEqualTo((long) allPayments.size());
        assertThat(stats.get("successfulPayments"))
                .isEqualTo(allPayments.stream().filter(p -> p.getStatus() == Payment.PaymentStatus.COMPLETED).count());
        assertThat(stats.get("pendingPayments"))
                .isEqualTo(allPayments.stream().filter(p ->
                        p.getStatus() == Payment.PaymentStatus.PENDING
                                || p.getStatus() == Payment.PaymentStatus.INITIATED
                                || p.getStatus() == Payment.PaymentStatus.PROCESSING).count());
        assertThat(stats.get("refundedPayments"))
                .isEqualTo(allPayments.stream().filter(p ->
                        p.getStatus() == Payment.PaymentStatus.REFUNDED
                                || p.getStatus() == Payment.PaymentStatus.PARTIALLY_REFUNDED).count());
    }
}
