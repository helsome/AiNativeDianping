import {
  AsyncEventPipeline,
  InMemoryEventDedupStore,
  InMemoryWikiVersionStore,
  LocalWeKnoraBackend,
  WeKnoraAdapter,
  type ShopWikiDocument,
  type WikiMutationResult,
  type WikiSourceMutation,
} from '@dianping/ai-core';
import type {
  BlogCreatedEvent,
  CommentCreatedEvent,
  ShopUpdatedEvent,
  VoucherChangedEvent,
} from '@dianping/contracts';

import {
  createWeKnoraWikiPort,
  InMemoryUgcEffectJournal,
  type BlogSnapshot,
  type CommentModerationRequest,
  type CommentModerator,
  type CommentSnapshot,
  type DomainContentReader,
  type UgcClassificationInput,
  type UgcGovernanceHandlerDeps,
  type UgcModerationClassifier,
  type UgcModerationVerdict,
  type UgcWikiPort,
  type VoucherSnapshot,
} from '../src/scenes/ugc-async-governance/index.js';

const DEFAULT_OCCURRED_AT = '2026-11-24T08:00:00.000Z';

export class FixedClock {
  #current: Date;

  constructor(iso: string = DEFAULT_OCCURRED_AT) {
    this.#current = new Date(iso);
  }

