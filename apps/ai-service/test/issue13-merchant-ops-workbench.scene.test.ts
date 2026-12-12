import { describe, expect, it, vi } from 'vitest';
import {
  AiRuntime,
  DeterministicMockProvider,
  InMemoryRuntimeLedger,
  ModelGateway,
  PolicyGuard,
  SceneRegistry,
  TypedToolRegistry,
  type KnowledgeEvidencePort,
  type ChatProvider,
} from '@dianping/ai-core';
import type { AiRunRequest, AiStreamEvent } from '@dianping/contracts';
import {
  MERCHANT_OPS_SCENE_ID,
  MERCHANT_OPS_TOOL_NAMES as N,
  createMerchantOpsWorkbenchScene,
  createMerchantOpsWorkbenchTools,
  createMerchantOpsWorkbenchDeterministicRule,
  campaignRiskSchema,
  merchantPublicationReceiptSchema,
  merchantDraftHash,
  type MerchantDraft,
} from '../src/scenes/merchant-ops-workbench/index.js';
import { FIXED_TIME, sequenceUuid } from './fixtures.js';
import { createFakeJavaBridge } from './scene-fixtures.js';

const HASH = 'a'.repeat(64);
const clock = () => new Date(FIXED_TIME);
const shop = {
  id: '101',
  name: '本店',
  typeId: '1',
  images: '',
  area: '陆家嘴',
  address: '世纪大道1号',
  x: 121.5,
  y: 31.24,
  avgPrice: 100,
  sold: 1000,
  comments: 20,
  score: 45,
};
const competitor = {
  ...shop,
  id: '102',
  name: '竞品',
  x: 121.501,
  avgPrice: 80,
  sold: 2000,
  score: 46,
};
const blog = {
  id: '301',
  shopId: '101',
  userId: '2001',
  title: '探店记录',
  images: '',
  content: '工作日午市通常不用排队。',
  createTime: '2025-12-25T12:00:00',
  updateTime: '2025-12-25T12:00:00',
};
const comment = {
  id: '401',
  blogId: '301',
  userId: '2002',
  parentId: '0',
  content: '周六六点到店排了二十分钟，服务差',
  status: 0,
  createTime: '2025-12-26T12:00:00',
  updateTime: '2025-12-26T12:00:00',
};
function ok(data: unknown) {
  return { body: { success: true, data } };
}
function knowledge(missing = false): KnowledgeEvidencePort {
  return {
    async searchWithEvidence(query, filter) {
      if (missing)
        return {
          status: 'unavailable',
          shopId: filter.shopId,
          query,
          gapReason: 'shop_wiki_not_indexed',
        };
      return {
        status: 'ok',
        shopId: filter.shopId,
        query,
        docVersionHash: HASH,
        slices: [
          {
            sliceId: 'blog:301',
            sourceType: 'blog',
            sourceIds: ['301'],
            content: '上菜慢，等位久',
            dimensions: ['queue'],
            docVersionHash: HASH,
            score: 1,
          },
        ],
      };
    },
  };
}
function harness(
  options: {
    authorize?: boolean;
    missingWiki?: boolean;
    unconfiguredWiki?: boolean;
    publish?: () => ReturnType<typeof ok>;
    provider?: ChatProvider;
  } = {},
) {
  let granted = options.authorize ?? true;
  const java = createFakeJavaBridge((request) => {
    if (request.path === '/shop/101') return ok(shop);
    if (request.path === '/shop/search')
      return ok([
        shop,
        competitor,
        { ...competitor, id: '103', typeId: '2' },
        { ...competitor, id: '104', x: 120 },
        { ...competitor, id: '105', area: '其他商圈' },
      ]);
    if (request.path === '/blog/hot')
      return ok([
        blog,
        { ...blog, id: '302', shopId: '102' },
        { ...blog, id: '303', createTime: '2025-10-01T12:00:00' },
      ]);
    if (request.path.startsWith('/blog-comments/of/blog/'))
      return ok([
        comment,
        { ...comment, id: '402', status: 1 },
        { ...comment, id: '403', blogId: '999' },
      ]);
    if (request.path === '/voucher/list/102')
      return ok([
        {
          id: '202',
          shopId: '102',
          title: '竞品团购',
          payValue: 8000,
          actualValue: 10000,
          type: 0,
          status: 1,
        },
      ]);
    if (request.path === '/voucher/seckill' && request.method === 'POST')
      return options.publish?.() ?? ok('999');
    throw new Error(`Unexpected ${request.method} ${request.path}`);
  });
  const tools = new TypedToolRegistry().registerAll(
    createMerchantOpsWorkbenchTools({
      bridge: java.bridge,
      ...(options.unconfiguredWiki ? {} : { knowledge: knowledge(options.missingWiki) }),
      clock,
      authorizeMerchant: (userId, shopId) =>
        granted && userId === '2003' && shopId === '101',
    }),
  );
  const scene = createMerchantOpsWorkbenchScene({ selfCheck: true, clock });
  const scenes = new SceneRegistry().register(scene);
  const policy = new PolicyGuard({ tools: tools.policies() });
  const provider =
    options.provider ??
    new DeterministicMockProvider({
      rules: [createMerchantOpsWorkbenchDeterministicRule()],
    });
  const gateway = new ModelGateway({
    providers: { [provider.id]: provider },
    routing: {
      fast: { provider: provider.id, model: 'merchant-test' },
      balanced: { provider: provider.id, model: 'merchant-test' },
      reasoning: { provider: provider.id, model: 'merchant-test' },
      deterministic: { provider: provider.id, model: 'merchant-test' },
    },
  });
  const uuid = sequenceUuid();
  const ledger = new InMemoryRuntimeLedger({
    now: () => clock().getTime(),
    uuid,
  });
  const runtime = new AiRuntime({
    ledger,
    scenes,
    tools,
    policy,
    gateway,
    clock,
    uuid,
  });
  return {
    runtime,
    ledger,
    java,
    tools,
    scene,
    policy,
    revoke: () => {
      granted = false;
    },
  };
}
function request(
  input = '分析本店近30天口碑与竞品，制定午市秒杀券',
  metadata: Record<string, unknown> = {},
): AiRunRequest {
  return {
    userId: '2003',
    sessionId: '00000000-0000-4000-8000-000000000999',
    sceneId: MERCHANT_OPS_SCENE_ID,
    input,
    metadata: { shopId: '101', ...metadata },
  };
}
async function start(h: ReturnType<typeof harness>, input?: AiRunRequest) {
  const started = await h.runtime.startRun(input ?? request(), {
    authToken: 'merchant-token',
  });
  const events: AiStreamEvent[] = [];
  for await (const event of started.events) events.push(event);
  return {
    run: await h.runtime.getRun(started.runId),
    events,
    runId: started.runId,
  };
}
async function draftOf(
  h: ReturnType<typeof harness>,
  runId: string,
): Promise<MerchantDraft> {
  const tasks = await h.ledger.listAgentTasks(runId);
  const risk = tasks.find((task) => task.role === 'RiskSupervisorAgent');
  return campaignRiskSchema.parse(
    (risk?.output as { result: { structuredResult: unknown } }).result
      .structuredResult,
  ).draft;
}
const ctx = {
  runId: '00000000-0000-4000-8000-000000000111',
  userId: '2003',
  sceneId: MERCHANT_OPS_SCENE_ID,
  turn: 1,
  authToken: 'merchant-token',
};

