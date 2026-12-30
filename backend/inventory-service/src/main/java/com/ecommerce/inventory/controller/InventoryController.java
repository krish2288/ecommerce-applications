package com.ecommerce.inventory.controller;

import com.ecommerce.api.PageResponse;
import com.ecommerce.inventory.dto.ApiResponse;
import com.ecommerce.inventory.dto.InventoryDTO;
import com.ecommerce.inventory.dto.InventoryPage;
import com.ecommerce.inventory.service.InventoryService;
import jakarta.validation.Valid;
import org.springframework.data.domain.Page;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * REST endpoints for checking stock availability and administering warehouse inventory.
 */
@RestController
@RequestMapping("/api/inventory")
public class InventoryController {

    private final InventoryService inventoryService;

    public InventoryController(InventoryService inventoryService) {
        this.inventoryService = inventoryService;
    }

    @GetMapping
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<List<InventoryDTO>>> getAllInventory() {
        List<InventoryDTO> inventory = inventoryService.getAllInventory();
        return ResponseEntity.ok(ApiResponse.success("Inventory retrieved", inventory));
    }

    @GetMapping("/paged")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<PageResponse<InventoryDTO>>> getInventoryPage(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(defaultValue = "productId") String sortBy,
            @RequestParam(defaultValue = "asc") String sortDir,
            @RequestParam(required = false) String search,
            @RequestParam(defaultValue = "false") boolean lowStockOnly) {
        Page<InventoryDTO> result = inventoryService.getInventoryPage(page, size, sortBy, sortDir, search, lowStockOnly);
        return ResponseEntity.ok(ApiResponse.success("Inventory page retrieved", PageResponse.from(result)));
    }

    @GetMapping("/{productId}")
    public ResponseEntity<ApiResponse<InventoryDTO>> getInventoryByProductId(@PathVariable Long productId) {
        InventoryDTO inventory = inventoryService.getInventoryByProductId(productId);
        return ResponseEntity.ok(ApiResponse.success("Inventory retrieved", inventory));
    }

    @GetMapping("/low-stock")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<List<InventoryDTO>>> getLowStockItems() {
        List<InventoryDTO> inventory = inventoryService.getLowStockItems();
        return ResponseEntity.ok(ApiResponse.success("Low stock items retrieved", inventory));
    }

    // Read-only POST keeps bounded catalog ID lists out of the request URL.
    @PostMapping("/paged")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<InventoryPage>> getAdminPage(@Valid @RequestBody InventoryPage.Query query) {
        return ResponseEntity.ok(ApiResponse.success("Inventory page retrieved", inventoryService.getAdminPage(query)));
    }

    @PostMapping("/provisioned")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<List<Long>>> provisioned(@Valid @RequestBody InventoryPage.Candidates candidates) {
        return ResponseEntity.ok(ApiResponse.success("Inventory matches retrieved",
                inventoryService.provisionedIds(candidates.productIds())));
    }

    @PostMapping
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<InventoryDTO>> createInventory(
            @Valid @RequestBody InventoryDTO.CreateRequest request) {
        InventoryDTO inventory = inventoryService.createInventory(request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success("Inventory created", inventory));
    }

    @PutMapping("/{productId}")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<InventoryDTO>> updateInventory(
            @PathVariable Long productId,
            @Valid @RequestBody InventoryDTO.UpdateRequest request) {
        InventoryDTO inventory = inventoryService.updateInventory(productId, request);
        return ResponseEntity.ok(ApiResponse.success("Inventory updated", inventory));
    }

    @PostMapping("/{productId}/add-stock")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<InventoryDTO>> addStock(
            @PathVariable Long productId,
            @Valid @RequestBody InventoryDTO.AddStockRequest request) {
        InventoryDTO inventory = inventoryService.addStock(productId, request.getQuantity());
        return ResponseEntity.ok(ApiResponse.success("Stock added", inventory));
    }

    @PostMapping("/reserve")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<InventoryDTO>> reserveInventory(
            @Valid @RequestBody InventoryDTO.ReserveRequest request) {
        InventoryDTO inventory = inventoryService.reserveInventory(
                request.getProductId(),
                request.getQuantity(),
                request.getOrderId(),
                request.getReservationKey()).inventory();
        return ResponseEntity.ok(ApiResponse.success("Inventory reserved", inventory));
    }

    @PostMapping("/release")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<Void>> releaseInventory(
            @Valid @RequestBody InventoryDTO.ReserveRequest request) {
        inventoryService.releaseInventory(
                request.getProductId(),
                request.getQuantity(),
                request.getOrderId(),
                request.getReservationKey());
        return ResponseEntity.ok(ApiResponse.success("Inventory released"));
    }

    @PostMapping("/deduct")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<Void>> deductInventory(
            @Valid @RequestBody InventoryDTO.ReserveRequest request) {
        inventoryService.deductInventory(
                request.getProductId(),
                request.getQuantity(),
                request.getOrderId(),
                request.getReservationKey());
        return ResponseEntity.ok(ApiResponse.success("Inventory deducted"));
    }

    @GetMapping("/check/{productId}")
    public ResponseEntity<ApiResponse<Boolean>> checkAvailability(
            @PathVariable Long productId,
            @RequestParam(defaultValue = "1") Integer quantity) {
        boolean available = inventoryService.checkAvailability(productId, quantity);
        return ResponseEntity.ok(ApiResponse.success("Availability check", available));
    }
}
