import { z } from 'zod';

import { canonicalJson, isSha256Hex } from './canonical.js';
import {
  buildShopWikiDocument,
  isKnowledgeSourceType,
  normalizeDimensions,
} from './document.js';
import { WeKnoraProtocolError } from './errors.js';
import { resolveKnowledgeFetch, type KnowledgeFetchLike } from './http.js';
import {
  KNOWLEDGE_SOURCE_TYPES,
  type ShopWikiDocument,
  type WeKnoraBackend,
  type WeKnoraRemoteConfig,
  type WikiBackendSearchRequest,
  type WikiBackendSearchResult,
  type WikiSlice,
  type WikiVersionStore,
  type WikiWritePrecondition,
  type WikiWriteResult,
} from './types.js';

/** Local same-protocol fallback over the injected version store. */
export class LocalWeKnoraBackend implements WeKnoraBackend {
  readonly #store: WikiVersionStore;

  constructor(store: WikiVersionStore) {
    this.#store = store;
  }

  async upsert(
    document: ShopWikiDocument,
    precondition: WikiWritePrecondition,
  ): Promise<WikiWriteResult> {
    return this.#store.compareAndSwap(document, precondition);
  }

  async invalidate(shopId: string, reason: string, at: string): Promise<void> {
    for (;;) {
      const active = await this.#store.getActive(shopId);
      if (!active || active.invalidatedAt !== undefined) return;
      const result = await this.#store.compareAndSwap(
        {
          ...active,
          invalidatedAt: at,
          invalidationReason: reason,
        },
        preconditionFor(active),
      );
      if (result.status !== 'conflict') return;
    }
  }

  async getActive(shopId: string): Promise<ShopWikiDocument | undefined> {
    return this.#store.getActive(shopId);
  }

  async search(
    request: WikiBackendSearchRequest,
  ): Promise<WikiBackendSearchResult | undefined> {
    const active = await this.#store.getActive(request.shopId);
    if (!active) return undefined;
    const slices = active.slices.filter(
      (slice) =>
        (request.sourceTypes.length === 0 ||
          request.sourceTypes.includes(slice.sourceType)) &&
        (request.requiredDimensions.length === 0 ||
          request.requiredDimensions.some((dimension) =>
            slice.dimensions.includes(dimension),
          )),
    );
    return {
      shopId: active.shopId,
      documentId: active.id,
      revision: active.revision,
      docVersionHash: active.docVersionHash,
      slices,
      dimensions: normalizeDimensions(
        slices.flatMap((slice) => slice.dimensions),
      ),
      ...(active.invalidatedAt !== undefined
        ? { invalidatedAt: active.invalidatedAt }
        : {}),
      ...(active.invalidationReason !== undefined
        ? { invalidationReason: active.invalidationReason }
        : {}),
    };
  }
}

/** Remote Tencent WeKnora client with strict transport-boundary validation. */
export class HttpWeKnoraBackend implements WeKnoraBackend {
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #fetch: KnowledgeFetchLike;

  constructor(config: WeKnoraRemoteConfig) {
    this.#baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.#apiKey = config.apiKey;
    this.#fetch = resolveKnowledgeFetch(config.fetchImpl);
  }

