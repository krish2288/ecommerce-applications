package com.ecommerce.catalog.service;

import com.ecommerce.catalog.dto.CategoryDTO;
import com.ecommerce.catalog.dto.ProductDTO;
import com.ecommerce.catalog.dto.ProductNameSearch;
import com.ecommerce.catalog.entity.Category;
import com.ecommerce.catalog.entity.Product;
import com.ecommerce.catalog.exception.DuplicateResourceException;
import com.ecommerce.catalog.exception.InvalidRequestException;
import com.ecommerce.catalog.repository.CategoryRepository;
import com.ecommerce.catalog.repository.ProductRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Real MySQL 8 InnoDB (REPEATABLE READ) + Flyway concurrency integration tests
 * verifying category-assignment vs category-deactivation locking, authoritative
 * current reads, deadlock freedom, inactive-category update rejection, and
 * concurrent case-insensitive uniqueness enforcement.
 */
@Tag("mysql-concurrency")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class CatalogServiceMySqlConcurrencyTest {

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        String host = System.getProperty("qa.mysql.host", "127.0.0.1");
        String port = System.getProperty("qa.mysql.port", "3307");
        String user = System.getProperty("qa.mysql.user", "root");
        String pass = System.getProperty("qa.mysql.password", "BrevikQaMysql2026!");
        registry.add("spring.datasource.url", () ->
                "jdbc:mysql://" + host + ":" + port + "/ecommerce_catalog_qa?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC");
        registry.add("spring.datasource.username", () -> user);
        registry.add("spring.datasource.password", () -> pass);
        registry.add("spring.flyway.clean-disabled", () -> "true");
        registry.add("jwt.secret", () -> "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=");
    }

    @Autowired
    private ProductService productService;

    @Autowired
    private CategoryRepository categoryRepository;

    @Autowired
    private ProductRepository productRepository;

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    @Transactional
    void inventoryNameSearchFiltersBeforeLimitingAndNeverTruncatesSilently(@Autowired JdbcTemplate jdbc) {
        String group = "Stock-" + suffix();
        Long categoryId = createFreshCategory(group).getId();
        String insert = """
                INSERT INTO products (sku, name, description, category_id, price, discount_percentage, final_price, status, created_at)
                VALUES (?, ?, ?, ?, 1, 0, 1, ?, CURRENT_TIMESTAMP)
                """;
        List<Object[]> rows = new ArrayList<>();
        String special = group + " 50%_Studio";
        for (int i = 0; i < 500; i++) {
            rows.add(new Object[]{group + "-" + i, group + " 500XStudio " + i, special, categoryId, "ACTIVE"});
        }
        jdbc.batchUpdate(insert, rows);
        assertThat(productService.findProductNames(group).matches()).hasSize(500);
        jdbc.update(insert, group + "-last", special, null, categoryId, "ACTIVE");
        jdbc.update(insert, group + "-hidden", special, null, categoryId, "INACTIVE");

        var exact = productService.findProductNames("  " + group + " 50%_studio  ");
        assertThat(exact.tooMany()).isFalse();
        assertThat(exact.matches()).extracting(ProductNameSearch.Match::name).containsExactly(special);
        var broad = productService.findProductNames(group);
        assertThat(broad.tooMany()).isTrue();
        assertThat(broad.matches()).isEmpty();
    }

    @Test
    void repeatableReadSnapshot_deleteCategoryObservesCommittedProductWithoutStaleSnapshot() throws Exception {
        CategoryDTO category = createFreshCategory("QA-RR-" + suffix());

        TransactionTemplate repeatableReadTx = new TransactionTemplate(transactionManager);
        repeatableReadTx.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);

        CountDownLatch snapshotEstablished = new CountDownLatch(1);
        CountDownLatch productCommitted = new CountDownLatch(1);
        AtomicReference<Throwable> deleteFailure = new AtomicReference<>();

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> deleteFuture = pool.submit(() -> {
                try {
                    repeatableReadTx.executeWithoutResult(status -> {
                        // Establish this transaction's MVCC REPEATABLE READ snapshot before T2 creates a product.
                        categoryRepository.findByStatus(Category.CategoryStatus.ACTIVE);
                        snapshotEstablished.countDown();
                        try {
                            assertThat(productCommitted.await(10, TimeUnit.SECONDS)).isTrue();
                        } catch (InterruptedException ex) {
                            Thread.currentThread().interrupt();
                            throw new RuntimeException(ex);
                        }
                        productService.deleteCategory(category.getId());
                    });
                } catch (Throwable t) {
                    deleteFailure.set(t);
                }
            });

            assertThat(snapshotEstablished.await(10, TimeUnit.SECONDS)).isTrue();

            // T2 assigns a new ACTIVE product to the category and commits before T1 calls deleteCategory.
            ProductDTO created = createFreshProduct(category.getId(), "QA-RR-" + suffix());
            assertThat(created.getStatus()).isEqualTo("ACTIVE");
            productCommitted.countDown();

            deleteFuture.get(15, TimeUnit.SECONDS);

            assertThat(deleteFailure.get())
                    .as("deleteCategory must perform an authoritative locking read and reject CATEGORY_IN_USE")
                    .isInstanceOf(InvalidRequestException.class);
            assertThat(((InvalidRequestException) deleteFailure.get()).getErrorCode())
                    .isEqualTo("CATEGORY_IN_USE");
            assertCategoryActiveInvariant(category.getId());
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void assignmentWinsAndDeactivationWins_bothOrdersEnforceActiveProductCategoryInvariant() throws Exception {
        // Order A: assignment holds category X lock first -> deactivation must block then reject CATEGORY_IN_USE.
        CategoryDTO catOrderA = createFreshCategory("QA-AWIN-" + suffix());
        TransactionTemplate txTemplate = new TransactionTemplate(transactionManager);
        txTemplate.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);

        CountDownLatch catLockHeldByAssignment = new CountDownLatch(1);
        CountDownLatch deactivateDispatched = new CountDownLatch(1);
        AtomicReference<Throwable> deactivateOutcomeA = new AtomicReference<>();

        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            Future<ProductDTO> assignFirst = pool.submit(() -> txTemplate.execute(status -> {
                entityManager.find(Category.class, catOrderA.getId(), LockModeType.PESSIMISTIC_WRITE);
                catLockHeldByAssignment.countDown();
                try {
                    assertThat(deactivateDispatched.await(10, TimeUnit.SECONDS)).isTrue();
                    Thread.sleep(150);
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new RuntimeException(ex);
                }
                return createFreshProduct(catOrderA.getId(), "QA-AWIN-" + suffix());
            }));

            assertThat(catLockHeldByAssignment.await(10, TimeUnit.SECONDS)).isTrue();
            Future<?> deactivateSecond = pool.submit(() -> {
                deactivateDispatched.countDown();
                try {
                    productService.deleteCategory(catOrderA.getId());
                } catch (Throwable t) {
                    deactivateOutcomeA.set(t);
                }
            });

            ProductDTO assigned = assignFirst.get(15, TimeUnit.SECONDS);
            deactivateSecond.get(15, TimeUnit.SECONDS);
            assertThat(assigned.getStatus()).isEqualTo("ACTIVE");
            assertThat(deactivateOutcomeA.get())
                    .isInstanceOf(InvalidRequestException.class)
                    .extracting(t -> ((InvalidRequestException) t).getErrorCode())
                    .isEqualTo("CATEGORY_IN_USE");
            assertCategoryActiveInvariant(catOrderA.getId());

            // Order B: deactivation holds category X lock first -> assignment must block then reject INACTIVE_CATEGORY.
            CategoryDTO catOrderB = createFreshCategory("QA-DWIN-" + suffix());
            CountDownLatch catLockHeldByDeactivate = new CountDownLatch(1);
            CountDownLatch assignDispatched = new CountDownLatch(1);
            AtomicReference<Throwable> assignOutcomeB = new AtomicReference<>();

            Future<?> deactivateFirst = pool.submit(() -> txTemplate.executeWithoutResult(status -> {
                entityManager.find(Category.class, catOrderB.getId(), LockModeType.PESSIMISTIC_WRITE);
                catLockHeldByDeactivate.countDown();
                try {
                    assertThat(assignDispatched.await(10, TimeUnit.SECONDS)).isTrue();
                    Thread.sleep(150);
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new RuntimeException(ex);
                }
                productService.deleteCategory(catOrderB.getId());
            }));

            assertThat(catLockHeldByDeactivate.await(10, TimeUnit.SECONDS)).isTrue();
            Future<?> assignSecond = pool.submit(() -> {
                assignDispatched.countDown();
                try {
                    createFreshProduct(catOrderB.getId(), "QA-DWIN-" + suffix());
                } catch (Throwable t) {
                    assignOutcomeB.set(t);
                }
            });

            deactivateFirst.get(15, TimeUnit.SECONDS);
            assignSecond.get(15, TimeUnit.SECONDS);
            assertThat(assignOutcomeB.get())
                    .isInstanceOf(InvalidRequestException.class)
                    .extracting(t -> ((InvalidRequestException) t).getErrorCode())
                    .isEqualTo("INACTIVE_CATEGORY");
            assertCategoryActiveInvariant(catOrderB.getId());

            // Stress race trials without scripted delays: neither side ever commits an invariant violation or deadlock.
            int assignmentWins = 0;
            int deactivationWins = 0;
            for (int i = 0; i < 12; i++) {
                CategoryDTO raceCat = createFreshCategory("QA-RACE-" + suffix());
                CyclicBarrier barrier = new CyclicBarrier(2);
                Future<?> createF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    return createFreshProduct(raceCat.getId(), "QA-RACE-" + suffix());
                });
                Future<?> deleteF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    productService.deleteCategory(raceCat.getId());
                    return true;
                });

                boolean createOk = outcomeSucceeded(createF);
                boolean deleteOk = outcomeSucceeded(deleteF);
                assertThat(createOk && deleteOk)
                        .as("createProduct and deleteCategory cannot both commit on trial %d", i)
                        .isFalse();
                assertThat(createOk || deleteOk)
                        .as("Exactly one operation must succeed cleanly with zero deadlock on trial %d", i)
                        .isTrue();
                if (createOk) {
                    assignmentWins++;
                } else {
                    deactivationWins++;
                }
                assertCategoryActiveInvariant(raceCat.getId());
            }
            assertThat(assignmentWins + deactivationWins).isEqualTo(12);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentReassignReactivateAndLastProductDeactivation_preventDeadlocksAndPreserveInvariant() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            // Reassignment vs target category deactivation (both orders).
            for (int trial = 0; trial < 10; trial++) {
                CategoryDTO sourceCat = createFreshCategory("QA-SRC-" + suffix());
                CategoryDTO targetCat = createFreshCategory("QA-TGT-" + suffix());
                ProductDTO product = createFreshProduct(sourceCat.getId(), "QA-MOV-" + suffix());

                CyclicBarrier barrier = new CyclicBarrier(2);
                Future<?> reassignF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    ProductDTO.UpdateRequest req = new ProductDTO.UpdateRequest();
                    req.setCategoryId(targetCat.getId());
                    return productService.updateProduct(product.getId(), req);
                });
                Future<?> deactivateTargetF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    productService.deleteCategory(targetCat.getId());
                    return true;
                });

                boolean reassignOk = outcomeSucceeded(reassignF);
                boolean deactivateOk = outcomeSucceeded(deactivateTargetF);
                assertThat(reassignOk ^ deactivateOk)
                        .as("Reassignment vs target deactivation must have single winner on trial %d", trial)
                        .isTrue();
                assertCategoryActiveInvariant(targetCat.getId());
            }

            // Product reactivation (categoryId omitted) vs category deactivation.
            for (int trial = 0; trial < 10; trial++) {
                CategoryDTO cat = createFreshCategory("QA-REACT-" + suffix());
                ProductDTO product = createFreshProduct(cat.getId(), "QA-INACT-" + suffix());
                productService.deleteProduct(product.getId());

                CyclicBarrier barrier = new CyclicBarrier(2);
                Future<?> reactivateF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    ProductDTO.UpdateRequest req = new ProductDTO.UpdateRequest();
                    req.setStatus("ACTIVE");
                    return productService.updateProduct(product.getId(), req);
                });
                Future<?> deactivateCatF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    productService.deleteCategory(cat.getId());
                    return true;
                });

                boolean reactivateOk = outcomeSucceeded(reactivateF);
                boolean deactivateOk = outcomeSucceeded(deactivateCatF);
                assertThat(reactivateOk ^ deactivateOk)
                        .as("Reactivation vs category deactivation must have single winner on trial %d", trial)
                        .isTrue();
                assertCategoryActiveInvariant(cat.getId());
            }

            // Deactivating last active product vs deleteCategory must never deadlock and always maintain invariant.
            for (int trial = 0; trial < 10; trial++) {
                CategoryDTO cat = createFreshCategory("QA-DEACT-" + suffix());
                ProductDTO product = createFreshProduct(cat.getId(), "QA-LAST-" + suffix());

                CyclicBarrier barrier = new CyclicBarrier(2);
                Future<?> deactivateProdF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    productService.deleteProduct(product.getId());
                    return true;
                });
                Future<?> deactivateCatF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    productService.deleteCategory(cat.getId());
                    return true;
                });

                boolean prodOk = outcomeSucceeded(deactivateProdF);
                outcomeSucceeded(deactivateCatF);
                assertThat(prodOk).isTrue();
                assertCategoryActiveInvariant(cat.getId());
            }

            // Sequential reactivation of an INACTIVE product whose category was already deactivated must reject.
            CategoryDTO closedCat = createFreshCategory("QA-CLOSED-" + suffix());
            ProductDTO inactiveProd = createFreshProduct(closedCat.getId(), "QA-CLOSED-P-" + suffix());
            productService.deleteProduct(inactiveProd.getId());
            productService.deleteCategory(closedCat.getId());

            ProductDTO.UpdateRequest reactivateReq = new ProductDTO.UpdateRequest();
            reactivateReq.setStatus("ACTIVE");
            assertThatThrownBy(() -> productService.updateProduct(inactiveProd.getId(), reactivateReq))
                    .isInstanceOf(InvalidRequestException.class)
                    .extracting(t -> ((InvalidRequestException) t).getErrorCode())
                    .isEqualTo("INACTIVE_CATEGORY");
            assertCategoryActiveInvariant(closedCat.getId());

            // Deterministic Order A/B for reassignment (reassign wins vs deactivation wins) and historical reads preserved.
            CategoryDTO origCat = createFreshCategory("QA-ORIG-" + suffix());
            CategoryDTO destWinCat = createFreshCategory("QA-DESTW-" + suffix());
            CategoryDTO destLoseCat = createFreshCategory("QA-DESTL-" + suffix());
            ProductDTO movableA = createFreshProduct(origCat.getId(), "QA-MOVA-" + suffix());
            ProductDTO movableB = createFreshProduct(origCat.getId(), "QA-MOVB-" + suffix());

            TransactionTemplate lockTx = new TransactionTemplate(transactionManager);
            lockTx.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
            CountDownLatch destWLocked = new CountDownLatch(1);
            CountDownLatch delDestWStarted = new CountDownLatch(1);
            AtomicReference<Throwable> delDestWError = new AtomicReference<>();

            Future<ProductDTO> reassignWinsF = pool.submit(() -> lockTx.execute(s -> {
                entityManager.find(Category.class, destWinCat.getId(), LockModeType.PESSIMISTIC_WRITE);
                destWLocked.countDown();
                try {
                    assertThat(delDestWStarted.await(10, TimeUnit.SECONDS)).isTrue();
                    Thread.sleep(150);
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new RuntimeException(ex);
                }
                ProductDTO.UpdateRequest req = new ProductDTO.UpdateRequest();
                req.setCategoryId(destWinCat.getId());
                return productService.updateProduct(movableA.getId(), req);
            }));
            assertThat(destWLocked.await(10, TimeUnit.SECONDS)).isTrue();
            Future<?> delDestWF = pool.submit(() -> {
                delDestWStarted.countDown();
                try {
                    productService.deleteCategory(destWinCat.getId());
                } catch (Throwable t) {
                    delDestWError.set(t);
                }
            });
            assertThat(reassignWinsF.get(15, TimeUnit.SECONDS).getCategoryId()).isEqualTo(destWinCat.getId());
            delDestWF.get(15, TimeUnit.SECONDS);
            assertThat(delDestWError.get())
                    .isInstanceOf(InvalidRequestException.class)
                    .extracting(t -> ((InvalidRequestException) t).getErrorCode())
                    .isEqualTo("CATEGORY_IN_USE");
            assertCategoryActiveInvariant(destWinCat.getId());

            CountDownLatch destLLocked = new CountDownLatch(1);
            CountDownLatch reassignLoseStarted = new CountDownLatch(1);
            AtomicReference<Throwable> reassignLoseError = new AtomicReference<>();
            Future<?> delDestWinsF = pool.submit(() -> lockTx.executeWithoutResult(s -> {
                entityManager.find(Category.class, destLoseCat.getId(), LockModeType.PESSIMISTIC_WRITE);
                destLLocked.countDown();
                try {
                    assertThat(reassignLoseStarted.await(10, TimeUnit.SECONDS)).isTrue();
                    Thread.sleep(150);
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new RuntimeException(ex);
                }
                productService.deleteCategory(destLoseCat.getId());
            }));
            assertThat(destLLocked.await(10, TimeUnit.SECONDS)).isTrue();
            Future<?> reassignLoseF = pool.submit(() -> {
                reassignLoseStarted.countDown();
                try {
                    ProductDTO.UpdateRequest req = new ProductDTO.UpdateRequest();
                    req.setCategoryId(destLoseCat.getId());
                    productService.updateProduct(movableB.getId(), req);
                } catch (Throwable t) {
                    reassignLoseError.set(t);
                }
            });
            delDestWinsF.get(15, TimeUnit.SECONDS);
            reassignLoseF.get(15, TimeUnit.SECONDS);
            assertThat(reassignLoseError.get())
                    .isInstanceOf(InvalidRequestException.class)
                    .extracting(t -> ((InvalidRequestException) t).getErrorCode())
                    .isEqualTo("INACTIVE_CATEGORY");
            assertThat(productService.getProductById(movableB.getId()).getCategoryId()).isEqualTo(origCat.getId());
            assertCategoryActiveInvariant(destLoseCat.getId());

            // Verify historical inactive product and category remain readable without losing metadata.
            assertThat(productService.getProductById(inactiveProd.getId()).getCategoryName())
                    .isEqualTo(closedCat.getName());
            assertThat(productService.getCategoryById(closedCat.getId()).getStatus()).isEqualTo("INACTIVE");
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void inactiveCategoryUpdate_rejectedBothSequentiallyAndConcurrently() throws Exception {
        CategoryDTO cat = createFreshCategory("QA-UPD-INACT-" + suffix());
        productService.deleteCategory(cat.getId());

        CategoryDTO.CreateRequest updateReq = new CategoryDTO.CreateRequest();
        updateReq.setName("QA-RENAMED-" + suffix());
        updateReq.setDescription("Should be rejected");

        assertThatThrownBy(() -> productService.updateCategory(cat.getId(), updateReq))
                .isInstanceOf(InvalidRequestException.class)
                .extracting(t -> ((InvalidRequestException) t).getErrorCode())
                .isEqualTo("INACTIVE_CATEGORY");

        Category persisted = categoryRepository.findById(cat.getId()).orElseThrow();
        assertThat(persisted.getName()).isEqualTo(cat.getName());
        assertThat(persisted.getStatus()).isEqualTo(Category.CategoryStatus.INACTIVE);

        // Concurrent update vs deleteCategory: if deleteCategory wins, update must reject INACTIVE_CATEGORY.
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            int updatedBeforeDelete = 0;
            int rejectedInactive = 0;
            for (int i = 0; i < 8; i++) {
                CategoryDTO target = createFreshCategory("QA-RACE-UPD-" + suffix());
                CyclicBarrier barrier = new CyclicBarrier(2);
                String renamed = "QA-RACE-REN-" + suffix();
                Future<Boolean> updF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    CategoryDTO.CreateRequest req = new CategoryDTO.CreateRequest();
                    req.setName(renamed);
                    req.setDescription("Updated");
                    productService.updateCategory(target.getId(), req);
                    return true;
                });
                Future<Boolean> delF = pool.submit(() -> {
                    barrier.await(10, TimeUnit.SECONDS);
                    productService.deleteCategory(target.getId());
                    return true;
                });

                delF.get(15, TimeUnit.SECONDS);
                try {
                    if (Boolean.TRUE.equals(updF.get(15, TimeUnit.SECONDS))) {
                        updatedBeforeDelete++;
                    }
                } catch (Exception ex) {
                    assertThat(ex.getCause())
                            .isInstanceOf(InvalidRequestException.class)
                            .extracting(t -> ((InvalidRequestException) t).getErrorCode())
                            .isEqualTo("INACTIVE_CATEGORY");
                    rejectedInactive++;
                }
            }
            assertThat(updatedBeforeDelete + rejectedInactive).isEqualTo(8);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentDuplicateCategoryNames_enforcesCaseInsensitiveUniquenessCleanly() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            // Concurrent create with differing case
            String uniqueName = "QA Unique Studio " + suffix();
            CyclicBarrier barrier = new CyclicBarrier(2);
            Future<CategoryDTO> f1 = pool.submit(() -> {
                barrier.await(10, TimeUnit.SECONDS);
                CategoryDTO.CreateRequest req = new CategoryDTO.CreateRequest();
                req.setName(uniqueName);
                return productService.createCategory(req);
            });
            Future<CategoryDTO> f2 = pool.submit(() -> {
                barrier.await(10, TimeUnit.SECONDS);
                CategoryDTO.CreateRequest req = new CategoryDTO.CreateRequest();
                req.setName(uniqueName.toLowerCase());
                return productService.createCategory(req);
            });

            List<Throwable> createErrors = new ArrayList<>();
            int createSuccesses = 0;
            for (Future<CategoryDTO> f : List.of(f1, f2)) {
                try {
                    f.get(15, TimeUnit.SECONDS);
                    createSuccesses++;
                } catch (Exception ex) {
                    createErrors.add(ex.getCause());
                }
            }
            assertThat(createSuccesses).isEqualTo(1);
            assertThat(createErrors).hasSize(1);
            assertThat(createErrors.get(0))
                    .isInstanceOf(DuplicateResourceException.class)
                    .extracting(t -> ((DuplicateResourceException) t).getErrorCode())
                    .isEqualTo("DUPLICATE_CATEGORY");

            // Concurrent rename of two distinct categories to the same case-insensitive name
            CategoryDTO cA = createFreshCategory("QA-DUP-A-" + suffix());
            CategoryDTO cB = createFreshCategory("QA-DUP-B-" + suffix());
            String collisionName = "QA Rename Target " + suffix();
            CyclicBarrier updBarrier = new CyclicBarrier(2);
            AtomicInteger updSuccesses = new AtomicInteger();
            List<Throwable> updErrors = new ArrayList<>();

            Future<?> u1 = pool.submit(() -> {
                updBarrier.await(10, TimeUnit.SECONDS);
                CategoryDTO.CreateRequest req = new CategoryDTO.CreateRequest();
                req.setName(collisionName);
                productService.updateCategory(cA.getId(), req);
                updSuccesses.incrementAndGet();
                return true;
            });
            Future<?> u2 = pool.submit(() -> {
                updBarrier.await(10, TimeUnit.SECONDS);
                CategoryDTO.CreateRequest req = new CategoryDTO.CreateRequest();
                req.setName(collisionName.toUpperCase());
                productService.updateCategory(cB.getId(), req);
                updSuccesses.incrementAndGet();
                return true;
            });

            for (Future<?> f : List.of(u1, u2)) {
                try {
                    f.get(15, TimeUnit.SECONDS);
                } catch (Exception ex) {
                    updErrors.add(ex.getCause());
                }
            }
            assertThat(updSuccesses.get()).isEqualTo(1);
            assertThat(updErrors).hasSize(1);
            assertThat(updErrors.get(0))
                    .isInstanceOf(DuplicateResourceException.class)
                    .extracting(t -> ((DuplicateResourceException) t).getErrorCode())
                    .isEqualTo("DUPLICATE_CATEGORY");
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void flywayV3_replacesUnmodifiedDemoSeedsAndPreservesCustomizations() throws Exception {
        // 1. Fresh DB migrated V1 -> V4 preserves IDs, SKUs, categories, images & localizes 31 demo prices to INR
        Product bk001 = productRepository.findBySku("BK-001").orElseThrow();
        assertThat(bk001.getId()).isEqualTo(16L);
        assertThat(bk001.getName()).isEqualTo("Readable Code Workbook");
        assertThat(bk001.getBrand()).isEqualTo("Brevik Press");
        assertThat(bk001.getDescription()).startsWith("Fictional demo catalog item:");
        assertThat(bk001.getImageUrl()).isEqualTo("/images/products/bk-001-readable-code-workbook.webp");
        assertThat(bk001.getPrice()).isEqualByComparingTo("790.00");
        assertThat(bk001.getFinalPrice()).isEqualByComparingTo("711.00");

        Product spt004 = productRepository.findBySku("SPT-004").orElseThrow();
        assertThat(spt004.getId()).isEqualTo(24L);
        assertThat(spt004.getName()).isEqualTo("Insulated Stainless Steel Water Bottle 1L");
        assertThat(spt004.getBrand()).isEqualTo("TrailVessel");
        assertThat(spt004.getDescription()).startsWith("Fictional demo catalog item:");
        assertThat(spt004.getImageUrl()).isEqualTo("/images/products/spt-004-stainless-steel-water-bottle.webp");
        assertThat(spt004.getPrice()).isEqualByComparingTo("1099.00");

        Product elec001 = productRepository.findBySku("ELEC-001").orElseThrow();
        assertThat(elec001.getId()).isEqualTo(1L);
        assertThat(elec001.getPrice()).isEqualByComparingTo("6990.00");
        assertThat(elec001.getFinalPrice()).isEqualByComparingTo("6291.00");
        assertThat(productRepository.findAll().stream()
                .filter(p -> p.getId() != null && p.getId() <= 31L)
                .count()).isEqualTo(31L);

        // 2. Previously migrated DB (V1 -> V2 -> custom edits -> V3) skips customized row and upgrades unmodified seeds
        String host = System.getProperty("qa.mysql.host", "127.0.0.1");
        String port = System.getProperty("qa.mysql.port", "3307");
        String user = System.getProperty("qa.mysql.user", "root");
        String pass = System.getProperty("qa.mysql.password", "BrevikQaMysql2026!");
        String probeDb = "ecommerce_catalog_mig_" + suffix();
        String baseUrl = "jdbc:mysql://" + host + ":" + port + "/?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC";
        String probeUrl = "jdbc:mysql://" + host + ":" + port + "/" + probeDb + "?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC";

        try (Connection rootConn = DriverManager.getConnection(baseUrl, user, pass);
             Statement st = rootConn.createStatement()) {
            st.execute("CREATE DATABASE `" + probeDb + "`");
        }

        try {
            Flyway v2Flyway = Flyway.configure()
                    .dataSource(probeUrl, user, pass)
                    .locations("classpath:db/migration")
                    .target("2")
                    .load();
            v2Flyway.migrate();

            JdbcTemplate jdbc = new JdbcTemplate(
                    new org.springframework.jdbc.datasource.DriverManagerDataSource(probeUrl, user, pass));
            jdbc.update("UPDATE products SET name = 'Custom Preserved Workbook' WHERE sku = 'BK-001'");
            jdbc.update("UPDATE products SET image_url = '/images/custom-pattern.webp' WHERE sku = 'BK-002'");
            jdbc.update("UPDATE products SET name = 'spring boot in action' WHERE sku = 'BK-003'");
            jdbc.update(
                    "INSERT INTO products (sku, name, description, category_id, brand, price, discount_percentage, final_price, image_url, rating) "
                            + "VALUES ('CUSTOM-001', 'Custom Demo Tool', 'Independent product', 1, 'CustomBrand', 19.00, 0.00, 19.00, '/images/custom.webp', 4.50)");

            Flyway v3Flyway = Flyway.configure()
                    .dataSource(probeUrl, user, pass)
                    .locations("classpath:db/migration")
                    .load();
            v3Flyway.migrate();

            assertThat(jdbc.queryForObject("SELECT name FROM products WHERE sku = 'BK-001'", String.class))
                    .isEqualTo("Custom Preserved Workbook");
            assertThat(jdbc.queryForObject("SELECT brand FROM products WHERE sku = 'BK-001'", String.class))
                    .isEqualTo("Prentice Hall");
            assertThat(jdbc.queryForObject("SELECT price FROM products WHERE sku = 'BK-001'", BigDecimal.class))
                    .isEqualByComparingTo("790.00");
            assertThat(jdbc.queryForObject("SELECT image_url FROM products WHERE sku = 'BK-002'", String.class))
                    .isEqualTo("/images/custom-pattern.webp");
            assertThat(jdbc.queryForObject("SELECT name FROM products WHERE sku = 'BK-002'", String.class))
                    .isEqualTo("Design Patterns");
            assertThat(jdbc.queryForObject("SELECT price FROM products WHERE sku = 'BK-002'", BigDecimal.class))
                    .isEqualByComparingTo("990.00");
            assertThat(jdbc.queryForObject("SELECT name FROM products WHERE sku = 'BK-003'", String.class))
                    .isEqualTo("spring boot in action");
            assertThat(jdbc.queryForObject("SELECT brand FROM products WHERE sku = 'BK-003'", String.class))
                    .isEqualTo("Manning");
            assertThat(jdbc.queryForObject("SELECT price FROM products WHERE sku = 'CUSTOM-001'", BigDecimal.class))
                    .isEqualByComparingTo("19.00");
            assertThat(jdbc.queryForObject("SELECT name FROM products WHERE sku = 'CUSTOM-001'", String.class))
                    .isEqualTo("Custom Demo Tool");
            assertThat(jdbc.queryForObject("SELECT name FROM products WHERE sku = 'BK-004'", String.class))
                    .isEqualTo("Distributed Service Fieldbook");
            assertThat(jdbc.queryForObject("SELECT name FROM products WHERE sku = 'BK-005'", String.class))
                    .isEqualTo("Modern Web UI Workshop");
            assertThat(jdbc.queryForObject("SELECT name FROM products WHERE sku = 'SPT-004'", String.class))
                    .isEqualTo("Insulated Stainless Steel Water Bottle 1L");
        } finally {
            try (Connection rootConn = DriverManager.getConnection(baseUrl, user, pass);
                 Statement st = rootConn.createStatement()) {
                st.execute("DROP DATABASE IF EXISTS `" + probeDb + "`");
            }
        }
    }

    private CategoryDTO createFreshCategory(String name) {
        CategoryDTO.CreateRequest req = new CategoryDTO.CreateRequest();
        req.setName(name);
        req.setDescription("QA concurrency safety category");
        return productService.createCategory(req);
    }

    private ProductDTO createFreshProduct(Long categoryId, String sku) {
        ProductDTO.CreateRequest req = new ProductDTO.CreateRequest();
        req.setSku(sku);
        req.setName("QA Safety Item " + sku);
        req.setCategoryId(categoryId);
        req.setPrice(new BigDecimal("49.00"));
        req.setDiscountPercentage(BigDecimal.ZERO);
        return productService.createProduct(req);
    }

    private void assertCategoryActiveInvariant(Long categoryId) {
        Category cat = categoryRepository.findById(categoryId).orElseThrow();
        if (cat.getStatus() == Category.CategoryStatus.INACTIVE) {
            boolean hasActive = productRepository.existsByCategoryIdAndStatus(categoryId, Product.ProductStatus.ACTIVE);
            assertThat(hasActive)
                    .as("Invariant violated: INACTIVE category %d still has ACTIVE products", categoryId)
                    .isFalse();
        }
    }

    private boolean outcomeSucceeded(Future<?> future) throws Exception {
        try {
            future.get(15, TimeUnit.SECONDS);
            return true;
        } catch (Exception ex) {
            Throwable cause = ex.getCause();
            if (cause instanceof InvalidRequestException) {
                return false;
            }
            throw new AssertionError("Unexpected exception (possible deadlock/error): " + cause, cause);
        }
    }

    private static String suffix() {
        return UUID.randomUUID().toString().substring(0, 8);
    }
}
