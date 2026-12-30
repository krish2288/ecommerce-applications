package com.ecommerce.catalog.repository;

import com.ecommerce.catalog.dto.ProductNameSearch;
import com.ecommerce.catalog.entity.Product;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.math.BigDecimal;
import java.util.List;
import java.util.Optional;

@Repository
public interface ProductRepository extends JpaRepository<Product, Long> {

    interface ProductLockState {
        Long getCategoryId();
        Product.ProductStatus getStatus();
    }

    /**
     * Acquires a pessimistic write lock on the product row before state or category changes.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM Product p WHERE p.id = :id")
    Optional<Product> findByIdForUpdate(@Param("id") Long id);

    /**
     * Reads scalar category/status fields without caching the Product entity in L1 context
     * so category lock acquisition always precedes product row locking cleanly.
     */
    @Query("SELECT p.categoryId AS categoryId, p.status AS status FROM Product p WHERE p.id = :id")
    Optional<ProductLockState> findLockStateById(@Param("id") Long id);

    /**
     * Performs an authoritative locking read for active products referencing a category under
     * MySQL REPEATABLE READ so concurrent inserts/reactivations cannot hide in an old snapshot.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM Product p WHERE p.categoryId = :categoryId AND p.status = :status")
    List<Product> findByCategoryIdAndStatusForUpdate(
            @Param("categoryId") Long categoryId,
            @Param("status") Product.ProductStatus status,
            Pageable pageable);

    List<ProductNameSearch.Match> findByStatusAndNameContainingIgnoreCaseOrderByIdAsc(
            Product.ProductStatus status, String keyword, Pageable pageable);

    Optional<Product> findBySku(String sku);

    boolean existsBySku(String sku);

    boolean existsByCategoryIdAndStatus(Long categoryId, Product.ProductStatus status);

    Page<Product> findByCategoryIdAndStatus(Long categoryId, Product.ProductStatus status, Pageable pageable);

    Page<Product> findByStatus(Product.ProductStatus status, Pageable pageable);

    @Query("SELECT p FROM Product p WHERE p.status = com.ecommerce.catalog.entity.Product$ProductStatus.ACTIVE AND " +
           "(LOWER(p.name) LIKE LOWER(CONCAT('%', :keyword, '%')) OR " +
           "LOWER(p.description) LIKE LOWER(CONCAT('%', :keyword, '%')) OR " +
           "LOWER(p.brand) LIKE LOWER(CONCAT('%', :keyword, '%')))")
    Page<Product> searchProducts(@Param("keyword") String keyword, Pageable pageable);

    @Query("SELECT p FROM Product p WHERE p.status = com.ecommerce.catalog.entity.Product$ProductStatus.ACTIVE AND " +
           "(:categoryId IS NULL OR p.categoryId = :categoryId) AND " +
           "(:brand IS NULL OR LOWER(p.brand) = LOWER(:brand)) AND " +
           "(:minPrice IS NULL OR p.finalPrice >= :minPrice) AND " +
           "(:maxPrice IS NULL OR p.finalPrice <= :maxPrice)")
    Page<Product> findFilteredProducts(
            @Param("categoryId") Long categoryId,
            @Param("brand") String brand,
            @Param("minPrice") BigDecimal minPrice,
            @Param("maxPrice") BigDecimal maxPrice,
            Pageable pageable);

    @Query("SELECT p FROM Product p WHERE p.status = com.ecommerce.catalog.entity.Product$ProductStatus.ACTIVE ORDER BY p.rating DESC")
    List<Product> findTopRatedProducts(Pageable pageable);
}
