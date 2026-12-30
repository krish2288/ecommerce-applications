package com.ecommerce.inventory.service;

import com.ecommerce.inventory.dto.InventoryDTO;
import com.ecommerce.inventory.entity.Inventory;
import com.ecommerce.inventory.entity.InventoryReservation;
import com.ecommerce.inventory.exception.DuplicateResourceException;
import com.ecommerce.inventory.exception.InsufficientInventoryException;
import com.ecommerce.inventory.exception.InvalidRequestException;
import com.ecommerce.inventory.exception.InvalidReservationStateException;
import com.ecommerce.inventory.exception.ResourceNotFoundException;
import com.ecommerce.inventory.repository.InventoryRepository;
import com.ecommerce.inventory.repository.InventoryReservationRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("InventoryService Unit Tests")
class InventoryServiceTest {

    @Mock
    private InventoryRepository inventoryRepository;

    @Mock
    private InventoryReservationRepository reservationRepository;

    @InjectMocks
    private InventoryService inventoryService;

    private Inventory testInventory;

    @BeforeEach
    void setUp() {
        testInventory = new Inventory(1L, "ELEC-001", 20, 5);
        testInventory.setId(1L);
        testInventory.setReservedQuantity(0);
    }

    @Test
    @DisplayName("Create Inventory - Success and Duplicate Rejection")
    void createInventory_SuccessAndDuplicate() {
        InventoryDTO.CreateRequest req = new InventoryDTO.CreateRequest();
        req.setProductId(50L);
        req.setSku("NEW-050");
        req.setAvailableQuantity(15);
        req.setReorderLevel(3);

        when(inventoryRepository.existsByProductId(50L)).thenReturn(false);
        when(inventoryRepository.save(any(Inventory.class))).thenAnswer(inv -> {
            Inventory saved = inv.getArgument(0);
            saved.setId(10L);
            return saved;
        });

        InventoryDTO result = inventoryService.createInventory(req);
        assertEquals(50L, result.getProductId());
        assertEquals(15, result.getAvailableQuantity());
        assertEquals(0, result.getReservedQuantity());
        assertEquals("IN_STOCK", result.getStockStatus());

        when(inventoryRepository.existsByProductId(50L)).thenReturn(true);
        assertThrows(DuplicateResourceException.class, () -> inventoryService.createInventory(req));
    }

    @Test
    @DisplayName("Get Inventory - Success and Missing Product Exception")
    void getInventoryByProductId_SuccessAndNotFound() {
        when(inventoryRepository.findByProductId(1L)).thenReturn(Optional.of(testInventory));
        InventoryDTO dto = inventoryService.getInventoryByProductId(1L);
        assertEquals("ELEC-001", dto.getSku());
        assertEquals(20, dto.getAvailableQuantity());

        when(inventoryRepository.findByProductId(999L)).thenReturn(Optional.empty());
        assertThrows(ResourceNotFoundException.class, () -> inventoryService.getInventoryByProductId(999L));
    }

    @Test
    @DisplayName("Add Stock - Increases available quantity and rejects non-positive input")
    void addStock_SuccessAndInvalidQuantity() {
        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(inventoryRepository.save(any(Inventory.class))).thenAnswer(inv -> inv.getArgument(0));

        InventoryDTO updated = inventoryService.addStock(1L, 10);
        assertEquals(30, updated.getAvailableQuantity());

        assertThrows(InvalidRequestException.class, () -> inventoryService.addStock(1L, 0));
        assertThrows(InvalidRequestException.class, () -> inventoryService.addStock(1L, -5));
        InvalidRequestException overflowEx = assertThrows(InvalidRequestException.class,
                () -> inventoryService.addStock(1L, Integer.MAX_VALUE));
        assertEquals("INVALID_QUANTITY", overflowEx.getErrorCode());
    }

