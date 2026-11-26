import { expect, it, vi } from 'vitest';

import { createAiServiceApp } from '../src/app.js';
import { createDefaultAiServiceDeps } from '../src/deps.js';

it('completes a real grounded loop with the free self-check provider and zero budgets', async () => {
  const paths: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    paths.push(url.pathname);
    if (url.pathname === '/user/me/login-identifier') {
      return Response.json({ success: true, data: '13800138012' });
    }
    if (url.pathname === '/internal/user/rate-limit-status') {
      return Response.json({
        success: true,
        data: {
          identifier: '13800138012',
          oneLevelLimited: false,
          oneLevelRemainingSeconds: 0,
          resendRemainingSeconds: 45,
          twoLevelLimited: false,
          twoLevelRemainingSeconds: 0,
          smsCodeCountLast5Minutes: 1,
        },
      });
    }
    throw new Error(`unexpected request ${url.pathname}`);
  });
  let deps: Awaited<ReturnType<typeof createDefaultAiServiceDeps>> | undefined;
  try {
    deps = await createDefaultAiServiceDeps({
      env: {
        NODE_ENV: 'test',
        AI_SERVICE_MODE: 'self-check',
        AI_MODEL_PROVIDER: 'deterministic',
        AI_DEFAULT_MODEL: 'deterministic-local',
        AI_ALLOW_IN_MEMORY_LEDGER: 'true',
        AI_BUDGET_PER_USER_USD: '0',
        AI_BUDGET_GLOBAL_USD: '0',
        INTERNAL_SERVICE_HMAC_SECRET: 'test-only-internal-secret-32-characters',
        MEM0_MODE: 'disabled',
        WEKNORA_MODE: 'disabled',
        LANGFUSE_MODE: 'disabled',
      },
    });
    deps.identityResolver = {
      resolve: () => ({ userId: '2001', authToken: 'test-user-token' }),
    };
    const app = createAiServiceApp(deps);
    const response = await app.request('/api/v1/ai/runs', {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-user-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        userId: '2001',
        sceneId: 'support.troubleshoot',
        input: '验证码还要冷却多久？',
      }),
    });
    expect(response.status).toBe(200);
    await response.text();
    const runId = response.headers.get('x-run-id');
    expect(runId).toBeTruthy();
    const detailResponse = await app.request(`/api/v1/ai/runs/${runId}`, {
      headers: { authorization: 'Bearer test-user-token' },
    });
    const detail = (await detailResponse.json()) as {
      run: { status: string; errorCode: string | null };
    };
    expect(detail.run.status).toBe('completed');
    expect(detail.run.errorCode).toBeNull();
    expect(detail).toMatchObject({
      run: {
        output: {
          result: {
            answer: expect.stringContaining('45'),
            rateLimit: { oneLevelLimited: false, resendRemainingSeconds: 45 },
          },
        },
      },
    });
    expect(paths).toEqual([
      '/user/me/login-identifier',
      '/internal/user/rate-limit-status',
    ]);
  } finally {
    await deps?.close?.();
    vi.unstubAllGlobals();
  }
});
