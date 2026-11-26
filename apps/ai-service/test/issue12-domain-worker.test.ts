import { EventEmitter } from 'node:events';

import type { Channel, ChannelModel, ConsumeMessage } from 'amqplib';
import { describe, expect, it, vi } from 'vitest';

import {
  InMemoryEventDedupStore,
  SceneRegistry,
  type AsyncEventHandlerContext,
} from '@dianping/ai-core';

import {
  createDomainEventHandlerMultiplexer,
  createUgcDomainEventWorker,
} from '../src/workers/domain-event-worker.js';
import {
  createIssue12AdminReplayHandler,
  createSingleEventReplayService,
  InMemoryReplayEventStore,
  ISSUE12_REPLAY_ROUTE,
  UGC_GOVERNANCE_EVENT_TYPES,
  UGC_GOVERNANCE_SCENE_ID,
  createUgcAsyncGovernanceScene,
} from '../src/scenes/ugc-async-governance/index.js';
import {
  commentCreatedEvent,
  uuidAt,
} from './issue12-fixtures.js';

const COMMENT_EVENT = commentCreatedEvent({
  eventId: uuidAt(200),
  commentId: '6101',
  blogId: '5101',
});

const KERNEL_EVENT = {
  schemaVersion: 1 as const,
  eventId: uuidAt(201),
  eventType: 'kernel.self_check' as const,
  aggregateType: 'kernel' as const,
  aggregateId: '1',
  occurredAt: '2026-11-24T08:00:00.000Z',
  payload: { probe: 'ai-service' as const },
};

const HANDLER_CONTEXT: AsyncEventHandlerContext = {
  signal: new AbortController().signal,
  idempotencyKey: 'test-key',
};

function harness() {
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
        | ((message: ConsumeMessage | null) => void)
        | undefined,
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
    deliver(body: unknown) {
      const consumer = sessions[0]?.consumer;
      if (consumer === undefined) throw new Error('consumer is not registered');
      consumer({
        content: Buffer.from(JSON.stringify(body)),
        fields: { routingKey: 'kernel.self_check' },
        properties: {},
      } as ConsumeMessage);
    },
  };
}

