import type {
  AiRunRequest,
  AiStreamEvent,
  ExecutionStrategy,
} from '@dianping/contracts';

import type { DegradationReason } from '../gateway/peak-degradation.js';
import type { ModelGateway } from '../gateway/model-gateway.js';
import type { TokenUsage } from '../gateway/types.js';
import type { MemoryRecallHit } from '../memory/types.js';
import type { WikiSearchFilter, WikiSearchResult } from '../knowledge/types.js';
import type { TraceEvent } from '../observability/types.js';
import type { PolicyGuard } from '../policy/policy-guard.js';
import type { TypedToolRegistry } from '../tools/typed-tool-registry.js';
import type {
  ActionProposalRecord,
  UsageSnapshotRecord,
  AgentTaskClaim,
  AgentTaskRecord,
  AppendEventInput,
  ClaimAgentTaskOptions,
  ClaimProposalOptions,
  ClaimRunOptions,
  CreateProposalInput,
  CreateRunInput,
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
  UncertainProposalOptions,
} from '../ledger/types.js';
import type { RouteDecision } from './intent-router.js';
import type { SceneManifest } from './scene-manifest.js';
import type { SessionTurn } from './session-context.js';

export type StandardRuntimeEventType = Extract<
  AiStreamEvent['eventType'],
  | 'route_decided'
  | 'turn_started'
  | 'tool_called'
  | 'tool_blocked'
  | 'memory_recalled'
  | 'knowledge_cited'
  | 'proposal_created'
  | 'degraded'
  | 'result_submitted'
>;

export type StandardRuntimeEventPayload<T extends StandardRuntimeEventType> =
  Extract<AiStreamEvent, { eventType: T }>['payload'];

export interface RuntimeLedger {
  createRun(input: CreateRunInput): Promise<RunRecord>;
  getRun(runId: string): Promise<RunRecord>;
  loadSessionHistory?(input: SessionHistoryQuery): Promise<RunRecord[]>;
  claimRun(runId: string, options: ClaimRunOptions): Promise<RunExecutionClaim>;
  releaseRunClaim(claim: RunExecutionClaim): Promise<void>;
  recoverOrphanedRuns(
    options: RecoverOrphanedRunsOptions,
  ): Promise<RecoveredRun[]>;
  updateRunStatus(
    runId: string,
    status: RunStatus,
    options?: RunStatusUpdate,
    claim?: RunExecutionClaim,
  ): Promise<RunRecord>;
  appendEvent(
    runId: string,
    input: AppendEventInput,
    claim?: RunExecutionClaim,
  ): Promise<RunEvent>;
  listEventsAfter(
    runId: string,
    lastEventId?: string,
    options?: { limit?: number },
  ): Promise<RunEvent[]>;
  latestUsageByScope?(runId: string): Promise<UsageSnapshotRecord[]>;
  ensureAgentTask(input: EnsureAgentTaskInput): Promise<AgentTaskRecord>;
  listAgentTasks(runId: string): Promise<AgentTaskRecord[]>;
  claimAgentTask(
    runId: string,
    taskKey: string,
    options: ClaimAgentTaskOptions,
  ): Promise<AgentTaskClaim>;
  renewAgentTask(claim: AgentTaskClaim, leaseTtlMs?: number): Promise<void>;
  completeAgentTask(
    claim: AgentTaskClaim,
    output: unknown,
  ): Promise<AgentTaskRecord>;
  createProposal(input: CreateProposalInput): Promise<ActionProposalRecord>;
  findProposalByKey(key: string): Promise<ActionProposalRecord | undefined>;
  getProposal(proposalId: string): Promise<ActionProposalRecord>;
  listProposals(runId: string): Promise<ActionProposalRecord[]>;
  claimProposal(
    proposalId: string,
    options: ClaimProposalOptions,
  ): Promise<ActionProposalRecord>;
  reclaimProposal(
    proposalId: string,
    options: ReclaimProposalOptions,
  ): Promise<ActionProposalRecord>;
  markProposalExecuting(
    proposalId: string,
    options: MarkProposalExecutingOptions,
  ): Promise<ActionProposalRecord>;
  renewProposal(
    proposalId: string,
    options: RenewProposalOptions,
  ): Promise<ActionProposalRecord>;
  settleProposalExecuted(
    proposalId: string,
    options: SettleProposalOptions,
    claim?: RunExecutionClaim,
  ): Promise<ActionProposalRecord>;
  settleProposalFailed(
    proposalId: string,
    options: FailProposalOptions,
    claim?: RunExecutionClaim,
  ): Promise<ActionProposalRecord>;
  markProposalUncertain(
    proposalId: string,
    options: UncertainProposalOptions,
  ): Promise<ActionProposalRecord>;
  rejectProposal(
    proposalId: string,
    options: { failureReason: string },
  ): Promise<ActionProposalRecord>;
}

