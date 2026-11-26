package com.hmdp.service.impl;

import com.alibaba.fastjson.JSON;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.internal.RequestIdFilter;
import com.hmdp.mapper.VoucherOrderMapper;
import com.hmdp.service.IVoucherOrderService;
import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;
import com.hmdp.service.SeckillEffectUncertainException;
import com.hmdp.service.SeckillIdempotencyService;
import com.hmdp.service.SeckillOrderOutbox;
import com.hmdp.service.SeckillRateLimiter;
import com.hmdp.utils.RedisIdWorker;
import com.hmdp.utils.UserHolder;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Service;

import javax.annotation.Resource;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.TimeUnit;

import static com.hmdp.utils.RedisConstants.SECKILL_ORDER_KEY;

/**
 * <p>
 *  服务实现类
 * </p>
 *
 * @author 虎哥
 * @since 2021-12-22
 */
@Slf4j
@Service
public class VoucherOrderServiceImpl extends ServiceImpl<VoucherOrderMapper, VoucherOrder> implements IVoucherOrderService {
    @Resource
    private RedisIdWorker redisIdWorker;
    @Resource
    private SeckillOrderOutbox seckillOrderOutbox;
    @Resource
    private SeckillRateLimiter rateLimiter;
    @Resource
    private SeckillIdempotencyService idempotencyService;

    @Resource
    private StringRedisTemplate stringRedisTemplate;

    /**
     * How long a concurrent request with the same idempotency key waits for the first request to
     * publish its order id before giving up.
     */
    @Value("${hmdp.seckill.idempotency-wait-ms:1000}")
    private long idempotencyWaitMillis = 1000L;

    private static final long IDEMPOTENCY_POLL_INTERVAL_MILLIS = 25L;

    //lua脚本
    private static final DefaultRedisScript<Long> SECKILL_SCRIPT;

    static {
        SECKILL_SCRIPT = new DefaultRedisScript<>();
        SECKILL_SCRIPT.setLocation(new ClassPathResource("seckill.lua"));
        SECKILL_SCRIPT.setResultType(Long.class);
    }

    @Override
    public Result seckillVoucher(Long voucherId) {
        return seckillVoucher(voucherId, null);
    }

    @Override
    public Result seckillVoucher(Long voucherId, String idempotencyKey) {
        Long userId = currentUserId();
        if (userId == null) {
            return Result.fail("请先登录");
        }
        if (idempotencyKey != null && !idempotencyKey.trim().isEmpty() && idempotencyKey.length() > 128) {
            return Result.fail("X-Idempotency-Key 不能超过128个字符");
        }

        boolean useIdempotency = SeckillIdempotencyService.isUsableKey(idempotencyKey);
        if (useIdempotency) {
            String existingOrderId = idempotencyService.findOrder(voucherId, userId, idempotencyKey);
            if (existingOrderId != null) {
                return Result.ok(existingOrderId);
            }
            // The ledger result may have expired while the Redis purchase marker survived. MySQL
            // is authoritative, so query it even when the marker is present and repair both the
            // marker and the idempotency record before touching Lua.
            Result recovered = recoverPersistedOrder(voucherId, userId, idempotencyKey);
            if (recovered != null) {
                return recovered;
            }
            if (!idempotencyService.reserve(voucherId, userId, idempotencyKey)) {
                existingOrderId = awaitOrder(voucherId, userId, idempotencyKey);
                if (existingOrderId != null) {
                    return Result.ok(existingOrderId);
                }
                return Result.fail("相同幂等键的请求正在处理中，请稍后重试");
            }
        } else if (!hasPurchaseMarker(voucherId, userId)) {
            // Redis markers can disappear after a flush or restart; MySQL is authoritative.
            Result recovered = recoverPersistedOrder(voucherId, userId, null);
            if (recovered != null) {
                return recovered;
            }
        }

        Result result;
        try {
            result = doSeckill(voucherId, userId);
        } catch (SeckillEffectUncertainException e) {
            // Lua already reserved stock and the marker. Never release the idempotency key; keep
            // it mapped to the order id so a retry is still idempotent even though this response
            // explicitly reports that the effect may not have completed.
            if (useIdempotency) {
                try {
                    idempotencyService.complete(voucherId, userId, idempotencyKey, e.getOrderId());
                } catch (RuntimeException ledgerFailure) {
                    log.error("Failed to retain uncertain seckill idempotency key for order {}",
                            e.getOrderId(), ledgerFailure);
                }
            }
            return new Result(false, e.getMessage(), String.valueOf(e.getOrderId()), null);
        } catch (RuntimeException e) {
            if (useIdempotency) {
                idempotencyService.release(voucherId, userId, idempotencyKey);
            }
            throw e;
        }

        if (useIdempotency) {
            if (Boolean.TRUE.equals(result.getSuccess()) && result.getData() instanceof String) {
                idempotencyService.complete(
                        voucherId,
                        userId,
                        idempotencyKey,
                        Long.parseLong((String) result.getData())
                );
            } else {
                idempotencyService.release(voucherId, userId, idempotencyKey);
            }
        }
        return result;
    }

    private boolean hasPurchaseMarker(Long voucherId, Long userId) {
        return Boolean.TRUE.equals(stringRedisTemplate.opsForSet().isMember(
                SECKILL_ORDER_KEY + voucherId, userId.toString()));
    }

