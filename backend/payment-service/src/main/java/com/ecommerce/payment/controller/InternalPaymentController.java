package com.ecommerce.payment.controller;

import com.ecommerce.payment.dto.ApiResponse;
import com.ecommerce.payment.dto.PaymentDTO;
import com.ecommerce.payment.service.PaymentService;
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
 * Trusted internal endpoints consumed by Order Service to verify authoritative payment
 * and refund status prior to fulfillment progression. Never exposed via API Gateway.
 */
@RestController
@RequestMapping("/api/internal/payments")
@PreAuthorize("hasRole('INTERNAL_SERVICE')")
public class InternalPaymentController {

    private final PaymentService paymentService;

    public InternalPaymentController(PaymentService paymentService) {
        this.paymentService = paymentService;
    }

    @GetMapping("/order/{orderId}")
    public ResponseEntity<ApiResponse<PaymentDTO>> getPaymentSummaryByOrderId(@PathVariable Long orderId) {
        PaymentDTO summary = paymentService.getInternalPaymentSummaryByOrderId(orderId);
        return ResponseEntity.ok(ApiResponse.success("Payment summary retrieved", summary));
    }

    @PostMapping("/order/{orderId}/fulfillment-authorize")
    public ResponseEntity<ApiResponse<PaymentDTO>> authorizeFulfillment(
            @PathVariable Long orderId,
            @Valid @RequestBody PaymentDTO.FulfillmentFenceRequest request) {
        PaymentDTO authorized = paymentService.authorizeFulfillment(orderId, request.getFenceToken());
        return ResponseEntity.ok(ApiResponse.success("Fulfillment authorized against payment", authorized));
    }

    @PostMapping("/order/{orderId}/fulfillment-release")
    public ResponseEntity<ApiResponse<Void>> releaseFulfillment(
            @PathVariable Long orderId,
            @Valid @RequestBody PaymentDTO.FulfillmentFenceRequest request) {
        paymentService.releaseFulfillment(
                orderId,
                request.getFenceToken(),
                Boolean.TRUE.equals(request.getCommitted()));
        return ResponseEntity.ok(ApiResponse.success("Fulfillment fence released", null));
    }
}
