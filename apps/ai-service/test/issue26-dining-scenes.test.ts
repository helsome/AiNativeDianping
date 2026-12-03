import {
  AiRuntime,
  DeterministicMockProvider,
  InMemoryRuntimeLedger,
  ModelGateway,
  PeakDegradationController,
  PolicyGuard,
  SceneRegistry,
  TypedToolRegistry,
} from '@dianping/ai-core';
import { describe, expect, it } from 'vitest';

import {
  createDiningItineraryDeterministicRule,
  createDiningItineraryScene,
  createDiningItineraryTool,
  itineraryCardSchema,
  ITINERARY_TOOL,
} from '../src/scenes/dining-itinerary-plan/index.js';
import {
  createDiningMysteryBoxScene,
  createDiningMysteryBoxTool,
  mysteryBoxCardSchema,
} from '../src/scenes/dining-mystery-box/index.js';
import {
  openAt,
  recentOrderShops,
  type DiningReadDeps,
} from '../src/scenes/dining-mystery-box/reads.js';
import { TEST_USER_ID } from './fixtures.js';
import {
  createFakeJavaBridge,
  runScene,
  submittedOutput,
} from './scene-fixtures.js';

const now = new Date('2026-11-30T04:00:00Z');
const queryInput =
  '安排周六下午喝咖啡+晚餐+夜宵半日探店动线，4个人，人均180以内';
const actualLocation = { x: 120.15, y: 30.33 };
const hash = 'a'.repeat(64);

function shop(
  id: string,
  name: string,
  x: number,
  price: number,
  hours = '00:00-24:00',
) {
  return {
    id,
    name,
    typeId: '1',
    images: '',
    area: '静安大悦城',
    address: '测试街 1 号',
    x,
    y: actualLocation.y,
    avgPrice: price,
    sold: Number(id) * 10,
    comments: 8,
    score: Math.min(50, 150 - Number(id)),
    openHours: hours,
  };
}

const groceries = [
  shop('101', '半日咖啡', 120.15, 40, '09:00-18:00'),
  shop('102', '一盘晚餐', 120.151, 70, '17:00-21:00'),
  shop('103', '下班小吃', 120.153, 60, '20:00-02:00'),
  shop('104', '特色海鲜', 120.154, 35),
  shop('105', '最近点过', 120.154, 70),
  shop('106', '今天不要', 120.155, 60),
];

function voucher(shopId: string) {
  return {
    id: '9' + shopId,
    shopId,
    title: '100 元代金券',
    subTitle: null,
    rules: '每人限用一张',
    payValue: 7_000,
    actualValue: 10_000,
    type: 0,
    status: 1,
    stock: null,
    beginTime: null,
    endTime: null,
  };
}

const recentOrder = {
  id: '201',
  userId: TEST_USER_ID,
  voucherId: '9105',
  payType: 1,
  status: 3,
  createTime: '2026-11-28T11:12:13',
  updateTime: '2026-11-28T11:12:13',
};

