import type {
  AsyncEventHandlerContext,
  ConsolidationReport,
  ForgetReport,
  InvalidationResult,
  ShopWikiDocument,
  WikiMutationResult,
  WikiSourceMutation,
} from '@dianping/ai-core';
import type { DianpingDomainEvent } from '@dianping/contracts';

/** Scene that owns every UGC/knowledge event handled by this slice. */
export const UGC_GOVERNANCE_SCENE_ID = 'ugc.async_governance';

/** The only broker event types this scene owns. kernel.self_check stays with the parent. */
export const UGC_GOVERNANCE_EVENT_TYPES = [
  'blog.created',
  'comment.created',
  'voucher.changed',
  'shop.updated',
] as const;

export type UgcGovernanceEventType =
  (typeof UGC_GOVERNANCE_EVENT_TYPES)[number];

export type UgcGovernanceEvent = Extract<
  DianpingDomainEvent,
  { eventType: UgcGovernanceEventType }
>;

const UGC_EVENT_TYPE_SET: ReadonlySet<string> = new Set(
  UGC_GOVERNANCE_EVENT_TYPES,
);

export function isUgcGovernanceEvent(
  event: DianpingDomainEvent,
): event is UgcGovernanceEvent {
  return UGC_EVENT_TYPE_SET.has(event.eventType);
}

/**
 * Stable step identifiers. They are part of the durable effect-ledger identity,
 * so renaming one replays that step instead of resuming it.
 */
export const UGC_STEPS = [
  'fetch_blog',
  'fetch_comment',
  'fetch_blog_context',
  'fetch_vouchers',
  'classify_ugc',
  'moderate_comment',
  'refresh_shop_wiki',
  'invalidate_shop_wiki',
  'reindex_shop_wiki',
] as const;

export type UgcStepName = (typeof UGC_STEPS)[number];

export const UGC_AUDIT_ACTIONS = [
  'source_fetched',
  'ugc_classified',
  'ugc_flagged',
  'comment_moderated',
  'comment_already_moderated',
  'comment_not_visible',
  'permanent_conflict',
  'wiki_refreshed',
  'wiki_invalidated',
  'wiki_reindexed',
  'wiki_skipped',
  'stale_event_rejected',
] as const;

export type UgcAuditAction = (typeof UGC_AUDIT_ACTIONS)[number];

export type UgcTargetType = 'blog' | 'comment' | 'shop' | 'voucher';

export type UgcClassification =
  'benign' | 'spam' | 'abusive' | 'prompt_injection';

export interface UgcModerationVerdict {
  readonly classification: UgcClassification;
  /** Calibrated 0..1 confidence. Only high-confidence violations are acted on. */
  readonly confidence: number;
  readonly reasons: readonly string[];
}

export interface UgcClassificationInput {
  readonly kind: 'blog' | 'comment';
  readonly sourceId: string;
  readonly text: string;
  readonly authorId: string;
}

export interface UgcModerationClassifier {
  classify(
    input: UgcClassificationInput,
    signal?: AbortSignal,
  ): Promise<UgcModerationVerdict>;
}

export interface BlogSnapshot {
  readonly blogId: string;
  readonly shopId: string;
  readonly userId: string;
  readonly title: string;
  readonly content: string;
  readonly images?: string;
}

export interface CommentSnapshot {
  readonly commentId: string;
  readonly blogId: string;
  readonly userId: string;
  readonly content: string;
  readonly status: 0 | 1 | 2;
}

export interface VoucherSnapshot {
  readonly voucherId: string;
  readonly shopId: string;
  readonly title: string;
  readonly subTitle?: string;
  readonly rules?: string;
  readonly payValue: number;
  readonly actualValue: number;
  readonly type?: number;
  readonly status?: number;
}

/**
 * Authoritative Java reads. Event payloads only carry ids, so every handler
 * fetches the text it audits and indexes from this boundary.
 */
