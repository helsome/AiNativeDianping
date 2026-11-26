package com.hmdp.service;

import cn.hutool.core.util.StrUtil;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.concurrent.TimeUnit;

/**
 * Short-lived Redis idempotency ledger for seckill submissions.
 * The key is scoped by voucher, user and caller key so one key cannot leak another order.
 */
@Service
public class SeckillIdempotencyService {

    private static final String KEY_PREFIX = "seckill:idem:";
    private static final String PENDING = "PENDING";
    private static final long TTL_MINUTES = 10L;
    private static final int MAX_KEY_LENGTH = 128;

    private final StringRedisTemplate stringRedisTemplate;

    public SeckillIdempotencyService(StringRedisTemplate stringRedisTemplate) {
        this.stringRedisTemplate = stringRedisTemplate;
    }

    public String findOrder(Long voucherId, Long userId, String key) {
        String value = stringRedisTemplate.opsForValue().get(redisKey(voucherId, userId, key));
        return value == null || PENDING.equals(value) ? null : value;
    }

    public boolean reserve(Long voucherId, Long userId, String key) {
        Boolean acquired = stringRedisTemplate.opsForValue()
                .setIfAbsent(redisKey(voucherId, userId, key), PENDING, TTL_MINUTES, TimeUnit.MINUTES);
        return Boolean.TRUE.equals(acquired);
    }

    public void complete(Long voucherId, Long userId, String key, long orderId) {
        stringRedisTemplate.opsForValue().set(
                redisKey(voucherId, userId, key),
                String.valueOf(orderId),
                TTL_MINUTES,
                TimeUnit.MINUTES
        );
    }

    public void release(Long voucherId, Long userId, String key) {
        stringRedisTemplate.delete(redisKey(voucherId, userId, key));
    }

    public static boolean isUsableKey(String key) {
        return StrUtil.isNotBlank(key) && key.length() <= MAX_KEY_LENGTH;
    }

    private String redisKey(Long voucherId, Long userId, String key) {
        return KEY_PREFIX + voucherId + ":" + userId + ":" + key;
    }
}
