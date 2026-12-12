import { describe, expect, it } from 'vitest';

import type { KnowledgeEvidencePort } from '@dianping/ai-core';

import {
  createSeckillGuardedBuyScene,
  createSeckillGuardedBuyTools,
  evaluateSeckillEligibility,
  SECKILL_BUY_TOOL_NAME,
  SECKILL_RECONCILE_TOOL_NAME,
  SECKILL_SCENE_ID,
  seckillBuyInputSchema,
  seckillBuyResultSchema,
  seckillReconcileResultSchema,
  type SeckillGuardedBuyDeps,
} from '../src/scenes/seckill-guarded-buy/index.js';
import { FIXED_TIME, TEST_USER_ID, TEST_USER_TOKEN } from './fixtures.js';
import {
  createFakeJavaBridge,
  createSceneRuntime,
  runScene,
  type FakeJavaResult,
  type SceneRuntimeFixture,
} from './scene-fixtures.js';

const NOW = Date.parse(FIXED_TIME);
const DAY = 24 * 60 * 60 * 1_000;
const HASH = 'a'.repeat(64);

const SECKILL_VOUCHER = {
  id: '202',
  shopId: '101',
  title: '限时秒杀50元券',
  subTitle: '演示环境有效秒杀券',
  rules: '每人限购一张；不可兑换现金',
  payValue: 2_990,
  actualValue: 5_000,
  type: 1,
  stock: 5,
  beginTime: '2025-12-31T00:00:00',
  endTime: '2026-01-31T00:00:00',
} as const;

const ORDINARY_VOUCHER = {
  id: '201',
  shopId: '101',
  title: '100元杭帮菜代金券',
  subTitle: '全时段可用',
  rules: '每桌限用一张；不可兑换现金',
  payValue: 8_800,
  actualValue: 10_000,
  type: 0,
} as const;

function ok(data: unknown, total: number | null = null): FakeJavaResult {
  return { body: { success: true, errorMsg: null, data, total } };
}

function precheck(overrides: Record<string, unknown> = {}): FakeJavaResult {
  return ok({
    voucherId: '202',
    stock: 5,
    inWindow: true,
    beginTime: NOW - DAY,
    endTime: NOW + 30 * DAY,
    hasBought: false,
    rateLimitPermitsPerSecond: 5,
    rateLimitRemainingPermits: 5,
    rateLimitWindowMillis: 1_000,
    serverTime: NOW,
    ...overrides,
  });
}

function orderData(overrides: Record<string, unknown> = {}) {
  return {
    id: '9001',
    userId: TEST_USER_ID,
    voucherId: '202',
    payType: 1,
    status: 1,
    createTime: '2026-01-01T00:00:00',
    payTime: null,
    useTime: null,
    refundTime: null,
    updateTime: '2026-01-01T00:00:00',
    ...overrides,
  };
}

function orderBody(overrides: Record<string, unknown> = {}): FakeJavaResult {
  return ok(orderData(overrides));
}

interface HarnessOptions {
  precheck?: FakeJavaResult;
  buy?: () => FakeJavaResult;
  orderRead?: (attempt: number) => FakeJavaResult;
  myOrders?: () => FakeJavaResult;
  knowledge?: KnowledgeEvidencePort;
  reconcileAttempts?: number;
}

function createHarness(options: HarnessOptions = {}) {
  let orderReads = 0;
  const java = createFakeJavaBridge((request) => {
    if (request.method === 'GET' && request.path === '/voucher/list/101') {
      return ok([ORDINARY_VOUCHER, SECKILL_VOUCHER]);
    }
    if (
      request.method === 'GET' &&
      request.path === '/voucher/seckill/precheck/202'
    ) {
      return options.precheck ?? precheck();
    }
    if (
      request.method === 'POST' &&
      request.path === '/voucher-order/seckill/202'
    ) {
      return options.buy?.() ?? ok('9001');
    }
    if (
      request.method === 'GET' &&
      request.path.startsWith('/voucher-order/9')
    ) {
      orderReads += 1;
      return options.orderRead?.(orderReads) ?? ok(null);
    }
    if (request.method === 'GET' && request.path === '/voucher-order/of/me') {
      return options.myOrders?.() ?? ok([], 0);
    }
    throw new Error(`unexpected Java call ${request.method} ${request.path}`);
  });

  const deps: SeckillGuardedBuyDeps = {
    bridge: java.bridge,
    clock: () => new Date(FIXED_TIME),
    reconcileAttempts: options.reconcileAttempts ?? 2,
    reconcileDelayMs: 0,
    ...(options.knowledge === undefined
      ? {}
      : { knowledge: options.knowledge }),
  };
  const fixture = createSceneRuntime({
    tools: createSeckillGuardedBuyTools(deps),
    scenes: [createSeckillGuardedBuyScene()],
  });
  return { java, fixture, deps };
}

