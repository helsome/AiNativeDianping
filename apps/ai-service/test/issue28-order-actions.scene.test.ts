import { PolicyGuard } from '@dianping/ai-core';
import { describe, expect, it } from 'vitest';

import { createOrderActionScene } from '../src/scenes/seckill-guarded-buy/order-action-scene.js';
import { createOrderActionTools } from '../src/scenes/seckill-guarded-buy/order-action-tool.js';
import {
  createOrderActionReconcileScene,
  createOrderActionReconcileTool,
} from '../src/scenes/support-troubleshoot/order-action-reconcile.js';
import {
  createUgcReviewCopilotScene,
  createUgcReviewCopilotTools,
} from '../src/scenes/ugc-review-copilot/index.js';
import { FIXED_TIME, TEST_USER_ID, TEST_USER_TOKEN } from './fixtures.js';
import { createFakeJavaBridge, createSceneRuntime, runScene } from './scene-fixtures.js';

const orderId = '9001';
const time = '2026-01-01T00:00:00';
const root = `/voucher-order/${orderId}`;
const voucher = {
  id: '202', shopId: '101', title: '杭州代金券', payValue: 2900, actualValue: 5000, type: 1,
  rules: '到店消费时核销',
};

function fixture(options: { initialStatus?: number; own?: boolean; loss?: 'socket' | 'http'; ambiguous?: boolean } = {}) {
  let status = options.initialStatus ?? 1;
  const order = () => ({
    id: orderId, userId: options.own === false ? '3' : TEST_USER_ID, voucherId: voucher.id,
    payType: 1, status, createTime: time, updateTime: time,
    useTime: status === 3 ? time : null, refundTime: status === 6 ? time : null,
  });
  const ok = (data: unknown) => ({ body: { success: true, data } });
  const java = createFakeJavaBridge(request => {
    if (request.path === '/voucher-order/of/me') {
      return ok(options.ambiguous ? [order(), { ...order(), id: '9002' }] : [order()]);
    }
    if (request.method === 'GET' && request.path === root) return ok(order());
    if (request.method === 'GET' && request.path === `${root}/voucher`) {
      return ok({
        order: order(), voucher,
        inventory: status === 6
          ? { mysqlStock: 4, committedRefundVersion: '1', redisStock: 4, appliedRefundVersion: '1' }
          : { mysqlStock: 3, committedRefundVersion: '0', redisStock: 3, appliedRefundVersion: '0' },
      });
    }
    if (request.method === 'POST' && request.path === `${root}/refund`) {
      status = 6;
      if (options.loss === 'socket') throw new TypeError('socket closed');
      if (options.loss === 'http') return { status: 504, body: { success: false } };
      return ok(order());
    }
    if (request.method === 'POST' && request.path === `${root}/redeem`) {
      status = 3;
      return ok(order());
    }
    throw new Error(`Unexpected Java call ${request.method} ${request.path}`);
  });
  const engine = createSceneRuntime({
    scenes: [
      createUgcReviewCopilotScene(), createOrderActionScene('refund'),
      createOrderActionScene('redeem'), createOrderActionReconcileScene(),
    ],
    tools: [
      ...createOrderActionTools(java.bridge, () => new Date(FIXED_TIME)),
      createOrderActionReconcileTool(java.bridge),
      ...createUgcReviewCopilotTools({ bridge: java.bridge }),
    ],
  });
  const start = (input: string, metadata?: Record<string, unknown>) =>
    runScene(engine.runtime, { input, userId: TEST_USER_ID, ...(metadata === undefined ? {} : { metadata }) },
      { authToken: TEST_USER_TOKEN });
  async function proposal(runId: string) {
    const pending = await engine.runtime.listProposals(runId);
    expect(pending).toHaveLength(1);
    if (pending[0] === undefined) throw new Error('proposal absent');
    return pending[0];
  }
  const approve = (proposalId: string) =>
    engine.runtime.decideProposal({ proposalId, decision: 'approve', authToken: TEST_USER_TOKEN });
  const writes = () => java.requests.filter(request => request.method !== 'GET');
  return { engine, start, proposal, approve, writes, java };
}

