package com.hmdp.internal;

import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.test.web.servlet.result.MockMvcResultMatchers;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.handler.MappedInterceptor;

import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class InternalMutationAuthInterceptorTest {

    private static final String SECRET = "wave1-hmac-9f3c2a7e1b6d4c8f0a5e2d7b";
    private static final String REQUEST_ID = "2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d";

    private final InternalRequestAuthenticator authenticator =
            new InternalRequestAuthenticator(SECRET, 300000L, redis());
    private final InternalMutationAuthInterceptor interceptor =
            new InternalMutationAuthInterceptor(authenticator);

    @Test
    void protectsOnlyMutatingMethodsOnExactShopAndVoucherPaths() {
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/shop"));
        assertTrue(InternalMutationAuthInterceptor.protects("PUT", "/shop"));
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/shop/"));
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/voucher"));
        assertTrue(InternalMutationAuthInterceptor.protects("PUT", "/voucher"));
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/voucher/seckill"));
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/voucher/seckill/"));

        assertFalse(InternalMutationAuthInterceptor.protects("GET", "/shop"));
        assertFalse(InternalMutationAuthInterceptor.protects("GET", "/shop/search"));
        assertFalse(InternalMutationAuthInterceptor.protects("GET", "/shop/1"));
        assertFalse(InternalMutationAuthInterceptor.protects("GET", "/voucher/list/1"));
        assertFalse(InternalMutationAuthInterceptor.protects("GET", "/voucher/seckill/precheck/202"));
        assertFalse(InternalMutationAuthInterceptor.protects("POST", "/shop/search"));
        assertFalse(InternalMutationAuthInterceptor.protects("POST", "/voucher-order/seckill/202"));
    }

    @Test
    void stripsMatrixParametersBeforeExactPathChecks() {
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/shop;v=1"));
        assertTrue(InternalMutationAuthInterceptor.protects("PUT", "/voucher;v=1"));
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/voucher/seckill;v=1"));
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/shop/;v=1"));
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/shop%3Bv=1"));
        assertTrue(InternalMutationAuthInterceptor.protects("POST", "/voucher%3bv=1"));
        assertFalse(InternalMutationAuthInterceptor.protects("POST", "/shop/search;v=1"));
        assertFalse(InternalMutationAuthInterceptor.protects("GET", "/shop;v=1"));
    }

    @Test
    void springPatternMatchingStillReachesTheInterceptorForMatrixParameters() {
        MappedInterceptor mapped =
                new MappedInterceptor(new String[]{"/shop", "/voucher", "/voucher/seckill"}, interceptor);
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/shop;v=1");
        request.setRequestURI("/shop;v=1");
        String lookupPath = new org.springframework.web.util.UrlPathHelper()
                .getLookupPathForRequest(request);

        assertEquals("/shop", lookupPath);
        assertTrue(mapped.matches(lookupPath, new org.springframework.util.AntPathMatcher()));
    }

    @Test
    void rejectsUnsignedMatrixParameterMutations() throws Exception {
        assertUnsignedRejected("/shop;v=1");
        assertUnsignedRejected("/voucher;v=1");
        assertUnsignedRejected("/voucher/seckill;v=1");
        assertUnsignedRejected("/shop%3Bv=1");
    }

    @Test
    void mockMvcRejectsUnsignedMatrixParameterPosts() throws Exception {
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new MutationProbe())
                .addMappedInterceptors(
                        new String[]{
                                "/shop", "/shop/",
                                "/voucher", "/voucher/",
                                "/voucher/seckill", "/voucher/seckill/"
                        },
                        interceptor)
                .build();

        mvc.perform(MockMvcRequestBuilders.post("/shop;v=1"))
                .andExpect(MockMvcResultMatchers.status().isUnauthorized());
        mvc.perform(MockMvcRequestBuilders.post("/voucher;v=1"))
                .andExpect(MockMvcResultMatchers.status().isUnauthorized());
        mvc.perform(MockMvcRequestBuilders.post("/voucher/seckill;v=1"))
                .andExpect(MockMvcResultMatchers.status().isUnauthorized());
    }

    @Test
    void letsPublicReadsPassWithoutASignature() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/shop/1");
        request.setRequestURI("/shop/1");
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertTrue(interceptor.preHandle(request, response, new Object()));
        assertEquals(200, response.getStatus());
    }

    @Test
    void rejectsAMutatingRequestWithoutASignature() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/voucher/seckill");
        request.setRequestURI("/voucher/seckill");
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(interceptor.preHandle(request, response, new Object()));
        assertEquals(401, response.getStatus());
    }

    @Test
    void acceptsAMutatingRequestWithAValidSignature() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/voucher/seckill");
        request.setRequestURI("/voucher/seckill");
        request.addHeader(InternalSignature.HEADER_TIMESTAMP, String.valueOf(System.currentTimeMillis()));
        request.addHeader(InternalSignature.HEADER_REQUEST_ID, REQUEST_ID);
        request.addHeader(InternalSignature.HEADER_SIGNATURE, sign(request));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertTrue(interceptor.preHandle(request, response, new Object()));
        assertEquals(200, response.getStatus());
        assertEquals(REQUEST_ID, org.slf4j.MDC.get(RequestIdFilter.MDC_KEY));
    }

    private void assertUnsignedRejected(String path) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", path);
        request.setRequestURI(path);
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertFalse(interceptor.preHandle(request, response, new Object()));
        assertEquals(401, response.getStatus());
    }

    private static StringRedisTemplate redis() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.setIfAbsent(anyString(), anyString(), anyLong(), any(TimeUnit.class)))
                .thenReturn(true);
        return redis;
    }

    private static String sign(MockHttpServletRequest request) {
        return InternalSignature.sign(
                SECRET,
                InternalSignature.canonicalPayload(
                        request.getMethod(),
                        request.getRequestURI(),
                        request.getHeader(InternalSignature.HEADER_TIMESTAMP),
                        request.getHeader(InternalSignature.HEADER_REQUEST_ID)
                )
        );
    }

    @RestController
    private static class MutationProbe {

        @PostMapping({"/shop", "/voucher", "/voucher/seckill"})
        public String mutate() {
            return "ok";
        }
    }
}

