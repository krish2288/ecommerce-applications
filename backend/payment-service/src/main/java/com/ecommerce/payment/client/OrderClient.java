package com.ecommerce.payment.client;

import com.ecommerce.payment.dto.ApiResponse;
import com.ecommerce.payment.dto.OrderSummaryResponse;
import com.ecommerce.payment.exception.InvalidRequestException;
import com.ecommerce.payment.exception.PaymentStateException;
import com.ecommerce.payment.exception.ResourceNotFoundException;
import com.ecommerce.payment.exception.ServiceUnavailableException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Synchronous HTTP client for verifying order ownership/readiness and coordinating
 * authoritative payment claims with Order Service.
 */
@Component
public class OrderClient {

    private static final Logger logger = LoggerFactory.getLogger(OrderClient.class);
    private static final String INTERNAL_TOKEN_HEADER = "X-Internal-Service-Token";
    private static final ParameterizedTypeReference<ApiResponse<OrderSummaryResponse>> ORDER_RESPONSE_TYPE =
            new ParameterizedTypeReference<>() {};

    private final RestClient restClient;
    private final String internalServiceSecret;
    private final ObjectMapper objectMapper;

    public OrderClient(
            RestClient.Builder restClientBuilder,
            String orderServiceUrl) {
        this(restClientBuilder, orderServiceUrl, "", new ObjectMapper());
    }

    @Autowired
    public OrderClient(
            RestClient.Builder restClientBuilder,
            @Value("${services.order.url:http://localhost:8084}") String orderServiceUrl,
            @Value("${internal.service.secret:}") String internalServiceSecret,
            ObjectMapper objectMapper) {
        this.restClient = restClientBuilder.baseUrl(orderServiceUrl).build();
        this.internalServiceSecret = internalServiceSecret != null ? internalServiceSecret.trim() : "";
        this.objectMapper = objectMapper;
    }

    /**
     * Fetches the current trusted order state using the authenticated caller's Bearer JWT.
     */
    public OrderSummaryResponse getOrderById(Long orderId, String bearerToken) {
        String authHeader = (bearerToken != null && bearerToken.startsWith("Bearer "))
                ? bearerToken
                : "Bearer " + bearerToken;
        try {
            ApiResponse<OrderSummaryResponse> response = restClient.get()
                    .uri("/api/orders/{id}", orderId)
                    .header(HttpHeaders.AUTHORIZATION, authHeader)
                    .retrieve()
                    .body(ORDER_RESPONSE_TYPE);

            if (response == null || !response.isSuccess() || response.getData() == null) {
                throw new ServiceUnavailableException(
                        "Order service returned an invalid order payload",
                        "ORDER_SERVICE_UNAVAILABLE");
            }
            return response.getData();
        } catch (HttpClientErrorException.NotFound ex) {
            throw new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND");
        } catch (HttpClientErrorException.Forbidden ex) {
            throw new AccessDeniedException("You are not authorized to access this order");
        } catch (HttpClientErrorException.Unauthorized ex) {
            throw new ServiceUnavailableException("Order service rejected caller credentials", "ORDER_AUTH_FAILED", ex);
        } catch (RestClientException ex) {
            logger.warn("Order service lookup failed for orderId={}: {}", orderId, ex.getMessage());
            throw new ServiceUnavailableException(
                    "Order service is currently unavailable",
                    "ORDER_SERVICE_UNAVAILABLE",
                    ex);
        }
    }

    /**
     * Fetches authoritative order summary via internal service authentication (no user JWT required).
     */
    public OrderSummaryResponse getOrderSummaryInternal(Long orderId) {
        String token = requireInternalSecret();
        try {
            ApiResponse<OrderSummaryResponse> response = restClient.get()
                    .uri("/api/internal/orders/{orderId}", orderId)
                    .header(INTERNAL_TOKEN_HEADER, token)
                    .retrieve()
                    .body(ORDER_RESPONSE_TYPE);

            if (response == null || !response.isSuccess() || response.getData() == null) {
                throw new ServiceUnavailableException(
                        "Order service returned an invalid internal order payload",
                        "ORDER_SERVICE_UNAVAILABLE");
            }
            return response.getData();
        } catch (HttpClientErrorException.NotFound ex) {
            throw new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND");
        } catch (HttpClientErrorException.Forbidden | HttpClientErrorException.Unauthorized ex) {
            throw translateAuthFailure(ex);
        } catch (RestClientException ex) {
            logger.warn("Internal order lookup failed for orderId={}: {}", orderId, ex.getMessage());
            throw new ServiceUnavailableException(
                    "Order service is currently unavailable",
                    "ORDER_SERVICE_UNAVAILABLE",
                    ex);
        }
    }

    public OrderSummaryResponse acquirePaymentClaim(
            Long orderId,
            Long customerId,
            String attemptId,
            BigDecimal expectedAmount) {
        return acquirePaymentClaim(orderId, customerId, attemptId, expectedAmount, null);
    }

