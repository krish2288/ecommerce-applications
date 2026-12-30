package com.ecommerce.inventory.service;

import com.ecommerce.inventory.dto.InventoryDTO;
import com.ecommerce.inventory.dto.InventoryPage;
import com.ecommerce.inventory.entity.Inventory;
import com.ecommerce.inventory.entity.InventoryReservation;
import com.ecommerce.inventory.exception.DuplicateResourceException;
import com.ecommerce.inventory.exception.InsufficientInventoryException;
import com.ecommerce.inventory.exception.InvalidRequestException;
import com.ecommerce.inventory.exception.InvalidReservationStateException;
import com.ecommerce.inventory.exception.ResourceNotFoundException;
import com.ecommerce.inventory.repository.InventoryRepository;
import com.ecommerce.inventory.repository.InventoryReservationRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * Core inventory domain service managing stock balances, pessimistic row-locked
 * reservations, releases, and confirmations.
 *
 * <p>Stock accounting invariant: total physical stock equals
 * {@code availableQuantity + reservedQuantity}. Reserving moves units from
 * available to reserved; releasing moves units back; confirming (deducting)
 * removes units from reserved after order fulfillment/payment.</p>
 */
@Service
@Transactional(readOnly = true)
public class InventoryService {

    private static final Logger logger = LoggerFactory.getLogger(InventoryService.class);
    private static final int MAX_PAGE_SIZE = 100;
    private static final Set<String> ALLOWED_SORT_FIELDS = Set.of(
            "productId", "sku", "availableQuantity", "reservedQuantity", "reorderLevel", "updatedAt");

    private final InventoryRepository inventoryRepository;
    private final InventoryReservationRepository reservationRepository;

    public InventoryService(
            InventoryRepository inventoryRepository,
            InventoryReservationRepository reservationRepository) {
        this.inventoryRepository = inventoryRepository;
        this.reservationRepository = reservationRepository;
    }

    public InventoryDTO getInventoryByProductId(Long productId) {
        Inventory inventory = inventoryRepository.findByProductId(productId)
                .orElseThrow(() -> new ResourceNotFoundException("Inventory not found for product: " + productId));
        return mapToDTO(inventory);
    }

    public List<InventoryDTO> getAllInventory() {
        return inventoryRepository.findAll().stream()
                .map(this::mapToDTO)
                .toList();
    }

    public Page<InventoryDTO> getInventoryPage(
            int page,
            int size,
            String sortBy,
            String sortDir,
            String search,
            boolean lowStockOnly) {
        return inventoryRepository.findPaged(trimToNull(search), List.of(), null,
                        lowStockOnly ? "LOW_STOCK" : "ALL", pageable(page, size, sortBy, sortDir))
                .map(this::mapToDTO);
    }

    public InventoryPage getAdminPage(InventoryPage.Query query) {
        String search = trimToNull(query.search());
        List<Long> matches = new ArrayList<>(query.nameMatches());
        if (search != null && search.matches("#?[1-9][0-9]{0,17}")) {
            matches.add(Long.parseLong(search.replace("#", "")));
        }
        Page<InventoryDTO> items = inventoryRepository.findPaged(search, matches,
                trimToNull(query.warehouse()), query.status(),
                pageable(query.page(), query.size(), query.sortBy(), query.sortDir())).map(this::mapToDTO);
        return new InventoryPage(items.getContent(), items.getNumber(), items.getSize(), items.getTotalElements(),
                items.getTotalPages(), inventoryRepository.totals(), inventoryRepository.warehouses(),
                provisionedIds(query.catalogIds()));
    }

    public List<Long> provisionedIds(List<Long> candidates) {
        return candidates.isEmpty() ? List.of() : inventoryRepository.provisionedIds(candidates);
    }

    private Pageable pageable(int page, int size, String sortBy, String sortDir) {
        int safePage = Math.max(page, 0);
        int safeSize = Math.min(Math.max(size, 1), MAX_PAGE_SIZE);
        String safeSortField = (sortBy != null && ALLOWED_SORT_FIELDS.contains(sortBy)) ? sortBy : "productId";
        Sort.Direction direction = "desc".equalsIgnoreCase(sortDir) ? Sort.Direction.DESC : Sort.Direction.ASC;
        Sort sort = "productId".equals(safeSortField)
                ? Sort.by(direction, safeSortField)
                : Sort.by(direction, safeSortField).and(Sort.by(direction, "id"));
        // JPA offsets must fit in an int, even for a stale page in a bookmarked URL.
        return PageRequest.of(Math.min(safePage, Integer.MAX_VALUE / safeSize), safeSize, sort);
    }

