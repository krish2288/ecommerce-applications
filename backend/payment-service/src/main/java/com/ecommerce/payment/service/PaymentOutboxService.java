package com.ecommerce.payment.service;

import com.ecommerce.payment.entity.Payment;
import com.ecommerce.payment.entity.PaymentOutboxEvent;
import com.ecommerce.payment.entity.PaymentRefund;
import com.ecommerce.payment.event.PaymentEventProducer;
import com.ecommerce.payment.repository.PaymentOutboxEventRepository;
import com.ecommerce.payment.repository.PaymentRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Persists payment outcome and refund events in the local payment database transaction and
 * dispatches them durably with stable event identifiers and bounded scheduled recovery.
 */
@Service
public class PaymentOutboxService {

    private static final Logger logger = LoggerFactory.getLogger(PaymentOutboxService.class);
    private static final int MAX_RETRIES = 12;
    private static final int MAX_ERROR_LENGTH = 500;

    private final PaymentOutboxEventRepository outboxRepository;
    private final PaymentRepository paymentRepository;
    private final PaymentEventProducer eventProducer;
    private final TransactionTemplate requiresNewTransactionTemplate;

    public PaymentOutboxService(
            PaymentOutboxEventRepository outboxRepository,
            PaymentRepository paymentRepository,
            PaymentEventProducer eventProducer,
            PlatformTransactionManager transactionManager) {
        this.outboxRepository = outboxRepository;
        this.paymentRepository = paymentRepository;
        this.eventProducer = eventProducer;
        this.requiresNewTransactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public PaymentOutboxEvent enqueuePaymentOutcomeInCurrentTx(Payment payment) {
        if (payment.getStatus() != Payment.PaymentStatus.COMPLETED
                && payment.getStatus() != Payment.PaymentStatus.FAILED) {
            return null;
        }
        String eventId = payment.getLastEventId() != null && !payment.getLastEventId().isBlank()
                ? payment.getLastEventId()
                : UUID.randomUUID().toString();
        payment.setLastEventId(eventId);

        String eventType = payment.getStatus() == Payment.PaymentStatus.COMPLETED
                ? "PAYMENT_COMPLETED"
                : "PAYMENT_FAILED";
        String payload = payment.getStatus() == Payment.PaymentStatus.COMPLETED
                ? eventProducer.serializeCompletedEvent(payment, eventId)
                : eventProducer.serializeFailedEvent(payment, eventId);

        PaymentOutboxEvent event = new PaymentOutboxEvent();
        event.setEventId(eventId);
        event.setAggregateId(payment.getId());
        event.setTopic(PaymentEventProducer.TOPIC);
        event.setPartitionKey(String.valueOf(payment.getOrderId()));
        event.setEventType(eventType);
        event.setPayloadJson(payload);
        event.setStatus(PaymentOutboxEvent.OutboxStatus.PENDING);
        event.setRetryCount(0);
        event.setNextRetryAt(LocalDateTime.now());
        return outboxRepository.save(event);
    }

    public PaymentOutboxEvent enqueueRefundCompletedInCurrentTx(Payment payment, PaymentRefund refund) {
        String eventId = UUID.randomUUID().toString();
        PaymentOutboxEvent event = new PaymentOutboxEvent();
        event.setEventId(eventId);
        event.setAggregateId(payment.getId());
        event.setTopic(PaymentEventProducer.TOPIC);
        event.setPartitionKey(String.valueOf(payment.getOrderId()));
        event.setEventType("PAYMENT_REFUNDED");
        event.setPayloadJson(eventProducer.serializeRefundedEvent(payment, refund, eventId));
        event.setStatus(PaymentOutboxEvent.OutboxStatus.PENDING);
        event.setRetryCount(0);
        event.setNextRetryAt(LocalDateTime.now());
        return outboxRepository.save(event);
    }

    public boolean dispatchByOutboxIdSafely(Long outboxId) {
        try {
            return dispatchByOutboxId(outboxId, false);
        } catch (RuntimeException ex) {
            return false;
        }
    }

    public void retryPaymentOutcomeEvent(Payment payment) {
        if (payment.getLastEventId() != null && !payment.getLastEventId().isBlank()) {
            PaymentOutboxEvent existing = outboxRepository.findByEventId(payment.getLastEventId()).orElse(null);
            if (existing != null) {
                dispatchByOutboxId(existing.getId(), true);
                return;
            }
        }
        // Fallback when no prior outbox row exists for an older payment record.
        if (payment.getStatus() == Payment.PaymentStatus.COMPLETED) {
            eventProducer.publishPaymentCompletedEvent(payment);
        } else if (payment.getStatus() == Payment.PaymentStatus.FAILED) {
            eventProducer.publishPaymentFailedEvent(payment);
        }
        markPaymentDispatchStatus(payment.getId(), Payment.EventDispatchStatus.SENT, null);
    }

    @Scheduled(fixedDelayString = "${app.outbox.retry-delay-ms:5000}")
    public void processPendingOutboxEvents() {
        List<PaymentOutboxEvent> due = outboxRepository.findTop50ByStatusInAndNextRetryAtLessThanEqualOrderByIdAsc(
                List.of(PaymentOutboxEvent.OutboxStatus.PENDING, PaymentOutboxEvent.OutboxStatus.FAILED),
                LocalDateTime.now());
        for (PaymentOutboxEvent event : due) {
            if (event.getRetryCount() >= MAX_RETRIES) {
                continue;
            }
            dispatchByOutboxIdSafely(event.getId());
        }
    }

    private boolean dispatchByOutboxId(Long outboxId, boolean rethrowFailure) {
        RuntimeException[] failureHolder = new RuntimeException[1];
        Boolean sent = requiresNewTransactionTemplate.execute(status -> {
            PaymentOutboxEvent event = outboxRepository.findByIdForUpdate(outboxId).orElse(null);
            if (event == null || event.getStatus() == PaymentOutboxEvent.OutboxStatus.SENT) {
                return Boolean.TRUE;
            }
            boolean syncsPaymentDispatch = "PAYMENT_COMPLETED".equals(event.getEventType())
                    || "PAYMENT_FAILED".equals(event.getEventType());
            try {
                eventProducer.publishRawEvent(
                        event.getTopic(),
                        event.getPartitionKey(),
                        event.getEventType(),
                        event.getPayloadJson());
                event.setStatus(PaymentOutboxEvent.OutboxStatus.SENT);
                event.setLastError(null);
                outboxRepository.save(event);
                if (syncsPaymentDispatch) {
                    syncPaymentDispatchStateInTx(event.getAggregateId(), Payment.EventDispatchStatus.SENT, null);
                }
                return Boolean.TRUE;
            } catch (RuntimeException ex) {
                int attempts = event.getRetryCount() + 1;
                event.setRetryCount(attempts);
                event.setStatus(PaymentOutboxEvent.OutboxStatus.FAILED);
                event.setLastError(truncate(ex.getMessage()));
                event.setNextRetryAt(LocalDateTime.now().plusSeconds(Math.min(60L, 2L * attempts)));
                outboxRepository.save(event);
                if (syncsPaymentDispatch) {
                    syncPaymentDispatchStateInTx(event.getAggregateId(), Payment.EventDispatchStatus.FAILED, ex.getMessage());
                }
                failureHolder[0] = ex;
                logger.warn("Payment outbox dispatch failed eventId={} type={} attempt={}: {}",
                        event.getEventId(), event.getEventType(), attempts, ex.getMessage());
                return Boolean.FALSE;
            }
        });
        if (Boolean.FALSE.equals(sent) && rethrowFailure && failureHolder[0] != null) {
            throw failureHolder[0];
        }
        return Boolean.TRUE.equals(sent);
    }

    private void markPaymentDispatchStatus(Long paymentId, Payment.EventDispatchStatus dispatchStatus, String error) {
        requiresNewTransactionTemplate.executeWithoutResult(status -> syncPaymentDispatchStateInTx(paymentId, dispatchStatus, error));
    }

    private void syncPaymentDispatchStateInTx(
            Long paymentId,
            Payment.EventDispatchStatus dispatchStatus,
            String error) {
        paymentRepository.findByIdForUpdate(paymentId).ifPresent(p -> {
            p.setEventDispatchStatus(dispatchStatus);
            p.setEventError(truncate(error));
            paymentRepository.save(p);
        });
    }

    private String truncate(String msg) {
        if (msg == null) {
            return null;
        }
        return msg.length() <= MAX_ERROR_LENGTH ? msg : msg.substring(0, MAX_ERROR_LENGTH);
    }
}
