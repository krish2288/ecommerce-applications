package com.ecommerce.api;

import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import tools.jackson.databind.json.JsonMapper;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

class PageResponseTest {

    private final JsonMapper json = JsonMapper.builder().build();

    @Test
    void preservesTheCompleteFlatResponseIncludingSortAndOffset() {
        var page = new PageImpl<>(List.of("item-3"), PageRequest.of(1, 2, Sort.by("id")), 3);
        var expected = json.readTree("""
                {
                  "content":["item-3"], "number":1, "size":2, "totalElements":3, "totalPages":2,
                  "first":false, "last":true, "empty":false, "numberOfElements":1,
                  "sort":{"empty":false, "sorted":true, "unsorted":false},
                  "pageable":{"pageNumber":1, "pageSize":2, "offset":2, "paged":true, "unpaged":false,
                              "sort":{"empty":false, "sorted":true, "unsorted":false}}
                }
                """);
        assertEquals(expected, json.readTree(json.writeValueAsString(PageResponse.from(page))));
    }

    @Test
    void keepsCountsAndTheRequestedIndexBeyondTheLastPage() {
        var page = new PageImpl<>(List.of(), PageRequest.of(5, 10), 23);
        var expected = json.readTree("""
                {
                  "content":[], "number":5, "size":10, "totalElements":23, "totalPages":3,
                  "first":false, "last":true, "empty":true, "numberOfElements":0,
                  "sort":{"empty":true, "sorted":false, "unsorted":true},
                  "pageable":{"pageNumber":5, "pageSize":10, "offset":50, "paged":true, "unpaged":false,
                              "sort":{"empty":true, "sorted":false, "unsorted":true}}
                }
                """);
        assertEquals(expected, json.readTree(json.writeValueAsString(PageResponse.from(page))));
    }

    @Test
    void preservesUnpagedResultsWithoutCallingUnsupportedOffsetMethods() {
        var page = new PageImpl<>(List.of("item"));
        var data = json.readTree(json.writeValueAsString(PageResponse.from(page)));
        assertEquals("INSTANCE", data.get("pageable").asString());
        assertEquals(1, data.get("totalPages").asInt());
        assertEquals("item", data.get("content").get(0).asString());
    }

    @Test
    void preservesLongTotalsAndOffsets() {
        var page = new PageImpl<>(List.of("item"), PageRequest.of(300_000_000, 10), 4_000_000_000L);
        var data = json.readTree(json.writeValueAsString(PageResponse.from(page)));
        assertEquals(4_000_000_000L, data.get("totalElements").asLong());
        assertEquals(3_000_000_000L, data.get("pageable").get("offset").asLong());
    }
}
