package com.ecommerce.order.repository;

import com.ecommerce.order.entity.Order;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/**
 * Persistence gateway for {@link Order} aggregates, supporting batch-friendly pagination,
 * idempotency lookups, and pessimistic row locking during lifecycle transitions.
 */
@Repository
public interface OrderRepository extends JpaRepository<Order, Long> {

    @EntityGraph(attributePaths = "items")
    Optional<Order> findWithItemsById(Long id);

    @EntityGraph(attributePaths = "items")
    Optional<Order> findWithItemsByOrderNumber(String orderNumber);

    Optional<Order> findByOrderNumber(String orderNumber);

    /**
     * Acquires a pessimistic write lock on the order row before state mutations so
     * concurrent Kafka consumer events or HTTP cancellations cannot race or double-compensate.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT o FROM Order o LEFT JOIN FETCH o.items WHERE o.id = :id")
    Optional<Order> findByIdForUpdate(@Param("id") Long id);

    @EntityGraph(attributePaths = "items")
    Optional<Order> findByCustomerIdAndIdempotencyKey(Long customerId, String idempotencyKey);

    Page<Order> findByCustomerIdOrderByCreatedAtDesc(Long customerId, Pageable pageable);

    Page<Order> findAllByOrderByCreatedAtDesc(Pageable pageable);

    List<Order> findByOrderStatus(Order.OrderStatus status);

    interface OrderStatusCount {
        Order.OrderStatus getStatus();
        long getCount();
    }

    @Query("SELECT o.orderStatus AS status, COUNT(o) AS count FROM Order o GROUP BY o.orderStatus")
    List<OrderStatusCount> countGroupedByOrderStatus();
}
