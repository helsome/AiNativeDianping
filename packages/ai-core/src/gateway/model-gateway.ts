import { isImageMimeType } from '@dianping/contracts';
import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type JsonObject,
  type Message,
  type Model,
  type TranscriptContext,
  type Usage,
} from '@earendil-works/pi-ai';

import {
  BudgetExceededError,
  BudgetOverrunError,
  BudgetSettlementUncertainError,
  type BudgetCommitResult,
  type BudgetGate,
  type BudgetReservation,
} from './budget-gate.js';
import type {
  PeakDegradationController,
  DegradationDecision,
} from './peak-degradation.js';
import {
  UsageLedger,
  ZERO_USAGE,
  addUsage,
  cloneUsage,
} from './usage-ledger.js';
import type {
  ChatMessage,
  ChatProvider,
  ChatRequest,
  ChatResponse,
  DirectResponder,
  GatewayBudgetAccounting,
  GatewayErrorCode,
  GatewayRunLedger,
  GatewayRunRequest,
  GatewayRunResult,
  GatewayRouting,
  GatewayTerminalOutcome,
  ModelRoute,
  ModelTier,
  TokenUsage,
  ToolCallGuard,
  ToolExecutor,
} from './types.js';
import type { RunStatus, RunStatusUpdate } from '../ledger/types.js';

export interface ModelGatewayOptions {
  providers: Readonly<Record<string, ChatProvider>>;
  routing: GatewayRouting;
  budget?: BudgetGate | undefined;
  degradation?: PeakDegradationController | undefined;
  policyGuard?: ToolCallGuard | undefined;
  toolExecutor?: ToolExecutor | undefined;
  ledger?: GatewayRunLedger | undefined;
  usageLedgerFactory?:
    ((runId: string, usageScope: string) => UsageLedger) | undefined;
  directResponder?: DirectResponder | undefined;
  defaultMaxTurns?: number | undefined;
}

export class GatewayConfigurationError extends Error {
  readonly code = 'gateway_configuration';
  readonly status = 500;

  constructor(message: string) {
    super(message);
    this.name = 'GatewayConfigurationError';
  }
}

export class MaxTurnsExceededError extends Error {
  readonly code = 'max_turns_exceeded';
  readonly status = 422;
  readonly maxTurns: number;
  readonly outcome: GatewayTerminalOutcome;

  constructor(maxTurns: number, outcome: GatewayTerminalOutcome) {
    super(`Model gateway exceeded maxTurns (${maxTurns})`);
    this.name = 'MaxTurnsExceededError';
    this.maxTurns = maxTurns;
    this.outcome = outcome;
  }
}

export class MaxToolCallsExceededError extends Error {
  readonly code = 'max_tool_calls_exceeded';
  readonly status = 422;
  readonly maxToolCalls: number;

  constructor(maxToolCalls: number) {
    super(`Model gateway exceeded maxToolCalls (${maxToolCalls})`);
    this.name = 'MaxToolCallsExceededError';
    this.maxToolCalls = maxToolCalls;
  }
}

export class ModelGateway {
  private readonly providers: Readonly<Record<string, ChatProvider>>;
  private readonly routing: GatewayRouting;
  private readonly budget: BudgetGate | undefined;
  private readonly degradation: PeakDegradationController | undefined;
  private readonly policyGuard: ToolCallGuard | undefined;
  private readonly toolExecutor: ToolExecutor | undefined;
  private readonly ledger: GatewayRunLedger | undefined;
  private readonly usageLedgerFactory:
    ((runId: string, usageScope: string) => UsageLedger) | undefined;
  private readonly directResponder: DirectResponder | undefined;
  private readonly defaultMaxTurns: number;

  constructor(options: ModelGatewayOptions) {
    if (Object.keys(options.providers).length === 0) {
      throw new GatewayConfigurationError(
        'At least one chat provider is required',
      );
    }
    this.providers = options.providers;
    this.routing = options.routing;
    this.budget = options.budget;
    this.degradation = options.degradation;
    this.policyGuard = options.policyGuard;
    this.toolExecutor = options.toolExecutor;
    this.ledger = options.ledger;
    this.usageLedgerFactory = options.usageLedgerFactory;
    this.directResponder = options.directResponder;
    this.defaultMaxTurns = options.defaultMaxTurns ?? 8;
    if (!Number.isInteger(this.defaultMaxTurns) || this.defaultMaxTurns < 1) {
      throw new GatewayConfigurationError(
        'defaultMaxTurns must be a positive integer',
      );
    }
  }

