package com.hmdp.event;

import com.hmdp.config.RabbitMQTopicConfig;
import com.hmdp.entity.DomainEventOutbox;
import com.hmdp.mapper.DomainEventOutboxMapper;
import com.hmdp.rebbitmq.ConfirmedRabbitPublisher;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;

/**
 * MySQL-backed durable outbox for {@code dianping.events}.
 *
 * <p>The business transaction inserts the complete envelope row before commit. After commit the
 * publisher tries to send it immediately; if RabbitMQ is unavailable the row stays pending and a
 * bounded scheduled retry sends the exact same bytes (and therefore the same stable eventId).
 * Duplicate sends are possible after a crash between the broker accepting and the {@code SENT}
 * update, which is why consumers should dedupe by {@code eventId}.</p>
 */
@Slf4j
@Service
public class DomainEventOutboxService {

    static final int STATUS_PENDING = 0;
    static final int STATUS_SENDING = 1;
    static final int MAX_BACKOFF_SECONDS = 300;
    static final int MAX_ERROR_LENGTH = 512;

    private final DomainEventOutboxMapper outboxMapper;
    private final ConfirmedRabbitPublisher publisher;

    @Value("${hmdp.events.outbox-batch-size:100}")
    private int batchSize = 100;

    @Value("${hmdp.events.outbox-retry-base-seconds:5}")
    private int retryBaseSeconds = 5;

    public DomainEventOutboxService(
            DomainEventOutboxMapper outboxMapper,
            ConfirmedRabbitPublisher publisher
    ) {
        this.outboxMapper = outboxMapper;
        this.publisher = publisher;
    }

    /**
     * Must be called inside the business transaction so a rollback also rolls back the event.
     */
    public void enqueue(String eventId, String routingKey, String payloadJson) {
        DomainEventOutbox row = new DomainEventOutbox()
                .setEventId(eventId)
                .setRoutingKey(routingKey)
                .setPayloadJson(payloadJson)
                .setStatus(STATUS_PENDING)
                .setAttempts(0)
                .setNextAttemptAt(LocalDateTime.now().truncatedTo(ChronoUnit.SECONDS));
        int inserted = outboxMapper.insert(row);
        if (inserted != 1) {
            throw new IllegalStateException("Failed to insert domain event outbox row " + eventId);
        }
    }

    /**
     * Claims and publishes one row. A failed send keeps the row pending with backoff.
     *
     * @return true only when the broker accepted this attempt and the row was marked sent
     */
    public boolean publish(String eventId) {
        try {
            if (outboxMapper.claim(eventId) != 1) {
                return false;
            }
            DomainEventOutbox row = outboxMapper.selectById(eventId);
            if (row == null) {
                return false;
            }
            try {
                send(row.getRoutingKey(), row.getPayloadJson());
            } catch (RuntimeException e) {
                int attempts = row.getAttempts() == null ? 1 : row.getAttempts();
                LocalDateTime nextAttempt = LocalDateTime.now()
                        .truncatedTo(ChronoUnit.SECONDS)
                        .plusSeconds(backoffSeconds(attempts));
                try {
                    outboxMapper.markFailed(eventId, nextAttempt, truncate(e.getMessage()));
                } catch (RuntimeException markFailure) {
                    log.error("Failed to record outbox failure for {}; lease will be reclaimed", eventId, markFailure);
                }
                log.error("Failed to publish domain event {} ({}); retained for retry",
                        eventId, row.getRoutingKey(), e);
                return false;
            }
            try {
                outboxMapper.deleteById(eventId);
            } catch (RuntimeException e) {
                // The send succeeded; leaving the row SENDING only causes a duplicate-safe retry.
                log.error("Failed to clear domain event {} after publishing; retry may duplicate", eventId, e);
            }
            return true;
        } catch (RuntimeException e) {
            log.error("Domain event outbox publish failed for {}", eventId, e);
            return false;
        }
    }

    /**
     * @return the number of rows successfully published
     */
    public int publishPending(int limit) {
        if (limit < 1) {
            return 0;
        }
        List<DomainEventOutbox> rows = outboxMapper.findPublishable(limit);
        if (rows == null || rows.isEmpty()) {
            return 0;
        }
        int published = 0;
        for (DomainEventOutbox row : rows) {
            if (row != null && row.getEventId() != null && publish(row.getEventId())) {
                published++;
            }
        }
        return published;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void publishOnStartup() {
        publishPendingSafely();
    }

    @Scheduled(fixedDelayString = "${hmdp.events.outbox-retry-interval-ms:30000}")
    public void publishPendingSafely() {
        try {
            int published = publishPending(batchSize);
            if (published > 0) {
                log.info("Published {} pending domain event(s) from the outbox", published);
            }
        } catch (RuntimeException e) {
            log.error("Domain event outbox retry failed; will retry on the next cycle", e);
        }
    }

    private void send(String routingKey, String payloadJson) {
        publisher.send(
                RabbitMQTopicConfig.DOMAIN_EVENT_EXCHANGE,
                routingKey,
                payloadJson,
                message -> {
                    message.getMessageProperties().setContentType("application/json");
                    message.getMessageProperties().setContentEncoding("UTF-8");
                    return message;
                }
        );
    }

    private int backoffSeconds(int attempts) {
        int exponent = Math.min(Math.max(attempts - 1, 0), 6);
        return Math.min(MAX_BACKOFF_SECONDS, retryBaseSeconds * (1 << exponent));
    }

    private static String truncate(String error) {
        if (error == null) {
            return null;
        }
        return error.length() <= MAX_ERROR_LENGTH ? error : error.substring(0, MAX_ERROR_LENGTH);
    }
}
