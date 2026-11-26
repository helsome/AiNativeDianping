import { describe, expect, it } from 'vitest';

import {
  UsageLedger,
  UsageLedgerValidationError,
  UsageRegressionError,
} from '../../src/gateway/usage-ledger.js';
import type { UsageLedgerEntry } from '../../src/gateway/types.js';

describe('UsageLedger', () => {
  it('records cumulative snapshots as deltas so 100 -> 200 -> 300 totals 300', () => {
    const ledger = new UsageLedger();

    ledger.onTurnUsage(
      { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, costUsd: 0.1 },
      { provider: 'pi-ai', model: 'test-model' },
    );
    ledger.onTurnUsage(
      { inputTokens: 200, outputTokens: 20, cacheReadTokens: 5, costUsd: 0.2 },
      { provider: 'pi-ai', model: 'test-model' },
    );
    ledger.onTurnUsage(
      { inputTokens: 300, outputTokens: 30, cacheReadTokens: 10, costUsd: 0.3 },
      { provider: 'pi-ai', model: 'test-model' },
    );

    expect(ledger.getEntries().map((entry) => entry.delta.inputTokens)).toEqual(
      [100, 100, 100],
    );
    expect(ledger.getTotals()).toMatchObject({
      inputTokens: 300,
      outputTokens: 30,
      cacheReadTokens: 10,
    });
    expect(ledger.getTotals().costUsd).toBeCloseTo(0.3, 10);
    expect(ledger.getLastSnapshot().inputTokens).toBe(300);
  });

  it('rejects a cumulative snapshot that regresses and keeps the prior state', () => {
    const ledger = new UsageLedger();
    ledger.onTurnUsage({
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 0,
      costUsd: 0.1,
    });

    expect(() =>
      ledger.onTurnUsage({
        inputTokens: 99,
        outputTokens: 10,
        cacheReadTokens: 0,
        costUsd: 0.1,
      }),
    ).toThrow(UsageRegressionError);

    expect(ledger.getEntries()).toHaveLength(1);
    expect(ledger.getTotals().inputTokens).toBe(100);
  });

  it('rejects negative or non-finite usage values', () => {
    const ledger = new UsageLedger();
    expect(() =>
      ledger.onTurnUsage({
        inputTokens: -1,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
      }),
    ).toThrow(UsageLedgerValidationError);
    expect(() =>
      ledger.onTurnUsage({
        inputTokens: Number.NaN,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
      }),
    ).toThrow(UsageLedgerValidationError);
  });

  it('forwards cumulative snapshots to the sink exactly once per turn', () => {
    const seen: UsageLedgerEntry[] = [];
    const ledger = new UsageLedger({
      sink: {
        append: (entry) => {
          seen.push(entry);
        },
      },
    });

    ledger.onTurnUsage({
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 0,
      costUsd: 0.1,
    });
    ledger.onTurnUsage({
      inputTokens: 200,
      outputTokens: 20,
      cacheReadTokens: 5,
      costUsd: 0.2,
    });

    expect(seen).toHaveLength(2);
    expect(seen[0]?.cumulative.inputTokens).toBe(100);
    expect(seen[1]?.cumulative.inputTokens).toBe(200);
    expect(seen[1]?.delta.inputTokens).toBe(100);
  });

  it('drains pending async sink writes on flush', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let appended = 0;
    const ledger = new UsageLedger({
      sink: {
        append: async () => {
          await gate;
          appended += 1;
        },
      },
    });

    ledger.onTurnUsage({
      inputTokens: 10,
      outputTokens: 1,
      cacheReadTokens: 0,
      costUsd: 0.01,
    });

    const flushing = ledger.flush();
    await Promise.resolve();
    expect(appended).toBe(0);

    release();
    await flushing;
    expect(appended).toBe(1);
  });

  it('does not fail accounting when the sink rejects', async () => {
    const errors: unknown[] = [];
    const ledger = new UsageLedger({
      sink: {
        append: async () => {
          throw new Error('ledger down');
        },
      },
      onSinkError: (error) => {
        errors.push(error);
      },
    });

    ledger.onTurnUsage({
      inputTokens: 10,
      outputTokens: 1,
      cacheReadTokens: 0,
      costUsd: 0.01,
    });
    await ledger.flush();

    expect(ledger.getTotals().inputTokens).toBe(10);
    expect(errors).toHaveLength(1);
  });
});
