package com.hmdp.config;

import com.hmdp.internal.InternalMutationAuthInterceptor;
import com.hmdp.internal.InternalServiceAuthInterceptor;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.config.annotation.InterceptorRegistration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;

import java.util.Arrays;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.mockito.Mockito.mock;

class MvcConfigTest {

    @Test
    void registersInternalAuthOnInternalPathsAndMutationAuthOnExactWrites() {
        MvcConfig config = new MvcConfig();
        ReflectionTestUtils.setField(config, "stringRedisTemplate", mock(StringRedisTemplate.class));
        InternalServiceAuthInterceptor internalAuth = mock(InternalServiceAuthInterceptor.class);
        InternalMutationAuthInterceptor mutationAuth = mock(InternalMutationAuthInterceptor.class);
        ReflectionTestUtils.setField(config, "internalServiceAuthInterceptor", internalAuth);
        ReflectionTestUtils.setField(config, "internalMutationAuthInterceptor", mutationAuth);

        InterceptorRegistry registry = new InterceptorRegistry();
        config.addInterceptors(registry);

        List<InterceptorRegistration> registrations = registrations(registry);
        InterceptorRegistration internalRegistration = find(registrations, internalAuth);
        InterceptorRegistration mutationRegistration = find(registrations, mutationAuth);

        assertEquals(Arrays.asList("/internal/**"), includePatterns(internalRegistration));
        assertEquals(
                Arrays.asList(
                        "/shop", "/shop/",
                        "/voucher", "/voucher/",
                        "/voucher/seckill", "/voucher/seckill/"),
                includePatterns(mutationRegistration)
        );
        // Public reads must never be captured by the exact-path mutation interceptor.
        assertFalse(includePatterns(mutationRegistration).contains("/shop/search"));
        assertFalse(includePatterns(mutationRegistration).contains("/shop/**"));
    }

    @SuppressWarnings("unchecked")
    private static List<InterceptorRegistration> registrations(InterceptorRegistry registry) {
        Object value = ReflectionTestUtils.getField(registry, "registrations");
        assertNotNull(value);
        return (List<InterceptorRegistration>) value;
    }

    private static InterceptorRegistration find(
            List<InterceptorRegistration> registrations, Object interceptor) {
        for (InterceptorRegistration registration : registrations) {
            if (ReflectionTestUtils.getField(registration, "interceptor") == interceptor) {
                return registration;
            }
        }
        throw new AssertionError("interceptor was not registered: " + interceptor);
    }

    @SuppressWarnings("unchecked")
    private static List<String> includePatterns(InterceptorRegistration registration) {
        return (List<String>) ReflectionTestUtils.getField(registration, "includePatterns");
    }
}
