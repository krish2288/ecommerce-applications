package com.ecommerce.inventory.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;

import java.util.List;

/** Filtered rows and unfiltered stock metrics from the same read transaction. */
public record InventoryPage(List<InventoryDTO> content, int number, int size, long totalElements,
                            int totalPages, InventoryTotals totals, List<String> warehouses,
                            List<Long> provisionedIds) {

    // The admin catalog preview is capped at five pages of 100 products.
    public record Query(
            @Min(0) int page, @Min(1) @Max(100) int size,
            String sortBy, String sortDir,
            @Size(max = 100) String search, @Size(max = 100) String warehouse,
            @NotNull @Pattern(regexp = "ALL|IN_STOCK|LOW_STOCK|OUT_OF_STOCK") String status,
            @NotNull @Size(max = 500) List<@NotNull @Positive Long> catalogIds,
            @NotNull @Size(max = 500) List<@NotNull @Positive Long> nameMatches) {}

    public record Candidates(@NotNull @Size(max = 50) List<@NotNull @Positive Long> productIds) {}
}