describe('UGC domain event worker over the shared broker pipeline', () => {
  it('keeps kernel.self_check on the existing fallback handler', () => {
    const ugc = vi.fn();
    const fallback = vi.fn();
    const handler = createDomainEventHandlerMultiplexer({
      ugcHandler: ugc,
      fallbackHandler: fallback,
    });

    void handler(KERNEL_EVENT, HANDLER_CONTEXT);
    void handler(COMMENT_EVENT, HANDLER_CONTEXT);
    expect(fallback).toHaveBeenCalledOnce();
    expect(ugc).toHaveBeenCalledOnce();
  });

  it('acks UGC events, dedups redelivery, routes kernel events to fallback, and dead-letters malformed input', async () => {
    const broker = harness();
    const handler = vi.fn(async () => {});
    const fallbackProcessor = vi.fn(async () => ({
      status: 'processed' as const,
      eventId: KERNEL_EVENT.eventId,
      attempts: 1,
    }));
    const worker = createUgcDomainEventWorker({
      url: 'amqp://test',
      dedupStore: new InMemoryEventDedupStore(),
      handler,
      fallbackProcessor,
      connect: broker.connect,
      retryDelayMs: () => 0,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    try {
      await worker.start();

      broker.deliver(COMMENT_EVENT);
      await vi.waitFor(() => expect(broker.channel.ack).toHaveBeenCalledTimes(1));
      expect(handler).toHaveBeenCalledOnce();

      broker.deliver(COMMENT_EVENT);
      await vi.waitFor(() => expect(broker.channel.ack).toHaveBeenCalledTimes(2));
      expect(handler).toHaveBeenCalledOnce();

      broker.deliver(KERNEL_EVENT);
      await vi.waitFor(() => expect(fallbackProcessor).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(broker.channel.ack).toHaveBeenCalledTimes(3));
      expect(handler).toHaveBeenCalledOnce();
      expect(fallbackProcessor).toHaveBeenCalledWith(
        KERNEL_EVENT,
        expect.any(AbortSignal),
      );

      broker.deliver({
        schemaVersion: 1,
        eventId: uuidAt(202),
        eventType: 'comment.created',
        aggregateType: 'blog_comment',
        aggregateId: '6102',
        occurredAt: '2026-11-24T08:00:00.000Z',
        payload: { commentId: '6102' },
      });
      await vi.waitFor(() =>
        expect(broker.channel.nack).toHaveBeenCalledWith(
          expect.anything(),
          false,
          false,
        ),
      );
      expect(handler).toHaveBeenCalledOnce();
      expect(broker.channel.ack).toHaveBeenCalledTimes(3);
    } finally {
      await worker.close();
    }
  });

  it('declares the async scene with its four event types', () => {
    const registry = new SceneRegistry().register(createUgcAsyncGovernanceScene());
    const manifest = registry.get(UGC_GOVERNANCE_SCENE_ID);
    expect(manifest.strategy).toBe('async_event_pipeline');
    expect([...(manifest.async?.eventTypes ?? [])].sort()).toEqual(
      [...UGC_GOVERNANCE_EVENT_TYPES].sort(),
    );
  });
});

describe('single-event replay boundary', () => {
  const scopedId = `${UGC_GOVERNANCE_SCENE_ID}:${COMMENT_EVENT.eventId}`;

  it('refuses to replay a successfully processed event', async () => {
    const store = new InMemoryReplayEventStore();
    store.seed(scopedId, { payload: COMMENT_EVENT, status: 'processed' });
    const processEvent = vi.fn();
    const service = createSingleEventReplayService({ store, processEvent });

    await expect(service.replay(COMMENT_EVENT.eventId)).resolves.toEqual({
      status: 'already_processed',
      eventId: COMMENT_EVENT.eventId,
    });
    expect(processEvent).not.toHaveBeenCalled();
    expect(store.status(scopedId)).toBe('processed');
  });

  it('resets only a dead-lettered row and replays its stored payload', async () => {
    const store = new InMemoryReplayEventStore();
    store.seed(scopedId, { payload: COMMENT_EVENT, status: 'dead_lettered' });
    const processEvent = vi.fn(async () => ({
      status: 'processed' as const,
      eventId: COMMENT_EVENT.eventId,
      attempts: 1,
    }));
    const service = createSingleEventReplayService({ store, processEvent });

    const result = await service.replay(COMMENT_EVENT.eventId);

    expect(result).toMatchObject({
      status: 'replayed',
      eventId: COMMENT_EVENT.eventId,
    });
    expect(processEvent).toHaveBeenCalledWith(COMMENT_EVENT);
    expect(store.status(scopedId)).toBe('processing');
  });

  it('reports live, non-replayable, and missing rows without running the handler', async () => {
    const store = new InMemoryReplayEventStore();
    const processEvent = vi.fn();
    const service = createSingleEventReplayService({ store, processEvent });
    const otherId = uuidAt(203);
    const otherScoped = `${UGC_GOVERNANCE_SCENE_ID}:${otherId}`;

    store.seed(scopedId, { payload: COMMENT_EVENT, status: 'processing', leaseLive: true });
    store.seed(otherScoped, {
      payload: COMMENT_EVENT,
      status: 'processing',
      leaseLive: false,
    });

    await expect(service.replay(COMMENT_EVENT.eventId)).resolves.toMatchObject({
      status: 'in_flight',
    });
    await expect(service.replay(otherId)).resolves.toMatchObject({
      status: 'not_replayable',
      dedupStatus: 'processing',
    });
    await expect(service.replay(uuidAt(204))).resolves.toMatchObject({
      status: 'not_found',
    });
    expect(processEvent).not.toHaveBeenCalled();
  });

  it('gates the admin route and reports the route contract', async () => {
    expect(ISSUE12_REPLAY_ROUTE).toBe(
      'POST /api/v1/ai/ops/events/:eventId/replay',
    );
    const store = new InMemoryReplayEventStore();
    store.seed(scopedId, { payload: COMMENT_EVENT, status: 'processed' });
    const service = createSingleEventReplayService({
      store,
      processEvent: vi.fn(),
    });

    const unconfigured = createIssue12AdminReplayHandler({
      adminToken: undefined,
      service,
    });
    await expect(
      unconfigured('Bearer anything', COMMENT_EVENT.eventId),
    ).resolves.toMatchObject({ status: 503 });

    const handler = createIssue12AdminReplayHandler({
      adminToken: 'admin-secret',
      service,
    });
    await expect(
      handler(undefined, COMMENT_EVENT.eventId),
    ).resolves.toMatchObject({ status: 401 });
    await expect(
      handler('Bearer wrong', COMMENT_EVENT.eventId),
    ).resolves.toMatchObject({ status: 403 });
    const ok = await handler('Bearer admin-secret', COMMENT_EVENT.eventId);
    expect(ok).toMatchObject({
      status: 200,
      body: {
        status: 'already_processed',
        eventId: COMMENT_EVENT.eventId,
        dedupBypassed: false,
      },
    });
  });
});
