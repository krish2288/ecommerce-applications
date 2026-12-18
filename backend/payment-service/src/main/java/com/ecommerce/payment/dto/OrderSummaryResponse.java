package com.ecommerce.payment.dto;

import java.math.BigDecimal;

/**
 * Trusted subset of Order Service order state used to verify ownership,
 * inventory readiness, and authoritative payable total before charging.
 */
public class OrderSummaryResponse {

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
