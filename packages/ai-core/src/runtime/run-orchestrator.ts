import { randomUUID } from 'node:crypto';

import {
  aiRunRequestSchema,
  xRayTraceSummarySchema,
  type AiRunRequest,
  type AiStreamEvent,
  type ExecutionStrategy,
  type XRayTraceSummary,
} from '@dianping/contracts';

import { hashUserScope } from '../memory/scope.js';
import {
  MaxTurnsExceededError,
  ModelGateway,
} from '../gateway/model-gateway.js';
import type {
  DegradationReason,
  PeakDegradationController,
} from '../gateway/peak-degradation.js';
import type { TraceEvent } from '../observability/types.js';
import { PolicyViolationError } from '../policy/errors.js';
import type { PolicyGuard } from '../policy/policy-guard.js';
import { JavaBridgeUncertainError } from '../tools/java-bridge-client.js';
import type { TypedToolRegistry } from '../tools/typed-tool-registry.js';
import type { EngineMetrics, RuntimeLedger } from './types.js';
import { ZERO_ENGINE_METRICS } from './types.js';
import type {
  RecoveredRun,
  RunEvent,
  RunExecutionClaim,
  RunRecord,
  RunStatus,
} from '../ledger/types.js';
import { IntentRouter, type RouteDecision } from './intent-router.js';
import { SceneRegistry } from './scene-registry.js';
import type { SceneManifest } from './scene-manifest.js';
import {
  AsyncEventPipeline,
  AsyncEventPipelineEngine,
} from './engines/async-event-pipeline.js';
import { FastToolRouteEngine } from './engines/fast-tool-route.js';
import { GroundedAgentLoopEngine } from './engines/grounded-agent-loop.js';
import { GuardedHitlTxEngine } from './engines/guarded-hitl-tx.js';
import { MultiAgentOrchestratorEngine } from './engines/multi-agent-orchestrator.js';
import {
  EngineConfigurationError,
  EngineNotImplementedError,
} from './engine-helpers.js';
import {
  HitlCoordinator,
  type HitlDecisionResult,
  type ProposalDecision,
} from './hitl-coordinator.js';
import {
  buildXRaySummary,
  EventChannel,
  LedgerRunEventEmitter,
  RuntimeEventHub,
  streamEventFromRecord,
} from './stream.js';
import type {
  EngineContext,
  EngineOutcome,
  KnowledgeEvidencePort,
  MemoryRecallPort,
  RunEventEmitter,
  RuntimeObserver,
  StrategyEngine,
} from './types.js';

export interface AiRuntimeOptions {
  ledger: RuntimeLedger;
  scenes: SceneRegistry;
  tools: TypedToolRegistry;
  policy: PolicyGuard;
  router?: IntentRouter;
  gateway?: ModelGateway;
  degradation?: PeakDegradationController;
  memory?: MemoryRecallPort;
  knowledge?: KnowledgeEvidencePort;
  observer?: RuntimeObserver;
  asyncPipeline?: AsyncEventPipeline;
  engines?: Partial<Record<ExecutionStrategy, StrategyEngine>>;
  hub?: RuntimeEventHub;
  clock?: () => Date;
  uuid?: () => string;
  leaseOwnerPrefix?: string;
  hitlLeaseTtlMs?: number;
  runOwner?: string;
  followPollMs?: number;
  fallbackSceneId?: string;
}

export interface StartRunOptions {
  authToken?: string;
  signal?: AbortSignal;
}

export interface StartedRun {
  runId: string;
  events: AsyncIterable<AiStreamEvent>;
}

export interface EventStreamOptions {
  follow?: boolean;
}

interface ExecuteRunInput {
  runId: string;
  request: AiRunRequest;
  route: RouteDecision;
  decision: RuntimeDegradationDecision;
  strategy: ExecutionStrategy;
  engine: StrategyEngine;
  emitter: LedgerRunEventEmitter;
  claim: RunExecutionClaim;
  startedAt: string;
  options: StartRunOptions;
}

interface RuntimeDegradationDecision {
  strategy: ExecutionStrategy;
  degraded: boolean;
  reason?: DegradationReason | undefined;
  qps: number;
  degradedScene?: SceneManifest | undefined;
}

