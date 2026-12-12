import { createHash, randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createPostgresLedger,
  DurableRunLedger,
  RunOwnershipConflictError,
  fromPgPool,
} from '../../src/ledger/index.js';
import type {
  ActionProposalRecord,
  LedgerClient,
  LedgerDatabase,
  RunStatus,
} from '../../src/ledger/types.js';

const databaseUrl = process.env.AI_LEDGER_DATABASE_URL;
const describeIf = databaseUrl === undefined ? describe.skip : describe;

function scopeHash(userId: string): string {
  return createHash('sha256').update(`dp-user:v1:${userId}`).digest('hex');
}

describeIf('DurableRunLedger against real Postgres', () => {
  let pool: Pool | undefined;
  let ledger!: DurableRunLedger;
  const createdRuns: string[] = [];
  const createdSessions: string[] = [];

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      throw new Error(
        'AI_LEDGER_DATABASE_URL is required for the Postgres integration test',
      );
    }
    pool = new Pool({ connectionString: databaseUrl });
    const schema = await pool.query<{ table: string | null }>(
      `SELECT to_regclass('public.ai_runs')::text AS table`,
    );
    if (schema.rows[0]?.table == null) {
      throw new Error(
        'AI ledger schema is missing. Start infra/docker-compose.yml so postgres/init/001-ai-ledger.sql runs.',
      );
    }
    ledger = new DurableRunLedger(fromPgPool(pool));
    await ledger.initializeRunRecovery();
  });

  afterAll(async () => {
    if (pool !== undefined) {
      for (const runId of createdRuns) {
        await pool.query(`DELETE FROM ai_runs WHERE id = $1`, [runId]);
      }
      for (const sessionId of createdSessions) {
        await pool.query('DELETE FROM ai_sessions WHERE id = $1::uuid', [sessionId]);
      }
      await pool.end();
    }
  });

  async function newRun(status: RunStatus = 'running') {
    const run = await ledger.createRun({
      userScopeHash: scopeHash('1'),
      sceneId: 'lbs.quick_find',
      strategy: 'fast_tool_route',
      request: { input: 'find hotpot' },
      status,
    });
    createdRuns.push(run.id);
    return run;
  }

  async function newProposal(
    runId: string,
    suffix: string,
    overrides: Partial<Parameters<DurableRunLedger['createProposal']>[0]> = {},
  ): Promise<ActionProposalRecord> {
    return ledger.createProposal({
      runId,
      sceneId: 'seckill.guarded_buy',
      toolName: 'voucher.seckill.create',
      arguments: {
        originalPrice: 100,
        seckillPrice: 60,
        stock: 100,
        limitPerUser: 1,
      },
      riskLevel: 'financial_write',
      idempotencyKey: `idem-${runId}-${suffix}`,
      ...overrides,
    });
  }

  it('establishes one durable owner under concurrent first use', async () => {
    const sessionId = randomUUID();
    createdSessions.push(sessionId);
    const results = await Promise.allSettled(
      ['1', '2'].map((userId) =>
        ledger.loadSessionHistory({ sessionId, userScopeHash: scopeHash(userId), limit: 5 }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ code: 'session_forbidden', status: 403 }) },
    ]);
  });

  it('honors a preexisting owner and bounds completed history newest first', async () => {
    const sessionId = randomUUID();
    createdSessions.push(sessionId);
    for (const [offset, status, userId] of [
      [0, 'completed', '1'],
      [1, 'completed', '1'],
      [2, 'running', '1'],
      [3, 'completed', '2'],
    ] as const) {
      const run = await ledger.createRun({
        userScopeHash: scopeHash(userId),
        sceneId: 'dining.smart_plan',
        strategy: 'grounded_agent_loop',
        request: { sessionId: sessionId.toUpperCase(), input: String(offset) },
        status,
      });
      createdRuns.push(run.id);
      await pool?.query(
        `UPDATE ai_runs SET created_at = now() + ($2::int * interval '1 second'),
          completed_at = CASE WHEN status = 'completed' THEN now() + ($2::int * interval '1 second') END
          WHERE id = $1::uuid`,
        [run.id, offset],
      );
    }

    await expect(ledger.loadSessionHistory({ sessionId, userScopeHash: scopeHash('2'), limit: 5 }))
      .rejects.toMatchObject({ status: 403 });
    const history = await ledger.loadSessionHistory({ sessionId, userScopeHash: scopeHash('1'), limit: 1 });
    expect(history.map((run) => run.request)).toEqual([
      { sessionId: sessionId.toUpperCase(), input: '1' },
    ]);
  });

  it('rolls back proposal failure when its atomic run settlement cannot serialize', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'atomic-failure');
    const claim = await ledger.claimRun(run.id, {
      owner: 'atomic-failure-worker',
      expectedStatus: 'awaiting_confirmation',
    });
    try {
      await ledger.claimProposal(proposal.proposalId, {
        leaseOwner: claim.owner,
      });
      await ledger.updateRunStatus(run.id, 'running', {}, claim);
      const executing = await ledger.markProposalExecuting(
        proposal.proposalId,
        {
          leaseOwner: claim.owner,
        },
      );
      const circular: Record<string, unknown> = {};
      circular['self'] = circular;
      const options = {
        leaseOwner: claim.owner,
        leaseVersion: executing.version,
        failureReason: 'write rejected before effect',
        failRun: {
          code: 'tool_failed',
          message: 'write rejected',
          output: circular,
        },
      };

      await expect(
        ledger.settleProposalFailed(proposal.proposalId, options, claim),
      ).rejects.toThrow();
      expect((await ledger.getProposal(proposal.proposalId)).status).toBe(
        'executing',
      );
      expect((await ledger.getRun(run.id)).status).toBe('running');

      await ledger.settleProposalFailed(
        proposal.proposalId,
        {
          ...options,
          failRun: { code: 'tool_failed', message: 'write rejected' },
        },
        claim,
      );
      expect((await ledger.getProposal(proposal.proposalId)).status).toBe(
        'failed',
      );
      expect((await ledger.getRun(run.id)).status).toBe('failed');
      expect((await ledger.listEventsAfter(run.id)).at(-1)?.eventType).toBe(
        'run_finished',
      );
    } finally {
      await ledger.releaseRunClaim(claim);
    }
  });

  it('appends stable events and replays only events after a cursor', async () => {
    const run = await newRun();
    const stableEventId = randomUUID();

    const first = await ledger.appendEvent(run.id, {
      eventType: 'run.status',
      payload: { status: 'running' },
      eventId: stableEventId,
    });
    const second = await ledger.appendEvent(run.id, {
      eventType: 'assistant.delta',
      payload: { delta: 'hello' },
    });
    const third = await ledger.appendEvent(run.id, {
      eventType: 'run.completed',
      payload: { output: 'done' },
    });

    expect([first.sequence, second.sequence, third.sequence]).toEqual([
      0, 1, 2,
    ]);

    const duplicate = await ledger.appendEvent(run.id, {
      eventType: 'run.status',
      payload: { status: 'running' },
      eventId: stableEventId,
    });
    expect(duplicate.eventId).toBe(first.eventId);

    const replay = await ledger.listEventsAfter(run.id, first.eventId);
    expect(replay.map((event) => event.eventId)).toEqual([
      second.eventId,
      third.eventId,
    ]);

    await expect(
      ledger.listEventsAfter(run.id, randomUUID()),
    ).rejects.toMatchObject({
      code: 'unknown_event_cursor',
      status: 410,
    });
    await expect(
      ledger.appendEvent(run.id, {
        eventType: 'duplicate',
        payload: {},
        sequence: 0,
      }),
    ).rejects.toMatchObject({ code: 'event_sequence_conflict', status: 409 });
  });

  it('updates run status with transition checks and persists the partial outcome', async () => {
    const run = await newRun('queued');

    const running = await ledger.updateRunStatus(run.id, 'running');
    expect(running.status).toBe('running');

    const awaiting = await ledger.updateRunStatus(
      run.id,
      'awaiting_confirmation',
    );
    expect(awaiting.status).toBe('awaiting_confirmation');

    const failed = await ledger.updateRunStatus(run.id, 'failed', {
      errorCode: 'budget_exceeded',
      errorMessage: 'budget_exceeded',
      output: { partial: true },
    });
    expect(failed.status).toBe('failed');
    expect(failed.errorCode).toBe('budget_exceeded');
    expect(failed.output).toMatchObject({ partial: true });
    expect(failed.completedAt).not.toBeNull();

    await expect(
      ledger.updateRunStatus(run.id, 'running'),
    ).rejects.toMatchObject({
      code: 'invalid_run_transition',
      status: 409,
    });
  });

  it('rolls back terminal state when run_finished cannot be persisted', async () => {
    const run = await newRun('running');
    const database = fromPgPool(pool as Pool);
    const failingDatabase: LedgerDatabase = {
      query: (text, values) => database.query(text, values),
      async connect(): Promise<LedgerClient> {
        const client = await database.connect();
        return {
          query: (text, values) => {
            if (
              text.includes('INSERT INTO ai_run_events') &&
              values?.[3] === 'run_finished'
            ) {
              throw new Error('injected run_finished write failure');
            }
            return client.query(text, values);
          },
          release: () => client.release?.(),
        };
      },
    };
    const failingLedger = new DurableRunLedger(failingDatabase);

    await expect(
      failingLedger.updateRunStatus(run.id, 'completed', {
        output: { result: 'done' },
      }),
    ).rejects.toThrow('injected run_finished write failure');

    expect((await ledger.getRun(run.id)).status).toBe('running');
    expect(await ledger.listEventsAfter(run.id)).toEqual([]);

    await ledger.updateRunStatus(run.id, 'completed', {
      output: { result: 'done' },
    });
    expect(
      (await ledger.listEventsAfter(run.id)).map((event) => event.eventType),
    ).toEqual(['run.status', 'run.completed', 'run_finished']);
  });

  it('does not duplicate terminal events when finalization is retried', async () => {
    const run = await newRun('running');

    await ledger.updateRunStatus(run.id, 'failed', {
      errorCode: 'tool_failed',
      errorMessage: 'write rejected',
    });
    await ledger.updateRunStatus(run.id, 'failed', {
      errorCode: 'tool_failed',
      errorMessage: 'write rejected',
    });

    expect(
      (await ledger.listEventsAfter(run.id)).map((event) => event.eventType),
    ).toEqual(['run.status', 'run.failed', 'run_finished']);
  });

  it('persists runtime message snapshots and cumulative usage deltas', async () => {
    const run = await newRun();

    const snapshot = await ledger.saveRuntimeMessagesSnapshot(run.id, [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]);
    expect(snapshot.messages).toHaveLength(2);

    const events = await ledger.listEventsAfter(run.id);
    expect(
      events.some((event) => event.eventType === 'runtime.messages.snapshot'),
    ).toBe(true);

    const reloaded = await ledger.getRun(run.id);
    expect(reloaded.output).toMatchObject({
      runtimeMessages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
    });

    const usage = [
      { turn: 1, inputTokens: 100, outputTokens: 10, costUsd: 0.1 },
      { turn: 2, inputTokens: 200, outputTokens: 20, costUsd: 0.2 },
      { turn: 3, inputTokens: 300, outputTokens: 30, costUsd: 0.3 },
    ];
    for (const entry of usage) {
      await ledger.appendUsageSnapshot(run.id, {
        turn: entry.turn,
        provider: 'pi-ai',
        model: 'test-model',
        cumulative: {
          inputTokens: entry.inputTokens,
          outputTokens: entry.outputTokens,
          cacheReadTokens: 0,
          costUsd: entry.costUsd,
        },
      });
    }

    const duplicate = await ledger.appendUsageSnapshot(run.id, {
      turn: 3,
      provider: 'pi-ai',
      model: 'test-model',
      cumulative: {
        inputTokens: 300,
        outputTokens: 30,
        cacheReadTokens: 0,
        costUsd: 0.3,
      },
    });
    expect(duplicate.cumulative.inputTokens).toBe(300);
    await expect(
      ledger.appendUsageSnapshot(run.id, {
        scope: 'role:1:writer',
        turn: 1,
        provider: 'pi-ai',
        model: 'test-model',
        cumulative: {
          inputTokens: 50,
          outputTokens: 5,
          cacheReadTokens: 0,
          costUsd: 0.05,
        },
      }),
    ).resolves.toMatchObject({ scope: 'role:1:writer', turn: 1 });
    expect(await ledger.latestUsageByScope(run.id)).toMatchObject([
      { scope: 'role:1:writer', turn: 1, cumulative: { inputTokens: 50 } },
      { scope: 'run', turn: 3, cumulative: { inputTokens: 300 } },
    ]);

    await expect(
      ledger.appendUsageSnapshot(run.id, {
        turn: 3,
        provider: 'pi-ai',
        model: 'test-model',
        cumulative: {
          inputTokens: 301,
          outputTokens: 30,
          cacheReadTokens: 0,
          costUsd: 0.3,
        },
      }),
    ).rejects.toMatchObject({ code: 'usage_snapshot_conflict', status: 409 });
  });

  it('claims a proposal exactly once under concurrency and settles it', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'one');

    const duplicate = await newProposal(run.id, 'one');
    expect(duplicate.proposalId).toBe(proposal.proposalId);

    const results = await Promise.allSettled([
      ledger.claimProposal(proposal.proposalId, { leaseOwner: 'worker-a' }),
      ledger.claimProposal(proposal.proposalId, { leaseOwner: 'worker-b' }),
    ]);
    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<ActionProposalRecord> =>
        result.status === 'fulfilled',
    );
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({
      code: 'proposal_conflict',
      status: 409,
    });

    const claimed = fulfilled[0]?.value;
    expect(claimed?.status).toBe('approved');
    expect(claimed?.leaseOwner).not.toBeNull();
    if (claimed === undefined || claimed.leaseOwner === null) {
      throw new Error('claim did not return a lease owner');
    }

    const executed = await ledger.settleProposalExecuted(proposal.proposalId, {
      leaseOwner: claimed.leaseOwner,
      leaseVersion: claimed.version,
    });
    expect(executed.status).toBe('executed');
    expect(executed.leaseOwner).toBe(claimed.leaseOwner);
    expect(executed.leaseExpiresAt).toBeNull();
  });

  it('marks an uncertain effect, fails the run, and expires remaining pending proposals', async () => {
    const run = await newRun('awaiting_confirmation');
    const target = await newProposal(run.id, 'target');
    const remaining = await newProposal(run.id, 'remaining');

    const targetClaim = await ledger.claimProposal(target.proposalId, {
      leaseOwner: 'worker-c',
    });
    const uncertain = await ledger.markProposalUncertain(target.proposalId, {
      leaseOwner: 'worker-c',
      leaseVersion: targetClaim.version,
      reason: 'java call timed out',
    });

    expect(uncertain.status).toBe('effect_may_have_completed');
    expect(uncertain.failureReason).toBe('java call timed out');

    const runAfter = await ledger.getRun(run.id);
    expect(runAfter.status).toBe('failed');
    expect(runAfter.errorCode).toBe('effect_may_have_completed');
    expect(runAfter.output).toMatchObject({
      partial: true,
      uncertainProposalId: target.proposalId,
    });

    const remainingAfter = await ledger.getProposal(remaining.proposalId);
    expect(remainingAfter.status).toBe('expired');
    expect(remainingAfter.failureReason).toBe(
      'cancelled_due_to_uncertain_effect',
    );

    const events = await ledger.listEventsAfter(run.id);
    expect(
      events.some(
        (event) => event.eventType === 'proposal.effect_may_have_completed',
      ),
    ).toBe(true);

    const replay = await ledger.markProposalUncertain(target.proposalId, {
      leaseOwner: 'worker-c',
      leaseVersion: targetClaim.version,
      reason: 'retry after timeout',
    });
    expect(replay.status).toBe('effect_may_have_completed');
    expect(replay.failureReason).toBe('java call timed out');
    await expect(
      ledger.markProposalUncertain(target.proposalId, {
        leaseOwner: 'worker-other',
        leaseVersion: targetClaim.version,
      }),
    ).rejects.toMatchObject({
      code: 'proposal_conflict',
      reason: 'lease owner mismatch',
    });
  });

  it('refuses to make a run terminal while a proposal is approved or executing', async () => {
    const approvedRun = await newRun('awaiting_confirmation');
    const approved = await newProposal(approvedRun.id, 'inflight-approved');
    await ledger.claimProposal(approved.proposalId, { leaseOwner: 'worker-e' });

    await expect(
      ledger.updateRunStatus(approvedRun.id, 'failed'),
    ).rejects.toMatchObject({
      code: 'run_has_in_flight_proposals',
      status: 409,
    });
    await expect(
      ledger.updateRunStatus(approvedRun.id, 'completed'),
    ).rejects.toMatchObject({ code: 'run_has_in_flight_proposals' });
    expect((await ledger.getRun(approvedRun.id)).status).toBe(
      'awaiting_confirmation',
    );

    const executingRun = await newRun('awaiting_confirmation');
    const executing = await newProposal(executingRun.id, 'inflight-executing');
    await ledger.claimProposal(executing.proposalId, {
      leaseOwner: 'worker-e',
    });
    const marked = await ledger.markProposalExecuting(executing.proposalId, {
      leaseOwner: 'worker-e',
    });
    expect(marked.status).toBe('executing');

    await expect(
      ledger.updateRunStatus(executingRun.id, 'cancelled'),
    ).rejects.toMatchObject({ code: 'run_has_in_flight_proposals' });

    await ledger.settleProposalExecuted(executing.proposalId, {
      leaseOwner: 'worker-e',
      leaseVersion: marked.version,
    });
    const completed = await ledger.updateRunStatus(
      executingRun.id,
      'completed',
    );
    expect(completed.status).toBe('completed');
  });

  it('keeps run and proposal state consistent under a concurrent claim and terminal transition', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'terminal-race');

    const results = await Promise.allSettled([
      ledger.claimProposal(proposal.proposalId, { leaseOwner: 'worker-race' }),
      ledger.updateRunStatus(run.id, 'completed'),
    ]);

    const runAfter = await ledger.getRun(run.id);
    const proposalAfter = await ledger.getProposal(proposal.proposalId);

    if (runAfter.status === 'completed') {
      expect(proposalAfter.status).toBe('expired');
      expect(results[0]?.status).toBe('rejected');
    } else {
      expect(runAfter.status).toBe('awaiting_confirmation');
      expect(proposalAfter.status).toBe('approved');
      const rejected = results[1];
      expect(rejected?.status).toBe('rejected');
      expect((rejected as PromiseRejectedResult).reason).toMatchObject({
        code: 'run_has_in_flight_proposals',
      });
    }
  });

  it('expires pending proposals atomically when a run becomes terminal', async () => {
    const run = await newRun('awaiting_confirmation');
    const pending = await newProposal(run.id, 'pending-at-terminal');

    const completed = await ledger.updateRunStatus(run.id, 'completed');
    expect(completed.status).toBe('completed');

    const reloaded = await ledger.getProposal(pending.proposalId);
    expect(reloaded.status).toBe('expired');
    expect(reloaded.failureReason).toBe('cancelled_by_terminal_run');

    const events = await ledger.listEventsAfter(run.id);
    expect(
      events.some(
        (event) =>
          event.eventType === 'proposal.expired' &&
          (event.payload as { proposalId?: string }).proposalId ===
            pending.proposalId,
      ),
    ).toBe(true);
  });

  it('refuses to mark one proposal uncertain while another is in flight', async () => {
    const run = await newRun('awaiting_confirmation');
    const first = await newProposal(run.id, 'uncertain-first');
    const second = await newProposal(run.id, 'uncertain-second');
    const firstClaim = await ledger.claimProposal(first.proposalId, {
      leaseOwner: 'worker-1',
    });
    const secondClaim = await ledger.claimProposal(second.proposalId, {
      leaseOwner: 'worker-2',
    });

    await expect(
      ledger.markProposalUncertain(first.proposalId, {
        leaseOwner: 'worker-1',
        leaseVersion: firstClaim.version,
      }),
    ).rejects.toMatchObject({
      code: 'run_has_in_flight_proposals',
      status: 409,
    });
    expect((await ledger.getRun(run.id)).status).toBe('awaiting_confirmation');
    expect((await ledger.getProposal(first.proposalId)).status).toBe(
      'approved',
    );

    await ledger.settleProposalExecuted(second.proposalId, {
      leaseOwner: 'worker-2',
      leaseVersion: secondClaim.version,
    });
    const uncertain = await ledger.markProposalUncertain(first.proposalId, {
      leaseOwner: 'worker-1',
      leaseVersion: firstClaim.version,
      reason: 'java call timed out',
    });
    expect(uncertain.status).toBe('effect_may_have_completed');
  });

  it('requires a lease owner for every claim and settlement path', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'lease-required');

    await expect(
      ledger.claimProposal(proposal.proposalId, { leaseOwner: '' }),
    ).rejects.toMatchObject({ code: 'ledger_validation', status: 400 });
    await expect(
      ledger.claimProposal(
        proposal.proposalId,
        {} as Parameters<DurableRunLedger['claimProposal']>[1],
      ),
    ).rejects.toMatchObject({ code: 'ledger_validation' });

    const leaseClaim = await ledger.claimProposal(proposal.proposalId, {
      leaseOwner: 'worker-l',
    });
    await expect(
      ledger.settleProposalExecuted(proposal.proposalId, {
        leaseOwner: '',
        leaseVersion: leaseClaim.version,
      }),
    ).rejects.toMatchObject({ code: 'ledger_validation' });
    await expect(
      ledger.settleProposalExecuted(
        proposal.proposalId,
        {} as Parameters<DurableRunLedger['settleProposalExecuted']>[1],
      ),
    ).rejects.toMatchObject({ code: 'ledger_validation' });
    await expect(
      ledger.markProposalUncertain(
        proposal.proposalId,
        {} as Parameters<DurableRunLedger['markProposalUncertain']>[1],
      ),
    ).rejects.toMatchObject({ code: 'ledger_validation' });

    expect((await ledger.getProposal(proposal.proposalId)).status).toBe(
      'approved',
    );
  });

  it('rejects settlement by a stale lease owner', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'stale-owner');
    const claim = await ledger.claimProposal(proposal.proposalId, {
      leaseOwner: 'worker-a',
    });

    await expect(
      ledger.settleProposalExecuted(proposal.proposalId, {
        leaseOwner: 'worker-b',
        leaseVersion: claim.version,
      }),
    ).rejects.toMatchObject({ code: 'proposal_conflict', status: 409 });
    await expect(
      ledger.settleProposalFailed(proposal.proposalId, {
        leaseOwner: 'worker-b',
        leaseVersion: claim.version,
        failureReason: 'not mine',
      }),
    ).rejects.toMatchObject({ code: 'proposal_conflict' });

    const executed = await ledger.settleProposalExecuted(proposal.proposalId, {
      leaseOwner: 'worker-a',
      leaseVersion: claim.version,
    });
    expect(executed.status).toBe('executed');
  });

  it('rejects settlement after the lease expires and allows safe reclaim', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'lease-expiry');
    let now = Date.now();
    const clocked = new DurableRunLedger(fromPgPool(pool as Pool), {
      now: () => now,
    });

    const oldClaim = await clocked.claimProposal(proposal.proposalId, {
      leaseOwner: 'worker-old',
      leaseTtlMs: 1_000,
    });
    now += 2_000;

    await expect(
      clocked.settleProposalExecuted(proposal.proposalId, {
        leaseOwner: 'worker-old',
        leaseVersion: oldClaim.version,
      }),
    ).rejects.toMatchObject({
      code: 'proposal_conflict',
      reason: 'lease has expired',
    });
    const reclaimed = await clocked.reclaimProposal(proposal.proposalId, {
      leaseOwner: 'worker-new',
      leaseTtlMs: 60_000,
    });
    expect(reclaimed).toMatchObject({
      status: 'approved',
      leaseOwner: 'worker-new',
    });

    await expect(
      clocked.settleProposalExecuted(proposal.proposalId, {
        leaseOwner: 'worker-old',
        leaseVersion: oldClaim.version,
      }),
    ).rejects.toMatchObject({ reason: 'lease owner mismatch' });
    const executed = await clocked.settleProposalExecuted(proposal.proposalId, {
      leaseOwner: 'worker-new',
      leaseVersion: reclaimed.version,
    });
    expect(executed.status).toBe('executed');
  });

  it('refuses to reclaim a live lease and recovers an executing proposal after a crash', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'crash-recovery');
    let now = Date.now();
    const clocked = new DurableRunLedger(fromPgPool(pool as Pool), {
      now: () => now,
    });

    const oldClaim = await clocked.claimProposal(proposal.proposalId, {
      leaseOwner: 'worker-old',
      leaseTtlMs: 1_000,
    });
    await expect(
      clocked.reclaimProposal(proposal.proposalId, {
        leaseOwner: 'worker-new',
      }),
    ).rejects.toMatchObject({ reason: 'lease has not expired' });

    const marked = await clocked.markProposalExecuting(proposal.proposalId, {
      leaseOwner: 'worker-old',
    });
    expect(marked.version).toBe(oldClaim.version + 1);
    now += 2_000;

    const reclaimed = await clocked.reclaimProposal(proposal.proposalId, {
      leaseOwner: 'worker-new',
      leaseTtlMs: 60_000,
    });
    expect(reclaimed.status).toBe('executing');
    expect(reclaimed.leaseOwner).toBe('worker-new');

    await expect(
      clocked.settleProposalExecuted(proposal.proposalId, {
        leaseOwner: 'worker-old',
        leaseVersion: marked.version,
      }),
    ).rejects.toMatchObject({ reason: 'lease owner mismatch' });
    const executed = await clocked.settleProposalExecuted(proposal.proposalId, {
      leaseOwner: 'worker-new',
      leaseVersion: reclaimed.version,
    });
    expect(executed.status).toBe('executed');
    expect(executed.leaseOwner).toBe('worker-new');
    expect(executed.leaseExpiresAt).toBeNull();

    const events = await clocked.listEventsAfter(run.id);
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining(['proposal.executing', 'proposal.reclaimed']),
    );
  });

  it('binds proposal idempotency to the full immutable request identity', async () => {
    const run = await newRun('awaiting_confirmation');
    const otherRun = await newRun('awaiting_confirmation');
    const expiresAt = new Date(Date.now() + 60_000);
    const base = {
      runId: run.id,
      sceneId: 'seckill.guarded_buy',
      toolName: 'voucher.seckill.create',
      arguments: { stock: 100, limitPerUser: 1 },
      riskLevel: 'financial_write' as const,
      idempotencyKey: `idem-full-${run.id}`,
      expiresAt,
    };

    const created = await ledger.createProposal(base);
    const replayed = await ledger.createProposal({
      ...base,
      arguments: { limitPerUser: 1, stock: 100 },
    });
    expect(replayed.proposalId).toBe(created.proposalId);

    await expect(
      ledger.createProposal({
        ...base,
        arguments: { stock: 101, limitPerUser: 1 },
      }),
    ).rejects.toMatchObject({
      code: 'proposal_idempotency_conflict',
      status: 409,
    });
    for (const conflicting of [
      { ...base, sceneId: 'blog.publish_guard' as const },
      { ...base, toolName: 'voucher.seckill.cancel' },
      { ...base, riskLevel: 'reversible_write' as const },
      { ...base, expiresAt: new Date(expiresAt.getTime() + 1_000) },
      { ...base, runId: otherRun.id },
    ]) {
      await expect(ledger.createProposal(conflicting)).rejects.toMatchObject({
        code: 'proposal_idempotency_conflict',
      });
    }
  });

  it('treats an exact event replay as idempotent and conflicting content as a conflict', async () => {
    const run = await newRun();
    const otherRun = await newRun();
    const eventId = randomUUID();
    const original = await ledger.appendEvent(run.id, {
      eventType: 'runtime.snapshot',
      payload: { a: 1, b: { c: 2, d: 3 } },
      eventId,
    });

    const replay = await ledger.appendEvent(run.id, {
      eventType: 'runtime.snapshot',
      payload: { b: { d: 3, c: 2 }, a: 1 },
      eventId,
    });
    expect(replay.eventId).toBe(original.eventId);
    expect(replay.sequence).toBe(original.sequence);

    for (const conflicting of [
      { eventType: 'runtime.snapshot', payload: { a: 2, b: { c: 2, d: 3 } } },
      { eventType: 'runtime.other', payload: { a: 1, b: { c: 2, d: 3 } } },
      {
        eventType: 'runtime.snapshot',
        payload: { a: 1, b: { c: 2, d: 3 } },
        sequence: original.sequence + 1,
      },
    ]) {
      await expect(
        ledger.appendEvent(run.id, { ...conflicting, eventId }),
      ).rejects.toMatchObject({ code: 'event_id_conflict', status: 409 });
    }

    await expect(
      ledger.appendEvent(otherRun.id, {
        eventType: 'runtime.snapshot',
        payload: { a: 1, b: { c: 2, d: 3 } },
        eventId,
      }),
    ).rejects.toMatchObject({ code: 'event_id_conflict' });
  });

  it('treats settlement retries as idempotent only for the settling owner', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'later-executed');
    const executionClaim = await ledger.claimProposal(proposal.proposalId, {
      leaseOwner: 'worker-f',
    });
    const executed = await ledger.settleProposalExecuted(proposal.proposalId, {
      leaseOwner: 'worker-f',
      leaseVersion: executionClaim.version,
    });
    await ledger.updateRunStatus(run.id, 'completed');

    const replay = await ledger.settleProposalExecuted(proposal.proposalId, {
      leaseOwner: 'worker-f',
      leaseVersion: executionClaim.version,
    });
    expect(replay.status).toBe('executed');
    expect(replay.version).toBe(executed.version);
    await expect(
      ledger.settleProposalExecuted(proposal.proposalId, {
        leaseOwner: 'worker-g',
        leaseVersion: executionClaim.version,
      }),
    ).rejects.toMatchObject({
      code: 'proposal_conflict',
      reason: 'lease owner mismatch',
    });

    const failedRun = await newRun('awaiting_confirmation');
    const failedProposal = await newProposal(failedRun.id, 'failed-retry');
    const failureClaim = await ledger.claimProposal(failedProposal.proposalId, {
      leaseOwner: 'worker-h',
    });
    const failed = await ledger.settleProposalFailed(
      failedProposal.proposalId,
      {
        leaseOwner: 'worker-h',
        leaseVersion: failureClaim.version,
        failureReason: 'first failure',
      },
    );
    const failedReplay = await ledger.settleProposalFailed(
      failedProposal.proposalId,
      {
        leaseOwner: 'worker-h',
        leaseVersion: failureClaim.version,
        failureReason: 'second failure',
      },
    );
    expect(failedReplay.status).toBe('failed');
    expect(failedReplay.version).toBe(failed.version);
    expect(failedReplay.failureReason).toBe('first failure');
    await expect(
      ledger.settleProposalFailed(failedProposal.proposalId, {
        leaseOwner: 'worker-i',
        leaseVersion: failureClaim.version,
        failureReason: 'not mine',
      }),
    ).rejects.toMatchObject({
      code: 'proposal_conflict',
      reason: 'lease owner mismatch',
    });
  });

  it('rejects creating a proposal for terminal or not-yet-started runs', async () => {
    for (const status of [
      'queued',
      'completed',
      'failed',
      'cancelled',
    ] as const) {
      const run = await newRun(status);
      await expect(
        newProposal(run.id, `create-${status}`),
      ).rejects.toMatchObject({
        code: 'run_not_accepting_proposals',
        status: 409,
      });
      expect(await ledger.listProposals(run.id)).toHaveLength(0);
    }
  });

  it('preserves the terminal in-flight invariant on a same-status update', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'same-status');
    await ledger.claimProposal(proposal.proposalId, { leaseOwner: 'worker-j' });

    // Simulate a legacy/inconsistent row that a direct SQL writer could create.
    await pool?.query(`UPDATE ai_runs SET status = 'completed' WHERE id = $1`, [
      run.id,
    ]);

    await expect(
      ledger.updateRunStatus(run.id, 'completed'),
    ).rejects.toMatchObject({
      code: 'run_has_in_flight_proposals',
      status: 409,
    });
    const proposalAfter = await ledger.getProposal(proposal.proposalId);
    expect(proposalAfter.status).toBe('approved');
  });

  it('rejects an expired executing retry instead of treating it as idempotent', async () => {
    const run = await newRun('awaiting_confirmation');
    const proposal = await newProposal(run.id, 'executing-expiry');
    let now = Date.now();
    const clocked = new DurableRunLedger(fromPgPool(pool as Pool), {
      now: () => now,
    });

    await clocked.claimProposal(proposal.proposalId, {
      leaseOwner: 'worker-k',
      leaseTtlMs: 1_000,
    });
    await clocked.markProposalExecuting(proposal.proposalId, {
      leaseOwner: 'worker-k',
    });
    now += 2_000;

    await expect(
      clocked.markProposalExecuting(proposal.proposalId, {
        leaseOwner: 'worker-k',
      }),
    ).rejects.toMatchObject({
      code: 'proposal_conflict',
      reason: 'lease has expired',
    });
    await expect(
      clocked.markProposalExecuting(proposal.proposalId, {
        leaseOwner: 'worker-other',
      }),
    ).rejects.toMatchObject({ reason: 'lease owner mismatch' });
    expect((await clocked.getProposal(proposal.proposalId)).status).toBe(
      'executing',
    );
  });

  it('reclaims an expired role task and fences the stale database worker', async () => {
    let now = Date.parse('2026-11-24T00:00:00.000Z');
    const clocked = new DurableRunLedger(fromPgPool(pool as Pool), {
      now: () => now,
    });
    const run = await clocked.createRun({
      userScopeHash: scopeHash('agent-task'),
      sceneId: 'test.multi',
      strategy: 'multi_agent_orchestrator',
      request: { input: 'plan dinner' },
    });
    createdRuns.push(run.id);
    const runClaimA = await clocked.claimRun(run.id, { owner: 'instance-a' });
    await clocked.updateRunStatus(run.id, 'running', {}, runClaimA);
    await clocked.ensureAgentTask({
      runId: run.id,
      taskKey: 'role:0:researcher',
      role: 'researcher',
      ordinal: 0,
      input: 'plan dinner',
    });
    const stale = await clocked.claimAgentTask(run.id, 'role:0:researcher', {
      leaseOwner: 'instance-a',
      leaseTtlMs: 100,
    });

    now += 101;
    await clocked.releaseRunClaim(runClaimA);
    await clocked.recoverOrphanedRuns({
      owner: 'instance-b',
      runIds: [run.id],
    });
    const runClaimB = await clocked.claimRun(run.id, { owner: 'instance-b' });
    const current = await clocked.claimAgentTask(run.id, 'role:0:researcher', {
      leaseOwner: 'instance-b',
      leaseTtlMs: 100,
    });

    expect(current.fenceToken).toBe(3);
    await expect(clocked.renewAgentTask(stale, 100)).rejects.toBeInstanceOf(
      RunOwnershipConflictError,
    );
    await expect(
      clocked.completeAgentTask(stale, { text: 'stale' }),
    ).rejects.toBeInstanceOf(RunOwnershipConflictError);
    await expect(
      clocked.completeAgentTask(current, { text: 'fresh' }),
    ).resolves.toMatchObject({
      status: 'completed',
      output: { text: 'fresh' },
      fenceToken: 3,
    });
    await clocked.releaseRunClaim(runClaimB);
  });

  it('expires a proposal whose deadline passed before it could be claimed', async () => {
    const run = await newRun('awaiting_confirmation');
    const expired = await newProposal(run.id, 'expired', {
      expiresAt: new Date(Date.now() - 1_000),
    });

    await expect(
      ledger.claimProposal(expired.proposalId, { leaseOwner: 'worker-d' }),
    ).rejects.toMatchObject({ code: 'proposal_expired', status: 409 });

    const reloaded = await ledger.getProposal(expired.proposalId);
    expect(reloaded.status).toBe('expired');
  });
});

