package com.ecommerce.inventory.event;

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
 * Publishes inventory lifecycle events to the {@code inventory-events} Kafka topic.
 */
@Component
public class InventoryEventProducer {

    private static final Logger logger = LoggerFactory.getLogger(InventoryEventProducer.class);
    public static final String TOPIC = "inventory-events";
    private static final long SEND_TIMEOUT_SECONDS = 5L;

    private final KafkaTemplate<String, String> kafkaTemplate;
    private final ObjectMapper objectMapper;

    public InventoryEventProducer(KafkaTemplate<String, String> kafkaTemplate, ObjectMapper objectMapper) {
        this.kafkaTemplate = kafkaTemplate;
        this.objectMapper = objectMapper;
    }

    public void publishInventoryReservedEvent(Long orderId, Long productId, Integer quantity, Long customerId) {
        Map<String, Object> event = baseEvent("INVENTORY_RESERVED", UUID.randomUUID().toString(), orderId, productId, quantity);
        event.put("customerId", customerId);
        publish(orderId, event);
    }

    public void publishInventoryFailedEvent(
            Long orderId, Long productId, Integer quantity, Long customerId, String reason) {
        Map<String, Object> event = baseEvent("INVENTORY_FAILED", UUID.randomUUID().toString(), orderId, productId, quantity);
        if (customerId != null) {
            event.put("customerId", customerId);
        }
        event.put("reason", reason);
        publish(orderId, event);
    }

    public void publishInventoryReleasedEvent(Long orderId, Long productId, Integer quantity) {
        Map<String, Object> event = baseEvent("INVENTORY_RELEASED", UUID.randomUUID().toString(), orderId, productId, quantity);
        publish(orderId, event);
    }

    public void publishInventoryDeductedEvent(Long orderId, Long productId, Integer quantity) {
        Map<String, Object> event = baseEvent("INVENTORY_DEDUCTED", UUID.randomUUID().toString(), orderId, productId, quantity);
        publish(orderId, event);
    }

    public void publishInventoryDeductionFailedEvent(
            Long orderId, Long productId, Integer quantity, String reason) {
        Map<String, Object> event = baseEvent(
                "INVENTORY_DEDUCTION_FAILED", UUID.randomUUID().toString(), orderId, productId, quantity);
        event.put("reason", reason);
        publish(orderId, event);
    }

    public String serializeEvent(
            String eventType,
            String eventId,
            Long orderId,
            Long productId,
            Integer quantity,
            Long customerId,
            String reason) {
        Map<String, Object> event = baseEvent(eventType, eventId, orderId, productId, quantity);
        if (customerId != null) {
            event.put("customerId", customerId);
        }
        if (reason != null) {
            event.put("reason", reason);
        }
        try {
            return objectMapper.writeValueAsString(event);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Failed to serialize inventory outbox event", ex);
        }
    }

    public void publishRawEventOrThrow(String topic, String partitionKey, String eventType, String payloadJson) {
        try {
            kafkaTemplate.send(topic, partitionKey, payloadJson).get(SEND_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            logger.info("Published {} event for key={}", eventType, partitionKey);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while publishing " + eventType, ex);
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to publish " + eventType + ": " + ex.getMessage(), ex);
        }
    }

    private Map<String, Object> baseEvent(
            String eventType, String eventId, Long orderId, Long productId, Integer quantity) {
        Map<String, Object> event = new HashMap<>();
        event.put("eventId", eventId);
        event.put("eventType", eventType);
        event.put("timestamp", Instant.now().toString());
        event.put("orderId", orderId);
        event.put("productId", productId);
        event.put("quantity", quantity);
        return event;
    }

    private void publish(Long orderId, Map<String, Object> event) {
        String eventType = String.valueOf(event.get("eventType"));
        try {
            String payload = objectMapper.writeValueAsString(event);
            kafkaTemplate.send(TOPIC, String.valueOf(orderId), payload).get(SEND_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            logger.info("Published {} event for orderId={}", eventType, orderId);
        } catch (Exception ex) {
            logger.error("Failed to publish {} event for orderId={}: {}", eventType, orderId, ex.getMessage());
        }
    }
}
