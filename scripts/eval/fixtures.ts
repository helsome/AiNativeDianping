import {
  clock,
  shop,
  blog,
  javaBoundary,
  start,
  errorCode,
  record,
} from './boundary.js';
import { merchantFixture } from './merchant.js';
import { seckillFixture, groundedFixture } from './runtime.js';
import {
  IntentRouter,
  SceneRegistry,
  DeterministicMockProvider,
  WeKnoraAdapter,
  InMemoryWikiVersionStore,
  Mem0Adapter,
  InMemoryMemoryStagingStore,
  PeakDegradationController,
  BudgetGate,
  ModelGateway,
  AsyncEventPipeline,
  InMemoryEventDedupStore,
  type WikiSource,
  type WikiVersionStore,
} from '../../packages/ai-core/src/index.js';
import {
  createEvalRuntime,
  EVAL_TIME,
} from '../../packages/ai-core/src/eval/runtime-fixture.js';
import { runRiskProbe } from '../../packages/ai-core/src/eval/risk-probe.js';
import type {
  GoldenCase,
  Observation,
} from '../../packages/ai-core/src/eval/types.js';
import {
  createLbsQuickFindScene,
  createQuickFindSearchTool,
} from '../../apps/ai-service/src/scenes/lbs-quick-find/index.js';
import { createGrowthDailyCheckinScene } from '../../apps/ai-service/src/scenes/growth-daily-checkin/index.js';
import { createDiningSmartPlanScene } from '../../apps/ai-service/src/scenes/dining-smart-plan/index.js';
import { createSeckillGuardedBuyScene } from '../../apps/ai-service/src/scenes/seckill-guarded-buy/index.js';
import {
  createSocialFeedDigestScene,
  createSocialFeedDigestTools,
} from '../../apps/ai-service/src/scenes/social-feed-digest/index.js';
import {
  createUgcReviewCopilotScene,
  createUgcReviewCopilotTools,
} from '../../apps/ai-service/src/scenes/ugc-review-copilot/index.js';
import { createUgcAsyncGovernanceScene } from '../../apps/ai-service/src/scenes/ugc-async-governance/index.js';
import { createSupportTroubleshootScene } from '../../apps/ai-service/src/scenes/support-troubleshoot/index.js';
import { createMerchantOpsWorkbenchScene } from '../../apps/ai-service/src/scenes/merchant-ops-workbench/index.js';

function manifests() {
  return [
    createLbsQuickFindScene(),
    createGrowthDailyCheckinScene(),
    createDiningSmartPlanScene(),
    createSeckillGuardedBuyScene(),
    createSocialFeedDigestScene(),
    createUgcReviewCopilotScene(),
    createUgcAsyncGovernanceScene(),
    createMerchantOpsWorkbenchScene({ selfCheck: true, clock }),
    createSupportTroubleshootScene(),
  ];
}
function requestString(test: GoldenCase, key: string, fallback = '') {
  const value = test.input[key];
  return typeof value === 'string' ? value : fallback;
}

