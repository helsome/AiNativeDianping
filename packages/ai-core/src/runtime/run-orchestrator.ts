import { randomUUID } from 'node:crypto';

import {
  aiRunRequestSchema,
  clarificationChipsSchema,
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
  DegradationSnapshot,
  PeakDegradationController,
} from '../gateway/peak-degradation.js';
import { addUsage } from '../gateway/usage-ledger.js';
import type { TokenUsage } from '../gateway/types.js';
import { PiiRedactor } from '../observability/pii-redactor.js';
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
import { IntentRouter, NoRouteError, type RouteDecision } from './intent-router.js';
import { classifyScene } from './semantic-route.js';
import { summarizeSessionTurns, type SessionTurn } from './session-context.js';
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
  KnowledgeEvidencePort,
  MemoryRecallPort,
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
  sessionHistoryLimit?: number;
  semanticFallbackSceneIds?: readonly string[];
  semanticClassificationCostUsd?: number;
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

type UsageByScope = Map<string, { turn: number; cumulative: TokenUsage }>;

interface ExecuteRunInput {
  usageByScope: UsageByScope;
  runId: string;
  request: AiRunRequest;
  route: RouteDecision;
  decision: RuntimeDegradationDecision;
  strategy: ExecutionStrategy;
  engine: StrategyEngine;
  emitter: LedgerRunEventEmitter;
  claim: RunExecutionClaim;
  startedAt: string;
  sessionHistory?: readonly SessionTurn[];
  routingUsage?: TokenUsage;
  options: StartRunOptions;
}

interface RuntimeDegradationDecision {
  strategy: ExecutionStrategy;
  degraded: boolean;
  reason?: DegradationReason | undefined;
  qps: number;
  degradedScene?: SceneManifest | undefined;
}

