package com.ecommerce.notification.event;

import com.ecommerce.notification.entity.Notification;
import com.ecommerce.notification.service.NotificationService;
import com.ecommerce.notification.template.NotificationTemplateRenderer;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.kafka.support.Acknowledgment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

@ExtendWith(MockitoExtension.class)
class NotificationKafkaTest {

    @Mock
    private NotificationService notificationService;
    @Mock
    private Acknowledgment acknowledgment;

    private NotificationEventConsumer consumer;

    @BeforeEach
    void setUp() {
        consumer = new NotificationEventConsumer(
                notificationService,
                new NotificationTemplateRenderer(),
                new ObjectMapper());
    }

    @Test
    void multiItemOrderCreated_usesSameLogicalKeyAndSuppressesItemCancellationCompensation() {
        consumer.handleEvent(
                "{\"eventId\":\"e1\",\"eventType\":\"ORDER_CREATED\",\"orderId\":100,\"orderNumber\":\"ORD-100\",\"customerId\":10,\"productId\":1,\"quantity\":2}",
                "order-events",
                acknowledgment);
        consumer.handleEvent(
                "{\"eventId\":\"e2\",\"eventType\":\"ORDER_CREATED\",\"orderId\":100,\"orderNumber\":\"ORD-100\",\"customerId\":10,\"productId\":2,\"quantity\":1}",
                "order-events",
                acknowledgment);

        ArgumentCaptor<String> keyCaptor = ArgumentCaptor.forClass(String.class);
        verify(notificationService, times(2)).recordAndDeliverEvent(
                anyString(), eq("order-events"), eq("ORDER_CREATED"), eq(10L), eq(100L),
                keyCaptor.capture(), eq(Notification.NotificationType.ORDER_CREATED), any());
        assertThat(keyCaptor.getAllValues()).containsOnly("ORDER_CREATED:order:100");

        // Item-level ORDER_CANCELLED must NOT create a false full-order cancellation notification
        consumer.handleEvent(
                "{\"eventId\":\"e3\",\"eventType\":\"ORDER_CANCELLED\",\"orderId\":100,\"orderNumber\":\"ORD-100\",\"customerId\":10,\"productId\":1,\"quantity\":2}",
                "order-events",
                acknowledgment);
        verify(notificationService).recordObservedEventWithoutNotification("e3", "order-events", "ORDER_CANCELLED", 100L);
        verify(notificationService, never()).recordAndDeliverEvent(
                any(), any(), eq("ORDER_CANCELLED"), anyLong(), anyLong(), any(), any(), any());

        // Order-level ORDER_CANCELLED (without productId) MUST create customer ORDER_CANCELLED notification
        consumer.handleEvent(
                "{\"eventId\":\"e4\",\"eventType\":\"ORDER_CANCELLED\",\"orderId\":100,\"orderNumber\":\"ORD-100\",\"customerId\":10,\"orderStatus\":\"CANCELLED\"}",
                "order-events",
                acknowledgment);
        verify(notificationService, times(1)).recordAndDeliverEvent(
                eq("e4"), eq("order-events"), eq("ORDER_CANCELLED"), eq(10L), eq(100L),
                eq("ORDER_CANCELLED:order:100"), eq(Notification.NotificationType.ORDER_CANCELLED), any());
        verify(acknowledgment, times(4)).acknowledge();
    }

