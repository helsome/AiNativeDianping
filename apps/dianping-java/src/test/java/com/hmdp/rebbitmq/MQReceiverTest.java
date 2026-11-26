package com.hmdp.rebbitmq;

import com.alibaba.fastjson.JSON;
import com.baomidou.mybatisplus.extension.conditions.query.QueryChainWrapper;
import com.baomidou.mybatisplus.extension.conditions.update.UpdateChainWrapper;
import com.hmdp.entity.SeckillVoucher;
import com.hmdp.entity.VoucherOrder;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.service.ISeckillVoucherService;
import com.hmdp.service.IVoucherOrderService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.amqp.AmqpRejectAndDontRequeueException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class MQReceiverTest {

    private static final String REQUEST_ID = "5d0f9b7a-3c1e-4a6b-9f2d-8e7c1a0b3d5f";

    private final IVoucherOrderService voucherOrderService = mock(IVoucherOrderService.class);
    private final ISeckillVoucherService seckillVoucherService = mock(ISeckillVoucherService.class);
    private final DomainEventPublisher domainEventPublisher = mock(DomainEventPublisher.class);
    private final MQReceiver receiver = new MQReceiver();

    @SuppressWarnings("unchecked")
    private final QueryChainWrapper<VoucherOrder> orderQuery = mock(QueryChainWrapper.class);
    @SuppressWarnings("unchecked")
    private final UpdateChainWrapper<SeckillVoucher> stockUpdate = mock(UpdateChainWrapper.class);

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        ReflectionTestUtils.setField(receiver, "voucherOrderService", voucherOrderService);
        ReflectionTestUtils.setField(receiver, "seckillVoucherService", seckillVoucherService);
        ReflectionTestUtils.setField(receiver, "domainEventPublisher", domainEventPublisher);

        when(voucherOrderService.query()).thenReturn(orderQuery);
        when(orderQuery.eq(anyString(), any())).thenReturn(orderQuery);
        when(orderQuery.count()).thenReturn(0);

        when(seckillVoucherService.update()).thenReturn(stockUpdate);
        when(stockUpdate.setSql(anyString())).thenReturn(stockUpdate);
        when(stockUpdate.eq(anyString(), any())).thenReturn(stockUpdate);
        when(stockUpdate.gt(anyString(), any())).thenReturn(stockUpdate);
    }

    @Test
    void ignoresRedeliveryWhenTheUniqueKeyRejectsTheInsert() {
        when(voucherOrderService.save(any(VoucherOrder.class)))
                .thenThrow(new DuplicateKeyException("uk_voucher_order_user_voucher"));

        assertDoesNotThrow(() -> receiver.receiveSeckillMessage(message()));

        verify(seckillVoucherService, never()).update();
        verify(domainEventPublisher, never()).orderCreated(any());
    }

    @Test
    void skipsOrdersThatAreAlreadyPersisted() {
        when(orderQuery.count()).thenReturn(1);

        receiver.receiveSeckillMessage(message());

        verify(voucherOrderService, never()).save(any(VoucherOrder.class));
        verify(seckillVoucherService, never()).update();
        verify(domainEventPublisher, never()).orderCreated(any());
    }

    @Test
    void decrementsStockAndPublishesOrderCreatedOnSuccess() {
        when(voucherOrderService.save(any(VoucherOrder.class))).thenReturn(true);
        when(stockUpdate.update()).thenReturn(true);

        receiver.receiveSeckillMessage(message());

        verify(stockUpdate).setSql("stock = stock-1");
        verify(stockUpdate).gt("stock", 0);
        ArgumentCaptor<VoucherOrder> order = ArgumentCaptor.forClass(VoucherOrder.class);
        verify(domainEventPublisher).orderCreated(order.capture());
        assertEquals(REQUEST_ID, order.getValue().getRequestId());
    }

    @Test
    void rejectsWithoutRequeueWhenStockIsGone() {
        when(voucherOrderService.save(any(VoucherOrder.class))).thenReturn(true);
        when(stockUpdate.update()).thenReturn(false);

        assertThrows(AmqpRejectAndDontRequeueException.class,
                () -> receiver.receiveSeckillMessage(message()));

        verify(domainEventPublisher, never()).orderCreated(any());
    }

    private static String message() {
        return JSON.toJSONString(new VoucherOrder()
                .setId(999L)
                .setUserId(2002L)
                .setVoucherId(202L)
                .setStatus(1)
                .setPayType(1)
                .setRequestId(REQUEST_ID));
    }
}
