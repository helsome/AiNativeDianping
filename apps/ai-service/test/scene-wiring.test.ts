import { describe, expect, it } from 'vitest';

import {
  JavaBridgeHttpError,
  type ChatMessage,
  type ChatRequest,
  type JavaBridgeClient,
  type PostgresLedgerHandle,
} from '@dianping/ai-core';

import { createAiServiceApp } from '../src/app.js';
import { createDefaultAiServiceDeps } from '../src/deps.js';
import {
  createJavaSelfIdentifierResolver,
  createKnowledgeStack,
  createPostgresMemoryUserDirectory,
  createSelfCheckChatProvider,
  eventIdentityUserIds,
  planSupportToolCall,
} from '../src/scene-wiring.js';
import { DINING_SMART_PLAN_PROMPT_MARKER } from '../src/scenes/dining-smart-plan/index.js';
import {
  SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
  SUPPORT_RATE_LIMIT_TOOL_NAME,
  SUPPORT_VOUCHER_RULES_TOOL_NAME,
  supportTroubleshootOutputSchema,
  type SelfIdentifierResolution,
  type SelfIdentifierResolver,
} from '../src/scenes/support-troubleshoot/index.js';
import { initializeIssue12Schema } from '../src/scenes/ugc-async-governance/index.js';

const FIXED_TIME = '2026-01-01T00:00:00.000Z';
const INTERNAL_SECRET = 'test-only-internal-secret-32-characters';
const ADMIN_TOKEN = 'test-only-admin-token';

const SELF_CHECK_ENV = {
  NODE_ENV: 'test',
  AI_SERVICE_MODE: 'self-check',
  AI_MODEL_PROVIDER: 'deterministic',
  AI_DEFAULT_MODEL: 'deterministic-local',
  AI_ALLOW_IN_MEMORY_LEDGER: 'true',
  MEM0_MODE: 'local',
  WEKNORA_MODE: 'local',
  LANGFUSE_MODE: 'disabled',
  INTERNAL_SERVICE_HMAC_SECRET: INTERNAL_SECRET,
} as const;

function supportRequest(messages: readonly ChatMessage[]): ChatRequest {
  return {
    model: 'deterministic-local',
    systemPrompt:
      'You are the read-only troubleshooting agent for Dianping seckill orders, voucher rules, and SMS login codes.',
    tools: [
      { name: SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME, parameters: {} },
      { name: SUPPORT_RATE_LIMIT_TOOL_NAME, parameters: {} },
      { name: SUPPORT_VOUCHER_RULES_TOOL_NAME, parameters: {} },
      { name: 'submit_structured_result', parameters: {} },
    ],
    messages,
  };
}

function toolTurn(
  request: ChatRequest,
  call: { id: string; name: string; arguments: Record<string, unknown> },
  result: unknown,
): ChatRequest {
  return {
    ...request,
    messages: [
      ...request.messages,
      { role: 'assistant', content: '', toolCalls: [call] },
      {
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify(result),
      },
    ],
  };
}

