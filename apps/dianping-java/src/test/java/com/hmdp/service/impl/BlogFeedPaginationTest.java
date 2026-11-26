package com.hmdp.service.impl;

import com.baomidou.mybatisplus.extension.conditions.query.QueryChainWrapper;
import com.hmdp.dto.Result;
import com.hmdp.dto.ScrollResult;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.Blog;
import com.hmdp.entity.User;
import com.hmdp.service.IUserService;
import com.hmdp.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.DefaultTypedTuple;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ZSetOperations;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class BlogFeedPaginationTest {
    @AfterEach
    void clearIdentity() {
        UserHolder.removeUser();
    }

    @Test
    @SuppressWarnings("unchecked")
    void traversesThreeEqualTimestampPagesAndResetsOffsetForOlderScore() {
        UserDTO identity = new UserDTO();
        identity.setId(2002L);
        UserHolder.saveUser(identity);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ZSetOperations<String, String> zsets = mock(ZSetOperations.class);
        when(redis.opsForZSet()).thenReturn(zsets);
        IUserService users = mock(IUserService.class);
        User author = new User();
        author.setNickName("publisher");
        author.setIcon("");
        when(users.getById(2001L)).thenReturn(author);
        QueryChainWrapper<Blog> query = mock(QueryChainWrapper.class);
        when(query.in(eq("id"), anyCollection())).thenReturn(query);
        when(query.last(anyString())).thenReturn(query);
        AtomicReference<List<Blog>> selected = new AtomicReference<>();
        when(query.list()).thenAnswer(invocation -> selected.get());
        BlogServiceImpl service = spy(new BlogServiceImpl());
        doReturn(query).when(service).query();
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        ReflectionTestUtils.setField(service, "userService", users);

        List<Long> descendingIds = Arrays.asList(7L, 6L, 5L, 4L, 3L, 2L, 1L);
        when(zsets.reverseRangeByScoreWithScores(eq("feed:2002"), eq(0.0), anyDouble(), anyLong(), eq(2L)))
                .thenAnswer(invocation -> {
                    double max = invocation.getArgument(2);
                    long offset = invocation.getArgument(3);
                    List<Long> page = descendingIds.stream()
                            .filter(id -> (id == 1L ? 999.0 : 1000.0) <= max)
                            .skip(offset).limit(2).collect(Collectors.toList());
                    Set<ZSetOperations.TypedTuple<String>> tuples = new LinkedHashSet<>();
                    List<Blog> blogs = new ArrayList<>();
                    for (Long id : page) {
                        tuples.add(new DefaultTypedTuple<>(id.toString(), id == 1L ? 999.0 : 1000.0));
                        Blog blog = new Blog();
                        blog.setId(id);
                        blog.setUserId(2001L);
                        blogs.add(blog);
                    }
                    selected.set(blogs);
                    return tuples;
                });

        long max = Long.MAX_VALUE;
        int offset = 0;
        List<Long> seen = new ArrayList<>();
        int[] expectedOffsets = {2, 4, 6, 1};
        for (int expectedOffset : expectedOffsets) {
            Result result = service.queryBlogOfFollow(max, offset);
            assertTrue(result.getSuccess());
            ScrollResult cursor = (ScrollResult) result.getData();
            List<Blog> blogs = (List<Blog>) cursor.getList();
            seen.addAll(blogs.stream().map(Blog::getId).collect(Collectors.toList()));
            assertEquals(expectedOffset, cursor.getOffset(), "cursor must advance across equal-score pages");
            max = cursor.getMinTime();
            offset = cursor.getOffset();
        }
        assertEquals(descendingIds, seen);
        assertEquals(999L, max);
        Result exhausted = service.queryBlogOfFollow(max, offset);
        assertTrue(exhausted.getSuccess());
        assertTrue(((List<?>) exhausted.getData()).isEmpty());
    }
}
