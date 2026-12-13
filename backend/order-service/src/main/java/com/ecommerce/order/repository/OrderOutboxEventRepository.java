package com.ecommerce.order.repository;

import com.ecommerce.order.entity.OrderOutboxEvent;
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
public interface OrderOutboxEventRepository extends JpaRepository<OrderOutboxEvent, Long> {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT e FROM OrderOutboxEvent e WHERE e.id = :id")
    Optional<OrderOutboxEvent> findByIdForUpdate(@Param("id") Long id);

    List<OrderOutboxEvent> findTop50ByStatusInAndNextRetryAtLessThanEqualOrderByIdAsc(
            Collection<OrderOutboxEvent.OutboxStatus> statuses,
            LocalDateTime now);

    List<OrderOutboxEvent> findByAggregateIdAndEventType(Long aggregateId, String eventType);
}