export interface DomainContentReader {
  getBlog(
    blogId: string,
    signal?: AbortSignal,
  ): Promise<BlogSnapshot | undefined>;
  getComment(
    commentId: string,
    signal?: AbortSignal,
  ): Promise<CommentSnapshot | undefined>;
  listVouchers(
    shopId: string,
    signal?: AbortSignal,
  ): Promise<readonly VoucherSnapshot[]>;
}

export interface CommentModerationRequest {
  readonly commentId: string;
  /** Only the review queue state is writable; deletion is never available. */
  readonly status: 1;
  readonly idempotencyKey: string;
  readonly signal?: AbortSignal;
}

export interface CommentModerator {
  setStatus(request: CommentModerationRequest): Promise<void>;
}

/**
 * The subset of the real WeKnora adapter this slice needs. The parent wires the
 * same adapter instance used by the runtime so writes and reads share one
 * version store.
 */
export interface UgcWikiPort {
  readonly durability: 'durable' | 'ephemeral';
  getActive(shopId: string): Promise<ShopWikiDocument | undefined>;
  /**
   * Source-preserving write. The adapter recomputes the mutation from the
   * actual active document on every CAS attempt, so concurrent refreshes keep
   * each other's sources.
   */
  mutate(
    shopId: string,
    mutation: WikiSourceMutation,
    options?: import('@dianping/ai-core').WikiMutationOptions,
  ): Promise<WikiMutationResult>;
  invalidate(
    shopId: string,
    options: {
      reason?: string;
      voucherId?: string;
      voucherOccurredAt?: string;
    },
  ): Promise<InvalidationResult>;
}

export type UgcStepStatus = 'in_progress' | 'completed' | 'failed';

export interface UgcStepRecord {
  readonly eventKey: string;
  readonly step: UgcStepName;
  readonly status: UgcStepStatus;
  readonly attempts: number;
  readonly outcome?: unknown;
  readonly lastError?: string;
  readonly updatedAt: string;
}

export interface UgcAuditRecord {
  /** Deterministic sha-256 of the audit identity; repeats are no-ops. */
  readonly auditId: string;
  readonly eventKey: string;
  readonly eventType: UgcGovernanceEventType;
  readonly step: UgcStepName;
  readonly action: UgcAuditAction;
  readonly targetType: UgcTargetType;
  readonly targetId: string;
  readonly detail?: unknown;
  readonly occurredAt: string;
}

export interface UgcShopWatermark {
  readonly shopId: string;
  readonly occurredAt: string;
  readonly eventKey: string;
}

/**
 * Durable per-step effect ledger plus append-only audit trail. There is no
 * implicit in-memory default: production wiring must pass the PostgreSQL
 * implementation (see ISSUE12_SCHEMA_SQL) or explicitly allow ephemeral state.
 */
export interface UgcEffectJournal {
  readonly durability: 'durable' | 'ephemeral';
  getStep(
    eventKey: string,
    step: UgcStepName,
  ): Promise<UgcStepRecord | undefined>;
  beginStep(input: {
    eventKey: string;
    step: UgcStepName;
    at: string;
  }): Promise<void>;
  completeStep(input: {
    eventKey: string;
    step: UgcStepName;
    outcome: unknown;
    at: string;
  }): Promise<void>;
  failStep(input: {
    eventKey: string;
    step: UgcStepName;
    error: string;
    at: string;
  }): Promise<void>;
  recordAudit(record: UgcAuditRecord): Promise<void>;
  getShopWatermark(shopId: string): Promise<UgcShopWatermark | undefined>;
  advanceShopWatermark(input: {
    shopId: string;
    occurredAt: string;
    eventKey: string;
    at: string;
  }): Promise<void>;
}

export interface UgcGovernanceHandlerDeps {
  readonly effects: UgcEffectJournal;
  readonly content: DomainContentReader;
  readonly moderator: CommentModerator;
  readonly classifier: UgcModerationClassifier;
  readonly wiki: UgcWikiPort;
  readonly clock?: () => Date;
  readonly logger?: Pick<Console, 'warn' | 'error'>;
  /** Verdicts below this confidence never mutate Java state. Default 0.85. */
  readonly minModerationConfidence?: number;
  /**
   * Tests and explicit local runs only. Production must leave this false so an
   * in-memory wiki or journal cannot silently pretend to be durable.
   */
  readonly allowEphemeralBackends?: boolean;
}

