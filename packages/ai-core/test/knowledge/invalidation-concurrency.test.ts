import { describe, expect, it } from 'vitest';
import {
  InMemoryWikiVersionStore,
  LocalWeKnoraBackend,
  WeKnoraAdapter,
  buildShopWikiDocument,
  type WikiVersionStore,
} from '../../src/knowledge/index.js';

function invalidationCasCase(store: WikiVersionStore): void {
  it('rejects a write read before invalidation even when revision and content hash match', async () => {
    const adapter = new WeKnoraAdapter({ store });
    const before = await adapter.upsertShopWiki('race-shop', [
      { sourceType: 'blog', sourceId: '1', content: 'original' },
    ]);
    await adapter.invalidateByShopOrVoucher('race-shop');
    const candidate = buildShopWikiDocument({
      shopId: 'race-shop',
      revision: before.revision + 1,
      sources: [{ sourceType: 'blog', sourceId: '2', content: 'stale writer' }],
      createdAt: before.createdAt,
    });
    expect(
      (
        await store.compareAndSwap(candidate, {
          expectedRevision: before.revision,
          expectedDocVersionHash: before.docVersionHash,
        })
      ).status,
    ).toBe('conflict');
  });
}

describe('invalidation fencing', () => {
  invalidationCasCase(new InMemoryWikiVersionStore());
  it('rechecks voucher ordering after a CAS conflict while preserving the newest rules', async () => {
    const store = new InMemoryWikiVersionStore();
    const backend = new LocalWeKnoraBackend(store);
    const peer = new WeKnoraAdapter({ backend });
    await peer.upsertShopWiki('race-shop', [
      { sourceType: 'blog', sourceId: '1', content: 'original' },
    ]);
    let entered!: () => void;
    let release!: () => void;
    const captured = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hold = true;
    const older = new WeKnoraAdapter({
      backend: {
        getActive: (shopId) => backend.getActive(shopId),
        search: (query) => backend.search(query),
        invalidate: (shopId, reason, at) =>
          backend.invalidate(shopId, reason, at),
        async upsert(document, precondition) {
          if (hold) {
            hold = false;
            entered();
            await gate;
          }
          return backend.upsert(document, precondition);
        },
      },
    });
    const pending = older.mutateShopWiki(
      'race-shop',
      () => [
        { sourceType: 'voucher_rule', sourceId: '2', content: 'old rules' },
      ],
      { voucherOccurredAt: '2026-11-24T09:00:00.000Z' },
    );
    await captured;
    await peer.mutateShopWiki(
      'race-shop',
      () => [
        { sourceType: 'voucher_rule', sourceId: '2', content: 'new rules' },
      ],
      { voucherOccurredAt: '2026-11-24T10:00:00.000Z' },
    );
    release();
    await pending;
    expect((await store.getActive('race-shop'))?.content).toContain(
      'new rules',
    );
  });

  it('keeps evidence unavailable while an unrelated source is added after invalidation', async () => {
    const store = new InMemoryWikiVersionStore();
    const backend = new LocalWeKnoraBackend(store);
    const adapter = new WeKnoraAdapter({ backend });
    await adapter.upsertShopWiki('race-shop', [
      { sourceType: 'voucher_rule', sourceId: '1', content: 'old rules' },
    ]);
    await adapter.invalidateByShopOrVoucher('race-shop');
    await adapter.mutateShopWiki('race-shop', (active) => [
      ...active!.slices.map((s) => ({
        sourceType: s.sourceType,
        sourceId: s.sourceIds[0]!,
        content: s.content,
      })),
      { sourceType: 'blog', sourceId: '2', content: 'new blog' },
    ]);
    expect(
      await adapter.searchWithEvidence('old rules', { shopId: 'race-shop' }),
    ).toMatchObject({ status: 'unavailable', gapReason: 'wiki_invalidated' });
    expect((await store.getActive('race-shop'))?.sourceIds).toContainEqual({
      sourceType: 'blog',
      sourceId: '2',
    });
  });
});
