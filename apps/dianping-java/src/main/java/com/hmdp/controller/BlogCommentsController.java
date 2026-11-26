package com.hmdp.controller;


import com.hmdp.dto.BlogCommentCreateDTO;
import com.hmdp.dto.Result;
import com.hmdp.service.IBlogCommentsService;
import org.springframework.web.bind.annotation.*;

import javax.annotation.Resource;

/**
 * <p>
 *  前端控制器
 * </p>
 *
 * @author 虎哥
 * @since 2021-12-22
 */
@RestController
@RequestMapping("/blog-comments")
public class BlogCommentsController {

    @Resource
    private IBlogCommentsService blogCommentsService;

    @GetMapping("/of/blog/{blogId}")
    public Result queryByBlog(
            @PathVariable("blogId") Long blogId,
            @RequestParam(value = "current", defaultValue = "1") Integer current,
            @RequestParam(value = "size", defaultValue = "10") Integer size
    ) {
        return blogCommentsService.queryByBlog(blogId, current, size);
    }

    @PostMapping
    public Result saveComment(@RequestBody BlogCommentCreateDTO request) {
        return blogCommentsService.createComment(request);
    }
}
