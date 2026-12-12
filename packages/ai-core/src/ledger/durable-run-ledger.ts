import { randomUUID } from 'node:crypto';

import { runStatusSchema } from '@dianping/contracts';

import {
  EventIdConflictError,
  EventSequenceConflictError,
  InvalidRunTransitionError,
  LedgerError,
  LedgerValidationError,
  ProposalConflictError,
  ProposalExpiredError,
  ProposalIdempotencyConflictError,
  ProposalNotFoundError,
  RunHasInFlightProposalsError,
  RunNotAcceptingProposalsError,
  RunNotFoundError,
  RunOwnershipConflictError,
  SessionOwnershipError,
  UnknownEventCursorError,
  UsageLedgerConflictError,
} from './errors.js';
import { canonicalJson } from './canonical.js';
import {
  agentTaskRowSchema,
  appendEventSchema,
  createProposalSchema,
  createRunSchema,
  eventRowSchema,
  parseOrThrow,
  proposalRowSchema,
  runRowSchema,
  runtimeMessagesSchema,
  usageRowSchema,
  usageSnapshotSchema,
  uuidSchema,
} from './schemas.js';
import type {
  ActionProposalRecord,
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
  LedgerClient,
  LedgerDatabase,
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
  RuntimeMessage,
  SettleProposalOptions,
  TerminalRunEvent,
  UncertainProposalOptions,
  UsageSnapshotInput,
  UsageSnapshotRecord,
} from './types.js';

export const EFFECT_MAY_HAVE_COMPLETED = 'effect_may_have_completed';
export const CANCELLED_BY_UNCERTAIN = 'cancelled_due_to_uncertain_effect';
export const CANCELLED_BY_TERMINAL_RUN = 'cancelled_by_terminal_run';

const FAIL_UNFINISHED_AGENT_TASKS_SQL = `
  UPDATE ai_agent_tasks AS task
     SET status = 'failed', lease_owner = NULL, lease_expires_at = NULL,
         fence_token = task.fence_token + 1, updated_at = now(),
         completed_at = COALESCE(parent.completed_at, parent.updated_at)
    FROM ai_runs AS parent
   WHERE task.run_id = parent.id
     AND parent.status IN ('failed', 'cancelled')
     AND task.status IN ('pending', 'running')`;
export const RUN_RECOVERED_AFTER_RESTART = 'run_recovered_after_restart';

const DEFAULT_EVENT_LIMIT = 200;
const MAX_EVENT_LIMIT = 1_000;
const DEFAULT_LEASE_TTL_MS = 60_000;
const DEFAULT_RECOVERY_LIMIT = 100;
const MAX_RECOVERY_LIMIT = 1_000;
const EPSILON = 1e-9;

const ALLOWED_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: [
    'running',
    'awaiting_confirmation',
    'awaiting_reauthentication',
    'failed',
    'cancelled',
  ],
  running: [
    'awaiting_confirmation',
    'awaiting_reauthentication',
    'completed',
    'failed',
    'cancelled',
  ],
  awaiting_confirmation: ['running', 'completed', 'failed', 'cancelled'],
  awaiting_reauthentication: ['running', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
};

export interface ListEventsOptions {
  limit?: number | undefined;
}

export interface RuntimeSnapshot {
  event: RunEvent;
  messages: RuntimeMessage[];
}

export interface DurableRunLedgerOptions {
  /** Clock seam for lease expiry tests and deterministic deployments. */
  now?: (() => number) | undefined;
  /** Dedicated database for session advisory locks held by active runs. */
  claimDatabase?: LedgerDatabase | undefined;
}

interface HeldRunClaim {
  claim: RunExecutionClaim;
  client: LedgerClient;
}

export class DurableRunLedger {
  private readonly db: LedgerDatabase;
  private readonly claimDatabase: LedgerDatabase;
  private readonly now: () => number;
  private readonly runClaimClients = new Map<string, HeldRunClaim>();

  constructor(db: LedgerDatabase, options: DurableRunLedgerOptions = {}) {
    this.db = db;
    this.claimDatabase = options.claimDatabase ?? db;
    this.now = options.now ?? Date.now;
  }

