package com.hmdp.config;

import com.hmdp.entity.SeckillVoucher;
import com.hmdp.entity.Voucher;
import com.hmdp.service.ISeckillVoucherService;
import com.hmdp.service.SeckillStockCache;
import com.hmdp.service.IVoucherService;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.data.redis.core.script.DefaultRedisScript;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.Collections;

import static com.hmdp.utils.RedisConstants.SECKILL_BEGIN_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_END_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_STOCK_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_REFUND_VERSION_KEY;
import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class SeckillCacheReconcilerTest {

    @Test
    void writesKeysForAnActiveSeckillVoucherWithoutResettingConsumedStock() {
        Fixture fixture = new Fixture();
        LocalDateTime begin = LocalDateTime.now(ZoneOffset.UTC).minusMinutes(5);
        LocalDateTime end = LocalDateTime.now(ZoneOffset.UTC).plusHours(1);
        when(fixture.voucherService.getById(202L)).thenReturn(new Voucher().setId(202L).setStatus(1));
        when(fixture.seckillService.list()).thenReturn(Collections.singletonList(
                new SeckillVoucher().setVoucherId(202L).setStock(5).setBeginTime(begin).setEndTime(end)));

        int reconciled = fixture.reconciler.reconcile();

        assertEquals(1, reconciled);
        verify(fixture.redis).execute(any(DefaultRedisScript.class),
                eq(Arrays.asList(SECKILL_STOCK_KEY + 202L, SECKILL_REFUND_VERSION_KEY + 202L)),
                eq("0"), eq("5"), eq("reconcile"));
        verify(fixture.values).set(
                SECKILL_BEGIN_KEY + 202L,
                String.valueOf(begin.toInstant(ZoneOffset.UTC).toEpochMilli()));
        verify(fixture.values).set(
                SECKILL_END_KEY + 202L,
                String.valueOf(end.toInstant(ZoneOffset.UTC).toEpochMilli()));
        verify(fixture.redis, never()).delete(anyCollection());
    }

    @Test
    void deletesKeysForAnOffShelfVoucher() {
        Fixture fixture = new Fixture();
        when(fixture.voucherService.getById(202L)).thenReturn(new Voucher().setId(202L).setStatus(2));
        when(fixture.seckillService.list()).thenReturn(Collections.singletonList(
                activeRow(202L)));

        fixture.reconciler.reconcile();

        verify(fixture.redis).delete(Arrays.asList(
                SECKILL_STOCK_KEY + 202L,
                SECKILL_REFUND_VERSION_KEY + 202L,
                SECKILL_BEGIN_KEY + 202L,
                SECKILL_END_KEY + 202L
        ));
        verify(fixture.values, never()).set(anyString(), anyString());
    }

    @Test
    void deletesKeysForAnExpiredVoucher() {
        Fixture fixture = new Fixture();
        when(fixture.voucherService.getById(202L)).thenReturn(new Voucher().setId(202L).setStatus(1));
        when(fixture.seckillService.list()).thenReturn(Collections.singletonList(
                new SeckillVoucher()
                        .setVoucherId(202L)
                        .setStock(5)
                        .setBeginTime(LocalDateTime.now(ZoneOffset.UTC).minusHours(2))
                        .setEndTime(LocalDateTime.now(ZoneOffset.UTC).minusHours(1))));

        fixture.reconciler.reconcile();

        verify(fixture.redis).delete(anyCollection());
    }

    @Test
    void retriesOnTheNextPassAfterAPostCommitRedisFailure() {
        Fixture fixture = new Fixture();
        when(fixture.voucherService.getById(202L)).thenReturn(new Voucher().setId(202L).setStatus(2));
        when(fixture.seckillService.list()).thenReturn(Collections.singletonList(activeRow(202L)));
        doThrow(new RedisConnectionFailureException("redis down"))
                .doReturn(1L)
                .when(fixture.redis).delete(anyCollection());

        assertDoesNotThrow(fixture.reconciler::reconcile);
        assertDoesNotThrow(fixture.reconciler::reconcile);

        verify(fixture.redis, times(2)).delete(anyCollection());
    }

    @Test
    void oneVoucherFailureDoesNotStopTheNextVoucher() {
        Fixture fixture = new Fixture();
        when(fixture.voucherService.getById(202L)).thenReturn(new Voucher().setId(202L).setStatus(2));
        when(fixture.voucherService.getById(203L)).thenReturn(new Voucher().setId(203L).setStatus(2));
        when(fixture.seckillService.list()).thenReturn(Arrays.asList(
                activeRow(202L), activeRow(203L)));
        doThrow(new RedisConnectionFailureException("redis down"))
                .doReturn(1L)
                .when(fixture.redis).delete(Arrays.asList(
                        SECKILL_STOCK_KEY + 202L,
                        SECKILL_REFUND_VERSION_KEY + 202L,
                        SECKILL_BEGIN_KEY + 202L,
                        SECKILL_END_KEY + 202L));

        assertDoesNotThrow(fixture.reconciler::reconcile);

        verify(fixture.redis).delete(Arrays.asList(
                SECKILL_STOCK_KEY + 203L,
                SECKILL_REFUND_VERSION_KEY + 203L,
                SECKILL_BEGIN_KEY + 203L,
                SECKILL_END_KEY + 203L
        ));
    }

    private static SeckillVoucher activeRow(long voucherId) {
        return new SeckillVoucher()
                .setVoucherId(voucherId)
                .setStock(5)
                .setBeginTime(LocalDateTime.now(ZoneOffset.UTC).minusMinutes(5))
                .setEndTime(LocalDateTime.now(ZoneOffset.UTC).plusHours(1));
    }

    private static final class Fixture {
        private final ISeckillVoucherService seckillService = mock(ISeckillVoucherService.class);
        private final IVoucherService voucherService = mock(IVoucherService.class);
        private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
        private final ValueOperations<String, String> values = mockValueOperations();
        private final SeckillCacheReconciler reconciler;

        private Fixture() {
            when(redis.opsForValue()).thenReturn(values);
            reconciler = new SeckillCacheReconciler(seckillService, voucherService, redis, new SeckillStockCache(redis));
        }
    }

    @SuppressWarnings("unchecked")
    private static ValueOperations<String, String> mockValueOperations() {
        return mock(ValueOperations.class);
    }
}