describe('self-check deterministic provider', () => {
  it('drives support rate-limit collection into a grounded structured result', async () => {
    const provider = createSelfCheckChatProvider();
    const first = await provider.complete(
      supportRequest([{ role: 'user', content: '为什么收不到验证码' }]),
    );
    const call = first.toolCalls[0];
    expect(call).toMatchObject({ name: SUPPORT_RATE_LIMIT_TOOL_NAME });

    const second = await provider.complete(
      toolTurn(
        supportRequest([{ role: 'user', content: '为什么收不到验证码' }]),
        call!,
        {
          status: 'unavailable',
          reason: 'self_identifier_unsupported',
          detail: 'java_user_profile_exposes_no_login_identifier',
          checkedAt: FIXED_TIME,
        },
      ),
    );
    const submitted = second.toolCalls[0];
    expect(submitted?.name).toBe('submit_structured_result');
    const output = supportTroubleshootOutputSchema.parse(submitted?.arguments);
    expect(output).toMatchObject({
      topic: 'sms_rate_limit',
      rateLimit: {
        status: 'unavailable',
        reason: 'self_identifier_unsupported',
      },
      order: null,
      eligibility: null,
      evidenceGap: null,
    });
    expect(output.answer).toContain('无法读取');
  });

  it('routes labeled order ids and never invents a missing order', async () => {
    const provider = createSelfCheckChatProvider();
    const request = supportRequest([
      { role: 'user', content: '订单 9001 为什么还没到账' },
    ]);
    const first = await provider.complete(request);
    expect(first.toolCalls[0]).toMatchObject({
      name: SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      arguments: { orderId: '9001' },
    });

    const second = await provider.complete(
      toolTurn(request, first.toolCalls[0]!, {
        status: 'not_found',
        order: null,
        eligibility: null,
        findings: [
          {
            code: 'order_not_found',
            message: '未查到订单 9001',
            severity: 'info',
          },
        ],
        reason: '未查到订单 9001',
        checkedAt: FIXED_TIME,
      }),
    );
    const output = supportTroubleshootOutputSchema.parse(
      second.toolCalls[0]?.arguments,
    );
    expect(output.topic).toBe('unknown');
    expect(output.order).toBeNull();
    expect(output.answer).toContain('未查到订单 9001');
  });

  it('routes shop-scoped seckill questions to eligibility diagnosis', async () => {
    const provider = createSelfCheckChatProvider();
    const request = supportRequest([
      { role: 'user', content: '为什么抢不到门店 101 的秒杀券' },
    ]);
    const first = await provider.complete(request);
    expect(first.toolCalls[0]).toMatchObject({
      name: SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      arguments: { shopId: '101' },
    });

    const second = await provider.complete(
      toolTurn(request, first.toolCalls[0]!, {
        status: 'ok',
        order: null,
        eligibility: {
          voucherId: '202',
          title: '秒杀券',
          eligible: false,
          reasons: [],
          warnings: [],
          stock: 0,
          inWindow: false,
          hasBought: false,
          serverTime: null,
        },
        findings: [],
        reason: null,
        checkedAt: FIXED_TIME,
      }),
    );
    const output = supportTroubleshootOutputSchema.parse(
      second.toolCalls[0]?.arguments,
    );
    expect(output.topic).toBe('seckill_eligibility');
    expect(output.eligibility).toMatchObject({
      voucherId: '202',
      eligible: false,
    });
    expect(output.evidence).toEqual([]);
  });

  it('keeps voucher-rule answers tied to the cited hash or an explicit gap', async () => {
    const provider = createSelfCheckChatProvider();
    const request = supportRequest([
      { role: 'user', content: '门店 101 的券使用规则是什么' },
    ]);
    const first = await provider.complete(request);
    expect(first.toolCalls[0]).toMatchObject({
      name: SUPPORT_VOUCHER_RULES_TOOL_NAME,
      arguments: { shopId: '101' },
    });

    const hash = 'a'.repeat(64);
    const second = await provider.complete(
      toolTurn(request, first.toolCalls[0]!, {
        status: 'cited',
        shopId: '101',
        voucherId: null,
        docVersionHash: hash,
        slices: [
          {
            sliceId: 'slice-1',
            sourceType: 'voucher_rule',
            sourceIds: ['202'],
            content: '仅限堂食，节假日不可用。',
          },
        ],
        checkedAt: FIXED_TIME,
      }),
    );
    const output = supportTroubleshootOutputSchema.parse(
      second.toolCalls[0]?.arguments,
    );
    expect(output.topic).toBe('voucher_rules');
    expect(output.evidence).toEqual([hash]);
    expect(output.answer).toContain('仅限堂食');
  });

  it('stops without submitting when no grounded tool output exists', async () => {
    const provider = createSelfCheckChatProvider();
    const response = await provider.complete({
      model: 'deterministic-local',
      messages: [{ role: 'user', content: '随便聊聊' }],
    });
    expect(response.toolCalls).toEqual([]);
    expect(response.text).not.toContain('submit_structured_result');
  });

  it('still selects the dining script for the dining scene', async () => {
    const provider = createSelfCheckChatProvider();
    const response = await provider.complete({
      model: 'deterministic-local',
      systemPrompt: DINING_SMART_PLAN_PROMPT_MARKER,
      messages: [{ role: 'user', content: '两个人人均一百在静安寺吃饭' }],
    });
    expect(response.toolCalls[0]?.name).toBe('dining_smart_plan_constraints');
  });

  it('plans only labeled ids and defaults to the self-scoped read', () => {
    expect(planSupportToolCall('订单 9001 没到账')).toMatchObject({
      name: SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      arguments: { orderId: '9001' },
    });
    expect(planSupportToolCall('门店 101 券规则')).toMatchObject({
      name: SUPPORT_VOUCHER_RULES_TOOL_NAME,
      arguments: { shopId: '101' },
    });
    expect(planSupportToolCall('券 202 能用吗')).toMatchObject({
      name: SUPPORT_ORDER_DIAGNOSIS_TOOL_NAME,
      arguments: { voucherId: '202' },
    });
    expect(planSupportToolCall('手机号 13800001234 的冷却')).toMatchObject({
      name: SUPPORT_RATE_LIMIT_TOOL_NAME,
      arguments: {},
    });
  });
});

