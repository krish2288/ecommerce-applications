package com.ecommerce.catalog.controller;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.ecommerce.catalog.config.SecurityConfig;
import com.ecommerce.catalog.dto.CategoryDTO;
import com.ecommerce.catalog.dto.ProductDTO;
import com.ecommerce.catalog.dto.ProductNameSearch;
import com.ecommerce.catalog.exception.GlobalExceptionHandler;
import com.ecommerce.catalog.security.JwtAuthenticationFilter;
import com.ecommerce.catalog.security.JwtUtil;
import com.ecommerce.catalog.service.ProductService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.math.BigDecimal;
import java.util.Base64;
import java.util.Date;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(controllers = {ProductController.class, CategoryController.class})
@ActiveProfiles("prod")
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, JwtUtil.class, GlobalExceptionHandler.class})
@TestPropertySource(properties = {
        "jwt.secret=dGVzdC1zZWNyZXQta2V5LWZvci1qd3QtdG9rZW4tZ2VuZXJhdGlvbi11c2UtYS12ZXJ5LWxvbmctc2VjdXJlLXN0cmluZw=="
})
@DisplayName("Catalog Service Security & Controller Tests")
class CatalogSecurityIntegrationTest {

    private static final String TEST_SECRET =
            "dGVzdC1zZWNyZXQta2V5LWZvci1qd3QtdG9rZW4tZ2VuZXJhdGlvbi11c2UtYS12ZXJ5LWxvbmctc2VjdXJlLXN0cmluZw==";

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private ProductService productService;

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
    @DisplayName("Public GET /api/products and /api/categories succeed without authentication")
    void publicReadEndpoints_PermittedWithoutAuth() throws Exception {
        when(productService.getAllProducts(anyInt(), anyInt(), anyString(), anyString()))
                .thenReturn(new PageImpl<>(List.of(), PageRequest.of(0, 10), 0));
        when(productService.getAllCategories()).thenReturn(List.of());

        mockMvc.perform(get("/api/products"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content").isEmpty())
                .andExpect(jsonPath("$.data.number").value(0))
                .andExpect(jsonPath("$.data.size").value(10))
                .andExpect(jsonPath("$.data.totalElements").value(0))
                .andExpect(jsonPath("$.data.totalPages").value(0))
                .andExpect(jsonPath("$.data.page").doesNotExist());

        mockMvc.perform(get("/api/categories"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));
    }

    @Test
    void productNameLookupRequiresAdminAndValidatesInput() throws Exception {
        String path = "/api/products/name-matches";
        String body = "{\"keyword\":\"studio\"}";
        String admin = "Bearer " + signToken(5L, "admin@example.com", "ADMIN", 60000L);
        String customer = "Bearer " + signToken(6L, "customer@example.com", "CUSTOMER", 60000L);
        mockMvc.perform(post(path).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post(path).header("Authorization", customer)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isForbidden());
        for (String invalid : List.of(" ", "a".repeat(101))) {
            mockMvc.perform(post(path).header("Authorization", admin).contentType(MediaType.APPLICATION_JSON)
                            .content("{\"keyword\":\"" + invalid + "\"}"))
                    .andExpect(status().isBadRequest());
        }
        verifyNoInteractions(productService);

        when(productService.findProductNames("studio")).thenReturn(
                new ProductNameSearch(List.of(new ProductNameSearch.Match(801L, "Studio Lamp")), false));
        mockMvc.perform(post(path).header("Authorization", admin)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.matches[0].id").value(801))
                .andExpect(jsonPath("$.data.matches[0].name").value("Studio Lamp"))
                .andExpect(jsonPath("$.data.tooMany").value(false));
    }

    @Test
    @DisplayName("Unauthenticated write operations return 401 even if X-User-Role=ADMIN header is spoofed")
    void writeEndpoints_Unauthenticated_ReturnsUnauthorized() throws Exception {
        String payload = """
                {
                  "sku": "TST-001",
                  "name": "Test Item",
                  "categoryId": 1,
                  "price": 19.99
                }
                """;

        mockMvc.perform(post("/api/products")
                        .header("X-User-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));

        mockMvc.perform(post("/api/categories")
                        .header("X-User-Role", "ADMIN")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"NewCat\"}"))
                .andExpect(status().isUnauthorized());

        verifyNoInteractions(productService);
    }

    @Test
    @DisplayName("CUSTOMER role is forbidden from creating, updating, or deleting products and categories")
    void writeEndpoints_AsCustomer_ReturnsForbidden() throws Exception {
        String customerToken = signToken(10L, "customer@example.com", "CUSTOMER", 60000L);

        mockMvc.perform(post("/api/products")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sku\":\"TST-001\",\"name\":\"Item\",\"categoryId\":1,\"price\":19.99}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("FORBIDDEN"));

        mockMvc.perform(put("/api/products/1")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Updated\"}"))
                .andExpect(status().isForbidden());

        mockMvc.perform(delete("/api/products/1")
                        .header("Authorization", "Bearer " + customerToken))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/categories")
                        .header("Authorization", "Bearer " + customerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Cat\"}"))
                .andExpect(status().isForbidden());

        verifyNoInteractions(productService);
    }

    @Test
    @DisplayName("Invalid or expired JWT is rejected with 401 on protected endpoints")
    void writeEndpoints_InvalidOrExpiredJwt_ReturnsUnauthorized() throws Exception {
        String expiredToken = signToken(1L, "admin@example.com", "ADMIN", -5000L);

        mockMvc.perform(delete("/api/products/1")
                        .header("Authorization", "Bearer " + expiredToken))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));

        mockMvc.perform(delete("/api/products/1")
                        .header("Authorization", "Bearer invalid.jwt.token"))
                .andExpect(status().isUnauthorized());

        verifyNoInteractions(productService);
    }

    @Test
    @DisplayName("ADMIN can create product and category, and invalid price returns 400")
    void adminWriteAndValidation_ReturnsExpectedStatuses() throws Exception {
        String adminToken = signToken(1L, "admin@example.com", "ADMIN", 60000L);

        ProductDTO created = new ProductDTO();
        created.setId(5L);
        created.setSku("ADM-001");
        created.setName("Admin Product");
        created.setPrice(new BigDecimal("29.99"));
        when(productService.createProduct(any(ProductDTO.CreateRequest.class))).thenReturn(created);

        mockMvc.perform(post("/api/products")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sku\":\"ADM-001\",\"name\":\"Admin Product\",\"categoryId\":1,\"price\":29.99}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.sku").value("ADM-001"));

        CategoryDTO createdCategory = new CategoryDTO();
        createdCategory.setId(9L);
        createdCategory.setName("Books");
        when(productService.createCategory(any(CategoryDTO.CreateRequest.class))).thenReturn(createdCategory);

        mockMvc.perform(post("/api/categories")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Books\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.name").value("Books"));

        // Negative price must trigger Bean Validation 400 Bad Request
        mockMvc.perform(post("/api/products")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sku\":\"BAD-001\",\"name\":\"Bad Price\",\"categoryId\":1,\"price\":-10.00}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.data.price").exists());

        verify(productService).createProduct(any(ProductDTO.CreateRequest.class));
    }

    @Test
    @DisplayName("Database constraint violation translates to 409 Conflict")
    void createProduct_DataIntegrityViolation_ReturnsConflict() throws Exception {
        String adminToken = signToken(1L, "admin@example.com", "ADMIN", 60000L);
        when(productService.createProduct(any(ProductDTO.CreateRequest.class)))
                .thenThrow(new DataIntegrityViolationException("Duplicate entry"));

        mockMvc.perform(post("/api/products")
                        .header("Authorization", "Bearer " + adminToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sku\":\"DUP-001\",\"name\":\"Dup\",\"categoryId\":1,\"price\":10.00}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("DATA_INTEGRITY_VIOLATION"));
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

        when(productService.getAllCategories()).thenThrow(new RuntimeException("Simulated unexpected failure"));
        mockMvc.perform(get("/api/categories"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.errorCode").value("INTERNAL_ERROR"));
    }
}
