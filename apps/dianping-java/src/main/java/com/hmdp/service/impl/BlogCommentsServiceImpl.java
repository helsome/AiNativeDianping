package com.hmdp.service.impl;

import cn.hutool.core.util.StrUtil;
import com.baomidou.mybatisplus.core.conditions.update.UpdateWrapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.hmdp.dto.BlogCommentCreateDTO;
import com.hmdp.dto.Result;
import com.hmdp.dto.UserDTO;
import com.hmdp.entity.Blog;
import com.hmdp.entity.BlogComments;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.mapper.BlogCommentsMapper;
import com.hmdp.mapper.BlogMapper;
import com.hmdp.service.IBlogCommentsService;
import com.hmdp.service.IBlogService;
import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;
import com.hmdp.utils.UserHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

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
                .orderByDesc("create_time")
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

        LocalDateTime now = LocalDateTime.now();
        BlogComments comment = new BlogComments()
                .setUserId(user.getId())
                .setBlogId(request.getBlogId())
                .setParentId(request.getParentId() == null ? 0L : request.getParentId())
                .setAnswerId(request.getAnswerId() == null ? 0L : request.getAnswerId())
                .setContent(content)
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
                .eq("id", request.getBlogId()));
        if (incremented != 1) {
            throw new IllegalStateException("博文评论数更新失败: blogId=" + request.getBlogId());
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
