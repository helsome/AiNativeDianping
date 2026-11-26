package com.hmdp.internal;

import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.util.Arrays;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class InternalRequestAuthenticatorTest {

    private static final String SECRET = "wave1-hmac-9f3c2a7e1b6d4c8f0a5e2d7b";
    private static final String REQUEST_ID = "2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d";

    @Test
    void rejectsBlankSecrets() throws Exception {
        assertRejectedWithoutSignature(authenticator(""));
        assertRejectedWithoutSignature(authenticator("   "));
    }

    @Test
    void rejectsShortSecrets() throws Exception {
        assertRejectedWithoutSignature(authenticator("short-secret"));
        assertRejectedWithoutSignature(authenticator(repeat('a', 31)));
    }

    @Test
    void rejectsKnownPlaceholderSecrets() throws Exception {
        assertRejectedWithoutSignature(authenticator("test-secret"));
        assertRejectedWithoutSignature(authenticator("change-me"));
        assertRejectedWithoutSignature(authenticator("SECRET"));
        assertRejectedWithoutSignature(authenticator("please-change-me"));
        assertRejectedWithoutSignature(
                authenticator("please-replace-this-hmac-0123456789abcdef"));
    }

    @Test
    void rejectsLowDiversityAndPeriodicSecrets() throws Exception {
        assertRejectedWithoutSignature(authenticator(repeat('a', 64)));
        assertRejectedWithoutSignature(authenticator(repeat("abcdefghij", 4)));
        assertRejectedWithoutSignature(authenticator(repeat("ab", 16)));
    }

    @Test
    void acceptsTheDocumentedLoopbackVerificationSecret() {
        InternalRequestAuthenticator authenticator =
                authenticator(InternalRequestAuthenticator.LOOPBACK_VERIFICATION_SECRET);
        assertTrue(authenticator.isConfigured());
    }

    @Test
    void acceptsAStrongSecretAndAValidSignature() throws Exception {
        InternalRequestAuthenticator authenticator = authenticator(SECRET);
        assertTrue(authenticator.isConfigured());
        MockHttpServletRequest request = request();
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertTrue(authenticator.authenticate(request, response));
        assertTrue(response.getStatus() < 400);
    }

    @Test
    void reservesAFutureSignaturesFullRemainingValidity() throws Exception {
        long window = 300000L;
        AtomicLong now = new AtomicLong(1_700_000_000_000L);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.setIfAbsent(anyString(), anyString(), anyLong(), any(TimeUnit.class)))
                .thenReturn(true, false);
        InternalRequestAuthenticator authenticator =
                new InternalRequestAuthenticator(SECRET, window, redis, now::get);

        MockHttpServletRequest request = requestAt(now.get() + window);
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));
        assertTrue(authenticator.authenticate(request, new MockHttpServletResponse()));

        ArgumentCaptor<Long> ttl = ArgumentCaptor.forClass(Long.class);
        verify(values).setIfAbsent(anyString(), anyString(), ttl.capture(), any(TimeUnit.class));
        assertEquals(2 * window, ttl.getValue().longValue(),
                "a future timestamp must be replay-protected through its whole validity");

        // One window after receipt the timestamp is exactly "now", so the signature is still valid.
        // The reservation must still be present, not have expired after a single window.
        now.set(now.get() + window);
        MockHttpServletResponse replay = new MockHttpServletResponse();
        assertFalse(authenticator.authenticate(request, replay));
        assertEquals(401, replay.getStatus());
        assertTrue(replay.getContentAsString().contains("replayed"));
    }

    @Test
    void rejectsAReplayedRequestIdWithinTheSignatureWindow() throws Exception {
        InternalRequestAuthenticator authenticator =
                new InternalRequestAuthenticator(SECRET, 300000L, redis(true, false));
        MockHttpServletRequest request = request();
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));

        assertTrue(authenticator.authenticate(request, new MockHttpServletResponse()));

        MockHttpServletResponse replay = new MockHttpServletResponse();
        assertFalse(authenticator.authenticate(request, replay));
        assertEquals(401, replay.getStatus());
        assertTrue(replay.getContentAsString().contains("replayed"));
    }

    @Test
    void failsClosedWhenTheReplayStoreIsUnavailable() throws Exception {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.setIfAbsent(anyString(), anyString(), anyLong(), any(TimeUnit.class)))
                .thenThrow(new RedisConnectionFailureException("redis down"));
        InternalRequestAuthenticator authenticator =
                new InternalRequestAuthenticator(SECRET, 300000L, redis);
        MockHttpServletRequest request = request();
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(authenticator.authenticate(request, response));
        assertEquals(503, response.getStatus());
    }

    @Test
    void rejectsAValidLengthSecretThatIsNotTheSigningSecret() throws Exception {
        InternalRequestAuthenticator authenticator = authenticator(SECRET);
        MockHttpServletRequest request = request();
        request.addHeader(
                InternalSignature.HEADER_SIGNATURE,
                sign(request, "other-hmac-4c8f1b6d2a7e9f3c0d5b8a1e"));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(authenticator.authenticate(request, response));
    }

    private static void assertRejectedWithoutSignature(InternalRequestAuthenticator authenticator) throws Exception {
        assertFalse(authenticator.isConfigured());
        MockHttpServletResponse response = new MockHttpServletResponse();
        assertFalse(authenticator.authenticate(request(), response));
        assertEquals(403, response.getStatus());
    }

    private static InternalRequestAuthenticator authenticator(String secret) {
        return new InternalRequestAuthenticator(secret, 300000L, redis(true));
    }

    private static InternalRequestAuthenticator authenticator(Boolean... reservations) {
        return new InternalRequestAuthenticator(SECRET, 300000L, redis(reservations));
    }

    private static StringRedisTemplate redis(Boolean... reservations) {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.setIfAbsent(anyString(), anyString(), anyLong(), any(TimeUnit.class)))
                .thenReturn(reservations[0], Arrays.copyOfRange(reservations, 1, reservations.length));
        return redis;
    }

    private static MockHttpServletRequest request() {
        return requestAt(System.currentTimeMillis());
    }

    private static MockHttpServletRequest requestAt(long timestampMillis) {
        String path = "/internal/user/rate-limit-status";
        MockHttpServletRequest request = new MockHttpServletRequest("GET", path);
        request.setRequestURI(path);
        request.addHeader(InternalSignature.HEADER_TIMESTAMP, String.valueOf(timestampMillis));
        request.addHeader(InternalSignature.HEADER_REQUEST_ID, REQUEST_ID);
        return request;
    }

    private static String sign(MockHttpServletRequest request, String secret) {
        return InternalSignature.sign(
                secret,
                InternalSignature.canonicalPayload(
                        request.getMethod(),
                        request.getRequestURI(),
                        request.getHeader(InternalSignature.HEADER_TIMESTAMP),
                        request.getHeader(InternalSignature.HEADER_REQUEST_ID)
                )
        );
    }

    private static String repeat(char value, int count) {
        StringBuilder builder = new StringBuilder(count);
        for (int i = 0; i < count; i++) {
            builder.append(value);
        }
        return builder.toString();
    }

    private static String repeat(String value, int count) {
        StringBuilder builder = new StringBuilder(value.length() * count);
        for (int i = 0; i < count; i++) {
            builder.append(value);
        }
        return builder.toString();
    }
}
