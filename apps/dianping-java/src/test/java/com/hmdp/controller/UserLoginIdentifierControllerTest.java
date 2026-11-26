package com.hmdp.controller;

import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.User;
import com.hmdp.service.IUserService;
import com.hmdp.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class UserLoginIdentifierControllerTest {
    @AfterEach
    void clearIdentity() {
        UserHolder.removeUser();
    }

    @Test
    void readsOnlyTheAuthenticatedUsersIdentifier() {
        IUserService service = mock(IUserService.class);
        UserController controller = controller(service);
        UserDTO identity = new UserDTO();
        identity.setId(2001L);
        UserHolder.saveUser(identity);
        User user = new User();
        user.setId(2001L);
        user.setPhone("demo.publisher@dianping.local");
        when(service.getById(2001L)).thenReturn(user);

        Result result = controller.myLoginIdentifier();

        assertTrue(result.getSuccess());
        assertEquals(user.getPhone(), result.getData());
        verify(service).getById(2001L);
        verifyNoMoreInteractions(service);
    }

    @Test
    void anonymousRequestDoesNotReadAnyUser() {
        IUserService service = mock(IUserService.class);
        UserHolder.removeUser();
        Result result = controller(service).myLoginIdentifier();
        assertFalse(result.getSuccess());
        assertNull(result.getData());
        verifyNoInteractions(service);
    }

    @Test
    void removedUserHasNoIdentifier() {
        IUserService service = mock(IUserService.class);
        UserDTO identity = new UserDTO();
        identity.setId(2001L);
        UserHolder.saveUser(identity);
        Result result = controller(service).myLoginIdentifier();
        assertFalse(result.getSuccess());
        assertNull(result.getData());
    }

    private UserController controller(IUserService service) {
        UserController controller = new UserController();
        ReflectionTestUtils.setField(controller, "userService", service);
        return controller;
    }
}
