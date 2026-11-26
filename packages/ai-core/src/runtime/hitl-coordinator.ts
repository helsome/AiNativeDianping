import { randomUUID } from 'node:crypto';

import type { AiStreamEvent, XRayTraceSummary } from '@dianping/contracts';
import { xRayTraceSummarySchema } from '@dianping/contracts';

import {
  JavaBridgeHttpError,
  JavaBridgeUncertainError,
} from '../tools/java-bridge-client.js';
import type { TypedToolRegistry } from '../tools/typed-tool-registry.js';
import type { ToolResult } from '../tools/types.js';
import type { Permission } from '../policy/types.js';
import type { PolicyGuard } from '../policy/policy-guard.js';
import { ProposalConflictError } from '../ledger/errors.js';
import type {
  ActionProposalRecord,
  RunEvent,
  RunExecutionClaim,
  RunRecord,
} from '../ledger/types.js';
import {
  buildXRaySummary,
  LedgerRunEventEmitter,
  RuntimeEventHub,
} from './stream.js';
import type { SceneRegistry } from './scene-registry.js';
import type { SceneManifest } from './scene-manifest.js';
import type { RuntimeLedger } from './types.js';

export type ProposalDecision = 'approve' | 'reject';

export interface HitlDecisionInput {
  proposalId: string;
  decision: ProposalDecision;
  leaseOwner?: string;
  authToken?: string;
}

export interface HitlDecisionResult {
  run: RunRecord;
  proposalId: string;
  proposalStatus: string;
  events: AiStreamEvent[];
}

export class HitlDecisionError extends Error {
  readonly code = 'hitl_decision_invalid';
  readonly status = 400;
}

export interface HitlCoordinatorOptions {
  ledger: RuntimeLedger;
  scenes: SceneRegistry;
  tools: TypedToolRegistry;
  policy: PolicyGuard;
  hub: RuntimeEventHub;
  clock?: () => Date;
  uuid?: () => string;
  leaseOwnerPrefix?: string;
  leaseTtlMs?: number;
}

/**
 * Strategy C, second transaction. Approval claims a lease, executes the exact
 * proposed tool with its idempotency key, and converges to executed, failed, or
 * effect_may_have_completed. Rejection cancels the run without executing.
 */
export class HitlCoordinator {
  private readonly ledger: RuntimeLedger;
  private readonly scenes: SceneRegistry;
  private readonly tools: TypedToolRegistry;
  private readonly policy: PolicyGuard;
  private readonly hub: RuntimeEventHub;
  private readonly clock: () => Date;
  private readonly uuid: () => string;
  private readonly leaseOwnerPrefix: string;
  private readonly leaseTtlMs: number;

  constructor(options: HitlCoordinatorOptions) {
    this.ledger = options.ledger;
    this.scenes = options.scenes;
    this.tools = options.tools;
    this.policy = options.policy;
    this.hub = options.hub;
    this.clock = options.clock ?? (() => new Date());
    this.uuid = options.uuid ?? randomUUID;
    this.leaseOwnerPrefix = options.leaseOwnerPrefix ?? 'hitl';
    this.leaseTtlMs = options.leaseTtlMs ?? 60_000;
    if (!Number.isInteger(this.leaseTtlMs) || this.leaseTtlMs < 3) {
      throw new RangeError('leaseTtlMs must be an integer of at least 3ms');
    }
  }

