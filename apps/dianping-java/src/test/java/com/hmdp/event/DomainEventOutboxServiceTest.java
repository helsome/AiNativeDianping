package com.hmdp.event;

import com.hmdp.config.RabbitMQTopicConfig;
import com.hmdp.entity.DomainEventOutbox;
import com.hmdp.mapper.DomainEventOutboxMapper;
import com.hmdp.rebbitmq.ConfirmedRabbitPublisher;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.amqp.AmqpException;
import org.springframework.amqp.core.MessagePostProcessor;

import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class DomainEventOutboxServiceTest {

    private static final String EVENT_ID = "45e7e865-ec3b-4801-bbf6-8f2c795d6043";
    private static final String ROUTING_KEY = DomainEventPublisher.BLOG_CREATED;
    private static final String PAYLOAD = "{\"eventId\":\"" + EVENT_ID + "\"}";

    private final DomainEventOutboxMapper mapper = mock(DomainEventOutboxMapper.class);
    private final ConfirmedRabbitPublisher publisher = mock(ConfirmedRabbitPublisher.class);
    private final DomainEventOutboxService service =
            new DomainEventOutboxService(mapper, publisher);

    @Test
    void enqueueStoresAPendingRow() {
        when(mapper.insert(any(DomainEventOutbox.class))).thenReturn(1);

        service.enqueue(EVENT_ID, ROUTING_KEY, PAYLOAD);

        ArgumentCaptor<DomainEventOutbox> row = ArgumentCaptor.forClass(DomainEventOutbox.class);
        verify(mapper).insert(row.capture());
        assertEquals(EVENT_ID, row.getValue().getEventId());
        assertEquals(ROUTING_KEY, row.getValue().getRoutingKey());
        assertEquals(PAYLOAD, row.getValue().getPayloadJson());
        assertEquals(DomainEventOutboxService.STATUS_PENDING, row.getValue().getStatus());
        assertNotNull(row.getValue().getNextAttemptAt());
        assertEquals(0, row.getValue().getNextAttemptAt().getNano());
    }

    @Test
    void enqueueFailsLoudlyWhenTheRowIsNotWritten() {
        when(mapper.insert(any(DomainEventOutbox.class))).thenReturn(0);

        assertThrows(IllegalStateException.class,
                () -> service.enqueue(EVENT_ID, ROUTING_KEY, PAYLOAD));
    }

    @Test
    void publishClaimsSendsAndClearsTheRow() {
        stubClaimedRow();

        assertTrue(service.publish(EVENT_ID));

        verify(publisher).send(
                eq(RabbitMQTopicConfig.DOMAIN_EVENT_EXCHANGE),
                eq(ROUTING_KEY),
                eq(PAYLOAD),
                any(MessagePostProcessor.class)
        );
        verify(mapper).deleteById(EVENT_ID);
    }

    @Test
    void publishKeepsTheRowForRetryWhenTheSendFails() {
        stubClaimedRow();
        doThrow(new AmqpException("rabbit down")).when(publisher).send(
                anyString(), anyString(), anyString(), any(MessagePostProcessor.class));

        assertFalse(service.publish(EVENT_ID));

        ArgumentCaptor<LocalDateTime> nextAttempt = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(mapper).markFailed(eq(EVENT_ID), nextAttempt.capture(), anyString());
        assertTrue(nextAttempt.getValue().isAfter(LocalDateTime.now().minusSeconds(1)));
        assertEquals(0, nextAttempt.getValue().getNano());
        verify(mapper, never()).deleteById(anyString());
    }

    @Test
    void publishSkipsRowsAnotherPublisherAlreadyClaimed() {
        when(mapper.claim(EVENT_ID)).thenReturn(0);

        assertFalse(service.publish(EVENT_ID));

        verify(mapper, never()).selectById(anyString());
        verify(publisher, never()).send(
                anyString(), anyString(), anyString(), any(MessagePostProcessor.class));
    }

    @Test
    void retryReusesTheSameEventIdAndPayload() {
        DomainEventOutbox row = claimedRow();
        when(mapper.claim(EVENT_ID)).thenReturn(1, 1);
        when(mapper.selectById(EVENT_ID)).thenReturn(row);
        doThrow(new AmqpException("rabbit down"))
                .doNothing()
                .when(publisher).send(
                        anyString(), anyString(), anyString(), any(MessagePostProcessor.class));

        assertFalse(service.publish(EVENT_ID));
        assertTrue(service.publish(EVENT_ID));

        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(publisher, times(2)).send(
                eq(RabbitMQTopicConfig.DOMAIN_EVENT_EXCHANGE),
                eq(ROUTING_KEY),
                payload.capture(),
                any(MessagePostProcessor.class)
        );
        assertEquals(Arrays.asList(PAYLOAD, PAYLOAD), payload.getAllValues());
        verify(mapper).deleteById(EVENT_ID);
    }

    @Test
    void publishPendingProcessesTheBoundedBatch() {
        DomainEventOutbox first = claimedRow().setEventId("e1");
        DomainEventOutbox second = claimedRow().setEventId("e2");
        when(mapper.findPublishable(5)).thenReturn(Arrays.asList(first, second));
        when(mapper.claim("e1")).thenReturn(1);
        when(mapper.claim("e2")).thenReturn(1);
        when(mapper.selectById("e1")).thenReturn(first);
        when(mapper.selectById("e2")).thenReturn(second);
        when(mapper.deleteById(anyString())).thenReturn(1);

        int published = service.publishPending(5);

        assertEquals(2, published);
        verify(mapper).findPublishable(5);
        verify(publisher, times(2)).send(
                anyString(), anyString(), anyString(), any(MessagePostProcessor.class));
    }

    @Test
    void publishPendingIsEmptyWhenNothingIsDue() {
        when(mapper.findPublishable(anyInt())).thenReturn(Collections.<DomainEventOutbox>emptyList());

        assertEquals(0, service.publishPending(10));
    }

    @Test
    void clearFailureStillReportsTheSendAsSuccessful() {
        stubClaimedRow();
        when(mapper.deleteById(EVENT_ID)).thenThrow(new IllegalStateException("db down"));

        assertTrue(service.publish(EVENT_ID));
    }

    @Test
    void oneBrokenRowDoesNotStopLaterRowsInTheBatch() {
        List<DomainEventOutbox> rows = Arrays.asList(claimedRow().setEventId("e1"), claimedRow().setEventId("e2"));
        when(mapper.findPublishable(10)).thenReturn(rows);
        when(mapper.claim("e1")).thenReturn(1);
        when(mapper.claim("e2")).thenReturn(1);
        when(mapper.selectById("e1")).thenThrow(new IllegalStateException("row unreadable"));
        when(mapper.selectById("e2")).thenReturn(rows.get(1));
        when(mapper.deleteById("e2")).thenReturn(1);

        assertEquals(1, service.publishPending(10));

        verify(publisher).send(
                anyString(), anyString(), anyString(), any(MessagePostProcessor.class));
    }

    private void stubClaimedRow() {
        when(mapper.claim(EVENT_ID)).thenReturn(1);
        when(mapper.selectById(EVENT_ID)).thenReturn(claimedRow());
        when(mapper.deleteById(EVENT_ID)).thenReturn(1);
    }

    private static DomainEventOutbox claimedRow() {
        return new DomainEventOutbox()
                .setEventId(EVENT_ID)
                .setRoutingKey(ROUTING_KEY)
                .setPayloadJson(PAYLOAD)
                .setStatus(DomainEventOutboxService.STATUS_SENDING)
                .setAttempts(1);
    }
}
