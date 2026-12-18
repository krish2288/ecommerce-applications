package com.ecommerce.order.controller;

import com.ecommerce.order.dto.ApiResponse;
import com.ecommerce.order.dto.OrderDTO;
import com.ecommerce.order.service.OrderService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Trusted internal coordination endpoints used exclusively by authenticated sibling
 * microservices (never exposed via Gateway or customer/ADMIN JWT roles alone).
 */
@RestController
@RequestMapping("/api/internal/orders")
@PreAuthorize("hasRole('INTERNAL_SERVICE')")
public class InternalOrderController {

    private final OrderService orderService;

    public InternalOrderController(OrderService orderService) {
        this.orderService = orderService;
    }

    @GetMapping("/{orderId}")
    public ResponseEntity<ApiResponse<OrderDTO>> getOrderSummary(@PathVariable Long orderId) {
        return ResponseEntity.ok(ApiResponse.success(
                "Order summary retrieved",
                orderService.getInternalOrderSummary(orderId)));
    }

    @PostMapping("/{orderId}/payment-claim")
    public ResponseEntity<ApiResponse<OrderDTO.PaymentClaimSummaryDTO>> acquirePaymentClaim(
            @PathVariable Long orderId,
            @Valid @RequestBody OrderDTO.AcquirePaymentClaimRequest request) {
        OrderDTO.PaymentClaimSummaryDTO claim = (request.getExpectedCurrency() != null && !request.getExpectedCurrency().isBlank())
                ? orderService.acquirePaymentClaim(
                        orderId,
                        request.getCustomerId(),
                        request.getAttemptId(),
                        request.getExpectedAmount(),
                        request.getExpectedCurrency())
                : orderService.acquirePaymentClaim(
                        orderId,
                        request.getCustomerId(),
                        request.getAttemptId(),
                        request.getExpectedAmount());
        return ResponseEntity.ok(ApiResponse.success("Payment claim acquired", claim));
    }

    @PostMapping("/{orderId}/payment-claim/outcome")
    public ResponseEntity<ApiResponse<OrderDTO.PaymentClaimSummaryDTO>> recordPaymentClaimOutcome(
            @PathVariable Long orderId,
            @Valid @RequestBody OrderDTO.PaymentClaimOutcomeRequest request) {
        OrderDTO.PaymentClaimSummaryDTO updated = orderService.recordPaymentClaimOutcome(
                orderId,
                request.getCustomerId(),
                request.getAttemptId(),
                request.getOutcomeStatus(),
                request.getReason());
        return ResponseEntity.ok(ApiResponse.success("Payment claim outcome recorded", updated));
    }
}