export interface MemoryRecallPort {
  recall(
    userId: string,
    query: string,
    topK: number,
  ): Promise<readonly MemoryRecallHit[]>;
}

export interface KnowledgeEvidencePort {
  searchWithEvidence(
    query: string,
    filter: WikiSearchFilter,
  ): Promise<WikiSearchResult>;
}

export interface RuntimeObserver {
  observe(event: TraceEvent): void;
}

export interface RunEventEmitter {
  /**
   * Publishes state events already persisted by the ledger (run.status,
   * proposal.created). Unknown ledger event types advance the cursor silently.
   */
  sync(): Promise<AiStreamEvent[]>;
  emitStandard<T extends StandardRuntimeEventType>(
    eventType: T,
    payload: StandardRuntimeEventPayload<T>,
  ): Promise<AiStreamEvent>;
  transition(
    status: RunStatus,
    options?: RunStatusUpdate,
  ): Promise<AiStreamEvent[]>;
  delta(delta: string): Promise<AiStreamEvent>;
  toolStarted(input: {
    toolCallId: string;
    toolName: string;
    arguments: Record<string, unknown>;
  }): Promise<AiStreamEvent>;
  toolCompleted(input: {
    toolCallId: string;
    result: unknown;
    durationMs: number;
  }): Promise<AiStreamEvent>;
}

export interface EngineMetrics {
  turnCount: number;
  toolCallCount: number;
  usage: TokenUsage;
  memoryHitCount: number;
  knowledgeVersionHashes: readonly string[];
  degraded: boolean;
  degradationReason?: DegradationReason;
}

export interface EngineContext {
  recordUsage?(scope: string, snapshot: { turn: number; cumulative: TokenUsage }): void;
  runId: string;
  runClaim: RunExecutionClaim;
  request: AiRunRequest;
  scene: SceneManifest;
  route: RouteDecision;
  strategy: ExecutionStrategy;
  degraded?: boolean;
  sessionHistory?: readonly SessionTurn[];
  emit: RunEventEmitter;
  ledger: RuntimeLedger;
  tools: TypedToolRegistry;
  policy: PolicyGuard;
  gateway?: ModelGateway;
  memory?: MemoryRecallPort;
  knowledge?: KnowledgeEvidencePort;
  observer?: RuntimeObserver;
  clock: () => Date;
  uuid: () => string;
  authToken?: string;
  signal?: AbortSignal;
}

export interface EngineCompleted {
  status: 'completed';
  output: unknown;
  metrics: EngineMetrics;
}

export interface EngineAwaitingConfirmation {
  status: 'awaiting_confirmation';
  output: unknown;
  proposalId: string;
  metrics: EngineMetrics;
}

export type EngineOutcome = EngineCompleted | EngineAwaitingConfirmation;

export interface StrategyEngine {
  readonly strategy: ExecutionStrategy;
  execute(context: EngineContext): Promise<EngineOutcome>;
}

export const ZERO_ENGINE_METRICS: Readonly<EngineMetrics> = Object.freeze({
  turnCount: 0,
  toolCallCount: 0,
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    costUsd: 0,
  },
  memoryHitCount: 0,
  knowledgeVersionHashes: [],
  degraded: false,
});
