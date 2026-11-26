package com.hmdp.controller;

import com.hmdp.dto.Result;
import com.hmdp.service.RateLimitStatusService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import javax.annotation.Resource;

/**
 * Internal HMAC-only read-only troubleshooting surface.
 */
@RestController
@RequestMapping("/internal/user")
public class InternalUserController {

    @Resource
    private RateLimitStatusService rateLimitStatusService;

    @GetMapping("/rate-limit-status")
    public Result rateLimitStatus(@RequestParam("identifier") String identifier) {
        return rateLimitStatusService.status(identifier);
    }
}
