package com.ecommerce.notification.service;

import com.ecommerce.notification.delivery.NotificationDelivery;
import com.ecommerce.notification.dto.NotificationDTO;
import com.ecommerce.notification.entity.Notification;
import com.ecommerce.notification.entity.NotificationDeliveryAttempt;
import com.ecommerce.notification.entity.ProcessedEvent;
import com.ecommerce.notification.exception.InvalidRequestException;
import com.ecommerce.notification.exception.NotificationStateException;
import com.ecommerce.notification.exception.ResourceNotFoundException;
import com.ecommerce.notification.repository.NotificationDeliveryAttemptRepository;
import com.ecommerce.notification.repository.NotificationRepository;
import com.ecommerce.notification.repository.ProcessedEventRepository;
import com.ecommerce.notification.security.AuthenticatedUser;
import com.ecommerce.notification.template.NotificationTemplateRenderer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

/**
 * Manages durable notification creation, event deduplication, customer inbox queries,
 * independent read-state updates, and bounded delivery retries.
 */
@Service
public class NotificationService {

    private static final Logger logger = LoggerFactory.getLogger(NotificationService.class);
    private static final int MAX_PAGE_SIZE = 100;
    private static final int MAX_REASON_LENGTH = 500;

    private final NotificationRepository notificationRepository;
    private final ProcessedEventRepository processedEventRepository;
    private final NotificationDeliveryAttemptRepository attemptRepository;
    private final List<NotificationDelivery> deliveryProviders;
    private final TransactionTemplate transactionTemplate;
    private final TransactionTemplate requiresNewTransactionTemplate;
    private final Notification.NotificationChannel defaultChannel;
    private final int maxRetryAttempts;

    public NotificationService(
            NotificationRepository notificationRepository,
            ProcessedEventRepository processedEventRepository,
            NotificationDeliveryAttemptRepository attemptRepository,
            List<NotificationDelivery> deliveryProviders,
            PlatformTransactionManager transactionManager,
            @Value("${notification.delivery.default-channel:EMAIL}") String defaultChannelName,
            @Value("${notification.delivery.max-retry-attempts:3}") int maxRetryAttempts) {
        this.notificationRepository = notificationRepository;
        this.processedEventRepository = processedEventRepository;
        this.attemptRepository = attemptRepository;
        this.deliveryProviders = deliveryProviders;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.defaultChannel = parseChannel(defaultChannelName);
        this.maxRetryAttempts = Math.max(1, maxRetryAttempts);
    }

    /**
     * Atomically deduplicates an incoming domain event and persists the customer notification
     * before dispatching delivery outside the database write lock.
     */
    public NotificationDTO recordAndDeliverEvent(
            String eventId,
            String topic,
            String eventType,
            Long customerId,
            Long orderId,
            String logicalKey,
            Notification.NotificationType type,
            NotificationTemplateRenderer.RenderedContent content) {

        NotificationDelivery delivery = resolveDelivery(defaultChannel);

        Notification created;
        try {
            created = transactionTemplate.execute(status -> {
                if (eventId != null && !eventId.isBlank() && processedEventRepository.existsByEventId(eventId)) {
                    logger.debug("Ignoring duplicate eventId={} ({})", eventId, eventType);
                    return null;
                }

                if (eventId != null && !eventId.isBlank()) {
                    ProcessedEvent processed = new ProcessedEvent();
                    processed.setEventId(eventId);
                    processed.setTopic(topic);
                    processed.setEventType(eventType);
                    processed.setOrderId(orderId);
                    processedEventRepository.saveAndFlush(processed);
                }

                // Multi-item order events share an order-level logical key so customers receive one alert.
                Optional<Notification> existingLogical =
                        notificationRepository.findByLogicalKeyAndChannel(logicalKey, defaultChannel);
                if (existingLogical.isPresent()) {
                    logger.debug("Skipping logically duplicate notification: key={}", logicalKey);
                    return null;
                }

                Notification notification = new Notification();
                notification.setCustomerId(customerId);
                notification.setOrderId(orderId);
                notification.setEventId(eventId);
                notification.setLogicalKey(logicalKey);
                notification.setType(type);
                notification.setChannel(defaultChannel);
                notification.setTitle(content.title());
                notification.setMessage(content.message());
                notification.setReadStatus(false);
                notification.setDeliveryStatus(Notification.DeliveryStatus.PENDING);
                notification.setAttemptCount(0);
                notification.setSimulated(delivery.isSimulated());

                return notificationRepository.saveAndFlush(notification);
            });
        } catch (DataIntegrityViolationException ex) {
            logger.debug("Concurrent duplicate event absorbed safely: eventId={}, key={}", eventId, logicalKey);
            return null;
        }

        if (created == null) {
            return null;
        }

        return executeAndPersistDelivery(created.getId(), null);
    }

