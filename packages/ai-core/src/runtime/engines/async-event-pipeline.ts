import { createHash, randomUUID } from 'node:crypto';

import {
  dianpingDomainEventSchema,
  type DianpingDomainEvent,
  type ExecutionStrategy,
} from '@dianping/contracts';

import { canonicalJson } from '../../ledger/canonical.js';
import {
  EngineConfigurationError,
  metricsOf,
  sceneAbortSignal,
} from '../engine-helpers.js';
import type { EngineContext, EngineOutcome, StrategyEngine } from '../types.js';

export type DedupStatus =
  'received' | 'processing' | 'processed' | 'failed' | 'dead_lettered';

export interface DedupEntry {
  eventId: string;
  eventType: string;
  payloadHash: string;
  status: DedupStatus;
  attemptCount: number;
  lastError?: string;
  receivedAt: string;
  processedAt?: string;
}

declare const eventClaimTokenBrand: unique symbol;

export type EventClaimToken = string & {
  readonly [eventClaimTokenBrand]: true;
};

export interface EventDedupClaim {
  readonly eventId: string;
  readonly token: EventClaimToken;
}

export type BeginDedupResult =
  | { status: 'new'; attemptCount: number; claim: EventDedupClaim }
  | { status: 'retry'; attemptCount: number; claim: EventDedupClaim }
  | { status: 'duplicate' }
  | { status: 'busy' }
  | { status: 'conflict' }
  | { status: 'dead_lettered'; attemptCount: number };

export interface AsyncEventDedupStore {
  begin(input: {
    eventId: string;
    eventType: string;
    payload: unknown;
    payloadHash: string;
    at: string;
  }): Promise<BeginDedupResult>;
  renew(claim: EventDedupClaim, at: string): Promise<void>;
  succeed(claim: EventDedupClaim, at: string): Promise<void>;
  fail(claim: EventDedupClaim, error: string, at: string): Promise<number>;
  deadLetter(claim: EventDedupClaim, error: string, at: string): Promise<void>;
  status(eventId: string): Promise<DedupEntry | undefined>;
}

interface InMemoryDedupEntry extends DedupEntry {
  claimToken?: EventClaimToken;
  leaseExpiresAt?: number;
}

export interface InMemoryEventDedupStoreOptions {
  leaseMs?: number;
}

export class EventClaimLostError extends Error {
  readonly code = 'event_claim_lost';
  readonly eventId: string;

  constructor(eventId: string) {
    super(`Event claim for ${eventId} is no longer current`);
    this.name = 'EventClaimLostError';
    this.eventId = eventId;
  }
}

export class InMemoryEventDedupStore implements AsyncEventDedupStore {
  private readonly entries = new Map<string, InMemoryDedupEntry>();
  private readonly leaseMs: number;

  constructor(options: InMemoryEventDedupStoreOptions = {}) {
    this.leaseMs = options.leaseMs ?? 30_000;
    if (!Number.isInteger(this.leaseMs) || this.leaseMs < 1) {
      throw new RangeError('leaseMs must be a positive integer');
    }
  }

  async begin(input: {
    eventId: string;
    eventType: string;
    payload: unknown;
    payloadHash: string;
    at: string;
  }): Promise<BeginDedupResult> {
    const atMs = instantMs(input.at);
    const existing = this.entries.get(input.eventId);
    if (existing === undefined) {
      const claim = issueClaim(input.eventId);
      this.entries.set(input.eventId, {
        eventId: input.eventId,
        eventType: input.eventType,
        payloadHash: input.payloadHash,
        status: 'processing',
        attemptCount: 0,
        receivedAt: input.at,
        claimToken: claim.token,
        leaseExpiresAt: atMs + this.leaseMs,
      });
      return { status: 'new', attemptCount: 0, claim };
    }
    if (existing.payloadHash !== input.payloadHash) {
      return { status: 'conflict' };
    }
    if (existing.status === 'processed') {
      return { status: 'duplicate' };
    }
    if (existing.status === 'dead_lettered') {
      return {
        status: 'dead_lettered',
        attemptCount: existing.attemptCount,
      };
    }
    if (
      existing.status === 'processing' &&
      existing.leaseExpiresAt !== undefined &&
      existing.leaseExpiresAt > atMs
    ) {
      return { status: 'busy' };
    }

    const claim = issueClaim(input.eventId);
    existing.status = 'processing';
    existing.claimToken = claim.token;
    existing.leaseExpiresAt = atMs + this.leaseMs;
    return { status: 'retry', attemptCount: existing.attemptCount, claim };
  }

