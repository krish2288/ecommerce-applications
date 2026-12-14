package com.ecommerce.inventory.event;

import com.ecommerce.inventory.entity.InventoryOutboxEvent;
import com.ecommerce.inventory.entity.InventoryReservation;
import com.ecommerce.inventory.exception.InsufficientInventoryException;
import com.ecommerce.inventory.exception.InvalidRequestException;
import com.ecommerce.inventory.exception.InvalidReservationStateException;
import com.ecommerce.inventory.exception.ResourceNotFoundException;
import com.ecommerce.inventory.service.InventoryOutboxService;
import com.ecommerce.inventory.service.InventoryService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * Consumes order lifecycle events from {@code order-events} and updates stock reservations,
 * releases, and permanent post-payment deductions.
 */
@Component
public class OrderEventConsumer {

    private static final Logger logger = LoggerFactory.getLogger(OrderEventConsumer.class);

    private final InventoryService inventoryService;
    private final InventoryEventProducer eventProducer;
    private final InventoryOutboxService outboxService;
    private final ObjectMapper objectMapper;

    public OrderEventConsumer(
            InventoryService inventoryService,
            InventoryEventProducer eventProducer,
            ObjectMapper objectMapper) {
        this(inventoryService, eventProducer, null, objectMapper);
    }

