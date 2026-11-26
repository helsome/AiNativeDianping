package com.hmdp.internal;

import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import java.io.IOException;

/**
 * Guards every /internal/** request with the shared HMAC contract.
 */
@Component
public class InternalServiceAuthInterceptor implements HandlerInterceptor {

    private final InternalRequestAuthenticator authenticator;

    public InternalServiceAuthInterceptor(InternalRequestAuthenticator authenticator) {
        this.authenticator = authenticator;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
        return authenticator.authenticate(request, response);
    }
}
