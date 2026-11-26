package com.hmdp.service.impl;

import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.connection.BitFieldSubCommands;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.Collections;

import static com.hmdp.utils.RedisConstants.LOGIN_USER_KEY;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class UserServiceImplTest {

    @AfterEach
    void clearUser() {
        UserHolder.removeUser();
    }

    @Test
    void acceptsPhoneOrEmailLoginIdentifiers() {
        assertTrue(UserServiceImpl.isValidLoginIdentifier("13800138000"));
        assertTrue(UserServiceImpl.isValidLoginIdentifier("demo.publisher@dianping.local"));
    }

    @Test
    void returnsZeroWhenBitmapResultContainsNull() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.bitField(anyString(), any(BitFieldSubCommands.class)))
                .thenReturn(Collections.singletonList(null));

        UserServiceImpl service = new UserServiceImpl();
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        UserDTO user = new UserDTO();
        user.setId(42L);
        user.setNickName("tester");
        user.setIcon("");
        UserHolder.saveUser(user);

        Result result = service.signCount();

        assertEquals(0, result.getData());
    }

    @Test
    void deletesTokenOnLogout() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        UserServiceImpl service = new UserServiceImpl();
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);

        Result result = service.logout("token-123");

        assertTrue(result.getSuccess());
        verify(redis).delete(LOGIN_USER_KEY + "token-123");
    }
}