    /**
     * Queries the authoritative order table, restores the Redis purchase marker, and (when an
     * idempotency key is supplied) completes the ledger with the original order id.
     * Returns a terminal {@link Result} only when an order already exists.
     */
    private Result recoverPersistedOrder(Long voucherId, Long userId, String idempotencyKey) {
        VoucherOrder existing = findPersistedOrder(voucherId, userId);
        if (existing == null) {
            return null;
        }
        stringRedisTemplate.opsForSet().add(SECKILL_ORDER_KEY + voucherId, userId.toString());
        if (idempotencyKey != null) {
            // Refresh the ledger too: the caller's previous result may have expired.
            idempotencyService.complete(voucherId, userId, idempotencyKey, existing.getId());
            return Result.ok(String.valueOf(existing.getId()));
        }
        return Result.fail("该用户重复下单");
    }

    private VoucherOrder findPersistedOrder(Long voucherId, Long userId) {
        List<VoucherOrder> orders = getBaseMapper().selectList(new QueryWrapper<VoucherOrder>()
                .eq("voucher_id", voucherId)
                .eq("user_id", userId)
                .last("LIMIT 1"));
        return orders == null || orders.isEmpty() ? null : orders.get(0);
    }

    /**
     * Bounded wait for the request that owns an idempotency key to finish. This turns the common
     * client retry race into the same successful response instead of a transient failure.
     */
    private String awaitOrder(Long voucherId, Long userId, String idempotencyKey) {
        long deadline = System.currentTimeMillis() + Math.max(0L, idempotencyWaitMillis);
        String existingOrderId = idempotencyService.findOrder(voucherId, userId, idempotencyKey);
        while (existingOrderId == null && System.currentTimeMillis() < deadline) {
            try {
                Thread.sleep(IDEMPOTENCY_POLL_INTERVAL_MILLIS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return null;
            }
            existingOrderId = idempotencyService.findOrder(voucherId, userId, idempotencyKey);
        }
        return existingOrderId;
    }

    private Result doSeckill(Long voucherId, Long userId) {
        //令牌桶算法 限流
        if (!rateLimiter.tryAcquire(1000, TimeUnit.MILLISECONDS)) {
            return Result.fail("目前网络正忙，请重试");
        }
        //1.执行lua脚本
        Long r = stringRedisTemplate.execute(
                SECKILL_SCRIPT,
                Collections.emptyList(),
                voucherId.toString(),
                userId.toString(),
                String.valueOf(System.currentTimeMillis())
        );
        if (r == null) {
            return Result.fail("秒杀服务暂不可用");
        }
        int result = r.intValue();
        if (result != 0) {
            switch (result) {
                case 1:
                    return Result.fail("库存不足");
                case 2:
                    return Result.fail("该用户重复下单");
                case 3:
                    return Result.fail("秒杀尚未开始");
                case 4:
                    return Result.fail("秒杀已经结束");
                default:
                    return Result.fail("秒杀配置不存在");
            }
        }
        //2.2为0代表有购买资格,将下单信息保存到阻塞队列

        //2.3创建订单
        VoucherOrder voucherOrder = new VoucherOrder();
        //2.4订单id
        long orderId = redisIdWorker.nextId("order");
        voucherOrder.setId(orderId);
        //2.5用户id
        voucherOrder.setUserId(userId);
        //2.6代金卷id
        voucherOrder.setVoucherId(voucherId);
        //2.6.1 显式携带 HTTP request id，避免消费者线程依赖 MDC 传递
        voucherOrder.setRequestId(MDC.get(RequestIdFilter.MDC_KEY));

        //2.7 Persist a retry record, then publish. The outbox keeps the exact message under the
        // order id and only clears it after the publish call returns successfully.
        seckillOrderOutbox.send(orderId, JSON.toJSONString(voucherOrder));


        //2.7 返回订单id
        return Result.ok(String.valueOf(orderId));
    }

    @Override
    public Result queryOrder(Long orderId) {
        Long userId = currentUserId();
        if (userId == null) {
            return Result.fail("请先登录");
        }
        if (orderId == null) {
            return Result.fail("orderId 不能为空");
        }
        VoucherOrder order = getById(orderId);
        if (order == null || !userId.equals(order.getUserId())) {
            return Result.fail("订单不存在");
        }
        return Result.ok(order);
    }

    @Override
    public Result queryMyOrders(Integer current, Integer size, Integer status) {
        Long userId = currentUserId();
        if (userId == null) {
            return Result.fail("请先登录");
        }
        int currentPage = current == null ? 1 : current;
        int pageSize = size == null ? 10 : size;
        if (currentPage < 1 || pageSize < 1 || pageSize > 50) {
            return Result.fail("分页参数不合法");
        }
        if (status != null && (status < 1 || status > 6)) {
            return Result.fail("status 仅支持 1-6");
        }
        Page<VoucherOrder> page = query()
                .eq("user_id", userId)
                .eq(status != null, "status", status)
                .orderByDesc("create_time")
                .page(new Page<>(currentPage, pageSize));
        return Result.ok(page.getRecords(), page.getTotal());
    }

    private static Long currentUserId() {
        UserDTO user = UserHolder.getUser();
        return user == null ? null : user.getId();
    }
}
