package com.hmdp.dto;

import com.fasterxml.jackson.databind.annotation.JsonSerialize;
import com.fasterxml.jackson.databind.ser.std.ToStringSerializer;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.Value;

import java.time.LocalDateTime;
import java.util.List;

@Value
public class MerchantVoucherStats {
    @JsonSerialize(using = ToStringSerializer.class)
    Long shopId;
    Window statsWindow;
    List<Counts> vouchers;

    @Value
    public static class Window {
        LocalDateTime from;
        LocalDateTime to;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class Counts {
        @JsonSerialize(using = ToStringSerializer.class)
        private Long voucherId;
        private long voucherSold;
        private long redeemedCount;
        private long refundedCount;
    }
}
