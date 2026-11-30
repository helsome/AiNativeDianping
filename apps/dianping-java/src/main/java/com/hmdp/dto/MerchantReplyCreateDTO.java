package com.hmdp.dto;

import lombok.Data;

@Data
public class MerchantReplyCreateDTO {
    private Long shopId;
    private Long blogId;
    private Long parentId;
    private String content;
}