const HEAVY_STRATEGIES: ReadonlySet<ExecutionStrategy> = new Set([
  'grounded_agent_loop',
  'guarded_hitl_tx',
  'multi_agent_orchestrator',
]);

/**
 * The kernel orchestrator: route, create a durable run, execute exactly one
 * strategy engine, persist status and X-Ray, and expose replayable events.
 */
export class AiRuntime {
  private readonly ledger: RuntimeLedger;
  private readonly scenes: SceneRegistry;
  private readonly tools: TypedToolRegistry;
  private readonly policy: PolicyGuard;
  private readonly router: IntentRouter;
  private readonly gateway: ModelGateway | undefined;
  private readonly degradation: PeakDegradationController | undefined;
  private readonly memory: MemoryRecallPort | undefined;
  private readonly knowledge: KnowledgeEvidencePort | undefined;
  private readonly observer: RuntimeObserver | undefined;
  private readonly fallbackSceneId: string | undefined;
  private readonly engines = new Map<ExecutionStrategy, StrategyEngine>();
  private readonly hub: RuntimeEventHub;
  private readonly hitl: HitlCoordinator;
  private readonly clock: () => Date;
  private readonly uuid: () => string;
  private readonly runOwner: string;
  private readonly followPollMs: number;

  constructor(options: AiRuntimeOptions) {
    this.ledger = options.ledger;
    this.scenes = options.scenes;
    this.tools = options.tools;
    this.policy = options.policy;
    this.gateway = options.gateway;
    this.degradation = options.degradation;
    this.memory = options.memory;
    this.knowledge = options.knowledge;
    this.observer = options.observer;
    this.fallbackSceneId = options.fallbackSceneId;
    this.hub = options.hub ?? new RuntimeEventHub();
    this.clock = options.clock ?? (() => new Date());
    this.uuid = options.uuid ?? randomUUID;
    this.runOwner =
      options.runOwner ??
      `${options.leaseOwnerPrefix ?? 'runtime'}:${process.pid}:${randomUUID()}`;
    this.followPollMs = options.followPollMs ?? 100;
    this.router =
      options.router ??
      new IntentRouter(this.scenes, {
        ...(options.fallbackSceneId === undefined
          ? {}
          : { fallbackSceneId: options.fallbackSceneId }),
      });

    this.registerEngine(new FastToolRouteEngine());
    this.registerEngine(new GroundedAgentLoopEngine());
    this.registerEngine(new GuardedHitlTxEngine());
    this.registerEngine(new MultiAgentOrchestratorEngine());
    if (options.asyncPipeline !== undefined) {
      this.registerEngine(new AsyncEventPipelineEngine(options.asyncPipeline));
    }
    for (const [strategy, engine] of Object.entries(options.engines ?? {})) {
      if (engine !== undefined) {
        this.engines.set(strategy as ExecutionStrategy, engine);
      }
    }

    this.hitl = new HitlCoordinator({
      ledger: this.ledger,
      scenes: this.scenes,
      tools: this.tools,
      policy: this.policy,
      hub: this.hub,
      clock: this.clock,
      uuid: this.uuid,
      ...(options.leaseOwnerPrefix === undefined
        ? {}
        : { leaseOwnerPrefix: options.leaseOwnerPrefix }),
      ...(options.hitlLeaseTtlMs === undefined
        ? {}
        : { leaseTtlMs: options.hitlLeaseTtlMs }),
    });
  }