    public List<InventoryDTO> getLowStockItems() {
        return inventoryRepository.findLowStockItems().stream()
                .map(this::mapToDTO)
                .toList();
    }

    @Transactional
    public InventoryDTO createInventory(InventoryDTO.CreateRequest request) {
        if (inventoryRepository.existsByProductId(request.getProductId())) {
            throw new DuplicateResourceException("Inventory already exists for product: " + request.getProductId(),
                    "DUPLICATE_INVENTORY");
        }

        int initialAvailable = requireValidQuantityField(request.getAvailableQuantity(), "available");
        validatePhysicalCapacity(initialAvailable, 0L);

        Inventory inventory = new Inventory();
        inventory.setProductId(request.getProductId());
        inventory.setSku(request.getSku().trim());
        inventory.setAvailableQuantity(initialAvailable);
        inventory.setReservedQuantity(0);
        inventory.setReorderLevel(request.getReorderLevel() != null ? request.getReorderLevel() : 10);
        inventory.setWarehouseLocation(trimToNull(request.getWarehouseLocation()));

        inventory = inventoryRepository.save(inventory);
        logger.info("Inventory created: productId={}, available={}",
                inventory.getProductId(), inventory.getAvailableQuantity());
        return mapToDTO(inventory);
    }

    @Transactional
    public InventoryDTO updateInventory(Long productId, InventoryDTO.UpdateRequest request) {
        Inventory inventory = lockInventoryByProductId(productId);

        if (request.getAvailableQuantity() != null) {
            long nextAvailable = requireValidQuantityField(request.getAvailableQuantity(), "available");
            long currentReserved = requireValidQuantityField(inventory.getReservedQuantity(), "reserved");
            validatePhysicalCapacity(nextAvailable, currentReserved);
            inventory.setAvailableQuantity((int) nextAvailable);
        }
        if (request.getReorderLevel() != null) {
            inventory.setReorderLevel(request.getReorderLevel());
        }
        if (request.getWarehouseLocation() != null) {
            inventory.setWarehouseLocation(trimToNull(request.getWarehouseLocation()));
        }

        inventory = inventoryRepository.save(inventory);
        logger.info("Inventory updated: productId={}", productId);
        return mapToDTO(inventory);
    }

    @Transactional
    public InventoryDTO addStock(Long productId, Integer quantity) {
        requirePositiveQuantity(quantity);
        Inventory inventory = lockInventoryByProductId(productId);
        long currentAvailable = requireValidQuantityField(inventory.getAvailableQuantity(), "available");
        long currentReserved = requireValidQuantityField(inventory.getReservedQuantity(), "reserved");
        long nextAvailable = currentAvailable + (long) quantity;
        validatePhysicalCapacity(nextAvailable, currentReserved);
        inventory.setAvailableQuantity((int) nextAvailable);
        inventory = inventoryRepository.save(inventory);
        logger.info("Stock added: productId={}, added={}, available={}",
                productId, quantity, inventory.getAvailableQuantity());
        return mapToDTO(inventory);
    }

    @Transactional
    public InventoryDTO reserveInventory(Long productId, Integer quantity) {
        return reserveInventory(productId, quantity, null, null).inventory();
    }

