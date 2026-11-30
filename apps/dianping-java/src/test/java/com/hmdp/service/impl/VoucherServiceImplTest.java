package com.hmdp.service.impl;

import com.hmdp.dto.Result;
import com.hmdp.entity.SeckillVoucher;
import com.hmdp.entity.Voucher;
import com.hmdp.event.DomainEventOutboxService;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.mapper.VoucherMapper;
import com.hmdp.mapper.SeckillVoucherMapper;
import com.hmdp.service.ISeckillVoucherService;
import com.hmdp.service.SeckillStockCache;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Arrays;

import static com.hmdp.utils.RedisConstants.SECKILL_BEGIN_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_END_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_STOCK_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_REFUND_VERSION_KEY;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class VoucherServiceImplTest {

    @AfterEach
    void clearSynchronization() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void addVoucherPublishesCreatedAfterSaving() {
        Fixture fixture = new Fixture();
        Voucher voucher = voucher();
        when(fixture.mapper.insert(any(Voucher.class))).thenAnswer(invocation -> {
            Voucher saved = invocation.getArgument(0);
            saved.setId(9L);
            return 1;
        });

        fixture.service.addVoucher(voucher);

        verify(fixture.publisher).voucherChanged(voucher, "created");
    }

    @Test
    void addVoucherRejectsMissingShopIdBeforeWriting() {
        Fixture fixture = new Fixture();
        Voucher voucher = voucher().setShopId(null);

        Result result = fixture.service.addVoucher(voucher);

        assertFalse(result.getSuccess());
        assertEquals("店铺id不能为空", result.getErrorMsg());
        verify(fixture.mapper, never()).insert(any(Voucher.class));
        verify(fixture.publisher, never()).voucherChanged(any(Voucher.class), anyString());
    }

    @Test
    void addSeckillVoucherPublishesAndCachesAfterWriting() {
        Fixture fixture = new Fixture();
        Voucher voucher = seckillVoucher();
        when(fixture.mapper.insert(any(Voucher.class))).thenAnswer(invocation -> {
            Voucher saved = invocation.getArgument(0);
            saved.setId(202L);
            return 1;
        });
        when(fixture.seckillVoucherService.save(any(SeckillVoucher.class))).thenReturn(true);

        Result result = fixture.service.addSeckillVoucher(voucher);

        assertTrue(result.getSuccess());
        assertEquals("202", result.getData());
        verify(fixture.publisher).voucherChanged(voucher, "seckill_configured");
        verifyCache(fixture, 202L, 5, voucher.getBeginTime(), voucher.getEndTime(), "reconcile");
    }

    @Test
    void addSeckillVoucherDefersCacheWritesUntilCommit() {
        Fixture fixture = new Fixture();
        Voucher voucher = seckillVoucher();
        when(fixture.mapper.insert(any(Voucher.class))).thenAnswer(invocation -> {
            Voucher saved = invocation.getArgument(0);
            saved.setId(202L);
            return 1;
        });
        when(fixture.seckillVoucherService.save(any(SeckillVoucher.class))).thenReturn(true);
        TransactionSynchronizationManager.initSynchronization();

        fixture.service.addSeckillVoucher(voucher);

        verify(fixture.values, never()).set(anyString(), anyString());
        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
        verifyCache(fixture, 202L, 5, voucher.getBeginTime(), voucher.getEndTime(), "reconcile");
    }

    @Test
    void addSeckillVoucherWithOffShelfStatusNeverCreatesPurchasableKeys() {
        Fixture fixture = new Fixture();
        Voucher voucher = seckillVoucher().setStatus(2);
        when(fixture.mapper.insert(any(Voucher.class))).thenAnswer(invocation -> {
            Voucher saved = invocation.getArgument(0);
            saved.setId(202L);
            return 1;
        });
        when(fixture.seckillVoucherService.save(any(SeckillVoucher.class))).thenReturn(true);
        TransactionSynchronizationManager.initSynchronization();

        Result result = fixture.service.addSeckillVoucher(voucher);

        assertTrue(result.getSuccess());
        verify(fixture.values, never()).set(anyString(), anyString());
        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
        verify(fixture.redis).delete(Arrays.asList(
                SECKILL_STOCK_KEY + 202L,
                SECKILL_REFUND_VERSION_KEY + 202L,
                SECKILL_BEGIN_KEY + 202L,
                SECKILL_END_KEY + 202L
        ));
        verify(fixture.values, never()).set(anyString(), anyString());
    }

    @Test
    void addSeckillVoucherWithExpiredStatusNeverCreatesPurchasableKeys() {
        Fixture fixture = new Fixture();
        Voucher voucher = seckillVoucher().setStatus(3);
        when(fixture.mapper.insert(any(Voucher.class))).thenAnswer(invocation -> {
            Voucher saved = invocation.getArgument(0);
            saved.setId(202L);
            return 1;
        });
        when(fixture.seckillVoucherService.save(any(SeckillVoucher.class))).thenReturn(true);

        Result result = fixture.service.addSeckillVoucher(voucher);

        assertTrue(result.getSuccess());
        verify(fixture.values, never()).set(anyString(), anyString());
        verify(fixture.redis).delete(Arrays.asList(
                SECKILL_STOCK_KEY + 202L,
                SECKILL_REFUND_VERSION_KEY + 202L,
                SECKILL_BEGIN_KEY + 202L,
                SECKILL_END_KEY + 202L
        ));
    }

    @Test
    void addSeckillVoucherRejectsAnUnsupportedStatus() {
        Fixture fixture = new Fixture();
        Voucher voucher = seckillVoucher().setStatus(4);

        Result result = fixture.service.addSeckillVoucher(voucher);

        assertFalse(result.getSuccess());
        assertEquals("status 仅支持 1|2|3", result.getErrorMsg());
        verify(fixture.mapper, never()).insert(any(Voucher.class));
        verify(fixture.seckillVoucherService, never()).save(any(SeckillVoucher.class));
    }

    @Test
    void registersTheCacheDeletionBeforePublishingVoucherChanged() {
        VoucherMapper mapper = mock(VoucherMapper.class);
        ISeckillVoucherService seckillVoucherService = mock(ISeckillVoucherService.class);
        SeckillVoucherMapper seckillVoucherMapper = mock(SeckillVoucherMapper.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        DomainEventOutboxService outbox = mock(DomainEventOutboxService.class);
        DomainEventPublisher publisher = new DomainEventPublisher(outbox, new ObjectMapper());
        VoucherServiceImpl service = new VoucherServiceImpl();
        ReflectionTestUtils.setField(service, "baseMapper", mapper);
        ReflectionTestUtils.setField(service, "seckillVoucherService", seckillVoucherService);
        ReflectionTestUtils.setField(service, "seckillVoucherMapper", seckillVoucherMapper);
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        ReflectionTestUtils.setField(service, "stockCache", new SeckillStockCache(redis));
        ReflectionTestUtils.setField(service, "domainEventPublisher", publisher);

        LocalDateTime begin = LocalDateTime.of(2026, 1, 1, 0, 0);
        LocalDateTime end = LocalDateTime.of(2026, 1, 2, 0, 0);
        Voucher existing = voucher().setId(9L);
        Voucher update = new Voucher().setId(9L).setStatus(2);
        SeckillVoucher seckill = new SeckillVoucher()
                .setVoucherId(9L)
                .setStock(5)
                .setBeginTime(begin)
                .setEndTime(end);
        when(mapper.selectById(9L)).thenReturn(existing);
        when(mapper.updateById(any(Voucher.class))).thenReturn(1);
        when(seckillVoucherMapper.lockById(9L)).thenReturn(seckill);
        TransactionSynchronizationManager.initSynchronization();

        Result result = service.updateVoucher(update);

        assertTrue(result.getSuccess());
        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
        InOrder order = inOrder(redis, outbox);
        order.verify(redis).delete(Arrays.asList(
                SECKILL_STOCK_KEY + 9L,
                SECKILL_REFUND_VERSION_KEY + 9L,
                SECKILL_BEGIN_KEY + 9L,
                SECKILL_END_KEY + 9L
        ));
        order.verify(outbox).publish(anyString());
    }

    @Test
    void addSeckillVoucherRejectsMissingShopIdBeforeWriting() {
        Fixture fixture = new Fixture();
        Voucher voucher = seckillVoucher().setShopId(null);

        Result result = fixture.service.addSeckillVoucher(voucher);

        assertFalse(result.getSuccess());
        assertEquals("店铺id不能为空", result.getErrorMsg());
        verify(fixture.mapper, never()).insert(any(Voucher.class));
        verify(fixture.seckillVoucherService, never()).save(any(SeckillVoucher.class));
        verify(fixture.values, never()).set(anyString(), anyString());
    }

    @Test
    void addSeckillVoucherRejectsIncompleteSeckillConfig() {
        Fixture fixture = new Fixture();
        Voucher voucher = seckillVoucher().setBeginTime(null);

        Result result = fixture.service.addSeckillVoucher(voucher);

        assertFalse(result.getSuccess());
        assertEquals("秒杀时间不合法", result.getErrorMsg());
        verify(fixture.mapper, never()).insert(any(Voucher.class));
    }

    @Test
    void updateVoucherPreservesShopAndPublishesUpdated() {
        Fixture fixture = new Fixture();
        Voucher existing = voucher().setId(9L);
        Voucher update = new Voucher().setId(9L).setTitle("新标题");
        when(fixture.mapper.selectById(9L)).thenReturn(existing);
        when(fixture.mapper.updateById(any(Voucher.class))).thenReturn(1);
        when(fixture.seckillVoucherMapper.lockById(9L)).thenReturn(null);

        Result result = fixture.service.updateVoucher(update);

        assertTrue(result.getSuccess());
        verify(fixture.publisher).voucherChanged(update, "updated");
        verify(fixture.publisher).voucherChanged(
                org.mockito.ArgumentMatchers.argThat(voucher -> voucher.getShopId().equals(1L)),
                org.mockito.ArgumentMatchers.eq("updated")
        );
    }

    @Test
    void updateVoucherRejectsMissingShopIdBeforeWriting() {
        Fixture fixture = new Fixture();
        Voucher existing = new Voucher().setId(9L);
        Voucher update = new Voucher().setId(9L).setTitle("无店铺");
        when(fixture.mapper.selectById(9L)).thenReturn(existing);

        Result result = fixture.service.updateVoucher(update);

        assertFalse(result.getSuccess());
        assertEquals("店铺id不能为空", result.getErrorMsg());
        verify(fixture.mapper, never()).updateById(any(Voucher.class));
    }

    @Test
    void updateSeckillVoucherDefersCacheRefreshUntilCommit() {
        Fixture fixture = new Fixture();
        LocalDateTime begin = LocalDateTime.of(2026, 1, 1, 0, 0);
        LocalDateTime end = LocalDateTime.of(2026, 1, 2, 0, 0);
        Voucher existing = voucher().setId(9L);
        Voucher update = new Voucher().setId(9L).setStock(8);
        SeckillVoucher seckill = new SeckillVoucher()
                .setVoucherId(9L)
                .setStock(5)
                .setBeginTime(begin)
                .setEndTime(end);
        when(fixture.mapper.selectById(9L)).thenReturn(existing);
        when(fixture.mapper.updateById(any(Voucher.class))).thenReturn(1);
        when(fixture.seckillVoucherMapper.lockById(9L)).thenReturn(seckill);
        when(fixture.seckillVoucherService.updateById(any(SeckillVoucher.class))).thenReturn(true);
        TransactionSynchronizationManager.initSynchronization();

        Result result = fixture.service.updateVoucher(update);

        assertTrue(result.getSuccess());
        verify(fixture.seckillVoucherService).updateById(org.mockito.ArgumentMatchers.argThat(
                saved -> saved.getVoucherId().equals(9L) && saved.getStock().equals(8)
        ));
        verify(fixture.values, never()).set(anyString(), anyString());
        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
        verifyCache(fixture, 9L, 8, begin, end, "replace");
    }

    @Test
    void removesSeckillCacheAfterCommitWhenStatusBecomesOffShelf() {
        Fixture fixture = new Fixture();
        LocalDateTime begin = LocalDateTime.of(2026, 1, 1, 0, 0);
        LocalDateTime end = LocalDateTime.of(2026, 1, 2, 0, 0);
        Voucher existing = voucher().setId(9L);
        Voucher update = new Voucher().setId(9L).setStatus(2);
        SeckillVoucher seckill = new SeckillVoucher()
                .setVoucherId(9L)
                .setStock(5)
                .setBeginTime(begin)
                .setEndTime(end);
        when(fixture.mapper.selectById(9L)).thenReturn(existing);
        when(fixture.mapper.updateById(any(Voucher.class))).thenReturn(1);
        when(fixture.seckillVoucherMapper.lockById(9L)).thenReturn(seckill);
        TransactionSynchronizationManager.initSynchronization();

        Result result = fixture.service.updateVoucher(update);

        assertTrue(result.getSuccess());
        verify(fixture.seckillVoucherService, never()).updateById(any(SeckillVoucher.class));
        verify(fixture.redis, never()).delete(anyCollection());
        verify(fixture.values, never()).set(anyString(), anyString());
        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
        verify(fixture.redis).delete(Arrays.asList(
                SECKILL_STOCK_KEY + 9L,
                SECKILL_REFUND_VERSION_KEY + 9L,
                SECKILL_BEGIN_KEY + 9L,
                SECKILL_END_KEY + 9L
        ));
        verify(fixture.values, never()).set(anyString(), anyString());
    }

    @Test
    void refreshesSeckillCacheAfterCommitWhenStatusBecomesActive() {
        Fixture fixture = new Fixture();
        LocalDateTime begin = LocalDateTime.of(2026, 1, 1, 0, 0);
        LocalDateTime end = LocalDateTime.of(2026, 1, 2, 0, 0);
        Voucher existing = voucher().setId(9L).setStatus(2);
        Voucher update = new Voucher().setId(9L).setStatus(1);
        SeckillVoucher seckill = new SeckillVoucher()
                .setVoucherId(9L)
                .setStock(5)
                .setBeginTime(begin)
                .setEndTime(end);
        when(fixture.mapper.selectById(9L)).thenReturn(existing);
        when(fixture.mapper.updateById(any(Voucher.class))).thenReturn(1);
        when(fixture.seckillVoucherMapper.lockById(9L)).thenReturn(seckill);
        TransactionSynchronizationManager.initSynchronization();

        Result result = fixture.service.updateVoucher(update);

        assertTrue(result.getSuccess());
        verify(fixture.seckillVoucherService, never()).updateById(any(SeckillVoucher.class));
        verify(fixture.values, never()).set(anyString(), anyString());
        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);
        verifyCache(fixture, 9L, 5, begin, end, "reconcile");
        verify(fixture.redis, never()).delete(anyCollection());
    }

    @Test
    void rejectsAnUnsupportedStatusBeforeWriting() {
        Fixture fixture = new Fixture();
        Voucher existing = voucher().setId(9L);
        Voucher update = new Voucher().setId(9L).setStatus(4);
        when(fixture.mapper.selectById(9L)).thenReturn(existing);

        Result result = fixture.service.updateVoucher(update);

        assertFalse(result.getSuccess());
        assertEquals("status 仅支持 1|2|3", result.getErrorMsg());
        verify(fixture.mapper, never()).updateById(any(Voucher.class));
        verify(fixture.seckillVoucherMapper, never()).lockById(9L);
    }

    private static void verifyCache(Fixture fixture, long voucherId, int stock,
                                    LocalDateTime begin, LocalDateTime end, String mode) {
        verify(fixture.redis).execute(any(DefaultRedisScript.class),
                eq(Arrays.asList(SECKILL_STOCK_KEY + voucherId, SECKILL_REFUND_VERSION_KEY + voucherId)),
                eq("0"), eq(String.valueOf(stock)), eq(mode));
        verify(fixture.values).set(
                SECKILL_BEGIN_KEY + voucherId,
                String.valueOf(begin.toInstant(ZoneOffset.UTC).toEpochMilli())
        );
        verify(fixture.values).set(
                SECKILL_END_KEY + voucherId,
                String.valueOf(end.toInstant(ZoneOffset.UTC).toEpochMilli())
        );
    }

    private static Voucher voucher() {
        return new Voucher()
                .setShopId(1L)
                .setTitle("50元代金券")
                .setSubTitle("周一至周日均可使用")
                .setRules("全场通用")
                .setPayValue(4750L)
                .setActualValue(5000L)
                .setType(0)
                .setStatus(1);
    }

    private static Voucher seckillVoucher() {
        return voucher()
                .setStock(5)
                .setBeginTime(LocalDateTime.of(2026, 1, 1, 0, 0))
                .setEndTime(LocalDateTime.of(2026, 1, 2, 0, 0));
    }

    private static final class Fixture {
        private final VoucherMapper mapper = mock(VoucherMapper.class);
        private final ISeckillVoucherService seckillVoucherService = mock(ISeckillVoucherService.class);
        private final SeckillVoucherMapper seckillVoucherMapper = mock(SeckillVoucherMapper.class);
        private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
        private final DomainEventPublisher publisher = mock(DomainEventPublisher.class);
        private final VoucherServiceImpl service = new VoucherServiceImpl();
        private final ValueOperations<String, String> values;

        @SuppressWarnings("unchecked")
        private Fixture() {
            values = mock(ValueOperations.class);
            when(redis.opsForValue()).thenReturn(values);
            ReflectionTestUtils.setField(service, "baseMapper", mapper);
            ReflectionTestUtils.setField(service, "seckillVoucherService", seckillVoucherService);
            ReflectionTestUtils.setField(service, "seckillVoucherMapper", seckillVoucherMapper);
            ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
            ReflectionTestUtils.setField(service, "stockCache", new SeckillStockCache(redis));
            ReflectionTestUtils.setField(service, "domainEventPublisher", publisher);
        }
    }
}