  async startRun(
    request: AiRunRequest,
    options: StartRunOptions = {},
  ): Promise<StartedRun> {
    const routed = this.router.route(request);
    const decision = this.decideStrategy(routed.scene);
    const strategy = decision.strategy;
    const route: RouteDecision = {
      ...routed,
      scene: decision.degradedScene ?? routed.scene,
      strategy,
      ...(decision.degraded
        ? {
            reason: `${routed.reason}:degraded:${decision.degradedScene?.sceneId ?? routed.scene.sceneId}`,
          }
        : {}),
    };
    const engine = this.engines.get(strategy);
    if (engine === undefined) {
      throw new EngineNotImplementedError(
        `No engine is registered for ${strategy}`,
      );
    }

    const runId = this.uuid();
    await this.ledger.createRun({
      runId,
      userScopeHash: hashUserScope(request.userId),
      sceneId: route.scene.sceneId,
      strategy,
      request,
      status: 'queued',
    });
    const claim = await this.ledger.claimRun(runId, {
      owner: this.runOwner,
    });
    this.observe({
      type: 'run.started',
      runId,
      sceneId: route.scene.sceneId,
      strategy,
      modelTier: route.scene.modelTier,
      occurredAt: this.clock().toISOString(),
    });

    const emitter = new LedgerRunEventEmitter({
      runId,
      ledger: this.ledger,
      hub: this.hub,
      uuid: this.uuid,
      claim,
      initialCursor: null,
    });
    const channel = new EventChannel();
    const unsubscribe = this.hub.subscribe(runId, (event) => {
      channel.push(event);
      if (closesLiveStream(event)) {
        unsubscribe();
        channel.close();
      }
    });

    const startedAt = this.clock().toISOString();
    void this.executeRun({
      runId,
      request,
      route,
      decision,
      strategy,
      engine,
      emitter,
      claim,
      startedAt,
      options,
    })
      .catch(async (error: unknown) => {
        await this.failRun(
          runId,
          route,
          strategy,
          decision,
          emitter,
          claim,
          startedAt,
          error,
        );
      })
      .finally(async () => {
        unsubscribe();
        channel.close();
        await this.ledger.releaseRunClaim(claim).catch(() => undefined);
      });

    return { runId, events: channel };
  }

  async getRun(runId: string): Promise<RunRecord> {
    return this.ledger.getRun(runId);
  }

  async recoverOrphanedRuns(): Promise<RecoveredRun[]> {
    const recovered = await this.ledger.recoverOrphanedRuns({
      owner: this.runOwner,
    });
    for (const item of recovered) {
      const run = await this.ledger.getRun(item.runId);
      if (
        run.status === 'queued' &&
        run.strategy === 'multi_agent_orchestrator'
      ) {
        if (await this.remainingMultiAgentRequiresAuth(run)) {
          await this.pauseForReauthentication(run);
        } else {
          await this.resumeMultiAgentRun(run);
        }
      }
    }
    return recovered;
  }

  async resumeRun(runId: string, options: StartRunOptions): Promise<RunRecord> {
    if (options.authToken === undefined) {
      throw new EngineConfigurationError(
        'Resuming this run requires fresh user authentication',
      );
    }
    const run = await this.ledger.getRun(runId);
    if (
      run.status !== 'awaiting_reauthentication' ||
      run.strategy !== 'multi_agent_orchestrator'
    ) {
      throw new EngineConfigurationError(
        `Run ${runId} is not awaiting multi-agent reauthentication`,
      );
    }
    await this.resumeMultiAgentRun(run, options, 'awaiting_reauthentication');
    return this.ledger.getRun(runId);
  }

  async listProposals(runId: string) {
    return this.ledger.listProposals(runId);
  }

  async getProposal(proposalId: string) {
    return this.ledger.getProposal(proposalId);
  }

  async getEvents(runId: string, lastEventId?: string): Promise<RunEvent[]> {
    return listAllEventsAfter(this.ledger, runId, lastEventId);
  }

