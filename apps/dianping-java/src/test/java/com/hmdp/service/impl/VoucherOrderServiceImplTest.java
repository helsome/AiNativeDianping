package com.hmdp.service.impl;

import com.alibaba.fastjson.JSON;
import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.internal.RequestIdFilter;
import com.hmdp.mapper.VoucherOrderMapper;
import com.hmdp.service.SeckillEffectUncertainException;
import com.hmdp.service.SeckillIdempotencyService;
import com.hmdp.service.SeckillOrderOutbox;
import com.hmdp.service.SeckillRateLimiter;
import com.hmdp.utils.RedisIdWorker;
import com.hmdp.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.slf4j.MDC;
import org.springframework.data.redis.core.SetOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.Collections;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

import static com.hmdp.utils.RedisConstants.SECKILL_ORDER_KEY;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class VoucherOrderServiceImplTest {

    @AfterEach
    void clearUser() {
        UserHolder.removeUser();
        MDC.clear();
    }

    @Test
    void repeatedIdempotencyKeyReturnsTheOriginalOrderWithoutASecondSend() {
        Fixture fixture = new Fixture();
        when(fixture.idempotencyService.findOrder(202L, 2002L, "key-1")).thenReturn(null, "999");
        when(fixture.idempotencyService.reserve(202L, 2002L, "key-1")).thenReturn(true);
        doReturn(0L).when(fixture.redis).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        when(fixture.redisIdWorker.nextId("order")).thenReturn(999L);

        Result first = fixture.service.seckillVoucher(202L, "key-1");
        Result second = fixture.service.seckillVoucher(202L, "key-1");

        assertTrue(first.getSuccess());
        assertEquals("999", first.getData());
        assertTrue(second.getSuccess());
        assertEquals("999", second.getData());
        verify(fixture.outbox, times(1)).send(eq(999L), anyString());
        verify(fixture.idempotencyService).complete(202L, 2002L, "key-1", 999L);
    }

    @Test
    void failedEligibilityReleasesTheIdempotencyReservation() {
        Fixture fixture = new Fixture();
        when(fixture.idempotencyService.findOrder(202L, 2002L, "key-1")).thenReturn(null);
        when(fixture.idempotencyService.reserve(202L, 2002L, "key-1")).thenReturn(true);
        doReturn(1L).when(fixture.redis).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());

        Result result = fixture.service.seckillVoucher(202L, "key-1");

        assertFalse(result.getSuccess());
        assertEquals("库存不足", result.getErrorMsg());
        verify(fixture.idempotencyService).release(202L, 2002L, "key-1");
        verify(fixture.outbox, never()).send(anyLong(), anyString());
    }

    @Test
    void withoutAnIdempotencyKeyTheOriginalPathIsUnchanged() {
        Fixture fixture = new Fixture();
        doReturn(0L).when(fixture.redis).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        when(fixture.redisIdWorker.nextId("order")).thenReturn(1000L);

        Result result = fixture.service.seckillVoucher(202L);

        assertTrue(result.getSuccess());
        assertEquals("1000", result.getData());
        verifyNoInteractions(fixture.idempotencyService);
    }

    @Test
    void rejectsAConcurrentPendingIdempotencyKey() {
        Fixture fixture = new Fixture();
        ReflectionTestUtils.setField(fixture.service, "idempotencyWaitMillis", 0L);
        when(fixture.idempotencyService.findOrder(202L, 2002L, "key-1")).thenReturn(null);
        when(fixture.idempotencyService.reserve(202L, 2002L, "key-1")).thenReturn(false);

        Result result = fixture.service.seckillVoucher(202L, "key-1");

        assertFalse(result.getSuccess());
        assertTrue(result.getErrorMsg().contains("正在处理中"));
        verify(fixture.outbox, never()).send(anyLong(), anyString());
    }

    @Test
    void waitsBrieflyForAConcurrentRequestToPublishItsOrder() {
        Fixture fixture = new Fixture();
        ReflectionTestUtils.setField(fixture.service, "idempotencyWaitMillis", 500L);
        when(fixture.idempotencyService.findOrder(202L, 2002L, "key-1"))
                .thenReturn(null, null, "999");
        when(fixture.idempotencyService.reserve(202L, 2002L, "key-1")).thenReturn(false);

        Result result = fixture.service.seckillVoucher(202L, "key-1");

        assertTrue(result.getSuccess());
        assertEquals("999", result.getData());
        verify(fixture.outbox, never()).send(anyLong(), anyString());
    }

    @Test
    void rateLimitedRequestsFailBeforeRedisEligibility() {
        Fixture fixture = new Fixture();
        when(fixture.rateLimiter.tryAcquire(anyLong(), any(TimeUnit.class))).thenReturn(false);

        Result result = fixture.service.seckillVoucher(202L);

        assertFalse(result.getSuccess());
        assertEquals("目前网络正忙，请重试", result.getErrorMsg());
        verify(fixture.redis, never()).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
    }

    @Test
    void queriesOnlyTheCurrentUsersOrder() {
        Fixture fixture = new Fixture();
        com.hmdp.entity.VoucherOrder order = new com.hmdp.entity.VoucherOrder()
                .setId(999L)
                .setUserId(2002L)
                .setVoucherId(202L);
        VoucherOrderServiceImpl service = org.mockito.Mockito.spy(fixture.service);
        doReturn(order).when(service).getById(999L);

        Result result = service.queryOrder(999L);

        assertTrue(result.getSuccess());
        assertEquals(order, result.getData());
    }

    @Test
    void hidesAnotherUsersOrder() {
        Fixture fixture = new Fixture();
        com.hmdp.entity.VoucherOrder order = new com.hmdp.entity.VoucherOrder()
                .setId(999L)
                .setUserId(3003L)
                .setVoucherId(202L);
        VoucherOrderServiceImpl service = org.mockito.Mockito.spy(fixture.service);
        doReturn(order).when(service).getById(999L);

        Result result = service.queryOrder(999L);

        assertFalse(result.getSuccess());
        assertEquals("订单不存在", result.getErrorMsg());
    }

    @Test
    void rejectsOversizedIdempotencyKeys() {
        Fixture fixture = new Fixture();

        Result result = fixture.service.seckillVoucher(202L, repeat('a', 129));

        assertFalse(result.getSuccess());
        assertTrue(result.getErrorMsg().contains("128"));
        verify(fixture.redis, never()).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
    }

    @Test
    void recoversAnOrderFromMysqlWhenTheRedisMarkerWasLost() {
        Fixture fixture = new Fixture();
        when(fixture.sets.isMember(SECKILL_ORDER_KEY + 202L, "2002")).thenReturn(false);
        VoucherOrder existing = new VoucherOrder()
                .setId(888L)
                .setUserId(2002L)
                .setVoucherId(202L);
        when(fixture.mapper.selectList(any())).thenReturn(Collections.singletonList(existing));

        Result result = fixture.service.seckillVoucher(202L, "key-1");

        assertTrue(result.getSuccess());
        assertEquals("888", result.getData());
        verify(fixture.sets).add(SECKILL_ORDER_KEY + 202L, "2002");
        verify(fixture.idempotencyService).complete(202L, 2002L, "key-1", 888L);
        verify(fixture.idempotencyService, never()).reserve(202L, 2002L, "key-1");
        verify(fixture.redis, never()).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        verify(fixture.outbox, never()).send(anyLong(), anyString());
    }

    @Test
    void keepsDuplicateOrderFailureWhenTheMarkerIsLostWithoutAnIdempotencyKey() {
        Fixture fixture = new Fixture();
        when(fixture.sets.isMember(SECKILL_ORDER_KEY + 202L, "2002")).thenReturn(false);
        VoucherOrder existing = new VoucherOrder()
                .setId(888L)
                .setUserId(2002L)
                .setVoucherId(202L);
        when(fixture.mapper.selectList(any())).thenReturn(Collections.singletonList(existing));

        Result result = fixture.service.seckillVoucher(202L);

        assertFalse(result.getSuccess());
        assertEquals("该用户重复下单", result.getErrorMsg());
        verify(fixture.sets).add(SECKILL_ORDER_KEY + 202L, "2002");
        verify(fixture.redis, never()).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        verify(fixture.outbox, never()).send(anyLong(), anyString());
    }

    @Test
    void skipsTheMysqlRecoveryQueryWhenTheRedisMarkerExists() {
        Fixture fixture = new Fixture();
        doReturn(0L).when(fixture.redis).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        when(fixture.redisIdWorker.nextId("order")).thenReturn(1002L);

        fixture.service.seckillVoucher(202L);

        verify(fixture.mapper, never()).selectList(any());
    }

    @Test
    void carriesTheHttpRequestIdIntoTheSeckillMessage() {
        Fixture fixture = new Fixture();
        String requestId = UUID.randomUUID().toString();
        MDC.put(RequestIdFilter.MDC_KEY, requestId);
        doReturn(0L).when(fixture.redis).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        when(fixture.redisIdWorker.nextId("order")).thenReturn(1001L);

        fixture.service.seckillVoucher(202L);

        ArgumentCaptor<String> captor = ArgumentCaptor.forClass(String.class);
        verify(fixture.outbox).send(eq(1001L), captor.capture());
        assertEquals(requestId, JSON.parseObject(captor.getValue()).getString("requestId"));
    }

    @Test
    void recoversTheOrderWhenTheIdempotencyResultExpiredButTheMarkerRemains() {
        Fixture fixture = new Fixture();
        when(fixture.sets.isMember(SECKILL_ORDER_KEY + 202L, "2002")).thenReturn(true);
        when(fixture.idempotencyService.findOrder(202L, 2002L, "key-1")).thenReturn(null);
        VoucherOrder existing = new VoucherOrder()
                .setId(888L)
                .setUserId(2002L)
                .setVoucherId(202L);
        when(fixture.mapper.selectList(any())).thenReturn(Collections.singletonList(existing));

        Result result = fixture.service.seckillVoucher(202L, "key-1");

        assertTrue(result.getSuccess());
        assertEquals("888", result.getData());
        verify(fixture.idempotencyService).complete(202L, 2002L, "key-1", 888L);
        verify(fixture.idempotencyService, never()).reserve(202L, 2002L, "key-1");
        verify(fixture.idempotencyService, never()).release(202L, 2002L, "key-1");
        verify(fixture.redis, never()).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        verify(fixture.outbox, never()).send(anyLong(), anyString());
    }

    @Test
    void keepsTheIdempotencyKeyWhenTheOutboxCannotPersistAndTheSendFails() {
        Fixture fixture = new Fixture();
        when(fixture.idempotencyService.findOrder(202L, 2002L, "key-1")).thenReturn(null);
        when(fixture.idempotencyService.reserve(202L, 2002L, "key-1")).thenReturn(true);
        doReturn(0L).when(fixture.redis).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        when(fixture.redisIdWorker.nextId("order")).thenReturn(999L);
        when(fixture.outbox.send(eq(999L), anyString())).thenThrow(
                new SeckillEffectUncertainException(999L, "下单消息状态不确定", new RuntimeException("mq down")));

        Result result = fixture.service.seckillVoucher(202L, "key-1");

        assertFalse(result.getSuccess());
        assertEquals("999", result.getData());
        assertTrue(result.getErrorMsg().contains("不确定"));
        verify(fixture.idempotencyService, never()).release(202L, 2002L, "key-1");
        // The key stays mapped to the order id so retries cannot create a second order.
        verify(fixture.idempotencyService).complete(202L, 2002L, "key-1", 999L);
    }

    @Test
    void reportsSuccessWhenTheOutboxRetainsTheMessageForRetry() {
        Fixture fixture = new Fixture();
        when(fixture.idempotencyService.findOrder(202L, 2002L, "key-1")).thenReturn(null);
        when(fixture.idempotencyService.reserve(202L, 2002L, "key-1")).thenReturn(true);
        doReturn(0L).when(fixture.redis).execute(
                any(RedisScript.class), anyList(), anyString(), anyString(), anyString());
        when(fixture.redisIdWorker.nextId("order")).thenReturn(999L);
        when(fixture.outbox.send(eq(999L), anyString()))
                .thenReturn(SeckillOrderOutbox.SendOutcome.RETAINED_FOR_RETRY);

        Result result = fixture.service.seckillVoucher(202L, "key-1");

        assertTrue(result.getSuccess());
        assertEquals("999", result.getData());
        verify(fixture.idempotencyService).complete(202L, 2002L, "key-1", 999L);
        verify(fixture.idempotencyService, never()).release(202L, 2002L, "key-1");
    }

    private static String repeat(char value, int count) {
        StringBuilder builder = new StringBuilder(count);
        for (int i = 0; i < count; i++) {
            builder.append(value);
        }
        return builder.toString();
    }

    private static final class Fixture {
        private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
        private final RedisIdWorker redisIdWorker = mock(RedisIdWorker.class);
        private final SeckillOrderOutbox outbox = mock(SeckillOrderOutbox.class);
        private final SeckillRateLimiter rateLimiter = mock(SeckillRateLimiter.class);
        private final SeckillIdempotencyService idempotencyService = mock(SeckillIdempotencyService.class);
        private final VoucherOrderMapper mapper = mock(VoucherOrderMapper.class);
        private final SetOperations<String, String> sets = mockSetOperations();
        private final VoucherOrderServiceImpl service = new VoucherOrderServiceImpl();

        private Fixture() {
            when(rateLimiter.tryAcquire(anyLong(), any(TimeUnit.class))).thenReturn(true);
            when(sets.isMember(anyString(), anyString())).thenReturn(true);
            when(mapper.selectList(any())).thenReturn(Collections.emptyList());
            when(outbox.send(anyLong(), anyString())).thenReturn(SeckillOrderOutbox.SendOutcome.SENT);
            ReflectionTestUtils.setField(service, "redisIdWorker", redisIdWorker);
            ReflectionTestUtils.setField(service, "seckillOrderOutbox", outbox);
            ReflectionTestUtils.setField(service, "rateLimiter", rateLimiter);
            ReflectionTestUtils.setField(service, "idempotencyService", idempotencyService);
            ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
            ReflectionTestUtils.setField(service, "baseMapper", mapper);
            when(redis.opsForSet()).thenReturn(sets);
            UserDTO user = new UserDTO();
            user.setId(2002L);
            user.setNickName("tester");
            user.setIcon("");
            UserHolder.saveUser(user);
        }
    }

    @SuppressWarnings("unchecked")
    private static SetOperations<String, String> mockSetOperations() {
        return mock(SetOperations.class);
    }
}