    /**
     * Reserves stock atomically under a database pessimistic write lock so concurrent
     * reservations cannot read stale balances or oversell stock.
     */
    @Transactional
    public ReservationOutcome reserveInventory(
            Long productId,
            Integer quantity,
            Long orderId,
            String reservationKey) {

        requirePositiveQuantity(quantity);
        String effectiveKey = resolveReservationKey(productId, orderId, reservationKey);

        // Lock inventory row before inspecting reservation state so concurrent retries serialize cleanly.
        Inventory inventory = lockInventoryByProductId(productId);

        if (effectiveKey != null) {
            Optional<InventoryReservation> existing = reservationRepository.findByReservationKeyForUpdate(effectiveKey);
            if (existing.isPresent()) {
                InventoryReservation reservation = existing.get();
                if (reservation.getStatus() == InventoryReservation.ReservationStatus.RESERVED) {
                    logger.info("Idempotent reservation replay ignored: key={}", effectiveKey);
                    return new ReservationOutcome(mapToDTO(inventory), false);
                }
                throw new InvalidReservationStateException(
                        "Reservation already terminated with status " + reservation.getStatus(),
                        "RESERVATION_ALREADY_TERMINATED");
            }
        }

        // Check availability while holding the inventory lock to prevent concurrent overselling.
        if (inventory.getAvailableQuantity() < quantity) {
            throw new InsufficientInventoryException(
                    String.format("Insufficient stock for product %d. Available: %d, Requested: %d",
                            productId, inventory.getAvailableQuantity(), quantity));
        }

        long currentAvailable = requireValidQuantityField(inventory.getAvailableQuantity(), "available");
        long currentReserved = requireValidQuantityField(inventory.getReservedQuantity(), "reserved");
        long nextAvailable = currentAvailable - (long) quantity;
        long nextReserved = currentReserved + (long) quantity;
        validatePhysicalCapacity(nextAvailable, nextReserved);
        inventory.setAvailableQuantity((int) nextAvailable);
        inventory.setReservedQuantity((int) nextReserved);
        inventory = inventoryRepository.save(inventory);

        if (effectiveKey != null) {
            InventoryReservation reservation = new InventoryReservation(effectiveKey, orderId, productId, quantity);
            reservationRepository.save(reservation);
        }

        logger.info("Inventory reserved: productId={}, quantity={}, available={}, reserved={}",
                productId, quantity, inventory.getAvailableQuantity(), inventory.getReservedQuantity());
        return new ReservationOutcome(mapToDTO(inventory), true);
    }

    @Transactional
    public void releaseInventory(Long productId, Integer quantity) {
        releaseInventory(productId, quantity, null, null);
    }

    /**
     * Releases previously reserved stock back to available stock.
     * Reuses reservation state when an order/reservation key is provided so duplicate
     * release events cannot inflate available stock.
     */
    @Transactional
    public boolean releaseInventory(
            Long productId,
            Integer quantity,
            Long orderId,
            String reservationKey) {

        requirePositiveQuantity(quantity);
        String effectiveKey = resolveReservationKey(productId, orderId, reservationKey);

        Inventory inventory = lockInventoryByProductId(productId);
        int releaseQuantity = quantity;

        if (effectiveKey != null) {
            InventoryReservation reservation = reservationRepository.findByReservationKeyForUpdate(effectiveKey)
                    .orElseThrow(() -> new ResourceNotFoundException(
                            "Reservation not found for key: " + effectiveKey, "RESERVATION_NOT_FOUND"));

            if (orderId != null && (reservation.getOrderId() == null || !reservation.getOrderId().equals(orderId))) {
                throw new InvalidReservationStateException(
                        "Reservation does not belong to order: " + orderId,
                        "RESERVATION_OWNERSHIP_MISMATCH");
            }
            if (!reservation.getProductId().equals(productId)) {
                throw new InvalidReservationStateException(
                        "Reservation product mismatch for key: " + effectiveKey,
                        "RESERVATION_PRODUCT_MISMATCH");
            }
            if (reservation.getStatus() == InventoryReservation.ReservationStatus.RELEASED
                    || reservation.getStatus() == InventoryReservation.ReservationStatus.CANCELLED) {
                logger.info("Idempotent release replay ignored (status={}): key={}", reservation.getStatus(), effectiveKey);
                return false;
            }
            if (reservation.getStatus() == InventoryReservation.ReservationStatus.CONFIRMED) {
                throw new InvalidReservationStateException(
                        "Cannot release an already confirmed reservation: " + effectiveKey,
                        "RESERVATION_ALREADY_CONFIRMED");
            }
            releaseQuantity = reservation.getQuantity();
            if (inventory.getReservedQuantity() < releaseQuantity) {
                throw new InvalidReservationStateException(
                        String.format("Reserved balance (%d) is lower than release quantity (%d)",
                                inventory.getReservedQuantity(), releaseQuantity));
            }
            reservation.setStatus(InventoryReservation.ReservationStatus.RELEASED);
            reservationRepository.save(reservation);
        } else if (inventory.getReservedQuantity() < releaseQuantity) {
            throw new InvalidReservationStateException(
                    String.format("Cannot release %d units when only %d units are reserved",
                            releaseQuantity, inventory.getReservedQuantity()));
        }

        long nextReserved = (long) inventory.getReservedQuantity() - (long) releaseQuantity;
        long nextAvailable = (long) inventory.getAvailableQuantity() + (long) releaseQuantity;
        validatePhysicalCapacity(nextAvailable, nextReserved);
        inventory.setReservedQuantity((int) nextReserved);
        inventory.setAvailableQuantity((int) nextAvailable);
        inventoryRepository.save(inventory);

        logger.info("Inventory released: productId={}, quantity={}, available={}, reserved={}",
                productId, releaseQuantity, inventory.getAvailableQuantity(), inventory.getReservedQuantity());
        return true;
    }

