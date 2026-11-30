package com.hmdp.event;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.hmdp.entity.Blog;
import com.hmdp.entity.BlogComments;
import com.hmdp.entity.Shop;
import com.hmdp.entity.Voucher;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.internal.RequestIdFilter;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.MDC;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Publishes the standard dianping.events envelope after the surrounding MySQL transaction commits.
 * Event shape is synchronized with packages/contracts/src/events.ts.
 *
 * <p>The complete envelope (including a stable eventId) is first written to a MySQL outbox row in
 * the caller's transaction. The after-commit attempt is only an optimization: a RabbitMQ failure
 * leaves the row pending for the scheduled retry, so an API success cannot silently lose its
 * event.</p>
 */
@Slf4j
@Service
public class DomainEventPublisher {

    public static final String BLOG_CREATED = "blog.created";
    public static final String COMMENT_CREATED = "comment.created";
    public static final String SHOP_UPDATED = "shop.updated";
    public static final String VOUCHER_CHANGED = "voucher.changed";
    public static final String ORDER_CREATED = "order.created";
    public static final String ORDER_REDEEMED = "order.redeemed";
    public static final String ORDER_REFUNDED = "order.refunded";

    private final DomainEventOutboxService outboxService;
    private final ObjectMapper objectMapper;

    public DomainEventPublisher(DomainEventOutboxService outboxService, ObjectMapper objectMapper) {
        this.outboxService = outboxService;
        this.objectMapper = objectMapper;
    }

    public void blogCreated(Blog blog) {
        if (blog == null || blog.getId() == null || blog.getUserId() == null || blog.getShopId() == null) {
            log.warn("Skipping blog.created event because required ids are missing");
            return;
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("blogId", String.valueOf(blog.getId()));
        payload.put("userId", String.valueOf(blog.getUserId()));
        payload.put("shopId", String.valueOf(blog.getShopId()));
        publishAfterCommit(BLOG_CREATED, "blog", String.valueOf(blog.getId()), payload);
    }

    public void commentCreated(BlogComments comment) {
        if (comment == null || comment.getId() == null || comment.getBlogId() == null || comment.getUserId() == null) {
            log.warn("Skipping comment.created event because required ids are missing");
            return;
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("commentId", String.valueOf(comment.getId()));
        payload.put("blogId", String.valueOf(comment.getBlogId()));
        payload.put("userId", String.valueOf(comment.getUserId()));
        publishAfterCommit(COMMENT_CREATED, "blog_comment", String.valueOf(comment.getId()), payload);
    }

    public void shopUpdated(Shop shop) {
        if (shop == null || shop.getId() == null) {
            log.warn("Skipping shop.updated event because shop id is missing");
            return;
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("shopId", String.valueOf(shop.getId()));
        publishAfterCommit(SHOP_UPDATED, "shop", String.valueOf(shop.getId()), payload);
    }

    public void voucherChanged(Voucher voucher, String changeType) {
        if (voucher == null || voucher.getId() == null || voucher.getShopId() == null) {
            log.warn("Skipping voucher.changed event because required ids are missing");
            return;
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("voucherId", String.valueOf(voucher.getId()));
        payload.put("shopId", String.valueOf(voucher.getShopId()));
        payload.put("changeType", changeType);
        publishAfterCommit(VOUCHER_CHANGED, "voucher", String.valueOf(voucher.getId()), payload);
    }

    public void orderRedeemed(VoucherOrder order) {
        orderEvent(ORDER_REDEEMED, order);
    }

    public void orderRefunded(VoucherOrder order) {
        orderEvent(ORDER_REFUNDED, order);
    }

    public void orderCreated(VoucherOrder order) {
        orderEvent(ORDER_CREATED, order);
    }

    private void orderEvent(String eventType, VoucherOrder order) {
        if (order == null || order.getId() == null || order.getVoucherId() == null || order.getUserId() == null) {
            log.warn("Skipping {} event because required ids are missing", eventType);
            return;
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("orderId", String.valueOf(order.getId()));
        payload.put("voucherId", String.valueOf(order.getVoucherId()));
        payload.put("userId", String.valueOf(order.getUserId()));
        // The order-created MQ message carries the producer's request ID explicitly.
        publishAfterCommit(
                eventType,
                "voucher_order",
                String.valueOf(order.getId()),
                payload,
                ORDER_CREATED.equals(eventType) ? order.getRequestId() : MDC.get(RequestIdFilter.MDC_KEY)
        );
    }

    private void publishAfterCommit(String eventType, String aggregateType, String aggregateId, Map<String, Object> payload) {
        publishAfterCommit(eventType, aggregateType, aggregateId, payload, MDC.get(RequestIdFilter.MDC_KEY));
    }

    private void publishAfterCommit(
            String eventType,
            String aggregateType,
            String aggregateId,
            Map<String, Object> payload,
            String requestId
    ) {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("schemaVersion", 1);
        event.put("eventId", UUID.randomUUID().toString());
        event.put("eventType", eventType);
        event.put("aggregateType", aggregateType);
        event.put("aggregateId", aggregateId);
        event.put("occurredAt", Instant.now().toString());
        if (isUuid(requestId)) {
            event.put("requestId", requestId);
        }
        event.put("payload", payload);

        final String eventId = (String) event.get("eventId");
        final String json;
        try {
            json = objectMapper.writeValueAsString(event);
        } catch (Exception e) {
            throw new IllegalStateException("Failed to serialize domain event " + eventType, e);
        }

        // Durable row in the caller's transaction. If this throws, the business transaction rolls
        // back instead of reporting success with a lost event.
        outboxService.enqueue(eventId, eventType, json);

        Runnable publish = () -> outboxService.publish(eventId);
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    publish.run();
                }
            });
        } else {
            publish.run();
        }
    }

    private static boolean isUuid(String value) {
        if (value == null) {
            return false;
        }
        try {
            UUID.fromString(value);
            return true;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }
}