  async renew(claim: EventDedupClaim, at: string): Promise<void> {
    const entry = this.requireCurrentClaim(claim);
    entry.leaseExpiresAt = instantMs(at) + this.leaseMs;
  }

  async succeed(claim: EventDedupClaim, at: string): Promise<void> {
    const entry = this.requireCurrentClaim(claim);
    entry.status = 'processed';
    entry.processedAt = at;
    delete entry.claimToken;
    delete entry.leaseExpiresAt;
  }

  async fail(
    claim: EventDedupClaim,
    error: string,
    at: string,
  ): Promise<number> {
    const entry = this.requireCurrentClaim(claim);
    entry.attemptCount += 1;
    entry.lastError = `${at}: ${error}`;
    entry.leaseExpiresAt = instantMs(at) + this.leaseMs;
    return entry.attemptCount;
  }

  async deadLetter(
    claim: EventDedupClaim,
    error: string,
    at: string,
  ): Promise<void> {
    const entry = this.requireCurrentClaim(claim);
    entry.status = 'dead_lettered';
    entry.lastError = `${at}: ${error}`;
    delete entry.claimToken;
    delete entry.leaseExpiresAt;
  }

  async status(eventId: string): Promise<DedupEntry | undefined> {
    const entry = this.entries.get(eventId);
    if (entry === undefined) return undefined;
    return {
      eventId: entry.eventId,
      eventType: entry.eventType,
      payloadHash: entry.payloadHash,
      status: entry.status,
      attemptCount: entry.attemptCount,
      receivedAt: entry.receivedAt,
      ...(entry.lastError === undefined ? {} : { lastError: entry.lastError }),
      ...(entry.processedAt === undefined
        ? {}
        : { processedAt: entry.processedAt }),
    };
  }

  private requireCurrentClaim(claim: EventDedupClaim): InMemoryDedupEntry {
    const entry = this.entries.get(claim.eventId);
    if (
      entry === undefined ||
      entry.status !== 'processing' ||
      entry.claimToken !== claim.token
    ) {
      throw new EventClaimLostError(claim.eventId);
    }
    return entry;
  }
}

export interface AsyncEventHandlerContext {
  /** Aborts as soon as the durable claim is lost or the caller shuts down. */
  signal: AbortSignal;
  /** Stable key that every non-idempotent downstream write must deduplicate. */
  idempotencyKey: string;
}

export type AsyncEventHandler = (
  event: DianpingDomainEvent,
  context: AsyncEventHandlerContext,
) => Promise<void> | void;

export interface AsyncEventPipelineOptions {
  dedupStore: AsyncEventDedupStore;
  handler: AsyncEventHandler;
  eventTypes?: readonly string[];
  maxAttempts?: number;
  retryDelayMs?: (attempt: number) => number;
  sleep?: (ms: number) => Promise<void>;
  clock?: () => Date;
  claimHeartbeatMs?: number;
  onDeadLetter?: (event: DianpingDomainEvent, error: unknown) => void;
}

export type AsyncProcessResult =
  | { status: 'processed'; eventId: string; attempts: number }
  | { status: 'duplicate'; eventId: string }
  | { status: 'retry_later'; eventId: string }
  | { status: 'in_flight'; eventId: string }
  | { status: 'dead_lettered'; eventId: string; attempts: number };

interface HandlerSucceeded {
  kind: 'succeeded';
}

interface HandlerFailed {
  kind: 'failed';
  error: unknown;
}

type HandlerSettlement = HandlerSucceeded | HandlerFailed;
type HandlerRace = HandlerSettlement | { kind: 'aborted' };

interface ClaimHeartbeat {
  stop(): Promise<void>;
  error(): unknown;
}

export interface AsyncProcessOptions {
  /** Isolates dedup state between scenes that share one pipeline instance. */
  scope?: string;
  signal?: AbortSignal;
}

export class AsyncEventConflictError extends Error {
  readonly code = 'event_dedup_conflict';
  readonly status = 409;
  readonly eventId: string;

  constructor(eventId: string) {
    super(`Event ${eventId} was delivered with a different payload`);
    this.name = 'AsyncEventConflictError';
    this.eventId = eventId;
  }
}

/**
 * Strategy D transport core: validate, dedup by event id and payload hash,
 * retry with backoff, then dead-letter. The same event delivered twice is a
 * no-op regardless of where the first delivery stopped.
 */
export class AsyncEventPipeline {
  private readonly options: AsyncEventPipelineOptions;
  private readonly maxAttempts: number;
  private readonly claimHeartbeatMs: number;

