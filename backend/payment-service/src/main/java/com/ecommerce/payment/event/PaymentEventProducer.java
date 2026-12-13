package com.ecommerce.payment.event;

import com.ecommerce.payment.entity.Payment;
import com.ecommerce.payment.entity.PaymentRefund;
import com.ecommerce.payment.exception.ServiceUnavailableException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * Publishes payment outcome events to the {@code payment-events} Kafka topic keyed by {@code orderId}.
 */
@Component
public class PaymentEventProducer {

    private static final Logger logger = LoggerFactory.getLogger(PaymentEventProducer.class);
    public static final String TOPIC = "payment-events";
    private static final long SEND_TIMEOUT_SECONDS = 5L;

    private final KafkaTemplate<String, String> kafkaTemplate;
    private final ObjectMapper objectMapper;

    public PaymentEventProducer(KafkaTemplate<String, String> kafkaTemplate, ObjectMapper objectMapper) {
        this.kafkaTemplate = kafkaTemplate;
        this.objectMapper = objectMapper;
    }

    public void publishPaymentCompletedEvent(Payment payment) {
        sendBlocking(payment.getOrderId(), "PAYMENT_COMPLETED",
                buildCompletedPayloadMap(payment, resolveEventId(payment.getLastEventId())));
    }

    public void publishPaymentFailedEvent(Payment payment) {
        sendBlocking(payment.getOrderId(), "PAYMENT_FAILED",
                buildFailedPayloadMap(payment, resolveEventId(payment.getLastEventId())));
    }

    public void publishPaymentRefundedEvent(Payment payment, PaymentRefund refund) {
        sendBlocking(payment.getOrderId(), "PAYMENT_REFUNDED",
                buildRefundedPayloadMap(payment, refund, UUID.randomUUID().toString()));
    }

    public String serializeCompletedEvent(Payment payment, String eventId) {
        return toJson(buildCompletedPayloadMap(payment, resolveEventId(eventId)));
    }

    public String serializeFailedEvent(Payment payment, String eventId) {
        return toJson(buildFailedPayloadMap(payment, resolveEventId(eventId)));
    }

    public String serializeRefundedEvent(Payment payment, PaymentRefund refund, String eventId) {
        return toJson(buildRefundedPayloadMap(payment, refund, resolveEventId(eventId)));
    }

    public void publishRawEvent(String topic, String partitionKey, String eventType, String payloadJson) {
        if (kafkaTemplate == null) {
            throw new ServiceUnavailableException("Kafka producer is not configured", "EVENT_PUBLISH_FAILED");
        }
        try {
            kafkaTemplate.send(topic, partitionKey, payloadJson)
                    .get(SEND_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            logger.info("Published {} event for key={}", eventType, partitionKey);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            logger.error("Interrupted while publishing {} event for key={}", eventType, partitionKey, ex);
            throw new ServiceUnavailableException(
                    "Interrupted while publishing payment event", "EVENT_PUBLISH_FAILED", ex);
        } catch (Exception ex) {
            logger.error("Failed to publish {} event for key={}: {}", eventType, partitionKey, ex.getMessage());
            throw new ServiceUnavailableException(
                    "Unable to publish payment event to message broker", "EVENT_PUBLISH_FAILED", ex);
        }
    }

    private Map<String, Object> buildCompletedPayloadMap(Payment payment, String eventId) {
        Map<String, Object> event = new HashMap<>();
        event.put("eventId", eventId);
        event.put("eventType", "PAYMENT_COMPLETED");
        event.put("timestamp", Instant.now().toString());
        event.put("orderId", payment.getOrderId());
        event.put("customerId", payment.getCustomerId());
        event.put("paymentReference", payment.getPaymentReference());
        if (payment.getActiveAttemptReference() != null) {
            event.put("attemptId", payment.getActiveAttemptReference());
        }
        event.put("amount", payment.getAmount());
        event.put("currency", payment.getCurrency());
        event.put("paymentStatus", payment.getStatus().name());
        return event;
    }

    private Map<String, Object> buildFailedPayloadMap(Payment payment, String eventId) {
        Map<String, Object> event = new HashMap<>();
        event.put("eventId", eventId);
        event.put("eventType", "PAYMENT_FAILED");
        event.put("timestamp", Instant.now().toString());
        event.put("orderId", payment.getOrderId());
        event.put("customerId", payment.getCustomerId());
        event.put("paymentReference", payment.getPaymentReference());
        if (payment.getActiveAttemptReference() != null) {
            event.put("attemptId", payment.getActiveAttemptReference());
        }
        event.put("failureReason", payment.getFailureReason());
        event.put("paymentStatus", payment.getStatus().name());
        return event;
    }

    private Map<String, Object> buildRefundedPayloadMap(Payment payment, PaymentRefund refund, String eventId) {
        Map<String, Object> event = new HashMap<>();
        event.put("eventId", eventId);
        event.put("eventType", "PAYMENT_REFUNDED");
        event.put("timestamp", Instant.now().toString());
        event.put("orderId", payment.getOrderId());
        event.put("customerId", payment.getCustomerId());
        event.put("paymentReference", payment.getPaymentReference());
        event.put("refundReference", refund.getRefundReference());
        event.put("refundAmount", refund.getAmount());
        event.put("currency", refund.getCurrency());
        event.put("paymentStatus", payment.getStatus().name());
        return event;
    }

    private String resolveEventId(String storedEventId) {
        return (storedEventId != null && !storedEventId.isBlank()) ? storedEventId : UUID.randomUUID().toString();
    }

    private String toJson(Map<String, Object> event) {
        try {
            return objectMapper.writeValueAsString(event);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Failed to serialize payment outbox payload", ex);
        }
    }

    private void sendBlocking(Long orderId, String eventType, Map<String, Object> event) {
        publishRawEvent(TOPIC, String.valueOf(orderId), eventType, toJson(event));
    }
}