    @Transactional
    public void deductInventory(Long productId, Integer quantity) {
        deductInventory(productId, quantity, null, null);
    }

    /**
     * Confirms a reservation by permanently deducting reserved stock once an order is finalized.
     */
    @Transactional
    public boolean deductInventory(
            Long productId,
            Integer quantity,
            Long orderId,
            String reservationKey) {

        requirePositiveQuantity(quantity);
        String effectiveKey = resolveReservationKey(productId, orderId, reservationKey);

        Inventory inventory = lockInventoryByProductId(productId);
        int deductQuantity = quantity;

        if (effectiveKey != null) {
            InventoryReservation reservation = reservationRepository.findByReservationKeyForUpdate(effectiveKey)
                    .orElseThrow(() -> new ResourceNotFoundException(
                            "Reservation not found for key: " + effectiveKey, "RESERVATION_NOT_FOUND"));

            if (orderId != null && (reservation.getOrderId() == null || !reservation.getOrderId().equals(orderId))) {
                throw new InvalidReservationStateException(
                        "Reservation does not belong to order: " + orderId,
                        "RESERVATION_OWNERSHIP_MISMATCH");
            }
            if (!reservation.getProductId().equals(productId)) {
                throw new InvalidReservationStateException(
                        "Reservation product mismatch for key: " + effectiveKey,
                        "RESERVATION_PRODUCT_MISMATCH");
            }
            if (!reservation.getQuantity().equals(quantity)) {
                throw new InvalidReservationStateException(
                        "Reservation quantity mismatch for key: " + effectiveKey,
                        "RESERVATION_QUANTITY_MISMATCH");
            }
            if (reservation.getStatus() == InventoryReservation.ReservationStatus.CONFIRMED) {
                logger.info("Idempotent confirmation replay ignored: key={}", effectiveKey);
                return false;
            }
            if (reservation.getStatus() == InventoryReservation.ReservationStatus.RELEASED
                    || reservation.getStatus() == InventoryReservation.ReservationStatus.CANCELLED) {
                throw new InvalidReservationStateException(
                        "Cannot confirm a terminated reservation (" + reservation.getStatus() + "): " + effectiveKey);
            }
            deductQuantity = reservation.getQuantity();
            if (inventory.getReservedQuantity() < deductQuantity) {
                throw new InvalidReservationStateException(
                        String.format("Reserved balance (%d) is lower than confirmation quantity (%d)",
                                inventory.getReservedQuantity(), deductQuantity));
            }
            reservation.setStatus(InventoryReservation.ReservationStatus.CONFIRMED);
            reservationRepository.save(reservation);
        } else if (inventory.getReservedQuantity() < deductQuantity) {
            throw new InvalidReservationStateException(
                    String.format("Cannot deduct %d units when only %d units are reserved",
                            deductQuantity, inventory.getReservedQuantity()));
        }

        inventory.setReservedQuantity(inventory.getReservedQuantity() - deductQuantity);
        inventoryRepository.save(inventory);

        logger.info("Inventory deducted: productId={}, quantity={}, reserved={}",
                productId, deductQuantity, inventory.getReservedQuantity());
        return true;
    }

    @Transactional(readOnly = true)
    public boolean checkAvailability(Long productId, Integer quantity) {
        requirePositiveQuantity(quantity);
        return inventoryRepository.findByProductId(productId)
                .map(inv -> inv.getAvailableQuantity() >= quantity)
                .orElse(false);
    }

