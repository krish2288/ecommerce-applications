package com.ecommerce.payment.controller;

import com.ecommerce.api.PageResponse;
import com.ecommerce.payment.dto.ApiResponse;
import com.ecommerce.payment.dto.PaymentDTO;
import com.ecommerce.payment.security.AuthenticatedUser;
import com.ecommerce.payment.service.PaymentService;
import jakarta.validation.Valid;
import org.springframework.data.domain.Page;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * REST endpoints for initiating simulated payments, retrying order event publication,
 * querying customer/admin payment history, and executing authorized refunds.
 */
@RestController
@RequestMapping("/api/payments")
public class PaymentController {

    private final PaymentService paymentService;

    public PaymentController(PaymentService paymentService) {
        this.paymentService = paymentService;
    }

    @PostMapping
    public ResponseEntity<ApiResponse<PaymentDTO>> processPayment(
            @AuthenticationPrincipal AuthenticatedUser currentUser,
            @RequestHeader(HttpHeaders.AUTHORIZATION) String authorizationHeader,
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody PaymentDTO.ProcessPaymentRequest request) {

        PaymentService.ProcessOutcome outcome =
                paymentService.processPayment(request, currentUser, authorizationHeader, idempotencyKey);

        if (!outcome.eventDispatched()) {
            return ResponseEntity.status(HttpStatus.ACCEPTED)
                    .body(ApiResponse.success(
                            "Payment finalized, but order notification event dispatch failed; retry event dispatch",
                            outcome.payment()));
        }
        HttpStatus status = outcome.idempotentReplay() ? HttpStatus.OK : HttpStatus.CREATED;
        String message = outcome.idempotentReplay() ? "Existing payment returned idempotently" : "Payment processed";
        return ResponseEntity.status(status).body(ApiResponse.success(message, outcome.payment()));
    }

    @PostMapping("/{id}/retry-event")
    public ResponseEntity<ApiResponse<PaymentDTO>> retryEventDispatch(
            @PathVariable Long id,
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        PaymentDTO payment = paymentService.retryEventDispatch(id, currentUser);
        return ResponseEntity.ok(ApiResponse.success("Payment notification event dispatched", payment));
    }

    @PostMapping("/{id}/refund")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<PaymentDTO.RefundDTO>> refundPayment(
            @PathVariable Long id,
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody PaymentDTO.RefundRequest request) {
        PaymentService.RefundOutcome outcome = paymentService.refundPayment(id, request, idempotencyKey);
        HttpStatus status = outcome.idempotentReplay() ? HttpStatus.OK : HttpStatus.CREATED;
        String message = outcome.idempotentReplay() ? "Existing refund returned idempotently" : "Refund processed";
        return ResponseEntity.status(status).body(ApiResponse.success(message, outcome.refund()));
    }

    @GetMapping("/my")
    public ResponseEntity<ApiResponse<PageResponse<PaymentDTO>>> getMyPayments(
            @AuthenticationPrincipal AuthenticatedUser currentUser,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "10") int size) {
        Page<PaymentDTO> payments = paymentService.getCustomerPayments(currentUser.getUserId(), page, size, currentUser);
        return ResponseEntity.ok(ApiResponse.success("Payments retrieved", PageResponse.from(payments)));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<PaymentDTO>> getPaymentById(
            @PathVariable Long id,
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        return ResponseEntity.ok(ApiResponse.success("Payment retrieved", paymentService.getPaymentById(id, currentUser)));
    }

    @GetMapping("/order/{orderId}")
    public ResponseEntity<ApiResponse<PaymentDTO>> getPaymentByOrderId(
            @PathVariable Long orderId,
            @RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String authorizationHeader,
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        return ResponseEntity.ok(ApiResponse.success(
                "Payment retrieved",
                paymentService.getPaymentByOrderId(orderId, currentUser, authorizationHeader)));
    }

    @GetMapping("/{id}/refunds")
    public ResponseEntity<ApiResponse<List<PaymentDTO.RefundDTO>>> getPaymentRefunds(
            @PathVariable Long id,
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        return ResponseEntity.ok(ApiResponse.success("Refunds retrieved", paymentService.getRefundsForPayment(id, currentUser)));
    }

    @GetMapping("/{id}/refunds/lookup")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<PaymentDTO.AdminRefundOperationLookupDTO>> lookupRefundOperation(
            @PathVariable Long id,
            @RequestParam String idempotencyKey) {
        return ResponseEntity.ok(ApiResponse.success(
                "Refund operation lookup completed",
                paymentService.lookupRefundOperation(id, idempotencyKey)));
    }

    @GetMapping("/customer/{customerId}")
    public ResponseEntity<ApiResponse<PageResponse<PaymentDTO>>> getPaymentsByCustomerId(
            @PathVariable Long customerId,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "10") int size,
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        Page<PaymentDTO> payments = paymentService.getCustomerPayments(customerId, page, size, currentUser);
        return ResponseEntity.ok(ApiResponse.success("Payments retrieved", PageResponse.from(payments)));
    }

    @GetMapping
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<PageResponse<PaymentDTO>>> getAllPayments(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "10") int size,
            @RequestParam(required = false) String status) {
        return ResponseEntity.ok(ApiResponse.success("Payments retrieved",
                PageResponse.from(paymentService.getAllPayments(page, size, status))));
    }

    @GetMapping("/stats")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<Map<String, Object>>> getPaymentStats() {
        return ResponseEntity.ok(ApiResponse.success("Stats retrieved", paymentService.getPaymentStats()));
    }
}