describe('shared knowledge and UGC persistence wiring', () => {
  it('builds one durable local stack and initializes its version tables', async () => {
    const statements: string[] = [];
    const pool = {
      query: async (text: string) => {
        statements.push(text);
        return { rows: [], rowCount: 0 };
      },
      connect: async () => ({
        query: async (text: string) => {
          statements.push(text);
          return { rows: [], rowCount: 0 };
        },
        release: () => {},
      }),
    };
    const stack = createKnowledgeStack({
      config: {
        status: 'enabled',
        backend: 'local',
      } as never,
      postgres: { pool } as unknown as PostgresLedgerHandle,
      clock: () => new Date(FIXED_TIME),
    });
    expect(stack?.durability).toBe('durable');
    await stack?.initialize();
    expect(
      statements.some((statement) => statement.includes('ai_wiki_versions')),
    ).toBe(true);
    expect(
      statements.some((statement) => statement.includes('ai_wiki_heads')),
    ).toBe(true);
  });

  it('initializes the issue-12 journal tables before events are consumed', async () => {
    const statements: string[] = [];
    const db = {
      query: async (text: string) => {
        statements.push(text);
        return { rows: [], rowCount: 0 };
      },
    };
    await initializeIssue12Schema(db);
    for (const table of [
      'ai_ugc_effect_steps',
      'ai_ugc_audit',
      'ai_ugc_shop_watermarks',
    ]) {
      expect(statements.some((statement) => statement.includes(table))).toBe(
        true,
      );
    }
  });

  it('keeps a durable, real-user-id directory and ignores non-Java ids', async () => {
    const statements: Array<{ text: string; values?: unknown[] }> = [];
    const db = {
      query: async (text: string, values?: unknown[]) => {
        statements.push({
          text,
          ...(values === undefined ? {} : { values }),
        });
        if (text.includes('SELECT user_id')) {
          return { rows: [{ user_id: '2001' }, { user_id: '2002' }] };
        }
        return { rows: [], rowCount: 1 };
      },
    };
    const directory = createPostgresMemoryUserDirectory(db);
    await directory.initialize();
    await directory.record('2001');
    await directory.record('not-a-java-id');
    expect(await directory.listUserIds()).toEqual(['2001', '2002']);
    const inserts = statements.filter((statement) =>
      statement.text.includes('INSERT INTO ai_memory_user_directory'),
    );
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.values).toEqual(['2001']);
  });

  it('extracts only authenticated or event-supplied Java identities', () => {
    expect(
      eventIdentityUserIds({
        eventId: 'event',
        payload: { userId: '2001', authorId: '2002', other: 'x' },
      }),
    ).toEqual(['2001', '2002']);
    expect(eventIdentityUserIds({ payload: { userId: 'not-an-id' } })).toEqual(
      [],
    );
  });
});

