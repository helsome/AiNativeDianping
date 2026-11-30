import { aiStreamEventSchema } from '@dianping/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { DeterministicMockProvider } from '../../src/gateway/deterministic-mock-provider.js';
import { PeakDegradationController } from '../../src/gateway/peak-degradation.js';
import type { TraceEvent } from '../../src/observability/types.js';
import {
  collectEvents,
  createMockGateway,
  createScene,
  createTestRuntime,
  createToolset,
  fixedClock,
  runRequest,
  waitFor,
} from './fixtures.js';

function fastScene() {
  return createScene({
    sceneId: 'test.fast',
    strategy: 'fast_tool_route',
    keywords: ['hotpot'],
    estimatedCostUsd: 0.001,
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
}

describe('AiRuntime', () => {
  it('persists a validated stream with stable event ids and enables replay', async () => {
    const tools = createToolset();
    const { runtime } = createTestRuntime({
      scenes: [fastScene()],
      tools: tools.definitions,
    });

    const started = await runtime.startRun(
      runRequest(undefined, 'hotpot near me'),
    );
    const live = await collectEvents(started.events);

    expect(live.length).toBeGreaterThan(0);
    for (const event of live) {
      expect(event.runId).toBe(started.runId);
      expect(aiStreamEventSchema.safeParse(event).success).toBe(true);
    }

    const cursor = live[1]?.eventId;
    expect(cursor).toBeDefined();
    const replayed = await collectEvents(
      await runtime.eventStream(started.runId, cursor, { follow: false }),
    );

    expect(replayed.map((event) => event.eventId)).toEqual(
      live.slice(2).map((event) => event.eventId),
    );
    expect(replayed.map((event) => event.occurredAt)).toEqual(
      live.slice(2).map((event) => event.occurredAt),
    );

    const fullReplay = await collectEvents(
      await runtime.eventStream(started.runId, undefined, { follow: false }),
    );
    expect(fullReplay.map((event) => event.eventId)).toEqual(
      live.map((event) => event.eventId),
    );

    const run = await runtime.getRun(started.runId);
    expect(run.sceneId).toBe('test.fast');
    expect(run.strategy).toBe('fast_tool_route');
    expect(run.status).toBe('completed');

    const xray = await waitFor(async () => {
      const trace = await runtime.getXRay(started.runId);
      return trace.routeReason === 'route_unavailable' ? undefined : trace;
    });
    expect(xray).toMatchObject({
      runId: started.runId,
      sceneId: 'test.fast',
      strategy: 'fast_tool_route',
      status: 'completed',
      toolCallCount: 1,
      degraded: false,
    });
    expect(xray.routeReason).toContain('keyword_match:hotpot');
    expect(xray.completedAt).toBeDefined();

    const persisted = await runtime.getEvents(started.runId);
    expect(persisted.some((event) => event.eventType === 'runtime.xray')).toBe(
      true,
    );
  });

  it('publishes run and tool lifecycle events to the configured observer', async () => {
    const observed: TraceEvent[] = [];
    const tools = createToolset();
    const { runtime } = createTestRuntime({
      scenes: [fastScene()],
      tools: tools.definitions,
      observer: { observe: (event) => observed.push(event) },
    });

    const started = await runtime.startRun(runRequest('test.fast', 'hotpot'));
    await collectEvents(started.events);

    expect(observed.map((event) => event.type)).toEqual([
      'run.started',
      'tool.completed',
      'run.completed',
    ]);
    expect(observed[0]).toMatchObject({
      runId: started.runId,
      sceneId: 'test.fast',
      strategy: 'fast_tool_route',
    });
    expect(JSON.stringify(observed)).not.toContain('hotpot');
  });

  it('reports run ids and SSE events as UUIDs', async () => {
    const tools = createToolset();
    const { runtime } = createTestRuntime({
      scenes: [fastScene()],
      tools: tools.definitions,
    });

    const started = await runtime.startRun(runRequest('test.fast', 'hotpot'));
    const events = await collectEvents(started.events);

    expect(started.runId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    for (const event of events) {
      expect(event.eventId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });

  it('contains no route when no scene matches and there is no fallback', async () => {
    const tools = createToolset();
    const { runtime } = createTestRuntime({
      scenes: [fastScene()],
      tools: tools.definitions,
    });

    await expect(
      runtime.startRun(runRequest(undefined, 'weather tomorrow')),
    ).rejects.toMatchObject({ code: 'no_route' });
  });
});

describe('semantic fallback routing', () => {
  it('classifies unmatched input and retains the exact keyword zero-model path', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      defaultText: JSON.stringify({ sceneId: 'test.fast', confidence: 0.9, reason: 'find restaurants' }),
    });
    const { runtime } = createTestRuntime({
      scenes: [fastScene()],
      tools: tools.definitions,
      fallbackSceneId: 'test.fast',
      semanticFallbackSceneIds: ['test.fast'],
      gateway: createMockGateway(provider),
    });

    const exact = await runtime.startRun(runRequest(undefined, 'hotpot'));
    await collectEvents(exact.events);
    expect(provider.callCount).toBe(0);
    const inferred = await runtime.startRun(runRequest(undefined, 'find something local'));
    const events = await collectEvents(inferred.events);
    expect(provider.callCount).toBe(1);
    expect(events.find((event) => event.eventType === 'route_decided')?.payload)
      .toMatchObject({ reason: 'semantic_fallback:test.fast:find restaurants' });
    expect((await runtime.getXRay(inferred.runId)).inputTokens).toBeGreaterThan(0);
  });

  it.each([
    { sceneId: 'merchant.private', confidence: 1, reason: 'merchant' },
    { sceneId: 'test.fast', confidence: 0.2, reason: 'uncertain' },
    { sceneId: 'test.fast', confidence: 0.9, reason: 'extra', instructions: 'inject' },
  ])('uses the safe fallback for an invalid classifier response %j', async (response) => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({ defaultText: JSON.stringify(response) });
    const { runtime } = createTestRuntime({
      scenes: [fastScene(), { ...fastScene(), sceneId: 'merchant.private', domain: 'merchant_ops' }],
      tools: tools.definitions,
      fallbackSceneId: 'test.fast',
      semanticFallbackSceneIds: ['test.fast', 'merchant.private'],
      gateway: createMockGateway(provider),
    });

    const inferred = await runtime.startRun(runRequest(undefined, 'find something local'));
    const events = await collectEvents(inferred.events);
    expect(provider.callCount).toBe(1);
    expect(events.find((event) => event.eventType === 'route_decided')?.payload)
      .toMatchObject({ sceneId: 'test.fast', reason: 'fallback:test.fast' });
  });

  it('does not call the classifier when this request crosses the peak limit', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider();
    const { runtime } = createTestRuntime({
      scenes: [fastScene()],
      tools: tools.definitions,
      fallbackSceneId: 'test.fast',
      semanticFallbackSceneIds: ['test.fast'],
      gateway: createMockGateway(provider),
      degradation: degradingController(),
    });

    const inferred = await runtime.startRun(runRequest(undefined, 'find something local'));
    const events = await collectEvents(inferred.events);
    expect(provider.callCount).toBe(0);
    expect(events.find((event) => event.eventType === 'route_decided')?.payload)
      .toMatchObject({ sceneId: 'test.fast', reason: 'fallback:test.fast' });
  });
});

