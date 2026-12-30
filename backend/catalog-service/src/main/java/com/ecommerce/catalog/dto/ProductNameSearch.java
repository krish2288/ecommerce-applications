package com.ecommerce.catalog.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

import java.util.List;

public record ProductNameSearch(List<Match> matches, boolean tooMany) {
    public record Query(@NotBlank @Size(max = 100) String keyword) {}
    public record Match(Long id, String name) {}
}
