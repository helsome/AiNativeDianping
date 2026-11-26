import { describe, expect, it } from 'vitest';

import {
  AiRuntime,
  DeterministicMockProvider,
  InMemoryRuntimeLedger,
  ModelGateway,
  PolicyGuard,
  SceneRegistry,
  TypedToolRegistry,
  type KnowledgeEvidencePort,
  type MemoryRecallPort,
  type DeterministicMockStep,
} from '@dianping/ai-core';

import {
  createSupportTroubleshootScene,
  createSupportTroubleshootTools,
  SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
  SUPPORT_RATE_LIMIT_TOOL_NAME,
  SUPPORT_SCENE_ID,
  SUPPORT_VOUCHER_RULES_TOOL_NAME,
  supportOrderDiagnosisResultSchema,
  supportRateLimitStatusSchema,
  supportRuleSearchResultSchema,
  supportTroubleshootOutputSchema,
  type SelfIdentifierResolver,
  type SupportTroubleshootDeps,
} from '../src/scenes/support-troubleshoot/index.js';
import {
  FIXED_TIME,
  TEST_USER_ID,
  TEST_USER_TOKEN,
  sequenceUuid,
} from './fixtures.js';
import {
  createFakeJavaBridge,
  runScene,
  submittedOutput,
  type FakeJavaResult,
} from './scene-fixtures.js';

const HASH = 'b'.repeat(64);
const SELF_PHONE = '13800001234';

function ok(data: unknown, total: number | null = null): FakeJavaResult {
  return { body: { success: true, errorMsg: null, data, total } };
}

function orderBody(overrides: Record<string, unknown> = {}): FakeJavaResult {
  return ok({
    id: '9001',
    userId: TEST_USER_ID,
    voucherId: '202',
    payType: 1,
    status: 2,
    createTime: '2026-01-01T00:00:00',
    payTime: '2026-01-01T00:05:00',
    useTime: null,
    refundTime: null,
    updateTime: '2026-01-01T00:05:00',
    ...overrides,
  });
}

function precheck(overrides: Record<string, unknown> = {}): FakeJavaResult {
  return ok({
    voucherId: '202',
    stock: 0,
    inWindow: false,
    beginTime: Date.parse(FIXED_TIME) - 86_400_000,
    endTime: Date.parse(FIXED_TIME) - 1_000,
    hasBought: true,
    rateLimitPermitsPerSecond: 5,
    rateLimitRemainingPermits: 0,
    rateLimitWindowMillis: 1_000,
    serverTime: Date.parse(FIXED_TIME),
    ...overrides,
  });
}

function rateLimitBody(identifier = SELF_PHONE): FakeJavaResult {
  return ok({
    identifier,
    oneLevelLimited: true,
    oneLevelRemainingSeconds: 42,
    twoLevelLimited: false,
    twoLevelRemainingSeconds: 0,
    smsCodeCountLast5Minutes: 3,
  });
}

function supportOutput(overrides: Record<string, unknown> = {}) {
  return {
    answer: '当前账号的短信验证码仍在冷却中，请等待 42 秒后再试。',
    topic: 'sms_rate_limit',
    findings: [
      {
        code: 'sms_one_level_cooldown',
        message: '一级冷却剩余 42 秒',
        severity: 'warning',
      },
    ],
    rateLimit: {
      status: 'ok',
      identifierMasked: '138****1234',
      oneLevelLimited: true,
      oneLevelRemainingSeconds: 42,
      twoLevelLimited: false,
      twoLevelRemainingSeconds: 0,
      smsCodeCountLast5Minutes: 3,
      checkedAt: FIXED_TIME,
    },
    order: null,
    eligibility: null,
    evidence: [],
    evidenceGap: null,
    nextSteps: ['等待冷却结束后重新发送验证码'],
    ...overrides,
  };
}

function createSupportRuntime(options: {
  java: ReturnType<typeof createFakeJavaBridge>;
  tools: SupportTroubleshootDeps;
  responses: readonly DeterministicMockStep[];
  knowledge?: KnowledgeEvidencePort;
  memory?: MemoryRecallPort;
}) {
  const provider = new DeterministicMockProvider({
    responses: options.responses,
  });
  const uuid = sequenceUuid();
  const route = { provider: 'deterministic', model: 'test-model' };
  const gateway = new ModelGateway({
    providers: { deterministic: provider },
    routing: {
      fast: route,
      balanced: route,
      reasoning: route,
      deterministic: route,
    },
  });
  const tools = new TypedToolRegistry().registerAll(
    createSupportTroubleshootTools(options.tools),
  );
  const scenes = new SceneRegistry().registerAll([
    createSupportTroubleshootScene(),
  ]);
  const policy = new PolicyGuard({ tools: tools.policies() });
  const ledger = new InMemoryRuntimeLedger({
    now: () => Date.parse(FIXED_TIME),
    uuid,
  });
  const runtime = new AiRuntime({
    ledger,
    scenes,
    tools,
    policy,
    gateway,
    clock: () => new Date(FIXED_TIME),
    uuid,
    ...(options.knowledge === undefined
      ? {}
      : { knowledge: options.knowledge }),
    ...(options.memory === undefined ? {} : { memory: options.memory }),
  });
  return { runtime, tools, scenes, provider };
}

