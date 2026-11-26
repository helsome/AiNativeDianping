import { randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  buildShopWikiDocument,
  KnowledgeValidationError,
  PostgresWikiVersionStore,
  WeKnoraAdapter,
  type ShopWikiDocument,
  type WikiSource,
  type WikiWritePrecondition,
} from '../../src/knowledge/index.js';

const databaseUrl = process.env['AI_LEDGER_DATABASE_URL'];
const describeIf = databaseUrl === undefined ? describe.skip : describe;

const EMPTY_PRECONDITION: WikiWritePrecondition = {
  expectedRevision: null,
  expectedDocVersionHash: null,
};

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
];

const REINDEXED_SOURCES: readonly WikiSource[] = [
  {
    sourceType: 'blog',
    sourceId: 'blog-1',
    content: '环境很好，停车方便',
    dimensions: ['parking', 'ambience'],
  },
  {
    sourceType: 'blog',
    sourceId: 'blog-2',
    content: '新店开业，包间可以预约',
    dimensions: ['private_room'],
  },
  {
    sourceType: 'voucher_rule',
    sourceId: 'voucher-1',
    content: '满100减20',
    dimensions: ['voucher'],
  },
];

function buildDocument(
  shopId: string,
  revision: number,
  sources: readonly WikiSource[],
  createdAt: string,
): ShopWikiDocument {
  return buildShopWikiDocument({ shopId, revision, sources, createdAt });
}

