import type { DianpingDomainEvent } from '@dianping/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { DeterministicMockProvider } from '../../src/gateway/deterministic-mock-provider.js';
import { InMemoryRuntimeLedger } from '../../src/runtime/in-memory-ledger.js';
import { defineTool } from '../../src/tools/types.js';
import {
  AsyncEventPipeline,
  InMemoryEventDedupStore,
} from '../../src/runtime/engines/async-event-pipeline.js';
import {
  agent,
  collectEvents,
  createMockGateway,
  createScene,
  createTestRuntime,
  createToolset,
  runRequest,
  waitFor,
} from './fixtures.js';

const readCallId = '11111111-1111-4111-8111-111111111111';
const forbiddenCallId = '22222222-2222-4222-8222-222222222222';
const submitCallId = '33333333-3333-4333-8333-333333333333';

function persistedAgentResult(text: string) {
  return {
    text,
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      costUsd: 0,
    },
    turns: 1,
    toolCallCount: 0,
    degraded: false,
    memoryHitCount: 0,
    knowledgeVersionHashes: [],
  };
}

describe('FastToolRouteEngine', () => {
  it('runs one declarative read tool without calling a model', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider();
    const scene = createScene({
      sceneId: 'test.fast',
      strategy: 'fast_tool_route',
      outputSchema: z.object({
        summary: z.string(),
        toolName: z.string(),
        result: z.unknown(),
      }),
      fastPath: {
        toolName: 'test.read',
        buildArguments: (input) => ({ keyword: input }),
        summarize: (result) => {
          const data = result as { items: readonly string[] };
          return `Found ${data.items.length} shops`;
        },
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(runRequest('test.fast', 'hotpot'));
    const events = await collectEvents(started.events);
    const xray = await waitFor(async () => {
      const trace = await runtime.getXRay(started.runId);
      return trace.routeReason === 'route_unavailable' ? undefined : trace;
    });

    expect(tools.executions).toHaveLength(1);
    expect(tools.executions[0]?.name).toBe('test.read');
    expect(provider.callCount).toBe(0);
    expect(xray.strategy).toBe('fast_tool_route');
    expect(xray.toolCallCount).toBe(1);
    expect(xray.turnCount).toBe(0);

    const types = events.map((event) => event.eventType);
    expect(types).toContain('route_decided');
    expect(types).toContain('turn_started');
    expect(types).toContain('tool_called');
    expect(types).toContain('tool.started');
    expect(types).toContain('tool.completed');
    expect(types).toContain('assistant.delta');
    expect(types).toContain('result_submitted');
    expect(types.at(-1)).toBe('run_finished');

    const run = await runtime.getRun(started.runId);
    expect(run.status).toBe('completed');
    expect(run.output).toMatchObject({
      result: {
        summary: 'Found 2 shops',
        toolName: 'test.read',
      },
    });
  });

  it('allows an explicitly configured reversible write on the fast path', async () => {
    const tools = createToolset();
    const scene = createScene({
      sceneId: 'test.fast_write',
      strategy: 'fast_tool_route',
      allowedTools: ['test.write'],
      outputSchema: z.unknown(),
      fastPath: {
        toolName: 'test.write',
        buildArguments: (input) => ({ value: input }),
        summarize: () => 'saved',
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
    });

    const started = await runtime.startRun(
      runRequest('test.fast_write', 'daily-sign'),
    );
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'completed' ? current : undefined;
    });

    expect(run.status).toBe('completed');
    expect(tools.executions.map((execution) => execution.name)).toEqual([
      'test.write',
    ]);
  });

  it('routes a scene-required reversible write to HITL instead of executing it', async () => {
    const tools = createToolset();
    const scene = createScene({
      sceneId: 'test.fast_write_hitl',
      strategy: 'fast_tool_route',
      allowedTools: ['test.write'],
      outputSchema: z.unknown(),
      requireHitlFor: ['reversible_write'],
      fastPath: {
        toolName: 'test.write',
        buildArguments: (input) => ({ value: input }),
        summarize: () => 'saved',
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
    });

    const started = await runtime.startRun(
      runRequest('test.fast_write_hitl', 'daily-sign'),
    );
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'failed' ? current : undefined;
    });

    expect(run.errorCode).toBe('hitl_required');
    expect(tools.executions).toEqual([]);
  });

  it('never executes a financial write directly on the fast path', async () => {
    const tools = createToolset();
    const scene = createScene({
      sceneId: 'test.fast_pay',
      strategy: 'fast_tool_route',
      allowedTools: ['test.pay'],
      outputSchema: z.unknown(),
      fastPath: {
        toolName: 'test.pay',
        buildArguments: () => ({
          payValue: 100,
          actualValue: 80,
          stock: 10,
        }),
        summarize: () => 'paid',
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
    });

    const started = await runtime.startRun(
      runRequest('test.fast_pay', 'buy voucher'),
    );
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'failed' ? current : undefined;
    });

    expect(run.errorCode).toBe('hitl_required');
    expect(tools.executions).toEqual([]);
  });
});

