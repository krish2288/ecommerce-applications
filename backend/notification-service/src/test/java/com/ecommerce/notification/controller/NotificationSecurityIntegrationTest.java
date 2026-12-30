package com.ecommerce.notification.controller;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.ecommerce.notification.config.SecurityConfig;
import com.ecommerce.notification.dto.NotificationDTO;
import com.ecommerce.notification.exception.GlobalExceptionHandler;
import com.ecommerce.notification.security.AuthenticatedUser;
import com.ecommerce.notification.security.JwtAuthenticationFilter;
import com.ecommerce.notification.security.JwtUtil;
import com.ecommerce.notification.service.NotificationService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.util.Base64;
import java.util.Date;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(controllers = NotificationController.class)
@ActiveProfiles("prod")
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, JwtUtil.class, GlobalExceptionHandler.class})
@TestPropertySource(properties = {
        "jwt.secret=dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY="
})
class NotificationSecurityIntegrationTest {

    private static final String TEST_JWT_SECRET =
            "dGhpcy1pcy1hLXRlc3QtMjU2LWJpdC1zZWNyZXQta2V5LWZvci1qd3QtdGVzdGluZy0xMjM0NTY=";

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private NotificationService notificationService;

    @Test
    void unauthenticatedExpiredAndSpoofedHeaderRequests_return401() throws Exception {
        mockMvc.perform(get("/api/notifications"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));

        mockMvc.perform(get("/api/notifications/unread-count")
                        .header("X-User-Id", "1")
                        .header("X-User-Role", "ADMIN"))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/notifications/admin")
                        .header("X-User-Id", "1")
                        .header("X-User-Role", "ADMIN"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));

        String expired = createToken(10L, "cust@example.com", "CUSTOMER", -60_000L);
        mockMvc.perform(get("/api/notifications")
                        .header("Authorization", "Bearer " + expired))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/notifications")
                        .header("Authorization", "Bearer bad.jwt.token"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void customerJwt_accessesOwnInboxAndBlocksAdminAndCrossCustomerAccess() throws Exception {
        String customerToken = createToken(10L, "cust@example.com", "CUSTOMER", 300_000L);

        when(notificationService.getCustomerNotifications(10L, 0, 20, null, null))
                .thenReturn(new PageImpl<>(List.of(), PageRequest.of(0, 20), 0));
        when(notificationService.getUnreadCount(10L)).thenReturn(2L);

        // Even with spoofed X-User-Id header, JWT subject 10L is used
        mockMvc.perform(get("/api/notifications")
                        .header("Authorization", "Bearer " + customerToken)
                        .header("X-User-Id", "999"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content").isEmpty())
                .andExpect(jsonPath("$.data.number").value(0))
                .andExpect(jsonPath("$.data.size").value(20))
                .andExpect(jsonPath("$.data.totalElements").value(0))
                .andExpect(jsonPath("$.data.totalPages").value(0))
                .andExpect(jsonPath("$.data.page").doesNotExist());
        verify(notificationService).getCustomerNotifications(10L, 0, 20, null, null);

        mockMvc.perform(get("/api/notifications/unread-count")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.count").value(2));

        NotificationDTO dto = new NotificationDTO();
        dto.setId(5L);
        dto.setCustomerId(10L);
        dto.setReadStatus(true);
        when(notificationService.markAsRead(eq(5L), any(AuthenticatedUser.class))).thenReturn(dto);

        mockMvc.perform(patch("/api/notifications/5/read")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.readStatus").value(true));

        when(notificationService.markAllAsRead(10L)).thenReturn(1);
        mockMvc.perform(put("/api/notifications/read-all")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.updated").value(1));

        // Admin endpoints blocked
        mockMvc.perform(get("/api/notifications/admin")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("FORBIDDEN"));

        mockMvc.perform(post("/api/notifications/5/retry")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());

        // Cross-customer ownership denied
        when(notificationService.getNotificationById(eq(99L), any(AuthenticatedUser.class)))
                .thenThrow(new AccessDeniedException("Forbidden"));
        mockMvc.perform(get("/api/notifications/99")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());
    }

    @Test
    void adminJwt_canQueryAdminNotificationsAndRetryDelivery() throws Exception {
        String adminToken = createToken(1L, "admin@example.com", "ADMIN", 300_000L);

        when(notificationService.getAdminNotifications(0, 20, null, "FAILED"))
                .thenReturn(new PageImpl<>(List.of(), PageRequest.of(0, 20), 0));

        NotificationDTO retried = new NotificationDTO();
        retried.setId(50L);
        retried.setDeliveryStatus("SENT");
        retried.setAttemptCount(2);
        when(notificationService.retryFailedNotification(eq(50L), isNull())).thenReturn(retried);

        mockMvc.perform(get("/api/notifications/admin?deliveryStatus=FAILED")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        mockMvc.perform(post("/api/notifications/50/retry")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.deliveryStatus").value("SENT"));

        NotificationDTO detail = new NotificationDTO();
        detail.setId(50L);
        detail.setCustomerId(10L);
        detail.setDeliveryStatus("SENT");
        when(notificationService.getNotificationById(eq(50L), any(AuthenticatedUser.class))).thenReturn(detail);

        mockMvc.perform(get("/api/notifications/50")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(50));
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
        when(notificationService.getUnreadCount(10L)).thenThrow(new RuntimeException("Simulated unexpected failure"));
        mockMvc.perform(get("/api/notifications/unread-count")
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
