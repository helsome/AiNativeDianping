import { describe, expect, it } from 'vitest';

import {
  buildShopWikiDocument,
  HttpWeKnoraBackend,
  InMemoryWikiVersionStore,
  KnowledgeValidationError,
  WeKnoraAdapter,
  WeKnoraProtocolError,
  type ShopWikiDocument,
  type WeKnoraBackend,
  type WikiSource,
} from '../../src/knowledge/index.js';
import type { Clock } from '../../src/memory/index.js';

class FixedClock implements Clock {
  #current: Date;

  constructor(iso: string) {
    this.#current = new Date(iso);
  }

  now(): Date {
    return new Date(this.#current);
  }
}

const SOURCES: readonly WikiSource[] = [
  {
    sourceType: 'blog',
    sourceId: 'blog-1',
    content: '环境很好，停车方便',
    dimensions: ['parking', 'ambience'],
  },
  {
    sourceType: 'voucher_rule',
    sourceId: 'voucher-1',
    content: '满100减20',
    dimensions: ['voucher'],
  },
  {
    sourceType: 'comment',
    sourceId: 'comment-1',
    content: '包间需要预约',
    dimensions: ['private_room'],
  },
];

function createLocalAdapter(clock: Clock): WeKnoraAdapter {
  return new WeKnoraAdapter({
    store: new InMemoryWikiVersionStore(),
    clock,
  });
}

describe('WeKnoraAdapter', () => {
  it('returns 64-hex versioned evidence with source types and ids', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    const document = await adapter.upsertShopWiki('shop-1', SOURCES);

    expect(document.docVersionHash).toMatch(/^[a-f0-9]{64}$/);
    expect(document.sourceBlogIds).toEqual(['blog-1']);
    expect(document.sourceIds).toEqual([
      { sourceType: 'blog', sourceId: 'blog-1' },
      { sourceType: 'comment', sourceId: 'comment-1' },
      { sourceType: 'voucher_rule', sourceId: 'voucher-1' },
    ]);
    expect(document.dimensions).toEqual([
      'ambience',
      'parking',
      'private_room',
      'voucher',
    ]);

    const result = await adapter.searchWithEvidence('停车', {
      shopId: 'shop-1',
      requiredDimensions: ['parking'],
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('expected ok evidence');
    expect(result.docVersionHash).toBe(document.docVersionHash);
    expect(result.slices).toHaveLength(1);
    expect(result.slices[0]?.docVersionHash).toBe(document.docVersionHash);
    expect(result.slices[0]?.sourceType).toBe('blog');
    expect(result.slices[0]?.dimensions).toContain('parking');
  });

  it('is idempotent for identical sources and changes the hash on reindex', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );

    const first = await adapter.upsertShopWiki('shop-1', SOURCES);
    const second = await adapter.upsertShopWiki('shop-1', SOURCES);
    expect(second.docVersionHash).toBe(first.docVersionHash);
    expect(second.revision).toBe(first.revision);

    const reindexed = await adapter.upsertShopWiki('shop-1', [
      ...SOURCES,
      {
        sourceType: 'comment',
        sourceId: 'comment-2',
        content: '新评论',
        dimensions: ['service'],
      },
    ]);
    expect(reindexed.revision).toBe(first.revision + 1);
    expect(reindexed.docVersionHash).not.toBe(first.docVersionHash);
    expect(reindexed.docVersionHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('changes the version when only evidence dimensions change', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    const first = await adapter.upsertShopWiki('shop-dimensions', [
      {
        sourceType: 'blog',
        sourceId: 'blog-1',
        content: '有停车位',
        dimensions: ['parking'],
      },
    ]);
    const changed = await adapter.upsertShopWiki('shop-dimensions', [
      {
        sourceType: 'blog',
        sourceId: 'blog-1',
        content: '有停车位',
        dimensions: ['parking', 'accessibility'],
      },
    ]);

    expect(changed.revision).toBe(first.revision + 1);
    expect(changed.docVersionHash).not.toBe(first.docVersionHash);
  });

  it('rejects revision rollback and conflicting same-revision overwrite', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    const current = await adapter.upsertShopWiki('shop-revision', SOURCES, {
      revision: 2,
    });
    const idempotent = await adapter.upsertShopWiki('shop-revision', SOURCES, {
      revision: 2,
    });
    expect(idempotent.docVersionHash).toBe(current.docVersionHash);

    await expect(
      adapter.upsertShopWiki('shop-revision', SOURCES, { revision: 1 }),
    ).rejects.toBeInstanceOf(KnowledgeValidationError);
    await expect(
      adapter.upsertShopWiki(
        'shop-revision',
        [
          ...SOURCES,
          {
            sourceType: 'comment',
            sourceId: 'comment-conflict',
            content: 'different content',
          },
        ],
        { revision: 2 },
      ),
    ).rejects.toBeInstanceOf(KnowledgeValidationError);
  });

  it('converges 16 distinct concurrent writers to unique monotonic revisions', async () => {
    const store = new InMemoryWikiVersionStore();
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const writers = Array.from(
      { length: 16 },
      () =>
        new WeKnoraAdapter({
          store,
          clock,
          casMaxAttempts: 64,
          casRetryBaseDelayMs: 0,
          random: () => 0,
        }),
    );

    const results = await Promise.all(
      writers.map((adapter, index) =>
        adapter.upsertShopWiki('shop-cas', [
          {
            sourceType: 'comment',
            sourceId: `comment-${index}`,
            content: `distinct evidence ${index}`,
            dimensions: [`dimension-${index}`],
          },
        ]),
      ),
    );

    expect(
      results.map((document) => document.revision).sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 16 }, (_, index) => index + 1));
    expect(
      new Set(results.map((document) => document.docVersionHash)).size,
    ).toBe(16);
    expect(await store.listByShop('shop-cas')).toHaveLength(16);
    expect((await store.getActive('shop-cas'))?.revision).toBe(16);
  });