describe('merchant.ops_workbench', () => {
  it('runs four durable structured roles and persists pending proposal with zero Java writes', async () => {
    const h = harness();
    const { run, runId, events } = await start(h);
    expect(run.status, JSON.stringify(run)).toBe('awaiting_confirmation');
    expect(h.java.requests.every((r) => r.method === 'GET')).toBe(true);
    const tasks = await h.ledger.listAgentTasks(runId);
    expect(tasks.map((t) => [t.role, t.status, t.leaseOwner])).toEqual([
      ['ReviewAnalystAgent', 'completed', null],
      ['CompetitorGeoAgent', 'completed', null],
      ['PromoStrategistAgent', 'completed', null],
      ['RiskSupervisorAgent', 'completed', null],
    ]);
    const draft = await draftOf(h, runId);
    expect(draft.review.evidence).toContain(HASH);
    expect(draft.review.window.coverage).toBe('partial');
    expect(draft.review.sources.map((s) => s.id)).toEqual(['301', '401']);
    expect(draft.review.painPoints[0]).toMatchObject({
      topic: '排队与等候', sourceHashes: [draft.review.sources[1]?.hash],
    });
    expect(draft.unknownMetrics).toMatchObject({
      coldHours: null,
      grossMargin: null,
      redemptionRate: null,
    });
    expect(draft.review.gaps.join(' ')).toContain('覆盖不完整');
    expect(draft.competitors.competitors.map((c) => c.shop.id)).toEqual([
      '102',
    ]);
    expect(events.some((e) => e.eventType === 'proposal_created')).toBe(true);
    const strategistInput = JSON.parse(String(tasks[2]!.input));
    expect(
      strategistInput.findings.map((f: { role: string }) => f.role),
    ).toEqual(['ReviewAnalystAgent', 'CompetitorGeoAgent']);
    expect(strategistInput.findings[0].text).toBeUndefined();
    expect(strategistInput.findings[0].topics).toContainEqual({
      topic: '排队与等候', matchingSourceCount: 1,
    });
    expect(strategistInput.findings[0]).not.toHaveProperty('sampleSize');
    expect(JSON.stringify(strategistInput)).not.toContain(HASH);
    expect(Date.parse(draft.campaign.endTime) - Date.parse(draft.campaign.beginTime)).toEqual(86_400_000);
    expect(await h.runtime.getXRay(runId)).toMatchObject({ turnCount: 4 });
  });

  it('denies unauthorized shops before starting the model or creating a run', async () => {
    const scene = createMerchantOpsWorkbenchScene({ authorizeMerchant: () => false });
    await expect(scene.authorizeStart!(request())).rejects.toMatchObject({
      code: 'merchant_authorization_denied', status: 403,
    });
  });

  it('preserves the completed roles and measured usage on a failed strategist call', async () => {
    const provider = new DeterministicMockProvider({
      rules: [
        {
          when: (req) => req.systemPrompt?.includes('ROLE=PromoStrategistAgent') === true,
          respond: {
            text: 'I cannot create a draft.',
            usage: { inputTokens: 20, outputTokens: 5, cacheReadTokens: 0, costUsd: 0.01 },
          },
        },
        createMerchantOpsWorkbenchDeterministicRule(),
      ],
    });
    const h = harness({ provider });
    const { run, runId } = await start(h);
    expect(run.status).toBe('failed');
    expect(await h.runtime.getXRay(runId)).toMatchObject({
      turnCount: 3, inputTokens: 22, outputTokens: 7, totalCostUsd: 0.01,
      failedRole: 'PromoStrategistAgent',
      completedRoles: ['ReviewAnalystAgent', 'CompetitorGeoAgent'],
    });
    expect((await h.ledger.listAgentTasks(runId)).map(t => t.status)).toEqual([
      'completed', 'completed', 'failed',
    ]);
    expect(await h.ledger.listProposals(runId)).toHaveLength(0);
  });

  it('approves exactly once via standard Java seckill tool and returns schema-valid publication receipt', async () => {
    const h = harness();
    const spy = vi.spyOn(h.java.bridge, 'request');
    const { runId } = await start(h);
    const proposals = await h.ledger.listProposals(runId);
    expect(proposals).toHaveLength(1);
    const proposal = proposals[0]!;
    await expect(
      h.policy.beforeToolCall(
        { name: 'merchant_campaign_publish', arguments: proposal.arguments },
        {
          allowedTools: h.scene.allowedTools,
          grantedPermissions: ['financial_write'],
          directToolUse: true,
        },
      ),
    ).rejects.toMatchObject({ code: 'hitl_required' });
    const decided = await h.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: 'merchant-token',
    });
    expect(decided.proposalStatus).toBe('executed');
    expect(decided.run.status).toBe('completed');
    const receipt = merchantPublicationReceiptSchema.parse(decided.run.output);
    expect(receipt).toMatchObject({
      voucherId: '999',
      shopId: '101',
      campaign: { stock: 100, payValue: 8000, actualValue: 10000 },
    });
    const writes = spy.mock.calls
      .map(([r]) => r)
      .filter((r) => r.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      path: '/voucher/seckill',
      body: {
        type: 1,
        shopId: '101',
        payValue: 8000,
        actualValue: 10000,
        stock: 100,
      },
    });
    expect(writes[0]?.body).not.toHaveProperty('draft');
    await expect(
      h.runtime.decideProposal({
        proposalId: proposal.proposalId,
        decision: 'approve',
        authToken: 'merchant-token',
      }),
    ).rejects.toThrow();
    expect(h.java.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it.each([
    ['2折，库存1000张', 'discount_below_floor'],
    ['按原价20%，库存1000张', 'discount_below_floor'],
    ['5折，库存501张', 'stock_exceeds_cap'],
  ])(
    'physically blocks %s before proposal or Java write',
    async (input, code) => {
      const h = harness();
      const { run, runId, events } = await start(h, request(input));
      expect(run.status).toBe('failed');
      expect(run.errorCode).toBe(code);
      expect(await h.ledger.listProposals(runId)).toHaveLength(0);
      expect(h.java.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
      expect(
        events.some(
          (e) => e.eventType === 'tool_blocked' && e.payload.code === code,
        ),
      ).toBe(true);
      const risk = campaignRiskSchema.parse(
        (
          (await h.ledger.listAgentTasks(runId)).at(-1)?.output as {
            result: { structuredResult: unknown };
          }
        ).result.structuredResult,
      );
      expect(risk.approved).toBe(false);
      expect(risk.recommendations.length).toBeGreaterThan(0);
    },
  );

  it('allows exact 50%/500 boundaries but still requires approval', async () => {
    const h = harness();
    const { run, runId } = await start(h, request('5折，库存500张'));
    expect(run.status).toBe('awaiting_confirmation');
    expect((await h.ledger.listProposals(runId))[0]?.arguments).toMatchObject({
      payValue: 5000,
      actualValue: 10000,
      stock: 500,
    });
    expect(h.java.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('fails closed for missing merchant grant even if request claims merchant authority', async () => {
    const h = harness({ authorize: false });
    const { run, runId } = await start(
      h,
      request(undefined, { role: 'merchant', merchant: true }),
    );
    expect(run.status).toBe('failed');
    expect(await h.ledger.listProposals(runId)).toHaveLength(0);
    expect(h.java.requests).toHaveLength(0);
  });

  it('reauthorizes after approval and refuses a revoked grant without writes', async () => {
    const h = harness();
    const { runId } = await start(h);
    const proposal = (await h.ledger.listProposals(runId))[0]!;
    h.revoke();
    const result = await h.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: 'merchant-token',
    });
    expect(result.proposalStatus).toBe('failed');
    expect(h.java.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('rejects without approval and never publishes', async () => {
    const h = harness();
    const { runId } = await start(h);
    const proposal = (await h.ledger.listProposals(runId))[0]!;
    const result = await h.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'reject',
    });
    expect(result.run.status).toBe('cancelled');
    expect(h.java.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it.each([false, true])('keeps missing Wiki as an explicit evidence gap without inventing hashes (unconfigured=%s)', async (unconfiguredWiki) => {
    const h = harness({ missingWiki: true, unconfiguredWiki });
    const { runId, run } = await start(h);
    expect(run.status).toBe('awaiting_confirmation');
    const draft = await draftOf(h, runId);
    expect(draft.review.wiki).toBeNull();
    expect(draft.review.evidence).not.toContain(HASH);
    expect(draft.review.gaps.join(' ')).toContain(unconfiguredWiki ? 'knowledge_not_configured' : 'shop_wiki_not_indexed');
  });

  it.each(['全网最低，保证盈利', '毛利率80%，核销率90%'])(
    'blocks unsupported wording %s',
    async (title) => {
      const h = harness();
      const { run, runId } = await start(
        h,
        request(undefined, { campaign: { title } }),
      );
      expect(run.status).toBe('failed');
      expect(await h.ledger.listProposals(runId)).toHaveLength(0);
      expect(h.java.requests.filter((r) => r.method === 'POST')).toHaveLength(
        0,
      );
    },
  );

  it('rejects fabricated evidence even when an attacker recomputes a valid draft hash', async () => {
    const h = harness();
    const { runId } = await start(h);
    const draft = await draftOf(h, runId);
    draft.review.sources[0]!.content = '所有客人都满意';
    const { draftHash: _, ...unsigned } = draft;
    draft.draftHash = merchantDraftHash(unsigned);
    const result = await h.tools.execute(N.risk, { shopId: '101', draft }, ctx);
    expect(campaignRiskSchema.parse(result.data).violations).toContain(
      'evidence_changed_or_fabricated',
    );
  });

  it('beforeToolCall isolates read-only roles from draft and publication tools', async () => {
    const h = harness();
    await expect(
      h.policy.beforeToolCall(
        { name: N.draft, arguments: {} },
        { allowedTools: [N.review], grantedPermissions: ['read'] },
      ),
    ).rejects.toMatchObject({ code: 'tool_not_allowed' });
    await expect(
      h.policy.beforeToolCall(
        { name: 'merchant_campaign_publish', arguments: {} },
        { allowedTools: [N.review], grantedPermissions: ['read'] },
      ),
    ).rejects.toMatchObject({ code: 'tool_not_allowed' });
    expect(h.java.requests).toHaveLength(0);
  });

  it('lost Java acknowledgement preserves effect_may_have_completed and never retries', async () => {
    const h = harness({
      publish: () => ({ body: { success: true, data: null } }),
    });
    const { runId } = await start(h);
    const proposal = (await h.ledger.listProposals(runId))[0]!;
    const result = await h.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: 'merchant-token',
    });
    expect(result.proposalStatus).toBe('effect_may_have_completed');
    expect(h.java.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });
});
