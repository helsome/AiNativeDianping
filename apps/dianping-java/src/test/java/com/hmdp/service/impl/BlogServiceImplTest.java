package com.hmdp.service.impl;

import com.baomidou.mybatisplus.extension.conditions.query.QueryChainWrapper;
import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.Blog;
import com.hmdp.entity.Follow;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.service.IBlogService;
import com.hmdp.service.IFollowService;
import com.hmdp.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.Arrays;
import java.util.Collections;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class BlogServiceImplTest {

    @AfterEach
    void clearUser() {
        UserHolder.removeUser();
    }

    @Test
    void joinsFeedIdsForOrderByField() {
        assertEquals("4,5", BlogServiceImpl.joinIds(Arrays.asList(4L, 5L)));
        assertEquals("", BlogServiceImpl.joinIds(Collections.emptyList()));
    }

    @Test
    void saveBlogOwnsTheAuthorAndPublishesBlogCreated() {
        IBlogService blogService = mock(IBlogService.class);
        IFollowService followService = mock(IFollowService.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        DomainEventPublisher publisher = mock(DomainEventPublisher.class);
        @SuppressWarnings("unchecked")
        QueryChainWrapper<Follow> chain = mock(QueryChainWrapper.class);
        when(followService.query()).thenReturn(chain);
        when(chain.eq("follow_user_id", 2002L)).thenReturn(chain);
        when(chain.list()).thenReturn(Collections.<Follow>emptyList());
        when(blogService.save(any(Blog.class))).thenAnswer(invocation -> {
            Blog saved = invocation.getArgument(0);
            saved.setId(4L);
            return true;
        });

        BlogServiceImpl service = new BlogServiceImpl();
        ReflectionTestUtils.setField(service, "blogService", blogService);
        ReflectionTestUtils.setField(service, "followService", followService);
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        ReflectionTestUtils.setField(service, "domainEventPublisher", publisher);
        UserHolder.saveUser(user(2002L));

        Blog blog = new Blog()
                .setShopId(1L)
                .setTitle("wave1 blog")
                .setImages("")
                .setContent("探店");
        Result result = service.saveBlog(blog);

        assertTrue(result.getSuccess());
        assertEquals("4", result.getData());
        assertEquals(2002L, blog.getUserId());
        verify(publisher).blogCreated(blog);
    }

    private static UserDTO user(long id) {
        UserDTO user = new UserDTO();
        user.setId(id);
        user.setNickName("tester");
        user.setIcon("");
        return user;
    }
}
