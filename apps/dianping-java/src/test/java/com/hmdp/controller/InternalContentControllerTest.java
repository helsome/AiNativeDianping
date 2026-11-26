package com.hmdp.controller;

import com.hmdp.dto.Result;
import com.hmdp.entity.Blog;
import com.hmdp.entity.BlogComments;
import com.hmdp.service.IBlogService;
import com.hmdp.service.IBlogCommentsService;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;
import org.springframework.test.util.ReflectionTestUtils;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class InternalContentControllerTest {
    @Test
    void returnsAuthoritativeBlogAndEnvelopeNotFound() {
        IBlogService service = mock(IBlogService.class);
        InternalBlogController controller = new InternalBlogController();
        ReflectionTestUtils.setField(controller, "blogService", service);
        Blog blog = new Blog();
        blog.setId(101L);
        blog.setContent("真实笔记正文");
        when(service.getById(101L)).thenReturn(blog);
        ResponseEntity<Result> found = controller.getById(101L);
        assertEquals(200, found.getStatusCodeValue());
        assertTrue(found.getBody().getSuccess());
        assertSame(blog, found.getBody().getData());
        ResponseEntity<Result> missing = controller.getById(999L);
        assertEquals(404, missing.getStatusCodeValue());
        assertFalse(missing.getBody().getSuccess());
        assertNotNull(missing.getBody().getErrorMsg());
    }

    @Test
    void returnsAuthoritativeCommentAndEnvelopeNotFound() {
        IBlogCommentsService service = mock(IBlogCommentsService.class);
        InternalBlogCommentsController controller = new InternalBlogCommentsController();
        ReflectionTestUtils.setField(controller, "blogCommentsService", service);
        BlogComments comment = new BlogComments();
        comment.setId(102L);
        comment.setContent("真实评论正文");
        when(service.getById(102L)).thenReturn(comment);
        ResponseEntity<Result> found = controller.getById(102L);
        assertEquals(200, found.getStatusCodeValue());
        assertTrue(found.getBody().getSuccess());
        assertSame(comment, found.getBody().getData());
        ResponseEntity<Result> missing = controller.getById(999L);
        assertEquals(404, missing.getStatusCodeValue());
        assertFalse(missing.getBody().getSuccess());
        assertNotNull(missing.getBody().getErrorMsg());
    }
}
