package com.ecommerce.inventory.service;

import com.ecommerce.inventory.entity.Inventory;
import com.ecommerce.inventory.entity.InventoryReservation;
import com.ecommerce.inventory.exception.InvalidReservationStateException;
import com.ecommerce.inventory.repository.InventoryRepository;
import com.ecommerce.inventory.repository.InventoryReservationRepository;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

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

    @MockBean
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
}
