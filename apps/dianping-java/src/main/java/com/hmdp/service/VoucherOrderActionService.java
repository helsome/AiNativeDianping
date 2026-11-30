package com.hmdp.service;

import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.SeckillVoucher;
import com.hmdp.entity.Voucher;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.mapper.SeckillVoucherMapper;
import com.hmdp.mapper.VoucherMapper;
import com.hmdp.mapper.VoucherOrderMapper;
import com.hmdp.utils.UserHolder;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Slf4j
@Service
public class VoucherOrderActionService {

    public enum Action {
        REDEEM(3), REFUND(6);

        private final int status;

        Action(int status) {
            this.status = status;
        }
    }

    private final VoucherOrderMapper orders;
    private final VoucherMapper vouchers;
    private final SeckillVoucherMapper seckillVouchers;
    private final SeckillStockCache stockCache;
    private final DomainEventPublisher events;

    public VoucherOrderActionService(
            VoucherOrderMapper orders,
            VoucherMapper vouchers,
            SeckillVoucherMapper seckillVouchers,
            SeckillStockCache stockCache,
            DomainEventPublisher events
    ) {
        this.orders = orders;
        this.vouchers = vouchers;
        this.seckillVouchers = seckillVouchers;
        this.stockCache = stockCache;
        this.events = events;
    }

    @Transactional
    public ResponseEntity<Result> apply(Long orderId, String idempotencyKey, Action action) {
        UserDTO user = UserHolder.getUser();
        if (user == null) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(Result.fail("请先登录"));
        }
        if (orderId == null || orderId <= 0
                || (idempotencyKey != null && !SeckillIdempotencyService.isUsableKey(idempotencyKey))) {
            return ResponseEntity.badRequest().body(Result.fail("订单号或幂等键不合法"));
        }
        Long userId = user.getId();
        VoucherOrder order = orders.lockOwnedOrder(orderId, userId);
        if (order == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Result.fail("订单不存在"));
        }

        int status = order.getStatus();
        // The authenticated order and terminal action identify a unique transition even across keys.
        if (status == action.status) {
            return ResponseEntity.ok(Result.ok(order));
        }
        if (status != 1 && status != 2) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Result.fail("当前订单状态不允许此操作"));
        }

        int updated = action == Action.REDEEM ? orders.redeem(orderId, userId) : orders.refund(orderId, userId);
        if (updated != 1) {
            throw new IllegalStateException("Order status changed while locked: " + orderId);
        }
        VoucherOrder completed = orders.selectById(orderId);
        if (action == Action.REDEEM) {
            events.orderRedeemed(completed);
        } else {
            restoreStock(order.getVoucherId());
            events.orderRefunded(completed);
        }
        return ResponseEntity.ok(Result.ok(completed));
    }

    private void restoreStock(Long voucherId) {
        if (seckillVouchers.restockRefund(voucherId) != 1) {
            Voucher voucher = vouchers.selectById(voucherId);
            if (voucher == null || Integer.valueOf(1).equals(voucher.getType())) {
                throw new IllegalStateException("Cannot restore stock for missing voucher configuration: " + voucherId);
            }
            return;
        }

        SeckillVoucher stock = seckillVouchers.selectById(voucherId);
        // Keep the lifetime one-user-one-voucher reservation. The durable refund version allows
        // the periodic cache reconciler to finish this step if the Java process or Redis fails.
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                try {
                    stockCache.applyRefund(stock);
                } catch (RuntimeException e) {
                    log.warn("Redis refund reconciliation will retry for voucher {}", voucherId, e);
                }
            }
        });
    }
}