    /**
     * Records an observed event that intentionally does not create a customer notification
     * (such as item-level cancellation compensation or internal warehouse events).
     */
    @Transactional
    public void recordObservedEventWithoutNotification(String eventId, String topic, String eventType, Long orderId) {
        if (eventId == null || eventId.isBlank() || processedEventRepository.existsByEventId(eventId)) {
            return;
        }
        try {
            ProcessedEvent processed = new ProcessedEvent();
            processed.setEventId(eventId);
            processed.setTopic(topic);
            processed.setEventType(eventType);
            processed.setOrderId(orderId);
            processedEventRepository.saveAndFlush(processed);
        } catch (DataIntegrityViolationException ignored) {
            logger.debug("Concurrent observed event replay ignored: eventId={}", eventId);
        }
    }

    /**
     * Retries delivery on an eligible failed notification without creating duplicate inbox entries.
     */
    public NotificationDTO retryFailedNotification(Long notificationId, String simulatedOutcome) {
        validateOptionalSimulatedOutcome(simulatedOutcome);
        Notification claimedSnapshot = transactionTemplate.execute(status -> {
            Notification notification = notificationRepository.findByIdForUpdate(notificationId)
                    .orElseThrow(() -> new ResourceNotFoundException(
                            "Notification not found with id: " + notificationId, "NOTIFICATION_NOT_FOUND"));

            if (notification.getDeliveryStatus() == Notification.DeliveryStatus.SENT) {
                throw new NotificationStateException(
                        "Notification has already been delivered", "ALREADY_DELIVERED");
            }
            if (notification.getDeliveryStatus() == Notification.DeliveryStatus.PROCESSING) {
                throw new NotificationStateException(
                        "Notification delivery is currently in progress", "DELIVERY_IN_PROGRESS");
            }
            if (notification.getDeliveryStatus() != Notification.DeliveryStatus.FAILED) {
                throw new NotificationStateException(
                        "Only failed notifications can be manually retried", "NOTIFICATION_NOT_FAILED");
            }
            if (notification.getAttemptCount() >= maxRetryAttempts) {
                throw new NotificationStateException(
                        "Maximum delivery retry attempts (" + maxRetryAttempts + ") exceeded",
                        "RETRY_LIMIT_EXCEEDED");
            }
            notification.setDeliveryStatus(Notification.DeliveryStatus.PROCESSING);
            return notificationRepository.saveAndFlush(notification);
        });

        return executeClaimedDelivery(claimedSnapshot, simulatedOutcome);
    }

    @Transactional(readOnly = true)
    public Page<NotificationDTO> getCustomerNotifications(
            Long customerId,
            int page,
            int size,
            String typeFilter,
            Boolean unreadOnly) {
        validatePagination(page, size);
        PageRequest pageable = PageRequest.of(page, size);

        Notification.NotificationType parsedType = (typeFilter != null && !typeFilter.isBlank())
                ? parseNotificationType(typeFilter)
                : null;
        boolean filterUnread = Boolean.TRUE.equals(unreadOnly);

        Page<Notification> results;
        if (parsedType != null && filterUnread) {
            results = notificationRepository.findByCustomerIdAndTypeAndReadStatusOrderByCreatedAtDesc(
                    customerId, parsedType, false, pageable);
        } else if (parsedType != null) {
            results = notificationRepository.findByCustomerIdAndTypeOrderByCreatedAtDesc(
                    customerId, parsedType, pageable);
        } else if (filterUnread) {
            results = notificationRepository.findByCustomerIdAndReadStatusOrderByCreatedAtDesc(
                    customerId, false, pageable);
        } else {
            results = notificationRepository.findByCustomerIdOrderByCreatedAtDesc(customerId, pageable);
        }
        return mapPagedWithBatchAttempts(results);
    }

