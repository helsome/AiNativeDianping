import type { ExecutionStrategy } from '@dianping/contracts';

import type { RunStatus, RunStatusUpdate } from '../ledger/types.js';
import type { DegradationReason } from './peak-degradation.js';

export type ModelTier = 'fast' | 'balanced' | 'reasoning' | 'deterministic';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
}

export type UsageSnapshot = TokenUsage;

export interface UsageLedgerEntry {
  turn: number;
  provider: string;
  model: string;
  cumulative: TokenUsage;
  delta: TokenUsage;
}

export interface ChatToolSpec {
  name: string;
  description?: string | undefined;
  parameters: Record<string, unknown>;
}

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export const IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

export interface ChatImage {
  readonly type: 'image';
  readonly data: string;
  readonly mimeType: ImageMimeType;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: readonly ChatImage[] | undefined }
  | {
      role: 'assistant';
      content: string;
      toolCalls?: readonly ChatToolCall[] | undefined;
    }
  | {
      role: 'tool';
      toolCallId: string;
      name: string;
      content: string;
      isError?: boolean | undefined;
    };

export interface ChatRequest {
  model: string;
  messages: readonly ChatMessage[];
  systemPrompt?: string | undefined;
  tools?: readonly ChatToolSpec[] | undefined;
  maxTokens?: number | undefined;
  temperature?: number | undefined;
  signal?: AbortSignal | undefined;
}

export type ChatStopReason = 'stop' | 'tool_use' | 'length' | 'error';

export interface ChatResponse {
  text: string;
  toolCalls: readonly ChatToolCall[];
  usage: TokenUsage;
  provider: string;
  model: string;
  stopReason: ChatStopReason;
}

export interface ChatProvider {
  readonly id: string;
  complete(request: ChatRequest): Promise<ChatResponse>;
}

export interface ModelRoute {
  provider: string;
  model: string;
}

export interface GatewayRouting {
  fast: ModelRoute;
  balanced: ModelRoute;
  reasoning: ModelRoute;
  deterministic?: ModelRoute | undefined;
}

export type GatewayErrorCode =
  | 'budget_exceeded'
  | 'budget_settlement_uncertain'
  | 'max_turns_exceeded'
  | 'max_tool_calls_exceeded'
  | 'run_failed';

export interface GatewayBudgetAccounting {
  state: 'settled' | 'uncertain';
  reservationId: string;
  actualUsd: number;
  chargedUsd?: number | undefined;
  commitOverrunUsd?: number | undefined;
  reconciliationRequired?: boolean | undefined;
  reason?: string | undefined;
}

export interface GatewayRunRequest {
  runId: string;
  userId: string;
  sceneId: string;
  strategy: ExecutionStrategy;
  modelTier: ModelTier;
  input: string;
  images?: readonly ChatImage[] | undefined;
  systemPrompt?: string | undefined;
  tools?: readonly ChatToolSpec[] | undefined;
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  maxTokens?: number | undefined;
  signal?: AbortSignal | undefined;
  estimatedCostUsd?: number | undefined;
  usageScope?: string | undefined;
  /** Use Pi Agent Core as the multi-turn ReAct loop for this run. */
  usePiAgentLoop?: boolean | undefined;
  /** Tools that must be the only tool call in their assistant turn. */
  terminalToolNames?: readonly string[] | undefined;
  /** Per-run guard so callers can scope tools per scene or agent role. */
  policyGuard?: ToolCallGuard | undefined;
  toolExecutor?: ToolExecutor | undefined;
}

export interface GatewayTerminalOutcome {
  runId: string;
  status: 'completed' | 'partial';
  text: string;
  turns: number;
  usage: TokenUsage;
  degraded: boolean;
  errorCode?: GatewayErrorCode | undefined;
  degradationReason?: DegradationReason | undefined;
  budget?: GatewayBudgetAccounting | undefined;
}

export interface GatewayRunResult {
  runId: string;
  status: 'completed';
  text: string;
  turns: number;
  usage: TokenUsage;
  degraded: boolean;
  degradationReason?: DegradationReason | undefined;
}

export interface ToolCallContext {
  runId: string;
  userId: string;
  sceneId: string;
  turn: number;
  signal?: AbortSignal | undefined;
}

export interface GuardedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolCallGuard {
  beforeToolCall(
    call: ChatToolCall,
    context: ToolCallContext,
  ): Promise<GuardedToolCall> | GuardedToolCall;
}

export interface ToolExecutionResult {
  content: string;
  isError?: boolean | undefined;
  terminate?: boolean | undefined;
}

export interface ToolExecutor {
  execute(
    call: GuardedToolCall,
    context: ToolCallContext,
  ): Promise<ToolExecutionResult> | ToolExecutionResult;
}

export interface DirectResponse {
  text: string;
  usage?: TokenUsage | undefined;
}

export interface DirectResponder {
  respond(request: GatewayRunRequest): Promise<DirectResponse> | DirectResponse;
}

export interface GatewayRunLedger {
  updateRunStatus(
    runId: string,
    status: RunStatus,
    options?: RunStatusUpdate,
  ): Promise<unknown> | unknown;
}
