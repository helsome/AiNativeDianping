import { describe, expect, it } from 'vitest';

import {
  BudgetExceededError,
  BudgetGate,
  BudgetOverrunError,
  BudgetSettlementUncertainError,
  InMemoryBudgetStore,
  type BudgetAtomicStore,
  type BudgetCommitResult,
  type BudgetSpent,
} from '../../src/gateway/budget-gate.js';
import {
  GatewayConfigurationError,
  MaxToolCallsExceededError,
  MaxTurnsExceededError,
  ModelGateway,
} from '../../src/gateway/model-gateway.js';
import { PeakDegradationController } from '../../src/gateway/peak-degradation.js';
import { UsageLedger } from '../../src/gateway/usage-ledger.js';
import type {
  ChatProvider,
  ChatRequest,
  ChatResponse,
  GatewayRunLedger,
  GatewayRunRequest,
  GatewayRouting,
  ToolCallGuard,
  ToolExecutor,
} from '../../src/gateway/types.js';
import type { RunStatus, RunStatusUpdate } from '../../src/ledger/types.js';

class ScriptedProvider implements ChatProvider {
  readonly id: string;
  readonly requests: ChatRequest[] = [];
  private readonly responses: readonly ChatResponse[];
  private index = 0;

  constructor(id: string, responses: readonly ChatResponse[]) {
    this.id = id;
    this.responses = responses;
  }

  async complete(request: ChatRequest): Promise<ChatResponse> {
    this.requests.push(request);
    const response = this.responses[this.index];
    this.index += 1;
    if (response === undefined) throw new Error('no scripted response left');
    return response;
  }
}

interface LedgerUpdate {
  runId: string;
  status: RunStatus;
  options: RunStatusUpdate | undefined;
}

class RecordingLedger implements GatewayRunLedger {
  readonly updates: LedgerUpdate[] = [];

  updateRunStatus(
    runId: string,
    status: RunStatus,
    options?: RunStatusUpdate,
  ): void {
    this.updates.push({ runId, status, options });
  }
}

const toolGuard: ToolCallGuard = {
  beforeToolCall: (call) => ({ name: call.name, arguments: call.arguments }),
};

const toolExecutor: ToolExecutor = {
  execute: (call) => ({ content: `executed:${call.name}` }),
};

function chatResponse(overrides: Partial<ChatResponse> = {}): ChatResponse {
  return {
    text: 'ok',
    toolCalls: [],
    usage: {
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      costUsd: 0.01,
    },
    provider: 'scripted',
    model: 'scripted-model',
    stopReason: 'stop',
    ...overrides,
  };
}

function toolCallResponse(): ChatResponse {
  return chatResponse({
    text: '',
    toolCalls: [
      { id: 'call-1', name: 'shop.geo.search', arguments: { keyword: '火锅' } },
    ],
    stopReason: 'tool_use',
  });
}

function routing(
  fastProvider: string,
  reasoningProvider = fastProvider,
): GatewayRouting {
  return {
    fast: { provider: fastProvider, model: 'fast-m' },
    balanced: { provider: reasoningProvider, model: 'balanced-m' },
    reasoning: { provider: reasoningProvider, model: 'reasoning-m' },
  };
}

function runRequest(
  overrides: Partial<GatewayRunRequest> = {},
): GatewayRunRequest {
  return {
    runId: 'run-1',
    userId: 'u1',
    sceneId: 'lbs.quick_find',
    strategy: 'fast_tool_route',
    modelTier: 'fast',
    input: 'hello',
    ...overrides,
  };
}

interface SlowSink {
  ledger: UsageLedger;
  release: () => void;
  appended: () => number;
}

function slowSink(): SlowSink {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let appended = 0;
  const ledger = new UsageLedger({
    sink: {
      append: async () => {
        appended += 1;
        await gate;
      },
    },
  });
  return { ledger, release, appended: () => appended };
}

function trackSettlement(promise: Promise<unknown>): {
  settled: () => boolean;
} {
  let settled = false;
  const tracked = promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  void tracked;
  return { settled: () => settled };
}

async function nextTick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

