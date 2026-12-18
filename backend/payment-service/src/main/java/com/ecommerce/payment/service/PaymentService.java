package com.ecommerce.payment.service;

import com.ecommerce.payment.client.OrderClient;
import com.ecommerce.payment.dto.OrderSummaryResponse;
import com.ecommerce.payment.dto.PaymentDTO;
import com.ecommerce.payment.entity.Payment;
import com.ecommerce.payment.entity.PaymentOutboxEvent;
import com.ecommerce.payment.entity.PaymentRefund;
import com.ecommerce.payment.entity.PaymentTransaction;
import com.ecommerce.payment.event.PaymentEventProducer;
import com.ecommerce.payment.exception.InvalidRequestException;
import com.ecommerce.payment.exception.PaymentStateException;
import com.ecommerce.payment.exception.ResourceNotFoundException;
import com.ecommerce.payment.exception.ServiceUnavailableException;
import com.ecommerce.payment.gateway.PaymentGateway;
import com.ecommerce.payment.repository.PaymentRefundRepository;
import com.ecommerce.payment.repository.PaymentRepository;
import com.ecommerce.payment.repository.PaymentTransactionRepository;
import com.ecommerce.payment.security.AuthenticatedUser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.ConcurrencyFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.LocalDateTime;
import java.util.EnumMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Orchestrates order-verified payment initiation, deterministic gateway execution,
 * idempotent retries, authorized refunds, and Kafka notification dispatch.
 */
@Service
public class PaymentService {

    private static final Logger logger = LoggerFactory.getLogger(PaymentService.class);
    private static final int MAX_PAGE_SIZE = 100;
    private static final int MAX_REASON_LENGTH = 500;
    private static final Set<String> SUPPORTED_LEDGER_CURRENCIES = Set.of("INR", "USD");

    private final PaymentRepository paymentRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final PaymentRefundRepository refundRepository;
    private final OrderClient orderClient;
    private final PaymentGateway paymentGateway;
    private final PaymentEventProducer eventProducer;
    private final PaymentOutboxService outboxService;
    private final TransactionTemplate transactionTemplate;
    private final TransactionTemplate requiresNewTransactionTemplate;
    private final String defaultCurrency;
    private final Clock clock;

    public PaymentService(
            PaymentRepository paymentRepository,
            PaymentTransactionRepository transactionRepository,
            PaymentRefundRepository refundRepository,
            OrderClient orderClient,
            PaymentGateway paymentGateway,
            PaymentEventProducer eventProducer,
            PlatformTransactionManager transactionManager,
            @Value("${payment.currency:INR}") String defaultCurrency) {
        this(paymentRepository, transactionRepository, refundRepository, orderClient,
                paymentGateway, eventProducer, null, transactionManager, defaultCurrency, Clock.systemDefaultZone());
    }

    public PaymentService(
            PaymentRepository paymentRepository,
            PaymentTransactionRepository transactionRepository,
            PaymentRefundRepository refundRepository,
            OrderClient orderClient,
            PaymentGateway paymentGateway,
            PaymentEventProducer eventProducer,
            PaymentOutboxService outboxService,
            PlatformTransactionManager transactionManager,
            @Value("${payment.currency:INR}") String defaultCurrency) {
        this(paymentRepository, transactionRepository, refundRepository, orderClient,
                paymentGateway, eventProducer, outboxService, transactionManager, defaultCurrency, Clock.systemDefaultZone());
    }

    @Autowired
    public PaymentService(
            PaymentRepository paymentRepository,
            PaymentTransactionRepository transactionRepository,
            PaymentRefundRepository refundRepository,
            OrderClient orderClient,
            PaymentGateway paymentGateway,
            PaymentEventProducer eventProducer,
            PaymentOutboxService outboxService,
            PlatformTransactionManager transactionManager,
            @Value("${payment.currency:INR}") String defaultCurrency,
            ObjectProvider<Clock> clockProvider) {
        this(paymentRepository, transactionRepository, refundRepository, orderClient,
                paymentGateway, eventProducer, outboxService, transactionManager, defaultCurrency,
                clockProvider.getIfAvailable(Clock::systemDefaultZone));
    }

    public PaymentService(
            PaymentRepository paymentRepository,
            PaymentTransactionRepository transactionRepository,
            PaymentRefundRepository refundRepository,
            OrderClient orderClient,
            PaymentGateway paymentGateway,
            PaymentEventProducer eventProducer,
            PaymentOutboxService outboxService,
            PlatformTransactionManager transactionManager,
            @Value("${payment.currency:INR}") String defaultCurrency,
            Clock clock) {
        this.paymentRepository = paymentRepository;
        this.transactionRepository = transactionRepository;
        this.refundRepository = refundRepository;
        this.orderClient = orderClient;
        this.paymentGateway = paymentGateway;
        this.eventProducer = eventProducer;
        this.outboxService = outboxService;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.defaultCurrency = (defaultCurrency != null && !defaultCurrency.isBlank())
                ? defaultCurrency.trim().toUpperCase(Locale.ROOT)
                : "INR";
        this.clock = clock != null ? clock : Clock.systemDefaultZone();
    }

    /**
     * Initiates a simulated payment after verifying order ownership, reservation readiness,
     * durable local idempotency/claim state, and authoritative Order Service payment claim lock.
     */
    public ProcessOutcome processPayment(
            PaymentDTO.ProcessPaymentRequest request,
            AuthenticatedUser currentUser,
            String bearerToken,
            String headerIdempotencyKey) {

        Long customerId = currentUser.getUserId();
        String idempotencyKey = resolveIdempotencyKey(headerIdempotencyKey, request.getIdempotencyKey());
        Payment.PaymentMethod paymentMethod = parsePaymentMethod(request.getPaymentMethod());
        enforceSimulationPrivilege(request.getSimulatedOutcome(), currentUser);

        BigDecimal requestedAmount = request.getAmount() != null
                ? request.getAmount().setScale(2, RoundingMode.HALF_UP)
                : null;

        Optional<PaymentTransaction> existingTxOpt = idempotencyKey != null
                ? transactionRepository.findByCustomerIdAndIdempotencyKey(customerId, idempotencyKey)
                : Optional.empty();
        String currency = existingTxOpt.isPresent()
                ? resolveExistingAttemptCurrency(request.getCurrency(), existingTxOpt.get().getCurrency())
                : resolveCurrency(request.getCurrency());
        String requestHash = computeHash(
                request.getOrderId() + "|" + paymentMethod.name() + "|" + currency + "|"
                        + (requestedAmount != null ? requestedAmount.toPlainString() : "TRUSTED"));

        PreparedCharge prepared = null;
        if (existingTxOpt.isPresent()) {
            IdempotentLookupResult lookupResult = resolveExistingIdempotentTx(
                    existingTxOpt.get(), requestHash, customerId);
            if (lookupResult.replayOutcome() != null) {
                return lookupResult.replayOutcome();
            }
            prepared = lookupResult.resumableAttempt();
        }

        if (prepared == null) {
            OrderSummaryResponse order = orderClient.getOrderById(request.getOrderId(), bearerToken);
            validateOrderEligibility(order, customerId, requestedAmount, currency);

            BigDecimal trustedAmount = order.getFinalAmount().setScale(2, RoundingMode.HALF_UP);
            prepared = prepareLocalAttempt(
                    order.getId(), customerId, trustedAmount, currency,
                    paymentMethod, idempotencyKey, requestHash);
            if (prepared.deferredExistingTx() != null) {
                IdempotentLookupResult lookupResult = resolveExistingIdempotentTx(
                        prepared.deferredExistingTx(), requestHash, customerId);
                if (lookupResult.replayOutcome() != null) {
                    return lookupResult.replayOutcome();
                }
                prepared = lookupResult.resumableAttempt();
            }
            if (prepared.replayOutcome() != null) {
                return prepared.replayOutcome();
            }
            if (prepared.resumedAttempt() != null) {
                prepared = prepared.resumedAttempt();
            }
        }

        // Acquire authoritative claim in Order Service BEFORE promoting to PROCESSING or calling gateway.
        try {
            orderClient.acquirePaymentClaim(
                    prepared.orderId(), customerId, prepared.transactionReference(), prepared.amount(), currency);
        } catch (ServiceUnavailableException ex) {
            markClaimAcquisitionTimedOut(prepared.orderId(), prepared.transactionReference());
            throw ex;
        } catch (PaymentStateException | AccessDeniedException | ResourceNotFoundException | InvalidRequestException ex) {
            markClaimRejectedBeforeExecution(prepared.orderId(), prepared.transactionId(), prepared.transactionReference(), ex.getMessage());
            throw ex;
        }

        promoteAttemptToProcessing(prepared.orderId(), prepared.transactionId(), prepared.transactionReference());

        PaymentGateway.GatewayResponse gatewayResponse;
        try {
            gatewayResponse = paymentGateway.charge(new PaymentGateway.ChargeCommand(
                    prepared.orderId(),
                    customerId,
                    prepared.transactionReference(),
                    prepared.amount(),
                    currency,
                    paymentMethod,
                    request.getSimulatedOutcome()));
        } catch (ServiceUnavailableException ex) {
            FinalizedCharge failedBeforeExec = finalizeChargeFailureBeforeExecution(
                    prepared.orderId(), prepared.transactionId(), ex.getMessage());
            dispatchOutboxSafely(failedBeforeExec.outboxId(), failedBeforeExec.payment());
            throw ex;
        } catch (RuntimeException ex) {
            finalizeChargeOutcome(
                    prepared.orderId(),
                    prepared.transactionId(),
                    new PaymentGateway.GatewayResponse(
                            PaymentGateway.GatewayStatus.UNKNOWN,
                            null,
                            "Unexpected gateway error; outcome unknown pending reconciliation",
                            paymentGateway.isSimulated(),
                            paymentGateway.getProviderName()));
            propagateUnknownOutcomeBestEffort(
                    prepared.orderId(), customerId, prepared.transactionReference(), ex.getMessage());
            throw new ServiceUnavailableException(
                    "Payment gateway communication failed with an unknown outcome",
                    "GATEWAY_OUTCOME_UNKNOWN",
                    ex);
        }

        FinalizedCharge finalized = finalizeChargeOutcome(prepared.orderId(), prepared.transactionId(), gatewayResponse);
        Payment payment = finalized.payment();

        if (payment.getStatus() == Payment.PaymentStatus.UNKNOWN) {
            propagateUnknownOutcomeBestEffort(
                    prepared.orderId(), customerId, prepared.transactionReference(), payment.getFailureReason());
        }

        boolean dispatchSucceeded = true;
        if (payment.getStatus() == Payment.PaymentStatus.COMPLETED
                || payment.getStatus() == Payment.PaymentStatus.FAILED) {
            dispatchSucceeded = dispatchOutboxSafely(finalized.outboxId(), payment);
        }

        PaymentDTO dto = getPaymentDtoWithDetails(payment.getId());
        return new ProcessOutcome(dto, false, dispatchSucceeded);
    }

