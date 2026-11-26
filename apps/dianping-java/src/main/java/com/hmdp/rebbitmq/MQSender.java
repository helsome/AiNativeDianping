package com.hmdp.rebbitmq;

import com.hmdp.config.RabbitMQTopicConfig;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

/**
 * 消息发送者
 */
@Slf4j
@Service
public class MQSender {

    private final ConfirmedRabbitPublisher publisher;

    private static final String ROUTINGKEY = "seckill.message";

    public MQSender(ConfirmedRabbitPublisher publisher) {
        this.publisher = publisher;
    }
    /**
     * 发送秒杀信息
     * @param msg
     */
    public void sendSeckillMessage(String msg){
        log.info("发送消息"+msg);
        publisher.send(RabbitMQTopicConfig.EXCHANGE, ROUTINGKEY, msg);
    }
}
