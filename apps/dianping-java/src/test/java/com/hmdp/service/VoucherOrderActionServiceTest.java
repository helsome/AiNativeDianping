package com.hmdp.service;

import com.hmdp.dto.UserDTO;
import com.hmdp.entity.SeckillVoucher;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.mapper.SeckillVoucherMapper;
import com.hmdp.mapper.VoucherMapper;
import com.hmdp.mapper.VoucherOrderMapper;
import com.hmdp.utils.UserHolder;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static com.hmdp.service.VoucherOrderActionService.Action.REDEEM;
import static com.hmdp.service.VoucherOrderActionService.Action.REFUND;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class VoucherOrderActionServiceTest {
    private final VoucherOrderMapper orders = mock(VoucherOrderMapper.class);
    private final SeckillVoucherMapper seckill = mock(SeckillVoucherMapper.class);
    private final SeckillStockCache cache = mock(SeckillStockCache.class);
    private final DomainEventPublisher events = mock(DomainEventPublisher.class);
    private final VoucherOrderActionService service = new VoucherOrderActionService(
            orders, mock(VoucherMapper.class), seckill, cache, events);

    @BeforeEach
    void login() {
        UserDTO user = new UserDTO();
        user.setId(5L);
        UserHolder.saveUser(user);
    }

    @AfterEach
    void teardown() {
        UserHolder.removeUser();
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void nonOwnerGetsNotFound() {
        assertEquals(HttpStatus.NOT_FOUND, service.apply(7L, "key", REFUND).getStatusCode());
        verify(orders).lockOwnedOrder(7L, 5L);
        verifyNoInteractions(seckill, cache, events);
    }

    @Test
    void refundCannotChangeARedeemedOrder() {
        when(orders.lockOwnedOrder(7L, 5L)).thenReturn(order(3));

        assertEquals(HttpStatus.CONFLICT, service.apply(7L, "key", REFUND).getStatusCode());
        verifyNoInteractions(seckill, cache, events);
    }

    @Test
    void redeemReturnsPersistedReceiptAndEnqueuesOneEventAcrossRetries() {
        VoucherOrder redeemed = order(3);
        when(orders.lockOwnedOrder(7L, 5L)).thenReturn(order(1), redeemed);
        when(orders.redeem(7L, 5L)).thenReturn(1);
        when(orders.selectById(7L)).thenReturn(redeemed);

        assertSame(redeemed, service.apply(7L, "key", REDEEM).getBody().getData());
        assertSame(redeemed, service.apply(7L, "key", REDEEM).getBody().getData());
        verify(orders).redeem(7L, 5L);
        verify(events).orderRedeemed(redeemed);
        verifyNoInteractions(seckill, cache);
    }

    @Test
    void refundsPersistStockAndEventBeforeCommitAndApplyTheCacheOnceAfterCommit() {
        VoucherOrder refunded = order(6);
        SeckillVoucher restocked = new SeckillVoucher().setVoucherId(9L).setStock(3).setRefundStockVersion(2L);
        when(orders.lockOwnedOrder(7L, 5L)).thenReturn(order(2), refunded);
        when(orders.refund(7L, 5L)).thenReturn(1);
        when(orders.selectById(7L)).thenReturn(refunded);
        when(seckill.restockRefund(9L)).thenReturn(1);
        when(seckill.selectById(9L)).thenReturn(restocked);
        TransactionSynchronizationManager.initSynchronization();

        assertSame(refunded, service.apply(7L, "key", REFUND).getBody().getData());
        assertSame(refunded, service.apply(7L, "different-key", REFUND).getBody().getData());
        verify(orders).refund(7L, 5L);
        verify(seckill).restockRefund(9L);
        verify(events).orderRefunded(refunded);
        verifyNoInteractions(cache);

        TransactionSynchronizationManager.getSynchronizations().forEach(TransactionSynchronization::afterCommit);

        verify(cache).applyRefund(restocked);
    }

    private static VoucherOrder order(int status) {
        return new VoucherOrder().setId(7L).setUserId(5L).setVoucherId(9L).setStatus(status);
    }
}
