import type {
  AiRunRequest,
  AiStreamEvent,
  ExecutionStrategy,
} from '@dianping/contracts';
import { z } from 'zod';

import type { AsyncEventPipeline } from '../../src/runtime/engines/async-event-pipeline.js';
import { DeterministicMockProvider } from '../../src/gateway/deterministic-mock-provider.js';
import { ModelGateway } from '../../src/gateway/model-gateway.js';
import type { PeakDegradationController } from '../../src/gateway/peak-degradation.js';
import { InMemoryRuntimeLedger } from '../../src/runtime/in-memory-ledger.js';
import { AiRuntime } from '../../src/runtime/run-orchestrator.js';
import type {
  KnowledgeEvidencePort,
  MemoryRecallPort,
  RuntimeLedger,
  RuntimeObserver,
} from '../../src/runtime/types.js';
import type {
  AgentRolePlan,
  AsyncScenePlan,
  FastPathPlan,
  HitlProposalPlan,
  MultiAgentPlan,
  SceneManifest,
} from '../../src/runtime/scene-manifest.js';
import { SceneRegistry } from '../../src/runtime/scene-registry.js';
import { PolicyGuard } from '../../src/policy/policy-guard.js';
import type {
  ToolDefinition,
  ToolExecutionContext,
} from '../../src/tools/types.js';
import { defineTool } from '../../src/tools/types.js';
import { TypedToolRegistry } from '../../src/tools/typed-tool-registry.js';

export const FIXED_TIME = '2026-01-01T00:00:00.000Z';

export function fixedClock(): () => Date {
  return () => new Date(FIXED_TIME);
}

export function sequenceUuid(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
  };
}

export interface SceneOptions {
  sceneId: string;
  strategy: ExecutionStrategy;
  allowedTools?: readonly string[];
  outputSchema?: z.ZodType<unknown>;
  keywords?: readonly string[];
  estimatedCostUsd?: number;
  priority?: number;
  fastPath?: FastPathPlan;
  hitl?: HitlProposalPlan;
  async?: AsyncScenePlan;
  multiAgent?: MultiAgentPlan;
  requireHitlFor?: readonly ('reversible_write' | 'financial_write')[];
  memory?: Partial<SceneManifest['memory']>;
  knowledge?: Partial<SceneManifest['knowledge']>;
  knowledgeFallback?: SceneManifest['knowledgeFallback'];
  degradation?: Partial<SceneManifest['degradation']>;
}

export function createScene(options: SceneOptions): SceneManifest {
  return {
    sceneId: options.sceneId,
    title: options.sceneId,
    domain: 'lbs',
    strategy: options.strategy,
    modelTier: 'deterministic',
    allowedTools: options.allowedTools ?? ['test.read'],
    policy: {
      requireHitlFor: [...(options.requireHitlFor ?? [])],
      maxTurns: 4,
      maxToolCalls: 16,
      maxTokens: 4_096,
      timeoutMs: 30_000,
    },
    memory: {
      recallTopK: 0,
      writeMode: 'none',
      ...options.memory,
    },
    knowledge: {
      enabled: false,
      requireVersionHash: false,
      onMissingEvidence: 'honest_gap',
      ...options.knowledge,
    },
    degradation: {
      triggerOnPeakQps: false,
      fallbackStrategy: 'fast_tool_route',
      ...options.degradation,
    },
    routing: {
      keywords: [...(options.keywords ?? [])],
      estimatedCostUsd: options.estimatedCostUsd ?? 0,
      ...(options.priority === undefined ? {} : { priority: options.priority }),
    },
    outputSchema: options.outputSchema ?? z.unknown(),
    systemPrompt: 'You are a deterministic test agent.',
    ...(options.fastPath === undefined ? {} : { fastPath: options.fastPath }),
    ...(options.hitl === undefined ? {} : { hitl: options.hitl }),
    ...(options.async === undefined ? {} : { async: options.async }),
    ...(options.multiAgent === undefined
      ? {}
      : { multiAgent: options.multiAgent }),
    ...(options.knowledgeFallback === undefined
      ? {}
      : { knowledgeFallback: options.knowledgeFallback }),
  };
}

export interface RecordedExecution {
  name: string;
  arguments: Record<string, unknown>;
  context: ToolExecutionContext;
}

export interface Toolset {
  registry: TypedToolRegistry;
  definitions: ToolDefinition[];
  executions: RecordedExecution[];
  read: ToolDefinition;
  write: ToolDefinition;
  pay: ToolDefinition;
}

