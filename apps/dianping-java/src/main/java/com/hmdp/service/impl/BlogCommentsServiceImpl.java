package com.hmdp.service.impl;

import cn.hutool.core.util.StrUtil;
import com.baomidou.mybatisplus.core.conditions.update.UpdateWrapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.hmdp.dto.BlogCommentCreateDTO;
import com.hmdp.dto.MerchantReplyCreateDTO;
import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.Blog;
import com.hmdp.entity.BlogComments;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.internal.MerchantShopGrants;
import com.hmdp.mapper.BlogCommentsMapper;
import com.hmdp.mapper.BlogMapper;
import com.hmdp.service.IBlogCommentsService;
import com.hmdp.service.IBlogService;
import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;
import com.hmdp.utils.UserHolder;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import javax.annotation.Resource;
import java.time.LocalDateTime;

/**
 * <p>
 *  服务实现类
 * </p>
 *
 * @author 虎哥
 * @since 2021-12-22
 */
@Service
public class BlogCommentsServiceImpl extends ServiceImpl<BlogCommentsMapper, BlogComments> implements IBlogCommentsService {

    private static final int DEFAULT_PAGE_SIZE = 10;
    private static final int MAX_PAGE_SIZE = 50;
    private static final int MAX_CONTENT_LENGTH = 255;

    @Resource
    private IBlogService blogService;

    @Resource
    private BlogMapper blogMapper;

    @Resource
    private DomainEventPublisher domainEventPublisher;

    @Resource
    private MerchantShopGrants merchantShopGrants;

    @Override
    public Result queryByBlog(Long blogId, Integer current, Integer size) {
        if (blogId == null) {
            return Result.fail("blogId 不能为空");
        }
        int currentPage = current == null ? 1 : current;
        int pageSize = size == null ? DEFAULT_PAGE_SIZE : size;
        if (currentPage < 1 || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
            return Result.fail("分页参数不合法");
        }
        Page<BlogComments> page = query()
                .eq("blog_id", blogId)
                .and(wrapper -> wrapper.eq("status", 0).or().isNull("status"))
                .orderByDesc("create_time", "id")
                .page(new Page<>(currentPage, pageSize));
        return Result.ok(page.getRecords(), page.getTotal());
    }

    @Override
    @Transactional
    public Result createComment(BlogCommentCreateDTO request) {
        if (request == null || request.getBlogId() == null) {
            return Result.fail("blogId 不能为空");
        }
        if (StrUtil.isBlank(request.getContent())) {
            return Result.fail("评论内容不能为空");
        }
        String content = request.getContent().trim();
        if (content.length() > MAX_CONTENT_LENGTH) {
            return Result.fail("评论内容不能超过" + MAX_CONTENT_LENGTH + "个字符");
        }
        UserDTO user = UserHolder.getUser();
        if (user == null || user.getId() == null) {
            return Result.fail("请先登录");
        }
        if (blogService.getById(request.getBlogId()) == null) {
            return Result.fail("博文不存在");
        }

        return persistComment(new BlogComments()
                .setUserId(user.getId())
                .setBlogId(request.getBlogId())
                .setParentId(request.getParentId() == null ? 0L : request.getParentId())
                .setAnswerId(request.getAnswerId() == null ? 0L : request.getAnswerId())
                .setContent(content)
                .setMerchantReply(false));
    }

    @Override
    @Transactional
    public Result createMerchantReply(MerchantReplyCreateDTO request) {
        if (request == null || request.getShopId() == null || request.getShopId() <= 0
                || request.getBlogId() == null || request.getBlogId() <= 0
                || request.getParentId() == null || request.getParentId() <= 0
                || StrUtil.isBlank(request.getContent())
                || request.getContent().trim().length() > MAX_CONTENT_LENGTH) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "门店、博文、回复目标或内容不合法");
        }
        UserDTO merchant = UserHolder.getUser();
        if (merchant == null || merchant.getId() == null) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "请先登录");
        }
        if (!merchantShopGrants.permits(merchant.getId(), request.getShopId())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "没有此门店的商家权限");
        }
        Blog blog = blogService.getById(request.getBlogId());
        if (blog == null || !request.getShopId().equals(blog.getShopId())) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "该门店下未找到博文");
        }
        BlogComments target = getById(request.getParentId());
        if (target == null || !blog.getId().equals(target.getBlogId())
                || (target.getStatus() != null && target.getStatus() != 0)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "该博文下未找到可回复的评论");
        }
        Long threadId = target.getParentId() == null || target.getParentId() == 0
                ? target.getId() : target.getParentId();
        return persistComment(new BlogComments()
                .setUserId(merchant.getId())
                .setBlogId(blog.getId())
                .setParentId(threadId)
                .setAnswerId(target.getId())
                .setContent(request.getContent().trim())
                .setMerchantReply(true));
    }

    private Result persistComment(BlogComments comment) {
        LocalDateTime now = LocalDateTime.now();
        comment
                .setLiked(0)
                .setStatus(0)
                .setCreateTime(now)
                .setUpdateTime(now);
        if (!save(comment)) {
            return Result.fail("评论失败");
        }
        // The counter lives in the same transaction so a rolled-back comment never inflates it.
        int incremented = blogMapper.update(null, new UpdateWrapper<Blog>()
                .setSql("comments = IFNULL(comments, 0) + 1")
                .eq("id", comment.getBlogId()));
        if (incremented != 1) {
            throw new IllegalStateException("博文评论数更新失败: blogId=" + comment.getBlogId());
        }
        domainEventPublisher.commentCreated(comment);
        return Result.ok(String.valueOf(comment.getId()));
    }

    @Override
    @Transactional
    public Result updateStatus(Long id, Integer status) {
        if (id == null) {
            return Result.fail("id 不能为空");
        }
        if (status == null || status < 0 || status > 2) {
            return Result.fail("status 仅支持 0|1|2");
        }
        if (getById(id) == null) {
            return Result.fail("评论不存在");
        }
        boolean updated = update()
                .set("status", status)
                .set("update_time", LocalDateTime.now())
                .eq("id", id)
                .update();
        return updated ? Result.ok() : Result.fail("更新失败");
    }
}
