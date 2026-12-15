package com.ecommerce.notification.event;

import com.ecommerce.notification.entity.Notification;
import com.ecommerce.notification.service.NotificationService;
import com.ecommerce.notification.template.NotificationTemplateRenderer;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.kafka.support.KafkaHeaders;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.messaging.handler.annotation.Payload;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;

/**
 * Consumes domain events across {@code order-events}, {@code payment-events}, and
 * {@code inventory-events} under an independent consumer group.
 *
 * <p>Offsets are acknowledged only after durable deduplication and notification storage commit.
 * Item-level {@code ORDER_CANCELLED} compensation events are intentionally not surfaced as
 * full-order cancellation alerts unless emitted without a product line identifier.</p>
 */
@Component
public class NotificationEventConsumer {

    private static final Logger logger = LoggerFactory.getLogger(NotificationEventConsumer.class);

    private final NotificationService notificationService;
    private final NotificationTemplateRenderer renderer;
    private final ObjectMapper objectMapper;

    public NotificationEventConsumer(
            NotificationService notificationService,
            NotificationTemplateRenderer renderer,
            ObjectMapper objectMapper) {
        this.notificationService = notificationService;
        this.renderer = renderer;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(
            topics = {"order-events", "payment-events", "inventory-events"},
            groupId = "notification-service-group")
    public void handleEvent(
            @Payload String message,
            @Header(KafkaHeaders.RECEIVED_TOPIC) String topic,
            Acknowledgment acknowledgment) {

        JsonNode event;
        try {
            event = objectMapper.readTree(message);
        } catch (JacksonException ex) {
            logger.warn("Discarding malformed JSON event from topic={}: {}", topic, ex.getMessage());
            acknowledgment.acknowledge();
            return;
        }

        String eventType = textOrNull(event, "eventType");
        String eventId = textOrNull(event, "eventId");
        Long orderId = longOrNull(event, "orderId");
        Long customerId = longOrNull(event, "customerId");

        if (eventType == null) {
            logger.warn("Discarding event missing eventType from topic={}", topic);
            acknowledgment.acknowledge();
            return;
        }

        switch (eventType) {
            case "ORDER_CREATED" -> {
                if (requireCustomerAndOrder(eventType, customerId, orderId)) {
                    String orderNumber = textOrNull(event, "orderNumber");
                    // Multi-item orders emit one ORDER_CREATED per item; deduplicate at order level.
                    notificationService.recordAndDeliverEvent(
                            eventId, topic, eventType, customerId, orderId,
                            "ORDER_CREATED:order:" + orderId,
                            Notification.NotificationType.ORDER_CREATED,
                            renderer.renderOrderPlaced(orderId, orderNumber));
                }
            }
            case "ORDER_CONFIRMED", "ORDER_PROCESSING", "ORDER_SHIPPED",
                 "ORDER_OUT_FOR_DELIVERY", "ORDER_DELIVERED", "ORDER_FAILED" -> {
                if (requireCustomerAndOrder(eventType, customerId, orderId)) {
                    String orderNumber = textOrNull(event, "orderNumber");
                    Notification.NotificationType type = Notification.NotificationType.valueOf(eventType);
                    notificationService.recordAndDeliverEvent(
                            eventId, topic, eventType, customerId, orderId,
                            eventType + ":order:" + orderId,
                            type,
                            renderer.renderOrderStatusUpdate(type, orderId, orderNumber));
                }
            }
            case "ORDER_CANCELLED" -> {
                Long productId = longOrNull(event, "productId");
                if (productId != null) {
                    // Per-item ORDER_CANCELLED can represent inventory compensation after payment/stock failure.
                    logger.info("Skipping customer alert for item-level ORDER_CANCELLED (orderId={}, productId={})",
                            orderId, productId);
                    notificationService.recordObservedEventWithoutNotification(eventId, topic, eventType, orderId);
                } else if (requireCustomerAndOrder(eventType, customerId, orderId)) {
                    String orderNumber = textOrNull(event, "orderNumber");
                    notificationService.recordAndDeliverEvent(
                            eventId, topic, eventType, customerId, orderId,
                            "ORDER_CANCELLED:order:" + orderId,
                            Notification.NotificationType.ORDER_CANCELLED,
                            renderer.renderOrderStatusUpdate(
                                    Notification.NotificationType.ORDER_CANCELLED, orderId, orderNumber));
                }
            }
            case "PAYMENT_COMPLETED" -> {
                if (requireCustomerAndOrder(eventType, customerId, orderId)) {
                    String payRef = textOrNull(event, "paymentReference");
                    BigDecimal amount = decimalOrNull(event, "amount");
                    String currency = textOrNull(event, "currency");
                    notificationService.recordAndDeliverEvent(
                            eventId, topic, eventType, customerId, orderId,
                            "PAYMENT_SUCCESS:order:" + orderId,
                            Notification.NotificationType.PAYMENT_SUCCESS,
                            renderer.renderPaymentSuccess(orderId, payRef, amount, currency));
                }
            }
            case "PAYMENT_FAILED" -> {
                if (requireCustomerAndOrder(eventType, customerId, orderId)) {
                    String payRef = textOrNull(event, "paymentReference");
                    String reason = textOrNull(event, "failureReason");
                    String attemptKey = payRef != null ? payRef : (eventId != null ? eventId : String.valueOf(orderId));
                    notificationService.recordAndDeliverEvent(
                            eventId, topic, eventType, customerId, orderId,
                            "PAYMENT_FAILED:order:" + orderId + ":ref:" + attemptKey,
                            Notification.NotificationType.PAYMENT_FAILED,
                            renderer.renderPaymentFailed(orderId, payRef, reason));
                }
            }
            case "PAYMENT_REFUNDED" -> {
                if (requireCustomerAndOrder(eventType, customerId, orderId)) {
                    String refundRef = textOrNull(event, "refundReference");
                    BigDecimal refundAmount = decimalOrNull(event, "refundAmount");
                    if (refundAmount == null) {
                        refundAmount = decimalOrNull(event, "amount");
                    }
                    String currency = textOrNull(event, "currency");
                    String refundKey = refundRef != null ? refundRef : (eventId != null ? eventId : String.valueOf(orderId));
                    notificationService.recordAndDeliverEvent(
                            eventId, topic, eventType, customerId, orderId,
                            "PAYMENT_REFUNDED:order:" + orderId + ":refund:" + refundKey,
                            Notification.NotificationType.PAYMENT_REFUNDED,
                            renderer.renderPaymentRefunded(orderId, refundRef, refundAmount, currency));
                }
            }
            case "INVENTORY_FAILED" -> {
                if (requireCustomerAndOrder(eventType, customerId, orderId)) {
                    String reason = textOrNull(event, "reason");
                    notificationService.recordAndDeliverEvent(
                            eventId, topic, eventType, customerId, orderId,
                            "INVENTORY_UNAVAILABLE:order:" + orderId,
                            Notification.NotificationType.INVENTORY_UNAVAILABLE,
                            renderer.renderInventoryUnavailable(orderId, reason));
                } else {
                    notificationService.recordObservedEventWithoutNotification(eventId, topic, eventType, orderId);
                }
            }
            case "INVENTORY_RESERVED", "INVENTORY_RELEASED", "INVENTORY_DEDUCTED" -> {
                logger.debug("Observed internal inventory event {} for orderId={}", eventType, orderId);
                notificationService.recordObservedEventWithoutNotification(eventId, topic, eventType, orderId);
            }
            default -> logger.debug("Ignoring unsupported eventType={} from topic={}", eventType, topic);
        }

        // Acknowledge only after DB persistence and deduplication finish without exceptions.
        acknowledgment.acknowledge();
    }

    private boolean requireCustomerAndOrder(String eventType, Long customerId, Long orderId) {
        if (customerId == null || orderId == null) {
            logger.warn("Skipping {} notification due to missing customerId={} or orderId={}",
                    eventType, customerId, orderId);
            return false;
        }
        return true;
    }

    private String textOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && !value.isNull() && value.isTextual() && !value.asString().isBlank())
                ? value.asString().trim()
                : null;
    }

    private Long longOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && value.canConvertToLong()) ? value.asLong() : null;
    }

    private BigDecimal decimalOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) {
            return null;
        }
        if (value.isNumber()) {
            return value.decimalValue();
        }
        if (value.isTextual()) {
            try {
                return new BigDecimal(value.asString().trim());
            } catch (NumberFormatException ex) {
                return null;
            }
        }
        return null;
    }
}
