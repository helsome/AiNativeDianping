import { describe, expect, it, vi } from 'vitest';

import { SceneRegistry, type AiRuntime } from '@dianping/ai-core';

import { createDomainEventProcessor } from '../src/event-runner.js';
import { createKernelEventSelfCheckScene } from '../src/self-check-scene.js';

const EVENT_ID = '44444444-4444-4444-8444-444444444444';

async function* completedEvents() {
  yield { eventType: 'run.completed' };
}

describe('createDomainEventProcessor', () => {
  it('reads the async outcome from the durable run result envelope', async () => {
    const scenes = new SceneRegistry();
    scenes.register(createKernelEventSelfCheckScene());
    const runtime = {
      startRun: vi.fn().mockResolvedValue({
        runId: '55555555-5555-4555-8555-555555555555',
        events: completedEvents(),
      }),
      getRun: vi.fn().mockResolvedValue({
        status: 'completed',
        output: {
          result: { eventId: EVENT_ID, outcome: 'processed' },
          xray: { status: 'completed' },
        },
      }),
    } as unknown as AiRuntime;

    const processEvent = createDomainEventProcessor(runtime, scenes);
    const result = await processEvent({
      schemaVersion: 1,
      eventId: EVENT_ID,
      eventType: 'kernel.self_check',
      aggregateType: 'kernel',
      aggregateId: '1',
      occurredAt: '2026-11-23T00:00:00.000Z',
      payload: { probe: 'ai-service' },
    });

    expect(result).toEqual({
      status: 'processed',
      eventId: EVENT_ID,
      attempts: 1,
    });
  });

  it('returns an uncertain in-flight effect without treating the run as failed', async () => {
    const scenes = new SceneRegistry();
    scenes.register(createKernelEventSelfCheckScene());
    const runtime = {
      startRun: vi.fn().mockResolvedValue({
        runId: '55555555-5555-4555-8555-555555555555',
        events: completedEvents(),
      }),
      getRun: vi.fn().mockResolvedValue({
        status: 'completed',
        output: {
          result: { eventId: EVENT_ID, outcome: 'in_flight' },
          xray: { status: 'completed' },
        },
      }),
    } as unknown as AiRuntime;

    const processEvent = createDomainEventProcessor(runtime, scenes);

    await expect(
      processEvent({
        schemaVersion: 1,
        eventId: EVENT_ID,
        eventType: 'kernel.self_check',
        aggregateType: 'kernel',
        aggregateId: '1',
        occurredAt: '2026-11-23T00:00:00.000Z',
        payload: { probe: 'ai-service' },
      }),
    ).resolves.toEqual({ status: 'in_flight', eventId: EVENT_ID });
  });

  it('preserves a durable event dedup conflict as a permanent typed error', async () => {
    const scenes = new SceneRegistry();
    scenes.register(createKernelEventSelfCheckScene());
    const runtime = {
      startRun: vi.fn().mockResolvedValue({
        runId: '55555555-5555-4555-8555-555555555555',
        events: completedEvents(),
      }),
      getRun: vi.fn().mockResolvedValue({
        status: 'failed',
        errorCode: 'event_dedup_conflict',
        output: {
          error: {
            code: 'event_dedup_conflict',
            message: `Event ${EVENT_ID} was delivered with a different payload`,
          },
        },
      }),
    } as unknown as AiRuntime;

    const processEvent = createDomainEventProcessor(runtime, scenes);

    await expect(
      processEvent({
        schemaVersion: 1,
        eventId: EVENT_ID,
        eventType: 'kernel.self_check',
        aggregateType: 'kernel',
        aggregateId: '1',
        occurredAt: '2026-11-23T00:00:00.000Z',
        payload: { probe: 'ai-service' },
      }),
    ).rejects.toMatchObject({
      name: 'AsyncEventConflictError',
      code: 'event_dedup_conflict',
      eventId: EVENT_ID,
    });
  });
});