  it('converges 16 identical concurrent writers without extra versions', async () => {
    const store = new InMemoryWikiVersionStore();
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const writers = Array.from(
      { length: 16 },
      () =>
        new WeKnoraAdapter({
          store,
          clock,
          casMaxAttempts: 64,
          casRetryBaseDelayMs: 0,
          random: () => 0,
        }),
    );

    const results = await Promise.all(
      writers.map((adapter) =>
        adapter.upsertShopWiki('shop-cas-same', SOURCES),
      ),
    );

    expect(results.every((document) => document.revision === 1)).toBe(true);
    expect(
      new Set(results.map((document) => document.docVersionHash)).size,
    ).toBe(1);
    expect(await store.listByShop('shop-cas-same')).toHaveLength(1);
  });

  it('recomputes a mutation per CAS attempt and keeps 16 concurrent additions', async () => {
    const store = new InMemoryWikiVersionStore();
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const writers = Array.from(
      { length: 16 },
      () =>
        new WeKnoraAdapter({
          store,
          clock,
          casMaxAttempts: 64,
          casRetryBaseDelayMs: 0,
          random: () => 0,
        }),
    );

    const results = await Promise.all(
      writers.map((adapter, index) =>
        adapter.mutateShopWiki('shop-mutation', (active) => [
          ...sourcesOf(active),
          {
            sourceType: 'comment',
            sourceId: `comment-${index}`,
            content: `distinct evidence ${index}`,
            dimensions: ['ugc'],
          },
        ]),
      ),
    );

    expect(results.every((result) => result.document !== undefined)).toBe(true);
    const active = await store.getActive('shop-mutation');
    expect(active?.revision).toBe(16);
    expect(active?.sourceIds).toHaveLength(16);
    expect(await store.listByShop('shop-mutation')).toHaveLength(16);
  });

