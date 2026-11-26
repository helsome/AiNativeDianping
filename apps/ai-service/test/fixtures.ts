import {
  AiRuntime,
  DeterministicMockProvider,
  InMemoryRuntimeLedger,
  ModelGateway,
  PeakDegradationController,
  PolicyGuard,
  SceneRegistry,
  TypedToolRegistry,
  defineTool,
  type SceneManifest,
} from '@dianping/ai-core';
import { z } from 'zod';

import type { Context } from 'hono';

import type { AiIdentityResolver, AiServiceDeps } from '../src/app.js';

export const TEST_USER_ID = '1234567890123456789';
export const TEST_OTHER_USER_ID = '9876543210987654321';
export const TEST_USER_TOKEN = 'user-token-a';
export const TEST_OTHER_USER_TOKEN = 'user-token-b';
export const TEST_IDENTITY_HEADER = 'x-dianping-user-id';
export const TEST_ADMIN_TOKEN = 'test-admin-token';
export const identityHeaders: Readonly<Record<string, string>> = {
  authorization: `Bearer ${TEST_USER_TOKEN}`,
  [TEST_IDENTITY_HEADER]: TEST_USER_ID,
};
export const otherIdentityHeaders: Readonly<Record<string, string>> = {
  authorization: `Bearer ${TEST_OTHER_USER_TOKEN}`,
  [TEST_IDENTITY_HEADER]: TEST_OTHER_USER_ID,
};
export const assertedOnlyHeaders: Readonly<Record<string, string>> = {
  [TEST_IDENTITY_HEADER]: TEST_USER_ID,
};
export const adminHeaders: Readonly<Record<string, string>> = {
  authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
};

const sessions: Readonly<Record<string, string>> = {
  [`Bearer ${TEST_USER_TOKEN}`]: TEST_USER_ID,
  [`Bearer ${TEST_OTHER_USER_TOKEN}`]: TEST_OTHER_USER_ID,
};

/**
 * Test double for the production Java `/user/me` check: only a bearer token in
 * the session map authenticates; the asserted user header alone is ignored.
 */
export const testIdentityResolver: AiIdentityResolver = {
  resolve(context: Context) {
    const authorization = context.req.header('authorization');
    if (authorization === undefined) return undefined;
    const userId = sessions[authorization];
    if (userId === undefined) return undefined;
    return { userId, authToken: authorization.replace(/^Bearer\s+/i, '') };
  },
};

export const FIXED_TIME = '2026-01-01T00:00:00.000Z';

export function sequenceUuid(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
  };
}

function scene(options: {
  sceneId: string;
  strategy: SceneManifest['strategy'];
  allowedTools?: readonly string[];
  outputSchema?: z.ZodType<unknown>;
  keywords?: readonly string[];
  fastPath?: SceneManifest['fastPath'];
  hitl?: SceneManifest['hitl'];
}): SceneManifest {
  return {
    sceneId: options.sceneId,
    title: options.sceneId,
    domain: 'lbs',
    strategy: options.strategy,
    modelTier: 'deterministic',
    allowedTools: options.allowedTools ?? ['test.read'],
    policy: {
      requireHitlFor: [],
      maxTurns: 4,
      maxToolCalls: 8,
      maxTokens: 4_096,
      timeoutMs: 30_000,
    },
    memory: { recallTopK: 0, writeMode: 'none' },
    knowledge: {
      enabled: false,
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
    },
    degradation: {
      triggerOnPeakQps: false,
      fallbackStrategy: 'fast_tool_route',
    },
    routing: {
      keywords: [...(options.keywords ?? [])],
      estimatedCostUsd: 0.001,
    },
    outputSchema: options.outputSchema ?? z.unknown(),
    systemPrompt: 'You are a deterministic test agent.',
    ...(options.fastPath === undefined ? {} : { fastPath: options.fastPath }),
    ...(options.hitl === undefined ? {} : { hitl: options.hitl }),
  };
}

export interface ServiceFixture {
  deps: AiServiceDeps;
  executions: string[];
}

export function createServiceFixture(): ServiceFixture {
  const clock = () => new Date(FIXED_TIME);
  const uuid = sequenceUuid();
  const executions: string[] = [];

  const read = defineTool({
    name: 'test.read',
    description: 'Read a test shop list',
    permission: 'read',
    inputSchema: z.object({ keyword: z.string().min(1) }).strict(),
    execute(input) {
      executions.push('test.read');
      return {
        content: `read:${input.keyword}`,
        data: { keyword: input.keyword, items: ['shop-1', 'shop-2'] },
      };
    },
  });
  const write = defineTool({
    name: 'test.write',
    description: 'Write a test value',
    permission: 'reversible_write',
    inputSchema: z.object({ value: z.string().min(1) }).strict(),
    execute(input, context) {
      executions.push(
        `test.write:${context.idempotencyKey ?? ''}:${context.authToken ?? ''}`,
      );
      return { content: `wrote:${input.value}`, data: { saved: input.value } };
    },
  });

  const fastScene = scene({
    sceneId: 'test.fast',
    strategy: 'fast_tool_route',
    keywords: ['hotpot'],
    outputSchema: z.object({
      summary: z.string(),
      toolName: z.string(),
      result: z.unknown(),
    }),
    fastPath: {
      toolName: 'test.read',
      buildArguments: (input) => ({ keyword: input }),
      summarize: () => 'ok',
    },
  });
  const hitlScene = scene({
    sceneId: 'test.hitl',
    strategy: 'guarded_hitl_tx',
    allowedTools: ['test.read', 'test.write'],
    outputSchema: z.object({ saved: z.string() }),
    keywords: ['book'],
    hitl: {
      precheck: [
        {
          toolName: 'test.read',
          buildArguments: (input) => ({ keyword: input }),
        },
      ],
      toolName: 'test.write',
      riskLevel: 'reversible_write',
      buildArguments: (input) => ({ value: input }),
      idempotencyKey: (input) => `hitl:${input}`,
      summarize: () => 'saved',
    },
  });

  const scenes = new SceneRegistry().registerAll([fastScene, hitlScene]);
  const tools = new TypedToolRegistry().registerAll([read, write]);
  const policy = new PolicyGuard({ tools: tools.policies() });
  const route = { provider: 'deterministic', model: 'test-model' };
  const gateway = new ModelGateway({
    providers: { deterministic: new DeterministicMockProvider() },
    routing: {
      fast: route,
      balanced: route,
      reasoning: route,
      deterministic: route,
    },
  });
  const degradation = new PeakDegradationController({
    config: { triggerQps: 100, fallbackStrategy: 'fast_tool_route' },
    clock: () => Date.parse(FIXED_TIME),
  });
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
    degradation,
    clock,
    uuid,
  });

  return {
    deps: {
      runtime,
      scenes,
      tools,
      degradation,
      mode: 'deterministic',
      serviceName: 'test-service',
      version: '9.9.9',
      now: clock,
      identityResolver: testIdentityResolver,
      adminToken: TEST_ADMIN_TOKEN,
    },
    executions,
  };
}
