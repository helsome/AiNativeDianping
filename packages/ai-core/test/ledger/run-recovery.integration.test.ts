import { createHash } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DurableRunLedger, fromPgPool } from '../../src/ledger/index.js';
import { PolicyGuard } from '../../src/policy/policy-guard.js';
import { AiRuntime } from '../../src/runtime/run-orchestrator.js';
import { SceneRegistry } from '../../src/runtime/scene-registry.js';
import { TypedToolRegistry } from '../../src/tools/typed-tool-registry.js';
import { collectEvents } from '../runtime/fixtures.js';

const databaseUrl = process.env.AI_LEDGER_DATABASE_URL;
const describeIf = databaseUrl === undefined ? describe.skip : describe;

function scopeHash(userId: string): string {
  return createHash('sha256').update(`dp-user:v1:${userId}`).digest('hex');
}

describeIf('durable run restart recovery against real Postgres', () => {
  let poolA!: Pool;
  let poolB!: Pool;
  let ledgerA!: DurableRunLedger;
  let ledgerB!: DurableRunLedger;
  const createdRuns: string[] = [];

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      throw new Error('AI_LEDGER_DATABASE_URL is required');
    }
    poolA = new Pool({ connectionString: databaseUrl });
    poolB = new Pool({ connectionString: databaseUrl });
    ledgerA = new DurableRunLedger(fromPgPool(poolA));
    ledgerB = new DurableRunLedger(fromPgPool(poolB));
    await Promise.all([
      ledgerA.initializeRunRecovery(),
      ledgerB.initializeRunRecovery(),
    ]);
  });

  afterAll(async () => {
    for (const runId of createdRuns) {
      await poolA.query(`DELETE FROM ai_runs WHERE id = $1`, [runId]);
    }
    await Promise.all([poolA.end(), poolB.end()]);
  });

  async function newRun(
    status: 'queued' | 'running' | 'awaiting_confirmation',
  ) {
    const run = await ledgerA.createRun({
      userScopeHash: scopeHash('restart-test'),
      sceneId: 'test.recovery',
      strategy: 'fast_tool_route',
      request: { input: 'recover me', userId: 'restart-test' },
      status,
    });
    createdRuns.push(run.id);
    return run;
  }

  it('fences an active owner and recovers the run after ownership is released', async () => {
    const run = await newRun('queued');
    const claim = await ledgerA.claimRun(run.id, { owner: 'instance-a' });

    await expect(
      ledgerB.recoverOrphanedRuns({
        owner: 'instance-b',
        runIds: [run.id],
      }),
    ).resolves.toEqual([]);

    await ledgerA.releaseRunClaim(claim);
    const recovered = await ledgerB.recoverOrphanedRuns({
      owner: 'instance-b',
      runIds: [run.id],
    });

    expect(recovered).toEqual([
      expect.objectContaining({
        runId: run.id,
        previousStatus: 'queued',
      }),
    ]);
    expect(await ledgerB.getRun(run.id)).toMatchObject({
      status: 'failed',
      errorCode: 'run_recovered_after_restart',
      output: expect.objectContaining({ retryable: true }),
    });
    await expect(
      ledgerA.appendEvent(
        run.id,
        { eventType: 'result_submitted', payload: { output: 'late' } },
        claim,
      ),
    ).rejects.toMatchObject({ code: 'run_ownership_conflict' });
  });

  it('continues past an actively owned page to recover later orphans', async () => {
    const active = await newRun('queued');
    const claim = await ledgerA.claimRun(active.id, { owner: 'instance-a' });
    const orphan = await newRun('running');

    const recovered = await ledgerB.recoverOrphanedRuns({
      owner: 'instance-b',
      limit: 1,
      runIds: [active.id, orphan.id],
    });

    expect(recovered.map((item) => item.runId)).toEqual([orphan.id]);
    expect((await ledgerA.getRun(active.id)).status).toBe('queued');
    await ledgerA.releaseRunClaim(claim);
  });

  it('allows exactly one of two instances to recover a running orphan', async () => {
    const run = await newRun('running');
    const [fromA, fromB] = await Promise.all([
      ledgerA.recoverOrphanedRuns({ owner: 'instance-a', runIds: [run.id] }),
      ledgerB.recoverOrphanedRuns({ owner: 'instance-b', runIds: [run.id] }),
    ]);

    expect([...fromA, ...fromB]).toHaveLength(1);
    const events = await ledgerA.listEventsAfter(run.id);
    expect(events.map((event) => event.eventType)).toEqual([
      'run.status',
      'run.failed',
      'run_finished',
    ]);

    await expect(
      ledgerA.recoverOrphanedRuns({ owner: 'instance-a', runIds: [run.id] }),
    ).resolves.toEqual([]);
    expect(await ledgerA.listEventsAfter(run.id)).toHaveLength(3);
  });

  it('never replays or terminates awaiting_confirmation runs', async () => {
    const run = await newRun('awaiting_confirmation');

    await expect(
      ledgerA.recoverOrphanedRuns({ owner: 'instance-a', runIds: [run.id] }),
    ).resolves.toEqual([]);
    expect((await ledgerA.getRun(run.id)).status).toBe('awaiting_confirmation');
    expect(await ledgerA.listEventsAfter(run.id)).toEqual([]);
  });

  it('closes a follower when another process recovers its missing producer', async () => {
    const run = await newRun('running');
    const tools = new TypedToolRegistry();
    const runtime = new AiRuntime({
      ledger: ledgerB,
      scenes: new SceneRegistry(),
      tools,
      policy: new PolicyGuard({ tools: tools.policies() }),
      followPollMs: 10,
    });
    const followed = collectEvents(await runtime.eventStream(run.id));

    await ledgerA.recoverOrphanedRuns({
      owner: 'instance-a',
      runIds: [run.id],
    });
    const events = await followed;

    expect(events.at(-1)).toMatchObject({
      eventType: 'run_finished',
      payload: {
        status: 'failed',
        code: 'run_recovered_after_restart',
      },
    });
  });

  it.each([
    ['initial replay', 2],
    ['polling', 3],
  ] as const)('drains recovery events when termination races with %s', async (_phase, recoverOnRead) => {
    const run = await newRun('running');
    const tools = new TypedToolRegistry();
    const runtime = new AiRuntime({
      ledger: ledgerB,
      scenes: new SceneRegistry(),
      tools,
      policy: new PolicyGuard({ tools: tools.policies() }),
      followPollMs: 1,
    });
    const getRun = ledgerB.getRun.bind(ledgerB);
    let reads = 0;
    const spy = vi.spyOn(ledgerB, 'getRun').mockImplementation(async (id) => {
      if (id === run.id && ++reads === recoverOnRead) {
        await ledgerA.recoverOrphanedRuns({ owner: 'racing-recovery', runIds: [run.id] });
      }
      return getRun(id);
    });
    try {
      const events = await collectEvents(await runtime.eventStream(run.id));
      expect(events.map(event => event.eventType)).toEqual(['run.status', 'run.failed', 'run_finished']);
      expect(events.at(-1)?.payload).toMatchObject({ status: 'failed', code: 'run_recovered_after_restart' });
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['approved', 'executing'] as const)(
    'fences two-instance recovery and reconciles a %s proposal without terminating the run',
    async (proposalState) => {
      const run = await newRun('awaiting_confirmation');
      const proposal = await ledgerA.createProposal({
        runId: run.id,
        sceneId: 'test.recovery',
        toolName: 'test.write',
        arguments: { value: proposalState },
        riskLevel: 'financial_write',
        idempotencyKey: `restart-${run.id}-${proposalState}`,
      });
      await ledgerA.claimProposal(proposal.proposalId, {
        leaseOwner: 'crashed-worker',
      });
      await ledgerA.updateRunStatus(run.id, 'running');
      if (proposalState === 'executing') {
        await ledgerA.markProposalExecuting(proposal.proposalId, {
          leaseOwner: 'crashed-worker',
        });
      }

      const [fromA, fromB] = await Promise.all([
        ledgerA.recoverOrphanedRuns({ owner: 'instance-a', runIds: [run.id] }),
        ledgerB.recoverOrphanedRuns({ owner: 'instance-b', runIds: [run.id] }),
      ]);

      expect([...fromA, ...fromB]).toHaveLength(1);
      expect(await ledgerA.getRun(run.id)).toMatchObject({
        status: 'awaiting_confirmation',
        errorCode:
          proposalState === 'executing' ? 'effect_may_have_completed' : null,
        completedAt: null,
      });
      expect(await ledgerB.getProposal(proposal.proposalId)).toMatchObject(
        proposalState === 'executing'
          ? {
              status: 'effect_may_have_completed',
              leaseOwner: 'crashed-worker',
              leaseExpiresAt: null,
            }
          : {
              status: 'pending',
              leaseOwner: null,
              leaseExpiresAt: null,
            },
      );
      const events = await ledgerA.listEventsAfter(run.id);
      expect(
        events.filter(
          (event) =>
            event.eventType ===
            (proposalState === 'executing'
              ? 'proposal.effect_may_have_completed'
              : 'proposal.recovered_pending'),
        ),
      ).toHaveLength(1);
      expect(events.map((event) => event.eventType)).not.toContain(
        'run.failed',
      );
      expect(events.map((event) => event.eventType)).not.toContain(
        'run_finished',
      );
      await expect(
        ledgerA.recoverOrphanedRuns({ owner: 'instance-a', runIds: [run.id] }),
      ).resolves.toEqual([]);
      await expect(
        ledgerB.settleProposalExecuted(proposal.proposalId, {
          leaseOwner: 'crashed-worker',
          leaseVersion: proposal.version,
        }),
      ).rejects.toMatchObject({ code: 'proposal_conflict' });
    },
  );
});