describe('ModelGateway', () => {
  it('completes a single turn and records cumulative usage', async () => {
    const provider = new ScriptedProvider('fast', [
      chatResponse({ text: 'hi' }),
    ]);
    let usageLedger: UsageLedger | undefined;
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      usageLedgerFactory: () => {
        usageLedger = new UsageLedger();
        return usageLedger;
      },
    });

    const result = await gateway.run(runRequest());

    expect(result).toMatchObject({
      runId: 'run-1',
      status: 'completed',
      text: 'hi',
      turns: 1,
      degraded: false,
    });
    expect(usageLedger?.getTotals().inputTokens).toBe(10);
    expect(provider.requests[0]?.messages).toEqual([
      { role: 'user', content: 'hello' },
    ]);
  });

  it('runs tool calls through the guard and executor, then completes', async () => {
    const provider = new ScriptedProvider('fast', [
      toolCallResponse(),
      chatResponse({
        text: 'found 3 shops',
        usage: {
          inputTokens: 20,
          outputTokens: 7,
          cacheReadTokens: 0,
          costUsd: 0.02,
        },
      }),
    ]);
    const executed: string[] = [];
    let usageLedger: UsageLedger | undefined;
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      policyGuard: toolGuard,
      toolExecutor: {
        execute: (call) => {
          executed.push(call.name);
          return { content: '3 shops' };
        },
      },
      usageLedgerFactory: () => {
        usageLedger = new UsageLedger();
        return usageLedger;
      },
    });

    const result = await gateway.run(runRequest());

    expect(result.turns).toBe(2);
    expect(result.text).toBe('found 3 shops');
    expect(executed).toEqual(['shop.geo.search']);
    expect(provider.requests[1]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'tool',
          toolCallId: 'call-1',
          content: '3 shops',
        }),
      ]),
    );
    expect(
      usageLedger?.getEntries().map((entry) => entry.delta.inputTokens),
    ).toEqual([10, 20]);
    expect(usageLedger?.getTotals().inputTokens).toBe(30);
  });

  it('ends the loop without another model call when every tool result is terminal', async () => {
    const provider = new ScriptedProvider('fast', [
      chatResponse({
        text: 'submitted',
        toolCalls: [
          {
            id: 'call-final',
            name: 'submit_structured_result',
            arguments: { answer: 'done' },
          },
        ],
        stopReason: 'tool_use',
      }),
    ]);
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      policyGuard: toolGuard,
      toolExecutor: {
        execute: () => ({ content: 'accepted', terminate: true }),
      },
    });

    const result = await gateway.run(runRequest());

    expect(result.turns).toBe(1);
    expect(result.text).toBe('submitted');
    expect(provider.requests).toHaveLength(1);
  });

  it('continues the loop when a terminal result shares a batch with a regular tool', async () => {
    const provider = new ScriptedProvider('fast', [
      chatResponse({
        text: '',
        toolCalls: [
          {
            id: 'call-read',
            name: 'shop.geo.search',
            arguments: { keyword: '火锅' },
          },
          {
            id: 'call-final',
            name: 'submit_structured_result',
            arguments: { answer: 'done' },
          },
        ],
        stopReason: 'tool_use',
      }),
      chatResponse({ text: 'follow-up' }),
    ]);
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      policyGuard: toolGuard,
      toolExecutor: {
        execute: (call) => ({
          content: 'ok',
          ...(call.name === 'submit_structured_result'
            ? { terminate: true }
            : {}),
        }),
      },
    });

    const result = await gateway.run(runRequest());

    expect(result.turns).toBe(2);
    expect(result.text).toBe('follow-up');
    expect(provider.requests).toHaveLength(2);
  });

  it('passes the output token limit and abort signal to every provider request', async () => {
    const provider = new ScriptedProvider('fast', [
      toolCallResponse(),
      chatResponse({ text: 'done' }),
    ]);
    const controller = new AbortController();
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      policyGuard: toolGuard,
      toolExecutor,
    });

    await gateway.run(
      runRequest({ maxTokens: 321, signal: controller.signal }),
    );

    expect(provider.requests).toHaveLength(2);
    for (const request of provider.requests) {
      expect(request.maxTokens).toBe(321);
      expect(request.signal).toBe(controller.signal);
    }
  });

  it('blocks tool executions above maxToolCalls', async () => {
    const provider = new ScriptedProvider('fast', [
      chatResponse({
        text: '',
        toolCalls: [
          {
            id: 'call-1',
            name: 'shop.geo.search',
            arguments: { keyword: '火锅' },
          },
          {
            id: 'call-2',
            name: 'shop.geo.search',
            arguments: { keyword: '咖啡' },
          },
        ],
        stopReason: 'tool_use',
      }),
    ]);
    const executed: string[] = [];
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      policyGuard: toolGuard,
      toolExecutor: {
        execute: (call) => {
          executed.push(call.name);
          return { content: 'ok' };
        },
      },
    });

    await expect(
      gateway.run(runRequest({ maxToolCalls: 1 })),
    ).rejects.toBeInstanceOf(MaxToolCallsExceededError);
    expect(executed).toEqual(['shop.geo.search']);
  });

  it('blocks at maxTurns and records a partial max_turns_exceeded run', async () => {
    const provider = new ScriptedProvider('fast', [
      toolCallResponse(),
      toolCallResponse(),
    ]);
    const ledger = new RecordingLedger();
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      policyGuard: toolGuard,
      toolExecutor,
      ledger,
    });

    await expect(
      gateway.run(runRequest({ maxTurns: 2 })),
    ).rejects.toBeInstanceOf(MaxTurnsExceededError);

    expect(ledger.updates[0]).toMatchObject({ status: 'running' });
    const failed = ledger.updates.find((update) => update.status === 'failed');
    expect(failed?.options?.errorCode).toBe('max_turns_exceeded');
    expect(failed?.options?.output).toMatchObject({
      partial: true,
      errorCode: 'max_turns_exceeded',
      turns: 2,
    });
  });

  it('blocks on the budget gate and records a partial budget_exceeded run', async () => {
    const provider = new ScriptedProvider('fast', [
      chatResponse({
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          costUsd: 0.06,
        },
      }),
    ]);
    const ledger = new RecordingLedger();
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      budget: new BudgetGate({ limits: { perUserUsd: 0.05, globalUsd: 1 } }),
      ledger,
    });

    await expect(gateway.run(runRequest())).rejects.toBeInstanceOf(
      BudgetExceededError,
    );

    const failed = ledger.updates.find((update) => update.status === 'failed');
    expect(failed?.options?.errorCode).toBe('budget_exceeded');
    expect(failed?.options?.output).toMatchObject({ partial: true });
  });

  it('routes heavy reasoning to the fast provider when peak degradation is active', async () => {
    const fastProvider = new ScriptedProvider('fast', [
      chatResponse({ text: 'fast answer', provider: 'fast' }),
    ]);
    const reasoningProvider = new ScriptedProvider('reasoning', [
      chatResponse({ text: 'slow answer' }),
    ]);
    const degradation = new PeakDegradationController({
      config: { triggerQps: 1, windowMs: 1_000, cooldownMs: 0 },
      clock: () => 0,
    });
    degradation.recordRequest(0);

    const gateway = new ModelGateway({
      providers: { fast: fastProvider, reasoning: reasoningProvider },
      routing: routing('fast', 'reasoning'),
      degradation,
    });

    const result = await gateway.run(
      runRequest({ strategy: 'grounded_agent_loop', modelTier: 'reasoning' }),
    );

    expect(result.degraded).toBe(true);
    expect(result.degradationReason).toBe('peak_qps');
    expect(result.text).toBe('fast answer');
    expect(fastProvider.requests).toHaveLength(1);
    expect(fastProvider.requests[0]?.model).toBe('fast-m');
    expect(reasoningProvider.requests).toHaveLength(0);
  });

  it('records each gateway request before deciding so production QPS degrades', async () => {
    const fastProvider = new ScriptedProvider('fast', [
      chatResponse({ text: 'fast answer', provider: 'fast' }),
    ]);
    const reasoningProvider = new ScriptedProvider('reasoning', [
      chatResponse({ text: 'reasoning answer' }),
    ]);
    const degradation = new PeakDegradationController({
      config: { triggerQps: 2, windowMs: 1_000, cooldownMs: 0 },
      clock: () => 0,
    });
    const gateway = new ModelGateway({
      providers: { fast: fastProvider, reasoning: reasoningProvider },
      routing: routing('fast', 'reasoning'),
      degradation,
    });
    const request = runRequest({
      strategy: 'grounded_agent_loop',
      modelTier: 'reasoning',
    });

    const first = await gateway.run(request);
    expect(first.degraded).toBe(false);
    expect(first.text).toBe('reasoning answer');

    const second = await gateway.run(request);
    expect(second.degraded).toBe(true);
    expect(second.degradationReason).toBe('peak_qps');
    expect(second.text).toBe('fast answer');
  });

  it('uses the direct responder for java_cache_direct degradation', async () => {
    const provider = new ScriptedProvider('fast', []);
    const degradation = new PeakDegradationController({
      config: {
        triggerQps: 1,
        windowMs: 1_000,
        cooldownMs: 0,
        fallbackStrategy: 'java_cache_direct',
      },
      clock: () => 0,
    });
    degradation.recordRequest(0);

    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      degradation,
      directResponder: {
        respond: () => ({
          text: 'cached answer',
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            costUsd: 0,
          },
        }),
      },
    });

    const result = await gateway.run(
      runRequest({ strategy: 'grounded_agent_loop', modelTier: 'reasoning' }),
    );

    expect(result).toMatchObject({
      text: 'cached answer',
      turns: 0,
      degraded: true,
    });
    expect(provider.requests).toHaveLength(0);
  });

  it('rejects a routing target that has no registered provider', async () => {
    const gateway = new ModelGateway({
      providers: { fast: new ScriptedProvider('fast', []) },
      routing: routing('missing'),
    });

    await expect(gateway.run(runRequest())).rejects.toBeInstanceOf(
      GatewayConfigurationError,
    );
  });

  it('awaits usage persistence before resolving a successful run', async () => {
    const sink = slowSink();
    const gateway = new ModelGateway({
      providers: {
        fast: new ScriptedProvider('fast', [chatResponse({ text: 'hi' })]),
      },
      routing: routing('fast'),
      usageLedgerFactory: () => sink.ledger,
    });

    const promise = gateway.run(runRequest());
    const run = trackSettlement(promise);
    await nextTick();

    expect(sink.appended()).toBe(1);
    expect(run.settled()).toBe(false);

    sink.release();
    await expect(promise).resolves.toMatchObject({ status: 'completed' });
    expect(run.settled()).toBe(true);
  });

  it('awaits usage persistence before maxTurns rejects', async () => {
    const sink = slowSink();
    const provider = new ScriptedProvider('fast', [
      toolCallResponse(),
      toolCallResponse(),
    ]);
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      policyGuard: toolGuard,
      toolExecutor,
      usageLedgerFactory: () => sink.ledger,
    });

    const promise = gateway.run(runRequest({ maxTurns: 2 }));
    const run = trackSettlement(promise);
    const assertion = expect(promise).rejects.toBeInstanceOf(
      MaxTurnsExceededError,
    );
    await nextTick();

    expect(run.settled()).toBe(false);
    sink.release();
    await assertion;
    expect(run.settled()).toBe(true);
  });

  it('awaits usage persistence before a budget failure and keeps the primary error', async () => {
    const sink = slowSink();
    const ledger = new RecordingLedger();
    const gateway = new ModelGateway({
      providers: {
        fast: new ScriptedProvider('fast', [
          chatResponse({
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              cacheReadTokens: 0,
              costUsd: 0.06,
            },
          }),
        ]),
      },
      routing: routing('fast'),
      budget: new BudgetGate({ limits: { perUserUsd: 0.05, globalUsd: 1 } }),
      ledger,
      usageLedgerFactory: () => sink.ledger,
    });

    const promise = gateway.run(runRequest());
    const run = trackSettlement(promise);
    const assertion =
      expect(promise).rejects.toBeInstanceOf(BudgetExceededError);
    await nextTick();

    expect(run.settled()).toBe(false);
    sink.release();
    await assertion;
    expect(
      ledger.updates.find((update) => update.status === 'failed')?.options
        ?.errorCode,
    ).toBe('budget_exceeded');
  });

  it('awaits usage persistence before an ordinary error and rethrows it', async () => {
    const sink = slowSink();
    const provider = new ScriptedProvider('fast', [toolCallResponse()]);
    const gateway = new ModelGateway({
      providers: { fast: provider },
      routing: routing('fast'),
      policyGuard: toolGuard,
      toolExecutor,
      usageLedgerFactory: () => sink.ledger,
    });

    const promise = gateway.run(runRequest());
    const run = trackSettlement(promise);
    const assertion = expect(promise).rejects.toThrow(
      'no scripted response left',
    );
    await nextTick();

    expect(run.settled()).toBe(false);
    sink.release();
    await assertion;
  });

  it('surfaces a budget overrun partial instead of business success', async () => {
    const ledger = new RecordingLedger();
    const committed: BudgetCommitResult = {
      userUsd: 1,
      globalUsd: 1,
      reservedUserUsd: 0,
      reservedGlobalUsd: 0,
      remainingUserUsd: 0,
      remainingGlobalUsd: 0,
      overrunUsd: 0.2,
      globalOverrunUsd: 0.2,
      reservationId: 'res-1',
      actualUsd: 0.6,
      chargedUsd: 0.4,
      commitOverrunUsd: 0.2,
      scope: 'user',
      limitUsd: 1,
      spentUsdBefore: 0.6,
    };
    const store: BudgetAtomicStore = {
      reserve: async (input) => ({
        id: 'res-1',
        userId: input.userId,
        amountUsd: input.amountUsd,
      }),
      commit: async () => committed,
      release: async () => undefined,
      getSpent: async () => zeroSpent(),
    };
    const gateway = new ModelGateway({
      providers: {
        fast: new ScriptedProvider('fast', [
          chatResponse({
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              cacheReadTokens: 0,
              costUsd: 0.6,
            },
          }),
        ]),
      },
      routing: routing('fast'),
      budget: new BudgetGate({
        limits: { perUserUsd: 1, globalUsd: 1 },
        store,
      }),
      ledger,
    });

    const error = await gateway.run(runRequest()).catch((caught) => caught);

    expect(error).toBeInstanceOf(BudgetOverrunError);
    const failed = ledger.updates.find((update) => update.status === 'failed');
    expect(failed?.options?.errorCode).toBe('budget_exceeded');
    expect(failed?.options?.output).toMatchObject({
      partial: true,
      budget: {
        state: 'settled',
        reservationId: 'res-1',
        actualUsd: 0.6,
        chargedUsd: 0.4,
        commitOverrunUsd: 0.2,
      },
    });
  });

  it('never returns success when commit applies but the response is lost, and retries idempotently', async () => {
    const ledger = new RecordingLedger();
    const inner = new InMemoryBudgetStore({
      limits: { perUserUsd: 1, globalUsd: 1 },
    });
    let loseResponse = true;
    const store: BudgetAtomicStore = {
      reserve: (input) => inner.reserve(input),
      commit: async (reservationId, actualUsd) => {
        const result = await inner.commit(reservationId, actualUsd);
        if (loseResponse) {
          loseResponse = false;
          throw new Error('response lost after commit');
        }
        return result;
      },
      release: (reservationId) => inner.release(reservationId),
      getSpent: (userId) => inner.getSpent(userId),
    };
    const gate = new BudgetGate({
      limits: { perUserUsd: 1, globalUsd: 1 },
      store,
    });
    const gateway = new ModelGateway({
      providers: {
        fast: new ScriptedProvider('fast', [
          chatResponse({
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              cacheReadTokens: 0,
              costUsd: 0.3,
            },
          }),
        ]),
      },
      routing: routing('fast'),
      budget: gate,
      ledger,
    });

    const error = await gateway.run(runRequest()).catch((caught) => caught);

    expect(error).toBeInstanceOf(BudgetSettlementUncertainError);
    const uncertain = error as BudgetSettlementUncertainError;
    expect((await inner.getSpent('u1')).userUsd).toBeCloseTo(0.3, 10);
    const failed = ledger.updates.find((update) => update.status === 'failed');
    expect(failed?.options?.errorCode).toBe('budget_settlement_uncertain');
    expect(failed?.options?.output).toMatchObject({
      partial: true,
      budget: {
        state: 'uncertain',
        reservationId: uncertain.reservationId,
        reconciliationRequired: true,
      },
    });

    const retried = await gate.commit(uncertain.reservationId, 0.3);
    expect(retried.chargedUsd).toBeCloseTo(0.3, 10);
    expect((await inner.getSpent('u1')).userUsd).toBeCloseTo(0.3, 10);
  });
});

function zeroSpent(): BudgetSpent {
  return {
    userUsd: 0,
    globalUsd: 0,
    reservedUserUsd: 0,
    reservedGlobalUsd: 0,
    remainingUserUsd: 1,
    remainingGlobalUsd: 1,
    overrunUsd: 0,
    globalOverrunUsd: 0,
  };
}
