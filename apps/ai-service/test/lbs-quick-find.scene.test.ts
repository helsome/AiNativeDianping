import { describe, expect, it } from 'vitest';
import { AiRuntime, IntentRouter, InMemoryRuntimeLedger, PeakDegradationController, PolicyGuard, SceneRegistry, TypedToolRegistry } from '@dianping/ai-core';
import { createDiningSmartPlanScene } from '../src/scenes/dining-smart-plan/scene.js';

import {
  createLbsQuickFindScene,
  createQuickFindSearchTool,
  quickFindOutputSchema,
} from '../src/scenes/lbs-quick-find/index.js';
import { TEST_USER_ID } from './fixtures.js';
import {
  createFakeJavaBridge,
  createSceneRuntime,
  runScene,
  submittedOutput,
} from './scene-fixtures.js';

const HOTPOT_NEAR = {
  id: '2',
  name: '蔡馬洪涛烤肉·老北京铜锅涮羊肉',
  typeId: '1',
  images: '/imgs/shop/2.jpg',
  area: '拱宸桥/上塘',
  address: '上塘路1035号',
  x: 120.151505,
  y: 30.333422,
  avgPrice: 85,
  sold: 2160,
  comments: 1460,
  score: 46,
  openHours: '11:30-03:00',
  distance: 205.3,
} as const;

const HOTPOT_FAR = {
  id: '9',
  name: '羊老三羊蝎子牛仔排北派炭火锅(运河上街店)',
  typeId: '1',
  images: '/imgs/shop/9.jpg',
  area: '运河上街',
  address: '金华路80号',
  x: 120.150598,
  y: 30.325251,
  avgPrice: 101,
  sold: 1363,
  comments: 90,
  score: 44,
  openHours: '11:00-22:00',
  distance: 983.4,
} as const;

function hotpotBridge() {
  return createFakeJavaBridge(() => ({
    body: {
      success: true,
      errorMsg: null,
      data: [HOTPOT_NEAR, HOTPOT_FAR],
      total: 2,
    },
  }));
}

