import type { AsyncEventHandler } from '@dianping/ai-core';

import {
  buildAuditRecord,
  assertDocVersionHash,
  eventKeyOf,
  isStaleInstant,
  messageOf,
  stepIdempotencyKey,
} from './identity.js';
import {
  UgcConfigurationError,
  UgcEffectUncertainError,
  UgcEventNotOwnedError,
  type BlogSnapshot,
  type CommentSnapshot,
  type UgcAuditAction,
  type UgcClassification,
  type UgcGovernanceEvent,
  type UgcGovernanceHandlerDeps,
  type UgcStepName,
  type UgcStepRunner,
  type UgcTargetType,
} from './types.js';
import { isUgcGovernanceEvent } from './types.js';
import {
  mergeUgcSource,
  mergeVoucherSources,
  renderBlogSource,
  renderCommentSource,
  sourcesOfDocument,
} from './wiki.js';

/**
 * Strategy D handler for the four UGC/knowledge events.
 *
 * Every external effect runs inside a durable per-step journal entry, so a
 * broker redelivery after a partial failure resumes at the first incomplete
 * step instead of repeating an LLM audit or a Java write. Per-shop watermarks
 * track `shop.updated` invalidation/reindex boundaries while voucher events
 * fence staleness via `voucherOccurredAt` and additive UGC events merge
 * concurrently via compare-and-swap.
 */
export function createDomainEventHandler(
  deps: UgcGovernanceHandlerDeps,
): AsyncEventHandler {
  validateHandlerDeps(deps);
  const minConfidence = deps.minModerationConfidence ?? 0.85;
  const now = deps.clock ?? (() => new Date());

  return async (event, context) => {
    if (!isUgcGovernanceEvent(event)) {
      throw new UgcEventNotOwnedError(event.eventType);
    }

    const runStep: UgcStepRunner = async <T>(
      target: UgcGovernanceEvent,
      step: UgcStepName,
      run: () => Promise<T>,
    ): Promise<{ outcome: T; cached: boolean }> => {
      const existing = await deps.effects.getStep(eventKeyOf(target), step);
      if (existing?.status === 'completed') {
        return { outcome: existing.outcome as T, cached: true };
      }
      await deps.effects.beginStep({
        eventKey: eventKeyOf(target),
        step,
        at: now().toISOString(),
      });
      try {
        const outcome = await run();
        await deps.effects.completeStep({
          eventKey: eventKeyOf(target),
          step,
          outcome,
          at: now().toISOString(),
        });
        return { outcome, cached: false };
      } catch (error) {
        await deps.effects.failStep({
          eventKey: eventKeyOf(target),
          step,
          error: messageOf(error),
          at: now().toISOString(),
        });
        throw error;
      }
    };

    const audit = async (input: {
      step: UgcStepName;
      action: UgcAuditAction;
      targetType: UgcTargetType;
      targetId: string;
      detail?: unknown;
    }): Promise<void> => {
      await deps.effects.recordAudit(
        buildAuditRecord({
          event,
          step: input.step,
          action: input.action,
          targetType: input.targetType,
          targetId: input.targetId,
          occurredAt: now().toISOString(),
          ...(input.detail === undefined ? {} : { detail: input.detail }),
        }),
      );
    };

    switch (event.eventType) {
      case 'blog.created':
        await handleBlogCreated(
          event,
          context.signal,
          deps,
          runStep,
          audit,
          minConfidence,
        );
        return;
      case 'comment.created':
        await handleCommentCreated(
          event,
          context.signal,
          deps,
          runStep,
          audit,
          minConfidence,
        );
        return;
      case 'voucher.changed':
        await handleVoucherChanged(event, deps, runStep, audit);
        return;
      case 'shop.updated':
        await handleShopUpdated(event, deps, runStep, audit);
        return;
    }
  };
}

/** Structured persistence gaps for parent startup logging / health output. */
export function describeUgcPersistenceGaps(
  deps: Pick<UgcGovernanceHandlerDeps, 'effects' | 'wiki'>,
): string[] {
  const gaps: string[] = [];
  if (deps.effects.durability === 'ephemeral') {
    gaps.push('effect journal is in-memory');
  }
  if (deps.wiki.durability === 'ephemeral') {
    gaps.push('WeKnora version store is in-memory');
  }
  return gaps;
}