    @Autowired
    public OrderEventConsumer(
            InventoryService inventoryService,
            InventoryEventProducer eventProducer,
            InventoryOutboxService outboxService,
            ObjectMapper objectMapper) {
        this.inventoryService = inventoryService;
        this.eventProducer = eventProducer;
        this.outboxService = outboxService;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(topics = "order-events", groupId = "inventory-service-group")
    public void handleOrderEvent(String message, Acknowledgment acknowledgment) {
        JsonNode event;
        try {
            event = objectMapper.readTree(message);
        } catch (JsonProcessingException ex) {
            logger.warn("Discarding malformed JSON order event: {}", ex.getMessage());
            acknowledgment.acknowledge();
            return;
        }

        String eventType = textOrNull(event, "eventType");
        if (eventType == null) {
            logger.warn("Discarding order event without eventType");
            acknowledgment.acknowledge();
            return;
        }

        switch (eventType) {
            case "ORDER_CREATED" -> handleOrderCreated(event);
            case "ORDER_CANCELLED" -> handleOrderCancelled(event);
            case "ORDER_CONFIRMED" -> handleOrderConfirmed(event);
            default -> logger.debug("Ignoring unsupported order eventType={}", eventType);
        }

        acknowledgment.acknowledge();
    }

    private static final String RESERVATION_ALREADY_TERMINATED = "RESERVATION_ALREADY_TERMINATED";

    private void handleOrderCreated(JsonNode event) {
        Long orderId = longOrNull(event, "orderId");
        Long productId = longOrNull(event, "productId");
        Integer quantity = intOrNull(event, "quantity");
        Long customerId = longOrNull(event, "customerId");

        if (orderId == null || productId == null || quantity == null || quantity < 1) {
            logger.warn("Discarding invalid ORDER_CREATED payload: orderId={}, productId={}, quantity={}",
                    orderId, productId, quantity);
            return;
        }

        if (outboxService == null) {
            try {
                InventoryService.ReservationOutcome outcome =
                        inventoryService.reserveInventory(productId, quantity, orderId, null);
                if (outcome.newlyReserved()) {
                    eventProducer.publishInventoryReservedEvent(orderId, productId, quantity, customerId);
                }
            } catch (InvalidReservationStateException ex) {
                if (RESERVATION_ALREADY_TERMINATED.equals(ex.getErrorCode())) {
                    logger.info("Ignoring late ORDER_CREATED for already cancelled/terminated orderId={}, productId={}",
                            orderId, productId);
                    return;
                }
                logger.warn("Stock reservation failed for orderId={}: {}", orderId, ex.getMessage());
                eventProducer.publishInventoryFailedEvent(orderId, productId, quantity, customerId, ex.getMessage());
            } catch (InsufficientInventoryException | ResourceNotFoundException | InvalidRequestException ex) {
                logger.warn("Stock reservation failed for orderId={}: {}", orderId, ex.getMessage());
                eventProducer.publishInventoryFailedEvent(orderId, productId, quantity, customerId, ex.getMessage());
            }
            return;
        }

        InventoryOutboxEvent outbox = null;
        try {
            outbox = outboxService.executeInTransaction(status -> {
                InventoryService.ReservationOutcome outcome =
                        inventoryService.reserveInventory(productId, quantity, orderId, null);
                if (outcome.newlyReserved()) {
                    return outboxService.enqueueInCurrentTx(
                            "INVENTORY_RESERVED", orderId, productId, quantity, customerId, null);
                }
                return null;
            });
        } catch (InvalidReservationStateException ex) {
            if (RESERVATION_ALREADY_TERMINATED.equals(ex.getErrorCode())) {
                logger.info("Ignoring late ORDER_CREATED for already cancelled/terminated orderId={}, productId={}",
                        orderId, productId);
                return;
            }
            logger.warn("Stock reservation failed for orderId={}: {}", orderId, ex.getMessage());
            outbox = outboxService.executeInTransaction(status -> outboxService.enqueueInCurrentTx(
                    "INVENTORY_FAILED", orderId, productId, quantity, customerId, ex.getMessage()));
        } catch (InsufficientInventoryException | ResourceNotFoundException | InvalidRequestException ex) {
            logger.warn("Stock reservation failed for orderId={}: {}", orderId, ex.getMessage());
            outbox = outboxService.executeInTransaction(status -> outboxService.enqueueInCurrentTx(
                    "INVENTORY_FAILED", orderId, productId, quantity, customerId, ex.getMessage()));
        }
        if (outbox != null) {
            outboxService.dispatchSingleById(outbox.getId());
        }
    }

    private void handleOrderCancelled(JsonNode event) {
        Long orderId = longOrNull(event, "orderId");
        Long productId = longOrNull(event, "productId");
        Integer quantity = intOrNull(event, "quantity");
        String orderStatus = textOrNull(event, "orderStatus");

        if (orderId != null && productId == null && quantity == null && "CANCELLED".equalsIgnoreCase(orderStatus)) {
            logger.debug("Ignoring order-level ORDER_CANCELLED summary event for orderId={}", orderId);
            return;
        }
        if (orderId == null || productId == null || quantity == null || quantity < 1) {
            logger.warn("Discarding invalid ORDER_CANCELLED payload: orderId={}, productId={}, quantity={}",
                    orderId, productId, quantity);
            return;
        }

        if (outboxService == null) {
            InventoryService.CancellationOutcome outcome =
                    inventoryService.cancelOrReleaseOrderReservation(productId, quantity, orderId, null);
            dispatchCancellationOutcomeDirect(orderId, productId, quantity, outcome);
            return;
        }

        // Bounded retry on transient InnoDB gap-insert deadlock / unique key race when concurrent
        // ORDER_CANCELLED deliveries create the first CANCELLED tombstone for an unprovisioned product.
        InventoryOutboxEvent outbox = executeCancellationWithBoundedRetry(orderId, productId, quantity);
        if (outbox != null) {
            outboxService.dispatchSingleById(outbox.getId());
        }
    }

    private InventoryOutboxEvent executeCancellationWithBoundedRetry(Long orderId, Long productId, Integer quantity) {
        final int maxAttempts = 3;
        for (int attempt = 1; ; attempt++) {
            try {
                return outboxService.executeInTransaction(status -> {
                    InventoryService.CancellationOutcome outcome =
                            inventoryService.cancelOrReleaseOrderReservation(productId, quantity, orderId, null);
                    return switch (outcome.resolution()) {
                        case RELEASED_RESERVED_STOCK, CANCELLED_BEFORE_RESERVATION -> outboxService.enqueueInCurrentTx(
                                "INVENTORY_RELEASED", orderId, productId, outcome.releasedQuantity(), null, null);
                        case ALREADY_RELEASED, ALREADY_CANCELLED -> null;
                    };
                });
            } catch (CannotAcquireLockException | DataIntegrityViolationException ex) {
                if (attempt >= maxAttempts) {
                    throw ex;
                }
                logger.debug("Retrying concurrent cancellation transaction for orderId={}, productId={} (attempt {}): {}",
                        orderId, productId, attempt, ex.getMessage());
                try {
                    Thread.sleep(15L * attempt);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw ex;
                }
            }
        }
    }

    private void dispatchCancellationOutcomeDirect(
            Long orderId, Long productId, Integer quantity, InventoryService.CancellationOutcome outcome) {
        switch (outcome.resolution()) {
            case RELEASED_RESERVED_STOCK, CANCELLED_BEFORE_RESERVATION ->
                    eventProducer.publishInventoryReleasedEvent(orderId, productId, outcome.releasedQuantity());
            case ALREADY_RELEASED, ALREADY_CANCELLED -> {
                // Idempotent replay: no duplicate event needed.
            }
        }
    }

    private void handleOrderConfirmed(JsonNode event) {
        Long orderId = longOrNull(event, "orderId");
        if (orderId == null) {
            logger.warn("Discarding ORDER_CONFIRMED missing orderId");
            return;
        }

        List<LineItem> lines = extractItemsForDeduction(event, orderId);
        if (lines.isEmpty()) {
            logger.warn("No inventory items/reservations found for ORDER_CONFIRMED orderId={}", orderId);
            emitOrEnqueueDeductionFailure(orderId, 0L, 1, "No inventory reservations found for confirmed order");
            return;
        }

        for (LineItem line : lines) {
            deductSingleLine(orderId, line.productId(), line.quantity());
        }
    }

    private List<LineItem> extractItemsForDeduction(JsonNode event, Long orderId) {
        List<LineItem> lines = new ArrayList<>();
        JsonNode itemsNode = event.get("items");
        if (itemsNode != null && itemsNode.isArray()) {
            for (JsonNode entry : itemsNode) {
                Long productId = longOrNull(entry, "productId");
                Integer qty = intOrNull(entry, "quantity");
                if (productId != null && qty != null && qty > 0) {
                    lines.add(new LineItem(productId, qty));
                }
            }
        }
        if (!lines.isEmpty()) {
            return lines;
        }

        // Backward-compatible fallback: resolve persisted active/confirmed reservation lines by orderId.
        List<InventoryReservation> reservations = inventoryService.getReservationsForOrder(orderId);
        if (reservations != null) {
            for (InventoryReservation r : reservations) {
                if ((r.getStatus() == InventoryReservation.ReservationStatus.RESERVED
                        || r.getStatus() == InventoryReservation.ReservationStatus.CONFIRMED)
                        && r.getProductId() != null && r.getQuantity() != null && r.getQuantity() > 0) {
                    lines.add(new LineItem(r.getProductId(), r.getQuantity()));
                }
            }
        }
        return lines;
    }

    private void deductSingleLine(Long orderId, Long productId, Integer quantity) {
        if (outboxService == null) {
            try {
                boolean newlyDeducted = inventoryService.deductInventory(productId, quantity, orderId, null);
                if (newlyDeducted) {
                    eventProducer.publishInventoryDeductedEvent(orderId, productId, quantity);
                }
            } catch (ResourceNotFoundException | InvalidReservationStateException
                     | InvalidRequestException | InsufficientInventoryException ex) {
                logger.error("Stock deduction failed for confirmed orderId={}, productId={}: {}",
                        orderId, productId, ex.getMessage());
                eventProducer.publishInventoryDeductionFailedEvent(orderId, productId, quantity, ex.getMessage());
            }
            return;
        }

        InventoryOutboxEvent outbox;
        try {
            outbox = outboxService.executeInTransaction(status -> {
                boolean newlyDeducted = inventoryService.deductInventory(productId, quantity, orderId, null);
                if (newlyDeducted) {
                    return outboxService.enqueueInCurrentTx(
                            "INVENTORY_DEDUCTED", orderId, productId, quantity, null, null);
                }
                return null;
            });
        } catch (ResourceNotFoundException | InvalidReservationStateException
                 | InvalidRequestException | InsufficientInventoryException ex) {
            logger.error("Stock deduction failed for confirmed orderId={}, productId={}: {}",
                    orderId, productId, ex.getMessage());
            outbox = outboxService.executeInTransaction(status -> outboxService.enqueueInCurrentTx(
                    "INVENTORY_DEDUCTION_FAILED", orderId, productId, quantity, null, ex.getMessage()));
        }
        if (outbox != null) {
            outboxService.dispatchSingleById(outbox.getId());
        }
    }

    private void emitOrEnqueueDeductionFailure(Long orderId, Long productId, Integer quantity, String reason) {
        if (outboxService == null) {
            eventProducer.publishInventoryDeductionFailedEvent(orderId, productId, quantity, reason);
            return;
        }
        InventoryOutboxEvent outbox = outboxService.executeInTransaction(status ->
                outboxService.enqueueInCurrentTx(
                        "INVENTORY_DEDUCTION_FAILED", orderId, productId, quantity, null, reason));
        if (outbox != null) {
            outboxService.dispatchSingleById(outbox.getId());
        }
    }

    private String textOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && value.isTextual() && !value.asText().isBlank()) ? value.asText() : null;
    }

    private Long longOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && value.canConvertToLong()) ? value.asLong() : null;
    }

    private Integer intOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return (value != null && value.canConvertToInt()) ? value.asInt() : null;
    }

    private record LineItem(Long productId, Integer quantity) {}
}
