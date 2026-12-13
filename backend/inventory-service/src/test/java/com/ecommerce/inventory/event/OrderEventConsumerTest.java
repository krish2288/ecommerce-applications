package com.ecommerce.inventory.event;

import com.ecommerce.inventory.dto.InventoryDTO;
import com.ecommerce.inventory.exception.InsufficientInventoryException;
import com.ecommerce.inventory.exception.ResourceNotFoundException;
import com.ecommerce.inventory.service.InventoryService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.kafka.support.Acknowledgment;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("OrderEventConsumer Unit Tests")
class OrderEventConsumerTest {

    @Mock
    private InventoryService inventoryService;

    @Mock
    private InventoryEventProducer eventProducer;

    @Mock
    private Acknowledgment acknowledgment;

    private OrderEventConsumer consumer;

    @BeforeEach
    void setUp() {
        consumer = new OrderEventConsumer(inventoryService, eventProducer, new ObjectMapper());
    }

    @Test
    @DisplayName("ORDER_CREATED reserves stock, publishes INVENTORY_RESERVED, and acknowledges")
    void handleOrderCreated_Success() {
        String payload = """
                {"eventType":"ORDER_CREATED","orderId":101,"productId":1,"quantity":2,"customerId":55}
                """;
        when(inventoryService.reserveInventory(1L, 2, 101L, null))
                .thenReturn(new InventoryService.ReservationOutcome(new InventoryDTO(), true));

        consumer.handleOrderEvent(payload, acknowledgment);

        verify(eventProducer).publishInventoryReservedEvent(101L, 1L, 2, 55L);
        verify(acknowledgment).acknowledge();
    }

    @Test
    @DisplayName("Duplicate ORDER_CREATED redelivery skips duplicate event publication")
    void handleOrderCreated_DuplicateRedelivery_Idempotent() {
        String payload = """
                {"eventType":"ORDER_CREATED","orderId":101,"productId":1,"quantity":2,"customerId":55}
                """;
        when(inventoryService.reserveInventory(1L, 2, 101L, null))
                .thenReturn(new InventoryService.ReservationOutcome(new InventoryDTO(), false));

        consumer.handleOrderEvent(payload, acknowledgment);

        verifyNoInteractions(eventProducer);
        verify(acknowledgment).acknowledge();
    }

    @Test
    @DisplayName("ORDER_CREATED insufficient stock publishes INVENTORY_FAILED and acknowledges")
    void handleOrderCreated_InsufficientStock_PublishesFailure() {
        String payload = """
                {"eventType":"ORDER_CREATED","orderId":102,"productId":1,"quantity":500,"customerId":55}
                """;
        when(inventoryService.reserveInventory(1L, 500, 102L, null))
                .thenThrow(new InsufficientInventoryException("Insufficient stock"));

        consumer.handleOrderEvent(payload, acknowledgment);

        verify(eventProducer).publishInventoryFailedEvent(102L, 1L, 500, 55L, "Insufficient stock");
        verify(eventProducer, never()).publishInventoryReleasedEvent(any(), any(), any());
        verify(acknowledgment).acknowledge();
    }

    @Test
    @DisplayName("ORDER_CANCELLED releases stock once and handles missing reservations safely")
    void handleOrderCancelled_ReleaseAndMissingReservation() {
        String payload = """
                {"eventType":"ORDER_CANCELLED","orderId":103,"productId":1,"quantity":2}
                """;
        when(inventoryService.releaseInventory(1L, 2, 103L, null)).thenReturn(true);

        consumer.handleOrderEvent(payload, acknowledgment);

        verify(eventProducer).publishInventoryReleasedEvent(103L, 1L, 2);
        verify(acknowledgment).acknowledge();

        reset(eventProducer, acknowledgment);
        when(inventoryService.releaseInventory(1L, 2, 103L, null))
                .thenThrow(new ResourceNotFoundException("Not found"));

        consumer.handleOrderEvent(payload, acknowledgment);

        verifyNoInteractions(eventProducer);
        verify(acknowledgment).acknowledge();
    }

    @Test
    @DisplayName("Malformed or invalid events are discarded without crashing")
    void handleOrderEvent_MalformedPayload_Discarded() {
        consumer.handleOrderEvent("{not-json", acknowledgment);
        consumer.handleOrderEvent("{\"eventType\":\"ORDER_CREATED\",\"orderId\":1}", acknowledgment);

        verifyNoInteractions(inventoryService, eventProducer);
        verify(acknowledgment, times(2)).acknowledge();
    }

    @Test
    @DisplayName("Transient database failure does not acknowledge offset")
    void handleOrderEvent_TransientFailure_DoesNotAcknowledge() {
        String payload = """
                {"eventType":"ORDER_CREATED","orderId":104,"productId":1,"quantity":2,"customerId":55}
                """;
        when(inventoryService.reserveInventory(1L, 2, 104L, null))
                .thenThrow(new RuntimeException("Database connection lost"));

        assertThrows(RuntimeException.class, () -> consumer.handleOrderEvent(payload, acknowledgment));
        verify(acknowledgment, never()).acknowledge();
    }

    @Test
    @DisplayName("ORDER_CONFIRMED deducts multi-item stock, ignores duplicates, and reports deduction failures")
    void handleOrderConfirmed_MultiItemDeductionAndFailure() {
        String payload = """
                {
                  "eventType": "ORDER_CONFIRMED",
                  "orderId": 205,
                  "items": [
                    {"productId": 1, "quantity": 2},
                    {"productId": 2, "quantity": 3}
                  ]
                }
                """;
        when(inventoryService.deductInventory(1L, 2, 205L, null)).thenReturn(true, false);
        when(inventoryService.deductInventory(2L, 3, 205L, null))
                .thenThrow(new com.ecommerce.inventory.exception.InvalidReservationStateException("Already released"));

        consumer.handleOrderEvent(payload, acknowledgment);
        verify(eventProducer).publishInventoryDeductedEvent(205L, 1L, 2);
        verify(eventProducer).publishInventoryDeductionFailedEvent(205L, 2L, 3, "Already released");
        verify(acknowledgment).acknowledge();

        // Duplicate delivery on item 1 does not emit duplicate INVENTORY_DEDUCTED
        reset(eventProducer, acknowledgment);
        doReturn(true).when(inventoryService).deductInventory(2L, 3, 205L, null);
        consumer.handleOrderEvent(payload, acknowledgment);
        verify(eventProducer, never()).publishInventoryDeductedEvent(205L, 1L, 2);
        verify(eventProducer).publishInventoryDeductedEvent(205L, 2L, 3);
        verify(acknowledgment).acknowledge();
    }
}
