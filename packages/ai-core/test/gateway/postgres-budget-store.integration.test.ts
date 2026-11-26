import { randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  BudgetActualCostConflictError,
  BudgetExceededError,
  PostgresBudgetStore,
} from '../../src/gateway/index.js';

const databaseUrl = process.env.AI_LEDGER_DATABASE_URL;
const describeIf = databaseUrl === undefined ? describe.skip : describe;
const suitePrefix = `budget-test-${randomUUID()}`;

describeIf('PostgresBudgetStore against real Postgres', () => {
  let firstPool!: Pool;
  let secondPool!: Pool;
  let sequence = 0;

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      throw new Error('AI_LEDGER_DATABASE_URL is required');
    }
    firstPool = new Pool({ connectionString: databaseUrl, max: 4 });
    secondPool = new Pool({ connectionString: databaseUrl, max: 4 });
    await new PostgresBudgetStore({
      pool: firstPool,
      limits: { perUserUsd: 1, globalUsd: 1 },
    }).initialize();
  });

  afterEach(async () => {
    await cleanSuiteRows();
  });

  afterAll(async () => {
    if (firstPool === undefined) return;
    await cleanSuiteRows();
    await Promise.all([firstPool.end(), secondPool.end()]);
  });

  it('allows only one cross-instance reserve at the per-user hard cap', async () => {
    const userId = nextUserId();
    const globalSpent = await currentGlobalSpent();
    const limits = { perUserUsd: 1, globalUsd: globalSpent + 10 };
    const first = new PostgresBudgetStore({ pool: firstPool, limits });
    const second = new PostgresBudgetStore({ pool: secondPool, limits });

    const results = await Promise.allSettled([
      first.reserve({ userId, amountUsd: 0.6, limits }),
      second.reserve({ userId, amountUsd: 0.6, limits }),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected?.reason).toBeInstanceOf(BudgetExceededError);
    if (!(rejected?.reason instanceof BudgetExceededError)) {
      throw new Error('expected a per-user budget rejection');
    }
    expect(rejected.reason.scope).toBe('user');
  });

  it('serializes the global cap across different users and instances', async () => {
    const globalSpent = await currentGlobalSpent();
    const limits = { perUserUsd: 10, globalUsd: globalSpent + 1 };
    const first = new PostgresBudgetStore({ pool: firstPool, limits });
    const second = new PostgresBudgetStore({ pool: secondPool, limits });

    const results = await Promise.allSettled([
      first.reserve({ userId: nextUserId(), amountUsd: 0.6, limits }),
      second.reserve({ userId: nextUserId(), amountUsd: 0.6, limits }),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected?.reason).toBeInstanceOf(BudgetExceededError);
    if (!(rejected?.reason instanceof BudgetExceededError)) {
      throw new Error('expected a global budget rejection');
    }
    expect(rejected.reason.scope).toBe('global');
  });

  it('persists settlement results and returns them idempotently after restart', async () => {
    const userId = nextUserId();
    const globalSpent = await currentGlobalSpent();
    const limits = { perUserUsd: 1, globalUsd: globalSpent + 1 };
    const beforeRestart = new PostgresBudgetStore({ pool: firstPool, limits });
    const afterRestart = new PostgresBudgetStore({ pool: secondPool, limits });

    const reservation = await beforeRestart.reserve({
      userId,
      amountUsd: 0.4,
      limits,
    });
    const committed = await beforeRestart.commit(reservation.id, 0.5);
    const retried = await afterRestart.commit(reservation.id, 0.9);

    expect(retried).toEqual(committed);
    await expect(afterRestart.getSpent(userId)).resolves.toMatchObject({
      userUsd: 0.5,
      reservedUserUsd: 0,
      overrunUsd: 0,
    });
    const persisted = await firstPool.query<{
      charged_usd: string;
      overrun_usd: string;
      result: unknown;
    }>(
      `SELECT charged_usd::text, overrun_usd::text, result
         FROM ai_budget_reservations
        WHERE id = $1::uuid`,
      [reservation.id],
    );
    expect(Number(persisted.rows[0]?.charged_usd)).toBeCloseTo(0.5, 10);
    expect(Number(persisted.rows[0]?.overrun_usd)).toBe(0);
    expect(persisted.rows[0]?.result).toEqual(committed);
  });

  it('makes release idempotent and visible to another instance', async () => {
    const userId = nextUserId();
    const globalSpent = await currentGlobalSpent();
    const limits = { perUserUsd: 1, globalUsd: globalSpent + 1 };
    const first = new PostgresBudgetStore({ pool: firstPool, limits });
    const second = new PostgresBudgetStore({ pool: secondPool, limits });
    const reservation = await first.reserve({
      userId,
      amountUsd: 0.8,
      limits,
    });

    await expect(second.getSpent(userId)).resolves.toMatchObject({
      userUsd: 0,
      reservedUserUsd: 0.8,
    });

    await Promise.all([
      first.release(reservation.id),
      second.release(reservation.id),
    ]);

    await expect(second.getSpent(userId)).resolves.toMatchObject({
      userUsd: 0,
      reservedUserUsd: 0,
      reservedGlobalUsd: 0,
    });
  });

  it('expires abandoned holds but still settles a late provider charge safely', async () => {
    let now = new Date('2026-11-23T00:00:00.000Z');
    const clock = () => now;
    const userId = nextUserId();
    const globalSpent = await currentGlobalSpent();
    const limits = { perUserUsd: 1, globalUsd: globalSpent + 1 };
    const first = new PostgresBudgetStore({
      pool: firstPool,
      limits,
      reservationTtlMs: 1_000,
      clock,
    });
    const second = new PostgresBudgetStore({
      pool: secondPool,
      limits,
      reservationTtlMs: 1_000,
      clock,
    });
    const expired = await first.reserve({ userId, amountUsd: 0.8, limits });

    now = new Date('2026-11-23T00:00:01.001Z');
    const active = await second.reserve({ userId, amountUsd: 0.8, limits });
    await expect(first.getSpent(userId)).resolves.toMatchObject({
      reservedUserUsd: 0.8,
    });

    const late = await first.commit(expired.id, 0.8);
    expect(late.chargedUsd).toBeCloseTo(0.8, 10);
    const final = await second.commit(active.id, 0.8);
    expect(final.chargedUsd).toBeCloseTo(0.2, 10);
    expect(final.commitOverrunUsd).toBeCloseTo(0.6, 10);
    const spent = await first.getSpent(userId);
    expect(spent.userUsd).toBeCloseTo(1, 10);
    expect(spent.reservedUserUsd).toBe(0);
    expect(spent.overrunUsd).toBeCloseTo(0.6, 10);
    const persisted = await firstPool.query<{
      charged_usd: string;
      overrun_usd: string;
      result: unknown;
    }>(
      `SELECT charged_usd::text, overrun_usd::text, result
         FROM ai_budget_reservations
        WHERE id = $1::uuid`,
      [active.id],
    );
    expect(Number(persisted.rows[0]?.charged_usd)).toBeCloseTo(0.2, 10);
    expect(Number(persisted.rows[0]?.overrun_usd)).toBeCloseTo(0.6, 10);
    expect(persisted.rows[0]?.result).toEqual(final);
  });

  it('does not expire or settle a reservation while another instance still owns the run', async () => {
    let now = new Date('2026-11-23T00:00:00.000Z');
    const clock = () => now;
    const userId = nextUserId();
    const runId = randomUUID();
    const globalSpent = await currentGlobalSpent();
    const limits = { perUserUsd: 1, globalUsd: globalSpent + 1 };
    await firstPool.query(
      `INSERT INTO ai_runs
         (id, user_scope_hash, scene_id, strategy, status, request)
       VALUES ($1::uuid, $2, $3, 'grounded_agent_loop', 'running', '{}'::jsonb)`,
      [runId, 'a'.repeat(64), `${suitePrefix}.live-run`],
    );
    const lockClient = await firstPool.connect();
    try {
      await lockClient.query(
        `SELECT pg_advisory_lock(hashtextextended($1, 0))`,
        [`ai_run:${runId}`],
      );
      const store = new PostgresBudgetStore({
        pool: secondPool,
        limits,
        reservationTtlMs: 100,
        clock,
      });
      const reservation = await store.reserve({
        userId,
        runId,
        amountUsd: 0.2,
        limits,
      });
      await store.recordActual(reservation.id, 0.3);
      now = new Date('2026-11-23T00:00:00.200Z');

      await expect(store.reconcile()).resolves.toEqual([]);
      const active = await secondPool.query<{ status: string }>(
        `SELECT status FROM ai_budget_reservations WHERE id = $1::uuid`,
        [reservation.id],
      );
      expect(active.rows[0]?.status).toBe('active');

      await lockClient.query(
        `SELECT pg_advisory_unlock(hashtextextended($1, 0))`,
        [`ai_run:${runId}`],
      );
      await expect(store.reconcile()).resolves.toHaveLength(1);
    } finally {
      lockClient.release();
      await firstPool.query('DELETE FROM ai_runs WHERE id = $1::uuid', [runId]);
    }
  });

  it('rejects a higher actual cost observed after the reservation was committed', async () => {
    const userId = nextUserId();
    const globalSpent = await currentGlobalSpent();
    const limits = { perUserUsd: 1, globalUsd: globalSpent + 1 };
    const store = new PostgresBudgetStore({ pool: firstPool, limits });
    const reservation = await store.reserve({
      userId,
      amountUsd: 0.1,
      limits,
    });
    await store.commit(reservation.id, 0.1);

    await expect(
      store.recordActual(reservation.id, 0.2),
    ).rejects.toBeInstanceOf(BudgetActualCostConflictError);
  });

  it('reconciles the latest durable provider cost after a process restart', async () => {
    let now = new Date('2026-11-23T01:00:00.000Z');
    const clock = () => now;
    const userId = nextUserId();
    const globalSpent = await currentGlobalSpent();
    const limits = { perUserUsd: 1, globalUsd: globalSpent + 1 };
    const beforeCrash = new PostgresBudgetStore({
      pool: firstPool,
      limits,
      reservationTtlMs: 1_000,
      clock,
    });
    const afterRestart = new PostgresBudgetStore({
      pool: secondPool,
      limits,
      reservationTtlMs: 1_000,
      clock,
    });
    const reservation = await beforeCrash.reserve({
      userId,
      amountUsd: 0.4,
      limits,
    });
    await beforeCrash.recordActual(reservation.id, 0.55);
    await beforeCrash.recordActual(reservation.id, 0.3);

    now = new Date('2026-11-23T01:00:01.001Z');
    const reconciled = await afterRestart.reconcile();

    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]).toMatchObject({
      reservationId: reservation.id,
      actualUsd: 0.55,
      chargedUsd: 0.55,
    });
    await expect(afterRestart.reconcile()).resolves.toEqual([]);
    await expect(afterRestart.getSpent(userId)).resolves.toMatchObject({
      userUsd: 0.55,
      reservedUserUsd: 0,
    });
  });

  function nextUserId(): string {
    sequence += 1;
    return `${suitePrefix}-${sequence}`;
  }

  async function currentGlobalSpent(): Promise<number> {
    const result = await firstPool.query<{ spent_usd: string }>(
      `SELECT spent_usd::text
         FROM ai_budget_accounts
        WHERE scope = 'global' AND subject_id = 'global'`,
    );
    return Number(result.rows[0]?.spent_usd ?? 0);
  }

  async function cleanSuiteRows(): Promise<void> {
    const client = await firstPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT subject_id
           FROM ai_budget_accounts
          WHERE scope = 'global' AND subject_id = 'global'
          FOR UPDATE`,
      );
      const totals = await client.query<{
        charged_usd: string;
        overrun_usd: string;
      }>(
        `SELECT COALESCE(SUM(charged_usd), 0)::text AS charged_usd,
                COALESCE(SUM(overrun_usd), 0)::text AS overrun_usd
           FROM ai_budget_reservations
          WHERE user_id LIKE $1 AND status = 'committed'`,
        [`${suitePrefix}%`],
      );
      await client.query(
        `UPDATE ai_budget_accounts
            SET spent_usd = GREATEST(0, spent_usd - $1::numeric),
                overrun_usd = GREATEST(0, overrun_usd - $2::numeric),
                updated_at = now()
          WHERE scope = 'global' AND subject_id = 'global'`,
        [
          totals.rows[0]?.charged_usd ?? '0',
          totals.rows[0]?.overrun_usd ?? '0',
        ],
      );
      await client.query(
        `DELETE FROM ai_budget_reservations WHERE user_id LIKE $1`,
        [`${suitePrefix}%`],
      );
      await client.query(
        `DELETE FROM ai_budget_accounts
          WHERE scope = 'user' AND subject_id LIKE $1`,
        [`${suitePrefix}%`],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
});