describe('GroundedAgentLoopEngine', () => {
  it('executes a policy-guarded tool then answers through the gateway', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: readCallId,
              name: 'test.read',
              arguments: { keyword: 'hotpot' },
            },
          ],
        },
        {
          text: 'Two shops match your hotpot request.',
          toolCalls: [
            {
              id: submitCallId,
              name: 'submit_structured_result',
              arguments: {
                text: 'Two shops match your hotpot request.',
                evidence: [],
              },
            },
          ],
          usage: { inputTokens: 20, outputTokens: 6, costUsd: 0.002 },
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.agent',
      strategy: 'grounded_agent_loop',
      allowedTools: ['test.read'],
      outputSchema: z.object({
        text: z.string(),
        evidence: z.array(z.string()),
      }),
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.agent', 'find hotpot'),
    );
    const events = await collectEvents(started.events);
    const xray = await waitFor(async () => {
      const trace = await runtime.getXRay(started.runId);
      return trace.routeReason === 'route_unavailable' ? undefined : trace;
    });

    expect(tools.executions).toHaveLength(1);
    expect(tools.executions[0]?.name).toBe('test.read');
    expect(provider.callCount).toBe(2);
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'route_decided',
        'turn_started',
        'tool_called',
        'tool.started',
        'tool.completed',
        'result_submitted',
        'run_finished',
      ]),
    );
    expect(xray.turnCount).toBe(2);
    expect(xray.toolCallCount).toBe(2);
    expect(xray.inputTokens).toBe(23);
    expect(xray.outputTokens).toBe(6);
    expect(xray.totalCostUsd).toBe(0.002);

    const run = await runtime.getRun(started.runId);
    expect(run.status).toBe('completed');
    expect(run.output).toMatchObject({
      result: {
        text: 'Two shops match your hotpot request.',
        evidence: [],
      },
    });
  });

  it('rejects a terminal submission mixed with another tool call before either executes', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: readCallId,
              name: 'test.read',
              arguments: { keyword: 'hotpot' },
            },
            {
              id: submitCallId,
              name: 'submit_structured_result',
              arguments: { text: 'done', evidence: [] },
            },
          ],
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.mixed_terminal_agent',
      strategy: 'grounded_agent_loop',
      allowedTools: ['test.read'],
      outputSchema: z.object({
        text: z.string(),
        evidence: z.array(z.string()),
      }),
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.mixed_terminal_agent', 'find hotpot'),
    );
    await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(run.errorCode).toBe('gateway_configuration');
    expect(tools.executions).toEqual([]);
    expect(provider.callCount).toBe(1);
  });

  it('submits model JSON that validates against the scene output schema', async () => {
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: submitCallId,
              name: 'submit_structured_result',
              arguments: {
                recommendation: 'shop-1',
                confidence: 0.92,
              },
            },
          ],
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.structured_agent',
      strategy: 'grounded_agent_loop',
      allowedTools: [],
      outputSchema: z
        .object({
          recommendation: z.string(),
          confidence: z.number().min(0).max(1),
        })
        .strict(),
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.structured_agent', 'recommend a shop'),
    );
    const events = await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('completed');
    expect(run.output).toMatchObject({
      result: { recommendation: 'shop-1', confidence: 0.92 },
    });
    expect(events.map((event) => event.eventType)).toContain(
      'result_submitted',
    );
  });

  it('rejects submit_structured_result arguments that violate the scene schema', async () => {
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: submitCallId,
              name: 'submit_structured_result',
              arguments: {
                recommendation: 'shop-1',
                confidence: 2,
              },
            },
          ],
        },
        { text: 'The invalid submission should not complete the run.' },
      ],
    });
    const scene = createScene({
      sceneId: 'test.invalid_structured_agent',
      strategy: 'grounded_agent_loop',
      allowedTools: [],
      outputSchema: z
        .object({
          recommendation: z.string(),
          confidence: z.number().min(0).max(1),
        })
        .strict(),
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.invalid_structured_agent', 'recommend a shop'),
    );
    await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(run.errorCode).toBe('structured_result_not_submitted');
    expect(provider.callCount).toBe(2);
  });

  it('does not treat assistant prose as a submitted business result', async () => {
    const provider = new DeterministicMockProvider({
      responses: [
        {
          text: 'Result: {"recommendation":"shop-1","confidence":0.92}',
          usage: { inputTokens: 37, outputTokens: 13, cacheReadTokens: 0, costUsd: 0.01 },
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.non_json_agent',
      strategy: 'grounded_agent_loop',
      allowedTools: [],
      outputSchema: z
        .object({
          recommendation: z.string(),
          confidence: z.number().min(0).max(1),
        })
        .strict(),
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.non_json_agent', 'recommend a shop'),
    );
    await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(run.errorCode).toBe('structured_result_not_submitted');
    expect(await runtime.getXRay(started.runId)).toMatchObject({
      turnCount: 1, inputTokens: 37, outputTokens: 13, totalCostUsd: 0.01,
    });
  });

  it('emits redacted memory and versioned knowledge grounding events', async () => {
    const hash = 'a'.repeat(64);
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: submitCallId,
              name: 'submit_structured_result',
              arguments: { text: 'Grounded answer.', evidence: [hash] },
            },
          ],
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.grounded_events',
      strategy: 'grounded_agent_loop',
      outputSchema: z.object({
        text: z.string(),
        evidence: z.array(z.string()),
      }),
      memory: { recallTopK: 2 },
      knowledge: { enabled: true, requireVersionHash: true },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      gateway: createMockGateway(provider),
      memory: {
        async recall() {
          return [
            {
              id: 'memory-1',
              factKey: 'diet',
              content: 'prefers mild food',
              tags: ['preference'] as const,
              score: 0.9,
              observedAt: '2026-01-01T00:00:00.000Z',
            },
          ];
        },
      },
      knowledge: {
        async searchWithEvidence(query, filter) {
          return {
            status: 'ok' as const,
            shopId: filter.shopId,
            query,
            docVersionHash: hash,
            slices: [
              {
                sliceId: 'slice-1',
                sourceType: 'blog' as const,
                sourceIds: ['blog-1'],
                content: 'verified evidence',
                dimensions: [],
                docVersionHash: hash,
                score: 1,
              },
            ],
          };
        },
      },
    });

    const started = await runtime.startRun(
      runRequest('test.grounded_events', 'find a shop', {
        metadata: { shopId: '101' },
      }),
    );
    const events = await collectEvents(started.events);

    const memoryEvent = events.find(
      (event) => event.eventType === 'memory_recalled',
    );
    const knowledgeEvent = events.find(
      (event) => event.eventType === 'knowledge_cited',
    );
    expect(memoryEvent?.payload).toEqual({ hitCount: 1 });
    expect(knowledgeEvent?.payload).toEqual({ versionHashes: [hash] });
    expect(JSON.stringify(memoryEvent)).not.toContain('prefers mild food');
  });

  it('rejects a structured result that forges or omits the retrieved knowledge hash', async () => {
    const retrievedHash = 'a'.repeat(64);
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: submitCallId,
              name: 'submit_structured_result',
              arguments: {
                text: 'Unsupported answer.',
                evidence: ['b'.repeat(64)],
              },
            },
          ],
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.forged_grounding',
      strategy: 'grounded_agent_loop',
      allowedTools: [],
      outputSchema: z.object({
        text: z.string(),
        evidence: z.array(z.string()),
      }),
      knowledge: { enabled: true, requireVersionHash: true },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      gateway: createMockGateway(provider),
      knowledge: {
        async searchWithEvidence(query, filter) {
          return {
            status: 'ok' as const,
            shopId: filter.shopId,
            query,
            docVersionHash: retrievedHash,
            slices: [],
          };
        },
      },
    });

    const started = await runtime.startRun(
      runRequest(scene.sceneId, 'answer with evidence', {
        metadata: { shopId: '101' },
      }),
    );
    await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(run.errorCode).toBe('grounding_evidence_mismatch');
  });

  it('executes the declared fallback read when verified knowledge is unavailable', async () => {
    const tools = createToolset();
    let providerSawFallback = false;
    const provider = new DeterministicMockProvider({
      rules: [
        {
          when: () => true,
          respond(request) {
            providerSawFallback =
              request.systemPrompt?.includes('Fallback read result') === true &&
              request.systemPrompt.includes(
                'read:answer from live fallback:1234567890123456789:search_miss',
              );
            return {
              toolCalls: [
                {
                  id: submitCallId,
                  name: 'submit_structured_result',
                  arguments: { text: 'Answer grounded by the fallback read.' },
                },
              ],
            };
          },
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.knowledge_fallback',
      strategy: 'grounded_agent_loop',
      allowedTools: ['test.read'],
      outputSchema: z.object({ text: z.string() }),
      knowledge: {
        enabled: true,
        requireVersionHash: false,
        onMissingEvidence: 'fallback_read',
      },
      knowledgeFallback: {
        toolName: 'test.read',
        buildArguments(input, request, gapReason) {
          return {
            keyword: `${input}:${request.userId}:${gapReason}`,
          };
        },
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
      knowledge: {
        async searchWithEvidence(query, filter) {
          return {
            status: 'unavailable' as const,
            shopId: filter.shopId,
            query,
            gapReason: 'search_miss' as const,
          };
        },
      },
    });

    const started = await runtime.startRun(
      runRequest(scene.sceneId, 'answer from live fallback', {
        metadata: { shopId: '101' },
      }),
    );
    await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(providerSawFallback).toBe(true);
    expect(provider.callCount).toBe(1);
    expect(tools.executions).toHaveLength(1);
    expect(tools.executions[0]).toMatchObject({
      name: 'test.read',
      arguments: {
        keyword: 'answer from live fallback:1234567890123456789:search_miss',
      },
    });
    expect(run).toMatchObject({
      status: 'completed',
      output: {
        result: { text: 'Answer grounded by the fallback read.' },
      },
    });
  });

  it('blocks a direct financial tool call proposed by the model', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: readCallId,
              name: 'test.pay',
              arguments: { payValue: 100, actualValue: 80, stock: 10 },
            },
          ],
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.agent_pay',
      strategy: 'grounded_agent_loop',
      allowedTools: ['test.pay'],
      outputSchema: z.unknown(),
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.agent_pay', 'buy voucher'),
    );
    const events = await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'failed' ? current : undefined;
    });

    expect(run.errorCode).toBe('hitl_required');
    expect(tools.executions).toEqual([]);
    expect(events.map((event) => event.eventType)).toContain('tool_blocked');
    expect(events.at(-1)?.eventType).toBe('run_finished');
  });
});