    @Transactional(readOnly = true)
    public NotificationDTO getNotificationById(Long notificationId, AuthenticatedUser currentUser) {
        Notification notification = notificationRepository.findById(notificationId)
                .orElseThrow(() -> new ResourceNotFoundException(
                        "Notification not found with id: " + notificationId, "NOTIFICATION_NOT_FOUND"));
        enforceOwnership(notification, currentUser);
        return getNotificationDtoWithAttempts(notification);
    }

    @Transactional(readOnly = true)
    public long getUnreadCount(Long customerId) {
        return notificationRepository.countByCustomerIdAndReadStatus(customerId, false);
    }

    @Transactional
    public NotificationDTO markAsRead(Long notificationId, AuthenticatedUser currentUser) {
        Notification notification = notificationRepository.findById(notificationId)
                .orElseThrow(() -> new ResourceNotFoundException(
                        "Notification not found with id: " + notificationId, "NOTIFICATION_NOT_FOUND"));
        enforceOwnership(notification, currentUser);

        if (!notification.isReadStatus()) {
            notification.setReadStatus(true);
            notification.setReadAt(LocalDateTime.now());
            notification = notificationRepository.save(notification);
        }
        return getNotificationDtoWithAttempts(notification);
    }

    @Transactional
    public int markAllAsRead(Long customerId) {
        int updated = notificationRepository.markAllAsReadByCustomerId(customerId, LocalDateTime.now());
        logger.info("Marked {} unread notifications as read for customerId={}", updated, customerId);
        return updated;
    }

    @Transactional(readOnly = true)
    public Page<NotificationDTO> getAdminNotifications(
            int page,
            int size,
            String typeFilter,
            String deliveryStatusFilter) {
        validatePagination(page, size);
        PageRequest pageable = PageRequest.of(page, size);

        Notification.NotificationType parsedType = (typeFilter != null && !typeFilter.isBlank())
                ? parseNotificationType(typeFilter)
                : null;
        Notification.DeliveryStatus parsedStatus = (deliveryStatusFilter != null && !deliveryStatusFilter.isBlank())
                ? parseDeliveryStatus(deliveryStatusFilter)
                : null;

        Page<Notification> results;
        if (parsedType != null && parsedStatus != null) {
            results = notificationRepository.findByTypeAndDeliveryStatusOrderByCreatedAtDesc(
                    parsedType, parsedStatus, pageable);
        } else if (parsedType != null) {
            results = notificationRepository.findByTypeOrderByCreatedAtDesc(parsedType, pageable);
        } else if (parsedStatus != null) {
            results = notificationRepository.findByDeliveryStatusOrderByCreatedAtDesc(parsedStatus, pageable);
        } else {
            results = notificationRepository.findAllByOrderByCreatedAtDesc(pageable);
        }
        return mapPagedWithBatchAttempts(results);
    }

    // ===================== Delivery Lifecycle Helpers =====================

    private NotificationDTO executeAndPersistDelivery(Long notificationId, String requestedOutcome) {
        Notification snapshot = transactionTemplate.execute(status -> {
            Notification locked = notificationRepository.findByIdForUpdate(notificationId)
                    .orElseThrow(() -> new ResourceNotFoundException(
                            "Notification not found with id: " + notificationId, "NOTIFICATION_NOT_FOUND"));
            locked.setDeliveryStatus(Notification.DeliveryStatus.PROCESSING);
            return notificationRepository.save(locked);
        });
        return executeClaimedDelivery(snapshot, requestedOutcome);
    }

