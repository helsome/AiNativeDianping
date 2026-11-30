import {
  parseReviewRequest,
  reviewContextToolInputSchema,
} from '../src/scenes/ugc-review-copilot/index.js';
import { createAiServiceApp } from '../src/app.js';
import {
  calculateMenu,
  availableCoupons,
  memoryDietary,
  menuRequestSchema,
} from '../src/scenes/menu-order-copilot/menu.js';
import {
  createServiceFixture,
  identityHeaders,
  TEST_USER_ID,
} from './fixtures.js';
import { describe, expect, it } from 'vitest';

const attachment = { url: '/blogs/example/menu.png', mimeType: 'image/png' };

describe('Wave 7 image inputs and menu arithmetic', () => {
  it('returns structured 400 for attachment count, MIME and destinations at the HTTP entry point', async () => {
    const { deps } = createServiceFixture();
    const app = createAiServiceApp(deps);
    for (const imageAttachments of [
      Array(5).fill(attachment),
      [{ ...attachment, mimeType: 'text/html' }],
      [{ ...attachment, url: 'http://127.0.0.1:8081/internal' }],
      [{ ...attachment, url: 'http://169.254.169.254/' }],
    ]) {
      const response = await app.request('/api/v1/ai/runs', {
        method: 'POST',
        headers: { ...identityHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          sceneId: 'test.fast',
          userId: TEST_USER_ID,
          input: '看图',
          metadata: { imageAttachments },
        }),
      });
      expect(response.status).toBe(400);
      expect(response.headers.get('x-run-id')).toBeNull();
      expect(await response.json()).toMatchObject({
        error: { code: 'image_attachment_invalid' },
      });
    }
  });

  it('keeps legacy review images for publication while capping vision input', () => {
    const images = Array.from(
      { length: 9 },
      (_value, index) => `/blogs/1/2/photo-${index}.png`,
    );
    const withText = reviewContextToolInputSchema.parse(
      parseReviewRequest('看图写探店', {
        shopId: '101',
        fragments: { dishes: ['豆腐', '青菜'] },
        images,
      }),
    );
    expect(withText.images).toEqual(images);
    expect(withText.imageAttachments).toBeUndefined();
    const photoOnly = reviewContextToolInputSchema.parse(
      parseReviewRequest('看图写探店', { shopId: '101', images }),
    );
    expect(photoOnly.images).toEqual(images);
    expect(photoOnly.imageAttachments?.map(({ url }) => url)).toEqual(
      images.slice(0, 4),
    );
  });

  it('minimizes the payable total using verified voucher arithmetic and excludes unknown or conflicting items', () => {
    const request = menuRequestSchema.parse({
      shopId: '101',
      partySize: 2,
      budgetCents: 12_000,
      imageAttachments: [attachment],
    });
    const recognizedItems = [
      {
        name: '菌菇豆腐',
        priceCents: 6000,
        printedIngredients: ['豆腐', '香菇'],
      },
      { name: '海鲜虾盘', priceCents: 3000, printedIngredients: ['虾'] },
      {
        name: '辣椒鸡丁',
        priceCents: 4400,
        printedIngredients: ['辣椒', '鸡肉'],
      },
      { name: '当日小菜', priceCents: 2000, printedIngredients: null },
      { name: '青菜', priceCents: null, printedIngredients: ['蔬菜'] },
    ];
    const coupons = availableCoupons([
      {
        id: '201',
        type: 0,
        status: 1,
        title: '测试券',
        payValue: 7_000,
        actualValue: 10_000,
        rules: '每桌限用一张；消费满120元减30元',
      },
      {
        id: '202',
        type: 0,
        status: 1,
        title: '仅周末',
        payValue: 2_000,
        actualValue: 10_000,
        rules: '仅周日可用',
      },
    ]);
    expect(coupons).toHaveLength(1);
    const memory = memoryDietary([
      {
        id: '1',
        content: '我海鲜过敏',
        factKey: 'allergy:海鲜',
        tags: ['allergy'],
        score: 1,
        observedAt: '2026-11-30T00:00:00Z',
      },
    ]);
    expect(memory).toEqual({ terms: ['海鲜'], unresolved: false });
    const result = calculateMenu({
      request,
      recognizedItems,
      coupons,
      dietaryTerms: [...memory.terms, '辣'],
      dietaryContextUnavailable: false,
    });
    expect(result.estimate).toMatchObject({
      portions: [{ name: '菌菇豆腐', quantity: 2 }],
      subtotalCents: 12_000,
      estimatedPayableCents: 9_000,
      coupon: {
        voucherId: '201',
        minimumSpendCents: 12_000,
        savingsCents: 3_000,
      },
    });
    expect(result.excludedItems).toEqual([
      { name: '海鲜虾盘', reason: 'dietary_conflict' },
      { name: '辣椒鸡丁', reason: 'dietary_conflict' },
      { name: '当日小菜', reason: 'missing_ingredients' },
      { name: '青菜', reason: 'unreadable_price' },
    ]);
    expect(result.evidenceGaps.some((gap) => gap.includes('当日小菜'))).toBe(
      true,
    );
  });
});