    @Transactional(readOnly = true)
    public List<InventoryReservation> getReservationsForOrder(Long orderId) {
        if (orderId == null) {
            return List.of();
        }
        return reservationRepository.findByOrderIdOrderByIdAsc(orderId);
    }

    /**
     * Authoritatively handles order cancellation events in {@code inventory-service}, distinguishing
     * active reserved stock, pre-reservation cancellations (including products whose inventory row
     * has not been provisioned yet — persisting a durable {@code CANCELLED} tombstone in
     * {@code inventory_reservations} without altering stock balances or creating synthetic inventory rows),
     * and duplicate replays.
     *
     * <p>Maintains strict global {@code Inventory -> InventoryReservation} pessimistic write-lock
     * ordering to prevent deadlocks and MVCC snapshot anomalies against concurrent {@link #reserveInventory}.</p>
     */
    @Transactional
    public CancellationOutcome cancelOrReleaseOrderReservation(
            Long productId,
            Integer quantity,
            Long orderId,
            String reservationKey) {

        requirePositiveQuantity(quantity);
        String effectiveKey = resolveReservationKey(productId, orderId, reservationKey);
        if (effectiveKey == null) {
            throw new InvalidRequestException("Order ID or reservation key is required", "INVALID_RESERVATION_KEY");
        }

        Optional<Inventory> inventoryOpt = inventoryRepository.findByProductIdForUpdate(productId);
        Optional<InventoryReservation> existingOpt = reservationRepository.findByReservationKeyForUpdate(effectiveKey);

        if (existingOpt.isPresent()) {
            InventoryReservation reservation = existingOpt.get();
            validateReservationOwnership(reservation, orderId, productId, effectiveKey);

            return switch (reservation.getStatus()) {
                case RELEASED -> {
                    logger.info("Idempotent cancellation replay ignored (already RELEASED): key={}", effectiveKey);
                    yield new CancellationOutcome(CancellationOutcome.Resolution.ALREADY_RELEASED, 0);
                }
                case CANCELLED -> {
                    logger.info("Idempotent cancellation replay ignored (already CANCELLED): key={}", effectiveKey);
                    yield new CancellationOutcome(CancellationOutcome.Resolution.ALREADY_CANCELLED, 0);
                }
                case CONFIRMED -> throw new InvalidReservationStateException(
                        "Cannot release an already confirmed reservation: " + effectiveKey,
                        "RESERVATION_ALREADY_CONFIRMED");
                case RESERVED -> {
                    Inventory inventory = inventoryOpt.orElseThrow(() -> new ResourceNotFoundException(
                            "Inventory not found for product: " + productId, "INVENTORY_NOT_FOUND"));
                    int releaseQuantity = reservation.getQuantity();
                    if (inventory.getReservedQuantity() < releaseQuantity) {
                        throw new InvalidReservationStateException(
                                String.format("Reserved balance (%d) is lower than release quantity (%d)",
                                        inventory.getReservedQuantity(), releaseQuantity));
                    }
                    reservation.setStatus(InventoryReservation.ReservationStatus.RELEASED);
                    reservationRepository.save(reservation);

                    long nextReserved = (long) inventory.getReservedQuantity() - (long) releaseQuantity;
                    long nextAvailable = (long) inventory.getAvailableQuantity() + (long) releaseQuantity;
                    validatePhysicalCapacity(nextAvailable, nextReserved);
                    inventory.setReservedQuantity((int) nextReserved);
                    inventory.setAvailableQuantity((int) nextAvailable);
                    inventoryRepository.save(inventory);

                    logger.info("Inventory released on cancellation: productId={}, orderId={}, qty={}, available={}, reserved={}",
                            productId, orderId, releaseQuantity,
                            inventory.getAvailableQuantity(), inventory.getReservedQuantity());
                    yield new CancellationOutcome(CancellationOutcome.Resolution.RELEASED_RESERVED_STOCK, releaseQuantity);
                }
            };
        }

        // Cancellation arrived before reservation creation (or before inventory provisioning):
        // persist a durable CANCELLED tombstone storing positive requested quantity (> 0 CHECK constraint)
        // without creating synthetic inventory rows or altering stock balances so late ORDER_CREATED fails closed.
        InventoryReservation tombstone = new InventoryReservation(effectiveKey, orderId, productId, quantity);
        tombstone.setStatus(InventoryReservation.ReservationStatus.CANCELLED);
        reservationRepository.save(tombstone);
        logger.info("Recorded durable pre-reservation CANCELLED tombstone: key={}, orderId={}, productId={}, inventoryPresent={}",
                effectiveKey, orderId, productId, inventoryOpt.isPresent());
        return new CancellationOutcome(CancellationOutcome.Resolution.CANCELLED_BEFORE_RESERVATION, 0);
    }

