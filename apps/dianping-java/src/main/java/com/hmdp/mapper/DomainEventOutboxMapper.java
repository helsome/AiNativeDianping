package com.hmdp.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.hmdp.entity.DomainEventOutbox;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;
import java.util.List;

/**
 * Durable domain-event outbox. Claim uses a lease so the after-commit publisher and the scheduled
 * retry cannot both send the same row; a crashed sender is reclaimable after the lease expires.
 */
public interface DomainEventOutboxMapper extends BaseMapper<DomainEventOutbox> {

    @Update("UPDATE tb_domain_event_outbox "
            + "SET status = 1, attempts = attempts + 1, "
            + "next_attempt_at = DATE_ADD(NOW(), INTERVAL 60 SECOND) "
            + "WHERE event_id = #{eventId} AND ((status = 0 AND attempts = 0) OR (status IN (0, 1) AND next_attempt_at <= NOW()))")
    int claim(@Param("eventId") String eventId);

    @Update("UPDATE tb_domain_event_outbox "
            + "SET status = 0, next_attempt_at = #{nextAttemptAt}, last_error = #{error} "
            + "WHERE event_id = #{eventId}")
    int markFailed(
            @Param("eventId") String eventId,
            @Param("nextAttemptAt") LocalDateTime nextAttemptAt,
            @Param("error") String error
    );

    @Select("SELECT * FROM tb_domain_event_outbox "
            + "WHERE (status = 0 AND attempts = 0) OR (status IN (0, 1) AND next_attempt_at <= NOW()) "
            + "ORDER BY created_at LIMIT #{limit}")
    List<DomainEventOutbox> findPublishable(@Param("limit") int limit);
}