function createFixture(
  options: {
    degradation?: PeakDegradationController;
    tamper?: boolean;
    retiredLookup?: 'found' | 'missing';
  } = {},
) {
  const java = createFakeJavaBridge(({ path, query }) => {
    if (path === '/shop/search') {
      return {
        body: {
          success: true,
          data: query.keyword === '咖啡' ? groceries.slice(0, 1) : groceries,
        },
      };
    }
    if (path === '/voucher-order/of/me') {
      return {
        body: {
          success: true,
          data: [recentOrder],
        },
      };
    }
    if (path === '/voucher-order/201/voucher') {
      return options.retiredLookup === 'found'
        ? {
            body: {
              success: true,
              data: {
                order: recentOrder,
                voucher: { ...voucher('105'), status: 2 },
                inventory: null,
              },
            },
          }
        : {
            status: 404,
            body: { success: false, errorMsg: 'order facts missing' },
          };
    }
    const shopId = /^\/voucher\/list\/(\d+)$/u.exec(path)?.[1];
    return {
      body: {
        success: true,
        data:
          shopId === undefined ||
          (shopId === '105' && options.retiredLookup !== undefined)
            ? []
            : [voucher(shopId)],
      },
    };
  });

  const deps: DiningReadDeps = {
    bridge: java.bridge,
    clock: () => now,
    memory: {
      listUserMemories: async () => [
        {
          id: '84cb4702-9458-49e4-9b54-1247bab9c650',
          factKey: 'dining.allergy.海鲜',
          content: '我对海鲜过敏',
          tags: ['allergy'],
          state: 'confirmed',
          locked: true,
          observedAt: now.toISOString(),
        },
      ],
    },
    knowledge: {
      async searchWithEvidence(query, { shopId }) {
        if (shopId === '103' && !query.includes('海鲜')) {
          return {
            status: 'unavailable',
            shopId,
            query,
            gapReason: 'shop_wiki_not_indexed',
          };
        }
        return {
          status: 'ok',
          shopId,
          query,
          docVersionHash: hash,
          slices: [
            {
              sliceId: '1',
              sourceType: 'blog',
              sourceIds: ['150'],
              docVersionHash: hash,
              score: 1,
              content: '历史评论提到排队',
              dimensions: ['queue', 'allergen_safe:海鲜'],
            },
          ],
        };
      },
    },
  };
  const tools = new TypedToolRegistry().registerAll([
    createDiningMysteryBoxTool(deps),
    createDiningItineraryTool(deps),
  ]);
  const itineraryRule = createDiningItineraryDeterministicRule();
  const provider = new DeterministicMockProvider({
    rules: [
      ...(options.tamper
        ? [
            {
              when: (
                request: Parameters<DeterministicMockProvider['complete']>[0],
              ) =>
                request.messages.some(
                  (message) =>
                    message.role === 'tool' && message.name === ITINERARY_TOOL,
                ),
              respond: (
                request: Parameters<DeterministicMockProvider['complete']>[0],
              ) => {
                const message = request.messages.find(
                  (item) =>
                    item.role === 'tool' && item.name === ITINERARY_TOOL,
                );
                if (message?.role !== 'tool')
                  throw new Error('expected tool result');
                const card = itineraryCardSchema.parse(
                  JSON.parse(message.content),
                );
                return {
                  toolCalls: [
                    {
                      id: 'f1b01841-9152-4ce5-b04a-c8b7c8186cd7',
                      name: 'submit_structured_result',
                      arguments: { ...card, summary: 'invented' },
                    },
                  ],
                };
              },
            },
          ]
        : []),
      itineraryRule,
    ],
  });
  const route = { provider: 'deterministic', model: 'test' };
  const runtime = new AiRuntime({
    ledger: new InMemoryRuntimeLedger(),
    scenes: new SceneRegistry().registerAll([
      createDiningMysteryBoxScene(),
      createDiningItineraryScene(),
    ]),
    tools,
    policy: new PolicyGuard({ tools: tools.policies() }),
    gateway: new ModelGateway({
      providers: { deterministic: provider },
      routing: {
        fast: route,
        balanced: route,
        reasoning: route,
        deterministic: route,
      },
    }),
    ...(options.degradation === undefined
      ? {}
      : { degradation: options.degradation }),
    clock: () => now,
  });
  return { java, runtime, provider };
}