export interface MemoryConsolidationPort {
  readonly durability: 'durable' | 'ephemeral';
  consolidate(userId: string): Promise<ConsolidationReport>;
  forgetExpired(): Promise<ForgetReport>;
}

export interface MemoryConsolidationDirectory {
  listUserIds(): Promise<readonly string[]>;
}

export interface MemoryConsolidationWorkerOptions {
  readonly memory: MemoryConsolidationPort;
  readonly directory: MemoryConsolidationDirectory;
  readonly intervalMs?: number;
  readonly runOnStart?: boolean;
  readonly clock?: () => Date;
  readonly logger?: Pick<Console, 'warn' | 'error'>;
  readonly allowEphemeralBackends?: boolean;
}

export interface MemoryConsolidationFailure {
  readonly userId: string;
  readonly message: string;
}

export type MemoryConsolidationRunReport = {
  readonly status: 'completed' | 'partial';
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly users: number;
  readonly merged: number;
  readonly discarded: number;
  readonly promoted: number;
  readonly forgotten: number;
  readonly locked: number;
  readonly failures: readonly MemoryConsolidationFailure[];
};

export type MemoryConsolidationTriggerResult =
  | {
      readonly status: 'started';
      readonly report: MemoryConsolidationRunReport;
    }
  | { readonly status: 'already_running' };

export interface MemoryConsolidationWorkerStatus {
  readonly started: boolean;
  readonly running: boolean;
  readonly intervalMs?: number;
}

export interface MemoryConsolidationWorker {
  runOnce(
    reason: 'manual' | 'scheduled',
  ): Promise<MemoryConsolidationTriggerResult>;
  start(): void;
  close(): Promise<void>;
  status(): MemoryConsolidationWorkerStatus;
}

export class UgcConfigurationError extends Error {
  readonly code = 'ugc_configuration';
  readonly status = 500;

  constructor(message: string) {
    super(message);
    this.name = 'UgcConfigurationError';
  }
}

export class UgcEventNotOwnedError extends Error {
  readonly code = 'ugc_event_not_owned';
  readonly status = 500;
  readonly eventType: string;

  constructor(eventType: string) {
    super(`Event ${eventType} is not owned by ${UGC_GOVERNANCE_SCENE_ID}`);
    this.name = 'UgcEventNotOwnedError';
    this.eventType = eventType;
  }
}

/** A conflict that will never succeed on retry: consume it and audit instead. */
export class UgcPermanentConflictError extends Error {
  readonly code = 'ugc_permanent_conflict';
  readonly status = 422;

  constructor(message: string) {
    super(message);
    this.name = 'UgcPermanentConflictError';
  }
}

/** A Java/WeKnora/LLM failure worth the core pipeline's bounded retries. */
export class UgcTransientError extends Error {
  readonly code = 'ugc_transient';
  readonly status = 503;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'UgcTransientError';
  }
}

/** The write may have landed; the handler reconciles instead of blindly retrying. */
export class UgcEffectUncertainError extends Error {
  readonly code = 'effect_may_have_completed';
  readonly status = 504;

  constructor(message: string) {
    super(message);
    this.name = 'UgcEffectUncertainError';
  }
}

export type UgcStepRunner = <T>(
  event: UgcGovernanceEvent,
  step: UgcStepName,
  run: () => Promise<T>,
) => Promise<{ outcome: T; cached: boolean }>;

export type UgcEventHandler = (
  event: UgcGovernanceEvent,
  context: AsyncEventHandlerContext,
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
  audit: (input: {
    event: UgcGovernanceEvent;
    step: UgcStepName;
    action: UgcAuditAction;
    targetType: UgcTargetType;
    targetId: string;
    detail?: unknown;
  }) => Promise<void>,
) => Promise<void>;
