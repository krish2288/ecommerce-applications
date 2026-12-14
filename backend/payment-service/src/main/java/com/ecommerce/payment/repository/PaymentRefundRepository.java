package com.ecommerce.payment.repository;

import com.ecommerce.payment.entity.PaymentRefund;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

/**
 * Repository for persisted payment refund records.
 */
@Repository
public interface PaymentRefundRepository extends JpaRepository<PaymentRefund, Long> {

    Optional<PaymentRefund> findByPaymentIdAndIdempotencyKey(Long paymentId, String idempotencyKey);

    Optional<PaymentRefund> findFirstByIdempotencyKey(String idempotencyKey);

    boolean existsByPaymentIdAndStatus(Long paymentId, PaymentRefund.RefundStatus status);

    List<PaymentRefund> findByPaymentIdOrderByCreatedAtDesc(Long paymentId);

    List<PaymentRefund> findByPaymentIdInOrderByCreatedAtDesc(Collection<Long> paymentIds);
}
