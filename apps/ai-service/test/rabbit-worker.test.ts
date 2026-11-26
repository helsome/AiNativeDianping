import { EventEmitter } from 'node:events';

import type { Channel, ChannelModel, ConsumeMessage } from 'amqplib';
import { describe, expect, it, vi } from 'vitest';

import { AsyncEventConflictError } from '@dianping/ai-core';

import { RabbitEventWorker } from '../src/rabbit-worker.js';

function harness(options: { deliverOnConsume?: unknown } = {}) {
  const sessions: Array<{
    channel: Channel;
    connection: ChannelModel;
    consumer: ((message: ConsumeMessage | null) => void) | undefined;
  }> = [];
  const connect = vi.fn().mockImplementation(async () => {
    const session = {
      channel: undefined as unknown as Channel,
      connection: undefined as unknown as ChannelModel,
      consumer: undefined as
        ((message: ConsumeMessage | null) => void) | undefined,
    };
    const channel = Object.assign(new EventEmitter(), {
      assertExchange: vi.fn().mockResolvedValue({ exchange: 'ok' }),
      assertQueue: vi.fn().mockResolvedValue({ queue: 'ok' }),
      bindQueue: vi.fn().mockResolvedValue(undefined),
      prefetch: vi.fn().mockResolvedValue(undefined),
      consume: vi
        .fn()
        .mockImplementation(
          async (
            _queue: string,
            callback: (message: ConsumeMessage | null) => void,
          ) => {
            session.consumer = callback;
            if (options.deliverOnConsume !== undefined) {
              callback({
                content: Buffer.from(JSON.stringify(options.deliverOnConsume)),
                fields: { routingKey: 'kernel.self_check' },
                properties: {},
              } as ConsumeMessage);
            }
            return { consumerTag: `consumer-${sessions.length}` };
          },
        ),
      ack: vi.fn(),
      nack: vi.fn(),
      cancel: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as Channel;
    const connection = Object.assign(new EventEmitter(), {
      createChannel: vi.fn().mockResolvedValue(channel),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as ChannelModel;
    session.channel = channel;
    session.connection = connection;
    sessions.push(session);
    return connection;
  });
  return {
    sessions,
    connect,
    get channel() {
      return sessions[0]!.channel;
    },
    get connection() {
      return sessions[0]!.connection;
    },
    deliver(body: unknown, sessionIndex = sessions.length - 1) {
      const consumer = sessions[sessionIndex]?.consumer;
      if (consumer === undefined) throw new Error('consumer is not registered');
      consumer({
        content: Buffer.from(JSON.stringify(body)),
        fields: { routingKey: 'kernel.self_check' },
        properties: {},
      } as ConsumeMessage);
    },
    cancelConsumer(sessionIndex = sessions.length - 1) {
      const consumer = sessions[sessionIndex]?.consumer;
      if (consumer === undefined) throw new Error('consumer is not registered');
      consumer(null);
    },
  };
}

function createWorker(broker: ReturnType<typeof harness>) {
  return new RabbitEventWorker({
    url: 'amqp://test',
    processEvent: vi.fn().mockResolvedValue({
      status: 'processed',
      eventId: '44444444-4444-4444-8444-444444444444',
      attempts: 1,
    }),
    connect: broker.connect,
    reconnectMinDelayMs: 5,
    reconnectMaxDelayMs: 10,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

describe('RabbitEventWorker', () => {
  it('processes backlog delivered before consume registration resolves', async () => {
    const broker = harness({ deliverOnConsume: { eventId: 'backlog' } });
    const worker = createWorker(broker);
    try {
      await worker.start();
      await vi.waitFor(() => expect(broker.channel.ack).toHaveBeenCalledOnce());
      expect(broker.channel.nack).not.toHaveBeenCalled();
    } finally {
      await worker.close();
    }
  });

  it('declares durable topology and acknowledges processed events', async () => {
    const broker = harness();
    const processEvent = vi.fn().mockResolvedValue({
      status: 'processed',
      eventId: '44444444-4444-4444-8444-444444444444',
      attempts: 1,
    });
    const worker = new RabbitEventWorker({
      url: 'amqp://test',
      processEvent,
      connect: broker.connect,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    await worker.start();
    broker.deliver({ eventId: '44444444-4444-4444-8444-444444444444' });

    await vi.waitFor(() => expect(broker.channel.ack).toHaveBeenCalledOnce());
    expect(broker.channel.assertExchange).toHaveBeenCalledWith(
      'dianping.events.dlx',
      'topic',
      { durable: true },
    );
    expect(broker.channel.assertQueue).toHaveBeenCalledWith(
      'dianping.ai.events',
      {
        durable: true,
        arguments: { 'x-dead-letter-exchange': 'dianping.events.dlx' },
      },
    );
    expect(worker.status()).toMatchObject({
      running: true,
      consumerTag: 'consumer-1',
    });
    await worker.close();
    expect(broker.channel.cancel).toHaveBeenCalledWith('consumer-1');
  });

  it('cancels the consumer, lets an in-flight event finish, and acknowledges before closing', async () => {
    const broker = harness();
    let finishProcessing!: () => void;
    const processingCanFinish = new Promise<void>((resolve) => {
      finishProcessing = resolve;
    });
    const processEvent = vi.fn(async () => {
      await processingCanFinish;
      return {
        status: 'processed' as const,
        eventId: '44444444-4444-4444-8444-444444444444',
        attempts: 1,
      };
    });
    const worker = new RabbitEventWorker({
      url: 'amqp://test',
      processEvent,
      connect: broker.connect,
      shutdownGraceMs: 100,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await worker.start();
    broker.deliver({ eventId: '44444444-4444-4444-8444-444444444444' });
    await vi.waitFor(() => expect(processEvent).toHaveBeenCalledOnce());

    const closing = worker.close();
    await vi.waitFor(() =>
      expect(broker.channel.cancel).toHaveBeenCalledWith('consumer-1'),
    );
    expect(broker.channel.close).not.toHaveBeenCalled();

    finishProcessing();
    await closing;

    expect(broker.channel.ack).toHaveBeenCalledOnce();
    expect(broker.channel.nack).not.toHaveBeenCalled();
    expect(broker.channel.close).toHaveBeenCalledOnce();
    expect(broker.connection.close).toHaveBeenCalledOnce();
  });

  it('aborts and requeues an in-flight event after the shutdown grace period', async () => {
    const broker = harness();
    let observedSignal: AbortSignal | undefined;
    const processEvent = vi.fn(
      async (_input: unknown, signal?: AbortSignal) => {
        observedSignal = signal;
        if (signal === undefined) throw new Error('expected a shutdown signal');
        await new Promise<never>((_resolve, reject) => {
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        });
        throw new Error('unreachable');
      },
    );
    const worker = new RabbitEventWorker({
      url: 'amqp://test',
      processEvent,
      connect: broker.connect,
      shutdownGraceMs: 10,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await worker.start();
    broker.deliver({ eventId: '44444444-4444-4444-8444-444444444444' });
    await vi.waitFor(() => expect(processEvent).toHaveBeenCalledOnce());

    await worker.close();

    expect(observedSignal?.aborted).toBe(true);
    expect(broker.channel.ack).not.toHaveBeenCalled();
    expect(broker.channel.nack).toHaveBeenCalledWith(
      expect.anything(),
      false,
      true,
    );
    expect(broker.channel.close).toHaveBeenCalledOnce();
    expect(broker.connection.close).toHaveBeenCalledOnce();
  });

  it('bounds shutdown when an in-flight handler ignores the abort signal', async () => {
    const broker = harness();
    let finishProcessing!: () => void;
    const processingCanFinish = new Promise<void>((resolve) => {
      finishProcessing = resolve;
    });
    const processEvent = vi.fn(async () => {
      await processingCanFinish;
      return {
        status: 'processed' as const,
        eventId: '44444444-4444-4444-8444-444444444444',
        attempts: 1,
      };
    });
    const worker = new RabbitEventWorker({
      url: 'amqp://test',
      processEvent,
      connect: broker.connect,
      shutdownGraceMs: 10,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await worker.start();
    broker.deliver({ eventId: '44444444-4444-4444-8444-444444444444' });
    await vi.waitFor(() => expect(processEvent).toHaveBeenCalledOnce());

    const closing = worker.close();
    try {
      const outcome = await Promise.race([
        closing.then(() => 'closed' as const),
        new Promise<'still_waiting'>((resolve) =>
          setTimeout(() => resolve('still_waiting'), 30),
        ),
      ]);
      expect(outcome).toBe('closed');
      expect(broker.channel.close).toHaveBeenCalledOnce();
      expect(broker.connection.close).toHaveBeenCalledOnce();
    } finally {
      finishProcessing();
      await closing;
    }
  });

  it('dead-letters exhausted events and requeues active or in-flight effects', async () => {
    const broker = harness();
    const processEvent = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'dead_lettered',
        eventId: '44444444-4444-4444-8444-444444444444',
        attempts: 3,
      })
      .mockResolvedValueOnce({
        status: 'retry_later',
        eventId: '44444444-4444-4444-8444-444444444444',
      })
      .mockResolvedValueOnce({
        status: 'in_flight',
        eventId: '44444444-4444-4444-8444-444444444444',
      });
    const worker = new RabbitEventWorker({
      url: 'amqp://test',
      processEvent,
      connect: broker.connect,
      busyRetryDelayMs: 0,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await worker.start();

    broker.deliver({ sequence: 1 });
    await vi.waitFor(() =>
      expect(broker.channel.nack).toHaveBeenCalledWith(
        expect.anything(),
        false,
        false,
      ),
    );
    broker.deliver({ sequence: 2 });
    await vi.waitFor(() =>
      expect(broker.channel.nack).toHaveBeenCalledTimes(2),
    );
    expect(broker.channel.nack).toHaveBeenLastCalledWith(
      expect.anything(),
      false,
      true,
    );
    broker.deliver({ sequence: 3 });
    await vi.waitFor(() =>
      expect(broker.channel.nack).toHaveBeenCalledTimes(3),
    );
    expect(broker.channel.nack).toHaveBeenLastCalledWith(
      expect.anything(),
      false,
      true,
    );

    await worker.close();
  });

  it('dead-letters a permanent dedup conflict without requeueing', async () => {
    const broker = harness();
    const worker = new RabbitEventWorker({
      url: 'amqp://test',
      processEvent: vi
        .fn()
        .mockRejectedValue(
          new AsyncEventConflictError('44444444-4444-4444-8444-444444444444'),
        ),
      connect: broker.connect,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    await worker.start();

    broker.deliver({ eventId: '44444444-4444-4444-8444-444444444444' });

    await vi.waitFor(() =>
      expect(broker.channel.nack).toHaveBeenCalledWith(
        expect.anything(),
        false,
        false,
      ),
    );
    expect(broker.channel.nack).toHaveBeenCalledOnce();
    expect(broker.channel.ack).not.toHaveBeenCalled();
    await worker.close();
  });

  it('marks a broker-cancelled consumer offline and replaces it', async () => {
    const broker = harness();
    const worker = createWorker(broker);
    await worker.start();

    broker.cancelConsumer();
    expect(worker.status()).toMatchObject({ running: false });
    expect(worker.status()).not.toHaveProperty('consumerTag');

    await vi.waitFor(() => expect(broker.connect).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(worker.status()).toMatchObject({
        running: true,
        consumerTag: 'consumer-2',
      }),
    );
    await worker.close();
  });

  it('recovers once when the active channel closes', async () => {
    const broker = harness();
    const worker = createWorker(broker);
    await worker.start();

    broker.channel.emit('close');
    expect(worker.status()).toMatchObject({ running: false });

    await vi.waitFor(() => expect(broker.connect).toHaveBeenCalledTimes(2));
    expect(worker.status()).toMatchObject({ running: true });
    expect(broker.sessions[1]!.channel.consume).toHaveBeenCalledOnce();
    await worker.close();
  });

  it('recovers once when the active connection closes', async () => {
    const broker = harness();
    const worker = createWorker(broker);
    await worker.start();

    broker.connection.emit('close');
    expect(worker.status()).toMatchObject({ running: false });

    await vi.waitFor(() => expect(broker.connect).toHaveBeenCalledTimes(2));
    expect(worker.status()).toMatchObject({ running: true });
    expect(broker.sessions[1]!.channel.consume).toHaveBeenCalledOnce();
    await worker.close();
  });

  it('keeps retrying with bounded backoff until reconnection succeeds', async () => {
    vi.useFakeTimers();
    const broker = harness();
    const worker = createWorker(broker);
    try {
      await worker.start();
      broker.connect
        .mockRejectedValueOnce(new Error('broker unavailable'))
        .mockRejectedValueOnce(new Error('broker still unavailable'));

      broker.channel.emit('error', new Error('socket reset'));
      broker.channel.emit('close');
      await vi.advanceTimersByTimeAsync(4);
      expect(broker.connect).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(1);
      expect(broker.connect).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(9);
      expect(broker.connect).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1);
      expect(broker.connect).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(9);
      expect(broker.connect).toHaveBeenCalledTimes(3);

      await vi.advanceTimersByTimeAsync(1);
      expect(broker.connect).toHaveBeenCalledTimes(4);
      expect(worker.status()).toMatchObject({
        running: true,
        consumerTag: 'consumer-2',
      });
      expect(broker.sessions).toHaveLength(2);
    } finally {
      await worker.close();
      vi.useRealTimers();
    }
  });

  it('does not reconnect when stopped during backoff', async () => {
    const broker = harness();
    const worker = createWorker(broker);
    await worker.start();

    broker.connection.emit('close');
    await worker.close();
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(broker.connect).toHaveBeenCalledOnce();
    expect(worker.status()).toMatchObject({ running: false });
  });
});
