package com.ecommerce.inventory.repository;

import com.ecommerce.inventory.entity.InventoryReservation;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface InventoryReservationRepository extends JpaRepository<InventoryReservation, Long> {

    Optional<InventoryReservation> findByReservationKey(String reservationKey);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM InventoryReservation r WHERE r.reservationKey = :reservationKey")
    Optional<InventoryReservation> findByReservationKeyForUpdate(@Param("reservationKey") String reservationKey);

    List<InventoryReservation> findByOrderIdOrderByIdAsc(Long orderId);
}
