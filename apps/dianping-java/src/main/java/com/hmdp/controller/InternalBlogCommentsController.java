package com.hmdp.controller;

import com.hmdp.dto.CommentStatusUpdateDTO;
import com.hmdp.dto.MerchantReplyCreateDTO;
import com.hmdp.dto.Result;
import com.hmdp.entity.BlogComments;
import com.hmdp.service.IBlogCommentsService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import javax.annotation.Resource;

/**
 * HMAC-authenticated endpoints for comment moderation and merchant replies.
 */
@RestController
@RequestMapping("/internal/blog-comments")
public class InternalBlogCommentsController {

    @Resource
    private IBlogCommentsService blogCommentsService;

    @GetMapping("/{id}")
    public ResponseEntity<Result> getById(@PathVariable("id") Long id) {
        BlogComments comment = blogCommentsService.getById(id);
        return comment == null
                ? ResponseEntity.status(404).body(Result.fail("评论不存在"))
                : ResponseEntity.ok(Result.ok(comment));
    }

    @PostMapping("/merchant-reply")
    public Result createMerchantReply(@RequestBody MerchantReplyCreateDTO request) {
        return blogCommentsService.createMerchantReply(request);
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<Result> handleStatus(ResponseStatusException error) {
        return ResponseEntity.status(error.getStatus()).body(Result.fail(error.getReason()));
    }

    @PatchMapping("/{id}/status")
    public Result updateStatus(
            @PathVariable("id") Long id,
            @RequestBody(required = false) CommentStatusUpdateDTO request
    ) {
        return blogCommentsService.updateStatus(id, request == null ? null : request.getStatus());
    }
}
