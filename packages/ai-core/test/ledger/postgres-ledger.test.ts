import type { Pool } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const poolState = vi.hoisted(() => ({
  instances: [] as Array<{
    config: Record<string, unknown>;
    query: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('pg', () => ({
  Pool: class MockPool {
    readonly query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    readonly end = vi.fn().mockResolvedValue(undefined);

    constructor(readonly config: Record<string, unknown>) {
      poolState.instances.push(this);
    }
  },
}));

import { createPostgresLedger } from '../../src/ledger/index.js';

function injectedPool(): Pool {
  return {
    query: vi.fn().mockResolvedValue({ rows: [], rowCount: 1 }),
    end: vi.fn().mockResolvedValue(undefined),
  } as unknown as Pool;
}

describe('createPostgresLedger pool lifecycle', () => {
  beforeEach(() => {
    poolState.instances.length = 0;
  });

  it('creates, health-checks, and closes separate bounded production pools', async () => {
    const handle = createPostgresLedger({
      connectionString: 'postgresql://ledger.test/database',
    });

    expect(poolState.instances).toHaveLength(2);
    expect(poolState.instances.map((instance) => instance.config)).toEqual([
      expect.objectContaining({ max: 10 }),
      expect.objectContaining({ max: 10 }),
    ]);

    await handle.checkHealth();
    expect(poolState.instances[0]?.query).toHaveBeenCalledWith('SELECT 1');
    expect(poolState.instances[1]?.query).toHaveBeenCalledWith('SELECT 1');

    await handle.close();
    expect(poolState.instances[0]?.end).toHaveBeenCalledOnce();
    expect(poolState.instances[1]?.end).toHaveBeenCalledOnce();
  });

  it('rejects an explicitly shared claim pool', () => {
    const pool = injectedPool();
    expect(() =>
      createPostgresLedger({
        connectionString: 'postgresql://unused/database',
        pool,
        claimPool: pool,
      }),
    ).toThrow('claimPool must be independent');
  });

  it('keeps advisory locks independent when the ordinary pool is injected', async () => {
    const pool = injectedPool();
    const sharedHandle = createPostgresLedger({
      connectionString: 'postgresql://unused/database',
      pool,
    });

    expect(poolState.instances).toHaveLength(1);
    await sharedHandle.checkHealth();
    expect(pool.query).toHaveBeenCalledOnce();
    expect(poolState.instances[0]?.query).toHaveBeenCalledOnce();
    await sharedHandle.close();
    expect(pool.end).not.toHaveBeenCalled();
    expect(poolState.instances[0]?.end).toHaveBeenCalledOnce();

    const claimPool = injectedPool();
    const splitHandle = createPostgresLedger({
      connectionString: 'postgresql://unused/database',
      pool,
      claimPool,
    });

    await splitHandle.checkHealth();
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(claimPool.query).toHaveBeenCalledOnce();
    await splitHandle.close();
    expect(pool.end).not.toHaveBeenCalled();
    expect(claimPool.end).not.toHaveBeenCalled();
  });
});
