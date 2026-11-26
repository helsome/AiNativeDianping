import {
  dianpingDomainEventSchema,
  type DianpingDomainEvent,
} from '@dianping/contracts';

import {
  AsyncEventConflictError,
  type AiRuntime,
  type AsyncProcessResult,
  type SceneRegistry,
} from '@dianping/ai-core';

/** Routes one broker event to every async scene that explicitly declares it. */
export function createDomainEventProcessor(
  runtime: AiRuntime,
  scenes: SceneRegistry,
): (input: unknown, signal?: AbortSignal) => Promise<AsyncProcessResult> {
  return async (input, signal) => {
    const event = dianpingDomainEventSchema.parse(input);
    const matchingScenes = scenes
      .list()
      .filter(
        (scene) =>
          scene.strategy === 'async_event_pipeline' &&
          scene.async?.eventTypes.includes(event.eventType) === true,
      );
    if (matchingScenes.length === 0) {
      return {
        status: 'dead_lettered',
        eventId: event.eventId,
        attempts: 0,
      };
    }

    let processed = false;
    for (const scene of matchingScenes) {
      const started = await runtime.startRun(
        {
          sceneId: scene.sceneId,
          input: event.eventType,
          userId: eventUserId(event),
          metadata: { event },
        },
        signal === undefined ? {} : { signal },
      );
      for await (const _event of started.events) {
        // Draining waits for the detached runtime execution to reach a terminal event.
      }
      const run = await runtime.getRun(started.runId);
      if (run.status !== 'completed') {
        if (run.errorCode === 'event_dedup_conflict') {
          throw new AsyncEventConflictError(event.eventId);
        }
        throw new Error(
          `Async scene ${scene.sceneId} ended with status ${run.status}`,
        );
      }
      const outcome = readOutcome(run.output);
      if (outcome === 'retry_later' || outcome === 'in_flight') {
        return { status: outcome, eventId: event.eventId };
      }
      if (outcome === 'dead_lettered') {
        return {
          status: 'dead_lettered',
          eventId: event.eventId,
          attempts: 0,
        };
      }
      if (outcome === 'processed') processed = true;
    }
    return processed
      ? { status: 'processed', eventId: event.eventId, attempts: 1 }
      : { status: 'duplicate', eventId: event.eventId };
  };
}

function eventUserId(event: DianpingDomainEvent): string {
  const candidate = Reflect.get(event.payload, 'userId');
  return typeof candidate === 'string' && /^[1-9]\d*$/.test(candidate)
    ? candidate
    : '1';
}

function readOutcome(
  output: unknown,
): 'processed' | 'duplicate' | 'retry_later' | 'in_flight' | 'dead_lettered' {
  if (typeof output !== 'object' || output === null) {
    throw new Error('Async scene completed without a structured outcome');
  }
  const wrappedResult = Reflect.get(output, 'result');
  const outcomeSource =
    typeof wrappedResult === 'object' && wrappedResult !== null
      ? wrappedResult
      : output;
  const outcome = Reflect.get(outcomeSource, 'outcome');
  if (
    outcome === 'processed' ||
    outcome === 'duplicate' ||
    outcome === 'retry_later' ||
    outcome === 'in_flight' ||
    outcome === 'dead_lettered'
  ) {
    return outcome;
  }
  throw new Error('Async scene returned an invalid outcome');
}