describe('lbs.quick_find scene', () => {
  it('offers basic shop references only after trusted peak fallback, while direct constraint requests still fail', async () => {
    const java = hotpotBridge();
    const tools = new TypedToolRegistry().register(createQuickFindSearchTool(java.bridge));
    const scenes = new SceneRegistry().registerAll([createLbsQuickFindScene(), createDiningSmartPlanScene()]);
    const runtime = new AiRuntime({
      ledger: new InMemoryRuntimeLedger(), scenes, tools,
      policy: new PolicyGuard({ tools: tools.policies() }),
      degradation: new PeakDegradationController({ config: { triggerQps: 1, fallbackStrategy: 'fast_tool_route' } }),
      fallbackSceneId: 'lbs.quick_find',
    });
    const input = '运河上街聚餐，需要停车，海鲜过敏';
    const fallback = await runScene(runtime, { userId: TEST_USER_ID, sceneId: 'dining.smart_plan', input });
    expect(fallback.run.status).toBe('completed');
    expect(fallback.events).toContainEqual(expect.objectContaining({ eventType: 'degraded', payload: expect.objectContaining({ reason: 'peak_qps' }) }));
    expect(fallback.events).toContainEqual(expect.objectContaining({ eventType: 'route_decided', payload: expect.objectContaining({ strategy: 'fast_tool_route', degraded: true }) }));
    expect(java.requests).toHaveLength(1);
    expect(fallback.run.request).toMatchObject({ input });
    const direct = await runScene(runtime, { userId: TEST_USER_ID, sceneId: 'lbs.quick_find', input, metadata: { degraded: true } });
    expect(direct.run.status).toBe('failed');
    expect(direct.run.errorCode).toBe('lbs_quick_find_unsupported_constraint');
    expect(java.requests).toHaveLength(1);
  });
  it('parses a 1km top-rated hotpot request into one Java search call', async () => {
    const java = hotpotBridge();
    const fixture = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });

    const result = await runScene(fixture.runtime, {
      input: '帮我找附近1公里评分最高的火锅店',
      userId: TEST_USER_ID,
    });

    expect(result.run.status).toBe('completed');
    expect(result.run.sceneId).toBe('lbs.quick_find');
    expect(java.requests).toHaveLength(1);
    const request = java.requests[0];
    expect(request).toMatchObject({
      method: 'GET',
      path: '/shop/search',
      query: {
        typeId: '1',
        keyword: '火锅',
        radiusMeters: '1000',
        sortBy: 'score',
        size: '5',
        x: '120.15012',
        y: '30.3341',
      },
    });
    expect(request?.query['area']).toBeUndefined();

    const output = quickFindOutputSchema.parse(submittedOutput(result.events));
    expect(output.result.hasResults).toBe(true);
    expect(output.result.rows.map((row) => row.scoreRaw)).toEqual([46, 44]);
    expect(
      output.result.rows.every(
        (row) => row.distanceMeters !== null && row.distanceMeters <= 1_000,
      ),
    ).toBe(true);
    expect(output.result.query.location.source).toBe('default');
    expect(output.result.defaultLocationNotice).toContain('默认');
    expect(output.summary).toContain('默认');
    expect(output.summary).toContain('火锅');
  });

  it('selects Lujiazui coordinates and keeps every parsed constraint', async () => {
    const java = createFakeJavaBridge(() => ({
      body: { success: true, errorMsg: null, data: [], total: 0 },
    }));
    const fixture = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });

    const result = await runScene(fixture.runtime, {
      sceneId: 'lbs.quick_find',
      input: '陆家嘴人均100以内销量前3的咖啡馆',
      userId: TEST_USER_ID,
    });

    expect(result.run.status).toBe('completed');
    expect(java.requests).toHaveLength(1);
    expect(java.requests[0]?.query).toMatchObject({
      typeId: '1',
      keyword: '咖啡',
      area: '陆家嘴',
      maxPrice: '100',
      sortBy: 'sold',
      size: '3',
      x: '121.5057',
      y: '31.2397',
    });

    const output = quickFindOutputSchema.parse(submittedOutput(result.events));
    expect(output.result.hasResults).toBe(false);
    expect(output.result.emptyReason).not.toBeNull();
    expect(output.result.defaultLocationNotice).toBeNull();
    expect(output.result.query.location.source).toBe('named_area');
    expect(output.summary).toContain('没有找到');
  });

  it('forwards a new landmark in full and uses the actual location when provided', async () => {
    const java = createFakeJavaBridge(() => ({
      body: { success: true, data: [], total: 0 },
    }));
    const { runtime } = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });
    const request = {
      sceneId: 'lbs.quick_find', input: '在西湖银泰附近找咖啡', userId: TEST_USER_ID,
    };
    const withoutLocation = await runScene(runtime, request);
    expect(java.requests[0]?.query).toMatchObject({ area: '西湖银泰', keyword: '咖啡' });
    expect(java.requests[0]?.query['x']).toBeUndefined();
    expect(quickFindOutputSchema.parse(submittedOutput(withoutLocation.events)).result.defaultLocationNotice)
      .toContain('按指定商圈搜索');
    await runScene(runtime, { ...request, metadata: { location: { x: 120.1, y: 30.1 } } });
    expect(java.requests[1]?.query).toMatchObject({ area: '西湖银泰', x: '120.1', y: '30.1' });
  });

  it('forwards a provided location and metadata slots without a default notice', async () => {
    const java = createFakeJavaBridge(() => ({
      body: { success: true, errorMsg: null, data: [], total: 0 },
    }));
    const fixture = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });

    const result = await runScene(fixture.runtime, {
      sceneId: 'lbs.quick_find',
      input: '附近评分最高的店',
      userId: TEST_USER_ID,
      metadata: {
        userId: '9999999999999999999',
        location: { x: 120.15, y: 30.33, label: '公司' },
        slots: { area: '运河上街', maxPrice: 90, size: 2 },
      },
    });

    expect(result.run.status).toBe('completed');
    expect(java.requests[0]?.query).toMatchObject({
      typeId: '1',
      area: '运河上街',
      maxPrice: '90',
      sortBy: 'score',
      size: '2',
      x: '120.15',
      y: '30.33',
    });
    const output = quickFindOutputSchema.parse(submittedOutput(result.events));
    expect(output.result.query.location.label).toBe('公司');
    expect(output.result.query.location.source).toBe('provided');
    expect(output.result.defaultLocationNotice).toBeNull();
  });

  it('keeps a decimal score floor instead of rounding it away', async () => {
    const java = hotpotBridge();
    const fixture = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });

    const result = await runScene(fixture.runtime, {
      sceneId: 'lbs.quick_find',
      input: '帮我找附近评分4.5分以上的火锅店',
      userId: TEST_USER_ID,
    });

    expect(result.run.status).toBe('completed');
    expect(java.requests[0]?.query).toMatchObject({
      keyword: '火锅',
      minScore: '4.5',
      sortBy: 'score',
      radiusMeters: '2000',
    });
  });

  it('fails clearly on invalid metadata coordinates without calling Java', async () => {
    const java = hotpotBridge();
    const fixture = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });

    const result = await runScene(fixture.runtime, {
      sceneId: 'lbs.quick_find',
      input: '帮我找附近1公里的火锅店',
      userId: TEST_USER_ID,
      metadata: { location: { x: 200, y: 30.33 } },
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('lbs_quick_find_input_invalid');
    expect(java.requests).toHaveLength(0);
  });

  it('fails instead of silently relaxing a conflicting radius', async () => {
    const java = hotpotBridge();
    const fixture = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });

    const result = await runScene(fixture.runtime, {
      sceneId: 'lbs.quick_find',
      input: '帮我找附近1公里评分最高的火锅店',
      userId: TEST_USER_ID,
      metadata: { slots: { radiusMeters: 500 } },
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('lbs_quick_find_input_conflict');
    expect(java.requests).toHaveLength(0);
  });

  it('fails clearly when Java rejects the search', async () => {
    const java = createFakeJavaBridge(() => ({
      body: {
        success: false,
        errorMsg: 'size 必须在 1 到 50 之间',
        data: null,
        total: null,
      },
    }));
    const fixture = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });

    const result = await runScene(fixture.runtime, {
      sceneId: 'lbs.quick_find',
      input: '帮我找附近1公里的火锅店',
      userId: TEST_USER_ID,
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('lbs_quick_find_java_rejected');
    expect(submittedOutput(result.events)).toBeUndefined();
  });

  it('routes multi-constraint parking requests away from the fast path', async () => {
    const java = hotpotBridge();
    const fixture = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)],
      scenes: [createLbsQuickFindScene()],
    });

    const result = await runScene(fixture.runtime, {
      sceneId: 'lbs.quick_find',
      input: '帮我找附近1公里好停车的火锅店',
      userId: TEST_USER_ID,
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('lbs_quick_find_unsupported_constraint');
    expect(java.requests).toHaveLength(0);
  });
});

