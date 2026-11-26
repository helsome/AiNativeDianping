package com.hmdp.rebbitmq;

import org.springframework.amqp.core.MessagePostProcessor;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * Publishes on one dedicated channel and returns only after RabbitMQ confirms the message.
 *
 * <p>The caller may therefore remove its durable outbox record after this method returns. A nack,
 * channel failure, or confirm timeout is surfaced as an exception and leaves the outbox pending for
 * an at-least-once retry.</p>
 */
@Service
public class ConfirmedRabbitPublisher {

    private final RabbitTemplate rabbitTemplate;

    @Value("${hmdp.rabbitmq.publisher-confirm-timeout-ms:5000}")
    private long confirmTimeoutMillis = 5000L;

    public ConfirmedRabbitPublisher(RabbitTemplate rabbitTemplate) {
        this.rabbitTemplate = rabbitTemplate;
    }

    public void send(String exchange, String routingKey, Object payload) {
        rabbitTemplate.invoke(operations -> {
            operations.convertAndSend(exchange, routingKey, payload);
            operations.waitForConfirmsOrDie(confirmTimeoutMillis);
            return null;
        });
    }

    public void send(
            String exchange,
            String routingKey,
            Object payload,
            MessagePostProcessor messagePostProcessor
    ) {
        rabbitTemplate.invoke(operations -> {
            operations.convertAndSend(exchange, routingKey, payload, messagePostProcessor);
            operations.waitForConfirmsOrDie(confirmTimeoutMillis);
            return null;
        });
    }
}