  async eventStream(
    runId: string,
    lastEventId?: string,
    options: EventStreamOptions = {},
  ): Promise<AsyncIterable<AiStreamEvent>> {
    await this.ledger.getRun(runId);
    const follow = options.follow ?? true;
    const channel = new EventChannel();
    const seen = new Set<string>();
    const buffered: AiStreamEvent[] = [];
    let persistedCursor = lastEventId;
    let replaying = true;
    let finished = false;
    let unsubscribe = (): void => {};

    const finish = (): void => {
      if (finished) return;
      finished = true;
      unsubscribe();
      channel.close();
    };
    const pushRecord = (record: RunEvent, closeOnPause = true): void => {
      persistedCursor = record.eventId;
      const event = streamEventFromRecord(runId, record);
      if (event === undefined || seen.has(event.eventId)) return;
      seen.add(event.eventId);
      channel.push(event);
      if (
        closeOnPause
          ? closesLiveStream(event)
          : event.eventType === 'run_finished'
      ) {
        finish();
      }
    };

    unsubscribe = this.hub.subscribe(runId, (event) => {
      if (seen.has(event.eventId)) return;
      if (replaying) {
        buffered.push(event);
        return;
      }
      seen.add(event.eventId);
      channel.push(event);
      if (closesLiveStream(event)) finish();
    });

    const replay = await listAllEventsAfter(this.ledger, runId, lastEventId);
    for (const record of replay) pushRecord(record, false);
    replaying = false;
    for (const event of buffered) {
      if (seen.has(event.eventId)) continue;
      seen.add(event.eventId);
      channel.push(event);
      if (closesLiveStream(event)) finish();
    }

    const afterReplay = await this.ledger.getRun(runId);
    if (!follow || finished || closesLiveStreamForStatus(afterReplay.status)) {
      if (follow && !finished) {
        const finalEvents = await listAllEventsAfter(this.ledger, runId, persistedCursor);
        for (const record of finalEvents) pushRecord(record, false);
      }
      finish();
      return channel;
    }

    void (async () => {
      try {
        while (!finished) {
          await delay(this.followPollMs);
          if (finished) break;
          const page = await this.ledger.listEventsAfter(
            runId,
            persistedCursor,
            { limit: 1_000 },
          );
          for (const record of page) pushRecord(record);
          if (finished) break;
          const run = await this.ledger.getRun(runId);
          if (closesLiveStreamForStatus(run.status)) {
            const finalEvents = await listAllEventsAfter(this.ledger, runId, persistedCursor);
            for (const record of finalEvents) pushRecord(record);
            finish();
          }
        }
      } catch {
        finish();
      }
    })();
    return channel;
  }

  async getXRay(runId: string): Promise<XRayTraceSummary> {
    const run = await this.ledger.getRun(runId);
    const stored = await latestEventPayload(this.ledger, runId, 'runtime.xray');
    if (stored !== undefined) {
      const parsed = xRayTraceSummarySchema.safeParse(stored);
      if (parsed.success) {
        return xRayTraceSummarySchema.parse({
          ...parsed.data,
          status: run.status,
          ...(run.completedAt === null ? {} : { completedAt: run.completedAt }),
        });
      }
    }
    return buildXRaySummary({
      runId,
      sceneId: run.sceneId,
      strategy: run.strategy,
      status: run.status,
      routeReason: 'route_unavailable',
      turnCount: 0,
      toolCallCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
      degraded: false,
      startedAt: run.createdAt,
      ...(run.completedAt === null ? {} : { completedAt: run.completedAt }),
    });
  }

  async decideProposal(input: {
    proposalId: string;
    decision: ProposalDecision;
    leaseOwner?: string;
    authToken?: string;
  }): Promise<HitlDecisionResult> {
    return this.hitl.decide(input);
  }

  private registerEngine(engine: StrategyEngine): void {
    this.engines.set(engine.strategy, engine);
  }

  private decideStrategy(scene: SceneManifest): RuntimeDegradationDecision {
    if (this.degradation === undefined) {
      return { strategy: scene.strategy, degraded: false, qps: 0 };
    }

    this.degradation.recordRequest();
    const snapshot = this.degradation.snapshot();
    const unchanged: RuntimeDegradationDecision = {
      strategy: scene.strategy,
      degraded: false,
      qps: snapshot.qps,
    };
    if (!snapshot.degraded || !HEAVY_STRATEGIES.has(scene.strategy)) {
      return unchanged;
    }
    const appliesToScene =
      snapshot.reason === 'manual_drill' || scene.degradation.triggerOnPeakQps;
    if (!appliesToScene) return unchanged;

    const reason = snapshot.reason;
    if (scene.degradation.fallbackStrategy === 'java_cache_direct') {
      return {
        strategy: scene.strategy,
        degraded: true,
        ...(reason === undefined ? {} : { reason }),
        qps: snapshot.qps,
        degradedScene: scene,
      };
    }

    if (scene.fastPath !== undefined) {
      return {
        strategy: 'fast_tool_route',
        degraded: true,
        ...(reason === undefined ? {} : { reason }),
        qps: snapshot.qps,
        degradedScene: scene,
      };
    }

    if (this.fallbackSceneId !== undefined) {
      const fallbackScene = this.scenes.get(this.fallbackSceneId);
      if (fallbackScene.fastPath !== undefined) {
        return {
          strategy: 'fast_tool_route',
          degraded: true,
          ...(reason === undefined ? {} : { reason }),
          qps: snapshot.qps,
          degradedScene: fallbackScene,
        };
      }
    }

    return unchanged;
  }

