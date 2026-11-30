package com.hmdp.service;

import com.hmdp.entity.SeckillVoucher;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Service;

import java.util.Arrays;
import java.util.List;

import static com.hmdp.utils.RedisConstants.SECKILL_REFUND_VERSION_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_STOCK_KEY;

@Service
public class SeckillStockCache {
    private static final DefaultRedisScript<Long> SCRIPT = new DefaultRedisScript<>();

    static {
        SCRIPT.setLocation(new ClassPathResource("seckill-stock-cache.lua"));
        SCRIPT.setResultType(Long.class);
    }

    private final StringRedisTemplate redis;

    public SeckillStockCache(StringRedisTemplate redis) {
        this.redis = redis;
    }

    public List<String> read(Long voucherId) {
        return redis.opsForValue().multiGet(Arrays.asList(
                SECKILL_STOCK_KEY + voucherId, SECKILL_REFUND_VERSION_KEY + voucherId));
    }

    public void applyRefund(SeckillVoucher voucher) {
        update(voucher, "refund");
    }

    public void reconcile(SeckillVoucher voucher) {
        update(voucher, "reconcile");
    }

    public void replace(SeckillVoucher voucher) {
        update(voucher, "replace");
    }

    private void update(SeckillVoucher voucher, String mode) {
        Long id = voucher.getVoucherId();
        Long version = voucher.getRefundStockVersion();
        redis.execute(SCRIPT, Arrays.asList(SECKILL_STOCK_KEY + id, SECKILL_REFUND_VERSION_KEY + id),
                version == null ? "0" : version.toString(), voucher.getStock().toString(), mode);
    }
}
