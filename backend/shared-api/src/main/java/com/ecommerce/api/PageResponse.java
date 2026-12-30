package com.ecommerce.api;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;

import java.util.List;

/** Stable, flat pagination fields shared by the HTTP APIs and the Angular client. */
public record PageResponse<T>(
        List<T> content,
        int number,
        int size,
        long totalElements,
        int totalPages,
        int numberOfElements,
        boolean first,
        boolean last,
        boolean empty,
        SortInfo sort,
        Paging pageable) {

    public static <T> PageResponse<T> from(Page<T> page) {
        Pageable request = page.getPageable();
        Paging paging = request.isPaged()
                ? new PageInfo(request.getPageNumber(), request.getPageSize(), request.getOffset(),
                        true, false, SortInfo.from(request.getSort()))
                : Unpaged.INSTANCE;
        // An out-of-range page can have no items and still have a nonzero total.
        return new PageResponse<>(page.getContent(), page.getNumber(), page.getSize(),
                page.getTotalElements(), page.getTotalPages(), page.getNumberOfElements(),
                page.isFirst(), page.isLast(), page.isEmpty(), SortInfo.from(page.getSort()), paging);
    }

    public record SortInfo(boolean empty, boolean sorted, boolean unsorted) {
        static SortInfo from(Sort sort) {
            return new SortInfo(sort.isEmpty(), sort.isSorted(), sort.isUnsorted());
        }
    }

    public sealed interface Paging {}

    public record PageInfo(int pageNumber, int pageSize, long offset, boolean paged, boolean unpaged,
                           SortInfo sort) implements Paging {}

    // Preserve the original "INSTANCE" JSON value for unpaged results.
    public enum Unpaged implements Paging { INSTANCE }
}
