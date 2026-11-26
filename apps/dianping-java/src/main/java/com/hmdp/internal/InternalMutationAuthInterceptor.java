package com.hmdp.internal;

import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Requires the internal HMAC signature for mutating admin writes on exact shop and voucher paths.
 * Read-only endpoints such as GET /shop/search and GET /voucher/list/{shopId} stay public.
 */
@Component
public class InternalMutationAuthInterceptor implements HandlerInterceptor {

    private static final Set<String> MUTATING_METHODS = new HashSet<>(Arrays.asList(
            "POST", "PUT", "PATCH", "DELETE"
    ));

    private static final Set<String> PROTECTED_PATHS = new HashSet<>(Arrays.asList(
            "/shop", "/voucher", "/voucher/seckill"
    ));

    private final InternalRequestAuthenticator authenticator;

    public InternalMutationAuthInterceptor(InternalRequestAuthenticator authenticator) {
        this.authenticator = authenticator;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
        if (!protects(request.getMethod(), request.getRequestURI())) {
            return true;
        }
        return authenticator.authenticate(request, response);
    }

    static boolean protects(String method, String path) {
        if (method == null || path == null) {
            return false;
        }
        return MUTATING_METHODS.contains(method.toUpperCase(Locale.ROOT))
                && PROTECTED_PATHS.contains(normalizePath(path));
    }

    static String normalizePath(String path) {
        int cut = path.length();
        int matrixParameter = path.indexOf(';');
        if (matrixParameter >= 0) {
            cut = Math.min(cut, matrixParameter);
        }
        // Servlet containers may expose the raw URI, so treat an encoded semicolon the same way.
        int encodedMatrixParameter = encodedSemicolonIndex(path);
        if (encodedMatrixParameter >= 0) {
            cut = Math.min(cut, encodedMatrixParameter);
        }
        if (cut < path.length()) {
            path = path.substring(0, cut);
        }
        if (path.length() > 1 && path.endsWith("/")) {
            return path.substring(0, path.length() - 1);
        }
        return path;
    }

    private static int encodedSemicolonIndex(String path) {
        for (int index = 0; index + 3 <= path.length(); index++) {
            if (path.charAt(index) == '%'
                    && path.regionMatches(true, index, "%3b", 0, 3)) {
                return index;
            }
        }
        return -1;
    }
}