  private async executeRun(input: ExecuteRunInput): Promise<RunRecord> {
    try {
      await input.emitter.sync();
      await input.emitter.emitStandard('route_decided', {
        sceneId: input.route.scene.sceneId,
        strategy: input.strategy,
        reason: input.route.reason,
        degraded: input.decision.degraded,
      });
      if (input.decision.degraded) {
        await input.emitter.emitStandard('degraded', {
          reason: input.decision.reason ?? 'runtime_degraded',
          originalStrategy: input.route.scene.strategy,
          selectedStrategy: input.strategy,
        });
      }
      await input.emitter.transition('running');
      await input.emitter.emitStandard('turn_started', {
        turn: 1,
        strategy: input.strategy,
      });
      const context = this.buildContext(input);
      const outcome = await input.engine.execute(context);
      const completedAt = this.clock().toISOString();

      if (outcome.status === 'awaiting_confirmation') {
        const xray = this.xrayOf(
          input,
          outcome,
          completedAt,
          'awaiting_confirmation',
        );
        await this.ledger.appendEvent(input.runId, {
          eventType: 'runtime.xray',
          payload: xray,
        });
        return this.ledger.getRun(input.runId);
      }

      const xray = this.xrayOf(input, outcome, completedAt, 'completed');
      const output = { result: outcome.output, xray };
      await input.emitter.emitStandard('result_submitted', {
        output: outcome.output,
      });
      await input.emitter.transition('completed', {
        output,
        terminalEvent: { status: 'completed', output: outcome.output },
      });
      this.observe({
        type: 'run.completed',
        runId: input.runId,
        status: 'completed',
        turns: outcome.metrics.turnCount,
        degraded: input.decision.degraded || outcome.metrics.degraded,
        occurredAt: completedAt,
      });
      await this.ledger.appendEvent(
        input.runId,
        {
          eventType: 'runtime.xray',
          payload: xray,
        },
        input.claim,
      );
      return this.ledger.getRun(input.runId);
    } catch (error) {
      return this.failRun(
        input.runId,
        input.route,
        input.strategy,
        input.decision,
        input.emitter,
        input.claim,
        input.startedAt,
        error,
      );
    }
  }

  private async failRun(
    runId: string,
    route: RouteDecision,
    strategy: ExecutionStrategy,
    decision: RuntimeDegradationDecision,
    emitter: RunEventEmitter,
    claim: RunExecutionClaim,
    startedAt: string,
    error: unknown,
  ): Promise<RunRecord> {
    const current = await this.ledger.getRun(runId).catch(() => undefined);
    if (current !== undefined && isTerminal(current.status)) return current;

    const code = errorCodeOf(error);
    const message = messageOf(error);
    const retryable =
      error instanceof JavaBridgeUncertainError ||
      code === 'effect_may_have_completed';
    const metrics = await this.metricsFromEvents(runId);
    const xray = buildXRaySummary({
      runId,
      sceneId: route.scene.sceneId,
      strategy,
      status: 'failed',
      routeReason: route.reason,
      turnCount: metrics.turnCount,
      toolCallCount: metrics.toolCallCount,
      inputTokens: metrics.usage.inputTokens,
      outputTokens: metrics.usage.outputTokens,
      totalCostUsd: metrics.usage.costUsd,
      degraded: decision.degraded,
      ...(decision.degraded && decision.reason !== undefined
        ? { degradationReason: decision.reason }
        : {}),
      startedAt,
      completedAt: this.clock().toISOString(),
    });

    try {
      await emitter.transition('failed', {
        errorCode: code,
        errorMessage: message,
        output: { error: { code, message }, xray },
        terminalEvent: {
          status: 'failed',
          code,
          message,
          retryable,
        },
      });
      this.observe({
        type: 'run.completed',
        runId,
        status: 'partial',
        turns: metrics.turnCount,
        degraded: decision.degraded,
        errorCode: code,
        occurredAt: this.clock().toISOString(),
      });
      await this.ledger.appendEvent(
        runId,
        {
          eventType: 'runtime.xray',
          payload: xray,
        },
        claim,
      );
    } catch {
      // The ledger may already be terminal or unavailable; the run record is
      // still the source of truth for the caller.
    }
    return this.ledger.getRun(runId);
  }

