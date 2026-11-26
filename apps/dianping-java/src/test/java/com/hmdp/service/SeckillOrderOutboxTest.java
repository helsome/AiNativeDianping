package com.hmdp.service;

import com.hmdp.rebbitmq.MQSender;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.data.redis.core.ZSetOperations;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.LinkedHashSet;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class SeckillOrderOutboxTest {

    private static final long ORDER_ID = 999L;
    private static final String MESSAGE = "{\"id\":999,\"voucherId\":202,\"userId\":2002}";

    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final ValueOperations<String, String> values = mockValueOperations();
    private final ZSetOperations<String, String> zSet = mockZSetOperations();
    private final MQSender mqSender = mock(MQSender.class);
    private final SeckillOrderOutbox outbox = new SeckillOrderOutbox(redis, mqSender);

    @Test
    void persistsBeforePublishingAndClearsOnlyAfterSuccess() {
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForZSet()).thenReturn(zSet);

        SeckillOrderOutbox.SendOutcome outcome = outbox.send(ORDER_ID, MESSAGE);

        assertEquals(SeckillOrderOutbox.SendOutcome.SENT, outcome);
        InOrder order = inOrder(values, zSet, mqSender, redis);
        order.verify(values).set(SeckillOrderOutbox.messageKey(ORDER_ID), MESSAGE);
        order.verify(zSet).add(eq(SeckillOrderOutbox.PENDING_KEY), eq(String.valueOf(ORDER_ID)), anyDouble());
        order.verify(mqSender).sendSeckillMessage(MESSAGE);
        order.verify(redis).delete(SeckillOrderOutbox.messageKey(ORDER_ID));
        order.verify(zSet).remove(SeckillOrderOutbox.PENDING_KEY, String.valueOf(ORDER_ID));
    }

    @Test
    void sendFailureRetainsTheRecordThenReplaySendsAndClearsIt() {
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForZSet()).thenReturn(zSet);
        doThrow(new IllegalStateException("rabbit down"))
                .doNothing()
                .when(mqSender).sendSeckillMessage(MESSAGE);

        SeckillOrderOutbox.SendOutcome outcome = outbox.send(ORDER_ID, MESSAGE);
        assertEquals(SeckillOrderOutbox.SendOutcome.RETAINED_FOR_RETRY, outcome);
        verify(redis, never()).delete(SeckillOrderOutbox.messageKey(ORDER_ID));
        verify(zSet, never()).remove(anyString(), anyString());

        when(zSet.range(SeckillOrderOutbox.PENDING_KEY, 0, 9L))
                .thenReturn(pendingSet(String.valueOf(ORDER_ID)));
        when(values.get(SeckillOrderOutbox.messageKey(ORDER_ID))).thenReturn(MESSAGE);

        assertEquals(1, outbox.replayPending(10));

        verify(mqSender, times(2)).sendSeckillMessage(MESSAGE);
        verify(redis).delete(SeckillOrderOutbox.messageKey(ORDER_ID));
        verify(zSet).remove(SeckillOrderOutbox.PENDING_KEY, String.valueOf(ORDER_ID));
    }

    @Test
    void replayUsesTheExactStoredMessageSoDuplicatesCarryTheSameOrderIdentity() {
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForZSet()).thenReturn(zSet);
        when(zSet.range(SeckillOrderOutbox.PENDING_KEY, 0, 9L))
                .thenReturn(pendingSet(String.valueOf(ORDER_ID)));
        when(values.get(SeckillOrderOutbox.messageKey(ORDER_ID))).thenReturn(MESSAGE);

        outbox.replayPending(10);
        outbox.replayPending(10);

        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(mqSender, times(2)).sendSeckillMessage(payload.capture());
        assertEquals(MESSAGE, payload.getAllValues().get(0));
        assertEquals(MESSAGE, payload.getAllValues().get(1));
    }

    @Test
    void replayDropsAStalePendingIndexWithoutAMessage() {
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForZSet()).thenReturn(zSet);
        when(zSet.range(SeckillOrderOutbox.PENDING_KEY, 0, 9L))
                .thenReturn(pendingSet(String.valueOf(ORDER_ID)));
        when(values.get(SeckillOrderOutbox.messageKey(ORDER_ID))).thenReturn(null);

        assertEquals(0, outbox.replayPending(10));

        verify(mqSender, never()).sendSeckillMessage(anyString());
        verify(zSet).remove(SeckillOrderOutbox.PENDING_KEY, String.valueOf(ORDER_ID));
    }

    @Test
    void persistFailureStillAttemptsTheSendAndReportsUntracked() {
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForZSet()).thenReturn(zSet);
        doThrow(new RedisConnectionFailureException("redis down"))
                .when(values).set(anyString(), anyString());

        SeckillOrderOutbox.SendOutcome outcome = outbox.send(ORDER_ID, MESSAGE);

        assertEquals(SeckillOrderOutbox.SendOutcome.SENT_UNTRACKED, outcome);
        verify(mqSender).sendSeckillMessage(MESSAGE);
    }

    @Test
    void persistAndSendFailureSurfacesAnExplicitUncertainState() {
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForZSet()).thenReturn(zSet);
        doThrow(new RedisConnectionFailureException("redis down"))
                .when(values).set(anyString(), anyString());
        doThrow(new IllegalStateException("rabbit down")).when(mqSender).sendSeckillMessage(MESSAGE);

        SeckillEffectUncertainException error = assertThrows(
                SeckillEffectUncertainException.class,
                () -> outbox.send(ORDER_ID, MESSAGE));

        assertEquals(ORDER_ID, error.getOrderId());
        assertTrue(error.getMessage().contains("不确定"));
    }

    @Test
    void aFailedPendingIndexCompensatesAndSurfacesUncertaintyWhenTheSendAlsoFails() {
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForZSet()).thenReturn(zSet);
        when(zSet.add(eq(SeckillOrderOutbox.PENDING_KEY), eq(String.valueOf(ORDER_ID)), anyDouble()))
                .thenThrow(new RedisConnectionFailureException("redis down"));
        doThrow(new IllegalStateException("rabbit down")).when(mqSender).sendSeckillMessage(MESSAGE);

        assertThrows(SeckillEffectUncertainException.class,
                () -> outbox.send(ORDER_ID, MESSAGE));

        verify(redis).delete(SeckillOrderOutbox.messageKey(ORDER_ID));
    }

    @Test
    void replayIsBoundedByTheConfiguredBatchSize() {
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForZSet()).thenReturn(zSet);
        when(zSet.range(SeckillOrderOutbox.PENDING_KEY, 0, 4L))
                .thenReturn(pendingSet(String.valueOf(ORDER_ID)));
        when(values.get(SeckillOrderOutbox.messageKey(ORDER_ID))).thenReturn(MESSAGE);
        ReflectionTestUtils.setField(outbox, "replayBatchSize", 5);

        outbox.replaySafely();

        verify(zSet).range(SeckillOrderOutbox.PENDING_KEY, 0, 4L);
    }

    private static Set<String> pendingSet(String orderId) {
        Set<String> pending = new LinkedHashSet<>();
        pending.add(orderId);
        return pending;
    }

    @SuppressWarnings("unchecked")
    private static ValueOperations<String, String> mockValueOperations() {
        return mock(ValueOperations.class);
    }

    @SuppressWarnings("unchecked")
    private static ZSetOperations<String, String> mockZSetOperations() {
        return mock(ZSetOperations.class);
    }
}