describe('MultiAgentOrchestratorEngine', () => {
  it('ends a role at its own deadline even when the provider never settles', async () => {
    const provider = new DeterministicMockProvider();
    provider.complete = async () => new Promise<never>(() => undefined);
    const scene = createScene({
      sceneId: 'test.role_deadline',
      strategy: 'multi_agent_orchestrator',
      allowedTools: [],
      outputSchema: z.unknown(),
      multiAgent: {
        agents: [
          {
            ...agent('stalled', []),
            timeoutMs: 20,
            grantedPermissions: ['read'],
          },
        ],
        supervisor: agent('supervisor', []),
      },
    });
    const { runtime, ledger } = createTestRuntime({
      scenes: [scene],
      gateway: createMockGateway(provider),
    });
    const started = await runtime.startRun(runRequest(scene.sceneId, 'run bounded role'));
    await collectEvents(started.events);
    expect((await runtime.getRun(started.runId)).status).toBe('failed');
    expect(
      (await ledger.listAgentTasks(started.runId)).map((task) => task.role),
    ).toEqual(['stalled']);
    expect(await runtime.getXRay(started.runId)).toMatchObject({
      failedRole: 'stalled', completedRoles: [],
    });
    expect((await ledger.listAgentTasks(started.runId))[0]).toMatchObject({
      status: 'failed', leaseOwner: null, leaseExpiresAt: null,
    });
  });

  it('scopes each role to its own tool whitelist and synthesizes at the supervisor', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: readCallId,
              name: 'test.read',
              arguments: { keyword: 'hotpot' },
            },
          ],
        },
        { text: 'Research complete.' },
        { text: 'Draft complete.' },
        { text: 'Final answer: try the hotpot shop.' },
      ],
    });
    const scene = createScene({
      sceneId: 'test.multi',
      strategy: 'multi_agent_orchestrator',
      allowedTools: ['test.read', 'test.write'],
      outputSchema: z.object({
        agents: z.array(z.object({ role: z.string(), text: z.string() })),
        final: z.string(),
      }),
      multiAgent: {
        agents: [
          agent('researcher', ['test.read']),
          agent('writer', ['test.write']),
        ],
        supervisor: agent('supervisor', ['test.read']),
      },
    });
    const { runtime, ledger } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.multi', 'hotpot recommendation'),
    );
    const events = await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'completed' ? current : undefined;
    });
    const xray = await runtime.getXRay(started.runId);
    const tasks = await ledger.listAgentTasks(started.runId);

    expect(
      tasks.map((task) => [task.role, task.status, task.fenceToken]),
    ).toEqual([
      ['researcher', 'completed', 1],
      ['writer', 'completed', 1],
      ['supervisor', 'completed', 1],
    ]);
    expect(tasks.every((task) => task.leaseOwner === null)).toBe(true);
    expect(tools.executions.map((execution) => execution.name)).toEqual([
      'test.read',
    ]);
    expect(provider.callCount).toBe(4);
    expect(xray.toolCallCount).toBe(1);
    expect(xray.turnCount).toBe(4);
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'route_decided',
        'turn_started',
        'tool_called',
        'result_submitted',
        'run_finished',
      ]),
    );
    expect(run.output).toMatchObject({
      result: {
        agents: [
          { role: 'researcher', text: 'Research complete.' },
          { role: 'writer', text: 'Draft complete.' },
        ],
        final: 'Final answer: try the hotpot shop.',
      },
    });
  });

  it('resumes after restart from the first unfinished durable role task', async () => {
    const runId = '44444444-4444-4444-8444-444444444444';
    const ledger = new InMemoryRuntimeLedger();
    const request = runRequest('test.multi_resume', 'hotpot recommendation');
    await ledger.createRun({
      runId,
      userScopeHash: 'c'.repeat(64),
      sceneId: 'test.multi_resume',
      strategy: 'multi_agent_orchestrator',
      request,
    });
    const crashedRunClaim = await ledger.claimRun(runId, {
      owner: 'crashed-instance',
    });
    await ledger.updateRunStatus(runId, 'running', {}, crashedRunClaim);
    await ledger.ensureAgentTask({
      runId,
      taskKey: 'role:0:researcher',
      role: 'researcher',
      ordinal: 0,
      input: request.input,
    });
    const researcherClaim = await ledger.claimAgentTask(
      runId,
      'role:0:researcher',
      { leaseOwner: 'crashed-instance' },
    );
    await ledger.completeAgentTask(researcherClaim, {
      result: persistedAgentResult('Research from before restart.'),
    });
    await ledger.ensureAgentTask({
      runId,
      taskKey: 'role:1:writer',
      role: 'writer',
      ordinal: 1,
      input: request.input,
    });
    await ledger.claimAgentTask(runId, 'role:1:writer', {
      leaseOwner: 'crashed-instance',
    });
    await ledger.releaseRunClaim(crashedRunClaim);

    const provider = new DeterministicMockProvider({
      responses: [
        { text: 'Draft after restart.' },
        { text: 'Final answer after restart.' },
      ],
    });
    const scene = createScene({
      sceneId: 'test.multi_resume',
      strategy: 'multi_agent_orchestrator',
      outputSchema: z.object({
        agents: z.array(z.object({ role: z.string(), text: z.string() })),
        final: z.string(),
      }),
      multiAgent: {
        agents: [agent('researcher', []), agent('writer', [])],
        supervisor: agent('supervisor', []),
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      ledger,
      gateway: createMockGateway(provider),
    });

    await runtime.recoverOrphanedRuns();

    expect(provider.callCount).toBe(2);
    await expect(runtime.getRun(runId)).resolves.toMatchObject({
      status: 'completed',
      output: {
        result: {
          agents: [
            { role: 'researcher', text: 'Research from before restart.' },
            { role: 'writer', text: 'Draft after restart.' },
          ],
          final: 'Final answer after restart.',
        },
      },
    });
    expect(
      (await ledger.listAgentTasks(runId)).map((task) => [
        task.role,
        task.status,
        task.fenceToken,
      ]),
    ).toEqual([
      ['researcher', 'completed', 1],
      ['writer', 'completed', 3],
      ['supervisor', 'completed', 1],
    ]);
  });

  it('waits for fresh authentication before resuming a recovered role that can call an authenticated tool', async () => {
    const runId = '55555555-5555-4555-8555-555555555555';
    const ledger = new InMemoryRuntimeLedger();
    const request = runRequest(
      'test.multi_reauthentication',
      'load my voucher orders',
    );
    await ledger.createRun({
      runId,
      userScopeHash: 'd'.repeat(64),
      sceneId: 'test.multi_reauthentication',
      strategy: 'multi_agent_orchestrator',
      request,
    });
    const crashedRunClaim = await ledger.claimRun(runId, {
      owner: 'crashed-instance',
    });
    await ledger.updateRunStatus(runId, 'running', {}, crashedRunClaim);
    await ledger.ensureAgentTask({
      runId,
      taskKey: 'role:0:account-reader',
      role: 'account-reader',
      ordinal: 0,
      input: request.input,
    });
    await ledger.claimAgentTask(runId, 'role:0:account-reader', {
      leaseOwner: 'crashed-instance',
    });
    await ledger.releaseRunClaim(crashedRunClaim);

    const observedAuthTokens: Array<string | undefined> = [];
    const authenticatedTool = defineTool({
      name: 'test.authenticated_read',
      description: 'Read data that belongs to the authenticated user',
      permission: 'read',
      requiresAuth: true,
      inputSchema: z.object({}).strict(),
      execute(_input, context) {
        observedAuthTokens.push(context.authToken);
        return { content: 'orders loaded', data: { count: 1 } };
      },
    });
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: '66666666-6666-4666-8666-666666666666',
              name: authenticatedTool.name,
              arguments: {},
            },
          ],
        },
        { text: 'Account data loaded after reauthentication.' },
        { text: 'Final answer after reauthentication.' },
      ],
    });
    const scene = createScene({
      sceneId: 'test.multi_reauthentication',
      strategy: 'multi_agent_orchestrator',
      allowedTools: [authenticatedTool.name],
      outputSchema: z.object({
        agents: z.array(z.object({ role: z.string(), text: z.string() })),
        final: z.string(),
      }),
      multiAgent: {
        agents: [agent('account-reader', [authenticatedTool.name])],
        supervisor: agent('supervisor', []),
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: [authenticatedTool],
      ledger,
      gateway: createMockGateway(provider),
    });

    await runtime.recoverOrphanedRuns();

    expect(provider.callCount).toBe(0);
    expect(observedAuthTokens).toEqual([]);
    await expect(runtime.getRun(runId)).resolves.toMatchObject({
      status: 'awaiting_reauthentication',
      errorCode: 'reauthentication_required',
    });

    const resumed = await runtime.resumeRun(runId, {
      authToken: 'fresh-auth-token',
    });

    expect(provider.callCount).toBe(3);
    expect(observedAuthTokens).toEqual(['fresh-auth-token']);
    expect(resumed).toMatchObject({
      status: 'completed',
      errorCode: null,
      output: {
        result: {
          agents: [
            {
              role: 'account-reader',
              text: 'Account data loaded after reauthentication.',
            },
          ],
          final: 'Final answer after reauthentication.',
        },
      },
    });
  });

  it('fails the run before executing a role tool outside its whitelist', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: readCallId,
              name: 'test.read',
              arguments: { keyword: 'hotpot' },
            },
          ],
        },
        { text: 'Research complete.' },
        {
          toolCalls: [
            {
              id: forbiddenCallId,
              name: 'test.read',
              arguments: { keyword: 'forbidden' },
            },
          ],
        },
      ],
    });
    const scene = createScene({
      sceneId: 'test.multi',
      strategy: 'multi_agent_orchestrator',
      allowedTools: ['test.read', 'test.write'],
      outputSchema: z.unknown(),
      multiAgent: {
        agents: [
          agent('researcher', ['test.read']),
          agent('writer', ['test.write']),
        ],
        supervisor: agent('supervisor', ['test.read']),
      },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.multi', 'hotpot recommendation'),
    );
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'failed' ? current : undefined;
    });

    expect(run.errorCode).toBe('tool_not_allowed');
    expect(
      tools.executions.filter((execution) => execution.name === 'test.read'),
    ).toHaveLength(1);
  });
});

