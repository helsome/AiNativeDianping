package com.hmdp.service;

import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class SeckillIdempotencyServiceTest {

    @Test
    void reservesWithSetIfAbsentAndATenMinuteTtl() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mockValues(redis);
        when(values.setIfAbsent("seckill:idem:202:2002:key-1", "PENDING", 10L, TimeUnit.MINUTES))
                .thenReturn(true);

        SeckillIdempotencyService service = new SeckillIdempotencyService(redis);

        assertTrue(service.reserve(202L, 2002L, "key-1"));
        verify(values).setIfAbsent("seckill:idem:202:2002:key-1", "PENDING", 10L, TimeUnit.MINUTES);
    }

    @Test
    void findsOnlyCompletedOrders() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mockValues(redis);
        when(values.get("seckill:idem:202:2002:key-1")).thenReturn("PENDING", "999");

        SeckillIdempotencyService service = new SeckillIdempotencyService(redis);

        assertNull(service.findOrder(202L, 2002L, "key-1"));
        assertEquals("999", service.findOrder(202L, 2002L, "key-1"));
    }

    @Test
    void completesAndReleasesTheSameScopedKey() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mockValues(redis);

        SeckillIdempotencyService service = new SeckillIdempotencyService(redis);
        service.complete(202L, 2002L, "key-1", 999L);
        service.release(202L, 2002L, "key-1");

        verify(values).set("seckill:idem:202:2002:key-1", "999", 10L, TimeUnit.MINUTES);
        verify(redis).delete("seckill:idem:202:2002:key-1");
    }

    @Test
    void acceptsOnlyBoundedNonBlankKeys() {
        assertTrue(SeckillIdempotencyService.isUsableKey("key-1"));
        assertFalse(SeckillIdempotencyService.isUsableKey(null));
        assertFalse(SeckillIdempotencyService.isUsableKey("   "));
        assertFalse(SeckillIdempotencyService.isUsableKey(repeat('a', 129)));
    }

    @SuppressWarnings("unchecked")
    private static ValueOperations<String, String> mockValues(StringRedisTemplate redis) {
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        return values;
    }

    private static String repeat(char value, int count) {
        StringBuilder builder = new StringBuilder(count);
        for (int i = 0; i < count; i++) {
            builder.append(value);
        }
        return builder.toString();
    }
}
