package com.hmdp.service;

import com.hmdp.dto.RateLimitSnapshot;
import com.hmdp.dto.Result;
import com.hmdp.dto.SeckillPrecheckDTO;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.SeckillVoucher;
import com.hmdp.mapper.VoucherOrderMapper;
import com.hmdp.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.SetOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import java.time.LocalDateTime;
import java.time.ZoneOffset;

import static com.hmdp.utils.RedisConstants.SECKILL_BEGIN_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_END_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_ORDER_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_STOCK_KEY;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SeckillPrecheckServiceTest {

    @AfterEach
    void clearUser() {
        UserHolder.removeUser();
    }

    @Test
    void readsRedisStockWindowAndOrderMarkerWithoutMutatingThem() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mockValues(redis);
        SetOperations<String, String> sets = mockSets(redis);
        ISeckillVoucherService seckillService = mock(ISeckillVoucherService.class);
        VoucherOrderMapper orderMapper = mock(VoucherOrderMapper.class);
        SeckillRateLimiter rateLimiter = mock(SeckillRateLimiter.class);
        long now = System.currentTimeMillis();
        when(seckillService.getById(202L)).thenReturn(seckill(now));
        when(values.get(SECKILL_STOCK_KEY + 202L)).thenReturn("4");
        when(values.get(SECKILL_BEGIN_KEY + 202L)).thenReturn(String.valueOf(now - 1000));
        when(values.get(SECKILL_END_KEY + 202L)).thenReturn(String.valueOf(now + 1000));
        when(sets.isMember(SECKILL_ORDER_KEY + 202L, "2002")).thenReturn(true);
        when(rateLimiter.snapshot()).thenReturn(new RateLimitSnapshot(10, 7, 1000));
        UserHolder.saveUser(user());

        SeckillPrecheckService service = new SeckillPrecheckService(
                redis, seckillService, orderMapper, rateLimiter);

        Result result = service.precheck(202L);

        assertTrue(result.getSuccess());
        SeckillPrecheckDTO data = (SeckillPrecheckDTO) result.getData();
        assertEquals(4, data.getStock());
        assertTrue(data.getInWindow());
        assertTrue(data.getHasBought());
        assertEquals(7, data.getRateLimitRemainingPermits());
        assertEquals(10, data.getRateLimitPermitsPerSecond());
        assertTrue(data.getServerTime() > 0);
    }

    @Test
    void fallsBackToDatabaseWhenRedisWarmupKeysAreMissing() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mockValues(redis);
        SetOperations<String, String> sets = mockSets(redis);
        ISeckillVoucherService seckillService = mock(ISeckillVoucherService.class);
        VoucherOrderMapper orderMapper = mock(VoucherOrderMapper.class);
        SeckillRateLimiter rateLimiter = mock(SeckillRateLimiter.class);
        long now = System.currentTimeMillis();
        when(seckillService.getById(202L)).thenReturn(seckill(now));
        when(values.get(any(String.class))).thenReturn(null);
        when(sets.isMember(any(String.class), any(String.class))).thenReturn(null);
        when(orderMapper.selectCount(any())).thenReturn(1);
        when(rateLimiter.snapshot()).thenReturn(new RateLimitSnapshot(10, 10, 1000));
        UserHolder.saveUser(user());

        SeckillPrecheckService service = new SeckillPrecheckService(
                redis, seckillService, orderMapper, rateLimiter);

        Result result = service.precheck(202L);

        SeckillPrecheckDTO data = (SeckillPrecheckDTO) result.getData();
        assertEquals(5, data.getStock());
        assertTrue(data.getInWindow());
        assertTrue(data.getHasBought());
    }

    @Test
    void fallsBackToDatabaseWhenRedisOrderMarkerIsFalse() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mockValues(redis);
        SetOperations<String, String> sets = mockSets(redis);
        ISeckillVoucherService seckillService = mock(ISeckillVoucherService.class);
        VoucherOrderMapper orderMapper = mock(VoucherOrderMapper.class);
        SeckillRateLimiter rateLimiter = mock(SeckillRateLimiter.class);
        long now = System.currentTimeMillis();
        when(seckillService.getById(202L)).thenReturn(seckill(now));
        when(values.get(SECKILL_STOCK_KEY + 202L)).thenReturn("4");
        when(values.get(SECKILL_BEGIN_KEY + 202L)).thenReturn(String.valueOf(now - 1000));
        when(values.get(SECKILL_END_KEY + 202L)).thenReturn(String.valueOf(now + 1000));
        when(sets.isMember(SECKILL_ORDER_KEY + 202L, "2002")).thenReturn(false);
        when(orderMapper.selectCount(any())).thenReturn(1);
        when(rateLimiter.snapshot()).thenReturn(new RateLimitSnapshot(10, 7, 1000));
        UserHolder.saveUser(user());

        SeckillPrecheckService service = new SeckillPrecheckService(
                redis, seckillService, orderMapper, rateLimiter);

        SeckillPrecheckDTO data = (SeckillPrecheckDTO) service.precheck(202L).getData();

        assertTrue(data.getHasBought());
    }

    @Test
    void reportsAnOutOfWindowSeckill() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mockValues(redis);
        mockSets(redis);
        ISeckillVoucherService seckillService = mock(ISeckillVoucherService.class);
        VoucherOrderMapper orderMapper = mock(VoucherOrderMapper.class);
        SeckillRateLimiter rateLimiter = mock(SeckillRateLimiter.class);
        long now = System.currentTimeMillis();
        when(seckillService.getById(203L)).thenReturn(seckill(now, 203L));
        when(values.get(SECKILL_STOCK_KEY + 203L)).thenReturn("5");
        when(values.get(SECKILL_BEGIN_KEY + 203L)).thenReturn(String.valueOf(now + 60_000));
        when(values.get(SECKILL_END_KEY + 203L)).thenReturn(String.valueOf(now + 120_000));
        when(rateLimiter.snapshot()).thenReturn(new RateLimitSnapshot(10, 10, 1000));

        SeckillPrecheckService service = new SeckillPrecheckService(
                redis, seckillService, orderMapper, rateLimiter);

        Result result = service.precheck(203L);

        SeckillPrecheckDTO data = (SeckillPrecheckDTO) result.getData();
        assertFalse(data.getInWindow());
        assertFalse(data.getHasBought());
    }

    @Test
    void rejectsAnUnknownVoucher() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ISeckillVoucherService seckillService = mock(ISeckillVoucherService.class);
        SeckillPrecheckService service = new SeckillPrecheckService(
                redis,
                seckillService,
                mock(VoucherOrderMapper.class),
                mock(SeckillRateLimiter.class)
        );

        Result result = service.precheck(999L);

        assertFalse(result.getSuccess());
        assertEquals("秒杀配置不存在", result.getErrorMsg());
    }

    private static SeckillVoucher seckill(long now) {
        return seckill(now, 202L);
    }

    private static SeckillVoucher seckill(long now, long voucherId) {
        return new SeckillVoucher()
                .setVoucherId(voucherId)
                .setStock(5)
                .setBeginTime(LocalDateTime.ofInstant(
                        java.time.Instant.ofEpochMilli(now - 1000), ZoneOffset.UTC))
                .setEndTime(LocalDateTime.ofInstant(
                        java.time.Instant.ofEpochMilli(now + 60_000), ZoneOffset.UTC));
    }

    private static UserDTO user() {
        UserDTO user = new UserDTO();
        user.setId(2002L);
        user.setNickName("tester");
        user.setIcon("");
        return user;
    }

    @SuppressWarnings("unchecked")
    private static ValueOperations<String, String> mockValues(StringRedisTemplate redis) {
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        return values;
    }

    @SuppressWarnings("unchecked")
    private static SetOperations<String, String> mockSets(StringRedisTemplate redis) {
        SetOperations<String, String> sets = mock(SetOperations.class);
        when(redis.opsForSet()).thenReturn(sets);
        return sets;
    }
}
