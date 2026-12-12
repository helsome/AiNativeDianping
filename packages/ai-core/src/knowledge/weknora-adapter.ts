import type { Clock } from '../memory/types.js';
import {
  HttpWeKnoraBackend,
  isCanonicalSearchSlice,
  LocalWeKnoraBackend,
} from './backend.js';
import { isSha256Hex } from './canonical.js';
import {
  buildShopWikiDocument,
  computeDocVersionHash,
  normalizeDimensions,
  parseWikiSources,
} from './document.js';
import { KnowledgeValidationError } from './errors.js';
import { evidenceScore } from './ranking.js';
import type {
  InvalidateWikiOptions,
  InvalidationResult,
  ShopWikiDocument,
  UpsertShopWikiOptions,
  WeKnoraAdapterOptions,
  WeKnoraBackend,
  WikiEvidenceSlice,
  WikiMutationResult,
  WikiMutationOptions,
  WikiSearchFilter,
  WikiSearchResult,
  WikiSource,
  WikiSourceMutation,
  WikiWritePrecondition,
} from './types.js';
import { InMemoryWikiVersionStore } from './version-store.js';

/**
 * Versioned shop knowledge layer. Every returned slice carries the active
 * 64-hex `docVersionHash`; invalidated, superseded or dimension-missing
 * documents return an honest `unavailable` Evidence Gap instead of stale data.
 */
export class WeKnoraAdapter {
  readonly #backend: WeKnoraBackend;
  readonly #clock: Clock;
  readonly #casMaxAttempts: number;
  readonly #casRetryBaseDelayMs: number;
  readonly #random: () => number;

  constructor(options: WeKnoraAdapterOptions = {}) {
    this.#backend =
      options.backend ??
      (options.remote
        ? new HttpWeKnoraBackend(options.remote)
        : new LocalWeKnoraBackend(
            options.store ?? new InMemoryWikiVersionStore(),
          ));
    this.#clock = options.clock ?? { now: () => new Date() };
    this.#casMaxAttempts = options.casMaxAttempts ?? 128;
    this.#casRetryBaseDelayMs = options.casRetryBaseDelayMs ?? 1;
    this.#random = options.random ?? Math.random;
    if (!Number.isInteger(this.#casMaxAttempts) || this.#casMaxAttempts <= 0) {
      throw new KnowledgeValidationError(
        'casMaxAttempts must be a positive integer',
      );
    }
    if (
      !Number.isFinite(this.#casRetryBaseDelayMs) ||
      this.#casRetryBaseDelayMs < 0
    ) {
      throw new KnowledgeValidationError(
        'casRetryBaseDelayMs must be a non-negative number',
      );
    }
  }

  async upsertShopWiki(
    shopId: string,
    sources: readonly WikiSource[],
    options: UpsertShopWikiOptions = {},
  ): Promise<ShopWikiDocument> {
    const normalizedShopId = requireShopId(shopId);
    const parsedSources = parseWikiSources(sources);
    const createdAt = this.#clock.now().toISOString();

    for (let attempt = 0; attempt < this.#casMaxAttempts; attempt += 1) {
      const active = await this.#backend.getActive(normalizedShopId);
      let document: ShopWikiDocument;

      if (options.revision !== undefined) {
        document = buildShopWikiDocument({
          shopId: normalizedShopId,
          revision: options.revision,
          sources: parsedSources,
          createdAt,
        });
        if (active !== undefined) {
          if (document.revision < active.revision) {
            throw new KnowledgeValidationError(
              'explicit wiki revision cannot move backwards',
            );
          }
          if (document.revision === active.revision) {
            if (document.docVersionHash === active.docVersionHash)
              return active;
            throw new KnowledgeValidationError(
              'explicit wiki revision conflicts with existing content',
            );
          }
        }
      } else {
        if (active && active.invalidatedAt === undefined) {
          const candidate = buildShopWikiDocument({
            shopId: normalizedShopId,
            revision: active.revision,
            sources: parsedSources,
            createdAt: active.createdAt,
          });
          if (candidate.docVersionHash === active.docVersionHash) {
            return active;
          }
        }
        document = buildShopWikiDocument({
          shopId: normalizedShopId,
          revision: (active?.revision ?? 0) + 1,
          sources: parsedSources,
          createdAt,
        });
      }

      const result = await this.#backend.upsert(
        document,
        writePrecondition(active),
      );
      if (result.status !== 'conflict') return result.document;
      if (options.revision !== undefined) {
        throw new KnowledgeValidationError(
          'explicit wiki revision lost a concurrent compare-and-swap',
        );
      }
      if (attempt + 1 < this.#casMaxAttempts) {
        await this.#retryDelay(attempt);
      }
    }
    throw new KnowledgeValidationError(
      'wiki update did not converge after concurrent compare-and-swap conflicts',
    );
  }

  /**
   * Source-preserving compare-and-swap write. `mutate` runs against the active
   * document on every attempt, so a concurrent commit that lands between the
   * first read and the write cannot erase sources this writer never observed.
   */
  async mutateShopWiki(
    shopId: string,
    mutate: WikiSourceMutation,
    options: WikiMutationOptions = {},
  ): Promise<WikiMutationResult> {
    const normalizedShopId = requireShopId(shopId);
    const createdAt = this.#clock.now().toISOString();

    for (let attempt = 0; attempt < this.#casMaxAttempts; attempt += 1) {
      const active = await this.#backend.getActive(normalizedShopId);
      if (
        options.voucherOccurredAt !== undefined &&
        active?.voucherOccurredAt !== undefined &&
        Date.parse(options.voucherOccurredAt) <
          Date.parse(active.voucherOccurredAt)
      ) {
        return { previous: active, document: active };
      }
      const mutated = mutate(active);
      if (mutated === undefined) {
        return { previous: active, document: undefined };
      }
      const allowEmpty =
        options.voucherOccurredAt !== undefined || active?.slices.length === 0;
      const sources =
        allowEmpty && mutated.length === 0 ? [] : parseWikiSources(mutated);

      if (
        active &&
        active.invalidatedAt === undefined &&
        options.invalidateReason === undefined &&
        (options.voucherOccurredAt === undefined ||
          options.voucherOccurredAt === active.voucherOccurredAt)
      ) {
        const candidate = buildShopWikiDocument({
          shopId: normalizedShopId,
          revision: active.revision,
          sources,
          allowEmpty,
          createdAt: active.createdAt,
        });
        if (candidate.docVersionHash === active.docVersionHash) {
          return { previous: active, document: active };
        }
      }

      const invalidation =
        options.invalidateReason !== undefined
          ? {
              invalidatedAt: createdAt,
              invalidationReason: options.invalidateReason,
            }
          : active?.invalidatedAt !== undefined &&
              (options.refreshReason === undefined ||
                options.refreshReason !== active.invalidationReason)
            ? {
                invalidatedAt: active.invalidatedAt,
                ...(active.invalidationReason === undefined
                  ? {}
                  : { invalidationReason: active.invalidationReason }),
              }
            : {};
      const voucherOccurredAt =
        options.voucherOccurredAt ?? active?.voucherOccurredAt;
      const document: ShopWikiDocument = {
        ...buildShopWikiDocument({
          shopId: normalizedShopId,
          revision: (active?.revision ?? 0) + 1,
          sources,
          allowEmpty,
          createdAt,
        }),
        ...invalidation,
        ...(voucherOccurredAt === undefined ? {} : { voucherOccurredAt }),
      };
      const result = await this.#backend.upsert(
        document,
        writePrecondition(active),
      );
      if (result.status !== 'conflict') {
        return { previous: active, document: result.document };
      }
      if (attempt + 1 < this.#casMaxAttempts) {
        await this.#retryDelay(attempt);
      }
    }
    throw new KnowledgeValidationError(
      'wiki update did not converge after concurrent compare-and-swap conflicts',
    );
  }