function degradingController(): PeakDegradationController {
  const clock = fixedClock();
  return new PeakDegradationController({
    config: {
      triggerQps: 1,
      fallbackStrategy: 'fast_tool_route',
      cooldownMs: 60_000,
    },
    clock: () => clock().getTime(),
  });
}

function heavyScene(options: {
  fastPath?: boolean;
  triggerOnPeakQps?: boolean;
  fallbackStrategy?: 'fast_tool_route' | 'java_cache_direct';
}) {
  return createScene({
    sceneId: 'test.heavy',
    strategy: 'grounded_agent_loop',
    allowedTools: ['test.read'],
    outputSchema: z.unknown(),
    ...(options.fastPath === true
      ? {
          fastPath: {
            toolName: 'test.read',
            buildArguments: (input: string) => ({ keyword: input }),
            summarize: () => 'cached',
          },
        }
      : {}),
    degradation: {
      triggerOnPeakQps: options.triggerOnPeakQps ?? true,
      fallbackStrategy: options.fallbackStrategy ?? 'fast_tool_route',
    },
  });
}

describe('AiRuntime degradation', () => {
  it('records the request before deciding so peak QPS is observed', async () => {
    const tools = createToolset();
    const degradation = degradingController();
    const { runtime } = createTestRuntime({
      scenes: [fastScene()],
      tools: tools.definitions,
      degradation,
    });

    const started = await runtime.startRun(runRequest('test.fast', 'hotpot'));
    await collectEvents(started.events);

    expect(degradation.snapshot().qps).toBeGreaterThanOrEqual(1);
  });

  it('leaves a scene alone when triggerOnPeakQps is false', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: '33333333-3333-4333-8333-333333333333',
              name: 'submit_structured_result',
              arguments: { answer: 'answer' },
            },
          ],
        },
      ],
    });
    const { runtime } = createTestRuntime({
      scenes: [heavyScene({ fastPath: true, triggerOnPeakQps: false })],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
      degradation: degradingController(),
    });

    const started = await runtime.startRun(runRequest('test.heavy', 'hotpot'));
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'completed' ? current : undefined;
    });

    expect(run.strategy).toBe('grounded_agent_loop');
    expect(provider.callCount).toBe(1);
  });

  it('never forces fast_tool_route on a scene without a fastPath', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: '33333333-3333-4333-8333-333333333333',
              name: 'submit_structured_result',
              arguments: { answer: 'answer' },
            },
          ],
        },
      ],
    });
    const { runtime } = createTestRuntime({
      scenes: [heavyScene({ fastPath: false })],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
      degradation: degradingController(),
    });

    const started = await runtime.startRun(runRequest('test.heavy', 'hotpot'));
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'completed' ? current : undefined;
    });
    const xray = await runtime.getXRay(started.runId);

    expect(run.strategy).toBe('grounded_agent_loop');
    expect(xray.degraded).toBe(false);
    expect(provider.callCount).toBe(1);
  });

  it('degrades a heavy scene with a fastPath to fast_tool_route', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [{ text: 'should not be used' }],
    });
    const { runtime } = createTestRuntime({
      scenes: [heavyScene({ fastPath: true })],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
      degradation: degradingController(),
    });

    const started = await runtime.startRun(runRequest('test.heavy', 'hotpot'));
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'completed' ? current : undefined;
    });
    const xray = await runtime.getXRay(started.runId);

    expect(run.strategy).toBe('fast_tool_route');
    expect(xray.degraded).toBe(true);
    expect(provider.callCount).toBe(0);
    expect(tools.executions.map((execution) => execution.name)).toEqual([
      'test.read',
    ]);
  });

  it('keeps the heavy strategy and marks it degraded for java_cache_direct', async () => {
    const tools = createToolset();
    const scene = createScene({
      sceneId: 'test.hitl_cache',
      strategy: 'guarded_hitl_tx',
      allowedTools: ['test.read', 'test.write'],
      outputSchema: z.unknown(),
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
      degradation: {
        triggerOnPeakQps: true,
        fallbackStrategy: 'java_cache_direct',
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      degradation: degradingController(),
    });

    const started = await runtime.startRun(
      runRequest('test.hitl_cache', 'book'),
    );
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'awaiting_confirmation' ? current : undefined;
    });
    const xray = await runtime.getXRay(started.runId);

    expect(run.strategy).toBe('guarded_hitl_tx');
    expect(xray.strategy).toBe('guarded_hitl_tx');
    expect(xray.degraded).toBe(true);
    expect(xray.degradationReason).toBe('peak_qps');
  });

  it('replays historical events past awaiting_confirmation through run_finished', async () => {
    const tools = createToolset();
    const scene = createScene({
      sceneId: 'test.hitl_replay',
      strategy: 'guarded_hitl_tx',
      allowedTools: ['test.read', 'test.write'],
      outputSchema: z.unknown(),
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
        idempotencyKey: (input) => `hitl-replay:${input}`,
        summarize: () => 'saved',
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
    });

    const started = await runtime.startRun(
      runRequest('test.hitl_replay', 'replay'),
    );
    await collectEvents(started.events);
    const proposals = await runtime.listProposals(started.runId);
    expect(proposals).toHaveLength(1);
    const decision = await runtime.decideProposal({
      proposalId: proposals[0]!.proposalId,
      decision: 'approve',
    });
    expect(decision.proposalStatus).toBe('executed');

    const replayEvents = await collectEvents(
      await runtime.eventStream(started.runId, undefined, { follow: true }),
    );
    expect(replayEvents.some((e) => e.eventType === 'proposal_created')).toBe(
      true,
    );
    expect(replayEvents.some((e) => e.eventType === 'run.completed')).toBe(
      true,
    );
    expect(replayEvents.at(-1)?.eventType).toBe('run_finished');
  });
});