type AuditFn = (input: {
  step: UgcStepName;
  action: UgcAuditAction;
  targetType: UgcTargetType;
  targetId: string;
  detail?: unknown;
}) => Promise<void>;

async function handleBlogCreated(
  event: Extract<UgcGovernanceEvent, { eventType: 'blog.created' }>,
  signal: AbortSignal,
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
  audit: AuditFn,
  minConfidence: number,
): Promise<void> {
  const fetched = await runStep(event, 'fetch_blog', async () => {
    const blog = await deps.content.getBlog(event.payload.blogId, signal);
    return blog === undefined
      ? { found: false as const }
      : { found: true as const, blog };
  });
  if (!fetched.outcome.found) {
    await audit({
      step: 'fetch_blog',
      action: 'permanent_conflict',
      targetType: 'blog',
      targetId: event.payload.blogId,
      detail: { reason: 'blog_not_found' },
    });
    return;
  }
  const blog = fetched.outcome.blog;

  const verdict = await classify(
    event,
    'blog',
    blog.blogId,
    blog.userId,
    [blog.title, blog.content].filter((part) => part.length > 0).join('\n'),
    signal,
    deps,
    runStep,
    audit,
  );

  if (isFlagged(verdict.classification, verdict.confidence, minConfidence)) {
    await audit({
      step: 'classify_ugc',
      action: 'ugc_flagged',
      targetType: 'blog',
      targetId: blog.blogId,
      detail: flaggedDetail(verdict, 'blog_sources_are_never_indexed'),
    });
    return;
  }

  if (await shopEventIsStale(deps, blog.shopId, event.occurredAt)) {
    await audit({
      step: 'refresh_shop_wiki',
      action: 'stale_event_rejected',
      targetType: 'shop',
      targetId: blog.shopId,
      detail: { occurredAt: event.occurredAt, eventType: event.eventType },
    });
    return;
  }

  const refreshed = await runStep(event, 'refresh_shop_wiki', async () => {
    const outcome = await deps.wiki.mutate(blog.shopId, (active) =>
      mergeUgcSource(active, renderBlogSource(blog, event.occurredAt)),
    );
    const document = outcome.document;
    if (document === undefined) {
      throw new UgcConfigurationError('blog wiki refresh produced no sources');
    }
    assertDocVersionHash(document.docVersionHash, 'blog wiki refresh');
    return {
      documentId: document.id,
      revision: document.revision,
      previousDocVersionHash: outcome.previous?.docVersionHash ?? null,
      docVersionHash: document.docVersionHash,
      sourceId: blog.blogId,
      sourceType: 'blog',
      changed: outcome.previous?.docVersionHash !== document.docVersionHash,
    };
  });
  await audit({
    step: 'refresh_shop_wiki',
    action: 'wiki_refreshed',
    targetType: 'shop',
    targetId: blog.shopId,
    detail: refreshed.outcome,
  });
}

