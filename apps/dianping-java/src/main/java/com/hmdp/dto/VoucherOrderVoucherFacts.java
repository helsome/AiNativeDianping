package com.hmdp.dto;

import com.fasterxml.jackson.databind.annotation.JsonSerialize;
import com.fasterxml.jackson.databind.ser.std.ToStringSerializer;
import com.hmdp.entity.Voucher;
import com.hmdp.entity.VoucherOrder;
import lombok.Value;

@Value
public class VoucherOrderVoucherFacts {
    VoucherOrder order;
    Voucher voucher;
    Inventory inventory;

    @Value
    public static class Inventory {
        Integer mysqlStock;
        @JsonSerialize(using = ToStringSerializer.class)
        Long committedRefundVersion;
        Integer redisStock;
        @JsonSerialize(using = ToStringSerializer.class)
        Long appliedRefundVersion;
    }
}
