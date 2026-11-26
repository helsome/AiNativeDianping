package com.hmdp.internal;

import lombok.extern.slf4j.Slf4j;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

/**
 * Shared HMAC-SHA256 verifier for internal service calls.
 *
 * <p>The canonical payload is deliberately METHOD + PATH + X-Timestamp + X-Request-Id; it does not
 * include the request body, so body integrity relies on TLS or the private network transport.</p>
 *
 * <p>Secrets fail closed: blank, shorter than {@link #MIN_SECRET_LENGTH}, low diversity, periodic,
 * or containing a common placeholder pattern never authenticates. Accepted request UUIDs are
 * atomically reserved in Redis for the signature window so the same signed request cannot be
 * replayed. Replay-store failures also fail closed. User identity is never derived from this
 * signature.</p>
 */
@Slf4j
@Component
public class InternalRequestAuthenticator {

    public static final int MIN_SECRET_LENGTH = 32;
    public static final int MIN_DISTINCT_CHARACTERS = 8;

    /**
     * Documented local/loopback verification secret. It only exists so the verification stack and
     * tests have a known non-placeholder value; it must never be used on a shared deployment.
     */
    public static final String LOOPBACK_VERIFICATION_SECRET =
            "dianping-loopback-hmac-7f3c9a1e5b2d4c8f";

    private static final String REPLAY_KEY_PREFIX = "internal:replay:";

    private static final Set<String> PLACEHOLDER_SECRETS = new HashSet<>(Arrays.asList(
            "secret",
            "changeme",
            "change-me",
            "change_me",
            "test-secret",
            "dev-secret",
            "placeholder",
            "your-secret",
            "please-change-me",
            "hmdp-secret",
            "dianping-secret",
            "password"
    ));

    private static final List<String> PLACEHOLDER_PATTERNS = Arrays.asList(
            "changeme",
            "change-me",
            "change_me",
            "placeholder",
            "replace",
            "example",
            "sample",
            "dummy",
            "default",
            "password",
            "secret",
            "test",
            "your-",
            "please-"
    );

    private final String secret;
    private final long windowMillis;
    private final StringRedisTemplate stringRedisTemplate;
    private final LongSupplier clock;

    @Autowired
    public InternalRequestAuthenticator(
            @Value("${hmdp.internal.secret:}") String secret,
            @Value("${hmdp.internal.signature-window-ms:300000}") long windowMillis,
            StringRedisTemplate stringRedisTemplate) {
        this(secret, windowMillis, stringRedisTemplate, System::currentTimeMillis);
    }

    InternalRequestAuthenticator(
            String secret,
            long windowMillis,
            StringRedisTemplate stringRedisTemplate,
            LongSupplier clock) {
        this.secret = secret == null ? "" : secret.trim();
        this.windowMillis = windowMillis > 0 ? windowMillis : InternalSignature.DEFAULT_WINDOW_MILLIS;
        this.stringRedisTemplate = stringRedisTemplate;
        this.clock = clock;
    }

    public boolean isConfigured() {
        if (secret.length() < MIN_SECRET_LENGTH) {
            return false;
        }
        String normalized = secret.toLowerCase(Locale.ROOT);
        return distinctCharacters(secret) >= MIN_DISTINCT_CHARACTERS
                && !isPeriodic(secret)
                && !PLACEHOLDER_SECRETS.contains(normalized)
                && !containsPlaceholderPattern(normalized);
    }

    public boolean authenticate(HttpServletRequest request, HttpServletResponse response) throws IOException {
        if (!isConfigured()) {
            return reject(response, 403, "internal service secret is not configured securely");
        }

        String providedSignature = request.getHeader(InternalSignature.HEADER_SIGNATURE);
        String timestamp = request.getHeader(InternalSignature.HEADER_TIMESTAMP);
        String requestId = request.getHeader(InternalSignature.HEADER_REQUEST_ID);
        if (isBlank(providedSignature) || isBlank(timestamp) || !InternalSignature.isValidRequestId(requestId)) {
            return reject(response, 401, "missing or invalid internal signature headers");
        }

        long timestampMillis;
        try {
            timestampMillis = Long.parseLong(timestamp.trim());
        } catch (NumberFormatException e) {
            return reject(response, 401, "invalid X-Timestamp");
        }
        long nowMillis = clock.getAsLong();
        if (Math.abs(nowMillis - timestampMillis) > windowMillis) {
            return reject(response, 401, "expired internal signature");
        }

        String canonical = InternalSignature.canonicalPayload(
                request.getMethod(),
                request.getRequestURI(),
                timestamp.trim(),
                requestId
        );
        if (!InternalSignature.matches(InternalSignature.sign(secret, canonical), providedSignature)) {
            return reject(response, 401, "invalid internal signature");
        }

        if (!reserveReplayWindow(response, requestId, timestampMillis, nowMillis)) {
            return false;
        }

        MDC.put(RequestIdFilter.MDC_KEY, requestId.toLowerCase(Locale.ROOT));
        return true;
    }

    private boolean reserveReplayWindow(
            HttpServletResponse response, String requestId, long timestampMillis, long nowMillis) throws IOException {
        // The key must outlive the signature itself, not merely one window from receipt. A future
        // timestamp (allowed by the skew check) therefore reserves up to two windows, so the same
        // signed identity cannot be replayed once it becomes "current".
        long replayTtlMillis = timestampMillis + windowMillis - nowMillis;
        if (replayTtlMillis < 1L) {
            replayTtlMillis = 1L;
        }
        Boolean reserved;
        try {
            reserved = stringRedisTemplate.opsForValue().setIfAbsent(
                    REPLAY_KEY_PREFIX + requestId.toLowerCase(Locale.ROOT),
                    "1",
                    replayTtlMillis,
                    TimeUnit.MILLISECONDS
            );
        } catch (RuntimeException e) {
            log.error("Internal replay store is unavailable; failing closed", e);
            return reject(response, 503, "internal replay store unavailable");
        }
        if (reserved == null) {
            log.error("Internal replay store returned no result; failing closed");
            return reject(response, 503, "internal replay store unavailable");
        }
        if (!reserved) {
            return reject(response, 401, "replayed internal request id");
        }
        return true;
    }

    private boolean reject(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write("{\"success\":false,\"errorMsg\":\"" + message + "\"}");
        return false;
    }

    private static boolean isBlank(String value) {
        return value == null || value.trim().isEmpty();
    }

    private static long distinctCharacters(String value) {
        return value.chars().distinct().count();
    }

    private static boolean isPeriodic(String value) {
        int length = value.length();
        for (int period = 1; period <= length / 2; period++) {
            if (length % period != 0) {
                continue;
            }
            boolean periodic = true;
            for (int index = period; index < length; index++) {
                if (value.charAt(index) != value.charAt(index % period)) {
                    periodic = false;
                    break;
                }
            }
            if (periodic) {
                return true;
            }
        }
        return false;
    }

    private static boolean containsPlaceholderPattern(String normalizedSecret) {
        for (String pattern : PLACEHOLDER_PATTERNS) {
            if (normalizedSecret.contains(pattern)) {
                return true;
            }
        }
        return false;
    }
}