  async initializeRunRecovery(): Promise<void> {
    await this.db.query(
      `ALTER TABLE ai_runs
         ADD COLUMN IF NOT EXISTS execution_owner varchar(255),
         ADD COLUMN IF NOT EXISTS execution_fence bigint NOT NULL DEFAULT 0`,
    );
    await this.db.query(
      `DO $migration$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM pg_constraint
            WHERE conname = 'ai_runs_status_check'
              AND pg_get_constraintdef(oid) NOT LIKE '%awaiting_reauthentication%'
         ) THEN
           ALTER TABLE ai_runs DROP CONSTRAINT ai_runs_status_check;
         END IF;
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint WHERE conname = 'ai_runs_status_check'
         ) THEN
           ALTER TABLE ai_runs ADD CONSTRAINT ai_runs_status_check CHECK (
             status IN (
               'queued', 'running', 'awaiting_confirmation',
               'awaiting_reauthentication', 'completed', 'failed', 'cancelled'
             )
           );
         END IF;
       END $migration$`,
    );
    await this.db.query(
      `ALTER TABLE ai_usage_ledger
         ADD COLUMN IF NOT EXISTS scope varchar(128) NOT NULL DEFAULT 'run';
       ALTER TABLE ai_usage_ledger
         DROP CONSTRAINT IF EXISTS ai_usage_ledger_run_id_turn_key;
       DO $migration$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
            WHERE conname = 'ai_usage_ledger_run_scope_turn_key'
         ) THEN
           ALTER TABLE ai_usage_ledger
             ADD CONSTRAINT ai_usage_ledger_run_scope_turn_key
             UNIQUE (run_id, scope, turn);
         END IF;
       END $migration$`,
    );
    await this.db.query(
      `CREATE INDEX IF NOT EXISTS ai_runs_recovery_idx
         ON ai_runs (created_at, id)
         WHERE status IN ('queued', 'running')`,
    );
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS ai_sessions (
        id uuid PRIMARY KEY,
        user_scope_hash char(64) NOT NULL CHECK (user_scope_hash ~ '^[0-9a-f]{64}$')
      );
      CREATE INDEX IF NOT EXISTS ai_runs_session_history_idx
        ON ai_runs ((lower(request->>'sessionId')), created_at, id)
        WHERE request->>'sessionId' IS NOT NULL;
    `);
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS ai_agent_tasks (
        run_id uuid NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
        task_key varchar(128) NOT NULL,
        role varchar(128) NOT NULL,
        ordinal integer NOT NULL CHECK (ordinal >= 0),
        status varchar(16) NOT NULL,
        input jsonb NOT NULL,
        output jsonb,
        lease_owner varchar(255),
        lease_expires_at timestamptz,
        fence_token bigint NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        completed_at timestamptz,
        PRIMARY KEY (run_id, task_key),
        UNIQUE (run_id, ordinal)
      );
      DO $migration$
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('ai_agent_tasks_lifecycle_check'));
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
           WHERE conrelid = 'ai_agent_tasks'::regclass
             AND conname = 'ai_agent_tasks_lifecycle_check'
        ) THEN
          ALTER TABLE ai_agent_tasks
            DROP CONSTRAINT IF EXISTS ai_agent_tasks_status_check,
            DROP CONSTRAINT IF EXISTS ai_agent_tasks_check,
            ADD CONSTRAINT ai_agent_tasks_lifecycle_check CHECK (
              (status = 'pending' AND lease_owner IS NULL
                AND lease_expires_at IS NULL AND output IS NULL
                AND completed_at IS NULL)
              OR
              (status = 'running' AND lease_owner IS NOT NULL
                AND lease_expires_at IS NOT NULL AND output IS NULL
                AND completed_at IS NULL)
              OR
              (status = 'completed' AND lease_owner IS NULL
                AND lease_expires_at IS NULL AND output IS NOT NULL
                AND completed_at IS NOT NULL)
              OR
              (status = 'failed' AND lease_owner IS NULL
                AND lease_expires_at IS NULL AND output IS NULL
                AND completed_at IS NOT NULL)
            );
        END IF;
      END $migration$;
      ${FAIL_UNFINISHED_AGENT_TASKS_SQL};
      CREATE INDEX IF NOT EXISTS ai_agent_tasks_reclaim_idx
        ON ai_agent_tasks (status, lease_expires_at)
        WHERE status = 'running';
    `);
  }

  async loadSessionHistory(input: SessionHistoryQuery): Promise<RunRecord[]> {
    // The insert serializes first use across runtimes. Older runs already
    // carry session ids in the request, so preserve the first existing owner.
    await this.db.query(
      `INSERT INTO ai_sessions (id, user_scope_hash)
       SELECT $1::uuid, COALESCE((
         SELECT user_scope_hash FROM ai_runs
         WHERE lower(request->>'sessionId') = ($1::uuid)::text
           AND request->>'sessionId' IS NOT NULL
         ORDER BY created_at, id LIMIT 1
       ), $2)
       WHERE NOT EXISTS (SELECT 1 FROM ai_sessions WHERE id = $1::uuid)
       ON CONFLICT (id) DO NOTHING`,
      [input.sessionId, input.userScopeHash],
    );
    const session = await this.db.query<{ owned: boolean }>(
      `SELECT user_scope_hash = $2 AS owned FROM ai_sessions WHERE id = $1::uuid`,
      [input.sessionId, input.userScopeHash],
    );
    if (session.rows[0]?.owned !== true) throw new SessionOwnershipError();

    const history = await this.db.query<unknown>(
      `SELECT * FROM ai_runs
       WHERE lower(request->>'sessionId') = $1
         AND request->>'sessionId' IS NOT NULL
         AND user_scope_hash = $2 AND status = 'completed'
       ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC LIMIT $3`,
      [input.sessionId, input.userScopeHash, input.limit],
    );
    return history.rows.map(parseRunRow);
  }

  async claimRun(
    runId: string,
    options: ClaimRunOptions,
  ): Promise<RunExecutionClaim> {
    const id = parseOrThrow(uuidSchema, runId, 'runId');
    const owner = requireRunOwner(options.owner, 'claimRun');
    const expectedStatus = options.expectedStatus ?? 'queued';
    const client = await this.claimDatabase.connect();
    let locked = false;
    try {
      locked = await tryAdvisoryLock(client, id);
      if (!locked) {
        throw new RunOwnershipConflictError(id, 'another process owns the run');
      }

      await client.query('BEGIN');
      const current = await this.lockRun(client, id);
      if (current.status !== expectedStatus) {
        throw new RunOwnershipConflictError(
          id,
          `cannot claim a ${current.status} run; expected ${expectedStatus}`,
        );
      }
      const updated = await client.query<unknown>(
        `UPDATE ai_runs
         SET execution_owner = $2,
             execution_fence = execution_fence + 1,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id, owner],
      );
      const record = parseRunRow(updated.rows[0]);
      await client.query('COMMIT');
      const claim = {
        runId: id,
        owner,
        fenceToken: record.executionFence,
      };
      this.runClaimClients.set(runClaimKey(claim), { claim, client });
      return claim;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The transaction may not have started.
      }
      if (locked) await unlockAdvisory(client, id).catch(() => undefined);
      client.release?.();
      throw error;
    }
  }

  async releaseRunClaim(claim: RunExecutionClaim): Promise<void> {
    const key = runClaimKey(claim);
    const held = this.runClaimClients.get(key);
    if (held === undefined) return;
    this.runClaimClients.delete(key);
    try {
      await held.client.query(
        `UPDATE ai_runs
         SET execution_owner = NULL, updated_at = now()
         WHERE id = $1 AND execution_owner = $2 AND execution_fence = $3`,
        [claim.runId, claim.owner, claim.fenceToken],
      );
    } finally {
      try {
        await unlockAdvisory(held.client, claim.runId);
      } finally {
        held.client.release?.();
      }
    }
  }

  async releaseAllRunClaims(): Promise<void> {
    const results = await Promise.allSettled(
      [...this.runClaimClients.values()].map(({ claim }) =>
        this.releaseRunClaim(claim),
      ),
    );
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failure !== undefined) throw failure.reason;
  }

  async recoverOrphanedRuns(
    options: RecoverOrphanedRunsOptions,
  ): Promise<RecoveredRun[]> {
    const owner = requireRunOwner(options.owner, 'recoverOrphanedRuns');
    const limit = options.limit ?? DEFAULT_RECOVERY_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RECOVERY_LIMIT) {
      throw new LedgerValidationError(
        `recovery limit must be an integer between 1 and ${MAX_RECOVERY_LIMIT}`,
      );
    }
    const runIds = options.runIds?.map((runId) =>
      parseOrThrow(uuidSchema, runId, 'recovery runId'),
    );
    if (runIds !== undefined && runIds.length === 0) return [];

    const recovered: RecoveredRun[] = [];
    let cursorCreatedAt: string | null = null;
    let cursorId: string | null = null;
    for (;;) {
      const candidates: {
        rows: Array<{ id: string; cursor_created_at: string }>;
        rowCount?: number | null;
      } = await this.db.query<{
        id: string;
        cursor_created_at: string;
      }>(
        `SELECT id, created_at::text AS cursor_created_at
         FROM ai_runs
         WHERE status IN ('queued', 'running')
           AND ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))
           AND (
             $2::timestamptz IS NULL
             OR (created_at, id) > ($2::timestamptz, $3::uuid)
           )
         ORDER BY created_at ASC, id ASC
         LIMIT $4`,
        [runIds ?? null, cursorCreatedAt, cursorId, limit],
      );
      if (candidates.rows.length === 0) return recovered;
      for (const candidate of candidates.rows) {
        cursorCreatedAt = candidate.cursor_created_at;
        cursorId = candidate.id;
        const result = await this.recoverCandidate(candidate.id, owner);
        if (result !== undefined) recovered.push(result);
      }
      if (candidates.rows.length < limit) return recovered;
    }
  }

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    const parsed = parseOrThrow(createRunSchema, input, 'createRun input');
    const runId = parsed.runId ?? randomUUID();
    const result = await this.db.query<unknown>(
      `INSERT INTO ai_runs (id, user_scope_hash, scene_id, strategy, status, request)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING *`,
      [
        runId,
        parsed.userScopeHash,
        parsed.sceneId,
        parsed.strategy,
        parsed.status ?? 'queued',
        toJson(parsed.request, 'run request'),
      ],
    );
    return parseRunRow(result.rows[0]);
  }

  async getRun(runId: string): Promise<RunRecord> {
    const id = parseOrThrow(uuidSchema, runId, 'runId');
    const result = await this.db.query<unknown>(
      `SELECT * FROM ai_runs WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (row === undefined) throw new RunNotFoundError(id);
    return parseRunRow(row);
  }

  async appendEvent(
    runId: string,
    input: AppendEventInput,
    claim?: RunExecutionClaim,
  ): Promise<RunEvent> {
    const id = parseOrThrow(uuidSchema, runId, 'runId');
    const parsed = parseOrThrow(appendEventSchema, input, 'appendEvent input');

    return this.withTransaction(async (client) => {
      const run = await this.lockRun(client, id);
      assertRunClaim(run, claim);

      if (parsed.eventId !== undefined) {
        const existing = await client.query<unknown>(
          `SELECT * FROM ai_run_events WHERE event_id = $1`,
          [parsed.eventId],
        );
        const existingRow = existing.rows[0];
        if (existingRow !== undefined) {
          const event = parseEventRow(existingRow);
          if (!eventReplayMatches(event, id, parsed)) {
            throw new EventIdConflictError(parsed.eventId);
          }
          return event;
        }
      }

      const sequence = parsed.sequence ?? (await this.nextSequence(client, id));
      try {
        return await this.insertEvent(
          client,
          id,
          sequence,
          parsed.eventType,
          parsed.payload,
          parsed.eventId,
        );
      } catch (error) {
        const constraint = uniqueViolationConstraint(error);
        if (constraint === undefined) throw error;
        if (constraint.includes('event_id')) {
          throw new EventIdConflictError(parsed.eventId ?? '<generated>');
        }
        throw new EventSequenceConflictError(id, sequence);
      }
    });
  }

  async listEventsAfter(
    runId: string,
    lastEventId?: string | undefined,
    options: ListEventsOptions = {},
  ): Promise<RunEvent[]> {
    const id = parseOrThrow(uuidSchema, runId, 'runId');
    const cursor =
      lastEventId === undefined
        ? undefined
        : parseOrThrow(uuidSchema, lastEventId, 'lastEventId');
    const limit = options.limit ?? DEFAULT_EVENT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EVENT_LIMIT) {
      throw new LedgerValidationError(
        `limit must be an integer between 1 and ${MAX_EVENT_LIMIT}`,
      );
    }

    const run = await this.db.query<{ id: string }>(
      `SELECT id FROM ai_runs WHERE id = $1`,
      [id],
    );
    if (run.rows[0] === undefined) throw new RunNotFoundError(id);

    let after = -1;
    if (cursor !== undefined) {
      const cursorRow = await this.db.query<{ sequence: number | string }>(
        `SELECT sequence FROM ai_run_events WHERE run_id = $1 AND event_id = $2`,
        [id, cursor],
      );
      const sequence = cursorRow.rows[0]?.sequence;
      if (sequence === undefined) throw new UnknownEventCursorError(id, cursor);
      after = Number(sequence);
    }

    const events = await this.db.query<unknown>(
      `SELECT * FROM ai_run_events
       WHERE run_id = $1 AND sequence > $2
       ORDER BY sequence ASC
       LIMIT $3`,
      [id, after, limit],
    );
    return events.rows.map(parseEventRow);
  }

  async updateRunStatus(
    runId: string,
    status: RunStatus,
    options: RunStatusUpdate = {},
    claim?: RunExecutionClaim,
  ): Promise<RunRecord> {
    const id = parseOrThrow(uuidSchema, runId, 'runId');
    const nextStatus = parseOrThrow(runStatusSchema, status, 'run status');
    if (options.errorCode !== undefined && options.errorCode.length > 128) {
      throw new LedgerValidationError(
        'errorCode must be at most 128 characters',
      );
    }
    assertTerminalEventMatches(nextStatus, options.terminalEvent);

    return this.withTransaction(async (client) => {
      const current = await this.lockRun(client, id);
      assertRunClaim(current, claim);
      const terminal = isTerminal(nextStatus);
      if (terminal && current.status === nextStatus) {
        await this.assertNoInFlightProposals(client, id);
        await this.finalizeRun(client, current, options);
        return current;
      }
      if (current.status === nextStatus) return current;
      assertRunTransition(current.status, nextStatus);

      if (terminal) {
        await this.assertNoInFlightProposals(client, id);
      }

      const completedAt = terminal
        ? (options.completedAt ?? new Date(this.now()))
        : null;
      const output =
        options.output === undefined
          ? null
          : toJson(options.output, 'run output');

      const updated = await client.query<unknown>(
        `UPDATE ai_runs
         SET status = $2::varchar,
             error_code = $3,
             error_message = $4,
             output = CASE
               WHEN $5::jsonb IS NULL THEN output
               ELSE COALESCE(output, '{}'::jsonb) || $5::jsonb
             END,
             execution_owner = CASE
               WHEN $2::varchar IN (
                 'awaiting_confirmation', 'awaiting_reauthentication'
               ) THEN NULL
               ELSE execution_owner
             END,
             updated_at = now(),
             completed_at = CASE
               WHEN $6::timestamptz IS NULL THEN completed_at
               ELSE $6::timestamptz
             END
         WHERE id = $1
         RETURNING *`,
        [
          id,
          nextStatus,
          options.errorCode ?? null,
          options.errorMessage ?? null,
          output,
          completedAt,
        ],
      );
      const record = parseRunRow(updated.rows[0]);
      let sequence = await this.nextSequence(client, id);
      await this.insertEvent(client, id, sequence, 'run.status', {
        status: nextStatus,
      });

      if (terminal) {
        const expired = await client.query<{ id: string }>(
          `UPDATE ai_action_proposals
           SET status = 'expired',
               failure_reason = $2,
               version = version + 1,
               updated_at = now()
           WHERE run_id = $1 AND status = 'pending'
           RETURNING id`,
          [id, CANCELLED_BY_TERMINAL_RUN],
        );
        for (const row of expired.rows) {
          sequence += 1;
          await this.insertEvent(client, id, sequence, 'proposal.expired', {
            proposalId: row.id,
            reason: CANCELLED_BY_TERMINAL_RUN,
          });
        }
        await this.finalizeRun(client, record, options);
      }
      return record;
    });
  }

  async saveRuntimeMessagesSnapshot(
    runId: string,
    messages: readonly RuntimeMessage[],
  ): Promise<RuntimeSnapshot> {
    const id = parseOrThrow(uuidSchema, runId, 'runId');
    const parsed = parseOrThrow(
      runtimeMessagesSchema,
      messages,
      'runtime messages',
    );

    return this.withTransaction(async (client) => {
      await this.lockRun(client, id);
      const event = await this.insertEvent(
        client,
        id,
        await this.nextSequence(client, id),
        'runtime.messages.snapshot',
        { messages: parsed },
      );
      await client.query(
        `UPDATE ai_runs
         SET output = COALESCE(output, '{}'::jsonb)
           || jsonb_build_object('runtimeMessages', $2::jsonb),
             updated_at = now()
         WHERE id = $1`,
        [id, toJson(parsed, 'runtime messages')],
      );
      return { event, messages: parsed };
    });
  }

  /** Entries are cumulative within a role, never sum consecutive turns. */
  async latestUsageByScope(runId: string): Promise<UsageSnapshotRecord[]> {
    const result = await this.db.query<unknown>(
      `SELECT DISTINCT ON (scope) * FROM ai_usage_ledger
        WHERE run_id = $1 ORDER BY scope, turn DESC`,
      [parseOrThrow(uuidSchema, runId, 'runId')],
    );
    return result.rows.map(parseUsageRow);
  }

  async appendUsageSnapshot(
    runId: string,
    input: UsageSnapshotInput,
  ): Promise<UsageSnapshotRecord> {
    const id = parseOrThrow(uuidSchema, runId, 'runId');
    const parsed = parseOrThrow(usageSnapshotSchema, input, 'usage snapshot');

    const run = await this.db.query<{ id: string }>(
      `SELECT id FROM ai_runs WHERE id = $1`,
      [id],
    );
    if (run.rows[0] === undefined) throw new RunNotFoundError(id);

    const inserted = await this.db.query<unknown>(
      `INSERT INTO ai_usage_ledger
         (run_id, scope, turn, provider, model,
          input_tokens_cumulative, output_tokens_cumulative,
          cache_read_tokens_cumulative, cost_usd)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (run_id, scope, turn) DO NOTHING
       RETURNING *`,
      [
        id,
        parsed.scope,
        parsed.turn,
        parsed.provider,
        parsed.model,
        parsed.cumulative.inputTokens,
        parsed.cumulative.outputTokens,
        parsed.cumulative.cacheReadTokens,
        parsed.cumulative.costUsd,
      ],
    );
    const insertedRow = inserted.rows[0];
    if (insertedRow !== undefined) return parseUsageRow(insertedRow);

    const existing = await this.db.query<unknown>(
      `SELECT * FROM ai_usage_ledger
        WHERE run_id = $1 AND scope = $2 AND turn = $3`,
      [id, parsed.scope, parsed.turn],
    );
    const existingRow = existing.rows[0];
    if (existingRow === undefined) {
      throw new LedgerError(
        `Usage snapshot for run ${id} turn ${parsed.turn} could not be persisted`,
        'usage_snapshot_missing',
        500,
      );
    }
    const record = parseUsageRow(existingRow);
    if (!sameUsage(record.cumulative, parsed.cumulative)) {
      throw new UsageLedgerConflictError(id, parsed.turn);
    }
    return record;
  }

  async ensureAgentTask(input: EnsureAgentTaskInput): Promise<AgentTaskRecord> {
    const runId = parseOrThrow(uuidSchema, input.runId, 'agent task runId');
    const taskKey = requireAgentTaskText(input.taskKey, 'taskKey');
    const role = requireAgentTaskText(input.role, 'role');
    if (!Number.isInteger(input.ordinal) || input.ordinal < 0) {
      throw new LedgerValidationError(
        'Agent task ordinal must be non-negative',
      );
    }
    const encodedInput = toJson(input.input, 'agent task input');
    // The parent row lock serializes late task creation with finalization.
    await this.db.query(
      `WITH active_run AS (
         SELECT id FROM ai_runs
          WHERE id = $1 AND status NOT IN ('completed', 'failed', 'cancelled')
          FOR UPDATE
       )
       INSERT INTO ai_agent_tasks
         (run_id, task_key, role, ordinal, status, input)
       SELECT id, $2, $3, $4, 'pending', $5::jsonb FROM active_run
       ON CONFLICT (run_id, task_key) DO NOTHING`,
      [runId, taskKey, role, input.ordinal, encodedInput],
    );
    const task = await this.getAgentTask(runId, taskKey);
    if (
      task.role !== role ||
      task.ordinal !== input.ordinal ||
      canonicalJson(task.input) !== canonicalJson(input.input)
    ) {
      throw new LedgerValidationError(
        `Agent task ${taskKey} conflicts with its durable definition`,
      );
    }
    return task;
  }

  async listAgentTasks(runId: string): Promise<AgentTaskRecord[]> {
    const id = parseOrThrow(uuidSchema, runId, 'agent task runId');
    const result = await this.db.query<unknown>(
      `SELECT * FROM ai_agent_tasks WHERE run_id = $1 ORDER BY ordinal`,
      [id],
    );
    return result.rows.map(parseAgentTaskRow);
  }

  async claimAgentTask(
    runId: string,
    taskKey: string,
    options: ClaimAgentTaskOptions,
  ): Promise<AgentTaskClaim> {
    const id = parseOrThrow(uuidSchema, runId, 'agent task runId');
    const key = requireAgentTaskText(taskKey, 'taskKey');
    const owner = requireRunOwner(options.leaseOwner, 'claimAgentTask');
    const ttl = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    if (!Number.isInteger(ttl) || ttl < 1) {
      throw new LedgerValidationError('Agent task leaseTtlMs must be positive');
    }
    const now = new Date(this.now());
    const updated = await this.db.query<unknown>(
      `UPDATE ai_agent_tasks
          SET status = 'running',
              lease_owner = $3,
              lease_expires_at = $4::timestamptz,
              fence_token = fence_token + 1,
              updated_at = $2::timestamptz
        WHERE run_id = $1
          AND task_key = $5
          AND (
            status = 'pending'
            OR (status = 'running' AND lease_expires_at <= $2::timestamptz)
          )
          AND EXISTS (
            SELECT 1 FROM ai_runs AS run
             WHERE run.id = ai_agent_tasks.run_id
               AND run.status NOT IN ('completed', 'failed', 'cancelled')
               AND run.execution_owner = $3
          )
        RETURNING *, (
          SELECT execution_fence FROM ai_runs AS run
           WHERE run.id = ai_agent_tasks.run_id
        ) AS run_fence_token`,
      [
        id,
        now.toISOString(),
        owner,
        new Date(now.getTime() + ttl).toISOString(),
        key,
      ],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      await this.getAgentTask(id, key);
      throw new RunOwnershipConflictError(
        id,
        `agent task ${key} cannot be claimed`,
      );
    }
    const task = parseAgentTaskRow(row);
    const runFenceToken = Number(
      typeof row === 'object' && row !== null
        ? Reflect.get(row, 'run_fence_token')
        : Number.NaN,
    );
    if (!Number.isSafeInteger(runFenceToken) || runFenceToken < 1) {
      throw new LedgerValidationError('Agent task claim has no run fence');
    }
    return {
      runId: id,
      taskKey: key,
      leaseOwner: owner,
      fenceToken: task.fenceToken,
      runFenceToken,
    };
  }

  async renewAgentTask(
    claim: AgentTaskClaim,
    leaseTtlMs = DEFAULT_LEASE_TTL_MS,
  ): Promise<void> {
    if (!Number.isInteger(leaseTtlMs) || leaseTtlMs < 1) {
      throw new LedgerValidationError('Agent task leaseTtlMs must be positive');
    }
    const now = new Date(this.now());
    const updated = await this.db.query(
      `UPDATE ai_agent_tasks
          SET lease_expires_at = $5::timestamptz,
              updated_at = $4::timestamptz
        WHERE run_id = $1
          AND task_key = $2
          AND status = 'running'
          AND lease_owner = $3
          AND fence_token = $6
          AND EXISTS (
            SELECT 1 FROM ai_runs AS run
             WHERE run.id = ai_agent_tasks.run_id
               AND run.status NOT IN ('completed', 'failed', 'cancelled')
               AND run.execution_owner = $3
               AND run.execution_fence = $7
          )`,
      [
        claim.runId,
        claim.taskKey,
        claim.leaseOwner,
        now.toISOString(),
        new Date(now.getTime() + leaseTtlMs).toISOString(),
        claim.fenceToken,
        claim.runFenceToken,
      ],
    );
    if (updated.rowCount !== 1) {
      throw new RunOwnershipConflictError(
        claim.runId,
        `agent task ${claim.taskKey} claim is no longer active`,
      );
    }
  }

  async completeAgentTask(
    claim: AgentTaskClaim,
    output: unknown,
  ): Promise<AgentTaskRecord> {
    const now = new Date(this.now()).toISOString();
    const updated = await this.db.query<unknown>(
      `UPDATE ai_agent_tasks
          SET status = 'completed',
              output = $5::jsonb,
              lease_owner = NULL,
              lease_expires_at = NULL,
              completed_at = $4::timestamptz,
              updated_at = $4::timestamptz
        WHERE run_id = $1
          AND task_key = $2
          AND status = 'running'
          AND lease_owner = $3
          AND fence_token = $6
          AND EXISTS (
            SELECT 1 FROM ai_runs AS run
             WHERE run.id = ai_agent_tasks.run_id
               AND run.status NOT IN ('completed', 'failed', 'cancelled')
               AND run.execution_owner = $3
               AND run.execution_fence = $7
          )
        RETURNING *`,
      [
        claim.runId,
        claim.taskKey,
        claim.leaseOwner,
        now,
        toJson(output, 'agent task output'),
        claim.fenceToken,
        claim.runFenceToken,
      ],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      throw new RunOwnershipConflictError(
        claim.runId,
        `agent task ${claim.taskKey} claim is no longer active`,
      );
    }
    return parseAgentTaskRow(row);
  }

  async createProposal(
    input: CreateProposalInput,
  ): Promise<ActionProposalRecord> {
    const parsed = parseOrThrow(
      createProposalSchema,
      input,
      'createProposal input',
    );
    const proposalId = parsed.proposalId ?? randomUUID();

    return this.withTransaction(async (client) => {
      const run = await this.lockRun(client, parsed.runId);
      assertRunAcceptsProposal(run, parsed.runId);
      const inserted = await client.query<unknown>(
        `INSERT INTO ai_action_proposals
           (id, run_id, scene_id, tool_name, arguments, risk_level,
            status, idempotency_key, expires_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'pending', $7, $8)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [
          proposalId,
          parsed.runId,
          parsed.sceneId,
          parsed.toolName,
          toJson(parsed.arguments, 'proposal arguments'),
          parsed.riskLevel,
          parsed.idempotencyKey,
          parsed.expiresAt ?? null,
        ],
      );

      const insertedRow = inserted.rows[0];
      if (insertedRow === undefined) {
        const existing = await client.query<unknown>(
          `SELECT * FROM ai_action_proposals WHERE idempotency_key = $1`,
          [parsed.idempotencyKey],
        );
        const existingRow = existing.rows[0];
        if (existingRow === undefined) {
          throw new LedgerError(
            `Proposal idempotency key ${parsed.idempotencyKey} was not persisted`,
            'proposal_missing',
            500,
          );
        }
        const record = parseProposalRow(existingRow);
        if (!proposalRequestMatches(record, parsed)) {
          throw new ProposalIdempotencyConflictError(parsed.idempotencyKey);
        }
        return record;
      }

      const record = parseProposalRow(insertedRow);
      await this.insertEvent(
        client,
        parsed.runId,
        await this.nextSequence(client, parsed.runId),
        'proposal.created',
        record,
      );
      return record;
    });
  }

  async findProposalByKey(key: string): Promise<ActionProposalRecord | undefined> {
    const result = await this.db.query<unknown>(
      'SELECT * FROM ai_action_proposals WHERE idempotency_key = $1',
      [key],
    );
    return result.rows[0] === undefined ? undefined : parseProposalRow(result.rows[0]);
  }

  async getProposal(proposalId: string): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    const result = await this.db.query<unknown>(
      `SELECT * FROM ai_action_proposals WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (row === undefined) throw new ProposalNotFoundError(id);
    return parseProposalRow(row);
  }

  async listProposals(runId: string): Promise<ActionProposalRecord[]> {
    const id = parseOrThrow(uuidSchema, runId, 'runId');
    const result = await this.db.query<unknown>(
      `SELECT * FROM ai_action_proposals WHERE run_id = $1 ORDER BY created_at ASC`,
      [id],
    );
    return result.rows.map(parseProposalRow);
  }

  async claimProposal(
    proposalId: string,
    options: ClaimProposalOptions,
  ): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    requireLeaseOwner(options.leaseOwner, 'claimProposal');
    const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    if (!Number.isInteger(leaseTtlMs) || leaseTtlMs <= 0) {
      throw new LedgerValidationError('leaseTtlMs must be a positive integer');
    }

    return this.withTransaction(
      async (client) => {
        const { run, proposal } = await this.lockProposal(client, id);
        if (proposal.status !== 'pending') {
          throw new ProposalConflictError(id, `proposal is ${proposal.status}`);
        }
        if (run.status !== 'awaiting_confirmation') {
          throw new ProposalConflictError(id, `run is ${run.status}`);
        }
        if (
          proposal.expiresAt !== null &&
          Date.parse(proposal.expiresAt) <= this.now()
        ) {
          await client.query(
            `UPDATE ai_action_proposals
             SET status = 'expired', version = version + 1, updated_at = now()
             WHERE id = $1`,
            [id],
          );
          await this.insertEvent(
            client,
            run.id,
            await this.nextSequence(client, run.id),
            'proposal.expired',
            { proposalId: id, reason: 'expired_before_claim' },
          );
          throw new ProposalExpiredError(id);
        }

        const leaseExpiresAt = new Date(this.now() + leaseTtlMs);
        const updated = await client.query<unknown>(
          `UPDATE ai_action_proposals
           SET status = 'approved',
               lease_owner = $2,
               lease_expires_at = $3,
               version = version + 1,
               updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [id, options.leaseOwner, leaseExpiresAt],
        );
        const record = parseProposalRow(updated.rows[0]);
        await this.insertEvent(
          client,
          run.id,
          await this.nextSequence(client, run.id),
          'proposal.approved',
          {
            proposalId: id,
            leaseOwner: options.leaseOwner,
            version: record.version,
          },
        );
        return record;
      },
      { commitOnError: (error) => error instanceof ProposalExpiredError },
    );
  }

  /**
   * Marks an `approved` proposal as actively executing under the same lease.
   * The transition is optional: settlement accepts both `approved` and
   * `executing`, but recording it makes crash recovery explicit.
   */
  async markProposalExecuting(
    proposalId: string,
    options: MarkProposalExecutingOptions,
  ): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    requireLeaseOwner(options.leaseOwner, 'markProposalExecuting');

    return this.withTransaction(async (client) => {
      const { run, proposal } = await this.lockProposal(client, id);
      assertRunAcceptsSettlement(run, id);
      if (proposal.status === 'executing') {
        assertLeaseOwner(proposal, options.leaseOwner, id);
        assertLeaseNotExpired(proposal, this.now(), id);
        return proposal;
      }
      if (proposal.status !== 'approved') {
        throw new ProposalConflictError(
          id,
          `cannot mark ${proposal.status} as executing`,
        );
      }
      assertLeaseOwner(proposal, options.leaseOwner, id);
      assertLeaseNotExpired(proposal, this.now(), id);

      const updated = await client.query<unknown>(
        `UPDATE ai_action_proposals
         SET status = 'executing',
             version = version + 1,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id],
      );
      const record = parseProposalRow(updated.rows[0]);
      await this.insertEvent(
        client,
        run.id,
        await this.nextSequence(client, run.id),
        'proposal.executing',
        {
          proposalId: id,
          leaseOwner: options.leaseOwner,
          version: record.version,
        },
      );
      return record;
    });
  }

  async renewProposal(
    proposalId: string,
    options: RenewProposalOptions,
  ): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    requireLeaseOwner(options.leaseOwner, 'renewProposal');
    const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    if (!Number.isInteger(leaseTtlMs) || leaseTtlMs <= 0) {
      throw new LedgerValidationError('leaseTtlMs must be a positive integer');
    }
    if (
      !Number.isSafeInteger(options.leaseVersion) ||
      options.leaseVersion < 1
    ) {
      throw new LedgerValidationError(
        'leaseVersion must be a positive integer',
      );
    }
    const now = new Date(this.now());
    const updated = await this.db.query<unknown>(
      `UPDATE ai_action_proposals
          SET lease_expires_at = $4::timestamptz,
              updated_at = $3::timestamptz
        WHERE id = $1
          AND status = 'executing'
          AND lease_owner = $2
          AND version = $5
          AND lease_expires_at > $3::timestamptz
        RETURNING *`,
      [
        id,
        options.leaseOwner,
        now.toISOString(),
        new Date(now.getTime() + leaseTtlMs).toISOString(),
        options.leaseVersion,
      ],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      throw new ProposalConflictError(id, 'proposal lease is no longer active');
    }
    return parseProposalRow(row);
  }

  /**
   * Reclaims an expired `approved` or `executing` proposal for a new worker.
   * The existing status and version are advanced; the stale owner can no longer
   * settle because every settlement path requires a matching lease owner.
   */
  async reclaimProposal(
    proposalId: string,
    options: ReclaimProposalOptions,
  ): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    requireLeaseOwner(options.leaseOwner, 'reclaimProposal');
    const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    if (!Number.isInteger(leaseTtlMs) || leaseTtlMs <= 0) {
      throw new LedgerValidationError('leaseTtlMs must be a positive integer');
    }

    return this.withTransaction(async (client) => {
      const { run, proposal } = await this.lockProposal(client, id);
      assertRunAcceptsSettlement(run, id);
      if (proposal.status !== 'approved' && proposal.status !== 'executing') {
        throw new ProposalConflictError(
          id,
          `cannot reclaim ${proposal.status} proposal`,
        );
      }
      if (proposal.leaseExpiresAt === null) {
        throw new ProposalConflictError(
          id,
          'proposal has no lease expiry to reclaim',
        );
      }
      if (Date.parse(proposal.leaseExpiresAt) > this.now()) {
        throw new ProposalConflictError(id, 'lease has not expired');
      }

      const leaseExpiresAt = new Date(this.now() + leaseTtlMs);
      const previousOwner = proposal.leaseOwner;
      const updated = await client.query<unknown>(
        `UPDATE ai_action_proposals
         SET lease_owner = $2,
             lease_expires_at = $3,
             version = version + 1,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id, options.leaseOwner, leaseExpiresAt],
      );
      const record = parseProposalRow(updated.rows[0]);
      await this.insertEvent(
        client,
        run.id,
        await this.nextSequence(client, run.id),
        'proposal.reclaimed',
        {
          proposalId: id,
          previousOwner,
          leaseOwner: options.leaseOwner,
          status: record.status,
          version: record.version,
        },
      );
      return record;
    });
  }

  async settleProposalExecuted(
    proposalId: string,
    options: SettleProposalOptions,
    claim?: RunExecutionClaim,
  ): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    requireLeaseOwner(options.leaseOwner, 'settleProposalExecuted');
    requireLeaseVersion(options.leaseVersion, 'settleProposalExecuted');

    return this.withTransaction(async (client) => {
      const { run, proposal } = await this.lockProposal(client, id);
      if (options.completeRun !== undefined && options.failRun !== undefined) {
        throw new LedgerValidationError(
          'Proposal settlement cannot complete and fail the run together',
        );
      }
      if (options.completeRun !== undefined || options.failRun !== undefined) {
        assertRunClaim(run, claim);
      }

      let record = proposal;
      if (proposal.status === 'executed') {
        assertLeaseOwner(proposal, options.leaseOwner, id);
        assertSettledLeaseVersion(proposal, options.leaseVersion, id);
      } else {
        assertRunAcceptsSettlement(run, id);
        requireSettlable(proposal, id);
        assertLeaseOwner(proposal, options.leaseOwner, id);
        assertActiveLeaseVersion(proposal, options.leaseVersion, id);
        assertLeaseNotExpired(proposal, this.now(), id);

        const updated = await client.query<unknown>(
          `UPDATE ai_action_proposals
           SET status = 'executed',
               lease_expires_at = NULL,
               failure_reason = NULL,
               version = version + 1,
               updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [id],
        );
        record = parseProposalRow(updated.rows[0]);
        await this.insertEvent(
          client,
          run.id,
          await this.nextSequence(client, run.id),
          'proposal.executed',
          {
            proposalId: id,
            ...(options.resultSummary !== undefined
              ? { resultSummary: options.resultSummary }
              : {}),
          },
        );
      }

      if (options.completeRun !== undefined) {
        if (run.status !== 'completed') {
          assertRunTransition(run.status, 'completed');
          await this.assertNoInFlightProposals(client, run.id);
          const completed = await client.query<unknown>(
            `UPDATE ai_runs
             SET status = 'completed',
                 output = $2::jsonb,
                 error_code = NULL,
                 error_message = NULL,
                 completed_at = now(),
                 updated_at = now()
             WHERE id = $1
             RETURNING *`,
            [run.id, toJson(options.completeRun.output, 'run output')],
          );
          const completedRun = parseRunRow(completed.rows[0]);
          await this.insertEvent(
            client,
            run.id,
            await this.nextSequence(client, run.id),
            'run.status',
            { status: 'completed' },
          );
          await this.finalizeRun(client, completedRun, {
            output: options.completeRun.output,
            terminalEvent: {
              status: 'completed',
              output: options.completeRun.output,
            },
          });
        } else {
          await this.finalizeRun(client, run, {
            output: options.completeRun.output,
            terminalEvent: {
              status: 'completed',
              output: options.completeRun.output,
            },
          });
        }
      }

      if (options.failRun !== undefined && run.status !== 'failed') {
        assertRunTransition(run.status, 'failed');
        await this.assertNoInFlightProposals(client, run.id);
        const output = options.failRun.output ?? {
          partial: true,
          contractFailure: true,
          executedProposalId: id,
        };
        const failed = await client.query<unknown>(
          `UPDATE ai_runs
              SET status = 'failed',
                  output = $2::jsonb,
                  error_code = $3,
                  error_message = $4,
                  completed_at = now(),
                  updated_at = now()
            WHERE id = $1
            RETURNING *`,
          [
            run.id,
            toJson(output, 'failed run output'),
            options.failRun.code,
            options.failRun.message,
          ],
        );
        const failedRun = parseRunRow(failed.rows[0]);
        await this.insertEvent(
          client,
          run.id,
          await this.nextSequence(client, run.id),
          'run.status',
          { status: 'failed' },
        );
        await this.finalizeRun(client, failedRun, {
          errorCode: options.failRun.code,
          errorMessage: options.failRun.message,
          output,
          terminalEvent: {
            status: 'failed',
            code: options.failRun.code,
            message: options.failRun.message,
            retryable: false,
          },
        });
      }

      return record;
    });
  }

  async settleProposalFailed(
    proposalId: string,
    options: FailProposalOptions,
    claim?: RunExecutionClaim,
  ): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    requireLeaseOwner(options.leaseOwner, 'settleProposalFailed');
    requireLeaseVersion(options.leaseVersion, 'settleProposalFailed');
    if (options.failureReason.trim() === '') {
      throw new LedgerValidationError('failureReason must not be empty');
    }

    return this.withTransaction(async (client) => {
      const { run, proposal } = await this.lockProposal(client, id);
      if (options.failRun !== undefined) assertRunClaim(run, claim);

      let record = proposal;
      if (proposal.status === 'failed') {
        assertLeaseOwner(proposal, options.leaseOwner, id);
        assertSettledLeaseVersion(proposal, options.leaseVersion, id);
      } else {
        assertRunAcceptsSettlement(run, id);
        requireSettlable(proposal, id);
        assertLeaseOwner(proposal, options.leaseOwner, id);
        assertActiveLeaseVersion(proposal, options.leaseVersion, id);
        assertLeaseNotExpired(proposal, this.now(), id);

        const updated = await client.query<unknown>(
          `UPDATE ai_action_proposals
           SET status = 'failed',
               lease_expires_at = NULL,
               failure_reason = $2,
               version = version + 1,
               updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [id, options.failureReason],
        );
        record = parseProposalRow(updated.rows[0]);
        await this.insertEvent(
          client,
          run.id,
          await this.nextSequence(client, run.id),
          'proposal.failed',
          { proposalId: id, failureReason: options.failureReason },
        );
      }

      if (options.failRun !== undefined && run.status !== 'failed') {
        assertRunTransition(run.status, 'failed');
        await this.assertNoInFlightProposals(client, run.id);
        const output = options.failRun.output ?? {
          partial: false,
          failedProposalId: id,
        };
        const failed = await client.query<unknown>(
          `UPDATE ai_runs
              SET status = 'failed',
                  output = $2::jsonb,
                  error_code = $3,
                  error_message = $4,
                  completed_at = now(),
                  updated_at = now()
            WHERE id = $1
            RETURNING *`,
          [
            run.id,
            toJson(output, 'failed run output'),
            options.failRun.code,
            options.failRun.message,
          ],
        );
        const failedRun = parseRunRow(failed.rows[0]);
        await this.insertEvent(
          client,
          run.id,
          await this.nextSequence(client, run.id),
          'run.status',
          { status: 'failed' },
        );
        await this.finalizeRun(client, failedRun, {
          errorCode: options.failRun.code,
          errorMessage: options.failRun.message,
          output,
          terminalEvent: {
            status: 'failed',
            code: options.failRun.code,
            message: options.failRun.message,
            retryable: false,
          },
        });
      }
      return record;
    });
  }

  async rejectProposal(
    proposalId: string,
    options: { failureReason: string },
  ): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    if (options.failureReason.trim() === '') {
      throw new LedgerValidationError('failureReason must not be empty');
    }

    return this.withTransaction(async (client) => {
      const { run, proposal } = await this.lockProposal(client, id);
      if (proposal.status === 'rejected') return proposal;
      if (proposal.status !== 'pending') {
        throw new ProposalConflictError(
          id,
          `cannot reject ${proposal.status} proposal`,
        );
      }

      const updated = await client.query<unknown>(
        `UPDATE ai_action_proposals
         SET status = 'rejected',
             lease_expires_at = NULL,
             failure_reason = $2,
             version = version + 1,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id, options.failureReason],
      );
      const record = parseProposalRow(updated.rows[0]);
      await this.insertEvent(
        client,
        run.id,
        await this.nextSequence(client, run.id),
        'proposal.rejected',
        { proposalId: id, failureReason: options.failureReason },
      );
      return record;
    });
  }

  async markProposalUncertain(
    proposalId: string,
    options: UncertainProposalOptions,
  ): Promise<ActionProposalRecord> {
    const id = parseOrThrow(uuidSchema, proposalId, 'proposalId');
    requireLeaseOwner(options.leaseOwner, 'markProposalUncertain');
    requireLeaseVersion(options.leaseVersion, 'markProposalUncertain');
    const reason = options.reason ?? EFFECT_MAY_HAVE_COMPLETED;

    return this.withTransaction(async (client) => {
      const { run, proposal } = await this.lockProposal(client, id);
      if (proposal.status === 'effect_may_have_completed') {
        assertLeaseOwner(proposal, options.leaseOwner, id);
        assertSettledLeaseVersion(proposal, options.leaseVersion, id);
        return proposal;
      }
      assertRunAcceptsSettlement(run, id);
      if (proposal.status !== 'approved' && proposal.status !== 'executing') {
        throw new ProposalConflictError(
          id,
          `cannot mark ${proposal.status} as effect_may_have_completed`,
        );
      }
      assertLeaseOwner(proposal, options.leaseOwner, id);
      assertActiveLeaseVersion(proposal, options.leaseVersion, id);
      assertLeaseNotExpired(proposal, this.now(), id);
      await this.assertNoInFlightProposals(client, run.id, id);

      const updated = await client.query<unknown>(
        `UPDATE ai_action_proposals
         SET status = 'effect_may_have_completed',
             lease_expires_at = NULL,
             failure_reason = $2,
             version = version + 1,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [id, reason],
      );
      const record = parseProposalRow(updated.rows[0]);

      const updatedRun = await client.query<unknown>(
        `UPDATE ai_runs
         SET status = 'failed',
             error_code = $2,
             error_message = $3,
             output = COALESCE(output, '{}'::jsonb)
               || jsonb_build_object('partial', true, 'uncertainProposalId', $1::text),
             completed_at = now(),
             updated_at = now()
         WHERE id = $4
         RETURNING *`,
        [id, EFFECT_MAY_HAVE_COMPLETED, reason, run.id],
      );
      const failedRun = parseRunRow(updatedRun.rows[0]);

      const expired = await client.query<{ id: string }>(
        `UPDATE ai_action_proposals
         SET status = 'expired',
             failure_reason = $3,
             version = version + 1,
             updated_at = now()
         WHERE run_id = $1 AND status = 'pending' AND id <> $2
         RETURNING id`,
        [run.id, id, CANCELLED_BY_UNCERTAIN],
      );

      let sequence = await this.nextSequence(client, run.id);
      await this.insertEvent(
        client,
        run.id,
        sequence,
        'proposal.effect_may_have_completed',
        {
          proposalId: id,
          reason,
        },
      );
      sequence += 1;
      await this.insertEvent(client, run.id, sequence, 'run.status', {
        status: 'failed',
      });
      for (const row of expired.rows) {
        sequence += 1;
        await this.insertEvent(client, run.id, sequence, 'proposal.expired', {
          proposalId: row.id,
          reason: CANCELLED_BY_UNCERTAIN,
        });
      }
      await this.finalizeRun(client, failedRun, {
        errorCode: EFFECT_MAY_HAVE_COMPLETED,
        errorMessage: reason,
        terminalEvent: {
          status: 'failed',
          code: EFFECT_MAY_HAVE_COMPLETED,
          message: reason,
          retryable: false,
        },
      });

      return record;
    });
  }

  private async recoverCandidate(
    runId: string,
    owner: string,
  ): Promise<RecoveredRun | undefined> {
    const client = await this.claimDatabase.connect();
    let locked = false;
    try {
      locked = await tryAdvisoryLock(client, runId);
      if (!locked) return undefined;

      await client.query('BEGIN');
      const current = await this.lockRun(client, runId);
      if (current.status !== 'queued' && current.status !== 'running') {
        await client.query('COMMIT');
        return undefined;
      }

      const previousStatus = current.status;
      if (current.strategy === 'multi_agent_orchestrator') {
        const now = new Date(this.now()).toISOString();
        await client.query(
          `UPDATE ai_agent_tasks
              SET status = 'pending',
                  lease_owner = NULL,
                  lease_expires_at = NULL,
                  fence_token = fence_token + 1,
                  updated_at = $2::timestamptz
            WHERE run_id = $1 AND status = 'running'`,
          [runId, now],
        );
        const updated = await client.query<unknown>(
          `UPDATE ai_runs
              SET status = 'queued',
                  error_code = NULL,
                  error_message = NULL,
                  output = COALESCE(output, '{}'::jsonb) || $2::jsonb,
                  execution_owner = NULL,
                  execution_fence = execution_fence + 1,
                  completed_at = NULL,
                  updated_at = $3::timestamptz
            WHERE id = $1
            RETURNING *`,
          [
            runId,
            toJson(
              {
                partial: true,
                recoveredAfterRestart: true,
                previousStatus,
              },
              'multi-agent recovery output',
            ),
            now,
          ],
        );
        const recoveredRun = parseRunRow(updated.rows[0]);
        const sequence = await this.nextSequence(client, runId);
        await this.insertEvent(client, runId, sequence, 'run.status', {
          status: 'queued',
        });
        await client.query('COMMIT');
        return {
          runId,
          previousStatus,
          fenceToken: recoveredRun.executionFence,
        };
      }
      const inFlight = await client.query<{ id: string }>(
        `SELECT id
         FROM ai_action_proposals
         WHERE run_id = $1 AND status = 'executing'
         ORDER BY id ASC
         FOR UPDATE`,
        [runId],
      );
      const approved = await client.query<{ id: string }>(
        `UPDATE ai_action_proposals
            SET status = 'pending',
                lease_owner = NULL,
                lease_expires_at = NULL,
                version = version + 1,
                updated_at = now()
          WHERE run_id = $1 AND status = 'approved'
          RETURNING id`,
        [runId],
      );
      if (previousStatus === 'running' && inFlight.rows.length > 0) {
        const proposalIds = inFlight.rows.map((row) => row.id);
        const reason =
          'The prior process exited after approval; reconcile the external effect before retrying.';
        const uncertain = await client.query<{ id: string }>(
          `UPDATE ai_action_proposals
           SET status = 'effect_may_have_completed',
               lease_expires_at = NULL,
               failure_reason = $2,
               version = version + 1,
               updated_at = now()
           WHERE run_id = $1 AND status = 'executing'
           RETURNING id`,
          [runId, reason],
        );
        const expired = await client.query<{ id: string }>(
          `UPDATE ai_action_proposals
           SET status = 'expired',
               failure_reason = $2,
               version = version + 1,
               updated_at = now()
           WHERE run_id = $1 AND status = 'pending'
           RETURNING id`,
          [runId, CANCELLED_BY_UNCERTAIN],
        );
        const updated = await client.query<unknown>(
          `UPDATE ai_runs
           SET status = 'awaiting_confirmation',
               error_code = $2,
               error_message = $3,
               output = COALESCE(output, '{}'::jsonb) || $4::jsonb,
               execution_owner = $5,
               execution_fence = execution_fence + 1,
               completed_at = NULL,
               updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [
            runId,
            EFFECT_MAY_HAVE_COMPLETED,
            reason,
            toJson(
              {
                partial: true,
                recoveredAfterRestart: true,
                previousStatus,
                uncertainProposalIds: proposalIds,
              },
              'uncertain recovery output',
            ),
            owner,
          ],
        );
        const recoveredRun = parseRunRow(updated.rows[0]);
        let sequence = await this.nextSequence(client, runId);
        for (const proposal of uncertain.rows) {
          await this.insertEvent(
            client,
            runId,
            sequence,
            'proposal.effect_may_have_completed',
            { proposalId: proposal.id, reason },
          );
          sequence += 1;
        }
        for (const proposal of expired.rows) {
          await this.insertEvent(client, runId, sequence, 'proposal.expired', {
            proposalId: proposal.id,
            reason: CANCELLED_BY_UNCERTAIN,
          });
          sequence += 1;
        }
        await this.insertEvent(client, runId, sequence, 'run.status', {
          status: 'awaiting_confirmation',
        });
        await client.query(
          `UPDATE ai_runs
           SET execution_owner = NULL
           WHERE id = $1 AND execution_fence = $2`,
          [runId, recoveredRun.executionFence],
        );
        await client.query('COMMIT');
        return {
          runId,
          previousStatus,
          fenceToken: recoveredRun.executionFence,
        };
      }

      if (previousStatus === 'running' && approved.rows.length > 0) {
        const updated = await client.query<unknown>(
          `UPDATE ai_runs
              SET status = 'awaiting_confirmation',
                  error_code = NULL,
                  error_message = NULL,
                  output = COALESCE(output, '{}'::jsonb) || $2::jsonb,
                  execution_owner = NULL,
                  execution_fence = execution_fence + 1,
                  completed_at = NULL,
                  updated_at = now()
            WHERE id = $1
            RETURNING *`,
          [
            runId,
            toJson(
              {
                partial: true,
                recoveredAfterRestart: true,
                previousStatus,
                reapprovableProposalIds: approved.rows.map((row) => row.id),
              },
              'approved proposal recovery output',
            ),
          ],
        );
        const recoveredRun = parseRunRow(updated.rows[0]);
        let sequence = await this.nextSequence(client, runId);
        for (const proposal of approved.rows) {
          await this.insertEvent(
            client,
            runId,
            sequence,
            'proposal.recovered_pending',
            { proposalId: proposal.id },
          );
          sequence += 1;
        }
        await this.insertEvent(client, runId, sequence, 'run.status', {
          status: 'awaiting_confirmation',
        });
        await client.query('COMMIT');
        return {
          runId,
          previousStatus,
          fenceToken: recoveredRun.executionFence,
        };
      }

      const message =
        'The process that owned this run exited before completion; start a new run to retry safely.';
      const updated = await client.query<unknown>(
        `UPDATE ai_runs
         SET status = 'failed',
             error_code = $2,
             error_message = $3,
             output = COALESCE(output, '{}'::jsonb) || $4::jsonb,
             execution_owner = $5,
             execution_fence = execution_fence + 1,
             completed_at = now(),
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [
          runId,
          RUN_RECOVERED_AFTER_RESTART,
          message,
          toJson(
            {
              retryable: true,
              recoveredAfterRestart: true,
              previousStatus,
            },
            'recovery output',
          ),
          owner,
        ],
      );
      const recoveredRun = parseRunRow(updated.rows[0]);
      await client.query(`${FAIL_UNFINISHED_AGENT_TASKS_SQL} AND task.run_id = $1`, [runId]);
      let sequence = await this.nextSequence(client, runId);
      await this.insertEvent(client, runId, sequence, 'run.status', {
        status: 'failed',
      });

      const expired = await client.query<{ id: string }>(
        `UPDATE ai_action_proposals
         SET status = 'expired',
             failure_reason = $2,
             version = version + 1,
             updated_at = now()
         WHERE run_id = $1 AND status = 'pending'
         RETURNING id`,
        [runId, CANCELLED_BY_TERMINAL_RUN],
      );
      for (const proposal of expired.rows) {
        sequence += 1;
        await this.insertEvent(client, runId, sequence, 'proposal.expired', {
          proposalId: proposal.id,
          reason: CANCELLED_BY_TERMINAL_RUN,
        });
      }

      sequence += 1;
      await this.insertEvent(client, runId, sequence, 'run.failed', {
        code: RUN_RECOVERED_AFTER_RESTART,
        message,
        retryable: true,
      });
      sequence += 1;
      await this.insertEvent(client, runId, sequence, 'run_finished', {
        status: 'failed',
        code: RUN_RECOVERED_AFTER_RESTART,
        message,
      });
      await client.query(
        `UPDATE ai_runs
         SET execution_owner = NULL
         WHERE id = $1 AND execution_fence = $2`,
        [runId, recoveredRun.executionFence],
      );
      await client.query('COMMIT');
      return {
        runId,
        previousStatus,
        fenceToken: recoveredRun.executionFence,
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the recovery failure.
      }
      throw error;
    } finally {
      if (locked) await unlockAdvisory(client, runId).catch(() => undefined);
      client.release?.();
    }
  }

  private async finalizeRun(
    client: LedgerClient,
    run: RunRecord,
    options: RunStatusUpdate,
  ): Promise<void> {
    if (!isTerminal(run.status)) return;
    if (run.status !== 'completed') {
      await client.query(`${FAIL_UNFINISHED_AGENT_TASKS_SQL} AND task.run_id = $1`, [run.id]);
    }
    const terminalEvent = terminalEventFor(run, options);
    const existing = await client.query<{ event_type: string }>(
      `SELECT event_type
       FROM ai_run_events
       WHERE run_id = $1
         AND event_type IN ('run.completed', 'run.failed', 'run_finished')`,
      [run.id],
    );
    const eventTypes = new Set(existing.rows.map((row) => row.event_type));
    let sequence = await this.nextSequence(client, run.id);

    if (
      terminalEvent.status === 'completed' &&
      !eventTypes.has('run.completed')
    ) {
      await this.insertEvent(client, run.id, sequence, 'run.completed', {
        output: terminalEvent.output,
      });
      sequence += 1;
    } else if (
      terminalEvent.status === 'failed' &&
      !eventTypes.has('run.failed')
    ) {
      await this.insertEvent(client, run.id, sequence, 'run.failed', {
        code: terminalEvent.code,
        message: terminalEvent.message,
        retryable: terminalEvent.retryable,
      });
      sequence += 1;
    }

    if (!eventTypes.has('run_finished')) {
      await this.insertEvent(client, run.id, sequence, 'run_finished', {
        status: terminalEvent.status,
        ...(terminalEvent.status === 'completed'
          ? {}
          : terminalEvent.code === undefined
            ? {}
            : { code: terminalEvent.code }),
        ...(terminalEvent.status === 'completed'
          ? {}
          : terminalEvent.message === undefined
            ? {}
            : { message: terminalEvent.message }),
      });
    }
  }

  private async withTransaction<T>(
    work: (client: LedgerClient) => Promise<T>,
    options: { commitOnError?: (error: unknown) => boolean } = {},
  ): Promise<T> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (options.commitOnError?.(error) === true) {
        await client.query('COMMIT');
      } else {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the original failure.
        }
      }
      throw error;
    } finally {
      client.release?.();
    }
  }

  private async getAgentTask(
    runId: string,
    taskKey: string,
  ): Promise<AgentTaskRecord> {
    const result = await this.db.query<unknown>(
      `SELECT * FROM ai_agent_tasks WHERE run_id = $1 AND task_key = $2`,
      [runId, taskKey],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new LedgerValidationError(
        `Agent task ${runId}:${taskKey} not found`,
      );
    }
    return parseAgentTaskRow(row);
  }

  private async lockRun(
    client: LedgerClient,
    runId: string,
  ): Promise<RunRecord> {
    const result = await client.query<unknown>(
      `SELECT * FROM ai_runs WHERE id = $1 FOR UPDATE`,
      [runId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new RunNotFoundError(runId);
    return parseRunRow(row);
  }

  private async lockProposal(
    client: LedgerClient,
    proposalId: string,
  ): Promise<{ run: RunRecord; proposal: ActionProposalRecord }> {
    const reference = await client.query<{ run_id: string }>(
      `SELECT run_id FROM ai_action_proposals WHERE id = $1`,
      [proposalId],
    );
    const runId = reference.rows[0]?.run_id;
    if (runId === undefined) throw new ProposalNotFoundError(proposalId);

    const run = await this.lockRun(client, runId);
    const proposalResult = await client.query<unknown>(
      `SELECT * FROM ai_action_proposals WHERE id = $1 FOR UPDATE`,
      [proposalId],
    );
    const proposalRow = proposalResult.rows[0];
    if (proposalRow === undefined) throw new ProposalNotFoundError(proposalId);
    return { run, proposal: parseProposalRow(proposalRow) };
  }

  private async assertNoInFlightProposals(
    client: LedgerClient,
    runId: string,
    excludeProposalId?: string,
  ): Promise<void> {
    const result = await client.query<{ id: string }>(
      `SELECT id FROM ai_action_proposals
       WHERE run_id = $1
         AND status IN ('approved', 'executing')
         AND ($2::uuid IS NULL OR id <> $2::uuid)
       ORDER BY id ASC`,
      [runId, excludeProposalId ?? null],
    );
    if (result.rows.length > 0) {
      throw new RunHasInFlightProposalsError(
        runId,
        result.rows.map((row) => row.id),
      );
    }
  }

  private async nextSequence(
    client: LedgerClient,
    runId: string,
  ): Promise<number> {
    const result = await client.query<{ next: number | string }>(
      `SELECT COALESCE(MAX(sequence), -1) + 1 AS next
       FROM ai_run_events
       WHERE run_id = $1`,
      [runId],
    );
    return Number(result.rows[0]?.next ?? 0);
  }

  private async insertEvent(
    client: LedgerClient,
    runId: string,
    sequence: number,
    eventType: string,
    payload: unknown,
    eventId: string = randomUUID(),
  ): Promise<RunEvent> {
    const result = await client.query<unknown>(
      `INSERT INTO ai_run_events (event_id, run_id, sequence, event_type, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING *`,
      [eventId, runId, sequence, eventType, toJson(payload, 'event payload')],
    );
    return parseEventRow(result.rows[0]);
  }
}

function parseRunRow(row: unknown): RunRecord {
  const parsed = parseOrThrow(runRowSchema, row, 'ai_runs row');
  return {
    id: parsed.id,
    userScopeHash: parsed.user_scope_hash,
    sceneId: parsed.scene_id,
    strategy: parsed.strategy,
    status: parsed.status,
    request: parsed.request,
    output: parsed.output ?? null,
    errorCode: parsed.error_code,
    errorMessage: parsed.error_message,
    executionOwner: parsed.execution_owner,
    executionFence: parsed.execution_fence,
    createdAt: parsed.created_at.toISOString(),
    updatedAt: parsed.updated_at.toISOString(),
    completedAt:
      parsed.completed_at === null ? null : parsed.completed_at.toISOString(),
  };
}

function parseEventRow(row: unknown): RunEvent {
  const parsed = parseOrThrow(eventRowSchema, row, 'ai_run_events row');
  return {
    eventId: parsed.event_id,
    runId: parsed.run_id,
    sequence: parsed.sequence,
    eventType: parsed.event_type,
    payload: parsed.payload,
    occurredAt: parsed.occurred_at.toISOString(),
  };
}

function parseProposalRow(row: unknown): ActionProposalRecord {
  const parsed = parseOrThrow(
    proposalRowSchema,
    row,
    'ai_action_proposals row',
  );
  return {
    proposalId: parsed.id,
    runId: parsed.run_id,
    sceneId: parsed.scene_id,
    toolName: parsed.tool_name,
    arguments: parsed.arguments,
    riskLevel: parsed.risk_level,
    status: parsed.status,
    idempotencyKey: parsed.idempotency_key,
    version: parsed.version,
    leaseOwner: parsed.lease_owner,
    leaseExpiresAt:
      parsed.lease_expires_at === null
        ? null
        : parsed.lease_expires_at.toISOString(),
    failureReason: parsed.failure_reason,
    createdAt: parsed.created_at.toISOString(),
    updatedAt: parsed.updated_at.toISOString(),
    expiresAt:
      parsed.expires_at === null ? null : parsed.expires_at.toISOString(),
  };
}

function parseAgentTaskRow(row: unknown): AgentTaskRecord {
  const parsed = parseOrThrow(agentTaskRowSchema, row, 'ai_agent_tasks row');
  return {
    runId: parsed.run_id,
    taskKey: parsed.task_key,
    role: parsed.role,
    ordinal: parsed.ordinal,
    status: parsed.status,
    input: parsed.input,
    output: parsed.output,
    leaseOwner: parsed.lease_owner,
    leaseExpiresAt:
      parsed.lease_expires_at === null
        ? null
        : parsed.lease_expires_at.toISOString(),
    fenceToken: parsed.fence_token,
    createdAt: parsed.created_at.toISOString(),
    updatedAt: parsed.updated_at.toISOString(),
    completedAt:
      parsed.completed_at === null ? null : parsed.completed_at.toISOString(),
  };
}

function parseUsageRow(row: unknown): UsageSnapshotRecord {
  const parsed = parseOrThrow(usageRowSchema, row, 'ai_usage_ledger row');
  return {
    scope: parsed.scope,
    turn: parsed.turn,
    provider: parsed.provider,
    model: parsed.model,
    cumulative: {
      inputTokens: parsed.input_tokens_cumulative,
      outputTokens: parsed.output_tokens_cumulative,
      cacheReadTokens: parsed.cache_read_tokens_cumulative,
      costUsd: parsed.cost_usd,
    },
    capturedAt: parsed.captured_at.toISOString(),
  };
}

function assertTerminalEventMatches(
  status: RunStatus,
  terminalEvent: TerminalRunEvent | undefined,
): void {
  if (terminalEvent !== undefined && terminalEvent.status !== status) {
    throw new LedgerValidationError(
      `terminal event status ${terminalEvent.status} does not match run status ${status}`,
    );
  }
  if (terminalEvent !== undefined && !isTerminal(status)) {
    throw new LedgerValidationError(
      'terminalEvent is only valid for a terminal run status',
    );
  }
}

function terminalEventFor(
  run: RunRecord,
  options: RunStatusUpdate,
): TerminalRunEvent {
  if (options.terminalEvent !== undefined) return options.terminalEvent;
  if (run.status === 'completed') {
    return { status: 'completed', output: options.output ?? run.output };
  }
  if (run.status === 'failed') {
    const code = options.errorCode ?? run.errorCode ?? 'run_failed';
    const message = options.errorMessage ?? run.errorMessage ?? 'Run failed';
    return { status: 'failed', code, message, retryable: false };
  }
  if (run.status === 'cancelled') {
    return {
      status: 'cancelled',
      ...(options.errorCode === undefined ? {} : { code: options.errorCode }),
      ...(options.errorMessage === undefined
        ? {}
        : { message: options.errorMessage }),
    };
  }
  throw new LedgerValidationError(`Run ${run.id} is not terminal`);
}

function assertRunTransition(from: RunStatus, to: RunStatus): void {
  if (from === to) return;
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new InvalidRunTransitionError(from, to);
  }
}

function isTerminal(status: RunStatus): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

function assertRunAcceptsProposal(run: RunRecord, runId: string): void {
  if (run.status === 'running' || run.status === 'awaiting_confirmation')
    return;
  throw new RunNotAcceptingProposalsError(runId, run.status);
}

function assertRunAcceptsSettlement(run: RunRecord, proposalId: string): void {
  if (isTerminal(run.status)) {
    throw new ProposalConflictError(
      proposalId,
      `run ${run.id} is already ${run.status}; refusing to rewrite a terminal run`,
    );
  }
}

function requireSettlable(
  proposal: ActionProposalRecord,
  proposalId: string,
): void {
  if (proposal.status !== 'approved' && proposal.status !== 'executing') {
    throw new ProposalConflictError(
      proposalId,
      `proposal is ${proposal.status}`,
    );
  }
}

function requireLeaseOwner(
  leaseOwner: string | undefined,
  method: string,
): asserts leaseOwner is string {
  if (typeof leaseOwner !== 'string' || leaseOwner.trim() === '') {
    throw new LedgerValidationError(
      `${method} requires a non-empty leaseOwner`,
    );
  }
}

function requireLeaseVersion(
  leaseVersion: number | undefined,
  method: string,
): asserts leaseVersion is number {
  if (!Number.isSafeInteger(leaseVersion) || (leaseVersion ?? 0) < 1) {
    throw new LedgerValidationError(
      `${method} requires a positive integer leaseVersion`,
    );
  }
}

function assertLeaseOwner(
  proposal: ActionProposalRecord,
  leaseOwner: string,
  proposalId: string,
): void {
  if (proposal.leaseOwner !== leaseOwner) {
    throw new ProposalConflictError(proposalId, 'lease owner mismatch');
  }
}

function assertActiveLeaseVersion(
  proposal: ActionProposalRecord,
  leaseVersion: number,
  proposalId: string,
): void {
  if (proposal.version !== leaseVersion) {
    throw new ProposalConflictError(proposalId, 'lease version mismatch');
  }
}

function assertSettledLeaseVersion(
  proposal: ActionProposalRecord,
  leaseVersion: number,
  proposalId: string,
): void {
  if (proposal.version !== leaseVersion + 1) {
    throw new ProposalConflictError(proposalId, 'lease version mismatch');
  }
}

function assertLeaseNotExpired(
  proposal: ActionProposalRecord,
  now: number,
  proposalId: string,
): void {
  if (proposal.leaseExpiresAt === null) {
    throw new ProposalConflictError(proposalId, 'proposal has no lease expiry');
  }
  if (Date.parse(proposal.leaseExpiresAt) <= now) {
    throw new ProposalConflictError(proposalId, 'lease has expired');
  }
}

function eventReplayMatches(
  event: RunEvent,
  runId: string,
  parsed: {
    eventType: string;
    payload: unknown;
    sequence?: number | undefined;
  },
): boolean {
  if (event.runId !== runId) return false;
  if (parsed.sequence !== undefined && event.sequence !== parsed.sequence) {
    return false;
  }
  if (event.eventType !== parsed.eventType) return false;
  return canonicalJson(event.payload) === canonicalJson(parsed.payload);
}

function proposalRequestMatches(
  record: ActionProposalRecord,
  parsed: CreateProposalInput,
): boolean {
  return (
    record.runId === parsed.runId &&
    record.sceneId === parsed.sceneId &&
    record.toolName === parsed.toolName &&
    record.riskLevel === parsed.riskLevel &&
    canonicalJson(record.arguments) === canonicalJson(parsed.arguments) &&
    expiresAtMs(record.expiresAt) === expiresAtMs(parsed.expiresAt)
  );
}

function expiresAtMs(value: string | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function toJson(value: unknown, label: string): string {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) throw new Error('undefined is not JSON');
    return text;
  } catch {
    throw new LedgerValidationError(`${label} must be JSON-serializable`);
  }
}

function uniqueViolationConstraint(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  if (code !== '23505') return undefined;
  const constraint = (error as { constraint?: unknown }).constraint;
  return typeof constraint === 'string' ? constraint : '';
}

function assertRunClaim(
  run: RunRecord,
  claim: RunExecutionClaim | undefined,
): void {
  if (run.executionOwner === null) {
    if (claim === undefined) return;
    throw new RunOwnershipConflictError(run.id, 'claim is no longer active');
  }
  if (claim === undefined) {
    throw new RunOwnershipConflictError(run.id, 'a run claim is required');
  }
  if (
    claim.runId !== run.id ||
    claim.owner !== run.executionOwner ||
    claim.fenceToken !== run.executionFence
  ) {
    throw new RunOwnershipConflictError(run.id, 'stale fencing token');
  }
}

function requireAgentTaskText(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 128) {
    throw new LedgerValidationError(
      `Agent task ${field} must be between 1 and 128 characters`,
    );
  }
  return value;
}

function requireRunOwner(owner: string | undefined, method: string): string {
  if (typeof owner !== 'string' || owner.trim() === '') {
    throw new LedgerValidationError(`${method} requires a non-empty owner`);
  }
  if (owner.length > 255) {
    throw new LedgerValidationError(
      `${method} owner must be at most 255 characters`,
    );
  }
  return owner;
}

function runClaimKey(claim: RunExecutionClaim): string {
  return `${claim.runId}:${claim.fenceToken}:${claim.owner}`;
}

async function tryAdvisoryLock(
  client: LedgerClient,
  runId: string,
): Promise<boolean> {
  const result = await client.query<{ claimed: boolean }>(
    `SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS claimed`,
    [`ai_run:${runId}`],
  );
  return result.rows[0]?.claimed === true;
}

async function unlockAdvisory(
  client: LedgerClient,
  runId: string,
): Promise<void> {
  await client.query(
    `SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked`,
    [`ai_run:${runId}`],
  );
}

function sameUsage(
  left: UsageSnapshotInput['cumulative'],
  right: UsageSnapshotInput['cumulative'],
): boolean {
  return (
    left.inputTokens === right.inputTokens &&
    left.outputTokens === right.outputTokens &&
    left.cacheReadTokens === right.cacheReadTokens &&
    Math.abs(left.costUsd - right.costUsd) < EPSILON
  );
}