  constructor(options: AsyncEventPipelineOptions) {
    this.options = options;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.claimHeartbeatMs = options.claimHeartbeatMs ?? 10_000;
    if (!Number.isInteger(this.maxAttempts) || this.maxAttempts < 1) {
      throw new RangeError('maxAttempts must be a positive integer');
    }
    if (!Number.isInteger(this.claimHeartbeatMs) || this.claimHeartbeatMs < 1) {
      throw new RangeError('claimHeartbeatMs must be a positive integer');
    }
  }

  async process(
    input: unknown,
    options: AsyncProcessOptions = {},
  ): Promise<AsyncProcessResult> {
    options.signal?.throwIfAborted();
    const event = dianpingDomainEventSchema.parse(input);
    if (
      this.options.eventTypes !== undefined &&
      !this.options.eventTypes.includes(event.eventType)
    ) {
      throw new EngineConfigurationError(
        `Event ${event.eventType} is not handled by this pipeline`,
      );
    }

    const dedupEventId =
      options.scope === undefined
        ? event.eventId
        : `${options.scope}:${event.eventId}`;
    const payloadHash = createHash('sha256')
      .update(canonicalJson(event), 'utf8')
      .digest('hex');
    const at = this.nowIso();
    const begin = await this.options.dedupStore.begin({
      eventId: dedupEventId,
      eventType: event.eventType,
      payload: event,
      payloadHash,
      at,
    });
    if (begin.status === 'duplicate') {
      return { status: 'duplicate', eventId: event.eventId };
    }
    if (begin.status === 'busy') {
      return { status: 'retry_later', eventId: event.eventId };
    }
    if (begin.status === 'conflict') {
      throw new AsyncEventConflictError(event.eventId);
    }
    if (begin.status === 'dead_lettered') {
      return {
        status: 'dead_lettered',
        eventId: event.eventId,
        attempts: begin.attemptCount,
      };
    }

    const claim = begin.claim;
    const claimAbort = new AbortController();
    const signal =
      options.signal === undefined
        ? claimAbort.signal
        : AbortSignal.any([options.signal, claimAbort.signal]);
    const heartbeat = this.startClaimHeartbeat(claim, claimAbort);
    let heartbeatDetached = false;
    let attempt = begin.attemptCount;
    let lastError: unknown;
    try {
      while (attempt < this.maxAttempts) {
        if (signal.aborted) {
          const heartbeatError = heartbeat.error();
          if (heartbeatError !== undefined) throw heartbeatError;
          return { status: 'retry_later', eventId: event.eventId };
        }

        attempt += 1;
        const settlement = Promise.resolve().then(
          async (): Promise<HandlerSettlement> => {
            try {
              await this.options.handler(event, {
                signal,
                idempotencyKey: dedupEventId,
              });
              return { kind: 'succeeded' };
            } catch (error) {
              return { kind: 'failed', error };
            }
          },
        );
        const first = await raceHandlerWithAbort(settlement, signal);
        if (first.kind === 'aborted') {
          const heartbeatError = heartbeat.error();
          if (heartbeatError !== undefined) throw heartbeatError;
          heartbeatDetached = true;
          this.settleInFlight({
            settlement,
            heartbeat,
            claim,
            event,
          });
          return { status: 'in_flight', eventId: event.eventId };
        }

        if (first.kind === 'failed') {
          lastError = heartbeat.error() ?? first.error;
          const failedAttempts = await this.options.dedupStore.fail(
            claim,
            messageOf(lastError),
            this.nowIso(),
          );
          attempt = failedAttempts;
          if (attempt >= this.maxAttempts) break;
          const delay = this.options.retryDelayMs?.(attempt) ?? 0;
          if (delay > 0) {
            try {
              await abortableSleep(
                this.options.sleep ?? defaultSleep,
                delay,
                signal,
              );
            } catch (error) {
              const heartbeatError = heartbeat.error();
              if (heartbeatError !== undefined) throw heartbeatError;
              if (options.signal?.aborted === true) {
                return { status: 'retry_later', eventId: event.eventId };
              }
              throw error;
            }
          }
          continue;
        }

        await heartbeat.stop();
        const heartbeatError = heartbeat.error();
        if (heartbeatError !== undefined) throw heartbeatError;
        await this.options.dedupStore.succeed(claim, this.nowIso());
        return {
          status: 'processed',
          eventId: event.eventId,
          attempts: attempt,
        };
      }

      await heartbeat.stop();
      await this.options.dedupStore.deadLetter(
        claim,
        messageOf(lastError),
        this.nowIso(),
      );
      this.options.onDeadLetter?.(event, lastError);
      return {
        status: 'dead_lettered',
        eventId: event.eventId,
        attempts: attempt,
      };
    } finally {
      if (!heartbeatDetached) await heartbeat.stop();
    }
  }

