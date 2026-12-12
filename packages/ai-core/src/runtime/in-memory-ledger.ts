import { randomUUID } from 'node:crypto';

import {
  EventIdConflictError,
  EventSequenceConflictError,
  InvalidRunTransitionError,
  ProposalConflictError,
  ProposalExpiredError,
  ProposalIdempotencyConflictError,
  ProposalNotFoundError,
  RunHasInFlightProposalsError,
  RunNotAcceptingProposalsError,
  RunNotFoundError,
  RunOwnershipConflictError,
  SessionOwnershipError,
  UnknownEventCursorError,
  LedgerValidationError,
} from '../ledger/errors.js';
import { canonicalJson } from '../ledger/canonical.js';
import type {
  ActionProposalRecord,
  AgentTaskClaim,
  AgentTaskRecord,
  AppendEventInput,
  ClaimAgentTaskOptions,
  ClaimProposalOptions,
  ClaimRunOptions,
  CreateProposalInput,
  EnsureAgentTaskInput,
  FailProposalOptions,
  MarkProposalExecutingOptions,
  ReclaimProposalOptions,
  RecoverOrphanedRunsOptions,
  RenewProposalOptions,
  RecoveredRun,
  RunEvent,
  RunExecutionClaim,
  RunRecord,
  RunStatus,
  RunStatusUpdate,
  SessionHistoryQuery,
  SettleProposalOptions,
  TerminalRunEvent,
  UncertainProposalOptions,
} from '../ledger/types.js';
import type { CreateRunInput } from '../ledger/types.js';
import type { RuntimeLedger } from './types.js';

const ALLOWED_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: [
    'running',
    'awaiting_confirmation',
    'awaiting_reauthentication',
    'failed',
    'cancelled',
  ],
  running: [
    'awaiting_confirmation',
    'awaiting_reauthentication',
    'completed',
    'failed',
    'cancelled',
  ],
  awaiting_confirmation: ['running', 'completed', 'failed', 'cancelled'],
  awaiting_reauthentication: ['running', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
};

const DEFAULT_LEASE_TTL_MS = 60_000;

export interface InMemoryRuntimeLedgerOptions {
  now?: (() => number) | undefined;
  uuid?: (() => string) | undefined;
}

/**
 * Process-local ledger with the same observable state machine as
 * DurableRunLedger. It exists so deterministic kernel tests and offline demos
 * never need PostgreSQL; production composition wraps DurableRunLedger.
 */
export class InMemoryRuntimeLedger implements RuntimeLedger {
  private readonly sessionOwners = new Map<string, string>();
  private readonly runs = new Map<string, RunRecord>();
  private readonly events = new Map<string, RunEvent[]>();
  private readonly proposals = new Map<string, ActionProposalRecord>();
  private readonly proposalsByIdempotencyKey = new Map<string, string>();
  private readonly agentTasks = new Map<string, AgentTaskRecord>();
  private readonly now: () => number;
  private readonly uuid: () => string;

  constructor(options: InMemoryRuntimeLedgerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.uuid = options.uuid ?? randomUUID;
  }

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    const runId = input.runId ?? this.uuid();
    if (this.runs.has(runId)) {
      throw new LedgerValidationError(`Run ${runId} already exists`);
    }
    const timestamp = this.isoNow();
    const record: RunRecord = {
      id: runId,
      userScopeHash: input.userScopeHash,
      sceneId: input.sceneId,
      strategy: input.strategy,
      status: input.status ?? 'queued',
      request: clone(input.request),
      output: null,
      errorCode: null,
      errorMessage: null,
      executionOwner: null,
      executionFence: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
    };
    this.runs.set(runId, record);
    this.events.set(runId, []);
    return cloneRun(record);
  }

  async getRun(runId: string): Promise<RunRecord> {
    return cloneRun(this.requireRun(runId));
  }

  async loadSessionHistory(input: SessionHistoryQuery): Promise<RunRecord[]> {
    const runs = [...this.runs.values()].filter((run) =>
      typeof run.request === 'object' && run.request !== null &&
      'sessionId' in run.request && typeof run.request.sessionId === 'string' &&
      run.request.sessionId.toLowerCase() === input.sessionId,
    );
    const owner = this.sessionOwners.get(input.sessionId) ??
      runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0]?.userScopeHash ??
      input.userScopeHash;
    this.sessionOwners.set(input.sessionId, owner);
    if (owner !== input.userScopeHash) throw new SessionOwnershipError();
    return runs
      .filter((run) => run.userScopeHash === owner && run.status === 'completed')
      .sort((a, b) =>
        (b.completedAt ?? '').localeCompare(a.completedAt ?? '') ||
        b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      )
      .slice(0, input.limit)
      .map(cloneRun);
  }

  async claimRun(
    runId: string,
    options: ClaimRunOptions,
  ): Promise<RunExecutionClaim> {
    const run = this.requireRun(runId);
    requireOwner(options.owner, 'claimRun');
    const expectedStatus = options.expectedStatus ?? 'queued';
    if (run.status !== expectedStatus) {
      throw new RunOwnershipConflictError(
        runId,
        `cannot claim a ${run.status} run; expected ${expectedStatus}`,
      );
    }
    if (run.executionOwner !== null) {
      throw new RunOwnershipConflictError(
        runId,
        'another process owns the run',
      );
    }
    run.executionOwner = options.owner;
    run.executionFence += 1;
    run.updatedAt = this.isoNow();
    return {
      runId,
      owner: options.owner,
      fenceToken: run.executionFence,
    };
  }

  async releaseRunClaim(claim: RunExecutionClaim): Promise<void> {
    const run = this.requireRun(claim.runId);
    if (
      run.executionOwner === claim.owner &&
      run.executionFence === claim.fenceToken
    ) {
      run.executionOwner = null;
      run.updatedAt = this.isoNow();
    }
  }

  async recoverOrphanedRuns(
    options: RecoverOrphanedRunsOptions,
  ): Promise<RecoveredRun[]> {
    requireOwner(options.owner, 'recoverOrphanedRuns');
    const selected =
      options.runIds === undefined ? undefined : new Set(options.runIds);
    const recovered: RecoveredRun[] = [];
    for (const run of this.runs.values()) {
      if (selected !== undefined && !selected.has(run.id)) continue;
      if (run.status !== 'queued' && run.status !== 'running') continue;
      if (run.executionOwner !== null) continue;

      const previousStatus = run.status;
      if (run.strategy === 'multi_agent_orchestrator') {
        const timestamp = this.isoNow();
        run.executionFence += 1;
        run.status = 'queued';
        run.errorCode = null;
        run.errorMessage = null;
        run.output = mergeOutput(run.output, {
          partial: true,
          recoveredAfterRestart: true,
          previousStatus,
        });
        run.completedAt = null;
        run.updatedAt = timestamp;
        for (const task of this.agentTasks.values()) {
          if (task.runId === run.id && task.status === 'running') {
            task.status = 'pending';
            task.leaseOwner = null;
            task.leaseExpiresAt = null;
            task.fenceToken += 1;
            task.updatedAt = timestamp;
          }
        }
        this.appendEventRecord(run.id, 'run.status', { status: 'queued' });
        recovered.push({
          runId: run.id,
          previousStatus,
          fenceToken: run.executionFence,
        });
        continue;
      }
      const inFlight = [...this.proposals.values()].filter(
        (proposal) =>
          proposal.runId === run.id && proposal.status === 'executing',
      );
      const approved = [...this.proposals.values()].filter(
        (proposal) =>
          proposal.runId === run.id && proposal.status === 'approved',
      );
      const recoveryTimestamp = this.isoNow();
      for (const proposal of approved) {
        proposal.status = 'pending';
        proposal.leaseOwner = null;
        proposal.leaseExpiresAt = null;
        proposal.version += 1;
        proposal.updatedAt = recoveryTimestamp;
      }
      if (previousStatus === 'running' && inFlight.length > 0) {
        const timestamp = this.isoNow();
        const reason =
          'The prior process exited after approval; reconcile the external effect before retrying.';
        run.executionOwner = options.owner;
        run.executionFence += 1;
        run.status = 'awaiting_confirmation';
        run.errorCode = 'effect_may_have_completed';
        run.errorMessage = reason;
        run.output = mergeOutput(run.output, {
          partial: true,
          recoveredAfterRestart: true,
          previousStatus,
          uncertainProposalIds: inFlight.map((proposal) => proposal.proposalId),
        });
        run.completedAt = null;
        run.updatedAt = timestamp;
        for (const proposal of inFlight) {
          proposal.status = 'effect_may_have_completed';
          proposal.leaseExpiresAt = null;
          proposal.failureReason = reason;
          proposal.version += 1;
          proposal.updatedAt = timestamp;
          this.appendEventRecord(run.id, 'proposal.effect_may_have_completed', {
            proposalId: proposal.proposalId,
            reason,
          });
        }
        for (const proposal of this.pendingProposals(run.id)) {
          proposal.status = 'expired';
          proposal.failureReason = 'cancelled_due_to_uncertain_effect';
          proposal.version += 1;
          proposal.updatedAt = timestamp;
          this.appendEventRecord(run.id, 'proposal.expired', {
            proposalId: proposal.proposalId,
            reason: 'cancelled_due_to_uncertain_effect',
          });
        }
        this.appendEventRecord(run.id, 'run.status', {
          status: 'awaiting_confirmation',
        });
        run.executionOwner = null;
        recovered.push({
          runId: run.id,
          previousStatus,
          fenceToken: run.executionFence,
        });
        continue;
      }

      if (previousStatus === 'running' && approved.length > 0) {
        run.executionFence += 1;
        run.status = 'awaiting_confirmation';
        run.errorCode = null;
        run.errorMessage = null;
        run.output = mergeOutput(run.output, {
          partial: true,
          recoveredAfterRestart: true,
          previousStatus,
          reapprovableProposalIds: approved.map(
            (proposal) => proposal.proposalId,
          ),
        });
        run.completedAt = null;
        run.updatedAt = recoveryTimestamp;
        for (const proposal of approved) {
          this.appendEventRecord(run.id, 'proposal.recovered_pending', {
            proposalId: proposal.proposalId,
          });
        }
        this.appendEventRecord(run.id, 'run.status', {
          status: 'awaiting_confirmation',
        });
        recovered.push({
          runId: run.id,
          previousStatus,
          fenceToken: run.executionFence,
        });
        continue;
      }

      const message =
        'The process that owned this run exited before completion; start a new run to retry safely.';
      run.executionOwner = options.owner;
      run.executionFence += 1;
      run.status = 'failed';
      run.errorCode = 'run_recovered_after_restart';
      run.errorMessage = message;
      run.output = mergeOutput(run.output, {
        retryable: true,
        recoveredAfterRestart: true,
        previousStatus,
      });
      run.completedAt = this.isoNow();
      run.updatedAt = run.completedAt;
      this.failUnfinishedAgentTasks(run);
      this.appendEventRecord(run.id, 'run.status', { status: 'failed' });
      for (const proposal of this.pendingProposals(run.id)) {
        proposal.status = 'expired';
        proposal.failureReason = 'cancelled_by_terminal_run';
        proposal.version += 1;
        proposal.updatedAt = run.updatedAt;
        this.appendEventRecord(run.id, 'proposal.expired', {
          proposalId: proposal.proposalId,
          reason: 'cancelled_by_terminal_run',
        });
      }
      this.appendEventRecord(run.id, 'run.failed', {
        code: 'run_recovered_after_restart',
        message,
        retryable: true,
      });
      this.appendEventRecord(run.id, 'run_finished', {
        status: 'failed',
        code: 'run_recovered_after_restart',
        message,
      });
      run.executionOwner = null;
      recovered.push({
        runId: run.id,
        previousStatus,
        fenceToken: run.executionFence,
      });
    }
    return recovered;
  }

  async updateRunStatus(
    runId: string,
    status: RunStatus,
    options: RunStatusUpdate = {},
    claim?: RunExecutionClaim,
  ): Promise<RunRecord> {
    const run = this.requireRun(runId);
    assertRunClaim(run, claim);
    assertTerminalEventMatches(status, options.terminalEvent);
    if (run.status === status) {
      if (isTerminal(status)) {
        const inFlight = this.inFlightProposals(runId);
        if (inFlight.length > 0) {
          throw new RunHasInFlightProposalsError(runId, inFlight);
        }
        this.finalizeRun(run, options);
      }
      return cloneRun(run);
    }
    if (!(ALLOWED_TRANSITIONS[run.status] ?? []).includes(status)) {
      throw new InvalidRunTransitionError(run.status, status);
    }

    const terminal = isTerminal(status);
    if (terminal) {
      const inFlight = this.inFlightProposals(runId);
      if (inFlight.length > 0) {
        throw new RunHasInFlightProposalsError(runId, inFlight);
      }
    }

    const timestamp = this.isoNow();
    run.status = status;
    run.errorCode = options.errorCode ?? null;
    run.errorMessage = options.errorMessage ?? null;
    if (options.output !== undefined) {
      run.output = mergeOutput(run.output, options.output);
    }
    run.updatedAt = timestamp;
    if (
      status === 'awaiting_confirmation' ||
      status === 'awaiting_reauthentication'
    ) {
      run.executionOwner = null;
    }
    if (terminal) {
      run.completedAt = options.completedAt?.toISOString() ?? timestamp;
    }

    this.appendEventRecord(runId, 'run.status', { status });

    if (terminal) {
      for (const proposal of this.pendingProposals(runId)) {
        proposal.status = 'expired';
        proposal.failureReason = 'cancelled_by_terminal_run';
        proposal.version += 1;
        proposal.updatedAt = timestamp;
        this.appendEventRecord(runId, 'proposal.expired', {
          proposalId: proposal.proposalId,
          reason: 'cancelled_by_terminal_run',
        });
      }
      this.finalizeRun(run, options);
    }

    return cloneRun(run);
  }

  async appendEvent(
    runId: string,
    input: AppendEventInput,
    claim?: RunExecutionClaim,
  ): Promise<RunEvent> {
    const run = this.requireRun(runId);
    assertRunClaim(run, claim);
    const existing = this.findEvent(input.eventId);
    if (existing !== undefined) {
      if (
        existing.runId !== runId ||
        existing.eventType !== input.eventType ||
        (input.sequence !== undefined &&
          existing.sequence !== input.sequence) ||
        canonicalJson(existing.payload) !== canonicalJson(input.payload)
      ) {
        throw new EventIdConflictError(input.eventId ?? '<generated>');
      }
      return cloneEvent(existing);
    }

    const sequence = input.sequence ?? this.events.get(runId)?.length ?? 0;
    if (this.sequenceTaken(runId, sequence)) {
      throw new EventSequenceConflictError(runId, sequence);
    }
    return this.appendEventRecord(
      runId,
      input.eventType,
      input.payload,
      input.eventId,
      sequence,
    );
  }

  async listEventsAfter(
    runId: string,
    lastEventId?: string,
    options: { limit?: number } = {},
  ): Promise<RunEvent[]> {
    this.requireRun(runId);
    const events = this.events.get(runId) ?? [];
    let after = -1;
    if (lastEventId !== undefined) {
      const cursor = events.find((event) => event.eventId === lastEventId);
      if (cursor === undefined) {
        throw new UnknownEventCursorError(runId, lastEventId);
      }
      after = cursor.sequence;
    }
    const limit = options.limit ?? 1_000;
    return events
      .filter((event) => event.sequence > after)
      .slice(0, limit)
      .map(cloneEvent);
  }

  async ensureAgentTask(input: EnsureAgentTaskInput): Promise<AgentTaskRecord> {
    const run = this.requireRun(input.runId);
    if (!Number.isInteger(input.ordinal) || input.ordinal < 0) {
      throw new LedgerValidationError(
        'Agent task ordinal must be non-negative',
      );
    }
    const key = agentTaskMapKey(input.runId, input.taskKey);
    const existing = this.agentTasks.get(key);
    if (existing !== undefined) {
      if (
        existing.role !== input.role ||
        existing.ordinal !== input.ordinal ||
        canonicalJson(existing.input) !== canonicalJson(input.input)
      ) {
        throw new LedgerValidationError(
          `Agent task ${input.taskKey} conflicts with its durable definition`,
        );
      }
      return cloneAgentTask(existing);
    }
    if (isTerminal(run.status)) {
      throw new RunOwnershipConflictError(run.id, 'cannot add a task to a terminal run');
    }
    const timestamp = this.isoNow();
    const task: AgentTaskRecord = {
      runId: input.runId,
      taskKey: input.taskKey,
      role: input.role,
      ordinal: input.ordinal,
      status: 'pending',
      input: clone(input.input),
      output: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      fenceToken: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
    };
    this.agentTasks.set(key, task);
    return cloneAgentTask(task);
  }

  async listAgentTasks(runId: string): Promise<AgentTaskRecord[]> {
    this.requireRun(runId);
    return [...this.agentTasks.values()]
      .filter((task) => task.runId === runId)
      .sort((left, right) => left.ordinal - right.ordinal)
      .map(cloneAgentTask);
  }

  async claimAgentTask(
    runId: string,
    taskKey: string,
    options: ClaimAgentTaskOptions,
  ): Promise<AgentTaskClaim> {
    requireOwner(options.leaseOwner, 'claimAgentTask');
    const ttl = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    if (!Number.isInteger(ttl) || ttl < 1) {
      throw new LedgerValidationError('Agent task leaseTtlMs must be positive');
    }
    const run = this.requireRun(runId);
    if (isTerminal(run.status) || run.executionOwner !== options.leaseOwner) {
      throw new RunOwnershipConflictError(
        runId,
        `agent task ${taskKey} owner does not hold the run claim`,
      );
    }
    const task = this.requireAgentTask(runId, taskKey);
    if (task.status === 'completed' || task.status === 'failed') {
      throw new RunOwnershipConflictError(
        runId,
        `agent task ${taskKey} ${task.status}`,
      );
    }
    const now = this.now();
    if (
      task.status === 'running' &&
      task.leaseExpiresAt !== null &&
      Date.parse(task.leaseExpiresAt) > now
    ) {
      throw new RunOwnershipConflictError(
        runId,
        `agent task ${taskKey} has an active lease`,
      );
    }
    task.status = 'running';
    task.leaseOwner = options.leaseOwner;
    task.leaseExpiresAt = new Date(now + ttl).toISOString();
    task.fenceToken += 1;
    task.updatedAt = new Date(now).toISOString();
    return {
      runId,
      taskKey,
      leaseOwner: options.leaseOwner,
      fenceToken: task.fenceToken,
      runFenceToken: run.executionFence,
    };
  }

  async renewAgentTask(
    claim: AgentTaskClaim,
    leaseTtlMs = DEFAULT_LEASE_TTL_MS,
  ): Promise<void> {
    if (!Number.isInteger(leaseTtlMs) || leaseTtlMs < 1) {
      throw new LedgerValidationError('Agent task leaseTtlMs must be positive');
    }
    const task = this.requireAgentTask(claim.runId, claim.taskKey);
    this.requireCurrentAgentTaskClaim(task, claim);
    const now = this.now();
    task.leaseExpiresAt = new Date(now + leaseTtlMs).toISOString();
    task.updatedAt = new Date(now).toISOString();
  }

  async completeAgentTask(
    claim: AgentTaskClaim,
    output: unknown,
  ): Promise<AgentTaskRecord> {
    const task = this.requireAgentTask(claim.runId, claim.taskKey);
    this.requireCurrentAgentTaskClaim(task, claim);
    const timestamp = this.isoNow();
    task.status = 'completed';
    task.output = clone(output);
    task.leaseOwner = null;
    task.leaseExpiresAt = null;
    task.updatedAt = timestamp;
    task.completedAt = timestamp;
    return cloneAgentTask(task);
  }

  async createProposal(
    input: CreateProposalInput,
  ): Promise<ActionProposalRecord> {
    const run = this.requireRun(input.runId);
    if (run.status !== 'running' && run.status !== 'awaiting_confirmation') {
      throw new RunNotAcceptingProposalsError(input.runId, run.status);
    }

    const existingId = this.proposalsByIdempotencyKey.get(input.idempotencyKey);
    if (existingId !== undefined) {
      const existing = this.proposals.get(existingId);
      if (existing === undefined) {
        throw new LedgerValidationError(
          `Proposal ${existingId} is missing from the ledger`,
        );
      }
      if (!proposalMatches(existing, input)) {
        throw new ProposalIdempotencyConflictError(input.idempotencyKey);
      }
      return cloneProposal(existing);
    }

    const timestamp = this.isoNow();
    const record: ActionProposalRecord = {
      proposalId: input.proposalId ?? this.uuid(),
      runId: input.runId,
      sceneId: input.sceneId,
      toolName: input.toolName,
      arguments: clone(input.arguments),
      riskLevel: input.riskLevel,
      status: 'pending',
      idempotencyKey: input.idempotencyKey,
      version: 1,
      leaseOwner: null,
      leaseExpiresAt: null,
      failureReason: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      expiresAt: input.expiresAt?.toISOString() ?? null,
    };
    this.proposals.set(record.proposalId, record);
    this.proposalsByIdempotencyKey.set(
      record.idempotencyKey,
      record.proposalId,
    );
    this.appendEventRecord(input.runId, 'proposal.created', record);
    return cloneProposal(record);
  }

  async findProposalByKey(key: string): Promise<ActionProposalRecord | undefined> {
    const id = this.proposalsByIdempotencyKey.get(key);
    return id ? this.getProposal(id) : undefined;
  }

  async getProposal(proposalId: string): Promise<ActionProposalRecord> {
    return cloneProposal(this.requireProposal(proposalId));
  }

  async listProposals(runId: string): Promise<ActionProposalRecord[]> {
    this.requireRun(runId);
    return [...this.proposals.values()]
      .filter((proposal) => proposal.runId === runId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map(cloneProposal);
  }

  async claimProposal(
    proposalId: string,
    options: ClaimProposalOptions,
  ): Promise<ActionProposalRecord> {
    const proposal = this.requireProposal(proposalId);
    const run = this.requireRun(proposal.runId);
    if (proposal.status !== 'pending') {
      throw new ProposalConflictError(
        proposalId,
        `proposal is ${proposal.status}`,
      );
    }
    if (run.status !== 'awaiting_confirmation') {
      throw new ProposalConflictError(proposalId, `run is ${run.status}`);
    }
    if (
      proposal.expiresAt !== null &&
      Date.parse(proposal.expiresAt) <= this.now()
    ) {
      proposal.status = 'expired';
      proposal.version += 1;
      proposal.updatedAt = this.isoNow();
      this.appendEventRecord(proposal.runId, 'proposal.expired', {
        proposalId,
        reason: 'expired_before_claim',
      });
      throw new ProposalExpiredError(proposalId);
    }

    proposal.status = 'approved';
    proposal.leaseOwner = options.leaseOwner;
    proposal.leaseExpiresAt = new Date(
      this.now() + (options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS),
    ).toISOString();
    proposal.version += 1;
    proposal.updatedAt = this.isoNow();
    this.appendEventRecord(proposal.runId, 'proposal.approved', {
      proposalId,
      leaseOwner: options.leaseOwner,
      version: proposal.version,
    });
    return cloneProposal(proposal);
  }

  async reclaimProposal(
    proposalId: string,
    options: ReclaimProposalOptions,
  ): Promise<ActionProposalRecord> {
    const proposal = this.requireProposal(proposalId);
    this.assertLiveRun(proposal);
    if (proposal.status !== 'approved' && proposal.status !== 'executing') {
      throw new ProposalConflictError(
        proposalId,
        `cannot reclaim ${proposal.status} proposal`,
      );
    }
    if (proposal.leaseExpiresAt === null) {
      throw new ProposalConflictError(
        proposalId,
        'proposal has no lease expiry to reclaim',
      );
    }
    if (Date.parse(proposal.leaseExpiresAt) > this.now()) {
      throw new ProposalConflictError(proposalId, 'lease has not expired');
    }

    const previousOwner = proposal.leaseOwner;
    proposal.leaseOwner = options.leaseOwner;
    proposal.leaseExpiresAt = new Date(
      this.now() + (options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS),
    ).toISOString();
    proposal.version += 1;
    proposal.updatedAt = this.isoNow();
    this.appendEventRecord(proposal.runId, 'proposal.reclaimed', {
      proposalId,
      previousOwner,
      leaseOwner: options.leaseOwner,
      status: proposal.status,
      version: proposal.version,
    });
    return cloneProposal(proposal);
  }

  async markProposalExecuting(
    proposalId: string,
    options: MarkProposalExecutingOptions,
  ): Promise<ActionProposalRecord> {
    const proposal = this.requireProposal(proposalId);
    this.assertLiveRun(proposal);
    assertLease(proposal, options.leaseOwner, this.now());
    if (proposal.status === 'executing') return cloneProposal(proposal);
    if (proposal.status !== 'approved') {
      throw new ProposalConflictError(
        proposalId,
        `cannot mark ${proposal.status} as executing`,
      );
    }
    proposal.status = 'executing';
    proposal.version += 1;
    proposal.updatedAt = this.isoNow();
    this.appendEventRecord(proposal.runId, 'proposal.executing', {
      proposalId,
      leaseOwner: options.leaseOwner,
      version: proposal.version,
    });
    return cloneProposal(proposal);
  }

  async renewProposal(
    proposalId: string,
    options: RenewProposalOptions,
  ): Promise<ActionProposalRecord> {
    const proposal = this.requireProposal(proposalId);
    this.assertLiveRun(proposal);
    if (
      proposal.status !== 'executing' ||
      proposal.leaseOwner !== options.leaseOwner ||
      proposal.version !== options.leaseVersion ||
      proposal.leaseExpiresAt === null ||
      Date.parse(proposal.leaseExpiresAt) <= this.now()
    ) {
      throw new ProposalConflictError(
        proposalId,
        'proposal lease is no longer active',
      );
    }
    const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    if (!Number.isInteger(leaseTtlMs) || leaseTtlMs <= 0) {
      throw new LedgerValidationError('leaseTtlMs must be a positive integer');
    }
    proposal.leaseExpiresAt = new Date(this.now() + leaseTtlMs).toISOString();
    proposal.updatedAt = this.isoNow();
    return cloneProposal(proposal);
  }

  async settleProposalExecuted(
    proposalId: string,
    options: SettleProposalOptions,
    claim?: RunExecutionClaim,
  ): Promise<ActionProposalRecord> {
    requireLeaseVersion(options.leaseVersion, 'settleProposalExecuted');
    const proposal = this.requireProposal(proposalId);
    const run = this.requireRun(proposal.runId);
    if (options.completeRun !== undefined && options.failRun !== undefined) {
      throw new LedgerValidationError(
        'Proposal settlement cannot complete and fail the run together',
      );
    }
    if (options.completeRun !== undefined || options.failRun !== undefined) {
      assertRunClaim(run, claim);
    }

    if (proposal.status === 'executed') {
      if (proposal.leaseOwner !== options.leaseOwner) {
        throw new ProposalConflictError(proposalId, 'lease owner mismatch');
      }
      assertSettledLeaseVersion(proposal, options.leaseVersion);
    } else {
      this.assertLiveRun(proposal);
      requireSettlable(proposal);
      assertActiveLeaseVersion(proposal, options.leaseVersion);
      assertLease(proposal, options.leaseOwner, this.now());
      proposal.status = 'executed';
      proposal.leaseExpiresAt = null;
      proposal.failureReason = null;
      proposal.version += 1;
      proposal.updatedAt = this.isoNow();
      this.appendEventRecord(proposal.runId, 'proposal.executed', {
        proposalId,
        ...(options.resultSummary === undefined
          ? {}
          : { resultSummary: options.resultSummary }),
      });
    }

    if (options.completeRun !== undefined) {
      await this.updateRunStatus(
        run.id,
        'completed',
        {
          output: options.completeRun.output,
          terminalEvent: {
            status: 'completed',
            output: options.completeRun.output,
          },
        },
        claim,
      );
    }
    if (options.failRun !== undefined) {
      const output = options.failRun.output ?? {
        partial: true,
        contractFailure: true,
        executedProposalId: proposalId,
      };
      await this.updateRunStatus(
        run.id,
        'failed',
        {
          errorCode: options.failRun.code,
          errorMessage: options.failRun.message,
          output,
          terminalEvent: {
            status: 'failed',
            code: options.failRun.code,
            message: options.failRun.message,
            retryable: false,
          },
        },
        claim,
      );
    }
    return cloneProposal(proposal);
  }

  async settleProposalFailed(
    proposalId: string,
    options: FailProposalOptions,
    claim?: RunExecutionClaim,
  ): Promise<ActionProposalRecord> {
    requireLeaseVersion(options.leaseVersion, 'settleProposalFailed');
    const proposal = this.requireProposal(proposalId);
    const run = this.requireRun(proposal.runId);
    if (options.failRun !== undefined) {
      assertRunClaim(run, claim);
      if (run.status !== 'failed') {
        if (!(ALLOWED_TRANSITIONS[run.status] ?? []).includes('failed')) {
          throw new InvalidRunTransitionError(run.status, 'failed');
        }
        const otherInFlight = this.inFlightProposals(run.id).filter(
          (id) => id !== proposalId,
        );
        if (otherInFlight.length > 0) {
          throw new RunHasInFlightProposalsError(run.id, otherInFlight);
        }
        JSON.stringify(options.failRun.output);
      }
    }

    if (proposal.status === 'failed') {
      if (proposal.leaseOwner !== options.leaseOwner) {
        throw new ProposalConflictError(proposalId, 'lease owner mismatch');
      }
      assertSettledLeaseVersion(proposal, options.leaseVersion);
    } else {
      this.assertLiveRun(proposal);
      requireSettlable(proposal);
      assertActiveLeaseVersion(proposal, options.leaseVersion);
      assertLease(proposal, options.leaseOwner, this.now());
      proposal.status = 'failed';
      proposal.leaseExpiresAt = null;
      proposal.failureReason = options.failureReason;
      proposal.version += 1;
      proposal.updatedAt = this.isoNow();
      this.appendEventRecord(proposal.runId, 'proposal.failed', {
        proposalId,
        failureReason: options.failureReason,
      });
    }

    if (options.failRun !== undefined && run.status !== 'failed') {
      const output = options.failRun.output ?? {
        partial: false,
        failedProposalId: proposalId,
      };
      await this.updateRunStatus(
        run.id,
        'failed',
        {
          errorCode: options.failRun.code,
          errorMessage: options.failRun.message,
          output,
          terminalEvent: {
            status: 'failed',
            code: options.failRun.code,
            message: options.failRun.message,
            retryable: false,
          },
        },
        claim,
      );
    }
    return cloneProposal(proposal);
  }

  async markProposalUncertain(
    proposalId: string,
    options: UncertainProposalOptions,
  ): Promise<ActionProposalRecord> {
    requireLeaseVersion(options.leaseVersion, 'markProposalUncertain');
    const proposal = this.requireProposal(proposalId);
    if (proposal.status === 'effect_may_have_completed') {
      if (proposal.leaseOwner !== options.leaseOwner) {
        throw new ProposalConflictError(proposalId, 'lease owner mismatch');
      }
      assertSettledLeaseVersion(proposal, options.leaseVersion);
      return cloneProposal(proposal);
    }
    this.assertLiveRun(proposal);
    if (proposal.status !== 'approved' && proposal.status !== 'executing') {
      throw new ProposalConflictError(
        proposalId,
        `cannot mark ${proposal.status} as effect_may_have_completed`,
      );
    }
    assertActiveLeaseVersion(proposal, options.leaseVersion);
    assertLease(proposal, options.leaseOwner, this.now());
    const reason = options.reason ?? 'effect_may_have_completed';
    proposal.status = 'effect_may_have_completed';
    proposal.leaseExpiresAt = null;
    proposal.failureReason = reason;
    proposal.version += 1;
    proposal.updatedAt = this.isoNow();

    const run = this.requireRun(proposal.runId);
    run.status = 'failed';
    run.errorCode = 'effect_may_have_completed';
    run.errorMessage = reason;
    run.output = mergeOutput(run.output, {
      partial: true,
      uncertainProposalId: proposalId,
    });
    run.completedAt = this.isoNow();
    run.updatedAt = run.completedAt;

    const expired = this.pendingProposals(proposal.runId);
    for (const other of expired) {
      other.status = 'expired';
      other.failureReason = 'cancelled_due_to_uncertain_effect';
      other.version += 1;
      other.updatedAt = this.isoNow();
    }

    this.appendEventRecord(
      proposal.runId,
      'proposal.effect_may_have_completed',
      { proposalId, reason },
    );
    this.appendEventRecord(proposal.runId, 'run.status', {
      status: 'failed',
    });
    for (const other of expired) {
      this.appendEventRecord(proposal.runId, 'proposal.expired', {
        proposalId: other.proposalId,
        reason: 'cancelled_due_to_uncertain_effect',
      });
    }
    this.finalizeRun(run, {
      errorCode: 'effect_may_have_completed',
      errorMessage: reason,
      terminalEvent: {
        status: 'failed',
        code: 'effect_may_have_completed',
        message: reason,
        retryable: false,
      },
    });
    return cloneProposal(proposal);
  }

  async rejectProposal(
    proposalId: string,
    options: { failureReason: string },
  ): Promise<ActionProposalRecord> {
    const proposal = this.requireProposal(proposalId);
    if (proposal.status === 'rejected') return cloneProposal(proposal);
    if (proposal.status !== 'pending') {
      throw new ProposalConflictError(
        proposalId,
        `cannot reject ${proposal.status} proposal`,
      );
    }
    proposal.status = 'rejected';
    proposal.failureReason = options.failureReason;
    proposal.version += 1;
    proposal.updatedAt = this.isoNow();
    this.appendEventRecord(proposal.runId, 'proposal.rejected', {
      proposalId,
      failureReason: options.failureReason,
    });
    return cloneProposal(proposal);
  }

  private failUnfinishedAgentTasks(run: RunRecord): void {
    for (const task of this.agentTasks.values()) {
      if (task.runId !== run.id || (task.status !== 'running' && task.status !== 'pending')) {
        continue;
      }
      task.status = 'failed';
      task.leaseOwner = null;
      task.leaseExpiresAt = null;
      task.fenceToken += 1;
      task.completedAt = run.completedAt ?? run.updatedAt;
      task.updatedAt = run.updatedAt;
    }
  }

  private finalizeRun(
    run: RunRecord,
    options: RunStatusUpdate,
  ): void {
    if (!isTerminal(run.status)) return;
    if (run.status !== 'completed') this.failUnfinishedAgentTasks(run);
    const terminalEvent = terminalEventFor(run, options);
    const eventTypes = new Set(
      (this.events.get(run.id) ?? []).map((event) => event.eventType),
    );
    if (
      terminalEvent.status === 'completed' &&
      !eventTypes.has('run.completed')
    ) {
      this.appendEventRecord(run.id, 'run.completed', {
        output: terminalEvent.output,
      });
    } else if (
      terminalEvent.status === 'failed' &&
      !eventTypes.has('run.failed')
    ) {
      this.appendEventRecord(run.id, 'run.failed', {
        code: terminalEvent.code,
        message: terminalEvent.message,
        retryable: terminalEvent.retryable,
      });
    }
    if (!eventTypes.has('run_finished')) {
      this.appendEventRecord(run.id, 'run_finished', {
        status: terminalEvent.status,
        ...(terminalEvent.status === 'completed'
          ? {}
          : terminalEvent.code === undefined
            ? {}
            : { code: terminalEvent.code }),
        ...(terminalEvent.status === 'completed'
          ? {}
          : terminalEvent.message === undefined
            ? {}
            : { message: terminalEvent.message }),
      });
    }
  }

  private requireRun(runId: string): RunRecord {
    const run = this.runs.get(runId);
    if (run === undefined) throw new RunNotFoundError(runId);
    return run;
  }

  private requireProposal(proposalId: string): ActionProposalRecord {
    const proposal = this.proposals.get(proposalId);
    if (proposal === undefined) throw new ProposalNotFoundError(proposalId);
    return proposal;
  }

  private requireAgentTask(runId: string, taskKey: string): AgentTaskRecord {
    const task = this.agentTasks.get(agentTaskMapKey(runId, taskKey));
    if (task === undefined) {
      throw new LedgerValidationError(
        `Agent task ${runId}:${taskKey} not found`,
      );
    }
    return task;
  }

  private requireCurrentAgentTaskClaim(
    task: AgentTaskRecord,
    claim: AgentTaskClaim,
  ): void {
    const run = this.requireRun(claim.runId);
    if (
      isTerminal(run.status) ||
      task.status !== 'running' ||
      task.leaseOwner !== claim.leaseOwner ||
      task.fenceToken !== claim.fenceToken ||
      run.executionOwner !== claim.leaseOwner ||
      run.executionFence !== claim.runFenceToken
    ) {
      throw new RunOwnershipConflictError(
        claim.runId,
        `agent task ${claim.taskKey} claim is no longer active`,
      );
    }
  }

  private assertLiveRun(proposal: ActionProposalRecord): void {
    const run = this.requireRun(proposal.runId);
    if (isTerminal(run.status)) {
      throw new ProposalConflictError(
        proposal.proposalId,
        `run ${run.id} is already ${run.status}`,
      );
    }
  }

  private appendEventRecord(
    runId: string,
    eventType: string,
    payload: unknown,
    eventId: string = this.uuid(),
    sequence?: number,
  ): RunEvent {
    const events = this.events.get(runId);
    if (events === undefined) throw new RunNotFoundError(runId);
    const nextSequence = sequence ?? events.length;
    if (events.some((event) => event.sequence === nextSequence)) {
      throw new EventSequenceConflictError(runId, nextSequence);
    }
    const event: RunEvent = {
      eventId,
      runId,
      sequence: nextSequence,
      eventType,
      payload: clone(payload),
      occurredAt: this.isoNow(),
    };
    events.push(event);
    return cloneEvent(event);
  }

  private findEvent(eventId: string | undefined): RunEvent | undefined {
    if (eventId === undefined) return undefined;
    for (const events of this.events.values()) {
      const found = events.find((event) => event.eventId === eventId);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  private sequenceTaken(runId: string, sequence: number): boolean {
    return (this.events.get(runId) ?? []).some(
      (event) => event.sequence === sequence,
    );
  }

  private pendingProposals(runId: string): ActionProposalRecord[] {
    return [...this.proposals.values()].filter(
      (proposal) => proposal.runId === runId && proposal.status === 'pending',
    );
  }

  private inFlightProposals(runId: string): string[] {
    return [...this.proposals.values()]
      .filter(
        (proposal) =>
          proposal.runId === runId &&
          (proposal.status === 'approved' || proposal.status === 'executing'),
      )
      .map((proposal) => proposal.proposalId);
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString();
  }
}

function assertTerminalEventMatches(
  status: RunStatus,
  terminalEvent: TerminalRunEvent | undefined,
): void {
  if (terminalEvent !== undefined && terminalEvent.status !== status) {
    throw new LedgerValidationError(
      `terminal event status ${terminalEvent.status} does not match run status ${status}`,
    );
  }
  if (terminalEvent !== undefined && !isTerminal(status)) {
    throw new LedgerValidationError(
      'terminalEvent is only valid for a terminal run status',
    );
  }
}

function terminalEventFor(
  run: RunRecord,
  options: RunStatusUpdate,
): TerminalRunEvent {
  if (options.terminalEvent !== undefined) return options.terminalEvent;
  if (run.status === 'completed') {
    return { status: 'completed', output: options.output ?? run.output };
  }
  if (run.status === 'failed') {
    const code = options.errorCode ?? run.errorCode ?? 'run_failed';
    const message = options.errorMessage ?? run.errorMessage ?? 'Run failed';
    return { status: 'failed', code, message, retryable: false };
  }
  if (run.status === 'cancelled') {
    return {
      status: 'cancelled',
      ...(options.errorCode === undefined ? {} : { code: options.errorCode }),
      ...(options.errorMessage === undefined
        ? {}
        : { message: options.errorMessage }),
    };
  }
  throw new LedgerValidationError(`Run ${run.id} is not terminal`);
}

function assertRunClaim(
  run: RunRecord,
  claim: RunExecutionClaim | undefined,
): void {
  if (run.executionOwner === null) {
    if (claim === undefined) return;
    throw new RunOwnershipConflictError(run.id, 'claim is no longer active');
  }
  if (
    claim === undefined ||
    claim.runId !== run.id ||
    claim.owner !== run.executionOwner ||
    claim.fenceToken !== run.executionFence
  ) {
    throw new RunOwnershipConflictError(run.id, 'stale fencing token');
  }
}

function requireOwner(owner: string | undefined, method: string): void {
  if (typeof owner !== 'string' || owner.trim() === '') {
    throw new LedgerValidationError(`${method} requires a non-empty owner`);
  }
}

function isTerminal(status: RunStatus): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

function requireSettlable(proposal: ActionProposalRecord): void {
  if (proposal.status !== 'approved' && proposal.status !== 'executing') {
    throw new ProposalConflictError(
      proposal.proposalId,
      `proposal is ${proposal.status}`,
    );
  }
}

function requireLeaseVersion(
  leaseVersion: number | undefined,
  method: string,
): asserts leaseVersion is number {
  if (!Number.isSafeInteger(leaseVersion) || (leaseVersion ?? 0) < 1) {
    throw new LedgerValidationError(
      `${method} requires a positive integer leaseVersion`,
    );
  }
}

function assertActiveLeaseVersion(
  proposal: ActionProposalRecord,
  leaseVersion: number,
): void {
  if (proposal.version !== leaseVersion) {
    throw new ProposalConflictError(
      proposal.proposalId,
      'lease version mismatch',
    );
  }
}

function assertSettledLeaseVersion(
  proposal: ActionProposalRecord,
  leaseVersion: number,
): void {
  if (proposal.version !== leaseVersion + 1) {
    throw new ProposalConflictError(
      proposal.proposalId,
      'lease version mismatch',
    );
  }
}

function assertLease(
  proposal: ActionProposalRecord,
  leaseOwner: string,
  now: number,
): void {
  if (proposal.leaseOwner !== leaseOwner) {
    throw new ProposalConflictError(
      proposal.proposalId,
      'lease owner mismatch',
    );
  }
  if (proposal.leaseExpiresAt === null) {
    throw new ProposalConflictError(
      proposal.proposalId,
      'proposal has no lease expiry',
    );
  }
  if (Date.parse(proposal.leaseExpiresAt) <= now) {
    throw new ProposalConflictError(proposal.proposalId, 'lease has expired');
  }
}

function proposalMatches(
  existing: ActionProposalRecord,
  input: CreateProposalInput,
): boolean {
  return (
    existing.runId === input.runId &&
    existing.sceneId === input.sceneId &&
    existing.toolName === input.toolName &&
    existing.riskLevel === input.riskLevel &&
    canonicalJson(existing.arguments) === canonicalJson(input.arguments) &&
    existing.expiresAt === (input.expiresAt?.toISOString() ?? null)
  );
}

function mergeOutput(current: unknown, next: unknown): unknown {
  if (isRecord(current) && isRecord(next)) {
    return { ...current, ...next };
  }
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function cloneRun(run: RunRecord): RunRecord {
  return clone(run);
}

function cloneEvent(event: RunEvent): RunEvent {
  return clone(event);
}

function cloneProposal(proposal: ActionProposalRecord): ActionProposalRecord {
  return clone(proposal);
}

function cloneAgentTask(task: AgentTaskRecord): AgentTaskRecord {
  return clone(task);
}

function agentTaskMapKey(runId: string, taskKey: string): string {
  return `${runId}:${taskKey}`;
}
