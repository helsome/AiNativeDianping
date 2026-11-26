package com.hmdp.controller;

import com.hmdp.dto.Result;
import com.hmdp.service.IUserService;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class UserControllerTest {

    @Test
    void passesAuthorizationTokenToLogoutService() {
        IUserService userService = mock(IUserService.class);
        when(userService.logout("token-123")).thenReturn(Result.ok());
        UserController controller = new UserController();
        ReflectionTestUtils.setField(controller, "userService", userService);

        Result result = controller.logout("token-123");

        assertTrue(result.getSuccess());
        verify(userService).logout("token-123");
    }
}