    @Test
    void paymentAndPartialRefundEvents_produceDistinctLogicalKeys() {
        consumer.handleEvent(
                "{\"eventId\":\"p1\",\"eventType\":\"PAYMENT_COMPLETED\",\"orderId\":100,\"customerId\":10,\"paymentReference\":\"PAY-1\",\"amount\":159.29,\"currency\":\"USD\"}",
                "payment-events",
                acknowledgment);
        consumer.handleEvent(
                "{\"eventId\":\"p2\",\"eventType\":\"PAYMENT_FAILED\",\"orderId\":101,\"customerId\":10,\"paymentReference\":\"PAY-2\",\"failureReason\":\"Declined\"}",
                "payment-events",
                acknowledgment);
        consumer.handleEvent(
                "{\"eventId\":\"r1\",\"eventType\":\"PAYMENT_REFUNDED\",\"orderId\":100,\"customerId\":10,\"refundReference\":\"RFND-1\",\"refundAmount\":50.00,\"currency\":\"USD\"}",
                "payment-events",
                acknowledgment);
        consumer.handleEvent(
                "{\"eventId\":\"r2\",\"eventType\":\"PAYMENT_REFUNDED\",\"orderId\":100,\"customerId\":10,\"refundReference\":\"RFND-2\",\"refundAmount\":109.29,\"currency\":\"USD\"}",
                "payment-events",
                acknowledgment);

        verify(notificationService).recordAndDeliverEvent(
                eq("p1"), eq("payment-events"), eq("PAYMENT_COMPLETED"), eq(10L), eq(100L),
                eq("PAYMENT_SUCCESS:order:100"), eq(Notification.NotificationType.PAYMENT_SUCCESS), any());
        verify(notificationService).recordAndDeliverEvent(
                eq("p2"), eq("payment-events"), eq("PAYMENT_FAILED"), eq(10L), eq(101L),
                eq("PAYMENT_FAILED:order:101:ref:PAY-2"), eq(Notification.NotificationType.PAYMENT_FAILED), any());
        verify(notificationService).recordAndDeliverEvent(
                eq("r1"), eq("payment-events"), eq("PAYMENT_REFUNDED"), eq(10L), eq(100L),
                eq("PAYMENT_REFUNDED:order:100:refund:RFND-1"), eq(Notification.NotificationType.PAYMENT_REFUNDED), any());
        verify(notificationService).recordAndDeliverEvent(
                eq("r2"), eq("payment-events"), eq("PAYMENT_REFUNDED"), eq(10L), eq(100L),
                eq("PAYMENT_REFUNDED:order:100:refund:RFND-2"), eq(Notification.NotificationType.PAYMENT_REFUNDED), any());
        verify(acknowledgment, times(4)).acknowledge();
    }

    @Test
    void inventoryFailedEvent_createsInventoryUnavailableNotificationOncePerOrder() {
        consumer.handleEvent(
                "{\"eventId\":\"inv-fail-1\",\"eventType\":\"INVENTORY_FAILED\",\"orderId\":205,\"productId\":1,\"quantity\":3,\"customerId\":10,\"reason\":\"Insufficient available stock for ELEC-001\"}",
                "inventory-events",
                acknowledgment);

        verify(notificationService).recordAndDeliverEvent(
                eq("inv-fail-1"),
                eq("inventory-events"),
                eq("INVENTORY_FAILED"),
                eq(10L),
                eq(205L),
                eq("INVENTORY_UNAVAILABLE:order:205"),
                eq(Notification.NotificationType.INVENTORY_UNAVAILABLE),
                any());
        verify(acknowledgment, times(1)).acknowledge();
    }

    @Test
    void malformedMissingCustomerAndDbErrors_followManualAckPolicy() {
        consumer.handleEvent("not-valid-json", "order-events", acknowledgment);
        consumer.handleEvent("{\"eventType\":\"PAYMENT_COMPLETED\",\"orderId\":100}", "payment-events", acknowledgment);
        verify(notificationService, never()).recordAndDeliverEvent(any(), any(), any(), any(), any(), any(), any(), any());
        verify(acknowledgment, times(2)).acknowledge();

        doThrow(new RuntimeException("DB offline")).when(notificationService).recordAndDeliverEvent(
                any(), any(), any(), any(), any(), any(), any(), any());

        assertThatThrownBy(() -> consumer.handleEvent(
                "{\"eventId\":\"e9\",\"eventType\":\"ORDER_CONFIRMED\",\"orderId\":100,\"orderNumber\":\"ORD-100\",\"customerId\":10}",
                "order-events",
                acknowledgment)).isInstanceOf(RuntimeException.class);
        verify(acknowledgment, times(2)).acknowledge();
    }
}