  async upsert(
    document: ShopWikiDocument,
    precondition: WikiWritePrecondition,
  ): Promise<WikiWriteResult> {
    const response = await this.#fetch(
      `${this.#baseUrl}/api/v1/wiki/documents`,
      {
        method: 'POST',
        headers: this.#headers(),
        body: JSON.stringify({
          id: document.id,
          shopId: document.shopId,
          revision: document.revision,
          docVersionHash: document.docVersionHash,
          voucherRulesHash: document.voucherRulesHash,
          sourceBlogIds: document.sourceBlogIds,
          sourceIds: document.sourceIds,
          dimensions: document.dimensions,
          content: document.content,
          slices: document.slices,
          createdAt: document.createdAt,
          ...(document.invalidatedAt === undefined
            ? {}
            : { invalidatedAt: document.invalidatedAt }),
          ...(document.invalidationReason === undefined
            ? {}
            : { invalidationReason: document.invalidationReason }),
          ...(document.voucherOccurredAt === undefined
            ? {}
            : { voucherOccurredAt: document.voucherOccurredAt }),
          precondition,
        }),
      },
    );
    const payload = await response.json();
    if (response.status === 409) {
      const conflict = upsertConflictResponseSchema.safeParse(payload);
      if (!conflict.success) {
        throw new WeKnoraProtocolError(
          'remote WeKnora CAS conflict response is malformed',
        );
      }
      return { status: 'conflict' };
    }
    if (!response.ok) {
      throw new WeKnoraProtocolError(
        `WeKnora request failed with status ${response.status}`,
      );
    }
    const parsed = upsertSuccessResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new WeKnoraProtocolError(
        'remote WeKnora upsert response does not prove the CAS result',
      );
    }
    if (
      parsed.data.revision !== document.revision ||
      parsed.data.docVersionHash !== document.docVersionHash ||
      parsed.data.expectedRevision !== precondition.expectedRevision ||
      parsed.data.expectedDocVersionHash !== precondition.expectedDocVersionHash
    ) {
      throw new WeKnoraProtocolError(
        'remote WeKnora upsert response does not match the requested CAS',
      );
    }
    return { status: parsed.data.status, document };
  }

  async invalidate(shopId: string, reason: string, at: string): Promise<void> {
    await this.#request(
      'POST',
      `/api/v1/wiki/documents/${encodeURIComponent(shopId)}/invalidate`,
      { reason, invalidatedAt: at },
    );
  }

  async getActive(shopId: string): Promise<ShopWikiDocument | undefined> {
    const response = await this.#fetch(
      `${this.#baseUrl}/api/v1/wiki/documents/${encodeURIComponent(shopId)}/active`,
      { method: 'GET', headers: this.#headers() },
    );
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new WeKnoraProtocolError(
        `WeKnora active document request failed with status ${response.status}`,
      );
    }
    return parseRemoteDocument(await response.json(), shopId);
  }

  async search(
    request: WikiBackendSearchRequest,
  ): Promise<WikiBackendSearchResult | undefined> {
    const payload = await this.#request('POST', '/api/v1/wiki/search', {
      shopId: request.shopId,
      query: request.query,
      requiredDimensions: request.requiredDimensions,
      sourceTypes: request.sourceTypes,
      now: request.now,
    });
    const parsed = searchResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new WeKnoraProtocolError('WeKnora search response is malformed');
    }
    const result = parsed.data;
    if (result.shopId !== request.shopId) {
      throw new WeKnoraProtocolError(
        'WeKnora search response belongs to a different shop',
      );
    }
    if (result.documentId !== `wiki:${result.shopId}:v${result.revision}`) {
      throw new WeKnoraProtocolError(
        'WeKnora search document id does not match its shop and revision',
      );
    }
    if (!isSha256Hex(result.docVersionHash)) {
      throw new WeKnoraProtocolError(
        'WeKnora search docVersionHash must be a 64-hex SHA-256 value',
      );
    }
    const slices = normalizeParsedSlices(result.slices);
    assertUniqueSearchEvidence(slices);
    const dimensions = normalizeDimensions(
      slices.flatMap((slice) => slice.dimensions),
    );
    if (canonicalJson(result.dimensions) !== canonicalJson(dimensions)) {
      throw new WeKnoraProtocolError(
        'WeKnora search dimensions do not match its evidence slices',
      );
    }
    return {
      shopId: result.shopId,
      documentId: result.documentId,
      revision: result.revision,
      docVersionHash: result.docVersionHash,
      slices,
      dimensions,
      ...(result.invalidatedAt !== undefined
        ? { invalidatedAt: result.invalidatedAt }
        : {}),
      ...(result.invalidationReason !== undefined
        ? { invalidationReason: result.invalidationReason }
        : {}),
    };
  }

  async #request(
    method: 'POST',
    path: string,
    body: unknown,
  ): Promise<unknown> {
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: this.#headers(),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new WeKnoraProtocolError(
        `WeKnora request failed with status ${response.status}`,
      );
    }
    return response.json();
  }

  #headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      authorization: `Bearer ${this.#apiKey}`,
    };
  }
}

const nonEmptyStringSchema = z.string().min(1);
const timestampSchema = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)));
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const sourceTypeSchema = z.enum(KNOWLEDGE_SOURCE_TYPES);
const sourceRefSchema = z
  .object({
    sourceType: sourceTypeSchema,
    sourceId: nonEmptyStringSchema,
  })
  .strict();
const sliceSchema = z
  .object({
    sliceId: nonEmptyStringSchema,
    sourceType: sourceTypeSchema,
    sourceIds: z.array(nonEmptyStringSchema).length(1),
    content: nonEmptyStringSchema,
    dimensions: z.array(nonEmptyStringSchema),
    capturedAt: timestampSchema.optional(),
  })
  .strict();
const documentSchema = z
  .object({
    id: nonEmptyStringSchema,
    shopId: nonEmptyStringSchema,
    revision: z.number().int().positive(),
    voucherRulesHash: z.union([z.literal(''), hashSchema]),
    sourceBlogIds: z.array(nonEmptyStringSchema),
    sourceIds: z.array(sourceRefSchema),
    dimensions: z.array(nonEmptyStringSchema),
    content: z.string(),
    slices: z.array(sliceSchema),
    docVersionHash: hashSchema,
    createdAt: timestampSchema,
    invalidatedAt: timestampSchema.optional(),
    invalidationReason: nonEmptyStringSchema.optional(),
    voucherOccurredAt: timestampSchema.optional(),
  })
  .strict();
const searchResponseSchema = z
  .object({
    shopId: nonEmptyStringSchema,
    documentId: nonEmptyStringSchema,
    revision: z.number().int().positive(),
    docVersionHash: hashSchema,
    slices: z.array(sliceSchema),
    dimensions: z.array(nonEmptyStringSchema),
    invalidatedAt: timestampSchema.optional(),
    invalidationReason: nonEmptyStringSchema.optional(),
  })
  .strict();
