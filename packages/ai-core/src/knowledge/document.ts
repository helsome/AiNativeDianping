import { canonicalJson, sha256Hex } from './canonical.js';
import { KnowledgeValidationError } from './errors.js';
import {
  KNOWLEDGE_SOURCE_TYPES,
  type KnowledgeSourceType,
  type ShopWikiDocument,
  type WikiSlice,
  type WikiSource,
  type WikiSourceRef,
} from './types.js';

export function isKnowledgeSourceType(
  value: string,
): value is KnowledgeSourceType {
  return (KNOWLEDGE_SOURCE_TYPES as readonly string[]).includes(value);
}

export function normalizeDimensions(
  values: readonly string[],
): readonly string[] {
  const normalized = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length > 0) normalized.add(trimmed);
  }
  return [...normalized].sort();
}

export function parseWikiSources(
  sources: readonly WikiSource[],
): readonly WikiSource[] {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new KnowledgeValidationError(
      'sources must contain at least one source',
    );
  }

  const seen = new Set<string>();
  const parsed: WikiSource[] = [];
  for (const source of sources) {
    if (!isKnowledgeSourceType(source.sourceType)) {
      throw new KnowledgeValidationError(
        `unknown wiki source type: ${String(source.sourceType)}`,
      );
    }
    const sourceId = requireNonEmpty(source.sourceId, 'sourceId');
    const content = requireNonEmpty(source.content, 'content');
    const key = `${source.sourceType}:${sourceId}`;
    if (seen.has(key)) {
      throw new KnowledgeValidationError(`duplicate wiki source ${key}`);
    }
    seen.add(key);
    const dimensions = normalizeDimensions(source.dimensions ?? []);
    parsed.push({
      sourceType: source.sourceType,
      sourceId,
      content,
      ...(dimensions.length > 0 ? { dimensions } : {}),
      ...(source.capturedAt !== undefined
        ? { capturedAt: normalizeTimestamp(source.capturedAt, 'capturedAt') }
        : {}),
    });
  }
  return parsed;
}

export interface BuildShopWikiDocumentInput {
  readonly shopId: string;
  readonly revision: number;
  readonly sources: readonly WikiSource[];
  readonly createdAt: string;
  /** Internal ordering tombstone; public source ingestion still requires sources. */
  readonly allowEmpty?: boolean;
}

/**
 * Canonical document hash covers every retrieval semantic: shop and revision,
 * source references, dimensions, rendered content, slices and capture times.
 */
export function buildShopWikiDocument(
  input: BuildShopWikiDocumentInput,
): ShopWikiDocument {
  const shopId = requireNonEmpty(input.shopId, 'shopId');
  if (!Number.isInteger(input.revision) || input.revision <= 0) {
    throw new KnowledgeValidationError('revision must be a positive integer');
  }

  const slices = buildSlices(
    input.allowEmpty === true && input.sources.length === 0
      ? []
      : parseWikiSources(input.sources),
  );
  const sourceBlogIds = [
    ...new Set(
      slices
        .filter((slice) => slice.sourceType === 'blog')
        .flatMap((slice) => slice.sourceIds),
    ),
  ].sort();
  const sourceIds = slices
    .flatMap((slice) =>
      slice.sourceIds.map((sourceId) => ({
        sourceType: slice.sourceType,
        sourceId,
      })),
    )
    .sort(compareSourceRefs);
  const voucherRulesHash = computeVoucherRulesHash(slices);
  const dimensions = [
    ...new Set(slices.flatMap((slice) => slice.dimensions)),
  ].sort();
  const content = slices
    .map((slice) => `[${slice.sliceId}] ${slice.content}`)
    .join('\n');
  const docVersionHash = computeDocVersionHash({
    shopId,
    revision: input.revision,
    voucherRulesHash,
    sourceBlogIds,
    sourceIds,
    dimensions,
    content,
    slices,
  });

  return {
    id: `wiki:${shopId}:v${input.revision}`,
    shopId,
    revision: input.revision,
    voucherRulesHash,
    sourceBlogIds,
    sourceIds,
    dimensions,
    content,
    slices,
    docVersionHash,
    createdAt: input.createdAt,
  };
}

export function computeDocVersionHash(
  document: Pick<
    ShopWikiDocument,
    | 'shopId'
    | 'revision'
    | 'voucherRulesHash'
    | 'sourceBlogIds'
    | 'sourceIds'
    | 'dimensions'
    | 'content'
    | 'slices'
  >,
): string {
  return sha256Hex(
    canonicalJson({
      shopId: document.shopId,
      revision: document.revision,
      voucherRulesHash: document.voucherRulesHash,
      sourceBlogIds: document.sourceBlogIds,
      sourceIds: document.sourceIds,
      dimensions: document.dimensions,
      content: document.content,
      slices: document.slices,
    }),
  );
}

function buildSlices(sources: readonly WikiSource[]): readonly WikiSlice[] {
  return sources
    .map((source) => ({
      sliceId: `${source.sourceType}:${source.sourceId}`,
      sourceType: source.sourceType,
      sourceIds: [source.sourceId],
      content: source.content.trim(),
      dimensions: normalizeDimensions(source.dimensions ?? []),
      ...(source.capturedAt !== undefined
        ? { capturedAt: source.capturedAt }
        : {}),
    }))
    .sort((left, right) => left.sliceId.localeCompare(right.sliceId));
}

function computeVoucherRulesHash(slices: readonly WikiSlice[]): string {
  const voucherSlices = slices.filter(
    (slice) => slice.sourceType === 'voucher_rule',
  );
  if (voucherSlices.length === 0) return '';
  return sha256Hex(
    canonicalJson(
      voucherSlices.map((slice) => ({
        sourceId: slice.sourceIds[0] ?? slice.sliceId,
        content: slice.content,
      })),
    ),
  );
}

function compareSourceRefs(left: WikiSourceRef, right: WikiSourceRef): number {
  const typeOrder = left.sourceType.localeCompare(right.sourceType);
  if (typeOrder !== 0) return typeOrder;
  return left.sourceId.localeCompare(right.sourceId);
}

function requireNonEmpty(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new KnowledgeValidationError(`${field} must be a non-empty string`);
  }
  return value;
}

function normalizeTimestamp(value: string, field: string): string {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    throw new KnowledgeValidationError(`${field} must be an ISO-8601 instant`);
  }
  return new Date(timestamp).toISOString();
}
