package com.hmdp.service.impl;

import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.baomidou.mybatisplus.core.conditions.update.UpdateWrapper;
import com.hmdp.dto.BlogCommentCreateDTO;
import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.Blog;
import com.hmdp.entity.BlogComments;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.mapper.BlogCommentsMapper;
import com.hmdp.mapper.BlogMapper;
import com.hmdp.service.IBlogService;
import com.hmdp.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.util.ReflectionTestUtils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class BlogCommentsServiceImplTest {

    @AfterEach
    void clearUser() {
        UserHolder.removeUser();
    }

    @Test
    void forcesServerOwnedCommentFieldsFromTheAuthenticatedUser() {
        BlogCommentsMapper mapper = mock(BlogCommentsMapper.class);
        BlogMapper blogMapper = mock(BlogMapper.class);
        IBlogService blogService = mock(IBlogService.class);
        DomainEventPublisher publisher = mock(DomainEventPublisher.class);
        when(blogService.getById(4L)).thenReturn(new Blog().setId(4L));
        when(mapper.insert(any(BlogComments.class))).thenAnswer(invocation -> {
            BlogComments comment = invocation.getArgument(0);
            comment.setId(10L);
            return 1;
        });
        when(blogMapper.update(isNull(), any())).thenReturn(1);
        UserHolder.saveUser(user(2002L));

        BlogCommentsServiceImpl service = service(mapper, blogService, publisher, blogMapper);
        BlogCommentCreateDTO request = new BlogCommentCreateDTO();
        request.setBlogId(4L);
        request.setContent("  好吃  ");

        Result result = service.createComment(request);

        assertTrue(result.getSuccess());
        assertEquals("10", result.getData());
        ArgumentCaptor<BlogComments> captor = ArgumentCaptor.forClass(BlogComments.class);
        verify(mapper).insert(captor.capture());
        BlogComments saved = captor.getValue();
        assertEquals(2002L, saved.getUserId());
        assertEquals(4L, saved.getBlogId());
        assertEquals(0L, saved.getParentId());
        assertEquals(0L, saved.getAnswerId());
        assertEquals("好吃", saved.getContent());
        assertEquals(0, saved.getLiked());
        assertEquals(0, saved.getStatus());
        verify(publisher).commentCreated(saved);
    }

    @Test
    void incrementsTheBlogCommentCounterInTheSameWrite() {
        BlogCommentsMapper mapper = mock(BlogCommentsMapper.class);
        BlogMapper blogMapper = mock(BlogMapper.class);
        IBlogService blogService = mock(IBlogService.class);
        when(blogService.getById(4L)).thenReturn(new Blog().setId(4L));
        when(mapper.insert(any(BlogComments.class))).thenAnswer(invocation -> {
            BlogComments comment = invocation.getArgument(0);
            comment.setId(10L);
            return 1;
        });
        when(blogMapper.update(isNull(), any())).thenReturn(1);
        UserHolder.saveUser(user(2002L));
        BlogCommentCreateDTO request = new BlogCommentCreateDTO();
        request.setBlogId(4L);
        request.setContent("好吃");

        service(mapper, blogService, mock(DomainEventPublisher.class), blogMapper)
                .createComment(request);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Wrapper<Blog>> captor = ArgumentCaptor.forClass(Wrapper.class);
        verify(blogMapper).update(isNull(), captor.capture());
        UpdateWrapper<Blog> wrapper = (UpdateWrapper<Blog>) captor.getValue();
        assertEquals("comments = IFNULL(comments, 0) + 1", wrapper.getSqlSet());
    }

    @Test
    void failsSoTheTransactionRollsBackWhenTheCounterCannotBeIncremented() {
        BlogCommentsMapper mapper = mock(BlogCommentsMapper.class);
        BlogMapper blogMapper = mock(BlogMapper.class);
        IBlogService blogService = mock(IBlogService.class);
        DomainEventPublisher publisher = mock(DomainEventPublisher.class);
        when(blogService.getById(4L)).thenReturn(new Blog().setId(4L));
        when(mapper.insert(any(BlogComments.class))).thenReturn(1);
        when(blogMapper.update(isNull(), any())).thenReturn(0);
        UserHolder.saveUser(user(2002L));
        BlogCommentCreateDTO request = new BlogCommentCreateDTO();
        request.setBlogId(4L);
        request.setContent("好吃");

        assertThrows(IllegalStateException.class,
                () -> service(mapper, blogService, publisher, blogMapper).createComment(request));
        verify(publisher, never()).commentCreated(any());
    }

    @Test
    void rejectsBlankContentBeforeWriting() {
        BlogCommentsMapper mapper = mock(BlogCommentsMapper.class);
        BlogCommentsServiceImpl service = service(mapper, mock(IBlogService.class), mock(DomainEventPublisher.class));
        UserHolder.saveUser(user(2002L));
        BlogCommentCreateDTO request = new BlogCommentCreateDTO();
        request.setBlogId(4L);
        request.setContent("   ");

        Result result = service.createComment(request);

        assertFalse(result.getSuccess());
        assertEquals("评论内容不能为空", result.getErrorMsg());
        verify(mapper, never()).insert(any(BlogComments.class));
    }

    @Test
    void rejectsUnknownBlogs() {
        BlogCommentsMapper mapper = mock(BlogCommentsMapper.class);
        IBlogService blogService = mock(IBlogService.class);
        when(blogService.getById(999L)).thenReturn(null);
        BlogCommentsServiceImpl service = service(mapper, blogService, mock(DomainEventPublisher.class));
        UserHolder.saveUser(user(2002L));
        BlogCommentCreateDTO request = new BlogCommentCreateDTO();
        request.setBlogId(999L);
        request.setContent("好吃");

        Result result = service.createComment(request);

        assertFalse(result.getSuccess());
        assertEquals("博文不存在", result.getErrorMsg());
    }

    @Test
    void rejectsOutOfRangeStatusUpdates() {
        BlogCommentsServiceImpl service = service(
                mock(BlogCommentsMapper.class),
                mock(IBlogService.class),
                mock(DomainEventPublisher.class)
        );

        Result result = service.updateStatus(10L, 3);

        assertFalse(result.getSuccess());
        assertEquals("status 仅支持 0|1|2", result.getErrorMsg());
    }

    private static BlogCommentsServiceImpl service(
            BlogCommentsMapper mapper,
            IBlogService blogService,
            DomainEventPublisher publisher
    ) {
        return service(mapper, blogService, publisher, mock(BlogMapper.class));
    }

    private static BlogCommentsServiceImpl service(
            BlogCommentsMapper mapper,
            IBlogService blogService,
            DomainEventPublisher publisher,
            BlogMapper blogMapper
    ) {
        BlogCommentsServiceImpl service = new BlogCommentsServiceImpl();
        ReflectionTestUtils.setField(service, "baseMapper", mapper);
        ReflectionTestUtils.setField(service, "blogService", blogService);
        ReflectionTestUtils.setField(service, "blogMapper", blogMapper);
        ReflectionTestUtils.setField(service, "domainEventPublisher", publisher);
        return service;
    }

    private static UserDTO user(long id) {
        UserDTO user = new UserDTO();
        user.setId(id);
        user.setNickName("tester");
        user.setIcon("");
        return user;
    }
}