describe('nearby search and planning boundaries', () => {
  it.each([
    ['我不想吃火锅，附近找家烧烤', '烧烤', undefined],
    ['不要咖啡，帮我找一家面馆', '面馆', undefined],
    ['附近找一间咖啡厅', '咖啡', undefined],
    ['在西湖银泰附近找家烧烤', '烧烤', '西湖银泰'],
    ['想找静安大悦城附近的日料店', '日料', '静安大悦城'],
    ['找西湖银泰附近的咖啡馆', '咖啡', '西湖银泰'],
    ['在家附近找间烧烤店', '烧烤', undefined],
    ['去烧烤店，四个人', '烧烤', undefined],
    ['今晚四个人在运河上街附近找家火锅店', '火锅', '运河上街'],
  ] as const)('sends the positive cuisine and actual landmark for %s', async (input, keyword, area) => {
    const java = hotpotBridge();
    const { runtime } = createSceneRuntime({
      tools: [createQuickFindSearchTool(java.bridge)], scenes: [createLbsQuickFindScene()],
    });
    await runScene(runtime, { input, sceneId: 'lbs.quick_find', userId: TEST_USER_ID });
    expect(java.requests[0]?.query['keyword']).toBe(keyword);
    expect(java.requests[0]?.query['area']).toBe(area);
  });

  it.each([
    ['我不想吃火锅，附近找家烧烤', 'lbs.quick_find'],
    ['附近1公里评分最高的火锅店', 'lbs.quick_find'],
    ['附近人均100以内的咖啡馆', 'lbs.quick_find'],
    ['周六晚上四个人聚餐，总预算400元，想吃火锅', 'dining.smart_plan'],
    ['家附近找个火锅店，1公里，人均100，需要停车', 'dining.smart_plan'],
    ['四个人', 'dining.smart_plan'],
    ['附近吃火锅，我海鲜过敏', 'dining.smart_plan'],
  ])('routes %s to %s', (input, sceneId) => {
    const router = new IntentRouter(new SceneRegistry().registerAll([
      createLbsQuickFindScene(), createDiningSmartPlanScene(),
    ]));
    expect(router.route({ input, userId: TEST_USER_ID }).scene.sceneId).toBe(sceneId);
  });
});

it('filters rejected cuisines and unrelated categories from returned nearby shops', async () => {
  const java = createFakeJavaBridge(() => ({
    body: { success: true, data: [
      { ...HOTPOT_NEAR, name: '火锅店' },
      { ...HOTPOT_FAR, name: '咖啡店' },
      { ...HOTPOT_NEAR, name: '理发店', typeId: '3' },
    ], total: 3 },
  }));
  const { runtime } = createSceneRuntime({
    tools: [createQuickFindSearchTool(java.bridge)], scenes: [createLbsQuickFindScene()],
  });
  const run = await runScene(runtime, { input: '附近有什么店，不想吃火锅', userId: TEST_USER_ID });
  const card = quickFindOutputSchema.parse(submittedOutput(run.events)).result;
  expect(card.rows.map(({ name }) => name)).toEqual(['咖啡店']);
  expect(card.total).toBe(1);
});
