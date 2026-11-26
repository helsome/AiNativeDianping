package com.hmdp.internal;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Cross-language HMAC-SHA256 contract for internal service calls.
 *
 * <p>The canonical payload is exactly:
 * {@code METHOD + "\n" + PATH + "\n" + X-Timestamp + "\n" + X-Request-Id}.
 * METHOD is upper-cased and PATH is the servlet request URI (query string excluded).
 * X-Timestamp is epoch milliseconds. The signature is lower-case hex.
 * Request ids are UUIDs so the event envelope can carry them losslessly.</p>
 */
public final class InternalSignature {

    public static final String HEADER_SIGNATURE = "X-Internal-Service-Sig";
    public static final String HEADER_TIMESTAMP = "X-Timestamp";
    public static final String HEADER_REQUEST_ID = "X-Request-Id";
    public static final long DEFAULT_WINDOW_MILLIS = 5 * 60 * 1000L;

    private static final Pattern REQUEST_ID_PATTERN = Pattern.compile(
            "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
    );

    private InternalSignature() {
    }

    public static String canonicalPayload(String method, String path, String timestamp, String requestId) {
        return method.toUpperCase(Locale.ROOT) + "\n" + path + "\n" + timestamp + "\n" + requestId;
    }

    public static String sign(String secret, String canonicalPayload) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] digest = mac.doFinal(canonicalPayload.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte value : digest) {
                hex.append(String.format("%02x", value & 0xFF));
            }
            return hex.toString();
        } catch (Exception e) {
            throw new IllegalStateException("Unable to compute HMAC-SHA256 signature", e);
        }
    }

    public static boolean matches(String expectedHex, String providedHex) {
        if (expectedHex == null || providedHex == null) {
            return false;
        }
        return MessageDigest.isEqual(
                expectedHex.getBytes(StandardCharsets.US_ASCII),
                providedHex.trim().toLowerCase(Locale.ROOT).getBytes(StandardCharsets.US_ASCII)
        );
    }

    public static boolean isValidRequestId(String requestId) {
        return requestId != null && REQUEST_ID_PATTERN.matcher(requestId).matches();
    }
}
