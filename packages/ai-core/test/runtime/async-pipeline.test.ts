import { describe, expect, it, vi } from 'vitest';

import {
  AsyncEventConflictError,
  AsyncEventPipeline,
  EventClaimLostError,
  InMemoryEventDedupStore,
} from '../../src/runtime/engines/async-event-pipeline.js';
import { FIXED_TIME } from './fixtures.js';

const eventId = '44444444-4444-4444-8444-444444444444';

function blogEvent(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    eventId,
    aggregateId: '9007199254740993',
    occurredAt: FIXED_TIME,
    eventType: 'blog.created',
    aggregateType: 'blog',
    payload: {
      blogId: '9007199254740993',
      userId: '1234567890123456789',
      shopId: '42',
    },
    ...overrides,
  };
}

describe('AsyncEventPipeline', () => {
  it('processes once and treats a byte-identical redelivery as a duplicate', async () => {
    let handled = 0;
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: () => {
        handled += 1;
      },
      clock: () => new Date(FIXED_TIME),
    });

    const first = await pipeline.process(blogEvent());
    const second = await pipeline.process(blogEvent());

    expect(first).toEqual({
      status: 'processed',
      eventId,
      attempts: 1,
    });
    expect(second).toEqual({ status: 'duplicate', eventId });
    expect(handled).toBe(1);
  });

  it('rejects the same event id with a different payload hash', async () => {
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: () => {},
      clock: () => new Date(FIXED_TIME),
    });

    await pipeline.process(blogEvent());
    await expect(
      pipeline.process(
        blogEvent({
          payload: {
            blogId: '9007199254740993',
            userId: '1234567890123456789',
            shopId: '43',
          },
        }),
      ),
    ).rejects.toBeInstanceOf(AsyncEventConflictError);
  });

  it('retries a failed handler until it succeeds', async () => {
    let calls = 0;
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: () => {
        calls += 1;
        if (calls < 3) throw new Error('transient');
      },
      maxAttempts: 3,
      clock: () => new Date(FIXED_TIME),
    });

    const result = await pipeline.process(blogEvent());

    expect(result).toEqual({
      status: 'processed',
      eventId,
      attempts: 3,
    });
    expect(calls).toBe(3);
  });

  it('dead-letters after max attempts and preserves that outcome on redelivery', async () => {
    let calls = 0;
    const deadLettered: string[] = [];
    const store = new InMemoryEventDedupStore();
    const pipeline = new AsyncEventPipeline({
      dedupStore: store,
      handler: () => {
        calls += 1;
        throw new Error('permanent');
      },
      maxAttempts: 2,
      clock: () => new Date(FIXED_TIME),
      onDeadLetter: (event) => {
        deadLettered.push(event.eventId);
      },
    });

    const first = await pipeline.process(blogEvent());
    const second = await pipeline.process(blogEvent());

    expect(first).toEqual({
      status: 'dead_lettered',
      eventId,
      attempts: 2,
    });
    expect(second).toEqual({
      status: 'dead_lettered',
      eventId,
      attempts: 2,
    });
    expect(calls).toBe(2);
    expect(deadLettered).toEqual([eventId]);
    expect((await store.status(eventId))?.status).toBe('dead_lettered');
  });

  it('renews a live claim so a long handler is not reclaimed', async () => {
    const store = new InMemoryEventDedupStore({ leaseMs: 30 });
    let handled = 0;
    const pipeline = new AsyncEventPipeline({
      dedupStore: store,
      handler: async () => {
        handled += 1;
        await new Promise((resolve) => setTimeout(resolve, 80));
      },
      claimHeartbeatMs: 5,
    });

    const first = pipeline.process(blogEvent());
    await new Promise((resolve) => setTimeout(resolve, 50));
    const overlapping = await pipeline.process(blogEvent());

    expect(overlapping).toEqual({ status: 'retry_later', eventId });
    await expect(first).resolves.toEqual({
      status: 'processed',
      eventId,
      attempts: 1,
    });
    expect(handled).toBe(1);
  });

  it('reports an aborted opaque handler as in flight until its effect settles', async () => {
    const store = new InMemoryEventDedupStore({ leaseMs: 30 });
    const abort = new AbortController();
    let handlerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      handlerStarted = resolve;
    });
    let allowCommit!: () => void;
    const canCommit = new Promise<void>((resolve) => {
      allowCommit = resolve;
    });
    let sideEffects = 0;
    const pipeline = new AsyncEventPipeline({
      dedupStore: store,
      handler: async () => {
        handlerStarted();
        await canCommit;
        sideEffects += 1;
      },
      claimHeartbeatMs: 5,
    });

    const processing = pipeline.process(blogEvent(), { signal: abort.signal });
    await started;
    abort.abort(new DOMException('scene deadline exceeded', 'TimeoutError'));

    let result: Awaited<typeof processing> | 'still_waiting';
    try {
      result = await Promise.race([
        processing,
        new Promise<'still_waiting'>((resolve) =>
          setTimeout(() => resolve('still_waiting'), 20),
        ),
      ]);
      expect(result).toEqual({ status: 'in_flight', eventId });
      expect(await store.status(eventId)).toMatchObject({
        status: 'processing',
        attemptCount: 0,
      });
    } finally {
      allowCommit();
    }

    await vi.waitFor(async () => {
      await expect(store.status(eventId)).resolves.toMatchObject({
        status: 'processed',
        attemptCount: 0,
      });
    });
    expect(sideEffects).toBe(1);
    await expect(pipeline.process(blogEvent())).resolves.toEqual({
      status: 'duplicate',
      eventId,
    });
  });

  it('counts a real failure once when an aborted in-flight handler later rejects', async () => {
    const store = new InMemoryEventDedupStore({ leaseMs: 30 });
    const abort = new AbortController();
    let handlerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      handlerStarted = resolve;
    });
    let rejectHandler!: (error: Error) => void;
    const handlerResult = new Promise<never>((_resolve, reject) => {
      rejectHandler = reject;
    });
    const pipeline = new AsyncEventPipeline({
      dedupStore: store,
      handler: async () => {
        handlerStarted();
        await handlerResult;
      },
      maxAttempts: 3,
      claimHeartbeatMs: 5,
    });

    const processing = pipeline.process(blogEvent(), { signal: abort.signal });
    await started;
    abort.abort(new DOMException('scene deadline exceeded', 'TimeoutError'));

    try {
      const result = await Promise.race([
        processing,
        new Promise<'still_waiting'>((resolve) =>
          setTimeout(() => resolve('still_waiting'), 20),
        ),
      ]);
      expect(result).toEqual({ status: 'in_flight', eventId });
    } finally {
      rejectHandler(new Error('handler stopped after abort'));
      await processing.catch(() => undefined);
    }

    await vi.waitFor(async () => {
      await expect(store.status(eventId)).resolves.toMatchObject({
        status: 'processing',
        attemptCount: 1,
      });
    });
    expect((await store.status(eventId))?.status).not.toBe('dead_lettered');
  });

  it('fences stale completions after an expired claim is reclaimed', async () => {
    const store = new InMemoryEventDedupStore({ leaseMs: 1_000 });
    const input = {
      eventId,
      eventType: 'blog.created',
      payload: blogEvent(),
      payloadHash: 'a'.repeat(64),
      at: '2026-11-23T00:00:00.000Z',
    };

    const first = await store.begin(input);
    expect(first.status).toBe('new');
    if (first.status !== 'new') throw new Error('expected a new claim');

    const reclaimed = await store.begin({
      ...input,
      at: '2026-11-23T00:00:02.000Z',
    });
    expect(reclaimed.status).toBe('retry');
    if (reclaimed.status !== 'retry') throw new Error('expected a retry claim');
    expect(reclaimed.claim.token).not.toBe(first.claim.token);

    await expect(
      store.renew(first.claim, '2026-11-23T00:00:03.000Z'),
    ).rejects.toBeInstanceOf(EventClaimLostError);
    await expect(
      store.succeed(first.claim, '2026-11-23T00:00:03.000Z'),
    ).rejects.toBeInstanceOf(EventClaimLostError);
    await expect(
      store.fail(first.claim, 'stale failure', '2026-11-23T00:00:03.000Z'),
    ).rejects.toBeInstanceOf(EventClaimLostError);
    await expect(
      store.deadLetter(
        first.claim,
        'stale dead letter',
        '2026-11-23T00:00:03.000Z',
      ),
    ).rejects.toBeInstanceOf(EventClaimLostError);
    await expect(store.status(eventId)).resolves.toMatchObject({
      status: 'processing',
      attemptCount: 0,
    });

    await store.succeed(reclaimed.claim, '2026-11-23T00:00:04.000Z');
    await expect(store.status(eventId)).resolves.toMatchObject({
      status: 'processed',
      attemptCount: 0,
    });
  });

  it('deduplicates across concurrent processBatch workers', async () => {
    let handled = 0;
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: async () => {
        handled += 1;
        await new Promise((resolve) => setTimeout(resolve, 1));
      },
      clock: () => new Date(FIXED_TIME),
    });

    const results = await pipeline.processBatch(
      [blogEvent(), blogEvent(), blogEvent()],
      3,
    );

    expect(
      results.filter((result) => result.status === 'processed'),
    ).toHaveLength(1);
    expect(handled).toBe(1);
  });
});