    /**
     * Acquires or idempotently re-verifies the authoritative Order payment claim before gateway execution.
     */
    public OrderSummaryResponse acquirePaymentClaim(
            Long orderId,
            Long customerId,
            String attemptId,
            BigDecimal expectedAmount,
            String expectedCurrency) {
        String token = requireInternalSecret();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("customerId", customerId);
        body.put("attemptId", attemptId);
        body.put("expectedAmount", expectedAmount);
        if (expectedCurrency != null && !expectedCurrency.isBlank()) {
            body.put("expectedCurrency", expectedCurrency);
        }

        try {
            ApiResponse<OrderSummaryResponse> response = restClient.post()
                    .uri("/api/internal/orders/{orderId}/payment-claim", orderId)
                    .contentType(MediaType.APPLICATION_JSON)
                    .header(INTERNAL_TOKEN_HEADER, token)
                    .body(body)
                    .retrieve()
                    .body(ORDER_RESPONSE_TYPE);

            if (response == null || !response.isSuccess() || response.getData() == null) {
                throw new ServiceUnavailableException(
                        "Order service returned an empty payment claim response",
                        "ORDER_SERVICE_UNAVAILABLE");
            }
            return response.getData();
        } catch (HttpClientErrorException.Conflict ex) {
            throw translateConflictException(ex, "Order claim conflict detected");
        } catch (HttpClientErrorException.BadRequest ex) {
            throw translateBadRequestException(ex, "Payment claim validation failed");
        } catch (HttpClientErrorException.NotFound ex) {
            throw new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND");
        } catch (HttpClientErrorException.Forbidden | HttpClientErrorException.Unauthorized ex) {
            throw translateAuthFailure(ex);
        } catch (RestClientException ex) {
            logger.warn("Payment claim request failed for orderId={}, attemptId={}: {}",
                    orderId, attemptId, ex.getMessage());
            throw new ServiceUnavailableException(
                    "Order service claim coordination is temporarily unavailable",
                    "ORDER_CLAIM_UNAVAILABLE",
                    ex);
        }
    }

    /**
     * Reports an ambiguous UNKNOWN gateway result so Order Service preserves cancellation protection.
     */
    public OrderSummaryResponse recordPaymentClaimOutcome(
            Long orderId,
            Long customerId,
            String attemptId,
            String outcomeStatus,
            String reason) {
        String token = requireInternalSecret();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("customerId", customerId);
        body.put("attemptId", attemptId);
        body.put("outcomeStatus", outcomeStatus);
        body.put("reason", reason);

        try {
            ApiResponse<OrderSummaryResponse> response = restClient.post()
                    .uri("/api/internal/orders/{orderId}/payment-claim/outcome", orderId)
                    .contentType(MediaType.APPLICATION_JSON)
                    .header(INTERNAL_TOKEN_HEADER, token)
                    .body(body)
                    .retrieve()
                    .body(ORDER_RESPONSE_TYPE);

            if (response == null || !response.isSuccess() || response.getData() == null) {
                throw new ServiceUnavailableException(
                        "Order service returned an empty claim outcome response",
                        "ORDER_SERVICE_UNAVAILABLE");
            }
            return response.getData();
        } catch (HttpClientErrorException.Conflict ex) {
            throw translateConflictException(ex, "Unable to update payment claim outcome");
        } catch (HttpClientErrorException.BadRequest ex) {
            throw translateBadRequestException(ex, "Invalid claim outcome request");
        } catch (HttpClientErrorException.NotFound ex) {
            throw new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND");
        } catch (HttpClientErrorException.Forbidden | HttpClientErrorException.Unauthorized ex) {
            throw translateAuthFailure(ex);
        } catch (RestClientException ex) {
            logger.warn("Failed to propagate UNKNOWN claim status for orderId={}: {}", orderId, ex.getMessage());
            throw new ServiceUnavailableException(
                    "Order service is currently unavailable for claim outcome sync",
                    "ORDER_SERVICE_UNAVAILABLE",
                    ex);
        }
    }

    private String requireInternalSecret() {
        if (internalServiceSecret.isEmpty()) {
            throw new ServiceUnavailableException(
                    "Internal service authentication secret is not configured",
                    "INTERNAL_AUTH_NOT_CONFIGURED");
        }
        return internalServiceSecret;
    }

    private PaymentStateException translateConflictException(HttpClientErrorException ex, String fallbackMsg) {
        ErrorPayload parsed = parseErrorPayload(ex.getResponseBodyAsString());
        return new PaymentStateException(
                parsed.message() != null ? parsed.message() : fallbackMsg,
                parsed.errorCode() != null ? parsed.errorCode() : "PAYMENT_CLAIM_CONFLICT");
    }

    private InvalidRequestException translateBadRequestException(HttpClientErrorException ex, String fallbackMsg) {
        ErrorPayload parsed = parseErrorPayload(ex.getResponseBodyAsString());
        return new InvalidRequestException(
                parsed.message() != null ? parsed.message() : fallbackMsg,
                parsed.errorCode() != null ? parsed.errorCode() : "INVALID_CLAIM_REQUEST");
    }

    private RuntimeException translateAuthFailure(HttpClientErrorException ex) {
        ErrorPayload parsed = parseErrorPayload(ex.getResponseBodyAsString());
        String msg = parsed.message() != null ? parsed.message() : "Internal service authorization rejected";
        if (ex.getStatusCode().value() == 403 && !"INTERNAL_AUTH_FAILED".equals(parsed.errorCode())) {
            return new AccessDeniedException(msg);
        }
        return new ServiceUnavailableException(msg, "INTERNAL_SERVICE_AUTH_FAILED", ex);
    }

    private ErrorPayload parseErrorPayload(String body) {
        if (body == null || body.isBlank()) {
            return new ErrorPayload(null, null);
        }
        try {
            JsonNode root = objectMapper.readTree(body);
            String msg = root.hasNonNull("message") ? root.get("message").asString() : null;
            String code = root.hasNonNull("errorCode") ? root.get("errorCode").asString() : null;
            return new ErrorPayload(msg, code);
        } catch (Exception ignored) {
            return new ErrorPayload(null, null);
        }
    }

    private record ErrorPayload(String message, String errorCode) {}
}
