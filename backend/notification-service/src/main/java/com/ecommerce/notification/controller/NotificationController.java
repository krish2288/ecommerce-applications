package com.ecommerce.notification.controller;

import com.ecommerce.api.PageResponse;
import com.ecommerce.notification.dto.ApiResponse;
import com.ecommerce.notification.dto.NotificationDTO;
import com.ecommerce.notification.security.AuthenticatedUser;
import com.ecommerce.notification.service.NotificationService;
import org.springframework.data.domain.Page;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * REST endpoints for customer notification inbox access, unread counters, read-status
 * transitions, and administrative delivery failure inspection/retry.
 */
@RestController
@RequestMapping("/api/notifications")
public class NotificationController {

    private final NotificationService notificationService;

    public NotificationController(NotificationService notificationService) {
        this.notificationService = notificationService;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<PageResponse<NotificationDTO>>> getNotifications(
            @AuthenticationPrincipal AuthenticatedUser currentUser,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(required = false) String type,
            @RequestParam(required = false) Boolean unreadOnly) {
        Page<NotificationDTO> notifications = notificationService.getCustomerNotifications(
                currentUser.getUserId(), page, size, type, unreadOnly);
        return ResponseEntity.ok(ApiResponse.success("Notifications retrieved", PageResponse.from(notifications)));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<NotificationDTO>> getNotificationById(
            @PathVariable Long id,
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        return ResponseEntity.ok(ApiResponse.success(
                "Notification retrieved",
                notificationService.getNotificationById(id, currentUser)));
    }

    @GetMapping("/unread-count")
    public ResponseEntity<ApiResponse<Map<String, Long>>> getUnreadCount(
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        long count = notificationService.getUnreadCount(currentUser.getUserId());
        return ResponseEntity.ok(ApiResponse.success("Unread count", Map.of("count", count)));
    }

    @RequestMapping(value = "/{id}/read", method = {RequestMethod.PUT, RequestMethod.PATCH})
    public ResponseEntity<ApiResponse<NotificationDTO>> markAsRead(
            @PathVariable Long id,
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        NotificationDTO notification = notificationService.markAsRead(id, currentUser);
        return ResponseEntity.ok(ApiResponse.success("Notification marked as read", notification));
    }

    @RequestMapping(value = "/read-all", method = {RequestMethod.PUT, RequestMethod.PATCH})
    public ResponseEntity<ApiResponse<Map<String, Integer>>> markAllAsRead(
            @AuthenticationPrincipal AuthenticatedUser currentUser) {
        int updated = notificationService.markAllAsRead(currentUser.getUserId());
        return ResponseEntity.ok(ApiResponse.success("All notifications marked as read", Map.of("updated", updated)));
    }

    @GetMapping("/admin")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<PageResponse<NotificationDTO>>> getAdminNotifications(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(required = false) String type,
            @RequestParam(required = false) String deliveryStatus) {
        Page<NotificationDTO> notifications = notificationService.getAdminNotifications(page, size, type, deliveryStatus);
        return ResponseEntity.ok(ApiResponse.success("Admin notifications retrieved", PageResponse.from(notifications)));
    }

    @PostMapping("/{id}/retry")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<NotificationDTO>> retryDelivery(
            @PathVariable Long id,
            @RequestBody(required = false) NotificationDTO.RetryRequest request) {
        String outcome = request != null ? request.getSimulatedOutcome() : null;
        NotificationDTO retried = notificationService.retryFailedNotification(id, outcome);
        return ResponseEntity.ok(ApiResponse.success("Notification delivery retried", retried));
    }
}