  async run(request: GatewayRunRequest): Promise<GatewayRunResult> {
    return this.execute(request, true);
  }

  /** Route selection happens before there is a durable run to attach usage to. */
  async classify(
    request: Pick<
      GatewayRunRequest,
      | 'runId'
      | 'userId'
      | 'input'
      | 'systemPrompt'
      | 'estimatedCostUsd'
      | 'signal'
    >,
  ): Promise<GatewayRunResult> {
    return this.execute(
      {
        ...request,
        sceneId: 'routing.semantic',
        strategy: 'fast_tool_route',
        modelTier: 'fast',
        maxTurns: 1,
        maxToolCalls: 0,
        maxTokens: 128,
      },
      false,
    );
  }

  private async execute(
    request: GatewayRunRequest,
    hasDurableRun: boolean,
  ): Promise<GatewayRunResult> {
    const maxTurns = request.maxTurns ?? this.defaultMaxTurns;
    if (!Number.isInteger(maxTurns) || maxTurns < 1) {
      throw new GatewayConfigurationError(
        'maxTurns must be a positive integer',
      );
    }
    if (
      request.maxToolCalls !== undefined &&
      (!Number.isInteger(request.maxToolCalls) || request.maxToolCalls < 0)
    ) {
      throw new GatewayConfigurationError(
        'maxToolCalls must be a non-negative integer',
      );
    }
    if (
      request.maxTokens !== undefined &&
      (!Number.isInteger(request.maxTokens) || request.maxTokens < 1)
    ) {
      throw new GatewayConfigurationError(
        'maxTokens must be a positive integer',
      );
    }

    const ledger = hasDurableRun ? this.ledger : undefined;
    const usageLedger =
      (hasDurableRun
        ? this.usageLedgerFactory?.(request.runId, request.usageScope ?? 'run')
        : undefined) ?? new UsageLedger();
    this.degradation?.recordRequest();
    const decision: DegradationDecision = this.degradation?.decide(
      request.strategy,
    ) ?? {
      route: request.strategy,
      degraded: false,
      qps: 0,
    };

    let reservation: BudgetReservation | undefined;
    try {
      if (ledger !== undefined) {
        await ledger.updateRunStatus(request.runId, 'running');
      }
      if (this.budget) {
        reservation = await this.budget.reserve(
          request.userId,
          request.estimatedCostUsd ?? 0,
          hasDurableRun ? request.runId : undefined,
        );
      }

      const execution =
        decision.degraded && decision.route === 'java_cache_direct'
          ? await this.runDirect(request, usageLedger, decision, reservation)
          : await this.runModel(
              request,
              usageLedger,
              decision,
              maxTurns,
              request.maxToolCalls,
              reservation,
            );

      const settlement = await this.commitReservation(reservation, usageLedger);
      if (settlement !== undefined && settlement.commitOverrunUsd > 0) {
        const outcome = buildOutcome(
          request,
          usageLedger.getLastSnapshot(),
          usageLedger.getEntries().length,
          decision,
          {
            errorCode: 'budget_exceeded',
            text: 'budget_exceeded',
            budget: budgetAccounting(settlement),
          },
        );
        await this.recordTerminalSafe(ledger, outcome);
        await this.flushUsage(usageLedger);
        throw new BudgetOverrunError(settlement, request.userId);
      }

      await this.recordTerminal(ledger, execution.outcome);
      await this.flushUsage(usageLedger);
      return execution.result;
    } catch (error) {
      const turns = usageLedger.getEntries().length;
      if (error instanceof BudgetOverrunError) {
        // Terminal partial outcome already recorded and flushed above.
        throw error;
      }
      if (error instanceof BudgetSettlementUncertainError) {
        await this.recordTerminalSafe(
          ledger,
          buildOutcome(
            request,
            usageLedger.getLastSnapshot(),
            turns,
            decision,
            {
              errorCode: 'budget_settlement_uncertain',
              text: 'budget_settlement_uncertain',
              budget: uncertainAccounting(error),
            },
          ),
        );
        await this.flushUsage(usageLedger);
        throw error;
      }

      let settlement: BudgetCommitResult | undefined;
      try {
        settlement = await this.commitReservation(reservation, usageLedger);
      } catch (commitError) {
        const uncertain =
          commitError instanceof BudgetSettlementUncertainError
            ? commitError
            : new BudgetSettlementUncertainError({
                reservationId: reservation?.id ?? '<none>',
                userId: request.userId,
                actualUsd: usageLedger.getLastSnapshot().costUsd,
                cause: commitError,
              });
        await this.recordTerminalSafe(
          ledger,
          buildOutcome(
            request,
            usageLedger.getLastSnapshot(),
            turns,
            decision,
            {
              errorCode: 'budget_settlement_uncertain',
              text: 'budget_settlement_uncertain',
              budget: uncertainAccounting(
                uncertain,
                error instanceof Error ? error.message : String(error),
              ),
            },
          ),
        );
        await this.flushUsage(usageLedger);
        throw uncertain;
      }

      if (error instanceof MaxTurnsExceededError) {
        if (settlement !== undefined && settlement.commitOverrunUsd > 0) {
          error.outcome.budget = budgetAccounting(settlement);
        }
        await this.recordTerminalSafe(ledger, error.outcome);
        await this.flushUsage(usageLedger);
        throw error;
      }
      if (error instanceof MaxToolCallsExceededError) {
        await this.recordTerminalSafe(
          ledger,
          buildOutcome(
            request,
            usageLedger.getLastSnapshot(),
            turns,
            decision,
            {
              errorCode: 'max_tool_calls_exceeded',
              text: 'max_tool_calls_exceeded',
              ...(settlement !== undefined
                ? { budget: budgetAccounting(settlement) }
                : {}),
            },
          ),
        );
        await this.flushUsage(usageLedger);
        throw error;
      }
      if (error instanceof BudgetExceededError) {
        await this.recordTerminalSafe(
          ledger,
          buildOutcome(
            request,
            usageLedger.getLastSnapshot(),
            turns,
            decision,
            {
              errorCode: 'budget_exceeded',
              text: 'budget_exceeded',
              ...(settlement !== undefined
                ? { budget: budgetAccounting(settlement) }
                : {}),
            },
          ),
        );
        await this.flushUsage(usageLedger);
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      await this.recordTerminalSafe(
        ledger,
        buildOutcome(request, usageLedger.getLastSnapshot(), turns, decision, {
          errorCode: 'run_failed',
          text: message,
          ...(settlement !== undefined
            ? { budget: budgetAccounting(settlement) }
            : {}),
        }),
      );
      await this.flushUsage(usageLedger);
      throw error;
    }
  }

  /**
   * Settles the reservation exactly once. Any failure is surfaced as an
   * uncertain settlement so callers never report business success while the
   * accounting outcome is unknown. The reservation is deliberately not
   * released: callers/reconcilers can retry `commit` by reservation id.
   */
  private async commitReservation(
    reservation: BudgetReservation | undefined,
    usageLedger: UsageLedger,
  ): Promise<BudgetCommitResult | undefined> {
    if (this.budget === undefined || reservation === undefined)
      return undefined;
    const actualUsd = usageLedger.getLastSnapshot().costUsd;
    try {
      return await this.budget.commit(reservation, actualUsd);
    } catch (error) {
      if (error instanceof BudgetSettlementUncertainError) throw error;
      throw new BudgetSettlementUncertainError({
        reservationId: reservation.id,
        userId: reservation.userId,
        actualUsd,
        cause: error,
      });
    }
  }

  private async flushUsage(usageLedger: UsageLedger): Promise<void> {
    try {
      await usageLedger.flush();
    } catch {
      // Sink failures are already routed through UsageLedger.onSinkError.
    }
  }

  private async recordTerminalSafe(
    ledger: GatewayRunLedger | undefined,
    outcome: GatewayTerminalOutcome,
  ): Promise<void> {
    try {
      await this.recordTerminal(ledger, outcome);
    } catch {
      // Ledger persistence must not mask the run's primary error.
    }
  }

  private async runDirect(
    request: GatewayRunRequest,
    usageLedger: UsageLedger,
    decision: DegradationDecision,
    reservation: BudgetReservation | undefined,
  ): Promise<GatewayExecution> {
    if (!this.directResponder) {
      throw new GatewayConfigurationError(
        'java_cache_direct degradation requires a directResponder',
      );
    }
    request.signal?.throwIfAborted();
    const direct = await this.directResponder.respond(request);
    request.signal?.throwIfAborted();
    const usage =
      direct.usage === undefined
        ? cloneUsage(ZERO_USAGE)
        : cloneUsage(direct.usage);
    const snapshot = usageLedger.onTurnUsage(usage, {
      provider: 'direct_cache',
      model: 'java_cache_direct',
    });
    request.onUsageSnapshot?.(snapshot);
    if (reservation !== undefined) {
      await this.budget?.recordActual(reservation, usage.costUsd);
    }
    await this.budget?.assertCanAfford(request.userId, usage.costUsd);

    const outcome = buildOutcome(request, usage, 0, decision, {
      text: direct.text,
    });
    return { result: toResult(outcome), outcome };
  }

  private async runModel(
    request: GatewayRunRequest,
    usageLedger: UsageLedger,
    decision: DegradationDecision,
    maxTurns: number,
    maxToolCalls: number | undefined,
    reservation: BudgetReservation | undefined,
  ): Promise<GatewayExecution> {
    if (request.usePiAgentLoop === true) {
      return this.runPiAgent(
        request,
        usageLedger,
        decision,
        maxTurns,
        maxToolCalls,
        reservation,
      );
    }

    const tier: ModelTier = decision.degraded ? 'fast' : request.modelTier;
    const route = this.resolveRoute(tier);
    const provider = this.providers[route.provider];
    if (!provider) {
      throw new GatewayConfigurationError(
        `Unknown chat provider: ${route.provider}`,
      );
    }

    const messages: ChatMessage[] = [
      { role: 'user', content: request.input, images: request.images },
    ];
    let cumulative = cloneUsage(ZERO_USAGE);
    let toolCallCount = 0;

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      request.signal?.throwIfAborted();
      const response = await provider.complete(
        this.buildChatRequest(route, request, messages),
      );
      request.signal?.throwIfAborted();
      cumulative = addUsage(cumulative, response.usage);
      const snapshot = usageLedger.onTurnUsage(cumulative, {
        provider: response.provider,
        model: response.model,
      });
      request.onUsageSnapshot?.(snapshot);
      if (reservation !== undefined) {
        await this.budget?.recordActual(reservation, cumulative.costUsd);
      }
      await this.budget?.assertCanAfford(request.userId, cumulative.costUsd);

      messages.push({
        role: 'assistant',
        content: response.text,
        ...(response.toolCalls.length > 0
          ? { toolCalls: response.toolCalls }
          : {}),
      });

      if (response.toolCalls.length === 0) {
        const outcome = buildOutcome(request, cumulative, turn, decision, {
          text: response.text,
        });
        return { result: toResult(outcome), outcome };
      }

      const policyGuard = request.policyGuard ?? this.policyGuard;
      const toolExecutor = request.toolExecutor ?? this.toolExecutor;
      if (!policyGuard || !toolExecutor) {
        throw new GatewayConfigurationError(
          'Tool calls require both a policyGuard and a toolExecutor',
        );
      }

      let terminateAfterBatch = true;
      for (const call of response.toolCalls) {
        const context = {
          runId: request.runId,
          userId: request.userId,
          sceneId: request.sceneId,
          turn,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        };
        request.signal?.throwIfAborted();
        const guarded = await policyGuard.beforeToolCall(call, context);
        if (maxToolCalls !== undefined && toolCallCount >= maxToolCalls) {
          throw new MaxToolCallsExceededError(maxToolCalls);
        }
        toolCallCount += 1;
        request.signal?.throwIfAborted();
        const result = await toolExecutor.execute(guarded, context);
        terminateAfterBatch &&= result.terminate === true;
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: guarded.name,
          content: result.content,
          ...(result.isError === true ? { isError: true } : {}),
        });
      }
      if (terminateAfterBatch) {
        const outcome = buildOutcome(request, cumulative, turn, decision, {
          text: response.text,
        });
        return { result: toResult(outcome), outcome };
      }
    }

    const outcome = buildOutcome(request, cumulative, maxTurns, decision, {
      errorCode: 'max_turns_exceeded',
      text: 'max_turns_exceeded',
    });
    throw new MaxTurnsExceededError(maxTurns, outcome);
  }

  private async runPiAgent(
    request: GatewayRunRequest,
    usageLedger: UsageLedger,
    decision: DegradationDecision,
    maxTurns: number,
    maxToolCalls: number | undefined,
    reservation: BudgetReservation | undefined,
  ): Promise<GatewayExecution> {
    const tier: ModelTier = decision.degraded ? 'fast' : request.modelTier;
    const route = this.resolveRoute(tier);
    const provider = this.providers[route.provider];
    if (!provider) {
      throw new GatewayConfigurationError(
        `Unknown chat provider: ${route.provider}`,
      );
    }

    const policyGuard = request.policyGuard ?? this.policyGuard;
    const toolExecutor = request.toolExecutor ?? this.toolExecutor;
    const toolSpecs = request.tools ?? [];
    if (toolSpecs.length > 0 && (!policyGuard || !toolExecutor)) {
      throw new GatewayConfigurationError(
        'Tool calls require both a policyGuard and a toolExecutor',
      );
    }

    let cumulative = cloneUsage(ZERO_USAGE);
    let turns = 0;
    let toolCallCount = 0;
    let terminalError: unknown;
    const guardedCalls = new Map<
      string,
      {
        call: { name: string; arguments: Record<string, unknown> };
        turn: number;
      }
    >();

    const tools: AgentTool<any>[] = toolSpecs.map((spec) => ({
      name: spec.name,
      label: spec.name,
      description: spec.description ?? spec.name,
      parameters: spec.parameters,
      async execute(toolCallId, _params, signal) {
        const guarded = guardedCalls.get(toolCallId);
        if (guarded === undefined || toolExecutor === undefined) {
          throw new GatewayConfigurationError(
            `Tool call ${toolCallId} was not approved for execution`,
          );
        }
        const result = await toolExecutor.execute(guarded.call, {
          runId: request.runId,
          userId: request.userId,
          sceneId: request.sceneId,
          turn: guarded.turn,
          ...(signal === undefined ? {} : { signal }),
        });
        return {
          content: [{ type: 'text' as const, text: result.content }],
          details: {},
          ...(result.isError === true ? { isError: true } : {}),
          ...(result.terminate === true ? { terminate: true } : {}),
        };
      },
    }));

    const model = piModel(route, (request.images?.length ?? 0) > 0);
    const agent = new Agent({
      initialState: {
        systemPrompt: request.systemPrompt ?? '',
        model,
        tools,
      },
      toolExecution: 'sequential',
      finishTurn: async ({ message }) => {
        const toolCalls = message.content.filter(
          (
            item,
          ): item is Extract<
            (typeof message.content)[number],
            { type: 'toolCall' }
          > => item.type === 'toolCall',
        );
        const terminalToolNames = new Set(request.terminalToolNames ?? []);
        if (
          toolCalls.length > 1 &&
          toolCalls.some((item) => terminalToolNames.has(item.name))
        ) {
          terminalError = new GatewayConfigurationError(
            'A terminal tool call must be the only tool call in its turn',
          );
          return { action: 'end' };
        }
        for (const item of toolCalls) {
          if (toolSpecs.some((spec) => spec.name === item.name)) {
            continue;
          }
          if (policyGuard === undefined) {
            terminalError = new GatewayConfigurationError(
              `Unknown tool call: ${item.name}`,
            );
            return { action: 'end' };
          }
          try {
            await policyGuard.beforeToolCall(
              {
                id: item.id,
                name: item.name,
                arguments: { ...item.arguments },
              },
              {
                runId: request.runId,
                userId: request.userId,
                sceneId: request.sceneId,
                turn: turns,
                ...(request.signal === undefined
                  ? {}
                  : { signal: request.signal }),
              },
            );
            terminalError = new GatewayConfigurationError(
              `Unknown tool call: ${item.name}`,
            );
          } catch (error) {
            terminalError = error;
          }
          return { action: 'end' };
        }
        return terminalError === undefined ? undefined : { action: 'end' };
      },
      beforeToolCall: async ({ assistantMessage, toolCall, args }) => {
        const batchToolCalls = assistantMessage.content.filter(
          (item) => item.type === 'toolCall',
        );
        const terminalToolNames = new Set(request.terminalToolNames ?? []);
        if (
          batchToolCalls.length > 1 &&
          batchToolCalls.some((item) => terminalToolNames.has(item.name))
        ) {
          terminalError ??= new GatewayConfigurationError(
            'A terminal tool call must be the only tool call in its turn',
          );
          return {
            block: true,
            reason: messageOf(terminalError),
            terminate: true,
          };
        }
        if (terminalError !== undefined) {
          return {
            block: true,
            reason: messageOf(terminalError),
            terminate: true,
          };
        }
        if (policyGuard === undefined) {
          terminalError = new GatewayConfigurationError(
            'Tool calls require a policyGuard',
          );
          return {
            block: true,
            reason: messageOf(terminalError),
            terminate: true,
          };
        }
        try {
          const guarded = await policyGuard.beforeToolCall(
            {
              id: toolCall.id,
              name: toolCall.name,
              arguments: recordArguments(args),
            },
            {
              runId: request.runId,
              userId: request.userId,
              sceneId: request.sceneId,
              turn: turns,
              ...(request.signal === undefined
                ? {}
                : { signal: request.signal }),
            },
          );
          if (maxToolCalls !== undefined && toolCallCount >= maxToolCalls) {
            terminalError = new MaxToolCallsExceededError(maxToolCalls);
            return {
              block: true,
              reason: messageOf(terminalError),
              terminate: true,
            };
          }
          toolCallCount += 1;
          guardedCalls.set(toolCall.id, { call: guarded, turn: turns });
          return undefined;
        } catch (error) {
          terminalError = error;
          return {
            block: true,
            reason: messageOf(error),
            terminate: true,
          };
        }
      },
      streamFn: async (_model, context, options) => {
        turns += 1;
        if (turns > maxTurns) {
          terminalError = new MaxTurnsExceededError(
            maxTurns,
            buildOutcome(request, cumulative, maxTurns, decision, {
              errorCode: 'max_turns_exceeded',
              text: 'max_turns_exceeded',
            }),
          );
          return piErrorStream(model, messageOf(terminalError));
        }

        try {
          const response = await provider.complete({
            model: route.model,
            messages: piMessagesToChat(context),
            ...(request.systemPrompt === undefined
              ? {}
              : { systemPrompt: request.systemPrompt }),
            ...(request.tools === undefined ? {} : { tools: request.tools }),
            ...(request.maxTokens === undefined
              ? {}
              : { maxTokens: request.maxTokens }),
            ...(options?.signal === undefined
              ? request.signal === undefined
                ? {}
                : { signal: request.signal }
              : { signal: options.signal }),
          });
          cumulative = addUsage(cumulative, response.usage);
          const snapshot = usageLedger.onTurnUsage(cumulative, {
            provider: response.provider,
            model: response.model,
          });
          request.onUsageSnapshot?.(snapshot);
          if (reservation !== undefined) {
            await this.budget?.recordActual(reservation, cumulative.costUsd);
          }
          await this.budget?.assertCanAfford(
            request.userId,
            cumulative.costUsd,
          );
          return piResponseStream(response, model);
        } catch (error) {
          terminalError = error;
          return piErrorStream(model, messageOf(error));
        }
      },
    });

    const abort = () => agent.abort();
    request.signal?.addEventListener('abort', abort, { once: true });
    try {
      request.signal?.throwIfAborted();
      await agent.prompt(
        request.input,
        request.images === undefined ? undefined : [...request.images],
      );
    } finally {
      request.signal?.removeEventListener('abort', abort);
    }

    if (terminalError !== undefined) throw terminalError;
    if (agent.state.errorMessage !== undefined) {
      throw new Error(agent.state.errorMessage);
    }

    const finalMessage = [...agent.state.messages]
      .reverse()
      .find(
        (message): message is AssistantMessage => message.role === 'assistant',
      );
    if (finalMessage === undefined) {
      throw new GatewayConfigurationError(
        'Pi Agent Core completed without an assistant message',
      );
    }
    const text = finalMessage.content
      .filter((item) => item.type === 'text')
      .map((item) => item.text)
      .join('');
    const outcome = buildOutcome(request, cumulative, turns, decision, {
      text,
    });
    return { result: toResult(outcome), outcome };
  }

  private buildChatRequest(
    route: ModelRoute,
    request: GatewayRunRequest,
    messages: readonly ChatMessage[],
  ): ChatRequest {
    return {
      model: route.model,
      messages: [...messages],
      ...(request.systemPrompt !== undefined
        ? { systemPrompt: request.systemPrompt }
        : {}),
      ...(request.tools !== undefined ? { tools: request.tools } : {}),
      ...(request.maxTokens === undefined
        ? {}
        : { maxTokens: request.maxTokens }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    };
  }

  private resolveRoute(tier: ModelTier): ModelRoute {
    const route = this.routing[tier];
    if (route !== undefined) return route;
    return this.routing.fast;
  }

  private async recordTerminal(
    ledger: GatewayRunLedger | undefined,
    outcome: GatewayTerminalOutcome,
  ): Promise<void> {
    if (ledger === undefined) return;
    const status: RunStatus =
      outcome.status === 'completed' ? 'completed' : 'failed';
    const output: Record<string, unknown> = {
      partial: outcome.status === 'partial',
      text: outcome.text,
      turns: outcome.turns,
      usage: outcome.usage,
      degraded: outcome.degraded,
    };
    if (outcome.errorCode !== undefined) output.errorCode = outcome.errorCode;
    if (outcome.budget !== undefined) output.budget = outcome.budget;
    if (outcome.degradationReason !== undefined) {
      output.degradationReason = outcome.degradationReason;
    }
    const update: RunStatusUpdate = { output };
    if (outcome.errorCode !== undefined) update.errorCode = outcome.errorCode;
    if (outcome.status === 'partial') update.errorMessage = outcome.text;
    await ledger.updateRunStatus(outcome.runId, status, update);
  }
}

