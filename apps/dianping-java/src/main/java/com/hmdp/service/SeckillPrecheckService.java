package com.hmdp.service;

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.hmdp.dto.RateLimitSnapshot;
import com.hmdp.dto.Result;
import com.hmdp.dto.SeckillPrecheckDTO;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.SeckillVoucher;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.mapper.VoucherOrderMapper;
import com.hmdp.utils.UserHolder;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.time.ZoneOffset;

import static com.hmdp.utils.RedisConstants.SECKILL_BEGIN_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_END_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_ORDER_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_STOCK_KEY;

/**
 * Read-only seckill precheck for the AI assistant. It never mutates stock or eligibility.
 */
@Service
public class SeckillPrecheckService {

    private final StringRedisTemplate stringRedisTemplate;
    private final ISeckillVoucherService seckillVoucherService;
    private final VoucherOrderMapper voucherOrderMapper;
    private final SeckillRateLimiter rateLimiter;

    public SeckillPrecheckService(
            StringRedisTemplate stringRedisTemplate,
            ISeckillVoucherService seckillVoucherService,
            VoucherOrderMapper voucherOrderMapper,
            SeckillRateLimiter rateLimiter
    ) {
        this.stringRedisTemplate = stringRedisTemplate;
        this.seckillVoucherService = seckillVoucherService;
        this.voucherOrderMapper = voucherOrderMapper;
        this.rateLimiter = rateLimiter;
    }

    public Result precheck(Long voucherId) {
        if (voucherId == null) {
            return Result.fail("voucherId 不能为空");
        }
        SeckillVoucher seckill = seckillVoucherService.getById(voucherId);
        if (seckill == null) {
            return Result.fail("秒杀配置不存在");
        }

        long now = System.currentTimeMillis();
        Integer redisStock = readInteger(SECKILL_STOCK_KEY + voucherId);
        int stock = Math.max(0, redisStock == null ? safeStock(seckill.getStock()) : redisStock);

        Long beginTime = readLong(SECKILL_BEGIN_KEY + voucherId);
        if (beginTime == null) {
            beginTime = toEpochMillis(seckill.getBeginTime());
        }
        Long endTime = readLong(SECKILL_END_KEY + voucherId);
        if (endTime == null) {
            endTime = toEpochMillis(seckill.getEndTime());
        }
        boolean inWindow = beginTime != null && endTime != null && now >= beginTime && now <= endTime;

        SeckillPrecheckDTO result = new SeckillPrecheckDTO();
        result.setVoucherId(voucherId);
        result.setStock(stock);
        result.setInWindow(inWindow);
        result.setBeginTime(beginTime);
        result.setEndTime(endTime);
        result.setHasBought(hasBought(voucherId));
        result.setServerTime(now);

        RateLimitSnapshot snapshot = rateLimiter.snapshot();
        result.setRateLimitPermitsPerSecond(snapshot.getPermitsPerSecond());
        result.setRateLimitRemainingPermits(snapshot.getRemainingPermits());
        result.setRateLimitWindowMillis(snapshot.getWindowMillis());
        return Result.ok(result);
    }

    private boolean hasBought(Long voucherId) {
        UserDTO user = UserHolder.getUser();
        if (user == null || user.getId() == null) {
            return false;
        }
        Boolean member = stringRedisTemplate.opsForSet()
                .isMember(SECKILL_ORDER_KEY + voucherId, user.getId().toString());
        if (Boolean.TRUE.equals(member)) {
            return true;
        }
        // Redis can be false or absent after a flush, restart, or partial warmup; MySQL is authoritative.
        Integer count = voucherOrderMapper.selectCount(new QueryWrapper<VoucherOrder>()
                .eq("voucher_id", voucherId)
                .eq("user_id", user.getId()));
        return count != null && count > 0;
    }

    private Integer readInteger(String key) {
        Long value = readLong(key);
        if (value == null || value > Integer.MAX_VALUE || value < Integer.MIN_VALUE) {
            return null;
        }
        return value.intValue();
    }

    private Long readLong(String key) {
        String value = stringRedisTemplate.opsForValue().get(key);
        if (value == null || value.trim().isEmpty()) {
            return null;
        }
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static int safeStock(Integer stock) {
        return stock == null ? 0 : stock;
    }

    private static Long toEpochMillis(LocalDateTime time) {
        return time == null ? null : time.toInstant(ZoneOffset.UTC).toEpochMilli();
    }
}