function toolContext(authToken: string | null = TEST_USER_TOKEN) {
  return {
    runId: '00000000-0000-4000-8000-000000000001',
    userId: TEST_USER_ID,
    sceneId: SUPPORT_SCENE_ID,
    turn: 1,
    ...(authToken === null ? {} : { authToken }),
  };
}

describe('support.troubleshoot scene', () => {
  it('mounts only read tools and never a seckill write', () => {
    const scene = createSupportTroubleshootScene();
    expect(scene.strategy).toBe('grounded_agent_loop');
    expect(scene.allowedTools).toEqual([
      SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      SUPPORT_RATE_LIMIT_TOOL_NAME,
      SUPPORT_VOUCHER_RULES_TOOL_NAME,
    ]);

    const java = createFakeJavaBridge(() => {
      throw new Error('no Java expected');
    });
    const tools = new TypedToolRegistry().registerAll(
      createSupportTroubleshootTools({ bridge: java.bridge }),
    );
    const mounted = tools.list(scene.allowedTools);
    expect(mounted.map((tool) => tool.name)).toEqual(scene.allowedTools);
    expect(mounted.every((tool) => tool.permission === 'read')).toBe(true);
    expect(mounted.map((tool) => tool.requiresAuth)).toEqual([
      true,
      true,
      undefined,
    ]);
    expect(scene.policy.requireHitlFor).toEqual(['financial_write']);
  });

  it('reads only the authenticated identifier supplied by the trusted resolver', async () => {
    const java = createFakeJavaBridge((request) => {
      if (request.path === '/internal/user/rate-limit-status') {
        return rateLimitBody();
      }
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });
    const resolverCalls: Array<{ authToken: string; userId: string }> = [];
    const resolveSelfIdentifier: SelfIdentifierResolver = async (input) => {
      resolverCalls.push(input);
      return { status: 'resolved', identifier: SELF_PHONE };
    };
    const { tools } = createSupportRuntime({
      java,
      responses: [],
      tools: { bridge: java.bridge, resolveSelfIdentifier },
    });

    const result = await tools.execute(
      SUPPORT_RATE_LIMIT_TOOL_NAME,
      {},
      toolContext(),
    );
    expect(resolverCalls).toEqual([
      { authToken: TEST_USER_TOKEN, userId: TEST_USER_ID },
    ]);
    expect(java.requests).toHaveLength(1);
    expect(java.requests[0]).toMatchObject({
      method: 'GET',
      path: '/internal/user/rate-limit-status',
      query: { identifier: SELF_PHONE },
    });
    const status = supportRateLimitStatusSchema.parse(result.data);
    expect(status).toMatchObject({
      status: 'ok',
      identifierMasked: '138****1234',
      oneLevelLimited: true,
      oneLevelRemainingSeconds: 42,
      twoLevelLimited: false,
      twoLevelRemainingSeconds: 0,
      smsCodeCountLast5Minutes: 3,
    });
    expect(result.content).not.toContain(SELF_PHONE);

    await expect(
      tools.execute(
        SUPPORT_RATE_LIMIT_TOOL_NAME,
        { identifier: '13900000000' },
        toolContext(),
      ),
    ).rejects.toThrow();
    expect(java.requests).toHaveLength(1);
  });

  it('rejects a cooldown response that names another identifier', async () => {
    const java = createFakeJavaBridge((request) => {
      if (request.path === '/internal/user/rate-limit-status') {
        return rateLimitBody('13900000000');
      }
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });
    const { tools } = createSupportRuntime({
      java,
      responses: [],
      tools: {
        bridge: java.bridge,
        resolveSelfIdentifier: async () => ({
          status: 'resolved',
          identifier: SELF_PHONE,
        }),
      },
    });

    const result = await tools.execute(
      SUPPORT_RATE_LIMIT_TOOL_NAME,
      {},
      toolContext(),
    );
    expect(supportRateLimitStatusSchema.parse(result.data)).toMatchObject({
      status: 'unavailable',
      reason: 'self_scope_mismatch',
    });
  });

  it('never queries the internal cooldown route with the default Java profile resolver', async () => {
    const java = createFakeJavaBridge((request) => {
      if (request.path === '/user/me') {
        return ok({ id: TEST_USER_ID, nickName: 'tester', icon: '' });
      }
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });
    const { tools } = createSupportRuntime({
      java,
      responses: [],
      tools: { bridge: java.bridge },
    });

    const result = await tools.execute(
      SUPPORT_RATE_LIMIT_TOOL_NAME,
      {},
      toolContext(),
    );
    expect(java.requests.map((request) => request.path)).toEqual(['/user/me']);
    expect(supportRateLimitStatusSchema.parse(result.data)).toMatchObject({
      status: 'unavailable',
      reason: 'self_identifier_unsupported',
      detail: 'java_user_profile_exposes_no_login_identifier',
    });
  });

  it('reports missing authentication without calling Java', async () => {
    const java = createFakeJavaBridge(() => {
      throw new Error('no Java expected');
    });
    const { tools } = createSupportRuntime({
      java,
      responses: [],
      tools: { bridge: java.bridge },
    });

    const result = await tools.execute(
      SUPPORT_RATE_LIMIT_TOOL_NAME,
      {},
      toolContext(null),
    );
    expect(java.requests).toHaveLength(0);
    expect(supportRateLimitStatusSchema.parse(result.data)).toMatchObject({
      status: 'unavailable',
      reason: 'auth_required',
    });
    await expect(
      tools.execute(
        SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
        { orderId: '9001' },
        toolContext(null),
      ),
    ).rejects.toMatchObject({ code: 'support_auth_required' });
  });

  it('diagnoses an own order with read-only Java status', async () => {
    const java = createFakeJavaBridge((request) => {
      if (request.path === '/voucher-order/9001') return orderBody();
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });
    const { tools } = createSupportRuntime({
      java,
      responses: [],
      tools: { bridge: java.bridge },
    });

    const result = await tools.execute(
      SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      { orderId: '9001' },
      toolContext(),
    );
    expect(java.requests).toHaveLength(1);
    expect(java.requests[0]).toMatchObject({
      method: 'GET',
      path: '/voucher-order/9001',
      authorization: TEST_USER_TOKEN,
    });
    const diagnosis = supportOrderDiagnosisResultSchema.parse(result.data);
    expect(diagnosis).toMatchObject({ status: 'ok' });
    expect(diagnosis.order).toMatchObject({
      orderId: '9001',
      status: 2,
      statusLabel: '已支付',
    });
    expect(diagnosis.findings).toContainEqual({
      code: 'order_paid',
      message: '订单 9001 已支付，可到店核销',
      severity: 'info',
    });
  });

  it('explains why a voucher cannot be bought from explicit eligibility reasons', async () => {
    const java = createFakeJavaBridge((request) => {
      if (request.path === '/voucher/list/101') {
        return ok([
          {
            id: '202',
            shopId: '101',
            title: '限时秒杀50元券',
            subTitle: '演示环境有效秒杀券',
            rules: '每人限购一张',
            payValue: 2_990,
            actualValue: 5_000,
            type: 1,
          },
        ]);
      }
      if (request.path === '/voucher/seckill/precheck/202') return precheck();
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });
    const { tools } = createSupportRuntime({
      java,
      responses: [],
      tools: { bridge: java.bridge },
    });

    const result = await tools.execute(
      SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      { shopId: '101' },
      toolContext(),
    );
    const diagnosis = supportOrderDiagnosisResultSchema.parse(result.data);
    expect(diagnosis.status).toBe('ok');
    expect(diagnosis.eligibility).toMatchObject({
      voucherId: '202',
      title: '限时秒杀50元券',
      eligible: false,
      hasBought: true,
      stock: 0,
      inWindow: false,
    });
    expect(diagnosis.eligibility?.reasons.map((reason) => reason.code)).toEqual(
      ['seckill_ended', 'stock_exhausted', 'already_purchased'],
    );
    expect(
      diagnosis.findings.every(
        (finding) =>
          finding.severity !== 'info' || finding.code.startsWith('order_'),
      ),
    ).toBe(true);
    expect(
      java.requests.filter((request) => request.method !== 'GET'),
    ).toHaveLength(0);
  });

  it('cites a genuine 64-hex rule hash and reports honest evidence gaps', async () => {
    const queries: string[] = [];
    const java = createFakeJavaBridge(() => {
      throw new Error('no Java expected');
    });
    const cited = createSupportRuntime({
      java,
      responses: [],
      tools: {
        bridge: java.bridge,
        knowledge: {
          async searchWithEvidence(query, filter) {
            queries.push(`${filter.shopId}:${query}`);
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
                  content: '仅限周末使用；不可兑换现金',
                  dimensions: ['rules'],
                  docVersionHash: HASH,
                  score: 1,
                },
              ],
            };
          },
        },
      },
    });
    const citedResult = await cited.tools.execute(
      SUPPORT_VOUCHER_RULES_TOOL_NAME,
      { shopId: '101', voucherId: '202', question: '周末能用吗' },
      toolContext(),
    );
    const citedCard = supportRuleSearchResultSchema.parse(citedResult.data);
    expect(citedCard).toMatchObject({
      status: 'cited',
      shopId: '101',
      voucherId: '202',
      docVersionHash: HASH,
    });
    expect(queries).toEqual(['101:优惠券 202 周末能用吗 使用规则']);
    expect(java.requests).toHaveLength(0);

    const gapped = createSupportRuntime({
      java,
      responses: [],
      tools: {
        bridge: java.bridge,
        knowledge: {
          async searchWithEvidence(query, filter) {
            return {
              status: 'unavailable',
              shopId: filter.shopId,
              query,
              gapReason: 'no_matching_evidence',
            };
          },
        },
      },
    });
    const gapResult = await gapped.tools.execute(
      SUPPORT_VOUCHER_RULES_TOOL_NAME,
      { shopId: '101', question: '周末能用吗' },
      toolContext(),
    );
    expect(supportRuleSearchResultSchema.parse(gapResult.data)).toMatchObject({
      status: 'gap',
      gapReason: 'no_matching_evidence',
    });

    const invalid = createSupportRuntime({
      java,
      responses: [],
      tools: {
        bridge: java.bridge,
        knowledge: {
          async searchWithEvidence(query, filter) {
            return {
              status: 'ok',
              shopId: filter.shopId,
              query,
              docVersionHash: 'not-a-hash',
              slices: [],
            };
          },
        },
      },
    });
    const invalidResult = await invalid.tools.execute(
      SUPPORT_VOUCHER_RULES_TOOL_NAME,
      { shopId: '101', question: '周末能用吗' },
      toolContext(),
    );
    expect(
      supportRuleSearchResultSchema.parse(invalidResult.data),
    ).toMatchObject({
      status: 'gap',
      gapReason: 'invalid_doc_version_hash',
    });
  });

  it('runs the real grounded loop and returns the self-scoped cooldown answer', async () => {
    const java = createFakeJavaBridge((request) => {
      if (request.path === '/internal/user/rate-limit-status') {
        return rateLimitBody();
      }
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });
    const resolverCalls: string[] = [];
    const { runtime, provider } = createSupportRuntime({
      java,
      tools: {
        bridge: java.bridge,
        resolveSelfIdentifier: async ({ authToken }) => {
          resolverCalls.push(authToken);
          return { status: 'resolved', identifier: SELF_PHONE };
        },
      },
      responses: [
        {
          toolCalls: [
            {
              id: '00000000-0000-4000-8000-000000000101',
              name: SUPPORT_RATE_LIMIT_TOOL_NAME,
              arguments: {},
            },
          ],
        },
        {
          toolCalls: [
            {
              id: '00000000-0000-4000-8000-000000000102',
              name: 'submit_structured_result',
              arguments: supportOutput(),
            },
          ],
        },
      ],
    });

    const result = await runScene(
      runtime,
      {
        sceneId: SUPPORT_SCENE_ID,
        input: '为什么收不到验证码？',
        userId: TEST_USER_ID,
        metadata: { identifier: '13900000000' },
      },
      { authToken: TEST_USER_TOKEN },
    );

    expect(result.run.status).toBe('completed');
    const output = supportTroubleshootOutputSchema.parse(
      submittedOutput(result.events),
    );
    expect(output.topic).toBe('sms_rate_limit');
    expect(output.rateLimit).toMatchObject({
      status: 'ok',
      identifierMasked: '138****1234',
      oneLevelRemainingSeconds: 42,
    });
    expect(output.evidence).toEqual([]);
    expect(provider.callCount).toBe(2);
    expect(resolverCalls).toEqual([TEST_USER_TOKEN]);
    expect(java.requests).toHaveLength(1);
    expect(java.requests[0]?.query).toEqual({ identifier: SELF_PHONE });
    expect(
      result.events
        .filter((event) => event.eventType === 'tool.started')
        .map((event) => {
          const payload = event.payload as { toolName?: string };
          return payload.toolName;
        }),
    ).toEqual([SUPPORT_RATE_LIMIT_TOOL_NAME, 'submit_structured_result']);
  });

  it('runs the real grounded loop and cites only the tool-returned rule hash', async () => {
    const java = createFakeJavaBridge(() => {
      throw new Error('no Java expected');
    });
    const queries: string[] = [];
    const knowledge: KnowledgeEvidencePort = {
      async searchWithEvidence(query, filter) {
        if (filter.shopId !== '101') throw new Error('unexpected shop');
        queries.push(query);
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
              content: '仅限周末使用；不可兑换现金',
              dimensions: ['rules'],
              docVersionHash: HASH,
              score: 1,
            },
          ],
        };
      },
    };
    const { runtime, provider, tools } = createSupportRuntime({
      java,
      knowledge,
      tools: { bridge: java.bridge, knowledge },
      responses: [
        {
          toolCalls: [
            {
              id: '00000000-0000-4000-8000-000000000201',
              name: SUPPORT_VOUCHER_RULES_TOOL_NAME,
              arguments: {
                shopId: '101',
                voucherId: '202',
                question: '周末能用吗',
              },
            },
          ],
        },
        {
          toolCalls: [
            {
              id: '00000000-0000-4000-8000-000000000202',
              name: 'submit_structured_result',
              arguments: supportOutput({
                topic: 'voucher_rules',
                rateLimit: null,
                evidence: [HASH],
                answer: '该券仅限周末使用，且不可兑换现金。',
                findings: [
                  {
                    code: 'voucher_rule_cited',
                    message: '规则来自已验证的门店知识',
                    severity: 'info',
                  },
                ],
                nextSteps: ['到店前确认使用时间'],
              }),
            },
          ],
        },
      ],
    });

    const result = await runScene(
      runtime,
      {
        sceneId: SUPPORT_SCENE_ID,
        input: '这张券周末能不能用？',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );

    expect(result.run.status).toBe('completed');
    const output = supportTroubleshootOutputSchema.parse(
      submittedOutput(result.events),
    );
    expect(output.topic).toBe('voucher_rules');
    expect(output.evidence).toEqual([HASH]);
    expect(output.evidenceGap).toBeNull();
    expect(provider.callCount).toBe(2);
    expect(queries).toEqual(['优惠券 202 周末能用吗 使用规则']);
    expect(java.requests).toHaveLength(0);
    const ruleTool = tools.get(SUPPORT_VOUCHER_RULES_TOOL_NAME);
    expect(ruleTool.permission).toBe('read');

    expect(
      supportTroubleshootOutputSchema.safeParse(
        supportOutput({ evidence: ['deadbeef'] }),
      ).success,
    ).toBe(false);
  });

  it('accepts an explicit evidence gap when the shop wiki has no matching rule', async () => {
    const java = createFakeJavaBridge(() => {
      throw new Error('no Java expected');
    });
    const knowledge: KnowledgeEvidencePort = {
      async searchWithEvidence(query, filter) {
        return {
          status: 'unavailable',
          shopId: filter.shopId,
          query,
          gapReason: 'no_matching_evidence',
        };
      },
    };
    const { runtime } = createSupportRuntime({
      java,
      knowledge,
      tools: { bridge: java.bridge, knowledge },
      responses: [
        {
          toolCalls: [
            {
              id: '00000000-0000-4000-8000-000000000301',
              name: SUPPORT_VOUCHER_RULES_TOOL_NAME,
              arguments: { shopId: '101', question: '周末能用吗' },
            },
          ],
        },
        {
          toolCalls: [
            {
              id: '00000000-0000-4000-8000-000000000302',
              name: 'submit_structured_result',
              arguments: supportOutput({
                topic: 'voucher_rules',
                rateLimit: null,
                evidence: [],
                evidenceGap: { reason: 'no_matching_evidence' },
                answer:
                  '已验证的门店知识中没有该券的周末使用规则，无法确认；请以券面规则或门店说明为准。',
                findings: [],
                nextSteps: ['查看券面规则', '联系门店确认'],
              }),
            },
          ],
        },
      ],
    });

    const result = await runScene(
      runtime,
      {
        sceneId: SUPPORT_SCENE_ID,
        input: '这张券周末能不能用？',
        userId: TEST_USER_ID,
      },
      { authToken: TEST_USER_TOKEN },
    );

    expect(result.run.status).toBe('completed');
    const output = supportTroubleshootOutputSchema.parse(
      submittedOutput(result.events),
    );
    expect(output.evidence).toEqual([]);
    expect(output.evidenceGap).toEqual({ reason: 'no_matching_evidence' });
    expect(java.requests).toHaveLength(0);
  });
});
