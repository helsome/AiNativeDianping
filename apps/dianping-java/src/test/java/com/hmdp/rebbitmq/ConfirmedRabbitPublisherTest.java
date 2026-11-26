package com.hmdp.rebbitmq;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.AmqpException;
import org.springframework.amqp.core.MessagePostProcessor;
import org.springframework.amqp.rabbit.core.RabbitOperations;
import org.springframework.amqp.rabbit.core.RabbitTemplate;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ConfirmedRabbitPublisherTest {

    private final RabbitTemplate rabbitTemplate = mock(RabbitTemplate.class);
    private final RabbitOperations operations = mock(RabbitOperations.class);
    private final ConfirmedRabbitPublisher publisher = new ConfirmedRabbitPublisher(rabbitTemplate);

    @BeforeEach
    void executeCallbacksOnTheDedicatedOperationsScope() {
        when(rabbitTemplate.invoke(any())).thenAnswer(invocation -> {
            RabbitOperations.OperationsCallback<?> callback = invocation.getArgument(0);
            return callback.doInRabbit(operations);
        });
    }

    @Test
    void waitsForABrokerConfirmBeforeReturning() {
        publisher.send("events", "blog.created", "payload");

        verify(operations).convertAndSend("events", "blog.created", "payload");
        verify(operations).waitForConfirmsOrDie(5000L);
    }

    @Test
    void surfacesANackOrConfirmTimeoutToTheOutbox() {
        doThrow(new AmqpException("publisher confirm failed"))
                .when(operations).waitForConfirmsOrDie(5000L);

        assertThrows(AmqpException.class,
                () -> publisher.send("events", "blog.created", "payload"));
    }

    @Test
    void preservesTheMessagePostProcessorOnConfirmedSends() {
        MessagePostProcessor postProcessor = message -> message;

        publisher.send("events", "blog.created", "payload", postProcessor);

        verify(operations).convertAndSend(
                eq("events"),
                eq("blog.created"),
                eq("payload"),
                eq(postProcessor)
        );
        verify(operations).waitForConfirmsOrDie(5000L);
    }
}