async function handleCommentCreated(
  event: Extract<UgcGovernanceEvent, { eventType: 'comment.created' }>,
  signal: AbortSignal,
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
  audit: AuditFn,
  minConfidence: number,
): Promise<void> {
  const fetched = await runStep(event, 'fetch_comment', async () => {
    const comment = await deps.content.getComment(
      event.payload.commentId,
      signal,
    );
    return comment === undefined
      ? { found: false as const }
      : { found: true as const, comment };
  });
  if (!fetched.outcome.found) {
    await audit({
      step: 'fetch_comment',
      action: 'permanent_conflict',
      targetType: 'comment',
      targetId: event.payload.commentId,
      detail: { reason: 'comment_not_found' },
    });
    return;
  }
  const comment = fetched.outcome.comment;

  if (comment.status === 2) {
    await audit({
      step: 'fetch_comment',
      action: 'comment_not_visible',
      targetType: 'comment',
      targetId: comment.commentId,
      detail: { status: comment.status },
    });
    return;
  }
  if (comment.status === 1) {
    await audit({
      step: 'fetch_comment',
      action: 'comment_already_moderated',
      targetType: 'comment',
      targetId: comment.commentId,
      detail: { status: comment.status },
    });
    return;
  }

  const verdict = await classify(
    event,
    'comment',
    comment.commentId,
    comment.userId,
    comment.content,
    signal,
    deps,
    runStep,
    audit,
  );

  if (isFlagged(verdict.classification, verdict.confidence, minConfidence)) {
    const moderated = await runStep(event, 'moderate_comment', async () => {
      try {
        await deps.moderator.setStatus({
          commentId: comment.commentId,
          status: 1,
          idempotencyKey: stepIdempotencyKey(
            `${event.eventId}:${event.eventType}`,
            'moderate_comment',
            comment.commentId,
          ),
          signal,
        });
        return { status: 1, reconciled: false };
      } catch (error) {
        if (!(error instanceof UgcEffectUncertainError)) throw error;
        const current = await deps.content.getComment(
          comment.commentId,
          signal,
        );
        if (current?.status === 1) {
          return { status: 1, reconciled: true };
        }
        throw error;
      }
    });
    await audit({
      step: 'moderate_comment',
      action: 'comment_moderated',
      targetType: 'comment',
      targetId: comment.commentId,
      detail: {
        ...flaggedDetail(verdict, 'routed_to_manual_review'),
        ...moderated.outcome,
      },
    });
    return;
  }

  const contextBlog = await fetchBlogContext(
    event,
    comment,
    signal,
    deps,
    runStep,
    audit,
  );
  if (contextBlog === undefined) return;

  if (await shopEventIsStale(deps, contextBlog.shopId, event.occurredAt)) {
    await audit({
      step: 'refresh_shop_wiki',
      action: 'stale_event_rejected',
      targetType: 'shop',
      targetId: contextBlog.shopId,
      detail: { occurredAt: event.occurredAt, eventType: event.eventType },
    });
    return;
  }

  const refreshed = await runStep(event, 'refresh_shop_wiki', async () => {
    const outcome = await deps.wiki.mutate(contextBlog.shopId, (active) =>
      mergeUgcSource(active, renderCommentSource(comment, event.occurredAt)),
    );
    const document = outcome.document;
    if (document === undefined) {
      throw new UgcConfigurationError(
        'comment wiki refresh produced no sources',
      );
    }
    assertDocVersionHash(document.docVersionHash, 'comment wiki refresh');
    return {
      documentId: document.id,
      revision: document.revision,
      previousDocVersionHash: outcome.previous?.docVersionHash ?? null,
      docVersionHash: document.docVersionHash,
      sourceId: comment.commentId,
      sourceType: 'comment',
      changed: outcome.previous?.docVersionHash !== document.docVersionHash,
    };
  });
  await audit({
    step: 'refresh_shop_wiki',
    action: 'wiki_refreshed',
    targetType: 'shop',
    targetId: contextBlog.shopId,
    detail: refreshed.outcome,
  });
}

async function handleVoucherChanged(
  event: Extract<UgcGovernanceEvent, { eventType: 'voucher.changed' }>,
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
  audit: AuditFn,
): Promise<void> {
  const active = await deps.wiki.getActive(event.payload.shopId);
  if (isStaleInstant(event.occurredAt, active?.voucherOccurredAt)) {
    await audit({
      step: 'invalidate_shop_wiki',
      action: 'stale_event_rejected',
      targetType: 'voucher',
      targetId: event.payload.voucherId,
      detail: { occurredAt: event.occurredAt, eventType: event.eventType },
    });
    return;
  }

  const vouchers = await runStep(event, 'fetch_vouchers', () =>
    deps.content.listVouchers(event.payload.shopId),
  );

  const invalidation = await invalidateShopWiki(
    event,
    deps,
    runStep,
    `voucher_${event.payload.changeType}`,
    event.payload.voucherId,
  );
  await audit({
    step: 'invalidate_shop_wiki',
    action: 'wiki_invalidated',
    targetType: 'shop',
    targetId: event.payload.shopId,
    detail: invalidation,
  });

  const reindexed = await reindexVoucherWiki(
    event,
    vouchers.outcome,
    deps,
    runStep,
  );
  await auditReindex(
    audit,
    event.payload.shopId,
    event.payload.voucherId,
    reindexed,
  );
}