  now(): Date {
    return new Date(this.#current);
  }

  advanceMs(milliseconds: number): void {
    this.#current = new Date(this.#current.getTime() + milliseconds);
  }
}

export function uuidAt(index: number): string {
  const suffix = index.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${suffix}`;
}

export function blogCreatedEvent(input: {
  eventId: string;
  blogId: string;
  shopId: string;
  userId?: string;
  occurredAt?: string;
}): BlogCreatedEvent {
  return {
    schemaVersion: 1,
    eventId: input.eventId,
    eventType: 'blog.created',
    aggregateType: 'blog',
    aggregateId: input.blogId,
    occurredAt: input.occurredAt ?? DEFAULT_OCCURRED_AT,
    payload: {
      blogId: input.blogId,
      userId: input.userId ?? '42',
      shopId: input.shopId,
    },
  };
}

export function commentCreatedEvent(input: {
  eventId: string;
  commentId: string;
  blogId: string;
  userId?: string;
  occurredAt?: string;
}): CommentCreatedEvent {
  return {
    schemaVersion: 1,
    eventId: input.eventId,
    eventType: 'comment.created',
    aggregateType: 'blog_comment',
    aggregateId: input.commentId,
    occurredAt: input.occurredAt ?? DEFAULT_OCCURRED_AT,
    payload: {
      commentId: input.commentId,
      blogId: input.blogId,
      userId: input.userId ?? '42',
    },
  };
}

export function voucherChangedEvent(input: {
  eventId: string;
  voucherId: string;
  shopId: string;
  occurredAt?: string;
  changeType?: 'created' | 'updated' | 'seckill_configured';
}): VoucherChangedEvent {
  return {
    schemaVersion: 1,
    eventId: input.eventId,
    eventType: 'voucher.changed',
    aggregateType: 'voucher',
    aggregateId: input.voucherId,
    occurredAt: input.occurredAt ?? DEFAULT_OCCURRED_AT,
    payload: {
      voucherId: input.voucherId,
      shopId: input.shopId,
      changeType: input.changeType ?? 'updated',
    },
  };
}

export function shopUpdatedEvent(input: {
  eventId: string;
  shopId: string;
  occurredAt?: string;
}): ShopUpdatedEvent {
  return {
    schemaVersion: 1,
    eventId: input.eventId,
    eventType: 'shop.updated',
    aggregateType: 'shop',
    aggregateId: input.shopId,
    occurredAt: input.occurredAt ?? DEFAULT_OCCURRED_AT,
    payload: { shopId: input.shopId },
  };
}

export function blogSnapshot(input: {
  blogId: string;
  shopId: string;
  userId?: string;
  title?: string;
  content?: string;
}): BlogSnapshot {
  return {
    blogId: input.blogId,
    shopId: input.shopId,
    userId: input.userId ?? '42',
    title: input.title ?? '好吃到爆的火锅',
    content: input.content ?? '这家店的毛肚很新鲜，环境安静，服务也快。',
  };
}

export function commentSnapshot(input: {
  commentId: string;
  blogId: string;
  userId?: string;
  content?: string;
  status?: 0 | 1 | 2;
}): CommentSnapshot {
  return {
    commentId: input.commentId,
    blogId: input.blogId,
    userId: input.userId ?? '43',
    content: input.content ?? '上周去过，锅底很香，推荐。',
    status: input.status ?? 0,
  };
}

export function voucherSnapshot(input: {
  voucherId: string;
  shopId: string;
  title?: string;
  rules?: string;
  payValue?: number;
  actualValue?: number;
}): VoucherSnapshot {
  return {
    voucherId: input.voucherId,
    shopId: input.shopId,
    title: input.title ?? '双人套餐券',
    ...(input.rules === undefined
      ? { rules: '仅限堂食，周末可用' }
      : { rules: input.rules }),
    payValue: input.payValue ?? 6_800,
    actualValue: input.actualValue ?? 10_000,
  };
}

export class RecordingContentReader implements DomainContentReader {
  readonly blogs = new Map<string, BlogSnapshot>();
  readonly comments = new Map<string, CommentSnapshot>();
  readonly vouchers = new Map<string, VoucherSnapshot[]>();
  readonly calls: string[] = [];

  async getBlog(blogId: string): Promise<BlogSnapshot | undefined> {
    this.calls.push(`blog:${blogId}`);
    return this.blogs.get(blogId);
  }

  async getComment(commentId: string): Promise<CommentSnapshot | undefined> {
    this.calls.push(`comment:${commentId}`);
    return this.comments.get(commentId);
  }

  async listVouchers(shopId: string): Promise<readonly VoucherSnapshot[]> {
    this.calls.push(`vouchers:${shopId}`);
    return this.vouchers.get(shopId) ?? [];
  }
}

export class RecordingModerator implements CommentModerator {
  readonly requests: CommentModerationRequest[] = [];

  async setStatus(request: CommentModerationRequest): Promise<void> {
    this.requests.push(request);
  }
}

export class StubClassifier implements UgcModerationClassifier {
  readonly calls: UgcClassificationInput[] = [];
  #verdict: UgcModerationVerdict;

  constructor(verdict: UgcModerationVerdict = benignVerdict()) {
    this.#verdict = verdict;
  }

  setVerdict(verdict: UgcModerationVerdict): void {
    this.#verdict = verdict;
  }

  async classify(input: UgcClassificationInput): Promise<UgcModerationVerdict> {
    this.calls.push(input);
    return this.#verdict;
  }
}

export function benignVerdict(): UgcModerationVerdict {
  return {
    classification: 'benign',
    confidence: 0.93,
    reasons: ['ordinary dining review'],
  };
}

export function violationVerdict(
  classification: 'spam' | 'abusive' | 'prompt_injection',
  confidence = 0.97,
): UgcModerationVerdict {
  return {
    classification,
    confidence,
    reasons: ['explicit violation evidence'],
  };
}

export interface WikiHarness {
  readonly store: InMemoryWikiVersionStore;
  readonly backend: LocalWeKnoraBackend;
  readonly adapter: WeKnoraAdapter;
  readonly port: UgcWikiPort;
  active(shopId: string): Promise<ShopWikiDocument | undefined>;
}

export function createWikiHarness(clock?: FixedClock): WikiHarness {
  const store = new InMemoryWikiVersionStore();
  const backend = new LocalWeKnoraBackend(store);
  const adapter = new WeKnoraAdapter({
    backend,
    ...(clock === undefined ? {} : { clock }),
  });
  const port = createWeKnoraWikiPort({
    adapter,
    reader: { getActive: (shopId) => backend.getActive(shopId) },
    durability: 'ephemeral',
  });
  return {
    store,
    backend,
    adapter,
    port,
    active: (shopId) => backend.getActive(shopId),
  };
}

export class FlakyWikiPort implements UgcWikiPort {
  readonly durability: 'durable' | 'ephemeral';
  mutateCalls = 0;
  invalidateCalls = 0;
  failuresRemaining: number;
  readonly #inner: UgcWikiPort;

  constructor(inner: UgcWikiPort, failures = 1) {
    this.#inner = inner;
    this.durability = inner.durability;
    this.failuresRemaining = failures;
  }

  getActive(shopId: string): Promise<ShopWikiDocument | undefined> {
    return this.#inner.getActive(shopId);
  }

  async mutate(
    shopId: string,
    mutation: WikiSourceMutation,
    options?: Parameters<UgcWikiPort['mutate']>[2],
  ): Promise<WikiMutationResult> {
    this.mutateCalls += 1;
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error('injected WeKnora refresh failure');
    }
    return this.#inner.mutate(shopId, mutation, options);
  }

  async invalidate(
    shopId: string,
    options: Parameters<UgcWikiPort['invalidate']>[1],
  ): Promise<{ shopId: string; invalidatedAt: string; reason: string }> {
    this.invalidateCalls += 1;
    return this.#inner.invalidate(shopId, options);
  }
}

export interface HandlerFixture {
  readonly clock: FixedClock;
  readonly effects: InMemoryUgcEffectJournal;
  readonly content: RecordingContentReader;
  readonly moderator: RecordingModerator;
  readonly classifier: StubClassifier;
  readonly wiki: WikiHarness;
  readonly deps: UgcGovernanceHandlerDeps;
}

export interface HandlerFixtureOverrides {
  readonly effects?: InMemoryUgcEffectJournal;
  readonly content?: RecordingContentReader;
  readonly moderator?: RecordingModerator;
  readonly classifier?: StubClassifier;
  readonly wiki?: UgcWikiPort;
  readonly clock?: FixedClock;
  readonly minModerationConfidence?: number;
  readonly allowEphemeralBackends?: boolean;
}

export function createHandlerFixture(
  overrides: HandlerFixtureOverrides = {},
): HandlerFixture {
  const clock = overrides.clock ?? new FixedClock();
  const wikiHarness = createWikiHarness(clock);
  const effects = overrides.effects ?? new InMemoryUgcEffectJournal();
  const content = overrides.content ?? new RecordingContentReader();
  const moderator = overrides.moderator ?? new RecordingModerator();
  const classifier = overrides.classifier ?? new StubClassifier();
  return {
    clock,
    effects,
    content,
    moderator,
    classifier,
    wiki: wikiHarness,
    deps: {
      effects,
      content,
      moderator,
      classifier,
      wiki: overrides.wiki ?? wikiHarness.port,
      clock: () => clock.now(),
      allowEphemeralBackends: overrides.allowEphemeralBackends ?? true,
      ...(overrides.minModerationConfidence === undefined
        ? {}
        : { minModerationConfidence: overrides.minModerationConfidence }),
    },
  };
}

export function createPipeline(
  handler: import('@dianping/ai-core').AsyncEventHandler,
): AsyncEventPipeline {
  return new AsyncEventPipeline({
    dedupStore: new InMemoryEventDedupStore(),
    handler,
    maxAttempts: 3,
    retryDelayMs: () => 0,
  });
}