    @Test
    @DisplayName("Update Inventory - Updates reorder level and warehouse without altering available or reserved stock")
    void updateInventory_ThresholdAndWarehouseOnly_PreservesStockQuantities() {
        testInventory.setAvailableQuantity(25);
        testInventory.setReservedQuantity(7);
        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(inventoryRepository.save(any(Inventory.class))).thenAnswer(inv -> inv.getArgument(0));

        InventoryDTO.UpdateRequest req = new InventoryDTO.UpdateRequest();
        req.setReorderLevel(12);
        req.setWarehouseLocation("  WH-NORTH-01  ");

        InventoryDTO updated = inventoryService.updateInventory(1L, req);
        assertEquals(25, updated.getAvailableQuantity());
        assertEquals(7, updated.getReservedQuantity());
        assertEquals(12, updated.getReorderLevel());
        assertEquals("WH-NORTH-01", updated.getWarehouseLocation());
        assertEquals("IN_STOCK", updated.getStockStatus());
    }

    @Test
    @DisplayName("Reserve Stock - Moves available to reserved and prevents overselling")
    void reserveInventory_SuccessAndInsufficientStock() {
        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(inventoryRepository.save(any(Inventory.class))).thenAnswer(inv -> inv.getArgument(0));

        InventoryService.ReservationOutcome outcome = inventoryService.reserveInventory(1L, 8, 100L, null);
        assertTrue(outcome.newlyReserved());
        assertEquals(12, outcome.inventory().getAvailableQuantity());
        assertEquals(8, outcome.inventory().getReservedQuantity());
        verify(reservationRepository).save(any(InventoryReservation.class));

        assertThrows(InsufficientInventoryException.class,
                () -> inventoryService.reserveInventory(1L, 50, 101L, null));
        assertThrows(InvalidRequestException.class,
                () -> inventoryService.reserveInventory(1L, 0));
        assertThrows(InvalidRequestException.class,
                () -> inventoryService.reserveInventory(1L, -2));
    }

    @Test
    @DisplayName("Reserve Stock - Duplicate reservation key is idempotent")
    void reserveInventory_DuplicateKey_Idempotent() {
        InventoryReservation existing = new InventoryReservation("order-100-product-1", 100L, 1L, 5);
        existing.setStatus(InventoryReservation.ReservationStatus.RESERVED);
        testInventory.setAvailableQuantity(15);
        testInventory.setReservedQuantity(5);

        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(reservationRepository.findByReservationKeyForUpdate("order-100-product-1"))
                .thenReturn(Optional.of(existing));

        InventoryService.ReservationOutcome replay = inventoryService.reserveInventory(1L, 5, 100L, null);

        assertFalse(replay.newlyReserved());
        assertEquals(15, replay.inventory().getAvailableQuantity());
        assertEquals(5, replay.inventory().getReservedQuantity());
        verify(inventoryRepository, never()).save(any());
    }

    @Test
    @DisplayName("Release Stock - Restores available stock once and ignores duplicate release")
    void releaseInventory_SuccessAndIdempotentReplay() {
        InventoryReservation reservation = new InventoryReservation("order-200-product-1", 200L, 1L, 6);
        reservation.setStatus(InventoryReservation.ReservationStatus.RESERVED);
        testInventory.setAvailableQuantity(14);
        testInventory.setReservedQuantity(6);

        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(reservationRepository.findByReservationKeyForUpdate("order-200-product-1"))
                .thenReturn(Optional.of(reservation));

        boolean released = inventoryService.releaseInventory(1L, 6, 200L, null);
        assertTrue(released);
        assertEquals(20, testInventory.getAvailableQuantity());
        assertEquals(0, testInventory.getReservedQuantity());
        assertEquals(InventoryReservation.ReservationStatus.RELEASED, reservation.getStatus());

        // Second release for the same order must NOT inflate available stock beyond 20.
        boolean replay = inventoryService.releaseInventory(1L, 6, 200L, null);
        assertFalse(replay);
        assertEquals(20, testInventory.getAvailableQuantity());
    }

