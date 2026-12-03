import {
  aiStreamEventSchema,
  xRayTraceSummarySchema,
  type ActionProposal,
  type AiStreamEvent,
  type ExecutionStrategy,
  type XRayTraceSummary,
} from '@dianping/contracts';

import type { DegradationReason } from '../gateway/peak-degradation.js';
import type {
  ActionProposalRecord,
  RunExecutionClaim,
  RunStatus,
  RunStatusUpdate,
} from '../ledger/types.js';
import type {
  RuntimeLedger,
  RunEventEmitter,
  StandardRuntimeEventPayload,
  StandardRuntimeEventType,
} from './types.js';

type StreamEventType = AiStreamEvent['eventType'];

export type RunEventListener = (event: AiStreamEvent) => void;

/**
 * In-process fan-out. Durable replay is the ledger's job; this hub only carries
 * a live run to currently connected SSE clients.
 */
export class RuntimeEventHub {
  private readonly listeners = new Map<string, Set<RunEventListener>>();

  subscribe(runId: string, listener: RunEventListener): () => void {
    let set = this.listeners.get(runId);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(runId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(runId);
    };
  }

  publish(event: AiStreamEvent): void {
    const listeners = this.listeners.get(event.runId);
    if (listeners === undefined) return;
    for (const listener of [...listeners]) listener(event);
  }
}

export interface LedgerRunEventEmitterOptions {
  runId: string;
  ledger: RuntimeLedger;
  hub: RuntimeEventHub;
  uuid: () => string;
  claim?: RunExecutionClaim | undefined;
  /** Last persisted event already seen by the caller. `null` means none. */
  initialCursor?: string | null;
}

const STREAM_EVENT_TYPES: ReadonlySet<string> = new Set([
  'route_decided',
  'turn_started',
  'tool_called',
  'tool_blocked',
  'memory_recalled',
  'knowledge_cited',
  'proposal_created',
  'degraded',
  'result_submitted',
  'run_finished',
  'run.status',
  'assistant.delta',
  'tool.started',
  'tool.completed',
  'proposal.created',
  'run.completed',
  'run.failed',
]);

const PAGE_SIZE = 1_000;

/**
 * Builds one validated AiStreamEvent per state change. Ledger-owned state
 * transitions are published from their persisted rows (`sync`), while
 * stream-only deltas are appended once. Either path advances the same cursor,
 * so no event is ever published twice.
 */
export class LedgerRunEventEmitter implements RunEventEmitter {
  private readonly runId: string;
  private readonly ledger: RuntimeLedger;
  private readonly hub: RuntimeEventHub;
  private readonly uuid: () => string;
  private readonly claim: RunExecutionClaim | undefined;
  private cursor: string | null;

  constructor(options: LedgerRunEventEmitterOptions) {
    this.runId = options.runId;
    this.ledger = options.ledger;
    this.hub = options.hub;
    this.uuid = options.uuid;
    this.claim = options.claim;
    this.cursor = options.initialCursor ?? null;
  }

  async sync(): Promise<AiStreamEvent[]> {
    const published: AiStreamEvent[] = [];
    let page = await this.ledger.listEventsAfter(
      this.runId,
      this.cursor ?? undefined,
      { limit: PAGE_SIZE },
    );
    while (page.length > 0) {
      for (const event of page) {
        const streamEvent = streamEventFromRecord(this.runId, event);
        if (streamEvent !== undefined) {
          this.hub.publish(streamEvent);
          published.push(streamEvent);
        }
        this.cursor = event.eventId;
      }
      if (page.length < PAGE_SIZE) break;
      page = await this.ledger.listEventsAfter(
        this.runId,
        this.cursor ?? undefined,
        {
          limit: PAGE_SIZE,
        },
      );
    }
    return published;
  }

  emitStandard<T extends StandardRuntimeEventType>(
    eventType: T,
    payload: StandardRuntimeEventPayload<T>,
  ): Promise<AiStreamEvent> {
    return this.append(eventType, payload);
  }

  async transition(
    status: RunStatus,
    options: RunStatusUpdate = {},
  ): Promise<AiStreamEvent[]> {
    await this.ledger.updateRunStatus(this.runId, status, options, this.claim);
    return this.sync();
  }

  delta(delta: string): Promise<AiStreamEvent> {
    return this.append('assistant.delta', { delta });
  }

  toolStarted(input: {
    toolCallId: string;
    toolName: string;
    arguments: Record<string, unknown>;
  }): Promise<AiStreamEvent> {
    return this.append('tool.started', input);
  }

  toolCompleted(input: {
    toolCallId: string;
    result: unknown;
    durationMs: number;
  }): Promise<AiStreamEvent> {
    return this.append('tool.completed', input);
  }

  private async append(
    eventType: StreamEventType,
    payload: unknown,
  ): Promise<AiStreamEvent> {
    const eventId = this.uuid();
    const persisted = await this.ledger.appendEvent(
      this.runId,
      {
        eventType,
        payload,
        eventId,
      },
      this.claim,
    );
    const event = aiStreamEventSchema.parse({
      eventId: persisted.eventId,
      runId: persisted.runId,
      sequence: persisted.sequence,
      occurredAt: persisted.occurredAt,
      eventType,
      payload,
    });
    this.cursor = persisted.eventId;
    this.hub.publish(event);
    return event;
  }
}

