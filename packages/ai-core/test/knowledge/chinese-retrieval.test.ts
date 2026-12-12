import { describe, it, expect } from 'vitest';
import { WeKnoraAdapter } from '../../src/knowledge/index.js';
describe('shop evidence in Chinese', () => {
  it.each([
    ['这家店适合带小孩去吃饭吗', '店里备有儿童餐椅。'],
    ['带孩子方便吗', '空间宽敞，备有儿童餐椅。'],
    ['这家有车位吗', '停车场已满，建议坐地铁。'],
    ['可以停车吗？', '地库车位很少。'],
  ])('keeps the original source and version for %s', async (query, content) => {
    const adapter = new WeKnoraAdapter();
    const capturedAt = '2026-11-20T10:00:00.000Z';
    const doc = await adapter.upsertShopWiki('101', [
      { sourceType: 'comment', sourceId: '1', content, capturedAt },
      { sourceType: 'blog', sourceId: '3', content: '这家店的菜品味道好。' },
    ]);
    expect(
      await adapter.searchWithEvidence(query, { shopId: '101' }),
    ).toMatchObject({
      status: 'ok',
      docVersionHash: doc.docVersionHash,
      slices: [
        {
          sourceIds: ['1'],
          content,
          docVersionHash: doc.docVersionHash,
          capturedAt,
        },
      ],
    });
    expect(
      await adapter.searchWithEvidence('游泳池', { shopId: '101' }),
    ).toMatchObject({ gapReason: 'no_matching_evidence' });
  });
});