  it('returns the unchanged document when a mutation adds nothing', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    const first = await adapter.mutateShopWiki('shop-mutate-idempotent', () => [
      {
        sourceType: 'blog',
        sourceId: 'blog-1',
        content: '环境很好',
        dimensions: ['ugc'],
      },
    ]);
    expect(first.document).toBeDefined();
    expect(first.previous).toBeUndefined();

    const second = await adapter.mutateShopWiki(
      'shop-mutate-idempotent',
      (active) => sourcesOf(active),
    );
    expect(second.document?.docVersionHash).toBe(
      first.document?.docVersionHash,
    );
    expect(second.document?.revision).toBe(first.document?.revision);
    expect(second.previous?.docVersionHash).toBe(
      first.document?.docVersionHash,
    );
  });

  it('writes nothing when a mutation declines', async () => {
    const store = new InMemoryWikiVersionStore();
    const adapter = new WeKnoraAdapter({
      store,
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
    });

    const outcome = await adapter.mutateShopWiki(
      'shop-mutate-declined',
      () => undefined,
    );
    expect(outcome).toEqual({ previous: undefined, document: undefined });
    expect(await store.listByShop('shop-mutate-declined')).toHaveLength(0);
  });

  it('reindexes an invalidated document through a mutation', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    const original = await adapter.upsertShopWiki('shop-mutate-invalidated', [
      { sourceType: 'blog', sourceId: 'blog-1', content: '环境很好' },
    ]);
    await adapter.invalidateByShopOrVoucher('shop-mutate-invalidated');

    const outcome = await adapter.mutateShopWiki(
      'shop-mutate-invalidated',
      (active) => sourcesOf(active),
      { refreshReason: 'shop_or_voucher_changed' },
    );
    expect(outcome.document?.revision).toBe(original.revision + 1);
    expect(outcome.document?.invalidatedAt).toBeUndefined();
  });

  it('turns an invalidated document into an Evidence Gap until reindexed', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    const original = await adapter.upsertShopWiki('shop-1', SOURCES);

    const invalidation = await adapter.invalidateByShopOrVoucher('shop-1', {
      voucherId: 'voucher-1',
    });
    expect(invalidation.reason).toBe('voucher_rule_changed:voucher-1');

    const gap = await adapter.searchWithEvidence('停车', {
      shopId: 'shop-1',
    });
    expect(gap.status).toBe('unavailable');
    if (gap.status !== 'unavailable') throw new Error('expected a gap');
    expect(gap.gapReason).toBe('wiki_invalidated');

    const reindexed = await adapter.upsertShopWiki('shop-1', SOURCES);
    expect(reindexed.revision).toBe(original.revision + 1);
    expect(reindexed.docVersionHash).not.toBe(original.docVersionHash);

    const after = await adapter.searchWithEvidence('停车', {
      shopId: 'shop-1',
    });
    expect(after.status).toBe('ok');
    if (after.status !== 'ok') throw new Error('expected ok evidence');
    expect(after.docVersionHash).toBe(reindexed.docVersionHash);
  });

  it('returns a parking Evidence Gap when the dimension is missing', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    await adapter.upsertShopWiki('shop-2', [
      {
        sourceType: 'blog',
        sourceId: 'blog-2',
        content: '味道不错',
        dimensions: ['taste'],
      },
    ]);

    const gap = await adapter.searchWithEvidence('停车方便吗', {
      shopId: 'shop-2',
      requiredDimensions: ['parking'],
    });
    expect(gap.status).toBe('unavailable');
    if (gap.status !== 'unavailable') throw new Error('expected a gap');
    expect(gap.gapReason).toBe('missing_dimensions');
    expect(gap.missingDimensions).toEqual(['parking']);
  });

  it('returns no_matching_evidence for zero relevance and honors source filters', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    await adapter.upsertShopWiki('shop-filter', SOURCES);

    const miss = await adapter.searchWithEvidence('游泳池', {
      shopId: 'shop-filter',
    });
    expect(miss.status).toBe('unavailable');
    if (miss.status !== 'unavailable') throw new Error('expected a gap');
    expect(miss.gapReason).toBe('no_matching_evidence');

    const filtered = await adapter.searchWithEvidence('满100', {
      shopId: 'shop-filter',
      sourceTypes: ['voucher_rule'],
      requiredDimensions: ['voucher'],
    });
    expect(filtered.status).toBe('ok');
    if (filtered.status !== 'ok') throw new Error('expected evidence');
    expect(filtered.slices).toHaveLength(1);
    expect(filtered.slices[0]?.sourceType).toBe('voucher_rule');
    expect(filtered.slices[0]?.dimensions).toEqual(['voucher']);
  });

  it('returns a gap when returned evidence does not cover a required dimension', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const document = buildShopWikiDocument({
      shopId: 'shop-6',
      revision: 1,
      sources: SOURCES,
      createdAt: clock.now().toISOString(),
    });
    const backend: WeKnoraBackend = {
      async upsert(document) {
        return { status: 'committed', document };
      },
      async invalidate() {},
      async getActive() {
        return document;
      },
      async search() {
        return {
          shopId: document.shopId,
          documentId: document.id,
          revision: document.revision,
          docVersionHash: document.docVersionHash,
          slices: document.slices.filter(
            (slice) => !slice.dimensions.includes('parking'),
          ),
          dimensions: document.dimensions,
        };
      },
    };
    const adapter = new WeKnoraAdapter({ backend, clock });

    const gap = await adapter.searchWithEvidence('停车方便吗', {
      shopId: 'shop-6',
      requiredDimensions: ['parking'],
    });
    expect(gap.status).toBe('unavailable');
    if (gap.status !== 'unavailable') throw new Error('expected a gap');
    expect(gap.gapReason).toBe('missing_dimensions');
    expect(gap.missingDimensions).toEqual(['parking']);
  });

  it('returns an Evidence Gap for an unindexed shop', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    const gap = await adapter.searchWithEvidence('any', {
      shopId: 'shop-missing',
    });
    expect(gap.status).toBe('unavailable');
    if (gap.status !== 'unavailable') throw new Error('expected a gap');
    expect(gap.gapReason).toBe('shop_wiki_not_indexed');
  });

  it('rejects a stale search result whose hash no longer matches the active version', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const active = buildShopWikiDocument({
      shopId: 'shop-3',
      revision: 2,
      sources: SOURCES,
      createdAt: clock.now().toISOString(),
    });
    const staleHash = 'b'.repeat(64);
    const backend: WeKnoraBackend = {
      async upsert(document) {
        return { status: 'committed', document };
      },
      async invalidate() {},
      async getActive() {
        return active;
      },
      async search() {
        return {
          shopId: active.shopId,
          documentId: active.id,
          revision: active.revision,
          docVersionHash: staleHash,
          slices: active.slices,
          dimensions: active.dimensions,
        };
      },
    };
    const adapter = new WeKnoraAdapter({ backend, clock });

    const result = await adapter.searchWithEvidence('停车', {
      shopId: 'shop-3',
    });
    expect(result.status).toBe('unavailable');
    if (result.status !== 'unavailable') throw new Error('expected a gap');
    expect(result.gapReason).toBe('version_superseded');
    expect(result.docVersionHash).toBe(staleHash);
  });

  it('treats an invalid version hash as an Evidence Gap', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const document = buildShopWikiDocument({
      shopId: 'shop-3',
      revision: 1,
      sources: SOURCES,
      createdAt: clock.now().toISOString(),
    });
    const backend: WeKnoraBackend = {
      async upsert(document) {
        return { status: 'committed', document };
      },
      async invalidate() {},
      async getActive() {
        return { ...document, docVersionHash: 'not-a-hash' };
      },
      async search() {
        return {
          shopId: document.shopId,
          documentId: document.id,
          revision: document.revision,
          docVersionHash: 'not-a-hash',
          slices: document.slices,
          dimensions: document.dimensions,
        };
      },
    };
    const adapter = new WeKnoraAdapter({ backend, clock });

    const result = await adapter.searchWithEvidence('停车', {
      shopId: 'shop-3',
    });
    expect(result.status).toBe('unavailable');
    if (result.status !== 'unavailable') throw new Error('expected a gap');
    expect(result.gapReason).toBe('invalid_doc_version_hash');
  });

  it('changes the version hash when voucher rules change', async () => {
    const adapter = createLocalAdapter(
      new FixedClock('2026-11-23T00:00:00.000Z'),
    );
    const base = await adapter.upsertShopWiki('shop-5', [
      {
        sourceType: 'voucher_rule',
        sourceId: 'v1',
        content: '满100减20',
        dimensions: ['voucher'],
      },
    ]);
    const changed = await adapter.upsertShopWiki('shop-5', [
      {
        sourceType: 'voucher_rule',
        sourceId: 'v1',
        content: '满100减30',
        dimensions: ['voucher'],
      },
    ]);

    expect(changed.voucherRulesHash).not.toBe(base.voucherRulesHash);
    expect(changed.docVersionHash).not.toBe(base.docVersionHash);
    expect(changed.docVersionHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('uses the remote WeKnora protocol when configured', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const remoteDocument = buildShopWikiDocument({
      shopId: 'shop-4',
      revision: 1,
      sources: SOURCES,
      createdAt: clock.now().toISOString(),
    });
    const calls: Array<{
      url: string;
      init?: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      };
    }> = [];

    const backend = new HttpWeKnoraBackend({
      baseUrl: 'https://weknora.example/',
      apiKey: 'secret',
      fetchImpl: async (url, init) => {
        calls.push({ url, ...(init !== undefined ? { init } : {}) });
        if (url.endsWith('/active')) {
          return {
            ok: true,
            status: 200,
            json: async () => remoteDocument,
          };
        }
        if (url.endsWith('/search')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              shopId: remoteDocument.shopId,
              documentId: remoteDocument.id,
              revision: remoteDocument.revision,
              docVersionHash: remoteDocument.docVersionHash,
              slices: remoteDocument.slices,
              dimensions: remoteDocument.dimensions,
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'committed',
            revision: remoteDocument.revision,
            docVersionHash: remoteDocument.docVersionHash,
            expectedRevision: null,
            expectedDocVersionHash: null,
          }),
        };
      },
    });

    await backend.upsert(remoteDocument, {
      expectedRevision: null,
      expectedDocVersionHash: null,
    });
    const active = await backend.getActive('shop-4');
    const search = await backend.search({
      shopId: 'shop-4',
      query: '停车',
      requiredDimensions: ['parking'],
      sourceTypes: [],
      now: clock.now().toISOString(),
    });

    expect(calls[0]?.url).toBe('https://weknora.example/api/v1/wiki/documents');
    expect(calls[0]?.init?.headers?.['authorization']).toBe('Bearer secret');
    const body = JSON.parse(calls[0]?.init?.body ?? '{}') as {
      docVersionHash?: string;
    };
    expect(body.docVersionHash).toMatch(/^[a-f0-9]{64}$/);
    expect(active?.docVersionHash).toBe(remoteDocument.docVersionHash);
    expect(search?.docVersionHash).toBe(remoteDocument.docVersionHash);
  });

  it('sends a CAS precondition and accepts only a proved remote conflict', async () => {
    const document = buildShopWikiDocument({
      shopId: 'shop-cas-remote',
      revision: 2,
      sources: SOURCES,
      createdAt: '2026-11-23T00:00:00.000Z',
    });
    let requestBody: Record<string, unknown> | undefined;
    const backend = new HttpWeKnoraBackend({
      baseUrl: 'https://weknora.example',
      apiKey: 'secret',
      fetchImpl: async (_url, init) => {
        requestBody = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
        return {
          ok: false,
          status: 409,
          json: async () => ({
            status: 'conflict',
            activeRevision: 2,
            activeDocVersionHash: 'a'.repeat(64),
          }),
        };
      },
    });

    const result = await backend.upsert(document, {
      expectedRevision: 1,
      expectedDocVersionHash: 'b'.repeat(64),
    });
    expect(result.status).toBe('conflict');
    expect(requestBody?.['precondition']).toEqual({
      expectedRevision: 1,
      expectedDocVersionHash: 'b'.repeat(64),
    });
  });

  it('rejects an unproved remote CAS conflict response', async () => {
    const document = buildShopWikiDocument({
      shopId: 'shop-cas-remote',
      revision: 2,
      sources: SOURCES,
      createdAt: '2026-11-23T00:00:00.000Z',
    });
    const backend = new HttpWeKnoraBackend({
      baseUrl: 'https://weknora.example',
      apiKey: 'secret',
      fetchImpl: async () => ({
        ok: false,
        status: 409,
        json: async () => ({ status: 'conflict' }),
      }),
    });

    await expect(
      backend.upsert(document, {
        expectedRevision: 1,
        expectedDocVersionHash: 'b'.repeat(64),
      }),
    ).rejects.toBeInstanceOf(WeKnoraProtocolError);
  });

  it('rejects malformed, cross-shop and forged remote active documents', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const document = buildShopWikiDocument({
      shopId: 'shop-remote',
      revision: 1,
      sources: SOURCES,
      createdAt: clock.now().toISOString(),
    });
    const payloads: unknown[] = [
      { ...document, shopId: 'shop-other' },
      { ...document, content: 'forged content' },
      { ...document, slices: undefined },
      { ...document, createdAt: 'not-a-timestamp' },
    ];

    for (const payload of payloads) {
      const backend = new HttpWeKnoraBackend({
        baseUrl: 'https://weknora.example',
        apiKey: 'secret',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => payload,
        }),
      });
      await expect(backend.getActive('shop-remote')).rejects.toBeInstanceOf(
        WeKnoraProtocolError,
      );
    }
  });

  it('rejects cross-shop or malformed remote search responses', async () => {
    const document = buildShopWikiDocument({
      shopId: 'shop-remote',
      revision: 1,
      sources: SOURCES,
      createdAt: '2026-11-23T00:00:00.000Z',
    });
    const backend = new HttpWeKnoraBackend({
      baseUrl: 'https://weknora.example',
      apiKey: 'secret',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          shopId: 'shop-other',
          documentId: document.id,
          revision: document.revision,
          docVersionHash: document.docVersionHash,
          slices: document.slices,
          dimensions: document.dimensions,
        }),
      }),
    });

    await expect(
      backend.search({
        shopId: 'shop-remote',
        query: '停车',
        requiredDimensions: [],
        sourceTypes: [],
        now: '2026-11-23T00:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(WeKnoraProtocolError);
  });

  it('rejects duplicate slice and source evidence in remote search', async () => {
    const document = buildShopWikiDocument({
      shopId: 'shop-duplicate-search',
      revision: 1,
      sources: SOURCES,
      createdAt: '2026-11-23T00:00:00.000Z',
    });
    const firstSlice = document.slices[0];
    if (firstSlice === undefined) throw new Error('expected a wiki slice');
    const backend = new HttpWeKnoraBackend({
      baseUrl: 'https://weknora.example',
      apiKey: 'secret',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          shopId: document.shopId,
          documentId: document.id,
          revision: document.revision,
          docVersionHash: document.docVersionHash,
          slices: [firstSlice, firstSlice],
          dimensions: firstSlice.dimensions,
        }),
      }),
    });

    await expect(
      backend.search({
        shopId: document.shopId,
        query: '停车',
        requiredDimensions: [],
        sourceTypes: [],
        now: '2026-11-23T00:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(WeKnoraProtocolError);
  });

  it('requires a valid hash in the remote upsert response', async () => {
    const document = buildShopWikiDocument({
      shopId: 'shop-remote',
      revision: 1,
      sources: SOURCES,
      createdAt: '2026-11-23T00:00:00.000Z',
    });
    const backend = new HttpWeKnoraBackend({
      baseUrl: 'https://weknora.example',
      apiKey: 'secret',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }),
    });

    await expect(
      backend.upsert(document, {
        expectedRevision: null,
        expectedDocVersionHash: null,
      }),
    ).rejects.toBeInstanceOf(WeKnoraProtocolError);
  });

  it('rejects forged search slices even when the document hash matches', async () => {
    const clock = new FixedClock('2026-11-23T00:00:00.000Z');
    const document = buildShopWikiDocument({
      shopId: 'shop-forged',
      revision: 1,
      sources: SOURCES,
      createdAt: clock.now().toISOString(),
    });
    const backend: WeKnoraBackend = {
      async upsert(document) {
        return { status: 'committed', document };
      },
      async invalidate() {},
      async getActive() {
        return document;
      },
      async search() {
        return {
          shopId: document.shopId,
          documentId: document.id,
          revision: document.revision,
          docVersionHash: document.docVersionHash,
          slices: [{ ...document.slices[0]!, content: 'forged evidence' }],
          dimensions: document.dimensions,
        };
      },
    };
    const adapter = new WeKnoraAdapter({ backend, clock });

    await expect(
      adapter.searchWithEvidence('停车', { shopId: document.shopId }),
    ).rejects.toBeInstanceOf(KnowledgeValidationError);
  });

  it('selects the remote backend when a base URL is configured', async () => {
    let requestedUrl: string | undefined;
    const adapter = new WeKnoraAdapter({
      clock: new FixedClock('2026-11-23T00:00:00.000Z'),
      remote: {
        baseUrl: 'https://weknora.example',
        apiKey: 'secret',
        fetchImpl: async (url) => {
          requestedUrl = url;
          return { ok: false, status: 404, json: async () => ({}) };
        },
      },
    });

    const result = await adapter.searchWithEvidence('any', {
      shopId: 'shop-missing',
    });
    expect(result.status).toBe('unavailable');
    if (result.status !== 'unavailable') throw new Error('expected a gap');
    expect(result.gapReason).toBe('shop_wiki_not_indexed');
    expect(requestedUrl).toContain(
      '/api/v1/wiki/documents/shop-missing/active',
    );
  });
});

/** Mirrors the source view callers rebuild before each mutation attempt. */
function sourcesOf(document: ShopWikiDocument | undefined): WikiSource[] {
  if (document === undefined) return [];
  return document.slices.map((slice) => ({
    sourceType: slice.sourceType,
    sourceId: slice.sourceIds[0] ?? slice.sliceId,
    content: slice.content,
    ...(slice.dimensions.length === 0 ? {} : { dimensions: slice.dimensions }),
    ...(slice.capturedAt === undefined ? {} : { capturedAt: slice.capturedAt }),
  }));
}
