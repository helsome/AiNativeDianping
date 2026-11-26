import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';

import {
  BudgetExceededError,
  UnknownBudgetReservationError,
  type BudgetAtomicStore,
  type BudgetCommitResult,
  type BudgetLimits,
  type BudgetReservation,
  type BudgetReserveInput,
  type BudgetScope,
  type BudgetSpent,
} from './budget-gate.js';

const EPSILON = 1e-9;
const GLOBAL_SUBJECT = 'global';
const DEFAULT_RESERVATION_TTL_MS = 15 * 60 * 1_000;

const accountRowSchema = z.object({
  spent_usd: z.string(),
  overrun_usd: z.string(),
});

const reservationStatusSchema = z.enum([
  'active',
  'committed',
  'released',
  'expired',
]);

const reservationRowSchema = z.object({
  user_id: z.string().min(1),
  amount_usd: z.string(),
  per_user_limit_usd: z.string(),
  global_limit_usd: z.string(),
  status: reservationStatusSchema,
  run_id: z.string().uuid().nullable(),
  settlement_actual_usd: z.string().nullable(),
  result: z.unknown().nullable(),
});

const commitResultSchema = z.object({
  userUsd: z.number().nonnegative(),
  globalUsd: z.number().nonnegative(),
  reservedUserUsd: z.number().nonnegative(),
  reservedGlobalUsd: z.number().nonnegative(),
  remainingUserUsd: z.number().nonnegative(),
  remainingGlobalUsd: z.number().nonnegative(),
  overrunUsd: z.number().nonnegative(),
  globalOverrunUsd: z.number().nonnegative(),
  reservationId: z.string().uuid(),
  actualUsd: z.number().nonnegative(),
  chargedUsd: z.number().nonnegative(),
  commitOverrunUsd: z.number().nonnegative(),
  scope: z.enum(['user', 'global']).nullable(),
  limitUsd: z.number().nonnegative(),
  spentUsdBefore: z.number().nonnegative(),
});

const reconciliationRowSchema = z.object({
  id: z.string().uuid(),
  settlement_actual_usd: z.string(),
});

type ReservationRow = z.infer<typeof reservationRowSchema>;

export class BudgetActualCostConflictError extends Error {
  readonly code = 'budget_actual_cost_conflict';

  constructor(
    readonly reservationId: string,
    readonly committedUsd: number,
    readonly observedUsd: number,
  ) {
    super(
      `Reservation ${reservationId} was committed at ${committedUsd} before observed cost reached ${observedUsd}`,
    );
    this.name = 'BudgetActualCostConflictError';
  }
}

export interface PostgresBudgetStoreOptions {
  pool: Pool;
  limits: BudgetLimits;
  reservationTtlMs?: number;
  clock?: () => Date;
  uuid?: () => string;
}

/**
 * PostgreSQL budget authority shared by every service instance. A fixed global
 * account row and one user row are locked in that order for every operation.
 * Expiration releases an abandoned hold, but an expired reservation remains
 * committable so provider cost incurred before a crash is never discarded.
 */
export class PostgresBudgetStore implements BudgetAtomicStore {
  readonly #pool: Pool;
  readonly #limits: BudgetLimits;
  readonly #reservationTtlMs: number;
  readonly #clock: () => Date;
  readonly #uuid: () => string;

  constructor(options: PostgresBudgetStoreOptions) {
    assertLimits(options.limits);
    const reservationTtlMs =
      options.reservationTtlMs ?? DEFAULT_RESERVATION_TTL_MS;
    if (!Number.isInteger(reservationTtlMs) || reservationTtlMs < 1) {
      throw new RangeError('reservationTtlMs must be a positive integer');
    }
    this.#pool = options.pool;
    this.#limits = { ...options.limits };
    this.#reservationTtlMs = reservationTtlMs;
    this.#clock = options.clock ?? (() => new Date());
    this.#uuid = options.uuid ?? randomUUID;
  }

