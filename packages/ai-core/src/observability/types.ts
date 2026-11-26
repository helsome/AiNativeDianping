import type { ExecutionStrategy } from '@dianping/contracts';

import type { TokenUsage } from '../gateway/types.js';

export type TraceEvent =
  | {
      type: 'run.started';
      runId: string;
      sceneId: string;
      strategy: ExecutionStrategy;
      modelTier: string;
      occurredAt: string;
    }
  | {
      type: 'turn.completed';
      runId: string;
      turn: number;
      provider: string;
      model: string;
      usage: TokenUsage;
      durationMs: number;
      degraded: boolean;
      occurredAt: string;
    }
  | {
      type: 'tool.completed';
      runId: string;
      toolName: string;
      durationMs: number;
      ok: boolean;
      occurredAt: string;
    }
  | {
      type: 'proposal.created';
      runId: string;
      proposalId: string;
      toolName: string;
      riskLevel: 'reversible_write' | 'financial_write';
      occurredAt: string;
    }
  | {
      type: 'run.completed';
      runId: string;
      status: 'completed' | 'partial';
      turns: number;
      degraded: boolean;
      errorCode?: string | undefined;
      occurredAt: string;
    };

export interface TraceExporter {
  export(event: TraceEvent): Promise<void> | void;
  flush?(): Promise<void>;
  shutdown?(): Promise<void>;
}
