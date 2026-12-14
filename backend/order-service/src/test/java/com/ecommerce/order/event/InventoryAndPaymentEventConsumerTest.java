package com.ecommerce.order.event;

import com.ecommerce.order.client.CatalogClient;
import com.ecommerce.order.client.InventoryClient;
import com.ecommerce.order.entity.Order;
import com.ecommerce.order.entity.OrderItem;
import com.ecommerce.order.repository.CartRepository;
import com.ecommerce.order.repository.OrderItemRepository;
import com.ecommerce.order.repository.OrderRepository;
import com.ecommerce.order.service.OrderService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.transaction.PlatformTransactionManager;

import java.math.BigDecimal;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class InventoryAndPaymentEventConsumerTest {

    @Mock
    private OrderRepository orderRepository;
    @Mock
    private OrderItemRepository orderItemRepository;
    @Mock
    private CartRepository cartRepository;
    @Mock
    private CatalogClient catalogClient;
    @Mock
    private InventoryClient inventoryClient;
    @Mock
    private OrderEventProducer orderEventProducer;
    @Mock
    private PlatformTransactionManager transactionManager;
    @Mock
    private Acknowledgment acknowledgment;

    private OrderService orderService;
    private InventoryEventConsumer inventoryEventConsumer;
    private PaymentEventConsumer paymentEventConsumer;

    @BeforeEach
    void setUp() {
        orderService = new OrderService(
                orderRepository,
                orderItemRepository,
                cartRepository,
                catalogClient,
                inventoryClient,
                orderEventProducer,
                transactionManager
        );
        ObjectMapper objectMapper = new ObjectMapper();
        inventoryEventConsumer = new InventoryEventConsumer(orderService, objectMapper);
        paymentEventConsumer = new PaymentEventConsumer(orderService, objectMapper);

        lenient().when(orderRepository.save(any(Order.class))).thenAnswer(inv -> inv.getArgument(0));
    }

    @Test
    void multiItemInventoryReservations_transitionPartiallyThenReservedAndIgnoreDuplicates() {
        Order order = twoItemOrder(200L);
        when(orderRepository.findByIdForUpdate(200L)).thenReturn(Optional.of(order));

        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RESERVED\",\"orderId\":200,\"productId\":1,\"quantity\":2}",
                acknowledgment);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PARTIALLY_RESERVED);
        assertThat(order.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RESERVED);

        // Duplicate reservation for item 1 must be an idempotent no-op
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RESERVED\",\"orderId\":200,\"productId\":1,\"quantity\":2}",
                acknowledgment);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PARTIALLY_RESERVED);

        // Second item completes reservation
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RESERVED\",\"orderId\":200,\"productId\":2,\"quantity\":1}",
                acknowledgment);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RESERVED);
        assertThat(order.getItems().get(1).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RESERVED);
        verify(acknowledgment, times(3)).acknowledge();
    }

    @Test
    void multiItemInventoryFailure_marksOrderFailedAndCompensatesReservedSiblings() {
        Order order = twoItemOrder(201L);
        order.getItems().get(0).setReservationStatus(OrderItem.ReservationStatus.RESERVED);
        order.setInventoryStatus(Order.InventoryStatus.PARTIALLY_RESERVED);
        when(orderRepository.findByIdForUpdate(201L)).thenReturn(Optional.of(order));

        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_FAILED\",\"orderId\":201,\"productId\":2,\"reason\":\"Insufficient available stock\"}",
                acknowledgment);

        assertThat(order.getOrderStatus()).isEqualTo(Order.OrderStatus.FAILED);
        assertThat(order.getFailureReason()).contains("Insufficient available stock");
        assertThat(order.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RESERVED);
        assertThat(order.getItems().get(1).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.FAILED);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PARTIALLY_RESERVED);

        verify(orderEventProducer).publishOrderCancelled(201L, "ORD-201", 10L, 1L, 2);

        // Once sibling release confirms, mixed RELEASED + FAILED settles cleanly to RELEASED
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":201,\"productId\":1,\"quantity\":2}",
                acknowledgment);
        assertThat(order.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RELEASED);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
        verify(acknowledgment, times(2)).acknowledge();
    }

    @Test
    void lateInventoryReservedAfterCancellation_triggersCompensationInsteadOfConfirming() {
        Order order = twoItemOrder(202L);
        order.setOrderStatus(Order.OrderStatus.CANCELLED);
        when(orderRepository.findByIdForUpdate(202L)).thenReturn(Optional.of(order));

        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RESERVED\",\"orderId\":202,\"productId\":1,\"quantity\":2}",
                acknowledgment);

        assertThat(order.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(order.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RESERVED);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PENDING);
        verify(orderEventProducer).publishOrderCancelled(202L, "ORD-202", 10L, 1L, 2);

        // Release confirmation transitions to RELEASED; late stale INVENTORY_RESERVED afterward is ignored
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":202,\"productId\":1,\"quantity\":2}",
                acknowledgment);
        assertThat(order.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RELEASED);

        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RESERVED\",\"orderId\":202,\"productId\":1,\"quantity\":2}",
                acknowledgment);
        assertThat(order.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RELEASED);
        verify(orderEventProducer, times(1)).publishOrderCancelled(202L, "ORD-202", 10L, 1L, 2);
        verify(acknowledgment, times(3)).acknowledge();
    }

    @Test
    void paymentCompleted_confirmsOrderOnlyWhenInventoryReservedAndAmountMatches() {
        Order order = twoItemOrder(203L);
        order.setFinalAmount(new BigDecimal("118.00"));
        when(orderRepository.findByIdForUpdate(203L)).thenReturn(Optional.of(order));

        // Inventory still PENDING -> deferred, not confirmed
        paymentEventConsumer.handlePaymentEvent(
                "{\"eventType\":\"PAYMENT_COMPLETED\",\"orderId\":203,\"paymentReference\":\"PAY-1\",\"amount\":118.00}",
                acknowledgment);
        assertThat(order.getOrderStatus()).isEqualTo(Order.OrderStatus.PENDING);
        assertThat(order.getPaymentStatus()).isEqualTo(Order.PaymentStatus.PENDING);

        // Now mark inventory RESERVED, but wrong amount -> rejected
        order.setInventoryStatus(Order.InventoryStatus.RESERVED);
        paymentEventConsumer.handlePaymentEvent(
                "{\"eventType\":\"PAYMENT_COMPLETED\",\"orderId\":203,\"paymentReference\":\"PAY-1\",\"amount\":10.00}",
                acknowledgment);
        assertThat(order.getOrderStatus()).isEqualTo(Order.OrderStatus.PENDING);
        assertThat(order.getFailureReason()).contains("mismatch");

        // Exact amount + RESERVED -> CONFIRMED + emits ORDER_CONFIRMED; duplicate replay ignored
        paymentEventConsumer.handlePaymentEvent(
                "{\"eventType\":\"PAYMENT_COMPLETED\",\"orderId\":203,\"paymentReference\":\"PAY-1\",\"amount\":118.00}",
                acknowledgment);
        paymentEventConsumer.handlePaymentEvent(
                "{\"eventType\":\"PAYMENT_COMPLETED\",\"orderId\":203,\"paymentReference\":\"PAY-1\",\"amount\":118.00}",
                acknowledgment);

        assertThat(order.getPaymentStatus()).isEqualTo(Order.PaymentStatus.COMPLETED);
        assertThat(order.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
        verify(orderEventProducer, times(1)).publishOrderStatusEvent(order, "ORDER_CONFIRMED");
    }

    @Test
    void paymentFailed_marksOrderFailedAndCompensatesReservedInventory() {
        Order order = twoItemOrder(204L);
        order.setInventoryStatus(Order.InventoryStatus.RESERVED);
        order.getItems().forEach(i -> i.setReservationStatus(OrderItem.ReservationStatus.RESERVED));
        when(orderRepository.findByIdForUpdate(204L)).thenReturn(Optional.of(order));

        paymentEventConsumer.handlePaymentEvent(
                "{\"eventType\":\"PAYMENT_FAILED\",\"orderId\":204,\"paymentReference\":\"PAY-2\",\"failureReason\":\"Card declined\"}",
                acknowledgment);

        assertThat(order.getOrderStatus()).isEqualTo(Order.OrderStatus.FAILED);
        assertThat(order.getPaymentStatus()).isEqualTo(Order.PaymentStatus.FAILED);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RESERVED);
        assertThat(order.getFailureReason()).isEqualTo("Card declined");

        verify(orderEventProducer).publishOrderCancelled(204L, "ORD-204", 10L, 1L, 2);
        verify(orderEventProducer).publishOrderCancelled(204L, "ORD-204", 10L, 2L, 1);

        // Once both items confirm release, inventoryStatus reaches RELEASED
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":204,\"productId\":1,\"quantity\":2}",
                acknowledgment);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RESERVED);
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":204,\"productId\":2,\"quantity\":1}",
                acknowledgment);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
    }

    @Test
    void multiItemDeductionAndFailure_trackPartialConfirmedAndReconciliationWithoutRegressingPaidOrder() {
        Order order = twoItemOrder(205L);
        order.setOrderStatus(Order.OrderStatus.CONFIRMED);
        order.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        order.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        order.setPaymentClaimAttemptId("TXN-205");
        order.setInventoryStatus(Order.InventoryStatus.RESERVED);
        order.getItems().forEach(i -> i.setReservationStatus(OrderItem.ReservationStatus.RESERVED));
        when(orderRepository.findByIdForUpdate(205L)).thenReturn(Optional.of(order));

        // First item deducted -> PARTIALLY_CONFIRMED (never marked fully CONFIRMED prematurely)
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_DEDUCTED\",\"orderId\":205,\"productId\":1,\"quantity\":2}",
                acknowledgment);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PARTIALLY_CONFIRMED);
        assertThat(order.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.CONFIRMED);

        // Second item deduction fails -> payment stays COMPLETED & order flagged for reconciliation
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_DEDUCTION_FAILED\",\"orderId\":205,\"productId\":2,\"reason\":\"Missing reservation\"}",
                acknowledgment);
        assertThat(order.getPaymentStatus()).isEqualTo(Order.PaymentStatus.COMPLETED);
        assertThat(order.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
        assertThat(order.getReconciliationStatus()).isEqualTo(Order.ReconciliationStatus.INVENTORY_RECONCILIATION_REQUIRED);

        // Late PAYMENT_FAILED or PAYMENT_REFUNDED cannot regress completed payment
        paymentEventConsumer.handlePaymentEvent(
                "{\"eventType\":\"PAYMENT_FAILED\",\"orderId\":205,\"attemptId\":\"TXN-205\",\"failureReason\":\"Late fail\"}",
                acknowledgment);
        paymentEventConsumer.handlePaymentEvent(
                "{\"eventType\":\"PAYMENT_REFUNDED\",\"orderId\":205,\"refundReference\":\"RFND-1\"}",
                acknowledgment);
        assertThat(order.getPaymentStatus()).isEqualTo(Order.PaymentStatus.COMPLETED);
        assertThat(order.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);

        // Once reconciled, item 2 deduction finishes -> CONFIRMED and clears reconciliation flag
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_DEDUCTED\",\"orderId\":205,\"productId\":2,\"quantity\":1}",
                acknowledgment);
        assertThat(order.getInventoryStatus()).isEqualTo(Order.InventoryStatus.CONFIRMED);
        assertThat(order.getReconciliationStatus()).isEqualTo(Order.ReconciliationStatus.NONE);
    }

    @Test
    void zeroQuantityReleaseConfirmation_settlesPendingCancelledItemSafelyAndRejectsContradictions() {
        Order pendingCancelled = twoItemOrder(206L);
        pendingCancelled.setOrderStatus(Order.OrderStatus.CANCELLED);
        pendingCancelled.setInventoryStatus(Order.InventoryStatus.PENDING);
        // Item 2 was already reserved; Item 1 was still PENDING (cancelled before reservation / provisioning).
        pendingCancelled.setInventoryStatus(Order.InventoryStatus.PARTIALLY_RESERVED);
        pendingCancelled.getItems().get(1).setReservationStatus(OrderItem.ReservationStatus.RESERVED);
        when(orderRepository.findByIdForUpdate(206L)).thenReturn(Optional.of(pendingCancelled));

        // 1. Contradictory zero-quantity release for an already RESERVED item 2 must NOT settle it
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":206,\"productId\":2,\"quantity\":0}",
                acknowledgment);
        assertThat(pendingCancelled.getItems().get(1).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RESERVED);

        // 2. Contradictory mismatched positive quantity for item 2 (quantity=9 instead of 1) must NOT settle it
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":206,\"productId\":2,\"quantity\":9}",
                acknowledgment);
        assertThat(pendingCancelled.getItems().get(1).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RESERVED);

        // 3. Wrong productId does not touch unrelated items
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":206,\"productId\":999,\"quantity\":0}",
                acknowledgment);
        assertThat(pendingCancelled.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.PENDING);

        // 4. Legitimate zero-quantity release settles PENDING item 1 -> RELEASED; duplicate zero-qty replay is harmless
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":206,\"productId\":1,\"quantity\":0}",
                acknowledgment);
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":206,\"productId\":1,\"quantity\":0}",
                acknowledgment);
        assertThat(pendingCancelled.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RELEASED);
        assertThat(pendingCancelled.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PARTIALLY_RESERVED);

        // 5. Delayed INVENTORY_RESERVED on settled item 1 cannot resurrect it
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RESERVED\",\"orderId\":206,\"productId\":1,\"quantity\":2}",
                acknowledgment);
        assertThat(pendingCancelled.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RELEASED);
        verify(orderEventProducer, never()).publishOrderCancelled(eq(206L), anyString(), anyLong(), eq(1L), anyInt());

        // 6. Ordinary positive release (quantity=1) settles item 2 -> order converges to RELEASED
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":206,\"productId\":2,\"quantity\":1}",
                acknowledgment);
        assertThat(pendingCancelled.getItems().get(1).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.RELEASED);
        assertThat(pendingCancelled.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RELEASED);
    }

    @Test
    void malformedNonNumericNegativeOrActiveOrderReleaseEvents_neverTouchDatabase() {
        Order activeOrder = twoItemOrder(207L);
        activeOrder.setOrderStatus(Order.OrderStatus.PENDING);
        lenient().when(orderRepository.findByIdForUpdate(207L)).thenReturn(Optional.of(activeOrder));

        // Malformed non-integer, negative, and invalid-id payloads are discarded before touching repository
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":207,\"productId\":1,\"quantity\":\"bad\"}",
                acknowledgment);
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":207,\"productId\":1,\"quantity\":-1}",
                acknowledgment);
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":0,\"productId\":1,\"quantity\":0}",
                acknowledgment);
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RESERVED\",\"orderId\":207,\"productId\":1,\"quantity\":0}",
                acknowledgment);
        verify(orderRepository, never()).findByIdForUpdate(anyLong());

        // Stray INVENTORY_RELEASED against non-cancelled PENDING order is rejected without settling items
        inventoryEventConsumer.handleInventoryEvent(
                "{\"eventType\":\"INVENTORY_RELEASED\",\"orderId\":207,\"productId\":1,\"quantity\":0}",
                acknowledgment);
        assertThat(activeOrder.getOrderStatus()).isEqualTo(Order.OrderStatus.PENDING);
        assertThat(activeOrder.getItems().get(0).getReservationStatus()).isEqualTo(OrderItem.ReservationStatus.PENDING);
        verify(orderRepository, never()).save(any(Order.class));
        verify(acknowledgment, times(5)).acknowledge();
    }

    @Test
    void malformedPayloads_acknowledgeSafelyWithoutTouchingDatabase() {
        inventoryEventConsumer.handleInventoryEvent("not-json", acknowledgment);
        paymentEventConsumer.handlePaymentEvent("{\"eventType\":\"PAYMENT_COMPLETED\"}", acknowledgment);

        verify(acknowledgment, times(2)).acknowledge();
        verify(orderRepository, never()).findByIdForUpdate(anyLong());
        verify(orderEventProducer, never()).publishOrderCancelled(anyLong(), anyString(), anyLong(), anyLong(), anyInt());
    }

    private Order twoItemOrder(Long id) {
        Order order = new Order();
        order.setId(id);
        order.setOrderNumber("ORD-" + id);
        order.setCustomerId(10L);
        order.setTotalAmount(new BigDecimal("100.00"));
        order.setTaxAmount(new BigDecimal("18.00"));
        order.setShippingAmount(BigDecimal.ZERO);
        order.setFinalAmount(new BigDecimal("118.00"));
        order.setOrderStatus(Order.OrderStatus.PENDING);
        order.setPaymentStatus(Order.PaymentStatus.PENDING);
        order.setInventoryStatus(Order.InventoryStatus.PENDING);
        order.setShippingAddress("221B Baker Street");

        OrderItem i1 = new OrderItem();
        i1.setProductId(1L);
        i1.setProductName("Item 1");
        i1.setQuantity(2);
        i1.setUnitPrice(new BigDecimal("30.00"));
        i1.setSubtotal(new BigDecimal("60.00"));
        order.addItem(i1);

        OrderItem i2 = new OrderItem();
        i2.setProductId(2L);
        i2.setProductName("Item 2");
        i2.setQuantity(1);
        i2.setUnitPrice(new BigDecimal("40.00"));
        i2.setSubtotal(new BigDecimal("40.00"));
        order.addItem(i2);

        return order;
    }
}