  async initialize(): Promise<void> {
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ai_budget_accounts (
        scope varchar(16) NOT NULL CHECK (scope IN ('global', 'user')),
        subject_id text NOT NULL,
        spent_usd numeric NOT NULL DEFAULT 0 CHECK (spent_usd >= 0),
        overrun_usd numeric NOT NULL DEFAULT 0 CHECK (overrun_usd >= 0),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (scope, subject_id),
        CHECK (scope <> 'global' OR subject_id = 'global')
      );

      CREATE TABLE IF NOT EXISTS ai_budget_reservations (
        id uuid PRIMARY KEY,
        user_id text NOT NULL,
        run_id uuid REFERENCES ai_runs (id) ON DELETE SET NULL,
        amount_usd numeric NOT NULL CHECK (amount_usd >= 0),
        per_user_limit_usd numeric NOT NULL CHECK (per_user_limit_usd >= 0),
        global_limit_usd numeric NOT NULL CHECK (global_limit_usd >= 0),
        status varchar(16) NOT NULL CHECK (
          status IN ('active', 'committed', 'released', 'expired')
        ),
        expires_at timestamptz NOT NULL,
        settlement_actual_usd numeric CHECK (settlement_actual_usd >= 0),
        actual_usd numeric CHECK (actual_usd >= 0),
        charged_usd numeric CHECK (charged_usd >= 0),
        overrun_usd numeric CHECK (overrun_usd >= 0),
        result jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        settled_at timestamptz,
        CHECK (
          (status = 'committed' AND actual_usd IS NOT NULL
            AND charged_usd IS NOT NULL AND overrun_usd IS NOT NULL
            AND result IS NOT NULL AND settled_at IS NOT NULL)
          OR
          (status <> 'committed' AND actual_usd IS NULL
            AND charged_usd IS NULL AND overrun_usd IS NULL
            AND result IS NULL)
        )
      );

      ALTER TABLE ai_budget_reservations
        ADD COLUMN IF NOT EXISTS run_id uuid REFERENCES ai_runs (id) ON DELETE SET NULL;
      ALTER TABLE ai_budget_reservations
        ADD COLUMN IF NOT EXISTS settlement_actual_usd numeric
          CHECK (settlement_actual_usd >= 0);

      CREATE INDEX IF NOT EXISTS ai_budget_reservations_active_expiry_idx
        ON ai_budget_reservations (expires_at, user_id)
        WHERE status = 'active';
      CREATE INDEX IF NOT EXISTS ai_budget_reservations_user_created_idx
        ON ai_budget_reservations (user_id, created_at DESC);

      INSERT INTO ai_budget_accounts (scope, subject_id)
      VALUES ('global', 'global')
      ON CONFLICT (scope, subject_id) DO NOTHING;
    `);
  }

  async reserve(input: BudgetReserveInput): Promise<BudgetReservation> {
    assertUserId(input.userId);
    assertSpend(input.amountUsd);
    assertLimits(input.limits);
    const now = this.#clock();
    const reservation: BudgetReservation = {
      id: this.#uuid(),
      userId: input.userId,
      amountUsd: input.amountUsd,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
    };

    return this.#transaction(async (client) => {
      await ensureAccounts(client, input.userId, now);
      const accounts = await lockAccounts(client, input.userId);
      await expireReservations(client, now);
      const spent = await readSpent(
        client,
        input.userId,
        input.limits,
        accounts,
      );

      if (
        spent.userUsd + spent.reservedUserUsd + input.amountUsd >
        input.limits.perUserUsd + EPSILON
      ) {
        throw new BudgetExceededError(
          'user',
          input.userId,
          input.limits.perUserUsd,
          spent.userUsd + spent.reservedUserUsd,
          input.amountUsd,
        );
      }
      if (
        spent.globalUsd + spent.reservedGlobalUsd + input.amountUsd >
        input.limits.globalUsd + EPSILON
      ) {
        throw new BudgetExceededError(
          'global',
          input.userId,
          input.limits.globalUsd,
          spent.globalUsd + spent.reservedGlobalUsd,
          input.amountUsd,
        );
      }

      await client.query(
        `INSERT INTO ai_budget_reservations
           (id, user_id, run_id, amount_usd, per_user_limit_usd,
            global_limit_usd, status, expires_at, created_at)
         VALUES ($1::uuid, $2, $3::uuid, $4::numeric, $5::numeric,
                 $6::numeric, 'active', $7::timestamptz, $8::timestamptz)`,
        [
          reservation.id,
          reservation.userId,
          reservation.runId ?? null,
          reservation.amountUsd,
          input.limits.perUserUsd,
          input.limits.globalUsd,
          new Date(now.getTime() + this.#reservationTtlMs).toISOString(),
          now.toISOString(),
        ],
      );
      return reservation;
    });
  }

  async commit(
    reservationId: string,
    actualUsd: number,
  ): Promise<BudgetCommitResult> {
    assertSpend(actualUsd);
    if (!z.string().uuid().safeParse(reservationId).success) {
      throw new UnknownBudgetReservationError(reservationId);
    }
    const now = this.#clock();

    return this.#transaction(async (client) => {
      const initial = await findReservation(client, reservationId);
      if (initial === undefined) {
        throw new UnknownBudgetReservationError(reservationId);
      }
      await ensureAccounts(client, initial.user_id, now);
      await lockAccounts(client, initial.user_id);
      await expireReservations(client, now);
      const reservation = await lockReservation(client, reservationId);
      if (reservation === undefined) {
        throw new UnknownBudgetReservationError(reservationId);
      }
      if (reservation.status === 'committed') {
        return parseCommitResult(reservation.result, reservationId);
      }
      if (reservation.status === 'released') {
        throw new UnknownBudgetReservationError(reservationId);
      }

      const accounts = await readAccounts(client, reservation.user_id);
      const limits = {
        perUserUsd: decimal(reservation.per_user_limit_usd),
        globalUsd: decimal(reservation.global_limit_usd),
      };
      const userSpentBefore = decimal(accounts.user.spent_usd);
      const globalSpentBefore = decimal(accounts.global.spent_usd);
      const userHeadroom = Math.max(0, limits.perUserUsd - userSpentBefore);
      const globalHeadroom = Math.max(0, limits.globalUsd - globalSpentBefore);
      const chargedUsd = Math.min(actualUsd, userHeadroom, globalHeadroom);
      const commitOverrunUsd = Math.max(0, actualUsd - chargedUsd);
      const scope: BudgetScope | null =
        commitOverrunUsd === 0
          ? null
          : userHeadroom <= globalHeadroom
            ? 'user'
            : 'global';

      await client.query(
        `UPDATE ai_budget_accounts
            SET spent_usd = spent_usd + $3::numeric,
                overrun_usd = overrun_usd + $4::numeric,
                updated_at = $5::timestamptz
          WHERE (scope = 'global' AND subject_id = $1)
             OR (scope = 'user' AND subject_id = $2)`,
        [
          GLOBAL_SUBJECT,
          reservation.user_id,
          chargedUsd,
          commitOverrunUsd,
          now.toISOString(),
        ],
      );
      const updatedAccounts = await readAccounts(client, reservation.user_id);
      const spent = await readSpent(
        client,
        reservation.user_id,
        limits,
        updatedAccounts,
        reservationId,
      );
      const result: BudgetCommitResult = {
        ...spent,
        reservationId,
        actualUsd,
        chargedUsd,
        commitOverrunUsd,
        scope,
        limitUsd: scope === 'global' ? limits.globalUsd : limits.perUserUsd,
        spentUsdBefore:
          scope === 'global' ? globalSpentBefore : userSpentBefore,
      };

      await client.query(
        `UPDATE ai_budget_reservations
            SET status = 'committed',
                settlement_actual_usd = $2::numeric,
                actual_usd = $2::numeric,
                charged_usd = $3::numeric,
                overrun_usd = $4::numeric,
                result = $5::jsonb,
                settled_at = $6::timestamptz
          WHERE id = $1::uuid`,
        [
          reservationId,
          actualUsd,
          chargedUsd,
          commitOverrunUsd,
          JSON.stringify(result),
          now.toISOString(),
        ],
      );
      return result;
    });
  }

  async recordActual(reservationId: string, actualUsd: number): Promise<void> {
    assertSpend(actualUsd);
    if (!z.string().uuid().safeParse(reservationId).success) {
      throw new UnknownBudgetReservationError(reservationId);
    }
    const now = this.#clock();
    const result = await this.#pool.query(
      `UPDATE ai_budget_reservations
          SET settlement_actual_usd = GREATEST(
                COALESCE(settlement_actual_usd, 0),
                $2::numeric
              ),
              expires_at = CASE
                WHEN status = 'active' THEN $3::timestamptz
                ELSE expires_at
              END
        WHERE id = $1::uuid
          AND status IN ('active', 'expired')`,
      [
        reservationId,
        actualUsd,
        new Date(now.getTime() + this.#reservationTtlMs).toISOString(),
      ],
    );
    if (result.rowCount === 0) {
      const existing = await this.#pool.query<{
        status: string;
        actual_usd: string | null;
      }>(
        `SELECT status, actual_usd::text AS actual_usd
           FROM ai_budget_reservations
          WHERE id = $1::uuid`,
        [reservationId],
      );
      const row = existing.rows[0];
      if (row === undefined || row.status === 'released') {
        throw new UnknownBudgetReservationError(reservationId);
      }
      if (
        row.status === 'committed' &&
        row.actual_usd !== null &&
        actualUsd > decimal(row.actual_usd) + EPSILON
      ) {
        throw new BudgetActualCostConflictError(
          reservationId,
          decimal(row.actual_usd),
          actualUsd,
        );
      }
    }
  }

  async reconcile(): Promise<readonly BudgetCommitResult[]> {
    const now = this.#clock();
    const candidates = await this.#transaction(async (client) => {
      await expireReservations(client, now);
      const result = await client.query<Record<string, unknown>>(
        `SELECT reservation.id::text AS id,
                reservation.settlement_actual_usd::text AS settlement_actual_usd
           FROM ai_budget_reservations AS reservation
           LEFT JOIN ai_runs AS run ON run.id = reservation.run_id
          WHERE reservation.settlement_actual_usd IS NOT NULL
            AND (
              reservation.status = 'expired'
              OR (
                reservation.status = 'active'
                AND run.status IN ('completed', 'failed')
              )
            )
          ORDER BY reservation.created_at, reservation.id`,
      );
      return result.rows.map((row) => reconciliationRowSchema.parse(row));
    });

    const settled: BudgetCommitResult[] = [];
    for (const candidate of candidates) {
      settled.push(
        await this.commit(
          candidate.id,
          decimal(candidate.settlement_actual_usd),
        ),
      );
    }
    return settled;
  }

  async release(reservationId: string): Promise<void> {
    if (!z.string().uuid().safeParse(reservationId).success) return;
    const now = this.#clock();
    await this.#transaction(async (client) => {
      const initial = await findReservation(client, reservationId);
      if (initial === undefined) return;
      await ensureAccounts(client, initial.user_id, now);
      await lockAccounts(client, initial.user_id);
      await expireReservations(client, now);
      const reservation = await lockReservation(client, reservationId);
      if (reservation?.status !== 'active') return;
      await client.query(
        `UPDATE ai_budget_reservations
            SET status = 'released', settled_at = $2::timestamptz
          WHERE id = $1::uuid`,
        [reservationId, now.toISOString()],
      );
    });
  }

  async getSpent(userId: string): Promise<BudgetSpent> {
    assertUserId(userId);
    const now = this.#clock();
    return this.#transaction(async (client) => {
      await ensureAccounts(client, userId, now);
      const accounts = await lockAccounts(client, userId);
      await expireReservations(client, now);
      return readSpent(client, userId, this.#limits, accounts);
    });
  }

  async #transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

interface LockedAccounts {
  global: z.infer<typeof accountRowSchema>;
  user: z.infer<typeof accountRowSchema>;
}

async function ensureAccounts(
  client: PoolClient,
  userId: string,
  now: Date,
): Promise<void> {
  await client.query(
    `INSERT INTO ai_budget_accounts (scope, subject_id, updated_at)
     VALUES ('global', $1, $3::timestamptz),
            ('user', $2, $3::timestamptz)
     ON CONFLICT (scope, subject_id) DO NOTHING`,
    [GLOBAL_SUBJECT, userId, now.toISOString()],
  );
}

async function lockAccounts(
  client: PoolClient,
  userId: string,
): Promise<LockedAccounts> {
  const global = await selectAccount(client, 'global', GLOBAL_SUBJECT, true);
  const user = await selectAccount(client, 'user', userId, true);
  return { global, user };
}

async function readAccounts(
  client: PoolClient,
  userId: string,
): Promise<LockedAccounts> {
  const global = await selectAccount(client, 'global', GLOBAL_SUBJECT, false);
  const user = await selectAccount(client, 'user', userId, false);
  return { global, user };
}

async function selectAccount(
  client: PoolClient,
  scope: 'global' | 'user',
  subjectId: string,
  forUpdate: boolean,
): Promise<z.infer<typeof accountRowSchema>> {
  const result = await client.query<Record<string, unknown>>(
    `SELECT spent_usd::text AS spent_usd,
            overrun_usd::text AS overrun_usd
       FROM ai_budget_accounts
      WHERE scope = $1 AND subject_id = $2
      ${forUpdate ? 'FOR UPDATE' : ''}`,
    [scope, subjectId],
  );
  const parsed = accountRowSchema.safeParse(result.rows[0]);
  if (!parsed.success) {
    throw new Error(`Invalid ai_budget_accounts row for ${scope}:${subjectId}`);
  }
  return parsed.data;
}

async function expireReservations(
  client: PoolClient,
  now: Date,
): Promise<void> {
  const at = now.toISOString();
  await client.query(
    `UPDATE ai_budget_reservations AS reservation
        SET status = 'expired', settled_at = $1::timestamptz
      WHERE reservation.status = 'active'
        AND reservation.expires_at <= $1::timestamptz
        AND (
          reservation.run_id IS NULL
          OR EXISTS (
            SELECT 1
              FROM ai_runs AS run
             WHERE run.id = reservation.run_id
               AND run.status IN ('completed', 'failed', 'cancelled')
          )
        )`,
    [at],
  );
  await client.query(
    `UPDATE ai_budget_reservations AS reservation
        SET status = 'expired', settled_at = $1::timestamptz
       FROM ai_runs AS run
      WHERE reservation.status = 'active'
        AND reservation.expires_at <= $1::timestamptz
        AND reservation.run_id = run.id
        AND run.status IN (
          'queued', 'running', 'awaiting_confirmation',
          'awaiting_reauthentication'
        )
        AND pg_try_advisory_xact_lock(
          hashtextextended('ai_run:' || run.id::text, 0)
        )`,
    [at],
  );
}

async function findReservation(
  client: PoolClient,
  reservationId: string,
): Promise<ReservationRow | undefined> {
  const result = await client.query<Record<string, unknown>>(
    `${reservationSelectSql()} WHERE id = $1::uuid`,
    [reservationId],
  );
  return parseReservation(result.rows[0], reservationId);
}

async function lockReservation(
  client: PoolClient,
  reservationId: string,
): Promise<ReservationRow | undefined> {
  const result = await client.query<Record<string, unknown>>(
    `${reservationSelectSql()} WHERE id = $1::uuid FOR UPDATE`,
    [reservationId],
  );
  return parseReservation(result.rows[0], reservationId);
}

function reservationSelectSql(): string {
  return `SELECT user_id,
                 amount_usd::text AS amount_usd,
                 per_user_limit_usd::text AS per_user_limit_usd,
                 global_limit_usd::text AS global_limit_usd,
                 status,
                 run_id::text AS run_id,
                 settlement_actual_usd::text AS settlement_actual_usd,
                 result
            FROM ai_budget_reservations`;
}

function parseReservation(
  row: unknown,
  reservationId: string,
): ReservationRow | undefined {
  if (row === undefined) return undefined;
  const parsed = reservationRowSchema.safeParse(row);
  if (!parsed.success) {
    throw new Error(`Invalid ai_budget_reservations row ${reservationId}`);
  }
  return parsed.data;
}

async function readSpent(
  client: PoolClient,
  userId: string,
  limits: BudgetLimits,
  accounts: LockedAccounts,
  excludeReservationId?: string,
): Promise<BudgetSpent> {
  const result = await client.query<Record<string, unknown>>(
    `SELECT
       COALESCE(SUM(amount_usd) FILTER (WHERE user_id = $1), 0)::text
         AS reserved_user_usd,
       COALESCE(SUM(amount_usd), 0)::text AS reserved_global_usd
     FROM ai_budget_reservations
     WHERE status = 'active'
       AND ($2::uuid IS NULL OR id <> $2::uuid)`,
    [userId, excludeReservationId ?? null],
  );
  const reserved = z
    .object({
      reserved_user_usd: z.string(),
      reserved_global_usd: z.string(),
    })
    .parse(result.rows[0]);
  const userUsd = decimal(accounts.user.spent_usd);
  const globalUsd = decimal(accounts.global.spent_usd);
  const reservedUserUsd = decimal(reserved.reserved_user_usd);
  const reservedGlobalUsd = decimal(reserved.reserved_global_usd);
  return {
    userUsd,
    globalUsd,
    reservedUserUsd,
    reservedGlobalUsd,
    remainingUserUsd: Math.max(
      0,
      limits.perUserUsd - userUsd - reservedUserUsd,
    ),
    remainingGlobalUsd: Math.max(
      0,
      limits.globalUsd - globalUsd - reservedGlobalUsd,
    ),
    overrunUsd: decimal(accounts.user.overrun_usd),
    globalOverrunUsd: decimal(accounts.global.overrun_usd),
  };
}

function parseCommitResult(
  result: unknown,
  reservationId: string,
): BudgetCommitResult {
  const parsed = commitResultSchema.safeParse(result);
  if (!parsed.success) {
    throw new Error(`Invalid persisted budget result ${reservationId}`);
  }
  return parsed.data;
}

function decimal(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid non-negative budget decimal: ${value}`);
  }
  return parsed;
}

function assertLimits(limits: BudgetLimits): void {
  assertNonNegativeFinite('perUserUsd', limits.perUserUsd);
  assertNonNegativeFinite('globalUsd', limits.globalUsd);
}

function assertSpend(value: number): void {
  assertNonNegativeFinite('spend', value);
}

function assertNonNegativeFinite(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`Budget ${name} must be a non-negative finite number`);
  }
}

function assertUserId(userId: string): void {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw new RangeError('Budget userId must be a non-empty string');
  }
}
