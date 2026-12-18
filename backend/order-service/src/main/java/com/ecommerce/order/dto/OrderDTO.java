package com.ecommerce.order.dto;

import com.ecommerce.order.entity.Order;
import com.ecommerce.order.entity.OrderItem;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;

/**
 * Order response DTO and request contracts for order creation and status updates.
 */
public class OrderDTO {

    private Long id;
    private String orderNumber;
    private Long customerId;
    private BigDecimal totalAmount;
    private BigDecimal taxAmount;
    private BigDecimal shippingAmount;
    private BigDecimal finalAmount;
    private String currency;
    private Order.OrderStatus orderStatus;
    private Order.PaymentStatus paymentStatus;
    private Order.PaymentClaimStatus paymentClaimStatus;
    private Order.InventoryStatus inventoryStatus;
    private Order.ReconciliationStatus reconciliationStatus;
    private String shippingAddress;
    private String failureReason;
    private List<OrderItemDTO> items;
    private LocalDateTime createdAt;

    public static class CreateOrderRequest {
        @NotBlank(message = "Shipping address is required")
        @Size(max = 500, message = "Shipping address must not exceed 500 characters")
        private String shippingAddress;

        @Valid
        private List<OrderItemRequest> items;

        @Size(max = 128, message = "Idempotency key must not exceed 128 characters")
        private String idempotencyKey;

        public String getShippingAddress() { return shippingAddress; }
        public void setShippingAddress(String shippingAddress) { this.shippingAddress = shippingAddress; }
        public List<OrderItemRequest> getItems() { return items; }
        public void setItems(List<OrderItemRequest> items) { this.items = items; }
        public String getIdempotencyKey() { return idempotencyKey; }
        public void setIdempotencyKey(String idempotencyKey) { this.idempotencyKey = idempotencyKey; }
    }

    public static class OrderItemRequest {
        @NotNull(message = "Product ID is required")
        private Long productId;

        @NotNull(message = "Quantity is required")
        @Min(value = 1, message = "Quantity must be at least 1")
        @Max(value = 1000, message = "Quantity must not exceed 1000 per line")
        private Integer quantity;

        public Long getProductId() { return productId; }
        public void setProductId(Long productId) { this.productId = productId; }
        public Integer getQuantity() { return quantity; }
        public void setQuantity(Integer quantity) { this.quantity = quantity; }
    }

    public static class UpdateStatusRequest {
        @NotNull(message = "Order status is required")
        private Order.OrderStatus orderStatus;

        public Order.OrderStatus getOrderStatus() { return orderStatus; }
        public void setOrderStatus(Order.OrderStatus orderStatus) { this.orderStatus = orderStatus; }
    }

    public static class AcquirePaymentClaimRequest {
        @NotNull(message = "Customer ID is required")
        private Long customerId;

        @NotBlank(message = "Attempt identifier is required")
        @Size(max = 64, message = "Attempt identifier must not exceed 64 characters")
        private String attemptId;

        private BigDecimal expectedAmount;
        private String expectedCurrency;

        public Long getCustomerId() { return customerId; }
        public void setCustomerId(Long customerId) { this.customerId = customerId; }
        public String getAttemptId() { return attemptId; }
        public void setAttemptId(String attemptId) { this.attemptId = attemptId; }
        public BigDecimal getExpectedAmount() { return expectedAmount; }
        public void setExpectedAmount(BigDecimal expectedAmount) { this.expectedAmount = expectedAmount; }
        public String getExpectedCurrency() { return expectedCurrency; }
        public void setExpectedCurrency(String expectedCurrency) { this.expectedCurrency = expectedCurrency; }
    }

    public static class PaymentClaimOutcomeRequest {
        @NotNull(message = "Customer ID is required")
        private Long customerId;

        @NotBlank(message = "Attempt identifier is required")
        @Size(max = 64, message = "Attempt identifier must not exceed 64 characters")
        private String attemptId;

        @NotBlank(message = "Outcome status is required")
        private String outcomeStatus;

        @Size(max = 500, message = "Reason must not exceed 500 characters")
        private String reason;

        public Long getCustomerId() { return customerId; }
        public void setCustomerId(Long customerId) { this.customerId = customerId; }
        public String getAttemptId() { return attemptId; }
        public void setAttemptId(String attemptId) { this.attemptId = attemptId; }
        public String getOutcomeStatus() { return outcomeStatus; }
        public void setOutcomeStatus(String outcomeStatus) { this.outcomeStatus = outcomeStatus; }
        public String getReason() { return reason; }
        public void setReason(String reason) { this.reason = reason; }
    }

    public static class PaymentClaimSummaryDTO {
        private Long id;
        private String orderNumber;
        private Long customerId;
        private BigDecimal finalAmount;
        private String currency;
        private String orderStatus;
        private String paymentStatus;
        private String paymentClaimStatus;
        private String paymentClaimAttemptId;
        private String inventoryStatus;
        private String reconciliationStatus;

