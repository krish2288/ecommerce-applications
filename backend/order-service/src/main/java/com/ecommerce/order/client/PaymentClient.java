package com.ecommerce.order.client;

import com.ecommerce.order.dto.ApiResponse;
import com.ecommerce.order.dto.InternalPaymentSummaryResponse;
import com.ecommerce.order.exception.OrderStateException;
import com.ecommerce.order.exception.ServiceUnavailableException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import java.util.Map;

/**
 * Synchronous internal client for querying authoritative Payment Service refund state
 * and coordinating fulfillment fences before advancing an order into fulfillment stages.
 * Fails closed on errors or missing secret.
 */
@Component
public class PaymentClient {

    private static final Logger logger = LoggerFactory.getLogger(PaymentClient.class);
    private static final String INTERNAL_TOKEN_HEADER = "X-Internal-Service-Token";
    private static final ParameterizedTypeReference<ApiResponse<InternalPaymentSummaryResponse>> PAYMENT_SUMMARY_TYPE =
            new ParameterizedTypeReference<>() {};
    private static final ParameterizedTypeReference<ApiResponse<Void>> VOID_RESPONSE_TYPE =
            new ParameterizedTypeReference<>() {};

    private final RestClient restClient;
    private final String internalServiceSecret;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public PaymentClient(RestClient.Builder restClientBuilder, String paymentServiceUrl) {
        this(restClientBuilder, paymentServiceUrl, "");
    }

    @Autowired
    public PaymentClient(
            RestClient.Builder restClientBuilder,
            @Value("${services.payment.url:http://localhost:8085}") String paymentServiceUrl,
            @Value("${internal.service.secret:}") String internalServiceSecret) {
        this.restClient = restClientBuilder.baseUrl(paymentServiceUrl).build();
        this.internalServiceSecret = internalServiceSecret != null ? internalServiceSecret.trim() : "";
    }

    /**
     * Fetches the authoritative payment summary for an order via internal service authentication.
     */
    public InternalPaymentSummaryResponse getPaymentSummaryByOrderId(Long orderId) {
        if (internalServiceSecret.isEmpty()) {
            throw new ServiceUnavailableException(
                    "Internal service authentication secret is not configured",
                    "PAYMENT_VERIFICATION_UNAVAILABLE");
        }
        try {
            ApiResponse<InternalPaymentSummaryResponse> response = restClient.get()
                    .uri("/api/internal/payments/order/{orderId}", orderId)
                    .header(INTERNAL_TOKEN_HEADER, internalServiceSecret)
                    .retrieve()
                    .body(PAYMENT_SUMMARY_TYPE);

            if (response == null || !response.isSuccess() || response.getData() == null) {
                throw new ServiceUnavailableException(
                        "Payment service returned an invalid payment summary payload",
                        "PAYMENT_VERIFICATION_UNAVAILABLE");
            }
            return response.getData();
        } catch (HttpClientErrorException.NotFound ex) {
            throw new ServiceUnavailableException(
                    "Authoritative payment record not found for order: " + orderId,
                    "PAYMENT_VERIFICATION_UNAVAILABLE",
                    ex);
        } catch (HttpClientErrorException.Unauthorized | HttpClientErrorException.Forbidden ex) {
            throw new ServiceUnavailableException(
                    "Payment service rejected internal verification credentials",
                    "PAYMENT_VERIFICATION_UNAVAILABLE",
                    ex);
        } catch (RestClientException ex) {
            logger.warn("Payment verification lookup failed for orderId={}: {}", orderId, ex.getMessage());
            throw new ServiceUnavailableException(
                    "Payment service is currently unavailable to verify refund state",
                    "PAYMENT_VERIFICATION_UNAVAILABLE",
                    ex);
        }
    }

