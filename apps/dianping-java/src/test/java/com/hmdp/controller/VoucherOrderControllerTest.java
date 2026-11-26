package com.hmdp.controller;

import com.hmdp.dto.Result;
import com.hmdp.service.IVoucherOrderService;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import static org.junit.jupiter.api.Assertions.assertSame;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class VoucherOrderControllerTest {

    @Test
    void passesTheIdempotencyHeaderToTheService() {
        IVoucherOrderService service = mock(IVoucherOrderService.class);
        Result expected = Result.ok("999");
        when(service.seckillVoucher(202L, "key-1")).thenReturn(expected);
        VoucherOrderController controller = new VoucherOrderController();
        ReflectionTestUtils.setField(controller, "voucherOrderService", service);

        Result result = controller.seckillVoucher(202L, "key-1");

        assertSame(expected, result);
        verify(service).seckillVoucher(202L, "key-1");
    }

    @Test
    void delegatesOrderLookupAndHistory() {
        IVoucherOrderService service = mock(IVoucherOrderService.class);
        Result order = Result.ok();
        Result history = Result.ok();
        when(service.queryOrder(999L)).thenReturn(order);
        when(service.queryMyOrders(1, 10, 3)).thenReturn(history);
        VoucherOrderController controller = new VoucherOrderController();
        ReflectionTestUtils.setField(controller, "voucherOrderService", service);

        assertSame(order, controller.queryOrder(999L));
        assertSame(history, controller.queryMyOrders(1, 10, 3));
    }
}
