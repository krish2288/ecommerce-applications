package com.ecommerce.order.event;

import com.ecommerce.order.service.OrderService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.stereotype.Component;

/**
 * Consumes inventory reservation outcomes from {@code inventory-events} and reconciles
 * order coordination state. Offsets are acknowledged only after durable handling completes.
 */
@Component
public class InventoryEventConsumer {

    private static final Logger logger = LoggerFactory.getLogger(InventoryEventConsumer.class);

    private final OrderService orderService;
    private final ObjectMapper objectMapper;

    public InventoryEventConsumer(OrderService orderService, ObjectMapper objectMapper) {
        this.orderService = orderService;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(topics = "inventory-events", groupId = "order-service-group")
    public void handleInventoryEvent(String message, Acknowledgment acknowledgment) {
        JsonNode event;
        try {
            event = objectMapper.readTree(message);
        } catch (JsonProcessingException ex) {
            logger.warn("Discarding malformed JSON inventory event: {}", ex.getMessage());
            acknowledgment.acknowledge();
            return;
        }

        String eventType = textOrNull(event, "eventType");
        Long orderId = longOrNull(event, "orderId");
        Long productId = longOrNull(event, "productId");

        if (eventType == null || orderId == null || orderId <= 0 || productId == null || productId <= 0) {
            logger.warn("Discarding inventory event missing or invalid routing fields: eventType={}, orderId={}, productId={}",
                    eventType, orderId, productId);
            acknowledgment.acknowledge();
            return;
        }

        switch (eventType) {
            case "INVENTORY_RESERVED" -> {
                if (hasNonIntegerQuantity(event)) {
                    logger.warn("Discarding INVENTORY_RESERVED with non-integer quantity: orderId={}, productId={}",
                            orderId, productId);
                    acknowledgment.acknowledge();
                    return;
                }
                Integer quantity = intOrNull(event, "quantity");
                if (quantity != null && quantity <= 0) {
                    logger.warn("Discarding INVENTORY_RESERVED with non-positive quantity={}: orderId={}, productId={}",
                            quantity, orderId, productId);
                    acknowledgment.acknowledge();
                    return;
                }
                orderService.handleInventoryReserved(orderId, productId, quantity);
            }
            case "INVENTORY_FAILED" -> {
                String reason = textOrNull(event, "reason");
                orderService.handleInventoryFailed(orderId, productId, reason);
            }
            case "INVENTORY_RELEASED" -> {
                if (hasNonIntegerQuantity(event)) {
                    logger.warn("Discarding INVENTORY_RELEASED with non-integer quantity: orderId={}, productId={}",
                            orderId, productId);
                    acknowledgment.acknowledge();
                    return;
                }
                Integer releasedQuantity = intOrNull(event, "quantity");
                if (releasedQuantity != null && releasedQuantity < 0) {
                    logger.warn("Discarding INVENTORY_RELEASED with negative quantity={}: orderId={}, productId={}",
                            releasedQuantity, orderId, productId);
                    acknowledgment.acknowledge();
                    return;
                }
                orderService.handleInventoryReleased(orderId, productId, releasedQuantity);
            }
            case "INVENTORY_DEDUCTED" -> orderService.handleInventoryDeducted(orderId, productId);
            case "INVENTORY_DEDUCTION_FAILED" -> {
                String reason = textOrNull(event, "reason");
                orderService.handleInventoryDeductionFailed(orderId, productId, reason);
            }
            default -> logger.debug("Ignoring unsupported inventory eventType={}", eventType);
        }

        acknowledgment.acknowledge();
    }

    private boolean hasNonIntegerQuantity(JsonNode node) {
        JsonNode qtyNode = node.get("quantity");
        return qtyNode != null && !qtyNode.isNull() && !qtyNode.canConvertToInt();
    }

    private String textOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && !value.isNull() && value.isTextual()) ? value.asText() : null;
    }

    private Long longOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && value.canConvertToLong()) ? value.asLong() : null;
    }

    private Integer intOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && value.canConvertToInt()) ? value.asInt() : null;
    }
}
