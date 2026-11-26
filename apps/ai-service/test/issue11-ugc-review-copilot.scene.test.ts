import type { ActionProposal, AiRunRequest } from '@dianping/contracts';
import { describe, expect, it } from 'vitest';

import {
  createUgcReviewCopilotScene,
  createUgcReviewCopilotTools,
  reviewContextCardSchema,
  ugcReviewReceiptSchema,
  type ReviewContextCard,
} from '../src/scenes/ugc-review-copilot/index.js';
import { TEST_USER_ID, TEST_USER_TOKEN } from './fixtures.js';
import {
  createIssue11JavaBridge,
  type CapturedIssue11Request,
  type Issue11JavaResult,
} from './issue11-fixtures.js';
import {
  createSceneRuntime,
  runScene,
  submittedOutput,
} from './scene-fixtures.js';

const ORDER_REDEEMED = {
  id: '9001',
  userId: TEST_USER_ID,
  voucherId: '201',
  payType: 2,
  status: 3,
  createTime: '2026-11-20T10:00:00',
  payTime: '2026-11-20T10:01:00',
  useTime: '2026-11-21T19:00:00',
  refundTime: null,
  updateTime: '2026-11-21T19:00:00',
} as const;

const ORDER_PAID = {
  ...ORDER_REDEEMED,
  id: '9002',
  status: 2,
  useTime: null,
  updateTime: '2026-11-20T10:01:00',
} as const;

const ORDER_OTHER_SHOP = {
  ...ORDER_REDEEMED,
  id: '9003',
  voucherId: '299',
} as const;

const VOUCHER_201 = {
  id: '201',
  shopId: '101',
  title: '100元杭帮菜代金券',
  subTitle: '全时段可用',
  rules: '每桌限用一张；不可兑换现金',
  payValue: 8800,
  actualValue: 10000,
  type: 0,
  status: 1,
  stock: null,
  beginTime: null,
  endTime: null,
  createTime: null,
  updateTime: null,
} as const;

const SHOP_101 = {
  id: '101',
  name: '运河里杭帮菜',
  typeId: '1',
  images: '/imgs/shop/101.jpg',
  area: '运河上街',
  address: '台州路18号',
  x: 120.15012,
  y: 30.3341,
  avgPrice: 96,
  sold: 1820,
  comments: 428,
  score: 48,
  openHours: '10:30-21:30',
} as const;

const REVIEW_REQUEST: AiRunRequest = {
  sceneId: 'ugc.review_copilot',
  input: '帮我写篇不吹不黑的探店笔记',
  userId: TEST_USER_ID,
  metadata: {
    shopId: '101',
    style: 'complaint',
    fragments: {
      dishes: ['东坡肉', '龙井虾仁'],
      complaints: ['周末等位久'],
    },
    images: ['/imgs/blogs/user-1.jpg'],
  },
};

function javaResult(data: unknown): Issue11JavaResult {
  return { body: { success: true, errorMsg: null, data, total: null } };
}

function ordersResult(
  data: readonly unknown[],
  total = data.length,
): Issue11JavaResult {
  return { body: { success: true, errorMsg: null, data, total } };
}

function createReviewFixture(
  handler: (request: CapturedIssue11Request) => Issue11JavaResult,
) {
  const java = createIssue11JavaBridge(handler);
  const fixture = createSceneRuntime({
    tools: createUgcReviewCopilotTools({ bridge: java.bridge }),
    scenes: [createUgcReviewCopilotScene()],
  });
  return { ...fixture, java };
}

function proposalOf(
  events: Parameters<typeof submittedOutput>[0],
): ActionProposal {
  const event = events.find(
    (candidate) => candidate.eventType === 'proposal_created',
  );
  if (event === undefined || event.eventType !== 'proposal_created') {
    throw new Error('proposal_created event is missing');
  }
  return event.payload;
}

function contextCardOf(
  events: Parameters<typeof submittedOutput>[0],
): ReviewContextCard {
  const event = events.find(
    (candidate) => candidate.eventType === 'tool.completed',
  );
  if (event === undefined || event.eventType !== 'tool.completed') {
    throw new Error('tool.completed event is missing');
  }
  return reviewContextCardSchema.parse(event.payload.result);
}

