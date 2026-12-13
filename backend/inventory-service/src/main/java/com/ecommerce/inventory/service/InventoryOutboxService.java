package com.ecommerce.inventory.service;

import com.ecommerce.inventory.entity.InventoryOutboxEvent;
import com.ecommerce.inventory.event.InventoryEventProducer;
import com.ecommerce.inventory.repository.InventoryOutboxEventRepository;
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
import java.util.UUID;

/**
 * Persists critical inventory lifecycle events atomically inside local database transactions
 * and dispatches them reliably after commit with bounded scheduled retries.
 */
@Service
public class InventoryOutboxService {

    private static final Logger logger = LoggerFactory.getLogger(InventoryOutboxService.class);
    private static final int MAX_RETRIES = 12;
    private static final int MAX_ERROR_LENGTH = 500;

    private final InventoryOutboxEventRepository outboxRepository;
    private final InventoryEventProducer eventProducer;
    private final TransactionTemplate transactionTemplate;
    private final TransactionTemplate requiresNewTransactionTemplate;

    public InventoryOutboxService(
            InventoryOutboxEventRepository outboxRepository,
            InventoryEventProducer eventProducer,
            PlatformTransactionManager transactionManager) {
        this.outboxRepository = outboxRepository;
        this.eventProducer = eventProducer;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public <T> T executeInTransaction(org.springframework.transaction.support.TransactionCallback<T> callback) {
        return transactionTemplate.execute(callback);
    }

    public InventoryOutboxEvent enqueueInCurrentTx(
            String eventType,
            Long orderId,
            Long productId,
            Integer quantity,
            Long customerId,
            String reason) {
        String eventId = UUID.randomUUID().toString();
        String payload = eventProducer.serializeEvent(
                eventType, eventId, orderId, productId, quantity, customerId, reason);

        InventoryOutboxEvent event = new InventoryOutboxEvent();
        event.setEventId(eventId);
        event.setAggregateId(orderId != null ? orderId : 0L);
        event.setTopic(InventoryEventProducer.TOPIC);
        event.setPartitionKey(String.valueOf(orderId != null ? orderId : 0L));
        event.setEventType(eventType);
        event.setPayloadJson(payload);
        event.setStatus(InventoryOutboxEvent.OutboxStatus.PENDING);
        event.setRetryCount(0);
        event.setNextRetryAt(LocalDateTime.now());
        return outboxRepository.save(event);
    }

    public void dispatchAfterCommitOrNow(InventoryOutboxEvent event) {
        if (event == null || event.getId() == null) {
            return;
        }
        Long id = event.getId();
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    dispatchSingleById(id);
                }
            });
        } else {
            dispatchSingleById(id);
        }
    }

    @Scheduled(fixedDelayString = "${app.outbox.retry-delay-ms:5000}")
    public void processPendingOutboxEvents() {
        List<InventoryOutboxEvent> due = outboxRepository.findTop50ByStatusInAndNextRetryAtLessThanEqualOrderByIdAsc(
                List.of(InventoryOutboxEvent.OutboxStatus.PENDING, InventoryOutboxEvent.OutboxStatus.FAILED),
                LocalDateTime.now());
        for (InventoryOutboxEvent event : due) {
            if (event.getRetryCount() >= MAX_RETRIES) {
                continue;
            }
            dispatchSingleById(event.getId());
        }
    }

    public boolean dispatchSingleById(Long outboxId) {
        Boolean sent = requiresNewTransactionTemplate.execute(status -> {
            InventoryOutboxEvent event = outboxRepository.findByIdForUpdate(outboxId).orElse(null);
            if (event == null || event.getStatus() == InventoryOutboxEvent.OutboxStatus.SENT) {
                return Boolean.TRUE;
            }
            try {
                eventProducer.publishRawEventOrThrow(
                        event.getTopic(),
                        event.getPartitionKey(),
                        event.getEventType(),
                        event.getPayloadJson());
                event.setStatus(InventoryOutboxEvent.OutboxStatus.SENT);
                event.setLastError(null);
                outboxRepository.save(event);
                return Boolean.TRUE;
            } catch (Exception ex) {
                int attempts = event.getRetryCount() + 1;
                event.setRetryCount(attempts);
                event.setStatus(InventoryOutboxEvent.OutboxStatus.FAILED);
                event.setLastError(truncate(ex.getMessage()));
                event.setNextRetryAt(LocalDateTime.now().plusSeconds(Math.min(60L, 2L * attempts)));
                outboxRepository.save(event);
                logger.warn("Deferred inventory outbox eventId={} type={} attempt={}: {}",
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