    /**
     * Retries Kafka publication for a settled payment whose initial broker publish failed,
     * reusing the original durable outbox event ID without charging again.
     */
    public PaymentDTO retryEventDispatch(Long paymentId, AuthenticatedUser currentUser) {
        Payment payment = paymentRepository.findById(paymentId)
                .orElseThrow(() -> new ResourceNotFoundException("Payment not found with id: " + paymentId, "PAYMENT_NOT_FOUND"));
        enforcePaymentOwnership(payment, currentUser);

        if (payment.getStatus() != Payment.PaymentStatus.COMPLETED
                && payment.getStatus() != Payment.PaymentStatus.FAILED) {
            throw new PaymentStateException(
                    "Only COMPLETED or FAILED payments support notification event retry",
                    "INVALID_PAYMENT_STATE");
        }
        if (payment.getEventDispatchStatus() == Payment.EventDispatchStatus.SENT) {
            return getPaymentDtoWithDetails(payment.getId());
        }

        if (outboxService != null) {
            outboxService.retryPaymentOutcomeEvent(payment);
        } else {
            try {
                publishPaymentStatusEvent(payment);
                updateEventDispatchState(payment.getId(), Payment.EventDispatchStatus.SENT, null);
            } catch (ServiceUnavailableException ex) {
                updateEventDispatchState(payment.getId(), Payment.EventDispatchStatus.FAILED, ex.getMessage());
                throw ex;
            }
        }

        return getPaymentDtoWithDetails(payment.getId());
    }

    /**
     * Executes an authorized refund against a settled payment while locking the payment row
     * so concurrent refund requests cannot exceed the remaining refundable balance.
     */
    public RefundOutcome refundPayment(
            Long paymentId,
            PaymentDTO.RefundRequest request,
            String headerIdempotencyKey) {
        String idempotencyKey = resolveIdempotencyKey(headerIdempotencyKey, request.getIdempotencyKey());
        String trimmedReason = request.getReason() != null ? request.getReason().trim() : "";
        if (trimmedReason.isEmpty()) {
            throw new InvalidRequestException("Refund reason is required", "INVALID_REFUND_REASON");
        }
        BigDecimal requestedAmount = validateRefundAmount(request.getAmount());
        validateRefundSimulatedOutcome(request.getSimulatedOutcome());
        String requestHash = computeHash(
                paymentId + "|" + (requestedAmount != null ? requestedAmount.toPlainString() : "FULL")
                        + "|" + trimmedReason);

        String precheckOrderStatus = null;
        String precheckOrderCurrency = null;
        if (orderClient != null) {
            Optional<PaymentRefund> replayCandidate = idempotencyKey != null
                    ? refundRepository.findByPaymentIdAndIdempotencyKey(paymentId, idempotencyKey)
                    : Optional.empty();
            if (replayCandidate.isEmpty()) {
                Payment precheckPayment = paymentRepository.findById(paymentId)
                        .orElseThrow(() -> new ResourceNotFoundException("Payment not found with id: " + paymentId, "PAYMENT_NOT_FOUND"));
                OrderSummaryResponse orderSummary = orderClient.getOrderSummaryInternal(precheckPayment.getOrderId());
                if (orderSummary == null || orderSummary.getOrderStatus() == null) {
                    throw new ServiceUnavailableException(
                            "Order service returned an incomplete order state for refund coordination",
                            "ORDER_SERVICE_UNAVAILABLE");
                }
                precheckOrderStatus = orderSummary.getOrderStatus().trim().toUpperCase(Locale.ROOT);
                precheckOrderCurrency = (orderSummary.getCurrency() != null && !orderSummary.getCurrency().isBlank())
                        ? orderSummary.getCurrency().trim().toUpperCase(Locale.ROOT)
                        : null;
            }
        }

        PreparedRefund prepared = claimRefundAttemptWithRetry(
                paymentId, requestedAmount, trimmedReason, idempotencyKey, requestHash, precheckOrderStatus, precheckOrderCurrency);
        if (prepared.replayDto() != null) {
            return new RefundOutcome(prepared.replayDto(), true);
        }

        PaymentGateway.GatewayResponse gatewayResponse;
        try {
            gatewayResponse = paymentGateway.refund(new PaymentGateway.RefundCommand(
                    prepared.orderId(),
                    prepared.refundReference(),
                    prepared.originalGatewayTransactionId(),
                    prepared.refundAmount(),
                    prepared.currency(),
                    trimmedReason,
                    request.getSimulatedOutcome()));
        } catch (InvalidRequestException ex) {
            finalizeRefundOutcome(
                    paymentId,
                    prepared.refundId(),
                    prepared.priorPaymentStatus(),
                    new PaymentGateway.GatewayResponse(
                            PaymentGateway.GatewayStatus.FAILED,
                            null,
                            ex.getMessage(),
                            paymentGateway.isSimulated(),
                            paymentGateway.getProviderName()));
            throw ex;
        } catch (RuntimeException ex) {
            logger.warn("Refund {} execution outcome uncertain after TX1 claim; preserving REFUND_PENDING protection: {}",
                    prepared.refundReference(), ex.getMessage());
            throw new ServiceUnavailableException(
                    "Refund execution outcome is uncertain and remains pending reconciliation",
                    "REFUND_OUTCOME_UNCERTAIN",
                    ex);
        }

        RefundFinalizeResult finalized = finalizeRefundOutcome(
                paymentId, prepared.refundId(), prepared.priorPaymentStatus(), gatewayResponse);

        if (finalized.refund().getStatus() == PaymentRefund.RefundStatus.COMPLETED) {
            if (outboxService != null && finalized.outboxId() != null) {
                outboxService.dispatchByOutboxIdSafely(finalized.outboxId());
            } else {
                try {
                    eventProducer.publishPaymentRefundedEvent(finalized.payment(), finalized.refund());
                } catch (ServiceUnavailableException ex) {
                    logger.warn("Refund {} succeeded in DB, but PAYMENT_REFUNDED dispatch failed: {}",
                            finalized.refund().getRefundReference(), ex.getMessage());
                }
            }
        }

        return new RefundOutcome(mapRefundToDTO(finalized.refund()), false);
    }

    @Transactional(readOnly = true)
    public PaymentDTO getPaymentById(Long id, AuthenticatedUser currentUser) {
        Payment payment = paymentRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Payment not found with id: " + id, "PAYMENT_NOT_FOUND"));
        enforcePaymentOwnership(payment, currentUser);
        return getPaymentDtoWithDetails(payment);
    }

    /**
     * Trusted internal lookup for sibling Order Service fulfillment safety checks.
     */
    @Transactional(readOnly = true)
    public PaymentDTO getInternalPaymentSummaryByOrderId(Long orderId) {
        Payment payment = paymentRepository.findByOrderId(orderId)
                .orElseThrow(() -> new ResourceNotFoundException(
                        "Payment not found for order: " + orderId, "PAYMENT_NOT_FOUND"));
        return getPaymentDtoWithDetails(payment);
    }

    /**
     * Authorizes Order Service fulfillment progression under a pessimistic payment row lock,
     * planting a short-lived durable fence token to prevent concurrent full/conflicting refunds.
     */
    @Transactional
    public PaymentDTO authorizeFulfillment(Long orderId, String fenceToken) {
        String normalizedToken = fenceToken != null ? fenceToken.trim() : "";
        if (normalizedToken.isEmpty()) {
            throw new InvalidRequestException("Fulfillment fence token is required", "INVALID_FULFILLMENT_FENCE");
        }
        Payment payment = paymentRepository.findByOrderIdForUpdate(orderId)
                .orElseThrow(() -> new ResourceNotFoundException(
                        "Payment not found for order: " + orderId, "PAYMENT_NOT_FOUND"));

        if (payment.getStatus() == Payment.PaymentStatus.REFUNDED) {
            throw new PaymentStateException(
                    "Cannot advance fulfillment after payment has been refunded",
                    "PAYMENT_REFUND_BLOCKS_FULFILLMENT");
        }
        if (payment.getStatus() == Payment.PaymentStatus.REFUND_PENDING
                || refundRepository.existsByPaymentIdAndStatus(payment.getId(), PaymentRefund.RefundStatus.PENDING)) {
            throw new PaymentStateException(
                    "Cannot advance fulfillment while a payment refund is pending",
                    "PAYMENT_REFUND_BLOCKS_FULFILLMENT");
        }
        if (payment.getStatus() != Payment.PaymentStatus.COMPLETED
                && payment.getStatus() != Payment.PaymentStatus.PARTIALLY_REFUNDED) {
            throw new PaymentStateException(
                    "Cannot advance order without completed settled payment (status=" + payment.getStatus() + ")",
                    "ORDER_PRECONDITION_NOT_MET");
        }

        LocalDateTime now = LocalDateTime.now(clock);
        if (payment.getFulfillmentFenceToken() != null
                && !payment.getFulfillmentFenceToken().isBlank()
                && !normalizedToken.equals(payment.getFulfillmentFenceToken())) {
            throw new PaymentStateException(
                    "Another fulfillment transition is unresolved or in progress for this order",
                    "CONCURRENT_FULFILLMENT_IN_PROGRESS");
        }

        payment.setFulfillmentFenceToken(normalizedToken);
        payment.setFulfillmentFenceExpiresAt(now.plusSeconds(30));
        payment.setFulfillmentVersion(payment.getFulfillmentVersion() + 1L);
        Payment saved = paymentRepository.saveAndFlush(payment);
        return getPaymentDtoWithDetails(saved);
    }