async function handleShopUpdated(
  event: Extract<UgcGovernanceEvent, { eventType: 'shop.updated' }>,
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
  audit: AuditFn,
): Promise<void> {
  if (await shopEventIsStale(deps, event.payload.shopId, event.occurredAt)) {
    await audit({
      step: 'invalidate_shop_wiki',
      action: 'stale_event_rejected',
      targetType: 'shop',
      targetId: event.payload.shopId,
      detail: { occurredAt: event.occurredAt, eventType: event.eventType },
    });
    return;
  }

  const invalidation = await invalidateShopWiki(
    event,
    deps,
    runStep,
    'shop_updated',
  );
  await audit({
    step: 'invalidate_shop_wiki',
    action: 'wiki_invalidated',
    targetType: 'shop',
    targetId: event.payload.shopId,
    detail: invalidation,
  });

  const reindexed = await runStep(event, 'reindex_shop_wiki', async () => {
    const outcome = await deps.wiki.mutate(
      event.payload.shopId,
      (active) => {
        const sources = sourcesOfDocument(active);
        return sources.length === 0 ? undefined : sources;
      },
      { refreshReason: 'shop_updated' },
    );
    const document = outcome.document;
    if (document === undefined) {
      return { skipped: 'no_sources' as const };
    }
    assertDocVersionHash(document.docVersionHash, 'shop wiki reindex');
    return {
      skipped: null,
      documentId: document.id,
      revision: document.revision,
      previousDocVersionHash: outcome.previous?.docVersionHash ?? null,
      docVersionHash: document.docVersionHash,
      sourceCount: document.sourceIds.length,
    };
  });
  await audit(
    reindexed.outcome.skipped === 'no_sources'
      ? {
          step: 'reindex_shop_wiki',
          action: 'wiki_skipped',
          targetType: 'shop',
          targetId: event.payload.shopId,
          detail: { reason: 'no_sources_to_reindex' },
        }
      : {
          step: 'reindex_shop_wiki',
          action: 'wiki_reindexed',
          targetType: 'shop',
          targetId: event.payload.shopId,
          detail: reindexed.outcome,
        },
  );
  await advanceWatermark(deps, event.payload.shopId, event);
}

async function classify(
  event: UgcGovernanceEvent,
  kind: 'blog' | 'comment',
  sourceId: string,
  authorId: string,
  text: string,
  signal: AbortSignal,
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
  audit: AuditFn,
): Promise<{
  classification: UgcClassification;
  confidence: number;
  reasons: readonly string[];
}> {
  const step = await runStep(event, 'classify_ugc', () =>
    deps.classifier.classify({ kind, sourceId, authorId, text }, signal),
  );
  await audit({
    step: 'classify_ugc',
    action: 'ugc_classified',
    targetType: kind,
    targetId: sourceId,
    detail: step.outcome,
  });
  return step.outcome;
}

async function fetchBlogContext(
  event: Extract<UgcGovernanceEvent, { eventType: 'comment.created' }>,
  comment: CommentSnapshot,
  signal: AbortSignal,
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
  audit: AuditFn,
): Promise<BlogSnapshot | undefined> {
  const fetched = await runStep(event, 'fetch_blog_context', async () => {
    const blog = await deps.content.getBlog(comment.blogId, signal);
    return blog === undefined
      ? { found: false as const }
      : { found: true as const, blog };
  });
  if (fetched.outcome.found) return fetched.outcome.blog;
  await audit({
    step: 'fetch_blog_context',
    action: 'wiki_skipped',
    targetType: 'blog',
    targetId: comment.blogId,
    detail: { reason: 'blog_not_found' },
  });
  return undefined;
}

async function invalidateShopWiki(
  event: UgcGovernanceEvent,
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
  reason: string,
  voucherId?: string,
): Promise<{
  previousDocVersionHash: string | null;
  previousRevision: number | null;
  invalidatedAt: string;
  reason: string;
}> {
  const shopId =
    event.eventType === 'voucher.changed'
      ? event.payload.shopId
      : event.eventType === 'shop.updated'
        ? event.payload.shopId
        : undefined;
  if (shopId === undefined) {
    throw new UgcConfigurationError(
      `Event ${event.eventType} has no shop-scoped invalidation target`,
    );
  }
  const step = await runStep(event, 'invalidate_shop_wiki', async () => {
    const active = await deps.wiki.getActive(shopId);
    const result = await deps.wiki.invalidate(shopId, {
      reason,
      ...(voucherId === undefined ? {} : { voucherId }),
      ...(event.eventType === 'voucher.changed'
        ? { voucherOccurredAt: event.occurredAt }
        : {}),
    });
    return {
      previousDocVersionHash: active?.docVersionHash ?? null,
      previousRevision: active?.revision ?? null,
      invalidatedAt: result.invalidatedAt,
      reason: result.reason,
    };
  });
  return step.outcome;
}

