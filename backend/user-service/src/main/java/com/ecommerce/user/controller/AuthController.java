package com.ecommerce.user.controller;

import com.ecommerce.user.dto.ApiResponse;
import com.ecommerce.user.dto.UserDTO;
import com.ecommerce.user.security.AuthAttemptLimiter;
import com.ecommerce.user.security.AuthenticatedUser;
import com.ecommerce.user.security.SessionRegistry;
import com.ecommerce.user.service.UserService;
import jakarta.validation.Valid;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Authentication and current-session endpoints.
 */
@RestController
@RequestMapping("/api")
public class AuthController {

    private final UserService userService;
    private final AuthAttemptLimiter attempts;
    private final SessionRegistry sessions;

    public AuthController(UserService userService, AuthAttemptLimiter attempts, SessionRegistry sessions) {
        this.attempts = attempts;
        this.sessions = sessions;
        this.userService = userService;
    }

    @PostMapping("/auth/register")
    public ResponseEntity<ApiResponse<UserDTO.AuthResponse>> register(
            @Valid @RequestBody UserDTO.RegisterRequest request) {
        int wait = attempts.retryAfterSeconds(AuthAttemptLimiter.Action.REGISTER, request.getEmail());
        if (wait > 0) {
            return throttled(wait);
        }
        UserDTO.AuthResponse response = userService.register(request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.success("Registration successful", response));
    }

    @PostMapping("/auth/login")
    public ResponseEntity<ApiResponse<UserDTO.AuthResponse>> login(
            @Valid @RequestBody UserDTO.LoginRequest request) {
        int wait = attempts.retryAfterSeconds(AuthAttemptLimiter.Action.LOGIN, request.getEmail());
        if (wait > 0) {
            return throttled(wait);
        }
        UserDTO.AuthResponse response = userService.login(request);
        return ResponseEntity.ok(ApiResponse.success("Login successful", response));
    }

    @PostMapping("/auth/logout")
    public ResponseEntity<Void> logout(@AuthenticationPrincipal AuthenticatedUser user) {
        sessions.revoke(user);
        return ResponseEntity.noContent().build();
    }

    // Reached only after JwtAuthenticationFilter has checked the account and token ID.
    @GetMapping("/internal/sessions/current")
    public ResponseEntity<Void> currentSession() {
        return ResponseEntity.noContent().build();
    }

    private ResponseEntity<ApiResponse<UserDTO.AuthResponse>> throttled(int wait) {
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                .header(HttpHeaders.RETRY_AFTER, Integer.toString(wait))
                .body(ApiResponse.error("Too many attempts. Please try again shortly.", "RATE_LIMITED"));
    }
}
