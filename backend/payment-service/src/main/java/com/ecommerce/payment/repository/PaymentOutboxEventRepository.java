package com.ecommerce.payment.repository;

import com.ecommerce.payment.entity.PaymentOutboxEvent;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface PaymentOutboxEventRepository extends JpaRepository<PaymentOutboxEvent, Long> {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT e FROM PaymentOutboxEvent e WHERE e.id = :id")
    Optional<PaymentOutboxEvent> findByIdForUpdate(@Param("id") Long id);

    Optional<PaymentOutboxEvent> findByEventId(String eventId);

    List<PaymentOutboxEvent> findByAggregateIdAndEventType(Long aggregateId, String eventType);

    List<PaymentOutboxEvent> findTop50ByStatusInAndNextRetryAtLessThanEqualOrderByIdAsc(
            Collection<PaymentOutboxEvent.OutboxStatus> statuses,
            LocalDateTime now);
}