interface GatewayExecution {
  result: GatewayRunResult;
  outcome: GatewayTerminalOutcome;
}

function buildOutcome(
  request: GatewayRunRequest,
  usage: TokenUsage,
  turns: number,
  decision: DegradationDecision,
  options: {
    text: string;
    errorCode?: GatewayErrorCode | undefined;
    budget?: GatewayBudgetAccounting | undefined;
  },
): GatewayTerminalOutcome {
  return {
    runId: request.runId,
    status: options.errorCode === undefined ? 'completed' : 'partial',
    text: options.text,
    turns,
    usage: cloneUsage(usage),
    degraded: decision.degraded,
    ...(options.errorCode !== undefined
      ? { errorCode: options.errorCode }
      : {}),
    ...(options.budget !== undefined ? { budget: options.budget } : {}),
    ...(decision.degraded && decision.reason !== undefined
      ? { degradationReason: decision.reason }
      : {}),
  };
}

function budgetAccounting(result: BudgetCommitResult): GatewayBudgetAccounting {
  return {
    state: 'settled',
    reservationId: result.reservationId,
    actualUsd: result.actualUsd,
    chargedUsd: result.chargedUsd,
    commitOverrunUsd: result.commitOverrunUsd,
  };
}

function uncertainAccounting(
  error: BudgetSettlementUncertainError,
  reason?: string,
): GatewayBudgetAccounting {
  return {
    state: 'uncertain',
    reservationId: error.reservationId,
    actualUsd: error.actualUsd,
    reconciliationRequired: true,
    ...(reason !== undefined
      ? { reason }
      : error.cause instanceof Error
        ? { reason: error.cause.message }
        : {}),
  };
}

