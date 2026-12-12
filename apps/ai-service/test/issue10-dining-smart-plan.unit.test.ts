import type { Voucher } from '@dianping/contracts';
import { describe, expect, it } from 'vitest';

import { parseDiningInput } from '../src/scenes/dining-smart-plan/parse.js';
import { quoteVoucher } from '../src/scenes/dining-smart-plan/tool.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');

function voucher(overrides: Partial<Voucher> = {}): Voucher {
  return {
    id: '11',
    shopId: '2',
    title: '80 元代 100 元',
    subTitle: null,
    rules: '每人限购一张',
    payValue: 8_000,
    actualValue: 10_000,
    type: 0,
    status: 1,
    stock: null,
    beginTime: null,
    endTime: null,
    createTime: null,
    updateTime: null,
    ...overrides,
  };
}

describe('issue10 dining smart plan constraint parsing', () => {
  it('parses party, area, budget, parking, marketing avoidance and a first-person allergy', () => {
    const parsed = parseDiningInput(
      '我海鲜过敏，周五晚7点在陆家嘴，4个人聚餐，人均150以内，要好停车，避开网红营销店。',
    );

    expect(parsed.constraints).toMatchObject({
      partySize: 4,
      area: '陆家嘴',
      whenText: '周五晚7点',
      budgetPerPersonCents: 15_000,
      parkingRequired: true,
      avoidMarketingHype: true,
    });
    expect(parsed.constraints.dietary).toEqual([
      {
        kind: 'allergy',
        term: '海鲜',
        source: 'user',
        verification: 'explicit_user',
      },
    ]);
    expect(parsed.constraints.requestedDimensions).toEqual(
      expect.arrayContaining(['allergy', 'parking', 'marketing']),
    );
    expect(parsed.explicitSelfStatements).toEqual([
      {
        kind: 'allergy',
        term: '海鲜',
        factKey: 'dining.allergy.海鲜',
        content: '用户对海鲜过敏',
        tags: ['allergy'],
      },
    ]);
  });

  it('keeps a companion allergy as a safety constraint but never stages it as the user memory', () => {
    const parsed = parseDiningInput(
      '4个人在静安寺聚餐，人均200，1个海鲜过敏的朋友，最好不辣。',
    );

    expect(parsed.constraints.partySize).toBe(4);
    expect(parsed.constraints.area).toBe('静安寺');
    expect(parsed.constraints.dietary).toContainEqual({
      kind: 'allergy',
      term: '海鲜',
      source: 'companion',
      verification: 'explicit_companion',
    });
    expect(parsed.explicitSelfStatements).toEqual([]);
  });

  it('does not turn an allergen mention into a cuisine search keyword', () => {
    const allergy = parseDiningInput(
      '4个人吃饭，人均120，我海鲜过敏，想吃点清淡的。',
    );
    expect(allergy.constraints.cuisineKeyword).toBeNull();

    const craving = parseDiningInput('4个人吃饭，人均120，想吃海鲜。');
    expect(craving.constraints.cuisineKeyword).toBe('海鲜');
    expect(craving.constraints.dietary).toEqual([]);
  });

  it('does not stage an allergy that belongs to a companion named next to the user', () => {
    const parsed = parseDiningInput('4个人吃饭，我朋友海鲜过敏。');
    expect(parsed.constraints.dietary).toContainEqual({
      kind: 'allergy',
      term: '海鲜',
      source: 'companion',
      verification: 'explicit_companion',
    });
    expect(parsed.explicitSelfStatements).toEqual([]);
  });

  it('stages a first-person taboo but not a third-person taboo', () => {
    const own = parseDiningInput('4个人吃饭，人均120，我不吃辣。');
    expect(own.explicitSelfStatements).toEqual([
      {
        kind: 'dietary_taboo',
        term: '辣',
        factKey: 'dining.taboo.辣',
        content: '用户不吃辣',
        tags: ['dietary_taboo'],
      },
    ]);

    const other = parseDiningInput('4个人吃饭，人均120，有个同事不吃辣。');
    expect(other.constraints.dietary).toContainEqual({
      kind: 'dietary_taboo',
      term: '辣',
      source: 'companion',
      verification: 'explicit_companion',
    });
    expect(other.explicitSelfStatements).toEqual([]);
  });
});

