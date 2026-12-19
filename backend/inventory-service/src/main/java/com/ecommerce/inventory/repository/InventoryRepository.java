package com.ecommerce.inventory.repository;

import com.ecommerce.inventory.entity.Inventory;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface InventoryRepository extends JpaRepository<Inventory, Long> {

    Optional<Inventory> findByProductId(Long productId);

    // Acquire a row-level write lock so concurrent reservations and deductions execute serially.
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT i FROM Inventory i WHERE i.productId = :productId")
    Optional<Inventory> findByProductIdForUpdate(@Param("productId") Long productId);

    boolean existsByProductId(Long productId);

    @Query("SELECT i FROM Inventory i WHERE i.availableQuantity <= i.reorderLevel AND i.availableQuantity > 0")
    List<Inventory> findLowStockItems();

    @Query("""
            SELECT i FROM Inventory i
            WHERE (:search IS NULL
                   OR LOWER(i.sku) LIKE LOWER(CONCAT('%', :search, '%'))
                   OR LOWER(COALESCE(i.warehouseLocation, '')) LIKE LOWER(CONCAT('%', :search, '%')))
              AND (:lowStockOnly = false
                   OR (i.availableQuantity <= i.reorderLevel AND i.availableQuantity > 0))
            """)
    Page<Inventory> findPaged(
            @Param("search") String search,
            @Param("lowStockOnly") boolean lowStockOnly,
            Pageable pageable);
}
