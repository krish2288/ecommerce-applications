package com.ecommerce.inventory.controller;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.ecommerce.inventory.config.SecurityConfig;
import com.ecommerce.inventory.dto.InventoryDTO;
import com.ecommerce.inventory.exception.GlobalExceptionHandler;
import com.ecommerce.inventory.exception.InsufficientInventoryException;
import com.ecommerce.inventory.security.JwtAuthenticationFilter;
import com.ecommerce.inventory.security.JwtUtil;
import com.ecommerce.inventory.service.InventoryService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.util.Base64;
import java.util.Date;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(controllers = InventoryController.class)
@ActiveProfiles("prod")
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, JwtUtil.class, GlobalExceptionHandler.class})
@TestPropertySource(properties = {
        "jwt.secret=dGVzdC1zZWNyZXQta2V5LWZvci1qd3QtdG9rZW4tZ2VuZXJhdGlvbi11c2UtYS12ZXJ5LWxvbmctc2VjdXJlLXN0cmluZw=="
})
@DisplayName("Inventory Service Security & Controller Tests")
class InventorySecurityIntegrationTest {

    private static final String TEST_SECRET =
            "dGVzdC1zZWNyZXQta2V5LWZvci1qd3QtdG9rZW4tZ2VuZXJhdGlvbi11c2UtYS12ZXJ5LWxvbmctc2VjdXJlLXN0cmluZw==";

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private InventoryService inventoryService;

    private String signToken(Long userId, String email, String role, long ttlMillis) {
        long now = System.currentTimeMillis();
        return JWT.create()
                .withSubject(String.valueOf(userId))
                .withClaim("email", email)
                .withClaim("role", role)
                .withIssuedAt(new Date(now))
                .withExpiresAt(new Date(now + ttlMillis))
                .sign(Algorithm.HMAC512(Base64.getDecoder().decode(TEST_SECRET)));
    }

    @Test
    void pageAndProvisioningLookupsAreAdminOnlyAndBounded() throws Exception {
        String admin = "Bearer " + signToken(1L, "admin@example.com", "ADMIN", 60000);
        String customer = "Bearer " + signToken(2L, "customer@example.com", "CUSTOMER", 60000);
        for (String path : List.of("/api/inventory/paged", "/api/inventory/provisioned")) {
            mockMvc.perform(post(path).contentType(MediaType.APPLICATION_JSON).content("{}"))
                    .andExpect(status().isUnauthorized());
            mockMvc.perform(post(path).header("Authorization", customer)
                            .contentType(MediaType.APPLICATION_JSON).content("{}"))
                    .andExpect(status().isForbidden());
        }
        mockMvc.perform(post("/api/inventory/paged").header("Authorization", admin)
                        .contentType(MediaType.APPLICATION_JSON).content("""
                                {"page":0,"size":101,"status":"ALL","catalogIds":[],"nameMatches":[]}
                                """))
                .andExpect(status().isBadRequest());
        mockMvc.perform(post("/api/inventory/provisioned").header("Authorization", admin)
                        .contentType(MediaType.APPLICATION_JSON).content("""
                                {"productIds":[0]}
                                """))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(inventoryService);
    }