export function createToolset(): Toolset {
  const executions: RecordedExecution[] = [];
  const record = (
    name: string,
    arguments_: Record<string, unknown>,
    context: ToolExecutionContext,
  ): void => {
    executions.push({ name, arguments: arguments_, context });
  };

  const read = defineTool({
    name: 'test.read',
    description: 'Read a shop list for a keyword',
    permission: 'read',
    inputSchema: z.object({ keyword: z.string().min(1) }).strict(),
    execute(input, context) {
      record('test.read', input, context);
      return {
        content: `read:${input.keyword}`,
        data: { keyword: input.keyword, items: ['shop-1', 'shop-2'] },
      };
    },
  });

  const write = defineTool({
    name: 'test.write',
    description: 'Write a reversible test value',
    permission: 'reversible_write',
    inputSchema: z.object({ value: z.string().min(1) }).strict(),
    execute(input, context) {
      record('test.write', input, context);
      return { content: `wrote:${input.value}`, data: { saved: input.value } };
    },
  });

  const pay = defineTool({
    name: 'test.pay',
    description: 'Create a financial test voucher',
    permission: 'financial_write',
    inputSchema: z
      .object({
        payValue: z.number().positive(),
        actualValue: z.number().positive(),
        stock: z.number().int().positive(),
      })
      .strict(),
    execute(input, context) {
      record('test.pay', input, context);
      return { content: `paid:${input.payValue}`, data: { ...input } };
    },
  });

  const definitions = [read, write, pay];
  return {
    registry: new TypedToolRegistry().registerAll(definitions),
    definitions,
    executions,
    read,
    write,
    pay,
  };
}

export function createMockGateway(
  provider: DeterministicMockProvider,
): ModelGateway {
  const route = { provider: 'deterministic', model: 'test-model' };
  return new ModelGateway({
    providers: { deterministic: provider },
    routing: {
      fast: route,
      balanced: route,
      reasoning: route,
      deterministic: route,
    },
  });
}

export interface TestRuntimeOptions {
  scenes: readonly SceneManifest[];
  tools?: readonly ToolDefinition[];
  gateway?: ModelGateway;
  asyncPipeline?: AsyncEventPipeline;
  degradation?: PeakDegradationController;
  memory?: MemoryRecallPort;
  knowledge?: KnowledgeEvidencePort;
  observer?: RuntimeObserver;
  fallbackSceneId?: string;
  semanticFallbackSceneIds?: readonly string[];
  followPollMs?: number;
  hitlLeaseTtlMs?: number;
  clock?: () => Date;
  uuid?: () => string;
  ledger?: RuntimeLedger;
}

export interface TestRuntime {
  runtime: AiRuntime;
  ledger: RuntimeLedger;
  scenes: SceneRegistry;
  tools: TypedToolRegistry;
  policy: PolicyGuard;
  uuid: () => string;
}

export function createTestRuntime(options: TestRuntimeOptions): TestRuntime {
  const clock = options.clock ?? fixedClock();
  const uuid = options.uuid ?? sequenceUuid();
  const tools = new TypedToolRegistry().registerAll(options.tools ?? []);
  const policy = new PolicyGuard({ tools: tools.policies() });
  const scenes = new SceneRegistry().registerAll([...options.scenes]);
  const ledger =
    options.ledger ??
    new InMemoryRuntimeLedger({
      now: () => clock().getTime(),
      uuid,
    });
  const runtime = new AiRuntime({
    ledger,
    scenes,
    tools,
    policy,
    clock,
    uuid,
    ...(options.gateway === undefined ? {} : { gateway: options.gateway }),
    ...(options.asyncPipeline === undefined
      ? {}
      : { asyncPipeline: options.asyncPipeline }),
    ...(options.degradation === undefined
      ? {}
      : { degradation: options.degradation }),
    ...(options.memory === undefined ? {} : { memory: options.memory }),
    ...(options.knowledge === undefined
      ? {}
      : { knowledge: options.knowledge }),
    ...(options.observer === undefined ? {} : { observer: options.observer }),
    ...(options.semanticFallbackSceneIds === undefined ? {} : { semanticFallbackSceneIds: options.semanticFallbackSceneIds }),
    ...(options.fallbackSceneId === undefined
      ? {}
      : { fallbackSceneId: options.fallbackSceneId }),
    ...(options.followPollMs === undefined
      ? {}
      : { followPollMs: options.followPollMs }),
    ...(options.hitlLeaseTtlMs === undefined
      ? {}
      : { hitlLeaseTtlMs: options.hitlLeaseTtlMs }),
  });
  return { runtime, ledger, scenes, tools, policy, uuid };
}

export function runRequest(
  sceneId: string | undefined,
  input: string,
  overrides: Partial<AiRunRequest> = {},
): AiRunRequest {
  return {
    input,
    userId: '1234567890123456789',
    ...(sceneId === undefined ? {} : { sceneId }),
    ...overrides,
  };
}

export async function collectEvents(
  events: AsyncIterable<AiStreamEvent>,
): Promise<AiStreamEvent[]> {
  const collected: AiStreamEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

export async function waitFor<T>(
  read: () => Promise<T | undefined>,
  timeoutMs = 2_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export function agent(
  role: string,
  allowedTools: readonly string[],
  overrides: Partial<AgentRolePlan> = {},
): AgentRolePlan {
  return {
    role,
    systemPrompt: `You are the ${role} agent.`,
    allowedTools,
    ...overrides,
  };
}
