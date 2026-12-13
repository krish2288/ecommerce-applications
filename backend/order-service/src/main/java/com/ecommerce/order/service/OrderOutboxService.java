package com.ecommerce.order.service;

import com.ecommerce.order.entity.OrderOutboxEvent;
import com.ecommerce.order.event.OrderEventProducer;
import com.ecommerce.order.repository.OrderOutboxEventRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDateTime;
import java.util.List;

/**
 * Persists critical order lifecycle events inside the active database transaction and dispatches
 * them immediately after commit, with bounded scheduled retries if Kafka was temporarily unreachable.
 */
@Service
public class OrderOutboxService {

    private static final Logger logger = LoggerFactory.getLogger(OrderOutboxService.class);
    private static final int MAX_RETRIES = 12;
    private static final int MAX_ERROR_LENGTH = 500;

    private final OrderOutboxEventRepository outboxRepository;
    private final OrderEventProducer eventProducer;
    private final TransactionTemplate requiresNewTransactionTemplate;

    public OrderOutboxService(
            OrderOutboxEventRepository outboxRepository,
            OrderEventProducer eventProducer,
            PlatformTransactionManager transactionManager) {
        this.outboxRepository = outboxRepository;
        this.eventProducer = eventProducer;
        this.requiresNewTransactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public OrderOutboxEvent enqueueInCurrentTransaction(
            String eventId,
            Long aggregateId,
            String topic,
            String partitionKey,
            String eventType,
            String payloadJson) {
        OrderOutboxEvent event = new OrderOutboxEvent();
        event.setEventId(eventId);
        event.setAggregateId(aggregateId);
        event.setTopic(topic);
        event.setPartitionKey(partitionKey);
        event.setEventType(eventType);
        event.setPayloadJson(payloadJson);
        event.setStatus(OrderOutboxEvent.OutboxStatus.PENDING);
        event.setRetryCount(0);
        event.setNextRetryAt(LocalDateTime.now());
        return outboxRepository.save(event);
    }

    public void dispatchAfterCommit(List<OrderOutboxEvent> queuedEvents) {
        if (queuedEvents == null || queuedEvents.isEmpty()) {
            return;
        }
        List<Long> ids = queuedEvents.stream()
                .map(OrderOutboxEvent::getId)
                .filter(id -> id != null)
                .toList();
        if (ids.isEmpty()) {
            return;
        }

        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    dispatchEventIdsBestEffort(ids);
                }
            });
        } else {
            dispatchEventIdsBestEffort(ids);
        }
    }

    @Scheduled(fixedDelayString = "${app.outbox.retry-delay-ms:5000}")
    public void processPendingOutboxEvents() {
        List<OrderOutboxEvent> due = outboxRepository.findTop50ByStatusInAndNextRetryAtLessThanEqualOrderByIdAsc(
                List.of(OrderOutboxEvent.OutboxStatus.PENDING, OrderOutboxEvent.OutboxStatus.FAILED),
                LocalDateTime.now());
        for (OrderOutboxEvent event : due) {
            if (event.getRetryCount() >= MAX_RETRIES) {
                continue;
            }
            dispatchSingleById(event.getId());
        }
    }

    public void dispatchEventIdsBestEffort(List<Long> eventIds) {
        for (Long id : eventIds) {
            dispatchSingleById(id);
        }
    }

    public boolean dispatchSingleById(Long outboxId) {
        Boolean sent = requiresNewTransactionTemplate.execute(status -> {
            OrderOutboxEvent event = outboxRepository.findByIdForUpdate(outboxId).orElse(null);
            if (event == null || event.getStatus() == OrderOutboxEvent.OutboxStatus.SENT) {
                return Boolean.TRUE;
            }
            try {
                eventProducer.publishRawEvent(
                        event.getTopic(),
                        event.getPartitionKey(),
                        event.getEventType(),
                        event.getPayloadJson());
                event.setStatus(OrderOutboxEvent.OutboxStatus.SENT);
                event.setLastError(null);
                outboxRepository.save(event);
                return Boolean.TRUE;
            } catch (Exception ex) {
                int attempts = event.getRetryCount() + 1;
                event.setRetryCount(attempts);
                event.setStatus(OrderOutboxEvent.OutboxStatus.FAILED);
                event.setLastError(truncate(ex.getMessage()));
                long backoffSeconds = Math.min(60L, 2L * attempts);
                event.setNextRetryAt(LocalDateTime.now().plusSeconds(backoffSeconds));
                outboxRepository.save(event);
                logger.warn("Deferred order outbox eventId={} type={} attempt={}: {}",
                        event.getEventId(), event.getEventType(), attempts, ex.getMessage());
                return Boolean.FALSE;
            }
        });
        return Boolean.TRUE.equals(sent);
    }

    private String truncate(String msg) {
        if (msg == null) {
            return null;
        }
        return msg.length() <= MAX_ERROR_LENGTH ? msg : msg.substring(0, MAX_ERROR_LENGTH);
    }
}
