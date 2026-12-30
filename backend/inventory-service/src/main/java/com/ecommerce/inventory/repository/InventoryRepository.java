package com.ecommerce.inventory.repository;

import com.ecommerce.inventory.dto.InventoryTotals;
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
                   OR LOCATE(LOWER(:search), LOWER(i.sku)) > 0
                   OR LOCATE(LOWER(:search), LOWER(i.warehouseLocation)) > 0
                   OR i.productId IN :matchedIds)
              AND (:warehouse IS NULL OR LOWER(TRIM(i.warehouseLocation)) = LOWER(:warehouse))
              AND (:status = 'ALL'
                   OR (:status = 'LOW_STOCK' AND i.availableQuantity BETWEEN 1 AND i.reorderLevel)
                   OR (:status = 'OUT_OF_STOCK' AND i.availableQuantity = 0)
                   OR (:status = 'IN_STOCK' AND i.availableQuantity > i.reorderLevel))
            """)
    Page<Inventory> findPaged(@Param("search") String search, @Param("matchedIds") List<Long> matchedIds,
                              @Param("warehouse") String warehouse, @Param("status") String status,
                              Pageable pageable);

    @Query("""
            SELECT new com.ecommerce.inventory.dto.InventoryTotals(
                COUNT(i), COUNT(CASE WHEN i.availableQuantity > i.reorderLevel THEN 1 END),
                COUNT(CASE WHEN i.availableQuantity BETWEEN 1 AND i.reorderLevel THEN 1 END),
                COUNT(CASE WHEN i.availableQuantity = 0 THEN 1 END),
                COALESCE(SUM(i.availableQuantity), 0L), COALESCE(SUM(i.reservedQuantity), 0L))
            FROM Inventory i
            """)
    InventoryTotals totals();

    @Query("SELECT DISTINCT TRIM(i.warehouseLocation) FROM Inventory i WHERE TRIM(i.warehouseLocation) <> ''")
    List<String> warehouses();

    @Query("SELECT i.productId FROM Inventory i WHERE i.productId IN :ids")
    List<Long> provisionedIds(@Param("ids") List<Long> ids);
}
