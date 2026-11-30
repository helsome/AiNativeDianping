package com.hmdp.service;

import com.hmdp.dto.BlogCommentCreateDTO;
import com.hmdp.dto.MerchantReplyCreateDTO;
import com.hmdp.dto.Result;
import com.hmdp.entity.BlogComments;
import com.baomidou.mybatisplus.extension.service.IService;

/**
 * <p>
 *  服务类
 * </p>
 *
 * @author 虎哥
 * @since 2021-12-22
 */
public interface IBlogCommentsService extends IService<BlogComments> {

    Result queryByBlog(Long blogId, Integer current, Integer size);

    Result createComment(BlogCommentCreateDTO request);

    Result createMerchantReply(MerchantReplyCreateDTO request);

    Result updateStatus(Long id, Integer status);
}