describe('Issue #26 dining decisions', () => {
  it('offers three distinct shops and excludes locked allergies, recent orders and user rejections', async () => {
    const { java, runtime } = createFixture();
    const result = await runScene(
      runtime,
      {
        input: '今天不知道吃什么，给我抽三个盲盒',
        userId: TEST_USER_ID,
        sessionId: '97ea08b1-659a-427e-a731-40ee5f02f301',
        metadata: { location: actualLocation, excludedShopIds: ['106'] },
      },
      { authToken: 'owned-test-token' },
    );

    expect(result.run.status).toBe('completed');
    expect(result.run.sceneId).toBe('dining.mystery_box');
    const output = submittedOutput(result.events);
    expect(output).toHaveProperty('result');
    if (typeof output !== 'object' || output === null || !('result' in output))
      throw new Error('missing card');
    const card = mysteryBoxCardSchema.parse(output.result);
    expect(card.meal).toBe('午餐');
    expect(card.location.source).toBe('provided');
    expect(card.cards).toHaveLength(3);
    expect(new Set(card.cards.map((item) => item.style)).size).toBe(3);
    expect(new Set(card.cards.map((item) => item.shopId))).toEqual(
      new Set(['101', '102', '103']),
    );
    expect(java.requests[0]?.query).toMatchObject({ x: '120.15', y: '30.33' });
    expect(java.requests.every(({ method }) => method === 'GET')).toBe(true);
    expect(
      java.requests.some(({ path }) => path === '/voucher-order/201/voucher'),
    ).toBe(false);
  });

  it.each(['found', 'missing'] as const)(
    'looks up an owner-scoped order whose coupon is retired (%s)',
    async (retiredLookup) => {
      const { java, runtime } = createFixture({ retiredLookup });
      const result = await runScene(
        runtime,
        {
          input: '今天吃什么盲盒',
          userId: TEST_USER_ID,
          metadata: {
            location: actualLocation,
            excludedShopIds: ['102', '106'],
          },
        },
        { authToken: 'owned-test-token' },
      );
      const output = submittedOutput(result.events);
      if (
        typeof output !== 'object' ||
        output === null ||
        !('result' in output)
      )
        throw new Error('missing card');
      const card = mysteryBoxCardSchema.parse(output.result);
      expect(
        java.requests.filter(
          ({ path }) => path === '/voucher-order/201/voucher',
        ),
      ).toEqual([
        expect.objectContaining({
          method: 'GET',
          authorization: 'owned-test-token',
        }),
      ]);
      if (retiredLookup === 'found') {
        expect(card.cards.map(({ shopId }) => shopId)).toEqual(['101', '103']);
        expect(card.evidenceGaps).not.toContain(
          '部分近期订单无法核验对应门店，排重只覆盖已查到的门店。',
        );
      } else {
        expect(card.cards.map(({ shopId }) => shopId)).toContain('105');
        expect(card.evidenceGaps).toContain(
          '部分近期订单无法核验对应门店，排重只覆盖已查到的门店。',
        );
      }
    },
  );

  it('caps unmapped order reads and resolves a voucher only once', async () => {
    let inFlight = 0;
    let peak = 0;
    const java = createFakeJavaBridge(async ({ path }) => {
      const id = path.split('/')[2];
      if (id === undefined) throw new Error('missing order id');
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      inFlight -= 1;
      return {
        body: {
          success: true,
          data: {
            order: { ...recentOrder, id, voucherId: id },
            voucher: { ...voucher('105'), id, status: 2 },
            inventory: null,
          },
        },
      };
    });
    const orders = Array.from({ length: 12 }, (_item, index) => ({
      id: String(index + 201),
      voucherId: String(index + 201),
    }));
    const history = await recentOrderShops(
      java.bridge,
      {
        runId: 'run',
        userId: TEST_USER_ID,
        sceneId: 'dining.mystery_box',
        turn: 1,
        authToken: 'owned-test-token',
      },
      [...orders.slice(0, 1), ...orders],
      new Map([['201', '111']]),
    );
    expect(peak).toBeLessThanOrEqual(4);
    expect(java.requests).toHaveLength(8);
    expect(history).toEqual({
      shopIds: new Set(['105', '111']),
      unresolved: 3,
    });
  });

  it('verifies stop times, Haversine distances, budget, evidence and vote estimates via the grounded loop', async () => {
    const { runtime } = createFixture();
    const result = await runScene(
      runtime,
      {
        input: queryInput,
        userId: TEST_USER_ID,
        metadata: { location: actualLocation },
      },
      { authToken: 'owned-test-token' },
    );
    expect(result.run.status).toBe('completed');
    expect(result.run.sceneId).toBe('dining.itinerary_plan');
    const card = itineraryCardSchema.parse(submittedOutput(result.events));
    expect(card.stops.map(({ shopId }) => shopId)).toEqual([
      '101',
      '102',
      '103',
    ]);
    expect(card.stops.map(({ visitMinutes }) => visitMinutes)).toEqual([
      840, 1110, 1260,
    ]);
    expect(card.stops.map((stop) => stop.distanceFromPreviousMeters)).toEqual([
      null,
      96,
      192,
    ]);
    expect(card.listTotalPerPersonCents).toBe(17_000);
    expect(card.budgetPerPersonCents).toBe(18_000);
    expect(card.stops[0]?.evidenceHash).toBe(hash);
    expect(card.stops[2]?.evidenceHash).toBeNull();
    expect(card.stops[2]?.evidenceGaps).toContain(
      '缺少可引用的 WeKnora 口碑版本。',
    );
    expect(card.voteOptions.length).toBeGreaterThanOrEqual(3);
    expect(
      result.events
        .filter(({ eventType }) => eventType === 'tool_called')
        .map(({ payload }) => payload),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ toolName: ITINERARY_TOOL }),
      ]),
    );
  });

  it('applies a whole-party budget to every candidate path', async () => {
    const { runtime } = createFixture();
    const result = await runScene(
      runtime,
      {
        input: queryInput.replace('人均180以内', '总预算400'),
        userId: TEST_USER_ID,
        metadata: { location: actualLocation },
      },
      { authToken: 'owned-test-token' },
    );
    const card = itineraryCardSchema.parse(submittedOutput(result.events));
    expect(card.groupBudgetCents).toBe(40_000);
    expect(card.budgetPerPersonCents).toBe(10_000);
    expect(card.listTotalPerPersonCents * card.partySize).toBeLessThanOrEqual(
      60_000,
    );
    expect(card.estimatedPartyTotalCents).toBe(
      card.estimatedTotalPerPersonCents * 4,
    );
    expect(card.stops.length).toBeLessThan(3);
  });
  it('rejects model rewrites of the verified itinerary', async () => {
    const { runtime } = createFixture({ tamper: true });
    const result = await runScene(
      runtime,
      {
        input: queryInput,
        userId: TEST_USER_ID,
        metadata: { location: actualLocation },
      },
      { authToken: 'owned-test-token' },
    );
    expect(result.run).toMatchObject({
      status: 'failed',
      errorCode: 'grounding_evidence_mismatch',
    });
  });

  it('uses just one stage and no model during peak traffic', async () => {
    const degradation = new PeakDegradationController({
      config: { triggerQps: 1 },
    });
    const { runtime, provider } = createFixture({ degradation });
    const result = await runScene(
      runtime,
      {
        input: queryInput,
        userId: TEST_USER_ID,
        metadata: { location: actualLocation },
      },
      { authToken: 'owned-test-token' },
    );
    expect(result.run.status).toBe('completed');
    expect(result.run.strategy).toBe('fast_tool_route');
    expect(submittedOutput(result.events)).toMatchObject({
      result: {
        degraded: true,
        requestedStageCount: 3,
        stops: [{ shopId: '101' }],
      },
    });
    expect(provider.callCount).toBe(0);
  });

  it('checks overnight and split hours without treating broken formats as closed', () => {
    expect(openAt('11:00-14:00,17:00-02:00', 30)).toBe('open');
    expect(openAt('11:00-14:00,17:00-02:00', 12 * 60)).toBe('open');
    expect(openAt('11:00-14:00,17:00-02:00', 2 * 60)).toBe('closed');
    expect(openAt('依当天公告', 12 * 60)).toBe('unknown');
  });
});