function toResult(outcome: GatewayTerminalOutcome): GatewayRunResult {
  return {
    runId: outcome.runId,
    status: 'completed',
    text: outcome.text,
    turns: outcome.turns,
    usage: cloneUsage(outcome.usage),
    degraded: outcome.degraded,
    ...(outcome.degradationReason !== undefined
      ? { degradationReason: outcome.degradationReason }
      : {}),
  };
}

function piModel(route: ModelRoute, hasImages: boolean): Model<Api> {
  return {
    id: route.model,
    name: route.model,
    api: 'dianping-model-gateway',
    provider: route.provider,
    baseUrl: 'internal://dianping-model-gateway',
    input: hasImages ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: true,
    contextWindow: 1_000_000,
    maxTokens: 100_000,
  };
}

function piResponseStream(response: ChatResponse, model: Model<Api>) {
  const stream = createAssistantMessageEventStream();
  const timestamp = Date.now();
  const content: AssistantMessage['content'] = [
    ...(response.text.length === 0
      ? []
      : [{ type: 'text' as const, text: response.text }]),
    ...response.toolCalls.map((call) => ({
      type: 'toolCall' as const,
      id: call.id,
      name: call.name,
      arguments: jsonObject(call.arguments),
    })),
  ];
  const stopReason =
    response.stopReason === 'tool_use'
      ? 'toolUse'
      : response.stopReason === 'error'
        ? 'error'
        : response.stopReason;
  const message: AssistantMessage = {
    role: 'assistant',
    content,
    api: model.api,
    provider: response.provider,
    model: response.model,
    usage: piUsage(response.usage),
    stopReason,
    timestamp,
  };
  stream.push({
    type: 'start',
    partial: {
      ...message,
      content: [],
      usage: piUsage(ZERO_USAGE),
      stopReason: 'pending',
    },
  });
  if (stopReason === 'error') {
    stream.push({
      type: 'error',
      reason: 'error',
      error: { ...message, errorMessage: response.text || 'Model error' },
    });
  } else {
    stream.push({ type: 'done', reason: stopReason, message });
  }
  return stream;
}

