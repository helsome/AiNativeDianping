package com.hmdp.service.impl;

import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;
import com.hmdp.dto.Result;
import com.hmdp.entity.SeckillVoucher;
import com.hmdp.entity.Voucher;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.mapper.VoucherMapper;
import com.hmdp.service.ISeckillVoucherService;
import com.hmdp.service.IVoucherService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import javax.annotation.Resource;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;

import static com.hmdp.utils.RedisConstants.SECKILL_BEGIN_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_END_KEY;
import static com.hmdp.utils.RedisConstants.SECKILL_STOCK_KEY;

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
public class VoucherServiceImpl extends ServiceImpl<VoucherMapper, Voucher> implements IVoucherService {

    private static final int STATUS_ACTIVE = 1;

    @Resource
    private ISeckillVoucherService seckillVoucherService;

    @Autowired
    private StringRedisTemplate stringRedisTemplate;

    @Autowired
    private DomainEventPublisher domainEventPublisher;

    @Override
    public Result queryVoucherOfShop(Long shopId) {
        // 查询优惠券信息
        List<Voucher> vouchers = getBaseMapper().queryVoucherOfShop(shopId);
        // 返回结果
        return Result.ok(vouchers);
    }

    @Override
    @Transactional
    public Result addVoucher(Voucher voucher) {
        Result invalid = validateVoucherForEvent(voucher);
        if (invalid != null) {
            return invalid;
        }
        if (!save(voucher)) {
            return Result.fail("新增优惠券失败");
        }
        domainEventPublisher.voucherChanged(voucher, "created");
        return Result.ok(String.valueOf(voucher.getId()));
    }

    @Override
    @Transactional
    public Result updateVoucher(Voucher voucher) {
        if (voucher == null || voucher.getId() == null) {
            return Result.fail("优惠券id不能为空");
        }
        Voucher existing = getById(voucher.getId());
        if (existing == null) {
            return Result.fail("优惠券不存在");
        }
        if (voucher.getShopId() == null) {
            voucher.setShopId(existing.getShopId());
        }
        if (voucher.getShopId() == null) {
            return Result.fail("店铺id不能为空");
        }
        if (voucher.getStatus() != null && (voucher.getStatus() < 1 || voucher.getStatus() > 3)) {
            return Result.fail("status 仅支持 1|2|3");
        }
        int effectiveStatus = voucher.getStatus() != null
                ? voucher.getStatus()
                : (existing.getStatus() == null ? STATUS_ACTIVE : existing.getStatus());

        SeckillVoucher existingSeckill = seckillVoucherService.getById(voucher.getId());
        SeckillVoucher seckillUpdate = null;
        SeckillVoucher cacheConfig = null;
        if (existingSeckill != null) {
            Integer stock = voucher.getStock() == null ? existingSeckill.getStock() : voucher.getStock();
            LocalDateTime begin = voucher.getBeginTime() == null
                    ? existingSeckill.getBeginTime() : voucher.getBeginTime();
            LocalDateTime end = voucher.getEndTime() == null
                    ? existingSeckill.getEndTime() : voucher.getEndTime();
            if (touchesSeckill(voucher) || effectiveStatus == STATUS_ACTIVE) {
                Result invalid = validateSeckillConfig(stock, begin, end);
                if (invalid != null) {
                    return invalid;
                }
            }
            cacheConfig = new SeckillVoucher()
                    .setVoucherId(existingSeckill.getVoucherId())
                    .setStock(stock)
                    .setBeginTime(begin)
                    .setEndTime(end);
            if (touchesSeckill(voucher)) {
                seckillUpdate = cacheConfig;
            }
        }
        if (seckillUpdate != null && !seckillVoucherService.updateById(seckillUpdate)) {
            throw new IllegalStateException("更新秒杀配置失败");
        }
        if (!updateById(voucher)) {
            throw new IllegalStateException("更新优惠券失败");
        }
        // Register the cache transition first: after commit the Redis state is corrected before
        // any voucher.changed listener can observe the new database state.
        if (cacheConfig != null) {
            if (effectiveStatus == STATUS_ACTIVE) {
                scheduleSeckillCache(cacheConfig);
            } else {
                scheduleSeckillCacheDeletion(voucher.getId());
            }
        }
        domainEventPublisher.voucherChanged(voucher, "updated");
        return Result.ok();
    }