async function singleProposal(fixture: SceneRuntimeFixture, runId: string) {
  const proposals = await fixture.runtime.listProposals(runId);
  expect(proposals).toHaveLength(1);
  const proposal = proposals[0];
  if (proposal === undefined) throw new Error('expected one proposal');
  return proposal;
}

describe('seckill.guarded_buy scene', () => {
  it('parses the intent, prechecks, and pauses before any write', async () => {
    const { java, fixture } = createHarness();
    const result = await runScene(
      fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 101 的秒杀券 202',
        userId: TEST_USER_ID,
        metadata: { userId: '9999999999999999999' },
      },
      { authToken: TEST_USER_TOKEN },
    );

    expect(result.run.status).toBe('awaiting_confirmation');
    expect(
      java.requests.map((request) => `${request.method} ${request.path}`),
    ).toEqual(['GET /voucher/list/101', 'GET /voucher/seckill/precheck/202']);
    expect(
      java.requests.every(
        (request) => request.authorization === TEST_USER_TOKEN,
      ),
    ).toBe(true);

    const proposal = await singleProposal(fixture, result.runId);
    expect(proposal.toolName).toBe(SECKILL_BUY_TOOL_NAME);
    expect(proposal.riskLevel).toBe('financial_write');
    expect(proposal.idempotencyKey).toBe(
      `dp-seckill:v1:${TEST_USER_ID}:voucher-202`,
    );
    expect(proposal.expiresAt).toBeDefined();

    const arguments_ = seckillBuyInputSchema.parse(proposal.arguments);
    expect(arguments_.voucherId).toBe('202');
    expect(arguments_.card).toMatchObject({
      title: '限时秒杀50元券',
      payValue: 2_990,
      actualValue: 5_000,
      discountLabel: '5.98折',
      payValueYuan: '29.90',
      actualValueYuan: '50.00',
      stockAtProposal: 5,
      refundPolicy: { status: 'unknown' },
      knowledge: { status: 'gap', gapReason: 'knowledge_port_unconfigured' },
    });
    expect(arguments_.card.eligibility.eligible).toBe(true);
  });

  it('allows a fresh confirmation after rejection while collapsing concurrent shop and voucher requests', async () => {
    const { java, fixture } = createHarness();
    const precheck = (input = '帮我抢门店 101 的秒杀券 202') => runScene(
      fixture.runtime, { sceneId: SECKILL_SCENE_ID, input, userId: TEST_USER_ID },
      { authToken: TEST_USER_TOKEN },
    );
    const first = await singleProposal(fixture, (await precheck()).runId);
    await fixture.runtime.decideProposal({
      proposalId: first.proposalId, decision: 'reject', authToken: TEST_USER_TOKEN,
    });
    const attempts = await Promise.all([precheck(), precheck('帮我抢门店 101 的秒杀券')]);
    expect(attempts.map(a => a.run.status).sort()).toEqual(['awaiting_confirmation', 'failed']);
    const winner = attempts.find(a => a.run.status === 'awaiting_confirmation')!;
    const proposal = await singleProposal(fixture, winner.runId);
    expect(proposal.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(seckillBuyInputSchema.parse(proposal.arguments).card.idempotencyKey).toBe(proposal.idempotencyKey);
    expect(attempts.find(a => a.run.status === 'failed')?.run.errorCode).toBe('proposal_idempotency_conflict');
    expect((await fixture.runtime.listProposals(first.runId))[0]?.status).toBe('rejected');
    await fixture.runtime.decideProposal({
      proposalId: proposal.proposalId, decision: 'reject', authToken: TEST_USER_TOKEN,
    });
    expect((await precheck()).run.status).toBe('awaiting_confirmation');
    expect(java.requests.filter(r => r.method === 'POST')).toHaveLength(0);
  });

  it('executes once after approval with the stored key and polls the real order read', async () => {
    const { java, fixture } = createHarness({
      orderRead: (attempt) =>
        attempt === 1
          ? {
              body: {
                success: false,
                errorMsg: '订单不存在',
                data: null,
                total: null,
              },
            }
          : orderBody(),
    });
    const result = await runScene(
      fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 101 的秒杀券',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );
    expect(result.run.status).toBe('awaiting_confirmation');
    const proposal = await singleProposal(fixture, result.runId);

    const decision = await fixture.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: TEST_USER_TOKEN,
    });

    expect(decision.proposalStatus).toBe('executed');
    expect(decision.run.status).toBe('completed');
    const post = java.requests.filter(
      (request) =>
        request.method === 'POST' &&
        request.path === '/voucher-order/seckill/202',
    );
    expect(post).toHaveLength(1);
    expect(post[0]?.idempotencyKey).toBe(proposal.idempotencyKey);
    expect(
      java.requests.filter((request) =>
        request.path.startsWith('/voucher-order/9'),
      ),
    ).toHaveLength(2);

    const output = seckillBuyResultSchema.parse(decision.run.output);
    expect(output).toMatchObject({
      outcome: 'order_accepted',
      voucherId: '202',
      orderId: '9001',
      idempotencyKey: proposal.idempotencyKey,
      persistence: 'persisted',
      reconciliation: { attempts: 2, status: 'confirmed', lastError: null },
    });
    expect(output.order).toMatchObject({
      orderId: '9001',
      status: 1,
      statusLabel: '未支付',
    });
    expect(output.summary).toContain('未支付');

    await expect(
      fixture.runtime.decideProposal({
        proposalId: proposal.proposalId,
        decision: 'approve',
        authToken: TEST_USER_TOKEN,
      }),
    ).rejects.toThrow(/ownership conflict|cannot approve executed proposal/);
    expect(
      java.requests.filter((request) => request.method === 'POST'),
    ).toHaveLength(1);
  });

  it('rejects an ineligible precheck before a proposal exists', async () => {
    const { java, fixture } = createHarness({
      precheck: precheck({ hasBought: true }),
    });
    const result = await runScene(
      fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 101 的秒杀券',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('seckill_ineligible');
    expect(result.run.errorMessage).toContain('already_purchased');
    expect(await fixture.runtime.listProposals(result.runId)).toEqual([]);
    expect(
      java.requests.filter((request) => request.method === 'POST'),
    ).toHaveLength(0);
  });

  it('names every blocking eligibility reason', () => {
    const eligibility = evaluateSeckillEligibility({
      precheck: {
        stock: 0,
        inWindow: false,
        beginTime: NOW + 1_000,
        endTime: NOW - 1_000,
        hasBought: true,
        serverTime: NOW,
        rateLimitRemainingPermits: 0,
      },
    });
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasons.map((reason) => reason.code)).toEqual([
      'seckill_not_started',
      'seckill_ended',
      'stock_exhausted',
      'already_purchased',
    ]);
    expect(eligibility.warnings.map((warning) => warning.code)).toEqual([
      'token_bucket_depleted',
    ]);
  });

  it('keeps a transport timeout after send uncertain and reconciles via the order read', async () => {
    const { java, fixture } = createHarness({
      buy: () => {
        throw new Error('socket hang up after send');
      },
      myOrders: () => ok([orderData()], 1),
    });
    const result = await runScene(
      fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 101 的秒杀券',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );
    const proposal = await singleProposal(fixture, result.runId);

    const decision = await fixture.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: TEST_USER_TOKEN,
    });
    expect(decision.proposalStatus).toBe('effect_may_have_completed');
    expect(decision.run.status).toBe('failed');
    expect(decision.run.errorCode).toBe('effect_may_have_completed');
    expect(decision.run.output).toMatchObject({ partial: true });
    const retry = await runScene(fixture.runtime, {
      sceneId: SECKILL_SCENE_ID, input: '帮我抢门店 101 的秒杀券 202', userId: TEST_USER_ID,
    }, { authToken: TEST_USER_TOKEN });
    expect(retry.run.errorCode).toBe('proposal_idempotency_conflict');
    expect(await fixture.runtime.listProposals(retry.runId)).toHaveLength(0);
    expect(
      java.requests.filter((request) => request.method === 'POST'),
    ).toHaveLength(1);

    await expect(
      fixture.runtime.decideProposal({
        proposalId: proposal.proposalId,
        decision: 'approve',
        authToken: TEST_USER_TOKEN,
      }),
    ).rejects.toThrow(
      /ownership conflict|cannot approve effect_may_have_completed proposal/,
    );
    expect(
      java.requests.filter((request) => request.method === 'POST'),
    ).toHaveLength(1);

    const reconciled = await fixture.tools.execute(
      SECKILL_RECONCILE_TOOL_NAME,
      { voucherId: '202' },
      {
        runId: result.runId,
        userId: TEST_USER_ID,
        sceneId: SECKILL_SCENE_ID,
        turn: 1,
        authToken: TEST_USER_TOKEN,
      },
    );
    const card = seckillReconcileResultSchema.parse(reconciled.data);
    expect(card.status).toBe('confirmed');
    expect(card.order?.orderId).toBe('9001');
  });

  it('treats a success-false Java response carrying an order id as uncertain', async () => {
    const { java, fixture } = createHarness({
      buy: () => ({
        body: {
          success: false,
          errorMsg: '消息投递失败，结果不确定',
          data: '9002',
          total: null,
        },
      }),
    });
    const result = await runScene(
      fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 101 的秒杀券',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );
    const proposal = await singleProposal(fixture, result.runId);
    const decision = await fixture.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: TEST_USER_TOKEN,
    });

    expect(decision.proposalStatus).toBe('effect_may_have_completed');
    expect(decision.run.status).toBe('failed');
    expect(decision.run.errorCode).toBe('effect_may_have_completed');
    expect(decision.run.errorMessage).toContain('9002');
    expect(
      java.requests.filter((request) => request.method === 'POST'),
    ).toHaveLength(1);
  });

  it('reports accepted-but-not-persisted truthfully instead of claiming success', async () => {
    const { fixture } = createHarness({
      buy: () => ok('9003'),
      orderRead: () => ({
        body: {
          success: false,
          errorMsg: '订单不存在',
          data: null,
          total: null,
        },
      }),
    });
    const result = await runScene(
      fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 101 的秒杀券',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );
    const proposal = await singleProposal(fixture, result.runId);
    const decision = await fixture.runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: TEST_USER_TOKEN,
    });

    expect(decision.run.status).toBe('completed');
    const output = seckillBuyResultSchema.parse(decision.run.output);
    expect(output).toMatchObject({
      orderId: '9003',
      persistence: 'accepted_pending_persistence',
      order: null,
      reconciliation: { attempts: 2, status: 'pending', lastError: null },
    });
    expect(output.summary).toContain('异步落库尚未确认');
  });

  it('never calls Java without an authenticated user token', async () => {
    const { java, fixture } = createHarness();
    const result = await runScene(fixture.runtime, {
      sceneId: SECKILL_SCENE_ID,
      input: '帮我抢门店 101 的秒杀券',
      userId: TEST_USER_ID,
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('seckill_auth_required');
    expect(java.requests).toHaveLength(0);
    expect(await fixture.runtime.listProposals(result.runId)).toEqual([]);
  });

  it('rejects conflicting metadata instead of silently choosing one shop', async () => {
    const { java, fixture } = createHarness();
    const result = await runScene(
      fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 102 的秒杀券',
        userId: TEST_USER_ID,
        metadata: { shopId: '101' },
      },
      { authToken: TEST_USER_TOKEN },
    );

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('seckill_input_conflict');
    expect(java.requests).toHaveLength(0);
    expect(await fixture.runtime.listProposals(result.runId)).toEqual([]);
  });

  it('cites a real 64-hex voucher rule hash and gaps on an unavailable wiki', async () => {
    const queries: Array<{ query: string; shopId: string }> = [];
    const cited = createHarness({
      knowledge: {
        async searchWithEvidence(query, filter) {
          queries.push({ query, shopId: filter.shopId });
          return {
            status: 'ok',
            shopId: filter.shopId,
            query,
            docVersionHash: HASH,
            slices: [
              {
                sliceId: 'slice-1',
                sourceType: 'voucher_rule',
                sourceIds: ['202'],
                content: '每人限购一张；不可兑换现金',
                dimensions: ['rules'],
                docVersionHash: HASH,
                score: 1,
              },
            ],
          };
        },
      },
    });
    const result = await runScene(
      cited.fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 101 的秒杀券',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );
    expect(result.run.status).toBe('awaiting_confirmation');
    const proposal = await singleProposal(cited.fixture, result.runId);
    const arguments_ = seckillBuyInputSchema.parse(proposal.arguments);
    expect(arguments_.card.knowledge).toMatchObject({
      status: 'cited',
      docVersionHash: HASH,
    });
    expect(queries[0]?.shopId).toBe('101');

    const gapped = createHarness({
      knowledge: {
        async searchWithEvidence(query, filter) {
          return {
            status: 'unavailable',
            shopId: filter.shopId,
            query,
            gapReason: 'shop_wiki_not_indexed',
          };
        },
      },
    });
    const gapResult = await runScene(
      gapped.fixture.runtime,
      {
        sceneId: SECKILL_SCENE_ID,
        input: '帮我抢门店 101 的秒杀券',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );
    const gapProposal = await singleProposal(gapped.fixture, gapResult.runId);
    const gapArguments = seckillBuyInputSchema.parse(gapProposal.arguments);
    expect(gapArguments.card.knowledge).toEqual({
      status: 'gap',
      gapReason: 'shop_wiki_not_indexed',
    });
  });
});