describeIf('PostgresWikiVersionStore against real Postgres', () => {
  let pool: Pool | undefined;
  let secondPool: Pool | undefined;
  let store: PostgresWikiVersionStore;
  let secondStore: PostgresWikiVersionStore;
  const createdShops = new Set<string>();

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      throw new Error(
        'AI_LEDGER_DATABASE_URL is required for the Postgres integration test',
      );
    }
    pool = new Pool({ connectionString: databaseUrl });
    secondPool = new Pool({ connectionString: databaseUrl });
    store = new PostgresWikiVersionStore(pool);
    secondStore = new PostgresWikiVersionStore(secondPool);
    await store.initialize();
    await secondStore.initialize();
  });

  afterEach(async () => {
    if (pool === undefined) return;
    for (const shopId of createdShops) {
      await pool.query('DELETE FROM ai_wiki_heads WHERE shop_id = $1', [
        shopId,
      ]);
      await pool.query('DELETE FROM ai_wiki_versions WHERE shop_id = $1', [
        shopId,
      ]);
    }
    createdShops.clear();
  });

  afterAll(async () => {
    await pool?.end();
    await secondPool?.end();
  });

  function newShopId(): string {
    const shopId = `test-shop-${randomUUID()}`;
    createdShops.add(shopId);
    return shopId;
  }

  it('fences a pre-invalidation writer and preserves the gap during a UGC mutation across instances', async () => {
    const shopId = newShopId();
    const adapter = new WeKnoraAdapter({ store });
    const peer = new WeKnoraAdapter({ store: secondStore });
    const before = await adapter.upsertShopWiki(shopId, SOURCES);
    await peer.invalidateByShopOrVoucher(shopId);
    const candidate = buildDocument(
      shopId,
      before.revision + 1,
      REINDEXED_SOURCES,
      before.createdAt,
    );
    expect(
      (
        await store.compareAndSwap(candidate, {
          expectedRevision: before.revision,
          expectedDocVersionHash: before.docVersionHash,
        })
      ).status,
    ).toBe('conflict');
    await adapter.mutateShopWiki(shopId, () => REINDEXED_SOURCES);
    expect(await peer.searchWithEvidence('停车', { shopId })).toMatchObject({
      status: 'unavailable',
      gapReason: 'wiki_invalidated',
    });
  });

  it('persists the voucher ordering fence across instances and empty snapshots', async () => {
    const shopId = newShopId();
    const adapter = new WeKnoraAdapter({ store });
    const peer = new WeKnoraAdapter({ store: secondStore });
    await adapter.mutateShopWiki(shopId, () => [], {
      voucherOccurredAt: '2026-11-24T10:00:00.000Z',
    });
    await peer.invalidateByShopOrVoucher(shopId, {
      voucherOccurredAt: '2026-11-24T09:00:00.000Z',
    });
    await peer.mutateShopWiki(shopId, () => SOURCES, {
      voucherOccurredAt: '2026-11-24T09:00:00.000Z',
    });
    expect((await store.getActive(shopId))?.slices).toEqual([]);
    expect(await peer.searchWithEvidence('停车', { shopId })).toMatchObject({
      status: 'unavailable',
      gapReason: 'shop_wiki_not_indexed',
    });
  });

  it('commits exactly one first writer when two instances race an empty shop', async () => {
    const shopId = newShopId();
    const left = buildDocument(shopId, 1, SOURCES, '2026-11-24T00:00:00.000Z');
    const right = buildDocument(
      shopId,
      1,
      REINDEXED_SOURCES,
      '2026-11-24T00:00:01.000Z',
    );

    const [leftResult, rightResult] = await Promise.all([
      store.compareAndSwap(left, EMPTY_PRECONDITION),
      secondStore.compareAndSwap(right, EMPTY_PRECONDITION),
    ]);

    const leftWon = leftResult.status === 'committed';
    expect(leftWon !== (rightResult.status === 'committed')).toBe(true);
    const winner = leftWon ? leftResult : rightResult;
    const loser = leftWon ? rightResult : leftResult;
    if (winner.status !== 'committed' || loser.status !== 'conflict') {
      throw new Error('expected one commit and one conflict');
    }
    expect(loser.active).toEqual(winner.document);
    await expect(store.getActive(shopId)).resolves.toEqual(winner.document);
    await expect(secondStore.getActive(shopId)).resolves.toEqual(
      winner.document,
    );
    await expect(store.listByShop(shopId)).resolves.toEqual([winner.document]);
  });

  it('lets exactly one writer win a shared expected head', async () => {
    const shopId = newShopId();
    const first = buildDocument(shopId, 1, SOURCES, '2026-11-24T00:10:00.000Z');
    await expect(
      store.compareAndSwap(first, EMPTY_PRECONDITION),
    ).resolves.toEqual({ status: 'committed', document: first });
    const precondition: WikiWritePrecondition = {
      expectedRevision: first.revision,
      expectedDocVersionHash: first.docVersionHash,
    };
    const left = buildDocument(shopId, 2, SOURCES, '2026-11-24T00:11:00.000Z');
    const right = buildDocument(
      shopId,
      2,
      REINDEXED_SOURCES,
      '2026-11-24T00:11:01.000Z',
    );

    const [leftResult, rightResult] = await Promise.all([
      store.compareAndSwap(left, precondition),
      secondStore.compareAndSwap(right, precondition),
    ]);

    const leftWon = leftResult.status === 'committed';
    expect(leftWon !== (rightResult.status === 'committed')).toBe(true);
    const winner = leftWon ? leftResult : rightResult;
    const loser = leftWon ? rightResult : leftResult;
    if (winner.status !== 'committed' || loser.status !== 'conflict') {
      throw new Error('expected one commit and one conflict');
    }
    expect(loser.active).toEqual(winner.document);
    const history = await store.listByShop(shopId);
    expect(history.map((document) => document.revision)).toEqual([1, 2]);
    expect(history[0]).toMatchObject({
      id: first.id,
      invalidatedAt: winner.document.createdAt,
      invalidationReason: 'superseded',
    });
    expect(history[1]).toEqual(winner.document);
  });

  it('keeps an invalidated head, reports a gap, and reindexes over history', async () => {
    const shopId = newShopId();
    const clock = { now: () => new Date('2026-11-24T02:00:00.000Z') };
    const adapter = new WeKnoraAdapter({ store, clock });

    const first = await adapter.upsertShopWiki(shopId, SOURCES);
    expect(first.revision).toBe(1);
    const invalidation = await adapter.invalidateByShopOrVoucher(shopId, {
      reason: 'voucher_rule_changed:voucher-1',
    });

    const active = await store.getActive(shopId);
    expect(active).toMatchObject({
      id: first.id,
      revision: 1,
      docVersionHash: first.docVersionHash,
      invalidatedAt: invalidation.invalidatedAt,
      invalidationReason: 'voucher_rule_changed:voucher-1',
    });
    await expect(
      adapter.searchWithEvidence('停车', { shopId }),
    ).resolves.toMatchObject({
      status: 'unavailable',
      gapReason: 'wiki_invalidated',
    });

    const second = await adapter.upsertShopWiki(shopId, REINDEXED_SOURCES);
    expect(second.revision).toBe(2);
    await expect(store.getActive(shopId)).resolves.toEqual(second);
    await expect(
      adapter.searchWithEvidence('停车', { shopId }),
    ).resolves.toMatchObject({
      status: 'ok',
      docVersionHash: second.docVersionHash,
    });

    const history = await store.listByShop(shopId);
    expect(history).toHaveLength(2);
    const superseded = history.find((document) => document.id === first.id);
    expect(superseded).toMatchObject({
      invalidatedAt: invalidation.invalidatedAt,
      invalidationReason: 'voucher_rule_changed:voucher-1',
    });
    await expect(store.getById(first.id)).resolves.toMatchObject({
      invalidatedAt: invalidation.invalidatedAt,
      invalidationReason: 'voucher_rule_changed:voucher-1',
    });
  });

  it('reloads head, history and invalidation from a fresh instance', async () => {
    const shopId = newShopId();
    const first = buildDocument(shopId, 1, SOURCES, '2026-11-24T03:00:00.000Z');
    const second = buildDocument(
      shopId,
      2,
      REINDEXED_SOURCES,
      '2026-11-24T03:05:00.000Z',
    );
    await store.compareAndSwap(first, EMPTY_PRECONDITION);
    await store.compareAndSwap(second, {
      expectedRevision: first.revision,
      expectedDocVersionHash: first.docVersionHash,
    });

    const reopenPool = secondPool;
    if (reopenPool === undefined) {
      throw new Error('second pool is not initialized');
    }
    const reopened = new PostgresWikiVersionStore(reopenPool);
    await reopened.initialize();
    await expect(reopened.getActive(shopId)).resolves.toEqual(second);
    await expect(reopened.getById(first.id)).resolves.toMatchObject({
      id: first.id,
      invalidatedAt: second.createdAt,
      invalidationReason: 'superseded',
    });
    const history = await reopened.listByShop(shopId);
    expect(history.map((document) => document.id)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it('rejects stale and partial preconditions with the actual active document', async () => {
    const shopId = newShopId();
    const first = buildDocument(shopId, 1, SOURCES, '2026-11-24T04:00:00.000Z');
    await store.compareAndSwap(first, EMPTY_PRECONDITION);
    const staleHash = buildDocument(
      shopId,
      2,
      REINDEXED_SOURCES,
      '2026-11-24T04:01:00.000Z',
    );
    const missingHead = buildDocument(
      shopId,
      2,
      REINDEXED_SOURCES,
      '2026-11-24T04:02:00.000Z',
    );
    const partialNull = buildDocument(
      shopId,
      2,
      REINDEXED_SOURCES,
      '2026-11-24T04:03:00.000Z',
    );

    await expect(
      store.compareAndSwap(staleHash, {
        expectedRevision: first.revision,
        expectedDocVersionHash: 'f'.repeat(64),
      }),
    ).resolves.toEqual({ status: 'conflict', active: first });
    await expect(
      store.compareAndSwap(missingHead, EMPTY_PRECONDITION),
    ).resolves.toEqual({ status: 'conflict', active: first });
    await expect(
      store.compareAndSwap(partialNull, {
        expectedRevision: null,
        expectedDocVersionHash: first.docVersionHash,
      }),
    ).resolves.toEqual({ status: 'conflict', active: first });
    await expect(store.getActive(shopId)).resolves.toEqual(first);
  });

  it('returns unchanged for an identical canonical document', async () => {
    const shopId = newShopId();
    const first = buildDocument(shopId, 1, SOURCES, '2026-11-24T05:00:00.000Z');
    await store.compareAndSwap(first, EMPTY_PRECONDITION);

    await expect(
      store.compareAndSwap(
        { ...first },
        {
          expectedRevision: first.revision,
          expectedDocVersionHash: first.docVersionHash,
        },
      ),
    ).resolves.toEqual({ status: 'unchanged', document: first });
    await expect(store.listByShop(shopId)).resolves.toEqual([first]);
  });

  it('rejects a different document at the active revision', async () => {
    const shopId = newShopId();
    const first = buildDocument(shopId, 1, SOURCES, '2026-11-24T06:00:00.000Z');
    await store.compareAndSwap(first, EMPTY_PRECONDITION);
    const different = buildDocument(
      shopId,
      1,
      REINDEXED_SOURCES,
      '2026-11-24T06:01:00.000Z',
    );

    await expect(
      store.compareAndSwap(different, {
        expectedRevision: first.revision,
        expectedDocVersionHash: first.docVersionHash,
      }),
    ).resolves.toEqual({ status: 'conflict', active: first });
  });

  it('refuses an id owned by another shop and rolls back the pending supersede', async () => {
    const shopA = newShopId();
    const shopB = newShopId();
    const owner = buildDocument(shopB, 1, SOURCES, '2026-11-24T07:00:00.000Z');
    const active = buildDocument(shopA, 1, SOURCES, '2026-11-24T07:01:00.000Z');
    await store.compareAndSwap(owner, EMPTY_PRECONDITION);
    await store.compareAndSwap(active, EMPTY_PRECONDITION);

    const colliding: ShopWikiDocument = {
      ...buildDocument(shopA, 2, REINDEXED_SOURCES, '2026-11-24T07:02:00.000Z'),
      id: owner.id,
    };
    await expect(
      store.compareAndSwap(colliding, {
        expectedRevision: active.revision,
        expectedDocVersionHash: active.docVersionHash,
      }),
    ).rejects.toBeInstanceOf(KnowledgeValidationError);

    await expect(store.getActive(shopA)).resolves.toEqual(active);
    await expect(store.getById(active.id)).resolves.toEqual(active);
    await expect(store.listByShop(shopA)).resolves.toEqual([active]);
    await expect(store.getById(owner.id)).resolves.toEqual(owner);
    await expect(secondStore.getActive(shopB)).resolves.toEqual(owner);
  });
});
