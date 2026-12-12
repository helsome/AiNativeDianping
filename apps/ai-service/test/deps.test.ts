import { describe, expect, it } from 'vitest';

import { createAiServiceApp } from '../src/app.js';
import {
  AiServiceConfigurationError,
  createDefaultAiServiceDeps,
} from '../src/deps.js';

const SELF_CHECK_ENV = {
  NODE_ENV: 'test',
  AI_SERVICE_MODE: 'self-check',
  AI_MODEL_PROVIDER: 'deterministic',
  AI_DEFAULT_MODEL: 'deterministic-local',
  AI_ALLOW_IN_MEMORY_LEDGER: 'true',
  MEM0_MODE: 'local',
  WEKNORA_MODE: 'local',
  LANGFUSE_MODE: 'disabled',
} as const;

describe('default ai-service dependencies', () => {
  it('uses the same server-side merchant grants for shop discovery and action scope', async () => {
    const deps = await createDefaultAiServiceDeps({
      env: { ...SELF_CHECK_ENV, AI_MERCHANT_GRANTS: '2003:101,2004:102,2003:101,2003:105' },
    });
    try {
      expect(deps.authorizedMerchantShopIds?.('2003')).toEqual(['101', '105']);
      expect(deps.authorizedMerchantShopIds?.('2005')).toEqual([]);
    } finally {
      await deps.close?.();
    }
  });

  it('fails closed when no explicit service mode is configured', async () => {
    await expect(createDefaultAiServiceDeps({ env: {} })).rejects.toThrow(
      AiServiceConfigurationError,
    );
  });

  it('refuses the in-memory ledger in production', async () => {
    await expect(
      createDefaultAiServiceDeps({
        env: { ...SELF_CHECK_ENV, NODE_ENV: 'production' },
      }),
    ).rejects.toThrow(AiServiceConfigurationError);
  });

  it('requires Java authentication in live mode regardless of NODE_ENV', async () => {
    await expect(
      createDefaultAiServiceDeps({
        env: {
          NODE_ENV: 'development',
          AI_SERVICE_MODE: 'live',
          AI_MODEL_PROVIDER: 'anthropic',
          AI_DEFAULT_MODEL: 'claude-sonnet-4-5',
          ANTHROPIC_API_KEY: 'test-provider-secret',
          AI_BUDGET_PER_USER_USD: '1',
          AI_BUDGET_GLOBAL_USD: '10',
          MEM0_MODE: 'disabled',
          WEKNORA_MODE: 'disabled',
          LANGFUSE_MODE: 'disabled',
        },
      }),
    ).rejects.toThrow('INTERNAL_SERVICE_HMAC_SECRET');
  });

  it.each([
    ['AI_DEFAULT_MAX_TURNS', 'invalid'],
    ['AI_PEAK_QPS', '0'],
    ['AI_BUDGET_RESERVATION_TTL_MS', '0'],
    ['AI_ALLOW_IN_MEMORY_LEDGER', 'sometimes'],
  ])('rejects an invalid configured %s value', async (name, value) => {
    await expect(
      createDefaultAiServiceDeps({
        env: { ...SELF_CHECK_ENV, [name]: value },
      }),
    ).rejects.toThrow(name);
  });

  it('allows an explicit in-memory ledger for test and dev runs', async () => {
    const deps = await createDefaultAiServiceDeps({ env: SELF_CHECK_ENV });
    expect(deps.mode).toBe('deterministic');
    expect(deps.configuration).toMatchObject({
      mode: 'self-check',
      provider: { kind: 'deterministic' },
      budget: { backend: 'memory' },
      usageSink: { status: 'disabled', reason: 'in_memory_ledger' },
      memory: { status: 'enabled', backend: 'local' },
      knowledge: { status: 'enabled', backend: 'local' },
      observability: { status: 'disabled' },
    });
    await expect(deps.close?.()).resolves.toBeUndefined();
  });

  it('registers the live kernel self-check and MCP catalog with Java Bridge', async () => {
    const deps = await createDefaultAiServiceDeps({
      env: {
        ...SELF_CHECK_ENV,
        INTERNAL_SERVICE_HMAC_SECRET: 'test-only-internal-secret-32-characters',
      },
    });
    const sceneStrategies = deps.scenes.summaries().map(({ sceneId, strategy }) => ({ sceneId, strategy }));
    expect(sceneStrategies).toEqual(expect.arrayContaining([
      { sceneId: 'kernel.self_check', strategy: 'fast_tool_route' },
      {
        sceneId: 'kernel.event_self_check',
        strategy: 'async_event_pipeline',
      },
      { sceneId: 'lbs.quick_find', strategy: 'fast_tool_route' },
      { sceneId: 'growth.daily_checkin', strategy: 'fast_tool_route' },
      { sceneId: 'social.feed_digest', strategy: 'fast_tool_route' },
      { sceneId: 'ugc.review_copilot', strategy: 'guarded_hitl_tx' },
      { sceneId: 'dining.menu_copilot', strategy: 'grounded_agent_loop' },
      { sceneId: 'dining.mystery_box', strategy: 'fast_tool_route' },
      { sceneId: 'dining.itinerary_plan', strategy: 'grounded_agent_loop' },
      { sceneId: 'dining.smart_plan', strategy: 'grounded_agent_loop' },
      { sceneId: 'seckill.guarded_buy', strategy: 'guarded_hitl_tx' },
      { sceneId: 'merchant.ops_workbench', strategy: 'multi_agent_orchestrator' },
      { sceneId: 'support.troubleshoot', strategy: 'grounded_agent_loop' },
      { sceneId: 'seckill.order_refund', strategy: 'guarded_hitl_tx' },
      { sceneId: 'seckill.order_redeem', strategy: 'guarded_hitl_tx' },
      { sceneId: 'support.order_action_reconcile', strategy: 'fast_tool_route' },
      {
        sceneId: 'ugc.async_governance',
        strategy: 'async_event_pipeline',
      },
    ]));
    expect(deps.tools.has('lbs_quick_find_search')).toBe(true);
    expect(deps.tools.has('growth_daily_checkin')).toBe(true);
    expect(deps.tools.has('social_feed_digest')).toBe(true);
    expect(deps.tools.has('ugc_review_context')).toBe(true);
    expect(deps.tools.has('dining_smart_plan_constraints')).toBe(true);
    expect(deps.tools.has('seckill_guarded_precheck')).toBe(true);
    expect(deps.tools.has('support_order_diagnosis')).toBe(true);
    expect(deps.tools.list().length).toBeGreaterThan(20);
    expect(deps.identityResolver).toBeDefined();
    expect(deps.mcpRequestHandler).toBeTypeOf('function');
    const health = await createAiServiceApp(deps).request('/health');
    const healthText = await health.text();
    expect(JSON.parse(healthText)).toMatchObject({
      configuration: {
        mode: 'self-check',
        provider: { kind: 'deterministic' },
        budget: { backend: 'memory' },
        usageSink: { status: 'disabled', reason: 'in_memory_ledger' },
      },
    });
    expect(healthText).not.toContain('test-only-internal-secret-32-characters');
    await deps.close?.();
  });

  it('routes a self-check phrase semantically under the default zero-dollar budget', async () => {
    const deps = await createDefaultAiServiceDeps({
      env: {
        ...SELF_CHECK_ENV,
        INTERNAL_SERVICE_HMAC_SECRET: 'test-only-internal-secret-32-characters',
        JAVA_SERVICE_BASE_URL: 'http://127.0.0.1:1',
      },
    });
    try {
      expect(deps.configuration?.budget).toMatchObject({ perUserUsd: 0, globalUsd: 0 });
      const run = await deps.runtime.startRun({
        userId: '2003',
        input: '下班想跟朋友随便找个清淡不贵的地方吃晚饭',
      });
      const routes = [];
      for await (const event of run.events) {
        if (event.eventType === 'route_decided') routes.push(event.payload);
      }
      expect(routes).toEqual([
        expect.objectContaining({
          sceneId: 'dining.smart_plan',
          reason: 'semantic_fallback:dining.smart_plan:group dining request',
        }),
      ]);
    } finally {
      await deps.close?.();
    }
  });

  it('serves the registered tool catalog over stateless MCP HTTP', async () => {
    const deps = await createDefaultAiServiceDeps({
      env: {
        ...SELF_CHECK_ENV,
        INTERNAL_SERVICE_HMAC_SECRET: 'test-only-internal-secret-32-characters',
      },
    });
    deps.identityResolver = {
      resolve: () => ({ userId: '2003', authToken: 'verified-user-token' }),
    };
    const app = createAiServiceApp(deps);
    try {
      const response = await app.request('/mcp', {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer verified-user-token',
          'content-type': 'application/json',
          'mcp-protocol-version': '2025-06-18',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {},
        }),
      });
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('shop_detail');
      expect(body).toContain('voucher_seckill_buy');
      expect(body).not.toContain('rate_limit_status');
    } finally {
      await deps.close?.();
    }
  });

  it('builds live production dependencies without selecting deterministic', async () => {
    const providerSelections: unknown[] = [];
    const deps = await createDefaultAiServiceDeps({
      env: {
        NODE_ENV: 'production',
        AI_SERVICE_MODE: 'live',
        AI_MODEL_PROVIDER: 'anthropic',
        AI_DEFAULT_MODEL: 'claude-sonnet-4-5',
        ANTHROPIC_API_KEY: 'test-provider-secret',
        AI_BUDGET_PER_USER_USD: '1',
        AI_BUDGET_GLOBAL_USD: '10',
        AI_LEDGER_DATABASE_URL:
          'postgres://user:pass@127.0.0.1:5432/ai_test_never_connected',
        INTERNAL_SERVICE_HMAC_SECRET: 'test-only-internal-secret-32-characters',
        MEM0_MODE: 'remote',
        MEM0_BASE_URL: 'https://mem0.internal',
        MEM0_API_KEY: 'test-mem0-secret',
        WEKNORA_MODE: 'remote',
        WEKNORA_BASE_URL: 'https://weknora.internal',
        WEKNORA_API_KEY: 'test-weknora-secret',
        LANGFUSE_MODE: 'enabled',
        LANGFUSE_BASE_URL: 'https://langfuse.internal',
        LANGFUSE_PUBLIC_KEY: 'test-langfuse-public',
        LANGFUSE_SECRET_KEY: 'test-langfuse-secret',
      },
      providerFactory: async (selection) => {
        providerSelections.push(selection);
        return {
          id: 'pi-ai:anthropic',
          complete: async () => {
            throw new Error('not called by dependency construction');
          },
        };
      },
    });
    expect(providerSelections).toEqual([
      {
        kind: 'pi',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        credentialEnv: 'ANTHROPIC_API_KEY',
      },
    ]);
    expect(deps.mode).toBe('live');
    expect(deps.configuration).toMatchObject({
      provider: { kind: 'anthropic', model: 'claude-sonnet-4-5' },
      budget: { backend: 'postgres', perUserUsd: 1, globalUsd: 10 },
      usageSink: { status: 'enabled', backend: 'postgres' },
      memory: { status: 'enabled', backend: 'remote' },
      knowledge: { status: 'enabled', backend: 'remote' },
      observability: { status: 'enabled', backend: 'langfuse' },
    });
    expect(deps.close).toBeTypeOf('function');
    await expect(deps.close?.()).resolves.toBeUndefined();
  });
});