  private async pauseForReauthentication(run: RunRecord): Promise<void> {
    const claim = await this.ledger.claimRun(run.id, {
      owner: this.runOwner,
    });
    try {
      const emitter = new LedgerRunEventEmitter({
        runId: run.id,
        ledger: this.ledger,
        hub: this.hub,
        uuid: this.uuid,
        claim,
        initialCursor: null,
      });
      await emitter.transition('awaiting_reauthentication', {
        errorCode: 'reauthentication_required',
        errorMessage:
          'The recovered run needs a fresh user credential before tool use can continue.',
        output: {
          partial: true,
          recoveredAfterRestart: true,
          reauthenticationRequired: true,
        },
      });
    } finally {
      await this.ledger.releaseRunClaim(claim).catch(() => undefined);
    }
  }

  private async remainingMultiAgentRequiresAuth(
    run: RunRecord,
  ): Promise<boolean> {
    const scene = this.scenes.get(run.sceneId);
    const plan = scene.multiAgent;
    if (plan === undefined) return false;
    const completed = new Set(
      (await this.ledger.listAgentTasks(run.id))
        .filter((task) => task.status === 'completed')
        .map((task) => task.ordinal),
    );
    const remaining = [
      ...plan.agents.map((role, ordinal) => ({ role, ordinal })),
      { role: plan.supervisor, ordinal: plan.agents.length },
    ].filter(({ ordinal }) => !completed.has(ordinal));
    return remaining.some(({ role }) =>
      role.allowedTools.some(
        (toolName) =>
          this.tools.has(toolName) &&
          this.tools.get(toolName).requiresAuth === true,
      ),
    );
  }

  private async resumeMultiAgentRun(
    run: RunRecord,
    options: StartRunOptions = {},
    expectedStatus: 'queued' | 'awaiting_reauthentication' = 'queued',
  ): Promise<void> {
    const request = aiRunRequestSchema.parse(run.request);
    const scene = this.scenes.get(run.sceneId);
    const strategy = run.strategy;
    const engine = this.engines.get(strategy);
    if (engine === undefined) {
      throw new EngineNotImplementedError(
        `No engine is registered for ${strategy}`,
      );
    }
    const claim = await this.ledger.claimRun(run.id, {
      owner: this.runOwner,
      expectedStatus,
    });
    const route: RouteDecision = {
      scene,
      strategy,
      reason: 'recovered_multi_agent_run',
      matchedKeywords: [],
      estimatedCostUsd: scene.routing.estimatedCostUsd,
      candidates: [],
    };
    const decision: RuntimeDegradationDecision = {
      strategy,
      degraded: false,
      qps: this.degradation?.snapshot().qps ?? 0,
    };
    const emitter = new LedgerRunEventEmitter({
      runId: run.id,
      ledger: this.ledger,
      hub: this.hub,
      uuid: this.uuid,
      claim,
      initialCursor: null,
    });
    try {
      await this.executeRun({
        runId: run.id,
        request,
        route,
        decision,
        strategy,
        engine,
        emitter,
        claim,
        startedAt: run.createdAt,
        options,
      });
    } finally {
      await this.ledger.releaseRunClaim(claim).catch(() => undefined);
    }
  }