    private void validateReservationOwnership(
            InventoryReservation reservation, Long orderId, Long productId, String effectiveKey) {
        if (orderId != null && (reservation.getOrderId() == null || !reservation.getOrderId().equals(orderId))) {
            throw new InvalidReservationStateException(
                    "Reservation does not belong to order: " + orderId,
                    "RESERVATION_OWNERSHIP_MISMATCH");
        }
        if (!reservation.getProductId().equals(productId)) {
            throw new InvalidReservationStateException(
                    "Reservation product mismatch for key: " + effectiveKey,
                    "RESERVATION_PRODUCT_MISMATCH");
        }
    }

    private Inventory lockInventoryByProductId(Long productId) {
        return inventoryRepository.findByProductIdForUpdate(productId)
                .orElseThrow(() -> new ResourceNotFoundException(
                        "Inventory not found for product: " + productId, "INVENTORY_NOT_FOUND"));
    }

    private void requirePositiveQuantity(Integer quantity) {
        if (quantity == null || quantity < 1) {
            throw new InvalidRequestException("Quantity must be at least 1", "INVALID_QUANTITY");
        }
    }

    private int requireValidQuantityField(Integer value, String fieldName) {
        if (value == null || value < 0) {
            throw new InvalidRequestException(
                    "Invalid inventory " + fieldName + " quantity",
                    "INVALID_QUANTITY");
        }
        return value;
    }

    private void validatePhysicalCapacity(long availableQuantity, long reservedQuantity) {
        if (availableQuantity < 0
                || reservedQuantity < 0
                || availableQuantity > Integer.MAX_VALUE
                || reservedQuantity > Integer.MAX_VALUE
                || (availableQuantity + reservedQuantity) > Integer.MAX_VALUE) {
            throw new InvalidRequestException(
                    "Inventory quantities cannot be negative and total physical stock (available + reserved) cannot exceed "
                            + Integer.MAX_VALUE,
                    "INVALID_QUANTITY");
        }
    }

    private String resolveReservationKey(Long productId, Long orderId, String reservationKey) {
        if (reservationKey != null && !reservationKey.trim().isEmpty()) {
            return reservationKey.trim();
        }
        if (orderId != null) {
            return "order-" + orderId + "-product-" + productId;
        }
        return null;
    }

    private String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private InventoryDTO mapToDTO(Inventory inventory) {
        InventoryDTO dto = new InventoryDTO();
        dto.setId(inventory.getId());
        dto.setProductId(inventory.getProductId());
        dto.setSku(inventory.getSku());
        dto.setAvailableQuantity(inventory.getAvailableQuantity());
        dto.setReservedQuantity(inventory.getReservedQuantity());
        dto.setReorderLevel(inventory.getReorderLevel());
        dto.setWarehouseLocation(inventory.getWarehouseLocation());
        dto.setUpdatedAt(inventory.getUpdatedAt());

        if (inventory.getAvailableQuantity() == 0) {
            dto.setStockStatus("OUT_OF_STOCK");
        } else if (inventory.getAvailableQuantity() <= inventory.getReorderLevel()) {
            dto.setStockStatus("LOW_STOCK");
        } else {
            dto.setStockStatus("IN_STOCK");
        }
        return dto;
    }

    /**
     * Outcome returned for idempotent reservation attempts.
     */
    public record ReservationOutcome(InventoryDTO inventory, boolean newlyReserved) {
    }

    /**
     * Authoritative resolution returned when processing order cancellation against inventory state.
     */
    public record CancellationOutcome(Resolution resolution, int releasedQuantity) {
        public enum Resolution {
            RELEASED_RESERVED_STOCK,
            CANCELLED_BEFORE_RESERVATION,
            ALREADY_RELEASED,
            ALREADY_CANCELLED
        }
    }
}
