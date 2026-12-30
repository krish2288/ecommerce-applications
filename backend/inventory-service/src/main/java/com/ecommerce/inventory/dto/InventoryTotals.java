package com.ecommerce.inventory.dto;

public record InventoryTotals(long totalRecords, long inStockCount, long lowStockCount,
                              long outOfStockCount, long totalAvailableUnits, long totalReservedUnits) {}