    /**
     * Atomically locks the payment row in Payment Service, verifies refund/settlement state,
     * and acquires a short-lived fulfillment fence before committing order advancement.
     */
    public InternalPaymentSummaryResponse authorizeFulfillment(Long orderId, String fenceToken) {
        if (internalServiceSecret.isEmpty()) {
            throw new ServiceUnavailableException(
                    "Internal service authentication secret is not configured",
                    "PAYMENT_VERIFICATION_UNAVAILABLE");
        }
        try {
            ApiResponse<InternalPaymentSummaryResponse> response = restClient.post()
                    .uri("/api/internal/payments/order/{orderId}/fulfillment-authorize", orderId)
                    .contentType(MediaType.APPLICATION_JSON)
                    .header(INTERNAL_TOKEN_HEADER, internalServiceSecret)
                    .body(Map.of("fenceToken", fenceToken))
                    .retrieve()
                    .body(PAYMENT_SUMMARY_TYPE);

            if (response == null || !response.isSuccess() || response.getData() == null) {
                throw new ServiceUnavailableException(
                        "Payment service returned an invalid fulfillment authorization payload",
                        "PAYMENT_VERIFICATION_UNAVAILABLE");
            }
            return response.getData();
        } catch (HttpClientErrorException.Conflict ex) {
            String body = ex.getResponseBodyAsString();
            String msg = "Cannot advance fulfillment due to conflicting payment or refund state";
            String code = "PAYMENT_REFUND_BLOCKS_FULFILLMENT";
            try {
                if (body != null && !body.isBlank()) {
                    JsonNode root = objectMapper.readTree(body);
                    if (root.hasNonNull("message")) {
                        msg = root.get("message").asText();
                    }
                    if (root.hasNonNull("errorCode")) {
                        code = root.get("errorCode").asText();
                    }
                }
            } catch (Exception ignored) {
                // Preserve safe fallback message and conflict code
            }
            throw new OrderStateException(msg, code);
        } catch (HttpClientErrorException.NotFound ex) {
            throw new ServiceUnavailableException(
                    "Authoritative payment record not found for order: " + orderId,
                    "PAYMENT_VERIFICATION_UNAVAILABLE",
                    ex);
        } catch (HttpClientErrorException.Unauthorized | HttpClientErrorException.Forbidden ex) {
            throw new ServiceUnavailableException(
                    "Payment service rejected internal fulfillment authorization credentials",
                    "PAYMENT_VERIFICATION_UNAVAILABLE",
                    ex);
        } catch (RestClientException ex) {
            logger.warn("Fulfillment authorization failed for orderId={}: {}", orderId, ex.getMessage());
            throw new ServiceUnavailableException(
                    "Payment service is currently unavailable to authorize fulfillment",
                    "PAYMENT_VERIFICATION_UNAVAILABLE",
                    ex);
        }
    }

    /**
     * Best-effort cleanup of the fulfillment fence after Order Service commits or cleanly aborts before commit.
     */
    public void releaseFulfillmentSafely(Long orderId, String fenceToken) {
        releaseFulfillmentSafely(orderId, fenceToken, false);
    }

    /**
     * Best-effort cleanup of the fulfillment fence, propagating whether Order Service durably committed
     * fulfillment so Payment Service records its monotonic fulfillment latch.
     */
    public void releaseFulfillmentSafely(Long orderId, String fenceToken, boolean committed) {
        if (internalServiceSecret.isEmpty() || orderId == null || fenceToken == null || fenceToken.isBlank()) {
            return;
        }
        try {
            restClient.post()
                    .uri("/api/internal/payments/order/{orderId}/fulfillment-release", orderId)
                    .contentType(MediaType.APPLICATION_JSON)
                    .header(INTERNAL_TOKEN_HEADER, internalServiceSecret)
                    .body(Map.of("fenceToken", fenceToken, "committed", committed))
                    .retrieve()
                    .body(VOID_RESPONSE_TYPE);
        } catch (Exception ex) {
            logger.debug("Best-effort fulfillment fence release failed for orderId={}: {}", orderId, ex.getMessage());
        }
    }
}
