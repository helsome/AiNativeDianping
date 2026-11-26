import { describe, expect, it } from 'vitest';

import { DurableRunLedger } from '../../src/ledger/index.js';
import type {
  LedgerClient,
  LedgerDatabase,
  QueryResult,
} from '../../src/ledger/types.js';

interface RunRowStore {
  row: Record<string, unknown>;
}

class SingleConnectionDatabase implements LedgerDatabase {
  private checkedOut = false;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly store: RunRowStore) {}

  async query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<Row>> {
    await this.acquire();
    try {
      return this.execute<Row>(text, values);
    } finally {
      this.release();
    }
  }

  async connect(): Promise<LedgerClient> {
    await this.acquire();
    let released = false;
    return {
      query: <Row = Record<string, unknown>>(
        text: string,
        values?: readonly unknown[],
      ) => Promise.resolve(this.execute<Row>(text, values)),
      release: () => {
        if (released) return;
        released = true;
        this.release();
      },
    };
  }

  private async acquire(): Promise<void> {
    if (!this.checkedOut) {
      this.checkedOut = true;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next === undefined) {
      this.checkedOut = false;
      return;
    }
    next();
  }

  private execute<Row>(
    text: string,
    values?: readonly unknown[],
  ): QueryResult<Row> {
    if (text.includes('pg_try_advisory_lock')) {
      return { rows: [{ claimed: true } as Row], rowCount: 1 };
    }
    if (text.includes('pg_advisory_unlock')) {
      return { rows: [{ unlocked: true } as Row], rowCount: 1 };
    }
    if (text.includes('SET execution_owner = $2')) {
      this.store.row = {
        ...this.store.row,
        execution_owner: values?.[1],
        execution_fence: Number(this.store.row['execution_fence']) + 1,
      };
      return { rows: [this.store.row as Row], rowCount: 1 };
    }
    if (text.includes('SET execution_owner = NULL')) {
      this.store.row = { ...this.store.row, execution_owner: null };
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('FROM ai_runs')) {
      return { rows: [this.store.row as Row], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }
}

describe('DurableRunLedger claim connection isolation', () => {
  it('keeps normal reads moving while the claim database is saturated', async () => {
    const runId = '00000000-0000-4000-8000-000000000007';
    const timestamp = new Date('2026-11-24T00:00:00.000Z');
    const store: RunRowStore = {
      row: {
        id: runId,
        user_scope_hash: 'a'.repeat(64),
        scene_id: 'test.claim_pool_isolation',
        strategy: 'fast_tool_route',
        status: 'queued',
        request: {},
        output: null,
        error_code: null,
        error_message: null,
        execution_owner: null,
        execution_fence: 0,
        created_at: timestamp,
        updated_at: timestamp,
        completed_at: null,
      },
    };
    const normalDatabase = new SingleConnectionDatabase(store);
    const claimDatabase = new SingleConnectionDatabase(store);
    const ledger = new DurableRunLedger(normalDatabase, { claimDatabase });
    const claim = await ledger.claimRun(runId, { owner: 'worker-1' });
    const normalRead = ledger.getRun(runId);
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      const result = await Promise.race([
        normalRead,
        new Promise<'blocked'>((resolve) => {
          timeout = setTimeout(() => resolve('blocked'), 100);
        }),
      ]);
      if (timeout !== undefined) clearTimeout(timeout);

      expect(result).toMatchObject({ id: runId, executionOwner: 'worker-1' });
    } finally {
      await ledger.releaseRunClaim(claim);
      await normalRead.catch(() => undefined);
    }
  });
});
