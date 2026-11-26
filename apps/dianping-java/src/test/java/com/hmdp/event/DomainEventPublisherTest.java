package com.hmdp.event;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.hmdp.entity.Blog;
import com.hmdp.entity.BlogComments;
import com.hmdp.entity.Shop;
import com.hmdp.entity.Voucher;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.internal.RequestIdFilter;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.slf4j.MDC;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

class DomainEventPublisherTest {

    private final DomainEventOutboxService outbox = mock(DomainEventOutboxService.class);
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final DomainEventPublisher publisher = new DomainEventPublisher(outbox, objectMapper);

    @AfterEach
    void cleanUp() {
        MDC.clear();
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void enqueuesTheStandardBlogCreatedEnvelope() throws Exception {
        publisher.blogCreated(new Blog().setId(4L).setUserId(2L).setShopId(1L));

        JsonNode event = captureEvent(DomainEventPublisher.BLOG_CREATED);
        assertEquals(1, event.get("schemaVersion").asInt());
        assertEquals("blog.created", event.get("eventType").asText());
        assertEquals("blog", event.get("aggregateType").asText());
        assertEquals("4", event.get("aggregateId").asText());
        assertTrue(event.get("occurredAt").asText().endsWith("Z"));
        assertEquals("4", event.get("payload").get("blogId").asText());
        assertEquals("2", event.get("payload").get("userId").asText());
        assertEquals("1", event.get("payload").get("shopId").asText());
        assertTrue(event.get("eventId").asText().matches(
                "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"));
    }

    @Test
    void enqueuesCommentShopVoucherAndOrderPayloads() throws Exception {
        publisher.commentCreated(new BlogComments().setId(10L).setBlogId(4L).setUserId(2L));
        JsonNode comment = captureEvent(DomainEventPublisher.COMMENT_CREATED);
        assertEquals("blog_comment", comment.get("aggregateType").asText());
        assertEquals("10", comment.get("payload").get("commentId").asText());

        publisher.shopUpdated(new Shop().setId(1L));
        JsonNode shop = captureEvent(DomainEventPublisher.SHOP_UPDATED);
        assertEquals("1", shop.get("payload").get("shopId").asText());

        publisher.voucherChanged(new Voucher().setId(202L).setShopId(1L), "seckill_configured");
        JsonNode voucher = captureEvent(DomainEventPublisher.VOUCHER_CHANGED);
        assertEquals("seckill_configured", voucher.get("payload").get("changeType").asText());

        publisher.orderCreated(new VoucherOrder().setId(999L).setVoucherId(202L).setUserId(2002L));
        JsonNode order = captureEvent(DomainEventPublisher.ORDER_CREATED);
        assertEquals("voucher_order", order.get("aggregateType").asText());
        assertEquals("999", order.get("payload").get("orderId").asText());
    }

    @Test
    void writesTheOutboxRowInTheTransactionAndPublishesOnlyAfterCommit() throws Exception {
        TransactionSynchronizationManager.initSynchronization();

        publisher.shopUpdated(new Shop().setId(1L));

        ArgumentCaptor<String> eventId = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
        verify(outbox).enqueue(eventId.capture(), eq(DomainEventPublisher.SHOP_UPDATED), json.capture());
        verify(outbox, never()).publish(anyString());

        List<TransactionSynchronization> synchronizations =
                TransactionSynchronizationManager.getSynchronizations();
        assertEquals(1, synchronizations.size());
        synchronizations.forEach(TransactionSynchronization::afterCommit);

        String storedEventId = objectMapper.readTree(json.getValue()).get("eventId").asText();
        assertEquals(storedEventId, eventId.getValue());
        verify(outbox).publish(storedEventId);
    }

    @Test
    void includesRequestIdOnlyWhenItIsAUuid() throws Exception {
        String requestId = UUID.randomUUID().toString();
        MDC.put(RequestIdFilter.MDC_KEY, requestId);

        publisher.shopUpdated(new Shop().setId(1L));
        JsonNode withUuid = captureEvent(DomainEventPublisher.SHOP_UPDATED, 1);
        assertEquals(requestId, withUuid.get("requestId").asText());

        MDC.put(RequestIdFilter.MDC_KEY, "req-1");
        publisher.shopUpdated(new Shop().setId(2L));
        JsonNode withoutUuid = captureEvent(DomainEventPublisher.SHOP_UPDATED, 2);
        assertFalse(withoutUuid.has("requestId"));
    }

    @Test
    void usesTheExplicitOrderRequestIdWithoutConsumerMdcLeakage() throws Exception {
        String explicitRequestId = UUID.randomUUID().toString();
        MDC.put(RequestIdFilter.MDC_KEY, UUID.randomUUID().toString());

        publisher.orderCreated(new VoucherOrder()
                .setId(999L)
                .setVoucherId(202L)
                .setUserId(2002L)
                .setRequestId(explicitRequestId));

        JsonNode event = captureEvent(DomainEventPublisher.ORDER_CREATED);
        assertEquals(explicitRequestId, event.get("requestId").asText());
    }

    @Test
    void doesNotAttachConsumerMdcToOrderCreatedWithoutAnExplicitId() throws Exception {
        MDC.put(RequestIdFilter.MDC_KEY, UUID.randomUUID().toString());

        publisher.orderCreated(new VoucherOrder()
                .setId(999L)
                .setVoucherId(202L)
                .setUserId(2002L));

        JsonNode event = captureEvent(DomainEventPublisher.ORDER_CREATED);
        assertFalse(event.has("requestId"));
    }

    @Test
    void propagatesOutboxInsertFailuresSoTheBusinessTransactionRollsBack() {
        doThrow(new IllegalStateException("mysql down"))
                .when(outbox).enqueue(anyString(), anyString(), anyString());

        assertThrows(
                IllegalStateException.class,
                () -> publisher.shopUpdated(new Shop().setId(1L)));
        verify(outbox, never()).publish(anyString());
    }

    private JsonNode captureEvent(String routingKey) throws Exception {
        return captureEvent(routingKey, 1);
    }

    private JsonNode captureEvent(String routingKey, int occurrence) throws Exception {
        ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
        verify(outbox, times(occurrence)).enqueue(
                org.mockito.ArgumentMatchers.anyString(),
                eq(routingKey),
                json.capture());
        return objectMapper.readTree(json.getAllValues().get(occurrence - 1));
    }
}