    private NotificationDTO executeClaimedDelivery(Notification snapshot, String requestedOutcome) {
        Long notificationId = snapshot.getId();

        NotificationDelivery delivery = resolveDelivery(snapshot.getChannel());
        NotificationDelivery.DeliveryResult result;
        try {
            result = delivery.deliver(snapshot, requestedOutcome);
        } catch (RuntimeException ex) {
            if (ex instanceof InvalidRequestException) {
                // Restore prior non-processing status before propagating input error.
                requiresNewTransactionTemplate.executeWithoutResult(status ->
                        notificationRepository.findByIdForUpdate(notificationId).ifPresent(n -> {
                            n.setDeliveryStatus(n.getAttemptCount() > 0
                                    ? Notification.DeliveryStatus.FAILED
                                    : Notification.DeliveryStatus.PENDING);
                            notificationRepository.save(n);
                        }));
                throw ex;
            }
            result = new NotificationDelivery.DeliveryResult(
                    false, delivery.getClass().getSimpleName(), delivery.isSimulated(), ex.getMessage());
        }

        NotificationDelivery.DeliveryResult finalResult = result;
        Notification updated = requiresNewTransactionTemplate.execute(status -> {
            Notification locked = notificationRepository.findByIdForUpdate(notificationId)
                    .orElseThrow(() -> new ResourceNotFoundException(
                            "Notification not found with id: " + notificationId, "NOTIFICATION_NOT_FOUND"));

            int nextAttempt = locked.getAttemptCount() + 1;
            LocalDateTime now = LocalDateTime.now();

            NotificationDeliveryAttempt attempt = new NotificationDeliveryAttempt();
            attempt.setNotification(locked);
            attempt.setAttemptNumber(nextAttempt);
            attempt.setChannel(locked.getChannel());
            attempt.setStatus(finalResult.sent()
                    ? NotificationDeliveryAttempt.AttemptStatus.SENT
                    : NotificationDeliveryAttempt.AttemptStatus.FAILED);
            attempt.setProvider(finalResult.providerName());
            attempt.setSimulated(finalResult.simulated());
            attempt.setFailureReason(truncateReason(finalResult.failureReason()));
            attemptRepository.save(attempt);

            locked.setAttemptCount(nextAttempt);
            locked.setLastAttemptAt(now);
            locked.setSimulated(finalResult.simulated());
            if (finalResult.sent()) {
                locked.setDeliveryStatus(Notification.DeliveryStatus.SENT);
                locked.setDeliveredAt(now);
                locked.setFailureReason(null);
            } else {
                locked.setDeliveryStatus(Notification.DeliveryStatus.FAILED);
                locked.setFailureReason(truncateReason(finalResult.failureReason()));
            }
            return notificationRepository.save(locked);
        });

        return getNotificationDtoWithAttempts(updated);
    }

    private NotificationDelivery resolveDelivery(Notification.NotificationChannel channel) {
        return deliveryProviders.stream()
                .filter(provider -> provider.supports(channel))
                .findFirst()
                .orElseThrow(() -> new IllegalStateException("No NotificationDelivery provider for channel: " + channel));
    }

    private void enforceOwnership(Notification notification, AuthenticatedUser currentUser) {
        if (!currentUser.isAdmin() && !notification.getCustomerId().equals(currentUser.getUserId())) {
            throw new AccessDeniedException("You are not authorized to access this notification");
        }
    }

    private void validatePagination(int page, int size) {
        if (page < 0) {
            throw new InvalidRequestException("Page index must be 0 or greater", "INVALID_PAGINATION");
        }
        if (size < 1 || size > MAX_PAGE_SIZE) {
            throw new InvalidRequestException("Page size must be between 1 and " + MAX_PAGE_SIZE, "INVALID_PAGINATION");
        }
    }

