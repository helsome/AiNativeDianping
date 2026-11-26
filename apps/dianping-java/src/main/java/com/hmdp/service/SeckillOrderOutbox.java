package com.hmdp.service;

import com.hmdp.rebbitmq.MQSender;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.util.Set;

/**
 * Retry outbox for seckill order messages.
 *
 * <p>After the Lua script has reserved stock and marked the user, a failed {@code convertAndSend}
 * cannot be handled by rolling Redis back: the publish may have succeeded, and rolling back would
 * let the same user purchase twice. Instead the exact message is written to Redis under the order
 * id, indexed in a pending sorted set, and only removed after {@link MQSender} returns normally.
 * A bounded replay (startup plus a fixed delay) re-sends the same bytes. Duplicate delivery is
 * safe because tb_voucher_order has a unique (user_id, voucher_id) key and the consumer ignores an
 * order that already exists.</p>
 *
 * <p>If the retry record itself cannot be written and the publish also fails, the caller receives
 * {@link SeckillEffectUncertainException} instead of a clean failure, so the idempotency ledger is
 * not released and the user is told to query the order state.</p>
 */
@Slf4j
@Service
public class SeckillOrderOutbox {

    public static final String MESSAGE_KEY_PREFIX = "seckill:outbox:message:";
    public static final String PENDING_KEY = "seckill:outbox:pending";

    private final StringRedisTemplate stringRedisTemplate;
    private final MQSender mqSender;

    @Value("${hmdp.seckill.outbox-replay-batch-size:100}")
    private int replayBatchSize = 100;

    public SeckillOrderOutbox(StringRedisTemplate stringRedisTemplate, MQSender mqSender) {
        this.stringRedisTemplate = stringRedisTemplate;
        this.mqSender = mqSender;
    }

    public enum SendOutcome {
        /** The message was sent and the retry record cleared. */
        SENT,
        /** The message was sent but the retry record could not be persisted; nothing to replay. */
        SENT_UNTRACKED,
        /** The send failed but the retry record is durable; a later replay will try again. */
        RETAINED_FOR_RETRY
    }

    /**
     * Persists the message first, then publishes. The order id is the stable message identity.
     * Throws {@link SeckillEffectUncertainException} only when neither durability nor delivery
     * could be confirmed.
     */
    public SendOutcome send(long orderId, String message) {
        boolean persisted;
        try {
            persist(orderId, message);
            persisted = true;
        } catch (RuntimeException e) {
            log.error("Failed to persist seckill outbox record for order {}", orderId, e);
            persisted = false;
        }

        try {
            mqSender.sendSeckillMessage(message);
        } catch (RuntimeException e) {
            if (!persisted) {
                throw new SeckillEffectUncertainException(
                        orderId,
                        "秒杀请求已受理，但下单消息状态不确定，请稍后查询订单 " + orderId,
                        e
                );
            }
            log.warn("Seckill message send failed for order {}; retained in outbox for retry", orderId, e);
            return SendOutcome.RETAINED_FOR_RETRY;
        }

        if (persisted) {
            try {
                clear(orderId);
            } catch (RuntimeException e) {
                // Leaving the record behind only causes a duplicate-safe replay.
                log.warn("Failed to clear seckill outbox record for order {}; replay may duplicate", orderId, e);
            }
        }
        return persisted ? SendOutcome.SENT : SendOutcome.SENT_UNTRACKED;
    }

    public void persist(long orderId, String message) {
        String messageKey = messageKey(orderId);
        stringRedisTemplate.opsForValue().set(messageKey, message);
        try {
            stringRedisTemplate.opsForZSet().add(PENDING_KEY, String.valueOf(orderId), System.currentTimeMillis());
        } catch (RuntimeException e) {
            // Do not leave a message without its pending index.
            try {
                stringRedisTemplate.delete(messageKey);
            } catch (RuntimeException cleanupFailure) {
                log.warn("Failed to clean up orphan seckill outbox message for order {}", orderId, cleanupFailure);
            }
            throw e;
        }
    }

    public void clear(long orderId) {
        stringRedisTemplate.delete(messageKey(orderId));
        stringRedisTemplate.opsForZSet().remove(PENDING_KEY, String.valueOf(orderId));
    }

    /**
     * Re-sends up to {@code batchSize} pending messages using the exact stored JSON.
     *
     * @return the number of messages whose send returned successfully
     */
    public int replayPending(int batchSize) {
        if (batchSize < 1) {
            return 0;
        }
        Set<String> orderIds = stringRedisTemplate.opsForZSet().range(PENDING_KEY, 0, batchSize - 1L);
        if (orderIds == null || orderIds.isEmpty()) {
            return 0;
        }
        int sent = 0;
        for (String orderId : orderIds) {
            String message = stringRedisTemplate.opsForValue().get(messageKey(orderId));
            if (message == null) {
                // The message key expired or was already cleared; drop the stale index entry.
                stringRedisTemplate.opsForZSet().remove(PENDING_KEY, orderId);
                continue;
            }
            try {
                mqSender.sendSeckillMessage(message);
                clear(parseOrderId(orderId));
                sent++;
            } catch (RuntimeException e) {
                log.warn("Seckill outbox replay failed for order {}; will retry", orderId, e);
            }
        }
        return sent;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void replayOnStartup() {
        replaySafely();
    }

    @Scheduled(fixedDelayString = "${hmdp.seckill.outbox-replay-interval-ms:30000}")
    public void replaySafely() {
        try {
            int sent = replayPending(replayBatchSize);
            if (sent > 0) {
                log.info("Replayed {} seckill outbox message(s)", sent);
            }
        } catch (RuntimeException e) {
            log.error("Seckill outbox replay failed; will retry on the next cycle", e);
        }
    }

    static String messageKey(long orderId) {
        return MESSAGE_KEY_PREFIX + orderId;
    }

    static String messageKey(String orderId) {
        return MESSAGE_KEY_PREFIX + orderId;
    }

    private static long parseOrderId(String orderId) {
        try {
            return Long.parseLong(orderId);
        } catch (NumberFormatException e) {
            throw new IllegalStateException("Invalid seckill outbox order id: " + orderId, e);
        }
    }
}
