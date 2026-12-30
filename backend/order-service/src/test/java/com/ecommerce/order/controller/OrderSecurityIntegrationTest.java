package com.ecommerce.order.controller;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.ecommerce.order.config.SecurityConfig;
import com.ecommerce.order.dto.CartDTO;
import com.ecommerce.order.dto.OrderDTO;
import com.ecommerce.order.entity.Order;
import com.ecommerce.order.exception.GlobalExceptionHandler;
import com.ecommerce.order.security.AuthenticatedUser;
import com.ecommerce.order.security.InternalServiceAuthenticationFilter;
import com.ecommerce.order.security.JwtAuthenticationFilter;
import com.ecommerce.order.security.JwtUtil;
import com.ecommerce.order.service.OrderService;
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
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(controllers = {CartController.class, OrderController.class, InternalOrderController.class})
@ActiveProfiles("prod")
@Import({
        SecurityConfig.class,
        InternalServiceAuthenticationFilter.class,
        JwtAuthenticationFilter.class,
        JwtUtil.class,
        GlobalExceptionHandler.class
})
@TestPropertySource(properties = {
        "jwt.secret=dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=",
        "internal.service.secret=test-internal-service-secret-for-mvc-checks"
})
class OrderSecurityIntegrationTest {

    private static final String TEST_JWT_SECRET =
            "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=";

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private OrderService orderService;

    @Test
    void unauthenticatedAndSpoofedHeaderRequests_return401() throws Exception {
        mockMvc.perform(get("/api/cart"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));

        mockMvc.perform(post("/api/orders")
                        .header("X-User-Id", "999")
                        .header("X-User-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"shippingAddress\":\"123 Main St\"}"))
                .andExpect(status().isUnauthorized());

        String expiredToken = createToken(10L, "cust@example.com", "CUSTOMER", -60_000L);
        mockMvc.perform(get("/api/orders/my")
                        .header("Authorization", "Bearer " + expiredToken))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void customerJwt_derivesIdentityFromTokenAndBlocksAdminEndpoints() throws Exception {
        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);

        OrderDTO created = new OrderDTO();
        created.setId(55L);
        created.setOrderNumber("ORD-55");
        created.setCustomerId(10L);
        created.setFinalAmount(new BigDecimal("118.00"));
        created.setOrderStatus(Order.OrderStatus.PENDING);

        when(orderService.createOrder(eq(10L), any(OrderDTO.CreateOrderRequest.class), eq("idem-xyz")))
                .thenReturn(created);

        // Even if spoofed X-User-Id header is sent, JWT subject 10L must be used.
        mockMvc.perform(post("/api/orders")
                        .header("Authorization", "Bearer " + customerToken)
                        .header("X-User-Id", "999")
                        .header("Idempotency-Key", "idem-xyz")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"shippingAddress\":\"221B Baker Street\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.customerId").value(10));

        verify(orderService).createOrder(eq(10L), any(OrderDTO.CreateOrderRequest.class), eq("idem-xyz"));

        // Customer blocked from admin endpoints
        mockMvc.perform(get("/api/orders")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("FORBIDDEN"));

        mockMvc.perform(get("/api/orders/stats")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());

        mockMvc.perform(put("/api/orders/55/status")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"orderStatus\":\"SHIPPED\"}"))
                .andExpect(status().isForbidden());

        // Cross-customer order access returns 403
        when(orderService.getOrderById(eq(99L), any(AuthenticatedUser.class)))
                .thenThrow(new AccessDeniedException("Forbidden"));
        mockMvc.perform(get("/api/orders/99")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());
    }

    @Test
    void adminJwt_canAccessAdminEndpointsAndCustomerCartWorks() throws Exception {
        String adminToken = createToken(1L, "admin@example.com", "ADMIN", 300_000L);

        when(orderService.getAllOrders(0, 20)).thenReturn(new PageImpl<>(List.of(), PageRequest.of(0, 20), 0));
        when(orderService.getDashboardStats()).thenReturn(Map.of("totalOrders", 3L));

        mockMvc.perform(get("/api/orders")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content").isEmpty())
                .andExpect(jsonPath("$.data.number").value(0))
                .andExpect(jsonPath("$.data.size").value(20))
                .andExpect(jsonPath("$.data.totalElements").value(0))
                .andExpect(jsonPath("$.data.totalPages").value(0))
                .andExpect(jsonPath("$.data.page").doesNotExist());

        mockMvc.perform(get("/api/orders/stats")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalOrders").value(3));

        CartDTO cart = new CartDTO();
        cart.setCustomerId(1L);
        cart.setItems(List.of());
        cart.setSubtotal(BigDecimal.ZERO);
        when(orderService.getCart(1L)).thenReturn(cart);

        mockMvc.perform(get("/api/cart")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.customerId").value(1));
    }

    @Test
    void validationErrors_return400WithFieldMap() throws Exception {
        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);

        mockMvc.perform(post("/api/orders")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"shippingAddress\":\"   \"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.data.shippingAddress").exists());
    }

    @Test
    void createOrder_validatesEachSubmittedItemBeforeCallingService() throws Exception {
        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);

        mockMvc.perform(post("/api/orders")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"shippingAddress":"221B Baker Street","items":[
                                    {"productId":1,"quantity":1},
                                    {"productId":2,"quantity":0}
                                ]}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.data['items[1].quantity']").exists());
        verifyNoInteractions(orderService);
    }

    @Test
    void internalEndpoints_rejectCustomerAndAdminJwtsAndAllowVerifiedServiceToken() throws Exception {
        String adminToken = createToken(1L, "admin@example.com", "ADMIN", 300_000L);
        String body = "{\"customerId\":10,\"attemptId\":\"TXN-ABC123\",\"expectedAmount\":118.00}";

        mockMvc.perform(post("/api/internal/orders/55/payment-claim")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(post("/api/internal/orders/55/payment-claim")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(post("/api/internal/orders/55/payment-claim")
                        .header("Authorization", "Bearer " + adminToken)
                        .header("X-Internal-Service-Token", "wrong-secret")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnauthorized());

        OrderDTO.PaymentClaimSummaryDTO claimSummary = new OrderDTO.PaymentClaimSummaryDTO();
        claimSummary.setId(55L);
        claimSummary.setPaymentClaimStatus("ACTIVE");
        claimSummary.setPaymentClaimAttemptId("TXN-ABC123");
        when(orderService.acquirePaymentClaim(eq(55L), eq(10L), eq("TXN-ABC123"), any(BigDecimal.class)))
                .thenReturn(claimSummary);
        when(orderService.acquirePaymentClaim(eq(55L), eq(10L), eq("TXN-ABC123"), any(BigDecimal.class), any()))
                .thenReturn(claimSummary);

        mockMvc.perform(post("/api/internal/orders/55/payment-claim")
                        .header("X-Internal-Service-Token", "test-internal-service-secret-for-mvc-checks")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.paymentClaimStatus").value("ACTIVE"))
                .andExpect(jsonPath("$.data.paymentClaimAttemptId").value("TXN-ABC123"));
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
        when(orderService.getCart(10L)).thenThrow(new RuntimeException("Simulated unexpected failure"));
        mockMvc.perform(get("/api/cart")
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