  async decide(input: HitlDecisionInput): Promise<HitlDecisionResult> {
    if (input.decision !== 'approve' && input.decision !== 'reject') {
      throw new HitlDecisionError(`Unknown decision ${String(input.decision)}`);
    }
    const proposal = await this.ledger.getProposal(input.proposalId);
    const scene = this.scenes.get(proposal.sceneId);
    if (scene.hitl === undefined || scene.hitl.toolName !== proposal.toolName) {
      throw new HitlDecisionError(
        `Proposal ${proposal.proposalId} does not match its scene hitl plan`,
      );
    }

    const leaseOwner =
      input.leaseOwner ?? `${this.leaseOwnerPrefix}:${this.uuid()}`;
    const runClaim = await this.ledger.claimRun(proposal.runId, {
      owner: leaseOwner,
      expectedStatus: 'awaiting_confirmation',
    });
    try {
      const emitter = new LedgerRunEventEmitter({
        runId: proposal.runId,
        ledger: this.ledger,
        hub: this.hub,
        uuid: this.uuid,
        claim: runClaim,
        initialCursor: await latestEventId(this.ledger, proposal.runId),
      });

      if (input.decision === 'reject') {
        const rejected = await this.ledger.rejectProposal(proposal.proposalId, {
          failureReason: 'rejected_by_user',
        });
        const events = await emitter.transition('cancelled', {
          errorCode: 'hitl_rejected',
          errorMessage: 'The user rejected the action proposal',
          terminalEvent: {
            status: 'cancelled',
            code: 'hitl_rejected',
            message: 'The user rejected the action proposal',
          },
        });
        return {
          run: await this.ledger.getRun(proposal.runId),
          proposalId: rejected.proposalId,
          proposalStatus: rejected.status,
          events,
        };
      }

      const leasedProposal = await this.acquireLease(proposal, leaseOwner);
      let executingProposal = leasedProposal;
      try {
        await emitter.transition('running');
        executingProposal = await this.ledger.markProposalExecuting(
          proposal.proposalId,
          { leaseOwner },
        );
        await emitter.emitStandard('turn_started', {
          turn: 2,
          strategy: scene.strategy,
          role: 'hitl_resume',
        });
      } catch (error) {
        const current = await this.ledger
          .getProposal(proposal.proposalId)
          .catch(() => undefined);
        const active =
          current?.leaseOwner === leaseOwner &&
          (current.status === 'approved' || current.status === 'executing')
            ? current
            : executingProposal;
        return await this.failWithoutEffect(
          proposal,
          leaseOwner,
          active.version,
          emitter,
          runClaim,
          error,
        );
      }
      const leaseHeartbeat = this.startProposalHeartbeat(
        executingProposal,
        leaseOwner,
      );

      const run = await this.ledger.getRun(proposal.runId);
      const userId = requestUserId(run);
      const grantedPermissions = [
        ...new Set<Permission>(['read', proposal.riskLevel]),
      ];

      let guarded;
      try {
        guarded = await this.policy.beforeToolCall(
          { name: proposal.toolName, arguments: proposal.arguments },
          {
            userId,
            sceneId: proposal.sceneId,
            allowedTools: scene.allowedTools,
            grantedPermissions,
          },
        );
      } catch (error) {
        await leaseHeartbeat.stop();
        await emitter
          .emitStandard('tool_blocked', {
            toolName: proposal.toolName,
            code: errorCodeOf(error),
            message: messageOf(error),
          })
          .catch(() => undefined);
        return await this.failWithoutEffect(
          proposal,
          leaseOwner,
          executingProposal.version,
          emitter,
          runClaim,
          error,
        );
      }

      const toolCallId = this.uuid();
      try {
        const toolEvent = {
          toolCallId,
          toolName: guarded.name,
          arguments: guarded.arguments,
        };
        await emitter.toolStarted(toolEvent);
        await emitter.emitStandard('tool_called', toolEvent);
      } catch (error) {
        await leaseHeartbeat.stop();
        return await this.failWithoutEffect(
          proposal,
          leaseOwner,
          executingProposal.version,
          emitter,
          runClaim,
          error,
        );
      }

      const startedAt = this.clock().getTime();
      let result: ToolResult;
      try {
        result = await this.tools.execute(guarded.name, guarded.arguments, {
          runId: proposal.runId,
          userId,
          sceneId: proposal.sceneId,
          turn: 1,
          idempotencyKey: proposal.idempotencyKey,
          ...(input.authToken === undefined
            ? {}
            : { authToken: input.authToken }),
          signal: leaseHeartbeat.signal,
        });
      } catch (error) {
        await leaseHeartbeat.stop();
        const leaseError = leaseHeartbeat.error();
        if (leaseError !== undefined || isUncertainEffect(error)) {
          return await this.settleUncertainAfterEffect(
            proposal,
            leaseOwner,
            executingProposal.version,
            emitter,
            runClaim,
            leaseError ?? error,
          );
        }
        return await this.failWithoutEffect(
          proposal,
          leaseOwner,
          executingProposal.version,
          emitter,
          runClaim,
          error,
        );
      }

      try {
        await emitter.toolCompleted({
          toolCallId,
          result: result.data ?? result.content,
          durationMs: Math.max(0, this.clock().getTime() - startedAt),
        });
      } catch {
        // The external effect already happened. Event delivery must not turn a
        // successful write into a failed proposal.
      }

      await leaseHeartbeat.stop();
      const leaseError = leaseHeartbeat.error();
      if (leaseError !== undefined) {
        return await this.settleUncertainAfterEffect(
          proposal,
          leaseOwner,
          executingProposal.version,
          emitter,
          runClaim,
          leaseError,
        );
      }

      if (result.isError === true) {
        return await this.failWithoutEffect(
          proposal,
          leaseOwner,
          executingProposal.version,
          emitter,
          runClaim,
          new Error(result.content),
        );
      }

      return await this.settleExecutedAndComplete(
        proposal,
        scene,
        leaseOwner,
        executingProposal.version,
        emitter,
        runClaim,
        result,
      );
    } catch (error) {
      await this.ledger.releaseRunClaim(runClaim);
      await this.ledger.recoverOrphanedRuns({
        owner: `${leaseOwner}:decision-recovery`,
        runIds: [proposal.runId],
      });
      throw error;
    } finally {
      await this.ledger.releaseRunClaim(runClaim).catch(() => undefined);
    }
  }