    @Test
    void adminCanReadFilteredPageAndGlobalTotals() throws Exception {
        var totals = new com.ecommerce.inventory.dto.InventoryTotals(12, 8, 3, 1, 44, 6);
        var page = new com.ecommerce.inventory.dto.InventoryPage(List.of(), 1, 10, 4, 1,
                totals, List.of("North"), List.of(9L));
        when(inventoryService.getAdminPage(any())).thenReturn(page);
        String admin = "Bearer " + signToken(1L, "admin@example.com", "ADMIN", 60000);
        mockMvc.perform(post("/api/inventory/paged").header("Authorization", admin)
                        .contentType(MediaType.APPLICATION_JSON).content("""
                                {"page":1,"size":10,"status":"ALL","search":"a","catalogIds":[9],"nameMatches":[]}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalElements").value(4))
                .andExpect(jsonPath("$.data.totals.totalRecords").value(12))
                .andExpect(jsonPath("$.data.warehouses[0]").value("North"))
                .andExpect(jsonPath("$.data.provisionedIds[0]").value(9));
    }

    @Test
    @DisplayName("Public GET /api/inventory/{productId} and /api/inventory/check/{productId} succeed without auth")
    void publicAvailabilityEndpoints_PermittedWithoutAuth() throws Exception {
        InventoryDTO dto = new InventoryDTO();
        dto.setProductId(1L);
        dto.setAvailableQuantity(100);
        when(inventoryService.getInventoryByProductId(1L)).thenReturn(dto);
        when(inventoryService.checkAvailability(1L, 5)).thenReturn(true);

        mockMvc.perform(get("/api/inventory/1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.availableQuantity").value(100));

        mockMvc.perform(get("/api/inventory/check/1").param("quantity", "5"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").value(true));
    }

    @Test
    @DisplayName("Unauthenticated stock mutations return 401 even with spoofed X-User-Role=ADMIN")
    void writeEndpoints_Unauthenticated_ReturnsUnauthorized() throws Exception {
        mockMvc.perform(post("/api/inventory/reserve")
                        .header("X-User-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"productId\":1,\"quantity\":2}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));

        mockMvc.perform(get("/api/inventory/low-stock")
                        .header("X-User-Role", "ADMIN"))
                .andExpect(status().isUnauthorized());

        verifyNoInteractions(inventoryService);
    }

    @Test
    @DisplayName("CUSTOMER role is forbidden from modifying stock or reading low-stock admin views")
    void writeAndAdminEndpoints_AsCustomer_ReturnsForbidden() throws Exception {
        String customerToken = signToken(10L, "customer@example.com", "CUSTOMER", 60000L);

        mockMvc.perform(post("/api/inventory")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"productId\":50,\"sku\":\"SKU-50\",\"availableQuantity\":10}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("FORBIDDEN"));

        mockMvc.perform(put("/api/inventory/1")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"availableQuantity\":999}"))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/inventory/reserve")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"productId\":1,\"quantity\":2}"))
                .andExpect(status().isForbidden());

        mockMvc.perform(get("/api/inventory/low-stock")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());

        verifyNoInteractions(inventoryService);
    }

    @Test
    @DisplayName("Expired or invalid JWT is rejected with 401 on protected endpoints")
    void writeEndpoints_InvalidOrExpiredJwt_ReturnsUnauthorized() throws Exception {
        String expiredAdmin = signToken(1L, "admin@example.com", "ADMIN", -5000L);

        mockMvc.perform(post("/api/inventory/release")
                        .header("Authorization", "Bearer " + expiredAdmin)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"productId\":1,\"quantity\":1}"))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(post("/api/inventory/deduct")
                        .header("Authorization", "Bearer bad.jwt.value")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"productId\":1,\"quantity\":1}"))
                .andExpect(status().isUnauthorized());

        verifyNoInteractions(inventoryService);
    }

    @Test
    @DisplayName("ADMIN succeeds on valid mutations and receives 400/409 for invalid/insufficient requests")
    void adminOperations_ValidationAndConflictHandling() throws Exception {
        String adminToken = signToken(1L, "admin@example.com", "ADMIN", 60000L);

        InventoryDTO reserved = new InventoryDTO();
        reserved.setProductId(1L);
        reserved.setAvailableQuantity(95);
        reserved.setReservedQuantity(5);
        when(inventoryService.reserveInventory(1L, 5, 500L, null))
                .thenReturn(new InventoryService.ReservationOutcome(reserved, true));

        mockMvc.perform(post("/api/inventory/reserve")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"productId\":1,\"quantity\":5,\"orderId\":500}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.reservedQuantity").value(5));

        mockMvc.perform(post("/api/inventory/reserve")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"productId\":1,\"quantity\":0}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.data.quantity").exists());

        when(inventoryService.reserveInventory(1L, 999, null, null))
                .thenThrow(new InsufficientInventoryException("Insufficient stock"));

        mockMvc.perform(post("/api/inventory/reserve")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"productId\":1,\"quantity\":999}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("INSUFFICIENT_STOCK"));
    }

    @Test
    @DisplayName("Prod profile returns 404 (not 500) for disabled API docs while preserving 500 on runtime errors")
    void prodProfile_DisabledDocsReturn404_AndRuntimeErrorReturns500() throws Exception {
        mockMvc.perform(get("/v3/api-docs"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.errorCode").value("NOT_FOUND"));
        mockMvc.perform(get("/swagger-ui.html"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.errorCode").value("NOT_FOUND"));
        mockMvc.perform(get("/swagger-ui/index.html"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.errorCode").value("NOT_FOUND"));

        when(inventoryService.getInventoryByProductId(1L)).thenThrow(new RuntimeException("Simulated unexpected failure"));
        mockMvc.perform(get("/api/inventory/1"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.errorCode").value("INTERNAL_ERROR"));
    }

    @Test
    @DisplayName("GET /api/inventory/paged enforces ADMIN RBAC and returns paginated payload")
    void pagedInventory_EnforcesAdminRbac() throws Exception {
        mockMvc.perform(get("/api/inventory/paged"))
                .andExpect(status().isUnauthorized());

        String customerToken = signToken(10L, "customer@example.com", "CUSTOMER", 60000L);
        mockMvc.perform(get("/api/inventory/paged")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());

        String adminToken = signToken(1L, "admin@example.com", "ADMIN", 60000L);
        InventoryDTO dto = new InventoryDTO();
        dto.setProductId(1L);
        dto.setSku("ELEC-001");
        dto.setAvailableQuantity(10);
        when(inventoryService.getInventoryPage(0, 10, "productId", "asc", "ELEC", false))
                .thenReturn(new PageImpl<>(List.of(dto), PageRequest.of(0, 10), 1));

        mockMvc.perform(get("/api/inventory/paged")
                        .header("Authorization", "Bearer " + adminToken)
                        .param("page", "0")
                        .param("size", "10")
                        .param("search", "ELEC"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.content[0].sku").value("ELEC-001"))
                .andExpect(jsonPath("$.data.totalElements").value(1))
                .andExpect(jsonPath("$.data.numberOfElements").value(1))
                .andExpect(jsonPath("$.data.first").value(true))
                .andExpect(jsonPath("$.data.last").value(true))
                .andExpect(jsonPath("$.data.empty").value(false))
                .andExpect(jsonPath("$.data.pageable.pageSize").value(10))
                .andExpect(jsonPath("$.data.sort.unsorted").value(true));
    }
}