    @Test
    @DisplayName("Confirm (Deduct) Stock - Deducts reserved once and rejects invalid state transitions")
    void deductInventory_SuccessIdempotentAndInvalidTransition() {
        InventoryReservation reservation = new InventoryReservation("order-300-product-1", 300L, 1L, 4);
        reservation.setStatus(InventoryReservation.ReservationStatus.RESERVED);
        testInventory.setAvailableQuantity(16);
        testInventory.setReservedQuantity(4);

        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(reservationRepository.findByReservationKeyForUpdate("order-300-product-1"))
                .thenReturn(Optional.of(reservation));

        assertTrue(inventoryService.deductInventory(1L, 4, 300L, null));
        assertEquals(16, testInventory.getAvailableQuantity());
        assertEquals(0, testInventory.getReservedQuantity());
        assertEquals(InventoryReservation.ReservationStatus.CONFIRMED, reservation.getStatus());

        // Duplicate deduction is idempotent
        assertFalse(inventoryService.deductInventory(1L, 4, 300L, null));

        // Releasing an already confirmed reservation must fail
        assertThrows(InvalidReservationStateException.class,
                () -> inventoryService.releaseInventory(1L, 4, 300L, null));
    }

    @Test
    @DisplayName("Direct release or deduct without reservation key cannot create phantom stock or negative reserved")
    void directReleaseOrDeduct_ExceedingReserved_ThrowsInvalidReservationState() {
        testInventory.setReservedQuantity(2);
        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));

        assertThrows(InvalidReservationStateException.class,
                () -> inventoryService.releaseInventory(1L, 5));
        assertThrows(InvalidReservationStateException.class,
                () -> inventoryService.deductInventory(1L, 5));
        assertEquals(20, testInventory.getAvailableQuantity());
        assertEquals(2, testInventory.getReservedQuantity());
    }

    @Test
    @DisplayName("Deduct or release rejects reservations owned by another order or product")
    void deductOrRelease_WrongOrderOwnership_ThrowsMismatch() {
        InventoryReservation foreignReservation = new InventoryReservation("order-999-product-1", 999L, 1L, 2);
        foreignReservation.setStatus(InventoryReservation.ReservationStatus.RESERVED);
        testInventory.setAvailableQuantity(18);
        testInventory.setReservedQuantity(2);

        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(reservationRepository.findByReservationKeyForUpdate("custom-foreign-key"))
                .thenReturn(Optional.of(foreignReservation));

        assertThrows(InvalidReservationStateException.class,
                () -> inventoryService.deductInventory(1L, 2, 300L, "custom-foreign-key"));
        assertThrows(InvalidReservationStateException.class,
                () -> inventoryService.releaseInventory(1L, 2, 300L, "custom-foreign-key"));
        assertEquals(18, testInventory.getAvailableQuantity());
        assertEquals(2, testInventory.getReservedQuantity());
    }

    @Test
    @DisplayName("Out-of-order cancellation records durable CANCELLED tombstone, rejects late reserve/deduct, and tolerates replays")
    void cancelOrReleaseOrderReservation_coversAllResolutionsSafely() {
        // 1. Pre-reservation cancellation when Inventory exists but Reservation does not exist
        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(reservationRepository.findByReservationKeyForUpdate("order-501-product-1")).thenReturn(Optional.empty());
        when(reservationRepository.save(any(InventoryReservation.class))).thenAnswer(inv -> inv.getArgument(0));

        InventoryService.CancellationOutcome preCancel =
                inventoryService.cancelOrReleaseOrderReservation(1L, 3, 501L, null);
        assertEquals(InventoryService.CancellationOutcome.Resolution.CANCELLED_BEFORE_RESERVATION, preCancel.resolution());
        assertEquals(0, preCancel.releasedQuantity());
        assertEquals(20, testInventory.getAvailableQuantity());
        assertEquals(0, testInventory.getReservedQuantity());

        // 2. Duplicate cancellation or late reserve against CANCELLED marker is blocked/idempotent
        InventoryReservation cancelledMarker = new InventoryReservation("order-501-product-1", 501L, 1L, 3);
        cancelledMarker.setStatus(InventoryReservation.ReservationStatus.CANCELLED);
        when(reservationRepository.findByReservationKeyForUpdate("order-501-product-1"))
                .thenReturn(Optional.of(cancelledMarker));

        InventoryService.CancellationOutcome replayCancel =
                inventoryService.cancelOrReleaseOrderReservation(1L, 3, 501L, null);
        assertEquals(InventoryService.CancellationOutcome.Resolution.ALREADY_CANCELLED, replayCancel.resolution());

        InvalidReservationStateException lateReserveEx = assertThrows(InvalidReservationStateException.class,
                () -> inventoryService.reserveInventory(1L, 3, 501L, null));
        assertEquals("RESERVATION_ALREADY_TERMINATED", lateReserveEx.getErrorCode());
        assertThrows(InvalidReservationStateException.class,
                () -> inventoryService.deductInventory(1L, 3, 501L, null));
        assertFalse(inventoryService.releaseInventory(1L, 3, 501L, null));

        // 3. Cancellation when Inventory record has not yet been provisioned MUST persist durable
        //    CANCELLED tombstone (keeping positive requested quantity > 0 for DB constraint without
        //    creating synthetic Inventory row) and return CANCELLED_BEFORE_RESERVATION (0 released).
        when(inventoryRepository.findByProductIdForUpdate(999L)).thenReturn(Optional.empty());
        when(reservationRepository.findByReservationKeyForUpdate("order-502-product-999")).thenReturn(Optional.empty());
        InventoryService.CancellationOutcome absentOutcome =
                inventoryService.cancelOrReleaseOrderReservation(999L, 2, 502L, null);
        assertEquals(InventoryService.CancellationOutcome.Resolution.CANCELLED_BEFORE_RESERVATION, absentOutcome.resolution());
        assertEquals(0, absentOutcome.releasedQuantity());
        verify(inventoryRepository, never()).save(any(Inventory.class));
        verify(reservationRepository).save(argThat(r ->
                "order-502-product-999".equals(r.getReservationKey())
                        && r.getProductId().equals(999L)
                        && r.getOrderId().equals(502L)
                        && r.getQuantity() == 2
                        && r.getStatus() == InventoryReservation.ReservationStatus.CANCELLED));
    }

    @Test
    @DisplayName("Replenishment exceeding combined physical stock capacity with reserved stock throws INVALID_QUANTITY")
    void addStock_exceedingPhysicalCapacityWithReservedStock_throwsInvalidQuantity() {
        testInventory.setAvailableQuantity(Integer.MAX_VALUE - 10); // 2,147,483,637
        testInventory.setReservedQuantity(10); // physical = 2,147,483,647
        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));

        InvalidRequestException ex = assertThrows(InvalidRequestException.class,
                () -> inventoryService.addStock(1L, 1));
        assertEquals("INVALID_QUANTITY", ex.getErrorCode());
        assertEquals(Integer.MAX_VALUE - 10, testInventory.getAvailableQuantity());
        assertEquals(10, testInventory.getReservedQuantity());
        verify(inventoryRepository, never()).save(any(Inventory.class));
    }

    @Test
    @DisplayName("Replenishment reaching exact MAX_INT physical capacity allows subsequent reservation release")
    void addStock_exactPhysicalCapacityBoundary_allowsSubsequentRelease() {
        testInventory.setAvailableQuantity(Integer.MAX_VALUE - 11); // 2,147,483,636
        testInventory.setReservedQuantity(10); // physical = 2,147,483,646
        InventoryReservation reservation = new InventoryReservation("order-700-product-1", 700L, 1L, 10);
        reservation.setStatus(InventoryReservation.ReservationStatus.RESERVED);

        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));
        when(inventoryRepository.save(any(Inventory.class))).thenAnswer(inv -> inv.getArgument(0));
        when(reservationRepository.findByReservationKeyForUpdate("order-700-product-1"))
                .thenReturn(Optional.of(reservation));

        InventoryDTO replenished = inventoryService.addStock(1L, 1);
        assertEquals(Integer.MAX_VALUE - 10, replenished.getAvailableQuantity());
        assertEquals(10, replenished.getReservedQuantity());

        assertTrue(inventoryService.releaseInventory(1L, 10, 700L, null));
        assertEquals(Integer.MAX_VALUE, testInventory.getAvailableQuantity());
        assertEquals(0, testInventory.getReservedQuantity());
    }

    @Test
    @DisplayName("Absolute availableQuantity update exceeding combined physical capacity throws INVALID_QUANTITY")
    void updateInventory_absoluteAvailableExceedingPhysicalCapacity_throwsInvalidQuantity() {
        testInventory.setAvailableQuantity(100);
        testInventory.setReservedQuantity(10);
        when(inventoryRepository.findByProductIdForUpdate(1L)).thenReturn(Optional.of(testInventory));

        InventoryDTO.UpdateRequest overflowReq = new InventoryDTO.UpdateRequest();
        overflowReq.setAvailableQuantity(Integer.MAX_VALUE);

        InvalidRequestException ex = assertThrows(InvalidRequestException.class,
                () -> inventoryService.updateInventory(1L, overflowReq));
        assertEquals("INVALID_QUANTITY", ex.getErrorCode());
        assertEquals(100, testInventory.getAvailableQuantity());
        assertEquals(10, testInventory.getReservedQuantity());
        verify(inventoryRepository, never()).save(any(Inventory.class));

        when(inventoryRepository.save(any(Inventory.class))).thenAnswer(inv -> inv.getArgument(0));
        InventoryDTO.UpdateRequest boundaryReq = new InventoryDTO.UpdateRequest();
        boundaryReq.setAvailableQuantity(Integer.MAX_VALUE - 10);
        InventoryDTO updated = inventoryService.updateInventory(1L, boundaryReq);
        assertEquals(Integer.MAX_VALUE - 10, updated.getAvailableQuantity());
        assertEquals(10, updated.getReservedQuantity());
    }

    @Test
    @DisplayName("Get Inventory Page - Clamps page/size, allowlists sortBy, trims search, and maps DTOs")
    void getInventoryPage_ClampsBoundsAndAllowlistsSort() {
        ArgumentCaptor<Pageable> pageableCaptor = ArgumentCaptor.forClass(Pageable.class);
        when(inventoryRepository.findPaged(eq("ELEC"), eq(List.of()), isNull(), eq("LOW_STOCK"), pageableCaptor.capture()))
                .thenReturn(new PageImpl<>(List.of(testInventory)));

        Page<InventoryDTO> page = inventoryService.getInventoryPage(-3, 500, "maliciousField", "desc", "  ELEC  ", true);
        assertEquals(1, page.getTotalElements());
        assertEquals("ELEC-001", page.getContent().get(0).getSku());

        Pageable captured = pageableCaptor.getValue();
        assertEquals(0, captured.getPageNumber());
        assertEquals(100, captured.getPageSize());
        assertEquals(Sort.Direction.DESC, captured.getSort().getOrderFor("productId").getDirection());

        when(inventoryRepository.findPaged(isNull(), eq(List.of()), isNull(), eq("ALL"), pageableCaptor.capture()))
                .thenReturn(new PageImpl<>(List.of(testInventory)));
        inventoryService.getInventoryPage(1, 0, "availableQuantity", "asc", "   ", false);
        Pageable captured2 = pageableCaptor.getValue();
        assertEquals(1, captured2.getPageNumber());
        assertEquals(1, captured2.getPageSize());
        assertEquals(Sort.Direction.ASC, captured2.getSort().getOrderFor("availableQuantity").getDirection());
        assertEquals(Sort.Direction.ASC, captured2.getSort().getOrderFor("id").getDirection());
    }
}
