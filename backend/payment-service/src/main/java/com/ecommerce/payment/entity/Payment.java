package com.ecommerce.payment.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.math.BigDecimal;
import java.time.LocalDateTime;

/**
 * Represents the authoritative payment record for a single order, including
 * its refunded balance, simulated gateway attribution, and Kafka dispatch state.
 */
@Entity
@Table(name = "payments")
public class Payment {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "payment_reference", nullable = false, unique = true, length = 50)
    private String paymentReference;

    @Column(name = "order_id", nullable = false, unique = true)
    private Long orderId;

    @Column(name = "customer_id", nullable = false)
    private Long customerId;

    @Column(nullable = false, precision = 10, scale = 2)
    private BigDecimal amount;

    @Column(nullable = false, length = 3)
    private String currency = "USD";

    @Column(name = "refunded_amount", nullable = false, precision = 10, scale = 2)
    private BigDecimal refundedAmount = BigDecimal.ZERO;

    @Enumerated(EnumType.STRING)
    @JdbcTypeCode(SqlTypes.VARCHAR)
    @Column(name = "payment_method", nullable = false, length = 30)
    private PaymentMethod paymentMethod;

    @Enumerated(EnumType.STRING)
    @JdbcTypeCode(SqlTypes.VARCHAR)
    @Column(nullable = false, length = 30)
    private PaymentStatus status = PaymentStatus.INITIATED;

    @Column(name = "transaction_date")
    private LocalDateTime transactionDate;

    @Column(name = "failure_reason", length = 500)
    private String failureReason;

    @Column(name = "idempotency_key", length = 128)
    private String idempotencyKey;

    @Column(name = "request_hash", length = 64)
    private String requestHash;

    @Column(name = "gateway_transaction_id", length = 100)
    private String gatewayTransactionId;

    @Column(name = "active_attempt_reference", length = 64)
    private String activeAttemptReference;

    @Column(name = "claim_acquired", nullable = false)
    private boolean claimAcquired = false;

    @Column(name = "fulfillment_fence_token", length = 64)
    private String fulfillmentFenceToken;

    @Column(name = "fulfillment_fence_expires_at")
    private LocalDateTime fulfillmentFenceExpiresAt;

    @Column(name = "fulfillment_committed", nullable = false)
    private boolean fulfillmentCommitted = false;

    @Column(name = "fulfillment_version", nullable = false)
    private long fulfillmentVersion = 0L;

    @Column(nullable = false)
    private boolean simulated = true;

    @Enumerated(EnumType.STRING)
    @JdbcTypeCode(SqlTypes.VARCHAR)
    @Column(name = "event_dispatch_status", nullable = false, length = 30)
    private EventDispatchStatus eventDispatchStatus = EventDispatchStatus.PENDING;

    @Column(name = "last_event_id", length = 64)
    private String lastEventId;

    @Column(name = "event_error", length = 500)
    private String eventError;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;

    public enum PaymentMethod {
        CARD, UPI, NET_BANKING, CASH_ON_DELIVERY
    }

    /**
     * Explicit payment lifecycle covering initiation, gateway outcomes, retries, and refunds.
     */
    public enum PaymentStatus {
        INITIATED,
        PENDING,
        PROCESSING,
        COMPLETED,
        FAILED,
        UNKNOWN,
        REFUND_PENDING,
        PARTIALLY_REFUNDED,
        REFUNDED,
        REFUND_FAILED
    }

    /**
     * Tracks whether the latest logical order payment event reached Kafka cleanly.
     */
    public enum EventDispatchStatus {
        PENDING,
        SENT,
        FAILED,
        NOT_REQUIRED
    }

    @PrePersist
    protected void onCreate() {
        LocalDateTime now = LocalDateTime.now();
        this.createdAt = now;
        this.updatedAt = now;
    }

    @PreUpdate
    protected void onUpdate() {
        this.updatedAt = LocalDateTime.now();
    }

    public BigDecimal getRefundableBalance() {
        BigDecimal refunded = refundedAmount != null ? refundedAmount : BigDecimal.ZERO;
        return amount.subtract(refunded);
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

    public PaymentMethod getPaymentMethod() { return paymentMethod; }
    public void setPaymentMethod(PaymentMethod paymentMethod) { this.paymentMethod = paymentMethod; }

    public PaymentStatus getStatus() { return status; }
    public void setStatus(PaymentStatus status) { this.status = status; }

    public LocalDateTime getTransactionDate() { return transactionDate; }
    public void setTransactionDate(LocalDateTime transactionDate) { this.transactionDate = transactionDate; }

    public String getFailureReason() { return failureReason; }
    public void setFailureReason(String failureReason) { this.failureReason = failureReason; }

    public String getIdempotencyKey() { return idempotencyKey; }
    public void setIdempotencyKey(String idempotencyKey) { this.idempotencyKey = idempotencyKey; }

    public String getRequestHash() { return requestHash; }
    public void setRequestHash(String requestHash) { this.requestHash = requestHash; }

    public String getGatewayTransactionId() { return gatewayTransactionId; }
    public void setGatewayTransactionId(String gatewayTransactionId) { this.gatewayTransactionId = gatewayTransactionId; }

    public String getActiveAttemptReference() { return activeAttemptReference; }
    public void setActiveAttemptReference(String activeAttemptReference) {
        this.activeAttemptReference = activeAttemptReference;
    }

    public boolean isClaimAcquired() { return claimAcquired; }
    public void setClaimAcquired(boolean claimAcquired) { this.claimAcquired = claimAcquired; }

    public String getFulfillmentFenceToken() { return fulfillmentFenceToken; }
    public void setFulfillmentFenceToken(String fulfillmentFenceToken) {
        this.fulfillmentFenceToken = fulfillmentFenceToken;
    }

    public LocalDateTime getFulfillmentFenceExpiresAt() { return fulfillmentFenceExpiresAt; }
    public void setFulfillmentFenceExpiresAt(LocalDateTime fulfillmentFenceExpiresAt) {
        this.fulfillmentFenceExpiresAt = fulfillmentFenceExpiresAt;
    }

    public boolean isFulfillmentCommitted() { return fulfillmentCommitted; }
    public void setFulfillmentCommitted(boolean fulfillmentCommitted) {
        this.fulfillmentCommitted = fulfillmentCommitted;
    }

    public long getFulfillmentVersion() { return fulfillmentVersion; }
    public void setFulfillmentVersion(long fulfillmentVersion) {
        this.fulfillmentVersion = fulfillmentVersion;
    }

    public boolean isSimulated() { return simulated; }
    public void setSimulated(boolean simulated) { this.simulated = simulated; }

    public EventDispatchStatus getEventDispatchStatus() { return eventDispatchStatus; }
    public void setEventDispatchStatus(EventDispatchStatus eventDispatchStatus) {
        this.eventDispatchStatus = eventDispatchStatus;
    }

    public String getLastEventId() { return lastEventId; }
    public void setLastEventId(String lastEventId) { this.lastEventId = lastEventId; }

    public String getEventError() { return eventError; }
    public void setEventError(String eventError) { this.eventError = eventError; }

    public LocalDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }

    public LocalDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(LocalDateTime updatedAt) { this.updatedAt = updatedAt; }
}