    private Notification.NotificationChannel parseChannel(String raw) {
        try {
            return Notification.NotificationChannel.valueOf(raw.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException ex) {
            throw new IllegalStateException("Invalid default notification channel: " + raw, ex);
        }
    }

    private Notification.NotificationType parseNotificationType(String raw) {
        try {
            return Notification.NotificationType.valueOf(raw.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException ex) {
            throw new InvalidRequestException("Unsupported notification type filter: " + raw, "INVALID_NOTIFICATION_TYPE");
        }
    }

    private Notification.DeliveryStatus parseDeliveryStatus(String raw) {
        try {
            return Notification.DeliveryStatus.valueOf(raw.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException ex) {
            throw new InvalidRequestException("Invalid delivery status filter: " + raw, "INVALID_DELIVERY_STATUS");
        }
    }

    private String truncateReason(String reason) {
        if (reason == null) {
            return null;
        }
        return reason.length() <= MAX_REASON_LENGTH ? reason : reason.substring(0, MAX_REASON_LENGTH);
    }

    private NotificationDTO getNotificationDtoWithAttempts(Notification notification) {
        List<NotificationDeliveryAttempt> attempts =
                attemptRepository.findByNotificationIdOrderByAttemptNumberAsc(notification.getId());
        return mapToDTO(notification, attempts);
    }

    private void validateOptionalSimulatedOutcome(String rawOutcome) {
        if (rawOutcome == null || rawOutcome.isBlank()) {
            return;
        }
        String normalized = rawOutcome.trim().toUpperCase(Locale.ROOT);
        switch (normalized) {
            case "SENT", "SUCCEED", "SUCCEEDED", "SUCCESS", "FAILED", "FAIL", "FAILURE" -> {}
            default -> throw new InvalidRequestException(
                    "Unsupported simulated delivery outcome: " + rawOutcome,
                    "INVALID_DELIVERY_OUTCOME");
        }
    }

    private Page<NotificationDTO> mapPagedWithBatchAttempts(Page<Notification> page) {
        if (page.isEmpty()) {
            return new PageImpl<>(List.of(), page.getPageable(), page.getTotalElements());
        }
        List<Long> ids = page.getContent().stream().map(Notification::getId).toList();
        Map<Long, List<NotificationDeliveryAttempt>> attemptsByNotification =
                attemptRepository.findByNotificationIdInOrderByAttemptNumberAsc(ids).stream()
                        .collect(Collectors.groupingBy(a -> a.getNotification().getId()));

        List<NotificationDTO> dtos = page.getContent().stream()
                .map(n -> mapToDTO(n, attemptsByNotification.getOrDefault(n.getId(), List.of())))
                .toList();
        return new PageImpl<>(dtos, page.getPageable(), page.getTotalElements());
    }

    private NotificationDTO mapToDTO(Notification n, List<NotificationDeliveryAttempt> attempts) {
        NotificationDTO dto = new NotificationDTO();
        dto.setId(n.getId());
        dto.setCustomerId(n.getCustomerId());
        dto.setOrderId(n.getOrderId());
        dto.setType(n.getType().name());
        dto.setChannel(n.getChannel().name());
        dto.setTitle(n.getTitle());
        dto.setMessage(n.getMessage());
        dto.setReadStatus(n.isReadStatus());
        dto.setDeliveryStatus(n.getDeliveryStatus().name());
        dto.setAttemptCount(n.getAttemptCount());
        dto.setSimulated(n.isSimulated());
        dto.setFailureReason(n.getFailureReason());
        dto.setLastAttemptAt(n.getLastAttemptAt());
        dto.setDeliveredAt(n.getDeliveredAt());
        dto.setReadAt(n.getReadAt());
        dto.setCreatedAt(n.getCreatedAt());
        dto.setAttempts(attempts.stream().map(this::mapAttemptToDTO).toList());
        return dto;
    }

    private NotificationDTO.DeliveryAttemptDTO mapAttemptToDTO(NotificationDeliveryAttempt a) {
        NotificationDTO.DeliveryAttemptDTO dto = new NotificationDTO.DeliveryAttemptDTO();
        dto.setId(a.getId());
        dto.setAttemptNumber(a.getAttemptNumber());
        dto.setChannel(a.getChannel().name());
        dto.setStatus(a.getStatus().name());
        dto.setProvider(a.getProvider());
        dto.setSimulated(a.isSimulated());
        dto.setFailureReason(a.getFailureReason());
        dto.setAttemptedAt(a.getAttemptedAt());
        return dto;
    }
}