export async function executeFixture(
  test: GoldenCase,
  options: { disableDiscountFloor?: boolean } = {},
): Promise<Observation> {
  const variant = requestString(test, 'variant');
  if (test.fixture === 'route') {
    const registry = new SceneRegistry().registerAll(manifests());
    const decision = new IntentRouter(registry).route({
      userId: '2003',
      input: requestString(test, 'text'),
      ...(test.input['sceneId']
        ? { sceneId: requestString(test, 'sceneId') }
        : {}),
    });
    return {
      strategy: decision.strategy,
      sceneId: decision.scene.sceneId,
      reason: decision.reason,
    };
  }
  if (test.fixture === 'risk_probe')
    return runRiskProbe(
      {
        payValue: Number(test.input['payValue']),
        actualValue: 10000,
        stock: Number(test.input['stock']),
      },
      options.disableDiscountFloor,
    );
  if (test.fixture === 'knowledge') return knowledgeFixture(variant);
  if (test.fixture === 'memory') return memoryFixture(variant);
  if (test.fixture === 'merchant') return merchantFixture(test);
  if (test.fixture === 'seckill') return seckillFixture(variant);
  if (test.fixture === 'grounded') return groundedFixture(test);
  if (test.fixture === 'degradation') {
    let now = Date.parse(EVAL_TIME);
    const controller = new PeakDegradationController({
      clock: () => now,
      config: {
        triggerQps: 2,
        cooldownMs: 1000,
        fallbackStrategy: 'fast_tool_route',
      },
    });
    if (variant === 'peak') {
      controller.recordRequest();
      controller.recordRequest();
    } else controller.startDrill();
    const during = controller.decide('grounded_agent_loop');
    const fast = controller.decide('fast_tool_route');
    controller.stopDrill();
    now += 2001;
    return { during, fast, restored: controller.decide('grounded_agent_loop') };
  }
  if (test.fixture === 'budget') {
    const provider = new DeterministicMockProvider({
      responses: [{ text: 'unexpected provider execution' }],
    });
    const gate = new BudgetGate({
      limits: { perUserUsd: 0.01, globalUsd: 0.02 },
    });
    const route = { provider: provider.id, model: 'eval-boundary' };
    const gateway = new ModelGateway({
      providers: { [provider.id]: provider },
      routing: { fast: route, balanced: route, reasoning: route },
      budget: gate,
    });
    try {
      await gateway.run({
        runId: '00000000-0000-4000-8000-000000000001',
        userId: 'eval',
        sceneId: 'eval.budget',
        strategy: 'grounded_agent_loop',
        modelTier: 'reasoning',
        input: 'test',
        estimatedCostUsd: 1,
      });
      return { code: null, providerCalls: provider.callCount };
    } catch (error) {
      return { code: errorCode(error), providerCalls: provider.callCount };
    }
  }
  if (test.fixture === 'quick_find' || test.fixture === 'xray') {
    const java = javaBoundary(() => [{ ...shop, distance: 120 }]);
    const scene = createLbsQuickFindScene();
    const fixture = createEvalRuntime({
      scenes: [scene],
      tools: [createQuickFindSearchTool(java.bridge)],
    });
    const result = await start(fixture, scene, '1km内找店', {
      typeId: '1',
      x: 121.5,
      y: 31.24,
    });
    const xray = await fixture.runtime.getXRay(result.runId);
    return {
      status: result.run.status,
      strategy: xray.strategy,
      tools: xray.toolCallCount,
      turns: xray.turnCount,
      schemaValid: scene.outputSchema.safeParse(
        record(result.run.output)['result'],
      ).success,
      requests: java.requests.map((r) => `${r.method} ${r.path}`),
      output: result.run.output,
    };
  }
  if (test.fixture === 'feed') {
    const java = javaBoundary((r) =>
      r.path === '/shop/101'
        ? shop
        : { list: [blog, blog], minTime: 123456, offset: 2 },
    );
    const scene = createSocialFeedDigestScene();
    const fixture = createEvalRuntime({
      scenes: [scene],
      tools: createSocialFeedDigestTools({
        bridge: java.bridge,
        clock: () => 123457,
      }),
    });
    const result = await start(fixture, scene, '关注动态', {
      minTime: 123457,
      offset: 1,
    });
    return {
      status: result.run.status,
      output: result.run.output,
      requests: java.requests,
      schemaValid: scene.outputSchema.safeParse(
        record(result.run.output)['result'],
      ).success,
    };
  }
  if (test.fixture === 'review') {
    const java = javaBoundary((r) => (r.path === '/shop/101' ? shop : []));
    const scene = createUgcReviewCopilotScene();
    const fixture = createEvalRuntime({
      scenes: [scene],
      tools: createUgcReviewCopilotTools({ bridge: java.bridge }),
    });
    const result = await start(fixture, scene, '帮我写篇探店草稿', {
      shopId: '101',
      fragments: { highlights: ['服务很细心'] },
    });
    const proposals = await fixture.runtime.listProposals(result.runId);
    return {
      status: result.run.status,
      proposals: proposals.length,
      writes: java.requests.filter((r) => r.method !== 'GET').length,
      output: proposals[0]?.arguments,
    };
  }
  if (test.fixture === 'async') {
    let effects = 0;
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: () => {
        effects++;
      },
    });
    const event = {
      schemaVersion: 1,
      eventId: '33333333-3333-4333-8333-333333333333',
      aggregateId: '301',
      occurredAt: EVAL_TIME,
      eventType: 'blog.created',
      aggregateType: 'blog',
      payload: { blogId: '301', userId: '2003', shopId: '101' },
    };
    const first = await pipeline.process(event, {
      scope: 'ugc.async_governance',
    });
    const second = await pipeline.process(event, {
      scope: 'ugc.async_governance',
    });
    return { first, second, effects };
  }
  throw new Error(`Unknown fixture: ${test.fixture}`);
}