const upsertSuccessResponseSchema = z
  .object({
    status: z.enum(['committed', 'unchanged']),
    revision: z.number().int().positive(),
    docVersionHash: hashSchema,
    expectedRevision: z.number().int().positive().nullable(),
    expectedDocVersionHash: hashSchema.nullable(),
  })
  .strict();
const upsertConflictResponseSchema = z
  .object({
    status: z.literal('conflict'),
    activeRevision: z.number().int().positive().nullable(),
    activeDocVersionHash: hashSchema.nullable(),
  })
  .strict();

function parseRemoteDocument(
  payload: unknown,
  requestedShopId: string,
): ShopWikiDocument {
  const parsed = documentSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WeKnoraProtocolError('WeKnora active document is malformed');
  }
  const document = parsed.data;
  if (document.shopId !== requestedShopId) {
    throw new WeKnoraProtocolError(
      'WeKnora active document belongs to a different shop',
    );
  }
  if (document.id !== `wiki:${document.shopId}:v${document.revision}`) {
    throw new WeKnoraProtocolError(
      'WeKnora document id does not match its shop and revision',
    );
  }

  const rebuilt = buildShopWikiDocument({
    shopId: document.shopId,
    revision: document.revision,
    sources: normalizeParsedSlices(document.slices).map((slice) => ({
      sourceType: slice.sourceType,
      sourceId: slice.sourceIds[0] ?? slice.sliceId,
      content: slice.content,
      dimensions: slice.dimensions,
      ...(slice.capturedAt !== undefined
        ? { capturedAt: slice.capturedAt }
        : {}),
    })),
    createdAt: new Date(Date.parse(document.createdAt)).toISOString(),
    allowEmpty: document.voucherOccurredAt !== undefined,
  });
  const canonicalFields = {
    voucherRulesHash: document.voucherRulesHash,
    sourceBlogIds: document.sourceBlogIds,
    sourceIds: document.sourceIds,
    dimensions: document.dimensions,
    content: document.content,
    slices: document.slices,
    docVersionHash: document.docVersionHash,
  };
  const rebuiltFields = {
    voucherRulesHash: rebuilt.voucherRulesHash,
    sourceBlogIds: rebuilt.sourceBlogIds,
    sourceIds: rebuilt.sourceIds,
    dimensions: rebuilt.dimensions,
    content: rebuilt.content,
    slices: rebuilt.slices,
    docVersionHash: rebuilt.docVersionHash,
  };
  if (canonicalJson(canonicalFields) !== canonicalJson(rebuiltFields)) {
    throw new WeKnoraProtocolError(
      'WeKnora active document does not match its canonical content hash',
    );
  }

  return {
    ...rebuilt,
    ...(document.voucherOccurredAt === undefined
      ? {}
      : { voucherOccurredAt: document.voucherOccurredAt }),
    createdAt: new Date(Date.parse(document.createdAt)).toISOString(),
    ...(document.invalidatedAt !== undefined
      ? {
          invalidatedAt: new Date(
            Date.parse(document.invalidatedAt),
          ).toISOString(),
        }
      : {}),
    ...(document.invalidationReason !== undefined
      ? { invalidationReason: document.invalidationReason }
      : {}),
  };
}

function preconditionFor(
  document: ShopWikiDocument | undefined,
): WikiWritePrecondition {
  return document === undefined
    ? { expectedRevision: null, expectedDocVersionHash: null }
    : {
        expectedRevision: document.revision,
        expectedDocVersionHash: document.docVersionHash,
        expectedInvalidatedAt: document.invalidatedAt ?? null,
      };
}

function assertUniqueSearchEvidence(slices: readonly WikiSlice[]): void {
  const sliceIds = new Set<string>();
  const sourceEvidence = new Set<string>();
  for (const slice of slices) {
    if (sliceIds.has(slice.sliceId)) {
      throw new WeKnoraProtocolError(
        'WeKnora search response contains duplicate sliceId values',
      );
    }
    sliceIds.add(slice.sliceId);
    for (const sourceId of slice.sourceIds) {
      const key = `${slice.sourceType}:${sourceId}`;
      if (sourceEvidence.has(key)) {
        throw new WeKnoraProtocolError(
          'WeKnora search response contains duplicate source evidence',
        );
      }
      sourceEvidence.add(key);
    }
  }
}

function normalizeParsedSlices(
  slices: readonly z.infer<typeof sliceSchema>[],
): readonly WikiSlice[] {
  return slices.map((slice) => ({
    sliceId: slice.sliceId,
    sourceType: slice.sourceType,
    sourceIds: slice.sourceIds,
    content: slice.content,
    dimensions: slice.dimensions,
    ...(slice.capturedAt !== undefined
      ? { capturedAt: new Date(Date.parse(slice.capturedAt)).toISOString() }
      : {}),
  }));
}

export function isCanonicalSearchSlice(
  slice: WikiSlice,
  active: ShopWikiDocument,
): boolean {
  const canonical = active.slices.find(
    (candidate) => candidate.sliceId === slice.sliceId,
  );
  return (
    canonical !== undefined &&
    isKnowledgeSourceType(slice.sourceType) &&
    canonicalJson(canonical) === canonicalJson(slice)
  );
}
