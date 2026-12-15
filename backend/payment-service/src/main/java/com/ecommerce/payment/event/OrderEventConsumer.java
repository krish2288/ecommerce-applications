package com.ecommerce.payment.event;

import com.ecommerce.payment.service.PaymentService;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.stereotype.Component;

/**
 * Observes {@code order-events} for correlation visibility without initiating automatic charges
 * on per-item {@code ORDER_CREATED} messages or automatic refunds on item-level {@code ORDER_CANCELLED}
 * compensation messages.
 */
@Component
public class OrderEventConsumer {

    private static final Logger logger = LoggerFactory.getLogger(OrderEventConsumer.class);

    private final PaymentService paymentService;
    private final ObjectMapper objectMapper;

    public OrderEventConsumer(PaymentService paymentService, ObjectMapper objectMapper) {
        this.paymentService = paymentService;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(topics = "order-events", groupId = "payment-service-group")
    public void handleOrderEvent(String message, Acknowledgment acknowledgment) {
        JsonNode event;
        try {
            event = objectMapper.readTree(message);
        } catch (JacksonException ex) {
            logger.warn("Discarding malformed JSON order event: {}", ex.getMessage());
            acknowledgment.acknowledge();
            return;
        }

        String eventType = textOrNull(event, "eventType");
        Long orderId = longOrNull(event, "orderId");

        if (eventType == null || orderId == null) {
            logger.warn("Discarding order event missing eventType or orderId: eventType={}, orderId={}",
                    eventType, orderId);
            acknowledgment.acknowledge();
            return;
        }

        // ORDER_CREATED is emitted per item for inventory reservation; payment must still be initiated explicitly.
        // ORDER_CANCELLED is also emitted per item; refunds require explicit reconciliation rather than item triggers.
        switch (eventType) {
            case "ORDER_CREATED" -> logger.debug("Observed ORDER_CREATED for orderId={} (awaiting customer checkout payment)", orderId);
            case "ORDER_CANCELLED" -> paymentService.observeOrderCancelled(orderId);
            case "ORDER_CONFIRMED" -> logger.debug("Observed ORDER_CONFIRMED for orderId={}", orderId);
            default -> logger.debug("Ignoring unsupported order eventType={} for orderId={}", eventType, orderId);
        }

        acknowledgment.acknowledge();
    }

    private String textOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && !value.isNull() && value.isTextual()) ? value.asString() : null;
    }

    private Long longOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && value.canConvertToLong()) ? value.asLong() : null;
    }
}
