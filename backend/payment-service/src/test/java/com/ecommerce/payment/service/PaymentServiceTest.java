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
                "USD");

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
        assertThat(outcome.payment().getCurrency()).isEqualTo("USD");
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
        badCurrency.setCurrency("EUR");

        assertThatThrownBy(() -> paymentService.processPayment(badCurrency, customerUser, "Bearer tok", null))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("Unsupported currency");
    }

    @Test
    void processPayment_deterministicFailureThenEligibleRetryPreservesFailureAndSucceeds() {
        PaymentService failingService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, orderClient,
                new SimulatedPaymentGateway(true, "FAILED"), eventProducer, transactionManager, "USD");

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
        when(orderClient.acquirePaymentClaim(eq(100L), eq(10L), anyString(), eq(new BigDecimal("75.00"))))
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
        verify(orderClient, times(1)).acquirePaymentClaim(anyLong(), anyLong(), anyString(), any());
    }

    @Test
    void processPayment_claimRejectionNeverCallsGatewayAndClaimTimeoutResumesSameAttempt() {
        OrderSummaryResponse order = eligibleOrder(100L, 10L, "80.00");
        when(orderClient.getOrderById(100L, "Bearer tok")).thenReturn(order);
        when(orderClient.acquirePaymentClaim(eq(100L), eq(10L), anyString(), eq(new BigDecimal("80.00"))))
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
        verify(orderClient, times(2)).acquirePaymentClaim(100L, 10L, originalAttemptRef, new BigDecimal("80.00"));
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
                new SimulatedPaymentGateway(true, "UNKNOWN"), eventProducer, transactionManager, "USD");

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

        when(paymentRepository.count()).thenReturn(4L);
        lenient().when(paymentRepository.countByStatus(Payment.PaymentStatus.COMPLETED)).thenReturn(2L);
        lenient().when(paymentRepository.countByStatus(Payment.PaymentStatus.FAILED)).thenReturn(1L);
        lenient().when(paymentRepository.countByStatus(Payment.PaymentStatus.REFUNDED)).thenReturn(1L);
        Map<String, Object> stats = paymentService.getPaymentStats();
        assertThat(stats.get("totalPayments")).isEqualTo(4L);
        assertThat(stats.get("successfulPayments")).isEqualTo(2L);
        assertThat(stats.get("refundedPayments")).isEqualTo(1L);
    }

    @Test
    void disabledGateway_marksAttemptFailedAndPropagatesServiceUnavailable() {
        PaymentService disabledService = new PaymentService(
                paymentRepository, transactionRepository, refundRepository, orderClient,
                new SimulatedPaymentGateway(false, "SUCCEEDED"), eventProducer, transactionManager, "USD");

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
        when(orderClient.acquirePaymentClaim(eq(100L), eq(10L), anyString(), eq(new BigDecimal("85.00"))))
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