  private buildContext(input: ExecuteRunInput): EngineContext {
    return {
      runId: input.runId,
      runClaim: input.claim,
      request: input.request,
      scene: input.route.scene,
      route: input.route,
      strategy: input.strategy,
      degraded: input.decision.degraded,
      emit: input.emitter,
      ledger: this.ledger,
      tools: this.tools,
      policy: this.policy,
      clock: this.clock,
      uuid: this.uuid,
      ...(this.gateway === undefined ? {} : { gateway: this.gateway }),
      ...(this.memory === undefined ? {} : { memory: this.memory }),
      ...(this.knowledge === undefined ? {} : { knowledge: this.knowledge }),
      ...(this.observer === undefined ? {} : { observer: this.observer }),
      ...(input.options.authToken === undefined
        ? {}
        : { authToken: input.options.authToken }),
      ...(input.options.signal === undefined
        ? {}
        : { signal: input.options.signal }),
    };
  }

  private xrayOf(
    input: ExecuteRunInput,
    outcome: EngineOutcome,
    completedAt: string,
    status: RunStatus,
  ): XRayTraceSummary {
    const metrics = outcome.metrics;
    return buildXRaySummary({
      runId: input.runId,
      sceneId: input.route.scene.sceneId,
      strategy: input.strategy,
      status,
      routeReason: input.route.reason,
      turnCount: metrics.turnCount,
      toolCallCount: metrics.toolCallCount,
      inputTokens: metrics.usage.inputTokens,
      outputTokens: metrics.usage.outputTokens,
      totalCostUsd: metrics.usage.costUsd,
      degraded: input.decision.degraded || metrics.degraded,
      ...(input.decision.degraded && input.decision.reason !== undefined
        ? { degradationReason: input.decision.reason }
        : metrics.degradationReason === undefined
          ? {}
          : { degradationReason: metrics.degradationReason }),
      memoryHitCount: metrics.memoryHitCount,
      ...(metrics.knowledgeVersionHashes.length === 0
        ? {}
        : { knowledgeVersionHashes: metrics.knowledgeVersionHashes }),
      startedAt: input.startedAt,
      completedAt,
    });
  }

  private async metricsFromEvents(runId: string): Promise<EngineMetrics> {
    const events = await listAllEventsAfter(this.ledger, runId, undefined);
    let toolCallCount = 0;
    for (const event of events) {
      if (event.eventType === 'tool.started') toolCallCount += 1;
    }
    return {
      ...ZERO_ENGINE_METRICS,
      toolCallCount,
      knowledgeVersionHashes: [],
    };
  }

  private observe(event: TraceEvent): void {
    try {
      this.observer?.observe(event);
    } catch {
      // Observability is best effort and must not change run semantics.
    }
  }
}

function closesLiveStream(event: AiStreamEvent): boolean {
  if (event.eventType === 'run_finished') return true;
  return (
    event.eventType === 'run.status' &&
    (event.payload.status === 'awaiting_confirmation' ||
      event.payload.status === 'awaiting_reauthentication')
  );
}

function closesLiveStreamForStatus(status: RunStatus): boolean {
  return status !== 'queued' && status !== 'running';
}

function isTerminal(status: RunStatus): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

function errorCodeOf(error: unknown): string {
  if (error instanceof PolicyViolationError) return error.code;
  if (error instanceof MaxTurnsExceededError) return error.code;
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as Record<string, unknown>).code === 'string'
  ) {
    return (error as Record<string, unknown>).code as string;
  }
  return 'run_failed';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function listAllEventsAfter(
  ledger: RuntimeLedger,
  runId: string,
  lastEventId: string | undefined,
): Promise<RunEvent[]> {
  const events: RunEvent[] = [];
  let cursor = lastEventId;
  for (;;) {
    const page = await ledger.listEventsAfter(runId, cursor, { limit: 1_000 });
    events.push(...page);
    if (page.length < 1_000) return events;
    cursor = page[page.length - 1]?.eventId ?? cursor;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function latestEventPayload(
  ledger: RuntimeLedger,
  runId: string,
  eventType: string,
): Promise<unknown> {
  let cursor: string | undefined;
  let latest: unknown;
  for (;;) {
    const page = await ledger.listEventsAfter(runId, cursor, { limit: 1_000 });
    if (page.length === 0) return latest;
    for (const event of page) {
      if (event.eventType === eventType) latest = event.payload;
    }
    cursor = page[page.length - 1]?.eventId ?? cursor;
    if (page.length < 1_000) return latest;
  }
}