    /**
     * Releases a previously acquired fulfillment fence token if still owned by the caller,
     * assuming non-committed rollback cleanup unless {@code committed} is explicitly set.
     */
    @Transactional
    public void releaseFulfillment(Long orderId, String fenceToken) {
        releaseFulfillment(orderId, fenceToken, false);
    }

    /**
     * Releases an active fulfillment fence token strictly matching ownership and durably latches
     * {@code fulfillmentCommitted} when Order Service confirms fulfillment commit.
     */
    @Transactional
    public void releaseFulfillment(Long orderId, String fenceToken, boolean committed) {
        String normalizedToken = fenceToken != null ? fenceToken.trim() : "";
        if (orderId == null || normalizedToken.isEmpty()) {
            return;
        }
        paymentRepository.findByOrderIdForUpdate(orderId).ifPresent(payment -> {
            if (normalizedToken.equals(payment.getFulfillmentFenceToken())) {
                if (committed) {
                    payment.setFulfillmentCommitted(true);
                }
                payment.setFulfillmentFenceToken(null);
                payment.setFulfillmentFenceExpiresAt(null);
                payment.setFulfillmentVersion(payment.getFulfillmentVersion() + 1L);
                paymentRepository.save(payment);
            } else {
                logger.debug("Ignoring stale or mismatched fulfillment fence release: orderId={}, token={}, currentToken={}",
                        orderId, normalizedToken, payment.getFulfillmentFenceToken());
            }
        });
    }

    /**
     * Administrator-only exact refund lookup by durable idempotency key for unresolved recovery.
     */
    @Transactional(readOnly = true)
    public PaymentDTO.AdminRefundOperationLookupDTO lookupRefundOperation(Long paymentId, String idempotencyKey) {
        String trimmedKey = idempotencyKey != null ? idempotencyKey.trim() : "";
        if (trimmedKey.isEmpty() || trimmedKey.length() > 128) {
            throw new InvalidRequestException("Valid refund idempotency key is required", "INVALID_IDEMPOTENCY_KEY");
        }
        paymentRepository.findById(paymentId)
                .orElseThrow(() -> new ResourceNotFoundException("Payment not found with id: " + paymentId, "PAYMENT_NOT_FOUND"));

        PaymentDTO.AdminRefundOperationLookupDTO dto = new PaymentDTO.AdminRefundOperationLookupDTO();
        dto.setPaymentId(paymentId);
        dto.setIdempotencyKey(trimmedKey);

        Optional<PaymentRefund> matching = refundRepository.findByPaymentIdAndIdempotencyKey(paymentId, trimmedKey);
        if (matching.isPresent()) {
            dto.setFound(true);
            dto.setUsedOnDifferentPayment(false);
            dto.setRefund(mapRefundToDTO(matching.get()));
            return dto;
        }

        Optional<PaymentRefund> elsewhere = refundRepository.findFirstByIdempotencyKey(trimmedKey);
        dto.setFound(false);
        dto.setUsedOnDifferentPayment(elsewhere.isPresent()
                && elsewhere.get().getPayment() != null
                && !paymentId.equals(elsewhere.get().getPayment().getId()));
        dto.setRefund(null);
        return dto;
    }

    @Transactional(readOnly = true)
    public PaymentDTO getPaymentByOrderId(Long orderId, AuthenticatedUser currentUser) {
        return getPaymentByOrderId(orderId, currentUser, null);
    }