export function streamEventFromRecord(
  runId: string,
  event: {
    eventId: string;
    sequence: number;
    eventType: string;
    payload: unknown;
    occurredAt: string;
  },
): AiStreamEvent | undefined {
  if (!STREAM_EVENT_TYPES.has(event.eventType)) return undefined;
  let payload: unknown = event.payload;
  if (event.eventType === 'proposal.created') {
    if (!isActionProposalRecord(event.payload)) return undefined;
    payload = toActionProposal(event.payload);
  }
  const parsed = aiStreamEventSchema.safeParse({
    eventId: event.eventId,
    runId,
    sequence: event.sequence,
    occurredAt: event.occurredAt,
    eventType: event.eventType,
    payload,
  });
  return parsed.success ? parsed.data : undefined;
}

function isActionProposalRecord(value: unknown): value is ActionProposalRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.proposalId === 'string' &&
    typeof record.runId === 'string' &&
    typeof record.sceneId === 'string' &&
    typeof record.toolName === 'string' &&
    typeof record.arguments === 'object' &&
    record.arguments !== null &&
    !Array.isArray(record.arguments) &&
    (record.riskLevel === 'reversible_write' ||
      record.riskLevel === 'financial_write') &&
    typeof record.status === 'string' &&
    typeof record.idempotencyKey === 'string' &&
    typeof record.version === 'number' &&
    typeof record.createdAt === 'string' &&
    typeof record.updatedAt === 'string' &&
    (record.expiresAt === null || typeof record.expiresAt === 'string') &&
    (record.failureReason === null || typeof record.failureReason === 'string')
  );
}

export function toActionProposal(record: ActionProposalRecord): ActionProposal {
  return {
    proposalId: record.proposalId,
    runId: record.runId,
    sceneId: record.sceneId,
    toolName: record.toolName,
    arguments: record.arguments,
    riskLevel: record.riskLevel,
    status: record.status,
    idempotencyKey: record.idempotencyKey,
    version: record.version,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.expiresAt === null ? {} : { expiresAt: record.expiresAt }),
    ...(record.failureReason === null
      ? {}
      : { failureReason: record.failureReason }),
  };
}

export interface XRaySummaryInput {
  runId: string;
  sceneId: string;
  strategy: ExecutionStrategy;
  status: RunStatus;
  routeReason: string;
  turnCount: number;
  toolCallCount: number;
  inputTokens: number;
  outputTokens: number;
  totalCostUsd: number;
  degraded: boolean;
  degradationReason?: DegradationReason | undefined;
  memoryHitCount?: number | undefined;
  sessionContext?: XRayTraceSummary['sessionContext'];
  knowledgeVersionHashes?: readonly string[] | undefined;
  langfuseTraceId?: string | undefined;
  startedAt: string;
  completedAt?: string | undefined;
}

const SHA256_HEX = /^[a-f0-9]{64}$/;

export function buildXRaySummary(input: XRaySummaryInput): XRayTraceSummary {
  const knowledgeVersionHashes = [
    ...new Set(
      (input.knowledgeVersionHashes ?? []).filter((hash) =>
        SHA256_HEX.test(hash),
      ),
    ),
  ];
  return xRayTraceSummarySchema.parse({
    runId: input.runId,
    sceneId: input.sceneId,
    strategy: input.strategy,
    status: input.status,
    routeReason: input.routeReason.slice(0, 500),
    turnCount: input.turnCount,
    toolCallCount: input.toolCallCount,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    totalCostUsd: roundUsd(input.totalCostUsd),
    degraded: input.degraded,
    ...(input.degradationReason === undefined
      ? {}
      : { degradationReason: input.degradationReason }),
    ...(input.memoryHitCount === undefined
      ? {}
      : { memoryHitCount: input.memoryHitCount }),
    ...(knowledgeVersionHashes.length === 0 ? {} : { knowledgeVersionHashes }),
    ...(input.sessionContext === undefined ? {} : { sessionContext: input.sessionContext }),
    ...(input.langfuseTraceId === undefined
      ? {}
      : { langfuseTraceId: input.langfuseTraceId }),
    startedAt: input.startedAt,
    ...(input.completedAt === undefined
      ? {}
      : { completedAt: input.completedAt }),
  });
}

function roundUsd(value: number): number {
  return Math.round(value * 100_000_000) / 100_000_000;
}

/**
 * Minimal multicast channel for one run's live events. `close` settles all
 * waiting readers so an SSE response ends when the run pauses or terminates.
 */
export class EventChannel implements AsyncIterable<AiStreamEvent> {
  private readonly queue: AiStreamEvent[] = [];
  private readonly waiters: Array<
    (result: IteratorResult<AiStreamEvent>) => void
  > = [];
  private closed = false;

  push(event: AiStreamEvent): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter({ value: event, done: false });
      return;
    }
    this.queue.push(event);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<AiStreamEvent> {
    return {
      next: () => this.next(),
    };
  }

  private next(): Promise<IteratorResult<AiStreamEvent>> {
    const queued = this.queue.shift();
    if (queued !== undefined) {
      return Promise.resolve({ value: queued, done: false });
    }
    if (this.closed) {
      return Promise.resolve({ value: undefined, done: true });
    }
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }
}