  private startProposalHeartbeat(
    proposal: ActionProposalRecord,
    leaseOwner: string,
  ): {
    signal: AbortSignal;
    stop(): Promise<void>;
    error(): unknown;
  } {
    const controller = new AbortController();
    let stopped = false;
    let firstError: unknown;
    let pending = Promise.resolve();
    const timer = setInterval(
      () => {
        pending = pending
          .then(async () => {
            if (firstError !== undefined) return;
            await this.ledger.renewProposal(proposal.proposalId, {
              leaseOwner,
              leaseVersion: proposal.version,
              leaseTtlMs: this.leaseTtlMs,
            });
          })
          .catch((error: unknown) => {
            firstError ??= error;
            controller.abort(error);
          });
      },
      Math.max(1, Math.floor(this.leaseTtlMs / 3)),
    );
    timer.unref?.();
    return {
      signal: controller.signal,
      stop: async () => {
        if (!stopped) {
          stopped = true;
          clearInterval(timer);
        }
        await pending;
      },
      error: () => firstError,
    };
  }

  private async acquireLease(
    proposal: ActionProposalRecord,
    leaseOwner: string,
  ): Promise<ActionProposalRecord> {
    if (proposal.status === 'pending') {
      return await this.ledger.claimProposal(proposal.proposalId, {
        leaseOwner,
        leaseTtlMs: this.leaseTtlMs,
      });
    }
    if (proposal.status === 'approved' || proposal.status === 'executing') {
      return await this.ledger.reclaimProposal(proposal.proposalId, {
        leaseOwner,
        leaseTtlMs: this.leaseTtlMs,
      });
    }
    throw new ProposalConflictError(
      proposal.proposalId,
      `cannot approve ${proposal.status} proposal`,
    );
  }