function piErrorStream(model: Model<Api>, errorMessage: string) {
  const stream = createAssistantMessageEventStream();
  stream.push({
    type: 'error',
    reason: 'error',
    error: {
      role: 'assistant',
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: piUsage(ZERO_USAGE),
      stopReason: 'error',
      errorMessage,
      timestamp: Date.now(),
    },
  });
  return stream;
}

function piMessagesToChat(context: TranscriptContext): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const message of context.messages as Message[]) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      const images =
        typeof message.content === 'string'
          ? []
          : message.content.flatMap((block) =>
              block.type === 'image' && isImageMimeType(block.mimeType)
                ? [
                    {
                      type: 'image' as const,
                      data: block.data,
                      mimeType: block.mimeType,
                    },
                  ]
                : [],
            );
      messages.push({
        role: 'user',
        content:
          typeof message.content === 'string'
            ? message.content
            : message.content
                .flatMap((block) => (block.type === 'text' ? [block.text] : []))
                .join(''),
        ...(images.length === 0 ? {} : { images }),
      });
      continue;
    }
    if (message.role === 'assistant') {
      const toolCalls = message.content
        .filter((item) => item.type === 'toolCall')
        .map((item) => ({
          id: item.id,
          name: item.name,
          arguments: { ...item.arguments },
        }));
      messages.push({
        role: 'assistant',
        content: message.content
          .filter((item) => item.type === 'text')
          .map((item) => item.text)
          .join(''),
        ...(toolCalls.length === 0 ? {} : { toolCalls }),
      });
      continue;
    }
    messages.push({
      role: 'tool',
      toolCallId: message.toolCallId,
      name: message.toolName,
      content: contentText(message.content),
      ...(message.isError ? { isError: true } : {}),
    });
  }
  return messages;
}

function contentText(
  content: string | readonly { type: string; text?: string }[],
): string {
  if (typeof content === 'string') return content;
  return content
    .map((item) => (item.type === 'text' ? (item.text ?? '') : '[image]'))
    .join('');
}

function recordArguments(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function jsonObject(value: Record<string, unknown>): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

function piUsage(usage: TokenUsage): Usage {
  return {
    input: usage.inputTokens,
    output: usage.outputTokens,
    cacheRead: usage.cacheReadTokens,
    cacheWrite: 0,
    totalTokens: usage.inputTokens + usage.outputTokens,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: usage.costUsd,
      totalFromProvider: true,
    },
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