describe('ugc.review_copilot scene', () => {
  it('drafts without writing, then publishes exactly the approved draft once', async () => {
    const { runtime, java } = createReviewFixture((request) => {
      if (request.path === '/voucher-order/of/me') {
        return ordersResult([ORDER_REDEEMED]);
      }
      if (request.path === '/voucher/list/101')
        return javaResult([VOUCHER_201]);
      if (request.path === '/shop/101') return javaResult(SHOP_101);
      if (request.path === '/blog') return javaResult('7001');
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });

    const draftRun = await runScene(runtime, REVIEW_REQUEST, {
      authToken: TEST_USER_TOKEN,
    });
    expect(draftRun.run.status).toBe('awaiting_confirmation');
    expect(draftRun.run.sceneId).toBe('ugc.review_copilot');
    expect(
      java.requests.filter((request) => request.method === 'POST'),
    ).toHaveLength(0);
    expect(
      java.requests.find((request) => request.path === '/voucher-order/of/me')
        ?.authorization,
    ).toBe(TEST_USER_TOKEN);

    const card = contextCardOf(draftRun.events);
    expect(card.orderEvidence).toMatchObject({
      status: 'verified',
      verifiedPurchase: true,
      reason: 'verified',
      order: {
        orderId: '9001',
        voucherId: '201',
        status: 3,
        useTime: '2026-11-21T19:00:00',
      },
      counts: { consideredOrders: 1, redeemedOrders: 1, shopVouchers: 1 },
      truncated: false,
    });
    expect(card.draft.provenance.draftSource).toBe('deterministic_template');
    expect(card.draft.claims).toEqual({
      verifiedVisit: true,
      dishMentions: ['东坡肉', '龙井虾仁'],
    });

    const proposal = proposalOf(draftRun.events);
    expect(proposal.toolName).toBe('ugc_publish_blog');
    expect(proposal.riskLevel).toBe('reversible_write');
    expect(proposal.arguments).toMatchObject({
      shopId: '101',
      verifiedPurchase: true,
    });
    expect(proposal.idempotencyKey).toMatch(/^ugc-blog:[a-f0-9]{64}$/);

    const content = String(proposal.arguments['content']);
    expect(content).toContain('【真实核销·到店消费】');
    expect(content).toContain('东坡肉');
    expect(content).toContain('不太满意的点：周末等位久');
    expect(content).toContain('台州路18号');
    expect(content).toContain('评分：4.8 分');
    expect(content).not.toContain('9001');
    expect(content).not.toContain('201');

    const decision = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: TEST_USER_TOKEN,
    });
    expect(decision.proposalStatus).toBe('executed');
    expect(decision.run.status).toBe('completed');

    const posts = java.requests.filter(
      (request) => request.method === 'POST' && request.path === '/blog',
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({
      shopId: '101',
      title: proposal.arguments['title'],
      images: proposal.arguments['images'],
      content: proposal.arguments['content'],
    });

    const receipt = ugcReviewReceiptSchema.parse(
      submittedOutput(decision.events),
    );
    expect(receipt).toMatchObject({
      blogId: '7001',
      shopId: '101',
      verifiedPurchase: true,
      source: 'java:/blog',
    });
    expect(receipt.idempotency).toEqual({
      mode: 'explicit_uncertainty_guard',
      key: proposal.idempotencyKey,
    });

    const replay = await runScene(runtime, REVIEW_REQUEST, {
      authToken: TEST_USER_TOKEN,
    });
    expect(replay.run.status).toBe('failed');
    expect(replay.run.errorCode).toBe('proposal_idempotency_conflict');
    await expect(
      runtime.decideProposal({
        proposalId: proposal.proposalId,
        decision: 'approve',
        authToken: TEST_USER_TOKEN,
      }),
    ).rejects.toMatchObject({ code: 'run_ownership_conflict' });
    expect(
      java.requests.filter(
        (request) => request.method === 'POST' && request.path === '/blog',
      ),
    ).toHaveLength(1);
  });

  it('binds the user-edited draft into the immutable proposal verbatim', async () => {
    const edited = {
      title: '我自己的标题：三个菜的真实感受',
      content: '这是我改过的正文，只写我真实吃到的三道菜，没有加戏。',
      images: ['/imgs/blogs/edited.jpg'],
    };
    const { runtime, java } = createReviewFixture((request) => {
      if (request.path === '/voucher-order/of/me') {
        return ordersResult([ORDER_REDEEMED]);
      }
      if (request.path === '/voucher/list/101')
        return javaResult([VOUCHER_201]);
      if (request.path === '/shop/101') return javaResult(SHOP_101);
      if (request.path === '/blog') return javaResult('7002');
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });

    const draftRun = await runScene(
      runtime,
      {
        ...REVIEW_REQUEST,
        metadata: { ...REVIEW_REQUEST.metadata, draft: edited },
      },
      { authToken: TEST_USER_TOKEN },
    );
    expect(draftRun.run.status).toBe('awaiting_confirmation');

    const card = contextCardOf(draftRun.events);
    expect(card.draft).toMatchObject({
      title: edited.title,
      content: edited.content,
      images: edited.images.join(','),
      verifiedPurchase: true,
      provenance: { draftSource: 'user_draft_override' },
    });

    const proposal = proposalOf(draftRun.events);
    expect(proposal.arguments).toMatchObject({
      title: edited.title,
      content: edited.content,
      images: edited.images.join(','),
      verifiedPurchase: true,
    });

    const decision = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: TEST_USER_TOKEN,
    });
    expect(decision.run.status).toBe('completed');
    const post = java.requests.find(
      (request) => request.method === 'POST' && request.path === '/blog',
    );
    expect(post?.body).toEqual({
      shopId: '101',
      title: edited.title,
      content: edited.content,
      images: edited.images.join(','),
    });
  });

  it('keeps verifiedPurchase false for a paid but unredeemed order', async () => {
    const { runtime } = createReviewFixture((request) => {
      if (request.path === '/voucher-order/of/me') {
        return ordersResult([ORDER_PAID]);
      }
      if (request.path === '/voucher/list/101')
        return javaResult([VOUCHER_201]);
      if (request.path === '/shop/101') return javaResult(SHOP_101);
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });

    const draftRun = await runScene(runtime, REVIEW_REQUEST, {
      authToken: TEST_USER_TOKEN,
    });
    expect(draftRun.run.status).toBe('awaiting_confirmation');

    const card = contextCardOf(draftRun.events);
    expect(card.orderEvidence).toMatchObject({
      status: 'not_verified',
      verifiedPurchase: false,
      reason: 'no_redeemed_orders',
      order: null,
    });
    const proposal = proposalOf(draftRun.events);
    expect(proposal.arguments['verifiedPurchase']).toBe(false);
    expect(String(proposal.arguments['content'])).not.toContain('真实核销');
  });

  it('does not verify a redeemed order whose voucher belongs to another shop', async () => {
    const { runtime } = createReviewFixture((request) => {
      if (request.path === '/voucher-order/of/me') {
        return ordersResult([ORDER_OTHER_SHOP]);
      }
      if (request.path === '/voucher/list/101')
        return javaResult([VOUCHER_201]);
      if (request.path === '/shop/101') return javaResult(SHOP_101);
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });

    const draftRun = await runScene(runtime, REVIEW_REQUEST, {
      authToken: TEST_USER_TOKEN,
    });
    expect(contextCardOf(draftRun.events).orderEvidence).toMatchObject({
      status: 'not_verified',
      verifiedPurchase: false,
      reason: 'no_redeemed_order_for_shop',
    });
  });

  it('rejects order hints that are not owned, not redeemed, or for another shop', async () => {
    const { runtime } = createReviewFixture((request) => {
      if (request.path === '/voucher-order/of/me') {
        return ordersResult([ORDER_REDEEMED, ORDER_PAID, ORDER_OTHER_SHOP]);
      }
      if (request.path === '/voucher/list/101')
        return javaResult([VOUCHER_201]);
      if (request.path === '/shop/101') return javaResult(SHOP_101);
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });

    const cases = [
      { orderId: '9999', reason: 'order_hint_not_owned' },
      { orderId: '9002', reason: 'order_hint_not_redeemed' },
      { orderId: '9003', reason: 'order_hint_other_shop' },
    ] as const;

    for (const testCase of cases) {
      const result = await runScene(
        runtime,
        {
          ...REVIEW_REQUEST,
          metadata: { ...REVIEW_REQUEST.metadata, orderId: testCase.orderId },
        },
        { authToken: TEST_USER_TOKEN },
      );
      expect(result.run.status).toBe('awaiting_confirmation');
      expect(contextCardOf(result.events).orderEvidence).toMatchObject({
        status: 'not_verified',
        verifiedPurchase: false,
        reason: testCase.reason,
      });
    }
  });

  it('settles a lost publish acknowledgement as effect_may_have_completed without retrying', async () => {
    const { runtime, java } = createReviewFixture((request) => {
      if (request.path === '/voucher-order/of/me') {
        return ordersResult([ORDER_REDEEMED]);
      }
      if (request.path === '/voucher/list/101')
        return javaResult([VOUCHER_201]);
      if (request.path === '/shop/101') return javaResult(SHOP_101);
      if (request.path === '/blog') {
        return { body: null, failure: new Error('socket hang up') };
      }
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });

    const draftRun = await runScene(runtime, REVIEW_REQUEST, {
      authToken: TEST_USER_TOKEN,
    });
    const proposal = proposalOf(draftRun.events);

    const decision = await runtime.decideProposal({
      proposalId: proposal.proposalId,
      decision: 'approve',
      authToken: TEST_USER_TOKEN,
    });

    expect(decision.proposalStatus).toBe('effect_may_have_completed');
    expect(decision.run.status).toBe('failed');
    expect(decision.run.errorCode).toBe('effect_may_have_completed');
    expect(
      java.requests.filter(
        (request) => request.method === 'POST' && request.path === '/blog',
      ),
    ).toHaveLength(1);
  });

  it('refuses to publish when the payload no longer matches the approved hash', async () => {
    const { tools, java } = createReviewFixture((request) => {
      if (request.path === '/blog') return javaResult('7003');
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });

    await expect(
      tools.execute(
        'ugc_publish_blog',
        {
          shopId: '101',
          title: '被篡改的标题',
          content: '被篡改的正文',
          images: '',
          verifiedPurchase: true,
          draftHash: '0'.repeat(64),
        },
        {
          runId: '00000000-0000-4000-8000-000000000001',
          userId: TEST_USER_ID,
          sceneId: 'ugc.review_copilot',
          turn: 1,
          authToken: TEST_USER_TOKEN,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ugc_review_copilot_draft_binding_mismatch',
    });
    expect(java.requests).toHaveLength(0);
  });

  it('fails before drafting when the shop does not exist', async () => {
    const java = createIssue11JavaBridge(() => ({
      body: { success: false, errorMsg: '店铺不存在！！', data: null },
    }));
    const fixture = createSceneRuntime({
      tools: createUgcReviewCopilotTools({ bridge: java.bridge }),
      scenes: [createUgcReviewCopilotScene()],
    });

    const result = await runScene(fixture.runtime, REVIEW_REQUEST, {
      authToken: TEST_USER_TOKEN,
    });

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('ugc_review_copilot_shop_unavailable');
    expect(
      java.requests.filter((request) => request.method === 'POST'),
    ).toHaveLength(0);
  });

  it('requires at least one fragment instead of inventing a visit', async () => {
    const java = createIssue11JavaBridge(() => ({
      body: { success: true, errorMsg: null, data: SHOP_101 },
    }));
    const fixture = createSceneRuntime({
      tools: createUgcReviewCopilotTools({ bridge: java.bridge }),
      scenes: [createUgcReviewCopilotScene()],
    });

    const result = await runScene(
      fixture.runtime,
      {
        ...REVIEW_REQUEST,
        metadata: { shopId: '101' },
      },
      { authToken: TEST_USER_TOKEN },
    );

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('ugc_review_copilot_fragments_required');
    expect(java.requests).toHaveLength(0);
  });

  it('fails before calling Java when the request carries no token', async () => {
    const java = createIssue11JavaBridge(() => ({
      body: { success: true, errorMsg: null, data: SHOP_101 },
    }));
    const fixture = createSceneRuntime({
      tools: createUgcReviewCopilotTools({ bridge: java.bridge }),
      scenes: [createUgcReviewCopilotScene()],
    });

    const result = await runScene(fixture.runtime, REVIEW_REQUEST);

    expect(result.run.status).toBe('failed');
    expect(result.run.errorCode).toBe('ugc_review_copilot_auth_required');
    expect(java.requests).toHaveLength(0);
  });
});
