package com.hmdp.service;

import com.hmdp.dto.RateLimitStatusDTO;
import com.hmdp.dto.Result;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.SetOperations;
import org.springframework.data.redis.core.DefaultTypedTuple;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ZSetOperations;

import java.util.Collections;
import java.util.concurrent.TimeUnit;

import static com.hmdp.utils.RedisConstants.ONE_LEVERLIMIT_KEY;
import static com.hmdp.utils.RedisConstants.SENDCODE_SENDTIME_KEY;
import static com.hmdp.utils.RedisConstants.TWO_LEVERLIMIT_KEY;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class RateLimitStatusServiceTest {

    @Test
    void reportsLevelsCooldownsAndFiveMinuteCodeCount() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        SetOperations<String, String> sets = mock(SetOperations.class);
        ZSetOperations<String, String> zsets = mock(ZSetOperations.class);
        when(redis.opsForSet()).thenReturn(sets);
        when(redis.opsForZSet()).thenReturn(zsets);
        String identifier = "13800138000";
        when(sets.isMember(ONE_LEVERLIMIT_KEY + identifier, "1")).thenReturn(true);
        when(sets.isMember(TWO_LEVERLIMIT_KEY + identifier, "1")).thenReturn(false);
        when(redis.getExpire(ONE_LEVERLIMIT_KEY + identifier, TimeUnit.SECONDS)).thenReturn(120L);
        when(redis.getExpire(TWO_LEVERLIMIT_KEY + identifier, TimeUnit.SECONDS)).thenReturn(-2L);
        when(zsets.count(eq(SENDCODE_SENDTIME_KEY + identifier), anyDouble(), anyDouble())).thenReturn(3L);

        Result result = new RateLimitStatusService(redis).status(identifier);

        assertTrue(result.getSuccess());
        RateLimitStatusDTO data = (RateLimitStatusDTO) result.getData();
        assertEquals(identifier, data.getIdentifier());
        assertTrue(data.getOneLevelLimited());
        assertEquals(120L, data.getOneLevelRemainingSeconds());
        assertFalse(data.getTwoLevelLimited());
        assertEquals(0L, data.getTwoLevelRemainingSeconds());
        assertEquals(3L, data.getSmsCodeCountLast5Minutes());
        assertEquals(120L, data.getResendRemainingSeconds());
    }

    @Test
    void reportsTheOneMinuteIntervalEvenWithoutFiveOrTwentyMinuteBans() {
        RateLimitStatusDTO data = withLatestSend(System.currentTimeMillis() - 15_000L);
        assertFalse(data.getOneLevelLimited());
        assertFalse(data.getTwoLevelLimited());
        assertTrue(data.getResendRemainingSeconds() > 0L);
        assertTrue(data.getResendRemainingSeconds() <= 45L);
    }

    @Test
    void expiredSendHistoryDoesNotRequireWaiting() {
        assertEquals(0L, withLatestSend(System.currentTimeMillis() - 120_000L).getResendRemainingSeconds());
    }

    private RateLimitStatusDTO withLatestSend(long sentAt) {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        SetOperations<String, String> sets = mock(SetOperations.class);
        ZSetOperations<String, String> zsets = mock(ZSetOperations.class);
        when(redis.opsForSet()).thenReturn(sets);
        when(redis.opsForZSet()).thenReturn(zsets);
        when(zsets.reverseRangeWithScores(SENDCODE_SENDTIME_KEY + "13800138012", 0, 0))
                .thenReturn(Collections.singleton(new DefaultTypedTuple<>("send", (double) sentAt)));
        return (RateLimitStatusDTO) new RateLimitStatusService(redis).status("13800138012").getData();
    }

    @Test
    void rejectsBlankIdentifiers() {
        Result result = new RateLimitStatusService(mock(StringRedisTemplate.class)).status("  ");

        assertFalse(result.getSuccess());
        assertEquals("identifier 不能为空", result.getErrorMsg());
    }
}
