import type { TokenUsage, UsageLedgerEntry, UsageSnapshot } from './types.js';

const EPSILON = 1e-9;

export const ZERO_USAGE: Readonly<TokenUsage> = Object.freeze({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  costUsd: 0,
});

const USAGE_FIELDS = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'costUsd',
] as const;

export interface UsageSnapshotSink {
  append(entry: UsageLedgerEntry): Promise<void> | void;
}

export interface UsageLedgerOptions {
  sink?: UsageSnapshotSink | undefined;
  onSinkError?: ((error: unknown) => void) | undefined;
}

export class UsageLedgerValidationError extends Error {
  readonly code = 'usage_ledger_validation';
  readonly field: keyof TokenUsage;

  constructor(field: keyof TokenUsage, message: string) {
    super(message);
    this.name = 'UsageLedgerValidationError';
    this.field = field;
  }
}

export class UsageRegressionError extends Error {
  readonly code = 'usage_regression';
  readonly field: keyof TokenUsage;
  readonly previous: number;
  readonly next: number;

  constructor(field: keyof TokenUsage, previous: number, next: number) {
    super(
      `Cumulative usage for ${field} regressed from ${previous} to ${next}`,
    );
    this.name = 'UsageRegressionError';
    this.field = field;
    this.previous = previous;
    this.next = next;
  }
}

export class UsageLedger {
  private readonly entries: UsageLedgerEntry[] = [];
  private readonly sink: UsageSnapshotSink | undefined;
  private readonly onSinkError: ((error: unknown) => void) | undefined;
  private readonly pendingSinkWrites = new Set<Promise<void>>();
  private last: TokenUsage = cloneUsage(ZERO_USAGE);
  private totals: TokenUsage = cloneUsage(ZERO_USAGE);

  constructor(options: UsageLedgerOptions = {}) {
    this.sink = options.sink;
    this.onSinkError = options.onSinkError;
  }

  onTurnUsage(
    cumulative: UsageSnapshot,
    meta: { provider?: string | undefined; model?: string | undefined } = {},
  ): UsageLedgerEntry {
    assertUsage(cumulative);
    for (const field of USAGE_FIELDS) {
      if (cumulative[field] < this.last[field] - EPSILON) {
        throw new UsageRegressionError(
          field,
          this.last[field],
          cumulative[field],
        );
      }
    }

    const delta = subtractUsage(cumulative, this.last);
    const entry: UsageLedgerEntry = {
      turn: this.entries.length + 1,
      provider: meta.provider ?? 'unknown',
      model: meta.model ?? 'unknown',
      cumulative: cloneUsage(cumulative),
      delta,
    };
    this.entries.push(entry);
    this.last = cloneUsage(cumulative);
    this.totals = addUsage(this.totals, delta);
    this.appendToSink(entry);
    return cloneEntry(entry);
  }

  getEntries(): readonly UsageLedgerEntry[] {
    return this.entries.map(cloneEntry);
  }

  getTotals(): TokenUsage {
    return cloneUsage(this.totals);
  }

  getLastSnapshot(): TokenUsage {
    return cloneUsage(this.last);
  }

  /**
   * Waits for every fire-and-forget sink append to settle. Sink failures are
   * routed to `onSinkError` and never make `flush` reject.
   */
  async flush(): Promise<void> {
    while (this.pendingSinkWrites.size > 0) {
      await Promise.all(this.pendingSinkWrites);
    }
  }

  private appendToSink(entry: UsageLedgerEntry): void {
    if (!this.sink) return;
    try {
      const result = this.sink.append(cloneEntry(entry));
      if (result instanceof Promise) {
        const tracked = result.then(
          () => undefined,
          (error: unknown) => {
            this.onSinkError?.(error);
          },
        );
        this.pendingSinkWrites.add(tracked);
        void tracked.finally(() => {
          this.pendingSinkWrites.delete(tracked);
        });
      }
    } catch (error) {
      this.onSinkError?.(error);
    }
  }
}

function assertUsage(usage: TokenUsage): void {
  for (const field of USAGE_FIELDS) {
    const value = usage[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new UsageLedgerValidationError(
        field,
        `Usage field ${field} must be a finite number`,
      );
    }
    if (value < 0) {
      throw new UsageLedgerValidationError(
        field,
        `Usage field ${field} must be non-negative`,
      );
    }
  }
}

function subtractUsage(current: TokenUsage, previous: TokenUsage): TokenUsage {
  return {
    inputTokens: current.inputTokens - previous.inputTokens,
    outputTokens: current.outputTokens - previous.outputTokens,
    cacheReadTokens: current.cacheReadTokens - previous.cacheReadTokens,
    costUsd: current.costUsd - previous.costUsd,
  };
}

export function addUsage(left: TokenUsage, right: TokenUsage): TokenUsage {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    costUsd: left.costUsd + right.costUsd,
  };
}

export function cloneUsage(usage: TokenUsage): TokenUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    costUsd: usage.costUsd,
  };
}

function cloneEntry(entry: UsageLedgerEntry): UsageLedgerEntry {
  return {
    turn: entry.turn,
    provider: entry.provider,
    model: entry.model,
    cumulative: cloneUsage(entry.cumulative),
    delta: cloneUsage(entry.delta),
  };
}
