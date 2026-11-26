package com.hmdp.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;
import lombok.EqualsAndHashCode;
import lombok.experimental.Accessors;

import java.io.Serializable;
import java.time.LocalDateTime;

/**
 * Durable outbox row for a standard dianping.events envelope.
 *
 * <p>Rows are inserted in the same MySQL transaction as the business write and retried until the
 * RabbitMQ publish succeeds. The event id is the stable identity used by consumers for dedupe.</p>
 */
@Data
@EqualsAndHashCode(callSuper = false)
@Accessors(chain = true)
@TableName("tb_domain_event_outbox")
public class DomainEventOutbox implements Serializable {

    private static final long serialVersionUID = 1L;

    @TableId(value = "event_id", type = IdType.INPUT)
    private String eventId;

    private String routingKey;

    private String payloadJson;

    /**
     * 0 pending, 1 sending (claimed with a lease), 2 sent.
     */
    private Integer status;

    private Integer attempts;

    private LocalDateTime nextAttemptAt;

    private String lastError;

    private LocalDateTime createdAt;

    private LocalDateTime updatedAt;
}