    /**
     * Authorizes lookup against Order Service first so callers cannot probe whether another
     * customer's order has an existing payment record (`404` vs `403` isolation).
     */
    @Transactional(readOnly = true)
    public PaymentDTO getPaymentByOrderId(Long orderId, AuthenticatedUser currentUser, String bearerToken) {
        String effectiveToken = resolveEffectiveBearerToken(bearerToken);
        OrderSummaryResponse order = orderClient.getOrderById(orderId, effectiveToken);
        if (!currentUser.isAdmin() && !order.getCustomerId().equals(currentUser.getUserId())) {
            throw new AccessDeniedException("You are not authorized to access this order's payment");
        }
        Payment payment = paymentRepository.findByOrderId(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Payment not found for order: " + orderId, "PAYMENT_NOT_FOUND"));
        enforcePaymentOwnership(payment, currentUser);
        return getPaymentDtoWithDetails(payment);
    }

    @Transactional(readOnly = true)
    public List<PaymentDTO.RefundDTO> getRefundsForPayment(Long paymentId, AuthenticatedUser currentUser) {
        Payment payment = paymentRepository.findById(paymentId)
                .orElseThrow(() -> new ResourceNotFoundException("Payment not found with id: " + paymentId, "PAYMENT_NOT_FOUND"));
        enforcePaymentOwnership(payment, currentUser);
        return refundRepository.findByPaymentIdOrderByCreatedAtDesc(paymentId).stream()
                .map(this::mapRefundToDTO)
                .toList();
    }

    @Transactional(readOnly = true)
    public Page<PaymentDTO> getCustomerPayments(Long customerId, int page, int size, AuthenticatedUser currentUser) {
        if (!currentUser.isAdmin() && !customerId.equals(currentUser.getUserId())) {
            throw new AccessDeniedException("You are not authorized to view payments for another customer");
        }
        validatePagination(page, size);
        Page<Payment> payments = paymentRepository.findByCustomerIdOrderByCreatedAtDesc(customerId, PageRequest.of(page, size));
        return mapPagedPaymentsWithBatchDetails(payments);
    }

    @Transactional(readOnly = true)
    public Page<PaymentDTO> getAllPayments(int page, int size, String statusFilter) {
        validatePagination(page, size);
        PageRequest pageable = PageRequest.of(page, size);
        Page<Payment> payments;
        if (statusFilter != null && !statusFilter.isBlank()) {
            Payment.PaymentStatus parsed = parsePaymentStatus(statusFilter);
            payments = paymentRepository.findByStatusOrderByCreatedAtDesc(parsed, pageable);
        } else {
            payments = paymentRepository.findAllByOrderByCreatedAtDesc(pageable);
        }
        return mapPagedPaymentsWithBatchDetails(payments);
    }

    @Transactional(readOnly = true)
    public Map<String, Object> getPaymentStats() {
        Map<Payment.PaymentStatus, Long> countsByStatus = new EnumMap<>(Payment.PaymentStatus.class);
        long totalPayments = 0L;
        for (PaymentRepository.PaymentStatusCount row : paymentRepository.countGroupedByStatus()) {
            long count = row.getCount();
            totalPayments += count;
            if (row.getStatus() != null) {
                countsByStatus.put(row.getStatus(), count);
            }
        }
        Map<String, Object> stats = new LinkedHashMap<>();
        stats.put("totalPayments", totalPayments);
        stats.put("successfulPayments", countsByStatus.getOrDefault(Payment.PaymentStatus.COMPLETED, 0L));
        stats.put("failedPayments", countsByStatus.getOrDefault(Payment.PaymentStatus.FAILED, 0L));
        stats.put("pendingPayments",
                countsByStatus.getOrDefault(Payment.PaymentStatus.PENDING, 0L)
                + countsByStatus.getOrDefault(Payment.PaymentStatus.INITIATED, 0L)
                + countsByStatus.getOrDefault(Payment.PaymentStatus.PROCESSING, 0L));
        stats.put("refundedPayments",
                countsByStatus.getOrDefault(Payment.PaymentStatus.REFUNDED, 0L)
                + countsByStatus.getOrDefault(Payment.PaymentStatus.PARTIALLY_REFUNDED, 0L));
        return stats;
    }

    /**
     * Observes item-level {@code ORDER_CANCELLED} events without triggering automatic refunds,
     * because Order Service emits one event per product line rather than an explicit refund request.
     */
    @Transactional(readOnly = true)
    public void observeOrderCancelled(Long orderId) {
        paymentRepository.findByOrderId(orderId).ifPresent(payment -> {
            if (payment.getStatus() == Payment.PaymentStatus.COMPLETED
                    || payment.getStatus() == Payment.PaymentStatus.PARTIALLY_REFUNDED) {
                logger.warn("Observed ORDER_CANCELLED for already paid orderId={} (paymentRef={}); "
                        + "automatic refund requires explicit paid-order refund reconciliation",
                        orderId, payment.getPaymentReference());
            } else {
                logger.debug("Observed ORDER_CANCELLED for unpaid orderId={} with payment status={}",
                        orderId, payment.getStatus());
            }
        });
    }

    // ===================== Transactional State Helpers =====================

    private IdempotentLookupResult resolveExistingIdempotentTx(
            PaymentTransaction existingTx,
            String incomingHash,
            Long customerId) {
        if (existingTx.getRequestHash() != null && !existingTx.getRequestHash().equals(incomingHash)) {
            throw new PaymentStateException(
                    "Idempotency key has already been used for a different payment request",
                    "IDEMPOTENCY_CONFLICT");
        }

        PaymentTransaction currentTx = existingTx;
        if (currentTx.getStatus() == PaymentTransaction.TransactionStatus.PROCESSING
                || currentTx.getStatus() == PaymentTransaction.TransactionStatus.INITIATED) {
            currentTx = waitForInFlightAttemptIfActive(currentTx);
        }

        if (currentTx.getStatus() == PaymentTransaction.TransactionStatus.SUCCEEDED
                || currentTx.getStatus() == PaymentTransaction.TransactionStatus.UNKNOWN) {
            return new IdempotentLookupResult(handleIdempotentPaymentReplay(currentTx, incomingHash), null);
        }

        if (currentTx.getStatus() == PaymentTransaction.TransactionStatus.FAILED) {
            Payment payment = paymentRepository.findById(currentTx.getPayment().getId())
                    .orElseThrow(() -> new ResourceNotFoundException("Payment not found", "PAYMENT_NOT_FOUND"));
            if (payment.getStatus() == Payment.PaymentStatus.INITIATED && !payment.isClaimAcquired()) {
                throw new PaymentStateException(
                        currentTx.getFailureReason() != null
                                ? currentTx.getFailureReason()
                                : "Previous payment attempt was rejected before charging",
                        "PAYMENT_ATTEMPT_REJECTED");
            }
            return new IdempotentLookupResult(handleIdempotentPaymentReplay(currentTx, incomingHash), null);
        }

        if (currentTx.getStatus() == PaymentTransaction.TransactionStatus.PROCESSING) {
            throw new PaymentStateException(
                    "A payment attempt with this idempotency key is currently processing",
                    "PAYMENT_IN_PROGRESS");
        }

        if (currentTx.getStatus() != PaymentTransaction.TransactionStatus.INITIATED) {
            throw new PaymentStateException(
                    "Unrecognized payment transaction state pending reconciliation",
                    "PAYMENT_STATE_INVALID");
        }

        // INITIATED transaction after interrupted claim acquisition: deterministically resume the SAME attemptId.
        final PaymentTransaction txToResume = currentTx;
        return requiresNewTransactionTemplate.execute(status -> {
            Payment payment = paymentRepository.findByIdForUpdate(txToResume.getPayment().getId())
                    .orElseThrow(() -> new ResourceNotFoundException("Payment not found", "PAYMENT_NOT_FOUND"));
            if (payment.isClaimAcquired() || payment.getStatus() == Payment.PaymentStatus.PROCESSING) {
                throw new PaymentStateException(
                        "A payment attempt is already active for this order",
                        "PAYMENT_IN_PROGRESS");
            }
            PreparedCharge resumed = new PreparedCharge(
                    payment.getOrderId(),
                    txToResume.getId(),
                    txToResume.getTransactionReference(),
                    txToResume.getAmount(),
                    null,
                    null,
                    null);
            return new IdempotentLookupResult(null, resumed);
        });
    }

    private PaymentTransaction waitForInFlightAttemptIfActive(PaymentTransaction tx) {
        if (tx.getId() == null) {
            return tx;
        }
        Long paymentId = tx.getPayment() != null ? tx.getPayment().getId() : null;
        if (paymentId != null) {
            Boolean isExplicitClaimTimeout = requiresNewTransactionTemplate.execute(status -> {
                Payment linked = paymentRepository.findById(paymentId).orElse(null);
                return linked != null
                        && linked.getStatus() == Payment.PaymentStatus.PENDING
                        && !linked.isClaimAcquired()
                        && tx.getStatus() == PaymentTransaction.TransactionStatus.INITIATED;
            });
            if (Boolean.TRUE.equals(isExplicitClaimTimeout)) {
                // Explicit claim-timeout state: resume immediately on same-key replay without polling.
                return tx;
            }
        }
        for (int i = 0; i < 20; i++) {
            try {
                Thread.sleep(100L);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                break;
            }
            TxPollSnapshot snapshot = requiresNewTransactionTemplate.execute(status -> {
                PaymentTransaction refreshed = transactionRepository.findById(tx.getId()).orElse(tx);
                Long pid = refreshed.getPayment() != null ? refreshed.getPayment().getId() : paymentId;
                Payment latestPayment = pid != null ? paymentRepository.findById(pid).orElse(null) : null;
                boolean claimTimeoutPending = latestPayment != null
                        && latestPayment.getStatus() == Payment.PaymentStatus.PENDING
                        && !latestPayment.isClaimAcquired();
                return new TxPollSnapshot(refreshed, claimTimeoutPending);
            });
            if (snapshot != null) {
                PaymentTransaction refreshed = snapshot.tx();
                if (refreshed.getStatus() != PaymentTransaction.TransactionStatus.PROCESSING
                        && refreshed.getStatus() != PaymentTransaction.TransactionStatus.INITIATED) {
                    return refreshed;
                }
                if (snapshot.claimTimeoutPending()) {
                    return refreshed;
                }
            }
        }
        PaymentTransaction finalRead = requiresNewTransactionTemplate.execute(
                status -> transactionRepository.findById(tx.getId()).orElse(tx));
        return finalRead != null ? finalRead : tx;
    }

    private ProcessOutcome handleIdempotentPaymentReplay(PaymentTransaction existingTx, String incomingHash) {
        if (existingTx.getRequestHash() != null && !existingTx.getRequestHash().equals(incomingHash)) {
            throw new PaymentStateException(
                    "Idempotency key has already been used for a different payment request",
                    "IDEMPOTENCY_CONFLICT");
        }
        Long paymentId = existingTx.getPayment().getId();
        Payment payment = requiresNewTransactionTemplate.execute(status ->
                paymentRepository.findById(paymentId)
                        .orElseThrow(() -> new ResourceNotFoundException("Payment not found", "PAYMENT_NOT_FOUND")));

        boolean dispatchOk = payment.getEventDispatchStatus() == Payment.EventDispatchStatus.SENT
                || payment.getEventDispatchStatus() == Payment.EventDispatchStatus.NOT_REQUIRED;
        if (!dispatchOk && (payment.getStatus() == Payment.PaymentStatus.COMPLETED
                || payment.getStatus() == Payment.PaymentStatus.FAILED)) {
            dispatchOk = retryOrDispatchExistingEvent(payment);
        }
        return new ProcessOutcome(getPaymentDtoWithDetails(payment.getId()), true, dispatchOk);
    }

    private PreparedCharge prepareLocalAttempt(
            Long orderId,
            Long customerId,
            BigDecimal trustedAmount,
            String currency,
            Payment.PaymentMethod paymentMethod,
            String idempotencyKey,
            String requestHash) {
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                return transactionTemplate.execute(status -> {
                    if (idempotencyKey != null) {
                        Optional<PaymentTransaction> existingTx =
                                transactionRepository.findByCustomerIdAndIdempotencyKey(customerId, idempotencyKey);
                        if (existingTx.isPresent()) {
                            return new PreparedCharge(
                                    orderId, null, null, trustedAmount, null, null, existingTx.get());
                        }
                    }

                    Optional<Payment> lockedPayment = paymentRepository.findByOrderIdForUpdate(orderId);
                    if (lockedPayment.isPresent() && idempotencyKey != null) {
                        Optional<PaymentTransaction> committedTx = requiresNewTransactionTemplate.execute(
                                s -> transactionRepository.findByCustomerIdAndIdempotencyKey(customerId, idempotencyKey));
                        if (committedTx != null && committedTx.isPresent()) {
                            return new PreparedCharge(
                                    orderId, null, null, trustedAmount, null, null, committedTx.get());
                        }
                    }

                    Payment payment = lockedPayment.orElseGet(() -> {
                        Payment created = new Payment();
                        created.setPaymentReference(generatePaymentReference());
                        created.setOrderId(orderId);
                        created.setCustomerId(customerId);
                        created.setAmount(trustedAmount);
                        created.setCurrency(currency);
                        created.setRefundedAmount(BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP));
                        created.setPaymentMethod(paymentMethod);
                        created.setStatus(Payment.PaymentStatus.INITIATED);
                        created.setSimulated(paymentGateway.isSimulated());
                        created.setEventDispatchStatus(Payment.EventDispatchStatus.PENDING);
                        created.setClaimAcquired(false);
                        return paymentRepository.saveAndFlush(created);
                    });

                    validatePaymentTransitionForCharge(payment);

                    if (lockedPayment.isPresent()
                            && lockedPayment.get().getCurrency() != null
                            && !lockedPayment.get().getCurrency().isBlank()
                            && !currency.equalsIgnoreCase(lockedPayment.get().getCurrency().trim())) {
                        throw new PaymentStateException(
                                "Existing payment record currency (" + lockedPayment.get().getCurrency()
                                        + ") does not match requested currency (" + currency + ")",
                                "CURRENCY_MISMATCH");
                    }

                    String attemptRef = generateTransactionReference();
                    payment.setStatus(Payment.PaymentStatus.INITIATED);
                    payment.setAmount(trustedAmount);
                    payment.setCurrency(currency);
                    payment.setPaymentMethod(paymentMethod);
                    payment.setIdempotencyKey(idempotencyKey);
                    payment.setRequestHash(requestHash);
                    payment.setFailureReason(null);
                    payment.setEventDispatchStatus(Payment.EventDispatchStatus.PENDING);
                    payment.setActiveAttemptReference(attemptRef);
                    payment.setClaimAcquired(false);
                    payment.setSimulated(paymentGateway.isSimulated());
                    payment = paymentRepository.save(payment);

                    int attemptNumber = (int) transactionRepository.countByPaymentId(payment.getId()) + 1;
                    PaymentTransaction tx = new PaymentTransaction();
                    tx.setPayment(payment);
                    tx.setOrderId(orderId);
                    tx.setCustomerId(customerId);
                    tx.setTransactionReference(attemptRef);
                    tx.setTransactionType(PaymentTransaction.TransactionType.CHARGE);
                    tx.setAttemptNumber(attemptNumber);
                    tx.setAmount(trustedAmount);
                    tx.setCurrency(currency);
                    tx.setPaymentMethod(paymentMethod);
                    tx.setStatus(PaymentTransaction.TransactionStatus.INITIATED);
                    tx.setIdempotencyKey(idempotencyKey);
                    tx.setRequestHash(requestHash);
                    tx.setSimulated(paymentGateway.isSimulated());

                    tx = transactionRepository.saveAndFlush(tx);
                    return new PreparedCharge(orderId, tx.getId(), attemptRef, trustedAmount, null, null, null);
                });
            } catch (DataIntegrityViolationException | ConcurrencyFailureException ex) {
                if (idempotencyKey != null) {
                    Optional<PaymentTransaction> existingTx = requiresNewTransactionTemplate.execute(
                            s -> transactionRepository.findByCustomerIdAndIdempotencyKey(customerId, idempotencyKey));
                    if (existingTx != null && existingTx.isPresent()) {
                        return new PreparedCharge(
                                orderId, null, null, trustedAmount, null, null, existingTx.get());
                    }
                }
                if (ex instanceof ConcurrencyFailureException && attempt == 0) {
                    try {
                        Thread.sleep(40L);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                    }
                    continue;
                }
                throw new PaymentStateException(
                        "Concurrent payment request detected for order: " + orderId,
                        "CONCURRENT_PAYMENT_CONFLICT");
            }
        }
        throw new PaymentStateException(
                "Concurrent payment request detected for order: " + orderId,
                "CONCURRENT_PAYMENT_CONFLICT");
    }

    private void markClaimAcquisitionTimedOut(Long orderId, String attemptRef) {
        requiresNewTransactionTemplate.executeWithoutResult(status ->
                paymentRepository.findByOrderIdForUpdate(orderId).ifPresent(payment -> {
                    if (attemptRef.equals(payment.getActiveAttemptReference()) && !payment.isClaimAcquired()) {
                        payment.setStatus(Payment.PaymentStatus.PENDING);
                        paymentRepository.save(payment);
                    }
                }));
    }

    private void markClaimRejectedBeforeExecution(
            Long orderId,
            Long transactionId,
            String attemptRef,
            String reason) {
        requiresNewTransactionTemplate.executeWithoutResult(status -> {
            transactionRepository.findById(transactionId).ifPresent(tx -> {
                tx.setStatus(PaymentTransaction.TransactionStatus.FAILED);
                tx.setFailureReason(truncateReason(reason));
                transactionRepository.save(tx);
            });
            paymentRepository.findByOrderIdForUpdate(orderId).ifPresent(payment -> {
                if (attemptRef.equals(payment.getActiveAttemptReference()) && !payment.isClaimAcquired()) {
                    payment.setActiveAttemptReference(null);
                    payment.setStatus(Payment.PaymentStatus.INITIATED);
                    payment.setFailureReason(truncateReason(reason));
                    payment.setEventDispatchStatus(Payment.EventDispatchStatus.NOT_REQUIRED);
                    paymentRepository.save(payment);
                }
            });
        });
    }

    private void promoteAttemptToProcessing(Long orderId, Long transactionId, String attemptRef) {
        requiresNewTransactionTemplate.executeWithoutResult(status -> {
            Payment payment = paymentRepository.findByOrderIdForUpdate(orderId)
                    .orElseThrow(() -> new ResourceNotFoundException("Payment not found for order: " + orderId, "PAYMENT_NOT_FOUND"));
            payment.setClaimAcquired(true);
            payment.setActiveAttemptReference(attemptRef);
            payment.setStatus(Payment.PaymentStatus.PROCESSING);
            paymentRepository.save(payment);

            transactionRepository.findById(transactionId).ifPresent(tx -> {
                tx.setStatus(PaymentTransaction.TransactionStatus.PROCESSING);
                transactionRepository.save(tx);
            });
        });
    }

    private void propagateUnknownOutcomeBestEffort(
            Long orderId,
            Long customerId,
            String attemptRef,
            String reason) {
        try {
            orderClient.recordPaymentClaimOutcome(orderId, customerId, attemptRef, "UNKNOWN", reason);
        } catch (RuntimeException ex) {
            logger.warn("Could not immediately sync UNKNOWN claim outcome for orderId={}: {}", orderId, ex.getMessage());
        }
    }

    private FinalizedCharge finalizeChargeFailureBeforeExecution(Long orderId, Long transactionId, String reason) {
        return finalizeChargeOutcome(
                orderId,
                transactionId,
                new PaymentGateway.GatewayResponse(
                        PaymentGateway.GatewayStatus.FAILED,
                        null,
                        reason,
                        paymentGateway.isSimulated(),
                        paymentGateway.getProviderName()));
    }

    private FinalizedCharge finalizeChargeOutcome(
            Long orderId,
            Long transactionId,
            PaymentGateway.GatewayResponse gatewayResponse) {
        return requiresNewTransactionTemplate.execute(status -> {
            Payment payment = paymentRepository.findByOrderIdForUpdate(orderId)
                    .orElseThrow(() -> new ResourceNotFoundException("Payment not found for order: " + orderId, "PAYMENT_NOT_FOUND"));
            PaymentTransaction tx = transactionRepository.findById(transactionId)
                    .orElseThrow(() -> new ResourceNotFoundException("Transaction not found: " + transactionId, "TRANSACTION_NOT_FOUND"));

            LocalDateTime now = LocalDateTime.now();
            payment.setTransactionDate(now);
            payment.setGatewayTransactionId(gatewayResponse.gatewayReferenceId());
            payment.setActiveAttemptReference(tx.getTransactionReference());
            tx.setGatewayTransactionId(gatewayResponse.gatewayReferenceId());

            switch (gatewayResponse.status()) {
                case SUCCEEDED -> {
                    payment.setStatus(Payment.PaymentStatus.COMPLETED);
                    payment.setFailureReason(null);
                    payment.setLastEventId(UUID.randomUUID().toString());
                    payment.setEventDispatchStatus(Payment.EventDispatchStatus.PENDING);
                    payment.setEventError(null);
                    tx.setStatus(PaymentTransaction.TransactionStatus.SUCCEEDED);
                }
                case FAILED -> {
                    payment.setStatus(Payment.PaymentStatus.FAILED);
                    payment.setFailureReason(truncateReason(gatewayResponse.failureReason()));
                    payment.setLastEventId(UUID.randomUUID().toString());
                    payment.setEventDispatchStatus(Payment.EventDispatchStatus.PENDING);
                    payment.setEventError(null);
                    tx.setStatus(PaymentTransaction.TransactionStatus.FAILED);
                    tx.setFailureReason(truncateReason(gatewayResponse.failureReason()));
                }
                case UNKNOWN -> {
                    payment.setStatus(Payment.PaymentStatus.UNKNOWN);
                    payment.setFailureReason(truncateReason(gatewayResponse.failureReason()));
                    payment.setEventDispatchStatus(Payment.EventDispatchStatus.NOT_REQUIRED);
                    tx.setStatus(PaymentTransaction.TransactionStatus.UNKNOWN);
                    tx.setFailureReason(truncateReason(gatewayResponse.failureReason()));
                }
            }

            transactionRepository.save(tx);
            Payment savedPayment = paymentRepository.save(payment);
            Long outboxId = null;
            if (outboxService != null && (savedPayment.getStatus() == Payment.PaymentStatus.COMPLETED
                    || savedPayment.getStatus() == Payment.PaymentStatus.FAILED)) {
                PaymentOutboxEvent outbox = outboxService.enqueuePaymentOutcomeInCurrentTx(savedPayment);
                outboxId = outbox != null ? outbox.getId() : null;
            }
            return new FinalizedCharge(savedPayment, outboxId);
        });
    }

    private boolean dispatchOutboxSafely(Long outboxId, Payment payment) {
        if (outboxService != null && outboxId != null) {
            return outboxService.dispatchByOutboxIdSafely(outboxId);
        }
        return dispatchOutcomeEventSafely(payment);
    }

    private boolean retryOrDispatchExistingEvent(Payment payment) {
        if (outboxService != null) {
            try {
                outboxService.retryPaymentOutcomeEvent(payment);
                return true;
            } catch (RuntimeException ex) {
                return false;
            }
        }
        return dispatchOutcomeEventSafely(payment);
    }

    private boolean dispatchOutcomeEventSafely(Payment payment) {
        try {
            publishPaymentStatusEvent(payment);
            updateEventDispatchState(payment.getId(), Payment.EventDispatchStatus.SENT, null);
            return true;
        } catch (ServiceUnavailableException ex) {
            // Preserve the settled payment status; surface notification failure for retry.
            updateEventDispatchState(payment.getId(), Payment.EventDispatchStatus.FAILED, ex.getMessage());
            logger.error("Payment {} finalized as {} but Kafka dispatch failed: {}",
                    payment.getPaymentReference(), payment.getStatus(), ex.getMessage());
            return false;
        }
    }

    private void publishPaymentStatusEvent(Payment payment) {
        if (payment.getStatus() == Payment.PaymentStatus.COMPLETED) {
            eventProducer.publishPaymentCompletedEvent(payment);
        } else if (payment.getStatus() == Payment.PaymentStatus.FAILED) {
            eventProducer.publishPaymentFailedEvent(payment);
        }
    }

    private void updateEventDispatchState(
            Long paymentId,
            Payment.EventDispatchStatus dispatchStatus,
            String error) {
        try {
            requiresNewTransactionTemplate.executeWithoutResult(status ->
                    paymentRepository.findByIdForUpdate(paymentId).ifPresent(p -> {
                        p.setEventDispatchStatus(dispatchStatus);
                        p.setEventError(truncateReason(error));
                        paymentRepository.save(p);
                    }));
        } catch (Exception ex) {
            logger.error("Could not update event dispatch status for paymentId={}: {}", paymentId, ex.getMessage());
        }
    }

    private BigDecimal validateRefundAmount(BigDecimal rawAmount) {
        if (rawAmount == null) {
            return null;
        }
        if (rawAmount.stripTrailingZeros().scale() > 2) {
            throw new InvalidRequestException(
                    "Refund amount must not exceed 2 decimal places",
                    "INVALID_REFUND_AMOUNT");
        }
        BigDecimal scaled = rawAmount.setScale(2, RoundingMode.UNNECESSARY);
        if (scaled.compareTo(BigDecimal.ZERO) <= 0) {
            throw new InvalidRequestException("Refund amount must be positive", "INVALID_REFUND_AMOUNT");
        }
        return scaled;
    }

    private void validateRefundSimulatedOutcome(String simulatedOutcome) {
        if (simulatedOutcome == null || simulatedOutcome.isBlank()) {
            return;
        }
        String normalized = simulatedOutcome.trim().toUpperCase(Locale.ROOT);
        switch (normalized) {
            case "SUCCEED", "SUCCEEDED", "SUCCESS", "FAIL", "FAILED", "FAILURE" -> { }
            case "TIMEOUT", "UNKNOWN" -> throw new InvalidRequestException(
                    "TIMEOUT outcome is not supported for refunds",
                    "INVALID_SIMULATION_OUTCOME");
            default -> throw new InvalidRequestException(
                    "Unsupported simulatedOutcome value: " + simulatedOutcome,
                    "INVALID_SIMULATION_OUTCOME");
        }
    }

    private PreparedRefund claimRefundAttemptWithRetry(
            Long paymentId,
            BigDecimal requestedAmount,
            String reason,
            String idempotencyKey,
            String requestHash,
            String precheckOrderStatus,
            String precheckOrderCurrency) {
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                return claimRefundAttempt(
                        paymentId, requestedAmount, reason, idempotencyKey, requestHash, precheckOrderStatus, precheckOrderCurrency);
            } catch (ConcurrencyFailureException ex) {
                if (idempotencyKey != null) {
                    Optional<PaymentRefund> existing = requiresNewTransactionTemplate.execute(
                            s -> refundRepository.findByPaymentIdAndIdempotencyKey(paymentId, idempotencyKey));
                    if (existing != null && existing.isPresent()) {
                        return resolveExistingRefundReplay(existing.get(), requestHash);
                    }
                }
                if (attempt < 2) {
                    try {
                        Thread.sleep(40L * (attempt + 1));
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                    }
                    continue;
                }
                throw new PaymentStateException(
                        "Concurrent refund conflict for payment: " + paymentId,
                        "CONCURRENT_REFUND_CONFLICT");
            }
        }
        throw new PaymentStateException("Concurrent refund conflict for payment: " + paymentId, "CONCURRENT_REFUND_CONFLICT");
    }

    private PreparedRefund claimRefundAttempt(
            Long paymentId,
            BigDecimal requestedAmount,
            String reason,
            String idempotencyKey,
            String requestHash,
            String precheckOrderStatus,
            String precheckOrderCurrency) {
        try {
            return transactionTemplate.execute(status -> {
                Payment payment = paymentRepository.findByIdForUpdate(paymentId)
                        .orElseThrow(() -> new ResourceNotFoundException("Payment not found with id: " + paymentId, "PAYMENT_NOT_FOUND"));

                if (idempotencyKey != null) {
                    Optional<PaymentRefund> existing =
                            refundRepository.findByPaymentIdAndIdempotencyKey(paymentId, idempotencyKey);
                    if (existing.isPresent()) {
                        return resolveExistingRefundReplay(existing.get(), requestHash);
                    }
                    Optional<PaymentRefund> usedElsewhere =
                            refundRepository.findFirstByIdempotencyKey(idempotencyKey);
                    if (usedElsewhere.isPresent()
                            && usedElsewhere.get().getPayment() != null
                            && !paymentId.equals(usedElsewhere.get().getPayment().getId())) {
                        throw new PaymentStateException(
                                "Refund idempotency key has already been used for another payment",
                                "IDEMPOTENCY_CONFLICT");
                    }
                }

                if (payment.getFulfillmentFenceToken() != null && !payment.getFulfillmentFenceToken().isBlank()) {
                    throw new PaymentStateException(
                            "Order fulfillment transition is unresolved or in progress; reconcile fulfillment before issuing refund",
                            "CONCURRENT_FULFILLMENT_IN_PROGRESS");
                }

                String paymentCurrency = payment.getCurrency() != null
                        ? payment.getCurrency().trim().toUpperCase(Locale.ROOT)
                        : null;
                if (paymentCurrency == null || !SUPPORTED_LEDGER_CURRENCIES.contains(paymentCurrency)) {
                    throw new PaymentStateException(
                            "Unsupported payment currency for refund: " + payment.getCurrency(),
                            "UNSUPPORTED_CURRENCY");
                }
                if (precheckOrderCurrency != null && !precheckOrderCurrency.equals(paymentCurrency)) {
                    throw new PaymentStateException(
                            "Order currency (" + precheckOrderCurrency + ") does not match payment currency (" + paymentCurrency + ")",
                            "CURRENCY_MISMATCH");
                }

                if (refundRepository.existsByPaymentIdAndStatus(paymentId, PaymentRefund.RefundStatus.PENDING)) {
                    throw new PaymentStateException(
                            "A refund attempt is already pending for this payment",
                            "PAYMENT_NOT_REFUNDABLE");
                }

                if (payment.getStatus() != Payment.PaymentStatus.COMPLETED
                        && payment.getStatus() != Payment.PaymentStatus.PARTIALLY_REFUNDED
                        && payment.getStatus() != Payment.PaymentStatus.REFUND_FAILED) {
                    throw new PaymentStateException(
                            "Payment in status " + payment.getStatus() + " is not eligible for refund",
                            "PAYMENT_NOT_REFUNDABLE");
                }

                // Lock held on payment row while checking remaining balance to prevent concurrent over-refunds.
                BigDecimal refundable = payment.getRefundableBalance().setScale(2, RoundingMode.HALF_UP);
                if (refundable.compareTo(BigDecimal.ZERO) <= 0) {
                    throw new PaymentStateException("Payment has no remaining refundable balance", "ALREADY_FULLY_REFUNDED");
                }
                BigDecimal refundAmount = requestedAmount != null ? requestedAmount : refundable;
                if (refundAmount.compareTo(BigDecimal.ZERO) <= 0) {
                    throw new InvalidRequestException("Refund amount must be positive", "INVALID_REFUND_AMOUNT");
                }
                if (refundAmount.compareTo(refundable) > 0) {
                    throw new PaymentStateException(
                            "Requested refund amount (" + refundAmount + ") exceeds refundable balance (" + refundable + ")",
                            "REFUND_AMOUNT_EXCEEDS_BALANCE");
                }
                boolean precheckFulfilled = precheckOrderStatus != null && isFulfilledOrderStatusName(precheckOrderStatus);
                if (precheckFulfilled && !payment.isFulfillmentCommitted()) {
                    payment.setFulfillmentCommitted(true);
                }
                boolean isFullRefundResult = refundAmount.compareTo(refundable) >= 0;
                if (isFullRefundResult && (payment.isFulfillmentCommitted() || precheckFulfilled)) {
                    throw new PaymentStateException(
                            "Cannot issue a full refund after order fulfillment has started"
                                    + (precheckOrderStatus != null ? " (orderStatus=" + precheckOrderStatus + ")" : ""),
                            "FULFILLMENT_BLOCKS_FULL_REFUND");
                }

                Payment.PaymentStatus priorStatus = payment.getStatus();
                payment.setStatus(Payment.PaymentStatus.REFUND_PENDING);
                paymentRepository.save(payment);

                PaymentRefund refund = new PaymentRefund();
                refund.setRefundReference(generateRefundReference());
                refund.setPayment(payment);
                refund.setOrderId(payment.getOrderId());
                refund.setCustomerId(payment.getCustomerId());
                refund.setAmount(refundAmount);
                refund.setCurrency(payment.getCurrency());
                refund.setStatus(PaymentRefund.RefundStatus.PENDING);
                refund.setReason(reason);
                refund.setIdempotencyKey(idempotencyKey);
                refund.setRequestHash(requestHash);
                refund.setSimulated(payment.isSimulated());

                refund = refundRepository.saveAndFlush(refund);
                return new PreparedRefund(
                        refund.getId(),
                        refund.getRefundReference(),
                        payment.getOrderId(),
                        payment.getGatewayTransactionId(),
                        refundAmount,
                        payment.getCurrency(),
                        priorStatus,
                        null);
            });
        } catch (DataIntegrityViolationException ex) {
            if (idempotencyKey != null) {
                Optional<PaymentRefund> existing = requiresNewTransactionTemplate.execute(
                        s -> refundRepository.findByPaymentIdAndIdempotencyKey(paymentId, idempotencyKey));
                if (existing != null && existing.isPresent()) {
                    return resolveExistingRefundReplay(existing.get(), requestHash);
                }
                Optional<PaymentRefund> usedElsewhere = requiresNewTransactionTemplate.execute(
                        s -> refundRepository.findFirstByIdempotencyKey(idempotencyKey));
                if (usedElsewhere != null
                        && usedElsewhere.isPresent()
                        && usedElsewhere.get().getPayment() != null
                        && !paymentId.equals(usedElsewhere.get().getPayment().getId())) {
                    throw new PaymentStateException(
                            "Refund idempotency key has already been used for another payment",
                            "IDEMPOTENCY_CONFLICT");
                }
            }
            throw new PaymentStateException("Concurrent refund conflict for payment: " + paymentId, "CONCURRENT_REFUND_CONFLICT");
        }
    }

    private boolean isFulfilledOrderStatusName(String status) {
        return "PROCESSING".equals(status)
                || "SHIPPED".equals(status)
                || "OUT_FOR_DELIVERY".equals(status)
                || "DELIVERED".equals(status);
    }

    private PreparedRefund resolveExistingRefundReplay(PaymentRefund found, String requestHash) {
        if (found.getRequestHash() != null && !found.getRequestHash().equals(requestHash)) {
            throw new PaymentStateException(
                    "Refund idempotency key has already been used for a different refund request",
                    "IDEMPOTENCY_CONFLICT");
        }
        if (found.getStatus() == PaymentRefund.RefundStatus.PENDING) {
            throw new PaymentStateException(
                    "A refund attempt with this idempotency key is currently processing",
                    "REFUND_IN_PROGRESS");
        }
        return new PreparedRefund(null, null, null, null, null, null, null, mapRefundToDTO(found));
    }

    private RefundFinalizeResult finalizeRefundOutcome(
            Long paymentId,
            Long refundId,
            Payment.PaymentStatus priorPaymentStatus,
            PaymentGateway.GatewayResponse gatewayResponse) {
        return requiresNewTransactionTemplate.execute(status -> {
            Payment payment = paymentRepository.findByIdForUpdate(paymentId)
                    .orElseThrow(() -> new ResourceNotFoundException("Payment not found: " + paymentId, "PAYMENT_NOT_FOUND"));
            PaymentRefund refund = refundRepository.findById(refundId)
                    .orElseThrow(() -> new ResourceNotFoundException("Refund not found: " + refundId, "REFUND_NOT_FOUND"));

            refund.setGatewayRefundId(gatewayResponse.gatewayReferenceId());
            if (gatewayResponse.status() == PaymentGateway.GatewayStatus.SUCCEEDED) {
                refund.setStatus(PaymentRefund.RefundStatus.COMPLETED);
                refund.setFailureReason(null);

                BigDecimal updatedRefunded = payment.getRefundedAmount()
                        .add(refund.getAmount())
                        .setScale(2, RoundingMode.HALF_UP);
                payment.setRefundedAmount(updatedRefunded);
                payment.setStatus(updatedRefunded.compareTo(payment.getAmount()) >= 0
                        ? Payment.PaymentStatus.REFUNDED
                        : Payment.PaymentStatus.PARTIALLY_REFUNDED);

                PaymentTransaction tx = new PaymentTransaction();
                tx.setPayment(payment);
                tx.setOrderId(payment.getOrderId());
                tx.setCustomerId(payment.getCustomerId());
                tx.setTransactionReference(generateTransactionReference());
                tx.setGatewayTransactionId(gatewayResponse.gatewayReferenceId());
                tx.setTransactionType(PaymentTransaction.TransactionType.REFUND);
                tx.setAttemptNumber((int) transactionRepository.countByPaymentId(paymentId) + 1);
                tx.setAmount(refund.getAmount());
                tx.setCurrency(refund.getCurrency());
                tx.setPaymentMethod(payment.getPaymentMethod());
                tx.setStatus(PaymentTransaction.TransactionStatus.SUCCEEDED);
                tx.setSimulated(payment.isSimulated());
                transactionRepository.save(tx);
            } else {
                refund.setStatus(PaymentRefund.RefundStatus.FAILED);
                refund.setFailureReason(truncateReason(gatewayResponse.failureReason()));
                payment.setStatus(priorPaymentStatus == Payment.PaymentStatus.PARTIALLY_REFUNDED
                        ? Payment.PaymentStatus.PARTIALLY_REFUNDED
                        : Payment.PaymentStatus.REFUND_FAILED);
            }

            Payment savedPayment = paymentRepository.save(payment);
            PaymentRefund savedRefund = refundRepository.save(refund);
            Long outboxId = null;
            if (outboxService != null && savedRefund.getStatus() == PaymentRefund.RefundStatus.COMPLETED) {
                PaymentOutboxEvent outbox = outboxService.enqueueRefundCompletedInCurrentTx(savedPayment, savedRefund);
                outboxId = outbox != null ? outbox.getId() : null;
            }
            return new RefundFinalizeResult(savedPayment, savedRefund, outboxId);
        });
    }

    // ===================== Validation & Mapping Helpers =====================

    private String resolveEffectiveBearerToken(String explicitBearerToken) {
        if (explicitBearerToken != null && !explicitBearerToken.isBlank()) {
            return explicitBearerToken;
        }
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getCredentials() instanceof String token && !token.isBlank()) {
            return "Bearer " + token;
        }
        throw new AccessDeniedException("Missing caller authorization credentials for order ownership check");
    }

    private void validateOrderEligibility(
            OrderSummaryResponse order,
            Long authenticatedCustomerId,
            BigDecimal requestedAmount,
            String requestedCurrency) {
        if (!order.getCustomerId().equals(authenticatedCustomerId)) {
            throw new AccessDeniedException("You are not authorized to pay for this order");
        }
        if (order.getCurrency() != null && !order.getCurrency().isBlank()
                && !requestedCurrency.equalsIgnoreCase(order.getCurrency().trim())) {
            throw new PaymentStateException(
                    "Order currency (" + order.getCurrency() + ") does not match payment currency (" + requestedCurrency + ")",
                    "CURRENCY_MISMATCH");
        }
        if (order.getFinalAmount() == null || order.getFinalAmount().compareTo(BigDecimal.ZERO) <= 0) {
            throw new ServiceUnavailableException("Order service returned an invalid payable amount", "INVALID_ORDER_TOTAL");
        }
        BigDecimal trustedTotal = order.getFinalAmount().setScale(2, RoundingMode.HALF_UP);
        if (requestedAmount != null && requestedAmount.compareTo(trustedTotal) != 0) {
            throw new InvalidRequestException(
                    "Payment amount (" + requestedAmount + ") does not match trusted order total (" + trustedTotal + ")",
                    "AMOUNT_MISMATCH");
        }
        if ("CANCELLED".equalsIgnoreCase(order.getOrderStatus())) {
            throw new PaymentStateException("Cannot process payment for a cancelled order", "ORDER_CANCELLED");
        }
        if ("FAILED".equalsIgnoreCase(order.getOrderStatus())) {
            throw new PaymentStateException("Cannot process payment for a failed order", "ORDER_FAILED");
        }
        if ("COMPLETED".equalsIgnoreCase(order.getPaymentStatus())) {
            throw new PaymentStateException("Order has already been paid", "ORDER_ALREADY_PAID");
        }
        if ("FAILED".equalsIgnoreCase(order.getPaymentStatus())) {
            throw new PaymentStateException(
                    "Order payment has failed; start a new checkout order to pay again",
                    "ORDER_PAYMENT_FAILED");
        }
        if ("ACTIVE".equalsIgnoreCase(order.getPaymentClaimStatus())) {
            throw new PaymentStateException(
                    "Another payment attempt is already active for this order",
                    "PAYMENT_CLAIM_CONFLICT");
        }
        if ("UNKNOWN".equalsIgnoreCase(order.getPaymentClaimStatus())) {
            throw new PaymentStateException(
                    "Previous payment outcome is unknown; reconcile before retrying",
                    "PAYMENT_OUTCOME_UNKNOWN");
        }
        if (!"PENDING".equalsIgnoreCase(order.getOrderStatus())) {
            throw new PaymentStateException(
                    "Order is not eligible for payment in status: " + order.getOrderStatus(),
                    "ORDER_NOT_ELIGIBLE");
        }
        if (!"RESERVED".equalsIgnoreCase(order.getInventoryStatus())) {
            throw new PaymentStateException(
                    "Cannot initiate payment before inventory reservations complete (inventoryStatus="
                            + order.getInventoryStatus() + ")",
                    "INVENTORY_NOT_RESERVED");
        }
    }

    private void validatePaymentTransitionForCharge(Payment payment) {
        switch (payment.getStatus()) {
            case INITIATED -> {
                if (payment.isClaimAcquired() || payment.getActiveAttemptReference() != null) {
                    throw new PaymentStateException(
                            "A payment attempt is already in progress for this order",
                            "PAYMENT_IN_PROGRESS");
                }
            }
            case FAILED ->
                    throw new PaymentStateException(
                            "Payment attempt has already failed for this order; place a new order to pay again",
                            "PAYMENT_FAILED_TERMINAL");
            case COMPLETED, REFUND_PENDING, PARTIALLY_REFUNDED, REFUNDED, REFUND_FAILED ->
                    throw new PaymentStateException("Payment has already succeeded for this order", "ORDER_ALREADY_PAID");
            case PENDING, PROCESSING ->
                    throw new PaymentStateException("A payment attempt is already in progress for this order", "PAYMENT_IN_PROGRESS");
            case UNKNOWN ->
                    throw new PaymentStateException(
                            "Previous gateway outcome is unknown; reconcile before retrying",
                            "PAYMENT_OUTCOME_UNKNOWN");
        }
    }

    private void enforceSimulationPrivilege(String simulatedOutcome, AuthenticatedUser currentUser) {
        if (simulatedOutcome != null && !simulatedOutcome.isBlank() && !currentUser.isAdmin()) {
            throw new AccessDeniedException("Simulated gateway outcome overrides require ADMIN privileges");
        }
    }

    private void enforcePaymentOwnership(Payment payment, AuthenticatedUser currentUser) {
        if (!currentUser.isAdmin() && !payment.getCustomerId().equals(currentUser.getUserId())) {
            throw new AccessDeniedException("You are not authorized to access this payment");
        }
    }

    private Payment.PaymentMethod parsePaymentMethod(String rawMethod) {
        if (rawMethod == null || rawMethod.isBlank()) {
            throw new InvalidRequestException("Payment method is required", "INVALID_PAYMENT_METHOD");
        }
        try {
            return Payment.PaymentMethod.valueOf(rawMethod.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException ex) {
            throw new InvalidRequestException("Unsupported payment method: " + rawMethod, "INVALID_PAYMENT_METHOD");
        }
    }

    private Payment.PaymentStatus parsePaymentStatus(String rawStatus) {
        try {
            return Payment.PaymentStatus.valueOf(rawStatus.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException ex) {
            throw new InvalidRequestException("Invalid payment status filter: " + rawStatus, "INVALID_STATUS_FILTER");
        }
    }

    private String resolveExistingAttemptCurrency(String requestedCurrency, String existingCurrency) {
        if (requestedCurrency == null || requestedCurrency.isBlank()) {
            return (existingCurrency != null && !existingCurrency.isBlank())
                    ? existingCurrency.trim().toUpperCase(Locale.ROOT)
                    : defaultCurrency;
        }
        String normalized = requestedCurrency.trim().toUpperCase(Locale.ROOT);
        if (existingCurrency != null && existingCurrency.trim().equalsIgnoreCase(normalized)) {
            return existingCurrency.trim().toUpperCase(Locale.ROOT);
        }
        return resolveCurrency(normalized);
    }

    private String resolveCurrency(String requestedCurrency) {
        if (requestedCurrency == null || requestedCurrency.isBlank()) {
            return defaultCurrency;
        }
        String normalized = requestedCurrency.trim().toUpperCase(Locale.ROOT);
        if (!defaultCurrency.equals(normalized)) {
            throw new InvalidRequestException(
                    "Unsupported currency: " + normalized + ". Only " + defaultCurrency + " is supported",
                    "UNSUPPORTED_CURRENCY");
        }
        return normalized;
    }

    private String resolveIdempotencyKey(String headerKey, String bodyKey) {
        String h = (headerKey != null && !headerKey.isBlank()) ? headerKey.trim() : null;
        String b = (bodyKey != null && !bodyKey.isBlank()) ? bodyKey.trim() : null;
        if (h != null && b != null && !h.equals(b)) {
            throw new InvalidRequestException(
                    "Conflicting idempotency keys provided in header and body",
                    "CONFLICTING_IDEMPOTENCY_KEY");
        }
        String effective = h != null ? h : b;
        if (effective != null && effective.length() > 128) {
            throw new InvalidRequestException("Idempotency key must not exceed 128 characters", "INVALID_IDEMPOTENCY_KEY");
        }
        return effective;
    }

    private void validatePagination(int page, int size) {
        if (page < 0) {
            throw new InvalidRequestException("Page index must be 0 or greater", "INVALID_PAGINATION");
        }
        if (size < 1 || size > MAX_PAGE_SIZE) {
            throw new InvalidRequestException("Page size must be between 1 and " + MAX_PAGE_SIZE, "INVALID_PAGINATION");
        }
    }

    private String computeHash(String input) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 algorithm unavailable", ex);
        }
    }

    private String truncateReason(String reason) {
        if (reason == null) {
            return null;
        }
        return reason.length() <= MAX_REASON_LENGTH ? reason : reason.substring(0, MAX_REASON_LENGTH);
    }

    private String generatePaymentReference() {
        return "PAY-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase(Locale.ROOT);
    }

    private String generateTransactionReference() {
        return "TXN-" + UUID.randomUUID().toString().substring(0, 12).toUpperCase(Locale.ROOT);
    }

    private String generateRefundReference() {
        return "RFND-" + UUID.randomUUID().toString().substring(0, 12).toUpperCase(Locale.ROOT);
    }

    private PaymentDTO getPaymentDtoWithDetails(Long paymentId) {
        Payment payment = paymentRepository.findById(paymentId)
                .orElseThrow(() -> new ResourceNotFoundException("Payment not found with id: " + paymentId, "PAYMENT_NOT_FOUND"));
        return getPaymentDtoWithDetails(payment);
    }

    private PaymentDTO getPaymentDtoWithDetails(Payment payment) {
        List<PaymentTransaction> txs = transactionRepository.findByPaymentIdOrderByAttemptNumberAsc(payment.getId());
        List<PaymentRefund> refunds = refundRepository.findByPaymentIdOrderByCreatedAtDesc(payment.getId());
        return mapToDTO(payment, txs, refunds);
    }

    private Page<PaymentDTO> mapPagedPaymentsWithBatchDetails(Page<Payment> page) {
        if (page.isEmpty()) {
            return new PageImpl<>(List.of(), page.getPageable(), page.getTotalElements());
        }
        List<Long> paymentIds = page.getContent().stream().map(Payment::getId).toList();
        Map<Long, List<PaymentTransaction>> txMap = transactionRepository.findByPaymentIdInOrderByAttemptNumberAsc(paymentIds)
                .stream().collect(Collectors.groupingBy(tx -> tx.getPayment().getId()));
        Map<Long, List<PaymentRefund>> refundMap = refundRepository.findByPaymentIdInOrderByCreatedAtDesc(paymentIds)
                .stream().collect(Collectors.groupingBy(r -> r.getPayment().getId()));

        List<PaymentDTO> dtos = page.getContent().stream()
                .map(p -> mapToDTO(p, txMap.getOrDefault(p.getId(), List.of()), refundMap.getOrDefault(p.getId(), List.of())))
                .toList();
        return new PageImpl<>(dtos, page.getPageable(), page.getTotalElements());
    }

    private PaymentDTO mapToDTO(
            Payment payment,
            List<PaymentTransaction> transactions,
            List<PaymentRefund> refunds) {
        PaymentDTO dto = new PaymentDTO();
        dto.setId(payment.getId());
        dto.setPaymentReference(payment.getPaymentReference());
        dto.setOrderId(payment.getOrderId());
        dto.setCustomerId(payment.getCustomerId());
        dto.setAmount(payment.getAmount());
        dto.setCurrency(payment.getCurrency());
        dto.setRefundedAmount(payment.getRefundedAmount());
        dto.setRefundableBalance(payment.getRefundableBalance());
        dto.setPaymentMethod(payment.getPaymentMethod().name());
        dto.setStatus(payment.getStatus().name());
        dto.setGatewayTransactionId(payment.getGatewayTransactionId());
        dto.setSimulated(payment.isSimulated());
        dto.setProvider(paymentGateway.getProviderName());
        dto.setEventDispatchStatus(payment.getEventDispatchStatus() != null ? payment.getEventDispatchStatus().name() : null);
        dto.setEventError(payment.getEventError());
        dto.setTransactionDate(payment.getTransactionDate());
        dto.setFailureReason(payment.getFailureReason());
        dto.setCreatedAt(payment.getCreatedAt());
        dto.setTransactions(transactions.stream().map(this::mapTxToDTO).toList());
        dto.setRefunds(refunds.stream().map(this::mapRefundToDTO).toList());
        return dto;
    }

    private PaymentDTO.TransactionDTO mapTxToDTO(PaymentTransaction tx) {
        PaymentDTO.TransactionDTO dto = new PaymentDTO.TransactionDTO();
        dto.setId(tx.getId());
        dto.setTransactionReference(tx.getTransactionReference());
        dto.setGatewayTransactionId(tx.getGatewayTransactionId());
        dto.setTransactionType(tx.getTransactionType().name());
        dto.setAttemptNumber(tx.getAttemptNumber());
        dto.setAmount(tx.getAmount());
        dto.setCurrency(tx.getCurrency());
        dto.setPaymentMethod(tx.getPaymentMethod().name());
        dto.setStatus(tx.getStatus().name());
        dto.setSimulated(tx.isSimulated());
        dto.setFailureReason(tx.getFailureReason());
        dto.setCreatedAt(tx.getCreatedAt());
        return dto;
    }

    private PaymentDTO.RefundDTO mapRefundToDTO(PaymentRefund refund) {
        PaymentDTO.RefundDTO dto = new PaymentDTO.RefundDTO();
        dto.setId(refund.getId());
        dto.setRefundReference(refund.getRefundReference());
        dto.setPaymentId(refund.getPayment() != null ? refund.getPayment().getId() : null);
        dto.setOrderId(refund.getOrderId());
        dto.setAmount(refund.getAmount());
        dto.setCurrency(refund.getCurrency());
        dto.setStatus(refund.getStatus().name());
        dto.setReason(refund.getReason());
        dto.setGatewayRefundId(refund.getGatewayRefundId());
        dto.setSimulated(refund.isSimulated());
        dto.setFailureReason(refund.getFailureReason());
        dto.setCreatedAt(refund.getCreatedAt());
        return dto;
    }

    public record ProcessOutcome(PaymentDTO payment, boolean idempotentReplay, boolean eventDispatched) {}

    public record RefundOutcome(PaymentDTO.RefundDTO refund, boolean idempotentReplay) {}

    private record PreparedCharge(
            Long orderId,
            Long transactionId,
            String transactionReference,
            BigDecimal amount,
            ProcessOutcome replayOutcome,
            PreparedCharge resumedAttempt,
            PaymentTransaction deferredExistingTx) {}

    private record TxPollSnapshot(PaymentTransaction tx, boolean claimTimeoutPending) {}

    private record FinalizedCharge(Payment payment, Long outboxId) {}

    private record IdempotentLookupResult(ProcessOutcome replayOutcome, PreparedCharge resumableAttempt) {}

    private record PreparedRefund(
            Long refundId,
            String refundReference,
            Long orderId,
            String originalGatewayTransactionId,
            BigDecimal refundAmount,
            String currency,
            Payment.PaymentStatus priorPaymentStatus,
            PaymentDTO.RefundDTO replayDto) {}

    private record RefundFinalizeResult(Payment payment, PaymentRefund refund, Long outboxId) {}
}