describe('Java self-identifier resolver', () => {
  function resolverWith(
    response: { body: unknown } | { error: Error },
  ): SelfIdentifierResolver {
    const bridge = {
      request: async (input: { path: string; userToken?: string }) => {
        expect(input.path).toBe('/user/me/login-identifier');
        expect(input.userToken).toBe('verified-user-token');
        if ('error' in response) throw response.error;
        return { body: response.body };
      },
    };
    return createJavaSelfIdentifierResolver(
      bridge as unknown as JavaBridgeClient,
    );
  }

  function resolution(): SelfIdentifierResolution {
    return { status: 'resolved', identifier: '13800001234' };
  }

  it('maps the authenticated Java identifier without accepting a caller id', async () => {
    const resolver = resolverWith({
      body: { success: true, errorMsg: null, data: '13800001234' },
    });
    await expect(
      resolver({ authToken: 'verified-user-token', userId: '2001' }),
    ).resolves.toEqual(resolution());
  });

  it('maps a rejected login and unavailable route honestly', async () => {
    const rejected = resolverWith({
      body: { success: false, errorMsg: 'not logged in', data: null },
    });
    await expect(
      rejected({ authToken: 'verified-user-token', userId: '2001' }),
    ).resolves.toEqual({ status: 'auth_rejected' });

    const unauthorized = resolverWith({
      error: new JavaBridgeHttpError('unauthorized', {
        status: 401,
        requestId: 'request-1',
        method: 'GET',
        path: '/user/me/login-identifier',
        body: { error: 'unauthorized' },
        effectMayHaveCompleted: false,
      }),
    });
    await expect(
      unauthorized({ authToken: 'verified-user-token', userId: '2001' }),
    ).resolves.toEqual({ status: 'auth_rejected' });

    const invalid = resolverWith({
      body: { success: true, errorMsg: null, data: null },
    });
    await expect(
      invalid({ authToken: 'verified-user-token', userId: '2001' }),
    ).resolves.toMatchObject({ status: 'unsupported' });
  });
});

describe('ops routes and lifecycle', () => {
  it('keeps broker-only scenes out of the catalog', async () => {
    const deps = await createDefaultAiServiceDeps({ env: SELF_CHECK_ENV });
    try {
      const response =
        await createAiServiceApp(deps).request('/api/v1/ai/scenes');
      const body = (await response.json()) as {
        scenes: Array<{ sceneId: string }>;
      };
      const ids = body.scenes.map((scene) => scene.sceneId);
      expect(ids).toContain('support.troubleshoot');
      expect(ids).toContain('dining.smart_plan');
      expect(ids).toContain('ugc.review_copilot');
      expect(ids).toContain('seckill.guarded_buy');
      expect(ids).not.toContain('ugc.async_governance');
      expect(ids).not.toContain('kernel.event_self_check');
    } finally {
      await deps.close?.();
    }
  });

  it('fails closed for unconfigured admin ops and rejects missing or wrong tokens', async () => {
    const unconfigured = await createDefaultAiServiceDeps({
      env: SELF_CHECK_ENV,
    });
    try {
      const app = createAiServiceApp(unconfigured);
      for (const path of [
        '/api/v1/ai/ops/events/00000000-0000-4000-8000-000000000001/replay',
        '/api/v1/ai/ops/memory-consolidation',
      ]) {
        const response = await app.request(path, { method: 'POST' });
        expect(response.status).toBe(503);
      }
    } finally {
      await unconfigured.close?.();
    }

    const configured = await createDefaultAiServiceDeps({
      env: { ...SELF_CHECK_ENV, AI_ADMIN_TOKEN: ADMIN_TOKEN },
    });
    try {
      const app = createAiServiceApp(configured);
      for (const path of [
        '/api/v1/ai/ops/events/00000000-0000-4000-8000-000000000001/replay',
        '/api/v1/ai/ops/memory-consolidation',
      ]) {
        expect((await app.request(path, { method: 'POST' })).status).toBe(401);
        expect(
          (
            await app.request(path, {
              method: 'POST',
              headers: { authorization: 'Bearer wrong-token' },
            })
          ).status,
        ).toBe(403);
      }

      const health = await app.request('/health');
      const healthText = await health.text();
      expect(healthText).not.toContain(ADMIN_TOKEN);

      const replayed = await app.request(
        '/api/v1/ai/ops/events/00000000-0000-4000-8000-000000000001/replay',
        {
          method: 'POST',
          headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
        },
      );
      expect(replayed.status).toBe(404);

      const consolidated = await app.request(
        '/api/v1/ai/ops/memory-consolidation',
        {
          method: 'POST',
          headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
        },
      );
      expect(consolidated.status).toBe(200);
      expect(await consolidated.json()).toMatchObject({ users: 0 });
    } finally {
      await configured.close?.();
    }
  });

  it('starts and stops its owned timers and consumers boundedly', async () => {
    const deps = await createDefaultAiServiceDeps({
      env: {
        ...SELF_CHECK_ENV,
        AI_MEMORY_CONSOLIDATION_INTERVAL_MS: '60000',
      },
    });
    await deps.start?.();
    await expect(deps.close?.()).resolves.toBeUndefined();
  });
});
