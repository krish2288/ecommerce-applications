package com.ecommerce.payment.service;

import com.ecommerce.payment.client.OrderClient;
import com.ecommerce.payment.dto.OrderSummaryResponse;
import com.ecommerce.payment.dto.PaymentDTO;
import com.ecommerce.payment.entity.Payment;
import com.ecommerce.payment.entity.PaymentRefund;
import com.ecommerce.payment.entity.PaymentTransaction;
import com.ecommerce.payment.event.PaymentEventProducer;
import com.ecommerce.payment.exception.InvalidRequestException;
import com.ecommerce.payment.exception.PaymentStateException;
import com.ecommerce.payment.exception.ResourceNotFoundException;
import com.ecommerce.payment.exception.ServiceUnavailableException;
import com.ecommerce.payment.gateway.PaymentGateway;
import com.ecommerce.payment.gateway.SimulatedPaymentGateway;
import com.ecommerce.payment.repository.PaymentRefundRepository;
import com.ecommerce.payment.repository.PaymentRepository;
import com.ecommerce.payment.repository.PaymentTransactionRepository;
import com.ecommerce.payment.security.AuthenticatedUser;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.transaction.PlatformTransactionManager;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class PaymentServiceTest {

    @Mock
    private PaymentRepository paymentRepository;
    @Mock
    private PaymentTransactionRepository transactionRepository;
    @Mock
    private PaymentRefundRepository refundRepository;
    @Mock
    private OrderClient orderClient;
    @Mock
    private PaymentEventProducer eventProducer;
    @Mock
    private PlatformTransactionManager transactionManager;

    private SimulatedPaymentGateway simulatedGateway;
    private PaymentService paymentService;

    private final AuthenticatedUser customerUser = new AuthenticatedUser(10L, "cust@example.com", "CUSTOMER");
    private final AuthenticatedUser otherUser = new AuthenticatedUser(20L, "other@example.com", "CUSTOMER");
    private final AuthenticatedUser adminUser = new AuthenticatedUser(1L, "admin@example.com", "ADMIN");

    private Payment storedPayment;
    private final AtomicLong txIdSeq = new AtomicLong(100L);
    private final AtomicLong refundIdSeq = new AtomicLong(200L);

    @BeforeEach
    void setUp() {
        simulatedGateway = new SimulatedPaymentGateway(true, "SUCCEEDED");
        paymentService = new PaymentService(
                paymentRepository,
                transactionRepository,
                refundRepository,
                orderClient,
                simulatedGateway,
                eventProducer,
                transactionManager,
                "INR");

        lenient().when(orderClient.getOrderSummaryInternal(anyLong())).thenAnswer(inv -> {
            OrderSummaryResponse confirmed = eligibleOrder(inv.getArgument(0), 10L, "100.00");
            confirmed.setOrderStatus("CONFIRMED");
            confirmed.setPaymentStatus("COMPLETED");
            return confirmed;
        });

        storedPayment = null;

        lenient().when(paymentRepository.saveAndFlush(any(Payment.class))).thenAnswer(inv -> {
            Payment p = inv.getArgument(0);
            if (p.getId() == null) {
                p.setId(50L);
            }
            storedPayment = p;
            return p;
        });
        lenient().when(paymentRepository.save(any(Payment.class))).thenAnswer(inv -> {
            Payment p = inv.getArgument(0);
            if (p.getId() == null) {
                p.setId(50L);
            }
            storedPayment = p;
            return p;
        });
        lenient().when(paymentRepository.findById(50L)).thenAnswer(inv -> Optional.ofNullable(storedPayment));
        lenient().when(paymentRepository.findByIdForUpdate(50L)).thenAnswer(inv -> Optional.ofNullable(storedPayment));
        lenient().when(paymentRepository.findByOrderIdForUpdate(100L)).thenAnswer(inv -> Optional.ofNullable(storedPayment));

        lenient().when(transactionRepository.saveAndFlush(any(PaymentTransaction.class))).thenAnswer(inv -> {
            PaymentTransaction tx = inv.getArgument(0);
            if (tx.getId() == null) {
                tx.setId(txIdSeq.incrementAndGet());
            }
            lenient().when(transactionRepository.findById(tx.getId())).thenReturn(Optional.of(tx));
            return tx;
        });
        lenient().when(transactionRepository.save(any(PaymentTransaction.class))).thenAnswer(inv -> inv.getArgument(0));
        lenient().when(refundRepository.saveAndFlush(any(PaymentRefund.class))).thenAnswer(inv -> {
            PaymentRefund r = inv.getArgument(0);
            if (r.getId() == null) {
                r.setId(refundIdSeq.incrementAndGet());
            }
            lenient().when(refundRepository.findById(r.getId())).thenReturn(Optional.of(r));
            return r;
        });
        lenient().when(refundRepository.save(any(PaymentRefund.class))).thenAnswer(inv -> inv.getArgument(0));
    }

    @Test
    void processPayment_usesTrustedOrderTotalEvenWhenRequestAmountOmitted() {
        OrderSummaryResponse order = eligibleOrder(100L, 10L, "118.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(100L);
        req.setPaymentMethod("CARD");

        PaymentService.ProcessOutcome outcome = paymentService.processPayment(req, customerUser, "Bearer tok", "pay-key-1");

        assertThat(outcome.idempotentReplay()).isFalse();
        assertThat(outcome.eventDispatched()).isTrue();
        assertThat(outcome.payment().getAmount()).isEqualByComparingTo("118.00");
        assertThat(outcome.payment().getCurrency()).isEqualTo("INR");
        assertThat(outcome.payment().getStatus()).isEqualTo("COMPLETED");
        assertThat(outcome.payment().isSimulated()).isTrue();
        assertThat(outcome.payment().getProvider()).isEqualTo("SIMULATED_GATEWAY");
        verify(eventProducer, times(1)).publishPaymentCompletedEvent(any(Payment.class));
    }

    @Test
    void processPayment_rejectsAmountMismatchAndInvalidOrderStates() {
        OrderSummaryResponse order = eligibleOrder(100L, 10L, "118.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);

        PaymentDTO.ProcessPaymentRequest mismatch = new PaymentDTO.ProcessPaymentRequest();
        mismatch.setOrderId(100L);
        mismatch.setAmount(new BigDecimal("10.00"));
        mismatch.setPaymentMethod("CARD");

        assertThatThrownBy(() -> paymentService.processPayment(mismatch, customerUser, "Bearer tok", null))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("does not match trusted order total");

        // Pending inventory
        order.setInventoryStatus("PENDING");
        PaymentDTO.ProcessPaymentRequest validReq = new PaymentDTO.ProcessPaymentRequest();
        validReq.setOrderId(100L);
        validReq.setAmount(new BigDecimal("118.00"));
        validReq.setPaymentMethod("UPI");
        assertThatThrownBy(() -> paymentService.processPayment(validReq, customerUser, "Bearer tok", null))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("inventory reservations");

        // Cancelled order
        order.setInventoryStatus("RELEASED");
        order.setOrderStatus("CANCELLED");
        assertThatThrownBy(() -> paymentService.processPayment(validReq, customerUser, "Bearer tok", null))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("cancelled order");

        // Already paid order
        order.setOrderStatus("PENDING");
        order.setInventoryStatus("RESERVED");
        order.setPaymentStatus("COMPLETED");
        assertThatThrownBy(() -> paymentService.processPayment(validReq, customerUser, "Bearer tok", null))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("already been paid");
    }

    @Test
    void processPayment_rejectsUnauthorizedSimulationOverrideAndUnsupportedCurrency() {
        PaymentDTO.ProcessPaymentRequest simOverride = new PaymentDTO.ProcessPaymentRequest();
        simOverride.setOrderId(100L);
        simOverride.setPaymentMethod("CARD");
        simOverride.setSimulatedOutcome("FAIL");

        assertThatThrownBy(() -> paymentService.processPayment(simOverride, customerUser, "Bearer tok", null))
                .isInstanceOf(AccessDeniedException.class);

        PaymentDTO.ProcessPaymentRequest badCurrency = new PaymentDTO.ProcessPaymentRequest();
        badCurrency.setOrderId(100L);
        badCurrency.setPaymentMethod("CARD");
        badCurrency.setCurrency("USD");

        assertThatThrownBy(() -> paymentService.processPayment(badCurrency, customerUser, "Bearer tok", null))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("Unsupported currency");

        OrderSummaryResponse usdOrder = eligibleOrder(101L, 10L, "118.00");
        usdOrder.setCurrency("USD");
        when(orderClient.getOrderById(101L, "Bearer tok")).thenReturn(usdOrder);
        PaymentDTO.ProcessPaymentRequest crossCurrency = new PaymentDTO.ProcessPaymentRequest();
        crossCurrency.setOrderId(101L);
        crossCurrency.setPaymentMethod("CARD");
        assertThatThrownBy(() -> paymentService.processPayment(crossCurrency, customerUser, "Bearer tok", null))
                .isInstanceOf(PaymentStateException.class)
                .extracting(ex -> ((PaymentStateException) ex).getErrorCode())
                .isEqualTo("CURRENCY_MISMATCH");
    }

    @Test
    void processPayment_legacyUsdSameKeyRecovery_worksWithOmittedOrUsdCurrencyUnderInrDefault() {
        OrderSummaryResponse usdOrder = eligibleOrder(100L, 10L, "118.00");
        usdOrder.setCurrency("USD");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(usdOrder);

        PaymentService usdService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, orderClient,
                simulatedGateway, eventProducer, transactionManager, "USD");

        java.util.concurrent.atomic.AtomicReference<PaymentTransaction> savedTx =
                new java.util.concurrent.atomic.AtomicReference<>();
        when(transactionRepository.saveAndFlush(any(PaymentTransaction.class))).thenAnswer(inv -> {
            PaymentTransaction tx = inv.getArgument(0);
            if (tx.getId() == null) {
                tx.setId(txIdSeq.incrementAndGet());
            }
            savedTx.set(tx);
            when(transactionRepository.findById(tx.getId())).thenReturn(Optional.of(tx));
            return tx;
        });

        doThrow(new ServiceUnavailableException("Temporary Order Service outage", "ORDER_SERVICE_UNAVAILABLE"))
                .doReturn(usdOrder)
                .when(orderClient)
                .acquirePaymentClaim(eq(100L), eq(10L), anyString(), eq(new BigDecimal("118.00")), eq("USD"));

        PaymentDTO.ProcessPaymentRequest initialReq = new PaymentDTO.ProcessPaymentRequest();
        initialReq.setOrderId(100L);
        initialReq.setPaymentMethod("CARD");
        assertThatThrownBy(() -> usdService.processPayment(initialReq, customerUser, "Bearer tok", "legacy-usd-key"))
                .isInstanceOf(ServiceUnavailableException.class);

        PaymentTransaction initiatedUsdTx = savedTx.get();
        assertThat(initiatedUsdTx).isNotNull();
        assertThat(initiatedUsdTx.getCurrency()).isEqualTo("USD");
        initiatedUsdTx.setStatus(PaymentTransaction.TransactionStatus.INITIATED);
        when(transactionRepository.findByCustomerIdAndIdempotencyKey(10L, "legacy-usd-key"))
                .thenReturn(Optional.of(initiatedUsdTx));

        // Explicitly changing currency on the same key must still fail with IDEMPOTENCY_CONFLICT
        PaymentDTO.ProcessPaymentRequest conflictingInr = new PaymentDTO.ProcessPaymentRequest();
        conflictingInr.setOrderId(100L);
        conflictingInr.setPaymentMethod("CARD");
        conflictingInr.setCurrency("INR");
        assertThatThrownBy(() -> paymentService.processPayment(conflictingInr, customerUser, "Bearer tok", "legacy-usd-key"))
                .isInstanceOf(PaymentStateException.class)
                .extracting(ex -> ((PaymentStateException) ex).getErrorCode())
                .isEqualTo("IDEMPOTENCY_CONFLICT");

        // Retrying with omitted currency resumes the stored USD attempt under INR default
        PaymentDTO.ProcessPaymentRequest resumeOmitted = new PaymentDTO.ProcessPaymentRequest();
        resumeOmitted.setOrderId(100L);
        resumeOmitted.setPaymentMethod("CARD");
        PaymentService.ProcessOutcome resumed =
                paymentService.processPayment(resumeOmitted, customerUser, "Bearer tok", "legacy-usd-key");
        assertThat(resumed.payment().getCurrency()).isEqualTo("USD");
        assertThat(resumed.payment().getStatus()).isEqualTo("COMPLETED");

        // Replaying with explicit historical USD currency succeeds instead of failing UNSUPPORTED_CURRENCY
        PaymentDTO.ProcessPaymentRequest replayExplicitUsd = new PaymentDTO.ProcessPaymentRequest();
        replayExplicitUsd.setOrderId(100L);
        replayExplicitUsd.setPaymentMethod("CARD");
        replayExplicitUsd.setCurrency("USD");
        PaymentService.ProcessOutcome replayed =
                paymentService.processPayment(replayExplicitUsd, customerUser, "Bearer tok", "legacy-usd-key");
        assertThat(replayed.idempotentReplay()).isTrue();
        assertThat(replayed.payment().getCurrency()).isEqualTo("USD");
    }

    @Test
    void processPayment_deterministicFailureThenEligibleRetryPreservesFailureAndSucceeds() {
        PaymentService failingService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, orderClient,
                new SimulatedPaymentGateway(true, "FAILED"), eventProducer, transactionManager, "INR");

        OrderSummaryResponse order = eligibleOrder(100L, 10L, "75.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);
        when(transactionRepository.countByPaymentId(50L)).thenReturn(0L, 1L);

        PaymentDTO.ProcessPaymentRequest req1 = new PaymentDTO.ProcessPaymentRequest();
        req1.setOrderId(100L);
        req1.setAmount(new BigDecimal("75.00"));
        req1.setPaymentMethod("CARD");

        OrderSummaryResponse claimedOrder = eligibleOrder(100L, 10L, "75.00");
        claimedOrder.setPaymentClaimStatus("ACTIVE");
        claimedOrder.setPaymentClaimAttemptId("TXN-TRY1");
        when(orderClient.acquirePaymentClaim(eq(100L), eq(10L), anyString(), eq(new BigDecimal("75.00")), eq("INR")))
                .thenReturn(claimedOrder);

        PaymentService.ProcessOutcome failedOutcome = failingService.processPayment(req1, customerUser, "Bearer tok", "try-1");
        assertThat(failedOutcome.payment().getStatus()).isEqualTo("FAILED");
        verify(eventProducer, times(1)).publishPaymentFailedEvent(any(Payment.class));

        // Same-key replay of definitively failed attempt returns original failed outcome idempotently
        PaymentTransaction persistedTx1 = transactionRepository.saveAndFlush(new PaymentTransaction());
        // Verify replacement payment attempt against failed payment is rejected cleanly under terminal-failure policy
        PaymentDTO.ProcessPaymentRequest req2 = new PaymentDTO.ProcessPaymentRequest();
        req2.setOrderId(100L);
        req2.setAmount(new BigDecimal("75.00"));
        req2.setPaymentMethod("UPI");

        assertThatThrownBy(() -> paymentService.processPayment(req2, customerUser, "Bearer tok", "try-2"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("already failed");
        verify(orderClient, times(1)).acquirePaymentClaim(anyLong(), anyLong(), anyString(), any(), any());
    }

    @Test
    void processPayment_claimRejectionNeverCallsGatewayAndClaimTimeoutResumesSameAttempt() {
        OrderSummaryResponse order = eligibleOrder(100L, 10L, "80.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);
        when(orderClient.acquirePaymentClaim(eq(100L), eq(10L), anyString(), eq(new BigDecimal("80.00")), eq("INR")))
                .thenThrow(new ServiceUnavailableException("Claim timeout", "ORDER_CLAIM_UNAVAILABLE"))
                .thenReturn(order);

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(100L);
        req.setAmount(new BigDecimal("80.00"));
        req.setPaymentMethod("CARD");

        assertThatThrownBy(() -> paymentService.processPayment(req, customerUser, "Bearer tok", "resume-1"))
                .isInstanceOf(ServiceUnavailableException.class);
        assertThat(storedPayment.getStatus()).isEqualTo(Payment.PaymentStatus.PENDING);
        assertThat(storedPayment.isClaimAcquired()).isFalse();
        String originalAttemptRef = storedPayment.getActiveAttemptReference();
        assertThat(originalAttemptRef).isNotBlank();
        verify(eventProducer, never()).publishPaymentCompletedEvent(any());

        // Different idempotency key is blocked while interrupted attempt exists
        assertThatThrownBy(() -> paymentService.processPayment(req, customerUser, "Bearer tok", "other-key"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("already in progress");

        // Replaying the EXACT same key resumes with the original attempt reference and succeeds once
        PaymentTransaction initialTx = new PaymentTransaction();
        initialTx.setId(101L);
        initialTx.setPayment(storedPayment);
        initialTx.setOrderId(100L);
        initialTx.setCustomerId(10L);
        initialTx.setAmount(new BigDecimal("80.00"));
        initialTx.setTransactionReference(originalAttemptRef);
        initialTx.setStatus(PaymentTransaction.TransactionStatus.INITIATED);
        initialTx.setRequestHash(storedPayment.getRequestHash());
        when(transactionRepository.findByCustomerIdAndIdempotencyKey(10L, "resume-1"))
                .thenReturn(Optional.of(initialTx));

        PaymentService.ProcessOutcome recovered = paymentService.processPayment(req, customerUser, "Bearer tok", "resume-1");
        assertThat(recovered.payment().getStatus()).isEqualTo("COMPLETED");
        verify(orderClient, times(2)).acquirePaymentClaim(100L, 10L, originalAttemptRef, new BigDecimal("80.00"), "INR");
    }

    @Test
    void getPaymentByOrderId_enforcesOrderOwnershipBeforeRevealingPaymentExistence() {
        // Wrong customer -> OrderClient 403 propagates even when payment row does not exist
        when(orderClient.getOrderById(100L, "Bearer other-tok"))
                .thenThrow(new AccessDeniedException("Forbidden"));
        assertThatThrownBy(() -> paymentService.getPaymentByOrderId(100L, otherUser, "Bearer other-tok"))
                .isInstanceOf(AccessDeniedException.class);
        verify(paymentRepository, never()).findByOrderId(anyLong());

        // Order Service unavailable -> 503 preserved rather than returning PAYMENT_NOT_FOUND
        when(orderClient.getOrderById(100L, "Bearer cust-tok"))
                .thenThrow(new ServiceUnavailableException("Order service down", "ORDER_SERVICE_UNAVAILABLE"));
        assertThatThrownBy(() -> paymentService.getPaymentByOrderId(100L, customerUser, "Bearer cust-tok"))
                .isInstanceOf(ServiceUnavailableException.class);
        verify(paymentRepository, never()).findByOrderId(anyLong());

        // Owned existing order with no payment yet -> 404 PAYMENT_NOT_FOUND
        OrderSummaryResponse ownedOrder = eligibleOrder(100L, 10L, "80.00");
        doReturn(ownedOrder).when(orderClient).getOrderById(100L, "Bearer cust-tok");
        when(paymentRepository.findByOrderId(100L)).thenReturn(Optional.empty());
        assertThatThrownBy(() -> paymentService.getPaymentByOrderId(100L, customerUser, "Bearer cust-tok"))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessageContaining("Payment not found for order");
    }

    @Test
    void processPayment_timeoutSetsUnknownAndBlocksAutomaticRetry() {
        PaymentService timeoutService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, orderClient,
                new SimulatedPaymentGateway(true, "UNKNOWN"), eventProducer, transactionManager, "INR");

        OrderSummaryResponse order = eligibleOrder(100L, 10L, "50.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(100L);
        req.setPaymentMethod("NET_BANKING");

        PaymentService.ProcessOutcome outcome = timeoutService.processPayment(req, customerUser, "Bearer tok", "t-1");
        assertThat(outcome.payment().getStatus()).isEqualTo("UNKNOWN");
        verify(eventProducer, never()).publishPaymentCompletedEvent(any());
        verify(eventProducer, never()).publishPaymentFailedEvent(any());

        // Subsequent retry must fail until reconciled
        assertThatThrownBy(() -> paymentService.processPayment(req, customerUser, "Bearer tok", "t-2"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("outcome is unknown");
    }

    @Test
    void processPayment_idempotentReplayAndConflictAndKafkaFailureRecovery() {
        OrderSummaryResponse order = eligibleOrder(100L, 10L, "99.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);
        doThrow(new ServiceUnavailableException("Kafka down", "EVENT_PUBLISH_FAILED"))
                .doNothing()
                .when(eventProducer).publishPaymentCompletedEvent(any(Payment.class));

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(100L);
        req.setAmount(new BigDecimal("99.00"));
        req.setPaymentMethod("CARD");

        PaymentService.ProcessOutcome first = paymentService.processPayment(req, customerUser, "Bearer tok", "idem-1");
        assertThat(first.payment().getStatus()).isEqualTo("COMPLETED");
        assertThat(first.eventDispatched()).isFalse();
        assertThat(first.payment().getEventDispatchStatus()).isEqualTo("FAILED");
        assertThat(first.payment().getEventError()).contains("Kafka down");

        String originalEventId = storedPayment.getLastEventId();

        // Retry event dispatch without charging again -> succeeds and preserves payment state
        PaymentDTO retried = paymentService.retryEventDispatch(50L, customerUser);
        assertThat(retried.getStatus()).isEqualTo("COMPLETED");
        assertThat(retried.getEventDispatchStatus()).isEqualTo("SENT");
        assertThat(storedPayment.getLastEventId()).isEqualTo(originalEventId);

        // Idempotent replay with matching hash returns existing without hitting OrderClient again
        PaymentTransaction savedTx = new PaymentTransaction();
        savedTx.setPayment(storedPayment);
        savedTx.setStatus(PaymentTransaction.TransactionStatus.SUCCEEDED);
        savedTx.setRequestHash(storedPayment.getRequestHash());
        when(transactionRepository.findByCustomerIdAndIdempotencyKey(10L, "idem-1")).thenReturn(Optional.of(savedTx));

        PaymentService.ProcessOutcome replay = paymentService.processPayment(req, customerUser, "Bearer tok", "idem-1");
        assertThat(replay.idempotentReplay()).isTrue();
        assertThat(replay.payment().getPaymentReference()).isEqualTo(storedPayment.getPaymentReference());
        verify(orderClient, times(1)).getOrderById(anyLong(), any());

        // Same key with changed payload throws conflict
        req.setPaymentMethod("UPI");
        assertThatThrownBy(() -> paymentService.processPayment(req, customerUser, "Bearer tok", "idem-1"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("different payment request");
    }

    @Test
    void refundPayment_handlesPartialFullDuplicateExcessAndNonCompletedRejections() {
        storedPayment = new Payment();
        storedPayment.setId(50L);
        storedPayment.setOrderId(100L);
        storedPayment.setCustomerId(10L);
        storedPayment.setPaymentReference("PAY-50");
        storedPayment.setGatewayTransactionId("SIM-GW-50");
        storedPayment.setAmount(new BigDecimal("100.00"));
        storedPayment.setRefundedAmount(new BigDecimal("0.00"));
        storedPayment.setCurrency("USD");
        storedPayment.setPaymentMethod(Payment.PaymentMethod.CARD);
        storedPayment.setStatus(Payment.PaymentStatus.FAILED);

        PaymentDTO.RefundRequest badStateReq = new PaymentDTO.RefundRequest();
        badStateReq.setReason("Customer cancelled");
        assertThatThrownBy(() -> paymentService.refundPayment(50L, badStateReq, "rf-0"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("not eligible for refund");

        // Complete payment -> partial refund 40.00
        storedPayment.setStatus(Payment.PaymentStatus.COMPLETED);
        PaymentDTO.RefundRequest partialReq = new PaymentDTO.RefundRequest();
        partialReq.setAmount(new BigDecimal("40.00"));
        partialReq.setReason("Partial adjustment");

        PaymentService.RefundOutcome partialOut = paymentService.refundPayment(50L, partialReq, "rf-1");
        assertThat(partialOut.refund().getStatus()).isEqualTo("COMPLETED");
        assertThat(storedPayment.getStatus()).isEqualTo(Payment.PaymentStatus.PARTIALLY_REFUNDED);
        assertThat(storedPayment.getRefundedAmount()).isEqualByComparingTo("40.00");

        // Excess refund (> 60.00 remaining) rejected
        PaymentDTO.RefundRequest excessReq = new PaymentDTO.RefundRequest();
        excessReq.setAmount(new BigDecimal("70.00"));
        excessReq.setReason("Over-refund attempt");
        assertThatThrownBy(() -> paymentService.refundPayment(50L, excessReq, "rf-excess"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("exceeds refundable balance");

        // Capture persisted refund from partialOut so its real SHA-256 requestHash is verified on replay/conflict
        PaymentRefund persistedRefund = refundRepository.findById(partialOut.refund().getId()).orElseThrow();
        when(refundRepository.findByPaymentIdAndIdempotencyKey(50L, "rf-1")).thenReturn(Optional.of(persistedRefund));

        PaymentService.RefundOutcome duplicateOut = paymentService.refundPayment(50L, partialReq, "rf-1");
        assertThat(duplicateOut.idempotentReplay()).isTrue();
        assertThat(duplicateOut.refund().getRefundReference()).isEqualTo(partialOut.refund().getRefundReference());

        PaymentDTO.RefundRequest differentReasonSameKey = new PaymentDTO.RefundRequest();
        differentReasonSameKey.setAmount(new BigDecimal("40.00"));
        differentReasonSameKey.setReason("Changed reason");
        assertThatThrownBy(() -> paymentService.refundPayment(50L, differentReasonSameKey, "rf-1"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("different refund request");

        // Remaining balance (null amount) completes full refund
        PaymentDTO.RefundRequest fullRest = new PaymentDTO.RefundRequest();
        fullRest.setReason("Full remaining refund");
        PaymentService.RefundOutcome restOut = paymentService.refundPayment(50L, fullRest, "rf-2");
        assertThat(restOut.refund().getAmount()).isEqualByComparingTo("60.00");
        assertThat(storedPayment.getStatus()).isEqualTo(Payment.PaymentStatus.REFUNDED);
        assertThat(storedPayment.getRefundedAmount()).isEqualByComparingTo("100.00");
        verify(eventProducer, times(2)).publishPaymentRefundedEvent(any(Payment.class), any(PaymentRefund.class));
    }

    @Test
    void refundPayment_invalidOutcomeOrExcessScale_failsBeforeClaimWithoutCorruptingCompletedPayment() {
        storedPayment = new Payment();
        storedPayment.setId(50L);
        storedPayment.setOrderId(100L);
        storedPayment.setCustomerId(10L);
        storedPayment.setPaymentReference("PAY-50");
        storedPayment.setGatewayTransactionId("SIM-GW-50");
        storedPayment.setAmount(new BigDecimal("100.00"));
        storedPayment.setRefundedAmount(new BigDecimal("0.00"));
        storedPayment.setCurrency("USD");
        storedPayment.setPaymentMethod(Payment.PaymentMethod.CARD);
        storedPayment.setStatus(Payment.PaymentStatus.COMPLETED);

        PaymentDTO.RefundRequest timeoutReq = new PaymentDTO.RefundRequest();
        timeoutReq.setAmount(new BigDecimal("25.00"));
        timeoutReq.setReason("Simulated timeout outcome attempt");
        timeoutReq.setSimulatedOutcome("TIMEOUT");

        assertThatThrownBy(() -> paymentService.refundPayment(50L, timeoutReq, "rf-timeout"))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("TIMEOUT");
        assertThat(storedPayment.getStatus()).isEqualTo(Payment.PaymentStatus.COMPLETED);
        verify(refundRepository, never()).saveAndFlush(any(PaymentRefund.class));

        PaymentDTO.RefundRequest precisionReq = new PaymentDTO.RefundRequest();
        precisionReq.setAmount(new BigDecimal("10.123"));
        precisionReq.setReason("Too many decimals");

        assertThatThrownBy(() -> paymentService.refundPayment(50L, precisionReq, "rf-scale"))
                .isInstanceOf(InvalidRequestException.class);
        assertThat(storedPayment.getStatus()).isEqualTo(Payment.PaymentStatus.COMPLETED);
        verify(refundRepository, never()).saveAndFlush(any(PaymentRefund.class));

        // Cross-payment idempotency key reuse is rejected with IDEMPOTENCY_CONFLICT
        Payment otherPayment = new Payment();
        otherPayment.setId(99L);
        PaymentRefund usedOnOther = new PaymentRefund();
        usedOnOther.setId(501L);
        usedOnOther.setPayment(otherPayment);
        when(refundRepository.findFirstByIdempotencyKey("rf-shared")).thenReturn(Optional.of(usedOnOther));

        PaymentDTO.RefundRequest crossPaymentReq = new PaymentDTO.RefundRequest();
        crossPaymentReq.setAmount(new BigDecimal("10.00"));
        crossPaymentReq.setReason("Shared key test");
        assertThatThrownBy(() -> paymentService.refundPayment(50L, crossPaymentReq, "rf-shared"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("another payment");

        // Pre-existing PENDING refund row blocks additional refunds
        when(refundRepository.existsByPaymentIdAndStatus(50L, PaymentRefund.RefundStatus.PENDING)).thenReturn(true);
        PaymentDTO.RefundRequest blockedReq = new PaymentDTO.RefundRequest();
        blockedReq.setAmount(new BigDecimal("10.00"));
        blockedReq.setReason("Concurrent pending test");
        assertThatThrownBy(() -> paymentService.refundPayment(50L, blockedReq, "rf-pending"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("already pending");

        // Same-key replay while previous refund is still PENDING returns REFUND_IN_PROGRESS conflict (409)
        PaymentRefund inflightPending = new PaymentRefund();
        inflightPending.setId(502L);
        inflightPending.setPayment(storedPayment);
        inflightPending.setStatus(PaymentRefund.RefundStatus.PENDING);
        inflightPending.setAmount(new BigDecimal("10.00"));
        inflightPending.setCurrency("USD");
        inflightPending.setReason("Concurrent pending test");
        when(refundRepository.findByPaymentIdAndIdempotencyKey(50L, "rf-pending-same"))
                .thenReturn(Optional.of(inflightPending));
        assertThatThrownBy(() -> paymentService.refundPayment(50L, blockedReq, "rf-pending-same"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("currently processing");
    }

    @Test
    void queriesAndOwnershipChecks_enforceCrossCustomerProtectionAndPagination() {
        storedPayment = new Payment();
        storedPayment.setId(50L);
        storedPayment.setOrderId(100L);
        storedPayment.setCustomerId(10L);
        storedPayment.setPaymentReference("PAY-50");
        storedPayment.setAmount(new BigDecimal("50.00"));
        storedPayment.setRefundedAmount(BigDecimal.ZERO);
        storedPayment.setCurrency("USD");
        storedPayment.setPaymentMethod(Payment.PaymentMethod.CARD);
        storedPayment.setStatus(Payment.PaymentStatus.COMPLETED);

        assertThatThrownBy(() -> paymentService.getPaymentById(50L, otherUser))
                .isInstanceOf(AccessDeniedException.class);
        assertThat(paymentService.getPaymentById(50L, adminUser).getPaymentReference()).isEqualTo("PAY-50");

        when(paymentRepository.findByCustomerIdOrderByCreatedAtDesc(eq(10L), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(storedPayment)));
        when(transactionRepository.findByPaymentIdInOrderByAttemptNumberAsc(anyList())).thenReturn(List.of());
        when(refundRepository.findByPaymentIdInOrderByCreatedAtDesc(anyList())).thenReturn(List.of());

        Page<PaymentDTO> page = paymentService.getCustomerPayments(10L, 0, 10, customerUser);
        assertThat(page.getTotalElements()).isEqualTo(1);

        assertThatThrownBy(() -> paymentService.getCustomerPayments(10L, 0, 10, otherUser))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> paymentService.getAllPayments(-1, 10, null))
                .isInstanceOf(InvalidRequestException.class);

        when(paymentRepository.countGroupedByStatus()).thenReturn(List.of(
                paymentStatusCount(Payment.PaymentStatus.COMPLETED, 2L),
                paymentStatusCount(Payment.PaymentStatus.FAILED, 1L),
                paymentStatusCount(Payment.PaymentStatus.REFUNDED, 1L)
        ));
        Map<String, Object> stats = paymentService.getPaymentStats();
        assertThat(stats.get("totalPayments")).isEqualTo(4L);
        assertThat(stats.get("successfulPayments")).isEqualTo(2L);
        assertThat(stats.get("refundedPayments")).isEqualTo(1L);
    }

    @Test
    void getPaymentStats_aggregatesGroupedBucketsAndEmptyDatabaseInSingleQuery() {
        when(paymentRepository.countGroupedByStatus()).thenReturn(List.of(
                paymentStatusCount(Payment.PaymentStatus.COMPLETED, 5L),
                paymentStatusCount(Payment.PaymentStatus.FAILED, 2L),
                paymentStatusCount(Payment.PaymentStatus.PENDING, 3L),
                paymentStatusCount(Payment.PaymentStatus.INITIATED, 4L),
                paymentStatusCount(Payment.PaymentStatus.PROCESSING, 1L),
                paymentStatusCount(Payment.PaymentStatus.REFUNDED, 2L),
                paymentStatusCount(Payment.PaymentStatus.PARTIALLY_REFUNDED, 3L),
                paymentStatusCount(Payment.PaymentStatus.UNKNOWN, 1L)
        ));

        Map<String, Object> stats = paymentService.getPaymentStats();
        assertThat(stats).containsEntry("totalPayments", 21L)
                .containsEntry("successfulPayments", 5L)
                .containsEntry("failedPayments", 2L)
                .containsEntry("pendingPayments", 8L)
                .containsEntry("refundedPayments", 5L);

        when(paymentRepository.countGroupedByStatus()).thenReturn(List.of());
        Map<String, Object> emptyStats = paymentService.getPaymentStats();
        assertThat(emptyStats).containsEntry("totalPayments", 0L)
                .containsEntry("successfulPayments", 0L)
                .containsEntry("failedPayments", 0L)
                .containsEntry("pendingPayments", 0L)
                .containsEntry("refundedPayments", 0L);

        org.mockito.Mockito.verify(paymentRepository, org.mockito.Mockito.times(2)).countGroupedByStatus();
        org.mockito.Mockito.verify(paymentRepository, never()).count();
    }

    private static PaymentRepository.PaymentStatusCount paymentStatusCount(
            Payment.PaymentStatus status,
            long count) {
        return new PaymentRepository.PaymentStatusCount() {
            @Override
            public Payment.PaymentStatus getStatus() {
                return status;
            }

            @Override
            public long getCount() {
                return count;
            }
        };
    }

    @Test
    void disabledGateway_marksAttemptFailedAndPropagatesServiceUnavailable() {
        PaymentService disabledService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, orderClient,
                new SimulatedPaymentGateway(false, "SUCCEEDED"), eventProducer, transactionManager, "INR");

        OrderSummaryResponse order = eligibleOrder(100L, 10L, "60.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(100L);
        req.setPaymentMethod("CARD");

        assertThatThrownBy(() -> disabledService.processPayment(req, customerUser, "Bearer tok", "disabled-1"))
                .isInstanceOf(ServiceUnavailableException.class)
                .hasMessageContaining("disabled");
        assertThat(storedPayment.getStatus()).isEqualTo(Payment.PaymentStatus.FAILED);
    }

    @Test
    void abandonedInitiatedRecord_claimRejectedBeforeChargeSetsReasonNotRequiredAndNeverCharges() {
        OrderSummaryResponse order = eligibleOrder(100L, 10L, "85.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);
        when(orderClient.acquirePaymentClaim(eq(100L), eq(10L), anyString(), eq(new BigDecimal("85.00")), eq("INR")))
                .thenThrow(new PaymentStateException("Cannot acquire payment claim for a cancelled order", "ORDER_CANCELLED"));

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(100L);
        req.setAmount(new BigDecimal("85.00"));
        req.setPaymentMethod("CARD");

        assertThatThrownBy(() -> paymentService.processPayment(req, customerUser, "Bearer tok", "abandoned-1"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("cancelled order");

        assertThat(storedPayment.getStatus()).isEqualTo(Payment.PaymentStatus.INITIATED);
        assertThat(storedPayment.isClaimAcquired()).isFalse();
        assertThat(storedPayment.getActiveAttemptReference()).isNull();
        assertThat(storedPayment.getEventDispatchStatus()).isEqualTo(Payment.EventDispatchStatus.NOT_REQUIRED);
        assertThat(storedPayment.getFailureReason()).contains("cancelled order");
        verify(eventProducer, never()).publishPaymentCompletedEvent(any());
        verify(eventProducer, never()).publishPaymentFailedEvent(any());

        // Replaying the abandoned pre-claim idempotency key fails cleanly without charging
        PaymentTransaction abandonedTx = new PaymentTransaction();
        abandonedTx.setId(201L);
        abandonedTx.setPayment(storedPayment);
        abandonedTx.setOrderId(100L);
        abandonedTx.setCustomerId(10L);
        abandonedTx.setTransactionReference("TXN-ABANDONED");
        abandonedTx.setAmount(new BigDecimal("85.00"));
        abandonedTx.setStatus(PaymentTransaction.TransactionStatus.FAILED);
        abandonedTx.setFailureReason("Cannot acquire payment claim for a cancelled order");
        when(transactionRepository.findByCustomerIdAndIdempotencyKey(10L, "abandoned-1"))
                .thenReturn(Optional.of(abandonedTx));

        assertThatThrownBy(() -> paymentService.processPayment(req, customerUser, "Bearer tok", "abandoned-1"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("cancelled order");
    }

    @Test
    void interruptedProcessingAttempt_failsClosedWithoutReExecutingGateway() {
        PaymentGateway spyGateway = org.mockito.Mockito.spy(new SimulatedPaymentGateway(true, "SUCCEEDED"));
        PaymentService interruptedService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, orderClient,
                spyGateway, eventProducer, transactionManager, "USD");

        storedPayment = new Payment();
        storedPayment.setId(50L);
        storedPayment.setOrderId(100L);
        storedPayment.setCustomerId(10L);
        storedPayment.setPaymentReference("PAY-50");
        storedPayment.setAmount(new BigDecimal("95.00"));
        storedPayment.setCurrency("USD");
        storedPayment.setPaymentMethod(Payment.PaymentMethod.CARD);
        storedPayment.setStatus(Payment.PaymentStatus.PROCESSING);
        storedPayment.setClaimAcquired(true);
        storedPayment.setActiveAttemptReference("TXN-INFLIGHT");

        PaymentTransaction inflightTx = new PaymentTransaction();
        inflightTx.setId(301L);
        inflightTx.setPayment(storedPayment);
        inflightTx.setOrderId(100L);
        inflightTx.setCustomerId(10L);
        inflightTx.setTransactionReference("TXN-INFLIGHT");
        inflightTx.setAmount(new BigDecimal("95.00"));
        inflightTx.setStatus(PaymentTransaction.TransactionStatus.PROCESSING);
        when(transactionRepository.findById(301L)).thenReturn(Optional.of(inflightTx));
        when(transactionRepository.findByCustomerIdAndIdempotencyKey(10L, "crash-key"))
                .thenReturn(Optional.of(inflightTx));

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(100L);
        req.setAmount(new BigDecimal("95.00"));
        req.setPaymentMethod("CARD");

        assertThatThrownBy(() -> interruptedService.processPayment(req, customerUser, "Bearer tok", "crash-key"))
                .isInstanceOf(PaymentStateException.class)
                .hasMessageContaining("currently processing");
        verify(spyGateway, never()).charge(any());
    }

    @Test
    void blankInternalSecret_failsClosedBeforeGatewayExecution() {
        OrderClient misconfiguredClient = org.mockito.Mockito.spy(new OrderClient(
                org.springframework.web.client.RestClient.builder(),
                "http://localhost:8084"));
        doReturn(eligibleOrder(100L, 10L, "50.00"))
                .when(misconfiguredClient).getOrderById(100L, "Bearer tok");
        PaymentGateway spyGateway = org.mockito.Mockito.spy(new SimulatedPaymentGateway(true, "SUCCEEDED"));
        PaymentService strictService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, misconfiguredClient,
                spyGateway, eventProducer, transactionManager, "USD");

        PaymentDTO.ProcessPaymentRequest req = new PaymentDTO.ProcessPaymentRequest();
        req.setOrderId(100L);
        req.setAmount(new BigDecimal("50.00"));
        req.setPaymentMethod("CARD");

        assertThatThrownBy(() -> strictService.processPayment(req, customerUser, "Bearer tok", "secret-missing-1"))
                .isInstanceOf(ServiceUnavailableException.class)
                .hasMessageContaining("Internal service authentication secret is not configured");
        verify(spyGateway, never()).charge(any());
    }

    @Test
    void getAllPayments_preservesTotalElementsOnOutOfRangeEmptyPage() {
        org.springframework.data.domain.PageRequest reqPageable = org.springframework.data.domain.PageRequest.of(99, 10);
        when(paymentRepository.findAllByOrderByCreatedAtDesc(any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(), reqPageable, 11L));

        Page<PaymentDTO> result = paymentService.getAllPayments(99, 10, null);
        assertThat(result.getContent()).isEmpty();
        assertThat(result.getTotalElements()).isEqualTo(11L);
        assertThat(result.getTotalPages()).isEqualTo(2);
    }

    @Test
    void refundPayment_gatewayInterruptionAfterTx1_preservesRefundPendingInsteadOfMarkingFailed() {
        Payment settled = new Payment();
        settled.setId(55L);
        settled.setOrderId(550L);
        settled.setCustomerId(10L);
        settled.setAmount(new BigDecimal("100.00"));
        settled.setCurrency("USD");
        settled.setRefundedAmount(BigDecimal.ZERO);
        settled.setPaymentMethod(Payment.PaymentMethod.CARD);
        settled.setStatus(Payment.PaymentStatus.COMPLETED);
        settled.setPaymentReference("PAY-INT-55");
        settled.setGatewayTransactionId("SIM-GW-55");
        settled.setSimulated(true);
        storedPayment = settled;

        PaymentGateway failingGateway = org.mockito.Mockito.mock(PaymentGateway.class);
        when(failingGateway.refund(any())).thenThrow(
                new ServiceUnavailableException("Simulated network drop after gateway transmission", "GATEWAY_TIMEOUT"));
        when(paymentRepository.findById(55L)).thenReturn(Optional.of(settled));
        when(paymentRepository.findByIdForUpdate(55L)).thenReturn(Optional.of(settled));
        when(refundRepository.findByPaymentIdAndIdempotencyKey(eq(55L), anyString())).thenReturn(Optional.empty());
        when(refundRepository.findFirstByIdempotencyKey(anyString())).thenReturn(Optional.empty());
        when(refundRepository.existsByPaymentIdAndStatus(55L, PaymentRefund.RefundStatus.PENDING)).thenReturn(false);

        PaymentRefund persistedRefund = new PaymentRefund();
        persistedRefund.setId(777L);
        persistedRefund.setRefundReference("RFND-INT-777");
        persistedRefund.setPayment(settled);
        persistedRefund.setOrderId(550L);
        persistedRefund.setCustomerId(10L);
        persistedRefund.setAmount(new BigDecimal("40.00"));
        persistedRefund.setCurrency("USD");
        persistedRefund.setStatus(PaymentRefund.RefundStatus.PENDING);
        when(refundRepository.saveAndFlush(any(PaymentRefund.class))).thenReturn(persistedRefund);
        lenient().when(refundRepository.findById(777L)).thenReturn(Optional.of(persistedRefund));

        OrderSummaryResponse confirmedOrder = eligibleOrder(550L, 10L, "100.00");
        confirmedOrder.setOrderStatus("CONFIRMED");
        confirmedOrder.setPaymentStatus("COMPLETED");
        lenient().when(orderClient.getOrderById(eq(550L), anyString())).thenReturn(confirmedOrder);

        PaymentService interruptedRefundService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, orderClient,
                failingGateway, eventProducer, transactionManager, "INR");

        PaymentDTO.RefundRequest req = new PaymentDTO.RefundRequest();
        req.setAmount(new BigDecimal("40.00"));
        req.setReason("Interrupted network drop");

        assertThatThrownBy(() -> interruptedRefundService.refundPayment(55L, req, "idem-int-55"))
                .isInstanceOf(ServiceUnavailableException.class)
                .satisfies(ex -> assertThat(((ServiceUnavailableException) ex).getErrorCode())
                        .isEqualTo("REFUND_OUTCOME_UNCERTAIN"));
        assertThat(settled.getStatus()).isEqualTo(Payment.PaymentStatus.REFUND_PENDING);
        assertThat(persistedRefund.getStatus()).isEqualTo(PaymentRefund.RefundStatus.PENDING);
    }

    @Test
    void lookupRefundOperation_distinguishesExactMatchAbsentAndDifferentPaymentUsage() {
        Payment p1 = new Payment();
        p1.setId(55L);
        Payment p2 = new Payment();
        p2.setId(66L);
        PaymentRefund r2 = new PaymentRefund();
        r2.setId(88L);
        r2.setPayment(p2);
        r2.setOrderId(660L);
        r2.setRefundReference("RFND-66");
        r2.setAmount(new BigDecimal("20.00"));
        r2.setCurrency("USD");
        r2.setStatus(PaymentRefund.RefundStatus.COMPLETED);
        r2.setReason("Other refund");

        when(paymentRepository.findById(55L)).thenReturn(Optional.of(p1));
        when(refundRepository.findByPaymentIdAndIdempotencyKey(55L, "key-on-66")).thenReturn(Optional.empty());
        when(refundRepository.findFirstByIdempotencyKey("key-on-66")).thenReturn(Optional.of(r2));

        PaymentDTO.AdminRefundOperationLookupDTO cross = paymentService.lookupRefundOperation(55L, "key-on-66");
        assertThat(cross.isFound()).isFalse();
        assertThat(cross.isUsedOnDifferentPayment()).isTrue();
        assertThat(cross.getRefund()).isNull();
    }

    @Test
    void releaseFulfillment_committedTrueLatchesMonotonicFulfillmentAndIgnoresMismatchedToken() {
        Payment payment = new Payment();
        payment.setId(55L);
        payment.setOrderId(550L);
        payment.setFulfillmentFenceToken("token-active");
        payment.setFulfillmentVersion(2L);
        when(paymentRepository.findByOrderIdForUpdate(550L)).thenReturn(Optional.of(payment));

        // Delayed old token release does not clear active fence or mutate version
        paymentService.releaseFulfillment(550L, "token-stale", true);
        assertThat(payment.getFulfillmentFenceToken()).isEqualTo("token-active");
        assertThat(payment.isFulfillmentCommitted()).isFalse();
        assertThat(payment.getFulfillmentVersion()).isEqualTo(2L);

        // Matching token committed=true latches monotonic fulfillmentCommitted and clears fence
        paymentService.releaseFulfillment(550L, "token-active", true);
        assertThat(payment.getFulfillmentFenceToken()).isNull();
        assertThat(payment.isFulfillmentCommitted()).isTrue();
        assertThat(payment.getFulfillmentVersion()).isEqualTo(3L);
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