        public Long getId() { return id; }
        public void setId(Long id) { this.id = id; }
        public String getOrderNumber() { return orderNumber; }
        public void setOrderNumber(String orderNumber) { this.orderNumber = orderNumber; }
        public Long getCustomerId() { return customerId; }
        public void setCustomerId(Long customerId) { this.customerId = customerId; }
        public BigDecimal getFinalAmount() { return finalAmount; }
        public void setFinalAmount(BigDecimal finalAmount) { this.finalAmount = finalAmount; }
        public String getCurrency() { return currency; }
        public void setCurrency(String currency) { this.currency = currency; }
        public String getOrderStatus() { return orderStatus; }
        public void setOrderStatus(String orderStatus) { this.orderStatus = orderStatus; }
        public String getPaymentStatus() { return paymentStatus; }
        public void setPaymentStatus(String paymentStatus) { this.paymentStatus = paymentStatus; }
        public String getPaymentClaimStatus() { return paymentClaimStatus; }
        public void setPaymentClaimStatus(String paymentClaimStatus) { this.paymentClaimStatus = paymentClaimStatus; }
        public String getPaymentClaimAttemptId() { return paymentClaimAttemptId; }
        public void setPaymentClaimAttemptId(String paymentClaimAttemptId) { this.paymentClaimAttemptId = paymentClaimAttemptId; }
        public String getInventoryStatus() { return inventoryStatus; }
        public void setInventoryStatus(String inventoryStatus) { this.inventoryStatus = inventoryStatus; }
        public String getReconciliationStatus() { return reconciliationStatus; }
        public void setReconciliationStatus(String reconciliationStatus) { this.reconciliationStatus = reconciliationStatus; }
    }

    public static class OrderItemDTO {
        private Long id;
        private Long productId;
        private String productName;
        private String productSku;
        private Integer quantity;
        private BigDecimal unitPrice;
        private BigDecimal subtotal;
        private OrderItem.ReservationStatus reservationStatus;

        public Long getId() { return id; }
        public void setId(Long id) { this.id = id; }
        public Long getProductId() { return productId; }
        public void setProductId(Long productId) { this.productId = productId; }
        public String getProductName() { return productName; }
        public void setProductName(String productName) { this.productName = productName; }
        public String getProductSku() { return productSku; }
        public void setProductSku(String productSku) { this.productSku = productSku; }
        public Integer getQuantity() { return quantity; }
        public void setQuantity(Integer quantity) { this.quantity = quantity; }
        public BigDecimal getUnitPrice() { return unitPrice; }
        public void setUnitPrice(BigDecimal unitPrice) { this.unitPrice = unitPrice; }
        public BigDecimal getSubtotal() { return subtotal; }
        public void setSubtotal(BigDecimal subtotal) { this.subtotal = subtotal; }
        public OrderItem.ReservationStatus getReservationStatus() { return reservationStatus; }
        public void setReservationStatus(OrderItem.ReservationStatus reservationStatus) {
            this.reservationStatus = reservationStatus;
        }
    }

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getOrderNumber() { return orderNumber; }
    public void setOrderNumber(String orderNumber) { this.orderNumber = orderNumber; }
    public Long getCustomerId() { return customerId; }
    public void setCustomerId(Long customerId) { this.customerId = customerId; }
    public BigDecimal getTotalAmount() { return totalAmount; }
    public void setTotalAmount(BigDecimal totalAmount) { this.totalAmount = totalAmount; }
    public BigDecimal getTaxAmount() { return taxAmount; }
    public void setTaxAmount(BigDecimal taxAmount) { this.taxAmount = taxAmount; }
    public BigDecimal getShippingAmount() { return shippingAmount; }
    public void setShippingAmount(BigDecimal shippingAmount) { this.shippingAmount = shippingAmount; }
    public BigDecimal getFinalAmount() { return finalAmount; }
    public void setFinalAmount(BigDecimal finalAmount) { this.finalAmount = finalAmount; }
    public String getCurrency() { return currency; }
    public void setCurrency(String currency) { this.currency = currency; }
    public Order.OrderStatus getOrderStatus() { return orderStatus; }
    public void setOrderStatus(Order.OrderStatus orderStatus) { this.orderStatus = orderStatus; }
    public Order.PaymentStatus getPaymentStatus() { return paymentStatus; }
    public void setPaymentStatus(Order.PaymentStatus paymentStatus) { this.paymentStatus = paymentStatus; }
    public Order.PaymentClaimStatus getPaymentClaimStatus() { return paymentClaimStatus; }
    public void setPaymentClaimStatus(Order.PaymentClaimStatus paymentClaimStatus) { this.paymentClaimStatus = paymentClaimStatus; }
    public Order.InventoryStatus getInventoryStatus() { return inventoryStatus; }
    public void setInventoryStatus(Order.InventoryStatus inventoryStatus) {
        this.inventoryStatus = inventoryStatus;
    }
    public Order.ReconciliationStatus getReconciliationStatus() { return reconciliationStatus; }
    public void setReconciliationStatus(Order.ReconciliationStatus reconciliationStatus) {
        this.reconciliationStatus = reconciliationStatus;
    }
    public String getShippingAddress() { return shippingAddress; }
    public void setShippingAddress(String shippingAddress) { this.shippingAddress = shippingAddress; }
    public String getFailureReason() { return failureReason; }
    public void setFailureReason(String failureReason) { this.failureReason = failureReason; }
    public List<OrderItemDTO> getItems() { return items; }
    public void setItems(List<OrderItemDTO> items) { this.items = items; }
    public LocalDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
}
