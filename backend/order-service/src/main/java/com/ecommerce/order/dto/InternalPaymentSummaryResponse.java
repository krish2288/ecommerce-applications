package com.ecommerce.order.dto;

import java.math.BigDecimal;
import java.util.List;

/**
 * Minimal authoritative payment and refund status payload returned by
 * Payment Service's internal endpoint prior to fulfillment advancement.
 */
public class InternalPaymentSummaryResponse {

    private Long id;
    private Long orderId;
    private String status;
    private BigDecimal refundedAmount;
    private BigDecimal refundableBalance;
    private List<RefundEntry> refunds;

    public boolean hasPendingRefund() {
        if ("REFUND_PENDING".equalsIgnoreCase(status)) {
            return true;
        }
        if (refunds == null || refunds.isEmpty()) {
            return false;
        }
        return refunds.stream()
                .anyMatch(refund -> refund != null && "PENDING".equalsIgnoreCase(refund.getStatus()));
    }

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public Long getOrderId() { return orderId; }
    public void setOrderId(Long orderId) { this.orderId = orderId; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public BigDecimal getRefundedAmount() { return refundedAmount; }
    public void setRefundedAmount(BigDecimal refundedAmount) { this.refundedAmount = refundedAmount; }
    public BigDecimal getRefundableBalance() { return refundableBalance; }
    public void setRefundableBalance(BigDecimal refundableBalance) { this.refundableBalance = refundableBalance; }
    public List<RefundEntry> getRefunds() { return refunds; }
    public void setRefunds(List<RefundEntry> refunds) { this.refunds = refunds; }

    public static class RefundEntry {
        private Long id;
        private String status;
        private BigDecimal amount;

        public Long getId() { return id; }
        public void setId(Long id) { this.id = id; }
        public String getStatus() { return status; }
        public void setStatus(String status) { this.status = status; }
        public BigDecimal getAmount() { return amount; }
        public void setAmount(BigDecimal amount) { this.amount = amount; }
    }
}
