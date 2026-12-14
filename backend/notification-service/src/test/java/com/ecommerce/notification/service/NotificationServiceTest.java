package com.ecommerce.notification.service;

import com.ecommerce.notification.delivery.InAppNotificationDelivery;
import com.ecommerce.notification.delivery.NotificationDelivery;
import com.ecommerce.notification.delivery.SimulatedNotificationDelivery;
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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.transaction.PlatformTransactionManager;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class NotificationServiceTest {

    @Mock
    private NotificationRepository notificationRepository;
    @Mock
    private ProcessedEventRepository processedEventRepository;
    @Mock
    private NotificationDeliveryAttemptRepository attemptRepository;
    @Mock
    private PlatformTransactionManager transactionManager;

    private NotificationTemplateRenderer renderer;
    private NotificationService notificationService;

    private Notification storedNotification;

    private final AuthenticatedUser customerUser = new AuthenticatedUser(10L, "cust@example.com", "CUSTOMER");
    private final AuthenticatedUser otherUser = new AuthenticatedUser(20L, "other@example.com", "CUSTOMER");
    private final AuthenticatedUser adminUser = new AuthenticatedUser(1L, "admin@example.com", "ADMIN");

    @BeforeEach
    void setUp() {
        renderer = new NotificationTemplateRenderer();
        List<NotificationDelivery> providers = List.of(
                new InAppNotificationDelivery(),
                new SimulatedNotificationDelivery(true, "SENT"));

        notificationService = new NotificationService(
                notificationRepository,
                processedEventRepository,
                attemptRepository,
                providers,
                transactionManager,
                "EMAIL",
                3);

        storedNotification = null;

        lenient().when(notificationRepository.saveAndFlush(any(Notification.class))).thenAnswer(inv -> {
            Notification n = inv.getArgument(0);
            if (n.getId() == null) {
                n.setId(500L);
            }
            storedNotification = n;
            return n;
        });
        lenient().when(notificationRepository.save(any(Notification.class))).thenAnswer(inv -> {
            Notification n = inv.getArgument(0);
            if (n.getId() == null) {
                n.setId(500L);
            }
            storedNotification = n;
            return n;
        });
        lenient().when(notificationRepository.findById(500L)).thenAnswer(inv -> Optional.ofNullable(storedNotification));
        lenient().when(notificationRepository.findByIdForUpdate(500L)).thenAnswer(inv -> Optional.ofNullable(storedNotification));
        lenient().when(attemptRepository.save(any(NotificationDeliveryAttempt.class))).thenAnswer(inv -> inv.getArgument(0));
    }

    @Test
    void recordAndDeliverEvent_createsSimulatedNotificationAndDeduplicatesReplays() {
        when(processedEventRepository.existsByEventId("evt-1")).thenReturn(false);
        when(notificationRepository.findByLogicalKeyAndChannel("PAYMENT_SUCCESS:order:100", Notification.NotificationChannel.EMAIL))
                .thenReturn(Optional.empty());

        NotificationDTO created = notificationService.recordAndDeliverEvent(
                "evt-1", "payment-events", "PAYMENT_COMPLETED",
                10L, 100L, "PAYMENT_SUCCESS:order:100",
                Notification.NotificationType.PAYMENT_SUCCESS,
                renderer.renderPaymentSuccess(100L, "PAY-1", new BigDecimal("159.29"), "USD"));

        assertThat(created).isNotNull();
        assertThat(created.getDeliveryStatus()).isEqualTo("SENT");
        assertThat(created.isReadStatus()).isFalse();
        assertThat(created.isSimulated()).isTrue();
        assertThat(created.getAttemptCount()).isEqualTo(1);
        assertThat(created.getMessage()).contains("simulated payment").contains("159.29 USD");

        // Exact event replay ignored
        when(processedEventRepository.existsByEventId("evt-1")).thenReturn(true);
        NotificationDTO replay = notificationService.recordAndDeliverEvent(
                "evt-1", "payment-events", "PAYMENT_COMPLETED",
                10L, 100L, "PAYMENT_SUCCESS:order:100",
                Notification.NotificationType.PAYMENT_SUCCESS,
                renderer.renderPaymentSuccess(100L, "PAY-1", new BigDecimal("159.29"), "USD"));
        assertThat(replay).isNull();
        verify(processedEventRepository, times(1)).saveAndFlush(any(ProcessedEvent.class));

        // Different eventId with same logicalKey (multi-item order deduplication) skips creation
        when(processedEventRepository.existsByEventId("evt-2")).thenReturn(false);
        when(notificationRepository.findByLogicalKeyAndChannel("PAYMENT_SUCCESS:order:100", Notification.NotificationChannel.EMAIL))
                .thenReturn(Optional.of(storedNotification));
        NotificationDTO multiDup = notificationService.recordAndDeliverEvent(
                "evt-2", "payment-events", "PAYMENT_COMPLETED",
                10L, 100L, "PAYMENT_SUCCESS:order:100",
                Notification.NotificationType.PAYMENT_SUCCESS,
                renderer.renderPaymentSuccess(100L, "PAY-1", new BigDecimal("159.29"), "USD"));
        assertThat(multiDup).isNull();
        verify(notificationRepository, times(1)).saveAndFlush(any(Notification.class));
    }

    @Test
    void failedDelivery_persistsNotificationSupportsRetryAndEnforcesLimit() {
        NotificationService failingService = new NotificationService(
                notificationRepository,
                processedEventRepository,
                attemptRepository,
                List.of(new SimulatedNotificationDelivery(true, "FAILED")),
                transactionManager,
                "EMAIL",
                2);

        NotificationDTO failed = failingService.recordAndDeliverEvent(
                "evt-fail", "order-events", "ORDER_CREATED",
                10L, 200L, "ORDER_CREATED:order:200",
                Notification.NotificationType.ORDER_CREATED,
                renderer.renderOrderPlaced(200L, "ORD-200"));

        assertThat(failed.getDeliveryStatus()).isEqualTo("FAILED");
        assertThat(failed.getAttemptCount()).isEqualTo(1);
        assertThat(failed.isReadStatus()).isFalse();

        // Retry still fails -> reaches attemptCount 2 (maxRetryAttempts = 2)
        NotificationDTO retry1 = failingService.retryFailedNotification(500L, "FAILED");
        assertThat(retry1.getDeliveryStatus()).isEqualTo("FAILED");
        assertThat(retry1.getAttemptCount()).isEqualTo(2);

        // Exceeding max retry attempts rejected with 409 state conflict
        assertThatThrownBy(() -> failingService.retryFailedNotification(500L, "SENT"))
                .isInstanceOf(NotificationStateException.class)
                .hasMessageContaining("Maximum delivery retry attempts");

        // Now reset attemptCount to 1 and retry with succeeding provider -> updates same record to SENT
        storedNotification.setAttemptCount(1);
        NotificationDTO recovered = notificationService.retryFailedNotification(500L, "SENT");
        assertThat(recovered.getDeliveryStatus()).isEqualTo("SENT");
        assertThat(recovered.getAttemptCount()).isEqualTo(2);

        // Retrying an already SENT notification is rejected
        assertThatThrownBy(() -> notificationService.retryFailedNotification(500L, "SENT"))
                .isInstanceOf(NotificationStateException.class)
                .hasMessageContaining("already been delivered");
    }

    @Test
    void customerInboxQueries_enforceOwnershipUnreadCountReadAllAndFiltering() {
        storedNotification = new Notification();
        storedNotification.setId(500L);
        storedNotification.setCustomerId(10L);
        storedNotification.setOrderId(100L);
        storedNotification.setType(Notification.NotificationType.ORDER_CREATED);
        storedNotification.setChannel(Notification.NotificationChannel.EMAIL);
        storedNotification.setTitle("Order Placed");
        storedNotification.setMessage("Your order ORD-100 has been placed.");
        storedNotification.setDeliveryStatus(Notification.DeliveryStatus.SENT);
        storedNotification.setReadStatus(false);

        assertThatThrownBy(() -> notificationService.getNotificationById(500L, otherUser))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> notificationService.markAsRead(500L, otherUser))
                .isInstanceOf(AccessDeniedException.class);

        NotificationDTO marked = notificationService.markAsRead(500L, customerUser);
        assertThat(marked.isReadStatus()).isTrue();
        assertThat(marked.getReadAt()).isNotNull();
        // Delivery status stays independent of read status
        assertThat(marked.getDeliveryStatus()).isEqualTo("SENT");

        when(notificationRepository.countByCustomerIdAndReadStatus(10L, false)).thenReturn(3L);
        assertThat(notificationService.getUnreadCount(10L)).isEqualTo(3L);

        when(notificationRepository.markAllAsReadByCustomerId(eq(10L), any(LocalDateTime.class))).thenReturn(3);
        assertThat(notificationService.markAllAsRead(10L)).isEqualTo(3);

        // Filtering and pagination bounds
        assertThatThrownBy(() -> notificationService.getCustomerNotifications(10L, -1, 10, null, null))
                .isInstanceOf(InvalidRequestException.class);
        assertThatThrownBy(() -> notificationService.getCustomerNotifications(10L, 0, 10, "BOGUS_TYPE", null))
                .isInstanceOf(InvalidRequestException.class);

        when(notificationRepository.findByCustomerIdAndTypeAndReadStatusOrderByCreatedAtDesc(
                eq(10L), eq(Notification.NotificationType.ORDER_CREATED), eq(false), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(storedNotification)));
        when(attemptRepository.findByNotificationIdInOrderByAttemptNumberAsc(anyList())).thenReturn(List.of());

        Page<NotificationDTO> page = notificationService.getCustomerNotifications(10L, 0, 10, "ORDER_CREATED", true);
        assertThat(page.getTotalElements()).isEqualTo(1);

        assertThat(notificationService.getNotificationById(500L, adminUser).getId()).isEqualTo(500L);
    }

    @Test
    void missingNotification_throwsResourceNotFound() {
        when(notificationRepository.findById(999L)).thenReturn(Optional.empty());
        assertThatThrownBy(() -> notificationService.getNotificationById(999L, customerUser))
                .isInstanceOf(ResourceNotFoundException.class);
        verify(attemptRepository, never()).findByNotificationIdOrderByAttemptNumberAsc(any());
    }

    @Test
    void adminQueriesAndRetrySafety_enforcePendingRejectionInvalidOutcomeAndOutOfRangeTotals() {
        Notification pending = new Notification();
        pending.setId(500L);
        pending.setCustomerId(10L);
        pending.setType(Notification.NotificationType.ORDER_CREATED);
        pending.setChannel(Notification.NotificationChannel.EMAIL);
        pending.setTitle("Order Placed");
        pending.setMessage("Placed.");
        pending.setDeliveryStatus(Notification.DeliveryStatus.PENDING);
        pending.setAttemptCount(0);
        storedNotification = pending;

        // PENDING records are not manually retryable
        assertThatThrownBy(() -> notificationService.retryFailedNotification(500L, "SENT"))
                .isInstanceOf(NotificationStateException.class)
                .satisfies(ex -> assertThat(((NotificationStateException) ex).getErrorCode())
                        .isEqualTo("NOTIFICATION_NOT_FAILED"));

        // PROCESSING records reject concurrent retry cleanly
        pending.setDeliveryStatus(Notification.DeliveryStatus.PROCESSING);
        assertThatThrownBy(() -> notificationService.retryFailedNotification(500L, "SENT"))
                .isInstanceOf(NotificationStateException.class)
                .satisfies(ex -> assertThat(((NotificationStateException) ex).getErrorCode())
                        .isEqualTo("DELIVERY_IN_PROGRESS"));

        // Invalid simulated outcome fails before locking or mutating status
        assertThatThrownBy(() -> notificationService.retryFailedNotification(500L, "INVALID_VAL"))
                .isInstanceOf(InvalidRequestException.class)
                .satisfies(ex -> assertThat(((InvalidRequestException) ex).getErrorCode())
                        .isEqualTo("INVALID_DELIVERY_OUTCOME"));
        verify(notificationRepository, times(2)).findByIdForUpdate(500L);

        // Out-of-range empty page preserves authoritative totalElements
        Pageable pageRequest = PageRequest.of(4, 20);
        Page<Notification> emptyOutOfRange = new PageImpl<>(List.of(), pageRequest, 25);
        when(notificationRepository.findByDeliveryStatusOrderByCreatedAtDesc(
                eq(Notification.DeliveryStatus.FAILED), any(Pageable.class)))
                .thenReturn(emptyOutOfRange);

        Page<NotificationDTO> adminPage = notificationService.getAdminNotifications(4, 20, null, "FAILED");
        assertThat(adminPage.getContent()).isEmpty();
        assertThat(adminPage.getTotalElements()).isEqualTo(25);
        assertThat(adminPage.getTotalPages()).isEqualTo(2);
    }

    @Test
    void concurrentRetry_atomicProcessingClaimRejectsSecondAttemptAndPreservesReadStatus() throws Exception {
        Notification failed = new Notification();
        failed.setId(500L);
        failed.setCustomerId(10L);
        failed.setType(Notification.NotificationType.PAYMENT_FAILED);
        failed.setChannel(Notification.NotificationChannel.EMAIL);
        failed.setTitle("Payment Failed");
        failed.setMessage("Declined.");
        failed.setDeliveryStatus(Notification.DeliveryStatus.FAILED);
        failed.setAttemptCount(1);
        failed.setReadStatus(false);
        storedNotification = failed;

        CountDownLatch enteredDelivery = new CountDownLatch(1);
        CountDownLatch allowDeliveryFinish = new CountDownLatch(1);
        AtomicInteger deliveriesExecuted = new AtomicInteger(0);

        NotificationDelivery blockingProvider = new NotificationDelivery() {
            @Override
            public boolean supports(Notification.NotificationChannel channel) {
                return channel == Notification.NotificationChannel.EMAIL;
            }

            @Override
            public boolean isSimulated() {
                return true;
            }

            @Override
            public DeliveryResult deliver(Notification notification, String requestedOutcome) {
                deliveriesExecuted.incrementAndGet();
                enteredDelivery.countDown();
                try {
                    allowDeliveryFinish.await(5, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                return new DeliveryResult(true, "SIMULATED_EMAIL", true, null);
            }
        };

        NotificationService concurrentService = new NotificationService(
                notificationRepository,
                processedEventRepository,
                attemptRepository,
                List.of(blockingProvider),
                transactionManager,
                "EMAIL",
                3);

        CompletableFuture<NotificationDTO> firstCall = CompletableFuture.supplyAsync(
                () -> concurrentService.retryFailedNotification(500L, "SENT"));

        assertThat(enteredDelivery.await(5, TimeUnit.SECONDS)).isTrue();

        // While thread 1 holds claimed PROCESSING state, a simultaneous retry MUST fail with DELIVERY_IN_PROGRESS
        assertThatThrownBy(() -> concurrentService.retryFailedNotification(500L, "SENT"))
                .isInstanceOf(NotificationStateException.class)
                .satisfies(ex -> assertThat(((NotificationStateException) ex).getErrorCode())
                        .isEqualTo("DELIVERY_IN_PROGRESS"));

        allowDeliveryFinish.countDown();
        NotificationDTO winner = firstCall.get(5, TimeUnit.SECONDS);
        assertThat(deliveriesExecuted.get()).isEqualTo(1);
        assertThat(winner.getDeliveryStatus()).isEqualTo("SENT");
        assertThat(winner.getAttemptCount()).isEqualTo(2);
        assertThat(winner.isReadStatus()).isFalse();
    }
}
