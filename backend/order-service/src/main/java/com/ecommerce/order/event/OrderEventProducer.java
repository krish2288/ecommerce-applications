package com.ecommerce.order.event;

import com.ecommerce.order.entity.Order;
import com.ecommerce.order.entity.OrderItem;
import com.ecommerce.order.exception.ServiceUnavailableException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * Publishes order lifecycle and inventory coordination events to {@code order-events}.
 */
@Component
public class OrderEventProducer {

    private static final Logger logger = LoggerFactory.getLogger(OrderEventProducer.class);
    public static final String TOPIC = "order-events";
    private static final long SEND_TIMEOUT_SECONDS = 5L;

    private final KafkaTemplate<String, String> kafkaTemplate;
    private final ObjectMapper objectMapper;

    public OrderEventProducer(KafkaTemplate<String, String> kafkaTemplate, ObjectMapper objectMapper) {
        this.kafkaTemplate = kafkaTemplate;
        this.objectMapper = objectMapper;
    }

    public void publishOrderCreated(Order order) {
        for (OrderItem item : order.getItems()) {
            Map<String, Object> event = buildOrderCreatedPayloadMap(order, item, UUID.randomUUID().toString());
            sendBlocking(order.getId(), "ORDER_CREATED", event);
        }
    }

    public void publishOrderCancelled(
            Long orderId,
            String orderNumber,
            Long customerId,
            Long productId,
            Integer quantity) {
        Map<String, Object> event = buildOrderCancelledPayloadMap(
                orderId, orderNumber, customerId, productId, quantity, UUID.randomUUID().toString());
        sendBlocking(orderId, "ORDER_CANCELLED", event);
    }

    public void publishOrderStatusEvent(Order order, String eventType) {
        Map<String, Object> event = buildOrderStatusPayloadMap(order, eventType, UUID.randomUUID().toString(), null);
        sendBlocking(order.getId(), eventType, event);
    }

    public String serializeOrderCancelled(
            Long orderId,
            String orderNumber,
            Long customerId,
            Long productId,
            Integer quantity,
            String eventId) {
        return toJson(buildOrderCancelledPayloadMap(orderId, orderNumber, customerId, productId, quantity, eventId));
    }

    public String serializeOrderConfirmed(Order order, String eventId, String paymentReference) {
        Map<String, Object> event = buildOrderStatusPayloadMap(order, "ORDER_CONFIRMED", eventId, paymentReference);
        List<Map<String, Object>> items = order.getItems().stream()
                .map(item -> {
                    Map<String, Object> entry = new HashMap<>();
                    entry.put("productId", item.getProductId());
                    entry.put("quantity", item.getQuantity());
                    return entry;
                })
                .toList();
        event.put("items", items);
        return toJson(event);
    }

    public String serializeOrderStatusEvent(Order order, String eventType, String eventId) {
        return toJson(buildOrderStatusPayloadMap(order, eventType, eventId, null));
    }

    public void publishRawEvent(String topic, String partitionKey, String eventType, String payloadJson) {
        try {
            kafkaTemplate.send(topic, partitionKey, payloadJson)
                    .get(SEND_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            logger.info("Published {} event for key={}", eventType, partitionKey);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            logger.error("Interrupted while publishing {} event for key={}", eventType, partitionKey, ex);
            throw new ServiceUnavailableException(
                    "Interrupted while dispatching order event", "EVENT_PUBLISH_FAILED", ex);
        } catch (Exception ex) {
            logger.error("Failed to publish {} event for key={}: {}", eventType, partitionKey, ex.getMessage());
            throw new ServiceUnavailableException(
                    "Unable to publish order event to message broker", "EVENT_PUBLISH_FAILED", ex);
        }
    }

    private Map<String, Object> buildOrderCreatedPayloadMap(Order order, OrderItem item, String eventId) {
        Map<String, Object> event = new HashMap<>();
        event.put("eventId", eventId);
        event.put("eventType", "ORDER_CREATED");
        event.put("timestamp", Instant.now().toString());
        event.put("orderId", order.getId());
        event.put("orderNumber", order.getOrderNumber());
        event.put("customerId", order.getCustomerId());
        event.put("productId", item.getProductId());
        event.put("quantity", item.getQuantity());
        event.put("finalAmount", order.getFinalAmount());
        event.put("currency", order.getCurrency() != null ? order.getCurrency() : "INR");
        return event;
    }

    private Map<String, Object> buildOrderCancelledPayloadMap(
            Long orderId,
            String orderNumber,
            Long customerId,
            Long productId,
            Integer quantity,
            String eventId) {
        Map<String, Object> event = new HashMap<>();
        event.put("eventId", eventId);
        event.put("eventType", "ORDER_CANCELLED");
        event.put("timestamp", Instant.now().toString());
        event.put("orderId", orderId);
        event.put("orderNumber", orderNumber);
        event.put("customerId", customerId);
        event.put("productId", productId);
        event.put("quantity", quantity);
        return event;
    }

    private Map<String, Object> buildOrderStatusPayloadMap(
            Order order,
            String eventType,
            String eventId,
            String paymentReference) {
        Map<String, Object> event = new HashMap<>();
        event.put("eventId", eventId);
        event.put("eventType", eventType);
        event.put("timestamp", Instant.now().toString());
        event.put("orderId", order.getId());
        event.put("orderNumber", order.getOrderNumber());
        event.put("customerId", order.getCustomerId());
        event.put("orderStatus", order.getOrderStatus().name());
        event.put("paymentStatus", order.getPaymentStatus().name());
        event.put("finalAmount", order.getFinalAmount());
        event.put("currency", order.getCurrency() != null ? order.getCurrency() : "INR");
        if (paymentReference != null) {
            event.put("paymentReference", paymentReference);
        }
        return event;
    }

    private String toJson(Map<String, Object> event) {
        try {
            return objectMapper.writeValueAsString(event);
        } catch (JacksonException ex) {
            throw new IllegalStateException("Failed to serialize order outbox payload", ex);
        }
    }

    private void sendBlocking(Long orderId, String eventType, Map<String, Object> event) {
        publishRawEvent(TOPIC, String.valueOf(orderId), eventType, toJson(event));
    }
}
