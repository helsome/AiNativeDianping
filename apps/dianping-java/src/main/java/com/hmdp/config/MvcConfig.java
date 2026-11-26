package com.hmdp.config;

import com.hmdp.internal.InternalMutationAuthInterceptor;
import com.hmdp.internal.InternalServiceAuthInterceptor;
import com.hmdp.utils.LoginInterceptor;
import com.hmdp.utils.RefreshTokenInterceptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
@Configuration
public class MvcConfig implements WebMvcConfigurer {
    @Autowired
    private StringRedisTemplate stringRedisTemplate;

    @Autowired
    private InternalServiceAuthInterceptor internalServiceAuthInterceptor;

    @Autowired
    private InternalMutationAuthInterceptor internalMutationAuthInterceptor;

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(new RefreshTokenInterceptor(stringRedisTemplate)).order(0);

        registry.addInterceptor(internalServiceAuthInterceptor)
                .addPathPatterns("/internal/**")
                .order(1);

        // Exact mutating admin writes only; public GET /shop/search and /voucher/list stay open.
        registry.addInterceptor(internalMutationAuthInterceptor)
                .addPathPatterns("/shop", "/shop/", "/voucher", "/voucher/", "/voucher/seckill", "/voucher/seckill/")
                .order(1);

        registry.addInterceptor(new LoginInterceptor()).
                excludePathPatterns("/user/login",
                                    "/user/code",
                                    "/blog/hot",
                                    "/blog-comments/of/blog/**",
                                    "/shop/**",
                                    "/shop-type/**",
                                    "/upload/**",
                                    "/voucher/**",
                                    "/internal/**").order(2);
    }
}
