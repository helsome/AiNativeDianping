package com.hmdp.dto;

import com.fasterxml.jackson.databind.annotation.JsonSerialize;
import com.fasterxml.jackson.databind.ser.std.ToStringSerializer;
import lombok.Data;

@Data
public class SeckillPrecheckDTO {
    @JsonSerialize(using = ToStringSerializer.class)
    private Long voucherId;
    private Integer stock;
    private Boolean inWindow;
    private Long beginTime;
    private Long endTime;
    private Boolean hasBought;
    private Integer rateLimitPermitsPerSecond;
    private Integer rateLimitRemainingPermits;
    private Integer rateLimitWindowMillis;
    private Long serverTime;
}
