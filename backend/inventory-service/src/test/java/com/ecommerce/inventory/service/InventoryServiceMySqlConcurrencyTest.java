package com.ecommerce.inventory.service;

import com.ecommerce.inventory.dto.InventoryDTO;
import com.ecommerce.inventory.dto.InventoryPage;
import com.ecommerce.inventory.entity.Inventory;
import com.ecommerce.inventory.entity.InventoryOutboxEvent;
import com.ecommerce.inventory.entity.InventoryReservation;
import com.ecommerce.inventory.event.OrderEventConsumer;
import com.ecommerce.inventory.exception.InvalidRequestException;
import com.ecommerce.inventory.exception.InvalidReservationStateException;
import com.ecommerce.inventory.repository.InventoryOutboxEventRepository;
import com.ecommerce.inventory.repository.InventoryRepository;
import com.ecommerce.inventory.repository.InventoryReservationRepository;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Real MySQL 8 InnoDB + Flyway concurrency integration tests proving pessimistic row locking,
 * non-negative stock check constraints, idempotent deduction, and duplicate-release protection.
 */
@Tag("mysql-concurrency")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class InventoryServiceMySqlConcurrencyTest {

    private static final long RUN_BASE = (System.currentTimeMillis() % 1_000_000L) * 1_000L + 100_000L;
    private static final AtomicLong PRODUCT_SEQ = new AtomicLong(RUN_BASE);
    private static final AtomicLong ORDER_SEQ = new AtomicLong(RUN_BASE);

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        String host = System.getProperty("qa.mysql.host", "127.0.0.1");
        String port = System.getProperty("qa.mysql.port", "3307");
        String user = System.getProperty("qa.mysql.user", "root");
        String pass = System.getProperty("qa.mysql.password", "BrevikQaMysql2026!");
        registry.add("spring.datasource.url", () ->
                "jdbc:mysql://" + host + ":" + port + "/ecommerce_inventory_qa?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC");
        registry.add("spring.datasource.username", () -> user);
        registry.add("spring.datasource.password", () -> pass);
        registry.add("spring.flyway.clean-disabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("app.outbox.scheduling-enabled", () -> "false");
        registry.add("jwt.secret", () -> "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=");
    }

    @Autowired
    private InventoryService inventoryService;
    @Autowired
    private InventoryRepository inventoryRepository;
    @Autowired
    private InventoryReservationRepository reservationRepository;
    @Autowired
    private InventoryOutboxEventRepository outboxRepository;
    @Autowired
    private OrderEventConsumer orderEventConsumer;

    @MockitoBean
    private KafkaTemplate<String, String> kafkaTemplate;

    @Test
    void concurrentReservations_preventOversellingAndRespectStockBalance() throws Exception {
        long productId = PRODUCT_SEQ.incrementAndGet();
        Inventory inv = new Inventory(productId, "QA-INV-" + productId, 10, 2);
        inventoryRepository.saveAndFlush(inv);

        ExecutorService pool = Executors.newFixedThreadPool(5);
        try {
            CyclicBarrier barrier = new CyclicBarrier(5);
            List<Future<Boolean>> futures = new ArrayList<>();
            for (int i = 0; i < 5; i++) {
                final long orderId = ORDER_SEQ.incrementAndGet();
                futures.add(pool.submit(() -> {
                    barrier.await();
                    return inventoryService.reserveInventory(productId, 3, orderId, null).newlyReserved();
                }));
            }

            int reservedOrders = 0;
            int rejectedOrders = 0;
            for (Future<Boolean> f : futures) {
                try {
                    if (Boolean.TRUE.equals(f.get())) {
                        reservedOrders++;
                    }
                } catch (Exception ex) {
                    rejectedOrders++;
                }
            }
            assertThat(reservedOrders).isEqualTo(3);
            assertThat(rejectedOrders).isEqualTo(2);

            Inventory after = inventoryRepository.findByProductId(productId).orElseThrow();
            assertThat(after.getAvailableQuantity()).isEqualTo(1);
            assertThat(after.getReservedQuantity()).isEqualTo(9);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentDeductionAndReleaseAfterConsumption_preserveExactStockArithmetic() throws Exception {
        long productId = PRODUCT_SEQ.incrementAndGet();
        long orderId = ORDER_SEQ.incrementAndGet();
        inventoryRepository.saveAndFlush(new Inventory(productId, "QA-DED-" + productId, 100, 10));

        // Reserve 4: available=96, reserved=4
        InventoryService.ReservationOutcome reserved =
                inventoryService.reserveInventory(productId, 4, orderId, null);
        assertThat(reserved.newlyReserved()).isTrue();

        // Concurrent duplicate deduction across 4 threads -> consumes reserved ONCE (available=96, reserved=0)
        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            CyclicBarrier barrier = new CyclicBarrier(4);
            List<Future<Boolean>> futures = new ArrayList<>();
            for (int i = 0; i < 4; i++) {
                futures.add(pool.submit(() -> {
                    barrier.await();
                    return inventoryService.deductInventory(productId, 4, orderId, null);
                }));
            }
            int newlyDeductedCount = 0;
            for (Future<Boolean> f : futures) {
                if (Boolean.TRUE.equals(f.get())) {
                    newlyDeductedCount++;
                }
            }
            assertThat(newlyDeductedCount).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }

        Inventory afterDeduct = inventoryRepository.findByProductId(productId).orElseThrow();
        assertThat(afterDeduct.getAvailableQuantity()).isEqualTo(96);
        assertThat(afterDeduct.getReservedQuantity()).isEqualTo(0);

        InventoryReservation reservation =
                reservationRepository.findByReservationKey("order-" + orderId + "-product-" + productId).orElseThrow();
        assertThat(reservation.getStatus()).isEqualTo(InventoryReservation.ReservationStatus.CONFIRMED);

        // Late release after consumption MUST be rejected and never inflate available stock
        assertThatThrownBy(() -> inventoryService.releaseInventory(productId, 4, orderId, null))
                .isInstanceOf(InvalidReservationStateException.class);
        Inventory afterRejectedRelease = inventoryRepository.findByProductId(productId).orElseThrow();
        assertThat(afterRejectedRelease.getAvailableQuantity()).isEqualTo(96);
        assertThat(afterRejectedRelease.getReservedQuantity()).isEqualTo(0);
    }

    @Test
    void concurrentDuplicateRelease_returnsStockStrictlyOnce() throws Exception {
        long productId = PRODUCT_SEQ.incrementAndGet();
        long orderId = ORDER_SEQ.incrementAndGet();
        inventoryRepository.saveAndFlush(new Inventory(productId, "QA-REL-" + productId, 50, 5));

        inventoryService.reserveInventory(productId, 5, orderId, null);

        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            CyclicBarrier barrier = new CyclicBarrier(3);
            List<Future<Boolean>> futures = new ArrayList<>();
            for (int i = 0; i < 3; i++) {
                futures.add(pool.submit(() -> {
                    barrier.await();
                    return inventoryService.releaseInventory(productId, 5, orderId, null);
                }));
            }
            int releasedCount = 0;
            for (Future<Boolean> f : futures) {
                if (Boolean.TRUE.equals(f.get())) {
                    releasedCount++;
                }
            }
            assertThat(releasedCount).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }

        Inventory after = inventoryRepository.findByProductId(productId).orElseThrow();
        assertThat(after.getAvailableQuantity()).isEqualTo(50);
        assertThat(after.getReservedQuantity()).isEqualTo(0);
    }

    @Test
    void flywayV2ToV3Upgrade_preservesReservedAndConfirmedInventoryAndCreatesOutbox() throws Exception {
        String host = System.getProperty("qa.mysql.host", "127.0.0.1");
        String port = System.getProperty("qa.mysql.port", "3307");
        String user = System.getProperty("qa.mysql.user", "root");
        String pass = System.getProperty("qa.mysql.password", "BrevikQaMysql2026!");
        String url = "jdbc:mysql://" + host + ":" + port
                + "/ecommerce_inventory_v2_qa?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC";

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            stmt.execute("DROP TABLE IF EXISTS inventory_outbox_events, inventory_reservations, inventory, flyway_schema_history");
        }

        org.flywaydb.core.Flyway.configure()
                .dataSource(url, user, pass)
                .locations("classpath:db/migration")
                .target("2")
                .load()
                .migrate();

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            stmt.executeUpdate("INSERT INTO inventory (id, product_id, sku, available_quantity, reserved_quantity) VALUES (9001, 901, 'V2-RES', 20, 4)");
            stmt.executeUpdate("INSERT INTO inventory (id, product_id, sku, available_quantity, reserved_quantity) VALUES (9002, 902, 'V2-CONF', 15, 0)");
            stmt.executeUpdate("INSERT INTO inventory_reservations (reservation_key, order_id, product_id, quantity, status) VALUES ('9101:901', 9101, 901, 4, 'RESERVED')");
            stmt.executeUpdate("INSERT INTO inventory_reservations (reservation_key, order_id, product_id, quantity, status) VALUES ('9102:902', 9102, 902, 2, 'CONFIRMED')");
        }

        org.flywaydb.core.Flyway.configure()
                .dataSource(url, user, pass)
                .locations("classpath:db/migration")
                .load()
                .migrate();

        try (var conn = java.sql.DriverManager.getConnection(url, user, pass);
             var stmt = conn.createStatement()) {
            try (var rs = stmt.executeQuery("SELECT COUNT(*) FROM inventory_reservations WHERE status IN ('RESERVED', 'CONFIRMED')")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getInt(1)).isEqualTo(2);
            }
            try (var rs = stmt.executeQuery("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'ecommerce_inventory_v2_qa' AND table_name = 'inventory_outbox_events'")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getInt(1)).isEqualTo(1);
            }
        }
    }

    @Test
    void outOfOrderCancellationBeforeReservation_tombstonesKeyEmitsConfirmationAndBlocksLateReserve() {
        when(kafkaTemplate.send(anyString(), anyString(), anyString()))
                .thenReturn(CompletableFuture.completedFuture(null));

        long productId = PRODUCT_SEQ.incrementAndGet();
        long orderId = ORDER_SEQ.incrementAndGet();
        inventoryRepository.saveAndFlush(new Inventory(productId, "QA-OOO-" + productId, 20, 2));

        // 1. ORDER_CANCELLED arrives BEFORE ORDER_CREATED (no reservation created yet).
        Acknowledgment ack1 = mock(Acknowledgment.class);
        orderEventConsumer.handleOrderEvent(
                "{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":3}",
                ack1);

        // Must persist durable cancellation marker and enqueue authoritative INVENTORY_RELEASED confirmation.
        InventoryReservation marker = reservationRepository
                .findByReservationKey("order-" + orderId + "-product-" + productId)
                .orElse(null);
        assertThat(marker)
                .as("Out-of-order ORDER_CANCELLED must persist durable CANCELLED reservation marker")
                .isNotNull();
        assertThat(marker.getStatus().name()).isEqualTo("CANCELLED");

        List<InventoryOutboxEvent> afterCancelEvents = outboxRepository.findAll().stream()
                .filter(e -> Long.valueOf(orderId).equals(e.getAggregateId()))
                .toList();
        assertThat(afterCancelEvents)
                .as("Out-of-order ORDER_CANCELLED must emit INVENTORY_RELEASED confirmation instead of swallowing RESERVATION_NOT_FOUND")
                .extracting(InventoryOutboxEvent::getEventType)
                .containsExactly("INVENTORY_RELEASED");

        Inventory afterCancelInv = inventoryRepository.findByProductId(productId).orElseThrow();
        assertThat(afterCancelInv.getAvailableQuantity()).isEqualTo(20);
        assertThat(afterCancelInv.getReservedQuantity()).isEqualTo(0);

        // 2. Delayed ORDER_CREATED arrives AFTER ORDER_CANCELLED: MUST NOT reserve stock or emit INVENTORY_RESERVED.
        Acknowledgment ack2 = mock(Acknowledgment.class);
        orderEventConsumer.handleOrderEvent(
                "{\"eventType\":\"ORDER_CREATED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":3,\"customerId\":10}",
                ack2);

        Inventory afterLateCreateInv = inventoryRepository.findByProductId(productId).orElseThrow();
        assertThat(afterLateCreateInv.getAvailableQuantity())
                .as("Late ORDER_CREATED after cancellation must never decrement available stock")
                .isEqualTo(20);
        assertThat(afterLateCreateInv.getReservedQuantity())
                .as("Late ORDER_CREATED after cancellation must never reserve stock")
                .isEqualTo(0);

        List<InventoryOutboxEvent> afterLateEvents = outboxRepository.findAll().stream()
                .filter(e -> Long.valueOf(orderId).equals(e.getAggregateId()))
                .toList();
        assertThat(afterLateEvents)
                .extracting(InventoryOutboxEvent::getEventType)
                .containsExactly("INVENTORY_RELEASED");
    }

    @Test
    void concurrentOutOfOrderCreateVsCancel_bothOrdersLeaveZeroReservedStockAndSingleReleaseEvent() throws Exception {
        when(kafkaTemplate.send(anyString(), anyString(), anyString()))
                .thenReturn(CompletableFuture.completedFuture(null));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            for (int trial = 0; trial < 8; trial++) {
                long productId = PRODUCT_SEQ.incrementAndGet();
                long orderId = ORDER_SEQ.incrementAndGet();
                inventoryRepository.saveAndFlush(new Inventory(productId, "QA-RACE-" + productId, 10, 2));

                CyclicBarrier barrier = new CyclicBarrier(2);
                Future<?> createF = pool.submit(() -> {
                    barrier.await();
                    orderEventConsumer.handleOrderEvent(
                            "{\"eventType\":\"ORDER_CREATED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":4,\"customerId\":10}",
                            mock(Acknowledgment.class));
                    return true;
                });
                Future<?> cancelF = pool.submit(() -> {
                    barrier.await();
                    orderEventConsumer.handleOrderEvent(
                            "{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":4}",
                            mock(Acknowledgment.class));
                    return true;
                });

                createF.get();
                cancelF.get();

                Inventory finalInv = inventoryRepository.findByProductId(productId).orElseThrow();
                assertThat(finalInv.getAvailableQuantity())
                        .as("Trial %d must never leave stock orphaned or inflated", trial)
                        .isEqualTo(10);
                assertThat(finalInv.getReservedQuantity())
                        .as("Trial %d must never leave positive or negative reserved stock", trial)
                        .isEqualTo(0);

                List<InventoryOutboxEvent> releaseEvents = outboxRepository.findAll().stream()
                        .filter(e -> Long.valueOf(orderId).equals(e.getAggregateId())
                                && "INVENTORY_RELEASED".equals(e.getEventType()))
                        .toList();
                assertThat(releaseEvents)
                        .as("Trial %d must publish exactly one authoritative INVENTORY_RELEASED event", trial)
                        .hasSize(1);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void duplicateReleasesAbsentInventoryAndInsufficientStockOutbox_preserveExactDbState() {
        when(kafkaTemplate.send(anyString(), anyString(), anyString()))
                .thenReturn(CompletableFuture.completedFuture(null));

        long productId = PRODUCT_SEQ.incrementAndGet();
        inventoryRepository.saveAndFlush(new Inventory(productId, "QA-DUP-" + productId, 15, 2));

        // 1. Duplicate ORDER_CANCELLED after RESERVED -> RELEASED once, single INVENTORY_RELEASED outbox row
        long reservedOrderId = ORDER_SEQ.incrementAndGet();
        orderEventConsumer.handleOrderEvent(
                "{\"eventType\":\"ORDER_CREATED\",\"orderId\":" + reservedOrderId + ",\"productId\":" + productId + ",\"quantity\":5,\"customerId\":10}",
                mock(Acknowledgment.class));
        assertThat(inventoryRepository.findByProductId(productId).orElseThrow().getAvailableQuantity()).isEqualTo(10);

        String cancelPayload = "{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":" + reservedOrderId + ",\"productId\":" + productId + ",\"quantity\":5}";
        orderEventConsumer.handleOrderEvent(cancelPayload, mock(Acknowledgment.class));
        orderEventConsumer.handleOrderEvent(cancelPayload, mock(Acknowledgment.class));

        Inventory afterDupCancel = inventoryRepository.findByProductId(productId).orElseThrow();
        assertThat(afterDupCancel.getAvailableQuantity()).isEqualTo(15);
        assertThat(afterDupCancel.getReservedQuantity()).isEqualTo(0);
        assertThat(outboxRepository.findAll().stream()
                .filter(e -> Long.valueOf(reservedOrderId).equals(e.getAggregateId())
                        && "INVENTORY_RELEASED".equals(e.getEventType()))
                .count()).isEqualTo(1);

        // 2. Duplicate pre-reservation cancellation on CANCELLED tombstone -> single INVENTORY_RELEASED outbox row
        long preCancelOrderId = ORDER_SEQ.incrementAndGet();
        String preCancelPayload = "{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":" + preCancelOrderId + ",\"productId\":" + productId + ",\"quantity\":4}";
        orderEventConsumer.handleOrderEvent(preCancelPayload, mock(Acknowledgment.class));
        orderEventConsumer.handleOrderEvent(preCancelPayload, mock(Acknowledgment.class));
        assertThat(inventoryRepository.findByProductId(productId).orElseThrow().getAvailableQuantity()).isEqualTo(15);
        assertThat(outboxRepository.findAll().stream()
                .filter(e -> Long.valueOf(preCancelOrderId).equals(e.getAggregateId())
                        && "INVENTORY_RELEASED".equals(e.getEventType()))
                .count()).isEqualTo(1);

        // 3. Cancellation while inventory record is absent yet -> must tombstone and block post-provisioning reserve!
        long missingProductId = PRODUCT_SEQ.incrementAndGet();
        long absentOrderId = ORDER_SEQ.incrementAndGet();
        orderEventConsumer.handleOrderEvent(
                "{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":" + absentOrderId + ",\"productId\":" + missingProductId + ",\"quantity\":2}",
                mock(Acknowledgment.class));
        assertThat(reservationRepository.findByReservationKey("order-" + absentOrderId + "-product-" + missingProductId))
                .as("Cancellation before inventory provisioning must persist durable CANCELLED tombstone")
                .isPresent();

        // 4. Real Spring TX check: ORDER_CREATED with insufficient stock persists INVENTORY_FAILED cleanly (no UnexpectedRollbackException)
        long failedOrderId = ORDER_SEQ.incrementAndGet();
        orderEventConsumer.handleOrderEvent(
                "{\"eventType\":\"ORDER_CREATED\",\"orderId\":" + failedOrderId + ",\"productId\":" + productId + ",\"quantity\":999,\"customerId\":10}",
                mock(Acknowledgment.class));
        assertThat(inventoryRepository.findByProductId(productId).orElseThrow().getAvailableQuantity()).isEqualTo(15);
        assertThat(outboxRepository.findAll().stream()
                .filter(e -> Long.valueOf(failedOrderId).equals(e.getAggregateId()))
                .map(InventoryOutboxEvent::getEventType))
                .containsExactly("INVENTORY_FAILED");
    }

    @Test
    void cancellationBeforeInventoryProvisioning_persistsDurableTombstoneAndBlocksLateReserveAfterProvisioning() {
        when(kafkaTemplate.send(anyString(), anyString(), anyString()))
                .thenReturn(CompletableFuture.completedFuture(null));

        long productId = PRODUCT_SEQ.incrementAndGet();
        long orderId = ORDER_SEQ.incrementAndGet();
        String reservationKey = "order-" + orderId + "-product-" + productId;

        // 1. Order cancelled BEFORE inventory row exists (e.g., product created before Phase 9.13 stock provisioning).
        String cancelPayload = "{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":4}";
        orderEventConsumer.handleOrderEvent(cancelPayload, mock(Acknowledgment.class));

        // Duplicate cancellation while inventory is still absent must remain idempotent without unlimited tombstones/events.
        orderEventConsumer.handleOrderEvent(cancelPayload, mock(Acknowledgment.class));

        assertThat(inventoryRepository.findByProductId(productId))
                .as("No synthetic inventory row may be created merely to record cancellation")
                .isEmpty();
        InventoryReservation tombstone = reservationRepository.findByReservationKey(reservationKey).orElse(null);
        assertThat(tombstone)
                .as("Durable CANCELLED tombstone must exist prior to inventory provisioning")
                .isNotNull();
        assertThat(tombstone.getStatus()).isEqualTo(InventoryReservation.ReservationStatus.CANCELLED);
        assertThat(tombstone.getQuantity()).isEqualTo(4);
        assertThat(outboxRepository.findAll().stream()
                .filter(e -> Long.valueOf(orderId).equals(e.getAggregateId())
                        && "INVENTORY_RELEASED".equals(e.getEventType()))
                .toList())
                .hasSize(1)
                .first()
                .satisfies(ev -> assertThat(ev.getPayloadJson()).contains("\"quantity\":0"));

        // 2. Admin provisions inventory later.
        InventoryDTO.CreateRequest createReq = new InventoryDTO.CreateRequest();
        createReq.setProductId(productId);
        createReq.setSku("QA-PROV-" + productId);
        createReq.setAvailableQuantity(12);
        createReq.setReorderLevel(3);
        inventoryService.createInventory(createReq);

        // 3. Delayed / replayed ORDER_CREATED arrives across fresh persistence transactions -> MUST NOT reserve stock!
        String lateCreatePayload = "{\"eventType\":\"ORDER_CREATED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":4,\"customerId\":10}";
        orderEventConsumer.handleOrderEvent(lateCreatePayload, mock(Acknowledgment.class));
        orderEventConsumer.handleOrderEvent(lateCreatePayload, mock(Acknowledgment.class));

        Inventory afterLateCreate = inventoryRepository.findByProductId(productId).orElseThrow();
        assertThat(afterLateCreate.getAvailableQuantity())
                .as("Provisioned stock must remain untouched after late ORDER_CREATED for already-cancelled order")
                .isEqualTo(12);
        assertThat(afterLateCreate.getReservedQuantity()).isEqualTo(0);
    }

    @Test
    void concurrentProvisioningCancellationAndReservation_neverReservesForCancelledOrder() throws Exception {
        when(kafkaTemplate.send(anyString(), anyString(), anyString()))
                .thenReturn(CompletableFuture.completedFuture(null));

        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            // Part 1: Concurrent duplicate cancellations while inventory is still absent
            long absentProductId = PRODUCT_SEQ.incrementAndGet();
            long dupOrderId = ORDER_SEQ.incrementAndGet();
            String dupCancel = "{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":" + dupOrderId + ",\"productId\":" + absentProductId + ",\"quantity\":3}";
            CyclicBarrier dupBarrier = new CyclicBarrier(2);
            Future<?> dc1 = pool.submit(() -> {
                dupBarrier.await();
                orderEventConsumer.handleOrderEvent(dupCancel, mock(Acknowledgment.class));
                return true;
            });
            Future<?> dc2 = pool.submit(() -> {
                dupBarrier.await();
                orderEventConsumer.handleOrderEvent(dupCancel, mock(Acknowledgment.class));
                return true;
            });
            dc1.get();
            dc2.get();
            assertThat(outboxRepository.findAll().stream()
                    .filter(e -> Long.valueOf(dupOrderId).equals(e.getAggregateId())
                            && "INVENTORY_RELEASED".equals(e.getEventType()))
                    .count()).isEqualTo(1);

            // Part 2: Concurrent provisioning + cancellation + reservation across multiple trials
            for (int trial = 0; trial < 6; trial++) {
                long productId = PRODUCT_SEQ.incrementAndGet();
                long orderId = ORDER_SEQ.incrementAndGet();

                CyclicBarrier barrier = new CyclicBarrier(3);
                Future<?> provF = pool.submit(() -> {
                    barrier.await();
                    InventoryDTO.CreateRequest req = new InventoryDTO.CreateRequest();
                    req.setProductId(productId);
                    req.setSku("QA-CONC-PROV-" + productId);
                    req.setAvailableQuantity(10);
                    req.setReorderLevel(2);
                    inventoryService.createInventory(req);
                    return true;
                });
                Future<?> cancelF = pool.submit(() -> {
                    barrier.await();
                    orderEventConsumer.handleOrderEvent(
                            "{\"eventType\":\"ORDER_CANCELLED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":5}",
                            mock(Acknowledgment.class));
                    return true;
                });
                Future<?> reserveF = pool.submit(() -> {
                    barrier.await();
                    orderEventConsumer.handleOrderEvent(
                            "{\"eventType\":\"ORDER_CREATED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":5,\"customerId\":10}",
                            mock(Acknowledgment.class));
                    return true;
                });

                provF.get();
                cancelF.get();
                reserveF.get();

                // Even if an ORDER_CREATED retry arrives AFTER all three threads finish, order stays terminated.
                orderEventConsumer.handleOrderEvent(
                        "{\"eventType\":\"ORDER_CREATED\",\"orderId\":" + orderId + ",\"productId\":" + productId + ",\"quantity\":5,\"customerId\":10}",
                        mock(Acknowledgment.class));

                Inventory finalInv = inventoryRepository.findByProductId(productId).orElseThrow();
                assertThat(finalInv.getAvailableQuantity())
                        .as("Trial %d must never leave reserved stock for cancelled order", trial)
                        .isEqualTo(10);
                assertThat(finalInv.getReservedQuantity()).isEqualTo(0);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentAdminAddStockThresholdUpdateAndOrderReservations_preserveAccountingInvariant() throws Exception {
        long productId = PRODUCT_SEQ.incrementAndGet();
        inventoryRepository.saveAndFlush(new Inventory(productId, "QA-ADM-" + productId, 20, 5));

        long order1 = ORDER_SEQ.incrementAndGet();
        long order2 = ORDER_SEQ.incrementAndGet();

        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            CyclicBarrier barrier = new CyclicBarrier(4);
            Future<InventoryDTO> addStockF = pool.submit(() -> {
                barrier.await();
                return inventoryService.addStock(productId, 15);
            });
            Future<InventoryDTO> thresholdF = pool.submit(() -> {
                barrier.await();
                InventoryDTO.UpdateRequest req = new InventoryDTO.UpdateRequest();
                req.setReorderLevel(8);
                req.setWarehouseLocation("WH-ADM-01");
                return inventoryService.updateInventory(productId, req);
            });
            Future<Boolean> res1F = pool.submit(() -> {
                barrier.await();
                return inventoryService.reserveInventory(productId, 4, order1, null).newlyReserved();
            });
            Future<Boolean> res2F = pool.submit(() -> {
                barrier.await();
                return inventoryService.reserveInventory(productId, 6, order2, null).newlyReserved();
            });

            addStockF.get();
            thresholdF.get();
            assertThat(res1F.get()).isTrue();
            assertThat(res2F.get()).isTrue();

            Inventory after = inventoryRepository.findByProductId(productId).orElseThrow();
            assertThat(after.getAvailableQuantity()).isEqualTo(25);
            assertThat(after.getReservedQuantity()).isEqualTo(10);
            assertThat(after.getAvailableQuantity() + after.getReservedQuantity()).isEqualTo(35);
            assertThat(after.getReorderLevel()).isEqualTo(8);
            assertThat(after.getWarehouseLocation()).isEqualTo("WH-ADM-01");

            assertThat(inventoryService.releaseInventory(productId, 4, order1, null)).isTrue();
            Inventory afterRelease = inventoryRepository.findByProductId(productId).orElseThrow();
            assertThat(afterRelease.getAvailableQuantity()).isEqualTo(29);
            assertThat(afterRelease.getReservedQuantity()).isEqualTo(6);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentDuplicateInventoryCreation_allowsSingleRecordAndRejectsDuplicate() throws Exception {
        long productId = PRODUCT_SEQ.incrementAndGet();
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CyclicBarrier barrier = new CyclicBarrier(2);
            List<Future<Boolean>> futures = new ArrayList<>();
            for (int i = 0; i < 2; i++) {
                futures.add(pool.submit(() -> {
                    barrier.await();
                    InventoryDTO.CreateRequest req = new InventoryDTO.CreateRequest();
                    req.setProductId(productId);
                    req.setSku("QA-DUP-" + productId);
                    req.setAvailableQuantity(12);
                    req.setReorderLevel(3);
                    inventoryService.createInventory(req);
                    return true;
                }));
            }

            int createdCount = 0;
            int rejectedCount = 0;
            for (Future<Boolean> f : futures) {
                try {
                    if (Boolean.TRUE.equals(f.get())) {
                        createdCount++;
                    }
                } catch (Exception ex) {
                    rejectedCount++;
                }
            }
            assertThat(createdCount).isEqualTo(1);
            assertThat(rejectedCount).isEqualTo(1);
            Inventory saved = inventoryRepository.findByProductId(productId).orElseThrow();
            assertThat(saved.getAvailableQuantity()).isEqualTo(12);
            assertThat(saved.getReservedQuantity()).isEqualTo(0);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentReplenishmentAndReservationReleaseNearCapacityBoundary_enforcesPhysicalCapWithoutOverflow()
            throws Exception {
        long fullCapProductId = PRODUCT_SEQ.incrementAndGet();
        long exactBoundaryProductId = PRODUCT_SEQ.incrementAndGet();
        long fullCapOrderId = ORDER_SEQ.incrementAndGet();
        long exactBoundaryOrderId = ORDER_SEQ.incrementAndGet();

        // Scenario 1: physical = Integer.MAX_VALUE (MAX-10 avail + 10 reserved); addStock(1) MUST fail
        InventoryDTO.CreateRequest reqFull = new InventoryDTO.CreateRequest();
        reqFull.setProductId(fullCapProductId);
        reqFull.setSku("QA-CAP-FULL-" + fullCapProductId);
        reqFull.setAvailableQuantity(Integer.MAX_VALUE);
        inventoryService.createInventory(reqFull);
        assertThat(inventoryService.reserveInventory(fullCapProductId, 10, fullCapOrderId, null).newlyReserved())
                .isTrue();

        // Scenario 2: physical = Integer.MAX_VALUE - 1 (MAX-11 avail + 10 reserved); addStock(1) + release(10) reach exact MAX_VALUE
        InventoryDTO.CreateRequest reqExact = new InventoryDTO.CreateRequest();
        reqExact.setProductId(exactBoundaryProductId);
        reqExact.setSku("QA-CAP-EXACT-" + exactBoundaryProductId);
        reqExact.setAvailableQuantity(Integer.MAX_VALUE - 1);
        inventoryService.createInventory(reqExact);
        assertThat(inventoryService.reserveInventory(exactBoundaryProductId, 10, exactBoundaryOrderId, null)
                .newlyReserved()).isTrue();

        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            CyclicBarrier barrier = new CyclicBarrier(4);
            Future<Throwable> fullAddErr = pool.submit(() -> {
                barrier.await();
                try {
                    inventoryService.addStock(fullCapProductId, 1);
                    return null;
                } catch (Throwable t) {
                    return t;
                }
            });
            Future<Boolean> fullRelease = pool.submit(() -> {
                barrier.await();
                return inventoryService.releaseInventory(fullCapProductId, 10, fullCapOrderId, null);
            });
            Future<InventoryDTO> exactAdd = pool.submit(() -> {
                barrier.await();
                return inventoryService.addStock(exactBoundaryProductId, 1);
            });
            Future<Boolean> exactRelease = pool.submit(() -> {
                barrier.await();
                return inventoryService.releaseInventory(exactBoundaryProductId, 10, exactBoundaryOrderId, null);
            });

            Throwable addFailure = fullAddErr.get();
            assertThat(addFailure).isInstanceOf(InvalidRequestException.class);
            assertThat(((InvalidRequestException) addFailure).getErrorCode()).isEqualTo("INVALID_QUANTITY");
            assertThat(fullRelease.get()).isTrue();
            assertThat(exactAdd.get().getAvailableQuantity()).isGreaterThanOrEqualTo(Integer.MAX_VALUE - 10);
            assertThat(exactRelease.get()).isTrue();

            Inventory afterFull = inventoryRepository.findByProductId(fullCapProductId).orElseThrow();
            assertThat(afterFull.getAvailableQuantity()).isEqualTo(Integer.MAX_VALUE);
            assertThat(afterFull.getReservedQuantity()).isEqualTo(0);

            Inventory afterExact = inventoryRepository.findByProductId(exactBoundaryProductId).orElseThrow();
            assertThat(afterExact.getAvailableQuantity()).isEqualTo(Integer.MAX_VALUE);
            assertThat(afterExact.getReservedQuantity()).isEqualTo(0);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    @org.springframework.transaction.annotation.Transactional
    void adminPaginationUsesGlobalCountsAndFiltersBeforeSlicing() {
        var baseline = inventoryRepository.totals();
        long base = PRODUCT_SEQ.addAndGet(20);
        String marker = "Page-" + base;
        List<Inventory> records = new ArrayList<>();
        for (int i = 0; i < 13; i++) {
            Inventory row = new Inventory(base - 12 + i, marker + "-" + i, i == 0 ? 0 : i, 3);
            row.setWarehouseLocation(i == 12 ? marker + "-South" : marker + "-North");
            row.setReservedQuantity(1);
            records.add(row);
        }
        inventoryRepository.saveAllAndFlush(records);
        var ids = List.of(base, base - 12, base + 1);
        var result = inventoryService.getAdminPage(new InventoryPage.Query(
                1, 10, "availableQuantity", "asc", marker, "", "ALL", ids, List.of()));
        assertThat(result.totalElements()).isEqualTo(13);
        assertThat(result.totalPages()).isEqualTo(2);
        assertThat(result.content()).extracting(InventoryDTO::getProductId)
                .containsExactly(base - 2, base - 1, base);
        assertThat(result.totals().totalRecords()).isEqualTo(baseline.totalRecords() + 13);
        assertThat(result.totals().totalAvailableUnits()).isEqualTo(baseline.totalAvailableUnits() + 78);
        assertThat(result.totals().totalReservedUnits()).isEqualTo(baseline.totalReservedUnits() + 13);
        assertThat(result.totals().lowStockCount()).isEqualTo(baseline.lowStockCount() + 3);
        assertThat(result.totals().outOfStockCount()).isEqualTo(baseline.outOfStockCount() + 1);
        assertThat(result.totals().inStockCount()).isEqualTo(baseline.inStockCount() + 9);
        assertThat(result.warehouses()).contains(marker + "-South", marker + "-North");
        assertThat(result.provisionedIds()).containsExactlyInAnyOrder(base, base - 12);
        var filtered = inventoryService.getAdminPage(new InventoryPage.Query(
                0, 2, "availableQuantity", "desc", "", " " + marker.toLowerCase() + "-north ",
                "LOW_STOCK", ids, List.of()));
        assertThat(filtered.totalElements()).isEqualTo(3);
        assertThat(filtered.content()).extracting(InventoryDTO::getAvailableQuantity).containsExactly(3, 2);
        assertThat(filtered.totals()).isEqualTo(result.totals());
        var match = inventoryService.getAdminPage(new InventoryPage.Query(
                0, 10, "productId", "asc", "#" + base, "", "IN_STOCK", ids, List.of(base - 1, base - 12)));
        assertThat(match.content()).extracting(InventoryDTO::getProductId).containsExactly(base - 1, base);
        var literal = inventoryService.getAdminPage(new InventoryPage.Query(
                0, 10, "sku", "asc", marker + "%", "", "ALL", List.of(), List.of()));
        assertThat(literal.content()).isEmpty();
        assertThat(inventoryService.getInventoryPage(0, 5, "productId", "asc", marker, true)
                .getTotalElements()).isEqualTo(3);
    }
}