describe('issue10 voucher integer-cent arithmetic', () => {
  it('computes an applicable voucher exactly in cents', () => {
    const quote = quoteVoucher(voucher(), 12_000, NOW, '2');

    expect(quote).toMatchObject({
      voucherId: '11',
      shopId: '2',
      payValueCents: 8_000,
      faceValueCents: 10_000,
      applicability: 'applicable',
      applicabilityReason: null,
      finalPerPersonCents: 10_000,
      savingsPerPersonCents: 2_000,
      rulesTextPresent: true,
      ruleVerification: 'structured_fields_only',
    });
  });

  it('uses the Java seed voucher amounts as cents without converting them again', () => {
    const quote = quoteVoucher(
      voucher({
        id: '202',
        shopId: '101',
        title: '限时秒杀50元券',
        rules: '每人限购一张；不可兑换现金',
        payValue: 2990,
        actualValue: 5000,
        type: 1,
        stock: 4,
      }),
      9600,
      NOW,
      '101',
    );
    expect(quote).toMatchObject({
      payValueCents: 2990,
      faceValueCents: 5000,
      applicability: 'applicable',
      finalPerPersonCents: 7590,
      savingsPerPersonCents: 2010,
    });
  });

  it('refuses a face value that does not cover the per-person average', () => {
    const quote = quoteVoucher(voucher(), 8_000, NOW, '2');

    expect(quote).toMatchObject({
      applicability: 'not_applicable',
      applicabilityReason: 'face_value_below_average',
      finalPerPersonCents: null,
      savingsPerPersonCents: null,
    });
  });

  it('does not apply a table-limited coupon once per person', () => {
    const quote = quoteVoucher(
      voucher({ rules: '每桌限用一张；不可兑换现金' }),
      12_000,
      NOW,
      '2',
    );
    expect(quote).toMatchObject({
      applicability: 'not_applicable',
      applicabilityReason: 'table_limit_requires_verification',
      finalPerPersonCents: null,
      savingsPerPersonCents: null,
    });
  });

  it('refuses a zero-discount voucher', () => {
    const quote = quoteVoucher(
      voucher({ payValue: 10_000, actualValue: 10_000 }),
      12_000,
      NOW,
      '2',
    );

    expect(quote.applicabilityReason).toBe('no_discount');
  });

  it('refuses an out-of-stock seckill voucher', () => {
    const quote = quoteVoucher(
      voucher({ type: 1, stock: 0 }),
      12_000,
      NOW,
      '2',
    );

    expect(quote.applicabilityReason).toBe('out_of_stock');
  });

  it('refuses a seckill voucher outside its time window', () => {
    const quote = quoteVoucher(
      voucher({
        type: 1,
        stock: 5,
        beginTime: '2027-01-01T00:00:00',
        endTime: '2027-01-02T00:00:00',
      }),
      12_000,
      NOW,
      '2',
    );

    expect(quote.applicabilityReason).toBe('outside_window');
  });

  it('refuses an unparseable seckill window instead of guessing it is valid', () => {
    const quote = quoteVoucher(
      voucher({ type: 1, stock: 5, beginTime: 'not-a-date' }),
      12_000,
      NOW,
      '2',
    );

    expect(quote.applicabilityReason).toBe('window_unknown');
  });
});

describe('group dining semantics', () => {
  it('separates time, party size and price from the request to find a nearby place', () => {
    const { constraints } = parseDiningInput('今晚四个人聚餐，人均 100，附近找家店，顺便帮我看看怎么买券最划算。');
    expect(constraints).toMatchObject({
      whenText: '今晚', partySize: 4, area: null, budgetPerPersonCents: 10_000,
    });
  });

  it.each([
    ['周六晚上四个人聚餐，总预算400元，想吃火锅', 4, 10_000],
    ['我和两个朋友去吃饭，一共预算三百五十元', 3, 11_666],
    ['十二位，预算一千二百元', 12, 10_000],
    ['两个人，人均一百五十元，想吃日料', 2, 15_000],
    ['三个人，每人预算 90 块', 3, 9_000],
    ['两个人人均一百在静安寺吃饭', 2, 10_000],
    ['3个朋友聚餐，预算300元', 3, 10_000],
    ['周六四个人，预算三百六十元', 4, 9_000],
    ['4个人聚餐，总预算400，人均80', 4, 8_000],
  ] as const)('keeps the units for %s', (input, partySize, budgetPerPersonCents) => {
    expect(parseDiningInput(input).constraints).toMatchObject({ partySize, budgetPerPersonCents });
  });

  it('retains a total spending limit across party size changes, until explicitly replaced', () => {
    const initial = parseDiningInput('总预算400，想吃火锅').constraints;
    expect(initial).toMatchObject({ totalBudgetCents: 40_000, budgetPerPersonCents: null });
    const change = parseDiningInput('五个人', { totalBudgetCents: 40_000, partySize: 2 });
    expect(change.constraints.budgetPerPersonCents).toBe(8000);
    const revised = parseDiningInput('改成人均100', { totalBudgetCents: 40_000, partySize: 5 });
    expect(revised.constraints.budgetPerPersonCents).toBe(10_000);
    expect(revised.constraints.totalBudgetCents).toBeUndefined();
  });

  it('does not carry a rejected cuisine into a later search', () => {
    expect(parseDiningInput('不要火锅了', { cuisineKeyword: '火锅' }).constraints.cuisineKeyword).toBeNull();
    expect(parseDiningInput('不想吃火锅，附近找家烧烤').constraints)
      .toMatchObject({ cuisineKeyword: '烧烤', area: null });
  });

  it.each(['一桌只可使用1张', '每桌最多用一张', '每单仅可使用1张', '同一桌不可叠加', '每次消费只可用1张'])(
    'does not multiply a shared voucher by party size for %s',
    (rules) => {
      expect(quoteVoucher(voucher({ rules }), 12_000, NOW).applicabilityReason)
        .toBe('table_limit_requires_verification');
    },
  );
});

it('does not distribute two remaining vouchers across four diners', () => {
  const quote = quoteVoucher(voucher({ type: 1, stock: 2 }), 12_000, NOW, '2', 4);
  expect(quote.applicability).toBe('not_applicable');
});

it('preserves negated preferences when a later turn only changes party size', () => {
  const parsed = parseDiningInput('不要火锅了', { cuisineKeyword: '火锅' });
  expect(parsed.constraints).toMatchObject({ excludedCuisines: ['火锅'] });
  const updated = parseDiningInput('改成四个人', { excludedCuisines: ['火锅'] });
  expect(updated.constraints).toMatchObject({ excludedCuisines: ['火锅'] });
  const reverted = parseDiningInput('还是想吃火锅', { excludedCuisines: ['火锅'] });
  expect(reverted.constraints).toMatchObject({ cuisineKeyword: '火锅' });
  expect(reverted.constraints).not.toHaveProperty('excludedCuisines');
});
