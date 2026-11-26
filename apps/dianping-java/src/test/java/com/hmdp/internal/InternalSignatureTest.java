package com.hmdp.internal;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class InternalSignatureTest {

    @Test
    void buildsCanonicalPayloadInContractOrder() {
        assertEquals(
                "GET\n/internal/user/rate-limit-status\n1700000000000\nreq-1",
                InternalSignature.canonicalPayload(
                        "get",
                        "/internal/user/rate-limit-status",
                        "1700000000000",
                        "req-1"
                )
        );
    }

    @Test
    void signsTheKnownCrossLanguageVector() {
        assertEquals(
                "0f0386e441030c7082564b1eeaa05d022ef0e6e1d76866b1ca58e34b46912a1c",
                InternalSignature.sign(
                        "test-secret",
                        "GET\n/internal/user/rate-limit-status\n1700000000000\nreq-1"
                )
        );
    }

    @Test
    void comparesSignaturesWithoutTimingShortcut() {
        assertTrue(InternalSignature.matches("abc", "ABC"));
        assertFalse(InternalSignature.matches("abc", "abd"));
        assertFalse(InternalSignature.matches(null, "abc"));
    }

    @Test
    void acceptsOnlyUuidRequestIds() {
        assertTrue(InternalSignature.isValidRequestId("2f1c0d8e-9b3a-4a6e-8c1d-5e7f9a0b1c2d"));
        assertTrue(InternalSignature.isValidRequestId("2F1C0D8E-9B3A-4A6E-8C1D-5E7F9A0B1C2D"));
        assertFalse(InternalSignature.isValidRequestId(null));
        assertFalse(InternalSignature.isValidRequestId(""));
        assertFalse(InternalSignature.isValidRequestId(" "));
        assertFalse(InternalSignature.isValidRequestId("req-1"));
        assertFalse(InternalSignature.isValidRequestId("bad id with spaces"));
        assertFalse(InternalSignature.isValidRequestId(repeat('a', 129)));
    }

    private static String repeat(char value, int count) {
        StringBuilder builder = new StringBuilder(count);
        for (int i = 0; i < count; i++) {
            builder.append(value);
        }
        return builder.toString();
    }
}
