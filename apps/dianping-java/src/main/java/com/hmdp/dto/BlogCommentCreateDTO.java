package com.hmdp.dto;

import lombok.Data;

/**
 * User-supplied comment fields. userId, status, liked and timestamps are server-owned.
 */
@Data
public class BlogCommentCreateDTO {
    private Long blogId;
    private Long parentId;
    private Long answerId;
    private String content;
}
