package com.hmdp.internal;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class InternalServiceAuthInterceptorTest {

    private static final String SECRET = "wave1-hmac-9f3c2a7e1b6d4c8f0a5e2d7b";
    private static final String REQUEST_ID = "2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d";

    private final InternalRequestAuthenticator authenticator =
            new InternalRequestAuthenticator(SECRET, 300000L, redis(true));
    private final InternalServiceAuthInterceptor interceptor =
            new InternalServiceAuthInterceptor(authenticator);

    @AfterEach
    void clearMdc() {
        MDC.clear();
    }

    @Test
    void acceptsAValidSignatureWithinTheWindow() throws Exception {
        MockHttpServletRequest request = request(
                "GET",
                "/internal/user/rate-limit-status",
                String.valueOf(System.currentTimeMillis()),
                REQUEST_ID
        );
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));

        MockHttpServletResponse response = new MockHttpServletResponse();

        assertTrue(interceptor.preHandle(request, response, new Object()));
        assertEquals(200, response.getStatus());
        assertEquals(REQUEST_ID, MDC.get(RequestIdFilter.MDC_KEY));
    }

    @Test
    void normalizesAnUppercaseRequestIdForTheEventContract() throws Exception {
        String uppercase = REQUEST_ID.toUpperCase(Locale.ROOT);
        MockHttpServletRequest request = request(
                "GET",
                "/internal/user/rate-limit-status",
                String.valueOf(System.currentTimeMillis()),
                uppercase
        );
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertTrue(interceptor.preHandle(request, response, new Object()));
        assertEquals(REQUEST_ID, MDC.get(RequestIdFilter.MDC_KEY));
    }

    @Test
    void rejectsMissingSignatureHeaders() throws Exception {
        MockHttpServletRequest request = request(
                "GET",
                "/internal/user/rate-limit-status",
                String.valueOf(System.currentTimeMillis()),
                REQUEST_ID
        );
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(interceptor.preHandle(request, response, new Object()));
        assertEquals(401, response.getStatus());
    }

    @Test
    void rejectsNonUuidRequestIds() throws Exception {
        MockHttpServletRequest request = request(
                "GET",
                "/internal/user/rate-limit-status",
                String.valueOf(System.currentTimeMillis()),
                "req-1"
        );
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(interceptor.preHandle(request, response, new Object()));
        assertEquals(401, response.getStatus());
    }

    @Test
    void rejectsExpiredTimestamps() throws Exception {
        MockHttpServletRequest request = request(
                "GET",
                "/internal/user/rate-limit-status",
                String.valueOf(System.currentTimeMillis() - 300001L),
                REQUEST_ID
        );
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(interceptor.preHandle(request, response, new Object()));
        assertEquals(401, response.getStatus());
    }

    @Test
    void rejectsASignatureForAnotherPath() throws Exception {
        MockHttpServletRequest request = request(
                "GET",
                "/internal/user/rate-limit-status",
                String.valueOf(System.currentTimeMillis()),
                REQUEST_ID
        );
        String signatureForOtherPath = InternalSignature.sign(
                SECRET,
                InternalSignature.canonicalPayload(
                        "GET",
                        "/internal/blog-comments/1/status",
                        request.getHeader(InternalSignature.HEADER_TIMESTAMP),
                        request.getHeader(InternalSignature.HEADER_REQUEST_ID)
                )
        );
        request.addHeader(InternalSignature.HEADER_SIGNATURE, signatureForOtherPath);
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(interceptor.preHandle(request, response, new Object()));
        assertEquals(401, response.getStatus());
    }

    @Test
    void rejectsAReplayedRequestIdWithinTheSignatureWindow() throws Exception {
        InternalRequestAuthenticator replayAware =
                new InternalRequestAuthenticator(SECRET, 300000L, redis(true, false));
        InternalServiceAuthInterceptor replayInterceptor = new InternalServiceAuthInterceptor(replayAware);
        MockHttpServletRequest request = request(
                "GET",
                "/internal/user/rate-limit-status",
                String.valueOf(System.currentTimeMillis()),
                REQUEST_ID
        );
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));

        assertTrue(replayInterceptor.preHandle(request, new MockHttpServletResponse(), new Object()));
        MockHttpServletResponse replay = new MockHttpServletResponse();
        assertFalse(replayInterceptor.preHandle(request, replay, new Object()));
        assertEquals(401, replay.getStatus());
    }

    @Test
    void failsClosedWhenTheSecretIsNotConfigured() throws Exception {
        InternalServiceAuthInterceptor unconfigured = new InternalServiceAuthInterceptor(
                new InternalRequestAuthenticator("", 300000L, redis(true))
        );
        MockHttpServletRequest request = request(
                "GET",
                "/internal/user/rate-limit-status",
                String.valueOf(System.currentTimeMillis()),
                REQUEST_ID
        );
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request, SECRET));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(unconfigured.preHandle(request, response, new Object()));
        assertEquals(403, response.getStatus());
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

    private static MockHttpServletRequest request(
            String method,
            String path,
            String timestamp,
            String requestId
    ) {
        MockHttpServletRequest request = new MockHttpServletRequest(method, path);
        request.setRequestURI(path);
        request.addHeader(InternalSignature.HEADER_TIMESTAMP, timestamp);
        request.addHeader(InternalSignature.HEADER_REQUEST_ID, requestId);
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
}
