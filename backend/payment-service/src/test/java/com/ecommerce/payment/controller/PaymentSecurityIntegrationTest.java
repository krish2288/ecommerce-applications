package com.ecommerce.payment.controller;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.ecommerce.payment.config.SecurityConfig;
import com.ecommerce.payment.dto.PaymentDTO;
import com.ecommerce.payment.exception.GlobalExceptionHandler;
import com.ecommerce.payment.security.AuthenticatedUser;
import com.ecommerce.payment.security.InternalServiceAuthenticationFilter;
import com.ecommerce.payment.security.JwtAuthenticationFilter;
import com.ecommerce.payment.security.JwtUtil;
import com.ecommerce.payment.service.PaymentService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.MediaType;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.math.BigDecimal;
import java.util.Base64;
import java.util.Date;
import java.util.List;
import java.util.Map;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(controllers = {PaymentController.class, InternalPaymentController.class})
@ActiveProfiles("prod")
@Import({
        SecurityConfig.class,
        JwtAuthenticationFilter.class,
        InternalServiceAuthenticationFilter.class,
        JwtUtil.class,
        GlobalExceptionHandler.class
})
@TestPropertySource(properties = {
        "jwt.secret=dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=",
        "internal.service.secret=test-internal-service-secret-for-mvc-checks"
})
class PaymentSecurityIntegrationTest {

    private static final String TEST_JWT_SECRET =
            "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=";

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private PaymentService paymentService;

    @Test
    void unauthenticatedExpiredAndSpoofedHeaderRequests_return401() throws Exception {
        mockMvc.perform(get("/api/payments/my"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));

        mockMvc.perform(post("/api/payments")
                        .header("X-User-Id", "1")
                        .header("X-User-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"orderId\":100,\"paymentMethod\":\"CARD\"}"))
                .andExpect(status().isUnauthorized());

        String expiredToken = createToken(10L, "cust@example.com", "CUSTOMER", -60_000L);
        mockMvc.perform(get("/api/payments/my")
                        .header("Authorization", "Bearer " + expiredToken))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/payments/my")
                        .header("Authorization", "Bearer tampered.jwt.value"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void customerJwt_processesPaymentReturns201Or202AndBlocksAdminAndCrossCustomerEndpoints() throws Exception {
        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);

        PaymentDTO dto = new PaymentDTO();
        dto.setId(50L);
        dto.setPaymentReference("PAY-50");
        dto.setOrderId(100L);
        dto.setCustomerId(10L);
        dto.setAmount(new BigDecimal("118.00"));
        dto.setStatus("COMPLETED");
        dto.setSimulated(true);
        dto.setEventDispatchStatus("SENT");

        when(paymentService.processPayment(any(), any(AuthenticatedUser.class), eq("Bearer " + customerToken), eq("idem-1")))
                .thenReturn(new PaymentService.ProcessOutcome(dto, false, true));

        mockMvc.perform(post("/api/payments")
                        .header("Authorization", "Bearer " + customerToken)
                        .header("X-User-Id", "999")
                        .header("Idempotency-Key", "idem-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"orderId\":100,\"amount\":118.00,\"paymentMethod\":\"CARD\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.customerId").value(10))
                .andExpect(jsonPath("$.data.simulated").value(true));

        verify(paymentService).processPayment(any(), any(AuthenticatedUser.class), eq("Bearer " + customerToken), eq("idem-1"));

        // Broker dispatch failure surfaces 202 Accepted cleanly
        dto.setEventDispatchStatus("FAILED");
        when(paymentService.processPayment(any(), any(AuthenticatedUser.class), eq("Bearer " + customerToken), eq("idem-2")))
                .thenReturn(new PaymentService.ProcessOutcome(dto, false, false));

        mockMvc.perform(post("/api/payments")
                        .header("Authorization", "Bearer " + customerToken)
                        .header("Idempotency-Key", "idem-2")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"orderId\":101,\"paymentMethod\":\"UPI\"}"))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.data.eventDispatchStatus").value("FAILED"));

        // Customer blocked from admin endpoints
        mockMvc.perform(get("/api/payments")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("FORBIDDEN"));

        mockMvc.perform(get("/api/payments/stats")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/payments/50/refund")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"Self refund attempt\"}"))
                .andExpect(status().isForbidden());

        // Cross-customer access returns 403
        when(paymentService.getPaymentById(eq(99L), any(AuthenticatedUser.class)))
                .thenThrow(new AccessDeniedException("Forbidden"));
        mockMvc.perform(get("/api/payments/99")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());