async function reindexVoucherWiki(
  event: UgcGovernanceEvent,
  vouchers: readonly import('./types.js').VoucherSnapshot[],
  deps: UgcGovernanceHandlerDeps,
  runStep: UgcStepRunner,
): Promise<
  | { skipped: 'no_sources' }
  | {
      skipped: null;
      documentId: string;
      revision: number;
      previousDocVersionHash: string | null;
      docVersionHash: string;
      sourceCount: number;
      voucherCount: number;
    }
> {
  const shopId =
    event.eventType === 'voucher.changed' ? event.payload.shopId : undefined;
  if (shopId === undefined) {
    throw new UgcConfigurationError(
      'Voucher reindex requires a voucher.changed event',
    );
  }
  const step = await runStep(event, 'reindex_shop_wiki', async () => {
    const outcome = await deps.wiki.mutate(
      shopId,
      (active) => {
        return mergeVoucherSources(active, vouchers, event.occurredAt);
      },
      {
        voucherOccurredAt: event.occurredAt,
        ...(event.eventType === 'voucher.changed'
          ? { refreshReason: `voucher_${event.payload.changeType}` }
          : {}),
      },
    );
    const document = outcome.document;
    if (document === undefined) {
      return { skipped: 'no_sources' as const };
    }
    assertDocVersionHash(document.docVersionHash, 'voucher wiki reindex');
    return {
      skipped: null,
      documentId: document.id,
      revision: document.revision,
      previousDocVersionHash: outcome.previous?.docVersionHash ?? null,
      docVersionHash: document.docVersionHash,
      sourceCount: document.sourceIds.length,
      voucherCount: vouchers.length,
    };
  });
  return step.outcome;
}

async function auditReindex(
  audit: AuditFn,
  shopId: string,
  voucherId: string,
  reindexed:
    | { skipped: 'no_sources' }
    | {
        skipped: null;
        docVersionHash: string;
        [key: string]: unknown;
      },
): Promise<void> {
  await audit(
    reindexed.skipped === 'no_sources'
      ? {
          step: 'reindex_shop_wiki',
          action: 'wiki_skipped',
          targetType: 'shop',
          targetId: shopId,
          detail: { reason: 'no_sources_to_reindex', voucherId },
        }
      : {
          step: 'reindex_shop_wiki',
          action: 'wiki_reindexed',
          targetType: 'shop',
          targetId: shopId,
          detail: { ...reindexed, voucherId },
        },
  );
}

async function shopEventIsStale(
  deps: UgcGovernanceHandlerDeps,
  shopId: string,
  occurredAt: string,
): Promise<boolean> {
  const watermark = await deps.effects.getShopWatermark(shopId);
  return isStaleInstant(occurredAt, watermark?.occurredAt);
}

async function advanceWatermark(
  deps: UgcGovernanceHandlerDeps,
  shopId: string,
  event: UgcGovernanceEvent,
): Promise<void> {
  await deps.effects.advanceShopWatermark({
    shopId,
    occurredAt: event.occurredAt,
    eventKey: eventKeyOf(event),
    at: (deps.clock ?? (() => new Date()))().toISOString(),
  });
}

function isFlagged(
  classification: string,
  confidence: number,
  minConfidence: number,
): boolean {
  return classification !== 'benign' && confidence >= minConfidence;
}

function flaggedDetail(
  verdict: {
    classification: string;
    confidence: number;
    reasons: readonly string[];
  },
  action: string,
): Record<string, unknown> {
  return {
    classification: verdict.classification,
    confidence: verdict.confidence,
    reasons: verdict.reasons,
    action,
  };
}

function validateHandlerDeps(deps: UgcGovernanceHandlerDeps): void {
  const min = deps.minModerationConfidence ?? 0.85;
  if (!Number.isFinite(min) || min < 0 || min > 1) {
    throw new UgcConfigurationError(
      'minModerationConfidence must be between 0 and 1',
    );
  }
  const gaps = describeUgcPersistenceGaps(deps);
  if (gaps.length > 0 && deps.allowEphemeralBackends !== true) {
    throw new UgcConfigurationError(
      `UGC governance requires durable state; found ${gaps.join(
        ', ',
      )}. Wire PostgreSQL and a durable WeKnora backend, or pass allowEphemeralBackends for an explicit local/test run.`,
    );
  }
  if (gaps.length > 0) {
    deps.logger?.warn?.(
      `UGC governance is running with ephemeral state: ${gaps.join(', ')}`,
    );
  }
}
