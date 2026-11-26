package com.hmdp.dto;

import lombok.Data;

@Data
public class RateLimitStatusDTO {
    private String identifier;
    private Boolean oneLevelLimited;
    private Long oneLevelRemainingSeconds;
    private Boolean twoLevelLimited;
    private Long twoLevelRemainingSeconds;
    private Long smsCodeCountLast5Minutes;
    private Long resendRemainingSeconds;
}