describeIf('Postgres ledger claim pool isolation', () => {
  it('keeps normal ledger writes moving while ten run claims are active', async () => {
    if (databaseUrl === undefined) {
      throw new Error(
        'AI_LEDGER_DATABASE_URL is required for the Postgres integration test',
      );
    }
    const handle = createPostgresLedger({ connectionString: databaseUrl });
    await handle.initialize();
    const runs = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        handle.ledger.createRun({
          userScopeHash: scopeHash(`claim-pool-${index}`),
          sceneId: 'test.claim_pool_isolation',
          strategy: 'fast_tool_route',
          request: { index },
        }),
      ),
    );
    const claims = [];
    let normalWrite: ReturnType<DurableRunLedger['appendEvent']> | undefined;

    try {
      for (const [index, run] of runs.entries()) {
        claims.push(
          await handle.ledger.claimRun(run.id, {
            owner: `claim-pool-worker-${index}`,
          }),
        );
      }

      normalWrite = handle.ledger.appendEvent(
        runs[0]!.id,
        { eventType: 'emitter.sync', payload: { progressed: true } },
        claims[0],
      );
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        normalWrite.then(() => 'completed' as const),
        new Promise<'blocked'>((resolve) => {
          timeout = setTimeout(() => resolve('blocked'), 500);
        }),
      ]);
      if (timeout !== undefined) clearTimeout(timeout);

      expect(result).toBe('completed');
    } finally {
      await Promise.allSettled(
        claims.map((claim) => handle.ledger.releaseRunClaim(claim)),
      );
      await normalWrite?.catch(() => undefined);
      await Promise.all(
        runs.map((run) =>
          handle.pool.query(`DELETE FROM ai_runs WHERE id = $1`, [run.id]),
        ),
      );
      await handle.close();
    }
  });

  it('releases active claim connections before closing owned pools', async () => {
    if (databaseUrl === undefined) {
      throw new Error(
        'AI_LEDGER_DATABASE_URL is required for the Postgres integration test',
      );
    }
    const handle = createPostgresLedger({ connectionString: databaseUrl });
    await handle.initialize();
    const run = await handle.ledger.createRun({
      userScopeHash: scopeHash('claim-pool-close'),
      sceneId: 'test.claim_pool_close',
      strategy: 'fast_tool_route',
      request: {},
    });
    const claim = await handle.ledger.claimRun(run.id, {
      owner: 'claim-pool-worker',
    });

    await handle.pool.query(`DELETE FROM ai_runs WHERE id = $1`, [run.id]);
    const closing = handle.close();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      closing.then(() => 'closed' as const),
      new Promise<'blocked'>((resolve) => {
        timeout = setTimeout(() => resolve('blocked'), 500);
      }),
    ]);
    if (timeout !== undefined) clearTimeout(timeout);
    if (result === 'blocked') {
      await handle.ledger.releaseRunClaim(claim);
      await closing.catch(() => undefined);
    }

    expect(result).toBe('closed');
  });
});
