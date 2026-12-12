import type { Clock } from '../memory/types.js';
import type { KnowledgeFetchLike } from './http.js';

export const KNOWLEDGE_SOURCE_TYPES = [
  'blog',
  'comment',
  'voucher_rule',
] as const;

export type KnowledgeSourceType = (typeof KNOWLEDGE_SOURCE_TYPES)[number];

export interface WikiSource {
  readonly sourceType: KnowledgeSourceType;
  readonly sourceId: string;
  readonly content: string;
  readonly dimensions?: readonly string[];
  readonly capturedAt?: string;
}

export interface WikiSourceRef {
  readonly sourceType: KnowledgeSourceType;
  readonly sourceId: string;
}

export interface WikiSlice {
  readonly sliceId: string;
  readonly sourceType: KnowledgeSourceType;
  readonly sourceIds: readonly string[];
  readonly content: string;
  readonly dimensions: readonly string[];
  readonly capturedAt?: string;
}

export interface ShopWikiDocument {
  readonly id: string;
  readonly shopId: string;
  readonly revision: number;
  readonly voucherRulesHash: string;
  readonly sourceBlogIds: readonly string[];
  readonly sourceIds: readonly WikiSourceRef[];
  readonly dimensions: readonly string[];
  readonly content: string;
  readonly slices: readonly WikiSlice[];
  readonly docVersionHash: string;
  readonly createdAt: string;
  readonly invalidatedAt?: string;
  readonly invalidationReason?: string;
  /** Ordering fence committed with voucher rules, including empty snapshots. */
  readonly voucherOccurredAt?: string;
}

export interface WikiMutationOptions {
  readonly voucherOccurredAt?: string;
  readonly invalidateReason?: string;
  /** Only this invalidation owner may make the document available again. */
  readonly refreshReason?: string;
}

export interface WikiWritePrecondition {
  readonly expectedRevision: number | null;
  readonly expectedDocVersionHash: string | null;
  /** Omission expects a valid head, retaining legacy first-write callers. */
  readonly expectedInvalidatedAt?: string | null;
}

export type WikiWriteResult =
  | {
      readonly status: 'committed' | 'unchanged';
      readonly document: ShopWikiDocument;
    }
  | {
      readonly status: 'conflict';
      readonly active?: ShopWikiDocument;
    };

export interface WikiVersionStore {
  getById(id: string): Promise<ShopWikiDocument | undefined>;
  getActive(shopId: string): Promise<ShopWikiDocument | undefined>;
  listByShop(shopId: string): Promise<readonly ShopWikiDocument[]>;
  compareAndSwap(
    document: ShopWikiDocument,
    precondition: WikiWritePrecondition,
  ): Promise<WikiWriteResult>;
}

export interface WikiSearchFilter {
  readonly shopId: string;
  readonly requiredDimensions?: readonly string[];
  readonly sourceTypes?: readonly KnowledgeSourceType[];
}

export interface WikiEvidenceSlice {
  readonly capturedAt?: string;
  readonly sliceId: string;
  readonly sourceType: KnowledgeSourceType;
  readonly sourceIds: readonly string[];
  readonly content: string;
  readonly dimensions: readonly string[];
  readonly docVersionHash: string;
  readonly score: number;
}

export type WikiGapReason =
  | 'shop_wiki_not_indexed'
  | 'wiki_invalidated'
  | 'version_superseded'
  | 'missing_dimensions'
  | 'no_matching_evidence'
  | 'invalid_doc_version_hash'
  | 'search_miss';

export type WikiSearchResult =
  | {
      readonly status: 'ok';
      readonly shopId: string;
      readonly query: string;
      readonly docVersionHash: string;
      readonly slices: readonly WikiEvidenceSlice[];
    }
  | {
      readonly status: 'unavailable';
      readonly shopId: string;
      readonly query: string;
      readonly gapReason: WikiGapReason;
      readonly docVersionHash?: string;
      readonly missingDimensions?: readonly string[];
    };

export interface UpsertShopWikiOptions {
  readonly revision?: number;
}

/**
 * Recomputes the full source list from the active document. The adapter calls
 * it again on every CAS attempt, so sources added by a concurrent writer are
 * observed before the next commit.
 */
export type WikiSourceMutation = (
  active: ShopWikiDocument | undefined,
) => readonly WikiSource[] | undefined;

export interface WikiMutationResult {
  /** Active document observed on the attempt that produced this outcome. */
  readonly previous: ShopWikiDocument | undefined;
  /**
   * Committed or idempotently confirmed document. Absent when the mutation
   * declined to write (no sources to preserve).
   */
  readonly document: ShopWikiDocument | undefined;
}

export interface InvalidateWikiOptions {
  readonly voucherOccurredAt?: string;
  readonly reason?: string;
  readonly voucherId?: string;
}

export interface InvalidationResult {
  readonly shopId: string;
  readonly invalidatedAt: string;
  readonly reason: string;
}

export interface WikiBackendSearchRequest {
  readonly shopId: string;
  readonly query: string;
  readonly requiredDimensions: readonly string[];
  readonly sourceTypes: readonly KnowledgeSourceType[];
  readonly now: string;
}

export interface WikiBackendSearchResult {
  readonly shopId: string;
  readonly documentId: string;
  readonly revision: number;
  readonly docVersionHash: string;
  readonly slices: readonly WikiSlice[];
  readonly dimensions: readonly string[];
  readonly invalidatedAt?: string;
  readonly invalidationReason?: string;
}

export interface WeKnoraBackend {
  upsert(
    document: ShopWikiDocument,
    precondition: WikiWritePrecondition,
  ): Promise<WikiWriteResult>;
  invalidate(shopId: string, reason: string, at: string): Promise<void>;
  getActive(shopId: string): Promise<ShopWikiDocument | undefined>;
  search(
    request: WikiBackendSearchRequest,
  ): Promise<WikiBackendSearchResult | undefined>;
}

export interface WeKnoraRemoteConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetchImpl?: KnowledgeFetchLike;
}

export interface WeKnoraAdapterOptions {
  readonly store?: WikiVersionStore;
  readonly backend?: WeKnoraBackend;
  readonly remote?: WeKnoraRemoteConfig;
  readonly clock?: Clock;
  readonly casMaxAttempts?: number;
  readonly casRetryBaseDelayMs?: number;
  readonly random?: () => number;
}
