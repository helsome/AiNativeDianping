package com.hmdp.controller;

import com.hmdp.dto.Result;
import com.hmdp.entity.Blog;
import com.hmdp.service.IBlogService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.annotation.Resource;

@RestController
@RequestMapping("/internal/blog")
public class InternalBlogController {

    @Resource
    private IBlogService blogService;

    @GetMapping("/{id}")
    public ResponseEntity<Result> getById(@PathVariable("id") Long id) {
        Blog blog = blogService.getById(id);
        return blog == null
                ? ResponseEntity.status(404).body(Result.fail("笔记不存在"))
                : ResponseEntity.ok(Result.ok(blog));
    }
}
