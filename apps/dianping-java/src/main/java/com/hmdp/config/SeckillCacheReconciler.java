package com.hmdp.config;

import com.hmdp.entity.SeckillVoucher;
import com.hmdp.entity.Voucher;
import com.hmdp.service.ISeckillVoucherService;
import com.hmdp.service.IVoucherService;
import com.hmdp.service.SeckillStockCache;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Arrays;

import static com.hmdp.utils.RedisConstants.SECKILL_BEGIN_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_END_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_STOCK_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_REFUND_VERSION_KEY;

/**
 * Reconciles the purchasable Redis state with authoritative MySQL voucher status.
 *
 * <p>A post-commit Redis failure must not leave an off-shelf/expired voucher purchasable forever.
 * Startup and a fixed-delay pass re-derive the desired state from MySQL; per-voucher failures are
 * logged and retried on the next pass. The stock cache applies committed refunds without
 * resetting reservations made by the purchase path.</p>
 */
@Slf4j
@Component
public class SeckillCacheReconciler {

    private final ISeckillVoucherService seckillVoucherService;
    private final IVoucherService voucherService;
    private final StringRedisTemplate stringRedisTemplate;
    private final SeckillStockCache stockCache;

    public SeckillCacheReconciler(
            ISeckillVoucherService seckillVoucherService,
            IVoucherService voucherService,
            StringRedisTemplate stringRedisTemplate,
            SeckillStockCache stockCache
    ) {
        this.seckillVoucherService = seckillVoucherService;
        this.voucherService = voucherService;
        this.stringRedisTemplate = stringRedisTemplate;
        this.stockCache = stockCache;
    }

    /**
     * @return the number of active seckill vouchers whose keys were confirmed
     */
    public int reconcile() {
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        int reconciled = 0;
        for (SeckillVoucher seckill : seckillVoucherService.list()) {
            try {
                if (reconcileOne(seckill, now)) {
                    reconciled++;
                }
            } catch (RuntimeException e) {
                // Leave the next scheduled pass to retry; never let one voucher starve the rest.
                log.error("Failed to reconcile seckill cache for voucher {}; will retry",
                        seckill == null ? null : seckill.getVoucherId(), e);
            }
        }
        return reconciled;
    }

    private boolean reconcileOne(SeckillVoucher seckill, LocalDateTime now) {
        if (seckill == null || seckill.getVoucherId() == null) {
            return false;
        }
        Long voucherId = seckill.getVoucherId();
        Voucher voucher = voucherService.getById(voucherId);
        boolean active = voucher != null
                && Integer.valueOf(1).equals(voucher.getStatus())
                && seckill.getStock() != null
                && seckill.getBeginTime() != null
                && seckill.getEndTime() != null
                && seckill.getEndTime().isAfter(now);
        if (!active) {
            deleteKeys(voucherId);
            return false;
        }
        String id = voucherId.toString();
        stockCache.reconcile(seckill);
        stringRedisTemplate.opsForValue().set(
                SECKILL_BEGIN_KEY + id,
                String.valueOf(seckill.getBeginTime().toInstant(ZoneOffset.UTC).toEpochMilli())
        );
        stringRedisTemplate.opsForValue().set(
                SECKILL_END_KEY + id,
                String.valueOf(seckill.getEndTime().toInstant(ZoneOffset.UTC).toEpochMilli())
        );
        return true;
    }

    private void deleteKeys(Long voucherId) {
        stringRedisTemplate.delete(Arrays.asList(
                SECKILL_STOCK_KEY + voucherId,
                SECKILL_REFUND_VERSION_KEY + voucherId,
                SECKILL_BEGIN_KEY + voucherId,
                SECKILL_END_KEY + voucherId
        ));
    }

    @Scheduled(fixedDelayString = "${hmdp.seckill.cache-reconcile-interval-ms:60000}")
    public void reconcileSafely() {
        try {
            int reconciled = reconcile();
            if (reconciled > 0) {
                log.debug("Reconciled {} active seckill voucher cache entries", reconciled);
            }
        } catch (RuntimeException e) {
            log.error("Seckill cache reconciliation failed; will retry on the next cycle", e);
        }
    }
}