  private async settleExecutedAndComplete(
    proposal: ActionProposalRecord,
    scene: SceneManifest,
    leaseOwner: string,
    leaseVersion: number,
    emitter: LedgerRunEventEmitter,
    runClaim: RunExecutionClaim,
    result: ToolResult,
  ): Promise<HitlDecisionResult> {
    let output: unknown;
    try {
      output = scene.outputSchema.parse(result.data);
    } catch (error) {
      const message = `Executed tool returned an invalid scene result: ${messageOf(error)}`;
      try {
        await this.ledger.settleProposalExecuted(
          proposal.proposalId,
          {
            leaseOwner,
            leaseVersion,
            resultSummary: result.content.slice(0, 500),
            failRun: {
              code: 'hitl_output_contract_invalid',
              message,
              output: {
                partial: true,
                contractFailure: true,
                executedProposalId: proposal.proposalId,
              },
            },
          },
          runClaim,
        );
      } catch (settlementError) {
        return await this.settleUncertainAfterEffect(
          proposal,
          leaseOwner,
          leaseVersion,
          emitter,
          runClaim,
          settlementError,
        );
      }
      const events = await emitter.sync().catch(() => []);
      await this.persistResumedXRay(proposal.runId, 'failed', runClaim);
      return {
        run: await this.ledger.getRun(proposal.runId),
        proposalId: proposal.proposalId,
        proposalStatus: 'executed',
        events,
      };
    }
    let events: AiStreamEvent[] = [];
    try {
      events.push(await emitter.emitStandard('result_submitted', { output }));
      await this.ledger.settleProposalExecuted(
        proposal.proposalId,
        {
          leaseOwner,
          leaseVersion,
          resultSummary: result.content.slice(0, 500),
          completeRun: { output },
        },
        runClaim,
      );
      events.push(...(await emitter.sync()));
    } catch (error) {
      const [currentProposal, currentRun] = await Promise.all([
        this.ledger.getProposal(proposal.proposalId).catch(() => undefined),
        this.ledger.getRun(proposal.runId).catch(() => undefined),
      ]);
      if (
        currentProposal?.status !== 'executed' ||
        currentRun?.status !== 'completed'
      ) {
        return await this.settleUncertainAfterEffect(
          proposal,
          leaseOwner,
          leaseVersion,
          emitter,
          runClaim,
          error,
        );
      }
    }
    await this.persistResumedXRay(proposal.runId, 'completed', runClaim);
    return {
      run: await this.ledger.getRun(proposal.runId),
      proposalId: proposal.proposalId,
      proposalStatus: 'executed',
      events,
    };
  }

  private async failWithoutEffect(
    proposal: ActionProposalRecord,
    leaseOwner: string,
    leaseVersion: number,
    emitter: LedgerRunEventEmitter,
    runClaim: RunExecutionClaim,
    error: unknown,
  ): Promise<HitlDecisionResult> {
    const message = messageOf(error);
    try {
      await this.ledger.settleProposalFailed(
        proposal.proposalId,
        {
          leaseOwner,
          leaseVersion,
          failureReason: message,
          failRun: {
            code: 'tool_failed',
            message,
            output: {
              partial: false,
              failedProposalId: proposal.proposalId,
            },
          },
        },
        runClaim,
      );
    } catch (settlementError) {
      const [currentProposal, currentRun] = await Promise.all([
        this.ledger.getProposal(proposal.proposalId).catch(() => undefined),
        this.ledger.getRun(proposal.runId).catch(() => undefined),
      ]);
      if (
        currentProposal?.status !== 'failed' ||
        currentRun?.status !== 'failed'
      ) {
        throw settlementError;
      }
    }
    const events = await emitter.sync();
    await this.persistResumedXRay(proposal.runId, 'failed', runClaim);
    const failedProposal = await this.ledger.getProposal(proposal.proposalId);
    return {
      run: await this.ledger.getRun(proposal.runId),
      proposalId: proposal.proposalId,
      proposalStatus: failedProposal.status,
      events,
    };
  }

  private async settleUncertainAfterEffect(
    proposal: ActionProposalRecord,
    leaseOwner: string,
    leaseVersion: number,
    emitter: LedgerRunEventEmitter,
    runClaim: RunExecutionClaim,
    error: unknown,
  ): Promise<HitlDecisionResult> {
    let proposalStatus = 'effect_may_have_completed';
    try {
      await this.ledger.markProposalUncertain(proposal.proposalId, {
        leaseOwner,
        leaseVersion,
        reason: messageOf(error),
      });
    } catch {
      const current = await this.ledger
        .getProposal(proposal.proposalId)
        .catch(() => undefined);
      if (current?.status === 'executed') {
        await this.persistResumedXRay(proposal.runId, 'completed', runClaim);
        return {
          run: await this.ledger.getRun(proposal.runId),
          proposalId: proposal.proposalId,
          proposalStatus: 'executed',
          events: [],
        };
      }
      proposalStatus = current?.status ?? 'effect_may_have_completed';
    }

    let events: AiStreamEvent[] = [];
    try {
      events = await emitter.sync();
    } catch {
      // Replay still exposes the persisted uncertain proposal event.
    }
    await this.persistResumedXRay(proposal.runId, 'failed', runClaim);
    return {
      run: await this.ledger.getRun(proposal.runId),
      proposalId: proposal.proposalId,
      proposalStatus,
      events,
    };
  }

