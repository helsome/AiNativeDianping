package com.hmdp.service;

import com.google.common.util.concurrent.RateLimiter;
import com.hmdp.dto.RateLimitSnapshot;
import org.springframework.stereotype.Component;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Keeps the existing Guava token bucket and adds a best-effort read-only snapshot.
 * Guava does not expose stored permits, so remaining permits count grants in the current
 * one-second window; it is an observation, not an admission decision.
 */
@Component
public class SeckillRateLimiter {

    private static final int PERMITS_PER_SECOND = 10;
    private static final int WINDOW_MILLIS = 1000;

    private final RateLimiter rateLimiter = RateLimiter.create(PERMITS_PER_SECOND);
    private final AtomicLong windowStart = new AtomicLong(System.currentTimeMillis());
    private final AtomicInteger grantsInWindow = new AtomicInteger();

    public boolean tryAcquire(long timeout, TimeUnit unit) {
        boolean acquired = rateLimiter.tryAcquire(timeout, unit);
        if (acquired) {
            recordGrant(System.currentTimeMillis());
        }
        return acquired;
    }

    public RateLimitSnapshot snapshot() {
        resetWindowIfNeeded(System.currentTimeMillis());
        int remaining = Math.max(0, PERMITS_PER_SECOND - grantsInWindow.get());
        return new RateLimitSnapshot(PERMITS_PER_SECOND, remaining, WINDOW_MILLIS);
    }

    private void recordGrant(long now) {
        resetWindowIfNeeded(now);
        grantsInWindow.incrementAndGet();
    }

    private void resetWindowIfNeeded(long now) {
        long start = windowStart.get();
        if (now - start >= WINDOW_MILLIS) {
            synchronized (this) {
                if (windowStart.compareAndSet(start, now)) {
                    grantsInWindow.set(0);
                }
            }
        }
    }
}
