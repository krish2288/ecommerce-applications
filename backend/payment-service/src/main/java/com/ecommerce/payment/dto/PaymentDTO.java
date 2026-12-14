package com.ecommerce.payment.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;

/**
 * Payment response contract, request payloads, and nested transaction/refund history summaries.
 */
@Schema(description = "Payment summary and simulated gateway metadata (non-production simulation)")
public class PaymentDTO {

    private Long id;
    private String paymentReference;
    private Long orderId;
    private Long customerId;
    private BigDecimal amount;
    private String currency;
    private BigDecimal refundedAmount;
    private BigDecimal refundableBalance;
    private String paymentMethod;
    private String status;
    private String gatewayTransactionId;

    @Schema(description = "True when processed via the local simulated gateway rather than a real provider")
    private boolean simulated;

    private String provider;
    private String eventDispatchStatus;
    private String eventError;
    private LocalDateTime transactionDate;
    private String failureReason;
    private LocalDateTime createdAt;
    private List<TransactionDTO> transactions;
    private List<RefundDTO> refunds;

    public static class ProcessPaymentRequest {

        @NotNull(message = "Order ID is required")
        private Long orderId;

        @DecimalMin(value = "0.01", message = "Amount must be greater than 0")
        @Digits(integer = 8, fraction = 2, message = "Amount must have at most 8 integer digits and 2 decimals")
        private BigDecimal amount;

        @Size(min = 3, max = 3, message = "Currency must be a 3-letter ISO code")
        private String currency;

        @NotBlank(message = "Payment method is required")
        private String paymentMethod;

        @Size(max = 128, message = "Idempotency key must not exceed 128 characters")
        private String idempotencyKey;

        @Schema(description = "Restricted ADMIN-only simulation override (SUCCEED, FAIL, TIMEOUT)")
        private String simulatedOutcome;

        public Long getOrderId() { return orderId; }
        public void setOrderId(Long orderId) { this.orderId = orderId; }
        public BigDecimal getAmount() { return amount; }
        public void setAmount(BigDecimal amount) { this.amount = amount; }
        public String getCurrency() { return currency; }
        public void setCurrency(String currency) { this.currency = currency; }
        public String getPaymentMethod() { return paymentMethod; }
        public void setPaymentMethod(String paymentMethod) { this.paymentMethod = paymentMethod; }
        public String getIdempotencyKey() { return idempotencyKey; }
        public void setIdempotencyKey(String idempotencyKey) { this.idempotencyKey = idempotencyKey; }
        public String getSimulatedOutcome() { return simulatedOutcome; }
        public void setSimulatedOutcome(String simulatedOutcome) { this.simulatedOutcome = simulatedOutcome; }
    }

    public static class RefundRequest {

        @DecimalMin(value = "0.01", message = "Refund amount must be greater than 0")
        @Digits(integer = 8, fraction = 2, message = "Refund amount must have at most 8 integer digits and 2 decimals")
        private BigDecimal amount;

        @NotBlank(message = "Refund reason is required")
        @Size(max = 500, message = "Refund reason must not exceed 500 characters")
        private String reason;

        @Size(max = 128, message = "Idempotency key must not exceed 128 characters")
        private String idempotencyKey;

        @Schema(description = "Restricted ADMIN-only simulation override (SUCCEED, FAIL)")
        private String simulatedOutcome;

        public BigDecimal getAmount() { return amount; }
        public void setAmount(BigDecimal amount) { this.amount = amount; }
        public String getReason() { return reason; }
        public void setReason(String reason) { this.reason = reason; }
        public String getIdempotencyKey() { return idempotencyKey; }
        public void setIdempotencyKey(String idempotencyKey) { this.idempotencyKey = idempotencyKey; }
        public String getSimulatedOutcome() { return simulatedOutcome; }
        public void setSimulatedOutcome(String simulatedOutcome) { this.simulatedOutcome = simulatedOutcome; }
    }

    public static class TransactionDTO {
        private Long id;
        private String transactionReference;
        private String gatewayTransactionId;
        private String transactionType;
        private Integer attemptNumber;
        private BigDecimal amount;
        private String currency;
        private String paymentMethod;
        private String status;
        private boolean simulated;
        private String failureReason;
        private LocalDateTime createdAt;

        public Long getId() { return id; }
        public void setId(Long id) { this.id = id; }
        public String getTransactionReference() { return transactionReference; }
        public void setTransactionReference(String transactionReference) { this.transactionReference = transactionReference; }
        public String getGatewayTransactionId() { return gatewayTransactionId; }
        public void setGatewayTransactionId(String gatewayTransactionId) { this.gatewayTransactionId = gatewayTransactionId; }
        public String getTransactionType() { return transactionType; }
        public void setTransactionType(String transactionType) { this.transactionType = transactionType; }
        public Integer getAttemptNumber() { return attemptNumber; }
        public void setAttemptNumber(Integer attemptNumber) { this.attemptNumber = attemptNumber; }
        public BigDecimal getAmount() { return amount; }
        public void setAmount(BigDecimal amount) { this.amount = amount; }
        public String getCurrency() { return currency; }
        public void setCurrency(String currency) { this.currency = currency; }
        public String getPaymentMethod() { return paymentMethod; }
        public void setPaymentMethod(String paymentMethod) { this.paymentMethod = paymentMethod; }
        public String getStatus() { return status; }
        public void setStatus(String status) { this.status = status; }
        public boolean isSimulated() { return simulated; }
        public void setSimulated(boolean simulated) { this.simulated = simulated; }
        public String getFailureReason() { return failureReason; }
        public void setFailureReason(String failureReason) { this.failureReason = failureReason; }
        public LocalDateTime getCreatedAt() { return createdAt; }
        public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
    }

