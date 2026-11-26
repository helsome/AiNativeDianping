import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ModelGateway } from '../../src/gateway/model-gateway.js';
import type {
  ChatProvider,
  ChatRequest,
  ChatResponse,
} from '../../src/gateway/types.js';
import type { TraceEvent } from '../../src/observability/types.js';
import type { SceneManifest } from '../../src/runtime/scene-manifest.js';
import { defineTool } from '../../src/tools/types.js';
import {
  collectEvents,
  createMockGateway,
  createScene,
  createTestRuntime,
  createToolset,
  runRequest,
} from './fixtures.js';
import { DeterministicMockProvider } from '../../src/gateway/deterministic-mock-provider.js';

function withPolicy(
  scene: SceneManifest,
  policy: Partial<SceneManifest['policy']>,
): SceneManifest {
  return { ...scene, policy: { ...scene.policy, ...policy } };
}

class WaitingProvider implements ChatProvider {
  readonly id = 'waiting';
  readonly requests: ChatRequest[] = [];

  complete(request: ChatRequest): Promise<ChatResponse> {
    this.requests.push(request);
    return new Promise<ChatResponse>((_resolve, reject) => {
      const signal = request.signal;
      if (signal === undefined) {
        reject(new Error('missing model abort signal'));
        return;
      }
      const abort = (): void => reject(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  }
}

describe('SceneManifest execution constraints', () => {
  it('blocks a direct tool before execution when maxToolCalls is zero', async () => {
    const observed: TraceEvent[] = [];
    const tools = createToolset();
    const scene = withPolicy(
      createScene({
        sceneId: 'test.no_direct_tools',
        strategy: 'fast_tool_route',
        outputSchema: z.unknown(),
        fastPath: {
          toolName: 'test.read',
          buildArguments: (input) => ({ keyword: input }),
          summarize: () => 'unused',
        },
      }),
      { maxToolCalls: 0 },
    );
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      observer: { observe: (event) => observed.push(event) },
    });

    const started = await runtime.startRun(
      runRequest('test.no_direct_tools', 'hotpot'),
    );
    const events = await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(run.errorCode).toBe('max_tool_calls_exceeded');
    expect(tools.executions).toEqual([]);
    expect(events.map((event) => event.eventType)).toContain('tool_blocked');
    expect(events.map((event) => event.eventType)).not.toContain(
      'tool.started',
    );
    expect(observed.map((event) => event.type)).toEqual([
      'run.started',
      'run.completed',
    ]);
  });

  it('shares maxToolCalls across grounded gateway tool calls', async () => {
    const tools = createToolset();
    const provider = new DeterministicMockProvider({
      responses: [
        {
          toolCalls: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              name: 'test.read',
              arguments: { keyword: 'hotpot' },
            },
            {
              id: '22222222-2222-4222-8222-222222222222',
              name: 'test.read',
              arguments: { keyword: 'coffee' },
            },
          ],
        },
      ],
    });
    const scene = withPolicy(
      createScene({
        sceneId: 'test.one_grounded_tool',
        strategy: 'grounded_agent_loop',
        allowedTools: ['test.read'],
        outputSchema: z.unknown(),
      }),
      { maxToolCalls: 1 },
    );
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: tools.definitions,
      gateway: createMockGateway(provider),
    });

    const started = await runtime.startRun(
      runRequest('test.one_grounded_tool', 'find shops'),
    );
    const events = await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(run.errorCode).toBe('max_tool_calls_exceeded');
    expect(tools.executions).toHaveLength(1);
    expect(
      events.filter((event) => event.eventType === 'tool.started'),
    ).toHaveLength(1);
    expect(events.map((event) => event.eventType)).toContain('tool_blocked');
  });

  it('aborts a model call at the scene timeout and keeps standard events', async () => {
    const provider = new WaitingProvider();
    const route = { provider: provider.id, model: 'waiting-model' };
    const gateway = new ModelGateway({
      providers: { [provider.id]: provider },
      routing: { fast: route, balanced: route, reasoning: route },
    });
    const scene = withPolicy(
      createScene({
        sceneId: 'test.model_timeout',
        strategy: 'grounded_agent_loop',
        allowedTools: [],
        outputSchema: z.unknown(),
      }),
      { timeoutMs: 10 },
    );
    const { runtime } = createTestRuntime({ scenes: [scene], gateway });

    const started = await runtime.startRun(
      runRequest('test.model_timeout', 'wait forever'),
    );
    const events = await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]?.signal?.aborted).toBe(true);
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining(['route_decided', 'turn_started', 'run_finished']),
    );
    expect(events.map((event) => event.eventType)).not.toContain(
      'result_submitted',
    );
  });

  it('aborts a direct tool call at the scene timeout', async () => {
    const observed: TraceEvent[] = [];
    const receivedSignals: AbortSignal[] = [];
    const slowTool = defineTool({
      name: 'test.slow',
      description: 'Wait until cancelled',
      permission: 'read',
      inputSchema: z.object({ keyword: z.string() }).strict(),
      execute(_input, context) {
        const signal = context.signal;
        if (signal === undefined) throw new Error('missing tool abort signal');
        receivedSignals.push(signal);
        return new Promise<never>((_resolve, reject) => {
          const abort = (): void => reject(signal.reason);
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        });
      },
    });
    const scene = withPolicy(
      createScene({
        sceneId: 'test.tool_timeout',
        strategy: 'fast_tool_route',
        allowedTools: ['test.slow'],
        outputSchema: z.unknown(),
        fastPath: {
          toolName: 'test.slow',
          buildArguments: (input) => ({ keyword: input }),
          summarize: () => 'unused',
        },
      }),
      { timeoutMs: 10 },
    );
    const { runtime } = createTestRuntime({
      scenes: [scene],
      tools: [slowTool],
      observer: { observe: (event) => observed.push(event) },
    });

    const started = await runtime.startRun(
      runRequest('test.tool_timeout', 'wait forever'),
    );
    const events = await collectEvents(started.events);
    const run = await runtime.getRun(started.runId);

    expect(run.status).toBe('failed');
    expect(receivedSignals).toHaveLength(1);
    expect(receivedSignals[0]?.aborted).toBe(true);
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining([
        'tool_called',
        'tool.started',
        'tool.completed',
        'run_finished',
      ]),
    );
    expect(observed).toContainEqual(
      expect.objectContaining({ type: 'tool.completed', ok: false }),
    );
  });
});