const sessionFollowUp = /^(?:换成|换个|换一家|换一批|重新抽|不要上一轮|再找|其他|那|第[一二三四五12345]家|这[个家]|上[个一]|刚才|还有)/u;
const routeReasonRedactor = new PiiRedactor();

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
  private readonly sessionHistoryLimit: number;
  private readonly semanticFallbackSceneIds: ReadonlySet<string>;
  private readonly semanticClassificationCostUsd: number;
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
    this.sessionHistoryLimit = options.sessionHistoryLimit ?? 5;
    if (!Number.isInteger(this.sessionHistoryLimit) || this.sessionHistoryLimit < 1 || this.sessionHistoryLimit > 20) {
      throw new RangeError('sessionHistoryLimit must be an integer between 1 and 20');
    }
    this.semanticFallbackSceneIds = new Set(options.semanticFallbackSceneIds);
    this.semanticClassificationCostUsd = options.semanticClassificationCostUsd ?? 0.001;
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
    const session = await this.sessionHistory(request);
    const runId = this.uuid();
    this.degradation?.recordRequest();
    const snapshot = this.degradation?.snapshot();
    const { route: routed, usage: routingUsage } = await this.routeRun(request, session, runId, snapshot, options.signal);
    await routed.scene.authorizeStart?.(request);
    const decision = this.decideStrategy(routed.scene, this.degradation?.snapshot());
    const sessionHistory = session.filter((turn) => turn.sceneId === (decision.degradedScene ?? routed.scene).sceneId);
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

    const execution: ExecuteRunInput = {
      usageByScope: new Map(),
      runId,
      request,
      route,
      decision,
      strategy,
      engine,
      emitter,
      claim,
      startedAt: this.clock().toISOString(),
      ...(sessionHistory.length === 0 ? {} : { sessionHistory }),
      ...(routingUsage === undefined ? {} : { routingUsage }),
      options,
    };
    void this.executeRun(execution)
      .catch((error: unknown) => this.failRun(execution, error))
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
    const stored = await latestEventPayload(this.ledger, runId, 'runtime.xray') ??
      (typeof run.output === 'object' && run.output !== null && 'xray' in run.output
        ? run.output.xray : undefined);
    if (stored !== undefined) {
      const parsed = xRayTraceSummarySchema.safeParse(stored);
      if (parsed.success) {
        return xRayTraceSummarySchema.parse({
          ...parsed.data,
          ...(run.status === 'failed' && parsed.data.turnCount === 0
            ? await this.recoverFailedUsage(runId, parsed.data) : {}),
          ...(run.status === 'failed' && !parsed.data.completedRoles
            ? await this.failedRoles(runId, run.strategy) : {}),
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

  private async sessionHistory(request: AiRunRequest): Promise<SessionTurn[]> {
    if (request.sessionId === undefined) return [];
    if (this.ledger.loadSessionHistory === undefined) {
      throw new EngineConfigurationError('The run ledger does not support sessions');
    }
    const records = await this.ledger.loadSessionHistory({
      sessionId: request.sessionId.toLowerCase(),
      userScopeHash: hashUserScope(request.userId),
      limit: this.sessionHistoryLimit,
    });
    return summarizeSessionTurns(records, this.scenes);
  }

  private async routeRun(
    request: AiRunRequest,
    session: readonly SessionTurn[],
    runId: string,
    snapshot: DegradationSnapshot | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ route: RouteDecision; usage?: TokenUsage }> {
    let route: RouteDecision | undefined;
    try {
      route = this.router.route(request);
    } catch (error) {
      if (!(error instanceof NoRouteError)) throw error;
    }
    if (request.sceneId !== undefined) return { route: route ?? this.router.fallback() };
    const best = route?.candidates[0];
    const second = route?.candidates[1];
    const ambiguous = best !== undefined && second?.score === best.score;
    if (route?.matchedKeywords.length && !ambiguous) return { route };

    const previous = session[0];
    if (snapshot?.degraded !== true && previous !== undefined && sessionFollowUp.test(request.input.trim())) {
      const scene = this.scenes.get(previous.sceneId);
      if (this.isSafeRoutingScene(scene)) {
        return { route: this.router.select(scene, `session_continuation:${scene.sceneId}`) };
      }
    }

    if (this.gateway === undefined || this.semanticFallbackSceneIds.size === 0) {
      return { route: route ?? this.router.fallback() };
    }
    const safeFallback = () => {
      const fallback = this.router.fallback();
      if (!this.isSemanticScene(fallback.scene)) {
        throw new NoRouteError('No safe fallback scene is configured');
      }
      return fallback;
    };
    const allowedScenes = this.scenes.list().filter((scene) =>
      this.isSemanticScene(scene) && (!ambiguous || route?.candidates.some((candidate) => candidate.sceneId === scene.sceneId && candidate.score === best?.score)),
    );
    if (snapshot?.degraded === true || allowedScenes.length === 0) return { route: safeFallback() };

    let classified: Awaited<ReturnType<typeof classifyScene>> | undefined;
    try {
      classified = await classifyScene({
        gateway: this.gateway,
        request,
        runId,
        allowedScenes,
        estimatedCostUsd: this.semanticClassificationCostUsd,
        signal,
      });
    } catch {
      signal?.throwIfAborted();
    }
    const selected = classified?.result;
    const scene = allowedScenes.find((candidate) => candidate.sceneId === selected?.sceneId);
    if (scene === undefined || selected === undefined || selected.confidence < 0.75) {
      return {
        route: safeFallback(),
        ...(classified === undefined ? {} : { usage: classified.usage }),
      };
    }

    const reason = routeReasonRedactor.redact(selected.reason).replace(/[<>\r\n]/g, ' ');
    return {
      route: this.router.select(scene, `semantic_fallback:${scene.sceneId}:${reason}`, [...(route?.candidates ?? [])]),
      ...(classified === undefined ? {} : { usage: classified.usage }),
    };
  }

  private isSemanticScene(scene: SceneManifest): boolean {
    return this.semanticFallbackSceneIds.has(scene.sceneId) && this.isSafeRoutingScene(scene);
  }

  private isSafeRoutingScene(scene: SceneManifest): boolean {
    return (scene.strategy === 'fast_tool_route' || scene.strategy === 'grounded_agent_loop') &&
      scene.domain !== 'merchant_ops' && scene.hitl === undefined &&
      scene.allowedTools.every((name) => this.tools.has(name) && this.tools.get(name).permission !== 'financial_write');
  }

  private decideStrategy(scene: SceneManifest, snapshot: DegradationSnapshot | undefined): RuntimeDegradationDecision {
    if (snapshot === undefined) {
      return { strategy: scene.strategy, degraded: false, qps: 0 };
    }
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
          outcome.metrics,
          completedAt,
          'awaiting_confirmation',
        );
        await this.ledger.appendEvent(input.runId, {
          eventType: 'runtime.xray',
          payload: xray,
        });
        return this.ledger.getRun(input.runId);
      }

      const xray = this.xrayOf(input, outcome.metrics, completedAt, 'completed');
      const output = { result: outcome.output, xray };
      const chips = typeof outcome.output === 'object' && outcome.output !== null &&
        'clarificationChips' in outcome.output
          ? clarificationChipsSchema.safeParse(outcome.output.clarificationChips)
          : undefined;
      await input.emitter.emitStandard('result_submitted', {
        output: outcome.output,
        ...(chips?.success === true ? { clarificationChips: chips.data } : {}),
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
      return this.failRun(input, error);
    }
  }

  private async failRun(input: ExecuteRunInput, error: unknown): Promise<RunRecord> {
    const { runId, decision, emitter, claim } = input;
    const current = await this.ledger.getRun(runId).catch(() => undefined);
    if (current !== undefined && isTerminal(current.status)) return current;

    const code = errorCodeOf(error);
    const message = messageOf(error);
    const retryable =
      error instanceof JavaBridgeUncertainError ||
      code === 'effect_may_have_completed';
    const metrics = await this.metricsFromEvents(runId, input.usageByScope);
    const xray = {
      ...this.xrayOf(input, metrics, this.clock().toISOString(), 'failed'),
      ...await this.failedRoles(runId, input.strategy),
    };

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
        usageByScope: new Map(),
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
      recordUsage: (scope, snapshot) => input.usageByScope.set(scope, snapshot),
      request: input.request,
      scene: input.route.scene,
      route: input.route,
      strategy: input.strategy,
      degraded: input.decision.degraded,
      ...(input.sessionHistory === undefined ? {} : { sessionHistory: input.sessionHistory }),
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
    metrics: EngineMetrics,
    completedAt: string,
    status: RunStatus,
  ): XRayTraceSummary {
    const usage = input.routingUsage === undefined ? metrics.usage : addUsage(metrics.usage, input.routingUsage);
    return buildXRaySummary({
      runId: input.runId,
      sceneId: input.route.scene.sceneId,
      strategy: input.strategy,
      status,
      routeReason: input.route.reason,
      turnCount: metrics.turnCount,
      toolCallCount: metrics.toolCallCount,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalCostUsd: usage.costUsd,
      ...(input.sessionHistory === undefined ? {} : { sessionContext: { inheritedTurnCount: input.sessionHistory.length } }),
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

  private async failedRoles(runId: string, strategy: ExecutionStrategy) {
    if (strategy !== 'multi_agent_orchestrator') return {};
    const tasks = await this.ledger.listAgentTasks(runId).catch(() => []);
    const failed = tasks.find(t => t.status === 'failed' || t.status === 'running');
    return {
      completedRoles: tasks.filter(t => t.status === 'completed').map(t => t.role),
      ...(failed ? { failedRole: failed.role } : {}),
    };
  }

  private async recordedUsage(runId: string, live: UsageByScope) {
    // A process restart can leave earlier roles only in Postgres. A timeout
    // can also race the last asynchronous append, so merge per scope.
    const scopes = new Map(live);
    const stored = await this.ledger.latestUsageByScope?.(runId).catch(() => []) ?? [];
    for (const entry of stored) {
      if (entry.turn > (scopes.get(entry.scope)?.turn ?? 0)) scopes.set(entry.scope, entry);
    }
    let usage = ZERO_ENGINE_METRICS.usage;
    let turnCount = 0;
    for (const snapshot of scopes.values()) {
      usage = addUsage(usage, snapshot.cumulative);
      turnCount += snapshot.turn;
    }
    return { usage, turnCount };
  }

  private async recoverFailedUsage(runId: string, stored: XRayTraceSummary) {
    const { usage, turnCount } = await this.recordedUsage(runId, new Map());
    if (turnCount === 0) return {};
    return {
      turnCount,
      inputTokens: stored.inputTokens + usage.inputTokens,
      outputTokens: stored.outputTokens + usage.outputTokens,
      totalCostUsd: stored.totalCostUsd + usage.costUsd,
    };
  }

  private async metricsFromEvents(runId: string, live: UsageByScope): Promise<EngineMetrics> {
    const events = await listAllEventsAfter(this.ledger, runId, undefined);
    let toolCallCount = 0;
    for (const event of events) {
      if (event.eventType === 'tool.started') toolCallCount += 1;
    }
    return {
      ...ZERO_ENGINE_METRICS,
      ...await this.recordedUsage(runId, live),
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
