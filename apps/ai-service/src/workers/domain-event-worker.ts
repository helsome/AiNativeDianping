import type { ChannelModel } from 'amqplib';

import {
  AsyncEventPipeline,
  type AsyncEventDedupStore,
  type AsyncEventHandler,
  type AsyncProcessResult,
} from '@dianping/ai-core';
import {
  dianpingDomainEventSchema,
  type DianpingDomainEvent,
} from '@dianping/contracts';

import {
  RabbitEventWorker,
  type RabbitEventWorkerStatus,
} from '../rabbit-worker.js';

import {
  isUgcGovernanceEvent,
  UGC_GOVERNANCE_EVENT_TYPES,
  UGC_GOVERNANCE_SCENE_ID,
  type UgcGovernanceEventType,
} from '../scenes/ugc-async-governance/index.js';

export type DomainEventFallbackProcessor = (
  input: unknown,
  signal?: AbortSignal,
) => Promise<AsyncProcessResult>;

/**
 * Parent-side glue for injecting the UGC handler into the one shared
 * AsyncEventPipeline. `kernel.self_check` (and every future event type owned by
 * another scene) keeps its existing handler untouched.
 */
export function createDomainEventHandlerMultiplexer(options: {
  readonly ugcHandler: AsyncEventHandler;
  readonly fallbackHandler: AsyncEventHandler;
}): AsyncEventHandler {
  return async (event, context) => {
    if (isUgcGovernanceEvent(event)) {
      await options.ugcHandler(event, context);
      return;
    }
    await options.fallbackHandler(event, context);
  };
}

export interface UgcDomainEventWorkerOptions {
  readonly url: string;
  readonly dedupStore: AsyncEventDedupStore;
  readonly handler: AsyncEventHandler;
  /**
   * Existing broker processor for events this worker does not own. Required so a
   * competing consumer never dead-letters `kernel.self_check` by accident.
   */
  readonly fallbackProcessor: DomainEventFallbackProcessor;
  readonly eventTypes?: readonly UgcGovernanceEventType[];
  readonly scope?: string;
  readonly prefetch?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: (attempt: number) => number;
  readonly claimHeartbeatMs?: number;
  readonly onDeadLetter?: (event: DianpingDomainEvent, error: unknown) => void;
  readonly connect?: (url: string) => Promise<ChannelModel>;
  readonly reconnectMinDelayMs?: number;
  readonly reconnectMaxDelayMs?: number;
  readonly shutdownGraceMs?: number;
  readonly logger?: Pick<Console, 'error' | 'info' | 'warn'>;
}

export interface UgcDomainEventWorker {
  start(): Promise<void>;
  close(): Promise<void>;
  status(): RabbitEventWorkerStatus;
  processEvent(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<AsyncProcessResult>;
  readonly pipeline: AsyncEventPipeline;
}

/**
 * Thin Strategy D worker over the core pipeline and Rabbit adapter. Retries,
 * claim fencing, and DLQ routing stay in the core; this factory only adds the
 * UGC event-type boundary and the parent fallback.
 */
export function createUgcDomainEventWorker(
  options: UgcDomainEventWorkerOptions,
): UgcDomainEventWorker {
  const ownedTypes = options.eventTypes ?? UGC_GOVERNANCE_EVENT_TYPES;
  const scope = options.scope ?? UGC_GOVERNANCE_SCENE_ID;
  const pipeline = new AsyncEventPipeline({
    dedupStore: options.dedupStore,
    handler: options.handler,
    eventTypes: ownedTypes,
    ...(options.maxAttempts === undefined
      ? {}
      : { maxAttempts: options.maxAttempts }),
    ...(options.retryDelayMs === undefined
      ? {}
      : { retryDelayMs: options.retryDelayMs }),
    ...(options.claimHeartbeatMs === undefined
      ? {}
      : { claimHeartbeatMs: options.claimHeartbeatMs }),
    ...(options.onDeadLetter === undefined
      ? {}
      : { onDeadLetter: options.onDeadLetter }),
  });

  const processEvent = async (
    input: unknown,
    signal?: AbortSignal,
  ): Promise<AsyncProcessResult> => {
    const event = dianpingDomainEventSchema.parse(input);
    if (isUgcGovernanceEvent(event)) {
      return pipeline.process(event, {
        scope,
        ...(signal === undefined ? {} : { signal }),
      });
    }
    return options.fallbackProcessor(input, signal);
  };

  const worker = new RabbitEventWorker({
    url: options.url,
    processEvent,
    ...(options.prefetch === undefined
      ? {}
      : { prefetch: options.prefetch }),
    ...(options.connect === undefined ? {} : { connect: options.connect }),
    ...(options.reconnectMinDelayMs === undefined
      ? {}
      : { reconnectMinDelayMs: options.reconnectMinDelayMs }),
    ...(options.reconnectMaxDelayMs === undefined
      ? {}
      : { reconnectMaxDelayMs: options.reconnectMaxDelayMs }),
    ...(options.shutdownGraceMs === undefined
      ? {}
      : { shutdownGraceMs: options.shutdownGraceMs }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });

  return {
    pipeline,
    processEvent,
    start: () => worker.start(),
    close: () => worker.close(),
    status: () => worker.status(),
  };
}
