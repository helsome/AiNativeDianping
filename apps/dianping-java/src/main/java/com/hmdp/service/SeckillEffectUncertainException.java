package com.hmdp.service;

/**
 * Raised when the seckill Lua reservation succeeded but the order message could neither be
 * persisted for retry nor sent. The effect may or may not have happened, so callers must not
 * release the idempotency reservation or tell the user the request failed cleanly.
 */
public class SeckillEffectUncertainException extends RuntimeException {

    private final long orderId;

    public SeckillEffectUncertainException(long orderId, String message, Throwable cause) {
        super(message, cause);
        this.orderId = orderId;
    }

    public long getOrderId() {
        return orderId;
    }
}