    @Override
    @Transactional
    public Result addSeckillVoucher(Voucher voucher) {
        Result invalid = validateVoucherForEvent(voucher);
        if (invalid != null) {
            return invalid;
        }
        int status = voucher.getStatus() == null ? STATUS_ACTIVE : voucher.getStatus();
        voucher.setStatus(status);
        Result seckillInvalid = validateSeckillConfig(voucher.getStock(), voucher.getBeginTime(), voucher.getEndTime());
        if (seckillInvalid != null) {
            return seckillInvalid;
        }
        if (!save(voucher)) {
            return Result.fail("新增优惠券失败");
        }
        SeckillVoucher seckillVoucher = new SeckillVoucher()
                .setVoucherId(voucher.getId())
                .setStock(voucher.getStock())
                .setBeginTime(voucher.getBeginTime())
                .setEndTime(voucher.getEndTime());
        if (!seckillVoucherService.save(seckillVoucher)) {
            throw new IllegalStateException("新增秒杀配置失败");
        }
        // An off-shelf/expired voucher must never become purchasable just because the seckill row
        // exists. Only an active voucher seeds stock/begin/end; otherwise any stale keys are removed.
        if (status == STATUS_ACTIVE) {
            scheduleSeckillCache(seckillVoucher);
        } else {
            scheduleSeckillCacheDeletion(voucher.getId());
        }
        domainEventPublisher.voucherChanged(voucher, "seckill_configured");
        return Result.ok(String.valueOf(voucher.getId()));
    }

    private static boolean touchesSeckill(Voucher voucher) {
        return voucher.getStock() != null
                || voucher.getBeginTime() != null
                || voucher.getEndTime() != null;
    }

    private static Result validateVoucherForEvent(Voucher voucher) {
        if (voucher == null) {
            return Result.fail("优惠券信息不能为空");
        }
        if (voucher.getShopId() == null) {
            return Result.fail("店铺id不能为空");
        }
        if (voucher.getStatus() != null && (voucher.getStatus() < 1 || voucher.getStatus() > 3)) {
            return Result.fail("status 仅支持 1|2|3");
        }
        return null;
    }

    private static Result validateSeckillConfig(Integer stock, LocalDateTime begin, LocalDateTime end) {
        if (stock == null || stock < 0) {
            return Result.fail("秒杀库存不合法");
        }
        if (begin == null || end == null || !end.isAfter(begin)) {
            return Result.fail("秒杀时间不合法");
        }
        return null;
    }

    private void scheduleSeckillCache(SeckillVoucher seckill) {
        Long voucherId = seckill.getVoucherId();
        Integer stock = seckill.getStock();
        LocalDateTime begin = seckill.getBeginTime();
        LocalDateTime end = seckill.getEndTime();
        afterCommit(() -> {
            String id = String.valueOf(voucherId);
            try {
                stringRedisTemplate.opsForValue().set(SECKILL_STOCK_KEY + id, String.valueOf(stock));
                stringRedisTemplate.opsForValue().set(
                        SECKILL_BEGIN_KEY + id,
                        String.valueOf(begin.toInstant(ZoneOffset.UTC).toEpochMilli())
                );
                stringRedisTemplate.opsForValue().set(
                        SECKILL_END_KEY + id,
                        String.valueOf(end.toInstant(ZoneOffset.UTC).toEpochMilli())
                );
            } catch (Exception e) {
                log.error("Failed to refresh seckill cache for voucher {}", voucherId, e);
            }
        });
    }

    private void scheduleSeckillCacheDeletion(Long voucherId) {
        afterCommit(() -> {
            String id = String.valueOf(voucherId);
            try {
                stringRedisTemplate.delete(Arrays.asList(
                        SECKILL_STOCK_KEY + id,
                        SECKILL_BEGIN_KEY + id,
                        SECKILL_END_KEY + id
                ));
            } catch (Exception e) {
                log.error("Failed to remove seckill cache for voucher {}", voucherId, e);
            }
        });
    }

    private static void afterCommit(Runnable action) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    action.run();
                }
            });
        } else {
            action.run();
        }
    }
}