describe('guarded voucher after-sale actions', () => {
  it('resolves one recent owned order and waits for confirmation before refunding', async () => {
    const test = fixture();
    const run = await test.start('帮我退掉刚才那张券');
    expect(run.run.sceneId).toBe('seckill.order_refund');
    expect(run.run.status).toBe('awaiting_confirmation');
    expect(test.writes()).toEqual([]);
    const proposal = await test.proposal(run.runId);
    expect(proposal.expiresAt).toBeTruthy();
    expect(proposal.arguments).toMatchObject({
      action: 'refund', orderId, voucherTitle: voucher.title,
      catalogPayValueCents: 2900, paidAmountCents: null,
      reconcile: { sceneId: 'support.order_action_reconcile', metadata: { orderId } },
    });

    const policy = new PolicyGuard({ tools: test.engine.tools.policies() });
    await expect(policy.beforeToolCall({ name: proposal.toolName, arguments: proposal.arguments }, {
      userId: TEST_USER_ID, sceneId: 'seckill.order_refund', directToolUse: true,
      allowedTools: [proposal.toolName], grantedPermissions: ['financial_write'],
    })).rejects.toMatchObject({ code: 'hitl_required' });

    const decided = await test.approve(proposal.proposalId);
    expect(decided.proposalStatus).toBe('executed');
    expect(decided.run.output).toMatchObject({ action: 'refund', orderId, status: 6, review: null });
    expect(test.writes()).toEqual([expect.objectContaining({
      path: `${root}/refund`, idempotencyKey: expect.stringMatching(/^[a-f\d]{64}$/),
    })]);
  });

  it.each([
    { initialStatus: 3, expected: '已核销' },
    { initialStatus: 6, expected: '已退款' },
    { own: false, expected: '查不到' },
    { ambiguous: true, expected: '指定' },
  ])('rejects ineligible or unresolved orders before proposal creation ($expected)', async ({ expected, ...options }) => {
    const test = fixture(options);
    const input = options.ambiguous ? '帮我退掉刚才那张券' : `退款订单 #${orderId}`;
    const response = await test.start(input);
    expect(response.run.status).toBe('failed');
    expect(response.run.errorMessage).toContain(expected);
    expect(await test.engine.runtime.listProposals(response.runId)).toEqual([]);
    expect(test.writes()).toEqual([]);
  });

  it.each(['socket', 'http'] as const)('settles a lost %s response and reconciles without retrying the write', async loss => {
    const test = fixture({ loss });
    const run = await test.start(`退款订单 #${orderId}`);
    const proposal = await test.proposal(run.runId);
    const decision = await test.approve(proposal.proposalId);
    expect(decision.proposalStatus).toBe('effect_may_have_completed');
    expect(decision.run.errorMessage).toContain('查询订单并对账');
    await expect(test.approve(proposal.proposalId)).rejects.toMatchObject({ status: 409 });

    const checked = await test.start(`查询订单并对账 #${orderId}`);
    expect(checked.run.sceneId).toBe('support.order_action_reconcile');
    expect(checked.run.output).toMatchObject({
      result: { result: { status: 6, stock: { state: 'caught_up', mysqlStock: 4, redisStock: 4 } } },
    });
    expect(test.writes()).toHaveLength(1);
  });

  it('routes a redemption away from the review scene and gives a verified-review target', async () => {
    const test = fixture();
    const response = await test.start(`核销订单 #${orderId}`);
    expect(response.run.sceneId).toBe('seckill.order_redeem');
    expect(test.writes()).toHaveLength(0);
    const proposal = await test.proposal(response.runId);
    const approved = await test.approve(proposal.proposalId);
    expect(approved.run.output).toMatchObject({
      action: 'redeem', status: 3,
      review: { sceneId: 'ugc.review_copilot', metadata: { orderId, shopId: '101' } },
    });
    expect(test.writes()).toHaveLength(1);
  });
});
