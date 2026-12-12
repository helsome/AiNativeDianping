import {
  executionStrategySchema,
  proposalStatusSchema,
  runStatusSchema,
} from '@dianping/contracts';
import type { z } from 'zod';

export type RunStatus = z.output<typeof runStatusSchema>;
export type ProposalStatus = z.output<typeof proposalStatusSchema>;
export type ExecutionStrategy = z.output<typeof executionStrategySchema>;
export type RiskLevel = 'reversible_write' | 'financial_write';

export interface RunRecord {
  id: string;
  userScopeHash: string;
  sceneId: string;
  strategy: ExecutionStrategy;
  status: RunStatus;
  request: unknown;
  output: unknown | null;
  errorCode: string | null;
  errorMessage: string | null;
  executionOwner: string | null;
  executionFence: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface SessionHistoryQuery {
  sessionId: string;
  userScopeHash: string;
  limit: number;
}

export interface RunExecutionClaim {
  runId: string;
  owner: string;
  fenceToken: number;
}

export interface ClaimRunOptions {
  owner: string;
  expectedStatus?:
    | 'queued'
    | 'awaiting_confirmation'
    | 'awaiting_reauthentication'
    | undefined;
}

export interface RecoverOrphanedRunsOptions {
  owner: string;
  /** Candidate page size; recovery still scans every queued/running run. */
  limit?: number | undefined;
  runIds?: readonly string[] | undefined;
}

export interface RecoveredRun {
  runId: string;
  previousStatus: 'queued' | 'running';
  fenceToken: number;
}

export interface RunEvent {
  eventId: string;
  runId: string;
  sequence: number;
  eventType: string;
  payload: unknown;
  occurredAt: string;
}

export interface ActionProposalRecord {
  proposalId: string;
  runId: string;
  sceneId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  riskLevel: RiskLevel;
  status: ProposalStatus;
  idempotencyKey: string;
  version: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
}

export interface CreateRunInput {
  runId?: string | undefined;
  userScopeHash: string;
  sceneId: string;
  strategy: ExecutionStrategy;
  request: unknown;
  status?: RunStatus | undefined;
}

export interface AppendEventInput {
  eventType: string;
  payload: unknown;
  eventId?: string | undefined;
  sequence?: number | undefined;
}

export type TerminalRunEvent =
  | { status: 'completed'; output: unknown }
  | {
      status: 'failed';
      code: string;
      message: string;
      retryable: boolean;
    }
  | {
      status: 'cancelled';
      code?: string | undefined;
      message?: string | undefined;
    };

export interface RunStatusUpdate {
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  output?: unknown;
  completedAt?: Date | undefined;
  terminalEvent?: TerminalRunEvent | undefined;
}

export interface RuntimeToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface RuntimeMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string | undefined;
  name?: string | undefined;
  toolCalls?: readonly RuntimeToolCall[] | undefined;
  isError?: boolean | undefined;
}

export interface CreateProposalInput {
  proposalId?: string | undefined;
  runId: string;
  sceneId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  riskLevel: RiskLevel;
  idempotencyKey: string;
  expiresAt?: Date | undefined;
}

export interface ClaimProposalOptions {
  leaseOwner: string;
  leaseTtlMs?: number | undefined;
}

export interface ReclaimProposalOptions {
  leaseOwner: string;
  leaseTtlMs?: number | undefined;
}

export interface MarkProposalExecutingOptions {
  leaseOwner: string;
}

export interface RenewProposalOptions {
  leaseOwner: string;
  leaseVersion: number;
  leaseTtlMs?: number | undefined;
}

export interface SettleProposalOptions {
  leaseOwner: string;
  leaseVersion: number;
  resultSummary?: unknown;
  completeRun?: { output: unknown } | undefined;
  failRun?:
    | {
        code: string;
        message: string;
        output?: unknown;
      }
    | undefined;
}

export interface FailProposalOptions {
  leaseOwner: string;
  leaseVersion: number;
  failureReason: string;
  failRun?:
    | {
        code: string;
        message: string;
        output?: unknown;
      }
    | undefined;
}

export interface UncertainProposalOptions {
  leaseOwner: string;
  leaseVersion: number;
  reason?: string | undefined;
}

export interface UsageSnapshotInput {
  scope?: string;
  turn: number;
  provider: string;
  model: string;
  cumulative: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    costUsd: number;
  };
}

export interface UsageSnapshotRecord extends UsageSnapshotInput {
  scope: string;
  capturedAt: string;
}

export type AgentTaskStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface AgentTaskRecord {
  runId: string;
  taskKey: string;
  role: string;
  ordinal: number;
  status: AgentTaskStatus;
  input: unknown;
  output: unknown | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  fenceToken: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface EnsureAgentTaskInput {
  runId: string;
  taskKey: string;
  role: string;
  ordinal: number;
  input: unknown;
}

export interface ClaimAgentTaskOptions {
  leaseOwner: string;
  leaseTtlMs?: number | undefined;
}

export interface AgentTaskClaim {
  runId: string;
  taskKey: string;
  leaseOwner: string;
  fenceToken: number;
  runFenceToken: number;
}

export interface QueryResult<Row> {
  rows: Row[];
  rowCount?: number | null;
}

export interface LedgerClient {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<Row>>;
  release?(): void;
}

export interface LedgerDatabase {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<Row>>;
  connect(): Promise<LedgerClient>;
}
