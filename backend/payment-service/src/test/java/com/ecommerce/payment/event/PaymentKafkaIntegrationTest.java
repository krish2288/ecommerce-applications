package com.ecommerce.payment.event;

import com.ecommerce.payment.entity.Payment;
import com.ecommerce.payment.entity.PaymentRefund;
import com.ecommerce.payment.exception.ServiceUnavailableException;
import com.ecommerce.payment.service.PaymentService;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.support.Acknowledgment;

import java.math.BigDecimal;
import java.util.concurrent.CompletableFuture;

import org.springframework.kafka.support.SendResult;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class PaymentKafkaIntegrationTest {

    @Mock
    private KafkaTemplate<String, String> kafkaTemplate;
    @Mock
    private PaymentService paymentService;
    @Mock
    private Acknowledgment acknowledgment;

    private ObjectMapper objectMapper;
    private PaymentEventProducer producer;
    private OrderEventConsumer consumer;

    @BeforeEach
    void setUp() {
        objectMapper = new ObjectMapper();
        producer = new PaymentEventProducer(kafkaTemplate, objectMapper);
        consumer = new OrderEventConsumer(paymentService, objectMapper);
    }

    @Test
    void publishPaymentCompletedAndFailed_emitExactOrderServiceContractsAndReuseEventId() throws Exception {
        when(kafkaTemplate.send(eq("payment-events"), eq("42"), anyString()))
                .thenReturn(CompletableFuture.completedFuture(null));

        Payment payment = new Payment();
        payment.setOrderId(42L);
        payment.setCustomerId(10L);
        payment.setPaymentReference("PAY-42");
        payment.setAmount(new BigDecimal("159.29"));
        payment.setCurrency("USD");
        payment.setStatus(Payment.PaymentStatus.COMPLETED);
        payment.setLastEventId("stable-evt-42");

        producer.publishPaymentCompletedEvent(payment);

        ArgumentCaptor<String> payloadCaptor = ArgumentCaptor.forClass(String.class);
        verify(kafkaTemplate).send(eq("payment-events"), eq("42"), payloadCaptor.capture());

        JsonNode completedJson = objectMapper.readTree(payloadCaptor.getValue());
        assertThat(completedJson.get("eventId").asString()).isEqualTo("stable-evt-42");
        assertThat(completedJson.get("eventType").asString()).isEqualTo("PAYMENT_COMPLETED");
        assertThat(completedJson.get("orderId").asLong()).isEqualTo(42L);
        assertThat(completedJson.get("customerId").asLong()).isEqualTo(10L);
        assertThat(completedJson.get("paymentReference").asString()).isEqualTo("PAY-42");
        assertThat(completedJson.get("amount").decimalValue()).isEqualByComparingTo("159.29");
        assertThat(completedJson.get("currency").asString()).isEqualTo("USD");

        payment.setStatus(Payment.PaymentStatus.FAILED);
        payment.setFailureReason("Card declined");
        producer.publishPaymentFailedEvent(payment);

        verify(kafkaTemplate, times(2)).send(eq("payment-events"), eq("42"), payloadCaptor.capture());
        JsonNode failedJson = objectMapper.readTree(payloadCaptor.getValue());
        assertThat(failedJson.get("eventType").asString()).isEqualTo("PAYMENT_FAILED");
        assertThat(failedJson.get("failureReason").asString()).isEqualTo("Card declined");

        PaymentRefund refund = new PaymentRefund();
        refund.setRefundReference("RFND-42");
        refund.setAmount(new BigDecimal("50.00"));
        refund.setCurrency("USD");
        payment.setStatus(Payment.PaymentStatus.PARTIALLY_REFUNDED);
        producer.publishPaymentRefundedEvent(payment, refund);

        verify(kafkaTemplate, times(3)).send(eq("payment-events"), eq("42"), payloadCaptor.capture());
        JsonNode refundedJson = objectMapper.readTree(payloadCaptor.getValue());
        assertThat(refundedJson.get("eventType").asString()).isEqualTo("PAYMENT_REFUNDED");
        assertThat(refundedJson.get("refundReference").asString()).isEqualTo("RFND-42");
    }

    @Test
    void publishEvent_throwsServiceUnavailableWhenBrokerFails() {
        CompletableFuture<SendResult<String, String>> failedFuture = new CompletableFuture<>();
        failedFuture.completeExceptionally(new RuntimeException("Broker offline"));
        when(kafkaTemplate.send(eq("payment-events"), eq("42"), anyString())).thenReturn(failedFuture);

        Payment payment = new Payment();
        payment.setOrderId(42L);
        payment.setCustomerId(10L);
        payment.setPaymentReference("PAY-42");
        payment.setAmount(new BigDecimal("10.00"));
        payment.setStatus(Payment.PaymentStatus.COMPLETED);

        assertThatThrownBy(() -> producer.publishPaymentCompletedEvent(payment))
                .isInstanceOf(ServiceUnavailableException.class);
    }

    @Test
    void orderEventConsumer_handlesValidAndMalformedEventsWithManualAckDiscipline() {
        // ORDER_CREATED must NEVER trigger automatic payment
        consumer.handleOrderEvent("{\"eventType\":\"ORDER_CREATED\",\"orderId\":50,\"productId\":1,\"quantity\":2}", acknowledgment);
        verify(paymentService, never()).processPayment(any(), any(), any(), any());

        // ORDER_CANCELLED calls observeOrderCancelled safely
        consumer.handleOrderEvent("{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":50,\"productId\":1,\"quantity\":2}", acknowledgment);
        verify(paymentService).observeOrderCancelled(50L);

        // Malformed JSON & missing fields acknowledge safely
        consumer.handleOrderEvent("invalid-json", acknowledgment);
        consumer.handleOrderEvent("{\"eventType\":\"ORDER_CANCELLED\"}", acknowledgment);
        verify(acknowledgment, times(4)).acknowledge();

        // Unexpected processing error must NOT acknowledge offset
        doThrow(new RuntimeException("DB error")).when(paymentService).observeOrderCancelled(99L);
        assertThatThrownBy(() ->
                consumer.handleOrderEvent("{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":99,\"productId\":1}", acknowledgment))
                .isInstanceOf(RuntimeException.class);
        verify(acknowledgment, times(4)).acknowledge();
        verify(paymentService).observeOrderCancelled(99L);
    }
}