  private async persistResumedXRay(
    runId: string,
    status: 'completed' | 'failed',
    runClaim: RunExecutionClaim,
  ): Promise<void> {
    try {
      const run = await this.ledger.getRun(runId);
      const events = await listAllEvents(this.ledger, runId);
      let prior: XRayTraceSummary | undefined;
      let toolCallCount = 0;
      for (const event of events) {
        if (event.eventType === 'tool.started') toolCallCount += 1;
        if (event.eventType === 'runtime.xray') {
          const parsed = xRayTraceSummarySchema.safeParse(event.payload);
          if (parsed.success) prior = parsed.data;
        }
      }

      const degradationReason =
        prior?.degradationReason === 'peak_qps' ||
        prior?.degradationReason === 'manual_drill'
          ? prior.degradationReason
          : undefined;
      const summary = buildXRaySummary({
        runId,
        sceneId: run.sceneId,
        strategy: run.strategy,
        status,
        routeReason: prior?.routeReason ?? 'hitl_resume',
        turnCount: prior?.turnCount ?? 0,
        toolCallCount: Math.max(prior?.toolCallCount ?? 0, toolCallCount),
        inputTokens: prior?.inputTokens ?? 0,
        outputTokens: prior?.outputTokens ?? 0,
        totalCostUsd: prior?.totalCostUsd ?? 0,
        degraded: prior?.degraded ?? false,
        ...(degradationReason === undefined ? {} : { degradationReason }),
        ...(prior?.memoryHitCount === undefined
          ? {}
          : { memoryHitCount: prior.memoryHitCount }),
        ...(prior?.knowledgeVersionHashes === undefined
          ? {}
          : { knowledgeVersionHashes: prior.knowledgeVersionHashes }),
        ...(prior?.langfuseTraceId === undefined
          ? {}
          : { langfuseTraceId: prior.langfuseTraceId }),
        startedAt: prior?.startedAt ?? run.createdAt,
        completedAt: run.completedAt ?? this.clock().toISOString(),
      });
      await this.ledger.appendEvent(
        runId,
        {
          eventType: 'runtime.xray',
          payload: summary,
        },
        runClaim,
      );
    } catch {
      return;
    }
  }
}

export async function latestEventId(
  ledger: RuntimeLedger,
  runId: string,
): Promise<string | null> {
  let cursor: string | undefined;
  let last: string | null = null;
  for (;;) {
    const page = await ledger.listEventsAfter(runId, cursor, { limit: 1_000 });
    if (page.length === 0) return last;
    last = page[page.length - 1]?.eventId ?? last;
    cursor = last ?? undefined;
    if (page.length < 1_000) return last;
  }
}

async function listAllEvents(
  ledger: RuntimeLedger,
  runId: string,
): Promise<RunEvent[]> {
  const events: RunEvent[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await ledger.listEventsAfter(runId, cursor, { limit: 1_000 });
    events.push(...page);
    if (page.length < 1_000) return events;
    cursor = page[page.length - 1]?.eventId ?? cursor;
  }
}

function isUncertainEffect(error: unknown): boolean {
  if (error instanceof JavaBridgeUncertainError) return true;
  if (error instanceof JavaBridgeHttpError) return error.effectMayHaveCompleted;
  if (typeof error !== 'object' || error === null) return false;
  const record = error as Record<string, unknown>;
  return (
    record.code === 'effect_may_have_completed' ||
    record.effectMayHaveCompleted === true ||
    record.status === 504
  );
}

function requestUserId(run: RunRecord): string {
  const request = run.request;
  if (typeof request === 'object' && request !== null) {
    const userId = (request as Record<string, unknown>).userId;
    if (typeof userId === 'string' && userId.length > 0) return userId;
  }
  return '0';
}

function errorCodeOf(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof Reflect.get(error, 'code') === 'string'
  ) {
    return Reflect.get(error, 'code') as string;
  }
  return 'tool_blocked';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
