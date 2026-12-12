import { describe, expect, it } from 'vitest';
import {
  InMemoryWikiVersionStore,
  JavaBridgeClient,
  WeKnoraAdapter,
} from '@dianping/ai-core';
import { bootstrapLocalShopKnowledge } from '../src/local-shop-knowledge.js';

const stamp = '2026-11-20T10:00:00';
const blog = {
  id: '12',
  shopId: '101',
  userId: '52',
  title: '亲子午餐',
  content: '店内备有儿童餐椅。',
  images: '',
  createTime: stamp,
  updateTime: stamp,
};
const comment = {
  id: '90',
  blogId: '12',
  userId: '17',
  parentId: '0',
  content: '地下有车位',
  status: 0,
  createTime: stamp,
  updateTime: stamp,
};

function fixture(onComments?: () => Promise<void>) {
  const paths: string[] = [];
  const store = new InMemoryWikiVersionStore();
  const adapter = new WeKnoraAdapter({ store });
  const bridge = new JavaBridgeClient({
    baseUrl: 'http://java.invalid',
    secret: 'x'.repeat(32),
    fetchImpl: async (input, init) => {
      expect(init?.method).toBe('GET');
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
      const url = new URL(String(input));
      paths.push(url.pathname);
      const ok = (data: unknown[]) => Response.json({ success: true, data });
      if (url.pathname === '/blog/hot')
        return ok([
          blog,
          blog,
          { ...blog, id: '13', shopId: '102', content: '宽敞', title: '环境' },
        ]);
      if (url.pathname === '/blog-comments/of/blog/12') {
        await onComments?.();
        return ok([
          comment,
          { ...comment, id: '91', blogId: '13', content: '串店' },
          { ...comment, id: '92', status: 1, content: '已隐藏' },
        ]);
      }
      if (url.pathname === '/blog-comments/of/blog/13') return ok([]);
      throw new Error('Unexpected read');
    },
  });
  return {
    store,
    adapter,
    paths,
    boot: () =>
      bootstrapLocalShopKnowledge({
        bridge,
        adapter,
        reader: store,
        clock: () => new Date('2026-12-01T00:00:00Z'),
      }),
  };
}

describe('local shop knowledge bootstrap', () => {
  it('indexes public UGC per shop, skips hidden and mismatched comments, and avoids a refresh on restart', async () => {
    const { store, adapter, paths, boot } = fixture();
    await boot();
    const head = await store.getActive('101');
    expect(head?.sourceIds).toHaveLength(2);
    expect(
      await adapter.searchWithEvidence('停车', { shopId: '101' }),
    ).toMatchObject({
      status: 'ok',
      docVersionHash: head?.docVersionHash,
      slices: [
        {
          sourceType: 'comment',
          sourceIds: ['90'],
          docVersionHash: head?.docVersionHash,
        },
      ],
    });
    expect(
      await adapter.searchWithEvidence('停车', { shopId: '102' }),
    ).toMatchObject({ status: 'unavailable' });
    expect(
      await adapter.searchWithEvidence('停车', { shopId: '103' }),
    ).toMatchObject({ gapReason: 'shop_wiki_not_indexed' });
    await boot();
    expect(await store.listByShop('101')).toHaveLength(1);
    expect(paths.filter((p) => p === '/blog-comments/of/blog/12')).toHaveLength(
      1,
    );
  });

  it('keeps a concurrent UGC update and never revives an invalidated document', async () => {
    const { store, adapter, boot } = fixture(async () => {
      await adapter.upsertShopWiki('101', [
        { sourceType: 'blog', sourceId: '12', content: '并发更新' },
      ]);
    });
    await adapter.upsertShopWiki('102', [
      { sourceType: 'blog', sourceId: '13', content: '过期文档' },
    ]);
    await adapter.invalidateByShopOrVoucher('102', { reason: 'changed' });
    await boot();
    const current = await store.getActive('101');
    expect(current?.slices.find((s) => s.sourceType === 'blog')?.content).toBe(
      '并发更新',
    );
    expect((await store.getActive('102'))?.invalidatedAt).toBeDefined();
  });

  it('preserves voucher evidence and its ordering fence when adding UGC', async () => {
    const { store, adapter, boot } = fixture();
    const voucherOccurredAt = '2026-11-30T00:00:00.000Z';
    await adapter.mutateShopWiki(
      '101',
      () => [
        { sourceType: 'voucher_rule', sourceId: '4', content: '每桌一张' },
      ],
      { voucherOccurredAt },
    );
    await boot();
    expect(await store.getActive('101')).toMatchObject({
      voucherOccurredAt,
      sourceBlogIds: ['12'],
    });
    expect(
      await adapter.searchWithEvidence('每桌', {
        shopId: '101',
        sourceTypes: ['voucher_rule'],
      }),
    ).toMatchObject({ status: 'ok' });
  });
});
