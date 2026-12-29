package com.ecommerce.user.controller;

import com.ecommerce.user.config.SecurityConfig;
import com.ecommerce.user.dto.UserDTO;
import com.ecommerce.user.exception.GlobalExceptionHandler;
import com.ecommerce.user.exception.InvalidRequestException;
import com.ecommerce.user.security.AuthAttemptLimiter;
import com.ecommerce.user.security.AuthenticatedUser;
import com.ecommerce.user.security.SessionRegistry;
import com.ecommerce.user.security.JwtAuthenticationFilter;
import com.ecommerce.user.security.JwtUtil;
import com.ecommerce.user.service.UserService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(controllers = {AuthController.class, UserController.class})
@ActiveProfiles("prod")
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, JwtUtil.class, GlobalExceptionHandler.class})
@TestPropertySource(properties = {
        "jwt.secret=dGVzdC1zZWNyZXQta2V5LWZvci1qd3QtdG9rZW4tZ2VuZXJhdGlvbi11c2UtYS12ZXJ5LWxvbmctc2VjdXJlLXN0cmluZw==",
        "jwt.expiration=60000"
})
@DisplayName("User Service Security & Controller Tests")
class UserSecurityIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtUtil jwtUtil;

    @MockitoBean
    private UserService userService;

    @MockitoBean
    private AuthAttemptLimiter attempts;

    @MockitoBean
    private SessionRegistry sessions;

    @BeforeEach
    void activeSession() {
        when(sessions.isActive(any())).thenReturn(true);
    }

    @Test
    void unauthenticatedLogoutAndSessionCheckAreRejected() throws Exception {
        mockMvc.perform(post("/api/auth/logout")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/internal/sessions/current")).andExpect(status().isUnauthorized());
    }

    @Test
    void logoutRevokesOnlyTheAuthenticatedSession() throws Exception {
        String token = jwtUtil.generateToken(1L, "user@example.com", "CUSTOMER");
        AuthenticatedUser expected = jwtUtil.parseAuthenticatedUser(token);
        mockMvc.perform(get("/api/internal/sessions/current").header("Authorization", "Bearer " + token))
                .andExpect(status().isNoContent());
        mockMvc.perform(post("/api/auth/logout").header("Authorization", "Bearer " + token))
                .andExpect(status().isNoContent());
        verify(sessions).revoke(argThat(user -> user.getTokenId().equals(expected.getTokenId())
                && user.getExpiresAt() == expected.getExpiresAt()));
        when(sessions.isActive(any())).thenReturn(false);
        mockMvc.perform(get("/api/users/me").header("Authorization", "Bearer " + token))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/internal/sessions/current").header("Authorization", "Bearer " + token))
                .andExpect(status().isUnauthorized());
        verifyNoInteractions(userService);
    }

    @Test
    void throttlingStopsLoginAndRegistrationBeforePasswordWork() throws Exception {
        when(attempts.retryAfterSeconds(AuthAttemptLimiter.Action.LOGIN, "user@example.com")).thenReturn(18);
        when(attempts.retryAfterSeconds(AuthAttemptLimiter.Action.REGISTER, "user@example.com")).thenReturn(13);
        mockMvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON).content("""
                        {"email":"user@example.com","password":"testpassword123"}
                        """))
                .andExpect(status().isTooManyRequests()).andExpect(header().string("Retry-After", "18"))
                .andExpect(jsonPath("$.errorCode").value("RATE_LIMITED"));
        mockMvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON).content("""
                        {"firstName":"Alex","lastName":"Diaz","email":"user@example.com","password":"testpassword123"}
                        """))
                .andExpect(status().isTooManyRequests()).andExpect(header().string("Retry-After", "13"))
                .andExpect(jsonPath("$.errorCode").value("RATE_LIMITED"));
        verifyNoInteractions(userService);
    }

    @Test
    @DisplayName("POST /api/auth/register ignores client-supplied ADMIN role and returns 201 CUSTOMER")
    void register_CannotAssignAdminRole() throws Exception {
        UserDTO.AuthResponse authResponse = new UserDTO.AuthResponse(
                "jwt-token", 10L, "alice@example.com", "Alice", "Smith", "CUSTOMER");
        when(userService.register(any(UserDTO.RegisterRequest.class))).thenReturn(authResponse);

        String payloadWithRoleEscalation = """
                {
                  "firstName": "Alice",
                  "lastName": "Smith",
                  "email": "alice@example.com",
                  "phone": "1234567890",
                  "password": "password123",
                  "role": "ADMIN"
                }
                """;

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payloadWithRoleEscalation))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.role").value("CUSTOMER"));
    }

    @Test
    @DisplayName("POST /api/auth/register returns 400 with field errors for invalid input")
    void register_InvalidInput_ReturnsBadRequest() throws Exception {
        String invalidPayload = """
                {
                  "firstName": "A",
                  "lastName": "",
                  "email": "not-an-email",
                  "password": "123"
                }
                """;

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(invalidPayload))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.data.email").exists());
    }

    @Test
    @DisplayName("POST /api/auth/login returns 401 for wrong credentials")
    void login_InvalidCredentials_ReturnsUnauthorized() throws Exception {
        when(userService.login(any(UserDTO.LoginRequest.class)))
                .thenThrow(new InvalidRequestException("Invalid email or password", "INVALID_CREDENTIALS"));

        String loginPayload = """
                {
                  "email": "alice@example.com",
                  "password": "wrongpassword"
                }
                """;

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(loginPayload))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("INVALID_CREDENTIALS"));
    }

    @Test
    @DisplayName("GET /api/users/me rejects unauthenticated requests even when X-User-Id header is sent")
    void getMe_WithoutJwt_ReturnsUnauthorized() throws Exception {
        mockMvc.perform(get("/api/users/me")
                        .header("X-User-Id", "1"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));

        verifyNoInteractions(userService);
    }

    @Test
    @DisplayName("GET /api/users/me derives userId from verified JWT and ignores spoofed X-User-Id")
    void getMe_DerivesIdentityFromJwt_IgnoresSpoofedHeader() throws Exception {
        String token = jwtUtil.generateToken(1L, "alice@example.com", "CUSTOMER");
        UserDTO userDto = new UserDTO();
        userDto.setId(1L);
        userDto.setEmail("alice@example.com");
        userDto.setRole("CUSTOMER");
        when(userService.getUserById(1L)).thenReturn(userDto);

        mockMvc.perform(get("/api/users/me")
                        .header("Authorization", "Bearer " + token)
                        .header("X-User-Id", "999"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(1));

        verify(userService).getUserById(1L);
    }

    @Test
    @DisplayName("GET /api/users/{id} forbids accessing another user's profile as CUSTOMER")
    void getUserById_OtherUserAsCustomer_ReturnsForbidden() throws Exception {
        String token = jwtUtil.generateToken(1L, "alice@example.com", "CUSTOMER");

        mockMvc.perform(get("/api/users/2")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("FORBIDDEN"));

        verifyNoInteractions(userService);
    }

    @Test
    @DisplayName("PUT /api/users/{id} forbids modifying another user's profile as CUSTOMER")
    void updateUser_OtherUserAsCustomer_ReturnsForbidden() throws Exception {
        String token = jwtUtil.generateToken(1L, "alice@example.com", "CUSTOMER");

        mockMvc.perform(put("/api/users/2")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"firstName\":\"Attacker\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("FORBIDDEN"));

        verifyNoInteractions(userService);
    }

    @Test
    @DisplayName("GET /api/users/{id} permits ADMIN to access another user's profile")
    void getUserById_OtherUserAsAdmin_ReturnsOk() throws Exception {
        String adminToken = jwtUtil.generateToken(99L, "admin@example.com", "ADMIN");
        UserDTO userDto = new UserDTO();
        userDto.setId(2L);
        userDto.setEmail("bob@example.com");
        when(userService.getUserById(eq(2L))).thenReturn(userDto);

        mockMvc.perform(get("/api/users/2")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(2));
    }

    @Test
    @DisplayName("GET /api/users/me rejects expired JWT tokens with 401")
    void getMe_ExpiredJwt_ReturnsUnauthorized() throws Exception {
        JwtUtil expiredJwtUtil = new JwtUtil(
                "dGVzdC1zZWNyZXQta2V5LWZvci1qd3QtdG9rZW4tZ2VuZXJhdGlvbi11c2UtYS12ZXJ5LWxvbmctc2VjdXJlLXN0cmluZw==",
                -1000L);
        String expiredToken = expiredJwtUtil.generateToken(1L, "alice@example.com", "CUSTOMER");

        mockMvc.perform(get("/api/users/me")
                        .header("Authorization", "Bearer " + expiredToken))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("UNAUTHORIZED"));
    }

    @Test
    @DisplayName("Prod profile returns 404 (not 500) for disabled API docs and unknown paths, while preserving 500 on runtime errors")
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

        String token = jwtUtil.generateToken(1L, "alice@example.com", "CUSTOMER");
        when(userService.getUserById(1L)).thenThrow(new RuntimeException("Simulated unexpected failure"));
        mockMvc.perform(get("/api/users/me")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.errorCode").value("INTERNAL_ERROR"));
    }
}