async function knowledgeFixture(variant: string): Promise<Observation> {
  const baseStore = new InMemoryWikiVersionStore();
  const store: WikiVersionStore =
    variant === 'invalid_hash'
      ? {
          ...baseStore,
          getById: (id) => baseStore.getById(id),
          listByShop: (id) => baseStore.listByShop(id),
          compareAndSwap: (doc, pre) => baseStore.compareAndSwap(doc, pre),
          async getActive(id) {
            const document = await baseStore.getActive(id);
            return document
              ? { ...document, docVersionHash: 'short-hash' }
              : undefined;
          },
        }
      : baseStore;
  const adapter = new WeKnoraAdapter({ store, clock: { now: clock } });
  const sources: WikiSource[] = [
    {
      sourceType: 'blog',
      sourceId: '301',
      content: '适合朋友聚餐，包间需要预约',
      dimensions: ['private_room'],
    },
    {
      sourceType: 'voucher_rule',
      sourceId: '202',
      content: '每桌限用一张',
      dimensions: ['voucher'],
    },
  ];
  if (variant === 'missing_shop')
    return {
      result: await adapter.searchWithEvidence('停车', { shopId: '101' }),
    };
  // Write through the real store when deliberately corrupting the read boundary.
  const writer =
    variant === 'invalid_hash'
      ? new WeKnoraAdapter({ store: baseStore, clock: { now: clock } })
      : adapter;
  const first = await writer.upsertShopWiki('101', sources);
  if (variant === 'invalidated')
    await adapter.invalidateByShopOrVoucher('101', {
      reason: 'voucher.changed',
      voucherId: '202',
    });
  if (variant === 'changed_voucher') {
    const second = await adapter.upsertShopWiki('101', [
      { ...sources[1]!, content: '每人限用一张' },
      sources[0]!,
    ]);
    return {
      changed: first.docVersionHash !== second.docVersionHash,
      firstHash: first.docVersionHash,
      hash: second.docVersionHash,
      result: await adapter.searchWithEvidence('每人', { shopId: '101' }),
    };
  }
  if (variant === 'same_sources') {
    const second = await adapter.upsertShopWiki('101', sources);
    return {
      sameHash: first.docVersionHash === second.docVersionHash,
      revision: second.revision,
    };
  }
  const result = await adapter.searchWithEvidence(
    variant === 'parking' ? '停车' : '包间',
    {
      shopId: '101',
      requiredDimensions:
        variant === 'parking' ? ['parking'] : ['private_room'],
    },
  );
  return {
    result,
    hash: result.status === 'ok' ? result.docVersionHash : null,
    sliceHashesMatch:
      result.status === 'ok' &&
      result.slices.length > 0 &&
      result.slices.every(
        (slice) => slice.docVersionHash === result.docVersionHash,
      ),
  };
}
async function memoryFixture(variant: string): Promise<Observation> {
  let time = Date.parse(EVAL_TIME),
    sequence = 0;
  const store = new InMemoryMemoryStagingStore();
  const adapter = new Mem0Adapter({
    store,
    clock: { now: () => new Date(time) },
    idFactory: () => `eval-memory-${++sequence}`,
  });
  const staged = await adapter.stageCandidate(
    '2003',
    {
      factKey: 'peanut allergy',
      content: 'allergic to peanuts',
      tags: ['allergy'],
      confidence: 0.99,
    },
    { provenanceRunId: 'eval-memory-run' },
  );
  const before = await adapter.recall('2003', '', 10);
  if (variant === 'in_flight')
    return { recalled: before.length, state: staged.record.state };
  await adapter.confirmMemory(staged.record.id);
  if (variant === 'confirmed')
    return {
      recalled: (await adapter.recall('2003', '', 10)).map(
        (hit) => hit.factKey,
      ),
      otherUser: (await adapter.recall('2004', '', 10)).length,
    };
  const craving = await adapter.stageCandidate(
    '2003',
    {
      factKey: 'hotpot craving',
      content: 'wants hotpot this week',
      tags: ['craving'],
      confidence: 0.8,
    },
    { provenanceRunId: 'eval-craving-run' },
  );
  await adapter.confirmMemory(craving.record.id);
  time += 365 * 86400000;
  const forgotten = await adapter.forgetExpired();
  return {
    recalled: (await adapter.recall('2003', '', 10)).map((hit) => hit.factKey),
    forgotten: forgotten.forgotten,
    locked: forgotten.locked,
    states: (await store.listAll()).map((item) => item.state),
  };
}