describe('AsyncEventPipelineEngine', () => {
  it('processes a metadata event and reports a duplicate on redelivery', async () => {
    const handled: DianpingDomainEvent[] = [];
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: (event) => {
        handled.push(event);
      },
    });
    const scene = createScene({
      sceneId: 'test.async',
      strategy: 'async_event_pipeline',
      outputSchema: z.object({
        eventId: z.string(),
        outcome: z.string(),
      }),
      async: { eventTypes: ['blog.created'] },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: [],
      asyncPipeline: pipeline,
    });
    const event = {
      schemaVersion: 1,
      eventId: '33333333-3333-4333-8333-333333333333',
      aggregateId: '9007199254740993',
      occurredAt: '2026-01-01T00:00:00.000+00:00',
      eventType: 'blog.created',
      aggregateType: 'blog',
      payload: {
        blogId: '9007199254740993',
        userId: '1234567890123456789',
        shopId: '42',
      },
    };

    const first = await runtime.startRun(
      runRequest('test.async', 'process blog event', { metadata: { event } }),
    );
    const firstEvents = await collectEvents(first.events);
    await waitFor(async () => {
      const run = await runtime.getRun(first.runId);
      return run.status === 'completed' ? run : undefined;
    });

    const second = await runtime.startRun(
      runRequest('test.async', 'process blog event', { metadata: { event } }),
    );
    await collectEvents(second.events);
    const duplicateRun = await waitFor(async () => {
      const run = await runtime.getRun(second.runId);
      return run.status === 'completed' ? run : undefined;
    });

    expect(handled).toHaveLength(1);
    expect(firstEvents.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'route_decided',
        'turn_started',
        'result_submitted',
        'run_finished',
      ]),
    );
    expect((await runtime.getRun(first.runId)).output).toMatchObject({
      result: { eventId: event.eventId, outcome: 'processed' },
    });
    expect(duplicateRun.output).toMatchObject({
      result: { eventId: event.eventId, outcome: 'duplicate' },
    });
  });

  it('rejects an event type outside the scene async plan', async () => {
    const handled: DianpingDomainEvent[] = [];
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: (event) => {
        handled.push(event);
      },
    });
    const scene = createScene({
      sceneId: 'test.async_shop',
      strategy: 'async_event_pipeline',
      outputSchema: z.unknown(),
      async: { eventTypes: ['shop.updated'] },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: [],
      asyncPipeline: pipeline,
    });

    const started = await runtime.startRun(
      runRequest('test.async_shop', 'blog event', {
        metadata: {
          event: {
            schemaVersion: 1,
            eventId: '33333333-3333-4333-8333-333333333333',
            aggregateId: '9007199254740993',
            occurredAt: '2026-01-01T00:00:00.000+00:00',
            eventType: 'blog.created',
            aggregateType: 'blog',
            payload: {
              blogId: '9007199254740993',
              userId: '1234567890123456789',
              shopId: '42',
            },
          },
        },
      }),
    );
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'failed' ? current : undefined;
    });

    expect(run.errorCode).toBe('engine_configuration');
    expect(handled).toEqual([]);
  });

  it('scopes deduplication per scene so a shared pipeline does not leak', async () => {
    const handled: DianpingDomainEvent[] = [];
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: (event) => {
        handled.push(event);
      },
    });
    const scenes = [
      createScene({
        sceneId: 'test.async_a',
        strategy: 'async_event_pipeline',
        outputSchema: z.object({ eventId: z.string(), outcome: z.string() }),
        async: { eventTypes: ['blog.created'] },
      }),
      createScene({
        sceneId: 'test.async_b',
        strategy: 'async_event_pipeline',
        outputSchema: z.object({ eventId: z.string(), outcome: z.string() }),
        async: { eventTypes: ['blog.created'] },
      }),
    ];
    const { runtime } = createTestRuntime({
      scenes,
      tools: [],
      asyncPipeline: pipeline,
    });
    const event = {
      schemaVersion: 1,
      eventId: '33333333-3333-4333-8333-333333333333',
      aggregateId: '9007199254740993',
      occurredAt: '2026-01-01T00:00:00.000+00:00',
      eventType: 'blog.created',
      aggregateType: 'blog',
      payload: {
        blogId: '9007199254740993',
        userId: '1234567890123456789',
        shopId: '42',
      },
    };

    for (const sceneId of ['test.async_a', 'test.async_b']) {
      const started = await runtime.startRun(
        runRequest(sceneId, 'process blog event', { metadata: { event } }),
      );
      await collectEvents(started.events);
      const run = await waitFor(async () => {
        const current = await runtime.getRun(started.runId);
        return current.status === 'completed' ? current : undefined;
      });
      expect(run.output).toMatchObject({
        result: { eventId: event.eventId, outcome: 'processed' },
      });
    }
    expect(handled).toHaveLength(2);

    const redelivery = await runtime.startRun(
      runRequest('test.async_a', 'process blog event', {
        metadata: { event },
      }),
    );
    await collectEvents(redelivery.events);
    const duplicate = await waitFor(async () => {
      const current = await runtime.getRun(redelivery.runId);
      return current.status === 'completed' ? current : undefined;
    });
    expect(duplicate.output).toMatchObject({
      result: { eventId: event.eventId, outcome: 'duplicate' },
    });
    expect(handled).toHaveLength(2);
  });

  it('fails a run that carries no metadata event', async () => {
    const pipeline = new AsyncEventPipeline({
      dedupStore: new InMemoryEventDedupStore(),
      handler: () => {},
    });
    const scene = createScene({
      sceneId: 'test.async',
      strategy: 'async_event_pipeline',
      outputSchema: z.object({ eventId: z.string(), outcome: z.string() }),
      async: { eventTypes: ['blog.created'] },
    });
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: [],
      asyncPipeline: pipeline,
    });

    const started = await runtime.startRun(
      runRequest('test.async', 'missing event'),
    );
    await collectEvents(started.events);
    const run = await waitFor(async () => {
      const current = await runtime.getRun(started.runId);
      return current.status === 'failed' ? current : undefined;
    });

    expect(run.errorCode).toBe('engine_configuration');
  });
});