        // Cross-customer payment-by-order lookup returns 403 (even when payment does not exist)
        when(paymentService.getPaymentByOrderId(eq(777L), any(AuthenticatedUser.class), eq("Bearer " + customerToken)))
                .thenThrow(new AccessDeniedException("Forbidden"));
        mockMvc.perform(get("/api/payments/order/777")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());
    }

    @Test
    void adminJwt_canQueryAdminEndpointsAndExecuteRefunds() throws Exception {
        String adminToken = createToken(1L, "admin@example.com", "ADMIN", 300_000L);

        when(paymentService.getAllPayments(0, 10, null)).thenReturn(new PageImpl<>(List.of(), PageRequest.of(0, 10), 0));
        when(paymentService.getPaymentStats()).thenReturn(Map.of("totalPayments", 5L));

        PaymentDTO.RefundDTO refundDto = new PaymentDTO.RefundDTO();
        refundDto.setId(200L);
        refundDto.setRefundReference("RFND-200");
        refundDto.setAmount(new BigDecimal("118.00"));
        refundDto.setStatus("COMPLETED");
        when(paymentService.refundPayment(eq(50L), any(PaymentDTO.RefundRequest.class), isNull()))
                .thenReturn(new PaymentService.RefundOutcome(refundDto, false));

        mockMvc.perform(get("/api/payments")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content").isEmpty())
                .andExpect(jsonPath("$.data.number").value(0))
                .andExpect(jsonPath("$.data.size").value(10))
                .andExpect(jsonPath("$.data.totalElements").value(0))
                .andExpect(jsonPath("$.data.totalPages").value(0))
                .andExpect(jsonPath("$.data.page").doesNotExist());

        mockMvc.perform(get("/api/payments/stats")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalPayments").value(5));

        mockMvc.perform(post("/api/payments/50/refund")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"amount\":118.00,\"reason\":\"Customer request\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.refundReference").value("RFND-200"));

        // Internal payment endpoint requires X-Internal-Service-Token (blocks unauth and user/admin JWTs)
        mockMvc.perform(get("/api/internal/payments/order/100"))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/internal/payments/order/100")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isUnauthorized());

        PaymentDTO internalDto = new PaymentDTO();
        internalDto.setId(50L);
        internalDto.setOrderId(100L);
        internalDto.setStatus("REFUNDED");
        internalDto.setRefundedAmount(new BigDecimal("118.00"));
        internalDto.setRefundableBalance(BigDecimal.ZERO.setScale(2));
        when(paymentService.getInternalPaymentSummaryByOrderId(100L)).thenReturn(internalDto);

        mockMvc.perform(get("/api/internal/payments/order/100")
                        .header("X-Internal-Service-Token", "test-internal-service-secret-for-mvc-checks"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("REFUNDED"));

        PaymentDTO.AdminRefundOperationLookupDTO lookupDto = new PaymentDTO.AdminRefundOperationLookupDTO();
        lookupDto.setFound(true);
        lookupDto.setPaymentId(50L);
        lookupDto.setIdempotencyKey("idem-sec-50");
        lookupDto.setRefund(refundDto);
        when(paymentService.lookupRefundOperation(50L, "idem-sec-50")).thenReturn(lookupDto);

        mockMvc.perform(get("/api/payments/50/refunds/lookup")
                        .param("idempotencyKey", "idem-sec-50")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.found").value(true))
                .andExpect(jsonPath("$.data.refund.refundReference").value("RFND-200"));

        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);
        mockMvc.perform(get("/api/payments/50/refunds/lookup")
                        .param("idempotencyKey", "idem-sec-50")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/internal/payments/order/100/fulfillment-authorize")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"fenceToken\":\"f-1\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void validationErrors_return400WithFieldMap() throws Exception {
        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);

        mockMvc.perform(post("/api/payments")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"paymentMethod\":\"\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.data.orderId").exists())
                .andExpect(jsonPath("$.data.paymentMethod").exists());
    }

    @Test
    void prodProfile_disabledDocsReturn404_andRuntimeErrorReturns500() throws Exception {
        mockMvc.perform(get("/v3/api-docs"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.errorCode").value("NOT_FOUND"));
        mockMvc.perform(get("/swagger-ui.html"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.errorCode").value("NOT_FOUND"));
        mockMvc.perform(get("/swagger-ui/index.html"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.errorCode").value("NOT_FOUND"));

        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);
        when(paymentService.getPaymentById(eq(50L), any(AuthenticatedUser.class)))
                .thenThrow(new RuntimeException("Simulated unexpected failure"));
        mockMvc.perform(get("/api/payments/50")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.errorCode").value("INTERNAL_ERROR"));
    }

    private String createToken(Long userId, String email, String role, long ttlMillis) {
        long now = System.currentTimeMillis();
        return JWT.create()
                .withSubject(String.valueOf(userId))
                .withClaim("email", email)
                .withClaim("role", role)
                .withIssuedAt(new Date(now))
                .withExpiresAt(new Date(now + ttlMillis))
                .sign(Algorithm.HMAC384(Base64.getDecoder().decode(TEST_JWT_SECRET)));
    }
}
