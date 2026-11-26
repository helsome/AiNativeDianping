package com.hmdp.service;

import cn.hutool.core.util.StrUtil;
import com.hmdp.dto.RateLimitStatusDTO;
import com.hmdp.dto.Result;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ZSetOperations;
import org.springframework.stereotype.Service;

import java.util.Set;
import java.util.concurrent.TimeUnit;

import static com.hmdp.utils.RedisConstants.ONE_LEVERLIMIT_KEY;
import static com.hmdp.utils.RedisConstants.SENDCODE_SENDTIME_KEY;
import static com.hmdp.utils.RedisConstants.TWO_LEVERLIMIT_KEY;

/**
 * Read-only rate-limit diagnosis for the internal troubleshooting agent.
 */
@Service
public class RateLimitStatusService {

    private static final long FIVE_MINUTES_MILLIS = 5 * 60 * 1000L;
    private static final int MAX_IDENTIFIER_LENGTH = 128;

    private final StringRedisTemplate stringRedisTemplate;

    public RateLimitStatusService(StringRedisTemplate stringRedisTemplate) {
        this.stringRedisTemplate = stringRedisTemplate;
    }

    public Result status(String identifier) {
        if (StrUtil.isBlank(identifier)) {
            return Result.fail("identifier 不能为空");
        }
        String keySuffix = identifier.trim();
        if (keySuffix.length() > MAX_IDENTIFIER_LENGTH) {
            return Result.fail("identifier 过长");
        }

        String oneLevelKey = ONE_LEVERLIMIT_KEY + keySuffix;
        String twoLevelKey = TWO_LEVERLIMIT_KEY + keySuffix;
        boolean oneLevelLimited = Boolean.TRUE.equals(
                stringRedisTemplate.opsForSet().isMember(oneLevelKey, "1"));
        boolean twoLevelLimited = Boolean.TRUE.equals(
                stringRedisTemplate.opsForSet().isMember(twoLevelKey, "1"));

        long now = System.currentTimeMillis();
        Long count = stringRedisTemplate.opsForZSet()
                .count(SENDCODE_SENDTIME_KEY + keySuffix, now - FIVE_MINUTES_MILLIS, now);

        RateLimitStatusDTO result = new RateLimitStatusDTO();
        result.setIdentifier(keySuffix);
        result.setOneLevelLimited(oneLevelLimited);
        result.setOneLevelRemainingSeconds(ttlSeconds(oneLevelKey));
        result.setTwoLevelLimited(twoLevelLimited);
        result.setTwoLevelRemainingSeconds(ttlSeconds(twoLevelKey));
        result.setSmsCodeCountLast5Minutes(count == null ? 0L : count);
        long resendRemaining = Math.max(
                oneLevelLimited ? result.getOneLevelRemainingSeconds() : 0L,
                twoLevelLimited ? result.getTwoLevelRemainingSeconds() : 0L);
        Set<ZSetOperations.TypedTuple<String>> latest = stringRedisTemplate.opsForZSet()
                .reverseRangeWithScores(SENDCODE_SENDTIME_KEY + keySuffix, 0, 0);
        if (latest != null) {
            for (ZSetOperations.TypedTuple<String> sent : latest) {
                Double sentAt = sent.getScore();
                if (sentAt != null && Double.isFinite(sentAt)) {
                    long intervalRemaining = Math.max(0L, (long) Math.ceil((sentAt + 60_000L - now) / 1000.0));
                    resendRemaining = Math.max(resendRemaining, intervalRemaining);
                }
            }
        }
        result.setResendRemainingSeconds(resendRemaining);
        return Result.ok(result);
    }

    private long ttlSeconds(String key) {
        Long ttl = stringRedisTemplate.getExpire(key, TimeUnit.SECONDS);
        return ttl == null || ttl < 0 ? 0L : ttl;
    }
}