  private settleInFlight(input: {
    settlement: Promise<HandlerSettlement>;
    heartbeat: ClaimHeartbeat;
    claim: EventDedupClaim;
    event: DianpingDomainEvent;
  }): void {
    void (async () => {
      const settled = await input.settlement;
      await input.heartbeat.stop();
      if (input.heartbeat.error() !== undefined) return;

      if (settled.kind === 'succeeded') {
        await this.options.dedupStore.succeed(input.claim, this.nowIso());
        return;
      }

      const failedAttempts = await this.options.dedupStore.fail(
        input.claim,
        messageOf(settled.error),
        this.nowIso(),
      );
      if (failedAttempts < this.maxAttempts) return;
      await this.options.dedupStore.deadLetter(
        input.claim,
        messageOf(settled.error),
        this.nowIso(),
      );
      this.options.onDeadLetter?.(input.event, settled.error);
    })().catch(() => undefined);
  }

  async processBatch(
    inputs: readonly unknown[],
    concurrency = 1,
  ): Promise<AsyncProcessResult[]> {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError('concurrency must be a positive integer');
    }
    const results: AsyncProcessResult[] = [];
    let next = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, Math.max(inputs.length, 1)) },
      async () => {
        while (next < inputs.length) {
          const index = next;
          next += 1;
          const input = inputs[index];
          if (input !== undefined) {
            results[index] = await this.process(input);
          }
        }
      },
    );
    await Promise.all(workers);
    return results;
  }

  private startClaimHeartbeat(
    claim: EventDedupClaim,
    controller: AbortController,
  ): ClaimHeartbeat {
    let stopped = false;
    let firstError: unknown;
    let pending = Promise.resolve();
    const timer = setInterval(() => {
      pending = pending
        .then(() => this.options.dedupStore.renew(claim, this.nowIso()))
        .catch((error: unknown) => {
          firstError ??= error;
          controller.abort(error);
        });
    }, this.claimHeartbeatMs);
    timer.unref();

    return {
      stop: async () => {
        if (!stopped) {
          stopped = true;
          clearInterval(timer);
        }
        await pending;
      },
      error: () => firstError,
    };
  }

  private nowIso(): string {
    return (this.options.clock ?? (() => new Date()))().toISOString();
  }
}

export class AsyncEventPipelineEngine implements StrategyEngine {
  readonly strategy: ExecutionStrategy = 'async_event_pipeline';
  private readonly pipeline: AsyncEventPipeline;

  constructor(pipeline: AsyncEventPipeline) {
    this.pipeline = pipeline;
  }

  async execute(context: EngineContext): Promise<EngineOutcome> {
    const plan = context.scene.async;
    if (plan === undefined) {
      throw new EngineConfigurationError(
        `Scene ${context.scene.sceneId} has no async plan`,
      );
    }
    const event = context.request.metadata?.['event'];
    if (event === undefined) {
      throw new EngineConfigurationError(
        'async_event_pipeline runs require metadata.event',
      );
    }
    const eventType =
      typeof event === 'object' && event !== null
        ? (event as Record<string, unknown>).eventType
        : undefined;
    if (typeof eventType !== 'string' || !plan.eventTypes.includes(eventType)) {
      throw new EngineConfigurationError(
        `Event ${String(eventType)} is not accepted by scene ${context.scene.sceneId}`,
      );
    }
    const result = await this.pipeline.process(event, {
      scope: context.scene.sceneId,
      signal: sceneAbortSignal(context),
    });
    const output = context.scene.outputSchema.parse({
      eventId: result.eventId,
      outcome: result.status,
    });
    return {
      status: 'completed',
      output,
      metrics: metricsOf({}),
    };
  }
}

function issueClaim(eventId: string): EventDedupClaim {
  return {
    eventId,
    token: randomUUID() as EventClaimToken,
  };
}

function instantMs(at: string): number {
  const timestamp = new Date(at).getTime();
  if (!Number.isFinite(timestamp))
    throw new TypeError(`Invalid instant: ${at}`);
  return timestamp;
}

function raceHandlerWithAbort(
  settlement: Promise<HandlerSettlement>,
  signal: AbortSignal,
): Promise<HandlerRace> {
  if (signal.aborted) return Promise.resolve({ kind: 'aborted' });
  return new Promise((resolve) => {
    let finished = false;
    const finish = (result: HandlerRace): void => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = (): void => finish({ kind: 'aborted' });
    signal.addEventListener('abort', onAbort, { once: true });
    void settlement.then(finish);
  });
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortableSleep(
  sleep: (ms: number) => Promise<void>,
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    sleep(ms).then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