    public static class RefundDTO {
        private Long id;
        private String refundReference;
        private Long paymentId;
        private Long orderId;
        private BigDecimal amount;
        private String currency;
        private String status;
        private String reason;
        private String gatewayRefundId;
        private boolean simulated;
        private String failureReason;
        private LocalDateTime createdAt;

        public Long getId() { return id; }
        public void setId(Long id) { this.id = id; }
        public String getRefundReference() { return refundReference; }
        public void setRefundReference(String refundReference) { this.refundReference = refundReference; }
        public Long getPaymentId() { return paymentId; }
        public void setPaymentId(Long paymentId) { this.paymentId = paymentId; }
        public Long getOrderId() { return orderId; }
        public void setOrderId(Long orderId) { this.orderId = orderId; }
        public BigDecimal getAmount() { return amount; }
        public void setAmount(BigDecimal amount) { this.amount = amount; }
        public String getCurrency() { return currency; }
        public void setCurrency(String currency) { this.currency = currency; }
        public String getStatus() { return status; }
        public void setStatus(String status) { this.status = status; }
        public String getReason() { return reason; }
        public void setReason(String reason) { this.reason = reason; }
        public String getGatewayRefundId() { return gatewayRefundId; }
        public void setGatewayRefundId(String gatewayRefundId) { this.gatewayRefundId = gatewayRefundId; }
        public boolean isSimulated() { return simulated; }
        public void setSimulated(boolean simulated) { this.simulated = simulated; }
        public String getFailureReason() { return failureReason; }
        public void setFailureReason(String failureReason) { this.failureReason = failureReason; }
        public LocalDateTime getCreatedAt() { return createdAt; }
        public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
    }

    public static class FulfillmentFenceRequest {
        @NotBlank(message = "Fulfillment fence token is required")
        @Size(max = 64, message = "Fulfillment fence token must not exceed 64 characters")
        private String fenceToken;

        private Boolean committed;

        public String getFenceToken() { return fenceToken; }
        public void setFenceToken(String fenceToken) { this.fenceToken = fenceToken; }
        public Boolean getCommitted() { return committed; }
        public void setCommitted(Boolean committed) { this.committed = committed; }
    }

    public static class AdminRefundOperationLookupDTO {
        private boolean found;
        private boolean usedOnDifferentPayment;
        private Long paymentId;
        private String idempotencyKey;
        private RefundDTO refund;

        public boolean isFound() { return found; }
        public void setFound(boolean found) { this.found = found; }
        public boolean isUsedOnDifferentPayment() { return usedOnDifferentPayment; }
        public void setUsedOnDifferentPayment(boolean usedOnDifferentPayment) {
            this.usedOnDifferentPayment = usedOnDifferentPayment;
        }
        public Long getPaymentId() { return paymentId; }
        public void setPaymentId(Long paymentId) { this.paymentId = paymentId; }
        public String getIdempotencyKey() { return idempotencyKey; }
        public void setIdempotencyKey(String idempotencyKey) { this.idempotencyKey = idempotencyKey; }
        public RefundDTO getRefund() { return refund; }
        public void setRefund(RefundDTO refund) { this.refund = refund; }
    }

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getPaymentReference() { return paymentReference; }
    public void setPaymentReference(String paymentReference) { this.paymentReference = paymentReference; }
    public Long getOrderId() { return orderId; }
    public void setOrderId(Long orderId) { this.orderId = orderId; }
    public Long getCustomerId() { return customerId; }
    public void setCustomerId(Long customerId) { this.customerId = customerId; }
    public BigDecimal getAmount() { return amount; }
    public void setAmount(BigDecimal amount) { this.amount = amount; }
    public String getCurrency() { return currency; }
    public void setCurrency(String currency) { this.currency = currency; }
    public BigDecimal getRefundedAmount() { return refundedAmount; }
    public void setRefundedAmount(BigDecimal refundedAmount) { this.refundedAmount = refundedAmount; }
    public BigDecimal getRefundableBalance() { return refundableBalance; }
    public void setRefundableBalance(BigDecimal refundableBalance) { this.refundableBalance = refundableBalance; }
    public String getPaymentMethod() { return paymentMethod; }
    public void setPaymentMethod(String paymentMethod) { this.paymentMethod = paymentMethod; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public String getGatewayTransactionId() { return gatewayTransactionId; }
    public void setGatewayTransactionId(String gatewayTransactionId) { this.gatewayTransactionId = gatewayTransactionId; }
    public boolean isSimulated() { return simulated; }
    public void setSimulated(boolean simulated) { this.simulated = simulated; }
    public String getProvider() { return provider; }
    public void setProvider(String provider) { this.provider = provider; }
    public String getEventDispatchStatus() { return eventDispatchStatus; }
    public void setEventDispatchStatus(String eventDispatchStatus) { this.eventDispatchStatus = eventDispatchStatus; }
    public String getEventError() { return eventError; }
    public void setEventError(String eventError) { this.eventError = eventError; }
    public LocalDateTime getTransactionDate() { return transactionDate; }
    public void setTransactionDate(LocalDateTime transactionDate) { this.transactionDate = transactionDate; }
    public String getFailureReason() { return failureReason; }
    public void setFailureReason(String failureReason) { this.failureReason = failureReason; }
    public LocalDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
    public List<TransactionDTO> getTransactions() { return transactions; }
    public void setTransactions(List<TransactionDTO> transactions) { this.transactions = transactions; }
    public List<RefundDTO> getRefunds() { return refunds; }
    public void setRefunds(List<RefundDTO> refunds) { this.refunds = refunds; }
}