  async #retryDelay(attempt: number): Promise<void> {
    const backoff = Math.min(
      this.#casRetryBaseDelayMs * 2 ** Math.min(attempt, 6),
      50,
    );
    const jitter =
      this.#casRetryBaseDelayMs * Math.max(0, Math.min(1, this.#random()));
    await delay(backoff + jitter);
  }

  async invalidateByShopOrVoucher(
    shopId: string,
    options: InvalidateWikiOptions = {},
  ): Promise<InvalidationResult> {
    const normalizedShopId = requireShopId(shopId);
    const invalidatedAt = this.#clock.now().toISOString();
    const reason =
      options.reason ??
      (options.voucherId
        ? `voucher_rule_changed:${options.voucherId}`
        : 'shop_or_voucher_changed');
    if (options.voucherOccurredAt === undefined) {
      await this.#backend.invalidate(normalizedShopId, reason, invalidatedAt);
    } else {
      await this.mutateShopWiki(
        normalizedShopId,
        (active) =>
          active?.slices.map((slice) => ({
            sourceType: slice.sourceType,
            sourceId: slice.sourceIds[0]!,
            content: slice.content,
            dimensions: slice.dimensions,
            ...(slice.capturedAt === undefined
              ? {}
              : { capturedAt: slice.capturedAt }),
          })) ?? [],
        {
          voucherOccurredAt: options.voucherOccurredAt,
          invalidateReason: reason,
        },
      );
    }
    return { shopId: normalizedShopId, invalidatedAt, reason };
  }

  async searchWithEvidence(
    query: string,
    filter: WikiSearchFilter,
  ): Promise<WikiSearchResult> {
    const shopId = requireShopId(filter.shopId);
    const requiredDimensions = normalizeDimensions(
      filter.requiredDimensions ?? [],
    );
    const sourceTypes = filter.sourceTypes ?? [];
    const active = await this.#backend.getActive(shopId);
    const base = { shopId, query };

    if (!active || active.slices.length === 0) {
      return {
        status: 'unavailable',
        ...base,
        gapReason: 'shop_wiki_not_indexed',
      };
    }
    if (
      active.shopId !== shopId ||
      active.id !== `wiki:${shopId}:v${active.revision}`
    ) {
      throw new KnowledgeValidationError(
        'active wiki document ownership does not match the requested shop',
      );
    }
    if (computeDocVersionHash(active) !== active.docVersionHash) {
      return {
        status: 'unavailable',
        ...base,
        gapReason: 'invalid_doc_version_hash',
      };
    }
    if (active.invalidatedAt !== undefined) {
      return {
        status: 'unavailable',
        ...base,
        docVersionHash: active.docVersionHash,
        gapReason: 'wiki_invalidated',
      };
    }
    if (!isSha256Hex(active.docVersionHash)) {
      return {
        status: 'unavailable',
        ...base,
        gapReason: 'invalid_doc_version_hash',
      };
    }

    const search = await this.#backend.search({
      shopId,
      query,
      requiredDimensions,
      sourceTypes,
      now: this.#clock.now().toISOString(),
    });
    if (!search) {
      return {
        status: 'unavailable',
        ...base,
        docVersionHash: active.docVersionHash,
        gapReason: 'search_miss',
      };
    }
    if (
      search.shopId !== shopId ||
      search.documentId !== active.id ||
      search.revision !== active.revision
    ) {
      throw new KnowledgeValidationError(
        'wiki search result ownership does not match the active document',
      );
    }
    if (!isSha256Hex(search.docVersionHash)) {
      return {
        status: 'unavailable',
        ...base,
        gapReason: 'invalid_doc_version_hash',
      };
    }
    if (search.docVersionHash !== active.docVersionHash) {
      return {
        status: 'unavailable',
        ...base,
        docVersionHash: search.docVersionHash,
        gapReason: 'version_superseded',
      };
    }
    if (search.invalidatedAt !== undefined) {
      return {
        status: 'unavailable',
        ...base,
        docVersionHash: active.docVersionHash,
        gapReason: 'wiki_invalidated',
      };
    }

    const missingDimensions = requiredDimensions.filter(
      (dimension) =>
        !active.dimensions.includes(dimension) ||
        !search.slices.some((slice) => slice.dimensions.includes(dimension)),
    );
    if (missingDimensions.length > 0) {
      return {
        status: 'unavailable',
        ...base,
        docVersionHash: active.docVersionHash,
        gapReason: 'missing_dimensions',
        missingDimensions,
      };
    }

    const slices: WikiEvidenceSlice[] = [];
    const seenSliceIds = new Set<string>();
    const seenSourceEvidence = new Set<string>();
    for (const slice of search.slices) {
      if (seenSliceIds.has(slice.sliceId)) {
        throw new KnowledgeValidationError(
          'wiki search returned duplicate slice ids',
        );
      }
      seenSliceIds.add(slice.sliceId);
      for (const sourceId of slice.sourceIds) {
        const key = `${slice.sourceType}:${sourceId}`;
        if (seenSourceEvidence.has(key)) {
          throw new KnowledgeValidationError(
            'wiki search returned duplicate source evidence',
          );
        }
        seenSourceEvidence.add(key);
      }
      if (!isCanonicalSearchSlice(slice, active)) {
        throw new KnowledgeValidationError(
          'wiki search returned a slice not owned by the active document',
        );
      }
      if (sourceTypes.length > 0 && !sourceTypes.includes(slice.sourceType)) {
        continue;
      }
      if (
        requiredDimensions.length > 0 &&
        !requiredDimensions.some((dimension) =>
          slice.dimensions.includes(dimension),
        )
      ) {
        continue;
      }
      const score = evidenceScore(query, slice.content);
      if (score <= 0) continue;
      slices.push({
        sliceId: slice.sliceId,
        sourceType: slice.sourceType,
        sourceIds: slice.sourceIds,
        content: slice.content,
        dimensions: slice.dimensions,
        ...(slice.capturedAt === undefined ? {} : { capturedAt: slice.capturedAt }),
        docVersionHash: active.docVersionHash,
        score,
      });
    }
    slices.sort(compareEvidence);
    if (slices.length === 0) {
      return {
        status: 'unavailable',
        ...base,
        docVersionHash: active.docVersionHash,
        gapReason: 'no_matching_evidence',
      };
    }

    return {
      status: 'ok',
      ...base,
      docVersionHash: active.docVersionHash,
      slices,
    };
  }
}

function delay(milliseconds: number): Promise<void> {
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function writePrecondition(
  active: ShopWikiDocument | undefined,
): WikiWritePrecondition {
  return active === undefined
    ? { expectedRevision: null, expectedDocVersionHash: null }
    : {
        expectedRevision: active.revision,
        expectedDocVersionHash: active.docVersionHash,
        expectedInvalidatedAt: active.invalidatedAt ?? null,
      };
}

function compareEvidence(
  left: WikiEvidenceSlice,
  right: WikiEvidenceSlice,
): number {
  if (right.score !== left.score) return right.score - left.score;
  return left.sliceId.localeCompare(right.sliceId);
}

function requireShopId(shopId: string): string {
  if (typeof shopId !== 'string' || shopId.trim().length === 0) {
    throw new KnowledgeValidationError('shopId must be a non-empty string');
  }
  return shopId;
}
